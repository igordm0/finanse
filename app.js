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

const APP_VERSION = '1.5.0';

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
  fcMode: 'real',
  dailyBudget: 190000,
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
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2200);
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
  S.unsub.push(onSnapshot(userCol('recurring'), (snap) => {
    S.recurring = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (S.view === 'home' || S.view === 'summary') render();
  }, handleDbError));
  S.unsub.push(onSnapshot(userCol('assets'), (snap) => {
    S.assets = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    loadPrices();
    if (S.view === 'home') render();
  }, handleDbError));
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
  if (meta.exists() && meta.data().dailyBudget) S.dailyBudget = meta.data().dailyBudget;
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
  const tag = t.source === 'applepay' ? 'Apple Pay' : (t.account || '');
  return `<button class="tx" data-tx="${t.id}">
    <span class="tx-ic" style="--c:${c.color}">${c.emoji}</span>
    <span class="tx-body"><span class="tx-title">${esc(prettyName(title))}</span><span class="tx-sub">${esc(sub)}</span></span>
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
        <div><dt>Zostało</dt><dd class="${bal >= 0 ? 'is-in' : 'is-warn'}">${bal < 0 ? '−' : ''}${moneyNum(Math.abs(bal))}</dd></div>
        <div><dt>Dziennie</dt><dd>${moneyNum(Math.round(exp / days))}</dd></div>
      </dl>
    </section>

    <section class="panel panel-cats">
      <h2>Na co poszło</h2>
      ${cats.length ? `<div class="strip">${strip}</div><div class="cat-rows">${catRows}</div>`
        : '<p class="quiet">W tym miesiącu nie ma jeszcze wydatków. Dodaj pierwszy przyciskiem „Dodaj”.</p>'}
    </section>
    </div><div class="home-col">
    ${assetsHTML()}
    <section class="panel panel-trend">
      <h2>Ostatnie 12 miesięcy</h2>
      ${trendHTML()}
    </section>

    <section class="panel panel-recent">
      <div class="panel-head"><h2>Ostatnie operacje</h2>${S.tx.length > 8 ? '<button class="text-btn" data-goto="history">Cała historia</button>' : ''}</div>
      ${recent.length ? `<div class="tx-list">${recent.map(txRow).join('')}</div>`
        : '<p class="quiet">Brak operacji w tym miesiącu.</p>'}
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
  v.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => document.querySelector(`.tab[data-view="${b.dataset.goto}"]`).click()));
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
  v.querySelectorAll('[data-asset]').forEach((b) => b.addEventListener('click', () => openAssetSheet(S.assets.find((a) => a.id === b.dataset.asset))));
  v.querySelectorAll('[data-rec]').forEach((b) => b.addEventListener('click', () => openRecSheet(S.recurring.find((r) => r.id === b.dataset.rec))));
  v.querySelectorAll('[data-fcmode]').forEach((b) => b.addEventListener('click', () => { S.fcMode = b.dataset.fcmode; render(); }));
  v.querySelector('#daily-budget')?.addEventListener('change', (e) => {
    S.dailyBudget = parseAmount(e.target.value) || S.dailyBudget;
    setDoc(userDoc('meta', 'settings'), { dailyBudget: S.dailyBudget }, { merge: true }).catch(handleDbError);
    render();
  });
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
  TX.cat = tx?.categoryId || null;
  if (!tx && TX.merchant) TX.cat = S.rules[merchantKey(TX.merchant)]?.categoryId || null;
  $('#tx-amount').value = tx ? (tx.amount / 100).toFixed(2).replace('.', ',')
    : prefill?.amount ? (parseAmount(prefill.amount) / 100).toFixed(2).replace('.', ',') : '';
  $('#tx-date').value = tx?.date || todayISO();
  $('#tx-note').value = tx?.note || '';
  const hint = $('#tx-merchant-hint');
  hint.textContent = TX.merchant ? `📍 ${TX.merchant}` + (prefill ? ' · z Apple Pay' : '') : '';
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

function assetsHTML() {
  const list = [...S.assets].sort(assetSort);
  const debts = debtsList();
  const debtSum = debts.reduce((s, d) => s + d.value, 0);
  const total = list.reduce((s, a) => s + (assetValue(a) || 0), 0) - debtSum;
  const row = (a) => `<button class="asset-row" data-asset="${a.id}">
      <span class="asset-ic">${a.emoji || '💰'}</span>
      <span class="tx-body"><span class="tx-title">${esc(a.name)}</span><span class="tx-sub">${a.coin ? `${String(a.units).replace('.', ',')} ${esc(a.symbol || '')}${S.prices[a.coin] ? `, kurs ${moneyNum(Math.round(S.prices[a.coin] * 100))} zł` : ''}` : assetValue(a) == null ? 'Kliknij, żeby wpisać wartość' : a.auto ? `saldo z wyciągu, ${fmtDay(a.asOf)}` : a.asOf ? `wpisane ${fmtDay(a.asOf)}` : ''}</span></span>
      <span class="asset-val ${assetValue(a) == null ? 'is-empty' : ''}">${assetValue(a) == null ? '—' : moneyNum(assetValue(a))}</span>
    </button>`;
  const accounts = list.filter((a) => a.kind === 'account');
  const inv = list.filter((a) => a.kind !== 'account');
  const sumOf = (l) => l.reduce((s, a) => s + (assetValue(a) || 0), 0);
  return `<section class="panel panel-assets">
    <div class="panel-head"><h2>Majątek${debts.length ? ' netto' : ''}</h2><button class="text-btn" data-newasset>Dodaj</button></div>
    <p class="assets-total">${splitMoney(total)}<span class="cur">zł</span></p>
    ${accounts.length ? `<div class="asset-group"><p class="asset-group-head"><span>Konta</span><span>${moneyNum(sumOf(accounts))}</span></p>${accounts.map(row).join('')}</div>` : ''}
    ${inv.length ? `<div class="asset-group"><p class="asset-group-head"><span>Inwestycje</span><span>${moneyNum(sumOf(inv))}</span></p>${inv.map(row).join('')}</div>` : ''}
    ${debts.length ? `<div class="asset-group"><p class="asset-group-head"><span>Do spłaty</span><span class="is-warn">−${moneyNum(debtSum)}</span></p>${debts.map((d) => `<button class="asset-row" data-rec="${d.id}">
      <span class="asset-ic">${d.emoji || '📱'}</span>
      <span class="tx-body"><span class="tx-title">${esc(d.name)}</span><span class="tx-sub">zostało ${d.left} × ${moneyNum(d.per)} zł, do ${MONTH_GEN[+d.endsOn.slice(5) - 1]} ${d.endsOn.slice(0, 4)}</span></span>
      <span class="asset-val is-warn">−${moneyNum(d.value)}</span></button>`).join('')}</div>` : ''}
    ${!list.length ? '<p class="quiet">Zaimportuj wyciąg, żeby zobaczyć salda kont, albo dodaj pozycję ręcznie.</p>' : ''}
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
    if (ASSET.editing) await updateDoc(userDoc('assets', ASSET.editing.id), data);
    else await addDoc(userCol('assets'), { ...data, order: S.assets.length, auto: false });
    toast('Zapisano');
  } catch (e) { handleDbError(e); }
});
$('#asset-delete').addEventListener('click', async () => {
  if (!ASSET.editing || !confirm(`Usunąć „${ASSET.editing.name}” z majątku?`)) return;
  hideSheets();
  try { await deleteDoc(userDoc('assets', ASSET.editing.id)); toast('Usunięto'); } catch (e) { handleDbError(e); }
});

// ---------- Koszty stałe i prognoza ----------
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

function debtsList() {
  return S.recurring.filter((r) => r.debt && r.endsOn).map((r) => ({ r, left: monthsLeft(r.endsOn) })).filter((x) => x.left > 0)
    .map((x) => ({ id: x.r.id, name: x.r.name, emoji: x.r.emoji, left: x.left, value: x.left * x.r.amount, per: x.r.amount, endsOn: x.r.endsOn }));
}

function variableAverages() {
  const n = new Date();
  const months = [];
  for (let i = 6; i >= 1; i--) months.push(ym(new Date(n.getFullYear(), n.getMonth() - i, 1)));
  const set = new Set(months);
  const matches = S.recurring.map((r) => r.match).filter(Boolean);
  const isFixed = (t) => matches.some((m) => merchantKey(t.merchant || '').includes(m));
  const exp = (S.all || []).filter((t) => t.type === 'expense' && set.has(t.date.slice(0, 7)) && !isFixed(t) && t.amount <= 100000);
  const byCat = new Map();
  exp.forEach((t) => byCat.set(t.categoryId, (byCat.get(t.categoryId) || 0) + t.amount));
  const rows = [...byCat.entries()].map(([id, s]) => ({ cat: catById(id), id, avg: Math.round(s / 6) })).filter((r) => r.avg >= 500).sort((a, b) => b.avg - a.avg);
  const inc = (S.all || []).filter((t) => t.type === 'income' && set.has(t.date.slice(0, 7)));
  return { months, rows, total: rows.reduce((s, r) => s + r.avg, 0), income: Math.round(inc.reduce((s, t) => s + t.amount, 0) / 6) };
}

function cashNow() {
  return S.assets.filter((a) => a.kind === 'account').reduce((s, a) => s + (a.value || 0), 0);
}

function forecastHTML() {
  const n = new Date();
  const nextYm = ym(new Date(n.getFullYear(), n.getMonth() + 1, 1));
  const expRec = S.recurring.filter((r) => !isIncome(r) && (r.every || 0) > 0).sort((a, b) => recMonthly(b) - recMonthly(a));
  const incRec = S.recurring.filter((r) => isIncome(r) && (r.every || 0) > 0).sort((a, b) => b.amount - a.amount);
  const oneOff = S.recurring.filter((r) => !r.every).sort((a, b) => (a.startsOn || '').localeCompare(b.startsOn || ''));
  const v = variableAverages();
  const plan = S.fcMode === 'plan';
  const daily = plan ? S.dailyBudget : v.total;
  const fixedNext = expRec.filter((r) => recActive(r, nextYm)).reduce((s, r) => s + recMonthly(r), 0);
  const incomeFor = (m) => incRec.length ? incRec.filter((r) => recActive(r, m)).reduce((s, r) => s + recMonthly(r), 0) : v.income;
  const months = [];
  for (let i = 1; i <= 12; i++) months.push(ym(new Date(n.getFullYear(), n.getMonth() + i, 1)));
  let cash = cashNow();
  const rows = months.map((m) => {
    const fixed = expRec.filter((r) => recActive(r, m)).reduce((s, r) => s + recMonthly(r), 0);
    const once = oneOff.filter((r) => r.startsOn === m).reduce((s, r) => s + r.amount, 0);
    const inc = incomeFor(m);
    const out = fixed + once + daily;
    cash += inc - out;
    return { m, fixed, once, inc, out, res: inc - out, cash };
  });
  const sub = (r) => {
    const parts = [];
    if (r.every === 12) parts.push(`${moneyNum(r.amount)} zł raz w roku`);
    if (r.startsOn && r.every) parts.push(`od ${ymGen(r.startsOn)}`);
    if (r.endsOn) parts.push(r.debt ? `do ${ymGen(r.endsOn)} (zostało ${monthsLeft(r.endsOn)})` : `do ${ymGen(r.endsOn)}`);
    if (r.approx) parts.push('kwota orientacyjna');
    if (r.note) parts.push(r.note);
    return parts.join(', ') || (isIncome(r) ? 'co miesiąc' : 'bez końca');
  };
  const recRow = (r, val) => `<button class="fc-row" data-rec="${r.id}">
      <span class="asset-ic">${r.emoji || '📌'}</span>
      <span class="tx-body"><span class="tx-title">${esc(r.name)}</span><span class="tx-sub">${esc(sub(r))}</span></span>
      <span class="num strong ${isIncome(r) ? 'is-in' : ''}">${val}</span></button>`;
  const incNext = incomeFor(nextYm);
  const minCash = Math.min(...rows.map((r) => r.cash));
  const minRow = rows.find((r) => r.cash === minCash);

  return `<section class="panel panel-forecast">
    <div class="panel-head"><h2>Plan na kolejne miesiące</h2><button class="text-btn" data-newrec>Dodaj pozycję</button></div>
    <div class="chips">
      <button class="chip ${!plan ? 'is-on' : ''}" data-fcmode="real">Wydaję jak dotąd (${moneyNum(v.total)} zł codziennych)</button>
      <button class="chip ${plan ? 'is-on' : ''}" data-fcmode="plan">Trzymam się limitu (${moneyNum(S.dailyBudget)} zł)</button>
    </div>
    ${plan ? `<label class="field inline-field"><span>Limit na codzienne wydatki (jedzenie, przyjemności, wszystko poza stałymi), zł miesięcznie</span><input type="text" id="daily-budget" inputmode="decimal" value="${(S.dailyBudget / 100).toFixed(0)}"></label>` : ''}

    <div class="fc-totals">
      <div><p class="quiet">Wpływy</p><p class="fc-num is-in">${moneyNum(incNext)}</p></div>
      <div class="fc-plus">−</div>
      <div><p class="quiet">Stałe</p><p class="fc-num">${moneyNum(fixedNext)}</p></div>
      <div class="fc-plus">−</div>
      <div><p class="quiet">Codzienne</p><p class="fc-num">${moneyNum(daily)}</p></div>
      <div class="fc-plus">=</div>
      <div><p class="quiet">Zostaje co miesiąc</p><p class="fc-num fc-strong ${incNext - fixedNext - daily < 0 ? 'is-warn' : ''}">${incNext - fixedNext - daily < 0 ? '−' : ''}${moneyNum(Math.abs(incNext - fixedNext - daily))}<span class="cur">zł</span></p></div>
    </div>
    <p class="quiet small">Dla miesiąca: ${ymLabel(nextYm)}, bez wydatków jednorazowych.</p>

    <h3 class="sub-h">Gotówka na kontach, miesiąc po miesiącu</h3>
    <div class="fc-table">
      <div class="fc-tr fc-th"><span>Miesiąc</span><span>Wpływy</span><span>Wydatki</span><span class="hide-s">w tym jednorazowe</span><span>Wynik</span><span>Gotówka</span></div>
      ${rows.map((r) => `<div class="fc-tr ${r.once ? 'has-once' : ''}"><span>${MONTH_NOM[+r.m.slice(5) - 1]} ${r.m.slice(0, 4)}</span>
        <span class="num is-in">${moneyNum(r.inc)}</span>
        <span class="num">${moneyNum(r.out)}</span>
        <span class="num hide-s ${r.once ? 'is-ochre' : 'quiet'}">${r.once ? moneyNum(r.once) : '—'}</span>
        <span class="num ${r.res >= 0 ? 'is-in' : 'is-warn'}">${r.res >= 0 ? '+' : '−'}${moneyNum(Math.abs(r.res))}</span>
        <span class="num strong ${r.cash < 0 ? 'is-warn' : ''}">${r.cash < 0 ? '−' : ''}${moneyNum(Math.abs(r.cash))}</span></div>`).join('')}
    </div>
    <p class="quiet small">Start: ${money(cashNow())} na kontach dziś. Najniższy stan: ${money(minCash)} (${ymLabel(minRow.m)}). Inwestycje (XTB, BTC, skiny) nie są tu liczone.</p>

    <div class="two-col fc-cols">
      <div>
        <h3 class="sub-h">Wpływy (plan)</h3>
        <div class="fc-list">${incRec.map((r) => recRow(r, '+' + moneyNum(recMonthly(r)))).join('') || `<p class="quiet">Brak planu wpływów, liczę średnią z 6 miesięcy (${moneyNum(v.income)} zł).</p>`}</div>
        <h3 class="sub-h">Koszty stałe</h3>
        <div class="fc-list">${expRec.map((r) => recRow(r, moneyNum(recMonthly(r)))).join('') || '<p class="quiet">Brak.</p>'}</div>
        <h3 class="sub-h">Wydatki jednorazowe</h3>
        <div class="fc-list">${oneOff.map((r) => recRow({ ...r, note: ymLabel(r.startsOn || nextYm) + (r.note ? ', ' + r.note : '') }, moneyNum(r.amount))).join('') || '<p class="quiet">Brak zaplanowanych.</p>'}</div>
      </div>
      <div>
        <h3 class="sub-h">Codzienne wydatki, średnio z ${ymGen(v.months[0]).split(' ')[0]}–${ymGen(v.months[5])}</h3>
        <div class="fc-list">${v.rows.map((r) => `<div class="fc-row is-static">
          <span class="asset-ic" style="background:color-mix(in srgb, ${r.cat.color} 20%, transparent)">${r.cat.emoji}</span>
          <span class="tx-body"><span class="tx-title">${esc(r.cat.name)}</span></span>
          <span class="num strong">${moneyNum(r.avg)}</span></div>`).join('')}
          <div class="fc-row is-static fc-sum"><span></span><span class="tx-title">Razem</span><span class="num strong">${moneyNum(v.total)}</span></div></div>
        <p class="quiet small">Bez kosztów stałych i zakupów powyżej 1000 zł.</p>
      </div>
    </div>
  </section>`;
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

// ---------- Kurs krypto (CoinGecko) ----------
async function loadPrices() {
  const coins = [...new Set(S.assets.filter((a) => a.coin).map((a) => a.coin))];
  if (!coins.length || (S.pricesAt && Date.now() - S.pricesAt < 10 * 60000)) return;
  try {
    const r = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${coins.join(',')}&vs_currencies=pln`);
    const j = await r.json();
    coins.forEach((c) => { if (j[c]?.pln) S.prices[c] = j[c].pln; });
    S.pricesAt = Date.now();
    if (S.view === 'home' || S.view === 'summary') render();
  } catch { /* brak sieci: zostaje ostatnia zapisana wartość */ }
}
const assetValue = (a) => (a.coin && S.prices[a.coin] ? Math.round(a.units * S.prices[a.coin] * 100) : a.value);

// ---------- Podsumowanie ----------
async function loadAll() {
  const snap = await getDocs(userCol('transactions'));
  S.all = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  S.allLoadedAt = Date.now();
  if (S.view === 'summary') render();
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

    ${forecastHTML()}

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
