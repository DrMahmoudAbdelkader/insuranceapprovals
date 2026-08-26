/**
 * HIS Monthly Surveillance / Audit — browser module
 * ---------------------------------------------------
 * UI wrapper around the same logic as the standalone his-monthly-audit.mjs
 * CLI script, adapted to run in the browser as a normal loader module:
 *
 *   - No node:fs / process.env — Supabase URL + auth come from the same
 *     window.getHeaders() the rest of the app already uses; the HIS
 *     import-his-prescription edge function URL is derived the same way.
 *   - No CLI args — a small date-range form drives it instead.
 *   - No CSV files on disk — results render as tables in the section, with
 *     "Download CSV" buttons that build a Blob client-side.
 *   - Long-running sweep gets a visible progress bar + log instead of
 *     console.log, since this now runs on the user's tab, not a terminal.
 *
 * Same two checks as the CLI script:
 *   1. Unmapped HIS item codes (written to prescription_import_unmapped_items,
 *      same as the live import panel — this module does not touch
 *      service_items itself; approving stays a manual step).
 *   2. Suspect UOM conversion factors (report only — UOM_CONVERSION_FACTORS
 *      in index.ts is still hand-edited after review, same as before).
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const HIS_API_BASE = `${SUPABASE_URL}/functions/v1/import-his-prescription`;
    const ITEM_TABLE = 'service_items';

    const CONCURRENCY = 2;      // keep low — HIS is a scraped legacy portal
    const DELAY_MS = 400;
    const MIN_OCCURRENCES = 3;
    const FACTOR_TOLERANCE = 0.15;
    const MIN_AGREEMENT_RATIO = 0.6;

    /* ─── Supabase / HIS helpers ────────────────────────────────────────────── */
    function authHeaders(extra = {}) {
        const base = window.getHeaders ? window.getHeaders() : {};
        return { 'Content-Type': 'application/json', ...base, ...extra };
    }

    async function sb(path) {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: authHeaders() });
        if (!res.ok) throw new Error(`Supabase GET ${path} failed: HTTP ${res.status}: ${await res.text()}`);
        return res.json();
    }

    async function sbUpsert(path, body, onConflict) {
        const url = `${SUPABASE_URL}/rest/v1/${path}${onConflict ? `?on_conflict=${onConflict}` : ''}`;
        const res = await fetch(url, {
            method: 'POST',
            headers: authHeaders({ Prefer: 'resolution=merge-duplicates' }),
            body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`Supabase upsert ${path} failed: HTTP ${res.status}: ${await res.text()}`);
        return res.json().catch(() => null);
    }

    async function fetchHIS(mr, date, { debug = false } = {}) {
        const res = await fetch(HIS_API_BASE, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ mr, date, source: 'approval_tracking', ...(debug ? { debug: true } : {}) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || `HIS import failed: HTTP ${res.status}`);
        return data;
    }

    /* ─── Small utilities ───────────────────────────────────────────────────── */
    function median(values) {
        const sorted = [...values].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }

    function monthRange(month) {
        const [y, m] = month.split('-').map(Number);
        if (!y || !m) throw new Error(`Month must be YYYY-MM, got "${month}"`);
        const from = `${y}-${String(m).padStart(2, '0')}-01`;
        const lastDay = new Date(y, m, 0).getDate();
        const to = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        return { from, to };
    }

    function csvEscape(value) {
        const s = String(value ?? '');
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }

    function toCsv(rows, cols) {
        const lines = [cols.join(',')];
        for (const row of rows) lines.push(cols.map((c) => csvEscape(row[c])).join(','));
        return lines.join('\n');
    }

    function downloadCsv(filename, rows, cols) {
        const blob = new Blob([toCsv(rows, cols)], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // ─── Manual MR-list mode: parse an uploaded Excel file (col 1 = date,
    // col 2 = MR code) into (mr, date) pairs, using the same global XLSX
    // (SheetJS) library the rest of the app already loads for exports. ───────
    function normalizeExcelDate(value) {
        // NOTE: deliberately does NOT trust a JS Date object built by SheetJS's
        // cellDates conversion. That conversion constructs the Date using the
        // browser's LOCAL timezone, and a floating-point rounding quirk in its
        // serial->date math lands a few seconds before local midnight. In a
        // timezone ahead of UTC (e.g. Africa/Cairo, UTC+3) that pushes the
        // instant back across the UTC day boundary entirely, so
        // date.toISOString() silently returns the PREVIOUS calendar day.
        // Reproduced directly against a real upload: serial 46252 (18-08-2026,
        // a clean integer, no ambiguity) became "2026-08-17T20:59:51.000Z"
        // under TZ=Africa/Cairo vs the correct "2026-08-18T00:00:00.000Z"
        // under TZ=UTC. Every date in a Cairo-local browser was one day early.
        // Fix: always convert from the raw numeric serial ourselves with
        // fixed UTC arithmetic (Math.round strips the float fuzz before any
        // day math happens), which is identical in every timezone.
        if (value instanceof Date && !isNaN(value)) {
            // A Date slipped through (e.g. a non-serial source); rebuild the
            // calendar day from its LOCAL fields, since that's how it was
            // presented to the user in the spreadsheet, then re-derive via
            // the same UTC-safe path below for consistency.
            const serial = 25569 + (Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86400000);
            return normalizeExcelDate(serial);
        }
        if (typeof value === 'number' && Number.isFinite(value)) {
            // Excel serial date, 1900 date system. Round to the nearest whole
            // day FIRST so no fractional-second drift can cross a day
            // boundary, then build the instant with Date.UTC — never the
            // local constructor — so the result is identical regardless of
            // which timezone the browser is running in.
            const excelEpochUTC = Date.UTC(1899, 11, 30);
            const wholeDays = Math.round(value);
            const d = new Date(excelEpochUTC + wholeDays * 86400000);
            if (!isNaN(d)) return d.toISOString().slice(0, 10);
        }
        if (typeof value === 'string') {
            const s = value.trim();
            if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
            // dd/mm/yyyy or dd-mm-yyyy typed directly into a text cell.
            const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
            if (dmy) {
                const day = Number(dmy[1]), month = Number(dmy[2]), year = Number(dmy[3]);
                if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
                    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                }
            }
            // Last resort only — avoid the same local-timezone trap as above
            // by reading UTC getters off whatever Date.parse produces.
            const parsed = new Date(s);
            if (!isNaN(parsed)) {
                return `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}-${String(parsed.getUTCDate()).padStart(2, '0')}`;
            }
        }
        return null;
    }

    function parseMrExcelFile(file) {
        return new Promise((resolve, reject) => {
            if (typeof XLSX === 'undefined') {
                reject(new Error('مكتبة قراءة Excel (XLSX) غير محمّلة في هذه الصفحة'));
                return;
            }
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const data = new Uint8Array(e.target.result);
                    // Deliberately NOT passing cellDates: true — see the long
                    // comment on normalizeExcelDate() for why that option is
                    // unsafe (it builds JS Date objects via the browser's
                    // LOCAL timezone and can silently roll the date back one
                    // day in timezones ahead of UTC, e.g. Africa/Cairo).
                    // Cells come through as raw numeric Excel serials instead,
                    // which normalizeExcelDate converts with fixed UTC math.
                    const wb = XLSX.read(data, { type: 'array' });
                    const sheet = wb.Sheets[wb.SheetNames[0]];
                    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, blankrows: false });

                    // Rows whose first column doesn't parse as a date are
                    // silently skipped — this naturally drops a header row
                    // like "التاريخ | كود MR" without any special-casing.
                    const seen = new Map();
                    for (const row of rows) {
                        if (!row || row.length < 2) continue;
                        const dateStr = normalizeExcelDate(row[0]);
                        const rawMr = row[1];
                        if (!dateStr || rawMr === undefined || rawMr === null || rawMr === '') continue;
                        const mr = typeof rawMr === 'number' ? String(Math.trunc(rawMr)) : String(rawMr).trim();
                        if (!mr) continue;
                        seen.set(`${mr}|${dateStr}`, { mr, date: dateStr });
                    }
                    resolve([...seen.values()]);
                } catch (err) { reject(err); }
            };
            reader.onerror = () => reject(new Error('فشلت قراءة الملف'));
            reader.readAsArrayBuffer(file);
        });
    }

    // ─── Service types cache, used to populate the "type" dropdown when
    // resolving an unmatched HIS code into a priced service_items row. ──────
    let _serviceTypesCache = null;
    async function ensureServiceTypesLoaded() {
        if (_serviceTypesCache) return _serviceTypesCache;
        try {
            _serviceTypesCache = await sb('service_types?select=id,type_name&order=type_name.asc');
        } catch (e) {
            _serviceTypesCache = [];
        }
        return _serviceTypesCache;
    }
    function typeLabel(typeName) {
        return typeName === 'medications' ? 'أدوية'
             : typeName === 'labs' ? 'تحاليل'
             : typeName === 'scans' ? 'أشعة'
             : typeName === 'consumables' ? 'مستهلكات'
             : (typeName || 'أخرى');
    }

    // Bounded-concurrency batch runner — continues past individual failures,
    // same as the CLI version, but reports progress to a callback instead of
    // process.stderr.
    async function runBatched(items, worker, concurrency, delayMs, onProgress) {
        const results = [];
        for (let i = 0; i < items.length; i += concurrency) {
            const batch = items.slice(i, i + concurrency);
            const settled = await Promise.allSettled(batch.map(worker));
            results.push(...settled);
            if (onProgress) onProgress(Math.min(i + concurrency, items.length), items.length);
            if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        }
        return results;
    }

    /* ─── Core audit run ────────────────────────────────────────────────────── */
    // auditPairs() does the actual work — steps 2-4 below — against whatever
    // (mr, date) pairs it's handed. runAudit() derives those pairs from
    // prescription_orders for a month (the original "automatic" flow).
    // runManualAudit() takes pairs straight from an uploaded Excel file
    // instead, so you can audit a specific hand-picked list of MR codes.
    async function auditPairs(pairs, { onLog, onProgress, debug = false } = {}) {
        const log = (msg) => onLog && onLog(msg);

        log(`${pairs.length} distinct patient/date pairs to check against HIS.`);
        if (!pairs.length) {
            return { pairs: [], fetchErrors: [], allItems: [], allItemsCount: 0, unmapped: [], uomFlags: [], skippedQuantityType: 0, zeroItemTraces: [] };
        }

        // 1) Pull each pair fresh from HIS.
        log('Fetching each pair from HIS (this talks to a legacy portal — be patient)...');
        const allItems = [];
        const fetchErrors = [];
        // Only populated in debug mode: for any pair that comes back with
        // zero items, keep the edge function's step-by-step trace (login,
        // each approvalStatus search, response byte counts/snippets) so a
        // genuinely-empty result can be told apart from a dead/expired HIS
        // session or a search that silently matched nothing.
        const zeroItemTraces = [];
        const settled = await runBatched(
            pairs,
            async (pair) => {
                const result = await fetchHIS(pair.mr, pair.date, { debug });
                const items = result.items || [];
                for (const item of items) allItems.push(item);
                if (debug && items.length === 0) {
                    zeroItemTraces.push({ mr: pair.mr, date: pair.date, trace: result.debug_trace || null });
                }
            },
            CONCURRENCY,
            DELAY_MS,
            (done, total) => onProgress && onProgress(done, total),
        );
        settled.forEach((result, i) => {
            if (result.status === 'rejected') {
                fetchErrors.push({ ...pairs[i], error: String(result.reason?.message || result.reason) });
            }
        });
        log(`Pulled ${allItems.length} line items from ${pairs.length - fetchErrors.length}/${pairs.length} pairs (${fetchErrors.length} failed).`);
        if (debug && zeroItemTraces.length) {
            log(`⚠ ${zeroItemTraces.length} pair(s) returned 0 items — trace captured for each, see diagnostics below.`);
        }

        // 2) Unmapped codes — also tag every raw item with matched:true/false
        //    so the full extracted-items list can show it per row.
        log('Checking item codes against service_items...');
        const distinctCodes = [...new Set(allItems.map((i) => i.his_item_code).filter(Boolean))];
        const mappedRows = distinctCodes.length
            ? await sb(`${ITEM_TABLE}?select=his_code&is_active=eq.true&his_code=in.(${distinctCodes.map(encodeURIComponent).join(',')})`)
            : [];
        const mappedCodes = new Set(mappedRows.map((r) => r.his_code));
        const unmappedByCode = new Map();
        for (const item of allItems) {
            item.matched = !!item.his_item_code && mappedCodes.has(item.his_item_code);
            if (!item.his_item_code || item.matched) continue;
            const existing = unmappedByCode.get(item.his_item_code);
            if (existing) existing.occurrences += 1;
            else
                unmappedByCode.set(item.his_item_code, {
                    his_code: item.his_item_code,
                    his_name: item.his_item_name,
                    service_type: item.service_type,
                    occurrences: 1,
                    sample_mr: item.mr_code,
                    sample_date: item.order_date,
                });
        }
        log(`${unmappedByCode.size} distinct unmapped item codes found.`);

        if (unmappedByCode.size) {
            log('Recording unmapped codes in prescription_import_unmapped_items...');
            for (const item of allItems) {
                if (!unmappedByCode.has(item.his_item_code)) continue;
                try {
                    await sbUpsert(
                        'prescription_import_unmapped_items',
                        {
                            his_code: item.his_item_code,
                            his_item_name: item.his_item_name,
                            service_type: item.service_type,
                            quantity: Number(item.quantity || 1),
                            source_mr: item.mr_code,
                            source_date: item.order_date,
                            status: 'pending',
                            created_by: null,
                        },
                        'his_code%2Csource_mr%2Csource_date',
                    );
                } catch (error) {
                    log(`  audit write failed for ${item.his_item_code} (${item.mr_code}/${item.order_date}): ${error.message}`);
                }
            }
        }

        // 3) UOM factor review (Dose-type items only).
        log('Analyzing UOM conversion factors (Dose-type items only)...');
        const byCode = new Map();
        let skippedQuantityType = 0;
        for (const item of allItems) {
            if (item.calculation_type === 'QUANTITY') { skippedQuantityType++; continue; }
            if (item.priced_units == null || !item.displayed_quantity || item.uom_factor_used == null) continue;
            const impliedFactor = item.priced_units / item.displayed_quantity;
            if (!Number.isFinite(impliedFactor) || impliedFactor <= 0) continue;
            const list = byCode.get(item.his_item_code) || [];
            list.push({ impliedFactor, currentFactor: item.uom_factor_used, mr: item.mr_code, date: item.order_date });
            byCode.set(item.his_item_code, list);
        }

        const uomFlags = [];
        for (const [code, occurrences] of byCode.entries()) {
            if (occurrences.length < MIN_OCCURRENCES) continue;
            const currentFactor = occurrences[0].currentFactor;
            const impliedValues = occurrences.map((o) => o.impliedFactor);
            const medianImplied = median(impliedValues);
            const agreeing = impliedValues.filter((v) => Math.abs(v - medianImplied) <= FACTOR_TOLERANCE * Math.max(medianImplied, 1)).length;
            const agreementRatio = agreeing / impliedValues.length;
            const disagreesWithConfigured = Math.abs(medianImplied - currentFactor) > FACTOR_TOLERANCE * Math.max(currentFactor, 1);
            if (disagreesWithConfigured && agreementRatio >= MIN_AGREEMENT_RATIO) {
                uomFlags.push({
                    his_code: code,
                    occurrences: occurrences.length,
                    current_factor: currentFactor,
                    median_implied_factor: Math.round(medianImplied * 100) / 100,
                    suggested_factor: Math.round(medianImplied),
                    agreement_ratio: Math.round(agreementRatio * 100) + '%',
                    sample_mr: occurrences[0].mr,
                    sample_date: occurrences[0].date,
                });
            }
        }
        log(`${uomFlags.length} item codes look like they have the wrong UOM conversion factor (${skippedQuantityType} Quantity-type line items excluded).`);

        return {
            pairs, fetchErrors, allItems, allItemsCount: allItems.length,
            unmapped: [...unmappedByCode.values()], uomFlags, skippedQuantityType, zeroItemTraces,
        };
    }

    async function runAudit(from, to, opts = {}) {
        const log = (msg) => opts.onLog && opts.onLog(msg);
        log(`Auditing ${from} .. ${to}`);
        log('Fetching imported HIS prescriptions for the range...');
        const orders = await sb(
            `prescription_orders?select=source_mr,order_date&source_system=eq.HIS&order_date=gte.${from}&order_date=lte.${to}&source_mr=not.is.null`
        );
        const pairs = [...new Map(orders.map((o) => [`${o.source_mr}|${o.order_date}`, { mr: o.source_mr, date: o.order_date }])).values()];
        return auditPairs(pairs, opts);
    }

    // Manual mode — pairs come straight from the uploaded Excel file instead
    // of being derived from prescription_orders.
    async function runManualAudit(pairs, opts = {}) {
        const log = (msg) => opts.onLog && opts.onLog(msg);
        log(`Auditing ${pairs.length} MR/date entries from the uploaded file...`);
        if (opts.debug) log('Debug mode: requesting the full HIS trace for any pair that returns 0 items.');
        return auditPairs(pairs, opts);
    }

    /* ─── UI ─────────────────────────────────────────────────────────────────── */
    let _running = false;
    let _lastResult = null;
    let _lastRangeLabel = '';

    function statRow(label, value) {
        return `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid #f1f5f9;font-size:13px;">
            <span style="color:#64748b;">${label}</span><span style="font-weight:600;color:#1e293b;">${value}</span>
        </div>`;
    }

    function tableHtml(rows, cols, emptyLabel) {
        if (!rows.length) return `<div style="padding:16px;text-align:center;color:#94a3b8;font-size:13px;">${emptyLabel}</div>`;
        const head = cols.map((c) => `<th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">${c}</th>`).join('');
        const body = rows.map((r) => `<tr>${cols.map((c) => `<td style="padding:6px 8px;font-size:12px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${r[c] ?? ''}</td>`).join('')}</tr>`).join('');
        return `<div style="overflow-x:auto;max-height:320px;overflow-y:auto;"><table style="width:100%;border-collapse:collapse;">
            <thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
    }

    // Same as tableHtml, but with an explicit label map (so column keys can
    // stay in English/snake_case while headers show in Arabic).
    function tableHtmlLabeled(rows, cols, labels, emptyLabel) {
        if (!rows.length) return `<div style="padding:16px;text-align:center;color:#94a3b8;font-size:13px;">${emptyLabel}</div>`;
        const head = cols.map((c) => `<th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">${labels[c] || c}</th>`).join('');
        const body = rows.map((r) => `<tr>${cols.map((c) => `<td style="padding:6px 8px;font-size:12px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${r[c] ?? ''}</td>`).join('')}</tr>`).join('');
        return `<div style="overflow-x:auto;max-height:360px;overflow-y:auto;"><table style="width:100%;border-collapse:collapse;">
            <thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
    }

    // Unmatched-items table with an editable type/price per row and a save
    // button — this is what lets you resolve a "no match" HIS code yourself.
    // Rows are addressed by index into result.unmapped (not by embedding the
    // his_code string into onclick attributes), so odd characters in a code
    // or item name can't break the generated markup.
    function unmatchedTableHtml(unmatchedItems, typesCache) {
        if (!unmatchedItems.length) {
            return `<div style="padding:16px;text-align:center;color:#94a3b8;font-size:13px;">لا توجد أكواد غير مربوطة لهذه الفترة.</div>`;
        }
        const typeOptions = (selectedTypeName) => {
            let opts = '<option value="">اختر النوع</option>';
            for (const t of typesCache) {
                const selected = t.type_name === selectedTypeName ? 'selected' : '';
                opts += `<option value="${t.id}" ${selected}>${typeLabel(t.type_name)}</option>`;
            }
            return opts;
        };
        const rows = unmatchedItems.map((item, idx) => `
            <tr id="hisUnmatchedRow_${idx}">
                <td style="padding:6px 8px;font-size:12px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${item.his_code ?? ''}</td>
                <td style="padding:6px 8px;font-size:12px;border-bottom:1px solid #f1f5f9;">${item.his_name ?? ''}</td>
                <td style="padding:6px 8px;font-size:12px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${item.occurrences ?? ''}</td>
                <td style="padding:6px 8px;font-size:12px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${item.sample_mr ?? ''}</td>
                <td style="padding:6px 8px;font-size:12px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">${item.sample_date ?? ''}</td>
                <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;">
                    <select id="hisUnmatchedType_${idx}" style="font-size:12px;border:1px solid #e5e7eb;border-radius:6px;padding:4px 6px;">
                        ${typeOptions(item.service_type)}
                    </select>
                </td>
                <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;">
                    <input id="hisUnmatchedPrice_${idx}" type="number" min="0" step="0.01" placeholder="السعر العام"
                           style="width:90px;font-size:12px;border:1px solid #e5e7eb;border-radius:6px;padding:4px 6px;">
                </td>
                <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">
                    <button onclick="window._hisSaveUnmatched(${idx})"
                            style="background:#059669;color:#fff;border:none;border-radius:6px;padding:5px 10px;font-size:11px;cursor:pointer;">
                        حفظ كمطابق
                    </button>
                </td>
            </tr>`).join('');
        return `<div style="overflow-x:auto;max-height:360px;overflow-y:auto;">
            <table style="width:100%;border-collapse:collapse;">
                <thead><tr>
                    <th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">كود HIS</th>
                    <th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">اسم الصنف</th>
                    <th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">مرات التكرار</th>
                    <th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">MR عينة</th>
                    <th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">تاريخ عينة</th>
                    <th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">النوع</th>
                    <th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;">السعر العام</th>
                    <th style="text-align:right;padding:6px 8px;font-size:11px;color:#64748b;border-bottom:1px solid #e5e7eb;white-space:nowrap;"></th>
                </tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
    }

    function render() {
        const section = document.getElementById('hisMonthlyAuditSection');
        if (!section) return;

        const now = new Date();
        const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

        section.innerHTML = `
        <div class="bg-white rounded-xl shadow p-6" style="max-width:1100px;margin:0 auto;">
            <h2 style="font-size:16px;font-weight:700;color:#1e293b;margin-bottom:4px;">تدقيق HIS الشهري</h2>
            <p style="font-size:12px;color:#64748b;margin-bottom:16px;">
                يعيد سحب وصفات HIS ويكشف الأكواد غير المربوطة ومعاملات تحويل الوحدات المشكوك فيها — إما تلقائياً لشهر كامل،
                أو لقائمة أكواد MR محددة ترفعها أنت.
            </p>

            <div style="display:flex;gap:16px;margin-bottom:14px;flex-wrap:wrap;">
                <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                    <input type="radio" name="hisAuditMode" value="month" checked onchange="window._hisAuditSetMode('month')">
                    تدقيق شهر كامل (تلقائي)
                </label>
                <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
                    <input type="radio" name="hisAuditMode" value="manual" onchange="window._hisAuditSetMode('manual')">
                    تدقيق قائمة أكواد MR (رفع ملف Excel)
                </label>
            </div>

            <div id="hisAuditMonthMode" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:14px;">
                <div>
                    <label style="display:block;font-size:11px;color:#64748b;margin-bottom:4px;">الشهر</label>
                    <input id="hisAuditMonth" type="month" value="${defaultMonth}" style="border:1px solid #e5e7eb;border-radius:8px;padding:7px 10px;font-size:13px;">
                </div>
                <button id="hisAuditRunBtn" style="background:#4f46e5;color:#fff;border:none;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:600;cursor:pointer;">
                    تشغيل التدقيق
                </button>
            </div>

            <div id="hisAuditManualMode" class="hidden" style="margin-bottom:14px;">
                <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;">
                    <div>
                        <label style="display:block;font-size:11px;color:#64748b;margin-bottom:4px;">
                            ملف Excel (العمود الأول: تاريخ الوصفة، العمود الثاني: كود MR)
                        </label>
                        <input id="hisAuditMrFile" type="file" accept=".xlsx,.xls" style="font-size:12px;">
                    </div>
                    <button id="hisAuditManualRunBtn" style="background:#4f46e5;color:#fff;border:none;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:600;cursor:pointer;">
                        استخراج وتشغيل التدقيق
                    </button>
                </div>
                <label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-top:8px;cursor:pointer;">
                    <input id="hisAuditManualDebug" type="checkbox" checked>
                    وضع التشخيص — احتفظ بتتبّع كامل (login/search) لأي MR يُرجع صفر عناصر، لمعرفة سبب عدم وجود بيانات (جلسة منتهية أم لا توجد بيانات فعلاً)
                </label>
            </div>

            <div id="hisAuditProgressWrap" class="hidden" style="margin-bottom:14px;">
                <div style="height:8px;background:#f1f5f9;border-radius:4px;overflow:hidden;">
                    <div id="hisAuditProgressBar" style="height:100%;width:0%;background:#4f46e5;transition:width .2s;"></div>
                </div>
                <div id="hisAuditProgressLabel" style="font-size:11px;color:#64748b;margin-top:4px;"></div>
            </div>

            <div id="hisAuditLog" style="background:#0f172a;color:#cbd5e1;font-family:monospace;font-size:11px;line-height:1.6;padding:10px 12px;border-radius:8px;max-height:160px;overflow-y:auto;display:none;margin-bottom:16px;"></div>

            <div id="hisAuditResults"></div>
        </div>`;

        document.getElementById('hisAuditRunBtn').addEventListener('click', onRunClick);
        document.getElementById('hisAuditManualRunBtn').addEventListener('click', onManualRunClick);
    }

    window._hisAuditSetMode = function (mode) {
        const monthMode = document.getElementById('hisAuditMonthMode');
        const manualMode = document.getElementById('hisAuditManualMode');
        if (monthMode) monthMode.style.display = mode === 'month' ? 'flex' : 'none';
        if (manualMode) manualMode.style.display = mode === 'manual' ? 'block' : 'none';
    };

    function appendLog(msg) {
        const el = document.getElementById('hisAuditLog');
        if (!el) return;
        el.style.display = 'block';
        el.innerHTML += `<div>${msg}</div>`;
        el.scrollTop = el.scrollHeight;
    }

    function setProgress(done, total) {
        const wrap = document.getElementById('hisAuditProgressWrap');
        const bar = document.getElementById('hisAuditProgressBar');
        const label = document.getElementById('hisAuditProgressLabel');
        if (!wrap) return;
        wrap.classList.remove('hidden');
        const pct = total ? Math.round((done / total) * 100) : 0;
        bar.style.width = pct + '%';
        label.textContent = `${done}/${total} pairs`;
    }

    async function onRunClick() {
        if (_running) return;
        const monthInput = document.getElementById('hisAuditMonth').value;
        if (!monthInput) { alert('اختر الشهر أولاً'); return; }

        const { from, to } = monthRange(monthInput);
        _lastRangeLabel = from === to ? from : `${from}_to_${to}`;

        const btn = document.getElementById('hisAuditRunBtn');
        const logEl = document.getElementById('hisAuditLog');
        const resultsEl = document.getElementById('hisAuditResults');
        logEl.innerHTML = ''; logEl.style.display = 'block';
        resultsEl.innerHTML = '';
        setProgress(0, 1);

        _running = true;
        btn.disabled = true; btn.textContent = 'جاري التدقيق...'; btn.style.opacity = '0.6';

        try {
            const result = await runAudit(from, to, {
                onLog: appendLog,
                onProgress: setProgress,
            });
            _lastResult = result;
            await ensureServiceTypesLoaded();
            renderResults(result);
        } catch (error) {
            appendLog(`❌ Audit failed: ${error.message}`);
        } finally {
            _running = false;
            btn.disabled = false; btn.textContent = 'تشغيل التدقيق'; btn.style.opacity = '1';
        }
    }

    async function onManualRunClick() {
        if (_running) return;
        const fileInput = document.getElementById('hisAuditMrFile');
        const file = fileInput.files && fileInput.files[0];
        if (!file) { alert('اختر ملف Excel أولاً'); return; }

        const btn = document.getElementById('hisAuditManualRunBtn');
        const logEl = document.getElementById('hisAuditLog');
        const resultsEl = document.getElementById('hisAuditResults');
        logEl.innerHTML = ''; logEl.style.display = 'block';
        resultsEl.innerHTML = '';
        setProgress(0, 1);

        let pairs;
        try {
            pairs = await parseMrExcelFile(file);
        } catch (error) {
            appendLog(`❌ تعذّرت قراءة الملف: ${error.message}`);
            return;
        }
        if (!pairs.length) {
            appendLog('❌ لم يتم العثور على أي صف صالح (تاريخ + كود MR) في الملف.');
            return;
        }
        appendLog(`تم استخراج ${pairs.length} صف صالح من الملف.`);
        _lastRangeLabel = 'manual-mr-list';
        const debugMode = document.getElementById('hisAuditManualDebug')?.checked ?? true;

        _running = true;
        btn.disabled = true; btn.textContent = 'جاري التدقيق...'; btn.style.opacity = '0.6';

        try {
            const result = await runManualAudit(pairs, {
                onLog: appendLog,
                onProgress: setProgress,
                debug: debugMode,
            });
            _lastResult = result;
            await ensureServiceTypesLoaded();
            renderResults(result);
        } catch (error) {
            appendLog(`❌ Audit failed: ${error.message}`);
        } finally {
            _running = false;
            btn.disabled = false; btn.textContent = 'استخراج وتشغيل التدقيق'; btn.style.opacity = '1';
        }
    }

    // Renders one collapsible <details> per zero-item MR/date pair, showing
    // the edge function's step-by-step trace (login, each approvalStatus
    // search) so a genuinely-empty result can be told apart from a dead
    // session, an authorization failure, or a search that silently matched
    // nothing for a reason visible in the response snippet.
    function diagnosticsHtml(zeroItemTraces) {
        if (!zeroItemTraces || !zeroItemTraces.length) return '';
        const blocks = zeroItemTraces.map(({ mr, date, trace }) => {
            if (!trace) {
                return `<details style="margin-bottom:8px;"><summary style="cursor:pointer;font-size:12px;color:#b45309;">MR ${escapeAttr(mr)} / ${escapeAttr(date)} — لا يوجد تتبّع (debug_trace غير موجود في الاستجابة)</summary></details>`;
            }
            const steps = trace.map((step) => `
                <div style="border:1px solid #f1f5f9;border-radius:6px;padding:6px 8px;margin:6px 0;font-size:11px;">
                    <div style="font-weight:600;color:#1e293b;">${escapeAttr(step.step)} — HTTP ${escapeAttr(step.status)}</div>
                    <div style="color:#64748b;margin-top:2px;">${Object.entries(step.notes || {}).map(([k, v]) => `${k}=${escapeAttr(v)}`).join(' · ')}</div>
                    ${step.response_snippet ? `<div style="color:#94a3b8;margin-top:4px;white-space:pre-wrap;">${escapeAttr(step.response_snippet)}</div>` : ''}
                </div>`).join('');
            return `<details style="margin-bottom:8px;">
                <summary style="cursor:pointer;font-size:12px;color:#b45309;">MR ${escapeAttr(mr)} / ${escapeAttr(date)} — ${trace.length} خطوة</summary>
                ${steps}
            </details>`;
        }).join('');
        return `
            <div style="display:flex;justify-content:space-between;align-items:center;margin:18px 0 6px;">
                <h3 style="font-size:13px;font-weight:700;color:#1e293b;">تشخيص الأزواج التي أرجعت صفر عناصر (${zeroItemTraces.length})</h3>
                <button id="hisAuditDownloadDiagnostics" style="font-size:11px;color:#4f46e5;background:none;border:1px solid #c7d2fe;border-radius:6px;padding:4px 10px;cursor:pointer;">تحميل JSON</button>
            </div>
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px;">${blocks}</div>`;
    }

    function escapeAttr(value) {
        return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    function renderResults(result) {
        const resultsEl = document.getElementById('hisAuditResults');
        if (!resultsEl) return;

        const summary = `
        <div style="border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px;margin-bottom:16px;">
            ${statRow('الأزواج التي تم تدقيقها', `${result.pairs.length - result.fetchErrors.length}/${result.pairs.length}`)}
            ${statRow('عدد الأصناف المسحوبة', result.allItemsCount)}
            ${statRow('أكواد غير مربوطة', result.unmapped.length)}
            ${statRow('معاملات تحويل مشكوك فيها', result.uomFlags.length)}
            ${result.fetchErrors.length ? statRow('أزواج فشلت', result.fetchErrors.length) : ''}
        </div>`;

        const allItemsCols = ['order_date', 'mr_code', 'his_item_code', 'his_item_name', 'service_type', 'quantity', 'status'];
        const allItemsColLabels = {
            order_date: 'التاريخ', mr_code: 'كود MR', his_item_code: 'كود HIS', his_item_name: 'اسم الصنف',
            service_type: 'النوع', quantity: 'الكمية', status: 'الحالة',
        };
        const allItemsRows = (result.allItems || []).map((it) => ({
            order_date: it.order_date ?? '',
            mr_code: it.mr_code ?? '',
            his_item_code: it.his_item_code ?? '',
            his_item_name: it.his_item_name ?? '',
            service_type: typeLabel(it.service_type),
            quantity: it.quantity ?? '',
            status: it.matched
                ? '<span style="color:#059669;font-weight:600;">مطابق</span>'
                : '<span style="color:#dc2626;font-weight:600;">غير مطابق</span>',
        }));

        const uomCols = ['his_code', 'occurrences', 'current_factor', 'median_implied_factor', 'suggested_factor', 'agreement_ratio', 'sample_mr', 'sample_date'];

        resultsEl.innerHTML = `
            ${summary}

            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <h3 style="font-size:13px;font-weight:700;color:#1e293b;">كل الأصناف المستخرجة (${allItemsRows.length})</h3>
                <button id="hisAuditDownloadAllItems" style="font-size:11px;color:#4f46e5;background:none;border:1px solid #c7d2fe;border-radius:6px;padding:4px 10px;cursor:pointer;">تحميل CSV</button>
            </div>
            ${tableHtmlLabeled(allItemsRows, allItemsCols, allItemsColLabels, 'لا توجد أصناف مستخرجة.')}

            <div style="display:flex;justify-content:space-between;align-items:center;margin:18px 0 6px;">
                <h3 style="font-size:13px;font-weight:700;color:#1e293b;">الأكواد غير المربوطة — عرّف السعر العام لربطها (${result.unmapped.length})</h3>
                <button id="hisAuditDownloadUnmapped" style="font-size:11px;color:#4f46e5;background:none;border:1px solid #c7d2fe;border-radius:6px;padding:4px 10px;cursor:pointer;">تحميل CSV</button>
            </div>
            ${unmatchedTableHtml(result.unmapped, _serviceTypesCache || [])}

            <div style="display:flex;justify-content:space-between;align-items:center;margin:18px 0 6px;">
                <h3 style="font-size:13px;font-weight:700;color:#1e293b;">معاملات تحويل الوحدات المشكوك فيها (${result.uomFlags.length})</h3>
                <button id="hisAuditDownloadUom" style="font-size:11px;color:#4f46e5;background:none;border:1px solid #c7d2fe;border-radius:6px;padding:4px 10px;cursor:pointer;">تحميل CSV</button>
            </div>
            ${tableHtml(result.uomFlags, uomCols, 'لا توجد معاملات مشكوك فيها لهذه الفترة.')}
            <p style="font-size:11px;color:#94a3b8;margin-top:8px;">
                لا يتم تعديل UOM_CONVERSION_FACTORS تلقائياً — راجع الجدول ثم عدّل القيم يدوياً في index.ts وأعد نشر الدالة.
            </p>

            ${diagnosticsHtml(result.zeroItemTraces)}
        `;

        document.getElementById('hisAuditDownloadAllItems').addEventListener('click', () => {
            downloadCsv(`extracted-items-${_lastRangeLabel}.csv`, (result.allItems || []).map((it) => ({
                order_date: it.order_date, mr_code: it.mr_code, his_item_code: it.his_item_code,
                his_item_name: it.his_item_name, service_type: it.service_type, quantity: it.quantity,
                matched: it.matched ? 'matched' : 'unmatched',
            })), ['order_date', 'mr_code', 'his_item_code', 'his_item_name', 'service_type', 'quantity', 'matched']);
        });
        document.getElementById('hisAuditDownloadUnmapped').addEventListener('click', () => {
            downloadCsv(`unmapped-${_lastRangeLabel}.csv`, result.unmapped, ['his_code', 'his_name', 'service_type', 'occurrences', 'sample_mr', 'sample_date']);
        });
        document.getElementById('hisAuditDownloadUom').addEventListener('click', () => {
            downloadCsv(`uom-factor-review-${_lastRangeLabel}.csv`, result.uomFlags, uomCols);
        });
        const diagBtn = document.getElementById('hisAuditDownloadDiagnostics');
        if (diagBtn) {
            diagBtn.addEventListener('click', () => {
                const blob = new Blob([JSON.stringify(result.zeroItemTraces, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url; a.download = `zero-item-diagnostics-${_lastRangeLabel}.json`;
                document.body.appendChild(a); a.click(); a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            });
        }
    }

    // Resolves one unmatched HIS code: looks up whether it already exists in
    // ITEM_TABLE (by his_code), then PATCHes or POSTs the type/price/active
    // flag accordingly. Explicit get-then-write instead of a REST upsert,
    // since his_code is only a *partial* unique index (where his_code is not
    // null) and Supabase's on_conflict= doesn't reliably infer that arbiter.
    window._hisSaveUnmatched = async function (idx) {
        if (!_lastResult || !_lastResult.unmapped[idx]) return;
        const item = _lastResult.unmapped[idx];
        const typeSelect = document.getElementById(`hisUnmatchedType_${idx}`);
        const priceInput = document.getElementById(`hisUnmatchedPrice_${idx}`);
        const row = document.getElementById(`hisUnmatchedRow_${idx}`);
        const typeId = typeSelect && typeSelect.value ? parseInt(typeSelect.value, 10) : null;
        const price = priceInput ? parseFloat(priceInput.value) : NaN;

        if (!typeId) { alert('اختر نوع الخدمة أولاً'); return; }
        if (!Number.isFinite(price) || price <= 0) { alert('أدخل سعراً عاماً صحيحاً أكبر من صفر'); return; }

        const typeObj = (_serviceTypesCache || []).find((t) => t.id === typeId);
        const btn = row ? row.querySelector('button') : null;
        if (btn) { btn.disabled = true; btn.textContent = 'جارٍ الحفظ...'; }

        try {
            const existing = await sb(`${ITEM_TABLE}?select=id&his_code=eq.${encodeURIComponent(item.his_code)}`);
            const payload = {
                his_code: item.his_code,
                item_name: item.his_name || item.his_code,
                type_id: typeId,
                type_name: typeObj ? typeObj.type_name : null,
                public_price: price,
                is_active: true,
            };

            if (existing && existing.length) {
                const res = await fetch(`${SUPABASE_URL}/rest/v1/${ITEM_TABLE}?id=eq.${existing[0].id}`, {
                    method: 'PATCH', headers: authHeaders(), body: JSON.stringify(payload),
                });
                if (!res.ok) throw new Error(await res.text());
            } else {
                const res = await fetch(`${SUPABASE_URL}/rest/v1/${ITEM_TABLE}`, {
                    method: 'POST', headers: authHeaders(), body: JSON.stringify(payload),
                });
                if (!res.ok) throw new Error(await res.text());
            }

            // Reflect the match locally — mark it matched in the full items
            // list, drop it from the unmatched list — then re-render.
            _lastResult.unmapped.splice(idx, 1);
            if (_lastResult.allItems) {
                _lastResult.allItems.forEach((it) => {
                    if (it.his_item_code === item.his_code) it.matched = true;
                });
            }
            appendLog(`✅ تم ربط "${item.his_code}" وحفظه بسعر ${price} ج.م.`);
            renderResults(_lastResult);
        } catch (error) {
            appendLog(`❌ فشل حفظ "${item.his_code}": ${error.message}`);
            if (btn) { btn.disabled = false; btn.textContent = 'حفظ كمطابق'; }
        }
    };

    /* ─── Public API (matches loader conventions) ───────────────────────────── */
    window.loadHisMonthlyAudit = function () {
        const section = document.getElementById('hisMonthlyAuditSection');
        if (section && !section.dataset.rendered) {
            section.dataset.rendered = 'true';
            render();
        }
    };

    window.hisMonthlyAuditReady = true;
})();