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
 *  - window.batchFetch(ids, table, idCol, select)— batch IN() lookup
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';

    // ── Helpers ───────────────────────────────────────────────────────────────

    function getHeaders() {
        return window.getHeaders ? window.getHeaders() : {};
    }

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
        const q = query.trim();
        if (q.length < 2) return [];

        const enc = encodeURIComponent(q);
        const url =
            `${SUPABASE_URL}/rest/v1/patients` +
            `?select=id,name,national_id,patient_file_number,financial_state` +
            `&or=(name.ilike.*${enc}*,national_id.ilike.*${enc}*,patient_file_number.ilike.*${enc}*)` +
            `&limit=${limit}`;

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

        const uncached = unique.filter(id => !_userNameCache.has(id));
        if (uncached.length > 0) {
            try {
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${uncached.join(',')})`,
                    { headers: getHeaders() }
                );
                (res.data || []).forEach(p => {
                    _userNameCache.set(p.id, p.full_name || 'غير معروف');
                });
                uncached.forEach(id => {
                    if (!_userNameCache.has(id)) _userNameCache.set(id, 'غير معروف');
                });
            } catch (e) {
                console.error('[fetchUserNamesBatch] error', e);
                uncached.forEach(id => _userNameCache.set(id, 'غير معروف'));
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
        const unique = [...new Set(ids.filter(Boolean))];
        if (unique.length === 0) return [];

        const url =
            `${SUPABASE_URL}/rest/v1/${table}` +
            `?select=${selectCols}` +
            `&${idCol}=in.(${unique.join(',')})`;

        try {
            const res = await axios.get(url, { headers: getHeaders() });
            return res.data || [];
        } catch (e) {
            console.error(`[batchFetch] ${table} error`, e);
            return [];
        }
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
        };
    })();

    console.log('✅ shared-utils.js loaded');
})();