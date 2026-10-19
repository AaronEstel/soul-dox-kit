#!/usr/bin/env node
// Build Immich upload metadata for OpenAI/ChatGPT export images.
// Maps each file-*.dat → timestamp, role (user upload vs DALL-E generated),
// conversation title, and optional DALL-E prompt.
//
// Output: meta/upload-metadata-openai.json

const fs = require('fs');
const path = require('path');
const { DATA, RAW } = require('./lib/paths');

const OPENAI_DIR = path.join(RAW, 'llm-chats/OpenAI/extracted');
const OUT_FILE = path.join(DATA, 'meta/upload-metadata-openai.json');
const RAW_ROOT = DATA;

function relPath(absPath) {
  return absPath.slice(RAW_ROOT.length + 1).replace(/\\/g, '/');
}

function toISOTimestamp(unixSec) {
  if (!unixSec) return null;
  return new Date(unixSec * 1000).toISOString();
}

function main() {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(OPENAI_DIR, 'conversation_asset_file_names.json'), 'utf8')
  );

  // Image extensions we care about
  const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
  const imageFiles = Object.entries(manifest).filter(([, name]) => {
    const ext = '.' + name.split('.').pop().toLowerCase();
    return IMAGE_EXTS.has(ext);
  });
  console.log(`Manifest: ${Object.keys(manifest).length} total files, ${imageFiles.length} images`);

  // Rename .dat files to their proper image extension so immich-upload.js can find them
  let renamed = 0, alreadyRenamed = 0;
  for (const [datKey, origName] of imageFiles) {
    const ext = '.' + origName.split('.').pop().toLowerCase();
    const datPath = path.join(OPENAI_DIR, datKey);
    const newPath = datPath.replace(/\.dat$/, ext);
    if (!fs.existsSync(datPath) && fs.existsSync(newPath)) { alreadyRenamed++; continue; }
    if (!fs.existsSync(datPath)) continue;
    fs.renameSync(datPath, newPath);
    renamed++;
  }
  console.log(`Renamed ${renamed} .dat → image files (${alreadyRenamed} already done)`);

  // Build lookup: fileId (no .dat) → { role, ts, convTitle, dallePrompt }
  const fileInfo = {};

  const convFiles = fs.readdirSync(OPENAI_DIR)
    .filter(f => f.startsWith('conversations-') && f.endsWith('.json'))
    .sort();

  for (const cf of convFiles) {
    const convos = JSON.parse(fs.readFileSync(path.join(OPENAI_DIR, cf), 'utf8'));
    for (const c of convos) {
      const convTime = c.create_time;
      const msgs = Object.values(c.mapping || {});

      // Build a map of dalle prompts: message_id → prompt
      // DALL-E calls appear as tool messages after a dalle.text2im function call
      const dallePrompts = {};
      for (const m of msgs) {
        const msg = m.message;
        if (!msg) continue;
        const content = msg.content;
        if (!content) continue;
        // Tool call result message — look for image_gen_title or dalle prompt in parent
        if (msg.author?.role === 'tool' && content.content_type === 'tether_browsing_display') continue;
        // Check for dalle.text2im in function call
        if (content.parts) {
          for (const p of content.parts) {
            if (typeof p === 'object' && p?.image_gen_title) {
              dallePrompts[msg.id] = p.image_gen_title;
            }
          }
        }
        // Also check metadata for dalle info
        if (msg.metadata?.dalle) {
          dallePrompts[msg.id] = msg.metadata.dalle.prompt || msg.metadata.dalle.image_gen_title || '';
        }
      }

      for (const m of msgs) {
        const msg = m.message;
        if (!msg) continue;
        const role = msg.author?.role;
        const ts = msg.create_time || convTime;
        const content = msg.content;
        if (!content) continue;

        // Scan parts for asset_pointer references
        const parts = content.parts || [];
        for (const p of parts) {
          if (typeof p !== 'object' || !p) continue;
          if (p.asset_pointer) {
            const fileId = p.asset_pointer.replace('file-service://', '');
            const key = fileId + '.dat';
            if (manifest[key] && !fileInfo[fileId]) {
              fileInfo[fileId] = {
                role,
                ts,
                convTitle: c.title || '',
                dallePrompt: dallePrompts[msg.id] || null,
              };
            }
          }
        }

        // Also scan metadata.attachments
        const attachments = msg.metadata?.attachments || [];
        for (const a of attachments) {
          if (!a.id) continue;
          const key = a.id + '.dat';
          if (manifest[key] && !fileInfo[a.id]) {
            fileInfo[a.id] = {
              role,
              ts,
              convTitle: c.title || '',
              dallePrompt: null,
              mimeType: a.mimeType,
            };
          }
        }

        // Pattern: content.data["image/vnd.openai.fileservice.png"] = "file-service://file-XXX"
        if (content.data) {
          for (const val of Object.values(content.data)) {
            const str = typeof val === 'string' ? val : JSON.stringify(val);
            const m = str.match(/file-service:\/\/(file-[A-Za-z0-9]+)/);
            if (m) {
              const fileId = m[1];
              const key = fileId + '.dat';
              if (manifest[key] && !fileInfo[fileId]) {
                fileInfo[fileId] = { role, ts, convTitle: c.title || '', dallePrompt: null };
              }
            }
          }
        }

        // Pattern: asset_pointer with sediment:// scheme (file_ with underscores)
        for (const p of parts) {
          if (typeof p !== 'object' || !p) continue;
          if (p.asset_pointer && p.asset_pointer.startsWith('sediment://')) {
            const fileId = p.asset_pointer.replace('sediment://', '');
            const key = fileId + '.dat';
            if (manifest[key] && !fileInfo[fileId]) {
              fileInfo[fileId] = { role, ts, convTitle: c.title || '', dallePrompt: null };
            }
          }
        }
      }
    }
  }

  console.log(`Mapped to conversations: ${Object.keys(fileInfo).length}`);
  const byRole = {};
  for (const { role } of Object.values(fileInfo)) byRole[role] = (byRole[role] || 0) + 1;
  console.log('By role:', byRole);

  // Build metadata output
  const output = {};
  let generated = 0, uploaded = 0, unknown = 0;

  for (const [datKey, origName] of imageFiles) {
    const fileId = datKey.replace('.dat', '');
    const ext = '.' + origName.split('.').pop().toLowerCase();
    const datPath = path.join(OPENAI_DIR, datKey);
    const imagePath = datPath.replace(/\.dat$/, ext);
    if (!fs.existsSync(imagePath)) continue;

    const rel = relPath(imagePath);
    const info = fileInfo[fileId];
    const ts = info ? toISOTimestamp(info.ts) : null;
    const isGenerated = info?.role === 'tool' || info?.role === 'assistant';
    const isUpload = info?.role === 'user';

    const tags = ['openai', 'chatgpt'];
    if (isGenerated) { tags.push('generated-image', 'dalle'); generated++; }
    else if (isUpload) { tags.push('user-upload'); uploaded++; }
    else unknown++;

    const albumName = isGenerated ? 'openai/dalle-generated' : 'openai/uploads';
    const desc = info?.dallePrompt
      ? `DALL-E: ${info.dallePrompt.slice(0, 200)}`
      : info?.convTitle
      ? `ChatGPT: ${info.convTitle.slice(0, 100)}`
      : null;

    const entry = { tags, albums: [albumName] };
    if (ts) entry.timestamp = ts;
    if (desc) entry.description = desc;

    output[rel] = entry;
  }

  fs.writeFileSync(OUT_FILE, JSON.stringify(output, null, 2));

  console.log(`\nOutput: ${Object.keys(output).length} image files`);
  console.log(`  DALL-E generated: ${generated}`);
  console.log(`  User uploads: ${uploaded}`);
  console.log(`  Role unknown: ${unknown}`);
  console.log(`Written to ${OUT_FILE}`);
}

main();
