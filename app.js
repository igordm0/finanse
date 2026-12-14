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
import { parseBankFile, guessCategory, merchantKey } from './importer.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBreFp1ZUyvBb-KhK8VKbHpws3nHxK9DM8',
  authDomain: 'finanse-tracker-bd864.firebaseapp.com',
  projectId: 'finanse-tracker-bd864',
  storageBucket: 'finanse-tracker-bd864.firebasestorage.app',
  messagingSenderId: '22934822071',
  appId: '1:22934822071:web:db0f5d8a436cc8ed3a4132',
};

const APP_VERSION = '1.1.0';

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = initializeFirestore(fbApp, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

// ---------- Domyślne kategorie ----------
const COLORS = ['#ff6b6b', '#ffb547', '#ffd93d', '#3ddc97', '#2ec4b6', '#4f8cff', '#6a5cff', '#c77dff', '#ff7eb6', '#8b95a5'];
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
const fmtPLN = new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN' });
const money = (g) => fmtPLN.format((g || 0) / 100);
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
  if (meta.exists() && meta.data().seeded) return;
  const existing = await getDocs(userCol('categories'));
  const batch = writeBatch(db);
  if (existing.empty) {
    DEFAULT_CATS.forEach(([type, emoji, name, color], i) => {
      batch.set(doc(userCol('categories')), { type, emoji, name, color, order: i, hidden: false });
    });
  }
  batch.set(metaRef, { seeded: true, createdAt: serverTimestamp() }, { merge: true });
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
    render();
  }, handleDbError);

  // Poprzedni miesiąc do porównania
  const pd = new Date(y, m - 1, 1);
  const [pf, pt] = monthRange(pd.getFullYear(), pd.getMonth());
  getDocs(query(userCol('transactions'), where('date', '>=', pf), where('date', '<=', pt)))
    .then((snap) => { S.prevTx = snap.docs.map((d) => d.data()); render(); })
    .catch(() => { S.prevTx = []; });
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
function render() {
  if (!S.user) return;
  const label = new Date(S.month.y, S.month.m, 1).toLocaleDateString('pl-PL', { month: 'long', year: 'numeric' });
  $('#month-label').textContent = label;
  const v = $('#view');
  if (S.view === 'home') v.innerHTML = renderHome();
  else if (S.view === 'history') renderHistory(v);
  else if (S.view === 'categories') v.innerHTML = renderCategories();
  else if (S.view === 'settings') v.innerHTML = renderSettings();
  else if (S.view === 'import') v.innerHTML = renderImport();
  bindViewEvents(v);
}

function txRow(t) {
  if (t.type === 'transfer') {
    const cash = t.kind === 'cash';
    return `<button class="tx" data-tx="${t.id}" style="opacity:.6">
      <div class="ic" style="background:#8b95a522">${cash ? '💵' : '⇄'}</div>
      <div><div class="t1">${cash ? esc(t.merchant || 'Gotówka') : 'Przelew własny'}</div><div class="t2">${esc([cash ? '' : t.merchant, t.account].filter(Boolean).join(' · ')) || '&nbsp;'}</div></div>
      <div class="a muted">${t.amountSign === '+' ? '+' : '−'}${money(t.amount)}</div>
    </button>`;
  }
  const c = catById(t.categoryId);
  const sign = t.type === 'income' ? '+' : '−';
  const cls = t.type === 'income' ? 'income-c' : '';
  const sub = [t.note || t.merchant, t.source === 'applepay' ? 'Apple Pay' : '', t.account || ''].filter(Boolean).join(' · ');
  return `<button class="tx" data-tx="${t.id}">
    <div class="ic" style="background:${c.color}22">${c.emoji}</div>
    <div><div class="t1">${esc(c.name)}</div><div class="t2">${esc(sub) || '&nbsp;'}</div></div>
    <div class="a ${cls}">${sign}${money(t.amount)}</div>
  </button>`;
}

function renderHome() {
  const { exp, inc, bal } = totals(S.tx);
  const prev = totals(S.prevTx);
  const n = new Date();
  const isCurrent = S.month.y === n.getFullYear() && S.month.m === n.getMonth();
  const days = isCurrent ? n.getDate() : daysInMonth(S.month.y, S.month.m);
  let delta = '';
  if (prev.exp > 0) {
    const pct = Math.round(((exp - prev.exp) / prev.exp) * 100);
    delta = `<div class="delta ${pct > 0 ? 'up' : 'down'}">${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% vs poprzedni miesiąc (${money(prev.exp)})</div>`;
  }
  const cats = byCategory(S.tx);
  const maxSum = cats[0]?.sum || 1;
  const catHtml = cats.length ? cats.map(({ cat, sum }) => `
    <div class="bar-row">
      <div class="emoji">${cat.emoji}</div>
      <div><div class="name"><span>${esc(cat.name)}</span><span class="pct">${Math.round((sum / (exp || 1)) * 100)}%</span></div>
      <div class="bar"><i style="width:${Math.max(3, (sum / maxSum) * 100)}%;background:${cat.color}"></i></div></div>
      <div class="amt">${money(sum)}</div>
    </div>`).join('') : '<div class="muted">Brak wydatków w tym miesiącu.</div>';

  const recent = S.tx.slice(0, 6);
  return `
    <section class="card hero">
      <div class="label">Wydatki w tym miesiącu</div>
      <div class="big expense-c">${money(exp)}</div>
      ${delta}
      <div class="stats">
        <div class="stat"><div class="k">Przychody</div><div class="v income-c">${money(inc)}</div></div>
        <div class="stat"><div class="k">Bilans</div><div class="v ${bal >= 0 ? 'income-c' : 'expense-c'}">${money(bal)}</div></div>
        <div class="stat"><div class="k">Średnio / dzień</div><div class="v">${money(Math.round(exp / days))}</div></div>
      </div>
    </section>
    <section class="card"><h3>Na co idą pieniądze</h3>${catHtml}</section>
    <section class="card">
      <div class="section-title"><h3>Ostatnie</h3>${S.tx.length > 6 ? '<button class="link-btn" data-goto="history">Wszystkie →</button>' : ''}</div>
      ${recent.length ? `<div class="tx-list" style="margin-top:8px">${recent.map(txRow).join('')}</div>`
        : '<div class="empty"><div class="e">🧾</div>Nic tu jeszcze nie ma.<br>Dodaj pierwszy wydatek przyciskiem <b>+</b></div>'}
    </section>`;
}

function renderHistory(v) {
  const ids = [...new Set(S.tx.filter((t) => t.type !== 'transfer').map((t) => t.categoryId))];
  const usedCats = ids.map(catById);
  v.innerHTML = `
    <input class="search" id="h-search" placeholder="🔍 Szukaj w notatkach i sklepach…" value="${esc(S.filter.q)}">
    <div class="chips">
      ${[['all', 'Wszystko'], ['expense', 'Wydatki'], ['income', 'Przychody'], ['transfer', 'Przelewy własne']].map(([k, l]) =>
        `<button class="chip ${S.filter.type === k ? 'active' : ''}" data-ftype="${k}">${l}</button>`).join('')}
    </div>
    ${ids.length > 1 ? `<div class="chips">
      <button class="chip ${!S.filter.cat ? 'active' : ''}" data-fcat="">Wszystkie kategorie</button>
      ${ids.map((id, i) => `<button class="chip ${S.filter.cat === id ? 'active' : ''}" data-fcat="${id}">${usedCats[i].emoji} ${esc(usedCats[i].name)}</button>`).join('')}
    </div>` : ''}
    <div id="h-list"></div>`;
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
    box.innerHTML = '<div class="empty"><div class="e">🔎</div>Brak transakcji.</div>';
    return;
  }
  const { exp, inc } = totals(list);
  let html = `<div class="card" style="display:flex;justify-content:space-around;padding:12px">
    <div><div class="muted" style="font-size:12px">Wydatki</div><b class="expense-c">${money(exp)}</b></div>
    <div><div class="muted" style="font-size:12px">Przychody</div><b class="income-c">${money(inc)}</b></div>
    <div><div class="muted" style="font-size:12px">Pozycji</div><b>${list.length}</b></div></div><div class="tx-list">`;
  let lastDate = null;
  for (const t of list) {
    if (t.date !== lastDate) {
      lastDate = t.date;
      const dayExp = list.filter((x) => x.date === t.date && x.type === 'expense').reduce((s, x) => s + x.amount, 0);
      const d = new Date(t.date + 'T12:00:00');
      const dl = t.date === todayISO() ? 'Dziś' : d.toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
      html += `<div class="day-head"><span>${dl}</span><span>${dayExp ? '−' + money(dayExp) : ''}</span></div>`;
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
    return `<section class="card">
      <div class="section-title"><h3>${title}</h3><button class="link-btn" data-newcat="${type}">+ Dodaj</button></div>
      <div style="margin-top:6px">${list.map((c) => `
        <button class="cat-item" data-cat="${c.id}">
          <div class="ic" style="background:${c.color}22">${c.emoji}</div>
          <div>${esc(c.name)}</div>
          <div class="sum">${sums.get(c.id) ? money(sums.get(c.id)) : ''}</div>
        </button>`).join('')}</div></section>`;
  };
  const hidden = S.cats.filter((c) => c.hidden);
  return block('expense', 'Kategorie wydatków') + block('income', 'Kategorie przychodów') +
    (hidden.length ? `<section class="card"><h3>Ukryte</h3>${hidden.map((c) => `
      <button class="cat-item" data-cat="${c.id}" style="opacity:.55">
        <div class="ic" style="background:${c.color}22">${c.emoji}</div><div>${esc(c.name)}</div><div class="sum">przywróć</div>
      </button>`).join('')}</section>` : '');
}

function renderSettings() {
  const base = location.origin + location.pathname;
  return `
    <section class="card">
      <h3>Konto</h3>
      <div class="set-row"><div><div>${esc(S.user.displayName || 'Użytkownik')}</div><div class="d">${esc(S.user.email)}</div></div>
        <button class="btn" id="btn-logout">Wyloguj</button></div>
    </section>
    <section class="card">
      <h3>Apple Pay → automatyczne dodawanie</h3>
      <p class="muted" style="margin:0 0 10px;font-size:14px">Skróty iOS → Automatyzacja → <b>Transakcja</b> (Wallet) → akcja <b>Otwórz URL</b> z adresem:</p>
      <div class="code">${esc(base)}?amount=<b>[Kwota]</b>&amp;merchant=<b>[Sprzedawca]</b></div>
      <p class="muted" style="margin:10px 0 0;font-size:13px">Po płatności aplikacja otworzy się z wpisaną kwotą i sklepem. Kategoria dla danego sklepu zapamiętuje się automatycznie, więc za drugim razem wystarczy kliknąć <b>Zapisz</b>.</p>
    </section>
    <section class="card">
      <h3>Import z banku (CSV)</h3>
      <p class="muted" style="margin:0 0 10px;font-size:14px">Wgraj historię operacji z PKO lub Revoluta (możesz kilka plików naraz). Aplikacja pominie to, co już wpisałeś ręcznie albo zaimportowałeś wcześniej, i pokaże tylko brakujące transakcje.</p>
      <label class="field" style="margin-bottom:10px"><span>Twoje imię i nazwisko (do wykrywania przelewów między własnymi kontami)</span>
        <input type="text" id="own-name" value="${esc(S.ownName)}" placeholder="Imię Nazwisko"></label>
      <button class="btn btn-primary btn-block" id="btn-import">📥 Wybierz pliki CSV</button>
      <input type="file" id="import-file" accept=".csv,text/csv" multiple hidden>
    </section>
    <section class="card">
      <h3>Dane</h3>
      <div class="set-row"><div><div>Kopia zapasowa</div><div class="d">Pobierz wszystkie dane jako plik JSON</div></div>
        <button class="btn" id="btn-export">Eksport</button></div>
      <div class="set-row"><div><div>Wersja</div><div class="d">Etap 1 · ${APP_VERSION}</div></div></div>
    </section>`;
}

function bindViewEvents(v) {
  v.querySelectorAll('[data-tx]').forEach((b) => b.addEventListener('click', () => openTxSheet({ tx: S.tx.find((t) => t.id === b.dataset.tx) })));
  v.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => document.querySelector(`.tab[data-view="${b.dataset.goto}"]`).click()));
  v.querySelectorAll('[data-ftype]').forEach((b) => b.addEventListener('click', () => { S.filter.type = b.dataset.ftype; render(); }));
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

// ---------- Import z banku ----------
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoDate(d); };
const dayDiff = (a, b) => Math.abs((new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 86400000);

async function startImport(files) {
  if (!files.length) return;
  try {
    toast('Wczytuję pliki…');
    const all = new Map();
    const accounts = new Set();
    for (const f of files) {
      const res = parseBankFile(await f.arrayBuffer(), S.ownName);
      accounts.add(res.account);
      res.rows.forEach((r) => all.set(r.importId, r));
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

    const plan = { from, to, accounts: [...accounts], already: 0, matched: [], groups: new Map(), transfers: [] };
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
  return `
    <section class="card">
      <div class="section-title"><h3>Import: ${esc(p.accounts.join(', '))}</h3><button class="link-btn" id="imp-cancel">Anuluj</button></div>
      <div class="muted" style="font-size:13px;margin-top:6px">${fmtD(p.from)} – ${fmtD(p.to)}</div>
      <div class="stats" style="grid-template-columns:repeat(2,1fr)">
        <div class="stat"><div class="k">Nowe do dodania</div><div class="v">${nNew}</div></div>
        <div class="stat"><div class="k">Pasują do Twoich wpisów</div><div class="v income-c">${p.matched.length}</div></div>
        <div class="stat"><div class="k">Przelewy własne / gotówka</div><div class="v muted">${p.transfers.length}</div></div>
        <div class="stat"><div class="k">Już zaimportowane</div><div class="v muted">${p.already}</div></div>
      </div>
    </section>
    ${p.groupList.length ? `<section class="card">
      <h3>Sklepy i odbiorcy (${p.groupList.length})</h3>
      <p class="muted" style="margin:-4px 0 10px;font-size:13px">Kategorię wybierasz raz dla całej grupy i zapamiętuje się na przyszłość. Odznacz, czego nie chcesz importować. Grupy bez kategorii są na górze.</p>
      ${p.groupList.map((g, i) => `
        <div class="imp-row ${g.include ? '' : 'off'}">
          <input type="checkbox" data-gi="${i}" ${g.include ? 'checked' : ''}>
          <div class="imp-main">
            <div class="imp-name">${esc(g.name)}</div>
            <div class="imp-meta">${g.rows.length}× · <span class="${g.type === 'income' ? 'income-c' : ''}">${g.type === 'income' ? '+' : '−'}${money(sumOf(g.rows))}</span>${g.fromRule ? ' · zapamiętane' : ''}</div>
            <select data-gc="${i}" class="imp-select ${g.cat ? '' : 'need'}">${opts(g.type, g.cat)}</select>
          </div>
        </div>`).join('')}
    </section>` : ''}
    ${p.transfers.length ? `<section class="card">
      <h3>Przelewy własne, doładowania i gotówka</h3>
      <p class="muted" style="margin:-4px 0 6px;font-size:13px">Zapiszą się w historii, ale <b>nie liczą się</b> do wydatków ani przychodów (np. PKO ↔ Revolut, przewalutowania, bankomat). Każdą możesz potem otworzyć i zamienić na wydatek.</p>
      <div class="muted" style="font-size:13px">${p.transfers.length} operacji</div>
    </section>` : ''}
    <div class="imp-bar">
      <button class="btn btn-primary btn-block" id="imp-go">${missing ? `Wybierz kategorię dla ${missing} grup` : `Importuj ${total} operacji`}</button>
    </div>`;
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
