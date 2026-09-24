/**
 * Permissions Module - Role-Based Access Control
 * v3 — Full RBAC restructure:
 *   admin        = everything
 *   manager      = all pages except user-management (adds prescription, view_admin)
 *   supervisor   = dashboard + revenue + enhanced-monitor + patients + prescription + change-password
 *   staff        = revenue + enhanced-monitor + patients + purchases + refunds + approvals + admin-descriptions + change-password
 *   rcm_authorizer = all staff pages + rcm-authorization
 *   viewer (dept-scoped) = dashboard + revenue-stats only
 *   viewer (plain)       = read-only everything
 */

(function() {
    console.log('🔐 Permissions Module loading...');
    
    window.permissionsReady = false;
    
    let currentUserPermissions = [];
    let currentUserRole = null;
    
    async function loadUserPermissions() {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const currentUser = window.currentUser;
        
        if (!currentUser?.user?.id) {
            console.warn('No user logged in');
            return false;
        }
        
        try {
            const profileRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=role,permissions,is_active,allowed_department_ids&id=eq.${currentUser.user.id}`,
                { headers: headers }
            );
            
            if (profileRes.data && profileRes.data.length > 0) {
                const profile = profileRes.data[0];
                currentUserRole = profile.role;
                console.log(`User role detected: ${currentUserRole}`);
                
                if (profile.role === 'admin') {
                    // Admin gets all permissions
                    window.currentUserAllowedDeptIds = [];
                    currentUserPermissions = [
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

                } else if (profile.role === 'manager') {
                    // All pages except user-management
                    window.currentUserAllowedDeptIds = [];
                    currentUserPermissions = [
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

                } else if (profile.role === 'supervisor') {
                    // Dept supervisor: dashboard + revenue + enhanced-monitor + patients + prescription + change-password
                    // No approvals, no purchases, no refunds, no claims, no reports, no archives
                    // allowed_department_ids restricts which dept data they see in the dashboard
                    const supervisorDepts = profile.allowed_department_ids || [];
                    window.currentUserAllowedDeptIds  = supervisorDepts;
                    window.currentUserIsDeptViewer    = supervisorDepts.length > 0;
                    if (supervisorDepts.length > 0) {
                        console.log('dept-scoped supervisor, allowed depts:', supervisorDepts);
                    }
                    currentUserPermissions = [
                        'view_dashboard',
                        'view_patients',
                        'view_monitor', 'complete_monitor',
                        'view_revenue',
                        'view_prescriptions', 'authorize_prescriptions'
                    ];

                } else if (profile.role === 'staff') {
                    // RCM staff: revenue + enhanced-monitor + patients + purchases + refunds + approvals + admin-descriptions
                    window.currentUserAllowedDeptIds = [];
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients', 'add_patient',
                        'view_approvals', 'add_approval',
                        'view_purchases', 'add_purchase', 'refund_purchase',
                        'view_monitor', 'add_monitor', 'complete_monitor',
                        'view_revenue', 'add_revenue',
                        'view_admin'
                    ];

                } else if (profile.role === 'rcm_authorizer') {
                    // All staff pages + RCM authorization
                    // Note: if DB constraint blocks this role, run:
                    // ALTER TABLE profiles DROP CONSTRAINT profiles_role_check;
                    // ALTER TABLE profiles ADD CONSTRAINT profiles_role_check
                    //   CHECK (role IN ('admin','manager','supervisor','staff','user','viewer','rcm_authorizer'));
                    window.currentUserAllowedDeptIds = [];
                    window.currentUserIsDeptViewer   = false;
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients', 'add_patient',
                        'view_approvals', 'add_approval',
                        'view_purchases', 'add_purchase', 'refund_purchase',
                        'view_monitor', 'add_monitor', 'complete_monitor',
                        'view_revenue', 'add_revenue',
                        'view_admin',
                        'view_prescriptions', 'authorize_prescriptions',
                        'view_revenue_reports'
                    ];

                } else if (profile.role === 'viewer') {
                    const allowedDepts = profile.allowed_department_ids || [];
                    if (allowedDepts.length > 0) {
                        // Dept-scoped viewer: dashboard (dept-restricted) + revenue-stats only
                        currentUserPermissions = [
                            'view_dashboard',
                            'view_revenue_reports'
                        ];
                        window.currentUserAllowedDeptIds = allowedDepts;
                        window.currentUserIsDeptViewer   = true;
                        console.log('dept-scoped viewer, allowed depts:', allowedDepts);
                    } else {
                        // Standard viewer: read-only everything
                        currentUserPermissions = [
                            'view_dashboard', 'view_patients', 'view_approvals', 'view_purchases',
                            'view_monitor', 'view_claims', 'view_revenue', 'view_revenue_reports', 'view_reports'
                        ];
                        window.currentUserAllowedDeptIds = [];
                        window.currentUserIsDeptViewer   = false;
                    }

                } else if (profile.role === 'user') {
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients', 'view_approvals', 'view_purchases',
                        'view_monitor', 'refund_purchase',
                        'view_revenue'
                    ];
                }

                console.log(`✅ User role: ${currentUserRole}, Permissions: ${currentUserPermissions.length}`);
                window.currentUserPermissions = currentUserPermissions;
                window.currentUserRole = currentUserRole;
                return true;
            }
        } catch(e) {
            console.error('Error loading permissions:', e);
        }
        return false;
    }
    
    function hasPermission(permissionKey) {
        if (currentUserRole === 'admin') return true;
        return currentUserPermissions.includes(permissionKey);
    }
    
    function hasAnyPermission(permissionKeys) {
        if (currentUserRole === 'admin') return true;
        return permissionKeys.some(key => currentUserPermissions.includes(key));
    }
    
    function hasAllPermissions(permissionKeys) {
        if (currentUserRole === 'admin') return true;
        return permissionKeys.every(key => currentUserPermissions.includes(key));
    }
    
    function getVisibleSections() {
        const sections = [];
        
        if (hasPermission('view_dashboard'))   sections.push('dashboard');
        if (hasPermission('view_patients'))     sections.push('patients');
        if (hasPermission('view_approvals'))    sections.push('approvals');
        if (hasPermission('view_purchases'))    sections.push('purchases');
        if (hasPermission('view_monitor'))      sections.push('enhancedmonitor');
        if (hasPermission('refund_purchase'))   sections.push('refunds');
        if (hasPermission('view_claims'))       sections.push('claims');
        if (hasPermission('view_claims_reports')) sections.push('claimsreports');
        if (hasPermission('view_revenue'))      sections.push('revenue');
        if (hasPermission('view_revenue_reports')) sections.push('revenueStats');
        if (hasPermission('view_reports'))      sections.push('reports');
        if (hasPermission('view_admin'))        sections.push('admin');
        if (hasPermission('manage_users'))      sections.push('userManagement');
        if (hasPermission('view_archive_decrees')) sections.push('archiveDecrees');
        if (hasPermission('view_archive_claims'))  sections.push('archiveClaims');
        if (hasPermission('view_prescriptions') || hasPermission('authorize_prescriptions')) sections.push('rcmAuthorization');
        
        return sections;
    }
    
    async function logActivity(action, page, details = {}) {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const currentUser = window.currentUser;
        
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/user_activity_log`, {
                user_id: currentUser?.user?.id,
                action: action,
                page: page,
                details: details
            }, { headers: headers });
        } catch(e) {
            console.warn('Failed to log activity:', e);
        }
    }
    
    async function init() {
        console.log('🔐 Initializing Permissions Module...');
        
        try {
            await loadUserPermissions();
            
            window.hasPermission = hasPermission;
            window.hasAnyPermission = hasAnyPermission;
            window.hasAllPermissions = hasAllPermissions;
            window.getVisibleSections = getVisibleSections;
            window.logActivity = logActivity;
            window.loadUserPermissions = loadUserPermissions;
            
            console.log('✅ Permissions Module ready');
            window.permissionsReady = true;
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
