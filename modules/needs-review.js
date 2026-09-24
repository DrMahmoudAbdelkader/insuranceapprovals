/**
 * needs-review.js
 *
 * Triage tool for every raw value the pipeline has seen but not yet
 * decided on:
 *   - decree_name_map    (raw Decree_Description text)
 *   - item_name_map       (raw dispensed Item_Name text)
 *   - request_name_map    (raw "خطة العلاج" free text from placed requests)
 *
 * Each table has status: 'pending' | 'mapped' | 'ignored'. This screen
 * only ever shows 'pending' rows (toggle to see mapped/ignored too), and
 * offers two actions:
 *   - Ignore -> permanently marked, never resurfaces (distinct from the
 *     old single "resolved" flag: an ignored row's raw text is never
 *     re-touched by the nightly job again).
 *   - Map it -> you supply the unique_name (decree/item tabs) or pick an
 *     existing decree_unique_name from a searchable dropdown (requests
 *     tab). The moment you submit, this screen also promotes every
 *     matching pending row already sitting in the fact tables
 *     (decree_issued_decrees / decree_dispensed_items /
 *     decree_hospital_daily_export / decree_request_status_daily_export)
 *     — bounded by a WHERE on the exact raw text, so it's a cheap,
 *     one-off update, not a table scan.
 *
 * -------------------------------------------------------------------
 * CANONICAL-NAME MODEL (id is the source of truth, text is a cache)
 * -------------------------------------------------------------------
 * decree_unique_names / item_unique_names are the dimension tables:
 * one row per DISTINCT canonical name, each with its own integer id.
 * Every raw_text row in *_name_map, and every row in the fact tables,
 * carries that id as a foreign key. The text columns sitting next to
 * those ids (unique_name / decree_unique_name / unique_item_name) are
 * only a *cache* for fast reads without a join — they are not the
 * source of truth and must never be edited directly.
 *
 * Two things make that id trustworthy instead of accidentally getting
 * a second id for what is really the same canonical name:
 *
 *   1. getOrCreateUniqueNameId() first tries an exact match, then a
 *      case/whitespace-insensitive match, before creating a new
 *      dimension row. This is a client-side safety net, not a
 *      substitute for a real DB constraint — you should also have a
 *      unique index on lower(trim(name)) in decree_unique_names and
 *      item_unique_names (see the SQL note at the bottom of this file)
 *      so concurrent submissions can never create two ids for the
 *      same text even under a race.
 *
 *   2. If you ever need to CORRECT a canonical name (fix a typo, merge
 *      two names that turned out to mean the same decree), use the
 *      "الأسماء الموحدة" manager added to this screen instead of
 *      editing decree_unique_names/item_unique_names by hand. It
 *      updates the dimension row once and then cascades that same
 *      text into every cached text column across *_name_map and the
 *      fact tables, in one pass — so the id keeps working as a single
 *      point of correction like you described.
 *
 * decree_needs_review is retired — this reads the map tables directly.
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';

    const TABS = {
        decree: {
            table: 'decree_name_map',
            uniqueCol: 'unique_name',
            uniqueIdCol: 'unique_name_id',
            dimTable: 'decree_unique_names',
            label: 'وصف قرار (Decree)',
            badgeClass: 'bg-amber-100 text-amber-700',
        },
        item: {
            table: 'item_name_map',
            uniqueCol: 'unique_name',
            uniqueIdCol: 'unique_name_id',
            dimTable: 'item_unique_names',
            label: 'اسم صنف (Item)',
            badgeClass: 'bg-indigo-100 text-indigo-700',
        },
        request: {
            table: 'request_name_map',
            uniqueCol: 'decree_unique_name',
            uniqueIdCol: 'decree_unique_name_id',
            dimTable: 'decree_unique_names',
            label: 'وصف طلب (Request)',
            badgeClass: 'bg-emerald-100 text-emerald-700',
        },
    };

    // Every table that caches a canonical name's TEXT next to its id,
    // keyed by which dimension table that id points into. Used by the
    // rename/merge cascade so a correction in one place reaches all of
    // them without you having to remember/edit each one by hand.
    const CASCADE_TARGETS = {
        decree_unique_names: [
            { table: 'decree_name_map', idCol: 'unique_name_id', textCol: 'unique_name' },
            { table: 'request_name_map', idCol: 'decree_unique_name_id', textCol: 'decree_unique_name' },
            { table: 'decree_issued_decrees', idCol: 'decree_unique_name_id', textCol: 'decree_unique_name' },
            // Confirmed schema: this table has NO decree_unique_name_id
            // column at all -- decree_unique_name is a plain text column,
            // and there is a dedicated `promoted` boolean (with its own
            // partial index) for tracking pending rows. So this target has
            // to be matched by the OLD text value instead of an id, unlike
            // every other target in this list.
            { table: 'decree_hospital_daily_export', matchCol: 'decree_unique_name', textCol: 'decree_unique_name' },
            { table: 'decree_request_status_daily_export', matchCol: 'decree_unique_name', textCol: 'decree_unique_name' },
        ],
        item_unique_names: [
            { table: 'item_name_map', idCol: 'unique_name_id', textCol: 'unique_name' },
            { table: 'decree_dispensed_items', idCol: 'unique_item_id', textCol: 'unique_item_name' },
        ],
    };

    let _activeTab = 'decree';
    let _rows = [];
    let _showAll = false;             // false = pending only, true = all statuses
    let _decreeUniqueNames = [];       // for the request tab's searchable dropdown
    let _canonicalNames = [];          // {id, name}[] for the active tab's dimTable — drives the manager panel
    let _counts = { pending: 0, mapped: 0, ignored: 0 }; // summary cards for active tab
    let _searchQuery = '';             // client-side filter over already-fetched raw_text
    let _selected = new Set();         // raw_text values checked for bulk actions
    let _showCanonicalManager = false; // collapsed by default, it's a rarer/riskier action
    let _busyRows = new Set();         // raw_text values with a map/ignore request in flight (blocks double-submit)
    let _busyCanon = new Set();        // canonical-name ids with a rename/merge request in flight
    let _bulkBusy = false;             // true while a bulk-ignore batch is running
    let _searchDebounceTimer = null;   // debounces the search-filter re-render, not the fetch (search is client-side)

    // -----------------------------------------------------------------
    // Lightweight non-blocking toast notifications, replacing alert()
    // for anything that isn't a yes/no decision the user must make
    // (destructive confirmations still use confirm() -- see below).
    // -----------------------------------------------------------------
    function toastRoot() {
        let el = document.getElementById('needsReviewToastRoot');
        if (!el) {
            el = document.createElement('div');
            el.id = 'needsReviewToastRoot';
            el.style.cssText = 'position:fixed;bottom:1rem;left:50%;transform:translateX(-50%);z-index:9999;display:flex;flex-direction:column;gap:.5rem;align-items:center;pointer-events:none;';
            document.body.appendChild(el);
        }
        return el;
    }

    function toast(message, type) {
        const root = toastRoot();
        const cls = type === 'error' ? 'bg-red-600' : type === 'success' ? 'bg-emerald-600' : 'bg-gray-800';
        const icon = type === 'error' ? 'ri-error-warning-line' : type === 'success' ? 'ri-checkbox-circle-line' : 'ri-information-line';
        const node = document.createElement('div');
        node.className = `${cls} text-white text-sm px-4 py-2.5 rounded-lg shadow-lg flex items-center gap-2 max-w-md`;
        node.style.cssText = 'opacity:0;transform:translateY(6px);transition:opacity .15s ease,transform .15s ease;pointer-events:auto;';
        node.innerHTML = `<i class="${icon}"></i><span>${esc(message)}</span>`;
        root.appendChild(node);
        requestAnimationFrame(() => { node.style.opacity = '1'; node.style.transform = 'translateY(0)'; });
        const life = type === 'error' ? 5000 : 3000;
        setTimeout(() => {
            node.style.opacity = '0';
            node.style.transform = 'translateY(6px)';
            setTimeout(() => node.remove(), 200);
        }, life);
    }

    function headers(extra) {
        return { ...(window.getHeaders ? window.getHeaders() : {}), ...(extra || {}) };
    }

    function esc(s) {
        return String(s ?? '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[c]));
    }

    // Collapses the differences that most often cause the SAME canonical
    // name to end up as two different rows in the dimension table (extra
    // spaces, mixed casing for Latin item names, stray RTL/LTR marks).
    // Used only to DETECT a likely-existing match; the text actually
    // stored is always the trimmed, human-typed value, not this
    // normalized form.
    function normalizeForMatch(s) {
        return String(s ?? '')
            .replace(/[\u200e\u200f\u202a-\u202e]/g, '') // RTL/LTR/BiDi control marks
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
    }

    function getFilteredRows() {
        if (!_searchQuery.trim()) return _rows;
        const q = _searchQuery.trim().toLowerCase();
        return _rows.filter(r => String(r.raw_text || '').toLowerCase().includes(q));
    }

    // -----------------------------------------------------------------
    // Data loading
    // -----------------------------------------------------------------
    async function fetchRows() {
        const cfg = TABS[_activeTab];
        const baseParams = new URLSearchParams({
            select: `raw_text,${cfg.uniqueCol},status,times_seen,first_seen,last_seen`,
            order: 'last_seen.desc',
        });
        if (!_showAll) baseParams.set('status', 'eq.pending');
        const baseUrl = `${SUPABASE_URL}/rest/v1/${cfg.table}?${baseParams.toString()}`;

        // Paginate with Range so "select all" is never silently truncated by
        // a server-side default row cap on tables with a lot of pending text.
        const PAGE = 1000;
        let offset = 0, all = [];
        while (true) {
            const r = await axios.get(baseUrl, {
                headers: headers({ Range: `${offset}-${offset + PAGE - 1}` }),
            });
            const batch = r.data || [];
            all = all.concat(batch);
            if (batch.length < PAGE) break;
            offset += PAGE;
        }
        _rows = all;
    }

    async function fetchCounts() {
        const cfg = TABS[_activeTab];
        const statuses = ['pending', 'mapped', 'ignored'];
        const results = await Promise.all(statuses.map(async s => {
            const r = await axios.get(
                `${SUPABASE_URL}/rest/v1/${cfg.table}?select=raw_text&status=eq.${s}&limit=1`,
                { headers: headers({ Prefer: 'count=exact' }) }
            );
            const range = r.headers && r.headers['content-range'];
            const total = range ? Number(String(range).split('/')[1]) : null;
            return [s, Number.isFinite(total) ? total : 0];
        }));
        _counts = Object.fromEntries(results);
    }

    async function fetchDecreeUniqueNames() {
        // Distinct unique_name values already mapped -- the vocabulary the
        // request tab's dropdown lets you couple a new request string to.
        const r = await axios.get(
            `${SUPABASE_URL}/rest/v1/decree_name_map?select=unique_name&status=eq.mapped&order=unique_name.asc`,
            { headers: headers() }
        );
        const names = (r.data || []).map(row => row.unique_name).filter(Boolean);
        _decreeUniqueNames = Array.from(new Set(names));
    }

    // Pulls the actual dimension table (id + name) for whichever dimTable
    // the active tab uses. This is the authoritative canonical list —
    // fetchDecreeUniqueNames() above is only a convenience projection for
    // the dropdown and can lag by definition (it's derived from mapped
    // rows); this is what backs the rename/merge manager.
    async function fetchCanonicalNames() {
        const cfg = TABS[_activeTab];
        const r = await axios.get(
            `${SUPABASE_URL}/rest/v1/${cfg.dimTable}?select=id,name&order=name.asc`,
            { headers: headers() }
        );
        _canonicalNames = r.data || [];
    }

    // Get-or-create the dimension-table id for a canonical unique name
    // (decree_unique_names or item_unique_names, per TABS[...].dimTable).
    // This is what lets every table just store a small integer id instead
    // of repeating the text -- one row per distinct name, everyone else
    // points at it.
    //
    // Matching is done in two passes so that typos in casing/whitespace
    // don't silently mint a second id for a name that already exists:
    //   1. exact match (cheap, covers the overwhelming majority of cases)
    //   2. case-insensitive match against the SAME trimmed text (catches
    //      "Ministry Of Health" vs "ministry of health")
    // If neither hits, a new row is inserted. This is a best-effort guard
    // against the client racing itself -- the real guarantee should be a
    // unique index on lower(trim(name)) in Postgres (see file header).
    async function getOrCreateUniqueNameId(dimTable, name) {
        const exact = await axios.get(
            `${SUPABASE_URL}/rest/v1/${dimTable}?select=id,name&name=eq.${encodeURIComponent(name)}`,
            { headers: headers() }
        );
        if (exact.data && exact.data.length) return exact.data[0].id;

        // Case-insensitive fallback: ilike with no wildcards is an
        // insensitive EXACT match in PostgREST, not a substring search.
        const ci = await axios.get(
            `${SUPABASE_URL}/rest/v1/${dimTable}?select=id,name&name=ilike.${encodeURIComponent(name)}`,
            { headers: headers() }
        );
        if (ci.data && ci.data.length) return ci.data[0].id;

        try {
            const inserted = await axios.post(
                `${SUPABASE_URL}/rest/v1/${dimTable}`,
                [{ name }],
                { headers: headers({ 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=representation' }) }
            );
            if (inserted.data && inserted.data.length) return inserted.data[0].id;
        } catch (e) {
            console.error(`needs-review: could not insert into ${dimTable}`, e);
        }

        // Someone else inserted the same name in the meantime (race) or the
        // ignore-duplicates insert returned nothing -- re-select to get its id.
        const retry = await axios.get(
            `${SUPABASE_URL}/rest/v1/${dimTable}?select=id&name=eq.${encodeURIComponent(name)}`,
            { headers: headers() }
        );
        return (retry.data && retry.data[0]) ? retry.data[0].id : null;
    }

    // If someone mapping a request types/picks a decree_unique_name that
    // isn't in decree_name_map's mapped vocabulary yet (a brand-new decree
    // type that's never been seen on the decree side), add it there too --
    // as a self-referential row (raw_text = unique_name) so it shows up in
    // future dropdowns and any lookup keyed off decree_name_map. Uses
    // ignore-duplicates so it's a no-op (never overwrites) if raw_text
    // already exists there under any status.
    async function ensureDecreeUniqueName(uniqueValue, uid) {
        if (_decreeUniqueNames.includes(uniqueValue)) return; // already known, nothing to do
        try {
            const uniqueId = await getOrCreateUniqueNameId('decree_unique_names', uniqueValue);
            await axios.post(
                `${SUPABASE_URL}/rest/v1/decree_name_map`,
                [{
                    raw_text: uniqueValue,
                    unique_name: uniqueValue,
                    unique_name_id: uniqueId,
                    status: 'mapped',
                    mapped_at: new Date().toISOString(),
                    mapped_by: uid,
                }],
                { headers: headers({ 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=minimal' }) }
            );
            if (!_decreeUniqueNames.includes(uniqueValue)) {
                _decreeUniqueNames = [..._decreeUniqueNames, uniqueValue].sort();
            }
        } catch (e) {
            // Non-fatal -- the request mapping itself still proceeds below;
            // worst case this new name just isn't in the dropdown yet.
            console.error('needs-review: could not add new decree_unique_name to decree_name_map', e);
        }
    }

    // -----------------------------------------------------------------
    // Actions
    // -----------------------------------------------------------------
    // Reads PostgREST's Content-Range header off a PATCH response and returns
    // the number of rows actually matched/updated. PostgREST returns 204
    // "success" even when 0 rows matched (e.g. an RLS policy silently denies
    // the update, or the WHERE value doesn't exactly match anything) -- in
    // that case Content-Range comes back as "*/*" instead of "<range>/<n>".
    // Without checking this, a 0-row update looks identical to a real one.
    function affectedCount(axiosResponse) {
        const range = axiosResponse.headers && axiosResponse.headers['content-range'];
        if (!range) return NaN;
        const total = String(range).split('/')[1];
        if (total === '*') return 0;
        const n = Number(total);
        return Number.isFinite(n) ? n : NaN;
    }

    async function ignoreRow(rawText) {
        const cfg = TABS[_activeTab];
        const uid = window.currentUser?.user?.id || null;
        const res = await axios.patch(
            `${SUPABASE_URL}/rest/v1/${cfg.table}?raw_text=eq.${encodeURIComponent(rawText)}`,
            { status: 'ignored', ignored_at: new Date().toISOString(), ignored_by: uid },
            { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal,count=exact' }) }
        );
        const n = affectedCount(res);
        if (n === 0) {
            throw new Error(
                `Ignore matched 0 rows in ${cfg.table} for this value. This usually means a row-level ` +
                `security policy blocked the update, or the stored raw_text no longer matches exactly ` +
                `(e.g. whitespace changed since this row was fetched).`
            );
        }
    }

    function chunk(arr, size) {
        const out = [];
        for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
        return out;
    }

    // NOTE: this used to build a single raw_text=in.("a","b",...) filter and
    // send it in one PATCH. PostgREST's own docs warn that HTTP libraries
    // which auto-encode URLs (axios explicitly named) don't survive that
    // manual quoting reliably -- and that's exactly what was happening here:
    // it silently matched 0 rows even for a single selected item, with no
    // commas or quotes involved. Instead of fighting that quoting, this now
    // just fans out to the same eq.-based call the per-row "تجاهل" button
    // already uses (which we've confirmed works), with bounded concurrency.
    // That also means we can report exactly which items failed, if any.
    async function bulkIgnoreRows(rawTexts) {
        const CONCURRENCY = 8;
        const failures = [];
        for (const batch of chunk(rawTexts, CONCURRENCY)) {
            const results = await Promise.allSettled(batch.map(rt => ignoreRow(rt)));
            results.forEach((r, idx) => {
                if (r.status === 'rejected') {
                    failures.push({ rawText: batch[idx], error: r.reason });
                }
            });
        }
        if (failures.length) {
            const err = new Error(
                failures.length === rawTexts.length
                    ? `Failed to ignore all ${failures.length} selected rows.`
                    : `Ignored ${rawTexts.length - failures.length} of ${rawTexts.length} -- ` +
                      `${failures.length} failed. First failure: ${failures[0].error?.message || failures[0].error}`
            );
            err.failures = failures;
            throw err;
        }
    }

    async function promoteMatchingRows(rawText, uniqueValue, uniqueId) {
        const encodedRaw = encodeURIComponent(rawText);
        const body = { 'Content-Type': 'application/json', Prefer: 'return=minimal' };

        if (_activeTab === 'decree') {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/decree_issued_decrees`
                + `?decree_description=eq.${encodedRaw}&decree_unique_name=is.null`,
                { decree_unique_name: uniqueValue, decree_unique_name_id: uniqueId }, { headers: headers(body) }
            );
            // Same raw description may also be sitting un-promoted in the
            // hospital daily export. Confirmed schema: this table has no
            // decree_unique_name_id column at all (writing one, as the old
            // version of this call did, gets rejected by PostgREST -- that
            // failure was being silently swallowed below, so this table was
            // never actually getting backfilled). It also has a dedicated
            // `promoted` boolean with its own partial index for tracking
            // pending rows, so that's the correct filter -- not a null
            // check on decree_unique_name.
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/decree_hospital_daily_export`
                + `?decree_description=eq.${encodedRaw}&promoted=eq.false`,
                { decree_unique_name: uniqueValue, promoted: true }, { headers: headers(body) }
            );
        } else if (_activeTab === 'item') {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/decree_dispensed_items`
                + `?item_name=eq.${encodedRaw}&unique_item_name=is.null`,
                { unique_item_name: uniqueValue, unique_item_id: uniqueId }, { headers: headers(body) }
            );
        } else if (_activeTab === 'request') {
            // Confirmed schema: decree_request_status_daily_export has no
            // decree_unique_name_id column either -- only the text column.
            // The old code tried to write that id anyway, and unlike the
            // hospital-export call above, this one wasn't wrapped in a
            // .catch() -- so PostgREST's rejection of the unknown column
            // threw all the way up to _needsReviewMap's error handler AFTER
            // the row had already been mapped successfully, producing a
            // false "تعذر الربط" alert on every single request mapping and
            // silently skipping this table's promotion. No `promoted`
            // column exists here (unlike the hospital table), so pending
            // rows are still tracked with decree_unique_name=is.null.
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/decree_request_status_daily_export`
                + `?requested_decree_original_description=eq.${encodedRaw}&decree_unique_name=is.null`,
                { decree_unique_name: uniqueValue }, { headers: headers(body) }
            );
        }
    }

    async function mapRow(rawText, uniqueValue) {
        const cfg = TABS[_activeTab];
        const uid = window.currentUser?.user?.id || null;
        if (!uniqueValue || !uniqueValue.trim()) return;
        uniqueValue = uniqueValue.trim();

        if (_activeTab === 'request') {
            await ensureDecreeUniqueName(uniqueValue, uid);
        }

        const uniqueId = await getOrCreateUniqueNameId(cfg.dimTable, uniqueValue);

        const res = await axios.patch(
            `${SUPABASE_URL}/rest/v1/${cfg.table}?raw_text=eq.${encodeURIComponent(rawText)}`,
            {
                status: 'mapped',
                [cfg.uniqueCol]: uniqueValue,
                [cfg.uniqueIdCol]: uniqueId,
                mapped_at: new Date().toISOString(),
                mapped_by: uid,
            },
            { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal,count=exact' }) }
        );
        if (affectedCount(res) === 0) {
            throw new Error(
                `Map matched 0 rows in ${cfg.table} for this value. This usually means a row-level ` +
                `security policy blocked the update, or the stored raw_text no longer matches exactly.`
            );
        }
        await promoteMatchingRows(rawText, uniqueValue, uniqueId);
    }

    // -----------------------------------------------------------------
    // Canonical-name manager: rename or merge, cascading to every
    // cached text column so decree_name_map / item_name_map really is
    // the one place you correct a name.
    // -----------------------------------------------------------------

    // Pushes `newText` into every table's cached text column wherever
    // its id column equals `id`, for the given dimension table. Runs
    // all targets in parallel since they're independent tables; a
    // missing optional table (older schema) is swallowed, everything
    // else surfaces as a real error.
    async function cascadeTextForId(dimTable, id, oldText, newText) {
        const targets = CASCADE_TARGETS[dimTable] || [];
        const body = { 'Content-Type': 'application/json', Prefer: 'return=minimal' };
        const results = await Promise.allSettled(targets.map(t => {
            // Most targets carry the foreign-key id -- match on that.
            // A few tables (see decree_hospital_daily_export) have no id
            // column at all, so the only handle we have is the old text.
            const filter = t.idCol
                ? `${t.idCol}=eq.${id}`
                : `${t.matchCol}=eq.${encodeURIComponent(oldText)}`;
            return axios.patch(
                `${SUPABASE_URL}/rest/v1/${t.table}?${filter}`,
                { [t.textCol]: newText },
                { headers: headers(body) }
            );
        }));
        const hardFailures = results
            .map((r, i) => ({ r, t: targets[i] }))
            .filter(({ r, t }) => r.status === 'rejected' && !t.optional);
        if (hardFailures.length) {
            throw new Error(
                'Cascade partially failed for: ' +
                hardFailures.map(({ t }) => t.table).join(', ') +
                '. The canonical name itself was updated, but some cached copies may be stale until this is retried.'
            );
        }
    }

    // Reassigns every row pointing at `fromId` to point at `toId`/`toName`
    // instead, across every cascade target, then leaves the now-unused
    // `fromId` dimension row in place (not deleted -- deleting it is not
    // safe to do blindly if RLS or other data still references it, and an
    // orphaned dimension row is harmless).
    async function reassignCanonicalId(dimTable, fromId, oldText, toId, toName) {
        const targets = CASCADE_TARGETS[dimTable] || [];
        const body = { 'Content-Type': 'application/json', Prefer: 'return=minimal' };
        const results = await Promise.allSettled(targets.map(t => {
            if (t.idCol) {
                return axios.patch(
                    `${SUPABASE_URL}/rest/v1/${t.table}?${t.idCol}=eq.${fromId}`,
                    { [t.idCol]: toId, [t.textCol]: toName },
                    { headers: headers(body) }
                );
            }
            // No id column on this table -- the old text is the only thing
            // that identifies "which rows used to belong to fromId".
            return axios.patch(
                `${SUPABASE_URL}/rest/v1/${t.table}?${t.matchCol}=eq.${encodeURIComponent(oldText)}`,
                { [t.textCol]: toName },
                { headers: headers(body) }
            );
        }));
        const hardFailures = results
            .map((r, i) => ({ r, t: targets[i] }))
            .filter(({ r, t }) => r.status === 'rejected' && !t.optional);
        if (hardFailures.length) {
            throw new Error(
                'Merge partially failed for: ' +
                hardFailures.map(({ t }) => t.table).join(', ') +
                '. Some rows may still point at the old id -- re-run the merge to finish it.'
            );
        }
    }

    // Entry point used by the manager UI. Decides rename vs. merge by
    // checking whether the typed name already belongs to a DIFFERENT id.
    async function renameOrMergeCanonicalName(id, rawNewName) {
        const cfg = TABS[_activeTab];
        const dimTable = cfg.dimTable;
        const newName = (rawNewName || '').trim();
        if (!newName) throw new Error('الاسم الجديد فارغ.');

        const currentEntry = _canonicalNames.find(c => c.id === id);
        if (!currentEntry) {
            throw new Error('تعذر إيجاد الاسم الحالي لهذا المعرف -- حدّث الصفحة وحاول مجدداً.');
        }
        if (currentEntry.name === newName) return; // no-op
        const oldText = currentEntry.name; // needed for tables with no id column (e.g. decree_hospital_daily_export)

        const collision = _canonicalNames.find(c =>
            c.id !== id && normalizeForMatch(c.name) === normalizeForMatch(newName)
        );

        if (collision) {
            // MERGE: another canonical name already reads as the same text
            // (or is meant to become the same text) -- fold this id into it
            // rather than creating a duplicate.
            const ok = confirm(
                `الاسم "${newName}" مستخدم بالفعل (ID ${collision.id}). سيتم دمج جميع الصفوف المرتبطة ` +
                `بـ "${oldText}" (ID ${id}) في هذا الاسم بدلاً من إنشاء تكرار. متابعة؟`
            );
            if (!ok) return;
            await reassignCanonicalId(dimTable, id, oldText, collision.id, collision.name);
        } else {
            // RENAME: pure correction, no existing name matches -- update
            // the dimension row once and cascade the new text everywhere.
            const res = await axios.patch(
                `${SUPABASE_URL}/rest/v1/${dimTable}?id=eq.${id}`,
                { name: newName },
                { headers: headers({ 'Content-Type': 'application/json', Prefer: 'return=minimal,count=exact' }) }
            );
            if (affectedCount(res) === 0) {
                throw new Error(`Rename matched 0 rows in ${dimTable} for id ${id} -- check RLS permissions.`);
            }
            await cascadeTextForId(dimTable, id, oldText, newName);
        }

        await Promise.all([fetchCanonicalNames(), fetchDecreeUniqueNames()]);
    }

    // -----------------------------------------------------------------
    // Rendering
    // -----------------------------------------------------------------
    function statusBadge(status) {
        const cls = status === 'mapped' ? 'bg-emerald-100 text-emerald-700'
            : status === 'ignored' ? 'bg-gray-200 text-gray-600'
            : 'bg-amber-100 text-amber-700';
        const icon = status === 'mapped' ? 'ri-checkbox-circle-line'
            : status === 'ignored' ? 'ri-eye-off-line' : 'ri-time-line';
        const label = status === 'mapped' ? 'مطابق' : status === 'ignored' ? 'متجاهَل' : 'قيد المراجعة';
        return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold ${cls}"><i class="${icon}"></i>${label}</span>`;
    }

    function actionCell(row) {
        const cfg = TABS[_activeTab];
        if (row.status !== 'pending') {
            return `<span class="text-xs text-gray-400">${esc(row[cfg.uniqueCol] || '')}</span>`;
        }
        const rawB64 = btoa(unescape(encodeURIComponent(row.raw_text)));
        const busy = _busyRows.has(row.raw_text);
        // Decree and request tabs both target the decree_unique_name
        // vocabulary (decree tab *is* that vocabulary's source table), so
        // both get the searchable dropdown: pick an existing unique name or
        // type a new one. Item tab keeps a plain free-text input since
        // unique_item_name is a separate, unrelated vocabulary.
        const inputHtml = (_activeTab === 'request' || _activeTab === 'decree')
            ? `<input list="decreeUniqueNamesList" placeholder="اختر موجود أو اكتب اسمًا جديدًا..." ${busy ? 'disabled' : ''}
                    onkeydown="window._needsReviewMapKeydown(event, '${rawB64}')"
                    class="border border-gray-300 rounded-lg px-2 py-1.5 text-xs w-44 focus:ring-2 focus:ring-indigo-300 focus:border-indigo-400 outline-none disabled:bg-gray-100 disabled:text-gray-400" id="mapInput_${rawB64}">`
            : `<input placeholder="الاسم الموحد..." ${busy ? 'disabled' : ''}
                    onkeydown="window._needsReviewMapKeydown(event, '${rawB64}')"
                    class="border border-gray-300 rounded-lg px-2 py-1.5 text-xs w-36 focus:ring-2 focus:ring-indigo-300 focus:border-indigo-400 outline-none disabled:bg-gray-100 disabled:text-gray-400" id="mapInput_${rawB64}">`;
        return `
            <div class="flex items-center gap-1.5">
                ${inputHtml}
                <button class="text-xs px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 inline-flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                    ${busy ? 'disabled' : ''} onclick="window._needsReviewMap('${rawB64}')">
                    <i class="${busy ? 'ri-loader-4-line animate-spin' : 'ri-link'}"></i>ربط</button>
                <button class="text-xs px-2.5 py-1.5 rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-50 inline-flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                    ${busy ? 'disabled' : ''} onclick="window._needsReviewIgnore('${rawB64}')">
                    <i class="${busy ? 'ri-loader-4-line animate-spin' : 'ri-close-circle-line'}"></i>تجاهل</button>
            </div>`;
    }

    function statCard(icon, colorClasses, value, label) {
        return `
            <div class="stats-card rounded-lg p-4 text-center ${colorClasses}">
                <div class="flex items-center justify-center gap-1.5 mb-1">
                    <i class="${icon} text-lg"></i>
                    <div class="stat-number">${value}</div>
                </div>
                <div class="text-sm text-gray-500">${label}</div>
            </div>`;
    }

    function checkboxCell(row) {
        if (row.status !== 'pending') return `<td class="py-2.5 px-3"></td>`;
        const rawB64 = btoa(unescape(encodeURIComponent(row.raw_text)));
        const checked = _selected.has(row.raw_text) ? 'checked' : '';
        return `<td class="py-2.5 px-3">
            <input type="checkbox" class="rounded" ${checked}
                onchange="window._needsReviewToggleRow('${rawB64}', this.checked)">
        </td>`;
    }

    function buildRowsHtml(filtered) {
        if (!filtered.length) {
            return `
            <tr><td colspan="7" class="py-10 text-center text-gray-400">
                <i class="ri-inbox-line text-3xl block mb-2"></i>
                ${_searchQuery.trim()
                    ? 'لا توجد نتائج مطابقة لبحثك.'
                    : `لا توجد عناصر ${_showAll ? '' : 'قيد المراجعة '}حالياً.`}
            </td></tr>`;
        }
        return filtered.map((row, i) => `
            <tr class="border-b border-gray-100 ${row.status !== 'pending' ? 'opacity-60' : ''} ${i % 2 ? 'bg-gray-50/60' : ''} hover:bg-indigo-50/40 transition-colors">
                ${checkboxCell(row)}
                <td class="py-2.5 px-3 text-sm font-medium">${esc(row.raw_text)}</td>
                <td class="py-2.5 px-3 text-sm">${statusBadge(row.status)}</td>
                <td class="py-2.5 px-3 text-sm text-gray-500 text-center">${row.times_seen ?? ''}</td>
                <td class="py-2.5 px-3 text-sm text-gray-500 whitespace-nowrap">${esc((row.first_seen || '').slice(0, 10))}</td>
                <td class="py-2.5 px-3 text-sm text-gray-500 whitespace-nowrap">${esc((row.last_seen || '').slice(0, 10))}</td>
                <td class="py-2.5 px-3 text-sm">${actionCell(row)}</td>
            </tr>
        `).join('');
    }

    function buildBulkBarHtml(filteredPendingCount) {
        if (_selected.size === 0) return '';
        return `
            <div class="flex items-center justify-between flex-wrap gap-2 mb-3 px-3 py-2 bg-indigo-50 border border-indigo-200 rounded-lg text-sm">
                <span class="text-indigo-700 font-semibold">
                    <i class="ri-checkbox-multiple-line"></i> تم تحديد ${_selected.size} عنصر
                </span>
                <div class="flex items-center gap-2">
                    <button class="px-3 py-1.5 rounded-lg bg-gray-200 text-gray-700 hover:bg-gray-300 inline-flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                        ${_bulkBusy ? 'disabled' : ''} onclick="window._needsReviewClearSelection()">
                        <i class="ri-close-line"></i> إلغاء التحديد
                    </button>
                    <button class="px-3 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 inline-flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                        ${_bulkBusy ? 'disabled' : ''} onclick="window._needsReviewBulkIgnore()">
                        <i class="${_bulkBusy ? 'ri-loader-4-line animate-spin' : 'ri-close-circle-line'}"></i>
                        ${_bulkBusy ? 'جارٍ التجاهل...' : `تجاهل المحدد (${_selected.size})`}
                    </button>
                </div>
            </div>`;
    }

    // The canonical-name manager: lets you correct or merge a name that's
    // already in the dimension table, with the fix cascading to every
    // cached text column via renameOrMergeCanonicalName().
    function buildCanonicalManagerHtml() {
        const cfg = TABS[_activeTab];
        if (!_showCanonicalManager) return '';
        const rowsHtml = _canonicalNames.length
            ? _canonicalNames.map(c => {
                const idB64 = btoa(String(c.id));
                const busy = _busyCanon.has(c.id);
                return `
                <tr class="border-b border-gray-100">
                    <td class="py-2 px-3 text-xs text-gray-400">${c.id}</td>
                    <td class="py-2 px-3 text-sm font-medium" id="canonName_${idB64}">${esc(c.name)}</td>
                    <td class="py-2 px-3">
                        <div class="flex items-center gap-1.5">
                            <input class="border border-gray-300 rounded-lg px-2 py-1 text-xs w-52 focus:ring-2 focus:ring-indigo-300 focus:border-indigo-400 outline-none disabled:bg-gray-100 disabled:text-gray-400"
                                id="canonInput_${idB64}" placeholder="اسم جديد أو تصحيح..." ${busy ? 'disabled' : ''}
                                onkeydown="window._needsReviewCanonKeydown(event, ${c.id}, '${idB64}')">
                            <button class="text-xs px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 inline-flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                                ${busy ? 'disabled' : ''} onclick="window._needsReviewRenameCanonical(${c.id}, '${idB64}')">
                                <i class="${busy ? 'ri-loader-4-line animate-spin' : 'ri-edit-line'}"></i> تصحيح / دمج
                            </button>
                        </div>
                    </td>
                </tr>`;
            }).join('')
            : `<tr><td colspan="3" class="py-6 text-center text-gray-400 text-sm">لا توجد أسماء موحدة بعد.</td></tr>`;

        return `
            <div class="mt-5 border border-amber-200 bg-amber-50/40 rounded-lg p-4">
                <div class="flex items-center gap-2 mb-1">
                    <i class="ri-shield-star-line text-amber-600"></i>
                    <h3 class="font-bold text-sm">الأسماء الموحدة (${cfg.dimTable})</h3>
                </div>
                <p class="text-xs text-gray-500 mb-3">
                    تصحيح الاسم هنا يُطبَّق فوراً على كل الجداول المرتبطة بمعرّف هذا الاسم (بدون الحاجة لتعديل كل جدول يدوياً).
                    إذا كتبت اسمًا يطابق اسمًا موحدًا آخر موجود بالفعل، سيتم دمج الصفوف بدلاً من إنشاء تكرار.
                </p>
                <div class="overflow-x-auto rounded-lg border border-amber-100 max-h-80 overflow-y-auto">
                    <table class="w-full text-right">
                        <thead>
                            <tr class="bg-amber-100/60 text-xs text-gray-500 uppercase sticky top-0">
                                <th class="py-2 px-3 w-16">ID</th>
                                <th class="py-2 px-3">الاسم الحالي</th>
                                <th class="py-2 px-3">تصحيح</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
            </div>`;
    }

    // Rebuilds only the table + selection bar + select-all checkbox state --
    // called on every keystroke in search and every checkbox click, so it
    // deliberately never touches the search input itself (would steal focus).
    function refreshTableAndBar() {
        const filtered = getFilteredRows();
        const filteredPending = filtered.filter(r => r.status === 'pending');

        const tbody = document.getElementById('needsReviewTbody');
        if (tbody) tbody.innerHTML = buildRowsHtml(filtered);

        const bar = document.getElementById('needsReviewBulkBar');
        if (bar) bar.innerHTML = buildBulkBarHtml(filteredPending.length);

        const selectAll = document.getElementById('needsReviewSelectAll');
        if (selectAll) {
            const allSelected = filteredPending.length > 0 && filteredPending.every(r => _selected.has(r.raw_text));
            const someSelected = filteredPending.some(r => _selected.has(r.raw_text));
            selectAll.checked = allSelected;
            selectAll.indeterminate = someSelected && !allSelected;
            selectAll.disabled = filteredPending.length === 0;
        }
    }

    function render() {
        const el = document.getElementById('needsReviewSection');
        if (!el) return;
        const cfg = TABS[_activeTab];
        const filtered = getFilteredRows();

        el.innerHTML = `
            <datalist id="decreeUniqueNamesList">
                ${_decreeUniqueNames.map(n => `<option value="${esc(n)}">`).join('')}
            </datalist>
            <div class="bg-white rounded-xl shadow p-6">
                <div class="flex items-center justify-between flex-wrap gap-3 mb-4">
                    <h2 class="text-xl font-bold flex items-center gap-2">
                        <i class="ri-alert-line text-amber-500"></i>
                        مراجعة القيم غير المطابقة
                    </h2>
                    <div class="flex items-center gap-3 text-sm">
                        <label class="flex items-center gap-1.5 cursor-pointer text-gray-600">
                            <input type="checkbox" id="needsReviewShowAll" class="rounded">
                            عرض الكل (مطابَق/متجاهَل أيضاً)
                        </label>
                        <button id="needsReviewManagerToggleBtn" class="px-3 py-1.5 rounded-lg border border-amber-300 text-amber-700 hover:bg-amber-50 inline-flex items-center gap-1.5">
                            <i class="ri-shield-star-line"></i> إدارة الأسماء الموحدة
                        </button>
                        <button id="needsReviewRefreshBtn" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 inline-flex items-center gap-1.5">
                            <i class="ri-refresh-line"></i> تحديث
                        </button>
                    </div>
                </div>

                <div class="grid grid-cols-3 gap-4 mb-5">
                    ${statCard('ri-time-line', 'bg-amber-50', _counts.pending, 'قيد المراجعة')}
                    ${statCard('ri-checkbox-circle-line', 'bg-emerald-50', _counts.mapped, 'تم الربط')}
                    ${statCard('ri-eye-off-line', 'bg-gray-100', _counts.ignored, 'تم التجاهل')}
                </div>

                <div class="flex gap-1 border-b mb-4">
                    ${Object.entries(TABS).map(([key, t]) => `
                        <button class="report-tab pb-2 px-1 ${_activeTab === key ? 'active font-bold border-b-2 border-indigo-600 text-indigo-700' : 'text-gray-500'}"
                            onclick="window._needsReviewSwitchTab('${key}')">
                            <span class="inline-block w-2 h-2 rounded-full ${t.badgeClass.split(' ')[0]} ml-1"></span>
                            ${t.label}
                        </button>
                    `).join('')}
                </div>

                <p class="text-sm text-gray-500 mb-3 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                    <i class="ri-information-line"></i>
                    ${_activeTab === 'request'
                        ? ' اختر من القائمة اسم القرار الموحد المناسب لهذا النص المستخرج من الطلبات، أو اكتب اسمًا جديدًا إن لم يكن موجودًا بعد — سيُضاف تلقائيًا إلى قائمة الأسماء الموحدة. ثم اضغط "ربط" — سيتم الربط تلقائياً في كل مرة يظهر فيها هذا النص مستقبلاً.'
                        : _activeTab === 'decree'
                        ? ' اختر من القائمة اسمًا موحدًا موجودًا بالفعل لتجميع هذا الوصف معه، أو اكتب اسمًا موحدًا جديدًا إذا كان هذا وصفًا مختلفًا فعلاً — تتضمن القائمة كل الأسماء الموحدة الحالية، بما فيها ما أُضيف من تبويب الطلبات. ثم اضغط "ربط".'
                        : ' أضف الاسم الموحد لهذه القيمة ثم اضغط "ربط" — سيتم تضمين كل الصفوف المرتبطة بهذه القيمة في البيانات فوراً دون انتظار التشغيل القادم. اضغط "تجاهل" إذا كانت هذه القيمة ليست ذات صلة (لن تظهر مرة أخرى).'}
                </p>

                <div class="relative mb-3">
                    <i class="ri-search-line absolute right-3 top-1/2 -translate-y-1/2 text-gray-400"></i>
                    <input type="text" id="needsReviewSearchInput" value="${esc(_searchQuery)}"
                        placeholder="ابحث عن نص مشترك لتصفية القيم..."
                        class="w-full p-2 pr-9 border rounded-lg text-sm focus:ring-2 focus:ring-indigo-300 focus:border-indigo-400 outline-none">
                </div>

                <div id="needsReviewBulkBar">${buildBulkBarHtml(filtered.filter(r => r.status === 'pending').length)}</div>

                <div class="overflow-x-auto rounded-lg border border-gray-100">
                    <table class="w-full text-right">
                        <thead>
                            <tr class="bg-gray-100 sticky top-0 text-xs text-gray-500 uppercase">
                                <th class="py-2.5 px-3 w-8">
                                    <input type="checkbox" id="needsReviewSelectAll" class="rounded"
                                        onchange="window._needsReviewToggleAll(this.checked)">
                                </th>
                                <th class="py-2.5 px-3">القيمة الأصلية</th>
                                <th class="py-2.5 px-3">الحالة</th>
                                <th class="py-2.5 px-3 text-center">عدد مرات الظهور</th>
                                <th class="py-2.5 px-3">أول ظهور</th>
                                <th class="py-2.5 px-3">آخر ظهور</th>
                                <th class="py-2.5 px-3">إجراء</th>
                            </tr>
                        </thead>
                        <tbody id="needsReviewTbody">${buildRowsHtml(filtered)}</tbody>
                    </table>
                </div>

                <div id="needsReviewCanonicalManager">${buildCanonicalManagerHtml()}</div>
            </div>
        `;

        document.getElementById('needsReviewShowAll').checked = _showAll;
        document.getElementById('needsReviewShowAll').onchange = async (e) => {
            _showAll = e.target.checked;
            _selected.clear();
            await fetchRows(); render();
        };
        document.getElementById('needsReviewRefreshBtn').onclick = async () => {
            _selected.clear();
            await Promise.all([fetchRows(), fetchCounts(), fetchCanonicalNames()]); render();
        };
        document.getElementById('needsReviewManagerToggleBtn').onclick = () => {
            _showCanonicalManager = !_showCanonicalManager;
            document.getElementById('needsReviewCanonicalManager').innerHTML = buildCanonicalManagerHtml();
        };
        document.getElementById('needsReviewSearchInput').oninput = (e) => {
            _searchQuery = e.target.value;
            // Debounce the re-render (not the fetch -- filtering is client-side
            // over already-fetched rows), so fast typing doesn't thrash the DOM.
            clearTimeout(_searchDebounceTimer);
            _searchDebounceTimer = setTimeout(refreshTableAndBar, 150);
        };
        document.getElementById('needsReviewSearchInput').addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && _searchQuery) {
                e.target.value = '';
                _searchQuery = '';
                clearTimeout(_searchDebounceTimer);
                refreshTableAndBar();
            }
        });
        refreshTableAndBar(); // sets select-all checked/indeterminate state correctly on first paint
    }

    window._needsReviewSwitchTab = async function (tab) {
        _activeTab = tab;
        _selected.clear();
        _searchQuery = '';
        await Promise.all([fetchRows(), fetchCounts(), fetchCanonicalNames()]);
        render();
    };

    window._needsReviewToggleRow = function (rawB64, checked) {
        const rawText = decodeURIComponent(escape(atob(rawB64)));
        if (checked) _selected.add(rawText); else _selected.delete(rawText);
        refreshTableAndBar();
    };

    window._needsReviewToggleAll = function (checked) {
        const filteredPending = getFilteredRows().filter(r => r.status === 'pending');
        filteredPending.forEach(r => {
            if (checked) _selected.add(r.raw_text); else _selected.delete(r.raw_text);
        });
        refreshTableAndBar();
    };

    window._needsReviewClearSelection = function () {
        _selected.clear();
        refreshTableAndBar();
    };

    window._needsReviewBulkIgnore = async function () {
        if (_selected.size === 0 || _bulkBusy) return;
        const n = _selected.size;
        if (!confirm(`تجاهل ${n} عنصر؟ لن تظهر هذه القيم مرة أخرى في المراجعة.`)) return;
        _bulkBusy = true;
        const bar = document.getElementById('needsReviewBulkBar');
        if (bar) bar.innerHTML = buildBulkBarHtml(getFilteredRows().filter(r => r.status === 'pending').length);
        try {
            await bulkIgnoreRows(Array.from(_selected));
            const count = _selected.size;
            _selected.clear();
            await Promise.all([fetchRows(), fetchCounts()]);
            render();
            toast(`تم تجاهل ${count} عنصر.`, 'success');
        } catch (e) {
            console.error('needs-review: bulk ignore failed', e);
            toast('تعذر تجاهل بعض العناصر المحددة — تحقق من صلاحياتك. ' + (e?.message || ''), 'error');
            await Promise.all([fetchRows(), fetchCounts()]);
            render();
        } finally {
            _bulkBusy = false;
        }
    };

    window._needsReviewIgnore = async function (rawB64) {
        const rawText = decodeURIComponent(escape(atob(rawB64)));
        if (_busyRows.has(rawText)) return; // already in flight -- ignore the double click
        _busyRows.add(rawText);
        refreshTableAndBar();
        try {
            await ignoreRow(rawText);
            _selected.delete(rawText);
            await Promise.all([fetchRows(), fetchCounts()]);
            render();
            toast('تم التجاهل.', 'success');
        } catch (e) {
            console.error('needs-review: ignore failed', e);
            toast('تعذر التجاهل — تحقق من صلاحياتك. ' + (e?.message || ''), 'error');
            _busyRows.delete(rawText);
            refreshTableAndBar();
        }
    };

    window._needsReviewMap = async function (rawB64) {
        const rawText = decodeURIComponent(escape(atob(rawB64)));
        if (_busyRows.has(rawText)) return; // already in flight -- ignore the double click/Enter
        const input = document.getElementById(`mapInput_${rawB64}`);
        const value = input ? input.value : '';
        if (!value || !value.trim()) { toast('أدخل/اختر الاسم الموحد أولاً.', 'error'); if (input) input.focus(); return; }
        _busyRows.add(rawText);
        refreshTableAndBar();
        try {
            await mapRow(rawText, value);
            _selected.delete(rawText);
            await Promise.all([fetchDecreeUniqueNames(), fetchCanonicalNames()]);
            await Promise.all([fetchRows(), fetchCounts()]);
            render();
            toast('تم الربط بنجاح.', 'success');
        } catch (e) {
            console.error('needs-review: map failed', e);
            toast('تعذر الربط — تحقق من صلاحياتك. ' + (e?.message || ''), 'error');
            _busyRows.delete(rawText);
            refreshTableAndBar();
        }
    };

    window._needsReviewMapKeydown = function (event, rawB64) {
        if (event.key === 'Enter') { event.preventDefault(); window._needsReviewMap(rawB64); }
    };

    window._needsReviewRenameCanonical = async function (id, idB64) {
        if (_busyCanon.has(id)) return;
        const input = document.getElementById(`canonInput_${idB64}`);
        const value = input ? input.value : '';
        if (!value || !value.trim()) { toast('اكتب الاسم الجديد أولاً.', 'error'); if (input) input.focus(); return; }
        _busyCanon.add(id);
        document.getElementById('needsReviewCanonicalManager').innerHTML = buildCanonicalManagerHtml();
        try {
            await renameOrMergeCanonicalName(id, value);
            await Promise.all([fetchRows(), fetchCounts()]);
            render();
            _showCanonicalManager = true; // keep the panel open after the action
            _busyCanon.delete(id);
            document.getElementById('needsReviewCanonicalManager').innerHTML = buildCanonicalManagerHtml();
            toast('تم التصحيح بنجاح.', 'success');
        } catch (e) {
            console.error('needs-review: rename/merge failed', e);
            toast('تعذر التصحيح — تحقق من صلاحياتك. ' + (e?.message || ''), 'error');
            _busyCanon.delete(id);
            const panel = document.getElementById('needsReviewCanonicalManager');
            if (panel) panel.innerHTML = buildCanonicalManagerHtml();
        }
    };

    window._needsReviewCanonKeydown = function (event, id, idB64) {
        if (event.key === 'Enter') { event.preventDefault(); window._needsReviewRenameCanonical(id, idB64); }
    };

    window.loadNeedsReview = async function () {
        if (!(window.isAppOwner && window.isAppOwner())) {
            if (window.renderOwnerLockedNotice) {
                window.renderOwnerLockedNotice('needsReviewSection', 'مراجعة الأدوية والقرارات');
            } else {
                const el = document.getElementById('needsReviewSection');
                if (el) el.innerHTML = `<div class="bg-white rounded-xl shadow p-10 text-center text-gray-500">This module is a system asset currently under modification.</div>`;
            }
            return;
        }
        const loadingEl = document.getElementById('needsReviewSection');
        if (loadingEl) {
            loadingEl.innerHTML = `<div class="bg-white rounded-xl shadow p-10 text-center text-gray-400">
                <i class="ri-loader-4-line animate-spin text-3xl block mb-2"></i> جارٍ التحميل...
            </div>`;
        }
        try {
            await fetchDecreeUniqueNames();
            await Promise.all([fetchRows(), fetchCounts(), fetchCanonicalNames()]);
            render();
        } catch (e) {
            console.error('needs-review: failed to load', e);
            const status = e?.response?.status;
            const missingTable = status === 404 || status === 406
                ? ` (${TABS[_activeTab].table} — تحقق من وجود الجداول decree_name_map / item_name_map / request_name_map / decree_unique_names / item_unique_names في قاعدة البيانات)`
                : '';
            const el = document.getElementById('needsReviewSection');
            if (el) el.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-red-500">
                <i class="ri-error-warning-line"></i> تعذر تحميل بيانات المراجعة${esc(missingTable)}.
                <div class="mt-3"><button class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-sm" onclick="window.loadNeedsReview()">
                    <i class="ri-refresh-line"></i> إعادة المحاولة
                </button></div>
            </div>`;
        }
    };

    window.needsReviewReady = true;
})();

/*
 * -------------------------------------------------------------------
 * RECOMMENDED (ONE-TIME) DB CHANGE — run in the Supabase SQL editor
 * -------------------------------------------------------------------
 * The client-side matching above is a safety net, not a guarantee.
 * To make it actually impossible for the same canonical text to end
 * up under two different ids (even under concurrent submissions),
 * add a case/whitespace-insensitive unique index on each dimension
 * table:
 *
 *   create unique index if not exists decree_unique_names_name_ci
 *     on decree_unique_names (lower(btrim(name)));
 *
 *   create unique index if not exists item_unique_names_name_ci
 *     on item_unique_names (lower(btrim(name)));
 *
 * With that in place, a second insert attempting to create a
 * "duplicate" canonical name will fail/be ignored at the database
 * level regardless of any client-side race, and getOrCreateUniqueNameId()'s
 * retry-select path above will correctly hand back the existing id.
 */