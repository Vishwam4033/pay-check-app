(function () {
  'use strict';

  var C = window.PayCalc;
  var rootEl = document.getElementById('app');
  var KEY = 'paycheck_v1';
  var RETURN_KEY = 'paycheck_signin_return';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  var APP_VERSION = '3.0.0';
  var state = null;
  var ui = { tab: 'week', ws: null, cal: null, sheet: null, review: null, cSel: null, driveOn: false, busy: '', auth: {} };

  /* ---------- storage ---------- */

  var hasExt = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  // The same code runs as the browser extension (Orion) and as the web app on GitHub Pages.
  var IS_EXT = !!(hasExt && chrome.runtime && chrome.runtime.id);
  var IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var STANDALONE = !!(window.navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches));
  var NATIVE_SWITCH = typeof HTMLInputElement !== 'undefined' && 'switch' in HTMLInputElement.prototype;

  function loadState(cb) {
    var local = null;
    try { local = JSON.parse(localStorage.getItem(KEY)); } catch (e) { local = null; }
    if (hasExt) {
      try {
        chrome.storage.local.get(KEY, function (r) { cb((r && r[KEY]) || local); });
        return;
      } catch (e) { /* fall through */ }
    }
    cb(local);
  }

  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
    if (hasExt) {
      try { var o = {}; o[KEY] = state; chrome.storage.local.set(o); } catch (e) { /* ignore */ }
    }
  }

  // Remembers what each part looked like, so a save can tell which days changed.
  var snap = null;
  function parts(st) {
    var p = { g: JSON.stringify([st.settings, st.contracts, st.holidays, st.checks, st.paid, st.tax, st.taxRules]), days: {} };
    Object.keys(st.days).forEach(function (d) {
      var e = Object.assign({}, st.days[d]);
      delete e.ts;
      p.days[d] = JSON.stringify(e);
    });
    return p;
  }
  // Puts the time on each changed day (and settings), and records deleted days,
  // so the newest change wins when two devices are joined through Google Drive.
  function stamp() {
    var now = Date.now();
    var cur = parts(state);
    if (snap) {
      if (cur.g !== snap.g) state.meta.updated = now;
      Object.keys(cur.days).forEach(function (d) {
        if (cur.days[d] !== snap.days[d]) { state.days[d].ts = now; delete state.gone[d]; }
      });
      Object.keys(snap.days).forEach(function (d) { if (!(d in cur.days)) state.gone[d] = now; });
    }
    snap = parts(state);
  }

  function save() {
    stamp();
    persist();
    scheduleSync();
  }

  /* ---------- sync through the CSV files in Google Drive ---------- */

  var sync = { busy: false, again: false, timer: null, text: '', bad: false, problems: [] };

  function setSync(text, bad, busy) {
    sync.text = text;
    sync.bad = !!bad;
    sync.spin = !!busy;
    var all = document.querySelectorAll('.syncline');
    for (var i = 0; i < all.length; i++) fillSync(all[i]);
  }
  function fillSync(el) {
    el.textContent = '';
    el.className = 'syncline' + (sync.bad ? ' bad' : '') + (sync.spin ? ' busy' : '');
    if (!sync.text) return;
    el.appendChild(icon(sync.bad ? 'warnLine' : sync.spin ? 'sync' : 'cloud'));
    el.appendChild(h('span', null, sync.text));
  }

  function scheduleSync(delay) {
    if (!ui.driveOn) return;
    clearTimeout(sync.timer);
    sync.timer = setTimeout(syncNow, delay == null ? 1500 : delay);
  }

  function clock() {
    var d = new Date();
    return t12(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  }

  // Sync through separate files in the "Pay Check" folder in Google Drive:
  // Punches.csv, Rules.csv, Holidays.csv, Pay.csv, Leave.csv and Sync.csv.
  var BASE_KEY = 'paycheck_syncbase';
  function loadBase() { try { return JSON.parse(localStorage.getItem(BASE_KEY)) || {}; } catch (e) { return {}; } }
  function saveBase(b) { try { localStorage.setItem(BASE_KEY, JSON.stringify(b)); } catch (e) { /* ignore */ } }

  function syncNow() {
    if (!ui.driveOn) return Promise.resolve();
    if (sync.busy) { sync.again = true; return Promise.resolve(); }
    sync.busy = true;
    sync.timer = null;
    setSync('Syncing with Google Drive...', false, true);
    var V = window.PayCSV, S = window.Shots;
    var base = loadBase(), tree = null, texts = {}, changed = false, migrated = '', edited = [];
    var OLD_ROOT = ['Punches.csv', 'Rules.csv', 'Holidays.csv', 'Pay.csv', 'Leave.csv'];
    function isData(p) { var top = p.split('/')[0]; return p === 'Sync.csv' || (V.FOLDER_RE.test(top) && /\.csv$/.test(p)); }
    function read(p) {
      var f = tree.files[p];
      // Skip downloading a file that has not changed since the last sync.
      if (base.mod && base.mod[p] === f.modifiedTime && base.text && base.text[p] != null) { texts[p] = base.text[p]; return Promise.resolve(); }
      return S.readFile(f.id).then(function (t) { if (t != null) texts[p] = t; });
    }
    return S.listTree().then(function (t) {
      tree = t;
      // Every picture belongs in the Screenshots folder. Move any that ended up somewhere else.
      var strays = Object.keys(tree.files).filter(function (p) { return /^image\//.test(tree.files[p].mimeType || '') && p.indexOf('Screenshots/') !== 0; });
      var loose = tree.loose || [];
      if (!strays.length && !loose.length) return;
      return S.ensureFolder(tree, 'Screenshots').then(function (sid) {
        return strays.reduce(function (p, path) {
          return p.then(function () {
            var f = tree.files[path];
            return S.moveTo(f.id, f.parent, sid).then(function () { tree.files['Screenshots/' + path.split('/').pop()] = f; delete tree.files[path]; });
          });
        }, Promise.resolve()).then(function () {
          return loose.reduce(function (p, f) { return p.then(function () { return S.moveTo(f.id, f.parent, sid).catch(function () {}); }); }, Promise.resolve());
        });
      });
    }).then(function () {
      var paths = Object.keys(tree.files).filter(isData);
      var hasContracts = paths.some(function (p) { return p !== 'Sync.csv'; });
      if (!hasContracts) {
        // Older layouts: v2.4 kept files at the top, v2.2 kept one "Pay Check data.csv".
        if (tree.files['Punches.csv'] || tree.files['Rules.csv']) migrated = 'v24';
        else if (tree.files['Pay Check data.csv']) migrated = 'v22';
      }
      var toRead = migrated === 'v24' ? OLD_ROOT.concat(['Sync.csv']).filter(function (p) { return tree.files[p]; })
        : migrated === 'v22' ? ['Pay Check data.csv'] : paths;
      return toRead.reduce(function (p, path) { return p.then(function () { return read(path); }); }, Promise.resolve()).then(function () { return hasContracts; });
    }).then(function (hasContracts) {
      if (migrated === 'v24') {
        var r = V.fromFiles(texts, C.defaultState());
        return { state: C.upgradeState(r.state), problems: r.problems };
      }
      if (migrated === 'v22') return { state: V.fromCSV(texts['Pay Check data.csv'], C.defaultState()), problems: [] };
      if (!hasContracts) return null;
      var parsed = V.fromTree(texts, C.defaultState());
      edited = V.markHandEdits(parsed.state, base.sig, Date.now());
      return parsed;
    }).then(function (parsed) {
      sync.problems = parsed ? parsed.problems : [];
      if (parsed) {
        var before = JSON.stringify(state);
        state = normalize(C.mergeStates(state, normalize(parsed.state)));
        snap = parts(state);
        if (JSON.stringify(state) !== before) { changed = true; persist(); }
      }
      var out = V.toTree(state);
      // A contract folder keeps its start date in its name. If the numbers moved (a contract was
      // added before it), rename the folder instead of making a new one.
      var wanted = {};
      Object.keys(out).forEach(function (p) { var top = p.split('/')[0]; if (V.FOLDER_RE.test(top)) wanted[top.replace(/^\d+-/, '')] = top; });
      var renames = Object.keys(tree.folders).filter(function (f) { return f.indexOf('/') < 0 && V.FOLDER_RE.test(f); }).map(function (f) {
        var target = wanted[f.replace(/^\d+-/, '')];
        return target && target !== f && !tree.folders[target] ? { from: f, to: target } : null;
      }).filter(Boolean);
      return renames.reduce(function (p, r) {
        return p.then(function () {
          return S.renameFile(tree.folders[r.from], r.to).then(function () {
            [tree.folders, tree.files].forEach(function (map) {
              Object.keys(map).forEach(function (k) {
                if (k === r.from || k.indexOf(r.from + '/') === 0) { map[r.to + k.slice(r.from.length)] = map[k]; delete map[k]; }
              });
            });
            Object.keys(texts).forEach(function (k) { if (k.indexOf(r.from + '/') === 0) { texts[r.to + k.slice(r.from.length)] = texts[k]; delete texts[k]; } });
          });
        });
      }, Promise.resolve()).then(function () {
        var mod = {};
        return Object.keys(out).reduce(function (p, path) {
          return p.then(function () {
            var f = tree.files[path];
            var cur = texts[path] != null ? texts[path] : (f && base.mod && base.mod[path] === f.modifiedTime && base.text ? base.text[path] : undefined);
            if (f && cur === out[path]) { mod[path] = f.modifiedTime; return; }
            return S.writeAt(tree, path, out[path]).then(function (w) { mod[path] = w.modifiedTime; tree.files[path] = { id: w.id, modifiedTime: w.modifiedTime }; });
          });
        }, Promise.resolve()).then(function () { return { out: out, mod: mod }; });
      });
    }).then(function (res) {
      var out = res.out;
      // Files and folders that are no longer part of any contract go to the Drive bin.
      var stale = Object.keys(tree.files).filter(function (p) { return isData(p) && p !== 'Sync.csv' && out[p] == null; });
      var keepDirs = {};
      Object.keys(out).forEach(function (p) { var parts = p.split('/'); for (var i = 1; i < parts.length; i++) keepDirs[parts.slice(0, i).join('/')] = true; });
      var staleDirs = Object.keys(tree.folders).filter(function (d) { return V.FOLDER_RE.test(d.split('/')[0]) && !keepDirs[d]; })
        .filter(function (d, i, arr) { return !arr.some(function (o) { return o !== d && d.indexOf(o + '/') === 0; }); });
      var jobs = stale.filter(function (p) { return !staleDirs.some(function (d) { return p.indexOf(d + '/') === 0; }); }).map(function (p) { return tree.files[p].id; })
        .concat(staleDirs.map(function (d) { return tree.folders[d]; }));
      return jobs.reduce(function (p, id) { return p.then(function () { return S.trash(id).catch(function () {}); }); }, Promise.resolve()).then(function () {
        if (migrated === 'v24') {
          return S.ensureFolder(tree, 'Old files (v2.4)').then(function (oldDir) {
            return OLD_ROOT.filter(function (p) { return tree.files[p]; }).reduce(function (p, name) {
              return p.then(function () { return S.moveTo(tree.files[name].id, tree.root, oldDir); });
            }, Promise.resolve());
          });
        }
        if (migrated === 'v22') return S.renameFile(tree.files['Pay Check data.csv'].id, 'Pay Check data (old backup).csv');
      }).then(function () {
        saveBase({ mod: res.mod, text: out, sig: V.syncBase(V.fromTree(out, C.defaultState()).state) });
      });
    }).then(function () {
      sync.busy = false;
      var msg = 'Synced with Google Drive at ' + clock();
      if (edited.length) msg += '. Picked up your edits to ' + edited.length + ' item' + (edited.length > 1 ? 's' : '') + ' in the files.';
      if (migrated) msg += '. Your data is now in contract and year folders.';
      if (sync.problems.length) msg += ' ' + sync.problems.length + ' row' + (sync.problems.length > 1 ? 's' : '') + ' in the files need fixing.';
      setSync(msg, sync.problems.length > 0);
      // Update the page behind an open sheet, but never the sheet you are typing in.
      if (changed || sync.problems.length) renderMain();
      if (sync.again) { sync.again = false; syncNow(); }
    }).catch(function (e) {
      sync.busy = false;
      setSync('Sync failed: ' + e.message, true);
      if (sync.again) { sync.again = false; scheduleSync(5000); }
    });
  }

  function normalize(st) {
    var d = C.defaultState();
    if (!st || typeof st !== 'object') return d;
    var out = {
      v: 1,
      settings: Object.assign(d.settings, st.settings || {}),
      contracts: Array.isArray(st.contracts) && st.contracts.length ? st.contracts : d.contracts,
      holidays: Array.isArray(st.holidays) ? st.holidays : d.holidays,
      days: st.days && typeof st.days === 'object' ? st.days : {},
      checks: st.checks && typeof st.checks === 'object' ? st.checks : {},
      paid: st.paid && typeof st.paid === 'object' ? st.paid : {},
      meta: st.meta && typeof st.meta === 'object' ? st.meta : { updated: 0 },
      gone: st.gone && typeof st.gone === 'object' ? st.gone : {},
      tax: st.tax && typeof st.tax === 'object' ? st.tax : {},
      taxRules: st.taxRules && typeof st.taxRules === 'object' ? st.taxRules : {}
    };
    sortContracts(out);
    C.upgradeState(out);
    Object.keys(out.days).forEach(function (k) {
      var e = out.days[k];
      if (e && e.shot) { e.shots = (e.shots || []).concat([e.shot]); delete e.shot; }
    });
    return out;
  }

  function sortContracts(s) {
    s.contracts.sort(function (a, b) { return a.from < b.from ? -1 : a.from > b.from ? 1 : 0; });
  }


  /* ---------- helpers ---------- */

  function h(tag, props) {
    var el = document.createElement(tag);
    var after = {};
    var p = props || {};
    Object.keys(p).forEach(function (k) {
      var v = p[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k.indexOf('on') === 0 && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') after[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    if ('value' in after) el.value = after.value;
    if ('checked' in after) el.checked = !!after.checked;
    if ('disabled' in after) el.disabled = !!after.disabled;
    return el;
  }
  function append(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }

  function money(n) {
    var s = Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-$' : '$') + s;
  }
  function hm(min) {
    var m = Math.round(min);
    return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
  }
  function t12(t) {
    if (!t) return '';
    var p = t.split(':').map(Number);
    var h12 = ((p[0] + 11) % 12) + 1;
    return h12 + ':' + String(p[1]).padStart(2, '0') + (p[0] < 12 ? 'am' : 'pm');
  }
  function dShort(date) {
    var p = date.split('-').map(Number);
    return p[2] + ' ' + MONTHS[p[1] - 1];
  }
  function dayName(date) { return C.DAYS[C.dow(date)]; }
  function dayShort(date) { return dayName(date).slice(0, 3) + ' ' + dShort(date); }
  // "20–26 Dec" or "28 Dec – 3 Jan"
  function rangeLabel(a, b) {
    var pa = a.split('-').map(Number), pb = b.split('-').map(Number);
    if (pa[1] === pb[1]) return pa[2] + '\u2013' + pb[2] + ' ' + MONTHS[pb[1] - 1];
    return dShort(a) + ' \u2013 ' + dShort(b);
  }
  // Rules of the contract that a date belongs to.
  function sFor(date) { return C.settingsFor(state, date); }
  // 150.55 -> "150 h 33 min" (like A to Z)
  function hrsMin(hours) {
    var neg = hours < 0;
    var m = Math.round(Math.abs(hours) * 60);
    return (neg ? '-' : '') + Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  }
  var LEAVE_NAME = { annual: 'Annual leave', sick: 'Sick leave', ph: 'Public holiday off' };
  function num(v, fallback) { var n = parseFloat(v); return isNaN(n) ? fallback : n; }
  // Reads a number typed in a box: "$1,234.5" -> 1234.5. Returns null when there is no number yet.
  function parseNum(v) {
    var s = String(v == null ? '' : v).replace(/[$,%\s]/g, '');
    if (s === '' || s === '.' || s === '-') return null;
    var n = parseFloat(s);
    return isNaN(n) ? null : Math.max(0, n);
  }
  function fmtNum(n) { return n == null || isNaN(n) ? '' : String(n); }
  // Number boxes grow with what is typed, so "$34.50 /h" stays together on the right.
  function autosize(inp, minCh) {
    function fit() { inp.style.width = (Math.max(minCh || 2, String(inp.value || inp.placeholder || '').length) + 0.5) + 'ch'; }
    inp.addEventListener('input', fit);
    inp.addEventListener('change', fit);
    fit();
    return inp;
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function isLocked(date) { return !!state.paid[C.weekStart(date)]; }

  /* ---------- icons, drawn like SF Symbols ---------- */

  var GEAR = 'M9.90 4.18L10.21 1.86A10.3 10.3 0 0 1 13.79 1.86L14.10 4.18A8.1 8.1 0 0 1 16.05 4.99L17.91 3.56A10.3 10.3 0 0 1 20.44 6.09L19.01 7.95A8.1 8.1 0 0 1 19.82 9.90L22.14 10.21A10.3 10.3 0 0 1 22.14 13.79L19.82 14.10A8.1 8.1 0 0 1 19.01 16.05L20.44 17.91A10.3 10.3 0 0 1 17.91 20.44L16.05 19.01A8.1 8.1 0 0 1 14.10 19.82L13.79 22.14A10.3 10.3 0 0 1 10.21 22.14L9.90 19.82A8.1 8.1 0 0 1 7.95 19.01L6.09 20.44A10.3 10.3 0 0 1 3.56 17.91L4.99 16.05A8.1 8.1 0 0 1 4.18 14.10L1.86 13.79A10.3 10.3 0 0 1 1.86 10.21L4.18 9.90A8.1 8.1 0 0 1 4.99 7.95L3.56 6.09A10.3 10.3 0 0 1 6.09 3.56L7.95 4.99A8.1 8.1 0 0 1 9.90 4.18ZM15.50 12A3.5 3.5 0 1 0 8.50 12A3.5 3.5 0 1 0 15.50 12Z';
  var ICON = {
    chevL: '<path class="s" d="M14.5 5 7.5 12l7 7"/>',
    chevR: '<path class="s" d="M9.5 5l7 7-7 7"/>',
    chevUD: '<path class="s" d="M8 9.5l4-4 4 4M8 14.5l4 4 4-4"/>',
    plus: '<path class="s" d="M12 5v14M5 12h14"/>',
    plusCircle: '<circle class="s" cx="12" cy="12" r="9"/><path class="s" d="M12 8v8M8 12h8"/>',
    minus: '<path class="s" d="M6 12h12"/>',
    xmark: '<path class="s" d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    check: '<path class="s" d="M5 12.5l4.5 4.5L19 7.5"/>',
    checkCircle: '<circle class="f" cx="12" cy="12" r="10"/><path d="M7.5 12.3l3 3 6-6.3" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    warn: '<circle class="f" cx="12" cy="12" r="10"/><path d="M12 7v6" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="16.6" r="1.3" fill="#fff"/>',
    warnLine: '<circle class="s" cx="12" cy="12" r="9"/><path class="s" d="M12 7.5v5.5"/><circle class="f" cx="12" cy="16.4" r="1.2"/>',
    info: '<circle class="s" cx="12" cy="12" r="9"/><path class="s" d="M12 11v5.5"/><circle class="f" cx="12" cy="7.8" r="1.2"/>',
    photo: '<rect class="s" x="3" y="5" width="18" height="14" rx="3"/><circle class="s" cx="9" cy="10" r="1.6"/><path class="s" d="M21 15.5l-4.5-4.5L7 19"/>',
    trash: '<path class="s" d="M4.5 6.5h15M9.5 6.5V4.5h5v2M6.5 6.5l1 13h9l1-13M10.25 10.5v5.5M13.75 10.5v5.5"/>',
    lock: '<rect class="s" x="5" y="10.5" width="14" height="10" rx="2.5"/><path class="s" d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
    sync: '<path class="s" d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.5H15"/>',
    cloud: '<path class="s" d="M7.5 18.5h9.5a4 4 0 0 0 .5-7.97A5.75 5.75 0 0 0 6.4 9.6 4.5 4.5 0 0 0 7.5 18.5z"/>',
    list: '<path class="s" d="M9 6.5h11M9 12h11M9 17.5h11"/><circle class="f" cx="4.6" cy="6.5" r="1.5"/><circle class="f" cx="4.6" cy="12" r="1.5"/><circle class="f" cx="4.6" cy="17.5" r="1.5"/>',
    listFill: '<path class="s" style="stroke-width:2.6" d="M9 6.5h11M9 12h11M9 17.5h11"/><circle class="f" cx="4.6" cy="6.5" r="1.9"/><circle class="f" cx="4.6" cy="12" r="1.9"/><circle class="f" cx="4.6" cy="17.5" r="1.9"/>',
    cal: '<rect class="s" x="3.5" y="5" width="17" height="15.5" rx="3"/><path class="s" d="M3.5 9.5h17M8 3v3.5M16 3v3.5"/>',
    calFill: '<path class="f" d="M6.5 5h11a3 3 0 0 1 3 3v1.5h-17V8a3 3 0 0 1 3-3zM3.5 11h17v6.5a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3z"/><path class="s" d="M8 3v3.5M16 3v3.5"/>',
    gear: '<path class="s" style="stroke-width:1.7" d="' + GEAR + '"/>',
    gearFill: '<path class="f" fill-rule="evenodd" d="' + GEAR + '"/>',
    share: '<path class="s" d="M12 3.5v11M8 7.5l4-4 4 4M6 11v7.5A1.5 1.5 0 0 0 7.5 20h9a1.5 1.5 0 0 0 1.5-1.5V11"/>',
    download: '<path class="s" d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
    upload: '<path class="s" d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 19.5h14"/>',
    eye: '<path class="s" d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle class="s" cx="12" cy="12" r="2.8"/>',
    copy: '<rect class="s" x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path class="s" d="M15.5 8.5V6.5A2.5 2.5 0 0 0 13 4H6.5A2.5 2.5 0 0 0 4 6.5V13a2.5 2.5 0 0 0 2.5 2.5h2"/>',
    plusApp: '<rect class="s" x="4" y="4" width="16" height="16" rx="4.5"/><path class="s" d="M12 8.5v7M8.5 12h7"/>',
    stethoscope: '<path class="s" d="M5 12.5l4.5 4.5L19 7.5"/>',
    power: '<path class="s" d="M12 3.5v8M7.2 6.3a7.5 7.5 0 1 0 9.6 0"/>',
    clock: '<circle class="s" cx="12" cy="12" r="9"/><path class="s" d="M12 7.5V12l3 2"/>',
    doc: '<path class="s" d="M7 3.5h7l4.5 4.5v11A1.5 1.5 0 0 1 17 20.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z"/><path class="s" d="M13.5 3.5V8.5h5M8.5 13h7M8.5 16.5h5"/>'
  };
  function icon(name) {
    var s = document.createElement('span');
    s.className = 'i';
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = '<svg viewBox="0 0 24 24" focusable="false">' + (ICON[name] || '') + '</svg>';
    return s;
  }

  /* ---------- small building blocks (Apple-style) ---------- */

  function tag(text, color, title) { return h('span', { class: 'tag' + (color ? ' tag-' + color : ''), title: title || null }, text); }

  function btn(label, kind, onclick, opts) {
    opts = opts || {};
    return h('button', {
      type: 'button', class: 'btn btn-' + kind + (opts.size ? ' btn-' + opts.size : '') + (opts.cls ? ' ' + opts.cls : ''),
      onclick: onclick || null, disabled: opts.disabled, 'aria-label': opts.aria || null, id: opts.id || null
    }, opts.icon ? icon(opts.icon) : null, label);
  }
  function gbtn(name, label, onclick, opts) {
    return h('button', { type: 'button', class: 'gbtn glass' + (opts && opts.cls ? ' ' + opts.cls : ''), 'aria-label': label, title: label, onclick: onclick, disabled: opts && opts.disabled }, icon(name));
  }
  // Two round buttons in one glass capsule (back / forward)
  function navPill(prevLabel, nextLabel, onPrev, onNext) {
    return h('div', { class: 'gpill glass', role: 'group' },
      h('button', { type: 'button', class: 'gbtn', 'aria-label': prevLabel, title: prevLabel, onclick: onPrev }, icon('chevL')),
      h('span', { class: 'gsep', 'aria-hidden': 'true' }),
      h('button', { type: 'button', class: 'gbtn', 'aria-label': nextLabel, title: nextLabel, onclick: onNext }, icon('chevR')));
  }
  function gcap(label, onclick, opts) {
    opts = opts || {};
    return h('button', { type: 'button', class: 'gcap glass' + (opts.prominent ? ' prominent' : ''), onclick: onclick, disabled: opts.disabled, id: opts.id || null }, opts.icon ? icon(opts.icon) : null, label);
  }

  // One inset grouped section: a title, a rounded group of rows, and footer notes.
  function section(title, children, opts) {
    opts = opts || {};
    var foot = [].concat(opts.footer || []).filter(function (f) { return f != null && f !== ''; }).map(function (f) {
      return f.nodeType ? f : h('p', { class: 'sec-f' }, f);
    });
    return h('section', { class: 'section' + (opts.cls ? ' ' + opts.cls : ''), id: opts.id || null, 'aria-label': opts.aria || null },
      title ? h('div', { class: 'sec-h' }, h('h2', null, title), opts.extra ? h('span', { class: 'sec-x' }, opts.extra) : null) : null,
      opts.bare ? children : h('div', { class: 'group' + (opts.groupCls ? ' ' + opts.groupCls : '') }, children),
      foot);
  }
  // A row. opts: { tag, lead, title, sub, trail, chev, onclick, cls, attrs, main }
  function cell(opts) {
    var tagName = opts.tag || (opts.onclick ? 'button' : 'div');
    var props = Object.assign({ class: 'cell' + (opts.lead ? ' has-lead' : '') + (opts.cls ? ' ' + opts.cls : '') }, opts.attrs || {});
    if (tagName === 'button') props.type = 'button';
    if (opts.onclick) props.onclick = opts.onclick;
    var main = opts.main || ((opts.title != null || opts.sub != null) ? h('span', { class: 'c-main' },
      opts.title != null ? h('span', { class: 'c-title' }, opts.title) : null,
      opts.sub != null && opts.sub !== '' ? h('span', { class: 'c-sub' }, opts.sub) : null) : null);
    return h(tagName, props,
      opts.lead ? h('span', { class: 'c-lead' }, opts.lead) : null,
      main,
      opts.trail != null ? h('span', { class: 'c-trail' }, opts.trail) : null,
      opts.chev ? h('span', { class: 'c-chev' }, icon('chevR')) : null);
  }
  function btnRow(label, onclick, opts) {
    opts = opts || {};
    return cell({ tag: 'button', cls: 'btnrow' + (opts.red ? ' red' : '') + (opts.cls ? ' ' + opts.cls : ''), lead: opts.icon ? icon(opts.icon) : null, title: label, onclick: onclick, attrs: { disabled: opts.disabled ? true : null, id: opts.id || null } });
  }
  // A text box on the right of a row. Updates obj[key] on every key press, so Save turns on straight away.
  function numBox(obj, key, opts) {
    opts = opts || {};
    var inp = h('input', {
      class: 'tf', type: 'text', inputmode: opts.integer ? 'numeric' : 'decimal', value: fmtNum(obj[key]),
      autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': opts.label || null, enterkeyhint: 'done', disabled: opts.disabled
    });
    inp.addEventListener('input', function () {
      var v = parseNum(inp.value);
      if (v != null) obj[key] = opts.integer ? Math.round(v) : v;
      if (opts.onInput) opts.onInput(v);
    });
    inp.addEventListener('change', function () { inp.value = fmtNum(obj[key]); if (opts.onChange) opts.onChange(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') inp.blur(); });
    return autosize(inp, opts.minCh);
  }
  function boxWrap(input, before, after, size) {
    return h('span', { class: 'tf-wrap' + (before ? ' has-before' : '') + (size ? ' ' + size : '') }, before ? h('span', { class: 'tf-unit' }, before) : null, input, after ? h('span', { class: 'tf-unit' }, after) : null);
  }
  // A row with a label on the left and a number box on the right.
  function numCell(obj, key, label, section, opts) {
    opts = opts || {};
    var inp = numBox(obj, key, { label: label, integer: opts.integer, onInput: function () { changed(section); if (opts.onInput) opts.onInput(); } });
    return cell({ tag: 'label', cls: 'field-cell', title: label, sub: opts.sub, trail: boxWrap(inp, opts.before, opts.after, opts.size) });
  }
  // Native date / time picker shown as a grey pill.
  function pill(type, value, onchange, opts) {
    opts = opts || {};
    var inp = h('input', { type: type, value: value || '', disabled: opts.disabled, 'aria-label': opts.label || null, min: opts.min || null, max: opts.max || null });
    ['input', 'change'].forEach(function (ev) { inp.addEventListener(ev, function () { onchange(inp.value, inp); }); });
    return h('span', { class: 'pill ' + type + (opts.cls ? ' ' + opts.cls : '') }, inp);
  }
  // Pop-up button: shows the chosen value with up/down chevrons and opens the native picker.
  function popup(sel, opts) {
    var pv = h('span', { class: 'pv' });
    function upd() { var o = sel.options[sel.selectedIndex]; pv.textContent = o ? o.textContent : ''; }
    sel.addEventListener('change', upd);
    var w = h('span', { class: 'popup' + (opts && opts.tint ? ' tint' : '') }, pv, icon('chevUD'), sel);
    upd();
    return w;
  }
  function select(value, options, onchange, opts) {
    var sel = h('select', { value: value, disabled: opts && opts.disabled, 'aria-label': opts && opts.label || null },
      options.map(function (o) { return h('option', { value: o.value }, o.label); }));
    sel.value = value;
    sel.addEventListener('change', function () { onchange(sel.value); });
    return sel;
  }
  function toggleEl(checked, onchange, opts) {
    opts = opts || {};
    var inp = h('input', { type: 'checkbox', role: 'switch', checked: checked, disabled: opts.disabled, 'aria-label': opts.label || null, id: opts.id || null });
    if (NATIVE_SWITCH) inp.setAttribute('switch', '');
    inp.addEventListener('change', function () { onchange(inp.checked, inp); });
    return h('span', { class: 'switch' }, inp, h('span', { class: 'track', 'aria-hidden': 'true' }));
  }
  function toggleCell(label, checked, onchange, opts) {
    opts = opts || {};
    return cell({ tag: 'label', cls: 'toggle-cell' + (opts.cls ? ' ' + opts.cls : ''), title: label, sub: opts.sub, trail: toggleEl(checked, onchange, { disabled: opts.disabled, id: opts.id }) });
  }
  function segmented(options, value, onSelect, opts) {
    opts = opts || {};
    var box = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': opts.label || null });
    options.forEach(function (o) {
      var on = o.value === value;
      box.appendChild(h('button', {
        type: 'button', class: 'seg-btn' + (on ? ' on' : ''), role: 'radio', 'aria-checked': on ? 'true' : 'false',
        disabled: opts.disabled, 'data-value': o.value, onclick: function () { if (!on) onSelect(o.value); }
      }, o.label));
    });
    return box;
  }
  function banner(color, iconName, title, text, buttons) {
    return h('div', { class: 'banner ' + (color || '') },
      h('span', { class: 'b-ic' }, icon(iconName)),
      h('div', { class: 'b-main' }, title ? h('span', { class: 'b-title' }, title) : null, text ? h('span', { class: 'b-text' }, text) : null,
        buttons && buttons.filter(Boolean).length ? h('div', { class: 'btnrow-wrap' }, buttons) : null));
  }

  /* ---------- messages (top of the screen), busy indicator, alerts ---------- */

  var layer = { toasts: null, hud: null };
  function toastsEl() {
    if (!layer.toasts || !layer.toasts.isConnected) {
      layer.toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });
      document.body.appendChild(layer.toasts);
    }
    return layer.toasts;
  }
  function notify(text, kind) {
    kind = kind || 'ok';
    var box = toastsEl();
    var t = h('div', { class: 'toast glass strong ' + kind, role: kind === 'bad' ? 'alert' : 'status', id: 'toast' },
      icon(kind === 'bad' ? 'warn' : 'checkCircle'), h('span', null, text));
    var old = box.querySelectorAll('.toast');
    for (var i = 0; i < old.length; i++) old[i].removeAttribute('id');
    if (old.length >= 2) old[0].remove();
    box.appendChild(t);
    requestAnimationFrame(function () { requestAnimationFrame(function () { t.classList.add('show'); }); });
    function hide() { t.classList.remove('show'); setTimeout(function () { t.remove(); }, 400); }
    t.addEventListener('click', hide);
    setTimeout(hide, kind === 'bad' ? 7000 : 3600);
  }
  function setBusy(text) { ui.busy = text; syncHud(); }
  function syncHud() {
    var box = toastsEl();
    if (ui.busy) {
      if (!layer.hud || !layer.hud.isConnected) {
        layer.hud = h('div', { class: 'hud glass strong', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { id: 'busy' }));
        box.insertBefore(layer.hud, box.firstChild);
        var hd = layer.hud;
        requestAnimationFrame(function () { requestAnimationFrame(function () { hd.classList.add('show'); }); });
      }
      layer.hud.querySelector('#busy').textContent = ui.busy;
    } else if (layer.hud) {
      var gone = layer.hud;
      layer.hud = null;
      gone.classList.remove('show');
      gone.querySelector('#busy').removeAttribute('id');
      setTimeout(function () { gone.remove(); }, 400);
    }
  }

  // Alert in the middle of the screen. buttons: [{ label, kind: 'cancel' | 'primary' | 'destructive' | 'green', onClick }]
  // onClick can return false to keep the alert open.
  var openAlerts = [];
  function alertBox(opts) {
    var titleId = 'al' + Date.now();
    var wrap = h('div', { class: 'alert-wrap' });
    var box = h('div', { class: 'alert glass strong', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('h2', { class: 'al-title', id: titleId }, opts.title),
      opts.message ? h('p', { class: 'al-msg' }, opts.message) : null,
      opts.body ? h('div', { class: 'al-body' }, opts.body) : null);
    var prevFocus = document.activeElement;
    var api = { close: close, el: box };
    function close() {
      var i = openAlerts.indexOf(api);
      if (i >= 0) openAlerts.splice(i, 1);
      wrap.classList.remove('show');
      setTimeout(function () { wrap.remove(); }, 220);
      if (prevFocus && prevFocus.focus && prevFocus.isConnected) { try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    }
    var btns = (opts.buttons || []).map(function (b) {
      var kind = b.kind === 'cancel' ? 'gray' : b.kind === 'destructive' ? 'red' : b.kind === 'green' ? 'green' : 'filled';
      return btn(b.label, kind, function () {
        if (b.onClick && b.onClick() === false) return;
        close();
      }, { cls: 'al-' + (b.kind || 'primary') });
    });
    var long = (opts.buttons || []).some(function (b) { return b.label.length > 14; });
    box.appendChild(h('div', { class: 'al-btns' + (long || btns.length > 2 ? ' stack' : '') }, btns));
    wrap.appendChild(box);
    wrap.addEventListener('click', function (e) {
      if (e.target !== wrap) return;
      var cancel = (opts.buttons || []).filter(function (b) { return b.kind === 'cancel'; })[0];
      if (cancel) { if (cancel.onClick) cancel.onClick(); close(); }
    });
    document.body.appendChild(wrap);
    openAlerts.push(api);
    requestAnimationFrame(function () { requestAnimationFrame(function () { wrap.classList.add('show'); }); });
    var first = box.querySelector('.al-primary, .al-destructive, .al-green') || box.querySelector('button');
    setTimeout(function () { if (first) { try { first.focus({ preventScroll: true }); } catch (e) { /* ignore */ } } }, 60);
    api.cancel = function () {
      var cancel = (opts.buttons || []).filter(function (b) { return b.kind === 'cancel'; })[0];
      if (cancel && cancel.onClick) cancel.onClick();
      close();
    };
    return api;
  }
  function confirmAlert(title, message, okLabel, kind, cancelLabel) {
    return new Promise(function (resolve) {
      alertBox({
        title: title, message: message,
        buttons: [{ label: cancelLabel || 'Cancel', kind: 'cancel', onClick: function () { resolve(false); } },
          { label: okLabel, kind: kind || 'primary', onClick: function () { resolve(true); } }]
      });
    });
  }

  /* ---------- pictures ---------- */

  function pickImages(cb) {
    var inp = h('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none' });
    inp.addEventListener('change', function () {
      var files = Array.prototype.slice.call(inp.files || []);
      inp.remove();
      if (files.length) cb(files);
    });
    document.body.appendChild(inp);
    inp.click();
  }

  function readBytes(file) {
    if (file.arrayBuffer) return file.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error || new Error('Could not read the picture.')); };
      fr.readAsArrayBuffer(file);
    });
  }

  // iPhone only lends a picked photo for a short time, so copy it straight away.
  // It is also turned into a smaller JPEG, which uploads faster and opens anywhere.
  function prepareImage(file) {
    return readBytes(file).then(function (buf) {
      var copy = new Blob([buf], { type: file.type || 'image/png' });
      return makeJpeg(copy).then(function (jpg) { return { read: copy, upload: jpg }; });
    });
  }

  function makeJpeg(copy) {
    return Promise.resolve().then(function () {
      return new Promise(function (resolve) {
        var url = URL.createObjectURL(copy);
        var img = new Image();
        img.onload = function () {
          try {
            var scale = Math.min(1, 1300 / img.naturalWidth);
            var cv = document.createElement('canvas');
            cv.width = Math.round(img.naturalWidth * scale);
            cv.height = Math.round(img.naturalHeight * scale);
            var ctx = cv.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, cv.width, cv.height);
            ctx.drawImage(img, 0, 0, cv.width, cv.height);
            URL.revokeObjectURL(url);
            cv.toBlob(function (b) { resolve(b && b.size ? b : copy); }, 'image/jpeg', 0.85);
          } catch (e) { URL.revokeObjectURL(url); resolve(copy); }
        };
        img.onerror = function () { URL.revokeObjectURL(url); resolve(copy); };
        img.src = url;
      });
    });
  }

  /* ---------- screenshot reading ---------- */

  var tessLoading = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    if (tessLoading) return tessLoading;
    tessLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'lib/tesseract.min.js';
      s.onload = function () { resolve(); };
      s.onerror = function () { tessLoading = null; reject(new Error('Could not load the text reader.')); };
      document.head.appendChild(s);
    });
    return tessLoading;
  }

  function readShot(file, refDate, onStatus) {
    onStatus('Loading text reader...');
    return loadTesseract().then(function () {
      return window.PunchOCR.read(file, refDate, function (status, p) {
        var label = /recogniz/i.test(status) ? 'Reading punches' : /load|init/i.test(status) ? 'Loading text reader' : status;
        onStatus(label + (p ? ' ' + Math.round(p * 100) + '%' : '') + '...');
      });
    });
  }

  // Draft for the day sheet / review, from a saved day plus optional new punch fields.
  function makeDraft(date, fields) {
    var e = state.days[date] || {};
    var sh = e.shift || {};
    var r = e.rules || {};
    var day = C.resolveDay(state, date);
    var f = fields || sh;
    var d = {
      inD: f.inD || '', inT: f.inT || '',
      boD: f.boD || '', boT: f.boT || '',
      biD: f.biD || '', biT: f.biT || '',
      outD: f.outD || '', outT: f.outT || '',
      meal: sh.meal == null ? null : !!sh.meal,
      early: sh.early || null,
      contractDay: r.contractDay == null ? 'default' : (r.contractDay ? 'yes' : 'no'),
      customHours: !!(r.start || r.end),
      start: r.start || day.contract.start,
      end: r.end || day.contract.end,
      night: r.night !== false,
      holiday: !!day.holiday,
      shots: (e.shots || []).slice(),
      badNote: e.bad || '',
      leaveType: e.leave ? e.leave.type : '',
      leaveHours: e.leave && e.leave.hours != null ? String(e.leave.hours) : ''
    };
    // Times the app could not read from a file are left empty so you can type them again.
    if (e.bad && !fields) {
      ['inT', 'boT', 'biT', 'outT'].forEach(function (k) { if (d[k] && window.PayCSV.normTime(d[k]) === null) d[k] = ''; });
      ['inD', 'boD', 'biD', 'outD'].forEach(function (k) { if (d[k] && window.PayCSV.normDate(d[k]) === null) d[k] = ''; });
    }
    // A changed tap in needs the early start question answered again.
    if (fields && ((f.inT || '') !== (sh.inT || '') || (f.inD || '') !== (sh.inD || ''))) d.early = null;
    return d;
  }

  function draftShift(date, d) {
    var tmp = clone(state);
    C.applyDraft(tmp, date, d);
    return { sc: C.computeShift(tmp, date), tmp: tmp };
  }

  // Pick one or more A to Z screenshots, read them, join the punch pairs into shifts, then review.
  function startImport() {
    pickImages(function (picked) {
      var pairs = [];
      var warnings = [];
      var i = 0;
      var files = [];
      setBusy('Getting the picture' + (picked.length > 1 ? 's' : '') + ' ready...');
      function next() {
        if (i >= files.length) return Promise.resolve();
        var idx = i++;
        var lead = files.length > 1 ? 'Screenshot ' + (idx + 1) + ' of ' + files.length + ': ' : '';
        return readShot(readCopies[idx], C.today(), function (s) { setBusy(lead + s); }).then(function (res) {
          res.warnings.forEach(function (w) { warnings.push((files.length > 1 ? 'Screenshot ' + (idx + 1) + ': ' : '') + w); });
          res.pairs.forEach(function (p) {
            pairs.push({ a: C.toMin(p.inP.date, p.inP.time), z: C.toMin(p.outP.date, p.outP.time), shot: idx });
          });
        }).then(next);
      }
      var readCopies = [];
      Promise.all(picked.map(prepareImage)).then(function (prepared) {
        files = prepared.map(function (x) { return x.upload; });
        readCopies = prepared.map(function (x) { return x.read; });
        setBusy('Reading screenshot 1 of ' + files.length + '...');
        return next();
      }).then(function () {
        setBusy('');
        if (!pairs.length) {
          notify('No tap in and tap out times were found. ' + warnings.join(' '), 'bad');
          return;
        }
        var plan = C.planImport(state, pairs);
        ui.review = {
          files: files,
          plan: plan,
          warnings: warnings.concat(plan.warnings),
          items: plan.days.map(function (x) {
            var d = makeDraft(x.date, x.fields);
            return { date: x.date, draft: d, shotIdx: x.shots, partial: !!x.partial };
          })
        };
        if (!ui.review.items.length) {
          ui.review = null;
          notify(plan.warnings.length ? plan.warnings.join(' ') : 'These punches are already saved.', plan.warnings.length ? 'bad' : 'ok');
          return;
        }
        ui.sheet = null;
        ui.ws = C.weekStart(ui.review.items[0].date);
        render();
      }).catch(function (e) {
        setBusy('');
        notify(e.message || 'Could not read that picture.', 'bad');
      });
    });
  }

  /* ---------- page shell: top bar, page, floating tab bar ---------- */

  var shell = null;
  var TABS = [{ id: 'week', label: 'Week', icon: 'list' }, { id: 'cal', label: 'Calendar', icon: 'cal' }, { id: 'set', label: 'Settings', icon: 'gear' }];

  function buildShell() {
    rootEl.textContent = '';
    shell = { bar: h('header', { class: 'topbar' }), view: h('main', { class: 'view', id: 'main' }), lastTab: null };
    rootEl.appendChild(shell.bar);
    rootEl.appendChild(shell.view);
    shell.edge = h('div', { class: 'edge-b', 'aria-hidden': 'true' });
    shell.lens = h('span', { class: 'tb-lens', 'aria-hidden': 'true' });
    shell.tabBtns = {};
    shell.tabs = h('nav', { class: 'tabbar glass nav', role: 'tablist', 'aria-label': 'Sections' }, shell.lens, TABS.map(function (t) {
      var b = h('button', { type: 'button', role: 'tab', class: 'tab', 'data-tab': t.id, onclick: function () { switchTab(t.id); } },
        h('span', { class: 'ti' }), h('span', { class: 'tl' }, t.label));
      shell.tabBtns[t.id] = b;
      return b;
    }));
    rootEl.appendChild(shell.edge);
    rootEl.appendChild(shell.tabs);
    addSwipe(shell.view);
  }

  function updateTabs() {
    TABS.forEach(function (t, i) {
      var b = shell.tabBtns[t.id], on = ui.tab === t.id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      var ti = b.querySelector('.ti');
      ti.textContent = '';
      ti.appendChild(icon(on ? t.icon + 'Fill' : t.icon));
      if (on) shell.lens.style.transform = 'translateX(' + (i * 100) + '%)';
    });
    updateNavDot();
  }

  function switchTab(id) {
    if (ui.tab === 'set' && id !== 'set' && anyDirty()) notify('You have unsaved changes in Settings. They stay there until you save or cancel them.', 'bad');
    if (id === ui.tab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    ui.tab = id;
    renderMain();
  }

  function onScroll() { document.documentElement.classList.toggle('scrolled', window.scrollY > 30); }

  // Swipe left or right on the Week and Calendar pages to move a week or a month.
  function addSwipe(el) {
    var x0 = 0, y0 = 0, t0 = 0, on = false;
    el.addEventListener('touchstart', function (e) {
      on = false;
      if (ui.tab === 'set' || e.touches.length !== 1 || sheetEl) return;
      var t = e.touches[0];
      if (t.clientX < 28 || t.clientX > window.innerWidth - 28) return;
      if (e.target.closest && e.target.closest('input, select, textarea, .seg')) return;
      x0 = t.clientX; y0 = t.clientY; t0 = Date.now(); on = true;
    }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (!on) return;
      on = false;
      var t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0;
      if (Date.now() - t0 > 600 || Math.abs(dx) < 70 || Math.abs(dy) > 45) return;
      if (ui.tab === 'week') ui.ws = C.addDays(ui.ws, dx < 0 ? 7 : -7);
      else if (ui.tab === 'cal') ui.cal = shiftYm(ui.cal, dx < 0 ? 1 : -1);
      renderMain();
    }, { passive: true });
  }
  function shiftYm(ym, n) {
    var p = ym.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1 + n, 1));
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
  }

  function topbar(o) {
    return h('header', { class: 'topbar' }, h('div', { class: 'tb-in' },
      h('div', { class: 'tb-lead' }, o.lead || null),
      h('div', { class: 'tb-title', 'aria-hidden': 'true' }, h('span', { class: 'tb-t' }, o.title || ''), o.sub ? h('span', { class: 'tb-s' }, o.sub) : null),
      h('div', { class: 'tb-trail' }, o.trail || null)));
  }
  function largeTitle(title, subs, cls) {
    return h('div', { class: 'largetitle' + (cls ? ' ' + cls : '') }, h('h1', null, title),
      [].concat(subs || []).filter(Boolean).map(function (s) { return h('div', { class: 'lt-sub' }, s); }));
  }
  function syncEl() {
    var el = h('span', { class: 'syncline', id: 'syncline', role: 'status' });
    fillSync(el);
    return el;
  }

  /* ---------- main render ---------- */

  function renderMain() {
    if (!shell) buildShell();
    var tabChanged = shell.lastTab !== ui.tab;
    var sy = window.scrollY;
    var v = ui.tab === 'week' ? viewWeek() : ui.tab === 'cal' ? viewCal() : viewSettings();
    shell.bar.replaceWith(v.bar);
    shell.bar = v.bar;
    shell.view.textContent = '';
    append(shell.view, v.body);
    updateTabs();
    shell.lastTab = ui.tab;
    if (!document.documentElement.classList.contains('sheet-open')) window.scrollTo(0, tabChanged ? 0 : sy);
    onScroll();
    syncHud();
  }

  function render() {
    renderMain();
    renderSheet();
  }

  /* ---------- week ---------- */

  function viewWeek() {
    var ws = ui.ws;
    var wk = C.computeWeek(state, ws);
    var we = wk.weekEnd;
    var paid = state.paid[ws];
    var thisWeek = C.weekStart(C.today());
    var range = rangeLabel(ws, we);
    var payDay = C.payDate(ws);
    function go(n) { ui.ws = C.addDays(ws, 7 * n); renderMain(); }

    var bar = topbar({
      lead: ws !== thisWeek ? gcap('Today', function () { ui.ws = thisWeek; renderMain(); }, { id: 'todaybtn' }) : null,
      title: range, sub: we.slice(0, 4),
      trail: navPill('Previous week', 'Next week', function () { go(-1); }, function () { go(1); })
    });

    var head = largeTitle(range + ' ' + we.slice(0, 4),
      [(ws === thisWeek ? 'This week' : 'Sunday to Saturday') + ' \u00b7 pay day ' + dayShort(payDay), ui.driveOn ? syncEl() : null], 'weekhead');
    head.querySelector('h1').classList.add('weektitle');

    // The payslip stub: gross pay, then tax, take home and super below the tear line.
    var stub = h('div', { class: 'stub', role: 'group', 'aria-label': 'Pay for this week' },
      h('div', { class: 'stub-top' },
        h('div', { class: 'stub-row' }, h('span', { class: 'stub-eyebrow' }, 'Gross pay'), h('span', { class: 'stub-date' }, 'Paid ' + dayShort(payDay))),
        h('div', { class: 'stub-amt num', id: 'grosspay' }, money(wk.total)),
        h('div', { class: 'stub-meta' }, hm(wk.paidMin) + ' hours worked \u00b7 ' + hm(wk.otMin) + ' overtime' + (wk.leaveMin ? ' \u00b7 ' + hm(wk.leaveMin) + ' leave' : ''))),
      paid ? h('div', { class: 'stub-stamp' }, icon('check'), 'Paid') : null,
      h('div', { class: 'stub-perf', 'aria-hidden': 'true' }),
      h('div', { class: 'stub-grid' },
        h('div', null, h('small', null, 'Tax'), h('b', { class: 'num' }, money(wk.tax))),
        h('div', null, h('small', null, 'Take home'), h('b', { class: 'num' }, money(wk.net))),
        h('div', null, h('small', null, 'Super'), h('b', { class: 'num' }, money(wk.superAmt)))));

    var actions = paid ? null : h('div', { class: 'actionbar' },
      btn('Add Punch Screenshots', 'filled', startImport, { size: 'lg', icon: 'photo', id: 'addshots' }),
      h('p', { class: 'footnote' }, 'Pick one or more A to Z screenshots. For an early start, add both days.'));

    var paidSec = null;
    if (paid) {
      var leftShots = weekShots(ws).length;
      paidSec = section(null, banner('green', 'lock', 'Paid correctly',
        (paid.on ? 'Marked ' + dShort(paid.on) + '. ' : '') + 'This week is locked. ' + (leftShots ? leftShots + ' screenshot(s) could not be deleted yet.' : 'Its screenshots have been deleted.'),
        [leftShots ? btn('Delete Screenshots Again', 'tinted', function () { deleteWeekShots(ws); }, { size: 'sm' }) : null,
          btn('Unlock Week', 'gray', function () {
            confirmAlert('Unlock this week?', 'You can edit ' + range + ' again. Mark it as paid again when it is right.', 'Unlock').then(function (ok) {
              if (!ok) return;
              delete state.paid[ws];
              save();
              renderMain();
              notify('Week unlocked. You can edit it again.');
            });
          }, { size: 'sm', icon: 'lock' })]), { id: 'paidsec' });
    }

    var dayRows = [];
    for (var i = 0; i < 7; i++) dayRows.push(dayRow(C.addDays(ws, i), wk.byDate[C.addDays(ws, i)], !!paid));
    var daysSec = section('Days', dayRows, { id: 'dayssec', extra: hm(wk.paidMin) + ' h' });

    // Payslip lines
    var lineRows = wk.lines.length === 0 ? [cell({ title: h('span', { class: 'muted' }, 'Add a shift to see the lines.') })] :
      wk.lines.map(function (l) {
        return cell({ cls: 'line', title: l.label, sub: l.units.toFixed(2) + ' \u00d7 ' + (l.rate == null ? 'mixed rates' : '$' + l.rate.toFixed(4)), trail: money(l.amount) });
      }).concat([
        cell({ cls: 'line total', title: 'Total gross', trail: money(wk.total) }),
        cell({ cls: 'line neg', title: 'Tax', trail: '-' + money(wk.tax) }),
        cell({ cls: 'line total', title: 'Net pay', trail: money(wk.net) }),
        cell({ cls: 'line sub', title: 'Super ' + wk.superPct + '% (paid on top)', trail: money(wk.superAmt) })
      ]);
    if (wk.lines.length && wk.taxScale !== 'none') lineRows.push(taxExplain(wk.total, wk.taxScale, C.taxRulesFor(state, wk.fy), 'How the tax of ' + money(wk.tax) + ' was worked out'));
    var linesSec = section('Payslip Lines', lineRows, {
      id: 'linessec',
      footer: wk.lines.length ? 'Super is ' + wk.superPct + '% of ' + money(wk.superBase) + ' (ordinary hours, premiums, public holidays, leave and leave loading, not overtime or meal allowance). Paid ' + dShort(payDay) + ', so tax uses the ' + C.fyLabel(wk.fy) + ' tax brackets, ' + (wk.taxScale === 'scale1' ? 'tax-free threshold not claimed.' : wk.taxScale === 'none' ? 'tax turned off.' : 'tax-free threshold claimed.') : null
    });

    // Payslip check
    var saved = state.checks[ws];
    var resultEl = h('div', { class: 'result', id: 'checkresult', role: 'status' });
    function showDiff(val) {
      resultEl.textContent = '';
      resultEl.className = 'result';
      var v = parseNum(val);
      if (v == null) {
        resultEl.appendChild(icon('info'));
        resultEl.appendChild(h('span', null, 'Type the gross amount from your payslip to compare.'));
        return;
      }
      var diff = C.round2(v - wk.total);
      if (Math.abs(diff) < 0.005) {
        resultEl.classList.add('ok');
        resultEl.appendChild(icon('checkCircle'));
        resultEl.appendChild(h('span', null, 'Matches your payslip.'));
      } else {
        resultEl.classList.add('bad');
        resultEl.appendChild(icon('warn'));
        resultEl.appendChild(h('span', null, 'Payslip is ' + money(Math.abs(diff)) + (diff > 0 ? ' higher' : ' lower') + ' than calculated.' +
          (Math.abs(diff) < 1 ? ' This is probably rounding.' : ' Compare the lines above with your payslip.')));
      }
    }
    var gross = h('input', { class: 'tf', type: 'text', inputmode: 'decimal', placeholder: '0.00', value: saved == null ? '' : String(saved), 'aria-label': 'Gross on payslip', autocomplete: 'off', enterkeyhint: 'done', id: 'payslipgross' });
    gross.addEventListener('input', function () { showDiff(gross.value); });
    gross.addEventListener('change', function () {
      var v = parseNum(gross.value);
      if (v == null) delete state.checks[ws]; else state.checks[ws] = v;
      save();
    });
    gross.addEventListener('keydown', function (e) { if (e.key === 'Enter') gross.blur(); });
    autosize(gross, 4);
    showDiff(saved == null ? '' : saved);
    var checkSec = section('Check Your Payslip', [
      cell({ tag: 'label', cls: 'field-cell', title: 'Gross on payslip', trail: boxWrap(gross, '$', null, 'wide') }),
      cell({ main: resultEl })
    ], { id: 'checksec' });
    var paidBar = paid ? null : h('div', { class: 'actionbar' },
      btn('Paid Correctly', 'green', function () {
        var n = weekShots(ws).length;
        confirmAlert('Mark this week as paid correctly?', 'This locks ' + range + (n ? ' and deletes its ' + n + ' punch screenshot' + (n > 1 ? 's' : '') + (ui.driveOn ? ' from Google Drive' : '') : '') + '. You can unlock it later.', 'Mark as Paid', 'green')
          .then(function (ok) { if (ok) markPaid(ws); });
      }, { size: 'lg', icon: 'check', id: 'paidbtn' }),
      h('p', { class: 'footnote' }, 'Locks this week and deletes its punch screenshots' + (ui.driveOn ? ' from Google Drive.' : '.')));

    var problems = ui.driveOn && sync.problems && sync.problems.length ? section('Rows to Fix in Your Files',
      sync.problems.slice(0, 8).map(function (x) { return cell({ lead: h('span', { class: 'err' }, icon('warnLine')), title: h('span', { class: 'err' }, x) }); }),
      { footer: 'Fix them in the file and save it, or open the day here and type the times again.' }) : null;

    return {
      bar: bar,
      body: [head, installTip(), strayBanner(), problems, stub, paidSec, actions,
        h('div', { class: 'wk-grid' }, h('div', null, daysSec), h('div', null, linesSec, checkSec, paidBar, leaveSection(ws)))]
    };
  }

  // A tip for iPhone Safari: add the web app to the Home Screen.
  function installTip() {
    if (IS_EXT || !IS_IOS || STANDALONE) return null;
    try { if (localStorage.getItem('paycheck_tip_install')) return null; } catch (e) { return null; }
    return section(null, banner('', 'plusApp', 'Add Pay Check to your Home Screen',
      'In Safari, tap the Share button, then Add to Home Screen. It opens full screen like an app and works offline.',
      [btn('Got It', 'tinted', function () { try { localStorage.setItem('paycheck_tip_install', '1'); } catch (e) { /* ignore */ } renderMain(); }, { size: 'sm' })]), { id: 'installtip' });
  }

  function strayBanner() {
    if (!ui.strayReturn) return null;
    return section(null, banner('orange', 'warnLine', 'Finish signing in from your Home Screen app',
      'Google came back to Pay Check in Safari, but you started signing in from the Pay Check app on your Home Screen. Copy this link, open Pay Check from your Home Screen, and paste it in Settings, Google Drive, "Sign-in did not come back?".',
      [btn('Copy Link', 'filled', function () { copyText(ui.strayReturn).then(function () { notify('Link copied.'); }); }, { size: 'sm', icon: 'copy' }),
        btn('Dismiss', 'gray', function () { ui.strayReturn = null; renderMain(); }, { size: 'sm' })]), { id: 'straysec' });
  }

  // Leave balance at the end of the week (Saturday), from the A to Z balance in Settings.
  function leaveSection(ws) {
    var end = C.addDays(ws, 6);
    var b = C.leaveBalance(state, end);
    if (!b) {
      return section('Leave Balance', [btnRow('Set Up Leave Balance', function () {
        ui.tab = 'set';
        renderMain();
        var el = document.getElementById('leavecard');
        if (el) el.scrollIntoView({ block: 'start' });
      }, { icon: 'plusCircle' })], { id: 'leavesec', footer: 'Type your annual and sick leave balance from A to Z in Settings to see it here.' });
    }
    if (end < b.from) return section('Leave Balance', [cell({ title: 'Starts ' + dShort(b.from) + ' ' + b.from.slice(0, 4), sub: 'This week is before your starting balance.' })], { id: 'leavesec' });
    var prev = C.leaveBalance(state, C.addDays(ws, -1));
    function row(label, now, before) {
      var earned = now.earned - before.earned, taken = now.taken - before.taken;
      var bits = [];
      if (earned > 0.0001) bits.push('+' + hrsMin(earned) + ' earned');
      if (taken > 0.0001) bits.push('-' + hrsMin(taken) + ' taken');
      return cell({ title: label, sub: bits.length ? bits.join(', ') + ' this week' : 'No change this week', trail: h('span', { class: 'value strong' + (now.bal < 0 ? ' err' : '') }, hrsMin(now.bal)) });
    }
    var startInWeek = b.from >= ws || !prev || prev.from !== b.from;
    var before = startInWeek ? { earnedA: 0, earnedS: 0, takenA: 0, takenS: 0 } : prev;
    return section('Leave Balance', [
      row('Annual leave', { bal: b.annual, earned: b.earnedA, taken: b.takenA }, { earned: before.earnedA, taken: before.takenA }),
      row('Sick leave', { bal: b.sick, earned: b.earnedS, taken: b.takenS }, { earned: before.earnedS, taken: before.takenS })
    ], { id: 'leavesec', footer: 'At the end of ' + dShort(end) + '. Each week earns your contract hours x ' + sFor(end).alAccrual + ' annual and x ' + sFor(end).slAccrual + ' sick leave, added on the Wednesday, like A to Z.' });
  }

  function weekDates(ws) {
    var list = [];
    for (var i = 0; i < 7; i++) list.push(C.addDays(ws, i));
    return list;
  }

  // Screenshots linked to this week's days.
  function weekShots(ws) {
    var seen = {};
    var list = [];
    weekDates(ws).forEach(function (d) {
      ((state.days[d] && state.days[d].shots) || []).forEach(function (r) {
        if (!seen[r.id]) { seen[r.id] = true; list.push(r); }
      });
    });
    return list;
  }

  // Is this screenshot still needed by a day in a week that is not paid yet?
  function shotNeededElsewhere(ref, ws) {
    var week = weekDates(ws);
    return Object.keys(state.days).some(function (d) {
      if (week.indexOf(d) >= 0 || state.paid[C.weekStart(d)]) return false;
      return ((state.days[d].shots) || []).some(function (r) { return r.id === ref.id; });
    });
  }

  function unlinkShot(ref, dates) {
    (dates || Object.keys(state.days)).forEach(function (d) {
      var e = state.days[d];
      if (!e || !e.shots) return;
      e.shots = e.shots.filter(function (r) { return r.id !== ref.id; });
      if (!e.shots.length) delete e.shots;
      if (!e.shift && !e.rules && !e.shots) delete state.days[d];
    });
  }

  function deleteWeekShots(ws) {
    var refs = weekShots(ws);
    if (!refs.length) return Promise.resolve(0);
    setBusy('Deleting screenshots...');
    var failed = 0, kept = 0;
    var week = weekDates(ws);
    return refs.reduce(function (p, ref) {
      return p.then(function () {
        if (shotNeededElsewhere(ref, ws)) {
          // Also covers a day in an unpaid week, so keep the file for now.
          unlinkShot(ref, week);
          kept++;
          return;
        }
        return window.Shots.remove(ref).then(function () { unlinkShot(ref); }).catch(function () { failed++; });
      });
    }, Promise.resolve()).then(function () {
      save();
      setBusy('');
      render();
      if (failed) notify(failed + ' screenshot(s) could not be deleted. Check Google Drive is connected and try again.', 'bad');
      else notify('Screenshots deleted.' + (kept ? ' ' + kept + ' also covers a day in an unpaid week, so it will be deleted when that week is paid.' : ''));
      return failed;
    });
  }

  function markPaid(ws) {
    state.paid[ws] = { on: C.today() };
    save();
    if (!weekShots(ws).length) { render(); notify('Marked as paid correctly. Week locked.'); return; }
    deleteWeekShots(ws);
  }

  function dayRow(date, sc, locked) {
    var day = sc.day;
    var sd = sFor(date);
    var rate = day.holiday ? sd.phPct : day.dow === 0 ? sd.sunPct : day.dow === 6 ? sd.satPct : null;
    var entry = state.days[date] || {};
    var tags = [];
    if (sc.leave) tags.push(tag(LEAVE_NAME[sc.leave.type], 'green'));
    if (day.holiday) tags.push(tag('Public holiday', 'red', day.holiday));
    if (sc.status !== 'none' && !day.contractDay) tags.push(tag('Extra day', 'orange'));
    if (day.hasOverride) tags.push(tag('Custom rules', 'tint'));
    if (sc.status !== 'none' && !day.holiday && rate && !(sc.leave && !sc.totalMin)) tags.push(tag(rate + '% day'));
    if (sc.status === 'ok' && sc.meal) tags.push(tag('Meal allowance'));
    if (entry.shots && entry.shots.length) tags.push(tag(entry.shots.length > 1 ? entry.shots.length + ' screenshots' : 'Screenshot'));
    if (sc.earlyAsk) tags.push(tag('Choose early start pay', 'orange'));

    var sh = entry.shift || {};
    var title, sub = null, pay = null, empty = false;
    if (sc.status === 'ok' && sc.leave && !sc.totalMin) {
      title = LEAVE_NAME[sc.leave.type] + ', ' + hm(sc.leave.minutes);
      sub = sc.leave.loadPct ? 'With ' + sc.leave.loadPct + '% leave loading' : 'Base rate';
      pay = money(sc.total);
    } else if (sc.status === 'ok') {
      title = t12(sh.inT) + ' \u2013 ' + t12(sh.outT);
      sub = hm(sc.totalMin) + ' paid' + (sc.otMin ? ' \u00b7 ' + hm(sc.otMin) + ' overtime' : '');
      pay = money(sc.total);
    } else if (sc.status === 'none') {
      empty = true;
      title = locked ? h('span', { class: 'muted' }, 'No shift') : h('span', { class: 'addline' }, icon('plusCircle'), 'Add Shift');
    } else {
      title = h('span', { class: 'err' }, sc.error);
    }
    var isToday = date === C.today();
    var tile = h('span', { class: 'dtile' + (isToday ? ' today' : '') + (day.holiday ? ' ph' : ''), 'aria-hidden': 'true' },
      h('span', { class: 'dt-w' }, dayName(date).slice(0, 3)), h('span', { class: 'dt-n' }, String(Number(date.slice(8)))));
    var main = h('span', { class: 'c-main' },
      h('span', { class: 'sr-only' }, dayName(date) + ' ' + dShort(date) + (isToday ? ', today' : '') + '. '),
      h('span', { class: 'c-title' }, title), sub ? h('span', { class: 'c-sub' }, sub) : null,
      tags.length ? h('span', { class: 'tags' }, tags) : null);
    return h('button', { type: 'button', class: 'cell day has-lead' + (empty ? ' empty' : ''), 'data-date': date, onclick: function () { openSheet(date); } },
      h('span', { class: 'c-lead' }, tile), main,
      pay ? h('span', { class: 'c-trail' }, h('span', { class: 'pay' }, pay)) : null,
      h('span', { class: 'c-chev' }, icon('chevR')));
  }

  /* ---------- calendar ---------- */

  function viewCal() {
    var ym = ui.cal;
    var p = ym.split('-').map(Number);
    var first = ym + '-01';
    var offset = C.dow(first);
    var count = new Date(Date.UTC(p[0], p[1], 0)).getUTCDate();
    var title = MONTHS_LONG[p[1] - 1] + ' ' + p[0];
    var curYm = C.today().slice(0, 7);
    function shiftMonth(n) { ui.cal = shiftYm(ym, n); renderMain(); }

    var bar = topbar({
      lead: ym !== curYm ? gcap('Today', function () { ui.cal = curYm; renderMain(); }) : null,
      title: title,
      trail: navPill('Previous month', 'Next month', function () { shiftMonth(-1); }, function () { shiftMonth(1); })
    });

    var headRow = h('div', { class: 'calhead', 'aria-hidden': 'true' }, ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(function (l) { return h('div', null, l); }));
    var grid = h('div', { class: 'calgrid' });
    for (var i = 0; i < offset; i++) grid.appendChild(h('div', { class: 'cal-day blank', 'aria-hidden': 'true' }));
    for (var d = 1; d <= count; d++) {
      (function (dd) {
        var date = ym + '-' + String(dd).padStart(2, '0');
        var sc = C.computeShift(state, date);
        var entry = state.days[date] || {};
        var cls = 'cal-day';
        if (date === C.today()) cls += ' today';
        if (sc.status !== 'none') cls += ' shift';
        if (sc.day.holiday) cls += ' ph';
        if (isLocked(date)) cls += ' locked';
        var marks = [];
        var words = [];
        if (sc.status === 'ok') { marks.push(h('span', { class: 'cd-m pay' }, '$' + Math.round(sc.total))); words.push(money(sc.total)); }
        else if (sc.status !== 'none') { marks.push(h('span', { class: 'cd-m bad' }, 'check')); words.push('needs checking'); }
        if (sc.leave) { marks.push(h('span', { class: 'cd-m lv' }, sc.leave.type === 'annual' ? 'Annual' : sc.leave.type === 'ph' ? 'PH off' : 'Sick')); words.push(LEAVE_NAME[sc.leave.type]); }
        else if (sc.day.holiday) { marks.push(h('span', { class: 'cd-m' }, 'PH')); words.push('public holiday'); }
        if (entry.rules && Object.keys(entry.rules).length && marks.length < 2) { marks.push(h('span', { class: 'cd-m' }, 'rules')); words.push('own rules'); }
        grid.appendChild(h('button', {
          type: 'button', class: cls, 'aria-label': dayName(date) + ' ' + dd + ' ' + MONTHS_LONG[p[1] - 1] + (words.length ? ', ' + words.join(', ') : ''),
          onclick: function () { openSheet(date); }
        }, h('span', { class: 'cd-n' }, dd), marks.slice(0, 2)));
      })(d);
    }
    return {
      bar: bar,
      body: [largeTitle(title, ym === curYm ? 'This month' : null),
        section(null, [headRow, grid], { groupCls: 'calcard', id: 'calsec',
          footer: 'Tap a date to add punches or change the rules for that day. Amounts are pay before tax. PH is a public holiday. Faded dates are in a paid week.' })]
    };
  }

  /* ---------- sheets (slide up from the bottom, like iOS) ---------- */

  var sheetEl = null;

  function renderSheet() {
    var spec = ui.review ? reviewView() : ui.sheet ? sheetView() : null;
    if (!spec) { unmountSheet(); return; }
    if (sheetEl && sheetEl.key !== spec.key) unmountSheet(true);
    if (!sheetEl) mountSheet(spec.key);
    var st = sheetEl.body.scrollTop;
    sheetEl.bar.textContent = '';
    append(sheetEl.bar, [
      h('div', { class: 'sh-lead' }, spec.lead),
      h('div', { class: 'sh-title' }, h('h2', { id: 'sheet-title', tabindex: '-1' }, spec.title), spec.sub ? h('small', null, spec.sub) : null),
      h('div', { class: 'sh-trail' }, spec.trail)]);
    sheetEl.inner.textContent = '';
    append(sheetEl.inner, spec.body);
    sheetEl.body.scrollTop = st;
  }

  function mountSheet(key) {
    var scrim = h('div', { class: 'scrim' });
    var bar = h('div', { class: 'sh-bar' });
    var head = h('div', { class: 'sh-head' }, h('div', { class: 'grabber', 'aria-hidden': 'true' }), bar);
    var inner = h('div', { class: 'inner' });
    var body = h('div', { class: 'sh-body' }, inner);
    var el = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-title' }, head, body);
    document.body.appendChild(scrim);
    document.body.appendChild(el);
    sheetEl = { key: key, scrim: scrim, el: el, head: head, bar: bar, body: body, inner: inner, prevFocus: document.activeElement };
    // The page behind steps back around the part you can see, not the top of the page.
    if (shell) shell.view.style.transformOrigin = '50% ' + Math.round(window.scrollY + 40) + 'px';
    document.documentElement.classList.add('sheet-open');
    void el.offsetWidth;
    requestAnimationFrame(function () { scrim.classList.add('show'); el.classList.add('show'); });
    setTimeout(function () { var t = document.getElementById('sheet-title'); if (t) { try { t.focus({ preventScroll: true }); } catch (e) { /* ignore */ } } }, 380);
    scrim.addEventListener('click', requestCloseSheet);
    setupDrag(head, el);
  }

  function unmountSheet(instant) {
    if (!sheetEl) return;
    var s = sheetEl;
    sheetEl = null;
    s.el.style.transform = '';
    s.el.classList.remove('show');
    s.scrim.classList.remove('show');
    document.documentElement.classList.remove('sheet-open');
    setTimeout(function () { s.el.remove(); s.scrim.remove(); }, instant ? 0 : 460);
    if (s.prevFocus && s.prevFocus.isConnected && s.prevFocus.focus) { try { s.prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  // Drag the top of a sheet down to close it.
  function setupDrag(head, el) {
    var y0 = null, dy = 0, t0 = 0;
    head.addEventListener('pointerdown', function (e) {
      if (window.innerWidth >= 700 || (e.target.closest && e.target.closest('button, input, select, a'))) return;
      y0 = e.clientY; dy = 0; t0 = Date.now();
      el.classList.add('dragging');
      try { head.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    head.addEventListener('pointermove', function (e) {
      if (y0 == null) return;
      dy = Math.max(0, e.clientY - y0);
      el.style.transform = 'translateY(' + dy + 'px)';
    });
    function end() {
      if (y0 == null) return;
      y0 = null;
      el.classList.remove('dragging');
      if (dy > 120 || (dy > 40 && Date.now() - t0 < 250)) requestCloseSheet();
      else snapBack();
    }
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
  }
  function snapBack() { if (sheetEl) sheetEl.el.style.transform = ''; }

  function sheetDirty() { return !!ui.sheet && JSON.stringify(ui.sheet.draft) !== ui.sheet.orig; }

  // Close the sheet, asking first if something would be lost.
  function requestCloseSheet() {
    if (!sheetEl) return;
    if (ui.review) {
      confirmAlert('Discard these punches?', 'The times read from your screenshots are not saved yet.', 'Discard', 'destructive', 'Keep Editing').then(function (ok) {
        if (ok) { ui.review = null; render(); } else snapBack();
      });
      return;
    }
    if (sheetDirty() && !isLocked(ui.sheet.date)) {
      confirmAlert('Discard your changes?', 'Your changes to ' + dayShort(ui.sheet.date) + ' are not saved.', 'Discard Changes', 'destructive', 'Keep Editing').then(function (ok) {
        if (ok) closeSheet(); else snapBack();
      });
      return;
    }
    closeSheet();
  }

  /* ---------- shared pieces for the day sheet and the review sheet ---------- */

  function punchRows(d, date, locked, onChange) {
    function row(label, kD, kT) {
      var datePill = pill('date', d[kD] || date, function (v) {
        var oldIn = d.inD + d.inT;
        d[kD] = v && v !== date ? v : '';
        datePill.classList.toggle('changed', !!d[kD]);
        if (kT === 'inT' && d.inD + d.inT !== oldIn) d.early = null;
        onChange();
      }, { disabled: locked, label: label + ' date', cls: 'date' });
      var timePill = pill('time', d[kT], function (v) {
        var oldIn = d.inD + d.inT;
        d[kT] = v;
        if (kT === 'inT' && d.inD + d.inT !== oldIn) d.early = null;
        onChange();
      }, { disabled: locked, label: label + ' time', cls: 'time' });
      datePill.classList.toggle('changed', !!d[kD]);
      return cell({ cls: 'punch wrap', title: label, trail: h('span', { class: 'pills' }, timePill, datePill) });
    }
    return [row('Tap in', 'inD', 'inT'), row('Break out', 'boD', 'boT'), row('Break in', 'biD', 'biT'), row('Tap out', 'outD', 'outT')];
  }

  // The "you tapped in a few minutes early" question.
  function fillEarly(box, d, sc, date, locked, onChange) {
    box.textContent = '';
    if (!sc || sc.status !== 'ok' || !sc.earlyMin) return;
    var start = t12(sc.day.start);
    var punch = t12(d.inT);
    box.appendChild(section(sc.earlyAsk ? 'Early Tap In: Please Choose' : 'Early Tap In', [
      cell({ cls: 'col', main: h('span', { class: 'c-main' },
        h('span', { class: 'c-sub', style: 'margin:0 0 10px;font-size:.882rem' }, 'You tapped in at ' + punch + ', ' + sc.earlyMin + ' min before the ' + start + ' contract start. Amazon usually pays from ' + start + ' when you are less than ' + sFor(date).earlyAskMin + ' min early.'),
        segmented([{ value: 'round', label: 'Pay from ' + start }, { value: 'keep', label: 'Keep ' + punch }], d.early, function (v) { d.early = v; onChange(); }, { disabled: locked, label: 'Early start pay' })) })
    ], { cls: 'early-sec', groupCls: sc.earlyAsk ? 'early ask' : 'early' }));
  }

  // Empties every punch box for this day (times, dates, meal, early start) so you can type them again.
  function clearPunches(d, date, after) {
    confirmAlert('Clear all punches?', 'This empties the times for ' + dayShort(date) + '. Nothing changes until you tap Save.', 'Clear', 'destructive').then(function (ok) {
      if (!ok) return;
      d.inD = d.inT = d.boD = d.boT = d.biD = d.biT = d.outD = d.outT = '';
      d.meal = null;
      d.early = null;
      after();
      notify('Punches cleared for ' + dayShort(date) + '. Type them in, then save.');
    });
  }

  // Deletes the screenshot for good (Drive or device) and from every day it was linked to.
  function deleteShotNow(ref, date) {
    var others = Object.keys(state.days).filter(function (d) {
      return d !== date && (state.days[d].shots || []).some(function (r) { return r.id === ref.id; });
    });
    setBusy('Deleting screenshot...');
    window.Shots.remove(ref).then(function () {
      unlinkShot(ref);
      if (ui.sheet && ui.sheet.draft) {
        ui.sheet.draft.shots = ui.sheet.draft.shots.filter(function (r) { return r.id !== ref.id; });
        var o = JSON.parse(ui.sheet.orig);
        o.shots = (o.shots || []).filter(function (r) { return r.id !== ref.id; });
        ui.sheet.orig = JSON.stringify(o);
      }
      save();
      setBusy('');
      render();
      notify('Screenshot deleted.' + (others.length ? ' It was also removed from ' + others.map(dayShort).join(', ') + '.' : ''));
    }).catch(function (e) {
      setBusy('');
      render();
      notify('Could not delete it: ' + e.message, 'bad');
    });
  }

  /* ---------- day sheet ---------- */

  function openSheet(date) {
    var d = makeDraft(date);
    ui.sheet = { date: date, draft: d, orig: JSON.stringify(d), rulesOpen: null };
    renderSheet();
  }

  function closeSheet() { ui.sheet = null; render(); }

  function saveSheet() {
    var sh = ui.sheet;
    C.applyDraft(state, sh.date, sh.draft);
    save();
    closeSheet();
  }

  function sheetView() {
    var sh = ui.sheet;
    var date = sh.date;
    var d = sh.draft;
    var base = C.resolveDay(state, date);
    var locked = isLocked(date);
    var sd = sFor(date);
    var wholeLeave = !!d.leaveType && !sd.leaveWithPunches;

    var saveB = locked ? null : gcap('Save', function () {
      if (saveB.disabled) return;
      saveB.disabled = true;
      saveSheet();
    }, { prominent: true, id: 'sheet-save' });
    var cancelB = gcap(locked ? 'Close' : 'Cancel', requestCloseSheet, { id: 'sheet-cancel' });

    var tagBox = h('div', { class: 'tags', style: 'margin:0 4px 12px' });
    var blockNote = h('p', { class: 'footnote', style: 'margin:-4px 6px 12px' });
    var hoursNote = h('p', { class: 'sec-f' });
    var earlyBox = h('div');
    var previewGroup = h('div', { class: 'group' });
    var mealHint = h('p', { class: 'sec-f' });
    var mealToggle = null;

    function refresh() {
      var r = draftShift(date, d);
      var sc = r.sc, tmp = r.tmp, day = sc.day;
      var ts = C.settingsFor(tmp, date);
      var rate = day.holiday ? ts.phPct : day.dow === 0 ? ts.sunPct : day.dow === 6 ? ts.satPct : null;

      tagBox.textContent = '';
      if (day.holiday) tagBox.appendChild(tag('Public holiday ' + ts.phPct + '%', 'red'));
      else tagBox.appendChild(tag(C.DAYS[day.dow] + ' rate' + (rate ? ' ' + rate + '%' : '')));
      tagBox.appendChild(day.contractDay ? tag('Contract day') : tag('Extra day (not in contract)', 'orange'));
      if (locked) tagBox.appendChild(tag('Paid week, locked', 'green'));
      hoursNote.textContent = day.contractDay
        ? 'Contract hours ' + t12(day.start) + ' to ' + t12(day.end) + '. Paid time outside these hours is overtime.'
        : 'Not a contract day, so all paid time is overtime.';

      fillEarly(earlyBox, d, sc, date, locked, refresh);
      if (saveB) {
        var bad = sc.status === 'error';
        saveB.disabled = !!(sc.earlyAsk || bad);
        blockNote.textContent = bad ? 'Save is off until the times are fixed: ' + sc.error : sc.earlyAsk ? 'Save is off until you choose how the early start is paid.' : '';
        blockNote.style.display = blockNote.textContent ? '' : 'none';
        blockNote.className = 'footnote' + (bad ? ' err' : '');
      } else blockNote.style.display = 'none';

      if (mealToggle) {
        var cb = mealToggle.querySelector('input');
        cb.checked = sc.status === 'ok' ? !!sc.meal : (d.meal == null ? false : d.meal);
      }
      mealHint.textContent = '';
      if (d.meal == null) {
        mealHint.textContent = sc.mealSuggested
          ? 'Turned on for you: extra day with more than 1 hour paid. Change it to match your payslip.'
          : 'Off for you: you only get it for an extra day with more than 1 hour paid.';
      } else {
        mealHint.appendChild(document.createTextNode('Set by you. '));
        if (!locked) mealHint.appendChild(h('button', { type: 'button', class: 'btn btn-plain btn-sm', style: 'min-height:0;padding:0', onclick: function () { d.meal = null; refresh(); } }, 'Go Back to Automatic'));
      }

      previewGroup.textContent = '';
      if (sc.status === 'none') { previewGroup.appendChild(cell({ title: h('span', { class: 'muted' }, d.leaveType ? 'Enter the leave hours to see the pay.' : 'Enter your punches to see the pay.') })); return; }
      if (sc.status !== 'ok') { previewGroup.appendChild(cell({ lead: h('span', { class: 'err' }, icon('warnLine')), title: h('span', { class: 'err' }, sc.error) })); return; }
      var rows = sc.totalMin ? [
        cell({ cls: 'line', title: 'Paid time', trail: hm(sc.totalMin) }),
        cell({ cls: 'line', title: 'Inside contract hours', trail: hm(sc.ordinaryMin) }),
        cell({ cls: 'line', title: 'Overtime', trail: hm(sc.otMin) })
      ] : [];
      if (sc.leave) {
        var L = sc.leave;
        rows.push(cell({ cls: 'line', title: (L.type === 'annual' ? 'Annual leave' : L.type === 'ph' ? 'Public holiday, not worked' : 'Personal (sick) leave') + ' (' + L.hours.toFixed(2) + ' h at ' + money(day.rate) + ')', trail: money(L.base) }));
        if (L.load) rows.push(cell({ cls: 'line', title: 'Annual leave loading ' + L.loadPct + '%', trail: money(L.load) }));
      }
      if (sc.earlyRounded) rows.push(cell({ cls: 'line sub', title: 'Paid from ' + t12(day.start) + ', not ' + t12(d.inT) + '.' }));
      C.lineDefs(C.settingsFor(tmp, date)).forEach(function (def) {
        var m = sc.buckets[def.key];
        if (!m) return;
        var amt = (m / 60) * C.round4(day.rate * def.mult);
        rows.push(cell({ cls: 'line sub', title: def.label + ' (' + (m / 60).toFixed(2) + ' h)', trail: money(amt) }));
      });
      if (sc.meal) rows.push(cell({ cls: 'line', title: 'Meal allowance', trail: money(sc.mealAmount) }));
      rows.push(cell({ cls: 'line total', title: 'Total for the day (before tax)', trail: money(sc.total) }));
      append(previewGroup, rows);
    }

    // This day: Worked / leave
    var ch = C.contractHours(state, date);
    var isPH = !!d.holiday;
    var typeOpts = [{ value: '', label: 'Worked' }];
    if (isPH || d.leaveType === 'ph') typeOpts.push({ value: 'ph', label: 'Public Holiday Off' });
    if (!isPH || d.leaveType === 'annual') typeOpts.push({ value: 'annual', label: 'Annual Leave' });
    if (!isPH || d.leaveType === 'sick') typeOpts.push({ value: 'sick', label: 'Sick Leave' });
    var typeRows = [cell({ cls: 'col', main: segmented(typeOpts, d.leaveType, function (v) { d.leaveType = v; if (!v) d.leaveHours = ''; renderSheet(); }, { disabled: locked, label: 'This day' }) })];
    var info = null;
    if (d.leaveType) {
      var hoursIn = autosize(h('input', { class: 'tf', type: 'text', inputmode: 'decimal', value: d.leaveHours, placeholder: String(ch), disabled: locked, 'aria-label': d.leaveType === 'ph' ? 'Hours paid' : 'Leave hours' }), 3);
      hoursIn.addEventListener('input', function () { d.leaveHours = hoursIn.value.trim(); refresh(); });
      typeRows.push(cell({ tag: 'label', cls: 'field-cell', title: d.leaveType === 'ph' ? 'Hours paid' : 'Leave hours', sub: 'Leave empty to use your contract hours (' + ch + ' h).', trail: boxWrap(hoursIn, null, 'h', 'narrow') }));
      if (d.leaveType === 'ph') info = isPH ? 'Paid your contract hours at your base rate. No leave is used.' : 'This date is not a public holiday, so "Public holiday off" is not paid. Choose Worked, or mark the date as a public holiday under Rules for This Date.';
      else if (d.leaveType === 'annual') info = 'Paid at your base rate plus ' + C.leaveLoadingPct(state, date) + '% annual leave loading for ' + dayName(date) + '. Taken from your annual leave balance.';
      else info = 'Paid at your base rate only, with no penalties. Taken from your sick leave balance.';
    }
    var typeSec = section('This Day', typeRows, {
      id: 'daytype',
      footer: [isPH ? 'Public holiday: the whole day is paid at ' + sd.phPct + '%, with no overtime.' : null, info,
        wholeLeave ? (d.leaveType === 'ph' ? 'Day off: punches for this day are not counted.' : 'Whole day leave: punches for this day are not counted. You can allow punches on leave days in Settings, Leave Rules.') : null]
    });

    var punchesSec = section('Punches', punchRows(d, date, locked, refresh).concat(locked ? [] : [btnRow('Clear All Punches', function () { clearPunches(d, date, renderSheet); }, { red: true, icon: 'trash' })]), {
      id: 'punchsec',
      footer: 'Dates start as ' + dShort(date) + '. If you tapped in before midnight, change the tap in date to the day before. Pay still uses ' + dayName(date) + ' rates. Break times are optional; the break is unpaid.'
    });

    var previewSec = h('section', { class: 'section preview', id: 'preview' }, h('div', { class: 'sec-h' }, h('h2', null, 'This Shift')), previewGroup);

    mealToggle = toggleEl(false, function (v) { d.meal = v; refresh(); }, { disabled: locked, id: 'mealbox' });
    var mealSec = h('section', { class: 'section', id: 'mealsec' },
      h('div', { class: 'group' }, cell({ tag: 'label', title: 'Meal allowance on my payslip', sub: money(sd.mealAmount), trail: mealToggle })), mealHint);

    var shotRows = [];
    d.shots.forEach(function (ref) {
      var imgBox = h('div', { class: 'imgbox' });
      var showB = btn('Show', 'tinted', function () {
        if (imgBox.firstChild) { imgBox.textContent = ''; showB.lastChild.textContent = 'Show'; return; }
        imgBox.textContent = 'Loading...';
        showB.lastChild.textContent = 'Hide';
        window.Shots.view(ref).then(function (url) {
          imgBox.textContent = '';
          imgBox.appendChild(h('img', { class: 'shot-img', src: url, alt: 'Punch screenshot' }));
        }).catch(function (e) {
          imgBox.textContent = ref.where === 'device' ? 'This screenshot is saved on your other device.' : e.message;
        });
      }, { size: 'sm', icon: 'eye' });
      var del = locked ? null : h('button', { type: 'button', class: 'iconbtn red', 'aria-label': 'Delete ' + ref.name, title: 'Delete', onclick: function () {
        confirmAlert('Delete this screenshot?', ref.name + ' is deleted for good' + (ref.where === 'drive' ? ' from Google Drive' : '') + ', from every day it belongs to.', 'Delete', 'destructive')
          .then(function (ok) { if (ok) deleteShotNow(ref, date); });
      } }, icon('trash'));
      shotRows.push(cell({ lead: icon('photo'), title: ref.name, sub: ref.where === 'drive' ? 'Google Drive' : 'Saved on a device', trail: [showB, del] }));
      shotRows.push(imgBox);
    });
    if (!d.shots.length) shotRows.push(cell({ title: h('span', { class: 'muted' }, 'No screenshot for this day.') }));
    if (!locked) shotRows.push(btnRow('Add Screenshots', function () {
      ui.sheet = null;
      render();
      startImport();
    }, { icon: 'plusCircle' }));
    var shotSec = section('Punch Screenshots', shotRows, { id: 'shotsec', footer: locked ? null : 'For an early start, add both days\' screenshots. Changes you have not saved here are dropped.' });

    // Rules for this date
    var startPill = pill('time', d.start, function (v) { d.start = v; refresh(); }, { disabled: locked || !d.customHours, label: 'Contract start' });
    var endPill = pill('time', d.end, function (v) { d.end = v; refresh(); }, { disabled: locked || !d.customHours, label: 'Contract end' });
    var cdSel = select(d.contractDay, [
      { value: 'default', label: 'Normal for ' + dayName(date) + ' (' + (base.defaultContractDay ? 'contract day' : 'extra day') + ')' },
      { value: 'yes', label: 'Contract day' },
      { value: 'no', label: 'Extra day (not in my contract)' }
    ], function (v) { d.contractDay = v; refresh(); }, { disabled: locked, label: 'Contract day or extra day' });
    var rulesOpen = sh.rulesOpen != null ? sh.rulesOpen : !!(d.customHours || d.contractDay !== 'default' || !d.night);
    var details = h('details', { class: 'group disc rules', open: rulesOpen },
      h('summary', { class: 'cell tap' }, h('span', { class: 'c-main' }, h('span', { class: 'c-title' }, 'Rules for This Date')), h('span', { class: 'c-chev' }, icon('chevR'))),
      h('div', { class: 'disc-body' },
        cell({ title: 'Day type', trail: popup(cdSel) }),
        toggleCell('Use different contract hours for this date', d.customHours, function (v) {
          d.customHours = v;
          startPill.querySelector('input').disabled = endPill.querySelector('input').disabled = locked || !v;
          refresh();
        }, { disabled: locked, sub: 'For example a sale event' }),
        cell({ title: 'Contract start', trail: startPill }),
        cell({ title: 'Contract end', trail: endPill }),
        toggleCell('Night shift loading applies', d.night, function (v) { d.night = v; refresh(); }, { disabled: locked, sub: 'Monday to Friday only' }),
        toggleCell('This date is a public holiday', d.holiday, function (v) { d.holiday = v; renderSheet(); }, { disabled: locked }),
        locked ? null : btnRow('Reset Rules', function () {
          var dd = C.resolveDay(state, date);
          d.contractDay = 'default'; d.customHours = false; d.night = true;
          d.start = dd.contract.start; d.end = dd.contract.end;
          renderSheet();
        }, { icon: 'sync' })));
    details.addEventListener('toggle', function () { sh.rulesOpen = details.open; });
    var rulesSec = h('section', { class: 'section', id: 'rulessec' }, details, hoursNote);

    var lockNote = locked ? section(null, banner('green', 'lock', 'Paid week, locked', 'Unlock it on the Week page to make changes.')) : null;
    var badNote = d.badNote ? section(null, banner('red', 'warnLine', 'Problem in your file', d.badNote + ' Type the missing times below and tap Save. That also fixes the row in Punches.csv.')) : null;

    refresh();
    return {
      key: 'day:' + date,
      title: dayName(date) + ' ' + dShort(date),
      sub: date.slice(0, 4),
      lead: cancelB,
      trail: saveB,
      body: [tagBox, blockNote, lockNote, badNote, typeSec, wholeLeave ? null : earlyBox, wholeLeave ? null : punchesSec, previewSec,
        wholeLeave ? null : mealSec, wholeLeave ? null : shotSec, rulesSec]
    };
  }

  /* ---------- review sheet after reading screenshots ---------- */

  function reviewView() {
    var rv = ui.review;
    var saveB = gcap('Save All', function () {
      if (saveB.disabled) return;
      saveB.disabled = true;
      saveReview();
    }, { prominent: true, id: 'review-save' });
    var cancelB = gcap('Cancel', requestCloseSheet, { id: 'review-cancel' });
    var note = h('p', { class: 'footnote', style: 'margin:-4px 6px 14px' });
    var checks = [];
    var cards = [];

    function updateSave() {
      var res = checks.map(function (f) { return f(); });
      var errs = res.filter(function (x) { return x === 'error'; }).length;
      var open = res.filter(function (x) { return x === 'early'; }).length;
      saveB.disabled = errs > 0 || open > 0;
      note.className = 'footnote' + (errs ? ' err' : '');
      note.textContent = errs ? 'Fix the times in red before saving.' : open ? 'Answer ' + open + ' early start question' + (open > 1 ? 's' : '') + ' before saving.' :
        'Read from ' + rv.files.length + ' screenshot' + (rv.files.length > 1 ? 's' : '') + '. Each shift is paid on the day it ends. You can change any time before you save.';
    }

    rv.items.forEach(function (it) {
      var d = it.draft;
      var earlyBox = h('div');
      var sum = h('p', { class: 'sec-f' });
      var lastSc = null;
      function refresh() {
        var sc = draftShift(it.date, d).sc;
        lastSc = sc;
        fillEarly(earlyBox, d, sc, it.date, false, function () { refresh(); updateSave(); });
        sum.className = 'sec-f';
        if (sc.status === 'ok') sum.textContent = hm(sc.totalMin) + ' paid, ' + hm(sc.otMin) + ' overtime, ' + money(sc.total) + ' before tax.';
        else if (sc.status !== 'none') { sum.textContent = sc.error; sum.className = 'sec-f err'; }
        else sum.textContent = '';
        updateSave();
      }
      checks.push(function () { return lastSc && lastSc.earlyAsk ? 'early' : lastSc && lastSc.status === 'error' ? 'error' : null; });
      var existed = state.days[it.date] && state.days[it.date].shift;
      var rows = punchRows(d, it.date, false, refresh).concat([btnRow('Clear All Punches', function () {
        clearPunches(d, it.date, function () { renderSheet(); });
      }, { red: true, icon: 'trash' })]);
      cards.push(h('section', { class: 'section rvday', 'data-date': it.date },
        h('div', { class: 'sec-h' }, h('h2', null, dayName(it.date) + ' ' + dShort(it.date)), existed ? tag('Updated', 'tint') : tag('New', 'green')),
        it.partial ? h('p', { class: 'sec-f err', style: 'margin:0 16px 8px' }, 'This looks like only the first half of the shift. Add the ' + dayName(it.date) + ' screenshot as well.') : null,
        h('div', { class: 'group' }, rows), sum));
      cards.push(earlyBox);
      refresh();
    });

    var warn = rv.warnings.length ? section(null, rv.warnings.map(function (w) { return cell({ lead: h('span', { class: 'err' }, icon('warnLine')), title: h('span', { class: 'err', style: 'font-size:.882rem' }, w) }); }), { id: 'rvwarn' }) : null;
    var cleared = rv.plan.cleared.length
      ? h('p', { class: 'footnote', style: 'margin:0 6px 14px' }, 'Punches moved off ' + rv.plan.cleared.map(dayShort).join(', ') + ' because they belong to the shift on the next day.')
      : null;
    updateSave();
    return {
      key: 'review',
      title: 'Check Punches',
      sub: rv.items.length + ' day' + (rv.items.length > 1 ? 's' : ''),
      lead: cancelB,
      trail: saveB,
      body: [note, warn, cleared, cards]
    };
  }

  function saveReview() {
    var rv = ui.review;
    var used = {};
    rv.items.forEach(function (it) { it.shotIdx.forEach(function (i) { used[i] = true; }); });
    var refs = {};
    var driveFailed = '';
    setBusy('Saving screenshots...');
    var idxs = Object.keys(used).map(Number);
    var chain = idxs.reduce(function (p, i) {
      return p.then(function () {
        var file = rv.files[i];
        var dates = rv.items.filter(function (it) { return it.shotIdx.indexOf(i) >= 0; }).map(function (it) { return it.date; }).sort();
        return window.Shots.save(dates[0], file).catch(function (e) {
          driveFailed = e.message || 'unknown error';
          return window.Shots.save(dates[0], file, true);
        }).then(function (ref) { refs[i] = ref; });
      });
    }, Promise.resolve());

    chain.then(function () {
      rv.items.forEach(function (it) {
        var d = it.draft;
        it.shotIdx.forEach(function (i) {
          if (refs[i] && !d.shots.some(function (r) { return r.id === refs[i].id; })) d.shots.push(refs[i]);
        });
        C.applyDraft(state, it.date, d);
      });
      rv.plan.cleared.forEach(function (date) {
        var e = state.days[date];
        if (!e) return;
        delete e.shift;
        if (!e.rules && !e.shots) delete state.days[date];
      });
      save();
      var n = rv.items.length;
      ui.review = null;
      setBusy('');
      render();
      notify('Saved ' + n + ' day' + (n > 1 ? 's' : '') + '.' + (driveFailed ? ' Screenshots were kept on this device because Google Drive said: ' + driveFailed : ''), driveFailed ? 'bad' : 'ok');
    }).catch(function (e) {
      setBusy('');
      render();
      notify('Could not save: ' + e.message, 'bad');
    });
  }

  // A short, step-by-step working of the weekly tax, in plain words.
  function taxSteps(gross, scale, rules) {
    var d = C.taxDetail(gross, scale, rules);
    function m0(x) { return '$' + Math.round(x).toLocaleString('en-AU'); }
    var lines = [money(gross) + ' a week x 52 = ' + m0(d.yearly) + ' a year.'];
    if (scale === 'scale1') lines.push('No tax-free threshold: taxed as if this pay comes on top of the first ' + m0(rules.brackets[1] ? rules.brackets[1].from - 1 : 0) + '.');
    d.parts.forEach(function (p) {
      var range = p.to === Infinity ? m0(p.from) + ' and over' : m0(p.from) + ' to ' + m0(p.to);
      lines.push(p.pct + '% on ' + m0(p.amount) + ' (' + range + ') = ' + m0(p.tax));
    });
    if (scale === 'scale1') lines.push('Less the tax on that first part = ' + m0(d.incomeTax) + ' income tax.');
    if (d.offset > 0) lines.push('Less low income tax offset ' + m0(d.offset) + '.');
    lines.push('Plus Medicare levy ' + m0(d.medicare) + (d.medicare > 0 && d.medicare < d.yearly * rules.medicarePct / 100 - 0.5 ? ' (reduced for low income)' : ' (' + rules.medicarePct + '%)') + '.');
    lines.push('Total ' + m0(d.total) + ' a year / 52 = $' + (d.total / 52).toFixed(2) + (rules.roundUp === false ? ', rounded' : ', rounded up') + ' = ' + money(d.weekly) + ' a week.');
    return h('ol', { class: 'taxsteps' }, lines.map(function (l) { return h('li', null, l); }));
  }
  function taxExplain(gross, scale, rules, title, open) {
    return h('details', { class: 'disc taxex', open: open ? true : null },
      h('summary', { class: 'cell tap' }, h('span', { class: 'c-main' }, h('span', { class: 'c-title', style: 'color:var(--tint)' }, title || 'How tax is worked out')), h('span', { class: 'c-chev' }, icon('chevR'))),
      h('div', { class: 'disc-body' }, taxSteps(gross, scale, rules)));
  }

  /* ---------- settings: each section keeps a draft until you save it ----------
     Contract, Penalty rates and Leave rules belong to a contract. Saving a change asks whether it
     starts a new contract from a date (earlier days keep the old values) or fixes a mistake in
     the contract you are looking at. Leave balance, Tax and Public holidays save directly. */

  var RATE_KEYS = ['nightPct', 'satPct', 'sunPct', 'phPct', 'ot1Pct', 'ot1Hours', 'ot2Pct', 'mealAmount', 'earlyAskMin', 'superPct'];
  var LEAVE_RULE_KEYS = ['alAccrual', 'slAccrual', 'alLoadWeekday', 'alLoadSat', 'alLoadSun', 'alLoadMin', 'contractBreakMin', 'leaveWithPunches'];
  function sortedContracts() { return state.contracts.slice().sort(function (a, b) { return a.from < b.from ? -1 : 1; }); }
  function selContract() {
    var list = sortedContracts();
    var c = list.filter(function (x) { return x.from === ui.cSel; })[0];
    if (!c) { c = C.contractFor(state.contracts, C.today()); ui.cSel = c.from; }
    return c;
  }
  function pickRules(keys) { var c = selContract(), o = {}; keys.forEach(function (k) { o[k] = c.rules[k]; }); return o; }
  // Applies a change to the selected contract, or to a new contract from a date.
  function applyToContract(fn, mode, date) {
    if (mode === 'fix') { fn(selContract()); return selContract().from; }
    var existing = state.contracts.filter(function (x) { return x.from === date; })[0];
    if (existing) { fn(existing); return date; }
    var n = clone(C.contractFor(state.contracts, date));
    delete n.leave;
    n.from = date;
    fn(n);
    state.contracts.push(n);
    sortContracts(state);
    return date;
  }
  var SECTIONS = {
    contract: { title: 'Contract', scope: 'contract',
      make: function () { var c = selContract(); return { rate: c.rate, start: c.start, end: c.end, days: c.days.slice() }; },
      apply: function (d, mode, date) { return applyToContract(function (c) { c.rate = d.rate; c.start = d.start; c.end = d.end; c.days = d.days.slice().sort(); }, mode, date); } },
    rates: { title: 'Penalty Rates and Super', scope: 'contract', make: function () { return pickRules(RATE_KEYS); },
      apply: function (d, mode, date) { return applyToContract(function (c) { Object.assign(c.rules, d); }, mode, date); } },
    leaverules: { title: 'Leave Rules', scope: 'contract', make: function () { return pickRules(LEAVE_RULE_KEYS); },
      apply: function (d, mode, date) { return applyToContract(function (c) { Object.assign(c.rules, d); }, mode, date); } },
    leavebal: { title: 'Leave Balance', scope: 'direct',
      note: function () { return 'This updates leave-balance-' + window.PayCSV.dmy(selContract().from) + '.csv in this contract\'s folder.'; },
      make: function () { var l = selContract().leave || {}; return { asOf: l.asOf || '', al: l.al || 0, sl: l.sl || 0 }; },
      apply: function (d) { var c = selContract(); if (d.asOf) c.leave = { asOf: d.asOf, al: d.al, sl: d.sl }; else delete c.leave; } },
    tax: { title: 'Tax', scope: 'direct',
      note: function () { return 'This updates Tax settings.csv for ' + C.fyLabel(ui.fySel) + '.'; },
      make: function () { return { scale: C.taxScaleFor(state, ui.fySel), rules: clone(C.taxRulesFor(state, ui.fySel)) }; },
      apply: function (d) {
        if (d.scale === (state.settings.taxScale || 'scale2')) delete state.tax[ui.fySel]; else state.tax[ui.fySel] = d.scale;
        d.rules.brackets.sort(function (a, b) { return a.from - b.from; });
        state.taxRules = state.taxRules || {};
        if (JSON.stringify(d.rules) === JSON.stringify(C.taxDefaults(ui.fySel))) delete state.taxRules[ui.fySel]; else state.taxRules[ui.fySel] = clone(d.rules);
      } },
    holidays: { title: 'Public Holidays', scope: 'direct',
      note: function () { return 'This updates Holidays.csv in each year folder.'; },
      make: function () { return { holidays: clone(state.holidays) }; },
      apply: function (d) { state.holidays = d.holidays.sort(function (a, b) { return a.date < b.date ? -1 : 1; }); } }
  };
  ui.sd = {};
  ui.fySel = C.fyOf(C.today());
  function draftOf(name) { if (!ui.sd[name]) ui.sd[name] = SECTIONS[name].make(); return ui.sd[name]; }
  function isDirty(name) { return !!ui.sd[name] && JSON.stringify(ui.sd[name]) !== JSON.stringify(SECTIONS[name].make()); }
  function anyDirty() { return Object.keys(SECTIONS).some(isDirty); }
  function updateNavDot() {
    if (shell && shell.tabBtns) shell.tabBtns.set.classList.toggle('dirty', anyDirty());
  }
  function contractLabel(c) {
    var r = C.contractIndex(state.contracts, c.from);
    return 'Contract ' + (r.index + 1) + ', from ' + dShort(c.from) + ' ' + c.from.slice(0, 4) + (r.end ? ' to ' + dShort(r.end) + ' ' + r.end.slice(0, 4) : ' (current)');
  }
  function contractShort(c) { return 'Contract ' + (C.contractIndex(state.contracts, c.from).index + 1); }

  // The Save / Cancel row at the bottom of each section. The buttons turn on as soon as you type,
  // and are only updated (never rebuilt) while you edit, so the first tap always works.
  function sectionFooter(name) {
    var sec = SECTIONS[name];
    var msg = h('span', { class: 'c-main secmsg', 'aria-live': 'polite' });
    var cancelB = btn('Cancel', 'gray', function () {
      delete ui.sd[name];
      renderMain();
      notify('Changes to ' + sec.title + ' cancelled.');
    }, { size: 'sm' });
    var saveB = btn('Save', 'filled', function () { if (isDirty(name)) askSave(name); }, { size: 'sm' });
    var row = h('div', { class: 'cell secfoot', id: 'ft-' + name }, msg, h('span', { class: 'c-trail' }, cancelB, saveB));
    function upd() {
      var dirty = isDirty(name);
      row.classList.toggle('dirty', dirty);
      msg.textContent = dirty ? 'Unsaved changes' : 'No changes';
      cancelB.disabled = saveB.disabled = !dirty;
    }
    row._upd = upd;
    upd();
    return row;
  }
  function changed(name) {
    var box = document.getElementById('ft-' + name);
    if (box && box._upd) box._upd();
    updateNavDot();
  }

  // Save asks first. For a contract section it also asks: a new contract from a date, or fix a mistake.
  function askSave(name) {
    var sec = SECTIONS[name];
    var mode = 'new', dateVal = '';
    var body = null;
    if (sec.scope === 'contract') {
      var c = selContract();
      dateVal = C.today() > c.from ? C.today() : C.addDays(c.from, 1);
      var optNew, optFix;
      var pick = function (m) {
        mode = m;
        [[optNew, 'new'], [optFix, 'fix']].forEach(function (x) { x[0].classList.toggle('on', m === x[1]); x[0].setAttribute('aria-checked', m === x[1] ? 'true' : 'false'); });
      };
      optNew = h('div', { class: 'choice on', role: 'radio', 'aria-checked': 'true', tabindex: '0' },
        h('span', { class: 'ck' }, icon('check')),
        h('span', null, h('span', { class: 'ct' }, 'I signed a new contract'),
          h('span', { class: 'cs' }, 'It starts on this date. Earlier days keep the old values, so weeks already paid do not change.'),
          pill('date', dateVal, function (v) { dateVal = v; pick('new'); }, { label: 'New contract starts on', cls: 'date' })));
      optNew.addEventListener('click', function (e) { if (!(e.target.closest && e.target.closest('input'))) pick('new'); });
      optNew.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); pick('new'); } });
      optFix = h('button', { type: 'button', class: 'choice', role: 'radio', 'aria-checked': 'false', onclick: function () { pick('fix'); } },
        h('span', { class: 'ck' }, icon('check')),
        h('span', null, h('span', { class: 'ct' }, 'Fix a mistake in ' + contractShort(c)), h('span', { class: 'cs' }, 'This changes all of its days, including weeks already paid.')));
      body = h('div', { class: 'choice-list', role: 'radiogroup', 'aria-label': 'How to save' }, optNew, optFix);
    }
    alertBox({
      title: sec.scope === 'contract' ? 'How should this change to ' + sec.title + ' be saved?' : 'Save changes to ' + sec.title + '?',
      message: sec.note ? sec.note() : null,
      body: body,
      buttons: [{ label: 'No', kind: 'cancel' }, {
        label: 'Yes, Save', kind: 'primary', onClick: function () {
          if (sec.scope === 'contract' && mode === 'new' && !dateVal) { notify('Choose the date the new contract starts.', 'bad'); return false; }
          var draft = clone(ui.sd[name]);
          var landed = sec.apply(draft, mode, dateVal);
          delete ui.sd[name];
          if (landed) ui.cSel = landed;
          save();
          renderMain();
          notify(sec.scope === 'contract' && mode === 'new' ? 'New contract saved, starting ' + dShort(dateVal) + ' ' + dateVal.slice(0, 4) + '.' : sec.title + ' saved.');
        }
      }]
    });
  }

  function hmCell(obj, key, label, section) {
    var total = Math.round((Number(obj[key]) || 0) * 60);
    var hIn = autosize(h('input', { class: 'tf', type: 'text', inputmode: 'numeric', value: String(Math.floor(total / 60)), 'aria-label': label + ' hours', autocomplete: 'off' }), 2);
    var mIn = autosize(h('input', { class: 'tf', type: 'text', inputmode: 'numeric', value: String(total % 60), 'aria-label': label + ' minutes', autocomplete: 'off' }), 2);
    function upd() {
      var hh = Math.max(0, parseInt(hIn.value, 10) || 0), mm = Math.min(59, Math.max(0, parseInt(mIn.value, 10) || 0));
      obj[key] = Math.round((hh + mm / 60) * 10000) / 10000;
      changed(section);
    }
    hIn.addEventListener('input', upd);
    mIn.addEventListener('input', upd);
    return cell({ title: label, trail: h('span', { class: 'hmrow' }, hIn, h('span', { class: 'tf-unit' }, 'h'), mIn, h('span', { class: 'tf-unit' }, 'min')) });
  }

  function viewSettings() {
    var c = selContract();
    var list = sortedContracts();

    // Which contract you are looking at
    var sel = select(c.from, list.map(function (x, i) {
      var r = C.contractIndex(state.contracts, x.from);
      return { value: x.from, label: (i + 1) + ': ' + window.PayCSV.dmy(x.from) + (r.end ? ' to ' + window.PayCSV.dmy(r.end) : ' to now') };
    }), function (v) {
      var lost = ['contract', 'rates', 'leaverules', 'leavebal'].filter(isDirty);
      ['contract', 'rates', 'leaverules', 'leavebal'].forEach(function (k) { delete ui.sd[k]; });
      ui.cSel = v;
      renderMain();
      if (lost.length) notify('Unsaved changes for the other contract were cancelled.', 'bad');
    }, { label: 'Contract' });
    var contractsSec = section('Contracts', [
      cell({ title: 'Showing', trail: popup(sel, { tint: true }) }),
      list.length > 1 ? btnRow('Remove This Contract', function () {
        confirmAlert('Remove ' + contractShort(c) + '?', 'Its days will use the contract before it. Its folder in Google Drive goes to the bin.', 'Remove', 'destructive').then(function (ok) {
          if (!ok) return;
          var i = state.contracts.indexOf(c);
          state.contracts.splice(i, 1);
          ui.sd = {};
          ui.cSel = null;
          save();
          renderMain();
          notify('Contract removed. Its days now use the contract before it.');
        });
      }, { red: true, icon: 'trash' }) : null
    ], { id: 'contractsec', footer: 'Each contract keeps its own pay rate, hours, days and rules. Changing them from a date starts a new contract, so earlier weeks never change.' });

    // Contract: rate, hours, days
    var cd = draftOf('contract');
    var dayBtns = h('div', { class: 'daypick', role: 'group', 'aria-label': 'Contract days' }, C.DAYS.map(function (n, i) {
      var b = h('button', { type: 'button', class: 'dp' + (cd.days.indexOf(i) >= 0 ? ' on' : ''), 'aria-pressed': cd.days.indexOf(i) >= 0 ? 'true' : 'false', 'aria-label': n, title: n }, n.slice(0, 1));
      b.addEventListener('click', function () {
        var at = cd.days.indexOf(i);
        if (at >= 0) cd.days.splice(at, 1); else cd.days.push(i);
        cd.days.sort();
        b.classList.toggle('on', at < 0);
        b.setAttribute('aria-pressed', at < 0 ? 'true' : 'false');
        changed('contract');
      });
      return b;
    }));
    var contractSec = section('Contract', [
      numCell(cd, 'rate', 'Base pay rate', 'contract', { before: '$', after: '/h' }),
      cell({ title: 'Start time', trail: pill('time', cd.start, function (v) { if (v) { cd.start = v; changed('contract'); } }, { label: 'Contract start time', cls: 'time' }) }),
      cell({ title: 'End time', trail: pill('time', cd.end, function (v) { if (v) { cd.end = v; changed('contract'); } }, { label: 'Contract end time', cls: 'time' }) }),
      cell({ cls: 'col', main: h('span', { class: 'c-main' }, h('span', { class: 'c-title', style: 'margin-bottom:10px' }, 'Contract days'), dayBtns) }),
      sectionFooter('contract')
    ], { id: 'sec-contract', extra: contractShort(c), footer: [contractLabel(c) + '.', 'Paid time outside the contract hours is overtime. Days not ticked are extra days. For one day with different hours, open that date in the calendar (it goes in Rule days.csv).'] });

    var r = draftOf('rates');
    var ratesSec = section('Penalty Rates and Super', [
      numCell(r, 'nightPct', 'Night loading', 'rates', { after: '%' }),
      numCell(r, 'satPct', 'Saturday', 'rates', { after: '%' }),
      numCell(r, 'sunPct', 'Sunday', 'rates', { after: '%' }),
      numCell(r, 'phPct', 'Public holiday', 'rates', { after: '%' }),
      numCell(r, 'ot1Pct', 'Overtime first tier', 'rates', { after: '%' }),
      numCell(r, 'ot1Hours', 'First tier hours', 'rates', { after: 'h' }),
      numCell(r, 'ot2Pct', 'Overtime after that', 'rates', { after: '%' }),
      numCell(r, 'mealAmount', 'Meal allowance', 'rates', { before: '$' }),
      numCell(r, 'earlyAskMin', 'Ask if tapped in less than', 'rates', { after: 'min early', integer: true, size: 'narrow' }),
      numCell(r, 'superPct', 'Super', 'rates', { after: '%' }),
      sectionFooter('rates')
    ], { id: 'sec-rates', extra: contractShort(c), footer: 'Sunday overtime is paid in the second overtime tier. A public holiday is paid at the public holiday % for the whole day, with no overtime. Super is paid on ordinary hours, premiums, public holidays, leave and leave loading, not on overtime or meal allowance.' });

    var lr = draftOf('leaverules');
    var leaveRulesSec = section('Leave Rules', [
      numCell(lr, 'alAccrual', 'Annual leave per contract hour', 'leaverules', { size: 'wide' }),
      numCell(lr, 'slAccrual', 'Sick leave per contract hour', 'leaverules', { size: 'wide' }),
      numCell(lr, 'alLoadWeekday', 'Leave loading Mon to Fri', 'leaverules', { after: '%' }),
      numCell(lr, 'alLoadSat', 'Leave loading Saturday', 'leaverules', { after: '%' }),
      numCell(lr, 'alLoadSun', 'Leave loading Sunday', 'leaverules', { after: '%' }),
      numCell(lr, 'alLoadMin', 'Leave loading at least', 'leaverules', { after: '%' }),
      numCell(lr, 'contractBreakMin', 'Unpaid break in contract hours', 'leaverules', { after: 'min', integer: true, sub: 'Contract hours less this = leave hours for a day (1:00 to 9:00 less 30 min = 7.5 h).' }),
      toggleCell('Allow punches on a leave day', !!lr.leaveWithPunches, function (v) { lr.leaveWithPunches = v; changed('leaverules'); }, { sub: 'Part day leave. Off means a leave day is a whole day.' }),
      sectionFooter('leaverules')
    ], { id: 'sec-leaverules', extra: contractShort(c), footer: 'From your A to Z history: 0.0772 annual and 0.0386 sick leave for each contract (rostered) hour. Overtime does not count.' });

    var lb = draftOf('leavebal');
    var carried = C.leaveBalance(state, C.addDays(c.from, -1));
    var leaveBalSec = section('Leave Balance', [
      cell({ title: 'Balances as at', trail: pill('date', lb.asOf, function (v) { lb.asOf = v; changed('leavebal'); }, { label: 'Balances as at', cls: 'date' }) }),
      hmCell(lb, 'al', 'Annual leave', 'leavebal'),
      hmCell(lb, 'sl', 'Sick leave', 'leavebal'),
      sectionFooter('leavebal')
    ], {
      id: 'leavecard', extra: contractShort(c),
      footer: ['Copy your balances from A to Z, Time Off, and the date you looked. Leave earned and taken after that date is added and taken off for you.',
        carried && list.indexOf(c) > 0 ? 'Carried in from the contract before: ' + hrsMin(carried.annual) + ' annual and ' + hrsMin(carried.sick) + ' sick leave. You only need to type a balance here to correct it.' : null]
    });

    return {
      bar: topbar({ title: 'Settings' }),
      body: [largeTitle('Settings', 'Each section keeps its changes until you tap Save, then Yes, Save.'), strayBanner(),
        contractsSec, contractSec, ratesSec, leaveRulesSec, leaveBalSec, taxSection(list), driveSection(), holidaysSection(), backupSection(), aboutSection()]
    };
  }

  // Tax, by financial year: brackets you can change, the Medicare levy and the low income offset.
  function taxSection(list) {
    var t = draftOf('tax');
    var tr = t.rules;
    var fyNow = C.fyOf(C.today());
    var fys = [];
    for (var y = C.fyOf(list[0].from); y <= fyNow + 1; y++) fys.push(y);
    var fySel = select(String(ui.fySel), fys.map(function (y) { return { value: String(y), label: C.fyLabel(y) }; }), function (v) {
      if (isDirty('tax')) notify('Unsaved tax change cancelled.', 'bad');
      delete ui.sd.tax;
      ui.fySel = +v;
      renderMain();
    }, { label: 'Financial year' });
    var scaleSel = select(t.scale, [
      { value: 'scale2', label: 'Claimed (main job)' },
      { value: 'scale1', label: 'Not claimed (second job)' },
      { value: 'none', label: 'No tax' }
    ], function (v) { t.scale = v; tchg(); }, { label: 'Tax-free threshold' });

    // Example week: the newest week paid in this financial year, or $1,500
    var exGross = 1500;
    Object.keys(state.days).sort().reverse().some(function (d) {
      var ws = C.weekStart(d);
      if (C.fyOf(C.payDate(ws)) !== ui.fySel) return false;
      var g = C.computeWeek(state, ws).total;
      if (g > 0) { exGross = g; return true; }
      return false;
    });
    var exBox = h('div');
    function showEx() {
      exBox.textContent = '';
      if (t.scale === 'none') return;
      exBox.appendChild(section('Example', [taxExplain(exGross, t.scale, tr, 'Tax on a ' + money(exGross) + ' week', true)], { cls: 'tax-example' }));
    }
    function tchg() { changed('tax'); showEx(); }

    var sorted = tr.brackets.slice().sort(function (a, b) { return a.from - b.from; });
    var toEls = [];
    function updTo() {
      var s2 = tr.brackets.slice().sort(function (a, b) { return a.from - b.from; });
      sorted.forEach(function (b, i) {
        var idx = s2.indexOf(b), nx = s2[idx + 1];
        toEls[i].textContent = nx ? 'to $' + (nx.from - 1).toLocaleString('en-AU') : 'and over';
      });
    }
    var brRows = sorted.map(function (b, i) {
      var fromIn = numBox(b, 'from', { label: 'Bracket ' + (i + 1) + ' from', integer: true, disabled: i === 0, minCh: 6, onInput: function () { if (b.from < 1) b.from = 1; updTo(); tchg(); } });
      var pctIn = numBox(b, 'pct', { label: 'Bracket ' + (i + 1) + ' tax %', minCh: 2, onInput: function () { if (b.pct > 100) b.pct = 100; tchg(); } });
      toEls[i] = h('span', { class: 'from tnum' });
      var minus = i === 0 ? h('span', { class: 'minus ghost', 'aria-hidden': 'true' }) : h('button', {
        type: 'button', class: 'minus', 'aria-label': 'Remove bracket ' + (i + 1), title: 'Remove',
        onclick: function () { tr.brackets.splice(tr.brackets.indexOf(b), 1); renderMain(); changed('tax'); }
      }, icon('minus'));
      return h('div', { class: 'cell brk' },
        minus,
        h('span', { class: 'c-main' }, boxWrap(fromIn, '$'), toEls[i]),
        h('span', { class: 'c-trail' }, boxWrap(pctIn, null, '%', 'narrow')));
    });
    updTo();
    var custom = state.taxRules && state.taxRules[ui.fySel];
    showEx();

    var moreRules = h('details', { class: 'disc' },
      h('summary', { class: 'cell tap' }, h('span', { class: 'c-main' }, h('span', { class: 'c-title' }, 'Medicare Levy and Low Income Offset')), h('span', { class: 'c-chev' }, icon('chevR'))),
      h('div', { class: 'disc-body' },
        numCell(tr, 'medicarePct', 'Medicare levy', 'tax', { after: '%', sub: 'Of your yearly pay.', onInput: showEx }),
        numCell(tr, 'medicareFrom', 'No Medicare levy up to', 'tax', { before: '$', size: 'wide', sub: 'Yearly pay. Phased in above this.', onInput: showEx }),
        numCell(tr, 'medicareTo', 'Full Medicare levy from', 'tax', { before: '$', size: 'wide', onInput: showEx }),
        numCell(tr, 'litoMax', 'Low income tax offset', 'tax', { before: '$', sub: 'Most you can get in a year. Only when the tax-free threshold is claimed.', onInput: showEx }),
        numCell(tr, 'litoFullTo', 'Full offset up to', 'tax', { before: '$', size: 'wide', onInput: showEx }),
        numCell(tr, 'litoCut1', 'Then goes down by', 'tax', { after: 'c per $1', size: 'narrow', onInput: showEx }),
        numCell(tr, 'litoMidFrom', 'From', 'tax', { before: '$', size: 'wide', onInput: showEx }),
        numCell(tr, 'litoCut2', 'It goes down by', 'tax', { after: 'c per $1', size: 'narrow', sub: 'Until the offset is $0.', onInput: showEx }),
        toggleCell('Round weekly tax up to the next dollar', tr.roundUp !== false, function (v) { tr.roundUp = v; tchg(); }, { sub: 'Matches the ATO weekly tax tables.' })));

    var sec = section('Tax', [
      cell({ title: 'Financial year', trail: popup(fySel, { tint: true }) }),
      cell({ title: 'Tax-free threshold', trail: popup(scaleSel) }),
      h('div', { class: 'cell', style: 'min-height:36px;padding-bottom:4px' }, h('span', { class: 'c-main footnote' }, 'Income tax brackets (yearly income)')),
      brRows,
      btnRow('Add Bracket', function () {
        var top = sorted[sorted.length - 1];
        tr.brackets.push({ from: top.from + 50000, pct: top.pct });
        renderMain();
        changed('tax');
      }, { icon: 'plusCircle' }),
      btnRow('Use ATO Rates for ' + C.fyLabel(ui.fySel), function () { t.rules = clone(C.taxDefaults(ui.fySel)); renderMain(); changed('tax'); }, { icon: 'sync' }),
      moreRules,
      sectionFooter('tax')
    ], {
      id: 'sec-tax',
      footer: ['Your weekly pay x 52 is taxed bracket by bracket, plus the Medicare levy, then divided by 52. A week uses the brackets of the financial year it is paid in (the Wednesday after it ends). Claim the tax-free threshold on one job only; your Amazon payslips match "Claimed".',
        custom ? 'You changed the rules for ' + C.fyLabel(ui.fySel) + '. Saved in Tax settings.csv in that year\'s folder.' : 'These are the ATO rates for ' + C.fyLabel(ui.fySel) + '. If the ATO changes them, type the new numbers here.']
    });
    return [sec, exBox];
  }

  function holidaysSection() {
    var hd = draftOf('holidays');
    var newDate = '', newName = '';
    var today = C.today();
    var rows = hd.holidays.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }).map(function (x) {
      return h('div', { class: 'cell hol' + (x.date < today ? ' dim' : '') },
        h('button', { type: 'button', class: 'minus', 'aria-label': 'Remove ' + x.name + ' ' + x.date, title: 'Remove', onclick: function () {
          var i = hd.holidays.indexOf(x);
          if (i >= 0) hd.holidays.splice(i, 1);
          renderMain();
        } }, icon('minus')),
        h('span', { class: 'c-main' }, h('span', { class: 'c-title' }, x.name), h('span', { class: 'c-sub' }, dayShort(x.date) + ' ' + x.date.slice(0, 4))));
    });
    var nameIn = h('input', { class: 'tf', type: 'text', placeholder: 'Public holiday', 'aria-label': 'Holiday name', autocomplete: 'off', id: 'holname' });
    nameIn.addEventListener('input', function () { newName = nameIn.value; });
    var addRows = [
      cell({ title: 'Date', trail: pill('date', '', function (v) { newDate = v; }, { label: 'Holiday date', cls: 'date' }) }),
      cell({ tag: 'label', cls: 'field-cell', title: 'Name', trail: nameIn }),
      btnRow('Add Holiday', function () {
        if (!newDate) { notify('Choose the date first.', 'bad'); return; }
        if (!hd.holidays.some(function (x) { return x.date === newDate; })) hd.holidays.push({ date: newDate, name: newName.trim() || 'Public holiday' });
        renderMain();
        changed('holidays');
      }, { icon: 'plusCircle', id: 'addhol' })];
    var addSec = section('Add a Public Holiday', addRows, { id: 'sec-addhol' });
    return [addSec, section('Public Holidays', rows.concat([
      btnRow('Add Missing QLD Dates', function () {
        C.QLD_HOLIDAYS.forEach(function (q) {
          if (!hd.holidays.some(function (x) { return x.date === q.date; })) hd.holidays.push({ date: q.date, name: q.name });
        });
        renderMain();
      }, { icon: 'plusCircle' }),
      sectionFooter('holidays')
    ]), { id: 'sec-holidays', footer: 'Queensland 2026 and 2027 from qld.gov.au. The Brisbane Ekka day only applies in the Brisbane area. Christmas Eve is only a holiday from 6pm so it is not listed. Each year folder has its own Holidays.csv.' })];
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).catch(fallback);
    return fallback();
    function fallback() {
      return new Promise(function (resolve) {
        var ta = h('textarea', { style: 'position:fixed;opacity:0;top:0;left:0' });
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (e) { /* ignore */ }
        ta.remove();
        resolve();
      });
    }
  }

  function isConnectedAuth(a) { return !!(a && (a.refreshToken || (a.accessToken && a.expiry > Date.now()))); }
  function refreshAuth() {
    return window.Shots.getAuth().then(function (a) { ui.auth = a || {}; ui.driveOn = isConnectedAuth(a); });
  }

  function driveSection() {
    var a = ui.auth || {};
    if (isConnectedAuth(a)) {
      return section('Google Drive', [
        cell({ lead: h('span', { class: 'ok' }, icon('checkCircle')), title: 'Connected', sub: 'Your data is in the "Pay Check" folder in your Drive.' }),
        cell({ main: h('span', { class: 'c-main' }, syncEl()) }),
        btnRow('Sync Now', function () { syncNow(); }, { icon: 'sync' }),
        btnRow('Test Google Drive', function () {
          setBusy('Testing Google Drive...');
          window.Shots.testDrive().then(function (steps) {
            setBusy('');
            alertBox({
              title: 'Google Drive test',
              body: h('div', { class: 'choice-list' }, steps.map(function (x) {
                var ok = /^OK/.test(x);
                return h('div', { class: 'choice on' }, h('span', { class: 'ck ' + (ok ? 'ok' : 'err') }, icon(ok ? 'checkCircle' : 'warn')), h('span', null, h('span', { class: 'cs', style: 'color:var(--label);font-size:.882rem;margin:0' }, x)));
              })),
              buttons: [{ label: 'OK', kind: 'primary' }]
            });
          });
        }, { icon: 'info' }),
        btnRow('Disconnect', function () {
          confirmAlert('Disconnect Google Drive?', 'Your files stay in Google Drive. This ' + (IS_EXT ? 'browser' : 'device') + ' stops syncing until you connect again.', 'Disconnect', 'destructive').then(function (ok) {
            if (!ok) return;
            window.Shots.disconnect().then(refreshAuth).then(function () { setSync(''); saveBase({}); renderMain(); notify('Google Drive disconnected.'); });
          });
        }, { red: true, icon: 'power' })
      ], {
        id: 'drivesec',
        footer: ['One folder per contract (like 1-Contract-1-1-2025) holds Contract.csv, Rules.csv and its leave balance, and one folder per financial year (like 2026-27) with Punches, Pay, Leave hours, Holidays, Rule days and Tax settings. Pictures are in Screenshots.',
          'It loads when you open the app and saves after every change, so your phone and computer stay the same.']
      });
    }

    var idIn = h('input', { class: 'tf left', type: 'text', value: a.clientId || '', placeholder: 'xxxx.apps.googleusercontent.com', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': 'Client ID', id: 'clientid' });
    var secIn = h('input', { class: 'tf left', type: 'password', value: a.clientSecret || '', placeholder: 'GOCSPX-...', autocomplete: 'off', 'aria-label': 'Client secret', id: 'clientsecret' });
    function keep() {
      return window.Shots.getAuth().then(function (x) {
        x.clientId = idIn.value.trim();
        x.clientSecret = secIn.value.trim();
        return window.Shots.setAuth(x);
      }).then(function (x) { ui.auth = x; return x; });
    }
    idIn.addEventListener('change', keep);
    secIn.addEventListener('change', keep);
    var pasteIn = h('input', { class: 'tf left', type: 'url', placeholder: IS_EXT ? 'http://127.0.0.1:53682/?state=...&code=...' : window.Shots.redirectUri() + '?state=...&code=...', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Address Google opened' });
    var origin = window.Shots.redirectUri().replace(/^(https?:\/\/[^/]+).*$/, '$1');
    function copyRow(label, value) {
      return cell({ title: label, sub: h('span', { class: 'codebox' }, value), trail: btn('Copy', 'tinted', function () { copyText(value).then(function () { notify(label + ' copied.'); }); }, { size: 'sm', icon: 'copy' }) });
    }
    var steps = IS_EXT ? [
      'On a computer, go to console.cloud.google.com and sign in with the Google account you want to use.',
      'Create a new project, for example "Pay Check".',
      'Go to APIs & Services, Library. Search "Google Drive API" and tap Enable.',
      'Go to Google Auth Platform (or OAuth consent screen). Choose External, app name "Pay Check", and your email. Save.',
      'Under Audience, tap Publish app so the sign-in does not expire every 7 days. It only asks for files this app creates, so Google does not need to review it.',
      'Go to Clients, Create client, type Desktop app, name "Pay Check".',
      'Copy the Client ID and Client secret into the boxes above, then tap Connect Google Drive.',
      'Google may say the app is not verified. Tap Advanced, then Go to Pay Check. This is your own app.'
    ] : [
      'On a computer, go to console.cloud.google.com and open the same project you use for the Pay Check extension, so the web app sees the same files.',
      'Go to Google Auth Platform, Clients, and tap Create client.',
      'Application type: Web application. Name: Pay Check web.',
      'Under Authorised JavaScript origins, add the origin below.',
      'Under Authorised redirect URIs, add the redirect address below. Then tap Create.',
      'Copy the new Client ID and Client secret into the boxes above, then tap Connect Google Drive.',
      'Google may say the app is not verified. Tap Advanced, then Go to Pay Check. This is your own app.'
    ];
    var how = h('details', { class: 'disc' },
      h('summary', { class: 'cell tap' }, h('span', { class: 'c-main' }, h('span', { class: 'c-title' }, IS_EXT ? 'How to Get a Client ID' : 'How to Set Up Google Sign-In')), h('span', { class: 'c-chev' }, icon('chevR'))),
      h('div', { class: 'disc-body' }, h('ol', { class: 'steps' }, steps.map(function (s) { return h('li', null, s); })),
        IS_EXT ? null : [copyRow('JavaScript origin', origin), copyRow('Redirect address', window.Shots.redirectUri())]));
    var notBack = h('details', { class: 'disc' },
      h('summary', { class: 'cell tap' }, h('span', { class: 'c-main' }, h('span', { class: 'c-title' }, 'Sign-In Did Not Come Back?')), h('span', { class: 'c-chev' }, icon('chevR'))),
      h('div', { class: 'disc-body' },
        h('p', { class: 'text' }, IS_EXT
          ? 'After you allow access, Google opens a page that will not load (starting with http://127.0.0.1). Copy that full address from the address bar, paste it here and tap Finish Sign-In.'
          : 'If Google opened Pay Check in Safari instead of here, copy the whole address from Safari\'s address bar, paste it here and tap Finish Sign-In.'),
        cell({ tag: 'label', cls: 'field-cell input-full', main: pasteIn }),
        btnRow('Finish Sign-In', function () { finishSignIn(pasteIn.value); }, { icon: 'check' })));
    return [section('Google Drive', [
      cell({ lead: h('span', { class: 'muted' }, icon('cloud')), title: 'Not connected', sub: 'Screenshots are saved on this ' + (IS_EXT ? 'browser' : 'device') + ' until you connect.' }),
      cell({ tag: 'label', cls: 'col input-full', title: 'Client ID', main: h('span', { class: 'c-main' }, h('span', { class: 'c-sub', style: 'margin:0 0 2px' }, 'Client ID'), idIn) }),
      cell({ tag: 'label', cls: 'col input-full', main: h('span', { class: 'c-main' }, h('span', { class: 'c-sub', style: 'margin:0 0 2px' }, 'Client secret'), secIn) }),
      how, notBack
    ], { id: 'drivesec', footer: IS_EXT ? null : 'The web app needs its own "Web application" sign-in. It only asks for files Pay Check creates, and nothing is stored on any server.' }),
    h('div', { class: 'actionbar' }, btn('Connect Google Drive', 'filled', function () {
      keep().then(function () { return window.Shots.startSignIn(); }).then(function () {
        if (IS_EXT) notify('Sign in to Google in the new tab, then come back here.');
      }).catch(function (e) { notify(e.message, 'bad'); });
    }, { size: 'lg', icon: 'cloud', id: 'connectbtn' }))];
  }

  function finishSignIn(url) {
    if (!url) return;
    setBusy('Connecting Google Drive...');
    window.Shots.finishSignIn(url).then(refreshAuth).then(function () {
      setBusy('');
      ui.strayReturn = null;
      render();
      notify('Google Drive connected. Loading your data from Drive...');
      syncNow();
    }).catch(function (e) {
      setBusy('');
      render();
      notify(e.message, 'bad');
    });
  }

  function backupName() { return 'pay-check-backup-' + C.today() + '.csv'; }

  function backupSection() {
    function csvBlob() { return new Blob(['\uFEFF' + window.PayCSV.toCSV(state)], { type: 'text/csv' }); }
    var canShare = false;
    try { canShare = !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.csv', { type: 'text/csv' })] })); } catch (e) { canShare = false; }
    return section('Backup', [
      btnRow('Download CSV', function () {
        var url = URL.createObjectURL(csvBlob());
        var a = h('a', { href: url, download: backupName(), style: 'display:none' });
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { a.remove(); URL.revokeObjectURL(url); }, 2000);
        notify('Downloaded ' + backupName() + '.');
      }, { icon: 'download' }),
      canShare ? btnRow('Share CSV', function () {
        var f = new File([csvBlob()], backupName(), { type: 'text/csv' });
        navigator.share({ files: [f], title: 'Pay Check backup' }).catch(function () {});
      }, { icon: 'share' }) : null,
      btnRow('Restore from CSV', function () {
        var inp = h('input', { type: 'file', accept: '.csv,text/csv,text/comma-separated-values', style: 'display:none' });
        inp.addEventListener('change', function () {
          var f = inp.files && inp.files[0];
          inp.remove();
          if (!f) return;
          f.text().then(function (text) {
            var p = window.PayCSV.fromCSV(text, C.defaultState());
            confirmAlert('Restore this backup?', f.name + ' has ' + Object.keys(p.days).length + ' days, ' + p.contracts.length + ' contract(s) and ' + p.holidays.length + ' public holidays. Restoring replaces everything in the app now. Screenshots are not in the CSV.', 'Replace My Data', 'destructive').then(function (ok) {
              if (!ok) return;
              state = normalize(p);
              save();
              render();
              notify('Backup restored.');
            });
          }).catch(function (e) { notify(e.message || 'That file could not be read.', 'bad'); });
        });
        document.body.appendChild(inp);
        inp.click();
      }, { icon: 'upload' })
    ], { id: 'backupsec', footer: 'Your data is saved on this ' + (IS_EXT ? 'browser' : 'device') + (ui.driveOn ? ' and in the CSV files in the "Pay Check" folder in Google Drive' : '') + '. You can also download everything as one CSV file. It opens in Excel or Numbers.' });
  }

  function aboutSection() {
    var kind = IS_EXT ? 'Browser extension' : STANDALONE ? 'Home Screen app' : 'Web app';
    var rows = [cell({ title: 'Version', trail: h('span', { class: 'value' }, APP_VERSION) }), cell({ title: 'Running as', trail: h('span', { class: 'value' }, kind) })];
    if (!IS_EXT) {
      rows.push(cell({ tag: 'a', cls: 'tap', title: 'About Pay Check', chev: true, attrs: { href: 'about.html', id: 'aboutlink' } }));
      rows.push(cell({ tag: 'a', cls: 'tap', title: 'Privacy Policy', chev: true, attrs: { href: 'privacy.html', id: 'privacylink' } }));
    }
    var foot = null;
    if (!IS_EXT && !STANDALONE) {
      foot = IS_IOS ? 'To use it like an app: in Safari, tap the Share button, then Add to Home Screen.'
        : /Macintosh/.test(navigator.userAgent) && /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Edg/.test(navigator.userAgent) ? 'To use it like an app on your Mac: in Safari, choose File, then Add to Dock.' : null;
    }
    return section('About', rows, { id: 'aboutsec', footer: foot });
  }

  /* ---------- Google sign-in coming back ---------- */

  // Extension: the background script hands over the address Google opened.
  function checkSignInReturn() {
    if (!IS_EXT) return;
    try {
      chrome.storage.local.get(RETURN_KEY, function (r) {
        var ret = r && r[RETURN_KEY];
        if (!ret || !ret.url) return;
        chrome.storage.local.remove(RETURN_KEY);
        if (Date.now() - ret.at > 10 * 60 * 1000) return;
        ui.tab = 'set';
        finishSignIn(ret.url);
      });
    } catch (e) { /* ignore */ }
  }

  // Web app: Google sends the browser back to this page with ?code=... in the address.
  function checkWebReturn() {
    if (IS_EXT) return;
    var q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return;
    var full = location.href;
    try { history.replaceState(null, '', window.Shots.redirectUri()); } catch (e) { /* ignore */ }
    ui.tab = 'set';
    window.Shots.getAuth().then(function (a) {
      if (!a.pending && !q.has('error')) { ui.strayReturn = full; renderMain(); return; }
      finishSignIn(full);
    });
  }

  function registerSW() {
    if (IS_EXT || !('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  /* ---------- start ---------- */

  loadState(function (loaded) {
    state = normalize(loaded);
    ui.ws = C.weekStart(C.today());
    ui.cal = C.today().slice(0, 7);
    snap = parts(state);
    persist();
    var root = document.documentElement;
    root.classList.add(IS_EXT ? 'ext' : 'web');
    if (STANDALONE) root.classList.add('standalone');
    if (NATIVE_SWITCH) root.classList.add('native-switch');
    render();
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (openAlerts.length) { openAlerts[openAlerts.length - 1].cancel(); return; }
      if (sheetEl) requestCloseSheet();
    });
    refreshAuth().then(function () {
      renderMain();
      if (ui.driveOn) syncNow();
    }).catch(function () {});
    // Coming back to the app (switching tabs or apps): load changes made on the other device.
    // Leaving the app: send any change that is still waiting, straight away.
    document.addEventListener('visibilitychange', function () {
      if (!ui.driveOn) return;
      if (document.visibilityState === 'visible') syncNow();
      else if (sync.timer) { clearTimeout(sync.timer); sync.timer = null; syncNow(); }
    });
    window.addEventListener('pagehide', function () {
      if (ui.driveOn && sync.timer) { clearTimeout(sync.timer); sync.timer = null; syncNow(); }
    });
    checkSignInReturn();
    checkWebReturn();
    if (location.hash === '#signin') { ui.tab = 'set'; renderMain(); history.replaceState(null, '', location.pathname); }
    if (IS_EXT && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(function (ch) { if (ch[RETURN_KEY] && ch[RETURN_KEY].newValue) checkSignInReturn(); });
    }
    registerSW();
    if (!IS_EXT && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  });
})();
