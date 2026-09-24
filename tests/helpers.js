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
