/**
 * pharmacy-mapping.js
 *
 * Owns pharmacy_patient_code_mapping: the table that ties an internal
 * pharmacy-system patient code to a real patients.id. Every other piece
 * of the dispensing-reconciliation pipeline (pharmacy-dispensing-upload.js,
 * dispensing-reconciliation.js) depends on this being populated first —
 * nothing downstream can resolve a pharmacy code to a national id without it.
 *
 * Two things this screen does:
 *   1. Bulk import: upload the B-Connect-style mapping sheet (Patient_Code,
 *      National_ID, Patient_Name columns). For each row: find-or-create the
 *      patients row by national_id (patients.id is the real anchor used
 *      everywhere else in the app — see revenue_entries.patient_id), then
 *      upsert the mapping row (unique on patient_code).
 *   2. Manual triage: shows pharmacy codes that appear in
 *      pharmacy_dispensing_entries but have NO mapping row yet — the
 *      "still unresolved" queue you fix by hand, same shape as the
 *      needs-review.js triage screen.
 *
 * SCHEMA NOTE (2026-08): patient_code is now TEXT on both
 * pharmacy_patient_code_mapping and pharmacy_dispensing_entries (it used
 * to be coerced to a number here — that broke the moment a code carried a
 * letter). Every write path below now keeps patient_code as a trimmed
 * string end-to-end; never wrap it in Number(). national_id is, as before,
 * handled as TEXT everywhere — some ids carry a leading letter (economy /
 * non-native patients), and numeric coercion silently drops leading zeros
 * on the rest.
 *
 * New-patient creation: patients.financial_state is NOT NULL with no DB
 * default, so any row here that needs a brand-new patients row (national_id
 * not already on file) must supply one explicitly — see
 * DEFAULT_FINANCIAL_STATE ('State Fund', confirmed via a direct
 * patients_UPLOAD_1.csv import), editable per-batch in the upload-preview
 * panel and per-patient in the manual-resolve prompt. Existing patients are
 * never touched by this value.
 *
 * Search: three independent boxes (code / national id / name) — each is
 * its own AND-combined filter, none of them filter live as you type.
 * Typing never touches the table; the table only re-filters when you
 * press the "بحث" button or hit Enter in one of the boxes. That keeps the
 * screen responsive on a slow connection or a big mapping table, and lets
 * you type a value with pauses without it stuttering mid-keystroke.
 *
 * The table itself is paginated client-side (rows are already fully
 * fetched once at load) with a selectable page size (50 up to 1000), so
 * the DOM only ever holds one page's worth of rows instead of re-drawing
 * hundreds/thousands of <tr> nodes on every interaction.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const PAGE_SIZE_OPTIONS = [50, 100, 200, 500, 1000];
    // Confirmed accepted value (from your direct patients_UPLOAD_1.csv
    // import) — used whenever this screen has to create a brand-new
    // patients row and no other value was given. Editable per-batch in the
    // upload-preview panel, and per-patient in the manual-resolve prompt.
    const DEFAULT_FINANCIAL_STATE = 'State Fund';

    function headers(extra) {
        return { ...(window.getHeaders ? window.getHeaders() : {}), ...(extra || {}) };
    }

    function esc(s) {
        return String(s ?? '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[c]));
    }

    function statCard(icon, colorClasses, value, label) {
        return `
            <div class="stats-card rounded-xl p-4 text-center border border-gray-100 shadow-sm ${colorClasses}">
                <div class="flex items-center justify-center gap-1.5 mb-1">
                    <i class="${icon} text-lg"></i>
                    <div class="stat-number text-lg font-bold">${value}</div>
                </div>
                <div class="text-xs text-gray-500">${label}</div>
            </div>`;
    }

    // patients.national_id is unrestricted TEXT (not null, unique) — no
    // format rule at all in the DB. This used to enforce "optional single
    // leading letter + 4-15 digits", which was stricter than the schema
    // itself and silently rejected real national IDs that didn't fit that
    // shape (multiple letters, different lengths, etc.). Now it only
    // guards against genuinely empty/garbage cells, matching what the DB
    // actually accepts.
    function looksLikeValidId(id) {
        const v = String(id || '').trim();
        return v.length >= 1 && v.length <= 50;
    }

    // patient_code is unrestricted TEXT (not null, unique) in the DB too —
    // same story as national ID above. Only reject genuinely empty cells
    // or absurdly long values that are almost certainly a parsing mistake.
    function looksLikeValidCode(code) {
        const v = String(code || '').trim();
        return v.length >= 1 && v.length <= 50;
    }

    let _mappingRows = [];
    let _unresolvedCodes = [];
    let _view = 'mapping';           // 'mapping' | 'unresolved'
    let _filters = { code: '', nationalId: '', name: '' }; // applied filters (not live)
    let _page = 1;
    let _pageSize = 50;
    let _uPage = 1;                  // unresolved-queue page
    let _uploadPreview = null;       // { rows, fileName } staged before commit
    let _uploadResult = null;        // summary after commit
    let _uploading = false;
    let _loading = false;
    let _stats = { mapped: 0, unresolved: 0 };

    // -----------------------------------------------------------------
    // Data loading
    // -----------------------------------------------------------------
    // Paging uses limit/offset in the URL, NOT a Range header: requests with a
    // Range header are served uncompressed (no gzip) by Supabase, ~10x the egress.
    async function fetchMappingRows() {
        const PAGE = 1000;
        let offset = 0, all = [];
        while (true) {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/pharmacy_patient_code_mapping?select=id,patient_code,patient_id,national_id_raw,name_snapshot,match_method,updated_at&order=updated_at.desc&limit=${PAGE}&offset=${offset}`,
                { headers: headers() }
            );
            const batch = r.data || [];
            all = all.concat(batch);
            if (batch.length < PAGE) break;
            offset += PAGE;
        }
        _mappingRows = all;
        _stats.mapped = all.length;
    }

    // Pharmacy codes that show up in pharmacy_dispensing_entries but have
    // no row in the mapping table yet.
    //
    // PREFERRED: the server-side view `pharmacy_unresolved_codes`
    // (supabase_egress_views.sql) does the anti-join in the database and
    // returns only the unresolved codes (usually a few KB).
    // FALLBACK (view not created yet): the original behaviour — page through
    // pharmacy_dispensing_entries — but with limit/offset so gzip applies.
    async function fetchUnresolvedCodes() {
        try {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/pharmacy_unresolved_codes?select=patient_code,patient_name_raw&order=patient_code.asc&limit=1000`,
                { headers: headers() }
            );
            _unresolvedCodes = r.data || [];
            _stats.unresolved = _unresolvedCodes.length;
            return;
        } catch (e) {
            if (!(e.response && (e.response.status === 404 || e.response.status === 400))) throw e;
        }

        const PAGE = 1000;
        let offset = 0, allDispensing = [];
        while (true) {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/pharmacy_dispensing_entries?select=patient_code,patient_name_raw&order=patient_code.asc&limit=${PAGE}&offset=${offset}`,
                { headers: headers() }
            );
            const batch = r.data || [];
            allDispensing = allDispensing.concat(batch);
            if (batch.length < PAGE) break;
            offset += PAGE;
        }
        const seen = new Set();
        const distinctPharmacy = [];
        allDispensing.forEach(r => {
            if (seen.has(r.patient_code)) return;
            seen.add(r.patient_code);
            distinctPharmacy.push(r);
        });

        const mappedCodes = new Set(_mappingRows.map(m => String(m.patient_code)));
        _unresolvedCodes = distinctPharmacy.filter(r => !mappedCodes.has(String(r.patient_code)));
        _stats.unresolved = _unresolvedCodes.length;
    }

    // -----------------------------------------------------------------
    // Find-or-create patient by national_id, then upsert mapping row.
    // Used both by the bulk importer and by the manual "resolve" form.
    // -----------------------------------------------------------------
    async function findOrCreatePatientId(nationalId, name, financialState) {
        const idClean = String(nationalId).trim();
        const existing = await axios.get(
            `${SUPABASE_URL}/rest/v1/patients?select=id&national_id=eq.${encodeURIComponent(idClean)}`,
            { headers: headers() }
        );
        if (existing.data && existing.data.length) return existing.data[0].id;

        // patients.financial_state is NOT NULL with no default — inserting
        // without it is what was causing every "brand new patient" row in
        // the mapping import to fail. financialState must be supplied by
        // the caller (see DEFAULT_FINANCIAL_STATE / the upload-preview
        // field / the manual-resolve prompt below) rather than guessed here.
        const inserted = await axios.post(
            `${SUPABASE_URL}/rest/v1/patients`,
            [{ national_id: idClean, name: name || null, financial_state: financialState || DEFAULT_FINANCIAL_STATE }],
            { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=representation' }) }
        );
        if (inserted.data && inserted.data.length) return inserted.data[0].id;
        throw new Error(`Failed to create patient for national_id ${idClean}`);
    }

    // patientCode MUST stay a string — patient_code is text in the DB now.
    async function upsertMappingRow(patientCode, patientId, nationalIdRaw, name, matchMethod) {
        await axios.post(
            `${SUPABASE_URL}/rest/v1/pharmacy_patient_code_mapping`,
            [{
                patient_code: String(patientCode).trim(),
                patient_id: patientId,
                national_id_raw: nationalIdRaw,
                name_snapshot: name || null,
                match_method: matchMethod || 'manual',
            }],
            { headers: headers({ 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation' }) }
        );
    }

    // -----------------------------------------------------------------
    // Bulk import from the uploaded sheet
    // -----------------------------------------------------------------
    function parseWorkbook(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
                    const sheet = wb.Sheets[wb.SheetNames[0]];
                    const json = XLSX.utils.sheet_to_json(sheet, { defval: '' });
                    resolve(json);
                } catch (err) { reject(err); }
            };
            reader.onerror = reject;
            reader.readAsArrayBuffer(file);
        });
    }

    // Column names are matched loosely (case/space-insensitive) so small
    // header variations across export batches don't break the import.
    function normalizeHeader(h) {
        return String(h || '').trim().toLowerCase().replace(/[\s_]+/g, '');
    }
    function pickCol(row, candidates) {
        const map = {};
        Object.keys(row).forEach(k => { map[normalizeHeader(k)] = k; });
        for (const c of candidates) {
            const key = map[normalizeHeader(c)];
            if (key !== undefined) return row[key];
        }
        return undefined;
    }

    async function handleFileSelected(file) {
        if (!file) return;
        try {
            const rawRows = await parseWorkbook(file);
            const parsed = rawRows.map(row => ({
                patient_code: pickCol(row, ['Patient_Code', 'PatientCode', 'Code']),
                national_id: pickCol(row, ['National_ID', 'NationalId', 'ID_Number', 'ID', 'National_ID_Raw', 'NationalIdRaw']),
                name: pickCol(row, ['Patient_Name', 'Name', 'Name_Snapshot', 'NameSnapshot']),
            })).filter(r => r.patient_code !== undefined && String(r.patient_code).trim() !== '');

            const withFlags = parsed.map(r => ({
                ...r,
                patient_code: String(r.patient_code).trim(),
                _valid_code: looksLikeValidCode(r.patient_code),
                _valid_id: looksLikeValidId(r.national_id),
            }));

            _uploadPreview = { rows: withFlags, fileName: file.name };
            _uploadResult = null;
        } catch (e) {
            alert('تعذّرت قراءة الملف: ' + (e.message || e));
        }
        render();
    }

    async function commitUpload() {
        if (!_uploadPreview) return;
        const validRows = _uploadPreview.rows.filter(r => r._valid_code && r._valid_id);
        if (!validRows.length) { alert('لا توجد صفوف صالحة للاستيراد.'); return; }

        const financialStateInput = document.getElementById('mapNewPatientFinancialState');
        const financialState = (financialStateInput && financialStateInput.value.trim()) || DEFAULT_FINANCIAL_STATE;

        _uploading = true;
        render();

        let ok = 0, failed = 0;
        const errors = [];
        // Sequential on purpose: find-or-create-patient then upsert-mapping
        // is two dependent writes per row, and this only runs occasionally
        // (bulk sheet import), so throughput isn't the priority — not
        // silently racing duplicate patient creation is.
        for (const row of validRows) {
            try {
                const patientId = await findOrCreatePatientId(row.national_id, row.name, financialState);
                await upsertMappingRow(row.patient_code, patientId, String(row.national_id).trim(), row.name, 'direct_id');
                ok++;
            } catch (e) {
                failed++;
                errors.push(`${row.patient_code}: ${e.response?.data?.message || e.message || e}`);
            }
        }

        _uploading = false;
        _uploadResult = { ok, failed, errors: errors.slice(0, 20), skipped: _uploadPreview.rows.length - validRows.length };
        _uploadPreview = null;
        await refreshAll();
    }

    // -----------------------------------------------------------------
    // Manual resolve (single unresolved code)
    // -----------------------------------------------------------------
    window._pharmMappingResolve = async function (patientCode) {
        const nationalId = prompt(`أدخل الرقم القومي/الهوية للكود ${patientCode}:`);
        if (!nationalId || !looksLikeValidId(nationalId)) return;
        // Only asked when the national_id doesn't already exist as a
        // patient — findOrCreatePatientId short-circuits to the existing
        // row otherwise, so this never overwrites an existing patient's
        // financial_state.
        const financialState = prompt(
            'الحالة المالية لهذا المريض (سيُستخدم فقط إذا كان مريضًا جديدًا):',
            DEFAULT_FINANCIAL_STATE
        ) || DEFAULT_FINANCIAL_STATE;
        try {
            const patientId = await findOrCreatePatientId(nationalId, null, financialState);
            await upsertMappingRow(patientCode, patientId, String(nationalId).trim(), null, 'manual');
            await refreshAll();
        } catch (e) {
            alert('فشل الربط: ' + (e.response?.data?.message || e.message || e));
        }
    };

    window._pharmMappingSwitchView = function (v) { _view = v; render(); };

    // Filters are read straight off the DOM inputs and only applied here
    // — on button click or Enter — never on every keystroke.
    window._pharmMappingApplyFilters = function () {
        const code = document.getElementById('mapCodeSearch');
        const nid = document.getElementById('mapNationalIdSearch');
        const name = document.getElementById('mapNameSearch');
        _filters = {
            code: code ? code.value.trim() : '',
            nationalId: nid ? nid.value.trim() : '',
            name: name ? name.value.trim() : '',
        };
        _page = 1;
        render();
    };
    window._pharmMappingSearchKeydown = function (ev) {
        if (ev.key === 'Enter') window._pharmMappingApplyFilters();
    };
    window._pharmMappingClearFilters = function () {
        _filters = { code: '', nationalId: '', name: '' };
        _page = 1;
        render();
    };

    window._pharmMappingSetPageSize = function (v) {
        _pageSize = Number(v) || 50;
        _page = 1;
        render();
    };
    window._pharmMappingGoToPage = function (p) {
        _page = p;
        render();
    };
    window._pharmMappingUnresolvedPage = function (p) {
        _uPage = p;
        render();
    };

    window._pharmMappingClearPreview = function () { _uploadPreview = null; _uploadResult = null; render(); };
    window._pharmMappingCommitUpload = commitUpload;

    function getFilteredMapping() {
        const { code, nationalId, name } = _filters;
        if (!code && !nationalId && !name) return _mappingRows;
        return _mappingRows.filter(r => {
            if (code && !String(r.patient_code || '').toLowerCase().includes(code.toLowerCase())) return false;
            if (nationalId && !String(r.national_id_raw || '').toLowerCase().includes(nationalId.toLowerCase())) return false;
            if (name && !String(r.name_snapshot || '').toLowerCase().includes(name.toLowerCase())) return false;
            return true;
        });
    }

    function paginate(rows, page, pageSize) {
        const total = rows.length;
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const safePage = Math.min(Math.max(1, page), totalPages);
        const start = (safePage - 1) * pageSize;
        return { pageRows: rows.slice(start, start + pageSize), total, totalPages, safePage, start };
    }

    // Compact page-number strip: first, last, current +/-1, with ellipses.
    function renderPager(idPrefix, safePage, totalPages, gotoFnName) {
        if (totalPages <= 1) return '';
        const pages = new Set([1, totalPages, safePage, safePage - 1, safePage + 1]);
        const nums = Array.from(pages).filter(p => p >= 1 && p <= totalPages).sort((a, b) => a - b);
        let html = '';
        let prev = 0;
        nums.forEach(p => {
            if (prev && p - prev > 1) html += `<span class="px-1.5 text-gray-300">…</span>`;
            html += `<button onclick="window.${gotoFnName}(${p})"
                        class="min-w-[28px] h-7 px-1.5 rounded-md text-xs transition-colors ${p === safePage ? 'bg-indigo-600 text-white font-semibold' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}">${p}</button>`;
            prev = p;
        });
        return `
            <div class="flex items-center gap-1">
                <button onclick="window.${gotoFnName}(${Math.max(1, safePage - 1)})" ${safePage === 1 ? 'disabled' : ''}
                        class="h-7 w-7 rounded-md border border-gray-200 text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center">
                    <i class="ri-arrow-right-s-line"></i>
                </button>
                ${html}
                <button onclick="window.${gotoFnName}(${Math.min(totalPages, safePage + 1)})" ${safePage === totalPages ? 'disabled' : ''}
                        class="h-7 w-7 rounded-md border border-gray-200 text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center">
                    <i class="ri-arrow-left-s-line"></i>
                </button>
            </div>`;
    }

    function pageSizeSelect(idPrefix, current, onChangeFn) {
        return `
            <select id="${idPrefix}PageSizeSelect" onchange="window.${onChangeFn}(this.value)"
                    class="border border-gray-200 rounded-lg px-2 py-1.5 text-xs bg-white">
                ${PAGE_SIZE_OPTIONS.map(n => `<option value="${n}" ${n === current ? 'selected' : ''}>${n} صف</option>`).join('')}
            </select>`;
    }

    // -----------------------------------------------------------------
    // Render
    // -----------------------------------------------------------------
    function render() {
        const el = document.getElementById('pharmacyMappingSection');
        if (!el) return;

        const filteredMapping = getFilteredMapping();
        const { pageRows, total, totalPages, safePage, start } = paginate(filteredMapping, _page, _pageSize);
        const activeFilterCount = ['code', 'nationalId', 'name'].filter(k => _filters[k]).length;

        el.innerHTML = `
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
                <div class="flex items-center justify-between flex-wrap gap-3 mb-4">
                    <h2 class="text-xl font-bold flex items-center gap-2 text-gray-800">
                        <i class="ri-link text-indigo-500"></i>
                        ربط أكواد الصيدلية بالأرقام القومية
                    </h2>
                    <div class="flex items-center gap-2">
                        <label class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer inline-flex items-center gap-1.5 text-sm transition-colors">
                            <i class="ri-upload-2-line"></i> رفع ملف الربط
                            <input type="file" id="pharmMappingFileInput" accept=".xlsx,.xls" class="hidden">
                        </label>
                        <button onclick="window._pharmMappingSwitchView('${_view === 'mapping' ? 'unresolved' : 'mapping'}')"
                                class="px-3 py-1.5 rounded-lg border border-amber-300 text-amber-700 hover:bg-amber-50 text-sm inline-flex items-center gap-1.5 transition-colors">
                            <i class="ri-question-line"></i> ${_view === 'mapping' ? `عرض غير المحلول (${_stats.unresolved})` : 'عرض جدول الربط'}
                        </button>
                    </div>
                </div>

                <div class="grid grid-cols-2 gap-4 mb-5">
                    ${statCard('ri-checkbox-circle-line', 'bg-emerald-50', _stats.mapped, 'مرضى مرتبطون')}
                    ${statCard('ri-error-warning-line', 'bg-amber-50', _stats.unresolved, 'أكواد غير محلولة')}
                </div>

                ${renderUploadPreview()}
                ${renderUploadResult()}

                ${_loading ? `<div class="py-10 text-center text-gray-400"><i class="ri-loader-4-line animate-spin text-2xl"></i></div>` :
                  _view === 'mapping' ? renderMappingView(pageRows, total, totalPages, safePage, start, activeFilterCount)
                                       : renderUnresolvedView()}
            </div>`;

        const fileInput = document.getElementById('pharmMappingFileInput');
        if (fileInput) fileInput.addEventListener('change', (e) => handleFileSelected(e.target.files[0]));
    }

    function renderMappingView(pageRows, total, totalPages, safePage, start, activeFilterCount) {
        return `
            <div class="bg-gray-50 border border-gray-100 rounded-xl p-3 mb-4">
                <div class="grid grid-cols-1 md:grid-cols-3 gap-2 mb-2">
                    <div class="relative">
                        <i class="ri-barcode-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="mapCodeSearch" value="${esc(_filters.code)}"
                               onkeydown="window._pharmMappingSearchKeydown(event)"
                               placeholder="بحث بكود الصيدلية..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400 outline-none">
                    </div>
                    <div class="relative">
                        <i class="ri-id-card-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="mapNationalIdSearch" value="${esc(_filters.nationalId)}"
                               onkeydown="window._pharmMappingSearchKeydown(event)"
                               placeholder="بحث بالرقم القومي..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400 outline-none">
                    </div>
                    <div class="relative">
                        <i class="ri-user-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
                        <input type="text" id="mapNameSearch" value="${esc(_filters.name)}"
                               onkeydown="window._pharmMappingSearchKeydown(event)"
                               placeholder="بحث بالاسم..."
                               class="w-full border border-gray-200 rounded-lg pr-9 pl-3 py-2 text-sm bg-white focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400 outline-none">
                    </div>
                </div>
                <div class="flex items-center justify-between flex-wrap gap-2">
                    <div class="text-xs text-gray-400">اكتب في أي حقل (أو أكثر من واحد) ثم اضغط بحث أو Enter</div>
                    <div class="flex items-center gap-2">
                        ${activeFilterCount ? `<button onclick="window._pharmMappingClearFilters()" class="text-xs text-gray-500 hover:text-gray-700 inline-flex items-center gap-1"><i class="ri-close-circle-line"></i> مسح الفلاتر (${activeFilterCount})</button>` : ''}
                        <button onclick="window._pharmMappingApplyFilters()"
                                class="px-4 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 text-sm inline-flex items-center gap-1.5 transition-colors">
                            <i class="ri-search-line"></i> بحث
                        </button>
                    </div>
                </div>
            </div>

            <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
                <div class="text-xs text-gray-500">
                    ${total ? `عرض ${(start + 1).toLocaleString('en-US')}–${Math.min(start + pageRows.length, total).toLocaleString('en-US')} من ${total.toLocaleString('en-US')}` : 'لا توجد نتائج'}
                </div>
                ${pageSizeSelect('map', _pageSize, '_pharmMappingSetPageSize')}
            </div>

            <div class="overflow-x-auto rounded-xl border border-gray-100">
                <table class="w-full text-sm border-collapse">
                    <thead class="sticky top-0">
                        <tr class="bg-gray-50 text-gray-600 text-xs">
                            <th class="p-2.5 border-b text-right font-semibold">كود الصيدلية</th>
                            <th class="p-2.5 border-b text-right font-semibold">الرقم القومي</th>
                            <th class="p-2.5 border-b text-right font-semibold">الاسم</th>
                            <th class="p-2.5 border-b text-right font-semibold">طريقة الربط</th>
                            <th class="p-2.5 border-b text-right font-semibold">آخر تحديث</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${pageRows.map((r, i) => `
                            <tr class="hover:bg-indigo-50/40 transition-colors ${i % 2 ? 'bg-gray-50/40' : ''}">
                                <td class="p-2.5 border-b font-mono text-xs">${esc(r.patient_code)}</td>
                                <td class="p-2.5 border-b font-mono text-xs">${esc(r.national_id_raw)}</td>
                                <td class="p-2.5 border-b">${esc(r.name_snapshot || '-')}</td>
                                <td class="p-2.5 border-b text-xs">
                                    <span class="px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">${esc(r.match_method || '-')}</span>
                                </td>
                                <td class="p-2.5 border-b text-xs text-gray-500">${r.updated_at ? new Date(r.updated_at).toLocaleDateString('ar-EG') : '-'}</td>
                            </tr>
                        `).join('') || `<tr><td colspan="5" class="p-8 text-center text-gray-400"><i class="ri-search-line text-2xl block mb-1"></i>لا توجد نتائج مطابقة</td></tr>`}
                    </tbody>
                </table>
            </div>

            ${totalPages > 1 ? `
                <div class="flex items-center justify-between flex-wrap gap-2 mt-3">
                    <div class="text-xs text-gray-400">صفحة ${safePage} من ${totalPages}</div>
                    ${renderPager('map', safePage, totalPages, '_pharmMappingGoToPage')}
                </div>` : ''}
        `;
    }

    function renderUnresolvedView() {
        const pageSize = _pageSize;
        const { pageRows, total, totalPages, safePage, start } = paginate(_unresolvedCodes, _uPage, pageSize);
        return `
            <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
                <div class="text-xs text-gray-500">
                    ${total ? `عرض ${(start + 1).toLocaleString('en-US')}–${Math.min(start + pageRows.length, total).toLocaleString('en-US')} من ${total.toLocaleString('en-US')}` : ''}
                </div>
                ${pageSizeSelect('unresolved', _pageSize, '_pharmMappingSetPageSize')}
            </div>
            <div class="overflow-x-auto rounded-xl border border-amber-100">
                <table class="w-full text-sm border-collapse">
                    <thead>
                        <tr class="bg-amber-50 text-amber-800 text-xs">
                            <th class="p-2.5 border-b text-right font-semibold">كود الصيدلية</th>
                            <th class="p-2.5 border-b text-right font-semibold">الاسم كما ظهر بالنظام (غير موثوق)</th>
                            <th class="p-2.5 border-b text-right font-semibold"></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${pageRows.map(r => `
                            <tr class="hover:bg-amber-50/50 transition-colors">
                                <td class="p-2.5 border-b font-mono text-xs">${esc(r.patient_code)}</td>
                                <td class="p-2.5 border-b">${esc(r.patient_name_raw || '-')}</td>
                                <td class="p-2.5 border-b">
                                    <button onclick="window._pharmMappingResolve('${esc(r.patient_code)}')"
                                            class="text-indigo-600 hover:underline text-xs inline-flex items-center gap-1">
                                        <i class="ri-link"></i> ربط يدوي
                                    </button>
                                </td>
                            </tr>
                        `).join('') || `<tr><td colspan="3" class="p-8 text-center text-gray-400">لا توجد أكواد غير محلولة 🎉</td></tr>`}
                    </tbody>
                </table>
            </div>
            ${totalPages > 1 ? `
                <div class="flex items-center justify-between flex-wrap gap-2 mt-3">
                    <div class="text-xs text-gray-400">صفحة ${safePage} من ${totalPages}</div>
                    ${renderPager('unresolved', safePage, totalPages, '_pharmMappingUnresolvedPage')}
                </div>` : ''}
        `;
    }

    function renderUploadPreview() {
        if (!_uploadPreview) return '';
        const valid = _uploadPreview.rows.filter(r => r._valid_code && r._valid_id).length;
        const invalid = _uploadPreview.rows.length - valid;
        return `
            <div class="border border-indigo-200 bg-indigo-50 rounded-xl p-4 mb-5">
                <div class="flex items-center justify-between mb-2 flex-wrap gap-2">
                    <div class="font-semibold text-indigo-800">معاينة الملف: ${esc(_uploadPreview.fileName)}</div>
                    <div class="flex gap-2">
                        <button onclick="window._pharmMappingClearPreview()" class="text-xs text-gray-500 hover:underline">إلغاء</button>
                        <button onclick="window._pharmMappingCommitUpload()" ${_uploading ? 'disabled' : ''}
                                class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 text-xs disabled:opacity-50 transition-colors">
                            ${_uploading ? 'جاري الاستيراد...' : `استيراد ${valid} صف صالح`}
                        </button>
                    </div>
                </div>
                <div class="text-sm text-gray-600 mb-3">إجمالي الصفوف: ${_uploadPreview.rows.length} — صالحة: ${valid} — ستُتجاهل: ${invalid}</div>
                ${invalid > 0 ? `<div class="text-xs text-amber-700 mb-3">الصفوف المتجاهلة هي فقط التي بلا كود صيدلية أو بلا رقم هوية بالمرة (خانة فارغة).</div>` : ''}
                <div class="flex items-center gap-2 bg-white border border-indigo-100 rounded-lg p-2.5">
                    <i class="ri-wallet-3-line text-indigo-500"></i>
                    <label class="text-xs text-gray-600 whitespace-nowrap">الحالة المالية للمرضى الجدد الذين سيُنشؤون:</label>
                    <input type="text" id="mapNewPatientFinancialState" value="${esc(DEFAULT_FINANCIAL_STATE)}"
                           class="flex-1 border border-gray-200 rounded-md px-2 py-1 text-xs">
                </div>
                <div class="text-[11px] text-gray-400 mt-1">تُستخدم فقط عند إنشاء مريض جديد غير موجود بالفعل (بحث بالرقم القومي) — المرضى الموجودون لا يتأثرون بهذه القيمة.</div>
            </div>`;
    }

    function renderUploadResult() {
        if (!_uploadResult) return '';
        const { ok, failed, skipped, errors } = _uploadResult;
        return `
            <div class="border border-emerald-200 bg-emerald-50 rounded-xl p-4 mb-5 text-sm">
                <div class="font-semibold text-emerald-800 mb-1">نتيجة الاستيراد</div>
                <div>تم بنجاح: ${ok} — فشل: ${failed} — تم تجاهله: ${skipped}</div>
                ${errors.length ? `<div class="mt-2 text-xs text-red-600 max-h-32 overflow-y-auto">${errors.map(e => esc(e)).join('<br>')}</div>` : ''}
            </div>`;
    }

    async function refreshAll() {
        _loading = true;
        render();
        await fetchMappingRows();
        await fetchUnresolvedCodes();
        _lastFullLoad = Date.now();
        _loading = false;
        render();
    }

    // Opening the screen again within 5 minutes reuses what is already in
    // memory. Anything that changes data calls refreshAll() directly, which
    // always reloads, so edits are never hidden by the cache.
    let _lastFullLoad = 0;
    const OPEN_CACHE_MS = 5 * 60 * 1000;

    window.loadPharmacyMapping = async function () {
        try {
            if (_lastFullLoad && (Date.now() - _lastFullLoad) < OPEN_CACHE_MS) {
                render();
                return;
            }
            await refreshAll();
            _lastFullLoad = Date.now();
        } catch (e) {
            const el = document.getElementById('pharmacyMappingSection');
            if (el) el.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-red-500">تعذّر تحميل بيانات الربط: ${esc(e.message || e)}</div>`;
        }
    };

    window.pharmacyMappingReady = true;
    console.log('✅ pharmacy-mapping.js loaded');
})();
