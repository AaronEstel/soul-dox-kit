// Text messages from an LG feature phone (such as the LG 900G), exported on the phone itself to
// _raw/<config.devices.lgSms>/internal/Others/Text message_*.txt (UTF-16LE, one block per message:
// "From : <number>" or "To : <number>[; <number>]", "Date : MM/DD/YYYY hh:mm am", "Contents :", text).
//
// The phone's exporter writes every message twice: either the whole text doubled ("AB" + "AB") or, for
// long messages it wrapped at ~160 characters, each wrapped line doubled. Both are undone here.
// Numbers are identifiers and stay in _raw: numbers.json in the phone's folder maps each 10-digit number to a
// display name (null for unknown numbers and service short codes).
// Times are the phone's local time.

const fs = require('fs');
const path = require('path');
const config = require('./config');

// The phone's folder under _raw (config.devices.lgSms), e.g. 'old-devices/lg-phone'.
const DIR = config.devices.lgSms;

function undouble(text) {
  const t = text.replace(/\r/g, '').replace(/\s+$/, '');
  if (!t) return '';
  // whole text doubled, possibly with a space or newline between the copies
  for (let k = Math.floor(t.length / 2) - 1; k <= Math.ceil(t.length / 2) + 1; k++) {
    if (k > 0 && t.slice(0, k).trim() && t.slice(0, k).trim() === t.slice(k).trim()) return t.slice(0, k).trim();
  }
  // each wrapped line doubled
  return t.split('\n').map(line => {
    const s = line.replace(/\s+$/, '');
    for (let k = Math.floor(s.length / 2) - 1; k <= Math.ceil(s.length / 2) + 1; k++) {
      if (k > 0 && s.slice(0, k).trim() === s.slice(k).trim()) return s.slice(0, k);
    }
    return s;
  }).join('').trim();
}

function loadLgTexts(RAW) {
  if (!DIR) return [];   // no such phone in the config
  const dir = path.join(RAW, DIR, 'internal', 'Others');
  if (!fs.existsSync(dir)) return [];
  const numbersFile = path.join(RAW, DIR, 'numbers.json');
  const names = fs.existsSync(numbersFile) ? JSON.parse(fs.readFileSync(numbersFile, 'utf8')) : {};
  const out = [];
  for (const f of fs.readdirSync(dir).filter(f => /^Text message_.*\.txt$/.test(f) && !f.includes('.utf8.'))) {
    const raw = fs.readFileSync(path.join(dir, f));
    const text = (raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8')).replace(/^﻿/, '');
    const re = /^(From|To) : (.*)\r?\nDate : (\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d) (am|pm)\r?\nContents : \r?\n([\s\S]*?)(?=\r?\n\r?\n(?:From|To) : |\s*(?![\s\S]))/gm;
    for (const m of text.matchAll(re)) {
      let h = +m[6] % 12;
      if (m[8] === 'pm') h += 12;
      const ms = Date.parse(`${m[5]}-${m[3]}-${m[4]}T${String(h).padStart(2, '0')}:${m[7]}:00-04:00`);
      const people = m[2].split(';').map(n => n.replace(/\D/g, '').slice(-10)).filter(Boolean)
        .map(n => (n in names ? names[n] : undefined) ?? 'an unknown number');
      out.push({ ms, sent: m[1] === 'To', people, text: undouble(m[9]), file: `${DIR}/internal/Others/${f}` });
    }
  }
  return out.sort((a, b) => a.ms - b.ms);
}

module.exports = { loadLgTexts, undouble };
