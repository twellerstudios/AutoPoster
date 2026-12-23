/** h('button.primary', { onclick }, 'Text') */
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), e = document.createElement(name || 'div'); if (cls.length) e.className = cls.join(' ');
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  Object.entries(props || {}).forEach(([k, v]) => { if (v === undefined || v === null || v === false) return; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'style') e.style.cssText = v; else if (k in e && !['list', 'form', 'type', 'role'].includes(k) && typeof v !== 'string') e[k] = v; else e.setAttribute(k === 'className' ? 'class' : k, v === true ? '' : v); });
  kids.flat(9).forEach((c) => { if (c !== null && c !== undefined && c !== false) e.append(c); }); return e;
}
const P = {
  back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M18 6L6 18', menu: 'M5 8h14M5 16h14', share: 'M12 15V4M8 7.5L12 4l4 3.5M6 12v7h12v-7', sound: 'M4 10v4h3.5L12 18V6L7.5 10H4zM15.5 9a4 4 0 010 6M18 6.5a8 8 0 010 11', mute: 'M4 10v4h3.5L12 18V6L7.5 10H4zM16 9.5l5 5M21 9.5l-5 5',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1', image: 'M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15.5 9.5h.01', gift: 'M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7S10.5 3 8.3 3.6C6 4.300 7.500 7 12 7zM12 7s1.500-4 3.700-3.400C18 4.300 16.500 7 12 7z', key: 'M14.500 9.500a4.500 4.500 0 10-4 4.450L12 15.500h2v2h2v2h3v-3l-5.100-5.100c.4-.6.6-1.200.6-1.900zM8.500 8.500h.01', bin: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', chat: 'M12 4a8 8 0 00-6.900 12L4 20l4.100-1.100A8 8 0 1012 4z', brush: 'M14 4l6 6-8 8H6v-6zM12 6l6 6', flag: 'M6 21V4h11l-2 4 2 4H6',
  cube: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8', flat: 'M3 12l9-4 9 4v3l-9 4-9-4zM3 12l9 4 9-4M12 16v3', tall: 'M7 6l5-3 5 3v12l-5 3-5-3zM7 6l5 3 5-3M12 9v12', long: 'M2 13l13-6 7 3v5L9 21l-7-3zM2 13l7 3 13-6M9 16v5', round: 'M4 8c0-2 3.600-3.500 8-3.500S20 6 20 8v8c0 2-3.600 3.500-8 3.500S4 18 4 16zM4 8c0 2 3.600 3.500 8 3.500S20 10 20 8',
};
export const icon = (n) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'i'); const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', P[n]); s.append(p); return s; };

/** One-of-many buttons. opts: [value, label, visual?] */
export function choice(label, opts, value, pick, cls = '') {
  const box = h('div.choice' + (cls ? '.' + cls : ''), { role: 'radiogroup', 'aria-label': label });
  const btns = opts.map(([v, text, pic]) => h('button.opt', { type: 'button', role: 'radio', 'aria-checked': String(v === value), 'aria-label': cls.includes('colours') ? text : undefined, 'data-v': String(v), onclick: () => set(v, true) }, pic || null, cls.includes('colours') ? null : h('span', text)));
  const set = (v, tell) => { btns.forEach((b) => { const on = b.dataset.v === String(v); b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; if (on && tell) b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' }); }); if (tell) pick(v); };
  box.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault(); const i = btns.indexOf(document.activeElement), n = btns[(i + d + btns.length) % btns.length]; n.focus(); n.click(); });
  box.append(...btns); set(value); if (!btns.some((b) => b.tabIndex === 0) && btns[0]) btns[0].tabIndex = 0;
  requestAnimationFrame(() => { const on = btns.find((b) => b.tabIndex === 0); if (on && box.scrollWidth > box.clientWidth) box.scrollLeft = on.offsetLeft - box.clientWidth / 2 + on.offsetWidth / 2; });
  box.set = set; return box;
}
