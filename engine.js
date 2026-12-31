// Turneringsmotor: rene funktioner der ændrer et tilstands-objekt.
// Hele turneringen ligger i ét objekt, så den kan gemmes som ét dokument.
//
// En runde består af "enheder": almindelige kampe (2 hold), byes (1 hold går direkte videre)
// og grupper (3 hold spiller alle mod alle, vinderen går videre). Grupper bruges kun i stedet
// for en bye i runden lige før finalen, så ingen går direkte i finalen.
// Fejl kastes med en kode (e.code), som siden oversætter.

export function newState(name = 'Beerpong') {
  return {
    name,
    tables: 3,
    early: false, // næste runde må starte før den forrige er færdig
    status: 'open', // open | closed | running | done
    round: 0,
    teams: [],   // {id, name, createdAt}. code sættes kun kortvarigt; store.js lægger den et sted, gæster ikke kan læse
    matches: [], // {id, round, a, b, bye, group, table, status, conf:{}, winner, disputed, startedAt, endedAt}
    groups: [],  // {id, round, teams:[3], winner, tie, endedAt}
    champion: null,
    created: false, // sat, når arrangøren har oprettet turneringen
    seq: 0,
  };
}

const err = (code, extra) => { const e = new Error(code); e.user = true; e.code = code; e.extra = extra; throw e; };
export const MAX_NAME = 25; // højeste antal tegn i et holdnavn
const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ');
const fix = (s) => { s.groups ??= []; s.early ??= false; return s; };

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

/* ---------- Hold og indstillinger ---------- */

export function addTeam(s, { id, name, code, now = Date.now() }, force = false) {
  fix(s);
  name = norm(name);
  if (s.status !== 'open' && !(force && s.status === 'closed')) err('closed');
  if (!name) err('noName');
  if (name.length > MAX_NAME) err('longName');
  if (s.teams.some((t) => t.name.toLowerCase() === name.toLowerCase())) err('nameTaken');
  s.teams.push({ id, name, ...(code ? { code } : {}), createdAt: now });
  return s;
}

export function renameTeam(s, id, name) {
  name = norm(name);
  const t = s.teams.find((x) => x.id === id) || err('noTeam');
  if (!name) err('noName');
  if (name.length > MAX_NAME && name !== t.name) err('longName');
  if (s.teams.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) err('nameTaken');
  t.name = name;
  return s;
}

export function removeTeam(s, id) {
  if (s.status === 'running' || s.status === 'done') err('started');
  s.teams = s.teams.filter((t) => t.id !== id);
  return s;
}

export function setOpen(s, open) {
  if (s.status === 'running' || s.status === 'done') err('started');
  s.status = open ? 'open' : 'closed';
  return s;
}

export function setTables(s, n) {
  fix(s);
  n = Math.floor(Number(n));
  if (!(n >= 1 && n <= 50)) err('tables');
  s.tables = n;
  assignTables(s);
  return s;
}

export function setEarly(s, on, rng = Math.random, now = Date.now()) {
  fix(s);
  s.early = !!on;
  if (s.status === 'running') { advance(s, rng, now); assignTables(s, now); }
  return s;
}

/* ---------- Runder ---------- */

// Hvor mange hold går ind i runde r (runde 1: alle hold).
export function entering(s, r) {
  if (r === 1) return s.teams.length;
  // Et hold der har vundet, men trukket sig før det kom med i næste runde, tæller ikke med.
  const next = teamsIn(s, r);
  return units(s, r - 1).filter((u) => !(u.winner && isOut(s, u.winner) && !next.has(u.winner))).length;
}
const isOut = (s, id) => !!s.teams.find((t) => t.id === id)?.withdrawn;
// Skal runden med M hold have en 3-holdsgruppe i stedet for en bye? (kun lige før/i finalen)
// Alle hold spiller i hver runde; ved ulige antal sidder ét hold over.
// (3-holdsgrupper bruges ikke længere, men koden kan stadig vise gamle turneringer, der har dem.)
const needsGroup = () => false;
const isPow2 = (n) => n >= 1 && (n & (n - 1)) === 0;
// Playoff-runde: med 9–15 hold tilbage spilles så mange kampe, at der bliver 8 til kvartfinalen;
// med 5–7 (kun hvis turneringen starter så lille) bliver der 4 til semifinalen.
export const isPlayoff = (M) => !isPow2(M) && M >= 3 && M <= 15;
const byesFor = (s, r, M) => (isPow2(M) ? 0 : M >= 9 && M <= 15 ? 16 - M : M >= 5 && M <= 8 ? 8 - M : M === 3 ? 1 : M % 2);
// Antal enheder (kampe + byes) runden ender med. Normalt efter reglerne ovenfor, men hvis et hold har
// trukket sig, efter at nogle kampe allerede er sat, holdes tallet inden for hvad der stadig kan nås.
const expectedUnits = (s, r) => {
  const M = entering(s, r); const b = byesFor(s, r, M); const U = b + (M - b) / 2;
  if (r > s.round) return U;
  const placed = teamsIn(s, r).size, R = Math.max(0, M - placed), have = units(s, r).length;
  return Math.min(Math.max(U, have + Math.ceil(R / 2)), have + R);
};
export const isFinal = (s, r) => expectedUnits(s, r) === 1;

// Alle enheder i en runde: kampe uden for grupper + grupper.
export function units(s, r) {
  fix(s);
  return [
    ...s.matches.filter((m) => m.round === r && !m.group).map((m) => ({ kind: m.bye ? 'bye' : 'match', id: m.id, teams: m.bye ? [m.a] : [m.a, m.b], winner: m.status === 'done' ? m.winner : null, endedAt: m.endedAt, ref: m })),
    ...s.groups.filter((g) => g.round === r).map((g) => ({ kind: 'group', id: g.id, teams: g.teams, winner: g.winner, endedAt: g.endedAt, ref: g })),
  ];
}
const teamsIn = (s, r) => new Set(units(s, r).flatMap((u) => u.teams));

export function start(s, rng = Math.random, now = Date.now()) {
  fix(s);
  if (s.status === 'running' || s.status === 'done') err('started');
  if (s.teams.length < 2) err('tooFew');
  s.status = 'running';
  s.round = 0;
  s.matches = [];
  s.groups = [];
  s.champion = null;
  fill(s, 1, shuffle(s.teams.map((t) => t.id), rng), true, rng, now);
  assignTables(s, now);
  return s;
}

function newMatch(s, r, a, b, group = null) {
  const m = { id: 'm' + ++s.seq, round: r, a, b, bye: false, group, table: null, status: 'waiting', conf: {}, winner: null, disputed: false, startedAt: null, endedAt: null };
  s.matches.push(m);
  s.round = Math.max(s.round, r);
  return m;
}

// Sætter ventende hold ind i runde r. pending er i den rækkefølge de skal parres.
function fill(s, r, pending, allDone, rng, now) {
  const M = entering(s, r);
  const group = needsGroup(M);
  let placed = teamsIn(s, r).size;
  pending = pending.slice();
  // Hvor mange kampe der mangler, og hvor mange byes, når alle hold er kendt.
  const target = expectedUnits(s, r) - units(s, r).length;
  let gamesLeft = (M - placed) - target;
  let byesLeft = (M - placed) - 2 * gamesLeft;
  // Når alle hold til runden er kendt, trækkes de resterende byes tilfældigt.
  if (allDone && pending.length === M - placed) {
    for (; byesLeft > 0 && pending.length; byesLeft--) {
      // Vælg helst et hold, der ikke har siddet over før.
      const had = new Set(s.matches.filter((m) => m.bye).map((m) => m.a));
      const pool = pending.filter((id) => !had.has(id));
      const list = pool.length ? pool : pending;
      const pick = list[Math.floor(rng() * list.length)];
      pending.splice(pending.indexOf(pick), 1);
      s.matches.push({ id: 'm' + ++s.seq, round: r, a: pick, b: null, bye: true, group: null, table: null, status: 'done', conf: {}, winner: pick, disputed: false, startedAt: null, endedAt: now });
      s.round = Math.max(s.round, r);
      placed++;
    }
  }
  for (;;) {
    const remaining = M - placed;
    if (group && remaining === 3) {
      if (pending.length < 3) break;
      const ts = pending.splice(0, 3);
      const g = { id: 'g' + ++s.seq, round: r, teams: ts, winner: null, tie: false, endedAt: null };
      s.groups.push(g);
      newMatch(s, r, ts[0], ts[1], g.id);
      newMatch(s, r, ts[0], ts[2], g.id);
      newMatch(s, r, ts[1], ts[2], g.id);
      placed += 3;
      break;
    }
    if (pending.length >= 2 && gamesLeft > 0 && remaining - byesLeft >= 2) {
      newMatch(s, r, pending.shift(), pending.shift());
      placed += 2; gamesLeft--;
      continue;
    }
    break;
  }
}

// Flytter vindere videre til næste runde, når reglerne tillader det.
function advance(s, rng, now) {
  for (let r = 1; r <= s.round; r++) {
    const us = units(s, r);
    if (isFinal(s, r)) {
      if (us.length === 1 && us[0].winner) { s.champion = us[0].winner; s.status = 'done'; }
      return;
    }
    const expected = expectedUnits(s, r);
    const allPlaced = us.length === expected;
    const allDone = allPlaced && us.every((u) => u.winner);
    if (!allPlaced) continue; // runden er ikke fyldt endnu
    if (!s.early && !allDone) continue;
    // Næste runde: vent til alle kampe i denne runde har fået et bord, og træk så lod blandt vinderne.
    if (!allDone && s.matches.some((m) => m.round === r && m.status === 'waiting')) continue;
    const next = teamsIn(s, r + 1);
    if (allDone && entering(s, r + 1) === 1 && !next.size) {
      // Kun ét hold tilbage, fordi de andre har trukket sig: det har vundet turneringen.
      s.champion = us.find((u) => u.winner && !isOut(s, u.winner)).winner; s.status = 'done';
      return;
    }
    let pending = us.filter((u) => u.winner && !next.has(u.winner) && !isOut(s, u.winner)).sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0)).map((u) => u.winner);
    if (!pending.length) continue;
    pending = shuffle(pending, rng);
    // Før runden er helt færdig, venter mindst ét vindende hold altid, så de første vindere ikke bare mødes.
    if (!allDone && pending.length % 2 === 0) pending.pop();
    if (!allDone && pending.length < 2) continue;
    fill(s, r + 1, pending, allDone, rng, now);
  }
}

// Fylder ledige borde med ventende kampe, i rækkefølge. Et hold spiller aldrig to kampe på én gang.
export function assignTables(s, now = Date.now()) {
  fix(s);
  if (s.status !== 'running') return s;
  const playing = s.matches.filter((m) => m.status === 'playing');
  const busy = new Set(playing.map((m) => m.table));
  const busyTeams = new Set(playing.flatMap((m) => [m.a, m.b]));
  const free = [];
  for (let t = 1; t <= s.tables; t++) if (!busy.has(t)) free.push(t);
  // En ny runde får først borde, når alle kampe i de tidligere runder har fået et bord.
  const firstRound = Math.min(...s.matches.filter((m) => m.status === 'waiting').map((m) => m.round));
  for (const m of s.matches) {
    if (!free.length) break;
    if (m.status === 'waiting' && m.round === firstRound && !busyTeams.has(m.a) && !busyTeams.has(m.b)) {
      m.table = free.shift();
      m.status = 'playing';
      m.startedAt = now;
      busyTeams.add(m.a); busyTeams.add(m.b);
    }
  }
  return s;
}

/* ---------- Hold der trækker sig ---------- */

// Et hold trækker sig midt i turneringen. Har det en kamp i gang eller i kø, vinder modstanderen uden kamp.
// Har det vundet og venter på næste runde, tages det ud, og næste runde regnes om.
export function withdraw(s, id, rng = Math.random, now = Date.now()) {
  fix(s);
  const t = s.teams.find((x) => x.id === id) || err('noTeam');
  if (s.status !== 'running') err('notRunning');
  const st = teamStatus(s, id);
  if (t.withdrawn || st.kind === 'out' || st.kind === 'champion') err('notIn');
  t.withdrawn = true;
  t.withdrawnAt = now;
  const m = s.matches.find((x) => !x.bye && x.status !== 'done' && (x.a === id || x.b === id));
  if (m) {
    const opp = m.a === id ? m.b : m.a;
    m.walkover = true;
    m.table = m.status === 'waiting' ? null : m.table;
    m.conf = { [m.a]: opp, [m.b]: opp };
    finish(s, m, opp, rng, now);
  } else {
    advance(s, rng, now);
    assignTables(s, now);
  }
  return s;
}

/* ---------- Resultater ---------- */

// Et hold melder hvem der vandt. Når begge hold siger det samme, er kampen afgjort.
export function confirm(s, matchId, teamId, winnerId, rng = Math.random, now = Date.now()) {
  fix(s);
  const m = s.matches.find((x) => x.id === matchId) || err('noMatch');
  if (m.status !== 'playing') err(m.status === 'done' ? 'decided' : 'notStarted');
  if (teamId !== m.a && teamId !== m.b) err('notYours');
  if (winnerId !== m.a && winnerId !== m.b) err('badWinner');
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

// Et hold fortryder sit valg af vinder, så længe kampen ikke er afgjort.
export function unconfirm(s, matchId, teamId) {
  fix(s);
  const m = s.matches.find((x) => x.id === matchId) || err('noMatch');
  if (m.status !== 'playing') err(m.status === 'done' ? 'decided' : 'notStarted');
  if (teamId !== m.a && teamId !== m.b) err('notYours');
  const c = { ...m.conf }; delete c[teamId]; m.conf = c; m.disputed = false;
  return s;
}

// Finder enheden i næste runde som et hold er sat ind i, og om holdet kan byttes ud dér.
function swapForward(s, r, oldW, newW) {
  const u = units(s, r + 1).find((x) => x.teams.includes(oldW));
  if (!u) return; // ikke sat videre endnu
  if (u.kind === 'match' && u.ref.status === 'waiting') {
    for (const k of ['a', 'b']) if (u.ref[k] === oldW) u.ref[k] = newW;
    u.ref.conf = {};
    return;
  }
  if (u.kind === 'group' && s.matches.filter((m) => m.group === u.id).every((m) => m.status === 'waiting')) {
    u.ref.teams = u.ref.teams.map((t) => (t === oldW ? newW : t));
    for (const m of s.matches.filter((x) => x.group === u.id)) for (const k of ['a', 'b']) if (m[k] === oldW) m[k] = newW;
    return;
  }
  if (u.kind === 'bye' && !teamsIn(s, r + 2).has(oldW)) {
    u.ref.a = u.ref.winner = newW;
    return;
  }
  err('tooLate');
}

// Arrangøren afgør eller retter en kamp.
export function adminSetWinner(s, matchId, winnerId, rng = Math.random, now = Date.now()) {
  fix(s);
  const m = s.matches.find((x) => x.id === matchId) || err('noMatch');
  if (m.bye) err('isBye');
  if (winnerId !== m.a && winnerId !== m.b) err('badWinner');
  if (m.status === 'done') {
    if (m.winner === winnerId) return s;
    if (!m.group && isFinal(s, m.round)) { m.winner = winnerId; m.conf = { [m.a]: winnerId, [m.b]: winnerId }; s.champion = winnerId; return s; }
    if (m.group) {
      const g = s.groups.find((x) => x.id === m.group);
      const before = g.winner;
      m.winner = winnerId;
      m.conf = { [m.a]: winnerId, [m.b]: winnerId };
      resolveGroup(s, g, now);
      if (before && g.winner !== before) {
        if (s.status === 'done' && s.champion === before) { s.champion = g.winner; if (!g.winner) s.status = 'running'; }
        else if (g.winner) swapForward(s, g.round, before, g.winner);
        else if (teamsIn(s, g.round + 1).has(before)) err('tooLate');
      }
    } else {
      swapForward(s, m.round, m.winner, winnerId);
      m.winner = winnerId;
      m.conf = { [m.a]: winnerId, [m.b]: winnerId };
    }
    advance(s, rng, now);
    assignTables(s, now);
    return s;
  }
  m.table = m.status === 'waiting' ? null : m.table;
  m.conf = { [m.a]: winnerId, [m.b]: winnerId };
  finish(s, m, winnerId, rng, now);
  return s;
}

// Arrangøren vælger gruppens vinder (fx ved stå lige), eller trækker lod (teamId = null).
export function setGroupWinner(s, groupId, teamId, rng = Math.random, now = Date.now()) {
  fix(s);
  const g = s.groups.find((x) => x.id === groupId) || err('noMatch');
  if (s.matches.some((m) => m.group === g.id && m.status !== 'done')) err('groupOpen');
  const st = standings(s, g), max = Math.max(...st.map((x) => x.wins));
  const tied = st.filter((x) => x.wins === max).map((x) => x.id);
  const pick = teamId ?? tied[Math.floor(rng() * tied.length)];
  if (!g.teams.includes(pick)) err('badWinner');
  const before = g.winner;
  if (before === pick) return s;
  if (before) {
    if (s.status === 'done') s.champion = pick;
    else swapForward(s, g.round, before, pick);
  }
  g.winner = pick; g.tie = false; g.endedAt = g.endedAt ?? now;
  advance(s, rng, now);
  assignTables(s, now);
  return s;
}

export function standings(s, g) {
  const games = s.matches.filter((m) => m.group === g.id);
  return g.teams.map((id) => ({ id, wins: games.filter((m) => m.status === 'done' && m.winner === id).length, played: games.filter((m) => m.status === 'done' && (m.a === id || m.b === id)).length }));
}

function resolveGroup(s, g, now) {
  const games = s.matches.filter((m) => m.group === g.id);
  if (games.some((m) => m.status !== 'done')) { g.winner = null; g.tie = false; return; }
  const st = standings(s, g);
  const top = st.filter((x) => x.wins === 2);
  g.winner = top.length === 1 ? top[0].id : null;
  g.tie = !g.winner;
  g.endedAt = now;
}

function finish(s, m, winner, rng, now) {
  m.status = 'done';
  m.winner = winner;
  m.disputed = false;
  m.endedAt = now;
  if (m.group) resolveGroup(s, s.groups.find((g) => g.id === m.group), now);
  advance(s, rng, now);
  assignTables(s, now);
}

/* ---------- Til visning ---------- */

// Holdets nuværende eller næste kamp, og plads i køen.
export function teamStatus(s, teamId) {
  fix(s);
  if (s.champion === teamId) return { kind: 'champion' };
  if (s.teams.find((t) => t.id === teamId)?.withdrawn) return { kind: 'withdrawn' };
  if (s.status !== 'running' && s.status !== 'done') return { kind: 'registered' };
  // Seneste runde holdet er med i
  let r = 0;
  for (let i = 1; i <= s.round; i++) if (teamsIn(s, i).has(teamId)) r = i;
  if (!r) return { kind: 'out' };
  const u = units(s, r).find((x) => x.teams.includes(teamId));
  if (u.kind === 'bye') return { kind: 'bye', round: r };
  const mine = s.matches.filter((m) => m.round === r && (m.a === teamId || m.b === teamId));
  const playing = mine.find((m) => m.status === 'playing');
  if (playing) return { kind: 'playing', match: playing, group: u.kind === 'group' ? u.ref : null };
  const waitingM = mine.find((m) => m.status === 'waiting');
  if (waitingM) {
    const q = s.matches.filter((m) => m.status === 'waiting');
    return { kind: 'waiting', match: waitingM, place: q.indexOf(waitingM) + 1, group: u.kind === 'group' ? u.ref : null };
  }
  if (u.kind === 'group' && !u.winner) return { kind: u.ref.tie ? 'groupTie' : 'groupWait', group: u.ref };
  if (u.winner === teamId) return { kind: 'won', round: r };
  const last = mine[mine.length - 1];
  return { kind: 'out', match: last, group: u.kind === 'group' ? u.ref : null };
}

// Navn på runden ud fra hvor mange hold der går ind i den.
// Hele turneringens forløb: kendte runder og de forventede runder frem til finalen.
export function roundPlan(s) {
  const out = [];
  let M = s.teams.length;
  for (let r = 1; M > 1 && r < 40; r++) {
    if (r <= s.round) M = entering(s, r);
    const b = byesFor(s, r, M);
    const games = (M - b) / 2;
    const ms = s.matches.filter((m) => m.round === r && !m.bye);
    out.push({ r, teams: M, games, byes: b, done: ms.filter((m) => m.status === 'done').length, key: isPlayoff(M) && M > 3 ? 'playoff' : (games + b) === 1 ? 'final' : (games + b) === 2 ? 'semi' : (games + b) === 4 ? 'quarter' : 'round' });
    M = games + b;
  }
  return out;
}

export function roundKey(s, r) {
  const M = entering(s, r);
  if (isPlayoff(M) && M > 3) return 'playoff';
  const u = expectedUnits(s, r);
  if (u === 1) return 'final';
  if (u === 2) return 'semi';
  if (u === 4) return 'quarter';
  return 'round';
}
