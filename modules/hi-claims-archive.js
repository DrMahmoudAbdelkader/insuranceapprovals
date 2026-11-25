/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «أرشيف المطالبات المغلقة» · formerly archive-claims.js ══ */
/**
 * Archive Claims Module - View all closed claims history
 * Patched: escaped output (XSS), no inline-JS ids, server-side claim-number filter (ilike),
 * paged fetch (no 1000-row cap), chunked IN() lookups that FAIL LOUDLY (a silent catch used to show
 * claims with 0 approvals / unknown users), inclusive end date on timestamps, local-date defaults,
 * stale-response guard, loading state, safe Excel export (formula injection, filename),
 * print via popup-safe path, permission guard, duplicate sidebar injection removed (loader.js owns it).
 */

(function() {
    console.log('📦 Archive Claims Module loading...');

    window.archiveClaimsReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
    const num = v => (U && U.num ? U.num(v) : (Number(v) || 0));
    const fmt = v => (U && U.money ? U.money(v) : num(v).toLocaleString());
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const getHeaders = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };

    let currentArchiveData = [];
    let _seq = 0;

    function canView() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('archiveClaims');
        return typeof window.hasPermission === 'function' ? window.hasPermission('view_archive_claims') : true;
    }

    function localISO(d) {
        if (U && U.localISODate) return U.localISODate(d);
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }
    function nextDayISO(iso) {
        const [y, m, d] = iso.split('-').map(Number);
        return localISO(new Date(y, m - 1, d + 1));
    }
    const dShort = v => (v ? (window.HIUI ? window.HIUI.fmtDate(String(v).slice(0, 10)) : new Date(v).toLocaleDateString('en-GB')) : '-');   // DD/MM/YYYY like every other screen and the printed claim
    const dLong  = v => { if (!v) return '-'; const d = new Date(v); return dShort(v) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

    async function getAll(url) {
        if (typeof window.fetchAllPages === 'function') return window.fetchAllPages(url, getHeaders());
        const out = [];
        for (let from = 0; ; from += 1000) {
            const r = await axios.get(url, { headers: { ...getHeaders(), Range: `${from}-${from + 999}`, 'Range-Unit': 'items' } });
            const rows = r.data || [];
            out.push(...rows);
            if (rows.length < 1000) break;
        }
        return out;
    }
    async function fetchIn(table, col, ids, select) {
        if (U && U.fetchIn) return U.fetchIn(table, col, ids, select);
        const out = [];
        for (let i = 0; i < ids.length; i += 100) {
            const part = ids.slice(i, i + 100).map(v => encodeURIComponent(v)).join(',');
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=${select}&${col}=in.(${part})`, { headers: getHeaders() });
            out.push(...(r.data || []));
        }
        return out;
    }
    // value placed inside a PostgREST filter
    const filterValue = s => encodeURIComponent(String(s || '').replace(/[,()*%\\"]/g, ' ').trim());

    function createArchiveSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;

        if (document.getElementById('archiveClaimsSection')) return true;

        const archiveSection = document.createElement('div');
        archiveSection.id = 'archiveClaimsSection';
        archiveSection.className = 'section hidden';
        if (window.HIUI) window.HIUI.ensureStyles();
        archiveSection.dir = 'rtl';
        archiveSection.innerHTML = `
            <div class="hiu-page">
              <div class="hiu-card">
                <div class="hiu-head"><div><div class="hiu-title">📦 أرشيف المطالبات المغلقة</div>
                  <div class="hiu-sub">المطالبات التي أُغلقت واعتُمدت — Closed Claims Archive</div></div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap">
                    <button onclick="exportArchiveClaimsToExcel()" class="hiu-btn hiu-btn-ok">📊 تصدير Excel</button>
                    <button onclick="printArchiveClaims()" class="hiu-btn hiu-btn-ghost">🖨️ طباعة</button>
                  </div></div>
                <div class="hiu-toolbar">
                    <div class="hiu-field"><label class="hiu-lbl">من تاريخ (تاريخ الإغلاق)</label><input type="date" id="archiveClaimDateFrom" class="hiu-in"></div>
                    <div class="hiu-field"><label class="hiu-lbl">إلى تاريخ</label><input type="date" id="archiveClaimDateTo" class="hiu-in"></div>
                    <div class="hiu-field"><label class="hiu-lbl">رقم المطالبة</label><input type="text" id="archiveClaimNumber" placeholder="مثال: NOV-2026" class="hiu-in"></div>
                    <button onclick="loadArchiveClaims()" class="hiu-btn hiu-btn-primary">🔍 بحث</button>
                </div>
              </div>
              <div id="archiveClaimsResults"><div class="hiu-empty">اختر الفترة لعرض الأرشيف</div></div>
            </div>
        `;

        // sidebar button: owned by loader.js (permission-aware, router-aware) — old manual injection removed
        mainContainer.appendChild(archiveSection);
        return true;
    }

    async function loadArchiveClaims() {
        const container = document.getElementById('archiveClaimsResults');
        if (!canView()) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty warn">غير مصرح لك بعرض الأرشيف</div></div>';
            return;
        }

        const dateFrom = document.getElementById('archiveClaimDateFrom').value;
        const dateTo = document.getElementById('archiveClaimDateTo').value;
        const claimNumber = document.getElementById('archiveClaimNumber').value.trim();

        if (dateFrom && dateTo && dateFrom > dateTo) {
            toast('تاريخ البداية بعد تاريخ النهاية', 'error');
            return;
        }

        const seq = ++_seq;
        container.innerHTML = '<div class="hiu-card"><div class="hiu-empty"><span class="hiu-spin"></span><div style="margin-top:8px">جاري التحميل...</div></div></div>';

        try {
            let query = `${SUPABASE_URL}/rest/v1/financial_claims?select=*&status=eq.closed&order=closed_at.desc,id.desc`;
            if (dateFrom) query += `&closed_at=gte.${encodeURIComponent(dateFrom)}`;
            // closed_at is a timestamp: "<= date" would exclude everything closed during that last day
            if (dateTo)   query += `&closed_at=lt.${encodeURIComponent(nextDayISO(dateTo))}`;
            if (claimNumber) {
                const v = filterValue(claimNumber);
                if (v) query += `&claim_number=ilike.*${v}*`;
            }

            const data = await getAll(query);
            if (seq !== _seq) return;

            // lookups throw on failure -> the user sees an error instead of a silently incomplete archive
            // legacy rows may hold a non-uuid generated_by (e.g. "9"); profiles.id is uuid, so such values must not reach the IN() filter
            const isUuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v));
            const userIds = [...new Set(data.map(c => c.generated_by).filter(isUuid))];
            const userMap = {};
            (await fetchIn('profiles', 'id', userIds, 'id,full_name')).forEach(u => { userMap[u.id] = u.full_name; });

            const approvalsByClaimId = {};
            (await fetchIn('claim_approvals', 'claim_id', data.map(c => c.id),
                'claim_id,approval_id,total_value,approvals(approval_number,patients(name,national_id))')).forEach(ca => {
                (approvalsByClaimId[ca.claim_id] = approvalsByClaimId[ca.claim_id] || []).push(ca);
            });
            if (seq !== _seq) return;

            currentArchiveData = data.map(claim => ({
                ...claim,
                claim_approvals: approvalsByClaimId[claim.id] || [],
                generated_by_name: userMap[claim.generated_by] || 'غير معروف'
            }));
            displayArchiveClaims(currentArchiveData);

        } catch(e) {
            if (seq !== _seq) return;
            console.error('Error loading archive:', e);
            currentArchiveData = [];
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty bad">حدث خطأ في تحميل الأرشيف</div></div>';
            toast('خطأ في تحميل الأرشيف: ' + esc(errMsg(e)), 'error');
        }
    }

    function displayArchiveClaims(data) {
        const container = document.getElementById('archiveClaimsResults');

        if (data.length === 0) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty">لا توجد مطالبات مغلقة في هذه الفترة</div></div>';
            return;
        }

        const totalValue = data.reduce((sum, c) => sum + num(c.total_value), 0);

        container.innerHTML = `
            <div class="hiu-kpis">
                <div class="hiu-kpi"><div class="l">المطالبات المغلقة</div><div class="v">${data.length}</div></div>
                <div class="hiu-kpi"><div class="l">إجمالي القيمة</div><div class="v">${fmt(totalValue)} ج.م</div></div>
            </div>
            <div class="hiu-card" style="padding:0"><div class="hiu-twrap" style="border:0">
                <table class="hiu-table">
                    <thead><tr>
                        <th>رقم المطالبة</th><th>الفترة</th><th>عدد الموافقات</th><th>القيمة الإجمالية</th>
                        <th>تاريخ الإنشاء</th><th>تاريخ الإغلاق</th><th>تم بواسطة</th><th>تفاصيل</th>
                    </tr></thead>
                    <tbody>
                        ${data.map((claim, i) => `
                            <tr>
                                <td class="hiu-num"><b>${esc(claim.claim_number)}</b></td>
                                <td class="hiu-num">${esc(dShort(claim.date_from))} → ${esc(dShort(claim.date_to))}</td>
                                <td class="hiu-num">${esc(claim.total_approvals || 0)}</td>
                                <td class="hiu-num">${fmt(claim.total_value)} ج.م</td>
                                <td class="hiu-num">${dShort(claim.generated_at)}</td>
                                <td class="hiu-num">${dShort(claim.closed_at)}</td>
                                <td>${esc(claim.generated_by_name || '-')}</td>
                                <td><button onclick="showClaimDetails(${i})" class="hiu-btn hiu-btn-ghost hiu-btn-sm">📋 تفاصيل</button></td>
                            </tr>
                        `).join('')}
                    </tbody>
                    <tfoot><tr><td colspan="3">الإجمالي</td><td class="hiu-num">${fmt(totalValue)} ج.م</td><td colspan="4"></td></tr></tfoot>
                </table>
            </div></div>
        `;
    }

    // `ref` = row index in the table currently shown (ids never travel through inline JS)
    function showClaimDetails(ref) {
        const claim = (typeof ref === 'number') ? currentArchiveData[ref]
                    : currentArchiveData.find(c => String(c.id) === String(ref));
        if (!claim) return;

        const modalContent = document.getElementById('modalContent');
        if (!modalContent) return;

        const rows = (claim.claim_approvals || []).map(ca => `
            <tr>
                <td class="hiu-num">${esc(ca.approvals?.approval_number || '-')}</td>
                <td>${esc(ca.approvals?.patients?.name || '-')}</td>
                <td class="hiu-num">${fmt(ca.total_value)} ج.م</td>
            </tr>`).join('');

        modalContent.innerHTML = `
            <div class="hiu-page" style="display:grid;gap:12px">
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;font-size:13px">
                    <div><b>🔢 رقم المطالبة:</b> ${esc(claim.claim_number)}</div>
                    <div><b>📅 تاريخ الإنشاء:</b> ${dLong(claim.generated_at)}</div>
                    <div><b>📅 تاريخ الإغلاق:</b> ${dLong(claim.closed_at)}</div>
                    <div><b>👤 تم بواسطة:</b> ${esc(claim.generated_by_name || '-')}</div>
                    <div><b>📅 الفترة:</b> ${esc(dShort(claim.date_from))} إلى ${esc(dShort(claim.date_to))}</div>
                    <div><b>الحالة:</b> <span class="hiu-badge ok">مغلقة - معتمدة</span></div>
                </div>
                <div class="hiu-h" style="margin:0">📋 الموافقات المشمولة</div>
                <div class="hiu-twrap" style="max-height:50vh">
                    <table class="hiu-table">
                        <thead><tr><th>رقم الموافقة</th><th>المريض</th><th>القيمة</th></tr></thead>
                        <tbody>${rows || '<tr><td colspan="3" style="text-align:center">لا توجد بيانات</td></tr>'}</tbody>
                    </table>
                </div>
            </div>
        `;

        const modalTitle = document.getElementById('modalTitle');
        if (modalTitle) modalTitle.textContent = '📄 تفاصيل المطالبة';

        const detailModal = document.getElementById('detailModal');
        if (detailModal) {
            detailModal.classList.remove('hidden');
            detailModal.classList.add('flex');
        }
    }

    // A cell starting with = + - @ is executed as a formula by Excel
    const safeCell = v => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v;

    function exportArchiveClaimsToExcel() {
        if (!canView()) { toast('غير مصرح لك بالتصدير', 'error'); return; }
        if (!currentArchiveData.length) {
            toast('لا توجد بيانات للتصدير', 'error');
            return;
        }

        const exportData = currentArchiveData.map(c => ({
            'رقم المطالبة': safeCell(c.claim_number),
            'من تاريخ': c.date_from,
            'إلى تاريخ': c.date_to,
            'عدد الموافقات': c.total_approvals || 0,
            'القيمة الإجمالية': num(c.total_value),
            'تاريخ الإنشاء': dShort(c.generated_at),
            'تاريخ الإغلاق': dShort(c.closed_at),
            'تم بواسطة': safeCell(c.generated_by_name || '-')
        }));

        const ws = XLSX.utils.json_to_sheet(exportData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Closed Claims');
        XLSX.writeFile(wb, `closed_claims_${localISO(new Date())}.xlsx`);
        toast('تم التصدير بنجاح', 'success');
    }

    function printArchiveClaims() {
        if (!canView()) { toast('غير مصرح لك بالطباعة', 'error'); return; }
        if (!currentArchiveData.length) { toast('لا توجد بيانات للطباعة', 'error'); return; }

        // content was built from escaped values only; the footer/buttons-free table is reused as is
        const content = document.getElementById('archiveClaimsResults').innerHTML;
        const html = `<!DOCTYPE html>
            <html dir="rtl">
            <head><meta charset="UTF-8"><title>أرشيف المطالبات المغلقة</title>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 20px; }
                table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                th, td { border: 1px solid #ddd; padding: 8px; text-align: right; }
                th { background-color: #f2f2f2; }
                button { display: none; }
                .hiu-kpis { display: flex; gap: 12px; margin: 12px 0; } .hiu-kpi { border: 1px solid #ddd; padding: 8px 12px; } .hiu-kpi .l { font-size: 12px; color: #555; } .hiu-kpi .v { font-weight: 700; }
                .hiu-twrap { overflow: visible; max-height: none; }
            </style>
            </head>
            <body>
            <h2>📦 أرشيف المطالبات المغلقة</h2>
            <p>📅 تاريخ التقرير: ${dShort(window.HIUI ? window.HIUI.today() : new Date().toISOString())}</p>
            ${content}
            </body>
            </html>`;

        if (U && U.openPrintWindow && U.writeAndPrint) {
            const w = U.openPrintWindow('أرشيف المطالبات المغلقة');
            if (!w) { toast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error'); return; }
            U.writeAndPrint(w, html);
            return;
        }
        const w = window.open('', '_blank');
        if (!w) { toast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error'); return; }
        w.document.write(html);
        w.document.close();
        w.onload = () => w.print();
        setTimeout(() => { try { w.print(); } catch (_) {} }, 600);
    }

    function init() {
        console.log('📦 Initializing Archive Claims Module...');
        try {
            createArchiveSection();

            // LOCAL dates (toISOString is UTC and shifts the day around midnight in Cairo)
            const today = new Date();
            const thirtyDaysAgo = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30);

            const fromInput = document.getElementById('archiveClaimDateFrom');
            const toInput = document.getElementById('archiveClaimDateTo');
            if (fromInput) fromInput.value = localISO(thirtyDaysAgo);
            if (toInput) toInput.value = localISO(today);

            window.loadArchiveClaims = loadArchiveClaims;
            window.exportArchiveClaimsToExcel = exportArchiveClaimsToExcel;
            window.printArchiveClaims = printArchiveClaims;
            window.showClaimDetails = showClaimDetails;

            console.log('✅ Archive Claims Module ready');
            window.archiveClaimsReady = true;
        } catch(e) {
            console.error('❌ Archive Claims Module failed:', e);
            window.archiveClaimsReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
