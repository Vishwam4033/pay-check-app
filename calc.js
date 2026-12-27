(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PayCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  // Queensland public holidays 2026 and 2027, from qld.gov.au (page updated 16 Jan 2026).
  // Christmas Eve is a part-day holiday (6pm to midnight) so it is not listed.
  var QLD_HOLIDAYS = [
    ['2026-01-01', "New Year's Day"],
    ['2026-01-26', 'Australia Day'],
    ['2026-04-03', 'Good Friday'],
    ['2026-04-04', 'Day after Good Friday'],
    ['2026-04-05', 'Easter Sunday'],
    ['2026-04-06', 'Easter Monday'],
    ['2026-04-25', 'Anzac Day'],
    ['2026-05-04', 'Labour Day'],
    ['2026-08-12', 'Royal Queensland Show (Brisbane area)'],
    ['2026-10-05', "King's Birthday"],
    ['2026-12-25', 'Christmas Day'],
    ['2026-12-26', 'Boxing Day'],
    ['2026-12-28', 'Boxing Day (additional day)'],
    ['2027-01-01', "New Year's Day"],
    ['2027-01-26', 'Australia Day'],
    ['2027-03-26', 'Good Friday'],
    ['2027-03-27', 'Day after Good Friday'],
    ['2027-03-28', 'Easter Sunday'],
    ['2027-03-29', 'Easter Monday'],
    ['2027-04-26', 'Anzac Day (observed Monday)'],
    ['2027-05-03', 'Labour Day'],
    ['2027-08-11', 'Royal Queensland Show (Brisbane area)'],
    ['2027-10-04', "King's Birthday"],
    ['2027-12-25', 'Christmas Day'],
    ['2027-12-26', 'Boxing Day'],
    ['2027-12-27', 'Christmas Day (additional day)'],
    ['2027-12-28', 'Boxing Day (additional day)']
  ].map(function (x) { return { date: x[0], name: x[1] }; });

  // Tax is worked out from the yearly income brackets, the same way the ATO does it:
  //   1. weekly pay x 52 = pay for a year
  //   2. tax on each bracket of that yearly pay, at that bracket's rate
  //   3. less the low income tax offset (only if you claim the tax-free threshold)
  //   4. plus the Medicare levy (none for low incomes, phased in up to the upper limit)
  //   5. divided by 52, rounded up to the next whole dollar (this matches the ATO weekly tax tables)
  // Every number can be changed for each financial year in Settings > Tax, or in Tax settings.csv.
  function taxDefaults(fy) {
    fy = +fy || 2026;
    var brackets = fy >= 2024
      ? [{ from: 0, pct: 0 }, { from: 18201, pct: fy >= 2027 ? 14 : fy >= 2026 ? 15 : 16 }, { from: 45001, pct: 30 }, { from: 135001, pct: 37 }, { from: 190001, pct: 45 }]
      : [{ from: 0, pct: 0 }, { from: 18201, pct: 19 }, { from: 45001, pct: 32.5 }, { from: 120001, pct: 37 }, { from: 180001, pct: 45 }];
    return {
      brackets: brackets,
      medicarePct: 2,
      medicareFrom: fy >= 2024 ? 27222 : fy === 2023 ? 26000 : 24276,
      medicareTo: fy >= 2024 ? 34027 : fy === 2023 ? 32500 : 30345,
      litoMax: 700, litoFullTo: 37500, litoCut1: 5, litoMidFrom: 45000, litoCut2: 1.5,
      roundUp: true
    };
  }
  var TAX = { source: 'ATO income tax brackets' };

  // Tax on a yearly income, bracket by bracket. Returns [{from, to, pct, amount, tax}] and the total.
  function bracketTax(yearly, brackets) {
    var list = brackets.slice().sort(function (a, b) { return a.from - b.from; }), parts = [], total = 0;
    list.forEach(function (br, i) {
      var lo = i === 0 ? 0 : br.from - 1;
      var hi = i + 1 < list.length ? list[i + 1].from - 1 : Infinity;
      if (yearly <= lo) return;
      var amt = Math.min(yearly, hi) - lo, tax = amt * (Number(br.pct) || 0) / 100;
      parts.push({ from: br.from, to: hi, pct: Number(br.pct) || 0, amount: amt, tax: tax });
      total += tax;
    });
    return { parts: parts, total: total };
  }

  // scale: 'scale2' = tax-free threshold claimed, 'scale1' = not claimed (second job), 'none' = no tax.
  // rules: the tax rules for the financial year (taxRulesFor), or the 2026-27 rules if left out.
  function taxDetail(gross, scale, rules) {
    rules = rules || taxDefaults(2026);
    var out = { weekly: 0, yearly: 0, incomeTax: 0, offset: 0, medicare: 0, total: 0, parts: [], scale: scale || 'scale2' };
    if (scale === 'none' || !(gross > 0)) return out;
    var A = round2(gross * 52);
    out.yearly = A;
    var br = rules.brackets.slice().sort(function (a, b) { return a.from - b.from; });
    if (scale === 'scale1') {
      // No tax-free threshold: your other job already uses the tax-free part, so this pay
      // is taxed as if it comes on top of it.
      var free = br.length > 1 ? br[1].from - 1 : 0;
      var all = bracketTax(A + free, br);
      out.parts = all.parts;
      out.incomeTax = all.total - bracketTax(free, br).total;
      out.medicare = A * rules.medicarePct / 100;
    } else {
      var bt = bracketTax(A, br);
      out.parts = bt.parts;
      out.incomeTax = bt.total;
      var o = A <= rules.litoFullTo ? rules.litoMax
        : A <= rules.litoMidFrom ? rules.litoMax - (A - rules.litoFullTo) * rules.litoCut1 / 100
        : rules.litoMax - (rules.litoMidFrom - rules.litoFullTo) * rules.litoCut1 / 100 - (A - rules.litoMidFrom) * rules.litoCut2 / 100;
      out.offset = Math.min(out.incomeTax, Math.max(0, o));
      out.medicare = A <= rules.medicareFrom ? 0
        : A <= rules.medicareTo ? Math.min((A - rules.medicareFrom) * 0.1, A * rules.medicarePct / 100)
        : A * rules.medicarePct / 100;
    }
    out.total = Math.max(0, out.incomeTax - out.offset) + out.medicare;
    var w = out.total / 52;
    out.weekly = Math.max(0, rules.roundUp === false ? Math.round(w) : Math.ceil(w - 1e-6));
    return out;
  }
  function weeklyTax(gross, scale, rules) { return taxDetail(gross, scale, rules).weekly; }

  // Lines that count as ordinary time earnings for super (not overtime, not allowances).
  // Leave and annual leave loading count too (Amazon payslips include them in super).
  var SUPER_KEYS = ['ordinary', 'night', 'satPrem', 'sunPrem', 'ph', 'al', 'alLoad', 'sick', 'phOff'];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function round2(x) { return Math.round((x + Number.EPSILON) * 100) / 100; }
  function round4(x) { return Math.round((x + Number.EPSILON) * 10000) / 10000; }

  function parseDate(s) {
    var p = s.split('-').map(Number);
    return { y: p[0], m: p[1], d: p[2] };
  }
  function fmtDate(dt) {
    return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
  }
  function addDays(s, n) {
    var p = parseDate(s);
    return fmtDate(new Date(Date.UTC(p.y, p.m - 1, p.d + n)));
  }
  function dow(s) {
    var p = parseDate(s);
    return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  }
  function weekStart(s) { return addDays(s, -dow(s)); }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function toMin(dateStr, timeStr) {
    var p = parseDate(dateStr);
    var q = timeStr.split(':').map(Number);
    return Date.UTC(p.y, p.m - 1, p.d, q[0], q[1]) / 60000;
  }
  function overlap(a0, a1, b0, b1) {
    return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  }

  function defaultState() {
    return upgradeState({
      v: 1,
      settings: {
        nightPct: 30,
        satPct: 150,
        sunPct: 200,
        phPct: 250,
        ot1Pct: 150,
        ot1Hours: 2,
        ot2Pct: 200,
        mealAmount: 22.32,
        superPct: 12,
        taxScale: 'scale2',
        earlyAskMin: 20,
        // Leave
        contractBreakMin: 30,     // unpaid break inside contract hours (1:00 to 9:00 less 30 min = 7.5 h)
        alLoadMin: 17.5,          // annual leave loading is at least this %
        alLoadWeekday: 30,        // Mon to Fri loading (night loading)
        alLoadSat: 50,            // Saturday loading (Saturday premium)
        alLoadSun: 100,           // Sunday loading (Sunday premium)
        alAccrual: 0.0772,        // annual leave earned per contract hour
        slAccrual: 0.0386,        // sick leave earned per contract hour
        leaveStartDate: '',       // balances below are as shown in A to Z on this date
        alStart: 0,
        slStart: 0,
        leaveWithPunches: false   // false = a leave day is a whole day, punches ignored
      },
      contracts: [
        { from: '2025-01-01', rate: 34.5, start: '01:00', end: '09:00', days: [0, 4, 5, 6] }
      ],
      tax: {},
      holidays: QLD_HOLIDAYS.map(function (h) { return { date: h.date, name: h.name }; }),
      days: {},
      checks: {},
      paid: {},
      meta: { updated: 0 },
      gone: {}
    });
  }

  /* ---------- merging two copies (this device and Google Drive) ---------- */

  function cloneJ(o) { return JSON.parse(JSON.stringify(o)); }

  // Each day keeps the newer copy (by its "ts" time). A deleted day stays deleted
  // unless it was changed again after the delete. Settings, contracts, holidays,
  // payslip checks and paid weeks come from whichever copy changed them last.
  // Screenshots kept only on this device are never lost.
  function mergeStates(local, remote) {
    var out = cloneJ(remote);
    out.meta = out.meta || { updated: 0 };
    var lm = (local.meta && local.meta.updated) || 0;
    if (lm > (out.meta.updated || 0)) {
      ['settings', 'contracts', 'holidays', 'checks', 'paid', 'tax', 'taxRules'].forEach(function (k) { if (local[k] !== undefined) out[k] = cloneJ(local[k]); });
      out.meta.updated = lm;
    }
    var gone = {};
    [local.gone || {}, remote.gone || {}].forEach(function (g) {
      Object.keys(g).forEach(function (d) { gone[d] = Math.max(gone[d] || 0, g[d]); });
    });
    var dates = {};
    Object.keys(local.days || {}).forEach(function (d) { dates[d] = true; });
    Object.keys(remote.days || {}).forEach(function (d) { dates[d] = true; });
    out.days = {};
    Object.keys(dates).forEach(function (d) {
      var L = local.days && local.days[d], R = remote.days && remote.days[d];
      var pick = !L ? R : !R ? L : ((L.ts || 0) > (R.ts || 0) ? L : R);
      if (gone[d] && gone[d] >= (pick.ts || 0)) return;
      pick = cloneJ(pick);
      if (L && L.shots) {
        L.shots.forEach(function (r) {
          if (r.where === 'device' && !(pick.shots || []).some(function (x) { return x.id === r.id; })) {
            pick.shots = (pick.shots || []).concat([r]);
          }
        });
      }
      out.days[d] = pick;
      delete gone[d];
    });
    out.gone = gone;
    return out;
  }

  function lineDefs(s) {
    return [
      { key: 'ordinary', label: 'Ordinary Hours', mult: 1 },
      { key: 'night', label: 'Night Shift Premium ' + s.nightPct + '%', mult: s.nightPct / 100 },
      { key: 'ot1', label: 'Overtime ' + s.ot1Pct + '%', mult: s.ot1Pct / 100 },
      { key: 'ot2', label: 'Overtime ' + s.ot2Pct + '%', mult: s.ot2Pct / 100 },
      { key: 'satPrem', label: 'Saturday Premium ' + (s.satPct - 100) + '%', mult: (s.satPct - 100) / 100 },
      { key: 'sunPrem', label: 'Sunday Premium ' + (s.sunPct - 100) + '%', mult: (s.sunPct - 100) / 100 },
      { key: 'ph', label: 'Public Holiday ' + s.phPct + '%', mult: s.phPct / 100 }
    ];
  }

  // Settings that belong to a contract. Each contract keeps its own copy, so a change from a
  // date never changes days before it.
  var RULE_KEYS = ['nightPct', 'satPct', 'sunPct', 'phPct', 'ot1Pct', 'ot1Hours', 'ot2Pct', 'mealAmount', 'earlyAskMin', 'superPct',
    'contractBreakMin', 'alLoadMin', 'alLoadWeekday', 'alLoadSat', 'alLoadSun', 'alAccrual', 'slAccrual', 'leaveWithPunches'];
  function settingsFor(state, date) {
    var c = contractFor(state.contracts, date);
    return Object.assign({}, state.settings, (c && c.rules) || {});
  }
  // Australian financial year: 1 July to 30 June. fyOf('2026-12-26') = 2026, shown as "2026-27".
  function fyOf(date) { var y = +date.slice(0, 4), m = +date.slice(5, 7); return m >= 7 ? y : y - 1; }
  function fyLabel(fy) { return fy + '-' + String((fy + 1) % 100).padStart(2, '0'); }
  function payDate(ws) { return addDays(ws, 10); } // the Wednesday after the week ends
  // The tax rules for a financial year: yours if you changed them, otherwise the built-in ATO rules.
  function taxRulesFor(state, fy) {
    var d = taxDefaults(fy), mine = state.taxRules && state.taxRules[fy];
    if (!mine) return d;
    var r = Object.assign({}, d, mine);
    r.brackets = (mine.brackets && mine.brackets.length ? mine.brackets : d.brackets).map(function (b) { return { from: +b.from, pct: +b.pct }; });
    return r;
  }
  function taxScaleFor(state, fy) { return (state.tax && state.tax[fy]) || state.settings.taxScale || 'scale2'; }
  function contractIndex(contracts, date) {
    var list = contracts.slice().sort(function (a, b) { return a.from < b.from ? -1 : a.from > b.from ? 1 : 0; });
    var idx = 0;
    for (var i = 0; i < list.length; i++) if (list[i].from <= date) idx = i;
    return { list: list, index: idx, contract: list[idx], end: list[idx + 1] ? addDays(list[idx + 1].from, -1) : '' };
  }
  // Old saves had one set of settings for everything: give every contract its own copy,
  // and attach the leave starting balance to the contract it falls in.
  function upgradeState(st) {
    st.tax = st.tax && typeof st.tax === 'object' ? st.tax : {};
    st.taxRules = st.taxRules && typeof st.taxRules === 'object' ? st.taxRules : {};
    delete st.taxCoef; // v2.5.1 kept ATO weekly coefficients; tax now uses income brackets
    st.contracts.forEach(function (c) {
      if (!c.rules) { c.rules = {}; RULE_KEYS.forEach(function (k) { c.rules[k] = st.settings[k]; }); }
      RULE_KEYS.forEach(function (k) { if (c.rules[k] == null) c.rules[k] = st.settings[k]; });
    });
    if (st.settings.leaveStartDate) {
      var c = contractFor(st.contracts, st.settings.leaveStartDate);
      if (c && !c.leave) c.leave = { asOf: st.settings.leaveStartDate, al: Number(st.settings.alStart) || 0, sl: Number(st.settings.slStart) || 0 };
      st.settings.leaveStartDate = ''; st.settings.alStart = 0; st.settings.slStart = 0;
    }
    return st;
  }

  function contractFor(contracts, date) {
    var list = contracts.slice().sort(function (a, b) { return a.from < b.from ? -1 : a.from > b.from ? 1 : 0; });
    var pick = list[0];
    for (var i = 0; i < list.length; i++) {
      if (list[i].from <= date) pick = list[i];
    }
    return pick;
  }

  function findHoliday(state, date) {
    for (var i = 0; i < state.holidays.length; i++) {
      if (state.holidays[i].date === date) return state.holidays[i].name || 'Public holiday';
    }
    return null;
  }

  function resolveDay(state, date) {
    var c = contractFor(state.contracts, date);
    var entry = state.days[date];
    var o = (entry && entry.rules) || {};
    var d = dow(date);
    var defaultContractDay = c.days.indexOf(d) >= 0;
    return {
      date: date,
      dow: d,
      contract: c,
      defaultContractDay: defaultContractDay,
      contractDay: o.contractDay != null ? o.contractDay : defaultContractDay,
      start: o.start || c.start,
      end: o.end || c.end,
      night: o.night != null ? o.night : true,
      holiday: findHoliday(state, date),
      rate: c.rate,
      hasOverride: !!(entry && entry.rules && Object.keys(entry.rules).length)
    };
  }

  /* ---------- leave ---------- */

  // Contract (rostered) hours for a date: contract start to end, less the unpaid break.
  function contractHours(state, date) {
    var day = resolveDay(state, date);
    var a = toMin(date, day.start), z = toMin(date, day.end);
    if (z <= a) z += 1440;
    var cb = settingsFor(state, date).contractBreakMin;
    var brk = cb == null ? 30 : cb;
    return Math.max(0, (z - a - brk) / 60);
  }

  // Annual leave loading % for a date: that day's penalty, but at least the minimum.
  function leaveLoadingPct(state, date) {
    var s = settingsFor(state, date), day = resolveDay(state, date);
    var pen = day.dow === 0 ? s.alLoadSun : day.dow === 6 ? s.alLoadSat : (day.night ? s.alLoadWeekday : 0);
    return Math.max(Number(s.alLoadMin) || 0, Number(pen) || 0);
  }

  function computeShift(state, date) {
    var s = settingsFor(state, date);
    var entry = state.days[date];
    if (entry && entry.bad) {
      var rb = computeWork({ settings: s, contracts: state.contracts, holidays: state.holidays, days: {}, paid: state.paid }, date);
      rb.status = 'error';
      rb.error = entry.bad + ' Fix it in the file, or open this day and type the times again.';
      rb.leave = null;
      return rb;
    }
    var lv = entry && entry.leave;
    var res;
    if (lv && !s.leaveWithPunches) {
      var noShift = Object.assign({}, state, { days: Object.assign({}, state.days) });
      noShift.days[date] = Object.assign({}, entry);
      delete noShift.days[date].shift;
      res = computeWork(noShift, date);
    } else {
      res = computeWork(state, date);
    }
    res.leave = null;
    if (!lv || !(lv.type === 'annual' || lv.type === 'sick' || lv.type === 'ph')) return res;
    // "Public holiday off" is only paid on a public holiday.
    if (lv.type === 'ph' && !res.day.holiday) return res;
    var hours = lv.hours == null || lv.hours === '' ? contractHours(state, date) : Number(lv.hours);
    if (!(hours > 0)) return res;
    var rate = res.day.rate;
    var L = { type: lv.type, hours: hours, minutes: Math.round(hours * 60), base: round2(hours * rate), loadPct: 0, loadRate: 0, load: 0 };
    if (lv.type === 'annual') {
      L.loadPct = leaveLoadingPct(state, date);
      L.loadRate = round4(rate * L.loadPct / 100);
      L.load = round2(hours * L.loadRate);
    }
    L.pay = round2(L.base + L.load);
    res.leave = L;
    if (res.status === 'none') res.status = 'ok';
    if (res.status === 'ok') {
      res.pay = round2(res.pay + L.pay);
      res.total = round2(res.total + L.pay);
    }
    return res;
  }

  // The A to Z balance you typed in, from the latest contract that has one on or before the date.
  function leaveStart(state, upTo) {
    var best = null;
    state.contracts.forEach(function (c) {
      if (c.leave && c.leave.asOf && (!upTo || c.leave.asOf <= upTo) && (!best || c.leave.asOf > best.asOf)) best = c.leave;
    });
    if (!best) state.contracts.forEach(function (c) { if (c.leave && c.leave.asOf && (!best || c.leave.asOf < best.asOf)) best = c.leave; });
    return best;
  }

  // Leave balances at the end of a date (inclusive), counted from the A to Z balance you entered.
  // Each Sunday to Saturday week earns contract hours x the accrual rate of that week's contract,
  // credited on its Wednesday.
  function leaveBalance(state, upTo) {
    var st = leaveStart(state, upTo);
    if (!st) return null;
    var from = st.asOf;
    var out = { annual: Number(st.al) || 0, sick: Number(st.sl) || 0, earnedA: 0, earnedS: 0, takenA: 0, takenS: 0, from: from };
    if (upTo <= from) return out;
    for (var ws = weekStart(from); ws <= upTo; ws = addDays(ws, 7)) {
      var credit = addDays(ws, 3);
      if (credit <= from || credit > upTo) continue;
      var hrs = 0;
      for (var i = 0; i < 7; i++) {
        var d = addDays(ws, i);
        if (resolveDay(state, d).contractDay) hrs += contractHours(state, d);
      }
      var s = settingsFor(state, credit);
      out.earnedA += hrs * (Number(s.alAccrual) || 0);
      out.earnedS += hrs * (Number(s.slAccrual) || 0);
    }
    Object.keys(state.days).forEach(function (d) {
      var lv = state.days[d].leave;
      if (!lv || d <= from || d > upTo) return;
      var h = lv.hours == null || lv.hours === '' ? contractHours(state, d) : Number(lv.hours) || 0;
      if (lv.type === 'annual') out.takenA += h;
      if (lv.type === 'sick') out.takenS += h;
    });
    out.annual += out.earnedA - out.takenA;
    out.sick += out.earnedS - out.takenS;
    return out;
  }

  function computeWork(state, date) {
    var s = settingsFor(state, date);
    var day = resolveDay(state, date);
    var entry = state.days[date];
    var sh = entry && entry.shift;
    var res = {
      date: date, day: day, status: 'none', error: '', buckets: {},
      totalMin: 0, ordinaryMin: 0, otMin: 0, pay: 0,
      mealSuggested: false, meal: false, mealAmount: 0, total: 0,
      earlyMin: 0, earlyAsk: false, earlyRounded: false, phOtMin: 0
    };
    if (!sh || (!sh.inT && !sh.outT && !sh.boT && !sh.biT)) return res;
    if (!sh.inT || !sh.outT) {
      res.status = 'incomplete';
      res.error = !sh.inT ? 'Add the clock in time' : 'Add the clock out time';
      return res;
    }
    var inM = toMin(sh.inD || date, sh.inT);
    var outM = toMin(sh.outD || date, sh.outT);
    if (outM <= inM) {
      res.status = 'error';
      res.error = 'Clock out is not after clock in. Check the dates.';
      return res;
    }
    if (outM - inM > 20 * 60) {
      res.status = 'error';
      res.error = 'This shift is ' + Math.floor((outM - inM) / 60) + ' hours long. A date is probably wrong. Check the dates.';
      return res;
    }
    var segs = [[inM, outM]];
    if (sh.boT || sh.biT) {
      if (!sh.boT || !sh.biT) {
        res.status = 'error';
        res.error = 'Enter both break times, or leave both empty.';
        return res;
      }
      var boM = toMin(sh.boD || date, sh.boT);
      var biM = toMin(sh.biD || date, sh.biT);
      if (!(inM <= boM && boM < biM && biM <= outM)) {
        res.status = 'error';
        res.error = 'Break times must be in order, between clock in and clock out. Check the dates.';
        return res;
      }
      segs = [[inM, boM], [biM, outM]];
    }
    var ws = toMin(date, day.start);
    var we = toMin(date, day.end);
    if (we <= ws) we += 1440;

    // Small early start: clock in less than earlyAskMin minutes before contract start.
    // Amazon pays from the contract start, so ask whether to round up or keep the punch.
    var early = ws - inM;
    if (day.contractDay && early > 0 && early < (s.earlyAskMin || 0)) {
      res.earlyMin = early;
      if (sh.early === 'round') {
        if (segs[0][1] > ws) { segs[0][0] = ws; res.earlyRounded = true; }
      } else if (sh.early !== 'keep') {
        res.earlyAsk = true;
      }
    }

    var total = 0;
    segs.forEach(function (g) { total += g[1] - g[0]; });
    var ord = 0;
    if (day.contractDay) {
      segs.forEach(function (g) { ord += overlap(g[0], g[1], ws, we); });
    }
    var ot = total - ord;

    var b = {};
    function add(k, m) { if (m > 0) b[k] = (b[k] || 0) + m; }
    if (day.holiday) {
      // Public holiday: the whole day is paid at the public holiday rate, with no overtime.
      // The hours outside contract hours are still counted, for the Pay.csv column.
      res.phOtMin = total - ord;
      ord = total;
      ot = 0;
      add('ph', total);
    } else {
      add('ordinary', ord);
      if (day.dow === 0) {
        add('sunPrem', ord);
        add('ot2', ot);
      } else {
        if (day.dow === 6) add('satPrem', ord);
        else if (day.night) add('night', ord);
        var first = Math.min(ot, Math.round(s.ot1Hours * 60));
        add('ot1', first);
        add('ot2', ot - first);
      }
    }

    var pay = 0;
    lineDefs(s).forEach(function (def) {
      var m = b[def.key] || 0;
      pay += (m / 60) * round4(day.rate * def.mult);
    });

    res.status = 'ok';
    res.buckets = b;
    res.totalMin = total;
    res.ordinaryMin = ord;
    res.otMin = ot;
    res.pay = round2(pay);
    res.mealSuggested = !day.contractDay && total > 60;
    res.meal = sh.meal == null ? res.mealSuggested : !!sh.meal;
    res.mealAmount = res.meal ? s.mealAmount : 0;
    res.total = round2(res.pay + res.mealAmount);
    return res;
  }

  function computeWeek(state, ws) {
    var byDate = {};
    var shifts = [];
    var paidMin = 0, otMin = 0, leaveMin = 0;
    var acc = [];
    function addLine(key, label, hours, rate, amount) {
      var l = acc.filter(function (x) { return x.label === label; })[0];
      if (!l) { l = { key: key, label: label, hours: 0, rate: rate, exact: 0 }; acc.push(l); }
      if (l.rate !== rate) l.rate = null;
      l.hours += hours;
      l.exact += amount;
    }
    var meals = [];
    for (var i = 0; i < 7; i++) {
      var date = addDays(ws, i);
      var sc = computeShift(state, date);
      byDate[date] = sc;
      if (sc.status !== 'ok') continue;
      shifts.push(sc);
      paidMin += sc.totalMin;
      otMin += sc.otMin;
      var sd = settingsFor(state, date);
      lineDefs(sd).forEach(function (def) {
        var m = sc.buckets[def.key] || 0;
        if (!m) return;
        var r = round4(sc.day.rate * def.mult);
        addLine(def.key, def.label, m / 60, r, (m / 60) * r);
      });
      if (sc.meal) meals.push(sd.mealAmount);
      if (sc.leave) {
        var L = sc.leave, rr = sc.day.rate;
        leaveMin += L.minutes;
        if (L.type === 'annual') {
          addLine('al', 'Annual Leave', L.hours, rr, L.hours * rr);
          if (L.loadPct) addLine('alLoad', 'Annual Leave Loading ' + L.loadPct + '%', L.hours, L.loadRate, L.hours * L.loadRate);
        } else if (L.type === 'ph') {
          addLine('phOff', 'Public Holiday (not worked)', L.hours, rr, L.hours * rr);
        } else {
          addLine('sick', 'Personal Leave', L.hours, rr, L.hours * rr);
        }
      }
    }
    // Same order as the payslip: work lines first, then leave
    var order = ['ordinary', 'night', 'ot1', 'ot2', 'satPrem', 'sunPrem', 'ph', 'sick', 'phOff', 'al', 'alLoad'];
    acc.sort(function (a, b) { return order.indexOf(a.key) - order.indexOf(b.key); });
    var lines = acc.map(function (l) {
      var units = round2(l.hours);
      return { key: l.key, label: l.label, units: units, rate: l.rate, amount: l.rate != null ? round2(units * l.rate) : round2(l.exact) };
    });
    if (meals.length) {
      var same = meals.every(function (m) { return m === meals[0]; });
      lines.push({ key: 'meal', label: 'Meal Allowance', units: meals.length, rate: same ? meals[0] : null,
        amount: round2(meals.reduce(function (a, m) { return a + m; }, 0)) });
    }
    var total = 0, superBase = 0;
    lines.forEach(function (l) {
      total += l.amount;
      if (SUPER_KEYS.indexOf(l.key) >= 0) superBase += l.amount;
    });
    total = round2(total);
    superBase = round2(superBase);
    var sEnd = settingsFor(state, addDays(ws, 6));
    var fy = fyOf(payDate(ws));
    var tax = weeklyTax(total, taxScaleFor(state, fy), taxRulesFor(state, fy));
    return {
      weekStart: ws, weekEnd: addDays(ws, 6), byDate: byDate, shifts: shifts,
      lines: lines, total: total, paidMin: paidMin, otMin: otMin, leaveMin: leaveMin,
      tax: tax, net: round2(total - tax), fy: fy, taxScale: taxScaleFor(state, fy), superPct: sEnd.superPct,
      superBase: superBase, superAmt: round2(superBase * (sEnd.superPct || 0) / 100)
    };
  }

  // Writes a draft from the day sheet into a state object.
  function applyDraft(s, date, d) {
    var rules = {};
    if (d.contractDay === 'yes') rules.contractDay = true;
    if (d.contractDay === 'no') rules.contractDay = false;
    if (d.customHours && d.start && d.end) { rules.start = d.start; rules.end = d.end; }
    if (d.night === false) rules.night = false;
    var entry = {};
    if (Object.keys(rules).length) entry.rules = rules;
    if (d.shots && d.shots.length) entry.shots = d.shots;
    if (d.leaveType === 'annual' || d.leaveType === 'sick' || d.leaveType === 'ph') {
      entry.leave = { type: d.leaveType };
      if (d.leaveHours !== '' && d.leaveHours != null && !isNaN(parseFloat(d.leaveHours))) entry.leave.hours = parseFloat(d.leaveHours);
    }
    if (d.inT || d.outT || d.boT || d.biT) {
      entry.shift = {
        inD: d.inD || '', inT: d.inT || '',
        boD: d.boD || '', boT: d.boT || '',
        biD: d.biD || '', biT: d.biT || '',
        outD: d.outD || '', outT: d.outT || '',
        meal: d.meal == null ? null : !!d.meal
      };
      if (d.early === 'round' || d.early === 'keep') entry.shift.early = d.early;
    }
    if (s.days[date] && s.days[date].ts) entry.ts = s.days[date].ts;
    if (entry.rules || entry.shift || entry.shots || entry.leave) s.days[date] = entry;
    else delete s.days[date];
    var idx = -1;
    for (var i = 0; i < s.holidays.length; i++) if (s.holidays[i].date === date) idx = i;
    if (d.holiday && idx < 0) s.holidays.push({ date: date, name: 'Public holiday (added by you)' });
    if (!d.holiday && idx >= 0) s.holidays.splice(idx, 1);
    s.holidays.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  }

  /* ---------- joining punch pairs from screenshots into shifts ---------- */

  function minToDT(m) {
    var d = new Date(m * 60000);
    return {
      date: d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()),
      time: pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes())
    };
  }

  // A saved shift as tap in / tap out pairs, in minutes.
  function shiftPairs(date, sh) {
    if (!sh || !sh.inT || !sh.outT) return [];
    var a = toMin(sh.inD || date, sh.inT);
    var z = toMin(sh.outD || date, sh.outT);
    if (sh.boT && sh.biT) {
      return [{ a: a, z: toMin(sh.boD || date, sh.boT) }, { a: toMin(sh.biD || date, sh.biT), z: z }];
    }
    return [{ a: a, z: z }];
  }

  // Shift fields from sorted pairs. More than two pairs: keep the longest gap as the break.
  function fieldsFromPairs(pairs, date) {
    var p = pairs.slice().sort(function (x, y) { return x.a - y.a; });
    var f = { inD: '', inT: '', boD: '', boT: '', biD: '', biT: '', outD: '', outT: '' };
    function put(kD, kT, m) {
      var dt = minToDT(m);
      f[kT] = dt.time;
      f[kD] = dt.date === date ? '' : dt.date;
    }
    put('inD', 'inT', p[0].a);
    put('outD', 'outT', p[p.length - 1].z);
    if (p.length >= 2) {
      var best = 0;
      for (var i = 1; i < p.length - 1; i++) if (p[i + 1].a - p[i].z > p[best + 1].a - p[best].z) best = i;
      put('boD', 'boT', p[best].z);
      put('biD', 'biT', p[best + 1].a);
    }
    return f;
  }

  var MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function niceDate(date) { return DAYS[dow(date)] + ' ' + parseInt(date.slice(8, 10), 10) + ' ' + MON3[parseInt(date.slice(5, 7), 10) - 1]; }
  function niceTime(t) { var hh = parseInt(t.slice(0, 2), 10); return (((hh + 11) % 12) + 1) + ':' + t.slice(3, 5) + (hh < 12 ? 'am' : 'pm'); }

  // newPairs: [{ a, z }] in minutes. Joins them with saved punches near those dates.
  // Pairs with a gap under gapMin are one shift. A shift belongs to the day of its last tap out.
  function planImport(state, newPairs, gapMin) {
    gapMin = gapMin || 180;
    var warnings = [];
    var locked = function (date) { return !!(state.paid && state.paid[weekStart(date)]); };
    if (!newPairs.length) return { days: [], cleared: [], warnings: ['No punch pairs were found.'] };

    var outDates = newPairs.map(function (p) { return minToDT(p.z).date; }).sort();
    var from = addDays(outDates[0], -1), to = addDays(outDates[outDates.length - 1], 1);
    var existing = [];
    var touched = {};
    for (var d = from; d <= to; d = addDays(d, 1)) {
      var e = state.days[d];
      if (!e || !e.shift || locked(d)) continue;
      var ps = shiftPairs(d, e.shift);
      if (ps.length) { touched[d] = true; ps.forEach(function (p) { existing.push({ a: p.a, z: p.z, from: d }); }); }
    }

    // A new pair replaces any saved pair it overlaps (the screenshot is the record).
    var fresh = [];
    newPairs.forEach(function (p) {
      if (p.z <= p.a) { warnings.push('A tap out was not after its tap in (' + niceTime(minToDT(p.a).time) + '). It was skipped.'); return; }
      if (fresh.some(function (q) { return q.a === p.a && q.z === p.z; })) return;
      fresh.push({ a: p.a, z: p.z, shot: p.shot });
    });
    existing = existing.filter(function (q) {
      return !fresh.some(function (p) { return p.a < q.z && q.a < p.z; });
    });

    var all = existing.concat(fresh).sort(function (x, y) { return x.a - y.a; });
    var groups = [];
    all.forEach(function (p) {
      var g = groups[groups.length - 1];
      if (g && p.a - g[g.length - 1].z < gapMin) g.push(p); else groups.push([p]);
    });

    var out = {};
    groups.forEach(function (g) {
      var date = minToDT(g[g.length - 1].z).date;
      if (locked(date)) {
        warnings.push(niceDate(date) + ' is in a paid week, so punches for it were not changed. Unlock the week first.');
        return;
      }
      if (out[date]) {
        warnings.push('Two separate shifts end on ' + niceDate(date) + '. Only the later one was kept. Check that day.');
      }
      var shots = [];
      g.forEach(function (p) { if (p.shot != null && shots.indexOf(p.shot) < 0) shots.push(p.shot); });
      out[date] = { date: date, fields: fieldsFromPairs(g, date), pairs: g.length, shots: shots, fromNew: g.some(function (p) { return p.shot != null || !p.from; }) };
      if (g.length > 2) warnings.push(niceDate(date) + ' has ' + g.length + ' tap in and out pairs. Only one break is supported, so the shorter gaps are counted as paid. Check that day.');
    });

    var days = Object.keys(out).sort().map(function (k) { return out[k]; }).filter(function (x) {
      var cur = state.days[x.date] && state.days[x.date].shift;
      if (!x.fromNew && cur) {
        var same = ['inD', 'inT', 'boD', 'boT', 'biD', 'biT', 'outD', 'outT'].every(function (k) { return (cur[k] || '') === x.fields[k]; });
        if (same) return false;
      }
      return true;
    });
    var cleared = Object.keys(touched).filter(function (d) { return !out[d]; }).sort();

    // Shift that looks like only the first half (early start, second screenshot not added yet)
    days.forEach(function (x) {
      var rd = resolveDay(state, x.date);
      if (!rd.contractDay) return;
      var end = toMin(x.date, rd.end);
      var last = toMin(x.fields.outD || x.date, x.fields.outT);
      if (last < end - 60) {
        x.partial = true;
        warnings.push(niceDate(x.date) + ' ends at ' + niceTime(x.fields.outT) + ', well before the contract end. If you started early, add the ' + DAYS[dow(x.date)] + ' screenshot too.');
      }
    });
    return { days: days, cleared: cleared, warnings: warnings };
  }

  return {
    mergeStates: mergeStates, minToDT: minToDT, shiftPairs: shiftPairs, fieldsFromPairs: fieldsFromPairs, planImport: planImport,
    contractHours: contractHours, leaveLoadingPct: leaveLoadingPct, leaveBalance: leaveBalance,
    RULE_KEYS: RULE_KEYS, taxRulesFor: taxRulesFor, taxDefaults: taxDefaults, taxDetail: taxDetail, settingsFor: settingsFor, fyOf: fyOf, fyLabel: fyLabel, payDate: payDate, taxScaleFor: taxScaleFor,
    contractIndex: contractIndex, upgradeState: upgradeState, leaveStart: leaveStart,
    DAYS: DAYS, QLD_HOLIDAYS: QLD_HOLIDAYS, TAX: TAX, SUPER_KEYS: SUPER_KEYS, weeklyTax: weeklyTax,
    round2: round2, round4: round4,
    addDays: addDays, dow: dow, weekStart: weekStart, today: today, toMin: toMin,
    defaultState: defaultState, lineDefs: lineDefs, contractFor: contractFor,
    resolveDay: resolveDay, computeShift: computeShift, computeWeek: computeWeek,
    applyDraft: applyDraft
  };
});
