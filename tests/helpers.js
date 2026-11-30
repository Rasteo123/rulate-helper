const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const H = module.exports;

H.JSDOM = JSDOM;
H.core = require('../rulate-helper.user.js');
H.NOW = Date.UTC(2026, 8, 24, 9, 0); // 24.09.2026, 12:00 МСК
H.fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
H.docFrom = (html) => new JSDOM(html).window.document;

H.profileHtml = ({ mode = 1, value = '+312.40', ids = [231602, 246540, 246661] } = {}) => {
  const counter = `<div class="main-header-balance income-counter-container"><span class="today-income" data-mode="${mode}">(<span class="income-value">${value}</span>)</span></div>`;
  const header = H.fixture('header.html').replace('</header>', `${mode ? counter : ''}</header>`);
  const rows = ids.map((id) => `<tr><td><a href="/book/${id}?bt_page=profile">Книга ${id}</a></td></tr>`).join('');
  return `<meta name="csrf-token" content="test-token">${header}<table id="people">${rows}</table>`;
};

// Страница книги «В работе» без глав с часиками: отложка только что кончилась.
H.activeNoStockHtml = () => {
  const dom = new JSDOM(H.fixture('book-stock.html'));
  for (const icon of dom.window.document.querySelectorAll('td.t i.icon-time')) {
    while (icon.nextSibling) icon.nextSibling.remove();
    icon.remove();
  }
  return dom.serialize();
};

// Хранилище GM в памяти. Значения проходят через JSON, как в Tampermonkey.
H.fakeGm = () => {
  const data = new Map();
  const gm = {
    getValue: (key) => (data.has(key) ? JSON.parse(data.get(key)) : undefined),
    setValue: (key, value) => { data.set(key, JSON.stringify(value)); },
    addValueChangeListener: () => 0,
  };
  return { gm, data };
};

// Межвкладочная блокировка в памяти: занята — сразу LOCK_BUSY, как navigator.locks с ifAvailable.
H.fakeLocks = () => {
  const held = new Set();
  return (name, fn) => {
    if (held.has(name)) return Promise.resolve(H.core.LOCK_BUSY);
    held.add(name);
    return Promise.resolve().then(fn).finally(() => held.delete(name));
  };
};

// ctx как в браузере, но с поддельными часами, хранилищем и сетью.
// Две «вкладки» получают общий gm и общую lock.
H.fakeCtx = ({ routes, uid = 4745, now = H.NOW, gm: sharedGm, lock, isLeader } = {}) => {
  let clock = now;
  const { gm, data } = sharedGm ? { gm: sharedGm, data: null } : H.fakeGm();
  const calls = [];
  const ctx = {
    uid,
    lock,
    isLeader,
    store: H.core.createStore(gm, uid),
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    parse: (html) => new JSDOM(html).window.document,
    fetch: async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', body: opts.body || '', headers: opts.headers || {}, credentials: opts.credentials });
      const r = await routes(url, opts);
      if (r instanceof Error) throw r;
      return {
        status: r.status || 200,
        url,
        headers: { get: (name) => (r.headers && r.headers[name]) || null },
        text: async () => {
          if (r.textError) throw new TypeError('body stream error');
          return r.body || '';
        },
      };
    },
  };
  return { ctx, calls, data, advance: (ms) => { clock += ms; } };
};

// Поддельная страница статистики: помнит выбор, как Rulate.
// acceptsMultiple: false — сервер применяет только первое поле POST.
// ignore(fields) → true — сервер молча не применяет такой POST.
H.statServer = ({ state = {}, acceptsMultiple = true, ignore = () => false } = {}) => {
  const s = Object.assign({ period: 2, forBooks: 0, by: 2, start: '', end: '', books: '' }, state);
  const income = { 0: '99999.99', 1: '312.40', 2: '15870.25', 3: '123.45' };
  const render = () => {
    const dom = new JSDOM(H.fixture('stat-today.html'));
    const d = dom.window.document;
    d.querySelectorAll('button.active').forEach((b) => b.classList.remove('active'));
    if (s.period !== 3) d.querySelector(`form:not(#custom_period) button[name="period"][value="${s.period}"]`).classList.add('active');
    d.querySelector('#custom_period input[name="start"]').setAttribute('value', s.period === 3 ? s.start : '');
    d.querySelector('#custom_period input[name="end"]').setAttribute('value', s.period === 3 ? s.end : '');
    if (s.forBooks !== 2) d.querySelector(`form:not(#custom_books) button[name="for_books"][value="${s.forBooks}"]`).classList.add('active');
    d.querySelector('#custom_books input[name="books"]').setAttribute('value', s.forBooks === 2 ? s.books : '');
    d.querySelectorAll('input[name="by"]').forEach((i) => {
      if (Number(i.getAttribute('value')) === s.by) i.setAttribute('checked', 'checked');
      else i.removeAttribute('checked');
    });
    d.querySelector('tfoot td:nth-child(3)').textContent = income[s.period];
    return dom.serialize();
  };
  const post = (body) => {
    const f = Object.fromEntries(new URLSearchParams(body));
    if (ignore(f)) return;
    const keys = ['period', 'for_books', 'by'].filter((k) => k in f);
    for (const k of acceptsMultiple ? keys : keys.slice(0, 1)) {
      if (k === 'period') {
        s.period = Number(f.period);
        if (s.period === 3) Object.assign(s, { start: f.start || '', end: f.end || '' });
      }
      if (k === 'for_books') {
        s.forBooks = Number(f.for_books);
        if (s.forBooks === 2) s.books = f.books || '';
      }
      if (k === 'by') s.by = Number(f.by);
    }
  };
  const route = async (url, opts = {}) => {
    if (opts.method === 'POST') post(opts.body);
    return { body: render() };
  };
  return { state: s, render, post, route };
};
