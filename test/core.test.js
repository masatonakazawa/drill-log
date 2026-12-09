// Run: node test/core.test.js
const assert = require('assert');
const C = require('../core.js');

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok  ' + name); };

const PIPE = `name | contents | variables | setup
Wall two-touch | Pass to wall, cue while the ball returns | gate:hit/miss; calls:count; sprints:count | 30s; cues=left/right; gap=2-5s
Baseline 10 m sprint | Filmed | time10m:number; sprints:count | stopwatch
Pain check | end of session | pain:scale 0-3; memo:note`;

test('pipe: header skipped, 3 drills, commas kept inside contents', () => {
  const { drills, errors, delim } = C.parseDrills(PIPE);
  assert.strictEqual(delim, '|');
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(drills.length, 3);
  assert.strictEqual(drills[0].contents, 'Pass to wall, cue while the ball returns');
  assert.deepStrictEqual(drills[0].variables.map(v => v.type), ['hit/miss', 'count', 'count']);
  assert.deepStrictEqual(drills[0].setup, { timer: { mode: 'countdown', seconds: 30 }, cues: ['left', 'right'], gap: [2, 5] });
  assert.deepStrictEqual(drills[2].variables[0], { label: 'pain', type: 'scale', min: 0, max: 3 });
  assert.strictEqual(drills[2].setup.timer.mode, 'stopwatch');
});

test('tab and comma (quoted field) parse to the same drill', () => {
  const tab = 'Scan rep\tPass, look, name\tnamed:hit/miss\t30s';
  const comma = 'Scan rep,"Pass, look, name",named:hit/miss,30s';
  const a = C.parseDrills(tab), b = C.parseDrills(comma);
  assert.strictEqual(a.delim, '\t');
  assert.strictEqual(b.delim, ',');
  assert.deepStrictEqual(a.drills, b.drills);
  assert.strictEqual(a.drills[0].contents, 'Pass, look, name');
});

test('errors carry line numbers; good lines still load', () => {
  const { drills, errors } = C.parseDrills('A | x | reps:count\nB | x | reps:wrong\nC | x\nD | x | r:count | 30q\nA | y | z:count');
  assert.deepStrictEqual(drills.map(d => d.name), ['A']);
  assert.deepStrictEqual(errors.map(e => e.line), [2, 3, 4, 5]);
});

test('drillToLine round-trips', () => {
  const { drills } = C.parseDrills(PIPE);
  const again = C.parseDrills(drills.map(C.drillToLine).join('\n')).drills;
  assert.deepStrictEqual(again, drills);
});

test('minutes and plain seconds in setup', () => {
  const d = C.parseDrills('A | x | r:count | 2m\nB | x | r:count | 45').drills;
  assert.strictEqual(d[0].setup.timer.seconds, 120);
  assert.strictEqual(d[1].setup.timer.seconds, 45);
});

test('weekStart = Monday', () => {
  assert.strictEqual(C.weekStart('2026-12-08'), '2026-12-07'); // Tuesday
  assert.strictEqual(C.weekStart('2026-12-13'), '2026-12-07'); // Sunday
  assert.strictEqual(C.weekStart('2026-12-14'), '2026-12-14'); // Monday
});

let id = 0;
const row = (date, sess, drill, round, variable, value, t = 1) =>
  ({ id: 'r' + ++id, device: 'ipad', time: `${date}T16:00:00-08:00`, session: `${date}#${sess}`, drill, round, variable, value, t });

const gate = { label: 'gate', type: 'hit/miss' };
const rows = [];
// session 1: round 1 = 2 hits 2 misses, round 2 = 4 hits 1 miss
[1, 1, 0, 0].forEach(v => rows.push(row('2026-12-08', 1, 'Wall two-touch', 1, 'gate', v)));
[1, 1, 1, 1, 0].forEach(v => rows.push(row('2026-12-08', 1, 'Wall two-touch', 2, 'gate', v)));
for (let i = 0; i < 8; i++) rows.push(row('2026-12-08', 1, 'Wall two-touch', 1, 'sprints', 1));
rows.push(row('2026-12-08', 1, '', 0, 'pain', 1), row('2026-12-08', 1, '', 0, 'note', 'felt fine'));
// session on another day, same week
[1, 1, 1].forEach(v => rows.push(row('2026-12-10', 1, 'Wall two-touch', 1, 'gate', v)));
rows.push(row('2026-12-10', 1, 'Wall two-touch', 1, 'sprints', 1));
rows.push(row('2026-12-12', 1, 'Wall two-touch', 1, 'sprints', 1));

test('session metrics: rate, best round, round 1', () => {
  const s1 = rows.filter(r => r.session === '2026-12-08#1' && r.drill === 'Wall two-touch');
  assert.strictEqual(C.sessionMetric(s1, gate, 'rate'), 66.7);
  assert.strictEqual(C.sessionMetric(s1, gate, 'best'), 4);
  assert.strictEqual(C.sessionMetric(s1, gate, 'r1'), 2);
  assert.strictEqual(C.sessionMetric(s1, { label: 'sprints', type: 'count' }, 'total'), 8);
  assert.strictEqual(C.sessionMetric(s1, { label: 'nothing', type: 'count' }, 'total'), null);
});

test('trend: one point per session, in order', () => {
  const t = C.trend(rows, { name: 'Wall two-touch' }, gate, 'rate');
  assert.deepStrictEqual(t.map(p => [p.session, p.value]), [['2026-12-08#1', 66.7], ['2026-12-10#1', 100]]);
});

test('budget: day cap and third sprint day warn', () => {
  const b1 = C.budget(rows.filter(r => r.time < '2026-12-09'), '2026-12-08#1', '2026-12-08');
  assert.strictEqual(b1.sprintsToday, 8);
  assert.strictEqual(b1.warnings.length, 1);
  const b3 = C.budget(rows, '2026-12-12#1', '2026-12-12');
  assert.strictEqual(b3.sprintDays, 3);
  assert.ok(b3.warnings.some(w => /Sprint day 3/.test(w)));
  const next = C.budget(rows, '2026-12-14#1', '2026-12-14');
  assert.strictEqual(next.sprintsWeek, 0);
  assert.deepStrictEqual(next.warnings, []);
});

test('weekly table', () => {
  const w = C.weekly(rows);
  assert.strictEqual(w.length, 1);
  assert.deepStrictEqual(w[0], { week: '2026-12-07', sessions: 3, sprints: 10, sprintDays: 3, strikes: 0, painMax: 1 });
});

test('csv: header, quoting, one line per row', () => {
  const csv = C.toCSV([{ ...rows[0], variable: 'memo', value: 'a, "b"' }]);
  const lines = csv.trim().split('\r\n');
  assert.strictEqual(lines[0], 'id,device,time,session,drill,round,variable,value,t');
  assert.ok(lines[1].endsWith(',memo,"a, ""b""",1'));
});

test('md: round table, round 1 vs best, totals', () => {
  const md = C.toMD(rows, C.parseDrills(PIPE).drills);
  assert.ok(md.includes('## 2026-12-08 · session 1'));
  assert.ok(md.includes('| 1 | 2/4 (50%) |  | 8 |'));
  assert.ok(md.includes('| 2 | 4/5 (80%) |  |  |'));
  assert.ok(md.includes('Round 1 vs. best (gate): 2 → 4 (round 2)'));
  assert.ok(md.includes('- Sprints: 8 this session · 8 of 8 that day'));
  assert.ok(md.includes('- Pain: 1'));
  assert.ok(md.includes('- Note: felt fine'));
});

test('json export → merge: no duplicates, new rows only', () => {
  const state = { drills: C.parseDrills(PIPE).drills, rows: rows.slice(0, 5) };
  const incoming = JSON.parse(C.toJSON({ drills: state.drills, rows }));
  const m = C.merge(state, incoming);
  assert.strictEqual(m.newRows.length, rows.length - 5);
  assert.strictEqual(m.changedDrills.length, 0);
  assert.throws(() => C.merge(state, { hello: 1 }));
});

test('wide table: one line per round, empty cells, quartiles, session pain', () => {
  const drills = C.parseDrills(PIPE).drills;
  const mk = (drill, round, variable, value, session = '2026-12-09#1') => ({ id: Math.random(), device: 'ipad', time: '2026-12-09T10:00:00+00:00', session, drill, round, variable, value, t: null });
  const rs = [
    mk('Wall two-touch', 1, 'gate', 1), mk('Wall two-touch', 1, 'gate', 1), mk('Wall two-touch', 1, 'gate', 0), mk('Wall two-touch', 1, 'calls', 1), mk('Wall two-touch', 1, 'calls', 1),
    mk('Wall two-touch', 2, 'gate', 0),
    ...[2.0, 2.2, 2.4, 2.6, 3.0].map(v => mk('Baseline 10 m sprint', 1, 'time10m', v)),
    mk('Old drill', 1, 'carry', 1),
    mk('', 0, 'pain', 1), mk('', 0, 'note', 'tired, late'),
    mk('', 0, 'pain', 2, '2026-12-10#1'),
  ];
  const lines = C.toWide(rs, drills).trim().split('\r\n');
  assert.strictEqual(lines[0], 'date,session,device,drill,round,start,end,minutes,gate hit,gate miss,gate %,calls,sprints,time10m median,"time10m [max, Q3, Q1, min]",carry,pain,note');
  assert.strictEqual(lines.length, 6);
  assert.strictEqual(lines[1], '2026-12-09,1,ipad,Baseline 10 m sprint,1,10:00:00,10:00:00,0,,,,,,2.4,"[3, 2.6, 2.2, 2]",,1,"tired, late"');
  assert.strictEqual(lines[2], '2026-12-09,1,ipad,Old drill,1,10:00:00,10:00:00,0,,,,,,,,1,1,"tired, late"');
  assert.strictEqual(lines[3], '2026-12-09,1,ipad,Wall two-touch,1,10:00:00,10:00:00,0,2,1,67,2,,,,,1,"tired, late"');
  assert.strictEqual(lines[4], '2026-12-09,1,ipad,Wall two-touch,2,10:00:00,10:00:00,0,0,1,0,,,,,,1,"tired, late"');
  assert.strictEqual(lines[5], '2026-12-10,1,ipad,,,,,,,,,,,,,,2,');
});

test('round span: practice markers, stopwatch start, markers stay out of stats', () => {
  const mk = (time, round, variable, value, t = null, drill = 'Practice') => ({ id: Math.random(), device: 'ipad', time, session: '2026-12-09#1', drill, round, variable, value, t });
  const rs = [
    mk('2026-12-09T16:00:00-08:00', 1, C.MARK_START, null),
    mk('2026-12-09T16:05:00-08:00', 1, 'glue', 1), mk('2026-12-09T16:20:00-08:00', 1, 'glue', 1), mk('2026-12-09T16:21:00-08:00', 1, 'bounce', 1),
    mk('2026-12-09T16:30:00-08:00', 1, C.MARK_END, null),
    mk('2026-12-09T16:40:00-08:00', 2, C.MARK_START, null), mk('2026-12-09T16:52:30-08:00', 2, 'glue', 1), // no END → the last tap ends the block
    mk('2026-12-09T17:00:10-08:00', 1, 'gate', 1, 10, 'Wall two-touch'), mk('2026-12-09T17:00:30-08:00', 1, 'gate', 0, 30, 'Wall two-touch'),
  ];
  assert.deepStrictEqual(C.roundSpan(rs.slice(0, 5)), { start: '16:00:00', end: '16:30:00', minutes: 30 });
  assert.deepStrictEqual(C.roundSpan(rs.slice(5, 7)), { start: '16:40:00', end: '16:52:30', minutes: 12.5 });
  assert.deepStrictEqual(C.roundSpan(rs.slice(7)), { start: '17:00:00', end: '17:00:30', minutes: 0.5 });
  // practice: one line per block × button, 0 lines for untapped buttons of the set, a retired button (old) only where tapped
  const practice = { name: 'Practice', practice: true, variables: [{ label: 'glue', type: 'count' }, { label: 'bounce', type: 'count' }] };
  rs.push(mk('2026-12-09T16:45:00-08:00', 2, 'old', 1));
  assert.deepStrictEqual(C.toWide(rs, [practice]).trim().split('\r\n'), [
    'date,session,device,drill,round,start,end,minutes,count,gate hit,gate miss,gate %,pain,note',
    '2026-12-09,1,ipad,practice.bounce,1,16:00:00,16:30:00,30,1,,,,,',
    '2026-12-09,1,ipad,practice.bounce,2,16:40:00,16:52:30,12.5,0,,,,,',
    '2026-12-09,1,ipad,practice.glue,1,16:00:00,16:30:00,30,2,,,,,',
    '2026-12-09,1,ipad,practice.glue,2,16:40:00,16:52:30,12.5,1,,,,,',
    '2026-12-09,1,ipad,practice.old,2,16:40:00,16:52:30,12.5,1,,,,,',
    '2026-12-09,1,ipad,Wall two-touch,1,17:00:00,17:00:30,0.5,,1,1,50,,',
  ]);
  rs.pop();
  assert.deepStrictEqual(C.roundStats(rs.slice(0, 7)).map(r => Object.keys(r.vars)), [['glue', 'bounce'], ['glue']]);
  assert.ok(!C.toMD(rs, [practice]).includes('@start'));
});

console.log(`\n${n} tests passed`);
