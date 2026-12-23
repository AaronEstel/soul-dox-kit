#!/usr/bin/env node
// Keeping the archive current (lib/upkeep.js): what's due for a fresh export, what's been requested, and the
// fetching the kit can do by itself.
//
// Usage: node scripts/upkeep.js                        what's due, waiting, failed and coming up
//        node scripts/upkeep.js --all                  every export, the ones never collected too
//        node scripts/upkeep.js --run [--dry]          fetch what the kit can (jobs that are due), read the records
//                                                      of anything new in _raw/, mask, and refresh the search index
//        node scripts/upkeep.js --run --only=photos,viewer   just these jobs, due or not (no day lines for the rest)
//        node scripts/upkeep.js --run --only=bluesky --force   a job that asks a service, before its interval is up
//        node scripts/upkeep.js --run --full           mask and re-index even when the run added nothing
//        node scripts/upkeep.js --requested <id>       you've asked the service for this export
//        node scripts/upkeep.js --arrived <id>         it's unzipped in _raw/ (also noticed when its files change)
//        node scripts/upkeep.js --snooze <id> [days]   not now (14 days)
//        node scripts/upkeep.js --off <id> | --on <id> stop or resume tracking it
//        node scripts/upkeep.js --remind "Sign in to Facebook in Chrome" [--every 90] [--due 2026-03-01]
//                                                      leave the owner a reminder (it shows on the viewer's Upkeep page)
//        node scripts/upkeep.js --done <reminder id>   tick one off (the list prints their ids)
//
// --run is made for a scheduled task (scripts/install-upkeep.ps1 sets one up on Windows). It writes what each job
// did to .souldox-index/upkeep-runs.json, which the viewer's Upkeep page shows, and a log to _raw/upkeep/upkeep.log.
// It never commits. Day lines are generated from the records, so a run writes no day file (the masking scripts
// still go over what the files hold).

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DATA, RAW, KIT } = require('./lib/paths');
const up = require('./lib/upkeep');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const after = (f) => { const i = args.indexOf(f); return i >= 0 ? args.slice(i + 1).filter((a) => !a.startsWith('--')) : []; };

for (const action of ['requested', 'arrived', 'snooze', 'off', 'on']) {
  if (!has(`--${action}`)) continue;
  const [id, days] = after(`--${action}`);
  try { up.act(id, action, { days }); console.log(`${id}: ${action}`); } catch (e) { console.error(e.message); process.exit(1); }
  process.exit(0);
}

if (has('--remind') || has('--done')) {
  try {
    if (has('--remind')) {
      const t = up.task('add', { title: after('--remind')[0], every: after('--every')[0], due: after('--due')[0] });
      console.log(`reminder ${t.id}: ${t.title} (due ${t.due}${t.every ? `, then every ${t.every} days` : ''})`);
    } else { up.task('done', { id: after('--done')[0] }); console.log('done'); }
  } catch (e) { console.error(e.message); process.exit(1); }
  process.exit(0);
}

const LOG = path.join(RAW, 'upkeep', 'upkeep.log');
function log(line) {
  console.log(line);
  try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${line}\n`); } catch { /* no _raw yet */ }
}

// One command of a job: ['node', 'scripts/x.js', …] or ['powershell', 'scripts/x.ps1'], run from the data repo.
// -> { ok, summary (its last line of output), ms }
function runCommand(cmd, minutes = 30) {
  const t0 = Date.now();
  const [kind, script, ...rest] = cmd;
  const file = path.join(KIT, script);
  const r = kind === 'powershell'
    ? spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, '-Data', DATA, ...rest], { cwd: DATA, encoding: 'utf8', timeout: minutes * 60000, env: { ...process.env, SOULDOX_DATA: DATA } })
    : spawnSync(process.execPath, [file, ...rest], { cwd: DATA, encoding: 'utf8', timeout: minutes * 60000, maxBuffer: 1 << 28, env: { ...process.env, SOULDOX_DATA: DATA } });
  // what it printed last: its own report, or when it failed or said nothing, the last thing it complained of
  const tidy = (text) => String(text || '').split(/[\r\n]+/).map((l) => l.trim()).filter((l) => l && !/ExperimentalWarning|--trace-warnings/.test(l));
  const out = tidy(r.stdout), err = tidy(r.stderr);
  const lines = r.status === 0 && out.length ? out : [...out, ...err];
  const timedOut = r.error && r.error.code === 'ETIMEDOUT';
  return { ok: r.status === 0, summary: timedOut ? `stopped after ${minutes} minutes` : (lines.pop() || (r.error ? r.error.message : '')).slice(0, 300), ms: Date.now() - t0 };
}

// Whether a run changed the timeline at all: the revision of the lines generated from the exports, and the day
// files' count and total size
const timelineStamp = () => require('./lib/days').timelineStamp();

function run() {
  const dry = has('--dry');
  const onlyArg = args.find((a) => a.startsWith('--only='));
  const only = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;
  const st = up.status();
  const defs = new Map(up.exportsList().map((e) => [e.id, e]));
  const runs = up.loadRuns();
  const report = { at: new Date().toISOString(), ok: true, jobs: [] };
  const record = (id, name, r) => {
    report.jobs.push({ id, name, ...r });
    if (!r.ok) report.ok = false;
    log(`${r.ok ? 'ok    ' : 'FAILED'} ${name}: ${r.summary} (${Math.round(r.ms / 1000)} s)`);
  };

  log(`upkeep run${dry ? ' (dry)' : ''}${only ? ` for ${[...only].join(', ')}` : ''}`);
  const before = timelineStamp();
  for (const x of st.exports.filter((x) => x.by === 'script')) {
    if (only ? !only.has(x.id) : !(x.status === 'due' || x.status === 'failed')) continue;
    if (x.status === 'off') continue;
    if (x.blocked) { log(`skip   ${x.name}: ${x.blocked}`); continue; }
    // A job that asks someone else's service keeps to its interval, whoever asks (lib/upkeep.js, `remote`)
    if (x.remote && !has('--force')) {
      const wait = x.status === 'failed' ? x.retryOn : x.status === 'due' ? null : x.dueOn;
      if (wait && wait > st.today) { log(`skip   ${x.name}: ${x.status === 'failed' ? 'failed last time' : `last fetched ${x.fetched}`}, not again before ${wait} (--force to fetch anyway)`); continue; }
    }
    if (dry) { log(`would  ${x.name}: ${defs.get(x.id).run.map((c) => c.slice(1).join(' ')).join(' ; ')}`); continue; }
    let res = { ok: true, summary: '', ms: 0 };
    for (const cmd of defs.get(x.id).run) {
      const r = runCommand(cmd, defs.get(x.id).minutes || 30);
      res = { ok: r.ok, summary: r.summary, ms: res.ms + r.ms };
      if (!r.ok) break;
    }
    // a job that keeps its own log and failed without a word: what the log ends with says why
    if (!res.ok && !res.summary && defs.get(x.id).log) {
      try { res.summary = fs.readFileSync(path.join(RAW, defs.get(x.id).log), 'utf8').trim().split(/[\r\n]+/).slice(-2).map((l) => l.trim()).join(' ').slice(0, 300); } catch { /* no log */ }
    }
    if (!res.ok && !res.summary) res.summary = 'failed without saying why';
    runs.jobs[x.id] = { at: new Date().toISOString(), ok: res.ok, summary: res.summary, ...(res.ok ? {} : { fails: ((runs.jobs[x.id] || {}).ok === false ? runs.jobs[x.id].fails || 1 : 0) + 1 }) };
    record(x.id, x.name, res);
  }

  // Whatever else is new in _raw/ (an export that arrived and was unzipped), then masking and the search index
  if (!only) {
    const steps = [
      ['day lines', 'Records and day lines for everything in _raw/', ['node', 'scripts/run-source.js', '--all'], 60],
      ['former names', 'Former names', ['node', 'scripts/redact-deadname.js'], 20],
      ['identifiers', 'Identifiers masked', ['node', 'scripts/redact-pii.js'], 20],
      ['links', 'Links saved', ['node', 'scripts/fetch-links.js'], 30],   // resumable: a long first pass carries on next time
      ['index', 'Search index', ['node', 'scripts/build-index.js'], 60],
    ];
    for (const [id, name, cmd, minutes] of steps) {
      if (dry) { log(`would  ${name}: ${cmd.slice(1).join(' ')}`); continue; }
      // nothing new in the timeline: the rest has nothing to do (--full does it anyway)
      if (id !== 'day lines' && !has('--full') && timelineStamp() === before) { log('the timeline is unchanged: masking, links and the index are left as they are'); break; }
      const r = runCommand(cmd, minutes);
      // run-source --all reports the sources that failed and still does the rest; saving links may run out of time
      record(id, name, id === 'links' && /stopped after/.test(r.summary) ? { ...r, ok: true, summary: 'more to save next time' } : r);
    }
  }
  if (!dry) { runs.last = report; up.saveRuns(runs); }
  log(dry ? 'nothing was run' : report.ok ? 'done' : 'done, with failures');
  process.exitCode = report.ok ? 0 : 1;
}

function list() {
  const st = up.status({ through: up.throughBySource() });
  const all = has('--all');
  const order = { failed: 0, blocked: 1, due: 2, waiting: 3, snoozed: 4, ok: 5, never: 6, off: 7 };
  const rows = st.exports.filter((x) => all || !['never', 'off'].includes(x.status)).sort((a, b) => order[a.status] - order[b.status] || (a.dueOn || '9') .localeCompare(b.dueOn || '9'));
  const say = (x) => {
    if (x.status === 'failed') return `failed ${String(x.lastRun.at).slice(0, 10)}${x.retryOn && x.retryOn > st.today ? ` (next try ${x.retryOn})` : ''}: ${x.lastRun.summary}`;
    if (x.status === 'blocked') return x.blocked;
    if (x.status === 'due') return x.fetched ? `due ${x.overdue ? `${x.overdue} days ago` : 'today'} (last ${x.fetched})` : 'not fetched yet';
    if (x.status === 'waiting') return `requested ${x.requested}, ${x.waited} days ago${x.arrives != null && x.waited > x.arrives * 2 + 3 ? ' — check on it' : ''}`;
    if (x.status === 'snoozed') return `snoozed until ${x.snoozed}`;
    if (x.status === 'never') return 'not collected';
    if (x.status === 'off') return 'off';
    return x.dueOn ? `next ${x.dueOn} (last ${x.fetched})` : `one-off (${x.fetched})`;
  };
  for (const x of rows) console.log(`${x.status.padEnd(8)} ${x.id.padEnd(16)} ${x.by.padEnd(8)} ${say(x)}${x.through ? `; data through ${x.through}` : ''}`);
  for (const t of st.tasks) console.log(`${t.status.padEnd(8)} ${`reminder ${t.id}`.padEnd(16)} ${'you'.padEnd(8)} ${t.title}${t.due ? ` (due ${t.due})` : ''}`);
  if (st.lastRun) console.log(`\nlast run ${st.lastRun.at.slice(0, 16).replace('T', ' ')} UTC: ${st.lastRun.ok ? 'ok' : `failures in ${st.lastRun.jobs.filter((j) => !j.ok).map((j) => j.name).join(', ')}`}`);
  if (!all) { const hidden = st.exports.filter((x) => x.status === 'never').length; if (hidden) console.log(`${hidden} more sources the kit can read aren't collected yet (--all lists them)`); }
}

if (has('--run')) run(); else list();
