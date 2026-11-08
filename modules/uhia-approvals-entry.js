/* ══ UHIA «التأمين الصحي الشامل» ══ page: «موافقات التأمين الشامل» ══ counterpart of hi-approvals-entry.js
 *
 * Register / edit the UHIA cases («approvals») that the UHIA dispensing screen (uhia-dispensing.js) and the medical reports (uhia-reports.js) work on.
 *   • Table: uhia_approvals only (uhia_schema.sql) — never `approvals`, so nothing here can reach a health-insurance claim.
 *   • The approval number is OPTIONAL (blank = «بدون رقم موافقة»). When it is typed it must be unique (case / space insensitive) and is stored upper-case.
 *   • No insurance number, no «قانون الانتفاع», no insurer-format check on the number (UHIA numbers are not in the HI format).
 *   • DIAGNOSIS field (printed in the medical report). Left blank → the patient's diagnosis from another UHIA case is inherited automatically.
 *   • Issue date is required (defaults to today); expiry date is optional — a case without one never lapses and never counts as «overlapping».
 *   • Same safeguards as HI: overlap WARNING (never blocks) · duplicate-number check · who registered / last edited · search · filters · sort · paging · export.
 *   • Entry point: window.loadUhiaApprovals()   (also window.UHIAApprovals.openAddModal / openEditModal)
 */
(function () {
    'use strict';
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const U = window.RCM || {};
    const $ = id => document.getElementById(id);
    const esc = v => (U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : (U.toast ? U.toast(m, t) : console.log(m)));
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const errMsg = e => (U.errMsg ? U.errMsg(e) : (e && (e.response?.data?.message || e.message)) || String(e));
    const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    const pad = n => String(n).padStart(2, '0');
    const localISO = d => { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
    const addDaysISO = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return localISO(new Date(y, m - 1, d + n)); };
    const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
    const userId = () => window.currentUser?.user?.id || null;
    const dxClean = v => { const s = clean(v); return (s && window.HIDiagnosis && window.HIDiagnosis.cleanDx) ? window.HIDiagnosis.cleanDx(s) : s; };
    const normNum = v => String(v || '').trim().toUpperCase().replace(/\s+/g, '');
    const STATUS_AR = { active: 'سارية', expired: 'منتهية' };
    const KNOWN_BRANCHES = ['فرع القاهرة', 'فرع الجيزة', 'فرع القليوبية', 'رئاسة الهيئة', 'فرع الشرقية', 'فرع الفيوم', 'فرع بنى سويف', 'فرع المنيا', 'فرع المنوفية', 'فرع كفر الشيخ', 'فرع سوهاج', 'فرع البحيرة', 'فرع دمياط', 'فرع قنا', 'فرع الغربية'];
    const SEL_BASE = 'id,approval_number,issue_date,expiry_date,status,description,diagnosis,branch,patient_id,created_by,created_at,last_edited_by,last_edited_at,patients(id,name,national_id,patient_file_number)';
    const SORTS = {
        issue_date: { label: 'تاريخ الإصدار', col: 'issue_date' }, expiry_date: { label: 'تاريخ الانتهاء', col: 'expiry_date' },
        created_at: { label: 'تاريخ التسجيل', col: 'created_at' }, approval_number: { label: 'رقم الموافقة', col: 'approval_number' }
    };
    const L = { rows: [], total: 0, page: 1, size: 25, sort: 'created_at', dir: 'desc', seq: 0, users: {}, mounted: false };
    const M = { patient: null, saving: false, editId: null };

    /* ───────── helpers ───────── */
    const effStatus = a => (a.status === 'active' && a.expiry_date && a.expiry_date < localISO()) ? 'expired' : (a.status || 'active');
    async function userNames(ids) {
        const need = [...new Set(ids.filter(x => x && !(x in L.users)))];
        if (!need.length) return;
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=*&id=in.(${need.map(encodeURIComponent).join(',')})&limit=500`, { headers: hdrs() });
            (r.data || []).forEach(p => { L.users[p.id] = p.full_name || p.username || p.email || String(p.id).slice(0, 6); });
        } catch (_) { /* names are cosmetic */ }
        need.forEach(id => { if (!(id in L.users)) L.users[id] = String(id).slice(0, 6); });
    }
    const fmtTs = ts => { if (!ts) return ''; const d = new Date(ts); return isNaN(d) ? '' : `${localISO(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    function injectStyles() {
        if ($('uhaaStyle')) return;
        const st = document.createElement('style'); st.id = 'uhaaStyle';
        st.textContent = `.uhaa-card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
        .uhaa-lbl{display:block;font-size:12px;font-weight:700;color:#475569;margin-bottom:4px}
        .uhaa-in{width:100%;border:1px solid #cbd5e1;border-radius:10px;padding:8px 10px;font-size:13px;background:#f8fafc;box-sizing:border-box}.uhaa-in:focus{outline:none;border-color:#6366f1;background:#fff;box-shadow:0 0 0 3px rgba(99,102,241,.14)}
        .uhaa-btn{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:10px;padding:7px 14px;font-weight:700;font-size:13px;cursor:pointer}.uhaa-btn:hover{background:#f1f5f9}.uhaa-btn:disabled{opacity:.5;cursor:wait}
        .uhaa-primary{background:linear-gradient(135deg,#059669,#047857);color:#fff;border:0}.uhaa-primary:hover{background:#047857}
        .uhaa-chip{border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;border-radius:999px;padding:3px 10px;font-size:11.5px;font-weight:700;cursor:pointer}
        .uhaa-badge{display:inline-block;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:800}
        .uhaa-tbl{width:100%;border-collapse:collapse;font-size:13px}.uhaa-tbl th{background:#f1f5f9;padding:8px;text-align:right;position:sticky;top:0;font-size:12px;color:#475569;white-space:nowrap}
        .uhaa-tbl td{padding:8px;border-top:1px solid #e2e8f0;vertical-align:middle}.uhaa-tbl tr:hover td{background:#f8fafc}
        .uhaa-ov{position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9998;display:flex;align-items:center;justify-content:center;padding:14px}
        .uhaa-modal{background:#fff;border-radius:18px;width:min(720px,100%);max-height:92vh;overflow:auto;padding:20px}
        .uhaa-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
        .uhaa-res{border:1px solid #e2e8f0;border-radius:12px;margin-top:4px;max-height:240px;overflow:auto;background:#fff}
        .uhaa-res div{padding:8px 10px;cursor:pointer;border-bottom:1px solid #f1f5f9}.uhaa-res div:hover,.uhaa-res div.act{background:#eef2ff}
        .uhaa-err{color:#dc2626;font-weight:700;font-size:13px;min-height:18px;margin-top:8px}`;
        document.head.appendChild(st);
    }

    /* ───────── list ───────── */
    async function buildFilter() {
        const f = [];
        const q = clean($('uhaaQ')?.value);
        const st = $('uhaaStatus')?.value, df = $('uhaaDateField')?.value || 'issue_date', from = $('uhaaFrom')?.value, to = $('uhaaTo')?.value, dx = $('uhaaDx')?.value, nn = $('uhaaNum')?.value, br = $('uhaaBranch')?.value;
        if (q.length >= 2) {
            const parts = [];
            let ids = [];
            try { const pts = window.searchPatients ? await window.searchPatients(q, 100) : []; ids = pts.map(p => p.id).filter(x => x != null); } catch (_) { /* number search below still works */ }
            if (ids.length) parts.push(`patient_id.in.(${ids.join(',')})`);
            parts.push(`approval_number.ilike.*${encodeURIComponent(q.replace(/[*,()]/g, ' ').trim())}*`);
            f.push(`or=(${parts.join(',')})`);
        }
        const today = localISO();
        if (st === 'active') f.push('status=eq.active', `or=(expiry_date.is.null,expiry_date.gte.${today})`);
        else if (st === 'expired') f.push(`or=(status.eq.expired,and(status.eq.active,expiry_date.lt.${today}))`);
        if (from) f.push(`${df}=gte.${from}`);
        if (to) f.push(`${df}=lte.${to}`);
        if (dx === 'missing') f.push('diagnosis=is.null'); else if (dx === 'has') f.push('diagnosis=not.is.null');
        if (nn === 'none') f.push('approval_number=is.null'); else if (nn === 'has') f.push('approval_number=not.is.null');
        if (br === '__none__') f.push('branch=is.null'); else if (br) f.push(`branch=eq.${encodeURIComponent(br)}`);
        return f;
    }
    async function loadApprovals() {
        await mount();
        const box = $('uhaaList'); if (!box) return;
        const seq = ++L.seq;
        box.innerHTML = '<div class="uhaa-card" style="padding:30px;text-align:center;color:#94a3b8">جاري التحميل…</div>';
        try {
            axios.post(`${SUPABASE_URL}/rest/v1/rpc/uhia_expire_cases`, {}, { headers: hdrs() }).catch(() => { /* optional upkeep */ });
            const f = await buildFilter();
            const s = SORTS[L.sort] || SORTS.created_at;
            const url = `${SUPABASE_URL}/rest/v1/uhia_approvals?select=${SEL_BASE}${f.length ? '&' + f.join('&') : ''}&order=${s.col}.${L.dir}.nullslast,id.desc&limit=${L.size}&offset=${(L.page - 1) * L.size}`;
            const r = await axios.get(url, { headers: { ...hdrs(), Prefer: 'count=exact' } });
            if (seq !== L.seq) return;
            L.rows = r.data || [];
            const m = /\/(\d+)\s*$/.exec((r.headers && (r.headers['content-range'] || r.headers['Content-Range'])) || '');
            L.total = m ? parseInt(m[1], 10) : L.rows.length;
            await userNames(L.rows.flatMap(x => [x.created_by, x.last_edited_by]));
            if (seq !== L.seq) return;
            render();
        } catch (e) {
            if (seq !== L.seq) return;
            console.error('uhia approvals load', e);
            box.innerHTML = `<div class="uhaa-card" style="padding:20px;color:#dc2626">تعذر تحميل الحالات: ${esc(errMsg(e))}${/uhia_/.test(errMsg(e)) ? ' — هل نُفِّذ ملف uhia_schema.sql؟' : ''}</div>`;
        }
    }
    function auditCell(a) {
        const nm = id => (id && L.users[id]) || '—';
        return `<div style="font-size:11px;color:#64748b">سجّلها: <b>${esc(nm(a.created_by))}</b><div dir="ltr" style="text-align:right">${esc(fmtTs(a.created_at))}</div></div>` +
            (a.last_edited_at ? `<div style="font-size:11px;color:#b45309;margin-top:2px">آخر تعديل: <b>${esc(nm(a.last_edited_by))}</b><div dir="ltr" style="text-align:right">${esc(fmtTs(a.last_edited_at))}</div></div>` : '');
    }
    function render() {
        const box = $('uhaaList'); if (!box) return;
        const pages = Math.max(1, Math.ceil(L.total / L.size)); if (L.page > pages) L.page = pages;
        const today = localISO();
        const body = L.rows.map(a => {
            const p = a.patients || {}, st = effStatus(a), left = a.expiry_date ? daysBetween(today, a.expiry_date) : null, dx = dxClean(a.diagnosis);
            const stBadge = st === 'active' ? 'background:#dcfce7;color:#166534' : 'background:#fee2e2;color:#991b1b';
            const leftTxt = !a.expiry_date ? '<div style="font-size:11px;color:#94a3b8">بدون تاريخ انتهاء</div>'
                : (st === 'active' ? `<div style="font-size:11px;color:${left <= 14 ? '#c2410c' : '#64748b'}">متبقي ${left} يوم</div>` : `<div style="font-size:11px;color:#94a3b8">منذ ${-left} يوم</div>`);
            return `<tr>
              <td><div style="font-weight:700">${esc(p.name || 'غير محدد')}</div><div dir="ltr" style="font-size:11px;color:#64748b;text-align:right">${esc(p.national_id || '')}</div></td>
              <td>${a.approval_number ? `<span dir="ltr" style="font-family:monospace">${esc(a.approval_number)}</span> <button type="button" data-uhaa-copy="${esc(a.approval_number)}" title="نسخ" style="border:0;background:none;cursor:pointer;color:#94a3b8">⧉</button>` : '<span class="uhaa-badge" style="background:#fef3c7;color:#92400e">بدون رقم</span>'}</td>
              <td><span class="uhaa-badge" style="${stBadge}">${esc(STATUS_AR[st] || st)}</span>${leftTxt}</td>
              <td style="white-space:nowrap;font-size:12px"><div>${esc(a.issue_date || '—')}</div><div style="color:#64748b">${esc(a.expiry_date || '')}</div></td>
              <td style="max-width:230px">${dx ? `<span dir="auto" style="font-size:12px">${esc(dx)}</span>` : '<span class="uhaa-badge" style="background:#fee2e2;color:#991b1b">⚠ بدون تشخيص</span>'} <button type="button" class="uhaa-chip" data-uhaa-dx="${esc(a.id)}">${dx ? '✏️' : 'إدخال'}</button></td>
              <td style="font-size:12px;white-space:nowrap">${a.branch ? esc(a.branch) : '<span style="color:#cbd5e1">—</span>'}</td>
              <td style="white-space:nowrap">${auditCell(a)}</td>
              <td style="max-width:240px;font-size:12px;color:#475569" title="${esc(a.description || '')}">${esc((a.description || '').length > 80 ? a.description.slice(0, 80) + '…' : (a.description || ''))}</td>
              <td style="white-space:nowrap"><button type="button" class="uhaa-chip" data-uhaa-edit="${esc(a.id)}">✏️ تعديل</button></td></tr>`;
        }).join('');
        const arrow = k => L.sort === k ? (L.dir === 'asc' ? ' ▲' : ' ▼') : '';
        const th = (k, t) => `<th data-uhaa-sort="${k}" style="cursor:pointer">${t}${arrow(k)}</th>`;
        const pager = `<div style="display:flex;gap:8px;justify-content:center;align-items:center;margin-top:12px;flex-wrap:wrap">
            ${pages > 1 ? `<button type="button" class="uhaa-chip" data-uhaa-page="${Math.max(1, L.page - 1)}">السابق</button><span style="font-size:12px;color:#475569">صفحة ${L.page} من ${pages}</span><button type="button" class="uhaa-chip" data-uhaa-page="${Math.min(pages, L.page + 1)}">التالي</button>` : ''}
            <span style="font-size:12px;color:#64748b">${L.total.toLocaleString()} حالة</span></div>`;
        box.innerHTML = `<div class="uhaa-card" dir="rtl" style="overflow:hidden"><div style="overflow:auto;max-height:70vh"><table class="uhaa-tbl"><thead><tr>
            <th>المريض</th>${th('approval_number', 'رقم الموافقة')}<th>الحالة</th>${th('issue_date', 'الإصدار / الانتهاء')}<th>التشخيص</th><th>الفرع</th>${th('created_at', 'سُجِّلت / عُدِّلت')}<th>الوصف</th><th></th></tr></thead>
            <tbody>${body || '<tr><td colspan="9" style="text-align:center;color:#94a3b8;padding:30px">لا توجد نتائج</td></tr>'}</tbody></table></div></div>${pager}`;
    }
    function exportCsv() {
        const rows = L.rows; if (!rows.length) { toast('لا توجد بيانات للتصدير', 'info'); return; }
        const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
        const head = ['المريض', 'الرقم القومي', 'رقم الموافقة', 'الحالة', 'تاريخ الإصدار', 'تاريخ الانتهاء', 'التشخيص', 'الفرع', 'الوصف'];
        const lines = rows.map(a => { const p = a.patients || {}; return [p.name, p.national_id, a.approval_number, STATUS_AR[effStatus(a)], a.issue_date, a.expiry_date, dxClean(a.diagnosis), a.branch, a.description].map(q).join(','); });
        const blob = new Blob(['\ufeff' + [head.map(q).join(',')].concat(lines).join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'uhia-cases-' + localISO() + '.csv'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    }

    /* ───────── diagnosis (list chip) ───────── */
    async function pickDiagnosis(a) {
        const HD = window.HIDiagnosis, p = a.patients || {};
        let dx = null;
        if (HD && typeof HD.pick === 'function') {
            let sug = null;
            try { const k = HD.knownFor && HD.knownFor(p.national_id); sug = k ? { label: k, p: 1, tier: 'high', prec: 1, alts: [] } : (HD.suggest ? HD.suggest([a.description || ''].filter(Boolean), p.national_id, '') : null); } catch (_) { sug = null; }
            dx = await HD.pick({ title: 'تشخيص المريض (يُطبع في التقرير الطبي)', patientName: p.name, nationalId: p.national_id, approvalNumber: a.approval_number || '', sug, current: dxClean(a.diagnosis), evidence: [a.description || ''].filter(Boolean) });
        } else dx = prompt('التشخيص كما سيُطبع في التقرير الطبي — ' + (p.name || ''), dxClean(a.diagnosis));
        return dx;
    }
    async function setDiagnosis(id) {
        const a = L.rows.find(x => String(x.id) === String(id)); if (!a) return;
        let dx = await pickDiagnosis(a);
        if (dx === null || dx === undefined) return;
        dx = clean(dx); if (!dx) return;
        try {
            const h = { ...hdrs(), Prefer: 'return=minimal' };
            await axios.patch(`${SUPABASE_URL}/rest/v1/uhia_approvals?id=eq.${encodeURIComponent(a.id)}`, { diagnosis: dx }, { headers: h });
            await axios.patch(`${SUPABASE_URL}/rest/v1/uhia_approvals?patient_id=eq.${encodeURIComponent(a.patient_id)}&diagnosis=is.null`, { diagnosis: dx }, { headers: h });
            toast('تم حفظ التشخيص', 'success'); loadApprovals();
        } catch (e) { toast('تعذر حفظ التشخيص: ' + errMsg(e), 'error'); }
    }

    /* ───────── add / edit modal ───────── */
    function closeModal() { const o = $('uhaaOv'); if (o) o.remove(); document.removeEventListener('keydown', onEsc); M.patient = null; M.editId = null; M.saving = false; }
    function onEsc(e) { if (e.key === 'Escape' && !M.saving) closeModal(); }
    const branchOpts = cur => `<option value="">— بدون —</option>${KNOWN_BRANCHES.map(b => `<option value="${esc(b)}"${b === cur ? ' selected' : ''}>${esc(b)}</option>`).join('')}${cur && !KNOWN_BRANCHES.includes(cur) ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : ''}`;
    function modalHtml(edit, a) {
        const p = (a && a.patients) || {};
        return `<div class="uhaa-ov" id="uhaaOv" dir="rtl"><div class="uhaa-modal">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><h3 style="font-size:18px;font-weight:800">${edit ? '✏️ تعديل الحالة' : '➕ حالة جديدة — التأمين الشامل'}</h3><button type="button" class="uhaa-btn" id="uhaaClose">✕</button></div>
          <div style="position:relative;margin-bottom:12px"><label class="uhaa-lbl">المريض</label>
            ${edit ? `<div class="uhaa-in" style="background:#f1f5f9"><b>${esc(p.name || '')}</b> <span dir="ltr" style="color:#64748b">${esc(p.national_id || '')}</span> <span style="font-size:11px;color:#94a3b8">(المريض مقفل عند التعديل)</span></div>`
                  : `<input id="uhaaPt" class="uhaa-in" autocomplete="off" placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف"><div id="uhaaPtRes" class="uhaa-res" style="display:none"></div><div id="uhaaPtPicked" style="margin-top:4px;font-size:12.5px;color:#166534;font-weight:700"></div>`}</div>
          <div class="uhaa-grid">
            <div><label class="uhaa-lbl">رقم الموافقة <span style="color:#94a3b8;font-weight:400">(اختياري)</span></label><input id="uhaaNo" class="uhaa-in" dir="ltr" autocomplete="off" placeholder="اتركه فارغًا إن لم يوجد" value="${esc(a?.approval_number || '')}"></div>
            <div><label class="uhaa-lbl">تاريخ الإصدار</label><input id="uhaaIssue" type="date" class="uhaa-in" value="${esc(a?.issue_date || localISO())}"></div>
            <div><label class="uhaa-lbl">تاريخ الانتهاء <span style="color:#94a3b8;font-weight:400">(اختياري)</span></label><input id="uhaaExp" type="date" class="uhaa-in" value="${esc(a?.expiry_date || '')}">
              <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">${[30, 60, 90, 180, 365].map(n => `<button type="button" class="uhaa-chip" data-uhaa-dur="${n}">${n} يوم</button>`).join('')}<button type="button" class="uhaa-chip" data-uhaa-dur="0">بدون</button></div></div>
            <div><label class="uhaa-lbl">الفرع <span style="color:#94a3b8;font-weight:400">(اختياري)</span></label><select id="uhaaBr" class="uhaa-in">${branchOpts(a?.branch || '')}</select></div>
          </div>
          <div style="margin-top:12px"><label class="uhaa-lbl">التشخيص <span style="color:#94a3b8;font-weight:400">(يُطبع في التقرير الطبي — إن تُرك فارغًا يُؤخذ من حالة أخرى لنفس المريض إن وُجد)</span></label>
            <input id="uhaaDxIn" class="uhaa-in" dir="auto" autocomplete="off" value="${esc(dxClean(a?.diagnosis))}"></div>
          <div style="margin-top:12px"><label class="uhaa-lbl">الوصف <span style="color:#94a3b8;font-weight:400">(اختياري)</span></label><textarea id="uhaaDesc" class="uhaa-in" rows="3">${esc(a?.description || '')}</textarea></div>
          <div id="uhaaErr" class="uhaa-err"></div>
          <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button type="button" class="uhaa-btn" id="uhaaCancel">إلغاء</button><button type="button" class="uhaa-btn uhaa-primary" id="uhaaSave">💾 ${edit ? 'حفظ التعديل' : 'حفظ الحالة'}</button></div>
        </div></div>`;
    }
    let _ptTimer = null, _ptSeq = 0;
    function wireModal(edit, a) {
        $('uhaaClose').onclick = $('uhaaCancel').onclick = () => closeModal();
        document.addEventListener('keydown', onEsc);
        $('uhaaOv').addEventListener('click', e => {
            const d = e.target.closest && e.target.closest('[data-uhaa-dur]');
            if (d) { const n = Number(d.dataset.uhaaDur), is = $('uhaaIssue').value; $('uhaaExp').value = n && is ? addDaysISO(is, n) : ''; }
        });
        $('uhaaSave').onclick = () => save(edit, a);
        if (!edit) {
            const inp = $('uhaaPt'), res = $('uhaaPtRes');
            const pick = p => { M.patient = p; res.style.display = 'none'; $('uhaaPtPicked').textContent = `✓ ${p.name}${p.national_id ? ' — ' + p.national_id : ''}`; inp.value = ''; $('uhaaNo').focus(); };
            inp.addEventListener('input', () => {
                clearTimeout(_ptTimer);
                const term = clean(inp.value);
                if (term.length < 2) { res.style.display = 'none'; return; }
                _ptTimer = setTimeout(async () => {
                    const my = ++_ptSeq;
                    try {
                        const pts = window.searchPatients ? await window.searchPatients(term, 30) : [];
                        if (my !== _ptSeq) return;
                        res.innerHTML = pts.length ? pts.map((p, i) => `<div data-i="${i}"${i === 0 ? ' class="act"' : ''}><b>${esc(p.name)}</b> <span dir="ltr" style="color:#64748b;font-size:12px">${esc(p.national_id || '')}${p.patient_file_number ? ' · ' + esc(p.patient_file_number) : ''}</span></div>`).join('') : '<div style="color:#94a3b8;cursor:default">لا توجد نتائج</div>';
                        res.style.display = ''; res._pts = pts;
                    } catch (e) { res.innerHTML = '<div style="color:#dc2626">خطأ في البحث</div>'; res.style.display = ''; }
                }, 280);
            });
            res.addEventListener('click', e => { const d = e.target.closest('[data-i]'); if (d && res._pts) pick(res._pts[Number(d.dataset.i)]); });
            inp.addEventListener('keydown', e => { if (e.key === 'Enter' && res._pts && res.style.display !== 'none' && res._pts.length) { e.preventDefault(); pick(res._pts[0]); } });
            inp.focus();
        } else $('uhaaNo').focus();
    }
    function openAddModal() {
        injectStyles(); closeModal(); M.patient = null; M.editId = null;
        document.body.insertAdjacentHTML('beforeend', modalHtml(false, null)); wireModal(false, null);
    }
    async function openEditModal(id) {
        injectStyles(); closeModal();
        let a = L.rows.find(x => String(x.id) === String(id));
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/uhia_approvals?select=${SEL_BASE}&id=eq.${encodeURIComponent(id)}&limit=1`, { headers: hdrs() });
            if (r.data && r.data[0]) a = r.data[0];
        } catch (_) { /* fall back to the row in the list */ }
        if (!a) { toast('تعذر فتح الحالة', 'error'); return; }
        M.editId = a.id; M.patient = a.patients || { id: a.patient_id };
        document.body.insertAdjacentHTML('beforeend', modalHtml(true, a)); wireModal(true, a);
    }
    async function save(edit, orig) {
        if (M.saving) return;
        const err = m => { const el = $('uhaaErr'); if (el) el.textContent = m || ''; return false; };
        err('');
        const pid = edit ? orig.patient_id : M.patient?.id;
        const no = normNum($('uhaaNo').value) || null, issue = $('uhaaIssue').value, exp = $('uhaaExp').value || null, br = $('uhaaBr').value || null;
        const desc = clean($('uhaaDesc').value) || null;
        let dx = clean($('uhaaDxIn').value) || null;
        if (!pid) return err('اختر المريض أولًا');
        if (!issue) return err('أدخل تاريخ الإصدار');
        if (exp && exp < issue) return err('تاريخ الانتهاء قبل تاريخ الإصدار');
        if (issue.slice(0, 4) !== String(new Date().getFullYear()) && !confirm(`سنة تاريخ الإصدار (${issue.slice(0, 4)}) تختلف عن السنة الحالية. متابعة؟`)) return;
        M.saving = true; const btn = $('uhaaSave'); btn.disabled = true;
        try {
            if (no) {                                                    // unique when present (case-insensitive, like the unique index)
                const d = await axios.get(`${SUPABASE_URL}/rest/v1/uhia_approvals?select=id&approval_number=ilike.${encodeURIComponent(no.replace(/[*,()]/g, ''))}&limit=5`, { headers: hdrs() });
                if ((d.data || []).some(x => !edit || String(x.id) !== String(orig.id))) return err('رقم الموافقة مسجل بالفعل');
            }
            try {                                                        // overlap WARNING — never blocks
                const ov = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/uhia_overlapping_approvals`, { p_patient_id: parseInt(pid, 10), p_issue: issue, p_expiry: exp, p_exclude: edit ? orig.id : null }, { headers: hdrs() });
                const list = ov.data || [];
                if (list.length) {
                    const txt = list.slice(0, 5).map(a => `• ${a.approval_number || 'بدون رقم'} (${a.issue_date} ← ${a.expiry_date})${a.description ? ' — ' + a.description : ''}`).join('\n');
                    if (!confirm(`⚠ لهذا المريض حالة أخرى تتداخل مع نفس الفترة:\n${txt}\n\nهل تريد الحفظ رغم التداخل؟`)) return;
                }
            } catch (_) { /* optional safeguard */ }
            if (!dx) {                                                   // inherit the patient's diagnosis from another UHIA case
                try {
                    const o = await axios.get(`${SUPABASE_URL}/rest/v1/uhia_approvals?select=diagnosis&patient_id=eq.${parseInt(pid, 10)}&diagnosis=not.is.null&order=id.desc&limit=1`, { headers: hdrs() });
                    dx = (o.data && o.data[0] && dxClean(o.data[0].diagnosis)) || null;
                } catch (_) { /* optional */ }
            }
            const status = (exp && exp < localISO()) ? 'expired' : 'active';
            const body = { approval_number: no, issue_date: issue, expiry_date: exp, status, description: desc, diagnosis: dx, branch: br };
            if (edit) await axios.patch(`${SUPABASE_URL}/rest/v1/uhia_approvals?id=eq.${encodeURIComponent(orig.id)}`, { ...body, last_edited_by: userId() }, { headers: { ...hdrs(), Prefer: 'return=minimal' } });
            else await axios.post(`${SUPABASE_URL}/rest/v1/uhia_approvals`, { ...body, patient_id: parseInt(pid, 10), created_by: userId() }, { headers: { ...hdrs(), Prefer: 'return=minimal' } });
            closeModal();
            toast(edit ? 'تم حفظ التعديل' : 'تمت إضافة الحالة', 'success');
            await loadApprovals();
        } catch (e) {
            const m = errMsg(e);
            err(e?.response?.status === 409 || /duplicate|unique/i.test(m) ? 'رقم الموافقة مسجل بالفعل' : 'خطأ في الحفظ: ' + m);
        } finally { M.saving = false; const b = $('uhaaSave'); if (b) b.disabled = false; }
    }

    /* ───────── screen ───────── */
    async function mount() {
        let sec = $('uhiaApprovalsSection');
        if (!sec) {
            const c = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main .flex-1') || document.querySelector('main') || document.body;
            sec = document.createElement('div'); sec.id = 'uhiaApprovalsSection'; sec.className = 'section hidden'; c.appendChild(sec);
        }
        injectStyles();
        if (L.mounted && $('uhaaList')) return;
        sec.innerHTML = `<div class="uhaa-card" dir="rtl" style="padding:16px;margin-bottom:14px">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
              <div style="font-size:18px;font-weight:800">🗂 حالات التأمين الصحي الشامل (UHIA)</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" id="uhaaExport" class="uhaa-btn">⬇ تصدير CSV</button><button type="button" id="uhaaNew" class="uhaa-btn uhaa-primary">➕ حالة جديدة</button></div></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;align-items:end">
              <div style="grid-column:span 2;min-width:220px"><label class="uhaa-lbl">بحث (اسم / رقم قومي / رقم ملف / رقم موافقة)</label><input id="uhaaQ" class="uhaa-in" autocomplete="off" placeholder="اكتب للبحث"></div>
              <div><label class="uhaa-lbl">الحالة</label><select id="uhaaStatus" class="uhaa-in"><option value="all">الكل</option><option value="active">سارية</option><option value="expired">منتهية</option></select></div>
              <div><label class="uhaa-lbl">رقم الموافقة</label><select id="uhaaNum" class="uhaa-in"><option value="all">الكل</option><option value="has">له رقم</option><option value="none">بدون رقم</option></select></div>
              <div><label class="uhaa-lbl">التشخيص</label><select id="uhaaDx" class="uhaa-in"><option value="all">الكل</option><option value="missing">بدون تشخيص</option><option value="has">له تشخيص</option></select></div>
              <div><label class="uhaa-lbl">الفرع</label><select id="uhaaBranch" class="uhaa-in"><option value="">الكل</option><option value="__none__">بدون فرع</option>${KNOWN_BRANCHES.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join('')}</select></div>
              <div><label class="uhaa-lbl">فلتر التاريخ</label><select id="uhaaDateField" class="uhaa-in"><option value="issue_date">تاريخ الإصدار</option><option value="expiry_date">تاريخ الانتهاء</option><option value="created_at">تاريخ التسجيل</option></select></div>
              <div><label class="uhaa-lbl">من</label><input id="uhaaFrom" type="date" class="uhaa-in"></div>
              <div><label class="uhaa-lbl">إلى</label><input id="uhaaTo" type="date" class="uhaa-in"></div>
              <div><label class="uhaa-lbl">ترتيب</label><div style="display:flex;gap:6px"><select id="uhaaSort" class="uhaa-in">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}"${k === L.sort ? ' selected' : ''}>${v.label}</option>`).join('')}</select><button type="button" id="uhaaDir" class="uhaa-btn">${L.dir === 'asc' ? '↑' : '↓'}</button></div></div>
              <div><label class="uhaa-lbl">عدد الصفوف</label><select id="uhaaSize" class="uhaa-in"><option>25</option><option>50</option><option>100</option><option>250</option></select></div>
              <div><button type="button" id="uhaaReset" class="uhaa-btn" style="width:100%">إعادة ضبط</button></div>
            </div></div><div id="uhaaList"></div>`;
        const go = () => { L.page = 1; loadApprovals(); };
        let t; $('uhaaQ').addEventListener('input', () => { clearTimeout(t); t = setTimeout(go, 350); });
        $('uhaaQ').addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(t); go(); } });
        ['uhaaStatus', 'uhaaNum', 'uhaaDx', 'uhaaBranch', 'uhaaDateField', 'uhaaFrom', 'uhaaTo'].forEach(id => $(id).addEventListener('change', go));
        $('uhaaSort').addEventListener('change', () => { L.sort = $('uhaaSort').value; go(); });
        $('uhaaDir').addEventListener('click', () => { L.dir = L.dir === 'asc' ? 'desc' : 'asc'; $('uhaaDir').textContent = L.dir === 'asc' ? '↑' : '↓'; go(); });
        $('uhaaSize').addEventListener('change', () => { L.size = Number($('uhaaSize').value) || 25; go(); });
        $('uhaaReset').addEventListener('click', () => {
            ['uhaaQ', 'uhaaFrom', 'uhaaTo'].forEach(id => { $(id).value = ''; });
            $('uhaaStatus').value = 'all'; $('uhaaNum').value = 'all'; $('uhaaDx').value = 'all'; $('uhaaBranch').value = ''; $('uhaaDateField').value = 'issue_date';
            L.sort = 'created_at'; L.dir = 'desc'; $('uhaaSort').value = L.sort; $('uhaaDir').textContent = '↓'; go();
        });
        $('uhaaNew').addEventListener('click', openAddModal);
        $('uhaaExport').addEventListener('click', exportCsv);
        $('uhaaList').addEventListener('click', e => {
            const t2 = e.target;
            const ed = t2.closest('[data-uhaa-edit]'); if (ed) { openEditModal(ed.dataset.uhaaEdit); return; }
            const dx = t2.closest('[data-uhaa-dx]'); if (dx) { setDiagnosis(dx.dataset.uhaaDx); return; }
            const cp = t2.closest('[data-uhaa-copy]'); if (cp) { try { navigator.clipboard.writeText(cp.dataset.uhaaCopy); toast('تم النسخ', 'success'); } catch (_) { /* clipboard may be blocked */ } return; }
            const pg = t2.closest('[data-uhaa-page]'); if (pg) { L.page = Number(pg.dataset.uhaaPage); loadApprovals(); return; }
            const so = t2.closest('[data-uhaa-sort]'); if (so) { const k = so.dataset.uhaaSort; if (L.sort === k) L.dir = L.dir === 'asc' ? 'desc' : 'asc'; else { L.sort = k; L.dir = 'desc'; } $('uhaaSort').value = k; $('uhaaDir').textContent = L.dir === 'asc' ? '↑' : '↓'; L.page = 1; loadApprovals(); }
        });
        L.mounted = true;
    }
    window.loadUhiaApprovals = loadApprovals;
    window.UHIAApprovals = { openAddModal, openEditModal, reload: loadApprovals, _state: L };
    window.uhiaApprovalsReady = true;
    console.log('✅ UHIA Approvals Entry module ready (approval number optional · no insurance data · own tables uhia_*)');
})();
