// Lager: Firebase Firestore når config.js er udfyldt, ellers demo-tilstand i denne browser.
//
// Hvem må hvad (håndhæves af firestore.rules):
//   turneringer/{id}, _index    alle læser, kun arrangøren skriver
//   tilmeldinger/{id}_{hold}    en gæsts nye hold, som venter på at blive ført ind i turneringen
//   koder/{id}_{hold}           holdkoder, kun arrangøren kan læse dem
//   adgang/{..}/telefoner/{uid} telefoner, der har afleveret holdets kode
//   meldinger/{id}_{hold}       holdets melding: vinder af egen kamp eller nyt billede
//   billeder/{id}_{hold}        holdbilleder (ældre billeder ligger i turneringer/pic_...)
//   system/konto                hvilken Firebase-konto der er arrangør
// Gæster logges usynligt ind (Anonymous Auth). En enhed, hvor arrangøren er logget ind, fører
// tilmeldinger og meldinger ind i turneringen (se startWorker).
import { firebaseConfig, recoveryEmail } from './config.js?v=64';
import { newState, addTeam, confirm, unconfirm } from './engine.js?v=64';

const FB = 'https://www.gstatic.com/firebasejs/13.4.0/';
export const INDEX_ID = '_index';
export const MIN_PIN = 6; // Firebase kræver mindst 6 tegn

const keyOf = (ev, id) => ev + '_' + id;
const fail = (code) => { const e = new Error(code); e.user = true; e.code = code; return e; };

// Tager det hemmelige ud af en turnering, før den gemmes, hvor alle kan læse den. Returnerer holdkoderne.
// Gælder også turneringer fra før databasen blev sikret (arrangørkodens hash og holdkoder lå i dokumentet).
export function takeSecrets(s) {
  const codes = new Map();
  if (s.pinHash) s.created = true;
  delete s.pinHash;
  for (const tm of s.teams ?? []) {
    if (tm.code) codes.set(tm.id, tm.code);
    delete tm.code; delete tm.codeHash;
  }
  return codes;
}
export const hasSecrets = (s) => !!s && ('pinHash' in s || (s.teams ?? []).some((x) => 'code' in x || 'codeHash' in x));

// Fører ventende tilmeldinger og meldinger ind i en turnering. Ugyldige springes over.
// Returnerer den nye tilstand og de tilmeldinger, der blev afvist.
export function applyQueue(s, items) {
  const rejected = [];
  for (const it of items) {
    const next = structuredClone(s);
    try {
      if (it.kind === 'reg') {
        if (next.teams.some((x) => x.id === it.hold)) continue;
        addTeam(next, { id: it.hold, name: it.name, now: it.at || Date.now() }, true);
        const tm = next.teams[next.teams.length - 1];
        if (typeof it.chance === 'number') tm.chance = it.chance;
        if (it.pic) tm.pic = it.pic;
      } else {
        const tm = next.teams.find((x) => x.id === it.hold);
        if (!tm) continue;
        if (it.pic) tm.pic = it.pic;
        if (it.kamp) {
          const before = structuredClone(next);
          try {
            if (it.vinder) confirm(next, it.kamp, it.hold, it.vinder); else unconfirm(next, it.kamp, it.hold);
          } catch { s = before; continue; }
        }
      }
      s = next;
    } catch (e) {
      if (it.kind === 'reg') rejected.push({ ...it, why: e.code || 'closed' });
    }
  }
  return { s, rejected };
}

export async function openStore() {
  if (firebaseConfig && firebaseConfig.projectId) return firebaseStore();
  return localStore();
}

async function firebaseStore() {
  const [{ initializeApp, deleteApp }, fs, au] = await Promise.all([import(FB + 'firebase-app.js'), import(FB + 'firebase-firestore.js'), import(FB + 'firebase-auth.js')]);
  const emu = firebaseConfig.emulator; // kun til test: { firestore: 8080, auth: 9099 }
  const open = (name, persistence) => {
    const app = initializeApp(firebaseConfig, name);
    const auth = au.initializeAuth(app, { persistence });
    const db = fs.getFirestore(app);
    if (emu) { au.connectAuthEmulator(auth, 'http://127.0.0.1:' + emu.auth, { disableWarnings: true }); fs.connectFirestoreEmulator(db, '127.0.0.1', emu.firestore); }
    return { app, auth, db };
  };
  const { auth, db } = open('[DEFAULT]', [au.indexedDBLocalPersistence, au.browserLocalPersistence, au.inMemoryPersistence]);
  const d = (...p) => fs.doc(db, ...p);
  const ref = (id) => d('turneringer', id);
  const data = (snap) => (snap.exists() ? snap.data() : null);
  const millis = (x) => x?.toMillis?.() ?? Date.now();
  const mail = (n) => n + '@' + firebaseConfig.projectId + '.firebaseapp.com';

  /* ---------- Hvem er jeg ---------- */
  let konto, onChange = () => {}, wasOrg = false, signing = null;
  const isOrg = () => !!(konto && auth.currentUser && auth.currentUser.uid === konto.uid);
  const changed = () => { const o = isOrg(); if (o !== wasOrg) { wasOrg = o; if (o) startWorker(); else stopWorker(); } onChange(); };
  const kontoReady = new Promise((ok) => fs.onSnapshot(d('system', 'konto'), (s) => { konto = data(s); ok(); changed(); }, () => { konto = null; ok(); changed(); }));
  // Usynligt login. Siden kan læses uden, så en fejl her må ikke stoppe visningen.
  async function user() {
    await auth.authStateReady();
    if (auth.currentUser) return auth.currentUser;
    signing ??= au.signInAnonymously(auth).finally(() => { signing = null; });
    return (await signing).user;
  }
  au.onAuthStateChanged(auth, (u) => { if (!u) user().catch((e) => console.warn(e)); changed(); });

  const authErr = (e, wrong) => {
    if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-login-credentials', 'auth/missing-password'].includes(e.code)) return fail(wrong);
    if (e.code === 'auth/too-many-requests') return fail('tooMany');
    if (e.code === 'auth/weak-password' || e.code === 'auth/password-does-not-meet-requirements') return fail('pinShort');
    const out = new Error(e.message); return out;
  };

  /* ---------- Arrangørens skrivning ---------- */
  // Gemmer en turnering og lægger holdkoder i koder/. before: tilstanden før ændringen.
  function put(tx, id, out, before) {
    if (id !== INDEX_ID) {
      const ids = new Set(out.teams.map((x) => x.id));
      for (const [tid, kode] of takeSecrets(out)) tx.set(d('koder', keyOf(id, tid)), { ev: id, hold: tid, kode });
      for (const tm of before?.teams ?? []) if (!ids.has(tm.id)) { tx.delete(d('koder', keyOf(id, tm.id))); tx.delete(d('meldinger', keyOf(id, tm.id))); }
    }
    // JSON-runden fjerner felter uden værdi (undefined), som Firestore ellers afviser.
    out = JSON.parse(JSON.stringify(out));
    tx.set(ref(id), { state: out, updatedAt: Date.now() });
    return out;
  }
  // fn får en kopi af tilstanden og ændrer den. Køres som transaktion, så samtidige klik ikke overskriver hinanden.
  async function update(id, fn, init = newState) {
    if (id !== INDEX_ID) await drain();
    return fs.runTransaction(db, async (tx) => {
      const before = data(await tx.get(ref(id)))?.state ?? null;
      const s = before ? structuredClone(before) : init();
      return put(tx, id, fn(s) ?? s, before);
    });
  }

  /* ---------- Arrangørens enhed fører meldinger ind ---------- */
  let stops = [], waiting = { reg: new Map(), mel: new Map() }, working = null, again = false, retryT = 0;
  function startWorker() {
    const listen = (col, kind) => fs.onSnapshot(fs.collection(db, col), (snap) => {
      for (const c of snap.docChanges()) {
        if (c.type === 'removed' || c.doc.data().afvist) waiting[kind].delete(c.doc.id); else waiting[kind].set(c.doc.id, c.doc.data());
      }
      drain().catch(retry);
    }, (e) => console.warn(col, e));
    stops = [listen('tilmeldinger', 'reg'), listen('meldinger', 'mel')];
    migrate().catch((e) => console.warn('migrate', e));
  }
  function stopWorker() { stops.forEach((f) => f()); stops = []; waiting.reg.clear(); waiting.mel.clear(); clearTimeout(retryT); }
  const retry = (e) => { console.warn('drain', e); clearTimeout(retryT); retryT = setTimeout(() => { if (isOrg()) drain().catch(retry); }, 3000); };
  // Kun én gennemgang ad gangen. Flere åbne arrangør-enheder er i orden: transaktionen lader kun den ene føre meldingen ind.
  function drain() {
    if (working) { again = true; return working; }
    working = (async () => {
      do {
        again = false;
        const byEv = new Map();
        for (const kind of ['reg', 'mel']) for (const [key, v] of waiting[kind]) { if (!byEv.has(v.ev)) byEv.set(v.ev, []); byEv.get(v.ev).push([kind, key]); }
        for (const [ev, list] of byEv) for (let i = 0; i < list.length; i += 50) await drainEvent(ev, list.slice(i, i + 50));
      } while (again);
    })().finally(() => { working = null; });
    return working;
  }
  const colOf = { reg: 'tilmeldinger', mel: 'meldinger' };
  async function drainEvent(ev, list) {
    await fs.runTransaction(db, async (tx) => {
      const [tSnap, ...snaps] = await Promise.all([tx.get(ref(ev)), ...list.map(([k, key]) => tx.get(d(colOf[k], key)))]);
      const before = data(tSnap)?.state ?? null;
      const items = snaps.map((x, i) => ({ ...data(x), kind: list[i][0], key: list[i][1], there: x.exists() })).filter((x) => x.there && !x.afvist)
        .map((x) => ({ ...x, at: millis(x.at) })).sort((a, b) => a.at - b.at);
      if (!items.length) return;
      if (before && Array.isArray(before.teams)) {
        const { s, rejected } = applyQueue(structuredClone(before), items);
        put(tx, ev, s, before);
        for (const it of items) tx.delete(d(colOf[it.kind], it.key));
        for (const r of rejected) tx.set(d('meldinger', r.key), { ev, hold: r.hold, afvist: r.why });
      } else for (const it of items) tx.delete(d(colOf[it.kind], it.key));
    });
    for (const [k, key] of list) waiting[k].delete(key);
  }
  // Første gang arrangøren logger ind efter skiftet: flyt holdkoder ud af de gamle turneringer.
  async function migrate() {
    const idx = data(await fs.getDoc(ref(INDEX_ID)))?.state;
    for (const id of new Set(['main', ...(idx?.list ?? []).map((x) => x.id)])) {
      const s = data(await fs.getDoc(ref(id)))?.state;
      if (hasSecrets(s)) await update(id, (x) => x);
    }
  }

  /* ---------- Gæstens skrivning ---------- */
  const denied = (e) => e.code === 'permission-denied';
  async function claim(ev, id, kode) {
    const u = await user();
    try { await fs.setDoc(d('adgang', keyOf(ev, id), 'telefoner', u.uid), { kode }); return true; }
    catch (e) { if (denied(e)) return false; throw e; }
  }
  async function own(ev, id, kode, write) {
    await user();
    try { await write(); }
    catch (e) {
      if (!denied(e)) throw e;
      if (!(await claim(ev, id, kode))) throw fail('codeChanged');
      await write();
    }
  }
  const report = (ev, id, kode, patch) => own(ev, id, kode, () => fs.setDoc(d('meldinger', keyOf(ev, id)), { ev, hold: id, ...patch, at: fs.serverTimestamp() }, { merge: true }));

  user().catch((e) => console.warn(e));
  return {
    mode: 'live',
    isOrg, hasOrg: () => !!konto, ready: kontoReady,
    onChange(cb) { onChange = cb; },
    async login(pin) {
      await kontoReady;
      try { await au.signInWithEmailAndPassword(auth, konto?.email ?? '', pin); } catch (e) { throw authErr(e, 'wrongPin'); }
      changed();
      if (!isOrg()) { await au.signOut(auth); throw fail('wrongPin'); }
    },
    async logout() { stopWorker(); wasOrg = false; await au.signOut(auth); },
    async changePin(old, pin) {
      if (pin.length < MIN_PIN) throw fail('pinShort');
      const u = auth.currentUser;
      try { await au.reauthenticateWithCredential(u, au.EmailAuthProvider.credential(u.email, old)); } catch (e) { throw authErr(e, 'wrongPin'); }
      try { await au.updatePassword(u, pin); } catch (e) { throw authErr(e, 'wrongPin'); }
    },
    // Gendannelseskoden er adgangskoden til en konto, der kun kan udpege en ny arrangørkonto.
    async recover(rc, pin) {
      if (pin.length < MIN_PIN) throw fail('pinShort');
      const plain = rc.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const sec = open('gendan' + Date.now(), au.inMemoryPersistence);
      try {
        // Koden må skrives med eller uden bindestreger og store bogstaver.
        const tries = [...new Set([plain.match(/.{1,4}/g)?.join('-') ?? '', plain, rc.trim()])].filter(Boolean);
        for (const [i, pw] of tries.entries()) {
          try { await au.signInWithEmailAndPassword(sec.auth, recoveryEmail, pw); break; }
          catch (e) { const er = authErr(e, 'rcWrong'); if (er.code !== 'rcWrong' || i === tries.length - 1) throw er; }
        }
        const email = mail('arrangor-' + crypto.randomUUID().slice(0, 13));
        let cred;
        try { cred = await au.createUserWithEmailAndPassword(auth, email, pin); } catch (e) { throw authErr(e, 'wrongPin'); }
        await fs.setDoc(fs.doc(sec.db, 'system', 'konto'), { uid: cred.user.uid, email });
        konto = { uid: cred.user.uid, email }; changed();
      } finally { deleteApp(sec.app).catch(() => {}); }
    },

    subscribe(id, cb, onErr) { return fs.onSnapshot(ref(id), (snap) => cb(data(snap)?.state ?? null), onErr); },
    async fetch(id) { return data(await fs.getDocFromServer(ref(id)))?.state ?? null; },
    update,
    async remove(id) {
      const codes = await fs.getDocs(fs.query(fs.collection(db, 'koder'), fs.where('ev', '==', id)));
      const b = fs.writeBatch(db); codes.forEach((x) => b.delete(x.ref)); b.delete(ref(id)); await b.commit();
    },
    // Holdkoder til arrangørsiden: cb(Map holdId -> kode)
    subscribeCodes(ev, cb) {
      return fs.onSnapshot(fs.query(fs.collection(db, 'koder'), fs.where('ev', '==', ev)), (snap) => cb(new Map(snap.docs.map((x) => [x.data().hold, x.data().kode]))), () => cb(new Map()));
    },

    // Tilmeldinger, der endnu ikke er ført ind: cb([{id, name, chance, pic}])
    subscribePending(ev, cb) {
      return fs.onSnapshot(fs.query(fs.collection(db, 'tilmeldinger'), fs.where('ev', '==', ev)), (snap) => cb(snap.docs.map((x) => x.data()).sort((a, b) => millis(a.at) - millis(b.at)).map((x) => ({ id: x.hold, name: x.name, chance: x.chance, pic: x.pic }))), () => cb([]));
    },
    // Holdets egen melding, mens den venter: cb({kamp, vinder, pic, afvist} | null). Kræver, at telefonen følger holdet.
    async follow(ev, id, kode, cb) {
      if (!(await claim(ev, id, kode))) return null;
      return fs.onSnapshot(d('meldinger', keyOf(ev, id)), (snap) => cb(data(snap)), () => cb(null));
    },
    claim,
    async register(ev, { id, name, chance, pic, img, code: kode }) {
      const u = await user(), key = keyOf(ev, id), b = fs.writeBatch(db);
      b.set(d('tilmeldinger', key), { ev, hold: id, name, chance: chance ?? null, pic: pic ?? null, at: fs.serverTimestamp() });
      b.set(d('koder', key), { ev, hold: id, kode });
      b.set(d('adgang', key, 'telefoner', u.uid), { kode });
      if (img) b.set(d('billeder', key), { img, updatedAt: Date.now() });
      try { await b.commit(); } catch (e) { throw denied(e) ? fail('closed') : e; }
    },
    reportWinner: (ev, id, kode, kamp, vinder) => report(ev, id, kode, { kamp, vinder }),
    async setMyPic(ev, id, kode, img, v) {
      await own(ev, id, kode, () => fs.setDoc(d('billeder', keyOf(ev, id)), { img, updatedAt: Date.now() }));
      await report(ev, id, kode, { pic: v });
    },

    // Holdbilleder ligger i hver deres dokument, så turneringsdokumentet forbliver lille.
    async getPic(key) {
      const x = data(await fs.getDoc(d('billeder', key))) ?? data(await fs.getDoc(ref('pic_' + key)));
      return x?.img?.startsWith('data:image/') ? x.img : null;
    },
    async setPic(key, img) { await fs.setDoc(d('billeder', key), { img, updatedAt: Date.now() }); },
    async delPic(key) { await fs.deleteDoc(d('billeder', key)); await fs.deleteDoc(ref('pic_' + key)); },
  };
}

// Demo: alt ligger i denne browser, og meldinger føres ind med det samme.
function localStore() {
  const KEY = (id) => 'beerpong-demo-' + id;
  const get = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const read = (id) => get(KEY(id));
  const codesOf = (ev) => get('beerpong-demo-koder-' + ev) ?? {};
  const subs = new Set(), codeSubs = new Set(); // {id, cb}
  let onChange = () => {};
  const emit = (id) => { subs.forEach((x) => { if (x.id === id) x.cb(read(id)); }); codeSubs.forEach((x) => { if (x.id === id) x.cb(new Map(Object.entries(codesOf(id)))); }); };
  addEventListener('storage', (e) => subs.forEach((x) => { if (e.key === KEY(x.id)) x.cb(read(x.id)); }));
  const isOrg = () => { try { return sessionStorage.getItem('beerpong-demo-org') === '1'; } catch { return false; } };
  const setOrg = (on) => { try { sessionStorage.setItem('beerpong-demo-org', on ? '1' : ''); } catch {} onChange(); };
  const update = async (id, fn, init = newState) => {
    const s = read(id) ?? init(), out = fn(s) ?? s;
    if (id !== INDEX_ID) { const c = codesOf(id); for (const [k, v] of takeSecrets(out)) c[k] = v; set('beerpong-demo-koder-' + id, c); }
    set(KEY(id), out); emit(id);
    return out;
  };
  const claim = async (ev, id, kode) => codesOf(ev)[id] === kode;
  const own = async (ev, id, kode, fn) => { if (!(await claim(ev, id, kode))) throw fail('codeChanged'); await update(ev, fn); };
  return {
    mode: 'demo',
    isOrg, hasOrg: () => !!get('beerpong-demo-pin'), ready: Promise.resolve(),
    onChange(cb) { onChange = cb; },
    async login(pin) { if (get('beerpong-demo-pin') !== pin) throw fail('wrongPin'); setOrg(true); },
    async logout() { setOrg(false); },
    async changePin(old, pin) { if (get('beerpong-demo-pin') !== old) throw fail('wrongPin'); if (pin.length < MIN_PIN) throw fail('pinShort'); set('beerpong-demo-pin', pin); },
    async recover(rc, pin) { if (pin.length < MIN_PIN) throw fail('pinShort'); set('beerpong-demo-pin', pin); setOrg(true); },
    async fetch(id) { return read(id); },
    subscribe(id, cb) { const x = { id, cb }; subs.add(x); setTimeout(() => cb(read(id))); return () => subs.delete(x); },
    update,
    async remove(id) { try { localStorage.removeItem(KEY(id)); } catch {} emit(id); },
    subscribeCodes(id, cb) { const x = { id, cb }; codeSubs.add(x); setTimeout(() => cb(new Map(Object.entries(codesOf(id))))); return () => codeSubs.delete(x); },
    subscribePending() { return () => {}; },
    async follow(ev, id, kode) { return (await claim(ev, id, kode)) ? () => {} : null; },
    claim,
    async register(ev, { id, name, chance, pic, img, code }) {
      if (img) try { localStorage.setItem('beerpong-pic-' + keyOf(ev, id), img); } catch {}
      await update(ev, (s) => { addTeam(s, { id, name, code }); const x = s.teams[s.teams.length - 1]; if (chance != null) x.chance = chance; if (pic) x.pic = pic; return s; });
    },
    reportWinner: (ev, id, kode, kamp, vinder) => own(ev, id, kode, (s) => (vinder ? confirm(s, kamp, id, vinder) : unconfirm(s, kamp, id))),
    async setMyPic(ev, id, kode, img, v) { try { localStorage.setItem('beerpong-pic-' + keyOf(ev, id), img); } catch {} await own(ev, id, kode, (s) => { s.teams.find((x) => x.id === id).pic = v; return s; }); },
    async getPic(key) { try { return localStorage.getItem('beerpong-pic-' + key); } catch { return null; } },
    async setPic(key, img) { localStorage.setItem('beerpong-pic-' + key, img); },
    async delPic(key) { try { localStorage.removeItem('beerpong-pic-' + key); } catch {} },
  };
}
