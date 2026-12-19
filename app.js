import { openStore } from './store.js';
import { tournamentId } from './config.js';
import * as E from './engine.js';

const $ = (id) => document.getElementById(id);
const app = $('app');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const ss = {
  get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); } catch {} },
};
const ME_KEY = 'beerpong-mitholdt-' + (tournamentId || 'main');
const ADMIN_KEY = 'beerpong-admin-' + (tournamentId || 'main');

let store, S = null, loaded = false, flash = null;
let me = ls.get(ME_KEY); // {id, code}

async function hash(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode((tournamentId || 'main') + ':' + text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function makeCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(4));
  return [...r].map((x) => abc[x % abc.length]).join('');
}
const uid = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const view = () => (['hold', 'skaerm', 'admin'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'hold');
const isAdmin = () => S?.pinHash && ss.get(ADMIN_KEY) === S.pinHash;
const myTeam = () => (me && S?.teams.find((t) => t.id === me.id)) || null;
const mins = (t) => (t ? Math.max(0, Math.floor((Date.now() - t) / 60000)) : 0);
const tn = (id) => esc(E.teamName(S, id));

// Fast tilfældighed pr. handling, så den viste og den gemte lodtrækning bliver ens.
function rngFrom(seed) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

async function act(fn, okMsg) {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const run = (s) => fn(s, rngFrom(seed));
  // Vis ændringen med det samme, mens den gemmes i baggrunden.
  if (S) {
    try { S = run(structuredClone(S)) ?? S; flash = { text: 'Gemmer…' }; render(); }
    catch (e) { if (e.user) { flash = { text: e.message, err: true }; render(); return null; } }
  }
  try {
    const out = await store.update(run);
    flash = okMsg ? { text: okMsg } : null;
    return out;
  } catch (e) {
    flash = { text: e.user ? e.message : 'Noget gik galt: ' + (e.message || e), err: true };
    if (!e.user) console.error(e);
    render();
    return null;
  }
}

// Bekræftelsesdialog bygget ind i siden.
function ask(title, body, yes = 'OK', value = null) {
  const d = $('dlg');
  $('dlgIn').hidden = value === null;
  $('dlgV').value = value ?? '';
  $('dlgT').textContent = title;
  $('dlgB').textContent = body;
  $('dlgYes').textContent = yes;
  d.showModal();
  return new Promise((res) => {
    const done = (v) => { d.close(); $('dlgYes').onclick = $('dlgNo').onclick = null; res(v); };
    $('dlgYes').onclick = () => done(value === null ? true : $('dlgV').value);
    $('dlgNo').onclick = () => done(false);
    d.oncancel = () => done(false);
  });
}

/* ---------- Fælles visninger ---------- */

function tablesHTML(screen) {
  const playing = S.matches.filter((m) => m.status === 'playing');
  const max = Math.max(S.tables, ...playing.map((m) => m.table), 0);
  let out = '';
  for (let t = 1; t <= max; t++) {
    const m = playing.find((x) => x.table === t);
    const extra = t > S.tables ? ' (lukker efter kampen)' : '';
    if (!m) { out += `<div class="tbl"><div class="no">Bord ${t}${extra}</div><div class="vs mute">Ledigt</div></div>`; continue; }
    const cls = (id) => (me && id === me.id ? ' class="mine"' : '');
    const st = m.disputed ? '<span class="tag red">Uenige om vinderen</span>'
      : Object.keys(m.conf).length ? '<span class="tag">Venter på bekræftelse</span>'
      : `<span class="tag live">I gang · ${mins(m.startedAt)} min</span>`;
    out += `<div class="tbl on${m.disputed ? ' disp' : ''}"><div class="no">Bord ${t}${extra}</div>
      <div class="vs"><b${cls(m.a)}>${tn(m.a)}</b><span>mod</span><b${cls(m.b)}>${tn(m.b)}</b></div><div>${st}</div></div>`;
  }
  return `<div class="tables${screen ? ' screen' : ''}">${out}</div>`;
}

function queueHTML(limit = 99) {
  const w = S.matches.filter((m) => m.status === 'waiting');
  if (!w.length) return '<p class="mute">Ingen kampe venter.</p>';
  const items = w.slice(0, limit).map((m) => `<li><b>${tn(m.a)}</b> mod <b>${tn(m.b)}</b></li>`).join('');
  return `<ol class="queue">${items}</ol>${w.length > limit ? `<p class="mute">+ ${w.length - limit} kampe mere</p>` : ''}`;
}

function bracketHTML() {
  if (!S.matches.length) return '';
  let cols = '';
  for (let r = 1; r <= S.round; r++) {
    const ms = S.matches.filter((m) => m.round === r);
    cols += `<div class="rnd"><h3>${esc(E.roundName(S, r))}</h3>${ms.map((m) => {
      if (m.bye) return `<div class="m"><div><span class="w">${tn(m.a)}</span><span class="tag">Direkte videre</span></div></div>`;
      const c = (id) => (m.status !== 'done' ? '' : m.winner === id ? 'w' : 'l');
      const tag = m.status === 'playing' ? `<span class="tag live">Bord ${m.table}</span>` : m.status === 'waiting' ? '<span class="tag">I kø</span>' : '';
      return `<div class="m"><div><span class="${c(m.a)}">${tn(m.a)}</span>${tag}</div><div><span class="${c(m.b)}">${tn(m.b)}</span></div></div>`;
    }).join('')}</div>`;
  }
  return `<div class="bracket">${cols}</div>`;
}

function champHTML() {
  return S.status === 'done' ? `<div class="champ"><div class="mute" style="color:#fff">Vinder af ${esc(S.name)}</div><div class="big">${tn(S.champion)}</div></div>` : '';
}

function overviewHTML() {
  if (S.status === 'open' || S.status === 'closed') {
    return `<section><div class="wrap"><h2>Tilmeldte hold (${S.teams.length})</h2>
      <ul class="teams">${S.teams.map((t) => `<li><span class="grow${me && t.id === me.id ? ' mine' : ''}">${esc(t.name)}</span></li>`).join('') || '<li class="mute">Ingen hold endnu.</li>'}</ul></div></section>`;
  }
  return `<section><div class="wrap">${champHTML()}
    ${S.status === 'running' ? `<h2>Borde</h2>${tablesHTML()}<h2 style="margin-top:28px">Næste kampe</h2>${queueHTML(8)}` : ''}</div></section>
    <section><div class="wrap"><h2>Turneringsplan</h2>${bracketHTML()}</div></section>`;
}

const flashHTML = () => (flash ? `<div class="msg${flash.err ? ' err' : ''}" role="status">${esc(flash.text)}</div>` : '');

/* ---------- Mit hold ---------- */

function teamCard(t) {
  const st = E.teamStatus(S, t.id);
  const m = st.match;
  const opp = m ? (m.a === t.id ? m.b : m.a) : null;
  let body = '';
  switch (st.kind) {
    case 'registered':
      body = `<p class="big">I er tilmeldt</p><p>Turneringen starter, når arrangøren lukker tilmeldingen. Hold siden åben, så ser I jeres første kamp her.</p>`; break;
    case 'waiting':
      body = `<p class="big">I er nr. ${st.place} i køen</p><p>Næste kamp: mod <b>${tn(opp)}</b>. I får et bord, så snart et bliver ledigt.</p>`; break;
    case 'playing': {
      const mine = m.conf[t.id], theirs = m.conf[opp];
      let ctl;
      if (mine && !m.disputed) {
        ctl = `<p>I har meldt <b>${tn(mine)}</b> som vinder. Venter på at <b>${tn(opp)}</b> bekræfter.</p>
          <div class="row"><button data-a="win" data-w="${esc(mine === t.id ? opp : t.id)}">Ret: ${mine === t.id ? tn(opp) : 'vi'} vandt</button></div>`;
      } else {
        ctl = `${m.disputed ? '<div class="msg err">I er uenige om vinderen. Tal sammen og vælg igen, eller find arrangøren.</div>' : theirs ? `<p><b>${tn(opp)}</b> har meldt <b>${tn(theirs)}</b> som vinder. Bekræft herunder.</p>` : '<p>Når kampen er slut, vælger I hvem der vandt. Begge hold skal melde det samme.</p>'}
          <div class="row"><button class="ok grow" data-a="win" data-w="${esc(t.id)}">Vi vandt</button><button class="grow" data-a="win" data-w="${esc(opp)}">${tn(opp)} vandt</button></div>`;
      }
      body = `<p class="big">Spil nu på bord ${m.table}</p><p>Mod <b>${tn(opp)}</b> · ${esc(E.roundName(S, m.round))}</p>${ctl}`; break;
    }
    case 'bye': body = `<p class="big">I går direkte videre</p><p>Der var et ulige antal hold, og I blev trukket til at gå videre uden kamp. Næste runde starter, når de andre kampe er færdige.</p>`; break;
    case 'won': body = `<p class="big">I vandt!</p><p>Næste runde starter, når alle kampe i denne runde er færdige.</p>`; break;
    case 'out': body = `<p class="big">I er ude</p><p>${opp ? `I tabte til <b>${tn(opp)}</b>. ` : ''}Tak for kampen!</p>`; break;
    case 'champion': body = `<p class="big">I vandt turneringen!</p>`; break;
  }
  return `<div class="card"><div class="row"><h2 class="grow" style="margin:0">${esc(t.name)}</h2><span>Holdkode <span class="code">${esc(me.code)}</span></span></div>
    <div style="margin-top:12px">${body}</div>${flashHTML()}
    <p class="mute" style="font-size:14px;margin-bottom:0">Brug holdkoden, hvis I vil følge holdet på en anden telefon. <button data-a="logout" style="min-height:36px;padding:0 10px;font-size:14px">Skift hold</button></p></div>`;
}

function joinForm() {
  if (!S.teams.length) return '';
  return `<details style="margin-top:16px"><summary>Allerede tilmeldt? Følg jeres hold på denne telefon</summary>
    <form id="join" class="row" style="margin-top:10px;align-items:end">
      <div class="grow"><label for="jTeam">Hold</label><select id="jTeam">${S.teams.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></div>
      <div style="flex:0 1 140px"><label for="jCode">Holdkode</label><input id="jCode" autocomplete="off" maxlength="4" style="text-transform:uppercase"></div>
      <button class="pri">Følg hold</button></form></details>`;
}

function holdView() {
  const t = myTeam();
  let top;
  if (t) top = teamCard(t);
  else if (S.status === 'open') {
    top = `<div class="card"><p class="big" style="margin-top:0">Tilmeld jeres hold</p>
      <p>To spillere pr. hold. I skal kun bruge et holdnavn.</p>
      <form id="reg" class="row" style="align-items:end"><div class="grow"><label for="rName">Holdnavn</label><input id="rName" maxlength="40" autocomplete="off" required></div>
      <button class="pri">Tilmeld</button></form>${flashHTML()}${joinForm()}</div>`;
  } else {
    top = `<div class="card"><p class="big" style="margin-top:0">Tilmeldingen er lukket</p><p>Er I tilmeldt, kan I følge jeres hold med holdkoden.</p>${flashHTML()}${joinForm()}</div>`;
  }
  return `<div class="hero"><div class="wrap">${top}</div></div>${overviewHTML()}`;
}

/* ---------- Storskærm ---------- */

function screenView() {
  const link = location.href.split('#')[0] + '#hold';
  const head = S.status === 'open' || S.status === 'closed'
    ? `<div class="card"><p class="big" style="margin-top:0">${S.teams.length} hold tilmeldt</p><p>${S.status === 'open' ? `Tilmeld jer på <b style="overflow-wrap:anywhere">${esc(link)}</b>` : 'Tilmeldingen er lukket. Turneringen starter snart.'}</p></div>`
    : S.status === 'done' ? champHTML()
    : `<div class="card">${tablesHTML(true)}</div>`;
  const rest = S.status === 'running'
    ? `<section><div class="wrap cols"><div><h2>Turneringsplan</h2>${bracketHTML()}</div><div><h2>Næste kampe</h2>${queueHTML(12)}</div></div></section>`
    : S.status === 'done' ? `<section><div class="wrap"><h2>Turneringsplan</h2>${bracketHTML()}</div></section>`
    : overviewHTML();
  return `<div class="hero"><div class="wrap">${head}</div></div>${rest}`;
}

/* ---------- Arrangør ---------- */

function adminView() {
  if (!S || !S.pinHash) {
    return `<div class="hero"><div class="wrap"><div class="card"><p class="big" style="margin-top:0">Opret turneringen</p>
      <form id="setup" style="display:grid;gap:12px">
        <div><label for="sName">Turneringens navn</label><input id="sName" value="${esc(S?.name || 'Beerpong-turnering')}" maxlength="60" required></div>
        <div><label for="sPin">Arrangør-kode (mindst 4 tegn, bruges til at åbne denne side)</label><input id="sPin" type="password" minlength="4" required autocomplete="new-password"></div>
        <button class="pri">Opret</button></form>${flashHTML()}</div></div></div>`;
  }
  if (!isAdmin()) {
    return `<div class="hero"><div class="wrap"><div class="card"><p class="big" style="margin-top:0">Arrangør</p>
      <form id="login" class="row" style="align-items:end"><div class="grow"><label for="lPin">Arrangør-kode</label><input id="lPin" type="password" autocomplete="current-password" required></div><button class="pri">Lås op</button></form>${flashHTML()}</div></div></div>`;
  }
  const link = location.href.split('#')[0] + '#hold';
  const pre = S.status === 'open' || S.status === 'closed';
  const statusTxt = { open: 'Tilmeldingen er åben', closed: 'Tilmeldingen er lukket', running: `Turneringen kører · ${E.roundName(S, S.round)}`, done: 'Turneringen er slut' }[S.status];
  const live = S.matches.filter((m) => m.status !== 'done').sort((a, b) => (b.disputed - a.disputed) || ((a.status === 'playing') ? -1 : 1));
  const doneCur = S.status === 'running' ? S.matches.filter((m) => m.status === 'done' && !m.bye).reverse() : [];
  const mrow = (m, fix) => `<li><span class="grow">${m.status === 'playing' ? `Bord ${m.table}: ` : m.status === 'waiting' ? 'I kø: ' : ''}<b>${tn(m.a)}</b> mod <b>${tn(m.b)}</b>
      ${m.disputed ? '<span class="tag red">Uenige</span>' : ''}${fix ? ` <span class="tag">Vinder: ${tn(m.winner)}</span>` : ''}</span>
      ${[m.a, m.b].map((id) => { const sel = m.winner === id || (!fix && m.conf[m.a] === id && m.conf[m.b] === id); return `<button data-a="setw" data-m="${esc(m.id)}" data-w="${esc(id)}"${sel ? ' class="ok" aria-pressed="true"' : ''}>${sel ? '✓ ' : ''}${tn(id)} vandt</button>`; }).join('')}</li>`;
  return `<div class="hero"><div class="wrap"><div class="card">
    <div class="row"><p class="big grow" style="margin:0">${esc(statusTxt)}</p>
      ${S.status === 'open' ? '<button data-a="close">Luk tilmelding</button>' : ''}
      ${S.status === 'closed' ? '<button data-a="open">Åbn tilmelding igen</button>' : ''}
      ${pre ? `<button class="pri" data-a="start" ${S.teams.length < 2 ? 'disabled' : ''}>Start turneringen</button>` : ''}</div>
    ${flashHTML()}
    <div class="row" style="margin-top:18px;align-items:end">
      <div><label>Antal borde</label><div class="stepper"><button data-a="tbl" data-d="-1" aria-label="Færre borde">−</button><output>${S.tables}</output><button data-a="tbl" data-d="1" aria-label="Flere borde">+</button></div></div>
      <form id="nameF" class="row grow" style="align-items:end"><div class="grow"><label for="aName">Navn</label><input id="aName" value="${esc(S.name)}" maxlength="60"></div><button>Gem navn</button></form>
    </div>
    <div class="row" style="margin-top:14px"><span class="grow">Tilmeldingslink: <b style="overflow-wrap:anywhere">${esc(link)}</b></span><button data-a="copy">Kopiér link</button></div>
  </div></div></div>
  ${S.status === 'running' ? `<section><div class="wrap"><h2>Kampe</h2><p class="mute">Hold bekræfter selv vinderen. Brug knapperne ved uenighed, eller hvis et hold ikke dukker op.</p>
    <ul class="teams">${live.map((m) => mrow(m)).join('')}</ul>
    ${doneCur.length ? `<h3 style="margin:20px 0 8px">Afgjorte kampe (kan rettes, så længe vinderen ikke har spillet sin næste kamp)</h3><ul class="teams">${doneCur.map((m) => mrow(m, true)).join('')}</ul>` : ''}</div></section>` : ''}
  <section><div class="wrap"><h2>Hold (${S.teams.length})</h2>
    ${pre ? `<form id="addF" class="row" style="align-items:end;margin-bottom:12px"><div class="grow"><label for="addName">Tilføj hold manuelt</label><input id="addName" maxlength="40" autocomplete="off"></div><button>Tilføj</button></form>` : ''}
    <ul class="teams">${S.teams.map((t) => `<li><span class="grow">${esc(t.name)}</span><button data-a="ren" data-t="${esc(t.id)}">Omdøb</button><button data-a="newcode" data-t="${esc(t.id)}">Ny kode</button>${pre ? `<button data-a="rm" data-t="${esc(t.id)}">Fjern</button>` : ''}</li>`).join('') || '<li class="mute">Ingen hold endnu.</li>'}</ul></div></section>
  ${S.matches.length ? `<section><div class="wrap"><h2>Turneringsplan</h2>${champHTML()}${bracketHTML()}</div></section>` : ''}
  <section><div class="wrap"><h2>Nulstil</h2><div class="row">
    <button data-a="restart" ${S.matches.length ? '' : 'disabled'}>Start forfra med samme hold</button>
    <button data-a="wipe">Slet alle hold og kampe</button>
    <button data-a="lock">Lås arrangørsiden</button></div></div></section>`;
}

/* ---------- Render ---------- */

function render() {
  const v = view();
  document.querySelectorAll('nav a').forEach((a) => { if (a.dataset.v === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (!loaded) return;
  $('title').textContent = S?.name || 'Beerpong-turnering';
  document.title = S?.name || 'Beerpong-turnering';
  // Bevar hvad der er skrevet i felter, når siden tegnes igen.
  const keep = {}; const foc = document.activeElement?.id;
  app.querySelectorAll('input,select').forEach((e) => { if (e.id) keep[e.id] = e.value; });
  if (v === 'admin') app.innerHTML = adminView();
  else if (!S || !S.pinHash) app.innerHTML = `<div class="hero"><div class="wrap"><div class="card"><p class="big" style="margin-top:0">Turneringen er ikke oprettet endnu</p><p>Arrangøren opretter den under <a href="#admin">Arrangør</a>.</p></div></div></div>`;
  else app.innerHTML = v === 'skaerm' ? screenView() : holdView();
  for (const [id, val] of Object.entries(keep)) { const e = $(id); if (e && e.type !== 'password') e.value = val; }
  if (foc && $(foc)) $(foc).focus();
}

/* ---------- Handlinger ---------- */

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.id;
  flash = null;
  if (f === 'reg') {
    const name = $('rName').value;
    const id = uid(), code = makeCode(), codeHash = await hash(code);
    const ok = await act((s) => E.addTeam(s, { id, name, codeHash }));
    if (ok) { me = { id, code }; ls.set(ME_KEY, me); $('rName').value = ''; flash = { text: `Velkommen! Jeres holdkode er ${code}. Skriv den ned.` }; }
  } else if (f === 'join') {
    const id = $('jTeam').value, code = $('jCode').value.trim().toUpperCase();
    const t = S.teams.find((x) => x.id === id);
    if (t && t.codeHash === await hash(code)) { me = { id, code }; ls.set(ME_KEY, me); flash = null; }
    else flash = { text: 'Forkert holdkode. Arrangøren kan lave en ny.', err: true };
  } else if (f === 'setup') {
    const pin = $('sPin').value, name = $('sName').value.trim() || 'Beerpong-turnering';
    if (pin.length < 4) { flash = { text: 'Koden skal være mindst 4 tegn.', err: true }; return render(); }
    const ph = await hash('admin:' + pin);
    const ok = await act((s) => { if (s.pinHash) { const er = new Error('Turneringen er allerede oprettet.'); er.user = true; throw er; } s.name = name; s.pinHash = ph; return s; });
    if (ok) ss.set(ADMIN_KEY, ph);
  } else if (f === 'login') {
    const ph = await hash('admin:' + $('lPin').value);
    if (ph === S.pinHash) ss.set(ADMIN_KEY, ph); else flash = { text: 'Forkert kode.', err: true };
  } else if (f === 'nameF') {
    const name = $('aName').value.trim();
    if (name) await act((s) => { s.name = name; return s; }, 'Navnet er gemt.');
  } else if (f === 'addF') {
    const name = $('addName').value, id = uid(), code = makeCode(), codeHash = await hash(code);
    const ok = await act((s) => { const was = s.status; s.status = 'open'; E.addTeam(s, { id, name, codeHash }); s.status = was; return s; });
    if (ok) { $('addName').value = ''; flash = { text: `${name.trim()} er tilføjet. Holdkode: ${code}` }; }
  }
  render();
});

app.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-a]');
  if (!b) return;
  const a = b.dataset.a;
  flash = null;
  b.classList.add('busy');
  if (a === 'win') {
    const t = myTeam(); if (!t) return;
    if (t.codeHash !== await hash(me.code)) { flash = { text: 'Holdkoden passer ikke længere. Bed arrangøren om en ny.', err: true }; return render(); }
    const m = E.teamStatus(S, t.id).match;
    await act((s, r) => E.confirm(s, m.id, t.id, b.dataset.w, r));
  } else if (a === 'logout') {
    if (await ask('Skift hold?', `Husk holdkoden ${me.code}, hvis I vil tilbage til holdet.`, 'Skift')) { me = null; ls.del(ME_KEY); }
  } else if (a === 'close') await act((s) => E.setOpen(s, false), 'Tilmeldingen er lukket.');
  else if (a === 'open') await act((s) => E.setOpen(s, true), 'Tilmeldingen er åben igen.');
  else if (a === 'start') {
    if (await ask('Start turneringen?', `${S.teams.length} hold trækkes tilfældigt mod hinanden på ${S.tables} borde. Tilmeldingen lukkes.`, 'Start')) await act((s, r) => E.start(s, r), 'Turneringen er i gang!');
  } else if (a === 'tbl') await act((s) => E.setTables(s, s.tables + Number(b.dataset.d)));
  else if (a === 'copy') {
    try { await navigator.clipboard.writeText(location.href.split('#')[0] + '#hold'); flash = { text: 'Linket er kopieret.' }; } catch { flash = { text: 'Kunne ikke kopiere. Markér linket og kopiér det selv.', err: true }; }
  } else if (a === 'setw') await act((s, r) => E.adminSetWinner(s, b.dataset.m, b.dataset.w, r), `${E.teamName(S, b.dataset.w)} er sat som vinder.`);
  else if (a === 'rm') {
    if (await ask('Fjern hold?', `${E.teamName(S, b.dataset.t)} fjernes fra turneringen.`, 'Fjern')) await act((s) => E.removeTeam(s, b.dataset.t));
  } else if (a === 'ren') {
    const id = b.dataset.t, v = await ask('Omdøb hold', '', 'Gem', E.teamName(S, id));
    if (v) await act((s) => E.renameTeam(s, id, v), 'Holdnavnet er ændret.');
  } else if (a === 'newcode') {
    const code = makeCode(), h = await hash(code), id = b.dataset.t;
    if (await act((s) => { const t = s.teams.find((x) => x.id === id); if (t) t.codeHash = h; return s; })) flash = { text: `Ny holdkode til ${E.teamName(S, id)}: ${code}` };
  } else if (a === 'restart') {
    if (await ask('Start forfra?', 'Alle kampe slettes. Holdene bliver, og tilmeldingen lukkes.', 'Start forfra')) await act((s) => { s.matches = []; s.round = 0; s.champion = null; s.status = 'closed'; return s; }, 'Kampene er nulstillet.');
  } else if (a === 'wipe') {
    if (await ask('Slet alt?', 'Alle hold og kampe slettes, og tilmeldingen åbner igen. Det kan ikke fortrydes.', 'Slet alt')) await act((s) => { const n = E.newState(s.name); n.pinHash = s.pinHash; n.tables = s.tables; return n; }, 'Alt er slettet.');
  } else if (a === 'lock') { ss.set(ADMIN_KEY, ''); }
  render();
});

addEventListener('hashchange', () => { flash = null; render(); scrollTo(0, 0); });
setInterval(() => { if (view() !== 'admin' && !document.activeElement?.matches('input,select')) render(); }, 30000);

{
  render();
  try {
    store = await openStore();
    $('demo').hidden = store.mode !== 'demo';
    store.subscribe((s) => { S = s; loaded = true; render(); }, (e) => { app.innerHTML = `<p class="wrap msg err">Kunne ikke hente turneringen: ${esc(e.message)}</p>`; });
  } catch (e) {
    app.innerHTML = `<p class="wrap msg err">Kunne ikke starte: ${esc(e.message)}</p>`;
  }
}
