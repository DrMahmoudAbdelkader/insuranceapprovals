/**
 * Permissions Module - Role-Based Access Control (legacy fine-grained keys)
 * v4 — aligned with access-control.js:
 *   - If window.AccessControl is loaded and knows the module a key belongs to, AccessControl
 *     (owner-managed per-user grants, strict once migrated) decides. Otherwise the legacy role lists below apply.
 *   - Owner always passes; manage_users is owner-only (AccessControl hardOwnerOnly) — no role can grant it.
 *   - Fails CLOSED: profile load error / inactive account / unknown role => no permissions
 *     (before, a failed load left the previous user's permissions in place and still reported "ready").
 *   - Dept scope globals are reset on every load and, when AccessControl is present, come from its grants.
 *   - getVisibleSections() returns the SAME ids loader.js uses (revenuestats / rcmauthorization).
 *
 * Legacy role summary:
 *   admin = everything | manager = all pages except user-management | supervisor = dashboard + monitor + revenue +
 *   patients + prescriptions (dept-scoped by allowed_department_ids) | staff = RCM data entry |
 *   rcm_authorizer = staff + authorization | viewer (dept-scoped) = dashboard + revenue-stats | viewer = read-only | user = minimal
 */

(function() {
    console.log('🔐 Permissions Module loading...');

    window.permissionsReady = false;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';

    let currentUserPermissions = [];
    let currentUserRole = null;

    const ADMIN_PERMS = [
        'view_dashboard', 'view_patients', 'add_patient', 'edit_patient', 'delete_patient',
        'view_approvals', 'add_approval', 'edit_approval', 'delete_approval',
        'view_purchases', 'add_purchase', 'edit_purchase', 'delete_purchase', 'refund_purchase',
        'view_monitor', 'add_monitor', 'complete_monitor', 'delete_monitor',
        'view_claims', 'create_claim', 'close_claim', 'print_claim',
        'view_claims_reports', 'view_revenue', 'add_revenue', 'edit_revenue', 'delete_revenue', 'view_revenue_reports',
        'view_reports', 'export_reports',
        'manage_users', 'manage_roles', 'manage_settings', 'view_admin',
        'view_archive_decrees', 'view_archive_claims', 'export_archives',
        'view_prescriptions', 'authorize_prescriptions'
    ];

    const MANAGER_PERMS = [
        'view_dashboard', 'view_patients', 'add_patient',
        'view_approvals', 'add_approval',
        'view_purchases', 'add_purchase', 'refund_purchase',
        'view_monitor', 'add_monitor', 'complete_monitor',
        'view_claims', 'create_claim', 'close_claim', 'print_claim',
        'view_claims_reports', 'view_revenue', 'add_revenue', 'view_revenue_reports',
        'view_reports', 'export_reports',
        'view_admin',
        'view_archive_decrees', 'view_archive_claims',
        'view_prescriptions', 'authorize_prescriptions'
    ];

    const SUPERVISOR_PERMS = [
        'view_dashboard',
        'view_patients',
        'view_monitor', 'complete_monitor',
        'view_revenue',
        'view_prescriptions', 'authorize_prescriptions'
    ];

    const STAFF_PERMS = [
        'view_dashboard', 'view_patients', 'add_patient',
        'view_approvals', 'add_approval',
        'view_purchases', 'add_purchase', 'refund_purchase',
        'view_monitor', 'add_monitor', 'complete_monitor',
        'view_revenue', 'add_revenue',
        'view_admin'
    ];

    const RCM_AUTHORIZER_PERMS = [
        ...STAFF_PERMS,
        'view_prescriptions', 'authorize_prescriptions',
        'view_revenue_reports'
    ];

    const VIEWER_DEPT_PERMS = ['view_dashboard', 'view_revenue_reports'];

    const VIEWER_PERMS = [
        'view_dashboard', 'view_patients', 'view_approvals', 'view_purchases',
        'view_monitor', 'view_claims', 'view_revenue', 'view_revenue_reports', 'view_reports'
    ];

    const USER_PERMS = [
        'view_dashboard', 'view_patients', 'view_approvals', 'view_purchases',
        'view_monitor', 'refund_purchase',
        'view_revenue'
    ];

    // permission key -> loader/AccessControl module id (keys not listed stay legacy-only)
    const KEY_TO_MODULE = {
        view_dashboard: 'dashboard',
        view_patients: 'patients', add_patient: 'patients', edit_patient: 'patients', delete_patient: 'patients',
        view_approvals: 'approvals', add_approval: 'approvals', edit_approval: 'approvals', delete_approval: 'approvals',
        view_purchases: 'purchases', add_purchase: 'purchases', edit_purchase: 'purchases', delete_purchase: 'purchases',
        refund_purchase: 'refunds',
        view_monitor: 'enhancedmonitor', add_monitor: 'enhancedmonitor', complete_monitor: 'enhancedmonitor', delete_monitor: 'enhancedmonitor',
        view_claims: 'claims', create_claim: 'claims', close_claim: 'claims', print_claim: 'claims',
        view_claims_reports: 'claimsreports',
        view_revenue: 'revenue', add_revenue: 'revenue', edit_revenue: 'revenue', delete_revenue: 'revenue',
        view_revenue_reports: 'revenuestats',
        view_reports: 'reports', export_reports: 'reports',
        view_admin: 'admin',
        manage_users: 'userManagement',
        view_archive_decrees: 'archiveDecrees',
        view_archive_claims: 'archiveClaims', export_archives: 'archiveDecrees',
        view_prescriptions: 'rcmauthorization', authorize_prescriptions: 'rcmauthorization'
    };

    function resetState() {
        currentUserPermissions = [];
        currentUserRole = null;
        window.currentUserPermissions = [];
        window.currentUserRole = null;
        window.currentUserAllowedDeptIds = [];
        window.currentUserIsDeptViewer = false;
    }

    function acModuleFor(key) {
        const ac = window.AccessControl;
        const id = KEY_TO_MODULE[key];
        if (!ac || !id || typeof ac.getModule !== 'function') return null;
        return ac.getModule(id) ? id : null;            // only when AccessControl has registered that module
    }

    async function loadUserPermissions() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const currentUser = window.currentUser;

        resetState();                                   // never inherit the previous session's rights

        if (!currentUser?.user?.id) {
            console.warn('No user logged in');
            return false;
        }

        try {
            const profileRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=role,permissions,is_active,allowed_department_ids&id=eq.${encodeURIComponent(currentUser.user.id)}`,
                { headers }
            );

            if (!profileRes.data || !profileRes.data.length) {
                console.warn('No profile row for user — no permissions granted');
                return false;
            }

            const profile = profileRes.data[0];

            if (profile.is_active === false) {
                console.warn('Account is inactive — no permissions granted');
                return false;
            }

            let perms = [];
            let deptIds = [];
            let isDeptViewer = false;
            const profileDepts = Array.isArray(profile.allowed_department_ids) ? profile.allowed_department_ids : [];

            switch (profile.role) {
                case 'admin':          perms = ADMIN_PERMS; break;
                case 'manager':        perms = MANAGER_PERMS; break;
                case 'supervisor':
                    // dept-scoped when allowed_department_ids is set
                    perms = SUPERVISOR_PERMS;
                    deptIds = profileDepts;
                    isDeptViewer = profileDepts.length > 0;
                    break;
                case 'staff':          perms = STAFF_PERMS; break;
                case 'rcm_authorizer':
                    // if the DB role constraint rejects this role run:
                    // ALTER TABLE profiles DROP CONSTRAINT profiles_role_check;
                    // ALTER TABLE profiles ADD CONSTRAINT profiles_role_check
                    //   CHECK (role IN ('admin','manager','supervisor','staff','user','viewer','rcm_authorizer'));
                    perms = RCM_AUTHORIZER_PERMS;
                    break;
                case 'viewer':
                    if (profileDepts.length > 0) {
                        perms = VIEWER_DEPT_PERMS;
                        deptIds = profileDepts;
                        isDeptViewer = true;
                    } else {
                        perms = VIEWER_PERMS;
                    }
                    break;
                case 'user':           perms = USER_PERMS; break;
                default:
                    console.warn('Unknown role "' + profile.role + '" — no permissions granted');
                    perms = [];
            }

            currentUserRole = profile.role;
            currentUserPermissions = perms.slice();     // copy: callers can never mutate the shared lists

            // Department scope: AccessControl grants win once available (null = all departments)
            if (window.AccessControl && typeof window.AccessControl.ready === 'function') {
                try {
                    await window.AccessControl.ready();
                    const acDepts = window.AccessControl.allowedDepartmentIds();
                    // array = only these departments; null = every department
                    deptIds = Array.isArray(acDepts) ? acDepts : [];
                    isDeptViewer = deptIds.length > 0;
                } catch (e) { console.warn('AccessControl not ready, using profile departments', e); }
            }

            window.currentUserAllowedDeptIds = deptIds;
            window.currentUserIsDeptViewer = isDeptViewer;
            window.currentUserPermissions = currentUserPermissions;
            window.currentUserRole = currentUserRole;

            console.log(`✅ User role: ${currentUserRole}, Permissions: ${currentUserPermissions.length}`);
            return true;
        } catch(e) {
            console.error('Error loading permissions:', e);
            resetState();                               // fail closed
        }
        return false;
    }

    function hasPermission(permissionKey) {
        const ac = window.AccessControl;
        if (ac && ac.isOwner && ac.isOwner()) return true;
        if (permissionKey === 'manage_users') return false;     // owner-only, handled above
        const moduleId = acModuleFor(permissionKey);
        if (moduleId) return ac.canAccess(moduleId);            // owner-managed grants decide
        if (currentUserRole === 'admin') return true;
        return currentUserPermissions.includes(permissionKey);
    }

    function hasAnyPermission(permissionKeys) {
        return permissionKeys.some(hasPermission);
    }

    function hasAllPermissions(permissionKeys) {
        return permissionKeys.every(hasPermission);
    }

    // Returns the same module ids loader.js / AccessControl use
    function getVisibleSections() {
        const sections = [];

        if (hasPermission('view_dashboard'))       sections.push('dashboard');
        if (hasPermission('view_patients'))        sections.push('patients');
        if (hasPermission('view_approvals'))       sections.push('approvals');
        if (hasPermission('view_purchases'))       sections.push('purchases');
        if (hasPermission('view_monitor'))         sections.push('enhancedmonitor');
        if (hasPermission('refund_purchase'))      sections.push('refunds');
        if (hasPermission('view_claims'))          sections.push('claims');
        if (hasPermission('view_claims_reports'))  sections.push('claimsreports');
        if (hasPermission('view_revenue'))         sections.push('revenue');
        if (hasPermission('view_revenue_reports')) sections.push('revenuestats');
        if (hasPermission('view_reports'))         sections.push('reports');
        if (hasPermission('view_admin'))           sections.push('admin');
        if (hasPermission('manage_users'))         sections.push('userManagement');
        if (hasPermission('view_archive_decrees')) sections.push('archiveDecrees');
        if (hasPermission('view_archive_claims'))  sections.push('archiveClaims');
        if (hasPermission('view_prescriptions') || hasPermission('authorize_prescriptions')) sections.push('rcmauthorization');

        return sections;
    }

    async function logActivity(action, page, details = {}) {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const uid = window.currentUser?.user?.id;
        if (!uid) return;                               // nothing to attribute the entry to

        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/user_activity_log`, {
                user_id: uid,
                action: action,
                page: page,
                details: details
            }, { headers });
        } catch(e) {
            console.warn('Failed to log activity:', e);   // logging must never break the UI
        }
    }

    async function init() {
        console.log('🔐 Initializing Permissions Module...');

        // expose the API first so callers never hit "undefined" while the profile loads
        window.hasPermission = hasPermission;
        window.hasAnyPermission = hasAnyPermission;
        window.hasAllPermissions = hasAllPermissions;
        window.getVisibleSections = getVisibleSections;
        window.logActivity = logActivity;
        window.loadUserPermissions = loadUserPermissions;

        try {
            const ok = await loadUserPermissions();
            window.permissionsReady = !!ok;
            console.log(ok ? '✅ Permissions Module ready' : '⚠️ Permissions Module loaded WITHOUT permissions (fail-closed)');
        } catch(e) {
            console.error('❌ Permissions Module failed:', e);
            window.permissionsReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
