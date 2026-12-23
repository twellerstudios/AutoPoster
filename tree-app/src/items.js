import * as THREE from 'three';

// What goes in the box. Each is built from simple solids, about one unit tall, centred on y = 0.
const { PI, sin, cos } = Math;
const mat = (color, roughness = 0.6, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
const ball = (r, s = 18) => new THREE.SphereGeometry(r, s, Math.round(s * 0.7));
const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
const cyl = (a, b, h, s = 24) => new THREE.CylinderGeometry(a, b, h, s);
const lathe = (pts, s = 28) => new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(...p)), s);
const puff = (shape, depth, bevel = 0.05) => { const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4, curveSegments: 20 }); g.translate(0, 0, -depth / 2); return g; };

const BUILD = {
  teddy(a) {
    const f = mat('#a9713f', 1), l = mat('#e2bd8d', 1), k = mat('#23150d', 0.3), r = mat('#b8242e', 0.5);
    a(ball(0.27), f, 0, -0.16, 0).scale.set(1, 1.05, 0.9); a(ball(0.17), l, 0, -0.17, 0.13).scale.z = 0.7; a(ball(0.22), f, 0, 0.23, 0.02);
    [-1, 1].forEach((s) => { a(ball(0.085), f, s * 0.17, 0.4, 0); a(ball(0.05), l, s * 0.17, 0.4, 0.05); a(ball(0.1), f, s * 0.26, -0.06, 0.1).scale.set(0.85, 1.5, 0.9); a(ball(0.12), f, s * 0.18, -0.36, 0.17); a(ball(0.07), l, s * 0.18, -0.36, 0.26).scale.z = 0.5; a(ball(0.024, 10), k, s * 0.08, 0.28, 0.215); });
    a(ball(0.1), l, 0, 0.17, 0.18); a(ball(0.034, 10), k, 0, 0.205, 0.275);
    [-1, 1].forEach((s) => { const w = a(cyl(0.01, 0.075, 0.16, 4), r, s * 0.09, 0.03, 0.22); w.rotation.z = s * PI / 2; w.scale.z = 0.5; }); a(ball(0.034), r, 0, 0.03, 0.24);
  },
  scarf(a) {
    const r = mat('#b8242e', 1), c = mat('#f3e7cf', 1);
    [0, 1, 2].forEach((i) => { const t = a(new THREE.TorusGeometry(0.27 - i * 0.015, 0.105, 12, 30), i === 1 ? c : r, 0, -0.14 + i * 0.15, 0); t.rotation.x = PI / 2 + (i - 1) * 0.08; });
    [0, 1, 2, 3].forEach((i) => a(box(0.2, 0.1, 0.06), i % 2 ? c : r, 0.12, 0.02 - i * 0.1, 0.35)); for (let i = 0; i < 5; i++) a(cyl(0.012, 0.012, 0.1, 6), c, 0.04 + i * 0.04, -0.37, 0.35);
  },
  blackcake(a) {
    const k = mat('#2b130c', 0.75), w = mat('#fbf6ec', 0.5), g = mat('#2c6a45', 0.4), r = mat('#c0222c', 0.2);
    a(cyl(0.47, 0.5, 0.05, 40), mat('#e6c884', 0.25, 0.8), 0, -0.3, 0); a(cyl(0.38, 0.38, 0.32, 40), k, 0, -0.12, 0); a(cyl(0.395, 0.39, 0.1, 40), w, 0, 0.07, 0);
    for (let i = 0; i < 12; i++) { const q = (i / 12) * PI * 2, h = 0.07 + 0.06 * ((i * 7) % 4) / 3; a(new THREE.CapsuleGeometry(0.045, h, 4, 8), w, cos(q) * 0.36, 0.01 - h / 2, sin(q) * 0.36); }
    [0.4, 2.5, 4.4].forEach((q) => { const l = a(ball(0.11), g, cos(q) * 0.11, 0.135, sin(q) * 0.11); l.scale.set(1, 0.16, 0.5); l.rotation.y = -q; });
    [0, 2, 4].forEach((q) => a(ball(0.045), r, cos(q) * 0.045, 0.165, sin(q) * 0.045));
  },
  sorrel(a) {
    a(lathe([[0, -0.44], [0.19, -0.44], [0.21, -0.4], [0.21, 0.02], [0.17, 0.13], [0.075, 0.23], [0.07, 0.36], [0.085, 0.37], [0.085, 0.41], [0, 0.41]]), mat('#7d0f22', 0.08, 0.05, { envMapIntensity: 1.6 }));
    a(cyl(0.065, 0.06, 0.12, 14), mat('#c49a62', 1), 0, 0.45, 0); a(cyl(0.214, 0.214, 0.24, 28, 1, true), mat('#f7efdc', 0.85), 0, -0.17, 0);
    for (let i = 0; i < 5; i++) { const q = (i / 5) * PI * 2 + 0.3, p = a(ball(0.055), mat('#b8242e', 0.5), sin(q) * 0.055, -0.17 + cos(q) * 0.055, 0.21); p.scale.set(0.8, 0.8, 0.25); } a(ball(0.025), mat('#e2c27e', 0.4), 0, -0.17, 0.232);
    const t = a(new THREE.TorusGeometry(0.078, 0.014, 8, 20), mat('#e2c27e', 0.4, 0.5), 0, 0.23, 0); t.rotation.x = PI / 2;
  },
  pastelle(a) {
    const g = mat('#4c7a3a', 0.7), d = mat('#365c2b', 0.8), s = mat('#efe2c4', 1);
    [[0, -0.2, 0, 0.1], [0.05, 0.02, 0, -0.15]].forEach(([x, y, z, r], i) => { const p = a(new THREE.CapsuleGeometry(0.15, 0.52, 6, 16), i ? g : d, x, y, z); p.rotation.set(0, r, PI / 2); p.scale.z = 1.5; [-0.16, 0.16].forEach((q) => { const t = a(new THREE.TorusGeometry(0.155, 0.014, 6, 24), s, x + q, y, z - q * r); t.rotation.y = PI / 2 + r; t.scale.x = 1.5; }); });
    [-1, 1].forEach((k) => { const b = a(new THREE.TorusGeometry(0.06, 0.013, 6, 16), s, 0.05 + k * 0.06, 0.2, 0.02); b.scale.y = 0.6; b.rotation.z = k * 0.4; });
  },
  cuatro(a) {
    const w = mat('#c07a35', 0.35), t = mat('#e0a75b', 0.35), k = mat('#2b1a10', 0.5), s = new THREE.Shape();
    s.moveTo(0, -0.46); s.bezierCurveTo(0.36, -0.46, 0.33, -0.14, 0.17, -0.09); s.bezierCurveTo(0.14, -0.04, 0.27, 0.06, 0.15, 0.14); s.bezierCurveTo(0.1, 0.18, -0.1, 0.18, -0.15, 0.14); s.bezierCurveTo(-0.27, 0.06, -0.14, -0.04, -0.17, -0.09); s.bezierCurveTo(-0.33, -0.14, -0.36, -0.46, 0, -0.46);
    a(puff(s, 0.13, 0.015), w); const top = a(new THREE.ShapeGeometry(s, 20), t, 0, 0, 0.083); top.scale.set(0.96, 0.98, 1);
    a(cyl(0.07, 0.07, 0.01), k, 0, -0.08, 0.086).rotation.x = PI / 2; a(box(0.07, 0.46, 0.035), k, 0, 0.26, 0.08); a(box(0.1, 0.13, 0.035), w, 0, 0.52, 0.07); a(box(0.15, 0.022, 0.025), k, 0, -0.29, 0.095);
    [-0.021, -0.007, 0.007, 0.021].forEach((x) => a(box(0.004, 0.8, 0.004), mat('#fff6df', 0.3), x, 0.1, 0.108)); [-1, 1].forEach((q) => [0.49, 0.55].forEach((y) => a(ball(0.018, 8), mat('#f3e7cf', 0.3), q * 0.065, y, 0.07)));
  },
  maracas(a) {
    [[-1, '#c0222c'], [1, '#e2a62e']].forEach(([s, c]) => { const g = new THREE.Group(), add = (geo, m, y) => { const o = new THREE.Mesh(geo, m); o.position.y = y; g.add(o); return o; };
      add(ball(0.19), mat(c, 0.35), 0.2).scale.y = 1.2; add(cyl(0.028, 0.036, 0.5, 12), mat('#8a5a2c', 0.6), -0.22); add(ball(0.045), mat('#8a5a2c', 0.6), -0.47);
      [0.13, 0.27].forEach((y) => { const t = add(new THREE.TorusGeometry(0.183, 0.013, 6, 30), mat('#f7efdc', 0.6), y); t.rotation.x = PI / 2; }); g.rotation.z = -s * 0.42; g.position.x = s * 0.1; g.position.z = s * 0.09; a.group.add(g); });
  },
  camera(a) {
    const k = mat('#1d2321', 0.5), g = mat('#c9ccc8', 0.25, 0.85), b = mat('#7b4a2a', 0.85);
    a(box(0.86, 0.42, 0.24), b); a(box(0.87, 0.12, 0.25), g, 0, 0.2, 0); a(box(0.28, 0.13, 0.22), g, 0, 0.31, 0); a(cyl(0.2, 0.2, 0.14, 32), k, 0, -0.01, 0.18).rotation.x = PI / 2; a(cyl(0.17, 0.175, 0.12, 32), g, 0, -0.01, 0.28).rotation.x = PI / 2; a(cyl(0.135, 0.135, 0.125, 32), k, 0, -0.01, 0.285).rotation.x = PI / 2;
    const l = a(ball(0.13), mat('#20425e', 0.04, 0.3, { envMapIntensity: 2.4 }), 0, -0.01, 0.31); l.scale.z = 0.38; a(cyl(0.05, 0.05, 0.05), g, 0.3, 0.29, 0); a(cyl(0.06, 0.06, 0.05), k, -0.3, 0.28, 0); a(box(0.12, 0.07, 0.02), mat('#fff6df', 0.1), 0, 0.31, 0.115);
  },
  frame(a) {
    const g = mat('#d9ab4c', 0.28, 0.85); [[0, 0.38, 0.78, 0.09], [0, -0.38, 0.78, 0.09], [0.35, 0, 0.09, 0.8], [-0.35, 0, 0.09, 0.8]].forEach(([x, y, w, h]) => a(box(w, h, 0.09), g, x, y, 0)); a(box(0.64, 0.7, 0.03), mat('#f7efdc', 0.9), 0, 0, -0.01); a(box(0.48, 0.54, 0.02), mat('#8fb7b0', 0.7), 0, 0, 0.012);
    // A little family portrait
    [[-0.11, 0.15, '#7a4a2e', '#b8242e'], [0.1, 0.15, '#5b3420', '#17352a'], [0, 0.1, '#8d5a38', '#e2c27e']].forEach(([x, s, skin, c], i) => { const y = i === 2 ? -0.12 : 0; a(cyl(s * 0.45, s * 0.75, s * 1.6, 16), mat(c, 0.8), x, y - 0.14, 0.03).scale.z = 0.2; a(ball(s * 0.5), mat(skin, 0.7), x, y + 0.04, 0.03).scale.z = 0.3; });
  },
  star(a) { const s = new THREE.Shape(); for (let i = 0; i < 10; i++) { const q = PI / 2 + (i * PI) / 5, k = i % 2 ? 0.2 : 0.44; s[i ? 'lineTo' : 'moveTo'](cos(q) * k, sin(q) * k); } a(puff(s, 0.08, 0.05), mat('#efc25a', 0.2, 0.85, { emissive: '#7a4c08', emissiveIntensity: 0.5 })); a(new THREE.TorusGeometry(0.05, 0.012, 8, 18), mat('#c9a24a', 0.3, 0.9), 0, 0.54, 0); },
  ring(a) {
    const v = mat('#7d1522', 0.95), g = mat('#e8bf62', 0.15, 1); a(box(0.5, 0.2, 0.46), v, 0, -0.27, 0); const l = a(box(0.5, 0.14, 0.46), v, 0, 0.0, -0.27); l.rotation.x = -1.25; a(box(0.42, 0.03, 0.38), mat('#f7efdc', 0.9), 0, -0.165, 0);
    a(new THREE.TorusGeometry(0.16, 0.024, 12, 40), g, 0, -0.02, 0.02); const d = a(new THREE.OctahedronGeometry(0.085, 0), mat('#eaf6ff', 0.02, 0.1, { envMapIntensity: 3, flatShading: true }), 0, 0.2, 0.02); d.scale.y = 0.85;
  },
  book(a) { const c = mat('#17452f', 0.6), p = mat('#f3e7cf', 0.95), g = mat('#e2c27e', 0.3, 0.7); a(box(0.6, 0.8, 0.03), c, 0, 0, 0.1); a(box(0.6, 0.8, 0.03), c, 0, 0, -0.1); a(box(0.03, 0.8, 0.22), c, -0.3, 0, 0); a(box(0.56, 0.76, 0.17), p, 0, 0, 0); [0.3, -0.3].forEach((y) => a(box(0.44, 0.014, 0.008), g, 0.02, y, 0.118)); const s = a(new THREE.OctahedronGeometry(0.11), g, 0.02, 0, 0.118); s.scale.z = 0.1; a(box(0.04, 0.22, 0.01), mat('#b8242e', 0.5), 0.12, -0.46, 0); },
  car(a) { const r = mat('#c0222c', 0.22), k = mat('#1c1c1c', 0.8), g = mat('#dfe6e4', 0.2, 0.7), w = mat('#cfe4ea', 0.08, 0.2); a(new THREE.CapsuleGeometry(0.16, 0.62, 6, 18), r, 0, -0.1, 0).rotation.z = PI / 2; a(box(0.84, 0.16, 0.36), r, 0, -0.15, 0); a(new THREE.CapsuleGeometry(0.15, 0.2, 6, 16), w, -0.04, 0.09, 0).rotation.z = PI / 2; a(new THREE.CapsuleGeometry(0.12, 0.2, 4, 16), r, -0.04, 0.165, 0).rotation.z = PI / 2; [[-0.27, 1], [0.27, 1], [-0.27, -1], [0.27, -1]].forEach(([x, s]) => { a(cyl(0.12, 0.12, 0.08, 22), k, x, -0.23, s * 0.19).rotation.x = PI / 2; a(cyl(0.06, 0.06, 0.085, 16), g, x, -0.23, s * 0.19).rotation.x = PI / 2; }); [-1, 1].forEach((s) => a(ball(0.04, 10), mat('#ffe9a8', 0.2, 0, { emissive: '#ffcf60', emissiveIntensity: 0.7 }), 0.47, -0.08, s * 0.11)); },
  mug(a) { const m = mat('#17452f', 0.3), c = mat('#f7efdc', 0.4); a(lathe([[0, -0.36], [0.25, -0.36], [0.28, -0.32], [0.28, 0.24], [0.25, 0.25], [0.25, 0.1], [0, 0.1]]), m, -0.05, 0, 0); a(cyl(0.283, 0.283, 0.1, 30, 1, true), c, -0.05, -0.05, 0); const h = a(new THREE.TorusGeometry(0.15, 0.036, 10, 22), m, 0.26, -0.05, 0); h.scale.y = 1.15; a(cyl(0.25, 0.25, 0.02, 28), mat('#3c1d10', 0.4), -0.05, 0.16, 0); [[-0.13, 0.05], [0.03, -0.07], [0.0, 0.1], [-0.12, -0.1]].forEach(([x, z], i) => { a(box(0.11, 0.1, 0.11), mat('#fffaf0', 0.95), x, 0.21, z).rotation.y = i; }); },
  plane(a) { const w = mat('#f7efdc', 0.35), r = mat('#b8242e', 0.35), k = mat('#20303a', 0.15); const b = a(new THREE.CapsuleGeometry(0.11, 0.66, 8, 20), w); b.rotation.z = PI / 2; const W = a(box(0.2, 0.025, 1.05), r, 0.02, -0.02, 0); W.rotation.y = 0; a(box(0.12, 0.02, 0.38), r, -0.38, 0.03, 0); a(box(0.14, 0.2, 0.02), r, -0.39, 0.14, 0).rotation.z = 0.25; for (let i = 0; i < 6; i++) [-1, 1].forEach((s) => a(ball(0.018, 8), k, 0.22 - i * 0.09, 0.04, s * 0.102)); [-0.28, 0.28].forEach((z) => a(new THREE.CapsuleGeometry(0.04, 0.1, 4, 10), w, 0.08, -0.07, z).rotation.z = PI / 2); a.group.rotation.set(0.25, 0, 0.18); },
  heart(a) { const s = new THREE.Shape(); s.moveTo(0, -0.36); s.bezierCurveTo(-0.5, -0.02, -0.42, 0.38, -0.17, 0.36); s.bezierCurveTo(-0.06, 0.35, 0, 0.27, 0, 0.2); s.bezierCurveTo(0, 0.27, 0.06, 0.35, 0.17, 0.36); s.bezierCurveTo(0.42, 0.38, 0.5, -0.02, 0, -0.36); a(puff(s, 0.12, 0.09), mat('#c0222c', 0.95)); for (let i = 0; i < 7; i++) a(box(0.03, 0.007, 0.007), mat('#f7efdc', 1), -0.12 + i * 0.04, 0.03, 0.155); },
};

/** Their own idea: a print with their picture, or a card with their words. */
function customItem(a, { title = '', img = null }) {
  const W = 560, pad = 34, ratio = img ? Math.max(0.72, Math.min(1.4, img.height / img.width)) : 0, ph = Math.round((W - pad * 2) * ratio), H = img ? ph + pad * 2 + (title ? 104 : 0) : 400;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d'); c.fillStyle = '#fbf5e6'; c.fillRect(0, 0, W, H);
  if (img) { const w = W - pad * 2, k = Math.max(w / img.width, ph / img.height), sw = w / k, sh = ph / k; c.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, pad, pad, w, ph); }
  else { c.strokeStyle = '#a01d26'; c.lineWidth = 8; c.strokeRect(26, 26, W - 52, H - 52); c.lineWidth = 2; c.strokeRect(40, 40, W - 80, H - 80); }
  c.fillStyle = '#17352a'; c.textAlign = 'center'; c.textBaseline = 'middle'; const font = (px) => { c.font = `italic 500 ${px}px "TreeItalic", Georgia, serif`; };
  const words = title.split(' '), max = W - (img ? 70 : 130), maxLines = img ? 2 : 4; let px = img ? 58 : 88, lines;
  for (; px > 20; px -= 3) { font(px); lines = []; let l = ''; words.forEach((w) => { const t = l ? l + ' ' + w : w; if (c.measureText(t).width > max && l) { lines.push(l); l = w; } else l = t; }); lines.push(l); if (lines.length <= maxLines && lines.length * px <= (img ? 96 : 280) && lines.every((q) => c.measureText(q).width <= max)) break; }
  const mid = img ? H - 34 - 52 : H / 2; lines.forEach((l, i) => c.fillText(l, W / 2, mid + (i - (lines.length - 1) / 2) * px));
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const h = Math.min(1, 0.86 * (H / W)), w = h * (W / H), face = new THREE.MeshStandardMaterial({ map: t, roughness: 0.55 }), edge = mat('#efe5cf', 0.9);
  const o = a(box(w, h, 0.03), [edge, edge, edge, edge, face, face], 0, 0.02, 0); o.rotation.x = -0.06;
}

/** The outer group is for placing; the inner one keeps the model's own tilt. */
export function makeItem(key) {
  const outer = new THREE.Group(), group = new THREE.Group();
  const a = (geo, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); group.add(o); return o; };
  a.group = group; if (key && typeof key === 'object') customItem(a, key); else (BUILD[key] || BUILD.star)(a);
  group.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  group.position.y = 0.45; const spin = new THREE.Group(); spin.add(group); outer.add(spin); outer.userData.spin = spin;
  return outer;
}
export const ITEM_KEYS = Object.keys(BUILD);
