// SCRIBE mark generator. name -> FNV-1a hash -> mulberry32 PRNG -> stippled scroll + glyph (SVG).
// Same name = same scroll, every time. No image files, no AI. Works in browser and Node.

export function normalizeName(raw = "") {
  return String(raw)
    .toUpperCase()
    .replace(/[•·\s_\-]+/g, ".")
    .replace(/[^A-Z0-9.]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.|\.$/g, "")
    .slice(0, 28);
}
export const displayName = (n) => String(n).replace(/\./g, "•");

export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (n) => Math.round(n * 10) / 10;
const P = (p) => `${f(p[0])},${f(p[1])}`;

// glyph: rune strokes on a 3x4 grid
function glyph(rng, cx, cy, s) {
  const pt = (c, r) => [cx + (c - 1) * 11 * s, cy + (r - 1.5) * 10 * s];
  const strokes = [];
  const staves = rng() < 0.7 ? [1] : [0, 2];
  for (const c of staves) strokes.push([pt(c, 0), pt(c, 3)]);
  const n = 1 + Math.floor(rng() * 3), mirror = rng() < 0.4;
  let guard = 0;
  while (strokes.length < staves.length + n * (mirror ? 2 : 1) && guard++ < 40) {
    const c = staves[Math.floor(rng() * staves.length)], r = Math.floor(rng() * 4);
    const dc = rng() < 0.5 ? -1 : 1, dr = [-1, 0, 1][Math.floor(rng() * 3)];
    const c2 = c + dc, r2 = r + dr;
    if (c2 < 0 || c2 > 2 || r2 < 0 || r2 > 3) continue;
    strokes.push([pt(c, r), pt(c2, r2)]);
    if (mirror && staves.length === 1) strokes.push([pt(2 - c, r), pt(2 - c2, r2)]);
  }
  return strokes.map(([a, b]) => `M${P(a)} L${P(b)}`).join(" ");
}

export function carve(rawName, opts = {}) {
  const name = normalizeName(rawName) || "SCRIBE";
  const hash = fnv1a(name);
  const rng = mulberry32(hash);
  const size = opts.size || 200;
  const id = "q" + hash.toString(36) + (opts.uid || "");

  const hue = Math.floor(258 + rng() * 40); // lavender family, like the logo
  const flip = rng() < 0.3;

  // ring with one gap
  const rr = 66 + rng() * 10, rcx = 112 + (rng() - 0.5) * 8, rcy = 92 + (rng() - 0.5) * 8;
  const circ = 2 * Math.PI * rr, gap = circ * (0.12 + rng() * 0.18), off = rng() * circ;

  // parchment sheet (slanted, wavy bottom) between two rolls
  const j = () => (rng() - 0.5) * 10;
  const TL = [52 + j(), 64 + j()], TR = [128 + j(), 52 + j()];
  const BR = [150 + j(), 146 + j()], BL = [76 + j(), 158 + j()];
  const sag = 8 + rng() * 14;
  const sheet = `M${P(TL)} C${f(TL[0] + 25)},${f(TL[1] - 8)} ${f(TR[0] - 25)},${f(TR[1] + 6)} ${P(TR)}
    C${f(TR[0] + 8)},${f(TR[1] + 30)} ${f(BR[0] - 14)},${f(BR[1] - 40)} ${P(BR)}
    C${f(BR[0] - 25)},${f(BR[1] + sag)} ${f(BL[0] + 25)},${f(BL[1] - sag)} ${P(BL)}
    C${f(BL[0] - 6)},${f(BL[1] - 40)} ${f(TL[0] + 10)},${f(TL[1] + 40)} ${P(TL)}Z`;

  // rolls (top-left and bottom-right), with a spiral line inside
  const r1 = { x: TL[0] - 2, y: TL[1] + 14, rx: 15 + rng() * 5, ry: 20 + rng() * 6 };
  const r2 = { x: BR[0] - 6, y: BR[1] - 2, rx: 26 + rng() * 7, ry: 14 + rng() * 4 };
  const roll = (r) => `<ellipse cx="${f(r.x)}" cy="${f(r.y)}" rx="${f(r.rx)}" ry="${f(r.ry)}" fill="url(#${id}g)"/>`;
  const spiral = (r) => `<path d="M${f(r.x + r.rx * 0.55)},${f(r.y)} a${f(r.rx * 0.5)},${f(r.ry * 0.5)} 0 1,0 ${f(-r.rx * 0.5)},${f(r.ry * 0.45)}" fill="none" stroke="#000" stroke-width="2.2" stroke-linecap="round"/>`;

  // star
  const ss = 9 + rng() * 9, sx = 40 + rng() * 40, sy = 22 + rng() * 22, w = ss * 0.16;
  const star = `M${f(sx)},${f(sy - ss * 1.4)} L${f(sx + w)},${f(sy - w)} L${f(sx + ss)},${f(sy)} L${f(sx + w)},${f(sy + w)} L${f(sx)},${f(sy + ss * 1.2)} L${f(sx - w)},${f(sy + w)} L${f(sx - ss * 1.3)},${f(sy)} L${f(sx - w)},${f(sy - w)}Z`;

  // writing: glyph + a couple of wavy ink lines
  const gcx = (TL[0] + BR[0]) / 2 + 2, gcy = (TL[1] + BR[1]) / 2 - 6;
  const g = glyph(rng, gcx, gcy, 0.9 + rng() * 0.2);
  const lines = [];
  const nl = 1 + Math.floor(rng() * 3);
  for (let i = 0; i < nl; i++) {
    const y = gcy + 24 + i * 9, x0 = gcx - 22 + rng() * 6, x1 = gcx + 16 + rng() * 10, a = 2 + rng() * 2;
    lines.push(`M${f(x0)},${f(y)} q${f((x1 - x0) / 4)},${f(-a)} ${f((x1 - x0) / 2)},0 t${f((x1 - x0) / 2)},0`);
  }

  const seed = hash % 997;
  const bg = opts.background ? `<rect width="200" height="200" fill="${opts.background}"/>` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="${size}" height="${size}" role="img" aria-label="${displayName(name)}">
<defs>
<linearGradient id="${id}g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#fbf7ff"/><stop offset=".45" stop-color="#e9e0f5" stop-opacity=".8"/>
<stop offset=".72" stop-color="hsl(${hue} 90% 70%)" stop-opacity=".85"/><stop offset="1" stop-color="hsl(${hue} 85% 60%)" stop-opacity=".35"/></linearGradient>
<linearGradient id="${id}r" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset="1" stop-color="hsl(${hue} 80% 70%)" stop-opacity=".45"/></linearGradient>
<filter id="${id}s" x="-10%" y="-10%" width="120%" height="120%">
<feTurbulence type="fractalNoise" baseFrequency="1.35" numOctaves="1" seed="${seed}" result="n"/>
<feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.6 0 0 0 -0.3" result="na"/>
<feComposite in="SourceGraphic" in2="na" operator="arithmetic" k2="1" k3="-1" k4="0.18" result="d"/>
<feComponentTransfer in="d" result="t"><feFuncA type="discrete" tableValues="0 1"/></feComponentTransfer>
<feComposite in="SourceGraphic" in2="t" operator="in" result="c"/>
<feComponentTransfer in="c"><feFuncA type="linear" slope="8"/></feComponentTransfer>
</filter>
</defs>${bg}
<g transform="${flip ? "translate(200 0) scale(-1 1)" : ""}">
<g filter="url(#${id}s)">
<circle cx="${f(rcx)}" cy="${f(rcy)}" r="${f(rr)}" fill="none" stroke="url(#${id}r)" stroke-width="3.2" stroke-dasharray="${f(circ - gap)} ${f(gap)}" stroke-dashoffset="${f(off)}"/>
<path d="${star}" fill="#fff"/>
<path d="${sheet}" fill="url(#${id}g)"/>
${roll(r1)}${roll(r2)}
</g>
${spiral(r1)}${spiral(r2)}
<path d="${lines.join(" ")}" fill="none" stroke="#000" stroke-width="3" stroke-linecap="round"/>
<path d="${g}" fill="none" stroke="#000" stroke-width="5" stroke-linecap="round"/>
<path d="${g}" fill="none" stroke="hsl(${hue} 90% 72%)" stroke-opacity=".5" stroke-width="1.4" stroke-linecap="round"/>
</g>
</svg>`;
  return { name, hash, hex: hash.toString(16).padStart(8, "0"), hue, svg };
}
