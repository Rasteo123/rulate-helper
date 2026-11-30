const test = require('node:test');
const assert = require('node:assert/strict');
const { core, NOW } = require('./helpers');

const { MINUTE, HOUR, DAY } = core;
const parsedStock = (lastAt, stock = 3) => ({ ok: true, title: 'Книга', state: 'В работе', ownerUid: 4745, chapters: 10, stock, lastAt });
const parsedNoStock = (state = 'В работе', chapters = 10) => ({ ok: true, title: 'Книга', state, ownerUid: 4745, chapters, stock: 0, lastAt: null });
const rec = (over) => Object.assign(core.newRecord(over.id, over.title), over);

test('newRecord: пустая запись со статусом new', () => {
  assert.deepEqual(core.newRecord(5, 'Т'), { id: 5, title: 'Т', state: '', stock: 0, lastAt: null, status: 'new', checkAt: 0, checkedAt: 0, fails: 0, note: '' });
});

test('applyParse: отложка впереди — проверка через минуту после последней главы', () => {
  const r = core.applyParse(core.newRecord(1), parsedStock(NOW + DAY), NOW);
  assert.equal(r.status, 'stock');
  assert.equal(r.lastAt, NOW + DAY);
  assert.equal(r.checkAt, NOW + DAY + MINUTE);
  assert.equal(r.checkedAt, NOW);
  assert.equal(r.title, 'Книга');
});

test('applyParse: дата прошла меньше часа назад — повтор через 5 минут', () => {
  const r = core.applyParse(core.newRecord(1), parsedStock(NOW - 10 * MINUTE), NOW);
  assert.equal(r.status, 'stock');
  assert.equal(r.checkAt, NOW + 5 * MINUTE);
});

test('applyParse: дата прошла больше часа назад — stalled и повтор через час', () => {
  const r = core.applyParse(core.newRecord(1), parsedStock(NOW - 2 * HOUR), NOW);
  assert.equal(r.status, 'stalled');
  assert.equal(r.checkAt, NOW + HOUR);
  assert.equal(r.note, 'главы не вышли — таймер выключен?');
});

test('applyParse: часиков нет, «В работе» — finished, прежний lastAt остаётся', () => {
  const was = rec({ id: 1, status: 'stock', stock: 3, lastAt: NOW - MINUTE, checkAt: NOW });
  const r = core.applyParse(was, parsedNoStock(), NOW);
  assert.equal(r.status, 'finished');
  assert.equal(r.lastAt, NOW - MINUTE);
  assert.equal(r.stock, 0);
  assert.equal(r.checkAt, NOW + DAY);
});

test('applyParse: скрытая крестиком остаётся скрытой, пока нет новой отложки', () => {
  const hidden = rec({ id: 1, status: 'dismissed' });
  assert.equal(core.applyParse(hidden, parsedNoStock(), NOW).status, 'dismissed');
  assert.equal(core.applyParse(hidden, parsedStock(NOW + DAY), NOW).status, 'stock');
});

test('applyParse: «Завершён», другие состояния и пустая книга — done; новая отложка снимает done', () => {
  assert.equal(core.applyParse(core.newRecord(1), parsedNoStock('Завершён'), NOW).status, 'done');
  assert.equal(core.applyParse(core.newRecord(1), parsedNoStock('Ожидание новых глав'), NOW).status, 'done');
  assert.equal(core.applyParse(rec({ id: 1, status: 'done' }), parsedNoStock('В работе', 0), NOW).status, 'done');
  assert.equal(core.applyParse(rec({ id: 1, status: 'done' }), parsedStock(NOW + DAY), NOW).status, 'stock');
});

test('applyParse: новая книга без глав — ждём заливки, перечитаем через сутки', () => {
  const r = core.applyParse(core.newRecord(1), parsedNoStock('В работе', 0), NOW);
  assert.deepEqual([r.status, r.checkAt, r.note], ['new', NOW + DAY, 'глав пока нет — перечитаю через сутки']);
});

test('applyParse: пустое оглавление у книги, за которой следили, — сбой, а не done', () => {
  const r = core.applyParse(rec({ id: 1, status: 'stock', lastAt: NOW + DAY, stock: 5 }), parsedNoStock('В работе', 0), NOW);
  assert.deepEqual([r.status, r.fails, r.note], ['stock', 1, 'оглавление пустое — страница пришла не целиком?']);
});

test('applyParse: отложка пропала раньше срока — перепроверка через 10 минут, потом finished', () => {
  const was = rec({ id: 1, status: 'stock', stock: 40, lastAt: NOW + DAY, checkAt: NOW + DAY + MINUTE });
  const first = core.applyParse(was, parsedNoStock(), NOW);
  assert.deepEqual([first.status, first.stock, first.confirm, first.checkAt], ['stock', 40, true, NOW + 10 * MINUTE]);
  const second = core.applyParse(first, parsedNoStock(), NOW + 10 * MINUTE);
  assert.equal(second.status, 'finished');
  assert.equal(second.confirm, false);
  assert.equal(second.lastAt, NOW + 10 * MINUTE);
});

test('applyFailure: два сбоя не меняют статус, третий даёт error, удачный разбор обнуляет', () => {
  let r = rec({ id: 1, status: 'stock', lastAt: NOW + DAY });
  r = core.applyFailure(r, 'капча', NOW);
  assert.deepEqual([r.status, r.fails, r.note, r.checkAt], ['stock', 1, 'капча', NOW + 30 * MINUTE]);
  r = core.applyFailure(r, 'капча', NOW);
  assert.equal(r.status, 'stock');
  r = core.applyFailure(r, 'капча', NOW);
  assert.equal(r.status, 'error');
  r = core.applyParse(r, parsedStock(NOW + DAY), NOW);
  assert.deepEqual([r.status, r.fails, r.note], ['stock', 0, '']);
});

test('applyFailure: пауза перед повтором растёт вдвое и не больше суток', () => {
  let r = rec({ id: 1, status: 'error' });
  const waits = [];
  for (let i = 0; i < 8; i++) {
    r = core.applyFailure(r, 'сбой', NOW);
    waits.push((r.checkAt - NOW) / MINUTE);
  }
  assert.deepEqual(waits, [30, 60, 120, 240, 480, 960, 1440, 1440]);
});

test('bellModel: три книги с ошибкой — общее предупреждение про вёрстку', () => {
  const books = { 1: rec({ id: 1, status: 'error' }), 2: rec({ id: 2, status: 'error' }), 3: rec({ id: 3, status: 'error' }) };
  assert.deepEqual(core.bellModel(books, null, [], null, null, NOW).alerts, ['Не разбираю страницы 3 книг — возможно, Rulate поменял вёрстку']);
});

test('enqueue: без повторов, приоритет наименьший, notBefore наибольший', () => {
  let q = core.enqueue([], [{ id: 1, prio: 2 }, { id: 2, prio: 1, notBefore: 0 }]);
  q = core.enqueue(q, [{ id: 1, prio: 0, notBefore: NOW + 10000 }]);
  assert.deepEqual(q, [{ id: 1, prio: 0, notBefore: NOW + 10000 }, { id: 2, prio: 1, notBefore: 0 }]);
  assert.deepEqual(core.dequeue(q, 1), [{ id: 2, prio: 1, notBefore: 0 }]);
});

test('pickNext: действия пользователя, затем проверки по времени, затем новые книги, затем обход', () => {
  const queue = [{ id: 1, prio: 2, notBefore: 0 }, { id: 2, prio: 1, notBefore: 0 }, { id: 3, prio: 0, notBefore: NOW + 10000 }];
  const books = { 4: rec({ id: 4, status: 'stock', checkAt: NOW - 1 }) };
  assert.equal(core.pickNext(queue, books, NOW), 4);
  assert.equal(core.pickNext(queue, {}, NOW), 2);
  assert.equal(core.pickNext(queue, books, NOW + 10000), 3);
  assert.equal(core.pickNext(core.dequeue(core.dequeue(queue, 2), 3), {}, NOW), 1);
  assert.equal(core.pickNext([], {}, NOW), null);
});

test('crawlProgress считает оставшиеся задания обхода по метке, а не по приоритету', () => {
  const q = [{ id: 1, prio: 2, notBefore: 0, crawl: true }, { id: 2, prio: 1, notBefore: 0, crawl: true }, { id: 3, prio: 1, notBefore: 0 }];
  assert.deepEqual(core.crawlProgress({ total: 4, startedAt: NOW }, q), { done: 2, total: 4 });
  assert.equal(core.crawlProgress({ total: 3, startedAt: NOW }, []), null);
  assert.equal(core.crawlProgress(null, q), null);
});

test('enqueue: метка обхода переживает слияние с заданием «новая книга» и действием пользователя', () => {
  let q = core.enqueue([], [{ id: 1, prio: 1 }]);
  q = core.enqueue(q, [{ id: 1, prio: 2, crawl: true }]);
  assert.deepEqual(q, [{ id: 1, prio: 1, notBefore: 0, crawl: true }]);
  q = core.enqueue(q, [{ id: 1, prio: 0, notBefore: NOW }]);
  assert.deepEqual(q, [{ id: 1, prio: 0, notBefore: NOW, crawl: true }]);
});

test('incomeStale: нет числа, другой день по Москве, старше 15 минут', () => {
  const fresh = { mode: 1, value: 5, dateKey: '2026-09-24', at: NOW - 5 * MINUTE, error: null };
  assert.equal(core.incomeStale(null, NOW), true);
  assert.equal(core.incomeStale({ ...fresh, value: null }, NOW), true);
  assert.equal(core.incomeStale({ ...fresh, dateKey: '2026-09-23' }, NOW), true);
  assert.equal(core.incomeStale({ ...fresh, mode: 2, dateKey: '2026-09-23' }, NOW), false);
  assert.equal(core.incomeStale({ ...fresh, mode: 0, value: null }, NOW), false);
  assert.equal(core.incomeStale({ ...fresh, at: NOW - 16 * MINUTE }, NOW), true);
  assert.equal(core.incomeStale(fresh, NOW), false);
});

test('bellModel: списки, порядок, счётчики и предупреждения', () => {
  const books = {
    1: rec({ id: 1, status: 'finished', lastAt: 100, checkedAt: NOW - 5 }),
    2: rec({ id: 2, status: 'finished', lastAt: null }),
    3: rec({ id: 3, status: 'finished', lastAt: 200 }),
    4: rec({ id: 4, status: 'stock', lastAt: 300, checkedAt: NOW }),
    5: rec({ id: 5, status: 'stalled', lastAt: 50 }),
    6: rec({ id: 6, status: 'error', lastAt: null }),
    7: rec({ id: 7, status: 'done' }),
    8: rec({ id: 8, status: 'dismissed' }),
  };
  const m = core.bellModel(books, { total: 10, startedAt: 0 }, [{ id: 9, prio: 2, notBefore: 0, crawl: true }], { text: 'Беда', until: NOW + MINUTE }, { times: [], pausedUntil: NOW + HOUR }, NOW);
  assert.deepEqual(m.finished.map((b) => b.id), [3, 1, 2]);
  assert.deepEqual(m.tracking.map((b) => b.id), [5, 4, 6]);
  assert.equal(m.stockCount, 2);
  assert.deepEqual(m.progress, { done: 9, total: 10 });
  assert.equal(m.checkedAt, NOW);
  assert.deepEqual(m.alerts, ['Беда', 'Rulate просит подождать до 13:00 МСК']);
});

test('bellModel: пауза до завтра — в сообщении есть дата', () => {
  const m = core.bellModel({}, null, [], null, { times: [], pausedUntil: NOW + 20 * HOUR }, NOW);
  assert.deepEqual(m.alerts, ['Rulate просит подождать до 25 Сен 08:00 МСК']);
});

test('bellModel: истёкшее предупреждение не показывается, бан не дублируется паузой', () => {
  const ban = { text: 'Rulate: бан', until: NOW + DAY };
  assert.deepEqual(core.bellModel({}, null, [], ban, { times: [], pausedUntil: NOW + DAY }, NOW).alerts, ['Rulate: бан']);
  assert.deepEqual(core.bellModel({}, null, [], { text: 'старое', until: NOW - 1 }, null, NOW).alerts, []);
  assert.equal(core.bellModel({}, null, [], null, null, NOW).checkedAt, null);
});
