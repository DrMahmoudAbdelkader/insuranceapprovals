/**
 * User Management Module - Admin only
 * CLEAN VERSION - Loads users from profiles table
 */

(function() {
    console.log('👥 User Management Module loading...');
    
    window.userManagementReady = false;
    
    let allUsers = [];
    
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
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        const container = document.getElementById('usersTableContainer');
        container.innerHTML = '<div class="text-center text-gray-400 py-8"><i class="ri-loader-4-line animate-spin"></i> جاري تحميل المستخدمين...</div>';
        
        try {
            console.log('Loading users from profiles...');
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=*&order=created_at.desc`,
                { headers: headers }
            );
            
            allUsers = response.data;
            console.log(`Loaded ${allUsers.length} users`);
            
            if (allUsers.length === 0) {
                container.innerHTML = '<div class="text-center text-gray-400 py-8">لا يوجد مستخدمين</div>';
                return;
            }
            
            displayUsersTable();
            
        } catch(e) {
            console.error('Error loading users:', e);
            container.innerHTML = `<div class="text-center text-red-500 py-8">خطأ: ${e.response?.data?.message || e.message}</div>`;
        }
    }
    
    function displayUsersTable() {
        const container = document.getElementById('usersTableContainer');
        
        container.innerHTML = `
            <div class="mb-4 p-3 bg-blue-50 rounded-lg">
                <strong>إجمالي المستخدمين:</strong> ${allUsers.length}
            </div>
            <table class="w-full text-sm border">
                <thead class="bg-gray-100">
                    <tr>
                        <th class="p-3 border text-right">#</th>
                        <th class="p-3 border text-right">الاسم</th>
                        <th class="p-3 border text-right">البريد الإلكتروني</th>
                        <th class="p-3 border text-right">الدور</th>
                        <th class="p-3 border text-right">الحالة</th>
                        <th class="p-3 border text-right">تاريخ التسجيل</th>
                        <th class="p-3 border text-right">إجراءات</th>
                    </tr>
                </thead>
                <tbody>
                    ${allUsers.map((user, index) => `
                        <tr class="border-b hover:bg-gray-50">
                            <td class="p-3 border">${index + 1}</td>
                            <td class="p-3 border">${user.full_name || user.username || '-'}</td>
                            <td class="p-3 border">${user.email || '-'}</td>
                            <td class="p-3 border">
                                <select onchange="window.updateUserRoleField('${user.id}', this.value)" class="p-1 border rounded text-sm">
                                    <option value="admin" ${user.role === 'admin' ? 'selected' : ''}>مدير</option>
                                    <option value="staff" ${user.role === 'staff' ? 'selected' : ''}>موظف</option>
                                    <option value="user" ${user.role === 'user' ? 'selected' : ''}>مستخدم</option>
                                    <option value="viewer" ${user.role === 'viewer' ? 'selected' : ''}>مشاهد</option>
                                </select>
                            </td>
                            <td class="p-3 border">
                                <button onclick="window.toggleUserStatusField('${user.id}', ${!user.is_active})" 
                                        class="${user.is_active ? 'text-green-600' : 'text-red-600'} px-2 py-1 rounded text-sm">
                                    ${user.is_active ? '🟢 نشط' : '🔴 غير نشط'}
                                </button>
                            </td>
                            <td class="p-3 border">${user.created_at ? new Date(user.created_at).toLocaleDateString('ar-EG') : '-'}</td>
                            <td class="p-3 border">
                                <button onclick="window.deleteUserField('${user.id}')" class="text-red-500 hover:text-red-700 text-sm">
                                    <i class="ri-delete-bin-line"></i> حذف
                                </button>
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        `;
    }
    
    async function updateUserRoleField(userId, newRole) {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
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
    
    async function toggleUserStatusField(userId, newStatus) {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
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
        if (!confirm('⚠️ هل أنت متأكد من حذف هذا المستخدم؟')) return;
        
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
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
    window.deleteUserField = deleteUserField;
    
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