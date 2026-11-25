/* ══ UHIA «التأمين الصحي الشامل» ══ page: «التقارير الطبية — التأمين الشامل» ══
 * One medical report per UHIA case (patient), built from the case's saved dispensings (uhia_purchases) + its diagnosis (uhia_approvals.diagnosis)
 * EXACTLY the way the HI claims module builds the report of an HIO patient: it calls the claims module's own grouping + report builder
 * (window.HIClaims.groupPurchases / buildApprovalReportHtml, hi-claims.js) — outpatient visits newest first, inpatient / ICU / O.R. written report, medication
 * types, active-ingredient names … nothing is re-implemented here, so the two reports can never drift apart.
 *   • Needs: uhia_schema.sql · hi-claims.js loaded (before this file) · optional hi-diagnosis.js (diagnosis dialog)
 *   • Differences from the HI report: header line «Universal Health Insurance (UHIA)» · no approval number is printed when the case has none.
 * Entry point: window.loadUhiaReports()
 */
(function () {
    'use strict';
    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const LOGO_URL = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';
    const U = window.RCM || {};
    const $ = id => document.getElementById(id);
    const esc = v => (U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : (U.toast ? U.toast(m, t) : console.log(m)));
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const errMsg = e => (U.errMsg ? U.errMsg(e) : (e && (e.message || e.response?.data?.message)) || String(e));
    const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const money = v => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
    const dxClean = v => { const s = clean(v); return (s && window.HIDiagnosis && window.HIDiagnosis.cleanDx) ? window.HIDiagnosis.cleanDx(s) : s; };
    const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
    const PART = 80;                                          // reports per print job (a few hundred pages in one document freeze the browser)

    const S = { rows: [], sel: new Set(), busy: false, seq: 0, mounted: false };

    /* ───────── data ───────── */
    async function pagedGet(url) {
        if (window.fetchAllPages) return window.fetchAllPages(url, hdrs());
        const r = await axios.get(url, { headers: hdrs() }); return r.data || [];
    }
    async function fetchIn(table, cols, col, ids, extra) {
        const out = [];
        for (const c of chunk([...new Set(ids)].filter(x => x != null), 100)) out.push(...(await pagedGet(`${SUPABASE_URL}/rest/v1/${table}?select=${cols}&${col}=in.(${c.join(',')})${extra || ''}`)));
        return out;
    }
    // the same select the claims module uses for the lines of an approval; the optional catalogue columns step down if the database does not have them yet
    const STD = 'standard_name,active_ingredient,strength,dosage_form,administration_route,route_detail';
    const SIB = (mc, std) => `service_items_backup(item_name,type_id${mc ? ',med_class' : ''}${std ? ',' + STD : ''},service_types(type_name))`;
    const LINE_COLS = 'id,quantity,unit_price,service_date,approval_id,is_refunded,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,notes';
    let _mc = true, _std = true;
    async function fetchLines(ids, range) {
        const out = [];
        for (const c of chunk(ids, 80)) {
            let rows = null;
            for (let i = 0; i < 3 && !rows; i++) {
                const url = `${SUPABASE_URL}/rest/v1/uhia_purchases?select=${LINE_COLS},${SIB(_mc, _std)}&approval_id=in.(${c.join(',')})&is_refunded=not.is.true` +
                    (range && range.from ? `&service_date=gte.${range.from}` : '') + (range && range.to ? `&service_date=lte.${range.to}` : '') + '&order=approval_id.asc,id.asc';
                try { rows = await pagedGet(url); }
                catch (e) {
                    const m = String(e?.response?.data?.message || e?.message || '');
                    if (_std && (e?.response?.status === 400) && /standard_name|active_ingredient|administration_route|route_detail|dosage_form|strength/i.test(m)) { _std = false; continue; }
                    if (_mc && (e?.response?.status === 400) && /med_class/i.test(m)) { _mc = false; continue; }
                    throw e;
                }
            }
            out.push(...rows);
        }
        return out;
    }

    async function search() {
        if (S.busy) return; const seq = ++S.seq;
        const from = $('uhrFrom').value, to = $('uhrTo').value, q = $('uhrQ').value.trim(), onlyNoDx = $('uhrNoDx').checked;
        const box = $('uhrList'); box.innerHTML = '<div class="uhr-empty">جاري البحث…</div>'; S.busy = true;
        try {
            let ids = [];
            if (q.length >= 2) {                                           // by patient: name / national id / file number — all the patient's cases
                const pts = window.searchPatients ? await window.searchPatients(q, 40) : [];
                if (!pts.length) { S.rows = []; S.sel.clear(); render(); return; }
                const aps = await fetchIn('uhia_approvals', 'id', 'patient_id', pts.map(p => p.id));
                ids = aps.map(a => a.id);
            } else {                                                       // by dispensing date: every case that has a dispensing in the period
                if (!from && !to) { toast('اختر فترة أو ابحث باسم المريض', 'info'); S.rows = []; render(); return; }
                const url = `${SUPABASE_URL}/rest/v1/uhia_purchases?select=approval_id&is_refunded=not.is.true` + (from ? `&service_date=gte.${from}` : '') + (to ? `&service_date=lte.${to}` : '');
                ids = (await pagedGet(url)).map(r => r.approval_id);
            }
            ids = [...new Set(ids)];
            if (!ids.length) { S.rows = []; S.sel.clear(); render(); return; }
            const aps = await fetchIn('uhia_approvals', 'id,approval_number,issue_date,expiry_date,diagnosis,description,patient_id,patients(id,name,national_id)', 'id', ids);
            const range = ($('uhrLimit').checked && (from || to)) ? { from, to } : null;
            const lines = await fetchLines(ids, range);
            if (seq !== S.seq) return;
            const agg = new Map();
            for (const l of lines) {
                const a = agg.get(l.approval_id) || { n: 0, total: 0, d1: '', d2: '' };
                a.n++; a.total += (Number(l.quantity) || 0) * (Number(l.unit_price) || 0);
                const d = String(l.service_date || '').slice(0, 10);
                if (d) { if (!a.d1 || d < a.d1) a.d1 = d; if (!a.d2 || d > a.d2) a.d2 = d; }
                agg.set(l.approval_id, a);
            }
            S.rows = aps.map(a => ({ a, p: a.patients || {}, g: agg.get(a.id) || { n: 0, total: 0, d1: '', d2: '' }, dx: dxClean(a.diagnosis) }))
                .filter(r => r.g.n > 0 && (!onlyNoDx || !r.dx))
                .sort((x, y) => String(x.p.name || '').localeCompare(String(y.p.name || ''), 'ar'));
            S.sel = new Set([...S.sel].filter(id => S.rows.some(r => r.a.id === id)));
            render();
        } catch (e) {
            console.error('uhia reports search', e);
            box.innerHTML = `<div class="uhr-empty" style="color:#dc2626">تعذر التحميل: ${esc(errMsg(e))}${/uhia_/.test(errMsg(e)) ? ' — هل نُفِّذ ملف uhia_schema.sql؟' : ''}</div>`;
        } finally { S.busy = false; }
    }

    /* ───────── diagnosis ───────── */
    async function setDiagnosis(id) {
        const r = S.rows.find(x => x.a.id === id); if (!r) return;
        const HD = window.HIDiagnosis; let dx = null;
        if (HD && typeof HD.pick === 'function') {
            let sug = null; try { const k = HD.knownFor && HD.knownFor(r.p.national_id); sug = k ? { label: k, p: 1, tier: 'high', prec: 1, alts: [] } : (HD.suggest ? HD.suggest([r.a.description || ''].filter(Boolean), r.p.national_id, '') : null); } catch (_) { sug = null; }
            dx = await HD.pick({ title: 'تشخيص المريض (يُطبع في التقرير الطبي)', patientName: r.p.name, nationalId: r.p.national_id, approvalNumber: r.a.approval_number || '', sug, current: r.dx || '', evidence: [r.a.description || ''].filter(Boolean) });
        } else dx = prompt('التشخيص كما سيُطبع في التقرير الطبي — ' + (r.p.name || ''), r.dx || '');
        if (dx === null || dx === undefined) return;
        dx = clean(dx); if (!dx) return;
        try {
            const h = { ...hdrs(), Prefer: 'return=minimal' };
            await axios.patch(`${SUPABASE_URL}/rest/v1/uhia_approvals?id=eq.${r.a.id}`, { diagnosis: dx }, { headers: h });
            await axios.patch(`${SUPABASE_URL}/rest/v1/uhia_approvals?patient_id=eq.${r.a.patient_id}&diagnosis=is.null`, { diagnosis: dx }, { headers: h });
            S.rows.forEach(x => { if (x.a.id === id || (x.a.patient_id === r.a.patient_id && !x.dx)) { x.a.diagnosis = dx; x.dx = dx; } });
            render(); toast('تم حفظ التشخيص', 'success');
        } catch (e) { toast('تعذر حفظ التشخيص: ' + errMsg(e), 'error'); }
    }

    /* ───────── report building (delegates to the claims module) ───────── */
    const REPORT_CSS = `
        .mr { direction: ltr; text-align: left; font-family: Arial, 'Segoe UI', sans-serif; font-size: 11px; }
        .mr table.mrwrap { border: 0; page-break-inside: auto; } .mr .mrwrap > thead { display: table-header-group; }
        .mr td.mrhead { border: 0; border-bottom: 1px solid #999; font-size: 8px; color: #555; text-align: left; padding: 2px 0; }
        .mr td.mrbody { border: 0; text-align: left; font-size: 11px; padding: 6px 4px; }
        .mr .mrlogo { text-align: center; background: #f8f9fa; padding: 5px 0; margin-bottom: 6px; } .mr .mrlogo img { height: 55px; }
        .mr h2 { text-align: center; margin: 6px 0 0; font-size: 18px; letter-spacing: .5px; }
        .mr .sub { text-align: center; color: #444; font-size: 11px; margin-bottom: 8px; }
        .mr table.mrid { margin: 6px 0 10px; page-break-inside: avoid; } .mr table.mrid td { font-size: 11px; padding: 5px 7px; text-align: left; } .mr td.k { background: #eef3f7; font-weight: bold; width: 17%; }
        .mr .dxblank { display: inline-block; min-width: 320px; border-bottom: 1px solid #000; }
        .mr .ln { margin: 3px 0; line-height: 1.5; } .mr .ln.hd { margin-top: 10px; }
        .mr .enc { break-inside: avoid; page-break-inside: avoid; margin: 7px 0 7px 8px; padding-left: 8px; border-left: 3px solid #2c3e50; }
        .mr .dt { font-weight: bold; color: #2c3e50; } .mr .sum { margin-top: 12px; padding-top: 6px; border-top: 1px dashed #999; }
        .mr .mrsign { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 28px; break-inside: avoid; page-break-inside: avoid; }
        .mr .sg { width: 190px; border-top: 1px solid #000; padding-top: 3px; text-align: center; } .mr .stamp { width: 110px; height: 110px; border: 1px dashed #888; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: #aaa; font-size: 9px; }
        .mr .mrwarn { margin-top: 8px; padding: 4px; border: 1px solid #c0392b; color: #c0392b; font-size: 9px; }
        .pv-mark { position: fixed; top: 0; left: 0; right: 0; bottom: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 9999; }
        .pv-mark span { font-size: 80px; font-weight: bold; color: rgba(200,0,0,.12); transform: rotate(-25deg); white-space: nowrap; }
        html, body { height: auto; } body > *:last-child { page-break-after: avoid; break-after: avoid; }`;
    const BASE_CSS = `@page { size: A4; margin: 12mm; } body { font-family: 'Segoe UI', Tajawal, Arial, sans-serif; margin: 0; padding: 8px; background: #fff; font-size: 9px; }
        table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #ddd; padding: 4px; font-size: 8px; } .page-break { page-break-before: always; }
        @media print { body { margin: 0; padding: 5px; } }`;

    function reportHtml(row, lines, preview) {
        const C = window.HIClaims;
        const g = C.groupPurchases(lines, false);
        const approval = { id: row.a.id, patient_id: row.a.patient_id, patient_name: row.p.name || 'غير معروف', patient_national_id: row.p.national_id || '-',
            approval_number: '', description: row.a.description || '', diagnosis: row.dx, purchases_by_type: g.purchasesByType };   // approval number is never printed in the medical report
        let h = C.buildApprovalReportHtml(approval, LOGO_URL, !!preview);
        h = h.replace('<div class="sub">Health Insurance</div>', '<div class="sub">Universal Health Insurance (UHIA)</div>');
        const vt = visitType(lines);
        h = h.replace(/\s*—\s*Approval\s*[^<]*<\/td>/i, ' — ' + vt + '</td>');                                   // running page header
        h = h.replace(/<td class="k">\s*Approval no\.?\s*<\/td>\s*<td>[^<]*<\/td>/i, '<td class="k">Patient type</td><td>' + vt + '</td>'); // identification table
        return h;
    }
    // Inpatient = any inpatient / ICU / O.R. line (hospital stay dates or a matching service type); otherwise Outpatient
    const INP_RE = /inpatient|admission|\bicu\b|intensive|\bo\.?r\.?\b|operat|surg|stay|bed|إقامة|اقامة|تنويم|داخلي|حجز|عناية|مركزة|عمليات|جراح|غرفة/i;
    function visitType(lines) {
        for (const l of lines) {
            const tn = [l.service_items_backup && l.service_items_backup.service_types && l.service_items_backup.service_types.type_name, l.custom_type && l.custom_type.type_name].filter(Boolean).join(' ');
            if (l.stay_from || l.stay_to || INP_RE.test(tn)) return 'Inpatient';
        }
        return 'Outpatient';
    }
    const docHtml = (body, title, preview) => `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${esc(title)}</title><style>${BASE_CSS}${REPORT_CSS}</style></head><body>${preview ? '<div class="pv-mark"><span>PREVIEW</span></div>' : ''}${body}</body></html>`;

    async function build(ids, preview) {
        if (!window.HIClaims || !window.HIClaims.buildApprovalReportHtml || !window.HIClaims.groupPurchases) throw new Error('وحدة المطالبات (hi-claims.js) غير محمّلة — التقرير يُبنى بنفس مُنشئ تقارير التأمين الصحي');
        const rows = S.rows.filter(r => ids.includes(r.a.id));
        const from = $('uhrFrom').value, to = $('uhrTo').value;
        const lines = await fetchLines(rows.map(r => r.a.id), ($('uhrLimit').checked && (from || to)) ? { from, to } : null);
        const by = new Map(); lines.forEach(l => (by.get(l.approval_id) || by.set(l.approval_id, []).get(l.approval_id)).push(l));
        return rows.map(r => reportHtml(r, by.get(r.a.id) || [], preview));
    }

    /* ───────── preview / print ───────── */
    function closeOv() { const o = $('uhrOverlay'); if (o) o.remove(); document.body.style.overflow = ''; }
    async function preview(ids) {
        if (!ids.length) { toast('اختر تقريرًا واحدًا على الأقل', 'info'); return; }
        try {
            toast('جاري بناء المعاينة…', 'info');
            const parts = await build(ids.slice(0, 20), true);
            closeOv();
            const ov = document.createElement('div'); ov.id = 'uhrOverlay'; ov.dir = 'rtl';
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:9998;display:flex;align-items:center;justify-content:center;padding:14px';
            ov.innerHTML = `<div style="background:#fff;border-radius:16px;width:min(1000px,100%);height:92vh;display:flex;flex-direction:column;overflow:hidden">
                <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 16px;border-bottom:1px solid #e2e8f0"><b>معاينة التقرير الطبي${ids.length > 20 ? ` (أول 20 من ${ids.length})` : ''}</b>
                <span><button type="button" id="uhrPvPrint" class="uhr-btn uhr-primary">🖨 طباعة</button> <button type="button" id="uhrPvClose" class="uhr-btn">✕ إغلاق</button></span></div>
                <iframe id="uhrPvFrame" style="flex:1;border:0;width:100%"></iframe></div>`;
            document.body.appendChild(ov); document.body.style.overflow = 'hidden';
            const fr = $('uhrPvFrame'); fr.srcdoc = docHtml(parts.join(''), 'Medical report — preview', true);
            $('uhrPvClose').onclick = closeOv;
            $('uhrPvPrint').onclick = () => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { toast('تعذرت الطباعة: ' + errMsg(e), 'error'); } };
        } catch (e) { console.error(e); toast('تعذر بناء المعاينة: ' + errMsg(e), 'error'); }
    }
    function printHtml(html, title) {
        return new Promise((resolve, reject) => {
            const f = document.createElement('iframe'); f.setAttribute('aria-hidden', 'true');
            f.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
            document.body.appendChild(f);
            const old = document.title; document.title = title; let fin = false;
            const done = err => { if (fin) return; fin = true; document.title = old; setTimeout(() => f.remove(), 1500); err ? reject(err) : resolve(); };
            try {
                const w = f.contentWindow, d = w.document; d.open(); d.write(html); d.close();
                w.addEventListener('afterprint', () => done());
                setTimeout(() => { try { w.focus(); w.print(); setTimeout(() => done(), 800); } catch (e) { done(e); } }, 700);
            } catch (e) { done(e); }
        });
    }
    async function print(ids) {
        if (!ids.length) { toast('اختر تقريرًا واحدًا على الأقل', 'info'); return; }
        const noDx = S.rows.filter(r => ids.includes(r.a.id) && !r.dx);
        if (noDx.length && !confirm(`⚠ ${noDx.length} تقرير بدون تشخيص (${noDx.slice(0, 3).map(r => r.p.name).join('، ')}${noDx.length > 3 ? '…' : ''}) — سيُطبع سطر التشخيص فارغًا. هل تريد المتابعة؟`)) return;
        const parts = chunk(ids, PART);
        try {
            for (let i = 0; i < parts.length; i++) {
                if (i > 0 && !confirm(`تمت طباعة الجزء ${i} من ${parts.length}. طباعة الجزء التالي؟`)) break;
                toast(`جاري تجهيز ${parts.length > 1 ? `الجزء ${i + 1}/${parts.length} (${parts[i].length} تقرير)` : parts[i].length + ' تقرير'}…`, 'info');
                const rep = await build(parts[i], false);
                await printHtml(docHtml(rep.join(''), 'UHIA-Medical-Reports' + (parts.length > 1 ? '-part' + (i + 1) : '')), 'UHIA-Medical-Reports');
            }
        } catch (e) { console.error(e); toast('تعذر تجهيز الطباعة: ' + errMsg(e), 'error'); }
    }

    /* ───────── screen ───────── */
    function injectStyles() {
        if ($('uhrStyle')) return;
        const st = document.createElement('style'); st.id = 'uhrStyle';
        st.textContent = `.uhr-card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
        .uhr-in{width:100%;border:1px solid #cbd5e1;border-radius:10px;padding:8px 10px;font-size:13px;background:#f8fafc}.uhr-in:focus{outline:none;border-color:#6366f1;background:#fff}
        .uhr-lbl{display:block;font-size:12px;font-weight:700;color:#475569;margin-bottom:4px}
        .uhr-btn{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:10px;padding:7px 14px;font-weight:700;font-size:13px;cursor:pointer}.uhr-btn:hover{background:#f1f5f9}
        .uhr-primary{background:linear-gradient(135deg,#059669,#047857);color:#fff;border:0}.uhr-primary:hover{background:#047857}
        .uhr-chip{border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;border-radius:999px;padding:3px 10px;font-size:11.5px;font-weight:700;cursor:pointer}
        .uhr-tbl{width:100%;border-collapse:collapse;font-size:13px}.uhr-tbl th{background:#f1f5f9;padding:8px;text-align:right;position:sticky;top:0;font-size:12px;color:#475569}
        .uhr-tbl td{padding:8px;border-top:1px solid #e2e8f0;vertical-align:middle}.uhr-tbl tr:hover td{background:#f8fafc}
        .uhr-badge{display:inline-block;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:800}
        .uhr-empty{padding:30px;text-align:center;color:#94a3b8}`;
        document.head.appendChild(st);
    }
    function render() {
        const box = $('uhrList'); if (!box) return;
        const sel = S.sel, all = S.rows;
        const noDx = all.filter(r => !r.dx).length;
        const body = all.map(r => `<tr>
            <td><input type="checkbox" data-uhr-sel="${r.a.id}" ${sel.has(r.a.id) ? 'checked' : ''}></td>
            <td><div style="font-weight:700">${esc(r.p.name || 'غير معروف')}</div><div dir="ltr" style="font-size:11px;color:#64748b;text-align:right">${esc(r.p.national_id || '')}</div></td>
            <td>${r.a.approval_number ? `<span dir="ltr" style="font-family:monospace">${esc(r.a.approval_number)}</span>` : '<span class="uhr-badge" style="background:#fef3c7;color:#92400e">بدون رقم</span>'}</td>
            <td style="max-width:240px">${r.dx ? `<span dir="auto" style="font-size:12px">${esc(r.dx)}</span>` : '<span class="uhr-badge" style="background:#fee2e2;color:#991b1b">⚠ بدون تشخيص</span>'} <button type="button" class="uhr-chip" data-uhr-dx="${r.a.id}">✏️</button></td>
            <td style="text-align:center">${r.g.n}</td><td style="text-align:center;font-weight:700">${money(r.g.total)}</td>
            <td style="font-size:12px;white-space:nowrap" dir="ltr">${esc(r.g.d1)}${r.g.d2 && r.g.d2 !== r.g.d1 ? ' → ' + esc(r.g.d2) : ''}</td>
            <td style="white-space:nowrap"><button type="button" class="uhr-chip" data-uhr-pv="${r.a.id}">👁 معاينة</button> <button type="button" class="uhr-chip" data-uhr-pr="${r.a.id}">🖨 طباعة</button></td></tr>`).join('');
        const allOn = all.length && all.every(r => sel.has(r.a.id));
        box.innerHTML = all.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
              <span class="uhr-badge" style="background:#eef2ff;color:#4338ca">${all.length} حالة</span>
              ${noDx ? `<span class="uhr-badge" style="background:#fee2e2;color:#991b1b">${noDx} بدون تشخيص</span>` : ''}
              <span class="uhr-badge" style="background:#dcfce7;color:#166534">المحدد: ${sel.size}</span>
              <span style="flex:1"></span>
              <button type="button" class="uhr-btn" id="uhrPvSel">👁 معاينة المحدد</button>
              <button type="button" class="uhr-btn uhr-primary" id="uhrPrSel">🖨 طباعة المحدد (${sel.size})</button></div>
            <div style="overflow:auto;max-height:68vh"><table class="uhr-tbl"><thead><tr><th style="width:34px"><input type="checkbox" id="uhrAll" ${allOn ? 'checked' : ''}></th><th>المريض</th><th>رقم الموافقة</th><th>التشخيص</th><th>البنود</th><th>الإجمالي</th><th>فترة الصرف</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`
            : '<div class="uhr-empty">لا توجد حالات بصرف في هذه الفترة / لهذا البحث</div>';
    }
    function mount() {
        let sec = $('uhiaReportsSection');
        if (!sec) {
            const c = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main .flex-1') || document.querySelector('main') || document.body;
            sec = document.createElement('div'); sec.id = 'uhiaReportsSection'; sec.className = 'section hidden'; c.appendChild(sec);
        }
        injectStyles();
        if (S.mounted && $('uhrList')) return;
        const now = new Date(), first = new Date(now.getFullYear(), now.getMonth(), 1);
        sec.innerHTML = `<div class="uhr-card" dir="rtl" style="padding:18px">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px"><h2 style="font-size:19px;font-weight:800">📄 التقارير الطبية — التأمين الصحي الشامل (UHIA)</h2>
              <span style="font-size:12px;color:#64748b">تقرير لكل حالة يُبنى من صرفياتها وتشخيصها — بنفس طريقة تقارير مطالبات التأمين الصحي</span></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;align-items:end">
              <div style="grid-column:span 2"><label class="uhr-lbl">بحث بالمريض (اسم / رقم قومي / رقم ملف)</label><input id="uhrQ" class="uhr-in" placeholder="اتركه فارغًا للبحث بالفترة" autocomplete="off"></div>
              <div><label class="uhr-lbl">صرف من</label><input id="uhrFrom" type="date" class="uhr-in" value="${iso(first)}"></div>
              <div><label class="uhr-lbl">صرف إلى</label><input id="uhrTo" type="date" class="uhr-in" value="${iso(now)}"></div>
              <div><label style="display:flex;gap:6px;align-items:center;font-size:12px"><input id="uhrNoDx" type="checkbox"> المرضى بدون تشخيص فقط</label>
                   <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:4px"><input id="uhrLimit" type="checkbox"> حصر التقرير في هذه الفترة</label></div>
              <div><button type="button" id="uhrGo" class="uhr-btn uhr-primary" style="width:100%">🔎 بحث</button></div>
            </div>
            <div id="uhrList" style="margin-top:14px"><div class="uhr-empty">اختر الفترة ثم اضغط «بحث»</div></div></div>`;
        $('uhrGo').onclick = search;
        $('uhrQ').addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
        $('uhrList').addEventListener('click', e => {
            const t = e.target;
            const dx = t.closest('[data-uhr-dx]'); if (dx) { setDiagnosis(Number(dx.dataset.uhrDx)); return; }
            const pv = t.closest('[data-uhr-pv]'); if (pv) { preview([Number(pv.dataset.uhrPv)]); return; }
            const pr = t.closest('[data-uhr-pr]'); if (pr) { print([Number(pr.dataset.uhrPr)]); return; }
            if (t.closest('#uhrPvSel')) { preview([...S.sel]); return; }
            if (t.closest('#uhrPrSel')) { print([...S.sel]); return; }
        });
        $('uhrList').addEventListener('change', e => {
            const t = e.target;
            if (t.id === 'uhrAll') { S.sel = t.checked ? new Set(S.rows.map(r => r.a.id)) : new Set(); render(); return; }
            if (t.dataset && t.dataset.uhrSel) { const id = Number(t.dataset.uhrSel); t.checked ? S.sel.add(id) : S.sel.delete(id); render(); }
        });
        S.mounted = true;
    }
    window.loadUhiaReports = mount;
    window.UHIAReports = { search, preview, print, build: ids => build(ids, false), _state: S };
    console.log('✅ UHIA medical reports module ready (uses HIClaims.groupPurchases + buildApprovalReportHtml)');
})();