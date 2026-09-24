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
