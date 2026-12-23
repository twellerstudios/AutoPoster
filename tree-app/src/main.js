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

const ITEMS = { teddy: ['Teddy bear', 'a teddy bear'], blackcake: ['Black cake', 'a black cake'], sorrel: ['Sorrel', 'a bottle of sorrel'], pastelle: ['Pastelles', 'pastelles'], cuatro: ['Cuatro', 'a cuatro for parang'], maracas: ['Maracas', 'a pair of maracas'], ring: ['Ring', 'a ring'], camera: ['Camera', 'a camera'], frame: ['Family photo', 'a family photo'], plane: ['Trip', 'a trip together'], star: ['Lucky star', 'a lucky star'], heart: ['All my love', 'all my love'], scarf: ['Scarf', 'a warm scarf'], book: ['Good book', 'a good book'], mug: ['Cocoa', 'a mug of cocoa'], car: ['Toy car', 'a toy car'] };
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
async function guard(button, fn) { if (busy) return; busy = true; button && button.setAttribute('aria-busy', 'true'); unerror(); try { return await fn(); } catch (e) { const f = { name: 'name', email: 'email', from: 'from' }[e.code]; error(f, e.message); } finally { busy = false; button && button.removeAttribute('aria-busy'); } }
const field = (label, name, props, note) => h('label.field', h('span', label), h(props.rows ? 'textarea' : 'input', { name, autocomplete: 'off', ...props }), note ? h('small', note) : null);
const trap = () => h('input.trap', { name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });

function chrome() {
  const snd = h('button.round', { type: 'button', 'aria-label': 'Sound', 'aria-pressed': String(soundOn()), onclick: () => { const on = toggleSound(); snd.setAttribute('aria-pressed', String(on)); snd.replaceChildren(icon(on ? 'sound' : 'mute')); } }, icon(soundOn() ? 'sound' : 'mute'));
  top.replaceChildren(h('a.word', { href: cfg.home }, 'Under the Tree'), h('span.gap'), snd, h('button.round.more', { type: 'button', 'aria-label': 'Menu', onclick: () => { if (!busy) menu(); } }, icon('menu')));
}

// ── Time ──
const now = () => Math.floor(Date.now() / 1000) + skew, sealed = () => tree && tree.openAt > now();
function until() { const s = tree.openAt - now(), d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.max(1, Math.floor((s % 3600) / 60)); return d ? `${plural(d, 'day', 'days')}${hr ? ` and ${plural(hr, 'hour', 'hours')}` : ''}` : hr ? `${plural(hr, 'hour', 'hours')} and ${plural(m, 'minute', 'minutes')}` : plural(m, 'minute', 'minutes'); }
let wasSealed = false; setInterval(() => { if (screen !== 'tree') return; const s = sealed(); if (s || wasSealed !== s) treeScreen(false); }, 20000);

// ── Loading a tree ──
const SAMPLE = [['cube', 1, 'plain', 'satin', 0, 'cross', 0, 'classic', 'none'], ['tall', 0, 'trees', 'matte', 1, 'cross', 2, 'curls', 'none'], ['flat', 1, 'stars', 'matte', 2, 'twine', 9, 'none', 'holly'], ['round', 1, 'hibiscus', 'matte', 5, 'band', 1, 'none', 'none'], ['long', 0, 'candy', 'satin', 2, 'corner', 3, 'classic', 'none'], ['cube', 2, 'dots', 'foil', 3, 'cross', 1, 'full', 'none'], ['tall', 1, 'plain', 'kraft', 10, 'twine', 9, 'none', 'cinnamon'], ['cube', 0, 'snow', 'matte', 4, 'cross', 6, 'classic', 'none'], ['flat', 0, 'check', 'matte', 0, 'cross', 0, 'classic', 'bell']]
  .map(([shape, sz, pattern, finish, c, ribbon, r, bow, topper], i) => ({ id: 'sample' + i, from: ['Granny', 'Kern', 'Aunty Pat', 'Maya', 'The twins', 'Uncle Dev', 'Josh', 'Renee', 'Mum'][i], design: { shape, size: sz, pattern, finish, paper: COLOURS[c][0], ink: COLOURS[c][1], ribbon, ribbonColor: RIBBONS[r][0], bow, topper, tag: 'classic' } }));
const order = (g) => [...g].sort((a, b) => (a.opened - b.opened) || (g.indexOf(b) - g.indexOf(a)));
const pile = () => order(tree.gifts).slice(0, PILE);
function dress(style) { world.setStyle(style); document.body.dataset.room = style.room; }
function take(t) { tree = t; skew = t.now - Math.floor(Date.now() / 1000); dress(t.style); world.setPile(pile(), t.name); if (t.owner) mine.save(t.slug, mine.key(t.slug), t.name); }
async function load(slug) { const t = await api.view(slug); take(t); }

// ── Home ──
function home() {
  tree = null; wrapping = 0; say(); world.look('tree'); world.setMode('tree'); dress(DEFAULT_STYLE); world.setPile(SAMPLE, ''); const saved = Object.entries(mine.trees()).sort((a, b) => b[1].t - a[1].t);
  show('home', { sheet: false, head: [h('h1', 'Put up a tree. Let your people fill it.'), h('p', 'Family and friends wrap you a gift with a note inside. You open them on Christmas morning.')], body: [h('div.actions', btn('Put up my tree', create), saved[0] ? btn(`Go to ${poss(saved[0][1].name)} tree`, () => go(saved[0][0]), 'quiet') : null), h('p.fine', 'Free. No account needed.')] });
}
async function go(slug, push = true) { if (push) history.pushState({}, '', cfg.home.includes('?') ? cfg.home.replace(/tweller_tree=[^&]*/, 'tweller_tree=' + slug) : cfg.home + slug + '/'); try { await load(slug); treeScreen(); } catch (e) { e.code === 'not_found' ? gone(slug) : retry(e.message, () => go(slug, false)); } }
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
  const style = { ...DEFAULT_STYLE }, form = {}; world.setPile([], ''); world.look('tree'); let opens = 'christmas';
  const name = field('Whose tree is it?', 'name', { maxlength: '40', placeholder: 'Your name, or the family’s', autocomplete: 'name', enterkeyhint: 'done' }); form.trap = trap();
  const next = btn('Next', (e) => { const v = name.querySelector('input').value.trim(); unerror(); if (!v) return error('name', 'Whose tree is it? Add a name first.'); form.name = v; play('tap'); details(e); });
  function details() {
    const greeting = field('A line for your visitors (optional)', 'greeting', { maxlength: '140', placeholder: 'Merry Christmas, leave something nice!', value: form.greeting || '' }), email = cfg.emails ? field('Email (optional)', 'email', { type: 'email', inputmode: 'email', autocomplete: 'email', placeholder: 'you@example.com', value: form.email || '' }, 'We send your private link, and tell you when gifts arrive. Nothing else.') : null;
    const go2 = btn('Put it up', (e) => guard(e.currentTarget, async () => { form.greeting = greeting.querySelector('input').value; form.email = email ? email.querySelector('input').value : ''; const r = await api.create({ name: form.name, greeting: form.greeting, email: form.email, style, opens, tz: tz(), website: form.trap.value }); form.stored = mine.save(r.slug, r.key, r.tree.name); history.replaceState({}, '', r.url); take(r.tree); play('chime'); world.look('tree'); world.burst(world.tree.position.clone().setY(3.4), ['#e2c27e', '#fff3cf', '#f7efdc'], 60, 1.4); made(r, !!form.email); }));
    world.look('tree'); show('create', { body: [head(`${poss(form.name)} tree`, () => first()), h('div.scroll', h('fieldset', h('legend', 'Gifts can be opened'), choice('Gifts can be opened', [['christmas', 'On Christmas morning'], ['anytime', 'Any time']], opens, (v) => { opens = v; }, 'pills')), greeting, email), h('div.actions', go2)] });
  }
  function first() { show('create', { body: [head('Dress your tree', () => { undress(); if (history.state && history.state.create) { quiet = true; history.back(); } }), name, form.trap, ...dresser(style), h('div.actions', next)] }); if (form.name) name.querySelector('input').value = form.name; }
  first();
}
const privateLink = (slug, key) => tree.url + '#key=' + key;
function made(r, emailed) {
  show('made', { body: [head(`${poss(tree.name)} tree is up`), h('p', 'Share the link so people can leave you gifts.'), h('div.actions', btn('Share my tree', () => share(() => made(r, emailed)), 'primary', 'share'), btn('Go to my tree', () => treeScreen(), 'quiet')), h('div.keep', icon('key'), h('p', h('b', 'Keep your private link. '), emailed ? 'We emailed it to you. ' : '', 'You need it to open your gifts on another phone or browser. We cannot recover it.'), btn('Copy it', () => copy(privateLink(r.slug, r.key), 'Private link copied. Save it somewhere safe.'), 'small'))] });
}
async function copy(text, done) { try { await navigator.clipboard.writeText(text); } catch (e) { const t = h('textarea', { style: 'position:fixed;opacity:0' }); t.value = text; document.body.append(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (x) { /* blocked */ } t.remove(); if (!ok) { prompt('Copy this link:', text); return; } } toast(done); }

// ── A tree ──
function treeScreen(move = true) {
  const n = tree.gifts.length, left = tree.gifts.filter((g) => !g.opened).length, s = (wasSealed = sealed()); wrapping = 0; say(); if (move) { world.look('tree'); world.setMode('tree'); }
  const when = s ? `They open in ${until()}.` : tree.owner ? (left ? `${left === n ? 'All' : left} ready to open.` : 'All opened.') : '';
  const line = n ? `${plural(n, 'gift', 'gifts')} under the tree. ${when}` : tree.owner ? 'Nothing under it yet. Share your link and the gifts will come.' : `Be the first to leave ${tree.name} a gift.`;
  const all = n ? btn('See all gifts', list, 'link') : null;
  const acts = tree.owner ? (!s && left ? [btn('Open a gift', () => gift(order(tree.gifts)[0].id), 'primary', 'gift'), btn('Share my tree', () => share(), 'quiet', 'share')] : [btn('Share my tree', () => share(), 'primary', 'share')]) : [tree.full ? null : btn(tree.name.length > 16 ? 'Wrap a gift' : `Wrap a gift for ${tree.name}`, () => wrapStep(1), 'primary', 'gift'), btn('Put up my own tree', () => create(), 'quiet')];
  show('tree', { sheet: false, head: [h('h1', `${poss(tree.name)} tree`), tree.greeting ? h('p.greet', tree.greeting) : null, h('p', tree.full && !tree.owner ? 'This tree is full to the brim.' : line)], body: [h('div.actions', acts), all] });
}
function swatch(d) { const c = patternCanvas(d, 96), r = h('i.sw', { style: `background-image:url(${c.toDataURL()})` }); if (d.ribbon !== 'none') r.append(h('b', { style: `background:${d.ribbonColor}` })); return r; }
function list() {
  world.look('tree'); show('list', { body: [head(plural(tree.gifts.length, 'gift', 'gifts'), () => treeScreen()), h('ul.gifts.scroll', order(tree.gifts).map((g) => h('li', h('button', { type: 'button', onclick: () => gift(g.id) }, swatch(g.design), h('span', `From ${g.from}`), g.opened ? h('small', 'Opened') : mine.gave(g.id) ? h('small', 'From you') : null))))] });
}
async function refresh() { await load(tree.slug); }

async function gift(id) {
  const g = tree.gifts.find((x) => x.id === id); if (!g || busy) return;
  const undo = mine.gave(id);
  if (!tree.owner) { world.hop(id); show('gift', { body: [head(`From ${g.from}`, () => treeScreen()), h('p', `Only ${tree.name} can open it${sealed() ? ', on Christmas morning' : ''}.`), h('div.actions', undo && !g.opened ? btn('Take my gift back', (e) => guard(e.currentTarget, async () => { await api.drop(tree.slug, id, undo); mine.ungive(id); await refresh(); treeScreen(); toast('Gift taken back.'); }), 'quiet') : null, btn('Wrap a gift', () => wrapStep(1)))] }); return; }
  const back = async () => { say(); show('busy', { sheet: false, body: [] }); await world.giveBack(); world.setPile(pile(), tree.name); treeScreen(); };
  const del = btn('Remove this gift', () => { show('gift', { body: [head('Remove this gift?', () => { gift(id); }), h('p', `The gift from ${g.from} will be gone for good, with its note.`), h('div.actions', btn('Remove it', (e) => guard(e.currentTarget, async () => { await api.drop(tree.slug, id); world.fetched = null; world.end(); await refresh(); treeScreen(); toast('Gift removed.'); })), btn('Keep it', back, 'quiet'))] }); }, 'link');
  if (g.opened) { world.showOpened(g, tree.name); return opened(g, back, del); }
  show('gift', { body: [head(`From ${g.from}`)] }); await world.fetch(g, tree.name); if (screen !== 'gift') return;
  if (sealed()) {
    world.setMode('shake'); say('Drag side to side to shake it'); const hint = h('p.hint', { 'aria-live': 'polite' }, 'It opens on Christmas morning. For now, give it a shake.'), rattle = () => { play(g.hint); hint.textContent = HINTS[g.hint] || HINTS.soft; hint.classList.add('heard'); say(); size(); };
    world.on.shake = rattle; const shakeIt = async () => { rattle(); const w = world.work; if (!w || !world.tweens) return; await world.tween(520, (t) => { w.rotation.z = Math.sin(t * 30) * 0.13 * (1 - t); }); };
    show('gift', { body: [head(`From ${g.from}`, back), hint, h('div.actions', btn('Shake it', shakeIt), btn('Put it back', back, 'quiet')), del] });
  } else {
    const tearOpen = async () => { if (busy) return; busy = true; say(); try { const r = await api.open(tree.slug, id); Object.assign(g, r.gift); show('busy', { sheet: false, body: [] }); await world.reveal(g.item); opened(g, back, del); } catch (e) { toast(e.message); world.to({ ribbon: 1, bow: 1, tag: 1, wrap: 1 }); world.setMode('unwrap'); } finally { busy = false; } };
    world.on.finish = tearOpen; world.setMode('unwrap'); say('Drag to pull the ribbon off'); show('gift', { body: [head(`From ${g.from}`, back), h('div.actions', btn('Tear it open', tearOpen), btn('Save it for later', back, 'quiet')), del] });
  }
}
function opened(g, back, del) {
  const next = order(tree.gifts).find((x) => !x.opened); if (!world.work) world.look('open');
  show('opened', { body: [h('div.scroll', head(`${g.from} gave you ${(ITEMS[g.item] || ['', 'a gift'])[1]}`), g.message ? h('blockquote', g.message) : h('p', 'No note this time, just the thought.')), h('div.actions', next ? btn('Open the next one', async () => { world.fetched = null; world.end(); world.setPile(pile(), tree.name); gift(next.id); }) : btn('Back to my tree', back), next ? btn('Back to my tree', back, 'quiet') : null), del] });
}

// ── Wrapping a gift, the way you would at the kitchen table ──
const thumb = (k) => { const i = CHOICES.items.indexOf(k); return h('i.thumb', { style: `background-position:${(i % 4) * 33.3333}% ${(i >> 2) * 33.3333}%` }); };
const fresh = () => { const c = COLOURS[0]; return { item: 'teddy', message: '', from: (() => { try { return localStorage.getItem('tw_from') || ''; } catch (e) { return ''; } })(), wrapped: false, tied: false, design: { shape: 'cube', size: 1, pattern: 'stars', finish: 'satin', paper: c[0], ink: c[1], ribbon: 'cross', ribbonColor: '#e2c27e', bow: 'classic', topper: 'none', tag: 'classic' } }; };
const leave = () => { wrapping = 0; preview(false); world.end(); world.look('tree'); treeScreen(); if (history.state && history.state.wrap) { quiet = true; history.back(); } };
const swap = (patch, keep = true) => { Object.assign(draft.design, patch); draft.design = { ...draft.design }; const g = world.work; if (g && keep) world.redesign(draft.design); play('tap'); };
// "How it will look": the finished gift, up in the corner until the real one matches it
const pic = h('canvas', { 'aria-hidden': 'true' }), soon = h('div.soon', { 'aria-hidden': 'true' }, pic, h('span', 'How it will look')); app.append(soon); let picAsk = 0;
function preview(on, tied) { cancelAnimationFrame(picAsk); soon.classList.toggle('on', !!on && world !== flat); if (on) picAsk = requestAnimationFrame(() => { if (draft && wrapping && world !== flat) world.preview(draft.design, pic, tied); }); }
const working = (text) => { const b = btn(text, null); b.disabled = true; return b; };
function wrapStep(n) {
  if (!wrapping) { draft = draft && draft.slug === tree.slug ? draft : { ...fresh(), slug: tree.slug }; if (!(history.state && history.state.wrap)) history.pushState({ wrap: 1, t: 1 }, ''); world.begin(draft.design, { to: tree.name, from: draft.from, item: draft.item }); }
  wrapping = n; unerror(); preview(false); world.clearRoll(); world.on.progress = null; world.on.finish = null; const back = () => (n > 1 ? wrapStep(n - 1) : leave());
  STEPS[n](back);
}
const STEPS = {
  1(back) {
    world.to({ lid: 0, wrap: -1, ribbon: 0, bow: 0, tag: 0, item: 1 }); world.look('open'); world.setMode('spin'); say();
    show('wrap', { body: [head(`Something for ${tree.name}`, back, 1), choice('What goes in the box', Object.entries(ITEMS).map(([k, [t]]) => [k, t, thumb(k)]), draft.item, (v) => { draft.item = v; world.work && world.work.setItem(v); play('tap'); }, 'rail.things'), h('div.actions', btn('Put it in the box', () => { play('thud'); wrapStep(2); }))] });
  },
  2(back) {
    world.to({ lid: 0, wrap: -1, ribbon: 0, bow: 0, tag: 0, item: 0 }); world.look('open'); world.setMode('spin'); say(); const count = h('small.count', `${draft.message.length}/500`);
    const note = h('label.field', h('span', 'Your note (optional)'), h('textarea', { name: 'message', rows: '3', maxlength: '500', placeholder: 'Say the thing you would write in the card.', oninput: (e) => { draft.message = e.target.value; count.textContent = `${draft.message.length}/500`; } })); note.querySelector('textarea').value = draft.message;
    show('wrap', { body: [head('Tuck in a note', back, 2), note, h('div.under', h('small', `Only ${tree.name} will read it.`), count), h('div.actions', btn('Close the box', () => { play('thud'); wrapStep(3); }))] });
  },
  3(back) {
    draft.wrapped = draft.tied = false; world.to({ lid: 1, wrap: -1, ribbon: 0, bow: 0, tag: 0, item: 0 }); world.look('stage'); world.setMode('spin'); say(); const redo = (p) => { swap(p); world.look('stage'); };
    show('wrap', { body: [head('Pick a box', back, 3), choice('Shape', [['cube', 'Cube', icon('cube')], ['flat', 'Flat', icon('flat')], ['tall', 'Tall', icon('tall')], ['long', 'Long', icon('long')], ['round', 'Hat box', icon('round')]], draft.design.shape, (shape) => redo({ shape }), 'grid5'), choice('Size', [[0, 'Small'], [1, 'Medium'], [2, 'Big']], draft.design.size, (sz) => redo({ size: Number(sz) }), 'tabs'), h('div.actions', btn('Get the paper', () => { play('paper'); wrapStep(4); }))] });
  },
  4(back) {
    const d = () => draft.design, act = h('div.actions'), rail = h('div.slot');
    const arrange = () => { if (draft.wrapped) { world.to({ lid: 1, wrap: 1, ribbon: 0, bow: 0, tag: 0, item: 0 }); preview(false); world.clearRoll(); world.look('stage'); world.setMode('spin'); say(); act.replaceChildren(btn('Get the ribbon', () => wrapStep(5))); } else { world.to({ lid: 1, wrap: 0, ribbon: 0, bow: 0, tag: 0, item: 0 }); if (world.work && world.work.v.wrap < 0) world.work.v.wrap = 0; world.roll(true); world.look('sheet'); world.setMode('wrap'); world.unroll(); preview(true, false); say('Drag to fold the paper'); act.replaceChildren(btn('Wrap it for me', () => { going = true; say(); preview(false); act.replaceChildren(working('Wrapping it…')); world.auto('wrap').then((ok) => ok !== false && done()); })); } size(); };
    let going = false; const change = (p) => { swap(p); if (draft.wrapped) return; preview(true, false); if (!going) world.roll(true); };
    const done = () => { if (wrapping !== 4 || draft.wrapped) return; draft.wrapped = true; play('thud'); arrange(); };
    const pats = () => rail.replaceChildren(choice('Pattern', PATTERNS.map(([v, t]) => [v, t, h('i.paper', { style: `background-image:url(${patternCanvas({ ...d(), pattern: v }, 96).toDataURL()})` })]), d().pattern, (v) => change({ pattern: v }), 'rail.papers'));
    const fin = () => rail.replaceChildren(choice('Finish', [['matte', 'Matte'], ['satin', 'Satin'], ['foil', 'Foil'], ['kraft', 'Recycled']], d().finish, (v) => change({ finish: v }), 'pills'));
    const own = () => { const pick = (k, t) => h('label.own', h('input', { type: 'color', value: d()[k], onchange: (e) => change({ [k]: e.target.value }) }), h('span', t)); rail.replaceChildren(h('div.owns', pick('paper', 'Paper'), pick('ink', 'Print'))); };
    let tab = 'pattern'; const draw = () => ({ pattern: pats, finish: fin, own }[tab]()), cols = choice('Paper colour', COLOURS.map(([p, i, t]) => [p, t, h('i.duo', { style: `background:linear-gradient(135deg,${p} 62%,${i} 62%)` })]), d().paper, (p) => { const c = COLOURS.find((x) => x[0] === p); change({ paper: c[0], ink: c[1] }); draw(); }, 'rail.colours');
    world.on.finish = done; world.on.progress = () => { say(); preview(false); };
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
    const send = btn('Put it under the tree', (e) => guard(e.currentTarget, async () => {
      if (!draft.from.trim()) throw Object.assign(new Error('Sign the tag so they know who it is from.'), { code: 'from' }); const r = await api.give(tree.slug, { from: draft.from, item: draft.item, message: draft.message, design: draft.design, website: bot.value });
      try { localStorage.setItem('tw_from', draft.from.trim()); } catch (x) { /* private mode */ } mine.keep(r.gift.id, r.undo); draft = null; wrapping = 0; if (document.activeElement) document.activeElement.blur(); show('busy', { sheet: false, body: [] }); tree.gifts.push(r.gift); await world.place(r.gift, 0, tree.name); if (history.state && history.state.wrap) history.replaceState({ t: 1 }, ''); sent(r.gift);
    }));
    show('wrap', { body: [head('Sign the tag', back, 6), from, bot, choice('Tag', [['classic', 'Luggage tag'], ['round', 'Round'], ['star', 'Seal']], draft.design.tag, (v) => { swap({ tag: v }); }, 'pills'), h('div.actions', send)] });
  },
};
function sent(g) {
  world.setPile(pile(), tree.name); world.look('tree'); world.setMode('tree');
  show('sent', { sheet: false, head: [h('h1', 'It’s under the tree'), h('p', `${tree.name} will open it ${sealed() ? 'on Christmas morning' : 'soon'}. Now put up yours, and see what they leave you.`)], body: [h('div.actions', btn('Put up my own tree', () => create()), btn('Wrap another', () => wrapStep(1), 'quiet')), btn(`Back to ${poss(tree.name)} tree`, () => treeScreen(), 'link')] });
}

// ── Sharing ──
function share(back = () => treeScreen()) {
  const url = tree.url, text = `Leave a gift under ${tree.owner ? 'my' : poss(tree.name)} Christmas tree`; world.look('tree');
  show('share', { body: [head(tree.owner ? 'Share your tree' : 'Share this tree', back), h('p.url', url.replace(/^https?:\/\//, '')), h('div.actions.two', btn('WhatsApp', () => window.open('https://wa.me/?text=' + encodeURIComponent(`${text}: ${url}`), '_blank', 'noopener'), 'primary', 'chat'), btn('Copy link', () => copy(url, 'Link copied.'), 'quiet', 'link'), btn('Story picture', (e) => guard(e.currentTarget, story), 'quiet', 'image'), navigator.share ? btn('More', () => navigator.share({ title: `${poss(tree.name)} tree`, text, url }).catch(() => {}), 'quiet', 'share') : null)] });
}
async function story() {
  await document.fonts.load('800 90px TreeSerif').catch(() => {}); const W = 1080, H = 1920, cv = world.photo(W, H, { top: 470, bottom: 470, right: 0 }); if (!cv) throw new Error('This phone cannot make the picture. Copy the link instead.');
  const c = cv.getContext('2d'), light = tree.style.room === 'snowday'; c.textAlign = 'center'; c.fillStyle = light ? '#17352a' : '#f7efdc'; let px = 104; const title = `${poss(tree.name)} tree`; do { c.font = `800 ${px}px TreeSerif, Georgia, serif`; px -= 4; } while (c.measureText(title).width > W - 140 && px > 40); c.fillText(title, W / 2, 330); c.font = '600 46px TreeSans, sans-serif'; c.fillText('Leave me a gift for Christmas morning', W / 2, 410);
  c.font = '600 42px TreeSans, sans-serif'; const u = tree.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), w = Math.min(W - 100, c.measureText(u).width + 90); c.fillStyle = '#a01d26'; c.beginPath(); c.roundRect ? c.roundRect((W - w) / 2, 1560, w, 104, 52) : c.rect((W - w) / 2, 1560, w, 104); c.fill(); c.fillStyle = '#fff8ea'; c.fillText(u, W / 2, 1627, W - 140);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.92)), file = new File([blob], 'my-christmas-tree.jpg', { type: 'image/jpeg' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = h('a', { href: URL.createObjectURL(blob), download: file.name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); toast('Picture saved. Add your link when you post it.');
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
  show('help', { body: [head('How it works', menuBack), h('div.scroll', q('What is this?', 'You put up a tree and share its link. Anyone with the link can wrap a gift and leave it underneath, with a note inside.'), q('Who can read the notes?', 'Only the person whose tree it is, once they open the gift. Everyone else sees the wrapping and the name on the tag.'), q('When do gifts open?', 'Midnight on Christmas morning where you live, or any time if you chose that. Until then you can shake them.'), q('How do I open my tree on another phone?', 'Use your private link. It is in the menu on the phone where you made the tree, and in your email if you gave one. If you lose it, we cannot recover it.'), q('Can I take a gift back?', 'Yes, for a day, from the phone you left it on. Tap your gift under the tree.'), q('Does it cost anything?', 'No. There is no account either.'))] });
}
const menuBack = () => { screen = tree ? 'tree' : 'home'; menu(); };
function edit() {
  const style = { ...tree.style }; let opens = tree.openAt ? 'christmas' : 'anytime'; const was = opens, greeting = field('A line for your visitors', 'greeting', { maxlength: '140', value: tree.greeting }), name = field('Name on the tree', 'name', { maxlength: '40', value: tree.name });
  show('edit', { body: [head('Change my tree', () => { dress(tree.style); treeScreen(); }), h('div.scroll', dresser(style), name, greeting, h('fieldset', h('legend', 'Gifts can be opened'), choice('Gifts can be opened', [['christmas', 'On Christmas morning'], ['anytime', 'Any time']], opens, (v) => { opens = v; }, 'pills'))), h('div.actions', btn('Save', (e) => guard(e.currentTarget, async () => { take(await api.update(tree.slug, { style, name: name.querySelector('input').value, greeting: greeting.querySelector('input').value, ...(opens !== was ? { opens, tz: tz() } : {}) })); treeScreen(); toast('Saved.'); })))] });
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
