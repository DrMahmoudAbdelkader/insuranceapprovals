/**
 * Module Loader - Dynamically loads feature modules with RBAC
 * OPTIMIZED: Added caching for user role lookups (5-minute cache)
 */

(function() {
    console.log('🔧 Module Loader Initialized');
    
    const loadedModules = {
        enhancedMonitor: false,  // Replaced old monitor
        reports: false,
        purchasesEnhanced: false,
        financialClaims: false,
        refunds: false,
        claimsReports: false,
        revenue: false,
        revenueStats: false,  // NEW: Revenue Statistics module
        archiveDecrees: false,
        archiveClaims: false,
        permissions: false,
        userManagement: false,
        passwordChange: false
    };
    
    // Store chart instances
    window.chartInstances = window.chartInstances || {};
    
    // ============ ROLE CACHING ============
    let cachedUserRole = null;
    let cachedUserRoleTime = null;
    const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes
    
    // Define sidebar buttons with required roles
    const SIDEBAR_BUTTONS = [
        { id: 'dashboard', title: 'Dashboard', icon: 'ri-dashboard-line', allowedRoles: ['admin', 'manager', 'supervisor', 'staff', 'viewer'] },
        { id: 'patients', title: 'المرضى', icon: 'ri-user-line', allowedRoles: ['admin', 'manager', 'supervisor', 'staff', 'viewer'] },
        { id: 'approvals', title: 'اضافة موافقه جديده', icon: 'ri-file-copy-line', allowedRoles: ['admin', 'manager', 'supervisor', 'staff'] },
        { id: 'purchases', title: 'صرف جديد', icon: 'ri-shopping-cart-line', allowedRoles: ['admin', 'manager', 'supervisor', 'staff'] },
        { id: 'enhancedmonitor', title: 'متابعة القرارات المغلقة', icon: 'ri-eye-line', allowedRoles: ['admin', 'manager', 'supervisor', 'staff'] },
        { id: 'refunds', title: 'مرتجع صرف', icon: 'ri-refund-line', allowedRoles: ['admin', 'manager', 'supervisor', 'staff', 'user'] },
        { id: 'claims', title: 'المطالبات المالية', icon: 'ri-file-copy-line', allowedRoles: ['admin', 'manager', 'supervisor'] },
        { id: 'claimsreports', title: 'تقارير المطالبات', icon: 'ri-bar-chart-2-line', allowedRoles: ['admin', 'manager', 'supervisor'] },
        { id: 'revenue', title: 'الإيرادات اليومية', icon: 'ri-money-dollar-circle-line', allowedRoles: ['admin', 'manager', 'supervisor', 'staff'] },
        { id: 'revenuestats', title: '📈 تحليلات الإيرادات', icon: 'ri-bar-chart-2-line', allowedRoles: ['admin', 'manager', 'supervisor'] },
        { id: 'reports', title: 'تقارير الموافقات والصرف', icon: 'ri-bar-chart-line', allowedRoles: ['admin', 'manager', 'supervisor'] },
        { id: 'admin', title: 'اضافة وصف موافقه جديد', icon: 'ri-settings-line', allowedRoles: ['admin'] },
        { id: 'userManagement', title: 'إدارة المستخدمين', icon: 'ri-user-settings-line', allowedRoles: ['admin'] },
        { id: 'archiveDecrees', title: 'أرشيف القرارات المنفذة', icon: 'ri-archive-line', allowedRoles: ['admin', 'manager'] },
        { id: 'archiveClaims', title: 'أرشيف المطالبات المغلقة', icon: 'ri-archive-line', allowedRoles: ['admin', 'manager'] },
        { id: 'changepassword', title: 'تغيير كلمة المرور', icon: 'ri-lock-password-line', allowedRoles: ['admin', 'manager', 'supervisor', 'staff', 'viewer'] }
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
    
    // Get current user role from profiles table - OPTIMIZED with caching
    async function getCurrentUserRole() {
        // Check cache first
        if (cachedUserRole && cachedUserRoleTime && (Date.now() - cachedUserRoleTime < CACHE_DURATION)) {
            console.log('🔄 Using cached user role:', cachedUserRole);
            return cachedUserRole;
        }
        
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        // First try to get user ID from localStorage token (most reliable)
        let userId = null;
        const accessToken = localStorage.getItem('access_token');
        if (accessToken) {
            try {
                const payload = JSON.parse(atob(accessToken.split('.')[1]));
                userId = payload.sub || payload.user_id;
                console.log('User ID from token:', userId);
            } catch(e) {
                console.warn('Could not decode token:', e);
            }
        }
        
        // Fallback to window.currentUser
        if (!userId && window.currentUser && window.currentUser.user && window.currentUser.user.id) {
            userId = window.currentUser.user.id;
            console.log('User ID from currentUser:', userId);
        }
        
        if (!userId) {
            console.log('No user ID found, using default role: staff');
            cachedUserRole = 'staff';
            cachedUserRoleTime = Date.now();
            return 'staff';
        }
        
        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=role&id=eq.${userId}`,
                { headers: headers }
            );
            if (response.data && response.data.length > 0) {
                const role = response.data[0].role;
                console.log(`✅ User role detected: ${role}`);
                // Cache the result
                cachedUserRole = role;
                cachedUserRoleTime = Date.now();
                return role;
            } else {
                console.log('No profile found for user, using staff');
                cachedUserRole = 'staff';
                cachedUserRoleTime = Date.now();
                return 'staff';
            }
        } catch(e) {
            console.error('Error getting user role:', e);
            cachedUserRole = 'staff';
            cachedUserRoleTime = Date.now();
            return 'staff';
        }
    }
    
    // Function to clear role cache (call after login/logout/role change)
    window.clearRoleCache = function() {
        console.log('🔄 Clearing role cache');
        cachedUserRole = null;
        cachedUserRoleTime = null;
    };
    
    // Render sidebar based on user role
    async function renderSidebar() {
        const sidebar = findSidebarContainer();
        if (!sidebar) {
            console.warn('Sidebar not found, retrying in 500ms...');
            setTimeout(renderSidebar, 500);
            return;
        }
        
        // Clear existing sidebar buttons
        const existingBtns = sidebar.querySelectorAll('.sidebar-btn');
        existingBtns.forEach(btn => btn.remove());
        
        // Get current user role (uses cache if available)
        currentUserRole = await getCurrentUserRole();
        console.log(`🎨 Rendering sidebar for role: ${currentUserRole}`);
        
        // Filter buttons based on role
        const visibleButtons = SIDEBAR_BUTTONS.filter(btn => 
            btn.allowedRoles.includes(currentUserRole)
        );
        
        console.log(`📋 Showing ${visibleButtons.length} buttons for role ${currentUserRole}`);
        
        // Create buttons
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
                } else {
                    sectionId = `${btn.id}Section`;
                }
                const section = document.getElementById(sectionId);
                if (section) {
                    section.classList.remove('hidden');
                    console.log(`Showing section: ${sectionId}`);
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
    
    // Expose function to refresh sidebar (call after login)
    window.refreshSidebar = async function() {
        console.log('🔄 Refreshing sidebar...');
        // Clear cache when refreshing sidebar (user may have new role)
        window.clearRoleCache();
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
        const canvasElement = document.getElementById('approvalsChart');
        if (!canvasElement) return;
        
        // Destroy existing chart if exists
        if (window.chartInstances.approvalsChart) {
            try {
                window.chartInstances.approvalsChart.destroy();
            } catch(e) {}
            delete window.chartInstances.approvalsChart;
        }
        
        try {
            const ctx = canvasElement.getContext('2d');
            window.chartInstances.approvalsChart = new Chart(ctx, {
                type: 'line',
                data: {
                    labels: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو'],
                    datasets: [{
                        label: 'عدد الموافقات',
                        data: [12, 19, 3, 5, 2, 3],
                        borderColor: 'rgb(99, 102, 241)',
                        backgroundColor: 'rgba(99, 102, 241, 0.1)',
                        tension: 0.4,
                        fill: true
                    }]
                },
                options: { responsive: true, maintainAspectRatio: true }
            });
            console.log('✅ Chart initialized');
        } catch(e) {
            console.warn('Chart initialization failed:', e);
        }
    }
    
    async function initializeModules() {
        console.log('🚀 Initializing modules...');
        
        try {
            loadCSS('modules/styles.css');
        } catch(e) {}
        
        // Define modules - Enhanced Monitor replaces old monitor.js
        const modules = [
            { name: 'enhancedMonitor', file: 'modules/enhanced-monitor.js', required: false },
            { name: 'reports', file: 'modules/reports.js', required: false },
            { name: 'purchasesEnhanced', file: 'modules/purchases-enhanced.js', required: false },
            { name: 'financialClaims', file: 'modules/financial-claims.js', required: false },
            { name: 'refunds', file: 'modules/refunds.js', required: false },
            { name: 'claimsReports', file: 'modules/claims-reports.js', required: false },
            { name: 'revenue', file: 'modules/revenue.js', required: false },
            { name: 'revenueStats', file: 'modules/revenue-stats.js', required: false },  // NEW
            { name: 'archiveDecrees', file: 'modules/archive-decrees.js', required: false },
            { name: 'archiveClaims', file: 'modules/archive-claims.js', required: false },
            { name: 'userManagement', file: 'modules/user-management.js', required: false },
            { name: 'passwordChange', file: 'modules/change-password.js', required: false }
        ];
        
        const promises = modules.map(module => 
            loadScript(module.file, module.name).catch(error => console.warn(`Module ${module.name} failed`))
        );
        
        await Promise.all(promises);
        
        setTimeout(async () => {
            // Create all sections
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
                ensureSectionExists('claimsReportsSection', 'تقارير المطالبات', 'ri-bar-chart-2-line');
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
            if (typeof window.userManagementReady !== 'undefined' && window.userManagementReady) {
                ensureSectionExists('userManagementSection', 'إدارة المستخدمين', 'ri-user-settings-line');
            }
            if (typeof window.passwordChangeReady !== 'undefined' && window.passwordChangeReady) {
                ensureSectionExists('changepasswordSection', 'تغيير كلمة المرور', 'ri-lock-password-line');
            }
            
            // Don't render sidebar immediately - wait for user to login
            // The sidebar will be rendered by the login function after successful login
            
            if (document.getElementById('approvalsChart')) {
                initializeCharts();
            }
            
            console.log('🎉 Module initialization complete');
            
            // Log all created sections for debugging
            const sections = document.querySelectorAll('.section');
            console.log(`📋 Total sections in DOM: ${sections.length}`);
            sections.forEach(s => console.log(`   - ${s.id}`));
            
        }, 2000);
    }
    
    window.addEventListener('resize', function() {
        if (window.chartInstances.approvalsChart) {
            window.chartInstances.approvalsChart.resize();
        }
    });
    
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initializeModules);
    } else {
        initializeModules();
    }
    
    window.getModuleStatus = function() {
        return loadedModules;
    };
})();