const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { core, fixture, docFrom, NOW } = H;

test('parseUid берёт номер из ссылки «Профиль»', () => {
  const doc = docFrom(`<html><body>${fixture('header.html')}</body></html>`);
  assert.equal(core.parseUid(doc), 4745);
  assert.equal(core.parseUid(docFrom('<html><body><a href="/users/1">x</a></body></html>')), null);
});

test('parseBookPage: книга с отложкой', () => {
  const r = core.parseBookPage(docFrom(fixture('book-stock.html')), NOW);
  assert.deepEqual(r, {
    ok: true,
    title: 'Боевой континент 2: Я, Хо Юйхао, с самого начала отказываюсь от Тяньмэна!',
    state: 'В работе',
    ownerUid: 4745,
    chapters: 5,
    stock: 3,
    lastAt: Date.UTC(2026, 9, 12, 18),
  });
});

test('parseBookPage: завершённая книга без часиков', () => {
  const r = core.parseBookPage(docFrom(fixture('book-done.html')), NOW);
  assert.equal(r.ok, true);
  assert.equal(r.state, 'Завершён');
  assert.equal(r.chapters, 2);
  assert.equal(r.stock, 0);
  assert.equal(r.lastAt, null);
});

test('parseBookPage: «В работе» без часиков', () => {
  const r = core.parseBookPage(docFrom(H.activeNoStockHtml()), NOW);
  assert.equal(r.ok, true);
  assert.equal(r.state, 'В работе');
  assert.equal(r.chapters, 5);
  assert.equal(r.stock, 0);
});

test('parseBookPage: капча или чужая вёрстка — сбой, а не пустая отложка', () => {
  const r = core.parseBookPage(docFrom('<html><body><h1>Проверка браузера</h1></body></html>'), NOW);
  assert.equal(r.ok, false);
  assert.match(r.reason, /не та страница/);
});

test('parseBookPage: непонятная дата — сбой с этой датой', () => {
  const html = fixture('book-stock.html').replace('12 Окт в 21ч', 'скоро');
  const r = core.parseBookPage(docFrom(html), NOW);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'не понял дату «скоро»');
});

test('parseBookPage: дата в строке без значка часов — сбой «вёрстка изменилась», а не пустая отложка', () => {
  const html = fixture('book-stock.html').replaceAll('<i class="icon-time"></i>', '');
  const r = core.parseBookPage(docFrom(html), NOW);
  assert.equal(r.ok, false);
  assert.match(r.reason, /без значка отложки/);
});

test('parseBookPage: владелец — ссылка после слова «владелец», а не первая в блоке', () => {
  const html = fixture('book-stock.html').replace('<dt>Перевод:</dt>', '<dt>Модератор:</dt> <dd><a href="/users/9999">Мод</a></dd> <dt>Перевод:</dt>');
  assert.equal(core.parseBookPage(docFrom(html), NOW).ownerUid, 4745);
});

test('parseBalance: баланс из шапки; нет шапки — null', () => {
  assert.equal(core.parseBalance(docFrom(`<html><body>${fixture('header.html')}</body></html>`)), 1234.56);
  assert.equal(core.parseBalance(docFrom('<html><body></body></html>')), null);
});

test('parseStatPage: «Сегодня», «Все», «по переводам»', () => {
  const s = core.parseStatPage(docFrom(fixture('stat-today.html')));
  assert.equal(s.balance, 1234.56);
  assert.equal(s.period, 1);
  assert.equal(s.forBooks, 0);
  assert.equal(s.by, 2);
  assert.deepEqual(s.bookIds, [231602, 246540, 246661]);
});

test('parseStatPage: произвольные период и список узнаются по заполненным полям', () => {
  const doc = docFrom(fixture('stat-today.html'));
  doc.querySelectorAll('button.active').forEach((b) => b.classList.remove('active'));
  doc.querySelector('input[name="start"]').setAttribute('value', '01.09.2026');
  doc.querySelector('input[name="end"]').setAttribute('value', '10.09.2026');
  doc.querySelector('input[name="books"]').setAttribute('value', '246540,246661');
  const s = core.parseStatPage(doc);
  assert.equal(s.period, 3);
  assert.equal(s.start, '01.09.2026');
  assert.equal(s.end, '10.09.2026');
  assert.equal(s.forBooks, 2);
  assert.equal(s.books, '246540,246661');
});

test('parseStatPage: страница без кнопок и таблицы — всё пусто', () => {
  const s = core.parseStatPage(docFrom('<html><body>техработы</body></html>'));
  assert.deepEqual(s, { period: null, forBooks: null, by: null, start: '', end: '', books: '', bookIds: [], balance: null });
});

test('parseNativeIncome: знак, локализованная сумма и режим берутся из счётчика', () => {
  assert.deepEqual(core.parseNativeIncome(docFrom(H.profileHtml({ mode: 2, value: '−1\u00a0234,56' }))), { mode: 2, value: -1234.56 });
  assert.deepEqual(core.parseNativeIncome(docFrom(H.profileHtml({ value: '+0.00' }))), { mode: 1, value: 0 });
  assert.deepEqual(core.parseNativeIncome(docFrom(H.profileHtml({ mode: 0 }))), { mode: 0, value: null });
});
