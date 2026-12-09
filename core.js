/* Drill Log core: pure functions (parser, stats, exports). Runs in the browser and in Node (tests). */
(function (root) {
  'use strict';

  const DEFAULT_CAPS = { sprintsPerDay: 8, sprintDays: 2, strikesPerSession: 30, strikeSessions: 1 };

  // ---------- drill definition parser ----------

  function detectDelim(text) {
    const line = String(text).split(/\r?\n/).find(l => l.trim());
    if (!line) return '|';
    if (line.includes('\t')) return '\t';
    if (line.includes('|')) return '|';
    return ',';
  }

  function splitLine(line, d) {
    const out = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"' && cur.trim() === '') { q = true; cur = ''; }
      else if (c === d) { out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    out.push(cur.trim());
    return out;
  }

  function parseVariable(text) {
    const i = text.indexOf(':');
    if (i < 1) throw new Error(`variable "${text}" needs the form label:type`);
    const label = text.slice(0, i).trim();
    const t = text.slice(i + 1).trim().toLowerCase();
    if (!label) throw new Error(`variable "${text}" has no label`);
    if (t === 'count') return { label, type: 'count' };
    if (t === 'hit/miss' || t === 'hitmiss' || t === 'hit-miss') return { label, type: 'hit/miss' };
    if (t === 'time') return { label, type: 'time' };
    if (t === 'number') return { label, type: 'number' };
    if (t === 'note') return { label, type: 'note' };
    const m = t.match(/^scale(?:\s+(\d+)\s*-\s*(\d+))?$/);
    if (m) {
      const min = m[1] === undefined ? 0 : +m[1], max = m[2] === undefined ? 3 : +m[2];
      if (max <= min || max - min > 10) throw new Error(`scale "${t}" needs a range like 0-3 (at most 11 steps)`);
      return { label, type: 'scale', min, max };
    }
    throw new Error(`unknown type "${t}" for "${label}" (use count, hit/miss, time, number, scale 0-3, note)`);
  }

  function parseSetup(text) {
    const setup = { timer: { mode: 'stopwatch' }, cues: [], gap: [2, 5] };
    for (const raw of String(text || '').split(';')) {
      const p = raw.trim();
      if (!p) continue;
      let m;
      if (/^stopwatch$/i.test(p)) setup.timer = { mode: 'stopwatch' };
      else if ((m = p.match(/^(\d+(?:\.\d+)?)\s*(s|sec|m|min)?$/i))) {
        const sec = +m[1] * (/^m/i.test(m[2] || '') ? 60 : 1);
        if (sec <= 0) throw new Error('countdown must be longer than 0 s');
        setup.timer = { mode: 'countdown', seconds: sec };
      } else if ((m = p.match(/^cues\s*=\s*(.+)$/i))) {
        setup.cues = m[1].split('/').map(s => s.trim()).filter(Boolean);
      } else if ((m = p.match(/^gap\s*=\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*s?$/i))) {
        if (+m[2] < +m[1]) throw new Error(`gap "${p}" needs the smaller number first`);
        setup.gap = [+m[1], +m[2]];
      } else throw new Error(`unknown setup "${p}" (use 30s, stopwatch, cues=a/b, gap=2-5s)`);
    }
    return setup;
  }

  /** Text (one drill per line; tab, pipe or comma) → { drills, errors, delim }. */
  function parseDrills(text) {
    const delim = detectDelim(text);
    const drills = [], errors = [];
    const lines = String(text).split(/\r?\n/);
    let first = true;
    lines.forEach((line, idx) => {
      if (!line.trim()) return;
      const f = splitLine(line, delim);
      if (first) {
        first = false;
        if (f[0].toLowerCase() === 'name') return; // header line
      }
      try {
        if (f.length < 3) throw new Error('needs at least 3 columns: name, contents, variables');
        const name = f[0];
        if (!name) throw new Error('drill name is empty');
        const variables = f[2].split(';').map(s => s.trim()).filter(Boolean).map(parseVariable);
        if (!variables.length) throw new Error('no variables to record');
        const seen = new Set();
        for (const v of variables) {
          const k = v.label.toLowerCase();
          if (seen.has(k)) throw new Error(`variable "${v.label}" appears twice`);
          seen.add(k);
        }
        if (drills.some(d => d.name.toLowerCase() === name.toLowerCase())) throw new Error(`drill "${name}" appears twice`);
        drills.push({ name, contents: f[1] || '', variables, setup: parseSetup(f.slice(3).join(';')) });
      } catch (e) {
        errors.push({ line: idx + 1, message: e.message });
      }
    });
    return { drills, errors, delim };
  }

  function varToText(v) {
    return v.label + ':' + (v.type === 'scale' ? `scale ${v.min}-${v.max}` : v.type);
  }

  function setupToText(s) {
    const parts = [s.timer.mode === 'countdown' ? `${s.timer.seconds}s` : 'stopwatch'];
    if (s.cues.length) { parts.push('cues=' + s.cues.join('/')); parts.push(`gap=${s.gap[0]}-${s.gap[1]}s`); }
    return parts.join('; ');
  }

  function drillToLine(d) {
    return [d.name, d.contents, d.variables.map(varToText).join('; '), setupToText(d.setup)].join(' | ');
  }

  // ---------- time helpers ----------

  function isoLocal(date) {
    const d = date || new Date();
    const p = n => String(n).padStart(2, '0');
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    const a = Math.abs(off);
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`;
  }

  const dateOf = row => row.time.slice(0, 10);

  // ---------- round start / end ----------
  // Practice blocks carry two marker records (START and END presses). Markers are no variables: stats and tables skip them.
  const MARK_START = '@start', MARK_END = '@end';
  const isMark = r => r.variable === MARK_START || r.variable === MARK_END;

  /** Wall clock HH:MM:SS at epoch ms, in the UTC offset written in the ISO string. */
  function clockAt(ms, iso) {
    const m = /([+-])(\d\d):(\d\d)$/.exec(iso);
    const off = m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : 0;
    return new Date(ms + off * 60000).toISOString().slice(11, 19);
  }

  /**
   * Start, end and length of one round (rows = every record of the round, markers included).
   * Start = the START marker, else the earliest stopwatch START (record time minus its clock value t), else the first record.
   * End = the END marker, else the last record.
   */
  function roundSpan(rows) {
    const at = r => Date.parse(r.time);
    const ok = rows.filter(r => r.time && !Number.isNaN(at(r)));
    if (!ok.length) return { start: '', end: '', minutes: '' };
    const starts = ok.filter(r => r.variable === MARK_START), ends = ok.filter(r => r.variable === MARK_END);
    const a = starts.length ? Math.min(...starts.map(at)) : Math.min(...ok.map(r => at(r) - (typeof r.t === 'number' ? r.t * 1000 : 0)));
    const b = Math.max(a, ends.length ? Math.max(...ends.map(at)) : Math.max(...ok.map(at)));
    return { start: clockAt(a, ok[0].time), end: clockAt(b, ok[0].time), minutes: Math.round(((b - a) / 60000) * 100) / 100 };
  }

  /** Monday of the week that holds the date (YYYY-MM-DD). */
  function weekStart(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dow = (dt.getUTCDay() + 6) % 7;
    dt.setUTCDate(dt.getUTCDate() - dow);
    return dt.toISOString().slice(0, 10);
  }

  // ---------- stats ----------

  const num = v => (typeof v === 'number' ? v : Number(v));
  const sum = a => a.reduce((x, y) => x + y, 0);

  /** Weekly sprint and strike totals against the caps, as seen from one session on one date. */
  function budget(rows, sessionId, today, caps) {
    caps = caps || DEFAULT_CAPS;
    const wk = weekStart(today);
    const week = rows.filter(r => weekStart(dateOf(r)) === wk);
    const sprintRows = week.filter(r => r.variable === 'sprints');
    const strikeRows = week.filter(r => r.variable === 'strikes');
    const sprintDays = new Set(sprintRows.map(dateOf));
    const strikeSessions = new Set(strikeRows.map(r => r.session));
    const sprintsToday = sum(sprintRows.filter(r => dateOf(r) === today).map(r => num(r.value)));
    const strikesSession = sum(strikeRows.filter(r => r.session === sessionId).map(r => num(r.value)));
    const warnings = [];
    if (sprintsToday >= caps.sprintsPerDay) warnings.push(`Sprint cap reached today: ${sprintsToday} of ${caps.sprintsPerDay}. Stop sprint work.`);
    if (sprintDays.size > caps.sprintDays) warnings.push(`Sprint day ${sprintDays.size} this week (cap ${caps.sprintDays}).`);
    if (strikesSession >= caps.strikesPerSession) warnings.push(`Strike cap reached: ${strikesSession} of ${caps.strikesPerSession}. Stop strike work.`);
    if (strikeSessions.size > caps.strikeSessions) warnings.push(`Strike session ${strikeSessions.size} this week (cap ${caps.strikeSessions}).`);
    return {
      sprintsToday, sprintDays: sprintDays.size, sprintsWeek: sum(sprintRows.map(r => num(r.value))),
      strikesSession, strikeSessions: strikeSessions.size, strikesWeek: sum(strikeRows.map(r => num(r.value))),
      warnings,
    };
  }

  /** Rows of one session + drill → [{ round, vars: { label: { n, hits, misses, values } } }] sorted by round. */
  function roundStats(rows) {
    const map = new Map();
    for (const r of rows) {
      if (isMark(r)) continue;
      if (!map.has(r.round)) map.set(r.round, {});
      const vars = map.get(r.round);
      const s = vars[r.variable] || (vars[r.variable] = { n: 0, hits: 0, misses: 0, values: [] });
      s.n++;
      s.values.push(r.value);
      if (r.value === 1) s.hits++; else if (r.value === 0) s.misses++;
    }
    return [...map.keys()].sort((a, b) => a - b).map(round => ({ round, vars: map.get(round) }));
  }

  /** Per-round score of one variable: hits (hit/miss) or taps (count). */
  function roundScores(rows, variable) {
    return roundStats(rows).map(r => {
      const s = r.vars[variable.label];
      const score = !s ? 0 : variable.type === 'hit/miss' ? s.hits : sum(s.values.map(num));
      return { round: r.round, score };
    });
  }

  function metricsFor(type) {
    switch (type) {
      case 'hit/miss': return [
        { key: 'rate', label: 'Success rate (%)', better: 'high' },
        { key: 'best', label: 'Hits in best round', better: 'high' },
        { key: 'r1', label: 'Hits in round 1', better: 'high' },
        { key: 'total', label: 'Hits per session', better: 'high' }];
      case 'count': return [
        { key: 'total', label: 'Total per session', better: 'high' },
        { key: 'best', label: 'Best round', better: 'high' },
        { key: 'r1', label: 'Round 1', better: 'high' }];
      case 'time': return [
        { key: 'min', label: 'Fastest (s)', better: 'low' },
        { key: 'mean', label: 'Mean (s)', better: 'low' }];
      case 'number': return [
        { key: 'mean', label: 'Mean', better: null },
        { key: 'min', label: 'Lowest', better: null },
        { key: 'max', label: 'Highest', better: null }];
      case 'scale': return [{ key: 'mean', label: 'Mean', better: null }];
      default: return [];
    }
  }

  /** One number for a session: rows = that session's rows for the drill. Returns null when no data. */
  function sessionMetric(rows, variable, metric) {
    const mine = rows.filter(r => r.variable === variable.label);
    if (!mine.length) return null;
    const vals = mine.map(r => num(r.value)).filter(v => !Number.isNaN(v));
    if (metric === 'rate') return Math.round((vals.filter(v => v === 1).length / vals.length) * 1000) / 10;
    if (metric === 'best' || metric === 'r1') {
      const sc = roundScores(rows, variable);
      if (metric === 'best') return Math.max(...sc.map(s => s.score));
      const first = Math.min(...roundStats(rows).map(r => r.round));
      const r1 = sc.find(s => s.round === first);
      return r1 ? r1.score : null;
    }
    if (!vals.length) return null;
    if (metric === 'total') return sum(vals);
    if (metric === 'min') return Math.min(...vals);
    if (metric === 'max') return Math.max(...vals);
    if (metric === 'mean') return Math.round((sum(vals) / vals.length) * 100) / 100;
    return null;
  }

  /** Trend points for one drill + variable + metric: [{ session, date, value }] in session order. */
  function trend(rows, drill, variable, metric) {
    const bySession = groupBy(rows.filter(r => r.drill === drill.name), r => r.session);
    const out = [];
    for (const [session, rs] of bySession) {
      const value = sessionMetric(rs, variable, metric);
      if (value !== null) out.push({ session, date: session.split('#')[0], value });
    }
    return out.sort((a, b) => sessionOrder(a.session, b.session));
  }

  function sessionOrder(a, b) {
    const [da, na] = a.split('#'), [db, nb] = b.split('#');
    return da < db ? -1 : da > db ? 1 : (+na || 0) - (+nb || 0);
  }

  function groupBy(arr, fn) {
    const m = new Map();
    for (const x of arr) { const k = fn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
    return m;
  }

  /** Week table: [{ week, sessions, sprints, sprintDays, strikes, painMax }] newest first. */
  function weekly(rows) {
    const out = [];
    for (const [week, rs] of groupBy(rows, r => weekStart(dateOf(r)))) {
      const sp = rs.filter(r => r.variable === 'sprints');
      const pain = rs.filter(r => r.variable === 'pain').map(r => num(r.value)).filter(v => !Number.isNaN(v));
      out.push({
        week,
        sessions: new Set(rs.map(r => r.session)).size,
        sprints: sum(sp.map(r => num(r.value))),
        sprintDays: new Set(sp.map(dateOf)).size,
        strikes: sum(rs.filter(r => r.variable === 'strikes').map(r => num(r.value))),
        painMax: pain.length ? Math.max(...pain) : null,
      });
    }
    return out.sort((a, b) => (a.week < b.week ? 1 : -1));
  }

  // ---------- exports ----------

  const CSV_COLS = ['id', 'device', 'time', 'session', 'drill', 'round', 'variable', 'value', 't'];

  function csvCell(v) {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(rows) {
    return [CSV_COLS.join(',')].concat(rows.map(r => CSV_COLS.map(c => csvCell(r[c])).join(','))).join('\r\n') + '\r\n';
  }

  function toJSON(state) {
    return JSON.stringify({ app: 'drill-log', version: 1, exported: isoLocal(), drills: state.drills, rows: state.rows }, null, 1);
  }

  function mdCell(stat, type) {
    if (!stat) return '';
    if (type === 'hit/miss') {
      const n = stat.hits + stat.misses;
      return `${stat.hits}/${n} (${n ? Math.round((stat.hits / n) * 100) : 0}%)`;
    }
    if (type === 'count') return String(sum(stat.values.map(num)));
    if (type === 'note') return stat.values.join(' / ').replace(/\|/g, '/').replace(/\r?\n/g, ' ');
    return stat.values.join(', ');
  }

  function inferType(values) {
    if (values.every(v => v === 1)) return 'count';
    if (values.every(v => v === 0 || v === 1)) return 'hit/miss';
    if (values.some(v => typeof v === 'string')) return 'note';
    return 'number';
  }

  /** Markdown summary, one section per session. */
  function toMD(rows, drills, caps) {
    caps = caps || DEFAULT_CAPS;
    const defs = new Map(drills.map(d => [d.name, d]));
    const out = ['# Drill log', ''];
    const sessions = [...groupBy(rows, r => r.session)].sort((a, b) => sessionOrder(a[0], b[0]));
    if (!sessions.length) out.push('No records.', '');
    for (const [session, rs] of sessions) {
      const [date, n] = session.split('#');
      out.push(`## ${date} · session ${n || 1}`, '');
      for (const [drillName, drs] of groupBy(rs.filter(r => r.drill), r => r.drill)) {
        const def = defs.get(drillName);
        const labels = def ? def.variables.map(v => v.label) : [];
        for (const r of drs) if (!isMark(r) && !labels.includes(r.variable)) labels.push(r.variable);
        const typeOf = label => {
          const v = def && def.variables.find(x => x.label === label);
          return v ? v.type : inferType(drs.filter(r => r.variable === label).map(r => r.value));
        };
        out.push(`### ${drillName}`, '');
        if (def && def.contents) out.push(def.contents, '');
        out.push(`| Round | ${labels.join(' | ')} |`, `|---|${labels.map(() => '---').join('|')}|`);
        for (const r of roundStats(drs)) out.push(`| ${r.round} | ${labels.map(l => mdCell(r.vars[l], typeOf(l))).join(' | ')} |`);
        out.push('');
        const primary = { label: labels[0], type: typeOf(labels[0]) };
        const sc = roundScores(drs, primary);
        if (sc.length >= 2 && (primary.type === 'hit/miss' || primary.type === 'count')) {
          const best = sc.reduce((a, b) => (b.score > a.score ? b : a));
          out.push(`Round 1 vs. best (${primary.label}): ${sc[0].score} → ${best.score} (round ${best.round})`, '');
        }
      }
      const b = budget(rows, session, date, caps);
      const totals = [];
      if (rs.some(r => r.variable === 'sprints')) {
        totals.push(`- Sprints: ${sum(rs.filter(r => r.variable === 'sprints').map(r => num(r.value)))} this session · ${b.sprintsToday} of ${caps.sprintsPerDay} that day · sprint day ${b.sprintDays} of ${caps.sprintDays} that week`);
      }
      if (rs.some(r => r.variable === 'strikes')) totals.push(`- Strikes: ${b.strikesSession} of ${caps.strikesPerSession}`);
      for (const r of rs.filter(x => !x.drill && x.variable === 'pain')) totals.push(`- Pain: ${r.value}`);
      for (const r of rs.filter(x => !x.drill && x.variable === 'note')) totals.push(`- Note: ${String(r.value).replace(/\r?\n/g, ' ')}`);
      if (totals.length) out.push(...totals, '');
    }
    return out.join('\n');
  }

  /** Quantile of an ascending list, linear interpolation (same rule as Excel QUARTILE.INC). */
  function quantile(sorted, p) {
    const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  /**
   * Spreadsheet layout: one line per session × device × drill × round, one column set per variable.
   * hit/miss → hit, miss, %; count → sum; time / number / scale → median and "[max, Q3, Q1, min]"; note → text.
   * A variable with no taps in a round leaves its cells empty. Session pain and note repeat on each line of the session.
   * start / end / minutes = the round's span (see roundSpan); count ÷ minutes gives a frequency.
   * Practice differs: one line per block × button, drill = "practice.<button>", the taps in the column `count`.
   * A button of the current set with no taps in a block gets a 0 line; no rate is computed across buttons.
   */
  function toWide(rows, drills) {
    const defs = new Map(drills.map(d => [d.name, d]));
    const kind = t => (t === 'hit/miss' ? 'hm' : t === 'count' ? 'count' : t === 'note' ? 'note' : 'num');
    const r2 = v => Math.round(v * 100) / 100;
    const real = rows.filter(r => r.drill);
    const isPractice = name => !!(defs.get(name) && defs.get(name).practice);
    const byDrill = groupBy(real.filter(r => !isPractice(r.drill)), r => r.drill);
    const hasPractice = real.some(r => isPractice(r.drill));
    const kinds = new Map(); // drill + label → kind
    const groups = [], seen = new Set();
    const add = (drill, label, k) => {
      kinds.set(drill + '\u0000' + label, k);
      if (!seen.has(k + '\u0000' + label)) { seen.add(k + '\u0000' + label); groups.push({ label, kind: k }); }
    };
    for (const d of drills) if (byDrill.has(d.name)) for (const v of d.variables) add(d.name, v.label, kind(v.type));
    for (const [name, drs] of byDrill) {
      for (const [label, rs] of groupBy(drs.filter(r => !isMark(r)), r => r.variable)) {
        if (!kinds.has(name + '\u0000' + label)) add(name, label, kind(inferType(rs.map(r => r.value))));
      }
    }
    const header = ['date', 'session', 'device', 'drill', 'round', 'start', 'end', 'minutes'];
    if (hasPractice) header.push('count');
    for (const g of groups) {
      if (g.kind === 'hm') header.push(`${g.label} hit`, `${g.label} miss`, `${g.label} %`);
      else if (g.kind === 'num') header.push(`${g.label} median`, `${g.label} [max, Q3, Q1, min]`);
      else header.push(g.label);
    }
    header.push('pain', 'note');

    const sKey = r => r.session + '\u0000' + (r.device || '');
    const sessionRows = groupBy(rows.filter(r => !r.drill), sKey);
    const rounds = [...groupBy(real, r => [sKey(r), r.drill, r.round].join('\u0000')).values()];
    // unit = { u: the records of one round, drill: the name on the line, button: the practice button or null }
    const units = [];
    for (const u of rounds) {
      if (!isPractice(u[0].drill)) { units.push({ u, drill: u[0].drill, button: null }); continue; }
      const buttons = defs.get(u[0].drill).variables.map(v => v.label);
      for (const r of u) if (!isMark(r) && !buttons.includes(r.variable)) buttons.push(r.variable);
      for (const button of buttons) units.push({ u, drill: 'practice.' + button, button });
    }
    for (const [k, rs] of sessionRows) if (!real.some(r => sKey(r) === k)) units.push({ u: [{ ...rs[0], drill: '', round: '' }], drill: '', button: null });
    units.sort((a, b) => sessionOrder(a.u[0].session, b.u[0].session) || String(a.u[0].device).localeCompare(String(b.u[0].device))
      || a.drill.localeCompare(b.drill) || a.u[0].round - b.u[0].round);

    const lines = units.map(({ u, drill, button }) => {
      const f = u[0], [date, n] = f.session.split('#');
      const span = f.drill ? roundSpan(u) : { start: '', end: '', minutes: '' };
      const line = [date, n || 1, f.device || '', drill, f.round, span.start, span.end, span.minutes];
      if (hasPractice) line.push(button === null ? '' : sum(u.filter(r => r.variable === button).map(r => num(r.value))));
      for (const g of groups) {
        const mine = f.drill && button === null && kinds.get(f.drill + '\u0000' + g.label) === g.kind ? u.filter(r => r.variable === g.label) : [];
        if (g.kind === 'hm') {
          const h = mine.filter(r => r.value === 1).length, m = mine.filter(r => r.value === 0).length;
          if (h + m) line.push(h, m, Math.round((h / (h + m)) * 100)); else line.push('', '', '');
        } else if (g.kind === 'num') {
          const v = mine.map(r => num(r.value)).filter(x => !Number.isNaN(x)).sort((a, b) => a - b);
          if (v.length) line.push(r2(quantile(v, 0.5)), `[${[v[v.length - 1], quantile(v, 0.75), quantile(v, 0.25), v[0]].map(r2).join(', ')}]`);
          else line.push('', '');
        } else if (g.kind === 'count') line.push(mine.length ? sum(mine.map(r => num(r.value))) : '');
        else line.push(mine.map(r => String(r.value).replace(/\r?\n/g, ' ')).join(' / '));
      }
      const sr = sessionRows.get(sKey(f)) || [];
      line.push(sr.filter(r => r.variable === 'pain').map(r => r.value).join(', '));
      line.push(sr.filter(r => r.variable === 'note').map(r => String(r.value).replace(/\r?\n/g, ' ')).join(' / '));
      return line;
    });
    return [header].concat(lines).map(l => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /** Merge imported drills and rows into the state. Rows dedupe by id; a drill with the same name is replaced when the import is newer. */
  function merge(state, incoming) {
    if (!incoming || !Array.isArray(incoming.rows)) throw new Error('not a Drill Log json file');
    const ids = new Set(state.rows.map(r => r.id));
    const newRows = incoming.rows.filter(r => r && r.id && r.session && r.time && !ids.has(r.id));
    const changedDrills = [];
    for (const d of incoming.drills || []) {
      if (!d || !d.name || !Array.isArray(d.variables)) continue;
      const mine = state.drills.find(x => x.name === d.name);
      if (!mine || (d.updated || '') > (mine.updated || '')) changedDrills.push(d);
    }
    return { newRows, changedDrills };
  }

  const Core = {
    DEFAULT_CAPS, detectDelim, splitLine, parseDrills, drillToLine, varToText, setupToText,
    isoLocal, weekStart, budget, roundStats, roundScores, metricsFor, sessionMetric, trend, weekly,
    toCSV, toWide, toJSON, toMD, merge, sessionOrder, MARK_START, MARK_END, isMark, roundSpan,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.Core = Core;
})(typeof self !== 'undefined' ? self : this);
