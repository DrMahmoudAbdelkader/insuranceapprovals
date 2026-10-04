/**
 * pharmacy-dispensing-upload.js
 *
 * Uploads the periodic pharmacy dispensing sheet into
 * pharmacy_dispensing_entries. Matches the two-sheet design you're
 * exporting today:
 *   - "Daycare-Inpatient" sheet: Patient_Code, National_ID, Patient_Name,
 *     Total_Value, Is_Inpatient, Is Daycare, Inpatient_Value, Daycare_Value,
 *     Is_Dispenced_From_2_Dif_Pharmacies, Period, Dispencing_Pharmacy
 *   - "Outpatient" sheet: Patient_Code, National_ID, Patient_Name,
 *     Total_Value, Period, Dispencing_Pharmacy
 * (National_ID/Patient_Name in this sheet are informational only here —
 * the table's real link to a patient is patient_code, resolved through
 * pharmacy_patient_code_mapping by pharmacy-mapping.js / the reconciliation
 * views, not stored redundantly on every dispensing row.)
 *
 * Upsert key is (patient_code, period, dispensing_pharmacy) — see the SQL
 * schema — so re-uploading a corrected month overwrites cleanly instead of
 * duplicating rows.
 *
 * DUPLICATE-KEY NOTE (2026-08): a patient can legitimately have more than
 * one row for the same (patient_code, period, dispensing_pharmacy) — e.g.
 * multiple inpatient admissions/line items within one month at the same
 * pharmacy. That's fine on the sheet, but that combination is also the
 * DB's unique key, and Postgres refuses an upsert batch that would touch
 * the same conflict target twice in one statement ("ON CONFLICT DO UPDATE
 * command cannot affect row a second time", error 21000). So before any
 * row reaches Supabase, mergeDuplicateKeys() collapses same-key rows into
 * one, summing total_value (and inpatient_value/daycare_value) so no money
 * is lost — the upload summary reports how many rows were merged.
 *
 * SCHEMA NOTE (2026-08): patient_code is TEXT on pharmacy_dispensing_entries
 * now (it can carry a letter or two, same reason as the mapping table).
 * This file used to do `Number(code)`, which silently produced NaN (and a
 * DB rejection) for any alphanumeric code, or silently dropped a leading
 * zero for a purely-numeric-looking one. Every write path below now keeps
 * patient_code as a trimmed string.
 *
 * total_value on every row IS the figure the 3-way audit needs — see the
 * long comment above fetchPeriodTotals() / the note at the bottom of this
 * file for how it flows into v_dispensing_reconciliation.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
    const UPSERT_KEY = 'patient_code,period,dispensing_pharmacy';
    const CHUNK_SIZE = 500;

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
    function toISODate(v) {
        // xlsx date cells come back as JS Date already (cellDates:true below)
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        // Fallback: "July-2026" / "Jul-2026" style text -> first of month
        const s = String(v || '').trim();
        const d = new Date(s);
        if (!isNaN(d)) return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10);
        return null;
    }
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
    function yesNoToBool(v) {
        const s = String(v || '').trim().toLowerCase();
        if (!s) return null;
        return s === 'yes' || s === 'true' || s === '1' || s === 'نعم';
    }

    let _lastUploadSummary = null;
    let _uploading = false;
    let _periodTotals = [];  // recent months summary from the table itself

    // -----------------------------------------------------------------
    // Parse + upload
    // -----------------------------------------------------------------
    function readWorkbook(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    resolve(XLSX.read(new Uint8Array(e.target.result), { type: 'array', cellDates: true }));
                } catch (err) { reject(err); }
            };
            reader.onerror = reject;
            reader.readAsArrayBuffer(file);
        });
    }

    function sheetToDispensingRows(sheet, defaultPharmacyHint) {
        const json = XLSX.utils.sheet_to_json(sheet, { defval: '' });
        return json.map(row => {
            const codeRaw = pickCol(row, ['Patient_Code', 'PatientCode']);
            const total = pickCol(row, ['Total_Value', 'TotalValue']);
            const period = toISODate(pickCol(row, ['Period']));
            const pharmacy = pickCol(row, ['Dispencing_Pharmacy', 'Dispensing_Pharmacy']) || defaultPharmacyHint;
            const nameRaw = pickCol(row, ['Patient_Name', 'PatientName']);
            const isInpatient = yesNoToBool(pickCol(row, ['Is_Inpatient']));
            const isDaycare = yesNoToBool(pickCol(row, ['Is Daycare', 'Is_Daycare']));
            const inpatientValue = pickCol(row, ['Inpatient_Value']);
            const daycareValue = pickCol(row, ['Daycare_Value']);
            const twoPharmacies = pickCol(row, ['Is_Dispenced_From_2_Dif_Pharmacies']);

            // patient_code is TEXT in the DB — keep it a trimmed string,
            // never Number(). A code like "A1023" or "01023" must round-trip
            // exactly, or it will never match pharmacy_patient_code_mapping.
            const code = codeRaw === undefined || codeRaw === null ? '' : String(codeRaw).trim();

            return {
                patient_code: code,
                patient_name_raw: nameRaw ? String(nameRaw) : null,
                period,
                dispensing_pharmacy: pharmacy ? String(pharmacy).trim() : null,
                total_value: Number(total) || 0,
                is_inpatient: isInpatient,
                is_daycare: isDaycare,
                inpatient_value: inpatientValue === '' ? null : Number(inpatientValue),
                daycare_value: daycareValue === '' ? null : Number(daycareValue),
                is_dispensed_from_2_pharmacies: twoPharmacies === '' ? null : yesNoToBool(twoPharmacies),
                _valid: code !== '' && !!period && !!pharmacy && Number.isFinite(Number(total)),
            };
        });
    }

    // Same patient can legitimately appear more than once in the same
    // (patient_code, period, dispensing_pharmacy) — e.g. multiple inpatient
    // admissions/line items within one month at the same pharmacy. The DB
    // unique key is (patient_code, period, dispensing_pharmacy) though, so
    // sending duplicate-key rows in one upsert batch makes Postgres reject
    // the whole batch with "ON CONFLICT DO UPDATE command cannot affect row
    // a second time" (error 21000). Fix: collapse same-key rows into one
    // BEFORE upload, summing the numeric values so no money is lost.
    function addNullable(a, b) {
        if (a == null && b == null) return null;
        return (Number(a) || 0) + (Number(b) || 0);
    }
    function mergeDuplicateKeys(rows) {
        const map = new Map();
        rows.forEach(r => {
            const key = `${r.patient_code}|${r.period}|${r.dispensing_pharmacy}`;
            const existing = map.get(key);
            if (!existing) {
                map.set(key, { ...r, mergedCount: 1 });
                return;
            }
            existing.total_value = (Number(existing.total_value) || 0) + (Number(r.total_value) || 0);
            existing.inpatient_value = addNullable(existing.inpatient_value, r.inpatient_value);
            existing.daycare_value = addNullable(existing.daycare_value, r.daycare_value);
            existing.is_inpatient = existing.is_inpatient || r.is_inpatient;
            existing.is_daycare = existing.is_daycare || r.is_daycare;
            existing.is_dispensed_from_2_pharmacies = existing.is_dispensed_from_2_pharmacies || r.is_dispensed_from_2_pharmacies;
            existing.mergedCount += 1;
        });
        return Array.from(map.values());
    }

    async function upsertChunk(rows) {
        const payload = rows.map(({ _valid, ...r }) => r);
        await axios.post(
            `${SUPABASE_URL}/rest/v1/pharmacy_dispensing_entries?on_conflict=${UPSERT_KEY}`,
            payload,
            { headers: headers({ 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }) }
        );
    }

    async function handleFileSelected(file) {
        if (!file) return;
        _uploading = true;
        _lastUploadSummary = null;
        render();

        try {
            const wb = await readWorkbook(file);
            let allRows = [];
            wb.SheetNames.forEach(sn => {
                const hint = /outpatient/i.test(sn) ? 'Outpatient_Pharmacy'
                           : /daycare|inpatient|central/i.test(sn) ? 'Central_Pharmacy'
                           : null;
                allRows = allRows.concat(sheetToDispensingRows(wb.Sheets[sn], hint));
            });

            const valid = allRows.filter(r => r._valid);
            const invalid = allRows.length - valid.length;
            const merged = mergeDuplicateKeys(valid);
            const mergedAwayCount = valid.length - merged.length;

            let uploaded = 0, failed = 0;
            const errors = [];
            for (let i = 0; i < merged.length; i += CHUNK_SIZE) {
                const chunk = merged.slice(i, i + CHUNK_SIZE);
                try {
                    await upsertChunk(chunk);
                    uploaded += chunk.length;
                } catch (e) {
                    failed += chunk.length;
                    errors.push(e.response?.data?.message || e.message || String(e));
                }
            }

            const periods = Array.from(new Set(merged.map(r => r.period))).sort();
            const totalValueUploaded = merged.reduce((sum, r) => sum + (r.total_value || 0), 0);
            _lastUploadSummary = {
                fileName: file.name, totalRows: allRows.length, invalid, uploaded, failed,
                errors: errors.slice(0, 10), periods, totalValueUploaded, mergedAwayCount,
            };
        } catch (e) {
            _lastUploadSummary = { fileName: file.name, error: e.message || String(e) };
        }

        _uploading = false;
        await fetchPeriodTotals();
        _totalsLoadedAt = Date.now();
        render();
    }

    // -----------------------------------------------------------------
    // Why this is enough for the 3-way audit:
    //
    // Every row here carries total_value — the pharmacy's stated value for
    // ONE (patient_code, period, dispensing_pharmacy) combination. That's
    // exactly the number the audit needs on the "pharmacy side" of the
    // comparison. The catch is the unique key: (patient_code, period,
    // dispensing_pharmacy). A single patient CAN have more than one row
    // in the same period — e.g. one Outpatient row + one Central/Daycare
    // row, or two rows from Is_Dispensed_From_2_Dif_Pharmacies — so the
    // "pharmacy_value" the reconciliation view compares against the state
    // fund / revenue side must be SUM(total_value) grouped by
    // (patient, period) *after* resolving patient_code -> patient_id
    // through pharmacy_patient_code_mapping, not a single row's
    // total_value. That grouping/summing is v_dispensing_reconciliation's
    // job in SQL, not something this upload screen does — this file's only
    // responsibility is to land clean, correctly-typed rows.
    // -----------------------------------------------------------------
    async function fetchPeriodTotals() {
        // PREFERRED: the server-side view `pharmacy_dispensing_period_totals`
        // (supabase_egress_views.sql) already groups by period + pharmacy and
        // only needs the newest 12 rows -> about 1 KB.
        // FALLBACK (view not created yet): aggregate client-side as before,
        // but page with limit/offset (NOT a Range header, which disables gzip).
        try {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/pharmacy_dispensing_period_totals?select=period,dispensing_pharmacy,total,count&order=period.desc&limit=12`,
                { headers: headers() }
            );
            _periodTotals = (r.data || []).map(x => ({
                period: x.period,
                dispensing_pharmacy: x.dispensing_pharmacy,
                total: Number(x.total) || 0,
                count: Number(x.count) || 0,
            })).sort((a, b) => String(b.period).localeCompare(String(a.period)));
            return;
        } catch (e) {
            if (!(e.response && (e.response.status === 404 || e.response.status === 400))) throw e;
        }

        const PAGE = 1000;
        let offset = 0, rows = [];
        while (true) {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/pharmacy_dispensing_entries?select=period,dispensing_pharmacy,total_value&order=period.desc&limit=${PAGE}&offset=${offset}`,
                { headers: headers() }
            );
            const batch = r.data || [];
            rows = rows.concat(batch);
            if (batch.length < PAGE) break;
            offset += PAGE;
        }
        const byKey = {};
        rows.forEach(row => {
            const key = `${row.period}|${row.dispensing_pharmacy}`;
            if (!byKey[key]) byKey[key] = { period: row.period, dispensing_pharmacy: row.dispensing_pharmacy, total: 0, count: 0 };
            byKey[key].total += Number(row.total_value) || 0;
            byKey[key].count += 1;
        });
        _periodTotals = Object.values(byKey).sort((a, b) => b.period.localeCompare(a.period)).slice(0, 12);
    }

    // -----------------------------------------------------------------
    // Render
    // -----------------------------------------------------------------
    function render() {
        const el = document.getElementById('pharmacyDispensingSection');
        if (!el) return;

        el.innerHTML = `
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
                <div class="flex items-center justify-between flex-wrap gap-3 mb-4">
                    <h2 class="text-xl font-bold flex items-center gap-2 text-gray-800">
                        <i class="ri-capsule-line text-teal-500"></i>
                        رفع بيانات صرف الصيدلية الشهرية
                    </h2>
                    <label class="px-3 py-1.5 rounded-lg bg-teal-600 text-white hover:bg-teal-700 cursor-pointer inline-flex items-center gap-1.5 text-sm transition-colors">
                        <i class="ri-upload-2-line"></i> ${_uploading ? 'جاري الرفع...' : 'رفع ملف الصرف'}
                        <input type="file" id="pharmDispensingFileInput" accept=".xlsx,.xls" class="hidden" ${_uploading ? 'disabled' : ''}>
                    </label>
                </div>

                ${renderUploadSummary()}

                <h3 class="text-sm font-semibold text-gray-600 mb-2">آخر الفترات المُحمّلة</h3>
                <div class="overflow-x-auto rounded-xl border border-gray-100">
                    <table class="w-full text-sm border-collapse">
                        <thead>
                            <tr class="bg-gray-50 text-gray-600 text-xs">
                                <th class="p-2.5 border-b text-right font-semibold">الفترة</th>
                                <th class="p-2.5 border-b text-right font-semibold">الصيدلية</th>
                                <th class="p-2.5 border-b text-right font-semibold">عدد المرضى</th>
                                <th class="p-2.5 border-b text-right font-semibold">إجمالي قيمة الصرف</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${_periodTotals.map((r, i) => `
                                <tr class="hover:bg-teal-50/40 transition-colors ${i % 2 ? 'bg-gray-50/40' : ''}">
                                    <td class="p-2.5 border-b">${esc(r.period)}</td>
                                    <td class="p-2.5 border-b">${esc(r.dispensing_pharmacy)}</td>
                                    <td class="p-2.5 border-b">${r.count.toLocaleString('en-US')}</td>
                                    <td class="p-2.5 border-b font-semibold">${r.total.toLocaleString('en-US', { minimumFractionDigits: 2 })}</td>
                                </tr>
                            `).join('') || `<tr><td colspan="4" class="p-4 text-center text-gray-400">لا توجد بيانات مرفوعة بعد</td></tr>`}
                        </tbody>
                    </table>
                </div>
            </div>`;

        const fileInput = document.getElementById('pharmDispensingFileInput');
        if (fileInput) fileInput.addEventListener('change', (e) => handleFileSelected(e.target.files[0]));
    }

    function renderUploadSummary() {
        if (!_lastUploadSummary) return '';
        const s = _lastUploadSummary;
        if (s.error) {
            return `<div class="border border-red-200 bg-red-50 rounded-xl p-4 mb-5 text-sm text-red-700">تعذّرت قراءة ${esc(s.fileName)}: ${esc(s.error)}</div>`;
        }
        return `
            <div class="border border-teal-200 bg-teal-50 rounded-xl p-4 mb-5 text-sm">
                <div class="font-semibold text-teal-800 mb-2">نتيجة رفع: ${esc(s.fileName)}</div>
                <div class="grid grid-cols-2 md:grid-cols-5 gap-3 mb-2">
                    ${statCard('ri-file-list-3-line', 'bg-white', s.totalRows, 'إجمالي الصفوف')}
                    ${statCard('ri-checkbox-circle-line', 'bg-white text-emerald-700', s.uploaded, 'تم رفعه')}
                    ${statCard('ri-error-warning-line', 'bg-white text-amber-700', s.invalid, 'متجاهَل (بيانات ناقصة)')}
                    ${statCard('ri-close-circle-line', 'bg-white text-red-700', s.failed, 'فشل')}
                    ${statCard('ri-money-dollar-circle-line', 'bg-white text-teal-700', s.totalValueUploaded.toLocaleString('en-US', { maximumFractionDigits: 0 }), 'إجمالي القيمة المرفوعة')}
                </div>
                ${s.mergedAwayCount > 0 ? `
                <div class="text-xs text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2 mb-2 flex items-start gap-1.5">
                    <i class="ri-git-merge-line mt-0.5"></i>
                    <span>تم دمج ${s.mergedAwayCount} صف كان له نفس (كود المريض + الفترة + الصيدلية) — القيم تم جمعها في صف واحد بدل ما تفشل عملية الرفع (نفس المريض له أكثر من إدخال/دخول بنفس الشهر ونفس الصيدلية).</span>
                </div>` : ''}
                <div class="text-xs text-gray-500">الفترات: ${s.periods.map(esc).join(', ') || '-'}</div>
                ${s.errors.length ? `<div class="mt-2 text-xs text-red-600">${s.errors.map(esc).join('<br>')}</div>` : ''}
            </div>`;
    }

    let _totalsLoadedAt = 0;
    window.loadPharmacyDispensing = async function () {
        try {
            if (!_totalsLoadedAt || (Date.now() - _totalsLoadedAt) > 5 * 60 * 1000) {
                await fetchPeriodTotals();
                _totalsLoadedAt = Date.now();
            }
            render();
        } catch (e) {
            const el = document.getElementById('pharmacyDispensingSection');
            if (el) el.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-red-500">تعذّر تحميل البيانات: ${esc(e.message || e)}</div>`;
        }
    };

    window.pharmacyDispensingReady = true;
    console.log('✅ pharmacy-dispensing-upload.js loaded');
})();
