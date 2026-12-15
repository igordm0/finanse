// ===== Finanse – prywatny tracker wydatków (etap 1) =====
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, addDoc, setDoc, updateDoc, deleteDoc, getDoc, getDocs, onSnapshot,
  query, where, orderBy, serverTimestamp, writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { parseBankFile, guessCategory, merchantKey, cleanNote } from './importer.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBreFp1ZUyvBb-KhK8VKbHpws3nHxK9DM8',
  authDomain: 'finanse-tracker-bd864.firebaseapp.com',
  projectId: 'finanse-tracker-bd864',
  storageBucket: 'finanse-tracker-bd864.firebasestorage.app',
  messagingSenderId: '22934822071',
  appId: '1:22934822071:web:db0f5d8a436cc8ed3a4132',
};

const APP_VERSION = '2.0.0';

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = initializeFirestore(fbApp, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

// ---------- Domyślne kategorie ----------
const PALETTE = ['#e8a33d', '#7fd1a8', '#8c9cf0', '#d9695f', '#5fb3c9', '#c48ad8', '#d8c46a', '#e48fb2', '#9db86b', '#6fc2b0', '#b9a1e8', '#e0876a', '#a7c4d9', '#c9b07a', '#88b8f0', '#9aa8a2'];
const COLORS = PALETTE.slice(0, 12);
const DEFAULT_CATS = [
  ['expense', '🛒', 'Zakupy spożywcze', '#3ddc97'],
  ['expense', '🍔', 'Jedzenie na mieście', '#ffb547'],
  ['expense', '🚗', 'Transport i paliwo', '#4f8cff'],
  ['expense', '🏠', 'Dom i opłaty', '#2ec4b6'],
  ['expense', '📱', 'Telefon i raty', '#6a5cff'],
  ['expense', '🔄', 'Subskrypcje', '#c77dff'],
  ['expense', '🎮', 'Gry i rozrywka', '#ff7eb6'],
  ['expense', '👕', 'Ubrania', '#ffd93d'],
  ['expense', '🧴', 'Higiena i kosmetyki', '#2ec4b6'],
  ['expense', '💊', 'Zdrowie', '#ff6b6b'],
  ['expense', '🎓', 'Studia', '#4f8cff'],
  ['expense', '🚘', 'Prawo jazdy', '#ffb547'],
  ['expense', '🎁', 'Prezenty', '#ff7eb6'],
  ['expense', '📦', 'Inne', '#8b95a5'],
  ['income', '💼', 'Wypłata', '#3ddc97'],
  ['income', '💸', 'Inne wpływy', '#2ec4b6'],
  ['income', '↩️', 'Zwroty i sprzedaż', '#4f8cff'],
];

// ---------- Stan ----------
const now = new Date();
const S = {
  user: null,
  cats: [],
  rules: {},
  tx: [],
  prevTx: [],
  month: { y: now.getFullYear(), m: now.getMonth() },
  view: 'home',
  filter: { type: 'all', cat: null, q: '' },
  unsub: [],
  unsubTx: null,
  ownName: '',
  imp: null,
  assets: [],
  recurring: [],
  prices: {},
  plan: { targets: {}, cancel: [] },
  goals: [],
  ignoredSubs: [],
  payRate: 3150,
  all: null,
  sumPeriod: 'last12',
};

// Dane z Apple Pay / skrótu iOS: ?amount=12,99&merchant=Żabka
const params = new URLSearchParams(location.search);
let pendingPrefill = null;
if (params.has('amount') || params.has('add')) {
  pendingPrefill = {
    amount: params.get('amount') || '',
    merchant: (params.get('merchant') || '').trim(),
    type: params.get('type') === 'income' ? 'income' : 'expense',
  };
  history.replaceState(null, '', location.pathname);
}

// ---------- Pomocnicze ----------
const $ = (s) => document.querySelector(s);
// 2452,22 -> "2 452,22" (z grupowaniem także dla 4 cyfr)
const moneyNum = (g) => {
  const v = Math.abs(Math.round(g || 0));
  const int = String(Math.floor(v / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009');
  return `${(g || 0) < 0 ? '−' : ''}${int},${String(v % 100).padStart(2, '0')}`;
};
const money = (g) => `${moneyNum(g)} zł`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoDate(new Date());
const monthRange = (y, m) => [`${y}-${pad(m + 1)}-01`, `${y}-${pad(m + 1)}-31`];
const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
const catById = (id) => S.cats.find((c) => c.id === id) || { name: 'Bez kategorii', emoji: '❔', color: '#8b95a5' };
const userCol = (...p) => collection(db, 'users', S.user.uid, ...p);
const userDoc = (...p) => doc(db, 'users', S.user.uid, ...p);

function parseAmount(str) {
  let s = String(str || '').replace(/\s| /g, '').replace(/[^\d,.\-]/g, '');
  // "1.234,56" -> "1234.56"; "12,5" -> "12.5"
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else s = s.replace(',', '.');
  const v = Math.round(Math.abs(parseFloat(s)) * 100);
  return Number.isFinite(v) ? v : 0;
}

let toastTimer;
function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- Logowanie ----------
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

$('#btn-login').addEventListener('click', async () => {
  $('#login-error').classList.add('hidden');
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) {
      await signInWithRedirect(auth, provider);
    } else if (e.code !== 'auth/popup-closed-by-user') {
      showLoginError('Nie udało się zalogować: ' + (e.message || e.code));
    }
  }
});
getRedirectResult(auth).catch((e) => showLoginError('Błąd logowania: ' + (e.message || e.code)));

function showLoginError(msg) {
  const el = $('#login-error');
  el.textContent = msg;
  el.classList.remove('hidden');
}

function handleDbError(e) {
  console.error(e);
  if (e.code === 'permission-denied') {
    showLoginError('To konto nie ma dostępu do tej aplikacji.');
    signOut(auth);
  } else {
    toast('Błąd: ' + (e.message || e.code));
  }
}

onAuthStateChanged(auth, async (user) => {
  S.unsub.forEach((u) => u());
  S.unsub = [];
  if (S.unsubTx) S.unsubTx();
  S.unsubTx = null;
  S.user = user;
  $('#splash').classList.add('hidden');
  if (!user) {
    $('.login-art').innerHTML = guilloche();
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
    return;
  }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  render();
  try {
    await ensureSeed();
  } catch (e) {
    return handleDbError(e);
  }
  let catsReady = false, rulesReady = false;
  const tryPrefill = () => {
    // otwórz formularz z Apple Pay dopiero, gdy znamy kategorie i zapamiętane sklepy
    if (pendingPrefill && catsReady && rulesReady && S.cats.length) {
      const p = pendingPrefill;
      pendingPrefill = null;
      openTxSheet({ prefill: p });
    }
  };
  S.unsub.push(onSnapshot(userCol('categories'), (snap) => {
    S.cats = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    catsReady = true;
    render();
    tryPrefill();
  }, handleDbError));
  S.unsub.push(onSnapshot(userCol('goals'), (snap) => {
    S.goals = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (S.view === 'plan') render();
  }, handleDbError));
  loadAll();
  S.unsub.push(onSnapshot(userCol('recurring'), (snap) => {
    S.recurring = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (S.view === 'home' || S.view === 'summary' || S.view === 'plan') render();
  }, handleDbError));
  S.unsub.push(onSnapshot(userCol('assets'), (snap) => {
    S.assets = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    loadPrices();
    if (S.view === 'home' || S.view === 'plan') render();
  }, handleDbError));
  S.unsub.push(onSnapshot(userCol('glowup_work'), (snap) => {
    S.work = snap.docs.map((d) => d.data()).sort((x, y) => ((x.savedAt || '') < (y.savedAt || '') ? -1 : 1));
    if (S.view === 'home' || S.view === 'summary') render();
  }, () => {}));
  S.unsub.push(onSnapshot(userCol('rules'), (snap) => {
    S.rules = {};
    snap.docs.forEach((d) => { S.rules[d.id] = d.data(); });
    rulesReady = true;
    tryPrefill();
  }, handleDbError));
  subscribeMonth();
});

async function ensureSeed() {
  const metaRef = userDoc('meta', 'settings');
  const meta = await getDoc(metaRef);
  S.ownName = (meta.exists() && meta.data().ownName) || S.user.displayName || '';
  if (meta.exists() && meta.data().plan) S.plan = { targets: {}, cancel: [], ...meta.data().plan };
  if (meta.exists() && meta.data().ignoredSubs) S.ignoredSubs = meta.data().ignoredSubs;
  if (meta.exists() && meta.data().payRate) S.payRate = meta.data().payRate;
  if (meta.exists() && meta.data().seeded) {
    if ((meta.data().palette || 1) < 2) {
      // jednorazowo: kolory kategorii dopasowane do nowego motywu
      const cs = await getDocs(userCol('categories'));
      const b = writeBatch(db);
      for (const type of ['expense', 'income']) {
        cs.docs.filter((d) => d.data().type === type).sort((a, z) => (a.data().order ?? 0) - (z.data().order ?? 0))
          .forEach((d, i) => b.update(d.ref, { color: PALETTE[(type === 'income' ? i + 1 : i) % PALETTE.length] }));
      }
      b.set(metaRef, { palette: 2 }, { merge: true });
      await b.commit();
    }
    return;
  }
  const existing = await getDocs(userCol('categories'));
  const batch = writeBatch(db);
  if (existing.empty) {
    DEFAULT_CATS.forEach(([type, emoji, name], i) => {
      batch.set(doc(userCol('categories')), { type, emoji, name, color: PALETTE[i % PALETTE.length], order: i, hidden: false });
    });
  }
  batch.set(metaRef, { seeded: true, palette: 2, createdAt: serverTimestamp() }, { merge: true });
  await batch.commit();
}

// ---------- Subskrypcja miesiąca ----------
function subscribeMonth() {
  if (!S.user) return;
  if (S.unsubTx) S.unsubTx();
  const { y, m } = S.month;
  const [from, to] = monthRange(y, m);
  const q = query(userCol('transactions'), where('date', '>=', from), where('date', '<=', to), orderBy('date', 'desc'));
  S.unsubTx = onSnapshot(q, (snap) => {
    S.tx = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.createdAt?.seconds || Infinity) - (a.createdAt?.seconds || Infinity);
    });
    if (S.trend) { const cur = S.trend.find((x) => x.y === y && x.m === m); if (cur) { const tt = totals(S.tx); cur.exp = tt.exp; cur.inc = tt.inc; } }
    render();
  }, handleDbError);

  // Poprzedni miesiąc do porównania
  const pd = new Date(y, m - 1, 1);
  const [pf, pt] = monthRange(pd.getFullYear(), pd.getMonth());
  getDocs(query(userCol('transactions'), where('date', '>=', pf), where('date', '<=', pt)))
    .then((snap) => { S.prevTx = snap.docs.map((d) => d.data()); render(); })
    .catch(() => { S.prevTx = []; });

  // Trend: 12 miesięcy kończących się na oglądanym
  const sd = new Date(y, m - 11, 1);
  const [tf] = monthRange(sd.getFullYear(), sd.getMonth());
  getDocs(query(userCol('transactions'), where('date', '>=', tf), where('date', '<=', to)))
    .then((snap) => {
      const months = [];
      for (let i = 0; i < 12; i++) { const d = new Date(y, m - 11 + i, 1); months.push({ y: d.getFullYear(), m: d.getMonth(), exp: 0, inc: 0 }); }
      snap.docs.forEach((d) => {
        const t = d.data();
        const mo = months.find((x) => t.date.startsWith(`${x.y}-${pad(x.m + 1)}`));
        if (!mo) return;
        if (t.type === 'expense') mo.exp += t.amount; else if (t.type === 'income') mo.inc += t.amount;
      });
      S.trend = months;
      if (S.view === 'home') render();
    }).catch(() => {});
}

function changeMonth(delta) {
  const d = new Date(S.month.y, S.month.m + delta, 1);
  S.month = { y: d.getFullYear(), m: d.getMonth() };
  S.tx = [];
  S.prevTx = [];
  render();
  subscribeMonth();
}
$('#prev-month').addEventListener('click', () => changeMonth(-1));
$('#next-month').addEventListener('click', () => changeMonth(1));
$('#month-label').addEventListener('click', () => {
  const n = new Date();
  if (S.month.y !== n.getFullYear() || S.month.m !== n.getMonth()) {
    S.month = { y: n.getFullYear(), m: n.getMonth() };
    subscribeMonth();
    render();
  }
});

// ---------- Nawigacja ----------
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
  S.view = b.dataset.view;
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
  render();
  window.scrollTo({ top: 0 });
}));
$('#fab').addEventListener('click', () => openTxSheet({}));

// ---------- Obliczenia ----------
function totals(list) {
  let exp = 0, inc = 0;
  for (const t of list) { if (t.type === 'income') inc += t.amount; else if (t.type === 'expense') exp += t.amount; }
  return { exp, inc, bal: inc - exp };
}
function byCategory(list, type = 'expense') {
  const map = new Map();
  for (const t of list) if (t.type === type) map.set(t.categoryId, (map.get(t.categoryId) || 0) + t.amount);
  return [...map.entries()].map(([id, sum]) => ({ cat: catById(id), id, sum })).sort((a, b) => b.sum - a.sum);
}

// ---------- Renderowanie ----------
const MONTH_LOC = ['styczniu', 'lutym', 'marcu', 'kwietniu', 'maju', 'czerwcu', 'lipcu', 'sierpniu', 'wrześniu', 'październiku', 'listopadzie', 'grudniu'];
const MONTH_SHORT = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];
const MONTH_GEN = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'];
const MONTH_NOM = ['Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec', 'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'];

// Gilosz – rozeta jak zabezpieczenie na banknocie (rysowana raz)
let guillocheSVG = '';
function guilloche() {
  if (guillocheSVG) return guillocheSVG;
  const curve = (R, r, d, turns, steps) => {
    let p = '';
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * Math.PI * 2 * turns;
      const x = (R - r) * Math.cos(t) + d * Math.cos(((R - r) / r) * t);
      const y = (R - r) * Math.sin(t) - d * Math.sin(((R - r) / r) * t);
      p += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    return p;
  };
  const paths = [
    [curve(150, 37.5, 88, 3, 1400), 0.16],
    [curve(150, 46.875, 70, 16, 2600), 0.09],
    [curve(110, 27.5, 60, 3, 1000), 0.12],
  ].map(([d, o]) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width=".7" opacity="${o}"/>`).join('');
  guillocheSVG = `<svg class="guilloche" viewBox="-250 -250 500 500" aria-hidden="true">${paths}</svg>`;
  return guillocheSVG;
}

const splitMoney = (g) => {
  const [int, dec] = moneyNum(g).split(',');
  return `${int}<span class="dec">,${dec}</span>`;
};

function render() {
  if (!S.user) return;
  $('#month-label').textContent = `${MONTH_NOM[S.month.m]} ${S.month.y}`;
  document.body.dataset.view = S.view;
  const v = $('#view');
  if (S.view === 'home') v.innerHTML = renderHome();
  else if (S.view === 'history') renderHistory(v);
  else if (S.view === 'categories') v.innerHTML = renderCategories();
  else if (S.view === 'settings') v.innerHTML = renderSettings();
  else if (S.view === 'import') v.innerHTML = renderImport();
  else if (S.view === 'summary') v.innerHTML = renderSummary();
  else if (S.view === 'plan') v.innerHTML = renderPlan();
  bindViewEvents(v);
}

function txRow(t) {
  if (t.type === 'transfer') {
    const cash = t.kind === 'cash';
    return `<button class="tx is-transfer" data-tx="${t.id}">
      <span class="tx-ic">${cash ? '💵' : '⇄'}</span>
      <span class="tx-body"><span class="tx-title">${cash ? esc(t.merchant || 'Gotówka') : 'Przelew własny'}</span>
        <span class="tx-sub">${esc(cash ? (t.account || '') : t.merchant || '')}</span></span>
      <span class="tx-amt">${t.amountSign === '+' ? '+' : '−'}${moneyNum(t.amount)}</span>
    </button>`;
  }
  const c = catById(t.categoryId);
  const title = t.merchant || t.note || c.name;
  const note = t.source === 'import' ? cleanNote(t.note) : t.note;
  const sub = t.merchant && note && note !== t.merchant ? `${c.name} — ${prettyName(note)}` : c.name;
  const tag = t.source === 'applepay' ? 'Apple Pay' : t.source === 'bot' ? 'Bot' : (t.account || '');
  const NEC = { 5: ['🟢', 'konieczny'], 4: ['🟢', 'potrzebny'], 3: ['🟡', 'w porządku'], 2: ['🟠', 'zachcianka'], 1: ['🔴', 'zbędny'] };
  const nec = t.type === 'expense' && NEC[t.necessity] ? `<span class="tx-nec" title="${esc(NEC[t.necessity][1] + (t.necessityNote ? ' – ' + t.necessityNote : ''))}">${NEC[t.necessity][0]}</span>` : '';
  return `<button class="tx" data-tx="${t.id}">
    <span class="tx-ic" style="--c:${c.color}">${c.emoji}</span>
    <span class="tx-body"><span class="tx-title">${nec}${esc(prettyName(title))}</span><span class="tx-sub">${esc(t.necessityNote && t.necessity <= 2 ? `${NEC[t.necessity][1]} · ${t.necessityNote}` : sub)}</span></span>
    <span class="tx-amt ${t.type === 'income' ? 'is-in' : ''}">${t.type === 'income' ? '+' : '−'}${moneyNum(t.amount)}${tag ? `<span class="tx-tag">${esc(tag)}</span>` : ''}</span>
  </button>`;
}

// "ZABKA Z9925 K.2" -> "Zabka Z9925 K.2"; nazwy pisane wielkimi literami robią się czytelne
function prettyName(s) {
  if (!s || s !== s.toUpperCase() || s.length < 4) return s;
  return s.toLowerCase().replace(/(^|[\s\-(])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
}

function trendHTML() {
  const data = S.trend || [];
  if (!data.length) return '<p class="quiet">Ładuję…</p>';
  const max = Math.max(...data.map((d) => d.exp), 1);
  const short = (g) => g >= 100000 ? (g / 100000).toFixed(1).replace('.', ',') + ' tys.' : String(Math.round(g / 100));
  const avg = data.filter((d) => d.exp).reduce((s, d, _, a) => s + d.exp / a.length, 0);
  return `<div class="trend" style="--avg:${(avg / max) * 100}%">
    ${data.map((d) => {
      const cur = d.y === S.month.y && d.m === S.month.m;
      return `<button class="trend-col ${cur ? 'is-cur' : ''}" data-month="${d.y}-${d.m}" title="${MONTH_NOM[d.m]} ${d.y}: ${money(d.exp)}">
        <span class="trend-val">${d.exp && (cur || d.exp === max) ? short(d.exp) : ''}</span>
        <span class="trend-bar" style="height:${Math.max(2, (d.exp / max) * 100)}%"></span>
        <span class="trend-lbl">${MONTH_SHORT[d.m]}</span>
      </button>`;
    }).join('')}
    <span class="trend-avg" title="Średnia: ${money(avg)}"></span>
  </div>
  <p class="quiet">Średnio ${money(Math.round(avg))} miesięcznie. Kliknij słupek, żeby przejść do miesiąca.</p>`;
}

function renderHome() {
  const { exp, inc, bal } = totals(S.tx);
  const n = new Date();
  const isCurrent = S.month.y === n.getFullYear() && S.month.m === n.getMonth();
  // bieżący miesiąc porównujemy z tym samym okresem poprzedniego
  const prev = totals(isCurrent ? S.prevTx.filter((t) => +t.date.slice(8, 10) <= n.getDate()) : S.prevTx);
  const days = isCurrent ? n.getDate() : daysInMonth(S.month.y, S.month.m);
  const pm = (S.month.m + 11) % 12;
  let delta = '';
  if (prev.exp > 0 && exp > 0) {
    const pct = Math.round(((exp - prev.exp) / prev.exp) * 100);
    delta = pct === 0 ? `Tyle samo co w ${MONTH_LOC[pm]}${isCurrent ? ' do tego dnia' : ''}`
      : `O ${Math.abs(pct)}% ${pct > 0 ? 'więcej' : 'mniej'} niż w ${MONTH_LOC[pm]}${isCurrent ? ` do ${n.getDate()}. dnia` : ''}`;
  }
  const cats = byCategory(S.tx);
  const strip = cats.map(({ cat, sum, id }) => `<span class="strip-seg" data-fcatgo="${id}" style="flex:${sum};--c:${cat.color}" title="${esc(cat.name)}: ${money(sum)}"></span>`).join('');
  const catRows = cats.map(({ cat, sum, id }) => `
    <button class="cat-row" data-fcatgo="${id}">
      <span class="dot" style="--c:${cat.color}"></span>
      <span class="cat-row-name">${cat.emoji} ${esc(cat.name)}</span>
      <span class="cat-row-pct">${Math.max(1, Math.round((sum / (exp || 1)) * 100))}%</span>
      <span class="cat-row-amt">${moneyNum(sum)}</span>
    </button>`).join('');
  const recent = S.tx.filter((t) => t.type !== 'transfer').slice(0, 8);

  return `<div class="home"><div class="home-col">
    ${reminderHTML()}
    <section class="hero">
      ${guilloche()}
      <p class="hero-label">Wydane w ${MONTH_LOC[S.month.m]}</p>
      <p class="hero-amount">${splitMoney(exp)}<span class="cur">zł</span></p>
      ${delta ? `<p class="hero-delta ${exp > prev.exp ? 'is-up' : 'is-down'}">${delta}</p>` : ''}
      <dl class="hero-stats">
        <div><dt>Wpływy</dt><dd class="is-in">${moneyNum(inc)}</dd></div>
        <div><dt>Bilans miesiąca</dt><dd class="${bal >= 0 ? 'is-in' : 'is-warn'}">${bal < 0 ? '−' : '+'}${moneyNum(Math.abs(bal))}</dd></div>
        <div><dt>Średnio dziennie</dt><dd>${moneyNum(Math.round(exp / days))}</dd></div>
      </dl>
    </section>
    ${limitsHTML()}
    <section class="panel panel-cats">
      <h2>Na co poszło</h2>
      ${cats.length ? `<div class="strip">${strip}</div><div class="cat-rows">${catRows}</div>`
        : '<p class="quiet">W tym miesiącu nie ma jeszcze wydatków. Dodaj pierwszy przyciskiem „Dodaj”.</p>'}
    </section>
    <section class="panel panel-recent">
      <div class="panel-head"><h2>Ostatnie operacje</h2>${S.tx.length > 8 ? '<button class="text-btn" data-goto="history">Cała historia</button>' : ''}</div>
      ${recent.length ? `<div class="tx-list">${recent.map(txRow).join('')}</div>`
        : '<p class="quiet">Brak operacji w tym miesiącu.</p>'}
    </section>
    </div><div class="home-col">
    ${workHTML()}
    ${assetsHTML()}
    ${upcomingHTML()}
    ${detectedSubsHTML()}
    <section class="panel panel-trend">
      <h2>Ostatnie 12 miesięcy</h2>
      ${trendHTML()}
    </section>
  </div></div>`;
}

function renderHistory(v) {
  const ids = [...new Set(S.tx.filter((t) => t.type !== 'transfer').map((t) => t.categoryId))];
  const usedCats = ids.map(catById);
  v.innerHTML = `<div class="page">
    <h1 class="page-title">Historia</h1>
    <input class="search" id="h-search" type="search" placeholder="Szukaj sklepu, notatki, kategorii" value="${esc(S.filter.q)}">
    <div class="chips">
      ${[['all', 'Wszystko'], ['expense', 'Wydatki'], ['income', 'Wpływy'], ['transfer', 'Przelewy własne']].map(([k, l]) =>
        `<button class="chip ${S.filter.type === k ? 'is-on' : ''}" data-ftype="${k}">${l}</button>`).join('')}
    </div>
    ${ids.length > 1 ? `<div class="chips">
      <button class="chip ${!S.filter.cat ? 'is-on' : ''}" data-fcat="">Każda kategoria</button>
      ${ids.map((id, i) => `<button class="chip ${S.filter.cat === id ? 'is-on' : ''}" data-fcat="${id}">${usedCats[i].emoji} ${esc(usedCats[i].name)}</button>`).join('')}
    </div>` : ''}
    <div id="h-list"></div></div>`;
  renderHistoryList();
}

function renderHistoryList() {
  const box = $('#h-list');
  if (!box) return;
  const q = merchantKey(S.filter.q);
  const list = S.tx.filter((t) =>
    (S.filter.type === 'all' || t.type === S.filter.type) &&
    (!S.filter.cat || t.categoryId === S.filter.cat) &&
    (!q || merchantKey(`${t.note || ''} ${t.merchant || ''} ${catById(t.categoryId).name}`).includes(q)));
  if (!list.length) {
    box.innerHTML = '<p class="quiet">Nic nie pasuje do filtrów. Zmień miesiąc albo wyczyść wyszukiwanie.</p>';
    return;
  }
  const { exp, inc } = totals(list);
  let html = `<p class="sum-line"><span>${list.length} operacji</span><span>wydatki <b>${moneyNum(exp)}</b></span>${inc ? `<span>wpływy <b class="is-in">${moneyNum(inc)}</b></span>` : ''}</p><div class="tx-list">`;
  let lastDate = null;
  for (const t of list) {
    if (t.date !== lastDate) {
      lastDate = t.date;
      const dayExp = list.filter((x) => x.date === t.date && x.type === 'expense').reduce((s, x) => s + x.amount, 0);
      const d = new Date(t.date + 'T12:00:00');
      const dl = t.date === todayISO() ? 'Dziś' : d.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
      html += `<div class="day-head"><span>${dl}</span><span>${dayExp ? '−' + moneyNum(dayExp) : ''}</span></div>`;
    }
    html += txRow(t);
  }
  box.innerHTML = html + '</div>';
  box.querySelectorAll('[data-tx]').forEach((b) => b.addEventListener('click', () => openTxSheet({ tx: S.tx.find((t) => t.id === b.dataset.tx) })));
}

function renderCategories() {
  const sums = new Map();
  S.tx.forEach((t) => sums.set(t.categoryId, (sums.get(t.categoryId) || 0) + t.amount));
  const block = (type, title) => {
    const list = S.cats.filter((c) => c.type === type && !c.hidden);
    return `<section class="panel">
      <div class="panel-head"><h2>${title}</h2><button class="text-btn" data-newcat="${type}">Dodaj kategorię</button></div>
      <div class="cat-list">${list.map((c) => `
        <button class="cat-item" data-cat="${c.id}">
          <span class="tx-ic" style="--c:${c.color}">${c.emoji}</span>
          <span class="cat-item-name">${esc(c.name)}</span>
          <span class="cat-item-sum">${sums.get(c.id) ? moneyNum(sums.get(c.id)) : ''}</span>
        </button>`).join('')}</div></section>`;
  };
  const hidden = S.cats.filter((c) => c.hidden);
  return `<div class="page"><h1 class="page-title">Kategorie</h1>
    <p class="quiet">Kwoty dotyczą miesiąca: ${MONTH_NOM[S.month.m].toLowerCase()} ${S.month.y}. Kliknij kategorię, żeby zmienić nazwę, ikonę lub kolor.</p>
    <div class="two-col">${block('expense', 'Wydatki')}${block('income', 'Wpływy')}</div>
    ${hidden.length ? `<section class="panel"><h2>Ukryte</h2><div class="cat-list">${hidden.map((c) => `
      <button class="cat-item is-hidden" data-cat="${c.id}">
        <span class="tx-ic" style="--c:${c.color}">${c.emoji}</span><span class="cat-item-name">${esc(c.name)}</span><span class="cat-item-sum">Przywróć</span>
      </button>`).join('')}</div></section>` : ''}</div>`;
}

function renderSettings() {
  const base = location.origin + location.pathname;
  return `<div class="page"><h1 class="page-title">Więcej</h1>
    <div class="two-col">
    <button class="panel link-panel mobile-only" data-gosum><span><b>Podsumowanie</b><span class="quiet">Na co idą pieniądze w skali roku</span></span><svg viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button>
    <button class="panel link-panel mobile-only" data-gocats><span><b>Kategorie</b><span class="quiet">Nazwy, ikony i kolory kategorii</span></span><svg viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button>
    <section class="panel">
      <h2>Import z banku</h2>
      <p class="quiet">Wgraj historię operacji z PKO lub Revoluta (kilka plików naraz). Operacje, które już masz, zostaną pominięte.</p>
      <label class="field"><span>Imię i nazwisko (po nim rozpoznaję przelewy między Twoimi kontami)</span>
        <input type="text" id="own-name" value="${esc(S.ownName)}" placeholder="Imię Nazwisko"></label>
      <button class="btn btn-primary btn-block" id="btn-import">Wybierz pliki CSV</button>
      <input type="file" id="import-file" accept=".csv,text/csv" multiple hidden>
    </section>
    <section class="panel">
      <h2>Apple Pay</h2>
      <p class="quiet">W Skrótach iOS utwórz automatyzację <b>Transakcja</b> (Wallet) z akcjami <b>Zakoduj URL</b> (Sprzedawca) i <b>Otwórz URL</b>:</p>
      <div class="code">${esc(base)}?amount=<b>[Kwota]</b>&amp;merchant=<b>[Zakodowany tekst]</b></div>
      <p class="quiet">Po płatności aplikacja otworzy się z kwotą i sklepem. Kategoria sklepu zapamiętuje się po pierwszym zapisie.</p>
    </section>
    <section class="panel">
      <h2>Konto</h2>
      <div class="set-row"><div><div>${esc(S.user.displayName || 'Użytkownik')}</div><div class="quiet">${esc(S.user.email)}</div></div>
        <button class="btn" id="btn-logout">Wyloguj</button></div>
    </section>
    <section class="panel">
      <h2>Dane</h2>
      <div class="set-row"><div><div>Kopia zapasowa</div><div class="quiet">Wszystkie dane w pliku JSON</div></div>
        <button class="btn" id="btn-export">Pobierz</button></div>
      <div class="set-row"><div><div>Wersja</div><div class="quiet">${APP_VERSION}</div></div></div>
    </section>
    </div></div>`;
}

function bindViewEvents(v) {
  v.querySelectorAll('[data-tx]').forEach((b) => b.addEventListener('click', () => openTxSheet({ tx: S.tx.find((t) => t.id === b.dataset.tx) })));
  v.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => document.querySelector(`.tab[data-view="${b.dataset.goto}"]`)?.click()));
  v.querySelectorAll('[data-ftype]').forEach((b) => b.addEventListener('click', () => { S.filter.type = b.dataset.ftype; render(); }));
  v.querySelectorAll('[data-fcatgo]').forEach((b) => b.addEventListener('click', () => {
    S.filter = { type: 'all', cat: b.dataset.fcatgo, q: '' };
    document.querySelector('.tab[data-view="history"]').click();
  }));
  v.querySelectorAll('[data-month]').forEach((b) => b.addEventListener('click', () => {
    const [yy, mm] = b.dataset.month.split('-').map(Number);
    if (yy === S.month.y && mm === S.month.m) return;
    S.month = { y: yy, m: mm }; S.tx = []; S.prevTx = [];
    subscribeMonth(); render();
  }));
  v.querySelectorAll('[data-fcat]').forEach((b) => b.addEventListener('click', () => { S.filter.cat = b.dataset.fcat || null; render(); }));
  const s = v.querySelector('#h-search');
  if (s) s.addEventListener('input', () => { S.filter.q = s.value; renderHistoryList(); });
  v.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => openCatSheet(S.cats.find((c) => c.id === b.dataset.cat))));
  v.querySelectorAll('[data-newcat]').forEach((b) => b.addEventListener('click', () => openCatSheet(null, b.dataset.newcat)));
  v.querySelector('#btn-logout')?.addEventListener('click', () => signOut(auth));
  v.querySelector('#btn-export')?.addEventListener('click', exportData);
  v.querySelector('#btn-import')?.addEventListener('click', () => v.querySelector('#import-file').click());
  v.querySelector('#import-file')?.addEventListener('change', (e) => startImport([...e.target.files]));
  v.querySelector('#own-name')?.addEventListener('change', (e) => {
    S.ownName = e.target.value.trim();
    setDoc(userDoc('meta', 'settings'), { ownName: S.ownName }, { merge: true }).catch(handleDbError);
  });
  if (S.view === 'import') bindImport(v);
  if (S.view === 'plan') bindPlan(v);
  bindExtras(v);
  v.querySelectorAll('[data-gosum]').forEach((b) => b.addEventListener('click', () => document.querySelector('.tab[data-view="summary"]').click()));
  v.querySelectorAll('[data-asset]').forEach((b) => b.addEventListener('click', () => openAssetSheet(S.assets.find((a) => a.id === b.dataset.asset))));
  v.querySelectorAll('[data-rec]').forEach((b) => b.addEventListener('click', () => openRecSheet(S.recurring.find((r) => r.id === b.dataset.rec))));
  v.querySelectorAll('[data-newrec]').forEach((b) => b.addEventListener('click', () => openRecSheet(null)));
  v.querySelectorAll('[data-newasset]').forEach((b) => b.addEventListener('click', () => openAssetSheet(null)));
  v.querySelectorAll('[data-goimport]').forEach((b) => b.addEventListener('click', () => { document.querySelector('.tab[data-view="settings"]').click(); setTimeout(() => $('#import-file')?.click(), 50); }));
  v.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => { S.sumPeriod = b.dataset.period; render(); }));
  v.querySelectorAll('[data-gocats]').forEach((b) => b.addEventListener('click', () => document.querySelector('.tab[data-view="categories"]').click()));
}

// ---------- Arkusze ----------
function showSheet(el) {
  $('#sheet-backdrop').classList.remove('hidden');
  el.classList.remove('hidden');
}
function hideSheets() {
  $('#sheet-backdrop').classList.add('hidden');
  $('#tx-sheet').classList.add('hidden');
  $('#cat-sheet').classList.add('hidden');
  $('#asset-sheet').classList.add('hidden');
  $('#rec-sheet').classList.add('hidden');
  $('#goal-sheet').classList.add('hidden');
}
$('#sheet-backdrop').addEventListener('click', hideSheets);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideSheets(); });

// --- Transakcja ---
const TX = { editing: null, type: 'expense', cat: null, merchant: '' };

function renderTxCats() {
  const usage = new Map();
  S.tx.forEach((t) => usage.set(t.categoryId, (usage.get(t.categoryId) || 0) + 1));
  const list = S.cats.filter((c) => c.type === TX.type && (!c.hidden || c.id === TX.cat))
    .sort((a, b) => (usage.get(b.id) || 0) - (usage.get(a.id) || 0) || (a.order ?? 0) - (b.order ?? 0));
  $('#tx-cats').innerHTML = list.map((c) =>
    `<button class="cat-btn ${c.id === TX.cat ? 'active' : ''}" data-id="${c.id}"><span class="e">${c.emoji}</span>${esc(c.name)}</button>`).join('');
  $('#tx-cats').querySelectorAll('.cat-btn').forEach((b) => b.addEventListener('click', () => {
    TX.cat = b.dataset.id;
    renderTxCats();
  }));
}
function setTxType(type) {
  TX.type = type;
  document.querySelectorAll('#tx-type button').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
  if (TX.cat && catById(TX.cat).type !== type) TX.cat = null;
  renderTxCats();
}
document.querySelectorAll('#tx-type button').forEach((b) => b.addEventListener('click', () => setTxType(b.dataset.type)));

function openTxSheet({ tx = null, prefill = null }) {
  TX.editing = tx;
  TX.merchant = tx?.merchant || prefill?.merchant || '';
  TX.cat = tx?.categoryId || prefill?.cat || null;
  if (!tx && TX.merchant) TX.cat = S.rules[merchantKey(TX.merchant)]?.categoryId || null;
  $('#tx-amount').value = tx ? (tx.amount / 100).toFixed(2).replace('.', ',')
    : prefill?.amount ? (parseAmount(prefill.amount) / 100).toFixed(2).replace('.', ',') : '';
  $('#tx-date').value = tx?.date || todayISO();
  $('#tx-note').value = tx?.note || prefill?.note || '';
  const hint = $('#tx-merchant-hint');
  hint.textContent = TX.merchant ? `📍 ${TX.merchant}` + (prefill?.merchant ? ', z Apple Pay' : '') : '';
  hint.classList.toggle('hidden', !TX.merchant);
  $('#tx-delete').classList.toggle('hidden', !tx);
  setTxType(tx?.type === 'transfer' ? 'expense' : tx?.type || prefill?.type || 'expense');
  if (tx?.type === 'transfer') { hint.textContent = '⇄ To był przelew własny / gotówka. Wybierz kategorię, żeby liczyć go jako wydatek lub przychód.'; hint.classList.remove('hidden'); }
  sizeAmount();
  showSheet($('#tx-sheet'));
  if (!tx && !prefill?.amount) setTimeout(() => $('#tx-amount').focus(), 50);
}

$('#tx-cancel').addEventListener('click', hideSheets);
$('#tx-save').addEventListener('click', saveTx);
$('#tx-amount').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveTx(); });
const sizeAmount = () => { const el = $('#tx-amount'); el.style.width = `${Math.max(4, (el.value || el.placeholder).length + 0.5)}ch`; };
$('#tx-amount').addEventListener('input', sizeAmount);

async function saveTx() {
  const amount = parseAmount($('#tx-amount').value);
  if (!amount) { toast('Wpisz kwotę'); $('#tx-amount').focus(); return; }
  if (!TX.cat) { toast('Wybierz kategorię'); return; }
  const date = $('#tx-date').value || todayISO();
  const data = {
    type: TX.type,
    amount,
    categoryId: TX.cat,
    date,
    note: $('#tx-note').value.trim(),
    merchant: TX.merchant || '',
    updatedAt: serverTimestamp(),
  };
  if (TX.editing?.type === 'transfer') data.kind = null;
  hideSheets();
  try {
    if (TX.editing) {
      await updateDoc(userDoc('transactions', TX.editing.id), data);
      toast('Zaktualizowano ✓');
    } else {
      // zapis bez czekania na serwer (działa też offline)
      addDoc(userCol('transactions'), { ...data, source: TX.merchant ? 'applepay' : 'manual', createdAt: serverTimestamp() }).catch(handleDbError);
      toast(`Dodano ${TX.type === 'income' ? '+' : '−'}${money(amount)} ✓`);
    }
    if (TX.merchant) {
      const key = merchantKey(TX.merchant);
      if (key) setDoc(userDoc('rules', key), { merchant: TX.merchant, categoryId: TX.cat }).catch(() => {});
    }
    // przeskocz do miesiąca transakcji, jeśli jest inny niż oglądany
    const [ty, tm] = date.split('-').map(Number);
    if (ty !== S.month.y || tm - 1 !== S.month.m) { S.month = { y: ty, m: tm - 1 }; subscribeMonth(); render(); }
  } catch (e) { handleDbError(e); }
}

$('#tx-delete').addEventListener('click', async () => {
  if (!TX.editing) return;
  if (!confirm('Usunąć tę transakcję?')) return;
  hideSheets();
  try { await deleteDoc(userDoc('transactions', TX.editing.id)); toast('Usunięto'); } catch (e) { handleDbError(e); }
});

// --- Kategoria ---
const CAT = { editing: null, type: 'expense', color: COLORS[5] };

function renderColors() {
  $('#cat-colors').innerHTML = COLORS.map((c) => `<button class="color-dot ${c === CAT.color ? 'active' : ''}" style="background:${c}" data-c="${c}"></button>`).join('');
  $('#cat-colors').querySelectorAll('.color-dot').forEach((b) => b.addEventListener('click', () => { CAT.color = b.dataset.c; renderColors(); }));
}
function setCatType(type) {
  CAT.type = type;
  document.querySelectorAll('#cat-type button').forEach((b) => b.classList.toggle('active', b.dataset.type === type));
}
document.querySelectorAll('#cat-type button').forEach((b) => b.addEventListener('click', () => setCatType(b.dataset.type)));

function openCatSheet(cat, type = 'expense') {
  CAT.editing = cat;
  CAT.color = cat?.color || COLORS[Math.floor(Math.random() * COLORS.length)];
  $('#cat-sheet-title').textContent = cat ? 'Edytuj kategorię' : 'Nowa kategoria';
  $('#cat-emoji').value = cat?.emoji || '';
  $('#cat-name').value = cat?.name || '';
  setCatType(cat?.type || type);
  renderColors();
  const del = $('#cat-delete');
  del.classList.toggle('hidden', !cat);
  del.textContent = cat?.hidden ? 'Przywróć' : 'Ukryj';
  showSheet($('#cat-sheet'));
}
$('#cat-cancel').addEventListener('click', hideSheets);
$('#cat-save').addEventListener('click', async () => {
  const name = $('#cat-name').value.trim();
  if (!name) { toast('Podaj nazwę'); return; }
  const data = { name, emoji: $('#cat-emoji').value.trim() || '🏷️', color: CAT.color, type: CAT.type };
  hideSheets();
  try {
    if (CAT.editing) await updateDoc(userDoc('categories', CAT.editing.id), data);
    else await addDoc(userCol('categories'), { ...data, order: S.cats.length, hidden: false });
    toast('Zapisano kategorię ✓');
  } catch (e) { handleDbError(e); }
});
$('#cat-delete').addEventListener('click', async () => {
  if (!CAT.editing) return;
  const hidden = !CAT.editing.hidden;
  hideSheets();
  try {
    await updateDoc(userDoc('categories', CAT.editing.id), { hidden });
    toast(hidden ? 'Kategoria ukryta (dane zostają)' : 'Kategoria przywrócona');
  } catch (e) { handleDbError(e); }
});

// ---------- Majątek ----------
const assetSort = (a, b) => (a.kind === b.kind ? (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name) : a.kind === 'account' ? -1 : 1);
const fmtDay = (iso) => iso ? new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' }) : '';

const pctFmt = (x) => (Math.round(x * 1000) / 10).toFixed(1).replace('.', ',');
function invDiffHTML(diff, base) {
  if (diff == null) return '';
  const cls = diff > 0 ? 'is-in' : diff < 0 ? 'is-warn' : 'quiet';
  return `<span class="${cls}">${diff < 0 ? '−' : '+'}${moneyNum(Math.abs(diff))} zł${base ? ` (${diff < 0 ? '−' : '+'}${pctFmt(Math.abs(diff) / base)}%)` : ''}</span>`;
}
function assetsHTML() {
  const accounts = S.assets.filter((a) => a.kind === 'account').sort(assetSort);
  const inv = S.assets.filter((a) => a.kind !== 'account').sort(assetSort);
  const cash = accounts.reduce((s, a) => s + (a.value || 0), 0);
  const invSum = inv.reduce((s, a) => s + (assetValue(a) || 0), 0);
  const withBase = inv.filter((a) => a.baseValue != null && assetValue(a) != null);
  const invDiff = withBase.reduce((s, a) => s + assetValue(a) - a.baseValue, 0);
  const invBase = withBase.reduce((s, a) => s + a.baseValue, 0);
  const accRow = (a) => `<button class="asset-row" data-asset="${a.id}">
      <span class="asset-ic">${a.emoji || '🏦'}</span>
      <span class="tx-body"><span class="tx-title">${esc(a.name)}</span><span class="tx-sub">${a.value == null ? 'Kliknij, żeby wpisać saldo' : a.auto ? `z wyciągu, ${fmtDay(a.asOf)}` : `wpisane ${fmtDay(a.asOf)}`}</span></span>
      <span class="asset-val">${a.value == null ? '—' : moneyNum(a.value)}</span></button>`;
  const invRow = (a) => {
    const val = assetValue(a);
    const diff = a.baseValue != null && val != null ? val - a.baseValue : null;
    return `<button class="asset-row" data-asset="${a.id}">
      <span class="asset-ic">${a.emoji || '📈'}</span>
      <span class="tx-body"><span class="tx-title">${esc(a.name)}</span><span class="tx-sub">${val == null ? 'Kliknij, żeby wpisać wartość' : diff != null ? `${invDiffHTML(diff, a.baseValue)} od ${fmtDay(a.baseDate)}${a.asOf && a.asOf !== a.baseDate ? `, zapis ${fmtDay(a.asOf)}` : ''}` : `wpisane ${fmtDay(a.asOf)}`}</span></span>
      <span class="asset-val">${val == null ? '—' : moneyNum(val)}</span></button>`;
  };
  return `<section class="panel panel-assets">
    <div class="panel-head"><h2>Na kontach</h2><button class="text-btn" data-newasset>Dodaj</button></div>
    <p class="assets-total">${splitMoney(cash)}<span class="cur">zł</span></p>
    ${(() => { const b = bufferInfo(); if (!b) return ''; const cls = b.days < 30 ? 'is-warn' : b.days < 90 ? 'is-ochre' : 'is-in'; return `<p class="buffer"><span class="buffer-dot ${cls}"></span>Wystarczy na <b class="${cls}">${b.days} dni</b> kosztów (${moneyNum(b.monthly)} zł miesięcznie). Bezpiecznie to 90+ dni.</p>`; })()}
    ${accounts.map(accRow).join('') || '<p class="quiet">Zaimportuj wyciąg albo dodaj konto ręcznie.</p>'}
    ${inv.length ? `<div class="asset-group"><p class="asset-group-head"><span>Inwestycje ${withBase.length ? invDiffHTML(invDiff, invBase) : ''}</span><span>${moneyNum(invSum)}</span></p>${inv.map(invRow).join('')}</div>` : ''}
    <div class="networth"><span>Majątek razem (konta + inwestycje)</span><b>${moneyNum(cash + invSum)} zł</b></div>
  </section>`;
}

// Przypomnienie o wyciągu: od 1. dnia miesiąca, dopóki saldo PKO jest sprzed końca poprzedniego miesiąca
function reminderHTML() {
  const pko = S.assets.filter((a) => a.kind === 'account' && a.auto && a.bank === 'PKO BP');
  const n = new Date();
  const prevEnd = isoDate(new Date(n.getFullYear(), n.getMonth(), 0));
  const stale = pko.length ? pko.filter((a) => (a.asOf || '') < prevEnd) : [];
  const neverImported = !S.assets.some((a) => a.auto);
  if (!stale.length && !neverImported) return '';
  const pm = new Date(n.getFullYear(), n.getMonth() - 1, 1);
  return `<section class="reminder">
    <div><p class="reminder-title">${neverImported ? 'Wgraj pierwszy wyciąg' : `Czas na wyciąg za ${MONTH_NOM[pm.getMonth()].toLowerCase()}`}</p>
    <p class="reminder-text">W PKO: Historia, zakres dat od ostatniego importu, Pobierz jako CSV. Dorzuć też wyciąg z Revoluta. Pliki wgrywasz razem, duplikaty zostaną pominięte.</p></div>
    <button class="btn btn-primary" data-goimport>Wgraj wyciągi</button>
  </section>`;
}

const ASSET = { editing: null, kind: 'investment' };
function setAssetKind(k) {
  ASSET.kind = k;
  document.querySelectorAll('#asset-kind button').forEach((b) => b.classList.toggle('active', b.dataset.kind === k));
}
document.querySelectorAll('#asset-kind button').forEach((b) => b.addEventListener('click', () => setAssetKind(b.dataset.kind)));
function openAssetSheet(a) {
  ASSET.editing = a || null;
  $('#asset-title').textContent = a ? 'Edytuj pozycję' : 'Nowa pozycja majątku';
  $('#asset-emoji').value = a?.emoji || '';
  $('#asset-name').value = a?.name || '';
  $('#asset-value').value = a?.coin ? String(a.units).replace('.', ',') : a?.value != null ? (a.value / 100).toFixed(2).replace('.', ',') : '';
  $('#asset-value-label').textContent = a?.coin ? `Ilość (${a.symbol || 'szt.'}), wartość liczy się z kursu` : 'Aktualna wartość (zł)';
  $('#asset-hint').textContent = a?.auto ? 'Saldo aktualizuje się samo przy imporcie wyciągu. Możesz je też poprawić ręcznie.' : 'Wpisz aktualną wartość w złotówkach, np. z aplikacji XTB albo z wyceny ekwipunku Steam.';
  $('#asset-delete').classList.toggle('hidden', !a);
  setAssetKind(a?.kind || 'investment');
  showSheet($('#asset-sheet'));
  setTimeout(() => $('#asset-value').focus(), 50);
}
$('#asset-cancel').addEventListener('click', hideSheets);
$('#asset-save').addEventListener('click', async () => {
  const name = $('#asset-name').value.trim();
  if (!name) { toast('Podaj nazwę'); return; }
  const raw = $('#asset-value').value.trim();
  const data = { name, emoji: $('#asset-emoji').value.trim() || '💰', kind: ASSET.kind, asOf: todayISO() };
  if (ASSET.editing?.coin) data.units = parseFloat(raw.replace(',', '.')) || 0;
  else data.value = raw ? parseAmount(raw) : null;
  hideSheets();
  try {
    const inv = ASSET.kind !== 'account' && data.value != null;
    const prev = ASSET.editing?.value;
    if (inv && (ASSET.editing?.baseValue == null)) { data.baseValue = data.value; data.baseDate = todayISO(); }
    let id = ASSET.editing?.id;
    if (ASSET.editing) await updateDoc(userDoc('assets', id), data);
    else id = (await addDoc(userCol('assets'), { ...data, order: S.assets.length, auto: false })).id;
    if (inv) {
      await setDoc(doc(db, 'users', S.user.uid, 'assets', id, 'history', todayISO()), { date: todayISO(), value: data.value });
      const base = data.baseValue ?? ASSET.editing?.baseValue;
      const s = (g) => `${g < 0 ? '−' : '+'}${moneyNum(Math.abs(g))} zł`;
      const parts = [];
      if (prev != null && prev !== data.value) parts.push(`${s(data.value - prev)} od ostatniego zapisu`);
      if (base != null && base !== data.value) parts.push(`łącznie ${s(data.value - base)} (${data.value - base < 0 ? '−' : '+'}${pctFmt(Math.abs(data.value - base) / base)}%)`);
      toast(parts.length ? `${name}: ${parts.join(', ')}` : 'Zapisano', 5000);
    } else toast('Zapisano');
  } catch (e) { handleDbError(e); }
});
$('#asset-delete').addEventListener('click', async () => {
  if (!ASSET.editing || !confirm(`Usunąć „${ASSET.editing.name}” z majątku?`)) return;
  hideSheets();
  try { await deleteDoc(userDoc('assets', ASSET.editing.id)); toast('Usunięto'); } catch (e) { handleDbError(e); }
});

// ---------- Plan: prognoza, podpowiedzi, perspektywa ----------
const ym = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const ymLabel = (s) => `${MONTH_NOM[+s.slice(5) - 1].toLowerCase()} ${s.slice(0, 4)}`;
const ymGen = (s) => `${MONTH_GEN[+s.slice(5) - 1]} ${s.slice(0, 4)}`;
const monthsLeft = (endsOn) => {
  if (!endsOn) return null;
  const n = new Date();
  const [ey, em] = endsOn.split('-').map(Number);
  return Math.max(0, (ey - n.getFullYear()) * 12 + (em - 1 - n.getMonth()));
};
const recMonthly = (r) => Math.round(r.amount / (r.every || 1));
const recActive = (r, m) => (r.every || 0) > 0 && (!r.startsOn || m >= r.startsOn) && (!r.endsOn || m <= r.endsOn);
const isIncome = (r) => r.type === 'income';
const ESSENTIAL_CATS = ['Zakupy spożywcze', 'Transport i paliwo', 'Zdrowie', 'Studia', 'Prawo jazdy', 'Dom i opłaty', 'Telefon i raty'];
const ESSENTIAL_REC = (r) => r.debt || /^rachunki|ortodont/i.test(r.name);
const cashNow = () => S.assets.filter((a) => a.kind === 'account').reduce((s, a) => s + (a.value || 0), 0);

function variableAverages() {
  const n = new Date();
  const months = [];
  for (let i = 6; i >= 1; i--) months.push(ym(new Date(n.getFullYear(), n.getMonth() - i, 1)));
  const set = new Set(months);
  const matches = S.recurring.map((r) => r.match).filter(Boolean);
  const isFixed = (t) => matches.some((m) => merchantKey(t.merchant || '').includes(m));
  const exp = (S.all || []).filter((t) => t.type === 'expense' && set.has(t.date.slice(0, 7)) && !isFixed(t) && t.amount <= 100000);
  const byCat = new Map();
  exp.forEach((t) => {
    const c = byCat.get(t.categoryId) || { sum: 0, merch: new Map() };
    c.sum += t.amount;
    const k = prettyName((t.merchant || t.note || '').replace(/^(https?:\/\/)?(www\.)?/i, '').replace(/\/.*$/, '').replace(/\s+[A-Z]?\d[\w.]*$/, '').replace(/\*.*$/, '').replace(/\s+(S\.?A\.?|Sp\..*|GmbH|Payments.*)$/i, '').trim());
    if (k) c.merch.set(k, (c.merch.get(k) || 0) + t.amount);
    byCat.set(t.categoryId, c);
  });
  const rows = [...byCat.entries()].map(([id, c]) => {
    const cat = catById(id);
    const avg = Math.round(c.sum / 6);
    const essential = ESSENTIAL_CATS.includes(cat.name);
    return { cat, id, avg, essential, top: [...c.merch.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k),
      suggested: essential ? avg : Math.round(avg / 2 / 1000) * 1000 };
  }).filter((r) => r.avg >= 500).sort((a, b) => b.avg - a.avg);
  const inc = (S.all || []).filter((t) => t.type === 'income' && set.has(t.date.slice(0, 7)));
  return { months, rows, total: rows.reduce((s, r) => s + r.avg, 0), income: Math.round(inc.reduce((s, t) => s + t.amount, 0) / 6) };
}

// Symulacja gotówki: scenariusz bazowy (jak dotąd) i z Twoimi cięciami
function simulate(horizon, v) {
  const n = new Date();
  const expRec = S.recurring.filter((r) => !isIncome(r) && (r.every || 0) > 0);
  const incRec = S.recurring.filter((r) => isIncome(r) && (r.every || 0) > 0);
  const oneOff = S.recurring.filter((r) => !r.every);
  const cancelled = new Set(S.plan.cancel || []);
  const targetOf = (row) => S.plan.targets?.[row.id] ?? row.avg;
  const dailyBase = v.total;
  const dailyPlan = v.rows.reduce((s, r) => s + Math.min(targetOf(r), r.avg), 0);
  let cashB = cashNow(), cashP = cashNow();
  const rows = [];
  for (let i = 1; i <= horizon; i++) {
    const m = ym(new Date(n.getFullYear(), n.getMonth() + i, 1));
    const fixedB = expRec.filter((r) => recActive(r, m)).reduce((s, r) => s + recMonthly(r), 0);
    const fixedP = expRec.filter((r) => recActive(r, m) && !cancelled.has(r.id)).reduce((s, r) => s + recMonthly(r), 0);
    const once = oneOff.filter((r) => r.startsOn === m).reduce((s, r) => s + r.amount, 0);
    const inc = incRec.length ? incRec.filter((r) => recActive(r, m)).reduce((s, r) => s + recMonthly(r), 0) : v.income;
    cashB += inc - fixedB - once - dailyBase;
    cashP += inc - fixedP - once - dailyPlan;
    rows.push({ m, inc, fixedB, fixedP, once, outB: fixedB + once + dailyBase, outP: fixedP + once + dailyPlan, resP: inc - fixedP - once - dailyPlan, cashB, cashP });
  }
  return { rows, dailyBase, dailyPlan };
}

function cashChart(rows) {
  const W = 640, H = 220, P = { l: 8, r: 8, t: 16, b: 26 };
  const vals = rows.flatMap((r) => [r.cashB, r.cashP]).concat([0, cashNow()]);
  const min = Math.min(...vals), max = Math.max(...vals);
  const x = (i) => P.l + (i / rows.length) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - (v - min) / (max - min || 1)) * (H - P.t - P.b);
  const line = (key) => [`M${x(0).toFixed(1)} ${y(cashNow()).toFixed(1)}`, ...rows.map((r, i) => `L${x(i + 1).toFixed(1)} ${y(r[key]).toFixed(1)}`)].join(' ');
  const ticks = rows.map((r, i) => (i % 3 === 2 ? `<text x="${x(i + 1)}" y="${H - 6}" text-anchor="middle">${MONTH_SHORT[+r.m.slice(5) - 1]}${r.m.endsWith('-01') ? ' ' + r.m.slice(2, 4) : ''}</text>` : '')).join('');
  const last = rows[rows.length - 1];
  return `<svg class="cash-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gotówka w czasie">
    <line x1="${P.l}" x2="${W - P.r}" y1="${y(0)}" y2="${y(0)}" class="zero"/>
    <path d="${line('cashB')}" class="ln-base"/>
    <path d="${line('cashP')}" class="ln-plan"/>
    <circle cx="${x(rows.length)}" cy="${y(last.cashP)}" r="4" class="dot-plan"/>
    ${ticks}
  </svg>`;
}

function renderPlan() {
  if (!S.all || Date.now() - (S.allLoadedAt || 0) > 60000) { if (!S.allLoading) { S.allLoading = true; loadAll().finally(() => { S.allLoading = false; }); } }
  if (!S.all) return '<div class="page"><h1 class="page-title">Plan</h1><p class="quiet">Liczę…</p></div>';
  const v = variableAverages();
  const sim = simulate(24, v);
  const rows = sim.rows;
  const at = (k) => rows[k - 1];
  const n = new Date();
  const nextYm = ym(new Date(n.getFullYear(), n.getMonth() + 1, 1));
  const r1 = rows[0];
  const monthlyBase = r1.inc - r1.fixedB - sim.dailyBase;
  const monthlyPlan = r1.inc - r1.fixedP - sim.dailyPlan;
  const gain = monthlyPlan - monthlyBase;
  const cancelled = new Set(S.plan.cancel || []);
  const sign = (g) => `${g < 0 ? '−' : '+'}${moneyNum(Math.abs(g))}`;
  const subs = S.recurring.filter((r) => !isIncome(r) && (r.every || 0) > 0 && !ESSENTIAL_REC(r)).sort((a, b) => recMonthly(b) - recMonthly(a));
  const minP = rows.slice(0, 12).reduce((a, r) => (r.cashP < a.cashP ? r : a), rows[0]);

  return `<div class="page page-wide">
    <h1 class="page-title">Plan</h1>
    <p class="quiet">Ile będziesz mieć na kontach, jeśli wpływy i wydatki pójdą jak w ostatnich 6 miesiącach, i co się zmieni, gdy coś ograniczysz. Inwestycje nie są tu liczone.</p>

    <section class="plan-hero">
      <div class="plan-big">
        <p class="hero-label">Co miesiąc zostanie Ci</p>
        <p class="hero-amount ${monthlyPlan < 0 ? 'is-warn' : ''}">${monthlyPlan < 0 ? '−' : ''}${splitMoney(Math.abs(monthlyPlan))}<span class="cur">zł</span></p>
        <p class="quiet">${gain > 0 ? `Jak dotąd byłoby ${sign(monthlyBase)} zł. Twoje zmiany dają <b class="is-in">${sign(gain)} zł miesięcznie</b>, czyli ${sign(gain * 12)} zł rocznie.` : `Tyle zostaje przy wydatkach jak dotąd. Przesuń suwaki niżej, żeby zobaczyć, ile zyskasz.`}</p>
      </div>
      <dl class="hero-stats plan-stats">
        ${[6, 12, 24].map((k) => `<div><dt>Za ${k} mies. (${ymLabel(at(k).m)})</dt><dd class="${at(k).cashP < 0 ? 'is-warn' : ''}">${at(k).cashP < 0 ? '−' : ''}${moneyNum(Math.abs(at(k).cashP))}</dd><dd class="was">jak dotąd ${at(k).cashB < 0 ? '−' : ''}${moneyNum(Math.abs(at(k).cashB))}</dd></div>`).join('')}
      </dl>
    </section>

    ${incomeEditorHTML()}
    ${goalsHTML(sim, monthlyPlan)}

    <section class="panel">
      <div class="panel-head"><h2>Gotówka na kontach przez 2 lata</h2><span class="legend quiet"><i class="lg-plan"></i> z Twoimi zmianami <i class="lg-base"></i> jak dotąd</span></div>
      ${cashChart(rows)}
      <p class="quiet small">Dziś: ${money(cashNow())}. Najniższy stan w najbliższym roku: ${money(minP.cashP)} (${ymLabel(minP.m)})${minP.once ? ', miesiąc z dużym wydatkiem jednorazowym' : ''}.</p>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Z czego możesz zrezygnować</h2>${(S.plan.cancel?.length || Object.keys(S.plan.targets || {}).length) ? '<button class="text-btn" data-planreset>Wyczyść zmiany</button>' : '<button class="text-btn" data-plansuggest>Ustaw proponowane limity</button>'}</div>
      <p class="quiet">Suwak pokazuje, ile średnio wydajesz miesięcznie w kategorii (ostatnie 6 mies., bez kosztów stałych i zakupów powyżej 1000 zł). Przesuń w lewo, żeby ustawić limit.</p>
      <div class="cuts">${v.rows.map((r) => {
        const t = Math.min(S.plan.targets?.[r.id] ?? r.avg, r.avg);
        const save = r.avg - t;
        return `<div class="cut ${r.essential ? 'is-essential' : ''}">
          <div class="cut-head"><span class="cut-name">${r.cat.emoji} ${esc(r.cat.name)}</span>
            <span class="cut-val"><b data-cutval="${r.id}">${moneyNum(t)}</b> <span class="quiet">z ${moneyNum(r.avg)}</span></span></div>
          <input type="range" min="0" max="${r.avg}" step="1000" value="${t}" data-cut="${r.id}" aria-label="Limit: ${esc(r.cat.name)}" style="--c:${r.cat.color}">
          <div class="cut-foot"><span class="quiet small">${r.top.length ? 'Najwięcej: ' + esc(r.top.join(', ')) : ''}</span>
            <span class="small ${save ? 'is-in' : 'quiet'}" data-cutsave="${r.id}">${save ? `+${moneyNum(save)} /mies.` : r.essential ? 'podstawowe' : `propozycja: ${moneyNum(r.suggested)}`}</span></div>
        </div>`;
      }).join('')}</div>

      <h3 class="sub-h">Subskrypcje i opłaty</h3>
      <div class="subs">${subs.map((r) => `<label class="sub-row ${cancelled.has(r.id) ? 'is-off' : ''}">
        <input type="checkbox" data-cancel="${r.id}" ${cancelled.has(r.id) ? 'checked' : ''}>
        <span class="asset-ic">${r.emoji || '📌'}</span>
        <span class="tx-body"><span class="tx-title">${esc(r.name)}</span><span class="tx-sub">${cancelled.has(r.id) ? `rezygnuję: +${moneyNum(recMonthly(r) * 12)} zł rocznie` : r.name.startsWith('Claude') ? 'decyzja: do końca studiów' : `${moneyNum(recMonthly(r) * 12)} zł rocznie`}</span></span>
        <span class="num strong">${moneyNum(recMonthly(r))}</span></label>`).join('')}</div>
      <p class="quiet small">Zaznacz, z czego rezygnujesz. Rata za telefon, rachunki dla mamy i ortodonta są obowiązkowe, więc ich tu nie ma.</p>
    </section>

    <section class="panel">
      <h2>Miesiąc po miesiącu (z Twoimi zmianami)</h2>
      <div class="fc-table">
        <div class="fc-tr fc-th"><span>Miesiąc</span><span>Wpływy</span><span>Wydatki</span><span class="hide-s">w tym jednorazowe</span><span>Wynik</span><span>Gotówka</span></div>
        ${rows.slice(0, 12).map((r) => `<div class="fc-tr ${r.once ? 'has-once' : ''}"><span>${MONTH_NOM[+r.m.slice(5) - 1]} ${r.m.slice(0, 4)}</span>
          <span class="num is-in">${moneyNum(r.inc)}</span>
          <span class="num">${moneyNum(r.outP)}</span>
          <span class="num hide-s ${r.once ? 'is-ochre' : 'quiet'}">${r.once ? moneyNum(r.once) : '—'}</span>
          <span class="num ${r.resP >= 0 ? 'is-in' : 'is-warn'}">${sign(r.resP)}</span>
          <span class="num strong ${r.cashP < 0 ? 'is-warn' : ''}">${r.cashP < 0 ? '−' : ''}${moneyNum(Math.abs(r.cashP))}</span></div>`).join('')}
      </div>
    </section>

    ${planItemsHTML(v)}
  </div>`;
}

function planItemsHTML(v) {
  const expRec = S.recurring.filter((r) => !isIncome(r) && (r.every || 0) > 0).sort((a, b) => recMonthly(b) - recMonthly(a));
  const incRec = S.recurring.filter((r) => isIncome(r) && (r.every || 0) > 0).sort((a, b) => b.amount - a.amount);
  const oneOff = S.recurring.filter((r) => !r.every).sort((a, b) => (a.startsOn || '').localeCompare(b.startsOn || ''));
  const sub = (r) => {
    const parts = [];
    if (r.every === 12) parts.push(`${moneyNum(r.amount)} zł raz w roku`);
    if (r.startsOn && r.every) parts.push(`od ${ymGen(r.startsOn)}`);
    if (r.endsOn) parts.push(r.debt ? `do ${ymGen(r.endsOn)} (zostało ${monthsLeft(r.endsOn)} rat)` : `do ${ymGen(r.endsOn)}`);
    if (!r.every && r.startsOn) parts.unshift(ymLabel(r.startsOn));
    if (r.approx) parts.push('kwota orientacyjna');
    if (r.note) parts.push(r.note);
    return parts.join(', ') || (isIncome(r) ? 'co miesiąc' : 'bez końca');
  };
  const row = (r, val) => `<button class="fc-row" data-rec="${r.id}">
      <span class="asset-ic">${r.emoji || '📌'}</span>
      <span class="tx-body"><span class="tx-title">${esc(r.name)}</span><span class="tx-sub">${esc(sub(r))}</span></span>
      <span class="num strong ${isIncome(r) ? 'is-in' : ''}">${val}</span></button>`;
  return `<section class="panel">
    <div class="panel-head"><h2>Założenia planu</h2><button class="text-btn" data-newrec>Dodaj pozycję</button></div>
    <div class="two-col fc-cols">
      <div>
        <h3 class="sub-h">Wpływy</h3>
        <div class="fc-list">${incRec.map((r) => row(r, '+' + moneyNum(recMonthly(r)))).join('') || `<p class="quiet">Brak, liczę średnią z 6 miesięcy (${moneyNum(v.income)} zł).</p>`}</div>
        <h3 class="sub-h">Wydatki jednorazowe</h3>
        <div class="fc-list">${oneOff.map((r) => row(r, moneyNum(r.amount))).join('') || '<p class="quiet">Brak zaplanowanych.</p>'}</div>
      </div>
      <div>
        <h3 class="sub-h">Koszty stałe i subskrypcje</h3>
        <div class="fc-list">${expRec.map((r) => row(r, moneyNum(recMonthly(r)))).join('')}</div>
      </div>
    </div>
    <p class="quiet small">Kliknij pozycję, żeby zmienić kwotę albo daty. Wydatki codzienne liczą się same z Twoich wyciągów.</p>
  </section>`;
}

async function savePlan() {
  try { await setDoc(userDoc('meta', 'settings'), { plan: S.plan }, { merge: true }); } catch (e) { handleDbError(e); }
}

function bindPlan(v) {
  v.querySelectorAll('[data-cut]').forEach((el) => {
    el.addEventListener('input', () => {
      const id = el.dataset.cut, val = +el.value, max = +el.max;
      v.querySelector(`[data-cutval="${id}"]`).textContent = moneyNum(val);
      const s = v.querySelector(`[data-cutsave="${id}"]`);
      s.textContent = max - val ? `+${moneyNum(max - val)} /mies.` : '';
      s.className = 'small is-in';
    });
    el.addEventListener('change', () => {
      S.plan.targets = { ...(S.plan.targets || {}) };
      if (+el.value >= +el.max) delete S.plan.targets[el.dataset.cut]; else S.plan.targets[el.dataset.cut] = +el.value;
      const y = window.scrollY; render(); window.scrollTo({ top: y }); savePlan();
    });
  });
  v.querySelectorAll('[data-cancel]').forEach((el) => el.addEventListener('change', () => {
    const set = new Set(S.plan.cancel || []);
    el.checked ? set.add(el.dataset.cancel) : set.delete(el.dataset.cancel);
    S.plan.cancel = [...set];
    const y = window.scrollY; render(); window.scrollTo({ top: y }); savePlan();
  }));
  v.querySelector('[data-planreset]')?.addEventListener('click', () => { S.plan = { targets: {}, cancel: [] }; render(); savePlan(); });
  v.querySelector('[data-plansuggest]')?.addEventListener('click', () => {
    const t = {};
    variableAverages().rows.filter((r) => !r.essential).forEach((r) => { t[r.id] = r.suggested; });
    S.plan = { ...S.plan, targets: t };
    const y = window.scrollY; render(); window.scrollTo({ top: y }); savePlan();
  });
}

const REC = { editing: null, every: 1, type: 'expense' };
function setRecEvery(e) {
  REC.every = e;
  document.querySelectorAll('#rec-every button').forEach((b) => b.classList.toggle('active', +b.dataset.every === e));
  $('#rec-start-label').textContent = e === 0 ? 'Miesiąc płatności' : 'Od (opcjonalnie)';
  $('#rec-ends-wrap').classList.toggle('hidden', e === 0);
}
function setRecType(t) {
  REC.type = t;
  document.querySelectorAll('#rec-type button').forEach((b) => b.classList.toggle('active', b.dataset.type === t));
}
document.querySelectorAll('#rec-every button').forEach((b) => b.addEventListener('click', () => setRecEvery(+b.dataset.every)));
document.querySelectorAll('#rec-type button').forEach((b) => b.addEventListener('click', () => setRecType(b.dataset.type)));
function openRecSheet(r) {
  REC.editing = r || null;
  $('#rec-title').textContent = r ? 'Edytuj pozycję planu' : 'Nowa pozycja planu';
  $('#rec-emoji').value = r?.emoji || '';
  $('#rec-name').value = r?.name || '';
  $('#rec-amount').value = r ? (r.amount / 100).toFixed(2).replace('.', ',') : '';
  $('#rec-start').value = r?.startsOn || '';
  $('#rec-ends').value = r?.endsOn || '';
  $('#rec-delete').classList.toggle('hidden', !r);
  setRecType(r?.type || 'expense');
  setRecEvery(r ? (r.every ?? 1) : 1);
  showSheet($('#rec-sheet'));
}
$('#rec-cancel').addEventListener('click', hideSheets);
$('#rec-save').addEventListener('click', async () => {
  const name = $('#rec-name').value.trim();
  const amount = parseAmount($('#rec-amount').value);
  if (!name || !amount) { toast('Podaj nazwę i kwotę'); return; }
  if (REC.every === 0 && !$('#rec-start').value) { toast('Wybierz miesiąc płatności'); return; }
  const data = { name, emoji: $('#rec-emoji').value.trim() || (REC.type === 'income' ? '💰' : '📌'), amount, every: REC.every, type: REC.type,
    startsOn: $('#rec-start').value || null, endsOn: REC.every === 0 ? null : ($('#rec-ends').value || null) };
  hideSheets();
  try {
    if (REC.editing) await updateDoc(userDoc('recurring', REC.editing.id), { ...data, approx: false });
    else await addDoc(userCol('recurring'), { ...data, match: REC.type === 'expense' && REC.every ? (merchantKey(name) || null) : null, order: S.recurring.length });
    toast('Zapisano');
  } catch (e) { handleDbError(e); }
});
$('#rec-delete').addEventListener('click', async () => {
  if (!REC.editing || !confirm(`Usunąć „${REC.editing.name}” z planu?`)) return;
  hideSheets();
  try { await deleteDoc(userDoc('recurring', REC.editing.id)); toast('Usunięto'); } catch (e) { handleDbError(e); }
});

// ---------- Kurs krypto (CoinGecko) – dla pozycji z polem coin ----------
async function loadPrices() {
  const coins = [...new Set(S.assets.filter((a) => a.coin).map((a) => a.coin))];
  if (!coins.length || (S.pricesAt && Date.now() - S.pricesAt < 10 * 60000)) return;
  try {
    const r = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${coins.join(',')}&vs_currencies=pln`);
    const j = await r.json();
    coins.forEach((c) => { if (j[c]?.pln) S.prices[c] = j[c].pln; });
    S.pricesAt = Date.now();
    if (S.view === 'home') render();
  } catch { /* zostaje ostatnia wartość */ }
}
const assetValue = (a) => (a.coin && S.prices[a.coin] ? Math.round(a.units * S.prices[a.coin] * 100) : a.value);

// ---------- Limity na bieżąco ----------
const isCurrentMonth = () => { const n = new Date(); return S.month.y === n.getFullYear() && S.month.m === n.getMonth(); };
const fixedMatchers = () => S.recurring.map((r) => r.match).filter(Boolean);
const isFixedTx = (t) => fixedMatchers().some((m) => merchantKey(t.merchant || '').includes(m));

function limitsHTML() {
  if (!S.all) return '';
  const v = variableAverages();
  if (!v.rows.length) return '';
  const n = new Date();
  const cur = isCurrentMonth();
  const dim = daysInMonth(S.month.y, S.month.m);
  const day = cur ? n.getDate() : dim;
  const pace = day / dim;
  const spentBy = new Map();
  S.tx.filter((t) => t.type === 'expense' && !isFixedTx(t)).forEach((t) => spentBy.set(t.categoryId, (spentBy.get(t.categoryId) || 0) + t.amount));
  const rows = v.rows.map((r) => {
    const limit = Math.min(S.plan.targets?.[r.id] ?? r.avg, r.avg) || r.avg;
    const spent = spentBy.get(r.id) || 0;
    return { ...r, limit, spent, ratio: limit ? spent / limit : 0, custom: S.plan.targets?.[r.id] != null };
  });
  const totalLimit = rows.reduce((s, r) => s + r.limit, 0);
  const totalSpent = rows.reduce((s, r) => s + r.spent, 0);
  const left = totalLimit - totalSpent;
  const daysLeft = cur ? dim - day + 1 : 0;
  const status = (ratio) => (ratio > 1 ? 'is-over' : ratio > pace + 0.1 ? 'is-fast' : 'is-ok');
  const shown = rows.filter((r) => r.spent > 0 || r.custom).sort((a, b) => b.ratio - a.ratio).slice(0, 7);
  const hasPlan = Object.keys(S.plan.targets || {}).length > 0;
  return `<section class="panel panel-limits">
    <div class="panel-head"><h2>Limity ${cur ? 'w tym miesiącu' : `w ${MONTH_LOC[S.month.m]}`}</h2><button class="text-btn" data-goto="plan">${hasPlan ? 'Zmień limity' : 'Ustaw limity'}</button></div>
    <div class="limit-total ${status(totalLimit ? totalSpent / totalLimit : 0)}">
      <div class="limit-total-top">
        <p class="limit-big">${left >= 0 ? splitMoney(left) : '−' + splitMoney(-left)}<span class="cur">zł</span></p>
        <p class="limit-sub">${left >= 0 ? (cur ? `zostało na codzienne wydatki, czyli <b>${moneyNum(Math.round(left / daysLeft))} zł dziennie</b> do końca miesiąca` : 'zostało z limitu') : 'ponad limit na codzienne wydatki'}</p>
      </div>
      <div class="meter"><i style="width:${Math.min(100, (totalSpent / (totalLimit || 1)) * 100)}%"></i>${cur ? `<b class="pace" style="left:${pace * 100}%" title="Dzisiejsze tempo"></b>` : ''}</div>
      <p class="limit-meta quiet"><span>Wydane ${moneyNum(totalSpent)} z ${moneyNum(totalLimit)} zł</span>${cur ? `<span>dzień ${day} z ${dim}</span>` : ''}</p>
    </div>
    ${shown.length ? `<div class="limit-rows">${shown.map((r) => `<button class="limit-row ${status(r.ratio)}" data-fcatgo="${r.id}">
      <span class="limit-name">${r.cat.emoji} ${esc(r.cat.name)}</span>
      <span class="limit-nums"><b>${moneyNum(r.spent)}</b> / ${moneyNum(r.limit)}</span>
      <span class="meter thin"><i style="width:${Math.min(100, r.ratio * 100)}%;--c:${r.cat.color}"></i>${cur ? `<b class="pace" style="left:${pace * 100}%"></b>` : ''}</span>
    </button>`).join('')}</div>` : ''}
    ${!hasPlan ? '<p class="quiet small">Limity to na razie Twoje średnie z ostatnich 6 miesięcy. Ustaw niższe w zakładce Plan, żeby oszczędzać.</p>' : ''}
  </section>`;
}

// ---------- Nadchodzące płatności ----------
const CAT_FOR_REC = (r) => {
  if (r.categoryId) return r.categoryId;
  const name = /rata|telefon/i.test(r.name) ? 'Telefon i raty' : /mam|rachunk/i.test(r.name) ? 'Dom i opłaty' : /ortodont|aparat|zęb|higien/i.test(r.name) ? 'Zdrowie' : /siłown/i.test(r.name) ? 'Zdrowie' : 'Subskrypcje';
  return S.cats.find((c) => c.name === name && c.type === 'expense')?.id || null;
};
function upcomingList() {
  const n = new Date();
  const m = `${S.month.y}-${pad(S.month.m + 1)}`;
  const items = [];
  for (const r of S.recurring) {
    if (isIncome(r)) continue;
    const monthly = (r.every || 0) === 1 && recActive(r, m);
    const yearly = r.every === 12 && r.match && S.all?.some((t) => t.type === 'expense' && merchantKey(t.merchant || '').includes(r.match) && +t.date.slice(5, 7) === S.month.m + 1);
    const once = !r.every && r.startsOn === m;
    if (!monthly && !yearly && !once) continue;
    const paidTx = S.tx.find((t) => t.type === 'expense' && ((r.match && merchantKey(t.merchant || '').includes(r.match)) || t.note === r.name || t.merchant === r.name));
    const prevTx = r.match ? [...(S.all || [])].filter((t) => t.type === 'expense' && merchantKey(t.merchant || '').includes(r.match) && t.date < `${m}-01`).sort((a, b) => b.date.localeCompare(a.date))[0] : null;
    const day = paidTx ? +paidTx.date.slice(8, 10) : prevTx ? Math.min(+prevTx.date.slice(8, 10), daysInMonth(S.month.y, S.month.m)) : null;
    items.push({ r, amount: r.every === 12 || !r.every ? r.amount : r.amount, paid: !!paidTx, paidTx, day });
  }
  return items.sort((a, b) => (a.paid - b.paid) || (a.day ?? 99) - (b.day ?? 99));
}
function upcomingHTML() {
  if (!isCurrentMonth()) return '';
  const items = upcomingList();
  if (!items.length) return '';
  const toPay = items.filter((x) => !x.paid);
  const sumLeft = toPay.reduce((s, x) => s + x.amount, 0);
  const today = new Date().getDate();
  return `<section class="panel panel-upcoming">
    <div class="panel-head"><h2>Płatności w tym miesiącu</h2><span class="quiet small">do zapłaty ${moneyNum(sumLeft)} zł</span></div>
    <div class="up-list">${items.map((x) => `<div class="up-row ${x.paid ? 'is-paid' : x.day && x.day < today ? 'is-late' : ''}">
      <span class="up-day">${x.day ? `<b>${x.day}</b><i>${MONTH_SHORT[S.month.m]}</i>` : '<b>—</b>'}</span>
      <span class="tx-body"><span class="tx-title">${x.r.emoji || '📌'} ${esc(x.r.name)}</span><span class="tx-sub">${x.paid ? `zapłacone ${fmtDay(x.paidTx.date)}` : x.day && x.day < today ? 'zwykle już po terminie, sprawdź' : x.day ? 'spodziewane' : 'termin nieznany'}${x.r.approx ? ', kwota orientacyjna' : ''}</span></span>
      ${x.paid ? `<span class="num up-amt">${moneyNum(x.paidTx.amount)}</span><span class="up-check" aria-label="Zapłacone">✓</span>`
        : `<span class="num up-amt">${moneyNum(x.amount)}</span><button class="btn btn-small" data-paynow="${x.r.id}">Zapłacone</button>`}
    </div>`).join('')}</div>
  </section>`;
}

// ---------- Praca w DSC (grafik zapisywany przez bota glow) ----------
const WD_SHORT = ['nd', 'pn', 'wt', 'śr', 'cz', 'pt', 'sb'];
function workShifts(prefix) {
  const byDate = new Map(); // późniejszy zapis tego samego dnia nadpisuje wcześniejszy
  (S.work || []).forEach((w) => (w.shifts || []).forEach((s) => byDate.set(s.date, s)));
  return [...byDate.values()].filter((s) => s.date.startsWith(prefix)).sort((x, y) => (x.date < y.date ? -1 : 1));
}
const shiftEnded = (s, now = new Date()) => {
  const today = isoDate(now);
  if (s.date !== today) return s.date < today;
  const [h, m] = s.end.split(':').map(Number), [sh] = s.start.split(':').map(Number);
  return h > sh && now.getHours() * 60 + now.getMinutes() >= h * 60 + m;
};
const hrs = (list) => Math.round(list.reduce((t, s) => t + (s.hours || 0), 0) * 10) / 10;
const hFmt = (h) => `${String(h).replace('.', ',')} h`;
function workHTML() {
  const shifts = workShifts(`${S.month.y}-${pad(S.month.m + 1)}`);
  if (!shifts.length) return '';
  const rate = S.payRate || 3150;
  const done = shifts.filter((s) => shiftEnded(s)), left = shifts.filter((s) => !shiftEnded(s));
  const hD = hrs(done), hL = hrs(left), hT = hrs(shifts);
  const pay = (h) => Math.round(h * rate);
  const row = (s) => {
    const d = new Date(s.date + 'T12:00:00');
    return `<div class="up-row work-row"><span class="up-day"><b>${d.getDate()}</b><i>${WD_SHORT[d.getDay()]}</i></span>
      <span class="tx-body"><span class="tx-title">${s.start}–${s.end}</span><span class="tx-sub">${s.date === isoDate(new Date()) ? 'dziś' : MONTH_SHORT[d.getMonth()]}</span></span>
      <span class="num up-amt">${hFmt(s.hours)}</span></div>`;
  };
  return `<section class="panel panel-work">
    <div class="panel-head"><h2>💼 Praca w DSC</h2><span class="quiet small">${(rate / 100).toFixed(2).replace('.', ',')} zł/h</span></div>
    <dl class="hero-stats work-stats">
      <div><dt>Przepracowane</dt><dd>${hFmt(hD)}</dd><dd class="work-pay is-in">${moneyNum(pay(hD))} zł</dd></div>
      <div><dt>Jeszcze w grafiku</dt><dd>${hFmt(hL)}</dd><dd class="work-pay">${moneyNum(pay(hL))} zł</dd></div>
      <div><dt>Cały miesiąc</dt><dd>${hFmt(hT)}</dd><dd class="work-pay is-in">${moneyNum(pay(hT))} zł</dd></div>
    </dl>
    ${left.length ? `<p class="quiet small work-next">Najbliższe zmiany</p><div class="up-list">${left.slice(0, 4).map(row).join('')}</div>` : ''}
    <p class="quiet small work-note">Szacunek z grafiku, który wysyłasz botowi. Stawkę zmienisz w Planie.</p>
  </section>`;
}

// ---------- Wykrywanie nowych subskrypcji ----------
const SUB_WORDS = /\b(one|prime|premium|plus|pro|subscription|abonament|membership|pass|music|tv|cloud)\b/i;
function detectSubs() {
  if (!S.all) return [];
  const ignored = new Set(S.ignoredSubs || []);
  const n = new Date();
  const since = isoDate(new Date(n.getFullYear(), n.getMonth() - 4, 1));
  const groups = new Map();
  for (const t of S.all) {
    if (t.type !== 'expense' || t.amount > 30000 || t.date < since || !t.merchant || isFixedTx(t)) continue;
    const k = merchantKey(t.merchant);
    if (!k || ignored.has(k)) continue;
    const g = groups.get(k) || { key: k, name: t.merchant, list: [] };
    g.list.push(t); groups.set(k, g);
  }
  const out = [];
  for (const g of groups.values()) {
    const months = new Set(g.list.map((t) => t.date.slice(0, 7)));
    const amounts = g.list.map((t) => t.amount).sort((a, b) => a - b);
    const med = amounts[Math.floor(amounts.length / 2)];
    const steady = amounts.filter((a) => Math.abs(a - med) <= med * 0.12).length;
    const last = g.list.map((t) => t.date).sort().pop();
    const recent = last >= isoDate(new Date(n.getFullYear(), n.getMonth() - 1, n.getDate()));
    const cat = catById(g.list[0].categoryId).name;
    const regular = months.size >= 3 && steady >= Math.max(3, months.size - 1) && g.list.length <= months.size + 1 && !/spożywcze|jedzenie|transport/i.test(cat);
    const named = SUB_WORDS.test(g.name) && recent;
    if ((regular && recent) || named) out.push({ ...g, amount: med, months: months.size, last });
  }
  return out.sort((a, b) => b.amount - a.amount).slice(0, 5);
}
function detectedSubsHTML() {
  const subs = detectSubs();
  if (!subs.length) return '';
  return `<section class="panel panel-detect">
    <div class="panel-head"><h2>Wykryte subskrypcje</h2><span class="quiet small">nie ma ich w kosztach stałych</span></div>
    ${subs.map((s) => `<div class="det-row">
      <span class="tx-body"><span class="tx-title">${esc(prettyName(s.name))}</span><span class="tx-sub">ok. ${moneyNum(s.amount)} zł, ${s.months > 1 ? `w ${s.months} z ostatnich miesięcy` : `ostatnio ${fmtDay(s.last)}`}</span></span>
      <span class="det-actions"><button class="btn btn-small" data-subadd="${esc(s.key)}" data-subname="${esc(prettyName(s.name))}" data-subamt="${s.amount}">Dodaj do stałych</button><button class="text-btn small" data-subignore="${esc(s.key)}">To nie subskrypcja</button></span>
    </div>`).join('')}
  </section>`;
}

// ---------- Bufor ----------
function bufferInfo() {
  if (!S.all) return null;
  const v = variableAverages();
  const nextYm = ym(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1));
  const cancelled = new Set(S.plan.cancel || []);
  const fixed = S.recurring.filter((r) => !isIncome(r) && (r.every || 0) > 0 && recActive(r, nextYm) && !cancelled.has(r.id)).reduce((s, r) => s + recMonthly(r), 0);
  const daily = v.rows.reduce((s, r) => s + Math.min(S.plan.targets?.[r.id] ?? r.avg, r.avg), 0);
  const monthly = fixed + daily;
  if (!monthly) return null;
  return { days: Math.max(0, Math.floor((cashNow() / monthly) * 30)), monthly };
}

// ---------- Cele ----------
function goalsHTML(sim, monthlyPlan) {
  const goals = [...S.goals].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const n = new Date();
  const row = (g) => {
    const saved = g.kind === 'cash' ? cashNow() : (g.saved || 0);
    const target = g.target || 0;
    const pct = target ? Math.min(1, saved / target) : 0;
    let eta = '';
    if (target && saved >= target) eta = 'Osiągnięty!';
    else if (target && g.kind === 'cash') {
      const hit = sim.rows.find((r) => r.cashP >= target);
      eta = hit ? `według planu: ${ymLabel(hit.m)}` : 'według planu: nie w ciągu 2 lat';
    } else if (target && monthlyPlan > 0) {
      const k = Math.ceil((target - saved) / monthlyPlan);
      eta = `${ymLabel(ym(new Date(n.getFullYear(), n.getMonth() + k, 1)))}, jeśli całą nadwyżkę odłożysz tutaj`;
    }
    let need = '';
    if (target && g.deadline && saved < target) {
      const [dy, dm] = g.deadline.split('-').map(Number);
      const months = Math.max(1, (dy - n.getFullYear()) * 12 + (dm - 1 - n.getMonth()));
      need = `Do ${ymGen(g.deadline)} odkładaj ${moneyNum(Math.ceil((target - saved) / months))} zł miesięcznie.`;
    }
    return `<button class="goal" data-goal="${g.id}">
      <span class="goal-ic">${g.emoji || '🎯'}</span>
      <span class="goal-body">
        <span class="goal-top"><span class="tx-title">${esc(g.name)}</span><span class="goal-nums"><b>${moneyNum(saved)}</b>${target ? ` / ${moneyNum(target)} zł` : ' zł, ustaw kwotę'}</span></span>
        <span class="meter"><i style="width:${pct * 100}%"></i></span>
        <span class="tx-sub">${g.kind === 'cash' ? 'liczone z gotówki na kontach' : 'odłożone, wpisujesz ręcznie'}${eta ? ` · ${eta}` : ''}${need ? `<br>${need}` : ''}</span>
      </span>
    </button>`;
  };
  return `<section class="panel panel-goals">
    <div class="panel-head"><h2>Cele</h2><button class="text-btn" data-newgoal>Dodaj cel</button></div>
    <div class="goals">${goals.map(row).join('') || '<p class="quiet">Dodaj cel, np. samochód albo poduszkę bezpieczeństwa.</p>'}</div>
  </section>`;
}

const GOAL = { editing: null, kind: 'manual' };
function setGoalKind(k) {
  GOAL.kind = k;
  document.querySelectorAll('#goal-kind button').forEach((b) => b.classList.toggle('active', b.dataset.kind === k));
  $('#goal-saved-wrap').classList.toggle('hidden', k === 'cash');
}
document.querySelectorAll('#goal-kind button').forEach((b) => b.addEventListener('click', () => setGoalKind(b.dataset.kind)));
function openGoalSheet(g) {
  GOAL.editing = g || null;
  $('#goal-title').textContent = g ? 'Edytuj cel' : 'Nowy cel';
  $('#goal-emoji').value = g?.emoji || '';
  $('#goal-name').value = g?.name || '';
  $('#goal-target').value = g?.target ? (g.target / 100).toFixed(0) : '';
  $('#goal-saved').value = g?.saved ? (g.saved / 100).toFixed(0) : '';
  $('#goal-deadline').value = g?.deadline || '';
  $('#goal-delete').classList.toggle('hidden', !g);
  setGoalKind(g?.kind || 'manual');
  showSheet($('#goal-sheet'));
}
$('#goal-cancel').addEventListener('click', hideSheets);
$('#goal-save').addEventListener('click', async () => {
  const name = $('#goal-name').value.trim();
  if (!name) { toast('Podaj nazwę celu'); return; }
  const data = { name, emoji: $('#goal-emoji').value.trim() || '🎯', kind: GOAL.kind, target: parseAmount($('#goal-target').value) || null,
    saved: GOAL.kind === 'cash' ? null : parseAmount($('#goal-saved').value) || 0, deadline: $('#goal-deadline').value || null };
  hideSheets();
  try {
    if (GOAL.editing) await updateDoc(userDoc('goals', GOAL.editing.id), data);
    else await addDoc(userCol('goals'), { ...data, order: S.goals.length });
    toast('Zapisano cel');
  } catch (e) { handleDbError(e); }
});
$('#goal-delete').addEventListener('click', async () => {
  if (!GOAL.editing || !confirm(`Usunąć cel „${GOAL.editing.name}”?`)) return;
  hideSheets();
  try { await deleteDoc(userDoc('goals', GOAL.editing.id)); toast('Usunięto'); } catch (e) { handleDbError(e); }
});

// ---------- Edycja średnich wpływów ----------
function mainIncome() {
  const inc = S.recurring.filter((r) => isIncome(r) && (r.every || 0) > 0);
  return inc.find((r) => r.id === 'wyplata') || inc.sort((a, b) => b.amount - a.amount)[0] || null;
}
function incomeEditorHTML() {
  const w = mainIncome();
  if (!w) return '';
  const rate = S.payRate || 3150;
  const hours = Math.round(w.amount / rate);
  const others = S.recurring.filter((r) => isIncome(r) && (r.every || 0) > 0 && r.id !== w.id);
  return `<section class="panel panel-income">
    <div class="panel-head"><h2>Średnie wpływy</h2><span class="quiet small">zmiana przelicza cały plan</span></div>
    <div class="inc-grid">
      <label class="field"><span>Wypłata miesięcznie (zł)</span>
        <div class="stepper"><button class="btn" data-incstep="-25000" aria-label="Mniej o 250 zł">−</button><input type="text" id="inc-amount" inputmode="decimal" value="${(w.amount / 100).toFixed(0)}"><button class="btn" data-incstep="25000" aria-label="Więcej o 250 zł">+</button></div></label>
      <div class="inc-or">albo</div>
      <div class="row2">
        <label class="field grow"><span>Godziny w miesiącu</span><input type="text" id="inc-hours" inputmode="numeric" value="${hours}"></label>
        <label class="field grow"><span>Stawka (zł/h)</span><input type="text" id="inc-rate" inputmode="decimal" value="${(rate / 100).toFixed(2).replace('.', ',')}"></label>
      </div>
    </div>
    <p class="quiet small">Razem z ${others.map((r) => `${esc(r.name.toLowerCase())} (${moneyNum(recMonthly(r))} zł${r.startsOn ? ` od ${ymGen(r.startsOn)}` : ''})`).join(', ') || 'innymi wpływami'}: <b class="paper">${moneyNum(w.amount + others.filter((r) => recActive(r, ym(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1)))).reduce((s, r) => s + recMonthly(r), 0))} zł</b> miesięcznie.</p>
  </section>`;
}
async function saveIncome(amount) {
  const w = mainIncome();
  if (!w || !amount || amount === w.amount) return;
  try {
    await updateDoc(userDoc('recurring', w.id), { amount, approx: false, note: `ok. ${Math.round(amount / (S.payRate || 3150))} h × ${((S.payRate || 3150) / 100).toFixed(2).replace('.', ',')} zł` });
    toast(`Wypłata w planie: ${money(amount)}`);
  } catch (e) { handleDbError(e); }
}
function bindExtras(v) {
  v.querySelectorAll('[data-paynow]').forEach((b) => b.addEventListener('click', () => {
    const r = S.recurring.find((x) => x.id === b.dataset.paynow);
    if (r) openTxSheet({ prefill: { amount: (r.amount / 100).toFixed(2), note: r.name, cat: CAT_FOR_REC(r) } });
  }));
  v.querySelectorAll('[data-subadd]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await addDoc(userCol('recurring'), { name: b.dataset.subname, emoji: '🔁', amount: +b.dataset.subamt, every: 1, type: 'expense', startsOn: null, endsOn: null, match: b.dataset.subadd, order: S.recurring.length });
      toast('Dodane do kosztów stałych');
    } catch (e) { handleDbError(e); }
  }));
  v.querySelectorAll('[data-subignore]').forEach((b) => b.addEventListener('click', () => {
    S.ignoredSubs = [...new Set([...(S.ignoredSubs || []), b.dataset.subignore])];
    setDoc(userDoc('meta', 'settings'), { ignoredSubs: S.ignoredSubs }, { merge: true }).catch(handleDbError);
    render();
  }));
  v.querySelectorAll('[data-goal]').forEach((b) => b.addEventListener('click', () => openGoalSheet(S.goals.find((g) => g.id === b.dataset.goal))));
  v.querySelectorAll('[data-newgoal]').forEach((b) => b.addEventListener('click', () => openGoalSheet(null)));
  const amt = v.querySelector('#inc-amount');
  if (amt) {
    amt.addEventListener('change', () => saveIncome(parseAmount(amt.value)));
    v.querySelectorAll('[data-incstep]').forEach((b) => b.addEventListener('click', () => {
      const val = Math.max(0, parseAmount(amt.value) + +b.dataset.incstep);
      amt.value = (val / 100).toFixed(0); saveIncome(val);
    }));
    const fromHours = () => {
      const h = parseFloat(v.querySelector('#inc-hours').value.replace(',', '.')) || 0;
      const rate = parseAmount(v.querySelector('#inc-rate').value) || 3150;
      if (rate !== S.payRate) { S.payRate = rate; setDoc(userDoc('meta', 'settings'), { payRate: rate }, { merge: true }).catch(() => {}); }
      const val = Math.round(h * rate);
      amt.value = (val / 100).toFixed(0); saveIncome(val);
    };
    v.querySelector('#inc-hours').addEventListener('change', fromHours);
    v.querySelector('#inc-rate').addEventListener('change', fromHours);
  }
}

// ---------- Podsumowanie ----------
function workSummaryHTML(months, income) {
  const rate = S.payRate || 3150;
  const rows = months.map((m) => ({ m, h: hrs(workShifts(m)) })).filter((x) => x.h > 0);
  if (!rows.length) return '';
  const H = Math.round(rows.reduce((s, x) => s + x.h, 0) * 10) / 10, P = Math.round(H * rate);
  return `<section class="panel">
      <h2>💼 Praca w DSC</h2>
      <div class="rank">${rows.map((x) => `<div class="rank-row"><span class="rank-name">${MONTH_NOM[+x.m.slice(5, 7) - 1]} ${x.m.slice(0, 4)}</span><span class="quiet">${hFmt(x.h)}</span><span class="num strong">${moneyNum(Math.round(x.h * rate))}</span></div>`).join('')}</div>
      <p class="quiet small work-note">Razem <b class="paper">${hFmt(H)}</b> pracy, czyli ok. <b class="paper">${money(P)}</b> przy ${(rate / 100).toFixed(2).replace('.', ',')} zł/h${income ? `. To ${Math.round((P / income) * 100)}% wpływów z tego okresu` : ''}. Liczone z grafików wysłanych botowi.</p>
    </section>`;
}

async function loadAll() {
  const snap = await getDocs(userCol('transactions'));
  S.all = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  S.allLoadedAt = Date.now();
  if (['summary', 'plan', 'home'].includes(S.view)) render();
}

function summaryPeriods() {
  const months = [...new Set((S.all || []).filter((t) => t.type !== 'transfer').map((t) => t.date.slice(0, 7)))].sort();
  const years = [...new Set(months.map((m) => m.slice(0, 4)))];
  const n = new Date();
  const curMonth = `${n.getFullYear()}-${pad(n.getMonth() + 1)}`;
  const full = months.filter((m) => m < curMonth);
  // pomiń miesiące sprzed momentu, od którego mamy dane ze wszystkich kont (np. wyciąg zaczęty w połowie miesiąca)
  const firstByAcc = {};
  S.all.forEach((t) => { if (t.account && (!firstByAcc[t.account] || t.date < firstByAcc[t.account])) firstByAcc[t.account] = t.date; });
  const cover = Object.values(firstByAcc).sort().pop();
  if (cover) {
    const startM = cover.endsWith('-01') ? cover.slice(0, 7) : isoDate(new Date(+cover.slice(0, 4), +cover.slice(5, 7), 1)).slice(0, 7);
    while (full.length && full[0] < startM) full.shift();
  }
  const last12 = full.slice(-12);
  const opts = [{ key: 'last12', label: `Ostatnie ${last12.length} pełnych mies.`, months: last12 }];
  years.forEach((y) => opts.push({ key: y, label: y, months: months.filter((m) => m.startsWith(y)) }));
  return opts;
}

function renderSummary() {
  if (!S.all || Date.now() - (S.allLoadedAt || 0) > 60000) { if (!S.allLoading) { S.allLoading = true; loadAll().finally(() => { S.allLoading = false; }); } }
  if (!S.all) return '<div class="page"><h1 class="page-title">Podsumowanie</h1><p class="quiet">Liczę…</p></div>';
  const periods = summaryPeriods();
  const per = periods.find((p) => p.key === S.sumPeriod) || periods[0];
  if (!per || !per.months.length) return '<div class="page"><h1 class="page-title">Podsumowanie</h1><p class="quiet">Za mało danych. Zaimportuj wyciągi z co najmniej jednego pełnego miesiąca.</p></div>';
  const M = Math.max(1, per.months.length);
  const set = new Set(per.months);
  const W = S.all.filter((t) => set.has(t.date.slice(0, 7)));
  const exp = W.filter((t) => t.type === 'expense');
  const inc = W.filter((t) => t.type === 'income');
  const sum = (a) => a.reduce((s, t) => s + t.amount, 0);
  const E = sum(exp), I = sum(inc);
  const saved = I - E;
  const BIG = 100000; // jednorazowe > 1000 zł
  const regular = sum(exp.filter((t) => t.amount <= BIG));
  const days = per.months.reduce((s, m) => s + daysInMonth(+m.slice(0, 4), +m.slice(5, 7) - 1), 0);

  // kategorie
  const cats = new Map();
  for (const t of exp) {
    const c = cats.get(t.categoryId) || { sum: 0, n: 0, months: {} };
    c.sum += t.amount; c.n++; const mo = t.date.slice(0, 7); c.months[mo] = (c.months[mo] || 0) + t.amount;
    cats.set(t.categoryId, c);
  }
  const catList = [...cats.entries()].map(([id, c]) => ({ cat: catById(id), id, ...c, top: Object.entries(c.months).sort((a, b) => b[1] - a[1])[0], active: Object.keys(c.months).length })).sort((a, b) => b.sum - a.sum);
  const maxCat = catList[0]?.sum || 1;

  // miesiące
  const months = per.months.map((m) => ({ m, e: sum(exp.filter((t) => t.date.startsWith(m))), i: sum(inc.filter((t) => t.date.startsWith(m))) }));
  const maxM = Math.max(1, ...months.map((x) => Math.max(x.e, x.i)));
  const mName = (m) => `${MONTH_NOM[+m.slice(5, 7) - 1]}`;

  // sklepy
  const NICE = { zabka: 'Żabka', bolt: 'Bolt', glovo: 'Glovo', 'glovo prime': 'Glovo Prime', apple: 'Apple (App Store, iCloud)', amazon: 'Amazon', 'amazon prime': 'Amazon Prime', xkom: 'x-kom', mediaexpert: 'Media Expert', mcdonalds: "McDonald's", lidl: 'Lidl', biedronka: 'Biedronka', netflix: 'Netflix', youtube: 'YouTube Premium', spotify: 'Spotify', steam: 'Steam', csfloat: 'CSFloat', csgofloat: 'CSFloat', 'uber eats': 'Uber Eats', 'uber one': 'Uber One', uber: 'Uber', disney: 'Disney+', anthropic: 'Claude (Anthropic)', allegro: 'Allegro', zalando: 'Zalando', rossmann: 'Rossmann', carrefour: 'Carrefour', intercity: 'PKP Intercity', betclic: 'Betclic', inpost: 'InPost' };
  const mk = (t) => prettyName((t.merchant || t.note || catById(t.categoryId).name).replace(/^(https?:\/\/)?(www\.)?/i, '').replace(/\s+[A-Z]?\d[\w.]*$/, '').replace(/\*.*$/, '').trim());
  const merch = new Map();
  for (const t of exp) {
    const raw = mk(t);
    let k = merchantKey(t.merchant || raw) || raw;
    if (k === 'csgofloat') k = 'csfloat';
    const m = merch.get(k) || { name: NICE[k] || raw, sum: 0, n: 0 };
    m.sum += t.amount; m.n++; merch.set(k, m);
  }
  const bySum = [...merch.values()].sort((a, b) => b.sum - a.sum).slice(0, 10);
  const byCount = [...merch.values()].sort((a, b) => b.n - a.n).slice(0, 6);
  const biggest = [...exp].sort((a, b) => b.amount - a.amount).slice(0, 6);
  const small = exp.filter((t) => t.amount < 3000);
  const wd = ['poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota', 'niedziela'];
  const byWd = [0, 0, 0, 0, 0, 0, 0];
  exp.filter((t) => t.amount <= BIG).forEach((t) => { byWd[(new Date(t.date + 'T12:00:00').getDay() + 6) % 7] += t.amount; });
  const topWd = byWd.indexOf(Math.max(...byWd));
  const subs = catList.find((c) => c.cat.name === 'Subskrypcje');
  const food = catList.filter((c) => /jedzenie|spożywcze/i.test(c.cat.name)).reduce((s, c) => s + c.sum, 0);
  const incCats = new Map();
  inc.forEach((t) => incCats.set(t.categoryId, (incCats.get(t.categoryId) || 0) + t.amount));

  return `<div class="page page-wide">
    <h1 class="page-title">Podsumowanie</h1>
    <div class="chips">${periods.map((p) => `<button class="chip ${p.key === per.key ? 'is-on' : ''}" data-period="${p.key}">${p.label}</button>`).join('')}</div>
    <p class="quiet">Okres: ${mName(per.months[0])} ${per.months[0].slice(0, 4)} – ${mName(per.months[M - 1])} ${per.months[M - 1].slice(0, 4)} (${M} mies.). Przelewy własne, doładowania i przewalutowania nie są liczone.</p>

    <section class="sum-hero">
      <div class="sum-big"><p class="hero-label">Średnio wydajesz miesięcznie</p><p class="hero-amount">${splitMoney(Math.round(E / M))}<span class="cur">zł</span></p>
        <p class="quiet">Bez jednorazowych zakupów powyżej 1000 zł: <b class="paper">${money(Math.round(regular / M))}</b> miesięcznie, czyli ${money(Math.round(regular / days))} dziennie.</p></div>
      <dl class="hero-stats sum-stats">
        <div><dt>Wydatki w okresie</dt><dd>${moneyNum(E)}</dd></div>
        <div><dt>Wpływy w okresie</dt><dd class="is-in">${moneyNum(I)}</dd></div>
        <div><dt>${saved >= 0 ? 'Zostało na plusie' : 'Wydałeś więcej o'}</dt><dd class="${saved >= 0 ? 'is-in' : 'is-warn'}">${moneyNum(Math.abs(saved))}</dd></div>
        <div><dt>Stopa oszczędzania</dt><dd>${I ? Math.round((saved / I) * 100) : 0}%</dd></div>
      </dl>
    </section>

    <section class="panel">
      <h2>Na co idzie najwięcej</h2>
      <div class="sum-table">
        <div class="sum-tr sum-th"><span>Kategoria</span><span>Średnio / mies.</span><span>Razem</span><span class="hide-s">Udział</span><span class="hide-s">Najdroższy miesiąc</span></div>
        ${catList.map((c) => `<button class="sum-tr" data-fcatgo="${c.id}">
          <span class="sum-cat"><span class="dot" style="--c:${c.cat.color}"></span>${c.cat.emoji} ${esc(c.cat.name)}<i class="sum-bar" style="width:${(c.sum / maxCat) * 100}%;--c:${c.cat.color}"></i></span>
          <span class="num strong">${moneyNum(Math.round(c.sum / M))}</span>
          <span class="num">${moneyNum(c.sum)}</span>
          <span class="num quiet hide-s">${Math.max(1, Math.round((c.sum / E) * 100))}%</span>
          <span class="quiet hide-s">${mName(c.top[0])} (${moneyNum(c.top[1])})</span>
        </button>`).join('')}
      </div>
    </section>

    <div class="two-col">
      <section class="panel">
        <h2>Miesiąc po miesiącu</h2>
        <div class="mm">${months.map((x) => `<button class="mm-row" data-month="${+x.m.slice(0, 4)}-${+x.m.slice(5, 7) - 1}">
          <span class="mm-name">${mName(x.m).slice(0, 3)}</span>
          <span class="mm-bars"><i class="mm-e" style="width:${(x.e / maxM) * 100}%"></i><i class="mm-i" style="width:${(x.i / maxM) * 100}%"></i></span>
          <span class="mm-val"><span>${moneyNum(x.e)}</span><span class="${x.i - x.e >= 0 ? 'is-in' : 'is-warn'}">${x.i - x.e >= 0 ? '+' : '−'}${moneyNum(Math.abs(x.i - x.e))}</span></span>
        </button>`).join('')}</div>
        <p class="quiet legend"><i class="lg-e"></i> wydatki <i class="lg-i"></i> wpływy, po prawej wynik miesiąca</p>
      </section>

      <section class="panel">
        <h2>Gdzie zostawiasz najwięcej</h2>
        <div class="rank">${bySum.map((m, i) => `<div class="rank-row"><span class="rank-n">${i + 1}</span><span class="rank-name">${esc(m.name)}</span><span class="quiet">${m.n}×</span><span class="num strong">${moneyNum(m.sum)}</span></div>`).join('')}</div>
      </section>
    </div>

    <div class="two-col">
      <section class="panel">
        <h2>Najczęstsze zakupy</h2>
        <div class="rank">${byCount.map((m) => `<div class="rank-row"><span class="rank-name">${esc(m.name)}</span><span class="quiet">${m.n}× po ok. ${moneyNum(Math.round(m.sum / m.n))}</span><span class="num strong">${moneyNum(m.sum)}</span></div>`).join('')}</div>
      </section>
      <section class="panel">
        <h2>Największe pojedyncze wydatki</h2>
        <div class="rank">${biggest.map((t) => `<div class="rank-row"><span class="rank-name">${esc(mk(t))}<span class="quiet small"> ${fmtDay(t.date)}, ${esc(catById(t.categoryId).name)}</span></span><span class="num strong">${moneyNum(t.amount)}</span></div>`).join('')}</div>
      </section>
    </div>

    ${workSummaryHTML(per.months, I)}

    <section class="panel">
      <h2>Warto wiedzieć</h2>
      <ul class="facts">
        <li><b>${small.length} drobnych zakupów</b> poniżej 30 zł dało razem <b>${money(sum(small))}</b>, czyli ${money(Math.round(sum(small) / M))} miesięcznie.</li>
        ${subs ? `<li>Subskrypcje kosztują Cię <b>${money(Math.round(subs.sum / M))}</b> miesięcznie, w skali roku to około <b>${money(Math.round((subs.sum / M) * 12))}</b>.</li>` : ''}
        ${food ? `<li>Jedzenie (sklepy i na mieście) to <b>${money(Math.round(food / M))}</b> miesięcznie, ${money(Math.round(food / days))} dziennie.</li>` : ''}
        <li>Najwięcej codziennych wydatków robisz w <b>${wd[topWd]}</b> (${money(byWd[topWd])} w okresie, bez dużych jednorazowych).</li>
        <li>Najdroższy miesiąc to <b>${(() => { const x = [...months].sort((a, b) => b.e - a.e)[0]; return `${mName(x.m).toLowerCase()} (${money(x.e)})`; })()}</b>, najtańszy to <b>${(() => { const x = [...months].filter((a) => a.e).sort((a, b) => a.e - b.e)[0]; return x ? `${mName(x.m).toLowerCase()} (${money(x.e)})` : '—'; })()}</b>.</li>
        ${[...incCats.entries()].sort((a, b) => b[1] - a[1]).map(([id, v]) => `<li>Wpływy z kategorii <b>${esc(catById(id).name)}</b>: ${money(v)}, średnio ${money(Math.round(v / M))} miesięcznie.</li>`).join('')}
      </ul>
    </section>
  </div>`;
}

// ---------- Import z banku ----------
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoDate(d); };
const dayDiff = (a, b) => Math.abs((new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 86400000);

async function startImport(files) {
  if (!files.length) return;
  try {
    toast('Wczytuję pliki…');
    const all = new Map();
    const accounts = new Set();
    const balances = [];
    for (const f of files) {
      const res = parseBankFile(await f.arrayBuffer(), S.ownName);
      accounts.add(res.account);
      res.rows.forEach((r) => all.set(r.importId, r));
      (res.balances || []).forEach((b) => balances.push(b));
    }
    const rows = [...all.values()].filter((r) => r.kind !== 'pending');
    if (!rows.length) { toast('Brak operacji w pliku'); return; }
    const dates = rows.map((r) => r.date).sort();
    const from = dates[0], to = dates[dates.length - 1];
    const snap = await getDocs(query(userCol('transactions'), where('date', '>=', addDays(from, -3)), where('date', '<=', addDays(to, 3))));
    const existing = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const known = new Set(existing.flatMap((t) => [t.id, t.importId].filter(Boolean)));
    const manual = existing.filter((t) => !t.importId && t.type !== 'transfer');
    const used = new Set();

    const plan = { from, to, balances, accounts: [...accounts], already: 0, matched: [], groups: new Map(), transfers: [] };
    for (const r of rows.sort((a, b) => a.date.localeCompare(b.date))) {
      if (known.has(r.importId)) { plan.already++; continue; }
      if (r.kind === 'own' || r.kind === 'cash') { plan.transfers.push(r); continue; }
      const m = manual.filter((t) => !used.has(t.id) && t.type === r.type && t.amount === r.amount && dayDiff(t.date, r.date) <= 2)
        .sort((a, b) => dayDiff(a.date, r.date) - dayDiff(b.date, r.date))[0];
      if (m) { used.add(m.id); plan.matched.push({ row: r, tx: m }); continue; }
      const gk = r.type + ':' + r.key;
      let g = plan.groups.get(gk);
      if (!g) {
        const ruleCat = S.rules[r.key]?.categoryId;
        const cat = ruleCat && S.cats.some((c) => c.id === ruleCat && c.type === r.type) ? ruleCat : guessCategory(r, S.cats);
        g = { gk, key: r.key, type: r.type, name: r.merchant, rows: [], cat, include: true, fromRule: !!ruleCat };
        plan.groups.set(gk, g);
      }
      g.rows.push(r);
    }
    plan.groupList = [...plan.groups.values()].sort((a, b) => (!!a.cat - !!b.cat) || b.rows.length - a.rows.length);
    S.imp = plan;
    S.view = 'import';
    document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
    render();
    window.scrollTo({ top: 0 });
  } catch (e) {
    console.error(e);
    toast(e.message || 'Nie udało się wczytać pliku');
  }
}

function renderImport() {
  const p = S.imp;
  if (!p) return '';
  const nNew = p.groupList.reduce((s, g) => s + g.rows.length, 0);
  const missing = p.groupList.filter((g) => g.include && !g.cat).length;
  const opts = (type, sel) => `<option value="">— wybierz kategorię —</option>` + S.cats.filter((c) => c.type === type && !c.hidden)
    .map((c) => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${c.emoji} ${esc(c.name)}</option>`).join('');
  const fmtD = (d) => new Date(d + 'T12:00:00').toLocaleDateString('pl-PL');
  const sumOf = (rows) => rows.reduce((s, r) => s + r.amount, 0);
  const total = p.groupList.filter((g) => g.include).reduce((s, g) => s + g.rows.length, 0) + p.transfers.length + p.matched.length;
  return `<div class="page">
    <section class="panel">
      <div class="panel-head"><h2>Import: ${esc(p.accounts.join(', '))}</h2><button class="text-btn" id="imp-cancel">Anuluj</button></div>
      <div class="quiet" style="font-size:13px;margin-top:6px">${fmtD(p.from)} – ${fmtD(p.to)}</div>
      <div class="stats" style="grid-template-columns:repeat(2,1fr)">
        <div class="stat"><div class="k">Nowe do dodania</div><div class="v">${nNew}</div></div>
        <div class="stat"><div class="k">Pasują do Twoich wpisów</div><div class="v is-in">${p.matched.length}</div></div>
        <div class="stat"><div class="k">Przelewy własne / gotówka</div><div class="v quiet">${p.transfers.length}</div></div>
        <div class="stat"><div class="k">Już zaimportowane</div><div class="v quiet">${p.already}</div></div>
      </div>
    </section>
    ${p.groupList.length ? `<section class="panel">
      <h2>Sklepy i odbiorcy (${p.groupList.length})</h2>
      <p class="quiet" style="margin:-4px 0 10px;font-size:13px">Kategorię wybierasz raz dla całej grupy i zapamiętuje się na przyszłość. Odznacz, czego nie chcesz importować. Grupy bez kategorii są na górze.</p>
      ${p.groupList.map((g, i) => `
        <div class="imp-row ${g.include ? '' : 'off'}">
          <input type="checkbox" data-gi="${i}" ${g.include ? 'checked' : ''}>
          <div class="imp-main">
            <div class="imp-name">${esc(g.name)}</div>
            <div class="imp-meta">${g.rows.length}× · <span class="${g.type === 'income' ? 'is-in' : ''}">${g.type === 'income' ? '+' : '−'}${money(sumOf(g.rows))}</span>${g.fromRule ? ' · zapamiętane' : ''}</div>
            <select data-gc="${i}" class="imp-select ${g.cat ? '' : 'need'}">${opts(g.type, g.cat)}</select>
          </div>
        </div>`).join('')}
    </section>` : ''}
    ${p.transfers.length ? `<section class="panel">
      <h2>Przelewy własne, doładowania i gotówka</h2>
      <p class="quiet" style="margin:-4px 0 6px;font-size:13px">Zapiszą się w historii, ale <b>nie liczą się</b> do wydatków ani przychodów (np. PKO ↔ Revolut, przewalutowania, bankomat). Każdą możesz potem otworzyć i zamienić na wydatek.</p>
      <div class="quiet" style="font-size:13px">${p.transfers.length} operacji</div>
    </section>` : ''}
    <div class="imp-bar">
      <button class="btn btn-primary btn-block" id="imp-go">${missing ? `Wybierz kategorię dla ${missing} grup` : `Importuj ${total} operacji`}</button>
    </div></div>`;
}

function bindImport(v) {
  const p = S.imp;
  v.querySelector('#imp-cancel')?.addEventListener('click', () => { S.imp = null; document.querySelector('.tab[data-view="settings"]').click(); });
  v.querySelectorAll('[data-gi]').forEach((el) => el.addEventListener('change', () => { p.groupList[+el.dataset.gi].include = el.checked; render(); }));
  v.querySelectorAll('[data-gc]').forEach((el) => el.addEventListener('change', () => {
    p.groupList[+el.dataset.gc].cat = el.value || null;
    const y = window.scrollY;
    render();
    window.scrollTo({ top: y });
  }));
  v.querySelector('#imp-go')?.addEventListener('click', runImport);
}

async function runImport() {
  const p = S.imp;
  const firstMissing = p.groupList.findIndex((g) => g.include && !g.cat);
  if (firstMissing >= 0) {
    document.querySelector(`[data-gc="${firstMissing}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Wybierz kategorie albo odznacz grupy');
    return;
  }
  const ops = [];
  const base = (r) => ({ amount: r.amount, date: r.date, merchant: r.merchant, note: r.title || '', account: r.account, bank: r.bank, importId: r.importId, bankType: r.bankType, source: 'import', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  for (const g of p.groupList) {
    if (!g.include) continue;
    g.rows.forEach((r) => ops.push(['set', userDoc('transactions', r.importId), { ...base(r), type: r.type, categoryId: g.cat }]));
    if (g.key) ops.push(['set', userDoc('rules', g.key), { merchant: g.name, categoryId: g.cat }]);
  }
  p.transfers.forEach((r) => ops.push(['set', userDoc('transactions', r.importId), { ...base(r), type: 'transfer', kind: r.kind, categoryId: null, amountSign: r.type === 'income' ? '+' : '-' }]));
  for (const b of p.balances || []) {
    const id = 'acc_' + b.account.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const ex = S.assets.find((a) => a.id === id);
    if (ex && (ex.asOf || '') > b.asOf) continue;
    ops.push(['set', userDoc('assets', id), { name: b.account, emoji: b.bank === 'Revolut' ? '💳' : '🏦', kind: 'account', value: b.amount, asOf: b.asOf, bank: b.bank, auto: true, order: ex?.order ?? 0 }]);
  }
  p.matched.forEach(({ row, tx }) => ops.push(['update', userDoc('transactions', tx.id), { importId: row.importId, account: row.account, bank: row.bank, bankMerchant: row.merchant }]));
  try {
    const btn = document.querySelector('#imp-go');
    if (btn) { btn.disabled = true; btn.textContent = 'Importuję…'; }
    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      ops.slice(i, i + 400).forEach(([op, ref, data]) => (op === 'set' ? batch.set(ref, data) : batch.update(ref, data)));
      await batch.commit();
    }
    const added = ops.filter(([op, ref]) => op === 'set' && ref.path.includes('/transactions/')).length;
    S.imp = null;
    S.allLoadedAt = 0;
    loadAll();
    toast(`Zaimportowano ${added} operacji ✓`);
    document.querySelector('.tab[data-view="home"]').click();
  } catch (e) { handleDbError(e); }
}

// ---------- Eksport ----------
async function exportData() {
  try {
    toast('Przygotowuję kopię…');
    const [txs, cats, rules] = await Promise.all([getDocs(userCol('transactions')), getDocs(userCol('categories')), getDocs(userCol('rules'))]);
    const plain = (snap) => snap.docs.map((d) => {
      const o = { id: d.id, ...d.data() };
      for (const k of ['createdAt', 'updatedAt']) if (o[k]?.toDate) o[k] = o[k].toDate().toISOString();
      return o;
    });
    const data = { exportedAt: new Date().toISOString(), version: APP_VERSION, categories: plain(cats), rules: plain(rules), transactions: plain(txs) };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `finanse-kopia-${todayISO()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  } catch (e) { handleDbError(e); }
}

// ---------- PWA ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
