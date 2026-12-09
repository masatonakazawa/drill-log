/* Drill Log UI. Data stays on this device (IndexedDB); export = backup. */
(function () {
  'use strict';
  const C = self.Core;
  const $ = (s, el) => (el || document).querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const view = $('#view'), modal = $('#modal');

  const SAMPLE = [
    'Wall two-touch | Pass to wall, cue while the ball returns, first touch through the called gate | gate:hit/miss; calls:count; sprints:count | 30s; cues=left/right; gap=2-5s',
    'Recovery start | Face the wall, toss over own head, turn, sprint, control before the second bounce | control:hit/miss; sprints:count | stopwatch',
    'Ball in behind | Server sends the ball past the player; turn, win the ball, pass into the mini gate within 5 s | gate:hit/miss; sprints:count | 5s',
    'Scan rep | Pass to wall, look over shoulder, name the called cone colour before the ball returns | named:hit/miss; calls:count | 30s; cues=red/blue/yellow/green; gap=3-6s',
    'Baseline 10 m sprint | Hand-timed: START on the first move, take time at the 10 m line | time10m:time; sprints:count | stopwatch',
  ].join('\n');

  // ---------- storage ----------
  const DB = {
    db: null,
    open() {
      return new Promise((res, rej) => {
        const r = indexedDB.open('drill-log', 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore('rows', { keyPath: 'id' });
          d.createObjectStore('drills', { keyPath: 'name' });
          d.createObjectStore('meta');
        };
        r.onsuccess = () => { DB.db = r.result; res(); };
        r.onerror = () => rej(r.error);
      });
    },
    tx(store, mode, fn) {
      if (!DB.db) return Promise.resolve(undefined);
      return new Promise((res, rej) => {
        const t = DB.db.transaction(store, mode);
        const out = fn(t.objectStore(store));
        t.oncomplete = () => res(out && out.result);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      }).catch(e => { S.storageError = String(e && e.message || e); });
    },
    all: store => DB.tx(store, 'readonly', s => s.getAll()),
    get: (store, key) => DB.tx(store, 'readonly', s => s.get(key)),
    put: (store, val, key) => DB.tx(store, 'readwrite', s => (key === undefined ? s.put(val) : s.put(val, key))),
    putMany: (store, vals) => DB.tx(store, 'readwrite', s => { vals.forEach(v => s.put(v)); }),
    del: (store, key) => DB.tx(store, 'readwrite', s => s.delete(key)),
    delMany: (store, keys) => DB.tx(store, 'readwrite', s => { keys.forEach(k => s.delete(k)); }),
  };

  const S = { drills: [], rows: [], meta: { device: '', caps: { ...C.DEFAULT_CAPS }, session: null, lastExport: null }, storageError: null, persisted: null };
  const ui = { tab: 'record', drill: null, round: 1, undo: [], flash: null, tr: {}, drillText: '', drillMsg: null, dataMsg: null, confirmDel: null, pEdit: false, pLabels: [], pulse: null };
  const timer = { running: false, start: null, elapsed: 0, done: false, lastBeep: null, iv: null, cueTo: null, cue: '' };

  const saveMeta = () => DB.put('meta', S.meta, 'meta');
  const today = () => C.isoLocal().slice(0, 10);
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
  const activeDrills = () => S.drills.filter(d => !d.archived && !d.practice);
  // Practice mode = one stored drill (flag practice) whose variables are all counts; rows reuse the drill row format.
  const practiceDrill = () => S.drills.find(d => d.practice);

  function guessDevice() {
    const ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iphone';
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ipad';
    return 'desktop'; // rule: no name and not an iPhone / iPad = the desktop
  }

  // ---------- session ----------
  function ensureSession() {
    const t = today();
    if (S.meta.session && S.meta.session.date === t) return S.meta.session.id;
    let n = 0;
    for (const r of S.rows) if (r.session.startsWith(t + '#')) n = Math.max(n, +r.session.split('#')[1] || 0);
    S.meta.session = { id: `${t}#${n + 1}`, date: t };
    saveMeta();
    return S.meta.session.id;
  }
  const sessionId = () => (S.meta.session && S.meta.session.date === today() ? S.meta.session.id : null);
  const rowsHere = () => { const s = sessionId(); return S.rows.filter(r => r.session === s && r.drill === ui.drill.name); };

  // A stopwatch drill with a `time` variable records on STOP: the first time variable takes the clock value.
  const stopVar = d => (d && d.setup.timer.mode === 'stopwatch' && d.variables.find(v => v.type === 'time')) || null;
  const sprintVar = d => d.variables.find(v => v.type === 'count' && v.label.toLowerCase() === 'sprints') || null;
  const lastUndo = () => { const id = [].concat(ui.undo[ui.undo.length - 1] || [])[0]; return id ? S.rows.find(r => r.id === id) || null : null; };

  // Practice block = the stretch between a START and an END press; each block is one round (→ one spreadsheet line).
  // The open block is read from the records, so a reload or a visit to another screen keeps the block running.
  function openBlock() {
    const p = practiceDrill(), s = sessionId();
    if (!p || !s) return null;
    const rs = S.rows.filter(r => r.session === s && r.drill === p.name);
    const start = rs.filter(r => r.variable === C.MARK_START).sort((a, b) => b.round - a.round)[0];
    return start && !rs.some(r => r.round === start.round && r.variable === C.MARK_END) ? start : null;
  }
  const practiceRound = () => { const ob = openBlock(); return ob ? ob.round : Math.max(1, ...rowsHere().map(r => r.round)); };
  const markName = r => (r.variable === C.MARK_START ? 'START' : r.variable === C.MARK_END ? 'END' : r.variable);
  const mmss = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  setInterval(() => { const el = $('#pclock'); if (el) el.textContent = mmss(Date.now() - +el.dataset.t0); }, 1000);

  function addRow(drill, round, variable, value, t) {
    const row = { id: uid(), device: S.meta.device, time: C.isoLocal(), session: ensureSession(), drill, round, variable, value, t };
    S.rows.push(row);
    DB.put('rows', row);
    return row;
  }

  // ---------- sound ----------
  let actx = null;
  function initAudio() {
    try {
      if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      if (window.speechSynthesis) speechSynthesis.speak(new SpeechSynthesisUtterance(' ')); // unlocks speech on iOS
    } catch (e) { /* no sound */ }
  }
  function beep(freq, ms) {
    if (!actx) return;
    try {
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = freq; o.connect(g); g.connect(actx.destination);
      const t0 = actx.currentTime;
      g.gain.setValueAtTime(0.6, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + ms / 1000);
      o.start(t0); o.stop(t0 + ms / 1000);
    } catch (e) { /* no sound */ }
  }
  function speak(text) {
    try {
      if (!window.speechSynthesis) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.1; u.volume = 1;
      speechSynthesis.speak(u);
    } catch (e) { /* no speech */ }
  }

  let wake = null;
  async function wakeOn() {
    try { if (navigator.wakeLock && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen'); } catch (e) { /* unsupported */ }
  }
  function wakeOff() { try { if (wake) wake.release(); } catch (e) { /* ignore */ } wake = null; }
  document.addEventListener('visibilitychange', () => { if (ui.drill && document.visibilityState === 'visible') wakeOn(); });

  // ---------- timer ----------
  const fmt = ms => {
    const t = Math.max(0, ms), m = Math.floor(t / 60000), s = Math.floor((t % 60000) / 1000), d = Math.floor((t % 1000) / 100);
    return `${m}:${String(s).padStart(2, '0')}.${d}`;
  };
  const elapsedNow = () => (timer.running ? Date.now() - timer.start : timer.elapsed);
  // Clock value in seconds (0.1 s) for a record's t: the running clock, or the stopped value after STOP; null before the first START.
  const stamp = () => (timer.start ? Math.round(elapsedNow() / 100) / 10 : null);
  function clockText() {
    const tm = ui.drill.setup.timer;
    return tm.mode === 'countdown' ? fmt(tm.seconds * 1000 - elapsedNow() + (timer.running ? 99 : 0)) : fmt(elapsedNow());
  }
  function timerStart() {
    initAudio();
    // STOP-recorded drills keep one round, so every sprint lands on one spreadsheet line (median + quartiles).
    if (!stopVar(ui.drill) && rowsHere().some(r => r.round === ui.round)) ui.round++;
    Object.assign(timer, { running: true, start: Date.now(), elapsed: 0, done: false, lastBeep: null, cue: '' });
    clearInterval(timer.iv);
    timer.iv = setInterval(tick, 50);
    scheduleCue();
    render();
  }
  function timerStop(finished) {
    if (timer.running) timer.elapsed = finished ? ui.drill.setup.timer.seconds * 1000 : Date.now() - timer.start;
    timer.running = false;
    timer.done = !!finished;
    clearInterval(timer.iv);
    clearTimeout(timer.cueTo);
    try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) { /* ignore */ }
  }
  function timerReset() { timerStop(false); Object.assign(timer, { start: null, elapsed: 0, done: false, cue: '' }); }
  function tick() {
    if (!timer.running || !ui.drill) return;
    const tm = ui.drill.setup.timer;
    if (tm.mode === 'countdown') {
      const rem = tm.seconds * 1000 - (Date.now() - timer.start);
      if (rem <= 0) { beep(1320, 700); timerStop(true); render(); return; }
      const left = Math.ceil(rem / 1000);
      if (left <= 3 && left !== timer.lastBeep && tm.seconds > 3) { timer.lastBeep = left; beep(880, 120); }
    }
    const el = $('#clock');
    if (el) el.textContent = clockText();
  }
  function scheduleCue() {
    const { cues, gap } = ui.drill.setup;
    if (!cues.length) return;
    const wait = (gap[0] + Math.random() * (gap[1] - gap[0])) * 1000;
    timer.cueTo = setTimeout(() => {
      if (!timer.running) return;
      timer.cue = cues[Math.floor(Math.random() * cues.length)];
      speak(timer.cue);
      const el = $('#cue');
      if (el) { el.textContent = timer.cue; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
      scheduleCue();
    }, wait);
  }

  // ---------- views ----------
  function render() {
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.tab));
    $('#tabs').hidden = ui.tab === 'record' && (!!ui.drill || ui.pEdit);
    const keep = view.scrollTop;
    const record = ui.pEdit ? viewPracticeEdit : !ui.drill ? viewHome : ui.drill.practice ? viewPractice : viewRecord;
    view.classList.toggle('fill', ui.tab === 'record' && record === viewPractice);
    view.innerHTML = ({ record, drills: viewDrills, trends: viewTrends, data: viewData })[ui.tab]();
    view.scrollTop = keep;
    if (ui.tab === 'trends') drawTip();
  }

  function budgetLine(b) {
    const c = S.meta.caps;
    return `Sprints today ${b.sprintsToday}/${c.sprintsPerDay} · sprint days this week ${b.sprintDays}/${c.sprintDays} · strikes this week ${b.strikesWeek}`;
  }

  function viewHome() {
    const s = sessionId();
    const drills = activeDrills();
    const b = C.budget(S.rows, s, today(), S.meta.caps);
    let h = '<h1>Record</h1>';
    if (S.storageError) h += `<div class="banner err">Storage problem: ${esc(S.storageError)}. Records may not survive a reload → export now.</div>`;
    h += s
      ? `<div class="card"><div class="row"><div class="grow"><div class="name">Session ${esc(s.replace('#', ' · #'))}</div><div class="sub">${esc(budgetLine(b))}</div></div><button class="btn" data-act="end">End session</button></div></div>`
      : `<p class="sub">Tap a drill → a session starts. ${esc(budgetLine(b))}</p>`;
    const p = practiceDrill();
    const pn = s && p ? S.rows.filter(r => r.session === s && r.drill === p.name && !C.isMark(r)).length : 0;
    h += `<button class="card practice-card" data-act="practice"><div class="name">Practice</div><div class="sub">${p ? esc(p.variables.map(v => v.label).join(' · ')) : 'Set up 3 to 6 action buttons → tap to count each action.'}</div>${pn ? `<div class="sub muted">${pn} taps this session</div>` : ''}</button>`;
    if (!drills.length) return h + '<div class="card">No drills yet. Open <b>Drills</b> and paste a drill line, or load the samples there.</div>';
    for (const d of drills) {
      const n = s ? S.rows.filter(r => r.session === s && r.drill === d.name).length : 0;
      h += `<button class="card" data-act="open" data-name="${esc(d.name)}"><div class="name">${esc(d.name)}</div><div class="sub">${esc(d.contents)}</div><div class="sub muted">${esc(C.setupToText(d.setup))}${n ? ` · ${n} taps this session` : ''}</div></button>`;
    }
    return h;
  }

  function viewRecord() {
    const d = ui.drill, here = rowsHere(), round = here.filter(r => r.round === ui.round);
    const st = {};
    for (const r of round) { const x = st[r.variable] || (st[r.variable] = { n: 0, hits: 0, misses: 0, sum: 0, last: null, values: [] }); x.n++; x.last = r.value; x.values.push(r.value); if (r.value === 1) x.hits++; if (r.value === 0) x.misses++; if (typeof r.value === 'number') x.sum += r.value; }
    const b = C.budget(S.rows, sessionId(), today(), S.meta.caps);
    const primary = d.variables[0];
    let subline = `round ${ui.round}`;
    if (primary.type === 'hit/miss' || primary.type === 'count') {
      const sc = C.roundScores(here, primary).filter(x => x.round < ui.round || round.length);
      if (sc.length) subline += ` · best ${Math.max(...sc.map(x => x.score))} · round ${sc[0].round}: ${sc[0].score} (${esc(primary.label)})`;
    }
    const tm = d.setup.timer;
    let h = `<div class="rec-head"><button class="btn" data-act="back">‹ Drills</button><h1>${esc(d.name)}</h1></div><p class="sub">${esc(d.contents)}</p>`;
    h += `<div class="clockbox"><div id="clock" class="${timer.done ? 'done' : ''}">${clockText()}</div><div class="sub">${subline}${tm.mode === 'countdown' ? ` · ${tm.seconds} s countdown` : ' · stopwatch'}</div>`;
    h += `<button class="btn primary" data-act="${timer.running ? 'stop' : 'start'}">${timer.running ? (stopVar(d) ? 'STOP · save time' : 'STOP') : timer.start ? (stopVar(d) ? 'START next' : 'START next round') : 'START'}</button>`;
    if (d.setup.cues.length) h += `<div id="cue">${esc(timer.cue)}</div>`;
    h += '</div>';
    for (const w of b.warnings) h += `<div class="banner">${esc(w)}</div>`;
    if (ui.flash) h += `<div class="banner">${esc(ui.flash)}</div>`;
    h += '<div class="pad">';
    d.variables.forEach((v, i) => {
      const x = st[v.label] || { n: 0, hits: 0, misses: 0, sum: 0, last: null, values: [] };
      const L = esc(v.label);
      if (v.type === 'hit/miss') {
        h += `<button class="tap hit" data-act="tap" data-i="${i}" data-v="1">${L} HIT<span class="n">${x.hits}</span></button>`;
        h += `<button class="tap miss" data-act="tap" data-i="${i}" data-v="0">${L} MISS<span class="n">${x.misses}</span></button>`;
      } else if (v.type === 'count') {
        const lab = v.label.toLowerCase();
        let s = '', warn = false;
        if (lab === 'sprints') { s = `today ${b.sprintsToday}/${S.meta.caps.sprintsPerDay}`; warn = b.sprintsToday >= S.meta.caps.sprintsPerDay; }
        if (lab === 'sprints' && stopVar(d)) s += ' · STOP adds 1';
        if (lab === 'strikes') { s = `session ${b.strikesSession}/${S.meta.caps.strikesPerSession}`; warn = b.strikesSession >= S.meta.caps.strikesPerSession; }
        h += `<button class="tap${warn ? ' warn' : ''}" data-act="tap" data-i="${i}" data-v="1">${L} +1<span class="n">${x.sum}</span>${s ? `<span class="s">${s}</span>` : ''}</button>`;
      } else if (v.type === 'time' && v === stopVar(d)) {
        h += `<div class="field wide"><div class="lab">${L} <span class="sub">STOP saves the time</span></div><div>${x.values.length ? esc(x.values.map(n => n + ' s').join(', ')) : '–'}</div></div>`;
      } else if (v.type === 'time') {
        h += `<button class="tap" data-act="time" data-i="${i}">${L}: take time<span class="s">${x.values.length ? esc(x.values.map(n => n + ' s').join(', ')) : 'saves the stopwatch value'}</span></button>`;
      } else if (v.type === 'scale') {
        let btns = '';
        for (let n = v.min; n <= v.max; n++) btns += `<button data-act="tap" data-i="${i}" data-v="${n}" class="${x.last === n ? 'on' : ''}">${n}</button>`;
        h += `<div class="field wide"><div class="lab">${L}</div><div class="scale">${btns}</div></div>`;
      } else if (v.type === 'number') {
        h += `<div class="field wide"><div class="lab">${L}${x.values.length ? ` <span class="sub">saved: ${esc(x.values.join(', '))}</span>` : ''}</div><div class="row"><input class="grow" type="number" inputmode="decimal" step="any" id="in${i}" placeholder="number"><button class="btn" data-act="num" data-i="${i}">Save</button></div></div>`;
      } else {
        h += `<div class="field wide"><div class="lab">${L}${x.values.length ? ` <span class="sub">saved: ${esc(x.values.join(' / '))}</span>` : ''}</div><div class="row"><input class="grow" type="text" id="in${i}" placeholder="note"><button class="btn" data-act="note" data-i="${i}">Save</button></div></div>`;
      }
    });
    h += '</div>';
    const last = lastUndo();
    h += `<div class="rec-foot"><button class="btn" data-act="undo" ${last ? '' : 'disabled'}>Undo${last ? ` last: ${esc(last.variable)} ${esc(describe(last))}` : ''}</button>${resetBtn(here.length)}<button class="btn" data-act="end">End session</button></div>`;
    return h;
  }

  const resetBtn = n => `<button class="btn danger" data-act="reset" ${n ? '' : 'disabled'}>${ui.confirmDel === 'reset' ? `Tap again → delete ${n} record${n === 1 ? '' : 's'}` : 'Reset'}</button>`;

  function viewPractice() {
    const d = ui.drill, all = rowsHere(), here = all.filter(r => !C.isMark(r)), n = d.variables.length;
    const ob = openBlock(), block = all.filter(r => r.round === ui.round), taps = block.filter(r => !C.isMark(r));
    const b = C.budget(S.rows, sessionId(), today(), S.meta.caps);
    let h = '<div class="practice"><div class="rec-head"><button class="btn" data-act="back">‹ Back</button><h1>Practice</h1><button class="btn" data-act="practiceEdit">Edit buttons</button></div>';
    let line;
    if (ob) line = `Block ${ob.round} · started ${esc(ob.time.slice(11, 16))} · <span id="pclock" data-t0="${Date.parse(ob.time)}">${mmss(Date.now() - Date.parse(ob.time))}</span>`;
    else if (block.some(r => r.variable === C.MARK_END)) { const sp = C.roundSpan(block); line = `Block ${ui.round} ended · ${esc(sp.start.slice(0, 5))} → ${esc(sp.end.slice(0, 5))} · ${sp.minutes} min`; }
    else line = 'Press START when you begin to watch.';
    h += `<div class="clockbox"><div class="sub">${line} · ${here.length} action${here.length === 1 ? '' : 's'} this session</div><button class="btn primary" data-act="${ob ? 'pEnd' : 'pStart'}">${ob ? 'END block' : all.length ? 'START next block' : 'START'}</button></div>`;
    for (const w of b.warnings) h += `<div class="banner">${esc(w)}</div>`;
    if (ui.flash) h += `<div class="banner">${esc(ui.flash)}</div>`;
    h += `<div class="pad${n === 3 ? ' one' : ''}">`;
    d.variables.forEach((v, i) => {
      const c = taps.filter(r => r.variable === v.label).length;
      const cap = v.label === 'sprints' ? `<span class="s">today ${b.sprintsToday}/${S.meta.caps.sprintsPerDay}</span>` : '';
      const cls = (i === ui.pulse ? ' pulse' : '') + (n > 3 && n % 2 && i === n - 1 ? ' wide' : '') + (cap && b.sprintsToday >= S.meta.caps.sprintsPerDay ? ' warn' : '');
      h += `<button class="tap c${i % 6}${cls}" data-act="tap" data-i="${i}" data-v="1" ${ob ? '' : 'disabled'}>${esc(v.label)}<span class="n">${c}</span>${cap}</button>`;
    });
    h += '</div>';
    const last = lastUndo();
    h += `<div class="rec-foot"><button class="btn" data-act="undo" ${last ? '' : 'disabled'}>Undo${last ? ` last: ${esc(markName(last))}` : ''}</button>${resetBtn(all.length)}<button class="btn" data-act="end">End session</button></div></div>`;
    ui.pulse = null;
    return h;
  }

  function viewPracticeEdit() {
    const eg = ['e.g. carry', 'e.g. decide', 'e.g. defend', 'optional', 'optional', 'optional'];
    let h = '<h1>Practice buttons</h1><p class="sub">Name 3 to 6 actions. Each name becomes one count button.</p>';
    if (ui.flash) h += `<div class="banner">${esc(ui.flash)}</div>`;
    for (let i = 0; i < 6; i++) h += `<input type="text" class="plab" id="pl${i}" maxlength="16" placeholder="${eg[i]}" value="${esc(ui.pLabels[i] || '')}" autocapitalize="off" autocorrect="off" aria-label="Button ${i + 1}">`;
    h += '<div class="row" style="margin-top:12px"><button class="btn primary grow" data-act="practiceSave">Save</button><button class="btn" data-act="practiceCancel">Cancel</button></div>';
    h += '<p class="sub">A button named <code>sprints</code> counts against the sprint caps. A renamed button starts a new count; earlier records stay in exports.</p>';
    return h;
  }

  function describe(row) {
    const v = ui.drill && ui.drill.variables.find(x => x.label === row.variable);
    if (v && v.type === 'hit/miss') return row.value === 1 ? 'HIT' : 'MISS';
    if (v && v.type === 'count') return '+1';
    return String(row.value).slice(0, 20);
  }

  function viewDrills() {
    let h = '<h1>Drills</h1>';
    h += '<label for="dtext">Paste drill lines (tab, pipe or comma between columns)</label>';
    h += `<textarea id="dtext" spellcheck="false" autocapitalize="off" autocorrect="off" placeholder="name | contents | variables | setup">${esc(ui.drillText)}</textarea>`;
    h += '<div class="row" style="margin-top:8px"><button class="btn primary" data-act="saveDrills">Save drills</button><button class="btn" data-act="sample">Load samples into the box</button></div>';
    if (ui.drillMsg) h += ui.drillMsg;
    h += '<details><summary>Format</summary><div class="card sub">One line per drill: <code>name | contents | variables | setup</code><br>Variables: <code>label:type</code> pairs split by <code>;</code>. Types: <code>count</code> (+1 button) · <code>hit/miss</code> (two buttons) · <code>time</code> (takes the stopwatch value) · <code>number</code> (keypad) · <code>scale 0-3</code> · <code>note</code>.<br>Setup (optional): <code>30s</code> countdown or <code>stopwatch</code>; <code>cues=left/right</code>; <code>gap=2-5s</code>.<br>Labels <code>sprints</code> and <code>strikes</code> count against the weekly budgets. A line with an existing name replaces that drill. Comma mode: put quotes around a field that contains a comma.</div></details>';
    h += '<h2>Saved drills</h2>';
    const drills = activeDrills();
    if (!drills.length) h += '<p class="sub">None yet.</p>';
    for (const d of drills) {
      h += `<div class="card"><div class="name">${esc(d.name)}</div><div class="sub">${esc(d.contents)}</div><div><code>${esc(d.variables.map(C.varToText).join('; '))} | ${esc(C.setupToText(d.setup))}</code></div><div class="row" style="margin-top:8px"><button class="btn" data-act="editDrill" data-name="${esc(d.name)}">Edit</button><button class="btn danger" data-act="archive" data-name="${esc(d.name)}">${ui.confirmDel === 'drill:' + d.name ? 'Tap again to remove' : 'Remove'}</button></div></div>`;
    }
    if (drills.length) h += '<p class="sub">Remove hides a drill from the list; its records stay in exports and trends.</p>';
    return h;
  }

  // ----- trends -----
  function trendState() {
    const withRows = S.drills.filter(d => S.rows.some(r => r.drill === d.name));
    if (!withRows.length) return null;
    const drill = withRows.find(d => d.name === ui.tr.drill) || withRows[0];
    const vars = drill.variables.filter(v => v.type !== 'note');
    if (!vars.length) return { withRows, drill, vars, variable: null, metrics: [], metric: null, pts: [] };
    const variable = vars.find(v => v.label === ui.tr.variable) || vars[0];
    const metrics = C.metricsFor(variable.type);
    const metric = metrics.find(m => m.key === ui.tr.metric) || metrics[0];
    return { withRows, drill, vars, variable, metrics, metric, pts: C.trend(S.rows, drill, variable, metric.key) };
  }

  function niceTicks(lo, hi) {
    if (hi === lo) { hi = lo + 1; if (lo > 0) lo = Math.max(0, lo - 1); }
    const raw = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
    const a = Math.floor(lo / step) * step, out = [];
    for (let v = a; v < hi + step * 0.999; v += step) out.push(Math.round(v * 1e6) / 1e6);
    return out;
  }

  function chartSVG(pts, metric) {
    const W = 640, H = 260, L = 46, R = 58, T = 18, B = 30;
    const vals = pts.map(p => p.value);
    const zero = metric.better === 'high';
    const ticks = metric.key === 'rate' ? [0, 25, 50, 75, 100] : niceTicks(zero ? 0 : Math.min(...vals), Math.max(...vals));
    const lo = ticks[0], hi = ticks[ticks.length - 1];
    const x = i => (pts.length === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (pts.length - 1));
    const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(metric.label)} per session">`;
    for (const t of ticks) s += `<line class="${t === lo ? 'axisline' : 'gridline'}" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${t}</text>`;
    const every = Math.ceil(pts.length / 6);
    pts.forEach((p, i) => { if (i % every === 0 || i === pts.length - 1 && (pts.length - 1) % every >= every / 2) s += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${p.date.slice(5)}</text>`; });
    if (metric.better && pts.length > 1) {
      const best = metric.better === 'high' ? Math.max(...vals) : Math.min(...vals);
      s += `<line class="ref" x1="${L}" x2="${W - R}" y1="${y(best)}" y2="${y(best)}"/><text class="reflab" x="${L + 4}" y="${y(best) < T + 16 ? y(best) + 14 : y(best) - 5}">best ${best}</text>`;
    }
    if (pts.length > 1) s += `<polyline class="line" points="${pts.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')}"/>`;
    pts.forEach((p, i) => { s += `<circle class="dot${i === ui.tr.sel ? ' sel' : ''}" cx="${x(i)}" cy="${y(p.value)}" r="5"/>`; });
    const last = pts[pts.length - 1];
    s += `<text class="val" x="${x(pts.length - 1) + 10}" y="${y(last.value) + 4}">${last.value}</text>`;
    pts.forEach((p, i) => { s += `<circle cx="${x(i)}" cy="${y(p.value)}" r="20" fill="transparent" data-act="pt" data-i="${i}"/>`; });
    return s + '</svg>';
  }

  function drawTip() {
    const el = $('#tip'), t = trendState();
    if (!el || !t || !t.pts.length) return;
    const i = Math.min(ui.tr.sel === undefined ? t.pts.length - 1 : ui.tr.sel, t.pts.length - 1);
    const p = t.pts[i];
    el.textContent = `${p.date} · session ${p.session.split('#')[1]} → ${p.value}${t.metric.key === 'rate' ? ' %' : ''}`;
  }

  function viewTrends() {
    let h = '<h1>Trends</h1>';
    const t = trendState();
    if (!t) return h + '<div class="card">No records yet. Trends appear after the first session.</div>';
    const opt = (v, label, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;
    h += '<div class="row">';
    h += `<select data-ch="drill">${t.withRows.map(d => opt(d.name, d.name, d === t.drill)).join('')}</select>`;
    if (t.variable) {
      h += `<select data-ch="variable">${t.vars.map(v => opt(v.label, v.label, v === t.variable)).join('')}</select>`;
      h += `<select data-ch="metric">${t.metrics.map(m => opt(m.key, m.label, m === t.metric)).join('')}</select>`;
    }
    h += '</div>';
    if (!t.variable || !t.pts.length) h += '<div class="card">No values for this choice yet.</div>';
    else {
      h += `<div class="chart"><h3>${esc(t.drill.name)} · ${esc(t.variable.label)}</h3><div class="sub">${esc(t.metric.label)}, one point per session${t.metric.better ? ` · ${t.metric.better === 'high' ? 'higher' : 'lower'} = better` : ''}</div>${chartSVG(t.pts, t.metric)}<div class="tip" id="tip"></div>`;
      h += `<details><summary>Table</summary><table><tr><th>Date</th><th>Session</th><th>${esc(t.metric.label)}</th></tr>${t.pts.slice().reverse().map(p => `<tr><td>${p.date}</td><td>${esc(p.session.split('#')[1])}</td><td>${p.value}</td></tr>`).join('')}</table></details></div>`;
    }
    const wk = C.weekly(S.rows), c = S.meta.caps;
    h += '<h2>Weekly load and pain</h2><div class="card scrollx"><table><tr><th>Week of</th><th>Sessions</th><th>Sprints</th><th>Sprint days</th><th>Strikes</th><th>Pain max</th></tr>';
    for (const w of wk.slice(0, 12)) {
      h += `<tr><td>${w.week}</td><td>${w.sessions}</td><td>${w.sprints}</td><td>${w.sprintDays}${w.sprintDays > c.sprintDays ? ' ⚠' : ''}</td><td>${w.strikes}</td><td>${w.painMax === null ? '–' : w.painMax}</td></tr>`;
    }
    h += `</table><p class="sub">⚠ = more than ${c.sprintDays} sprint days. Weeks start on Monday.</p></div>`;
    return h;
  }

  // ----- data -----
  function viewData() {
    const c = S.meta.caps;
    const days = S.meta.lastExport ? Math.floor((Date.now() - new Date(S.meta.lastExport).getTime()) / 86400000) : null;
    let h = '<h1>Data</h1>';
    if (S.storageError) h += `<div class="banner err">Storage problem: ${esc(S.storageError)}</div>`;
    if (ui.dataMsg) h += ui.dataMsg;
    h += `<div class="card"><div class="name">${S.rows.length} records · ${activeDrills().length} drills</div><div class="sub">Records live only on this device. ${S.persisted ? 'Storage protection: on.' : 'Add the page to the Home Screen and export after sessions → the log survives.'} Last JSON export: ${days === null ? 'never' : days === 0 ? 'today' : days + ' days ago'}.</div></div>`;
    if (S.rows.length && (days === null || days >= 7)) h += '<div class="banner">No JSON backup in the last 7 days. Export JSON below.</div>';
    h += '<h2>Export</h2><div class="card"><div class="row">';
    h += `<div><label for="xfrom">From</label><input type="date" id="xfrom"></div><div><label for="xto">To</label><input type="date" id="xto"></div>`;
    h += `<div><label for="xdrill">Drill</label><select id="xdrill"><option value="">All drills</option>${S.drills.map(d => `<option>${esc(d.name)}</option>`).join('')}</select></div></div>`;
    h += '<div class="row" style="margin-top:12px"><button class="btn primary" data-act="export" data-f="json">JSON (backup)</button><button class="btn" data-act="export" data-f="wide">Spreadsheet</button><button class="btn" data-act="export" data-f="csv">Raw CSV</button><button class="btn" data-act="export" data-f="md">Markdown</button></div>';
    h += '<p class="sub">Empty dates = everything. JSON carries drills + records and can be imported. Spreadsheet = a CSV table with one line per round (start, end, minutes) and one column set per variable, practice as one line per block and button; Raw CSV = one line per tap.</p></div>';
    h += '<h2>Import</h2><div class="card"><input type="file" id="imp" accept=".json,application/json"><p class="sub">Merges a JSON export from another device. Existing records stay; duplicates are skipped.</p></div>';
    h += `<h2>This device</h2><div class="card"><label for="dev">Device name (saved in every record)</label><input type="text" id="dev" value="${esc(S.meta.device)}" autocapitalize="off">`;
    h += '<div class="row">';
    for (const [k, lab] of [['sprintsPerDay', 'Sprints per day'], ['sprintDays', 'Sprint days per week'], ['strikesPerSession', 'Strikes per session'], ['strikeSessions', 'Strike sessions per week']]) {
      h += `<div><label for="cap_${k}">${lab}</label><input type="number" inputmode="numeric" min="0" id="cap_${k}" data-cap="${k}" value="${c[k]}" style="width:120px"></div>`;
    }
    h += '</div></div>';
    const sessions = [...new Set(S.rows.map(r => r.session))].sort(C.sessionOrder).reverse().slice(0, 10);
    h += '<h2>Recent sessions</h2>';
    if (!sessions.length) h += '<p class="sub">None yet.</p>';
    for (const s of sessions) {
      const n = S.rows.filter(r => r.session === s).length;
      h += `<div class="card"><div class="row"><div class="grow"><div class="name">${esc(s.replace('#', ' · #'))}</div><div class="sub">${n} records</div></div><button class="btn" data-act="summary" data-s="${esc(s)}">Summary</button><button class="btn danger" data-act="delSession" data-s="${esc(s)}">${ui.confirmDel === 'session:' + s ? 'Tap again to delete' : 'Delete'}</button></div></div>`;
    }
    return h;
  }

  // ---------- modal ----------
  function showModal(html) { modal.innerHTML = `<div class="sheet">${html}</div>`; modal.hidden = false; }
  function hideModal() { modal.hidden = true; modal.innerHTML = ''; }

  let endPain = null;
  function endModal() {
    let btns = '';
    for (let n = 0; n <= 3; n++) btns += `<button data-act="pain" data-v="${n}" class="${endPain === n ? 'on' : ''}">${n}</button>`;
    const keep = $('#endnote') ? $('#endnote').value : '';
    showModal(`<h1>End session</h1><label>Pain 0 = none · 3 = strong</label><div class="scale">${btns}</div><label for="endnote">Note</label><input type="text" id="endnote" style="width:100%" value="${esc(keep)}"><div class="row" style="margin-top:16px"><button class="btn primary grow" data-act="endSave">Save and end</button><button class="btn" data-act="closeModal">Cancel</button></div><p class="sub">No pain value picked → none is saved.</p>`);
  }
  function summaryModal(s) {
    const md = C.toMD(S.rows.filter(r => r.session === s || C.weekStart(r.time.slice(0, 10)) === C.weekStart(s.split('#')[0])), S.drills, S.meta.caps);
    const part = md.split('\n## ').find(x => x.startsWith(s.split('#')[0] + ' · session ' + s.split('#')[1])) || 'No records.';
    showModal(`<h1>Session summary</h1><pre>${esc('## ' + part.trim())}</pre><button class="btn primary" data-act="closeModal">Close</button>`);
  }

  // ---------- actions ----------
  async function deliver(name, text, mime) {
    const file = new File([text], name, { type: mime });
    if (navigator.maxTouchPoints > 0 && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return true;
  }

  function leaveDrill() { timerReset(); wakeOff(); ui.drill = null; ui.undo = []; ui.flash = null; ui.pulse = null; }

  function openDrill(d) {
    ensureSession();
    ui.drill = d; ui.undo = []; ui.flash = null;
    timerReset();
    ui.round = d.practice ? practiceRound() : Math.max(0, ...rowsHere().map(r => r.round)) + 1;
    wakeOn();
  }

  const actions = {
    open(el) {
      const d = S.drills.find(x => x.name === el.dataset.name);
      if (d) openDrill(d);
    },
    practice() {
      const p = practiceDrill();
      if (p) openDrill(p); else { ui.pLabels = []; ui.flash = null; ui.pEdit = true; }
    },
    practiceEdit() {
      const p = practiceDrill();
      ui.pLabels = p ? p.variables.map(v => v.label) : [];
      if (ui.drill) leaveDrill();
      ui.pEdit = true;
    },
    practiceCancel() { ui.pEdit = false; ui.flash = null; },
    practiceSave() {
      ui.pLabels = [0, 1, 2, 3, 4, 5].map(i => $('#pl' + i).value.trim());
      const labels = ui.pLabels.filter(Boolean);
      if (labels.length < 3) { ui.flash = 'Name at least 3 actions.'; return; }
      if (new Set(labels.map(l => l.toLowerCase())).size !== labels.length) { ui.flash = 'Two buttons share a name.'; return; }
      let d = practiceDrill();
      if (!d) {
        if (S.drills.some(x => x.name === 'Practice')) { ui.flash = 'A drill named "Practice" exists. Rename that drill first.'; return; }
        d = { name: 'Practice', contents: 'Action counts during practice', variables: [], setup: { timer: { mode: 'stopwatch' }, cues: [], gap: [2, 5] }, practice: true };
        S.drills.push(d);
      }
      d.variables = labels.map(label => ({ label, type: 'count' }));
      d.updated = C.isoLocal();
      DB.put('drills', d);
      ui.pEdit = false;
      openDrill(d);
    },
    back() { leaveDrill(); },
    pStart() {
      if (openBlock()) return;
      if (rowsHere().some(r => r.round === ui.round)) ui.round++; // a used round stays closed → the new block gets its own line
      ui.undo.push(addRow(ui.drill.name, ui.round, C.MARK_START, null, null).id); ui.flash = null;
    },
    pEnd() {
      const ob = openBlock();
      if (ob) ui.undo.push(addRow(ob.drill, ob.round, C.MARK_END, null, null).id);
    },
    start() { ui.flash = null; timerStart(); },
    stop() {
      const was = timer.running, tv = stopVar(ui.drill);
      timerStop(false);
      if (!was || !tv) return;
      // One STOP = one sprint: the shown clock value → the time variable, and +1 on the sprints count when the drill has one.
      const sec = stamp(), ids = [addRow(ui.drill.name, ui.round, tv.label, sec, sec).id];
      const sp = sprintVar(ui.drill);
      if (sp) ids.push(addRow(ui.drill.name, ui.round, sp.label, 1, sec).id);
      ui.undo.push(ids);
    },
    tap(el) {
      const v = ui.drill.variables[+el.dataset.i];
      if (ui.drill.practice && !openBlock()) { ui.flash = 'Press START first.'; return; }
      const row = addRow(ui.drill.name, ui.round, v.label, +el.dataset.v, stamp());
      ui.undo.push(row.id); ui.flash = null;
      if (ui.drill.practice) ui.pulse = +el.dataset.i;
    },
    time(el) {
      if (!timer.start) { ui.flash = 'Start the stopwatch first.'; return; }
      const v = ui.drill.variables[+el.dataset.i];
      const sec = Math.round(elapsedNow() / 100) / 10;
      ui.undo.push(addRow(ui.drill.name, ui.round, v.label, sec, sec).id); ui.flash = null;
    },
    num(el) {
      const inp = $('#in' + el.dataset.i), n = parseFloat(inp.value);
      if (inp.value.trim() === '' || Number.isNaN(n)) { ui.flash = 'Type a number first.'; return; }
      const v = ui.drill.variables[+el.dataset.i];
      ui.undo.push(addRow(ui.drill.name, ui.round, v.label, n, stamp()).id); ui.flash = null;
    },
    note(el) {
      const inp = $('#in' + el.dataset.i), text = inp.value.trim();
      if (!text) return;
      const v = ui.drill.variables[+el.dataset.i];
      ui.undo.push(addRow(ui.drill.name, ui.round, v.label, text, null).id);
    },
    undo() {
      const id = ui.undo.pop();
      if (!id) return;
      const ids = [].concat(id); // a STOP that saved a time and a sprint undoes as one step
      S.rows = S.rows.filter(r => !ids.includes(r.id));
      DB.delMany('rows', ids);
      if (ui.drill && ui.drill.practice) ui.round = practiceRound(); // an undone START or END moves the current block
    },
    reset() {
      if (ui.confirmDel !== 'reset') { ui.confirmDel = 'reset'; return; }
      ui.confirmDel = null;
      const ids = new Set(rowsHere().map(r => r.id));
      S.rows = S.rows.filter(r => !ids.has(r.id));
      DB.delMany('rows', [...ids]);
      timerReset();
      ui.round = 1; ui.undo = [];
      ui.flash = `Reset: deleted ${ids.size} record${ids.size === 1 ? '' : 's'} of this session.`;
    },
    end() {
      if (!sessionId()) return;
      if (timer.running) timerStop(false);
      endPain = null; endModal(); return false;
    },
    pain(el) { endPain = +el.dataset.v; endModal(); return false; },
    endSave() {
      const s = sessionId(), note = $('#endnote').value.trim();
      const ob = openBlock();
      if (ob) addRow(ob.drill, ob.round, C.MARK_END, null, null); // End session closes a running practice block
      if (endPain !== null) addRow('', 0, 'pain', endPain, null);
      if (note) addRow('', 0, 'note', note, null);
      if (ui.drill) leaveDrill();
      S.meta.session = null; saveMeta();
      ui.tab = 'record';
      render();
      if (S.rows.some(r => r.session === s)) summaryModal(s); else hideModal();
      return false;
    },
    closeModal() { hideModal(); return false; },
    summary(el) { summaryModal(el.dataset.s); return false; },
    sample() { ui.drillText = SAMPLE; ui.drillMsg = null; },
    saveDrills() {
      ui.drillText = $('#dtext').value;
      const parsed = C.parseDrills(ui.drillText), errors = parsed.errors;
      const drills = parsed.drills.filter(d => d.name.toLowerCase() !== 'practice');
      const now = C.isoLocal();
      for (const d of drills) {
        d.updated = now;
        const i = S.drills.findIndex(x => x.name.toLowerCase() === d.name.toLowerCase());
        if (i >= 0) { if (S.drills[i].name !== d.name) DB.del('drills', S.drills[i].name); S.drills[i] = d; } else S.drills.push(d);
      }
      DB.putMany('drills', drills);
      ui.drillMsg = '';
      if (drills.length) ui.drillMsg += `<div class="banner ok">Saved ${drills.length} drill${drills.length > 1 ? 's' : ''}: ${esc(drills.map(d => d.name).join(', '))}</div>`;
      for (const e of errors) ui.drillMsg += `<div class="banner err">Line ${e.line}: ${esc(e.message)}</div>`;
      if (drills.length < parsed.drills.length) { errors.push({}); ui.drillMsg += '<div class="banner err">The name "Practice" belongs to practice mode. Pick another drill name.</div>'; }
      if (!drills.length && !errors.length) ui.drillMsg = '<div class="banner">The box is empty.</div>';
      if (!errors.length && drills.length) ui.drillText = '';
    },
    editDrill(el) {
      const d = S.drills.find(x => x.name === el.dataset.name);
      if (d) { ui.drillText = C.drillToLine(d); ui.drillMsg = null; view.scrollTop = 0; }
    },
    archive(el) {
      const key = 'drill:' + el.dataset.name;
      if (ui.confirmDel !== key) { ui.confirmDel = key; return; }
      ui.confirmDel = null;
      const d = S.drills.find(x => x.name === el.dataset.name);
      if (!d) return;
      if (S.rows.some(r => r.drill === d.name)) { d.archived = true; d.updated = C.isoLocal(); DB.put('drills', d); }
      else { S.drills = S.drills.filter(x => x !== d); DB.del('drills', d.name); }
    },
    delSession(el) {
      const s = el.dataset.s, key = 'session:' + s;
      if (ui.confirmDel !== key) { ui.confirmDel = key; return; }
      ui.confirmDel = null;
      const ids = S.rows.filter(r => r.session === s).map(r => r.id);
      S.rows = S.rows.filter(r => r.session !== s);
      DB.delMany('rows', ids);
      if (S.meta.session && S.meta.session.id === s) { S.meta.session = null; saveMeta(); }
      ui.dataMsg = `<div class="banner ok">Deleted session ${esc(s)} (${ids.length} records).</div>`;
    },
    async export(el) {
      const from = $('#xfrom').value, to = $('#xto').value, drill = $('#xdrill').value, f = el.dataset.f;
      const rows = S.rows.filter(r => {
        const d = r.time.slice(0, 10);
        return (!from || d >= from) && (!to || d <= to) && (!drill || r.drill === drill || (f !== 'csv' && !r.drill));
      });
      const stamp = today();
      let ok;
      if (f === 'csv') ok = await deliver(`drill-log-${stamp}.csv`, C.toCSV(rows), 'text/csv');
      else if (f === 'wide') ok = await deliver(`drill-log-table-${stamp}.csv`, '﻿' + C.toWide(rows, S.drills), 'text/csv'); // BOM → Excel reads UTF-8
      else if (f === 'md') ok = await deliver(`drill-log-${stamp}.md`, C.toMD(rows, S.drills, S.meta.caps), 'text/plain');
      else ok = await deliver(`drill-log-${stamp}.json`, C.toJSON({ drills: S.drills, rows }), 'application/json');
      if (ok && f === 'json' && !from && !to && !drill) { S.meta.lastExport = C.isoLocal(); saveMeta(); }
      ui.dataMsg = ok ? `<div class="banner ok">Exported ${rows.length} records as ${f === 'wide' ? 'a spreadsheet' : f.toUpperCase()}.</div>` : null;
      render();
      return false;
    },
    pt(el) { ui.tr.sel = +el.dataset.i; },
  };

  let ready = false; // no taps until the saved drills and records have loaded
  document.addEventListener('click', e => {
    if (!ready) return;
    const tab = e.target.closest('#tabs button');
    if (tab) {
      if (ui.tab !== tab.dataset.tab) { ui.confirmDel = null; ui.dataMsg = null; }
      ui.tab = tab.dataset.tab; view.scrollTop = 0; render(); return;
    }
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    if (!['archive', 'delSession', 'reset'].includes(el.dataset.act)) ui.confirmDel = null;
    const fn = actions[el.dataset.act];
    if (!fn) return;
    const out = fn(el);
    if (out !== false && !(out instanceof Promise)) render();
  });

  document.addEventListener('change', async e => {
    const el = e.target;
    if (el.dataset.ch) {
      ui.tr[el.dataset.ch] = el.value;
      if (el.dataset.ch === 'drill') { delete ui.tr.variable; delete ui.tr.metric; }
      if (el.dataset.ch === 'variable') delete ui.tr.metric;
      delete ui.tr.sel;
      render();
    } else if (el.id === 'dev') {
      S.meta.device = el.value.trim() || guessDevice(); saveMeta();
    } else if (el.dataset.cap) {
      const n = parseInt(el.value, 10);
      if (!Number.isNaN(n) && n >= 0) { S.meta.caps[el.dataset.cap] = n; saveMeta(); }
    } else if (el.id === 'imp' && el.files[0]) {
      try {
        const m = C.merge(S, JSON.parse(await el.files[0].text()));
        for (const d of m.changedDrills) { const i = S.drills.findIndex(x => x.name === d.name); if (i >= 0) S.drills[i] = d; else S.drills.push(d); }
        S.rows.push(...m.newRows);
        await DB.putMany('drills', m.changedDrills);
        await DB.putMany('rows', m.newRows);
        ui.dataMsg = `<div class="banner ok">Imported ${m.newRows.length} new records and ${m.changedDrills.length} drills.</div>`;
      } catch (err) {
        ui.dataMsg = `<div class="banner err">Import failed: ${esc(err.message)}</div>`;
      }
      render();
    }
  });
  document.addEventListener('input', e => { if (e.target.id === 'dtext') ui.drillText = e.target.value; });

  // ---------- boot ----------
  (async function boot() {
    try {
      await DB.open();
      S.drills = (await DB.all('drills')) || [];
      S.rows = (await DB.all('rows')) || [];
      const meta = await DB.get('meta', 'meta');
      if (meta) S.meta = { ...S.meta, ...meta, caps: { ...C.DEFAULT_CAPS, ...(meta.caps || {}) } };
    } catch (e) {
      S.storageError = String(e && e.message || e);
    }
    if (!S.meta.device || S.meta.device === 'device') { S.meta.device = guessDevice(); saveMeta(); }
    ready = true;
    render();
    try { if (navigator.storage && navigator.storage.persist) S.persisted = await navigator.storage.persist(); } catch (e) { /* ignore */ }
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  })();

  self.__drillLog = { S, ui, timer }; // for debugging in the console
})();
