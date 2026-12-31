// Tester firestore.rules i Firebase-emulatoren. Kør: se test/README.md
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, writeBatch, serverTimestamp } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import test, { before, beforeEach, after } from 'node:test';

const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const REC = 'gendannelse@beerpong-a8208.firebaseapp.com';
const A = 'taaaaaaaaaa1', B = 'tbbbbbbbbbb1', N = 'tnnnnnnnnnn1', IMG = 'data:image/jpeg;base64,AAAA';
let env, org, a, b, x, anon, rec;
const anonUser = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();

before(async () => { env = await initializeTestEnvironment({ projectId: 'demo-beerpong', firestore: { host, port: +port, rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } }); });
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  org = env.authenticatedContext('org', { email: 'arrangor-1@x.dk', firebase: { sign_in_provider: 'password' } }).firestore();
  rec = env.authenticatedContext('rec', { email: REC, firebase: { sign_in_provider: 'password' } }).firestore();
  a = anonUser('a'); b = anonUser('b'); x = anonUser('x'); anon = env.unauthenticatedContext().firestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const f = c.firestore();
    await setDoc(doc(f, 'system/konto'), { uid: 'org', email: 'arrangor-1@x.dk' });
    await setDoc(doc(f, 'turneringer/main'), { state: { status: 'open', teams: [] } });
    await setDoc(doc(f, 'turneringer/lukket'), { state: { status: 'running', teams: [] } });
    await setDoc(doc(f, 'turneringer/_index'), { state: { list: [], active: 'main' } });
    await setDoc(doc(f, 'turneringer/pic_main_x'), { img: IMG });
    for (const [h, u, k] of [[A, 'a', 'AAAAAA'], [B, 'b', 'BBBBBB']]) {
      await setDoc(doc(f, 'koder/main_' + h), { ev: 'main', hold: h, kode: k });
      await setDoc(doc(f, `adgang/main_${h}/telefoner/${u}`), { kode: k });
      await setDoc(doc(f, 'billeder/main_' + h), { img: IMG, updatedAt: 1 });
    }
  });
});

const reg = (f, uid, o = {}, ev = 'main', h = N, kode = 'NNNNNN') => {
  const w = writeBatch(f), key = ev + '_' + h;
  w.set(doc(f, 'tilmeldinger/' + key), { ev, hold: h, name: 'Nye', chance: 50, pic: null, at: serverTimestamp(), ...o });
  w.set(doc(f, 'koder/' + key), { ev, hold: h, kode });
  w.set(doc(f, `adgang/${key}/telefoner/${uid}`), { kode });
  return w;
};
const rep = (h, o = {}) => ({ ev: 'main', hold: h, kamp: 'm1', vinder: h, at: serverTimestamp(), ...o });

test('alle kan se turneringen, også uden login', async () => {
  for (const f of [anon, a]) for (const p of ['turneringer/main', 'turneringer/_index', 'turneringer/pic_main_x', 'billeder/main_' + A]) await assertSucceeds(getDoc(doc(f, p)));
});
test('gæst kan ikke ændre, oprette eller slette turneringer, listen eller gamle billeder', async () => {
  for (const f of [anon, a, rec]) {
    for (const p of ['main', '_index', 'pic_main_x', 'ny']) await assertFails(setDoc(doc(f, 'turneringer/' + p), { state: { status: 'open' } }));
    await assertFails(updateDoc(doc(f, 'turneringer/main'), { 'state.champion': A }));
    await assertFails(deleteDoc(doc(f, 'turneringer/main')));
  }
});
test('arrangøren kan ændre turneringen og føre meldinger ind', async () => {
  await assertSucceeds(setDoc(doc(org, 'turneringer/main'), { state: { status: 'closed' } }));
  await assertSucceeds(setDoc(doc(a, 'meldinger/main_' + A), rep(A)));
  await assertSucceeds(getDocs(collection(org, 'meldinger')));
  await assertSucceeds(getDocs(collection(org, 'koder')));
  await assertSucceeds(deleteDoc(doc(org, 'meldinger/main_' + A)));
  await assertSucceeds(deleteDoc(doc(org, 'billeder/main_' + A)));
});
test('gæst kan tilmelde et hold med billede og derefter melde', async () => {
  const w = reg(x, 'x', { pic: 5 }); w.set(doc(x, 'billeder/main_' + N), { img: IMG, updatedAt: 1 });
  await assertSucceeds(w.commit());
  await assertSucceeds(setDoc(doc(x, 'meldinger/main_' + N), rep(N)));
});
test('uden login kan man ikke tilmelde', () => assertFails(reg(anon, 'x').commit()));
test('tilmelding afvises, når den er lukket eller arrangementet ikke findes', async () => {
  await assertFails(reg(x, 'x', {}, 'lukket').commit());
  await assertFails(reg(x, 'x', {}, 'findesikke').commit());
  await assertFails(reg(x, 'x', {}, '_index').commit());
});
test('tilmelding afvises med ugyldige felter', async () => {
  for (const o of [{ name: '' }, { name: ' x' }, { name: 'x'.repeat(26) }, { name: 5 }, { chance: 101 }, { chance: 'x' }, { champion: true }, { at: 1 }, { pic: 'http://x' }]) await assertFails(reg(x, 'x', o).commit());
  await assertFails(reg(x, 'x', {}, 'main', N, 'ABC').commit());
});
test('tilmelding kan ikke overtage et hold, der findes', async () => {
  await assertFails(reg(x, 'x', {}, 'main', A, 'XXXXXX').commit());
  await assertSucceeds(reg(x, 'x').commit());
  await assertFails(reg(b, 'b', {}, 'main', N, 'BBBBBB').commit());
  await assertFails(deleteDoc(doc(b, 'tilmeldinger/main_' + N)));
  await assertFails(updateDoc(doc(b, 'tilmeldinger/main_' + N), { name: 'Hak' }));
});
test('gæst kan ikke læse eller ændre holdkoder', async () => {
  for (const f of [anon, b, a, rec]) {
    await assertFails(getDoc(doc(f, 'koder/main_' + A)));
    await assertFails(getDocs(collection(f, 'koder')));
    await assertFails(updateDoc(doc(f, 'koder/main_' + A), { kode: 'XXXXXX' }));
  }
  await assertFails(setDoc(doc(x, 'koder/main_' + N), { ev: 'main', hold: N, kode: 'NNNNNN' }));
  await assertFails(getDoc(doc(b, `adgang/main_${A}/telefoner/a`)));
});
test('hold kan melde vinder, fortryde og skifte eget billede', async () => {
  await assertSucceeds(setDoc(doc(a, 'meldinger/main_' + A), rep(A), { merge: true }));
  await assertSucceeds(setDoc(doc(a, 'meldinger/main_' + A), rep(A, { vinder: null }), { merge: true }));
  await assertSucceeds(getDoc(doc(a, 'meldinger/main_' + A)));
  await assertSucceeds(setDoc(doc(a, 'billeder/main_' + A), { img: IMG, updatedAt: 2 }));
  await assertSucceeds(setDoc(doc(a, 'meldinger/main_' + A), { ev: 'main', hold: A, pic: 9, at: serverTimestamp() }, { merge: true }));
});
test('gæst kan ikke melde for eller skifte billede på et andet hold', async () => {
  for (const f of [anon, b, x]) {
    await assertFails(setDoc(doc(f, 'meldinger/main_' + A), rep(A)));
    await assertFails(getDoc(doc(f, 'meldinger/main_' + A)));
    await assertFails(setDoc(doc(f, 'billeder/main_' + A), { img: IMG, updatedAt: 2 }));
    await assertFails(deleteDoc(doc(f, 'billeder/main_' + A)));
  }
  await assertFails(setDoc(doc(b, 'meldinger/main_' + B), rep(A))); // eget dokument, andet holds id
  await assertFails(getDocs(collection(b, 'meldinger')));
});
test('meldinger og billeder med ugyldigt indhold afvises', async () => {
  await assertFails(setDoc(doc(a, 'meldinger/main_' + A), rep(A, { afvist: 'x' })));
  await assertFails(setDoc(doc(a, 'meldinger/main_' + A), rep(A, { vinder: 'x'.repeat(50) })));
  await assertFails(setDoc(doc(a, 'billeder/main_' + A), { img: 'https://x.dk/a.jpg', updatedAt: 2 }));
  await assertFails(setDoc(doc(a, 'billeder/main_' + A), { img: 'data:image/jpeg;base64,' + 'A'.repeat(200000), updatedAt: 2 }));
});
test('rigtigt stort billede (60 kB) godtages', () => assertSucceeds(setDoc(doc(a, 'billeder/main_' + A), { img: 'data:image/jpeg;base64,' + 'Ab+/'.repeat(15000), updatedAt: 2 })));
test('hold kan skifte telefon med koden, men ikke med en forkert', async () => {
  await assertFails(setDoc(doc(x, `adgang/main_${A}/telefoner/x`), { kode: 'FORKER' }));
  await assertFails(setDoc(doc(x, `adgang/main_${A}/telefoner/a`), { kode: 'AAAAAA' }));
  await assertSucceeds(setDoc(doc(x, `adgang/main_${A}/telefoner/x`), { kode: 'AAAAAA' }));
  await assertSucceeds(setDoc(doc(x, 'meldinger/main_' + A), rep(A)));
});
test('ny kode fra arrangøren lukker gamle telefoner ude', async () => {
  await assertSucceeds(updateDoc(doc(org, 'koder/main_' + A), { kode: 'CCCCCC' }));
  await assertFails(setDoc(doc(a, 'meldinger/main_' + A), rep(A)));
});
test('kun gendannelseskontoen kan udpege arrangøren', async () => {
  for (const f of [anon, a, org]) await assertFails(setDoc(doc(f, 'system/konto'), { uid: 'a', email: 'a' }));
  const fake = env.authenticatedContext('f', { email: REC, firebase: { sign_in_provider: 'anonymous' } }).firestore();
  await assertFails(setDoc(doc(fake, 'system/konto'), { uid: 'f', email: 'f' }));
  await assertSucceeds(setDoc(doc(rec, 'system/konto'), { uid: 'ny', email: 'ny@x.dk' }));
  await assertFails(setDoc(doc(org, 'turneringer/main'), { state: {} })); // den gamle konto mister straks adgangen
});
test('ukendte samlinger er lukkede', async () => { await assertFails(setDoc(doc(a, 'andet/x'), { a: 1 })); await assertFails(getDoc(doc(a, 'andet/x'))); });
