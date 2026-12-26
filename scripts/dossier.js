#!/usr/bin/env node
// Prints a dossier as it reads: the hand-written file (people/<slug>.md), then the section generated from the
// person's tags (lib/tags.js; "## From the record": their tags by year, then what they said they want, their
// praise of the owner and the times the owner saw them). The file holds only what someone wrote, as a day file
// does, so this is the way to read a dossier; the viewer and the MCP server's read_archive give the same text.
// Someone with no tags prints as their file, byte for byte. Read-only.
//
// Usage:
//   node scripts/dossier.js jane-doe              (a slug, or a name or handle that means one dossier)
//   node scripts/dossier.js jane-doe --tags-only  just the generated section
//   node scripts/dossier.js jane-doe --ids        each generated line ends with its tag's id (for tag.js --drop)
'use strict';
const T = require('./lib/tags');

const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith('--'));
try {
  if (!name) throw new Error('Usage: node scripts/dossier.js <slug> [--tags-only] [--ids]');
  // (a person tagged before anyone wrote their dossier is known by the slug alone)
  const slug = T.load().some((t) => t.person === name) ? name : T.resolvePerson(name);
  const ids = args.includes('--ids');
  const text = args.includes('--tags-only') ? T.dossierSection(slug, { ids }) : T.dossier(slug, { ids });
  if (text == null) throw new Error(`${slug} has an alias but no dossier file and no tags`);
  process.stdout.write(text || `No tags on ${slug}.\n`);
} catch (e) { console.error(e.message); process.exit(1); }
