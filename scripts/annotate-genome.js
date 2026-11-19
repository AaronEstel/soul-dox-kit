#!/usr/bin/env node
// Annotate a consumer DNA raw-data file (23andMe, AncestryDNA: rsid, chromosome, position, genotype on the plus
// strand of GRCh37) against public databases kept locally, and write what it finds into the archive. Nothing
// about the genome leaves the machine; only the databases are downloaded.
//
// config.genetics: [{ name: 'Jane', raw: 'dna/jane-23andme/genome.txt', out: 'genetics' }]
//   raw  the raw-data file under _raw/        out  the folder in the data repo for the results
// Reference files, under _raw/dna/reference/ (see docs/genetics.md for where to get them):
//   clinvar_GRCh37.vcf.gz                                   ClinVar (NCBI), GRCh37 VCF
//   pharmgkb_clinicalAnnotations/clinical_annotations.tsv   PharmGKB/ClinPGx clinical annotations, and
//   pharmgkb_clinicalAnnotations/clinical_ann_alleles.tsv   their genotype-level text
//   gwas-catalog-associations_ontology-annotated-full/*.tsv GWAS Catalog associations (EBI)
//
// Writes, in <out>/:
//   variants.jsonl     one line per variant with any finding: { rsid, chr, pos, genotype, gene, clinvar, pharmgkb, gwas }
//   clinical.md        ClinVar: variants carried that are reported pathogenic, risk factors, drug response, etc.
//   drug-response.md   PharmGKB: what each genotype is reported to mean for drugs, by gene (evidence levels 1A–2B;
//                      drug-response-level3.md has the single-study ones)
//   traits.md          GWAS Catalog: associations with a sizeable odds ratio where a risk allele is carried, by trait
//                      (variants.jsonl keeps every genome-wide significant one)
//   README.md          what's here and how far to trust it
// The markdown is indexed by build-index.js and shown in the viewer.
//
// Usage: node scripts/annotate-genome.js [--name Jane]

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const config = require('./lib/config');
const { DATA, RAW } = require('./lib/paths');

const REF = path.join(RAW, 'dna', 'reference');
const COMP = { A: 'T', T: 'A', C: 'G', G: 'C' };
const comp = (s) => s.split('').map((c) => COMP[c] || c).join('');
const sortGt = (g) => g.split('').sort().join('');

const lines = (file) => readline.createInterface({ input: file.endsWith('.gz') ? fs.createReadStream(file).pipe(zlib.createGunzip()) : fs.createReadStream(file), crlfDelay: Infinity });

async function readGenome(file) {
  const byRs = new Map(), byPos = new Map();
  for await (const l of lines(file)) {
    if (!l || l[0] === '#') continue;
    const [rsid, chr, pos, gt] = l.split('\t');
    if (!gt || gt === '--' || /[^ACGT]/.test(gt)) continue;   // no call, or an indel call (DD/II)
    const v = { rsid, chr, pos: +pos, genotype: gt };
    byRs.set(rsid, v);
    byPos.set(`${chr}:${pos}`, v);
  }
  return { byRs, byPos };
}

// ClinVar: single-base variants at a position the chip called, where the person carries the ALT allele
const CLIN_KEEP = /pathogenic|risk_factor|drug_response|protective|association|affects|conflicting/i;
const STARS = { practice_guideline: 4, reviewed_by_expert_panel: 3, 'criteria_provided,_multiple_submitters,_no_conflicts': 2, 'criteria_provided,_conflicting_classifications': 1, 'criteria_provided,_conflicting_interpretations': 1, 'criteria_provided,_single_submitter': 1 };
async function clinvar(g, add) {
  const file = path.join(REF, 'clinvar_GRCh37.vcf.gz');
  if (!fs.existsSync(file)) return console.log('  (no ClinVar file)');
  let n = 0;
  for await (const l of lines(file)) {
    if (l[0] === '#') continue;
    const [chr, pos, , ref, alt, , , info] = l.split('\t');
    if (ref.length !== 1 || alt.length !== 1) continue;
    const v = g.byPos.get(`${chr === 'MT' ? 'MT' : chr}:${pos}`);
    if (!v) continue;
    const f = Object.fromEntries(info.split(';').map((kv) => { const i = kv.indexOf('='); return i < 0 ? [kv, true] : [kv.slice(0, i), kv.slice(i + 1)]; }));
    const sig = String(f.CLNSIG || '');
    if (!CLIN_KEEP.test(sig) || /^benign|^likely_benign/i.test(sig)) continue;
    const copies = v.genotype.split('').filter((c) => c === alt).length;
    if (!copies) continue;
    const rec = add(v);
    (rec.clinvar = rec.clinvar || []).push({
      significance: sig.replace(/_/g, ' ').replace(/\|/g, ', '),
      conditions: String(f.CLNDN || '').split('|').map((s) => s.replace(/_/g, ' ')).filter((s) => s && s !== 'not provided' && s !== 'not specified'),
      stars: STARS[f.CLNREVSTAT] ?? 0, review: String(f.CLNREVSTAT || '').replace(/_/g, ' '),
      alt, copies, zygosity: copies === 2 || ['X', 'Y', 'MT'].includes(v.chr) && v.genotype.length === 1 ? 'homozygous' : 'heterozygous',
      gene: String(f.GENEINFO || '').split('|').map((s) => s.split(':')[0]).join(', '),
      id: f.ALLELEID, rs: f.RS ? `rs${f.RS}` : null,
    });
    if (!rec.gene && f.GENEINFO) rec.gene = String(f.GENEINFO).split('|').map((s) => s.split(':')[0]).join(', ');
    n++;
  }
  console.log(`  ClinVar: ${n} findings`);
}

// PharmGKB: the annotation text for the person's own genotype at each annotated rsid
async function pharmgkb(g, add) {
  const dir = path.join(REF, 'pharmgkb_clinicalAnnotations');
  if (!fs.existsSync(dir)) return console.log('  (no PharmGKB files)');
  const head = new Map();
  let first = true;
  for await (const l of lines(path.join(dir, 'clinical_annotations.tsv'))) {
    if (first) { first = false; continue; }
    const c = l.split('\t');
    if (!/^rs\d+$/.test(c[1]) || !g.byRs.has(c[1])) continue;
    head.set(c[0], { rsid: c[1], gene: c[2], level: c[3], category: c[7], drugs: c[10], phenotypes: c[11], url: c[13] });
  }
  const byAnn = new Map();
  first = true;
  for await (const l of lines(path.join(dir, 'clinical_ann_alleles.tsv'))) {
    if (first) { first = false; continue; }
    const [id, gt, text] = l.split('\t');
    if (!head.has(id)) continue;
    (byAnn.get(id) || byAnn.set(id, []).get(id)).push({ gt, text });
  }
  let n = 0, flipped = 0;
  for (const [id, h] of head) {
    if (h.level === '4') continue;   // case reports and weak in-vitro evidence
    const v = g.byRs.get(h.rsid);
    const alleles = byAnn.get(id) || [];
    const letters = new Set(alleles.flatMap((a) => a.gt.split('')));
    let mine = sortGt(v.genotype), strand = 'plus';
    if (![...mine].every((c) => letters.has(c)) && [...comp(mine)].every((c) => letters.has(c))) { mine = sortGt(comp(mine)); strand = 'flipped'; flipped++; }
    const hit = alleles.find((a) => sortGt(a.gt) === mine);
    if (!hit) continue;
    const ambiguous = letters.size === 2 && [...letters].every((c) => letters.has(COMP[c]));   // A/T or C/G: strand can't be told
    const rec = add(v);
    if (!rec.gene) rec.gene = h.gene;
    (rec.pharmgkb = rec.pharmgkb || []).push({ id, gene: h.gene, level: h.level, category: h.category, drugs: h.drugs, phenotypes: h.phenotypes, genotype: hit.gt, text: hit.text, strand, ambiguous, url: h.url });
    n++;
  }
  console.log(`  PharmGKB: ${n} annotations for the person's genotypes (${flipped} matched on the other strand)`);
}

// GWAS Catalog: genome-wide significant associations (p < 5e-8) where the person carries the reported risk allele
async function gwas(g, add) {
  const dir = path.join(REF, 'gwas-catalog-associations_ontology-annotated-full');
  const file = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => f.endsWith('.tsv'));
  if (!file) return console.log('  (no GWAS Catalog file)');
  let cols = null, n = 0, skipped = 0;
  const seen = new Map();
  for await (const l of lines(path.join(dir, file))) {
    const c = l.split('\t');
    if (!cols) { cols = Object.fromEntries(c.map((k, i) => [k, i])); continue; }
    const p = Number(c[cols['P-VALUE']]);
    if (!(p > 0 && p <= 5e-8)) continue;
    const m = String(c[cols['STRONGEST SNP-RISK ALLELE']] || '').match(/^(rs\d+)-([ACGT])$/);
    if (!m) continue;
    const v = g.byRs.get(m[1]);
    if (!v) continue;
    let risk = m[2];
    const gt = v.genotype;
    if (gt.length === 2 && COMP[gt[0]] === gt[1]) { skipped++; continue; }   // A/T or C/G het: the strand can't be told
    if (!gt.includes(risk)) {
      // the allele isn't in the genotype: either it isn't carried, or the study reported the other strand. Only a
      // heterozygous call whose letters are the risk allele's complement plus one other settles it
      if (gt.length === 2 && gt[0] !== gt[1] && gt.includes(COMP[risk]) && COMP[gt[0]] !== gt[1]) risk = COMP[risk];
      else continue;
    }
    const copies = gt.split('').filter((x) => x === risk).length;
    const trait = c[cols['DISEASE/TRAIT']];
    const key = `${m[1]}|${trait}`;
    const or = c[cols['OR or BETA']];
    const mapped = c[cols['MAPPED_TRAIT']];
    const freq = c[cols['RISK ALLELE FREQUENCY']];
    const entry = { trait, ...(mapped && mapped !== trait ? { mapped } : {}), risk, copies, p, or: or ? Number(or) : null, ...(freq && freq !== 'NR' ? { freq } : {}), pmid: c[cols['PUBMEDID']], author: c[cols['FIRST AUTHOR']], year: String(c[cols['DATE']]).slice(0, 4) };
    const prev = seen.get(key);
    if (prev && prev.p <= p) continue;
    const rec = add(v);
    if (!rec.gene) rec.gene = c[cols['MAPPED_GENE']] || '';
    if (prev) rec.gwas.splice(rec.gwas.indexOf(prev), 1, entry); else { (rec.gwas = rec.gwas || []).push(entry); n++; }
    seen.set(key, entry);
  }
  console.log(`  GWAS Catalog: ${n} significant associations with a risk allele carried (${skipped} strand-ambiguous skipped)`);
}

// --- markdown ---
const esc = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
const sci = (p) => p.toExponential(0).replace('e', '×10^');

function clinicalMd(name, recs) {
  const rows = recs.filter((r) => r.clinvar).flatMap((r) => r.clinvar.map((c) => ({ r, c })));
  const rank = (c) => (/pathogenic/i.test(c.significance) && !/conflicting/i.test(c.significance) ? 0 : /risk factor|drug response/i.test(c.significance) ? 1 : 2);
  rows.sort((a, b) => rank(a.c) - rank(b.c) || b.c.stars - a.c.stars || a.r.chr.localeCompare(b.r.chr, 'en', { numeric: true }));
  const out = [`# ${name}'s genetics: clinical variants (ClinVar)`, '',
    `Variants on ${name}'s chip that ClinVar lists as something other than benign, where ${name} carries the reported allele. **Consumer chips get rare variants wrong often** (one study found about 40% of rare "pathogenic" calls in consumer raw data were false positives), so anything here that matters needs a clinical test to confirm it. Stars are ClinVar's review status (0–4): 0–1 means one lab's opinion, 3–4 an expert panel or guideline. "Heterozygous" for a recessive condition means a carrier, not affected.`, ''];
  const groups = [['Pathogenic or likely pathogenic', 0], ['Risk factors, drug response, protective and associations', 1], ['Conflicting or other', 2]];
  for (const [title, k] of groups) {
    const g = rows.filter((x) => rank(x.c) === k);
    if (!g.length) continue;
    out.push(`## ${title} (${g.length})`, '', '| Gene | Variant | Genotype | Significance | Condition(s) | Stars | Zygosity |', '|---|---|---|---|---|---|---|');
    for (const { r, c } of g) out.push(`| ${esc(c.gene || r.gene)} | ${r.rsid} (chr${r.chr}:${r.pos}) | ${r.genotype} | ${esc(c.significance)} | ${esc(c.conditions.join('; ') || '—')} | ${'★'.repeat(c.stars) || '0'} | ${c.zygosity} |`);
    out.push('');
  }
  return out.join('\n');
}

function drugMd(name, recs, strong) {
  const rows = recs.filter((r) => r.pharmgkb).flatMap((r) => r.pharmgkb.map((a) => ({ r, a }))).filter((x) => (x.a.level === '3') !== strong);
  const lv = (l) => ['1A', '1B', '2A', '2B', '3'].indexOf(l);
  const out = [`# ${name}'s genetics: drug response (PharmGKB)${strong ? '' : ', single-study evidence'}`, '',
    `${strong ? `The guideline-level and better-supported annotations (levels 1A–2B); the single-study ones (level 3) are in [drug-response-level3.md](../genetics/drug-response-level3.md). ` : `Level-3 annotations only: one study, or conflicting results, so hints rather than findings. The better-supported ones are in [drug-response.md](../genetics/drug-response.md). `}What PharmGKB's clinical annotations say about ${name}'s own genotype at each variant they cover. Level of evidence: **1A/1B** clinical guidelines or strong replicated evidence, **2A/2B** moderate, **3** a single study or conflicting results (most rows; treat as a hint). Many drug genes (CYP2D6 above all) work by star alleles made of several variants, copy-number changes and deletions a chip can't fully see, so these single-variant notes are not a substitute for a pharmacogenetic test. Matched on the opposite strand where the annotation was written that way; "strand?" marks A/T and C/G variants where that can't be checked.`, ''];
  const byGene = new Map();
  for (const x of rows) { const k = x.a.gene || x.r.gene || '(no gene)'; (byGene.get(k) || byGene.set(k, []).get(k)).push(x); }
  const genes = [...byGene].sort((a, b) => Math.min(...a[1].map((x) => lv(x.a.level))) - Math.min(...b[1].map((x) => lv(x.a.level))) || a[0].localeCompare(b[0]));
  for (const [gene, xs] of genes) {
    xs.sort((a, b) => lv(a.a.level) - lv(b.a.level));
    out.push(`## ${gene}`, '');
    for (const { r, a } of xs) out.push(`- **${esc(a.drugs)}** (${a.category}; level ${a.level}) — ${r.rsid} ${a.genotype}${a.ambiguous ? ', strand?' : ''}: ${esc(a.text)}`);
    out.push('');
  }
  return out.join('\n');
}

// the page lists the associations with a sizeable odds ratio (1.3–20) at p < 1e-10; variants.jsonl keeps them all
const notable = (a) => a.or >= 1.3 && a.or < 20 && a.p < 1e-10;
function traitsMd(name, recs) {
  const total = recs.reduce((n, r) => n + (r.gwas ? r.gwas.length : 0), 0);
  const rows = recs.filter((r) => r.gwas).flatMap((r) => r.gwas.map((a) => ({ r, a }))).filter((x) => notable(x.a));
  const byTrait = new Map();
  for (const x of rows) { const k = x.a.mapped || x.a.trait; (byTrait.get(k) || byTrait.set(k, []).get(k)).push(x); }
  const out = [`# ${name}'s genetics: trait associations (GWAS Catalog)`, '',
    `Genome-wide significant associations (p < 5×10⁻⁸) from the GWAS Catalog where ${name} carries the reported risk or effect allele, grouped by trait. Each one is a small nudge: most common traits are shaped by thousands of variants plus environment, and carrying a few "risk" alleles is normal (most people carry about half of them). Useful for "is there anything about X?", not as a prediction. This page lists only associations with an odds ratio of 1.3 to 20 per copy at p < 10⁻¹⁰: ${rows.length} over ${byTrait.size} traits, out of ${total.toLocaleString()} significant associations in variants.jsonl (the rest are smaller effects or measured traits such as height and blood levels, browsable in the viewer). Counts are copies of the risk allele (0–2).`, ''];
  for (const [trait, xs] of [...byTrait].sort((a, b) => a[0].localeCompare(b[0]))) {
    xs.sort((a, b) => a.a.p - b.a.p);
    out.push(`## ${trait}`, '');
    for (const { r, a } of xs.slice(0, 25)) out.push(`- ${r.rsid}${r.gene ? ` (${esc(r.gene)})` : ''} ${r.genotype}: ${a.copies} cop${a.copies === 1 ? 'y' : 'ies'} of ${a.risk}; ${esc(a.trait)}; OR ${a.or}, p ${sci(a.p)}${a.freq ? `, risk allele frequency ${a.freq}` : ''} (${esc(a.author)} ${a.year})`);
    if (xs.length > 25) out.push(`- …and ${xs.length - 25} more in variants.jsonl`);
    out.push('');
  }
  return out.join('\n');
}

async function main() {
  const people = config.genetics || [];
  const only = (process.argv.indexOf('--name') > -1) ? process.argv[process.argv.indexOf('--name') + 1] : null;
  if (!people.length) throw new Error('Nothing to do: add config.genetics, e.g. [{ name, raw: "dna/<folder>/genome.txt", out: "genetics" }]');
  for (const p of people.filter((x) => !only || x.name === only)) {
    console.log(`${p.name}: reading ${p.raw}`);
    const g = await readGenome(path.join(RAW, p.raw));
    console.log(`  ${g.byRs.size.toLocaleString()} called variants`);
    const recs = new Map();
    const add = (v) => recs.get(v.rsid) || recs.set(v.rsid, { rsid: v.rsid, chr: v.chr, pos: v.pos, genotype: v.genotype, gene: '' }).get(v.rsid);
    await clinvar(g, add);
    await pharmgkb(g, add);
    await gwas(g, add);
    const all = [...recs.values()].sort((a, b) => a.chr.localeCompare(b.chr, 'en', { numeric: true }) || a.pos - b.pos);
    const out = path.join(DATA, p.out);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'variants.jsonl'), all.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(out, 'clinical.md'), clinicalMd(p.name, all));
    fs.writeFileSync(path.join(out, 'drug-response.md'), drugMd(p.name, all, true));
    fs.writeFileSync(path.join(out, 'drug-response-level3.md'), drugMd(p.name, all, false));
    fs.writeFileSync(path.join(out, 'traits.md'), traitsMd(p.name, all));
    const made = new Date().toISOString().slice(0, 10);
    const dated = (f) => { try { return fs.readdirSync(path.join(REF, f)).find((x) => /^CREATED_/.test(x))?.slice(8, 18); } catch { return null; } };
    fs.writeFileSync(path.join(out, 'README.md'), [`# ${p.name}'s genetics`, '',
      `Made ${made} by annotate-genome.js from ${p.name}'s raw DNA data (\`_raw/${p.raw}\`, ${g.byRs.size.toLocaleString()} called variants) against ClinVar, PharmGKB${dated('pharmgkb_clinicalAnnotations') ? ` (${dated('pharmgkb_clinicalAnnotations')})` : ''} and the GWAS Catalog, all downloaded and matched on this machine.`, '',
      `- [Clinical variants](../genetics/clinical.md) (ClinVar)`, `- [Drug response](../genetics/drug-response.md) (PharmGKB; single-study notes in [drug-response-level3.md](../genetics/drug-response-level3.md))`, `- [Trait associations](../genetics/traits.md) (GWAS Catalog)`, `- \`variants.jsonl\`: every variant with a finding, all three sources together (${all.length.toLocaleString()} variants)`, '',
      `How far to trust it: the raw data is "for research, educational and informational use" (23andMe's words). Common variants are called accurately; rare ones often aren't. ClinVar significance is only as good as its review stars. Drug-response notes come from single variants, while many drug genes need full star-allele typing. Trait associations are small effects in big populations. A clinical test is the way to confirm anything that would change a decision.`, ''].join('\n'));
    console.log(`  wrote ${p.out}/ (${all.length} variants with findings)`);
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
