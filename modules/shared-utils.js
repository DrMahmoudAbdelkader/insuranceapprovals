/**
 * shared-utils.js
 * Load this FIRST (before all other modules) by adding it to index.html
 * before any other module <script> tag.
 *
 * Provides:
 *  - window.searchPatients(query, limit)        — single OR query, de-duped
 *  - window.fetchUserNamesBatch(ids)             — one API call for N user names
 *  - window.getSharedRole()                      — cached profile+role (one call per session)
 *  - window.fetchAllPages(baseQuery, headers)    — paginated fetcher with retry
 *  - window.batchFetch(ids, table, idCol, select)— batch IN() lookup (chunked, non-throwing)
 *  - window.RCM                                  — shared helpers (escapeHtml, LOCAL dates, chunking,
 *                                                  safe PostgREST terms, print helpers, fetchIn ...)
 *  - window.clearAllCaches()                     — wipe every client cache (called on logout)
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';

    // ── Helpers ───────────────────────────────────────────────────────────────

    function getHeaders() {
        return window.getHeaders ? window.getHeaders() : {};
    }

    // ── RCM helpers ───────────────────────────────────────────────────────────
    // One implementation of what every module re-invented (and got subtly wrong).
    const RCM = {
        escapeHtml(v) {
            return String(v ?? '').replace(/[&<>"'`]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;', '`':'&#96;' }[c]));
        },
        num(v) { const n = typeof v === 'number' ? v : parseFloat(v); return Number.isFinite(n) ? n : 0; },
        round2(v) { return Math.round((RCM.num(v) + Number.EPSILON) * 100) / 100; },
        // Latin digits regardless of browser locale (ar-EG renders Arabic-Indic digits)
        money(v, min = 0) { return RCM.num(v).toLocaleString('en-US', { minimumFractionDigits: min, maximumFractionDigits: 2 }); },
        // YYYY-MM-DD in LOCAL time. new Date().toISOString() is UTC: in Cairo it returns the
        // previous day 00:00-03:00, and new Date(y,m,1).toISOString() returns the LAST day of the previous month.
        localISODate(d = new Date()) {
            const p = n => String(n).padStart(2, '0');
            return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
        },
        monthBounds(d = new Date()) {
            return { first: RCM.localISODate(new Date(d.getFullYear(), d.getMonth(), 1)),
                     last:  RCM.localISODate(new Date(d.getFullYear(), d.getMonth() + 1, 0)) };
        },
        daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return RCM.localISODate(d); },
        // timestamp-column ranges: `col=lte.2026-10-31` means 00:00 UTC of the 31st and drops that whole day.
        dayStartISO(dateStr)     { return new Date(`${dateStr}T00:00:00`).toISOString(); },
        nextDayStartISO(dateStr) { const d = new Date(`${dateStr}T00:00:00`); d.setDate(d.getDate() + 1); return d.toISOString(); },
        // safe value for PostgREST or()/ilike (drops , ( ) " \ * %)
        searchTerm(q) { return String(q ?? '').replace(/[,()"\\*%]/g, ' ').replace(/\s+/g, ' ').trim(); },
        intId(v) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; },
        intIds(arr) { return [...new Set((arr || []).map(RCM.intId).filter(n => n !== null))]; },
        chunk(arr, size = 100) { const out = []; for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size)); return out; },
        debounce(fn, ms = 350) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; },
        // "latest request wins": const tok = seq.next(); ...await...; if (!seq.isCurrent(tok)) return;
        sequence() { let n = 0; return { next: () => ++n, isCurrent: t => t === n }; },
        fileStamp() { return new Date().toISOString().slice(0, 19).replace(/:/g, '-'); },
        // Excel/CSV formula-injection guard for exported text cells
        xlsxSafe(v) { return (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v; },
        // After a session restore window.currentUser has only the id (no email) -> use the profile.
        userDisplayName() {
            try {
                const p = window.currentUserProfile || JSON.parse(localStorage.getItem('_cachedUserProfile') || 'null');
                if (p && (p.full_name || p.username)) return p.full_name || p.username;
            } catch (_) {}
            return window.currentUser?.user?.email?.split('@')[0] || 'المستخدم';
        },
        userId() { return window.currentUser?.user?.id || _getCurrentUserId(); },
        canDo(moduleId) { try { return window.AccessControl ? window.AccessControl.canAccess(moduleId) : true; } catch (_) { return true; } },
        toast(msg, type = 'info') { if (typeof window.showToast === 'function') window.showToast(msg, type); else console.log(`[toast:${type}]`, msg); },
        // Open the print window SYNCHRONOUSLY inside the click handler (popup blockers refuse
        // windows opened after an await), fill it in later with writeAndPrint().
        openPrintWindow(title = '') {
            const w = window.open('', '_blank');
            if (w) { try { w.document.write(`<!DOCTYPE html><html dir="rtl"><head><meta charset="UTF-8"><title>${RCM.escapeHtml(title)}</title></head><body style="font-family:Arial;text-align:center;padding:40px">جاري التحضير...</body></html>`); w.document.close(); } catch (_) {} }
            return w;
        },
        // write final HTML and print once images (logo) have loaded
        writeAndPrint(win, html) {
            if (!win || win.closed) return false;
            win.document.open(); win.document.write(html); win.document.close();
            const go = () => { try { win.focus(); win.print(); } catch (_) {} };
            const pendingImgs = Array.from(win.document.images || []).filter(i => !i.complete);
            if (!pendingImgs.length) { setTimeout(go, 150); return true; }
            let pending = pendingImgs.length;
            const done = () => { if (--pending <= 0) setTimeout(go, 100); };
            pendingImgs.forEach(i => { i.addEventListener('load', done); i.addEventListener('error', done); });
            setTimeout(go, 4000);
            return true;
        },
        errMsg(e) { return e?.response?.data?.message || e?.response?.data?.hint || e?.message || 'خطأ غير معروف'; },
        // GET with an IN() list split into URL-safe chunks. THROWS on failure
        // (use this where a missing row would silently produce a wrong total).
        async fetchIn(table, col, ids, select = '*', extra = '') {
            const clean = RCM.intIds(ids);
            if (!clean.length) return [];
            const out = [];
            for (const part of RCM.chunk(clean, 120)) {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=${select}&${col}=in.(${part.join(',')})${extra}`, { headers: getHeaders() });
                out.push(...(r.data || []));
            }
            return out;
        },
    };
    window.RCM = RCM;

    // ── 0. Owner-only lock ────────────────────────────────────────────────────
    // Gates a small set of "system asset" modules (prescribing dashboard,
    // decree renewal, needs-review, mr-code importer) so that ONLY the app
    // owner can open them — not admins, not anyone else. Everyone with the
    // normal role permission still SEES the tab in the sidebar; clicking it
    // shows a "under modification" notice instead of the real content unless
    // window.isAppOwner() returns true.
    //
    // >>> FILL THIS IN: paste your Supabase Auth user id below (Table Editor
    //     → auth.users, or `select id from auth.users where email = '...'`).
    //     The email is just a fallback in case the id isn't set yet — id is
    //     the reliable check since emails can change.
    const OWNER_USER_ID = '9b8fa9a6-0567-4a93-8e21-d0f8bc098394';
    const OWNER_EMAIL   = 'PASTE-YOUR-LOGIN-EMAIL-HERE';

    window.isAppOwner = function isAppOwner() {
        const user = window.currentUser?.user;
        if (!user) return false;
        if (OWNER_USER_ID && !OWNER_USER_ID.startsWith('PASTE-') && user.id === OWNER_USER_ID) return true;
        if (OWNER_EMAIL && !OWNER_EMAIL.startsWith('PASTE-') && user.email === OWNER_EMAIL) return true;
        return false;
    };

    // Shared "locked" placeholder renderer so all 4 modules show the same
    // message and don't each hand-roll their own markup.
    window.renderOwnerLockedNotice = function renderOwnerLockedNotice(sectionId, title) {
        const el = document.getElementById(sectionId);
        if (!el) return;
        el.innerHTML = `
            <div class="bg-white rounded-xl shadow p-10 flex flex-col items-center justify-center text-center">
                <i class="ri-tools-line text-5xl text-amber-500 mb-4"></i>
                <p class="text-lg font-semibold text-gray-700">${title ? title + ' — ' : ''}This module is a system asset currently under modification.</p>
                <p class="text-sm text-gray-400 mt-2">It is temporarily unavailable. Please check back later.</p>
            </div>`;
    };

    // ── 1. Unified patient search — ONE query with OR filter ─────────────────
    // Replaces the 3-parallel-call pattern used in purchases, monitor, refunds,
    // physician-prescription, and revenue modules.
    //
    // PostgREST OR syntax:
    //   ?or=(name.ilike.*term*,national_id.ilike.*term*,patient_file_number.ilike.*term*)
    //
    window.searchPatients = async function searchPatients(query, limit = 20) {
        // Sanitised: a comma / parenthesis / quote typed by the user used to break the
        // or=(...) grammar -> PostgREST 400 -> "خطأ في البحث".
        const q = RCM.searchTerm(query);
        if (q.length < 2) return [];
        const enc = encodeURIComponent(q);
        const url =
            `${SUPABASE_URL}/rest/v1/patients` +
            `?select=id,name,national_id,patient_file_number,financial_state` +
            `&or=(name.ilike.*${enc}*,national_id.ilike.*${enc}*,patient_file_number.ilike.*${enc}*)` +
            `&order=name.asc&limit=${Math.min(Math.max(parseInt(limit, 10) || 20, 1), 200)}`;
        try {
            const res = await axios.get(url, { headers: getHeaders() });
            return res.data || [];
        } catch (e) {
            console.error('[searchPatients] error', e);
            return [];
        }
    };

    // ── 2. Batch user-name lookup — ONE query for N IDs ──────────────────────
    // Replaces per-row profile lookups inside render loops.
    const _userNameCache = new Map();

    window.fetchUserNamesBatch = async function fetchUserNamesBatch(userIds) {
        if (!userIds || userIds.length === 0) return {};
        const unique = [...new Set(userIds.filter(Boolean))];
        if (unique.length === 0) return {};

        const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const uncached = unique.filter(id => !_userNameCache.has(id) && UUID.test(String(id)));
        for (const part of RCM.chunk(uncached, 80)) {
            try {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${part.join(',')})`,
                    { headers: getHeaders() }
                );
                (res.data || []).forEach(p => { _userNameCache.set(p.id, p.full_name || 'غير معروف'); });
                part.forEach(id => { if (!_userNameCache.has(id)) _userNameCache.set(id, 'غير معروف'); });
            } catch (e) {
                // do NOT cache the failure: a transient error must not turn every name into
                // 'غير معروف' for the rest of the session
                console.error('[fetchUserNamesBatch] error', e);
            }
        }

        const result = {};
        unique.forEach(id => { result[id] = _userNameCache.get(id) || 'غير معروف'; });
        return result;
    };

    // ── 3. Shared role cache — one profile API call per session ──────────────
    let _roleCache = null;
    let _roleCachePromise = null;

    window.getSharedRole = async function getSharedRole() {
        if (_roleCache) return _roleCache;
        if (_roleCachePromise) return _roleCachePromise;

        _roleCachePromise = (async () => {
            // Prefer already-resolved globals (set by permissions.js or loader.js)
            const preloaded =
                window.currentUserRole ||
                localStorage.getItem('_cachedUserRole');

            let allowedDepts =
                window.currentUserAllowedDeptIds ||
                null;

            if (preloaded && allowedDepts !== null) {
                const viewAll = ['admin', 'manager', 'supervisor', 'viewer'].includes(preloaded);
                _roleCache = {
                    role: preloaded,
                    viewAll,
                    isAdmin: preloaded === 'admin',
                    allowedDepts: allowedDepts || [],
                };
                return _roleCache;
            }

            // Fetch from DB — single call covers role + dept ids
            const userId = _getCurrentUserId();
            if (!userId) {
                _roleCache = { role: '', viewAll: false, isAdmin: false, allowedDepts: [] };
                return _roleCache;
            }

            try {
                const { data } = await axios.get(
                    `${SUPABASE_URL}/rest/v1/profiles?select=role,allowed_department_ids&id=eq.${userId}`,
                    { headers: getHeaders() }
                );
                const row = data && data[0];
                if (row) {
                    const role = row.role || '';
                    const depts = row.allowed_department_ids || [];
                    window.currentUserRole = role;
                    window.currentUserAllowedDeptIds = depts;
                    localStorage.setItem('_cachedUserRole', role);
                    const viewAll = ['admin', 'manager', 'supervisor', 'viewer'].includes(role);
                    _roleCache = { role, viewAll, isAdmin: role === 'admin', allowedDepts: depts };
                } else {
                    _roleCache = { role: '', viewAll: false, isAdmin: false, allowedDepts: [] };
                }
            } catch (e) {
                console.error('[getSharedRole] error', e);
                _roleCache = { role: preloaded || '', viewAll: false, isAdmin: false, allowedDepts: [] };
            }
            return _roleCache;
        })();

        return _roleCachePromise;
    };

    function _getCurrentUserId() {
        if (window.currentUser?.user?.id) return window.currentUser.user.id;
        const token = localStorage.getItem('access_token');
        if (token) {
            try { return JSON.parse(atob(token.split('.')[1])).sub; } catch (_) {}
        }
        return null;
    }

    // ── 4. Paginated fetcher with retry ──────────────────────────────────────
    // v1 walked offsets sequentially — await page 1, THEN request page 2, etc.
    // For a table with tens of thousands of rows at pageSize 1000, that's
    // dozens of round-trips in series, one after another, which is the load
    // lag felt across every module that calls this (prescribing dashboard,
    // revenue reports, etc). This version gets the exact row count first
    // (one cheap request, Prefer: count=exact, no rows transferred), then
    // fires page requests CONCURRENTLY through a small worker pool instead
    // of one at a time, and reassembles them in the original order. Falls
    // back to the original sequential walk if the count can't be read
    // (e.g. RLS/policy hides the count header) so it still works either way.
    window.fetchAllPages = async function fetchAllPages(baseQuery, headers, pageSize = 1000) {
        // offset paging over an UNORDERED query can repeat/skip rows between pages
        if (!/[?&]order=/.test(baseQuery)) console.warn('[fetchAllPages] no order= in query — add a unique sort (order=id.asc)');
        headers = headers || getHeaders();
        const MAX_RETRY = 3;
        const CONCURRENCY = 6;
        const OFFSET_CEILING = 500000;

        async function fetchPage(offset) {
            const url = `${baseQuery}&limit=${pageSize}&offset=${offset}`;
            for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
                try {
                    const r = await axios.get(url, { headers });
                    return r.data || [];
                } catch (e) {
                    if (attempt === MAX_RETRY - 1) throw e;
                    await new Promise(res => setTimeout(res, 800 * Math.pow(2, attempt)));
                }
            }
            return [];
        }

        let total = null;
        try {
            const sep = baseQuery.includes('?') ? '&' : '?';
            const r = await axios.get(`${baseQuery}${sep}limit=1`, { headers: { ...headers, Prefer: 'count=exact' } });
            const range = r.headers && (r.headers['content-range'] || r.headers['Content-Range']);
            if (range && range.includes('/')) total = parseInt(range.split('/')[1], 10);
            if (Number.isNaN(total)) total = null;
        } catch (e) { /* fall through to sequential walk below */ }

        if (total != null) {
            const offsets = [];
            for (let o = 0; o < Math.min(total, OFFSET_CEILING); o += pageSize) offsets.push(o);
            const results = new Array(offsets.length);
            let cursor = 0;
            async function worker() {
                while (cursor < offsets.length) {
                    const i = cursor++;
                    results[i] = await fetchPage(offsets[i]);
                }
            }
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, offsets.length || 1) }, worker));
            return results.flat();
        }

        // Fallback: sequential walk (original behavior) when total is unknown.
        let offset = 0;
        let all = [];
        while (true) {
            const rows = await fetchPage(offset);
            all = all.concat(rows);
            if (rows.length < pageSize) break;
            offset += pageSize;
            if (offset > OFFSET_CEILING) break;
        }
        return all;
    };

    // ── 5b. Cross-page-load reference data cache (sessionStorage) ────────────
    // FIXES: departments/financial_categories were being re-fetched from
    // scratch on EVERY full page load (this app isn't a single-page app —
    // navigating/reloading re-runs each module's init()). Over many users
    // reloading many times a day, this produced tens of thousands of
    // redundant PostgREST calls (confirmed via pg_stat_statements: ~31,624
    // departments requests, ~13,584 financial_categories requests).
    //
    // sessionStorage survives page reloads/navigations within the same
    // browser tab, but clears when the tab closes — so a stale cache never
    // outlives a user's session, and each user gets their own copy (safe
    // with respect to per-user RLS-scoped data, though departments/
    // financial_categories are unrestricted reference tables anyway).
    //
    // Usage:
    //   const departments = await window.getCachedReferenceData(
    //     'departments',
    //     () => axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers }).then(r => r.data),
    //     30 * 60 * 1000  // 30 min TTL
    //   );
    const _refDataInflight = new Map();

    window.getCachedReferenceData = async function getCachedReferenceData(key, fetchFn, ttlMs = 30 * 60 * 1000) {
        const storageKey = `_refcache_${key}`;
        try {
            const cached = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
            if (cached && (Date.now() - cached.t) < ttlMs) {
                return cached.data;
            }
        } catch (e) { /* corrupt cache entry — fall through to refetch */ }

        // De-dupe concurrent callers (e.g. revenue.js and dashboard.js both
        // asking for 'departments' in the same tick) into a single request.
        if (_refDataInflight.has(key)) return _refDataInflight.get(key);

        const promise = (async () => {
            const data = await fetchFn();
            try {
                sessionStorage.setItem(storageKey, JSON.stringify({ data, t: Date.now() }));
            } catch (e) { /* sessionStorage full/unavailable — still return the data */ }
            return data;
        })().finally(() => _refDataInflight.delete(key));

        _refDataInflight.set(key, promise);
        return promise;
    };

    // Call after any admin action that edits departments/financial_categories
    // (e.g. an admin renames a department) so the next read gets fresh data
    // instead of waiting out the TTL.
    window.invalidateCachedReferenceData = function invalidateCachedReferenceData(key) {
        if (key) {
            sessionStorage.removeItem(`_refcache_${key}`);
        } else {
            Object.keys(sessionStorage)
                .filter(k => k.startsWith('_refcache_'))
                .forEach(k => sessionStorage.removeItem(k));
        }
    };

    // ── 5. Batch IN() lookup ──────────────────────────────────────────────────
    // Usage: batchFetch([1,2,3], 'patients', 'id', 'id,name,national_id')
    window.batchFetch = async function batchFetch(ids, table, idCol, selectCols) {
        if (!ids || ids.length === 0) return [];
        const unique = [...new Set(ids.filter(v => v !== null && v !== undefined && v !== ''))];
        if (unique.length === 0) return [];
        const lit = v => /^-?\d+$/.test(String(v)) ? String(v) : `"${String(v).replace(/["\\,()]/g, '')}"`;
        const out = [];
        for (const part of RCM.chunk(unique, 120)) {          // thousands of ids overflow the URL limit
            const url = `${SUPABASE_URL}/rest/v1/${table}?select=${selectCols}&${idCol}=in.(${part.map(lit).join(',')})`;
            try {
                const res = await axios.get(url, { headers: getHeaders() });
                out.push(...(res.data || []));
            } catch (e) {
                // contract kept for modules not reviewed here: log + partial result.
                // Where a missing row means a WRONG TOTAL use RCM.fetchIn(), which throws.
                console.error(`[batchFetch] ${table} error`, e);
            }
        }
        return out;
    };

    // ── 6. PersistentCache — IndexedDB-backed cache that survives page reloads ──
    // sessionStorage is capped at ~5 MB, far too small for tables with tens of
    // thousands of rows, and in-memory caches die on every F5. Every reload of a
    // heavy module used to re-download its whole dataset (egress). This stores
    // arbitrary JSON-able values in IndexedDB, never throws, and silently
    // behaves as "no cache" if IndexedDB is unavailable.
    //   await PersistentCache.get(key)        -> value | null
    //   await PersistentCache.set(key, value)
    //   await PersistentCache.del(key)
    window.PersistentCache = (function () {
        const DB = 'rcm_persistent_cache', STORE = 'kv', VER = 1;
        let _dbPromise = null;
        function db() {
            if (_dbPromise) return _dbPromise;
            _dbPromise = new Promise((resolve) => {
                try {
                    const req = indexedDB.open(DB, VER);
                    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => resolve(null);
                    req.onblocked = () => resolve(null);
                } catch (e) { resolve(null); }
            });
            return _dbPromise;
        }
        function run(mode, fn) {
            return db().then(d => !d ? null : new Promise((resolve) => {
                try {
                    const tx = d.transaction(STORE, mode);
                    const req = fn(tx.objectStore(STORE));
                    tx.oncomplete = () => resolve(req && 'result' in req ? req.result : null);
                    tx.onerror = tx.onabort = () => resolve(null);
                } catch (e) { resolve(null); }
            }));
        }
        return {
            get: async (key) => { const v = await run('readonly', s => s.get(key)); return v === undefined ? null : v; },
            set: async (key, value) => { await run('readwrite', s => s.put(value, key)); },
            del: async (key) => { await run('readwrite', s => s.delete(key)); },
            clear: async () => { await run('readwrite', s => s.clear()); },
        };
    })();

    // ── 7. Wipe every client-side cache ──────────────────────────────────────
    // IndexedDB PersistentCache, sessionStorage reference cache and the in-memory AppCache all
    // outlived logout (it only did localStorage.clear()) -> next user on a shared PC could be
    // served the previous user's cached rows.
    window.clearAllCaches = async function clearAllCaches() {
        try { Object.keys(sessionStorage).filter(k => k.startsWith('_refcache_')).forEach(k => sessionStorage.removeItem(k)); } catch (_) {}
        try { if (window.AppCache && window.AppCache.invalidate) window.AppCache.invalidate(); } catch (_) {}
        try { await window.PersistentCache.clear(); } catch (_) {}
    };

    console.log('✅ shared-utils.js loaded');
})();