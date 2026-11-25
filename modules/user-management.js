/**
 * User Management Module — OWNER ONLY
 *
 * v2: full per-user control over modules and the sub-parts inside them.
 *   • Per user: an "إدارة الصلاحيات" panel with a card per module (grouped
 *     like the sidebar). Tick a module to grant it, untick to revoke it.
 *     Modules with sub-parts (see MODULE_META in access-control.js) expose
 *     their own checkboxes / department scope under the card.
 *   • Anything that is not ticked is blocked for that user.
 *   • "ترحيل المستخدمين الحاليين" converts everyone's CURRENT access (role,
 *     case-management flags, department scope) into explicit grants in one
 *     click, so nothing breaks on deploy. Un-migrated users keep working on
 *     the legacy role rules until you migrate or save them.
 *   • The role dropdown stays (it is still the user's identity for in-module
 *     logic such as admin-only actions) but it no longer decides which
 *     modules appear — the grants do.
 *   • Requires access-control.js and the SQL in access_control_migration.sql.
 */
(function () {
    console.log('👥 User Management Module loading...');
    window.userManagementReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const OWNER_USER_ID = '9b8fa9a6-0567-4a93-8e21-d0f8bc098394';
    const AC = () => window.AccessControl;

    let allUsers = [];
    let allDepts = [];
    let draft = null;          // { userId, userName, grants, original }
    let draftSearch = '';
    let usersSearch = '';      // search box text (kept across reloads)
    let usersSort = 'newest';  // newest | name_asc | name_desc | admin_first | user_first

    function isOwner() {
        try {
            const part = (localStorage.getItem('access_token') || '').split('.')[1] || '';
            const p = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
            if ((p.sub || p.user_id) === OWNER_USER_ID) return true;
        } catch (e) {}
        return window.currentUser?.user?.id === OWNER_USER_ID;
    }
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };
    function esc(v) {
        return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }
    const clone = o => JSON.parse(JSON.stringify(o));

    /* ───────────────────────── section + sidebar ───────────────────────── */
    function createUserManagementSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        if (document.getElementById('userManagementSection')) return true;

        const userSection = document.createElement('div');
        userSection.id = 'userManagementSection';
        userSection.className = 'section hidden';
        userSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-2xl font-bold mb-6">👥 إدارة المستخدمين والصلاحيات</h2>
                <div class="mb-6 flex flex-wrap gap-2 justify-between items-center">
                    <div class="flex gap-2 flex-wrap">
                        <button onclick="window.refreshUsersList()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg">
                            <i class="ri-refresh-line"></i> تحديث القائمة
                        </button>
                        <button onclick="window.migrateAllUsersToGrants()" class="bg-amber-600 text-white px-4 py-2 rounded-lg hover:bg-amber-700">
                            <i class="ri-shuffle-line"></i> ترحيل المستخدمين الحاليين إلى الصلاحيات الجديدة
                        </button>
                    </div>
                </div>
                <div class="flex gap-2 mb-5 border-b">
                    <button id="umTabUsers" onclick="window.setUmTab('users')" class="um-tab px-4 py-2 text-sm font-semibold border-b-2 border-indigo-600 text-indigo-700"><i class="ri-user-line"></i> حسب المستخدم</button>
                    <button id="umTabModules" onclick="window.setUmTab('modules')" class="um-tab px-4 py-2 text-sm font-semibold border-b-2 border-transparent text-gray-500 hover:text-gray-700"><i class="ri-apps-2-line"></i> حسب الوحدة / الصفحة</button>
                </div>
                <div id="usersTableContainer" class="overflow-x-auto">
                    <div class="text-center text-gray-400 py-8">جاري تحميل المستخدمين...</div>
                </div>
                <div id="moduleViewContainer" class="hidden"></div>
                <div id="permModalRoot"></div>
            </div>`;
        mainContainer.appendChild(userSection);
        addSidebarButton();
        return true;
    }

    function addSidebarButton() {
        if (!isOwner()) return;
        const sidebar = findSidebarContainer();
        if (!sidebar) { setTimeout(addSidebarButton, 500); return; }
        if (document.querySelector('button[data-module="userMgmtSection"]')) return;
        const button = document.createElement('button');
        button.setAttribute('data-module', 'userMgmtSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>👥 إدارة المستخدمين</span><i class="ri-user-settings-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
            const section = document.getElementById('userManagementSection');
            if (section) { section.classList.remove('hidden'); loadUsersList(); }
        };
        sidebar.appendChild(button);
    }

    function findSidebarContainer() {
        const selectors = ['.w-64 .space-y-2', '.w-64.bg-white.shadow-md .p-4.space-y-2', '.p-4.space-y-2', '.sidebar-container'];
        for (const s of selectors) { const el = document.querySelector(s); if (el && el.children.length > 0) return el; }
        const b = document.querySelector('.sidebar-btn');
        return b && b.parentElement ? b.parentElement : null;
    }

    /* ───────────────────────── users list ───────────────────────── */
    async function loadUsersList() {
        const container = document.getElementById('usersTableContainer');
        if (!container) return;
        if (!isOwner()) { container.innerHTML = '<div class="text-center text-red-500 py-8">⛔ هذه الصفحة لمالك التطبيق فقط</div>'; return; }
        container.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin"></i> جاري تحميل المستخدمين...</div>';
        try {
            const [usersRes, deptsRes] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=*&order=created_at.desc`, { headers: hdrs() }),
                axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&order=name_ar.asc`, { headers: hdrs() }),
            ]);
            allUsers = usersRes.data || [];
            allDepts = deptsRes.data || [];
            window._allDepartmentsForUserMgmt = allDepts;
            if (!isOwner()) { container.innerHTML = '<div class="text-center text-red-500 py-8">⛔ هذه الصفحة لمالك التطبيق فقط</div>'; return; }
            if (!allUsers.length) { container.innerHTML = '<div class="text-center text-gray-400 py-8">لا يوجد مستخدمين</div>'; return; }
            displayUsersTable();
        } catch (e) {
            console.error('Error loading users:', e);
            container.innerHTML = `<div class="text-center text-red-500 py-8">خطأ: ${esc(e.response?.data?.message || e.message)}</div>`;
        }
    }

    function grantSummary(user) {
        const g = user.module_permissions;
        if (!g || typeof g !== 'object') return null;
        const total = AC().getModules().filter(m => !m.meta.hardOwnerOnly).length;
        const on = Object.keys(g).filter(id => g[id] && g[id].on && AC().getModule(id)).length;
        const fresh = AC().getModules().filter(m => !m.meta.hardOwnerOnly && !(m.id in g)).length;  // modules added after this user was saved
        return { on, total, fresh };
    }

    function displayUsersTable() {
        const container = document.getElementById('usersTableContainer');
        const permColumn = allUsers.some(u => 'module_permissions' in u);
        const migratedCount = allUsers.filter(u => u.module_permissions).length;

        container.innerHTML = `
            ${permColumn ? '' : `<div class="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
                ⚠ عمود <b>module_permissions</b> غير موجود في جدول profiles. شغّل ملف access_control_migration.sql في Supabase أولاً — حتى ذلك الحين يعمل النظام بالصلاحيات القديمة (حسب الدور) ولا يمكن حفظ الصلاحيات الجديدة.</div>`}
            <div class="mb-4 p-3 bg-blue-50 rounded-lg flex flex-wrap items-center justify-between gap-2">
                <span><strong>إجمالي المستخدمين:</strong> ${allUsers.length} &nbsp;|&nbsp; <strong>مُرحَّل للصلاحيات الجديدة:</strong> ${migratedCount}</span>
                <span class="text-xs text-gray-500">المستخدم غير المُرحَّل يعمل بقواعد الدور القديمة. بعد الترحيل/الحفظ يصبح الوصول <b>حصرياً</b> لما تعلّمه له فقط، وأي وحدة جديدة لا تظهر له إلا إذا أضفتها.</span>
            </div>
            <div class="mb-4 flex flex-wrap items-center gap-3">
                <div class="relative flex-1 min-w-[220px]">
                    <i class="ri-search-line absolute top-1/2 -translate-y-1/2 right-3 text-gray-400"></i>
                    <input id="usersSearchInput" type="text" value="${esc(usersSearch)}" oninput="window.setUsersSearch(this.value)"
                        placeholder="ابحث باسم المستخدم..." class="w-full p-2 pr-9 border rounded-lg text-sm" autocomplete="off">
                </div>
                <select id="usersSortSelect" onchange="window.setUsersSort(this.value)" class="p-2 border rounded-lg text-sm">
                    ${[['newest','الأحدث تسجيلاً'],['name_asc','الاسم: من أ إلى ي (A → Z)'],['name_desc','الاسم: من ي إلى أ (Z → A)'],['admin_first','المدراء (Admin) أولاً'],['user_first','المستخدمون العاديون أولاً']]
                        .map(([v, l]) => `<option value="${v}" ${usersSort === v ? 'selected' : ''}>${l}</option>`).join('')}
                </select>
                <span id="usersResultCount" class="text-xs text-gray-500"></span>
            </div>
            <div class="overflow-x-auto">
            <table class="w-full text-sm border">
                <thead class="bg-gray-100"><tr>
                    <th class="p-3 border text-right">#</th>
                    <th class="p-3 border text-right">الاسم</th>
                    <th class="p-3 border text-right">البريد الإلكتروني</th>
                    <th class="p-3 border text-right">الدور</th>
                    <th class="p-3 border text-right">الصلاحيات</th>
                    <th class="p-3 border text-right">الحالة</th>
                    <th class="p-3 border text-right">تاريخ التسجيل</th>
                    <th class="p-3 border text-right">إجراءات</th>
                </tr></thead>
                <tbody id="usersTableBody"></tbody>
            </table>
            </div>
            `;
        renderUsersRows();
        renderModuleView();
    }

    /* ───────────────────────── search + sort ───────────────────────── */
    const SORT_COLLATOR = new Intl.Collator(['ar', 'en'], { sensitivity: 'base', numeric: true });
    const userName = u => u.full_name || u.username || u.email || '';
    const isAdminUser = u => u.id === OWNER_USER_ID || u.role === 'admin';
    // lowercase + unify Arabic letter variants + drop diacritics so "احمد" finds "أحمد"
    const norm = s => String(s ?? '').toLowerCase()
        .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
        .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();

    function getVisibleUsers() {
        const q = norm(usersSearch);
        let list = allUsers.filter(u => !q || norm(userName(u)).includes(q) || norm(u.username).includes(q) || norm(u.email).includes(q));
        const byName = (a, b) => SORT_COLLATOR.compare(userName(a), userName(b));
        switch (usersSort) {
            case 'name_asc':   list = [...list].sort(byName); break;
            case 'name_desc':  list = [...list].sort((a, b) => byName(b, a)); break;
            case 'admin_first': list = [...list].sort((a, b) => (isAdminUser(b) - isAdminUser(a)) || byName(a, b)); break;
            case 'user_first':  list = [...list].sort((a, b) => (isAdminUser(a) - isAdminUser(b)) || byName(a, b)); break;
            default: break; // 'newest' = order returned by the query (created_at desc)
        }
        return list;
    }

    window.setUsersSearch = v => { usersSearch = v || ''; renderUsersRows(); };
    window.setUsersSort = v => { usersSort = v || 'newest'; renderUsersRows(); };

    function renderUsersRows() {
        const tbody = document.getElementById('usersTableBody');
        if (!tbody) return;
        const list = getVisibleUsers();
        const count = document.getElementById('usersResultCount');
        if (count) count.textContent = (usersSearch.trim() ? `${list.length} من ${allUsers.length}` : '');
        if (!list.length) {
            tbody.innerHTML = '<tr><td colspan="8" class="p-6 text-center text-gray-400">لا توجد نتائج مطابقة للبحث</td></tr>';
            return;
        }

        tbody.innerHTML = list.map((user, i) => {
            const owner = user.id === OWNER_USER_ID;
            const s = grantSummary(user);
            const permCell = owner
                ? '<span class="text-xs px-2 py-1 rounded-full bg-emerald-100 text-emerald-700 font-semibold">👑 المالك — وصول كامل</span>'
                : `<div class="space-y-1">
                      ${s ? `<span class="text-xs px-2 py-1 rounded-full bg-indigo-100 text-indigo-700 font-semibold">${s.on} من ${s.total} وحدة</span>${s.fresh ? ` <span class="text-xs px-2 py-1 rounded-full bg-amber-100 text-amber-700 font-semibold" title="وحدات أُضيفت للتطبيق ولم تُراجَع لهذا المستخدم">${s.fresh} جديدة</span>` : ''}`
                          : '<span class="text-xs px-2 py-1 rounded-full bg-gray-100 text-gray-600">قديم — حسب الدور</span>'}
                      <div><button onclick="window.openPermissionsPanel('${esc(user.id)}')" class="text-xs bg-indigo-600 hover:bg-indigo-700 text-white px-2 py-1 rounded"><i class="ri-shield-keyhole-line"></i> إدارة الصلاحيات</button></div>
                   </div>`;
            return `
            <tr class="border-b hover:bg-gray-50 ${owner ? 'bg-emerald-50' : ''}">
                <td class="p-3 border">${i + 1}</td>
                <td class="p-3 border font-semibold">${esc(user.full_name || user.username || '-')}</td>
                <td class="p-3 border text-xs">${esc(user.email || '-')}</td>
                <td class="p-3 border">
                    <select onchange="window.updateUserRoleField('${esc(user.id)}', this.value)" class="p-1 border rounded text-sm w-full" ${owner ? 'disabled' : ''}>
                        ${[['admin','مدير (Admin)'],['manager','مشرف (Manager)'],['supervisor','مراقب (Supervisor)'],['staff','موظف (Staff)'],['user','مستخدم (User)'],['viewer','👁 مشاهد (Viewer)'],['rcm_authorizer','💳 مُفوِّض RCM']]
                            .map(([v, l]) => `<option value="${v}" ${user.role === v ? 'selected' : ''}>${l}</option>`).join('')}
                    </select>
                </td>
                <td class="p-3 border">${permCell}</td>
                <td class="p-3 border">
                    <button onclick="window.toggleUserStatusField('${esc(user.id)}', ${!user.is_active})" class="${user.is_active ? 'text-green-600' : 'text-red-600'} px-2 py-1 rounded text-sm" ${owner ? 'disabled' : ''}>
                        ${user.is_active ? '🟢 نشط' : '🔴 غير نشط'}
                    </button>
                </td>
                <td class="p-3 border text-xs">${user.created_at ? new Date(user.created_at).toLocaleDateString('ar-EG') : '-'}</td>
                <td class="p-3 border">
                    ${owner ? '' : `<button onclick="window.deleteUserField('${esc(user.id)}')" class="text-red-500 hover:text-red-700 text-sm"><i class="ri-delete-bin-line"></i> حذف</button>`}
                </td>
            </tr>`;
        }).join('');
    }

    /* ───────────────────────── permissions panel ───────────────────────── */
    // Fills in any missing sub-part keys. A feature flagged `grandfather: true` in MODULE_META
    // (e.g. dashboard "compare") counts as ON for users saved before the feature existed, so
    // deploying never silently removes something they already had; once saved it is explicit.
    function ensureEntry(grants, m) {
        if (!grants[m.id]) grants[m.id] = { on: false };
        const e = grants[m.id];
        if (m.meta.features) {
            if (!e.features) e.features = {};
            m.meta.features.forEach(f => { if (typeof e.features[f.key] !== 'boolean') e.features[f.key] = !!f.grandfather; });
        }
        if (m.meta.departments && e.departments === undefined) e.departments = null;
        return e;
    }
    function ensureDraftEntry(m) { return ensureEntry(draft.grants, m); }

    function openPermissionsPanel(userId) {
        if (!isOwner() || userId === OWNER_USER_ID) return;
        const user = allUsers.find(u => u.id === userId);
        if (!user) return;
        const migrated = !!user.module_permissions;
        const grants = clone(migrated ? user.module_permissions : AC().buildLegacyGrants(user));
        draft = { userId, userName: user.full_name || user.email || '', grants, migrated, known: new Set(migrated ? Object.keys(user.module_permissions) : []) };
        draftSearch = '';
        AC().getModules().forEach(m => { if (!m.meta.hardOwnerOnly) ensureDraftEntry(m); });
        renderPermissionsPanel();
    }

    function permCounts() {
        const mods = AC().getModules().filter(m => !m.meta.hardOwnerOnly);
        return { on: mods.filter(m => draft.grants[m.id]?.on).length, total: mods.length };
    }

    function moduleCardHtml(m) {
        const e = draft.grants[m.id];
        const on = !!e.on;
        let extra = '';
        if (on && m.meta.features) {
            extra += `<div class="mt-2 pt-2 border-t border-dashed space-y-1">
                <div class="text-[11px] text-gray-500 font-semibold">أجزاء داخل الوحدة</div>
                ${m.meta.features.map(f => `
                <label class="flex items-center gap-2 text-xs cursor-pointer">
                    <input type="checkbox" class="w-4 h-4 accent-indigo-600" ${e.features?.[f.key] ? 'checked' : ''}
                           onchange="window._permSetFeature('${m.id}','${f.key}',this.checked)">
                    <span>${esc(f.label)}</span>
                </label>`).join('')}
            </div>`;
        }
        if (on && m.meta.departments) {
            const all = e.departments === null || e.departments === undefined;
            extra += `<div class="mt-2 pt-2 border-t border-dashed">
                <div class="text-[11px] text-gray-500 font-semibold mb-1">نطاق الأقسام</div>
                <label class="flex items-center gap-2 text-xs cursor-pointer"><input type="radio" name="deptscope-${m.id}" ${all ? 'checked' : ''} onchange="window._permSetDeptMode('${m.id}', 'all')"> كل الأقسام</label>
                <label class="flex items-center gap-2 text-xs cursor-pointer"><input type="radio" name="deptscope-${m.id}" ${all ? '' : 'checked'} onchange="window._permSetDeptMode('${m.id}', 'some')"> أقسام محددة فقط</label>
                ${all ? '' : `<div class="mt-1 max-h-40 overflow-y-auto border rounded p-2 bg-white space-y-1">
                    ${allDepts.map(d => `<label class="flex items-center gap-2 text-xs cursor-pointer">
                        <input type="checkbox" class="w-4 h-4 accent-indigo-600" ${e.departments.map(Number).includes(Number(d.id)) ? 'checked' : ''}
                               onchange="window._permSetDept('${m.id}', ${Number(d.id)}, this.checked)"> ${esc(d.name_ar)}</label>`).join('')}
                </div>`}
                <div class="text-[10px] text-gray-400 mt-1">${esc(m.meta.departmentsNote || '')}</div>
            </div>`;
        }
        return `
        <div class="border rounded-xl p-3 ${on ? 'border-indigo-400 bg-indigo-50' : 'bg-white'}" data-mod="${m.id}">
            <label class="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" class="w-5 h-5 accent-indigo-600" ${on ? 'checked' : ''} onchange="window._permToggleModule('${m.id}', this.checked)">
                <i class="${esc(m.icon)} text-lg ${on ? 'text-indigo-600' : 'text-gray-400'}"></i>
                <span class="text-sm font-semibold ${on ? 'text-gray-900' : 'text-gray-500'}">${esc(m.title)}</span>
                ${draft.migrated && !draft.known.has(m.id) ? '<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 font-bold">جديد</span>' : ''}
            </label>
            ${extra}
        </div>`;
    }

    function renderPermissionsPanel() {
        const root = document.getElementById('permModalRoot');
        if (!root || !draft) return;
        const q = draftSearch.trim().toLowerCase();
        const mods = AC().getModules().filter(m => !m.meta.hardOwnerOnly);
        const groupsList = AC().getGroups();
        const seen = new Set();
        const sections = groupsList.map(g => {
            const list = mods.filter(m => g.ids.includes(m.id) && (!q || m.title.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)));
            list.forEach(m => seen.add(m.id));
            return { label: g.label, icon: g.icon, id: g.id, list };
        });
        const rest = mods.filter(m => !seen.has(m.id) && (!q || m.title.toLowerCase().includes(q)));
        if (rest.length) sections.push({ label: 'أخرى', icon: 'ri-more-line', id: 'other', list: rest });

        const c = permCounts();
        const otherUsers = allUsers.filter(u => u.id !== draft.userId && u.id !== OWNER_USER_ID);

        root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-start justify-center bg-black bg-opacity-50 overflow-y-auto py-6" dir="rtl">
            <div class="bg-white rounded-2xl shadow-2xl w-full max-w-5xl mx-4">
                <div class="p-5 border-b flex flex-wrap items-center justify-between gap-3 sticky top-0 bg-white rounded-t-2xl z-10">
                    <div>
                        <h3 class="text-lg font-bold">🛡 صلاحيات: ${esc(draft.userName)}</h3>
                        <p class="text-xs text-gray-500 mt-1">${draft.migrated ? 'صلاحيات مُرحَّلة (حصرية)' : 'المستخدم يعمل حالياً بالقواعد القديمة — الحفظ سيحوّله للصلاحيات الحصرية الجديدة'} · الوحدات الممنوحة: <b id="permCount">${c.on} / ${c.total}</b></p>
                    </div>
                    <div class="flex flex-wrap gap-2 items-center">
                        <input type="text" placeholder="🔍 بحث عن وحدة" value="${esc(draftSearch)}" oninput="window._permSearch(this.value)" class="border rounded-lg px-3 py-1.5 text-sm">
                        <button onclick="window._permAll(true)"  class="px-3 py-1.5 border rounded-lg text-sm hover:bg-gray-50">تحديد الكل</button>
                        <button onclick="window._permAll(false)" class="px-3 py-1.5 border rounded-lg text-sm hover:bg-gray-50">إلغاء الكل</button>
                        <button onclick="window._permResetLegacy()" class="px-3 py-1.5 border rounded-lg text-sm hover:bg-gray-50" title="يعيد الصلاحيات لما يتيحه دور المستخدم الحالي">↺ افتراضي الدور</button>
                        <select onchange="window._permCopyFrom(this.value); this.value=''" class="border rounded-lg px-2 py-1.5 text-sm">
                            <option value="">📋 نسخ من مستخدم…</option>
                            ${otherUsers.map(u => `<option value="${esc(u.id)}">${esc(u.full_name || u.email)}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div class="p-5 space-y-6">
                    ${sections.filter(s => s.list.length).map(s => `
                    <div>
                        <div class="flex items-center justify-between mb-2">
                            <h4 class="font-bold text-gray-700 flex items-center gap-2"><i class="${esc(s.icon)}"></i> ${esc(s.label)}</h4>
                            <span class="text-xs space-x-2 space-x-reverse">
                                <button class="text-indigo-600 hover:underline" onclick="window._permGroup('${s.id}', true)">تحديد المجموعة</button>
                                <button class="text-gray-500 hover:underline" onclick="window._permGroup('${s.id}', false)">إلغاء المجموعة</button>
                            </span>
                        </div>
                        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">${s.list.map(moduleCardHtml).join('')}</div>
                    </div>`).join('') || '<div class="text-center text-gray-400 py-8">لا توجد وحدات مطابقة</div>'}
                </div>
                <div class="p-4 border-t flex justify-end gap-3 sticky bottom-0 bg-white rounded-b-2xl">
                    <button onclick="window._permCancel()" class="px-4 py-2 border rounded-lg text-sm hover:bg-gray-50">إلغاء</button>
                    <button onclick="window._permSave()" class="px-5 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700"><i class="ri-save-line"></i> حفظ الصلاحيات</button>
                </div>
            </div>
        </div>`;
    }

    function applyModuleOn(grants, m, on) {
        const e = ensureEntry(grants, m);
        e.on = !!on;
        if (on && m.meta.features && !Object.values(e.features).some(Boolean)) m.meta.features.forEach(f => { e.features[f.key] = !!f.def; });
        if (!on && m.meta.features) m.meta.features.forEach(f => { e.features[f.key] = false; });
    }
    function setModuleOn(m, on) { applyModuleOn(draft.grants, m, on); }

    window._permToggleModule = (id, on) => { setModuleOn(AC().getModule(id), on); renderPermissionsPanel(); };
    window._permSetFeature = (id, key, on) => { draft.grants[id].features[key] = !!on; };
    window._permSetDeptMode = (id, mode) => { draft.grants[id].departments = mode === 'all' ? null : []; renderPermissionsPanel(); };
    window._permSetDept = (id, deptId, on) => {
        const e = draft.grants[id];
        const set = new Set((e.departments || []).map(Number));
        on ? set.add(Number(deptId)) : set.delete(Number(deptId));
        e.departments = [...set];
    };
    window._permAll = on => { AC().getModules().filter(m => !m.meta.hardOwnerOnly).forEach(m => setModuleOn(m, on)); renderPermissionsPanel(); };
    window._permGroup = (gid, on) => {
        const g = AC().getGroups().find(x => x.id === gid);
        const ids = g ? g.ids : AC().getModules().filter(m => m.groupId === 'other').map(m => m.id);
        ids.forEach(id => { const m = AC().getModule(id); if (m && !m.meta.hardOwnerOnly) setModuleOn(m, on); });
        renderPermissionsPanel();
    };
    window._permSearch = v => { draftSearch = v; renderPermissionsPanel(); const i = document.querySelector('#permModalRoot input[type=text]'); if (i) { i.focus(); i.setSelectionRange(v.length, v.length); } };
    window._permResetLegacy = () => {
        const user = allUsers.find(u => u.id === draft.userId);
        draft.grants = clone(AC().buildLegacyGrants(user));
        AC().getModules().forEach(m => { if (!m.meta.hardOwnerOnly) ensureDraftEntry(m); });
        renderPermissionsPanel();
    };
    window._permCopyFrom = srcId => {
        if (!srcId) return;
        const src = allUsers.find(u => u.id === srcId);
        if (!src) return;
        draft.grants = clone(src.module_permissions || AC().buildLegacyGrants(src));
        AC().getModules().forEach(m => { if (!m.meta.hardOwnerOnly) ensureDraftEntry(m); });
        renderPermissionsPanel();
        toast('تم نسخ الصلاحيات — اضغط "حفظ" لتطبيقها', 'info');
    };
    window._permCancel = () => { draft = null; const r = document.getElementById('permModalRoot'); if (r) r.innerHTML = ''; };

    // keep only known, non-owner-only modules; hard-owner modules can never be granted
    function normalizeGrants(grants) {
        const out = {};
        AC().getModules().forEach(m => {
            if (m.meta.hardOwnerOnly) return;
            const e = grants[m.id];
            if (!e) return;
            const entry = { on: !!e.on };
            if (m.meta.features) { entry.features = {}; m.meta.features.forEach(f => { entry.features[f.key] = !!(e.on && e.features?.[f.key]); }); }
            if (m.meta.departments) entry.departments = Array.isArray(e.departments) ? e.departments.map(Number) : null;
            out[m.id] = entry;
        });
        return out;
    }

    window._permSave = async () => {
        if (!draft || !isOwner()) return;
        // department scope "specific" with nothing ticked would silently mean "all" in the legacy column — refuse
        for (const m of AC().getModules()) {
            const e = draft.grants[m.id];
            if (m.meta.departments && e && e.on && Array.isArray(e.departments) && !e.departments.length) {
                toast(`❌ ${m.title}: اخترت "أقسام محددة" دون تحديد أي قسم`, 'error');
                return;
            }
        }
        const out = normalizeGrants(draft.grants);
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${draft.userId}`,
                { module_permissions: out, ...AC().syncColumnsFor(out) }, { headers: hdrs() });
            toast('✅ تم حفظ صلاحيات المستخدم — تسري عند فتح التطبيق/تحديث الصفحة لدى المستخدم', 'success');
            window._permCancel();
            loadUsersList();
        } catch (e) {
            const msg = e.response?.data?.message || e.message;
            toast('❌ تعذر الحفظ: ' + msg + (/module_permissions/.test(msg || '') ? ' — شغّل access_control_migration.sql' : ''), 'error');
        }
    };

    /* ───────────────────────── by-module view ─────────────────────────
     * Pick ONE module/page → see exactly who has it, with its sub-parts (e.g. Dashboard →
     * "Period comparison + PowerPoint"), and grant / revoke / toggle sub-parts per user.
     * Every action writes the same module_permissions JSON the per-user panel writes. */
    let umTab = 'users';
    let modSel = '';
    let modSearch = '';
    let modAddSearch = '';

    const grantsOf = u => u.module_permissions || AC().buildLegacyGrants(u);
    const featOn = (e, f) => (typeof e?.features?.[f.key] === 'boolean') ? e.features[f.key] : !!f.grandfather;
    const hasModule = (u, m) => !!grantsOf(u)[m.id]?.on;
    const nonOwnerUsers = () => allUsers.filter(u => u.id !== OWNER_USER_ID);
    const grantableModules = () => AC().getModules().filter(m => !m.meta.hardOwnerOnly);

    window.setUmTab = tab => {
        umTab = tab;
        const on = 'um-tab px-4 py-2 text-sm font-semibold border-b-2 border-indigo-600 text-indigo-700';
        const off = 'um-tab px-4 py-2 text-sm font-semibold border-b-2 border-transparent text-gray-500 hover:text-gray-700';
        document.getElementById('umTabUsers').className = tab === 'users' ? on : off;
        document.getElementById('umTabModules').className = tab === 'modules' ? on : off;
        document.getElementById('usersTableContainer').classList.toggle('hidden', tab !== 'users');
        document.getElementById('moduleViewContainer').classList.toggle('hidden', tab !== 'modules');
        if (tab === 'modules') renderModuleView();
    };

    function renderModuleView() {
        const root = document.getElementById('moduleViewContainer');
        if (!root) return;
        if (!AC() || !allUsers.length) { root.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد بيانات — اضغط تحديث القائمة</div>'; return; }
        const mods = grantableModules();
        const seen = new Set();
        const groups = AC().getGroups().map(g => ({ label: g.label, list: mods.filter(m => g.ids.includes(m.id)) }));
        groups.forEach(g => g.list.forEach(m => seen.add(m.id)));
        const rest = mods.filter(m => !seen.has(m.id));
        if (rest.length) groups.push({ label: 'أخرى', list: rest });
        const opt = m => `<option value="${esc(m.id)}" ${m.id === modSel ? 'selected' : ''}>${esc(m.title)} (${nonOwnerUsers().filter(u => hasModule(u, m)).length})</option>`;

        const m = modSel && AC().getModule(modSel);
        let body = '<div class="text-center text-gray-400 py-10"><i class="ri-arrow-up-line text-2xl"></i><div class="mt-1">اختر وحدة لعرض من يملك الوصول إليها</div></div>';
        if (m && !m.meta.hardOwnerOnly) {
            const withAcc = nonOwnerUsers().filter(u => hasModule(u, m));
            const featSummary = (m.meta.features || []).map(f => {
                const n = withAcc.filter(u => featOn(grantsOf(u)[m.id], f)).length;
                return `<span class="text-xs px-2 py-1 rounded-full bg-violet-100 text-violet-700 font-semibold">${esc(f.label)}: ${n} من ${withAcc.length}</span>`;
            }).join(' ');
            body = `
            <div class="p-3 bg-indigo-50 border border-indigo-200 rounded-lg mb-4 flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2"><i class="${esc(m.icon)} text-xl text-indigo-600"></i><b>${esc(m.title)}</b>
                    <span class="text-xs px-2 py-1 rounded-full bg-indigo-600 text-white">${withAcc.length} مستخدم لديهم الوصول</span></div>
                <div class="flex flex-wrap gap-1">${featSummary}</div>
            </div>
            <div class="grid lg:grid-cols-3 gap-4">
                <div class="lg:col-span-2">
                    <input type="text" placeholder="🔍 بحث داخل مستخدمي هذه الوحدة" value="${esc(modSearch)}" oninput="window._mvSearch(this.value)" class="border rounded-lg px-3 py-1.5 text-sm w-full mb-2" autocomplete="off">
                    <div id="mvRows" class="space-y-2"></div>
                </div>
                <div>
                    <div class="font-bold text-sm mb-2 text-gray-700"><i class="ri-user-add-line"></i> منح الوصول لمستخدمين</div>
                    <input type="text" placeholder="🔍 بحث عن مستخدم" value="${esc(modAddSearch)}" oninput="window._mvAddSearch(this.value)" class="border rounded-lg px-3 py-1.5 text-sm w-full mb-2" autocomplete="off">
                    <div id="mvAddList" class="space-y-1 max-h-[28rem] overflow-y-auto"></div>
                </div>
            </div>`;
        }
        root.innerHTML = `
            <div class="mb-4 flex flex-wrap items-center gap-3">
                <select onchange="window._mvSelect(this.value)" class="p-2 border rounded-lg text-sm min-w-[260px]">
                    <option value="">— اختر وحدة / صفحة —</option>
                    ${groups.filter(g => g.list.length).map(g => `<optgroup label="${esc(g.label)}">${g.list.map(opt).join('')}</optgroup>`).join('')}
                </select>
                <span class="text-xs text-gray-500">الرقم بين القوسين = عدد المستخدمين الذين يملكون الوحدة (المالك يملك كل شيء ولا يُحسب)</span>
            </div>${body}`;
        renderMvRows(); renderMvAddList();
    }

    function renderMvRows() {
        const el = document.getElementById('mvRows');
        const m = modSel && AC().getModule(modSel);
        if (!el || !m) return;
        const q = norm(modSearch);
        const list = nonOwnerUsers().filter(u => hasModule(u, m) && (!q || norm(userName(u)).includes(q) || norm(u.email).includes(q)))
            .sort((a, b) => SORT_COLLATOR.compare(userName(a), userName(b)));
        if (!list.length) { el.innerHTML = '<div class="p-6 text-center text-gray-400 border rounded-lg">لا يوجد مستخدمون</div>'; return; }
        el.innerHTML = list.map(u => {
            const e = grantsOf(u)[m.id];
            const legacy = !u.module_permissions;
            const feats = (m.meta.features || []).map(f => `
                <label class="flex items-center gap-2 text-xs cursor-pointer">
                    <input type="checkbox" class="w-4 h-4 accent-indigo-600" ${featOn(e, f) ? 'checked' : ''} onchange="window._mvFeature('${esc(u.id)}','${esc(f.key)}',this.checked)">
                    <span>${esc(f.label)}</span></label>`).join('');
            let scope = '';
            if (m.meta.departments) {
                const all = e.departments == null;
                const names = all ? 'كل الأقسام' : (e.departments || []).map(id => allDepts.find(d => Number(d.id) === Number(id))?.name_ar || id).join('، ');
                scope = `<div class="text-xs text-gray-500">النطاق: <b>${esc(names)}</b> <button class="text-indigo-600 hover:underline" onclick="window.openPermissionsPanel('${esc(u.id)}')">تعديل</button></div>`;
            }
            return `<div class="border rounded-lg p-3 bg-white flex flex-wrap items-start justify-between gap-3">
                <div class="min-w-[180px]">
                    <div class="font-semibold text-sm">${esc(userName(u) || '-')} ${u.is_active ? '' : '<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-600">غير نشط</span>'}
                        ${legacy ? '<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-600" title="يعمل بقواعد الدور القديمة">قديم</span>' : ''}</div>
                    <div class="text-xs text-gray-500">${esc(u.email || '')} · ${esc(u.role || '')}</div>
                    ${scope}
                </div>
                <div class="space-y-1 flex-1 min-w-[200px]">${feats}</div>
                <button onclick="window._mvRemove('${esc(u.id)}')" class="text-xs px-3 py-1.5 rounded-lg border border-red-300 text-red-600 hover:bg-red-50"><i class="ri-user-unfollow-line"></i> إزالة الوصول</button>
            </div>`;
        }).join('');
    }

    function renderMvAddList() {
        const el = document.getElementById('mvAddList');
        const m = modSel && AC().getModule(modSel);
        if (!el || !m) return;
        const q = norm(modAddSearch);
        const list = nonOwnerUsers().filter(u => !hasModule(u, m) && (!q || norm(userName(u)).includes(q) || norm(u.email).includes(q)))
            .sort((a, b) => SORT_COLLATOR.compare(userName(a), userName(b)));
        el.innerHTML = list.length ? list.map(u => `
            <div class="flex items-center justify-between gap-2 border rounded-lg px-2 py-1.5 bg-white">
                <div class="min-w-0"><div class="text-sm truncate">${esc(userName(u) || '-')}</div><div class="text-[11px] text-gray-400 truncate">${esc(u.role || '')}</div></div>
                <button onclick="window._mvGrant('${esc(u.id)}')" class="text-xs px-2 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 whitespace-nowrap"><i class="ri-add-line"></i> منح</button>
            </div>`).join('') : '<div class="p-4 text-center text-xs text-gray-400 border rounded-lg">كل المستخدمين لديهم الوصول</div>';
    }

    // one write path for every by-module action
    async function mutateUserGrants(userId, fn, okMsg) {
        if (!isOwner() || userId === OWNER_USER_ID) return;
        const u = allUsers.find(x => x.id === userId);
        if (!u) return;
        if (!u.module_permissions && !confirm(`"${userName(u)}" يعمل حالياً بقواعد الدور القديمة.\nهذا التعديل سيحوّله إلى الصلاحيات الصريحة (مع الاحتفاظ بكل ما يصل إليه اليوم). متابعة؟`)) { renderModuleView(); return; }
        const grants = clone(grantsOf(u));
        grantableModules().forEach(m => ensureEntry(grants, m));
        fn(grants);
        const out = normalizeGrants(grants);
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, { module_permissions: out, ...AC().syncColumnsFor(out) }, { headers: hdrs() });
            u.module_permissions = out;
            Object.assign(u, AC().syncColumnsFor(out));
            toast(okMsg, 'success');
        } catch (e) {
            const msg = e.response?.data?.message || e.message;
            toast('❌ تعذر الحفظ: ' + msg, 'error');
        }
        renderUsersRows(); renderModuleView();
    }

    window._mvSelect = id => { modSel = id; modSearch = ''; modAddSearch = ''; renderModuleView(); };
    window._mvSearch = v => { modSearch = v; renderMvRows(); };
    window._mvAddSearch = v => { modAddSearch = v; renderMvAddList(); };
    window._mvGrant = id => { const m = AC().getModule(modSel); mutateUserGrants(id, g => applyModuleOn(g, m, true), '✅ تم منح الوصول'); };
    window._mvRemove = id => {
        const m = AC().getModule(modSel); const u = allUsers.find(x => x.id === id);
        if (!confirm(`إزالة وصول "${userName(u)}" إلى "${m.title}"؟`)) return;
        mutateUserGrants(id, g => applyModuleOn(g, m, false), '✅ تمت إزالة الوصول');
    };
    window._mvFeature = (id, key, on) => {
        const m = AC().getModule(modSel);
        mutateUserGrants(id, g => { g[m.id].features[key] = !!on; }, on ? '✅ تم منح الجزء' : '✅ تم سحب الجزء');
    };

    /* ───────────────────────── one-click migration ───────────────────────── */
    async function migrateAllUsersToGrants() {
        if (!isOwner()) return;
        if (!allUsers.length) await loadUsersList();
        const targets = allUsers.filter(u => u.id !== OWNER_USER_ID && !u.module_permissions);
        if (!targets.length) { toast('كل المستخدمين مُرحَّلون بالفعل', 'info'); return; }
        if (!confirm(`سيتم تحويل صلاحيات ${targets.length} مستخدم الحالية (حسب الدور/الأعلام/الأقسام) إلى صلاحيات صريحة بدون تغيير ما يصلون إليه اليوم.\n\nملاحظة: وحدة "متابعة حالة الطلبات (SMC)" ستكون للمالك فقط.\n\nمتابعة؟`)) return;
        let ok = 0, failed = 0;
        for (const u of targets) {
            try {
                await axios.patch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${u.id}`,
                    { module_permissions: AC().buildLegacyGrants(u) }, { headers: hdrs() });
                ok++;
            } catch (e) { failed++; console.error('migrate failed for', u.id, e.response?.data || e.message); }
        }
        toast(failed ? `⚠ تم ترحيل ${ok}، وفشل ${failed} (راجع الكونسول / شغّل ملف SQL)` : `✅ تم ترحيل ${ok} مستخدم بنجاح`, failed ? 'error' : 'success');
        loadUsersList();
    }

    /* ───────────────────────── existing simple actions ───────────────────────── */
    async function updateUserRoleField(userId, newRole) {
        if (!isOwner() || userId === OWNER_USER_ID) return;
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, { role: newRole }, { headers: hdrs() });
            toast('✅ تم تحديث دور المستخدم', 'success');
            loadUsersList();
        } catch (e) { toast('❌ خطأ في تحديث الدور', 'error'); }
    }
    async function toggleUserStatusField(userId, newStatus) {
        if (!isOwner() || userId === OWNER_USER_ID) return;
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, { is_active: newStatus }, { headers: hdrs() });
            toast(`✅ تم ${newStatus ? 'تفعيل' : 'تعطيل'} المستخدم`, 'success');
            loadUsersList();
        } catch (e) { toast('❌ خطأ في تغيير الحالة', 'error'); }
    }
    async function deleteUserField(userId) {
        if (!isOwner() || userId === OWNER_USER_ID) return;
        if (!confirm('⚠️ هل أنت متأكد من حذف هذا المستخدم؟')) return;
        try {
            await axios.delete(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, { headers: hdrs() });
            toast('✅ تم حذف المستخدم', 'success');
            loadUsersList();
        } catch (e) { toast('❌ خطأ في حذف المستخدم', 'error'); }
    }

    window.refreshUsersList = loadUsersList;
    window.updateUserRoleField = updateUserRoleField;
    window.toggleUserStatusField = toggleUserStatusField;
    window.deleteUserField = deleteUserField;
    window.openPermissionsPanel = openPermissionsPanel;
    window.migrateAllUsersToGrants = migrateAllUsersToGrants;
    // kept so any old inline handler / other module that still calls it doesn't throw
    window.toggleCaseManagerFlag = () => toast('تم نقل هذه الصلاحية إلى "إدارة الصلاحيات" (وحدة Case Management)', 'info');
    window.openDeptAssignModal = (id) => openPermissionsPanel(id);
    window.closeDeptAssignModal = () => {};
    window.saveDeptAssignment = () => {};

    function init() {
        try {
            createUserManagementSection();
            window.userManagementReady = true;
            console.log('✅ User Management Module ready');
        } catch (e) {
            console.error('❌ User Management Module failed:', e);
            window.userManagementReady = false;
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();