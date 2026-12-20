// Lager: Firebase Firestore når config.js er udfyldt, ellers demo-tilstand i denne browser.
// Hvert arrangement er ét dokument i turneringer/{id}. Listen over arrangementer og hvilket der er aktivt
// ligger i turneringer/_index.
import { firebaseConfig } from './config.js?v=59';
import { newState } from './engine.js?v=59';

const FB = 'https://www.gstatic.com/firebasejs/13.4.0/';
export const INDEX_ID = '_index';

export async function openStore() {
  if (firebaseConfig && firebaseConfig.projectId) return firebaseStore();
  return localStore();
}

async function firebaseStore() {
  const { initializeApp } = await import(FB + 'firebase-app.js');
  const fs = await import(FB + 'firebase-firestore.js');
  const app = initializeApp(firebaseConfig);
  const db = fs.getFirestore(app);
  const ref = (id) => fs.doc(db, 'turneringer', id);
  return {
    mode: 'live',
    subscribe(id, cb, onErr) {
      return fs.onSnapshot(ref(id), (snap) => cb(snap.exists() ? snap.data().state : null), onErr);
    },
    async fetch(id) { const snap = await fs.getDocFromServer(ref(id)); return snap.exists() ? snap.data().state : null; },
    // fn får en kopi af tilstanden og ændrer den. Køres som transaktion, så samtidige klik ikke overskriver hinanden.
    async update(id, fn, init = newState) {
      return fs.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref(id));
        const s = snap.exists() ? structuredClone(snap.data().state) : init();
        // JSON-runden fjerner felter uden værdi (undefined), som Firestore ellers afviser.
        const out = JSON.parse(JSON.stringify(fn(s) ?? s));
        tx.set(ref(id), { state: out, updatedAt: Date.now() });
        return out;
      });
    },
    async remove(id) { await fs.deleteDoc(ref(id)); },
    // Holdbilleder ligger i hver deres dokument (turneringer/pic_<arrangement>_<hold>), så turneringsdokumentet forbliver lille.
    async getPic(key) { const snap = await fs.getDoc(ref('pic_' + key)); return snap.exists() ? snap.data().img : null; },
    async setPic(key, img) { await fs.setDoc(ref('pic_' + key), { img, updatedAt: Date.now() }); },
    async delPic(key) { await fs.deleteDoc(ref('pic_' + key)); },
  };
}

function localStore() {
  const KEY = (id) => 'beerpong-demo-' + id;
  const read = (id) => { try { return JSON.parse(localStorage.getItem(KEY(id))); } catch { return null; } };
  const subs = new Set(); // {id, cb}
  const emit = (id) => subs.forEach((x) => { if (x.id === id) x.cb(read(id)); });
  addEventListener('storage', (e) => subs.forEach((x) => { if (e.key === KEY(x.id)) x.cb(read(x.id)); }));
  return {
    mode: 'demo',
    async fetch(id) { return read(id); },
    subscribe(id, cb) { const x = { id, cb }; subs.add(x); setTimeout(() => cb(read(id))); return () => subs.delete(x); },
    async update(id, fn, init = newState) {
      const s = read(id) ?? init();
      const out = fn(s) ?? s;
      try { localStorage.setItem(KEY(id), JSON.stringify(out)); } catch {}
      emit(id);
      return out;
    },
    async remove(id) { try { localStorage.removeItem(KEY(id)); } catch {} emit(id); },
    async getPic(key) { try { return localStorage.getItem('beerpong-pic-' + key); } catch { return null; } },
    async setPic(key, img) { localStorage.setItem('beerpong-pic-' + key, img); },
    async delPic(key) { try { localStorage.removeItem('beerpong-pic-' + key); } catch {} },
  };
}
