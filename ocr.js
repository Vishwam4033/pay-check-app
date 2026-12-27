// Reads punch times from an A to Z "Punch times" screenshot.
// Text reading runs on the device with tesseract.js (bundled in lib/), nothing is sent anywhere.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PunchOCR = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  var MON_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec)[a-z]*\\.?';
  // Day header: "THURSDAY, OCT 8" (My Schedule) or "Today, Thu, Dec 3" (Timecard)
  var WEEKDAY_RE = /\b(sun|mon|tues?|wed|thu|thur|thurs|fri|sat)(?:[a-z]*day)?\b\s*,/i;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function nextDay(iso) {
    var d = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + 1));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  // Pick the year that puts month/day closest to the reference date (handles Dec/Jan).
  function withYear(m, d, refDate) {
    var ry = parseInt(refDate.slice(0, 4), 10);
    var ref = Date.UTC(ry, parseInt(refDate.slice(5, 7), 10) - 1, parseInt(refDate.slice(8, 10), 10));
    var best = null, bestDiff = Infinity;
    [ry - 1, ry, ry + 1].forEach(function (y) {
      var t = Date.UTC(y, m - 1, d);
      var diff = Math.abs(t - ref);
      if (diff < bestDiff) { bestDiff = diff; best = y; }
    });
    return best + '-' + pad(m) + '-' + pad(d);
  }

  function to24(h, mi, ap) {
    h = parseInt(h, 10) % 12;
    if (/p/i.test(ap)) h += 12;
    return pad(h) + ':' + mi;
  }

  // Common OCR slips in times: O for 0, l/I for 1, missing space before AM/PM.
  function cleanTimeText(s) {
    return s.replace(/(\d)[Oo]/g, '$10').replace(/[Oo](\d)/g, '0$1')
      .replace(/(\d)[lI|](\d)/g, '$11$2').replace(/(\d)\s*[.;]\s*(\d{2})/g, '$1:$2');
  }

  // lines: [{ text, y }] in reading order. refDate: 'YYYY-MM-DD' used to choose the year.
  // Only the punch list is read: from "Punch times (n)" down to "See task list" / "See timecard".
  // The shift card at the bottom ("1:00 am-9:00 am GMT+10 (8hrs)") is ignored.
  function parse(lines, refDate) {
    var out = { shiftDate: null, punches: [], pairs: [], expected: null, warnings: [] };
    var dates = [];
    var times = [];
    var timeRe = /\b(\d{1,2}):?(\d{2})\s*([AaPp])\.?\s*[Mm]\b/g;
    var dateRe = new RegExp('\\b' + MON_RE + '\\s*(\\d{1,2})\\b(?!\\s*[:.]\\s*\\d)', 'gi');

    var start = -1, end = lines.length;
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].text || '';
      var pm = /punch\s*times?\s*\(?\s*(\d+)/i.exec(t);
      if (pm && start < 0) { start = i; out.expected = parseInt(pm[1], 10); continue; }
      if (/punch\s*times?/i.test(t) && start < 0) { start = i; continue; }
      if (start >= 0 && /see\s*(task|time)|hourly\s*break|^\s*\d{1,2}:\d{2}\s*[ap]m?\s*[-–]/i.test(t)) { end = i; break; }
    }
    // Header like "THURSDAY, OCT 8" sits above the punch list
    lines.slice(0, start < 0 ? lines.length : start + 1).forEach(function (ln) {
      var text = ln.text || '';
      if (!WEEKDAY_RE.test(text) || out.shiftDate) return;
      dateRe.lastIndex = 0;
      var m = dateRe.exec(text);
      if (m && MON[m[1].toLowerCase()]) out.shiftDate = withYear(MON[m[1].toLowerCase()], parseInt(m[2], 10), refDate);
    });

    lines.forEach(function (ln, idx) {
      if (start >= 0 && (idx <= start || idx >= end)) return;
      var text = cleanTimeText(ln.text || '');
      // Skip the shift card and any time range line
      if (/gmt|\(\s*\d+\s*hrs?\s*\)|[ap]\.?\s*m\.?\s*[-–]\s*\d/i.test(text)) return;
      var y = ln.y != null ? ln.y : idx;
      var isHeader = WEEKDAY_RE.test(text);
      var m;
      dateRe.lastIndex = 0;
      while ((m = dateRe.exec(text))) {
        var mon = MON[m[1].toLowerCase()];
        var day = parseInt(m[2], 10);
        if (!mon || day < 1 || day > 31) continue;
        var iso = withYear(mon, day, refDate);
        if (isHeader && !out.shiftDate) out.shiftDate = iso;
        else if (!isHeader) dates.push({ date: iso, y: y });
      }
      timeRe.lastIndex = 0;
      while ((m = timeRe.exec(text))) {
        var hh = parseInt(m[1], 10);
        if (hh < 1 || hh > 12 || parseInt(m[2], 10) > 59) continue;
        times.push({ time: to24(m[1], m[2], m[3]), y: y });
      }
    });

    // Drop the phone status bar clock (very top line, no AM/PM usually, but be safe).
    times = times.filter(function (t) { return t.y !== (lines[0] && lines[0].y) || times.length <= 4; });

    times.forEach(function (t) {
      var best = null, bestDiff = Infinity;
      dates.forEach(function (d) {
        var diff = Math.abs(d.y - t.y);
        if (diff < bestDiff) { bestDiff = diff; best = d.date; }
      });
      out.punches.push({ date: best || out.shiftDate || refDate, time: t.time });
    });

    // Punches go forward in time, and two punches next to each other are never more
    // than 16 hours apart. If a date breaks this, it was misread (for example "Dec 3"
    // read as "Dec 2", or "Dec 6" read as "Dec 9"): move it to the nearest date that fits.
    var fixed = 0;
    function mins(p) { return Date.UTC(+p.date.slice(0, 4), +p.date.slice(5, 7) - 1, +p.date.slice(8, 10)) / 60000 + (+p.time.slice(0, 2)) * 60 + (+p.time.slice(3, 5)); }
    for (var j = 1; j < out.punches.length; j++) {
      var prev = out.punches[j - 1], cur = out.punches[j];
      var gap = mins(cur) - mins(prev);
      if (gap >= 0 && gap <= 16 * 60) continue;
      var nd = cur.time >= prev.time ? prev.date : nextDay(prev.date);
      if (nd !== cur.date) { cur.date = nd; fixed++; }
    }
    if (fixed) out.warnings.push('A date in the screenshot looked wrong and was fixed so the punches stay in order. Check the dates.');

    // The list is In, Out, In, Out... so pair them in order.
    for (var k = 0; k + 1 < out.punches.length; k += 2) {
      out.pairs.push({ inP: out.punches[k], outP: out.punches[k + 1] });
    }
    if (!out.punches.length) out.warnings.push('No punch times found in this picture.');
    else if (out.punches.length % 2) out.warnings.push('Found ' + out.punches.length + ' times, which is an odd number, so the last tap in has no tap out. Check this screenshot.');
    if (out.expected != null && out.expected !== out.punches.length) {
      out.warnings.push('The screenshot says ' + out.expected + ' punches but ' + out.punches.length + ' were read. Check the times.');
    }
    return out;
  }

  // Maps punches in order to clock in, break out, break in, clock out.
  function toFields(punches) {
    var p = punches.slice();
    if (p.length > 4) p = [p[0], p[1], p[p.length - 2], p[p.length - 1]];
    var f = { inP: null, boP: null, biP: null, outP: null };
    if (p.length === 1) f.inP = p[0];
    else if (p.length === 2) { f.inP = p[0]; f.outP = p[1]; }
    else if (p.length === 3) { f.inP = p[0]; f.boP = p[1]; f.outP = p[2]; }
    else if (p.length === 4) { f.inP = p[0]; f.boP = p[1]; f.biP = p[2]; f.outP = p[3]; }
    return f;
  }

  // Flattens tesseract.js output into lines with a vertical centre.
  function linesFromData(data) {
    var lines = [];
    (data.blocks || []).forEach(function (b) {
      (b.paragraphs || []).forEach(function (p) {
        (p.lines || []).forEach(function (l) {
          lines.push({ text: l.text, y: l.bbox ? (l.bbox.y0 + l.bbox.y1) / 2 : lines.length });
        });
      });
    });
    if (!lines.length && data.text) {
      data.text.split(/\n/).forEach(function (t, i) { if (t.trim()) lines.push({ text: t, y: i * 40 }); });
    }
    return lines;
  }

  var workerPromise = null;

  function hasSimd() {
    try {
      return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    } catch (e) { return false; }
  }

  function getWorker(onProgress) {
    if (workerPromise) return workerPromise;
    var base = new URL('lib/', location.href).href;
    var core = base + (hasSimd() ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js');
    workerPromise = Tesseract.createWorker('eng', 1, {
      workerPath: base + 'worker.min.js',
      corePath: core,
      langPath: base,
      gzip: true,
      cacheMethod: 'none',
      workerBlobURL: false,
      logger: function (m) { if (onProgress && m && m.status) onProgress(m.status, m.progress || 0); }
    }).catch(function (e) { workerPromise = null; throw e; });
    return workerPromise;
  }

  function read(image, refDate, onProgress) {
    return getWorker(onProgress).then(function (w) {
      return w.recognize(image, {}, { text: true, blocks: true });
    }).then(function (res) {
      var r = parse(linesFromData(res.data), refDate);
      r.text = res.data.text;
      return r;
    });
  }

  return { parse: parse, toFields: toFields, linesFromData: linesFromData, read: read };
});
