/**
 * data-ingest.js — Departments data upload (Lab + Pathology, Scan/RIS, Pharmacy bills)
 * ─────────────────────────────────────────────────────────────────────────────
 * Stop-gap until the repo extraction scripts exist, and permanent for pharmacy
 * dispensing (no automatic extraction yet). Requires ingest_schema.sql and 03_patient_identifiers.sql.
 *
 * Needs on the page: axios, XLSX (SheetJS), window.getHeaders(), an element
 * with id="dataIngestSection". Entry point: window.loadDataIngest().
 *
 * WHAT EACH FILE BECOMES
 *   glab_*.xlsx        → lab_visits (one row per request) + lab_visit_tests (one
 *   (or Lab_Visits_*)    row per test). Two columns of the G-Lab analysis file drive
 *                        how the leakage engine matches revenue:
 *                          "Lab Department (Lab/Pathology)" → LAB or PA section.
 *                          "Department(VisitDoctor)"        → the patient's hospital
 *                                                             department (visit_dept).
 *                        MATCH ROUTE (stored in lab_visits.match_route):
 *                          PA_DEPT       pathology → revenue saved under the PATHOLOGY dept
 *                          LAB_DEPT      lab + visit dept Out Patient / Oncology / Day Care
 *                                        → revenue saved under the LAB department
 *                          ANY_DEPT_LAB  lab + any other visit dept (inpatient) → revenue in
 *                                        ANY department whose service type is LAB
 *                        The older Lab_Visits layout (no visit dept) is still read; its
 *                        match_route stays empty so the engine keeps its old behaviour.
 *   RIS_Orders_*.xlsx  → ris_order_lines (one row per ordered service). Scan revenue is
 *                        matched in the engine against the SCAN department plus any other
 *                        department whose service type is SCAN (no per-row route needed).
 *   Sales Bills *.xlsx → pharmacy_bills (one row per bill). The pharmacy is
 *                        CHOSEN BY YOU in the dropdown, not read from the file:
 *                        in the September exports the Pharamacy_Name column said
 *                        the opposite of the file name.
 *
 * RE-UPLOADS ARE SAFE. Every table has a natural key, rows are upserted, and the
 * upsert payload never contains patient_id, so links made earlier survive.
 *
 * DATES are kept as wall-clock text (YYYY-MM-DDTHH:mm:ss), exactly as Excel shows
 * them, and stored in `timestamp` columns (no time zone). Workbooks are read with
 * cellDates:false and the Excel serial number is converted by arithmetic, so the
 * result does not depend on the time zone of the PC doing the upload (tested in
 * Cairo, UTC and Los Angeles).
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const CHUNK = 500;
    const ALLOWED_ROLES = ['admin', 'manager', 'owner'];

    const PHARMACIES = [
        { key: 'OUTPATIENT', label: 'Outpatient pharmacy · صيدلية الخارجي', hint: /outpatient|خارجي/i },
        { key: 'DAYCARE',    label: 'Daycare pharmacy · صيدلية الداي كير',  hint: /daycare|day-care|داي/i },
        { key: 'INPATIENT',  label: 'Inpatient pharmacy · صيدلية الداخلي',  hint: /inpatient|داخلي/i },
    ];
    const LAB_DEPT = { 'lab': 'LAB', 'pathology lab': 'PA', 'pathology': 'PA' };
    // Visit departments whose lab revenue is saved directly under the Lab department.
    // Every other visit department is inpatient: its lab revenue can sit under any
    // department with service type LAB. Compared case-insensitively, spaces collapsed.
    const LAB_DIRECT_VISIT_DEPTS = new Set(['out patient', 'outpatient', 'oncology', 'day care', 'daycare']);
    const normDept = (v) => clean(v).toLowerCase();
    function labRoute(section, visitDept) {
        if (section === 'PA') return 'PA_DEPT';
        return LAB_DIRECT_VISIT_DEPTS.has(normDept(visitDept)) ? 'LAB_DEPT' : 'ANY_DEPT_LAB';
    }
    // How the lab export obtained the national ID (its Match_Method column).
    // ID-based methods are trustworthy; name-based ones link the row but never
    // create a permanent code mapping.
    const NID_FROM_NAME = /exact name|name match/i;
    const NID_FROM_ID = /id key|typed in name/i;

    // ── Small helpers ───────────────────────────────────────────────────────
    const headers = (extra) => ({ ...(window.getHeaders ? window.getHeaders() : {}), ...(extra || {}) });
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
    const fmt2 = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const clean = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
    const pad = (n) => String(n).padStart(2, '0');
    const canWrite = () => ALLOWED_ROLES.includes(window.currentUserRole) || window.isAppOwner === true;

    function normHeader(h) { return String(h || '').trim().toLowerCase().replace(/[\s_\/\-]+/g, ''); }
    function pick(row, names) {
        const map = {};
        Object.keys(row).forEach(k => { map[normHeader(k)] = k; });
        for (const n of names) { const k = map[normHeader(n)]; if (k !== undefined) return row[k]; }
        return undefined;
    }

    /** Excel date cell or text → 'YYYY-MM-DDTHH:mm:ss' (wall clock), or null. */
    function toTs(v) {
        if (v == null || v === '') return null;
        if (typeof v === 'number') {
            // Excel serial day number → wall clock, by plain arithmetic. Never use
            // SheetJS cellDates / Date objects here: they apply the computer's time
            // zone (a Cairo PC turned 00:08 into 21:07 of the previous day).
            const t = new Date(Math.round((v - 25569) * 86400) * 1000);
            return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
        }
        const s = String(v).trim();
        let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}`;
        // G-Lab RegistrationTime: month/day/year with AM/PM, e.g. "5/2/2026 9:49:44AM" = 2 May 2026
        m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)$/i);
        if (m) {
            let h = Number(m[4]) % 12; if (/^p/i.test(m[7])) h += 12;
            return `${m[3]}-${pad(m[1])}-${pad(m[2])}T${pad(h)}:${m[5]}:${m[6] || '00'}`;
        }
        m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);                                  // dd-mm-yyyy (Lab_Test_Date)
        if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}T00:00:00`;
        m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);   // dd/mm/yyyy
        if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}T${pad(m[4] || 0)}:${m[5] || '00'}:00`;
        return null;
    }
    const dateOf = (ts) => (ts ? ts.slice(0, 10) : null);

    /** National ID / passport → clean text, or null when blank / placeholder. */
    function cleanNid(v) {
        if (v == null) return null;
        let s = typeof v === 'number' ? String(Math.round(v)) : String(v).trim();
        s = s.replace(/\.0+$/, '').replace(/\s+/g, '');
        if (!s || /^0+$/.test(s)) return null;
        return s.toUpperCase();
    }
    const toNum = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
    const yes = (v) => /^(yes|true|1|نعم)$/i.test(String(v ?? '').trim());

    /** "A, B (x, y), C" → ['A', 'B (x, y)', 'C']. Commas inside brackets do not split. */
    function splitTests(s) {
        const out = []; let depth = 0, cur = '';
        for (const ch of String(s || '')) {
            if (ch === '(') depth++;
            if (ch === ')') depth = Math.max(0, depth - 1);
            if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += ch;
        }
        if (cur.trim()) out.push(cur.trim());
        return out;
    }

    // ── Parsers (pure: rows in, rows + summary out) ─────────────────────────
    function parseLab(rows) {
        const visits = [], tests = [], seen = new Map(), seenTest = new Set(), issues = [];
        let skipped = 0, noVisitDept = 0, hasVisitDeptCol = false;
        for (const r of rows) {
            const id = toNum(pick(r, ['Request ID', 'RequestID']));
            // New G-Lab analysis file: RegistrationTime (+ Lab_Test_Date as fallback). Old file: Request Date.
            const ts = toTs(pick(r, ['RegistrationTime', 'Request Date', 'RequestDate'])) || toTs(pick(r, ['Lab_Test_Date']));
            const deptRaw = clean(pick(r, ['Lab Department (Lab/Pathology)', 'Department']));
            const dept = LAB_DEPT[deptRaw.toLowerCase()];
            const code = clean(pick(r, ['Patient ID', 'PatientID']));
            if (id == null || !ts || !code) { skipped++; continue; }
            if (!dept) { issues.push(`Request ${id}: unknown lab department "${deptRaw}"`); skipped++; continue; }

            if (!seen.has(id)) {
                const vdRaw = pick(r, ['Department(VisitDoctor)', 'Visit Department']);
                const visitDept = vdRaw === undefined ? null : (clean(vdRaw) || null);
                if (vdRaw !== undefined) hasVisitDeptCol = true;
                if (vdRaw !== undefined && !visitDept && dept === 'LAB') noVisitDept++;
                const mm = clean(pick(r, ['Match_Method', 'MatchMethod']));
                const nid = cleanNid(pick(r, ['National_id', 'National ID', 'NationalID']));
                const v = {
                    request_id: id, glab_patient_id: code,
                    patient_name: clean(pick(r, ['Patient Name (clean)', 'Patient Name'])) || null,
                    national_id_raw: nid,
                    // New file has no Match_Method: its national_id is parsed from the LIS identity field → ID-based.
                    nid_source: !nid ? null : (NID_FROM_NAME.test(mm) && !NID_FROM_ID.test(mm) ? 'name' : 'id'),
                    match_method: mm || null,
                    referring_doctor: clean(pick(r, ['Referring Doctor Name'])) || null,
                    request_ts: ts, status: clean(pick(r, ['Status'])) || null,
                    service_dept: dept, branch: clean(pick(r, ['Branch'])) || null,
                    visit_dept: visitDept,
                    // Old layout (no visit dept column) → null route = engine keeps its previous behaviour.
                    match_route: vdRaw === undefined ? null : labRoute(dept, visitDept),
                };
                seen.set(id, v); visits.push(v);
            }
            // One row per analysis in the new file (several rows per request); old file lists them in one cell.
            const single = clean(pick(r, ['Analysis Name']));
            const names = single ? [single] : splitTests(pick(r, ['Analyses'])).map(clean);
            for (const n of names) {
                if (!n) continue;
                const k = id + '|' + n;
                if (seenTest.has(k)) continue;
                seenTest.add(k);
                tests.push({ request_id: id, test_name: n, service_dept: seen.get(id).service_dept });
            }
        }
        return { visits, tests, skipped, issues, noVisitDept, hasVisitDeptCol };
    }

    function parseRis(rows) {
        const lines = [], seen = new Set(); let skipped = 0;
        for (const r of rows) {
            const orderId = clean(pick(r, ['Order ID', 'OrderID']));
            const service = clean(pick(r, ['Service']));
            const ts = toTs(pick(r, ['Order Date', 'OrderDate']));
            const code = clean(pick(r, ['Patient Code', 'PatientCode']));
            if (!orderId || !service || !ts || !code) { skipped++; continue; }
            const key = orderId + '|' + service;
            if (seen.has(key)) { skipped++; continue; }
            seen.add(key);
            const idType = clean(pick(r, ['Identity Type']));
            lines.push({
                order_id: orderId, service, order_code: clean(pick(r, ['Order Code'])) || null,
                order_ts: ts, ris_patient_code: code,
                patient_name: clean(pick(r, ['Patient Name'])) || null,
                national_id_raw: cleanNid(pick(r, ['National ID Number', 'National ID'])),
                identity_type: /باسبورد|passport/i.test(idType) ? 'PASSPORT' : 'NID',
                patient_class: toNum(pick(r, ['Patient Class'])),
                status_code: toNum(pick(r, ['Status'])),
                modality: clean(pick(r, ['Modality'])) || null,
                payer: clean(pick(r, ['Provider / Payer', 'Provider Payer'])) || null,
                performing_physician: clean(pick(r, ['Performing Physician'])) || null,
                referring_physician: clean(pick(r, ['Referring Physician'])) || null,
                fully_paid: yes(pick(r, ['Fully Paid'])),
                remaining_amount: toNum(pick(r, ['Remaining Amount'])),
                payment_status: toNum(pick(r, ['Payment Status'])),
                cancellation_reason: clean(pick(r, ['Cancellation Reason'])) || null,
            });
        }
        return { lines, skipped };
    }

    function parsePharmacy(rows, pharmacy) {
        const bills = [], occ = new Map(); let skipped = 0;
        const labels = new Map();
        for (const r of rows) {
            const code = clean(pick(r, ['id', 'Patient_Code', 'PatientCode']));
            const ts = toTs(pick(r, ['date']));
            const value = toNum(pick(r, ['total_Bll_Value', 'total_Bill_Value', 'Total_Value']));
            if (!code || !ts || value == null) { skipped++; continue; }
            const items = toNum(pick(r, ['number_of_items_in_the_bill']));
            const base = `${pharmacy}|${code}|${ts}|${items ?? ''}|${value.toFixed(2)}`;
            const n = (occ.get(base) || 0) + 1; occ.set(base, n);
            const label = clean(pick(r, ['Pharamacy_Name', 'Pharmacy_Name']));
            if (label) labels.set(label, (labels.get(label) || 0) + 1);
            const notes = pick(r, ['Notes']);   // Excel turns notes like "13/9" into date serials: ignore those
            bills.push({
                bill_key: `${base}|${n}`, pharmacy, patient_code: code,
                patient_name: clean(pick(r, ['name'])) || null,
                national_id_raw: cleanNid(pick(r, ['National_ID_Number', 'National_ID'])),
                bill_ts: ts, items, total_value: Math.round(value * 100) / 100,
                notes: typeof notes === 'number' ? null : (clean(notes) || null),
                file_pharmacy_label: label || null,
            });
        }
        return { bills, skipped, labels: Object.fromEntries(labels) };
    }

    // ── Summaries shown before anything is written ──────────────────────────
    function summarize(source, parsed) {
        const dates = [], out = { source };
        if (source === 'LAB') {
            parsed.visits.forEach(v => dates.push(dateOf(v.request_ts)));
            out.rows = parsed.visits.length; out.detail = `${fmt(parsed.tests.length)} test lines`;
            out.noId = parsed.visits.filter(v => !v.national_id_raw).length;
            out.byDept = { LAB: parsed.visits.filter(v => v.service_dept === 'LAB').length, PA: parsed.visits.filter(v => v.service_dept === 'PA').length };
            out.byRoute = { LAB_DEPT: 0, ANY_DEPT_LAB: 0, PA_DEPT: 0, NONE: 0 };
            parsed.visits.forEach(v => { out.byRoute[v.match_route || 'NONE']++; });
            out.noVisitDept = parsed.noVisitDept || 0;
        } else if (source === 'RIS') {
            parsed.lines.forEach(v => dates.push(dateOf(v.order_ts)));
            out.rows = parsed.lines.length;
            out.detail = `${fmt(new Set(parsed.lines.map(l => l.order_id)).size)} orders, ${parsed.lines.filter(l => l.status_code === 20).length} cancelled`;
            out.noId = parsed.lines.filter(v => !v.national_id_raw).length;
        } else {
            parsed.bills.forEach(v => dates.push(dateOf(v.bill_ts)));
            out.rows = parsed.bills.length;
            out.total = parsed.bills.reduce((s, b) => s + b.total_value, 0);
            out.detail = `${fmt(new Set(parsed.bills.map(b => b.patient_code)).size)} patients`;
            out.noId = parsed.bills.filter(v => !v.national_id_raw).length;
            out.labels = parsed.labels;
        }
        dates.sort();
        out.from = dates[0] || null; out.to = dates[dates.length - 1] || null;
        out.skipped = parsed.skipped || 0; out.issues = parsed.issues || [];
        return out;
    }

    // ── State ───────────────────────────────────────────────────────────────
    let _tab = 'upload', _busy = false, _msg = null;
    let _source = 'LAB', _pharmacy = null, _fileName = '', _parsed = null, _summary = null;
    let _unlinked = null, _batches = null, _cats = null, _priceMsg = null;

    // ── IO ──────────────────────────────────────────────────────────────────
    function readWorkbook(file) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = e => { try { resolve(XLSX.read(new Uint8Array(e.target.result), { type: 'array', cellDates: false })); } catch (x) { reject(x); } };
            fr.onerror = reject; fr.readAsArrayBuffer(file);
        });
    }
    const sheetRows = (wb, name) => XLSX.utils.sheet_to_json(wb.Sheets[name || wb.SheetNames[0]], { defval: '', raw: true });

    function guessSource(name) {
        if (/^ris|ris_orders/i.test(name)) return 'RIS';
        if (/lab_visits|lab visits|glab|lab_analyses/i.test(name)) return 'LAB';
        if (/sales bills|daycare|outpatient|inpatient|pharm|صيدل/i.test(name)) return 'PHARM';
        return null;
    }
    /** Decide the source from the column headers, so a file dropped on the wrong tab is still read correctly. */
    function sniffSource(rows) {
        const h = new Set(Object.keys(rows[0] || {}).map(normHeader));
        if (h.has('analysisname') || h.has('requestid')) return 'LAB';
        if (h.has('orderid') && h.has('service')) return 'RIS';
        if (h.has('totalbllvalue') || h.has('totalbillvalue')) return 'PHARM';
        return null;
    }
    function guessPharmacy(name) { const p = PHARMACIES.find(p => p.hint.test(name)); return p ? p.key : null; }

    async function onFile(file) {
        if (!file) return;
        _msg = null; _parsed = null; _summary = null; _busy = true; _fileName = file.name; render();
        try {
            const wb = await readWorkbook(file);
            const rows = sheetRows(wb);
            const g = sniffSource(rows) || guessSource(file.name);
            if (g) _source = g;
            if (_source === 'PHARM' && !_pharmacy) _pharmacy = guessPharmacy(file.name);
            if (_source === 'LAB') _parsed = parseLab(rows);
            else if (_source === 'RIS') _parsed = parseRis(rows);
            else { _parsed = { rows, pending: true }; if (_pharmacy) _parsed = parsePharmacy(rows, _pharmacy); _parsed._rows = rows; }
            if (!_parsed.pending) _summary = summarize(_source, _parsed);
        } catch (e) { _msg = { type: 'error', text: 'Could not read the file: ' + (e.message || e) }; }
        _busy = false; render();
    }

    function reparsePharmacy() {
        if (_source !== 'PHARM' || !_parsed || !_parsed._rows || !_pharmacy) return;
        const rows = _parsed._rows;
        _parsed = parsePharmacy(rows, _pharmacy); _parsed._rows = rows;
        _summary = summarize('PHARM', _parsed);
    }

    async function upsert(table, onConflict, rows, ignore) {
        for (let i = 0; i < rows.length; i += CHUNK) {
            await axios.post(`${SUPABASE_URL}/rest/v1/${table}?on_conflict=${onConflict}`, rows.slice(i, i + CHUNK),
                { headers: headers({ 'Content-Type': 'application/json', Prefer: `resolution=${ignore ? 'ignore' : 'merge'}-duplicates,return=minimal` }) });
        }
    }

    async function commit() {
        if (!_parsed || !_summary || _busy) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can upload.' }; return render(); }
        if (_source === 'PHARM' && !_pharmacy) { _msg = { type: 'error', text: 'Choose which pharmacy this file belongs to.' }; return render(); }
        _busy = true; _msg = null; render();
        try {
            const b = await axios.post(`${SUPABASE_URL}/rest/v1/ingest_batches`, {
                source: _source, pharmacy: _source === 'PHARM' ? _pharmacy : null, file_name: _fileName,
                period_from: _summary.from, period_to: _summary.to, rows_in_file: _summary.rows, total_value: _summary.total ?? null,
            }, { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=representation' }) });
            const batchId = b.data[0].id;
            const tag = (rows) => rows.map(r => ({ ...r, batch_id: batchId }));

            if (_source === 'LAB') {
                await upsert('lab_visits', 'request_id', tag(_parsed.visits));
                await upsert('lab_visit_tests', 'request_id,test_name', _parsed.tests, true);
                await upsert('service_catalog', 'service_type,service_name',
                    uniqueBy(_parsed.tests.map(t => ({ service_type: t.service_dept, service_name: t.test_name })), r => r.service_type + '|' + r.service_name), true);
            } else if (_source === 'RIS') {
                await upsert('ris_order_lines', 'order_id,service', tag(_parsed.lines));
                await upsert('service_catalog', 'service_type,service_name',
                    uniqueBy(_parsed.lines.map(l => ({ service_type: 'SCAN', service_name: l.service })), r => r.service_name), true);
            } else {
                await upsert('pharmacy_bills', 'bill_key', tag(_parsed.bills));
            }

            const rl = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_autolink`, { p_source: _source }, { headers: headers({ 'Content-Type': 'application/json' }) });
            const res = (rl.data && rl.data[_source]) || {};
            await axios.patch(`${SUPABASE_URL}/rest/v1/ingest_batches?id=eq.${batchId}`,
                { rows_linked: res.linked ?? null, rows_unlinked: res.unlinked ?? null },
                { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }) });
            _msg = { type: 'ok', text: `Saved ${fmt(_summary.rows)} rows from ${_fileName}. Still unlinked in this table: ${fmt(res.unlinked)}. Open "Unlinked" to resolve them.` };
            _parsed = null; _summary = null; _fileName = ''; _unlinked = null; _batches = null;
        } catch (e) {
            const d = e.response && e.response.data;
            _msg = { type: 'error', text: 'Upload failed: ' + ((d && (d.message || d.hint)) || e.message || e) + '. Nothing is lost: re-uploading the same file is safe.' };
        }
        _busy = false; render();
    }
    function uniqueBy(arr, keyFn) { const m = new Map(); arr.forEach(x => { const k = keyFn(x); if (!m.has(k)) m.set(k, x); }); return [...m.values()]; }

    async function loadUnlinked() {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/v_external_id_review?select=*&order=n_rows.desc&limit=1000`, { headers: headers() });
        _unlinked = r.data || [];
    }
    async function loadBatches() {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/ingest_batches?select=*&order=uploaded_at.desc&limit=40`, { headers: headers() });
        _batches = r.data || [];
    }

    window._ingLink = async function (idx) {
        const u = _unlinked[idx]; const inp = document.getElementById('ingNid' + idx);
        const nid = inp && inp.value.trim();
        if (!nid) { _msg = { type: 'error', text: 'Type the national ID or passport number first.' }; return render(); }
        try {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_link_code_by_nid`, { p_source: u.source, p_code: u.code, p_national_id: nid }, { headers: headers({ 'Content-Type': 'application/json' }) });
            _msg = { type: 'ok', text: `Linked ${fmt(r.data.rows_linked)} rows of ${u.patient_name || u.code} to patient #${r.data.patient_id}.` };
            await loadUnlinked();
        } catch (e) {
            const d = e.response && e.response.data;
            _msg = { type: 'error', text: (d && d.message) || e.message };
        }
        render();
    };
    window._ingRelink = async function () {
        _busy = true; render();
        try {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_autolink`, {}, { headers: headers({ 'Content-Type': 'application/json' }) });
            const d = r.data || {};
            _msg = { type: 'ok', text: 'Re-link finished. Still unlinked: ' + Object.keys(d).map(k => `${k} ${fmt(d[k].unlinked)}`).join(' · ') };
            await loadUnlinked();
        } catch (e) { _msg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; }
        _busy = false; render();
    };

    // ── Price lists ─────────────────────────────────────────────────────────
    async function loadCats() {
        if (_cats) return;
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&order=id.asc`, { headers: headers() });
        _cats = r.data || [];
    }
    async function downloadPriceTemplate() {
        await loadCats();
        const [cat, pr] = await Promise.all([
            axios.get(`${SUPABASE_URL}/rest/v1/service_catalog?select=id,service_type,service_name&active=eq.true&order=service_type.asc,service_name.asc&limit=5000`, { headers: headers() }),
            axios.get(`${SUPABASE_URL}/rest/v1/service_prices?select=catalog_id,financial_category_id,price,effective_from&order=effective_from.desc&limit=50000`, { headers: headers() }),
        ]);
        const latest = new Map();
        (pr.data || []).forEach(p => { const k = p.catalog_id + '|' + p.financial_category_id; if (!latest.has(k)) latest.set(k, p.price); });
        const wb = XLSX.utils.book_new();
        const sheets = { LAB: 'Lab', PA: 'Pathology', SCAN: 'Scan' };
        Object.keys(sheets).forEach(t => {
            const aoa = [['Service name', ..._cats.map(c => c.category_name)]];
            (cat.data || []).filter(c => c.service_type === t).forEach(c => aoa.push([c.service_name, ..._cats.map(k => latest.get(c.id + '|' + k.id) ?? '')]));
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sheets[t]);
        });
        XLSX.writeFile(wb, 'price_list_template.xlsx');
    }
    async function importPrices(file) {
        if (!file) return;
        _busy = true; _priceMsg = null; render();
        try {
            await loadCats();
            const wb = await readWorkbook(file);
            const sheetType = { lab: 'LAB', pathology: 'PA', scan: 'SCAN' };
            const catByName = new Map(_cats.map(c => [clean(c.category_name).toLowerCase(), c.id]));
            const cat = await axios.get(`${SUPABASE_URL}/rest/v1/service_catalog?select=id,service_type,service_name&limit=5000`, { headers: headers() });
            const idByKey = new Map((cat.data || []).map(c => [c.service_type + '|' + clean(c.service_name), c.id]));
            const out = []; const unknownHdr = new Set(); let unknownSvc = 0, blank = 0;
            for (const sn of wb.SheetNames) {
                const type = sheetType[sn.trim().toLowerCase()]; if (!type) continue;
                const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '' });
                const head = rows[0] || [];
                for (const r of rows.slice(1)) {
                    const cid = idByKey.get(type + '|' + clean(r[0]));
                    if (!cid) { if (clean(r[0])) unknownSvc++; continue; }
                    for (let c = 1; c < head.length; c++) {
                        if (/^(times used|main modality)/i.test(clean(head[c]))) continue;   // info columns in the starter sheet
                        const catId = catByName.get(clean(head[c]).toLowerCase());
                        if (!catId) { unknownHdr.add(clean(head[c])); continue; }
                        const p = toNum(r[c]); if (p == null || r[c] === '') { blank++; continue; }
                        if (p < 0) continue;
                        out.push({ catalog_id: cid, financial_category_id: catId, price: p, effective_from: new Date().getFullYear() + '-01-01' });
                    }
                }
            }
            if (out.length) await upsert('service_prices', 'catalog_id,financial_category_id,effective_from', out);
            _priceMsg = { type: out.length ? 'ok' : 'error', text: `${fmt(out.length)} prices saved (effective 1 Jan of this year; change effective_from in the table for mid-year changes). ` +
                `${fmt(blank)} blank cells skipped. ` + (unknownHdr.size ? `Columns not matching any financial category: ${[...unknownHdr].join(', ')}. ` : '') +
                (unknownSvc ? `${unknownSvc} service names not in the catalog were ignored.` : '') };
        } catch (e) { _priceMsg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; }
        _busy = false; render();
    }
    window._ingPriceTemplate = () => downloadPriceTemplate().catch(e => { _priceMsg = { type: 'error', text: e.message }; render(); });
    window._ingPriceFile = (f) => importPrices(f);

    // ── UI ──────────────────────────────────────────────────────────────────
    window._ingTab = async function (t) {
        _tab = t; _msg = null; render();
        try {
            if (t === 'unlinked' && !_unlinked) await loadUnlinked();
            if (t === 'history' && !_batches) await loadBatches();
        } catch (e) { _msg = { type: 'error', text: e.message }; }
        render();
    };
    window._ingSource = (s) => { _source = s; _parsed = null; _summary = null; _fileName = ''; _msg = null; render(); };
    window._ingPharmacy = (k) => { _pharmacy = k || null; reparsePharmacy(); render(); };
    window._ingFile = (f) => onFile(f);
    window._ingCommit = commit;
    window._ingCancel = () => { _parsed = null; _summary = null; _fileName = ''; render(); };

    const card = (label, value, sub) => `<div class="rounded-xl border border-gray-100 shadow-sm p-4 bg-white"><div class="text-xs text-gray-500">${label}</div><div class="text-xl font-bold">${value}</div>${sub ? `<div class="text-xs text-gray-500 mt-0.5">${sub}</div>` : ''}</div>`;
    const banner = (m) => !m ? '' : `<div class="rounded-lg px-4 py-3 text-sm mb-4 ${m.type === 'ok' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : m.type === 'warn' ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-red-50 text-red-700 border border-red-200'}">${esc(m.text)}</div>`;
    const SRC_LABEL = { LAB: 'Lab + Pathology', RIS: 'Scan (RIS)', PHARM: 'Pharmacy bills' };

    function uploadView() {
        const tabs = ['LAB', 'RIS', 'PHARM'].map(s => `<button class="px-3 py-1.5 rounded-lg text-sm ${_source === s ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700'}" onclick="_ingSource('${s}')">${SRC_LABEL[s]}</button>`).join(' ');
        const phSel = _source !== 'PHARM' ? '' : `
            <div class="mt-3"><label class="text-sm text-gray-600">Which pharmacy is this file from?</label>
            <select class="border rounded-lg px-3 py-2 text-sm ml-2" onchange="_ingPharmacy(this.value)">
                <option value="">Choose…</option>${PHARMACIES.map(p => `<option value="${p.key}" ${_pharmacy === p.key ? 'selected' : ''}>${p.label}</option>`).join('')}
            </select></div>`;
        const drop = `<div class="mt-3"><input type="file" accept=".xlsx,.xls" class="text-sm" onchange="_ingFile(this.files[0]); this.value=''" ${_busy ? 'disabled' : ''}></div>`;
        let preview = '';
        if (_summary) {
            const s = _summary;
            let warn = '';
            if (s.source === 'PHARM' && s.labels) {
                const labelKeys = Object.keys(s.labels);
                const mismatch = labelKeys.some(l => { const p = PHARMACIES.find(p => p.hint.test(l)); return p && p.key !== _pharmacy; });
                if (mismatch) warn = `<div class="rounded-lg px-4 py-3 text-sm mb-3 bg-amber-50 text-amber-800 border border-amber-200">The file's own pharmacy column says <b>${esc(labelKeys.join(', '))}</b>, but you chose <b>${esc(PHARMACIES.find(p => p.key === _pharmacy).label)}</b>. Your choice is what gets saved. Check it before saving.</div>`;
            }
            preview = `${warn}
            <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4">
                ${card('Rows to save', fmt(s.rows), esc(s.detail))}
                ${card('Period', s.from ? s.from + ' → ' + s.to : '—')}
                ${s.total != null ? card('Total value (EGP)', fmt2(s.total)) : card('Without ID', fmt(s.noId), 'rows with no national ID / passport')}
                ${s.byDept ? card('Lab · Pathology', `${fmt(s.byDept.LAB)} · ${fmt(s.byDept.PA)}`, 'visits') : card('Skipped', fmt(s.skipped), 'blank or duplicate rows')}
            </div>
            ${s.byRoute ? `<div class="text-xs text-gray-600 mt-3">Matching route · Lab → Lab dept (Out Patient / Oncology / Day Care): <b>${fmt(s.byRoute.LAB_DEPT)}</b> · Lab → any dept with service type Lab (inpatient): <b>${fmt(s.byRoute.ANY_DEPT_LAB)}</b> · Pathology → Pathology dept: <b>${fmt(s.byRoute.PA_DEPT)}</b>${s.byRoute.NONE ? ` · no route (old file layout): <b>${fmt(s.byRoute.NONE)}</b>` : ''}</div>` : ''}
            ${s.noVisitDept ? `<div class="text-xs text-amber-700 mt-1">${fmt(s.noVisitDept)} lab visits have a blank Department(VisitDoctor); they are treated as inpatient (matched against any department with service type Lab).</div>` : ''}
            ${s.issues.length ? `<div class="text-xs text-amber-700 mt-2">${s.issues.slice(0, 5).map(esc).join('<br>')}</div>` : ''}
            <div class="mt-4 flex gap-2">
                <button class="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50" onclick="_ingCommit()" ${_busy ? 'disabled' : ''}>${_busy ? 'Saving…' : 'Save to database'}</button>
                <button class="px-4 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingCancel()">Cancel</button>
            </div>`;
        } else if (_parsed && _parsed.pending) {
            preview = `<div class="text-sm text-gray-600 mt-4">Choose the pharmacy above to see the preview.</div>`;
        }
        return `<div class="bg-white rounded-xl shadow p-5">
            <div class="flex gap-2 flex-wrap">${tabs}</div>
            <p class="text-xs text-gray-500 mt-2">Uploading the same period again is safe: existing rows are updated, not duplicated, and patient links are kept.</p>
            ${phSel}${drop}${_busy && !_summary ? '<div class="text-sm text-gray-500 mt-3">Reading file…</div>' : ''}${preview}</div>`;
    }

    const REASONS = {
        no_national_id: ['No national ID in the file', 'text-red-700'],
        multiple_national_ids: ['Several national IDs under this code', 'text-red-700'],
        nid_not_in_patients: ['ID not in patients: add the patient or fix the ID', 'text-amber-700'],
        pending_relink: ['ID matches a patient: press Re-link all', 'text-emerald-700'],
    };
    let _revFilter = 'ALL';
    window._ingRevFilter = function (v) { _revFilter = v; render(); };
    window._ingRevExport = function () {
        const rows = (_unlinked || []).filter(u => _revFilter === 'ALL' || u.reason === _revFilter).map(u => ({
            System: u.source, Code: u.code, Name: u.patient_name || '', 'National ID in file': u.national_id || '',
            Rows: u.n_rows, 'Value EGP': u.total_value ?? '', 'First seen': (u.first_seen || '').slice(0, 10),
            'Last seen': (u.last_seen || '').slice(0, 10), Reason: (REASONS[u.reason] || [u.reason])[0],
            'Patient with that ID': u.cand_name || ''
        }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Review');
        XLSX.writeFile(wb, 'ids_to_review.xlsx');
    };
    function unlinkedView() {
        if (!_unlinked) return `<div class="bg-white rounded-xl shadow p-5 text-sm text-gray-500">Loading…</div>`;
        const SYS = { GLAB: 'Lab + Pathology (G-Lab)', RIS: 'Scan (RIS)', BCONNECT: 'Pharmacy (B-Connect)' };
        const list = _unlinked.filter(u => _revFilter === 'ALL' || u.reason === _revFilter);
        const rowHtml = (u) => { const i = _unlinked.indexOf(u); const rs = REASONS[u.reason] || [u.reason, ''];
            return `<tr class="border-t">
            <td class="px-2 py-1.5">${esc(u.patient_name || '—')}<div class="text-xs text-gray-400">code ${esc(u.code)}</div></td>
            <td class="px-2 py-1.5 text-xs">${esc(u.national_id || '—')}</td>
            <td class="px-2 py-1.5 text-xs ${rs[1]}">${esc(rs[0])}${u.cand_name ? `<div class="text-gray-500">Patient with this ID: ${esc(u.cand_name)}</div>` : ''}</td>
            <td class="px-2 py-1.5 text-center">${fmt(u.n_rows)}</td>
            <td class="px-2 py-1.5 text-right">${u.total_value != null ? fmt(u.total_value) : ''}</td>
            <td class="px-2 py-1.5"><input id="ingNid${i}" class="border rounded px-2 py-1 text-xs w-40" placeholder="Correct national ID"> <button class="px-2 py-1 rounded bg-indigo-600 text-white text-xs" onclick="_ingLink(${i})" ${canWrite() ? '' : 'disabled'}>Link</button></td></tr>`; };
        const block = (s) => { const rows = list.filter(u => u.source === s);
            return `<div class="mb-6"><div class="font-semibold mb-2">${SYS[s]} <span class="text-gray-400 font-normal">· ${fmt(rows.length)} codes</span></div>
            ${rows.length ? `<div class="overflow-x-auto"><table class="w-full text-sm"><thead class="text-xs text-gray-500 text-left"><tr><th class="px-2 py-1">Patient (as in file)</th><th class="px-2 py-1">National ID in file</th><th class="px-2 py-1">Why it waits</th><th class="px-2 py-1 text-center">Rows</th><th class="px-2 py-1 text-right">EGP</th><th class="px-2 py-1">Link by national ID</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table></div>` : '<div class="text-sm text-emerald-700">Nothing to review.</div>'}</div>`; };
        const opt = (v, l) => `<option value="${v}" ${_revFilter === v ? 'selected' : ''}>${l}</option>`;
        return `<div class="bg-white rounded-xl shadow p-5">
            <div class="flex items-start justify-between mb-3 gap-3 flex-wrap"><div class="text-sm text-gray-600 max-w-2xl">Codes are linked automatically only when the national ID in the file is identical to a patient's. Everything else waits here. Add the missing patient or correct the typo in the patients table, then press <b>Re-link all</b>; or type the correct national ID of an existing patient and press Link.</div>
            <div class="flex gap-2 items-center"><select class="border rounded px-2 py-1.5 text-sm" onchange="_ingRevFilter(this.value)">${opt('ALL', 'All reasons')}${Object.keys(REASONS).map(k => opt(k, REASONS[k][0])).join('')}</select>
            <button class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingRevExport()">Download Excel</button>
            <button class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingRelink()" ${_busy || !canWrite() ? 'disabled' : ''}>Re-link all</button></div></div>
            ${block('BCONNECT')}${block('GLAB')}${block('RIS')}</div>`;
    }

    function historyView() {
        if (!_batches) return `<div class="bg-white rounded-xl shadow p-5 text-sm text-gray-500">Loading…</div>`;
        return `<div class="bg-white rounded-xl shadow p-5 overflow-x-auto"><table class="w-full text-sm"><thead class="text-xs text-gray-500 text-left"><tr><th class="px-2 py-1">Uploaded</th><th class="px-2 py-1">Source</th><th class="px-2 py-1">File</th><th class="px-2 py-1">Period</th><th class="px-2 py-1 text-right">Rows</th><th class="px-2 py-1 text-right">Unlinked</th><th class="px-2 py-1 text-right">EGP</th></tr></thead><tbody>
            ${_batches.map(b => `<tr class="border-t"><td class="px-2 py-1.5">${esc((b.uploaded_at || '').slice(0, 16).replace('T', ' '))}</td><td class="px-2 py-1.5">${esc(b.source)}${b.pharmacy ? ' · ' + esc(b.pharmacy) : ''}</td><td class="px-2 py-1.5">${esc(b.file_name)}</td><td class="px-2 py-1.5">${esc(b.period_from || '')} → ${esc(b.period_to || '')}</td><td class="px-2 py-1.5 text-right">${fmt(b.rows_in_file)}</td><td class="px-2 py-1.5 text-right">${b.rows_unlinked == null ? '' : fmt(b.rows_unlinked)}</td><td class="px-2 py-1.5 text-right">${b.total_value != null ? fmt(b.total_value) : ''}</td></tr>`).join('') || '<tr><td class="px-2 py-3 text-gray-500" colspan="7">No uploads yet.</td></tr>'}
            </tbody></table></div>`;
    }

    function pricesView() {
        return `<div class="bg-white rounded-xl shadow p-5">
            ${banner(_priceMsg)}
            <p class="text-sm text-gray-600">Every lab test, pathology test and scan service that appears in an upload is added to the catalog automatically. Download the sheet, fill in one price per financial category, and upload it back. Columns are matched by the exact category name in your financial categories table.</p>
            <div class="mt-3 flex gap-3 items-center flex-wrap">
                <button class="px-3 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingPriceTemplate()">Download price sheet</button>
                <input type="file" accept=".xlsx" class="text-sm" onchange="_ingPriceFile(this.files[0]); this.value=''" ${_busy ? 'disabled' : ''}>
            </div></div>`;
    }

    function render() {
        const el = document.getElementById('dataIngestSection'); if (!el) return;
        const tab = (k, l) => `<button class="px-3 py-2 text-sm border-b-2 ${_tab === k ? 'border-indigo-600 text-indigo-700 font-semibold' : 'border-transparent text-gray-500'}" onclick="_ingTab('${k}')">${l}</button>`;
        const body = _tab === 'upload' ? uploadView() : _tab === 'unlinked' ? unlinkedView() : _tab === 'history' ? historyView() : pricesView();
        el.innerHTML = `<div dir="ltr" class="max-w-6xl mx-auto">
            <div class="mb-3"><div class="text-lg font-bold">Department data uploads</div>
            <div class="text-sm text-gray-500">Lab and pathology, scan and pharmacy files go into the database here, linked to patients by ID.</div></div>
            ${canWrite() ? '' : '<div class="rounded-lg px-4 py-3 text-sm mb-4 bg-amber-50 text-amber-800 border border-amber-200">You can view this page, but only admin, manager or owner can upload.</div>'}
            <div class="flex gap-1 border-b mb-4">${tab('upload', 'Upload')}${tab('unlinked', 'Review')}${tab('history', 'History')}${tab('prices', 'Price lists')}</div>
            ${_tab !== 'prices' ? banner(_msg) : ''}${body}</div>`;
    }

    window.loadDataIngest = async function () { render(); };
    window.dataIngestReady = true;
    window.DataIngest = { _t: { toTs, cleanNid, splitTests, parseLab, parseRis, parsePharmacy, summarize, labRoute, sniffSource } };
    console.log('✅ data-ingest.js loaded');
})();
