/**
 * User Management Module - Admin only
 * CLEAN VERSION - Loads users from profiles table
 */

(function() {
    console.log('👥 User Management Module loading...');
    
    window.userManagementReady = false;
    
    let allUsers = [];

    // OWNER-ONLY module: every entry point and every write below is gated on this.
    const OWNER_USER_ID = '9b8fa9a6-0567-4a93-8e21-d0f8bc098394';
    function isOwner() {
        try {
            const part = (localStorage.getItem('access_token') || '').split('.')[1] || '';
            const p = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
            if ((p.sub || p.user_id) === OWNER_USER_ID) return true;
        } catch (e) {}
        return window.currentUser?.user?.id === OWNER_USER_ID;
    }
    
    function createUserManagementSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        
        if (document.getElementById('userManagementSection')) return true;
        
        const userSection = document.createElement('div');
        userSection.id = 'userManagementSection';
        userSection.className = 'section hidden';
        userSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-2xl font-bold mb-6">👥 إدارة المستخدمين</h2>
                
                <div class="mb-6 flex justify-between items-center">
                    <button onclick="window.refreshUsersList()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg">
                        <i class="ri-refresh-line"></i> تحديث القائمة
                    </button>
                </div>
                
                <div id="usersTableContainer" class="overflow-x-auto">
                    <div class="text-center text-gray-400 py-8">جاري تحميل المستخدمين...</div>
                </div>
            </div>
        `;
        
        mainContainer.appendChild(userSection);
        console.log('✅ User Management section created');
        
        addSidebarButton();
        
        return true;
    }
    
    function addSidebarButton() {
        // User Management is admin-only — skip adding the button for other roles
        if (!isOwner()) {
            console.log('👥 User Management sidebar button skipped — not the app owner');
            return;
        }
        const sidebar = findSidebarContainer();
        if (!sidebar) {
            setTimeout(addSidebarButton, 500);
            return;
        }
        
        if (document.querySelector('button[data-module="userMgmtSection"]')) return;
        
        const button = document.createElement('button');
        button.setAttribute('data-module', 'userMgmtSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>👥 إدارة المستخدمين</span><i class="ri-user-settings-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
            const section = document.getElementById('userManagementSection');
            if (section) {
                section.classList.remove('hidden');
                loadUsersList();
            }
        };
        sidebar.appendChild(button);
        console.log('✅ Added sidebar button: إدارة المستخدمين');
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
    
    async function loadUsersList() {
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        const container = document.getElementById('usersTableContainer');
        container.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin"></i> جاري تحميل المستخدمين...</div>';
        
        // Only admin can reach this page — check BEFORE fetching anything
        if (!isOwner()) {
            container.innerHTML = '<div class="text-center text-red-500 py-8">⛔ هذه الصفحة لمالك التطبيق فقط</div>';
            return;
        }
        
        try {
            const [usersRes, deptsRes] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=*&order=created_at.desc`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&order=name_ar.asc`, { headers })
            ]);
            
            allUsers = usersRes.data;
            const depts = deptsRes.data || [];
            window._allDepartmentsForUserMgmt = depts;
            
            // Only admin can reach this page — double-check
            if (!isOwner()) {
                container.innerHTML = '<div class="text-center text-red-500 py-8">⛔ هذه الصفحة لمالك التطبيق فقط</div>';
                return;
            }
            
            if (allUsers.length === 0) {
                container.innerHTML = '<div class="text-center text-gray-400 py-8">لا يوجد مستخدمين</div>';
                return;
            }
            
            displayUsersTable(depts);
        } catch(e) {
            console.error('Error loading users:', e);
            container.innerHTML = `<div class="text-center text-red-500 py-8">خطأ: ${e.response?.data?.message || e.message}</div>`;
        }
    }
    
    function displayUsersTable(depts) {
        const container = document.getElementById('usersTableContainer');
        const deptOptions = (depts || []).map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
        
        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg flex items-center justify-between">
                <span><strong>إجمالي المستخدمين:</strong> ${allUsers.length}</span>
                <span class="text-xs text-gray-500">🗂 علّم "مدير حالة" أو "مشرف مديري الحالات" ليظهر المستخدم في قوائم وحدة إدارة الحالات &nbsp;|&nbsp; 📊 "عرض تحليلات إدارة الحالات" هي الصلاحية الوحيدة للوصول لوحدة التحليلات (حتى المدير يحتاجها) &nbsp;|&nbsp; 💡 لمنح مستخدم صلاحية عرض قسم محدد: اختر دور <strong>dept_viewer</strong> ثم عيّن الأقسام المسموح بها</span>
            </div>
            <div class="overflow-x-auto">
            <table class="w-full text-sm border">
                <thead class="bg-gray-100">
                    <tr>
                        <th class="p-3 border text-right">#</th>
                        <th class="p-3 border text-right">الاسم</th>
                        <th class="p-3 border text-right">البريد الإلكتروني</th>
                        <th class="p-3 border text-right">الدور</th>
                        <th class="p-3 border text-center">مدير حالة<div class="text-xs font-normal text-gray-500">Case Manager</div></th>
                        <th class="p-3 border text-center">مشرف مديري الحالات<div class="text-xs font-normal text-gray-500">CM Supervisor</div></th>
                        <th class="p-3 border text-center">عرض تحليلات إدارة الحالات<div class="text-xs font-normal text-gray-500">View Case Mgmt Analytics</div></th>
                        <th class="p-3 border text-right">الأقسام المسموح بها</th>
                        <th class="p-3 border text-right">الحالة</th>
                        <th class="p-3 border text-right">تاريخ التسجيل</th>
                        <th class="p-3 border text-right">إجراءات</th>
                    </tr>
                </thead>
                <tbody>
                    ${allUsers.map((user, index) => {
                        // roles that support dept-scoped assignment: viewer + supervisor
                        const isViewer     = user.role === 'viewer';
                        const isSupervisor = user.role === 'supervisor';
                        const hasDeptAssign = isViewer || isSupervisor;
                        const assignedIds = Array.isArray(user.allowed_department_ids) ? user.allowed_department_ids : [];
                        const assignedNames = assignedIds.map(id => {
                            const d = (depts||[]).find(d => d.id === id || d.id === parseInt(id));
                            return d ? d.name_ar : id;
                        }).join('، ');
                        const rowBg = isViewer ? 'bg-indigo-50' : isSupervisor ? 'bg-amber-50' : '';
                        
                        return `
                        <tr class="border-b hover:bg-gray-50 ${rowBg}">
                            <td class="p-3 border">${index + 1}</td>
                            <td class="p-3 border font-semibold">${user.full_name || user.username || '-'}</td>
                            <td class="p-3 border text-xs">${user.email || '-'}</td>
                            <td class="p-3 border">
                                <select onchange="window.updateUserRoleField('${user.id}', this.value)"
                                        class="p-1 border rounded text-sm w-full">
                                    <option value="admin"          ${user.role==='admin'          ? 'selected':''}>مدير (Admin)</option>
                                    <option value="manager"        ${user.role==='manager'        ? 'selected':''}>مشرف (Manager)</option>
                                    <option value="supervisor"     ${user.role==='supervisor'     ? 'selected':''}>مراقب (Supervisor)</option>
                                    <option value="staff"          ${user.role==='staff'          ? 'selected':''}>موظف (Staff)</option>
                                    <option value="user"           ${user.role==='user'           ? 'selected':''}>مستخدم (User)</option>
                                    <option value="viewer"         ${user.role==='viewer'         ? 'selected':''}>👁 مشاهد — إذا عُيِّنت له أقسام يرى إيرادات أقسام محددة فقط</option>
                                    <option value="rcm_authorizer" ${user.role==='rcm_authorizer' ? 'selected':''}>💳 مُفوِّض RCM</option>
                                </select>
                            </td>
                            <td class="p-3 border text-center">
                                <input type="checkbox" class="w-5 h-5 accent-indigo-600 cursor-pointer"
                                       ${user.is_case_manager ? 'checked' : ''}
                                       onchange="window.toggleCaseManagerFlag('${user.id}', 'is_case_manager', this.checked)">
                            </td>
                            <td class="p-3 border text-center">
                                <input type="checkbox" class="w-5 h-5 accent-emerald-600 cursor-pointer"
                                       ${user.is_case_manager_supervisor ? 'checked' : ''}
                                       onchange="window.toggleCaseManagerFlag('${user.id}', 'is_case_manager_supervisor', this.checked)">
                            </td>
                            <td class="p-3 border text-center">
                                <input type="checkbox" class="w-5 h-5 accent-purple-600 cursor-pointer"
                                       ${user.is_case_management_pm ? 'checked' : ''}
                                       onchange="window.toggleCaseManagerFlag('${user.id}', 'is_case_management_pm', this.checked)">
                            </td>
                            <td class="p-3 border">
                                ${hasDeptAssign ? `
                                <div class="space-y-1">
                                    <div class="text-xs text-gray-500 mb-1">
                                        ${assignedIds.length > 0
                                            ? '<b>' + assignedNames + '</b>'
                                            : isSupervisor
                                                ? '<span style="color:orange">⚠ لم تُعيَّن أقسام — يرى كل البيانات</span>'
                                                : '<span style="color:orange">⚠ لم تُعيَّن أقسام — يرى كل الإيرادات</span>'}
                                    </div>
                                    <button onclick="window.openDeptAssignModal('${user.id}', '${(user.full_name||'').replace(/'/g,"\\'")}', JSON.parse(decodeURIComponent('${encodeURIComponent(JSON.stringify(assignedIds))}')))"
                                            class="text-xs ${isSupervisor ? 'bg-amber-600 hover:bg-amber-700' : 'bg-indigo-600 hover:bg-indigo-700'} text-white px-2 py-1 rounded">
                                        <i class="ri-building-line"></i> ${assignedIds.length > 0 ? 'تعديل الأقسام' : 'تعيين الأقسام'}
                                    </button>
                                </div>` : `<span class="text-xs text-gray-400">—</span>`}
                            </td>
                            <td class="p-3 border">
                                <button onclick="window.toggleUserStatusField('${user.id}', ${!user.is_active})"
                                        class="${user.is_active ? 'text-green-600' : 'text-red-600'} px-2 py-1 rounded text-sm">
                                    ${user.is_active ? '🟢 نشط' : '🔴 غير نشط'}
                                </button>
                            </td>
                            <td class="p-3 border text-xs">${user.created_at ? new Date(user.created_at).toLocaleDateString('ar-EG') : '-'}</td>
                            <td class="p-3 border">
                                <button onclick="window.deleteUserField('${user.id}')" class="text-red-500 hover:text-red-700 text-sm">
                                    <i class="ri-delete-bin-line"></i> حذف
                                </button>
                            </td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
            </div>

            <!-- Dept Assignment Modal -->
            <div id="deptAssignModal" class="hidden fixed inset-0 bg-black bg-opacity-40 z-50 flex items-center justify-center">
                <div class="bg-white rounded-xl shadow-2xl p-6 w-full max-w-lg mx-4">
                    <h3 class="text-lg font-bold mb-1">🏥 تعيين الأقسام المسموح بها</h3>
                    <p id="deptAssignUserName" class="text-sm text-gray-500 mb-4"></p>
                    <p class="text-xs text-indigo-600 mb-3">سيتمكن هذا المستخدم من رؤية إيرادات الأقسام المحددة فقط في صفحة الإيرادات والإحصائيات.</p>
                    <div id="deptAssignCheckboxes" class="max-h-64 overflow-y-auto border rounded-lg p-3 space-y-2 mb-4">
                        ${(depts||[]).map(d => `
                        <label class="flex items-center gap-2 cursor-pointer hover:bg-gray-50 p-1 rounded">
                            <input type="checkbox" value="${d.id}" class="dept-assign-check w-4 h-4 accent-indigo-600">
                            <span class="text-sm">${d.name_ar}</span>
                        </label>`).join('')}
                    </div>
                    <div class="flex gap-3 justify-end">
                        <button onclick="window.closeDeptAssignModal()" class="px-4 py-2 border rounded-lg text-sm hover:bg-gray-50">إلغاء</button>
                        <button onclick="window.saveDeptAssignment()" class="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm hover:bg-indigo-700 font-semibold">
                            <i class="ri-save-line"></i> حفظ التعيين
                        </button>
                    </div>
                </div>
            </div>
        `;
    }

    let _deptAssignUserId = null;

    function openDeptAssignModal(userId, userName, currentIds) {
        _deptAssignUserId = userId;
        document.getElementById('deptAssignUserName').textContent = 'المستخدم: ' + userName;
        document.querySelectorAll('.dept-assign-check').forEach(chk => {
            chk.checked = currentIds.includes(parseInt(chk.value)) || currentIds.includes(chk.value);
        });
        document.getElementById('deptAssignModal').classList.remove('hidden');
    }

    function closeDeptAssignModal() {
        document.getElementById('deptAssignModal').classList.add('hidden');
        _deptAssignUserId = null;
    }

    async function saveDeptAssignment() {
        if (!_deptAssignUserId || !isOwner()) return;
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const selected = [...document.querySelectorAll('.dept-assign-check:checked')]
            .map(c => parseInt(c.value));
        try {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/profiles?id=eq.${_deptAssignUserId}`,
                { allowed_department_ids: selected },
                { headers }
            );
            if (window.showToast) window.showToast(`✅ تم تعيين ${selected.length} قسم للمستخدم`, 'success');
            closeDeptAssignModal();
            loadUsersList();
        } catch(e) {
            if (window.showToast) window.showToast('❌ خطأ في حفظ التعيين: ' + (e.response?.data?.message || e.message), 'error');
        }
    }
    
    async function updateUserRoleField(userId, newRole) {
        if (!isOwner()) return;
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        try {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`,
                { role: newRole },
                { headers: headers }
            );
            if (window.refreshSidebar) {
               window.refreshSidebar();
            }

            if (window.showToast) window.showToast('✅ تم تحديث دور المستخدم', 'success');
            loadUsersList();
        } catch(e) {
            if (window.showToast) window.showToast('❌ خطأ في تحديث الدور', 'error');
        }
    }
    
    async function toggleCaseManagerFlag(userId, field, checked) {
        if (!['is_case_manager', 'is_case_manager_supervisor', 'is_case_management_pm'].includes(field)) return;
        if (!isOwner()) return;
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const label = field === 'is_case_manager' ? 'مدير حالة'
                    : field === 'is_case_manager_supervisor' ? 'مشرف مديري الحالات'
                    : 'عرض تحليلات إدارة الحالات';
        try {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`,
                { [field]: !!checked },
                { headers: headers }
            );
            const u = allUsers.find(x => x.id === userId);
            if (u) u[field] = !!checked;
            if (window.showToast) window.showToast(`✅ ${checked ? 'تم تعيين' : 'تمت إزالة'} صلاحية: ${label}`, 'success');
            if (field === 'is_case_management_pm' && window.refreshSidebar) window.refreshSidebar();
        } catch(e) {
            if (window.showToast) window.showToast('❌ خطأ في حفظ الصلاحية: ' + (e.response?.data?.message || e.message), 'error');
            loadUsersList(); // revert the checkbox to what is really stored
        }
    }
    
    async function toggleUserStatusField(userId, newStatus) {
        if (!isOwner()) return;
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        try {
            await axios.patch(
                `${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`,
                { is_active: newStatus },
                { headers: headers }
            );
            if (window.showToast) window.showToast(`✅ تم ${newStatus ? 'تفعيل' : 'تعطيل'} المستخدم`, 'success');
            loadUsersList();
        } catch(e) {
            if (window.showToast) window.showToast('❌ خطأ في تغيير الحالة', 'error');
        }
    }
    
    async function deleteUserField(userId) {
        if (!isOwner()) return;
        if (!confirm('⚠️ هل أنت متأكد من حذف هذا المستخدم؟')) return;
        
        const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        try {
            await axios.delete(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}`, { headers: headers });
            if (window.showToast) window.showToast('✅ تم حذف المستخدم', 'success');
            loadUsersList();
        } catch(e) {
            if (window.showToast) window.showToast('❌ خطأ في حذف المستخدم', 'error');
        }
    }
    
    // Expose functions globally with unique names
    window.refreshUsersList = loadUsersList;
    window.updateUserRoleField = updateUserRoleField;
    window.toggleUserStatusField = toggleUserStatusField;
    window.toggleCaseManagerFlag = toggleCaseManagerFlag;
    window.deleteUserField = deleteUserField;
    window.openDeptAssignModal = openDeptAssignModal;
    window.closeDeptAssignModal = closeDeptAssignModal;
    window.saveDeptAssignment = saveDeptAssignment;
    
    function init() {
        console.log('👥 Initializing User Management Module...');
        try {
            createUserManagementSection();
            console.log('✅ User Management Module ready');
            window.userManagementReady = true;
        } catch(e) {
            console.error('❌ User Management Module failed:', e);
            window.userManagementReady = false;
        }
    }
    
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();