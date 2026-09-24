/**
 * MR-Code ↔ National-ID Mapping Importer — v1
 *
 * One-time (or occasionally re-run) admin tool. Reads the Excel file where
 * column A = mr_code and column B = national_id, matches each row's
 * national_id against `patients.national_id`, and PATCHes the matching
 * patient row's `mr_code` column.
 *
 * Run /home/claude/work/01_add_mr_code_columns.sql in Supabase FIRST — this
 * tool assumes patients.mr_code (and, optionally, investigations.patient_id)
 * already exist.
 *
 * Why this matters: `investigations` (prescribing dashboard) only knows
 * mr_code. `revenue_entries` only knows patient_id (via patients.national_id).
 * Today there is no bridge between the two, so a prescribed test can't be
 * traced to the revenue it eventually generated. Populating
 * patients.mr_code closes that gap:
 *     investigations.mr_code → patients.mr_code → patients.id → revenue_entries.patient_id
 *
 * Usage: wire a button/section to window.loadMrCodeImporter(), same pattern
 * as the other modules. Needs SheetJS (loaded lazily below, same approach
 * as prescribing-dashboard.js's ensureExcelJS for the export library).
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
    const CONCURRENCY = 8;

    let parsedRows = [];   // [{ mrCode, nationalId }]
    let report = null;     // last run's result summary

    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
    function norm(v) { return String(v == null ? '' : v).trim(); }

    /* ── Lazy-load SheetJS for client-side .xlsx parsing ── */
    let sheetJsPromise = null;
    function ensureSheetJS() {
        if (window.XLSX) return Promise.resolve(window.XLSX);
        if (sheetJsPromise) return sheetJsPromise;
        sheetJsPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
            s.onload = () => resolve(window.XLSX);
            s.onerror = () => reject(new Error('Failed to load SheetJS'));
            document.head.appendChild(s);
        });
        return sheetJsPromise;
    }

    /* ── Parse the uploaded workbook: col A = mr_code, col B = national_id ──
     * Works whether or not row 1 is a header row: any row whose column A
     * doesn't look like an mr_code-ish value (or whose column B doesn't look
     * like a national-id-ish value) is skipped rather than guessed at. */
    function parseWorkbook(XLSX, arrayBuffer) {
        const wb = XLSX.read(arrayBuffer, { type: 'array' });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
        const out = [];
        for (const row of rows) {
            const mrCode = norm(row[0]);
            const nationalId = norm(row[1]);
            if (!mrCode || !nationalId) continue;
            if (!/^\d+$/.test(mrCode) || !/^\d+$/.test(nationalId)) continue; // skip header/label rows
            out.push({ mrCode, nationalId });
        }
        return out;
    }

    async function fetchAllPatients(headers) {
        const fetcher = typeof window.fetchAllPages === 'function' ? window.fetchAllPages : null;
        const query = `${SUPABASE_URL}/rest/v1/patients?select=id,national_id,mr_code`;
        if (fetcher) return fetcher(query, headers, 1000);
        // minimal local fallback
        let all = [], offset = 0;
        while (true) {
            const r = await axios.get(`${query}&limit=1000&offset=${offset}`, { headers });
            const rows = r.data || [];
            all = all.concat(rows);
            if (rows.length < 1000) break;
            offset += 1000;
        }
        return all;
    }

    async function runImport(dryRun) {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const patients = await fetchAllPatients(headers);

        const byNationalId = new Map(); // national_id -> [patient rows] (array to catch dup national_ids)
        for (const p of patients) {
            const nid = norm(p.national_id);
            if (!nid) continue;
            if (!byNationalId.has(nid)) byNationalId.set(nid, []);
            byNationalId.get(nid).push(p);
        }

        const matched = [], unmatchedNationalId = [], ambiguous = [], alreadySet = [], conflicting = [];
        for (const row of parsedRows) {
            const candidates = byNationalId.get(row.nationalId) || [];
            if (candidates.length === 0) { unmatchedNationalId.push(row); continue; }
            if (candidates.length > 1) { ambiguous.push({ ...row, count: candidates.length }); continue; }
            const patient = candidates[0];
            const existing = norm(patient.mr_code);
            if (existing && existing === row.mrCode) { alreadySet.push(row); continue; }
            if (existing && existing !== row.mrCode) { conflicting.push({ ...row, existingMrCode: existing, patientId: patient.id }); continue; }
            matched.push({ ...row, patientId: patient.id });
        }

        let updatedCount = 0, failedCount = 0;
        if (!dryRun && matched.length) {
            let cursor = 0;
            async function worker() {
                while (cursor < matched.length) {
                    const item = matched[cursor++];
                    try {
                        await axios.patch(
                            `${SUPABASE_URL}/rest/v1/patients?id=eq.${item.patientId}`,
                            { mr_code: item.mrCode },
                            { headers: { ...headers, Prefer: 'return=minimal' } }
                        );
                        updatedCount++;
                    } catch (e) { failedCount++; console.warn('mr_code patch failed', item, e); }
                }
            }
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, matched.length) }, worker));
        }

        report = {
            dryRun, totalRows: parsedRows.length,
            matched: matched.length, updatedCount, failedCount,
            alreadySet: alreadySet.length,
            unmatchedNationalId, ambiguous, conflicting,
        };
        return report;
    }

    function downloadCSV(rows, filename, columns) {
        const header = columns.map(c => c.label).join(',');
        const body = rows.map(r => columns.map(c => `"${String(r[c.key] ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob([header + '\n' + body], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename; a.click();
        URL.revokeObjectURL(url);
    }

    function renderReport() {
        const el = document.getElementById('mrciResult');
        if (!el || !report) return;
        el.innerHTML = `
<div class="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
    <div class="bg-white rounded-lg shadow-sm p-3 text-center"><div class="text-2xl font-bold text-gray-800">${report.totalRows}</div><div class="text-xs text-gray-500">Rows in file</div></div>
    <div class="bg-white rounded-lg shadow-sm p-3 text-center"><div class="text-2xl font-bold text-emerald-600">${report.dryRun ? report.matched : report.updatedCount}</div><div class="text-xs text-gray-500">${report.dryRun ? 'Would update' : 'Updated'}</div></div>
    <div class="bg-white rounded-lg shadow-sm p-3 text-center"><div class="text-2xl font-bold text-gray-500">${report.alreadySet}</div><div class="text-xs text-gray-500">Already correct</div></div>
    <div class="bg-white rounded-lg shadow-sm p-3 text-center"><div class="text-2xl font-bold text-amber-600">${report.unmatchedNationalId.length}</div><div class="text-xs text-gray-500">No patient found</div></div>
    <div class="bg-white rounded-lg shadow-sm p-3 text-center"><div class="text-2xl font-bold text-amber-600">${report.ambiguous.length}</div><div class="text-xs text-gray-500">Ambiguous (dup national_id)</div></div>
    <div class="bg-white rounded-lg shadow-sm p-3 text-center"><div class="text-2xl font-bold text-red-600">${report.conflicting.length}</div><div class="text-xs text-gray-500">Conflicts (different mr_code already set)</div></div>
</div>
${report.dryRun ? `<button onclick="window._mrci.confirm()" class="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 mb-4"><i class="ri-check-line"></i> Looks good — apply ${report.matched} updates</button>` : ''}
${report.unmatchedNationalId.length ? `<button onclick="window._mrci.download('unmatched')" class="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-700 text-xs mr-2"><i class="ri-download-line"></i> Download unmatched (${report.unmatchedNationalId.length})</button>` : ''}
${report.ambiguous.length ? `<button onclick="window._mrci.download('ambiguous')" class="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-700 text-xs mr-2"><i class="ri-download-line"></i> Download ambiguous (${report.ambiguous.length})</button>` : ''}
${report.conflicting.length ? `<button onclick="window._mrci.download('conflicting')" class="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-700 text-xs"><i class="ri-download-line"></i> Download conflicts (${report.conflicting.length})</button>` : ''}
${!report.dryRun ? `<p class="text-sm text-emerald-700 mt-3"><i class="ri-checkbox-circle-line"></i> Done. ${report.failedCount ? report.failedCount + ' rows failed — check console.' : ''}</p>` : ''}
`;
    }

    window._mrci = {
        async onFile(inputEl) {
            const file = inputEl.files && inputEl.files[0];
            if (!file) return;
            const statusEl = document.getElementById('mrciStatus');
            if (statusEl) statusEl.textContent = 'Reading file…';
            const XLSX = await ensureSheetJS();
            const buf = await file.arrayBuffer();
            parsedRows = parseWorkbook(XLSX, buf);
            if (statusEl) statusEl.textContent = `Parsed ${parsedRows.length} mr_code/national_id pairs from "${file.name}".`;
            const btn = document.getElementById('mrciPreviewBtn');
            if (btn) btn.disabled = parsedRows.length === 0;
        },
        async preview() {
            const statusEl = document.getElementById('mrciStatus');
            if (statusEl) statusEl.textContent = 'Checking against patients table…';
            await runImport(true);
            renderReport();
            if (statusEl) statusEl.textContent = `Preview complete for ${parsedRows.length} rows.`;
        },
        async confirm() {
            const statusEl = document.getElementById('mrciStatus');
            if (statusEl) statusEl.textContent = 'Applying updates…';
            await runImport(false);
            renderReport();
            if (statusEl) statusEl.textContent = 'Import finished.';
        },
        download(which) {
            if (!report) return;
            if (which === 'unmatched') downloadCSV(report.unmatchedNationalId, 'mr_code_unmatched.csv', [{ key: 'mrCode', label: 'mr_code' }, { key: 'nationalId', label: 'national_id' }]);
            if (which === 'ambiguous') downloadCSV(report.ambiguous, 'mr_code_ambiguous.csv', [{ key: 'mrCode', label: 'mr_code' }, { key: 'nationalId', label: 'national_id' }, { key: 'count', label: 'matching_patients' }]);
            if (which === 'conflicting') downloadCSV(report.conflicting, 'mr_code_conflicts.csv', [{ key: 'mrCode', label: 'new_mr_code' }, { key: 'nationalId', label: 'national_id' }, { key: 'existingMrCode', label: 'existing_mr_code' }, { key: 'patientId', label: 'patient_id' }]);
        },
    };

    window.loadMrCodeImporter = function () {
        const section = document.getElementById('mrCodeImporterSection');
        if (!section) return;

        if (!(window.isAppOwner && window.isAppOwner())) {
            if (window.renderOwnerLockedNotice) {
                window.renderOwnerLockedNotice('mrCodeImporterSection', 'ربط الأكواد الطبية بالأرقام القومية');
            } else {
                section.innerHTML = `<div class="bg-white rounded-xl shadow p-10 text-center text-gray-500">This module is a system asset currently under modification.</div>`;
            }
            return;
        }

        section.innerHTML = `
<div class="bg-white rounded-xl shadow-sm p-5 max-w-2xl">
    <h2 class="text-xl font-bold text-gray-800 mb-1">MR-Code ↔ National-ID Import</h2>
    <p class="text-sm text-gray-500 mb-4">Upload the Excel file (column A = mr_code, column B = national_id). This fills <code>patients.mr_code</code> by matching <code>national_id</code>, so investigations (mr_code) and revenue (patient_id) can finally be joined. Requires the SQL in <code>01_add_mr_code_columns.sql</code> to have been run first.</p>
    <input type="file" accept=".xlsx,.xls" onchange="window._mrci.onFile(this)" class="text-sm mb-3"/>
    <div id="mrciStatus" class="text-xs text-gray-500 mb-3">Waiting for a file…</div>
    <button id="mrciPreviewBtn" disabled onclick="window._mrci.preview()" class="px-4 py-2 rounded-lg bg-gray-800 text-white text-sm font-medium disabled:opacity-40 mb-4">
        <i class="ri-search-eye-line"></i> Preview (no changes yet)
    </button>
    <div id="mrciResult"></div>
</div>`;
    };

    window.mrCodeImporterReady = true;
    console.log('🔗 MR-Code Importer module loaded');
})();
