import * as THREE from 'three';

// One tile of wrapping paper, drawn once per design and repeated.
export const TILE = 0.62;            // world units one tile covers
const S = 256;

function star(c, x, y, r, n = 5, inner = 0.42, rot = -Math.PI / 2) {
  c.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const a = rot + (i * Math.PI) / n, k = i % 2 ? r * inner : r;
    c.lineTo(x + Math.cos(a) * k, y + Math.sin(a) * k);
  }
  c.closePath(); c.fill();
}
function fir(c, x, y, s) {
  for (let i = 0; i < 3; i++) {
    const w = s * (0.34 + i * 0.16), t = y - s * 0.62 + i * s * 0.32;
    c.beginPath(); c.moveTo(x, t); c.lineTo(x + w, t + s * 0.46); c.lineTo(x - w, t + s * 0.46); c.closePath(); c.fill();
  }
  c.fillRect(x - s * 0.07, y + s * 0.44, s * 0.14, s * 0.2);
}
function flake(c, x, y, r) {
  c.lineWidth = r * 0.13; c.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    c.save(); c.translate(x, y); c.rotate((i * Math.PI) / 3);
    c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -r);
    c.moveTo(-r * 0.24, -r * 0.86); c.lineTo(0, -r * 0.6); c.lineTo(r * 0.24, -r * 0.86); c.stroke(); c.restore();
  }
}
function hollyLeaf(c, x, y, r, a) {
  c.save(); c.translate(x, y); c.rotate(a); c.beginPath(); c.moveTo(0, 0);
  const pts = 4;
  for (let i = 1; i <= pts; i++) c.quadraticCurveTo(r * ((i - 0.5) / pts), -r * 0.12, r * (i / pts), i === pts ? 0 : -r * 0.34);
  for (let i = pts - 1; i >= 0; i--) c.quadraticCurveTo(r * ((i + 0.5) / pts), r * 0.12, r * (i / pts), i === 0 ? 0 : r * 0.34);
  c.fill(); c.restore();
}
function hibiscus(c, x, y, r, ink, paper) {
  // Five broad overlapping petals, ruffled at the rim, and the long stamen that makes it a hibiscus
  for (let i = 0; i < 5; i++) {
    c.save(); c.translate(x, y); c.rotate((i * Math.PI * 2) / 5 + 0.3);
    c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(-r * 0.3, -r * 0.2, -r * 0.62, -r * 0.62, -r * 0.42, -r * 0.88);
    c.quadraticCurveTo(-r * 0.3, -r * 1.02, -r * 0.16, -r * 0.94); c.quadraticCurveTo(0, -r * 1.08, r * 0.16, -r * 0.94); c.quadraticCurveTo(r * 0.32, -r * 1.0, r * 0.42, -r * 0.84); c.bezierCurveTo(r * 0.5, -r * 0.6, r * 0.24, -r * 0.2, 0, 0);
    c.fillStyle = ink; c.fill(); c.strokeStyle = paper; c.lineWidth = r * 0.07; c.lineJoin = 'round'; c.stroke();
    c.lineWidth = r * 0.035; c.lineCap = 'round'; [-0.2, 0, 0.2].forEach((a) => { c.beginPath(); c.moveTo(a * r * 0.4, -r * 0.3); c.lineTo(a * r * 1.1, -r * 0.7); c.stroke(); }); c.restore();
  }
  const tip = [x + r * 0.86, y - r * 0.72], path = () => { c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + r * 0.5, y - r * 0.16, ...tip); c.stroke(); };
  c.lineCap = 'round'; c.strokeStyle = paper; c.lineWidth = r * 0.24; path(); c.strokeStyle = ink; c.lineWidth = r * 0.09; path(); c.fillStyle = ink;
  for (const [a, b] of [[0, 0], [0.13, 0.05], [-0.05, -0.13], [-0.16, 0.02], [0.03, 0.16]]) { c.beginPath(); c.arc(tip[0] + a * r, tip[1] + b * r, r * 0.075, 0, 7); c.fill(); }
}

/** Repeats a motif on every edge so the tile has no seam. */
function wrap(fn, x, y, r) {
  for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) if (x + dx > -r && x + dx < S + r && y + dy > -r && y + dy < S + r) fn(x + dx, y + dy);
}

export function drawPattern(c, d) {
  const { pattern, paper, ink } = d;
  c.fillStyle = paper; c.fillRect(0, 0, S, S);
  c.fillStyle = ink; c.strokeStyle = ink;
  switch (pattern) {
    case 'stripe': for (let i = 0; i < 4; i++) c.fillRect(i * 64 + 8, 0, 22, S); break;
    case 'candy':
      c.save(); c.translate(S / 2, S / 2);
      for (let i = -8; i < 9; i++) {
        c.beginPath(); const x = i * 64; c.moveTo(x - 128, -128); c.lineTo(x - 100, -128); c.lineTo(x + 156, 128); c.lineTo(x + 128, 128); c.closePath(); c.fill();
        c.beginPath(); c.moveTo(x - 86, -128); c.lineTo(x - 80, -128); c.lineTo(x + 176, 128); c.lineTo(x + 170, 128); c.closePath(); c.fill();
      }
      c.restore(); break;
    case 'dots': for (const [x, y] of [[32, 32], [96, 96], [160, 32], [224, 96], [32, 160], [96, 224], [160, 160], [224, 224]]) { c.beginPath(); c.arc(x, y, 13, 0, 7); c.fill(); } break;
    case 'check':
      c.globalAlpha = 0.45; for (let i = 0; i < 2; i++) { c.fillRect(i * 128, 0, 64, S); c.fillRect(0, i * 128, S, 64); }
      c.globalAlpha = 0.9; for (let i = 0; i < 2; i++) { c.fillRect(i * 128 + 94, 0, 4, S); c.fillRect(0, i * 128 + 94, S, 4); }
      c.globalAlpha = 1; break;
    case 'stars': [[52, 56, 32], [180, 40, 16], [128, 150, 20], [214, 176, 32], [44, 206, 15]].forEach(([x, y, r], i) => wrap((a, b) => star(c, a, b, r, 5, 0.42, -1.57 + i * 0.4), x, y, r)); break;
    case 'trees': [[64, 60, 58], [192, 188, 58], [192, 56, 34], [64, 194, 34]].forEach(([x, y, s]) => fir(c, x, y, s)); break;
    case 'snow': [[62, 62, 42], [190, 188, 42], [190, 58, 22], [62, 192, 22]].forEach(([x, y, r]) => wrap((a, b) => flake(c, a, b, r), x, y, r)); break;
    case 'holly':
      [[70, 74, 0.2], [198, 200, 2.0], [200, 66, 3.6], [66, 204, 5.1]].forEach(([x, y, a]) => {
        c.fillStyle = ink; hollyLeaf(c, x, y, 52, a); hollyLeaf(c, x, y, 52, a + 2.2);
        for (let i = 0; i < 3; i++) { c.beginPath(); c.arc(x + Math.cos(a + 4 + i * 0.9) * 12, y + Math.sin(a + 4 + i * 0.9) * 12, 8, 0, 7); c.fill(); }
      }); break;
    case 'hibiscus': [[70, 76, 54], [198, 204, 54], [196, 74, 25], [66, 204, 25]].forEach(([x, y, r]) => wrap((a, b) => hibiscus(c, a, b, r, ink, paper), x, y, r * 1.3)); break;
  }
  if (d.finish === 'kraft') {
    // Recycled-paper fibres
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 260; i++) {
      c.strokeStyle = rnd() > 0.5 ? 'rgba(60,34,10,.16)' : 'rgba(255,240,210,.16)'; c.lineWidth = 1;
      const x = rnd() * S, y = rnd() * S, a = rnd() * 7; c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * 9, y + Math.sin(a) * 9); c.stroke();
    }
  }
}

export function patternCanvas(d, size = S) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const c = cv.getContext('2d'); c.scale(size / S, size / S); drawPattern(c, d); return cv;
}

const cache = new Map();
/** Paper material: pattern outside, plain off-white inside, like a real sheet. */
export function paperMaterial(d) {
  const key = [d.pattern, d.paper, d.ink, d.finish].join();
  if (cache.has(key)) return cache.get(key);
  const t = new THREE.CanvasTexture(patternCanvas(d));
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const look = { matte: [0.78, 0, 0.5], satin: [0.44, 0.05, 0.6], foil: [0.24, 0.72, 1.5], kraft: [0.95, 0, 0.3] }[d.finish] || [0.78, 0, 0.5];
  const m = new THREE.MeshStandardMaterial({ map: t, roughness: look[0], metalness: look[1], envMapIntensity: look[2], side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader
      .replace('#include <map_fragment>', '#include <map_fragment>\n if(!gl_FrontFacing) diffuseColor.rgb = vec3(.86,.82,.74);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n if(!gl_FrontFacing) metalnessFactor = 0.;');
  };
  m.userData.shared = true;
  cache.set(key, m);
  return m;
}
