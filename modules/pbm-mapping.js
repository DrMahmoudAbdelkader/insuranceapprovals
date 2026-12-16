/* Many-to-many item mapping tab. window.PBMMapping.render(el, {rest, rpc, toast, canMap}) */
(function (g) {
'use strict';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0640]/g,'').replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/\s+/g,' ').trim();
const STOP = new Set('mg mcg gm ml iu vial amp ampoule tab tablet cap capsule inj injection solution infusion for of and with'.split(' '));
const toks = s => new Set((norm(s).match(/\d+(?:\.\d+)?|[a-z\u0621-\u064a]{2,}/g) || []).filter(t => !STOP.has(t)));
const ST = { unmapped:'غير مربوط', mapped:'مربوط', ignored:'مُتجاهل' };
let api, root, rows = [], smc = new Map(), view = { st:'unmapped', pend:false, q:'', sort:'pend', dir:-1, page:0 };

async function all(path) { const out = []; for (let o = 0;; ) { const d = (await api.rest(`${path}&limit=1000&offset=${o}`)).data || []; if (!d.length) return out; out.push(...d); o += d.length; } }

async function load() {
  const [map, links, svc, pend] = await Promise.all([
    all('pbm_item_map?select=id,side,raw_text,status,canonical,label&order=id'),
    all('pbm_item_links?select=em_name,canonical&order=em_name,canonical'),
    all('service_items_backup?select=item_name&is_active=eq.true&order=id'),
    all('pending_decree_orders?select=id,items:pending_decree_items(service_item_name)&status=neq.completed&order=id')]);
  smc = new Map(); map.filter(m => m.side === 'smc' && m.canonical).forEach(m => { if (!smc.has(m.canonical)) smc.set(m.canonical, m.label || m.raw_text); });
  const by = new Map();
  const get = name => { const k = norm(name); if (!k) return null; let r = by.get(k); if (!r) by.set(k, r = { k, name, names:new Set(), links:new Set(), own:new Set(), ignored:false, orders:new Set() }); r.names.add(name); return r; };
  svc.forEach(s => get(s.item_name));
  pend.forEach(o => (o.items || []).forEach(i => { const r = get(i.service_item_name); if (r) r.orders.add(o.id); }));
  map.filter(m => m.side === 'em').forEach(m => { const r = get(m.raw_text); if (!r) return; if (m.status === 'ignored') r.ignored = true; else if (m.status !== 'pending' && m.canonical) r.own.add(m.canonical); });
  links.forEach(l => { const r = get(l.em_name); if (r) r.links.add(l.canonical); });
  rows = [...by.values()]; rows.forEach(r => { if (!r.links.size) r.links = r.own; r.pend = r.orders.size; });
  suggest();
}
const status = r => r.ignored ? 'ignored' : r.links.size ? 'mapped' : 'unmapped';

/* learns from saved links: a similar mapped name lends its targets; SMC label similarity is the fallback */
function suggest() {
  const df = new Map(), T = new Map(rows.map(r => [r, toks(r.name)]));
  T.forEach(s => s.forEach(t => df.set(t, (df.get(t) || 0) + 1)));
  const w = t => /^\d/.test(t) ? 0.5 : Math.log(1 + rows.length / (df.get(t) || 1));
  const sim = (a, b) => { let i = 0, u = 0; a.forEach(t => { u += w(t); if (b.has(t)) i += w(t); }); b.forEach(t => { if (!a.has(t)) u += w(t); }); return u ? i / u : 0; };
  const learned = rows.filter(r => status(r) === 'mapped').map(r => [T.get(r), r.links]);
  const labels = [...smc].map(([c, l]) => [c, toks(l)]);
  rows.forEach(r => {
    r.sug = []; if (status(r) === 'ignored') return;
    const score = new Map(), add = (c, s) => { if (!r.links.has(c) && smc.has(c) && s > (score.get(c) || 0)) score.set(c, s); };
    learned.forEach(([t, l]) => { const s = sim(T.get(r), t); if (s >= 0.4) l.forEach(c => add(c, s)); });
    if (status(r) === 'unmapped') labels.forEach(([c, t]) => { const s = sim(T.get(r), t); if (s >= 0.35) add(c, s * 0.9); });
    r.sug = [...score].sort((a, b) => b[1] - a[1]).slice(0, 3);
  });
}
const label = c => smc.get(c) || c;
function filtered() {
  const q = norm(view.q), val = r => view.sort === 'name' ? r.k : view.sort === 'n' ? r.links.size : r.pend;
  return rows.filter(r => (view.st === 'all' || status(r) === view.st) && (!view.pend || r.pend) && (!q || norm([r.name, ...[...r.links].map(label)].join(' ')).includes(q)))
    .sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * view.dir);
}
const payload = (r, action, canon) => ({ names:[...r.names], norm_key:r.k, action, canonicals:canon || [] });
async function save(list) {
  for (let i = 0; i < list.length; i += 200) await api.rpc('pbm_save_links', { p_rows: list.slice(i, i + 200) });
}
async function change(r, action, set) {
  try { await save([payload(r, action === 'set' && !set.size ? 'clear' : action, [...(set || [])])]); await load(); draw(); api.toast('تم الحفظ — شغّل «المطابقة» لتطبيقه', 'success'); }
  catch (e) { api.toast('تعذّر الحفظ: ' + e.message, 'error'); }
}

function exportX() {
  const out = [];
  filtered().forEach(r => (r.links.size ? [...r.links] : ['']).forEach(c => out.push({ em_item:r.name, smc_item: r.ignored ? 'IGNORE' : c ? label(c) : '', smc_key:c, pending_orders:r.pend, suggestion:r.sug.map(s => label(s[0])).join(' || ') })));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(out, { header:['em_item','smc_item','smc_key','pending_orders','suggestion'] }), 'mapping');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([...smc].map(([k, l]) => ({ smc_item:l, smc_key:k }))), 'smc_items');
  XLSX.writeFile(wb, `item_mapping_${new Date().toISOString().slice(0,10)}.xlsx`);
}

/* The file is the full link list for every em_item it contains; items not in the file are untouched. */
async function importX(file) {
  const wb = XLSX.read(await file.arrayBuffer()), data = XLSX.utils.sheet_to_json(wb.Sheets.mapping || wb.Sheets[wb.SheetNames[0]], { defval:'' });
  const byLabel = new Map(); smc.forEach((l, c) => { const k = norm(l); byLabel.set(k, byLabel.has(k) ? null : c); });
  const byKey = new Map(rows.map(r => [r.k, r])), want = new Map(), errors = [];
  data.forEach((d, i) => {
    const r = byKey.get(norm(d.em_item)), text = String(d.smc_item).trim(), key = String(d.smc_key).trim();
    if (!r) { errors.push(`سطر ${i+2}: صنف غير معروف ${d.em_item}`); return; }
    let w = want.get(r); if (!w) want.set(r, w = { set:new Set(), flag:'', bad:false });
    if (!text && !key) return;
    if (/^(ignore|unmap)$/i.test(text)) { w.flag = text.toLowerCase(); return; }
    // the visible name wins over a stale hidden key (user may have overtyped only the name)
    const c = text ? (key && norm(smc.get(key)) === norm(text) ? key : byLabel.get(norm(text))) : (smc.has(key) ? key : null);
    if (c) w.set.add(c); else { w.bad = true; errors.push(`سطر ${i+2}: صنف SMC غير معروف أو مكرر الاسم: ${text || key}`); }
  });
  const changes = []; let added = 0, removed = 0;
  want.forEach((w, r) => {
    if (w.bad) return;                                   // never apply a partly-understood item
    if (w.flag === 'ignore') { if (!r.ignored) changes.push(payload(r, 'ignored')); return; }
    if (w.flag === 'unmap') { if (status(r) !== 'unmapped') { removed += r.links.size; changes.push(payload(r, 'clear')); } return; }
    if (!w.set.size) return;                             // blank cells never delete
    const a = [...w.set].filter(c => !r.links.has(c)).length, d = [...r.links].filter(c => !w.set.has(c)).length;
    if (a || d || r.ignored) { added += a; removed += d; changes.push(payload(r, 'set', [...w.set])); }
  });
  const msg = `أصناف ستتغير: ${changes.length}\nروابط مضافة: ${added}\nروابط محذوفة: ${removed}\nأخطاء (لن تُطبَّق): ${errors.length}\n${errors.slice(0,8).join('\n')}`;
  if (!changes.length) return alert(msg);
  if (!confirm(msg + '\n\nتطبيق؟')) return;
  await save(changes); await load(); draw(); api.toast('تم تطبيق الملف', 'success');
}

function draw() {
  const list = filtered(), pages = Math.max(1, Math.ceil(list.length / 50)); view.page = Math.min(view.page, pages - 1);
  const n = s => rows.filter(r => status(r) === s).length, th = (c, t) => `<th data-sort="${c}">${t}${view.sort === c ? (view.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  root.innerHTML = `<style>.pm{direction:rtl;font-size:13px}.pm .bar{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;align-items:center}.pm button,.pm input[type=text]{border:1px solid #d1d5db;border-radius:8px;padding:6px 10px;background:#fff;color:#111}.pm button.on{background:#1d4ed8;color:#fff}.pm .wrap{overflow:auto;max-height:65vh;border:1px solid #e5e7eb;border-radius:10px}.pm table{width:100%;border-collapse:collapse}.pm th{position:sticky;top:0;background:#f3f4f6;cursor:pointer;text-align:right}.pm td,.pm th{padding:8px;border-bottom:1px solid #eee;vertical-align:top}.pm .chip{display:inline-block;background:#dcfce7;border-radius:12px;padding:2px 8px;margin:2px}.pm .chip button,.pm .sug{border:0;padding:0 4px;background:transparent}.pm .sug{background:#eff6ff;color:#1d4ed8;margin:2px;padding:2px 8px}</style>
  <div class="pm"><div class="bar">${[['unmapped','غير مربوط'],['mapped','مربوط'],['ignored','مُتجاهل'],['all','الكل']].map(([k,t]) => `<button data-st="${k}" class="${view.st === k ? 'on' : ''}">${t} (${k === 'all' ? rows.length : n(k)})</button>`).join('')}
  <label><input type="checkbox" data-pend ${view.pend ? 'checked' : ''}> في المعلّق فقط</label><input type="text" data-q value="${esc(view.q)}" placeholder="بحث ثم Enter">
  <button data-x>تصدير المعروض (xlsx)</button>${api.canMap ? '<button data-up>رفع ملف الربط</button><input type="file" data-file accept=".xlsx" hidden>' : ''}</div>
  <datalist id="pmSmc">${[...smc.values()].map(l => `<option value="${esc(l)}">`).join('')}</datalist>
  <div class="wrap"><table><thead><tr>${th('name','الصنف (متابعة القرارات)')}${th('pend','طلبات معلّقة')}${th('n','أصناف SMC المرتبطة (أي واحد منها يكفي)')}<th>اقتراحات</th></tr></thead><tbody>
  ${list.slice(view.page*50, view.page*50+50).map(r => { const i = rows.indexOf(r); return `<tr data-i="${i}"><td>${esc(r.name)}<br><small>${ST[status(r)]}</small></td><td>${r.pend}</td><td>${[...r.links].map(c => `<span class="chip">${esc(label(c))}${api.canMap ? ` <button data-del="${esc(c)}">×</button>` : ''}</span>`).join('')}
   ${api.canMap ? `<div><input type="text" list="pmSmc" data-add placeholder="+ أضف صنف SMC"> <button data-ig>${r.ignored ? 'إلغاء التجاهل' : 'تجاهل'}</button></div>` : ''}</td><td>${api.canMap ? r.sug.map(([c,s]) => `<button class="sug" data-sug="${esc(c)}">+ ${esc(label(c))} ${Math.round(s*100)}%</button>`).join('') : ''}</td></tr>`; }).join('')}</tbody></table></div>
  <div class="bar"><button data-pg="-1">السابق</button><span>${view.page+1} / ${pages} — ${list.length} صنف</span><button data-pg="1">التالي</button></div></div>`;
  const box = root.firstElementChild.nextElementSibling;
  box.onclick = e => {
    const t = e.target.closest('button,th'); if (!t) return; const d = t.dataset, r = rows[t.closest('tr')?.dataset.i];
    if (d.st) { view.st = d.st; view.page = 0; draw(); }
    else if (d.sort) { view.dir = view.sort === d.sort ? -view.dir : -1; view.sort = d.sort; draw(); }
    else if (d.pg) { view.page = Math.max(0, view.page + Number(d.pg)); draw(); }
    else if ('x' in d) exportX();
    else if ('up' in d) box.querySelector('[data-file]').click();
    else if ('del' in d) { const s = new Set(r.links); s.delete(d.del); change(r, 'set', s); }
    else if ('sug' in d) change(r, 'set', new Set([...r.links, d.sug]));
    else if ('ig' in d) change(r, r.ignored ? 'clear' : 'ignored');
  };
  box.onchange = e => {
    const t = e.target;
    if ('pend' in t.dataset) { view.pend = t.checked; view.page = 0; draw(); }
    else if ('q' in t.dataset) { view.q = t.value; view.page = 0; draw(); }
    else if ('file' in t.dataset && t.files[0]) importX(t.files[0]).catch(x => api.toast('تعذّر الرفع: ' + x.message, 'error'));
    else if ('add' in t.dataset) { const hit = [...smc].find(([, l]) => l === t.value), r = rows[t.closest('tr').dataset.i]; if (hit) change(r, 'set', new Set([...r.links, hit[0]])); }
  };
}
g.PBMMapping = { async render(el, a) { root = el; api = a; el.textContent = 'جاري التحميل…'; try { await load(); draw(); } catch (e) { el.textContent = 'تعذّر التحميل: ' + e.message; } } };
})(window);
