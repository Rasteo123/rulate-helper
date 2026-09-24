const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { core, NOW } = require('./helpers');

test('заголовок userscript: match, grants, noframes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'rulate-helper.user.js'), 'utf8');
  assert.match(src, /\/\/ @match\s+https:\/\/tl\.rulate\.ru\/\*/);
  for (const grant of ['GM_getValue', 'GM_setValue', 'GM_addValueChangeListener']) {
    assert.match(src, new RegExp(`// @grant\\s+${grant}\\b`));
  }
  assert.match(src, /\/\/ @noframes/);
});

test('заголовок userscript: обновления берутся из репозитория на GitHub', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'rulate-helper.user.js'), 'utf8');
  const raw = /https:\/\/raw\.githubusercontent\.com\/Rasteo123\/rulate-helper\/main\/rulate-helper\.user\.js/.source;
  assert.match(src, new RegExp(`// @updateURL\\s+${raw}`));
  assert.match(src, new RegExp(`// @downloadURL\\s+${raw}`));
  assert.match(src, /\/\/ @homepageURL\s+https:\/\/github\.com\/Rasteo123\/rulate-helper\b/);
});

test('parseScheduleText: обычный вид «22 Ноя в 14ч»', () => {
  assert.deepEqual(core.parseScheduleText(' 22 Ноя в 14ч'), { day: 22, month: 10, hour: 14, minute: 0 });
});

test('parseScheduleText: минуты «в 9:05» и «в 14ч 30м»', () => {
  assert.deepEqual(core.parseScheduleText('3 Окт в 9:05'), { day: 3, month: 9, hour: 9, minute: 5 });
  assert.deepEqual(core.parseScheduleText('3 Окт в 14ч 30м'), { day: 3, month: 9, hour: 14, minute: 30 });
});

test('parseScheduleText: май бывает «Май» и «Мая», регистр не важен', () => {
  assert.equal(core.parseScheduleText('1 Май в 16ч').month, 4);
  assert.equal(core.parseScheduleText('1 мая в 16ч').month, 4);
  assert.equal(core.parseScheduleText('1 СЕН в 16ч').month, 8);
});

test('parseScheduleText: незнакомое даёт null', () => {
  assert.equal(core.parseScheduleText('сегодня в 16ч'), null);
  assert.equal(core.parseScheduleText('22 Ноя'), null);
  assert.equal(core.parseScheduleText('22 Foo в 14ч'), null);
  assert.equal(core.parseScheduleText('32 Ноя в 14ч'), null);
  assert.equal(core.parseScheduleText('22 Ноя в 25ч'), null);
  assert.equal(core.parseScheduleText(null), null);
});

test('resolveScheduleDates: даты этого года по Москве', () => {
  const parts = ['24 Сен в 21ч', '3 Окт в 21ч', '12 Окт в 21ч'].map(core.parseScheduleText);
  assert.deepEqual(core.resolveScheduleDates(parts, NOW), [
    Date.UTC(2026, 8, 24, 18), Date.UTC(2026, 9, 3, 18), Date.UTC(2026, 9, 12, 18),
  ]);
  assert.deepEqual(core.resolveScheduleDates([], NOW), []);
});

test('resolveScheduleDates: декабрь → январь следующего года', () => {
  const now = Date.UTC(2026, 11, 20, 9);
  const parts = ['25 Дек в 16ч', '5 Янв в 16ч'].map(core.parseScheduleText);
  assert.deepEqual(core.resolveScheduleDates(parts, now), [Date.UTC(2026, 11, 25, 13), Date.UTC(2027, 0, 5, 13)]);
});

test('resolveScheduleDates: первая дата чуть в прошлом, уже после Нового года', () => {
  const now = Date.UTC(2027, 0, 2, 9);
  const parts = ['30 Дек в 16ч', '5 Янв в 16ч'].map(core.parseScheduleText);
  assert.deepEqual(core.resolveScheduleDates(parts, now), [Date.UTC(2026, 11, 30, 13), Date.UTC(2027, 0, 5, 13)]);
});

test('resolveScheduleDates: отложка длиннее года', () => {
  const parts = ['1 Окт в 16ч', '1 Дек в 16ч', '1 Фев в 16ч', '1 Окт в 16ч', '1 Янв в 16ч'].map(core.parseScheduleText);
  const years = core.resolveScheduleDates(parts, NOW).map((ms) => new Date(ms).getUTCFullYear());
  assert.deepEqual(years, [2026, 2026, 2027, 2027, 2028]);
});

test('resolveScheduleDates: глава с ручным временем не по порядку не сдвигает год', () => {
  const parts = ['28 Сен в 16ч', '5 Окт в 16ч', '30 Сен в 12ч', '1 Окт в 16ч'].map(core.parseScheduleText);
  const years = core.resolveScheduleDates(parts, NOW).map((ms) => new Date(ms).getUTCFullYear());
  assert.deepEqual(years, [2026, 2026, 2026, 2026]);
});

test('resolveScheduleDates: застрявшая отложка с датой в прошлом остаётся в прошлом', () => {
  const [ms] = core.resolveScheduleDates([core.parseScheduleText('1 Мар в 16ч')], NOW);
  assert.equal(ms, Date.UTC(2026, 2, 1, 13));
});

test('resolveScheduleDates: отложка, которая начнётся через 3–4 месяца, — следующий год, а не прошлый', () => {
  const [ms] = core.resolveScheduleDates([core.parseScheduleText('10 Янв в 16ч')], NOW);
  assert.equal(ms, Date.UTC(2027, 0, 10, 13));
});

test('resolveScheduleDates: первая дата в январе, пока на дворе декабрь, — следующий год', () => {
  const [ms] = core.resolveScheduleDates([core.parseScheduleText('5 Янв в 16ч')], Date.UTC(2026, 11, 20, 9));
  assert.equal(ms, Date.UTC(2027, 0, 5, 13));
});

test('mskDay: год дописывается, только если он не текущий', () => {
  assert.equal(core.mskDay(Date.UTC(2026, 9, 12, 18), NOW), '12 Окт');
  assert.equal(core.mskDay(Date.UTC(2027, 9, 12, 18), NOW), '12 Окт 2027');
  assert.equal(core.mskDay(Date.UTC(2027, 9, 12, 18)), '12 Окт');
});

test('mskDateKey, mskTime, mskDay, mskDayMonth считают по Москве', () => {
  const t = Date.UTC(2026, 8, 24, 21, 30); // 00:30 МСК 25.09
  assert.equal(core.mskDateKey(t), '2026-09-25');
  assert.equal(core.mskTime(t), '00:30');
  assert.equal(core.mskDay(t), '25 Сен');
  assert.equal(core.mskDayMonth(t), '25.09');
});

test('formatMoney: пробел между тысячами и две цифры после точки', () => {
  assert.equal(core.formatMoney(10833.64), '10\u00a0833.64');
  assert.equal(core.formatMoney(0), '0.00');
  assert.equal(core.formatMoney(312.40), '312.40');
  assert.equal(core.formatMoney(1234567.5), '1\u00a0234\u00a0567.50');
});

test('pluralRu', () => {
  const f = (n) => core.pluralRu(n, 'книга', 'книги', 'книг');
  assert.deepEqual([1, 2, 5, 11, 21, 22, 25, 111].map(f), ['книга', 'книги', 'книг', 'книг', 'книга', 'книги', 'книг', 'книг']);
});
