// The sky on a day, worked out here rather than looked up: the moon's phase, solstices and equinoxes, eclipses,
// which sign the sun and moon are in, planets turning retrograde, and (with config.context.birth) the transits an
// astrologer would read against the owner's birth chart. Nothing is fetched and nothing is stored.
//
// The formulas are the short ones: Meeus's Astronomical Algorithms for the sun (ch. 25) and the moon's longitude
// (ch. 47, the 27 largest terms), and JPL's "Keplerian elements for approximate positions of the major planets"
// (1800-2050) for the planets. That puts the sun and moon within a few hundredths of a degree and the planets
// within about a tenth (Jupiter and Saturn up to two tenths), so a phase or a season is timed to within minutes,
// a planet's station or an exact transit to within a day or so. Good for "what was the sky like that day"; not an
// ephemeris. Longitudes are tropical (measured from the equinox of the date), as astrology uses them.

const RAD = Math.PI / 180;
const DAY = 864e5;
const norm = (d) => ((d % 360) + 360) % 360;
// a - b as an angle between -180 and 180
const arc = (a, b) => norm(a - b + 180) - 180;
const sin = (d) => Math.sin(d * RAD), cos = (d) => Math.cos(d * RAD);
// Julian centuries from J2000 (the minute or so between clock time and the uniform time the formulas want is
// far inside their error)
const T = (ms) => (ms / DAY + 2440587.5 - 2451545.0) / 36525;

function sunLon(ms) {
  const t = T(ms);
  const L0 = 280.46646 + 36000.76983 * t + 0.0003032 * t * t;
  const M = 357.52911 + 35999.05029 * t - 0.0001537 * t * t;
  const C = (1.914602 - 0.004817 * t - 0.000014 * t * t) * sin(M) + (0.019993 - 0.000101 * t) * sin(2 * M) + 0.000289 * sin(3 * M);
  return norm(L0 + C - 0.00569 - 0.00478 * sin(125.04 - 1934.136 * t));
}

// [D, M, M', F multiples, coefficient in millionths of a degree]
const MOON = [
  [0, 0, 1, 0, 6288774], [2, 0, -1, 0, 1274027], [2, 0, 0, 0, 658314], [0, 0, 2, 0, 213618], [0, 1, 0, 0, -185116],
  [0, 0, 0, 2, -114332], [2, 0, -2, 0, 58793], [2, -1, -1, 0, 57066], [2, 0, 1, 0, 53322], [2, -1, 0, 0, 45758],
  [0, 1, -1, 0, -40923], [1, 0, 0, 0, -34720], [0, 1, 1, 0, -30383], [2, 0, 0, -2, 15327], [0, 0, 1, 2, -12528],
  [0, 0, 1, -2, 10980], [4, 0, -1, 0, 10675], [0, 0, 3, 0, 10034], [4, 0, -2, 0, 8548], [2, 1, -1, 0, -7888],
  [2, 1, 0, 0, -6766], [1, 0, -1, 0, -5163], [1, 1, 0, 0, 4987], [2, -1, 1, 0, 4036], [2, 0, 2, 0, 3994],
  [4, 0, 0, 0, 3861], [2, 0, -3, 0, 3665],
];
function moonArgs(ms) {
  const t = T(ms);
  return {
    t,
    L: 218.3164477 + 481267.88123421 * t - 0.0015786 * t * t,
    D: 297.8501921 + 445267.1114034 * t - 0.0018819 * t * t,
    M: 357.5291092 + 35999.0502909 * t - 0.0001536 * t * t,
    Mp: 134.9633964 + 477198.8675055 * t + 0.0087414 * t * t,
    F: 93.272095 + 483202.0175233 * t - 0.0036539 * t * t,
  };
}
function moonLon(ms) {
  const a = moonArgs(ms);
  const E = 1 - 0.002516 * a.t - 0.0000074 * a.t * a.t;
  let sum = 0;
  for (const [d, m, mp, f, c] of MOON) sum += c * (m ? (Math.abs(m) === 2 ? E * E : E) : 1) * sin(d * a.D + m * a.M + mp * a.Mp + f * a.F);
  return norm(a.L + sum / 1e6);
}
// the moon's distance north or south of the plane of the earth's orbit, in degrees (Meeus ch. 47, largest terms)
function moonLat(ms) {
  const { D, Mp, F } = moonArgs(ms);
  return 5.128122 * sin(F) + 0.280602 * sin(Mp + F) + 0.277693 * sin(Mp - F) + 0.173237 * sin(2 * D - F) + 0.055413 * sin(2 * D - Mp + F)
    + 0.046271 * sin(2 * D - Mp - F) + 0.032573 * sin(2 * D + F) + 0.017198 * sin(2 * Mp + F);
}
// the moon's rising node (mean), which astrologers call the North Node
const nodeLon = (ms) => { const t = T(ms); return norm(125.04452 - 1934.136261 * t + 0.0020708 * t * t); };

// a, e, I, L, longitude of perihelion, longitude of the node: each at J2000 and its change per century
const ORBITS = {
  Mercury: [0.38709927, 0.00000037, 0.20563593, 0.00001906, 7.00497902, -0.00594749, 252.2503235, 149472.67411175, 77.45779628, 0.16047689, 48.33076593, -0.12534081],
  Venus: [0.72333566, 0.0000039, 0.00677672, -0.00004107, 3.39467605, -0.0007889, 181.9790995, 58517.81538729, 131.60246718, 0.00268329, 76.67984255, -0.27769418],
  Earth: [1.00000261, 0.00000562, 0.01671123, -0.00004392, -0.00001531, -0.01294668, 100.46457166, 35999.37244981, 102.93768193, 0.32327364, 0, 0],
  Mars: [1.52371034, 0.00001847, 0.0933941, 0.00007882, 1.84969142, -0.00813131, -4.55343205, 19140.30268499, -23.94362959, 0.44441088, 49.55953891, -0.29257343],
  Jupiter: [5.202887, -0.00011607, 0.04838624, -0.00013253, 1.30439695, -0.00183714, 34.39644051, 3034.74612775, 14.72847983, 0.21252668, 100.47390909, 0.20469106],
  Saturn: [9.53667594, -0.0012506, 0.05386179, -0.00050991, 2.48599187, 0.00193609, 49.95424423, 1222.49362201, 92.59887831, -0.41897216, 113.66242448, -0.28867794],
  Uranus: [19.18916464, -0.00196176, 0.04725744, -0.00004397, 0.77263783, -0.00242939, 313.23810451, 428.48202785, 170.9542763, 0.40805281, 74.01692503, 0.04240589],
  Neptune: [30.06992276, 0.00026291, 0.00859048, 0.00005105, 1.77004347, 0.00035372, -55.12002969, 218.45945325, 44.96476227, -0.32241464, 131.78422574, -0.00508664],
  Pluto: [39.48211675, -0.00031596, 0.2488273, 0.0000517, 17.14001206, 0.00004818, 238.92903833, 145.20780515, 224.06891629, -0.04062942, 110.30393684, -0.01183482],
};
// where a planet is around the sun: [x, y, z] in the plane of the earth's orbit (J2000)
function helio(name, t) {
  const o = ORBITS[name];
  const a = o[0] + o[1] * t, e = o[2] + o[3] * t, I = o[4] + o[5] * t, L = o[6] + o[7] * t, peri = o[8] + o[9] * t, node = o[10] + o[11] * t;
  const w = peri - node, M = arc(L - peri, 0);
  let E = M + (e / RAD) * sin(M);
  for (let i = 0; i < 8; i++) E += (M - (E - (e / RAD) * sin(E))) / (1 - e * cos(E));
  const x = a * (cos(E) - e), y = a * Math.sqrt(1 - e * e) * sin(E);
  return [
    (cos(w) * cos(node) - sin(w) * sin(node) * cos(I)) * x + (-sin(w) * cos(node) - cos(w) * sin(node) * cos(I)) * y,
    (cos(w) * sin(node) + sin(w) * cos(node) * cos(I)) * x + (-sin(w) * sin(node) + cos(w) * cos(node) * cos(I)) * y,
    sin(w) * sin(I) * x + cos(w) * sin(I) * y,
  ];
}
// a planet's longitude as seen from the earth, from the equinox of the date
function planetLon(name, ms) {
  const t = T(ms), p = helio(name, t), e = helio('Earth', t);
  return norm(Math.atan2(p[1] - e[1], p[0] - e[0]) / RAD + 1.396971 * t);
}

const BODIES = ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Pluto', 'North Node'];
function lon(body, ms) {
  if (body === 'Sun') return sunLon(ms);
  if (body === 'Moon') return moonLon(ms);
  if (body === 'North Node') return nodeLon(ms);
  return planetLon(body, ms);
}

const SIGNS = ['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'];
const signOf = (deg) => SIGNS[Math.floor(norm(deg) / 30)];
const place = (deg) => `${Math.floor(norm(deg) % 30)}° ${signOf(deg)}`;

// When, between a and b, f (an angle that crossed zero in between) is zero
function crossing(f, a, b) {
  let fa = f(a);
  for (let i = 0; i < 40 && b - a > 30000; i++) {
    const mid = (a + b) / 2, fm = f(mid);
    if ((fa < 0) === (fm < 0)) { a = mid; fa = fm; } else b = mid;
  }
  return Math.round((a + b) / 2);
}
// Whether `angle(ms) - target` passes through zero between a and b (not through the far side of the circle)
function passes(angle, target, a, b) {
  const x = arc(angle(a), target), y = arc(angle(b), target);
  return (x < 0) !== (y < 0) && Math.abs(x) < 90 && Math.abs(y) < 90 ? crossing((ms) => arc(angle(ms), target), a, b) : null;
}

const PHASES = [[0, 'New moon'], [90, 'First quarter'], [180, 'Full moon'], [270, 'Last quarter']];
const BETWEEN = ['Waxing crescent', 'Waxing gibbous', 'Waning gibbous', 'Waning crescent'];
const ICONS = ['🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘'];
const SEASONS = [[0, 'March equinox'], [90, 'June solstice'], [180, 'September equinox'], [270, 'December solstice']];
const elong = (ms) => norm(moonLon(ms) - sunLon(ms));

// The moon between two moments (a day's start and end): { phase, icon, lit (0-1), at (ms, when a named phase falls
// inside), eclipse }
function moon(from, to) {
  const mid = (from + to) / 2, e = elong(mid);
  const out = { phase: BETWEEN[Math.floor(e / 90)], icon: ICONS[Math.floor(e / 90) * 2 + 1], lit: Math.round((1 - cos(e)) * 50) / 100, sign: signOf(moonLon(mid)) };
  PHASES.forEach(([deg, name], i) => {
    const at = passes(elong, deg, from, to);
    if (at == null) return;
    Object.assign(out, { phase: name, icon: ICONS[i * 2], at, lit: Math.round((1 - cos(elong(at))) * 50) / 100, sign: signOf(moonLon(at)) });
    if (deg % 180) return;
    // an eclipse needs the moon close to the plane of the earth's orbit at new or full moon: how close decides
    // whether there is one. The limits shift a little with the moon's distance, so a very slight eclipse can be
    // missed or a near miss named.
    const lat = Math.abs(moonLat(at));
    if (deg === 0 && lat < 1.5) out.eclipse = 'Solar eclipse (somewhere on Earth)';
    else if (deg === 180 && lat < 0.95) out.eclipse = 'Lunar eclipse';
    else if (deg === 180 && lat < 1.5) out.eclipse = 'Penumbral lunar eclipse (a faint one)';
  });
  return out;
}

// Planets that are moving backwards against the stars at a moment, and the ones that turn between a and b
const WANDERERS = ['Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Pluto'];
const speed = (body, ms) => arc(planetLon(body, ms + 3600e3), planetLon(body, ms - 3600e3));
function retrogrades(from, to) {
  const out = { retrograde: [], stations: [] };
  for (const body of WANDERERS) {
    const a = speed(body, from), b = speed(body, to);
    if (a < 0 && b < 0) out.retrograde.push(body);
    if ((a < 0) !== (b < 0)) out.stations.push(`${body} turns ${b < 0 ? 'retrograde' : 'direct'} at ${place(planetLon(body, to))}`);
  }
  return out;
}

// ---- against a birth chart ----
// birth: { date: 'YYYY-MM-DD', time: 'HH:MM' (optional), utcOffset: hours (e.g. -5) }. Without a time the chart is
// cast for noon, and the moon, which moves 13 degrees a day, is left out of everything that needs its degree.
const charts = new Map();
function natal(birth) {
  const key = JSON.stringify(birth);
  if (!charts.has(key)) {
    const ms = Date.parse(`${birth.date}T${birth.time || '12:00'}:00Z`) - (birth.utcOffset || 0) * 3600e3;
    const at = Object.fromEntries(BODIES.map((b) => [b, lon(b, ms)]));
    const timed = Boolean(birth.time);
    // the moon's sign is still sure when the whole day has it in one sign
    const moonSign = timed || signOf(lon('Moon', ms - 12 * 3600e3)) === signOf(lon('Moon', ms + 12 * 3600e3)) ? signOf(at.Moon) : null;
    charts.set(key, { ms, at, timed, moonSign, points: BODIES.filter((b) => timed || b !== 'Moon') });
  }
  return charts.get(key);
}

const ASPECTS = [[0, 'conjunct'], [180, 'opposite'], [90, 'square'], [-90, 'square'], [120, 'trine'], [-120, 'trine']];
const SLOW = ['Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Pluto'];
// What an astrologer would mark on a day against the chart: returns (a body back where it was at birth) and the
// slow planets' exact aspects to the chart's points. -> ['Saturn return (Saturn back at 27° Sagittarius)', …]
function transits(birth, from, to) {
  const chart = natal(birth), out = [];
  if (from < chart.ms) return out;
  for (const body of ['Sun', 'Mars', 'Jupiter', 'Saturn', 'North Node']) {
    if (passes((ms) => lon(body, ms), chart.at[body], from, to) == null) continue;
    out.push(body === 'Sun' ? `Solar return (the sun back at its birth place, ${place(chart.at.Sun)})` : `${body} return (back at its birth place, ${place(chart.at[body])})`);
  }
  if (passes((ms) => lon('North Node', ms), chart.at['North Node'] + 180, from, to) != null) out.push('Nodal opposition (the North Node opposite its birth place)');
  if (chart.timed && passes(moonLon, chart.at.Moon, from, to) != null) out.push(`Lunar return (the moon back at ${place(chart.at.Moon)})`);
  for (const body of SLOW) {
    for (const point of chart.points) {
      if (point === 'North Node') continue;
      for (const [deg, word] of ASPECTS) {
        if (point === body && deg === 0) continue;   // said above, as a return
        if (passes((ms) => planetLon(body, ms), chart.at[point] + deg, from, to) != null) out.push(`${body} ${word} birth ${point} (${place(chart.at[point])})`);
      }
    }
  }
  return [...new Set(out)];
}

// The sky between two moments, usually a local day's midnight and the next:
// { moon, season: { name, at }, sun: { sign, enters }, retrograde: [names], stations: [text], chart: { sun, moon }, transits: [text] }
function sky(from, to, birth = null) {
  const out = { moon: moon(from, to), sun: { sign: signOf(sunLon(to)) }, ...retrogrades(from, to) };
  for (const [deg, name] of SEASONS) { const at = passes(sunLon, deg, from, to); if (at != null) out.season = { name, at }; }
  if (signOf(sunLon(from)) !== out.sun.sign) out.sun.enters = true;
  if (birth && birth.date) {
    const chart = natal(birth);
    out.chart = { sun: signOf(chart.at.Sun), moon: chart.moonSign };
    out.transits = transits(birth, from, to);
  }
  return out;
}

module.exports = { sky, moon, sunLon, moonLon, planetLon, lon, signOf, place, natal, transits, retrogrades };
