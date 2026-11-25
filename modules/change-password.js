/**
 * Password Change Module - Allow users to change password
 * CLEAN VERSION - No conflicting functions
 */

(function() {
    console.log('🔐 Password Change Module loading...');
    
    window.passwordChangeReady = false;
    
    function createPasswordChangeSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        
        if (document.getElementById('changepasswordSection')) return true;
        
        const passwordSection = document.createElement('div');
        passwordSection.id = 'changepasswordSection';
        passwordSection.className = 'section hidden';
        passwordSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6 max-w-md mx-auto">
                <div class="text-center mb-6">
                    <i class="ri-lock-password-line text-5xl text-indigo-600"></i>
                    <h2 class="text-2xl font-bold mt-2">تغيير كلمة المرور</h2>
                    <p class="text-gray-500 text-sm">قم بتغيير كلمة المرور الخاصة بك</p>
                </div>
                
                <form id="changePwdForm" onsubmit="window.submitPasswordChange(event)">
                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">كلمة المرور الحالية *</label>
                        <input type="password" id="currentPwd" required
                               class="w-full p-3 border rounded-lg focus:ring-2 focus:ring-indigo-500">
                    </div>
                    
                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">كلمة المرور الجديدة *</label>
                        <input type="password" id="newPwd" required
                               class="w-full p-3 border rounded-lg focus:ring-2 focus:ring-indigo-500">
                        <p class="text-xs text-gray-500 mt-1">يجب أن تكون 6 أحرف على الأقل</p>
                    </div>
                    
                    <div class="mb-6">
                        <label class="block text-sm font-medium mb-2">تأكيد كلمة المرور الجديدة *</label>
                        <input type="password" id="confirmPwd" required
                               class="w-full p-3 border rounded-lg focus:ring-2 focus:ring-indigo-500">
                    </div>
                    
                    <div id="pwdErrorMsg" class="hidden mb-4 p-3 bg-red-100 text-red-700 rounded-lg text-sm"></div>
                    <div id="pwdSuccessMsg" class="hidden mb-4 p-3 bg-green-100 text-green-700 rounded-lg text-sm"></div>
                    
                    <button type="submit" class="w-full bg-indigo-600 text-white p-3 rounded-lg font-semibold hover:bg-indigo-700 transition">
                        <i class="ri-save-line"></i> تغيير كلمة المرور
                    </button>
                </form>
                
                <div class="mt-6 pt-4 border-t text-center">
                    <p class="text-xs text-gray-500">
                        <i class="ri-information-line"></i> سيتم تحديث كلمة المرور فوراً وسيتم تسجيل خروجك
                    </p>
                </div>
            </div>
        `;
        
        mainContainer.appendChild(passwordSection);
        console.log('✅ Password Change section created');
        
        addSidebarButton();
        
        return true;
    }
    
    function addSidebarButton() {
        const sidebar = findSidebarContainer();
        if (!sidebar) {
            setTimeout(addSidebarButton, 500);
            return;
        }
        
        if (document.querySelector('button[data-module="changepwdSection"]')) return;
        
        const button = document.createElement('button');
        button.setAttribute('data-module', 'changepwdSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>🔐 تغيير كلمة المرور</span><i class="ri-lock-password-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
            const section = document.getElementById('changepasswordSection');
            if (section) section.classList.remove('hidden');
        };
        sidebar.appendChild(button);
        console.log('✅ Added sidebar button: تغيير كلمة المرور');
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
    
    function getCurrentUserEmail() {
        if (window.currentUser?.user?.email) return window.currentUser.user.email;
        
        const accessToken = localStorage.getItem('access_token');
        if (accessToken) {
            try {
                const payload = JSON.parse(atob(accessToken.split('.')[1]));
                if (payload.email) return payload.email;
            } catch(e) {}
        }
        
        return null;
    }
    
    window.submitPasswordChange = async function(event) {
        event.preventDefault();
        
        const currentPassword = document.getElementById('currentPwd').value;
        const newPassword = document.getElementById('newPwd').value;
        const confirmPassword = document.getElementById('confirmPwd').value;
        
        const errorDiv = document.getElementById('pwdErrorMsg');
        const successDiv = document.getElementById('pwdSuccessMsg');
        errorDiv.classList.add('hidden');
        successDiv.classList.add('hidden');
        
        if (!currentPassword || !newPassword || !confirmPassword) {
            errorDiv.innerHTML = 'الرجاء ملء جميع الحقول';
            errorDiv.classList.remove('hidden');
            return;
        }
        
        if (newPassword.length < 6) {
            errorDiv.innerHTML = 'كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل';
            errorDiv.classList.remove('hidden');
            return;
        }
        
        if (newPassword !== confirmPassword) {
            errorDiv.innerHTML = 'كلمة المرور الجديدة وتأكيدها غير متطابقين';
            errorDiv.classList.remove('hidden');
            return;
        }
        
        if (currentPassword === newPassword) {
            errorDiv.innerHTML = 'كلمة المرور الجديدة يجب أن تكون مختلفة عن الحالية';
            errorDiv.classList.remove('hidden');
            return;
        }
        
        const submitBtn = event.target.querySelector('button[type="submit"]');
        const originalText = submitBtn.innerHTML;
        submitBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري التغيير...';
        submitBtn.disabled = true;
        
        const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
        const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1hZm9ub2l0cXd3enRvdGdpZ2pnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU1OTYxNDQsImV4cCI6MjExMTE3MjE0NH0.dJlfIPu1FF0-U5nfd4fhxdFzUrKK4wknmujDpDVf0qg';
        
        try {
            const userEmail = getCurrentUserEmail();
            if (!userEmail) throw new Error('لا يمكن تحديد البريد الإلكتروني');
            
            // Verify current password
            const verifyResponse = await axios.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
                email: userEmail,
                password: currentPassword
            }, {
                headers: { 'apikey': SUPABASE_ANON_KEY, 'Content-Type': 'application/json' }
            });
            
            if (!verifyResponse.data.access_token) throw new Error('كلمة المرور الحالية غير صحيحة');
            
            // Update password
            const accessToken = localStorage.getItem('access_token');
            await axios.put(`${SUPABASE_URL}/auth/v1/user`, { password: newPassword }, {
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': 'application/json'
                }
            });
            
            successDiv.innerHTML = '✅ تم تغيير كلمة المرور بنجاح! سيتم تسجيل خروجك.';
            successDiv.classList.remove('hidden');
            
            document.getElementById('currentPwd').value = '';
            document.getElementById('newPwd').value = '';
            document.getElementById('confirmPwd').value = '';
            
            setTimeout(() => {
                localStorage.clear();
                window.location.reload();
            }, 3000);
            
        } catch(e) {
            let errorMessage = 'حدث خطأ أثناء تغيير كلمة المرور';
            if (e.response?.data?.message?.includes('Invalid login credentials')) {
                errorMessage = 'كلمة المرور الحالية غير صحيحة';
            } else if (e.message) {
                errorMessage = e.message;
            }
            errorDiv.innerHTML = errorMessage;
            errorDiv.classList.remove('hidden');
        } finally {
            submitBtn.innerHTML = originalText;
            submitBtn.disabled = false;
        }
    };
    
    function init() {
        console.log('🔐 Initializing Password Change Module...');
        try {
            createPasswordChangeSection();
            console.log('✅ Password Change Module ready');
            window.passwordChangeReady = true;
        } catch(e) {
            console.error('❌ Password Change Module failed:', e);
            window.passwordChangeReady = false;
        }
    }
    
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();