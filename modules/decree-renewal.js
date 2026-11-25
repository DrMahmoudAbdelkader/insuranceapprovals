/**
 * modules/decree-renewal.js
 *
 * Re-implements, cell-for-cell, the logic from
 * ISSUING_DECREES_TEMPLATE_FINAL.xlsx (Renewal_Dashboard +
 * New_Treatments_No_Open_Decree sheets) against the Supabase tables:
 *   decree_queue_data, decree_issued_decrees, decree_dispensed_items,
 *   decree_cutoff_values_map
 *
 * Entry point: window.loadDecreeRenewal() — called by loader.js on nav.
 * Ready flag:  window.decreeRenewalReady = true
 */
(function () {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';

    // ---------------------------------------------------------------
    // Effective thresholds — baked into the module itself.
    //
    // The daily Supabase loader has no step that populates
    // decree_cutoff_values_map, so that table can't be trusted as the
    // sole source of truth. This hardcoded map (from the "New_Modified"
    // price list) is now the PRIMARY source; decree_cutoff_values_map is
    // used only as a fallback for any decree_unique_name not listed
    // here, and the live average-price-per-visit is the last resort.
    // ---------------------------------------------------------------
    function normalizeName(s) {
        return String(s || '').trim().replace(/\s+/g, ' ');
    }

    const EFFECTIVE_THRESHOLDS = new Map([
        ['ABVD - PROTOCOL', 3667.91],
        ['Adria + DTC', 2500.00],
        ['ADRIA + IFOSFAMIDE', 12063.85],
        ['BEACOPP - PROTOCOL', 5330.96],
        ['Capox - PROTOCOL', 4011.63],
        ['Capox Or FOLFOX - PROTOCOL', 4011.63],
        ['CYBOR-D - PROTOCOL', 1696.47],
        ['DHAP - PROTOCOL', 5100.00],
        ['EXTANDI OR ERLEDA OR ZYTIGA', 36000.00],
        ['FEC - PROTOCOL', 3000.00],
        ['FLOT - PROTOCOL', 3500.00],
        ['FOLFIRI - PROTOCOL', 2985.38],
        ['FOLFOIRNOX - PROTOCOL', 6320.41],
        ['FOLFOX - PROTOCOL', 3021.73],
        ['FOLFOXIRI - PROTOCOL', 6000.00],
        ['GDP - PROTOCOL', 2729.11],
        ['GEMOX - PROTOCOL', 2870.53],
        ['Gemzar + Cisplatin', 2885.93],
        ['Gemzar + Docetaxel', 2724.79],
        ['High_Dose_Ifosfamide', 9500.00],
        ['ICE - PROTOCOL', 9962.62],
        ['Anti ALK - LORBRENA', 50000.00],
        ['MAP - PROTOCOL', 8000.00],
        ['TAXANES', 3000.00],
        ['Paclitaxel - Angiosarcoma', 4000.00],
        ['Paclitaxel + Cisplatin', 3857.59],
        ['TIP (Paclitaxel + ifosfamide + Platinium)', 7500.00],
        ['VAC - PROTOCOL', 6628.00],
        ['VACA - PROTOCOL', 5745.71],
        ['VDR - PROTOCOL', 6164.78],
        ['Anthracyclines - 3 Doses', 1513.13],
        ['Anthracyclines - 6 Doses', 1513.13],
        ['Azacitidine', 12816.28],
        ['Bevacizumab', 18019.76],
        ['Lenalidomide - 6 Doses', 6700.00],
        ['CDK 4/6 INH - Fulvestrant', 12100.00],
        ['CDK 4/6 INH - Fulvestrant - 3Doses', 12100.00],
        ['Everolimus - 6 Doses', 9534.39],
        ['Everolimus - 3 Doses', 9534.39],
        ['Denosumab', 4535.80],
        ['Nilotinib -6 Doses (30 Bills Monthly)', 10595.90],
        ['Nilotinib -6 Doses (120 Bills Monthly)', 10595.90],
        ['Tamoxifen + Zoladex', 5900.00],
        ['Lapatinib - 6 Doses', 12785.34],
        ['Temozolamide', 10000.00],
        ['Gemicitabine - 3 Doses', 2100.00],
        ['Capecitabine+ Gemicitabine', 4200.00],
        ['Dasatinib - 6 Doses (Monthly)', 4121.6],
        ['Revolad', 9557],
        ['Eltrombobag', 9557.00],
        ['Zoladex SC - 6 Months', 5662.50],
        ['Zoladex SC - 3 Months (1 Injection)', 5662.50],
        ['Zoladex SC - 3 Months (1 Injection) - Continuation', 5662.50],
        ['Zoladex SC + Anti-Androgen', 5662.50],
        ['Zometa', 295.46],
        ['Zytiga - 4 Months', 36000.00],
        ['Xeloda', 2161.50],
        ['Sunitinib 50mg - 3 Doses', 4000.00],
        ['Pain & Antiemetic - Palliative', 250.00],
        ['Pemetrexed + Platinum - 3 Doses', 7047.51],
        ['Pemetrexed - 3 Doses', 7047.51],
        ['Anti-EGFR - 6 Doses', 17088.59],
        ['Vectibix - 4 Months', 17088.59],
        ['Capecitabine - PROTOCOL', 2161.00],
        ['Chemotherapy - 3rd Line', 1677.46],
        ['Chemotherapy - 2nd Line (4 Doses)', 1677.46],
        ['Hormonal Therapy', 362.67],
        ['Hormonal Therapy - 2nd Line', 362.67],
        ['Fulvestrant - 2nd Line (7 Doses)', 3671.09],
        ['Fulvestrant - 2nd Line (6 Doses)', 3671.09],
        ['Fulvestrant - 1st Line (6 Doses)', 3671.09],
        ['Fulvestrant - 1st Line (7 Doses)', 3671.09],
        ['Bortezomib - Maintenance (2 Doses Monthly)', 3000.00],
        ['Votrient', 7500.00],
        ['Phesgo 600/600', 32491.50],
        ['Kadcyla', 51870.00],
        ['Imatinib Beta - 6 Doses', 3500.00],
        ['BTKI - DEL17P', 33204.25],
        ['Pembrolizumab - Neoadjuvant (2 Doses)', 53061.00],
        ['Chemotherapy - General', 1677.46],
        ['Chemotherapy + Blood Transfusion', 1677.46],
        ['Chemotherapy - Intensive Supportive', 1677.46],
        ['Chemotherapy - 2nd Line (1 Dose)', 1677.46],
        ['Chemotherapy - 2nd Line (3 Doses)', 1677.46],
        ['Chemotherapy - 2nd Line (1+3+3 Doses)', 1677.46],
        ['Chemotherapy + Supportive + Blood Transfusion', 1677.46],
        ['Chemotherapy - 2nd Line', 1677.46],
        ['Chemo-Radiotherapy', 1677.46],
        ['Chemotherapy - 3rd Line (1+3+3 Doses)', 1677.46],
        ['Chemotherapy (1 Dose)', 1677.46],
        ['Chemotherapy - Follow up', 1677.46],
        ['Docetaxel - 4 Doses', 2700.00],
        ['Docetaxel - 6 Doses', 2700.00],
        ['Taxane - 4 Doses', 2700.00],
        ['Mabthera', 13460.18],
        ['Vinorelbine Oral - 3 Doses', 14865.17],
        ['Vinorelbine Oral - 4 Doses', 14865.17],
        ['Hormonal - Aromasin', 1035.00],
        ['Hormonal Therapy - 3rd Line', 1035.00],
        ['Hormonal - Tamoxifen - 1st Line', 319.73],
        ['Hormonal - 2nd Line + Zoladex', 5950.00],
        ['Chemotherapy - Hydra', 1415.38],
        ['Herceptin SC', 16034.00],
        ['Trastuzumab IV - 1st Line (7 Doses)', 10762.00],
        ['Trastuzumab IV - 1st Line (6 Doses)', 10762.00],
    ].map(([name, price]) => [normalizeName(name), price]));

    // Outpatient clinics this workflow applies to. Kept here as a
    // defensive filter — the daily loader should already only insert
    // these clinics into decree_queue_data, but filtering again here
    // costs nothing and protects the module if that ever changes.
    const ALLOWED_CLINICS = [
        'Oncology5', 'day care clinic', 'Pain clinic', 'Out patient pharmacy',
        'Oncology2', 'Daycare unit', 'Oncology1', 'Hematology',
        'day care pharmcy', 'Daycare Pharmacy3', 'Out patient pharmacy2',
        'Day care unit 2', 'Daycare Pharmacy',
    ].map(s => s.toLowerCase());

    let _rendered = false;
    let _lastResults = null; // cached for export

    function headers() { return window.getHeaders ? window.getHeaders() : {}; }

    // ---------------------------------------------------------------
    // Fetch helpers — chunked "in.()" + limit/offset pagination, since
    // patient lists and result sets can exceed PostgREST's default page.
    // ---------------------------------------------------------------
    function chunk(arr, size) {
        const out = [];
        for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
        return out;
    }

    // limit/offset in the URL, NOT a Range header (Range disables gzip).
    async function fetchAllPages(baseUrl) {
        const PAGE = 1000;
        let offset = 0, all = [];
        const sep = baseUrl.includes('?') ? '&' : '?';
        while (true) {
            const res = await axios.get(`${baseUrl}${sep}limit=${PAGE}&offset=${offset}`, { headers: headers() });
            const rows = res.data || [];
            all = all.concat(rows);
            if (rows.length < PAGE) break;
            offset += PAGE;
        }
        return all;
    }

    async function fetchInChunks(table, column, values, select) {
        if (!values.length) return [];
        const chunks = chunk(values, 60);
        const results = await Promise.all(chunks.map(c => {
            const list = c.map(v => `"${String(v).replace(/"/g, '\\"')}"`).join(',');
            const url = `${SUPABASE_URL}/rest/v1/${table}?select=${select}&${column}=in.(${list})`;
            return fetchAllPages(url);
        }));
        return results.flat();
    }

    // ---------------------------------------------------------------
    // Date helpers
    // ---------------------------------------------------------------
    function toDate(d) {
        if (!d) return null;
        const dt = new Date(d);
        return isNaN(dt) ? null : dt;
    }
    function addDays(date, days) {
        const d = new Date(date);
        d.setDate(d.getDate() + (days || 0));
        return d;
    }
    function daysBetween(a, b) {
        return Math.round((a - b) / 86400000);
    }
    function fmt(d) {
        if (!d) return '';
        const dt = toDate(d);
        if (!dt) return '';
        return dt.toLocaleDateString('en-GB');
    }
    function todayMidnight() {
        const t = new Date();
        t.setHours(0, 0, 0, 0);
        return t;
    }

    // ---------------------------------------------------------------
    // Core computation — redesign v5 (per your gap #4 walkthrough):
    //
    //   1. A patient's CURRENT TREATMENT PLAN is defined by their last 3
    //      distinct VISITS (distinct dispensing dates, across ALL
    //      treatments — not per treatment name). Take every dispensed
    //      item on those 3 dates, collect the distinct decree_numbers
    //      behind them, resolve those to decree_unique_name, and THAT
    //      set of names is the plan. A decree whose name isn't in the
    //      plan is a past regimen — excluded from renewal review, full
    //      stop, regardless of its own status/value/expiry.
    //   2. Within the plan, group decrees by (patient, decree_unique_name).
    //      Only the NEWEST decree (by decree_date) in each group is ever
    //      investigated for renewal — every older sibling is, by
    //      definition, already superseded (renewed) and excluded from
    //      the renewal count. This replaces the old narrower "newer
    //      decree must be open AND funded" check.
    //   3. Decree_status (open/closed) is no longer, by itself, a reason
    //      to flag a decree — a decree can be closed for revision and
    //      reopen later; if it isn't actually expired and still has
    //      enough value left, it's valid. Only real expiry or a value
    //      below the effective threshold triggers "needs renewal".
    // ---------------------------------------------------------------
    function computeResults(decrees, dispensed, cutoffMap) {
        const today = todayMidnight();

        // decree_number -> decree_unique_name (for resolving dispensed items)
        const nameByDecreeNumber = new Map();
        decrees.forEach(d => nameByDecreeNumber.set(d.decree_number, d.decree_unique_name));

        dispensed.forEach(item => {
            item._resolvedName = nameByDecreeNumber.get(item.decree_number) || null; // null = unmapped/pending decree
        });

        // patient -> all resolved (named) dispensed items, used for both
        // the plan-defining "last 3 visits" pass and the per-name
        // visit-price history used for the effective-threshold calc.
        const itemsByPatient = new Map();
        dispensed.forEach(item => {
            if (!item._resolvedName) return; // can't reason about an unnamed decree's dispensing
            if (!itemsByPatient.has(item.id_number)) itemsByPatient.set(item.id_number, []);
            itemsByPatient.get(item.id_number).push(item);
        });

        // key = patient|treatment_name -> distinct-date visit history
        // (sum of price + decree numbers per date), sorted desc — used
        // only for Effective_Threshold's avg-price fallback, same as before.
        const visitsByKey = new Map();
        itemsByPatient.forEach(items => {
            items.forEach(it => {
                const key = `${it.id_number}|${it._resolvedName}`;
                if (!visitsByKey.has(key)) visitsByKey.set(key, []);
                visitsByKey.get(key).push({ date: it.dispensing_date, price: Number(it.price) || 0, decree_number: it.decree_number });
            });
        });
        const distinctDatesByKey = new Map();
        visitsByKey.forEach((items, key) => {
            const byDate = new Map();
            items.forEach(it => {
                if (!byDate.has(it.date)) byDate.set(it.date, { date: it.date, sum: 0, decreeNumbers: new Set() });
                const rec = byDate.get(it.date);
                rec.sum += it.price;
                rec.decreeNumbers.add(it.decree_number);
            });
            distinctDatesByKey.set(key, Array.from(byDate.values()).sort((a, b) => new Date(b.date) - new Date(a.date)));
        });

        // ---------------------------------------------------------------
        // Step 1 — current treatment plan per patient: last 3 distinct
        // visit dates (any treatment), decree_numbers dispensed on them,
        // resolved to a set of decree_unique_name values.
        // ---------------------------------------------------------------
        const planNamesByPatient = new Map(); // patient_id -> Set(decree_unique_name)
        itemsByPatient.forEach((items, patientId) => {
            const distinctDates = Array.from(new Set(items.map(it => it.dispensing_date).filter(Boolean)))
                .sort((a, b) => new Date(b) - new Date(a));
            const top3Dates = new Set(distinctDates.slice(0, 3));
            const planNames = new Set(
                items.filter(it => top3Dates.has(it.dispensing_date)).map(it => it._resolvedName).filter(Boolean)
            );
            planNamesByPatient.set(patientId, planNames);
        });

        // ---------------------------------------------------------------
        // Step 2 — within the plan, find the newest decree per
        // (patient, decree_unique_name) group.
        // ---------------------------------------------------------------
        const groupNewestKey = new Map(); // "patient|name" -> decree_number of newest decree in that group
        decrees.forEach(row => {
            const plan = planNamesByPatient.get(row.patient_id);
            if (!plan || !plan.has(row.decree_unique_name)) return; // not in plan, irrelevant to grouping
            const k = `${row.patient_id}|${row.decree_unique_name}`;
            const current = groupNewestKey.get(k);
            const rowDate = toDate(row.decree_date);
            if (!current || (rowDate && current.date && rowDate > current.date) || (rowDate && !current.date)) {
                groupNewestKey.set(k, { decree_number: row.decree_number, date: rowDate });
            }
        });

        const results = decrees.map(row => {
            const key = `${row.patient_id}|${row.decree_unique_name}`;
            const dates = distinctDatesByKey.get(key) || [];
            const isOpen = row.decree_status === 'مفتوح';
            const hasHistory = itemsByPatient.has(row.patient_id);
            const plan = planNamesByPatient.get(row.patient_id) || new Set();
            const inPlan = row.decree_unique_name ? plan.has(row.decree_unique_name) : false;
            const newest = groupNewestKey.get(key);
            const isNewestInGroup = !!(newest && newest.decree_number === row.decree_number);

            // --- Expiry (Excel: Expiry_Date = Date + Due_Period_Days) ---
            const decreeDate = toDate(row.decree_date);
            const expiryDate = decreeDate ? addDays(decreeDate, row.decree_due_period_days || 0) : null;
            const daysToExpiry = expiryDate ? daysBetween(expiryDate, today) : null;
            const expiryStatus = (daysToExpiry !== null && daysToExpiry < 0) ? 'Expired' : 'OK';

            // --- Is_Current_Regimen ---
            let isCurrentRegimen;
            if (!hasHistory || plan.size === 0) {
                // brand-new patient / no dispensing history yet at all
                isCurrentRegimen = isOpen ? 'Current - Open, Not Yet Used' : 'No History & Closed - Ignore';
            } else if (!inPlan) {
                isCurrentRegimen = 'Past Regimen - Not Current';
            } else if (!isNewestInGroup) {
                isCurrentRegimen = 'Superseded - Older Decree, Already Renewed';
            } else {
                isCurrentRegimen = isOpen ? 'Current - Open & Active' : 'Current - Closed (Pending Reopen/Revision)';
            }

            // --- last up-to-3 visits under this name (avg price fallback) ---
            const top3 = dates.slice(0, 3);
            const numVisitsFound = top3.length;
            const avgPricePerVisit = numVisitsFound === 0
                ? 'No Dispensing History'
                : top3.reduce((s, d) => s + d.sum, 0) / numVisitsFound;

            // --- Effective_Threshold: hardcoded price map, then
            // decree_cutoff_values_map, then live average, as before ---
            const nameKey = normalizeName(row.decree_unique_name);
            const hardcodedThreshold = EFFECTIVE_THRESHOLDS.get(nameKey);
            const dbCutoff = cutoffMap.get(nameKey);
            const effectiveThreshold = (hardcodedThreshold !== undefined)
                ? hardcodedThreshold
                : (dbCutoff !== undefined && dbCutoff !== null && !isNaN(dbCutoff))
                    ? dbCutoff
                    : avgPricePerVisit;

            // --- Needs_New_Decree / Reason ---
            // Status (open/closed) is NOT part of this decision anymore —
            // a closed-for-revision decree that isn't actually expired and
            // still has enough value left is valid. Only expiry / value
            // below threshold trigger a renewal need, and only for the
            // newest decree in its (patient, name) group.
            let needsNewDecree, reason, needsNewDecreeNow;
            const valueLeft = Number(row.decree_value_left);
            const thresholdIsNumber = typeof effectiveThreshold === 'number';
            const belowThreshold = thresholdIsNumber && valueLeft < effectiveThreshold;
            const expiring = expiryStatus === 'Expired';

            if (isCurrentRegimen === 'Past Regimen - Not Current' || isCurrentRegimen === 'No History & Closed - Ignore') {
                needsNewDecree = 'N/A - Not Current Regimen';
                reason = 'Not part of the patient\'s current treatment plan (not among the decrees behind the last 3 visits) - no action needed';
                needsNewDecreeNow = 'N/A - Not Current Regimen';
            } else if (isCurrentRegimen === 'Superseded - Older Decree, Already Renewed') {
                needsNewDecree = 'NO - Superseded (Newer Decree Exists For Same Treatment)';
                reason = `Older decree for this treatment - decree #${newest ? newest.decree_number : '?'} is the current one for this patient/treatment; already renewed`;
                needsNewDecreeNow = 'N/A - Superseded';
            } else if (isCurrentRegimen === 'Current - Open, Not Yet Used') {
                if (expiring) {
                    needsNewDecree = 'YES - Expired Before Use';
                    reason = 'Decree not yet used and is already expired - renew before first use';
                } else {
                    needsNewDecree = 'NO - Not Yet Dispensed';
                    reason = 'Decree open but treatment not yet dispensed against it';
                }
                needsNewDecreeNow = 'NO - Open Decree Exists';
            } else if (numVisitsFound === 0) {
                needsNewDecree = 'NO - No Dispensing History';
                reason = 'No dispensing history found for this treatment name under this decree - verify spelling/mapping in Decree_Unique_Name';
                needsNewDecreeNow = isOpen ? 'NO - Open Decree Exists' : 'NO - Not Yet Dispensed, No Open Decree';
            } else if (expiring || belowThreshold) {
                needsNewDecree = 'YES';
                const parts = [];
                if (expiring) parts.push('Decree expired');
                if (belowThreshold) parts.push(`Value left (${Math.round(valueLeft).toLocaleString()} EGP) below effective threshold (${Math.round(effectiveThreshold).toLocaleString()} EGP)`);
                if (!isOpen) parts.push('decree currently closed');
                reason = parts.join(' | ');
                needsNewDecreeNow = 'YES - Issue New Decree Now';
            } else {
                needsNewDecree = 'NO';
                reason = isOpen ? '' : 'Decree currently closed but not expired and has enough value left - likely under temporary revision, no action needed yet';
                needsNewDecreeNow = 'NO - Covered by Existing Decree';
            }

            return {
                patient_id: row.patient_id,
                decree_unique_name: row.decree_unique_name,
                decree_number: row.decree_number,
                decree_description: row.decree_description,
                decree_status: row.decree_status,
                decree_value_left: row.decree_value_left,
                decree_date: decreeDate,
                expiry_date: expiryDate,
                days_to_expiry: daysToExpiry,
                expiry_status: expiryStatus,
                is_current_regimen: isCurrentRegimen,
                num_visits_found: numVisitsFound,
                avg_price_per_visit: avgPricePerVisit,
                effective_threshold: effectiveThreshold,
                needs_new_decree: needsNewDecree,
                reason: reason,
                needs_new_decree_now: needsNewDecreeNow,
                superseded_by_newer_decree: isCurrentRegimen === 'Superseded - Older Decree, Already Renewed',
                // G.2 (request already placed) is attached by runAnalysis()
                // after this returns, once decree_request_status_daily_export
                // rows for these patients have been fetched.
                request_placed: false,
                request_status: null,
            };
        });

        return results;
    }

    // ---------------------------------------------------------------
    // Data loading for a chosen appointment-date range
    // ---------------------------------------------------------------
    async function runAnalysis(fromDate, toDateStr) {
        // 1) queue rows in range
        const queueUrl = `${SUPABASE_URL}/rest/v1/decree_queue_data`
            + `?select=national_id,clinic,appointment_date`
            + `&appointment_date=gte.${fromDate}&appointment_date=lte.${toDateStr}`;
        let queueRows = await fetchAllPages(queueUrl);
        queueRows = queueRows.filter(r => ALLOWED_CLINICS.includes((r.clinic || '').toLowerCase()));

        const patientIds = Array.from(new Set(queueRows.map(r => r.national_id))).filter(Boolean);
        if (!patientIds.length) return { results: [], patientCount: 0, queueRows: [] };

        // 2) issued decrees + dispensed items for exactly those patients,
        // plus (G.2) any placed-request rows already resolved to a
        // decree_unique_name for these same patients
        const [decrees, dispensed, cutoffRows, requestRows] = await Promise.all([
            fetchInChunks('decree_issued_decrees', 'patient_id', patientIds,
                'patient_id,decree_date,decree_total_value,decree_value_left,decree_status,decree_number,decree_due_period_days,decree_description,decree_unique_name'),
            fetchInChunks('decree_dispensed_items', 'id_number', patientIds,
                'id_number,decree_number,price,dispensing_date'),
            fetchAllPages(`${SUPABASE_URL}/rest/v1/decree_cutoff_values_map?select=decree_unique_name,average_cutoff_value`),
            fetchInChunks('decree_request_status_daily_export', 'patient_id', patientIds,
                'patient_id,decree_unique_name,request_date,request_status,request_number')
                .catch(() => []), // table may not exist yet on older schemas
        ]);

        const cutoffMap = new Map(cutoffRows.map(r => [normalizeName(r.decree_unique_name), Number(r.average_cutoff_value)]));
        const results = computeResults(decrees, dispensed, cutoffMap);

        // G.2 — attach "request already placed" per (patient, decree_unique_name),
        // keeping the most recent request if more than one was placed.
        const requestByKey = new Map();
        (requestRows || []).forEach(r => {
            if (!r.decree_unique_name) return; // not yet resolved by promote_request_status.py
            const k = `${r.patient_id}|${r.decree_unique_name}`;
            const existing = requestByKey.get(k);
            if (!existing || new Date(r.request_date) > new Date(existing.request_date)) {
                requestByKey.set(k, r);
            }
        });
        results.forEach(r => {
            const match = requestByKey.get(`${r.patient_id}|${r.decree_unique_name}`);
            if (match) {
                r.request_placed = true;
                r.request_status = match.request_status || 'تم تقديم الطلب';
            }
        });

        // attach clinic/last-appointment-date for display
        const clinicByPatient = new Map();
        queueRows.forEach(r => {
            if (!clinicByPatient.has(r.national_id)) clinicByPatient.set(r.national_id, []);
            clinicByPatient.get(r.national_id).push(r.clinic);
        });
        results.forEach(r => { r.clinics = (clinicByPatient.get(r.patient_id) || []).join(', '); });

        return { results, patientCount: patientIds.length, queueRows };
    }

    // ---------------------------------------------------------------
    // Rendering
    // ---------------------------------------------------------------
    function badgeForNeeds(v) {
        if (v.startsWith('YES')) return `<span class="status-closed">${v}</span>`;
        if (v.startsWith('NO')) return `<span class="status-open">${v}</span>`;
        return `<span class="status-pending">${v}</span>`;
    }

    function renderTable(rows) {
        if (!rows.length) return `
            <div class="text-center text-gray-400 py-14">
                <i class="ri-inbox-line text-3xl block mb-2"></i>
                لا توجد نتائج
            </div>`;
        return `
        <div class="overflow-x-auto rounded-lg border border-gray-100">
        <table class="min-w-full text-sm text-right border-collapse">
          <thead class="bg-gray-100 sticky top-0">
            <tr>
              <th class="p-2 border">الرقم القومي</th>
              <th class="p-2 border">العيادة</th>
              <th class="p-2 border">اسم العلاج</th>
              <th class="p-2 border">رقم القرار</th>
              <th class="p-2 border">حالة القرار</th>
              <th class="p-2 border">القيمة المتبقية</th>
              <th class="p-2 border">تاريخ الانتهاء</th>
              <th class="p-2 border">حالة الانتهاء</th>
              <th class="p-2 border">الحد الأدنى الفعّال</th>
              <th class="p-2 border">يحتاج تجديد؟</th>
              <th class="p-2 border">تم تجديده مسبقاً؟</th>
              <th class="p-2 border">تم تقديم طلب؟</th>
              <th class="p-2 border">السبب</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r, i) => `
              <tr class="${r.needs_new_decree.startsWith('YES') ? '' : 'text-gray-400'} ${i % 2 ? 'bg-gray-50/60' : ''} hover:bg-indigo-50/40 transition-colors">
                <td class="p-2 border">${r.patient_id}</td>
                <td class="p-2 border">${r.clinics || ''}</td>
                <td class="p-2 border">${r.decree_unique_name || ''}</td>
                <td class="p-2 border">${r.decree_number || ''}</td>
                <td class="p-2 border">${r.decree_status || ''}</td>
                <td class="p-2 border">${Number(r.decree_value_left || 0).toLocaleString()}</td>
                <td class="p-2 border">${fmt(r.expiry_date)}</td>
                <td class="p-2 border">${r.expiry_status}</td>
                <td class="p-2 border">${typeof r.effective_threshold === 'number' ? Math.round(r.effective_threshold).toLocaleString() : r.effective_threshold}</td>
                <td class="p-2 border">${badgeForNeeds(r.needs_new_decree)}</td>
                <td class="p-2 border">${r.superseded_by_newer_decree ? '<span class="status-open">نعم</span>' : ''}</td>
                <td class="p-2 border">${r.request_placed ? `<span class="status-open">${r.request_status || 'نعم'}</span>` : ''}</td>
                <td class="p-2 border text-xs">${r.reason}</td>
              </tr>`).join('')}
          </tbody>
        </table>
        </div>`;
    }

    function exportToExcel(rows, filename) {
        if (!window.XLSX) { window.showToast && window.showToast('UN-EXPORTABLE', 'error'); return; }
        const sheetRows = rows.map(r => ({
            'الرقم القومي': r.patient_id,
            'العيادة': r.clinics,
            'اسم العلاج': r.decree_unique_name,
            'رقم القرار': r.decree_number,
            'حالة القرار': r.decree_status,
            'القيمة المتبقية': r.decree_value_left,
            'تاريخ الانتهاء': fmt(r.expiry_date),
            'أيام حتى الانتهاء': r.days_to_expiry,
            'حالة الانتهاء': r.expiry_status,
            'الحد الأدنى للقيمه المتبقيه بالقرار': r.effective_threshold,
            'قرار يحتاج تجديد؟': r.needs_new_decree,
            'تم تجديده مسبقاً؟': r.superseded_by_newer_decree ? 'نعم' : '',
            'تم تقديم طلب؟': r.request_placed ? (r.request_status || 'نعم') : '',
            'السبب': r.reason,
        }));
        const ws = XLSX.utils.json_to_sheet(sheetRows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Results');
        XLSX.writeFile(wb, filename);
    }

    async function handleRun() {
        const from = document.getElementById('decreeFromDate').value;
        const to = document.getElementById('decreeToDate').value;
        if (!from || !to) { window.showToast && window.showToast('اختر الفترة أولاً', 'error'); return; }

        const statusEl = document.getElementById('decreeRunStatus');
        statusEl.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري التحليل…';
        try {
            const { results, patientCount } = await runAnalysis(from, to);
            _lastResults = results;

            const renewals = results.filter(r => r.needs_new_decree.startsWith('YES'));
            const newTreatments = results.filter(r => r.needs_new_decree_now.startsWith('YES'));

            document.getElementById('decreePatientCount').textContent = patientCount;
            document.getElementById('decreeRenewCount').textContent = renewals.length;
            document.getElementById('decreeNewTreatCount').textContent = newTreatments.length;

            document.getElementById('decreeResultsRenew').innerHTML = renderTable(renewals);
            document.getElementById('decreeResultsNewTreat').innerHTML = renderTable(newTreatments);
            document.getElementById('decreeResultsAll').innerHTML = renderTable(results);

            statusEl.innerHTML = `<i class="ri-checkbox-circle-line text-emerald-600"></i> تم — ${patientCount} مريض`;
        } catch (e) {
            console.error(e);
            statusEl.textContent = '';
            window.showToast && window.showToast('حدث خطأ أثناء التحليل', 'error');
        }
    }

    function switchTab(tab) {
        ['renew', 'newtreat', 'all'].forEach(t => {
            document.getElementById(`decreeTab_${t}`).classList.toggle('hidden', t !== tab);
            document.getElementById(`decreeTabBtn_${t}`).classList.toggle('report-tab', true);
            document.getElementById(`decreeTabBtn_${t}`).classList.toggle('active', t === tab);
        });
    }

    function renderShell() {
        const container = document.getElementById('decreeRenewalSection');
        if (!container) return;
        container.innerHTML = `
        <div class="bg-white rounded-xl shadow p-6">
          <div class="flex items-center justify-between flex-wrap gap-3 mb-4">
            <h2 class="text-xl font-bold flex items-center gap-2">
              <i class="ri-file-shield-2-line text-indigo-500"></i>
              تجديد القرارات العلاجية — Decree Renewal
            </h2>
            <span id="decreeRunStatus" class="text-sm text-gray-500"></span>
          </div>

          <div class="flex flex-wrap gap-3 items-end mb-5 p-3 bg-gray-50 border border-gray-200 rounded-xl">
            <div>
              <label class="block text-xs text-gray-500 mb-1">من تاريخ الحجز</label>
              <input type="date" id="decreeFromDate" class="p-2 border rounded-lg">
            </div>
            <div>
              <label class="block text-xs text-gray-500 mb-1">إلى تاريخ الحجز</label>
              <input type="date" id="decreeToDate" class="p-2 border rounded-lg">
            </div>
            <button onclick="window._decreeRenewalRun()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg hover:bg-indigo-700 inline-flex items-center gap-1.5">
              <i class="ri-play-circle-line"></i> تحليل
            </button>
            <button onclick="window._decreeRenewalExport('renew')" class="bg-gray-200 px-4 py-2 rounded-lg hover:bg-gray-300 inline-flex items-center gap-1.5">
              <i class="ri-file-excel-line"></i> تصدير قرارات تحتاج إلي تجديد
            </button>
            <button onclick="window._decreeRenewalExport('all')" class="bg-gray-200 px-4 py-2 rounded-lg hover:bg-gray-300 inline-flex items-center gap-1.5">
              <i class="ri-file-excel-line"></i> تصدير الكل
            </button>
          </div>

          <div class="grid grid-cols-3 gap-4 mb-5">
            <div class="stats-card bg-indigo-50 rounded-lg p-4 text-center">
              <i class="ri-group-line text-indigo-500 text-lg"></i>
              <div class="stat-number text-indigo-700" id="decreePatientCount">0</div>
              <div class="text-sm text-gray-500">عدد المرضى في الفترة</div>
            </div>
            <div class="stats-card bg-red-50 rounded-lg p-4 text-center">
              <i class="ri-alarm-warning-line text-red-500 text-lg"></i>
              <div class="stat-number text-red-700" id="decreeRenewCount">0</div>
              <div class="text-sm text-gray-500">قرارات تحتاج تجديد</div>
            </div>
            <div class="stats-card bg-amber-50 rounded-lg p-4 text-center">
              <i class="ri-flask-line text-amber-500 text-lg"></i>
              <div class="stat-number text-amber-700" id="decreeNewTreatCount">0</div>
              <div class="text-sm text-gray-500">علاج نشط بلا قرار مفتوح</div>
            </div>
          </div>

          <div class="flex gap-1 border-b mb-4">
            <button id="decreeTabBtn_renew" class="report-tab active pb-2 px-2" onclick="window._decreeRenewalTab('renew')">
              <i class="ri-refresh-line"></i> تحتاج تجديد
            </button>
            <button id="decreeTabBtn_newtreat" class="report-tab pb-2 px-2" onclick="window._decreeRenewalTab('newtreat')">
              <i class="ri-capsule-line"></i> علاج بلا قرار مفتوح
            </button>
            <button id="decreeTabBtn_all" class="report-tab pb-2 px-2" onclick="window._decreeRenewalTab('all')">
              <i class="ri-list-check-2"></i> كل النتائج
            </button>
          </div>

          <div id="decreeTab_renew"><div id="decreeResultsRenew"></div></div>
          <div id="decreeTab_newtreat" class="hidden"><div id="decreeResultsNewTreat"></div></div>
          <div id="decreeTab_all" class="hidden"><div id="decreeResultsAll"></div></div>
        </div>`;

        // default range: today back 90 days
        const to = new Date();
        const from = new Date(); from.setDate(from.getDate() - 90);
        document.getElementById('decreeToDate').value = to.toISOString().slice(0, 10);
        document.getElementById('decreeFromDate').value = from.toISOString().slice(0, 10);
    }

    window._decreeRenewalRun = handleRun;
    window._decreeRenewalTab = switchTab;
    window._decreeRenewalExport = function (which) {
        if (!_lastResults) { window.showToast && window.showToast('ابدأ التحليل أولاً', 'error'); return; }
        const rows = which === 'renew' ? _lastResults.filter(r => r.needs_new_decree.startsWith('YES')) : _lastResults;
        exportToExcel(rows, `decree_renewal_${which}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    };

    window.loadDecreeRenewal = function () {
        if (!(window.isAppOwner && window.isAppOwner())) {
            _rendered = false; // so it re-checks and renders properly once ownership is granted
            if (window.renderOwnerLockedNotice) {
                window.renderOwnerLockedNotice('decreeRenewalSection', 'تجديد القرارات العلاجية');
            } else {
                const el = document.getElementById('decreeRenewalSection');
                if (el) el.innerHTML = `<div class="bg-white rounded-xl shadow p-10 text-center text-gray-500">This module is a system asset currently under modification.</div>`;
            }
            return;
        }
        if (!_rendered) { renderShell(); _rendered = true; }
    };

    window.decreeRenewalReady = true;
})();