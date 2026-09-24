const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { core, NOW } = H;

const { MINUTE, DAY } = core;
const ok = async () => ({ body: 'ok' });

test('classifyResponse: бан, лимит, сеть, http, ok', () => {
  assert.deepEqual(core.classifyResponse(403, '<div>Вы забанены на сайте до 01.10.2026. Причина: спам</div>', null, NOW),
    { kind: 'ban', text: 'Вы забанены на сайте до 01.10.2026. Причина: спам' });
  assert.deepEqual(core.classifyResponse(429, '', null, NOW), { kind: 'rate', until: NOW + 10 * MINUTE });
  assert.deepEqual(core.classifyResponse(403, 'Вы делаете запросы слишком часто', '1200', NOW), { kind: 'rate', until: NOW + 1200 * 1000 });
  assert.deepEqual(core.classifyResponse(429, '', '60', NOW), { kind: 'rate', until: NOW + 10 * MINUTE });
  assert.deepEqual(core.classifyResponse(429, '', '9999999', NOW), { kind: 'rate', until: NOW + DAY });
  assert.deepEqual(core.classifyResponse(502, '', null, NOW), { kind: 'net' });
  assert.deepEqual(core.classifyResponse(404, '', null, NOW), { kind: 'http', status: 404 });
  assert.deepEqual(core.classifyResponse(403, 'Доступ закрыт', null, NOW), { kind: 'http', status: 403 });
  assert.deepEqual(core.classifyResponse(200, 'ok', null, NOW), { kind: 'ok' });
});

test('limiterDelay: три подряд, дальше не больше 8 за любую минуту', () => {
  let rate = { times: [], pausedUntil: 0 };
  for (let i = 0; i < 3; i++) {
    assert.equal(core.limiterDelay(rate, 0), 0);
    rate = core.limiterRecord(rate, 0);
  }
  assert.equal(core.limiterDelay(rate, 0), 22500);
  const starts = [0, 0, 0];
  let t = 0;
  for (let i = 0; i < 20; i++) {
    t += core.limiterDelay(rate, t);
    rate = core.limiterRecord(rate, t);
    starts.push(t);
  }
  for (const s of starts) assert.ok(starts.filter((x) => x >= s && x < s + 60000).length <= 8);
});

test('limiterDelay: пауза от Rulate', () => {
  assert.equal(core.limiterDelay({ times: [], pausedUntil: NOW + 5000 }, NOW), 5000);
});

test('createStore: ключи с номером аккаунта, fallback и update', () => {
  const { gm, data } = H.fakeGm();
  const store = core.createStore(gm, 4745);
  assert.deepEqual(store.get('books', {}), {});
  store.set('books', { 1: { id: 1 } });
  assert.ok(data.has('u4745:books'));
  store.update('books', {}, (b) => { b[2] = { id: 2 }; return b; });
  assert.deepEqual(Object.keys(store.get('books', {})), ['1', '2']);
  store.set('lock', null);
  assert.equal(store.get('lock', 'нет'), 'нет');
});

test('request: три запроса сразу, четвёртый ждёт темпа', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: ok });
  for (let i = 0; i < 3; i++) await core.request(ctx, '/x');
  assert.equal(ctx.now(), NOW);
  await core.request(ctx, '/x');
  assert.equal(ctx.now(), NOW + 22500);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].credentials, 'include');
});

test('request: POST отправляет поля формой', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: ok });
  const res = await core.request(ctx, '/users/4745/stat', { fields: { period: '1', for_books: '0' } });
  assert.equal(res.text, 'ok');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].body, 'period=1&for_books=0');
  assert.equal(calls[0].headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(calls[0].credentials, 'include');
});

test('request: 429 — пауза не меньше 10 минут и ошибка rate', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ status: 429, body: '', headers: { 'Retry-After': '30' } }) });
  await assert.rejects(core.request(ctx, '/x'), (e) => e instanceof core.RulateError && e.kind === 'rate');
  assert.equal(ctx.store.get('rate', null).pausedUntil, NOW + 10 * MINUTE);
  assert.equal(ctx.store.get('alert', null), null);
});

test('request: бан — сутки без запросов и предупреждение с текстом Rulate', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ status: 403, body: '<p>Вы забанены на сайте до 01.10.2026</p>' }) });
  await assert.rejects(core.request(ctx, '/x'), (e) => e.kind === 'ban');
  assert.equal(ctx.store.get('rate', null).pausedUntil, NOW + DAY);
  assert.deepEqual(ctx.store.get('alert', null), { text: 'Rulate: Вы забанены на сайте до 01.10.2026', until: NOW + DAY });
});

test('request: нет сети и 5xx — net, 404 — http со статусом', async () => {
  const offline = H.fakeCtx({ routes: async () => new TypeError('Failed to fetch') });
  await assert.rejects(core.request(offline.ctx, '/x'), (e) => e.kind === 'net' && e.message === 'нет связи с Rulate');
  const down = H.fakeCtx({ routes: async () => ({ status: 502, body: '' }) });
  await assert.rejects(core.request(down.ctx, '/x'), (e) => e.kind === 'net');
  const missing = H.fakeCtx({ routes: async () => ({ status: 404, body: '' }) });
  await assert.rejects(core.request(missing.ctx, '/x'), (e) => e.kind === 'http' && e.status === 404 && e.message === 'HTTP 404');
});

test('request: зависший запрос обрывается по таймауту и считается сетевой ошибкой', { timeout: 2000 }, async () => {
  // Без AbortController запрос висит вечно — тест упадёт по своему таймауту.
  const hang = (url, opts) => new Promise((resolve, reject) => {
    if (opts.signal) opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const { ctx } = H.fakeCtx({ routes: hang });
  ctx.fetchTimeout = 20;
  await assert.rejects(core.request(ctx, '/x'), (e) => e.kind === 'net');
});

test('nextLock: захват, продление, перехват устаревшей и скрытой', () => {
  const me = { tabId: 'a', visible: true };
  assert.deepEqual(core.nextLock(null, me, NOW), { tabId: 'a', visible: true, at: NOW });
  const other = { tabId: 'b', visible: true, at: NOW - 1000 };
  assert.equal(core.nextLock(other, me, NOW), other);
  assert.equal(core.nextLock({ ...other, at: NOW - 60000 }, me, NOW).tabId, 'b');
  assert.equal(core.nextLock({ ...other, at: NOW - 151000 }, me, NOW).tabId, 'a');
  assert.equal(core.nextLock({ ...other, visible: false }, me, NOW).tabId, 'a');
  assert.equal(core.nextLock({ ...other, visible: false }, { tabId: 'a', visible: false }, NOW).tabId, 'b');
  assert.deepEqual(core.nextLock({ tabId: 'a', visible: true, at: NOW - 9000 }, me, NOW), { tabId: 'a', visible: true, at: NOW });
});
