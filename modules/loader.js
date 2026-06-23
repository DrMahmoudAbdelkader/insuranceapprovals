/**
 * Module Loader - Dynamically loads feature modules with RBAC
 * v3 — Full RBAC restructure:
 *   admin        = everything
 *   manager      = all pages except user-management
 *   supervisor   = dashboard + revenue + enhanced-monitor + patients + prescription + change-password
 *   staff        = revenue + enhanced-monitor + patients + purchases + refunds + approvals + admin-descriptions
 *   rcm_authorizer = all staff pages + rcm-authorization
 *   viewer       = revenue-stats + dashboard (dept-restricted if allowed_department_ids set)
 */

(function() {
    console.log('🔧 Module Loader Initialized');

    const loadedModules = {
        enhancedMonitor: false,
        dashboard: false,
        monitor: false,
        reports: false,
        purchasesEnhanced: false,
        financialClaims: false,
        refunds: false,
        claimsReports: false,
        revenue: false,
        revenueStats: false,
        archiveDecrees: false,
        archiveClaims: false,
        permissions: false,
        userManagement: false,
        passwordChange: false,
        physicianPrescription: false,
        rcmAuthorization: false,
        patientBilling: false
    };

    window.chartInstances = window.chartInstances || {};

    // Cache for user role (5 minutes)
    let cachedUserRole = null;
    let cachedUserRoleTime = null;
    const ROLE_CACHE_DURATION = 5 * 60 * 1000;

    // ─── Sidebar button definitions ────────────────────────────────────────────
    // allowedRoles uses the actual DB role values.
    // supervisor: dashboard, patients, enhancedmonitor, revenue, prescription, changepassword
    // staff:      dashboard, patients, approvals, purchases, enhancedmonitor, refunds, revenue, admin, changepassword
    // rcm_authorizer: same as staff + rcmauthorization
    // manager:    everything except userManagement
    // admin:      everything
    const SIDEBAR_BUTTONS = [
        {
            id: 'dashboard',
            title: 'Dashboard',
            icon: 'ri-dashboard-line',
            allowedRoles: ['admin', 'manager', 'supervisor']
        },
        {
            id: 'patients',
            title: 'المرضى',
            icon: 'ri-user-line',
            allowedRoles: ['admin', 'manager', 'supervisor', 'staff', 'viewer', 'rcm_authorizer']
        },
        {
            id: 'approvals',
            title: 'اضافة موافقه جديده',
            icon: 'ri-file-copy-line',
            allowedRoles: ['admin', 'manager', 'staff', 'rcm_authorizer']
            // supervisor removed — supervisor has no approvals
        },
        {
            id: 'purchases',
            title: 'صرف جديد',
            icon: 'ri-shopping-cart-line',
            allowedRoles: ['admin', 'manager', 'staff', 'rcm_authorizer']
            // supervisor removed
        },
        {
            id: 'enhancedmonitor',
            title: 'متابعة القرارات المغلقة',
            icon: 'ri-eye-line',
            allowedRoles: ['admin', 'manager', 'supervisor', 'staff', 'rcm_authorizer']
        },
        {
            id: 'refunds',
            title: 'مرتجع صرف',
            icon: 'ri-refund-line',
            allowedRoles: ['admin', 'manager', 'staff', 'user', 'rcm_authorizer']
            // supervisor removed
        },
        {
            id: 'claims',
            title: 'المطالبات المالية',
            icon: 'ri-file-copy-line',
            allowedRoles: ['admin', 'manager']
            // supervisor removed
        },
        {
            id: 'claimsreports',
            title: 'تقارير المطالبات',
            icon: 'ri-bar-chart-2-line',
            allowedRoles: ['admin', 'manager']
            // supervisor removed
        },
        {
            id: 'revenue',
            title: 'الإيرادات اليومية',
            icon: 'ri-money-dollar-circle-line',
            allowedRoles: ['admin', 'manager', 'supervisor', 'staff', 'viewer', 'dept_viewer', 'rcm_authorizer']
        },
        {
            id: 'revenuestats',
            title: '📈 تحليلات الإيرادات',
            icon: 'ri-bar-chart-2-line',
            allowedRoles: ['admin', 'manager', 'viewer', 'dept_viewer']
            // supervisor removed — supervisor has no revenue stats
        },
        {
            id: 'reports',
            title: 'تقارير الموافقات والصرف',
            icon: 'ri-bar-chart-line',
            allowedRoles: ['admin', 'manager']
            // supervisor removed
        },
        {
            id: 'admin',
            title: 'اضافة وصف موافقه جديد',
            icon: 'ri-settings-line',
            allowedRoles: ['admin', 'manager', 'staff', 'rcm_authorizer']
            // staff and rcm_authorizer added — they can manage approval descriptions
        },
        {
            id: 'userManagement',
            title: 'إدارة المستخدمين',
            icon: 'ri-user-settings-line',
            allowedRoles: ['admin']
            // admin-only
        },
        {
            id: 'archiveDecrees',
            title: 'أرشيف القرارات المنفذة',
            icon: 'ri-archive-line',
            allowedRoles: ['admin', 'manager']
        },
        {
            id: 'archiveClaims',
            title: 'أرشيف المطالبات المغلقة',
            icon: 'ri-archive-line',
            allowedRoles: ['admin', 'manager']
        },
        {
            id: 'changepassword',
            title: 'تغيير كلمة المرور',
            icon: 'ri-lock-password-line',
            allowedRoles: ['admin', 'manager', 'supervisor', 'staff', 'viewer', 'dept_viewer', 'rcm_authorizer']
        },
        {
            id: 'prescription',
            title: 'وصفة طبية - Prescription',
            icon: 'ri-medicine-bottle-line',
            allowedRoles: ['admin', 'manager', 'supervisor', 'staff']
        },
        {
            id: 'rcmauthorization',
            title: '💳 التفويض المالي للوصفات',
            icon: 'ri-shield-check-line',
            allowedRoles: ['admin', 'manager', 'supervisor', 'rcm_authorizer']
        },
        {
            id: 'patientbilling',
            title: '🧾 فاتورة المريض النهائية',
            icon: 'ri-bill-line',
            allowedRoles: ['admin', 'manager', 'supervisor']
        }
    ];

    let currentUserRole = null;
    let sidebarRendered = false;

    function loadScript(src, moduleName) {
        return new Promise((resolve, reject) => {
            const existingScript = document.querySelector(`script[src="${src}"]`);
            if (existingScript) {
                loadedModules[moduleName] = true;
                resolve();
                return;
            }

            const script = document.createElement('script');
            script.src = src;
            script.async = true;

            script.onload = () => {
                loadedModules[moduleName] = true;
                resolve();
            };

            script.onerror = (error) => {
                console.error(`Failed to load module ${moduleName}:`, error);
                loadedModules[moduleName] = false;
                reject(error);
            };

            document.head.appendChild(script);
        });
    }

    function loadCSS(href) {
        const existingLink = document.querySelector(`link[href="${href}"]`);
        if (existingLink) return;

        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        document.head.appendChild(link);
        console.log(`✅ CSS loaded: ${href}`);
    }

    function findSidebarContainer() {
        const selectors = [
            '.w-64 .space-y-2',
            '.w-64.bg-white.shadow-md .p-4.space-y-2',
            '.p-4.space-y-2',
            '.sidebar-container'
        ];

        for (const selector of selectors) {
            const element = document.querySelector(selector);
            if (element && element.children.length > 0) return element;
        }

        const existingBtn = document.querySelector('.sidebar-btn');
        if (existingBtn && existingBtn.parentElement) return existingBtn.parentElement;

        return null;
    }

    // Get current user role — reads from window.currentUserRole set at login (zero extra API calls).
    // Falls back to localStorage cache, then to a single DB fetch only if both are absent.
    async function getCurrentUserRole() {
        // 1. Role already published by login() — fastest path, no API call
        if (window.currentUserRole) {
            console.log('📦 Role from window.currentUserRole:', window.currentUserRole);
            cachedUserRole     = window.currentUserRole;
            cachedUserRoleTime = Date.now();
            return window.currentUserRole;
        }

        // 2. In-memory cache (still valid within this page session)
        if (cachedUserRole && cachedUserRoleTime && (Date.now() - cachedUserRoleTime < ROLE_CACHE_DURATION)) {
            console.log('📦 Using cached user role:', cachedUserRole);
            return cachedUserRole;
        }

        // 3. localStorage fallback (survives page reload before login() runs again)
        const stored = localStorage.getItem('_cachedUserRole');
        if (stored) {
            console.log('📦 Role from localStorage:', stored);
            cachedUserRole     = stored;
            cachedUserRoleTime = Date.now();
            window.currentUserRole = stored;
            return stored;
        }

        // 4. Last resort: single DB fetch (only happens if page was reloaded mid-session)
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        let userId = null;
        const accessToken = localStorage.getItem('access_token');
        if (accessToken) {
            try {
                const payload = JSON.parse(atob(accessToken.split('.')[1]));
                userId = payload.sub || payload.user_id;
            } catch(e) { console.warn('Could not decode token:', e); }
        }
        if (!userId && window.currentUser?.user?.id) userId = window.currentUser.user.id;

        if (!userId) {
            console.log('No user ID found, defaulting to staff');
            cachedUserRole = 'staff'; cachedUserRoleTime = Date.now();
            return 'staff';
        }

        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=role&id=eq.${userId}`,
                { headers }
            );
            const role = response.data?.[0]?.role || 'staff';
            console.log(`✅ User role from DB: ${role}`);
            cachedUserRole     = role;
            cachedUserRoleTime = Date.now();
            window.currentUserRole = role;
            localStorage.setItem('_cachedUserRole', role);
            return role;
        } catch(e) {
            console.error('Error getting user role:', e);
            cachedUserRole = 'staff'; cachedUserRoleTime = Date.now();
            return 'staff';
        }
    }

    async function renderSidebar() {
        const sidebar = findSidebarContainer();
        if (!sidebar) {
            console.warn('Sidebar not found, retrying in 500ms...');
            setTimeout(renderSidebar, 500);
            return;
        }

        const existingBtns = sidebar.querySelectorAll('.sidebar-btn');
        existingBtns.forEach(btn => btn.remove());

        currentUserRole = await getCurrentUserRole();
        window.currentUserRole = currentUserRole;
        console.log(`🎨 Rendering sidebar for role: ${currentUserRole}`);

        const visibleButtons = SIDEBAR_BUTTONS.filter(btn =>
            btn.allowedRoles.includes(currentUserRole)
        );

        console.log(`📋 Showing ${visibleButtons.length} buttons for role ${currentUserRole}`);

        visibleButtons.forEach(btn => {
            const button = document.createElement('button');
            button.setAttribute('data-section', btn.id);
            button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
            button.innerHTML = `<span>${btn.title}</span><i class="${btn.icon}"></i>`;
            button.onclick = () => {
                document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
                let sectionId = '';
                if (btn.id === 'enhancedmonitor') {
                    sectionId = 'enhancedMonitorSection';
                } else if (btn.id === 'revenuestats') {
                    sectionId = 'revenueStatsSection';
                } else if (btn.id === 'claimsreports') {
                    sectionId = 'claimsreportsSection';
                } else if (btn.id === 'rcmauthorization') {
                    sectionId = 'rcmAuthSection';
                } else if (btn.id === 'patientbilling') {
                    sectionId = 'patientBillingSection';
                } else {
                    sectionId = `${btn.id}Section`;
                }
                const section = document.getElementById(sectionId);
                if (section) {
                    section.classList.remove('hidden');
                    console.log(`Showing section: ${sectionId}`);
                    if (btn.id === 'rcmauthorization' && window.rcmLoadOrders) {
                        window.rcmLoadOrders();
                    }
                    if (btn.id === 'dashboard' && window.loadDashboard) {
                        window.loadDashboard();
                    }
                } else {
                    console.warn(`Section ${sectionId} not found`);
                }
                document.querySelectorAll('.sidebar-btn').forEach(sb => sb.classList.remove('bg-gray-100', 'font-bold'));
                button.classList.add('bg-gray-100', 'font-bold');
            };
            sidebar.appendChild(button);
        });

        sidebarRendered = true;
        console.log(`✅ Sidebar rendered with ${visibleButtons.length} buttons`);
    }

    window.refreshSidebar = async function() {
        console.log('🔄 Refreshing sidebar and clearing role cache...');
        cachedUserRole = null;
        cachedUserRoleTime = null;
        currentUserRole = null;
        await renderSidebar();
    };

    function ensureSectionExists(sectionId, sectionTitle, iconClass) {
        let section = document.getElementById(sectionId);

        if (!section) {
            const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
            if (!mainContainer) return false;

            section = document.createElement('div');
            section.id = sectionId;
            section.className = 'section hidden';
            section.innerHTML = `
                <div class="bg-white rounded-xl shadow p-6">
                    <div class="text-center py-8">
                        <div class="animate-pulse text-gray-400">جاري تحميل ${sectionTitle}...</div>
                    </div>
                </div>
            `;
            mainContainer.appendChild(section);
            console.log(`Created section: ${sectionId}`);
        }

        return true;
    }

    function initializeCharts() {
        ['revenueByDeptChart', 'topDeptsChart'].forEach(id => {
            if (window.chartInstances[id]) {
                try { window.chartInstances[id].destroy(); } catch(e) {}
                delete window.chartInstances[id];
            }
            try {
                const el = document.getElementById(id);
                if (el) { const ex = Chart.getChart(el); if (ex) ex.destroy(); }
            } catch(e) {}
        });
        console.log('✅ Loader chart cleanup done — main script will init revenue charts');
    }

    async function initializeModules() {
        console.log('🚀 Initializing modules...');

        try {
            loadCSS('modules/styles.css');
        } catch(e) {}

        const modules = [
            { name: 'dashboard',             file: 'modules/dashboard.js',              required: false },
            { name: 'enhancedMonitor',        file: 'modules/enhanced-monitor.js',       required: false },
            { name: 'monitor',               file: 'modules/monitor.js',                required: false },
            { name: 'reports',               file: 'modules/reports.js',                required: false },
            { name: 'purchasesEnhanced',     file: 'modules/purchases-enhanced.js',     required: false },
            { name: 'financialClaims',       file: 'modules/financial-claims.js',       required: false },
            { name: 'refunds',               file: 'modules/refunds.js',                required: false },
            { name: 'claimsReports',         file: 'modules/claims-reports.js',         required: false },
            { name: 'revenue',               file: 'modules/revenue.js',                required: false },
            { name: 'revenueStats',          file: 'modules/revenue-stats.js',          required: false },
            { name: 'archiveDecrees',        file: 'modules/archive-decrees.js',        required: false },
            { name: 'archiveClaims',         file: 'modules/archive-claims.js',         required: false },
            { name: 'userManagement',        file: 'modules/user-management.js',        required: false },
            { name: 'passwordChange',        file: 'modules/change-password.js',        required: false },
            { name: 'physicianPrescription', file: 'modules/physician-prescription.js', required: false },
            { name: 'rcmAuthorization',      file: 'modules/rcm-authorization.js',      required: false },
            { name: 'patientBilling',        file: 'modules/patient-billing.js',        required: false }
        ];

        const promises = modules.map(module =>
            loadScript(module.file, module.name).catch(error => console.warn(`Module ${module.name} failed`))
        );

        await Promise.all(promises);

        setTimeout(async () => {
            if (typeof window.enhancedMonitorReady !== 'undefined' && window.enhancedMonitorReady) {
                console.log('✅ Enhanced Monitor module is ready');
                ensureSectionExists('enhancedMonitorSection', 'متابعة القرارات المغلقة', 'ri-eye-line');
            } else {
                console.warn('⚠️ Enhanced Monitor module not ready');
            }

            if (typeof window.reportsModuleReady !== 'undefined' && window.reportsModuleReady) {
                ensureSectionExists('completedReportsSection', 'تقارير القرارات المنفذة', 'ri-file-list-line');
            }
            if (typeof window.financialClaimsReady !== 'undefined' && window.financialClaimsReady) {
                ensureSectionExists('claimsSection', 'المطالبات المالية', 'ri-file-copy-line');
            }
            if (typeof window.refundsModuleReady !== 'undefined' && window.refundsModuleReady) {
                ensureSectionExists('refundsSection', 'مرتجع صرف', 'ri-refund-line');
            }
            if (typeof window.claimsReportsReady !== 'undefined' && window.claimsReportsReady) {
                ensureSectionExists('claimsreportsSection', 'تقارير المطالبات', 'ri-bar-chart-2-line');
            }
            if (typeof window.revenueModuleReady !== 'undefined' && window.revenueModuleReady) {
                ensureSectionExists('revenueSection', 'الإيرادات اليومية', 'ri-money-dollar-circle-line');
            }
            if (typeof window.revenueStatsReady !== 'undefined' && window.revenueStatsReady) {
                console.log('✅ Revenue Statistics module is ready');
                ensureSectionExists('revenueStatsSection', '📈 تحليلات الإيرادات', 'ri-bar-chart-2-line');
            }
            if (typeof window.archiveDecreesReady !== 'undefined' && window.archiveDecreesReady) {
                ensureSectionExists('archiveDecreesSection', 'أرشيف القرارات المنفذة', 'ri-archive-line');
            }
            if (typeof window.archiveClaimsReady !== 'undefined' && window.archiveClaimsReady) {
                ensureSectionExists('archiveClaimsSection', 'أرشيف المطالبات المغلقة', 'ri-archive-line');
            }
            if (typeof window.userManagementReady !== 'undefined' && window.userManagementReady && currentUserRole === 'admin') {
                ensureSectionExists('userManagementSection', 'إدارة المستخدمين', 'ri-user-settings-line');
            }
            if (typeof window.passwordChangeReady !== 'undefined' && window.passwordChangeReady) {
                ensureSectionExists('changepasswordSection', 'تغيير كلمة المرور', 'ri-lock-password-line');
            }
            if (typeof window.physicianPrescriptionReady !== 'undefined' && window.physicianPrescriptionReady) {
                ensureSectionExists('prescriptionSection', 'وصفة طبية', 'ri-medicine-bottle-line');
            }
            if (typeof window.rcmAuthReady !== 'undefined' && window.rcmAuthReady) {
                console.log('✅ RCM Authorization module is ready');
                ensureSectionExists('rcmAuthSection', 'التفويض المالي للوصفات', 'ri-shield-check-line');
            }
            if (typeof window.patientBillingReady !== 'undefined' && window.patientBillingReady) {
                console.log('✅ Patient Billing module is ready');
                ensureSectionExists('patientBillingSection', 'فاتورة المريض النهائية', 'ri-bill-line');
            }

            await renderSidebar();

            if (document.getElementById('revenueByDeptChart')) {
                initializeCharts();
            }

            console.log('🎉 Module initialization complete');

            const sections = document.querySelectorAll('.section');
            console.log(`📋 Total sections in DOM: ${sections.length}`);
            sections.forEach(s => console.log(`   - ${s.id}`));

        }, 2000);
    }

    window.addEventListener('resize', function() {
        ['revenueByDeptChart', 'topDeptsChart'].forEach(id => {
            if (window.chartInstances[id]) window.chartInstances[id].resize();
        });
    });

    // ── Boot: expose for login() to call AFTER authentication ─────────────────
    // Do NOT auto-run on DOMContentLoaded — modules must wait for a valid token.
    window.initializeModules = initializeModules;
    console.log('✅ Loader ready — modules will load after login');

    window.getModuleStatus = function() {
        return loadedModules;
    };

    window.clearRoleCache = function() {
        console.log('🗑️ Clearing role cache');
        cachedUserRole = null;
        cachedUserRoleTime = null;
        currentUserRole = null;
        return 'Role cache cleared';
    };
})();