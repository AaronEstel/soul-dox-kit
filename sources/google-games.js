// Google Play Games Services, from Google Takeout (_raw/google/extracted/Takeout/Google Play Games Services/):
// Global/Playtime.html (time per game per day) and Games/<game>/Achievements.html. Timeline: a playtime line a day
// and a line per unlocked achievement.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Google Play Games Services');
const MONTHS = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12, Jan: 1, Feb: 2, Mar: 3, Apr: 4, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
// "Sep 28, 2025" or "September 28, 2025 at 6:14:27 AM UTC" -> "YYYY-MM-DD"
function dayOf(s) {
  if (!s) return null;
  const iso = new Date(s);
  if (!isNaN(iso)) return iso.toISOString().slice(0, 10);
  const m = s.match(/([A-Z][a-z]+)\s+(\d+),\s+(\d{4})/);
  return m && MONTHS[m[1]] ? `${m[3]}-${String(MONTHS[m[1]]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}` : null;
}
// "com.studio.some_game" -> "Some game"
const pkgName = (pkg) => { const s = pkg.split('.').pop().replace(/_/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };

module.exports = {
  id: 'google-games',
  name: 'Google Play Games',
  describe: 'Google Takeout → Google Play Games Services; unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Google Play Games Services',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    const pt = path.join(dir(ctx), 'Global', 'Playtime.html');
    if (fs.existsSync(pt)) {
      const html = fs.readFileSync(pt, 'utf8');
      for (const [i, m] of [...html.matchAll(/<tr><td[^>]*>([^<]+)<\/td><td>([\s\S]*?)<\/td><\/tr>/g)].entries()) {
        const day = dayOf(m[1].trim());
        if (!day) continue;
        const cells = [...m[2].matchAll(/<td[^>]*>([^<]+)<\/td>/g)].map((r) => r[1].trim());
        const games = [];
        for (let j = 0; j < cells.length; j += 5) if (cells[j] && cells[j + 1]) games.push(`${pkgName(cells[j])} (${cells[j + 1]})`);
        if (games.length) yield { id: `playtime:${i}`, kind: 'playtime', day, text: games.join('; '), ref: { file: ctx.rel(pt) } };
      }
    }
    const games = path.join(dir(ctx), 'Games');
    for (const g of fs.existsSync(games) ? fs.readdirSync(games) : []) {
      const f = path.join(games, g, 'Achievements.html');
      if (!fs.existsSync(f)) continue;
      for (const [i, row] of [...fs.readFileSync(f, 'utf8').matchAll(/<TR>([\s\S]*?)<\/TR>/gi)].slice(1).entries()) {
        const [name, state, , updated, revealed] = [...row[1].matchAll(/<TD[^>]*>([\s\S]*?)<\/TD>/gi)].map((c) => c[1].trim());
        const day = state === 'Unlocked' && dayOf(updated || revealed);
        if (day) yield { id: `${g}:${i}`, kind: 'achievement', day, text: `"${name}" in ${g}`, ref: { file: ctx.rel(f) } };
      }
    }
  },

  lines: (records) => records.map((r) => ({ label: r.kind === 'playtime' ? 'Google Play Games (playtime)' : 'Google Play Games (achievement)', text: r.text, ref: r.ref })),
};
