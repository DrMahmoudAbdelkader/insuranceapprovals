/**
 * Decree Value Left Module
 *
 * Search by patient ID -> triggers the patient-decree-lookup Edge
 * Function -> polls decree_value_lookup_requests until 'done'/'error'
 * -> renders one row per decree from decree_value_lookup_results,
 * each with the total value, the value left on the SMC website, the
 * still-pending-unsubmitted value pulled from Enhanced Monitor, the
 * issuing/expiry dates, the final real value left (website value left
 * minus pending unsubmitted value), the treatment plan's simple name,
 * the reception-friendly display name (reception_display_name --
 * seeded from treatment_plans.xlsx via map_reception_display_names.py,
 * shown alongside treatment_plan_name rather than instead of it, since
 * they serve different readers), whether it's the CURRENT decree for
 * that treatment plan or a
 * superseded/previous-cycle one, and whether it currently covers one
 * more dose.
 *
 * Wired into loader.js the same way every other module is: an entry
 * in the `mods` array (script tag), a SIDEBAR_BUTTONS entry, a
 * getSectionId() mapping, a navigateTo() hook, and an ensureSection()
 * call once window.decreeValueLeftReady is true. See loader-patch/
 * README.md for the exact lines to add.
 *
 * Left deliberately easy to extend further (see the note at the
 * bottom of renderResultsTable() about adding new columns).
 */

(function () {
    console.log('🔧 Decree Value Left Module loading...');

    window.decreeValueLeftReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const POLL_INTERVAL_MS = 2000;
    const POLL_TIMEOUT_MS = 5 * 60 * 1000; // give up after 5 minutes

    let pollTimer = null;
    let pollDeadline = 0;

    function escapeHtml(text) {
        if (text === null || text === undefined) return '';
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function fmtMoney(v) {
        if (v === null || v === undefined) return '—';
        return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtDate(v) {
        return v || '—';
    }

    // regimen_status -> { label, css }
    const REGIMEN_BADGES = {
        current:         { label: 'الحالي',              css: 'bg-green-100 text-green-800' },
        previous_cycle:  { label: 'دورة سابقة',           css: 'bg-amber-100 text-amber-800' },
        superseded:      { label: 'تم استبداله',           css: 'bg-gray-200 text-gray-700' },
        superseded_by_protocol_shift: { label: 'تم تغيير البروتوكول', css: 'bg-orange-100 text-orange-800' },
        unmapped:        { label: 'غير مصنف بعد',          css: 'bg-red-100 text-red-800' },
    };

    function regimenBadgeHtml(status) {
        const b = REGIMEN_BADGES[status] || { label: status || '—', css: 'bg-gray-100 text-gray-600' };
        return `<span class="px-2 py-1 rounded-full text-xs font-medium ${b.css}">${escapeHtml(b.label)}</span>`;
    }

    function doseCoverageHtml(row) {
        // Only meaningful for the current decree in its treatment-plan group.
        if (row.regimen_status !== 'current') return '<span class="text-gray-400">—</span>';
        if (row.next_dose_covered === true) {
            return '<span class="text-green-700 font-medium">✓ تغطي الجرعة القادمة</span>';
        }
        if (row.next_dose_covered === false) {
            return '<span class="text-red-600 font-bold">✗ غير كافية</span>';
        }
        return '<span class="text-amber-600">لا توجد قيمة حد أدنى مسجلة</span>'; // NULL -- no cutoff data yet
    }

    /* ─── Section markup ─────────────────────────────────────────── */
    function createDecreeValueLeftSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        if (document.getElementById('decreeValueLeftSection')) return true;

        const section = document.createElement('div');
        section.id = 'decreeValueLeftSection';
        section.className = 'section hidden';
        section.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 mb-6">
                <h2 class="text-2xl font-bold mb-6">القيمة المتبقية بقرارات المريض</h2>

                <div class="flex gap-3 items-end mb-4">
                    <div class="flex-1">
                        <label class="block text-sm font-medium mb-1">الرقم القومي للمريض</label>
                        <input type="text" id="dvlPatientId" placeholder="أدخل الرقم القومي"
                               class="w-full p-3 border rounded-xl" autocomplete="off"
                               onkeydown="if(event.key==='Enter') dvlSearch();">
                    </div>
                    <button onclick="dvlSearch()" id="dvlSearchBtn"
                            class="bg-indigo-600 text-white px-6 py-3 rounded-xl">
                        <i class="ri-search-line"></i> بحث
                    </button>
                </div>

                <div id="dvlStatus" class="text-sm text-gray-500 mb-4"></div>
                <div id="dvlResultsWrap" class="overflow-x-auto"></div>
            </div>
        `;
        mainContainer.appendChild(section);
        return true;
    }

    /* ─── Search flow ────────────────────────────────────────────── */
    async function dvlSearch() {
        const input = document.getElementById('dvlPatientId');
        const patientId = (input?.value || '').trim();
        if (!patientId) {
            window.showToast ? window.showToast('الرجاء إدخال الرقم القومي', 'error') : alert('الرجاء إدخال الرقم القومي');
            return;
        }

        stopPolling();
        setStatus('جاري إرسال الطلب...');
        setResultsHtml('');
        setSearchBtnDisabled(true);

        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const resp = await axios.post(
                `${SUPABASE_URL}/functions/v1/patient-decree-lookup`,
                { patient_id: patientId },
                { headers }
            );
            const requestId = resp.data?.request_id;
            if (!requestId) {
                throw new Error('لم يتم استلام رقم الطلب من الخادم');
            }
            setStatus('جاري البحث عن قرارات المريض ... قد يستغرق هذا دقيقة أو أكثر.');
            pollDeadline = Date.now() + POLL_TIMEOUT_MS;
            startPolling(requestId, pollRequest, 2000, 8000);
        } catch (e) {
            console.error('dvlSearch error:', e);
            setStatus(`تعذر بدء البحث: ${e.response?.data?.error || e.message}`, true);
            setSearchBtnDisabled(false);
        }
    }

    async function pollRequest(requestId) {
        if (Date.now() > pollDeadline) {
            stopPolling();
            setStatus('انتهت مهلة الانتظار — حاول مرة أخرى.', true);
            setSearchBtnDisabled(false);
            return;
        }

        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const resp = await axios.get(
                `${SUPABASE_URL}/rest/v1/decree_value_lookup_requests?select=status,error_message&id=eq.${requestId}`,
                { headers }
            );
            const req = resp.data?.[0];
            if (!req) return; // not written yet, keep polling

            if (req.status === 'pending') return; // keep polling

            stopPolling();
            setSearchBtnDisabled(false);

            if (req.status === 'error') {
                setStatus(`فشل البحث: ${req.error_message || 'خطأ غير معروف'}`, true);
                return;
            }

            // status === 'done' -> fetch results
            const resultsResp = await axios.get(
                `${SUPABASE_URL}/rest/v1/decree_value_lookup_results?select=*&request_id=eq.${requestId}&order=decree_number.asc`,
                { headers }
            );
            const rows = resultsResp.data || [];
            if (!rows.length) {
                setStatus('لا توجد قرارات مسجلة لهذا المريض.');
                setResultsHtml('');
                return;
            }
            setStatus(`تم العثور على ${rows.length} قرار(ات).`);
            renderResultsTable(rows);
        } catch (e) {
            console.error('pollRequest error:', e);
            // transient network hiccup -- keep polling rather than
            // aborting on one failed poll
        }
    }


    // Polling with gentle back-off: first check after 2s, then the wait grows
    // by 25% of the base each round up to 8s. A fixed-interval poll made
    // dozens-to-hundreds of REST calls per search (log ingestion).
    let pollGen = 0;
    function startPolling(requestId, tickFn, baseMs, capMs) {
        const gen = ++pollGen;
        let n = 0;
        const tick = async () => {
            if (gen !== pollGen) return;           // superseded or stopped
            await tickFn(requestId);
            if (gen !== pollGen || pollTimer === null) return;
            n++;
            pollTimer = setTimeout(tick, Math.min(baseMs * (1 + n * 0.25), capMs));
        };
        pollTimer = setTimeout(tick, baseMs);
    }

    function stopPolling() {
        pollGen++;
        if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    }

    /* ─── Rendering ──────────────────────────────────────────────── */
    function renderResultsTable(rows) {
        // NOTE for future refinement: every column shown here is pulled
        // straight from decree_value_lookup_results, so adding a new
        // column later is just: (1) add it to that table + the SELECT
        // above (already select=*), (2) add a <th>/<td> pair below.
        //
        // Rows are sorted so each treatment-plan's current decree
        // leads its superseded/previous-cycle siblings, purely for
        // readability -- the underlying data/order from the DB is
        // unchanged.
        const sorted = [...rows].sort((a, b) => {
            const nameA = a.treatment_plan_name || '';
            const nameB = b.treatment_plan_name || '';
            if (nameA !== nameB) return nameA.localeCompare(nameB);
            const rank = { current: 0, previous_cycle: 1, superseded: 1, superseded_by_protocol_shift: 1, unmapped: 2 };
            return (rank[a.regimen_status] ?? 3) - (rank[b.regimen_status] ?? 3);
        });

        const html = `
            <table class="w-full text-sm border-collapse">
                <thead>
                    <tr class="bg-gray-50 border-b">
                        <th class="p-3 text-right">رقم القرار</th>
                        <th class="p-3 text-right">وصف القرار</th>
                        <th class="p-3 text-right">الاسم المختصر</th>
                        <th class="p-3 text-right">خطة العلاج</th>
                        <th class="p-3 text-right">الحالة</th>
                        <th class="p-3 text-right">القيمة الإجمالية</th>
                        <th class="p-3 text-right">القيمة المتبقية بالموقع</th>
                        <th class="p-3 text-right">قيمة معلقة للتسجيل</th>
                        <th class="p-3 text-right">تاريخ الإصدار</th>
                        <th class="p-3 text-right">تاريخ الانتهاء</th>
                        <th class="p-3 text-right font-bold">القيمة الحقيقية المتبقية</th>
                        <th class="p-3 text-right">تغطية الجرعة القادمة</th>
                    </tr>
                </thead>
                <tbody>
                    ${sorted.map(r => `
                        <tr class="border-b hover:bg-gray-50 ${r.regimen_status !== 'current' ? 'opacity-60' : ''}">
                            <td class="p-3 font-mono">${escapeHtml(r.decree_number)}</td>
                            <td class="p-3">${escapeHtml(r.decree_description)}</td>
                            <td class="p-3">${escapeHtml(r.reception_display_name) || '—'}</td>
                            <td class="p-3">${escapeHtml(r.treatment_plan_name) || '—'}</td>
                            <td class="p-3">${regimenBadgeHtml(r.regimen_status)}</td>
                            <td class="p-3">${fmtMoney(r.decree_total_value)}</td>
                            <td class="p-3">${fmtMoney(r.decree_value_left_website)}</td>
                            <td class="p-3 text-amber-700">${fmtMoney(r.pending_unsubmitted_value)}</td>
                            <td class="p-3">${fmtDate(r.issuing_date)}</td>
                            <td class="p-3">${fmtDate(r.decree_expiry_date)}</td>
                            <td class="p-3 font-bold ${Number(r.real_value_left) <= 0 ? 'text-red-600' : 'text-green-700'}">
                                ${fmtMoney(r.real_value_left)}
                            </td>
                            <td class="p-3">${doseCoverageHtml(r)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
        setResultsHtml(html);
    }

    function setStatus(text, isError) {
        const el = document.getElementById('dvlStatus');
        if (el) {
            el.textContent = text;
            el.className = `text-sm mb-4 ${isError ? 'text-red-600' : 'text-gray-500'}`;
        }
    }

    function setResultsHtml(html) {
        const el = document.getElementById('dvlResultsWrap');
        if (el) el.innerHTML = html;
    }

    function setSearchBtnDisabled(disabled) {
        const btn = document.getElementById('dvlSearchBtn');
        if (btn) btn.disabled = disabled;
    }

    /* ─── Init ───────────────────────────────────────────────────── */
    function init() {
        console.log('🔧 Initializing Decree Value Left Module...');
        try {
            createDecreeValueLeftSection();
            window.dvlSearch = dvlSearch;
            window.decreeValueLeftReady = true;
            console.log('✅ Decree Value Left Module ready');
        } catch (e) {
            console.error('❌ Decree Value Left Module failed:', e);
            window.decreeValueLeftReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
