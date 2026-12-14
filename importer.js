// ===== Import wyciągów CSV z banków =====

// --- normalizacja nazw sklepów (wspólna dla Apple Pay i banków) ---
const STOP = new Set(['sa', 'sc', 'sp', 'oo', 'jmp', 'sklep', 'nr', 'pending', 'eu', 'com', 'pl', 'www', 'ul', 'spolka', 'akcyjna', 'z', 'ograniczona', 'odpowiedzialnoscia', 'gmbh', 'ltd', 'inc']);
const BRANDS = ['youtube', 'disney', 'anthropic', 'amazon prime', 'csgofloat', 'csfloat', 'uber eats', 'uber one', 'glovo prime', 'biedronka', 'lidl', 'zabka', 'mcdonalds', 'kfc', 'glovo', 'bolt', 'carrefour', 'rossmann', 'hebe', 'orlen', 'apple', 'intercity', 'amazon', 'allegro', 'revolut', 'spotify', 'netflix', 'steam', 'playstation', 'zalando', 'xkom', 'mediaexpert', 'inpost', 'ticketmaster', 'betclic', 'uber'];

const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l');

export function merchantKey(name) {
  const base = plain(name).replace(/x-kom/g, 'xkom').replace(/media expert/g, 'mediaexpert').replace(/\bamzn\b/g, 'amazon').replace(/[^a-z0-9]+/g, ' ').trim();
  const tokens = base.split(' ').filter((t) => t.length > 1 && !/\d/.test(t) && !STOP.has(t));
  const joined = ' ' + tokens.join(' ') + ' ';
  for (const b of BRANDS) if (joined.includes(' ' + b + ' ') || tokens.some((t) => t.startsWith(b) && !b.includes(' '))) return b;
  return tokens.slice(0, 3).join(' ').slice(0, 80);
}

// --- automatyczne kategorie po słowach kluczowych (nazwy domyślnych kategorii) ---
const GUESS = [
  ['Subskrypcje', ['apple', 'netflix', 'spotify', 'youtube', 'uber one', 'glovo prime', 'disney', 'hbo', 'chatgpt', 'openai', 'icloud', 'anthropic', 'claude', 'google', 'xbox', 'ps plus', 'amazon prime']],
  ['Jedzenie na mieście', ['mcdonalds', 'kfc', 'burger', 'pizz', 'kebab', 'glovo', 'uber eats', 'pyszne', 'restaur', 'rozmaryn', 'bar ', 'kawiar', 'starbucks', 'costa', 'sushi', 'dagrasso', 'grota']],
  ['Zakupy spożywcze', ['lidl', 'biedronka', 'zabka', 'carrefour', 'spolem', 'netto', 'dino', 'stokrotka', 'kaufland', 'auchan', 'piekarni', 'aldi', 'lewiatan', 'delikates', 'przepiorka']],
  ['Transport i paliwo', ['orlen', 'shell', 'circle k', 'moya', 'amic', 'bolt', 'uber', 'intercity', 'pkp', 'jakdojade', 'mpk', 'parking', 'flixbus', 'koleje']],
  ['Gry i rozrywka', ['csfloat', 'csgofloat', 'cs money', 'tradeit', 'casehug', 'skinport', 'instant gaming', 'xsolla', 'goodgame', 'eneba', 'g2a', 'steam', 'playstation', 'riot', 'epic games', 'ticketmaster', 'kino', 'multikino', 'helios', 'cinema', 'legia', 'bilet', 'stage24']],
  ['Higiena i kosmetyki', ['rossmann', 'hebe', 'barber', 'fryz', 'douglas', 'notino']],
  ['Zdrowie', ['apteka', 'dent', 'stomatolog', 'lux med', 'medicover', 'orto']],
  ['Ubrania', ['uniqlo', 'zalando', 'modivo', 'reserved', 'sinsay', 'cropp', 'house', 'h m', 'pepco', 'eobuwie', 'answear']],
  ['Prezenty', ['prezent', 'siepomaga', 'voucher']],
  ['Inne', ['oplata']],
];

export function guessCategory(row, cats) {
  const byName = (n) => cats.find((c) => !c.hidden && c.type === row.type && c.name === n)?.id || null;
  if (row.type === 'income') {
    if (/wynagrodzenie|wyplata|pensja/i.test(plain(row.title))) return byName('Wypłata');
    if (/^zwrot|refund/i.test(row.bankType)) return byName('Zwroty i sprzedaż');
    return null;
  }
  const hay = ' ' + plain(`${row.merchant} ${row.title}`).replace(/[^a-z0-9]+/g, ' ') + ' ';
  for (const [name, keys] of GUESS) if (keys.some((k) => hay.includes(k))) return byName(name);
  return null;
}

// --- czyszczenie tytułów przelewów z szumu bankowego ---
export function cleanNote(t) {
  let s = String(t || '')
    .replace(/\s*OD:\s*\d+\s*DO:\s*\S+/gi, '')
    .replace(/\b(MOBILE TRANSFER|PRZELEW NA TELEFON|PRZELEW ŚRODKÓW|PRZELEW IKO NA NUMER RACHUNKU|PRZELEW WYCHODZĄCY|PRZELEW PRZYCHODZĄCY)\b/gi, '')
    .replace(/\b\d{3,}\*+\d+\b\.?/g, '')
    .replace(/\b\d{9,}\b/g, '')
    .replace(/\s{2,}/g, ' ').replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, '').trim();
  return s.length < 2 ? '' : s;
}

// --- CSV ---
export function decodeFile(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1250').decode(buf); }
}

export function parseCSV(text, sep = ',') {
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

function hash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

// --- PKO BP ---
export function detectBank(rows) {
  const h = (rows[0] || []).map((x) => x.trim());
  if (h[0] === 'Data operacji' && h[1] === 'Data waluty' && h[2] === 'Typ transakcji') return 'pko';
  if (h.includes('Type') && h.includes('Started Date') && h.includes('Description') && h.includes('Amount') && h.includes('State')) return 'revolut';
  return null;
}

export function parsePKO(rows, ownName = '') {
  const own = plain(ownName).replace(/[^a-z ]/g, ' ').split(' ').filter((t) => t.length > 2);
  const isOwn = (name) => own.length >= 2 && own.every((t) => plain(name).includes(t));
  const seen = new Map();
  const out = [];
  const cards = new Map();
  for (const r of rows.slice(1)) {
    const c = r.slice(6).find((x) => x.startsWith('Numer karty:'));
    if (c) { const last = c.replace(/\D/g, '').slice(-4); cards.set(last, (cards.get(last) || 0) + 1); }
  }
  const card = [...cards.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const account = card ? `PKO •${card}` : 'PKO BP';
  for (const r of rows.slice(1)) {
    const [dOp, dVal, bankType, amountStr, currency] = r;
    const desc = r.slice(6).map((x) => x.trim()).filter(Boolean);
    const field = (prefix) => desc.find((x) => x.startsWith(prefix))?.slice(prefix.length).trim() || '';
    const amountNum = parseFloat(String(amountStr).replace(',', '.'));
    if (!Number.isFinite(amountNum) || amountNum === 0) continue;

    const addr = field('Lokalizacja:');
    let merchant = (addr.match(/Adres:\s*(.*?)(?:\s+Miasto:|$)/) || [])[1]?.trim() || '';
    const counterparty = field('Nazwa odbiorcy:') || field('Nazwa nadawcy:');
    if (!merchant) merchant = counterparty;
    const title = field('Tytuł:');
    if (!merchant) merchant = desc[0] || bankType;
    if (/^ul\.?\s/i.test(merchant) && /wypłata|bankomat/i.test(bankType)) merchant = 'Bankomat';

    const execDate = field('Data wykonania operacji:').slice(0, 10);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(execDate) ? execDate : (dOp || dVal);
    const type = amountNum < 0 ? 'expense' : 'income';
    const t = plain(bankType);

    let kind = 'normal';
    if (t === 'blokada') kind = 'pending';
    else if (/bankomat|wplatomat|wplata gotowki/.test(t)) kind = 'cash';
    else if (/^revolut\*/i.test(merchant) || isOwn(counterparty) || (/revolut bank/i.test(counterparty) && isOwn(title))) kind = 'own';

    const raw = [dOp, dVal, bankType, amountStr, ...desc].join('|');
    const n = (seen.get(raw) || 0) + 1;
    seen.set(raw, n);
    out.push({
      importId: 'pko_' + hash(raw + '#' + n),
      bank: 'PKO BP',
      account,
      date,
      amount: Math.round(Math.abs(amountNum) * 100),
      currency: currency || 'PLN',
      type,
      kind,
      bankType,
      merchant: kind === 'cash' ? (type === 'expense' ? 'Wypłata gotówki' : 'Wpłata gotówki') : merchant,
      title: /^[\d\sA-Z]{12,}$/.test(title) ? '' : cleanNote(title),
      key: kind === 'cash' ? 'gotowka' : merchantKey(merchant) || merchantKey(bankType),
    });
  }
  return out;
}

// --- Revolut ---
export function parseRevolut(rows, ownName = '') {
  const h = rows[0].map((x) => x.trim());
  const col = (name) => h.indexOf(name);
  const I = { type: col('Type'), started: col('Started Date'), completed: col('Completed Date'), desc: col('Description'), amount: col('Amount'), fee: col('Fee'), cur: col('Currency'), state: col('State') };
  const own = plain(ownName).replace(/[^a-z ]/g, ' ').split(' ').filter((t) => t.length > 2);
  const isOwn = (name) => own.length >= 2 && own.every((t) => plain(name).includes(t));
  const seen = new Map();
  const out = [];
  for (const r of rows.slice(1)) {
    const state = (r[I.state] || '').toUpperCase();
    if (state && state !== 'COMPLETED') continue; // pomiń odrzucone, cofnięte i oczekujące
    const amountNum = parseFloat(String(r[I.amount]).replace(',', '.'));
    const fee = Math.abs(parseFloat(String(r[I.fee] || '0').replace(',', '.')) || 0);
    if (!Number.isFinite(amountNum) || (amountNum === 0 && !fee)) continue;
    const rtype = (r[I.type] || '').trim();
    const desc = (r[I.desc] || '').trim();
    const currency = r[I.cur] || 'PLN';
    const date = (r[I.started] || r[I.completed] || '').slice(0, 10);
    const t = rtype.toUpperCase();
    const type = amountNum < 0 ? 'expense' : 'income';

    let kind = 'normal';
    if (/TOPUP|EXCHANGE/.test(t) || /revolut digital assets|exchanged to|exchanged from/i.test(desc)) kind = 'own';
    else if (t === 'TRANSFER' && (isOwn(desc) || /savings|pocket|vault/i.test(desc))) kind = 'own';
    else if (t === 'ATM') kind = 'cash';

    let merchant = desc.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\*.*$/, '').trim() || rtype;
    if (t === 'TRANSFER') merchant = desc.replace(/^(To|From)\s+/i, '').trim();

    const cents = Math.round(Math.abs(amountNum) * 100) + (type === 'expense' ? Math.round(fee * 100) : 0);
    const raw = [rtype, r[I.started], r[I.completed], desc, r[I.amount], r[I.fee], currency].join('|');
    const n = (seen.get(raw) || 0) + 1;
    seen.set(raw, n);
    out.push({
      importId: 'rev_' + hash(raw + '#' + n),
      bank: 'Revolut',
      account: `Revolut ${currency}`,
      date,
      amount: cents,
      currency,
      type,
      kind,
      bankType: rtype,
      merchant: kind === 'cash' ? 'Wypłata gotówki' : merchant,
      title: fee ? `prowizja ${fee.toFixed(2)} ${currency}` : '',
      key: kind === 'cash' ? 'gotowka' : merchantKey(merchant) || merchantKey(rtype),
    });
  }
  return out;
}

export function parseBankFile(buf, ownName) {
  const text = decodeFile(buf);
  const rows = parseCSV(text);
  const bank = detectBank(rows);
  if (bank === 'pko') {
    const out = parsePKO(rows, ownName);
    let balance = null;
    for (const r of rows.slice(1)) {
      const b = parseFloat(String(r[5] || '').replace(',', '.'));
      if (Number.isFinite(b)) { balance = { amount: Math.round(b * 100), asOf: r[0] || r[1] }; break; }
    }
    const account = out[0]?.account || 'PKO BP';
    return { bank: 'PKO BP', account, rows: out, balances: balance ? [{ account, bank: 'PKO BP', ...balance }] : [] };
  }
  if (bank === 'revolut') {
    const out = parseRevolut(rows, ownName);
    const curs = [...new Set(out.map((r) => r.currency))];
    // saldo: ostatnia zakończona operacja w każdej walucie
    const h = rows[0].map((x) => x.trim());
    const ix = { comp: h.indexOf('Completed Date'), cur: h.indexOf('Currency'), bal: h.indexOf('Balance'), st: h.indexOf('State') };
    const last = {};
    for (const r of rows.slice(1)) {
      if ((r[ix.st] || '').toUpperCase() !== 'COMPLETED') continue;
      const b = parseFloat(r[ix.bal]);
      if (!Number.isFinite(b)) continue;
      const c = r[ix.cur] || 'PLN';
      if (!last[c] || (r[ix.comp] || '') >= last[c].when) last[c] = { when: r[ix.comp] || '', amount: Math.round(b * 100) };
    }
    const balances = Object.entries(last).map(([c, v]) => ({ account: `Revolut ${c}`, bank: 'Revolut', amount: v.amount, asOf: v.when.slice(0, 10) }));
    return { bank: 'Revolut', account: curs.map((c) => `Revolut ${c}`).join(', ') || 'Revolut', rows: out, balances };
  }
  throw new Error('Nie rozpoznano formatu pliku. Obsługiwane: CSV z PKO BP i Revoluta.');
}
