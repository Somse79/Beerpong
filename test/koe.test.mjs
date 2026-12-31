// Tester, hvordan ventende tilmeldinger og meldinger føres ind i turneringen. Kør: node --test test/koe.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { applyQueue, takeSecrets, hasSecrets } from '../store.js';
import * as E from '../engine.js';

const reg = (hold, name, o = {}) => ({ kind: 'reg', key: 'main_' + hold, hold, name, chance: null, pic: null, at: 1, ...o });
const mel = (hold, kamp, vinder, o = {}) => ({ kind: 'mel', key: 'main_' + hold, hold, kamp, vinder, at: 2, ...o });
const running = () => { let s = applyQueue(E.newState(), [reg('a', 'A'), reg('b', 'B'), reg('c', 'C'), reg('d', 'D')]).s; E.start(s); return s; };

test('to hold med samme navn samtidig: det sidste afvises', () => {
  const { s, rejected } = applyQueue(E.newState(), [reg('a', 'Alfa', { chance: 40, pic: 7 }), reg('b', 'alfa'), reg('c', 'Beta')]);
  assert.deepEqual(s.teams.map((x) => x.id), ['a', 'c']); assert.equal(s.teams[0].chance, 40); assert.equal(s.teams[0].pic, 7);
  assert.deepEqual(rejected.map((x) => [x.hold, x.why]), [['b', 'nameTaken']]);
});
test('sendt før lukning tages med; efter start afvises', () => {
  const s = E.setOpen(E.newState(), false); assert.equal(applyQueue(s, [reg('a', 'A')]).s.teams.length, 1);
  assert.equal(applyQueue(running(), [reg('z', 'Z')]).rejected[0].why, 'closed');
});
test('samme tilmelding to gange giver ét hold', () => { assert.equal(applyQueue(E.newState(), [reg('a', 'A'), reg('a', 'A')]).s.teams.length, 1); });
test('et hold kan ikke melde i andres kamp eller pege på et fremmed hold', () => {
  const s = running(), [m1, m2] = s.matches;
  const out = applyQueue(s, [mel(m1.a, m2.id, m2.a), mel(m1.a, m1.id, m2.a), mel('ukendt', m1.id, m1.a), mel(m1.a, 'm99', m1.a)]).s;
  assert.deepEqual(out.matches, s.matches);
});
test('uenighed markeres, fortryd virker, enighed afgør', () => {
  let s = running(); const m = s.matches[0], at = () => s.matches.find((x) => x.id === m.id);
  s = applyQueue(s, [mel(m.a, m.id, m.a), mel(m.b, m.id, m.b)]).s; assert.equal(at().disputed, true);
  s = applyQueue(s, [mel(m.b, m.id, null)]).s; assert.deepEqual(at().conf, { [m.a]: m.a });
  s = applyQueue(s, [mel(m.b, m.id, m.a, { pic: 9 })]).s; assert.equal(at().winner, m.a); assert.equal(s.teams.find((x) => x.id === m.b).pic, 9);
});
test('koder og kode-hash fjernes fra gamle turneringer', () => {
  const s = { pinHash: 'x', teams: [{ id: 'a', name: 'A', code: 'ABCD', codeHash: 'y' }] };
  assert(hasSecrets(s)); assert.deepEqual([...takeSecrets(s)], [['a', 'ABCD']]);
  assert.deepEqual(s, { created: true, teams: [{ id: 'a', name: 'A' }] }); assert(!hasSecrets(s));
});
