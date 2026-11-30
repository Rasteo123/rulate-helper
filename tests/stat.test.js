const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { core, NOW } = H;

const { MINUTE, HOUR } = core;

test('planStatSwitch: уже «Сегодня / Все / по переводам» — переключать нечего', () => {
  assert.equal(core.planStatSwitch({ period: 1, forBooks: 0, by: 2 }, 1).ready, true);
});

test('planStatSwitch: из «Месяц» — только период туда и обратно', () => {
  const plan = core.planStatSwitch({ period: 2, forBooks: 0, by: 2 }, 1);
  assert.deepEqual(plan.switchFields, { period: '1' });
  assert.deepEqual(plan.restoreFields, { period: '2' });
  assert.deepEqual(plan.target, { period: 1, forBooks: 0, by: 2 });
});

test('planStatSwitch: произвольные период и список, «общая» — всё туда и точно обратно', () => {
  const plan = core.planStatSwitch({ period: 3, start: '01.09.2026', end: '10.09.2026', forBooks: 2, books: '246540', by: 0 }, 0);
  assert.deepEqual(plan.switchFields, { period: '0', for_books: '0', by: '2' });
  assert.deepEqual(plan.restoreFields, { period: '3', start: '01.09.2026', end: '10.09.2026', for_books: '2', books: '246540', by: '0' });
});

test('planStatSwitch: непонятная страница — ошибка', () => {
  assert.equal(core.planStatSwitch({ period: null, forBooks: 0, by: 2 }, 1).error, 'не понял, что выбрано на странице статистики');
});

test('splitFields: период с датами, список с книгами, разбивка отдельно', () => {
  assert.deepEqual(core.splitFields({ period: '3', start: 'a', end: 'b', for_books: '2', books: 'x', by: '0' }),
    [{ period: '3', start: 'a', end: 'b' }, { for_books: '2', books: 'x' }, { by: '0' }]);
  assert.deepEqual(core.splitFields({ by: '2' }), [{ by: '2' }]);
});

test('refreshIncome: в фоне читает чистое изменение из профиля без сброса отсчёта', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: async () => ({ body: H.profileHtml({ mode: 2, value: '−1\u00a0234,56' }) }) });
  assert.equal(await core.refreshIncome(ctx), true);
  assert.deepEqual(ctx.store.get('income', null), { mode: 2, value: -1234.56, dateKey: '2026-09-24', at: NOW, error: null, failedAt: 0 });
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', '/users/4745']]);
});

test('refreshIncome: ручное обновление берёт исходное число из штатного запроса', async () => {
  const routes = async (url) => ({ body: url === '/users/refreshIncome'
    ? JSON.stringify({ success: true, raw: '-0.75', income: '−0.75' })
    : H.profileHtml({ mode: 2, value: '+25.00' }) });
  const { ctx, calls } = H.fakeCtx({ routes });
  assert.equal(await core.refreshIncome(ctx, true), true);
  assert.equal(ctx.store.get('income', null).value, -0.75);
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', '/users/4745'], ['POST', '/users/refreshIncome']]);
  assert.equal(calls[1].body, 'csrf_token=test-token');
  assert.equal(calls[1].headers['X-Requested-With'], 'XMLHttpRequest');
});

test('withStatView: из «Месяц» переключает период и возвращает выбор', async () => {
  const server = H.statServer({ state: { period: 2 } });
  const { ctx, calls } = H.fakeCtx({ routes: server.route });
  assert.equal((await core.withStatView(ctx, 1)).period, 1);
  assert.equal(server.state.period, 2);
  assert.deepEqual(calls.map((c) => [c.method, c.body]), [['GET', ''], ['POST', 'period=1'], ['POST', 'period=2']]);
  assert.equal(ctx.store.get('statRestore', null), null);
});

test('withStatView: сервер принимает по одному полю — туда и обратно группами', async () => {
  const server = H.statServer({ state: { period: 2, forBooks: 1, by: 0 }, acceptsMultiple: false });
  const { ctx } = H.fakeCtx({ routes: server.route });
  assert.equal((await core.withStatView(ctx, 1)).period, 1);
  assert.deepEqual([server.state.period, server.state.forBooks, server.state.by], [2, 1, 0]);
  assert.equal(ctx.store.get('alert', null), null);
});

test('withStatView: произвольные период и список возвращаются как были', async () => {
  const server = H.statServer({ state: { period: 3, start: '01.09.2026', end: '10.09.2026', forBooks: 2, books: '246540,246661' } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  await core.withStatView(ctx, 1);
  assert.deepEqual(server.state, { period: 3, forBooks: 2, by: 2, start: '01.09.2026', end: '10.09.2026', books: '246540,246661' });
  assert.equal(ctx.store.get('alert', null), null);
});

test('withStatView: Rulate не вернул выбор — три попытки с паузой, потом предупреждение', async () => {
  const server = H.statServer({ state: { period: 2 }, ignore: (f) => f.period === '2' });
  const { ctx, advance } = H.fakeCtx({ routes: server.route });
  assert.equal((await core.withStatView(ctx, 1)).period, 1);
  let slot = ctx.store.get('statRestore', null);
  assert.deepEqual([slot.attempts, slot.nextAt], [1, ctx.now() + 5 * MINUTE]);
  assert.equal(ctx.store.get('restoreAlert', null), null);
  advance(5 * MINUTE);
  assert.equal(await core.restoreStat(ctx), false);
  slot = ctx.store.get('statRestore', null);
  assert.deepEqual([slot.attempts, slot.nextAt], [2, ctx.now() + 10 * MINUTE]);
  advance(10 * MINUTE);
  assert.equal(await core.restoreStat(ctx), false);
  assert.equal(ctx.store.get('statRestore', null), null);
  assert.equal(ctx.store.get('restoreAlert', null).text, 'Не удалось вернуть ваш выбор на странице статистики — проверьте период вручную');
  assert.equal(ctx.store.get('alert', null), null);
});

test('refreshIncome: новые книги из профиля встают в очередь с приоритетом 1', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ body: H.profileHtml() }) });
  ctx.store.set('books', { 231602: core.newRecord(231602) });
  await core.refreshIncome(ctx);
  assert.deepEqual(ctx.store.get('queue', []).map((q) => [q.id, q.prio]), [[246540, 1], [246661, 1]]);
  assert.deepEqual(Object.keys(ctx.store.get('books', {})).sort(), ['231602', '246540', '246661']);
});

test('refreshIncome: баланс со страницы профиля запоминается без повторного обновления', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ body: H.profileHtml() }) });
  ctx.store.set('balance', { value: 1000, at: NOW - 1000 });
  await core.refreshIncome(ctx);
  assert.equal(ctx.store.get('balance', null).value, 1234.56);
  assert.equal(ctx.store.get('tasks', {}).balanceChanged, undefined);
});

test('refreshIncome: ошибка оставляет прежнее число и пишет причину', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: async () => ({ body: '<html><body>техработы</body></html>' }) });
  ctx.store.set('income', { mode: 1, value: 10, dateKey: '2026-09-24', at: NOW - HOUR, error: null, failedAt: 0 });
  assert.equal(await core.refreshIncome(ctx, true), false);
  assert.deepEqual(ctx.store.get('income', null), { mode: 1, value: 10, dateKey: '2026-09-24', at: NOW - HOUR, error: 'не удалось открыть профиль вашего аккаунта', failedAt: NOW });
  assert.equal(calls.length, 1);
});

test('withStatView: лимит посреди переключения — возврат доделывается после паузы', async () => {
  let limited = true;
  const server = H.statServer({ state: { period: 2 } });
  const routes = async (url, opts = {}) => (opts.method === 'POST' && limited ? { status: 429, body: '' } : server.route(url, opts));
  const { ctx, advance } = H.fakeCtx({ routes });
  await assert.rejects(core.withStatView(ctx, 1), (e) => e.kind === 'rate');
  assert.deepEqual(ctx.store.get('statRestore', null).fields, { period: '2' });
  limited = false;
  advance(11 * MINUTE);
  assert.equal(await core.restoreStat(ctx), true);
  assert.equal(server.state.period, 2);
  assert.equal(ctx.store.get('statRestore', null), null);
});

test('rescan: без списка в профиле использует статистику «Всё время» и возвращает выбор', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  await core.rescan(ctx);
  assert.equal(server.state.period, 1);
  assert.deepEqual(ctx.store.get('queue', []).map((q) => [q.id, q.prio]), [[231602, 2], [246540, 2], [246661, 2]]);
  assert.deepEqual(ctx.store.get('crawl', null), { total: 3, startedAt: ctx.now(), version: 2 });
  assert.equal(ctx.store.get('books', {})[246540].status, 'new');
});

test('rescan: обходит профиль с пагинацией, включая книги без продаж', async () => {
  const first = '<tr><td><a href="/book/55?bt_page=profile">Первая</a><a href="/book/55/stat">Статистика</a></td></tr>';
  const second = '<tr><td><a href="/book/56/">Вторая</a><a href="/book/55">Первая</a></td></tr>';
  const profile = (rows, pager) => `${H.fixture('header.html')}<table id="people">${rows}</table>${pager}`;
  const next = '<ul class="pagination"><li class="next"><a href="/users/4745?GroupMember_page=2">»</a></li></ul>';
  const last = '<ul class="pagination"><li class="next disabled"><a href="/users/4745?GroupMember_page=2">»</a></li></ul>';
  const pages = { '/users/4745': profile(first, next), '/users/4745?GroupMember_page=2': profile(second, last) };
  const { ctx, calls } = H.fakeCtx({ routes: async (url) => ({ body: pages[url] }) });
  await core.rescan(ctx);
  assert.deepEqual(calls.map((c) => [c.method, c.url]), Object.keys(pages).map((url) => ['GET', url]));
  assert.deepEqual(ctx.store.get('queue', []).map((q) => q.id), [55, 56]);
  assert.equal(ctx.store.get('crawl', null).total, 2);
});
