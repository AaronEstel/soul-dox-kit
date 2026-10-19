// Transcripts of voice messages and recordings: scripts/transcribe-audio.py writes "<file>.txt" beside each audio
// file. Readers (source-dump.js and the messenger libraries) show a voice message as [voice message: "…"] when it
// has one, and as their usual marker when it doesn't.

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

module.exports = { transcript, voiceTag, videoTag };
