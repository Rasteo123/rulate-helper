const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { core, fixture, docFrom, NOW } = H;

const quiet = async () => ({ body: '' });
const submit = (doc) => doc.querySelector('form').dispatchEvent(new doc.defaultView.Event('submit', { cancelable: true }));

test('onBookPage: своя книга записывается прямо со страницы, без запроса', () => {
  const { ctx, calls } = H.fakeCtx({ routes: quiet });
  ctx.doc = docFrom(fixture('book-stock.html'));
  ctx.store.set('queue', [{ id: 246540, prio: 2, notBefore: 0 }]);
  assert.equal(core.onBookPage(ctx, 246540), true);
  const b = ctx.store.get('books', {})[246540];
  assert.equal(b.status, 'stock');
  assert.equal(b.title, 'Боевой континент 2: Я, Хо Юйхао, с самого начала отказываюсь от Тяньмэна!');
  assert.deepEqual(ctx.store.get('queue', []), []);
  assert.equal(calls.length, 0);
});

test('onBookPage: чужая книга без записи не трогается, с записью — обновляется', () => {
  const { ctx } = H.fakeCtx({ uid: 1, routes: quiet });
  ctx.doc = docFrom(fixture('book-stock.html'));
  assert.equal(core.onBookPage(ctx, 246540), false);
  assert.deepEqual(ctx.store.get('books', {}), {});
  ctx.store.set('books', { 246540: core.newRecord(246540) });
  assert.equal(core.onBookPage(ctx, 246540), true);
});

test('onBookPage: страница без «Состояния перевода» ничего не меняет', () => {
  const { ctx } = H.fakeCtx({ routes: quiet });
  ctx.doc = docFrom('<html><body><h1>Проверка браузера</h1></body></html>');
  assert.equal(core.onBookPage(ctx, 246540), false);
  assert.deepEqual(ctx.store.get('books', {}), {});
});

test('hookForms: сохранение настроек книги ставит её первой в очередь через 10 секунд', () => {
  const { ctx } = H.fakeCtx({ routes: quiet });
  ctx.doc = docFrom('<html><body><form id="form-edit" method="post"><button type="submit">Сохранить</button></form></body></html>');
  core.hookForms(ctx, '/book/246540/edit/info');
  submit(ctx.doc);
  assert.deepEqual(ctx.store.get('queue', []), [{ id: 246540, prio: 0, notBefore: NOW + 10000 }]);
});

test('hookForms: массовые настройки ставят в очередь книги в отложке', () => {
  const { ctx } = H.fakeCtx({ routes: quiet });
  ctx.doc = docFrom('<html><body><form method="post"><input name="BookSettingsTemplate[open_count]" value="10"><button type="submit">Сохранить</button></form></body></html>');
  ctx.store.set('books', {
    1: Object.assign(core.newRecord(1), { status: 'stock' }),
    2: Object.assign(core.newRecord(2), { status: 'stalled' }),
    3: Object.assign(core.newRecord(3), { status: 'done' }),
  });
  core.hookForms(ctx, '/users/4745/book_settings');
  submit(ctx.doc);
  assert.deepEqual(ctx.store.get('queue', []).map((q) => [q.id, q.prio, q.notBefore]), [[1, 0, NOW + 10000], [2, 0, NOW + 10000]]);
});

test('hookForms: массовые настройки чужого аккаунта и другие страницы не трогаем', () => {
  const { ctx } = H.fakeCtx({ routes: quiet });
  ctx.doc = docFrom('<html><body><form id="form-edit" method="post"><input name="BookSettingsTemplate[open_count]" value="10"></form></body></html>');
  ctx.store.set('books', { 1: Object.assign(core.newRecord(1), { status: 'stock' }) });
  core.hookForms(ctx, '/users/1/book_settings');
  core.hookForms(ctx, '/book/246540');
  submit(ctx.doc);
  assert.deepEqual(ctx.store.get('queue', []), []);
});

test('hookForms: обновлённая массовая форма перечитывает отложку по применению и откату', () => {
  const { ctx } = H.fakeCtx({ routes: quiet });
  ctx.doc = docFrom(`<form><input name="BookSettingsTemplate[open_count]"></form>
    <div class="book-settings-apply-actions"><button type="button" data-role="apply">Применить</button></div>
    <div class="book-settings-rollback-confirm"><button type="button" data-role="rollback-yes">Откатить</button></div>`);
  ctx.store.set('books', { 1: Object.assign(core.newRecord(1), { status: 'stock' }) });
  core.hookForms(ctx, '/users/4745/book_settings');
  submit(ctx.doc);
  assert.deepEqual(ctx.store.get('queue', []), []);
  for (const button of ctx.doc.querySelectorAll('button')) {
    button.click();
    assert.deepEqual(ctx.store.get('queue', []), [{ id: 1, prio: 0, notBefore: NOW + 10000 }]);
    ctx.store.set('queue', []);
  }
});

test('hookForms: переход из колокольчика раскрывает вкладку с лимитом', () => {
  const { ctx } = H.fakeCtx({ routes: quiet });
  const path = '/book/246540/edit/info';
  ctx.doc = docFrom(`<button id="team-tab">Команда и выпуск глав</button><form id="form-edit" action="${path}">
    <input name="Book[unsub_limit]" value="-1">
  </form>`);
  ctx.win = { location: { hash: '#rh-unsub' } };
  let opened = false;
  ctx.doc.querySelector('#team-tab').addEventListener('click', () => { opened = true; });
  core.hookForms(ctx, path);
  assert.equal(opened, true);
  assert.equal(ctx.store.get('books', {})[246540].unsubLimit, -1);
});

test('hookForms: старая форма с −1 не перезаписывает подтверждённый конечный лимит', () => {
  const { ctx } = H.fakeCtx({ routes: quiet });
  const path = '/book/246540/edit/info';
  ctx.doc = docFrom(`<form id="form-edit" action="${path}"><input name="Book[unsub_limit]" value="-1"></form>`);
  ctx.store.set('books', { 246540: { ...core.newRecord(246540), unsubLimit: 5, unsubReadAt: NOW - 100, unsubCheckAt: NOW + core.DAY } });
  core.hookForms(ctx, path);
  const book = ctx.store.get('books', {})[246540];
  assert.equal(book.unsubLimit, 5);
  assert.equal(book.unsubCheckAt, NOW);
});

test('startLeaderLoop: возвращение на вкладку сразу будит очередь', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: async () => ({ body: fixture('book-stock.html') }) });
  ctx.store.set('crawl', { total: 1 });
  ctx.store.set('income', { mode: 1, value: 1, dateKey: core.mskDateKey(NOW), at: NOW });
  ctx.doc = new EventTarget();
  ctx.doc.visibilityState = 'hidden';
  ctx.win = new EventTarget();
  ctx.win.setInterval = () => 0;
  let nextTimer = 0;
  const timers = new Map();
  ctx.win.setTimeout = (fn) => { timers.set(++nextTimer, fn); return nextTimer; };
  ctx.win.clearTimeout = (id) => timers.delete(id);
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  core.startLeaderLoop(ctx, { tabId: 'test', visible: false });
  await tick();
  assert.equal(timers.has(1), true);
  ctx.store.set('queue', [{ id: 246540, prio: 2, notBefore: 0, crawl: true }]);
  ctx.doc.visibilityState = 'visible';
  ctx.doc.dispatchEvent(new Event('visibilitychange'));
  await tick();
  assert.equal(timers.has(1), false);
  assert.deepEqual(calls.map((call) => call.url), ['/book/246540']);
  assert.deepEqual(ctx.store.get('queue', []), []);
});
