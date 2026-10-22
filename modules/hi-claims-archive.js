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

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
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
    const dShort = v => (v ? new Date(v).toLocaleDateString('ar-EG') : '-');
    const dLong  = v => (v ? new Date(v).toLocaleString('ar-EG') : '-');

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
        archiveSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-2xl font-bold mb-6">📦 أرشيف المطالبات المغلقة - Closed Claims Archive</h2>

                <div class="grid md:grid-cols-4 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ (تاريخ الإغلاق)</label>
                        <input type="date" id="archiveClaimDateFrom" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">إلى تاريخ</label>
                        <input type="date" id="archiveClaimDateTo" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">رقم المطالبة</label>
                        <input type="text" id="archiveClaimNumber" placeholder="رقم المطالبة" class="w-full p-2 border rounded">
                    </div>
                    <div class="flex items-end">
                        <button onclick="loadArchiveClaims()" class="bg-indigo-600 text-white px-4 py-2 rounded w-full">🔍 بحث</button>
                    </div>
                </div>

                <div class="mb-4 flex gap-3">
                    <button onclick="exportArchiveClaimsToExcel()" class="bg-emerald-600 text-white px-4 py-2 rounded text-sm">
                        📊 تصدير Excel
                    </button>
                    <button onclick="printArchiveClaims()" class="bg-gray-600 text-white px-4 py-2 rounded text-sm">
                        🖨️ طباعة
                    </button>
                </div>

                <div id="archiveClaimsResults" class="overflow-x-auto max-h-[500px] overflow-y-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة لعرض الأرشيف</div>
                </div>
            </div>
        `;

        // sidebar button: owned by loader.js (permission-aware, router-aware) — old manual injection removed
        mainContainer.appendChild(archiveSection);
        return true;
    }

    async function loadArchiveClaims() {
        const container = document.getElementById('archiveClaimsResults');
        if (!canView()) {
            container.innerHTML = '<div class="text-center text-amber-600 py-8">غير مصرح لك بعرض الأرشيف</div>';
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
        container.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin text-xl"></i><p class="mt-2">جاري التحميل...</p></div>';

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
            container.innerHTML = '<div class="text-center text-red-500 py-8">حدث خطأ في تحميل الأرشيف</div>';
            toast('خطأ في تحميل الأرشيف: ' + esc(errMsg(e)), 'error');
        }
    }

    function displayArchiveClaims(data) {
        const container = document.getElementById('archiveClaimsResults');

        if (data.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد مطالبات مغلقة في هذه الفترة</div>';
            return;
        }

        const totalValue = data.reduce((sum, c) => sum + num(c.total_value), 0);

        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg">
                <strong>📊 إجمالي المطالبات المغلقة:</strong> ${data.length} |
                <strong>💰 إجمالي القيمة:</strong> ${fmt(totalValue)} ج.م
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm border">
                    <thead class="bg-gray-100 sticky top-0">
                        <tr>
                            <th class="p-2 border">رقم المطالبة</th>
                            <th class="p-2 border">الفترة</th>
                            <th class="p-2 border">عدد الموافقات</th>
                            <th class="p-2 border">القيمة الإجمالية</th>
                            <th class="p-2 border">تاريخ الإنشاء</th>
                            <th class="p-2 border">تاريخ الإغلاق</th>
                            <th class="p-2 border">تم بواسطة</th>
                            <th class="p-2 border">تفاصيل</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${data.map((claim, i) => `
                            <tr class="border-b">
                                <td class="p-2 border font-mono">${esc(claim.claim_number)}</td>
                                <td class="p-2 border">${esc(claim.date_from)} → ${esc(claim.date_to)}</td>
                                <td class="p-2 border">${esc(claim.total_approvals || 0)}</td>
                                <td class="p-2 border">${fmt(claim.total_value)} ج.م</td>
                                <td class="p-2 border">${dShort(claim.generated_at)}</td>
                                <td class="p-2 border">${dShort(claim.closed_at)}</td>
                                <td class="p-2 border">${esc(claim.generated_by_name || '-')}</td>
                                <td class="p-2 border">
                                    <button onclick="showClaimDetails(${i})" class="text-indigo-600 hover:text-indigo-800">
                                        📋 تفاصيل
                                    </button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                    <tfoot class="bg-gray-100 font-bold">
                        <tr><td colspan="3" class="p-2 border text-left">الإجمالي</td><td class="p-2 border">${fmt(totalValue)} ج.م</td><td colspan="4" class="p-2 border"></td></tr>
                    </tfoot>
                </table>
            </div>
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
                <td class="p-2">${esc(ca.approvals?.approval_number || '-')}</td>
                <td class="p-2">${esc(ca.approvals?.patients?.name || '-')}</td>
                <td class="p-2">${fmt(ca.total_value)} ج.م</td>
            </tr>`).join('');

        modalContent.innerHTML = `
            <div class="space-y-3">
                <div class="grid grid-cols-2 gap-3">
                    <div><strong>🔢 رقم المطالبة:</strong> ${esc(claim.claim_number)}</div>
                    <div><strong>📅 تاريخ الإنشاء:</strong> ${dLong(claim.generated_at)}</div>
                    <div><strong>📅 تاريخ الإغلاق:</strong> ${dLong(claim.closed_at)}</div>
                    <div><strong>👤 تم بواسطة:</strong> ${esc(claim.generated_by_name || '-')}</div>
                    <div><strong>📅 الفترة:</strong> ${esc(claim.date_from)} إلى ${esc(claim.date_to)}</div>
                    <div><strong>✅ الحالة:</strong> <span class="status-open">مغلقة - معتمدة</span></div>
                </div>
                <div><strong>📋 الموافقات المشمولة:</strong></div>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm border">
                        <thead class="bg-gray-100">
                            <tr><th class="p-2">رقم الموافقة</th><th class="p-2">المريض</th><th class="p-2">القيمة</th></tr>
                        </thead>
                        <tbody>
                            ${rows || '<tr><td colspan="3" class="p-2 text-center">لا توجد بيانات</td></tr>'}
                        </tbody>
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
            </style>
            </head>
            <body>
            <h2>📦 أرشيف المطالبات المغلقة</h2>
            <p>📅 تاريخ التقرير: ${new Date().toLocaleDateString('ar-EG')}</p>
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
