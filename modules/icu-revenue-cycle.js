/**
 * ICU Revenue Cycle Module - دورة إيرادات العناية المركزة
 *
 * Cross-references ICU bills vs revenue_entries for ICU patients.
 * Shows:
 *   Tab A — Bill vs Revenue match per patient per stay
 *   Tab B — Patients with revenue entries but no ICU bill
 *
 * Tracked services from ICU bills (the 10 outsourced services):
 *   s2  أجر العملية      s6  أشعة           s7  تحاليل طبية
 *   s8  تحاليل باثولوجي  s9  رسوم نقل دم    s11 مستلزمات طبية
 *   s20 مسح ذري          s28 أدوية بالقسم   s29 أدوية العمليات
 *   s30 أدوية كيميائية
 */

(function () {
    'use strict';
    console.log('🔄 ICU Revenue Cycle Module loading...');
    window.icuRevenueCycleReady = false;

    const SUPABASE_URL = 'https://qayhkvtgkflxvlhstiuz.supabase.co';

    // The 10 outsourced services to track from icu_bills.checked_services
    const TRACKED_IDS = ['s2','s6','s7','s8','s9','s11','s20','s28','s29','s30'];
    const TRACKED_NAMES = {
        s2: 'أجر العملية', s6: 'أشعة', s7: 'تحاليل طبية',
        s8: 'تحاليل باثولوجي', s9: 'رسوم نقل دم', s11: 'مستلزمات طبية',
        s20: 'مسح ذري', s28: 'أدوية بالقسم الداخلي',
        s29: 'أدوية غرفة العمليات', s30: 'أدوية كيميائية',
    };

    let _departments = [];

    /* ─── Section creation ──────────────────────────────────────────────────── */
    function createSection() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return false;
        if (document.getElementById('icuRevenueCycleSection')) return true;

        const sec = document.createElement('div');
        sec.id        = 'icuRevenueCycleSection';
        sec.className = 'section hidden';
        sec.innerHTML = buildSectionHTML();
        main.appendChild(sec);
        return true;
    }

    function buildSectionHTML() {
        return `
        <div class="mb-6 flex flex-wrap justify-between items-center gap-4">
            <div>
                <h2 class="text-2xl font-bold text-slate-800">
                    <i class="ri-exchange-funds-line text-teal-600"></i>
                    دورة إيرادات العناية المركزة
                </h2>
                <p class="text-sm text-gray-500 mt-1">مطابقة فواتير العناية المركزة مع سجلات الإيرادات لمرضى العناية</p>
            </div>
        </div>

        <!-- Filter panel -->
        <div class="bg-white rounded-2xl shadow p-5 mb-6">
            <div class="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
                <div>
                    <label class="block text-xs font-semibold text-gray-600 mb-1">من تاريخ</label>
                    <input type="date" id="ircStartDate"
                           class="w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-teal-400 outline-none">
                </div>
                <div>
                    <label class="block text-xs font-semibold text-gray-600 mb-1">إلى تاريخ</label>
                    <input type="date" id="ircEndDate"
                           class="w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-teal-400 outline-none">
                </div>
                <div>
                    <label class="block text-xs font-semibold text-gray-600 mb-1">قسم العناية (للإيرادات)</label>
                    <select id="ircIcuDept"
                            class="w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-teal-400 outline-none bg-white">
                        <option value="">— جاري تحميل الأقسام —</option>
                    </select>
                </div>
                <div class="flex items-end">
                    <button onclick="ircAnalyze()"
                            class="w-full bg-teal-600 hover:bg-teal-700 text-white py-2 px-4 rounded-lg font-semibold flex items-center justify-center gap-2 transition">
                        <i class="ri-search-line"></i> تحليل
                    </button>
                </div>
            </div>

            <!-- Summary cards -->
            <div id="ircSummaryCards" class="hidden grid grid-cols-2 md:grid-cols-4 gap-3">
                <div class="bg-blue-50 border border-blue-200 rounded-xl p-3 text-center">
                    <div class="text-2xl font-extrabold text-blue-700" id="ircCardBills">—</div>
                    <div class="text-xs text-blue-500 mt-1">فواتير عناية</div>
                </div>
                <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-center">
                    <div class="text-2xl font-extrabold text-emerald-700" id="ircCardMatched">—</div>
                    <div class="text-xs text-emerald-500 mt-1">مطابق مع إيرادات</div>
                </div>
                <div class="bg-amber-50 border border-amber-200 rounded-xl p-3 text-center">
                    <div class="text-2xl font-extrabold text-amber-700" id="ircCardPartial">—</div>
                    <div class="text-xs text-amber-500 mt-1">تطابق جزئي / فرق</div>
                </div>
                <div class="bg-red-50 border border-red-200 rounded-xl p-3 text-center">
                    <div class="text-2xl font-extrabold text-red-700" id="ircCardNoBill">—</div>
                    <div class="text-xs text-red-500 mt-1">إيرادات بلا فاتورة</div>
                </div>
            </div>
        </div>

        <!-- Tabs -->
        <div class="bg-white rounded-2xl shadow overflow-hidden">
            <div class="flex border-b">
                <button onclick="ircSwitchTab('match')" id="ircTabMatch"
                        class="irc-tab flex-1 py-3 px-4 text-sm font-semibold border-b-2 border-teal-500 text-teal-700 bg-teal-50 transition">
                    <i class="ri-git-merge-line"></i> مطابقة الفواتير مع الإيرادات
                </button>
                <button onclick="ircSwitchTab('nobill')" id="ircTabNobill"
                        class="irc-tab flex-1 py-3 px-4 text-sm font-semibold border-b-2 border-transparent text-gray-500 hover:bg-gray-50 transition">
                    <i class="ri-alert-line"></i> مرضى بإيرادات بدون فاتورة عناية
                </button>
            </div>

            <!-- Tab A: Bill vs Revenue match -->
            <div id="ircPanelMatch" class="p-5">
                <div id="ircMatchResults" class="text-center text-gray-400 py-12 text-sm">
                    اختر الفترة الزمنية وقسم العناية ثم اضغط "تحليل"
                </div>
            </div>

            <!-- Tab B: Revenue without bill -->
            <div id="ircPanelNobill" class="p-5 hidden">
                <div id="ircNobillResults" class="text-center text-gray-400 py-12 text-sm">
                    اختر الفترة الزمنية وقسم العناية ثم اضغط "تحليل"
                </div>
            </div>
        </div>
        `;
    }

    /* ─── Tab switcher ──────────────────────────────────────────────────────── */
    window.ircSwitchTab = function (tab) {
        const panels = { match: 'ircPanelMatch', nobill: 'ircPanelNobill' };
        const tabs   = { match: 'ircTabMatch',   nobill: 'ircTabNobill'   };
        Object.keys(panels).forEach(k => {
            const p = document.getElementById(panels[k]);
            const t = document.getElementById(tabs[k]);
            if (p) p.classList.toggle('hidden', k !== tab);
            if (t) {
                if (k === tab) {
                    t.classList.add('border-teal-500','text-teal-700','bg-teal-50');
                    t.classList.remove('border-transparent','text-gray-500');
                } else {
                    t.classList.remove('border-teal-500','text-teal-700','bg-teal-50');
                    t.classList.add('border-transparent','text-gray-500');
                }
            }
        });
    };

    /* ─── Load departments ──────────────────────────────────────────────────── */
    async function loadDepts() {
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const r = await fetch(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers });
            _departments = await r.json();
            const sel = document.getElementById('ircIcuDept');
            if (!sel) return;
            sel.innerHTML = '<option value="">— اختر قسم العناية —</option>'
                + _departments.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            // Try to auto-select ICU-like dept
            const icuDept = _departments.find(d =>
                /عناية|رعاية مركزة|icu|intensive/i.test(d.name_ar));
            if (icuDept) sel.value = icuDept.id;
        } catch (e) { console.error('IRC loadDepts error:', e); }
    }

    /* ─── Main analysis ─────────────────────────────────────────────────────── */
    window.ircAnalyze = async function () {
        const start  = document.getElementById('ircStartDate')?.value;
        const end    = document.getElementById('ircEndDate')?.value;
        const deptId = document.getElementById('ircIcuDept')?.value;

        if (!start || !end) {
            if (window.showToast) window.showToast('يرجى تحديد الفترة الزمنية', 'error');
            return;
        }

        const matchDiv  = document.getElementById('ircMatchResults');
        const nobillDiv = document.getElementById('ircNobillResults');
        const loading   = '<div class="text-center text-gray-400 py-12"><i class="ri-loader-4-line animate-spin text-2xl block mb-2"></i> جاري التحليل...</div>';
        if (matchDiv)  matchDiv.innerHTML  = loading;
        if (nobillDiv) nobillDiv.innerHTML = loading;

        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            // ── 1. Fetch ICU bills in date range ─────────────────────────────
            const billsRes = await fetch(
                `${SUPABASE_URL}/rest/v1/icu_bills?select=*` +
                `&or=(stay_from.gte.${start},stay_to.lte.${end},bill_date.gte.${start})` +
                `&order=created_at.desc&limit=1000`,
                { headers }
            );
            const allBills = await billsRes.json();

            // Filter to bills that overlap the selected date range
            const bills = allBills.filter(b => {
                const from = b.stay_from || b.bill_date;
                const to   = b.stay_to   || b.bill_date;
                if (!from) return false;
                return from <= end && (!to || to >= start);
            });

            // Collect all patient NIDs
            const nids = [...new Set(bills.map(b => b.patient_nid).filter(Boolean))];

            // ── 2. Fetch patients by NID to get UUIDs ────────────────────────
            let patientByNid = {};  // nid → { id, name, national_id }
            if (nids.length > 0) {
                const BATCH = 50;
                for (let i = 0; i < nids.length; i += BATCH) {
                    const chunk = nids.slice(i, i + BATCH);
                    const pRes  = await fetch(
                        `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id` +
                        `&national_id=in.(${chunk.map(n => encodeURIComponent(n)).join(',')})`,
                        { headers }
                    );
                    const pts = await pRes.json();
                    pts.forEach(p => { patientByNid[p.national_id] = p; });
                }
            }

            const patientUids = Object.values(patientByNid).map(p => p.id).filter(Boolean);

            // ── 3. Fetch revenue entries for those patients in the date range ─
            let revenueByPatient = {};  // patientId → [entries]
            if (patientUids.length > 0) {
                const BATCH = 30;
                for (let i = 0; i < patientUids.length; i += BATCH) {
                    const chunk  = patientUids.slice(i, i + BATCH);
                    let  query   = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id)` +
                                   `&revenue_date=gte.${start}&revenue_date=lte.${end}` +
                                   `&patient_id=in.(${chunk.join(',')})`;
                    // Also catch "economy" entries (department_id/sub_department_id stay
                    // "الاقتصادي" for direct-revenue purposes) that were tagged as
                    // actually served by THIS department via economy_actual_department_id.
                    // Including them here only affects *matching* (bill vs revenue for
                    // this patient) — it does not add extra money anywhere, since these
                    // rows still only exist once in revenue_entries.
                    if (deptId) query += `&or=(department_id.eq.${deptId},sub_department_id.eq.${deptId},economy_actual_department_id.eq.${deptId})`;
                    const rRes = await fetch(query, { headers });
                    const entries = await rRes.json();
                    entries.forEach(e => {
                        if (!revenueByPatient[e.patient_id]) revenueByPatient[e.patient_id] = [];
                        revenueByPatient[e.patient_id].push(e);
                    });
                }
            }

            // ── 4. Fetch all revenue entries in the dept (for Tab B) ─────────
            let allDeptRevenue = [];
            if (deptId) {
                const drRes = await fetch(
                    `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id)` +
                    `&revenue_date=gte.${start}&revenue_date=lte.${end}` +
                    `&or=(department_id.eq.${deptId},sub_department_id.eq.${deptId},economy_actual_department_id.eq.${deptId})` +
                    `&order=revenue_date.asc&limit=2000`,
                    { headers }
                );
                allDeptRevenue = await drRes.json();
            }

            // ── 5. Build Tab A: Bill vs Revenue match ────────────────────────
            const matchRows = bills.map(bill => {
                // Sum only the 10 tracked services from this bill
                const cs = bill.checked_services || {};
                let billTrackedTotal = 0;
                const serviceBreakdown = [];
                TRACKED_IDS.forEach(sid => {
                    if (cs[sid]) {
                        const val = parseFloat(cs[sid].value) || 0;
                        if (val > 0) {
                            billTrackedTotal += val;
                            serviceBreakdown.push({ name: TRACKED_NAMES[sid], value: val });
                        }
                    }
                });

                // Find patient UUID
                const patient   = patientByNid[bill.patient_nid];
                const patientId = patient?.id;
                const entries   = patientId ? (revenueByPatient[patientId] || []) : [];
                const revTotal  = entries.reduce((s, e) => s + (parseFloat(e.total_value) || 0), 0);
                const diff      = billTrackedTotal - revTotal;
                const matched   = Math.abs(diff) < 0.01;
                const partial   = !matched && revTotal > 0;

                return { bill, billTrackedTotal, revTotal, diff, matched, partial, entries, serviceBreakdown, patient };
            });

            // Summary
            const totalBills   = matchRows.length;
            const totalMatched = matchRows.filter(r => r.matched).length;
            const totalPartial = matchRows.filter(r => r.partial).length;

            // ── 6. Build Tab B: Revenue entries without a bill ───────────────
            const billNids = new Set(bills.map(b => b.patient_nid).filter(Boolean));
            const noBillEntries = allDeptRevenue.filter(e => {
                const nid = e.patients?.national_id;
                return nid && !billNids.has(nid);
            });
            // Group by patient
            const noBillByPatient = {};
            noBillEntries.forEach(e => {
                const nid  = e.patients?.national_id || e.patient_id;
                const name = e.patients?.name || 'غير معروف';
                if (!noBillByPatient[nid]) noBillByPatient[nid] = { name, nid, entries: [], total: 0 };
                noBillByPatient[nid].entries.push(e);
                noBillByPatient[nid].total += parseFloat(e.total_value) || 0;
            });
            const noBillPatients = Object.values(noBillByPatient);

            // Update summary cards
            document.getElementById('ircCardBills')?.setAttribute('textContent', totalBills);
            document.getElementById('ircCardBills').textContent   = totalBills;
            document.getElementById('ircCardMatched').textContent = totalMatched;
            document.getElementById('ircCardPartial').textContent = totalPartial;
            document.getElementById('ircCardNoBill').textContent  = noBillPatients.length;
            document.getElementById('ircSummaryCards')?.classList.remove('hidden');

            // ── Render Tab A ─────────────────────────────────────────────────
            if (matchDiv) {
                if (!matchRows.length) {
                    matchDiv.innerHTML = '<div class="text-center text-gray-400 py-12">لا توجد فواتير عناية في هذه الفترة</div>';
                } else {
                    matchDiv.innerHTML = `
                    <div class="overflow-x-auto">
                    <table class="w-full text-sm border-collapse">
                        <thead>
                            <tr class="bg-slate-100 text-slate-600 text-xs">
                                <th class="px-3 py-2 text-right font-semibold">المريض</th>
                                <th class="px-3 py-2 text-right font-semibold">الرقم القومي</th>
                                <th class="px-3 py-2 text-right font-semibold">فترة الإقامة</th>
                                <th class="px-3 py-2 text-right font-semibold">رقم الفاتورة</th>
                                <th class="px-3 py-2 text-left font-semibold">إجمالي الخدمات العشر (ج.م)</th>
                                <th class="px-3 py-2 text-left font-semibold">إجمالي الإيرادات المسجّلة (ج.م)</th>
                                <th class="px-3 py-2 text-left font-semibold">الفرق</th>
                                <th class="px-3 py-2 text-center font-semibold">الحالة</th>
                            </tr>
                        </thead>
                        <tbody>
                        ${matchRows.map((r, i) => {
                            const bg    = i % 2 === 0 ? 'bg-white' : 'bg-slate-50';
                            const from  = r.bill.stay_from ? new Date(r.bill.stay_from).toLocaleDateString('ar-EG') : '-';
                            const to    = r.bill.stay_to   ? new Date(r.bill.stay_to).toLocaleDateString('ar-EG')   : '-';
                            const badge = r.matched
                                ? '<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-xs font-semibold">✅ مطابق</span>'
                                : r.partial
                                ? '<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-xs font-semibold">⚠️ فرق</span>'
                                : '<span class="px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-xs font-semibold">❌ لا إيراد</span>';
                            const diffText = r.matched ? '—'
                                : (r.diff > 0
                                    ? `<span class="text-red-600 font-semibold">+${r.diff.toLocaleString('ar-EG')}</span>`
                                    : `<span class="text-blue-600 font-semibold">${r.diff.toLocaleString('ar-EG')}</span>`);
                            return `
                            <tr class="${bg} border-b border-gray-100 hover:bg-teal-50 transition">
                                <td class="px-3 py-2 font-medium">${r.bill.patient_name || '-'}</td>
                                <td class="px-3 py-2 text-xs text-gray-500 font-mono">${r.bill.patient_nid || '-'}</td>
                                <td class="px-3 py-2 text-xs text-gray-500">${from} → ${to}</td>
                                <td class="px-3 py-2 text-xs text-indigo-600 font-mono">${r.bill.bill_number || '-'}</td>
                                <td class="px-3 py-2 text-left font-semibold text-slate-700">${r.billTrackedTotal.toLocaleString('ar-EG')}</td>
                                <td class="px-3 py-2 text-left font-semibold text-emerald-700">${r.revTotal.toLocaleString('ar-EG')}</td>
                                <td class="px-3 py-2 text-left">${diffText}</td>
                                <td class="px-3 py-2 text-center">${badge}</td>
                            </tr>`;
                        }).join('')}
                        </tbody>
                    </table>
                    </div>
                    <div class="mt-4 flex flex-wrap gap-4 text-xs text-gray-500 border-t pt-3">
                        <span>✅ مطابق: الفرق أقل من 0.01 ج.م</span>
                        <span>⚠️ فرق: يوجد إيرادات ولكن المبلغ مختلف</span>
                        <span>❌ لا إيراد: لم يُسجَّل أي إيراد لهذا المريض في الفترة المحددة</span>
                    </div>`;
                }
            }

            // ── Render Tab B ─────────────────────────────────────────────────
            if (nobillDiv) {
                if (!deptId) {
                    nobillDiv.innerHTML = '<div class="text-center text-amber-500 py-12 text-sm">يرجى اختيار قسم العناية لعرض هذه البيانات</div>';
                } else if (!noBillPatients.length) {
                    nobillDiv.innerHTML = '<div class="text-center text-emerald-500 py-12 text-sm">✅ جميع المرضى الذين لديهم إيرادات في هذا القسم لديهم فاتورة عناية</div>';
                } else {
                    nobillDiv.innerHTML = `
                    <div class="mb-3 text-sm text-red-600 font-semibold bg-red-50 border border-red-200 rounded-lg px-4 py-2">
                        ⚠️ ${noBillPatients.length} مريض لديهم إيرادات مسجّلة في قسم العناية ولكن لا توجد فاتورة عناية مركزة لهم في هذه الفترة
                    </div>
                    <div class="overflow-x-auto">
                    <table class="w-full text-sm border-collapse">
                        <thead>
                            <tr class="bg-slate-100 text-slate-600 text-xs">
                                <th class="px-3 py-2 text-right font-semibold">اسم المريض</th>
                                <th class="px-3 py-2 text-right font-semibold">الرقم القومي</th>
                                <th class="px-3 py-2 text-left font-semibold">عدد إدخالات الإيراد</th>
                                <th class="px-3 py-2 text-left font-semibold">إجمالي الإيرادات (ج.م)</th>
                            </tr>
                        </thead>
                        <tbody>
                        ${noBillPatients.map((p, i) => `
                            <tr class="${i%2===0?'bg-white':'bg-slate-50'} border-b border-gray-100 hover:bg-red-50 transition">
                                <td class="px-3 py-2 font-medium">${p.name}</td>
                                <td class="px-3 py-2 text-xs font-mono text-gray-500">${p.nid}</td>
                                <td class="px-3 py-2 text-left text-blue-700 font-semibold">${p.entries.length}</td>
                                <td class="px-3 py-2 text-left font-bold text-emerald-700">${Math.round(p.total).toLocaleString('ar-EG')}</td>
                            </tr>`).join('')}
                        </tbody>
                    </table>
                    </div>`;
                }
            }

        } catch (err) {
            console.error('IRC analyze error:', err);
            const msg = `<div class="text-center text-red-400 py-12">❌ فشل التحليل: ${err.message}</div>`;
            if (matchDiv)  matchDiv.innerHTML  = msg;
            if (nobillDiv) nobillDiv.innerHTML = msg;
            if (window.showToast) window.showToast('❌ فشل التحليل: ' + err.message, 'error');
        }
    };

    /* ─── Init ──────────────────────────────────────────────────────────────── */
    function init() {
        console.log('🔄 Initializing ICU Revenue Cycle Module...');
        try {
            if (!createSection()) {
                console.warn('⚠️ ICU Revenue Cycle: main container not found, retrying...');
                setTimeout(init, 1000);
                return;
            }

            // Set default date range (current month)
            const now   = new Date();
            const first = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
            const last  = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];
            const s = document.getElementById('ircStartDate');
            const e = document.getElementById('ircEndDate');
            if (s) s.value = first;
            if (e) e.value = last;

            // Load departments for the dept selector
            loadDepts();

            window.icuRevenueCycleReady = true;
            console.log('✅ ICU Revenue Cycle Module ready');
        } catch (err) {
            console.error('❌ ICU Revenue Cycle Module failed:', err);
            window.icuRevenueCycleReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
