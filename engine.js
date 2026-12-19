// Turneringsmotor: rene funktioner der ændrer et tilstands-objekt.
// Hele turneringen ligger i ét objekt, så den kan gemmes som ét dokument.

export function newState(name = 'Beerpong-turnering') {
  return {
    name,
    tables: 3,
    status: 'open', // open | closed | running | done
    round: 0,
    teams: [],   // {id, name, codeHash, createdAt}
    matches: [], // {id, round, n, a, b, bye, table, status, conf:{}, winner, disputed, startedAt, endedAt}
    champion: null,
    pinHash: null,
    seq: 0,
  };
}

const err = (m) => { const e = new Error(m); e.user = true; throw e; };
const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ');

export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function teamName(s, id) {
  return s.teams.find((t) => t.id === id)?.name ?? '?';
}

export function addTeam(s, { id, name, codeHash, now = Date.now() }) {
  name = norm(name);
  if (s.status !== 'open') err('Tilmeldingen er lukket.');
  if (!name) err('Skriv et holdnavn.');
  if (name.length > 40) err('Holdnavnet må højst være 40 tegn.');
  if (s.teams.some((t) => t.name.toLowerCase() === name.toLowerCase())) err('Det holdnavn er taget. Vælg et andet.');
  s.teams.push({ id, name, codeHash, createdAt: now });
  return s;
}

export function renameTeam(s, id, name) {
  name = norm(name);
  const t = s.teams.find((x) => x.id === id) || err('Holdet findes ikke.');
  if (!name) err('Skriv et holdnavn.');
  if (s.teams.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) err('Det holdnavn er taget.');
  t.name = name;
  return s;
}

export function removeTeam(s, id) {
  if (s.status === 'running' || s.status === 'done') err('Hold kan ikke fjernes, når turneringen er i gang.');
  s.teams = s.teams.filter((t) => t.id !== id);
  return s;
}

export function setOpen(s, open) {
  if (s.status === 'running' || s.status === 'done') err('Turneringen er allerede startet.');
  s.status = open ? 'open' : 'closed';
  return s;
}

export function setTables(s, n) {
  n = Math.floor(Number(n));
  if (!(n >= 1 && n <= 50)) err('Antal borde skal være mellem 1 og 50.');
  s.tables = n;
  assignTables(s);
  return s;
}

export function start(s, rng = Math.random, now = Date.now()) {
  if (s.status === 'running' || s.status === 'done') err('Turneringen er allerede startet.');
  if (s.teams.length < 2) err('Der skal mindst være 2 hold.');
  s.status = 'running';
  s.round = 0;
  s.matches = [];
  s.champion = null;
  makeRound(s, s.teams.map((t) => t.id), rng, now);
  return s;
}

// Laver næste runde ud fra de hold der stadig er med.
// Ulige antal: et tilfældigt hold går direkte videre (bye).
function makeRound(s, ids, rng, now) {
  if (ids.length === 1) {
    s.champion = ids[0];
    s.status = 'done';
    return;
  }
  s.round += 1;
  const order = shuffle(ids, rng);
  let n = 0;
  if (order.length % 2 === 1) {
    // Helst et hold der ikke har haft en bye før.
    const had = new Set(s.matches.filter((m) => m.bye).map((m) => m.a));
    const pool = order.filter((id) => !had.has(id));
    const pick = (pool.length ? pool : order)[Math.floor(rng() * (pool.length || order.length))];
    const [bye] = order.splice(order.indexOf(pick), 1);
    s.matches.push({ id: 'm' + ++s.seq, round: s.round, n: ++n, a: bye, b: null, bye: true, table: null,
      status: 'done', conf: {}, winner: bye, disputed: false, startedAt: null, endedAt: now });
  }
  for (let i = 0; i < order.length; i += 2) {
    s.matches.push({ id: 'm' + ++s.seq, round: s.round, n: ++n, a: order[i], b: order[i + 1], bye: false,
      table: null, status: 'waiting', conf: {}, winner: null, disputed: false, startedAt: null, endedAt: null });
  }
  assignTables(s, now);
}

// Fylder ledige borde med ventende kampe, i rækkefølge.
export function assignTables(s, now = Date.now()) {
  if (s.status !== 'running') return s;
  const busy = new Set(s.matches.filter((m) => m.status === 'playing').map((m) => m.table));
  const free = [];
  for (let t = 1; t <= s.tables; t++) if (!busy.has(t)) free.push(t);
  for (const m of s.matches) {
    if (!free.length) break;
    if (m.status === 'waiting') {
      m.table = free.shift();
      m.status = 'playing';
      m.startedAt = now;
    }
  }
  return s;
}

// Et hold melder hvem der vandt. Når begge hold siger det samme, er kampen afgjort.
export function confirm(s, matchId, teamId, winnerId, rng = Math.random, now = Date.now()) {
  const m = s.matches.find((x) => x.id === matchId) || err('Kampen findes ikke.');
  if (m.status !== 'playing') err(m.status === 'done' ? 'Kampen er allerede afgjort.' : 'Kampen er ikke startet endnu.');
  if (teamId !== m.a && teamId !== m.b) err('Dit hold spiller ikke i denne kamp.');
  if (winnerId !== m.a && winnerId !== m.b) err('Ugyldig vinder.');
  m.conf = { ...m.conf, [teamId]: winnerId };
  const ca = m.conf[m.a], cb = m.conf[m.b];
  if (ca && cb) {
    if (ca === cb) finish(s, m, ca, rng, now);
    else m.disputed = true;
  } else {
    m.disputed = false;
  }
  return s;
}

// Arrangøren afgør en kamp (fx ved uenighed). Kan også rette en afgjort kamp i den aktuelle runde.
export function adminSetWinner(s, matchId, winnerId, rng = Math.random, now = Date.now()) {
  const m = s.matches.find((x) => x.id === matchId) || err('Kampen findes ikke.');
  if (m.bye) err('Et hold der går direkte videre, har ingen modstander.');
  if (winnerId !== m.a && winnerId !== m.b) err('Ugyldig vinder.');
  if (m.status === 'done') {
    if (m.winner === winnerId) return s;
    if (m.round !== s.round || s.status !== 'running') {
      // Rettelse i en tidligere runde: byt vinderen ind i næste kamp, hvis den ikke er startet.
      const next = s.matches.find((x) => x.round === m.round + 1 && (x.a === m.winner || x.b === m.winner));
      const ok = next && (next.status === 'waiting' || (next.bye && next.round === s.round && s.status === 'running'));
      if (!ok) err('Kampen kan ikke rettes, fordi vinderen allerede har spillet sin næste kamp.');
      for (const k of ['a', 'b']) if (next[k] === m.winner) next[k] = winnerId;
      if (next.bye) next.winner = winnerId;
    }
    m.winner = winnerId;
    m.conf = { [m.a]: winnerId, [m.b]: winnerId };
    return s;
  }
  if (m.status === 'waiting') { m.table = null; }
  m.conf = { [m.a]: winnerId, [m.b]: winnerId };
  finish(s, m, winnerId, rng, now);
  return s;
}

function finish(s, m, winner, rng, now) {
  m.status = 'done';
  m.winner = winner;
  m.disputed = false;
  m.endedAt = now;
  const cur = s.matches.filter((x) => x.round === s.round);
  if (cur.every((x) => x.status === 'done')) {
    makeRound(s, cur.map((x) => x.winner), rng, now);
  } else {
    assignTables(s, now);
  }
}

// Til visning: holdets nuværende eller næste kamp, og plads i køen.
export function teamStatus(s, teamId) {
  if (s.champion === teamId) return { kind: 'champion' };
  const mine = s.matches.filter((m) => m.a === teamId || m.b === teamId);
  const last = mine[mine.length - 1];
  if (!last) return { kind: s.status === 'running' ? 'out' : 'registered' };
  if (last.status === 'done') {
    if (last.winner !== teamId) return { kind: 'out', match: last };
    return { kind: last.bye ? 'bye' : 'won', match: last };
  }
  if (last.status === 'playing') return { kind: 'playing', match: last };
  const waiting = s.matches.filter((m) => m.status === 'waiting');
  return { kind: 'waiting', match: last, place: waiting.indexOf(last) + 1 };
}

export function roundName(s, r) {
  const left = s.matches.filter((m) => m.round === r).reduce((n, m) => n + (m.bye ? 1 : 2), 0);
  if (left === 2) return 'Finale';
  if (left <= 4) return 'Semifinale';
  if (left <= 8) return 'Kvartfinale';
  return 'Runde ' + r;
}
