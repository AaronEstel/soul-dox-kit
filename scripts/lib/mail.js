// Reading an email message: its headers, its text (the plain-text part, or the HTML's text) and what the sender
// wrote in it. Used by scripts/parse-gmail.js (Google Takeout's mbox) and scripts/fetch-gmail.js (IMAP).

const MAX_BODY = 4000;   // characters of a message kept

// MIME encoded words: =?UTF-8?B?...?= or =?UTF-8?Q?...?=
function decodeMime(s) {
  if (!s) return '';
  return s.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, _cs, enc, text) => {
    try {
      if (enc.toUpperCase() === 'B') return Buffer.from(text, 'base64').toString('utf8');
      return text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (__, h) => String.fromCharCode(parseInt(h, 16)));
    } catch { return text; }
  }).trim();
}
// a From/To header's display name, else its address
function nameOf(v) {
  if (!v) return '';
  const named = v.match(/"([^"]+)"\s*</) || v.match(/^([^<"@,]+?)\s*</);
  if (named) return named[1].trim();
  const email = v.match(/<([^>]+)>/) || v.match(/([^\s,]+@[^\s,]+)/);
  return email ? email[1].trim() : v.trim();
}

// --- the text of a message: its plain-text part (or its HTML's text), decoded ---
const param = (v, name) => ((v || '').match(new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, 'i')) || [])[1] || '';
function decodeBytes(body, cte) {
  cte = (cte || '').toLowerCase().trim();
  if (cte === 'base64') return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (cte === 'quoted-printable') {
    const s = body.replace(/=\r?\n/g, ''), bytes = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
      else bytes.push(...Buffer.from(s[i], 'utf8'));
    }
    return Buffer.from(bytes);
  }
  return Buffer.from(body, 'utf8');
}
function asText(buf, charset) {
  try { return new TextDecoder((charset || 'utf-8').toLowerCase()).decode(buf); } catch { return buf.toString('utf8'); }
}
// headers of a part (lines up to the first blank one) -> { headers, body }
function splitPart(text) {
  const at = text.search(/\r?\n\r?\n/);
  const rawHead = at < 0 ? text : text.slice(0, at), body = at < 0 ? '' : text.slice(at).replace(/^\r?\n\r?\n/, '');
  const headers = {};
  let key = null;
  for (const l of rawHead.split(/\r?\n/)) {
    if ((l[0] === ' ' || l[0] === '\t') && key) { headers[key] += ` ${l.trim()}`; continue; }
    const c = l.indexOf(':');
    if (c > 0) { key = l.slice(0, c).toLowerCase(); headers[key] = l.slice(c + 1).trim(); }
  }
  return { headers, body };
}
// { plain, html } found in a part, recursing into multiparts
function textOf(headers, body, found = {}) {
  const ct = (headers['content-type'] || 'text/plain').toLowerCase();
  if (ct.startsWith('multipart/')) {
    const b = param(headers['content-type'], 'boundary');
    if (!b) return found;
    for (const chunk of body.split(`--${b}`).slice(1)) {
      if (chunk.startsWith('--')) break;
      const p = splitPart(chunk.replace(/^\r?\n/, ''));
      textOf(p.headers, p.body, found);
    }
    return found;
  }
  if (/attachment/i.test(headers['content-disposition'] || '')) return found;
  if (ct.startsWith('text/plain') && found.plain == null) found.plain = asText(decodeBytes(body, headers['content-transfer-encoding']), param(ct, 'charset'));
  else if (ct.startsWith('text/html') && found.html == null) found.html = asText(decodeBytes(body, headers['content-transfer-encoding']), param(ct, 'charset'));
  return found;
}
const fromHtml = (h) => h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
  .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
// what the sender wrote: the quoted message, the forwarded one and the signature cut off
function ownWords(text) {
  const lines = text.replace(/\r/g, '').split('\n'), keep = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*>/.test(l)) continue;
    if (/^On .{6,200}wrote:\s*$/.test(l) || (/^On .{6,200}$/.test(l) && /wrote:\s*$/.test(lines[i + 1] || '') && (lines[i + 1] || '').length < 120)) break;
    if (/^-{2,}\s*(Original Message|Forwarded message)/i.test(l) || /^_{20,}$/.test(l.trim()) || /^From: .+/.test(l) && /^(Sent|Date): /.test(lines[i + 1] || '')) {
      if (/Forwarded/i.test(l)) keep.push('[forwarded a message]');
      break;
    }
    if (l === '-- ' || l === '--') break;   // a signature
    if (/^Sent from my (iPhone|iPad|Android|phone|Samsung|Galaxy)/i.test(l.trim()) || /^Get Outlook for /i.test(l.trim())) continue;
    keep.push(l);
  }
  const s = keep.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return s.length <= MAX_BODY ? s : `${s.slice(0, MAX_BODY).replace(/\s+\S*$/, '')}…`;
}
// the words of a whole message (headers and body as one string)
function messageText(headers, body) {
  const found = textOf(headers, body);
  return ownWords(found.plain != null ? found.plain : found.html != null ? fromHtml(found.html) : '');
}

module.exports = { decodeMime, nameOf, splitPart, textOf, fromHtml, ownWords, messageText };
