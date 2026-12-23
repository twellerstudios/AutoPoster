import * as THREE from 'three';
import { bowGeometry, starGeo, disposeTree } from './gift.js';

const { PI, sin, cos, sqrt } = Math;
const seeded = (s) => () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
export const HEIGHT = 5.7;
const FOOT = 0.75;
const reach = (y) => 2.12 * ((HEIGHT - y) / (HEIGHT - FOOT)) ** 0.88;

const LOOK = {
  evergreen: { deep: '#0d2b1c', tip: '#3f7d4b', core: '#0a2014', balls: ['#b8242e', '#e2b95e', '#f3e7cf', '#8c1620'] },
  frosted: { deep: '#2a5446', tip: '#e8f2ee', core: '#4c7567', balls: ['#b8242e', '#e9eef0', '#d9b25a', '#9fb9c4'] },
  blush: { deep: '#a4606a', tip: '#f3c5c4', core: '#b0717a', balls: ['#f7efdc', '#e2b95e', '#b8445a', '#ffffff'] },
  midnight: { deep: '#0a1626', tip: '#2e4a63', core: '#070f1a', balls: ['#e2b95e', '#cfd8df', '#4f6fa3', '#f3e7cf'] },
};
const BULBS = { warm: ['#ffca7a'], colour: ['#ff5a4d', '#ffc04a', '#58d08a', '#5aa9ff', '#ff86c8'], ice: ['#d8ecff'] };

/** One bough: a stem with needles, dark near the trunk and light at the tips. */
function bough(look) {
  const pos = [], nor = [], col = [], r = seeded(11), a = new THREE.Color(look.deep), b = new THREE.Color(look.tip), c = new THREE.Color();
  const N = 30, at = (t) => [t, -0.2 * t * t + 0.05 * t];
  for (let i = 0; i < N; i++) for (const side of [-1, 1, 0]) {
    const t = 0.1 + 0.9 * (i / (N - 1)) + (r() - 0.5) * 0.02, [x, y] = at(t), l = (0.24 - 0.13 * t) * (0.8 + r() * 0.4), w = 0.019;
    const dx = l * 0.75, dz = side * l * 0.85, dy = side ? 0.02 + (r() - 0.5) * 0.06 : l * 0.62;
    pos.push(x - w, y, 0, x + w, y, 0, x + dx, y + dy, dz);
    const n = new THREE.Vector3(0.25, 0.9, side * 0.4).normalize(); for (let q = 0; q < 3; q++) nor.push(n.x, n.y, n.z);
    c.copy(a).lerp(b, t * t * 0.45); col.push(c.r, c.g, c.b, c.r, c.g, c.b); c.copy(a).lerp(b, 0.25 + 0.75 * t); col.push(c.r, c.g, c.b);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); return g;
}

let glow;
export function glowTexture() {
  if (glow) return glow; const cv = document.createElement('canvas'); cv.width = cv.height = 64; const c = cv.getContext('2d'), g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.18, 'rgba(255,255,255,.55)'); g.addColorStop(0.5, 'rgba(255,255,255,.12)'); g.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  glow = new THREE.CanvasTexture(cv); return glow;
}

export class Tree extends THREE.Group {
  constructor(style) { super(); this.time = { value: 0 }; this.pixel = { value: 1 }; this.set(style); }
  set(style) {
    const key = JSON.stringify([style.tree, style.lights, style.top]); if (key === this.key) return; this.key = key;
    [...this.children].forEach((c) => { this.remove(c); disposeTree(c); });
    const look = LOOK[style.tree], rnd = seeded(42), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(0, 0, 0, 'YXZ'), P = new THREE.Vector3(), S = new THREE.Vector3(), C = new THREE.Color();
    const std = (color, r = 0.6, m = 0, x = {}) => new THREE.MeshStandardMaterial({ color, roughness: r, metalness: m, ...x });
    const add = (g, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = true; this.add(o); return o; };
    add(new THREE.CylinderGeometry(0.17, 0.22, 1.2, 14), std('#4a2d1a', 1), 0, 0.6, 0);
    const pot = add(new THREE.CylinderGeometry(0.5, 0.4, 0.42, 28), std('#c29a55', 0.32, 0.75), 0, 0.21, 0); pot.receiveShadow = true;
    // Dark heart, so no light leaks through the needles
    const coneMat = std(look.core, 1); for (let i = 0; i < 5; i++) { const y = FOOT + 0.05 + i * 0.95, r = reach(y) * 0.72; add(new THREE.ConeGeometry(r, 1.55 - i * 0.08, 22), coneMat, 0, y + 0.72, 0); }

    const items = []; for (let y = FOOT, row = 0; y < HEIGHT - 0.12; row++) { const R = reach(y), n = Math.max(5, Math.round(R * 14 + 3)); for (let i = 0; i < n; i++) items.push([y + (rnd() - 0.5) * 0.1, (i / n) * PI * 2 + row * 0.7 + rnd() * 0.22, R * (0.88 + rnd() * 0.22)]); y += 0.12 + R * 0.062; }
    const inst = new THREE.InstancedMesh(bough(look), std('#ffffff', 0.85, 0, { vertexColors: true, side: THREE.DoubleSide, envMapIntensity: 0.55 }), items.length);
    items.forEach(([y, a, R], i) => { const up = 0.12 + 0.5 * (y / HEIGHT) ** 2; E.set((rnd() - 0.5) * 0.3, -a, up - 0.1); Q.setFromEuler(E); P.set(0, y + 0.08, 0); const L = R * 1.02; S.set(L, 0.75 + L * 0.4, 0.75 + L * 0.42); M.compose(P, Q, S); inst.setMatrixAt(i, M); C.setScalar(0.78 + rnd() * 0.42); inst.setColorAt(i, C); });
    inst.receiveShadow = false; this.add(inst);

    // Baubles at the tips
    const spots = []; for (let i = 0; i < 46; i++) { const f = (i + 0.5) / 46, y = FOOT + 0.12 + (1 - sqrt(1 - f * 0.97)) * (HEIGHT - FOOT - 0.5), a = i * 2.39996; spots.push([y, a, reach(y) * 0.95, 0.085 + rnd() * 0.055]); }
    const balls = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 18, 12), std('#fff', 0.16, 0.55, { envMapIntensity: 1.5 }), spots.length), caps = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.28, 0.3, 0.3, 8), std('#d9ab4c', 0.3, 0.9), spots.length);
    spots.forEach(([y, a, R, r], i) => { const Y = y - 0.12 - r * 0.6; Q.identity(); P.set(cos(a) * R, Y, sin(a) * R); S.setScalar(r); M.compose(P, Q, S); balls.setMatrixAt(i, M); balls.setColorAt(i, C.set(look.balls[i % look.balls.length])); P.y += r * 1.08; M.compose(P, Q, S); caps.setMatrixAt(i, M); }); this.add(balls, caps);

    // Lights wound up the tree
    const n = 170, bp = [], bc = [], ph = [], pal = BULBS[style.lights], bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.026, 8, 6), new THREE.MeshBasicMaterial({ toneMapped: false }), n);
    for (let i = 0; i < n; i++) { const f = i / n, y = FOOT + 0.08 + (1 - sqrt(1 - f)) * (HEIGHT - FOOT - 0.35), a = f * PI * 2 * 11 * (1 - f * 0.25), R = reach(y) * (0.97 + (rnd() - 0.5) * 0.1); P.set(cos(a) * R, y - 0.02 + sin(a * 3) * 0.05, sin(a) * R); bp.push(P.x, P.y, P.z); C.set(pal[i % pal.length]); bc.push(C.r, C.g, C.b); ph.push(rnd() * 6.28); M.makeTranslation(P.x, P.y, P.z); bulbs.setMatrixAt(i, M); bulbs.setColorAt(i, C.clone().lerp(new THREE.Color('#fff'), 0.45)); }
    this.add(bulbs);
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3)); pg.setAttribute('color', new THREE.Float32BufferAttribute(bc, 3)); pg.setAttribute('ph', new THREE.Float32BufferAttribute(ph, 1));
    const pts = new THREE.Points(pg, new THREE.ShaderMaterial({
      uniforms: { t: this.time, px: this.pixel, map: { value: glowTexture() } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'attribute vec3 color;attribute float ph;varying vec3 c;varying float k;uniform float t,px;void main(){k=.62+.38*sin(t*1.7+ph);c=color;vec4 m=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*m;gl_Position.z-=.0012*gl_Position.w;gl_PointSize=px*(.42+.14*k)/-m.z;}',
      fragmentShader: 'uniform sampler2D map;varying vec3 c;varying float k;void main(){gl_FragColor=vec4(c*(.55+.6*k),1.)*texture2D(map,gl_PointCoord).a*.75;}' })); pts.frustumCulled = false; pts.userData.glow = true; this.add(pts);

    const g = new THREE.Group(); g.position.y = HEIGHT - 0.05; const gold = std('#efc25a', 0.22, 0.8, { emissive: '#c07a16', emissiveIntensity: 0.55 });
    if (style.top === 'star') { const s = new THREE.Mesh(starGeo(0.36, 0.08), gold); s.position.y = 0.3; g.add(s); }
    else if (style.top === 'bow') { const s = new THREE.Mesh(bowGeometry('classic', 1.05, 0.2), std('#b8242e', 0.4, 0, { side: THREE.DoubleSide })); s.rotation.x = PI / 2.4; s.position.set(0, 0.06, 0.12); g.add(s); [-1, 1].forEach((k) => { const t = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 1.0, 1, 8), s.material); t.position.set(k * 0.17, -0.42, 0.46); t.rotation.set(-0.36, 0, k * 0.24); g.add(t); }); }
    else {
      const w = std('#f7efdc', 0.7, 0, { side: THREE.DoubleSide }), b = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); g.add(o); return o; };
      b(new THREE.ConeGeometry(0.22, 0.56, 24, 1, true), w, 0, 0.26, 0); b(new THREE.SphereGeometry(0.1, 18, 14), std('#8d5a38', 0.7), 0, 0.6, 0); b(new THREE.SphereGeometry(0.106, 18, 10, 0, PI * 2, 0, 1.5), std('#23150d', 0.9), 0, 0.615, -0.014); const h = b(new THREE.TorusGeometry(0.11, 0.013, 8, 26), gold, 0, 0.77, 0); h.rotation.x = PI / 2.3;
      const sh = new THREE.Shape(); sh.moveTo(0, 0); sh.bezierCurveTo(0.12, 0.3, 0.42, 0.36, 0.44, 0.22); sh.bezierCurveTo(0.44, 0.05, 0.24, -0.16, 0, -0.08); [-1, 1].forEach((s) => { const q = b(new THREE.ShapeGeometry(sh, 14), std('#f0d28c', 0.4, 0.35, { side: THREE.DoubleSide }), s * 0.04, 0.42, -0.08); q.scale.x = s; q.rotation.y = s * 0.3; });
    }
    g.traverse((o) => { o.castShadow = true; }); this.add(g); this.top = g;
  }
}
