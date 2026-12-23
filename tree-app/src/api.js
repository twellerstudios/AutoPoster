const cfg = window.TWELLER_TREE || {};
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch (e) { return {}; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };

// Keys live only on this phone. `memory` covers private windows that refuse storage.
const memory = { trees: read('tw_trees'), gifts: read('tw_gifts') };
export const mine = {
  trees: () => memory.trees, key: (slug) => (memory.trees[slug] || {}).key || '',
  save(slug, key, name) { memory.trees[slug] = { key, name, t: Date.now() }; return write('tw_trees', memory.trees); },
  forget(slug) { delete memory.trees[slug]; write('tw_trees', memory.trees); },
  gave: (id) => memory.gifts[id] || '', keep(id, undo) { memory.gifts[id] = undo; write('tw_gifts', memory.gifts); }, ungive(id) { delete memory.gifts[id]; write('tw_gifts', memory.gifts); },
};

async function call(method, path, body, headers = {}, wait = 20000) {
  let r; const stop = new AbortController(), timer = setTimeout(() => stop.abort(), wait);
  try { r = await fetch(cfg.rest + path, { method, cache: 'no-store', credentials: 'omit', signal: stop.signal, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) { throw Object.assign(new Error('No connection. Check your internet and try again.'), { code: 'offline' }); } finally { clearTimeout(timer); }
  let d = null; try { d = await r.json(); } catch (e) { /* not JSON */ }
  if (!r.ok || !d) throw Object.assign(new Error((d && d.message) || 'Something went wrong. Please try again.'), { code: (d && d.code) || r.status });
  return d;
}
const key = (slug) => (mine.key(slug) ? { 'X-Tree-Key': mine.key(slug) } : {});
export const api = {
  create: (b) => call('POST', '/trees', b), view: (s) => call('GET', '/trees/' + s, null, key(s)), update: (s, b) => call('POST', '/trees/' + s, b, key(s)), remove: (s) => call('DELETE', '/trees/' + s, null, key(s)),
  give: (s, b) => call('POST', `/trees/${s}/gifts`, b, {}, b.photo ? 90000 : 30000), open: (s, id) => call('POST', `/trees/${s}/gifts/${id}/open`, {}, key(s)), drop: (s, id, undo) => call('DELETE', `/trees/${s}/gifts/${id}`, null, undo ? { 'X-Gift-Key': undo } : key(s)),
  /** The picture inside an opened gift, or null. */
  async photo(s, id) { try { const r = await fetch(`${cfg.rest}/trees/${s}/gifts/${id}/photo`, { cache: 'no-store', credentials: 'omit', headers: key(s) }); return r.ok ? await r.blob() : null; } catch (e) { return null; } },
  /** Visits, gifts started and links shared, for the studio's totals. Visits once per sitting. */
  count(what) { try { if (what === 'home' || what === 'tree') { if (sessionStorage.getItem('tw_c_' + what)) return; sessionStorage.setItem('tw_c_' + what, '1'); } } catch (e) { /* private mode */ } fetch(cfg.rest + '/trees-count', { method: 'POST', credentials: 'omit', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ what }) }).catch(() => {}); },
  report: (s) => call('POST', `/trees/${s}/report`, {}), mute: (s, token) => call('POST', `/trees/${s}/mute`, { token }),
};
export { cfg };
