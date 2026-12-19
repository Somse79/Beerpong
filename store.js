// Lager: Firebase Firestore når config.js er udfyldt, ellers demo-tilstand i denne browser.
import { firebaseConfig, tournamentId } from './config.js';
import { newState } from './engine.js';

const FB = 'https://www.gstatic.com/firebasejs/13.4.0/';

export async function openStore() {
  if (firebaseConfig && firebaseConfig.projectId) return firebaseStore();
  return localStore();
}

async function firebaseStore() {
  const { initializeApp } = await import(FB + 'firebase-app.js');
  const fs = await import(FB + 'firebase-firestore.js');
  const app = initializeApp(firebaseConfig);
  const db = fs.getFirestore(app);
  const ref = fs.doc(db, 'turneringer', tournamentId || 'main');
  return {
    mode: 'live',
    subscribe(cb, onErr) {
      return fs.onSnapshot(ref, (snap) => cb(snap.exists() ? snap.data().state : null), onErr);
    },
    // fn får en kopi af tilstanden og ændrer den. Køres som transaktion, så samtidige klik ikke overskriver hinanden.
    async update(fn) {
      return fs.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const s = snap.exists() ? structuredClone(snap.data().state) : newState();
        const out = fn(s) ?? s;
        tx.set(ref, { state: out, updatedAt: Date.now() });
        return out;
      });
    },
  };
}

function localStore() {
  const KEY = 'beerpong-demo-' + (tournamentId || 'main');
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
  const subs = new Set();
  addEventListener('storage', (e) => { if (e.key === KEY) subs.forEach((cb) => cb(read())); });
  return {
    mode: 'demo',
    subscribe(cb) { subs.add(cb); setTimeout(() => cb(read())); return () => subs.delete(cb); },
    async update(fn) {
      const s = read() ?? newState();
      const out = fn(s) ?? s;
      try { localStorage.setItem(KEY, JSON.stringify(out)); } catch {}
      subs.forEach((cb) => cb(structuredClone(out)));
      return out;
    },
  };
}
