// Small synthesised sounds: no files to download, and silent until the first tap.
let ctx, on = true;
try { on = localStorage.getItem('tw_tree_sound') !== '0'; } catch (e) { /* private mode */ }
const ac = () => { if (!on) return null; try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); return ctx; } catch (e) { return null; } };
let noiseBuf;
function noise(c, dur, freq, q, vol, type = 'bandpass', slide = 1) {
  if (!noiseBuf) { noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t = c.currentTime; s.buffer = noiseBuf; s.loop = true; f.type = type; f.Q.value = q; f.frequency.setValueAtTime(freq, t); f.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + dur * 0.2); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); s.connect(f).connect(g).connect(c.destination); s.start(t, Math.random()); s.stop(t + dur + 0.02);
}
function tone(c, f, at, dur, vol, type = 'sine') { const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + at; o.type = type; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02); }
const bell = (c, f, at, v = 0.05) => { tone(c, f, at, 1.3, v); tone(c, f * 2.76, at, 0.7, v * 0.35); tone(c, f * 5.4, at, 0.3, v * 0.15); };
const FX = {
  tap: (c) => tone(c, 520, 0, 0.07, 0.025, 'triangle'),
  paper: (c) => noise(c, 0.16, 2600 + Math.random() * 2400, 0.8, 0.07),
  tear: (c) => { for (let i = 0; i < 4; i++) setTimeout(() => ac() && noise(c, 0.2, 3200 + i * 500, 0.5, 0.12, 'bandpass', 0.6), i * 90); },
  ribbon: (c) => noise(c, 0.4, 900, 2.5, 0.08, 'bandpass', 4),
  tape: (c) => { noise(c, 0.2, 2400, 1.4, 0.16, 'bandpass', 2.4); setTimeout(() => ac() && noise(c, 0.04, 3400, 2, 0.2), 190); },
  bow: (c) => { noise(c, 0.12, 1800, 1, 0.07); bell(c, 1318, 0.05, 0.03); },
  thud: (c) => { tone(c, 92, 0, 0.22, 0.22); noise(c, 0.1, 420, 0.7, 0.06, 'lowpass'); },
  chime: (c) => [784, 988, 1175, 1568].forEach((f, i) => bell(c, f, i * 0.09)),
  // Shaking a sealed box
  soft: (c) => { noise(c, 0.22, 380, 0.6, 0.12, 'lowpass'); }, heavy: (c) => { tone(c, 78, 0, 0.2, 0.25); tone(c, 70, 0.16, 0.2, 0.2); }, slosh: (c) => { noise(c, 0.36, 520, 3, 0.16, 'bandpass', 2.2); },
  strum: (c) => [440, 587, 740, 494].forEach((f, i) => tone(c, f, i * 0.035, 0.7, 0.05, 'triangle')), rattle: (c) => { for (let i = 0; i < 5; i++) setTimeout(() => ac() && noise(c, 0.06, 5200, 1.2, 0.12), i * 55); },
  click: (c) => { noise(c, 0.03, 3000, 2, 0.2); setTimeout(() => ac() && noise(c, 0.04, 2200, 2, 0.16), 90); }, jingle: (c) => [2093, 2637, 2349].forEach((f, i) => bell(c, f, i * 0.06, 0.035)), tiny: (c) => { tone(c, 1900, 0, 0.06, 0.05); tone(c, 2100, 0.1, 0.06, 0.04); }, rustle: (c) => { noise(c, 0.3, 4200, 0.6, 0.08); },
};
export const play = (name) => { const c = ac(); if (c && FX[name]) FX[name](c); };
export const soundOn = () => on;
export const toggleSound = () => { on = !on; try { localStorage.setItem('tw_tree_sound', on ? '1' : '0'); } catch (e) { /* private mode */ } if (on) play('chime'); return on; };
