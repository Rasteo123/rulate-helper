# Rulate Helper — план реализации

> **Внимание.** Код в задачах ниже — первая версия. После ревью 24.09.2026 скрипт исправлен: блокировка статистики между вкладками, повторы возврата, защита от ложной тревоги, год у дат и мелочи. Актуальный код — в `rulate-helper.user.js` и тестах, а не здесь. Не собирайте скрипт заново по этому плану.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель:** Tampermonkey-скрипт для tl.rulate.ru, который показывает под балансом доход за сегодня и зажигает колокольчик, когда отложка книги закончилась и пора ставить «Завершён».

**Архитектура:** Один файл `rulate-helper.user.js` без сборки. Внутри IIFE код разбит на разделы по строкам-маркерам: чистые функции (время, разбор страниц, решения по книге), сеть (темп, ответы Rulate, хранилище, блокировка вкладок), задания (статистика, книги, главный цикл), интерфейс и запуск. Каждый раздел кладёт свои функции в объект `api`. В Node `api` уходит в `module.exports`, в Tampermonkey вызывается `boot()`.

**Стек:** ES2020 в браузере, `fetch` и `DOMParser`, хранилище `GM_*`. Тесты — `node --test` (Node 22) и jsdom, единственная dev-зависимость.

**Спек:** `docs/superpowers/specs/2026-09-24-rulate-helper-design.md`

## Общие ограничения

- Папка проекта — `~/dev/rulate-helper`. Все пути ниже считаются от неё.
- Один файл `rulate-helper.user.js`. В рантайме никаких внешних библиотек; jsdom нужен только тестам.
- Заголовок: `@match https://tl.rulate.ru/*`, `@grant GM_getValue`, `@grant GM_setValue`, `@grant GM_addValueChangeListener`, `@run-at document-idle`, `@noframes`.
- Темп: не больше 8 запросов в минуту и не больше трёх подряд. На 429 или 403 со «слишком часто» / «слишком много» — пауза на срок из Retry-After, но не меньше 10 минут. На «Вы забанены на сайте» — сутки без запросов.
- Время Rulate московское: UTC+3, без летнего. Хранится абсолютное время в миллисекундах.
- В колокольчик попадают только книги в состоянии «В работе», у которых на странице есть `dl.info`, `h1`, хотя бы одна строка `tr.chapter_row` и нет ни одной `i.icon-time`.
- Скрипт никогда не отправляет формы книг и не меняет их состояние. Его POST-запросы идут только на `/users/{uid}/stat`: переключить выбор и вернуть его.
- Тексты интерфейса — ровно как в коде ниже.
- Шаги «Коммит» выполняются, только если пользователь разрешил завести git-репозиторий в папке проекта. Иначе шаг пропускается.

## Файлы

| Файл | Что в нём |
|---|---|
| `rulate-helper.user.js` | сам скрипт, разделы по маркерам |
| `package.json`, `.gitignore` | `npm test`, jsdom в devDependencies, `node_modules/` вне git |
| `tests/helpers.js` | загрузка скрипта, фикстуры, `docFrom`, `NOW`, поддельные GM, ctx и сервер статистики |
| `tests/fixtures/*.html` | урезанные настоящие страницы Rulate |
| `tests/time.test.js` | время и тексты (задача 1) |
| `tests/parse.test.js` | разбор страниц (задача 2) |
| `tests/decide.test.js` | решения по книге, очередь, модель колокольчика (задача 3) |
| `tests/net.test.js` | темп, ответы Rulate, хранилище, блокировка (задача 4) |
| `tests/stat.test.js` | переключение и возврат статистики, доход, список книг (задача 5) |
| `tests/loop.test.js` | чтение книг и главный цикл (задача 6) |
| `tests/ui.test.js` | строка дохода и колокольчик (задача 7) |
| `tests/boot.test.js` | страница книги и формы (задача 8) |

Маркеры в скрипте. Каждая задача вставляет свой код сразу после своего маркера, перед следующим:

```
  // ---- core: time & text ----      задача 1
  // ---- core: page parsers ----     задача 2
  // ---- core: decisions ----        задача 3
  // ---- runtime: network ----       задача 4
  // ---- runtime: stat view ----     задача 5
  // ---- runtime: books & loop ----  задача 6
  // ---- ui ----                     задача 7
  // ---- boot ----                   задача 8
  // ---- exports ----
```

---

### Задача 1: каркас, время и тексты

**Files:**
- Create: `package.json`, `.gitignore`, `rulate-helper.user.js`, `tests/helpers.js`, `tests/time.test.js`

**Interfaces:**
- Consumes: ничего.
- Produces: в `api` — `MINUTE`, `HOUR`, `DAY`, `clean(s) → string`, `mskToUtc(year, month, day, hour, minute) → ms`, `mskParts(ms) → {year, month, day, hour, minute}`, `mskDateKey(ms) → 'YYYY-MM-DD'`, `mskTime(ms) → 'HH:MM'`, `mskDay(ms) → '12 Окт'`, `mskDayMonth(ms) → '24.09'`, `parseScheduleText(text) → {day, month, hour, minute} | null`, `resolveScheduleDates(parts, nowMs) → number[]`, `formatMoney(n) → '1 328.12'` (между тысячами U+00A0), `pluralRu(n, one, few, many) → string`. В `tests/helpers.js` — `core`, `NOW` (24.09.2026 12:00 МСК), `fixture(name)`, `docFrom(html)`, `JSDOM`.

- [ ] **Шаг 1: `package.json`, `.gitignore` и jsdom**

`package.json`:

```json
{
  "name": "rulate-helper",
  "version": "1.0.0",
  "private": true,
  "description": "Tampermonkey-скрипт для tl.rulate.ru: доход за день и слежка за отложкой",
  "scripts": {
    "test": "node --test"
  }
}
```

`.gitignore`:

```
node_modules/
```

Run: `cd ~/dev/rulate-helper && npm install --save-dev jsdom`
Expected: в `package.json` появляется `devDependencies.jsdom`, создаётся `package-lock.json`.

- [ ] **Шаг 2: каркас скрипта**

`rulate-helper.user.js`:

```js
// ==UserScript==
// @name         Rulate Helper: доход и отложка
// @namespace    Rasteo123/rulate-helper
// @version      1.0.0
// @description  Доход за сегодня под балансом и колокольчик, когда отложка книги закончилась
// @match        https://tl.rulate.ru/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const api = {};

  // ---- core: time & text ----

  // ---- core: page parsers ----

  // ---- core: decisions ----

  // ---- runtime: network ----

  // ---- runtime: stat view ----

  // ---- runtime: books & loop ----

  // ---- ui ----

  // ---- boot ----

  function boot() {
    // Настоящий запуск появится в задаче 8.
  }

  // ---- exports ----

  if (typeof GM_getValue === 'undefined' && typeof module === 'object' && module && module.exports) {
    module.exports = api;
    return;
  }
  boot();
})();
```

- [ ] **Шаг 3: `tests/helpers.js`**

```js
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const H = module.exports;

H.JSDOM = JSDOM;
H.core = require('../rulate-helper.user.js');
H.NOW = Date.UTC(2026, 8, 24, 9, 0); // 24.09.2026, 12:00 МСК
H.fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
H.docFrom = (html) => new JSDOM(html).window.document;
```

- [ ] **Шаг 4: падающие тесты `tests/time.test.js`**

```js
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
```

- [ ] **Шаг 5: убедиться, что тесты падают**

Run: `npm test -- tests/time.test.js` (или `node --test tests/time.test.js`)
Expected: FAIL, `TypeError: core.parseScheduleText is not a function`. Тест заголовка проходит.

- [ ] **Шаг 6: реализация — сразу после `// ---- core: time & text ----`**

```js
  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const MSK_OFFSET = 3 * HOUR;
  const MONTHS = { янв: 0, фев: 1, мар: 2, апр: 3, май: 4, мая: 4, июн: 5, июл: 6, авг: 7, сен: 8, окт: 9, ноя: 10, дек: 11 };
  const MONTH_LABELS = ['Янв', 'Фев', 'Мар', 'Апр', 'Мая', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
  const SCHEDULE_RE = /(\d{1,2})\s+([А-Яа-яЁё]{3,})\.?\s+в\s+(\d{1,2})(?:\s*ч(?:\s*(\d{1,2})\s*м)?|:(\d{2}))/;

  const pad2 = (n) => String(n).padStart(2, '0');
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  function mskToUtc(year, month, day, hour, minute) {
    return Date.UTC(year, month, day, hour, minute) - MSK_OFFSET;
  }

  function mskParts(ms) {
    const d = new Date(ms + MSK_OFFSET);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
  }

  function mskDateKey(ms) {
    const p = mskParts(ms);
    return `${p.year}-${pad2(p.month + 1)}-${pad2(p.day)}`;
  }

  function mskTime(ms) {
    const p = mskParts(ms);
    return `${pad2(p.hour)}:${pad2(p.minute)}`;
  }

  function mskDay(ms) {
    const p = mskParts(ms);
    return `${p.day} ${MONTH_LABELS[p.month]}`;
  }

  function mskDayMonth(ms) {
    const p = mskParts(ms);
    return `${pad2(p.day)}.${pad2(p.month + 1)}`;
  }

  function parseScheduleText(text) {
    const m = SCHEDULE_RE.exec(String(text == null ? '' : text).replace(/\u00a0/g, ' '));
    if (!m) return null;
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    const day = Number(m[1]);
    const hour = Number(m[3]);
    const minute = Number(m[4] || m[5] || 0);
    if (month === undefined || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
    return { day, month, hour, minute };
  }

  // Года на Rulate нет. Первую дату ставим в ближайший к сегодня год,
  // дальше по оглавлению год растёт, когда месяц уменьшается.
  function resolveScheduleDates(parts, nowMs) {
    if (!parts.length) return [];
    const nowYear = mskParts(nowMs).year;
    const first = parts[0];
    let year = nowYear;
    let best = Infinity;
    for (const y of [nowYear - 1, nowYear, nowYear + 1]) {
      const dist = Math.abs(mskToUtc(y, first.month, first.day, first.hour, first.minute) - nowMs);
      if (dist < best) {
        best = dist;
        year = y;
      }
    }
    let prevMonth = first.month;
    return parts.map((p) => {
      if (p.month < prevMonth) year += 1;
      prevMonth = p.month;
      return mskToUtc(year, p.month, p.day, p.hour, p.minute);
    });
  }

  function formatMoney(value) {
    const [int, frac] = Math.abs(value).toFixed(2).split('.');
    return (value < 0 ? '-' : '') + int.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0') + '.' + frac;
  }

  function pluralRu(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  }

  Object.assign(api, {
    MINUTE, HOUR, DAY, clean, mskToUtc, mskParts, mskDateKey, mskTime, mskDay, mskDayMonth,
    parseScheduleText, resolveScheduleDates, formatMoney, pluralRu,
  });
```

- [ ] **Шаг 7: тесты проходят**

Run: `node --test tests/time.test.js`
Expected: PASS, 12 тестов.

- [ ] **Шаг 8: Коммит**

```bash
git add package.json package-lock.json .gitignore rulate-helper.user.js tests/helpers.js tests/time.test.js
git commit -m "feat: каркас скрипта, московское время и разбор дат отложки"
```

---

### Задача 2: разбор страниц Rulate

**Files:**
- Create: `tests/fixtures/book-stock.html`, `tests/fixtures/book-done.html`, `tests/fixtures/stat-today.html`, `tests/fixtures/header.html`, `tests/parse.test.js`
- Modify: `rulate-helper.user.js` (после маркера `// ---- core: page parsers ----`), `tests/helpers.js` (дописать в конец)

**Interfaces:**
- Consumes: `clean`, `parseScheduleText`, `resolveScheduleDates` (задача 1).
- Produces: `parseUid(doc) → number | null`; `parseBookPage(doc, nowMs) → {ok: true, title, state, ownerUid, chapters, stock, lastAt} | {ok: false, reason}`; `parseStatPage(doc) → {period, forBooks, by, start, end, books, income, bookIds}` — `period`, `forBooks`, `by` числа или `null`, `income` число или `null`, `bookIds` массив номеров без повторов. В helpers — `activeNoStockHtml()`: страница книги «В работе» без глав с часиками.

Фикстуры сняты с настоящих страниц 24.09.2026. Ник владельца заменён на `Owner`, баланс — на `1 234.56`, суммы статистики выдуманы, `csrf_token` и `onclick` вычищены.

- [ ] **Шаг 1: `tests/fixtures/book-stock.html`**

```html
<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Ранобэ | Rulate</title></head><body>
<h1> <span itemprop="name">Боевой континент 2: Я, Хо Юйхао, с самого начала отказываюсь от Тяньмэна!</span> </h1>
<div class="tools"><h5>Перевод</h5>
<dl class="info"> <dt>Состояние перевода:</dt> <dd> <span>В работе</span> </dd> <dt>Перевод:</dt> <dd>текст с китайского на русский</dd> <dt>Создан:</dt> <dd> 22 сент. 2026 г., владелец: <a href="/users/4745" class="user user-inactive">Owner</a> (<a href="/users/4745/karma" style="color: green">карма: 4</a>, <a href="/users/4745/blog">блог: 0</a>) <br> </dd> <dt>Просмотров:</dt> <dd> 550 <a href="/book/246540/stat">Подробная статистика</a> </dd> <dt>Ваш статус:</dt><dd>Вы – создатель этого перевода.</dd> </dl>
</div>
<table class="table table-condensed table-striped">
<thead><tr> <th><i class="icon-book" title="Подписка"></i></th> <th class="t">Название</th> <th>Стат.</th> <th>Актив.</th> <th colspan="2">Готово</th> <th class="e"></th> <th><i class="icon-shopping-cart"></i></th> <th>$</th> <th></th> <th><i class="icon-comment"></i></th> <th><i class="icon-heart"></i></th> <th></th> <th></th></tr></thead>
<tbody>
<tr id="c_36001906" data-id="36001906" class="chapter_row "><td></td><td class="t"><a href="/book/246540/36001906">Глава 1: «Я – Хо Юйхао»</a></td><td><img src="/i/done.png" width="24" alt="готово" title="готово"></td><td><time datetime="2026-09-23T19:54:46+03:00" title="23 сент. 2026 г., 19:54">23 час.</time></td><td title="КП=1.0" class="r">100% <small>(1 / 1)</small></td><td><a href="/book/246540/36001906/ready_new" class="btn btn-small btn-info" title="Получить готовый перевод.">читать</a></td><td><a href="/book/246540/36001906/edit" title="Редактировать"><i class="icon-pencil"></i></a></td><td style="text-align:center"></td><td style="text-align:center"></td><td>23 / 0</td><td>0</td><td>6</td><td><button type="button" data-action="seen" class="btn btn-small " data-target-id="36001906" title="Отметить непрочитанным">👁</button></td><td><input type="checkbox" name="download_chapter[]" value="36001906" class="download_chapter"></td></tr>
<tr id="c_36001907" data-id="36001907" class="chapter_row "><td></td><td class="t"><a href="/book/246540/36001907">Глава 2: «Похожие судьбы, разные люди, встреча, предначертанная свыше»</a></td><td><img src="/i/done.png" width="24" alt="готово" title="готово"></td><td><time datetime="2026-09-23T19:54:46+03:00" title="23 сент. 2026 г., 19:54">23 час.</time></td><td title="КП=1.0" class="r">100% <small>(1 / 1)</small></td><td><a href="/book/246540/36001907/ready_new" class="btn btn-small btn-info" title="Получить готовый перевод.">читать</a></td><td><a href="/book/246540/36001907/edit" title="Редактировать"><i class="icon-pencil"></i></a></td><td style="text-align:center"></td><td style="text-align:center"></td><td>17 / 0</td><td>0</td><td>5</td><td><button type="button" data-action="seen" class="btn btn-small " data-target-id="36001907" title="Отметить непрочитанным">👁</button></td><td><input type="checkbox" name="download_chapter[]" value="36001907" class="download_chapter"></td></tr>
<tr id="c_36001957" data-id="36001957" class="chapter_row "><td><input type="checkbox" name="chapter[]" value="36001957" disabled="" data-price="5" data-cents="500" data-cents-discount="450"> </td><td class="t"><a href="/book/246540/36001957">Глава 51: «Сюань на пороге смерти, Лэсюань в горе, Чицай рыдает»</a> &nbsp; <i class="icon-time"></i> 24 Сен в 21ч</td><td><img src="/i/edit.png" width="24" alt="редактируется" title="редактируется"></td><td><time datetime="2026-09-23T19:54:49+03:00" title="23 сент. 2026 г., 19:54">23 час.</time></td><td title="КП=1.0" class="r">100% <small>(1 / 1)</small></td><td><a href="/book/246540/36001957/ready_new" class="btn btn-small btn-info" title="Получить готовый перевод.">читать</a></td><td><a href="/book/246540/36001957/edit" title="Редактировать"><i class="icon-pencil"></i></a></td><td style="text-align:center">0 (0)</td><td style="text-align:center">0</td><td>0 / 0</td><td>0</td><td>0</td><td><button type="button" data-action="seen" class="btn btn-small " data-target-id="36001957" title="Отметить непрочитанным">👁</button></td><td><input type="checkbox" name="download_chapter[]" value="36001957" class="download_chapter"></td></tr>
<tr id="c_36002099" data-id="36002099" class="chapter_row "><td><input type="checkbox" name="chapter[]" value="36002099" disabled="" data-price="5" data-cents="500" data-cents-discount="450"> </td><td class="t"><a href="/book/246540/36002099">Глава 192: «Сокрушительная мощь сопряжённой матричной духовной пушки»</a> &nbsp; <i class="icon-time"></i> 3 Окт в 21ч</td><td><img src="/i/edit.png" width="24" alt="редактируется" title="редактируется"></td><td><time datetime="2026-09-23T19:54:59+03:00" title="23 сент. 2026 г., 19:54">23 час.</time></td><td title="КП=1.0" class="r">100% <small>(1 / 1)</small></td><td><a href="/book/246540/36002099/ready_new" class="btn btn-small btn-info" title="Получить готовый перевод.">читать</a></td><td><a href="/book/246540/36002099/edit" title="Редактировать"><i class="icon-pencil"></i></a></td><td style="text-align:center">0 (0)</td><td style="text-align:center">0</td><td>0 / 0</td><td>0</td><td>0</td><td><button type="button" data-action="seen" class="btn btn-small " data-target-id="36002099" title="Отметить непрочитанным">👁</button></td><td><input type="checkbox" name="download_chapter[]" value="36002099" class="download_chapter"></td></tr>
<tr id="c_36002240" data-id="36002240" class="chapter_row "><td><input type="checkbox" name="chapter[]" value="36002240" disabled="" data-price="5" data-cents="500" data-cents-discount="450"> </td><td class="t"><a href="/book/246540/36002240">Глава 333: «Финал»</a> &nbsp; <i class="icon-time"></i> 12 Окт в 21ч</td><td><img src="/i/edit.png" width="24" alt="редактируется" title="редактируется"></td><td><time datetime="2026-09-23T19:55:10+03:00" title="23 сент. 2026 г., 19:55">23 час.</time></td><td title="КП=1.0" class="r">100% <small>(1 / 1)</small></td><td><a href="/book/246540/36002240/ready_new" class="btn btn-small btn-info" title="Получить готовый перевод.">читать</a></td><td><a href="/book/246540/36002240/edit" title="Редактировать"><i class="icon-pencil"></i></a></td><td style="text-align:center">0 (0)</td><td style="text-align:center">0</td><td>0 / 0</td><td>0</td><td>0</td><td><button type="button" data-action="seen" class="btn btn-small " data-target-id="36002240" title="Отметить непрочитанным">👁</button></td><td><input type="checkbox" name="download_chapter[]" value="36002240" class="download_chapter"></td></tr>
</tbody></table>
</body></html>
```

- [ ] **Шаг 2: `tests/fixtures/book-done.html`**

```html
<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Ранобэ | Rulate</title></head><body>
<h1> <span itemprop="name">Ван Пис: Начал с того, что увёл дочь у Кайдо</span> </h1>
<div class="tools"><h5>Перевод</h5>
<dl class="info"> <dt>Состояние перевода:</dt> <dd> <span style="color: green;">Завершён</span> </dd> <dt>Перевод:</dt> <dd>текст с китайского на русский</dd> <dt>Создан:</dt> <dd> 06 июля 2026 г., владелец: <a href="/users/4745" class="user user-inactive">Owner</a> (<a href="/users/4745/karma" style="color: green">карма: 4</a>, <a href="/users/4745/blog">блог: 0</a>) <br> </dd> </dl>
</div>
<table class="table table-condensed table-striped">
<thead><tr> <th></th> <th class="t">Название</th> <th>Стат.</th> <th>Актив.</th> <th colspan="2">Готово</th> <th class="e"></th> <th></th> <th>$</th> <th></th> <th></th> <th></th> <th></th> <th></th></tr></thead>
<tbody>
<tr id="c_25868014" data-id="25868014" class="chapter_row "><td><input type="checkbox" name="chapter[]" value="25868014" disabled="" data-price="6" data-cents="600" data-cents-discount="540"> </td><td class="t"><a href="/book/206071/25868014">Глава 557. Последствия</a></td><td><img src="/i/done.png" width="24" alt="готово" title="готово"></td><td><time datetime="2026-09-21T16:00:22+03:00" title="21 сент. 2026 г., 16:00">3 дней.</time></td><td title="КП=1.0" class="r">100% <small>(1 / 1)</small></td><td><a href="/book/206071/25868014/ready_new" class="btn btn-small btn-info" title="Получить готовый перевод.">читать</a></td><td><a href="/book/206071/25868014/edit" title="Редактировать"><i class="icon-pencil"></i></a></td><td style="text-align:center">2 (1)</td><td style="text-align:center">4.62</td><td>2 / 1</td><td>0</td><td>0</td><td><button type="button" data-action="seen" class="btn btn-small " data-target-id="25868014" title="Отметить непрочитанным">👁</button></td><td><input type="checkbox" name="download_chapter[]" value="25868014" class="download_chapter"></td></tr>
<tr id="c_25868015" data-id="25868015" class="chapter_row "><td><input type="checkbox" name="chapter[]" value="25868015" disabled="" data-price="6" data-cents="600" data-cents-discount="540"> </td><td class="t"><a href="/book/206071/25868015">Глава 558. Свадьба (Финал)</a></td><td><img src="/i/done.png" width="24" alt="готово" title="готово"></td><td><time datetime="2026-09-21T16:00:22+03:00" title="21 сент. 2026 г., 16:00">3 дней.</time></td><td title="КП=1.0" class="r">100% <small>(1 / 1)</small></td><td><a href="/book/206071/25868015/ready_new" class="btn btn-small btn-info" title="Получить готовый перевод.">читать</a></td><td><a href="/book/206071/25868015/edit" title="Редактировать"><i class="icon-pencil"></i></a></td><td style="text-align:center">2 (1)</td><td style="text-align:center">4.62</td><td>2 / 1</td><td>0</td><td>0</td><td><button type="button" data-action="seen" class="btn btn-small " data-target-id="25868015" title="Отметить непрочитанным">👁</button></td><td><input type="checkbox" name="download_chapter[]" value="25868015" class="download_chapter"></td></tr>
</tbody></table>
</body></html>
```

- [ ] **Шаг 3: `tests/fixtures/stat-today.html`**

```html
<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Статистика по переводам :: Tl.Rulate.ru</title></head><body>
<div class="main-header-avatar_dropdown-menu"><a href="/users/4745">Профиль</a> <a href="/users/4745/stat">Статистика по работам</a></div>
<h1>Статистика по переводам</h1>
<form method="post"> <div class="control-group"> <div class="btn-group"> <button type="submit" name="period" value="1" class="btn btn-primary active">Сегодня</button> <button type="submit" name="period" value="2" class="btn ">Месяц</button> <button type="submit" name="period" value="0" class="btn ">Всё время</button> <a href="#" class="btn ">Произвольный период</a> </div> </div> </form>
<form method="post" id="custom_period" class="form-inline hide"> <span class="input-daterange" id="datepicker"> <input type="text" class="input-small" name="start" value=""> <span class="add-on"> - </span> <input type="text" class="input-small" name="end" value=""> </span> <button type="submit" name="period" class="btn btn-primary" value="3">Показать</button> </form>
<form method="post"> <div class="control-group"> <label class="control-label">Переводы:</label> <div class="controls"> <div class="btn-group"> <button type="submit" name="for_books" value="0" class="btn btn-small btn-success active">Все</button> <button type="submit" name="for_books" value="1" class="btn btn-small ">В работе</button> <a href="#" class="btn btn-small ">Произвольный список</a> </div> </div> </div> </form>
<form method="post" id="custom_books" class="hide"> <div class="control-group"> <div class="controls"> <input class="span6" name="books" id="books" type="text" value=""> </div> </div> <button type="submit" name="for_books" class="btn btn-success" value="2">Сохранить</button> </form>
<form method="post"> <div class="control-group"> <label class="control-label">Разбивка статистики:</label> <div class="controls"> <label class="radio"> <input type="radio" name="by" value="0"> общая </label> <label class="radio"> <input type="radio" name="by" value="1"> по дням </label> <label class="radio"> <input type="radio" name="by" value="2" checked="checked"> по переводам </label> </div> </div> </form>
<a href="/users/4745" class="btn btn-warning">В профиль</a> <a href="/users/4745/statExport" class="btn btn-success">Экспорт в CSV</a>
<table class="table table-condensed table-striped tablesorter">
<thead> <tr> <th> Перевод </th> <th>Просмотры</th> <th>Доход</th> <th>Сбор на главы</th> <th>Покупки</th> <th>Абонементы</th> <th>Аудио</th> <th>Лайки</th> <th>Спасибо</th> <th>Закладки</th> <th>Рейтинг</th> </tr> </thead>
<tbody>
<tr> <td> <a href="/book/231602/stat">Reincarnated as an Evil Dragon: I’m Really Not a World Boss! / Перерождение в злого дракона: Я правда не мировой босс!</a> </td> <td>421</td> <td>100.50</td> <td>0.00</td> <td>3</td> <td>1</td> <td>0</td> <td>0</td> <td>48</td> <td>6</td> <td>2697</td> </tr>
<tr> <td> <a href="/book/246540/stat">Douluo Dalu 2: I, Huo Yuhao, Reject Tianmeng from the Very Beginning! / Боевой континент 2: Я, Хо Юйхао, с самого начала отказываюсь от Тяньмэна!</a> </td> <td>383</td> <td>20.00</td> <td>0.00</td> <td>0</td> <td>2</td> <td>0</td> <td>7</td> <td>97</td> <td>9</td> <td>21863</td> </tr>
<tr> <td> <a href="/book/246661/stat">Fairy Tail: My drawings come to life / Хвост Феи: Моя магия оживляет рисунки!</a> </td> <td>201</td> <td>0.00</td> <td>0.00</td> <td>0</td> <td>0</td> <td>0</td> <td>5</td> <td>13</td> <td>4</td> <td>37291</td> </tr>
</tbody>
<tfoot> <tr> <td>Всего</td> <td>1005</td> <td>120.50</td> <td>0.00</td> <td>3</td> <td>3</td> <td>0</td> <td>12</td> <td>158</td> <td>19</td> <td></td> </tr> </tfoot>
</table>
</body></html>
```

- [ ] **Шаг 4: `tests/fixtures/header.html`**

```html
<header class="main-header">
<div class="main-header-inner">
<div class="main-header-left_menu"><a href="/" class="main-header-logo">RL</a></div>
<div class="main-header-menu"></div>
<div class="main-header-right_menu">
<div class="header-item"><form class="form-search" method="get" action="/search"></form></div>
<div class="header-item header-icon-item"><button type="button" id="header-theme-toggle" class="header-theme-toggle" title="Переключить тему"><svg viewBox="0 0 24 24"></svg></button></div>
<div class="header-item bookmarks header-icon-item"><a href="/bookmarks"><svg viewBox="0 0 24 24" aria-hidden="true"></svg></a></div>
<div class="header-item_dropdown notifications header-icon-item"><button class="main-header-notifications" id="roulette-trigger"><svg viewBox="0 0 24 24" aria-hidden="true"></svg></button><span id="roulette-count" style="display:none"></span></div>
<div class="header-item_dropdown notifications header-icon-item"><button class="main-header-notifications"><svg class="main-header-notifications_icon" viewBox="0 0 24 24" aria-hidden="true"></svg></button><div style="direction: rtl;"><div class="main-header-notifications_dropdown-menu" style="visibility: hidden;"><a href="/messages">Почта <b></b></a><a href="/my/notices">Оповещения <b></b></a></div></div><span><b></b></span></div>
<div class="main-header-profile">
<div class="header-item_dropdown"><button class="main-header-avatar"><img src="/i/upic/avatar.webp"></button>
<div style="direction: rtl;"><div class="main-header-avatar_dropdown-menu" style="visibility: hidden;">
<a href="/users/4745">Профиль</a>
<a href="/payments"><div class="main-header-avatar_dropdown-menu_payments"><span>Пополнить</span><div class="main-header-avatar_dropdown-menu_payments-balance"><span>1 234.56</span><svg viewBox="-35 -60 612 612" aria-hidden="true"></svg></div></div></a>
<a href="/users/4745/subscriptions">Подписки</a>
<a href="/users/4745/stat">Статистика по работам</a>
<a href="/register/settings">Настройки</a>
<a href="#" id="theme-toggle-menu"><span id="theme-toggle-text">☀️ Светлая тема</span></a>
<a href="/logout">Выход</a>
</div></div></div>
<div class="main-header-balance"><a href="/payments" style="text-decoration: none; display: flex; align-items: center; line-height: 1.19;"><svg viewBox="-35 -60 612 612" aria-hidden="true"></svg><span>1 234.56</span></a></div>
</div>
</div>
</div>
</header>
```

- [ ] **Шаг 5: дописать в конец `tests/helpers.js`**

```js
// Страница книги «В работе» без глав с часиками: отложка только что кончилась.
H.activeNoStockHtml = () => {
  const dom = new JSDOM(H.fixture('book-stock.html'));
  for (const icon of dom.window.document.querySelectorAll('td.t i.icon-time')) {
    while (icon.nextSibling) icon.nextSibling.remove();
    icon.remove();
  }
  return dom.serialize();
};
```

- [ ] **Шаг 6: падающие тесты `tests/parse.test.js`**

```js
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

test('parseStatPage: «Сегодня», «Все», «по переводам»', () => {
  const s = core.parseStatPage(docFrom(fixture('stat-today.html')));
  assert.equal(s.period, 1);
  assert.equal(s.forBooks, 0);
  assert.equal(s.by, 2);
  assert.equal(s.income, 120.5);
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
  assert.deepEqual(s, { period: null, forBooks: null, by: null, start: '', end: '', books: '', income: null, bookIds: [] });
});
```

- [ ] **Шаг 7: убедиться, что тесты падают**

Run: `node --test tests/parse.test.js`
Expected: FAIL, `TypeError: core.parseUid is not a function`.

- [ ] **Шаг 8: реализация — сразу после `// ---- core: page parsers ----`**

```js
  const USER_HREF = /^\/users\/(\d+)$/;

  function parseUid(doc) {
    for (const a of doc.querySelectorAll('.main-header-avatar_dropdown-menu a[href]')) {
      const m = USER_HREF.exec(a.getAttribute('href'));
      if (m) return Number(m[1]);
    }
    return null;
  }

  function parseBookPage(doc, nowMs) {
    const h1 = doc.querySelector('h1');
    const stateDt = Array.from(doc.querySelectorAll('dl.info dt')).find((dt) => /Состояние перевода/.test(dt.textContent));
    if (!h1 || !stateDt) {
      return { ok: false, reason: 'пришла не та страница: нет названия или «Состояния перевода»' };
    }
    const stateDd = stateDt.nextElementSibling;
    const state = stateDd && stateDd.tagName === 'DD' ? clean(stateDd.textContent) : '';
    let ownerUid = null;
    for (const a of stateDt.parentElement.querySelectorAll('a[href]')) {
      const m = USER_HREF.exec(a.getAttribute('href'));
      if (m) {
        ownerUid = Number(m[1]);
        break;
      }
    }
    const rows = Array.from(doc.querySelectorAll('tr.chapter_row'));
    const parts = [];
    for (const row of rows) {
      const icon = row.querySelector('td.t i.icon-time');
      if (!icon) continue;
      let text = '';
      for (let n = icon.nextSibling; n; n = n.nextSibling) text += n.textContent;
      const p = parseScheduleText(text);
      if (!p) return { ok: false, reason: `не понял дату «${clean(text)}»` };
      parts.push(p);
    }
    const dates = resolveScheduleDates(parts, nowMs);
    return {
      ok: true,
      title: clean(h1.textContent),
      state,
      ownerUid,
      chapters: rows.length,
      stock: parts.length,
      lastAt: dates.length ? Math.max(...dates) : null,
    };
  }

  function parseStatPage(doc) {
    const attr = (selector) => {
      const el = doc.querySelector(selector);
      return el ? el.getAttribute('value') || '' : '';
    };
    const active = (name) => {
      const el = doc.querySelector(`button.active[name="${name}"]`);
      return el ? Number(el.getAttribute('value')) : null;
    };
    const start = attr('#custom_period input[name="start"]');
    const end = attr('#custom_period input[name="end"]');
    const books = attr('#custom_books input[name="books"]');
    let period = active('period');
    if (period === null && start && end) period = 3;
    let forBooks = active('for_books');
    if (forBooks === null && books) forBooks = 2;
    const byInput = doc.querySelector('input[name="by"][checked]');
    const by = byInput ? Number(byInput.getAttribute('value')) : null;

    let income = null;
    const table = doc.querySelector('table.tablesorter');
    if (table) {
      const heads = Array.from(table.querySelectorAll('thead th')).map((th) => clean(th.textContent));
      const col = heads.indexOf('Доход');
      const total = Array.from(table.querySelectorAll('tr')).find((tr) => tr.cells[0] && clean(tr.cells[0].textContent) === 'Всего');
      if (col >= 0 && total && total.cells[col]) {
        const value = parseFloat(total.cells[col].textContent.replace(/[\s\u00a0]/g, '').replace(',', '.'));
        if (Number.isFinite(value)) income = value;
      }
    }

    const bookIds = [];
    for (const a of doc.querySelectorAll('a[href]')) {
      const m = /^\/book\/(\d+)\/stat$/.exec(a.getAttribute('href'));
      if (m && !bookIds.includes(Number(m[1]))) bookIds.push(Number(m[1]));
    }
    return { period, forBooks, by, start, end, books, income, bookIds };
  }

  Object.assign(api, { parseUid, parseBookPage, parseStatPage });
```

- [ ] **Шаг 9: тесты проходят**

Run: `npm test`
Expected: PASS, все тесты задач 1–2.

- [ ] **Шаг 10: Коммит**

```bash
git add rulate-helper.user.js tests/helpers.js tests/parse.test.js tests/fixtures
git commit -m "feat: разбор страницы книги, статистики и номера аккаунта"
```

---

### Задача 3: решения по книге, очередь и модель колокольчика

**Files:**
- Create: `tests/decide.test.js`
- Modify: `rulate-helper.user.js` (после маркера `// ---- core: decisions ----`)

**Interfaces:**
- Consumes: `MINUTE`, `HOUR`, `mskDateKey`, `mskTime` (задача 1); результат `parseBookPage` (задача 2).
- Produces:
  - запись книги `{id, title, state, stock, lastAt, status, checkAt, checkedAt, fails, note}`, где `status` ∈ `new | stock | stalled | finished | dismissed | done | error`;
  - `newRecord(id, title?) → record`, `applyParse(record, parsed, nowMs) → record`, `applyFailure(record, reason, nowMs) → record`;
  - очередь — массив `{id, prio, notBefore}`, где `prio` 0 — действие пользователя, 1 — новая книга, 2 — обход; `enqueue(queue, items) → queue`, `dequeue(queue, id) → queue`, `pickNext(queue, books, nowMs) → id | null`;
  - `crawlProgress(crawl, queue) → {done, total} | null`, `incomeStale(income, nowMs) → boolean`;
  - `bellModel(books, crawl, queue, alert, rate, nowMs) → {finished, tracking, stockCount, progress, checkedAt, alerts}`;
  - константы `STATE_ACTIVE = 'В работе'`, `TRACKED = ['stock', 'stalled']` (видны следующим разделам внутри IIFE).

- [ ] **Шаг 1: падающие тесты `tests/decide.test.js`**

```js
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
  assert.equal(r.checkAt, 0);
});

test('applyParse: скрытая крестиком остаётся скрытой, пока нет новой отложки', () => {
  const hidden = rec({ id: 1, status: 'dismissed' });
  assert.equal(core.applyParse(hidden, parsedNoStock(), NOW).status, 'dismissed');
  assert.equal(core.applyParse(hidden, parsedStock(NOW + DAY), NOW).status, 'stock');
});

test('applyParse: «Завершён», другие состояния и пустая книга — done; новая отложка снимает done', () => {
  assert.equal(core.applyParse(core.newRecord(1), parsedNoStock('Завершён'), NOW).status, 'done');
  assert.equal(core.applyParse(core.newRecord(1), parsedNoStock('Ожидание новых глав'), NOW).status, 'done');
  assert.equal(core.applyParse(core.newRecord(1), parsedNoStock('В работе', 0), NOW).status, 'done');
  assert.equal(core.applyParse(rec({ id: 1, status: 'done' }), parsedStock(NOW + DAY), NOW).status, 'stock');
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

test('crawlProgress считает оставшиеся задания обхода', () => {
  const q = [{ id: 1, prio: 2, notBefore: 0 }, { id: 2, prio: 1, notBefore: 0 }];
  assert.deepEqual(core.crawlProgress({ total: 3, startedAt: NOW }, q), { done: 2, total: 3 });
  assert.equal(core.crawlProgress({ total: 3, startedAt: NOW }, []), null);
  assert.equal(core.crawlProgress(null, q), null);
});

test('incomeStale: нет числа, другой день по Москве, старше 15 минут', () => {
  const fresh = { value: 5, dateKey: '2026-09-24', at: NOW - 5 * MINUTE, error: null };
  assert.equal(core.incomeStale(null, NOW), true);
  assert.equal(core.incomeStale({ ...fresh, value: null }, NOW), true);
  assert.equal(core.incomeStale({ ...fresh, dateKey: '2026-09-23' }, NOW), true);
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
  const m = core.bellModel(books, { total: 10, startedAt: 0 }, [{ id: 9, prio: 2, notBefore: 0 }], { text: 'Беда', until: NOW + MINUTE }, { times: [], pausedUntil: NOW + HOUR }, NOW);
  assert.deepEqual(m.finished.map((b) => b.id), [3, 1, 2]);
  assert.deepEqual(m.tracking.map((b) => b.id), [5, 4, 6]);
  assert.equal(m.stockCount, 2);
  assert.deepEqual(m.progress, { done: 9, total: 10 });
  assert.equal(m.checkedAt, NOW);
  assert.deepEqual(m.alerts, ['Беда', 'Rulate просит подождать до 13:00 МСК']);
});

test('bellModel: истёкшее предупреждение не показывается, бан не дублируется паузой', () => {
  const ban = { text: 'Rulate: бан', until: NOW + DAY };
  assert.deepEqual(core.bellModel({}, null, [], ban, { times: [], pausedUntil: NOW + DAY }, NOW).alerts, ['Rulate: бан']);
  assert.deepEqual(core.bellModel({}, null, [], { text: 'старое', until: NOW - 1 }, null, NOW).alerts, []);
  assert.equal(core.bellModel({}, null, [], null, null, NOW).checkedAt, null);
});
```

- [ ] **Шаг 2: убедиться, что тесты падают**

Run: `node --test tests/decide.test.js`
Expected: FAIL, `TypeError: core.newRecord is not a function`.

- [ ] **Шаг 3: реализация — сразу после `// ---- core: decisions ----`**

```js
  const STATE_ACTIVE = 'В работе';
  const TRACKED = ['stock', 'stalled'];

  function newRecord(id, title) {
    return { id, title: title || '', state: '', stock: 0, lastAt: null, status: 'new', checkAt: 0, checkedAt: 0, fails: 0, note: '' };
  }

  function applyParse(rec, parsed, nowMs) {
    const r = Object.assign({}, rec, {
      title: parsed.title || rec.title,
      state: parsed.state,
      stock: parsed.stock,
      checkedAt: nowMs,
      fails: 0,
      note: '',
    });
    if (parsed.stock > 0) {
      r.lastAt = parsed.lastAt;
      if (parsed.lastAt > nowMs) {
        r.status = 'stock';
        r.checkAt = parsed.lastAt + MINUTE;
      } else if (nowMs - parsed.lastAt < HOUR) {
        r.status = 'stock';
        r.checkAt = nowMs + 5 * MINUTE;
      } else {
        r.status = 'stalled';
        r.checkAt = nowMs + HOUR;
        r.note = 'главы не вышли — таймер выключен?';
      }
      return r;
    }
    r.checkAt = 0;
    if (parsed.chapters > 0 && parsed.state === STATE_ACTIVE) {
      r.status = rec.status === 'dismissed' ? 'dismissed' : 'finished';
    } else {
      r.status = 'done';
    }
    return r;
  }

  function applyFailure(rec, reason, nowMs) {
    const fails = (rec.fails || 0) + 1;
    return Object.assign({}, rec, {
      fails,
      note: reason,
      checkedAt: nowMs,
      checkAt: nowMs + 30 * MINUTE,
      status: fails >= 3 ? 'error' : rec.status,
    });
  }

  function enqueue(queue, items) {
    const byId = new Map(queue.map((q) => [q.id, q]));
    for (const it of items) {
      const cur = byId.get(it.id);
      const notBefore = it.notBefore || 0;
      byId.set(it.id, cur
        ? { id: it.id, prio: Math.min(cur.prio, it.prio), notBefore: Math.max(cur.notBefore, notBefore) }
        : { id: it.id, prio: it.prio, notBefore });
    }
    return Array.from(byId.values());
  }

  function dequeue(queue, id) {
    return queue.filter((q) => q.id !== id);
  }

  function pickNext(queue, books, nowMs) {
    const ready = queue.filter((q) => q.notBefore <= nowMs).sort((a, b) => a.prio - b.prio || a.notBefore - b.notBefore);
    if (ready.length && ready[0].prio === 0) return ready[0].id;
    let due = null;
    for (const b of Object.values(books)) {
      if (b.checkAt && b.checkAt <= nowMs && (!due || b.checkAt < due.checkAt)) due = b;
    }
    if (due) return due.id;
    return ready.length ? ready[0].id : null;
  }

  function crawlProgress(crawl, queue) {
    if (!crawl || !crawl.total) return null;
    const left = queue.filter((q) => q.prio === 2).length;
    return left ? { done: crawl.total - left, total: crawl.total } : null;
  }

  function incomeStale(income, nowMs) {
    if (!income || income.value == null) return true;
    if (income.dateKey !== mskDateKey(nowMs)) return true;
    return nowMs - income.at > 15 * MINUTE;
  }

  function bellModel(books, crawl, queue, alert, rate, nowMs) {
    const list = Object.values(books);
    const finished = list.filter((b) => b.status === 'finished').sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
    const soon = (b) => (b.lastAt == null ? Number.MAX_SAFE_INTEGER : b.lastAt);
    const tracking = list.filter((b) => TRACKED.includes(b.status) || b.status === 'error').sort((a, b) => soon(a) - soon(b));
    const checkedAt = list.reduce((m, b) => Math.max(m, b.checkedAt || 0), 0);
    const alerts = [];
    if (alert && alert.text && (!alert.until || alert.until > nowMs)) alerts.push(alert.text);
    if (rate && rate.pausedUntil > nowMs && !(alert && alert.until === rate.pausedUntil)) {
      alerts.push(`Rulate просит подождать до ${mskTime(rate.pausedUntil)} МСК`);
    }
    return {
      finished,
      tracking,
      stockCount: list.filter((b) => TRACKED.includes(b.status)).length,
      progress: crawlProgress(crawl, queue),
      checkedAt: checkedAt || null,
      alerts,
    };
  }

  Object.assign(api, {
    newRecord, applyParse, applyFailure, enqueue, dequeue, pickNext, crawlProgress, incomeStale, bellModel,
  });
```

- [ ] **Шаг 4: тесты проходят**

Run: `npm test`
Expected: PASS.

- [ ] **Шаг 5: Коммит**

```bash
git add rulate-helper.user.js tests/decide.test.js
git commit -m "feat: решения по книге, очередь чтения и модель колокольчика"
```

---

### Задача 4: сеть — темп, ответы Rulate, хранилище, блокировка вкладок

**Files:**
- Create: `tests/net.test.js`
- Modify: `rulate-helper.user.js` (после маркера `// ---- runtime: network ----`), `tests/helpers.js` (дописать в конец)

**Interfaces:**
- Consumes: `MINUTE`, `DAY`, `clean` (задача 1).
- Produces:
  - `class RulateError extends Error` с полем `kind` ∈ `net | http | rate | ban | parse` (у `http` ещё `status`);
  - `classifyResponse(status, text, retryAfter, nowMs) → {kind: 'ok'} | {kind: 'ban', text} | {kind: 'rate', until} | {kind: 'net'} | {kind: 'http', status}`;
  - `limiterDelay(rate, nowMs) → ms`, `limiterRecord(rate, nowMs) → rate`, где `rate = {times: number[], pausedUntil}`; константа `NO_RATE`;
  - `createStore(gm, uid) → {get(name, fallback), set(name, value), update(name, fallback, fn), onChange(name, cb)}`, ключи `u{uid}:{name}`;
  - `request(ctx, url, {fields}?) → Promise<{text, url}>`; `ctx = {uid, store, now(), sleep(ms), fetch(url, opts), parse(html)}`; с `fields` уходит POST формой;
  - `nextLock(lock, me, nowMs) → lock`, где `lock = {tabId, visible, at}`, `me = {tabId, visible}`.
  - В helpers: `fakeGm() → {gm, data}`, `fakeCtx({routes, uid?, now?}) → {ctx, calls, data, advance(ms)}`; `routes(url, opts)` возвращает `{status?, body, headers?}` или `Error` (тогда `fetch` бросает его); `sleep` двигает поддельные часы.

- [ ] **Шаг 1: дописать в конец `tests/helpers.js`**

```js
// Хранилище GM в памяти. Значения проходят через JSON, как в Tampermonkey.
H.fakeGm = () => {
  const data = new Map();
  const gm = {
    getValue: (key) => (data.has(key) ? JSON.parse(data.get(key)) : undefined),
    setValue: (key, value) => { data.set(key, JSON.stringify(value)); },
    addValueChangeListener: () => 0,
  };
  return { gm, data };
};

// ctx как в браузере, но с поддельными часами, хранилищем и сетью.
H.fakeCtx = ({ routes, uid = 4745, now = H.NOW } = {}) => {
  let clock = now;
  const { gm, data } = H.fakeGm();
  const calls = [];
  const ctx = {
    uid,
    store: H.core.createStore(gm, uid),
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    parse: (html) => new JSDOM(html).window.document,
    fetch: async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', body: opts.body || '', headers: opts.headers || {}, credentials: opts.credentials });
      const r = await routes(url, opts);
      if (r instanceof Error) throw r;
      return {
        status: r.status || 200,
        url,
        headers: { get: (name) => (r.headers && r.headers[name]) || null },
        text: async () => r.body || '',
      };
    },
  };
  return { ctx, calls, data, advance: (ms) => { clock += ms; } };
};
```

- [ ] **Шаг 2: падающие тесты `tests/net.test.js`**

```js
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

test('nextLock: захват, продление, перехват устаревшей и скрытой', () => {
  const me = { tabId: 'a', visible: true };
  assert.deepEqual(core.nextLock(null, me, NOW), { tabId: 'a', visible: true, at: NOW });
  const other = { tabId: 'b', visible: true, at: NOW - 1000 };
  assert.equal(core.nextLock(other, me, NOW), other);
  assert.equal(core.nextLock({ ...other, at: NOW - 31000 }, me, NOW).tabId, 'a');
  assert.equal(core.nextLock({ ...other, visible: false }, me, NOW).tabId, 'a');
  assert.equal(core.nextLock({ ...other, visible: false }, { tabId: 'a', visible: false }, NOW).tabId, 'b');
  assert.deepEqual(core.nextLock({ tabId: 'a', visible: true, at: NOW - 9000 }, me, NOW), { tabId: 'a', visible: true, at: NOW });
});
```

- [ ] **Шаг 3: убедиться, что тесты падают**

Run: `node --test tests/net.test.js`
Expected: FAIL, `TypeError: core.classifyResponse is not a function`.

- [ ] **Шаг 4: реализация — сразу после `// ---- runtime: network ----`**

```js
  const RATE_WINDOW = MINUTE;
  const RATE_MAX = 8;
  const RATE_BURST = 3;
  const RATE_GAP = RATE_WINDOW / RATE_MAX;
  const LOCK_TTL = 30 * 1000;
  const NO_RATE = { times: [], pausedUntil: 0 };

  class RulateError extends Error {
    constructor(kind, message, extra) {
      super(message);
      this.kind = kind;
      Object.assign(this, extra || {});
    }
  }

  function classifyResponse(status, text, retryAfter, nowMs) {
    if (status === 403 && /Вы забанены на сайте/i.test(text)) {
      return { kind: 'ban', text: clean(/Вы забанены на сайте[^<]{0,300}/i.exec(text)[0]) };
    }
    if (status === 429 || (status === 403 && /слишком часто|слишком много|too many requests|rate limit/i.test(text))) {
      let wait = 10 * MINUTE;
      if (retryAfter) {
        const raw = String(retryAfter).trim();
        const ms = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - nowMs;
        if (Number.isFinite(ms)) wait = Math.max(wait, ms);
      }
      return { kind: 'rate', until: nowMs + wait };
    }
    if (status === 0 || status >= 500) return { kind: 'net' };
    if (status >= 400) return { kind: 'http', status };
    return { kind: 'ok' };
  }

  // Не больше RATE_MAX запросов за минуту и не больше RATE_BURST подряд:
  // любые RATE_BURST + 1 запросов растягиваются минимум на RATE_BURST * RATE_GAP.
  function limiterDelay(rate, nowMs) {
    if (rate.pausedUntil && rate.pausedUntil > nowMs) return rate.pausedUntil - nowMs;
    const recent = rate.times.filter((t) => t > nowMs - RATE_WINDOW);
    let wait = 0;
    if (recent.length >= RATE_MAX) wait = Math.max(wait, recent[recent.length - RATE_MAX] + RATE_WINDOW - nowMs);
    if (recent.length >= RATE_BURST) wait = Math.max(wait, recent[recent.length - RATE_BURST] + RATE_BURST * RATE_GAP - nowMs);
    return Math.max(0, wait);
  }

  function limiterRecord(rate, nowMs) {
    return { times: rate.times.filter((t) => t > nowMs - RATE_WINDOW).concat(nowMs), pausedUntil: rate.pausedUntil || 0 };
  }

  function createStore(gm, uid) {
    const key = (name) => `u${uid}:${name}`;
    const store = {
      get(name, fallback) {
        const value = gm.getValue(key(name));
        return value === undefined || value === null ? fallback : value;
      },
      set(name, value) {
        gm.setValue(key(name), value);
      },
      update(name, fallback, fn) {
        const next = fn(store.get(name, fallback));
        store.set(name, next);
        return next;
      },
      onChange(name, cb) {
        if (gm.addValueChangeListener) gm.addValueChangeListener(key(name), (k, oldValue, newValue) => cb(newValue, oldValue));
      },
    };
    return store;
  }

  async function request(ctx, url, opts) {
    const fields = opts && opts.fields;
    for (;;) {
      const rate = ctx.store.get('rate', NO_RATE);
      const wait = limiterDelay(rate, ctx.now());
      if (wait <= 0) {
        ctx.store.set('rate', limiterRecord(rate, ctx.now()));
        break;
      }
      await ctx.sleep(Math.min(wait, MINUTE));
    }
    let res;
    try {
      res = await ctx.fetch(url, fields
        ? { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }
        : { credentials: 'include' });
    } catch (e) {
      throw new RulateError('net', 'нет связи с Rulate');
    }
    const text = await res.text();
    const verdict = classifyResponse(res.status, text, res.headers.get('Retry-After'), ctx.now());
    if (verdict.kind === 'ban' || verdict.kind === 'rate') {
      const until = verdict.kind === 'ban' ? ctx.now() + DAY : verdict.until;
      ctx.store.update('rate', NO_RATE, (r) => Object.assign({}, r, { pausedUntil: until }));
      if (verdict.kind === 'ban') ctx.store.set('alert', { text: `Rulate: ${verdict.text}`, until });
      throw new RulateError(verdict.kind, verdict.kind === 'ban' ? verdict.text : 'Rulate просит подождать');
    }
    if (verdict.kind === 'net') throw new RulateError('net', `Rulate не отвечает (HTTP ${res.status})`);
    if (verdict.kind === 'http') throw new RulateError('http', `HTTP ${res.status}`, { status: res.status });
    return { text, url: res.url || url };
  }

  // Ведущая вкладка: свободное место, своя метка, устаревшая метка
  // или вкладка на виду против скрытой.
  function nextLock(lock, me, nowMs) {
    if (!lock || lock.tabId === me.tabId || nowMs - lock.at > LOCK_TTL || (me.visible && !lock.visible)) {
      return { tabId: me.tabId, visible: me.visible, at: nowMs };
    }
    return lock;
  }

  Object.assign(api, { RulateError, classifyResponse, limiterDelay, limiterRecord, createStore, request, nextLock });
```

- [ ] **Шаг 5: тесты проходят**

Run: `npm test`
Expected: PASS.

- [ ] **Шаг 6: Коммит**

```bash
git add rulate-helper.user.js tests/helpers.js tests/net.test.js
git commit -m "feat: темп запросов, ответы Rulate, хранилище и ведущая вкладка"
```

---

### Задача 5: статистика — переключить, взять, вернуть

**Files:**
- Create: `tests/stat.test.js`
- Modify: `rulate-helper.user.js` (после маркера `// ---- runtime: stat view ----`), `tests/helpers.js` (дописать в конец)

**Interfaces:**
- Consumes: `parseStatPage` (задача 2); `newRecord`, `enqueue`, `mskDateKey` (задачи 1, 3); `request`, `RulateError`, `DAY`, `MINUTE` (задачи 1, 4).
- Produces:
  - `planStatSwitch(stat, wantPeriod) → {error} | {ready: true, target} | {ready: false, target, switchFields, restoreFields}`, где поля — строки для POST (`period`, `start`, `end`, `for_books`, `books`, `by`);
  - `statMatches(stat, want) → boolean`, `splitFields(fields) → object[]`;
  - `fetchStat(ctx, fields?) → stat`, `postStat(ctx, fields, want) → stat | null`;
  - `restoreStat(ctx) → boolean` — доделывает возврат из ключа `statRestore = {fields, want}`;
  - `withStatView(ctx, wantPeriod) → stat` — страница статистики за нужный период при «Все» и «по переводам»; выбор пользователя возвращается;
  - `addBooks(ctx, ids, prio)`, `refreshIncome(ctx) → boolean` (ключ `income = {value, dateKey, at, error, failedAt}`), `rescan(ctx)` (ключ `crawl = {total, startedAt}`).
  - В helpers: `statServer({state?, acceptsMultiple?, ignore?}) → {state, render(), post(body), route(url, opts)}` — поддельная страница статистики, которая помнит выбор.

- [ ] **Шаг 1: дописать в конец `tests/helpers.js`**

```js
// Поддельная страница статистики: помнит выбор, как Rulate.
// acceptsMultiple: false — сервер применяет только первое поле POST.
// ignore(fields) → true — сервер молча не применяет такой POST.
H.statServer = ({ state = {}, acceptsMultiple = true, ignore = () => false } = {}) => {
  const s = Object.assign({ period: 2, forBooks: 0, by: 2, start: '', end: '', books: '' }, state);
  const income = { 0: '99999.99', 1: '312.40', 2: '15870.25', 3: '123.45' };
  const render = () => {
    const dom = new JSDOM(H.fixture('stat-today.html'));
    const d = dom.window.document;
    d.querySelectorAll('button.active').forEach((b) => b.classList.remove('active'));
    if (s.period !== 3) d.querySelector(`form:not(#custom_period) button[name="period"][value="${s.period}"]`).classList.add('active');
    d.querySelector('#custom_period input[name="start"]').setAttribute('value', s.period === 3 ? s.start : '');
    d.querySelector('#custom_period input[name="end"]').setAttribute('value', s.period === 3 ? s.end : '');
    if (s.forBooks !== 2) d.querySelector(`form:not(#custom_books) button[name="for_books"][value="${s.forBooks}"]`).classList.add('active');
    d.querySelector('#custom_books input[name="books"]').setAttribute('value', s.forBooks === 2 ? s.books : '');
    d.querySelectorAll('input[name="by"]').forEach((i) => {
      if (Number(i.getAttribute('value')) === s.by) i.setAttribute('checked', 'checked');
      else i.removeAttribute('checked');
    });
    d.querySelector('tfoot td:nth-child(3)').textContent = income[s.period];
    return dom.serialize();
  };
  const post = (body) => {
    const f = Object.fromEntries(new URLSearchParams(body));
    if (ignore(f)) return;
    const keys = ['period', 'for_books', 'by'].filter((k) => k in f);
    for (const k of acceptsMultiple ? keys : keys.slice(0, 1)) {
      if (k === 'period') {
        s.period = Number(f.period);
        if (s.period === 3) Object.assign(s, { start: f.start || '', end: f.end || '' });
      }
      if (k === 'for_books') {
        s.forBooks = Number(f.for_books);
        if (s.forBooks === 2) s.books = f.books || '';
      }
      if (k === 'by') s.by = Number(f.by);
    }
  };
  const route = async (url, opts = {}) => {
    if (opts.method === 'POST') post(opts.body);
    return { body: render() };
  };
  return { state: s, render, post, route };
};
```

- [ ] **Шаг 2: падающие тесты `tests/stat.test.js`**

```js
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

test('refreshIncome: уже стоит «Сегодня» — один запрос', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const { ctx, calls } = H.fakeCtx({ routes: server.route });
  assert.equal(await core.refreshIncome(ctx), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(ctx.store.get('income', null), { value: 312.40, dateKey: '2026-09-24', at: NOW, error: null, failedAt: 0 });
});

test('refreshIncome: из «Месяц» — переключает, берёт доход, возвращает «Месяц»', async () => {
  const server = H.statServer({ state: { period: 2 } });
  const { ctx, calls } = H.fakeCtx({ routes: server.route });
  await core.refreshIncome(ctx);
  assert.equal(ctx.store.get('income', null).value, 312.40);
  assert.equal(server.state.period, 2);
  assert.deepEqual(calls.map((c) => [c.method, c.body]), [['GET', ''], ['POST', 'period=1'], ['POST', 'period=2']]);
  assert.equal(ctx.store.get('statRestore', null), null);
});

test('refreshIncome: сервер принимает по одному полю — туда и обратно группами', async () => {
  const server = H.statServer({ state: { period: 2, forBooks: 1, by: 0 }, acceptsMultiple: false });
  const { ctx } = H.fakeCtx({ routes: server.route });
  await core.refreshIncome(ctx);
  assert.equal(ctx.store.get('income', null).value, 312.40);
  assert.deepEqual([server.state.period, server.state.forBooks, server.state.by], [2, 1, 0]);
  assert.equal(ctx.store.get('alert', null), null);
});

test('refreshIncome: произвольные период и список возвращаются как были', async () => {
  const server = H.statServer({ state: { period: 3, start: '01.09.2026', end: '10.09.2026', forBooks: 2, books: '246540,246661' } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  await core.refreshIncome(ctx);
  assert.deepEqual(server.state, { period: 3, forBooks: 2, by: 2, start: '01.09.2026', end: '10.09.2026', books: '246540,246661' });
  assert.equal(ctx.store.get('alert', null), null);
});

test('refreshIncome: Rulate не вернул выбор — предупреждение', async () => {
  const server = H.statServer({ state: { period: 2 }, ignore: (f) => f.period === '2' });
  const { ctx } = H.fakeCtx({ routes: server.route });
  assert.equal(await core.refreshIncome(ctx), true);
  assert.equal(ctx.store.get('alert', null).text, 'Не удалось вернуть ваш выбор на странице статистики — проверьте период вручную');
  assert.equal(ctx.store.get('statRestore', null), null);
});

test('refreshIncome: новые книги из «Сегодня» встают в очередь с приоритетом 1', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  ctx.store.set('books', { 231602: core.newRecord(231602) });
  await core.refreshIncome(ctx);
  assert.deepEqual(ctx.store.get('queue', []).map((q) => [q.id, q.prio]), [[246540, 1], [246661, 1]]);
  assert.deepEqual(Object.keys(ctx.store.get('books', {})).sort(), ['231602', '246540', '246661']);
});

test('refreshIncome: ошибка оставляет прежнее число и пишет причину', async () => {
  const { ctx, calls } = H.fakeCtx({ routes: async () => ({ body: '<html><body>техработы</body></html>' }) });
  ctx.store.set('income', { value: 10, dateKey: '2026-09-24', at: NOW - HOUR, error: null, failedAt: 0 });
  assert.equal(await core.refreshIncome(ctx), false);
  assert.deepEqual(ctx.store.get('income', null), { value: 10, dateKey: '2026-09-24', at: NOW - HOUR, error: 'не понял, что выбрано на странице статистики', failedAt: NOW });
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

test('rescan: «Всё время» — все книги в очередь обхода, выбор возвращён', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  await core.rescan(ctx);
  assert.equal(server.state.period, 1);
  assert.deepEqual(ctx.store.get('queue', []).map((q) => [q.id, q.prio]), [[231602, 2], [246540, 2], [246661, 2]]);
  assert.deepEqual(ctx.store.get('crawl', null), { total: 3, startedAt: NOW });
  assert.equal(ctx.store.get('books', {})[246540].status, 'new');
});
```

- [ ] **Шаг 3: убедиться, что тесты падают**

Run: `node --test tests/stat.test.js`
Expected: FAIL, `TypeError: core.planStatSwitch is not a function`.

- [ ] **Шаг 4: реализация — сразу после `// ---- runtime: stat view ----`**

```js
  const RESTORE_FAILED = 'Не удалось вернуть ваш выбор на странице статистики — проверьте период вручную';

  // Нужны: выбранный период, «Все» и «по переводам» — список книг есть только в этой разбивке.
  function planStatSwitch(stat, wantPeriod) {
    if (stat.period == null || stat.forBooks == null || stat.by == null) {
      return { error: 'не понял, что выбрано на странице статистики' };
    }
    const target = { period: wantPeriod, forBooks: 0, by: 2 };
    const switchFields = {};
    if (stat.period !== wantPeriod) switchFields.period = String(wantPeriod);
    if (stat.forBooks !== 0) switchFields.for_books = '0';
    if (stat.by !== 2) switchFields.by = '2';
    if (!Object.keys(switchFields).length) return { ready: true, target };
    const restoreFields = {};
    if (switchFields.period) {
      restoreFields.period = String(stat.period);
      if (stat.period === 3) Object.assign(restoreFields, { start: stat.start, end: stat.end });
    }
    if (switchFields.for_books) {
      restoreFields.for_books = String(stat.forBooks);
      if (stat.forBooks === 2) restoreFields.books = stat.books;
    }
    if (switchFields.by) restoreFields.by = String(stat.by);
    return { ready: false, target, switchFields, restoreFields };
  }

  function statMatches(stat, want) {
    return stat.period === want.period && stat.forBooks === want.forBooks && stat.by === want.by
      && (want.period !== 3 || (stat.start === want.start && stat.end === want.end))
      && (want.forBooks !== 2 || stat.books === want.books);
  }

  function splitFields(fields) {
    return [['period', 'start', 'end'], ['for_books', 'books'], ['by']]
      .map((keys) => keys.reduce((group, k) => (k in fields ? Object.assign(group, { [k]: fields[k] }) : group), {}))
      .filter((group) => Object.keys(group).length);
  }

  async function fetchStat(ctx, fields) {
    const res = await request(ctx, `/users/${ctx.uid}/stat`, fields ? { fields } : undefined);
    return parseStatPage(ctx.parse(res.text));
  }

  // Сначала все поля одним POST; если сервер принял не всё — по группам.
  async function postStat(ctx, fields, want) {
    let view = await fetchStat(ctx, fields);
    if (statMatches(view, want)) return view;
    for (const group of splitFields(fields)) view = await fetchStat(ctx, group);
    return statMatches(view, want) ? view : null;
  }

  async function restoreStat(ctx) {
    const pending = ctx.store.get('statRestore', null);
    if (!pending) return true;
    let ok = false;
    try {
      ok = !!(await postStat(ctx, pending.fields, pending.want));
    } catch (e) {
      if (e.kind === 'rate' || e.kind === 'ban') throw e;
    }
    ctx.store.set('statRestore', null);
    if (!ok) ctx.store.set('alert', { text: RESTORE_FAILED, until: ctx.now() + DAY });
    return ok;
  }

  async function withStatView(ctx, wantPeriod) {
    await restoreStat(ctx);
    const before = await fetchStat(ctx);
    const plan = planStatSwitch(before, wantPeriod);
    if (plan.error) throw new RulateError('parse', plan.error);
    if (plan.ready) return before;
    ctx.store.set('statRestore', { fields: plan.restoreFields, want: before });
    let view = null;
    let failure = null;
    try {
      view = await postStat(ctx, plan.switchFields, plan.target);
    } catch (e) {
      failure = e;
    }
    // На паузе от Rulate возврат доделает runOnce, когда пауза кончится.
    if (!failure || (failure.kind !== 'rate' && failure.kind !== 'ban')) await restoreStat(ctx);
    if (failure) throw failure;
    if (!view) throw new RulateError('parse', 'Rulate не переключил статистику');
    return view;
  }

  function addBooks(ctx, ids, prio) {
    const known = ctx.store.get('books', {});
    const fresh = ids.filter((id) => !known[id]);
    if (!fresh.length) return;
    ctx.store.update('books', {}, (b) => {
      for (const id of fresh) if (!b[id]) b[id] = newRecord(id);
      return b;
    });
    ctx.store.update('queue', [], (q) => enqueue(q, fresh.map((id) => ({ id, prio, notBefore: 0 }))));
  }

  async function refreshIncome(ctx) {
    try {
      const view = await withStatView(ctx, 1);
      if (view.income == null) throw new RulateError('parse', 'в статистике нет строки «Всего» или столбца «Доход»');
      ctx.store.set('income', { value: view.income, dateKey: mskDateKey(ctx.now()), at: ctx.now(), error: null, failedAt: 0 });
      addBooks(ctx, view.bookIds, 1);
      return true;
    } catch (e) {
      ctx.store.update('income', null, (inc) => Object.assign({ value: null, dateKey: '', at: 0 }, inc, { error: e.message, failedAt: ctx.now() }));
      if (e.kind === 'rate' || e.kind === 'ban') throw e;
      return false;
    }
  }

  async function rescan(ctx) {
    const view = await withStatView(ctx, 0);
    if (!view.bookIds.length) throw new RulateError('parse', 'в статистике за «Всё время» нет книг');
    ctx.store.update('books', {}, (b) => {
      for (const id of view.bookIds) if (!b[id]) b[id] = newRecord(id);
      return b;
    });
    ctx.store.update('queue', [], (q) => enqueue(q, view.bookIds.map((id) => ({ id, prio: 2, notBefore: 0 }))));
    ctx.store.set('crawl', { total: view.bookIds.length, startedAt: ctx.now() });
  }

  Object.assign(api, {
    planStatSwitch, statMatches, splitFields, fetchStat, postStat, restoreStat, withStatView, addBooks, refreshIncome, rescan,
  });
```

- [ ] **Шаг 5: тесты проходят**

Run: `npm test`
Expected: PASS.

- [ ] **Шаг 6: Коммит**

```bash
git add rulate-helper.user.js tests/helpers.js tests/stat.test.js
git commit -m "feat: доход и список книг из статистики с возвратом выбора пользователя"
```

---

### Задача 6: чтение книг и главный цикл

**Files:**
- Create: `tests/loop.test.js`
- Modify: `rulate-helper.user.js` (после маркера `// ---- runtime: books & loop ----`)

**Interfaces:**
- Consumes: `parseBookPage` (2); `newRecord`, `applyParse`, `applyFailure`, `dequeue`, `pickNext`, `incomeStale` (3); `request`, `NO_RATE` (4); `restoreStat`, `refreshIncome`, `rescan` (5).
- Produces:
  - `saveBook(ctx, id, fn)` — `books[id] = fn(books[id] || newRecord(id))` и снять книгу с очереди;
  - `readBook(ctx, id)` — прочитать страницу книги и обновить запись;
  - `runOnce(ctx) → 'paused' | 'restore' | 'income' | 'rescan' | 'book' | 'idle'` — одна единица работы ведущей вкладки. Ключи `tasks = {refreshIncome, rescan}` (метки времени просьб из любых вкладок) и `backoff = {income, rescan}` (не повторять до этого времени).

- [ ] **Шаг 1: падающие тесты `tests/loop.test.js`**

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { core, fixture, NOW } = H;

const { MINUTE, DAY } = core;

function bookRoutes(server, pages) {
  return async (url, opts = {}) => {
    if (url === '/users/4745/stat') return server.route(url, opts);
    const m = /^\/book\/(\d+)$/.exec(url);
    if (m && pages[m[1]]) return { body: pages[m[1]] };
    return { status: 404, body: '' };
  };
}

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

test('readBook: 404 — сбой разбора с понятной причиной', async () => {
  const { ctx } = H.fakeCtx({ routes: async () => ({ status: 404, body: '' }) });
  await core.readBook(ctx, 8);
  const b = ctx.store.get('books', {})[8];
  assert.equal(b.fails, 1);
  assert.equal(b.note, 'страница книги не открылась (HTTP 404)');
  assert.equal(b.status, 'new');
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

test('runOnce: через минуту после последней главы находит закончившуюся отложку', async () => {
  const { ctx } = H.fakeCtx({ routes: bookRoutes(H.statServer({ state: { period: 1 } }), { 246540: H.activeNoStockHtml() }) });
  ctx.store.set('income', { value: 1, dateKey: '2026-09-24', at: NOW, error: null, failedAt: 0 });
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
  const server = H.statServer({ state: { period: 1 } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  ctx.store.set('income', { value: 1, dateKey: '2026-09-24', at: NOW, error: null, failedAt: 0 });
  ctx.store.set('crawl', { total: 0, startedAt: NOW });
  ctx.store.set('tasks', { refreshIncome: NOW });
  assert.equal(await core.runOnce(ctx), 'income');
  assert.equal(ctx.store.get('income', null).value, 312.40);
  assert.equal(ctx.store.get('tasks', {}).refreshIncome, 0);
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

test('runOnce: «Пересканировать всё» идёт даже при отложенном повторе', async () => {
  const server = H.statServer({ state: { period: 1 } });
  const { ctx } = H.fakeCtx({ routes: server.route });
  ctx.store.set('income', { value: 1, dateKey: '2026-09-24', at: NOW, error: null, failedAt: 0 });
  ctx.store.set('crawl', { total: 1, startedAt: NOW - DAY });
  ctx.store.set('backoff', { rescan: NOW + MINUTE });
  ctx.store.set('tasks', { rescan: NOW });
  assert.equal(await core.runOnce(ctx), 'rescan');
  assert.equal(ctx.store.get('crawl', null).total, 3);
  assert.equal(ctx.store.get('tasks', {}).rescan, 0);
});
```

- [ ] **Шаг 2: убедиться, что тесты падают**

Run: `node --test tests/loop.test.js`
Expected: FAIL, `TypeError: core.readBook is not a function`.

- [ ] **Шаг 3: реализация — сразу после `// ---- runtime: books & loop ----`**

```js
  function saveBook(ctx, id, fn) {
    ctx.store.update('books', {}, (b) => {
      b[id] = fn(b[id] || newRecord(id));
      return b;
    });
    ctx.store.update('queue', [], (q) => dequeue(q, id));
  }

  async function readBook(ctx, id) {
    let res;
    try {
      res = await request(ctx, `/book/${id}`);
    } catch (e) {
      if (e.kind === 'net') {
        const retry = ctx.now() + 5 * MINUTE;
        ctx.store.update('queue', [], (q) => q.map((it) => (it.id === id ? Object.assign({}, it, { notBefore: retry }) : it)));
        ctx.store.update('books', {}, (b) => {
          if (b[id] && b[id].checkAt) b[id] = Object.assign({}, b[id], { checkAt: retry });
          return b;
        });
        return;
      }
      if (e.kind !== 'http') throw e;
      saveBook(ctx, id, (rec) => applyFailure(rec, `страница книги не открылась (${e.message})`, ctx.now()));
      return;
    }
    const parsed = parseBookPage(ctx.parse(res.text), ctx.now());
    saveBook(ctx, id, (rec) => (parsed.ok ? applyParse(rec, parsed, ctx.now()) : applyFailure(rec, parsed.reason, ctx.now())));
  }

  // Одна единица работы ведущей вкладки. Порядок: пауза, прерванный возврат
  // статистики, доход, список книг, одна книга.
  async function runOnce(ctx) {
    const now = ctx.now();
    if (ctx.store.get('rate', NO_RATE).pausedUntil > now) return 'paused';
    if (ctx.store.get('statRestore', null)) {
      await restoreStat(ctx);
      return 'restore';
    }
    const tasks = ctx.store.get('tasks', {});
    const backoff = ctx.store.get('backoff', {});
    if (tasks.refreshIncome || (incomeStale(ctx.store.get('income', null), now) && !(backoff.income > now))) {
      const ok = await refreshIncome(ctx);
      ctx.store.update('tasks', {}, (t) => Object.assign({}, t, { refreshIncome: 0 }));
      ctx.store.update('backoff', {}, (b) => Object.assign({}, b, { income: ok ? 0 : ctx.now() + 5 * MINUTE }));
      return 'income';
    }
    if (tasks.rescan || (!ctx.store.get('crawl', null) && !(backoff.rescan > now))) {
      try {
        await rescan(ctx);
        ctx.store.update('backoff', {}, (b) => Object.assign({}, b, { rescan: 0 }));
      } catch (e) {
        if (e.kind === 'rate' || e.kind === 'ban') throw e;
        ctx.store.update('backoff', {}, (b) => Object.assign({}, b, { rescan: ctx.now() + 5 * MINUTE }));
        ctx.store.set('alert', { text: `Не удалось взять список книг: ${e.message}`, until: ctx.now() + 5 * MINUTE });
      }
      ctx.store.update('tasks', {}, (t) => Object.assign({}, t, { rescan: 0 }));
      return 'rescan';
    }
    const id = pickNext(ctx.store.get('queue', []), ctx.store.get('books', {}), now);
    if (id == null) return 'idle';
    await readBook(ctx, id);
    return 'book';
  }

  Object.assign(api, { saveBook, readBook, runOnce });
```

- [ ] **Шаг 4: тесты проходят**

Run: `npm test`
Expected: PASS.

- [ ] **Шаг 5: Коммит**

```bash
git add rulate-helper.user.js tests/loop.test.js
git commit -m "feat: чтение книг и главный цикл ведущей вкладки"
```

---

### Задача 7: интерфейс — строка дохода и колокольчик

**Files:**
- Create: `tests/ui.test.js`
- Modify: `rulate-helper.user.js` (после маркера `// ---- ui ----`)

**Interfaces:**
- Consumes: `formatMoney`, `mskDateKey`, `mskTime`, `mskDay`, `mskDayMonth`, `pluralRu` (1); модель из `bellModel` (3).
- Produces:
  - `injectStyle(doc)` — один `<style id="rh-style">` на страницу;
  - `mountIncome(doc) → {root, value, refresh} | null`; `renderIncome(ui, income, nowMs, busy)`;
  - `mountBell(doc) → {root, btn, badge, warn, panel, rulateBell, collapsed, lastSig} | null`; `paintBell(ui)`; `renderBell(ui, model, handlers)`; `wireBell(ui, handlers)`, где `handlers = {dismiss(id), rescan(), rerender()}`.

- [ ] **Шаг 1: падающие тесты `tests/ui.test.js`**

```js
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

test('mountIncome: строка под балансом, стиль подключён один раз', () => {
  const doc = headerDoc();
  const ui = core.mountIncome(doc);
  assert.equal(ui.root.parentElement.className, 'main-header-balance');
  core.mountBell(doc);
  assert.equal(doc.querySelectorAll('#rh-style').length, 1);
  assert.equal(core.mountIncome(docFrom('<html><body></body></html>')), null);
});

test('renderIncome: свежий доход зелёный, с пробелом в тысячах', () => {
  const ui = core.mountIncome(headerDoc());
  core.renderIncome(ui, { value: 1328.12, dateKey: '2026-09-24', at: NOW, error: null }, NOW, false);
  assert.equal(ui.value.textContent, '(+1\u00a0328.12)');
  assert.match(ui.value.style.color, GREEN);
  assert.equal(ui.value.title, 'Доход за сегодня по статистике Rulate, с 00:00 МСК.\nОбновлено в 12:00 МСК.');
  assert.equal(ui.refresh.classList.contains('rh-spin'), false);
});

test('renderIncome: ноль — серый; вчерашнее число — серое и «Устарело»', () => {
  const ui = core.mountIncome(headerDoc());
  core.renderIncome(ui, { value: 0, dateKey: '2026-09-24', at: NOW, error: null }, NOW, false);
  assert.equal(ui.value.textContent, '(+0.00)');
  assert.match(ui.value.style.color, GREY);
  core.renderIncome(ui, { value: 50, dateKey: '2026-09-23', at: NOW - core.HOUR, error: null }, NOW, false);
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

test('mountBell: сразу после колокольчика Rulate и перед аватаркой', () => {
  const ui = core.mountBell(headerDoc());
  assert.ok(ui.root.previousElementSibling.querySelector('.main-header-notifications_dropdown-menu'));
  assert.equal(ui.root.nextElementSibling.className, 'main-header-profile');
  assert.equal(ui.root.className, 'header-item header-icon-item rh-bell');
  assert.equal(ui.badge.hidden, true);
  assert.equal(ui.panel.hidden, true);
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
    queue: [{ id: 9, prio: 2, notBefore: 0 }, { id: 10, prio: 2, notBefore: 0 }],
    alert: { text: 'Rulate: Вы забанены', until: NOW + core.DAY },
    rate: { times: [], pausedUntil: NOW + core.DAY },
  });
  core.renderBell(ui, m, noop);
  assert.equal(ui.warn.hidden, false);
  assert.equal(ui.panel.querySelector('.rh-foot span').textContent, 'Обход: 86 из 88');
  assert.deepEqual([...ui.panel.querySelectorAll('.rh-alert')].map((a) => a.textContent), ['⚠ Rulate: Вы забанены']);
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
  assert.equal(renders, 1);
  assert.ok(ui.panel.style.backgroundColor);
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(ui.panel.hidden, true);
  ui.btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  doc.body.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert.equal(ui.panel.hidden, true);
});
```

- [ ] **Шаг 2: убедиться, что тесты падают**

Run: `node --test tests/ui.test.js`
Expected: FAIL, `TypeError: core.mountIncome is not a function`.

- [ ] **Шаг 3: реализация — сразу после `// ---- ui ----`**

```js
  const GREEN = '#3fb950';
  const GREY = '#8b949e';
  const BELL_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="M9.3 10.6l1.9 1.9 3.5-3.6" stroke-width="1.8"/></svg>';
  const STYLE = [
    '.rh-income{position:absolute;top:100%;right:0;display:flex;align-items:center;gap:4px;white-space:nowrap;font:600 11px/13px system-ui,sans-serif;margin-top:1px;z-index:2}',
    '.rh-income-refresh{border:0;background:none;padding:0 2px;cursor:pointer;color:inherit;font:13px/13px system-ui,sans-serif;opacity:.75}',
    '.rh-income-refresh:hover{opacity:1}',
    '.rh-spin{display:inline-block;animation:rh-spin 1s linear infinite}',
    '@keyframes rh-spin{to{transform:rotate(360deg)}}',
    '.rh-bell{position:relative}',
    '.rh-bell-btn{position:relative;width:38px;height:38px;border:0;background:none;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}',
    '.rh-bell-badge{position:absolute;top:3px;right:2px;min-width:15px;height:15px;padding:0 4px;border-radius:8px;background:#2ea043;color:#fff;font:600 10px/15px system-ui,sans-serif;text-align:center;box-sizing:border-box}',
    '.rh-bell-warn{position:absolute;bottom:2px;right:2px;font:11px/11px system-ui,sans-serif}',
    '.rh-panel{position:absolute;top:100%;right:0;width:360px;max-height:70vh;overflow:auto;z-index:1000;padding:8px 0;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.35);font:13px/1.35 system-ui,sans-serif;text-align:left}',
    '.rh-panel[hidden],.rh-bell-badge[hidden],.rh-bell-warn[hidden]{display:none}',
    '.rh-sec{padding:4px 12px;font-weight:600;opacity:.7;font-size:12px}',
    '.rh-sec-toggle{cursor:pointer}',
    '.rh-item{display:flex;gap:8px;align-items:flex-start;padding:6px 12px}',
    '.rh-item-main{flex:1;min-width:0}',
    '.rh-item a{color:inherit;text-decoration:none;font-weight:600}',
    '.rh-item a:hover{text-decoration:underline}',
    '.rh-sub{opacity:.65;font-size:12px}',
    '.rh-x{border:0;background:none;color:inherit;opacity:.5;cursor:pointer;font-size:16px;line-height:16px;padding:0 2px}',
    '.rh-x:hover{opacity:1}',
    '.rh-empty{padding:6px 12px;opacity:.65}',
    '.rh-alert{padding:6px 12px;color:#d29922;font-size:12px}',
    '.rh-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 12px 2px;margin-top:4px;border-top:1px solid rgba(127,127,127,.25);font-size:12px}',
    '.rh-foot button{border:1px solid rgba(127,127,127,.4);background:none;color:inherit;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:12px;white-space:nowrap}',
  ].join('\n');

  function injectStyle(doc) {
    if (doc.getElementById('rh-style')) return;
    const style = doc.createElement('style');
    style.id = 'rh-style';
    style.textContent = STYLE;
    (doc.head || doc.documentElement).appendChild(style);
  }

  function make(doc, tag, cls, text) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function mountIncome(doc) {
    const balance = doc.querySelector('.main-header-balance');
    if (!balance) return null;
    injectStyle(doc);
    balance.style.position = 'relative';
    const root = make(doc, 'div', 'rh-income');
    const value = make(doc, 'span', 'rh-income-value');
    const refresh = make(doc, 'button', 'rh-income-refresh', '↻');
    refresh.type = 'button';
    refresh.title = 'Обновить доход';
    root.append(value, refresh);
    balance.appendChild(root);
    return { root, value, refresh };
  }

  function renderIncome(ui, income, nowMs, busy) {
    const has = !!income && income.value != null;
    const stale = has && (!!income.error || income.dateKey !== mskDateKey(nowMs));
    ui.value.textContent = has ? `(+${formatMoney(income.value)})` : (income && income.error ? '(?)' : '(…)');
    ui.value.style.color = has && !stale && income.value > 0 ? GREEN : GREY;
    const lines = ['Доход за сегодня по статистике Rulate, с 00:00 МСК.'];
    if (has) lines.push(`Обновлено в ${mskTime(income.at)} МСК.`);
    if (stale) lines.push('Устарело.');
    if (income && income.error) lines.push(`Ошибка: ${income.error}`);
    ui.value.title = lines.join('\n');
    ui.refresh.classList.toggle('rh-spin', !!busy);
  }

  function mountBell(doc) {
    const menu = doc.querySelector('.main-header-right_menu');
    if (!menu) return null;
    injectStyle(doc);
    const rulateBell = Array.from(menu.children)
      .find((el) => el.classList.contains('notifications') && el.querySelector('.main-header-notifications_dropdown-menu')) || null;
    const root = make(doc, 'div', 'header-item header-icon-item rh-bell');
    const btn = make(doc, 'button', 'rh-bell-btn');
    btn.type = 'button';
    btn.innerHTML = BELL_SVG;
    const badge = make(doc, 'span', 'rh-bell-badge');
    badge.hidden = true;
    const warn = make(doc, 'span', 'rh-bell-warn', '⚠');
    warn.hidden = true;
    btn.append(badge, warn);
    const panel = make(doc, 'div', 'rh-panel');
    panel.hidden = true;
    root.append(btn, panel);
    if (rulateBell) rulateBell.after(root);
    else menu.insertBefore(root, menu.querySelector('.main-header-profile'));
    return { root, btn, badge, warn, panel, rulateBell, collapsed: true, lastSig: '' };
  }

  // Цвета берём у колокольчика Rulate: так список свой и в светлой, и в тёмной теме.
  function paintBell(ui) {
    const win = ui.root.ownerDocument.defaultView;
    const style = (el) => (el && win && win.getComputedStyle ? win.getComputedStyle(el) : null);
    const icon = style(ui.rulateBell && ui.rulateBell.querySelector('button'));
    const menu = style(ui.rulateBell && ui.rulateBell.querySelector('.main-header-notifications_dropdown-menu'));
    if (icon && icon.color) ui.btn.style.color = icon.color;
    const bg = menu && menu.backgroundColor;
    ui.panel.style.backgroundColor = bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#24292f';
    ui.panel.style.color = menu && menu.color ? menu.color : '#e6edf3';
  }

  function renderBell(ui, model, handlers) {
    const n = model.finished.length;
    ui.badge.hidden = n === 0;
    ui.badge.textContent = String(n);
    ui.warn.hidden = model.alerts.length === 0;
    ui.btn.title = n
      ? `Отложка закончилась: ${n} ${pluralRu(n, 'книга', 'книги', 'книг')}`
      : `Отложка: слежу за ${model.stockCount} ${pluralRu(model.stockCount, 'книгой', 'книгами', 'книгами')}`;
    const sig = JSON.stringify([model, ui.collapsed]);
    if (ui.panel.hidden || sig === ui.lastSig) return;
    ui.lastSig = sig;
    const doc = ui.root.ownerDocument;
    const p = ui.panel;
    p.textContent = '';
    for (const text of model.alerts) p.append(make(doc, 'div', 'rh-alert', `⚠ ${text}`));
    p.append(make(doc, 'div', 'rh-sec', 'Отложка закончилась'));
    if (!n) p.append(make(doc, 'div', 'rh-empty', 'Пока ни одна отложка не закончилась'));
    for (const b of model.finished) {
      const item = make(doc, 'div', 'rh-item');
      const main = make(doc, 'div', 'rh-item-main');
      const link = make(doc, 'a', null, b.title || `Книга ${b.id}`);
      link.href = `/book/${b.id}/edit/info`;
      const sub = b.lastAt ? `последняя глава вышла ${mskDay(b.lastAt)} в ${mskTime(b.lastAt)} МСК` : 'найдена при первом обходе';
      main.append(link, make(doc, 'div', 'rh-sub', sub));
      const x = make(doc, 'button', 'rh-x', '×');
      x.type = 'button';
      x.title = 'Убрать из списка';
      x.addEventListener('click', () => handlers.dismiss(b.id));
      item.append(main, x);
      p.append(item);
    }
    const head = make(doc, 'div', 'rh-sec rh-sec-toggle', `${ui.collapsed ? '▸' : '▾'} Ещё в отложке (${model.tracking.length})`);
    head.addEventListener('click', () => {
      ui.collapsed = !ui.collapsed;
      handlers.rerender();
    });
    p.append(head);
    if (!ui.collapsed) {
      for (const b of model.tracking) {
        const item = make(doc, 'div', 'rh-item');
        const main = make(doc, 'div', 'rh-item-main');
        const link = make(doc, 'a', null, b.title || `Книга ${b.id}`);
        link.href = `/book/${b.id}`;
        const parts = [];
        if (b.status !== 'stock') parts.push(`⚠ ${b.note}`);
        if (b.lastAt) parts.push(`${b.stock} ${pluralRu(b.stock, 'глава', 'главы', 'глав')}, до ${mskDay(b.lastAt)} ${mskTime(b.lastAt)} МСК`);
        main.append(link, make(doc, 'div', 'rh-sub', parts.join(' · ')));
        item.append(main);
        p.append(item);
      }
    }
    const foot = make(doc, 'div', 'rh-foot');
    let status = 'Ещё не проверял';
    if (model.progress) status = `Обход: ${model.progress.done} из ${model.progress.total}`;
    else if (model.checkedAt) status = `Проверено ${mskDayMonth(model.checkedAt)} в ${mskTime(model.checkedAt)} МСК`;
    const again = make(doc, 'button', null, 'Пересканировать всё');
    again.type = 'button';
    again.addEventListener('click', () => handlers.rescan());
    foot.append(make(doc, 'span', null, status), again);
    p.append(foot);
  }

  function wireBell(ui, handlers) {
    const doc = ui.root.ownerDocument;
    ui.btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ui.panel.hidden = !ui.panel.hidden;
      if (!ui.panel.hidden) {
        paintBell(ui);
        ui.lastSig = '';
        handlers.rerender();
      }
    });
    ui.panel.addEventListener('click', (ev) => ev.stopPropagation());
    doc.addEventListener('click', () => {
      ui.panel.hidden = true;
    });
    doc.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') ui.panel.hidden = true;
    });
  }

  Object.assign(api, { injectStyle, mountIncome, renderIncome, mountBell, paintBell, renderBell, wireBell });
```

- [ ] **Шаг 4: тесты проходят**

Run: `npm test`
Expected: PASS.

- [ ] **Шаг 5: Коммит**

```bash
git add rulate-helper.user.js tests/ui.test.js
git commit -m "feat: строка дохода под балансом и колокольчик отложки"
```

---

### Задача 8: запуск на странице

**Files:**
- Create: `tests/boot.test.js`
- Modify: `rulate-helper.user.js` — заменить заглушку `function boot() { … }` после маркера `// ---- boot ----`

**Interfaces:**
- Consumes: всё выше; `TRACKED` (3), `NO_RATE` (4), `saveBook`, `runOnce` (6), интерфейс (7).
- Produces: `onBookPage(ctx, id) → boolean` (ctx с полем `doc`), `onFormSend(form, cb)`, `hookForms(ctx, path)`; внутренние `startLeaderLoop(ctx, me)` и `boot()`.

- [ ] **Шаг 1: падающие тесты `tests/boot.test.js`**

```js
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
```

- [ ] **Шаг 2: убедиться, что тесты падают**

Run: `node --test tests/boot.test.js`
Expected: FAIL, `TypeError: core.onBookPage is not a function`.

- [ ] **Шаг 3: реализация — заменить заглушку после `// ---- boot ----`**

Удалить:

```js
  function boot() {
    // Настоящий запуск появится в задаче 8.
  }
```

и вставить на её место:

```js
  function onBookPage(ctx, id) {
    const parsed = parseBookPage(ctx.doc, ctx.now());
    if (!parsed.ok) return false;
    const known = ctx.store.get('books', {})[id];
    if (!known && parsed.ownerUid !== ctx.uid) return false;
    saveBook(ctx, id, (rec) => applyParse(rec, parsed, ctx.now()));
    return true;
  }

  function onFormSend(form, cb) {
    form.addEventListener('submit', cb, true);
    for (const b of form.querySelectorAll('button[type="submit"], input[type="submit"], button:not([type])')) {
      b.addEventListener('click', cb, true);
    }
  }

  function hookForms(ctx, path) {
    const later = () => ctx.now() + 10 * 1000;
    const edit = /^\/book\/(\d+)\/edit\/info\/?$/.exec(path);
    if (edit) {
      const id = Number(edit[1]);
      const form = ctx.doc.querySelector('form#form-edit');
      if (form) onFormSend(form, () => ctx.store.update('queue', [], (q) => enqueue(q, [{ id, prio: 0, notBefore: later() }])));
      return;
    }
    const mass = /^\/users\/(\d+)\/book_settings\/?$/.exec(path);
    if (!mass || Number(mass[1]) !== ctx.uid) return;
    const field = ctx.doc.querySelector('[name="BookSettingsTemplate[open_count]"]');
    if (!field || !field.form) return;
    onFormSend(field.form, () => {
      const ids = Object.values(ctx.store.get('books', {})).filter((b) => TRACKED.includes(b.status)).map((b) => b.id);
      ctx.store.update('queue', [], (q) => enqueue(q, ids.map((id) => ({ id, prio: 0, notBefore: later() }))));
    });
  }

  function startLeaderLoop(ctx, me) {
    const isLeader = () => {
      const lock = ctx.store.get('lock', null);
      return !!lock && lock.tabId === me.tabId;
    };
    const beat = () => {
      me.visible = ctx.doc.visibilityState === 'visible';
      const lock = nextLock(ctx.store.get('lock', null), me, ctx.now());
      if (lock.tabId === me.tabId) ctx.store.set('lock', lock);
    };
    beat();
    setInterval(beat, 10 * 1000);
    ctx.doc.addEventListener('visibilitychange', beat);
    ctx.win.addEventListener('pagehide', () => {
      if (isLeader()) ctx.store.set('lock', null);
    });
    (async () => {
      for (;;) {
        let result = 'idle';
        if (isLeader()) {
          try {
            result = await runOnce(ctx);
          } catch (e) {
            if (!(e && (e.kind === 'rate' || e.kind === 'ban'))) console.warn('[Rulate Helper]', e);
          }
        }
        await ctx.sleep(result === 'idle' || result === 'paused' ? 5000 : 1000);
      }
    })();
  }

  function boot() {
    const doc = document;
    const uid = parseUid(doc);
    if (!uid) return;
    const gm = { getValue: GM_getValue, setValue: GM_setValue, addValueChangeListener: GM_addValueChangeListener };
    const ctx = {
      uid,
      doc,
      win: window,
      store: createStore(gm, uid),
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      fetch: (url, opts) => fetch(url, opts),
      parse: (html) => new DOMParser().parseFromString(html, 'text/html'),
    };
    const path = location.pathname;
    const book = /^\/book\/(\d+)\/?$/.exec(path);
    if (book) onBookPage(ctx, Number(book[1]));
    hookForms(ctx, path);

    const incomeUi = mountIncome(doc);
    const bellUi = mountBell(doc);
    let busySince = 0;
    const handlers = {
      dismiss: (id) => ctx.store.update('books', {}, (b) => {
        if (b[id]) b[id] = Object.assign({}, b[id], { status: 'dismissed' });
        return b;
      }),
      rescan: () => ctx.store.update('tasks', {}, (t) => Object.assign({}, t, { rescan: ctx.now() })),
      rerender: () => renderAll(),
    };
    function renderAll() {
      const now = ctx.now();
      const income = ctx.store.get('income', null);
      if (busySince && (now - busySince > MINUTE || (income && (income.at >= busySince || income.failedAt >= busySince)))) busySince = 0;
      if (incomeUi) renderIncome(incomeUi, income, now, busySince > 0);
      if (bellUi) {
        paintBell(bellUi);
        const model = bellModel(ctx.store.get('books', {}), ctx.store.get('crawl', null), ctx.store.get('queue', []),
          ctx.store.get('alert', null), ctx.store.get('rate', NO_RATE), now);
        renderBell(bellUi, model, handlers);
      }
    }
    if (incomeUi) {
      incomeUi.refresh.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        busySince = ctx.now();
        ctx.store.update('tasks', {}, (t) => Object.assign({}, t, { refreshIncome: ctx.now() }));
        renderAll();
      });
    }
    if (bellUi) wireBell(bellUi, handlers);
    for (const id of ['header-theme-toggle', 'theme-toggle-menu']) {
      const el = doc.getElementById(id);
      if (el) el.addEventListener('click', () => setTimeout(renderAll, 300));
    }
    for (const name of ['income', 'books', 'queue', 'crawl', 'alert']) ctx.store.onChange(name, renderAll);
    renderAll();
    setInterval(renderAll, 30 * 1000);
    startLeaderLoop(ctx, { tabId: Math.random().toString(36).slice(2) + Date.now().toString(36), visible: doc.visibilityState === 'visible' });
  }

  Object.assign(api, { onBookPage, onFormSend, hookForms });
```

- [ ] **Шаг 4: тесты проходят, файл разбирается как скрипт**

Run: `npm test && node --check rulate-helper.user.js`
Expected: PASS всех тестов, `node --check` без вывода.

- [ ] **Шаг 5: Коммит**

```bash
git add rulate-helper.user.js tests/boot.test.js
git commit -m "feat: запуск на странице, хуки сохранения форм и ведущая вкладка"
```

---

### Задача 9: проверка вживую и установка

Эту задачу выполняет сама сессия, а не субагент: нужен встроенный браузер со входом в аккаунт 4745.

**Files:** не меняются. Временные ключи `rhtest:*` в `localStorage` сайта в конце удаляются.

Правила проверки:

- Tampermonkey во встроенном браузере нет. Скрипт подключается через `javascript_tool`: сначала заглушки `GM_*` поверх `localStorage` с префиксом `rhtest:`, потом текст `rulate-helper.user.js` целиком. После перезагрузки страницы скрипт исчезает.
- Кнопки Rulate, которые что-то сохраняют (формы книг, переключатель темы), не нажимаются. Хук сохранения `edit/info` вживую не проверяется: форма настоящая, а синтетический submit может задеть обработчики Rulate. Его покрывают тесты задачи 8.
- Обход ограничен тремя книгами: очередь и `crawl` заранее заполнены.

- [ ] **Шаг 1: все тесты зелёные**

Run: `npm test`
Expected: PASS.

- [ ] **Шаг 2: запомнить выбор на странице статистики**

`javascript_tool` на любой странице tl.rulate.ru:

```js
const d = new DOMParser().parseFromString(await (await fetch('/users/4745/stat')).text(), 'text/html');
({ active: [...d.querySelectorAll('button.active')].map((b) => `${b.name}=${b.value}`), by: d.querySelector('input[name="by"][checked]')?.value })
```

Записать результат: в конце проверки он должен совпасть.

- [ ] **Шаг 3: заглушки GM и ограниченная очередь**

```js
(() => {
  const P = 'rhtest:';
  const listeners = {};
  window.GM_getValue = (k) => { const v = localStorage.getItem(P + k); return v === null ? undefined : JSON.parse(v); };
  window.GM_setValue = (k, v) => {
    const old = window.GM_getValue(k);
    localStorage.setItem(P + k, JSON.stringify(v));
    (listeners[k] || []).forEach((cb) => cb(k, old, v, false));
  };
  window.GM_addValueChangeListener = (k, cb) => { (listeners[k] = listeners[k] || []).push(cb); return 0; };
  localStorage.setItem(P + 'u4745:crawl', JSON.stringify({ total: 3, startedAt: Date.now() }));
  localStorage.setItem(P + 'u4745:queue', JSON.stringify([246540, 206071, 246661].map((id) => ({ id, prio: 2, notBefore: 0 }))));
  return 'ok';
})()
```

- [ ] **Шаг 4: подключить скрипт**

Передать в `javascript_tool` полный текст `rulate-helper.user.js` (прочитать файл и вставить как есть).
Expected: под балансом появилась строка `(+…)` с ↻, справа от колокольчика Rulate — колокольчик с галочкой.

- [ ] **Шаг 5: доход совпадает со статистикой**

Через 10 секунд:

```js
const d = new DOMParser().parseFromString(await (await fetch('/users/4745/stat')).text(), 'text/html');
const total = [...d.querySelectorAll('table.tablesorter tr')].find((tr) => tr.cells[0]?.textContent.trim() === 'Всего');
({ widget: document.querySelector('.rh-income-value').textContent, total: total?.cells[2].textContent.trim(), income: JSON.parse(localStorage['rhtest:u4745:income']) })
```

Expected: число в `widget` совпадает с `total` (с поправкой на пробел между тысячами), `income.error` равен `null`.

- [ ] **Шаг 6: три книги прочитаны**

Через 40 секунд:

```js
const b = JSON.parse(localStorage['rhtest:u4745:books'] || '{}');
Object.values(b).map((x) => [x.id, x.status, x.stock, x.lastAt && new Date(x.lastAt).toISOString(), x.note])
```

Expected: 246540 — `stock`, `lastAt` 2026-10-12T18:00:00.000Z; 206071 — `done`; 246661 — `stock`. Очередь `rhtest:u4745:queue` пуста.

- [ ] **Шаг 7: колокольчик на вид**

`resize_window` 1280×720, клик по колокольчику, скриншот. Раскрыть «Ещё в отложке», скриншот. Проверить: «Пока ни одна отложка не закончилась», две книги в отложке с датами «до … МСК», внизу «Проверено … МСК». Потом определить, как Rulate включает тёмную тему (класс или атрибут на `html`/`body`), переключить его только в DOM, открыть список, сделать скриншот и вернуть тему назад. Сбросить размер: `resize_window` preset `desktop`.

- [ ] **Шаг 8: ↻ и «Пересканировать всё»**

Нажать ↻: значок крутится, потом `income.at` в `rhtest:u4745:income` обновляется. Нажать «Пересканировать всё» и через 20 секунд проверить: `crawl.total` около 88, в очереди почти все книги с `prio` 2, выбор на странице статистики совпадает с записанным в шаге 2. Сразу после этого перезагрузить страницу, чтобы остановить обход.

- [ ] **Шаг 9: уборка**

```js
Object.keys(localStorage).filter((k) => k.startsWith('rhtest:')).forEach((k) => localStorage.removeItem(k));
location.reload();
```

Ещё раз выполнить запрос из шага 2: выбор на странице статистики тот же, что был.

- [ ] **Шаг 10: установка у пользователя**

Сообщить пользователю:

- файл: `~/dev/rulate-helper/rulate-helper.user.js`;
- установка: Tampermonkey → «Панель управления» → «Утилиты» → «Импорт из файла» (или «Создать новый скрипт», вставить текст, сохранить);
- после установки открыть любую страницу tl.rulate.ru: минут за 12 скрипт обойдёт все книги. Колокольчик может сразу показать книги «В работе» без отложки. Лишние убираются крестиком.
