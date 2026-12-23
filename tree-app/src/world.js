import * as THREE from 'three';
import { Gift, disposeTree } from './gift.js';
import { Tree, glowTexture, HEIGHT } from './tree.js';
import { makeItem } from './items.js';
import { play } from './sound.js';

const { PI, sin, cos, tan, min, max, abs, exp } = Math;
export const PILE = 20;
const STAGE = new THREE.Vector3(0, 0.022, 5.6);
const SMALL = 0.56;
const FOV = 32;

export const ROOMS = {
  dusk: { sky: ['#2b5a49', '#12281f', '#0b1a14'], floor: '#24463a', rug: ['#7e1822', '#e6d2a6'], hemi: ['#dfe9e0', '#4a4a3e', 1.15], key: ['#fff0d9', 2.1], env: 0.75, light: false },
  ember: { sky: ['#6b3322', '#2c1310', '#190a09'], floor: '#59301f', rug: ['#e9dcc0', '#a01d26'], hemi: ['#f6dcc4', '#5a382a', 1.1], key: ['#ffe6c4', 2.1], env: 0.75, light: false },
  snowday: { sky: ['#fbfaf5', '#dfe6e3', '#c3cfce'], floor: '#eef1ec', rug: ['#a01d26', '#f7efdc'], hemi: ['#ffffff', '#c9d3cd', 1.5], key: ['#fff3df', 2.3], env: 0.8, light: true },
};

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const hash = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return ((h >>> 0) % 10000) / 10000; };

/** Where gifts stand: two rings, filled from the side facing you. */
const SLOTS = [[1.62, 8, 0.2], [2.62, 13, 0]].flatMap(([r, n, off], ring) => Array.from({ length: n }, (_, i) => { const a = off + (i / n) * PI * 2; const f = abs(((a + PI) % (PI * 2)) - PI); return { x: sin(a) * r, z: cos(a) * r, a, score: f + (ring ? 0 : 0.42) }; })).sort((p, q) => p.score - q.score).slice(0, PILE);

export class World {
  constructor(canvas) {
    this.canvas = canvas; this.on = {}; this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' }));
    r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 1.05; r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.shadowMap.autoUpdate = false;
    this.dpr = min(2, window.devicePixelRatio || 1);
    this.scene = new THREE.Scene(); this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 90);
    this.hemi = new THREE.HemisphereLight(); this.key = new THREE.DirectionalLight(); this.key.position.set(-5.5, 9.5, 9); this.key.target.position.set(0, 1, 2.2); this.key.castShadow = true;
    Object.assign(this.key.shadow.camera, { left: -5.4, right: 5.4, top: 6.2, bottom: -5.2, near: 1, far: 26 }); this.key.shadow.mapSize.set(1536, 1536); this.key.shadow.bias = -0.0006; this.key.shadow.normalBias = 0.06; this.key.shadow.radius = 5;
    this.inner = new THREE.PointLight('#ffb765', 7, 9, 1.8); this.inner.position.set(0, 1.5, 2.3);
    this.fill = new THREE.DirectionalLight('#fff4e4', 0.95); this.fill.position.set(3, 3.2, 12); this.scene.add(this.fill, this.hemi, this.key, this.key.target, this.inner); this.buildEnv(); this.buildFloor(); this.buildSnow();
    this.pile = new THREE.Group(); this.scene.add(this.pile);
    this.az = 0; this.vaz = 0; this.inset = { top: 70, bottom: 200, right: 0 }; this.insetNow = { ...this.inset };
    this.want = { t: new THREE.Vector3(0, 2.8, 0), w: 3.1, h: 3.35, el: 0.15 }; this.now = null;
    this.tweens = new Set(); this.scraps = []; this.mode = 'tree'; this.busy = performance.now(); this.clock = performance.now(); this.slow = 0;
    this.bind(); this.resize(); addEventListener('resize', () => this.resize());
    document.addEventListener('visibilitychange', () => { this.clock = performance.now(); });
    r.setAnimationLoop(() => this.frame());
  }

  // ── Set dressing ──
  buildEnv() {
    const s = new THREE.Scene(), g = new THREE.SphereGeometry(10, 16, 12), add = (c, k, x, y, z, w, h) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); s.add(m); };
    s.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: '#5d6a60', side: THREE.BackSide })));
    add('#fff2d8', 9, -5, 6, 4, 5, 3); add('#dfeeff', 3.5, 7, 2, 2, 2, 7); add('#ffc98a', 5, 0, 1, -8, 8, 2); add('#ffffff', 5, 3, 7, 5, 2, 2); add('#2a2018', 1, 0, -6, 0, 14, 14);
    const p = new THREE.PMREMGenerator(this.renderer); this.scene.environment = p.fromScene(s, 0.03).texture; p.dispose();
  }
  buildFloor() {
    const cv = document.createElement('canvas'); cv.width = cv.height = 256; const c = cv.getContext('2d'), g = c.createRadialGradient(128, 128, 30, 128, 128, 128); g.addColorStop(0, '#fff'); g.addColorStop(0.55, '#999'); g.addColorStop(1, '#000'); c.fillStyle = g; c.fillRect(0, 0, 256, 256);
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(15, 64), new THREE.MeshStandardMaterial({ roughness: 0.92, transparent: true, alphaMap: new THREE.CanvasTexture(cv), envMapIntensity: 0.4, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 })); this.floor.rotation.x = -PI / 2; this.floor.position.z = 2; this.floor.receiveShadow = true; this.scene.add(this.floor);
  }
  buildRug([a, b]) {
    if (this.rug) { this.scene.remove(this.rug); disposeTree(this.rug); }
    const S = 1024, cv = document.createElement('canvas'); cv.width = cv.height = S; const c = cv.getContext('2d'), h = S / 2; c.fillStyle = a; c.fillRect(0, 0, S, S); c.translate(h, h); c.strokeStyle = b; c.fillStyle = b;
    [[0.93, 10], [0.9, 3], [0.62, 3]].forEach(([r, w]) => { c.lineWidth = w; c.beginPath(); c.arc(0, 0, h * r, 0, 7); c.stroke(); });
    for (let i = 0; i < 24; i++) { c.save(); c.rotate((i / 24) * PI * 2); c.translate(0, -h * 0.76); if (i % 2) { c.beginPath(); for (let k = 0; k < 10; k++) { const q = (k * PI) / 5, r = k % 2 ? 12 : 28; c.lineTo(sin(q) * r, -cos(q) * r); } c.fill(); } else for (let k = 0; k < 3; k++) { c.beginPath(); c.moveTo(0, -36 + k * 20); c.lineTo(12 + k * 7, -8 + k * 20); c.lineTo(-12 - k * 7, -8 + k * 20); c.fill(); } c.restore(); }
    c.globalAlpha = 0.07; for (let i = 0; i < 150; i++) { c.strokeStyle = i % 2 ? '#000' : '#fff'; c.lineWidth = 1.6; c.beginPath(); c.arc(0, 0, (h * i) / 150, 0, 7); c.stroke(); }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    this.rug = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 3.52, 0.035, 72), [new THREE.MeshStandardMaterial({ color: a, roughness: 1 }), new THREE.MeshStandardMaterial({ map: t, roughness: 1, envMapIntensity: 0.4 }), new THREE.MeshStandardMaterial({ color: a })]); this.rug.position.y = 0.017; this.rug.receiveShadow = true; this.scene.add(this.rug);
  }
  buildSnow() {
    const n = 130, p = new Float32Array(n * 3); this.fall = [];
    for (let i = 0; i < n; i++) { p[i * 3] = (Math.random() - 0.5) * 15; p[i * 3 + 1] = Math.random() * 11; p[i * 3 + 2] = -7 + Math.random() * 11; this.fall.push(0.18 + Math.random() * 0.3); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); this.snow = new THREE.Points(g, new THREE.PointsMaterial({ map: glowTexture(), size: 0.13, transparent: true, depthWrite: false, opacity: 0.6, color: '#fff' })); this.snow.frustumCulled = false; this.scene.add(this.snow);
  }
  setStyle(style) {
    const room = ROOMS[style.room]; if (this.room !== style.room) {
      this.room = style.room; this.hemi.color.set(room.hemi[0]); this.hemi.groundColor.set(room.hemi[1]); this.hemi.intensity = room.hemi[2]; this.key.color.set(room.key[0]); this.key.intensity = room.key[1]; this.scene.environmentIntensity = room.env; this.floor.material.color.set(room.floor); this.buildRug(room.rug);
      this.snow.material.opacity = room.light ? 0.95 : 0.5; this.inner.intensity = room.light ? 2.5 : 7;
    }
    if (this.tree) this.tree.set(style); else { this.tree = new Tree(style); this.scene.add(this.tree); }
    this.inner.color.set({ warm: '#ffcf96', colour: '#ffc4a0', ice: '#bfdcff' }[style.lights]);
    this.tree.traverse((o) => { if (o.userData.glow) o.visible = !room.light;   // halos only show in the dark
 }); this.touch();
  }

  // ── The pile ──
  slot(i) { return SLOTS[i % PILE]; }
  pose(o, i, id) { const s = this.slot(i), j = hash(id); o.position.set(s.x + (j - 0.5) * 0.16, 0.036, s.z + (hash(id + 'z') - 0.5) * 0.16); o.rotation.set(0, s.a + (j - 0.5) * 0.8, 0); o.scale.setScalar(SMALL); }
  addToPile(data, i, to) {
    const g = new Gift(data.design, { from: data.from, to }); if (data.opened) { Object.assign(g.v, { ribbon: 0, bow: 0, tag: 0 }); g.apply(); } const b = g.bake(); disposeUnbaked(g); this.pose(b, i, data.id); b.userData.id = data.id; b.userData.slot = i; b.userData.opened = data.opened;
    this.pile.add(b); this.touch(); return b;
  }
  setPile(list, to) {
    const key = JSON.stringify([list.map((g) => [g.id, g.design, g.opened]), to]); if (key === this.pileKey) return; this.pileKey = key;
    [...this.pile.children].forEach((c) => { this.pile.remove(c); disposeTree(c); }); list.slice(0, PILE).forEach((g, i) => this.addToPile(g, i, to));
  }
  find(id) { return this.pile.children.find((c) => c.userData.id === id); }
  hop(id) { const o = this.find(id); if (!o) return; const y = 0.036; this.tween(620, (t) => { o.position.y = y + abs(sin(t * PI * 2)) * 0.34 * (1 - t); o.rotation.z = sin(t * PI * 4) * 0.07 * (1 - t); }).then(() => { o.position.y = y; o.rotation.z = 0; play('thud'); }); }

  // ── Camera ──
  look(name) {
    const W = this.want; this.view = name;
    if (name === 'tree') { W.t.set(0, 2.82, 0); W.w = 3.12; W.h = 3.72; W.el = 0.17; return; }
    if (name === 'top') { W.t.set(0, 3.5, 0); W.w = 2.2; W.h = 2.8; W.el = 0.1; return; }
    const s = this.work ? this.work.size : new THREE.Vector3(1, 1, 1), sheet = name === 'sheet', open = name === 'open';
    const long = s.z * 2 + s.y * 2; this.az = 0; this.vaz = 0;
    W.t.set(0, sheet ? s.y * 0.34 : open ? s.y * 0.5 + 0.42 : s.y * 0.52 + 0.12, STAGE.z + (sheet ? 0.24 : 0)); W.w = max(0.95, s.x * (sheet ? 0.92 : open ? 1.0 : 0.72) + (sheet ? 0.2 : 0.18)); W.h = sheet ? max(1.5, long * 0.45) : open ? s.y * 0.5 + 0.98 : s.y * 0.62 + 0.55; W.el = sheet ? 0.62 : open ? 0.36 : 0.4;
  }
  setInset(top, bottom, right = 0) { this.inset = { top, bottom, right }; this.touch(); }
  resize() { const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight; if (w === this.w && h === this.h) return; this.w = w; this.h = h; this.renderer.setPixelRatio(this.dpr); this.renderer.setSize(w, h, false); this.touch(); }
  aim(dt) {
    const k = this.now ? 1 - exp(-dt * (this.calm ? 60 : 4.2)) : 1; if (!this.now) this.now = { ...this.want, t: this.want.t.clone(), az: this.az };
    const n = this.now, W = this.want; n.t.lerp(W.t, k); n.w += (W.w - n.w) * k; n.h += (W.h - n.h) * k; n.el += (W.el - n.el) * k; this.insetNow.right += (this.inset.right - this.insetNow.right) * k; this.insetNow.top += (this.inset.top - this.insetNow.top) * k; this.insetNow.bottom += (this.inset.bottom - this.insetNow.bottom) * k;
    if (!this.drag) { this.az += this.vaz * dt; this.vaz *= exp(-dt * 2.4); } n.az += (this.az - n.az) * (1 - exp(-dt * 12));
    this.placeCamera(this.camera, this.w, this.h, this.insetNow);
  }
  placeCamera(cam, w, h, inset) {
    const n = this.now, vis = max(120, h - inset.top - inset.bottom), wide = max(120, w - (inset.right || 0)), v = tan((FOV * PI) / 360), d = max(n.w / (v * (wide / h)), n.h / ((v * vis) / h));
    cam.aspect = w / h; cam.position.set(n.t.x + sin(n.az) * cos(n.el) * d, n.t.y + sin(n.el) * d, n.t.z + cos(n.az) * cos(n.el) * d); cam.lookAt(n.t); cam.setViewOffset(w, h, (w - wide) / 2, h / 2 - (inset.top + vis / 2), w, h);
    this.tree && (this.tree.pixel.value = (h * (w === this.w ? this.dpr : 1)) / (2 * v));
  }

  // ── The gift being wrapped or opened ──
  begin(design, opts = {}) {
    this.end(); const g = (this.work = new Gift(design, opts)); g.position.copy(STAGE); this.goal = { ...g.v }; this.vel = { bow: 0, tag: 0 }; this.scene.add(g); this.touch(); return g;
  }
  end() { if (this.work) { this.scene.remove(this.work); disposeTree(this.work); this.work = null; } this.clearRoll(); this.mode = 'tree'; }
  to(goal, now = false) { Object.assign(this.goal, goal); if (now || this.calm) { Object.assign(this.work.v, goal); this.work.apply(); } this.touch(); }
  redesign(d) { this.work.setDesign(d); this.touch(); }
  setMode(m) { this.run = null; this.mode = m; this.drag = null; this.moved = 0; this.touch(); }
  /** The sheet runs out from under the roll. */
  unroll() {
    const g = this.work; if (!g || this.calm || g.design.shape === 'round') return; const p = g.paper, set = (k) => { p.group.scale.x = k; p.group.position.z = -(p.long / 2) * (1 - k); }; play('paper');
    this.tween(620, (t) => set(this.work === g && g.paper === p && this.goal.wrap <= 0 ? max(0.02, 1 - (1 - t) ** 3) : 1));
  }
  /** A small picture of the finished gift, drawn in the same light as the real one. */
  preview(design, cv, tied) {
    const g = new Gift(design), r = this.renderer, s = Math.floor(min(150, this.w, this.h)), cam = new THREE.PerspectiveCamera(24, 1, 0.5, 40), hidden = this.scene.children.filter((o) => !o.isLight && o.visible && o !== this.key.target), z = g.size;
    Object.assign(g.v, { tag: 0, ribbon: tied ? 1 : 0, bow: tied ? 1 : 0 }); g.apply(); g.position.copy(STAGE); hidden.forEach((o) => { o.visible = false; }); this.scene.add(g);
    const up = tied && (design.bow !== 'none' || design.topper !== 'none') ? 0.3 : 0, rad = Math.hypot(z.x, z.y + up, z.z) / 2, d = (rad * 1.04) / sin((12 * PI) / 180), at = STAGE.clone().setY((z.y + up) / 2);
    cam.position.set(at.x + sin(0.55) * cos(0.45) * d, at.y + sin(0.45) * d, at.z + cos(0.55) * cos(0.45) * d); cam.lookAt(at);
    r.setScissorTest(true); r.setScissor(0, 0, s, s); r.setViewport(0, 0, s, s); r.shadowMap.needsUpdate = true; r.render(this.scene, cam);
    const px = Math.floor(s * this.dpr), c = cv.getContext('2d'); cv.width = cv.height = px; c.drawImage(this.canvas, 0, this.canvas.height - px, px, px, 0, 0, px, px);
    r.setScissorTest(false); r.setViewport(0, 0, this.w, this.h); this.scene.remove(g); disposeTree(g); hidden.forEach((o) => { o.visible = true; }); this.touch(); r.render(this.scene, this.camera); return true;
  }
  /** The roll the sheet was cut from, with the pattern showing. */
  roll(show) {
    this.clearRoll(); const g = this.work; if (!show || g.design.shape === 'round') return; const s = g.size, len = g.paper.wide, m = new THREE.Group(), geo = new THREE.CylinderGeometry(0.19, 0.19, len, 32, 1, false), uv = geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 1.9, uv.getY(i) * len / 0.62);
    const paper = g.paper.near.g.children[0].material, a = new THREE.Mesh(geo, paper), core = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, len + 0.1, 16), new THREE.MeshStandardMaterial({ color: '#b98d5c', roughness: 1 })); a.castShadow = true; m.add(a, core); m.rotation.z = PI / 2; m.position.set(0, 0.19, STAGE.z - g.paper.long / 2 - 0.05); this.scene.add(m); this.rollMesh = m;
  }
  clearRoll(slide) { const m = this.rollMesh; if (!m) return; this.rollMesh = null; const done = () => { this.scene.remove(m); disposeTree(m); }; if (slide) this.tween(700, (t) => { m.position.z -= 0.09 * t; m.position.x += 0.12 * t; m.rotation.x -= 0.2; }).then(done); else done(); }

  /** Finished gift flies from the floor in front of you to its place under the tree. */
  async place(data, index, to) {
    const g = this.work, slot = new THREE.Group(); this.pose(slot, index, data.id); this.look('tree'); this.mode = 'busy'; const a = this.calm ? 0 : this.slot(index).a; this.az = a > PI ? a - PI * 2 : a; if (abs(this.az) > 1.2) this.az *= 0.6;
    const p0 = g.position.clone(), r0 = g.rotation.y, s0 = 1; await this.tween(this.calm ? 1 : 1250, (t) => { const k = ease(t); g.position.lerpVectors(p0, slot.position, k); g.position.y += sin(k * PI) * 1.5; g.rotation.y = r0 + (slot.rotation.y - r0) * k; g.scale.setScalar(s0 + (SMALL - s0) * k); });
    play('thud'); this.work = null; this.scene.remove(g); disposeTree(g); this.pileKey = null; const old = this.pile.children.find((c) => c.userData.slot === index); if (old) { this.pile.remove(old); disposeTree(old); } this.addToPile(data, index, to); this.burst(slot.position.clone().setY(0.5), ['#e2c27e', '#fff3cf', '#efc25a'], 34, 0.6); play('chime'); this.hop(data.id); this.mode = 'tree';
  }
  /** Bring a gift out from under the tree. */
  async fetch(data, to) {
    const src = this.find(data.id), g = this.begin(data.design, { from: data.from, to }); this.mode = 'busy'; if (src) { src.visible = false; this.fetched = src; const p0 = src.position.clone(), r0 = src.rotation.y > PI ? src.rotation.y - PI * 2 : src.rotation.y; this.look('stage'); g.position.copy(p0); await this.tween(this.calm ? 1 : 950, (t) => { const k = ease(t); g.position.lerpVectors(p0, STAGE, k); g.position.y += sin(k * PI) * 0.9; g.rotation.y = r0 * (1 - k); g.scale.setScalar(SMALL + (1 - SMALL) * k); }); play('thud'); } else this.look('stage');
    this.mode = 'spin'; return g;
  }
  async giveBack() { const src = this.fetched, g = this.work; this.fetched = null; if (g && src && g.v.wrap > 0.9) { const p0 = g.position.clone(); this.mode = 'busy'; this.look('tree'); await this.tween(this.calm ? 1 : 800, (t) => { const k = ease(t); g.position.lerpVectors(p0, src.position, k); g.position.y += sin(k * PI) * 0.9; g.rotation.set(0, src.rotation.y * k, 0); g.scale.setScalar(1 + (SMALL - 1) * k); }); } if (src) src.visible = true; this.end(); this.look('tree'); this.touch(); }
  /** Paper off, lid off, gift up. */
  async reveal(itemKey) {
    const g = this.work, d = g.design; this.mode = 'busy'; play('tear'); this.burst(g.position.clone().setY(g.size.y * 0.7), [d.paper, d.paper, d.ink, '#e9dfca'], 60, 1.2); g.v.wrap = 0.55; this.to({ tag: 0, bow: 0, ribbon: 0, wrap: -0.02 }); g.setItem(itemKey); this.look('open');
    await this.wait(this.calm ? 50 : 650); g.v.wrap = -1; this.goal.wrap = -1; this.to({ lid: 0 }); play('paper'); await this.wait(this.calm ? 50 : 500); this.to({ item: 1 }); play('chime'); this.burst(g.position.clone().setY(g.size.y + 0.3), ['#efc25a', '#fff3cf', '#e2c27e'], 40, 0.8); await this.wait(this.calm ? 50 : 700); this.mode = 'spin';
  }

  // ── Little helpers ──
  wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
  tween(ms, fn) { return new Promise((done) => { const t = { s: performance.now(), ms, fn, done }; this.tweens.add(t); fn(0); this.touch(); }); }
  touch() { this.busy = performance.now(); this.renderer.shadowMap.needsUpdate = true; }
  burst(at, colors, n, power) {
    if (this.calm) return; const geo = new THREE.PlaneGeometry(0.09, 0.065), m = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.6 }), n), c = new THREE.Color(), P = []; m.frustumCulled = false;
    for (let i = 0; i < n; i++) { m.setColorAt(i, c.set(colors[i % colors.length])); const a = Math.random() * PI * 2, s = (0.6 + Math.random() * 1.6) * power; P.push({ p: at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.5, 0, (Math.random() - 0.5) * 0.5)), v: new THREE.Vector3(cos(a) * s, 1.6 + Math.random() * 2.2 * power, sin(a) * s), r: new THREE.Euler(Math.random() * 6, Math.random() * 6, 0), w: Math.random() * 9 }); } this.scene.add(m); this.scraps.push({ m, P, life: 2.6 });
  }
  stepScraps(dt) {
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3();
    this.scraps = this.scraps.filter((b) => { b.life -= dt; b.P.forEach((q, i) => { if (q.p.y > 0.05) { q.v.y -= 4.6 * dt; q.v.multiplyScalar(exp(-dt * 1.3)); q.p.addScaledVector(q.v, dt); q.r.x += q.w * dt; q.r.y += q.w * 0.6 * dt; } M.compose(q.p, Q.setFromEuler(q.r), S.setScalar(min(1, b.life * 2.2))); b.m.setMatrixAt(i, M); }); b.m.instanceMatrix.needsUpdate = true; if (b.life > 0) return true; this.scene.remove(b.m); b.m.geometry.dispose(); b.m.material.dispose(); return false; });
  }

  // ── Fingers ──
  bind() {
    const c = this.canvas; let id = null;
    c.addEventListener('pointerdown', (e) => { if (id !== null) return; id = e.pointerId; try { c.setPointerCapture(id); } catch (x) { /* synthetic event */ } this.drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), turns: 0, dir: 0 }; this.vaz = 0; this.touch(); });
    c.addEventListener('pointermove', (e) => { const d = this.drag; if (e.pointerId !== id || !d) return; const dx = e.clientX - d.x, dy = e.clientY - d.y; d.x = e.clientX; d.y = e.clientY; this.busy = performance.now(); this.dragBy(dx, dy, d); });
    const up = (e) => { if (e.pointerId !== id) return; id = null; const d = this.drag; this.drag = null; if (!d) return; if (e.type === 'pointerup' && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 9 && performance.now() - d.t < 600) this.tap(e); };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  }
  dragBy(dx, dy, d) {
    const m = this.mode, g = this.work;
    if (m === 'tree') { const k = 5.2 / this.w; this.az -= dx * k; this.vaz = this.vaz * 0.6 - dx * k * 60 * 0.4 * 0.5; return; }
    if (!g) return;
    if (m === 'spin' || m === 'tape') { g.rotation.y += dx * 0.011; this.touch(); return; }
    if (m === 'wrap') {
      const f = this.folds; if (!f || d.spent || f.n >= f.stops.length) return; const lo = f.n ? f.stops[f.n - 1] : 0, stop = f.stops[f.n], now = performance.now(); f.t = f.t || now; if (this.rollMesh) this.clearRoll(true);
      const next = min(stop, max(this.goal.wrap, lo) + ((abs(dx) + abs(dy)) * (stop - lo)) / 210); this.goal.wrap = next; if (Math.floor(next * 14) !== d.last) { d.last = Math.floor(next * 14); play('paper'); } this.touch(); this.on.progress && this.on.progress(next);
      if (next >= stop) { d.spent = true; this.folded(now - f.t); } return;
    }
    if (m === 'ribbon') {
      const key = m, before = g.v[key], next = min(1, max(this.goal[key], 0) + (abs(dx) + abs(dy)) / 380); this.goal[key] = next;
      if (Math.floor(next * 11) !== Math.floor((d.last || 0) * 11)) play('ribbon'); d.last = next; void before; this.touch(); this.on.progress && this.on.progress(next); if (next >= 1) this.finish(); return;
    }
    if (m === 'shake' || m === 'unwrap') {
      g.position.x = STAGE.x + max(-0.35, min(0.35, g.position.x + dx * 0.006)); g.rotation.z = max(-0.3, min(0.3, g.rotation.z - dx * 0.006)); this.touch(); const s = Math.sign(dx);
      if (m === 'shake' && s && abs(dx) > 2 && s !== d.dir) { d.dir = s; if (++d.turns > 1 && performance.now() - (d.heard || 0) > 340) { d.heard = performance.now(); this.on.shake && this.on.shake(); } }
      if (m === 'unwrap') { this.moved = (this.moved || 0) + abs(dx) + abs(dy); const q = min(1, this.moved / 420), r = max(0, 1 - q * 1.6); this.goal.ribbon = r; this.goal.bow = r > 0.7 ? 1 : 0; this.goal.tag = r > 0.5 ? 1 : 0; this.goal.wrap = 1 - max(0, q - 0.55) * 0.9; if (Math.floor(q * 8) !== d.last) { d.last = Math.floor(q * 8); play(q < 0.6 ? 'ribbon' : 'paper'); } if (q >= 1) this.finish(); }
    }
  }
  /** Wrapping by hand is a few folds, one swipe each. */
  byHand() { this.folds = { n: 0, t: 0, stops: this.work.design.shape === 'round' ? [0.62, 1] : [0.34, 0.6, 1] }; }
  folded(ms) { const f = this.folds; f.n++; f.t = 0; const last = f.n >= f.stops.length; play('thud'); if (last) { this.mode = 'busy'; this.look('stage'); } this.on.fold && this.on.fold(f.n, ms, last); }
  /** The next fold, for anyone who would rather tap a button. */
  async foldNext() { const f = this.folds; if (!f || this.run || f.n >= f.stops.length) return; if (await this.auto('wrap', false, f.stops[f.n])) { this.setMode('wrap'); this.folded(0); } }
  /** Tape where you tapped. Returns where that was, or null if you missed. */
  tapeAt(x, y) {
    const g = this.work, b = this.canvas.getBoundingClientRect(), ray = new THREE.Raycaster(), s = g.size; this.camera.updateMatrixWorld(); g.updateMatrixWorld(true); ray.setFromCamera(new THREE.Vector2(((x - b.left) / b.width) * 2 - 1, 1 - ((y - b.top) / b.height) * 2), this.camera);
    const geo = g.design.shape === 'round' ? new THREE.CylinderGeometry(s.x / 2, s.x / 2, s.y, 40) : new THREE.BoxGeometry(s.x, s.y, s.z), m = new THREE.Mesh(geo); m.matrixAutoUpdate = false; m.matrixWorld.copy(g.matrixWorld).multiply(new THREE.Matrix4().makeTranslation(0, s.y / 2, 0)); const hit = ray.intersectObject(m)[0]; geo.dispose(); m.material.dispose();
    return hit ? [...g.side(g.worldToLocal(hit.point.clone())), Math.round((Math.random() - 0.5) * 70)] : null;
  }
  stick(t) {
    const g = this.work, m = g.stick(t); play('tape'); this.tween(this.calm ? 1 : 300, (k) => { m.material.opacity = 0.74 * min(1, k * 3); const s = this.calm ? 0 : sin(k * PI); g.scale.set(1 + s * 0.035, 1 - s * 0.05, 1 + s * 0.035); });
  }
  finish() { const f = this.on.finish; this.drag = null; const m = this.mode; this.mode = 'busy'; f && f(m); }
  /** The button that does the same as dragging. It always plays, even with reduced motion: it was asked for. Resolves false if something else took over. */
  async auto(key, again, to = 1) {
    const g = this.work, wrap = key === 'wrap', run = {}; if (again) { this.goal[key] = 0; if (!wrap) this.goal.bow = 0; }
    this.mode = 'busy'; this.drag = null; this.run = run; if (wrap) this.clearRoll(true);
    const from = max(0, min(to, this.goal[key])); let k = -1, closer = !wrap;
    await this.tween(wrap ? (to < 1 ? 250 : 500) + 2300 * (to - from) : 550 + 900 * (1 - from), (t) => {
      if (this.work !== g || this.run !== run) return; const q = wrap ? t : min(1, t / 0.66), p = from + (to - from) * (0.5 - 0.5 * cos(q * PI)); this.goal[key] = g.v[key] = p;
      if (!wrap) { const b = max(0, (t - 0.62) / 0.38); this.vel.bow = 0; this.goal.bow = g.v.bow = b ? 1 + 2.2 * (b - 1) ** 3 + 1.2 * (b - 1) ** 2 : 0; }   // the bow springs open as the ribbon meets
      if (!closer && p > 0.5) { closer = true; this.look('stage'); }   // move in while the ends fold, not after
      if (Math.floor(p * 9) !== k) { k = Math.floor(p * 9); play(wrap ? 'paper' : 'ribbon'); }
    });
    return this.work === g && this.run === run;
  }
  /** A new bow or topper pops on. */
  pop() { const g = this.work; if (!g || this.calm || this.run) return; g.v.bow = 0.35; this.vel.bow = 0; this.goal.bow = 1; this.touch(); }
  tap(e) {
    if (this.mode === 'tape') { const t = this.tapeAt(e.clientX, e.clientY); if (t) this.on.tape && this.on.tape(t); return; }
    if (this.mode !== 'tree') return; const b = this.canvas.getBoundingClientRect(), v = new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2), ray = new THREE.Raycaster(); this.camera.updateMatrixWorld(); ray.setFromCamera(v, this.camera);
    let best = null, near = Infinity; const box = new THREE.Box3(), hit = new THREE.Vector3(); this.pile.children.forEach((o) => { box.setFromObject(o).expandByScalar(0.05); const p = ray.ray.intersectBox(box, hit); if (p && o.visible) { const d = p.distanceTo(ray.ray.origin); if (d < near) { near = d; best = o; } } }); if (best) { play('tap'); this.on.pick && this.on.pick(best.userData.id); }
  }

  // ── Every frame ──
  frame() {
    const now = performance.now(), idle = now - this.busy > 2600 && abs(this.vaz) < 0.01; if (idle && now - this.clock < 30) return;   // 30 fps when nothing moves
    const raw = (now - this.clock) / 1000, dt = min(0.05, raw); this.clock = now; if (document.hidden || this.hold) return;
    // Phones that cannot keep up get fewer pixels, not fewer lights.
    if (!idle && raw < 0.4) { this.slow = this.slow * 0.96 + raw * 0.04; if (this.slow > 0.03 && this.dpr > 1 && now - (this.dropped || 0) > 1500) { this.dropped = now; this.dpr = max(1, this.dpr - 0.25); this.renderer.setPixelRatio(this.dpr); this.renderer.setSize(this.w, this.h, false); this.slow = 0; } }
    this.tweens.forEach((t) => { const k = min(1, (now - t.s) / t.ms); t.fn(k); this.touch(); if (k >= 1) { this.tweens.delete(t); t.done(); } });
    const g = this.work;
    if (g) {
      let live = false; for (const k of Object.keys(g.v)) { const a = g.v[k], b = this.goal[k]; if (a === b) continue; if ((k === 'bow' || k === 'tag') && b > 0) { this.vel[k] = (this.vel[k] + (b - a) * 190 * dt) * exp(-dt * 13); g.v[k] = a + this.vel[k] * dt; if (abs(b - g.v[k]) < 0.002 && abs(this.vel[k]) < 0.02) g.v[k] = b; } else { const r = { lid: 5, wrap: 13, ribbon: 12, item: 4.5 }[k] || 9; g.v[k] = a + (b - a) * (1 - exp(-dt * r)); if (abs(b - g.v[k]) < 0.002) g.v[k] = b; } live = true; }
      if (live || g.drawn !== g.stamp()) { g.apply(); this.touch(); }   // also when something set g.v directly
      if (g.item && g.item.visible) { g.item.userData.spin.rotation.y += dt * 0.7; g.item.userData.spin.position.y = sin(now / 700) * 0.035; this.renderer.shadowMap.needsUpdate = true; }
      if ((this.mode === 'shake' || this.mode === 'unwrap') && !this.drag) { const k = 1 - exp(-dt * 9); g.position.x += (STAGE.x - g.position.x) * k; g.rotation.z += -g.rotation.z * k; }
    }
    if (this.tree) this.tree.time.value = this.calm ? 0 : now / 1000;
    if (!this.calm) { const p = this.snow.geometry.attributes.position; for (let i = 0; i < p.count; i++) { let y = p.getY(i) - this.fall[i] * dt; if (y < 0.1) y = 11; p.setY(i, y); p.setX(i, p.getX(i) + sin(now / 1900 + i) * 0.0016); } p.needsUpdate = true; }
    if (this.scraps.length) { this.stepScraps(dt); this.busy = now; }
    this.aim(dt); this.renderer.render(this.scene, this.camera);
    if (!this.ready) { this.ready = true; this.on.ready && this.on.ready(); }
  }
  /** An opened gift, as it was left: box open, present out. */
  showOpened(data, to, item) { const g = this.begin(data.design, { from: data.from, to, item }); this.to({ lid: 0, wrap: -1, ribbon: 0, bow: 0, tag: 0, item: 1 }); Object.assign(g.v, { lid: 0, wrap: -1, ribbon: 0, bow: 0, tag: 0 }); g.apply(); this.fetched = null; this.look('open'); this.mode = 'spin'; }
  /** Little pictures of the presents, for the chooser. */
  thumbs(keys, size = 168) {
    const s = new THREE.Scene(), cam = new THREE.PerspectiveCamera(26, 1, 0.1, 20), out = {}, cv = document.createElement('canvas'), c = cv.getContext('2d'); cv.width = cv.height = size; s.environment = this.scene.environment; s.environmentIntensity = 0.9;
    const k = new THREE.DirectionalLight('#fff2dc', 2.4); k.position.set(-2, 4, 4); s.add(k, new THREE.HemisphereLight('#ffffff', '#b9ab90', 1.4)); cam.position.set(0.5, 1.15, 2.85); cam.lookAt(0, 0.45, 0); const need = this.renderer.shadowMap.needsUpdate; this.renderer.setPixelRatio(1); this.renderer.setSize(size, size, false);
    keys.forEach((key) => { const o = makeItem(key); o.userData.spin.rotation.y = -0.35; s.add(o); this.renderer.render(s, cam); c.clearRect(0, 0, size, size); c.drawImage(this.canvas, 0, 0, size, size); out[key] = cv.toDataURL('image/png'); s.remove(o); disposeTree(o); });
    this.renderer.setPixelRatio(this.dpr); this.renderer.setSize(this.w, this.h, false); this.renderer.shadowMap.needsUpdate = need; if (this.now) this.renderer.render(this.scene, this.camera); return out;
  }
  /** A still of the tree for sharing. Returns a canvas. */
  photo(w, h, inset) {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const c = cv.getContext('2d'), sky = ROOMS[this.room].sky, g = c.createRadialGradient(w / 2, h * 0.36, 0, w / 2, h * 0.36, h * 0.72); sky.forEach((s, i) => g.addColorStop([0, 0.55, 1][i], s)); c.fillStyle = g; c.fillRect(0, 0, w, h);
    const cam = this.camera.clone(), old = this.now, k = this.want; this.now = { ...k, t: new THREE.Vector3(0, 2.82, 0), w: 3.12, h: 3.72, el: 0.17, az: 0 }; this.renderer.setPixelRatio(1); this.renderer.setSize(w, h, false); this.placeCamera(cam, w, h, inset); this.renderer.render(this.scene, cam); c.drawImage(this.canvas, 0, 0, w, h);
    this.now = old; this.renderer.setPixelRatio(this.dpr); this.renderer.setSize(this.w, this.h, false); this.placeCamera(this.camera, this.w, this.h, this.insetNow); this.renderer.render(this.scene, this.camera); return cv;
  }
}
/** After baking, only the moving copies go; shared paper and the baked copies' materials stay. */
function disposeUnbaked(g) { g.traverse((m) => { if (m.isMesh) m.geometry.dispose(); }); }
export { HEIGHT };
