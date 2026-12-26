// Masks personal identifiers in archive text. Used by redact-pii.js and by the parsers' append step,
// so re-running a parser produces lines that match the already-masked ones.
//
// Masked: email addresses (organizational senders keep their domain), street numbers and unit numbers,
// phone numbers, Amazon order numbers, one-time/verification/confirmation codes, card endings,
// shipping tracking numbers, Zoom meeting links, Skype usernames, Facebook Ads account IDs, the
// profile IDs in Facebook mention tags, senders named after a street address (config.pii.replacements),
// Nintendo friend codes, user IDs in links, and the app usernames (Discord, TikTok, Instagram) of people in the archive,
// which become their names. meta/aliases.json keeps the handle-to-person mapping for tracing.
// Twitter handles are kept: the archive is organized around them.
//
// The personal parts (the owner's addresses, people's handles, home streets, nearby towns) come from
// config.pii in the data repo's soul-dox.config.js.

const config = require('./config');

const KNOWN_EMAILS = config.pii.knownEmails;
// App usernames of people in the archive -> who they are. Matched case-sensitively as a whole handle,
// with or without "@". Online-only acquaintances known by their handle are not listed.
const KNOWN_HANDLES = config.pii.knownHandles;
const HANDLE_KEYS = Object.keys(KNOWN_HANDLES);
const HANDLE_RE = HANDLE_KEYS.length ? new RegExp(`(^|[^A-Za-z0-9_.])@?(${HANDLE_KEYS.map(h => h.replace(/[.]/g, '\\.')).join('|')})(?![A-Za-z0-9_])`, 'g') : null;
// "(handle)" labels whose bare word is too common to mask everywhere: { '(handle)': '(Name)' }.
const PAREN_HANDLES = config.pii.parenHandles;
const PAREN_KEYS = Object.keys(PAREN_HANDLES);
const PAREN_RE = PAREN_KEYS.length ? new RegExp(PAREN_KEYS.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g') : null;
const NEVER = /(?!)/g;

// Mail providers whose addresses identify a person rather than an organization.
// config.pii.personalMailDomains adds more (regex source strings, e.g. a university's mail host).
const PERSONAL_DOMAINS = new RegExp(`^(${['gmail', 'googlemail', 'yahoo', 'ymail', 'hotmail', 'live', 'msn', 'outlook', 'aol', 'icloud', 'me', 'mac', 'comcast', 'sbcglobal', 'att', 'verizon', 'protonmail', 'proton', 'gmx', 'mail', ...config.pii.personalMailDomains].join('|')})\\.[a-z.]+$`, 'i');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
function maskEmail(addr) {
  const lower = addr.toLowerCase();
  for (const [k, label] of Object.entries(KNOWN_EMAILS)) if (lower === k || lower.startsWith(k + '.')) return label + addr.slice(k.length);
  const at = addr.indexOf('@');
  const local = addr.slice(0, at);
  let domain = addr.slice(at + 1);
  // "x.ics" style file names: keep the extension outside the mask
  let ext = '';
  const m = domain.match(/^(.*\.(?:com|net|org|edu|io|gov|co|us))(\.[a-z]{2,4})$/i);
  if (m) { domain = m[1]; ext = m[2]; }
  if (PERSONAL_DOMAINS.test(domain)) return '[email]' + ext;
  if (/^googlegroups\.com$/i.test(domain)) return `${local.replace(/\+.*$/, '')} (Google Group)` + ext;
  return domain + ext;
}

const STREET_SUFFIX = '(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Blvd|Boulevard|Ln|Lane|Way|Ct|Court|Trl|Trail|Pl|Place|Plaza|Pkwy|Parkway|Cir|Circle|Hwy|Highway|Ter|Terrace|Pike)';
const STREET = new RegExp(`\\b\\d{2,6}(?:-\\d{2,6})? ((?:(?:[NS][EW]|[NSEW])\\.? )?(?:[A-Z][A-Za-z]+|\\d{1,3}(?:st|nd|rd|th))(?: [A-Z][A-Za-z]+| \\d{1,3}(?= [A-Z]))* ${STREET_SUFFIX}\\b\\.?)(?:,? (?:#\\s?|(?:[Aa]pt|[Uu]nit|[Ss]uite|[Ss]te)\\.? ?#?)[A-Z0-9]{1,5}\\b)?`, 'g');
// The same in lowercase or all caps ("4821 MAPLE HWY", "1207 cedar trl", "310 east hill road"). Words that
// make "500 in court" or "300 mile trail" read as a quantity rather than an address stop the match.
const NOT_STREET_WORD = '(?:in|on|the|a|an|to|of|for|per|at|by|from|my|our|your|his|her|their|its|this|that|and|or|is|was|are|were|more|other|each|every|new|old|big|mile|miles|km|feet|ft|hour|hours|minute|minutes|min|mph|people|person|dollars?|times|days|years|words|lbs|external|hard|flash|thumb|usb|disk|test|best|correct|right|wrong|easy|easiest|fastest|better|good|simple|there|only|any|no)';
const LOOSE_STREET = new RegExp(`\\b\\d{3,6} ((?:(?:[NS][EW]|[NSEW]|north|south|east|west)\\.? )?(?!${NOT_STREET_WORD}\\b)(?:[A-Za-z]+|\\d{1,3}(?:st|nd|rd|th))(?: (?!${NOT_STREET_WORD}\\b)[A-Za-z]+)? (st|street|ave|avenue|rd|road|dr|drive|ln|lane|blvd|boulevard|ct|court|trl|trail|pkwy|parkway|hwy|highway|cir|circle|ter|terrace|pike|way|pl|place|plaza)\\b\\.?)((?:,? (?:apt|unit|suite|ste)\\.? ?#?[a-z0-9]{1,5}| #?\\d{1,4})\\b)?`, 'gi');

// A calendar is named after its owner's address: "[Jane's calendar]", "Sam's calendar.ics".
function calendarName(addr) {
  const label = maskEmail(addr);
  const who = label.match(/^\[(\w+)'s email\]$/);
  return who ? `${who[1]}'s calendar` : label.replace(/^\[|\]$/g, '');
}

// Nearby towns and the family's suffix-less streets, as regex alternations (config.pii.localPlaces, streetNames).
const LOCAL_PLACES = config.pii.localPlaces.join('|');
const STREET_NAMES = config.pii.streetNames.join('|');

function maskPII(text) {
  if (typeof text !== 'string') return text;
  // a message that is nothing but a number is an answer to "what's your social?" or "remind me your pin?"
  // (a year stays: "2015")
  // (also with a word or two before it: "Or 1234", "it's 1234", "maybe 1234?")
  if (/^\s*(?:(?:or|maybe|it'?s|its|is|try|and|pin|code)\s+){0,2}\d{4,12}\s*[.?!]?\s*$/i.test(text) && !/^\s*(?:\w+\s+){0,2}(?:19|20)\d{2}\s*[.?!]?\s*$/.test(text)) return text.replace(/\d{4,12}/, '[number]');
  return text
    // Two-factor setup links carry the shared secret (and the account's email): drop the whole URL, before the
    // email in it is masked and the bracket breaks the link up
    .replace(/otpauth:\/\/[^\s"'<>)\]]+/gi, '[2FA setup link]')
    // An account's backup codes saved in a note: two or more 16-character blocks in a row, or 8 to 10 digit ones
    // after the words
    .replace(/\b[A-Z2-7]{16}(?:[\s,;]+[A-Z2-7]{16})+\b/g, '[recovery codes]')
    // the same as a key printed in groups of four (six or more groups, with digits among them)
    .replace(/(?<![A-Za-z0-9])(?=[A-Z#=+ ]*\d)(?=[0-9#=+ ]*[A-Z])[A-Z0-9#=+]{4}(?: [A-Z0-9#=+]{4}){5,}(?![A-Za-z0-9])/g, '[recovery key]')
    .replace(/(\b(?:recovery|backup) codes?\b[^\n]{0,40}?)\b(?:[A-Za-z0-9]{4}[ -]?[A-Za-z0-9]{4,6})(?:[\s,;]+[A-Za-z0-9]{4}[ -]?[A-Za-z0-9]{4,6}){2,}\b/gi, '$1[recovery codes]')
    // Android "intent://" links logged by My Activity: directions carry the address typed, the rest a long token
    .replace(/intent:\/\/(?:www\.)?google\.com\/maps\/[^\s;"'<>)\]]*/gi, '[Google Maps link]')
    .replace(/(intent:\/\/[^\s;"'<>)\]&]*)&[^\s;"'<>)\]]*/gi, '$1')
    // a support ticket in a subject ("Re: ACCESS-1234567: Regain access"), a booking code after "confirmation",
    // a payments account number in three groups of four, a game key in a store's redeem page title
    .replace(/\b([A-Z]{3,10})-\d{6,}\b(?=:)/g, '$1-[number]')
    .replace(/(\b[Cc]onfirmation\s*(?:[–—-]\s*|for\s+)?)(?=[A-Z0-9]*\d|[A-Z]{6}\b)[A-Z0-9]{6}\b(?=["”\s]|$)/g, '$1[code]')
    .replace(/(\bpayment for )\d{4}-\d{4}-\d{4}\b/gi, '$1[account]')
    .replace(/(\bgog\.com:? ?(?:\/?redeem\/)?)(?=[A-Z0-9]*\d)[A-Z0-9]{12,}\b/g, '$1[code]')
    // an invitation link's token (a Spotify family plan, a Discord or Telegram invite stays a link without it)
    .replace(/(\bspotify\.com\/[^\s"'<>)\]]*?invite[^\s"'<>)\]]*?\/)[A-Za-z0-9_-]{8,}[^\s"'<>)\]]*/gi, '$1[invite]')
    // a Drive folder's id in a Drive search ("directparent:1AbC…")
    .replace(/(\bdirectparent:)[A-Za-z0-9_-]{10,}/g, '$1[folder]')
    // a calendar entry's place given as a street address: "**Dentist** at 123 river st"
    .replace(/(\*\* at )\d{1,6} (?=[^\n*—]{0,30}?(?:st|street|ave|avenue|rd|road|dr|drive|blvd|ln|lane|way|ct|court|hwy|highway)\b)/gi, '$1')
    // the same on a line of its own inside a longer message ("Thanks!\n\n1234")
    .replace(/^[ \t]*(?!(?:19|20)\d{2}[ \t]*$)\d{4,12}[ \t]*$/gm, '[number]')
    .replace(/(\*\*Google Calendar\*\* )\[([^\]\s]+@[^\]\s]+)\]/g, (m, p, addr) => `${p}[${calendarName(addr)}]`)
    .replace(/([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\.ics\b/g, (m, addr) => `${calendarName(addr)}.ics`)
    .replace(/https?:\/\/[\w.-]*zoom\.us\/j\/[^\s)\]>"']+/g, '[Zoom link]')
    .replace(/[\w.-]*zoom\.us\/j\/\d+(?:\?pwd=[A-Za-z0-9]+)?/g, '[Zoom link]')
    .replace(EMAIL, maskEmail)
    // addresses cut off or broken by subject-line truncation ("x@gmail", "x@gmail .com")
    .replace(/\b[A-Za-z0-9._%+-]+@\s?(?:gmail|yahoo|hotmail|outlook|aol|icloud)\b(?:\s?\.\s?com\b)?/gi, a => maskEmail(a.replace(/\s/g, '').replace(/@(\w+)$/, '@$1.com')))
    .replace(/\b(order)\s*#?\s?[0-9D]\d{2}-\d{7}-\d{7}\b/gi, '$1')
    .replace(/#?\s?\b[0-9D]\d{2}-\d{7}-\d{7}\b/g, '[order]')
    .replace(/(?<![\d-])(?:\+?1[ .-]?)?\(?\d{3}\)?(?:[ .-]| [.-] )\d{3}(?:[ .-]| [.-] )\d{4}(?![\d-])/g, '[phone]')
    // with nothing after the bracketed area code: "(555)555-0123"
    .replace(/(?<![\d-])(?:\+?1[ .-]?)?\(\d{3}\)\d{3}[ .-]?\d{4}(?![\d-])/g, '[phone]')
    .replace(/(?<![\w/=])\+\d{10,14}\b/g, '[phone]')
    .replace(/(Etsy Purchase from [^()]{1,60}\()\d{8,12}\)/g, '$1[order])')
    // ten digits run together and standing alone, as texted or searched ("his number is 5555550123",
    // "Keep: 5555550124 —"); IDs inside page titles and links ("zillow.com: 5555550125 zpid") are left alone
    .replace(/(^|["“(]|: |\bis |\bnumber:? |\bcall,? |\btext,? |\bat |\bcraigslist |— )1?[2-9]\d{2}[2-9]\d{6}(?=$|["”)]| —|[.,;!?](?:\s|$))/gm, '$1[phone]')
    .replace(/\b(Skype(?: ID| name)?:\s*)[\w.-]+/gi, '$1[username]')
    // the data repo's own literal fixes (config.pii.replacements), e.g. a landlord that mails as its street address
    .replace(/^[\s\S]*$/, all => config.pii.replacements.reduce((t, [re, to]) => t.replace(re, to), all))
    // El Camino Real has no street suffix: "1500 W El Camino Real, Suite 100" -> "W El Camino Real"
    .replace(/\b\d{2,6} ((?:[NSEW]\.? )?El Camino Real)\b(?:,? (?:Suite|Ste|#)\.? ?[A-Z0-9]{1,5}\b)?/gi, '$1')
    .replace(STREET, (m, street) => (/^- \*\*Spotify/.test(text) ? m : street)) // band names like "11 Acorn Lane"
    // a number after a highway is its route ("US HWY 31"); after any other street it's a unit ("ELM BLVD 218")
    .replace(LOOSE_STREET, (m, street, suffix, unit) => (/^- \*\*Spotify/.test(text) ? m : street + (unit && /^h/i.test(suffix) ? unit : '')))
    // Google My Activity search and Maps lines only: addresses typed without a street suffix ("1200 maple
    // springfield", "455 Main, Springfield"): drop the house number when a street word is followed by a comma or a nearby city
    .replace(new RegExp(`\\b\\d{2,6}\\s+(?=(?:[NSEWnsew]\\.?\\s+)?(?!(?:best|top|hour|hours|cheap|internet|things|ways|art|day|days|year|years|minute|minutes|mile|miles|steps)\\b)[A-Za-z]+(?:\\s+[A-Za-z]+)?(?:\\s*,${LOCAL_PLACES ? `|\\s+(?:${LOCAL_PLACES})\\b` : ''}))`, 'gi'), (m, off, s) => (/^- \*\*(Google (searches|Images searches|Maps|AI Mode|Shopping|Travel|Flights)|Opened from Google|Gmail searches)\b/.test(s) && s.includes('Takeout/My Activity/') ? '' : m))
    // Google Maps search lines only: a search term (or a part of one after a comma) that starts with a house number
    // ("123 west main", "Auto Parts, 45678 M-40, Springfield", "300 CR 12 N"): drop the number, unless a unit or a
    // counting word follows it ("500 calories")
    .replace(/(["]|, )\d{3,6} (?=[A-Za-z])(?!(?:best|top|hours?|minutes?|miles?|days?|years?|steps|calories|kcal|mg|lbs?|degrees|dollars|bucks|ways|things|people|zip|area|code|acres?)\b)/gi, (m, lead, off, s) => (/^- \*\*Google Maps\*\*/.test(s) && s.includes('Takeout/My Activity/') ? lead : m))
    // county parcel numbers ("017-1003-011415")
    .replace(/\b\d{3}-\d{4}-\d{6}\b/g, '[parcel number]')
    // The owner's and family's streets (config.pii.streetNames) turn up with no suffix ("5207 maple
    // springfield"): drop the house number
    .replace(STREET_NAMES ? new RegExp(`\\b\\d{2,6}\\s+(?=(?:[NSEWnsew]\\.?\\s+)?(?:${STREET_NAMES})\\b)`, 'gi') : NEVER, '')
    // keypad door codes texted on their own ("12345*"): a run of digits ending in * or #, at the end of a line
    .replace(/(^|[\s:])\d{4,8}[*#][ \t]*$/gm, '$1[code]')
    // mailing addresses written without a street suffix: "103 W. Main Springfield, OK 73000" -> "Springfield, OK"
    .replace(/\b\d{1,6}\s+(?:[NSEWnsew]\.?\s+)?[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)?\s+([A-Z][a-z]+,?\s+[A-Z]{2})\s+\d{5}(?:-\d{4})?\b/g, '$1')
    // and with a comma before the town: "1234 N Broadway, Chicago, IL 60600" -> "N Broadway, Chicago, IL 60600"
    .replace(/(?<![\w-])\d{1,6}\s+(?=(?:(?:[NS][EW]|[NSEW])\.?\s+)?[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)?,\s*[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?\b)/g, '')
    .replace(/\b((?:verification|security|one-time|login|access|confirmation|booking|reservation)(?: code| number| no\.?| id)?(?: is)?\s*[:(#]*\s*#?\s*)([A-Z0-9]*\d[A-Z0-9]{3,11})\b/gi, '$1[code]')
    .replace(/\b(code: ?)[A-Z0-9]*\d[A-Z0-9]{2,9}(?:[ -][A-Z0-9]{3,6}){0,4}\b/gi, '$1[code]')
    // booking references: "Ref: BTJW-JUFW-ZWNJ", "link ref: 3f2a…" (letters-only codes in dashed groups, or long hex)
    .replace(/\b((?:link )?ref(?:erence)?(?: no\.?| number)?\s*[:#]\s*)(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8}){1,5})\b/gi, '$1[code]')
    // texted one-time codes: "Your Uber code is 1234", "purchase code 123456", "code for Earnin is 4321",
    // "SMS passcodes: 1111111 2222222 ...", "654321 is your security code"
    .replace(/\b((?:code|passcode|pin|otp)s?(?: for [\w.' -]{1,30}?)? is\s*|(?:passcode|pin|otp)s?:\s*|purchase code\s+)\d{4,8}\b/gi, '$1[code]')
    .replace(/\b(?:\d{4,8}|\d{3}[- ]\d{3})(?= is your (?:[\w-]+ )?(?:code|passcode|pin)\b)/gi, '[code]')
    // "PIN 1234", "pin number 1234", "pin # 1234" (a library card's, a voicemail's)
    .replace(/(\bpin(?:\s+(?:number|no\.?))?\s*[#=-]?\s*)\d{4,8}\b/gi, '$1[code]')
    // a product or licence key: three or more hyphenated groups of capitals and digits, with a letter among them
    .replace(/\b(?=[A-Z0-9-]*[A-Z])(?=[A-Z0-9-]*\d)[A-Z0-9]{4,5}(?:-[A-Z0-9]{4,5}){2,5}\b/g, '[key]')
    // a reference, invoice, case or statement number said as one
    .replace(/(\b(?:reference|ref|confirmation|case|ticket|invoice|statement|claim)\s*(?:number|num|no\.?|id)?\s*(?:of|is)?\s*:?\s*#?\s*\(?)\d{6,}\b/gi, '$1[number]')
    // a shorter one when "#" marks it as a number: "[ref # 12345]", "ticket #4321"
    .replace(/(\b(?:reference|ref|confirmation|case|ticket|claim)\s*#\s*)\d{4,5}\b/gi, '$1[number]')
    // a help desk's tag on its emails: "[ref 1 234567]"
    .replace(/\[ref:?\s*\d[\d ]{4,}\]/gi, '[ref [number]]')
    // a bare run of twelve or more digits that isn't part of a link or a file path (an invoice or account number)
    // (never inside a line's bold label, its citation or code: a thread known only by its number is labelled
    // with it, and a day file's line stands for the generated one by that label and that citation)
    // (nor when the text is itself such a label, "Messenger: 1000…", masked apart from its line to make the line's key)
    .replace(/\*\*[^*\n]+\*\*|\*Source: [^*\n]*\*|`[^`\n]*`|(?<![\w/=.%-])\d{12,}(?![\w/])/g, (m) => (/^\d+$/.test(m) && !/^[^\n:]{1,60}: \d{12,}$/.test(text) ? '[number]' : m))
    // an address given as one: "our address is 123 Red Pine 4567 Greenwood IN 46143" keeps the street and town
    .replace(/(\baddress(?:\s+is|:)\s*)\d{1,6}[A-Za-z]?\b\s*/gi, '$1')
    // (a route number stays: "US-20, Porter, IN 46304")
    .replace(/(?:#\s?)?(?<![\w-])\d{1,6}(?=,? [A-Z][a-zA-Z]+(?: [A-Z][a-zA-Z]+)?,? (?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[DLNA]|K[SY]|LA|M[EDAINSOT]|N[EVHJMYCD]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[TA]|W[AVIY])\.?,? \d{5}\b)\s*/g, '')
    // a house number with a letter after it ("1234A Elm st.", a unit in a split lot): the number goes like any other
    .replace(new RegExp(`\\b\\d{2,6}[A-Za-z] (?=(?:[A-Za-z]+ ){1,3}${STREET_SUFFIX}\\b)`, 'gi'), '')
    // a unit number after a street: "1500 Treat Blvd #214"
    .replace(/(\b(?:Blvd|St|Ave|Rd|Dr|Ln|Ct|Pl|Way|Street|Avenue|Road|Drive|Lane|Court|Place|Boulevard)\.?,?\s+)#\s?\d{1,5}[A-Za-z]?\b/g, '$1[unit]')
    // a redemption key or token carried in a link: humblebundle.com/gift?key=…
    .replace(/([?&](?:key|gift|token|giftkey|code)=)[A-Za-z0-9_-]{8,}/g, '$1[key]')
    // meeting joins: "Meeting ID: 123 4567 8901", "Passcode: 123456", one-tap dial strings "+16699009128,,1234567890#"
    .replace(/(\b(?:meeting|webinar|conference)\s*(?:ID|number|#)\s*:?\s*)\d{3}[ -]?\d{3,4}[ -]?\d{3,4}\b/gi, '$1[meeting]')
    .replace(/(\b(?:passcode|meeting password|access code|participant code|PIN)\s*:?\s*)(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,12}\b/gi, '$1[code]')
    .replace(/(?:\+?\d{10,11}|\[phone\]),,\d{6,12}#(?:,+[*\d#]+)*/g, '[dial-in]')
    // an institution's ID given with a colon: "UCSF ID: 123456789", "Member ID: 12345678"
    .replace(/(\bID\s*:\s*#?\s*)(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,}\b/g, '$1[number]')
    // order numbers by their store prefix: "BBY01-123456789012"
    .replace(/\bBBY01-\d{6,}\b/g, '[order]')
    // game friend and visit codes: a Switch friend code, an Animal Crossing Dodo code
    .replace(/\bSW[-: ]*\d{4}[- ]?\d{4}[- ]?\d{4}\b/gi, '[friend code]')
    .replace(/\b(?:DA|MA|RA)-\d{4}-?\d{4}-?\d{4}\b/g, '[game code]')   // Animal Crossing dream, design and island codes
    // (the code itself is in capitals: "Dodo codes, Among Us codes" keeps its words)
    .replace(/(\b[Dd](?:odo|ODO)(?:\s*[Cc](?:ode|ODE))?[sS]?\b[^\n\w]{0,4}(?:is\s+)?)[A-Z0-9]{5}\b/g, '$1[code]')
    // credit-freeze PINs listed by bureau: "Equifax - 1234567890"
    .replace(/(\b(?:TransUnion|Trans Union|Equifax|Experian|Innovis|ChexSystems)\b\s*(?:PIN)?\s*[-–:=]\s*)\d{4,12}\b/gi, '$1[code]')
    // a phone number inside a link: <tel:1%20(800)%20555-0123>
    .replace(/<?\btel:[+\d%().-]{7,}>?/gi, '[phone]')
    .replace(/(\[code\])(?:\s+\d{4,8}\b)+/g, '$1')
    .replace(/(\[code\])(?:[ -][A-Z0-9]{3,6})+\b/g, '$1')
    .replace(/(\btracking (?:number|no\.?|#)\s*:?\s*)[A-Z0-9]{8,30}\b/gi, '$1[tracking number]')
    .replace(/([?&]user_id=)\d+/g, '$1[id]')
    // account and thread IDs carried in links: an Oculus profile share, a Marketplace conversation
    .replace(/((?:%2F|\/)profile(?:%2F|\/))\d{6,}/gi, '$1[id]')
    .replace(/([?&]thread_key=)\d+/g, '$1[id]')
    // a game friend code given as three groups of four digits on a line of its own (Pokémon GO's), or after "friend code"
    .replace(/^([ \t]*(?:\d\d:\d\d [^:\n]{1,40}: )?)\d{4} \d{4} \d{4}[ \t]*$/gm, '$1[friend code]')
    .replace(/(\bfriend ?code\b[^\d\n]{0,12})\d{4}[ -]?\d{4}[ -]?\d{4}\b/gi, '$1[friend code]')
    // ID.me verification links carry a token in the path
    .replace(/(id\.me\/[^\s"'<>]*?\/)[0-9a-f]{20,}/gi, '$1[token]')
    // a listing's address in its link: zillow.com/homedetails/1234-E-Elm-Ct-Town-ID-…, redfin.com/ID/Town/1234-…,
    // realtor.com/realestateandhomes-detail/1234-Elm-St_…: the house number goes
    .replace(/((?:zillow\.com\/homedetails|realestateandhomes-detail|redfin\.com\/[A-Z]{2}\/[^\s/]+|remax\.com\/[a-z]{2}\/[^\s/]+\/home-details|homes\.com\/property)\/)\d{1,6}-/g, '$1')
    // an address in a lookup link's query (…Results.aspx?Address=1234%20Elm%20St&City=…): the house number goes
    .replace(/([?&](?:street_?)?addr(?:ess)?(?:1|_?line_?1)?=)\d{1,6}(?=%20|\+|-|\s)/gi, '$1[number]')
    // a Plex server invite carries its acceptance token
    .replace(/(?:https?:\/\/)?(?:app\.)?plex\.tv\/servers\/[^\s/]+\/accept\?[^\s)"'\]>]*/gi, '[Plex invite]')
    // a Calendly link that cancels or reschedules a booking (it works for whoever holds it)
    .replace(/https?:\/\/calendly\.com\/(?:cancellations|reschedulings|[^\s/]+\/[^\s/]*[0-9a-f]{8}-[0-9a-f]{4})[^\s)"'\]>…]*…?/gi, '[Calendly link]')
    // Spotify invites carry a token (a Blend, a group session), and share links the sharer's ?si= tracker
    .replace(/(spotify\.com\/(?:blend\/(?:taste-match|invite)|socialsession)\/)[\w-]+(?:\?[^\s)"'\]>]*)?/gi, '$1[invite]')
    .replace(/(open\.spotify\.com\/[^\s?)"'\]>]+)\?si=[^\s)"'\]>]*/gi, '$1')
    // Instagram's and Facebook's share trackers name who shared the link: igsh, igshid, stkn, mibextid, rdid, share_url
    .replace(/((?:instagram|facebook|fb)\.(?:com|watch|me)\/[^\s)"'\]>]*?)[?&](?:igsh|igshid|stkn|mibextid|rdid|share_url)=[^\s&)"'\]>]*/gi, (m, head) => head)
    .replace(/((?:instagram|facebook|fb)\.(?:com|watch|me)\/[^\s)"'\]>]*?)[?&](?:igsh|igshid|stkn|mibextid|rdid|share_url)=[^\s&)"'\]>]*/gi, (m, head) => head)
    // meeting and invite links: Google Meet rooms, Discord server invites, Finch friend links
    .replace(/(?:https?:\/\/)?meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\b(?:\?[^\s)"'\]>]*)?/gi, '[Meet link]')
    .replace(/(?:https?:\/\/)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/[\w-]+/gi, '[Discord invite]')
    // a Social Security number's last four, said in a chat: "your ssn is 1234?"
    .replace(/(\b(?:ssn|social security(?:\s+(?:number|no\.?|#))?)\b[^\n\d]{0,25})\d{4}\b/gi, '$1[last 4]')
    // a vehicle's plate, as a caption reads it: 'the license plate 12AB34', 'a plate that reads "ABC 123"'
    .replace(/(\b(?:license|licence|registration)\s+plate\b[^\n"“]{0,25}?(?:reads|reading|says)\s*)["“][^"”\n]{2,24}["”]/gi, '$1"[plate]"')
    .replace(/(\b(?:license|licence|registration)\s+plate\s*(?:number\s*)?(?:that\s+reads\s*|reading\s*|of\s*|:\s*)?["“]?)(?=[A-Z0-9 .-]*\d)[A-Z0-9][A-Z0-9 .-]{2,9}[A-Z0-9]\b/g, '$1[plate]')
    // an order or tracking ID in a link's query (track.rxo.com/?orderid=…), and a phone number in a WhatsApp link
    .replace(/([?&](?:order_?id|orderno|order_?number|tracking_?(?:id|number|no)|trackingnumber|tracknum)=)[^\s&)"'\]>]+/gi, '$1[order]')
    .replace(/((?:https?:\/\/)?wa\.me\/)\+?\d{7,15}/gi, '$1[phone]')
    // a card's last four between dashes in a bank's subject: "Delivery status of credit card - 1234 - …" (not a year)
    .replace(/(\b(?:credit|debit)\s+card\s*-\s*)(?!(?:19|20)\d\d\b)\d{4}(?=\s*-)/gi, '$1[last 4]')
    // a house number a caption reads off a mailbox or a house: "a mailbox with the number 1234", "house number 56"
    .replace(/(\b(?:mailbox|house|address)\s+(?:with\s+(?:the\s+)?)?(?:number|numbers|no\.?)\s*(?:reads\s*|of\s*|:\s*)?["“]?)\d{1,6}\b/gi, '$1[number]')
    // an appliance's or device's serial number, and a vehicle's VIN, given with the word
    .replace(/(\bserial\s*(?:number|no\.?|#)?\s*[:#]?\s*)(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{5,24}\b/gi, '$1[serial]')
    .replace(/(\bVIN\s*(?:number|no\.?|#)?\s*(?:is\s*)?[:#]?\s*)[A-HJ-NPR-Z0-9]{17}\b/gi, '$1[VIN]')
    .replace(/\b(?=[A-HJ-NPR-Z0-9]{17}\b)(?=[A-Z0-9]{0,16}[A-Z])(?=[A-Z0-9]{11,12}\d{5,6}\b)[1-5JKLSTUVWYZ][A-HJ-NPR-Z0-9]{16}\b/g, '[VIN]')
    // an order number with a store's letter prefix: "order #UP-12345", "mistake in order UP-12345"
    .replace(/(\border\s*#?\s*)[A-Z]{1,4}-\d{4,10}\b/gi, '$1[order]')
    // a Spotify account's numeric user ID in its profile link
    .replace(/(open\.spotify\.com\/user\/)\d{6,}/gi, '$1[id]')
    // a trip's number in an Expedia link, a gift card's link, a Bluesky account's DID
    .replace(/(expedia\.com\/trips\/)\d{6,}/gi, '$1[trip]')
    .replace(/((?:https?:\/\/)?[\w.-]*cashstar\.com\/gift-card\/view\/)[^\s)"'\]>]+/gi, '$1[token]')
    .replace(/\bdid:plc:[a-z0-9]{10,}\b/gi, '[DID]')
    // a Cash App pool's link (anyone holding it can pay in)
    .replace(/(cash\.app\/f\/)[A-Za-z0-9_-]{4,}/gi, '$1[token]')
    // a Steam account's number in its profile link; an OAuth sign-in's one-time code and state in a callback link
    .replace(/(steamcommunity\.com\/profiles\/)\d{15,20}/gi, '$1[id]')
    .replace(/([?&](?:code|state)=)(?=[^\s&#)"'\]>]*[0-9])(?=[^\s&#)"'\]>]*[A-Za-z])[^\s&#)"'\]>]{10,}/g, '$1[code]')
    // a device's MAC address (not the broadcast one), a public IPv6 address (it names the household's connection)
    .replace(/(?<![\w:-])(?!(?:ff[:-]){5}ff\b)(?!(?:00[:-]){5}00\b)[0-9a-f]{2}([:-])(?:[0-9a-f]{2}\1){4}[0-9a-f]{2}(?![\w:-])/gi, '[MAC]')
    .replace(/(?<![\w:.])[23][0-9a-f]{3}:(?:[0-9a-f]{1,4}:){1,6}(?::|[0-9a-f]{1,4})(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?(?:\/\d{1,3})?(?![\w:])/gi, '[IPv6]')
    // a Partiful co-host invite carries its acceptance token
    .replace(/([?&]accept-cohost=)[^\s&)"'\]>]+/gi, '$1[token]')
    // a one-time code given first: "Use 123456 as Microsoft account security code"
    .replace(/(\buse\s+)\d{4,8}(\s+as\s+[^\n]{0,40}?\bcode\b)/gi, '$1[code]$2')
    // a Trello workspace or board invite carries the workspace's ID and a token
    .replace(/(?:https?:\/\/)?trello\.com\/invite\/[^\s"'<>)]+/gi, '[Trello invite]')
    .replace(/(befinch\.com\/share\/)[^\s)"'\]>]+/gi, '$1[invite]')
    // game room codes carried in a link (Gartic Phone's ?c=…)
    .replace(/(garticphone\.com\/[^\s?]*\?c=)[^\s&)"'\]>]+/gi, '$1[code]')
    // Art Battle's personal voting and bidding short links (artb.art/a/v/…)
    .replace(/(artb\.art\/)[^\s)"'\]>]+/gi, '$1[link]')
    // a friend code of letters and digits run together: "add my friend code H7GK2ZQ9XB"
    .replace(/(\bfriend code\s*(?:is|:)?\s*)(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,14}\b/gi, '$1[friend code]')
    // a Discord tag's number: "name#1234" (the name stays)
    .replace(/(\b[A-Za-z][\w.]{1,31})#\d{4}\b/g, '$1#[tag]')
    // the Wi-Fi password given as a one-word reply to someone asking for it, in a conversation's "HH:MM Name: text" lines
    .replace(/(\bwi-?fi password\b[^\n]*\n\d\d:\d\d [^:\n]{1,40}: )\S{4,40}[ \t]*$/gim, '$1[password]')
    // a confirmation number in hyphenated digit groups ("confirmation number: 1-234-567-890"), and an access code
    // given with its keypad steps ("access code (Star, then 1234567)")
    .replace(/(\bconfirmation(?:\s+(?:code|number|no\.?|#))?\s*(?:is)?\s*[:#]?\s*)\d{1,4}(?:-\d{2,5}){2,5}\b/gi, '$1[code]')
    .replace(/(\b(?:access|gate|door|entry|keypad) code\b[^\d\n]{0,25})(?!(?:19|20)\d{2}\b)\d{4,10}\b/gi, '$1[code]')
    // what photo captions read off a router card or a wall: 'the Wi-Fi Password as "…"', 'Network Name as "…"',
    // "The address 12345 is displayed", "a phone number: 555-0123", "enter this 4 digit code to complete your order: 1234"
    .replace(/(\b(?:wi-?fi\s+)?(?:password|passphrase|network key)\s*(?:as|is|of|:)\s*)["“][^"”\n]{1,64}["”]/gi, '$1"[password]"')
    .replace(/(\b(?:wi-?fi\s+)?network name(?:\s*\(SSID\))?\s*(?:as|is|of|:)\s*)["“][^"”\n]{1,64}["”]/gi, '$1"[network]"')
    .replace(/(\b(?:the\s+)?address\s+)\d{3,6}(?= is\b| on\b)/gi, '$1[number]')
    .replace(/(\bphone(?:\s+number)?\s*(?:is|:)\s*)\d{3}[- .]\d{4}\b/gi, '$1[phone]')
    .replace(/(\b(?:\d|four|five|six|seven|eight)[- ]digit code\b[^\n]{0,40}?:\s*)\d{4,8}\b/gi, '$1[code]')
    // a password given after a colon, typed however ("Pass: autumn2022!", "Passed : …"): a value with letters and a digit
    .replace(/(\bpass(?:ed|word|wd|code|phrase)?\s*:\s*)(?=\S*[A-Za-z])(?=\S*\d)(?!\[)\S{5,40}/gi, '$1[password]')
    // a game room's password given with its name: "room: moonhaven pw: hunter"
    .replace(/(\broom\b[^\n]{0,40}?\bpw\s*:\s*)(?!\[)\S{2,40}/gi, '$1[password]')
    // a seven-digit phone number where the words say so: "Kelsey's is the 555-0123", "call 555-0123"
    .replace(/(\b(?:number|phone|cell|call|text|reach|is the|at)\b[^\d\n]{0,20})[2-9]\d{2}-\d{4}(?![\d-])/gi, '$1[phone]')
    // a code a caption quotes: 'a backup code for an account, with the code "ABCDEFGHJKLM" displayed'
    // (one token of six or more, so a quoted word a few words on, 'a verification code, an Orangevale "owner"', stays)
    .replace(/(\b(?:backup|recovery|the) code\b[^"“\n]{0,60}?["“])[A-Za-z0-9-]{6,24}(["”])/gi, '$1[code]$2')
    // a code a screenshot caption reads out: "the code R7K2P is displayed in large blue text"
    .replace(/(\bcode\s+)[A-Z0-9]{4,10}\b(?=\s+(?:is|was|are)\s+(?:displayed|shown|visible|written|listed|printed))/g, '$1[code]')
    // a rural address on a county road: "12345 CR 12", "5678 N County Road 400 E" (the road keeps its number)
    .replace(/\b\d{3,6}\s+(?=(?:[NSEW]\.?\s+)?(?:CR|C\.R\.|County Road|Co\.? Rd\.?)\s*\d)/gi, '')
    // a TikTok share link's query carries the sharer's tokens: the video is the path
    .replace(/(tiktok\.com\/[^\s?"')\]>]*)\?[^\s"')\]>]+/gi, '$1')
    // unit numbers and gate dial codes given out on their own: "Apt 12, at the complex", "Dial #123 at the gate"
    // (and as people text it: "123 Elm, apt 12": the house number goes too)
    .replace(/\b\d{1,6} (?=(?:[NSEW]\.? )?[A-Z][a-z]+(?: [A-Z][a-z]+)?,? (?:apt|apartment|#)\.?\s*#?\s*\d)/gi, '')
    .replace(/\b(Apt|Apartment|apt|apartment|Unit|APT|APARTMENT|UNIT)\.?\s*#?\s*\d{1,5}[A-Za-z]?\b/g, '$1 [unit]')
    .replace(/\b(dial\s+)#?\d{2,6}\b/gi, '$1[code]')
    // bank details texted to family: "Routing number: 123456789", "account # 1234567890"
    .replace(/(\b(?:routing|transit|account|acct)\s*(?:transit\s*)?(?:number|num|no\.?|#)?\s*:?\s*)\d{4,17}\b/gi, '$1[number]')
    // a social security number as forms print it, with or without a label
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[SSN]')
    // a driver's licence number as Indiana prints it (four, two and four digits)
    .replace(/(?<![\d-])\d{4}-\d{2}-\d{4}(?![\d-])/g, '[number]')
    // and as people text it: "my social is 123456789"
    .replace(/(\b(?:social|ssn)\b[^\d\n]{0,30})\d{3}[- ]?\d{2}[- ]?\d{4}\b/gi, '$1[SSN]')
    // a phone number written as bare digits where the words say what it is: "changed his phone number to 5745550123"
    // "My new cell, is 5745550123"
    .replace(/(\b(?:phone|cell|mobile|number)\b(?:\s+(?:changed|is new))?,?\s+(?:is|was|now|it'?s)\s*:?\s*)\+?1?\d{10}\b/gi, '$1[phone]')
    // giving one's number in chat: "I'm 5745550123", "text me at 5745550123", "reach me 5745550123"
    .replace(/(\b(?:I'?m|I am|(?:text|call|reach|contact) me(?: at| on)?)\s*:?\s*)\+?1?\d{10}\b/gi, '$1[phone]')
    // "a policy with number 123456789", "policy number is 123456789"
    .replace(/(\bpolic(?:y|ies)\b[^.\n]{0,20}?\b(?:number|no\.?|#)\s*(?:is|:)?\s*)\d{6,}\b/gi, '$1[number]')
    .replace(/(\b(?:phone|cell|mobile)(?:\s+(?:number|no\.?|#))?(?:\s+(?:to|is|was))?\s*:?\s*)\+?\d{10,11}\b/gi, '$1[phone]')
    // a calendar entry whose whole title is a long number (a confirmation or tracking number saved as an event)
    .replace(/(\*\*Google Calendar\*\*[^\n]*?: \*\*)\d{9,}(\*\*)/g, '$1[number]$2')
    .replace(/(\border\s*\[?#?\s*)[A-Za-z]?\d{6,}\b/gi, '$1[order]')
    // "Order Number 123456789ABC" (letters and digits, said with the word)
    .replace(/(\border\s+(?:number|no\.?|id)\s*:?\s*#?\s*)(?=[A-Z0-9-]*\d)[A-Z0-9-]{6,24}\b/gi, '$1[order]')
    // a customer, member or account ID said as one: "the customer ID (12-34567-89012)"
    .replace(/(\b(?:customer|member|membership|account|client|patient|subscriber)\s+(?:id|number|no\.?|#)\s*(?:is|was|of)?\s*:?\s*\(?#?\s*)(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,24}\b/gi, '$1[id]')
    // a computer's service tag or asset tag, as a caption reads it off: 'service tag 5ABC123', 'with the ID "AB1234"'
    .replace(/(\b(?:service|asset)\s+tag\s*(?:number|no\.?|#)?\s*:?\s*["“]?)[A-Z0-9]{5,10}\b/gi, '$1[tag]')
    .replace(/(\bwith the ID\s*["“]?)[A-Z]{1,4}\d{3,8}\b/g, '$1[tag]')
    // someone's ID read out in a chat: "maybe it's your ID? 12345678"
    .replace(/(\b(?:your|my|the|his|her|their|our)\s+ID\b[?:.,]?\s*(?:is\s+)?#?\s*)\d{5,12}\b/gi, '$1[id]')
    // a shorter one said as one: "The order number is #12345", "Order No. 4321"
    .replace(/(\border\s+(?:number|no\.?|id)\s*(?:is|was|of)?\s*:?\s*#?\s*)\d{4,5}\b/gi, '$1[order]')
    // "Order 12345" (a shop's confirmation page), "the order, numbered 12345"
    .replace(/(\bOrder\s+#?|\border,?\s+numbered\s+#?)(?!(?:19|20)\d\d\b)\d{4,6}\b/g, '$1[order]')
    // Bluesky invite codes, passed around in DMs in 2023
    .replace(/\bbsky-social-[a-z0-9]{5}(?:-[a-z0-9]{5})?\b/gi, '[invite code]')
    .replace(/(?<=\border\b[^"·]{0,40})#\d{6,}\b/gi, '#[order]')
    .replace(/(\[order\])(?:[ -]\d{3,})+\b/g, '$1')
    // Stripe-style receipt numbers: "Your receipt from Acme #1234-5678", "receipt [#1234-5678-9012]"
    .replace(/(\breceipt\b[^#·"]{0,40}\[?#)[A-Z0-9]{3,}(?:\s?-[A-Z0-9]+)*/gi, '$1[receipt]')
    .replace(/(\(Order #)[A-Z0-9]{10,}\b/g, '$1[order]')
    .replace(/\b((?:ending|ends) (?:in|with) )\d{4}\b/gi, '$1[last 4]')
    // W-2 box d and card statements' "Account Ending 1-23456"
    .replace(/(\bcontrol (?:number|no\.?|#)\s*:?\s*)[A-Z0-9-]{5,}\b/gi, '$1[number]')
    .replace(/(\baccount ending\s*:?\s*)[\d-]{4,}\b/gi, '$1[last digits]')
    // Chase alert subjects: "account ending in (...1234)"
    .replace(/\b((?:ending|ends) (?:in|with) )\(\.\.\.\d{3,4}\)/gi, '$1[last 4]')
    // a card named by its brand and masked digits: "visa*1234", "Mastercard •••• 1234", "AMEX x1234"
    .replace(/\b((?:visa|mastercard|master card|amex|american express|discover|debit|credit card|card)\s*[*•·x.]+\s*)\d{4}\b/gi, '$1[last 4]')
    // Two-factor setup links carry the shared secret (and a %40-encoded email): drop the whole URL
    // (done first too, before the email inside it is masked: see the top of the chain; this catches what's left)
    .replace(/\[2FA setup link\](?:'s email\])?[^\s"<>]*/g, '[2FA setup link]')
    // A code pasted ahead of its label, e.g. a search for "123456 is your Twitter verification code"
    .replace(/\b\d{4,8}( is your [A-Za-z .-]{0,30}?(?:code|PIN)\b)/gi, '[code]$1')
    // Codes in email subjects: "654321 - Your Spotify login code"
    .replace(/\b\d{4,8}( - Your [A-Za-z ]{0,30}?(?:code|PIN)\b)/gi, '[code]$1')
    // Travel itinerary numbers: "(Itinerary # 12345678901234)"
    .replace(/(Itinerary #\s?)\d{6,}/gi, '$1[itinerary]')
    // Insurance claim numbers in email subjects, and e-signature document IDs in filenames
    .replace(/(\bClaim #?\s?)\d{6,}/gi, '$1[claim number]')
    .replace(/\b\d{6,}(-singleSigner\.pdf)/g, '[document]$1')
    // Work equipment agreements name the laptop's asset tag: "Laptop User Agreement AB1234.pdf"
    .replace(/(User Agreement[^;\n]*?)\b[A-Z]{2}\d{4}\b/g, '$1[asset tag]')
    // Zoom's per-invite installer filenames carry the meeting token
    .replace(/\bZoom_cm_[A-Za-z0-9_@.-]+/g, 'Zoom installer [meeting link]')
    .replace(/\b(?:1Z[0-9A-Z]{16}|9[2345]\d{20,24})\b/g, '[tracking number]')
    // ID numbers as captions read them off cards: "a driver's license number of 1234-56-7890", "member ID: A12345678"
    // an insurance card's numbers: "Group #: AB1234", "Subscriber ID W12345678", "group number 12345"
    .replace(/(\b(?:group|subscriber|insured|rx ?bin|rx ?pcn|rx ?grp)(?:\s*(?:number|num|no\.?|#|id)\s*:?|\s*:)\s*#?\s*)(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,}/gi, '$1[number]')
    .replace(/(\b(?:driver'?s'? licen[cs]e|licen[cs]e|ID|passport|permit|member(?:ship)?|policy|social security|SSN|student|employee|patient|card)\s*(?:number|no\.?|#|ID)\s*(?:of|is|reads|:)?\s*)(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,}/gi, '$1[number]')
    .replace(/(\b(?:date of birth|DOB|birth ?date)\s*(?:of|is|as|was|:)?\s*\(?)\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/gi, '$1[date of birth]')
    // what a router sticker, a 2FA screen or a lock shows: "Wi-Fi password: abc123", "network name (SSID) XYZ-5G",
    // "Steam Guard code 4KX9P", "the combination 12-34-56", "police report number 2021-12345"
    // (the value only after a colon, in quotes, or when it has a digit, so "his password again" stays)
    .replace(/(\b(?:wi-?fi |network |wireless )?(?:password|passcode|passphrase|network key|WPA key)(?:\s*(?:is|of|reads))?\s*(?::\s*|\s(?=["“]|[^\s"”,;]*\d)))(["“]?)[^\s"”,;]{4,40}\2/gi, '$1[password]')
    .replace(/(\b(?:network name|SSID|wi-?fi name|wi-?fi network)(?:\s*\(SSID\))?(?:\s*(?:is|of|reads))?\s*(?::\s*|\s(?=["“]|[^\s"”,;]*\d)))(["“]?)[^\s"”,;]{3,40}\2/gi, '$1[network]')
    .replace(/(\bSteam Guard[^.\n"]{0,30}?\bcode\s*(?:is|of|reads|:)?\s*)(["“]?)[A-Z0-9]{5}\2/gi, '$1[code]')
    .replace(/(\bcombination\s*(?:is|of|reads|:)?\s*)(["“]?)\d{1,2}(?:[ -]\d{1,2}){2,3}\2/gi, '$1[combination]')
    .replace(/(\b(?:police |incident |case )?report\s*(?:number|no\.?|#)\s*(?:is|of|:)?\s*)(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,}/gi, '$1[number]')
    // license plates as captions read them: 'an Indiana license plate with the text "AB1234"', 'plate reads "AB 1234"',
    // 'license plate with the number 1234567'
    // (the words before it in any case; the plate itself only as plates are written, in capitals and digits, so that
    // "a plate showing a foot of bread" keeps its words)
    .replace(/(\b(?:license )?plate\b[^."\n]{0,60}?\b(?:text|reads?|number|showing|says)\s*:?\s*)(["“]?)([A-Za-z0-9][A-Za-z0-9 -]{2,8}[A-Za-z0-9])\2/gi,
      (m, lead, q, plate) => (/^[A-Z0-9][A-Z0-9 -]*[A-Z0-9]$/.test(plate) && /\d|^[A-Z]{3,}$/.test(plate) ? `${lead}[plate]` : m))
    // the same printed in groups, as captions transcribe labels: "EJ 070 995 485 US", "9400 1000 0000 0000 0000 00",
    // "1Z 999 AA1 01 2345 6784", and anything after "tracking number" that runs in digit groups
    .replace(/\b[A-Z]{2} ?\d{3} ?\d{3} ?\d{3} ?(?:US|CN|GB|CA|DE)\b/g, '[tracking number]')
    .replace(/\b9[2345]\d{2}(?: \d{4}){4} \d{2,6}\b/g, '[tracking number]')
    .replace(/\b1Z ?[0-9A-Z]{3} ?[0-9A-Z]{3} ?[0-9A-Z]{2} ?[0-9A-Z]{4} ?[0-9A-Z]{4}\b/g, '[tracking number]')
    .replace(/(\btracking (?:number|no\.?|#)\s*:?\s*)(?=[A-Z0-9 ]*\d)[A-Z0-9]{2,6}(?: [A-Z0-9]{2,6}){2,7}\b/gi, '$1[tracking number]')
    // a payment card read off in full, as a caption transcribes a screenshot of one: 'has the number 1234 5678 9012
    // 3456, expires on 01/30, and has a CVV of 123' (four groups of four, or Amex's 4-6-5), and its code and expiry
    // wherever they are named
    .replace(/(?<!\d[ -])\b(?!(?:(?:19|20)\d\d[ -]?){4}\b)\d{4}([ -])\d{4}\1\d{4}\1\d{4}\b(?![ -]\d)/g, '[card number]')
    .replace(/\b3[47]\d{2}([ -])\d{6}\1\d{5}\b/g, '[card number]')
    .replace(/(\b(?:CVV2?|CVC2?|CID|security code)\b(?:\s+(?:of|is|reads|code))*\s*:?\s*)\d{3,4}\b/gi, '$1[code]')
    .replace(/(\b(?:expir(?:es|ing|ation|y)|exp\.?|valid thru|good thru)\b(?:\s+(?:on|date|is|of))*\s*:?\s*)\d{1,2}\s?\/\s?\d{2,4}\b/gi, '$1[date]')
    .replace(/Account ID: ?\d+/g, 'Account ID omitted')
    // Public server addresses pasted into Claude Code; LAN and loopback addresses stay.
    .replace(/(?<![\d.])(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}(?![\d.])/g, (m, a, b) =>
      (a === '10' || a === '127' || a === '0' || (a === '192' && b === '168') || (a === '172' && b >= 16 && b <= 31)) ? m : '[IP address]')
    // Facebook mention tags carry the profile ID: "@[100001234:2048:Name]" -> "@Name"
    .replace(/@\[\d{5,}:\d+:([^\]]+)\]/g, '@$1')
    .replace(/\bSW-\d{4}-\d{4}-\d{4}\b/g, '[code omitted]')
    .replace(/\b(Itinerary: [A-Z]{3}-[A-Z]{3}, )[A-Z0-9]{6}\b/g, '$1[code]')
    .replace(HANDLE_RE || NEVER, (m, pre, h) => pre + KNOWN_HANDLES[h])
    .replace(PAREN_RE || NEVER, m => PAREN_HANDLES[m]);
}

module.exports = { maskPII };
