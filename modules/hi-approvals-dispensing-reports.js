/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «تقارير الموافقات والصرف» · formerly reports.js ══ */
/**
 * Reports Module — Approvals, Purchases & Items Reports
 * Patched: all filtering server-side (kept) + escaped output (XSS), paged fetch up to a hard cap
 * with a visible "truncated" notice (was a silent limit=2000), 0 values no longer shown as '-',
 * numeric totals computed safely, date-range validation, stale-response guard,
 * Excel export: safe filename (no ':'), formula-injection neutralised.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
    const num = v => (U && U.num ? U.num(v) : (Number(v) || 0));
    const round2 = v => (U && U.round2 ? U.round2(v) : Math.round((Number(v) + Number.EPSILON) * 100) / 100);
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));

    // one definition of "today" for the whole workflow (local calendar date — see hi-ui.js)
    const today = () => (window.HIUI ? window.HIUI.today() : (U && U.localISODate ? U.localISODate() : new Date().toLocaleDateString('en-CA')));
    const fmtD = v => (window.HIUI && /^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? window.HIUI.fmtDate(v) : v);

    const PAGE = 1000;                 // PostgREST max rows per response
    const HARD_CAP = 10000;            // beyond this the report asks the user to narrow the range

    let currentReportType = 'approvals';
    let currentReportData = [];
    let _seq = 0;

    function canView() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('reports');
        return typeof window.hasPermission === 'function' ? window.hasPermission('view_reports') : true;
    }

    // Paged GET with a cap. Returns {rows, truncated}
    async function getCapped(url) {
        const rows = [];
        for (let from = 0; from < HARD_CAP; from += PAGE) {
            const r = await axios.get(url, {
                headers: { ...window.getHeaders(), Range: `${from}-${from + PAGE - 1}`, 'Range-Unit': 'items' }
            });
            const part = r.data || [];
            rows.push(...part);
            if (part.length < PAGE) return { rows, truncated: false };
        }
        return { rows, truncated: true };
    }

    function setReportTab(tab) {
        currentReportType = tab;
        document.getElementById('tabApprovalsBtn').classList.toggle('active', tab === 'approvals');
        document.getElementById('tabPurchasesBtn').classList.toggle('active', tab === 'purchases');
        document.getElementById('tabItemsBtn').classList.toggle('active', tab === 'items');
        document.getElementById('itemFilterDiv').classList.toggle('hidden', tab !== 'items');
        generateReport();
    }

    async function generateReport() {
        const startDate = document.getElementById('reportStartDate').value;
        const endDate   = document.getElementById('reportEndDate').value;
        const status    = document.getElementById('reportApprovalStatus')?.value || 'all';
        const itemId    = document.getElementById('reportItemFilter')?.value || '';
        const container = document.getElementById('reportResults');

        if (!canView()) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty warn">غير مصرح لك بعرض التقارير</div></div>';
            return;
        }

        // Require at least one date bound to avoid full-table scans
        if (!startDate && !endDate) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty warn">الرجاء تحديد نطاق تاريخ للبحث</div></div>';
            return;
        }
        if (startDate && endDate && startDate > endDate) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty warn">تاريخ البداية بعد تاريخ النهاية</div></div>';
            return;
        }

        const seq = ++_seq;
        container.innerHTML = '<div class="hiu-card"><div class="hiu-empty"><span class="hiu-spin"></span><div style="margin-top:8px">جاري تحميل البيانات...</div></div></div>';

        let results = [];
        let truncated = false;
        try {
            if (currentReportType === 'approvals') {
                let url = `${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,issue_date,expiry_date,status,description,diagnosis,usufruct_law,patients(name,national_id,insurance_number,usufruct_law),profiles(full_name)`;
                if (status === 'expired') url += `&or=(status.eq.expired,expiry_date.lt.${today()})`;       // date-based: the stored status can lag
                else if (status === 'active') url += `&status=eq.active&expiry_date=gte.${today()}`;
                else if (status !== 'all') url += `&status=eq.${encodeURIComponent(status)}`;
                if (startDate) url += `&issue_date=gte.${encodeURIComponent(startDate)}`;
                if (endDate)   url += `&issue_date=lte.${encodeURIComponent(endDate)}`;
                url += '&order=issue_date.desc,id.desc';

                let r;
                try { r = await getCapped(url); }
                catch (e) {                                       // diagnosis column not created yet (hi_workflow_v6.sql) → report without it
                    if (!/diagnosis|42703/i.test(String(e?.response?.data?.code || '') + String(e?.response?.data?.message || e?.message || ''))) throw e;
                    r = await getCapped(url.replace('description,diagnosis,usufruct_law,', 'description,'));
                }
                truncated = r.truncated;
                results = r.rows.map(a => ({
                    'رقم الموافقة':      a.approval_number,
                    'المريض':            a.patients?.name,
                    'الرقم القومي':      a.patients?.national_id,
                    'تاريخ الإصدار':     a.issue_date,
                    'تاريخ الانتهاء':    a.expiry_date,
                    'الرقم التأميني':    a.patients?.insurance_number || '',
                    'قانون الانتفاع':    a.usufruct_law || a.patients?.usufruct_law || '',
                    'الحالة':            a.status === 'sent_to_insurance' ? 'أُرسلت للتأمين' : ((a.status === 'expired' || (a.expiry_date && a.expiry_date < today())) ? 'منتهية' : 'سارية'),
                    'التشخيص':           a.diagnosis || '',
                    'الوصف':             a.description || '',
                    'تم الإدخال بواسطة': a.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').textContent = 'تقرير الموافقات';

            } else if (currentReportType === 'purchases') {
                let url = `${SUPABASE_URL}/rest/v1/purchases?select=id,service_date,quantity,unit_price,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,approvals(approval_number,patients(name,national_id)),service_items_backup(item_name),profiles(full_name)`;
                url += '&is_refunded=not.is.true';           // refunded rows are not real spend
                if (startDate) url += `&service_date=gte.${encodeURIComponent(startDate)}`;
                if (endDate)   url += `&service_date=lte.${encodeURIComponent(endDate)}`;
                url += '&order=service_date.desc,id.desc';

                const r = await getCapped(url);
                truncated = r.truncated;
                results = r.rows.map(p => ({
                    'تاريخ الصرف':       p.service_date,
                    'المريض':            p.approvals?.patients?.name,
                    'الرقم القومي':      p.approvals?.patients?.national_id,
                    'رقم الموافقة':      p.approvals?.approval_number,
                    'الصنف':             p.custom_item_name ? p.custom_item_name + ' (صنف آخر' + (p.custom_type?.type_name ? ' · ' + p.custom_type.type_name : '') + ')' : p.service_items_backup?.item_name,
                    'فترة الإقامة':      (p.stay_from && p.stay_to) ? `${p.stay_from} ← ${p.stay_to}` : '',
                    'الكمية':            p.quantity,
                    'سعر الوحدة':        p.unit_price,
                    'الإجمالي':          round2(num(p.quantity) * num(p.unit_price)).toFixed(2),
                    'تم الصرف بواسطة':  p.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').textContent = 'تقرير المشتريات والصرف';

            } else if (currentReportType === 'items') {
                let url = `${SUPABASE_URL}/rest/v1/purchases?select=id,service_date,quantity,unit_price,service_item_id,custom_item_name,custom_type_id,custom_type:service_types!custom_type_id(type_name),stay_from,stay_to,approvals(patients(name,national_id)),service_items_backup(item_name),profiles(full_name)`;
                url += '&is_refunded=not.is.true';
                if (itemId)    url += `&service_item_id=eq.${encodeURIComponent(itemId)}`;
                if (startDate) url += `&service_date=gte.${encodeURIComponent(startDate)}`;
                if (endDate)   url += `&service_date=lte.${encodeURIComponent(endDate)}`;
                url += '&order=service_date.desc,id.desc';

                const r = await getCapped(url);
                truncated = r.truncated;
                results = r.rows.map(p => ({
                    'الصنف':        p.custom_item_name ? p.custom_item_name + ' (صنف آخر)' : p.service_items_backup?.item_name,
                    'تاريخ الصرف': p.service_date,
                    'المريض':       p.approvals?.patients?.name,
                    'فترة الإقامة': (p.stay_from && p.stay_to) ? `${p.stay_from} ← ${p.stay_to}` : '',
                    'الكمية':       p.quantity,
                    'الإجمالي':     round2(num(p.quantity) * num(p.unit_price)).toFixed(2),
                    'بواسطة':       p.profiles?.full_name || ''
                }));
                document.getElementById('reportTitle').textContent = 'تقرير حركة الأصناف';
            }

            if (seq !== _seq) return;                    // a newer request owns the screen
            currentReportData = results;

            if (!results.length) {
                container.innerHTML = '<div class="hiu-card"><div class="hiu-empty">لا توجد بيانات</div></div>';
                return;
            }

            if (window.HIUI) window.HIUI.ensureStyles();
            const columns = Object.keys(results[0]);
            const DATE_COLS = new Set(['تاريخ الإصدار', 'تاريخ الانتهاء', 'تاريخ الصرف']);
            const NUM_COLS = new Set(['الكمية', 'سعر الوحدة', 'الإجمالي']);
            const cell = (c, v) => {                                   // keep 0; dates DD/MM/YYYY; status as a badge
                if (v === null || v === undefined || v === '') return '-';
                if (c === 'الحالة') return `<span class="hiu-badge ${v === 'سارية' ? 'ok' : v === 'منتهية' ? 'bad' : 'info'}">${esc(v)}</span>`;
                return esc(DATE_COLS.has(c) ? fmtD(v) : v);
            };
            const notice = truncated
                ? `<div class="hiu-notice warn">تم عرض أول ${HARD_CAP.toLocaleString()} سجل فقط. ضيّق النطاق الزمني للحصول على كل النتائج.</div>`
                : '';
            container.innerHTML = `
                ${notice}
                <div class="hiu-sub" style="margin-bottom:8px">عدد السجلات: <b>${results.length.toLocaleString()}</b></div>
                <div class="hiu-twrap">
                    <table class="hiu-table">
                        <thead><tr>${columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
                        <tbody>
                            ${results.map(row =>
                                `<tr>${columns.map(c => `<td class="${NUM_COLS.has(c) || DATE_COLS.has(c) ? 'hiu-num' : ''}">${cell(c, row[c])}</td>`).join('')}</tr>`
                            ).join('')}
                        </tbody>
                    </table>
                </div>`;
        } catch (e) {
            if (seq !== _seq) return;
            console.error('Report generation error:', e);
            window.showToast('خطأ في إنشاء التقرير: ' + esc(errMsg(e)), 'error');
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty bad">حدث خطأ في تحميل البيانات</div></div>';
        }
    }

    // A cell starting with = + - @ (or tab/CR) is executed as a formula by Excel
    function safeCell(v) {
        if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) return "'" + v;
        return v;
    }

    function exportReportToExcel() {
        if (!currentReportData.length) { window.showToast('لا توجد بيانات للتصدير', 'error'); return; }
        if (!canView()) { window.showToast('غير مصرح لك بالتصدير', 'error'); return; }
        const rows = currentReportData.map(r => {
            const o = {};
            Object.keys(r).forEach(k => { o[k] = safeCell(r[k]); });
            return o;
        });
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Report');
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');   // ':' is illegal in Windows filenames
        XLSX.writeFile(wb, `report_${currentReportType}_${stamp}.xlsx`);
        window.showToast('تم التصدير بنجاح', 'success');
    }

    window.setReportTab        = setReportTab;
    window.generateReport      = generateReport;
    window.exportReportToExcel = exportReportToExcel;

    console.log('✅ Reports module loaded');
})();
