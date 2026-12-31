/* مراجعة وإرسال فواتير الهيئة. LOADER: window.loadHioReview(), window.hioReviewReady */
(function (w) {
'use strict';
const BASE = 'https://mafonoitqwwztotgigjg.supabase.co', SEC = 'hioReviewSection', ID = 'hioreview', TITLE = 'مراجعة وإرسال فواتير الهيئة', SIZE = 50;
const S = { rows: [], jobs: {}, site: {}, sel: new Set(), q: '', f: '', sort: 'issue_date', asc: false, page: 0 };
const $ = i => document.getElementById(i);
const esc = v => String(v ?? '—').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const num = v => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
const hdr = () => ({ ...w.getHeaders(), 'Content-Type': 'application/json' });
async function call(path, opt) { const r = await fetch(BASE + path, { headers: hdr(), ...opt }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status); return r.json(); }
async function every(q) { const out = []; for (;;) { const p = await call(`/rest/v1/${q}&limit=1000&offset=${out.length}`); out.push(...p); if (p.length < 1000) return out; } }
async function snap(id) { const r = await fetch(`${BASE}/storage/v1/object/authenticated/hio-docs/${id}/site.json?t=${Date.now()}`, { headers: hdr() }); S.site[id] = r.ok ? await r.json() : null; }
const state = r => { const j = S.jobs[r.approval_id]?.status || r.status, s = S.site[r.approval_id];
    if (r.submitted || j === 'SUBMITTED') return ['sent', 'أُرسلت', '#16a34a'];
    if (s?.items?.length && s.docs?.length) return ['ready', 'جاهزة للمراجعة', '#2563eb'];
    if (s) return ['incomplete', s.docs?.length ? 'بدون بنود' : 'بدون مرفقات', '#d97706'];
    return r.invoice_no ? ['unread', 'لم تُقرأ من الموقع', '#64748b'] : ['none', 'لا توجد فاتورة', '#94a3b8']; };
const list = () => S.rows.filter(r => (!S.f || state(r)[0] === S.f) && (!S.q || [r.patient_name, r.national_id, r.approval_number, r.invoice_no].join(' ').includes(S.q)))
    .sort((a, b) => String(a[S.sort] ?? '').localeCompare(String(b[S.sort] ?? ''), 'ar', { numeric: true }) * (S.asc ? 1 : -1));
const table = (head, rows) => `<div style="overflow:auto;max-height:55vh"><table style="width:100%;font-size:13px;text-align:right;white-space:nowrap"><thead><tr>${head.map(h => `<th style="position:sticky;top:0;background:#f1f5f9;padding:8px;cursor:pointer">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const tr = (c, a = '') => `<tr ${a} style="border-top:1px solid #e2e8f0">${c.map(x => `<td style="padding:7px">${x}</td>`).join('')}</tr>`;
async function draw() {
    const all = list(), page = all.slice(S.page * SIZE, (S.page + 1) * SIZE);
    await Promise.all(page.filter(r => r.invoice_no && !(r.approval_id in S.site)).map(r => snap(r.approval_id)));
    const counts = {}; S.rows.forEach(r => { const [k, l, c] = state(r); (counts[k] = counts[k] || { l, c, n: 0, v: 0 }).n++; counts[k].v += Number(r.value || 0); });
    $('hrCards').innerHTML = Object.entries(counts).map(([k, o]) => `<button data-f="${k}" style="border:1px solid #e2e8f0;border-top:4px solid ${o.c};border-radius:12px;padding:10px 16px;background:${S.f === k ? '#eff6ff' : '#fff'}">${o.l}<div style="font-size:22px;font-weight:800">${o.n}</div><small>${num(o.v)}</small></button>`).join('');
    const cols = [['patient_name', 'المريض'], ['national_id', 'الرقم القومي'], ['approval_number', 'الموافقة'], ['issue_date', 'التاريخ'], ['lines', 'البنود'], ['value', 'القيمة'], ['invoice_no', 'الفاتورة']];
    $('hrBody').innerHTML = table(['<input type="checkbox" data-all>', ...cols.map(([k, l]) => `<span data-sort="${k}">${l}${S.sort === k ? (S.asc ? ' ▲' : ' ▼') : ''}</span>`), 'مرفقات', 'الحالة'],
        page.map(r => { const [, l, c] = state(r), s = S.site[r.approval_id]; return tr([`<input type="checkbox" data-pick="${r.approval_id}" ${S.sel.has(String(r.approval_id)) ? 'checked' : ''}>`, esc(r.patient_name), esc(r.national_id), esc(r.approval_number), esc(r.issue_date), r.lines, num(r.value), esc(r.invoice_no), s ? s.docs.length : '—', `<b style="color:${c}">${l}</b>`], `data-open="${r.approval_id}"`); }))
        + `<div style="display:flex;gap:10px;justify-content:center;margin-top:8px"><button data-page="-1" ${S.page ? '' : 'disabled'}>السابق</button><span>${all.length} نتيجة · صفحة ${S.page + 1}</span><button data-page="1" ${(S.page + 1) * SIZE < all.length ? '' : 'disabled'}>التالي</button></div>`;
    $('hrSel').textContent = `${S.sel.size} محددة`;
}
async function detail(id) {
    const r = S.rows.find(x => String(x.approval_id) === id);
    await snap(r.approval_id);
    const app = await call(`/rest/v1/v_hio_details?approval_id=eq.${id}&order=service_date`), s = S.site[r.approval_id], j = S.jobs[r.approval_id] || {};
    const d = document.createElement('div'); d.dir = 'rtl'; d.style.cssText = 'position:fixed;inset:0;background:#0008;z-index:9999;overflow:auto;padding:20px';
    d.innerHTML = `<div style="background:#fff;border-radius:16px;max-width:1000px;margin:auto;padding:18px;display:grid;gap:12px;grid-template-columns:minmax(0,1fr)"><button data-x>إغلاق ✕</button>
    <h3 style="font-size:19px;font-weight:800">${esc(r.patient_name)} — <span dir="ltr">${esc(r.approval_number)}</span> — <span style="color:${state(r)[2]}">${state(r)[1]}</span></h3>
    <div>الرقم القومي ${esc(r.national_id)} · تاريخ الموافقة ${esc(r.issue_date)} · الفاتورة ${esc(s?.invoice_no || r.invoice_no)} · الفترة بالموقع ${esc(s?.period?.join(' ← '))} · آخر قراءة ${esc(s && new Date(s.read_at).toLocaleString('ar-EG'))}</div>
    <h4>بنود الفاتورة على الموقع (${s?.items.length || 0})</h4>${table(['الكود', 'البند', 'الكمية', 'السعر', 'الإجمالي'], (s?.items || []).map(i => tr([esc(i[1]), esc(i[2]), num(i[3]), num(i[4]), num(i[3] * i[4])])))}
    <h4>المرفقات على الموقع (${s?.docs.length || 0})</h4>${table(['البيانات'], (s?.docs || []).map(x => tr([esc(x.filter(Boolean).join(' · '))])))}
    <h4>بنود البرنامج (${app.length})</h4>${table(['التاريخ', 'البند', 'الكمية', 'السعر', 'مربوط'], app.map(l => tr([esc(String(l.service_date).slice(0, 10)), esc(l.item_name), num(l.quantity), num(l.unit_price), l.mapped ? '✓' : '✗'])))}
    <h4>آخر سجل</h4><div>${(j.log || []).map(esc).join('<br>') || '—'}</div></div>`;
    d.onclick = e => { if (e.target === d || e.target.dataset.x !== undefined) d.remove(); };
    document.body.appendChild(d);
}
async function run(mode) {
    let ids = [...S.sel];
    if (mode === 'submit') {
        ids = ids.filter(i => state(S.rows.find(r => String(r.approval_id) === i))[0] === 'ready');
        if (!ids.length) return alert('لا توجد موافقات «جاهزة للمراجعة» ضمن التحديد');
        if (prompt(`سيتم إرسال ${ids.length} فاتورة للمراجع ولا يمكن التراجع.\nاكتب العدد للتأكيد:`) !== String(ids.length)) return;
    }
    if (!ids.length) return alert('حدد موافقة واحدة على الأقل');
    await call('/functions/v1/hio', { method: 'POST', body: JSON.stringify({ action: 'start', mode, ids }) });
    watch();
}
async function watch() {
    const [r] = await call('/rest/v1/hio_run?id=eq.1&select=*');
    const busy = ['QUEUED', 'RUNNING', 'WAITING_CAPTCHA'].includes(r.status);
    $('hrRun').innerHTML = `${esc(r.mode)} · ${esc(r.status)} · ${r.done || 0}/${r.ids?.length || 0} ${esc(r.message || '')}` + (r.status === 'WAITING_CAPTCHA' ? ` <img src="${String(r.captcha_image).startsWith('data:') ? esc(r.captcha_image) : 'data:image/png;base64,' + esc(r.captcha_image)}"> <input id="hrCap"><button data-cap>إرسال الكود</button>` : '');
    if (busy && $(SEC).offsetParent) setTimeout(() => (document.activeElement?.id === 'hrCap' ? setTimeout(watch, 4000) : watch().catch(fail)), 4000);
    else if (!busy) load().catch(fail);
}
const fail = e => alert('خطأ: ' + e.message);
async function load() {
    S.rows = await every('v_hio_approvals2?select=*&order=approval_id');
    S.jobs = Object.fromEntries((await every('hio_jobs?select=*&order=approval_id')).map(j => [j.approval_id, j]));
    S.site = {}; await draw();
}
w.loadHioReview = async function () {
    let sec = $(SEC); if (!sec) { sec = document.createElement('section'); sec.id = SEC; (document.querySelector('main') || document.body).appendChild(sec); }
    if (!w.AccessControl || !w.AccessControl.guard(SEC, ID, TITLE)) return;
    sec.innerHTML = `<div dir="rtl" style="padding:16px;display:grid;gap:12px;grid-template-columns:minmax(0,1fr)"><h2 style="background:linear-gradient(120deg,#0f766e,#1e40af);color:#fff;border-radius:14px;padding:16px;font-size:21px;font-weight:800">${TITLE}</h2>
    <div id="hrCards" style="display:flex;gap:8px;flex-wrap:wrap"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><input id="hrQ" placeholder="اسم / رقم قومي / موافقة / فاتورة" style="border:1px solid #cbd5e1;border-radius:10px;padding:8px;min-width:260px"><button data-clear>مسح</button><span id="hrSel"></span>
    <button data-run="inspect" style="background:#0f766e;color:#fff;border-radius:10px;padding:8px 14px">⟳ قراءة من الموقع</button><button data-run="submit" style="background:#b91c1c;color:#fff;border-radius:10px;padding:8px 14px">إرسال للمراجع</button></div>
    <div id="hrRun" style="font-size:13px"></div><div id="hrBody">جاري التحميل…</div></div>`;
    sec.firstChild.onclick = e => {
        const t = e.target.closest('input,button,[data-sort],[data-open]'); if (!t) return; const x = t.dataset, go = () => draw().catch(fail);
        if (x.pick) { t.checked ? S.sel.add(x.pick) : S.sel.delete(x.pick); $('hrSel').textContent = `${S.sel.size} محددة`; }
        else if (x.all !== undefined) { list().forEach(r => t.checked ? S.sel.add(String(r.approval_id)) : S.sel.delete(String(r.approval_id))); go(); }
        else if (x.f) { S.f = S.f === x.f ? '' : x.f; S.page = 0; go(); }
        else if (x.sort) { S.asc = S.sort === x.sort && !S.asc; S.sort = x.sort; go(); }
        else if (x.page) { S.page += Number(x.page); go(); }
        else if (x.clear !== undefined) { S.q = S.f = ''; S.page = 0; S.sel.clear(); $('hrQ').value = ''; go(); }
        else if (x.run) run(x.run).catch(fail);
        else if (x.cap !== undefined) call('/functions/v1/hio', { method: 'POST', body: JSON.stringify({ action: 'captcha', code: $('hrCap').value }) }).then(watch).catch(fail);
        else if (x.open) detail(x.open).catch(fail);
    };
    $('hrQ').oninput = e => { S.q = e.target.value.trim(); S.page = 0; draw().catch(fail); };
    load().then(watch).catch(fail);
};
w.hioReviewReady = true;
})(window);
