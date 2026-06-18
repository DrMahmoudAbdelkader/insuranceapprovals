/**
 * Archive Decrees Module - View all completed decrees history
 * FIXED: Removed profiles join - uses created_by directly
 */

(function() {
    console.log('📦 Archive Decrees Module loading...');
    
    window.archiveDecreesReady = false;
    
    let currentArchiveData = [];
    let _archiveNidFilter = '';
    
    function createArchiveSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;
        
        if (document.getElementById('archiveDecreesSection')) return true;
        
        const archiveSection = document.createElement('div');
        archiveSection.id = 'archiveDecreesSection';
        archiveSection.className = 'section hidden';
        archiveSection.innerHTML = `
            <div class="bg-white rounded-xl shadow p-6">
                <h2 class="text-2xl font-bold mb-6">📦 أرشيف القرارات المنفذة - Completed Decrees Archive</h2>
                
                <div class="grid md:grid-cols-4 gap-4 mb-6">
                    <div>
                        <label class="block text-sm font-medium mb-2">من تاريخ</label>
                        <input type="date" id="archiveDecreeDateFrom" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">إلى تاريخ</label>
                        <input type="date" id="archiveDecreeDateTo" class="w-full p-2 border rounded">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-2">المريض</label>
                        <input type="text" id="archiveDecreePatient" placeholder="اسم المريض" class="w-full p-2 border rounded">
                    </div>
                    <div class="flex items-end">
                        <button onclick="loadArchiveDecrees()" class="bg-indigo-600 text-white px-4 py-2 rounded w-full">🔍 بحث</button>
                    </div>
                </div>
                
                <div class="mb-4 flex gap-3">
                    <button onclick="exportArchiveDecreesToExcel()" class="bg-emerald-600 text-white px-4 py-2 rounded text-sm">
                        📊 تصدير Excel
                    </button>
                    <button onclick="printArchiveDecrees()" class="bg-gray-600 text-white px-4 py-2 rounded text-sm">
                        🖨️ طباعة
                    </button>
                </div>
                
                <div id="archiveDecreesResults" class="overflow-x-auto max-h-[500px] overflow-y-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة لعرض الأرشيف</div>
                </div>
            </div>
        `;
        
        mainContainer.appendChild(archiveSection);
        
        const sidebar = document.querySelector('.w-64 .space-y-2, .p-4.space-y-2');
        if (sidebar && !document.querySelector('button[data-module="archiveDecreesSection"]')) {
            const button = document.createElement('button');
            button.setAttribute('data-module', 'archiveDecreesSection');
            button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
            button.innerHTML = `<span>📦 أرشيف القرارات المنفذة</span><i class="ri-archive-line"></i>`;
            button.onclick = () => {
                document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
                document.getElementById('archiveDecreesSection').classList.remove('hidden');
                loadArchiveDecrees();
            };
            sidebar.appendChild(button);
        }
        
        return true;
    }
    
    async function loadArchiveDecrees() {
        const dateFrom = document.getElementById('archiveDecreeDateFrom').value;
        const dateTo = document.getElementById('archiveDecreeDateTo').value;
        const patientName = document.getElementById('archiveDecreePatient').value.trim();
        
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        
        // Reset NID filter when a new server search is triggered
        _archiveNidFilter = '';
        const nidInput = document.getElementById('archiveNidSearch');
        if (nidInput) nidInput.value = '';

        try {
            // Query without profiles join
            let query = `${SUPABASE_URL}/rest/v1/pending_decree_actions?select=*,patients(name,national_id,patient_file_number)&status=eq.completed&order=completed_at.desc`;
            
            if (dateFrom) query += `&completed_at=gte.${dateFrom}T00:00:00`;
            if (dateTo)   query += `&completed_at=lte.${dateTo}T23:59:59`;
            
            const response = await axios.get(query, { headers: headers });
            let data = response.data;
            
            if (patientName) {
                data = data.filter(d => d.patients?.name?.toLowerCase().includes(patientName.toLowerCase()));
            }
            
            // Get user names for created_by field
            const userIds = [...new Set(data.map(d => d.created_by).filter(id => id))];
            let userMap = {};
            
            if (userIds.length > 0) {
                try {
                    const usersResponse = await axios.get(
                        `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${userIds.join(',')})`,
                        { headers: headers }
                    );
                    usersResponse.data.forEach(u => {
                        userMap[u.id] = u.full_name;
                    });
                } catch(e) {
                    console.warn('Could not fetch user names:', e);
                }
            }
            
            // Add user names to data
            data = data.map(d => ({
                ...d,
                created_by_name: userMap[d.created_by] || d.created_by || 'غير معروف'
            }));
            
            currentArchiveData = data;
            displayArchiveDecrees(data);
            
        } catch(e) {
            console.error('Error loading archive:', e);
            if (window.showToast) window.showToast('خطأ في تحميل الأرشيف: ' + (e.response?.data?.message || e.message), 'error');
        }
    }
    
    function displayArchiveDecrees(data) {
        const container = document.getElementById('archiveDecreesResults');
        
        if (data.length === 0) {
            container.innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد قرارات منفذة في هذه الفترة</div>';
            return;
        }
        
        const totalValue = data.reduce((sum, d) => sum + (d.service_value || 0), 0);
        
        container.innerHTML = `
            <!-- NID quick-filter bar -->
            <div class="mb-3 flex flex-wrap gap-2 items-center">
                <div class="flex-1 min-w-[200px] relative">
                    <input type="text" id="archiveNidSearch"
                           placeholder="🔍  بحث سريع بالرقم القومي داخل النتائج..."
                           class="w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-indigo-300"
                           oninput="filterArchiveDecrees()">
                </div>
                <div id="archiveSummaryStrip"
                     class="text-sm bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 whitespace-nowrap">
                    <strong>📊 إجمالي القرارات المنفذة:</strong> ${data.length} &nbsp;|&nbsp;
                    <strong>💰 إجمالي القيمة:</strong> ${totalValue.toLocaleString()} ج.م
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm border">
                    <thead class="bg-gray-100 sticky top-0">
                        <tr>
                            <th class="p-2 border">المريض</th>
                            <th class="p-2 border">الرقم القومي</th>
                            <th class="p-2 border">رقم القرار</th>
                            <th class="p-2 border">الإجراء المطلوب</th>
                            <th class="p-2 border">القيمة</th>
                            <th class="p-2 border">تاريخ التسجيل</th>
                            <th class="p-2 border">تاريخ التنفيذ</th>
                            <th class="p-2 border">نفذ بواسطة</th>
                            <th class="p-2 border">ملاحظات</th>
                        </tr>
                    </thead>
                    <tbody id="archiveDecreeTbody">
                        ${data.map(record => {
                            const nid = (record.patients?.national_id || '').toLowerCase();
                            return `
                            <tr class="border-b archive-row" data-nid="${nid}">
                                <td class="p-2 border">${record.patients?.name || record.patient_id}</td>
                                <td class="p-2 border font-mono text-xs">${record.patients?.national_id || '-'}</td>
                                <td class="p-2 border font-mono">${record.decree_number}</td>
                                <td class="p-2 border">${record.action_needed}</td>
                                <td class="p-2 border">${(record.service_value || 0).toLocaleString()} ج.م</td>
                                <td class="p-2 border">${new Date(record.created_at).toLocaleDateString('ar-EG')}</td>
                                <td class="p-2 border">${record.completed_at ? new Date(record.completed_at).toLocaleDateString('ar-EG') : '-'}</td>
                                <td class="p-2 border">${record.created_by_name || '-'}</td>
                                <td class="p-2 border">${record.notes || '-'}</td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                    <tfoot class="bg-gray-100 font-bold">
                        <tr><td colspan="4" class="p-2 border text-left">الإجمالي</td><td class="p-2 border">${totalValue.toLocaleString()} ج.م</td><td colspan="4" class="p-2 border"></td></tr>
                    </tfoot>
                </table>
            </div>
        `;
    }

    // Client-side filter: hides/shows rows by national ID without re-fetching data
    function filterArchiveDecrees() {
        const term = (document.getElementById('archiveNidSearch')?.value || '').trim().toLowerCase();
        _archiveNidFilter = term;

        const rows = Array.from(document.querySelectorAll('#archiveDecreeTbody tr.archive-row'));
        let visibleCount = 0;
        let visibleValue = 0;

        rows.forEach(row => {
            const nid = row.getAttribute('data-nid') || '';
            const matches = !term || nid.includes(term);
            row.style.display = matches ? '' : 'none';
            if (matches) {
                visibleCount++;
                // Sum value from the 5th cell (index 4)
                const valCell = row.cells[4];
                if (valCell) {
                    const num = parseFloat((valCell.textContent || '').replace(/[^0-9.]/g, '')) || 0;
                    visibleValue += num;
                }
            }
        });

        const strip = document.getElementById('archiveSummaryStrip');
        if (strip) {
            if (term) {
                strip.innerHTML = `<strong>نتائج البحث (${term}):</strong> ${visibleCount} قرار &nbsp;|&nbsp; <strong>إجمالي:</strong> ${Math.round(visibleValue).toLocaleString()} ج.م`;
            } else {
                const totalValue = currentArchiveData.reduce((s, d) => s + (d.service_value || 0), 0);
                strip.innerHTML = `<strong>📊 إجمالي القرارات المنفذة:</strong> ${currentArchiveData.length} &nbsp;|&nbsp; <strong>💰 إجمالي القيمة:</strong> ${totalValue.toLocaleString()} ج.م`;
            }
        }
    }
    
    function exportArchiveDecreesToExcel() {
        if (!currentArchiveData.length) {
            if (window.showToast) window.showToast('لا توجد بيانات للتصدير — قم بالبحث أولاً', 'error');
            return;
        }

        if (typeof XLSX === 'undefined') {
            if (window.showToast) window.showToast('مكتبة Excel غير محملة — تأكد من تضمين XLSX في الصفحة', 'error');
            return;
        }

        // Export the currently visible (filtered) rows if a NID filter is active,
        // otherwise export the full loaded dataset.
        let dataToExport = currentArchiveData;
        if (_archiveNidFilter) {
            const nid = _archiveNidFilter;
            dataToExport = currentArchiveData.filter(r =>
                (r.patients?.national_id || '').toLowerCase().includes(nid)
            );
        }

        const exportData = dataToExport.map(r => ({
            'المريض':           r.patients?.name || '-',
            'الرقم القومي':     r.patients?.national_id || '-',
            'رقم القرار':       r.decree_number,
            'الإجراء المطلوب':  r.action_needed,
            'القيمة':           r.service_value || 0,
            'تاريخ التسجيل':   new Date(r.created_at).toLocaleDateString('ar-EG'),
            'تاريخ التنفيذ':   r.completed_at ? new Date(r.completed_at).toLocaleDateString('ar-EG') : '-',
            'نفذ بواسطة':      r.created_by_name || '-',
            'ملاحظات':          r.notes || '-'
        }));
        
        const ws = XLSX.utils.json_to_sheet(exportData);

        // Auto-fit column widths based on content
        const colWidths = Object.keys(exportData[0] || {}).map(key => ({
            wch: Math.max(key.length + 4, ...exportData.map(row => String(row[key] || '').length + 2))
        }));
        ws['!cols'] = colWidths;

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Completed Decrees');
        XLSX.writeFile(wb, `completed_decrees_${new Date().toISOString().slice(0,10)}.xlsx`);
        if (window.showToast) window.showToast(`✅ تم تصدير ${exportData.length} سجل بنجاح`, 'success');
    }
    
    function printArchiveDecrees() {
        const content = document.getElementById('archiveDecreesResults').innerHTML;
        const printWindow = window.open('', '_blank');
        printWindow.document.write(`
            <html dir="rtl">
            <head><title>أرشيف القرارات المنفذة</title>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 20px; }
                table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                th, td { border: 1px solid #ddd; padding: 8px; text-align: right; }
                th { background-color: #f2f2f2; }
                input { display: none; }
            </style>
            </head>
            <body>
            <h2>📦 أرشيف القرارات المنفذة</h2>
            <p>📅 تاريخ التقرير: ${new Date().toLocaleDateString('ar-EG')}</p>
            ${content}
            </body>
            </html>
        `);
        printWindow.document.close();
        printWindow.print();
    }
    
    function init() {
        console.log('📦 Initializing Archive Decrees Module...');
        try {
            createArchiveSection();
            
            const today = new Date();
            const thirtyDaysAgo = new Date();
            thirtyDaysAgo.setDate(today.getDate() - 30);
            
            const fromInput = document.getElementById('archiveDecreeDateFrom');
            const toInput = document.getElementById('archiveDecreeDateTo');
            if (fromInput) fromInput.value = thirtyDaysAgo.toISOString().split('T')[0];
            if (toInput) toInput.value = today.toISOString().split('T')[0];
            
            window.loadArchiveDecrees = loadArchiveDecrees;
            window.exportArchiveDecreesToExcel = exportArchiveDecreesToExcel;
            window.printArchiveDecrees = printArchiveDecrees;
            window.filterArchiveDecrees = filterArchiveDecrees;
            
            console.log('✅ Archive Decrees Module ready');
            window.archiveDecreesReady = true;
        } catch(e) {
            console.error('❌ Archive Decrees Module failed:', e);
            window.archiveDecreesReady = false;
        }
    }
    
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
