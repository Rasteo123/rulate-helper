const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const H = module.exports;

H.JSDOM = JSDOM;
H.core = require('../rulate-helper.user.js');
H.NOW = Date.UTC(2026, 8, 24, 9, 0); // 24.09.2026, 12:00 МСК
H.fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
H.docFrom = (html) => new JSDOM(html).window.document;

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

// ctx как в браузере, но с поддельными часами, хранилищем и сетью.
H.fakeCtx = ({ routes, uid = 4745, now = H.NOW } = {}) => {
  let clock = now;
  const { gm, data } = H.fakeGm();
  const calls = [];
  const ctx = {
    uid,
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
        text: async () => r.body || '',
      };
    },
  };
  return { ctx, calls, data, advance: (ms) => { clock += ms; } };
};
