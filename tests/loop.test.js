const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { core, fixture, NOW } = H;

const { MINUTE, DAY } = core;

function bookRoutes(server, pages) {
  return async (url, opts = {}) => {
    if (url === '/users/4745/stat') return server.route(url, opts);
    if (url === '/users/4745') return { body: H.profileHtml({ ids: Object.keys(pages).map(Number) }) };
    const m = /^\/book\/(\d+)$/.exec(url);
    if (m && pages[m[1]]) return { body: pages[m[1]] };
    return { status: 404, body: '' };
  };
}

const incomeRoute = async (url) => ({ body: url === '/users/refreshIncome'
  ? '{"success":true,"raw":312.40,"income":"312.40"}' : H.profileHtml() });

test('readBook: страница обновляет запись и снимает книгу с очереди', async () => {
  const { ctx } = H.fakeCtx({ routes: bookRoutes(H.statServer(), { 246540: fixture('book-stock.html') }) });
  ctx.store.set('queue', [{ id: 246540, prio: 2, notBefore: 0 }]);
  await core.readBook(ctx, 246540);
  const b = ctx.store.get('books', {})[246540];
  assert.equal(b.status, 'stock');
  assert.equal(b.lastAt, Date.UTC(2026, 9, 12, 18));
  assert.equal(b.checkAt, Date.UTC(2026, 9, 12, 18) + MINUTE);
  assert.deepEqual(ctx.store.get('queue', []), []);
});

test('runOnce: берёт лимит из свойств, обновляет его отдельно от отложки и сохраняет при сбое', async () => {
  const id = 246540;
  const publicPath = `/book/${id}`;
  const editPath = `${publicPath}/edit/info`;
  const html = fixture('book-done.html').replace('<h1>', `<a href="${publicPath}/edit">Свойства книги</a><h1>`);
  let limit = '29';
  const settings = () => `${fixture('header.html')}<form id="form-edit" action="${editPath}">
    <input type="number" name="Book[unsub_limit]" value="${limit}">
    <input type="number" name="Book[unsub_hours]" value="16">
    <input type="number" name="Book[unsub_minutes]" value="23">
  </form>`;
  const { ctx, calls, advance } = H.fakeCtx({ routes: async (url) => ({ body: url === publicPath ? html : settings() }) });
  const keepIncomeFresh = () => ctx.store.set('income', { mode: 1, value: 1, dateKey: core.mskDateKey(ctx.now()), at: ctx.now() });
  const book = () => ctx.store.get('books', {})[id];
  ctx.store.set('crawl', { total: 1 });
  ctx.store.set('queue', [{ id, prio: 2, notBefore: 0 }]);
  keepIncomeFresh();

  assert.equal(await core.runOnce(ctx), 'book');
  assert.equal(book().status, 'done');
  assert.equal(book().unsubLimit, 29);
  assert.equal(book().unsubCheckAt, Date.UTC(2026, 8, 24, 13, 28));
  assert.equal(await core.runOnce(ctx), 'idle');

  limit = '';
  advance(DAY);
  keepIncomeFresh();
  assert.equal(await core.runOnce(ctx), 'unsub');
  assert.equal(book().unsubLimit, 29);
  assert.equal(book().unsubError, true);

  limit = '0';
  advance(DAY);
  keepIncomeFresh();
  assert.equal(await core.runOnce(ctx), 'unsub');
  assert.deepEqual([book().unsubLimit, book().unsubExhaustedAt, book().unsubError], [0, ctx.now(), false]);
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', publicPath], ['GET', editPath], ['GET', editPath], ['GET', editPath]]);

  ctx.store.update('books', {}, (books) => {
    books[id].unsubExhaustedAt = null;
    return books;
  });
  advance(DAY);
  keepIncomeFresh();
  assert.equal(await core.runOnce(ctx), 'unsub');
  assert.equal(book().unsubExhaustedAt, null);
  limit = '1';
  advance(DAY);
  keepIncomeFresh();
  assert.equal(await core.runOnce(ctx), 'unsub');
  limit = '0';
  advance(DAY);
  keepIncomeFresh();
  assert.equal(await core.runOnce(ctx), 'unsub');
  assert.equal(book().unsubExhaustedAt, ctx.now());
});

test('runOnce: старые записи завершённых книг получают лимит без сброса статуса', async () => {
  const editPath = '/book/7/edit/info';
  const html = `${fixture('header.html')}<form id="form-edit" action="${editPath}"><input name="Book[unsub_limit]" value="-1"></form>`;
  const { ctx, calls } = H.fakeCtx({ routes: async () => ({ body: html }) });
  ctx.store.set('crawl', { total: 1 });
  ctx.store.set('income', { mode: 1, value: 1, dateKey: core.mskDateKey(NOW), at: NOW });
  ctx.store.set('books', { 7: Object.assign(core.newRecord(7, 'Старая книга'), { checkedAt: NOW - DAY, status: 'dismissed' }) });
  assert.equal(await core.runOnce(ctx), 'unsub');
  const b = ctx.store.get('books', {})[7];
  assert.deepEqual([b.status, b.unsubLimit, b.unsubCheckAt], ['dismissed', -1, NOW + DAY]);
  assert.deepEqual(calls.map((c) => c.url), [editPath]);
});

test('runOnce: нулевой лимит при первой проверке не создаёт уведомление', async () => {
  const editPath = '/book/7/edit/info';
  const html = `${fixture('header.html')}<form id="form-edit" action="${editPath}"><input name="Book[unsub_limit]" value="0"></form>`;
  const { ctx } = H.fakeCtx({ routes: async () => ({ body: html }) });
  ctx.store.set('crawl', { total: 1 });
  ctx.store.set('income', { mode: 1, value: 1, dateKey: core.mskDateKey(NOW), at: NOW });
  ctx.store.set('books', { 7: Object.assign(core.newRecord(7), { checkedAt: NOW - MINUTE }) });
  assert.equal(await core.runOnce(ctx), 'unsub');
  const books = ctx.store.get('books', {});
  assert.equal(books[7].unsubLimit, 0);
  assert.deepEqual(core.bellModel(books, null, [], null, null, NOW).exhausted, []);
});

test('runOnce: ответ, начатый до сохранения лимита, не возвращает книгу в «Без лимита»', async () => {
  const id = 246540;
  const editPath = `/book/${id}/edit/info`;
  const settings = (limit) => `${fixture('header.html')}<form id="form-edit" action="${editPath}">
    <input type="number" name="Book[unsub_limit]" value="${limit}">
  </form>`;
  const bookHTML = fixture('book-stock.html').replace('<h1>', `<a href="/book/${id}/edit">Свойства книги</a><h1>`);
  let firstRead = true;
  const caches = [];
  const { ctx, advance } = H.fakeCtx({ routes: async (url, opts) => {
    if (url !== editPath) return { body: bookHTML };
    caches.push(opts.cache);
    if (!firstRead) return { body: settings(5) };
    firstRead = false;
    const form = ctx.doc.getElementById('form-edit');
    form.elements['Book[unsub_limit]'].value = '5';
    advance(1);
    form.dispatchEvent(new ctx.doc.defaultView.Event('submit', { cancelable: true }));
    return { body: settings(-1) };
  } });
  ctx.doc = H.docFrom(settings(-1));
  ctx.store.set('crawl', { total: 1 });
  ctx.store.set('income', { mode: 1, value: 1, dateKey: core.mskDateKey(NOW), at: NOW });
  core.hookForms(ctx, editPath);
  ctx.store.set('queue', []);
  const books = () => ctx.store.get('books', {});
  ctx.store.set('books', { [id]: { ...books()[id], unsubCheckAt: NOW } });
  assert.equal(core.bellModel(books(), null, [], null, null, NOW).unlimited.length, 1);

  assert.equal(await core.runOnce(ctx), 'unsub');
  assert.equal(books()[id].unsubReadAt, NOW);
  assert.deepEqual(core.bellModel(books(), null, [], null, null, ctx.now()).unlimited, []);

  advance(10000);
  assert.equal(await core.runOnce(ctx), 'book');
  assert.equal(books()[id].unsubLimit, 5);
  assert.equal(books()[id].unsubPendingSave, false);
  assert.deepEqual(core.bellModel(books(), null, [], null, null, ctx.now()).unlimited, []);
  assert.deepEqual(caches, ['no-store', 'no-store']);
});

test('readBook: нет сети — повтор через 5 минут, статус прежний', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => new TypeError('Failed to fetch') });
  ctx.store.set('queue', [{ id: 7, prio: 2, notBefore: 0 }]);
  ctx.store.set('books', { 7: Object.assign(core.newRecord(7), { status: 'stock', checkAt: NOW - 1 }) });
  await core.readBook(ctx, 7);
  assert.equal(ctx.store.get('queue', [])[0].notBefore, NOW + 5 * MINUTE);
  const b = ctx.store.get('books', {})[7];
  assert.equal(b.status, 'stock');
  assert.equal(b.checkAt, NOW + 5 * MINUTE);
});

test('readBook: оборванный ответ — как нет сети, повтор через 5 минут', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ textError: true }) });
  ctx.store.set('queue', [{ id: 7, prio: 2, notBefore: 0 }]);
  await core.readBook(ctx, 7);
  assert.equal(ctx.store.get('queue', [])[0].notBefore, NOW + 5 * MINUTE);
  assert.equal(ctx.store.get('books', {})[7], undefined);
});

test('readBook: отложенное перечитывание после сохранения формы не теряется', async () => {
  const { ctx } = H.fakeCtx({ routes: bookRoutes(H.statServer(), { 246540: fixture('book-stock.html') }) });
  ctx.store.set('queue', [{ id: 246540, prio: 0, notBefore: NOW + 10000 }]);
  ctx.store.set('books', { 246540: Object.assign(core.newRecord(246540), { status: 'stock', checkAt: NOW - 1 }) });
  await core.readBook(ctx, 246540);
  assert.deepEqual(ctx.store.get('queue', []), [{ id: 246540, prio: 0, notBefore: NOW + 10000 }]);
});

test('readBook: 404 — сбой разбора с понятной причиной', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ status: 404, body: '' }) });
  await core.readBook(ctx, 8);
  const b = ctx.store.get('books', {})[8];
  assert.equal(b.fails, 1);
  assert.equal(b.note, 'страница книги не открылась (HTTP 404)');
  assert.equal(b.status, 'new');
});

test('readBook: страница открылась не под вашим аккаунтом — общая пауза на 30 минут, книга не тронута', async () => {
  const foreign = H.activeNoStockHtml().replace('<a href="/users/4745">Профиль</a>', '<a href="/users/1">Профиль</a>');
  const { ctx } = H.fakeCtx({ routes: bookRoutes(H.statServer(), { 246540: foreign }) });
  ctx.store.set('books', { 246540: Object.assign(core.newRecord(246540), { status: 'stock', lastAt: NOW - MINUTE, checkAt: NOW }) });
  ctx.store.set('queue', [{ id: 246540, prio: 2, notBefore: 0 }]);
  await core.readBook(ctx, 246540);
  const b = ctx.store.get('books', {})[246540];
  assert.deepEqual([b.status, b.fails, b.checkAt], ['stock', 0, NOW]);
  assert.equal(ctx.store.get('queue', []).length, 1);
  assert.equal(ctx.store.get('rate', null).pausedUntil, NOW + 30 * MINUTE);
  assert.match(ctx.store.get('alert', null).text, /не под вашим аккаунтом/);
  assert.equal(await core.runOnce(ctx), 'paused');
});

test('readBook: удалённые книги (404) не считаются сломанной вёрсткой', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ status: 404, body: '' }) });
  ctx.store.set('books', { 1: Object.assign(core.newRecord(1), { fails: 2 }), 2: Object.assign(core.newRecord(2), { fails: 2 }), 3: Object.assign(core.newRecord(3), { fails: 2 }) });
  for (const id of [1, 2, 3]) await core.readBook(ctx, id);
  const books = ctx.store.get('books', {});
  assert.deepEqual(Object.values(books).map((b) => [b.status, b.gone]), [['error', true], ['error', true], ['error', true]]);
  assert.deepEqual(core.bellModel(books, null, [], null, null, ctx.now()).alerts, []);
});

test('runOnce: первый запуск — доход, список книг, потом книги по одной', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const pages = { 231602: fixture('book-done.html'), 246540: fixture('book-stock.html'), 246661: H.activeNoStockHtml() };
  const { ctx } = H.fakeCtx({ routes: bookRoutes(server, pages) });
  assert.equal(await core.runOnce(ctx), 'income');
  assert.equal(ctx.store.get('income', null).value, 312.40);
  assert.equal(await core.runOnce(ctx), 'rescan');
  assert.equal(ctx.store.get('crawl', null).total, 3);
  assert.equal(server.state.period, 1);
  for (let i = 0; i < 3; i++) assert.equal(await core.runOnce(ctx), 'book');
  assert.equal(await core.runOnce(ctx), 'idle');
  const books = ctx.store.get('books', {});
  assert.deepEqual([books[231602].status, books[246540].status, books[246661].status], ['done', 'stock', 'finished']);
});

test('обход: прогресс растёт с каждой книгой, даже если она уже стояла в очереди из профиля', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const pages = { 231602: fixture('book-done.html'), 246540: fixture('book-stock.html'), 246661: H.activeNoStockHtml() };
  const { ctx } = H.fakeCtx({ routes: bookRoutes(server, pages) });
  const progress = () => core.crawlProgress(ctx.store.get('crawl', null), ctx.store.get('queue', []));
  assert.equal(await core.runOnce(ctx), 'income'); // все три книги пришли из профиля с приоритетом 1
  assert.equal(await core.runOnce(ctx), 'rescan'); // обход тех же книг
  assert.deepEqual(progress(), { done: 0, total: 3 });
  assert.equal(await core.runOnce(ctx), 'book');
  assert.deepEqual(progress(), { done: 1, total: 3 });
  assert.equal(await core.runOnce(ctx), 'book');
  assert.deepEqual(progress(), { done: 2, total: 3 });
  assert.equal(await core.runOnce(ctx), 'book');
  assert.equal(progress(), null);
});

test('noteBalance: первый раз запоминает, изменение просит обновить доход, silent — нет', () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ body: '' }) });
  core.noteBalance(ctx, 100);
  assert.deepEqual(ctx.store.get('balance', null), { value: 100, at: NOW });
  assert.equal(ctx.store.get('tasks', {}).balanceChanged, undefined);
  core.noteBalance(ctx, 100);
  assert.equal(ctx.store.get('tasks', {}).balanceChanged, undefined);
  core.noteBalance(ctx, 105.5);
  assert.equal(ctx.store.get('tasks', {}).balanceChanged, NOW);
  ctx.store.set('tasks', {});
  core.noteBalance(ctx, 110, true);
  assert.equal(ctx.store.get('balance', null).value, 110);
  assert.equal(ctx.store.get('tasks', {}).balanceChanged, undefined);
  core.noteBalance(ctx, null);
  assert.equal(ctx.store.get('balance', null).value, 110);
});

test('runOnce: баланс изменился — доход обновляется сразу, но не чаще раза в минуту', async () => {
  const { ctx, advance } = H.fakeCtx({ routes: incomeRoute });
  ctx.store.set('crawl', { total: 0, startedAt: NOW });
  ctx.store.set('income', { mode: 1, value: 1, dateKey: '2026-09-24', at: NOW - 30 * 1000, error: null, failedAt: 0 });
  ctx.store.set('tasks', { balanceChanged: NOW });
  assert.equal(await core.runOnce(ctx), 'idle');
  advance(30 * 1000);
  assert.equal(await core.runOnce(ctx), 'income');
  assert.equal(ctx.store.get('income', null).value, 312.40);
  assert.equal(ctx.store.get('tasks', {}).balanceChanged, 0);
});

test('runOnce: новое изменение баланса во время обновления дохода не теряется', async () => {
  let ctxRef;
  const routes = async (url) => {
    ctxRef.store.update('tasks', {}, (t) => Object.assign({}, t, { balanceChanged: ctxRef.now() + 1 }));
    return incomeRoute(url);
  };
  const { ctx } = H.fakeCtx({ routes });
  ctxRef = ctx;
  ctx.store.set('crawl', { total: 0, startedAt: NOW });
  ctx.store.set('tasks', { refreshIncome: NOW });
  assert.equal(await core.runOnce(ctx), 'income');
  assert.equal(ctx.store.get('tasks', {}).balanceChanged, NOW + 1);
  assert.equal(ctx.store.get('tasks', {}).refreshIncome, 0);
});

test('readBook: баланс в скачанной странице изменился — просит обновить доход', async () => {
  const withBalance = (v) => fixture('book-stock.html').replace('<h1>', `<div class="main-header-balance"><a href="/payments"><span>${v}</span></a></div>\n<h1>`);
  const { ctx } = H.fakeCtx({ routes: bookRoutes(H.statServer(), { 246540: withBalance('1 300.00') }) });
  ctx.store.set('balance', { value: 1234.56, at: NOW - 1000 });
  await core.readBook(ctx, 246540);
  assert.equal(ctx.store.get('balance', null).value, 1300);
  assert.equal(ctx.store.get('tasks', {}).balanceChanged, NOW);
});

test('runOnce: через минуту после последней главы находит закончившуюся отложку', async () => {
  const { ctx } = H.fakeCtx({ routes: bookRoutes(H.statServer({ state: { period: 1 } }), { 246540: H.activeNoStockHtml() }) });
  ctx.store.set('income', { mode: 1, value: 1, dateKey: '2026-09-24', at: NOW, error: null, failedAt: 0 });
  ctx.store.set('crawl', { total: 1, startedAt: NOW - DAY });
  ctx.store.set('books', { 246540: Object.assign(core.newRecord(246540, 'Хо Юйхао'), { status: 'stock', stock: 3, lastAt: NOW - MINUTE, checkAt: NOW }) });
  assert.equal(await core.runOnce(ctx), 'book');
  const b = ctx.store.get('books', {})[246540];
  assert.equal(b.status, 'finished');
  assert.equal(b.lastAt, NOW - MINUTE);
});

test('runOnce: на паузе от Rulate ничего не делает', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: async () => ({ body: '' }) });
  ctx.store.set('rate', { times: [], pausedUntil: NOW + MINUTE });
  assert.equal(await core.runOnce(ctx), 'paused');
  assert.equal(calls.length, 0);
});

test('runOnce: ↻ обновляет доход вне очереди, даже свежий', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: incomeRoute });
  ctx.store.set('income', { mode: 1, value: 1, dateKey: '2026-09-24', at: NOW, error: null, failedAt: 0 });
  ctx.store.set('crawl', { total: 0, startedAt: NOW });
  ctx.store.set('tasks', { refreshIncome: NOW });
  assert.equal(await core.runOnce(ctx), 'income');
  assert.equal(ctx.store.get('income', null).value, 312.40);
  assert.equal(ctx.store.get('tasks', {}).refreshIncome, 0);
  assert.equal(calls.at(-1).url, '/users/refreshIncome');
});

test('runOnce: сбой дохода — повтор не раньше чем через 5 минут', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ body: '<html><body>техработы</body></html>' }) });
  ctx.store.set('crawl', { total: 0, startedAt: NOW });
  assert.equal(await core.runOnce(ctx), 'income');
  assert.equal(ctx.store.get('backoff', {}).income, NOW + 5 * MINUTE);
  assert.equal(await core.runOnce(ctx), 'idle');
});

test('runOnce: сначала доделывает прерванный возврат статистики', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  ctx.store.set('statRestore', { fields: { period: '2' }, want: { period: 2, forBooks: 0, by: 2, start: '', end: '', books: '' } });
  assert.equal(await core.runOnce(ctx), 'restore');
  assert.equal(server.state.period, 2);
  assert.equal(ctx.store.get('statRestore', null), null);
});

test('runOnce: пока возврат статистики ждёт повтора, статистику не трогает, читает книги', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const { ctx, calls } = H.fakeCtx({ routes: bookRoutes(server, { 246540: fixture('book-stock.html') }) });
  ctx.store.set('statRestore', { fields: { period: '2' }, want: { period: 2, forBooks: 0, by: 2, start: '', end: '', books: '' }, attempts: 1, nextAt: NOW + MINUTE });
  ctx.store.set('queue', [{ id: 246540, prio: 2, notBefore: 0 }]);
  assert.equal(await core.runOnce(ctx), 'book');
  assert.deepEqual(calls.map((c) => c.url), ['/book/246540']);
  assert.equal(server.state.period, 1);
});

test('runOnce: «Пересканировать всё» идёт даже при отложенном повторе', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  ctx.store.set('income', { mode: 1, value: 1, dateKey: '2026-09-24', at: NOW, error: null, failedAt: 0 });
  ctx.store.set('crawl', { total: 1, startedAt: NOW - DAY });
  ctx.store.set('backoff', { rescan: NOW + MINUTE });
  ctx.store.set('tasks', { rescan: NOW });
  assert.equal(await core.runOnce(ctx), 'rescan');
  assert.equal(ctx.store.get('crawl', null).total, 3);
  assert.equal(ctx.store.get('tasks', {}).rescan, 0);
});
