/**
 * revenue-reconcile.js — compares revenue_audit_entries with revenue_entries (read-only on revenue_entries).
 * Matching lives in revenue-reconcile-core.js. Review decisions are stored in revenue_audit_findings;
 * corrections are made by people in the revenue module, never by this screen.
 */
(function () {
    'use strict';
    const API = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1';
    const SECTION = 'revenuereconcileSection', MODULE = 'revenuereconcile';
    const COLS = 'id,patient_id,revenue_date,department_id,sub_department_id,economy_actual_department_id,providing_department_id,'
        + 'financial_category_id,total_value,service_type,service_type_other,contractor_name,surgery_service_kind,created_by,patients(name,national_id)';
    const STATUS_AR = { EXACT: 'مطابق', MISMATCH: 'اختلاف', MISSING_IN_ORIGINAL: 'غير مسجل في RCM', MISSING_IN_AUDIT: 'غير مدقق',
        POTENTIAL_DUPLICATE: 'تكرار محتمل', REVIEW: 'يحتاج مراجعة' };
    const FIELD_AR = { main_department: 'القسم الرئيسي', sub_department: 'القسم المقدِّم', service_type: 'نوع الخدمة', financial_category: 'الفئة المالية', surgery_kind: 'جراحه/مناظير' };
    const REVIEW_AR = { open: 'مفتوح', correction_requested: 'مطلوب تصحيح', corrected: 'تم التصحيح', accepted: 'مقبول', dismissed: 'مستبعد' };
    const MAX_SHOWN = 500;

    let depts = [], cats = [], users = {}, assignments = [], reviews = {}, result = null, shown = [];
    const $ = id => document.getElementById(id);
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const hdr = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => window.showToast && window.showToast(m, t);
    const get = async path => (await axios.get(`${API}/${path}`, { headers: hdr() })).data || [];
    const can = f => !window.AccessControl || window.AccessControl.canUse(MODULE, f);
    const iso = d => d.toLocaleDateString('en-CA');
    const shift = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return iso(d); };
    const dn = id => depts.find(d => d.id === Number(id))?.name_ar || '-';
    const cn = id => cats.find(c => c.id === Number(id))?.category_name || '-';
    const money = v => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

    const rpc = async (fn, body, qs = '') => (await axios.post(`${API}/rpc/${fn}${qs}`, body, { headers: hdr() })).data || [];
    // RCM rows come through a function that checks the module grant, so the user's role does not hide any.
    async function originals(p_from, p_to) {
        const out = [];
        for (let offset = 0; ; offset += 1000) {
            const page = await rpc('revenue_audit_original_entries', { p_from, p_to }, `?limit=1000&offset=${offset}`);
            out.push(...page);
            if (page.length < 1000) return out;
        }
    }

    async function all(path) {
        const out = [];
        for (let offset = 0; ; offset += 1000) {
            const page = await get(`${path}&order=id.asc&limit=1000&offset=${offset}`);
            out.push(...page);
            if (page.length < 1000) return out;
        }
    }

    const rowsOf = (f, side) => [].concat(f[side] || []);
    const everyRow = f => rowsOf(f, 'audit').concat(rowsOf(f, 'original'));
    const snapshot = f => everyRow(f).map(r => [r.id, r.revenue_date, r.department_id, r.financial_category_id, r.service_type, r.total_value].join(':')).join(';');

    async function run() {
        const from = $('rrFrom').value, to = $('rrTo').value;
        if (!from || !to || from > to) { toast('اختر فترة صحيحة', 'error'); return; }
        const dept = $('rrDept').value;
        const Core = window.RevenueReconcileCore;
        $('rrBody').innerHTML = '<tr><td colspan="8" class="p-6 text-center text-gray-400">جاري المطابقة...</td></tr>';
        try {
            // Load a few extra days on both sides so near-date pairs at the edges are not reported as missing.
            const pad = Core.DEFAULTS.dateWindowDays;
            const range = `revenue_date=gte.${shift(from, -pad)}&revenue_date=lte.${shift(to, pad)}`;
            const [audit, original, sat, saved] = await Promise.all([
                all(`revenue_audit_entries?select=${COLS}&deleted_at=is.null&${range}`),
                originals(shift(from, -pad), shift(to, pad)),
                get('patients?select=id&name=eq.Satellite%20Daycare%20Patient&order=id.asc&limit=1'),
                get('revenue_audit_findings?select=*'),
            ]);
            reviews = Object.fromEntries(saved.map(r => [r.pair_key, r]));
            const r = Core.reconcile(audit, original, { satellitePatientId: sat[0]?.id ?? null,
                satelliteDeptIds: depts.filter(d => d.name_ar === 'Satellite Daycare').map(d => d.id) });
            const assigned = new Set(assignments.map(a => Number(a.department_id)));
            const inScope = id => dept === 'all' ? true : dept === 'audited' ? assigned.has(Number(id)) : Number(dept) === Number(id);
            const inRange = d => d >= from && d <= to;
            // Scope is applied AFTER matching, so an entry filed under the wrong department is still paired.
            const findings = r.findings.filter(f => everyRow(f).some(x => inRange(x.revenue_date)) && everyRow(f).some(x => inScope(x.department_id)));
            result = { from, to, findings, satellite: r.satellite.filter(s => inRange(s.date) && inScope(s.department_id)),
                summary: Core.summarise(findings, r.stats) };
            render();
        } catch (e) {
            console.error(e); result = null;
            $('rrBody').innerHTML = `<tr><td colspan="8" class="p-6 text-center text-red-600">تعذرت المطابقة: ${esc(e.response?.data?.message || e.message)}</td></tr>`;
        }
    }

    const describe = r => `<div>${esc(r.revenue_date)} · <b>${money(r.total_value)}</b></div>
        <div class="text-xs text-gray-600">${esc(dn(r.department_id))} / ${esc(dn(r.economy_actual_department_id ?? r.providing_department_id ?? r.department_id))}
        / ${esc(r.service_type === 'أخرى' ? r.service_type_other : r.service_type || '-')} / ${esc(cn(r.financial_category_id))}</div>
        <div class="text-xs text-gray-400">${esc(users[r.created_by] || '')} #${r.id}</div>`;
    const diffText = f => [
        ...(f.fields || []).map(x => FIELD_AR[x] || x),
        ...(f.flags?.includes('VALUE') ? [`القيمة (${f.valueDelta > 0 ? '+' : ''}${money(f.valueDelta)})`] : []),
        ...(f.flags?.includes('DATE') ? [`التاريخ (${f.dateDiffDays} يوم)`] : []),
        ...(f.flags?.includes('SAME_SOURCE_REPEAT') ? ['مكرر بنفس المصدر'] : []),
    ].join('، ');

    function render() {
        const s = result.summary;
        const card = (label, n, sub) => `<div class="bg-white rounded-lg shadow p-3"><div class="text-xs text-gray-500">${label}</div><div class="text-xl font-bold">${n}</div><div class="text-xs text-gray-500">${sub || ''}</div></div>`;
        $('rrCards').innerHTML = Object.keys(STATUS_AR).map(k => card(STATUS_AR[k], s.counts[k],
            k === 'MISSING_IN_ORIGINAL' ? money(s.values.missingInOriginal) + ' ج.م' : k === 'MISSING_IN_AUDIT' ? money(s.values.missingInAudit) + ' ج.م'
            : k === 'MISMATCH' ? 'صافي فرق ' + money(s.values.matchedValueGap) + ' ج.م' : '')).join('');
        const st = $('rrStatus').value, term = $('rrSearch').value.trim().toLowerCase();
        shown = result.findings.filter(f => (st === 'all' ? true : st === 'issues' ? f.status !== 'EXACT' : f.status === st)
            && (!term || everyRow(f).some(r => `${r.patients?.name} ${r.patients?.national_id}`.toLowerCase().includes(term))));
        const editable = can('review');
        $('rrBody').innerHTML = shown.slice(0, MAX_SHOWN).map((f, i) => {
            const p = everyRow(f)[0].patients || {}, rv = reviews[f.key];
            const stale = rv && rv.snapshot !== snapshot(f);
            return `<tr class="border-b align-top"><td class="p-2 font-semibold">${STATUS_AR[f.status]}</td>
                <td class="p-2">${esc(p.name || '-')}<div class="text-xs text-gray-400">${esc(p.national_id || '')}</div></td>
                <td class="p-2">${rowsOf(f, 'audit').map(describe).join('<hr>') || '—'}</td>
                <td class="p-2">${rowsOf(f, 'original').map(describe).join('<hr>') || '—'}</td>
                <td class="p-2 text-xs">${esc(diffText(f))}</td>
                <td class="p-2"><select id="rrS${i}" class="border rounded p-1 text-xs" ${editable ? '' : 'disabled'}>${Object.entries(REVIEW_AR).map(([k, v]) => `<option value="${k}" ${k === (rv?.status || 'open') ? 'selected' : ''}>${v}</option>`).join('')}</select>
                    ${stale ? '<div class="text-xs text-amber-600">تغيّرت القيود بعد المراجعة</div>' : ''}</td>
                <td class="p-2"><input id="rrN${i}" class="border rounded p-1 text-xs w-40" value="${esc(rv?.note || '')}" ${editable ? '' : 'disabled'}></td>
                <td class="p-2">${editable ? `<button class="text-indigo-600 text-xs underline" onclick="RevenueReconcile.save(${i})">حفظ</button>` : ''}</td></tr>`;
        }).join('') || '<tr><td colspan="8" class="p-6 text-center text-gray-400">لا توجد نتائج</td></tr>';
        $('rrNote').textContent = shown.length > MAX_SHOWN ? `يظهر أول ${MAX_SHOWN} من ${shown.length} — ضيّق الفلاتر أو صدّر Excel.` : `${shown.length} نتيجة`;
        $('rrSat').innerHTML = result.satellite.length ? '<h3 class="font-bold mb-2">Satellite Daycare (إجماليات يومية)</h3>' + result.satellite.map(x =>
            `<div class="text-sm border-b py-1">${esc(x.date)} — ${esc(x.contractor)}: تدقيق ${x.auditCount} / ${money(x.auditValue)} · RCM ${x.originalCount} / ${money(x.originalValue)} · فرق ${money(x.valueDiff)}</div>`).join('') : '';
    }

    async function save(i) {
        const f = shown[i];
        const row = { pair_key: f.key, finding_type: f.status, status: $('rrS' + i).value, note: $('rrN' + i).value.trim() || null, snapshot: snapshot(f) };
        try {
            await axios.post(`${API}/revenue_audit_findings?on_conflict=pair_key`, row, { headers: { ...hdr(), Prefer: 'resolution=merge-duplicates' } });
            reviews[f.key] = row; toast('تم حفظ المراجعة', 'success');
        } catch (e) { toast('تعذر الحفظ: ' + (e.response?.data?.message || e.message), 'error'); }
    }

    function exportXlsx() {
        if (!result || !window.XLSX) { toast('شغّل المطابقة أولاً', 'error'); return; }
        const side = (p, r) => ({ [p + ' رقم القيد']: r?.id, [p + ' التاريخ']: r?.revenue_date, [p + ' القيمة']: r ? Number(r.total_value) : '',
            [p + ' القسم']: r ? dn(r.department_id) : '', [p + ' الخدمة']: r?.service_type, [p + ' الفئة']: r ? cn(r.financial_category_id) : '', [p + ' المستخدم']: r ? users[r.created_by] : '' });
        const data = [];
        shown.forEach(f => {
            const a = rowsOf(f, 'audit'), o = rowsOf(f, 'original');
            for (let k = 0; k < Math.max(a.length, o.length); k++) {
                const p = (a[k] || o[k]).patients || {};
                data.push({ 'النتيجة': STATUS_AR[f.status], 'المريض': p.name, 'الرقم القومي': p.national_id, 'الاختلافات': diffText(f), ...side('تدقيق', a[k]), ...side('RCM', o[k]),
                    'المراجعة': REVIEW_AR[reviews[f.key]?.status || 'open'], 'ملاحظة': reviews[f.key]?.note });
            }
        });
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'reconciliation');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(result.satellite), 'satellite');
        XLSX.writeFile(wb, `revenue_reconciliation_${result.from}_${result.to}.xlsx`);
    }

    function renderAssignments() {
        const box = $('rrAssign');
        if (!box) return;
        box.innerHTML = Object.entries(users).filter(([id]) => auditors.has(id)).map(([id, name]) => `<div class="border-b py-2"><b class="text-sm">${esc(name)}</b><div class="flex flex-wrap gap-3 mt-1">${depts.map(d =>
            `<label class="text-xs"><input type="checkbox" data-u="${esc(id)}" data-d="${d.id}" ${assignments.some(a => a.user_id === id && Number(a.department_id) === d.id) ? 'checked' : ''}> ${esc(d.name_ar)}</label>`).join('')}</div></div>`).join('')
            || '<p class="text-sm text-gray-500">لا يوجد مستخدم مُنح «إدخال تدقيق الإيرادات» بعد.</p>';
        box.querySelectorAll('input').forEach(c => c.onchange = async () => {
            const user_id = c.dataset.u, department_id = Number(c.dataset.d);
            try {
                if (c.checked) await axios.post(`${API}/revenue_audit_assignments`, { user_id, department_id }, { headers: hdr() });
                else await axios.delete(`${API}/revenue_audit_assignments?user_id=eq.${user_id}&department_id=eq.${department_id}`, { headers: hdr() });
                assignments = await get('revenue_audit_assignments?select=user_id,department_id');
            } catch (e) { c.checked = !c.checked; toast('تعذر تعديل الإسناد: ' + (e.response?.data?.message || e.message), 'error'); }
        });
    }

    let auditors = new Set();
    async function load() {
        if (window.AccessControl?.guard && !window.AccessControl.guard(SECTION, MODULE, 'مطابقة تدقيق الإيرادات')) return false;
        const el = $(SECTION);
        if (!el) return false;
        el.classList.remove('hidden');
        if (el.dataset.built) return;
        try {
            const [d, c, profiles, a] = await Promise.all([
                get('departments?select=id,name_ar&order=name_ar.asc'), get('financial_categories?select=id,category_name'),
                rpc('revenue_audit_directory', {}), get('revenue_audit_assignments?select=user_id,department_id'),
            ]);
            depts = d; cats = c; assignments = a;
            users = Object.fromEntries(profiles.map(p => [p.id, p.full_name || p.id]));
            auditors = new Set(profiles.filter(p => p.is_auditor).map(p => p.id));
        } catch (e) { el.innerHTML = `<div class="p-6 text-red-600">تعذر التحميل: ${esc(e.response?.data?.message || e.message)}</div>`; return; }
        el.dataset.built = '1';
        const today = new Date();
        el.innerHTML = `<div class="bg-white rounded-xl shadow p-5">
            <h2 class="text-2xl font-bold mb-3">مطابقة تدقيق الإيرادات</h2>
            <div class="flex flex-wrap gap-2 mb-3 text-sm">
                <input type="date" id="rrFrom" value="${iso(new Date(today.getFullYear(), today.getMonth(), 1))}" class="border rounded p-2">
                <input type="date" id="rrTo" value="${iso(today)}" class="border rounded p-2">
                <select id="rrDept" class="border rounded p-2"><option value="audited">الأقسام الخاضعة للتدقيق</option><option value="all">كل الأقسام</option>${depts.map(d => `<option value="${d.id}">${esc(d.name_ar)}</option>`).join('')}</select>
                <button id="rrRun" class="bg-indigo-600 text-white rounded px-4">مطابقة</button>
                <select id="rrStatus" class="border rounded p-2"><option value="issues">كل ما يحتاج متابعة</option><option value="all">الكل</option>${Object.entries(STATUS_AR).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
                <input id="rrSearch" placeholder="اسم / رقم قومي" class="border rounded p-2">
                <button id="rrExport" class="bg-emerald-600 text-white rounded px-4">Excel</button>
            </div>
            <div id="rrCards" class="grid grid-cols-2 md:grid-cols-6 gap-2 mb-3"></div>
            <p id="rrNote" class="text-sm text-gray-500 mb-2"></p>
            <div class="overflow-x-auto"><table class="w-full text-sm text-right"><thead class="bg-gray-100"><tr>${['النتيجة', 'المريض', 'تدقيق', 'RCM', 'الاختلافات', 'المراجعة', 'ملاحظة', ''].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody id="rrBody"></tbody></table></div>
            <div id="rrSat" class="mt-4"></div>
            ${can('assign') ? '<details class="mt-5"><summary class="cursor-pointer font-bold">إسناد الأقسام للمدققين</summary><div id="rrAssign" class="mt-2"></div></details>' : ''}
        </div>`;
        $('rrRun').onclick = run; $('rrExport').onclick = exportXlsx;
        $('rrStatus').onchange = () => result && render(); $('rrSearch').oninput = () => result && render();
        renderAssignments();
    }

    window.RevenueReconcile = { save, run };
    window.loadRevenueReconcile = load;
    window.revenueReconcileReady = true;
})();
