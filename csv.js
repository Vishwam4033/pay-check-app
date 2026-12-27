// CSV backup: one file with every setting, contract, holiday, shift and payslip check.
// Opens in Excel or Numbers. The "type" column says what each row is.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PayCSV = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var COLS = ['type', 'date', 'name', 'value',
    'clock_in_date', 'clock_in', 'break_out_date', 'break_out', 'break_in_date', 'break_in', 'clock_out_date', 'clock_out',
    'meal_allowance', 'early_start', 'contract_day', 'contract_start', 'contract_end', 'night_loading', 'rate', 'days', 'updated', 'screenshots', 'leave_type', 'leave_hours'];
  var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function esc(v) {
    if (v == null) return '';
    var s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function row(o) { return COLS.map(function (c) { return esc(o[c]); }).join(','); }
  function yn(b) { return b == null ? 'auto' : (b ? 'yes' : 'no'); }

  function toCSV(state) {
    var out = [COLS.join(',')];
    Object.keys(state.settings).forEach(function (k) { out.push(row({ type: 'setting', name: k, value: state.settings[k] })); });
    state.contracts.forEach(function (c) {
      out.push(row({
        type: 'contract', date: c.from, rate: c.rate, contract_start: c.start, contract_end: c.end,
        days: c.days.map(function (d) { return DAY_NAMES[d]; }).join(' ')
      }));
    });
    state.contracts.forEach(function (c) {
      Object.keys(c.rules || {}).forEach(function (k) { out.push(row({ type: 'contract_rule', date: c.from, name: k, value: c.rules[k] })); });
      if (c.leave) out.push(row({ type: 'contract_leave', date: c.from, name: c.leave.asOf, value: c.leave.al + '|' + c.leave.sl }));
    });
    Object.keys(state.tax || {}).forEach(function (fy) { out.push(row({ type: 'tax', name: fy, value: state.tax[fy] })); });
    Object.keys(state.taxRules || {}).forEach(function (fy) { out.push(row({ type: 'tax_rules', name: fy, value: JSON.stringify(state.taxRules[fy]) })); });
    state.holidays.forEach(function (h) { out.push(row({ type: 'holiday', date: h.date, name: h.name })); });
    Object.keys(state.days).sort().forEach(function (date) {
      var e = state.days[date];
      var sh = e.shift || {};
      var r = e.rules || {};
      out.push(row({
        type: 'shift', date: date,
        clock_in_date: sh.inD, clock_in: sh.inT, break_out_date: sh.boD, break_out: sh.boT,
        break_in_date: sh.biD, break_in: sh.biT, clock_out_date: sh.outD, clock_out: sh.outT,
        meal_allowance: yn(sh.meal),
        early_start: sh.early === 'round' ? 'pay_from_contract_start' : sh.early === 'keep' ? 'keep_tap_in' : '',
        contract_day: r.contractDay == null ? 'auto' : (r.contractDay ? 'yes' : 'no'),
        contract_start: r.start, contract_end: r.end,
        night_loading: r.night === false ? 'no' : 'yes',
        updated: e.ts || '',
        leave_type: e.leave ? e.leave.type : '',
        leave_hours: e.leave && e.leave.hours != null ? e.leave.hours : '',
        screenshots: (e.shots || []).filter(function (x) { return x.where === 'drive'; }).map(function (x) {
          return x.id + '|' + String(x.name || '').replace(/[|;]/g, ' ');
        }).join(';')
      }));
    });
    Object.keys(state.gone || {}).sort().forEach(function (d) { out.push(row({ type: 'deleted_day', date: d, value: state.gone[d] })); });
    out.push(row({ type: 'meta', name: 'updated', value: (state.meta && state.meta.updated) || 0 }));
    Object.keys(state.checks).sort().forEach(function (ws) { out.push(row({ type: 'payslip_gross', date: ws, value: state.checks[ws] })); });
    Object.keys(state.paid || {}).sort().forEach(function (ws) { out.push(row({ type: 'paid_week', date: ws, value: state.paid[ws].on })); });
    return out.join('\r\n') + '\r\n';
  }

  function parseCSV(text) {
    var rows = [], cur = [], f = '', q = false;
    text = text.replace(/^﻿/, '');
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { cur.push(f); f = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        cur.push(f); f = '';
        if (cur.length > 1 || cur[0] !== '') rows.push(cur);
        cur = [];
      } else f += ch;
    }
    if (f !== '' || cur.length) { cur.push(f); rows.push(cur); }
    return rows;
  }

  function fromCSV(text, defaults) {
    var rows = parseCSV(text);
    if (!rows.length) throw new Error('The file is empty.');
    var head = rows[0].map(function (h) { return h.trim(); });
    if (head[0] !== 'type') throw new Error('This is not a Pay Check backup file.');
    var st = { v: 1, settings: Object.assign({}, defaults.settings), contracts: [], holidays: [], days: {}, checks: {}, paid: {}, meta: { updated: 0 }, gone: {}, tax: {}, taxRules: {} };
    var nums = ['nightPct', 'satPct', 'sunPct', 'phPct', 'ot1Pct', 'ot1Hours', 'ot2Pct', 'mealAmount', 'superPct', 'earlyAskMin',
      'contractBreakMin', 'alLoadMin', 'alLoadWeekday', 'alLoadSat', 'alLoadSun', 'alAccrual', 'slAccrual', 'alStart', 'slStart'];
    function yesNo(v) { return v === 'yes' ? true : v === 'no' ? false : null; }
    rows.slice(1).forEach(function (r) {
      var o = {};
      head.forEach(function (h, i) { o[h] = (r[i] || '').trim(); });
      if (o.type === 'setting' && o.name) {
        st.settings[o.name] = nums.indexOf(o.name) >= 0 ? parseFloat(o.value) : o.value === 'true' ? true : o.value === 'false' ? false : o.value;
      } else if (o.type === 'contract' && o.date) {
        st.contracts.push({
          from: o.date, rate: parseFloat(o.rate), start: o.contract_start, end: o.contract_end,
          days: o.days.split(/\s+/).map(function (d) { return DAY_NAMES.indexOf(d); }).filter(function (d) { return d >= 0; })
        });
      } else if (o.type === 'holiday' && o.date) {
        st.holidays.push({ date: o.date, name: o.name || 'Public holiday' });
      } else if (o.type === 'shift' && o.date) {
        var e = {};
        var rules = {};
        var cd = yesNo(o.contract_day);
        if (cd != null) rules.contractDay = cd;
        if (o.contract_start && o.contract_end) { rules.start = o.contract_start; rules.end = o.contract_end; }
        if (o.night_loading === 'no') rules.night = false;
        if (Object.keys(rules).length) e.rules = rules;
        if (o.clock_in || o.clock_out || o.break_out || o.break_in) {
          e.shift = {
            inD: o.clock_in_date, inT: o.clock_in, boD: o.break_out_date, boT: o.break_out,
            biD: o.break_in_date, biT: o.break_in, outD: o.clock_out_date, outT: o.clock_out,
            meal: yesNo(o.meal_allowance)
          };
          if (o.early_start === 'pay_from_contract_start') e.shift.early = 'round';
          if (o.early_start === 'keep_tap_in') e.shift.early = 'keep';
        }
        if (o.screenshots) {
          e.shots = o.screenshots.split(';').filter(Boolean).map(function (x) {
            var parts = x.split('|');
            return { where: 'drive', id: parts[0], name: parts.slice(1).join('|') || 'screenshot' };
          });
        }
        if (o.leave_type === 'annual' || o.leave_type === 'sick' || o.leave_type === 'ph') {
          e.leave = { type: o.leave_type };
          if (o.leave_hours !== '' && !isNaN(parseFloat(o.leave_hours))) e.leave.hours = parseFloat(o.leave_hours);
        }
        if (e.rules || e.shift || e.shots || e.leave) {
          if (o.updated) e.ts = parseInt(o.updated, 10) || 0;
          st.days[o.date] = e;
        }
      } else if (o.type === 'contract_rule' && o.date) {
        var cr = st.contracts.filter(function (c) { return c.from === o.date; })[0];
        if (cr) { cr.rules = cr.rules || {}; cr.rules[o.name] = o.value === 'true' ? true : o.value === 'false' ? false : (o.name === 'leaveWithPunches' ? o.value : (isNaN(parseFloat(o.value)) ? o.value : parseFloat(o.value))); }
      } else if (o.type === 'contract_leave' && o.date) {
        var cl = st.contracts.filter(function (c) { return c.from === o.date; })[0];
        var lv = String(o.value).split('|');
        if (cl) cl.leave = { asOf: o.name, al: parseFloat(lv[0]) || 0, sl: parseFloat(lv[1]) || 0 };
      } else if (o.type === 'tax' && o.name) {
        st.tax[o.name] = o.value;
      } else if (o.type === 'tax_rules' && o.name) {
        try { st.taxRules[o.name] = JSON.parse(String(o.value)); } catch (e) { /* skip */ }
      } else if (o.type === 'deleted_day' && o.date) {
        st.gone[o.date] = parseInt(o.value, 10) || 0;
      } else if (o.type === 'meta' && o.name === 'updated') {
        st.meta.updated = parseInt(o.value, 10) || 0;
      } else if (o.type === 'payslip_gross' && o.date) {
        st.checks[o.date] = parseFloat(o.value);
      } else if (o.type === 'paid_week' && o.date) {
        st.paid[o.date] = { on: o.value || '' };
      }
    });
    if (!st.contracts.length) throw new Error('The file has no contract rows.');
    return calc().upgradeState(st);
  }

  /* ---------- separate files in Google Drive ----------
     Punches.csv  one row per day      (you can edit it)
     Rules.csv    settings, contracts, rules for single dates (you can edit it)
     Holidays.csv public holidays      (you can edit it)
     Pay.csv      one row per week     (worked out by the app; only payslip_gross and
                                        paid_correctly_on are read back)
     Leave.csv    one row per week     (worked out by the app, never read back)
     Sync.csv     deleted days and change times, so devices agree
  */
  var FILES = { punches: 'Punches.csv', rules: 'Rules.csv', holidays: 'Holidays.csv', pay: 'Pay.csv', leave: 'Leave.csv', sync: 'Sync.csv' };
  var P_COLS = ['date', 'day', 'type', 'clock_in_date', 'clock_in', 'break_out_date', 'break_out', 'break_in_date', 'break_in',
    'clock_out_date', 'clock_out', 'meal_allowance', 'early_start', 'leave_hours', 'screenshots', 'paid_hours', 'overtime_hours', 'day_pay', 'updated'];
  var R_COLS = ['type', 'name', 'value', 'date', 'rate', 'start', 'end', 'days', 'contract_day', 'night_loading', 'updated'];
  var PAY_COLS = ['week_start', 'week_end', 'ordinary_hours', 'night_hours', 'saturday_hours', 'sunday_hours', 'public_holiday_hours',
    'overtime_150_hours', 'overtime_200_hours', 'public_holiday_overtime_hours', 'annual_leave_hours', 'annual_leave_loading',
    'sick_leave_hours', 'public_holiday_off_hours', 'meal_allowances', 'gross', 'tax', 'net', 'super', 'payslip_gross', 'difference', 'paid_correctly_on'];
  var L_COLS = ['week_start', 'credited_on', 'contract_hours', 'annual_earned', 'annual_taken', 'annual_balance', 'annual_balance_text',
    'sick_earned', 'sick_taken', 'sick_balance', 'sick_balance_text'];
  var DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  function calc() {
    if (typeof PayCalc !== 'undefined') return PayCalc;
    if (typeof self !== 'undefined' && self.PayCalc) return self.PayCalc;
    return require('./calc.js');
  }
  function table(cols, rows) {
    return [cols.join(',')].concat(rows.map(function (o) { return cols.map(function (c) { return esc(o[c]); }).join(','); })).join('\r\n') + '\r\n';
  }
  function n2(x) { return Math.round(x * 100) / 100; }
  function n4(x) { return Math.round(x * 10000) / 10000; }
  function hmText(hours) {
    var neg = hours < 0, m = Math.round(Math.abs(hours) * 60);
    return (neg ? '-' : '') + Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  }

  // Excel and Numbers change "01:00" to "1:00" or "1:00:00 AM", and dates to "6/12/2026".
  // These turn them back. They return null when the text cannot be understood.
  function normTime(t) {
    t = String(t == null ? '' : t).trim();
    if (!t) return '';
    var m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*([AaPp])?\.?\s*[Mm]?\.?$/.exec(t);
    if (!m) return null;
    var hh = parseInt(m[1], 10), mm = parseInt(m[2], 10);
    if (m[3]) { if (hh < 1 || hh > 12) return null; hh = hh % 12 + (/p/i.test(m[3]) ? 12 : 0); }
    if (hh > 23 || mm > 59) return null;
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
  }
  function normDate(t) {
    t = String(t == null ? '' : t).trim();
    if (!t) return '';
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t), y, mo, d;
    if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else {
      m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/.exec(t); // Australian day/month/year
      if (!m) return null;
      d = +m[1]; mo = +m[2]; y = +m[3]; if (y < 100) y += 2000;
    }
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
  }

  function toFiles(state) {
    var C = calc();
    var out = {};
    // Punches
    var prow = [];
    Object.keys(state.days).sort().forEach(function (date) {
      var e = state.days[date], sh = e.shift || {};
      var hasPunch = sh.inT || sh.outT || sh.boT || sh.biT;
      if (!hasPunch && !e.leave && !(e.shots || []).some(function (x) { return x.where === 'drive'; })) return;
      var sc = C.computeShift(state, date);
      prow.push({
        date: date, day: DAY_FULL[C.dow(date)],
        type: e.leave ? (e.leave.type === 'ph' ? 'public_holiday_off' : e.leave.type) : 'worked',
        clock_in_date: sh.inD, clock_in: sh.inT, break_out_date: sh.boD, break_out: sh.boT,
        break_in_date: sh.biD, break_in: sh.biT, clock_out_date: sh.outD, clock_out: sh.outT,
        meal_allowance: hasPunch ? yn(sh.meal) : '',
        early_start: sh.early === 'round' ? 'pay_from_contract_start' : sh.early === 'keep' ? 'keep_tap_in' : '',
        leave_hours: e.leave && e.leave.hours != null ? e.leave.hours : '',
        screenshots: (e.shots || []).filter(function (x) { return x.where === 'drive'; }).map(function (x) {
          return x.id + '|' + String(x.name || '').replace(/[|;]/g, ' ');
        }).join(';'),
        paid_hours: sc.status === 'ok' ? n2(sc.totalMin / 60) : '',
        overtime_hours: sc.status === 'ok' ? n2(sc.otMin / 60) : '',
        day_pay: sc.status === 'ok' ? sc.total.toFixed(2) : (sc.error || ''),
        updated: e.ts || ''
      });
    });
    out[FILES.punches] = table(P_COLS, prow);

    // Rules
    var rrow = [];
    Object.keys(state.settings).forEach(function (k) { rrow.push({ type: 'setting', name: k, value: state.settings[k] }); });
    state.contracts.forEach(function (c) {
      rrow.push({ type: 'contract', date: c.from, rate: c.rate, start: c.start, end: c.end, days: c.days.map(function (d) { return DAY_NAMES[d]; }).join(' ') });
    });
    Object.keys(state.days).sort().forEach(function (date) {
      var r = state.days[date].rules;
      if (!r || !Object.keys(r).length) return;
      rrow.push({
        type: 'date_rule', date: date, start: r.start, end: r.end,
        contract_day: r.contractDay == null ? 'auto' : (r.contractDay ? 'yes' : 'no'),
        night_loading: r.night === false ? 'no' : 'yes', updated: state.days[date].ts || ''
      });
    });
    out[FILES.rules] = table(R_COLS, rrow);

    out[FILES.holidays] = table(['date', 'name'], state.holidays.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }));

    // Pay (weekly)
    var weeks = {};
    Object.keys(state.days).forEach(function (d) { weeks[C.weekStart(d)] = true; });
    Object.keys(state.checks || {}).forEach(function (w) { weeks[w] = true; });
    Object.keys(state.paid || {}).forEach(function (w) { weeks[w] = true; });
    var payRows = [];
    Object.keys(weeks).sort().forEach(function (ws) {
      var wk = C.computeWeek(state, ws);
      var u = function (key) { return n2(wk.lines.filter(function (l) { return l.key === key; }).reduce(function (a, l) { return a + l.units; }, 0)) || ''; };
      var loading = n2(wk.lines.filter(function (l) { return l.key === 'alLoad'; }).reduce(function (a, l) { return a + l.amount; }, 0));
      var check = state.checks && state.checks[ws];
      if (!wk.lines.length && check == null && !(state.paid && state.paid[ws])) return;
      payRows.push({
        week_start: ws, week_end: wk.weekEnd,
        ordinary_hours: u('ordinary'), night_hours: u('night'), saturday_hours: u('satPrem'), sunday_hours: u('sunPrem'),
        public_holiday_hours: u('phPrem'), overtime_150_hours: u('ot1'), overtime_200_hours: u('ot2'), public_holiday_overtime_hours: u('otPH'),
        annual_leave_hours: u('al'), annual_leave_loading: loading ? loading.toFixed(2) : '', sick_leave_hours: u('sick'), public_holiday_off_hours: u('phOff'), meal_allowances: u('meal'),
        gross: wk.total.toFixed(2), tax: wk.tax.toFixed(2), net: wk.net.toFixed(2), super: wk.superAmt.toFixed(2),
        payslip_gross: check == null ? '' : check,
        difference: check == null ? '' : n2(check - wk.total).toFixed(2),
        paid_correctly_on: state.paid && state.paid[ws] ? state.paid[ws].on : ''
      });
    });
    out[FILES.pay] = table(PAY_COLS, payRows);

    // Leave (weekly)
    var lrow = [];
    var s = state.settings;
    if (s.leaveStartDate) {
      var last = C.weekStart(C.today());
      Object.keys(weeks).forEach(function (w) { if (w > last) last = w; });
      for (var ws = C.weekStart(s.leaveStartDate); ws <= last; ws = C.addDays(ws, 7)) {
        var b = C.leaveBalance(state, C.addDays(ws, 6)), p = C.leaveBalance(state, C.addDays(ws, -1));
        var hrs = 0;
        for (var i = 0; i < 7; i++) { var d = C.addDays(ws, i); if (C.resolveDay(state, d).contractDay) hrs += C.contractHours(state, d); }
        lrow.push({
          week_start: ws, credited_on: C.addDays(ws, 3) > s.leaveStartDate ? C.addDays(ws, 3) : '(before start)', contract_hours: n2(hrs),
          annual_earned: n4(b.earnedA - p.earnedA), annual_taken: n2(b.takenA - p.takenA), annual_balance: n4(b.annual), annual_balance_text: hmText(b.annual),
          sick_earned: n4(b.earnedS - p.earnedS), sick_taken: n2(b.takenS - p.takenS), sick_balance: n4(b.sick), sick_balance_text: hmText(b.sick)
        });
      }
    }
    out[FILES.leave] = table(L_COLS, lrow);

    // Sync
    var srow = [{ type: 'meta', date: '', value: (state.meta && state.meta.updated) || 0 }];
    Object.keys(state.gone || {}).sort().forEach(function (d) { srow.push({ type: 'deleted_day', date: d, value: state.gone[d] }); });
    out[FILES.sync] = table(['type', 'date', 'value'], srow);
    return out;
  }

  function rowsOf(text) {
    if (!text) return [];
    var rows = parseCSV(text);
    if (!rows.length) return [];
    var head = rows[0].map(function (x) { return String(x).trim().toLowerCase(); });
    return rows.slice(1).map(function (r, i) {
      var o = { _row: i + 2 };
      head.forEach(function (h, j) { o[h] = (r[j] == null ? '' : String(r[j])).trim(); });
      return o;
    }).filter(function (o) { return Object.keys(o).some(function (k) { return k !== '_row' && o[k] !== ''; }); });
  }

  function yesNo(v) { v = String(v).toLowerCase(); return v === 'yes' || v === 'true' ? true : v === 'no' || v === 'false' ? false : null; }
  function readPunches(rows, file, st, problems) {
    rows.forEach(function (o) {
      var date = normDate(o.date);
      if (!date) { problems.push(file + ' row ' + o._row + ': ' + '"' + o.date + '" is not a date, so the row was skipped.'); return; }
      var e = st.days[date] = st.days[date] || {};
      var keys = [['clock_in_date', 'clock_in', 'inD', 'inT'], ['break_out_date', 'break_out', 'boD', 'boT'], ['break_in_date', 'break_in', 'biD', 'biT'], ['clock_out_date', 'clock_out', 'outD', 'outT']];
      var sh = {}, any = false, errs = [];
      keys.forEach(function (k) {
        var t = normTime(o[k[1]]), d = normDate(o[k[0]]);
        if (t === null) { errs.push(k[1].replace('_', ' ') + ' "' + o[k[1]] + '" is not a time'); t = o[k[1]]; }
        if (d === null) { errs.push(k[0].replace(/_/g, ' ') + ' "' + o[k[0]] + '" is not a date'); d = o[k[0]]; }
        sh[k[3]] = t; sh[k[2]] = d === date ? '' : d;
        if (t) any = true;
      });
      if (any) {
        sh.meal = yesNo(o.meal_allowance);
        if (o.early_start === 'pay_from_contract_start') sh.early = 'round';
        if (o.early_start === 'keep_tap_in') sh.early = 'keep';
        e.shift = sh;
      }
      var type = String(o.type || 'worked').toLowerCase();
      if (type === 'public_holiday_off' || type === 'ph') type = 'ph';
      if (type === 'annual' || type === 'sick' || type === 'ph') {
        e.leave = { type: type };
        if (o.leave_hours !== '') {
          var lh = parseFloat(o.leave_hours);
          if (isNaN(lh)) errs.push('leave hours "' + o.leave_hours + '" is not a number'); else e.leave.hours = lh;
        }
      } else if (type !== 'worked' && type !== '') errs.push('type "' + o.type + '" should be worked, annual, sick or public_holiday_off');
      if (o.screenshots) {
        e.shots = o.screenshots.split(';').filter(Boolean).map(function (x) {
          var parts = x.split('|');
          return { where: 'drive', id: parts[0], name: parts.slice(1).join('|') || 'screenshot' };
        });
      }
      if (errs.length) { e.bad = file + ' row ' + o._row + ': ' + errs.join(', ') + '.'; problems.push(e.bad); }
      if (o.updated) e.ts = Math.max(e.ts || 0, parseInt(o.updated, 10) || 0);
      if (!e.shift && !e.leave && !e.shots && !e.rules) delete st.days[date];
    });

  }
  function readHolidays(rows, file, st, problems) {
    rows.forEach(function (o) {
      var d = normDate(o.date);
      if (!d) { problems.push(file + ' row ' + o._row + ': ' + '"' + o.date + '" is not a date.'); return; }
      if (!st.holidays.some(function (x) { return x.date === d; })) st.holidays.push({ date: d, name: o.name || 'Public holiday' });
    });

  }
  function readPay(rows, file, st, problems) {
    rows.forEach(function (o) {
      var ws = normDate(o.week_start);
      if (!ws) return;
      if (o.payslip_gross !== '') {
        var g = parseFloat(String(o.payslip_gross).replace(/[$,]/g, ''));
        if (isNaN(g)) problems.push(file + ' row ' + o._row + ': ' + 'payslip gross "' + o.payslip_gross + '" is not a number.'); else st.checks[ws] = g;
      }
      if (o.paid_correctly_on) st.paid[ws] = { on: normDate(o.paid_correctly_on) || o.paid_correctly_on };
    });

  }
  function readSync(rows, file, st, problems) {
    rows.forEach(function (o) {
      if (o.type === 'meta') st.meta.updated = parseInt(o.value, 10) || 0;
      if (o.type === 'deleted_day' && o.date) st.gone[o.date] = parseInt(o.value, 10) || 0;
    });
  }

  // texts: { 'Punches.csv': '...', ... }. Returns a state plus problems found in rows you edited.
  function fromFiles(texts, defaults) {
    var st = { v: 1, settings: Object.assign({}, defaults.settings), contracts: [], holidays: [], days: {}, checks: {}, paid: {}, meta: { updated: 0 }, gone: {} };
    var problems = [];
    function bad(file, row, msg) { problems.push(file + ' row ' + row + ': ' + msg); }
    function yesNo(v) { v = String(v).toLowerCase(); return v === 'yes' || v === 'true' ? true : v === 'no' || v === 'false' ? false : null; }
    var nums = ['nightPct', 'satPct', 'sunPct', 'phPct', 'ot1Pct', 'ot1Hours', 'ot2Pct', 'mealAmount', 'superPct', 'earlyAskMin',
      'contractBreakMin', 'alLoadMin', 'alLoadWeekday', 'alLoadSat', 'alLoadSun', 'alAccrual', 'slAccrual', 'alStart', 'slStart'];

    rowsOf(texts[FILES.rules]).forEach(function (o) {
      if (o.type === 'setting' && o.name) {
        if (nums.indexOf(o.name) >= 0) {
          var v = parseFloat(o.value);
          if (isNaN(v)) bad(FILES.rules, o._row, '"' + o.value + '" is not a number for ' + o.name + '.');
          else st.settings[o.name] = v;
        } else if (o.name === 'leaveStartDate') {
          var ld = normDate(o.value);
          if (ld === null) bad(FILES.rules, o._row, '"' + o.value + '" is not a date.'); else st.settings.leaveStartDate = ld;
        } else {
          st.settings[o.name] = o.value === 'true' ? true : o.value === 'false' ? false : o.value;
        }
      } else if (o.type === 'contract') {
        var from = normDate(o.date), a = normTime(o.start), z = normTime(o.end), rate = parseFloat(o.rate);
        if (!from || !a || !z || isNaN(rate)) { bad(FILES.rules, o._row, 'contract needs a start date, rate, start and end time.'); return; }
        st.contracts.push({ from: from, rate: rate, start: a, end: z,
          days: o.days.split(/[\s,]+/).map(function (d) { return DAY_NAMES.indexOf(d.slice(0, 1).toUpperCase() + d.slice(1, 3).toLowerCase()); }).filter(function (d) { return d >= 0; }) });
      } else if (o.type === 'date_rule') {
        var dd = normDate(o.date);
        if (!dd) { bad(FILES.rules, o._row, '"' + o.date + '" is not a date.'); return; }
        var r = {}, cd = yesNo(o.contract_day);
        if (cd != null) r.contractDay = cd;
        var rs = normTime(o.start), re = normTime(o.end);
        if (rs === null || re === null) bad(FILES.rules, o._row, 'contract start or end is not a time.');
        else if (rs && re) { r.start = rs; r.end = re; }
        if (String(o.night_loading).toLowerCase() === 'no') r.night = false;
        if (!Object.keys(r).length) return;
        var e = st.days[dd] = st.days[dd] || {};
        e.rules = r;
        if (o.updated) e.ts = Math.max(e.ts || 0, parseInt(o.updated, 10) || 0);
      }
    });
    if (!st.contracts.length) st.contracts = JSON.parse(JSON.stringify(defaults.contracts));

    readPunches(rowsOf(texts[FILES.punches]), FILES.punches, st, problems);
    readHolidays(rowsOf(texts[FILES.holidays]), FILES.holidays, st, problems);
    if (texts[FILES.holidays] == null) st.holidays = JSON.parse(JSON.stringify(defaults.holidays));
    readPay(rowsOf(texts[FILES.pay]), FILES.pay, st, problems);
    readSync(rowsOf(texts[FILES.sync]), FILES.sync, st, problems);
    return { state: st, problems: problems };
  }

  /* ---------- contract and financial year folders ----------
     Pay Check/
       Sync.csv
       Screenshots/
       1-Contract-1-1-2025/
         Contract.csv                   rate, hours, days, start and end date
         Rules.csv                      penalty %, overtime, meal, super, leave loading and accrual
         leave-balance-1-1-2025.csv     A to Z balance you typed, and the balance carried in
         2025-26/                       Australian financial year (1 July to 30 June)
           Punches.csv  Pay.csv  Leave hours.csv  Holidays.csv  Rule days.csv  Tax settings.csv
  */
  var RULE_INFO = {
    nightPct: 'Night loading % (Mon to Fri)', satPct: 'Saturday rate %', sunPct: 'Sunday rate %', phPct: 'Public holiday rate % (whole day, no overtime)',
    ot1Pct: 'Overtime first tier %', ot1Hours: 'Overtime first tier hours', ot2Pct: 'Overtime after that %', mealAmount: 'Meal allowance $',
    earlyAskMin: 'Ask about early tap in if less than this many minutes early', superPct: 'Super %',
    contractBreakMin: 'Unpaid break in contract hours (minutes)', alLoadMin: 'Annual leave loading at least %',
    alLoadWeekday: 'Annual leave loading Mon to Fri %', alLoadSat: 'Annual leave loading Saturday %', alLoadSun: 'Annual leave loading Sunday %',
    alAccrual: 'Annual leave earned per contract hour', slAccrual: 'Sick leave earned per contract hour', leaveWithPunches: 'Allow punches on a leave day (true or false)'
  };
  var PAY2_COLS = ['week_start', 'week_end', 'pay_date', 'ordinary_hours', 'night_hours', 'saturday_hours', 'sunday_hours',
    'public_holiday_hours', 'public_holiday_overtime_hours', 'overtime_150_hours', 'overtime_200_hours', 'annual_leave_hours',
    'leave_loading_mon_fri_hours', 'leave_loading_saturday_hours', 'leave_loading_sunday_hours',
    'sick_leave_hours', 'public_holiday_off_hours', 'meal_allowances',
    'gross', 'tax', 'net', 'super', 'payslip_gross', 'difference', 'paid_correctly_on'];
  var RD_COLS = ['date', 'day', 'contract_day', 'contract_start', 'contract_end', 'night_loading', 'updated'];
  var LB_COLS = ['type', 'as_at', 'annual_hours', 'annual', 'sick_hours', 'sick'];

  function dmy(date) { return +date.slice(8, 10) + '-' + +date.slice(5, 7) + '-' + date.slice(0, 4); }
  function contractFolder(i, c) { return (i + 1) + '-Contract-' + dmy(c.from); }
  var FOLDER_RE = /^(\d+)-Contract-(\d{1,2})-(\d{1,2})-(\d{4})$/;

  function punchRow(state, date) {
    var C = calc(), e = state.days[date], sh = e.shift || {};
    var hasPunch = sh.inT || sh.outT || sh.boT || sh.biT;
    if (!hasPunch && !e.leave && !(e.shots || []).some(function (x) { return x.where === 'drive'; })) return null;
    var sc = C.computeShift(state, date);
    return {
      date: date, day: DAY_FULL[C.dow(date)],
      type: e.leave ? (e.leave.type === 'ph' ? 'public_holiday_off' : e.leave.type) : 'worked',
      clock_in_date: sh.inD, clock_in: sh.inT, break_out_date: sh.boD, break_out: sh.boT,
      break_in_date: sh.biD, break_in: sh.biT, clock_out_date: sh.outD, clock_out: sh.outT,
      meal_allowance: hasPunch ? yn(sh.meal) : '',
      early_start: sh.early === 'round' ? 'pay_from_contract_start' : sh.early === 'keep' ? 'keep_tap_in' : '',
      leave_hours: e.leave && e.leave.hours != null ? e.leave.hours : '',
      screenshots: (e.shots || []).filter(function (x) { return x.where === 'drive'; }).map(function (x) {
        return x.id + '|' + String(x.name || '').replace(/[|;]/g, ' ');
      }).join(';'),
      paid_hours: sc.status === 'ok' ? n2(sc.totalMin / 60) : '',
      overtime_hours: sc.status === 'ok' ? n2(sc.otMin / 60) : '',
      day_pay: sc.status === 'ok' ? sc.total.toFixed(2) : (sc.error || ''),
      updated: e.ts || ''
    };
  }

  function payRow(state, ws) {
    var C = calc();
    var wk = C.computeWeek(state, ws);
    var check = state.checks && state.checks[ws];
    if (!wk.lines.length && check == null && !(state.paid && state.paid[ws])) return null;
    var u = function (key) { return n2(wk.lines.filter(function (l) { return l.key === key; }).reduce(function (a, l) { return a + l.units; }, 0)) || ''; };
    // Annual leave loading hours by day (Mon to Fri, Saturday, Sunday), and public holiday
    // hours worked outside contract hours (still paid at the public holiday rate).
    var load = { wd: 0, sat: 0, sun: 0 }, phOt = 0;
    Object.keys(wk.byDate).forEach(function (d) {
      var sc = wk.byDate[d];
      if (sc.status === 'ok' && sc.phOtMin) phOt += sc.phOtMin / 60;
      if (!sc.leave || sc.leave.type !== 'annual' || !sc.leave.loadPct) return;
      load[sc.day.dow === 0 ? 'sun' : sc.day.dow === 6 ? 'sat' : 'wd'] += sc.leave.hours;
    });
    function lh(k) { return load[k] ? n2(load[k]) : ''; }
    var phAll = Number(u('ph')) || 0;
    return {
      week_start: ws, week_end: wk.weekEnd, pay_date: C.payDate(ws),
      ordinary_hours: u('ordinary'), night_hours: u('night'), saturday_hours: u('satPrem'), sunday_hours: u('sunPrem'),
      public_holiday_hours: phAll ? n2(phAll - phOt) || '' : '', public_holiday_overtime_hours: phOt ? n2(phOt) : '', overtime_150_hours: u('ot1'), overtime_200_hours: u('ot2'), annual_leave_hours: u('al'),
      leave_loading_mon_fri_hours: lh('wd'), leave_loading_saturday_hours: lh('sat'), leave_loading_sunday_hours: lh('sun'),
      sick_leave_hours: u('sick'), public_holiday_off_hours: u('phOff'), meal_allowances: u('meal'),
      gross: wk.total.toFixed(2), tax: wk.tax.toFixed(2), net: wk.net.toFixed(2), super: wk.superAmt.toFixed(2),
      payslip_gross: check == null ? '' : check,
      difference: check == null ? '' : n2(check - wk.total).toFixed(2),
      paid_correctly_on: state.paid && state.paid[ws] ? state.paid[ws].on : ''
    };
  }

  // Tax settings.csv: the income tax brackets and other tax rules for one financial year.
  // Change any number here (or in Settings > Tax) and the app uses it.
  var TAX_COLS = ['row', 'name', 'value', 'income_from', 'income_to', 'tax_percent', 'note'];
  var THRESHOLD_WORDS = { scale2: 'claimed', scale1: 'not claimed', none: 'no tax' };
  var TAX_SETTINGS = [
    ['medicare_levy_percent', 'medicarePct', 'Medicare levy, % of yearly pay'],
    ['medicare_none_up_to', 'medicareFrom', 'No Medicare levy if yearly pay is this much or less'],
    ['medicare_full_from', 'medicareTo', 'Full Medicare levy above this yearly pay (phased in between)'],
    ['low_income_offset', 'litoMax', 'Low income tax offset: most you can get in a year'],
    ['low_income_offset_full_up_to', 'litoFullTo', 'Full offset if yearly pay is this much or less'],
    ['low_income_offset_cut_1_cents', 'litoCut1', 'Then the offset goes down by this many cents for each $1 over'],
    ['low_income_offset_cut_2_from', 'litoMidFrom', 'From this yearly pay'],
    ['low_income_offset_cut_2_cents', 'litoCut2', '... it goes down by this many cents for each $1 over, until it is $0']
  ];
  function taxFile(state, fy) {
    var C = calc(), r = C.taxRulesFor(state, fy), rows = [
      { row: 'setting', name: 'financial_year', value: C.fyLabel(fy), note: '1 July to 30 June' },
      { row: 'setting', name: 'tax_free_threshold', value: THRESHOLD_WORDS[C.taxScaleFor(state, fy)] || 'claimed', note: 'claimed (your main job), not claimed (a second job), or no tax' }
    ];
    r.brackets.forEach(function (b, i) {
      var nx = r.brackets[i + 1];
      rows.push({ row: 'bracket', income_from: b.from, income_to: nx ? nx.from - 1 : 'and over', tax_percent: b.pct,
        note: i === 0 ? 'Yearly income. Change income_from and tax_percent; income_to is worked out from the next row.' : '' });
    });
    TAX_SETTINGS.forEach(function (t) { rows.push({ row: 'setting', name: t[0], value: r[t[1]], note: t[2] }); });
    rows.push({ row: 'setting', name: 'round_up_to_whole_dollar', value: r.roundUp === false ? 'no' : 'yes', note: 'yes matches the ATO weekly tax tables' });
    rows.push({ row: 'setting', name: 'rules_from', value: state.taxRules && state.taxRules[fy] ? 'changed by you' : 'built in (ATO rates for ' + C.fyLabel(fy) + ')', note: 'The ATO can change these each year. Check them at ato.gov.au' });
    return table(TAX_COLS, rows);
  }
  function readTaxRows(rows, path, fy, st, problems) {
    var C = calc(), def = C.taxDefaults(fy), got = JSON.parse(JSON.stringify(def)), brackets = [], bad = false;
    function n(v) { var x = parseFloat(String(v).replace(/[$,%\s]/g, '')); return isNaN(x) ? null : x; }
    rows.forEach(function (o) {
      var where = path + ' row ' + o._row + ': ';
      if (o.row === 'setting' && (o.name === 'tax_free_threshold' || o.name === 'tax_table')) {
        var v = String(o.value).toLowerCase().trim();
        var sc = /^(claimed|yes|scale ?2)$/.test(v) ? 'scale2' : /^(not claimed|no|scale ?1)$/.test(v) ? 'scale1' : /^(no tax|none)$/.test(v) ? 'none' : null;
        if (!sc) problems.push(where + 'tax_free_threshold should be claimed, not claimed or no tax.');
        else if (st.tax[fy] == null || st.tax[fy] === (st.settings.taxScale || 'scale2')) st.tax[fy] = sc;
      } else if (o.row === 'bracket') {
        var from = n(o.income_from), pct = n(o.tax_percent);
        if (from == null || pct == null || from < 0 || pct < 0 || pct > 100) { problems.push(where + 'income_from and tax_percent should be numbers (tax_percent 0 to 100).'); bad = true; return; }
        brackets.push({ from: from, pct: pct });
      } else if (o.row === 'setting' && o.name === 'round_up_to_whole_dollar') {
        got.roundUp = !/^(no|false|0)$/i.test(String(o.value).trim());
      } else if (o.row === 'setting') {
        var t = TAX_SETTINGS.filter(function (x) { return x[0] === o.name; })[0];
        if (!t) return;
        var val = n(o.value);
        if (val == null || val < 0) { problems.push(where + o.name + ' should be a number.'); bad = true; return; }
        got[t[1]] = val;
      }
    });
    if (bad) return;
    if (brackets.length) {
      brackets.sort(function (a, b) { return a.from - b.from; });
      if (brackets[0].from !== 0) { problems.push(path + ': the first tax bracket should start at income_from 0.'); return; }
      got.brackets = brackets;
    }
    if (JSON.stringify(got) !== JSON.stringify(def)) { if (!st.taxRules[fy]) st.taxRules[fy] = got; }
  }

  // { path: csv text } for every file the app keeps in the "Pay Check" folder.
  function toTree(state) {
    var C = calc();
    var list = state.contracts.slice().sort(function (a, b) { return a.from < b.from ? -1 : a.from > b.from ? 1 : 0; });
    function where(date) { var r = C.contractIndex(state.contracts, date); return r.index; }
    var buckets = {}; // contract index -> fy -> { punches, ruleDays, pay, leave, holidays }
    function B(ci, fy) {
      buckets[ci] = buckets[ci] || {};
      return buckets[ci][fy] = buckets[ci][fy] || { punches: [], ruleDays: [], pay: [], leave: [], holidays: [] };
    }
    // A year folder is only made when it holds something: punches, pay, leave, rule days,
    // or a public holiday you added yourself. The current year of the current contract is always there.
    var last = list.length - 1;
    B(last, C.fyOf(C.today() > list[last].from ? C.today() : list[last].from));
    var dates = Object.keys(state.days).sort();
    dates.forEach(function (d) {
      var pr = punchRow(state, d);
      if (pr) B(where(d), C.fyOf(d)).punches.push(pr);
      var r = state.days[d].rules;
      if (r && Object.keys(r).length) {
        B(where(d), C.fyOf(d)).ruleDays.push({
          date: d, day: DAY_FULL[C.dow(d)], contract_day: r.contractDay == null ? 'auto' : (r.contractDay ? 'yes' : 'no'),
          contract_start: r.start, contract_end: r.end, night_loading: r.night === false ? 'no' : 'yes', updated: state.days[d].ts || ''
        });
      }
    });
    // Weeks: contract of the week's Saturday, financial year of the pay date
    var weeks = {};
    dates.forEach(function (d) { weeks[C.weekStart(d)] = true; });
    Object.keys(state.checks || {}).forEach(function (w) { weeks[w] = true; });
    Object.keys(state.paid || {}).forEach(function (w) { weeks[w] = true; });
    Object.keys(weeks).sort().forEach(function (ws) {
      var row = payRow(state, ws);
      if (row) B(where(C.addDays(ws, 6)), C.fyOf(C.payDate(ws))).pay.push(row);
    });
    // Leave hours: one row per week from the first starting balance, by the Wednesday it is credited
    var ls = C.leaveStart(state, null);
    if (ls) {
      var last = C.weekStart(C.today());
      Object.keys(weeks).forEach(function (w) { if (w > last) last = w; });
      for (var ws = C.weekStart(ls.asOf); ws <= last; ws = C.addDays(ws, 7)) {
        var b = C.leaveBalance(state, C.addDays(ws, 6)), p = C.leaveBalance(state, C.addDays(ws, -1));
        if (!b) continue;
        if (!p || p.from !== b.from) p = { earnedA: 0, earnedS: 0, takenA: 0, takenS: 0 };
        var hrs = 0;
        for (var i = 0; i < 7; i++) { var d = C.addDays(ws, i); if (C.resolveDay(state, d).contractDay) hrs += C.contractHours(state, d); }
        var credit = C.addDays(ws, 3);
        B(where(credit), C.fyOf(credit)).leave.push({
          week_start: ws, credited_on: credit > b.from ? credit : '(before start)', contract_hours: n2(hrs),
          annual_earned: n4(b.earnedA - p.earnedA), annual_taken: n2(b.takenA - p.takenA), annual_balance: n4(b.annual), annual_balance_text: hmText(b.annual),
          sick_earned: n4(b.earnedS - p.earnedS), sick_taken: n2(b.takenS - p.takenS), sick_balance: n4(b.sick), sick_balance_text: hmText(b.sick)
        });
      }
    }
    var defaults = {};
    C.QLD_HOLIDAYS.forEach(function (h) { defaults[h.date + '|' + h.name] = true; });
    state.holidays.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }).forEach(function (h) {
      if (h.date < list[0].from) return;
      var ci = where(h.date), fy = C.fyOf(h.date);
      if (buckets[ci] && buckets[ci][fy]) buckets[ci][fy].holidays.push(h);
      else if (!defaults[h.date + '|' + h.name]) B(ci, fy).holidays.push(h);
    });

    var out = {};
    list.forEach(function (c, i) {
      var cf = contractFolder(i, c);
      var end = list[i + 1] ? C.addDays(list[i + 1].from, -1) : '';
      out[cf + '/Contract.csv'] = table(['contract_number', 'start_date', 'end_date', 'base_rate', 'contract_start', 'contract_end', 'contract_days'], [{
        contract_number: i + 1, start_date: c.from, end_date: end || '(current)', base_rate: c.rate, contract_start: c.start, contract_end: c.end,
        contract_days: c.days.map(function (d) { return DAY_NAMES[d]; }).join(' ')
      }]);
      out[cf + '/Rules.csv'] = table(['name', 'value', 'what_it_is'], C.RULE_KEYS.map(function (k) {
        return { name: k, value: c.rules && c.rules[k] != null ? c.rules[k] : state.settings[k], what_it_is: RULE_INFO[k] || '' };
      }));
      var lb = [];
      if (c.leave) lb.push({ type: 'entered', as_at: c.leave.asOf, annual_hours: n4(c.leave.al), annual: hmText(c.leave.al), sick_hours: n4(c.leave.sl), sick: hmText(c.leave.sl) });
      var carried = C.leaveBalance(state, C.addDays(c.from, -1));
      if (carried && i > 0) lb.push({ type: 'carried_in (worked out, not read back)', as_at: C.addDays(c.from, -1), annual_hours: n4(carried.annual), annual: hmText(carried.annual), sick_hours: n4(carried.sick), sick: hmText(carried.sick) });
      out[cf + '/leave-balance-' + dmy(c.from) + '.csv'] = table(LB_COLS, lb);
      Object.keys(buckets[i] || {}).sort().forEach(function (fy) {
        var f = buckets[i][fy], yf = cf + '/' + C.fyLabel(+fy) + '/';
        out[yf + 'Punches.csv'] = table(P_COLS, f.punches);
        out[yf + 'Pay.csv'] = table(PAY2_COLS, f.pay);
        out[yf + 'Leave hours.csv'] = table(L_COLS, f.leave);
        out[yf + 'Holidays.csv'] = table(['date', 'name'], f.holidays);
        out[yf + 'Rule days.csv'] = table(RD_COLS, f.ruleDays);
        out[yf + 'Tax settings.csv'] = taxFile(state, +fy);
      });
    });
    var srow = [{ type: 'meta', date: '', value: (state.meta && state.meta.updated) || 0 }];
    Object.keys(state.gone || {}).sort().forEach(function (d) { srow.push({ type: 'deleted_day', date: d, value: state.gone[d] }); });
    out['Sync.csv'] = table(['type', 'date', 'value'], srow);
    return out;
  }

  // texts: { path: csv text } as in toTree. Returns { state, problems }.
  function fromTree(texts, defaults) {
    var C = calc();
    var st = { v: 1, settings: Object.assign({}, defaults.settings), contracts: [], holidays: [], days: {}, checks: {}, paid: {}, meta: { updated: 0 }, gone: {}, tax: {}, taxRules: {} };
    var problems = [];
    var folders = {}, yearsWithHolidays = {};
    Object.keys(texts).forEach(function (path) {
      var parts = path.split('/');
      if (parts.length >= 2 && FOLDER_RE.test(parts[0])) (folders[parts[0]] = folders[parts[0]] || []).push(path);
    });
    var anyHolidays = false;
    Object.keys(folders).forEach(function (cf) {
      var m = FOLDER_RE.exec(cf);
      var fromName = m[4] + '-' + (m[3].length < 2 ? '0' : '') + m[3] + '-' + (m[2].length < 2 ? '0' : '') + m[2];
      var c = { from: fromName, rate: 34.5, start: '01:00', end: '09:00', days: [0, 4, 5, 6], rules: {} };
      folders[cf].forEach(function (path) {
        var name = path.slice(cf.length + 1), rows = rowsOf(texts[path]);
        if (name === 'Contract.csv' && rows[0]) {
          var o = rows[0], from = normDate(o.start_date), a = normTime(o.contract_start), z = normTime(o.contract_end), rate = parseFloat(o.base_rate);
          if (from) c.from = from; else problems.push(path + ' row 2: start date "' + o.start_date + '" is not a date.');
          if (!isNaN(rate)) c.rate = rate; else problems.push(path + ' row 2: base rate "' + o.base_rate + '" is not a number.');
          if (a) c.start = a; else problems.push(path + ' row 2: contract start is not a time.');
          if (z) c.end = z; else problems.push(path + ' row 2: contract end is not a time.');
          c.days = String(o.contract_days || '').split(/[\s,]+/).map(function (d) { return DAY_NAMES.indexOf(d.slice(0, 1).toUpperCase() + d.slice(1, 3).toLowerCase()); }).filter(function (d) { return d >= 0; });
        } else if (name === 'Rules.csv') {
          rows.forEach(function (o) {
            if (C.RULE_KEYS.indexOf(o.name) < 0) return;
            if (o.name === 'leaveWithPunches') { c.rules[o.name] = /^(true|yes)$/i.test(o.value); return; }
            var v = parseFloat(o.value);
            if (isNaN(v)) problems.push(path + ' row ' + o._row + ': "' + o.value + '" is not a number for ' + o.name + '.'); else c.rules[o.name] = v;
          });
        } else if (/^leave-balance-.*\.csv$/.test(name)) {
          rows.forEach(function (o) {
            if (o.type !== 'entered') return;
            var d = normDate(o.as_at), al = parseFloat(o.annual_hours), sl = parseFloat(o.sick_hours);
            if (!d || isNaN(al) || isNaN(sl)) { problems.push(path + ' row ' + o._row + ': needs a date, annual_hours and sick_hours.'); return; }
            c.leave = { asOf: d, al: al, sl: sl };
          });
        } else if (/\/Punches\.csv$/.test(name)) readPunches(rows, path, st, problems);
        else if (/\/Pay\.csv$/.test(name)) readPay(rows, path, st, problems);
        else if (/\/Holidays\.csv$/.test(name)) {
          anyHolidays = true;
          var hy = /^(\d{4})-\d{2}\//.exec(name);
          if (hy) yearsWithHolidays[+hy[1]] = true;
          readHolidays(rows, path, st, problems);
        }
        else if (/\/Rule days\.csv$/.test(name)) {
          rows.forEach(function (o) {
            var dd = normDate(o.date);
            if (!dd) { problems.push(path + ' row ' + o._row + ': "' + o.date + '" is not a date.'); return; }
            var r = {}, cd = yesNo(o.contract_day);
            if (cd != null) r.contractDay = cd;
            var rs = normTime(o.contract_start), re = normTime(o.contract_end);
            if (rs === null || re === null) problems.push(path + ' row ' + o._row + ': contract start or end is not a time.');
            else if (rs && re) { r.start = rs; r.end = re; }
            if (String(o.night_loading).toLowerCase() === 'no') r.night = false;
            if (!Object.keys(r).length) return;
            var e = st.days[dd] = st.days[dd] || {};
            e.rules = r;
            if (o.updated) e.ts = Math.max(e.ts || 0, parseInt(o.updated, 10) || 0);
          });
        } else if (/\/Tax settings\.csv$/.test(name)) {
          var fyM = /\/(\d{4})-\d{2}\//.exec('/' + name);
          if (fyM) readTaxRows(rows, path, +fyM[1], st, problems);
        }
      });
      if (!st.contracts.some(function (x) { return x.from === c.from; })) st.contracts.push(c);
    });
    st.contracts.sort(function (a, b) { return a.from < b.from ? -1 : 1; });
    if (!st.contracts.length) st.contracts = JSON.parse(JSON.stringify(defaults.contracts));
    if (!anyHolidays) st.holidays = JSON.parse(JSON.stringify(defaults.holidays));
    // Years without a folder keep the built-in Queensland public holidays.
    else C.QLD_HOLIDAYS.forEach(function (h) {
      if (!yearsWithHolidays[C.fyOf(h.date)] && !st.holidays.some(function (x) { return x.date === h.date; })) st.holidays.push({ date: h.date, name: h.name });
    });
    st.holidays.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    if (texts['Sync.csv'] != null) readSync(rowsOf(texts['Sync.csv']), 'Sync.csv', st, problems);
    // Tax tables that match the default are not stored as their own setting
    Object.keys(st.tax).forEach(function (fy) { if (st.tax[fy] === (st.settings.taxScale || 'scale2')) delete st.tax[fy]; });
    C.upgradeState(st);
    return { state: st, problems: problems };
  }

  /* ---------- noticing edits you make in the files ----------
     After every sync the app remembers what each day and the settings looked like in the files
     it wrote. Next time, a row that is different (or new, or gone) but still has the old
     "updated" time was changed by you outside the app, so it is marked as the newest change. */
  function daySig(e) { var c = Object.assign({}, e); delete c.ts; return JSON.stringify(c); }
  function globalSig(st) { return JSON.stringify([st.contracts, st.holidays, st.checks, st.paid, st.tax || {}, st.taxRules || {}]); }

  function syncBase(st) {
    var b = { days: {}, g: globalSig(st), upd: (st.meta && st.meta.updated) || 0 };
    Object.keys(st.days).forEach(function (d) { b.days[d] = { sig: daySig(st.days[d]), ts: st.days[d].ts || 0 }; });
    return b;
  }

  // Changes remote in place. Returns the list of dates you edited, added or removed.
  function markHandEdits(remote, base, now) {
    var edited = [];
    if (!base) return edited;
    Object.keys(remote.days).forEach(function (d) {
      var e = remote.days[d], b = base.days[d];
      if (b) {
        if (daySig(e) !== b.sig && (e.ts || 0) === b.ts) { e.ts = now; edited.push(d); }
      } else if (!e.ts) { e.ts = now; edited.push(d); }
    });
    Object.keys(base.days).forEach(function (d) {
      if (!remote.days[d] && !(remote.gone && remote.gone[d] >= base.days[d].ts)) {
        remote.gone = remote.gone || {};
        remote.gone[d] = now;
        edited.push(d);
      }
    });
    if (globalSig(remote) !== base.g && (remote.meta.updated || 0) === base.upd) { remote.meta.updated = now; edited.push('settings'); }
    return edited;
  }

  return { syncBase: syncBase, markHandEdits: markHandEdits, toTree: toTree, fromTree: fromTree, dmy: dmy, FOLDER_RE: FOLDER_RE,
    toCSV: toCSV, fromCSV: fromCSV, parseCSV: parseCSV, FILES: FILES, toFiles: toFiles, fromFiles: fromFiles, normTime: normTime, normDate: normDate };
});
