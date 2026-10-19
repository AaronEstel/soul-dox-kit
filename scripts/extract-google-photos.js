#!/usr/bin/env node
// Extract Google Photos Takeout zip files, sanitizing folder names for Windows
// (strips trailing spaces, replaces other invalid chars).
// Processes one zip at a time to manage disk space.
//
// Usage:
//   node scripts/extract-google-photos.js --zip=<file> [--out=<dir>] [--dry-run]
//
// Default out dir: _raw/google/extracted

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { DATA } = require('./lib/paths');

const ROOT = DATA;

const flags = process.argv.slice(2);
const zipFlag = flags.find(f => f.startsWith('--zip='));
const outFlag = flags.find(f => f.startsWith('--out='));
const DRY_RUN = flags.includes('--dry-run');

if (!zipFlag) {
  console.error('Usage: node extract-google-photos.js --zip=<file> [--out=<dir>] [--dry-run]');
  process.exit(1);
}

const ZIP_PATH = path.resolve(zipFlag.split('=').slice(1).join('='));
const OUT_DIR = outFlag
  ? path.resolve(outFlag.split('=').slice(1).join('='))
  : path.join(ROOT, '_raw/google/extracted');

if (!fs.existsSync(ZIP_PATH)) {
  console.error(`Zip not found: ${ZIP_PATH}`);
  process.exit(1);
}

// Sanitize a path component for Windows
function sanitizeName(name) {
  return name
    .trimEnd()                          // remove trailing spaces (Windows can't handle them)
    .replace(/[<>:"|?*\x00-\x1f]/g, '_') // replace other invalid chars
    || '_';
}

function sanitizePath(zipEntryName) {
  return zipEntryName
    .split('/')
    .map(sanitizeName)
    .join(path.sep);
}

async function main() {
  if (DRY_RUN) console.log('[DRY RUN]\n');
  console.log(`Extracting: ${path.basename(ZIP_PATH)}`);
  console.log(`To: ${OUT_DIR}\n`);

  // Use .NET ZipFile via a PowerShell child process — Node has no built-in zip streaming
  // Instead, use the adm-zip or yauzl package if available, otherwise fall back to PS
  let yauzl;
  try { yauzl = require('yauzl'); } catch {}

  if (yauzl) {
    await extractWithYauzl(yauzl);
  } else {
    await extractWithDotNet();
  }
}

function extractWithDotNet() {
  // PowerShell script that extracts with name sanitization
  const ps = `
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead('${ZIP_PATH.replace(/\\/g, '\\\\')}')
$outDir = '${OUT_DIR.replace(/\\/g, '\\\\')}'
$total = $zip.Entries.Count
$i = 0; $ok = 0; $skip = 0; $fail = 0
foreach ($entry in $zip.Entries) {
  $i++
  if ($i % 500 -eq 0) { Write-Host "$i/$total entries processed..." }
  # Sanitize path: trim trailing spaces from each component
  $parts = $entry.FullName -split '/'
  $sanitized = ($parts | ForEach-Object { $_.TrimEnd() }) -join [IO.Path]::DirectorySeparatorChar
  $destPath = Join-Path $outDir $sanitized
  # Skip directories (they end with /)
  if ($entry.FullName.EndsWith('/')) {
    if (-not (Test-Path $destPath)) { New-Item -ItemType Directory -Path $destPath -Force | Out-Null }
    continue
  }
  $destDir = Split-Path $destPath -Parent
  if (-not (Test-Path $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
  if (Test-Path $destPath) { $skip++; continue }
  try {
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath)
    $ok++
  } catch {
    Write-Host "FAIL: $($entry.FullName): $_"
    $fail++
  }
}
$zip.Dispose()
Write-Host "Done: $ok extracted, $skip skipped, $fail failed"
`.trim();

  const tmpScript = path.join(ROOT, '_tmp_extract.ps1');
  fs.writeFileSync(tmpScript, ps, 'utf8');
  try {
    console.log('Using .NET ZipFile (PowerShell)...');
    execSync(`powershell -NonInteractive -File "${tmpScript}"`, { stdio: 'inherit' });
  } finally {
    fs.unlinkSync(tmpScript);
  }
}

async function extractWithYauzl(yauzl) {
  return new Promise((resolve, reject) => {
    console.log('Using yauzl...');
    yauzl.open(ZIP_PATH, { lazyEntries: true }, (err, zipfile) => {
      if (err) return reject(err);

      let ok = 0, skipped = 0, failed = 0;
      zipfile.readEntry();

      zipfile.on('entry', entry => {
        const sanitized = sanitizePath(entry.fileName);
        const destPath = path.join(OUT_DIR, sanitized);

        if (entry.fileName.endsWith('/')) {
          if (!DRY_RUN) fs.mkdirSync(destPath, { recursive: true });
          zipfile.readEntry();
          return;
        }

        if (!DRY_RUN && fs.existsSync(destPath)) {
          skipped++;
          zipfile.readEntry();
          return;
        }

        if (DRY_RUN) { ok++; zipfile.readEntry(); return; }

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        zipfile.openReadStream(entry, (err, readStream) => {
          if (err) { failed++; zipfile.readEntry(); return; }
          const out = fs.createWriteStream(destPath);
          readStream.pipe(out);
          out.on('close', () => { ok++; zipfile.readEntry(); });
          out.on('error', () => { failed++; zipfile.readEntry(); });
        });
      });

      zipfile.on('end', () => {
        console.log(`Done: ${ok} extracted, ${skipped} skipped, ${failed} failed`);
        resolve();
      });
      zipfile.on('error', reject);
    });
  });
}

main().catch(e => { console.error(e.message); process.exit(1); });
