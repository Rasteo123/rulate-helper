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
    const m = SCHEDULE_RE.exec(String(text == null ? '' : text).replace(/ /g, ' '));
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
    return (value < 0 ? '-' : '') + int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + '.' + frac;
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

  // ---- core: page parsers ----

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
        const value = parseFloat(total.cells[col].textContent.replace(/[\s ]/g, '').replace(',', '.'));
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
