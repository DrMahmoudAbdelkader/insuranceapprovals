/**
 * Permissions Module - Role-Based Access Control
 * FIXED: Added refunds permission for staff/users
 */

(function() {
    console.log('🔐 Permissions Module loading...');
    
    window.permissionsReady = false;
    
    let currentUserPermissions = [];
    let currentUserRole = null;
    
    // Load user permissions
    async function loadUserPermissions() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const currentUser = window.currentUser;
        
        if (!currentUser?.user?.id) {
            console.warn('No user logged in');
            return false;
        }
        
        try {
            // Get user profile with role
            const profileRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=role,permissions,is_active&id=eq.${currentUser.user.id}`,
                { headers: headers }
            );
            
            if (profileRes.data && profileRes.data.length > 0) {
                const profile = profileRes.data[0];
                currentUserRole = profile.role;
                console.log(`User role detected: ${currentUserRole}`);
                
                if (profile.role === 'admin') {
                    // Admin gets all permissions
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients', 'add_patient', 'edit_patient', 'delete_patient',
                        'view_approvals', 'add_approval', 'edit_approval', 'delete_approval',
                        'view_purchases', 'add_purchase', 'edit_purchase', 'delete_purchase', 'refund_purchase',
                        'view_monitor', 'add_monitor', 'complete_monitor', 'delete_monitor',
                        'view_claims', 'create_claim', 'close_claim', 'print_claim',
                        'view_claims_reports', 'view_revenue', 'add_revenue', 'edit_revenue', 'delete_revenue', 'view_revenue_reports',
                        'view_reports', 'export_reports',
                        'manage_users', 'manage_roles', 'manage_settings', 'view_admin',
                        'view_archive_decrees', 'view_archive_claims', 'export_archives'
                    ];
                } else if (profile.role === 'manager') {
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients', 'add_patient',
                        'view_approvals', 'add_approval',
                        'view_purchases', 'add_purchase', 'refund_purchase',
                        'view_monitor', 'add_monitor', 'complete_monitor',
                        'view_claims', 'create_claim', 'close_claim', 'print_claim',
                        'view_claims_reports', 'view_revenue', 'add_revenue', 'view_revenue_reports',
                        'view_reports', 'export_reports',
                        'view_archive_decrees', 'view_archive_claims'
                    ];
                } else if (profile.role === 'supervisor') {
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients',
                        'view_approvals', 'view_purchases', 'refund_purchase',
                        'view_monitor', 'complete_monitor',
                        'view_claims', 'print_claim',
                        'view_claims_reports', 'view_revenue', 'view_revenue_reports',
                        'view_reports', 'export_reports',
                        'view_archive_decrees', 'view_archive_claims'
                    ];
                } else if (profile.role === 'staff') {
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients', 'add_patient',
                        'view_approvals', 'add_approval',
                        'view_purchases', 'add_purchase', 'refund_purchase',  // ADDED refund_purchase for staff
                        'view_monitor', 'add_monitor', 'complete_monitor',
                        'view_revenue', 'add_revenue'
                    ];
                } else if (profile.role === 'viewer') {
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients', 'view_approvals', 'view_purchases',
                        'view_monitor', 'view_claims', 'view_revenue', 'view_reports'
                    ];
                } else if (profile.role === 'user') {
                    currentUserPermissions = [
                        'view_dashboard', 'view_patients', 'view_approvals', 'view_purchases',
                        'view_monitor', 'refund_purchase',  // Allow user to process refunds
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
    
    // Check if user has specific permission
    function hasPermission(permissionKey) {
        if (currentUserRole === 'admin') return true;
        return currentUserPermissions.includes(permissionKey);
    }
    
    // Check if user has any of the given permissions
    function hasAnyPermission(permissionKeys) {
        if (currentUserRole === 'admin') return true;
        return permissionKeys.some(key => currentUserPermissions.includes(key));
    }
    
    // Check if user has all given permissions
    function hasAllPermissions(permissionKeys) {
        if (currentUserRole === 'admin') return true;
        return permissionKeys.every(key => currentUserPermissions.includes(key));
    }
    
    // Get visible sections based on permissions
    function getVisibleSections() {
        const sections = [];
        
        if (hasPermission('view_dashboard')) sections.push('dashboard');
        if (hasPermission('view_patients')) sections.push('patients');
        if (hasPermission('view_approvals')) sections.push('approvals');
        if (hasPermission('view_purchases')) sections.push('purchases');
        if (hasPermission('view_monitor')) sections.push('enhancedmonitor');  // Updated to match sidebar id
        if (hasPermission('refund_purchase')) sections.push('refunds');      // ADDED refunds section
        if (hasPermission('view_claims')) sections.push('claims');
        if (hasPermission('view_claims_reports')) sections.push('claimsreports');
        if (hasPermission('view_revenue')) sections.push('revenue');
        if (hasPermission('view_reports')) sections.push('reports');
        if (hasPermission('view_admin')) sections.push('admin');
        if (hasPermission('manage_users')) sections.push('userManagement');
        if (hasPermission('view_archive_decrees')) sections.push('archiveDecrees');
        if (hasPermission('view_archive_claims')) sections.push('archiveClaims');
        
        return sections;
    }
    
    // Log user activity
    async function logActivity(action, page, details = {}) {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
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
    
    // Initialize permissions module
    async function init() {
        console.log('🔐 Initializing Permissions Module...');
        
        try {
            await loadUserPermissions();
            
            // Expose functions globally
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