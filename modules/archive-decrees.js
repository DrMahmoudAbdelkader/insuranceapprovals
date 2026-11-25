/**
 * Archive Decrees Module - View all completed decrees history
 * Patched: escaped output (XSS incl. data-nid attribute), patient-name filter moved server-side
 * (patients!inner + ilike — it used to filter AFTER the 1000-row cap), paged fetch, user-name lookup
 * chunked and loud on failure, inclusive end-of-day, quick-filter totals computed from data (not parsed
 * back out of rendered text), Arabic-digit tolerant NID filter, safe Excel export, popup-safe print,
 * permission guard, stale-response guard, duplicate sidebar injection removed (loader.js owns it).
 */

(function() {
    console.log('📦 Archive Decrees Module loading...');

    window.archiveDecreesReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
    const num = v => (U && U.num ? U.num(v) : (Number(v) || 0));
    const fmt = v => (U && U.money ? U.money(v) : num(v).toLocaleString());
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const getHeaders = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };

    let currentArchiveData = [];
    let _archiveNidFilter = '';
    let _seq = 0;

    function canView() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('archiveDecrees');
        return typeof window.hasPermission === 'function' ? window.hasPermission('view_archive_decrees') : true;
    }
    function canExport() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('archiveDecrees');
        return typeof window.hasPermission === 'function' ? window.hasPermission('export_archives') : true;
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
    const filterValue = s => encodeURIComponent(String(s || '').replace(/[,()*%\\"]/g, ' ').trim());

    // Arabic-Indic / Persian digits -> Latin, lowercase, no spaces (NIDs are typed both ways)
    function normNid(s) {
        return String(s || '')
            .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
            .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
            .replace(/\s+/g, '').toLowerCase();
    }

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

    function createArchiveSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;

        if (document.getElementById('archiveDecreesSection')) return true;

        const archiveSection = document.createElement('div');
        archiveSection.id = 'archiveDecreesSection';
        archiveSection.className = 'section hidden';
        archiveSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-2xl font-bold mb-6">📦 أرشيف القرارات المنفذة - Completed Decrees Archive</h2>

                <div class="grid md:grid-cols-4 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ (تاريخ التنفيذ)</label>
                        <input type="date" id="archiveDecreeDateFrom" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">إلى تاريخ</label>
                        <input type="date" id="archiveDecreeDateTo" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">المريض</label>
                        <input type="text" id="archiveDecreePatient" placeholder="اسم المريض" class="w-full p-2 border rounded">
                    </div>
                    <div class="flex items-end">
                        <button onclick="loadArchiveDecrees()" class="bg-indigo-600 text-white px-4 py-2 rounded w-full">🔍 بحث</button>
                    </div>
                </div>

                <div class="mb-4 flex gap-3">
                    <button onclick="exportArchiveDecreesToExcel()" class="bg-emerald-600 text-white px-4 py-2 rounded text-sm">
                        📊 تصدير Excel
                    </button>
                    <button onclick="printArchiveDecrees()" class="bg-gray-600 text-white px-4 py-2 rounded text-sm">
                        🖨️ طباعة
                    </button>
                </div>

                <div id="archiveDecreesResults" class="overflow-x-auto max-h-[500px] overflow-y-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة لعرض الأرشيف</div>
                </div>
            </div>
        `;

        // sidebar button is owned by loader.js — manual injection removed
        mainContainer.appendChild(archiveSection);
        return true;
    }

    async function loadArchiveDecrees() {
        const container = document.getElementById('archiveDecreesResults');
        if (!canView()) {
            container.innerHTML = '<div class="text-center text-amber-600 py-8">غير مصرح لك بعرض الأرشيف</div>';
            return;
        }

        const dateFrom = document.getElementById('archiveDecreeDateFrom').value;
        const dateTo = document.getElementById('archiveDecreeDateTo').value;
        const patientName = document.getElementById('archiveDecreePatient').value.trim();

        if (dateFrom && dateTo && dateFrom > dateTo) {
            toast('تاريخ البداية بعد تاريخ النهاية', 'error');
            return;
        }

        // Reset NID quick-filter when a new server search is triggered
        _archiveNidFilter = '';
        const nidInput = document.getElementById('archiveNidSearch');
        if (nidInput) nidInput.value = '';

        const seq = ++_seq;
        container.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin text-xl"></i><p class="mt-2">جاري التحميل...</p></div>';

        try {
            const pv = patientName ? filterValue(patientName) : '';
            // !inner only when filtering by name, so decrees whose patient row is missing are still listed otherwise
            const embed = pv ? 'patients!inner(name,national_id,patient_file_number)' : 'patients(name,national_id,patient_file_number)';
            let query = `${SUPABASE_URL}/rest/v1/pending_decree_actions?select=*,${embed}&status=eq.completed&order=completed_at.desc,id.desc`;

            if (dateFrom) query += `&completed_at=gte.${encodeURIComponent(dateFrom + 'T00:00:00')}`;
            if (dateTo)   query += `&completed_at=lt.${encodeURIComponent(nextDayISO(dateTo) + 'T00:00:00')}`;
            if (pv)       query += `&patients.name=ilike.*${pv}*`;

            let data = await getAll(query);
            if (seq !== _seq) return;

            const userIds = [...new Set(data.map(d => d.created_by).filter(Boolean))];
            const userMap = {};
            (await fetchIn('profiles', 'id', userIds, 'id,full_name')).forEach(u => { userMap[u.id] = u.full_name; });
            if (seq !== _seq) return;

            data = data.map(d => ({ ...d, created_by_name: userMap[d.created_by] || 'غير معروف' }));

            currentArchiveData = data;
            displayArchiveDecrees(data);

        } catch(e) {
            if (seq !== _seq) return;
            console.error('Error loading archive:', e);
            currentArchiveData = [];
            container.innerHTML = '<div class="text-center text-red-500 py-8">حدث خطأ في تحميل الأرشيف</div>';
            toast('خطأ في تحميل الأرشيف: ' + esc(errMsg(e)), 'error');
        }
    }

    function summaryHtml(count, value, term) {
        return term
            ? `<strong>نتائج البحث (${esc(term)}):</strong> ${count} قرار &nbsp;|&nbsp; <strong>إجمالي:</strong> ${fmt(value)} ج.م`
            : `<strong>📊 إجمالي القرارات المنفذة:</strong> ${count} &nbsp;|&nbsp; <strong>💰 إجمالي القيمة:</strong> ${fmt(value)} ج.م`;
    }

    function displayArchiveDecrees(data) {
        const container = document.getElementById('archiveDecreesResults');

        if (data.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد قرارات منفذة في هذه الفترة</div>';
            return;
        }

        const totalValue = data.reduce((sum, d) => sum + num(d.service_value), 0);

        container.innerHTML = `
            <!-- NID quick-filter bar -->
            <div class="mb-3 flex flex-wrap gap-2 items-center">
                <div class="flex-1 min-w-[200px] relative">
                    <input type="text" id="archiveNidSearch"
                           placeholder="🔍  بحث سريع بالرقم القومي داخل النتائج..."
                           class="w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-indigo-300"
                           oninput="filterArchiveDecrees()">
                </div>
                <div id="archiveSummaryStrip"
                     class="text-sm bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 whitespace-nowrap">
                    ${summaryHtml(data.length, totalValue, '')}
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm border">
                    <thead class="bg-gray-100 sticky top-0">
                        <tr>
                            <th class="p-2 border">المريض</th>
                            <th class="p-2 border">الرقم القومي</th>
                            <th class="p-2 border">رقم القرار</th>
                            <th class="p-2 border">الإجراء المطلوب</th>
                            <th class="p-2 border">القيمة</th>
                            <th class="p-2 border">تاريخ التسجيل</th>
                            <th class="p-2 border">تاريخ التنفيذ</th>
                            <th class="p-2 border">نفذ بواسطة</th>
                            <th class="p-2 border">ملاحظات</th>
                        </tr>
                    </thead>
                    <tbody id="archiveDecreeTbody">
                        ${data.map((record, i) => `
                            <tr class="border-b archive-row" data-i="${i}" data-nid="${esc(normNid(record.patients?.national_id))}">
                                <td class="p-2 border">${esc(record.patients?.name || record.patient_id)}</td>
                                <td class="p-2 border font-mono text-xs">${esc(record.patients?.national_id || '-')}</td>
                                <td class="p-2 border font-mono">${esc(record.decree_number)}</td>
                                <td class="p-2 border">${esc(record.action_needed)}</td>
                                <td class="p-2 border">${fmt(record.service_value)} ج.م</td>
                                <td class="p-2 border">${dShort(record.created_at)}</td>
                                <td class="p-2 border">${dShort(record.completed_at)}</td>
                                <td class="p-2 border">${esc(record.created_by_name || '-')}</td>
                                <td class="p-2 border">${esc(record.notes || '-')}</td>
                            </tr>`).join('')}
                    </tbody>
                    <tfoot class="bg-gray-100 font-bold">
                        <tr><td colspan="4" class="p-2 border text-left">الإجمالي</td><td class="p-2 border">${fmt(totalValue)} ج.م</td><td colspan="4" class="p-2 border"></td></tr>
                    </tfoot>
                </table>
            </div>
        `;
    }

    // Client-side filter: hides/shows rows by national ID without re-fetching data
    function filterArchiveDecrees() {
        const raw = (document.getElementById('archiveNidSearch')?.value || '').trim();
        const term = normNid(raw);
        _archiveNidFilter = term;

        let visibleCount = 0;
        let visibleValue = 0;

        document.querySelectorAll('#archiveDecreeTbody tr.archive-row').forEach(row => {
            const matches = !term || (row.getAttribute('data-nid') || '').includes(term);
            row.style.display = matches ? '' : 'none';
            if (matches) {
                visibleCount++;
                const rec = currentArchiveData[Number(row.getAttribute('data-i'))];
                visibleValue += num(rec?.service_value);      // from the data, not parsed back from text
            }
        });

        const strip = document.getElementById('archiveSummaryStrip');
        if (strip) {
            strip.innerHTML = term
                ? summaryHtml(visibleCount, visibleValue, raw)
                : summaryHtml(currentArchiveData.length, currentArchiveData.reduce((s, d) => s + num(d.service_value), 0), '');
        }
    }

    // A cell starting with = + - @ is executed as a formula by Excel
    const safeCell = v => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v;

    function exportArchiveDecreesToExcel() {
        if (!canExport()) { toast('غير مصرح لك بالتصدير', 'error'); return; }
        if (!currentArchiveData.length) {
            toast('لا توجد بيانات للتصدير — قم بالبحث أولاً', 'error');
            return;
        }
        if (typeof XLSX === 'undefined') {
            toast('مكتبة Excel غير محملة — تأكد من تضمين XLSX في الصفحة', 'error');
            return;
        }

        // Export the currently visible (filtered) rows if a NID filter is active, else the full dataset.
        let dataToExport = currentArchiveData;
        if (_archiveNidFilter) {
            dataToExport = currentArchiveData.filter(r => normNid(r.patients?.national_id).includes(_archiveNidFilter));
        }
        if (!dataToExport.length) { toast('لا توجد بيانات مطابقة للتصدير', 'error'); return; }

        const exportData = dataToExport.map(r => ({
            'المريض':           safeCell(r.patients?.name || '-'),
            'الرقم القومي':     safeCell(r.patients?.national_id || '-'),
            'رقم القرار':       safeCell(r.decree_number),
            'الإجراء المطلوب':  safeCell(r.action_needed),
            'القيمة':           num(r.service_value),
            'تاريخ التسجيل':   dShort(r.created_at),
            'تاريخ التنفيذ':   dShort(r.completed_at),
            'نفذ بواسطة':      safeCell(r.created_by_name || '-'),
            'ملاحظات':          safeCell(r.notes || '-')
        }));

        const ws = XLSX.utils.json_to_sheet(exportData);

        ws['!cols'] = Object.keys(exportData[0]).map(key => ({
            wch: Math.min(60, Math.max(key.length + 4, ...exportData.map(row => String(row[key] ?? '').length + 2)))
        }));

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Completed Decrees');
        XLSX.writeFile(wb, `completed_decrees_${localISO(new Date())}.xlsx`);
        toast(`✅ تم تصدير ${exportData.length} سجل بنجاح`, 'success');
    }

    function printArchiveDecrees() {
        if (!canView()) { toast('غير مصرح لك بالطباعة', 'error'); return; }
        if (!currentArchiveData.length) { toast('لا توجد بيانات للطباعة', 'error'); return; }

        // built from escaped values only
        const content = document.getElementById('archiveDecreesResults').innerHTML;
        const html = `<!DOCTYPE html>
            <html dir="rtl">
            <head><meta charset="UTF-8"><title>أرشيف القرارات المنفذة</title>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 20px; }
                table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                th, td { border: 1px solid #ddd; padding: 8px; text-align: right; }
                th { background-color: #f2f2f2; }
                input { display: none; }
            </style>
            </head>
            <body>
            <h2>📦 أرشيف القرارات المنفذة</h2>
            <p>📅 تاريخ التقرير: ${new Date().toLocaleDateString('ar-EG')}</p>
            ${content}
            </body>
            </html>`;

        if (U && U.openPrintWindow && U.writeAndPrint) {
            const w = U.openPrintWindow('أرشيف القرارات المنفذة');
            if (!w) { toast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error'); return; }
            U.writeAndPrint(w, html);
            return;
        }
        const w = window.open('', '_blank');
        if (!w) { toast('الرجاء السماح بالنوافذ المنبثقة للطباعة', 'error'); return; }
        w.document.write(html);
        w.document.close();
        setTimeout(() => { try { w.print(); } catch (_) {} }, 500);
    }

    function init() {
        console.log('📦 Initializing Archive Decrees Module...');
        try {
            createArchiveSection();

            // LOCAL dates (toISOString is UTC and shifts the day around midnight in Cairo)
            const today = new Date();
            const thirtyDaysAgo = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30);

            const fromInput = document.getElementById('archiveDecreeDateFrom');
            const toInput = document.getElementById('archiveDecreeDateTo');
            if (fromInput) fromInput.value = localISO(thirtyDaysAgo);
            if (toInput) toInput.value = localISO(today);

            window.loadArchiveDecrees = loadArchiveDecrees;
            window.exportArchiveDecreesToExcel = exportArchiveDecreesToExcel;
            window.printArchiveDecrees = printArchiveDecrees;
            window.filterArchiveDecrees = filterArchiveDecrees;

            console.log('✅ Archive Decrees Module ready');
            window.archiveDecreesReady = true;
        } catch(e) {
            console.error('❌ Archive Decrees Module failed:', e);
            window.archiveDecreesReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
