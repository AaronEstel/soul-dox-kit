#!/usr/bin/env node
// Parse Google Fit exports into daily timeline entries.
// Sources: Daily activity metrics CSVs (steps/distance/calories) + All Sessions (sleep/workouts).

const fs = require('fs');
const { maskPII } = require('./lib/pii');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const FIT_DIR = path.join(RAW, 'google/extracted/Takeout/Fit');
const TIMELINE_DIR = path.join(DATA, 'timeline/daily');
const SRC_BASE = '_raw/google/extracted/Takeout/Fit';

function appendLines(filePath, dateStr, newLines) {
  if (!newLines.length) return 'noop';
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# ${dateStr}\n\n## Events\n${newLines.join('\n')}\n`);
    return 'created';
  }
  const existing = fs.readFileSync(filePath, 'utf8');
  const toAdd = newLines.map(maskPII).filter(l => !existing.includes(l));
  if (!toAdd.length) return 'skipped';
  fs.writeFileSync(filePath, existing.trimEnd() + '\n' + toAdd.join('\n') + '\n');
  return 'updated';
}

function fmtDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// -----------------------------------------------------------------------
// Daily activity metrics (steps, calories, distance, active minutes)
// -----------------------------------------------------------------------
const byDate = {};

const dailyDir = path.join(FIT_DIR, 'Daily activity metrics');
const csvFiles = fs.readdirSync(dailyDir)
  .filter(f => /^\d{4}-\d{2}-\d{2}\.csv$/.test(f))
  .sort();

let activityDays = 0;
for (const file of csvFiles) {
  const date = file.replace('.csv', '');
  const lines = fs.readFileSync(path.join(dailyDir, file), 'utf8').split('\n');
  let steps = 0, cals = 0, distM = 0, moveMin = 0;
  for (const line of lines.slice(1)) {
    const cols = line.split(',');
    steps   += parseFloat(cols[14]) || 0;
    cals    += parseFloat(cols[3])  || 0;
    distM   += parseFloat(cols[4])  || 0;
    moveMin += parseFloat(cols[2])  || 0;
  }
  steps = Math.round(steps);
  cals = Math.round(cals);
  distM = Math.round(distM);
  moveMin = Math.round(moveMin);

  // Only record days with meaningful activity (steps or significant movement)
  if (steps < 100 && moveMin < 5) continue;

  const distKm = (distM / 1000).toFixed(1);
  const parts = [`${steps.toLocaleString()} steps`];
  if (distM > 200) parts.push(`${distKm}km`);
  if (moveMin > 0) parts.push(`${moveMin} active min`);
  if (cals > 0) parts.push(`${cals} kcal`);

  if (!byDate[date]) byDate[date] = { activity: null, sleep: null, workouts: [] };
  byDate[date].activity = `- **Google Fit**: ${parts.join(', ')} — *Source: ${SRC_BASE}/Daily activity metrics/${file}*`;
  activityDays++;
}

// -----------------------------------------------------------------------
// All Sessions (sleep + workouts)
// -----------------------------------------------------------------------
const sessDir = path.join(FIT_DIR, 'All Sessions');
let sleepCount = 0, workoutCount = 0;

for (const file of fs.readdirSync(sessDir).filter(f => f.endsWith('.json')).sort()) {
  // Date from filename: 2015-08-25T02_28_57...
  const date = file.slice(0, 10);
  const sess = JSON.parse(fs.readFileSync(path.join(sessDir, file), 'utf8'));
  const type = sess.fitnessActivity;

  const durSec = sess.duration ? parseFloat(sess.duration) : 0;
  if (durSec < 60) continue;

  if (!byDate[date]) byDate[date] = { activity: null, sleep: null, workouts: [] };

  if (type === 'sleep') {
    const hrs = (durSec / 3600).toFixed(1);
    byDate[date].sleep = `- **Google Fit (sleep)**: ${hrs}h sleep — *Source: ${SRC_BASE}/All Sessions/${file}*`;
    sleepCount++;
  } else {
    // walking, biking, running, etc.
    byDate[date].workouts.push({ type, durSec });
    workoutCount++;
  }
}

// -----------------------------------------------------------------------
// Write to timeline
// -----------------------------------------------------------------------
let created = 0, updated = 0, skipped = 0;

for (const [date, data] of Object.entries(byDate).sort()) {
  const lines = [];

  if (data.activity) lines.push(data.activity);
  if (data.sleep) lines.push(data.sleep);

  if (data.workouts.length) {
    // Group by type
    const byType = {};
    for (const { type, durSec } of data.workouts) {
      if (!byType[type]) byType[type] = { count: 0, totalSec: 0 };
      byType[type].count++;
      byType[type].totalSec += durSec;
    }
    for (const [type, { count, totalSec }] of Object.entries(byType)) {
      const label = type.charAt(0).toUpperCase() + type.slice(1);
      const note = count > 1
        ? `${count}× ${label.toLowerCase()} (${fmtDuration(totalSec)} total)`
        : `${label} (${fmtDuration(totalSec)})`;
      lines.push(`- **Google Fit (workout)**: ${note} — *Source: ${SRC_BASE}/All Sessions/*`);
    }
  }

  const result = appendLines(path.join(TIMELINE_DIR, `${date}.md`), date, lines);
  if (result === 'created') created++;
  else if (result === 'updated') updated++;
  else skipped++;
}

console.log(`Activity days: ${activityDays}, Sleep sessions: ${sleepCount}, Workouts: ${workoutCount}`);
console.log(`Dates: ${Object.keys(byDate).length}`);
console.log(`Created: ${created}, Updated: ${updated}, Skipped: ${skipped}`);
