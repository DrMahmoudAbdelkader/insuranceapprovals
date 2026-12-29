/**
 * data-ingest.js — Departments data upload (Lab + Pathology, Scan/RIS, Pharmacy bills)
 * ─────────────────────────────────────────────────────────────────────────────
 * Stop-gap until the repo extraction scripts exist, and permanent for pharmacy
 * dispensing (no automatic extraction yet). Requires ingest_schema.sql and 03_patient_identifiers.sql.
 *
 * REVIEW TAB → BULK LINK: upload any workbook with a Code column plus a National ID and/or Patient ID column
 *   (sheet name or a System column says RIS / GLAB / BCONNECT). Every row is checked against the patients table
 *   first; nothing is saved until the check is confirmed. Results are downloadable.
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
 *                        EMERGENCY (Dec 2026): lab rows whose Department(VisitDoctor) is "Emergency" are saved like every other
 *                        lab row (visit_dept = 'Emergency'). They are judged by their OWN check, ELAB "معمل الطوارئ", against revenue
 *                        saved under the Emergency department (id 7) with service type "lab investigation" (service_types id 2).
 *                        Their stored match_route is unchanged (ANY_DEPT_LAB); the engine reads visit_dept, not the route.
 *                        The older Lab_Visits layout (no visit dept) is still read; its
 *                        match_route stays empty so the engine keeps its old behaviour.
 *   RIS_Orders_*.xlsx  → ris_order_lines (one row per ordered service). Scan revenue is
 *                        matched in the engine against the SCAN department plus any other
 *                        department whose service type is SCAN (no per-row route needed).
 *   Sales Bills *.xlsx → pharmacy_bills (one row per bill). Two layouts are read:
 *   (or out_/chemo_)     • the new store export: title row, then Arabic headers
 *                          (الكود = patient code, التاريخ, ق.الصافى = net value, ع.أصناف);
 *                        • the older B-Connect layout (id, date, total_Bll_Value ...).
 *                        The pharmacy is CHOSEN BY YOU in the dropdown (pre-selected from
 *                        the file name / store name in the title, never trusted blindly).
 *
 *   PHARMACY STORE EXPORT (.xls straight from the system): the export writes every Arabic letter as "?",
 *   so headers and the title carry no text. The file is then read BY COLUMN POSITION (0 bill no, 2 patient
 *   code, 3 name, 4 date, 5 items, 9 net value). Names that are only "?" are stored empty.
 *   PATIENT CODE → NATIONAL ID: the store export has no national ID. Load a code→national ID workbook
 *   (any sheet with a code column and a national ID column; kept in this browser for next time). Each bill
 *   takes the ID of its code. A code that is itself a 14-digit national ID is used as is. Codes with no ID
 *   are counted in the preview and downloadable as a sheet to fill in and load back.
 *   Bills with net value 0 are refunds: ignored (listed in the rejected-rows download, never saved).
 *   RIS: Patient Code may be blank (portal conversion): the EMR number (EMR-0000xxxx) from Comments is used.
 *
 * ═══ NEW SCAN DESIGN (Dec 2026) — the RIS is no longer used. Scan data comes from the HIS RADIOLOGY WORKLIST export
 *   (radiology-worklist-*.xlsx: Department | MRN | Patient | Order Type | Service / Description | Status | Approval | Order Number |
 *   HL7 Status | Report Ready | Ordered At (UTC) | Wing | Requested By | ...). One row = one ordered scan service, matched by the
 *   EMR number (MRN, EMR-00015861), never by a RIS id.
 *     order_id   = WL|<MRN>|<Ordered At UTC>   (Order Number is NOT in the key: it only appears after the order progresses,
 *                                                so using it would re-insert rows saved earlier)
 *     order_ts   = Ordered At converted to Cairo wall-clock time
 *     status     = Ordered / InProgress / Completed / Cancelled → wl_status, and status_code 1 / 5 / 10 / 20 so the engine's
 *                  ris_done_statuses = [10,15] (Completed) and the cancelled test (20) keep working unchanged
 *     national id = EMR code → patient_emr_codes (view v_emr_nid_map), filled by the PATIENTS EMR upload below
 *   THE WORKLIST IS A SNAPSHOT: orders keep changing status. Re-uploading is safe: new orders are added, orders already saved
 *   are not duplicated, and their status / approval / report-ready are REFRESHED (ris_worklist_refresh).
 *   PATIENTS EMR FILE (patients-*.xlsx from the HIS: MRN | Old MRN | Name | National ID | Passport Number | Simulation/Test ...):
 *   MRN → patient through the national id (or passport when there is no national id). One patient may own several EMR numbers.
 *   Dry-run first (nothing written), then saved with emr_apply_patients_export(); scan rows saved earlier that had no national
 *   id get it and are re-linked. Needs 02_emr_scan_mapping.sql.
 *
 * SECOND SCAN FORMAT, accepted beside the worklist: PORTAL RESULTS (radiology-portal-results-*.xlsx, "Patient results release → Radiology" export of the new HIS):
 *   Ready (UTC) | Patient | File number (EMR code) | Visit | Test | Type | On portal | ...
 *   Read as RIS rows (source RIS, so the leakage engine needs no change): order_id = HIS|visit|ready, order date = Ready in
 *   Cairo time, modality derived from the test name. The national ID comes from the EMR code through the
 *   "H.I.S -APEXIS- System IDS" table (his_apexis_system_ids → patients.national_id), then the loaded patients file; rows are
 *   then linked to the patient by ext_autolink exactly like every other RIS row. Service names the catalog has never seen are
 *   counted and downloadable before saving; they are added to the catalog on save and priced in "Price lists".
 *   A row with a Ready time has a result, so it is saved as COMPLETED (status_code 10) and the engine judges it like a
 *   completed worklist scan. Rows saved earlier without a status are completed by uploading the file again.
 *   The file has no order time, so its scan date is the Ready date.
 *   SAME SCAN IN BOTH FORMATS is saved once: same EMR number + same service, ready 0..14 days after ordered, one to one.
 *   The row saved first is kept; a saved worklist order that the portal file shows as ready is marked Completed.
 *
 * DUPLICATES ARE REJECTED, NOT UPDATED. For every source a row is a duplicate when it is
 * already in the file OR already in the database:
 *   pharmacy   patient code + bill date/time + net value (+ the pharmacy)
 *   lab        request id            (one visit per request)
 *   scan       order id + service
 * Rows repeated inside the file are removed, rows already saved are rejected, and only the
 * rest is appended. The preview shows all three numbers before anything is written, and the
 * rejected rows can be downloaded. Existing rows are never touched, so patient links made
 * earlier survive. (Because they are not updated, a status that changes later, e.g. a scan
 * order cancelled after it was first uploaded, is NOT refreshed by a re-upload.)
 *
 * DATES are kept as wall-clock text (YYYY-MM-DDTHH:mm:ss), exactly as Excel shows
 * them, and stored in `timestamp` columns (no time zone). Workbooks are read with
 * cellDates:false and the Excel serial number is converted by arithmetic, so the
 * result does not depend on the time zone of the PC doing the upload (tested in
 * Cairo, UTC and Los Angeles).
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const CHUNK = 500;
    const ALLOWED_ROLES = ['admin', 'manager', 'owner'];

    const PHARMACIES = [
        { key: 'OUTPATIENT', label: 'Outpatient pharmacy · صيدلية الخارجي', hint: /outpatient|خارجي|(^|[^a-z])out([^a-z]|$)/i },
        { key: 'DAYCARE',    label: 'Daycare pharmacy · صيدلية الداي كير',  hint: /daycare|day-care|داي|chemo|كيمو/i },
        { key: 'INPATIENT',  label: 'Inpatient pharmacy · صيدلية الداخلي',  hint: /inpatient|داخلي/i },
    ];
    const LAB_DEPT = { 'lab': 'LAB', 'laboratory': 'LAB', 'pathology lab': 'PA', 'pathology': 'PA' };   // the G-Lab analysis export writes "Laboratory"
    // Visit departments whose lab revenue is saved directly under the Lab department.
    // Every other visit department is inpatient: its lab revenue can sit under any
    // department with service type LAB. Compared case-insensitively, spaces collapsed.
    const LAB_DIRECT_VISIT_DEPTS = new Set(['out', 'out patient', 'outpatient', 'oncology', 'day care', 'daycare']);
    // Visit departments judged by the separate Emergency lab check (ELAB). Keep in step with the database setting
    // leakage_settings.emerg_visit_dept_names (default ["emergency"]).
    const EMERGENCY_VISIT_DEPTS = new Set(['emergency']);
    const isEmergencyVisit = (v) => v.service_dept === 'LAB' && EMERGENCY_VISIT_DEPTS.has(normDept(v.visit_dept));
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

    // Lower-case, Arabic letter variants folded, spaces / _ / - / . dropped: 'ق.الصافى' and 'ق.الصافي' match.
    function normHeader(h) {
        return String(h || '').trim().toLowerCase()
            .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ـ/g, '')
            .replace(/[\s_\/\-.]+/g, '');
    }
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
        const visits = [], tests = [], seen = new Map(), seenTest = new Set(), issues = [], unknownDept = {};
        let skipped = 0, noVisitDept = 0, hasVisitDeptCol = false;
        for (const r of rows) {
            const id = toNum(pick(r, ['Request ID', 'RequestID']));
            // New G-Lab analysis file: RegistrationTime (+ Lab_Test_Date as fallback). Old file: Request Date.
            const ts = toTs(pick(r, ['RegistrationTime', 'Request Date', 'RequestDate'])) || toTs(pick(r, ['Lab_Test_Date']));
            const deptRaw = clean(pick(r, ['Lab Department (Lab/Pathology)', 'Department']));
            const dept = LAB_DEPT[deptRaw.toLowerCase()];
            const code = clean(pick(r, ['Patient ID', 'PatientID']));
            if (id == null || !ts || !code) { skipped++; continue; }
            if (!dept) { const k = deptRaw || '(blank)'; unknownDept[k] = (unknownDept[k] || 0) + 1; continue; }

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
        return { visits, tests, skipped, issues, noVisitDept, hasVisitDeptCol, unknownDept };
    }

    // ── HIS (ApexisEMR) scan results ─────────────────────────────────────────
    // The HIS "Patient results release → Radiology" export has: Ready (UTC) | Patient | File number (EMR code) |
    // Visit | Test | Type | On portal | ... It has no order id, no national ID and no modality, so:
    //   order_id   = HIS|<visit>|<ready UTC>   (unless the file has an Order ID column)
    //   order_ts   = Ready converted to Cairo wall-clock time (Intl, so the PC's time zone never matters)
    //   national ID = looked up from the EMR code in the "H.I.S -APEXIS- System IDS" table / loaded patients file
    //   modality   = derived from the service name (same keyword rules as Extract_HIS_Radiology_Scans.py)
    const HIS_MODALITY_RULES = [
        [/breast.*(ultra|sono)|(ultra|sono).*breast|سونار.*(ثدي|الثدي)|موجات.*ثدى/, 'US-Breast-GRI'],
        [/mamm?o|ماموجراف/, 'Mammo-GRI'],
        [/\bct\b|computed|مقطعي/, 'CT-GRI'],
        [/\bmri\b|\bmra\b|\bmr\b|رنين/, 'MRI-GRI'],
        [/echo|ايكو|إيكو/, 'Echo-GRI'],
        [/ultra\s*sound|sonar|\busg?\b|^usk|doppler|دوبلر|سونار|موجات/, 'US-GRI'],
        [/x-?ray|radiograph|chest pa|اشعه عاديه|أشعة عادية/, 'XRAY-GRI'],
    ];
    function deriveModality(service) { const s = String(service || '').toLowerCase(); const m = HIS_MODALITY_RULES.find(([re]) => re.test(s)); return m ? m[1] : null; }
    /** "2026-11-30 14:10 UTC" → "2026-11-30T14:10:00Z" (the HIS always shows UTC), or null. */
    function readyUtcIso(v) {
        const m = String(v ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
        return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}Z` : null;
    }
    const _cairoFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    function cairoTs(iso) {
        if (!iso) return null;
        const p = {}; _cairoFmt.formatToParts(new Date(iso)).forEach(x => { p[x.type] = x.value; });
        return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
    }

    // ── HIS radiology WORKLIST (new scan design) ─────────────────────────────
    const WL_STATUS_CODE = { ordered: 1, inprogress: 5, completed: 10, cancelled: 20 };   // 10 = done (ris_done_statuses), 20 = cancelled
    const WL_STATUS_NAME = { ordered: 'Ordered', inprogress: 'InProgress', completed: 'Completed', cancelled: 'Cancelled' };
    function isWorklist(rows) {
        const h = new Set(Object.keys(rows[0] || {}).map(normHeader));
        return h.has('mrn') && h.has('servicedescription') && h.has('orderedat');
    }
    function parseWorklist(rows, codeMap) {
        const lines = [], seen = new Set(), dupRows = [], missing = new Map(), issues = [], byStatus = {}, byDept = {};
        let skipped = 0, dupInFile = 0, viaMap = 0, badStatus = 0;
        for (const r of rows) {
            const code = clean(pick(r, ['MRN'])).toUpperCase();
            const service = clean(pick(r, ['Service / Description', 'Service']));
            const iso = readyUtcIso(pick(r, ['Ordered At']));
            const ts = cairoTs(iso);
            if (!code || !service || !iso || !ts) { skipped++; continue; }
            const orderId = `WL|${code}|${iso}`;
            const pname = clean(pick(r, ['Patient'])) || null;
            const key = orderId + '|' + service;
            if (seen.has(key)) { dupInFile++; dupRows.push({ order_id: orderId, service, ris_patient_code: code, patient_name: pname, order_ts: ts }); continue; }
            seen.add(key);
            const stRaw = clean(pick(r, ['Status'])), stKey = stRaw.toLowerCase().replace(/[\s_-]/g, '');
            const statusCode = WL_STATUS_CODE[stKey] ?? null;
            if (statusCode == null) { badStatus++; if (issues.length < 5) issues.push(`Unknown status \"${stRaw}\" (${code}, ${service}); saved without a status code`); }
            const wlStatus = WL_STATUS_NAME[stKey] || stRaw || null;
            byStatus[wlStatus || '—'] = (byStatus[wlStatus || '—'] || 0) + 1;
            const dept = clean(pick(r, ['Department'])) || null; byDept[dept || '—'] = (byDept[dept || '—'] || 0) + 1;
            let nid = null;
            if (codeMap && codeMap.has(code)) { nid = codeMap.get(code); viaMap++; }
            if (!nid) {
                const m = missing.get(code) || { code, name: pname || '', bills: 0, value: 0, first: ts, last: ts };
                m.bills++; if (ts < m.first) m.first = ts; if (ts > m.last) m.last = ts;
                missing.set(code, m);
            }
            const rr = clean(pick(r, ['Report Ready']));
            lines.push({
                order_id: orderId, service, order_code: clean(pick(r, ['Order Number'])) || null,
                order_ts: ts, ris_patient_code: code, patient_name: pname,
                national_id_raw: nid, identity_type: nid && !/^\d{14}$/.test(nid) ? 'PASSPORT' : 'NID',
                status_code: statusCode, modality: deriveModality(service),
                referring_physician: clean(pick(r, ['Requested By'])) || null,
                order_number: clean(pick(r, ['Order Number'])) || null,
                wl_status: wlStatus, wl_approval: clean(pick(r, ['Approval'])) || null,
                report_ready: /^ready$/i.test(rr) || /^(yes|true)$/i.test(rr),
                department: dept, requested_by: clean(pick(r, ['Requested By'])) || null,
            });
        }
        return { kind: 'WL', lines, skipped, dupInFile, dupRows, viaMap, portalRows: lines.length, issues, byStatus, byDept, badStatus,
                 missing: [...missing.values()].sort((a, b) => b.bills - a.bills) };
    }

    // ── Patients EMR export (MRN → national id / passport) ───────────────────
    function parseEmrPatients(rows) {
        const out = [], seen = new Set(), dupRows = []; let skipped = 0, noId = 0, tests = 0, viaPassport = 0, inactive = 0; const dates = [];
        for (const r of rows) {
            const emr = clean(pick(r, ['MRN', 'EMR', 'EMR Code'])).toUpperCase();
            if (!emr) { skipped++; continue; }
            if (seen.has(emr)) { dupRows.push({ emr }); continue; }
            seen.add(emr);
            let nid = cleanNid(pick(r, ['National ID', 'National ID Number']));
            if (!nid) { const pp = cleanNid(pick(r, ['Passport Number', 'Passport'])); if (pp) { nid = pp; viaPassport++; } }
            const isTest = yes(pick(r, ['Simulation/Test', 'Simulation Test']));
            if (isTest) tests++; else if (!nid) noId++;
            if (/^no$/i.test(clean(pick(r, ['Active'])))) inactive++;
            const reg = toTs(pick(r, ['Registered'])); if (reg) dates.push(reg.slice(0, 10));
            out.push({ emr, nid, old_mrn: clean(pick(r, ['Old MRN'])) || null,
                       name: clean(pick(r, ['Name (AR)', 'Name (EN)', 'Name'])) || null, is_test: isTest });
        }
        dates.sort();
        return { kind: 'EMR', emrRows: out, skipped, dupInFile: dupRows.length, dupRows, noId, tests, viaPassport, inactive, from: dates[0] || null, to: dates[dates.length - 1] || null };
    }

    function parseRis(rows, codeMap) {
        const lines = [], seen = new Set(), dupRows = [], missing = new Map(); let skipped = 0, dupInFile = 0, viaMap = 0, portalRows = 0, notImaging = 0;
        for (const r of rows) {
            const isPortal = pick(r, ['Ready']) !== undefined && pick(r, ['File number', 'FileNumber']) !== undefined;
            const type = isPortal ? clean(pick(r, ['Type'])) : '';
            if (type && !/^(imaging|radiology)$/i.test(type)) { skipped++; notImaging++; continue; }
            const visitNo = isPortal ? clean(pick(r, ['Visit'])) : '';
            const readyIso = isPortal ? readyUtcIso(pick(r, ['Ready'])) : null;
            let orderId = clean(pick(r, ['Order ID', 'OrderID']));
            if (isPortal && !orderId && visitNo && readyIso) orderId = `HIS|${visitNo}|${readyIso}`;
            const service = clean(pick(r, ['Service', 'Test']));
            const ts = isPortal ? cairoTs(readyIso) : toTs(pick(r, ['Order Date', 'OrderDate']));
            let code = clean(pick(r, ['Patient Code', 'PatientCode', 'File number', 'FileNumber']));
            if (!code) {   // portal conversion has no RIS code: use the EMR number kept in Comments ("portal | EMR-00003862 | visit")
                const m = String(pick(r, ['Comments']) || '').match(/\bEMR-\d+\b/i);
                if (m) code = m[0].toUpperCase();
            }
            if (!orderId || !service || !ts || !code) { skipped++; continue; }
            const key = orderId + '|' + service;
            if (seen.has(key)) { dupInFile++; dupRows.push({ order_id: orderId, service, ris_patient_code: code, patient_name: clean(pick(r, ['Patient Name', 'Patient'])) || null, order_ts: ts }); continue; }
            seen.add(key);
            const idType = clean(pick(r, ['Identity Type']));
            const pname = clean(pick(r, ['Patient Name', 'Patient'])) || null;
            // National ID: the file's own column, else the EMR-code → national ID map (HIS table / loaded patients file).
            let nid = cleanNid(pick(r, ['National ID Number', 'National ID']));
            if (!nid && codeMap && codeMap.has(code)) { nid = codeMap.get(code); viaMap++; }
            if (!nid) {
                const m = missing.get(code) || { code, name: pname || '', bills: 0, value: 0, first: ts, last: ts };
                m.bills++; if (ts < m.first) m.first = ts; if (ts > m.last) m.last = ts;
                missing.set(code, m);
            }
            if (isPortal) portalRows++;
            lines.push({
                order_id: orderId, service, order_code: clean(pick(r, ['Order Code'])) || visitNo || null,
                order_ts: ts, ris_patient_code: code,
                patient_name: pname,
                national_id_raw: nid,
                identity_type: /باسبورد|passport/i.test(idType) ? 'PASSPORT' : 'NID',
                patient_class: toNum(pick(r, ['Patient Class'])),
                status_code: isPortal ? WL_STATUS_CODE.completed : toNum(pick(r, ['Status'])),
                ...(isPortal ? { wl_status: WL_STATUS_NAME.completed, report_ready: true } : {}),
                modality: clean(pick(r, ['Modality'])) || (isPortal ? deriveModality(service) : null),
                payer: clean(pick(r, ['Provider / Payer', 'Provider Payer'])) || null,
                performing_physician: clean(pick(r, ['Performing Physician'])) || null,
                referring_physician: clean(pick(r, ['Referring Physician'])) || null,
                fully_paid: yes(pick(r, ['Fully Paid'])),
                remaining_amount: toNum(pick(r, ['Remaining Amount'])),
                payment_status: toNum(pick(r, ['Payment Status'])),
                cancellation_reason: clean(pick(r, ['Cancellation Reason'])) || null,
            });
        }
        const issues = notImaging ? [`${notImaging} rows whose Type is not Imaging were skipped`] : [];
        return { kind: portalRows ? 'PORTAL' : 'RIS', lines, skipped, dupInFile, dupRows, viaMap, portalRows, issues, missing: [...missing.values()].sort((a, b) => b.bills - a.bills) };
    }

    /**
     * Pharmacy bills. A bill = pharmacy + patient code + date/time + net value. Repeats of that
     * combination inside the file are removed (dupRows); bills with no patient code cannot be
     * linked to anyone, so they are not saved but are LISTED (noCodeRows) with their value.
     */
    /** Name from the export: the system writes Arabic as "?", so a name made only of ? . * is no name. */
    function cleanName(v) { const n = clean(v); return !n || /^[?\s.*]+$/.test(n) ? null : n; }

    /**
     * Finds an optional column by header name, else (store export saved with "?" headers) by its CONTENT.
     * Used for the STORE column (BCONN-CLI2, F1-PHARMACY3-DA ...) and the bill STATUS column, which were ignored before:
     * a file mixing stores was saved wholesale under the pharmacy picked in the dropdown.
     */
    function findOptCol(rows, nameRe, contentTest) {
        if (!rows.length) return null;
        const keys = Object.keys(rows[0]);
        const byName = keys.find(k => nameRe.test(normHeader(k)));
        if (byName) return byName;
        const sample = rows.slice(0, 300);
        return keys.find(k => /^__col\d+$/.test(k) && (() => {
            const vals = sample.map(r => r[k]).filter(v => typeof v === 'string' && v.trim() !== '');
            return vals.length >= sample.length * 0.8 && contentTest(vals, k);
        })()) || null;
    }
    const STORE_RE = /^(BCONN|F\d+-|CENTRAL|[A-Z0-9]+-(PHARM|CLI|DA|OP|IP))/i;

    function parsePharmacy(rows, pharmacy, title, codeMap) {
        const storeKey = findOptCol(rows, /^(store|storename|storecode|stock|المخزن|مخزن)$/, (vals) => vals.filter(v => STORE_RE.test(v.trim())).length >= vals.length * 0.8);
        const statusKey = findOptCol(rows, /^(status|billstatus|state|الحاله|الحالة|حاله)$/, (vals, k) => k !== storeKey && new Set(vals.map(v => v.trim())).size <= 8 && !vals.some(v => STORE_RE.test(v.trim())) && !vals.some(v => /^[?\s.*]+$/.test(v) === false && /\d{3,}/.test(v)));
        const stores = new Map(), statuses = new Map();
        const bills = [], seen = new Set(), dupRows = [], noCodeRows = [], zeroRows = [], missing = new Map();
        let viaMap = 0, viaCode = 0;
        let skipped = 0, noCode = 0, noCodeValue = 0, dupInFile = 0, dupInFileValue = 0;
        const labels = new Map();
        // "فواتير المبيعات من .. إلى .. لمخزن CENTRAL CHEMO" → "CENTRAL CHEMO"
        const titleLabel = /[A-Za-z\u0600-\u06FF]/.test(title || '') ? clean(title).replace(/^.*?لمخزن\s*/, '') : '';
        for (const r of rows) {
            const code = clean(pick(r, ['id', 'Patient_Code', 'PatientCode', 'الكود']));
            const ts = toTs(pick(r, ['date', 'التاريخ']));
            const rawV = pick(r, ['total_Bll_Value', 'total_Bill_Value', 'Total_Value', 'ق.الصافى', 'ق.بعد الخصم']);
            const value = (rawV === '' || rawV == null) ? null : toNum(rawV);
            if (!ts || value == null) { skipped++; continue; }
            const v2 = Math.round(value * 100) / 100;
            const items = toNum(pick(r, ['number_of_items_in_the_bill', 'ع.أصناف']));
            const storeVal = storeKey ? clean(r[storeKey]) : '';
            const statusVal = statusKey ? clean(r[statusKey]) : '';
            const label = storeVal || clean(pick(r, ['Pharamacy_Name', 'Pharmacy_Name'])) || titleLabel;
            if (storeVal) { const o = stores.get(storeVal) || { bills: 0, value: 0 }; o.bills++; o.value += v2; stores.set(storeVal, o); }
            if (statusVal) { const o = statuses.get(statusVal) || { bills: 0, value: 0 }; o.bills++; o.value += v2; statuses.set(statusVal, o); }
            const shaped = {
                patient_code: code, patient_name: cleanName(pick(r, ['name', 'العميل'])),
                bill_ts: ts, items: items ?? null, total_value: v2,
            };
            // Value 0 = a refunded / cancelled bill in the pharmacy system: never saved (checked before the code, so it is not counted as "no code").
            if (v2 === 0) { zeroRows.push(shaped); continue; }
            if (!code || /^0+$/.test(code)) { noCode++; noCodeValue += v2; noCodeRows.push({ ...shaped, patient_code: '' }); continue; }
            if (label) labels.set(label, (labels.get(label) || 0) + 1);
            const key = `${pharmacy}|${code}|${ts}|${v2.toFixed(2)}`;
            if (seen.has(key)) { dupInFile++; dupInFileValue += v2; dupRows.push(shaped); continue; }
            seen.add(key);
            const notes = pick(r, ['Notes', 'ملاحظات']);   // Excel turns notes like "13/9" into date serials: ignore those
            // National ID: the file's own column, else the code→ID workbook, else the code itself when it is a national ID.
            let nid = cleanNid(pick(r, ['National_ID_Number', 'National_ID']));
            // The pharmacy system writes truncated / corrupt IDs (e.g. 5311271): an all-digit ID that is not 14 digits is never trusted.
            if (nid && /^\d+$/.test(nid) && !/^[23]\d{13}$/.test(nid)) nid = null;
            if (!nid && codeMap && codeMap.has(code)) { nid = codeMap.get(code); viaMap++; }
            else if (!nid && /^[23]\d{13}$/.test(code)) { nid = code; viaCode++; }
            if (!nid) {
                const m = missing.get(code) || { code, name: shaped.patient_name || '', bills: 0, value: 0, first: ts, last: ts };
                m.bills++; m.value += v2; if (ts < m.first) m.first = ts; if (ts > m.last) m.last = ts;
                if (!m.name && shaped.patient_name) m.name = shaped.patient_name;
                missing.set(code, m);
            }
            bills.push({
                bill_key: key, pharmacy, patient_code: code,
                patient_name: shaped.patient_name,
                national_id_raw: nid,   // absent in the store export: filled from the code→ID workbook
                bill_ts: ts, items: shaped.items, total_value: v2,
                notes: typeof notes === 'number' ? null : (clean(notes) || null),
                file_pharmacy_label: label || null,
            });
        }
        const mapObj = (m) => Object.fromEntries([...m.entries()].sort((a, b) => b[1].bills - a[1].bills));
        return { stores: mapObj(stores), statuses: mapObj(statuses), storeKey, statusKey, bills, viaMap, viaCode, missing: [...missing.values()].sort((a, b) => b.value - a.value), skipped: skipped + noCode, noCode, noCodeValue, noCodeRows, zeroRows, dupInFile, dupInFileValue, dupRows, labels: Object.fromEntries(labels) };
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
            out.unknownDept = parsed.unknownDept || {};
            // Emergency lab visits: judged by the ELAB check, so they are taken out of the "inpatient / any department" count
            const em = parsed.visits.filter(isEmergencyVisit), emIds = new Set(em.map(v => v.request_id));
            out.emergency = { visits: em.length, tests: parsed.tests.filter(t => emIds.has(t.request_id)).length, noId: em.filter(v => !v.national_id_raw).length };
            out.byRoute.ANY_DEPT_LAB = Math.max(0, out.byRoute.ANY_DEPT_LAB - em.length);
        } else if (source === 'EMR') {
            out.rows = parsed.emrRows.length; out.detail = `${fmt(parsed.noId)} without national id / passport · ${fmt(parsed.tests)} test records`;
            out.noId = parsed.noId; out.emr = true;
            out.from = parsed.from; out.to = parsed.to; out.skipped = parsed.skipped; out.issues = []; out.dupInFile = parsed.dupInFile;
            return out;
        } else if (source === 'RIS') {
            out.wl = parsed.kind === 'WL'; out.byStatus = parsed.byStatus || null; out.byDept = parsed.byDept || null;
            parsed.lines.forEach(v => dates.push(dateOf(v.order_ts)));
            out.rows = parsed.lines.length;
            out.detail = `${fmt(new Set(parsed.lines.map(l => l.order_id)).size)} orders, ${parsed.lines.filter(l => l.status_code === 20).length} cancelled`;
            if (out.wl) out.byDept = parsed.byDept;
            out.noId = parsed.lines.filter(v => !v.national_id_raw).length;
            out.viaMap = parsed.viaMap || 0; out.portalRows = parsed.portalRows || 0;
            out.missingCodes = (parsed.missing || []).length;
        } else {
            parsed.bills.forEach(v => dates.push(dateOf(v.bill_ts)));
            out.rows = parsed.bills.length;
            out.total = parsed.bills.reduce((s, b) => s + b.total_value, 0);
            out.detail = `${fmt(new Set(parsed.bills.map(b => b.patient_code)).size)} patients`;
            out.noId = parsed.bills.filter(v => !v.national_id_raw).length;
            out.viaMap = parsed.viaMap || 0; out.viaCode = parsed.viaCode || 0;
            out.missingCodes = (parsed.missing || []).length;
            out.missingBills = out.noId; out.missingValue = (parsed.missing || []).reduce((t, m) => t + m.value, 0);
            out.labels = parsed.labels; out.stores = parsed.stores || {}; out.statuses = parsed.statuses || {};
            out.noCode = parsed.noCode || 0; out.noCodeValue = parsed.noCodeValue || 0;
            out.zeroRefunds = (parsed.zeroRows || []).length;
            out.dupValue = parsed.dupInFileValue || 0;
        }
        dates.sort();
        out.from = dates[0] || null; out.to = dates[dates.length - 1] || null;
        out.skipped = parsed.skipped || 0; out.issues = parsed.issues || [];
        out.dupInFile = parsed.dupInFile || 0;
        return out;
    }

    // ── State ───────────────────────────────────────────────────────────────
    let _tab = 'upload', _busy = false, _msg = null;
    let _source = 'LAB', _pharmacy = null, _pharmacyPicked = false, _fileName = '', _title = '', _parsed = null, _summary = null;
    const CODEMAP_KEY = 'ingest_code_map_v1';
    let _codeMap = loadCodeMap(), _codeMapInfo = null;
    let _namesPlan = null, _namesRun = null, _namesFrom = '2026-10-01', _namesAll = false;
    // A map kept in this browser can go stale and reintroduce wrong IDs: show when it was loaded.
    (function () { try { const m = JSON.parse(localStorage.getItem(CODEMAP_KEY + '_meta') || 'null'); if (m && _codeMap.size) _codeMapInfo = `Saved map: ${m.info}, loaded ${String(m.at).slice(0, 10)}. A map older than the latest pharmacy export can be wrong: reload it or clear it.`; } catch (e) { /* ignore */ } })();
    let _check = null, _chkTok = 0;     // result of the "already in the database?" check for the file in the preview
    let _unlinked = null, _batches = null, _cats = null, _priceMsg = null;
    let _missing = null, _missLoading = false, _missLimit = 100, _missFilter = { type: 'ALL', q: '', only: 'incomplete' }, _prices = null;

    // ── IO ──────────────────────────────────────────────────────────────────
    function readWorkbook(file) {
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = e => { try { resolve(XLSX.read(new Uint8Array(e.target.result), { type: 'array', cellDates: false })); } catch (x) { reject(x); } };
            fr.onerror = reject; fr.readAsArrayBuffer(file);
        });
    }

    // Headers any of the supported exports contain; used only to find the header row.
    const KNOWN_HEADERS = new Set(['Request ID', 'RequestID', 'Analysis Name', 'Analyses', 'RegistrationTime', 'Request Date',
        'Order ID', 'Service', 'Order Code', 'Patient Code', 'Patient ID', 'id', 'date', 'name', 'total_Bll_Value', 'total_Bill_Value',
        'الرقم', 'الكود', 'العميل', 'التاريخ', 'ق.الصافى', 'ق.الفاتورة', 'ع.أصناف',
        'Ready', 'File number', 'Visit', 'Test',
        'MRN', 'Old MRN', 'National ID', 'Service / Description', 'Ordered At'].map(normHeader));    // new HIS worklist + patients export    // HIS "Patient results release" export

    /**
     * First sheet → { rows: [{header: value}], title }. The header row is FOUND, not assumed to be
     * row 1: the store export has a title line ("فواتير المبيعات من … لمخزن …") above the headers.
     * Duplicate header names get _1, _2 (the export has two columns called "النوع").
     */
    /**
     * Native pharmacy store export (.xls): row 1 is a merged title, row 2 the headers (Arabic is lost and shows as "?"),
     * data starts at row 3. The file is read by POSITION, ignoring every other column:
     *   column C = patient (B-Connect) code · column E = date ("2026-11-01 10:35" text, or an Excel date number) · column J = net value.
     * Returns the index of the first data row, or -1 when the sheet does not look like this export.
     */
    function findStoreDataRow(grid) {
        const isNum = (v) => typeof v === 'number' ? Number.isFinite(v) : (typeof v === 'string' && /^-?[\d,]+(\.\d+)?$/.test(v.trim()));
        const isDate = (v) => typeof v === 'number' ? (v > 40000 && v < 80000) : (typeof v === 'string' && toTs(v) != null);
        for (let i = 1; i < Math.min(grid.length, 25); i++) {
            const r = grid[i];
            if (r && r.length > 9 && isDate(r[4]) && isNum(r[9])) return i;
        }
        return -1;
    }
    const STORE_POS = { 0: 'الرقم', 2: 'الكود', 3: 'العميل', 4: 'التاريخ', 5: 'ع.أصناف', 9: 'ق.الصافى' };
    function sheetRows(wb, name) {
        const grid = XLSX.utils.sheet_to_json(wb.Sheets[name || wb.SheetNames[0]], { header: 1, defval: '', raw: true });
        let hi = 0, best = 0;
        for (let i = 0; i < Math.min(grid.length, 15); i++) {
            const hits = grid[i].reduce((n, c) => n + (c !== '' && KNOWN_HEADERS.has(normHeader(c)) ? 1 : 0), 0);
            if (hits > best) { best = hits; hi = i; }
        }
        // Store export saved with "?" for every Arabic letter: no header text is left. Find the first data row
        // (date serial in column 5, number in column 10) and read the columns by position.
        let positional = false;
        if (best < 2) {
            const di = findStoreDataRow(grid);
            if (di > 0) { positional = true; hi = di - 1; }
        }
        let title = '';
        for (let i = 0; i < hi && !title; i++) title = clean((grid[i] || []).find(c => clean(c)));
        const seen = new Map();
        const head = (grid[hi] || []).map((c, i) => {
            const h = positional ? (STORE_POS[i] || `__col${i}`) : (clean(c) || `__col${i}`), n = seen.get(h) || 0; seen.set(h, n + 1);
            return n ? `${h}_${n}` : h;
        });
        const rows = [];
        for (let i = hi + 1; i < grid.length; i++) {
            const r = grid[i];
            if (!r || !r.some(c => c !== '')) continue;
            const o = {}; head.forEach((h, j) => { o[h] = r[j] === undefined ? '' : r[j]; });
            rows.push(o);
        }
        return { rows, title, positional };
    }

    function guessSource(name) {
        if (/^patients[-_ ]|patients_export|emr_patients/i.test(name)) return 'EMR';
        if (/^ris|ris_orders|radiology|worklist|portal-results|his_scan/i.test(name)) return 'RIS';
        if (/lab_visits|lab visits|glab|lab_analyses/i.test(name)) return 'LAB';
        if (/sales bills|daycare|outpatient|inpatient|pharm|صيدل|chemo|(^|[^a-z])out([^a-z]|$)/i.test(name)) return 'PHARM';
        return null;
    }
    /** Decide the source from the column headers, so a file dropped on the wrong tab is still read correctly. */
    function sniffSource(rows) {
        const h = new Set(Object.keys(rows[0] || {}).map(normHeader));
        if (h.has('mrn') && (h.has('oldmrn') || h.has('nationalid') || h.has('passportnumber')) && !h.has('servicedescription')) return 'EMR';
        if (h.has('mrn') && h.has('servicedescription')) return 'RIS';     // HIS radiology worklist
        if (h.has('analysisname') || h.has('requestid')) return 'LAB';
        if ((h.has('orderid') && h.has('service')) || (h.has('filenumber') && h.has('ready') && h.has('test'))) return 'RIS';
        if (h.has('totalbllvalue') || h.has('totalbillvalue') || (h.has('الكود') && h.has('قالصافي'))) return 'PHARM';
        return null;
    }
    function guessPharmacy(name) { const p = PHARMACIES.find(p => p.hint.test(name || '')); return p ? p.key : null; }

    async function onFile(file) {
        if (!file) return;
        _msg = null; _parsed = null; _summary = null; _check = null; _busy = true; _fileName = file.name; render();
        try {
            const wb = await readWorkbook(file);
            const { rows, title } = sheetRows(wb);
            _title = title;
            const g = sniffSource(rows) || guessSource(file.name);
            if (g) _source = g;
            // Re-guess for EVERY pharmacy file: a choice left over from the previous file must never
            // silently apply to the next one (out_ and chemo_ files are uploaded back to back).
            if (_source === 'PHARM' && !_pharmacyPicked) _pharmacy = guessPharmacy(file.name) || guessPharmacy(title) || null;
            _pharmacyPicked = false;
            if (_source === 'LAB') _parsed = parseLab(rows);
            else if (_source === 'EMR') { _parsed = parseEmrPatients(rows); _parsed._rows = rows; }
            else if (_source === 'RIS') { await ensureHisMap(true); _parsed = isWorklist(rows) ? parseWorklist(rows, scanCodeMap()) : parseRis(rows, scanCodeMap()); _parsed._rows = rows; }
            else { _parsed = _pharmacy ? parsePharmacy(rows, _pharmacy, title, _codeMap) : { pending: true }; _parsed._rows = rows; }
            if (!_parsed.pending) _summary = summarize(_source, _parsed);
        } catch (e) { _msg = { type: 'error', text: 'Could not read the file: ' + (e.message || e) }; }
        _busy = false; render();
        if (_summary) await dbCheck();
    }

    // ── EMR code → national ID for HIS scan files ─────────────────────────────
    // Master list: the "H.I.S -APEXIS- System IDS" table (his_apexis_system_ids: EMR code → patients.id). The loaded
    // patients file (same box as the pharmacy codes) fills in whatever the table does not know yet.
    let _hisMap = null, _hisMapInfo = '';
    async function ensureHisMap(force) {
        if (_hisMap && !force) return;
        _hisMap = new Map();
        try {
            // New design: patient_emr_codes (view v_emr_nid_map), filled by the Patients EMR upload.
            const rows = await fetchAll('v_emr_nid_map?select=emr_code,national_id&order=emr_code.asc');
            rows.forEach(r => { const n = cleanNid(r.national_id); if (n && r.emr_code) _hisMap.set(clean(r.emr_code).toUpperCase(), n); });
            _hisMapInfo = `${fmt(_hisMap.size)} EMR numbers are known (patient_emr_codes).`;
        } catch (e) {
            const d = e.response && e.response.data;
            _hisMapInfo = `The EMR mapping view v_emr_nid_map could not be read (${(d && (d.message || d.hint)) || e.message}). Run 02_emr_scan_mapping.sql, then reload.`;
        }
    }
    // Scan rows take the national id ONLY from the saved EMR mapping (never from the pharmacy code map kept in the browser: it can be stale).
    function scanCodeMap() { return new Map(_hisMap || []); }

    function reparsePharmacy() {
        if (_source === 'RIS' && _parsed && _parsed._rows) {
            const rows = _parsed._rows;
            _parsed = isWorklist(rows) ? parseWorklist(rows, scanCodeMap()) : parseRis(rows, scanCodeMap()); _parsed._rows = rows;
            _summary = summarize('RIS', _parsed); _check = null; dbCheck();
            return;
        }
        if (_source !== 'PHARM' || !_parsed || !_parsed._rows || !_pharmacy) return;
        const rows = _parsed._rows;
        _parsed = parsePharmacy(rows, _pharmacy, _title, _codeMap); _parsed._rows = rows;
        _summary = summarize('PHARM', _parsed); _check = null;
        dbCheck();
    }

    // ── Pharmacy code → national ID workbook ─────────────────────────────────
    function loadCodeMap() {
        try { const a = JSON.parse(localStorage.getItem(CODEMAP_KEY) || '[]'); return new Map(a); } catch (e) { return new Map(); }
    }
    function saveCodeMap(info) { try { if (info) localStorage.setItem(CODEMAP_KEY + '_meta', JSON.stringify({ at: new Date().toISOString(), info })); localStorage.setItem(CODEMAP_KEY, JSON.stringify([...(_codeMap || new Map())])); } catch (e) { /* storage full or blocked: map lives for this session only */ } }
    const codeText = (v) => typeof v === 'number' ? String(Math.round(v)) : clean(v);
    /** Any sheet with a patient-code column and a national-ID column (found by header, else by content). */
    function parseCodeMap(wb) {
        const found = new Map(); let rowsRead = 0, conflicts = 0, noId = 0;
        for (const sn of wb.SheetNames) {
            const grid = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: true });
            if (grid.length < 2) continue;
            const head = (grid[0] || []).map(normHeader);
            let ni = head.findIndex(h => /^(nationalid|nationalidnumber|nationalidno|nid|الرقمالقومي|رقمقومي|الرقمالقومى)$/.test(h));
            let ci = head.findIndex(h => /^(code|patientcode|pharmacycode|patientid|bconnectcode|bconnect|pharmacy|mrn|emrcode|emr|filenumber|الكود|كودالمريض|كود)$/.test(h));
            const body = grid.slice(1, 400), width = Math.max(...grid.slice(0, 50).map(r => r.length));
            if (ni < 0) {   // by content: the column where most filled cells are 14 digits
                let bestN = 0;
                for (let c = 0; c < width; c++) {
                    const vals = body.map(r => codeText(r[c])).filter(Boolean);
                    const n = vals.filter(v => /^\d{14}$/.test(v)).length;
                    if (vals.length && n / vals.length > 0.5 && n > bestN) { bestN = n; ni = c; }
                }
            }
            if (ni < 0) continue;
            if (ci < 0) ci = [...Array(width).keys()].find(c => c !== ni && body.some(r => codeText(r[c]))) ?? -1;
            if (ci < 0) continue;
            for (const r of grid.slice(1)) {
                const code = codeText(r[ci]); if (!code) continue;
                rowsRead++;
                const nid = cleanNid(r[ni]); if (!nid || (/^\d+$/.test(nid) && !/^[23]\d{13}$/.test(nid))) { noId++; continue; }
                if (found.has(code) && found.get(code) !== nid) { conflicts++; continue; }
                found.set(code, nid);
            }
        }
        return { map: found, rowsRead, conflicts, noId };
    }
    window._ingCodeMapFile = async function (file) {
        if (!file) return;
        try {
            const wb = await readWorkbook(file);
            const r = parseCodeMap(wb);
            if (!r.map.size) {
                const g0 = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
                if (findStoreDataRow(g0) > 0) {
                    // This is the pharmacy bills export, not a code → national ID file: read it as bills instead of failing.
                    _source = 'PHARM'; _tab = 'upload'; _pharmacyPicked = false;
                    await onFile(file);
                    if (!_msg) _msg = { type: 'ok', text: file.name + ' is a pharmacy bills export, not a code → national ID file, so it was read as bills (code from column C, date from E, value from J). Check the preview and save.' };
                    return render();
                }
            }
            if (!r.map.size) { _msg = { type: 'error', text: 'No code + national ID columns found in ' + file.name + '. The sheet needs one column with the pharmacy patient code and one with the national ID (header "Code" and "National ID" works best).' }; return render(); }
            // REPLACE, not merge: entries of an older (wrong) mapping must not survive a new load.
            let added = 0; r.map.forEach((v, k) => { if (_codeMap.get(k) !== v) added++; });
            _codeMap = new Map(r.map);
            saveCodeMap(file.name);
            _codeMapInfo = `${file.name}: ${fmt(r.map.size)} codes read, ${fmt(added)} new or changed.` + (r.conflicts ? ` ${fmt(r.conflicts)} codes had two different IDs (first kept).` : '') + (r.noId ? ` ${fmt(r.noId)} rows without ID ignored.` : '');
            _msg = null;
            reparsePharmacy();
        } catch (e) { _msg = { type: 'error', text: 'Could not read the mapping file: ' + (e.message || e) }; }
        render();
    };
    window._ingCodeMapClear = function () { _codeMap = new Map(); _codeMapInfo = null; try { localStorage.removeItem(CODEMAP_KEY + '_meta'); } catch (e) { /* ignore */ } saveCodeMap(); reparsePharmacy(); render(); };
    /**
     * Item-level dispensing export (Patient ID, National ID, Patient Name, Item, Quantity, Unit_Value, Date, Time, Pharmacy).
     * It carries the pharmacy system's own code → national ID + name for every patient, so it is the independent evidence
     * that tells a wrong saved link from a right one. Saved in pharmacy_code_reference (rpc lk_load_code_reference) and read by
     * the Leakage monitor's "ربط الأكواد" tab. It also refreshes the browser code map, replacing older IDs for the same codes.
     * It adds NO bills: the values in this file are item prices, not bills.
     */
    window._ingRefFile = async function (file) {
        if (!file || _busy) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can load this.' }; return render(); }
        _busy = true; _msg = { type: 'warn', text: 'Reading ' + file.name + '…' }; render();
        try {
            const wb = await readWorkbook(file);
            const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
            const head = (grid[0] || []).map(normHeader);
            const ix = (re) => head.findIndex(h => re.test(h));
            const ci = ix(/^(patientid|patientcode|code|الكود)$/), ni = ix(/^(nationalid|nid|الرقمالقومي)$/), nm = ix(/^(patientname|name|الاسم|العميل)$/), pi = ix(/^(pharmacy|الصيدليه|الصيدلية)$/), di = ix(/^date$/);
            if (ci < 0 || ni < 0) throw new Error('Needs the columns "Patient ID" and "National ID" in the first row.');
            const by = new Map();
            for (let i = 1; i < grid.length; i++) {
                const r = grid[i]; const code = codeText(r[ci]); if (!code) continue;
                const nidRaw = cleanNid(r[ni]) || '', name = nm >= 0 ? cleanName(r[nm]) : null, ph = pi >= 0 ? clean(r[pi]) : '';
                const day = di >= 0 ? (toTs(r[di]) || '').slice(0, 10) : '';
                let o = by.get(code); if (!o) { o = { code, nids: new Map(), names: new Map(), ph: new Set(), lines: 0, first: day, last: day }; by.set(code, o); }
                o.lines++; if (nidRaw) o.nids.set(nidRaw, (o.nids.get(nidRaw) || 0) + 1); if (name) o.names.set(name, (o.names.get(name) || 0) + 1); if (ph) o.ph.add(ph);
                if (day && (!o.first || day < o.first)) o.first = day; if (day && day > o.last) o.last = day;
            }
            const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1])[0];
            const payload = [...by.values()].map(o => {
                const valid = [...o.nids.entries()].filter(([k]) => /^[23]\d{13}$/.test(k)).sort((a, b) => b[1] - a[1])[0];
                const any = top(o.nids), nmx = top(o.names);
                return { code: o.code, nid: valid ? valid[0] : (any ? any[0] : ''), name: nmx ? nmx[0] : '', pharmacies: [...o.ph].sort().join(','), lines: o.lines, first: o.first || null, last: o.last || null };
            });
            let tot = { rows: 0, inserted: 0, updated: 0, without_valid_nid: 0 };
            for (let i = 0; i < payload.length; i += 1500) {
                const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/lk_load_code_reference`, { p_rows: payload.slice(i, i + 1500), p_file: file.name }, { headers: headers({ 'Content-Type': 'application/json' }) });
                const d = r.data || {}; tot.rows += d.rows || 0; tot.inserted += d.inserted || 0; tot.updated += d.updated || 0; tot.without_valid_nid = d.without_valid_nid || tot.without_valid_nid;
            }
            let refreshed = 0;
            payload.forEach(p => { if (/^[23]\d{13}$/.test(p.nid) && _codeMap.get(p.code) !== p.nid) { _codeMap.set(p.code, p.nid); refreshed++; } });
            saveCodeMap(file.name + ' (pharmacy dispensing export)');
            _wrongLinks = null;
            _msg = { type: 'ok', text: `${file.name}: ${fmt(tot.rows)} pharmacy codes saved as reference (${fmt(tot.inserted)} new, ${fmt(tot.updated)} updated; ${fmt(payload.filter(p => !/^[23]\d{13}$/.test(p.nid)).length)} without a valid 14-digit ID). ${fmt(refreshed)} entries of the browser code map refreshed. Now open Leakage monitor → ربط الأكواد to see which saved links this contradicts.` };
        } catch (e) {
            const d = e.response && e.response.data;
            _msg = { type: 'error', text: 'Could not load the reference file: ' + ((d && (d.message || d.hint)) || e.message || e) + (d && d.code === 'PGRST202' ? ' (run 04_checkpoints_and_mapping.sql first)' : '') };
        }
        _busy = false; render();
    };
    /**
     * REFRESH PATIENT NAMES ON SAVED PHARMACY BILLS.
     * The store exports lose Arabic ("?"), so bills saved from them have no patient name. The item-level dispensing file
     * (Patient ID, Patient Name, Date, Pharmacy ...) does carry names. This reads it, keeps only the three pharmacies
     * (Inpatient / Daycare / Outpatient) from the chosen date, and writes the name of each code onto the SAVED bills of that
     * pharmacy + code since that date. Nothing is deleted and no bill value, code or date changes: the file has no bill
     * values (most item lines have no unit price), so the bills themselves cannot be replaced from it.
     * Two steps: choose the file (shows the plan) → Apply.
     */
    const PH_KEY_OF = (v) => { const t = clean(v); const p = PHARMACIES.find(x => x.key.toLowerCase() === t.toLowerCase() || x.hint.test(t)); return p ? p.key : null; };
    const EMPTY_NAME = /^[?\s.*]*$/;
    window._ingNamesOpt = (k, v) => { if (k === 'from') _namesFrom = v || '2026-10-01'; else _namesAll = !!v; _namesPlan = null; render(); };
    window._ingNamesFile = async function (file) {
        if (!file || _busy) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can do this.' }; return render(); }
        const from = _namesFrom;
        _busy = true; _namesPlan = null; _namesRun = null; _msg = { type: 'warn', text: 'Reading ' + file.name + ' (a large file takes a minute)…' }; render();
        try {
            const wb = await readWorkbook(file);
            const sn = wb.SheetNames.find(n => /^dispensings$/i.test(n)) || wb.SheetNames[0];
            const grid = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: true });
            const head = (grid[0] || []).map(normHeader);
            const ix = (re) => head.findIndex(h => re.test(h));
            const ci = ix(/^(patientid|patientcode|code|الكود)$/), nm = ix(/^(patientname|name|الاسم|العميل)$/), pi = ix(/^(pharmacy|الصيدليه|الصيدلية)$/), di = ix(/^date$/);
            if (ci < 0 || nm < 0 || pi < 0 || di < 0) throw new Error('Needs the columns Patient ID, Patient Name, Pharmacy and Date in the first row.');
            const by = new Map(); const st = { rows: 0, before: 0, otherPharmacy: 0, noCode: 0, noName: 0 };
            for (let i = 1; i < grid.length; i++) {
                const r = grid[i]; st.rows++;
                const day = (toTs(r[di]) || '').slice(0, 10);
                if (!day || day < from) { st.before++; continue; }
                const ph = PH_KEY_OF(r[pi]); if (!ph) { st.otherPharmacy++; continue; }
                const code = codeText(r[ci]); if (!code || /^0+$/.test(code)) { st.noCode++; continue; }
                const name = cleanName(r[nm]); if (!name) { st.noName++; continue; }
                const k = ph + '|' + code; let m = by.get(k); if (!m) { m = new Map(); by.set(k, m); }
                m.set(name, (m.get(name) || 0) + 1);
            }
            const fileName = new Map([...by.entries()].map(([k, m]) => [k, [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]]));
            _msg = { type: 'warn', text: 'Reading the saved bills since ' + from + '…' }; render();
            const rows = await fetchAll(`pharmacy_bills?select=pharmacy,patient_code,patient_name,total_value&bill_ts=gte.${from}T00:00:00&order=bill_key.asc`);
            const pairs = new Map();
            rows.forEach(b => {
                const k = clean(b.pharmacy).toUpperCase() + '|' + clean(b.patient_code);
                const o = pairs.get(k) || { bills: 0, value: 0, empty: 0, differ: 0 }; o.bills++; o.value += Number(b.total_value) || 0;
                const cur = clean(b.patient_name);
                if (!cur || EMPTY_NAME.test(cur)) o.empty++; else if (fileName.has(k) && cur !== fileName.get(k)) o.differ++;
                pairs.set(k, o);
            });
            const targets = [], unmatched = []; let toUpdate = 0, already = 0, noMatchBills = 0, noMatchValue = 0;
            pairs.forEach((o, k) => {
                const name = fileName.get(k);
                if (!name) { noMatchBills += o.bills; noMatchValue += o.value; unmatched.push({ key: k, ...o }); return; }
                const n = _namesAll ? o.empty + o.differ : o.empty;
                if (n > 0) { targets.push({ key: k, name, bills: n }); toUpdate += n; } else already += o.bills;
            });
            _namesPlan = { file: file.name, from, overwrite: _namesAll, st, fileCodes: fileName.size, dbBills: rows.length, dbPairs: pairs.size, targets, toUpdate, already, noMatchBills, noMatchValue, unmatched };
            _msg = null;
        } catch (e) {
            const d = e.response && e.response.data;
            _msg = { type: 'error', text: 'Could not read the names: ' + ((d && (d.message || d.hint)) || e.message || e) };
        }
        _busy = false; render();
    };
    window._ingNamesApply = async function () {
        const pl = _namesPlan; if (!pl || _busy) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can do this.' }; return render(); }
        _busy = true; _msg = null; _namesRun = { done: 0, total: pl.targets.length, fail: 0, firstError: '' }; render();
        const orFilter = pl.overwrite ? '' : '&or=(patient_name.is.null,patient_name.eq.,patient_name.like.*%3F*)';
        for (let i = 0; i < pl.targets.length; i += 8) {
            await Promise.all(pl.targets.slice(i, i + 8).map(async (t) => {
                const [ph, code] = [t.key.slice(0, t.key.indexOf('|')), t.key.slice(t.key.indexOf('|') + 1)];
                try {
                    await axios.patch(`${SUPABASE_URL}/rest/v1/pharmacy_bills?pharmacy=eq.${encodeURIComponent(ph)}&patient_code=eq.${encodeURIComponent(code)}&bill_ts=gte.${pl.from}T00:00:00${orFilter}`,
                        { patient_name: t.name }, { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }) });
                } catch (e) { _namesRun.fail++; if (!_namesRun.firstError) { const d = e.response && e.response.data; _namesRun.firstError = (d && (d.message || d.hint)) || e.message || String(e); } }
                _namesRun.done++;
            }));
            if ((i / 8) % 5 === 0) render();
        }
        const r = _namesRun;
        _msg = r.fail ? { type: 'warn', text: `${fmt(r.done - r.fail)} of ${fmt(r.total)} pharmacy+code groups updated, ${fmt(r.fail)} failed. First error: ${r.firstError}` }
                      : { type: 'ok', text: `Names written on about ${fmt(pl.toUpdate)} saved bills (${fmt(r.total)} pharmacy+code groups). Values, codes and dates were not touched.` };
        _namesPlan = null; _busy = false; render();
    };
    window._ingNamesUnmatchedExport = function () {
        const pl = _namesPlan; if (!pl || !pl.unmatched.length) return;
        const rows = pl.unmatched.sort((a, b) => b.value - a.value).map(u => ({ Pharmacy: u.key.split('|')[0], Code: u.key.split('|').slice(1).join('|'), Bills: u.bills, 'Value EGP': Math.round(u.value * 100) / 100 }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Bills without a name in file');
        XLSX.writeFile(wb, 'saved_bills_codes_not_in_names_file.xlsx');
    };
    window._ingMissingCodesExport = function () {
        const list = (_parsed && _parsed.missing) || []; if (!list.length) return;
        const scan = _source === 'RIS';
        const rows = list.map(m => ({ Code: m.code, 'Name in file': m.name, [scan ? 'Rows' : 'Bills']: m.bills, 'Value EGP': Math.round(m.value * 100) / 100, [scan ? 'First scan' : 'First bill']: m.first.slice(0, 10), [scan ? 'Last scan' : 'Last bill']: m.last.slice(0, 10), 'National ID': '' }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Codes without ID');
        XLSX.writeFile(wb, (scan ? 'scan_codes_without_national_id' : 'pharmacy_codes_without_national_id_' + (_pharmacy || '')) + '.xlsx');
    };
    window._ingNewServicesExport = function () {
        const list = (_check && _check.ok && _check.newServices) || []; if (!list.length) return;
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(list.map(s => ({ 'Service name (new to catalog)': s.name, 'Times in this file': s.n, 'Modality (derived)': deriveModality(s.name) || '' }))), 'New services');
        XLSX.writeFile(wb, 'new_scan_services_' + (_fileName || 'upload').replace(/\.[^.]+$/, '') + '.xlsx');
    };

    // ── Duplicate check against the database ────────────────────────────────
    async function fetchAll(path) {
        let all = [];
        for (let off = 0; ;) {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${path}&limit=1000&offset=${off}`, { headers: headers() });
            const rows = r.data || [];
            if (!rows.length) break;
            all = all.concat(rows); off += rows.length;
        }
        return all;
    }
    /** Codes the database currently ties to the WRONG patient (v_lk_code_link, 04_checkpoints_and_mapping.sql). null = view not installed. */
    let _wrongLinks = null;
    async function loadWrongLinks(force) {
        if (_wrongLinks && !force) return _wrongLinks;
        try {
            const rows = await fetchAll('v_lk_code_link?select=code,patient_name,suggested_name,n_rows&system=eq.BCONNECT&verdict=eq.WRONG_LINK&order=code.asc');
            _wrongLinks = new Map(rows.map(r => [String(r.code), r]));
        } catch (e) { _wrongLinks = null; }
        return _wrongLinks;
    }
    const pharmDbKey = (code, ts, value) => `${code}|${ts}|${(Math.round(Number(value) * 100) / 100).toFixed(2)}`;

    // The same scan can arrive as a worklist row (dated when ordered) and as a portal row (dated when the result was
    // ready). Their order ids differ, so without this it would be saved twice and expected to have two revenue entries.
    const TWIN_MAX_DAYS = 14;
    const svcKey = (v) => clean(v).toLowerCase().replace(/^\[[^\]]*\]\s*/, '');
    const shiftDay = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    /** lines = file rows not yet saved under their own id. Returns Map(line → saved row of the OTHER format), one to one. */
    function findTwins(lines, saved, kind) {
        const portalFile = kind === 'PORTAL', otherPrefix = portalFile ? 'WL|' : 'HIS|';
        const pool = new Map(), out = new Map();
        saved.forEach(x => {
            if (!String(x.order_id).startsWith(otherPrefix) || x.status_code === 20) return;
            const k = clean(x.ris_patient_code).toUpperCase() + '|' + svcKey(x.service);
            (pool.get(k) || pool.set(k, []).get(k)).push(x);
        });
        const t = (v) => Date.parse(String(v).slice(0, 19) + 'Z');
        [...lines].sort((a, b) => t(a.order_ts) - t(b.order_ts)).forEach(l => {
            if (l.status_code === 20) return;
            const list = pool.get(l.ris_patient_code.toUpperCase() + '|' + svcKey(l.service)) || [];
            let best = -1, bestGap = Infinity;
            list.forEach((x, i) => {
                const gap = ((portalFile ? t(l.order_ts) - t(x.order_ts) : t(x.order_ts) - t(l.order_ts))) / 86400000;
                if (gap >= 0 && gap <= TWIN_MAX_DAYS && gap < bestGap) { best = i; bestGap = gap; }
            });
            if (best >= 0) out.set(l, list.splice(best, 1)[0]);
        });
        return out;
    }

    /**
     * Splits the parsed file into rows that are NEW and rows already in the database.
     * It reads what the database holds for the file's period and compares the business fields
     * (not an internal key), so rows saved by older versions of this page are recognised too.
     * The database itself ignores key conflicts when saving: this check is what tells the user first.
     */
    async function dbCheck() {
        const tok = ++_chkTok;
        if (!_parsed || _parsed.pending || !_summary) return;
        const from = _summary.from, to = _summary.to;
        const rng = (col) => `${col}=gte.${from}T00:00:00&${col}=lte.${to}T23:59:59`;
        const src = _source, parsed = _parsed, pharmacy = _pharmacy;
        let res;
        try {
            if (src === 'EMR') {
                res = { emr: await emrRun(parsed.emrRows, true), fresh: [], dups: [] };
                res.ok = true; if (tok !== _chkTok || parsed !== _parsed) return; _check = res; render(); return;
            }
            if (!from || !to) throw new Error('the file has no dates');
            if (src === 'LAB') {
                const have = new Map((await fetchAll(`lab_visits?select=request_id,visit_dept&${rng('request_ts')}&order=request_id.asc`)).map(x => [String(x.request_id), x.visit_dept]));
                res = { fresh: parsed.visits.filter(v => !have.has(String(v.request_id))), dups: parsed.visits.filter(v => have.has(String(v.request_id))) };
                // ELAB reads the SAVED visit_dept, and saved rows are never updated by a re-upload: show what the database holds.
                const em = res.dups.filter(isEmergencyVisit), ok = em.filter(v => EMERGENCY_VISIT_DEPTS.has(normDept(have.get(String(v.request_id))))).length;
                res.emergSaved = { ok, wrong: em.length - ok };
            } else if (src === 'RIS') {
                const wide = `order_ts=gte.${shiftDay(from, -TWIN_MAX_DAYS)}T00:00:00&order_ts=lte.${shiftDay(to, TWIN_MAX_DAYS)}T23:59:59`;
                const saved = await fetchAll(`ris_order_lines?select=order_id,service,ris_patient_code,order_ts,status_code,wl_status,wl_approval,report_ready&${wide}&order=order_id.asc,service.asc`);
                const cur = new Map(saved.map(x => [x.order_id + '|' + x.service, x]));
                const exact = (l) => cur.has(l.order_id + '|' + l.service);
                const twins = parsed.kind === 'WL' || parsed.kind === 'PORTAL' ? findTwins(parsed.lines.filter(l => !exact(l)), saved, parsed.kind) : new Map();
                res = { fresh: parsed.lines.filter(l => !exact(l) && !twins.has(l)), dups: parsed.lines.filter(l => exact(l) || twins.has(l)), crossDup: twins.size };
                if (parsed.kind === 'WL') {   // saved orders whose status moved on since the last upload
                    res.statusChanged = res.dups.filter(l => { const c = cur.get(l.order_id + '|' + l.service); return c && (c.status_code !== l.status_code || c.wl_status !== l.wl_status || c.wl_approval !== l.wl_approval || c.report_ready !== l.report_ready); }).length;
                }
                if (parsed.kind === 'PORTAL') {   // saved rows (either format) that now have a ready result but are not Completed
                    res.toComplete = res.dups.map(l => cur.get(l.order_id + '|' + l.service) || twins.get(l))
                        .filter(c => c && c.status_code !== 10 && c.status_code !== 15 && c.status_code !== 20)
                        .map(c => ({ order_id: c.order_id, service: c.service, status_code: 10, wl_status: WL_STATUS_NAME.completed, wl_approval: c.wl_approval, report_ready: true }));
                }
                // Service names the catalog has never seen (the HIS names services differently from the old RIS): they get added
                // to the catalog on save and then need a price per financial category (Price lists tab).
                try {
                    const known = new Set((await fetchAll(`service_catalog?select=service_name&service_type=eq.SCAN&order=id.asc`)).map(x => clean(x.service_name).toLowerCase()));
                    const cnt = new Map();
                    parsed.lines.forEach(l => { const k = l.service; if (!known.has(k.toLowerCase())) cnt.set(k, (cnt.get(k) || 0) + 1); });
                    res.newServices = [...cnt.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
                } catch (e) { res.newServices = null; }
            } else {
                const ex = await fetchAll(`pharmacy_bills?select=patient_code,bill_ts,total_value&pharmacy=eq.${encodeURIComponent(pharmacy)}&${rng('bill_ts')}&order=bill_key.asc`);
                const have = new Set(ex.map(x => pharmDbKey(clean(x.patient_code), toTs(x.bill_ts), x.total_value)));
                const isDup = (b) => have.has(pharmDbKey(b.patient_code, b.bill_ts, b.total_value));
                res = { fresh: parsed.bills.filter(b => !isDup(b)), dups: parsed.bills.filter(isDup) };
                const wl = await loadWrongLinks(true);
                if (wl) {
                    const seenC = new Set(); res.wrongCodes = [];
                    parsed.bills.forEach(b => { if (wl.has(b.patient_code) && !seenC.has(b.patient_code)) { seenC.add(b.patient_code); res.wrongCodes.push(wl.get(b.patient_code)); } });
                } else res.wrongCodes = null;
            }
            res.ok = true;
        } catch (e) {
            const d = e.response && e.response.data;
            res = { ok: false, msg: (d && (d.message || d.hint)) || e.message || String(e) };
        }
        if (tok !== _chkTok || parsed !== _parsed) return;      // another file / pharmacy was chosen meanwhile
        _check = res; render();
    }

    // ── Writing ─────────────────────────────────────────────────────────────
    /** Insert-or-update (used for the small reference tables: catalog, prices). */
    async function upsert(table, onConflict, rows, ignore) {
        for (let i = 0; i < rows.length; i += CHUNK) {
            await axios.post(`${SUPABASE_URL}/rest/v1/${table}?on_conflict=${onConflict}`, rows.slice(i, i + CHUNK),
                { headers: headers({ 'Content-Type': 'application/json', Prefer: `resolution=${ignore ? 'ignore' : 'merge'}-duplicates,return=minimal` }) });
        }
    }
    /**
     * Append-only insert. Rows whose key already exists are IGNORED (never updated). The database
     * answers with the rows it really inserted, so the numbers shown afterwards are exact.
     */
    async function insertNew(table, onConflict, rows, select) {
        let out = [], exact = true;
        const url = `${SUPABASE_URL}/rest/v1/${table}?on_conflict=${onConflict}&select=${select}`;
        const h = (ret) => headers({ 'Content-Type': 'application/json', Prefer: `resolution=ignore-duplicates,${ret}` });
        for (let i = 0; i < rows.length; i += CHUNK) {
            const chunk = rows.slice(i, i + CHUNK);
            if (exact) {
                try { const r = await axios.post(url, chunk, { headers: h('return=representation') }); out = out.concat(r.data || []); continue; }
                catch (e) { const st = e.response && e.response.status; if (st !== 401 && st !== 403) throw e; exact = false; }   // no SELECT right on the table: save anyway
            }
            await axios.post(url, chunk, { headers: h('return=minimal') });
            out = out.concat(chunk);
        }
        out.exact = exact;
        return out;
    }

    /** Sends the patients export to emr_apply_patients_export in chunks and adds the answers up. dry = report only. */
    async function emrRun(rows, dry) {
        const tot = { dry, total: 0, new: 0, changed: 0, same: 0, no_nid: 0, nid_not_in_patients: 0, test_skipped: 0, ambiguous: 0, scan_rows_filled: 0, patients_emr_column: null, patients_emr_column_updated: 0, issues: [] };
        const SZ = 1500;
        for (let i = 0; i < rows.length; i += SZ) {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/emr_apply_patients_export`, { p_rows: rows.slice(i, i + SZ), p_file: _fileName || null, p_dry: !!dry }, { headers: headers({ 'Content-Type': 'application/json' }) });
            const d = r.data || {};
            ['total', 'new', 'changed', 'same', 'no_nid', 'nid_not_in_patients', 'test_skipped', 'ambiguous', 'scan_rows_filled', 'patients_emr_column_updated'].forEach(k => { tot[k] += Number(d[k]) || 0; });
            if (d.patients_emr_column) tot.patients_emr_column = d.patients_emr_column;
            (d.issues || []).forEach(x => tot.issues.push(x));
        }
        return tot;
    }
    async function commitEmr() {
        const ck = _check && _check.emr;
        if (!ck) { _msg = { type: 'warn', text: 'Still checking the file against the patients table. Press Save again in a moment.' }; return render(); }
        _busy = true; _msg = null; render();
        try {
            const r = await emrRun(_parsed.emrRows, false);
            // scan rows that now have a national id are tied to their patient (same linker the scan upload uses)
            let linked = null;
            try { const rl = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_autolink`, { p_source: 'RIS' }, { headers: headers({ 'Content-Type': 'application/json' }) }); linked = rl.data && rl.data.RIS; } catch (e) { /* reported below */ }
            _hisMap = null;
            const parts = [`Patients file ${_fileName}: ${fmt(r.new)} new EMR numbers saved, ${fmt(r.changed)} moved to another patient, ${fmt(r.same)} already correct.`];
            if (r.no_nid) parts.push(`${fmt(r.no_nid)} have no national id / passport (not mapped).`);
            if (r.nid_not_in_patients) parts.push(`${fmt(r.nid_not_in_patients)} have an id that is not in the patients table yet (not mapped).`);
            if (r.scan_rows_filled) parts.push(`${fmt(r.scan_rows_filled)} saved scan rows received their national id.`);
            parts.push(linked ? `Scan rows still unlinked: ${fmt(linked.unlinked)}.` : 'Scan re-link could not be run: open Review and run it from there.');
            _msg = { type: 'ok', text: parts.join(' ') };
            _lastEmrIssues = r.issues;
            _parsed = null; _summary = null; _fileName = ''; _check = null; _unlinked = null; _batches = null;
        } catch (e) {
            const d = e.response && e.response.data;
            _msg = { type: 'error', text: 'Patients upload failed: ' + ((d && (d.message || d.hint)) || e.message || e) + '. Re-uploading the same file is safe.' };
        }
        _busy = false; render();
    }
    let _lastEmrIssues = [];
    window._ingEmrIssuesExport = function () {
        const iss = (_check && _check.emr && _check.emr.issues) || _lastEmrIssues; if (!iss || !iss.length) return;
        const label = { no_nid: 'No national id / passport in file', nid_not_in_patients: 'National id not in patients table', changed: 'EMR was tied to another patient (moved)', ambiguous_nid: 'National id matches several patient rows' };
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(iss.map(x => ({ Reason: label[x.reason] || x.reason, MRN: x.emr, 'National ID': x.nid || '', Name: x.name || '', 'Patient id now': x.old_patient_id ?? '', 'Patient id new': x.patient_id ?? '' }))), 'EMR issues');
        XLSX.writeFile(wb, 'emr_patients_issues_' + new Date().toISOString().slice(0, 10) + '.xlsx');
    };

    async function commit() {
        if (!_parsed || !_summary || _busy) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can upload.' }; return render(); }
        if (_source === 'EMR') return commitEmr();
        if (_source === 'PHARM' && !_pharmacy) { _msg = { type: 'error', text: 'Choose which pharmacy this file belongs to.' }; return render(); }
        if (!_check) { _msg = { type: 'warn', text: 'Still checking the database for duplicates. Press Save again in a moment.' }; return render(); }
        if (!_check.ok && _source === 'RIS') {
            _msg = { type: 'error', text: 'Could not check which scans are already saved (' + _check.msg + '). Saving is blocked so the same scan is not saved twice. Reload the page and upload the file again.' };
            return render();
        }
        if (!_check.ok && _source === 'PHARM') {
            _msg = { type: 'error', text: 'Could not check which pharmacy bills are already saved (' + _check.msg + '). Saving is blocked so nothing is duplicated. Reload the page and upload the file again.' };
            return render();
        }
        const all = _source === 'LAB' ? _parsed.visits : _source === 'RIS' ? _parsed.lines : _parsed.bills;
        const fresh = _check.ok ? _check.fresh : all;
        const dbDup = _check.ok ? _check.dups.length : 0, fileDup = _summary.dupInFile || 0;
        // A partly read lab file would still move the Leakage monitor's "lab data up to" date forward.
        const leftOut = _source === 'LAB' ? Object.values(_summary.unknownDept || {}).reduce((t, n) => t + n, 0) : 0;
        if (leftOut && !window.confirm(`${fmt(leftOut)} test lines have an unrecognised Lab Department and will NOT be saved. The Leakage monitor will still treat lab data as uploaded up to ${_summary.to}. Save anyway?`)) return;
        _busy = true; _msg = null; render();
        try {
            let batchId = null, inserted = [], exact = true;
            const freshTotal = _source === 'PHARM' ? fresh.reduce((s, b) => s + b.total_value, 0) : null;
            if (fresh.length) {
                const b = await axios.post(`${SUPABASE_URL}/rest/v1/ingest_batches`, {
                    source: _source, pharmacy: _source === 'PHARM' ? _pharmacy : null, file_name: _fileName,
                    period_from: _summary.from, period_to: _summary.to, rows_in_file: fresh.length, total_value: freshTotal,
                }, { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=representation' }) });
                batchId = b.data[0].id;
            }
            const tag = (rows) => rows.map(r => ({ ...r, batch_id: batchId }));

            if (_source === 'LAB') {
                if (fresh.length) inserted = await insertNew('lab_visits', 'request_id', tag(fresh), 'request_id');
                // Tests of every visit in the file are sent (duplicates ignored) so an interrupted earlier upload is completed.
                await upsert('lab_visit_tests', 'request_id,test_name', _parsed.tests, true);
                await upsert('service_catalog', 'service_type,service_name',
                    uniqueBy(_parsed.tests.map(t => ({ service_type: t.service_dept, service_name: t.test_name })), r => r.service_type + '|' + r.service_name), true);
            } else if (_source === 'RIS') {
                if (fresh.length) inserted = await insertNew('ris_order_lines', 'order_id,service', tag(fresh), 'order_id,service');
                await upsert('service_catalog', 'service_type,service_name',
                    uniqueBy(_parsed.lines.map(l => ({ service_type: 'SCAN', service_name: l.service })), r => r.service_name), true);
            } else if (fresh.length) {
                inserted = await insertNew('pharmacy_bills', 'bill_key', tag(fresh), 'bill_key,total_value');
            }
            exact = inserted.exact !== false;
            // Worklist = snapshot: orders already saved get their new status / approval / report-ready (only rows that changed are touched).
            let refreshed = 0;
            if (_source === 'RIS' && _parsed.kind === 'WL') {
                const savedIds = new Set(inserted.map(r => r.order_id + '|' + r.service));
                const toRefresh = _parsed.lines.filter(l => !savedIds.has(l.order_id + '|' + l.service))
                    .map(l => ({ order_id: l.order_id, service: l.service, status_code: l.status_code, wl_status: l.wl_status, wl_approval: l.wl_approval, report_ready: l.report_ready }));
                for (let i = 0; i < toRefresh.length; i += 1500) {
                    const rr = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ris_worklist_refresh`, { p_rows: toRefresh.slice(i, i + 1500) }, { headers: headers({ 'Content-Type': 'application/json' }) });
                    refreshed += Number(rr.data) || 0;
                }
            }
            let completed = 0;
            const toComplete = (_source === 'RIS' && _check.toComplete) || [];
            for (let i = 0; i < toComplete.length; i += 1500) {
                const rr = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ris_worklist_refresh`, { p_rows: toComplete.slice(i, i + 1500) }, { headers: headers({ 'Content-Type': 'application/json' }) });
                completed += Number(rr.data) || 0;
            }
            const savedValue = _source === 'PHARM' ? inserted.reduce((s, r) => s + (Number(r.total_value) || 0), 0) : null;

            let res = {};
            if (inserted.length) {
                const rl = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_autolink`, { p_source: _source }, { headers: headers({ 'Content-Type': 'application/json' }) });
                res = (rl.data && rl.data[_source]) || {};
            }
            if (batchId) await axios.patch(`${SUPABASE_URL}/rest/v1/ingest_batches?id=eq.${batchId}`,
                { rows_in_file: inserted.length, total_value: savedValue, rows_linked: res.linked ?? null, rows_unlinked: res.unlinked ?? null },
                { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }) });

            const parts = [`Saved ${fmt(inserted.length)} new rows${savedValue != null ? ` (EGP ${fmt2(savedValue)})` : ''} from ${_fileName}.`];
            if (dbDup) parts.push(`${fmt(dbDup)} already in the database were rejected as duplicates.`);
            if (fileDup) parts.push(`${fmt(fileDup)} repeated inside the file were removed.`);
            if (_source === 'RIS' && _parsed && _parsed.kind === 'WL') parts.push(`${fmt(refreshed)} saved orders had their status refreshed.`);
            if (toComplete.length) parts.push(`${fmt(completed)} of ${fmt(toComplete.length)} saved scans were marked Completed.${completed < toComplete.length ? ' Run complete_portal_scans.sql for the rest.' : ''}`);
            if (!inserted.length) parts.push('Nothing new to add.');
            else parts.push(`Still unlinked in this table: ${fmt(res.unlinked)}. Open "Review" to resolve them.`);
            if (!exact) parts.push('(Counts are from the file: this account cannot read the table back.)');
            _msg = { type: 'ok', text: parts.join(' ') };
            _parsed = null; _summary = null; _fileName = ''; _check = null; _unlinked = null; _batches = null;
            _pharmacy = null; _pharmacyPicked = false;
        } catch (e) {
            const d = e.response && e.response.data;
            _msg = { type: 'error', text: 'Upload failed: ' + ((d && (d.message || d.hint)) || e.message || e) + '. Nothing is lost: re-uploading the same file is safe, rows already saved are rejected as duplicates.' };
        }
        _busy = false; render();
    }
    function uniqueBy(arr, keyFn) { const m = new Map(); arr.forEach(x => { const k = keyFn(x); if (!m.has(k)) m.set(k, x); }); return [...m.values()]; }

    /** Everything the file contained but did not add, with the reason, for the user to check. */
    function rejectedRows() {
        if (!_parsed || !_check || !_check.ok || _source === 'EMR') return [];
        const out = [];
        const shape = (reason, r) => _source === 'PHARM'
            ? { Reason: reason, 'Patient code': r.patient_code, 'Patient name': r.patient_name || '', 'Bill date': (r.bill_ts || '').replace('T', ' '), Items: r.items ?? '', 'Value EGP': r.total_value }
            : _source === 'RIS'
                ? { Reason: reason, 'Order ID': r.order_id, Service: r.service, 'Patient code': r.ris_patient_code, 'Patient name': r.patient_name || '', 'Order date': (r.order_ts || '').replace('T', ' ') }
                : { Reason: reason, 'Request ID': r.request_id, 'Patient code': r.glab_patient_id, 'Patient name': r.patient_name || '', 'Request date': (r.request_ts || '').replace('T', ' ') };
        _check.dups.forEach(r => out.push(shape('Already in database', r)));
        (_parsed.dupRows || []).forEach(r => out.push(shape('Repeated inside the file', r)));
        (_parsed.noCodeRows || []).forEach(r => out.push(shape('No patient code (not saved)', r)));
        (_parsed.zeroRows || []).forEach(r => out.push(shape('Value 0 = refunded bill (not saved)', r)));
        return out;
    }
    window._ingRejectedExport = function () {
        const rows = rejectedRows(); if (!rows.length) return;
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Rejected');
        XLSX.writeFile(wb, 'rejected_rows_' + (_fileName || 'upload').replace(/\.[^.]+$/, '') + '.xlsx');
    };

    async function loadUnlinked() {
        // Paged: the server returns at most 1000 rows per request, so one call silently cut the list at 1000 codes.
        // The order ends in source + code so pages never overlap or skip rows.
        _unlinked = await fetchAll('v_external_id_review?select=*&order=n_rows.desc,source.asc,code.asc');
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

    // ── Bulk link: code → patient workbook ──────────────────────────────────
    // Reads ANY layout. Per sheet the columns are found by header (English or Arabic, any order):
    //   Code (required) · National ID and/or Patient ID (patients.id) · System (optional) · Name (optional)
    // The system comes from a System column, else from the sheet name (RIS / GLAB / BCONNECT and common
    // aliases), else from the choice made in the preview. A row is resolved by its patient id, or by its
    // national ID, and linked through ext_link_code_by_nid, so the same uniqueness rules as a manual link apply.
    const MAP_SRC = (n) => {
        const k = String(n || '').toUpperCase().replace(/[^A-Z]/g, '');
        if (/^(GLAB|GLABS|LAB|LABS|LABORATORY|PATHOLOGY|PA)$/.test(k)) return 'GLAB';
        if (/^(RIS|SCAN|SCANS|RADIOLOGY|HIS)$/.test(k)) return 'RIS';
        if (/^(BCONNECT|BCONN|PHARMACY|PHARM|PHARMACIES)$/.test(k)) return 'BCONNECT';
        return null;
    };
    const MAP_SYS_LABEL = { GLAB: 'Lab + Pathology', RIS: 'Scan (RIS)', BCONNECT: 'Pharmacy' };
    const MAP_COLS = {
        code:   /^(code|patientcode|pcode|externalcode|extcode|الكود|كود|كودالمريض)$/,
        system: /^(system|source|sys|النظام|المصدر)$/,
        name:   /^(name|patientname|nameinfile|الاسم|اسمالمريض|العميل)$/,
        nid:    /^(nationalid|nationalidinfile|nationalidnumber|nationalidno|correct(national)?id|natid|nid|idnumber|الرقمالقومي|رقمقومي|رقمالقومي)$/,
        pid:    /^(patientid|patientsid|patientno|patientidpatientstable|pid|dbid|id)$/,
    };
    const latinDigits = (v) => String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
    const MAP_STATUS = {
        ready:      ['Ready to link', 'ok'],
        noMatch:    ['National ID matches no patient', 'warn'],
        noPatient:  ['Patient id not in patients table', 'bad'],
        noNid:      ['Patient has no national ID, link by hand', 'bad'],
        linked:     ['Linked', 'ok'],
        redirected: ['Linked to another patient (duplicate national ID)', 'warn'],
        error:      ['Failed', 'bad'],
        skipped:    ['Skipped', 'mute'],
    };
    let _mapRaw = null, _mapLookup = null, _mapPlan = null, _mapReport = null, _mapRun = null;
    let _mapDefault = '', _mapSkipMissing = true;

    /** Workbook → { rows: [{sheet, line, src, code, name, nid, pid}], sheets: [{name, rows, cols, ignored}] } */
    function parseMapWorkbook(wb) {
        const rows = [], sheets = [];
        for (const sn of wb.SheetNames) {
            const grid = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: true });
            if (grid.length < 2) { sheets.push({ name: sn, rows: 0, ignored: 'empty' }); continue; }
            let hi = 0, best = -1;
            for (let i = 0; i < Math.min(grid.length, 10); i++) {
                const hits = (grid[i] || []).reduce((n, c) => n + (Object.values(MAP_COLS).some(re => re.test(normHeader(c))) ? 1 : 0), 0);
                if (hits > best) { best = hits; hi = i; }
            }
            const sheetSrc = MAP_SRC(sn);
            if (best <= 0 && !sheetSrc) { sheets.push({ name: sn, rows: 0, ignored: 'no recognisable columns' }); continue; }
            const head = (grid[hi] || []).map(normHeader);
            const at = (re) => head.findIndex(h => re.test(h));
            let cCode = at(MAP_COLS.code), cSys = at(MAP_COLS.system), cName = at(MAP_COLS.name), cNid = at(MAP_COLS.nid), cPid = at(MAP_COLS.pid);
            if (cPid < 0 && cNid < 0) cPid = head.length - 1;                       // old layout: patient id in the last column
            if (cCode < 0) cCode = [1, 0, 2, 3].find(i => i < head.length && ![cSys, cName, cNid, cPid].includes(i)) ?? 0;
            if (cName < 0) cName = [2, 1].find(i => i < head.length && ![cCode, cSys, cNid, cPid].includes(i)) ?? -1;
            let n = 0;
            for (let i = hi + 1; i < grid.length; i++) {
                const r = grid[i] || [];
                if (!r.some(c => clean(c) !== '')) continue;
                const code = clean(latinDigits(r[cCode])).replace(/\.0+$/, '');
                let nid = cNid >= 0 ? cleanNid(latinDigits(r[cNid])) : null, pid = null;
                if (cPid >= 0) {
                    const s = clean(latinDigits(r[cPid])).replace(/\.0+$/, '');
                    if (/^\d{1,9}$/.test(s) && Number(s) > 0) pid = Number(s);
                    else if (s && !nid && /^[A-Za-z0-9-]{6,}$/.test(s)) nid = cleanNid(s);   // a national ID typed in the patient-id column
                }
                const src = (cSys >= 0 ? MAP_SRC(r[cSys]) : null) || sheetSrc;
                rows.push({ sheet: sn, line: i + 1, src, code, name: cName >= 0 ? clean(r[cName]) : '', nid, pid });
                n++;
            }
            sheets.push({ name: sn, rows: n, src: sheetSrc, cols: { code: cCode >= 0, nid: cNid >= 0, pid: cPid >= 0, system: cSys >= 0 } });
        }
        return { rows, sheets };
    }

    /** Which patients exist: by id and by national ID. Used for the preview and to skip dead rows. */
    async function mapLookupPatients(raw) {
        const pids = [...new Set(raw.rows.map(r => r.pid).filter(x => x != null))];
        const nids = [...new Set(raw.rows.map(r => r.nid).filter(Boolean))];
        const out = { byId: new Map(), byNid: new Map(), nidChecked: true };
        for (let i = 0; i < pids.length; i += 200) {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,national_id&id=in.(${pids.slice(i, i + 200).join(',')})`, { headers: headers() });
            (r.data || []).forEach(x => out.byId.set(Number(x.id), cleanNid(x.national_id)));
        }
        try {
            for (let i = 0; i < nids.length; i += 60) {
                const list = nids.slice(i, i + 60).map(n => '"' + n.replace(/"/g, '') + '"').join(',');
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,national_id&national_id=in.(${encodeURIComponent(list)})`, { headers: headers() });
                (r.data || []).forEach(x => { const k = cleanNid(x.national_id); if (k && !out.byNid.has(k)) out.byNid.set(k, Number(x.id)); });
            }
        } catch (e) { out.nidChecked = false; }      // can't pre-check: let the database decide at link time
        return out;
    }

    /** Raw rows + lookup + chosen default system → the list of links with a status each. */
    function planMap(raw, lookup, defaultSrc) {
        const links = [], seen = new Map();
        const p = { links, noSrc: 0, noCode: 0, noId: 0, dup: 0, conflict: 0, unassigned: [] };
        for (const r of raw.rows) {
            const source = r.src || defaultSrc || null;
            if (!source) { p.noSrc++; continue; }
            if (r.pid == null && !r.nid) { p.noId++; continue; }
            if (!r.code) { p.noCode++; continue; }
            const key = source + '|' + r.code;
            const l = { source, code: r.code, name: r.name, nid: r.nid, pid: r.pid, sheet: r.sheet, line: r.line, use: null, via: '', status: 'ready', detail: '' };
            if (seen.has(key)) { const f = seen.get(key); if ((f.pid || f.nid) !== (l.pid || l.nid)) p.conflict++; else p.dup++; continue; }
            seen.set(key, l);
            if (l.pid != null && lookup.byId.has(l.pid)) {
                const n = lookup.byId.get(l.pid);
                if (n) { l.use = n; l.via = 'Patient #' + l.pid; } else if (l.nid) { l.use = l.nid; l.via = 'National ID'; } else l.status = 'noNid';
            } else if (l.nid) {
                l.use = l.nid; l.via = 'National ID';
                if (lookup.nidChecked && !lookup.byNid.has(l.nid)) l.status = 'noMatch';
            } else l.status = 'noPatient';
            links.push(l);
        }
        p.counts = {}; links.forEach(l => { p.counts[l.status] = (p.counts[l.status] || 0) + 1; });
        p.bySrc = {}; links.forEach(l => { p.bySrc[l.source] = (p.bySrc[l.source] || 0) + 1; });
        return p;
    }
    function replanMap() { _mapPlan = _mapRaw && _mapLookup ? planMap(_mapRaw, _mapLookup, _mapDefault) : null; }

    window._ingMapFile = async function (file) {
        if (!file) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can link codes.' }; return render(); }
        _busy = true; _msg = null; _mapReport = null; _mapRaw = null; _mapPlan = null; _mapLookup = null; _mapRun = null; _mapDefault = ''; render();
        try {
            const wb = await readWorkbook(file);
            const raw = parseMapWorkbook(wb); raw.fileName = file.name;
            if (!raw.rows.length) throw new Error(`No rows found in ${file.name}. The sheet needs a "Code" column and a "National ID" or "Patient ID" column.`);
            _mapLookup = await mapLookupPatients(raw);
            _mapRaw = raw; replanMap();
            if (!_mapPlan.links.length && !_mapPlan.noSrc) _msg = { type: 'warn', text: `Nothing to link in ${file.name}: ${fmt(_mapPlan.noId)} rows have neither a national ID nor a patient id.` };
        } catch (e) { _msg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message || String(e) }; }
        _busy = false; render();
    };
    window._ingMapDefault = (v) => { _mapDefault = v || ''; replanMap(); render(); };
    window._ingMapSkip = (v) => { _mapSkipMissing = !!v; render(); };
    window._ingMapCancel = () => { _mapRaw = null; _mapPlan = null; _mapLookup = null; _mapRun = null; _mapReport = null; _mapDefault = ''; render(); };

    window._ingMapRun = async function () {
        if (!_mapPlan || _busy) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can link codes.' }; return render(); }
        const todo = _mapPlan.links.filter(l => l.status === 'ready' || (l.status === 'noMatch' && !_mapSkipMissing));
        if (!todo.length) { _msg = { type: 'warn', text: 'No row is ready to link.' }; return render(); }
        const plan = _mapPlan, raw = _mapRaw;
        _busy = true; _msg = null; _mapRun = { done: 0, total: todo.length, ok: 0, rows: 0 }; render();
        for (let i = 0; i < todo.length; i += 8) {
            await Promise.all(todo.slice(i, i + 8).map(async (l) => {
                try {
                    const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_link_code_by_nid`,
                        { p_source: l.source, p_code: l.code, p_national_id: String(l.use) }, { headers: headers({ 'Content-Type': 'application/json' }) });
                    const d = r.data || {};
                    l.status = 'linked'; l.rows = Number(d.rows_linked) || 0; _mapRun.ok++; _mapRun.rows += l.rows;
                    const expect = l.pid != null ? l.pid : (_mapLookup.byNid.get(l.nid) || null);
                    if (d.patient_id && expect && Number(d.patient_id) !== Number(expect)) { l.status = 'redirected'; l.detail = `linked to patient #${d.patient_id} instead of #${expect}`; }
                } catch (e) { const d = e.response && e.response.data; l.status = 'error'; l.detail = (d && d.message) || e.message; }
                _mapRun.done++;
            }));
            render();
        }
        const links = plan.links;
        links.forEach(l => { if (l.status === 'ready' || l.status === 'noMatch') { l.detail = l.status === 'noMatch' ? 'skipped: no patient has this national ID' : ''; l.status = 'skipped'; } });
        const c = (s) => links.filter(l => l.status === s).length;
        _mapReport = { file: raw.fileName, links, linked: c('linked'), redirected: c('redirected'), error: c('error'), skipped: c('skipped'), noPatient: c('noPatient'), noNid: c('noNid'), rows: _mapRun.rows, blank: plan.noId, noSrc: plan.noSrc };
        const bad = _mapReport.redirected + _mapReport.error + _mapReport.noPatient + _mapReport.noNid + _mapReport.skipped;
        _msg = { type: bad ? 'warn' : 'ok', text: `${fmt(_mapReport.linked)} of ${fmt(links.length)} codes linked, ${fmt(_mapReport.rows)} data rows attached to patients.` + (bad ? ` ${fmt(bad)} need a look: download the results sheet.` : '') };
        _mapRaw = null; _mapPlan = null; _mapLookup = null; _mapRun = null; _busy = false; render();
        try { await loadUnlinked(); } catch (e) { /* list refreshes next time the tab opens */ } render();
    };

    // One workbook with every row and what happened to it (works before the run as a dry-run check, and after).
    window._ingMapReport = function () {
        const links = (_mapReport && _mapReport.links) || (_mapPlan && _mapPlan.links); if (!links) return;
        const all = links.map(l => ({ Status: (MAP_STATUS[l.status] || [l.status])[0], System: l.source, Code: l.code, Name: l.name || '', 'National ID': l.nid || '', 'Patient ID': l.pid ?? '', 'Matched on': l.via, 'Rows linked': l.rows ?? '', Detail: l.detail || '', 'Sheet / line': `${l.sheet} / ${l.line}` }));
        const bad = all.filter(r => !/^(Linked|Ready to link)$/.test(r.Status));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(all), 'All rows');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(bad.length ? bad : [{ Status: 'No problems' }]), 'Needs attention');
        XLSX.writeFile(wb, _mapReport ? 'mapping_results.xlsx' : 'mapping_check.xlsx');
    };

    // A fill-in workbook that this importer reads back: one sheet per system, prefilled from the Review list.
    window._ingMapTemplate = function () {
        const wb = XLSX.utils.book_new();
        ['RIS', 'GLAB', 'BCONNECT'].forEach(s => {
            const rows = (_unlinked || []).filter(u => u.source === s).map(u => ({ Code: u.code, Name: u.patient_name || '', 'National ID': u.national_id || '', 'Patient ID': '' }));
            const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Code: '', Name: '', 'National ID': '', 'Patient ID': '' }], { header: ['Code', 'Name', 'National ID', 'Patient ID'] });
            ws['!cols'] = [{ wch: 14 }, { wch: 34 }, { wch: 20 }, { wch: 12 }];
            XLSX.utils.book_append_sheet(wb, ws, s);
        });
        const help = [['How to fill this workbook'], ['One sheet per system: RIS, GLAB, BCONNECT (extra sheets are ignored).'], ['Code is required. Fill National ID, or Patient ID (the id in the patients table). One of the two is enough.'], ['Column order does not matter; extra columns are ignored. Rows with neither ID are skipped.']];
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(help), 'Read me');
        XLSX.writeFile(wb, 'code_mapping_template.xlsx');
    };

    // ── Price lists ─────────────────────────────────────────────────────────
    async function loadCats() {
        if (_cats) return;
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&order=id.asc`, { headers: headers() });
        _cats = r.data || [];
    }
    // The four categories that carry their own price. Every other financial category (all the contracts)
    // is priced exactly like Economy, so saving an Economy price also fills them (only where they have no price yet).
    const HIO_ID = 1, ECO_ID = 2, SF_ID = 4, UHIA_ID = 6;
    const CORE_CATS = [
        { id: HIO_ID,  label: 'Health insurance', hint: '2017 price list' },
        { id: SF_ID,   label: 'State fund',       hint: '' },
        { id: UHIA_ID, label: 'UHIA',             hint: '' },
        { id: ECO_ID,  label: 'Economy',          hint: 'also fills all contracts' },
    ];
    const SERVICE_TYPE_LABEL = { LAB: 'Lab', PA: 'Pathology', SCAN: 'Scan', IR: 'Interventional radiology', MED: 'Medication' };
    // Sheet name in a price workbook -> service type. IR and MED services never arrive through an upload,
    // so importing their sheet creates them in the catalog first.
    const PRICE_SHEETS = { lab: 'LAB', pathology: 'PA', scan: 'SCAN', 'intervention radiology': 'IR', 'intervention_radiology': 'IR', ir: 'IR', medication: 'MED', medications: 'MED' };
    const CREATE_FROM_SHEET = new Set(['IR', 'MED']);
    // The nine services the admissions module offers under Interventional Radiology.
    const IR_SERVICES = ['Pleural / peritoneal tap - بزل سائل (جنب / بطن)', 'Spinal injection - حقن بالعمود الفقري', 'Portcath insertion - تركيب بورت كاث',
        'Pigtail catheter - تركيب قسطرة بيج تيل', 'Nephrostomy - فغر الكلية (نفروستومي)', 'Biopsy - أخذ عينة موجهة',
        'Mahurkar catheter - تركيب قسطرة ماهوكار', 'Portcath removal - رفع بورت كاث', 'Clip insertion - تركيب كليب'];
    const thisYearStart = () => new Date().getFullYear() + '-01-01';
    const CAT_FIELDS = 'service_catalog?select=id,service_type,service_name&active=eq.true&service_type=in.(LAB,PA,SCAN,IR,MED)&order=service_type.asc,service_name.asc,id.asc';

    async function downloadPriceTemplate() {
        await loadCats();
        const [cat, pr] = await Promise.all([
            fetchAll(CAT_FIELDS),
            fetchAll(`service_prices?select=catalog_id,financial_category_id,price,effective_from&order=effective_from.desc,id.desc`),
        ]);
        const latest = new Map();
        pr.forEach(p => { const k = p.catalog_id + '|' + p.financial_category_id; if (!latest.has(k)) latest.set(k, p.price); });
        const wb = XLSX.utils.book_new();
        const sheets = { LAB: 'Lab', PA: 'Pathology', SCAN: 'Scan', IR: 'Intervention Radiology', MED: 'Medication' };
        Object.keys(sheets).forEach(t => {
            const items = cat.filter(c => c.service_type === t);
            if (t === 'MED' && !items.length) return;
            // 'Missing in' lists every financial category with no price (blank or 0) for the service: filter it to see what
            // still needs a price. It is an info column: importing the sheet back ignores it.
            const aoa = [['Service name', 'Missing in', ..._cats.map(c => c.category_name)]];
            items.forEach(c => aoa.push([c.service_name, _cats.filter(k => !(latest.get(c.id + '|' + k.id) > 0)).map(k => k.category_name).join(', '), ..._cats.map(k => latest.get(c.id + '|' + k.id) ?? '')]));
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sheets[t]);
        });
        XLSX.writeFile(wb, 'price_list_template.xlsx');
    }
    // Type names accepted in a "Type" column (and as sheet names): the labels the "Download list" export writes, plus aliases.
    const PRICE_TYPES = Object.assign({}, PRICE_SHEETS, { 'interventional radiology': 'IR', pa: 'PA', med: 'MED' });
    // Columns that hold information, not a price: never read as a financial category.
    const PRICE_INFO_COL = /^(type|service name|times used|main modality|missing)/i;

    /**
     * Price workbook → { items: [{ type, name, cells: [[header, value], ...] }], ignored: [sheet names] }.
     * Two layouts are read, on any sheet:
     *   1. "Needs price" / "Download list" export: columns Type | Service name | Missing | <one column per category>.
     *      The service type is taken from each row's Type column, so one sheet can mix Lab, Pathology, Scan...
     *   2. Price review sheet / old template: one sheet per type (named Lab, Pathology, Scan, Intervention Radiology,
     *      Medication), service name in column A, then the category columns.
     * Columns are found by header, so their order does not matter. Info columns (Type, Service name, Missing...) are skipped.
     */
    function parsePriceWorkbook(wb) {
        const items = [], ignored = [];
        for (const sn of wb.SheetNames) {
            const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '' });
            if (rows.length < 2) { ignored.push(sn); continue; }
            const head = (rows[0] || []).map(clean), low = head.map(h => h.toLowerCase());
            const sheetType = PRICE_TYPES[sn.trim().toLowerCase()] || null;
            const typeCol = low.indexOf('type');
            const nameCol = low.indexOf('service name') >= 0 ? low.indexOf('service name') : 0;
            if (!sheetType && typeCol < 0) { ignored.push(sn); continue; }
            for (const r of rows.slice(1)) {
                const name = clean(r[nameCol]); if (!name) continue;
                const type = (typeCol >= 0 && PRICE_TYPES[clean(r[typeCol]).toLowerCase()]) || sheetType;
                if (!type) continue;
                const cells = [];
                for (let c = 0; c < head.length; c++) {
                    if (c === nameCol || c === typeCol || !head[c] || PRICE_INFO_COL.test(head[c])) continue;
                    cells.push([head[c], r[c]]);
                }
                items.push({ type, name, cells });
            }
        }
        return { items, ignored };
    }

    async function importPrices(file) {
        if (!file) return;
        if (!canWrite()) { _priceMsg = { type: 'error', text: 'Only admin, manager or owner can save prices.' }; return render(); }
        _busy = true; _priceMsg = null; render();
        try {
            await loadCats();
            const wb = await readWorkbook(file);
            const catByName = new Map(_cats.map(c => [clean(c.category_name).toLowerCase(), c.id]));
            const parsed = parsePriceWorkbook(wb);
            if (!parsed.items.length) throw new Error(`No services found in ${file.name}. Use the "Download list" or "Full price review sheet" file: it needs a "Service name" column and either a "Type" column or sheets named Lab, Pathology, Scan, Intervention Radiology, Medication.`);
            // 1. create the services of the IR / Medication rows that are not in the catalog yet
            const toCreate = uniqueBy(parsed.items.filter(i => CREATE_FROM_SHEET.has(i.type)).map(i => ({ service_type: i.type, service_name: i.name })), r => r.service_type + '|' + r.service_name);
            if (toCreate.length) {
                try { await upsert('service_catalog', 'service_type,service_name', toCreate, true); }
                catch (e) { throw new Error('Could not add Intervention Radiology / Medication services to the catalog (' + ((e.response && e.response.data && e.response.data.message) || e.message) + '). The service_catalog.service_type column may only allow LAB, PA and SCAN: widen that check first.'); }
            }
            const cat = await fetchAll(`service_catalog?select=id,service_type,service_name&order=id.asc`);
            const idByKey = new Map(cat.map(c => [c.service_type + '|' + clean(c.service_name), c.id]));
            // current price per service + category, so unchanged cells are not rewritten
            const latest = new Map();
            (await fetchAll(`service_prices?select=catalog_id,financial_category_id,price,effective_from&order=effective_from.desc,id.desc`))
                .forEach(p => { const k = p.catalog_id + '|' + p.financial_category_id; if (!latest.has(k)) latest.set(k, p.price); });
            const eff = thisYearStart(), contracts = _cats.filter(c => ![HIO_ID, SF_ID, UHIA_ID, ECO_ID].includes(c.id));
            const out = [], queued = new Set(), unknownHdr = new Set(), unknownNames = [];
            let blank = 0, unchanged = 0, viaEco = 0;
            const push = (cid, catId, price) => { const k = cid + '|' + catId; if (queued.has(k)) return false; queued.add(k); out.push({ catalog_id: cid, financial_category_id: catId, price, effective_from: eff }); return true; };
            for (const it of parsed.items) {
                const cid = idByKey.get(it.type + '|' + it.name);
                if (!cid) { unknownNames.push(it.name); continue; }
                const given = new Map();
                for (const [h, v] of it.cells) {
                    const catId = catByName.get(clean(h).toLowerCase());
                    if (!catId) { unknownHdr.add(h); continue; }
                    const p = toNum(v); if (p == null || v === '') { blank++; continue; }
                    if (p < 0) continue;
                    if (p === 0) { blank++; continue; }   // 0 means "no price" in this app (see missingCats): never saved, never overwrites a real price
                    given.set(catId, p);
                }
                let ecoChanged = false;
                given.forEach((p, catId) => {
                    const old = latest.get(cid + '|' + catId);
                    if (old != null && Number(old) === p) unchanged++;
                    else if (push(cid, catId, p) && catId === ECO_ID) ecoChanged = true;
                });
                // a new / changed Economy price also fills the contract categories, but never overwrites a price they already have or one given in the sheet
                const eco = ecoChanged ? given.get(ECO_ID) : 0;
                if (eco > 0) contracts.forEach(c => { if (!given.has(c.id) && latest.get(cid + '|' + c.id) == null && push(cid, c.id, eco)) viaEco++; });
            }
            if (out.length) await upsert('service_prices', 'catalog_id,financial_category_id,effective_from', out);
            _missing = null; _prices = null;
            _priceMsg = { type: out.length ? 'ok' : 'warn', text: `${fmt(out.length)} prices saved (effective ${eff}; change effective_from in the table for mid-year changes)` + (viaEco ? `, ${fmt(viaEco)} of them contract categories filled from Economy` : '') + '. ' +
                (unchanged ? `${fmt(unchanged)} cells already had that price. ` : '') + `${fmt(blank)} blank cells skipped. ` +
                (!out.length && !unchanged ? 'Type prices into the empty cells and upload again. ' : '') +
                (toCreate.length ? `${fmt(toCreate.length)} IR/medication services ensured in the catalog. ` : '') +
                (unknownHdr.size ? `Columns not matching any financial category: ${[...unknownHdr].join(', ')}. ` : '') +
                (unknownNames.length ? `${fmt(unknownNames.length)} service names not in the catalog were ignored (e.g. ${unknownNames.slice(0, 3).join(' · ')}). ` : '') +
                (parsed.ignored.length ? `Sheets ignored: ${parsed.ignored.join(', ')}.` : '') };
        } catch (e) { _priceMsg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; }
        _busy = false; render();
        if (_tab === 'prices' && !_missing) loadMissing();
    }

    // ── Services that still need a price (type the price in, it is saved where the leakage monitor reads it) ──
    async function loadMissing() {
        if (_missLoading) return; _missLoading = true; _missing = null; render();
        try {
            await loadCats();
            const [cat, pr] = await Promise.all([
                fetchAll(CAT_FIELDS),
                fetchAll(`service_prices?select=catalog_id,financial_category_id,price,effective_from&order=effective_from.desc,id.desc`),
            ]);
            _prices = new Map();
            pr.forEach(p => { const k = p.catalog_id + '|' + p.financial_category_id; if (!_prices.has(k)) _prices.set(k, p.price); });
            _missing = cat;
        } catch (e) { _priceMsg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; _missing = []; }
        _missLoading = false; render();
    }
    const missingCats = (c) => CORE_CATS.filter(k => !(_prices.get(c.id + '|' + k.id) > 0)).map(k => k.id);
    function missingList() {
        const q = clean(_missFilter.q).toLowerCase();
        return (_missing || []).filter(c => (_missFilter.type === 'ALL' || c.service_type === _missFilter.type) &&
            (!q || c.service_name.toLowerCase().includes(q)) &&
            (_missFilter.only === 'all' || missingCats(c).length));
    }
    window._ingMissFilter = (k, v) => { _missFilter[k] = v; _missLimit = 100; render(); };
    window._ingMissMore = () => { _missLimit += 200; render(); };
    window._ingMissReload = () => { _missing = null; loadMissing(); };
    window._ingAddIr = async function () {
        if (!canWrite()) return;
        _busy = true; _priceMsg = null; render();
        try {
            await upsert('service_catalog', 'service_type,service_name', IR_SERVICES.map(n => ({ service_type: 'IR', service_name: n })), true);
            _priceMsg = { type: 'ok', text: 'Interventional radiology services are in the catalog. Type their prices in the list below.' };
            _missing = null; await loadMissing();
        } catch (e) { _priceMsg = { type: 'error', text: 'Could not add IR services: ' + ((e.response && e.response.data && e.response.data.message) || e.message) + ' (service_catalog.service_type may need to allow IR and MED).' }; }
        _busy = false; render();
    };
    async function savePriceRows(catalogIds) {
        if (!canWrite()) { _priceMsg = { type: 'error', text: 'Only admin, manager or owner can save prices.' }; return render(); }
        const eff = thisYearStart(), out = [], others = _cats.filter(c => ![HIO_ID, SF_ID, UHIA_ID, ECO_ID].includes(c.id));
        for (const cid of catalogIds) {
            let ecoNew = null;
            for (const k of CORE_CATS) {
                const el = document.getElementById(`ingP_${cid}_${k.id}`); if (!el || el.value === '') continue;
                const v = toNum(el.value); if (v == null || v < 0) continue;
                const old = _prices.get(cid + '|' + k.id);
                if (old != null && Number(old) === v) continue;
                out.push({ catalog_id: cid, financial_category_id: k.id, price: v, effective_from: eff });
                if (k.id === ECO_ID) ecoNew = v;
            }
            // every contract category follows Economy, but never overwrites a price it already has
            if (ecoNew != null) others.forEach(c => { if (_prices.get(cid + '|' + c.id) == null) out.push({ catalog_id: cid, financial_category_id: c.id, price: ecoNew, effective_from: eff }); });
        }
        if (!out.length) { _priceMsg = { type: 'warn', text: 'Nothing new to save.' }; return render(); }
        _busy = true; _priceMsg = null; render();
        try {
            await upsert('service_prices', 'catalog_id,financial_category_id,effective_from', out);
            out.forEach(r => _prices.set(r.catalog_id + '|' + r.financial_category_id, r.price));
            _priceMsg = { type: 'ok', text: `${fmt(out.length)} prices saved.` };
        } catch (e) { _priceMsg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message }; }
        _busy = false; render();
    }
    window._ingSavePrice = (cid) => savePriceRows([cid]);
    window._ingSaveShown = () => savePriceRows(missingList().slice(0, _missLimit).map(c => c.id));
    window._ingMissExport = function () {
        const list = missingList();
        const aoa = [['Type', 'Service name', 'Missing', ...CORE_CATS.map(k => k.label)]];
        list.forEach(c => aoa.push([SERVICE_TYPE_LABEL[c.service_type] || c.service_type, c.service_name,
            missingCats(c).map(id => CORE_CATS.find(k => k.id === id).label).join(', '), ...CORE_CATS.map(k => _prices.get(c.id + '|' + k.id) ?? '')]));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Needs price');
        XLSX.writeFile(wb, 'services_needing_price.xlsx');
    };
    function missingView() {
        if (_missLoading || !_missing) return `<div class="text-sm text-gray-500 mt-5">Loading services…</div>`;
        const all = _missing, list = missingList(), shown = list.slice(0, _missLimit);
        const incomplete = all.filter(c => missingCats(c).length);
        const typeOpt = (v, l) => `<option value="${v}" ${_missFilter.type === v ? 'selected' : ''}>${l}</option>`;
        const by = {}; incomplete.forEach(c => { by[c.service_type] = (by[c.service_type] || 0) + 1; });
        const counts = Object.keys(by).map(t => `${SERVICE_TYPE_LABEL[t] || t}: <b>${fmt(by[t])}</b>`).join(' · ');
        const inp = (c, k) => { const cur = _prices.get(c.id + '|' + k.id); const miss = !(cur > 0);
            return `<input id="ingP_${c.id}_${k.id}" type="number" step="0.01" min="0" value="${cur != null ? esc(cur) : ''}" placeholder="${miss ? 'missing' : ''}" class="border rounded px-2 py-1 text-xs w-24 text-right ${miss ? 'bg-amber-50 border-amber-300' : ''}" ${canWrite() ? '' : 'disabled'}>`; };
        return `<div class="mt-6 border-t pt-4">
            <div class="font-semibold">Services that still need a price</div>
            <div class="text-xs text-gray-600 mt-1">${incomplete.length ? `${fmt(incomplete.length)} services miss at least one of the four prices. ${counts}` : '<span class="text-emerald-700">Every service in the catalog has all four prices.</span>'}
            Contract categories take the Economy price automatically when you save Economy. Leakage findings for these services stay "no price on file" until a price is saved.</div>
            <div class="flex gap-2 items-center flex-wrap mt-3">
                <select class="border rounded px-2 py-1.5 text-sm" onchange="_ingMissFilter('type', this.value)">${typeOpt('ALL', 'All types')}${Object.keys(SERVICE_TYPE_LABEL).map(t => typeOpt(t, SERVICE_TYPE_LABEL[t])).join('')}</select>
                <select class="border rounded px-2 py-1.5 text-sm" onchange="_ingMissFilter('only', this.value)"><option value="incomplete" ${_missFilter.only === 'incomplete' ? 'selected' : ''}>Only incomplete</option><option value="all" ${_missFilter.only === 'all' ? 'selected' : ''}>All services</option></select>
                <input class="border rounded px-2 py-1.5 text-sm w-56" placeholder="Search service name" value="${esc(_missFilter.q)}" onchange="_ingMissFilter('q', this.value)">
                <button class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingMissExport()">Download list</button>
                <button class="px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingMissReload()">Reload</button>
                <button class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm disabled:opacity-50" onclick="_ingSaveShown()" ${_busy || !canWrite() ? 'disabled' : ''}>Save all typed prices on this page</button>
            </div>
            <div class="overflow-x-auto mt-3"><table class="w-full text-sm"><thead class="text-xs text-gray-500 text-left"><tr><th class="px-2 py-1">Service</th>${CORE_CATS.map(k => `<th class="px-2 py-1 text-right">${k.label}${k.hint ? `<div class="font-normal text-gray-400">${k.hint}</div>` : ''}</th>`).join('')}<th></th></tr></thead><tbody>
            ${shown.map(c => `<tr class="border-t"><td class="px-2 py-1.5">${esc(c.service_name)}<div class="text-xs text-gray-400">${esc(SERVICE_TYPE_LABEL[c.service_type] || c.service_type)}</div></td>${CORE_CATS.map(k => `<td class="px-2 py-1.5 text-right">${inp(c, k)}</td>`).join('')}<td class="px-2 py-1.5"><button class="px-2 py-1 rounded bg-emerald-600 text-white text-xs" onclick="_ingSavePrice(${c.id})" ${_busy || !canWrite() ? 'disabled' : ''}>Save</button></td></tr>`).join('') || '<tr><td class="px-2 py-3 text-gray-500" colspan="6">Nothing to show.</td></tr>'}
            </tbody></table></div>
            ${list.length > shown.length ? `<button class="mt-3 px-3 py-1.5 rounded-lg bg-gray-100 text-sm" onclick="_ingMissMore()">Show more (${fmt(list.length - shown.length)} left)</button>` : ''}</div>`;
    }
    window._ingPriceTemplate = () => downloadPriceTemplate().catch(e => { _priceMsg = { type: 'error', text: e.message }; render(); });
    window._ingPriceFile = (f) => importPrices(f);

    // ── UI ──────────────────────────────────────────────────────────────────
    window._ingTab = async function (t) {
        _tab = t; _msg = null; render();
        try {
            if (t === 'unlinked' && !_unlinked) await loadUnlinked();
            if (t === 'history' && !_batches) await loadBatches();
            if (t === 'prices' && !_missing) loadMissing();
        } catch (e) { _msg = { type: 'error', text: e.message }; }
        render();
    };
    window._ingSource = (s) => { _source = s; _parsed = null; _summary = null; _check = null; _chkTok++; _fileName = ''; _msg = null; _pharmacyPicked = false; render(); };
    window._ingPharmacy = (k) => { _pharmacy = k || null; _pharmacyPicked = true; reparsePharmacy(); render(); };
    window._ingFile = (f) => onFile(f);
    window._ingCommit = commit;
    window._ingCancel = () => { _parsed = null; _summary = null; _check = null; _chkTok++; _fileName = ''; _pharmacy = null; _pharmacyPicked = false; render(); };

    // ── Look & feel ─────────────────────────────────────────────────────────
    // Self-contained stylesheet (scoped under .ing) so the page looks the same whatever CSS the host loads.
    const ING_CSS = `
.ing{--ink:#0f172a;--mute:#64748b;--soft:#94a3b8;--line:#e5e7f0;--bg:#f5f6fb;--card:#fff;--acc:#4f46e5;--acc2:#7c3aed;--accbg:#eef0ff;--ok:#059669;--okbg:#ecfdf5;--warn:#b45309;--warnbg:#fffbeb;--bad:#dc2626;--badbg:#fef2f2;
 font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Tahoma,"Noto Sans Arabic",sans-serif;color:var(--ink);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased}
.ing,.ing *{box-sizing:border-box}
.ing h2,.ing h3,.ing p{margin:0}
.ing svg{flex:none}
.ing-hero{display:flex;gap:20px;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;padding:26px 28px;border-radius:20px;color:#fff;margin-bottom:18px;
 background:radial-gradient(900px 260px at 95% -30%,rgba(255,255,255,.22),transparent 60%),radial-gradient(500px 200px at 0% 120%,rgba(236,72,153,.25),transparent 60%),linear-gradient(120deg,#312e81 0%,#4f46e5 55%,#7c3aed 100%);
 box-shadow:0 14px 34px -14px rgba(79,70,229,.6)}
.ing-hero h2{font-size:25px;font-weight:700;letter-spacing:-.015em;margin:3px 0 5px}
.ing-hero p{opacity:.82;max-width:540px;font-size:13.5px}
.ing-eyebrow{text-transform:uppercase;letter-spacing:.16em;font-size:10.5px;font-weight:700;opacity:.7}
.ing-pills{display:flex;gap:10px;flex-wrap:wrap}
.ing-pill{background:rgba(255,255,255,.13);border:1px solid rgba(255,255,255,.24);backdrop-filter:blur(8px);padding:9px 16px;border-radius:14px;font-size:11.5px;min-width:96px}
.ing-pill b{display:block;font-size:20px;line-height:1.15;font-weight:700}
.ing-tabs{display:inline-flex;gap:4px;padding:4px;background:#e8eaf5;border-radius:14px;margin-bottom:18px;flex-wrap:wrap}
.ing-tab{display:inline-flex;align-items:center;gap:8px;padding:9px 16px;border-radius:10px;font:inherit;font-weight:600;color:var(--mute);border:0;background:transparent;cursor:pointer;transition:all .15s}
.ing-tab:hover{color:var(--ink)}
.ing-tab.on{background:#fff;color:var(--acc);box-shadow:0 1px 2px rgba(15,23,42,.08),0 6px 14px -6px rgba(15,23,42,.18)}
.ing-count{background:var(--acc);color:#fff;border-radius:99px;font-size:11px;padding:0 8px;line-height:18px;font-weight:700}
.ing-card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:22px;box-shadow:0 1px 2px rgba(15,23,42,.04),0 12px 30px -20px rgba(15,23,42,.25);margin-bottom:18px}
.ing-card-h{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:14px}
.ing-title{font-size:16px;font-weight:700;letter-spacing:-.01em}
.ing-sub{color:var(--mute);font-size:13px;max-width:640px;margin-top:3px}
.ing-lead{color:var(--mute);font-size:13px;margin:2px 0 14px;max-width:760px}
.ing-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.ing-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:9px 15px;border-radius:11px;border:1px solid transparent;font:inherit;font-size:13px;font-weight:600;cursor:pointer;transition:all .15s;white-space:nowrap;text-decoration:none}
.ing-btn:disabled,.ing-btn.is-disabled{opacity:.5;cursor:not-allowed}
.ing-btn-primary{background:linear-gradient(135deg,var(--acc),var(--acc2));color:#fff;box-shadow:0 6px 16px -8px rgba(79,70,229,.8)}
.ing-btn-primary:hover:not(:disabled){filter:brightness(1.08);transform:translateY(-1px)}
.ing-btn-ok{background:var(--ok);color:#fff;box-shadow:0 6px 16px -8px rgba(5,150,105,.8)}
.ing-btn-ok:hover:not(:disabled){filter:brightness(1.07);transform:translateY(-1px)}
.ing-btn-ghost{background:#fff;border-color:var(--line);color:var(--ink)}
.ing-btn-ghost:hover:not(:disabled){border-color:#c7cbe0;background:#fafbff}
.ing-btn-sm{padding:6px 11px;font-size:12px;border-radius:9px}
.ing-filebtn input{display:none}
.ing-input,.ing-select{font:inherit;font-size:13px;border:1px solid var(--line);background:#fff;color:var(--ink);border-radius:10px;padding:8px 11px;outline:none;transition:all .15s;min-width:0}
.ing-input:focus,.ing-select:focus{border-color:var(--acc);box-shadow:0 0 0 3px rgba(79,70,229,.15)}
.ing-search{position:relative;display:inline-flex;align-items:center}
.ing-search svg{position:absolute;left:10px;color:var(--soft);pointer-events:none}
.ing-search .ing-input{padding-left:32px;width:250px}
.ing-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin-bottom:16px}
.ing-tile{text-align:left;border:1.5px solid var(--line);background:#fff;border-radius:14px;padding:14px 16px;cursor:pointer;font:inherit;color:inherit;display:flex;gap:12px;align-items:flex-start;transition:all .15s}
.ing-tile:hover{border-color:#c7cbe0;transform:translateY(-1px)}
.ing-tile.on{border-color:var(--acc);background:var(--accbg);box-shadow:0 0 0 3px rgba(79,70,229,.1)}
.ing-tile-ico{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:#f0f1f8;color:var(--mute)}
.ing-tile.on .ing-tile-ico{background:var(--acc);color:#fff}
.ing-tile b{display:block;font-size:14px}.ing-tile span span{display:block;color:var(--mute);font-size:12px;margin-top:1px}
.ing-drop{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;text-align:center;padding:30px 20px;border:2px dashed #cdd1e6;border-radius:16px;background:linear-gradient(180deg,#fafbff,#f3f4fc);transition:all .18s;cursor:pointer}
.ing-drop:hover,.ing-drop.is-over,.ing-drop:focus-within{border-color:var(--acc);background:var(--accbg);transform:translateY(-1px)}
.ing-drop input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.ing-drop.is-disabled{opacity:.55;pointer-events:none}
.ing-drop-ico{width:46px;height:46px;border-radius:14px;display:grid;place-items:center;background:#fff;color:var(--acc);box-shadow:0 4px 14px -6px rgba(79,70,229,.5);margin-bottom:6px}
.ing-drop-t{font-weight:700;font-size:14.5px}.ing-drop-h{color:var(--mute);font-size:12.5px}
.ing-drop.compact{padding:16px;flex-direction:row;gap:12px;text-align:left;justify-content:flex-start}.ing-drop.compact .ing-drop-ico{margin:0;width:38px;height:38px}
.ing-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:16px}
.ing-stat{position:relative;border:1px solid var(--line);border-radius:14px;padding:14px 16px 13px;background:#fff;overflow:hidden}
.ing-stat:before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--soft)}
.ing-stat.ok:before{background:var(--ok)}.ing-stat.warn:before{background:#f59e0b}.ing-stat.bad:before{background:var(--bad)}.ing-stat.acc:before{background:var(--acc)}
.ing-stat-l{font-size:11.5px;font-weight:600;color:var(--mute);text-transform:uppercase;letter-spacing:.06em}
.ing-stat-v{font-size:25px;font-weight:700;letter-spacing:-.02em;line-height:1.2;margin-top:2px}
.ing-stat-s{font-size:12px;color:var(--mute);margin-top:2px}
.ing-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:99px;font-size:11.5px;font-weight:600;line-height:18px;white-space:nowrap}
.ing-badge.ok{background:var(--okbg);color:#047857}.ing-badge.warn{background:var(--warnbg);color:var(--warn)}.ing-badge.bad{background:var(--badbg);color:#b91c1c}.ing-badge.mute{background:#f1f2f8;color:var(--mute)}.ing-badge.acc{background:var(--accbg);color:var(--acc)}
.ing-chips{display:flex;gap:8px;flex-wrap:wrap}
.ing-chip{border:1px solid var(--line);background:#fff;border-radius:99px;padding:6px 13px;font:inherit;font-size:12.5px;font-weight:600;color:var(--mute);cursor:pointer;transition:all .15s;display:inline-flex;gap:7px;align-items:center}
.ing-chip:hover{border-color:#c7cbe0;color:var(--ink)}.ing-chip.on{background:var(--ink);border-color:var(--ink);color:#fff}
.ing-chip i{font-style:normal;opacity:.65;font-weight:700}
.ing-banner{display:flex;gap:11px;align-items:flex-start;padding:13px 16px;border-radius:13px;font-size:13.5px;margin-bottom:16px;border:1px solid}
.ing-banner.ok{background:var(--okbg);border-color:#a7f3d0;color:#065f46}.ing-banner.warn{background:var(--warnbg);border-color:#fde68a;color:#92400e}.ing-banner.error{background:var(--badbg);border-color:#fecaca;color:#991b1b}
.ing-banner svg{margin-top:2px}
.ing-note{background:#f8f9fe;border:1px solid var(--line);border-radius:14px;padding:14px 16px;font-size:13px;color:var(--mute);margin-top:14px}
.ing-note b{color:var(--ink)}
.ing-tablewrap{overflow-x:auto;border:1px solid var(--line);border-radius:14px}
.ing-table{width:100%;border-collapse:collapse;font-size:13px}
.ing-table th{position:sticky;top:0;background:#f8f9fd;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.07em;color:var(--mute);font-weight:700;padding:10px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
.ing-table td{padding:10px 12px;border-bottom:1px solid #eef0f7;vertical-align:middle}
.ing-table tr:last-child td{border-bottom:0}
.ing-table tbody tr:hover td{background:#fafbff}
.ing-table .r{text-align:right}.ing-table .c{text-align:center}
.ing-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--mute)}
.ing-name{font-weight:600}
.ing-dim{color:var(--soft);font-size:12px}
.ing-sys{display:flex;align-items:center;gap:10px;margin:22px 0 10px}
.ing-sys:first-of-type{margin-top:6px}
.ing-dot{width:10px;height:10px;border-radius:50%}
.ing-steps{display:flex;gap:6px;align-items:center;margin-bottom:18px;flex-wrap:wrap}
.ing-step{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;color:var(--soft)}
.ing-step i{font-style:normal;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;background:#eceef7;color:var(--mute);font-size:12px}
.ing-step.on{color:var(--ink)}.ing-step.on i{background:var(--acc);color:#fff}.ing-step.done i{background:var(--ok);color:#fff}
.ing-step-line{width:34px;height:2px;background:#e3e5f1;border-radius:2px}
.ing-progress{height:12px;border-radius:99px;background:#e8eaf5;overflow:hidden}
.ing-progress>div{height:100%;border-radius:99px;background:linear-gradient(90deg,var(--acc),var(--acc2));transition:width .25s}
.ing-bar{display:inline-block;width:90px;height:7px;border-radius:99px;background:#fde2e2;overflow:hidden;vertical-align:middle}
.ing-bar>i{display:block;height:100%;background:var(--ok)}
.ing-check{display:flex;gap:9px;align-items:center;font-size:13px;cursor:pointer}
.ing-check input{width:16px;height:16px;accent-color:var(--acc)}
.ing-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;margin-top:14px}
.ing-col{border:1px solid var(--line);border-radius:12px;padding:11px 13px;background:#fff}
.ing-col b{display:flex;gap:7px;align-items:center;font-size:13px}.ing-col span{display:block;color:var(--mute);font-size:12px;margin-top:2px}
.ing-empty{text-align:center;padding:30px;color:var(--mute)}
.ing-empty svg{color:var(--ok);margin-bottom:6px}
@media(max-width:640px){.ing-hero{padding:20px}.ing-search .ing-input{width:100%}.ing-tab{padding:8px 11px}}
/* Older blocks that still use utility classes pick up the same look. */
.ing button.bg-emerald-600{background:var(--ok)!important;border-radius:11px!important;font-weight:600!important;border:0;cursor:pointer}
.ing button.bg-indigo-600{background:linear-gradient(135deg,var(--acc),var(--acc2))!important;border-radius:11px!important;font-weight:600!important;border:0;cursor:pointer;color:#fff}
.ing button.bg-gray-100{background:#fff!important;border:1px solid var(--line)!important;border-radius:11px!important;font-weight:600!important;cursor:pointer;color:var(--ink)}
.ing button.bg-gray-100:hover{border-color:#c7cbe0!important}
.ing button:disabled{opacity:.5;cursor:not-allowed}
.ing select,.ing input:not([type=file]):not([type=checkbox]){font:inherit;border-radius:10px!important;border:1px solid var(--line)!important;outline:none}
.ing input[type=file]{font-size:12.5px;color:var(--mute)}
.ing input[type=file]::file-selector-button{font:inherit;font-weight:600;border:1px solid var(--line);background:#fff;border-radius:10px;padding:7px 13px;margin-right:10px;cursor:pointer}
.ing table th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700}
.ing .border-t{border-color:#eef0f7}
`;
    function ensureStyles() {
        if (document.getElementById('ingStyles')) return;
        const st = document.createElement('style'); st.id = 'ingStyles'; st.textContent = ING_CSS; document.head.appendChild(st);
    }
    const ICON = {
        upload: 'M12 16V4m0 0L8 8m4-4l4 4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3',
        link: 'M10 14a4 4 0 005.66 0l3-3a4 4 0 00-5.66-5.66l-1 1M14 10a4 4 0 00-5.66 0l-3 3a4 4 0 005.66 5.66l1-1',
        review: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
        history: 'M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z',
        tag: 'M7 7h.01M3 11V5a2 2 0 012-2h6l9 9a2 2 0 010 2.8l-5.2 5.2a2 2 0 01-2.8 0L3 11z',
        download: 'M12 4v12m0 0l-4-4m4 4l4-4M4 20h16',
        file: 'M7 3h7l5 5v13a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1zM14 3v5h5',
        check: 'M5 13l4 4L19 7',
        alert: 'M12 9v4m0 4h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z',
        info: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
        search: 'M21 21l-4.3-4.3M10.5 18a7.5 7.5 0 110-15 7.5 7.5 0 010 15z',
        refresh: 'M4 4v6h6M20 20v-6h-6M5.6 15A8 8 0 0018 17.3M18.4 9A8 8 0 006 6.7',
        flask: 'M9 3h6M10 3v6L4.5 19a1.5 1.5 0 001.3 2.2h12.4a1.5 1.5 0 001.3-2.2L14 9V3',
        scan: 'M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M4 12h16',
        pill: 'M10.5 20.5a5 5 0 01-7-7l10-10a5 5 0 017 7zM8.5 8.5l7 7',
        x: 'M6 6l12 12M18 6L6 18',
        user: 'M16 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8z',
    };
    const ico = (n, s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON[n] || ''}"/></svg>`;
    const dropzone = (kind, title, hint, accept, disabled, icon, compact) => `<label class="ing-drop${compact ? ' compact' : ''}${disabled ? ' is-disabled' : ''}" ondragenter="this.classList.add('is-over')" ondragleave="this.classList.remove('is-over')" ondrop="this.classList.remove('is-over')"><input type="file" accept="${accept}" ${disabled ? 'disabled' : ''} onchange="_ingDropped('${kind}', this.files[0]); this.value=''"><span class="ing-drop-ico">${ico(icon || 'upload', 22)}</span><span><span class="ing-drop-t">${title}</span><br><span class="ing-drop-h">${hint}</span></span></label>`;
    const namesBox = () => {
        const pl = _namesPlan, run = _namesRun;
        const plan = pl ? `<div class="ing-note" style="margin-top:10px;background:#f9fafb"><div><b>${esc(pl.file)}</b>: ${fmt(pl.st.rows)} lines read · ${fmt(pl.fileCodes)} pharmacy+code names from ${esc(pl.from)} (${fmt(pl.st.before)} lines before that date, ${fmt(pl.st.otherPharmacy)} from other pharmacies such as Delivery, ${fmt(pl.st.noCode)} without a code, ${fmt(pl.st.noName)} without a name were ignored)</div>
            <div style="margin-top:6px">Saved bills since ${esc(pl.from)}: <b>${fmt(pl.dbBills)}</b> in ${fmt(pl.dbPairs)} pharmacy+code groups.<br><b>${fmt(pl.toUpdate)} bills will get a name</b> (${fmt(pl.targets.length)} groups) · ${fmt(pl.already)} already have it · <span ${pl.noMatchBills ? 'style="color:#b45309"' : ''}>${fmt(pl.noMatchBills)} bills (${fmt2(pl.noMatchValue)} EGP) have a code that is not in the file</span>${pl.unmatched.length ? ` <button class="ing-btn ing-btn-ghost ing-btn-sm" onclick="_ingNamesUnmatchedExport()">Download those codes</button>` : ''}</div>
            <div class="ing-row" style="margin-top:8px"><button class="ing-btn ing-btn-primary ing-btn-sm" onclick="_ingNamesApply()" ${_busy || !pl.toUpdate ? 'disabled' : ''}>Write ${fmt(pl.toUpdate)} names</button></div></div>` : '';
        const prog = run && _busy ? `<div class="ing-dim" style="margin-top:8px">Writing… ${fmt(run.done)} / ${fmt(run.total)} groups${run.fail ? ', ' + fmt(run.fail) + ' failed' : ''}</div>` : '';
        return `<div style="margin-top:10px;border-top:1px solid #e5e7eb;padding-top:10px"><div class="ing-row" style="justify-content:space-between"><div style="max-width:640px"><b>Refresh patient names on saved bills</b><div class="ing-dim">Takes the item-level dispensing file (Patient ID, Patient Name, Date, Pharmacy), keeps Inpatient / Daycare / Outpatient from the date below, and writes each code's name onto its saved bills. Bill values, codes and dates are not changed and nothing is deleted. Shows a plan first.</div>
            <div class="ing-row" style="margin-top:6px;gap:10px"><label>From <input type="date" value="${esc(_namesFrom)}" onchange="_ingNamesOpt('from', this.value)" ${_busy ? 'disabled' : ''}></label><label><input type="checkbox" ${_namesAll ? 'checked' : ''} onchange="_ingNamesOpt('all', this.checked)" ${_busy ? 'disabled' : ''}> also replace names that are already there and differ</label></div></div>${fileBtn('names', 'Choose names file', '.xlsx,.xls', _busy || !canWrite())}</div>${plan}${prog}</div>`;
    };
    const fileBtn = (kind, label, accept, disabled) => `<label class="ing-btn ing-btn-ghost ing-btn-sm ing-filebtn${disabled ? ' is-disabled' : ''}">${ico('file', 14)} ${label}<input type="file" accept="${accept}" ${disabled ? 'disabled' : ''} onchange="_ingDropped('${kind}', this.files[0]); this.value=''"></label>`;
    window._ingDropped = (kind, f) => { if (!f) return; const fn = { map: window._ingMapFile, upload: window._ingFile, codemap: window._ingCodeMapFile, ref: window._ingRefFile, names: window._ingNamesFile, price: window._ingPriceFile, newpat: window._ingNewPatFile }[kind]; if (fn) fn(f); };
    const card = (label, value, sub, tone) => `<div class="ing-stat ${tone || ''}"><div class="ing-stat-l">${label}</div><div class="ing-stat-v">${value}</div>${sub ? `<div class="ing-stat-s">${sub}</div>` : ''}</div>`;
    const banner = (m) => !m ? '' : `<div class="ing-banner ${m.type === 'ok' ? 'ok' : m.type === 'warn' ? 'warn' : 'error'}">${ico(m.type === 'ok' ? 'check' : 'alert', 18)}<div>${esc(m.text)}</div></div>`;
    const SRC_LABEL = { LAB: 'Lab + Pathology', RIS: 'Scan (HIS)', PHARM: 'Pharmacy bills', EMR: 'Patients (EMR numbers)' };

    function emrPreview(s, ck, warn) {
        const r = ck && ck.ok && ck.emr ? ck.emr : null;
        const w = r ? r.new + r.changed + r.same : 0;
        const go = `<div class="mt-4 flex gap-2 flex-wrap">
            <button class="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50" onclick="_ingCommit()" ${_busy || !r ? 'disabled' : ''}>${_busy ? 'Saving…' : r && r.new + r.changed === 0 ? 'Nothing new to save' : 'Save EMR mapping'}</button>
            <button class="px-4 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingCancel()">Cancel</button>
            ${r && r.issues.length ? `<button class="px-4 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingEmrIssuesExport()">Download issues (${fmt(r.issues.length)})</button>` : ''}</div>`;
        if (!r) return `${warn}${ck && !ck.ok ? `<div class="ing-banner error">${ico('alert', 18)}<div>Could not check the file against the patients table (${esc(ck.msg)}). Run 02_emr_scan_mapping.sql first, then reload the page.</div></div>` : '<div class="ing-lead" style="margin-top:12px">Checking the file against the patients table…</div>'}`;
        return `${warn}<div class="ing-grid">
            ${card('New EMR numbers', fmt(r.new), 'will be added')}
            ${card('Already correct', fmt(r.same), 'no change')}
            ${card('Moved to another patient', fmt(r.changed), r.changed ? 'the national id now points elsewhere: check the issues file' : 'none')}
            ${card('Not mapped', fmt(r.no_nid + r.nid_not_in_patients), `${fmt(r.no_nid)} no id / passport · ${fmt(r.nid_not_in_patients)} id not in patients table`)}
        </div>
        <div class="text-xs text-gray-600 mt-3">${fmt(s.rows)} MRN rows (${s.from ? s.from + ' → ' + s.to : 'no dates'}) · ${fmt(r.test_skipped)} simulation / test records skipped${s.dupInFile ? ` · ${fmt(s.dupInFile)} repeated MRN removed` : ''}${r.ambiguous ? ` · <b class="text-amber-700">${fmt(r.ambiguous)}</b> ids match more than one patients row (the active one is used)` : ''}. The id used is the National ID, or the passport number when there is no national id.</div>
        <div class="text-xs text-gray-500 mt-1">This was a dry run: nothing is written until you press Save. Saving also gives the saved scan rows of these EMR numbers their national id and re-links them to their patients.</div>${go}`;
    }

    function uploadView() {
        const TILE = { LAB: ['flask', 'Lab + Pathology', 'G-Lab analysis export'], RIS: ['scan', 'Scan (HIS)', 'radiology-worklist-*.xlsx or radiology-portal-results-*.xlsx'], PHARM: ['pill', 'Pharmacy bills', 'Store sales bills'], EMR: ['user', 'Patients · EMR numbers', 'patients-*.xlsx (MRN → national id)'] };
        const tabs = ['LAB', 'RIS', 'PHARM', 'EMR'].map(s => `<button class="ing-tile ${_source === s ? 'on' : ''}" onclick="_ingSource('${s}')"><span class="ing-tile-ico">${ico(TILE[s][0], 18)}</span><span><b>${TILE[s][1]}</b><span>${TILE[s][2]}</span></span></button>`).join('');
        const phSel = _source !== 'PHARM' ? '' : `
            <div class="ing-note" style="margin:0 0 14px"><div class="ing-row"><b>Which pharmacy is this file from?</b>
            <select class="ing-select" onchange="_ingPharmacy(this.value)">
                <option value="">Choose…</option>${PHARMACIES.map(p => `<option value="${p.key}" ${_pharmacy === p.key ? 'selected' : ''}>${p.label}</option>`).join('')}
            </select></div></div>`;
        const mapBox = (_source === 'LAB' || _source === 'EMR') ? '' : _source === 'RIS' ? `
            <div class="ing-note" style="margin:0 0 14px"><b>Scan rows find their patient through the EMR number (MRN).</b> The mapping is the saved patients table of EMR numbers (${_hisMapInfo ? esc(_hisMapInfo) : 'loaded when you choose the file'}). New EMR numbers (new registrations) enter it when you upload the <b>Patients · EMR numbers</b> file: do that first, then the scan file.</div>` : `
            <div class="ing-note" style="margin:0 0 14px"><div class="ing-row" style="justify-content:space-between"><div style="max-width:640px"><b>${_source === 'RIS' ? 'Optional: HIS patients file (MRN + National ID)' : 'Optional: pharmacy code → national ID file'}</b><div>${_source === 'RIS' ? 'For EMR codes the H.I.S -APEXIS- System IDS table does not know yet.' : 'Not needed for codes already mapped in the Review tab: after saving, each bill is linked to its patient through those saved mappings. Use it only to add new codes. This box is not for the bills file.'} Kept in this browser.</div></div>
                <div class="ing-row">${_codeMap.size ? `<span class="ing-badge ok">${fmt(_codeMap.size)} codes loaded</span><button class="ing-btn ing-btn-ghost ing-btn-sm" onclick="_ingCodeMapClear()">Clear</button>` : '<span class="ing-badge mute">none loaded</span>'}${fileBtn('codemap', _codeMap.size ? 'Replace file' : 'Choose file', '.xlsx,.xls', _busy)}</div></div>
                ${_codeMapInfo ? `<div class="ing-dim" style="margin-top:8px">${esc(_codeMapInfo)}</div>` : ''}
                ${_source === 'PHARM' ? `<div class="ing-row" style="justify-content:space-between;margin-top:10px;border-top:1px solid #e5e7eb;padding-top:10px"><div style="max-width:640px"><b>Pharmacy dispensing export (item-level) → code reference</b><div class="ing-dim">The file with Patient ID, National ID and Patient Name per dispensed item. Saves the pharmacy's own code → ID table so wrong saved links can be detected. Adds no bills.</div></div>${fileBtn('ref', 'Load reference file', '.xlsx,.xls', _busy || !canWrite())}</div>` : ''}
                ${_source === 'PHARM' ? namesBox() : ''}
            </div>`;
        const drop = dropzone('upload', _source === 'EMR' ? 'Drop the patients export here' : _source === 'RIS' ? 'Drop the radiology worklist or portal results here' : 'Drop the department file here', 'or click to browse · .xlsx or .xls', '.xlsx,.xls', _busy, 'upload');
        let preview = '';
        if (_summary) {
            const s = _summary, ck = _check;
            let warn = '';
            const left = Object.entries(s.unknownDept || {});
            if (left.length) warn = `<div class="rounded-lg px-4 py-3 text-sm mb-3 bg-red-50 text-red-700 border border-red-200"><b>${fmt(left.reduce((t, [, n]) => t + n, 0))} test lines are NOT being loaded</b> because their Lab Department value is not recognised: ${left.map(([k, n]) => `"${esc(k)}" (${fmt(n)})`).join(', ')}.</div>`;
            if (s.source === 'PHARM' && s.labels) {
                const labelKeys = Object.keys(s.labels);
                const mismatch = labelKeys.some(l => { const p = PHARMACIES.find(p => p.hint.test(l)); return p && p.key !== _pharmacy; });
                if (mismatch) warn = `<div class="rounded-lg px-4 py-3 text-sm mb-3 bg-amber-50 text-amber-800 border border-amber-200">The file's own store name says <b>${esc(labelKeys.join(', '))}</b>, but you chose <b>${esc(PHARMACIES.find(p => p.key === _pharmacy).label)}</b>. Your choice is what gets saved. Check it before saving.</div>`;
            }
            if (ck && !ck.ok) warn += `<div class="rounded-lg px-4 py-3 text-sm mb-3 ${_source === 'PHARM' ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}">Could not check the database for duplicates (${esc(ck.msg)}). ${_source === 'PHARM' || _source === 'RIS' ? 'Saving is blocked: reload the page and upload the file again.' : 'The database will still reject rows it already has when you save.'}</div>`;
            const money = (v) => s.total != null ? ` · EGP ${fmt2(v)}` : '';
            const newN = ck && ck.ok ? ck.fresh.length : null, dbN = ck && ck.ok ? ck.dups.length : null;
            const newVal = ck && ck.ok && s.total != null ? ck.fresh.reduce((t, b) => t + b.total_value, 0) : null;
            const dbVal = ck && ck.ok && s.total != null ? ck.dups.reduce((t, b) => t + b.total_value, 0) : null;
            const checking = !ck ? 'checking database…' : '';
            const rejN = (ck && ck.ok ? ck.dups.length : 0) + s.dupInFile + (s.noCode || 0) + (s.zeroRefunds || 0);
            if (s.source === 'EMR') preview = emrPreview(s, ck, warn); else
            preview = `${warn}
            <div class="ing-grid">
                ${card('New rows to save', newN == null ? '…' : fmt(newN), newN == null ? checking : esc(s.detail) + (newVal != null ? ` · EGP ${fmt2(newVal)}` : ''))}
                ${card('Already in database', dbN == null ? '…' : fmt(dbN), dbN == null ? checking : 'rejected as duplicates' + (dbVal != null ? ` · EGP ${fmt2(dbVal)}` : ''))}
                ${card('Repeated inside file', fmt(s.dupInFile), 'removed' + (s.total != null ? ` · EGP ${fmt2(s.dupValue)}` : ''))}
                ${card('Period', s.from ? s.from + ' → ' + s.to : '—', `${fmt(s.rows)} rows after removing repeats`)}
            </div>
            ${s.zeroRefunds ? `<div class="text-xs text-gray-600 mt-3">${fmt(s.zeroRefunds)} bills with value 0 are refunds and were ignored (listed in the download below).</div>` : ''}
            ${s.source === 'RIS' && s.wl ? `<div class="text-xs text-gray-600 mt-3">Worklist status · ${Object.entries(s.byStatus || {}).map(([k, v]) => `<b>${esc(k)}</b> ${fmt(v)}`).join(' · ')}. Visit type · ${Object.entries(s.byDept || {}).map(([k, v]) => `<b>${esc(k)}</b> ${fmt(v)}`).join(' · ')}.</div>
            ${ck && ck.ok && ck.statusChanged != null ? `<div class="text-xs mt-1 ${ck.statusChanged ? 'text-indigo-700' : 'text-gray-500'}"><b>${fmt(ck.statusChanged)}</b> orders already saved have a new status / approval / report-ready in this file; they are refreshed when you save (nothing is duplicated).</div>` : ''}` : ''}
            ${s.source === 'RIS' && ck && ck.ok && ck.crossDup ? `<div class="text-xs text-indigo-700 mt-1"><b>${fmt(ck.crossDup)}</b> scans are already saved from the other HIS format (same EMR number and service, within ${TWIN_MAX_DAYS} days): they are not saved twice.</div>` : ''}
            ${s.source === 'RIS' && ck && ck.ok && ck.toComplete && ck.toComplete.length ? `<div class="text-xs text-indigo-700 mt-1"><b>${fmt(ck.toComplete.length)}</b> saved scans have a ready result in this file and will be marked Completed.</div>` : ''}
            ${s.source === 'RIS' && s.portalRows && !s.wl ? '<div class="text-xs text-gray-600 mt-3">Portal results: rows are saved as Completed. The file has no order time, so the scan date is the Ready date (Cairo).</div>' : ''}
            ${s.source === 'RIS' && s.portalRows ? `<div class="text-xs mt-3 ${s.noId ? 'text-amber-700' : 'text-emerald-700'}">${s.wl ? 'Worklist' : 'HIS scan file'}: ${fmt(s.portalRows)} rows. National ID found for <b>${fmt(s.rows - s.noId)}</b> of ${fmt(s.rows)} (EMR number → patient). ${_hisMapInfo ? esc(_hisMapInfo) : ''}${s.noId ? ` <b>${fmt(s.missingCodes)}</b> EMR numbers are not in the mapping yet (${fmt(s.noId)} rows): they are saved anyway and stay unlinked until the Patients · EMR numbers file containing them is uploaded (the page then fills their national id and links them). <button class="underline" onclick="_ingMissingCodesExport()">Download these EMR numbers</button>.` : ''}</div>` : ''}
            ${s.source === 'RIS' && ck && ck.ok && ck.newServices && ck.newServices.length ? `<div class="text-xs text-indigo-700 mt-2"><b>${fmt(ck.newServices.length)}</b> service names are new to the catalog (e.g. ${ck.newServices.slice(0, 3).map(x => esc(x.name)).join(' · ')}). They are added on save and need prices in <b>Price lists</b>. <button class="underline" onclick="_ingNewServicesExport()">Download the list</button></div>` : ''}
            ${s.source === 'PHARM' && Object.keys(s.stores || {}).length ? `<div class="text-xs mt-2 ${Object.keys(s.stores).length > 1 ? 'text-amber-700' : 'text-gray-600'}">Store column in the file: ${Object.entries(s.stores).map(([k, v]) => `<b>${esc(k)}</b> (${fmt(v.bills)} bills, EGP ${fmt(v.value)})`).join(' · ')}.${Object.keys(s.stores).length > 1 ? ' <b>More than one store is in this file but all of it will be saved as the pharmacy chosen above.</b> Split the file per store, or check that this is intended.' : ' Saved with each bill.'}</div>` : ''}
            ${s.source === 'PHARM' && Object.keys(s.statuses || {}).length > 1 ? `<div class="text-xs text-amber-700 mt-2">Status column has several values: ${Object.entries(s.statuses).map(([k, v]) => `<b>${esc(k)}</b> (${fmt(v.bills)} bills, EGP ${fmt(v.value)})`).join(' · ')}. Only value 0 is treated as a refund; check that none of these statuses means cancelled / returned.</div>` : ''}
            ${s.source === 'PHARM' && ck && ck.ok && ck.wrongCodes && ck.wrongCodes.length ? `<div class="text-xs text-red-700 mt-2"><b>${fmt(ck.wrongCodes.length)}</b> patient codes in this file are ALREADY tied to the wrong patient in the database (the pharmacy's own export says otherwise, e.g. ${ck.wrongCodes.slice(0, 2).map(w => esc(w.code + ': ' + (w.patient_name || '') + ' → ' + (w.suggested_name || ''))).join(' · ')}). Their bills will follow the wrong link. Fix them in Leakage monitor → <b>ربط الأكواد</b> first, then save.</div>` : ''}
            ${s.noCode ? `<div class="text-xs text-amber-700 mt-3">${fmt(s.noCode)} bills have no patient code (cash walk-ins) and cannot be linked to a patient, so they are not saved: EGP ${fmt2(s.noCodeValue)} in total. They are listed in the download below.</div>` : ''}
            ${s.source === 'PHARM' && s.rows ? `<div class="text-xs mt-2 ${s.noId ? 'text-amber-700' : 'text-emerald-700'}">National ID: <b>${fmt(s.rows - s.noId)}</b> of ${fmt(s.rows)} bills got one (${fmt(s.viaMap)} from the code→ID file, ${fmt(s.viaCode)} because the code is itself a national ID).${s.noId ? ` <b>${fmt(s.missingCodes)}</b> patient codes (${fmt(s.noId)} bills, EGP ${fmt2(s.missingValue)}) have no national ID: codes already linked by earlier uploads still link, the rest wait in <b>Review</b>. <button class="underline" onclick="_ingMissingCodesExport()">Download these codes</button>, fill the National ID column and load the sheet back above.` : ''}</div>` : ''}
            ${s.byDept && s.source === 'LAB' ? `<div class="text-xs text-gray-600 mt-3">Lab · Pathology visits: <b>${fmt(s.byDept.LAB)}</b> · <b>${fmt(s.byDept.PA)}</b>. Matching route · Lab → Lab dept (Out Patient / Oncology / Day Care): <b>${fmt(s.byRoute.LAB_DEPT)}</b> · Lab → any dept with service type Lab (inpatient): <b>${fmt(s.byRoute.ANY_DEPT_LAB)}</b> · Pathology → Pathology dept: <b>${fmt(s.byRoute.PA_DEPT)}</b>${s.byRoute.NONE ? ` · no route (old file layout): <b>${fmt(s.byRoute.NONE)}</b>` : ''}</div>` : ''}
            ${s.emergency && s.emergency.visits ? `<div class="text-xs mt-1 text-red-700"><b>Emergency lab</b> · ${fmt(s.emergency.visits)} visits (${fmt(s.emergency.tests)} test lines) are saved and judged by their own check <b>ELAB · معمل الطوارئ</b>: matched against revenue saved under the Emergency department (id 7) with service type Lab investigation (id 2).${s.emergency.noId ? ` ${fmt(s.emergency.noId)} of them have no national ID in the file: they link through the G-Lab patient code if it is already registered, otherwise they wait in <b>Review</b>.` : ''}</div>` : ''}
            ${s.source === 'LAB' && ck && ck.ok && ck.emergSaved && (ck.emergSaved.ok || ck.emergSaved.wrong) ? `<div class="text-xs mt-1 ${ck.emergSaved.wrong ? 'text-red-700' : 'text-emerald-700'}">Emergency visits of this file already in the database: <b>${fmt(ck.emergSaved.ok)}</b> saved as Emergency (no re-upload needed: run the leakage check)${ck.emergSaved.wrong ? `, <b>${fmt(ck.emergSaved.wrong)}</b> saved without the Emergency department (ELAB will not see them, and re-uploading does not change saved rows)` : ''}.</div>` : ''}
            ${s.noVisitDept ? `<div class="text-xs text-amber-700 mt-1">${fmt(s.noVisitDept)} lab visits have a blank Department(VisitDoctor); they are treated as inpatient (matched against any department with service type Lab).</div>` : ''}
            ${s.skipped - (s.noCode || 0) > 0 ? `<div class="text-xs text-gray-500 mt-1">${fmt(s.skipped - (s.noCode || 0))} blank or unreadable rows skipped.</div>` : ''}
            ${s.issues.length ? `<div class="text-xs text-amber-700 mt-2">${s.issues.slice(0, 5).map(esc).join('<br>')}</div>` : ''}
            <div class="mt-4 flex gap-2 flex-wrap">
                <button class="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50" onclick="_ingCommit()" ${_busy || !ck ? 'disabled' : ''}>${_busy ? 'Saving…' : newN === 0 ? ((s.wl && ck && ck.statusChanged) || (ck && ck.toComplete && ck.toComplete.length) ? 'Refresh statuses of saved orders' : 'Nothing new to save') : 'Save new rows to database'}</button>
                <button class="px-4 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingCancel()">Cancel</button>
                ${rejN ? `<button class="px-4 py-2 rounded-lg bg-gray-100 text-sm" onclick="_ingRejectedExport()">Download rejected rows (${fmt(rejN)})</button>` : ''}
            </div>`;
        } else if (_parsed && _parsed.pending) {
            preview = `<div class="text-sm text-gray-600 mt-4">Choose the pharmacy above to see the preview.</div>`;
        }
        return `<div class="ing-card">
            <div class="ing-card-h"><div><div class="ing-title">Upload a department file</div><p class="ing-sub">Uploading the same period again is safe: rows already in the database (same id, date and value) are rejected as duplicates, only new rows are added, and patient links are kept.</p></div></div>
            <div class="ing-tiles">${tabs}</div>${phSel}${mapBox}${_source === 'PHARM' ? `<div class="ing-note" style="margin:0 0 14px"><b>Bills file:</b> drop the pharmacy export below as it comes out of the system, <b>.xls</b> with Arabic shown as ?. It is read by position: patient code from <b>column C</b>, date from <b>column E</b>, value from <b>column J</b>, data from row 3. Every other column is ignored.</div>` : ''}${drop}${_busy && !_summary ? '<div class="ing-lead" style="margin-top:12px">Reading file…</div>' : ''}${preview}</div>`;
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
    // ── Bulk-link panel (Review tab) ────────────────────────────────────────
    const SYS_COLOR = { GLAB: '#4f46e5', RIS: '#0891b2', BCONNECT: '#d97706' };
    function mapPanel() {
        const can = canWrite() && !_busy;
        const stage = _mapRun ? 3 : (_mapRaw ? 2 : 1);
        const stp = (n, l) => `<div class="ing-step ${stage === n ? 'on' : stage > n ? 'done' : ''}"><i>${stage > n ? '✓' : n}</i>${l}</div>`;
        const steps = `<div class="ing-steps">${stp(1, 'Choose file')}<div class="ing-step-line"></div>${stp(2, 'Check')}<div class="ing-step-line"></div>${stp(3, 'Link')}</div>`;
        let body = '';
        if (_mapRun) {
            const pct = Math.round(_mapRun.done / _mapRun.total * 100);
            body = `<div class="ing-row" style="justify-content:space-between;margin-bottom:8px"><b>Linking codes…</b><span class="ing-dim">${fmt(_mapRun.done)} of ${fmt(_mapRun.total)} · ${pct}%</span></div>
                <div class="ing-progress"><div style="width:${pct}%"></div></div>
                <div class="ing-lead" style="margin-top:10px">${fmt(_mapRun.ok)} linked so far, ${fmt(_mapRun.rows)} data rows attached. Keep this page open.</div>`;
        } else if (_mapRaw && _mapPlan) {
            const p = _mapPlan, c = p.counts, ready = c.ready || 0, miss = c.noMatch || 0, dead = (c.noPatient || 0) + (c.noNid || 0);
            const willLink = ready + (_mapSkipMissing ? 0 : miss);
            const sevOrder = { noPatient: 0, noNid: 0, noMatch: 1, ready: 2 };
            const sample = p.links.slice().sort((a, b) => (sevOrder[a.status] ?? 3) - (sevOrder[b.status] ?? 3)).slice(0, 10);
            const sheets = _mapRaw.sheets.map(s => s.ignored ? `<span class="ing-badge mute">${esc(s.name)} · ignored (${s.ignored})</span>` : `<span class="ing-badge acc">${esc(s.name)} · ${fmt(s.rows)} rows</span>`).join(' ');
            const sysBadges = Object.keys(p.bySrc).map(k => `<span class="ing-badge" style="background:${SYS_COLOR[k]}18;color:${SYS_COLOR[k]}">${MAP_SYS_LABEL[k]} · ${fmt(p.bySrc[k])}</span>`).join(' ');
            const sysPick = !p.noSrc ? '' : `<div class="ing-banner warn">${ico('alert', 18)}<div><b>${fmt(p.noSrc)} rows have no system.</b> There is no System column and the sheet name is not RIS, GLAB or BCONNECT. Treat them as:
                <select class="ing-select" style="margin-left:8px" onchange="_ingMapDefault(this.value)"><option value="">Choose a system…</option>${Object.keys(MAP_SYS_LABEL).map(k => `<option value="${k}" ${_mapDefault === k ? 'selected' : ''}>${MAP_SYS_LABEL[k]}</option>`).join('')}</select></div></div>`;
            body = `<div class="ing-row" style="margin-bottom:6px">${ico('file', 18)}<b>${esc(_mapRaw.fileName)}</b></div>
                <div class="ing-chips" style="margin-bottom:4px">${sheets} ${sysBadges}</div>
                <div class="ing-grid">
                    ${card('Ready to link', fmt(ready), 'patient found', 'ok')}
                    ${card('ID matches no patient', fmt(miss), _mapSkipMissing ? 'will be skipped' : 'will be tried anyway', miss ? 'warn' : '')}
                    ${card('Cannot use', fmt(dead), 'patient id missing or without national ID', dead ? 'bad' : '')}
                    ${card('Blank rows', fmt(p.noId + p.noCode), 'no ID or no code, nothing to link', '')}
                </div>
                <div style="margin-top:14px">${sysPick}</div>
                ${miss ? `<label class="ing-check" style="margin:2px 0 14px"><input type="checkbox" ${_mapSkipMissing ? 'checked' : ''} onchange="_ingMapSkip(this.checked)"><span><b>Skip national IDs that match no patient</b> <span class="ing-dim">(recommended: add those patients first, then press Re-link all)</span></span></label>` : ''}
                ${p.dup || p.conflict ? `<div class="ing-dim" style="margin-bottom:10px">${fmt(p.dup)} repeated codes merged${p.conflict ? `, ${fmt(p.conflict)} codes listed with two different IDs (first one kept)` : ''}.</div>` : ''}
                <div class="ing-tablewrap"><table class="ing-table"><thead><tr><th>Status</th><th>System</th><th>Code</th><th>Name</th><th>Matched on</th></tr></thead><tbody>
                ${sample.map(l => { const st = MAP_STATUS[l.status] || [l.status, 'mute']; return `<tr><td><span class="ing-badge ${st[1]}">${esc(st[0])}</span></td><td>${MAP_SYS_LABEL[l.source]}</td><td class="ing-mono">${esc(l.code)}</td><td class="ing-name">${esc(l.name || '—')}</td><td class="ing-mono">${esc(l.via || '—')}${l.use ? ' · ' + esc(l.use) : ''}</td></tr>`; }).join('') || '<tr><td colspan="5" class="ing-dim">Nothing to show.</td></tr>'}
                </tbody></table></div>
                <div class="ing-dim" style="margin:8px 2px 14px">Showing problems first, ${fmt(Math.min(10, p.links.length))} of ${fmt(p.links.length)} rows. The full list is in the check sheet.</div>
                <div class="ing-row"><button class="ing-btn ing-btn-primary" onclick="_ingMapRun()" ${can && willLink ? '' : 'disabled'}>${ico('link', 15)} Link ${fmt(willLink)} codes</button>
                <button class="ing-btn ing-btn-ghost" onclick="_ingMapReport()">${ico('download', 15)} Download check sheet</button>
                <button class="ing-btn ing-btn-ghost" onclick="_ingMapCancel()">Cancel</button></div>`;
        } else {
            const r = _mapReport;
            const done = !r ? '' : `<div class="ing-grid" style="margin:0 0 14px">
                    ${card('Linked', fmt(r.linked), fmt(r.rows) + ' data rows attached', 'ok')}
                    ${card('Linked to another patient', fmt(r.redirected), 'duplicate national ID', r.redirected ? 'warn' : '')}
                    ${card('Failed or unusable', fmt(r.error + r.noPatient + r.noNid), 'see the results sheet', (r.error + r.noPatient + r.noNid) ? 'bad' : '')}
                    ${card('Skipped', fmt(r.skipped), 'ID matches no patient', '')}
                </div>
                <div class="ing-row" style="margin-bottom:18px"><button class="ing-btn ing-btn-ghost" onclick="_ingMapReport()">${ico('download', 15)} Download results sheet</button><button class="ing-btn ing-btn-ghost" onclick="_ingMapCancel()">Dismiss</button></div>`;
            body = `${done}${dropzone('map', 'Drop a mapping workbook here', 'or click to browse · .xlsx, .xls or .csv · any column order', '.xlsx,.xls,.csv', !can, 'upload')}
                <div class="ing-cols">
                    <div class="ing-col"><b>${ico('check', 14)} Code</b><span>The patient code in the system. Required.</span></div>
                    <div class="ing-col"><b>${ico('check', 14)} National ID <span class="ing-dim">or</span> Patient ID</b><span>Either one is enough. Patient ID is the id in the patients table.</span></div>
                    <div class="ing-col"><b>${ico('info', 14)} System <span class="ing-dim">optional</span></b><span>A column, or name the sheet RIS, GLAB or BCONNECT. Otherwise you choose in the check step.</span></div>
                    <div class="ing-col"><b>${ico('info', 14)} Anything else</b><span>Name and other columns are ignored. Arabic or English headers both work.</span></div>
                </div>
                <div class="ing-row" style="margin-top:14px"><button class="ing-btn ing-btn-ghost ing-btn-sm" onclick="_ingMapTemplate()">${ico('download', 14)} Download a template${_unlinked && _unlinked.length ? ' filled with the codes below' : ''}</button></div>`;
        }
        return `<div class="ing-card"><div class="ing-card-h"><div><div class="ing-title">Link codes in bulk</div><p class="ing-sub">Upload a sheet with each patient code and the patient's national ID (or patient id). You see a check of every row before anything is saved.</p></div>${steps}</div>${body}</div>`;
    }

    // ── Review tab ──────────────────────────────────────────────────────────
    let _revQ = '', _revShow = {}, _revT = null;
    const REASON_SHORT = { no_national_id: 'No national ID', multiple_national_ids: 'Several IDs', nid_not_in_patients: 'ID not in patients', pending_relink: 'Ready to re-link' };
    window._ingRevFilter = function (v) { _revFilter = v; _revShow = {}; render(); };
    window._ingRevSearch = function (el) { clearTimeout(_revT); _revT = setTimeout(() => { _revQ = el.value; _revShow = {}; render(); }, 220); };
    window._ingRevMore = function (s) { _revShow[s] = (_revShow[s] || 40) + 80; render(); };

    function unlinkedView() {
        if (!_unlinked) return mapPanel() + `<div class="ing-card"><div class="ing-empty">Loading…</div></div>`;
        const SYS = { GLAB: 'Lab + Pathology (G-Lab)', RIS: 'Scan (RIS)', BCONNECT: 'Pharmacy (B-Connect)' };
        const q = _revQ.trim().toLowerCase();
        const list = _unlinked.filter(u => (_revFilter === 'ALL' || u.reason === _revFilter) && (!q || [u.patient_name, u.code, u.national_id, u.cand_name].some(x => String(x ?? '').toLowerCase().includes(q))));
        const counts = {}; _unlinked.forEach(u => { counts[u.reason] = (counts[u.reason] || 0) + 1; });
        const tone = (rs) => /red/.test(rs[1]) ? 'bad' : /amber/.test(rs[1]) ? 'warn' : 'ok';
        const chip = (v, l, n) => `<button class="ing-chip ${_revFilter === v ? 'on' : ''}" onclick="_ingRevFilter('${v}')">${l}<i>${fmt(n)}</i></button>`;
        const rowHtml = (u) => { const i = _unlinked.indexOf(u); const rs = REASONS[u.reason] || [u.reason, '']; return `<tr>
            <td><div class="ing-name">${esc(u.patient_name || '—')}</div><div class="ing-mono">code ${esc(u.code)}</div></td>
            <td class="ing-mono">${esc(u.national_id || '—')}</td>
            <td><span class="ing-badge ${tone(rs)}" title="${esc(rs[0])}">${esc(REASON_SHORT[u.reason] || rs[0])}</span>${u.cand_name ? `<div class="ing-dim" style="margin-top:3px">Patient with this ID: ${esc(u.cand_name)}</div>` : ''}</td>
            <td class="c">${fmt(u.n_rows)}</td><td class="r">${u.total_value != null ? fmt(u.total_value) : ''}</td>
            <td><div class="ing-row" style="flex-wrap:nowrap"><input id="ingNid${i}" class="ing-input" style="width:170px" placeholder="Correct national ID" onkeydown="if(event.key==='Enter')_ingLink(${i})"><button class="ing-btn ing-btn-primary ing-btn-sm" onclick="_ingLink(${i})" ${canWrite() ? '' : 'disabled'}>Link</button></div></td></tr>`; };
        const block = (s) => { const all = list.filter(u => u.source === s), shown = _revShow[s] || 40, rows = all.slice(0, shown);
            if (!all.length && (_revFilter !== 'ALL' || q)) return '';
            return `<div class="ing-sys"><span class="ing-dot" style="background:${SYS_COLOR[s]}"></span><b>${SYS[s]}</b><span class="ing-badge mute">${fmt(all.length)} ${all.length === 1 ? 'code' : 'codes'}</span></div>
            ${all.length ? `<div class="ing-tablewrap"><table class="ing-table"><thead><tr><th>Patient (as in file)</th><th>National ID in file</th><th>Why it waits</th><th class="c">Rows</th><th class="r">EGP</th><th>Link by national ID</th></tr></thead><tbody>${rows.map(rowHtml).join('')}</tbody></table></div>
            ${all.length > shown ? `<div style="margin-top:10px"><button class="ing-btn ing-btn-ghost ing-btn-sm" onclick="_ingRevMore('${s}')">Show more (${fmt(all.length - shown)} left)</button></div>` : ''}` : `<div class="ing-empty">${ico('check', 26)}<div>Nothing to review here.</div></div>`}`; };
        const none = !list.length ? `<div class="ing-empty">${ico(_unlinked.length ? 'search' : 'check', 28)}<div>${_unlinked.length ? 'No code matches this filter.' : 'Every code is linked to a patient.'}</div></div>` : '';
        return `${mapPanel()}${newPatPanel()}<div class="ing-card">
            <div class="ing-card-h"><div><div class="ing-title">Codes waiting for a patient</div><p class="ing-sub">Codes link automatically only when the national ID in the file is identical to a patient's. Add the missing patient or fix the typo in the patients table and press <b>Re-link all</b>, or type the correct national ID of an existing patient and press Link.</p></div>
            <div class="ing-row"><button class="ing-btn ing-btn-ghost" onclick="_ingRevExport()">${ico('download', 15)} Excel</button><button class="ing-btn ing-btn-ghost" onclick="_ingRelink()" ${_busy || !canWrite() ? 'disabled' : ''}>${ico('refresh', 15)} Re-link all</button></div></div>
            <div class="ing-row" style="justify-content:space-between;margin-bottom:4px"><div class="ing-chips">${chip('ALL', 'All', _unlinked.length)}${Object.keys(REASONS).filter(k => counts[k]).map(k => chip(k, REASON_SHORT[k] || REASONS[k][0], counts[k])).join('')}</div>
            <div class="ing-search">${ico('search', 15)}<input id="ingRevQ" data-keep="1" class="ing-input" placeholder="Search name, code or ID" value="${esc(_revQ)}" oninput="_ingRevSearch(this)"></div></div>
            ${none}${block('BCONNECT')}${block('GLAB')}${block('RIS')}</div>`;
    }

    // ── Create missing patients (Review tab) ────────────────────────────────
    // Codes whose file carries a VALID national ID (14 digits, or a passport number) that is not in the patients table yet.
    // Flow: download the list → fill "Financial category" → upload it back → the patients are created (name + national ID +
    // category) and every waiting code with that ID is linked through ext_autolink.
    // !! If your patients table uses other column names, change them here (the only place that writes to patients). !!
    const PATIENT_COLS = { name: 'name', nid: 'national_id', cat: 'financial_category_id' };
    const isValidNid = (s) => /^[23]\d{13}$/.test(s) || (/^[A-Z0-9]{6,15}$/.test(s) && /[A-Z]/.test(s) && /\d/.test(s));
    let _newPat = null, _newPatRun = null;

    /** One entry per distinct valid ID among the waiting codes whose ID matches no patient. */
    function patCandidates() {
        const m = new Map();
        (_unlinked || []).filter(u => u.reason === 'nid_not_in_patients').forEach(u => {
            const nid = cleanNid(u.national_id); if (!nid || !isValidNid(nid)) return;
            const e = m.get(nid) || { nid, name: '', codes: [], rows: 0, value: 0 };
            if (!e.name) e.name = cleanName(u.patient_name) || '';
            e.codes.push(`${u.source}:${u.code}`); e.rows += Number(u.n_rows) || 0; e.value += Number(u.total_value) || 0;
            m.set(nid, e);
        });
        return [...m.values()].sort((a, b) => b.value - a.value || b.rows - a.rows);
    }
    window._ingNewPatTemplate = async function () {
        try {
            await loadCats();
            const list = patCandidates(); if (!list.length) return;
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(list.map(e => ({
                'National ID': e.nid, Name: e.name, 'Financial category': '', 'Codes (system:code)': e.codes.join(' | '), Rows: e.rows, 'Value EGP': Math.round(e.value * 100) / 100,
            })), { header: ['National ID', 'Name', 'Financial category', 'Codes (system:code)', 'Rows', 'Value EGP'] }), 'Patients to create');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(_cats.map(c => ({ 'Financial category (copy exactly)': c.category_name, Id: c.id }))), 'Financial categories');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['How to fill this workbook'], ['Fill "Financial category" on every row using a name from the "Financial categories" sheet (or its Id). Fix Name if it is missing or wrong.'],
                ['Rows with a blank category are NOT created. Upload the file back in Review → "Create missing patients".']]), 'Read me');
            XLSX.writeFile(wb, 'patients_to_create.xlsx');
        } catch (e) { _msg = { type: 'error', text: e.message }; render(); }
    };
    window._ingNewPatFile = async function (file) {
        if (!file) return;
        if (!canWrite()) { _msg = { type: 'error', text: 'Only admin, manager or owner can create patients.' }; return render(); }
        _busy = true; _msg = null; _newPat = null; render();
        try {
            await loadCats();
            const wb = await readWorkbook(file);
            const sn = wb.SheetNames.find(n => /patients?to?create/i.test(n.replace(/\s+/g, ''))) || wb.SheetNames[0];
            const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { defval: '', raw: true });
            const byName = new Map(_cats.map(c => [clean(c.category_name).toLowerCase(), c])), byId = new Map(_cats.map(c => [String(c.id), c]));
            const items = [], seen = new Set();
            for (const r of rows) {
                const nid = cleanNid(latinDigits(pick(r, ['National ID', 'National_ID', 'NationalID'])));
                if (!nid || seen.has(nid)) continue; seen.add(nid);
                const name = cleanName(pick(r, ['Name', 'Patient name', 'Name in file']));
                const raw = clean(pick(r, ['Financial category', 'Category'])).replace(/\.0+$/, '');
                const cat = raw ? (byName.get(raw.toLowerCase()) || byId.get(raw) || null) : null;
                const it = { nid, name, cat, raw, status: 'ready', detail: '' };
                if (!isValidNid(nid)) { it.status = 'badNid'; it.detail = 'not a 14-digit national ID or a passport number'; }
                else if (!name) { it.status = 'noName'; it.detail = 'name is missing'; }
                else if (!raw) { it.status = 'noCat'; it.detail = 'financial category not filled'; }
                else if (!cat) { it.status = 'badCat'; it.detail = `"${raw}" is not a financial category`; }
                items.push(it);
            }
            if (!items.length) throw new Error(`No rows with a National ID found in ${file.name}.`);
            // Patients that already exist (created meanwhile, or the ID was never really missing): never created twice.
            const nids = items.filter(i => i.status === 'ready').map(i => i.nid), have = new Set();
            for (let i = 0; i < nids.length; i += 60) {
                const list = nids.slice(i, i + 60).map(n => '"' + n.replace(/"/g, '') + '"').join(',');
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=${PATIENT_COLS.nid}&${PATIENT_COLS.nid}=in.(${encodeURIComponent(list)})`, { headers: headers() });
                (r.data || []).forEach(x => { const k = cleanNid(x[PATIENT_COLS.nid]); if (k) have.add(k); });
            }
            items.forEach(i => { if (i.status === 'ready' && have.has(i.nid)) { i.status = 'exists'; i.detail = 'already in patients: press Re-link all'; } });
            _newPat = { file: file.name, items };
        } catch (e) { _msg = { type: 'error', text: (e.response && e.response.data && e.response.data.message) || e.message || String(e) }; }
        _busy = false; render();
    };
    window._ingNewPatCancel = () => { _newPat = null; _newPatRun = null; render(); };
    window._ingNewPatRun = async function () {
        if (!_newPat || _busy || !canWrite()) return;
        const todo = _newPat.items.filter(i => i.status === 'ready'); if (!todo.length) return;
        _busy = true; _msg = null; _newPatRun = { done: 0, total: todo.length }; render();
        const toRow = (i) => ({ [PATIENT_COLS.nid]: i.nid, [PATIENT_COLS.name]: i.name, [PATIENT_COLS.cat]: i.cat.id });
        const post = (rows) => axios.post(`${SUPABASE_URL}/rest/v1/patients`, rows, { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }) });
        let created = 0, failed = [];
        for (let i = 0; i < todo.length; i += 50) {
            const chunk = todo.slice(i, i + 50);
            try { await post(chunk.map(toRow)); created += chunk.length; }
            catch (e) {   // one bad row must not block the others: retry the chunk row by row
                for (const it of chunk) {
                    try { await post([toRow(it)]); created++; }
                    catch (e2) { const d = e2.response && e2.response.data; failed.push(`${it.nid}: ${(d && (d.message || d.hint)) || e2.message}`); }
                }
            }
            _newPatRun.done = Math.min(i + 50, todo.length); render();
        }
        let linkTxt = '';
        try {
            const rl = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/ext_autolink`, {}, { headers: headers({ 'Content-Type': 'application/json' }) });
            const d = rl.data || {}; linkTxt = ' Re-link finished. Still unlinked: ' + Object.keys(d).map(k => `${k} ${fmt(d[k].unlinked)}`).join(' · ') + '.';
        } catch (e) { linkTxt = ' Patients were created but the automatic re-link failed: press Re-link all.'; }
        _msg = { type: failed.length ? 'warn' : 'ok', text: `${fmt(created)} new patients created and mapped.${linkTxt}` + (failed.length ? ` ${fmt(failed.length)} failed: ${failed.slice(0, 3).join(' · ')}${failed.length > 3 ? ' …' : ''}` : '') };
        _newPat = null; _newPatRun = null; _busy = false; _unlinked = null; render();
        try { await loadUnlinked(); } catch (e) { /* refreshed next time the tab opens */ } render();
    };
    function newPatPanel() {
        const can = canWrite() && !_busy, cands = patCandidates(), P = _newPat;
        let body = '';
        if (_newPatRun) {
            const pct = Math.round(_newPatRun.done / _newPatRun.total * 100);
            body = `<div class="ing-row" style="justify-content:space-between;margin-bottom:8px"><b>Creating patients…</b><span class="ing-dim">${fmt(_newPatRun.done)} of ${fmt(_newPatRun.total)} · ${pct}%</span></div><div class="ing-progress"><div style="width:${pct}%"></div></div>`;
        } else if (P) {
            const c = {}; P.items.forEach(i => { c[i.status] = (c[i.status] || 0) + 1; });
            const bad = (c.noCat || 0) + (c.badCat || 0) + (c.noName || 0) + (c.badNid || 0), ready = c.ready || 0;
            const ord = { badNid: 0, noName: 0, badCat: 0, noCat: 1, exists: 2, ready: 3 };
            const ST = { ready: ['Will be created', 'ok'], exists: ['Already a patient', 'mute'], noCat: ['Category missing', 'warn'], badCat: ['Unknown category', 'bad'], noName: ['Name missing', 'bad'], badNid: ['Invalid ID', 'bad'] };
            const sample = P.items.slice().sort((a, b) => ord[a.status] - ord[b.status]).slice(0, 10);
            body = `<div class="ing-row" style="margin-bottom:6px">${ico('file', 18)}<b>${esc(P.file)}</b></div>
                <div class="ing-grid">${card('Will be created', fmt(ready), 'name + national ID + category', 'ok')}${card('Already patients', fmt(c.exists || 0), 'skipped, Re-link all attaches them', '')}${card('Need a fix', fmt(bad), 'category, name or ID problem; not created', bad ? 'warn' : '')}</div>
                <div class="ing-tablewrap" style="margin-top:14px"><table class="ing-table"><thead><tr><th>Status</th><th>National ID</th><th>Name</th><th>Financial category</th></tr></thead><tbody>
                ${sample.map(i => `<tr><td><span class="ing-badge ${ST[i.status][1]}">${ST[i.status][0]}</span>${i.detail ? `<div class="ing-dim">${esc(i.detail)}</div>` : ''}</td><td class="ing-mono">${esc(i.nid)}</td><td class="ing-name">${esc(i.name || '—')}</td><td>${esc(i.cat ? i.cat.category_name : i.raw || '—')}</td></tr>`).join('')}
                </tbody></table></div><div class="ing-dim" style="margin:8px 2px 14px">Problems shown first, ${fmt(sample.length)} of ${fmt(P.items.length)} rows.</div>
                <div class="ing-row"><button class="ing-btn ing-btn-primary" onclick="_ingNewPatRun()" ${can && ready ? '' : 'disabled'}>${ico('check', 15)} Create ${fmt(ready)} patients and link their codes</button><button class="ing-btn ing-btn-ghost" onclick="_ingNewPatCancel()">Cancel</button></div>`;
        } else {
            const tot = cands.reduce((s, e) => s + e.value, 0);
            body = cands.length ? `<div class="ing-grid" style="margin:0 0 14px">${card('Patients to create', fmt(cands.length), 'valid ID, not in patients table', 'acc')}${card('Codes waiting', fmt(cands.reduce((s, e) => s + e.codes.length, 0)), 'will link once created', '')}${card('Value waiting', fmt(tot), 'EGP', '')}</div>
                <div class="ing-row" style="margin-bottom:14px"><button class="ing-btn ing-btn-ghost" onclick="_ingNewPatTemplate()">${ico('download', 15)} Download list to fill financial category</button></div>`
                : `<div class="ing-empty">${ico('check', 26)}<div>No waiting code has a valid national ID that is missing from patients.</div></div>`;
            body += cands.length ? dropzone('newpat', 'Drop the filled patients list here', 'or click to browse · .xlsx', '.xlsx,.xls', !can, 'upload', true) : '';
        }
        return `<div class="ing-card"><div class="ing-card-h"><div><div class="ing-title">Create missing patients</div><p class="ing-sub">For waiting codes whose file carries a valid national ID (14 digits) or passport number that is not in the patients table. Download the list, fill the <b>Financial category</b> of each patient, upload it back: they are created with their name and ID, then every waiting code with that ID is linked.</p></div></div>${body}</div>`;
    }

    // ── History tab ─────────────────────────────────────────────────────────
    function historyView() {
        if (!_batches) return `<div class="ing-card"><div class="ing-empty">Loading…</div></div>`;
        const rows = _batches.map(b => { const tot = Number(b.rows_in_file) || 0, un = Number(b.rows_unlinked) || 0, pct = tot ? Math.round((tot - un) / tot * 100) : null;
            return `<tr><td>${esc((b.uploaded_at || '').slice(0, 16).replace('T', ' '))}</td><td><span class="ing-badge acc">${esc(b.source)}${b.pharmacy ? ' · ' + esc(b.pharmacy) : ''}</span></td><td class="ing-name">${esc(b.file_name)}</td><td class="ing-mono">${esc(b.period_from || '')} → ${esc(b.period_to || '')}</td><td class="r">${fmt(tot)}</td>
            <td class="r">${b.rows_unlinked == null ? '' : `${fmt(un)} <span class="ing-bar" title="${pct}% linked"><i style="width:${pct}%"></i></span>`}</td><td class="r">${b.total_value != null ? fmt(b.total_value) : ''}</td></tr>`; }).join('');
        return `<div class="ing-card"><div class="ing-card-h"><div><div class="ing-title">Upload history</div><p class="ing-sub">The last ${fmt(_batches.length)} uploads. The bar shows how much of each file is linked to patients.</p></div></div>
            <div class="ing-tablewrap"><table class="ing-table"><thead><tr><th>Uploaded</th><th>Source</th><th>File</th><th>Period</th><th class="r">Rows</th><th class="r">Unlinked</th><th class="r">EGP</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="ing-empty">No uploads yet.</td></tr>'}</tbody></table></div></div>`;
    }

    // ── Price lists tab ─────────────────────────────────────────────────────
    function pricesView() {
        return `<div class="ing-card">${banner(_priceMsg)}
            <div class="ing-card-h"><div><div class="ing-title">Price lists</div><p class="ing-sub">Every lab test, pathology test and scan service in an upload is added to the catalog automatically. <b>Quickest way:</b> press <b>Download list</b> under "Services that still need a price", type the missing prices into that file, and upload it here: only the prices you filled are saved. The <b>Full price review sheet</b> works the same way. Columns are matched by header (the exact category name), so keep the headers. Contract categories take the Economy price when a service has none. Sheets named <b>Intervention Radiology</b> and <b>Medication</b> create those services when uploaded.</p></div></div>
            <div class="ing-row"><button class="ing-btn ing-btn-ghost" onclick="_ingPriceTemplate()" title="Every service, every financial category, priced or not, with a 'Missing in' column">${ico('download', 15)} Full price review sheet</button>
            <button class="ing-btn ing-btn-ghost" onclick="_ingAddIr()" ${_busy || !canWrite() ? 'disabled' : ''}>Add the 9 interventional radiology services</button></div>
            <div style="margin-top:14px">${dropzone('price', 'Upload a filled price sheet', 'or click to browse · .xlsx', '.xlsx', _busy, 'tag', true)}</div>
            ${missingView()}</div>`;
    }

    // ── Upload tab pieces + page shell ──────────────────────────────────────
    function render() {
        const el = document.getElementById('dataIngestSection'); if (!el) return;
        ensureStyles();
        const ae = document.activeElement;
        const keep = ae && el.contains(ae) && ae.dataset && ae.dataset.keep ? { id: ae.id, s: ae.selectionStart } : null;
        const tab = (k, l, i, n) => `<button class="ing-tab ${_tab === k ? 'on' : ''}" onclick="_ingTab('${k}')">${ico(i, 16)}${l}${n ? `<span class="ing-count">${fmt(n)}</span>` : ''}</button>`;
        const body = _tab === 'upload' ? uploadView() : _tab === 'unlinked' ? unlinkedView() : _tab === 'history' ? historyView() : pricesView();
        const pill = (l, v) => `<div class="ing-pill"><b>${v}</b>${l}</div>`;
        el.innerHTML = `<div dir="ltr" class="ing max-w-6xl mx-auto" style="max-width:1152px;margin:0 auto">
            <div class="ing-hero"><div><div class="ing-eyebrow">Data operations</div><h2>Department data uploads</h2><p>Lab and pathology, scan and pharmacy files go into the database here, each linked to a patient by ID.</p></div>
            <div class="ing-pills">${_unlinked ? pill('Codes waiting', fmt(_unlinked.length)) : ''}${_codeMap && _codeMap.size ? pill('Codes in saved map', fmt(_codeMap.size)) : ''}${pill('Your access', canWrite() ? 'Can upload' : 'View only')}</div></div>
            ${canWrite() ? '' : `<div class="ing-banner warn">${ico('alert', 18)}<div>You can view this page, but only admin, manager or owner can upload.</div></div>`}
            <div class="ing-tabs">${tab('upload', 'Upload', 'upload')}${tab('unlinked', 'Review', 'review', _unlinked ? _unlinked.length : 0)}${tab('history', 'History', 'history')}${tab('prices', 'Price lists', 'tag')}</div>
            ${_tab !== 'prices' ? banner(_msg) : ''}${body}</div>`;
        if (keep) { const n = document.getElementById(keep.id); if (n) { n.focus(); try { n.setSelectionRange(keep.s, keep.s); } catch (e) { /* not a text input */ } } }
    }

    window.loadDataIngest = async function () { render(); try { await loadUnlinked(); render(); } catch (e) { /* the Review tab retries and shows the error */ } };
    window.dataIngestReady = true;
    window.DataIngest = { _t: { deriveModality, cairoTs, readyUtcIso, parseCodeMap, cleanName, toTs, cleanNid, splitTests, parseLab, parseRis, parsePharmacy, summarize, labRoute, isEmergencyVisit, sniffSource, sheetRows, normHeader, guessPharmacy, guessSource, pharmDbKey, parseMapWorkbook, planMap, parsePriceWorkbook, importPrices } };
    console.log('✅ data-ingest.js loaded');
})();
