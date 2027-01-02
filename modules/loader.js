/**
 * Module Loader — v5 Professional Navigation
 *
 * Navigation design:
 *   • Light white sidebar, no dark theme
 *   • 7 colour-coded collapsible groups (accordion), grouped by actual
 *     module purpose rather than by page-creation order
 *   • Toggle button injected into top nav bar — always visible
 *   • 18px icons, 13.5px item text, comfortable 40px item rows
 *   • Collapsed = 68px icon-only mode with hover tooltips
 *
 * RBAC roles:
 *   admin, manager, supervisor, staff, rcm_authorizer, viewer, dept_viewer
 *
 * v5.1 PATCH NOTES
 *   - navigateTo() now follows the router.js v2 contract: returns false when nothing was rendered (access refused),
 *     the id it actually showed when it redirected, otherwise the id. The URL hash can no longer drift to a module
 *     the user is not allowed to see. Without access-control.js it now enforces allowedRoles itself
 *     (a typed #hash used to bypass the role list in that fallback mode).
 *   - Role lookup fails CLOSED: a failed profile fetch used to hand out 'staff'; it now yields 'user' (minimal) and is
 *     not cached.
 *   - Sidebar: user name / titles are HTML-escaped (full_name is user data), retry loops are bounded (a user with zero
 *     visible modules used to re-fetch their profile every 500 ms forever), concurrent renders are serialised.
 *   - window._rcmResetSession() drops role/grant caches (call on logout / user switch).
 *
 * v5.2 PATCH NOTES (activity log)
 *   - New OWNER-ONLY tab "activitymonitor" (modules/activity-monitor.js) in its own sidebar group. Visibility and
 *     navigation are decided ONLY by _isOwner(); roles / AccessControl grants cannot widen it. The database
 *     (activity_overview RPC + RLS) enforces the same rule.
 *   - navigateTo() reports module opens and refused attempts to modules/activity-tracker.js (user_activity_log).
 */

(function () {
    'use strict';

    /* ─── Loaded-module registry ────────────────────────────────────────────── */
    const loadedModules = {
        enhancedMonitor: false, dashboard: false, monitor: false, reports: false,
        purchasesEnhanced: false, financialClaims: false, refunds: false, submittedBills: false, hiBundleBuilder: false,
        claimsReports: false, revenue: false, revenueStats: false,
        archiveDecrees: false, archiveClaims: false, permissions: false,
        userManagement: false, passwordChange: false, physicianPrescription: false, prescriptionImport: false,
        rcmAuthorization: false, patientBilling: false, icuBill: false,
        icuRevenueCycle: false,
        bmtRevenueCycle: false,
        orBill: false,
        prescribingDashboard: false,
        prescribingPptxExport: false,
        mrCodeImporter: false,
        decreeRenewal: false,
        decreeRequestEntry: false,
        decreeRenewalPatientTracker: false,
        needsReview: false,
        patientsDataCleanup: false,
        deptNormalization: false,
        admissions: false,
        pharmacyMapping: false,
        pharmacyDispensing: false,
        labelPrinting: false,
        dispensingReconciliation: false,
        dataIngest: false,
        leakageMonitor: false,
        hisMonthlyAudit: false,
        revenueCycleClosing: false,
        claimsAudit: false,
        decreeValueLeft: false,
        decreeDailyScan: false,
        decreeOpenTracker: false,
        decreeStatusTracking: false,
        decreeTopup: false,
        hioReview: false,
        refusedRepricing: false,
        pendingBillingRecon: false,
        sfIntegrity: false,
        pipelineHealth: false,
        pharmacyAudit: false,
        smcLive: false,
        patientFiles: false,
        accessControl: false,
        caseManagement: false,
        caseManagementAnalytics: false,
        hiPatientInsuranceData: false,
        insuranceApprovals: false,
        approvalsImport: false,
        hiStatistics: false,
        activityMonitor: false,
        treasuryMatching: false,
    };

    window.chartInstances = window.chartInstances || {};

    /* ─── Inject all CSS up-front ───────────────────────────────────────────── */
    (function injectStyles() {
        if (document.getElementById('_rcmNav5')) return;
        const s = document.createElement('style');
        s.id = '_rcmNav5';
        s.textContent = `
/* ── Layout: single scrollbar ───────────────────────────────────────── */
html, body { overflow: hidden !important; height: 100% !important; }
.flex-1.p-6.bg-gray-50.min-h-screen {
    min-height: unset !important;
    height: calc(100vh - 64px);
    overflow-y: auto !important;
    overflow-x: hidden !important;
}
.section { overflow-x: hidden; max-width: 100%; }

/* ── Sidebar shell ───────────────────────────────────────────────────── */
.rcm-sidebar {
    width: 270px;
    min-width: 270px;
    max-width: 270px;
    background: #ffffff;
    border-left: 1px solid #e5e7eb;
    height: calc(100vh - 64px);
    position: sticky;
    top: 64px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    flex-shrink: 0;
    transition: width .28s cubic-bezier(.4,0,.2,1),
                min-width .28s cubic-bezier(.4,0,.2,1),
                max-width .28s cubic-bezier(.4,0,.2,1);
    box-shadow: -3px 0 14px rgba(0,0,0,0.06);
    z-index: 10;
}
.rcm-sidebar.collapsed {
    width: 68px;
    min-width: 68px;
    max-width: 68px;
}

/* ── User card ───────────────────────────────────────────────────────── */
.rcm-user-card {
    padding: 13px 14px 11px;
    border-bottom: 1px solid #f0f0f4;
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
    background: #fafbff;
}
.rcm-avatar {
    width: 36px; height: 36px; border-radius: 50%;
    background: linear-gradient(135deg, #4f46e5, #6366f1);
    display: flex; align-items: center; justify-content: center;
    font-size: 15px; font-weight: 700; color: #fff;
    flex-shrink: 0;
    letter-spacing: 0;
}
.rcm-user-info { flex: 1; overflow: hidden; }
.rcm-user-name {
    font-size: 13px; font-weight: 700; color: #1e293b;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.rcm-user-role {
    font-size: 11px; color: #64748b; margin-top: 1px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* ── Scroll area ─────────────────────────────────────────────────────── */
.rcm-scroll {
    flex: 1; overflow-y: auto; overflow-x: hidden;
    padding: 6px 0 20px;
    scrollbar-width: thin;
    scrollbar-color: #e2e8f0 transparent;
}
.rcm-scroll::-webkit-scrollbar { width: 4px; }
.rcm-scroll::-webkit-scrollbar-thumb { background: #e2e8f0; border-radius: 2px; }

/* ── Group ───────────────────────────────────────────────────────────── */
.rcm-group { margin: 0; }

/* ── Group header ────────────────────────────────────────────────────── */
.rcm-group-header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 12px;
    height: 40px;
    cursor: pointer;
    user-select: none;
    transition: background .15s;
    border-right: 3px solid transparent;
    margin: 4px 0 0;
}
.rcm-group-header:hover { background: #f8fafc; }

/* Per-group accent colours */
.rcm-group[data-g="overview_group"] .rcm-group-header { border-right-color: #2563eb; }
.rcm-group[data-g="patients_care"] .rcm-group-header { border-right-color: #4f46e5; }
.rcm-group[data-g="revenue_group"] .rcm-group-header { border-right-color: #059669; }
.rcm-group[data-g="claims_group"]  .rcm-group-header { border-right-color: #d97706; }
.rcm-group[data-g="uhia_group"]    .rcm-group-header { border-right-color: #059669; }
.rcm-group[data-g="decrees_group"] .rcm-group-header { border-right-color: #7c3aed; }
.rcm-group[data-g="smc_group"] .rcm-group-header { border-right-color: #0f766e; }
.rcm-group[data-g="pharmacy_group"] .rcm-group-header { border-right-color: #0d9488; }
.rcm-group[data-g="archive_group"] .rcm-group-header { border-right-color: #475569; }
.rcm-group[data-g="settings_group"].rcm-group-header,
.rcm-group[data-g="settings_group"] .rcm-group-header { border-right-color: #db2777; }
.rcm-group[data-g="case_management_group"] .rcm-group-header { border-right-color: #dc2626; }
.rcm-group[data-g="owner_audit_group"] .rcm-group-header { border-right-color: #0e7490; }
.rcm-group[data-g="audit_pages"] .rcm-group-header { border-right-color: #e11d48; }

.rcm-group-icon {
    font-size: 18px;
    flex-shrink: 0;
    width: 22px;
    text-align: center;
}
.rcm-group[data-g="overview_group"] .rcm-group-icon { color: #2563eb; }
.rcm-group[data-g="patients_care"] .rcm-group-icon { color: #4f46e5; }
.rcm-group[data-g="revenue_group"] .rcm-group-icon { color: #059669; }
.rcm-group[data-g="claims_group"]  .rcm-group-icon { color: #d97706; }
.rcm-group[data-g="uhia_group"]    .rcm-group-icon { color: #059669; }
.rcm-group[data-g="decrees_group"] .rcm-group-icon { color: #7c3aed; }
.rcm-group[data-g="pharmacy_group"] .rcm-group-icon { color: #0d9488; }
.rcm-group[data-g="archive_group"] .rcm-group-icon { color: #475569; }
.rcm-group[data-g="settings_group"] .rcm-group-icon { color: #db2777; }
.rcm-group[data-g="case_management_group"] .rcm-group-icon { color: #dc2626; }
.rcm-group[data-g="owner_audit_group"] .rcm-group-icon { color: #0e7490; }
.rcm-group[data-g="audit_pages"] .rcm-group-icon { color: #e11d48; }

.rcm-group-label {
    flex: 1;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: .05em;
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
}
.rcm-group[data-g="overview_group"] .rcm-group-label { color: #2563eb; }
.rcm-group[data-g="patients_care"] .rcm-group-label { color: #4f46e5; }
.rcm-group[data-g="revenue_group"] .rcm-group-label { color: #059669; }
.rcm-group[data-g="claims_group"]  .rcm-group-label { color: #d97706; }
.rcm-group[data-g="uhia_group"]    .rcm-group-label { color: #059669; }
.rcm-group[data-g="decrees_group"] .rcm-group-label { color: #7c3aed; }
.rcm-group[data-g="pharmacy_group"] .rcm-group-label { color: #0d9488; }
.rcm-group[data-g="archive_group"] .rcm-group-label { color: #475569; }
.rcm-group[data-g="settings_group"] .rcm-group-label { color: #db2777; }
.rcm-group[data-g="case_management_group"] .rcm-group-label { color: #dc2626; }
.rcm-group[data-g="owner_audit_group"] .rcm-group-label { color: #0e7490; }
.rcm-group[data-g="audit_pages"] .rcm-group-label { color: #e11d48; }

.rcm-chevron {
    font-size: 16px;
    color: #94a3b8;
    transition: transform .22s cubic-bezier(.4,0,.2,1);
    flex-shrink: 0;
}
.rcm-group.open > .rcm-group-header .rcm-chevron { transform: rotate(-90deg); }

/* ── Group body ──────────────────────────────────────────────────────── */
.rcm-group-body {
    overflow: hidden;
    max-height: 0;
    transition: max-height .28s cubic-bezier(.4,0,.2,1);
}
.rcm-group.open .rcm-group-body { max-height: 700px; }

/* ── Nav items ───────────────────────────────────────────────────────── */
.rcm-item {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 0 14px 0 8px;
    height: 40px;
    cursor: pointer;
    border: none;
    background: none;
    width: 100%;
    text-align: right;
    font-family: inherit;
    font-size: 13px;
    color: #374151;
    transition: background .13s, color .13s;
    border-right: 3px solid transparent;
    position: relative;
    white-space: nowrap;
}
.rcm-item:hover { background: #f1f5f9; color: #0f172a; }

/* Active item inherits group accent colour */
.rcm-group[data-g="overview_group"] .rcm-item.active { background:#dbeafe; color:#1d4ed8; border-right-color:#2563eb; font-weight:600; }
.rcm-group[data-g="patients_care"] .rcm-item.active { background:#ede9fe; color:#4f46e5; border-right-color:#4f46e5; font-weight:600; }
.rcm-group[data-g="revenue_group"] .rcm-item.active  { background:#d1fae5; color:#065f46; border-right-color:#059669; font-weight:600; }
.rcm-group[data-g="claims_group"]  .rcm-item.active  { background:#fef3c7; color:#92400e; border-right-color:#d97706; font-weight:600; }
.rcm-group[data-g="uhia_group"]    .rcm-item.active  { background:#d1fae5; color:#065f46; border-right-color:#059669; font-weight:600; }
.rcm-group[data-g="decrees_group"] .rcm-item.active  { background:#ede9fe; color:#6d28d9; border-right-color:#7c3aed; font-weight:600; }
.rcm-group[data-g="pharmacy_group"] .rcm-item.active  { background:#ccfbf1; color:#0f766e; border-right-color:#0d9488; font-weight:600; }
.rcm-group[data-g="archive_group"] .rcm-item.active  { background:#f1f5f9; color:#1e293b; border-right-color:#475569; font-weight:600; }
.rcm-group[data-g="settings_group"] .rcm-item.active { background:#fce7f3; color:#9d174d; border-right-color:#db2777; font-weight:600; }
.rcm-group[data-g="case_management_group"] .rcm-item.active { background:#fee2e2; color:#991b1b; border-right-color:#dc2626; font-weight:600; }
.rcm-group[data-g="owner_audit_group"] .rcm-item.active { background:#cffafe; color:#155e75; border-right-color:#0e7490; font-weight:600; }
.rcm-group[data-g="audit_pages"] .rcm-item.active { background:#ffe4e6; color:#9f1239; border-right-color:#e11d48; font-weight:600; }

.rcm-item-icon {
    font-size: 18px;
    flex-shrink: 0;
    width: 22px;
    text-align: center;
    color: #6b7280;
    transition: color .13s;
}
.rcm-item:hover .rcm-item-icon,
.rcm-item.active .rcm-item-icon { color: inherit; }

.rcm-item-label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: right;
}

/* ── Divider ─────────────────────────────────────────────────────────── */
.rcm-divider {
    height: 1px;
    background: #f0f0f4;
    margin: 6px 12px 2px;
}

/* ── Collapsed sidebar overrides ─────────────────────────────────────── */
.rcm-sidebar.collapsed .rcm-group-label,
.rcm-sidebar.collapsed .rcm-chevron,
.rcm-sidebar.collapsed .rcm-item-label,
.rcm-sidebar.collapsed .rcm-user-info { display: none; }

.rcm-sidebar.collapsed .rcm-group-header {
    justify-content: center;
    padding: 0;
    height: 40px;
    border-right: none;
}
.rcm-sidebar.collapsed .rcm-group-body { max-height: 700px !important; }
.rcm-sidebar.collapsed .rcm-item {
    justify-content: center;
    padding: 0;
    height: 40px;
    border-right: none;
}
.rcm-sidebar.collapsed .rcm-user-card {
    justify-content: center;
    padding: 10px 0;
}
.rcm-sidebar.collapsed .rcm-divider { display: none; }

/* Tooltip on collapsed icons */
.rcm-sidebar.collapsed .rcm-item:hover::after {
    content: attr(data-tip);
    position: absolute;
    right: 72px;
    top: 50%;
    transform: translateY(-50%);
    background: #1e293b;
    color: #f8fafc;
    padding: 5px 10px;
    border-radius: 6px;
    font-size: 12px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 200;
    box-shadow: 0 4px 12px rgba(0,0,0,0.2);
}

/* ── Toggle button (injected into top nav) ───────────────────────────── */
#rcmNavToggle {
    background: none;
    border: 1px solid #e5e7eb;
    border-radius: 8px;
    cursor: pointer;
    padding: 6px 8px;
    color: #374151;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-family: inherit;
    transition: background .15s, border-color .15s;
    margin-left: 8px;
}
#rcmNavToggle:hover { background: #f1f5f9; border-color: #c7d2fe; color: #4f46e5; }
#rcmNavToggle i { font-size: 20px; }
        `;
        (document.head || document.documentElement).appendChild(s);
    })();

    /* ─── App-owner lock (User Management is visible to this one account only) ─── */
    const OWNER_USER_ID = '9b8fa9a6-0567-4a93-8e21-d0f8bc098394'; // same id as shared-utils.js / the SQL trigger
    function _isOwner() {
        try {
            const part = (localStorage.getItem('access_token') || '').split('.')[1] || '';
            const p = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
            if ((p.sub || p.user_id) === OWNER_USER_ID) return true;
        } catch (_) {}
        return window.currentUser?.user?.id === OWNER_USER_ID;
    }

    /* Activity log hooks (modules/activity-tracker.js). Never allowed to break navigation. */
    function _trackDenied(id) { try { window.ActivityTracker && window.ActivityTracker.denied(id); } catch (_) {} }
    function _trackOpen(id)   { try { window.ActivityTracker && window.ActivityTracker.moduleOpen(id); } catch (_) {} }

    const _esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    /* ─── Role cache ────────────────────────────────────────────────────────── */
    let cachedUserRole = null;
    let cachedUserRoleTime = null;
    const ROLE_CACHE_MS = 5 * 60 * 1000;
    let currentUserRole = null;

    /* ─── Sidebar button registry (RBAC) ────────────────────────────────────── */
    const SIDEBAR_BUTTONS = [
        { id: 'dashboard',        title: 'Dashboard',                        icon: 'ri-dashboard-line',           allowedRoles: ['admin','manager','supervisor'] },
        { id: 'patients',         title: 'المرضى',                           icon: 'ri-user-line',                allowedRoles: ['admin','manager','supervisor','staff','viewer','rcm_authorizer'] },
        { id: 'approvals',        title: 'إضافة موافقة جديدة',              icon: 'ri-file-copy-line',           allowedRoles: ['admin','manager','staff','rcm_authorizer'] },
        // Bulk import of the insurer's approvals export — ADMIN ONLY (regular users no longer create approvals by hand once the manual button is closed).
        { id: 'approvalsimport',  title: 'استيراد الموافقات (Excel)',        icon: 'ri-file-upload-line',         allowedRoles: ['admin'] },
        { id: 'purchases',        title: 'صرف جديد',                         icon: 'ri-shopping-cart-line',       allowedRoles: ['admin','manager','staff','rcm_authorizer'] },
        { id: 'enhancedmonitor',  title: 'متابعة القرارات المغلقة',         icon: 'ri-eye-line',                 allowedRoles: ['admin','manager','supervisor','staff','rcm_authorizer'] },
        { id: 'submittedbills',   title: 'سجل الفواتير المُسجَّلة',          icon: 'ri-list-check-2',            allowedRoles: ['admin','manager','staff','rcm_authorizer'] },
        // Bundle builder: grant-only (allowedRoles empty → fails closed). Tick it per user in إدارة المستخدمين.
        { id: 'hibundles',        title: 'تكوين الحِزم من فاتورة',            icon: 'ri-stack-line',               allowedRoles: [] },
        { id: 'refunds',          title: 'مرتجع صرف',                        icon: 'ri-refund-line',              allowedRoles: ['admin','manager','staff','user','rcm_authorizer'] },
        { id: 'claims',           title: 'المطالبات المالية',                icon: 'ri-file-copy-line',           allowedRoles: ['admin','manager'] },
        { id: 'claimsreports',    title: 'تقارير المطالبات',                 icon: 'ri-bar-chart-2-line',         allowedRoles: ['admin','manager'] },
        // UHIA «التأمين الصحي الشامل» — separate tables (uhia_*), see uhia_schema.sql. Same roles as the matching HI screens; per-user grants still apply.
        { id: 'uhiaapprovals',    title: 'موافقات التأمين الشامل',           icon: 'ri-file-list-3-line',         allowedRoles: ['admin','manager','staff','rcm_authorizer'] },
        { id: 'uhiadispensing',   title: 'صرف جديد — التأمين الشامل',        icon: 'ri-shopping-cart-2-line',     allowedRoles: ['admin','manager','staff','rcm_authorizer'] },
        { id: 'uhiareports',      title: 'التقارير الطبية — التأمين الشامل', icon: 'ri-file-text-line',           allowedRoles: ['admin','manager','staff','rcm_authorizer'] },
        { id: 'histats',          title: 'إحصائيات التأمين الصحي',           icon: 'ri-pie-chart-2-line',         allowedRoles: ['admin','manager'] },
        { id: 'revenue',          title: 'الإيرادات اليومية',                icon: 'ri-money-dollar-circle-line', allowedRoles: ['admin','manager','supervisor','staff','viewer','dept_viewer','rcm_authorizer'] },
        { id: 'treasurypayslips', title: 'إيصالات الخزينة',                  icon: 'ri-receipt-line',             allowedRoles: ['admin','manager','supervisor','staff','viewer','dept_viewer','rcm_authorizer'] },
        { id: 'revenuestats',     title: 'تحليلات الإيرادات',                icon: 'ri-bar-chart-2-line',         allowedRoles: ['admin','manager','viewer','dept_viewer'] },
        // Revenue audit: grant-only (empty allowedRoles fails closed).
        { id: 'revenueauditentry', title: 'تدقيق الإيرادات — إدخال',          icon: 'ri-file-edit-line',           allowedRoles: [] },
        { id: 'revenuereconcile',  title: 'تدقيق الإيرادات — المطابقة',       icon: 'ri-scales-3-line',            allowedRoles: [] },
        { id: 'icurevenuecycle',  title: 'ICU Audit',    icon: 'ri-exchange-funds-line',      allowedRoles: ['admin','manager','supervisor'] },
        { id: 'bmtrevenuecycle',  title: 'BMT Audit', icon: 'ri-heart-pulse-line',         allowedRoles: ['admin','manager','supervisor'] },
        { id: 'revenuecycleledger', title: 'Monthly Revenue vs Billing',  icon: 'ri-file-chart-line',          allowedRoles: ['admin','manager'] },
        { id: 'claimsaudit',      title: 'Claims ⇄ Revenue Audit',      icon: 'ri-scales-3-line',            allowedRoles: ['admin','manager'] },
        { id: 'patientBalances',  title: 'Patient Balances Across Depts',           icon: 'ri-user-heart-line',          allowedRoles: ['admin','manager','supervisor'] },
        // Treasury slips ⇄ revenue entries matching + manual settlement (modules/treasury-matching.js). Its totals feed the dashboard treasury view.
        { id: 'treasurymatching', title: 'Treasury ⇄ Revenue Matching',            icon: 'ri-links-line',               allowedRoles: ['admin','manager'] },
        { id: 'reports',          title: 'تقارير الموافقات والصرف',          icon: 'ri-bar-chart-line',           allowedRoles: ['admin','manager'] },
        { id: 'archiveDecrees',   title: 'أرشيف القرارات المنفذة',           icon: 'ri-archive-line',             allowedRoles: ['admin','manager'] },
        { id: 'archiveClaims',    title: 'أرشيف المطالبات المغلقة',          icon: 'ri-archive-line',             allowedRoles: ['admin','manager'] },
        // RETIRED: «إضافة وصف موافقة جديد» now lives inside the new-approval modal (hi-approvals-entry.js).
        // { id: 'admin',            title: 'إضافة وصف موافقة جديد',           icon: 'ri-settings-line',            allowedRoles: ['admin','manager','staff','rcm_authorizer'] },
        // Owner-only: role list is wide on purpose, visibility is decided by _isOwner() (not by role).
        { id: 'userManagement',   title: 'إدارة المستخدمين',                 icon: 'ri-user-settings-line',       allowedRoles: ['admin','manager','supervisor','staff','user','viewer','dept_viewer','rcm_authorizer'] },
        { id: 'changepassword',   title: 'تغيير كلمة المرور',                icon: 'ri-lock-password-line',       allowedRoles: ['admin','manager','supervisor','staff','viewer','dept_viewer','rcm_authorizer'] },
        { id: 'prescription',     title: 'وصفة طبية',                        icon: 'ri-medicine-bottle-line',     allowedRoles: ['admin','manager','supervisor','staff'] },
        { id: 'rcmauthorization', title: 'التفويض المالي للوصفات',           icon: 'ri-shield-check-line',        allowedRoles: ['admin','manager','supervisor','rcm_authorizer','staff','viewer','dept_viewer'] },
        { id: 'patientbilling',   title: 'فاتورة المريض النهائية',           icon: 'ri-bill-line',                allowedRoles: ['admin','manager','supervisor'] },
        { id: 'icubill',          title: 'فاتورة العناية المركزة',           icon: 'ri-file-paper-2-line',        allowedRoles: ['admin','manager','supervisor','staff'] },
                { id: 'admissions',       title: 'تسجيل حالات الدخول والخروج',       icon: 'ri-hotel-bed-line',          allowedRoles: ['admin','manager','supervisor','staff'] },
        { id: 'economyadmissions', title: 'تسجيل مرضى القسم الاقتصادي',     icon: 'ri-community-line',            allowedRoles: ['admin','manager','supervisor','staff'] },

        { id: 'orbill',           title: 'فاتورة غرفة العمليات',             icon: 'ri-surgical-mask-line',       allowedRoles: ['admin','manager','supervisor','staff'] },
        { id: 'prescribingdashboard', title: 'Prescriptions-Tracker-Dashboard',        icon: 'ri-flask-line',               allowedRoles: ['admin','manager','supervisor','staff','viewer','dept_viewer'] },
        { id: 'mrcodeimporter',   title: 'ربط الأكواد الطبية بالأرقام القومية', icon: 'ri-link',                allowedRoles: ['admin'] },
        { id: 'decreerenewal',    title: 'تجديد القرارات العلاجية',          icon: 'ri-refresh-line',             allowedRoles: ['admin','manager','supervisor','staff','rcm_authorizer'] },
        { id: 'decreerequestentry', title: 'تسجيل طلبات القرارات',            icon: 'ri-file-list-3-line',          allowedRoles: ['admin','manager','staff','rcm_authorizer'] },
        { id: 'decreerenewaltracker', title: 'متابعة مرضى تجديد القرارات', icon: 'ri-user-search-line', allowedRoles: ['admin'] },
        { id: 'smcsubmissions',   title: 'إرسال طلبات SMC',                  icon: 'ri-send-plane-line',          allowedRoles: ['admin'] },
        { id: 'needsreview',      title: 'مراجعة الأدوية والقرارات',          icon: 'ri-alert-line',               allowedRoles: ['admin','manager','rcm_authorizer'] },
        { id: 'patientscleanup',  title: 'تصحيح بيانات المرضى',              icon: 'ri-shield-check-line',        allowedRoles: ['admin'] },
        { id: 'pharmacymapping',   title: 'ربط أكواد الصيدلية',            icon: 'ri-link',            allowedRoles: ['admin'] },
        { id: 'pharmacydispensing', title: 'رفع صرف الصيدلية',              icon: 'ri-capsule-line',    allowedRoles: ['admin','manager'] },
        // Medication label printing (ex-standalone "Pharmacy Label Printing" app). Module: modules/label-printing.js.
        // Drug/protocol editing is admin/manager only — enforced by the database (lbl_is_manager), not just by this list.
        { id: 'labelprinting',     title: 'طباعة ملصقات الأدوية',          icon: 'ri-price-tag-3-line', allowedRoles: ['admin','manager','supervisor','staff'] },
        { id: 'dispensingreconciliation', title: 'تسوية الصرف الثلاثية',   icon: 'ri-scales-3-line',   allowedRoles: ['admin','manager'] },
        { id: 'dataingest',        title: 'Leakage · Data Upload (Lab · RIS · Pharmacy)', icon: 'ri-upload-cloud-2-line', allowedRoles: ['admin','manager'] },
        { id: 'leakagemonitor',    title: 'Leakage · Monitor', icon: 'ri-shield-flash-line', allowedRoles: ['admin','manager'] },
        { id: 'hisaudit',         title: 'HIS Item-Code & UOM Audit',              icon: 'ri-search-eye-line', allowedRoles: ['admin','manager'] },
        { id: 'decreevalueleft', title: 'القيمة المتبقية بقرارات المريض', icon: 'ri-wallet-3-line', allowedRoles: ['admin','manager','supervisor','staff','rcm_authorizer'] },
        { id: 'decreedailyscan', title: 'متابعة حجز المرضي بالداي كير', icon: 'ri-calendar-check-line', allowedRoles: ['admin','manager','supervisor','staff','rcm_authorizer'] },
        { id: 'decreeopentracker', title: 'متابعة فتح القرارات المعلقة', icon: 'ri-door-open-line', allowedRoles: ['admin','manager','supervisor','staff','rcm_authorizer'] },
        // Owner-only for now: visibility comes from AccessControl grants (owner always; others only if you tick it
        // in إدارة المستخدمين). allowedRoles is deliberately empty so a failed access-control.js load fails CLOSED.
        { id: 'decreestatustracking', title: 'متابعة حالة الطلبات (SMC)', icon: 'ri-radar-line', allowedRoles: [] },
        // Owner-only like the status tracker (AccessControl grants widen it); allowedRoles [] fails CLOSED.
        { id: 'decreetopup', title: 'متابعة الخطابات الإداريه', icon: 'ri-refresh-line', allowedRoles: [] },
        // Pending-billing reconciler: grant-only (allowedRoles [] fails closed). Tick it per user in إدارة المستخدمين, then tick its features (apply / mapitems / runnow).
        { id: 'pendingbillingrecon', title: 'مطابقة الخدمات المعلقة مع الفواتير', icon: 'ri-git-merge-line', allowedRoles: [] },
{ id: 'hioreview', title: 'مراجعة وإرسال فواتير الهيئة', icon: 'ri-send-plane-line', allowedRoles: [] },
        { id: 'rbrm', title: 'SMC Refused Bills Tracing', icon: 'ri-price-tag-3-line', allowedRoles: [] },
        { id: 'hiosubmit', title: 'رفع المطالبات لموقع التأمين الصحي', icon: 'ri-upload-cloud-line', allowedRoles: [] },
        { id: 'hiosubmitted', title: 'المطالبات المرسلة (توثيق وإحصاءات)', icon: 'ri-bar-chart-box-line', allowedRoles: [] },
        { id: 'sfintegrity', title: 'SF DATA INTEGRITY CHECK', icon: 'ri-shield-check-line', allowedRoles: [] },   // owner-granted only (fail-closed)
        { id: 'pipelinehealth', title: 'SMC-RUNS MONITOR', icon: 'ri-heart-pulse-line', allowedRoles: [] },
        { id: 'pharmacyaudit', title: 'PHARMACIES-DISPENSING AUDIT', icon: 'ri-capsule-line', allowedRoles: [] },
        { id: 'smclive', title: 'Live SMC-DASHBOARDS', icon: 'ri-pulse-line', allowedRoles: [] },   // owner-granted
        // «ملف المريض»: scanned papers -> top of the patient's PDF in R2. The staff who register decree requests need it,
        // so it is open to those roles; the edge function `patient-file` is the real lock (PATIENT_FILE_ROLES).
        { id: 'patientfiles', title: 'ملف المريض (إضافة أوراق جديده لملف المريض)', icon: 'ri-folder-user-line', allowedRoles: ['admin','manager','supervisor','staff','rcm_authorizer'] },
        { id: 'casemanagement', title: 'Case Mnagement', icon: 'ri-clipboard-line', allowedRoles: ['admin','manager','supervisor','staff'] },
        // Statistics + daily tracking + performance scoring for the case-management project managers.
        // Visibility is NOT decided by role: every role is listed here on purpose, and the item is then shown
        // ONLY to users whose profiles.is_case_management_pm = true (see _canSeeCmAnalytics). Admin gets no bypass.
        // The database must enforce the same rule.
        { id: 'casemanagementanalytics', title: 'Case Management Analytics', icon: 'ri-bar-chart-box-line', allowedRoles: ['admin','manager','supervisor','staff','user','viewer','dept_viewer','rcm_authorizer'] },
        // OWNER-ONLY: shown and openable solely when _isOwner() is true (see navigateTo / _renderSidebar). allowedRoles [] so
        // it fails CLOSED for everyone else if anything above is bypassed.
        { id: 'activitymonitor', title: 'سجل نشاط المستخدمين', icon: 'ri-pulse-line', allowedRoles: [] },
        { id: 'revenueaudit', title: 'سجل تعديلات الإيرادات', icon: 'ri-file-shield-2-line', allowedRoles: [] },
    ];

    /* ─── Navigation groups ──────────────────────────────────────────────────
     * Regrouped so each label actually matches the pages filed under it.
     * Second pass fixes three leftover mismatches from the first regroup:
     *   1. 'dashboard' was sitting under "Settings & Management" even though
     *      it's an overview/analytics landing page, not a settings screen.
     *      It now gets its own "Overview" group at the top of the sidebar,
     *      which is also the conventional spot for a dashboard entry.
     *   2. 'admin' (title: "إضافة وصف موافقة جديد" — add a new approval
     *      description/template) was also filed under "Settings" but is
     *      really approvals master-data — it shares its exact role list
     *      with 'approvals' ("إضافة موافقة جديدة"), so it now lives next
     *      to it in claims_group.
     *   3. 'mrcodeimporter' (linking medical codes to national IDs) was
     *      filed under the clinical "decrees_group" workflow, but it's an
     *      admin-only data-mapping utility like patientscleanup/pharmacy
     *      mapping, not a step in the decree lifecycle — moved to settings.
     * Every module id below still maps 1:1 to an entry in SIDEBAR_BUTTONS —
     * only the grouping and labels changed.
     * ────────────────────────────────────────────────────────────────────── */
    const NAV_GROUPS = [
        {
            id: 'overview_group',
            label: 'الرئيسية',
            icon: 'ri-dashboard-line',
            ids: ['dashboard'],
        },
        {
            id: 'patients_care',
            label: 'المرضى والفواتير الطبية',
            icon: 'ri-heart-pulse-line',
            ids: ['patients','admissions','economyadmissions','prescription','rcmauthorization','icubill','orbill','patientbilling','prescribingdashboard'],
        },
        {
            id: 'submission_group',
            label: 'Claims Submission',
            icon: 'ri-upload-cloud-line',
            ids: ['hiosubmit','hiosubmitted'],
        },
        {
            id: 'smc_group',
            label: 'SMC',
            icon: 'ri-government-line',
            ids: ['smcsubmissions','decreestatustracking','decreeopentracker','decreetopup','decreevalueleft','decreedailyscan','rbrm','pendingbillingrecon','smclive','claimsaudit','icurevenuecycle','bmtrevenuecycle','sfintegrity','pipelinehealth'],
            tabs: { 'التقديم والقرارات': ['smcsubmissions','decreestatustracking','decreeopentracker','decreetopup','decreevalueleft','decreedailyscan'], 'الفواتير': ['rbrm','pendingbillingrecon'], 'المراقبة والتدقيق': ['smclive','claimsaudit','icurevenuecycle','bmtrevenuecycle','sfintegrity','pipelinehealth'] },
        },
        {
            id: 'decrees_group',
            label: 'القرارات العلاجية',
            icon: 'ri-file-list-3-line',
            ids: ['enhancedmonitor','decreerenewal','decreerequestentry','decreerenewaltracker','patientfiles','hioreview','needsreview'],
        },
        {
            id: 'pharmacy_group',
            label: 'الصيدلة',
            icon: 'ri-capsule-line',
            ids: ['pharmacymapping','pharmacydispensing','dispensingreconciliation','labelprinting'],
        },
        {
            id: 'claims_group',
            label: 'التأمين الصحي',
            icon: 'ri-file-copy-2-line',
            ids: ['approvals','approvalsimport','purchases','submittedbills','hibundles','refunds','claims','claimsreports'],
        },
        {
            id: 'uhia_group',
            label: 'التأمين الصحي الشامل',
            icon: 'ri-shield-cross-line',
            ids: ['uhiaapprovals','uhiadispensing','uhiareports'],
        },
        {
            id: 'revenue_group',
            label: 'الإيرادات',
            icon: 'ri-money-dollar-circle-line',
            ids: ['revenue','treasurypayslips','revenuestats','revenueauditentry','revenuereconcile'],
        },
        {
            id: 'archive_group',
            label: 'الأرشيف والتقارير',
            icon: 'ri-archive-line',
            ids: ['reports','archiveDecrees','archiveClaims'],
        },
        // ALL audit / monitoring pages in one tab. Module ids are unchanged (only the titles + this grouping),
        // so every user's saved grants in إدارة المستخدمين keep working; the permissions panel lists them here too.
        //   ICU billing audit · monthly revenue vs billing · cross-department balances ·
        //   leakage (data upload + monitor) · HIS item/UOM audit · health-insurance statistics
        {
            id: 'audit_pages',
            label: 'Audit_Pages',
            icon: 'ri-shield-check-line',
            ids: ['revenuecycleledger','pharmacyaudit','patientBalances','treasurymatching','dataingest','leakagemonitor','hisaudit','histats'],
            tabs: { 'دورة الإيرادات': ['revenuecycleledger'], 'المطالبات والخزينة': ['treasurymatching','patientBalances','leakagemonitor'],
                    'الصيدلية و HIS': ['pharmacyaudit','hisaudit','histats'], 'النظام والبيانات': ['dataingest'] },
        },
        {
            id: 'settings_group',
            label: 'الإعدادات والإدارة',
            icon: 'ri-settings-3-line',
            ids: ['userManagement','changepassword','patientscleanup','mrcodeimporter'],
        },
        // Standalone group — case-management.js is its own distinct
        // workflow (case-manager incident tracking, replacing the old KPI/
        // tracker Excel sheets) and doesn't share purpose with any group
        // above, so it gets its own top-level tab rather than being folded
        // into an unrelated one.
        {
            id: 'case_management_group',
            label: 'Case Mnagement',
            icon: 'ri-clipboard-line',
            ids: ['casemanagement','casemanagementanalytics'],
        },
        // Owner-only audit tab: user activity, shared-login and heavy-usage detection.
        {
            id: 'owner_audit_group',
            label: 'المراقبة (المالك فقط)',
            icon: 'ri-pulse-line',
            ids: ['activitymonitor','revenueaudit'],
        },
    ];

    /* A module added to SIDEBAR_BUTTONS but forgotten in NAV_GROUPS would
     * otherwise never reach the sidebar. This returns NAV_GROUPS plus an
     * automatic "أخرى" group holding every ungrouped module, and is used for
     * BOTH the sidebar and the permissions panel so they never disagree. */
    function getNavGroups() {
        const grouped = new Set(NAV_GROUPS.flatMap(g => g.ids));
        const rest = SIDEBAR_BUTTONS.map(b => b.id).filter(id => !grouped.has(id));
        return rest.length
            ? [...NAV_GROUPS, { id: 'other_group', label: 'أخرى', icon: 'ri-more-line', ids: rest }]
            : NAV_GROUPS;
    }

    /* ─── Section ID map ────────────────────────────────────────────────────── */
    function getSectionId(id) {
        const MAP = {
            enhancedmonitor:  'enhancedMonitorSection',
            economyadmissions: 'economyAdmissionsSection',
            revenuestats:     'revenueStatsSection',
            treasurypayslips: 'treasuryPayslipsSection',
            claimsreports:    'claimsreportsSection',
            approvalsimport:  'approvalsImportSection',
            uhiaapprovals:    'uhiaApprovalsSection',
            uhiadispensing:   'uhiaDispensingSection',
            uhiareports:      'uhiaReportsSection',
            submittedbills:   'submittedBillsSection',
            hibundles:        'hiBundleBuilderSection',
            rcmauthorization: 'rcmAuthSection',
            patientbilling:   'patientBillingSection',
            icubill:          'icuBillSection',
            orbill:           'orBillSection',
            icurevenuecycle:  'icuRevenueCycleSection',
            bmtrevenuecycle:  'bmtRevenueCycleSection',
            revenuecycleledger: 'revenueCycleLedgerSection',
            prescribingdashboard: 'prescribingDashboardSection',
            mrcodeimporter:   'mrCodeImporterSection',
            decreerenewal:    'decreeRenewalSection',
            decreerequestentry: 'decreeRequestEntrySection',
            decreerenewaltracker: 'decreeRenewalPatientTrackerSection',
            smcsubmissions:   'smcSubmissionsSection',
            needsreview:      'needsReviewSection',
            patientscleanup:  'patientsCleanupSection',
            pharmacymapping:          'pharmacyMappingSection',
            pharmacydispensing:       'pharmacyDispensingSection',
            labelprinting:            'labelPrintingSection',
            dispensingreconciliation: 'dispensingReconciliationSection',
            dataingest:               'dataIngestSection',
            leakagemonitor:           'leakageMonitorSection',
            hisaudit:         'hisMonthlyAuditSection',
            claimsaudit:      'claimsAuditSection',
            decreevalueleft: 'decreeValueLeftSection',
            decreedailyscan: 'decreeDailyScanSection',
            decreeopentracker: 'decreeOpenTrackerSection',
            decreestatustracking: 'decreeStatusTrackingSection',
            decreetopup: 'decreeTopupSection',
            hioreview: 'hioReviewSection',
            rbrm: 'refusedRepricingSection',
            hiosubmit: 'hioSubmitSection',
            hiosubmitted: 'hioSubmittedSection',
            pendingbillingrecon: 'pendingBillingReconSection',
            sfintegrity:      'sfIntegritySection',
            pipelinehealth:   'pipelineHealthSection',
            pharmacyaudit:    'pharmacyAuditSection',
            smclive:          'smcLiveSection',
            patientfiles: 'patientFilesSection',
            activitymonitor: 'activityMonitorSection',
        };
        return MAP[id] || `${id}Section`;
    }

    const ROLE_LABELS = {
        admin:'مدير النظام', manager:'مدير', supervisor:'مشرف',
        staff:'موظف', viewer:'مُشاهِد', rcm_authorizer:'مفوّض RCM', dept_viewer:'مُشاهِد قسم',
    };

    /* ─── Script / CSS loaders ──────────────────────────────────────────────── */
    function loadScript(src, mod) {
        return new Promise((resolve, reject) => {
            if (document.querySelector(`script[src="${src}"]`)) { loadedModules[mod] = true; resolve(); return; }
            const el = document.createElement('script');
            el.src = src; el.async = true;
            el.onload  = () => { loadedModules[mod] = true; resolve(); };
            el.onerror = (e) => { loadedModules[mod] = false; reject(e); };
            document.head.appendChild(el);
        });
    }
    function loadCSS(href) {
        if (document.querySelector(`link[href="${href}"]`)) return;
        const l = document.createElement('link');
        l.rel = 'stylesheet'; l.href = href;
        document.head.appendChild(l);
    }

    /* ─── Role fetch ────────────────────────────────────────────────────────── */
    async function getCurrentUserRole() {
        if (window.currentUserRole) return (cachedUserRole = window.currentUserRole);
        if (cachedUserRole && cachedUserRoleTime && Date.now() - cachedUserRoleTime < ROLE_CACHE_MS) return cachedUserRole;
        const stored = localStorage.getItem('_cachedUserRole');
        if (stored) { cachedUserRole = stored; cachedUserRoleTime = Date.now(); window.currentUserRole = stored; return stored; }

        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        let uid = null;
        try { const p = JSON.parse(atob((localStorage.getItem('access_token') || '').split('.')[1])); uid = p.sub || p.user_id; } catch (_) {}
        if (!uid && window.currentUser?.user?.id) uid = window.currentUser.user.id;
        if (!uid) return 'user';                       // unknown identity: minimal role, nothing cached

        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(uid)}`, { headers });
            const role = r.data?.[0]?.role || 'user';
            cachedUserRole = role; cachedUserRoleTime = Date.now();
            window.currentUserRole = role;
            localStorage.setItem('_cachedUserRole', role);
            return role;
        } catch (_) { return 'user'; }                 // fail CLOSED (was 'staff'); not cached, so the next render retries
    }

    /* ─── Case-management analytics: visible ONLY to users granted is_case_management_pm (no role bypass) ─── */
    let _cmPmCache = null;
    async function _canSeeCmAnalytics() {
        if (_cmPmCache !== null) return _cmPmCache;
        try {
            let uid = null;
            try { const p = JSON.parse(atob((localStorage.getItem('access_token') || '').split('.')[1])); uid = p.sub || p.user_id; } catch (_) {}
            if (!uid && window.currentUser?.user?.id) uid = window.currentUser.user.id;
            if (!uid) return false;
            const headers = window.getHeaders ? window.getHeaders() : {};
            const r = await axios.get(`https://rwvxhoubyztyeeyhamrn.supabase.co/rest/v1/profiles?select=is_case_management_pm&id=eq.${encodeURIComponent(uid)}`, { headers });
            _cmPmCache = r.data?.[0]?.is_case_management_pm === true;
        } catch (_) { return false; } // fail closed, but don't cache the failure — retry on next render
        return _cmPmCache;
    }

    /* ─── Active state ──────────────────────────────────────────────────────── */
    let _activeId = null;
    function setActive(id) {
        _activeId = id;
        document.querySelectorAll('.rcm-item').forEach(el => el.classList.toggle('active', el.dataset.id === id));
        document.querySelectorAll('.rcm-group').forEach(g => {
            if (g.querySelector(`.rcm-item[data-id="${id}"]`)) g.classList.add('open');
        });
    }

    /* ─── Navigate ──────────────────────────────────────────────────────────── */
    // Returns false = nothing rendered (refused); a string = the id actually shown (may differ on redirect);
    // router.js v2 uses that to keep the URL hash in sync with what is on screen.
    function navigateTo(id) {
        const known = SIDEBAR_BUTTONS.find(b => b.id === id);
        if (!known) return false;
        // Owner-only page: block typed URLs / bookmarks / #userManagement for everyone else.
        if (id === 'userManagement' && !_isOwner()) { _trackDenied(id); return false; }
        if ((id === 'activitymonitor' || id === 'revenueaudit') && !_isOwner()) { _trackDenied(id); return false; }
        // Per-user grant check: blocks typed URLs / bookmarks / #hash for any
        // module this user was not granted. Falls back to the first allowed
        // module so a refused hash never leaves a blank screen.
        if (id === 'activitymonitor') {
            // owner verified just above: role lists and AccessControl grants do not apply to this module
        } else if (window.AccessControl) {
            if (!window.AccessControl.canAccess(id)) {
                _trackDenied(id);
                if (window.showToast) window.showToast('⛔ غير مصرح لك بفتح هذه الوحدة', 'error');
                const fallback = SIDEBAR_BUTTONS.find(b => b.id !== id && window.AccessControl.canAccess(b.id));
                return fallback ? navigateTo(fallback.id) : false;
            }
        } else if (!known.allowedRoles.includes(currentUserRole || window.currentUserRole)) {
            // access-control.js failed to load: enforce the plain role list here too (the sidebar already hides these)
            _trackDenied(id);
            if (window.showToast) window.showToast('⛔ غير مصرح لك بفتح هذه الوحدة', 'error');
            return false;
        }
        // Create the economy section on demand in case the host page did not
        // contain a static placeholder when modules were initialized.
        if (id === 'economyadmissions' && !document.getElementById('economyAdmissionsSection')) {
            ensureSection('economyAdmissionsSection', 'القسم الاقتصادي - تسجيل اليوم');
        }
        // UHIA screens build their own markup on first open: make sure their section exists before it is un-hidden below
        if (id === 'hiosubmit') ensureSection('hioSubmitSection', 'رفع المطالبات');
        if (id === 'hiosubmitted') ensureSection('hioSubmittedSection', 'المطالبات المرسلة');
        if (id === 'approvalsimport') ensureSection('approvalsImportSection', 'استيراد الموافقات');
        if (id === 'treasurymatching') ensureSection('treasurymatchingSection', 'مطابقة الخزينة بالإيرادات');
        if (id === 'uhiaapprovals')  ensureSection('uhiaApprovalsSection',  'موافقات التأمين الشامل');
        if (id === 'uhiadispensing') ensureSection('uhiaDispensingSection', 'صرف جديد — التأمين الشامل');
        if (id === 'uhiareports')    ensureSection('uhiaReportsSection',    'التقارير الطبية — التأمين الشامل');
        document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
        const sec = document.getElementById(getSectionId(id));
        if (sec) sec.classList.remove('hidden');
        setActive(id);
        if (id === 'rcmauthorization' && window.rcmLoadOrders) window.rcmLoadOrders();
        if (id === 'dashboard'         && window.loadDashboard)  window.loadDashboard();
        if (id === 'approvals'         && window.loadApprovals)  window.loadApprovals();
        if (id === 'histats'           && window.loadHiStats)    window.loadHiStats();
        if (id === 'approvalsimport'   && window.loadApprovalsImport) window.loadApprovalsImport();
        if (id === 'uhiaapprovals'     && window.loadUhiaApprovals)  window.loadUhiaApprovals();
        if (id === 'uhiadispensing'    && window.loadUhiaDispensing) window.loadUhiaDispensing();
        if (id === 'uhiareports'       && window.loadUhiaReports)    window.loadUhiaReports();
        if (id === 'submittedbills'    && window.loadSubmittedBills) window.loadSubmittedBills();
        if (id === 'hibundles'         && window.loadHiBundleBuilder) window.loadHiBundleBuilder();
        if (id === 'patientBalances'   && window.refreshPatientBalances) window.refreshPatientBalances();
        if (id === 'treasurymatching'  && window.loadTreasuryMatching)  window.loadTreasuryMatching();
        if (id === 'prescribingdashboard' && window.loadPrescribingDashboard) window.loadPrescribingDashboard();
        if (id === 'mrcodeimporter' && window.loadMrCodeImporter) window.loadMrCodeImporter();
        if (id === 'decreerenewal' && window.loadDecreeRenewal) window.loadDecreeRenewal();
        if (id === 'decreerequestentry' && window.loadDecreeRequestEntry) window.loadDecreeRequestEntry();
        if (id === 'decreerenewaltracker' && window.loadDecreeRenewalPatientTracker) window.loadDecreeRenewalPatientTracker();
        if (id === 'smcsubmissions' && window.loadSmcSubmissions) window.loadSmcSubmissions();
        if (id === 'needsreview' && window.loadNeedsReview) window.loadNeedsReview();
        if (id === 'patientscleanup' && window.loadPatientsCleanup) window.loadPatientsCleanup();
        if (id === 'admissions' && window.loadAdmissions) window.loadAdmissions();
        if (id === 'economyadmissions' && window.loadEconomyAdmissions) window.loadEconomyAdmissions();
        if (id === 'pharmacymapping' && window.loadPharmacyMapping) window.loadPharmacyMapping();
        if (id === 'pharmacydispensing' && window.loadPharmacyDispensing) window.loadPharmacyDispensing();
        if (id === 'labelprinting' && window.loadLabelPrinting) window.loadLabelPrinting();
        if (id === 'dispensingreconciliation' && window.loadDispensingReconciliation) window.loadDispensingReconciliation();
        if (id === 'dataingest' && window.loadDataIngest) window.loadDataIngest();
        if (id === 'leakagemonitor' && window.loadLeakageMonitor) window.loadLeakageMonitor();
        if (id === 'hisaudit' && window.loadHisMonthlyAudit) window.loadHisMonthlyAudit();
        if (id === 'claimsaudit' && window.loadClaimsAudit) window.loadClaimsAudit();
        if (id === 'bmtrevenuecycle' && window.loadBmtRevenueCycle) window.loadBmtRevenueCycle();
        if (id === 'revenuecycleledger' && window.loadRevenueCycleLedger) window.loadRevenueCycleLedger();
        if (id === 'decreevalueleft' && window.loadDecreeValueLeft) window.loadDecreeValueLeft();
        if (id === 'decreedailyscan' && window.loadDecreeDailyScan) window.loadDecreeDailyScan();
        if (id === 'decreestatustracking' && window.loadDecreeStatusTracking) window.loadDecreeStatusTracking();
        if (id === 'decreetopup' && window.loadDecreeTopup) window.loadDecreeTopup();
        if (id === 'pendingbillingrecon' && window.loadPendingBillingRecon) window.loadPendingBillingRecon();
if (id === 'hioreview' && window.loadHioReview) window.loadHioReview();
        if (id === 'rbrm' && window.loadRefusedRepricing) window.loadRefusedRepricing();
        if (id === 'hiosubmit' && window.loadHioSubmit) window.loadHioSubmit();
        if (id === 'hiosubmitted' && window.loadHioSubmitted) window.loadHioSubmitted();
        if (id === 'sfintegrity' && window.loadSfIntegrity) window.loadSfIntegrity();
        if (id === 'pipelinehealth' && window.loadPipelineHealth) window.loadPipelineHealth();
        if (id === 'pharmacyaudit' && window.loadPharmacyAudit) window.loadPharmacyAudit();
        if (id === 'smclive' && window.loadSmcLive) window.loadSmcLive();
        if (id === 'patientfiles' && window.loadPatientFiles) window.loadPatientFiles();
        if (id === 'decreeopentracker' && window.loadDecreeOpenTracker) window.loadDecreeOpenTracker();
        if (id === 'casemanagement' && window.loadCaseManagement) window.loadCaseManagement();
        if (id === 'casemanagementanalytics' && window.loadCaseManagementAnalytics) window.loadCaseManagementAnalytics();
        if (id === 'treasurypayslips' && window.loadTreasuryPayslips) window.loadTreasuryPayslips();
        if (id === 'activitymonitor' && window.loadActivityMonitor) window.loadActivityMonitor();
        if (id === 'revenueaudit' && window.loadRevenueAudit) window.loadRevenueAudit();
        if (id === 'revenueauditentry' && window.loadRevenueAuditEntry) window.loadRevenueAuditEntry();
        if (id === 'revenuereconcile' && window.loadRevenueReconcile) window.loadRevenueReconcile();
        _trackOpen(id);
        return id;
    }

    /* ─── Router wiring ─────────────────────────────────────────────────────── *
     * navigateTo() above is the pure "render this id" function. Every call
     * site that wants a real navigation (sidebar clicks, programmatic jumps)
     * should go through window._rcmNavigate(), which now delegates to
     * AppRouter.go(). That's what keeps the URL hash, the browser's
     * back/forward history, and what's on screen all in sync — go() renders
     * AND updates the hash in one place, instead of navigateTo() running
     * without the URL ever finding out.
     * Falls back to calling navigateTo() directly if router.js didn't load
     * for some reason, so the app still works, just without the URL sync. */
    window._rcmNavigate = function (id) {
        if (window.AppRouter) return window.AppRouter.go(id);
        return !!navigateTo(id);
    };

    /* Called from the onclick on every sidebar <a href="#id">. A plain left
     * click does the normal fast in-page navigation (preventDefault + go()).
     * Ctrl/Cmd/Shift-click, middle-click, or right-click all want the
     * browser's native "open in new tab / new window" behavior instead — we
     * detect those and return true so the click is NOT intercepted and the
     * href takes over exactly like it would on any other website. */
    window._rcmHandleNavClick = function (event, id) {
        const wantsNativeBehavior =
            event.button === 1 ||        // middle-click
            event.ctrlKey || event.metaKey || event.shiftKey;
        if (wantsNativeBehavior) return true; // let the browser open the new tab/window
        event.preventDefault();
        window._rcmNavigate(id);
        return false;
    };

    /* Register every sidebar id with the router once, so AppRouter.go(id)
     * and AppRouter.restoreFromUrl() (typed URL, bookmark, refresh, a link
     * opened in a new tab) both know how to render it. Safe to call more
     * than once — register() just overwrites the same id with the same
     * function. */
    function _registerRoutes() {
        if (!window.AppRouter) return;
        SIDEBAR_BUTTONS.forEach(b => window.AppRouter.register(b.id, () => navigateTo(b.id)));   // returns false / shown id -> router.js v2 contract
    }

    /* ─── Inject toggle button into top nav ─────────────────────────────────── */
    function injectToggleBtn() {
        if (document.getElementById('rcmNavToggle')) return;
        const nav = document.querySelector('nav .flex.items-center.space-x-4')
                 || document.querySelector('nav .flex');
        if (!nav) return;
        const btn = document.createElement('button');
        btn.id = 'rcmNavToggle';
        btn.innerHTML = '<i class="ri-menu-fold-line"></i>';
        btn.title = 'إخفاء / إظهار القائمة الجانبية';
        btn.onclick = window._rcmToggleCollapse;
        nav.insertBefore(btn, nav.firstChild);
    }

    /* ─── Collapse toggle ───────────────────────────────────────────────────── */
    window._rcmToggleCollapse = function () {
        const sb = document.querySelector('.rcm-sidebar');
        if (!sb) return;
        const collapsed = sb.classList.toggle('collapsed');
        const btn = document.getElementById('rcmNavToggle');
        if (btn) btn.querySelector('i').className = collapsed ? 'ri-menu-unfold-line' : 'ri-menu-fold-line';
    };

    /* ─── Group accordion toggle ────────────────────────────────────────────── */
    window._rcmToggleGroup = function (gId) {
        const el = document.querySelector(`.rcm-group[data-g="${gId}"]`);
        if (!el) return;
        const isOpen = el.classList.contains('open');
        document.querySelectorAll('.rcm-group').forEach(g => g.classList.remove('open'));
        if (!isOpen) el.classList.add('open');
    };

    /* ─── Render sidebar ────────────────────────────────────────────────────── */
    let _sidebarBusy = null;      // serialises concurrent renders (refreshSidebar + initializeModules can overlap)
    let _sidebarRetries = 0;
    const SIDEBAR_MAX_RETRIES = 20;   // 20 x 500 ms = 10 s, then stop instead of looping forever

    window._rcmSearch = q => {
        q = q.trim().toLowerCase();
        document.querySelectorAll('.rcm-item').forEach(a => a.classList.toggle('rcm-hide', !!q && !a.textContent.toLowerCase().includes(q)));
        document.querySelectorAll('.rcm-group, .rcm-sub').forEach(g => {
            const hit = !!g.querySelector('.rcm-item:not(.rcm-hide)'); g.classList.toggle('rcm-hide', !hit);
            if (g.tagName === 'DETAILS') g.open = !!q && hit; else if (q && hit) g.classList.add('open');
        });
    };
    function renderSidebar() {
        if (_sidebarBusy) return _sidebarBusy;
        _sidebarBusy = _renderSidebar().finally(() => { _sidebarBusy = null; });
        return _sidebarBusy;
    }

    async function _renderSidebar() {
        const wrapper = document.querySelector('.w-64.bg-white.shadow-md')
                     || document.querySelector('.w-64')
                     || document.querySelector('.rcm-sidebar');
        if (!wrapper) {
            if (_sidebarRetries++ < SIDEBAR_MAX_RETRIES) setTimeout(renderSidebar, 500);
            else console.error('Sidebar container not found — giving up after retries');
            return;
        }

        currentUserRole = await getCurrentUserRole();
        window.currentUserRole = currentUserRole;

        // Per-user grants (access-control.js) decide visibility. Users not yet
        // migrated keep the legacy role rules inside AccessControl itself, so
        // nothing disappears on deploy day. Falls back to plain roles only if
        // access-control.js failed to load.
        if (window.AccessControl) {
            window.AccessControl.registerModules(SIDEBAR_BUTTONS, getNavGroups());
            await window.AccessControl.refresh();
        }
        const visibleIds = new Set(
            SIDEBAR_BUTTONS.filter(b => window.AccessControl
                ? window.AccessControl.canAccess(b.id)
                : b.allowedRoles.includes(currentUserRole)).map(b => b.id)
        );
        if (visibleIds.has('userManagement') && !_isOwner()) visibleIds.delete('userManagement');
        if (_isOwner()) visibleIds.add('activitymonitor'); else visibleIds.delete('activitymonitor');   // owner-only, never by role/grant
        if (_isOwner()) visibleIds.add('revenueaudit'); else visibleIds.delete('revenueaudit');
        if (!visibleIds.size) {
            // profile/grants may simply not be loaded yet -> a few bounded retries, then tell the user instead of spinning
            if (_sidebarRetries++ < SIDEBAR_MAX_RETRIES) { setTimeout(renderSidebar, 500); return; }
            wrapper.className = 'rcm-sidebar';
            wrapper.innerHTML = '<div style="padding:18px;font-size:13px;color:#64748b;line-height:1.7">لا توجد وحدات مصرّح لك بها حالياً.<br>تواصل مع مالك التطبيق لمنحك الصلاحية.</div>';
            console.warn('Sidebar: user has no visible modules');
            return;
        }
        _sidebarRetries = 0;
        if (!window.AccessControl && visibleIds.has('casemanagementanalytics') && !(await _canSeeCmAnalytics())) visibleIds.delete('casemanagementanalytics');

        const btnMap = {};
        SIDEBAR_BUTTONS.forEach(b => { btnMap[b.id] = b; });

        const userName = window.currentUserProfile?.full_name
                      || window.currentUser?.user?.email?.split('@')[0]
                      || 'المستخدم';
        const initial  = [...userName.trim()].find(c => /[\u0600-\u06FF\w]/.test(c)) || 'م';
        const roleLabel = ROLE_LABELS[currentUserRole] || currentUserRole;

        // Build groups
        let groupsHTML = '';
        getNavGroups().forEach((group, i) => {
            const visible = group.ids.filter(id => visibleIds.has(id));
            if (!visible.length) return;

            let items = visible.map(id => {
                const b = btnMap[id]; if (!b) return '';
                // A real <a href="#id"> (not a <button onclick>) is what gives
                // the browser something to act on: right-click → "open in new
                // tab" / "copy link", middle-click, and ctrl/cmd-click all work
                // natively because there's an actual link target. A plain left
                // click is intercepted below so it still does the instant
                // in-page navigation instead of a full page reload.
                return `<a class="rcm-item sidebar-btn" data-id="${_esc(id)}" data-tip="${_esc(b.title)}"
                                href="#${_esc(id)}" onclick="return window._rcmHandleNavClick(event, '${_esc(id)}')">
                    <i class="rcm-item-icon ${_esc(b.icon)}"></i>
                    <span class="rcm-item-label">${_esc(b.title)}</span>
                </a>`;
            }).join('');

            if (group.tabs) {
                const link = id => `<a class="rcm-item sidebar-btn" data-id="${_esc(id)}" data-tip="${_esc(btnMap[id].title)}" href="#${_esc(id)}" onclick="return window._rcmHandleNavClick(event, '${_esc(id)}')"><i class="rcm-item-icon ${_esc(btnMap[id].icon)}"></i><span class="rcm-item-label">${_esc(btnMap[id].title)}</span></a>`;
                const placed = Object.values(group.tabs).flat();
                items = Object.entries({ ...group.tabs, 'أخرى': visible.filter(id => !placed.includes(id)) }).map(([name, ids]) => {
                    const own = ids.filter(id => visible.includes(id) && btnMap[id]);
                    return own.length ? `<details class="rcm-sub"><summary>${_esc(name)} <small>${own.length}</small></summary>${own.map(link).join('')}</details>` : '';
                }).join('');
            }
            const openClass = i === 0 ? ' open' : '';
            groupsHTML += `
            <div class="rcm-group${openClass}" data-g="${_esc(group.id)}">
                <div class="rcm-group-header" onclick="window._rcmToggleGroup('${_esc(group.id)}')">
                    <i class="rcm-group-icon ${_esc(group.icon)}"></i>
                    <span class="rcm-group-label">${_esc(group.label)}</span>
                    <i class="rcm-chevron ri-arrow-up-s-line"></i>
                </div>
                <div class="rcm-group-body">${items}</div>
            </div>
            <div class="rcm-divider"></div>`;
        });

        const html = `
        <div class="rcm-user-card">
            <div class="rcm-avatar">${_esc(initial)}</div>
            <div class="rcm-user-info">
                <div class="rcm-user-name">${_esc(userName)}</div>
                <div class="rcm-user-role">${_esc(roleLabel)}</div>
            </div>
        </div>
        <input class="rcm-search" type="search" placeholder="ابحث عن صفحة…" oninput="window._rcmSearch(this.value)">
        <style>.rcm-search{margin:8px 12px;padding:9px 12px;border:1px solid #cbd5e1;border-radius:12px;direction:rtl}.rcm-sub{margin:4px 8px;border-radius:10px;background:#64748b14}.rcm-sub>summary{cursor:pointer;padding:8px 12px;font-weight:600;font-size:13px}.rcm-item{border-radius:10px;transition:transform .15s}.rcm-item:hover{transform:translateX(-3px)}.rcm-hide{display:none!important}</style>
        <div class="rcm-scroll">${groupsHTML}</div>`;

        wrapper.className = 'rcm-sidebar';
        wrapper.style.cssText = '';
        wrapper.innerHTML = html;

        injectToggleBtn();
        if (_activeId) setActive(_activeId);
        console.log(`✅ Sidebar v5 rendered — role: ${currentUserRole}`);
    }

    /* ─── Public API ────────────────────────────────────────────────────────── */
    window.refreshSidebar = async function () {
        cachedUserRole = null; cachedUserRoleTime = null; currentUserRole = null;
        _cmPmCache = null;
        await renderSidebar();
    };
    window.clearRoleCache = function () {
        cachedUserRole = null; cachedUserRoleTime = null; currentUserRole = null;
        localStorage.removeItem('_cachedUserRole');
        return 'Role cache cleared';
    };
    // Full reset of everything this file / access-control.js remembers about the previous user.
    window._rcmResetSession = function () {
        cachedUserRole = null; cachedUserRoleTime = null; currentUserRole = null; _cmPmCache = null;
        _sidebarRetries = 0;
        window.currentUserRole = null;
        try { localStorage.removeItem('_cachedUserRole'); } catch (_) {}
        if (window.AccessControl && window.AccessControl.reset) window.AccessControl.reset();
    };

    /* ─── Section scaffolding ───────────────────────────────────────────────── */
    function ensureSection(id, title) {
        if (document.getElementById(id)) return;
        const c = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen')
               || document.querySelector('main .flex-1')
               || document.querySelector('main')
               || document.querySelector('[role="main"]')
               || document.body;
        if (!c) return;
        const div = document.createElement('div');
        div.id = id; div.className = 'section hidden';
        div.innerHTML = `<div class="bg-white rounded-xl shadow p-6 text-center py-8 text-gray-400">جاري تحميل ${title}...</div>`;
        c.appendChild(div);
    }

    /* ─── Chart cleanup ─────────────────────────────────────────────────────── */
    function initializeCharts() {
        ['revenueByDeptChart','topDeptsChart'].forEach(id => {
            if (window.chartInstances[id]) { try { window.chartInstances[id].destroy(); } catch (_) {} delete window.chartInstances[id]; }
            try { const el = document.getElementById(id); if (el) { const ex = Chart.getChart(el); if (ex) ex.destroy(); } } catch (_) {}
        });
    }

    /* ─── Module initialisation (called from login success) ─────────────────── */
    async function initializeModules() {
        console.log('🚀 Loading modules...');
        try { loadCSS('modules/styles.css'); } catch (_) {}

        // Shared normalization must be available before either comparison
        // dashboard is initialized. This module now serves both the revenue
        // dashboard's department-specific rules and the prescription
        // dashboard's outpatient/daycare-only rules.
        // Per-user module grants. Loaded first so the sidebar, navigateTo()
        // and every module can call window.AccessControl.canAccess / canUse.
        try {
            await loadScript('modules/access-control.js', 'accessControl');
        } catch (_) {
            console.warn('Module accessControl failed — falling back to role-only visibility');
        }

        try {
            await loadScript('modules/dept-normalization.js', 'deptNormalization');
        } catch (_) {
            console.warn('Module deptNormalization failed');
        }

        // Powers the "Export PowerPoint" button in the revenue dashboard's
        // Period Comparison panel (dashboard.js exportComparePowerpoint()).
        // Loaded here, alongside dept-normalization.js and before the rest
        // of `mods`, so window.PptxExport is guaranteed to exist by the
        // time anyone can click that button.
        try {
            await loadScript('modules/pptx-export.js', 'pptxExport');
        } catch (_) {
            console.warn('Module pptxExport failed');
        }

        // Powers the "Export PowerPoint" button in the PRESCRIBING dashboard's
        // Two-Period Comparison panel (prescribing-dashboard.js
        // exportComparePptx()). Exposes window.PrescribingPptxExport. Loaded
        // here — before the rest of `mods` — so it is guaranteed to exist by
        // the time anyone can run a comparison and click the button.
        // (generate_prescribing_demo.js is a Node-only test script and must
        // NOT be loaded here.)
        try {
            await loadScript('modules/prescribing-pptx-export.js', 'prescribingPptxExport');
        } catch (_) {
            console.warn('Module prescribingPptxExport failed');
        }

        // Health-insurance (hi-*) shared layer. These three MUST exist before any hi-* module runs, and in this order, so they are loaded
        // one after another here and NOT inside the parallel `mods` batch below:
        //   hi-ui.js              – the shared look (hiu-* classes) + the shared rules (today(), isExpired(), NOT_REFUNDED, DD/MM/YYYY dates)
        //   hi-diagnosis-data.js  – the diagnosis map (known patients, keyword rules, priors) generated from the clinic's own data
        //   hi-diagnosis.js       – suggestion + confirmation dialog used by hi-dispensing / hi-claims / hi-approvals-entry (needs hi-ui.js and the data)
        // ?v= makes browsers fetch the new files instead of an old cached copy; bump it when these files change.
        for (const [n, f] of [
            ['hiUi',            'modules/hi-ui.js?v=20261027'],
            ['hiDiagnosisData', 'modules/hi-diagnosis-data.js?v=20261027'],
            ['hiDiagnosis',     'modules/hi-diagnosis.js?v=20261027'],
        ]) {
            try { await loadScript(f, n); }
            catch (_) { console.warn(`Module ${n} failed — hi-* screens fall back to their built-in styling / skip the diagnosis check`); }
        }

        const mods = [
            ['admissions',            'modules/admissions.js'],
            ['economyAdmissions',    'modules/economy-admissions.js'],
            ['dashboard',             'modules/dashboard.js'],
            ['enhancedMonitor',       'modules/enhanced-monitor.js'],
            ['monitor',               'modules/monitor.js'],
            ['reports',               'modules/hi-approvals-dispensing-reports.js'],
            ['hiPatientInsuranceData', 'modules/hi-patient-insurance-data.js'],
            ['purchasesEnhanced',     'modules/hi-dispensing.js'],
            ['insuranceApprovals',    'modules/hi-approvals-entry.js'],
            ['approvalsImport',       'modules/hi-approvals-import.js?v=20261114'],
            ['financialClaims',       'modules/hi-claims.js?v=20261229j'],
            ['uhiaApprovals',         'modules/uhia-approvals-entry.js?v=20261108'],
            ['uhiaDispensing',        'modules/uhia-dispensing.js?v=20261108'],
            ['uhiaReports',           'modules/uhia-reports.js?v=20261108'],
            ['refunds',               'modules/hi-dispensing-refunds.js'],
            ['submittedBills',        'modules/hi-submitted-bills.js?v=20261028'],
            ['hiBundleBuilder',       'modules/hi-bundle-builder.js'],
            ['claimsReports',         'modules/hi-claims-reports.js'],
            ['hiStatistics',          'modules/hi-statistics.js'],
            ['revenue',               'modules/revenue.js'],
            ['revenueStats',          'modules/revenue-stats.js'],
            ['revenueAuditEntry',     'modules/revenue-audit-entry.js?v=20261221'],
            ['revenueReconcileCore',  'modules/revenue-reconcile-core.js?v=20261221'],
            ['revenueReconcile',      'modules/revenue-reconcile.js?v=20261221b'],
            ['patientBalances',       'modules/patient-balances.js'],
            ['treasuryMatching',      'modules/treasury-matching.js?v=20261211'],
            ['archiveDecrees',        'modules/archive-decrees.js'],
            ['archiveClaims',         'modules/hi-claims-archive.js'],
            ['userManagement',        'modules/user-management.js'],
            ['passwordChange',        'modules/change-password.js'],
            ['physicianPrescription', 'modules/physician-prescription.js'],
            ['prescriptionImport',     'modules/prescription-import-revenue.js'],
            ['rcmAuthorization',      'modules/rcm-authorization.js'],
            ['patientBilling',        'modules/patient-billing.js'],
            ['icuBill',               'modules/icu-bill.js'],
            ['orBill',                'modules/or-bill.js'],
            ['icuRevenueCycle',       'modules/icu_state_fund_audit.js?v=20261219a'],
            ['icuRecovery',           'modules/icu_recovery.js?v=20261219b'],   // outdated ICU balances, recovery via other decrees, landing-page coverage alert
            ['bmtRevenueCycle',       'modules/bmt_state_fund_audit.js?v=20261217d'],
            ['prescribingDashboard',  'modules/prescribing-dashboard.js'],
            ['mrCodeImporter',        'modules/mr-code-mapping-importer.js'],
            ['decreeRenewal',         'modules/decree-renewal.js'],
            ['decreeRequestEntry',    'modules/decree-request-entry.js'],
            ['decreeRenewalPatientTracker', 'modules/decree-renewal-patient-tracker.js'],
            ['smcSubmissions',        'modules/smc-submissions.js'],
            // pdf.js + pdf-lib back the in-app document reviewer inside
            // smcSubmissions (DocumentReview.mount(...)) — loaded here so
            // window.pdfjsLib / window.PDFLib / window.DocumentReview are
            // guaranteed to exist by the time anyone opens a review. The
            // worker-src setup for pdfjsLib happens right after this
            // Promise.all resolves, below.
            ['pdfjsLib',              'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.min.js'],
            ['pdfLib',                'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js'],
            ['documentReview',        'modules/document-review.js'],
            ['needsReview',           'modules/needs-review.js'],
            ['patientsDataCleanup',   'modules/patients-data-cleanup.js'],
            ['pharmacyMapping',            'modules/pharmacy-mapping.js'],
            ['pharmacyDispensing',         'modules/pharmacy-dispensing-upload.js'],
            ['labelPrinting',              'modules/label-printing.js?v=20261127'],   // bump ?v= when you rebuild it
            ['dispensingReconciliation',   'modules/dispensing-reconciliation.js'],
            ['dataIngest',                 'modules/data-ingest.js'],
            ['leakageMonitor',             'modules/leakage-monitor.js'],
            ['hisMonthlyAudit',            'modules/his-monthly-audit.js'],
            ['revenueCycleClosing',        'modules/revenue-cycle-closing.js'],
            ['claimsAudit',                'modules/claims-audit.js?v=20261221b'],
            ['decreeValueLeft',        'modules/decree-value-left.js'],
            ['decreeDailyScan',        'modules/decree-daily-scan.js'],
            ['decreeOpenTracker',      'modules/decree-open-tracker.js'],
            ['decreeLetterReport',     'modules/decree-letter-report.js?v=20261228a'],
            ['decreeStatusTracking',   'modules/decree-status-tracking.js?v=20261228a'],
            ['decreeTopup',            'modules/decree-topup.js'],
            ['pbmMapping',            'modules/pbm-mapping.js?v=20261216b'],
            ['hioReview', 'modules/hio_review.js'],
            ['refusedRepricing',       'modules/refused-repricing.js?v=20270102f'],   // bump ?v= when you rebuild it (row-count selector)
            ['hioSubmit',              'modules/hio_submit.js?v=20261229e'],
        ['hioSubmitted',           'modules/hio_submitted.js?v=20261229a'],
            ['pendingBillingRecon',    'modules/pending-billing-reconciler.js?v=20261216b'],
            ['sfIntegrity',            'modules/sf-integrity.js?v=20261219c'],   // bump ?v= when you rebuild it
            ['pipelineHealth',         'modules/pipeline-health.js?v=20261216'],
            ['pharmacyRawImport',      'modules/pharmacy-raw-import.js?v=20261220a'],   // the three raw pharmacy exports (log, sales bills, per-patient items)
            ['paTable',                'modules/pa-table.js?v=20261223a'],            // sortable / filterable table used by the Pharmacy Audit screens
            ['pharmacyAudit',          'modules/pharmacy-audit.js?v=20261224a'],
            ['smcLive',                'modules/smc-live-dashboard.js?v=20270102'],
            ['patientFiles',           'modules/patient-files.js'],
            ['caseManagement',         'modules/case-management.js'],
            ['caseManagementAnalytics', 'modules/case-management-analytics.js'],
            ['activityMonitor',        'modules/activity-monitor.js'],
            ['revenueAudit',           'modules/revenue-audit.js'],
        ];

        // activity-monitor.js is the owner's tool: other users never even download it (the database is the real lock)
        await Promise.all(mods.filter(([n]) => !['activityMonitor', 'revenueAudit'].includes(n) || _isOwner()).map(([n, f]) => loadScript(f, n).catch(() => console.warn(`Module ${n} failed`))));

        // pdf.js needs its worker script pointed at explicitly (it doesn't
        // infer this from its own <script src>). Must happen after the
        // pdfjsLib load above resolves, before DocumentReview.mount() is
        // ever called.
        if (window.pdfjsLib) {
            window.pdfjsLib.GlobalWorkerOptions.workerSrc =
                'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.worker.min.js';
        } else {
            console.warn('pdfjsLib failed to load — document review canvas rendering will not work.');
        }

        // THIS is the actual fix for "new tab / refresh lands on the
        // dashboard instead of the module in the URL": the block below
        // (ensureSection calls, renderSidebar(), and critically
        // _registerRoutes()) used to run inside a bare, un-awaited
        // setTimeout(..., 2000). initializeModules() returned right after
        // the Promise.all above, LONG before this ran — so by the time
        // index.html's attemptSessionRestore() called
        // AppRouter.restoreFromUrl('decreerequestentry') (or whatever the
        // URL hash was), `routes` was still completely empty. restoreFromUrl
        // found no match, go() had nothing registered for the fallback id
        // either, and it silently gave up — leaving whatever the static
        // HTML happened to show by default on screen (the dashboard
        // section), with the URL untouched, which is exactly what the
        // screenshot showed. Wrapping this in a Promise that
        // initializeModules() awaits means the function genuinely doesn't
        // resolve until every route is registered, so restoreFromUrl()
        // always runs against a fully-populated route table.
        await new Promise((resolve) => {
            setTimeout(async () => {
            if (window.enhancedMonitorReady)       ensureSection('enhancedMonitorSection',  'متابعة القرارات المغلقة');
            if (window.financialClaimsReady)       ensureSection('claimsSection',            'المطالبات المالية');
            if (window.refundsModuleReady)         ensureSection('refundsSection',           'مرتجع صرف');
            if (window.submittedBillsReady)        ensureSection('submittedBillsSection',    'سجل الفواتير المُسجَّلة');
            if (window.hiBundleBuilderReady)       ensureSection('hiBundleBuilderSection',   'تكوين الحِزم');
            if (window.approvalsImportReady)       ensureSection('approvalsImportSection',   'استيراد الموافقات');
            if (window.uhiaApprovalsReady)         ensureSection('uhiaApprovalsSection',     'موافقات التأمين الشامل');
            if (window.uhiaDispensingReady)        ensureSection('uhiaDispensingSection',    'صرف جديد — التأمين الشامل');
            if (window.claimsReportsReady)         ensureSection('claimsreportsSection',     'تقارير المطالبات');
            if (window.hiStatisticsReady)          ensureSection('histatsSection',           'إحصائيات التأمين الصحي');
            if (window.revenueModuleReady)         ensureSection('revenueSection',           'الإيرادات اليومية');
            if (window.revenueModuleReady)         ensureSection('treasuryPayslipsSection',  'إيصالات الخزينة');
            if (window.revenueStatsReady)          ensureSection('revenueStatsSection',      'تحليلات الإيرادات');
            if (window.patientBalancesModuleReady) ensureSection('patientBalancesSection',   'أرصدة المرضى المتقاطعة');
            if (window.treasuryMatchingReady)      ensureSection('treasurymatchingSection',  'مطابقة الخزينة بالإيرادات');
            if (window.archiveDecreesReady)        ensureSection('archiveDecreesSection',    'أرشيف القرارات');
            if (window.archiveClaimsReady)         ensureSection('archiveClaimsSection',     'أرشيف المطالبات');
            if (window.userManagementReady)        ensureSection('userManagementSection',    'إدارة المستخدمين');
            if (window.passwordChangeReady)        ensureSection('changepasswordSection',    'تغيير كلمة المرور');
            if (window.physicianPrescriptionReady) ensureSection('prescriptionSection',      'وصفة طبية');
            if (window.rcmAuthReady)               ensureSection('rcmAuthSection',           'التفويض المالي');
            if (window.patientBillingReady)        ensureSection('patientBillingSection',    'فاتورة المريض');
            if (window.icuBillReady)               ensureSection('icuBillSection',           'فاتورة العناية المركزة');
            if (window.orBillReady)                ensureSection('orBillSection',            'فاتورة غرفة العمليات');
            if (window.icuRevenueCycleReady)       ensureSection('icuRevenueCycleSection',   'دورة إيرادات العناية');
            if (window.bmtRevenueCycleReady)       ensureSection('bmtRevenueCycleSection',   'دورة إيرادات زرع النخاع');
            if (window.prescribingDashboardReady)  ensureSection('prescribingDashboardSection', 'Prescriptions-Tracker-Dashboard');
            if (window.mrCodeImporterReady)        ensureSection('mrCodeImporterSection',     'ربط الأكواد الطبية بالأرقام القومية');
            if (window.decreeRenewalReady)         ensureSection('decreeRenewalSection',      'تجديد القرارات العلاجية');
            if (window.decreeRequestEntryReady)    ensureSection('decreeRequestEntrySection', 'تسجيل طلبات القرارات');
            if (window.decreeRenewalPatientTrackerReady) ensureSection('decreeRenewalPatientTrackerSection', 'متابعة مرضى تجديد القرارات');
            if (window.needsReviewReady)           ensureSection('needsReviewSection',        'مراجعة الأدوية والقرارات');
            if (window.patientsCleanupReady)       ensureSection('patientsCleanupSection',    'تصحيح بيانات المرضى');
            if (window.admissionsReady)            ensureSection('admissionsSection',         'تسجيل الدخول والخروج');
            if (window.economyAdmissionsReady)  ensureSection('economyAdmissionsSection',  'القسم الاقتصادي - تسجيل اليوم');
            if (window.pharmacyMappingReady)          ensureSection('pharmacyMappingSection',          'ربط أكواد الصيدلية');
            if (window.pharmacyDispensingReady)       ensureSection('pharmacyDispensingSection',       'رفع صرف الصيدلية');
            if (window.labelPrintingReady)            ensureSection('labelPrintingSection',            'طباعة ملصقات الأدوية');
            if (window.dispensingReconciliationReady) ensureSection('dispensingReconciliationSection', 'تسوية الصرف الثلاثية');
            if (window.dataIngestReady)               ensureSection('dataIngestSection',               'رفع بيانات الأقسام');
            if (window.leakageMonitorReady)           ensureSection('leakageMonitorSection',           'مراقب التسرب المالي');
            if (window.hisMonthlyAuditReady)        ensureSection('hisMonthlyAuditSection',         'تدقيق HIS الشهري');
            if (window.revenueCycleClosingReady)    ensureSection('revenueCycleLedgerSection',      'دورة الإيراد الشهرية الكاملة');
            if (window.claimsAuditReady)            ensureSection('claimsAuditSection',             'مطابقة المطالبات بالإيرادات');
            if (window.decreeValueLeftReady)        ensureSection('decreeValueLeftSection',         'القيمة المتبقية بقرارات المريض');
            if (window.decreeDailyScanReady)        ensureSection('decreeDailyScanSection',          'متابعة حجز المرضي بالداي كير');
            if (window.decreeOpenTrackerReady)      ensureSection('decreeOpenTrackerSection',        'متابعة فتح القرارات المعلقة');
            if (window.decreeStatusTrackingReady)   ensureSection('decreeStatusTrackingSection',      'متابعة حالة الطلبات (SMC)');
            if (window.decreeTopupReady)            ensureSection('decreeTopupSection',               'متابعة الخطابات الإداريه');
            if (window.hioReviewReady)              ensureSection('hioReviewSection', 'مراجعة وإرسال فواتير الهيئة');
            if (window.refusedRepricingReady)       ensureSection('refusedRepricingSection',          'SMC Refused Bills Tracing');
            if (window.pendingBillingReconReady)    ensureSection('pendingBillingReconSection',       'مطابقة الخدمات المعلقة مع الفواتير');
            if (window.sfIntegrityReady)            ensureSection('sfIntegritySection',               'SMC-RUNS MONITOR');
            if (window.pipelineHealthReady)         ensureSection('pipelineHealthSection',           'SMC-RUNS-SUCCESSFUL MONITOR');
            if (window.pharmacyAuditReady)          ensureSection('pharmacyAuditSection',             'PHARMACIES-DISPENSING AUDIT');
            if (window.smcLiveReady)                ensureSection('smcLiveSection',                   'Live SMC-DASHBOARDS');
            if (window.patientFilesReady)           ensureSection('patientFilesSection',              'ملف المريض');
            if (window.revenueAuditEntryReady)      ensureSection('revenueauditentrySection',         'تدقيق الإيرادات — إدخال');
            if (window.revenueReconcileReady)       ensureSection('revenuereconcileSection',          'تدقيق الإيرادات — المطابقة');
            if (window.activityMonitorReady)        ensureSection('activityMonitorSection',           'سجل نشاط المستخدمين');
            if (_isOwner()) ensureSection('revenueauditSection', 'سجل تعديلات الإيرادات');

            await renderSidebar();

            // Wire every sidebar id into AppRouter now that SIDEBAR_BUTTONS and
            // navigateTo() both exist. This was previously defined but never
            // called, which meant AppRouter.go()/restoreFromUrl() had nothing
            // registered and silently did nothing. index.html calls
            // AppRouter.restoreFromUrl('dashboard') right after
            // initializeModules() resolves, so routes must be registered
            // before this function returns.
            _registerRoutes();

            if (document.getElementById('revenueByDeptChart')) initializeCharts();
            console.log('🎉 All modules ready');
                resolve();
            }, 2000);
        });
    }

    window.addEventListener('resize', () => {
        ['revenueByDeptChart','topDeptsChart'].forEach(id => {
            if (window.chartInstances[id]) try { window.chartInstances[id].resize(); } catch (_) {}
        });
    });

    window.initializeModules = initializeModules;
    window.getModuleStatus   = () => ({ ...loadedModules });
    console.log('✅ Loader v5 ready');
})();