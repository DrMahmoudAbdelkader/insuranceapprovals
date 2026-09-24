/**
 * decree-status-tracking.js
 *
 * Standalone module — daily-updated LIVE tracking of every decree request
 * this app has already submitted to SMC, until each one reaches a final
 * status (قرار نهائى / خطاب ادارى / ملغى) — and afterwards it stays listed
 * under its final tab, with the admin-letter response text.
 *
 * Does NOT re-implement any scraping. The daily GitHub Action
 * (decree-status-sync.yml -> decree_status_and_letters_sync.py) re-checks
 * every open attempt's real SMC status, writes it to
 * decree_request_attempts (smc_status_raw / smc_status_normalized /
 * response_text) and advances decree_request_cases.case_status when a
 * final status is reached. This module only READS the view
 * decree_smc_status_tracking. That view must be the version from
 * decree_smc_status_tracking_FIX.sql — the original only returned cases
 * still at case_status='SUBMITTED', which is why the final tabs were
 * empty (see the fallback note below, which covers the gap until the fix
 * is applied).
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

    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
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

    // ─── fallback for the confirmed decree_smc_status_tracking gap ──────────
    // Root cause (confirmed against the actual view SQL and the actual sync
    // script — decree_status_and_letters_sync.py / decree-status-sync.yml):
    // decree_smc_status_tracking's WHERE clause required
    // decree_request_cases.case_status = 'SUBMITTED'. But the daily sweep is
    // exactly what ADVANCES case_status the moment a request reaches a final
    // SMC outcome, via that script's own BUCKET_TO_CASE_STATUS map:
    //     Approved                              -> FINAL_APPROVED
    //     Admin_Letter (خطاب ادارى, a refusal)   -> FINAL_DECLINED  (see
    //         note below — NOT the literal case_status value 'ADMIN_LETTER')
    //     Cancelled / Cancelled_For_Edit /
    //     Cancelled_By_Request                  -> CANCELLED
    // So the instant a row would need to move into "معتمد (قرار نهائى)" /
    // "خطاب إدارى" / "ملغى", the view's own WHERE clause had already
    // excluded it — that's why those tabs showed (0) while
    // decree-request-entry.js, which reads case_status straight off the
    // table instead of through this view, correctly showed the same rows.
    //
    // IMPORTANT: decree_request_cases.case_status ALSO independently allows
    // a literal 'ADMIN_LETTER' value (it's still in the column's own CHECK
    // constraint, and decree-request-entry.js's manual "تحديث الحالة" panel
    // can set it directly) — that is a DIFFERENT path from the automated
    // sync's Admin_Letter outcome, which lands on FINAL_DECLINED instead
    // specifically so it doesn't keep reading as "in progress" (see the
    // sync script's comment on BUCKET_TO_CASE_STATUS). Both are genuinely
    // "خطاب إدارى" from a user's point of view, so both need to land in the
    // 'admin_letter' bucket here — see resolveFallbackBucket() below,
    // which is why this can't be a flat case_status -> bucket map.
    //
    // The real fix is the view itself: decree_smc_status_tracking_FIX.sql
    // (delivered alongside this file) drops the case_status='SUBMITTED'
    // restriction entirely — the tracking_bucket CASE expression inside the
    // view was ALREADY correct (it keys off the attempt's own
    // smc_status_normalized, not case_status), it just never got the chance
    // to run for a finished request. Once that SQL is applied, the view
    // covers these cases itself and this fallback becomes a no-op for them
    // (see the seenCaseIds de-dupe in loadData()) — it's kept here as
    // defense-in-depth for whenever the SQL hasn't been (re-)applied yet.
    const FALLBACK_CASE_STATUSES = ['ADMIN_LETTER', 'FINAL_APPROVED', 'FINAL_DECLINED', 'CANCELLED'];
    const FALLBACK_LIVE_STATUS_LABEL = {
        ADMIN_LETTER: 'خطاب ادارى',
        FINAL_APPROVED: 'قرار نهائى',
        CANCELLED: 'ملغى',
        // FINAL_DECLINED has no single label here — resolveFallbackBucket()
        // only ever routes it to 'admin_letter' (the one outcome this app's
        // pipeline currently stamps FINAL_DECLINED for), so it always shows
        // "خطاب ادارى" too. See resolveFallbackBucket()'s own comment for
        // the (currently theoretical) case of a FINAL_DECLINED that isn't.
    };

    // A case_status alone doesn't always say which bucket a case belongs in
    // (see the FINAL_DECLINED note above) — this also needs the latest
    // attempt's smc_status_normalized to disambiguate.
    function resolveFallbackBucket(caseStatus, smcStatusNormalized) {
        if (caseStatus === 'ADMIN_LETTER') return 'admin_letter';
        if (caseStatus === 'FINAL_APPROVED') return 'approved';
        if (caseStatus === 'CANCELLED') return 'cancelled';
        if (caseStatus === 'FINAL_DECLINED') {
            // Today BUCKET_TO_CASE_STATUS only ever produces FINAL_DECLINED
            // for the Admin_Letter bucket, so this is effectively always
            // true — but check smc_status_normalized rather than assuming,
            // in case a future case_status_check addition or a manual edit
            // ever routes something else there.
            return smcStatusNormalized === 'Admin_Letter' ? 'admin_letter' : null;
        }
        return null;
    }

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

    // Raw fetch for the fallback: every case sitting at one of the
    // case_statuses the view drops (see FALLBACK_CASE_STATUSES above), with
    // the patient fields the table needs and every attempt so the latest one
    // (by created_at) can supply the SMC request number / response text /
    // submitted date / smc_status_normalized — mirrors what
    // decree_smc_status_tracking itself would have joined.
    async function fetchFallbackFinalRows() {
        const statuses = FALLBACK_CASE_STATUSES.join(',');
        const url = `${SUPABASE_URL}/rest/v1/decree_request_cases`
            + `?select=id,case_status,created_at,patients(name,national_id,patient_file_number),`
            + `decree_request_attempts(website_request_id,response_text,submitted_at,created_at,smc_status_normalized)`
            + `&case_status=in.(${statuses})&order=created_at.desc&limit=${ROW_LIMIT}`;
        const res = await global.axios.get(url, { headers: getHeaders() });
        return res.data || [];
    }

    // Turns the raw fallback cases into rows shaped exactly like
    // decree_smc_status_tracking's own output, so rowHtml()/getFilteredRows()/
    // exportActiveTab() don't need to know a fallback exists at all.
    async function buildFallbackRows(rawCases, seenCaseIds) {
        const filtered = (rawCases || []).filter(c => !seenCaseIds.has(Number(c.id)));
        if (!filtered.length) return [];

        const withLatestAttempt = filtered.map(c => {
            const attempts = Array.isArray(c.decree_request_attempts) ? c.decree_request_attempts.slice() : [];
            attempts.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
            return { c, latest: attempts[0] || {}, bucket: resolveFallbackBucket(c.case_status, (attempts[0] || {}).smc_status_normalized) };
        }).filter(x => x.bucket); // drops the theoretical FINAL_DECLINED-but-not-Admin_Letter case — see resolveFallbackBucket()

        // Committee date has no source anywhere in THIS app's own pipeline
        // (decree_status_and_letters_sync.py never extracts one — see
        // decree_smc_status_tracking_FIX.sql's comment). decree_admin_letter_details
        // belongs to a different repo's pipeline (request_status_sync.py) that
        // may or may not be running against this same Supabase project, so
        // it's used here only as an OPTIONAL bonus for committee_date when it
        // happens to have a matching row — never for response_text, since
        // decree_request_attempts.response_text (the same field this view
        // itself already exposes, and the same field decree-request-entry.js's
        // "تحديث الحالة" panel fills in) is this app's own authoritative
        // source and always takes priority below.
        const adminLetterReqIds = [...new Set(
            withLatestAttempt
                .filter(x => x.bucket === 'admin_letter' && x.latest.website_request_id)
                .map(x => String(x.latest.website_request_id))
        )];
        const letterDetailsByReq = new Map();
        if (adminLetterReqIds.length) {
            try {
                const res = await global.axios.get(
                    `${SUPABASE_URL}/rest/v1/decree_admin_letter_details`
                    + `?select=request_number,committee_date,response_text`
                    + `&request_number=in.(${adminLetterReqIds.join(',')})`,
                    { headers: getHeaders() }
                );
                (res.data || []).forEach(d => letterDetailsByReq.set(String(d.request_number), d));
            } catch (error) {
                // Best-effort and expected to fail if that other pipeline isn't
                // set up here — committee_date just stays blank, exactly like
                // the view's own hardcoded null.
                console.warn('[decree-status-tracking] decree_admin_letter_details not available for the committee-date bonus (fine if that pipeline isn\'t set up here)',
                    error.response?.data?.message || error.message);
            }
        }

        return withLatestAttempt.map(({ c, latest, bucket }) => {
            const patient = c.patients || {};
            const letterDetails = letterDetailsByReq.get(String(latest.website_request_id)) || null;
            return {
                case_id: c.id,
                tracking_bucket: bucket,
                live_status: FALLBACK_LIVE_STATUS_LABEL[c.case_status] || c.case_status,
                patient_name: patient.name || '',
                national_id: patient.national_id || '',
                patient_file_number: patient.patient_file_number || '',
                request_number: latest.website_request_id || '',
                submitted_at: latest.submitted_at || latest.created_at || c.created_at,
                admin_letter_response_text: latest.response_text || (letterDetails && letterDetails.response_text) || '',
                admin_letter_committee_date: (letterDetails && letterDetails.committee_date) || '',
                smc_request_date: latest.submitted_at || c.created_at,
                treatment_plan_text: '', // not available without a further plan lookup; left blank rather than guessed
            };
        });
    }

    async function loadData(isManualRefresh) {
        const root = document.getElementById('dstResults');
        try {
            const viewRows = await fetchRows();
            let fallbackRows = [];
            try {
                const seenCaseIds = new Set(viewRows.map(r => Number(r.case_id)));
                const rawFallback = await fetchFallbackFinalRows();
                fallbackRows = await buildFallbackRows(rawFallback, seenCaseIds);
            } catch (fallbackError) {
                // Best-effort: if the fallback query itself fails (e.g. RLS,
                // or the patients/decree_request_attempts embed rejected for
                // some reason) the view's own rows still render as before —
                // this only ever adds coverage, never removes it.
                console.warn('[decree-status-tracking] fallback fetch for admin_letter/approved/cancelled failed',
                    fallbackError.response?.data?.message || fallbackError.message);
            }
            allRows = viewRows.concat(fallbackRows)
                .sort((a, b) => new Date(b.submitted_at || 0) - new Date(a.submitted_at || 0));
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
