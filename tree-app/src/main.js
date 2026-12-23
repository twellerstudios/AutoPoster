import { World, PILE } from './world.js';
import { patternCanvas } from './patterns.js';
import { api, mine, cfg } from './api.js';
import { h, icon, choice } from './ui.js';
import CHOICES from '../../tweller-bookings-wp/public/js/tree-choices.json';
import { play, soundOn, toggleSound } from './sound.js';

const $ = (id) => document.getElementById(id), app = $('app'), panel = $('panel'), headline = $('headline'), top = $('top'), cue = $('cue');
const DEFAULT_STYLE = { tree: 'evergreen', lights: 'warm', room: 'dusk', top: 'star' };
const tz = () => new Date().getTimezoneOffset();
const poss = (n) => n + (/s$/i.test(n) ? '’' : '’s');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

let tree = null, world = null, screen = '', skew = 0, draft = null, wrapping = 0, busy = false, quiet = false;

const BRAND = 'It’s the Thought That Counts', MORNING = '6am on December 25th, Christmas morning';
const ITEMS = { custom: ['Your own', 'a gift'], teddy: ['Teddy bear', 'a teddy bear'], blackcake: ['Black cake', 'a black cake'], sorrel: ['Sorrel', 'a bottle of sorrel'], pastelle: ['Pastelles', 'pastelles'], cuatro: ['Cuatro', 'a cuatro for parang'], maracas: ['Maracas', 'a pair of maracas'], ring: ['Ring', 'a ring'], camera: ['Camera', 'a camera'], frame: ['Family photo', 'a family photo'], plane: ['Trip', 'a trip together'], star: ['Lucky star', 'a lucky star'], heart: ['All my love', 'all my love'], scarf: ['Scarf', 'a warm scarf'], book: ['Good book', 'a good book'], mug: ['Cocoa', 'a mug of cocoa'], car: ['Toy car', 'a toy car'] };
const HINTS = { soft: 'Soft. It gives a little.', heavy: 'A slow thud. It has some weight.', slosh: 'Did that just slosh?', strum: 'It hummed. Something with strings.', rattle: 'Rattles like mad.', click: 'A neat little click.', jingle: 'It jingles.', tiny: 'Something tiny, sliding about.', rustle: 'A rustle, light as paper.' };
const COLOURS = [['#a01d26', '#f7efdc', 'Christmas red'], ['#17452f', '#e2c27e', 'Evergreen and gold'], ['#f7efdc', '#a01d26', 'Cream and red'], ['#e2b95e', '#8c1620', 'Gold and wine'], ['#1f3557', '#e9eef0', 'Midnight blue'], ['#f0b8bd', '#a01d26', 'Pink'], ['#e8542f', '#ffe3b8', 'Poui orange'], ['#0f7c86', '#f4e6c3', 'Sea green'], ['#5b2a5e', '#e9c46a', 'Plum'], ['#eef1f0', '#4f6f86', 'Snow'], ['#c39a63', '#fff6e6', 'Brown paper'], ['#1d1f1e', '#d9b25a', 'Black and gold']];
const RIBBONS = [['#e2c27e', 'Gold'], ['#f7efdc', 'Cream'], ['#a01d26', 'Red'], ['#17452f', 'Green'], ['#1f3557', 'Navy'], ['#f0b8bd', 'Pink'], ['#cfd8df', 'Silver'], ['#0f7c86', 'Teal'], ['#1d1f1e', 'Black'], ['#b98d5c', 'Twine']];
const PATTERNS = [['plain', 'Plain'], ['stripe', 'Stripes'], ['candy', 'Candy cane'], ['dots', 'Dots'], ['check', 'Check'], ['stars', 'Stars'], ['trees', 'Trees'], ['snow', 'Snowflakes'], ['holly', 'Holly'], ['hibiscus', 'Hibiscus']];

// ── Without 3D the page still works: every step has a button ──
const flat = new Proxy({ on: {}, want: {}, work: null, tweens: null, run: null }, { get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : () => (['place', 'fetch', 'giveBack', 'reveal', 'auto', 'tween', 'wait'].includes(k) ? Promise.resolve() : null)) });

// ── Showing things ──
function size() {
  if (screen === 'busy') return;   // mid-animation: leave the camera's framing alone
  const dock = matchMedia('(min-width:900px),(orientation:landscape) and (max-height:520px)').matches, p = panel.getBoundingClientRect(), t = headline.getBoundingClientRect(), H = innerHeight;
  if (dock) world.setInset(Math.min(60, H * 0.1), 24, innerWidth - p.left); else world.setInset(Math.min(H * 0.42, headline.childElementCount ? t.bottom + 6 : 62), Math.min(H * 0.7, Math.max(20, H - p.top + (panel.classList.contains('bare') ? 16 : 4))));
}
function show(name, { head = null, body, sheet = true, focus = true }) {
  screen = name; app.dataset.screen = name; headline.replaceChildren(...(head || []).filter(Boolean)); panel.className = 'panel' + (sheet ? ' sheet' : ' bare'); panel.replaceChildren(...body.flat(9).filter(Boolean)); panel.scrollTop = 0; size(); requestAnimationFrame(size);
  const t = panel.querySelector('h2'); if (focus && t && sheet) { t.tabIndex = -1; t.focus({ preventScroll: true }); }
}
new ResizeObserver(() => world && size()).observe(panel); addEventListener('resize', () => world && size());
let cueText = ''; const say = (t = '') => { if (t === cueText) return; cueText = t; cue.textContent = t; cue.classList.toggle('on', !!t); };
let toastTimer; const toast = (t) => { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => e.classList.remove('on'), 3600); };
const btn = (text, onclick, cls = 'primary', ic) => h('button.btn.' + cls, { type: 'button', onclick }, ic ? icon(ic) : null, h('span', text));
const head = (title, back, step) => [step ? h('div.steps', { role: 'img', 'aria-label': `Step ${step} of 6` }, h('i', { style: `width:${(step / 6) * 100}%` })) : null, h('div.bar', back ? h('button.round', { type: 'button', 'aria-label': step ? 'Back' : 'Close', onclick: back }, icon(step > 1 ? 'back' : 'close')) : null, h('h2', title))];
const error = (field, msg) => { const e = panel.querySelector('.err') || h('p.err', { role: 'alert', id: 'err' }); e.textContent = msg; const f = field && panel.querySelector(`[name=${field}]`); if (f) { f.setAttribute('aria-invalid', 'true'); f.setAttribute('aria-describedby', 'err'); f.closest('label').after(e); f.focus(); } else panel.querySelector('.actions').before(e); size(); };
panel.addEventListener('input', () => unerror());
const unerror = () => { panel.querySelectorAll('.err').forEach((e) => e.remove()); panel.querySelectorAll('[aria-invalid]').forEach((e) => e.removeAttribute('aria-invalid')); };
async function guard(button, fn) { if (busy) return; busy = true; button && button.setAttribute('aria-busy', 'true'); unerror(); try { return await fn(); } catch (e) { const f = { name: 'name', email: 'email', from: 'from', item: 'title' }[e.code]; error(f, e.message); } finally { busy = false; button && button.removeAttribute('aria-busy'); } }
const field = (label, name, props, note) => h('label.field', h('span', label), h(props.rows ? 'textarea' : 'input', { name, autocomplete: 'off', ...props }), note ? h('small', note) : null);
const trap = () => h('input.trap', { name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });

function chrome() {
  const snd = h('button.round', { type: 'button', 'aria-label': 'Sound', 'aria-pressed': String(soundOn()), onclick: () => { const on = toggleSound(); snd.setAttribute('aria-pressed', String(on)); snd.replaceChildren(icon(on ? 'sound' : 'mute')); } }, icon(soundOn() ? 'sound' : 'mute'));
  top.replaceChildren(h('a.word', { href: cfg.home }, BRAND), h('span.gap'), snd, h('button.round.more', { type: 'button', 'aria-label': 'Menu', onclick: () => { if (!busy) menu(); } }, icon('menu')));
}

// ── Time ──
const now = () => Math.floor(Date.now() / 1000) + skew, locked = (g) => !g.opened && (g.openAt || 0) > now();
function until(at) { const s = at - now(), d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.max(1, Math.floor((s % 3600) / 60)); return d ? `${plural(d, 'day', 'days')}${hr ? ` and ${plural(hr, 'hour', 'hours')}` : ''}` : hr ? `${plural(hr, 'hour', 'hours')} and ${plural(m, 'minute', 'minutes')}` : plural(m, 'minute', 'minutes'); }
let wasSealed = 0; setInterval(() => { if (screen !== 'tree') return; const s = tree.gifts.filter(locked).length; if (s || wasSealed !== s) treeScreen(false); }, 20000);

// ── Loading a tree ──
const SAMPLE = [['cube', 1, 'plain', 'satin', 0, 'cross', 0, 'classic', 'none'], ['tall', 0, 'trees', 'matte', 1, 'cross', 2, 'curls', 'none'], ['flat', 1, 'stars', 'matte', 2, 'twine', 9, 'none', 'holly'], ['round', 1, 'hibiscus', 'matte', 5, 'band', 1, 'none', 'none'], ['long', 0, 'candy', 'satin', 2, 'corner', 3, 'classic', 'none'], ['cube', 2, 'dots', 'foil', 3, 'cross', 1, 'full', 'none'], ['tall', 1, 'plain', 'kraft', 10, 'twine', 9, 'none', 'cinnamon'], ['cube', 0, 'snow', 'matte', 4, 'cross', 6, 'classic', 'none'], ['flat', 0, 'check', 'matte', 0, 'cross', 0, 'classic', 'bell']]
  .map(([shape, sz, pattern, finish, c, ribbon, r, bow, topper], i) => ({ id: 'sample' + i, from: ['Granny', 'Kern', 'Aunty Pat', 'Maya', 'The twins', 'Uncle Dev', 'Josh', 'Renee', 'Mum'][i], design: { shape, size: sz, pattern, finish, paper: COLOURS[c][0], ink: COLOURS[c][1], ribbon, ribbonColor: RIBBONS[r][0], bow, topper, tag: 'classic' } }));
const order = (g) => [...g].sort((a, b) => (a.opened - b.opened) || (locked(a) - locked(b)) || (g.indexOf(b) - g.indexOf(a)));
const pile = () => order(tree.gifts).slice(0, PILE);
function dress(style) { world.setStyle(style); document.body.dataset.room = style.room; }
function take(t) { tree = t; skew = t.now - Math.floor(Date.now() / 1000); dress(t.style); world.setPile(pile(), t.name); if (t.owner) mine.save(t.slug, mine.key(t.slug), t.name); }
async function load(slug) { const t = await api.view(slug); take(t); }

// ── Home ──
function home() {
  tree = null; wrapping = 0; say(); world.look('tree'); world.setMode('tree'); dress(DEFAULT_STYLE); world.setPile(SAMPLE, ''); const saved = Object.entries(mine.trees()).sort((a, b) => b[1].t - a[1].t);
  api.count('home'); show('home', { sheet: false, head: [h('h1', 'It’s the thought that counts'), h('p', 'Put up a tree and share it. Your people wrap you virtual gifts, with a note inside each one.')], body: [h('div.actions', btn('Put up my tree', create), saved[0] ? btn(`Go to ${poss(saved[0][1].name)} tree`, () => go(saved[0][0]), 'quiet') : null), h('p.fine', 'Free. No account needed.')] });
}
async function go(slug, push = true) { if (push) history.pushState({}, '', cfg.home.includes('?') ? cfg.home.replace(/tweller_tree=[^&]*/, 'tweller_tree=' + slug) : cfg.home + slug + '/'); try { await load(slug); api.count('tree'); treeScreen(); } catch (e) { e.code === 'not_found' ? gone(slug) : retry(e.message, () => go(slug, false)); } }
function gone(slug) { if (slug) mine.forget(slug); tree = null; dress(DEFAULT_STYLE); world.setPile([], ''); world.look('tree'); show('gone', { sheet: false, head: [h('h1', 'No tree here'), h('p', 'The link may have been cut short, or the tree was taken down. Ask for the link again.')], body: [h('div.actions', btn('Put up my own tree', () => { history.pushState({}, '', cfg.home); create(); }))] }); }
function retry(msg, again) { dress(DEFAULT_STYLE); show('gone', { sheet: false, head: [h('h1', 'We could not reach the tree'), h('p', msg)], body: [h('div.actions', btn('Try again', again))] }); }

// ── Making and dressing a tree ──
const DRESS = [['tree', 'Tree', [['evergreen', 'Evergreen', '#2e6b43'], ['frosted', 'Frosted', '#cfe0d8'], ['blush', 'Blush', '#eab3b3'], ['midnight', 'Midnight', '#22384d']]], ['lights', 'Lights', [['warm', 'Warm', '#ffd08a'], ['colour', 'Colourful', 'conic-gradient(#ff5a4d,#ffc04a,#58d08a,#5aa9ff,#ff86c8,#ff5a4d)'], ['ice', 'Ice', '#dcedff']]], ['top', 'Topper', [['star', 'Star'], ['angel', 'Angel'], ['bow', 'Red bow']]], ['room', 'Room', [['dusk', 'Evening', '#1c4033'], ['ember', 'Fireside', '#5a2a1c'], ['snowday', 'Snow day', '#eef1ec']]]];
function dresser(style, onchange) {
  const slot = h('div.slot'), draw = (k) => { const [, label, opts] = DRESS.find((d) => d[0] === k); slot.replaceChildren(choice(label, opts.map(([v, t, c]) => [v, t, c ? h('i.dot', { style: `background:${c}` }) : null]), style[k], (v) => { style[k] = v; play('tap'); dress(style); onchange && onchange(); }, 'pills')); world.look(k === 'top' ? 'top' : 'tree'); };
  const tabs = choice('What to change', DRESS.map(([k, t]) => [k, t]), 'tree', draw, 'tabs'); draw('tree'); return [tabs, slot];
}
const undress = () => { if (tree) { dress(tree.style); world.setPile(pile(), tree.name); treeScreen(); } else home(); };
function create() {
  if (!(history.state && history.state.create)) history.pushState({ create: 1 }, '');
  const style = { ...DEFAULT_STYLE }, form = {}; world.setPile([], ''); world.look('tree');
  const name = field('Whose tree is it?', 'name', { maxlength: '40', placeholder: 'Your name, or the family’s', autocomplete: 'name', enterkeyhint: 'done' }); form.trap = trap();
  const next = btn('Next', (e) => { const v = name.querySelector('input').value.trim(); unerror(); if (!v) return error('name', 'Whose tree is it? Add a name first.'); form.name = v; play('tap'); details(e); });
  function details() {
    const greeting = field('A line for your visitors (optional)', 'greeting', { maxlength: '140', placeholder: 'Merry Christmas, leave something nice!', value: form.greeting || '' }), email = cfg.emails ? field(cfg.needEmail ? 'Your email' : 'Your email (optional)', 'email', { type: 'email', inputmode: 'email', autocomplete: 'email', placeholder: 'you@example.com', value: form.email || '' }, 'We send your private link, and tell you each time you get a gift. Nothing else.') : null;
    const go2 = btn('Put it up', (e) => guard(e.currentTarget, async () => { form.greeting = greeting.querySelector('input').value; form.email = email ? email.querySelector('input').value : ''; const r = await api.create({ name: form.name, greeting: form.greeting, email: form.email, style, tz: tz(), website: form.trap.value }); form.stored = mine.save(r.slug, r.key, r.tree.name); history.replaceState({}, '', r.url); take(r.tree); play('chime'); world.look('tree'); world.burst(world.tree.position.clone().setY(3.4), ['#e2c27e', '#fff3cf', '#f7efdc'], 60, 1.4); made(r, !!form.email); }));
    world.look('tree'); show('create', { body: [head(`${poss(form.name)} tree`, () => first()), h('div.scroll', email, greeting), h('div.actions', go2)] });
  }
  function first() { show('create', { body: [head('Dress your tree', () => { undress(); if (history.state && history.state.create) { quiet = true; history.back(); } }), name, form.trap, ...dresser(style), h('div.actions', next)] }); if (form.name) name.querySelector('input').value = form.name; }
  first();
}
const privateLink = (slug, key) => tree.url + '#key=' + key;
function made(r, emailed) {
  show('made', { body: [head(`${poss(tree.name)} tree is up`), h('div.scroll', h('p', 'Share the link so people can leave you gifts.'), sharing(), h('div.actions', btn('Go to my tree', () => treeScreen())), h('div.keep', icon('key'), h('p', h('b', 'Keep your private link. '), emailed ? 'We emailed it to you. ' : '', 'You need it to open your gifts on another phone or browser. We cannot recover it.'), btn('Copy it', () => copy(privateLink(r.slug, r.key), 'Private link copied. Save it somewhere safe.'), 'small')))] });
}
async function copy(text, done) { try { await navigator.clipboard.writeText(text); } catch (e) { const t = h('textarea', { style: 'position:fixed;opacity:0' }); t.value = text; document.body.append(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (x) { /* blocked */ } t.remove(); if (!ok) { prompt('Copy this link:', text); return; } } toast(done); }

// ── A tree ──
function treeScreen(move = true) {
  const n = tree.gifts.length, left = tree.gifts.filter((g) => !g.opened).length, shut = tree.gifts.filter(locked), s = (wasSealed = shut.length), ready = left - s; wrapping = 0; say(); if (move) { world.look('tree'); world.setMode('tree'); }
  const opens = s ? `${s === n ? (n === 1 ? 'It opens' : 'They open') : s === 1 ? '1 opens' : s + ' open'} at ${MORNING}, in ${until(Math.min(...shut.map((g) => g.openAt)))}.` : '';
  const when = !tree.owner ? opens : !left ? 'All opened.' : s ? `${ready ? ready + ' ready to open now. ' : ''}${opens}` : `${left === n ? (n === 1 ? 'It’s' : 'All') : left} ready to open.`;
  const line = n ? `${plural(n, 'gift', 'gifts')} under the tree. ${when}` : tree.owner ? 'Nothing under it yet. Share your link and the gifts will come.' : `Be the first to leave ${tree.name} a gift.`;
  const all = n ? btn('See all gifts', list, 'link') : null;
  const acts = tree.owner ? (ready ? [btn('Open a gift', () => gift(order(tree.gifts)[0].id), 'primary', 'gift'), btn('Share my tree', () => share(), 'quiet', 'share')] : [btn('Share my tree', () => share(), 'primary', 'share')]) : [tree.full ? null : btn(tree.name.length > 16 ? 'Wrap a gift' : `Wrap a gift for ${tree.name}`, () => wrapStep(1), 'primary', 'gift'), btn('Put up my own tree', () => create(), 'quiet')];
  show('tree', { sheet: false, head: [h('h1', `${poss(tree.name)} tree`), tree.greeting ? h('p.greet', tree.greeting) : null, h('p', tree.full && !tree.owner ? 'This tree is full to the brim.' : line)], body: [h('div.actions', acts), all] });
}
function swatch(d) { const c = patternCanvas(d, 96), r = h('i.sw', { style: `background-image:url(${c.toDataURL()})` }); if (d.ribbon !== 'none') r.append(h('b', { style: `background:${d.ribbonColor}` })); return r; }
function list() {
  world.look('tree'); show('list', { body: [head(plural(tree.gifts.length, 'gift', 'gifts'), () => treeScreen()), h('ul.gifts.scroll', order(tree.gifts).map((g) => h('li', h('button', { type: 'button', onclick: () => gift(g.id) }, swatch(g.design), h('span', `From ${g.from}`), g.opened ? h('small', 'Opened') : mine.gave(g.id) ? h('small', 'From you') : tree.owner && !locked(g) ? h('small', 'Ready') : null))))] });
}
async function refresh() { await load(tree.slug); }

async function gift(id) {
  const g = tree.gifts.find((x) => x.id === id); if (!g || busy) return;
  const undo = mine.gave(id), hand = g.design.hand ? h('p.by-hand', icon('hand'), h('span', `${g.from} wrapped this by hand${(g.design.tape || []).length > 4 ? ', with a lot of tape' : ''}.`)) : null;
  if (!tree.owner) { world.hop(id); show('gift', { body: [head(`From ${g.from}`, () => treeScreen()), hand, h('p', `Only ${tree.name} can open it${locked(g) ? `, from ${MORNING}` : ''}.`), h('div.actions', undo && !g.opened ? btn('Take my gift back', (e) => guard(e.currentTarget, async () => { await api.drop(tree.slug, id, undo); mine.ungive(id); await refresh(); treeScreen(); toast('Gift taken back.'); }), 'quiet') : null, btn('Wrap a gift', () => wrapStep(1)))] }); return; }
  const back = async () => { say(); show('busy', { sheet: false, body: [] }); await world.giveBack(); world.setPile(pile(), tree.name); treeScreen(); };
  const del = btn('Remove this gift', () => { show('gift', { body: [head('Remove this gift?', () => { gift(id); }), h('p', `The gift from ${g.from} will be gone for good, with its note.`), h('div.actions', btn('Remove it', (e) => guard(e.currentTarget, async () => { await api.drop(tree.slug, id); world.fetched = null; world.end(); await refresh(); treeScreen(); toast('Gift removed.'); })), btn('Keep it', back, 'quiet'))] }); }, 'link');
  if (g.opened) { if (busy) return; busy = true; try { await inside(g); } finally { busy = false; } world.showOpened(g, tree.name, g.spec); return opened(g, back, del); }
  show('gift', { body: [head(`From ${g.from}`)] }); await world.fetch(g, tree.name); if (screen !== 'gift') return;
  if (locked(g)) {
    world.setMode('shake'); say('Drag side to side to shake it'); const hint = h('p.hint', { 'aria-live': 'polite' }, `You can open it at ${MORNING}. For now, give it a shake.`), rattle = () => { play(g.hint); hint.textContent = HINTS[g.hint] || HINTS.soft; hint.classList.add('heard'); say(); size(); };
    world.on.shake = rattle; const shakeIt = async () => { rattle(); const w = world.work; if (!w || !world.tweens) return; await world.tween(520, (t) => { w.rotation.z = Math.sin(t * 30) * 0.13 * (1 - t); }); };
    show('gift', { body: [head(`From ${g.from}`, back), hand, hint, h('div.actions', btn('Shake it', shakeIt), btn('Put it back', back, 'quiet')), del] });
  } else {
    const tearOpen = async () => { if (busy) return; busy = true; say(); try { const r = await api.open(tree.slug, id); Object.assign(g, r.gift); await inside(g); show('busy', { sheet: false, body: [] }); await world.reveal(g.spec); opened(g, back, del); } catch (e) { toast(e.message); world.to({ ribbon: 1, bow: 1, tag: 1, wrap: 1 }); world.setMode('unwrap'); } finally { busy = false; } };
    world.on.finish = tearOpen; world.setMode('unwrap'); say('Drag to pull the ribbon off'); show('gift', { body: [head(`From ${g.from}`, back), hand, h('div.actions', btn('Tear it open', tearOpen), btn('Save it for later', back, 'quiet')), del] });
  }
}
/** What to stand up out of the box: one of ours, or their words and picture. */
const loadImg = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
async function inside(g) {
  if (g.spec) return; if (g.item !== 'custom') { g.spec = g.item; return; }
  let img = null; if (g.photo) { const b = await api.photo(tree.slug, g.id); if (b) { g.src = URL.createObjectURL(b); img = await loadImg(g.src); } else toast('The picture did not load. Open the gift again to retry.'); }
  const spec = { title: g.title || '', img }; if (img || !g.photo) g.spec = spec; else { g.spec = spec; setTimeout(() => { g.spec = null; }, 0); }
}
function opened(g, back, del) {
  const next = order(tree.gifts).find((x) => !x.opened && !locked(x)); if (!world.work) world.look('open');
  show('opened', { body: [h('div.scroll', head(g.item === 'custom' ? (g.title ? `${g.from} gave you: ${g.title}` : `${g.from} gave you a picture`) : `${g.from} gave you ${(ITEMS[g.item] || ['', 'a gift'])[1]}`), g.src ? h('a.shot', { href: g.src, target: '_blank', rel: 'noopener', 'aria-label': 'See the picture full size' }, h('img', { src: g.src, alt: g.title || 'The picture in your gift' })) : null, g.message ? h('blockquote', g.message) : h('p', 'No note this time, just the thought.')), h('div.actions', next ? btn('Open the next one', async () => { world.fetched = null; world.end(); world.setPile(pile(), tree.name); gift(next.id); }) : btn('Back to my tree', back), next ? btn('Back to my tree', back, 'quiet') : null), del] });
}

// ── Wrapping a gift, the way you would at the kitchen table ──
const thumb = (k) => { if (k === 'custom') return h('i.thumb.mine', icon('camera')); const i = CHOICES.items.indexOf(k); return h('i.thumb', { style: `background-position:${(i % 4) * 33.3333}% ${(i >> 2) * 33.3333}%` }); };
const kept = (k) => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
const xmasAhead = () => (tree && tree.openAt > now()) || new Date() < new Date(new Date().getFullYear(), 11, 25, 6);
const itemOf = (d) => (d.item === 'custom' ? { title: d.title.trim(), img: d.photo && d.photo.canvas } : d.item);
/** Shrinks a picture on the phone before it is sent. That also drops where it was taken. */
async function readPhoto(file) {
  const url = URL.createObjectURL(file), i = await loadImg(url); URL.revokeObjectURL(url); if (!i || !i.naturalWidth) return null;
  const k = Math.min(1, 1400 / Math.max(i.naturalWidth, i.naturalHeight)), canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(i.naturalWidth * k)); canvas.height = Math.max(1, Math.round(i.naturalHeight * k)); const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(i, 0, 0, canvas.width, canvas.height); return { canvas, data: canvas.toDataURL('image/jpeg', 0.84) };
}
const fresh = () => { const c = COLOURS[0]; return { item: 'teddy', title: '', photo: null, message: '', opens: xmasAhead() && new Date().getMonth() > 9 ? 'christmas' : 'now', from: kept('tw_from'), email: kept('tw_email'), wrapped: false, tied: false, design: { shape: 'cube', size: 1, pattern: 'stars', finish: 'satin', paper: c[0], ink: c[1], ribbon: 'cross', ribbonColor: '#e2c27e', bow: 'classic', topper: 'none', tag: 'classic', hand: 0, tape: [] } }; };
const leave = () => { wrapping = 0; preview(false); world.end(); world.look('tree'); treeScreen(); if (history.state && history.state.wrap) { quiet = true; history.back(); } };
const swap = (patch, keep = true) => { Object.assign(draft.design, patch); draft.design = { ...draft.design }; const g = world.work; if (g && keep) world.redesign(draft.design); play('tap'); };
// "How it will look": the finished gift, up in the corner until the real one matches it
const pic = h('canvas', { 'aria-hidden': 'true' }), soon = h('div.soon', { 'aria-hidden': 'true' }, pic, h('span', 'How it will look')); app.append(soon); let picAsk = 0;
function preview(on, tied) { cancelAnimationFrame(picAsk); soon.classList.toggle('on', !!on && world !== flat); if (on) picAsk = requestAnimationFrame(() => { if (draft && wrapping && world !== flat) world.preview(draft.design, pic, tied); }); }
const working = (text) => { const b = btn(text, null); b.disabled = true; return b; };
function wrapStep(n) {
  if (!wrapping) { draft = draft && draft.slug === tree.slug ? draft : { ...fresh(), slug: tree.slug }; api.count('start'); if (!(history.state && history.state.wrap)) history.pushState({ wrap: 1, t: 1 }, ''); world.begin(draft.design, { to: tree.name, from: draft.from, item: itemOf(draft) }); }
  wrapping = n; unerror(); preview(false); world.clearRoll(); world.on.progress = null; world.on.finish = null; world.on.fold = null; world.on.tape = null; const back = () => (n > 1 ? wrapStep(n - 1) : leave());
  STEPS[n](back);
}
const STEPS = {
  1(back) {
    world.to({ lid: 0, wrap: -1, ribbon: 0, bow: 0, tag: 0, item: 1 }); world.look('open'); world.setMode('spin'); say();
    const slot = h('div.own-gift'), redraw = () => { if (world.work) world.work.setItem(itemOf(draft)); world.touch(); }; let t;
    const own = () => {
      if (draft.item !== 'custom') { slot.replaceChildren(); return; }
      const name = field('What is it?', 'title', { maxlength: '40', placeholder: 'A weekend in Tobago', value: draft.title, enterkeyhint: 'done', oninput: (e) => { draft.title = e.target.value; clearTimeout(t); t = setTimeout(redraw, 200); } });
      const file = h('input', { type: 'file', accept: 'image/*', onchange: async (e) => { const f = e.target.files[0]; if (!f) return; unerror(); const p = await readPhoto(f); if (!p) return error(null, 'We could not read that picture. Try another one.'); draft.photo = p; play('tap'); if (wrapping === 1) { own(); redraw(); } } });
      const pic = !cfg.photos ? null : h('div.pic-row', h('label.btn.quiet.pick', file, icon('camera'), h('span', draft.photo ? 'Change the picture' : 'Add a picture')), draft.photo ? btn('Remove', () => { draft.photo = null; own(); redraw(); }, 'quiet') : null);
      slot.replaceChildren(...[name, pic].filter(Boolean)); size();
    };
    show('wrap', { body: [head(`Something for ${tree.name}`, back, 1), choice('What goes in the box', Object.entries(ITEMS).map(([k, [t2]]) => [k, t2, thumb(k)]), draft.item, (v) => { draft.item = v; redraw(); play('tap'); own(); size(); }, 'rail.things'), slot, h('div.actions', btn('Put it in the box', () => { if (draft.item === 'custom' && !draft.title.trim() && !draft.photo) return error('title', cfg.photos ? 'Say what your gift is, or add a picture.' : 'Say what your gift is.'); play('thud'); wrapStep(2); }))] }); own();
  },
  2(back) {
    world.to({ lid: 0, wrap: -1, ribbon: 0, bow: 0, tag: 0, item: 0 }); world.look('open'); world.setMode('spin'); say(); const count = h('small.count', `${draft.message.length}/500`);
    const note = h('label.field', h('span', 'Your note (optional)'), h('textarea', { name: 'message', rows: '3', maxlength: '500', placeholder: 'Say the thing you would write in the card.', oninput: (e) => { draft.message = e.target.value; count.textContent = `${draft.message.length}/500`; } })); note.querySelector('textarea').value = draft.message;
    show('wrap', { body: [head('Tuck in a note', back, 2), note, h('div.under', h('small', `Only ${tree.name} will read it.`), count), xmasAhead() ? h('fieldset.when', h('legend', `When can ${tree.name} open it?`), choice(`When can ${tree.name} open it?`, [['christmas', '6am, December 25th'], ['now', 'Right away']], draft.opens, (v) => { draft.opens = v; play('tap'); }, 'pills')) : null, h('div.actions', btn('Close the box', () => { play('thud'); wrapStep(3); }))] });
  },
  3(back) {
    draft.wrapped = draft.tied = false; if (draft.design.hand) swap({ hand: 0, tape: [] }); world.to({ lid: 1, wrap: -1, ribbon: 0, bow: 0, tag: 0, item: 0 }); world.look('stage'); world.setMode('spin'); say(); const redo = (p) => { swap(p); world.look('stage'); };
    show('wrap', { body: [head('Pick a box', back, 3), choice('Shape', [['cube', 'Cube', icon('cube')], ['flat', 'Flat', icon('flat')], ['tall', 'Tall', icon('tall')], ['long', 'Long', icon('long')], ['round', 'Hat box', icon('round')]], draft.design.shape, (shape) => redo({ shape }), 'grid5'), choice('Size', [[0, 'Small'], [1, 'Medium'], [2, 'Big']], draft.design.size, (sz) => redo({ size: Number(sz) }), 'tabs'), h('div.actions', btn('Get the paper', () => { play('paper'); wrapStep(4); }))] });
  },
  4(back) {
    const d = () => draft.design, act = h('div.actions'), rail = h('div.slot');
    const arrange = () => { if (draft.wrapped) { world.to({ lid: 1, wrap: 1, ribbon: 0, bow: 0, tag: 0, item: 0 }); preview(false); world.clearRoll(); world.look('stage'); world.setMode('spin'); say(); act.replaceChildren(btn('Get the ribbon', () => wrapStep(5)), btn('Unwrap it and start again', () => { draft.wrapped = draft.tied = false; swap({ hand: 0, tape: [] }); wrapStep(4); }, 'link')); } else { world.to({ lid: 1, wrap: 0, ribbon: 0, bow: 0, tag: 0, item: 0 }); if (world.work && world.work.v.wrap < 0) world.work.v.wrap = 0; world.roll(true); world.look('sheet'); world.byHand && world.byHand(); world.setMode('wrap'); world.unroll(); preview(true, false); say(); act.replaceChildren(btn('Wrap it for me', () => { going = true; say(); preview(false); act.replaceChildren(working('Wrapping it…')); world.auto('wrap').then((ok) => ok !== false && done()); }), ...(world === flat ? [] : [btn('I’ll wrap it myself', () => handWrap(), 'quiet', 'hand')])); } size(); };
    let going = false; const change = (p) => { swap(p); if (draft.wrapped) return; preview(true, false); if (!going) world.roll(true); };
    const done = () => { if (wrapping !== 4 || draft.wrapped) return; draft.wrapped = true; play('thud'); arrange(); };
    const pats = () => rail.replaceChildren(choice('Pattern', PATTERNS.map(([v, t]) => [v, t, h('i.paper', { style: `background-image:url(${patternCanvas({ ...d(), pattern: v }, 96).toDataURL()})` })]), d().pattern, (v) => change({ pattern: v }), 'rail.papers'));
    const fin = () => rail.replaceChildren(choice('Finish', [['matte', 'Matte'], ['satin', 'Satin'], ['foil', 'Foil'], ['kraft', 'Recycled']], d().finish, (v) => change({ finish: v }), 'pills'));
    const own = () => { const pick = (k, t) => h('label.own', h('input', { type: 'color', value: d()[k], onchange: (e) => change({ [k]: e.target.value }) }), h('span', t)); rail.replaceChildren(h('div.owns', pick('paper', 'Paper'), pick('ink', 'Print'))); };
    let tab = 'pattern'; const draw = () => ({ pattern: pats, finish: fin, own }[tab]()), cols = choice('Paper colour', COLOURS.map(([p, i, t]) => [p, t, h('i.duo', { style: `background:linear-gradient(135deg,${p} 62%,${i} 62%)` })]), d().paper, (p) => { const c = COLOURS.find((x) => x[0] === p); change({ paper: c[0], ink: c[1] }); draw(); }, 'rail.colours');
    world.on.finish = done; world.on.progress = () => handWrap();   // swiping the paper means you want to do it yourself
    show('wrap', { body: [head('Choose the paper', back, 4), choice('Paper options', [['pattern', 'Pattern'], ['finish', 'Finish'], ['own', 'Own colours']], tab, (v) => { tab = v; draw(); size(); }, 'tabs'), rail, cols, act] }); draw(); arrange();
  },
  5(back) {
    const d = () => draft.design, act = h('div.actions'), rail = h('div.slot'); let tab = 'ribbon';
    const next = () => act.replaceChildren(btn('Sign the tag', () => wrapStep(6)));
    const arrange = () => { if (d().ribbon === 'none') draft.tied = true; if (draft.tied) { preview(false); world.to({ lid: 1, wrap: 1, ribbon: 1, bow: 1, tag: 0 }); world.setMode('spin'); say(); next(); } else { preview(true, true); world.to({ lid: 1, wrap: 1, ribbon: 0, bow: 0, tag: 0 }); world.setMode('ribbon'); say('Pick a ribbon or just drag'); act.replaceChildren(btn('Tie it for me', () => tie())); } world.look('stage'); size(); };
    const done = () => { if (wrapping !== 5 || draft.tied) return; draft.tied = true; play('bow'); arrange(); };
    // Whatever you pick goes straight onto the box, so you see the real thing
    const tie = (again) => { say(); preview(false); draft.tied = false; act.replaceChildren(working('Tying it…')); world.auto('ribbon', again).then((ok) => ok !== false && done()); };
    const put = (p) => { swap(p); if (d().ribbon === 'none') { arrange(); world.pop(); } else if (p.ribbon) tie(true); else if (!draft.tied) { if (!world.run) tie(); } else if (p.bow || p.topper) world.pop(); };
    const draw = () => rail.replaceChildren({ ribbon: () => choice('Ribbon', [['cross', 'Crossed'], ['band', 'One band'], ['corner', 'Corners'], ['twine', 'Twine'], ['none', 'None']], d().ribbon, (v) => { const was = d().ribbon; put({ ribbon: v, ...(v === 'none' ? { bow: 'none' } : was === 'none' ? { bow: 'classic' } : {}) }); }, 'pills'), bow: () => choice('Bow', [['classic', 'Classic'], ['full', 'Big and full'], ['curls', 'Curls'], ['none', 'No bow']], d().bow, (v) => put({ bow: v }), 'pills'), extra: () => choice('Extra', [['none', 'Nothing'], ['holly', 'Holly'], ['cane', 'Candy cane'], ['cinnamon', 'Cinnamon'], ['bell', 'Bells'], ['star', 'Star']], d().topper, (v) => put({ topper: v }), 'pills') }[tab]());
    world.on.finish = done; world.on.progress = () => { say(); preview(false); };
    show('wrap', { body: [head('Tie it up', back, 5), choice('Ribbon options', [['ribbon', 'Ribbon'], ['bow', 'Bow'], ['extra', 'Finishing touch']], tab, (v) => { tab = v; draw(); size(); }, 'tabs'), rail, choice('Ribbon colour', RIBBONS.map(([c, t]) => [c, t, h('i.duo', { style: `background:${c}` })]), d().ribbonColor, (c) => put({ ribbonColor: c }), 'rail.colours'), act] }); draw(); arrange();
  },
  6(back) {
    world.to({ lid: 1, wrap: 1, ribbon: 1, bow: 1, tag: 1, item: 0 }); world.look('stage'); world.setMode('spin'); say(); let t; const bot = trap();
    const from = field('From', 'from', { maxlength: '30', placeholder: 'Your name', autocomplete: 'given-name', enterkeyhint: 'done', oninput: (e) => { draft.from = e.target.value; clearTimeout(t); t = setTimeout(() => world.work && world.work.setNames(tree.name, draft.from.trim()), 180); } }, 'Everyone who visits the tree can see this name.'); from.querySelector('input').value = draft.from;
    const email = cfg.emails ? field(cfg.needEmail ? 'Your email' : 'Your email (optional)', 'email', { type: 'email', inputmode: 'email', autocomplete: 'email', placeholder: 'you@example.com', value: draft.email, oninput: (e) => { draft.email = e.target.value; } }, 'Only to confirm your gift was sent. Nobody at the tree sees it.') : null;
    const send = btn('Put it under the tree', (e) => guard(e.currentTarget, async () => {
      if (!draft.from.trim()) throw Object.assign(new Error('Sign the tag so they know who it is from.'), { code: 'from' }); const r = await api.give(tree.slug, { from: draft.from, email: cfg.emails ? draft.email.trim() : '', item: draft.item, title: draft.item === 'custom' ? draft.title : '', photo: draft.item === 'custom' && draft.photo && cfg.photos ? draft.photo.data : '', opens: draft.opens, tz: tz(), message: draft.message, design: draft.design, website: bot.value });
      const mailed = cfg.emails && draft.email.trim(); try { localStorage.setItem('tw_from', draft.from.trim()); localStorage.setItem('tw_email', draft.email.trim()); } catch (x) { /* private mode */ } mine.keep(r.gift.id, r.undo); draft = null; wrapping = 0; if (document.activeElement) document.activeElement.blur(); show('busy', { sheet: false, body: [] }); tree.gifts.push(r.gift); await world.place(r.gift, 0, tree.name); if (history.state && history.state.wrap) history.replaceState({ t: 1 }, ''); sent(r.gift, mailed);
    }));
    show('wrap', { body: [head('Sign the tag', back, 6), h('div.scroll', from, email), bot, choice('Tag', [['classic', 'Luggage tag'], ['round', 'Round'], ['star', 'Seal']], draft.design.tag, (v) => { swap({ tag: v }); }, 'pills'), h('div.actions', send)] });
  },
};
// ── Wrapping it yourself: a swipe per fold, then tape ──
const FOLDS = { box: ['Swipe to bring the front up', 'Swipe to fold the back over', 'Swipe to tuck in the ends'], round: ['Swipe to roll the paper round', 'Swipe to pleat the top down'] };
const FAST = ['Wow, no hesitation.', 'Somebody has done this before.', 'Speed wrapping. Respect.'], SLOW = ['Nice and crisp.', 'Look at that edge.', 'Your granny would be proud.'];
const TAPES = ['That’ll stick.', 'One more, just in case.', 'Very secure.', 'They’re going to need scissors.', 'OK, that is a lot of tape.', 'It’s mostly tape now.', 'Is there still a gift in there?', 'That’s the whole roll.'];
function handWrap() {
  const cues = FOLDS[draft.design.shape === 'round' ? 'round' : 'box'], line = h('p.hint.heard', { 'aria-live': 'polite' }, 'Your folds, your tape. They’ll see you did it.'), act = h('div.actions'), dots = h('div.folds', { 'aria-hidden': 'true' }, [...cues, 'tape'].map(() => h('i')));
  const step = (n) => [...dots.children].forEach((d, i) => d.classList.toggle('on', i < n)); preview(false); world.on.progress = null; swap({ hand: 1, tape: [] }); world.clearRoll(true);
  const cancel = () => { swap({ hand: 0, tape: [] }); wrapStep(4); }, count = () => draft.design.tape.length;
  const buttons = () => act.replaceChildren(btn('Do this fold for me', () => { say(); world.foldNext(); }, 'quiet'));
  const taping = () => { step(cues.length); say('Tap the gift to stick tape on it'); const ok = btn('That’ll hold', () => { draft.wrapped = true; draft.tied = false; play('thud'); wrapStep(5); }); ok.disabled = !count(); act.replaceChildren(ok, btn(count() ? 'More tape' : 'Stick some tape', () => tape([1, Math.round((Math.random() - 0.5) * 130), Math.round((Math.random() - 0.3) * 110), Math.round((Math.random() - 0.5) * 60)]), 'quiet')); act.lastChild.disabled = count() >= 8; size(); };
  const tape = (t) => { if (count() >= 8) { line.textContent = TAPES[7]; return; } draft.design = { ...draft.design, tape: [...draft.design.tape, t] }; world.work.design = draft.design; world.stick(t); step(cues.length + 1); line.textContent = TAPES[count() - 1]; taping(); step(cues.length + 1); };
  world.on.tape = tape;
  world.on.fold = (n, ms, last) => { step(n); const set = ms && ms < 420 ? FAST : SLOW; line.textContent = last ? 'Now hold it there and tape it down.' : set[(n + draft.item.length) % 3]; if (!last) { say(cues[n]); return; } act.replaceChildren(); say(); setTimeout(() => { if (wrapping === 4 && draft.design.hand && !draft.wrapped) { world.setMode('tape'); taping(); } }, 420); };
  show('wrap', { body: [head('Wrap it yourself', cancel, 4), line, dots, act] }); buttons(); say(cues[0]);
}
function sent(g, email) {
  world.setPile(pile(), tree.name); world.look('tree'); world.setMode('tree');
  show('sent', { sheet: false, head: [h('h1', 'It’s under the tree'), h('p', `${tree.name} can open it ${locked(g) ? `at ${MORNING}` : 'right away'}.${email ? ` We’re emailing a confirmation to ${email}.` : ''}`)], body: [h('div.actions', btn('Put up my own tree', () => create()), btn('Wrap another', () => wrapStep(1), 'quiet')), btn(`Back to ${poss(tree.name)} tree`, () => treeScreen(), 'link')] });
}

// ── Sharing ──
const shareText = () => (tree.owner ? 'It’s the thought that counts. Leave a gift under my Christmas tree' : `It’s the thought that counts. Leave a gift under ${poss(tree.name)} Christmas tree`);
/** The row of ornaments: one per place to share. */
function sharing() {
  const url = tree.url, text = shareText(), away = (u) => window.open(u, '_blank', 'noopener');
  const ball = (kind, ic, label, fn) => h('button.ball.b-' + kind, { type: 'button', onclick: (e) => { api.count('share'); play('tap'); fn(e); } }, h('i', icon(ic)), h('span', label));
  return h('div.balls', { role: 'group', 'aria-label': 'Share' },
    ball('wa', 'wa', 'WhatsApp', () => away('https://wa.me/?text=' + encodeURIComponent(`${text}: ${url}`))),
    ball('fb', 'fb', 'Facebook', () => away('https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(url))),
    ball('ig', 'ig', 'Instagram', (e) => guard(e.currentTarget, instagram)),
    ball('copy', 'link', 'Copy link', () => copy(url, 'Link copied.')),
    ball('mail', 'mail', 'Email', () => { location.href = `mailto:?subject=${encodeURIComponent(`${poss(tree.name)} Christmas tree`)}&body=${encodeURIComponent(`${text}:\n${url}`)}`; }),
    navigator.share ? ball('more', 'share', 'More', () => navigator.share({ title: `${poss(tree.name)} tree`, text, url }).catch(() => {})) : ball('more', 'image', 'Picture', (e) => guard(e.currentTarget, () => story(true))));
}
/** Instagram takes pictures, not links: hand it the story picture, with the link ready to paste. */
async function instagram() { try { await navigator.clipboard.writeText(tree.url); toast('Link copied. In Instagram, add it with the Link sticker.'); } catch (e) { /* the address is on the picture too */ } await story(); }
function share(back = () => treeScreen()) {
  world.look('tree'); show('share', { body: [head(tree.owner ? 'Share your tree' : 'Share this tree', back), sharing(), h('p.url', tree.url.replace(/^https?:\/\//, ''))] });
}
async function story(save) {
  await document.fonts.load('800 90px TreeSerif').catch(() => {}); const W = 1080, H = 1920, cv = world.photo(W, H, { top: 470, bottom: 470, right: 0 }); if (!cv) throw new Error('This phone cannot make the picture. Copy the link instead.');
  const c = cv.getContext('2d'), light = tree.style.room === 'snowday'; c.textAlign = 'center'; c.fillStyle = light ? '#17352a' : '#f7efdc'; let px = 104; const title = `${poss(tree.name)} tree`; do { c.font = `800 ${px}px TreeSerif, Georgia, serif`; px -= 4; } while (c.measureText(title).width > W - 140 && px > 40); c.fillText(title, W / 2, 330); c.font = '600 46px TreeSans, sans-serif'; c.fillText('It’s the thought that counts', W / 2, 410);
  c.font = '600 42px TreeSans, sans-serif'; const u = tree.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), w = Math.min(W - 100, c.measureText(u).width + 90); c.fillStyle = '#a01d26'; c.beginPath(); c.roundRect ? c.roundRect((W - w) / 2, 1560, w, 104, 52) : c.rect((W - w) / 2, 1560, w, 104); c.fill(); c.fillStyle = '#fff8ea'; c.fillText(u, W / 2, 1627, W - 140);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.92)), file = new File([blob], 'my-christmas-tree.jpg', { type: 'image/jpeg' });
  if (!save && navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = h('a', { href: URL.createObjectURL(blob), download: file.name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); toast('Picture saved. The link is copied too: add it when you post.');
}

// ── Menu ──
function menu() {
  const from = screen, back = () => (from === 'home' || !tree ? home() : treeScreen()), row = (ic, t, fn) => h('li', h('button', { type: 'button', onclick: fn }, icon(ic), h('span', t))), o = tree && tree.owner, others = Object.entries(mine.trees()).filter(([s]) => !tree || s !== tree.slug);
  show('menu', { body: [head('Menu', back), h('ul.menu.scroll',
    o ? [row('brush', 'Change my tree', edit), row('key', 'Copy my private link', () => copy(privateLink(tree.slug, mine.key(tree.slug)), 'Private link copied. Keep it to yourself.'))] : null,
    tree && !o ? row('share', 'Share this tree', () => share()) : null,
    others.map(([s, t]) => row('gift', `Go to ${poss(t.name)} tree`, () => go(s))), row('gift', 'Put up a new tree', () => create()), row('chat', 'How it works', help),
    tree && !o ? row('flag', 'Report this tree', async () => { try { await api.report(tree.slug); toast('Thank you. We will take a look.'); back(); } catch (e) { toast(e.message); } }) : null,
    o ? row('bin', 'Take my tree down', () => show('menu', { body: [head('Take your tree down?', back), h('p', 'The tree, every gift and every note will be erased. This cannot be undone.'), h('div.actions', btn('Take it down', (e) => guard(e.currentTarget, async () => { await api.remove(tree.slug); mine.forget(tree.slug); history.pushState({}, '', cfg.home); home(); toast('Your tree has been taken down.'); })), btn('Keep it up', back, 'quiet'))] })) : null),
    h('p.fine', 'Made by ', h('a', { href: cfg.studio }, 'Tweller Studios'), cfg.cta && cfg.cta.text ? [' · ', h('a', { href: cfg.cta.url }, cfg.cta.text)] : null)] });
}
function help() {
  const q = (t, a) => h('details', h('summary', t), h('p', a));
  show('help', { body: [head('How it works', menuBack), h('div.scroll', q('What is this?', 'You put up a tree and share its link. Anyone with the link can wrap a virtual gift and leave it underneath, with a note inside. Nothing arrives in the post. It’s the thought that counts.'), q('Who can read the notes?', 'Only the person whose tree it is, once they open the gift. The same goes for pictures. Everyone else sees the wrapping and the name on the tag.'), q('What does Tweller Studios see?', 'Names, email addresses, and how many trees and gifts there are. Not your notes or pictures.'), q('When do gifts open?', `The person giving it chooses: right away, or ${MORNING}. Until then you can shake it.`), q('How do I open my tree on another phone?', 'Use your private link. It is in our emails to you, and in the menu on the phone where you made the tree. If you lose it, we cannot recover it.'), q('Can I take a gift back?', 'Yes, for a day, from the phone you left it on. Tap your gift under the tree.'), q('Does it cost anything?', 'No. There is no account either.'))] });
}
const menuBack = () => { screen = tree ? 'tree' : 'home'; menu(); };
function edit() {
  const style = { ...tree.style }, greeting = field('A line for your visitors', 'greeting', { maxlength: '140', value: tree.greeting }), name = field('Name on the tree', 'name', { maxlength: '40', value: tree.name });
  show('edit', { body: [head('Change my tree', () => { dress(tree.style); treeScreen(); }), h('div.scroll', dresser(style), name, greeting), h('div.actions', btn('Save', (e) => guard(e.currentTarget, async () => { take(await api.update(tree.slug, { style, name: name.querySelector('input').value, greeting: greeting.querySelector('input').value })); treeScreen(); toast('Saved.'); })))] });
}

// ── Start ──
addEventListener('popstate', () => { if (quiet) { quiet = false; return; } if (screen === 'create') { undress(); return; } if (wrapping) { if (wrapping > 1) { history.pushState({ wrap: 1, t: 1 }, ''); wrapStep(wrapping - 1); } else { wrapping = 0; preview(false); world.end(); treeScreen(); } return; } if (screen === 'busy') return; world.end(); route(); });
const slugNow = () => { const m = location.search.match(/tweller_tree=([a-z0-9-]+)/i); if (m) return m[1] === 'new' ? '' : m[1]; const base = new URL(cfg.home, location.href).pathname; return location.pathname.toLowerCase().startsWith(base) ? location.pathname.slice(base.length).replace(/\/.*$/, '').toLowerCase() : ''; };
async function route() {
  const slug = slugNow(), hash = new URLSearchParams(location.hash.slice(1)); if (!slug) return home();
  if (hash.get('key') && /^[a-z0-9]{32}$/.test(hash.get('key'))) mine.save(slug, hash.get('key'), 'my');
  const mute = hash.get('mute'); if (location.hash) history.replaceState(history.state, '', location.pathname + location.search);   // keep the key out of copied links and screenshots
  await go(slug, false); if (tree && !tree.owner && mine.key(slug)) { mine.forget(slug); toast('That private link does not match this tree.'); }
  if (mute && tree) show('mute', { body: [head('Stop emails about this tree?', () => treeScreen()), h('p', 'Your address will be erased. The tree and its gifts stay.'), h('div.actions', btn('Stop emails', (e) => guard(e.currentTarget, async () => { await api.mute(tree.slug, mute); treeScreen(); toast('Done. No more emails.'); })), btn('Keep them', () => treeScreen(), 'quiet'))] });
}
function start() {
  try { world = new World($('scene')); } catch (e) { world = flat; app.classList.add('flat'); toast('This browser cannot show 3D, but you can still leave gifts.'); }
  world.on.pick = (id) => { if (screen === 'tree' && tree) gift(id); else if (screen === 'home') world.hop(id); }; world.on.ready = () => $('loading').classList.add('done'); if (world === flat) $('loading').classList.add('done');
  $('scene').addEventListener('webglcontextlost', (e) => e.preventDefault()); chrome(); dress(DEFAULT_STYLE);
  if (window.visualViewport) { const vv = visualViewport, fit = () => { document.documentElement.style.setProperty('--kb', Math.max(0, innerHeight - vv.height - vv.offsetTop) + 'px'); }; vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && screen === 'tree' && tree && !busy) refresh().then(() => screen === 'tree' && treeScreen(false)).catch(() => {}); }); route();
}
// Tags are drawn onto the 3D cards, so their lettering has to be here first.
Promise.race([Promise.all([document.fonts.load('italic 500 40px TreeItalic'), document.fonts.load('800 40px TreeSerif')]).catch(() => {}), new Promise((r) => setTimeout(r, 1800))]).then(start);
if (/[?&]treedebug/.test(location.search)) window.__tree = () => ({ world, tree, draft });
