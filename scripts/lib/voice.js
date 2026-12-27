// Transcripts of voice messages and recordings: scripts/transcribe-audio.py writes "<file>.txt" beside each audio
// file. Readers (source-dump.js and the messenger libraries) show a voice message as [voice message: "…"] when it
// has one, and as their usual marker when it doesn't. Image captions work the same way: scripts/caption-images.js
// writes "<file>.caption.txt" beside each image it captions.

const fs = require('fs');

// What Whisper says for silence or noise, and nothing else
const HALLUCINATION = /^([.\s…]+|thank you\.?|thanks for watching!?|you|bye\.?|\.+|music|♪+|\[music\]|\(music\)|subtitles by .*|please subscribe.*)$/i;

function transcript(file) {
  let t;
  try { t = fs.readFileSync(`${file}.txt`, 'utf8').replace(/\s+/g, ' ').trim(); } catch { return null; }
  return t && !HALLUCINATION.test(t) ? t : null;
}

function voiceTag(file, fallback = '[audio]') {
  const t = file && transcript(file);
  return t ? `[voice message: "${t}"]` : fallback;
}

// A video whose soundtrack has speech: [video, saying: "…"]
function videoTag(file, fallback = '[video]') {
  const t = file && transcript(file);
  return t ? `[video, saying: "${t}"]` : fallback;
}

// A photo's caption from the captioning pipeline, or null
function caption(file) {
  try { return fs.readFileSync(`${file}.caption.txt`, 'utf8').replace(/\s+/g, ' ').trim() || null; } catch { return null; }
}

// A document sent as an attachment (a PDF, a Word file, a text file): media-list.js --documents writes its text to
// "<file>.doc.txt" beside it, and readers show the start of it where it was sent. A sidecar of the kit's own is
// never a document.
const DOCUMENT = /\.(pdf|docx?|rtf|odt|md|txt|text)$/i;
const SIDECAR = /\.(caption|doc)\.txt$/i;
const isDocument = (file) => Boolean(file) && DOCUMENT.test(file) && !SIDECAR.test(file);
const DOC_SHOWN = 1500;
function docText(file) {
  try { return fs.readFileSync(`${file}.doc.txt`, 'utf8').replace(/\s+/g, ' ').trim() || null; } catch { return null; }
}
// [document "lease.pdf": "the first 1,500 characters … (2,340 words in all)"], or the fallback when it hasn't been read
function docTag(file, fallback = '[file]') {
  const t = file && docText(file);
  if (!t) return fallback;
  const name = require('path').basename(file).replace(/^[0-9a-f]{8}_(?=.)/i, '');   // Messenger prefixes its files with a hash
  const words = t.split(' ').length;
  return t.length <= DOC_SHOWN ? `[document "${name}": "${t}"]` : `[document "${name}": "${t.slice(0, DOC_SHOWN).replace(/\s+\S*$/, '')} …" (${words.toLocaleString('en-US')} words in all)]`;
}

module.exports = { transcript, voiceTag, videoTag, caption, isDocument, docText, docTag, SIDECAR };
