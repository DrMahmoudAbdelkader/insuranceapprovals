/**
 * Patients Data Cleanup — v1 (owner-only)
 *
 * Two upload-driven correction flows against `patients`:
 *
 *   FLOW A — fix a wrong national_id, matched by name
 *     Excel: col A = patient name (as currently in the table),
 *            col B = corrected national_id
 *     - No name match in `patients`         -> ignored
 *     - Name matches >1 patient row         -> ambiguous, you pick which one
 *     - Name matches exactly 1 row:
 *         - already has that national_id    -> already correct, skip
 *         - corrected id not used elsewhere -> SAFE update
 *         - corrected id already used by another row:
 *             - that other row's name matches this Excel row's name
 *                 -> MERGE candidate: this row is a duplicate of that row.
 *                    Requires its own separate confirmation (destructive).
 *             - names don't match                -> flagged for manual review
 *
 *   FLOW B — fix a wrong name, matched by national_id
 *     Excel: col A = national_id (as it exists today, unique),
 *            col B = corrected name
 *     - No national_id match in `patients`  -> ignored
 *     - Match found                          -> SAFE update (no merge risk,
 *                                                since national_id is untouched)
 *
 * All writes go through three owner-gated Postgres RPC functions
 * (see owner-only-rls.sql, SECTION 3):
 *   owner_correct_patient_id(p_patient_id, p_new_national_id)
 *     - also clears mr_code server-side, since the old mr_code was matched
 *       against the (wrong) old national_id and is no longer trustworthy.
 *       Re-run the MR-Code Importer afterward to refill it.
 *   owner_correct_patient_name(p_patient_id, p_new_name)
 *   owner_merge_patient_duplicate(p_old_id, p_new_id)
 *     - repoints every FK across the whole schema from p_old_id to p_new_id,
 *       then deletes p_old_id. One atomic transaction.
 *
 * The RPCs re-check ownership server-side, but this module also gates
 * itself client-side the same way as the other owner-only modules
 * (prescribing dashboard, decree renewal, needs-review, mr-code importer).
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const CONCURRENCY = 6;

    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
    function norm(v) { return String(v == null ? '' : v).trim(); }
    function normName(v) { return norm(v).replace(/\s+/g, ' ').toLowerCase(); }
    function getHeaders() { return window.getHeaders ? window.getHeaders() : {}; }

    /* ── Lazy-load SheetJS (shared pattern with mr-code importer) ── */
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

    function downloadCSV(rows, filename, columns) {
        const header = columns.map(c => c.label).join(',');
        const body = rows.map(r => columns.map(c => `"${String(r[c.key] ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob([header + '\n' + body], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename; a.click();
        URL.revokeObjectURL(url);
    }

    /* ── Shared patient index, rebuilt fresh each time a flow is previewed ── */
    const state = {
        patients: [],
        byNormName: new Map(),   // normalized name -> [patient, ...]
        byNationalId: new Map(), // national_id -> patient (unique in the table)
        flowA: { rows: [], plan: null },
        flowB: { rows: [], plan: null },
    };

    async function fetchAllPatients() {
        const headers = getHeaders();
        const query = `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,mr_code`;
        if (typeof window.fetchAllPages === 'function') return window.fetchAllPages(query, headers, 1000);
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

    async function refreshPatientIndex() {
        const patients = await fetchAllPatients();
        state.patients = patients;
        state.byNormName = new Map();
        state.byNationalId = new Map();
        for (const p of patients) {
            const nn = normName(p.name);
            if (nn) {
                if (!state.byNormName.has(nn)) state.byNormName.set(nn, []);
                state.byNormName.get(nn).push(p);
            }
            const nid = norm(p.national_id);
            if (nid) state.byNationalId.set(nid, p);
        }
    }

    /* ── Excel parsing ──────────────────────────────────────────────────── */
    // Flow A: col A = name (text), col B = corrected national_id (digits)
    function parseFlowAWorkbook(XLSX, arrayBuffer) {
        const wb = XLSX.read(arrayBuffer, { type: 'array' });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
        const out = [];
        for (const row of rows) {
            const name = norm(row[0]);
            const correctedId = norm(row[1]);
            if (!name || !correctedId) continue;
            if (!/^\d+$/.test(correctedId)) continue; // skip header/label rows
            out.push({ name, correctedId });
        }
        return out;
    }

    // Flow B: col A = current national_id (digits), col B = corrected name (text)
    function parseFlowBWorkbook(XLSX, arrayBuffer) {
        const wb = XLSX.read(arrayBuffer, { type: 'array' });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
        const out = [];
        for (const row of rows) {
            const currentId = norm(row[0]);
            const correctedName = norm(row[1]);
            if (!currentId || !correctedName) continue;
            if (!/^\d+$/.test(currentId)) continue; // skip header/label rows
            out.push({ currentId, correctedName });
        }
        return out;
    }

    /* ── Flow A classification ──────────────────────────────────────────── */
    function classifyFlowARow(row, patient) {
        if (norm(patient.national_id) === row.correctedId) {
            return { type: 'alreadyCorrect', row, patient };
        }
        const existing = state.byNationalId.get(row.correctedId);
        if (!existing || existing.id === patient.id) {
            return { type: 'safe', row, patient };
        }
        if (normName(existing.name) === normName(row.name)) {
            return { type: 'merge', row, patient, survivor: existing };
        }
        return { type: 'conflictMismatch', row, patient, existing };
    }

    function previewFlowA() {
        const plan = { safe: [], merge: [], ambiguous: [], alreadyCorrect: [], ignored: [], conflictMismatch: [] };
        state.flowA.rows.forEach((row, idx) => {
            const candidates = state.byNormName.get(normName(row.name)) || [];
            if (candidates.length === 0) { plan.ignored.push({ row, idx }); return; }
            if (candidates.length > 1) { plan.ambiguous.push({ row, idx, candidates }); return; }
            plan[classifyFlowARow(row, candidates[0]).type].push({ ...classifyFlowARow(row, candidates[0]), idx });
        });
        state.flowA.plan = plan;
        renderFlowAReport();
    }

    function resolveAmbiguousFlowA(idx, chosenPatientId) {
        const plan = state.flowA.plan;
        const entryIndex = plan.ambiguous.findIndex(a => a.idx === idx);
        if (entryIndex === -1) return;
        const entry = plan.ambiguous[entryIndex];
        plan.ambiguous.splice(entryIndex, 1);

        if (chosenPatientId === 'skip') {
            plan.ignored.push({ row: entry.row, idx: entry.idx, reason: 'skipped by owner (ambiguous name)' });
        } else {
            const patient = entry.candidates.find(c => String(c.id) === String(chosenPatientId));
            if (patient) {
                const classified = classifyFlowARow(entry.row, patient);
                plan[classified.type].push({ ...classified, idx: entry.idx });
            }
        }
        renderFlowAReport();
    }

    async function applyFlowASafe() {
        const plan = state.flowA.plan;
        if (!plan || !plan.safe.length) return;
        const headers = getHeaders();
        let ok = 0, fail = 0, conflicts = 0;
        let cursor = 0;
        const list = plan.safe;
        async function worker() {
            while (cursor < list.length) {
                const item = list[cursor++];
                try {
                    const res = await axios.post(
                        `${SUPABASE_URL}/rest/v1/rpc/owner_correct_patient_id`,
                        { p_patient_id: item.patient.id, p_new_national_id: item.row.correctedId },
                        { headers }
                    );
                    const status = res.data && res.data.status;
                    if (status === 'updated') ok++;
                    else if (status === 'conflict') { conflicts++; console.warn('Race: id became conflicted mid-run', item, res.data); }
                    else fail++;
                } catch (e) { fail++; console.warn('owner_correct_patient_id failed', item, e); }
            }
        }
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
        return { ok, fail, conflicts, total: list.length };
    }

    async function applyFlowAMerges() {
        const plan = state.flowA.plan;
        if (!plan || !plan.merge.length) return [];
        const headers = getHeaders();
        const results = [];
        // Sequential on purpose — these are destructive (row deletion +
        // FK rewrite across the schema); no reason to race them.
        for (const item of plan.merge) {
            try {
                const res = await axios.post(
                    `${SUPABASE_URL}/rest/v1/rpc/owner_merge_patient_duplicate`,
                    { p_old_id: item.patient.id, p_new_id: item.survivor.id },
                    { headers }
                );
                results.push({ ...item, ok: true, result: res.data });
            } catch (e) {
                results.push({ ...item, ok: false, error: e.response?.data?.message || e.message });
            }
        }
        return results;
    }

    /* ── Flow B ──────────────────────────────────────────────────────────── */
    function previewFlowB() {
        const plan = { safe: [], alreadyCorrect: [], ignored: [] };
        state.flowB.rows.forEach((row, idx) => {
            const patient = state.byNationalId.get(row.currentId);
            if (!patient) { plan.ignored.push({ row, idx }); return; }
            if (normName(patient.name) === normName(row.correctedName)) {
                plan.alreadyCorrect.push({ row, idx, patient });
            } else {
                plan.safe.push({ row, idx, patient });
            }
        });
        state.flowB.plan = plan;
        renderFlowBReport();
    }

    async function applyFlowBSafe() {
        const plan = state.flowB.plan;
        if (!plan || !plan.safe.length) return;
        const headers = getHeaders();
        let ok = 0, fail = 0;
        let cursor = 0;
        const list = plan.safe;
        async function worker() {
            while (cursor < list.length) {
                const item = list[cursor++];
                try {
                    const res = await axios.post(
                        `${SUPABASE_URL}/rest/v1/rpc/owner_correct_patient_name`,
                        { p_patient_id: item.patient.id, p_new_name: item.row.correctedName },
                        { headers }
                    );
                    if (res.data && res.data.status === 'updated') ok++;
                    else fail++;
                } catch (e) { fail++; console.warn('owner_correct_patient_name failed', item, e); }
            }
        }
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
        return { ok, fail, total: list.length };
    }

    /* ── Rendering ───────────────────────────────────────────────────────── */
    function statCard(value, label, color) {
        return `<div class="bg-white rounded-lg shadow-sm p-3 text-center">
            <div class="text-2xl font-bold ${color}">${value}</div>
            <div class="text-xs text-gray-500">${label}</div>
        </div>`;
    }

    function renderFlowAReport() {
        const el = document.getElementById('pdcFlowAResult');
        if (!el) return;
        const plan = state.flowA.plan;
        if (!plan) { el.innerHTML = ''; return; }

        let html = `<div class="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
            ${statCard(plan.safe.length, 'Ready — safe id updates', 'text-emerald-600')}
            ${statCard(plan.merge.length, 'Duplicate rows to merge', 'text-red-600')}
            ${statCard(plan.ambiguous.length, 'Ambiguous — needs your pick', 'text-amber-600')}
            ${statCard(plan.alreadyCorrect.length, 'Already correct', 'text-gray-500')}
            ${statCard(plan.ignored.length, 'No match / ignored', 'text-gray-500')}
            ${statCard(plan.conflictMismatch.length, 'Conflict — name mismatch', 'text-amber-600')}
        </div>`;

        if (plan.ambiguous.length) {
            html += `<div class="mb-5">
                <h4 class="font-semibold text-sm mb-2">⚠️ Ambiguous name matches — pick the right row for each</h4>
                ${plan.ambiguous.map(a => `
                    <div class="border rounded-lg p-3 mb-2 bg-amber-50">
                        <div class="text-sm font-medium mb-2">Excel row: <strong>${esc(a.row.name)}</strong> → new id <strong>${esc(a.row.correctedId)}</strong></div>
                        ${a.candidates.map(c => `
                            <label class="flex items-center gap-2 text-sm mb-1 cursor-pointer">
                                <input type="radio" name="pdc_ambig_${a.idx}" value="${c.id}">
                                <span>id=${esc(c.id)} · national_id=${esc(c.national_id || '—')} · mr_code=${esc(c.mr_code || '—')}</span>
                            </label>`).join('')}
                        <label class="flex items-center gap-2 text-sm mb-1 cursor-pointer">
                            <input type="radio" name="pdc_ambig_${a.idx}" value="skip">
                            <span class="text-gray-500">Skip this row</span>
                        </label>
                        <button onclick="window._pdc.resolveAmbig(${a.idx})" class="mt-2 px-3 py-1 rounded bg-gray-800 text-white text-xs">Apply this pick</button>
                    </div>`).join('')}
            </div>`;
        }

        if (plan.safe.length) {
            html += `<button onclick="window._pdc.applyFlowASafe()" class="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 mb-3 mr-2">
                <i class="ri-check-line"></i> Apply ${plan.safe.length} safe id corrections
            </button>`;
        }

        if (plan.merge.length) {
            html += `<div class="border-2 border-red-300 rounded-lg p-3 mb-3 bg-red-50">
                <h4 class="font-semibold text-sm mb-2 text-red-700">🗑️ ${plan.merge.length} duplicate row(s) — will DELETE the duplicate and repoint its records to the correct row</h4>
                <table class="w-full text-xs mb-3">
                    <thead><tr class="text-left text-gray-500"><th class="p-1">Duplicate row (deleted)</th><th class="p-1">Survivor row (kept)</th></tr></thead>
                    <tbody>
                    ${plan.merge.map(m => `<tr class="border-t">
                        <td class="p-1">id=${esc(m.patient.id)}, ${esc(m.patient.name)}, national_id=${esc(m.patient.national_id || '—')}</td>
                        <td class="p-1">id=${esc(m.survivor.id)}, ${esc(m.survivor.name)}, national_id=${esc(m.survivor.national_id)}</td>
                    </tr>`).join('')}
                    </tbody>
                </table>
                <button onclick="window._pdc.confirmMerges()" class="px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-medium hover:bg-red-700">
                    <i class="ri-error-warning-line"></i> Yes, merge &amp; delete these ${plan.merge.length} duplicate row(s)
                </button>
            </div>`;
        }

        if (plan.conflictMismatch.length) {
            html += `<button onclick="window._pdc.download('flowA_conflictMismatch')" class="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-700 text-xs mr-2 mb-2">
                <i class="ri-download-line"></i> Download name-mismatch conflicts (${plan.conflictMismatch.length})
            </button>`;
        }
        if (plan.ignored.length) {
            html += `<button onclick="window._pdc.download('flowA_ignored')" class="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-700 text-xs mb-2">
                <i class="ri-download-line"></i> Download unmatched rows (${plan.ignored.length})
            </button>`;
        }

        html += `<div id="pdcFlowAApplyResult" class="text-sm mt-3"></div>`;
        el.innerHTML = html;
    }

    function renderFlowBReport() {
        const el = document.getElementById('pdcFlowBResult');
        if (!el) return;
        const plan = state.flowB.plan;
        if (!plan) { el.innerHTML = ''; return; }

        let html = `<div class="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
            ${statCard(plan.safe.length, 'Ready — safe name updates', 'text-emerald-600')}
            ${statCard(plan.alreadyCorrect.length, 'Already correct', 'text-gray-500')}
            ${statCard(plan.ignored.length, 'No match / ignored', 'text-gray-500')}
        </div>`;

        if (plan.safe.length) {
            html += `<button onclick="window._pdc.applyFlowBSafe()" class="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 mb-3 mr-2">
                <i class="ri-check-line"></i> Apply ${plan.safe.length} name corrections
            </button>`;
        }
        if (plan.ignored.length) {
            html += `<button onclick="window._pdc.download('flowB_ignored')" class="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-700 text-xs mb-2">
                <i class="ri-download-line"></i> Download unmatched rows (${plan.ignored.length})
            </button>`;
        }

        html += `<div id="pdcFlowBApplyResult" class="text-sm mt-3"></div>`;
        el.innerHTML = html;
    }

    /* ── Public handlers ────────────────────────────────────────────────── */
    window._pdc = {
        async onFileA(inputEl) {
            const file = inputEl.files && inputEl.files[0];
            if (!file) return;
            const statusEl = document.getElementById('pdcFlowAStatus');
            if (statusEl) statusEl.textContent = 'Reading file and loading current patient list…';
            const XLSX = await ensureSheetJS();
            const [buf] = await Promise.all([file.arrayBuffer(), refreshPatientIndex()]);
            state.flowA.rows = parseFlowAWorkbook(XLSX, buf);
            if (statusEl) statusEl.textContent = `Parsed ${state.flowA.rows.length} name/id pairs from "${file.name}".`;
            document.getElementById('pdcFlowAPreviewBtn').disabled = state.flowA.rows.length === 0;
        },
        previewFlowA() {
            previewFlowA();
            const statusEl = document.getElementById('pdcFlowAStatus');
            if (statusEl) statusEl.textContent = `Preview complete for ${state.flowA.rows.length} rows.`;
        },
        resolveAmbig(idx) {
            const checked = document.querySelector(`input[name="pdc_ambig_${idx}"]:checked`);
            if (!checked) { if (window.showToast) window.showToast('Pick an option first', 'error'); return; }
            resolveAmbiguousFlowA(idx, checked.value);
        },
        async applyFlowASafe() {
            const out = document.getElementById('pdcFlowAApplyResult');
            if (out) out.textContent = 'Applying id corrections…';
            const res = await applyFlowASafe();
            if (out) out.innerHTML = `✅ ${res.ok} updated, ${res.fail} failed${res.conflicts ? `, ${res.conflicts} hit a new conflict (re-run preview)` : ''}.
                <br><span class="text-amber-600">mr_code was cleared on each updated row — re-run the MR-Code Importer to refill it.</span>`;
        },
        async confirmMerges() {
            if (!confirm('This will permanently delete the duplicate row(s) after repointing their records. Continue?')) return;
            const out = document.getElementById('pdcFlowAApplyResult');
            if (out) out.textContent = 'Merging duplicates — this may take a moment…';
            const results = await applyFlowAMerges();
            const ok = results.filter(r => r.ok).length;
            const fail = results.filter(r => !r.ok).length;
            if (out) out.innerHTML = `✅ ${ok} merged &amp; deleted, ${fail} failed.` +
                (fail ? `<br>${results.filter(r => !r.ok).map(r => esc(r.error)).join('<br>')}` : '');
        },
        async onFileB(inputEl) {
            const file = inputEl.files && inputEl.files[0];
            if (!file) return;
            const statusEl = document.getElementById('pdcFlowBStatus');
            if (statusEl) statusEl.textContent = 'Reading file and loading current patient list…';
            const XLSX = await ensureSheetJS();
            const [buf] = await Promise.all([file.arrayBuffer(), refreshPatientIndex()]);
            state.flowB.rows = parseFlowBWorkbook(XLSX, buf);
            if (statusEl) statusEl.textContent = `Parsed ${state.flowB.rows.length} id/name pairs from "${file.name}".`;
            document.getElementById('pdcFlowBPreviewBtn').disabled = state.flowB.rows.length === 0;
        },
        previewFlowB() {
            previewFlowB();
            const statusEl = document.getElementById('pdcFlowBStatus');
            if (statusEl) statusEl.textContent = `Preview complete for ${state.flowB.rows.length} rows.`;
        },
        async applyFlowBSafe() {
            const out = document.getElementById('pdcFlowBApplyResult');
            if (out) out.textContent = 'Applying name corrections…';
            const res = await applyFlowBSafe();
            if (out) out.textContent = `✅ ${res.ok} updated, ${res.fail} failed.`;
        },
        download(which) {
            const plan = which.startsWith('flowA') ? state.flowA.plan : state.flowB.plan;
            if (!plan) return;
            if (which === 'flowA_conflictMismatch') {
                downloadCSV(plan.conflictMismatch.map(c => ({
                    excelName: c.row.name, newId: c.row.correctedId,
                    thisRowId: c.patient.id, thisRowCurrentId: c.patient.national_id,
                    existingRowId: c.existing.id, existingRowName: c.existing.name,
                })), 'flowA_conflicts_name_mismatch.csv', [
                    { key: 'excelName', label: 'excel_name' }, { key: 'newId', label: 'intended_new_id' },
                    { key: 'thisRowId', label: 'this_patient_id' }, { key: 'thisRowCurrentId', label: 'this_current_national_id' },
                    { key: 'existingRowId', label: 'existing_patient_id_holding_that_id' }, { key: 'existingRowName', label: 'existing_row_name' },
                ]);
            } else if (which === 'flowA_ignored') {
                downloadCSV(plan.ignored.map(i => ({ name: i.row.name, correctedId: i.row.correctedId })),
                    'flowA_unmatched.csv', [{ key: 'name', label: 'name' }, { key: 'correctedId', label: 'corrected_national_id' }]);
            } else if (which === 'flowB_ignored') {
                downloadCSV(plan.ignored.map(i => ({ currentId: i.row.currentId, correctedName: i.row.correctedName })),
                    'flowB_unmatched.csv', [{ key: 'currentId', label: 'current_national_id' }, { key: 'correctedName', label: 'corrected_name' }]);
            }
        },
    };

    /* ── Shell ───────────────────────────────────────────────────────────── */
    function renderShell() {
        const section = document.getElementById('patientsCleanupSection');
        if (!section) return;
        section.innerHTML = `
        <div class="bg-white rounded-xl shadow-sm p-5 max-w-3xl">
            <h2 class="text-xl font-bold text-gray-800 mb-1">تصحيح بيانات المرضى — Patients Data Cleanup</h2>
            <p class="text-sm text-gray-500 mb-6">Owner-only. Corrects wrong national_id / name values in <code>patients</code>. All writes are dry-run previewed first; merges of duplicate rows require a separate confirmation.</p>

            <div class="border rounded-xl p-4 mb-6">
                <h3 class="font-semibold mb-1">Flow A — fix a wrong national ID (matched by name)</h3>
                <p class="text-xs text-gray-500 mb-3">Excel: column A = patient name (as currently saved), column B = corrected national ID.</p>
                <input type="file" accept=".xlsx,.xls" onchange="window._pdc.onFileA(this)" class="text-sm mb-3"/>
                <div id="pdcFlowAStatus" class="text-xs text-gray-500 mb-3">Waiting for a file…</div>
                <button id="pdcFlowAPreviewBtn" disabled onclick="window._pdc.previewFlowA()" class="px-4 py-2 rounded-lg bg-gray-800 text-white text-sm font-medium disabled:opacity-40 mb-4">
                    <i class="ri-search-eye-line"></i> Preview (no changes yet)
                </button>
                <div id="pdcFlowAResult"></div>
            </div>

            <div class="border rounded-xl p-4">
                <h3 class="font-semibold mb-1">Flow B — fix a wrong name (matched by national ID)</h3>
                <p class="text-xs text-gray-500 mb-3">Excel: column A = national ID (as it exists today), column B = corrected name.</p>
                <input type="file" accept=".xlsx,.xls" onchange="window._pdc.onFileB(this)" class="text-sm mb-3"/>
                <div id="pdcFlowBStatus" class="text-xs text-gray-500 mb-3">Waiting for a file…</div>
                <button id="pdcFlowBPreviewBtn" disabled onclick="window._pdc.previewFlowB()" class="px-4 py-2 rounded-lg bg-gray-800 text-white text-sm font-medium disabled:opacity-40 mb-4">
                    <i class="ri-search-eye-line"></i> Preview (no changes yet)
                </button>
                <div id="pdcFlowBResult"></div>
            </div>
        </div>`;
    }

    /* ═══════════════════════════ ENTRY POINT ═══════════════════════════ */
    window.loadPatientsCleanup = function () {
        const section = document.getElementById('patientsCleanupSection');
        if (!section) return;

        if (!(window.isAppOwner && window.isAppOwner())) {
            if (window.renderOwnerLockedNotice) {
                window.renderOwnerLockedNotice('patientsCleanupSection', 'تصحيح بيانات المرضى');
            } else {
                section.innerHTML = `<div class="bg-white rounded-xl shadow p-10 text-center text-gray-500">This module is a system asset currently under modification.</div>`;
            }
            return;
        }

        renderShell();
    };

    window.patientsCleanupReady = true;
    console.log('🧹 Patients Data Cleanup module loaded');
})();
