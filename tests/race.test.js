const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { core, NOW } = H;

const { MINUTE } = core;
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Сервер статистики, у которого POST period=0 ждёт, пока тест его не отпустит.
function gatedServer() {
  const server = H.statServer({ state: { period: 2 } });
  const gate = {};
  gate.promise = new Promise((resolve) => { gate.release = resolve; });
  gate.reached = false;
  const route = async (url, opts = {}) => {
    if (opts.method === 'POST' && opts.body === 'period=0' && !gate.passed) {
      gate.reached = true;
      await gate.promise;
      gate.passed = true;
    }
    return server.route(url, opts);
  };
  return { server, gate, route };
}

test('две вкладки: пока одна переключает статистику, другая её не трогает', async () => {
  const { server, gate, route } = gatedServer();
  const { gm } = H.fakeGm();
  const lock = H.fakeLocks();
  const a = H.fakeCtx({ routes: route, gm, lock });
  const b = H.fakeCtx({ routes: route, gm, lock });
  b.ctx.store.set('income', { mode: 1, value: 5, dateKey: core.mskDateKey(NOW), at: NOW });
  const runA = core.runOnce(a.ctx);
  while (!gate.reached) await tick();
  assert.deepEqual(a.ctx.store.get('statRestore', null).fields, { period: '2' });
  assert.equal(await core.runOnce(b.ctx), 'idle');
  assert.deepEqual(b.ctx.store.get('statRestore', null).fields, { period: '2' });
  gate.release();
  assert.equal(await runA, 'rescan');
  assert.equal(server.state.period, 2);
  assert.equal(a.ctx.store.get('statRestore', null), null);
  assert.equal(a.ctx.store.get('crawl', null).total, 3);
  assert.equal(a.ctx.store.get('restoreAlert', null), null);
});

test('вкладка потеряла место ведущей посреди работы — останавливается, возврат доделывает другая', async () => {
  const server = H.statServer({ state: { period: 2 } });
  let aLeads = true;
  const routeA = async (url, opts = {}) => {
    const r = await server.route(url, opts);
    if (url.endsWith('/stat')) aLeads = false; // после чтения статистики место забрала другая вкладка
    return r;
  };
  const { gm } = H.fakeGm();
  const a = H.fakeCtx({ routes: routeA, gm, isLeader: () => aLeads });
  const b = H.fakeCtx({ routes: server.route, gm });
  a.ctx.store.set('income', { mode: 1, value: 5, dateKey: core.mskDateKey(NOW), at: NOW });
  await assert.rejects(core.runOnce(a.ctx), (e) => e.kind === 'lost');
  assert.equal(server.state.period, 2);
  assert.deepEqual(a.ctx.store.get('statRestore', null).fields, { period: '2' });
  assert.equal(a.ctx.store.get('crawl', null), null);
  assert.equal(await core.runOnce(b.ctx), 'restore');
  assert.equal(server.state.period, 2);
  assert.equal(b.ctx.store.get('statRestore', null), null);
  assert.equal(b.ctx.store.get('restoreAlert', null), null);
});

test('leaderBeat: скрытая ведущая вкладка, которую будят раз в минуту, место не теряет', () => {
  const { gm } = H.fakeGm();
  const a = H.fakeCtx({ routes: async () => ({ body: '' }), gm });
  const b = H.fakeCtx({ routes: async () => ({ body: '' }), gm });
  const meA = { tabId: 'a', visible: false };
  const meB = { tabId: 'b', visible: false };
  assert.equal(core.leaderBeat(a.ctx, meA), true);
  b.advance(60 * 1000);
  assert.equal(core.leaderBeat(b.ctx, meB), false);
  a.advance(60 * 1000);
  assert.equal(core.leaderBeat(a.ctx, meA), true);
  b.advance(60 * 1000 + 151 * 1000);
  assert.equal(core.leaderBeat(b.ctx, meB), true);
  assert.equal(core.isLeaderOf(a.ctx, meA), false);
});

test('leaderBeat: вкладка на виду забирает место у скрытой', () => {
  const { gm } = H.fakeGm();
  const a = H.fakeCtx({ routes: async () => ({ body: '' }), gm });
  const b = H.fakeCtx({ routes: async () => ({ body: '' }), gm });
  assert.equal(core.leaderBeat(a.ctx, { tabId: 'a', visible: false }), true);
  assert.equal(core.leaderBeat(b.ctx, { tabId: 'b', visible: true }), true);
  assert.equal(core.leaderBeat(a.ctx, { tabId: 'a', visible: false }), false);
});

test('request: вкладка больше не ведущая — запрос не уходит', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: async () => ({ body: 'ok' }), isLeader: () => false });
  await assert.rejects(core.request(ctx, '/x'), (e) => e.kind === 'lost');
  assert.equal(calls.length, 0);
});

test('restoreStat: сетевые сбои не сжигают попытки — выбор не бросается', async () => {
  const { ctx, advance } = H.fakeCtx({ routes: async () => ({ status: 502, body: '' }) });
  ctx.store.set('statRestore', { fields: { period: '2' }, want: { period: 2, forBooks: 0, by: 2, start: '', end: '', books: '' } });
  for (let i = 0; i < 5; i++) {
    assert.equal(await core.restoreStat(ctx), false);
    advance(5 * MINUTE);
  }
  assert.ok(ctx.store.get('statRestore', null));
  assert.equal(ctx.store.get('restoreAlert', null), null);
});

test('restoreStat: 502 на возврате — выбор не бросается, повтор через 5 минут', async () => {
  let down = true;
  const server = H.statServer({ state: { period: 2 } });
  const routes = async (url, opts = {}) => (down && opts.method === 'POST' && opts.body === 'period=2' ? { status: 502, body: '' } : server.route(url, opts));
  const { ctx, advance } = H.fakeCtx({ routes });
  assert.equal((await core.withStatView(ctx, 1)).period, 1);
  assert.equal(server.state.period, 1);
  const slot = ctx.store.get('statRestore', null);
  assert.deepEqual([slot.attempts || 0, slot.nextAt], [0, ctx.now() + 5 * MINUTE]);
  assert.equal(ctx.store.get('restoreAlert', null), null);
  down = false;
  advance(5 * MINUTE);
  assert.equal(await core.runOnce(ctx), 'restore');
  assert.equal(server.state.period, 2);
  assert.equal(ctx.store.get('statRestore', null), null);
  assert.equal(ctx.store.get('restoreAlert', null), null);
});
