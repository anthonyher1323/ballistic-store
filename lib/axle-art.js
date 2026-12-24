// Line drawings of a solid axle for the axle builder: a steering (front) axle seen from the front, and a rear axle
// seen from behind. They are drawings on purpose: a stand-in until a real photo of an assembled axle is set for the
// axle in Admin (store setting axleBuilder.<axle>.photo). Markers are placed over them in percent (lib/axle.js).
const S = 'stroke="#1b1a1c" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"';
const L = '#E4E1DC', M = '#C9C5BF', D = '#A29E98', K = '#77736E';
const bolt = (x, y, r = 5) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${K}" stroke="#1b1a1c" stroke-width="2"/>`;

function diff(cx, cy) { // differential housing with its cover facing us
  const pts = (r, n, rot = 0) => Array.from({ length: n }, (_, i) => { const a = rot + i * 2 * Math.PI / n; return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * 1.06 * Math.sin(a)).toFixed(1)}`; }).join(' ');
  const bolts = Array.from({ length: 10 }, (_, i) => { const a = Math.PI / 10 + i * 2 * Math.PI / 10; return bolt((cx + 84 * Math.cos(a)).toFixed(1), (cy + 89 * Math.sin(a)).toFixed(1), 4.5); }).join('');
  return `<ellipse cx="${cx}" cy="${cy}" rx="112" ry="118" fill="${D}" ${S}/>
<polygon points="${pts(97, 10, Math.PI / 10)}" fill="${M}" ${S}/>
<polygon points="${pts(66, 10, Math.PI / 10)}" fill="${L}" stroke="#1b1a1c" stroke-width="2" stroke-linejoin="round"/>
${bolts}<circle cx="${cx + 4}" cy="${cy - 28}" r="9" fill="${K}" stroke="#1b1a1c" stroke-width="2"/>`;
}
function truss(x1, x2, y, h, over) { // lattice truss welded to the top of the tube; `over` = [from, to] where it climbs over the housing
  const top = y - h, n = Math.max(3, Math.round((x2 - x1) / 78)), w = (x2 - x1) / n;
  let holes = '';
  for (let i = 0; i < n; i++) { const a = x1 + i * w + 12, b = x1 + (i + 1) * w - 12, up = i % 2 === 0; holes += `<polygon points="${a},${up ? y - 9 : top + 9} ${b},${up ? y - 9 : top + 9} ${(a + b) / 2},${up ? top + 9 : y - 9}" fill="#F3F1EE" stroke="#1b1a1c" stroke-width="2" stroke-linejoin="round"/>`; }
  const ramp = over ? `<path d="M${over[0]},${y} L${over[0] + 26},${y - h - 44} L${over[1] - 26},${y - h - 44} L${over[1]},${y} " fill="none" ${S}/><path d="M${over[0] + 8},${top} L${over[0] + 30},${y - h - 44}" fill="none" ${S}/>` : '';
  return `<polygon points="${x1},${y} ${x1 + 16},${top} ${x2 - 6},${top} ${x2},${y}" fill="${M}" ${S}/>${holes}${ramp}`;
}
const bracket = (x, y) => `<path d="M${x - 26},${y} L${x - 20},${y + 50} Q${x},${y + 66} ${x + 20},${y + 50} L${x + 26},${y} Z" fill="${M}" ${S}/><circle cx="${x}" cy="${y + 40}" r="8" fill="#F3F1EE" stroke="#1b1a1c" stroke-width="2"/>`;
const yoke = (x, y) => `<g fill="none" stroke="#1b1a1c" stroke-width="2.2" stroke-dasharray="7 6" stroke-linecap="round"><rect x="${x - 24}" y="${y - 22}" width="48" height="44" rx="6"/><path d="M${x - 24},${y - 22} l-10,-16 M${x + 24},${y - 22} l10,-16"/></g>`;

function steerEnd(x, y, dir) { // dir: -1 = left end, 1 = right end. Inner C, knuckle with high-steer arm, rotor, hub and studs.
  const f = v => x + dir * v;
  const studs = [-44, -15, 15, 44].map(o => `<rect x="${Math.min(f(98), f(130))}" y="${y + o - 4}" width="32" height="8" rx="2" fill="${K}" stroke="#1b1a1c" stroke-width="2"/>`).join('');
  return `<path d="M${f(-6)},${y - 86} L${f(26)},${y - 86} L${f(26)},${y - 60} L${f(10)},${y - 52} L${f(10)},${y + 52} L${f(26)},${y + 60} L${f(26)},${y + 86} L${f(-6)},${y + 86} Z" fill="${D}" ${S}/>
<path d="M${f(22)},${y - 96} L${f(58)},${y - 84} L${f(66)},${y + 70} L${f(40)},${y + 96} L${f(22)},${y + 90} Z" fill="${M}" ${S}/>
<path d="M${f(-22)},${y - 118} L${f(62)},${y - 118} L${f(66)},${y - 96} L${f(-18)},${y - 96} Z" fill="${L}" ${S}/><circle cx="${f(-6)}" cy="${y - 107}" r="6" fill="#F3F1EE" stroke="#1b1a1c" stroke-width="2"/>
<rect x="${Math.min(f(66), f(78))}" y="${y - 108}" width="12" height="216" rx="3" fill="${L}" ${S}/>
<rect x="${Math.min(f(78), f(100))}" y="${y - 46}" width="22" height="92" rx="4" fill="${D}" ${S}/>
${studs}<rect x="${Math.min(f(98), f(112))}" y="${y - 72}" width="14" height="144" rx="4" fill="${M}" ${S}/>`;
}
function rearEnd(x, y, dir) { // rotor, axle flange and wheel studs
  const f = v => x + dir * v;
  const studs = [-44, -15, 15, 44].map(o => `<rect x="${Math.min(f(40), f(72))}" y="${y + o - 4}" width="32" height="8" rx="2" fill="${K}" stroke="#1b1a1c" stroke-width="2"/>`).join('');
  return `<rect x="${Math.min(f(-4), f(14))}" y="${y - 58}" width="18" height="116" rx="4" fill="${D}" ${S}/>
<rect x="${Math.min(f(14), f(26))}" y="${y - 108}" width="12" height="216" rx="3" fill="${L}" ${S}/>
${studs}<rect x="${Math.min(f(40), f(54))}" y="${y - 72}" width="14" height="144" rx="4" fill="${M}" ${S}/>`;
}
const tube = (x1, x2, y) => `<rect x="${x1}" y="${y - 25}" width="${x2 - x1}" height="50" fill="${L}" ${S}/><path d="M${x1 + 6},${y - 12} H${x2 - 6}" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".7"/>`;

export function axleSvg(view) {
  const y = 232;
  const body = view === 'rear'
    ? `${yoke(608, 150)}${tube(150, 400, y)}${tube(600, 850, y)}${truss(190, 398, y - 25, 42)}${truss(602, 810, y - 25, 42)}<path d="M398,${y - 67} L424,${y - 138} L576,${y - 138} L602,${y - 67}" fill="none" ${S}/>${bracket(250, y + 25)}${bracket(750, y + 25)}${diff(500, y)}${rearEnd(150, y, -1)}${rearEnd(850, y, 1)}`
    : `${yoke(738, 150)}${tube(185, 520, y)}${tube(740, 815, y)}${truss(215, 518, y - 25, 42)}<path d="M518,${y - 67} L548,${y - 138} L712,${y - 138} L742,${y - 67}" fill="none" ${S}/>${bracket(270, y + 25)}${bracket(778, y + 25)}${diff(630, y)}${steerEnd(185, y, -1)}${steerEnd(815, y, 1)}`;
  return `<svg class="axle-art" viewBox="30 70 940 350" role="img" aria-label="${view === 'rear' ? 'Drawing of a rear axle' : 'Drawing of a front steering axle'}" preserveAspectRatio="xMidYMid meet">
<ellipse cx="500" cy="392" rx="430" ry="16" fill="#000" opacity=".1"/>${body}</svg>`;
}
