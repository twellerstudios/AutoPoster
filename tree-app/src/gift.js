import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { paperMaterial, TILE } from './patterns.js';
import { makeItem } from './items.js';

const { PI, sin, cos, min, max } = Math;
const clamp = (x) => min(1, max(0, x));
const smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
const span = (p, a, b) => smooth((p - a) / (b - a));

const DIMS = { cube: [1.05, 0.98, 1.05], flat: [1.5, 0.44, 1.12], tall: [0.82, 1.46, 0.82], long: [1.86, 0.56, 0.74], round: [1.16, 0.84, 1.16] };
export const dims = (d) => DIMS[d.shape].map((v) => v * [0.84, 1, 1.16][d.size]);

const std = (color, roughness = 0.6, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });

// ── Ribbon strips ────────────────────────────────────

/** A flat strip through points; side = across-the-strip direction at each point. */
function strip(pts, sides, width) {
  const pos = [], idx = [], uv = [];
  pts.forEach((p, i) => {
    const s = sides[i] || sides;
    pos.push(p.x - s.x * width / 2, p.y - s.y * width / 2, p.z - s.z * width / 2, p.x + s.x * width / 2, p.y + s.y * width / 2, p.z + s.z * width / 2);
    uv.push(0, i, 1, i);
    if (i) { const a = i * 2; idx.push(a - 2, a - 1, a, a, a - 1, a + 1); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
const V = (x, y, z) => new THREE.Vector3(x, y, z);

/** Folds a ribbon path over sharp corners: each leg is its own quad so the light breaks at the edge. */
function folded(points, sides, width) {
  const parts = [];
  for (let i = 1; i < points.length; i++) parts.push(strip([points[i - 1], points[i]], [sides[i - 1], sides[i - 1]], width));
  return mergeGeometries(parts);
}

/** Pairs of strips that start under the box and meet on top, so they can be "pulled" around it. */
function ribbonParts(d, w, h, dp) {
  const o = 0.016, W = w / 2 + o, D = dp / 2 + o, T = h + o, B = 0.004;
  const wide = d.ribbon === 'twine' ? 0.022 : max(0.1, min(w, dp) * 0.13);
  const X = V(1, 0, 0), Z = V(0, 0, 1), out = [];
  const alongX = (off = 0) => [1, -1].forEach((s) => out.push(folded([V(0, B, off), V(s * W, B, off), V(s * W, T, off), V(0, T, off)], [Z, Z, Z, Z], wide)));
  const alongZ = (off = 0) => [1, -1].forEach((s) => out.push(folded([V(off, B, 0), V(off, B, s * D), V(off, T, s * D), V(off, T, 0)], [X, X, X, X], wide)));
  if (d.ribbon === 'none') return { parts: [], top: V(0, h, 0), wide };
  if (d.shape === 'round' && (d.ribbon === 'band' || d.ribbon === 'corner')) {
    const r = w / 2 + o;
    (d.ribbon === 'band' ? [h * 0.55] : [h * 0.3, h * 0.74]).forEach((y) => [1, -1].forEach((s) => {
      const p = []; for (let i = 0; i <= 24; i++) { const a = -PI / 2 + s * PI * (i / 24); p.push(V(cos(a) * r, y, sin(a) * r)); }
      out.push(strip(p, p.map(() => V(0, 1, 0)), wide));
    }));
    return { parts: out, top: V(0, h, 0), wide };
  }
  if (d.ribbon === 'corner') {
    // The real diagonal tie: across two opposite corners of the lid, and under.
    const ax = w * 0.12, az = dp * 0.08;
    const loop = [V(-W, T, az), V(-ax, T, D), V(ax, B, D), V(W, B, -az), V(W, T, -az), V(ax, T, -D), V(-ax, B, -D), V(-W, B, az), V(-W, T, az)];
    const n = [V(0, 1, 0), V(0, 0, 1), V(0, -1, 0), V(1, 0, 0), V(0, 1, 0), V(0, 0, -1), V(0, -1, 0), V(-1, 0, 0)];
    // Cut along the box's own edges, so each leg meets the next exactly at the fold
    const edge = [Z, X, X, Z, Z, X, X, Z, Z];
    for (let i = 0; i < 8; i++) {
      const dir = loop[i + 1].clone().sub(loop[i]).normalize(), across = n[i].clone().cross(dir).normalize();
      const cut = [edge[i], edge[i + 1]].map((q) => q.clone().multiplyScalar(1 / q.dot(across)));
      out.push(strip([loop[i], loop[i + 1]], cut, wide * 0.8));
    }
    return { parts: out, top: V((-W - ax) / 2, T, (az + D) / 2), wide };
  }
  if (d.ribbon === 'twine') { [-0.03, 0.03].forEach((q) => { alongX(q); alongZ(q); }); return { parts: out, top: V(0, T, 0), wide: 0.05 }; }
  alongX(); if (d.ribbon === 'cross') alongZ();
  return { parts: out, top: V(0, T, 0), wide };
}

/** One loop of a bow: out, round and back, its face turned up so you see the ribbon, not its edge. */
function loopGeo(len, high, width, lean = 0.75) {
  const p = [], s = [], n = 22;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * PI, out = sin(a), back = cos(a);                    // back: +1 underside, -1 top
    p.push(V(len * out ** 0.75, 0.012 + high * (0.5 - 0.5 * back) * (0.45 + 0.55 * out) + high * 0.35 * out, 0));
    s.push(V(0, lean * out, 1).normalize());
  }
  const g = strip(p, s, width), q = g.attributes.position;                   // pinched at the knot
  for (let i = 0; i <= n; i++) { const k = 0.42 + 0.58 * sin((i / n) * PI) ** 0.6; [0, 1].forEach((e) => { const j = i * 2 + e; q.setXYZ(j, q.getX(j), p[i].y + (q.getY(j) - p[i].y) * k, q.getZ(j) * k); }); }
  g.computeVertexNormals(); return g;
}
function tailGeo(len, width, drop) {
  const p = [], s = [];
  for (let i = 0; i <= 10; i++) { const t = i / 10; p.push(V(len * t, 0.012 + 0.05 * sin(t * PI * 1.5) * (1 - t) + drop * t * t, 0.03 * sin(t * 5))); s.push(V(0, 0, 1)); }
  const g = strip(p, s, width);
  // Swallow-tail cut
  const a = g.attributes.position, n = a.count; const tip = p[10], back = p[8];
  a.setXYZ(n - 2, a.getX(n - 2) + 0.05, a.getY(n - 2), a.getZ(n - 2)); a.setXYZ(n - 1, a.getX(n - 1) + 0.05, a.getY(n - 1), a.getZ(n - 1));
  void tip; void back;
  g.computeVertexNormals(); return g;
}
export function bowGeometry(kind, size, width) {
  const g = [], put = (geo, ry, rz = 0, y = 0) => { geo.rotateZ(rz); geo.rotateY(ry); geo.translate(0, y, 0); g.push(geo); };
  if (kind === 'classic') {
    [[0.1, 0.8], [PI - 0.1, -0.8]].forEach(([a, lean]) => { put(loopGeo(size * 0.52, size * 0.3, width * 2.1, lean), a, 0.06); });
    [0.75, PI - 0.55].forEach((a) => put(tailGeo(size * 0.6, width * 1.25, 0), -a));
    const k = new THREE.SphereGeometry(width * 0.66, 14, 10); k.scale(0.85, 0.8, 1.05); k.translate(0, width * 0.55, 0); g.push(k);
  } else if (kind === 'full') {
    [[8, 0.5, 0.16, 0.05, 0], [7, 0.4, 0.2, 0.5, 0.3], [5, 0.27, 0.2, 0.95, 0.1]].forEach(([n, l, hh, tilt, off]) => { for (let i = 0; i < n; i++) put(loopGeo(size * l, size * hh, width * 1.25, 0.35), off + (i / n) * PI * 2, tilt, size * tilt * 0.06); });
  } else if (kind === 'curls') {
    for (let i = 0; i < 9; i++) {
      const p = [], s = [], turns = 2.4 + (i % 3) * 0.6, r = size * 0.075;
      for (let j = 0; j <= 40; j++) { const t = j / 40, a = t * turns * PI * 2; p.push(V(0.04 + size * 0.62 * t, r * 1.1 + r * cos(a) + size * 0.14 * sin(t * PI), r * sin(a))); s.push(V(1, 0, 0)); }
      put(strip(p, s, width * 0.34), (i / 9) * PI * 2 + 0.2 * (i % 2), (i % 3) * 0.16);
    }
  }
  // All bows need the same attributes to merge
  return g.length ? mergeGeometries(g.map((q) => { q.index || q.setIndex([...Array(q.attributes.position.count).keys()]); return q; })) : null;
}

// ── Toppers and tags ─────────────────────────────────

function topperMesh(kind, s) {
  const g = new THREE.Group(), add = (geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); g.add(m); return m; };
  if (kind === 'holly') {
    const sh = new THREE.Shape(); sh.moveTo(0, 0);
    for (let i = 1; i <= 4; i++) sh.quadraticCurveTo((i - 0.5) * 0.09, 0.03, i * 0.09, i === 4 ? 0 : 0.085);
    for (let i = 3; i >= 0; i--) sh.quadraticCurveTo((i + 0.5) * 0.09, -0.03, i * 0.09, i ? -0.085 : 0);
    const leaf = new THREE.ExtrudeGeometry(sh, { depth: 0.008, bevelEnabled: false }), m = std('#2c6a45', 0.35);
    [0.3, 2.5, 4.3].forEach((a, i) => { const l = add(leaf, m, 0, 0.05 + i * 0.012, 0); l.rotation.set(-PI / 2 + 0.25, 0, a, 'YXZ'); });
    [[0, 0.09, 0], [0.07, 0.08, 0.03], [0.01, 0.08, 0.075]].forEach((p) => add(new THREE.SphereGeometry(0.043, 12, 10), std('#c0222c', 0.22), ...p));
  } else if (kind === 'cane') {
    const pts = [V(0, 0, 0), V(0, 0.3, 0), V(0.04, 0.4, 0), V(0.12, 0.42, 0), V(0.17, 0.34, 0)];
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64; const c = cv.getContext('2d'); c.fillStyle = '#fbf6ec'; c.fillRect(0, 0, 64, 64); c.fillStyle = '#c0222c';
    c.beginPath(); c.moveTo(0, 0); c.lineTo(30, 0); c.lineTo(64, 64); c.lineTo(34, 64); c.fill(); c.beginPath(); c.moveTo(-64, 0); c.lineTo(-34, 0); c.lineTo(0, 64); c.lineTo(-30, 64); c.fill();
    const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(9, 1); t.colorSpace = THREE.SRGBColorSpace;
    const m = add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 28, 0.032, 10), std('#fff', 0.25, 0, { map: t }), -0.08, 0.05, 0.02, -1.15, 0, 0.5); m.rotation.order = 'YXZ';
  } else if (kind === 'cinnamon') {
    [-0.06, 0, 0.06].forEach((z, i) => add(new THREE.CylinderGeometry(0.034, 0.034, 0.46, 9, 1, false), std('#8a4b22', 0.9), 0, 0.05 + (i === 1 ? 0.045 : 0), z * (i === 1 ? 0 : 1), 0, 0.5, PI / 2));
    add(new THREE.TorusGeometry(0.075, 0.012, 6, 18), std('#efe2c4', 0.9), 0, 0.065, 0, 0, 0.5 + PI / 2, 0);
  } else if (kind === 'bell') {
    const pr = [[0, 0.24], [0.05, 0.235], [0.085, 0.18], [0.1, 0.09], [0.14, 0.02], [0.15, 0]].map((p) => new THREE.Vector2(...p));
    [-1, 1].forEach((k) => { add(new THREE.LatheGeometry(pr, 20), std('#e0b04a', 0.22, 0.9, { side: THREE.DoubleSide }), k * 0.1, 0.12, 0.02, 0.9, 0, k * 0.7); add(new THREE.SphereGeometry(0.035, 8, 8), std('#b98530', 0.3, 0.9), k * 0.14, 0.1, 0.09); });
  } else if (kind === 'star') add(starGeo(0.2, 0.05), std('#e6b955', 0.25, 0.85), 0, 0.14, 0.02, -0.7, 0, 0.12);
  g.scale.setScalar(s);
  return g;
}
export function starGeo(r, depth, n = 5) {
  const s = new THREE.Shape();
  for (let i = 0; i < n * 2; i++) { const a = PI / 2 + (i * PI) / n, k = i % 2 ? r * 0.45 : r; s[i ? 'lineTo' : 'moveTo'](cos(a) * k, sin(a) * k); }
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: r * 0.1, bevelThickness: depth * 0.8, bevelSegments: 1 });
  g.translate(0, 0, -depth / 2); return g;
}

function tagTexture(kind, to, from) {
  const cv = document.createElement('canvas'); cv.width = 320; cv.height = 256; const c = cv.getContext('2d');
  c.fillStyle = '#f7efdc'; c.fillRect(0, 0, 320, 256);
  c.fillStyle = '#17352a'; c.textAlign = 'center'; c.textBaseline = 'middle';
  const line = (txt, y, px, w) => { let s = px; do { c.font = `italic 500 ${s}px "TreeItalic", Georgia, serif`; s -= 2; } while (c.measureText(txt).width > w && s > 16); c.fillText(txt, 160, y); };
  const wide = kind === 'classic' ? 260 : 190;
  if (to) line('to ' + to, 104, 46, wide);
  line('from ' + (from || '…'), to ? 168 : 136, 56, wide);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
function tagMesh(d, to, from) {
  const s = new THREE.Shape();
  if (d.tag === 'round') s.absarc(0, 0, 0.2, 0, PI * 2);
  else if (d.tag === 'star') for (let i = 0; i < 16; i++) { const a = PI / 2 + (i * PI) / 8, k = i % 2 ? 0.19 : 0.235; s[i ? 'lineTo' : 'moveTo'](cos(a) * k, sin(a) * k); }
  else { s.moveTo(-0.24, -0.16); s.lineTo(0.24, -0.16); s.lineTo(0.24, 0.1); s.lineTo(0.15, 0.17); s.lineTo(-0.15, 0.17); s.lineTo(-0.24, 0.1); s.closePath(); }
  const g = new THREE.ShapeGeometry(s, 24), p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 0.5 + 0.5, p.getY(i) / 0.4 + 0.5);
  const m = new THREE.Mesh(g, std('#fff', 0.9, 0, { map: tagTexture(d.tag, to, from), side: THREE.DoubleSide }));
  m.castShadow = false; return m;
}

// ── The wrapping paper ───────────────────────────────

/** A paper panel in the sheet's own flat coordinates, folding towards +y at its hinge. */
function panel(poly, mat, u0, v0) {
  const s = new THREE.Shape(poly.map(([x, z]) => new THREE.Vector2(x, z)));
  const g = new THREE.ShapeGeometry(s), p = g.attributes.position, uv = [];
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getY(i); p.setXYZ(i, x, 0, z); uv.push(-(z + v0) / TILE, (x + u0) / TILE); }   // upright on the side that faces you
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  // Pattern side faces down (outside of the parcel). ShapeGeometry winding is CCW in x,y; with y -> z that already points to -y.
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat); m.castShadow = m.receiveShadow = true; return m;
}

class BoxPaper {
  constructor(w, h, dp, mat) {
    // The tube runs along the long side, so on a phone the sheet lies towards you.
    const W = dp + 0.012, D = w + 0.012, H = h + 0.006, e = min(H * 0.6, W / 2 + 0.01), ov = 0.07;   // ends just long enough to meet
    this.group = new THREE.Group(); this.group.rotation.y = -PI / 2;
    this.long = W * 2 + H * 2 + ov * 2; this.wide = D + e * 2; this.ends = [];
    const trap = (x0, x1, l, r) => (s) => { const t = min(e * 0.62, W * 0.36); return s > 0 ? [[x0, 0], [x1, 0], [x1 - r * t, e], [x0 + l * t, e]] : [[x0 + l * t, -e], [x1 - r * t, -e], [x1, 0], [x0, 0]]; };
    const flaps = (parent, shape, u0, layer, kind) => [1, -1].forEach((s) => {
      const g = new THREE.Group(); g.position.z = s * (D / 2 + layer); g.add(panel(shape(s), mat, u0, s * D / 2)); parent.add(g); this.ends.push({ g, s, kind });
    });
    const base = new THREE.Group(); base.add(panel([[-W / 2, -D / 2], [W / 2, -D / 2], [W / 2, D / 2], [-W / 2, D / 2]], mat, 0, 0));
    flaps(base, trap(-W / 2, W / 2, 1, 1), 0, 0.005, 'under'); this.group.add(base);
    const side = (s, lift) => {
      const g = new THREE.Group(); g.position.x = s * (W / 2 + lift);
      const R = (a, b) => (s > 0 ? [[a, -D / 2], [b, -D / 2], [b, D / 2], [a, D / 2]] : [[-b, -D / 2], [-a, -D / 2], [-a, D / 2], [-b, D / 2]]);
      const HH = H + lift, u = s * W / 2;
      g.add(panel(R(0, HH), mat, u, 0)); flaps(g, (k) => (s > 0 ? trap(0, HH, 0, 0)(k) : trap(-HH, 0, 0, 0)(k)), u, 0, 'side');
      const t = new THREE.Group(); t.position.x = s * HH; const L = W / 2 + ov;
      t.add(panel(R(0, L), mat, u + s * HH, 0));
      flaps(t, (k) => (s > 0 ? trap(0, W / 2, 0, 1)(k) : trap(-W / 2, 0, 1, 0)(k)), u + s * HH, 0.0025, 'over'); g.add(t); base.add(g);
      return { g, t, s };
    };
    this.near = side(1, 0); this.far = side(-1, 0.0025);
    this.set(1);
  }
  set(p) {
    const q = PI / 2, a = span(p, 0.0, 0.2), b = span(p, 0.14, 0.34), c = span(p, 0.26, 0.46), d = span(p, 0.4, 0.6);
    this.near.g.rotation.z = q * a; this.near.t.rotation.z = q * b; this.far.g.rotation.z = -q * c; this.far.t.rotation.z = -q * d;
    const k = { side: span(p, 0.6, 0.75), over: span(p, 0.7, 0.86), under: span(p, 0.82, 1) };
    this.ends.forEach((f) => { f.g.rotation.x = -f.s * q * k[f.kind]; });
  }
}

class RoundPaper {
  constructor(w, h, mat) {
    this.r = w / 2 + 0.008; this.h = h; this.n = 72; this.long = PI * w;
    const rows = this.rows = [0.004, h, h + this.r * 0.5, h + this.r], pos = [], uv = [], idx = [], N = this.n;
    rows.forEach((y, j) => { for (let i = 0; i <= N; i++) { const s = (i / N - 0.5) * 2 * PI * this.r; pos.push(0, 0, 0); uv.push(s / TILE, y / TILE); if (i && j) { const a = j * (N + 1) + i, b = a - N - 1; idx.push(b - 1, b, a, a, a - 1, b - 1); } } });
    this.geo = new THREE.BufferGeometry(); this.geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); this.geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); this.geo.setIndex(idx);
    const m = new THREE.Mesh(this.geo, mat); m.castShadow = m.receiveShadow = true; m.frustumCulled = false;
    this.group = new THREE.Group(); this.group.add(m); this.set(1);
  }
  set(p) {
    const { r, n, rows, h } = this, P = this.geo.attributes.position, on = PI * (0.12 + 0.88 * span(p, 0, 0.62)), fold = span(p, 0.6, 1);
    rows.forEach((y, j) => {
      const up = max(0, y - h), a = fold * PI / 2;
      for (let i = 0; i <= n; i++) {
        const t = (i / n - 0.5) * 2 * PI, q = max(-on, min(on, t)), rest = (t - q) * r;
        const pleat = up ? (i % 2 ? 0.012 : -0.004) * fold : 0, rr = r - up * sin(a);
        P.setXYZ(j * (n + 1) + i, sin(q) * max(0.004, rr) + cos(q) * rest, min(y, h) + up * cos(a) + 0.004 * fold * j + pleat, cos(q) * max(0.004, rr) - sin(q) * rest);
      }
    });
    P.needsUpdate = true; this.geo.computeVertexNormals();
  }
}

// ── Tape, for gifts wrapped by hand ──────────────────
// Each bit is [ side, across, up, tilt ]: side 0 top, 1 front, 2 right, 3 left, 4 back, 5 round a hat box. Across and up run -100 to 100.
const TAPE = { w: 0.32, h: 0.085 };
function tapeMesh([side, u, v, tilt], { x: w, y: h, z: dp }, round) {
  const o = 0.0145, a = (tilt * PI) / 180, g = new THREE.PlaneGeometry(TAPE.w, TAPE.h, 10, 1), p = g.attributes.position, ex = (TAPE.w * Math.abs(cos(a)) + TAPE.h * Math.abs(sin(a))) / 2 + 0.01, ey = (TAPE.w * Math.abs(sin(a)) + TAPE.h * Math.abs(cos(a))) / 2 + 0.01;
  for (let i = 0; i < p.count; i++) { const end = Math.abs(p.getX(i)) > TAPE.w / 2 - 0.001; if (end) p.setX(i, p.getX(i) - Math.sign(p.getX(i)) * (p.getY(i) > 0 ? 0.012 : 0)); }   // torn, not cut
  g.rotateZ(a); const at = (k, half, e) => max(-(half - e), min(half - e, (k / 100) * half)) || 0;
  if (side === 5 || (round && side)) {
    const r = w / 2 + o, mid = (u / 100) * PI, y = h / 2 + at(v, h / 2, ey);
    for (let i = 0; i < p.count; i++) { const q = mid + p.getX(i) / r; p.setXYZ(i, sin(q) * r, y + p.getY(i), cos(q) * r); }
  } else if (side === 0) {
    let x = at(u, w / 2, ex), z = at(v, dp / 2, ey); if (round) { const d = Math.hypot(x, z), m = w / 2 - 0.18; if (d > m) { x *= m / d; z *= m / d; } }
    g.rotateX(-PI / 2); g.translate(x, h + o, z);
  } else {
    const wide = side === 1 || side === 4 ? w : dp, deep = side === 1 || side === 4 ? dp : w; g.translate(at(u, wide / 2, ex), h / 2 + at(v, h / 2, ey), deep / 2 + o); g.rotateY([0, 0, PI / 2, -PI / 2, PI][side]);
  }
  g.computeVertexNormals(); const m = new THREE.Mesh(g, std('#f3e6bd', 0.3, 0, { transparent: true, opacity: 0.74, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })); m.receiveShadow = true; return m;
}

// ── A whole gift ─────────────────────────────────────

const CARD = () => std('#c9a679', 0.95, 0, { side: THREE.DoubleSide }), TISSUE = () => std('#f3e9d6', 0.9, 0, { side: THREE.DoubleSide });

/**
 * A gift that can be taken apart: lid, paper, ribbon, bow and tag each run
 * from 0 (off) to 1 (on). Wrapping plays them forward, opening plays them back.
 */
export class Gift extends THREE.Group {
  constructor(design, { to = '', from = '', item = null } = {}) {
    super();
    this.design = design; this.to = to; this.from = from;
    this.v = { lid: 1, wrap: 1, ribbon: 1, bow: 1, tag: 1, item: 0 };
    this.build(); if (item) this.setItem(item);
  }
  build() {
    const d = this.design, [w, h, dp] = dims(d); this.size = V(w, h, dp);
    this.body = new THREE.Group(); this.lid = new THREE.Group(); const cm = CARD(), tm = TISSUE();
    const add = (g, geo, mat, x, y, z, rx = 0, ry = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, 0); m.castShadow = m.receiveShadow = true; g.add(m); };
    const i = 0.03, bw = w - i, bd = dp - i, bh = h - i, lh = min(0.2, h * 0.32);
    if (d.shape === 'round') {
      add(this.body, new THREE.CylinderGeometry(bw / 2, bw / 2, bh, 48, 1, true), cm, 0, bh / 2, 0); add(this.body, new THREE.CircleGeometry(bw / 2, 48), tm, 0, 0.02, 0, -PI / 2);
      add(this.lid, new THREE.CylinderGeometry(w / 2, w / 2, lh, 48, 1, true), cm, 0, -lh / 2, 0); add(this.lid, new THREE.CircleGeometry(w / 2, 48), cm, 0, 0, 0, -PI / 2);
    } else {
      [[0, bd / 2, bw, 0], [0, -bd / 2, bw, 0], [bw / 2, 0, bd, PI / 2], [-bw / 2, 0, bd, PI / 2]].forEach(([x, z, l, r]) => add(this.body, new THREE.PlaneGeometry(l, bh), cm, x, bh / 2, z, 0, r));
      add(this.body, new THREE.PlaneGeometry(bw, bd), tm, 0, 0.02, 0, -PI / 2);
      [[0, dp / 2, w, 0], [0, -dp / 2, w, 0], [w / 2, 0, dp, PI / 2], [-w / 2, 0, dp, PI / 2]].forEach(([x, z, l, r]) => add(this.lid, new THREE.PlaneGeometry(l, lh), cm, x, -lh / 2, z, 0, r));
      add(this.lid, new THREE.PlaneGeometry(w, dp), cm, 0, 0, 0, -PI / 2);
    }
    // Tissue paper peeking out
    const tis = new THREE.PlaneGeometry(bw * 0.96, bd * 0.96, 9, 9), tp = tis.attributes.position; let sd = 3; const rnd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
    for (let q = 0; q < tp.count; q++) { const X = tp.getX(q), Y = tp.getY(q); if (d.shape === 'round') { const k = Math.hypot(X, Y) / (bw * 0.47); if (k > 1) { tp.setX(q, X / k); tp.setY(q, Y / k); } } tp.setZ(q, rnd() * 0.11); }
    tis.computeVertexNormals(); add(this.body, tis, new THREE.MeshStandardMaterial({ color: '#f7efdc', roughness: 1, flatShading: true, side: THREE.DoubleSide }), 0, h * 0.5, 0, -PI / 2);
    this.add(this.body, this.lid);

    const mat = paperMaterial(d);
    this.paper = d.shape === 'round' ? new RoundPaper(w, h, mat) : new BoxPaper(w, h, dp, mat); this.add(this.paper.group);

    this.rmat = d.ribbon === 'twine' ? std(d.ribbonColor, 0.95, 0, { side: THREE.DoubleSide }) : std(d.ribbonColor, 0.36, 0.12, { side: THREE.DoubleSide, envMapIntensity: 1.2 });
    const rb = ribbonParts(d, w, h, dp); this.top = rb.top; this.ribbons = new THREE.Group();
    rb.parts.forEach((g) => { const m = new THREE.Mesh(g, this.rmat); m.castShadow = true; m.userData.n = g.index.count; this.ribbons.add(m); }); this.add(this.ribbons);

    this.tape = new THREE.Group(); (d.tape || []).forEach((t) => this.tape.add(tapeMesh(t, this.size, d.shape === 'round'))); this.add(this.tape);
    this.crook = d.hand ? 0.34 : 0; this.bow = new THREE.Group(); this.bow.rotation.z = d.hand ? -0.11 : 0; this.bow.position.copy(this.top); this.bow.position.y = h + 0.018;
    const bs = min(w, dp) * (d.ribbon === 'corner' ? 0.72 : 0.95), bg = d.bow === 'none' ? null : bowGeometry(d.bow, max(0.62, bs), max(0.09, rb.wide * (d.ribbon === 'twine' ? 1.1 : 0.9)));
    if (bg) { const m = new THREE.Mesh(bg, this.rmat); m.castShadow = true; m.rotation.y = d.ribbon === 'corner' ? PI / 4 : 0; this.bow.add(m); }
    if (d.topper !== 'none') { const t = topperMesh(d.topper, max(0.75, min(w, dp) * 0.95)); t.position.y = bg ? 0.1 : 0; t.position.z = bg ? 0.03 : 0; t.traverse((o) => { if (o.isMesh) o.castShadow = true; }); this.bow.add(t); }
    this.add(this.bow);
    this.buildTag(); this.apply();
  }
  buildTag() {
    if (this.tag) { this.remove(this.tag); disposeTree(this.tag); }
    const { x: w, y: h, z: dp } = this.size, z = dp / 2 + 0.045, x = w * 0.24, y = h - 0.24;
    this.tag = new THREE.Group(); const t = tagMesh(this.design, this.to, this.from); t.position.set(x, max(0.17, y), z); t.rotation.set(-0.05, 0, -0.1); this.tag.add(t);
    const c = new THREE.QuadraticBezierCurve3(V(this.top.x, h + 0.05, this.top.z), V(x, h + 0.09, z * 0.95), V(x + 0.01, max(0.17, y) + 0.15, z + 0.004));
    this.tag.add(new THREE.Mesh(new THREE.TubeGeometry(c, 14, 0.006, 5), std('#e9d9b4', 0.9))); this.add(this.tag); this.apply();
  }
  stick(t) { const m = tapeMesh(t, this.size, this.design.shape === 'round'); this.tape.add(m); return m; }
  /** Where on the wrapped gift is this point (in the gift's own space)? */
  side(p) {
    const { x: w, y: h, z: dp } = this.size, pc = (n) => Math.round(max(-100, min(100, n * 100))), up = pc((p.y - h / 2) / (h / 2));
    if (this.design.shape === 'round') return p.y > h - 0.02 ? [0, pc(p.x / (w / 2)), pc(p.z / (dp / 2))] : [5, pc(Math.atan2(p.x, p.z) / PI), up];
    const X = p.x / (w / 2), Y = (p.y - h / 2) / (h / 2), Z = p.z / (dp / 2), m = max(Math.abs(X), Math.abs(Y), Math.abs(Z));
    if (m === Math.abs(Y)) return [0, pc(X), pc(Z)]; if (m === Math.abs(Z)) return Z > 0 ? [1, pc(X), up] : [4, pc(-X), up]; return X > 0 ? [2, pc(-Z), up] : [3, pc(Z), up];
  }
  setNames(to, from) { this.to = to; this.from = from; this.buildTag(); }
  setItem(key) {
    if (this.item) { this.remove(this.item); disposeTree(this.item); }
    this.itemKey = key; this.item = key ? makeItem(key) : null; if (this.item) this.add(this.item); this.apply();
  }
  setDesign(d) {
    const { item } = this; [...this.children].forEach((c) => { if (c !== item) { this.remove(c); disposeTree(c); } }); this.tag = null; this.design = d; this.build();
  }
  stamp() { return Object.values(this.v).join(); }
  /** Put the current amounts (this.v) on screen. */
  apply() {
    const { v, size, design } = this; if (!this.tag || !this.bow) return; this.drawn = this.stamp();
    const l = 1 - v.lid; this.lid.position.set(size.x * 0.95 * smooth(l), size.y + 0.012 + sin(min(1, l) * PI) * 0.75 - (size.y - 0.32) * smooth(max(0, l * 2 - 1)), -size.z * 0.35 * smooth(l)); this.lid.rotation.z = -1.15 * smooth(l);
    this.paper.set(clamp(v.wrap)); this.paper.group.visible = v.wrap >= 0;
    this.body.visible = this.lid.visible = v.wrap < 0.995;
    this.ribbons.children.forEach((m, i) => { const n = m.userData.n, k = design.ribbon === 'corner' && design.shape !== 'round' ? clamp(v.ribbon * 8 - i) : clamp(v.ribbon); m.visible = k > 0.002; m.geometry.setDrawRange(0, Math.ceil((n * k) / 6) * 6); });
    this.bow.visible = v.bow > 0.01; this.bow.scale.setScalar(max(0.001, v.bow)); this.bow.rotation.y = (1 - v.bow) * 2 + this.crook; this.tape.visible = v.wrap >= 0.995;
    this.tag.visible = v.tag > 0.01; this.tag.scale.setScalar(max(0.001, v.tag));
    if (this.item) {
      const k = smooth(v.item); this.item.visible = v.item > 0.001;
      const fit = min(size.x, size.z) * 0.72; this.item.scale.setScalar(fit + (1.05 - fit) * k);
      this.item.position.y = 0.1 + (size.y + 0.62 - 0.1) * k;
    }
  }
  /** One light mesh per material, for standing under the tree. */
  bake() {
    this.updateMatrixWorld(true); const inv = this.matrixWorld.clone().invert(), by = new Map(), out = new THREE.Group();
    this.traverse((o) => {
      if (!o.isMesh || !o.visible || (this.item && o.parent === this.item)) return;
      for (let p = o; p && p !== this; p = p.parent) if (!p.visible) return;
      let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone(); g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
      const key = o.material.map ? o.material.uuid : [o.material.color.getHexString(), o.material.roughness, o.material.metalness].join(); if (!by.has(key)) by.set(key, { m: o.material, g: [] }); by.get(key).g.push(g);
    });
    by.forEach(({ m, g }) => { const mesh = new THREE.Mesh(mergeGeometries(g), m); mesh.castShadow = true; mesh.receiveShadow = true; out.add(mesh); }); out.userData.size = this.size;
    return out;
  }
}

export function disposeTree(o) {
  o.traverse((m) => { if (!m.isMesh && !m.isPoints) return; m.geometry.dispose(); (Array.isArray(m.material) ? m.material : [m.material]).forEach((q) => { if (!q.userData.shared) { q.map && q.map.dispose(); q.dispose(); } }); });
}
