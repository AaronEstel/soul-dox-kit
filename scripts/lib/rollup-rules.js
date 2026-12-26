// When a summary is due and when it's stale: the rules rollup-status.js and the viewer share.
//
// Each summary ends with a stamp recording what it was built from:
//   <!-- rollup: {"date":"2026-10-12","days":16,"sources":{"facebook":21,"amazon":5}} -->
// A summary is stale when its period's days now cite a source the stamp doesn't list, or a listed
// source's entry count has grown by 25%+ (and 5+). Besides the cited sources there is "captions": how many of the
// period's chat images have a caption (lib/store.js tallyByMonth), since captions add no line of their own.

const config = require('./config');

// Months with fewer days of data than this get no monthly file; the yearly summary covers them
const SPARSE_DAYS = 5;
// Years with fewer days than this get a yearly summary only, written straight from the days
const YEARLY_ONLY_DAYS = 60;
// Earlier day files are taken for one-offs or misdated (config.rollup.firstYear); 1970 is always a file with no date
const FIRST_YEAR = (config.rollup || {}).firstYear || 1971;

// A citation ("_raw/facebook/extracted/…") -> the source it counts under in a stamp
function sourceKey(tag) {
  let m;
  if ((m = tag.match(/_raw\/google\/extracted\/Takeout\/([^/]+)/))) return `google/${m[1]}`;
  if ((m = tag.match(/_raw\/llm-chats\/([^/]+)/))) return `llm-chats/${m[1]}`;
  if ((m = tag.match(/_raw\/([^/ *]+)/))) return m[1].toLowerCase();
  if (/^Claude\//.test(tag)) return 'llm-chats/Claude';
  if (/Roam Research/.test(tag)) return 'roam';
  if (/DeviantArt/.test(tag)) return 'deviantart';
  return 'other';
}

// Why a summary is stale (empty = current): [{ key, text }], key null when it has no stamp to compare.
// stamp: the summary's parsed stamp; now: { sources: { key: count } } from the period's days today.
function staleReasons(stamp, now) {
  if (!stamp || !stamp.date) return [{ key: null, text: 'no stamp (written before tracking)' }];
  const reasons = [];
  for (const [k, n] of Object.entries(now.sources)) {
    const was = (stamp.sources || {})[k] || 0;
    if (!was) reasons.push({ key: k, text: `new source ${k} (${n})` });
    else if (n - was >= 5 && n >= was * 1.25) reasons.push({ key: k, text: `${k} ${was}→${n}` });
  }
  return reasons;
}

module.exports = { SPARSE_DAYS, YEARLY_ONLY_DAYS, FIRST_YEAR, sourceKey, staleReasons };
