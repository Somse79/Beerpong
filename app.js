import { openStore, INDEX_ID, MIN_PIN } from './store.js?v=65';
import { tournamentId } from './config.js?v=65';
import * as E from './engine.js?v=65';
import { t, lang, setLang, LANGS } from './i18n.js?v=65';
import qrcode from './qrcode.mjs?v=65';

const $ = (id) => document.getElementById(id);
const app = $('app');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const BASE = tournamentId || 'main'; // det første arrangement
let TID = BASE; // det viste (aktive) arrangement
let IDX = null; // {list:[{id,name,createdAt}], active}
const meKey = () => 'beerpong-mitholdt-' + TID;

let store, S = null, loaded = false, flash = null;
let me = ls.get(meKey()); // {id, code}

function makeCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(6));
  return [...r].map((x) => abc[x % abc.length]).join('');
}
const uid = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
// Adresser: #hold, #skaerm, #admin viser det aktive arrangement. #<navn>, #<navn>/skaerm og #<navn>/admin viser altid det navngivne.
const VIEWS = ['hold', 'skaerm', 'admin'];
function route() {
  const p = decodeURIComponent(location.hash.slice(1)).split('/').filter(Boolean);
  if (!p.length || VIEWS.includes(p[0])) return { slug: null, v: p[0] || 'hold' };
  return { slug: p[0].toLowerCase(), v: VIEWS.includes(p[1]) ? p[1] : 'hold' };
}
const view = () => route().v;
// Arrangementsnavn → del af adressen: små bogstaver, æøå → ae/oe/aa, kun a-z, 0-9 og bindestreg.
function slugify(name) {
  const x = String(name || '').toLowerCase().replace(/æ/g, 'ae').replace(/ø/g, 'oe').replace(/å/g, 'aa').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return x || 'beerpong';
}
const slugOf = (e) => e.slug || slugify(e.id === TID && S?.name ? S.name : e.name);
// Et ledigt navn til adressen (to arrangementer må ikke dele det).
function uniqueSlug(name, id) {
  const taken = new Set(); for (const e of events()) if (e.id !== id) { taken.add(slugOf(e)); (e.slugs || []).forEach((x) => taken.add(x)); }
  const base = slugify(name); let x = base, k = 2; while (taken.has(x) || VIEWS.includes(x)) x = base + '-' + k++;
  return x;
}
// Hvilket arrangement adressen peger på: et navn (også et tidligere navn), ellers det aktive.
function wantedEvent() {
  const { slug } = route(), act = IDX?.active || BASE;
  if (!slug) return act;
  const e = events().find((x) => slugOf(x) === slug) || events().find((x) => (x.slugs || []).includes(slug));
  return e ? e.id : act;
}
const curSlug = () => { const e = events().find((x) => x.id === TID); return e ? slugOf(e) : slugify(S?.name); };
const regLink = () => location.href.split('#')[0] + '#' + curSlug();
// Skift til et andet arrangement i adressen, hvis adressen indeholder et navn.
function goSlug(slug) { const r = route(); if (r.slug) location.hash = slug + (r.v === 'hold' ? '' : '/' + r.v); }
const isAdmin = () => !!store?.isOrg();
const created = () => !!(S && (S.created || S.pinHash)); // pinHash: turneringer fra før databasen blev sikret
const codeOf = (tm) => codes.get(tm.id) ?? tm.code;

/* ---------- Det, der venter på arrangørens enhed ---------- */
// Tilmeldinger og holdets egen melding vises med det samme, også før de er ført ind i turneringen.
let raw = null; // turneringen, som den er gemt
let pending = [], codes = new Map(); // ventende tilmeldinger; holdkoder (kun arrangøren)
let mine = null, mineAt = 0; // holdets egen melding, som ikke er ført ind endnu
const LINGER = 2500; // så intet blinker, mens turneringen og ventelisten opdateres hver for sig
function compose() {
  if (!raw) { S = raw; return; }
  S = structuredClone(raw);
  if (S.status === 'open' || S.status === 'closed') for (const p of pending) if (!S.teams.some((x) => x.id === p.id)) S.teams.push({ id: p.id, name: p.name, ...(typeof p.chance === 'number' ? { chance: p.chance } : {}), ...(p.pic ? { pic: p.pic } : {}) });
  if (!mine || !me) return;
  const tm = S.teams.find((x) => x.id === me.id), m = S.matches.find((x) => x.id === mine.kamp && x.status === 'playing');
  if (tm && mine.pic) tm.pic = mine.pic;
  if (m) { if (mine.vinder) m.conf[me.id] = mine.vinder; else delete m.conf[me.id]; m.disputed = false; }
}
function setPending(list) {
  const now = Date.now(), gone = pending.filter((p) => !list.some((x) => x.id === p.id)).map((p) => ({ ...p, until: p.until ?? now + LINGER })).filter((p) => p.until > now);
  if (gone.length) setTimeout(() => { pending = pending.filter((p) => !p.until || p.until > Date.now()); compose(); render(); }, LINGER + 50);
  pending = [...gone, ...list]; compose(); render();
}
let mineT = 0;
function setMine(x) {
  clearTimeout(mineT);
  if (x?.afvist) { // tilmeldingen blev ikke godtaget, fx fordi to hold valgte samme navn samtidig
    me = null; mine = null; ls.del(meKey()); pending = pending.filter((p) => p.id !== x.hold);
    flash = { text: t('err.' + x.afvist), err: true }; compose(); return render();
  }
  if (x) { if (!mine || mine.kamp !== x.kamp || mine.vinder !== x.vinder) mineAt = Date.now(); mine = x; compose(); render(); mineT = setTimeout(render, SLOW_MS + 100); }
  else if (mine) mineT = setTimeout(() => { mine = null; compose(); render(); }, LINGER);
}
const SLOW_MS = 8000;
const sentSlow = () => !!mine?.kamp && !!mine.vinder && Date.now() - mineAt > SLOW_MS;
// Telefonen melder sig som holdets med holdkoden. Sker af sig selv, også for telefoner fra før skiftet.
let unfollow = null, followKey = '';
async function followMine() {
  const key = me ? TID + '/' + me.id + '/' + me.code : '';
  if (key === followKey) return;
  unfollow?.(); unfollow = null; mine = null; followKey = key;
  if (!key) return;
  try {
    const stop = await store.follow(TID, me.id, me.code, (x) => { if (followKey === key) setMine(x); });
    if (followKey !== key) stop?.(); else if (stop) unfollow = stop; else followKey = '';
  } catch { if (followKey === key) followKey = ''; }
}
const myTeam = () => (me && S?.teams.find((t) => t.id === me.id)) || null;
const mins = (t) => (t ? Math.max(0, Math.floor((Date.now() - t) / 60000)) : 0);
const tn = (id) => esc(E.teamName(S, id));
const B = (x) => `<b>${x}</b>`;

/* ---------- Holdbilleder ---------- */
// team.pic er et versionsnummer; selve billedet (lille JPEG) hentes én gang pr. version og huskes som blob-URL.
const pics = new Map(); // holdId -> { v, url }
const picLoading = new Set();
const picKey = (id) => TID + '_' + id;
let picRenderT = 0;
function picOf(id) {
  const tm = S?.teams.find((x) => x.id === id);
  if (!tm?.pic) return null;
  const c = pics.get(id);
  if (c?.v === tm.pic) return c.url;
  const lk = id + ':' + tm.pic;
  if (!picLoading.has(lk) && store?.getPic) {
    picLoading.add(lk);
    store.getPic(picKey(id)).then(async (img) => {
      if (!img) return;
      const old = pics.get(id); const url = URL.createObjectURL(await (await fetch(img)).blob());
      pics.set(id, { v: tm.pic, url }); if (old?.url) setTimeout(() => URL.revokeObjectURL(old.url), 5000);
      clearTimeout(picRenderT); picRenderT = setTimeout(render, 150);
    }).catch(() => {});
  }
  return c?.url ?? null;
}
// Farve og forbogstaver til hold uden billede.
function initials(name) { const w = String(name || '?').trim().split(/\s+/); return ((w[0]?.[0] || '?') + (w[1]?.[0] || '')).toUpperCase(); }
function hue(str) { let h = 0; for (const c of String(str)) h = (h * 31 + c.codePointAt(0)) % 360; return h; }
// Rundt holdbillede. size: s (følger tekststørrelsen), m, l, xl.
function av(id, size = 's') {
  if (!id) return '';
  const name = E.teamName(S, id), url = picOf(id);
  return url ? `<span class="av av-${size}"><img src="${url}" alt=""></span>`
    : `<span class="av av-${size}" style="--h:${hue(name)}" aria-hidden="true"><i>${esc(initials(name))}</i></span>`;
}
const tnp = (id, size = 's') => `${av(id, size)}${tn(id)}`;
// Stort, firkantet holdbillede (fylder den plads det får); hold uden billede får forbogstaver på farvet baggrund.
function tile(id, cls = '') {
  if (!id) return '';
  const url = picOf(id), name = E.teamName(S, id);
  return `<span class="tile ${cls}">${url ? `<img src="${url}" alt="">` : `<span class="wini" style="--h:${hue(name)}">${esc(initials(name))}</span>`}</span>`;
}
// Hold vist som billede med navnet nedenunder.
const teamTile = (id, cls = '') => `<div class="tt ${cls}">${tile(id)}<b>${tn(id)}</b></div>`;
// Gør et valgt foto til et kvadratisk JPEG på 320 × 320 (ca. 20-40 kB).
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
    const n = Math.min(img.naturalWidth, img.naturalHeight), cv = document.createElement('canvas'); cv.width = cv.height = 320;
    cv.getContext('2d').drawImage(img, (img.naturalWidth - n) / 2, (img.naturalHeight - n) / 2, n, n, 0, 0, 320, 320);
    return cv.toDataURL('image/jpeg', 0.78);
  } finally { URL.revokeObjectURL(url); }
}
// Tilfældigt testbillede: farveforløb, mønster og en stor emoji (laves i browseren, ingen download).
function testPhoto(seed) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 320; const g = cv.getContext('2d');
  const h1 = Math.floor(Math.random() * 360), h2 = (h1 + 40 + Math.random() * 140) % 360;
  const gr = g.createLinearGradient(0, 0, 320, 320); gr.addColorStop(0, `hsl(${h1} 70% 55%)`); gr.addColorStop(1, `hsl(${h2} 70% 40%)`);
  g.fillStyle = gr; g.fillRect(0, 0, 320, 320);
  g.globalAlpha = 0.18; g.fillStyle = '#fff';
  const kind = Math.floor(Math.random() * 3);
  for (let i = 0; i < 9; i++) {
    if (kind === 0) { g.beginPath(); g.arc(Math.random() * 320, Math.random() * 320, 15 + Math.random() * 60, 0, 7); g.fill(); }
    else if (kind === 1) { g.fillRect(i * 40 - 20, 0, 18, 320); }
    else { g.save(); g.translate(160, 160); g.rotate(i * 0.7); g.fillRect(0, -6, 240, 12); g.restore(); }
  }
  g.globalAlpha = 1;
  const em = ['🍺', '🏓', '🦊', '🐻', '🦄', '🐸', '🦁', '🐙', '🚀', '🔥', '🎉', '👑', '🏴‍☠️', '🦈', '🐯', '🍻', '😎', '🤠', '🐧', '🌵', '⚡', '🍕', '🎯', '🦖'];
  g.font = '170px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 18; g.shadowOffsetY = 8;
  g.fillText(em[Math.floor(Math.random() * em.length)], 160, 172);
  return cv.toDataURL('image/jpeg', 0.75);
}
let pendingPic = null; // billede valgt i tilmeldingsformularen, før holdet er oprettet
const rn = (r) => { const k = E.roundKey(S, r); return k === 'round' ? t('rn.round', { n: r }) : t('rn.' + k); };

// Fast tilfældighed pr. handling, så den viste og den gemte lodtrækning bliver ens.
function rngFrom(seed) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const PLAIN = ['wrongPin', 'rcWrong', 'pinShort', 'codeChanged', 'tooMany'];
const errText = (e) => (e.user ? t((PLAIN.includes(e.code) ? '' : 'err.') + e.code) : t('err.generic', { msg: e.message || e }));

async function act(fn, okMsg) {
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const run = (s) => fn(s, rngFrom(seed));
  // Vis ændringen med det samme, mens den gemmes i baggrunden.
  if (S) {
    try { S = run(structuredClone(S)) ?? S; flash = { text: t('saving') }; render(); }
    catch (e) { if (e.user) { flash = { text: errText(e), err: true }; render(); return null; } }
  }
  try {
    const out = await store.update(TID, run);
    flash = okMsg ? { text: okMsg } : null;
    return out;
  } catch (e) {
    flash = { text: e.user ? errText(e) : t('err.generic', { msg: e.message || e }), err: true };
    if (!e.user) console.error(e);
    compose(); render();
    return null;
  }
}

// Bekræftelsesdialog bygget ind i siden.
function ask(title, body, yes = 'OK', value = null, label = t('teamName')) {
  $('dlgNo').textContent = t('cancel');
  $('dlgL').textContent = label;
  const d = $('dlg');
  $('dlgIn').hidden = value === null;
  $('dlgV').maxLength = label === t('teamName') ? E.MAX_NAME : 60;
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

const groupOf = (m) => (m.group ? S.groups.find((g) => g.id === m.group) : null);
const tagGroup = (m) => (m.group ? ` <span class="tag">${esc(t('groupTag'))}</span>` : '');

const tableCount = () => Math.max(S.tables, ...S.matches.filter((m) => m.status === 'playing').map((m) => m.table), 0);
function tablesHTML(screen, from = 1, to = Infinity, only = null) {
  const playing = S.matches.filter((m) => m.status === 'playing');
  const max = Math.min(tableCount(), to);
  let out = '';
  const nums = only ?? Array.from({ length: Math.max(0, max - from + 1) }, (_, i) => from + i);
  for (const n of nums) {
    const m = playing.find((x) => x.table === n);
    const label = esc(t('table', { n })) + (n > S.tables ? ' ' + esc(t('tableClosing')) : '');
    if (!m) { out += `<div class="tbl"><div class="no">${label}</div><div class="vs mute">${esc(t('free'))}</div></div>`; continue; }
    const cls = (id) => (me && id === me.id ? ' class="mine"' : '');
    const st = m.disputed ? `<span class="tag red">${esc(t('disputed'))}</span>`
      : Object.keys(m.conf).length ? `<span class="tag">${esc(t('awaitConfirm'))}</span>`
      : `<span class="tag live">${esc(t('inPlay', { n: mins(m.startedAt) }))}</span>`;
    out += `<div class="tbl on${m.disputed ? ' disp' : ''}"><div class="no"><span class="tno">${label}</span><span class="trd">${esc(rn(m.round))}</span>${tagGroup(m)}</div>
      <div class="vs tiles">${teamTile(m.a, me && m.a === me.id ? 'mine' : '')}<span>${esc(t('vs'))}</span>${teamTile(m.b, me && m.b === me.id ? 'mine' : '')}</div><div>${st}${oddsTag(m)}</div></div>`;
  }
  return `<div class="tables${screen ? ' screen' : ''}">${out}</div>`;
}

// Holdenes egne vinderchancer holdt op mod hinanden: A's andel = a / (a + b).
function oddsOf(m) {
  if (!S.chances || !m || m.bye || !m.b) return null;
  const ca = S.teams.find((x) => x.id === m.a)?.chance, cb = S.teams.find((x) => x.id === m.b)?.chance;
  if (typeof ca !== 'number' || typeof cb !== 'number') return null;
  const pa = ca + cb ? Math.round((100 * ca) / (ca + cb)) : 50;
  return [pa, 100 - pa];
}
const oddsTag = (m) => { const o = oddsOf(m); return o ? ` <span class="tag odds" title="${esc(t('oddsTitle'))}">${o[0]} % – ${o[1]} %</span>` : ''; };
const myOdds = (m, id) => { const o = oddsOf(m); return o ? `<p class="mute" style="margin:6px 0 0">${esc(t('oddsMine', { p: m.a === id ? o[0] : o[1] }))}</p>` : ''; };

function queueHTML(limit = 99) {
  const w = S.matches.filter((m) => m.status === 'waiting');
  if (!w.length) return `<p class="mute">${esc(t('noQueue'))}</p>`;
  const items = w.slice(0, limit).map((m) => `<li>${B(tnp(m.a))} ${esc(t('vs'))} ${B(tnp(m.b))} <span class="tag">${esc(rn(m.round))}</span>${tagGroup(m)}${oddsTag(m)}</li>`).join('');
  return `<ol class="queue">${items}</ol>${w.length > limit ? `<p class="mute">${esc(t('moreQueue', { n: w.length - limit }))}</p>` : ''}`;
}

function bracketHTML() {
  if (!S.matches.length) return '';
  let cols = '';
  for (let r = 1; r <= S.round; r++) {
    const us = E.units(S, r);
    cols += `<div class="rnd"><h3>${esc(rn(r))}</h3>${us.map((u) => {
      if (u.kind === 'bye') return `<div class="m"><div><span class="w">${tnp(u.teams[0])}</span><span class="tag">${esc(t('bye'))}</span></div></div>`;
      if (u.kind === 'group') {
        const st = E.standings(S, u.ref);
        const c = (id) => (!u.winner ? '' : u.winner === id ? 'w' : 'l');
        return `<div class="m"><div><span class="mute" style="font-size:13px">${esc(t('groupTitle'))}</span>${u.ref.tie ? `<span class="tag red">${esc(t('tie'))}</span>` : ''}</div>${st.map((x) => `<div><span class="${c(x.id)}">${tn(x.id)}</span><span class="mute">${esc(t(x.wins === 1 ? 'wins1' : 'wins', { n: x.wins }))}</span></div>`).join('')}</div>`;
      }
      const m = u.ref;
      const c = (id) => (m.status !== 'done' ? '' : m.winner === id ? 'w' : 'l');
      const tag = m.status === 'playing' ? `<span class="tag live">${esc(t('table', { n: m.table }))}</span>` : m.status === 'waiting' ? `<span class="tag">${esc(t('queued'))}</span>` : '';
      return `<div class="m"><div><span class="${c(m.a)}">${tnp(m.a)}</span>${tag}</div><div><span class="${c(m.b)}">${tnp(m.b)}</span></div></div>`;
    }).join('')}</div>`;
  }
  return `<div class="bracket">${cols}</div>`;
}

function champHTML() {
  return S.status === 'done' ? `<div class="champ"><div style="color:#fff">${esc(t('winnerOf', { name: S.name }))}</div>${tile(S.champion, 'xl')}<div class="big">${tn(S.champion)}</div></div>` : '';
}

// Sektion der kan foldes sammen. Hvad der er foldet ud, huskes på enheden.
const secHTML = (k, title, body, def) => `<section><div class="wrap"><details class="sec" data-k="${k}"${secOpen(k, def) ? ' open' : ''}><summary><h2>${title}</h2></summary>${body}</details></div></section>`;
function overviewHTML() {
  if (S.status === 'open' || S.status === 'closed') {
    return secHTML('h-reg', esc(t('registered', { n: S.teams.length })),
      `<ul class="teams">${S.teams.map((x) => `<li><span class="grow${me && x.id === me.id ? ' mine' : ''}">${esc(x.name)}</span></li>`).join('') || `<li class="mute">${esc(t('noTeams'))}</li>`}</ul>`, S.teams.length <= 12);
  }
  return `${S.status === 'done' ? `<section><div class="wrap">${champHTML()}</div></section>` : ''}
    ${S.status === 'running' ? secHTML('h-tables', esc(t('tables')), tablesHTML(), S.tables <= 4) + secHTML('h-queue', esc(t('nextMatches')), queueHTML(8), false) : ''}
    ${secHTML('h-plan', esc(t('plan')), bracketHTML(), false)}`;
}

const flashHTML = () => (flash ? `<div class="msg${flash.err ? ' err' : ''}" role="status">${esc(flash.text)}</div>` : '');

/* ---------- Mit hold ---------- */

function groupNote(g, id) {
  if (!g) return '';
  const w = E.standings(S, g).find((x) => x.id === id)?.wins ?? 0;
  return `<p class="mute">${esc(t('groupNote', { n: w }))}</p>`;
}

/* ---------- Besked når holdet får et bord ---------- */
// Alarmen styres af tilstanden, ikke af én enkelt opdatering: så længe holdet har fået et bord, som ingen
// har trykket væk, vises den blinkende skærm og lyden spiller. Det virker også efter genindlæsning,
// efter skift fra en anden app, og hvis en opdatering kom mens siden lå i baggrunden.
const alertOn = true; // alarmen er altid slået til
// Lyd, vibration og notifikationer er KUN til telefoner. En computer eller tablet viser "Bord N" uden lyd.
// En telefon, der beder om computerversionen af siden, kendes på berøringsskærmen og den lille skærm.
const isPhone = /iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height) <= 500);
let notifAsked = false, wakeLock = null, audioCtx = null, audioReady = false;
const ACK = 'beerpong-bord-set';
const swReg = 'serviceWorker' in navigator ? navigator.serviceWorker.register('sw.js').catch(() => null) : Promise.resolve(null);
// Alarmlyden laves som en WAV-fil i browseren. Et <audio>-element spiller også, når iPhone står på lydløs
// (Web Audio gør ikke), og når det først er startet med et tryk, må siden starte det igen senere.
const alarmUrl = (() => {
  const rate = 22050, len = Math.round(rate * 1.6), data = new Int16Array(len);
  [[0, 880], [0.18, 1175], [0.36, 1568], [0.54, 2093], [0.8, 1568], [0.98, 2093]].forEach(([st, f]) => {
    const s0 = Math.round(st * rate), n = Math.round(0.15 * rate);
    for (let i = 0; i < n; i++) {
      const tt = i / rate, env = Math.min(1, i / 200, (n - i) / 200);
      const v = Math.sin(2 * Math.PI * f * tt) + 0.5 * Math.sin(6 * Math.PI * f * tt) + 0.3 * Math.sin(10 * Math.PI * f * tt);
      data[s0 + i] = Math.max(-1, Math.min(1, v * 0.62)) * 32767 * env;
    }
  });
  const buf = new ArrayBuffer(44 + len * 2), dv = new DataView(buf), w = (o, str) => [...str].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); dv.setUint32(4, 36 + len * 2, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, len * 2, true);
  new Int16Array(buf, 44).set(data);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
})();
const alarmEl = new Audio(); alarmEl.src = alarmUrl; alarmEl.loop = true; alarmEl.preload = 'auto'; alarmEl.setAttribute('playsinline', '');
function audioSession() { try { if (navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback'; } catch {} }
function unlockAudio() {
  // Skal ske i et tryk: telefonen tillader først lyd efter en berøring på siden (også efter genindlæsning).
  if (!isPhone || !alertOn || audioReady || document.getElementById('bigalert')) return;
  audioSession();
  try {
    alarmEl.muted = true;
    alarmEl.play().then(() => { if (document.getElementById('bigalert')) return; alarmEl.pause(); alarmEl.currentTime = 0; alarmEl.muted = false; audioReady = true; document.getElementById('audiolock')?.remove(); }).catch(() => { alarmEl.muted = false; });
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume();
  } catch {}
}
function askNotif() {
  // Kræver et tryk. På iPhone findes notifikationer kun, når siden er lagt på hjemmeskærmen.
  if (!isPhone || notifAsked || view() !== 'hold') return; notifAsked = true;
  try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); } catch {}
}
['pointerdown', 'touchend', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { unlockAudio(); keepAwake(); }, { capture: true, passive: true }));
document.addEventListener('click', askNotif, { capture: true });
function beep(times = 1) {
  // Reserve, hvis <audio> ikke må spille: Web Audio-bip.
  if (!isPhone) return;
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)(); const c = audioCtx; c.resume();
    for (let k = 0; k < times; k++) [0, 0.2, 0.4, 0.6].forEach((d, i) => {
      const o = c.createOscillator(), g = c.createGain(), t0 = c.currentTime + k * 1.1 + d;
      o.frequency.value = [880, 1175, 1568, 2093][i]; o.type = 'square';
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
      o.connect(g).connect(c.destination); o.start(t0); o.stop(t0 + 0.2);
    });
  } catch {}
}
let alarmStop = 0, alarmTimer = null;
function soundAlarm() {
  if (!isPhone || document.visibilityState !== 'visible') return;
  audioSession();
  alarmStop = Date.now() + 60000; // lyden kører i op til et minut, eller til nogen trykker
  alarmEl.muted = false; alarmEl.loop = true;
  alarmEl.play().catch(() => { audioReady = false; beep(6); });
  try { navigator.vibrate?.([500, 200, 500, 200, 500, 200, 500]); } catch {}
  clearInterval(alarmTimer);
  alarmTimer = setInterval(() => {
    if (!document.getElementById('bigalert') || Date.now() > alarmStop) { stopAlarm(); return; }
    if (alarmEl.paused) beep(2);
    try { navigator.vibrate?.([500, 200, 500]); } catch {}
  }, 3000);
}
function stopAlarm() { clearInterval(alarmTimer); alarmTimer = null; try { alarmEl.pause(); alarmEl.currentTime = 0; } catch {} }
let titleTimer = null, baseTitle = document.title;
function showBigAlert(key, title, body) {
  let d = document.getElementById('bigalert');
  if (d?.dataset.k === key) return false;
  d?.remove();
  d = document.createElement('div'); d.id = 'bigalert'; d.dataset.k = key; d.setAttribute('role', 'alertdialog');
  d.innerHTML = `<div><b>${esc(title)}</b><span>${esc(body)}</span><small>${esc(t('alertTap'))}</small></div>`;
  d.addEventListener('click', () => { ls.set(ACK, key); hideBigAlert(); });
  document.body.append(d);
  let n = 0; clearInterval(titleTimer);
  titleTimer = setInterval(() => { document.title = ++n % 2 ? '🔔 ' + title : baseTitle; }, 700);
  return true;
}
function hideBigAlert() {
  document.getElementById('bigalert')?.remove(); stopAlarm();
  clearInterval(titleTimer); titleTimer = null; document.title = baseTitle;
}
async function keepAwake() {
  const st = myTeam() && E.teamStatus(S, myTeam().id).kind;
  // Arrangørens enhed fører meldinger ind og skal derfor også holdes vågen, mens der spilles.
  const org = isAdmin() && S?.status === 'running' && view() !== 'hold';
  const want = (org || (alertOn && view() === 'hold' && ['registered', 'waiting', 'won', 'bye', 'playing'].includes(st))) && document.visibilityState === 'visible';
  try {
    if (want && !wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    else if (!want && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}
const curTableKey = () => {
  const tm = myTeam(); if (!tm || !S) return null;
  const st = E.teamStatus(S, tm.id);
  return st.kind === 'playing' && st.match.table ? tm.id + ':' + st.match.id + ':' + st.match.table : null;
};
async function checkMyTable() {
  const tm = myTeam(), key = curTableKey();
  if (!alertOn || !key || ls.get(ACK) === key || view() !== 'hold') { if (document.getElementById('bigalert') && document.getElementById('bigalert').dataset.k !== key) hideBigAlert(); keepAwake(); return; }
  const m = E.teamStatus(S, tm.id).match, opp = E.teamName(S, m.a === tm.id ? m.b : m.a);
  const title = t('alertTitle', { n: m.table }), body = t('alertBody', { opp });
  const fresh = showBigAlert(key, title, body);
  if (fresh || !alarmTimer) soundAlarm();
  if (fresh && isPhone) {
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        const reg = await swReg;
        if (reg?.showNotification) await reg.showNotification(title, { body, tag: 'bord', renotify: true, requireInteraction: true, vibrate: [400, 150, 400] });
        else new Notification(title, { body, tag: 'bord' });
      }
    } catch {}
  }
  keepAwake();
}
// Når man kommer tilbage fra en anden app: hent den nyeste tilstand fra serveren og tjek igen.
async function refreshNow() {
  if (!store?.fetch || !TID) return checkMyTable();
  try { const s = await store.fetch(TID); if (s) { raw = s; compose(); render(); } } catch {}
  followMine(); checkMyTable();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshNow(); else stopAlarm(); keepAwake(); });
addEventListener('pageshow', (e) => { if (e.persisted) refreshNow(); });
// Sikkerhedsnet, hvis forbindelsen er gået i stå: tjek serveren hvert 20. sekund, mens holdet venter med besked slået til.
setInterval(() => {
  if (!alertOn || view() !== 'hold' || document.visibilityState !== 'visible' || !myTeam()) return;
  const st = E.teamStatus(S, myTeam().id).kind;
  if (['waiting', 'won', 'bye', 'registered'].includes(st)) refreshNow();
}, 20000);

// To knapper side om side med holdnavnene; vinderchancen (holdt op mod modstanderen) står over hver knap.
function winPick(m, me, opp) {
  const o = oddsOf(m), p = (id) => (o ? (m.a === id ? o[0] : o[1]) : null);
  // Billedet fylder hele knappen; holdnavnet står under knappen.
  const col = (id, cls) => `<div class="wcol">${o ? `<div class="wodds" title="${esc(t('oddsTitle'))}">${p(id)} %</div>` : ''}<button class="wtile ${cls}" data-a="win" data-w="${esc(id)}" aria-label="${esc(t('theyWon', { opp: E.teamName(S, id) }))}">${tile(id, 'fill')}</button><div class="wname">${tn(id)}</div></div>`;
  return `<div class="wpick">${col(me, 'mine')}${col(opp, 'opp')}</div>`;
}
// Kamp-præsentation: de to holdnavne over for hinanden, med vinderchancen (holdt op mod modstanderen) og en bjælke.
function vsPanel(m, me, opp, sub = '') {
  const o = oddsOf(m), p = (id) => (o ? (m.a === id ? o[0] : o[1]) : null);
  const side = (id, cls) => `<div class="vst ${cls}">${tile(id)}<b>${tn(id)}</b>${o ? `<span class="pct">${p(id)} %</span>` : ''}</div>`;
  return `<div class="vsp"${o ? ` title="${esc(t('oddsTitle'))}"` : ''}><div class="vsrow">${side(me, 'mine')}<div class="vsx">VS</div>${side(opp, 'opp')}</div>
    ${o ? `<div class="vsbar"><i style="width:${p(me)}%"></i></div>` : ''}${sub ? `<div class="vssub">${sub}</div>` : ''}</div>`;
}
function teamCard(tm) {
  const st = E.teamStatus(S, tm.id);
  const m = st.match;
  const opp = m ? (m.a === tm.id ? m.b : m.a) : null;
  let body = '';
  switch (st.kind) {
    case 'registered': body = `<p class="big">${esc(t('st.registered'))}</p><p>${esc(t('st.registeredTxt'))}</p>`; break;
    case 'waiting':
      body = `<p class="big">${esc(t('st.queue', { n: st.place }))}</p>${vsPanel(m, tm.id, opp, esc(rn(m.round)))}${groupNote(st.group, tm.id)}`; break;
    case 'playing': {
      const mine = m.conf[tm.id], theirs = m.conf[opp];
      let ctl;
      if (mine && !m.disputed) {
        ctl = `<p>${t('st.youReported', { w: B(tn(mine)), opp: B(tn(opp)) })}</p>
          <div class="row"><button data-a="undo">↩ ${esc(t('undoWin'))}</button></div>${sentSlow() ? `<p class="mute">${esc(t('sentWait'))}</p>` : ''}`;
      } else {
        ctl = `${m.disputed ? `<div class="msg err">${esc(t('st.disputed'))}</div>` : theirs ? `<p>${t('st.theyReported', { opp: B(tn(opp)), w: B(tn(theirs)) })}</p>` : `<p>${esc(t('st.howTo'))}</p>`}
          ${winPick(m, tm.id, opp)}`;
      }
      body = `<p class="big">${esc(t('st.playNow', { n: m.table }))}</p>${mine && !m.disputed ? vsPanel(m, tm.id, opp, esc(rn(m.round))) : `<p class="mute" style="margin:0">${esc(rn(m.round))}</p>`}${groupNote(st.group, tm.id)}${ctl}`; break;
    }
    case 'bye': body = `<p class="big">${esc(t('st.bye'))}</p><p>${esc(t('st.byeTxt'))}</p>`; break;
    case 'won': body = `<p class="big">${esc(t('st.won'))}</p><p>${esc(t(S.early ? 'st.wonEarly' : 'st.wonTxt'))}</p>`; break;
    case 'groupWait': body = `<p class="big">${esc(t('st.groupWait'))}</p>${groupNote(st.group, tm.id)}<p>${esc(t('st.groupWaitTxt'))}</p>`; break;
    case 'groupTie': body = `<p class="big">${esc(t('tie'))}</p><p>${esc(t('st.groupTieTxt'))}</p>`; break;
    case 'withdrawn': body = `<p class="big">${esc(t('st.withdrawn'))}</p><p>${esc(t('st.withdrawnTxt'))}</p>`; break;
    case 'out': body = `<p class="big">${esc(t('st.out'))}</p><p>${opp && !st.group ? t('st.lostTo', { opp: B(tn(opp)) }) + ' ' : ''}${esc(t('st.thanks'))}</p>`; break;
    case 'champion': body = `<p class="big">${esc(t('st.champion'))}</p>`; break;
  }
  return `<div class="card"><div class="row" style="align-items:center;flex-wrap:nowrap"><label class="picbtn" title="${esc(t(tm.pic ? 'picChange' : 'picAdd'))}">${tile(tm.id, 'head')}<span class="cam">📷</span><input type="file" accept="image/*" class="picin" data-for="team"></label><div class="grow" style="min-width:0"><h2 style="margin:0">${esc(tm.name)}</h2><span>${esc(t('teamCode'))} <span class="code">${esc(me.code)}</span></span></div><button data-a="logout" class="bell">${esc(t('logout'))}</button></div>
    <div style="margin-top:12px">${body}</div>${flashHTML()}
    ${S.status !== 'done' && isPhone && !audioReady ? `<p id="audiolock" class="msg err" style="font-size:14px;margin:10px 0 0">🔇 ${esc(t('alertLocked'))}</p>` : ''}</div>`;
}

function joinForm() {
  if (!S.teams.length) return '';
  return `<details style="margin-top:16px"><summary>${esc(t('joinSummary'))}</summary>
    <form id="join" class="row" style="margin-top:10px;align-items:end">
      <div class="grow"><label for="jTeam">${esc(t('team'))}</label><select id="jTeam">${S.teams.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></div>
      <div style="flex:0 1 140px"><label for="jCode">${esc(t('teamCode'))}</label><input id="jCode" autocomplete="off" maxlength="6" style="text-transform:uppercase"></div>
      <button class="pri">${esc(t('follow'))}</button></form></details>`;
}

function holdView() {
  const tm = myTeam();
  let top;
  if (tm) top = teamCard(tm);
  else if (S.status === 'open') {
    top = `<div class="card"><p class="big" style="margin-top:0">${esc(t('regTitle'))}</p>
      <p>${esc(t('regTxt'))}</p>
      <form id="reg" class="row" style="align-items:end"><label class="picbtn reg" title="${esc(t('picAdd'))}">${pendingPic ? `<span class="tile head"><img src="${pendingPic}" alt=""></span>` : `<span class="tile head empty">📷</span>`}<small>${esc(t(pendingPic ? 'picChange' : 'picOpt'))}</small><input type="file" accept="image/*" class="picin" data-for="reg"></label><div class="grow"><label for="rName">${esc(t('teamName'))}</label><input id="rName" maxlength="${E.MAX_NAME}" placeholder="${esc(t('maxChars', { n: E.MAX_NAME }))}" autocomplete="off" required></div>
      ${S.chances ? `<div style="flex:1 1 100%"><label for="rCh">${esc(t('chAsk'))} <b id="rChV">50 %</b></label><input id="rCh" type="range" min="0" max="100" step="1" value="50" style="padding:0;accent-color:var(--red)"></div>` : ''}
      <button class="pri">${esc(t('register'))}</button></form>${flashHTML()}${joinForm()}</div>`;
  } else {
    top = `<div class="card"><p class="big" style="margin-top:0">${esc(t('regClosed'))}</p><p>${esc(t('regClosedTxt'))}</p>${flashHTML()}${joinForm()}</div>`;
  }
  return `<div class="hero"><div class="wrap">${top}</div></div>${overviewHTML()}`;
}

/* ---------- Storskærm ---------- */

// QR-kode til tilmeldingslinket, tegnet som SVG (sort på hvidt, så den kan scannes).
let qrCache = null;
function qrSVG(text) {
  if (qrCache?.text === text) return qrCache.svg;
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(); let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 2} ${y + 2}h1v1h-1z`;
  const svg = `<svg viewBox="0 0 ${n + 4} ${n + 4}" role="img" aria-label="QR"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  qrCache = { text, svg };
  return svg;
}

// Storskærmen kører som diasshow: hvert dias passer til skærmen, og lange lister deles op.
let onChamp = false; // vinder-sliden vises lige nu (giver konfetti)
let zoom = Number(ls.get('beerpong-zoom')) || 1; // storskærmens størrelse (0.5–1.5), gemt på denne skærm
let slide = 0, paused = false, lastTick = Date.now(), fit = 0; // fit: hvor meget listerne skal krympes for at passe
const SLIDE_MS = 10000;
let seenDone = null, announce = [], annUntil = 0;

function pages(list, per) {
  const out = [];
  for (let i = 0; i < list.length; i += per) out.push(list.slice(i, i + per));
  return out.length ? out : [[]];
}

function buildSlides() {
  const W = innerWidth, H = innerHeight;
  const rows = Math.max(2, Math.floor((H - 300) / zoom / 64) - fit); // rækker pr. liste
  const cols = Math.max(1, Math.floor((Math.min(W, 1240 / Math.min(zoom, 1)) - 32 - (S.status === 'open' ? Math.min(Math.max(130, H * 0.22), 260) + 56 : 0)) / zoom / 300));
  const out = [];
  const link = regLink();
  const add = (title, html, list) => list.forEach((part, i) => out.push({ title, html: html(part), page: list.length > 1 ? `${i + 1}/${list.length}` : '' }));
  if (S.status === 'open' || S.status === 'closed') {
    if (S.teams.length) add(t('registered', { n: S.teams.length }), (part) => `<ul class="sgrid tgrid">${part.map((x) => `<li>${teamTile(x.id)}</li>`).join('')}</ul>`, pages(S.teams, Math.max(2, Math.floor((Math.min(W, 1240 / Math.min(zoom, 1)) - 32 - (S.status === 'open' ? Math.min(Math.max(130, H * 0.22), 260) + 56 : 0)) / zoom / 200)) * Math.max(1, Math.floor((H - 260) / zoom / 210) - fit)));
    else out.push({ title: t('registered', { n: 0 }), html: `<p class="big">${esc(t(S.status === 'open' ? 'noTeams' : 'startsSoon'))}</p>` });
    // Vinderchancer: holdenes egen vurdering, størst øverst.
    const ranked = S.chances ? S.teams.filter((x) => !x.withdrawn && typeof x.chance === 'number').sort((a, b) => b.chance - a.chance || a.name.localeCompare(b.name)) : [];
    if (ranked.length) {
      const per = Math.max(3, Math.floor((H - 300) / zoom / 104) - fit);
      add(t('chRank'), (part) => `<ol class="rank">${part.map((x) => `<li><span class="rk">${ranked.indexOf(x) + 1}</span>${tile(x.id)}<span class="rn">${esc(x.name)}</span><span class="rbar"><i style="width:${x.chance}%"></i></span><b class="rp">${x.chance} %</b></li>`).join('')}</ol>`, pages(ranked, per));
    }
    return out;
  }
  if (S.status === 'done') out.push({ title: t('s.done'), html: champHTML(), champ: true });
  if (S.status === 'running') {
    const tRows = Math.max(1, Math.floor((H - 420) / zoom / 215) - Math.floor(fit / 2));
    // Kun borde med en kamp i gang vises, så der bliver færre slides.
    // Antal kolonner måles på den viste side, så hver side fyldes helt ud.
    const per = tRows * (tblCols || cols), busy = S.matches.filter((m) => m.status === 'playing').map((m) => m.table).sort((a, b) => a - b);
    if (!busy.length) out.push({ title: t('tables'), html: progressHTML() });
    for (let i = 0; i < busy.length; i += per) out.push({ title: t('tables'), html: progressHTML() + tablesHTML(true, 1, Infinity, busy.slice(i, i + per)), page: busy.length > per ? `${i / per + 1}/${Math.ceil(busy.length / per)}` : '' });
    const q = S.matches.filter((m) => m.status === 'waiting');
    if (q.length) add(t('nextMatches'), (part) => `<ol class="slist">${part.map((m) => `<li><span>${B(tnp(m.a))} ${esc(t('vs'))} ${B(tnp(m.b))}${oddsTag(m)}</span><span class="tag">${esc(rn(m.round))}</span></li>`).join('')}</ol>`, [q.slice(0, rows)]); // højst én side
  }
  const res = S.matches.filter((m) => m.status === 'done' && !m.bye).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  if (res.length) out.push({ title: t('latest'), html: `<ol class="slist">${res.slice(0, rows).map((m) => `<li><span>${t('beat', { w: B(tnp(m.winner)), l: tn(m.winner === m.a ? m.b : m.a) })}${m.walkover ? ` (${esc(t('walkover'))})` : ''}</span><span class="tag">${esc(rn(m.round))}</span></li>`).join('')}</ol>` });
  // Turneringstræ (valgt 30/12): kampene løber ind mod vinderen i midten fra begge sider.
  if (S.matches.length) out.push({ title: t('plan'), html: treeHTML(H), tree: true });
  return out;
}


/* ---------- Turneringstræ til storskærmen ---------- */
// Runderne trækkes tilfældigt, så træet bygges baglæns fra finalen: hver kamp placeres ud for den kamp,
// dens vinder gik videre til. Runder, der ikke er trukket endnu, vises som tomme felter.
function treeLayout() {
  const plan = E.roundPlan(S), R = plan.length;
  const cols = [];
  for (let r = 1; r <= R; r++) {
    const drawn = r <= S.round ? E.units(S, r).filter((u) => u.kind !== 'group') : [];
    const total = Math.max(drawn.length, plan[r - 1].games + plan[r - 1].byes);
    const us = drawn.map((u) => ({ id: u.id, kind: u.kind, teams: u.teams, winner: u.kind === 'bye' ? u.teams[0] : u.winner, live: u.ref?.status === 'playing', table: u.ref?.table }));
    for (let i = us.length; i < total; i++) us.push({ id: `ph${r}_${i}`, kind: 'ph', teams: [] });
    cols.push(us);
  }
  // Mål og side: finalen er i midten, semifinalerne venstre/højre, resten arver siden fra den kamp, vinderen gik til.
  const side = new Map(), to = new Map();
  if (R >= 2) cols[R - 2].forEach((u, i) => side.set(u.id, i < cols[R - 2].length / 2 ? 'L' : 'R'));
  if (R >= 2) cols[R - 2].forEach((u) => to.set(u.id, cols[R - 1][0].id));
  for (let r = R - 2; r >= 1; r--) {
    const next = cols[r], cur = cols[r - 1], placed = new Set(), ord = { L: [], R: [] };
    for (const nu of next) {
      const src = cur.filter((u) => !placed.has(u.id) && u.winner && nu.teams.includes(u.winner));
      src.forEach((u) => { placed.add(u.id); to.set(u.id, nu.id); const sd = side.get(nu.id) || 'L'; side.set(u.id, sd); ord[sd].push(u); });
    }
    for (const u of cur) if (!placed.has(u.id)) { const sd = ord.L.length <= ord.R.length ? 'L' : 'R'; side.set(u.id, sd); ord[sd].push(u); }
    // Rækkefølgen følger målkampenes rækkefølge, så stregerne ikke krydser.
    const pos = (u) => { const t2 = to.get(u.id); const i = next.findIndex((x) => x.id === t2); return i < 0 ? 1e9 : i; };
    cols[r - 1] = [...ord.L.sort((a, b) => pos(a) - pos(b)), ...ord.R.sort((a, b) => pos(a) - pos(b))];
  }
  return { cols, side, to, R };
}
function treeBox(u, toId) {
  const row = (id) => `<div class="tr${u.winner && u.kind !== 'bye' ? (u.winner === id ? ' w' : ' l') : ''}">${av(id)}<span>${tn(id)}</span></div>`;
  const body = u.kind === 'ph' ? '<div class="tr ph">&nbsp;</div><div class="tr ph">&nbsp;</div>'
    : u.kind === 'bye' ? `${row(u.teams[0])}<div class="tr by">${esc(t('bye'))}</div>`
    : u.teams.map(row).join('');
  return `<div class="tb${u.live ? ' live' : ''}" data-u="${esc(u.id)}"${toId ? ` data-to="${esc(toId)}"` : ''}>${u.live ? `<i class="tbn">${esc(t('table', { n: u.table }))}</i>` : ''}${body}</div>`;
}
function treeHTML(H) {
  const { cols, side, to, R } = treeLayout();
  if (R < 1) return '';
  const maxN = Math.max(1, ...cols.slice(0, -1).map((c) => Math.max(c.filter((u) => side.get(u.id) === 'L').length, c.filter((u) => side.get(u.id) === 'R').length)));
  const h = Math.max(320, Math.round((H - 250) / zoom));
  const fs = Math.max(7, Math.min(18, Math.floor(h / maxN / 4.1)));
  const col = (r, sd) => `<div class="tcol">${cols[r - 1].filter((u) => side.get(u.id) === sd).map((u) => treeBox(u, to.get(u.id))).join('')}</div>`;
  const left = [], right = [];
  for (let r = 1; r < R; r++) { left.push(col(r, 'L')); right.unshift(col(r, 'R')); }
  const fin = cols[R - 1][0], champ = S.status === 'done' ? S.champion : null;
  // Er der lodret plads nok, må lange navne fylde to linjer i stedet for at blive skåret af.
  return `<div class="tree${h / maxN / fs > 6.5 ? ' two' : ''}" style="height:${h}px;font-size:${fs}px"><svg class="tlines" aria-hidden="true"></svg>${left.join('')}
    <div class="tcol tmid"><div class="tchamp"><div class="tev" style="font-size:${Math.min(2, 10.5 / Math.max(4, Math.max(...String(S.name).split(/\s+/).map((w) => w.length)))).toFixed(2)}em">${esc(S.name)}</div><div class="tct">🏆 ${esc(t('treeChamp'))}</div>${champ ? `${tile(champ)}<b>${tn(champ)}</b>` : '<div class="tq">?</div>'}</div>${treeBox(fin, null)}</div>
    ${right.join('')}</div>`;
}
// Stregerne tegnes, når felterne står på skærmen (koordinater omregnes, så zoom ikke forskubber dem).
function drawTreeLines() {
  const tree = app.querySelector('.tree'); if (!tree) return;
  const svg = tree.querySelector('.tlines'), R0 = tree.getBoundingClientRect(), k = tree.offsetWidth / (R0.width || 1);
  const box = (el) => { const r = el.getBoundingClientRect(); return { l: (r.left - R0.left) * k, r: (r.right - R0.left) * k, y: ((r.top + r.bottom) / 2 - R0.top) * k }; };
  const mid = tree.querySelector('.tmid'), midX = mid ? box(mid) : null;
  let d = '';
  for (const el of tree.querySelectorAll('.tb[data-to]')) {
    const tg = tree.querySelector(`.tb[data-u="${CSS.escape(el.dataset.to)}"]`); if (!tg) continue;
    const a = box(el), b = box(tg), right = a.l > (midX ? (midX.l + midX.r) / 2 : b.l);
    const x1 = right ? a.l : a.r, x2 = right ? b.r : b.l, xm = (x1 + x2) / 2;
    d += `M${x1} ${a.y}H${xm}V${b.y}H${x2}`;
  }
  svg.setAttribute('width', tree.offsetWidth); svg.setAttribute('height', tree.offsetHeight);
  svg.innerHTML = `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2"/>`;
}

function screenView() {
  const slides = buildSlides();
  slide = ((slide % slides.length) + slides.length) % slides.length;
  const sl = slides[slide];
  onChamp = !!sl?.champ;
  const ann = Date.now() < annUntil && announce[0];
  return `<div class="show${S.status === 'open' ? ' hasqr' : ''}">
    <div class="sbody wrap" style="max-width:${sl.tree ? 'none' : Math.round(1240 / Math.min(zoom, 1)) + 'px'}"><div class="zin" style="zoom:${zoom}"><div class="row"><h2 class="grow" style="margin:0">${esc(sl.title)}</h2>${sl.page ? `<span class="mute">${esc(sl.page)}</span>` : ''}</div><div class="scontent">${sl.html}</div></div></div>
    <div class="sbar wrap" style="max-width:${Math.round(1240 / Math.min(zoom, 1))}px"><div class="dots">${slides.map((_, i) => `<i${i === slide ? ' class="on"' : ''}></i>`).join('')}</div>
      <button data-a="sPrev" aria-label="${esc(t('prev'))}">‹</button><button data-a="sPause">${esc(paused ? t('play') : t('pause'))}</button><button data-a="sNext" aria-label="${esc(t('next'))}">›</button><span class="zoomc"><button data-a="zOut" aria-label="${esc(t('smaller'))}" title="${esc(t('smaller'))}" ${zoom <= 0.5 ? 'disabled' : ''}>A−</button><span class="mute">${Math.round(zoom * 100)}%</span><button data-a="zIn" aria-label="${esc(t('bigger'))}" title="${esc(t('bigger'))}" ${zoom >= 1.5 ? 'disabled' : ''}>A+</button></span><button data-a="sFull">${esc(t('fullscreen'))}</button></div>
    ${S.status === 'open' ? `<div class="qr">${qrSVG(regLink())}<span>${esc(t('scanQr'))}</span><small>${esc(t('qrOne'))}</small></div>` : ''}
    ${ann && Date.now() - annStart < annIntro ? introHTML() : ann ? `<div class="ann" role="status"><div style="animation-delay:-${Math.max(0, Date.now() - annStart - annIntro)}ms"><div class="mute">${esc(t('result'))} · ${esc(ann.round)}${ann.table ? ' · ' + esc(t('table', { n: ann.table })) : ''}</div>${tile(ann.wid, 'xl')}<div class="big">${esc(ann.w)}</div><div>${ann.champ ? esc(t('winnerOf', { name: S.name })) : esc(t('beatShort', { l: ann.l }))}</div></div></div>` : ''}
  </div>`;
}

const ANN_MS = 10000;
// Først en bold der rammer koppen, derefter vinderen og konfetti.
const INTRO_MS = 1900;
let annStart = 0, annIntro = 0, annT = 0;
function startAnn() {
  annIntro = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : INTRO_MS;
  annStart = Date.now();
  annUntil = annStart + annIntro + ANN_MS;
  clearTimeout(annT);
  if (annIntro) { playShot(annIntro); annT = setTimeout(() => { confetti(ANN_MS); render(); }, annIntro); }
  else confetti(ANN_MS);
}
// Kastet tegnes på et lærred uden for siden, så det kører glat, selv om siden tegnes om.
function introHTML() { return '<div class="ann intro" aria-hidden="true"></div>'; }
function playShot(ms) {
  let cv = document.getElementById('shotcv');
  if (!cv) { cv = document.createElement('canvas'); cv.id = 'shotcv'; document.body.appendChild(cv); }
  const ctx = cv.getContext('2d'), t0 = performance.now();
  const ease = (x) => 1 - (1 - x) * (1 - x);
  const drops = Array.from({ length: 14 }, (_, i) => ({ a: -Math.PI / 2 + (i / 13 - 0.5) * 2.2 + (Math.random() - 0.5) * 0.3, v: 0.6 + Math.random() * 0.7, r: 0.5 + Math.random() * 0.6 }));
  // Rød plastikkop med hvid kant. (x, y) er midten af kanten, w er kantens bredde.
  function cupBody(x, y, w, jig = 0) {
    const h = w * 1.18, bw = w * 0.66, k = w * 0.035;
    ctx.save(); ctx.translate(x, y + h); ctx.rotate(jig); ctx.translate(-x, -(y + h));
    ctx.beginPath(); ctx.moveTo(x - w / 2, y); ctx.lineTo(x - bw / 2, y + h); ctx.ellipse(x, y + h, bw / 2, bw * 0.12, 0, Math.PI, 0, true); ctx.lineTo(x + w / 2, y); ctx.ellipse(x, y, w / 2, w * 0.14, 0, 0, Math.PI, false); ctx.closePath();
    const g = ctx.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
    g.addColorStop(0, '#6d070c'); g.addColorStop(0.18, '#b3121b'); g.addColorStop(0.36, '#ff5a5f'); g.addColorStop(0.46, '#e3202b'); g.addColorStop(0.8, '#a10e17'); g.addColorStop(1, '#5c060a');
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.18)'; ctx.lineWidth = k * 0.6;
    for (const f of [0.22, 0.42, 0.62]) { const yy = y + h * f, ww = w - (w - bw) * f; ctx.beginPath(); ctx.ellipse(x, yy, ww / 2, ww * 0.14, 0, 0.05, Math.PI - 0.05); ctx.stroke(); }
    ctx.beginPath(); ctx.ellipse(x, y, w / 2, w * 0.14, 0, 0, Math.PI); ctx.lineWidth = k * 1.6; ctx.strokeStyle = '#f7f7f5'; ctx.stroke();
    ctx.restore();
  }
  function cupTop(x, y, w) {
    const k = w * 0.035;
    ctx.beginPath(); ctx.ellipse(x, y, w / 2, w * 0.14, 0, 0, Math.PI * 2); ctx.fillStyle = '#4a0408'; ctx.fill();
    ctx.beginPath(); ctx.ellipse(x, y + w * 0.05, w * 0.42, w * 0.105, 0, 0, Math.PI * 2);
    const b = ctx.createLinearGradient(0, y - w * 0.05, 0, y + w * 0.15); b.addColorStop(0, '#ffd36a'); b.addColorStop(1, '#c98a12'); ctx.fillStyle = b; ctx.fill();
    ctx.beginPath(); ctx.ellipse(x, y, w / 2, w * 0.14, 0, Math.PI, Math.PI * 2); ctx.lineWidth = k * 1.6; ctx.strokeStyle = '#fbfbf8'; ctx.stroke();
  }
  function ball(x, y, r) {
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.6, '#f1eee8'); g.addColorStop(1, '#bdb6aa');
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
  }
  function frame(now) {
    const t = (now - t0) / 1000, dpr = devicePixelRatio || 1, W = innerWidth, H = innerHeight;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const u = Math.min(W, H * 1.5) / 1000, cx = W / 2, top = H * 0.42;
    // Bord i perspektiv
    ctx.beginPath(); ctx.moveTo(cx - 380 * u, top); ctx.lineTo(cx + 380 * u, top); ctx.lineTo(cx + W, H); ctx.lineTo(cx - W, H); ctx.closePath();
    const tg = ctx.createLinearGradient(0, top, 0, H); tg.addColorStop(0, 'rgba(0,0,0,.42)'); tg.addColorStop(1, 'rgba(0,0,0,.18)'); ctx.fillStyle = tg; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 3 * u; ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - 380 * u, top); ctx.lineTo(cx + 380 * u, top); ctx.stroke();
    // Kopper i trekant (3-2-1). Bolden rammer den forreste.
    const w0 = 140 * u, rows = [[-1, 0, 1], [-0.5, 0.5], [0]], cups = [];
    rows.forEach((row, ri) => row.forEach((c) => { const sc = 0.86 + ri * 0.07, w = w0 * sc; cups.push({ x: cx + c * w * 1.04, y: top - 20 * u + ri * w * 0.42, w }); }));
    const target = cups[cups.length - 1];
    const hit = 1.05, fly = Math.min(1, t / hit);
    const jig = t > hit && t < hit + 0.5 ? Math.sin((t - hit) * 28) * 0.05 * (1 - (t - hit) / 0.5) : 0;
    for (const c of cups) {
      ctx.beginPath(); ctx.ellipse(c.x, c.y + c.w * 1.18, c.w * 0.4, c.w * 0.07, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fill();
      cupTop(c.x, c.y, c.w); if (c !== target) cupBody(c.x, c.y, c.w);
    }
    // Bolden: fra kameraet i en bue ned i koppen; den bliver mindre, jo længere væk den er.
    const rb = target.w * 0.19, e = ease(fly), r = 46 * u + (rb - 46 * u) * e;
    const bx = cx + 260 * u * (1 - e), floorY = H * 1.02 + (target.y + target.w * 0.05 - H * 1.02) * e;
    let by = floorY - Math.sin(Math.PI * fly) * H * 0.42;
    if (t <= hit) {
      const sy = H * 0.98 + (target.y + target.w * 1.1 - H * 0.98) * e, sw = r * (0.9 + 0.6 * (1 - Math.sin(Math.PI * fly)));
      ctx.beginPath(); ctx.ellipse(bx, sy, sw, sw * 0.25, 0, 0, Math.PI * 2); ctx.fillStyle = `rgba(0,0,0,${0.12 + 0.2 * e})`; ctx.fill();
    }
    if (t > hit) by = target.y + target.w * 0.05 + Math.min(1, (t - hit) / 0.25) * rb * 1.6;
    ctx.save();
    if (t > hit - 0.05) { ctx.beginPath(); ctx.rect(0, 0, W, target.y + target.w * 0.06); ctx.ellipse(target.x, target.y, target.w / 2, target.w * 0.14, 0, 0, Math.PI); ctx.clip(); }
    if (t < hit + 0.3) ball(t > hit ? target.x : bx, by, t > hit ? rb : r);
    ctx.restore();
    cupBody(target.x, target.y, target.w, jig);
    // Øl der sprøjter op
    if (t > hit && t < hit + 0.8) {
      const d = t - hit;
      for (const p of drops) {
        const vx = Math.cos(p.a) * p.v * target.w * 1.6, vy = Math.sin(p.a) * p.v * target.w * 2.6;
        const x = target.x + vx * d, y = target.y + target.w * 0.04 + vy * d + 0.5 * target.w * 9 * d * d;
        ctx.beginPath(); ctx.arc(x, y, target.w * 0.055 * p.r * (1 - d / 0.8 * 0.4), 0, Math.PI * 2); ctx.fillStyle = `rgba(255,214,110,${1 - d / 0.8})`; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = `rgba(255,255,255,${0.8 * (1 - d / 0.8)})`; ctx.stroke();
      }
    }
    if (t * 1000 < ms) requestAnimationFrame(frame); else ctx.clearRect(0, 0, W, H);
  }
  requestAnimationFrame(frame);
}

// Konfetti over resultatet. Ligger uden for siden, så den ikke nulstilles, når siden tegnes igen.
let confettiEnd = 0;
function confetti(ms) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let cv = document.getElementById('confetti');
  if (!cv) { cv = document.createElement('canvas'); cv.id = 'confetti'; document.body.appendChild(cv); }
  const fresh = Date.now() >= confettiEnd;
  confettiEnd = Date.now() + ms;
  if (!fresh) return;
  const ctx = cv.getContext('2d');
  const colors = ['#ffffff', '#ffd43b', '#1f4fd1', '#46c98b', '#ff9fb2', '#151515'];
  let parts = [];
  const spawn = (n) => { for (let i = 0; i < n; i++) parts.push({ x: Math.random() * cv.width, y: -20 - Math.random() * cv.height * 0.5, w: 6 + Math.random() * 8, h: 10 + Math.random() * 10, vx: -1.5 + Math.random() * 3, vy: 2 + Math.random() * 3.5, r: Math.random() * 6, vr: -0.15 + Math.random() * 0.3, c: colors[i % colors.length] }); };
  const size = () => { cv.width = innerWidth * devicePixelRatio; cv.height = innerHeight * devicePixelRatio; };
  size(); spawn(160);
  const tick = () => {
    if (cv.width !== innerWidth * devicePixelRatio) size();
    ctx.clearRect(0, 0, cv.width, cv.height);
    const live = Date.now() < confettiEnd;
    if (live && parts.length < 220) spawn(3);
    const k = devicePixelRatio;
    for (const p of parts) {
      p.x += p.vx * k; p.y += p.vy * k; p.r += p.vr; p.vx += Math.sin(p.y / 60) * 0.02;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
      ctx.fillRect(-p.w * k / 2, -p.h * k / 2, p.w * k, p.h * k * Math.abs(Math.cos(p.r))); ctx.restore();
    }
    parts = parts.filter((p) => p.y < cv.height + 40);
    if (live || parts.length) requestAnimationFrame(tick); else ctx.clearRect(0, 0, cv.width, cv.height);
  };
  requestAnimationFrame(tick);
}

// Finder nyligt afgjorte kampe, så storskærmen kan vise resultatet.
function checkResults() {
  if (!S) return;
  const done = S.matches.filter((m) => m.status === 'done' && !m.bye);
  if (seenDone && view() === 'skaerm') {
    for (const m of done) if (!seenDone.has(m.id) && !m.walkover) announce.push({ wid: m.winner, w: E.teamName(S, m.winner), l: E.teamName(S, m.winner === m.a ? m.b : m.a), round: rn(m.round), table: m.table });
    if (S.status === 'done' && seenDone.size && !seenDone.has('champ')) announce.push({ wid: S.champion, w: E.teamName(S, S.champion), l: '', round: t('st.champion'), champ: true });
  }
  seenDone = new Set(done.map((m) => m.id));
  if (S.status === 'done') seenDone.add('champ');
  if (announce.length && Date.now() >= annUntil) startAnn();
}

setInterval(() => {
  if (view() !== 'skaerm' || !loaded || !created()) return;
  if (announce.length && Date.now() >= annUntil) { announce.shift(); if (announce.length) startAnn(); render(); lastTick = Date.now(); return; }
  if (Date.now() < annUntil) return;
  if (onChamp) confetti(1200);
  if (!paused && Date.now() - lastTick >= SLIDE_MS) { slide++; lastTick = Date.now(); render(); }
}, 500);
addEventListener('keydown', (e) => {
  if (view() !== 'skaerm' || e.target.matches?.('input,select,textarea')) return;
  if (e.key === 'ArrowRight') { slide++; lastTick = Date.now(); render(); }
  else if (e.key === 'ArrowLeft') { slide--; lastTick = Date.now(); render(); }
  else if (e.key === ' ') { e.preventDefault(); paused = !paused; render(); }
});
// I fuld skærm fader knapperne nederst væk og kommer frem, når musen bevæges.
let idleT = 0;
function wake() {
  document.documentElement.classList.remove('idle');
  clearTimeout(idleT);
  if (document.fullscreenElement) idleT = setTimeout(() => document.documentElement.classList.add('idle'), 2500);
}
['mousemove', 'pointerdown', 'keydown', 'touchstart'].forEach((ev) => addEventListener(ev, wake, { passive: true }));
document.addEventListener('fullscreenchange', wake);
addEventListener('resize', () => { fit = 0; if (view() === 'skaerm') render(); });

/* ---------- Arrangør ---------- */

// Viser hvor turneringen er: hver runde med antal færdige kampe.
function progressHTML() {
  if (S.status !== 'running' && S.status !== 'done') return '';
  const plan = E.roundPlan(S);
  const cur = plan.find((p) => p.done < p.games)?.r;
  const name = (p) => (p.key === 'round' ? t('rn.round', { n: p.r }) : t('rn.' + p.key));
  return `<ol class="steps">${plan.map((p) => {
    const st = p.done >= p.games && p.r <= S.round ? 'done' : p.r === cur ? 'now' : 'later';
    return `<li class="${st}"><b>${st === 'done' ? '✓ ' : ''}${esc(name(p))}</b><span>${esc(t('progress', { done: p.done, total: p.games }))}${p.byes ? ' · ' + esc(t('byesN', { n: p.byes })) : ''}</span>${st === 'now' ? `<span class="tag live">${esc(t('now'))}</span>` : ''}</li>`;
  }).join('')}</ol>`;
}


function adminView() {
  if (!isAdmin()) {
    const first = !store.hasOrg(), demo = store.mode === 'demo';
    const recF = `<form id="recF" class="row" style="align-items:end">${first && demo ? '' : `<div class="grow"><label for="rcCode">${esc(t('rcCode'))}</label><input id="rcCode" autocomplete="off" autocapitalize="characters" required></div>`}
        <div class="grow"><label for="rcNew">${esc(t('pinNew'))}</label><input id="rcNew" type="password" minlength="${MIN_PIN}" required autocomplete="new-password"></div>
        <button${first ? ' class="pri"' : ''}>${esc(t(first ? 'save' : 'pinChange'))}</button></form>`;
    if (first) return `<div class="hero"><div class="wrap"><div class="card"><p class="big" style="margin-top:0">${esc(t('orgFirst'))}</p>${demo ? '' : `<p>${esc(t('orgFirstTxt'))}</p>`}${recF}${flashHTML()}</div></div></div>`;
    return `<div class="hero"><div class="wrap"><div class="card"><p class="big" style="margin-top:0">${esc(t('nav.admin'))}</p>
      <form id="login" class="row" style="align-items:end"><div class="grow"><label for="lPin">${esc(t('pin'))}</label><input id="lPin" type="password" autocomplete="current-password" required></div><button class="pri">${esc(t('unlock'))}</button></form>${flashHTML()}
      ${demo ? '' : `<details style="margin-top:16px"><summary>${esc(t('forgot'))}</summary><p class="mute">${esc(t('forgotHelp'))}</p>${recF}</details>`}</div></div></div>`;
  }
  if (!created()) {
    return `<div class="hero"><div class="wrap"><div class="card"><p class="big" style="margin-top:0">${esc(t('setupTitle'))}</p>
      <form id="setup" style="display:grid;gap:12px">
        <div><label for="sName">${esc(t('tName'))}</label><input id="sName" value="${esc(S?.name || 'Beerpong')}" maxlength="60" required></div>
        <button class="pri">${esc(t('create'))}</button></form>${flashHTML()}</div></div></div>`;
  }
  const link = regLink();
  const pre = S.status === 'open' || S.status === 'closed';
  const statusTxt = S.status === 'running' ? t('s.running', { r: rn(S.round) }) : t('s.' + S.status);
  const live = S.matches.filter((m) => m.status !== 'done').sort((a, b) => (b.disputed - a.disputed) || ((a.status === 'playing') ? -1 : 1));
  const doneAll = S.status !== 'open' && S.status !== 'closed' ? S.matches.filter((m) => m.status === 'done' && !m.bye).reverse() : [];
  const mrow = (m, fixed) => `<li><span class="grow">${m.status === 'playing' ? `<span class="tag live">${esc(t('inPlayAt', { n: m.table }))}</span> ` : m.status === 'waiting' ? `<span class="tag">${esc(t('queued'))}</span> ` : ''}${B(tn(m.a))} ${esc(t('vs'))} ${B(tn(m.b))}${tagGroup(m)}${oddsTag(m)}${m.walkover ? ` <span class="tag">${esc(t('walkover'))}</span>` : ''}
      ${m.disputed ? ` <span class="tag red">${esc(t('disputedShort'))}</span>` : ''}${!fixed && m.status === 'playing' && !m.disputed && Object.keys(m.conf || {}).length === 1 ? (() => { const who = Object.keys(m.conf)[0]; return `<br><span class="tag warn">${esc(t('halfReported', { x: E.teamName(S, who), w: E.teamName(S, m.conf[who]), y: E.teamName(S, who === m.a ? m.b : m.a) }))}</span>`; })() : ''}</span>
      ${[m.a, m.b].map((id) => { const sel = m.winner === id || (!fixed && m.conf[m.a] === id && m.conf[m.b] === id); return `<button data-a="setw" data-m="${esc(m.id)}" data-w="${esc(id)}"${sel ? ' class="ok" aria-pressed="true"' : ''}>${sel ? '✓ ' : ''}${t('xWon', { x: tn(id) })}</button>`; }).join('')}</li>`;
  const groupsDone = S.groups.filter((g) => S.matches.filter((m) => m.group === g.id).every((m) => m.status === 'done'));
  const grow = (g) => `<li><span class="grow">${esc(t('groupTitle'))}: ${E.standings(S, g).map((x) => `${tn(x.id)} (${x.wins})`).join(', ')}${g.tie ? ` <span class="tag red">${esc(t('tie'))}</span>` : ''}</span>
      ${g.teams.map((id) => `<button data-a="gw" data-g="${esc(g.id)}" data-w="${esc(id)}"${g.winner === id ? ' class="ok" aria-pressed="true"' : ''}>${g.winner === id ? '✓ ' : ''}${t('xAdvances', { x: tn(id) })}</button>`).join('')}
      ${g.tie ? `<button data-a="gw" data-g="${esc(g.id)}" data-w="">${esc(t('drawLots'))}</button>` : ''}</li>`;
  return `<div class="hero"><div class="wrap"><div class="card">
    <div class="row"><p class="big grow" style="margin:0">${esc(statusTxt)}</p>
      ${S.status === 'open' ? `<details class="dd" id="testDD"${testOpen ? ' open' : ''}><summary>${esc(t('testTitle'))} ▾</summary><div class="ddp">
        <p class="mute" style="margin-top:0">${esc(t('testHelp'))}</p>
        <form id="testF" class="row" style="align-items:end">
          <div style="flex:1 1 110px"><label for="tTeams">${esc(t('testTeams'))}</label><input id="tTeams" type="number" min="2" max="200" value="${esc(testVals.n)}" inputmode="numeric"></div>
          <div style="flex:1 1 110px"><label for="tTables">${esc(t('nTables'))}</label><input id="tTables" type="number" min="1" max="50" value="${esc(testVals.tb ?? S.tables)}" inputmode="numeric"></div>
          <button class="pri" style="flex:1 1 100%">${esc(t('testBtn'))}</button></form></div></details>` : ''}
      ${S.status === 'open' ? `<button data-a="close">${esc(t('closeReg'))}</button>` : ''}
      ${S.status === 'closed' ? `<button data-a="open">${esc(t('openReg'))}</button>` : ''}
      ${pre ? `<button class="pri" data-a="start" ${S.teams.length < 2 ? 'disabled' : ''}>${esc(t('start'))}</button>` : ''}</div>
    ${flashHTML()}
    ${store.mode === 'live' && S.status !== 'done' ? `<p class="mute" style="margin:8px 0 0">📡 ${esc(t('keepOpen'))}</p>` : ''}
    ${progressHTML()}
    <div class="row" style="margin-top:18px;align-items:end">
      <div><label>${esc(t('nTables'))}</label><div class="stepper"><button data-a="tbl" data-d="-1" aria-label="−">−</button><output>${S.tables}</output><button data-a="tbl" data-d="1" aria-label="+">+</button></div></div>
      <form id="nameF" class="row grow" style="align-items:end"><div class="grow"><label for="aName">${esc(t('name'))}</label><input id="aName" value="${esc(S.name)}" maxlength="60"></div><button>${esc(t('saveName'))}</button></form>
    </div>
    <label class="check" style="margin-top:16px"><input type="checkbox" id="early" ${S.early ? 'checked' : ''}> <span>${esc(t('earlyLabel'))}<br><span class="mute" style="font-weight:400">${esc(t('earlyHelp'))}</span></span></label>
    <label class="check" style="margin-top:12px"><input type="checkbox" id="chances" ${S.chances ? 'checked' : ''}> <span>${esc(t('chLabel'))}<br><span class="mute" style="font-weight:400">${esc(t('chHelp'))}</span></span></label>
    <div class="row" style="margin-top:14px"><span class="grow">${esc(t('regLink'))} <b style="overflow-wrap:anywhere">${esc(link)}</b></span><button data-a="copy">${esc(t('copyLink'))}</button></div>
  </div></div></div>
  <section><div class="wrap"><details class="sec" data-k="events"${secOpen('events', false) ? ' open' : ''}><summary><h2>${esc(t('events'))}</h2></summary><p class="mute">${esc(t('eventsHelp'))}</p>
    <ul class="teams">${events().map((e) => { const act = e.id === (IDX?.active || BASE), lk = '#' + slugOf(e);
      return `<li><span class="grow">${e.id === TID ? `<b>${esc(S.name)}</b>` : esc(e.name)}${act ? ` <span class="tag live">${esc(t('evActive'))}</span>` : ''}<br><a class="mute" style="font-size:14px" href="${esc(lk)}/admin">${esc(lk)}</a></span>${act ? '' : `<button data-a="evGo" data-e="${esc(e.id)}">${esc(t(e.id === TID ? 'evMakeActive' : 'evSwitch'))}</button>`}${act || e.id === TID ? '' : `<button data-a="evDel" data-e="${esc(e.id)}">${esc(t('remove'))}</button>`}</li>`; }).join('')}</ul>
    <button data-a="evNew" style="margin-top:12px">${esc(t('evNew'))}</button></details></div></section>
  ${S.status === 'running' ? `<section><div class="wrap"><details class="sec" data-k="matches"${secOpen('matches', true) ? ' open' : ''}><summary><h2>${esc(t('matches'))}</h2></summary><p class="mute">${esc(t('matchesHelp'))}</p>
    ${[...new Set(live.map((m) => m.round))].sort((a, b) => a - b).map((r) => `<h3 class="rh">${esc(rn(r))}</h3><ul class="teams">${live.filter((m) => m.round === r).sort((a, b) => (b.disputed - a.disputed) || ((a.status === 'playing' ? 0 : 1) - (b.status === 'playing' ? 0 : 1)) || ((a.table ?? 99) - (b.table ?? 99))).map((m) => mrow(m)).join('')}</ul>`).join('') || `<p class="mute">${esc(t('noQueue'))}</p>`}</details></div></section>` : ''}
  ${groupsDone.length ? `<section><div class="wrap"><details class="sec" data-k="groups"${secOpen('groups', true) ? ' open' : ''}><summary><h2>${esc(t('groups'))}</h2></summary><ul class="teams">${groupsDone.map(grow).join('')}</ul></details></div></section>` : ''}
  ${doneAll.length ? `<section><div class="wrap"><details class="sec" data-k="decided"${secOpen('decided', false) ? ' open' : ''}><summary><h2>${esc(t('decided'))}</h2></summary><p class="mute">${esc(t('decidedHelp'))}</p>
    ${[...new Set(doneAll.map((m) => m.round))].map((r) => `<h3 class="rh">${esc(rn(r))}</h3><ul class="teams">${doneAll.filter((m) => m.round === r).map((m) => mrow(m, true)).join('')}</ul>`).join('')}</details></div></section>` : ''}
  <section><div class="wrap"><details class="sec" data-k="teams"${secOpen('teams', S.status !== 'running') ? ' open' : ''}><summary><h2>${esc(t('teamsN', { n: S.teams.length }))}</h2></summary>
    ${pre ? `<form id="addF" class="row" style="align-items:end;margin-bottom:12px"><div class="grow"><label for="addName">${esc(t('addManual'))}</label><input id="addName" maxlength="${E.MAX_NAME}" autocomplete="off"></div><button>${esc(t('add'))}</button></form>` : ''}
    <ul class="teams">${S.teams.map((x) => `<li><span class="grow">${av(x.id, 'm')}${x.withdrawn ? `<s>${esc(x.name)}</s> <span class="tag red">${esc(t('withdrawnTag'))}</span>` : esc(x.name)}</span>${typeof x.chance === 'number' ? `<span class="tag" title="${esc(t('chShort'))}">${x.chance} %</span>` : ''}<span class="mute">${esc(t('teamCode'))} <b class="code" style="font-size:18px;color:var(--ink)">${codeOf(x) ? esc(codeOf(x)) : '–'}</b></span><label class="btnlike" title="${esc(t(x.pic ? 'picChange' : 'picAdd'))}">📷<input type="file" accept="image/*" class="picin" data-for="admin" data-t="${esc(x.id)}"></label>${x.pic ? `<button data-a="picDel" data-t="${esc(x.id)}" title="${esc(t('picDel'))}">🗑</button>` : ''}<button data-a="ren" data-t="${esc(x.id)}">${esc(t('rename'))}</button><button data-a="newcode" data-t="${esc(x.id)}">${esc(t('newCode'))}</button>${S.status === 'running' && !['out', 'withdrawn', 'champion'].includes(E.teamStatus(S, x.id).kind) ? `<button data-a="wd" data-t="${esc(x.id)}">${esc(t('withdraw'))}</button>` : ''}${pre ? `<button data-a="rm" data-t="${esc(x.id)}">${esc(t('remove'))}</button>` : ''}</li>`).join('') || `<li class="mute">${esc(t('noTeams'))}</li>`}</ul></details></div></section>
  ${S.matches.length ? `<section><div class="wrap"><details class="sec" data-k="plan"${secOpen('plan', false) ? ' open' : ''}><summary><h2>${esc(t('plan'))}</h2></summary>${champHTML()}${bracketHTML()}</details></div></section>` : ''}
  <section><div class="wrap"><details class="sec" data-k="pin"${secOpen('pin', false) ? ' open' : ''}><summary><h2>${esc(t('pinTitle'))}</h2></summary><p class="mute">${esc(t('pinHelp'))}</p>
    <form id="pinF" class="row" style="align-items:end">
      <div class="grow"><label for="pOld">${esc(t('pinOld'))}</label><input id="pOld" type="password" required autocomplete="current-password"></div>
      <div class="grow"><label for="pNew">${esc(t('pinNew'))}</label><input id="pNew" type="password" minlength="${MIN_PIN}" required autocomplete="new-password"></div>
      <button>${esc(t('pinChange'))}</button></form></details></div></section>
  <section><div class="wrap"><details class="sec" data-k="reset"${secOpen('reset', false) ? ' open' : ''}><summary><h2>${esc(t('reset'))}</h2></summary><div class="row">
    <button data-a="restart" ${S.matches.length ? '' : 'disabled'}>${esc(t('restart'))}</button>
    <button data-a="wipe">${esc(t('wipe'))}</button>
    <button data-a="lock">${esc(t('lock'))}</button></div></details></div></section>`;
}

/* ---------- Render ---------- */

function chrome() {
  document.documentElement.lang = lang() === 'au' ? 'en-AU' : lang();
  const sl = route().slug;
  for (const a of document.querySelectorAll('nav a')) { a.textContent = t('nav.' + a.dataset.v); a.href = '#' + (sl ? sl + (a.dataset.v === 'hold' ? '' : '/' + a.dataset.v) : a.dataset.v); }
  $('demo').textContent = t('demo');
  // Menuerne øverst kan kun ses af en arrangør, der er logget ind.
  const adm = isAdmin();
  document.querySelector('header nav').hidden = !adm;
  $('langL').textContent = t('language');
  const sel = $('lang');
  if (!sel.options.length) sel.innerHTML = LANGS.map(([k, n]) => `<option value="${k}">${n}</option>`).join('');
  sel.value = lang();
  // Temavalg vises under sproget, kun for en arrangør, der er logget ind.
  const sk = $('skin'), on = view() === 'admin' && isAdmin() && created();
  $('skinW').hidden = !on;
  $('skinL').textContent = t('theme');
  if (on) {
    if (sk.dataset.l !== lang()) { sk.dataset.l = lang(); sk.innerHTML = ['classic', 'neon', 'gold', 'unicorn'].map((k) => `<option value="${k}">${esc(t('theme').split(' (')[0])}: ${esc(t('th.' + k))}</option>`).join(''); }
    sk.value = S.theme || 'classic';
    sk.title = t('theme');
  }
}
$('skin').addEventListener('change', async (e) => { const v = e.target.value; await act((s) => { s.theme = v; return s; }, t('themeSaved')); render(); });

let testOpen = false;
const testVals = { n: 20, tb: null };
app.addEventListener('toggle', (e) => { if (e.target.id === 'testDD') testOpen = e.target.open; }, true);
app.addEventListener('input', (e) => { if (e.target.id === 'rCh' && $('rChV')) $('rChV').textContent = e.target.value + ' %'; if (e.target.id === 'tTeams') testVals.n = e.target.value; if (e.target.id === 'tTables') testVals.tb = e.target.value; });

let unsubs = [];
let codesFor = '', unsubCodes = null;
const loadErr = (e) => { app.innerHTML = `<p class="wrap msg err">${esc(t('loadFail', { msg: e.message }))}</p>`; };
function openEvent(id) {
  unsubs.forEach((f) => f()); pending = [];
  if (id !== TID) { TID = id; S = raw = null; loaded = false; seenDone = null; announce.length = 0; me = ls.get(meKey()); flash = null; render(); }
  let stopQ = null; // ventelisten er kun relevant, indtil turneringen starter
  unsubs = [store.subscribe(TID, (s) => {
    raw = s; loaded = true; compose(); checkResults(); render(); followMine(); checkMyTable();
    const pre = s?.status === 'open' || s?.status === 'closed';
    if (pre && !stopQ) stopQ = store.subscribePending(TID, setPending); else if (!pre && stopQ) { stopQ(); stopQ = null; pending = []; }
  }, loadErr), () => stopQ?.()];
  watchCodes();
}
// Holdkoder hentes kun, når arrangøren er logget ind.
function watchCodes() {
  const want = isAdmin() ? TID : '';
  if (want === codesFor) return;
  unsubCodes?.(); unsubCodes = null; codes = new Map(); codesFor = want;
  if (want) unsubCodes = store.subscribeCodes(want, (m) => { codes = m; render(); });
}
// Listen over arrangementer. Findes den ikke endnu, er det kun det oprindelige arrangement.
const events = () => (IDX?.list?.length ? IDX.list : [{ id: BASE, name: S?.name || 'Beerpong', createdAt: 0 }]);
function idxUpdate(fn) {
  const cur = events();
  return store.update(INDEX_ID, (x) => { x.list ??= []; if (!x.list.length) x.list = structuredClone(cur); x.active ??= TID; fn(x); return x; }, () => ({ list: [], active: TID }));
}

// Hvilke sektioner på arrangørsiden er foldet ud (huskes på denne enhed).
const secState = ls.get('beerpong-sektioner') || {};
const secOpen = (k, def) => secState[k] ?? def;
app.addEventListener('click', (e) => { const sm = e.target.closest('.sec>summary'); if (!sm) return; const d = sm.parentElement; setTimeout(() => { secState[d.dataset.k] = d.open; ls.set('beerpong-sektioner', secState); }); });
let tblCols = 0; // kolonner i bordgitteret på storskærmen, som de faktisk vises
let holdUntil = 0; // arrangørsiden venter med at tegne, mens en knap viser "Gemt"
function render() {
  const v = view();
  if (v === 'admin' && Date.now() < holdUntil) { clearTimeout(render.t); render.t = setTimeout(render, holdUntil - Date.now() + 20); return; }
  chrome();
  document.querySelectorAll('nav a').forEach((a) => { if (a.dataset.v === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (!loaded) { app.innerHTML = `<p class="wrap" style="padding:30px 16px">${esc(t('loading'))}</p>`; return; }
  if (S) { S.groups ??= []; S.early ??= false; }
  document.documentElement.dataset.skin = S?.theme || 'classic';
  $('title').textContent = S?.name || 'Beerpong';
  document.title = S?.name || 'Beerpong';
  // Bevar hvad der er skrevet i felter, når siden tegnes igen.
  const keep = {}; const foc = document.activeElement?.id;
  app.querySelectorAll('input,select').forEach((e) => { if (e.id && e.type !== 'checkbox') keep[e.id] = e.value; });
  if (v === 'admin') app.innerHTML = adminView();
  else if (!created()) app.innerHTML = `<div class="hero"><div class="wrap"><div class="card"><p class="big" style="margin-top:0">${esc(t('notCreated'))}</p><p>${t('notCreatedTxt')}</p></div></div></div>`;
  else app.innerHTML = v === 'skaerm' ? screenView() : holdView();
  const show = app.querySelector('.show');
  if (show) {
    show.style.minHeight = Math.max(300, innerHeight - (app.getBoundingClientRect().top + scrollY)) + 'px';
    // Passer diaset ikke på skærmen, deles listerne i mindre bidder.
    if (document.documentElement.scrollHeight > innerHeight + 2 && fit < 12) { fit++; return render(); }
    const g = show.querySelector('.tables.screen');
    if (g) { const n = getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length; if (n && n !== tblCols && !render.measuring) { tblCols = n; render.measuring = true; try { render(); } finally { render.measuring = false; } return; } }
  }
  for (const [id, val] of Object.entries(keep)) { const e = $(id); if (e && e.type !== 'password') e.value = val; }
  drawTreeLines();
  if ($('rCh') && $('rChV')) $('rChV').textContent = $('rCh').value + ' %';
  if (foc && $(foc) && app.contains($(foc))) $(foc).focus();
}

/* ---------- Handlinger ---------- */

// Holdet melder vinderen af sin egen kamp (null = fortryd). Arrangørens enhed fører den ind i turneringen.
async function reportMine(kamp, vinder) {
  const was = mine;
  clearTimeout(mineT); mine = { ...(mine ?? {}), kamp, vinder }; mineAt = Date.now(); compose(); render();
  try { await store.reportWinner(TID, me.id, me.code, kamp, vinder); followMine(); }
  catch (er) { mine = was; compose(); flash = { text: errText(er), err: true }; }
}

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target.id;
  flash = null;
  if (f === 'reg') {
    const name = $('rName').value;
    const id = uid(), code = makeCode();
    const chance = S.chances && $('rCh') ? Math.round(Number($('rCh').value)) : null;
    try {
      E.addTeam(structuredClone(S), { id, name }); // samme kontrol som i turneringen: navn, længde og om det er taget
      const nm = name.trim().replace(/\s+/g, ' '), pic = pendingPic ? Date.now() : null;
      if (pic) pics.set(id, { v: pic, url: URL.createObjectURL(await (await fetch(pendingPic)).blob()) });
      flash = { text: t('saving') }; render();
      await store.register(TID, { id, name: nm, chance, pic, img: pendingPic, code });
      pendingPic = null; me = { id, code }; ls.set(meKey(), me); if ($('rName')) $('rName').value = ''; flash = { text: t('welcome', { code }) };
      followMine();
    } catch (er) { flash = { text: errText(er), err: true }; }
  } else if (f === 'join') {
    const id = $('jTeam').value, code = $('jCode').value.trim().toUpperCase();
    try {
      if (await store.claim(TID, id, code)) { me = { id, code }; ls.set(meKey(), me); followMine(); }
      else flash = { text: t('wrongCode'), err: true };
    } catch (er) { flash = { text: errText(er), err: true }; }
  } else if (f === 'setup') {
    const name = $('sName').value.trim() || 'Beerpong';
    await act((s) => { if (s.created) { const er = new Error('exists'); er.user = true; er.code = 'exists'; throw er; } s.name = name; s.created = true; return s; });
  } else if (f === 'login') {
    try { await store.login($('lPin').value); } catch (er) { flash = { text: errText(er), err: true }; }
  } else if (f === 'recF') {
    try { await store.recover($('rcCode')?.value ?? '', $('rcNew').value); flash = { text: t('pinChanged') }; } catch (er) { flash = { text: errText(er), err: true }; }
  } else if (f === 'pinF') {
    try { await store.changePin($('pOld').value, $('pNew').value); flash = { text: t('pinChanged') }; if ($('pOld')) $('pOld').value = $('pNew').value = ''; }
    catch (er) { flash = { text: errText(er), err: true }; }
  } else if (f === 'nameF') {
    const name = $('aName').value.trim();
    if (name && await act((s) => { s.name = name; return s; }, t('nameSaved'))) {
      const old = curSlug(), ns = uniqueSlug(name, TID);
      await idxUpdate((x) => { const e = x.list.find((y) => y.id === TID); if (e) { e.name = name; if (ns !== old) { e.slugs = [...new Set([...(e.slugs || []), old])].filter((z) => z !== ns); } e.slug = ns; } });
      if (route().slug && ns !== old) goSlug(ns);
    }
  } else if (f === 'testF') {
    const n = Math.floor(Number($('tTeams').value)), tb = Math.floor(Number($('tTables').value));
    if (!(n >= 2 && n <= 200) || !(tb >= 1 && tb <= 50)) { flash = { text: t('testBad'), err: true }; return render(); }
    if (!(await ask(t('testQ'), t('testTxt', { n, tables: tb }), t('testBtn')))) return render();
    const adj = t('testAdj').split(','), noun = t('testNoun').split(',');
    const used = new Set(), teams = [];
    for (let i = 0; i < n; i++) {
      let name = `${adj[i % adj.length]} ${noun[Math.floor(i / adj.length) % noun.length]}`;
      // Varierende længde: nogle navne får et ekstra ord (højst E.MAX_NAME tegn).
      if (Math.random() < 0.35) { const extra = `${name} ${adj[Math.floor(Math.random() * adj.length)]}`; if (extra.length <= E.MAX_NAME) name = extra; }
      if (used.has(name)) name += ' ' + (i + 1);
      used.add(name);
      const code = makeCode();
      teams.push({ id: uid() + i, name, code, createdAt: Date.now() + i, chance: Math.floor(Math.random() * 101) });
    }
    // Mindst ét hold med 1 tegn og ét med det maksimale antal tegn, på tilfældige pladser.
    const ix = teams.map((_, i) => i).sort(() => Math.random() - 0.5);
    teams[ix[0]].name = 'X';
    let long = ''; for (let k = 0; long.length < E.MAX_NAME; k++) long += (k ? ' ' : '') + (k % 2 ? noun : adj)[Math.floor(Math.random() * (k % 2 ? noun : adj).length)];
    long = long.slice(0, E.MAX_NAME); if (long.endsWith(' ')) long = long.slice(0, -1) + 'X';
    if (n > 1) teams[ix[1]].name = long;
    // Tilfældigt testbillede til hvert hold. Gamle billeder fra hold, der erstattes, slettes.
    flash = { text: t('testPics') }; render();
    const oldPics = S.teams.filter((x) => x.pic).map((x) => x.id);
    await Promise.all(oldPics.map((id) => store.delPic(picKey(id)).catch(() => {})));
    for (let i = 0; i < teams.length; i += 8) {
      await Promise.all(teams.slice(i, i + 8).map(async (tm) => {
        const img = testPhoto(tm.name);
        try { await store.setPic(picKey(tm.id), img); tm.pic = Date.now(); pics.set(tm.id, { v: tm.pic, url: URL.createObjectURL(await (await fetch(img)).blob()) }); } catch {}
      }));
    }
    await act((s) => { const x = E.newState(s.name); x.created = true; x.early = !!s.early; x.chances = !!s.chances; x.theme = s.theme || "classic"; x.tables = tb; x.teams = teams; x.status = 'closed'; return x; }, t('testDone', { n, tables: tb }));
    me = null; ls.del(meKey()); testOpen = false;
  } else if (f === 'addF') {
    const name = $('addName').value, id = uid(), code = makeCode();
    const ok = await act((s) => E.addTeam(s, { id, name, code }, true));
    if (ok) { $('addName').value = ''; flash = { text: t('added', { name: name.trim(), code }) }; }
  }
  render();
});

app.addEventListener('change', async (e) => {
  if (e.target.classList?.contains('picin')) {
    const inp = e.target, file = inp.files?.[0], kind = inp.dataset.for; inp.value = '';
    if (!file) return;
    let img;
    try { img = await shrinkPhoto(file); } catch { flash = { text: t('picErr'), err: true }; return render(); }
    if (kind === 'reg') { pendingPic = img; return render(); }
    const id = kind === 'team' ? myTeam()?.id : inp.dataset.t;
    if (!id) return;
    flash = { text: t('saving') }; render();
    try {
      const v = Date.now(), url = URL.createObjectURL(await (await fetch(img)).blob());
      if (kind === 'team') { await store.setMyPic(TID, id, me.code, img, v); pics.set(id, { v, url }); flash = { text: t('picSaved') }; return render(); }
      await store.setPic(picKey(id), img); pics.set(id, { v, url });
      await act((s) => { const x = s.teams.find((y) => y.id === id); if (x) x.pic = v; return s; }, t('picSaved'));
    } catch (er) { flash = { text: errText(er), err: true }; render(); }
    return;
  }
  if (e.target.id === 'chances') { const on = e.target.checked; await act((s) => { s.chances = on; return s; }, t(on ? 'chOn' : 'chOff')); render(); return; }
  if (e.target.id === 'early') { const on = e.target.checked; await act((s, r) => E.setEarly(s, on, r), t(on ? 'earlyOn' : 'earlyOff')); render(); }
});

app.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-a]');
  if (!b) return;
  const a = b.dataset.a;
  if (a === 'sPrev' || a === 'sNext') { slide += a === 'sNext' ? 1 : -1; lastTick = Date.now(); return render(); }
  if (a === 'zOut' || a === 'zIn') { zoom = Math.round(Math.min(1.5, Math.max(0.5, zoom + (a === 'zIn' ? 0.1 : -0.1))) * 10) / 10; ls.set('beerpong-zoom', zoom); fit = 0; return render(); }
  if (a === 'sPause') { paused = !paused; lastTick = Date.now(); return render(); }
  if (a === 'sFull') { try { document.fullscreenElement ? await document.exitFullscreen() : await document.documentElement.requestFullscreen(); } catch {} return; }
  flash = null;
  b.classList.add('busy');
  if (a === 'win') {
    const tm = myTeam(); if (!tm) return;
    const m = E.teamStatus(S, tm.id).match;
    await reportMine(m.id, b.dataset.w);
  } else if (a === 'picDel') {
    const id = b.dataset.t;
    if (await ask(t('picDel'), t('picDelTxt', { name: E.teamName(S, id) }), t('picDel'))) {
      try { await store.delPic(picKey(id)); } catch {}
      pics.delete(id); await act((s) => { const x = s.teams.find((y) => y.id === id); if (x) delete x.pic; return s; });
    }
  } else if (a === 'undo') {
    const tm = myTeam(); if (!tm) return;
    const m = E.teamStatus(S, tm.id).match;
    await reportMine(m.id, null);
  } else if (a === 'logout') {
    if (await ask(t('switchQ'), t('switchTxt', { code: me.code }), t('switchTeam'))) { me = null; ls.del(meKey()); followMine(); compose(); }
  } else if (a === 'close') await act((s) => E.setOpen(s, false), t('regClosedMsg'));
  else if (a === 'open') await act((s) => E.setOpen(s, true), t('regOpenMsg'));
  else if (a === 'start') {
    if (await ask(t('startQ'), t('startTxt', { n: S.teams.length, tables: S.tables }), t('startBtn'))) await act((s, r) => E.start(s, r), t('started'));
  } else if (a === 'tbl') await act((s) => E.setTables(s, s.tables + Number(b.dataset.d)));
  else if (a === 'copy') {
    try { await navigator.clipboard.writeText(regLink()); flash = { text: t('copied') }; } catch { flash = { text: t('copyFail'), err: true }; }
  } else if (a === 'setw') {
    // Vis "Gemt" på knappen i 1 sekund, før kampen forsvinder fra listen.
    b.closest('li')?.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    b.classList.remove('busy'); b.classList.add('ok', 'saved'); b.textContent = '✓ ' + t('savedBtn');
    holdUntil = Date.now() + 1000;
    await act((s, r) => E.adminSetWinner(s, b.dataset.m, b.dataset.w, r), t('setWinner', { x: E.teamName(S, b.dataset.w) }));
    const wait = holdUntil - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    holdUntil = 0;
  }
  else if (a === 'gw') await act((s, r) => E.setGroupWinner(s, b.dataset.g, b.dataset.w || null, r), b.dataset.w ? t('setAdv', { x: E.teamName(S, b.dataset.w) }) : t('lotsDrawn'));
  else if (a === 'rm') {
    if (await ask(t('removeQ'), t('removeTxt', { x: E.teamName(S, b.dataset.t) }), t('remove'))) await act((s) => E.removeTeam(s, b.dataset.t));
  } else if (a === 'ren') {
    const id = b.dataset.t, v = await ask(t('renameTitle'), '', t('save'), E.teamName(S, id));
    if (v) await act((s) => E.renameTeam(s, id, v), t('renamed'));
  } else if (a === 'newcode') {
    const code = makeCode(), id = b.dataset.t;
    if (await act((s) => { const x = s.teams.find((y) => y.id === id); if (x) x.code = code; return s; })) flash = { text: t('newCodeMsg', { x: E.teamName(S, id), code }) };
  } else if (a === 'wd') {
    const id = b.dataset.t, nm = E.teamName(S, id);
    if (await ask(t('withdrawQ', { x: nm }), t('withdrawTxt', { x: nm }), t('withdraw'))) await act((s, r) => E.withdraw(s, id, r), t('withdrawnMsg', { x: nm }));
  } else if (a === 'restart') {
    if (await ask(t('restartQ'), t('restartTxt'), t('restart'))) await act((s) => { s.matches = []; s.groups = []; s.round = 0; s.champion = null; s.status = 'closed'; return s; }, t('restarted'));
  } else if (a === 'wipe') {
    if (await ask(t('wipeQ'), t('wipeTxt'), t('wipe'))) await act((s) => { const n = E.newState(s.name); n.created = true; n.tables = s.tables; n.early = !!s.early; n.chances = !!s.chances; n.theme = s.theme || "classic"; return n; }, t('wiped'));
  } else if (a === 'lock') { await store.logout(); }
  else if (a === 'evNew') {
    const v = await ask(t('evNewQ'), t('evNewTxt'), t('evCreate'), '', t('name')), name = typeof v === 'string' ? v.trim() : '';
    if (name) {
      const id = 'e' + Date.now().toString(36), base = S;
      try {
        await store.update(id, () => { const n = E.newState(name.slice(0, 60)); n.created = true; n.tables = base.tables; n.early = !!base.early; n.theme = base.theme || "classic"; return n; });
        const slug = uniqueSlug(name.slice(0, 60), id);
        await idxUpdate((x) => { x.list.push({ id, name: name.slice(0, 60), slug, createdAt: Date.now() }); x.active = id; });
        goSlug(slug);
        flash = { text: t('evCreated', { x: name }) };
      } catch (e) { flash = { text: errText(e), err: true }; }
    }
  } else if (a === 'evGo') {
    const e = events().find((x) => x.id === b.dataset.e);
    if (e && await ask(t('evSwitchQ', { x: e.name }), t('evSwitchTxt'), t('evSwitch'))) {
      try { await idxUpdate((x) => { x.active = e.id; }); goSlug(slugOf(e)); flash = { text: t('evSwitched', { x: e.name }) }; } catch (er) { flash = { text: errText(er), err: true }; }
    }
  } else if (a === 'evDel') {
    const e = events().find((x) => x.id === b.dataset.e);
    if (e && e.id !== TID && await ask(t('evDelQ', { x: e.name }), t('evDelTxt'), t('remove'))) {
      try { await idxUpdate((x) => { x.list = x.list.filter((y) => y.id !== e.id); }); await store.remove(e.id); flash = { text: t('evDeleted', { x: e.name }) }; } catch (er) { flash = { text: errText(er), err: true }; }
    }
  }
  render();
});

$('lang').addEventListener('change', (e) => { setLang(e.target.value); render(); });
addEventListener('hashchange', () => { flash = null; if (store && IDX !== undefined) { const a = wantedEvent(); if (a !== TID) openEvent(a); } render(); scrollTo(0, 0); });
setInterval(() => { if (view() !== 'admin' && !document.activeElement?.matches('input,select')) render(); }, 30000);

{
  render();
  try {
    store = await openStore();
    $('demo').hidden = store.mode !== 'demo';
    store.onChange(() => { watchCodes(); render(); keepAwake(); });
    if (view() === 'admin') await store.ready;
    store.subscribe(INDEX_ID, (x) => { IDX = x; const a = wantedEvent(); if (a !== TID || !unsubs.length) openEvent(a); else render(); }, loadErr);
  } catch (e) {
    app.innerHTML = `<p class="wrap msg err">${esc(t('loadFail', { msg: e.message }))}</p>`;
  }
}
