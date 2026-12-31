/**
 * access-control.js — owner-managed, per-user module + sub-feature grants.
 *
 * LOAD ORDER: load this BEFORE loader.js / user-management.js (loader.js
 * now loads it itself, first, via loadScript('modules/access-control.js')).
 *
 * MODEL
 *   profiles.module_permissions (jsonb) holds one entry per module id:
 *     { "revenue":   { "on": true, "departments": [3,7] | null, "features": {} },
 *       "decreestatustracking": { "on": true, "features": { "compare": true, "export": false, "values": true } } }
 *   - "on" is the module grant. Not listed / on:false  => the user cannot open it.
 *   - features: sub-parts inside a module (see MODULE_META below).
 *   - departments: null = all departments, [ids] = only those (revenue family).
 *
 * LEGACY FALLBACK (this is what keeps deploy-day safe)
 *   A user whose module_permissions is NULL has not been migrated yet. For
 *   them every check falls back to the OLD behaviour (role -> allowedRoles,
 *   case-management flags, allowed_department_ids). Once the owner migrates
 *   or saves a user, the grants become STRICT for that user: anything not
 *   ticked is blocked, including modules added to the app later.
 *
 * OWNER
 *   The owner (OWNER_USER_ID) always has everything and is the only account
 *   that can open userManagement. Nobody else can ever be granted it.
 *
 * v3: added `dashboard` module meta (feature `compare` = period comparison + PowerPoint) and `grandfather` support in canUse().
 *
 * v2 PATCH NOTES
 *   - a transient error (network / expired token) while loading the profile no longer downgrades a migrated
 *     (strict) user to legacy role mode; legacy mode is entered ONLY when the module_permissions column truly
 *     does not exist
 *   - ready() no longer caches "no user yet" (it used to return null forever if called before login)
 *   - reset() clears the previous user's profile/grants (call on logout; refresh() does it implicitly)
 *   - module / grant lookups are own-property only (an id like "constructor" can never resolve)
 *   - module_permissions must be a plain object (arrays are ignored); guard() escapes its title
 *
 * IMPORTANT — this is front-end gating. It hides/blocks modules in the app,
 * but data is only truly protected by Supabase RLS. The accompanying SQL
 * adds a trigger so that only the owner can change module_permissions.
 */
(function (global) {
    'use strict';

    const SUPABASE_URL  = 'https://mafonoitqwwztotgigjg.supabase.co';
    const OWNER_USER_ID = '9b8fa9a6-0567-4a93-8e21-d0f8bc098394';

    /* ── Per-module extras. Anything not listed here is a plain on/off module.
     * To add a sub-feature to a module later, add ONE entry here, then guard
     * the feature in that module with AccessControl.canUse('<id>', '<key>').
     *   hardOwnerOnly : can never be granted to anyone but the owner
     *   legacyDefault : false => legacy (un-migrated) users do NOT get it
     *   legacyOn(p)   : custom legacy rule from the profile row
     *   syncColumn    : profiles boolean column kept in sync with the grant
     *   departments   : module carries a department scope (null = all)
     *   features[]    : { key, label, def (UI default when module is ticked),
     *                     column (profiles boolean kept in sync) }
     */
    const MODULE_META = {
        userManagement: { hardOwnerOnly: true },
        activitymonitor: { hardOwnerOnly: true },
        revenueaudit: { hardOwnerOnly: true },

        prescribingdashboard: {
            legacyDefault: false,                       // owner lock removed: un-migrated users do NOT get it until you tick it
        },

        decreestatustracking: {
            legacyDefault: false,                       // owner-only until you grant it
            features: [
                { key: 'compare', label: 'مقارنة فترتين',                 def: true },
                { key: 'export',  label: 'تصدير Excel',                   def: true },
                { key: 'values',  label: 'عرض قيم القرارات الصادرة',       def: true },
            ],
        },

        // Main dashboard. The module id MUST equal the id used for the dashboard in loader.js's registerModules().
        // 'compare' = Compare Periods + its panel/tables + comparison Excel + PowerPoint export (see dashboard.js).
        dashboard: {
            features: [
                // def:false  -> newly granted dashboard users do NOT get comparison until you tick it
                // grandfather:true -> users saved before this feature existed keep it until you untick it
                { key: 'compare', label: 'مقارنة الفترات + تصدير PowerPoint', def: false, grandfather: true },
                // Treasury vs Revenue view. OFF for everyone but the owner until ticked (legacyDefault:false also covers un-migrated users).
                { key: 'treasury', label: 'عرض الخزينة مقابل الإيرادات', def: false, legacyDefault: false },
            ],
        },

        revenue: {
            departments: true,
            departmentsNote: 'يسري نطاق الأقسام على الإيرادات والخزينة والتحليلات ولوحة التحكم (يُزامَن مع allowed_department_ids)',
        },

        revenueauditentry: { legacyDefault: false, features: [] },
        revenuereconcile: {
            legacyDefault: false,
            features: [
                { key: 'review', label: 'تسجيل قرارات المراجعة', def: false },
                { key: 'assign', label: 'إسناد الأقسام للمدققين', def: false },
            ],
        },

        casemanagement: {
            features: [
                { key: 'case_manager',  label: 'مدير حالة',          def: false, column: 'is_case_manager' },
                { key: 'cm_supervisor', label: 'مشرف مديري الحالات', def: false, column: 'is_case_manager_supervisor' },
            ],
        },

        hioreview: { legacyDefault: false, features: [] },
        rbrm: { legacyDefault: false, features: [{ key: 'export', label: 'تصدير ملف إعادة التسعير', def: false }] },
        // Owner-granted only. Features: apply / mapitems / runnow (see pending-billing-reconciler.js)
        pendingbillingrecon: {
            legacyDefault: false,
            features: [
                { key: 'apply',    label: 'تأكيد / رفض / تراجع المطابقات', def: false },
                { key: 'mapitems', label: 'ربط أسماء الأصناف',            def: false },
                { key: 'runnow',   label: 'تشغيل المطابقة الآن',          def: false },
            ],
        },

        // Owner-granted only. override = correct a notes-date interpretation; review = mark a notes line reviewed
        sfintegrity: {
            legacyDefault: false,
            features: [
                { key: 'override', label: 'تصحيح تفسير التواريخ في الملاحظات', def: false },
                { key: 'review',   label: 'تعليم السطر كمُراجَع',              def: false },
            ],
        },

        // Owner-granted only, read-only watchdog
        pipelinehealth: { legacyDefault: false, features: [] },
        pharmacyaudit: { legacyDefault: false, features: [] },   // owner-granted: imports dispensings, reviews findings, maps items
        smclive: { legacyDefault: false, features: [] },

        casemanagementanalytics: {
            legacyOn: p => p.is_case_management_pm === true,  // never role-based
            syncColumn: 'is_case_management_pm',
        },
    };

    let modules = [];          // [{id,title,icon,allowedRoles,groupId,groupLabel,meta}]
    let groups  = [];
    const byId  = Object.create(null);
    let profile = null;        // the logged-in user's profiles row
    let hasPermColumn = true;
    let loadPromise = null;
    const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
    const escHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    /* ── identity ─────────────────────────────────────────────────────── */
    function currentUid() {
        try {
            const part = (localStorage.getItem('access_token') || '').split('.')[1] || '';
            const p = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
            if (p.sub || p.user_id) return p.sub || p.user_id;
        } catch (_) {}
        return global.currentUser?.user?.id || null;
    }
    function isOwner() { return currentUid() === OWNER_USER_ID; }

    /* ── registry ─────────────────────────────────────────────────────── */
    function registerModules(buttons, navGroups) {
        groups = (navGroups || []).map(g => ({ id: g.id, label: g.label, icon: g.icon, ids: g.ids.slice() }));
        const groupOf = {};
        groups.forEach(g => g.ids.forEach(id => { groupOf[id] = g; }));
        modules = (buttons || []).map(b => ({
            id: b.id, title: b.title, icon: b.icon,
            allowedRoles: b.allowedRoles || [],
            groupId: groupOf[b.id]?.id || 'other',
            groupLabel: groupOf[b.id]?.label || 'أخرى',
            meta: MODULE_META[b.id] || {},
        }));
        Object.keys(byId).forEach(k => delete byId[k]);
        modules.forEach(m => { byId[m.id] = m; });
    }
    const getModules = () => modules.slice();
    const getGroups  = () => groups.slice();
    const getModule  = id => byId[id] || null;

    /* ── legacy rules (un-migrated users) ─────────────────────────────── */
    function legacyOn(m, p) {
        if (m.meta.hardOwnerOnly) return false;
        if (typeof m.meta.legacyOn === 'function') return !!m.meta.legacyOn(p || {});
        if (m.meta.legacyDefault === false) return false;
        const role = (p && p.role) || global.currentUserRole;
        return m.allowedRoles.includes(role);
    }
    function legacyFeature(m, f, p) {
        if (f.legacyDefault === false) return false;
        if (f.column) return !!(p && p[f.column]);
        return true;                      // legacy users had everything inside a module
    }

    /** Grants equivalent to what this user can do today (used for migration,
     *  "reset to role defaults", and to pre-fill the editor for un-migrated users). */
    function buildLegacyGrants(p) {
        const g = {};
        modules.forEach(m => {
            if (m.meta.hardOwnerOnly) return;
            const on = legacyOn(m, p);
            const e = { on };
            if (m.meta.features) {
                e.features = {};
                m.meta.features.forEach(f => { e.features[f.key] = on ? legacyFeature(m, f, p) : false; });
            }
            if (m.meta.departments) {
                const ids = Array.isArray(p.allowed_department_ids) ? p.allowed_department_ids.map(Number) : [];
                e.departments = ids.length ? ids : null;
            }
            g[m.id] = e;
        });
        return g;
    }

    /** Columns that old modules still read, derived from the grants, so
     *  modules we haven't touched (revenue.js, dashboard.js, case-management…)
     *  keep behaving correctly. */
    function syncColumnsFor(grants) {
        const patch = {};
        modules.forEach(m => {
            const e = grants[m.id];
            if (m.meta.syncColumn) patch[m.meta.syncColumn] = !!(e && e.on);
            (m.meta.features || []).forEach(f => {
                if (f.column) patch[f.column] = !!(e && e.on && e.features && e.features[f.key]);
            });
            if (m.meta.departments) patch.allowed_department_ids = (e && Array.isArray(e.departments)) ? e.departments.map(Number) : [];
        });
        return patch;
    }

    /* ── load the logged-in user's profile ───────────────────────────── */
    function ready() {
        if (!loadPromise) {
            const p = _load();
            loadPromise = p;
            // never cache a "nothing loaded" result (not logged in yet / failed): the next call retries
            p.then(r => { if (!r && loadPromise === p) loadPromise = null; }, () => { if (loadPromise === p) loadPromise = null; });
        }
        return loadPromise;
    }
    // drop the previous user's rights (call on logout / user switch)
    function reset() { profile = null; hasPermColumn = true; loadPromise = null; }
    function refresh() { reset(); return ready(); }

    // PostgREST/Postgres report a missing column as HTTP 400 + code 42703 / PGRST204 / "does not exist"
    function isMissingColumnError(e) {
        const d = e && e.response && e.response.data;
        const txt = JSON.stringify(d || '') + ' ' + (e && e.message || '');
        return !!(e && e.response && e.response.status === 400) &&
            (/42703|PGRST204/.test(txt) || /module_permissions/.test(txt) && /does not exist|column/i.test(txt));
    }

    async function _load() {
        const uid = currentUid();
        if (!uid || !global.axios) return null;   // not logged in yet (ready() does not cache a null result)
        const headers = global.getHeaders ? global.getHeaders() : {};
        const base = `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}&select=`;
        const cols = 'role,allowed_department_ids,is_case_manager,is_case_manager_supervisor,is_case_management_pm';
        try {
            const r = await global.axios.get(base + cols + ',module_permissions', { headers });
            profile = r.data?.[0] || null;
            hasPermColumn = true;
        } catch (e) {
            if (!isMissingColumnError(e)) {
                // network / 401 / 5xx: keep whatever we had, never switch a strict user into legacy mode because of a blip
                console.error('[AccessControl] profile load failed:', e && e.message);
                loadPromise = null;       // retry on next call
                return profile;
            }
            // column not created yet (SQL not run) -> pure legacy mode, nothing breaks
            try {
                const r = await global.axios.get(base + cols, { headers });
                profile = r.data?.[0] || null;
                hasPermColumn = false;
                console.warn('[AccessControl] profiles.module_permissions missing — running in legacy role mode. Run access_control_migration.sql.');
            } catch (e2) {
                profile = null;
                loadPromise = null;       // retry on next call
            }
        }
        return profile;
    }

    const grantsOf = p => (p && p.module_permissions && typeof p.module_permissions === 'object' && !Array.isArray(p.module_permissions)) ? p.module_permissions : null;
    const isMigrated = p => !!grantsOf(p);

    /* ── checks ──────────────────────────────────────────────────────── */
    function canAccess(id) {
        if (isOwner()) return true;
        const m = byId[id];
        if (!m || m.meta.hardOwnerOnly) return false;
        const g = grantsOf(profile);
        if (g) return own(g, id) && !!(g[id] && g[id].on === true);
        return legacyOn(m, profile || {});
    }

    function canUse(id, featureKey) {
        if (isOwner()) return true;
        if (!canAccess(id)) return false;
        const m = byId[id];
        const g = grantsOf(profile);
        const f = (m.meta.features || []).find(x => x.key === featureKey);
        if (g) {
            if (own(g[id].features, featureKey)) return g[id].features[featureKey] === true;
            return !!(f && f.grandfather);   // key never saved for this user: only features flagged grandfather default to ON
        }
        return f ? legacyFeature(m, f, profile || {}) : true;
    }

    /** null = every department; array = only these department ids */
    function allowedDepartmentIds() {
        if (isOwner()) return null;
        const g = grantsOf(profile);
        if (g) return (own(g, 'revenue') && g.revenue && Array.isArray(g.revenue.departments)) ? g.revenue.departments.map(Number) : null;
        const ids = Array.isArray(profile?.allowed_department_ids) ? profile.allowed_department_ids.map(Number) : [];
        return ids.length ? ids : null;
    }

    /** Standard "not allowed" screen for a module section. Returns true if allowed. */
    function guard(sectionId, moduleId, title) {
        if (canAccess(moduleId)) return true;
        const el = document.getElementById(sectionId);
        if (el) {
            el.innerHTML = `
                <div class="bg-white rounded-xl shadow p-10 flex flex-col items-center justify-center text-center">
                    <i class="ri-lock-2-line text-5xl text-amber-500 mb-4"></i>
                    <p class="text-lg font-semibold text-gray-700">${title ? escHtml(title) + ' — ' : ''}غير مصرح لك بفتح هذه الوحدة</p>
                    <p class="text-sm text-gray-400 mt-2">تواصل مع مالك التطبيق لمنحك الصلاحية.</p>
                </div>`;
            el.classList.remove('hidden');
        }
        return false;
    }

    global.AccessControl = {
        OWNER_USER_ID,
        registerModules, getModules, getGroups, getModule,
        ready, refresh, reset,
        isOwner, isMigrated, hasPermissionColumn: () => hasPermColumn,
        canAccess, canUse, allowedDepartmentIds, guard,
        buildLegacyGrants, syncColumnsFor,
        _setProfileForTest(p) { profile = p; },
    };
    console.log('✅ AccessControl loaded');
})(typeof window !== 'undefined' ? window : globalThis);
