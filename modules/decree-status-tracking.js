/**
 * decree-status-tracking.js
 *
 * Standalone module — daily-updated LIVE tracking of every decree request
 * this app has already submitted to SMC (decree_request_cases.case_status =
 * 'SUBMITTED'), until each one reaches a final status.
 *
 * Does NOT re-implement any scraping. request_status_sync.py already runs
 * daily (GitHub Actions) and re-checks every open request's real SMC status
 * until it reaches قرار نهائى (approved) / خطاب ادارى (admin letter) /
 * a cancellation status — see PENDING_REQUEST_STATUSES / REQUEST_FINAL_STATUSES
 * in queue_value_left_scan.py. This module only READS the view
 * decree_smc_status_tracking (see decree_smc_status_tracking.sql), which
 * joins that daily feed back onto the cases this app itself submitted.
 *
 * Requires: axios, XLSX, shared-utils.js (getHeaders/showToast/fetchAllPages
 * if present), and decree_smc_status_tracking.sql run once in Supabase.
 *
 * Wiring (add once to index.html / loader.js, same pattern as every other
 * module in this app):
 *   1. A container: <div id="decreeStatusTrackingSection" class="hidden module-section"></div>
 *   2. A sidebar link: <a href="#" onclick="loadDecreeStatusTracking(); return false;">
 *        متابعة حالة الطلبات (SMC)
 *      </a>
 *   3. Load this script after decree-request-entry.js.
 */
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const VIEW_NAME = 'decree_smc_status_tracking';
    const SECTION_ID = 'decreeStatusTrackingSection';
    const READY_FLAG = 'decreeStatusTrackingReady';
    const ROW_LIMIT = 5000;

    // Every status string SMC uses for a request that is still moving
    // through committee review — kept identical to
    // queue_value_left_scan.PENDING_REQUEST_STATUSES so the sub-status
    // filter dropdown always matches exactly what the daily sync recognizes.
    const PENDING_SUB_STATUSES = [
        'تم التسجيل',
        'لجنة طبية',
        'تم فحصه فى لجنة طبية',
        'توصية مبدئية',
        'توصية نهائية',
        'توصية مع عرض لجنة',
        'محول إلى طبيب آخر',
        'تأجيل الطلب لإرفاق ملف الأشعة',
    ];

    const BUCKETS = [
        { key: 'pending', label: 'قيد المراجعة', badgeClass: 'dst-badge-pending' },
        { key: 'approved', label: 'معتمد (قرار نهائى)', badgeClass: 'dst-badge-approved' },
        { key: 'admin_letter', label: 'خطاب إدارى', badgeClass: 'dst-badge-admin' },
        { key: 'cancelled', label: 'ملغى', badgeClass: 'dst-badge-cancelled' },
        { key: 'awaiting_first_sync', label: 'بانتظار أول مزامنة', badgeClass: 'dst-badge-waiting' },
    ];

    let allRows = [];
    let dataLoaded = false;
    let activeBucket = 'pending';

    // Set as soon as the script parses (not after data loads) — loader.js
    // checks this ~2s after all module scripts finish loading to decide
    // whether to create #decreeStatusTrackingSection via ensureSection(),
    // same convention decree-request-entry.js uses for its own READY_FLAG.
    global[READY_FLAG] = true;

    function getHeaders() {
        return global.getHeaders ? global.getHeaders() : {};
    }

    function toast(message, type = 'info') {
        if (typeof global.showToast === 'function') global.showToast(message, type);
        else console[type === 'error' ? 'error' : 'log'](message);
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function formatDate(value) {
        if (!value) return '-';
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return escapeHtml(String(value));
        return d.toLocaleString('ar-EG', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    }

    function bucketMeta(key) {
        return BUCKETS.find(b => b.key === key) || BUCKETS[0];
    }

    function ensureStyles() {
        if (document.getElementById('dst-styles')) return;
        const style = document.createElement('style');
        style.id = 'dst-styles';
        style.textContent = `
            #${SECTION_ID} .dst-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
            #${SECTION_ID} .dst-tab { padding: 8px 16px; border-radius: 999px; border: 1px solid #e2e8f0; background: #fff; cursor: pointer; font-size: 14px; font-weight: 600; color: #475569; }
            #${SECTION_ID} .dst-tab.active { background: #0f172a; color: #fff; border-color: #0f172a; }
            #${SECTION_ID} .dst-tab .dst-count { opacity: .7; margin-inline-start: 4px; }
            #${SECTION_ID} table.dst-table { width: 100%; border-collapse: collapse; font-size: 13px; }
            #${SECTION_ID} table.dst-table th, #${SECTION_ID} table.dst-table td { padding: 8px 10px; border-bottom: 1px solid #eef2f7; text-align: right; vertical-align: top; }
            #${SECTION_ID} table.dst-table th { background: #f8fafc; font-weight: 700; color: #334155; }
            #${SECTION_ID} .dst-badge { display: inline-block; padding: 2px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; }
            #${SECTION_ID} .dst-badge-pending { background: #fef3c7; color: #92400e; }
            #${SECTION_ID} .dst-badge-approved { background: #dcfce7; color: #166534; }
            #${SECTION_ID} .dst-badge-admin { background: #fee2e2; color: #991b1b; }
            #${SECTION_ID} .dst-badge-cancelled { background: #e2e8f0; color: #475569; }
            #${SECTION_ID} .dst-badge-waiting { background: #e0e7ff; color: #3730a3; }
            #${SECTION_ID} .dst-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 12px; }
            #${SECTION_ID} .dst-toolbar input, #${SECTION_ID} .dst-toolbar select { padding: 6px 10px; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 13px; }
            #${SECTION_ID} .dst-export-btn { padding: 6px 14px; border-radius: 8px; background: #16a34a; color: #fff; border: none; cursor: pointer; font-weight: 600; font-size: 13px; }
            #${SECTION_ID} .dst-response-toggle { color: #2563eb; cursor: pointer; font-size: 12px; }
            #${SECTION_ID} .dst-response-text { white-space: pre-wrap; max-width: 420px; }
            #${SECTION_ID} .dst-muted { color: #94a3b8; }
        `;
        document.head.appendChild(style);
    }

    function renderShell() {
        let section = document.getElementById(SECTION_ID);
        if (!section) {
            console.warn(`#${SECTION_ID} container not found — add it to index.html (see the header comment in decree-status-tracking.js).`);
            return null;
        }
        ensureStyles();
        section.innerHTML = `
            <div class="dst-header" style="margin-bottom: 12px;">
                <h2 style="font-size: 20px; font-weight: 800; margin: 0;">متابعة حالة طلبات القرارات (SMC)</h2>
                <p class="dst-muted" style="margin: 4px 0 0;">يتم تحديث الحالة يومياً تلقائياً حتى الوصول لحالة نهائية (قرار نهائى / خطاب إدارى / إلغاء).</p>
            </div>
            <div class="dst-tabs" id="dstTabs"></div>
            <div class="dst-toolbar">
                <input type="text" id="dstSearch" placeholder="بحث بالاسم / الرقم القومي / رقم الطلب" style="min-width: 260px;" />
                <select id="dstSubStatus" style="display:none;">
                    <option value="all">كل الحالات الفرعية</option>
                    ${PENDING_SUB_STATUSES.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')}
                </select>
                <span id="dstResultCount" class="dst-muted"></span>
                <button class="dst-export-btn" id="dstExportBtn" type="button">
                    <i class="ri-file-excel-2-line"></i> تصدير Excel
                </button>
                <button class="dst-export-btn" id="dstRefreshBtn" type="button" style="background:#334155;">
                    <i class="ri-refresh-line"></i> تحديث
                </button>
            </div>
            <div id="dstResults"></div>
        `;
        section.querySelector('#dstSearch').addEventListener('input', renderActiveTab);
        section.querySelector('#dstSubStatus').addEventListener('change', renderActiveTab);
        section.querySelector('#dstExportBtn').addEventListener('click', exportActiveTab);
        section.querySelector('#dstRefreshBtn').addEventListener('click', () => loadData(true));
        return section;
    }

    function renderTabs() {
        const el = document.getElementById('dstTabs');
        if (!el) return;
        el.innerHTML = BUCKETS.map(b => {
            const count = allRows.filter(r => r.tracking_bucket === b.key).length;
            const active = b.key === activeBucket ? 'active' : '';
            return `<button type="button" class="dst-tab ${active}" data-bucket="${b.key}">
                ${escapeHtml(b.label)} <span class="dst-count">(${count})</span>
            </button>`;
        }).join('');
        el.querySelectorAll('[data-bucket]').forEach(btn => {
            btn.addEventListener('click', () => {
                activeBucket = btn.dataset.bucket;
                renderTabs();
                const subStatusEl = document.getElementById('dstSubStatus');
                if (subStatusEl) subStatusEl.style.display = activeBucket === 'pending' ? '' : 'none';
                renderActiveTab();
            });
        });
    }

    function getFilteredRows() {
        const section = document.getElementById(SECTION_ID);
        const query = (section?.querySelector('#dstSearch')?.value || '').trim().toLowerCase();
        const subStatus = section?.querySelector('#dstSubStatus')?.value || 'all';
        return allRows.filter(r => {
            if (r.tracking_bucket !== activeBucket) return false;
            if (activeBucket === 'pending' && subStatus !== 'all' && r.live_status !== subStatus) return false;
            if (!query) return true;
            const haystack = [r.patient_name, r.national_id, r.patient_file_number, r.request_number, r.live_status]
                .filter(Boolean).join(' ').toLowerCase();
            return haystack.includes(query);
        });
    }

    function rowHtml(r) {
        const meta = bucketMeta(r.tracking_bucket);
        const badge = `<span class="dst-badge ${meta.badgeClass}">${escapeHtml(r.live_status || meta.label)}</span>`;
        let extraCol = '<td class="dst-muted">-</td>';
        if (r.tracking_bucket === 'admin_letter') {
            const respId = `dst-resp-${r.case_id}`;
            const full = escapeHtml(r.admin_letter_response_text || 'لا يوجد نص محفوظ لهذا الخطاب بعد.');
            extraCol = `<td>
                <div>${escapeHtml(formatDate(r.admin_letter_committee_date))}</div>
                <span class="dst-response-toggle" data-toggle="${respId}">عرض نص الخطاب</span>
                <div id="${respId}" class="dst-response-text" style="display:none; margin-top:6px;">${full}</div>
            </td>`;
        } else if (r.tracking_bucket === 'approved') {
            extraCol = `<td class="dst-muted">${escapeHtml(formatDate(r.smc_request_date))}</td>`;
        }
        return `<tr>
            <td><strong>${escapeHtml(r.patient_name || '-')}</strong><div class="dst-muted">ملف ${escapeHtml(r.patient_file_number || '-')}</div></td>
            <td class="font-mono">${escapeHtml(r.national_id || '-')}</td>
            <td class="font-mono">${escapeHtml(r.request_number || '-')}</td>
            <td>${escapeHtml(formatDate(r.submitted_at))}</td>
            <td>${badge}</td>
            ${extraCol}
        </tr>`;
    }

    function renderActiveTab() {
        const root = document.getElementById('dstResults');
        const countEl = document.getElementById('dstResultCount');
        if (!root) return;
        if (!dataLoaded) {
            root.innerHTML = '<div class="dst-muted" style="text-align:center; padding: 40px 0;">جارٍ التحميل...</div>';
            return;
        }
        const rows = getFilteredRows();
        if (countEl) countEl.textContent = `${rows.length} طلب`;
        if (!rows.length) {
            root.innerHTML = '<div class="dst-muted" style="text-align:center; padding: 40px 0;">لا توجد طلبات في هذا القسم حالياً</div>';
            return;
        }
        const meta = bucketMeta(activeBucket);
        const extraHeader = activeBucket === 'admin_letter'
            ? 'تاريخ اللجنة / نص الخطاب'
            : (activeBucket === 'approved' ? 'تاريخ آخر تحديث من الموقع' : '-');
        root.innerHTML = `<table class="dst-table"><thead><tr>
            <th>المريض</th><th>الرقم القومي</th><th>رقم الطلب</th><th>تاريخ الإرسال</th><th>الحالة (${escapeHtml(meta.label)})</th><th>${escapeHtml(extraHeader)}</th>
        </tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table>`;
        root.querySelectorAll('[data-toggle]').forEach(el => {
            el.addEventListener('click', () => {
                const target = document.getElementById(el.dataset.toggle);
                if (!target) return;
                const showing = target.style.display !== 'none';
                target.style.display = showing ? 'none' : 'block';
                el.textContent = showing ? 'عرض نص الخطاب' : 'إخفاء نص الخطاب';
            });
        });
    }

    function exportActiveTab() {
        const rows = getFilteredRows();
        if (!rows.length) return toast('لا توجد بيانات لتصديرها', 'error');
        if (!global.XLSX) return toast('مكتبة Excel غير متاحة', 'error');
        const meta = bucketMeta(activeBucket);
        const exportRows = rows.map(r => ({
            'اسم المريض': r.patient_name || '',
            'رقم الملف': r.patient_file_number || '',
            'الرقم القومي': r.national_id || '',
            'رقم الطلب': r.request_number || '',
            'تاريخ الإرسال': r.submitted_at || '',
            'الحالة': r.live_status || meta.label,
            'تاريخ لجنة القرار (خطاب إدارى)': r.admin_letter_committee_date || '',
            'نص الخطاب الإدارى': r.admin_letter_response_text || '',
            'تاريخ آخر تحديث من الموقع': r.smc_request_date || '',
            'خطة العلاج': r.treatment_plan_text || '',
        }));
        const ws = global.XLSX.utils.json_to_sheet(exportRows);
        const wb = global.XLSX.utils.book_new();
        global.XLSX.utils.book_append_sheet(wb, ws, meta.label.slice(0, 30));
        global.XLSX.writeFile(wb, `decree_smc_status_${meta.key}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

    async function fetchRows() {
        const url = `${SUPABASE_URL}/rest/v1/${VIEW_NAME}?select=*&order=submitted_at.desc`;
        if (typeof global.fetchAllPages === 'function') {
            return global.fetchAllPages(url, getHeaders(), ROW_LIMIT);
        }
        const res = await global.axios.get(`${url}&limit=${ROW_LIMIT}`, { headers: getHeaders() });
        return res.data || [];
    }

    async function loadData(isManualRefresh) {
        const root = document.getElementById('dstResults');
        try {
            allRows = await fetchRows();
            dataLoaded = true;
            renderTabs();
            renderActiveTab();
            if (isManualRefresh) toast('تم تحديث البيانات', 'success');
        } catch (error) {
            const message = error.response?.data?.message || error.message || 'خطأ غير معروف';
            if (root) {
                root.innerHTML = `<div style="padding:16px; border-radius:8px; background:#fef3c7; color:#92400e;">
                    لم يتم تحميل بيانات المتابعة. تأكد من تشغيل SQL الخاص بالعرض decree_smc_status_tracking. ${escapeHtml(message)}
                </div>`;
            }
            console.error('[decree-status-tracking] load failed:', error);
        }
    }

    global.loadDecreeStatusTracking = async function () {
        const section = renderShell();
        if (!section) return;
        section.classList.remove('hidden');
        activeBucket = 'pending';
        await loadData(false);
    };

    console.log('✅ Decree status tracking module loaded');
})(window);
