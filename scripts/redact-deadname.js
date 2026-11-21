#!/usr/bin/env node
// Replace former names (deadnames) with current names in what the day files hold. Sources copy raw text
// (Facebook statuses, email senders, calendar titles): the lines generated from them are redacted as they are
// made (redactDeadnames below, through lib/plugins.js), and this goes over the lines written or changed by hand,
// so run it after writing into day files. Idempotent.
// This is for deadnames, not ordinary name changes such as a married surname.
//
// The names themselves live only in the data repo, in soul-dox.config.js under formerNames:
//   keep:     regexes for other people who share the name; left untouched
//   variants: [regex, replacement] pairs, longest first (e.g. [/Old Name Surname/g, 'New Surname'])
//   others:   { now, full: [[regex, replacement]], bare: regex, context: regex } for other people:
//             `full` patterns are replaced anywhere; `bare` (a first name alone, which other people share)
//             only on lines that also match `context` (give `context` no g flag)
//
// Usage: node scripts/redact-deadname.js [--dry-run]
//
// Pronouns in old quotes aren't changed automatically; review lines this script touches by hand.

const fs   = require('fs');
const path = require('path');
const { DATA } = require('./lib/paths');
const config = require('./lib/config');

const DIR = path.join(DATA, 'timeline/daily');
const DRY = process.argv.includes('--dry-run');

const KEEP = config.formerNames.keep;
const VARIANTS = config.formerNames.variants;
const OTHER_RULES = config.formerNames.others;

let hits = 0;
// Also used by parsers, so new lines are redacted before they're compared and written.
function redactDeadnames(text) {
  const kept = [];
  KEEP.forEach(re => { text = text.replace(re, m => { kept.push(m); return `\u0000KEEP${kept.length - 1}\u0000`; }); });
  for (const [re, to] of VARIANTS) text = text.replace(re, () => { hits++; return to; });
  text = text.replace(/\u0000KEEP(\d+)\u0000/g, (_, i) => kept[+i]);
  for (const r of OTHER_RULES) {
    for (const [re, to] of r.full || []) text = text.replace(re, () => { hits++; return to; });
    if (r.bare && r.context) text = text.split('\n').map(l => r.context.test(l) ? l.replace(r.bare, () => { hits++; return r.now; }) : l).join('\n');
  }
  return text;
}
module.exports = { redactDeadnames };

if (require.main === module) {
  let files = 0;
  for (const f of fs.readdirSync(DIR).filter(f => f.endsWith('.md'))) {
    const file = path.join(DIR, f);
    const before = fs.readFileSync(file, 'utf8');
    const text = redactDeadnames(before);
    if (text !== before) {
      files++;
      if (DRY) console.log(f);
      else fs.writeFileSync(file, text);
    }
  }
  console.log(`${DRY ? '[dry run] ' : ''}${hits} replacements in ${files} files`);
}
