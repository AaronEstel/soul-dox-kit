// Google Maps reviews and saved places, from Google Takeout (_raw/google/extracted/Takeout/Maps (your places)/:
// Reviews.json and Saved Places.json). A line per review and per saved place.

const fs = require('fs');
const path = require('path');

const dir = (ctx) => path.join(ctx.RAW, 'google', 'extracted', 'Takeout', 'Maps (your places)');

module.exports = {
  id: 'google-maps',
  name: 'Google Maps places',
  describe: 'Google Takeout → Maps (your places); unzip into _raw/google/extracted/',
  folder: 'google/extracted/Takeout/Maps (your places)',
  detect: (ctx) => fs.existsSync(dir(ctx)),
  dedupe: 'line',
  identity: 'content',                 // ids here are positions in the export: a record is the same one by its kind, time and text
  dump: false,

  *read(ctx) {
    for (const [f, kind] of [['Reviews.json', 'review'], ['Saved Places.json', 'saved']]) {
      const file = path.join(dir(ctx), f);
      if (!fs.existsSync(file)) continue;
      for (const [i, feat] of (JSON.parse(fs.readFileSync(file, 'utf8')).features || []).entries()) {
        const p = feat.properties || {};
        const ms = Date.parse(p.date || '');
        if (!Number.isFinite(ms)) continue;
        const name = p.location?.name || p.location?.address || 'unknown location';
        yield { id: `${kind}:${i}`, kind, time: ms, text: p.review_text_published || '',
          data: kind === 'review' ? { label: 'Google Maps', text: `reviewed "${name}"${p.five_star_rating_published ? ` (${p.five_star_rating_published}★)` : ''}` } : { label: 'Google Maps (saved)', text: `saved "${name}"` },
          ref: { file: ctx.rel(file) } };
      }
    }
  },

  lines: (records) => records.map((r) => ({ ...r.data, ref: r.ref })),
};
