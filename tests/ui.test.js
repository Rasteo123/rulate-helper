const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { core, fixture, docFrom, NOW } = H;

const GREEN = /^(#3fb950|rgb\(63, 185, 80\))$/;
const GREY = /^(#8b949e|rgb\(139, 148, 158\))$/;
const headerDoc = () => docFrom(`<!DOCTYPE html><html><head></head><body>${fixture('header.html')}</body></html>`);
const rec = (over) => Object.assign(core.newRecord(over.id, over.title), over);
const noop = { dismiss() {}, rescan() {}, rerender() {} };

function model(over = {}) {
  const books = Object.assign({
    1: rec({ id: 1, title: 'Первая', status: 'finished', lastAt: Date.UTC(2026, 9, 12, 18) }),
    2: rec({ id: 2, title: 'Вторая', status: 'finished', lastAt: null }),
    3: rec({ id: 3, title: 'Третья', status: 'stock', stock: 312, lastAt: Date.UTC(2026, 10, 22, 11) }),
    4: rec({ id: 4, title: 'Четвёртая', status: 'stalled', stock: 5, lastAt: Date.UTC(2026, 8, 20, 13), note: 'главы не вышли — таймер выключен?' }),
  }, over.books);
  return core.bellModel(books, over.crawl || null, over.queue || [], over.alert || null, over.rate || { times: [], pausedUntil: 0 }, NOW);
}

function openBell(doc) {
  const ui = core.mountBell(doc);
  ui.panel.hidden = false;
  return ui;
}

test('mountIncome: доход в строке баланса сразу за суммой, стиль подключён один раз', () => {
  const doc = headerDoc();
  const ui = core.mountIncome(doc);
  assert.equal(ui.root.parentElement.className, 'main-header-balance');
  assert.equal(ui.root.previousElementSibling.getAttribute('href'), '/payments');
  core.mountBell(doc);
  assert.equal(doc.querySelectorAll('#rh-style').length, 1);
  assert.equal(core.mountIncome(docFrom('<html><body></body></html>')), null);
});

test('новая шапка: свой доход заменяет нативный счётчик и сохраняет ссылку с балансом', () => {
  const doc = headerDoc();
  const native = doc.createElement('div');
  native.className = 'main-header-balance income-counter-container';
  native.innerHTML = '<span class="today-income"><span class="income-value">+123.00</span></span><span class="refresh-income">↻</span>';
  doc.querySelector('.main-header-balance').before(native);
  const ui = core.mountIncome(doc);
  assert.equal(doc.defaultView.getComputedStyle(native).display, 'none');
  assert.equal(ui.root.previousElementSibling.getAttribute('href'), '/payments');
  assert.equal(core.parseBalance(doc), 1234.56);
});

test('строка дохода стоит в ряду баланса, а не висит под шапкой, и не выделяется', () => {
  // Раньше строка висела под балансом (position:absolute): вылезала за нижний край
  // шапки и мешала курсору на пути к меню профиля.
  const doc = headerDoc();
  core.mountIncome(doc);
  const rule = [...doc.getElementById('rh-style').sheet.cssRules].find((r) => r.selectorText === '.rh-income');
  assert.equal(rule.style.position, '');
  assert.equal(doc.querySelector('.main-header-balance').style.position, '');
  assert.equal(rule.style.getPropertyValue('user-select'), 'none');
  assert.equal(rule.style.cursor, 'default');
});

test('renderIncome: свежий доход зелёный, с пробелом в тысячах', () => {
  const ui = core.mountIncome(headerDoc());
  core.renderIncome(ui, { mode: 1, value: 1328.12, dateKey: '2026-09-24', at: NOW, error: null }, NOW, false);
  assert.equal(ui.value.textContent, '(+1\u00a0328.12)');
  assert.match(ui.value.style.color, GREEN);
  assert.equal(ui.value.title, 'Чистое изменение баланса за сегодня, с 00:00 МСК.\nОбновлено в 12:00 МСК.');
  assert.equal(ui.refresh.classList.contains('rh-spin'), false);
});

test('renderIncome: ноль — серый; вчерашнее число — серое и «Устарело»', () => {
  const ui = core.mountIncome(headerDoc());
  core.renderIncome(ui, { mode: 1, value: 0, dateKey: '2026-09-24', at: NOW, error: null }, NOW, false);
  assert.equal(ui.value.textContent, '(+0.00)');
  assert.match(ui.value.style.color, GREY);
  core.renderIncome(ui, { mode: 1, value: 50, dateKey: '2026-09-23', at: NOW - core.HOUR, error: null }, NOW, false);
  assert.match(ui.value.style.color, GREY);
  assert.match(ui.value.title, /Устарело\./);
});

test('renderIncome: ошибка без числа — «(?)» и причина; ↻ крутится, пока busy', () => {
  const ui = core.mountIncome(headerDoc());
  core.renderIncome(ui, { value: null, dateKey: '', at: 0, error: 'нет связи с Rulate' }, NOW, true);
  assert.equal(ui.value.textContent, '(?)');
  assert.match(ui.value.title, /Ошибка: нет связи с Rulate/);
  assert.equal(ui.refresh.classList.contains('rh-spin'), true);
  core.renderIncome(ui, null, NOW, false);
  assert.equal(ui.value.textContent, '(…)');
});

test('renderIncome: отрицательный доход — со знаком минус и серый', () => {
  const ui = core.mountIncome(headerDoc());
  core.renderIncome(ui, { mode: 2, value: -5, dateKey: '2026-09-24', at: NOW, error: null }, NOW, false);
  assert.equal(ui.value.textContent, '(−5.00)');
  assert.match(ui.value.style.color, GREY);
  assert.match(ui.value.title, /с последнего нажатия ↻/);
  core.renderIncome(ui, { mode: 0, value: null }, NOW, false);
  assert.equal(ui.root.hidden, true);
});

test('mountBell: шапка другой формы — колокольчик просто добавляется в конец, без исключения', () => {
  const doc = docFrom('<html><head></head><body><div class="main-header-right_menu"><div class="wrap"><div class="main-header-profile"></div></div></div></body></html>');
  const ui = core.mountBell(doc);
  assert.equal(ui.root.parentElement.className, 'main-header-right_menu');
  assert.equal(ui.root.parentElement.lastElementChild, ui.root);
});

test('mountBell: сразу после колокольчика Rulate и перед аватаркой', () => {
  const ui = core.mountBell(headerDoc());
  assert.ok(ui.root.previousElementSibling.querySelector('.main-header-notifications_dropdown-menu'));
  assert.equal(ui.root.nextElementSibling.className, 'main-header-profile');
  assert.equal(ui.root.className, 'header-item header-icon-item rh-bell');
  assert.equal(ui.badge.hidden, true);
  assert.equal(ui.panel.hidden, true);
  assert.equal(ui.btn.getAttribute('aria-label'), 'Отложка и автооткрытие глав');
  assert.equal(ui.btn.getAttribute('aria-expanded'), 'false');
});

test('renderBell: счётчик, подсказка, список со ссылками на настройки', () => {
  const ui = openBell(headerDoc());
  core.renderBell(ui, model(), noop);
  assert.equal(ui.badge.hidden, false);
  assert.equal(ui.badge.textContent, '2');
  assert.equal(ui.btn.title, 'Отложка закончилась: 2 книги');
  const links = [...ui.panel.querySelectorAll('.rh-item a')].map((a) => [a.textContent, a.getAttribute('href')]);
  assert.deepEqual(links, [['Первая', '/book/1/edit/info'], ['Вторая', '/book/2/edit/info']]);
  const subs = [...ui.panel.querySelectorAll('.rh-item .rh-sub')].map((s) => s.textContent);
  assert.deepEqual(subs, ['последняя глава вышла 12 Окт в 21:00 МСК', 'найдена при первом обходе']);
});

test('renderBell: крестик — dismiss; «Ещё в отложке» раскрывается; «Пересканировать всё» — rescan', () => {
  const ui = openBell(headerDoc());
  const win = ui.root.ownerDocument.defaultView;
  const calls = [];
  const handlers = {
    dismiss: (id) => calls.push(['dismiss', id]),
    rescan: () => calls.push(['rescan']),
    rerender: () => core.renderBell(ui, model(), handlers),
  };
  core.renderBell(ui, model(), handlers);
  ui.panel.querySelector('.rh-x').dispatchEvent(new win.Event('click'));
  assert.deepEqual(calls, [['dismiss', 1]]);
  const head = ui.panel.querySelector('.rh-sec-toggle');
  assert.equal(head.textContent, '▸ Ещё в отложке (2)');
  assert.deepEqual([head.tagName, head.type], ['BUTTON', 'button']);
  head.dispatchEvent(new win.Event('click'));
  assert.equal(ui.panel.querySelector('.rh-sec-toggle').textContent, '▾ Ещё в отложке (2)');
  const subs = [...ui.panel.querySelectorAll('.rh-item .rh-sub')].map((s) => s.textContent);
  assert.deepEqual(subs.slice(2), ['⚠ главы не вышли — таймер выключен? · 5 глав, до 20 Сен 16:00 МСК', '312 глав, до 22 Ноя 14:00 МСК']);
  const trackLinks = [...ui.panel.querySelectorAll('.rh-item a')].slice(2).map((a) => a.getAttribute('href'));
  assert.deepEqual(trackLinks, ['/book/4', '/book/3']);
  ui.panel.querySelector('.rh-foot button').dispatchEvent(new win.Event('click'));
  assert.deepEqual(calls.at(-1), ['rescan']);
});

test('renderBell: прогресс обхода и предупреждения', () => {
  const ui = openBell(headerDoc());
  const m = model({
    crawl: { total: 88, startedAt: NOW },
    queue: [{ id: 9, prio: 2, notBefore: 0, crawl: true }, { id: 10, prio: 1, notBefore: 0, crawl: true }],
    alert: { text: 'Rulate: Вы забанены', until: NOW + core.DAY },
    rate: { times: [], pausedUntil: NOW + core.DAY },
  });
  core.renderBell(ui, m, noop);
  assert.equal(ui.warn.hidden, false);
  assert.equal(ui.panel.querySelector('.rh-foot span').textContent, 'Обход: 86 из 88');
  assert.deepEqual([...ui.panel.querySelectorAll('.rh-alert')].map((a) => a.textContent), ['⚠ Rulate: Вы забанены']);
  assert.equal(ui.panel.querySelector('.rh-foot').previousElementSibling.className, 'rh-alert');
});

test('колокольчик уведомляет об исчерпанном лимите и показывает книги с −1', () => {
  const ui = openBell(headerDoc());
  const books = {
    1: rec({ id: 1, title: 'Осталось семь', status: 'done', unsubLimit: 7 }),
    2: rec({ id: 2, title: 'Без ограничений', status: 'dismissed', unsubLimit: -1 }),
    3: rec({ id: 3, title: 'Лимит исчерпан', unsubLimit: 0, unsubExhaustedAt: NOW }),
    4: rec({ id: 4, title: 'Без настроек', unsubLimit: 0 }),
    5: rec({ id: 5, title: 'Удалена', unsubLimit: -1, gone: true }),
  };
  const m = core.bellModel(books, null, [], null, null, NOW);
  const dismissed = [];
  const handlers = { ...noop, dismissUnsub: (id) => dismissed.push(id), rerender: () => core.renderBell(ui, m, handlers, NOW) };
  core.renderBell(ui, m, handlers, NOW);
  assert.equal(ui.badge.textContent, '1');
  assert.equal(ui.panel.firstElementChild.textContent, 'Лимит автооткрытия исчерпан');
  ui.panel.querySelector('.rh-x').click();
  assert.deepEqual(dismissed, [3]);
  const unlimited = [...ui.panel.querySelectorAll('.rh-sec-toggle')].at(-1);
  assert.equal(unlimited.textContent, '▸ Автооткрытие без лимита (−1) (1)');
  unlimited.click();
  assert.deepEqual([...ui.panel.querySelectorAll('.rh-item a')].map((e) => e.getAttribute('href')),
    ['/book/3/edit/info#rh-unsub', '/book/2/edit/info#rh-unsub']);
  assert.deepEqual([...ui.panel.querySelectorAll('.rh-sub')].map((e) => e.textContent),
    ['Обнаружено 24 Сен в 12:00 МСК', '∞ · без ограничений']);
});

test('renderBell: пусто — «слежу за N книгами», без счётчика, «Проверено …»', () => {
  const ui = openBell(headerDoc());
  const m = core.bellModel({ 3: rec({ id: 3, status: 'stock', stock: 1, lastAt: NOW + 1000, checkedAt: NOW }) }, null, [], null, null, NOW);
  core.renderBell(ui, m, noop);
  assert.equal(ui.badge.hidden, true);
  assert.equal(ui.warn.hidden, true);
  assert.equal(ui.btn.title, 'Отложка: слежу за 1 книгой');
  assert.equal(ui.panel.querySelector('.rh-empty').textContent, 'Пока ни одна отложка не закончилась');
  assert.equal(ui.panel.querySelector('.rh-foot span').textContent, 'Проверено 24.09 в 12:00 МСК');
});

test('renderBell: после раскрытия «Ещё в отложке» фокус остаётся на заголовке', () => {
  const doc = headerDoc();
  const ui = openBell(doc);
  const handlers = { dismiss() {}, rescan() {}, rerender: () => core.renderBell(ui, model(), handlers) };
  core.renderBell(ui, model(), handlers);
  const head = ui.panel.querySelector('.rh-sec-toggle');
  head.focus();
  head.dispatchEvent(new doc.defaultView.Event('click'));
  assert.equal(doc.activeElement, ui.panel.querySelector('.rh-sec-toggle'));
  assert.equal(doc.activeElement.textContent, '▾ Ещё в отложке (2)');
});

test('renderBell: дата не этого года показывается с годом', () => {
  const ui = openBell(headerDoc());
  ui.collapsed = false;
  const m = core.bellModel({ 5: rec({ id: 5, title: 'Длинная', status: 'stock', stock: 900, lastAt: Date.UTC(2027, 9, 12, 18) }) }, null, [], null, null, NOW);
  core.renderBell(ui, m, noop, NOW);
  assert.equal(ui.panel.querySelector('.rh-item .rh-sub').textContent, '900 глав, до 12 Окт 2027 21:00 МСК');
});

test('renderBell: закрытый список не перестраивается, счётчик обновляется', () => {
  const ui = core.mountBell(headerDoc());
  core.renderBell(ui, model(), noop);
  assert.equal(ui.panel.children.length, 0);
  assert.equal(ui.badge.textContent, '2');
});

test('wireBell: клик открывает и красит, Esc и клик мимо закрывают', () => {
  const doc = headerDoc();
  const win = doc.defaultView;
  const ui = core.mountBell(doc);
  let renders = 0;
  core.wireBell(ui, { dismiss() {}, rescan() {}, rerender: () => { renders += 1; } });
  ui.btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert.equal(ui.panel.hidden, false);
  assert.equal(ui.btn.getAttribute('aria-expanded'), 'true');
  assert.equal(renders, 1);
  assert.ok(ui.panel.style.backgroundColor);
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(ui.panel.hidden, true);
  assert.equal(ui.btn.getAttribute('aria-expanded'), 'false');
  ui.btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  doc.body.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert.equal(ui.panel.hidden, true);
});
