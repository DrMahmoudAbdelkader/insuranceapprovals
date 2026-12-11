/* revenue-audit.js — OWNER ONLY. Reads revenue_audit_log (filled by database triggers, see revenue_audit.sql). */
(function () {
    const URL_ = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1';
    const LIMIT = 1000;
    let rows = [], names = {};
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const $ = id => document.getElementById(id);
    const get = path => axios.get(`${URL_}/${path}`, { headers: window.getHeaders() }).then(r => r.data || []);
    const who = r => names[r.user_id] || (r.user_id ? r.user_id : 'مباشر من قاعدة البيانات');
    const changes = r => r.action === 'DELETE'
        ? `حذف: التاريخ ${r.old_row.revenue_date} · القيمة ${r.old_row.total_value ?? r.old_row.amount} · المريض ${r.old_row.patient_id}`
        : Object.keys(r.new_row).filter(k => k !== 'updated_at' && JSON.stringify(r.old_row[k]) !== JSON.stringify(r.new_row[k]))
            .map(k => `${k}: ${JSON.stringify(r.old_row[k])} ← ${JSON.stringify(r.new_row[k])}`).join(' | ');
    const visible = () => rows.filter(r => (!$('raUser').value || String(r.user_id) === $('raUser').value) && (!$('raAction').value || r.action === $('raAction').value));

    function render() {
        $('raBody').innerHTML = visible().map(r => `<tr class="border-b ${r.action === 'DELETE' ? 'bg-red-50' : ''}">
            <td class="p-2 whitespace-nowrap">${esc(new Date(r.changed_at).toLocaleString('en-GB'))}</td><td class="p-2">${esc(who(r))}</td>
            <td class="p-2">${r.action === 'DELETE' ? 'حذف' : 'تعديل'}</td><td class="p-2">${r.table_name === 'treasury_payins' ? 'إيصال خزينة' : 'قيد إيراد'} #${esc(r.record_id)}</td>
            <td class="p-2 text-xs" dir="auto">${esc(changes(r))}</td></tr>`).join('') || '<tr><td colspan="5" class="p-6 text-center text-gray-400">لا توجد حركات</td></tr>';
    }

    window.loadRevenueAudit = async function () {
        const el = $('revenueauditSection');
        if (!el || !window.AccessControl?.isOwner()) return;
        const day = d => d.toLocaleDateString('en-CA');
        const from = $('raFrom')?.value || day(new Date(Date.now() - 30 * 864e5)), to = $('raTo')?.value || day(new Date());
        el.innerHTML = '<div class="p-8 text-center text-gray-400">جاري التحميل...</div>';
        try {
            const [log, users] = await Promise.all([
                get(`revenue_audit_log?select=*&changed_at=gte.${new Date(from + 'T00:00:00').toISOString()}&changed_at=lte.${new Date(to + 'T23:59:59.999').toISOString()}&order=changed_at.desc&limit=${LIMIT}`),
                get('profiles?select=id,full_name,email,role'),
            ]);
            rows = log;
            names = Object.fromEntries(users.map(u => [u.id, u.full_name || u.email]));
            const list = roles => users.filter(u => roles.includes(u.role)).map(u => esc(names[u.id])).join('، ') || '—';
            el.innerHTML = `<div class="bg-white rounded-xl shadow p-5">
                <h2 class="text-2xl font-bold mb-3">سجل تعديلات وحذف الإيرادات</h2>
                <div class="text-sm bg-blue-50 rounded-lg p-3 mb-3"><b>يمكنهم الحذف (admin):</b> ${list(['admin'])}<br><b>يمكنهم تعديل قيود غيرهم:</b> ${list(['admin', 'manager', 'supervisor', 'viewer'])}</div>
                <div class="flex flex-wrap gap-2 mb-3 text-sm">
                    <input type="date" id="raFrom" value="${from}" class="border rounded p-2"><input type="date" id="raTo" value="${to}" class="border rounded p-2">
                    <button onclick="loadRevenueAudit()" class="bg-indigo-600 text-white rounded px-4">تحديث</button>
                    <select id="raUser" class="border rounded p-2"><option value="">كل المستخدمين</option>${[...new Set(rows.map(r => r.user_id).filter(Boolean))].map(id => `<option value="${esc(id)}">${esc(names[id] || id)}</option>`).join('')}</select>
                    <select id="raAction" class="border rounded p-2"><option value="">تعديل وحذف</option><option value="UPDATE">تعديل</option><option value="DELETE">حذف</option></select>
                    <button id="raExport" class="bg-emerald-600 text-white rounded px-4">Excel</button>
                </div>
                ${rows.length === LIMIT ? `<p class="text-amber-700 text-sm mb-2">تظهر أحدث ${LIMIT} حركة فقط. ضيّق الفترة.</p>` : ''}
                <div class="overflow-x-auto"><table class="w-full text-sm text-right"><thead class="bg-gray-100"><tr><th class="p-2">الوقت</th><th class="p-2">المستخدم</th><th class="p-2">الإجراء</th><th class="p-2">السجل</th><th class="p-2">التغيير</th></tr></thead><tbody id="raBody"></tbody></table></div></div>`;
            $('raUser').onchange = $('raAction').onchange = render;
            $('raExport').onclick = () => {
                const wb = XLSX.utils.book_new();
                XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(visible().map(r => ({ time: r.changed_at, user: who(r), action: r.action, table: r.table_name, id: r.record_id, change: changes(r) }))), 'audit');
                XLSX.writeFile(wb, `revenue_audit_${from}_${to}.xlsx`);
            };
            render();
        } catch (e) {
            el.innerHTML = `<div class="p-6 text-red-600">تعذر التحميل: ${esc(e.response?.data?.message || e.message)} — تأكد من تشغيل revenue_audit.sql</div>`;
        }
    };
    window.revenueAuditReady = true;
})();
