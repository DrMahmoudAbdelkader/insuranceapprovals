/**
 * Revenue Management Module - Daily revenue entry and reporting
 * OPTIMIZED: Batch user name fetching + caching
 */

(function() {
    console.log('💰 Revenue Management Module loading...');

    window.revenueModuleReady = false;

    let allPatients = [];
    let departments = [];
    let financialCategories = [];
    let currentRevenueData = [];
    let patientSearchTimeout = null;
    let editingRevenueId = null;

    // ── Bundle / cross-dept config ────────────────────────────────────────────
    // Department name fragments (Arabic) that are "collecting departments" —
    // i.e. they collect bundled decree revenue on behalf of other departments.
    // Edit this list to match your actual department names.
    const COLLECTING_DEPT_KEYWORDS = ['غرفة عمليات', 'عمليات', 'رعاية مركزة', 'زراعة نخاع', 'O.R', 'ICU', 'BMT'];

    // ── Service-type tracking config ──────────────────────────────────────────
    // These departments are the ones where a single submission can legitimately
    // represent different underlying service types (medication, lab, scan, ...).
    // Business rule: a providing department will not accept a bill that mixes
    // service types — every bill covers exactly ONE service type — so the type
    // is fully known at submission time, and tagging it here costs nothing extra.
    // Edit this list to match your actual department names (Arabic spelling
    // variants included, since ة/ه endings are used inconsistently in the DB).
    const SERVICE_TYPE_DEPT_KEYWORDS = [
        'العناية المركزة', 'العنايه المركزه',
        'زرع النخاع', 'زراعة النخاع', 'زراعة نخاع',
        'الطوارئ',
        'الاقتصادي',
        'الجراحة', 'الجراحه',
        'الأطفال', 'الاطفال',
        'الداخلي اورام', 'الداخلي أورام', 'داخلي اورام',
        'العيادات الخارجية', 'العيادات الخارجيه',
    ];
    const SERVICE_TYPES = [
        'دواء', 'تحليل مختبري', 'أشعة', 'تدخل / إجراء طبي', 'باثولوجي',
        'بنك الدم', 'مستلزمات', 'إقامة', 'رسوم مرافق', 'أتعاب طبيب',
        'رسوم خدمة تمريضية', 'رسوم إشراف طبي', 'أخرى',
    ];
    function isServiceTypeDept(deptName) {
        if (!deptName) return false;
        return SERVICE_TYPE_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    // ── Economy ("الاقتصادي") tracking config ─────────────────────────────────
    // Economy patients are recorded with main=sub="الاقتصادي" on purpose (that's
    // the workflow staff already know, and it's what makes the entry count as
    // direct revenue). But an economy patient is always physically served by
    // some real department — ICU, O.R, Lab, etc. This field captures WHICH
    // department actually served them, without changing the main/sub dept
    // selection staff are used to.
    const ECONOMY_DEPT_KEYWORDS = ['الاقتصادي'];
    function isEconomyDept(deptName) {
        if (!deptName) return false;
        return ECONOMY_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    let bundleRows = [];      // [{id, deptId, deptName, value}]
    let bundleRowCounter = 0;
    let _lastReceiptData = null;  // stores last saved receipt so the print button can re-use it
    let _isSavingRevenue = false; // guards saveRevenueEntry() against double-submit (slow-network double-clicks)

    // ── PATCH A: Role loading — delegate to shared-utils.js (single cache, zero extra API calls) ──
    async function _loadRole() {
        if (typeof window.getSharedRole === 'function') {
            return window.getSharedRole();   // already cached after login
        }
        // Fallback for edge case where shared-utils.js isn't loaded yet
        const role = window.currentUserRole || localStorage.getItem('_cachedUserRole') || 'staff';
        return {
            role,
            viewAll:     ['admin', 'manager', 'supervisor', 'viewer'].includes(role),
            isAdmin:     role === 'admin',
            allowedDepts: window.currentUserAllowedDeptIds || [],
        };
    }

    // ── PATCH B: User-name lookup — delegate to shared-utils.js (global cache) ──
    async function fetchUserNamesBatch(userIds) {
        if (typeof window.fetchUserNamesBatch === 'function') {
            return window.fetchUserNamesBatch(userIds);
        }
        // Fallback — inline single-call implementation if shared-utils isn't present
        if (!userIds || userIds.length === 0) return {};
        const unique = [...new Set(userIds.filter(Boolean))];
        if (unique.length === 0) return {};
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/profiles?select=id,full_name&id=in.(${unique.join(',')})`,
                { headers }
            );
            const map = {};
            response.data.forEach(p => { map[p.id] = p.full_name || 'غير معروف'; });
            unique.forEach(id => { if (!map[id]) map[id] = 'غير معروف'; });
            return map;
        } catch(e) {
            const map = {};
            unique.forEach(id => { map[id] = 'غير معروف'; });
            return map;
        }
    }

    // ── PATCH C: Paginated fetcher — delegate to shared-utils.js (same retry logic, no duplication) ──
    async function fetchAllPages(baseQuery, headers, pageSize = 1000) {
        if (typeof window.fetchAllPages === 'function') {
            return window.fetchAllPages(baseQuery, headers, pageSize);
        }
        // Fallback with retry if shared-utils.js isn't loaded
        const MAX_RETRY = 3;
        let allData = [], offset = 0;
        while (true) {
            const pageUrl = `${baseQuery}&limit=${pageSize}&offset=${offset}`;
            let pageData = null;
            for (let attempt = 0; attempt < MAX_RETRY; attempt++) {
                try {
                    const response = await axios.get(pageUrl, { headers });
                    pageData = response.data || [];
                    break;
                } catch(e) {
                    if (attempt === MAX_RETRY - 1) throw e;
                    await new Promise(r => setTimeout(r, 800 * Math.pow(2, attempt)));
                }
            }
            allData = allData.concat(pageData);
            if (pageData.length < pageSize) break;
            offset += pageSize;
            if (offset > 200000) break;
        }
        return allData;
    }

    // Get user name by ID — delegates to fetchUserNamesBatch (shared-utils cache)
    async function getUserName(userId) {
        if (!userId) return 'غير معروف';
        const nameMap = await fetchUserNamesBatch([userId]);
        return nameMap[userId] || 'غير معروف';
    }

    // Create Revenue section
    function createRevenueSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;

        if (document.getElementById('revenueSection')) return true;

        const revenueSection = document.createElement('div');
        revenueSection.id = 'revenueSection';
        revenueSection.className = 'section hidden';
        revenueSection.innerHTML = `
            <div class="grid md:grid-cols-2 gap-6">
                <!-- Entry Form -->
                <div class="bg-white rounded-xl shadow p-6">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold">تسجيل إيرادات يومية</h2>
                        <div id="editModeIndicator" class="hidden text-amber-600 bg-amber-50 px-3 py-1 rounded-lg text-sm">
                            <i class="ri-edit-line"></i> وضع التعديل
                        </div>
                    </div>

                    <div class="mb-4 relative">
                        <label class="block text-sm font-medium mb-2">البحث عن مريض *</label>
                        <input type="text" id="revenuePatientSearch" placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف" 
                               class="w-full p-2 border rounded-lg" autocomplete="off">
                        <input type="hidden" id="revenuePatientId">
                        <div id="revenuePatientDropdown" class="absolute z-50 w-full bg-white border rounded-lg shadow-lg max-h-60 overflow-y-auto hidden" style="top: 100%; left: 0; right: 0;"></div>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">رقم القرار (اختياري)</label>
                        <input type="text" id="revenueDecreeNumber" placeholder="مثال: 202536047230" 
                               class="w-full p-2 border rounded-lg">
                        <p class="text-xs text-gray-500 mt-1">رقم القرار غير مطلوب - يمكن تركه فارغاً</p>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">تاريخ تقديم الخدمة *</label>
                        <input type="date" id="revenueDate" class="w-full p-2 border rounded-lg">
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">القسم الرئيسي *</label>
                        <select id="revenueDepartment" class="w-full p-2 border rounded-lg" onchange="onMainDeptChange()">
                            <option value="">اختر القسم الرئيسي</option>
                        </select>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">القسم الفرعي *</label>
                        <select id="revenueSubDepartment" class="w-full p-2 border rounded-lg" onchange="onSubDeptChange()">
                            <option value="">اختر القسم الفرعي</option>
                        </select>

                        <!-- Cross-dept confirmation banner (shown when main ≠ sub, non-bundle) -->
                        <div id="crossDeptBanner" class="hidden mt-2 p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm">
                            <div class="flex items-start gap-2">
                                <span class="text-amber-500 text-lg leading-tight">⚠️</span>
                                <div>
                                    <span class="font-bold text-amber-700">تأكيد خدمة متقاطعة:</span>
                                    <span class="text-gray-700"> القسم <strong id="crossMainName"></strong> قدّم الخدمة، والقسم <strong id="crossSubName"></strong> سيحصّل الإيراد. تأكد أن هذا صحيح قبل الحفظ.</span>
                                </div>
                            </div>
                        </div>

                        <!-- Pathology / zero-value contribution suggestion -->
                        <div id="pathologyContribBanner" class="hidden mt-2 p-3 bg-purple-50 border border-purple-300 rounded-lg text-sm">
                            <div class="flex items-start gap-2">
                                <span class="text-purple-500 text-lg leading-tight">🔬</span>
                                <div>
                                    <span class="font-bold text-purple-700">وضع التتبع:</span>
                                    <span class="text-gray-700"> إذا كان القسم الرئيسي يساهم في الخدمة فقط دون تحصيل إيرادها (مثل الباثولوجي)، فعّل وضع التتبع لتسجيل الحالة بقيمة صفر.</span>
                                </div>
                            </div>
                            <label class="flex items-center gap-2 mt-2 cursor-pointer">
                                <input type="checkbox" id="pathologyModeCheck" class="w-4 h-4 accent-purple-600" onchange="togglePathologyMode()">
                                <span class="text-purple-700 font-semibold text-xs">تفعيل وضع التتبع (قيمة = صفر — لأغراض الإحصاء فقط)</span>
                            </label>
                        </div>

                        <div class="mt-2 rounded-lg overflow-hidden border border-blue-200 text-xs">
                            <div class="bg-blue-600 text-white px-3 py-1 font-bold">دليل اختيار القسم الرئيسي والفرعي</div>
                            <div class="bg-emerald-50 border-b border-blue-100 px-3 py-2 flex items-start gap-2">
                                <span class="text-emerald-600 font-bold mt-0.5">●</span>
                                <div>
                                    <span class="font-bold text-emerald-700">إيراد مباشر:</span>
                                    <span class="text-gray-700"> اختر <strong>نفس القسم</strong> في الرئيسي والفرعي — القسم قدّم الخدمة <u>وحصّل</u>  إيرادها بنفسه - قام بتسميح الخدمه - .</span>
                                </div>
                            </div>
                            <div class="bg-orange-50 px-3 py-2 flex items-start gap-2">
                                <span class="text-orange-500 font-bold mt-0.5">●</span>
                                <div>
                                    <span class="font-bold text-orange-700">خدمة متقاطعة:</span>
                                    <span class="text-gray-700"> اختر <strong>قسمين مختلفين</strong> — <strong>القسم الرئيسي</strong> هو الذي <u>قدّم الخدمة</u> فعلياً، و<strong>القسم الفرعي</strong> هو الذي <u>حصّل الإيراد</u> (قام بتسميح الخدمه).</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         BUNDLE MODE — appears automatically when the selected
                         main department is a collecting dept (O.R / ICU / BMT).
                         The O.R user enters the full decree value and allocates
                         it to each contributing department. Save is locked until
                         the numbers balance. The system then auto-creates all
                         cross-department entries without any other dept needing
                         to submit anything.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="bundleModeSection" class="hidden mb-4 p-4 bg-indigo-50 border border-indigo-300 rounded-xl">
                        <div class="flex items-center gap-2 mb-3">
                            <span class="text-xl">🏥</span>
                            <h3 class="font-bold text-indigo-700">وضع القرار الحكومي المجمّع</h3>
                            <span class="text-xs bg-indigo-200 text-indigo-800 px-2 py-0.5 rounded-full">نظام التوزيع الآلي</span>
                        </div>
                        <p class="text-xs text-indigo-600 mb-3">
                            ادخل قيمة القرار الكاملة ثم وزّعها على الأقسام المشاركة. لن يُحفظ القرار إلا إذا تساوى مجموع التوزيع مع قيمة القرار تماماً.
                            سيقوم النظام بإنشاء إدخالات التتبع لكل قسم تلقائياً.
                        </p>

                        <!-- Decree total vs allocated balance -->
                        <div class="grid grid-cols-3 gap-2 mb-3">
                            <div class="bg-white rounded-lg p-2 text-center border">
                                <div class="text-xs text-gray-500">قيمة القرار</div>
                                <div id="bundleDecreeTotalDisplay" class="font-bold text-indigo-700">0</div>
                            </div>
                            <div class="bg-white rounded-lg p-2 text-center border">
                                <div class="text-xs text-gray-500">الموزّع حتى الآن</div>
                                <div id="bundleAllocatedDisplay" class="font-bold text-orange-600">0</div>
                            </div>
                            <div class="bg-white rounded-lg p-2 text-center border">
                                <div class="text-xs text-gray-500">المتبقي</div>
                                <div id="bundleRemainingDisplay" class="font-bold text-green-600">0</div>
                            </div>
                        </div>

                        <!-- Balance status -->
                        <div id="bundleBalanceStatus" class="hidden mb-3 p-2 rounded-lg text-xs text-center font-bold"></div>

                        <!-- Contributing departments rows -->
                        <div id="bundleRowsContainer" class="space-y-2 mb-3"></div>

                        <button type="button" onclick="addBundleRow()"
                                class="text-xs bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700">
                            <i class="ri-add-line"></i> إضافة قسم مشارك
                        </button>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         SERVICE-TYPE DROPDOWN — appears only for the 8 mixed-
                         service departments (ICU, BMT, ER, Economic, Surgery,
                         Pediatrics, Inpatient Oncology, Outpatient Clinics),
                         and only outside bundle mode. Mandatory when shown.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="serviceTypeSection" class="hidden mb-4 p-3 bg-teal-50 border border-teal-300 rounded-xl">
                        <label class="block text-sm font-bold mb-2 text-teal-700">نوع الخدمة المقدمة *</label>
                        <select id="revenueServiceType" class="w-full p-2 border rounded-lg" onchange="onServiceTypeChange()">
                            <option value="">اختر نوع الخدمة</option>
                            ${SERVICE_TYPES.map(t => `<option value="${t}">${t}</option>`).join('')}
                        </select>
                        <textarea id="revenueServiceTypeOther" rows="2" placeholder="حدد نوع الخدمة (أخرى)..."
                                  class="hidden w-full p-2 border rounded-lg mt-2"></textarea>
                        <p class="text-xs text-teal-600 mt-1">
                            هذا القسم قد يقدم أكثر من نوع خدمة — حدد نوع الخدمة في هذه الفاتورة بدقة لضمان صحة تتبع صرف الأدوية والخدمات.
                            كل فاتورة يجب أن تحمل نوع خدمة واحد فقط — إن احتوت الحالة على أكثر من نوع خدمة، سجّل فاتورة منفصلة لكل نوع.
                        </p>
                    </div>

                    <!-- ══════════════════════════════════════════════════════════
                         ECONOMY ACTUAL-DEPARTMENT TRACKER — appears only when
                         main dept = "الاقتصادي". Main/Sub dept selection stays
                         exactly "الاقتصادي"/"الاقتصادي" as staff already do it
                         (so it still counts as direct revenue) — this field only
                         adds WHERE the economy patient was actually served, so
                         it can be broken down by real department later.
                    ═══════════════════════════════════════════════════════════ -->
                    <div id="economyActualDeptSection" class="hidden mb-4 p-3 bg-sky-50 border border-sky-300 rounded-xl">
                        <label class="block text-sm font-bold mb-2 text-sky-700">القسم الذي تلقى فيه المريض الخدمة فعلياً *</label>
                        <select id="revenueEconomyActualDept" class="w-full p-2 border rounded-lg">
                            <option value="">اختر القسم الفعلي</option>
                        </select>
                        <p class="text-xs text-sky-600 mt-1">
                                                            اختر قسم الداخلي اورام في حالة تلقي  المريض للخدمه بالدور الرابع V.I.P
                        </p>
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">الفئة المالية *</label>
                        <select id="revenueFinancialCategory" class="w-full p-2 border rounded-lg">
                            <option value="">اختر الفئة المالية</option>
                        </select>
                    </div>

                    <div class="mb-4" id="revenueValueContainer">
                        <label class="block text-sm font-medium mb-2">قيمة الإيراد (ج.م) *</label>
                        <input type="number" id="revenueValue" placeholder="0.00" class="w-full p-2 border rounded-lg" step="0.01"
                               oninput="onRevenueValueInput()">
                    </div>

                    <div class="mb-4">
                        <label class="block text-sm font-medium mb-2">ملاحظات</label>
                        <textarea id="revenueNotes" rows="2" class="w-full p-2 border rounded-lg" placeholder="أي ملاحظات إضافية..."></textarea>
                    </div>

                    <div class="flex gap-3">
                        <button onclick="saveRevenueEntry()" id="saveRevenueBtn" class="bg-emerald-600 text-white flex-1 py-2 rounded-lg hover:bg-emerald-700">
                            <i class="ri-save-line"></i> تسجيل الإيراد
                        </button>
                        <button onclick="cancelEditRevenue()" id="cancelEditBtn" class="bg-gray-300 text-gray-700 flex-1 py-2 rounded-lg hover:bg-gray-400 hidden">
                            <i class="ri-close-line"></i> إلغاء التعديل
                        </button>
                    </div>
                </div>

                <!-- Today's Quick Stats -->
                <div class="bg-white rounded-xl shadow p-6">
                    <h2 class="text-xl font-bold mb-4">إحصائيات اليوم</h2>
                    <div id="todayStats" class="space-y-3">
                        <div class="text-center text-gray-400 py-8">جاري التحميل...</div>
                    </div>
                </div>
            </div>

            <!-- Reports Section -->
            <div class="mt-6 bg-white rounded-xl shadow p-6">
                <h2 class="text-xl font-bold mb-4">تقارير الإيرادات</h2>

                <div class="grid md:grid-cols-6 gap-3 mb-4">
                    <div>
                        <label class="block text-sm font-medium mb-1">من تاريخ</label>
                        <input type="date" id="revenueReportStartDate" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">إلى تاريخ</label>
                        <input type="date" id="revenueReportEndDate" class="w-full p-2 border rounded-lg">
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">القسم الرئيسي</label>
                        <select id="revenueReportDepartment" class="w-full p-2 border rounded-lg">
                            <option value="all">جميع الأقسام الرئيسية</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">القسم الفرعي</label>
                        <select id="revenueReportSubDepartment" class="w-full p-2 border rounded-lg">
                            <option value="all">جميع الأقسام الفرعية</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-sm font-medium mb-1">الفئة المالية</label>
                        <select id="revenueReportFinancialCategory" class="w-full p-2 border rounded-lg">
                            <option value="all">جميع الفئات</option>
                        </select>
                    </div>
                    <div class="flex items-end">
                        <button onclick="generateRevenueReport()" class="bg-indigo-600 text-white w-full py-2 rounded-lg">
                            <i class="ri-bar-chart-line"></i> عرض التقرير
                        </button>
                    </div>
                </div>

                <div id="revenueSummaryCards" class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4"></div>

                <div id="revenueReportResults" class="overflow-x-auto max-h-[400px] overflow-y-auto">
                    <div class="text-center text-gray-400 py-8">اختر الفترة لعرض التقرير</div>
                </div>

                <div class="flex flex-wrap gap-3 mt-4">
                    <button onclick="exportDirectToExcel()" class="bg-emerald-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-file-excel-line"></i> تصدير الإيرادات المباشرة
                    </button>
                    <button onclick="exportCrossToExcel()" class="bg-orange-500 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-file-excel-line"></i> تصدير الخدمات المتقاطعة
                    </button>
                    <button onclick="printRevenueReport()" class="bg-gray-600 text-white px-4 py-2 rounded-lg text-sm">
                        <i class="ri-printer-line"></i> طباعة
                    </button>
                </div>
            </div>
        `;

        mainContainer.appendChild(revenueSection);
        console.log('✅ Revenue section created');
        return true;
    }

    function addRevenueSidebarButton() {
        let sidebar = document.querySelector('.w-64 .space-y-2');
        if (!sidebar) sidebar = document.querySelector('.p-4.space-y-2');
        if (!sidebar) sidebar = document.querySelector('.w-64.bg-white.shadow-md .p-4.space-y-2');

        if (!sidebar) {
            const buttons = document.querySelectorAll('.sidebar-btn');
            if (buttons.length > 0 && buttons[0].parentElement) {
                sidebar = buttons[0].parentElement;
            }
        }

        if (!sidebar) return false;

        if (document.querySelector('button[data-module="revenueSection"]')) return true;

        const button = document.createElement('button');
        button.setAttribute('data-module', 'revenueSection');
        button.className = 'sidebar-btn w-full text-right p-3 rounded-lg hover:bg-gray-100 flex items-center justify-between';
        button.innerHTML = `<span>💰 الإيرادات اليومية</span><i class="ri-money-dollar-circle-line"></i>`;
        button.onclick = () => {
            document.querySelectorAll('.section').forEach(sec => sec.classList.add('hidden'));
            const revenueSec = document.getElementById('revenueSection');
            if (revenueSec) revenueSec.classList.remove('hidden');
            document.querySelectorAll('.sidebar-btn').forEach(btn => btn.classList.remove('bg-gray-100'));
            button.classList.add('bg-gray-100');
            cancelEditRevenue();
            loadRevenueEntriesList();
        };
        sidebar.appendChild(button);
        console.log('✅ Revenue sidebar button added');
        return true;
    }

    // Get current user ID
    function getCurrentUserId() {
        if (window.currentUser && window.currentUser.user && window.currentUser.user.id) {
            return window.currentUser.user.id;
        }

        const accessToken = localStorage.getItem('access_token');
        if (accessToken) {
            try {
                const payload = JSON.parse(atob(accessToken.split('.')[1]));
                if (payload.sub) {
                    return payload.sub;
                }
            } catch(e) {}
        }
        return null;
    }

    // Both functions now use the shared _loadRole() cache — zero duplicate API calls
    async function canViewAllData() { return (await _loadRole()).viewAll; }
    async function isAdminUser()    { return (await _loadRole()).isAdmin; }

    // Load departments and financial categories
    async function loadRevenueData() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            console.log('Loading departments...');
            const deptRes = await axios.get(`${SUPABASE_URL}/rest/v1/departments?select=id,name_ar&is_active=eq.true&order=name_ar.asc`, { headers });
            departments = deptRes.data;
            console.log(`Loaded ${departments.length} departments`);

            // dept_viewer: restrict visible departments to their assigned ones
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            const visibleDepts = allowedDepts.length > 0
                ? departments.filter(d => allowedDepts.includes(d.id) || allowedDepts.includes(String(d.id)))
                : departments;

            const deptSelect = document.getElementById('revenueDepartment');
            if (deptSelect) {
                deptSelect.innerHTML = '<option value="">اختر القسم الرئيسي</option>' + 
                    visibleDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const subDeptSelect = document.getElementById('revenueSubDepartment');
            if (subDeptSelect) {
                subDeptSelect.innerHTML = '<option value="">اختر القسم الفرعي</option>' + 
                    visibleDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const economyDeptSelect = document.getElementById('revenueEconomyActualDept');
            if (economyDeptSelect) {
                const realDepts = visibleDepts.filter(d => !isEconomyDept(d.name_ar));
                economyDeptSelect.innerHTML = '<option value="">اختر القسم الفعلي</option>' +
                    realDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const reportDeptSelect = document.getElementById('revenueReportDepartment');
            if (reportDeptSelect) {
                const label = allowedDepts.length > 0 ? 'أقسامي المعيَّنة' : 'جميع الأقسام الرئيسية';
                reportDeptSelect.innerHTML = `<option value="all">${label}</option>` + 
                    visibleDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            const reportSubDeptSelect = document.getElementById('revenueReportSubDepartment');
            if (reportSubDeptSelect) {
                reportSubDeptSelect.innerHTML = '<option value="all">جميع الأقسام الفرعية</option>' + 
                    visibleDepts.map(d => `<option value="${d.id}">${d.name_ar}</option>`).join('');
            }

            console.log('Loading financial categories...');
            const catRes = await axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=*&order=category_name.asc`, { headers });
            financialCategories = catRes.data;
            console.log(`Loaded ${financialCategories.length} categories`);

            const catSelect = document.getElementById('revenueFinancialCategory');
            if (catSelect) {
                catSelect.innerHTML = '<option value="">اختر الفئة المالية</option>' + 
                    financialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('');
            }

            const reportCatSelect = document.getElementById('revenueReportFinancialCategory');
            if (reportCatSelect) {
                reportCatSelect.innerHTML = '<option value="all">جميع الفئات</option>' + 
                    financialCategories.map(c => `<option value="${c.id}">${c.category_name}</option>`).join('');
            }

            console.log('✅ Revenue data loaded successfully');
        } catch(e) {
            console.error('Error loading revenue data:', e);
        }
    }

    // Load revenue entries list for editing - OPTIMIZED with batch user name fetching
    async function loadRevenueEntriesList() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();
        const adminUser = await isAdminUser();

        // Skip if we cannot identify the user and they're not admin/manager
        if (!viewAll && !userId) return;

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id),financial_categories(category_name)&order=created_at.desc&limit=100`;

            // If not admin/manager, filter by user
            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            }

            // dept_viewer: restrict to allowed departments only
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            if (allowedDepts.length > 0) {
                query += `&department_id=in.(${allowedDepts.join(',')})`;
            }

            const response = await axios.get(query, { headers: headers });
            let data = response.data;

            // Resolve department names client-side from already-loaded departments array
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' },
                economy_actual_department_name: r.economy_actual_department_id
                    ? (departments.find(d => d.id === r.economy_actual_department_id)?.name_ar || '-')
                    : null
            }));

            // OPTIMIZED: Batch fetch ALL user names in ONE API call
            if (viewAll && data.length > 0) {
                const userIds = data.map(r => r.created_by).filter(id => id);
                if (userIds.length > 0) {
                    const userNames = await fetchUserNamesBatch(userIds);
                    for (let i = 0; i < data.length; i++) {
                        data[i].created_by_name = userNames[data[i].created_by] || 'غير معروف';
                    }
                }
            }

            const container = document.getElementById('revenueReportResults');
            if (!container) return;

            if (data.length === 0) {
                return;
            }

            // Store data globally so search filter can access it
            window._revenueEntriesData    = data;
            window._revenueEntriesViewAll = viewAll;
            window._revenueEntriesUserId  = userId;
            window._revenueEntriesIsAdmin = adminUser;

            const tableHtml = generateRevenueTableWithSearch(data, viewAll, userId, adminUser);
            container.innerHTML = tableHtml;

        } catch(e) {
            console.error('Error loading revenue entries:', e);
        }
    }

    // Filter entries table by national ID, patient name, decree number, or department.
    // Uses data-search / data-revenue attributes on each <tr> for show/hide — no HTML
    // rebuild on every keystroke, so no TypeError from null total_value.
    function filterRevenueEntries() {
        const term = (document.getElementById('revenueEntrySearch')?.value || '').trim().toLowerCase();
        const data = window._revenueEntriesData || [];

        // Collect all searchable rows from EITHER the regular list OR the report content
        const allRows = Array.from(
            document.querySelectorAll(
                '#revenueEntriesTbody tr[data-search], #revenueReportContent tr[data-search]'
            )
        );

        if (!allRows.length) {
            // No rows stamped with data-search yet — table not rendered or is stale
            if (!window._revenueReportMode) loadRevenueEntriesList();
            return;
        }

        let visibleCount = 0, visibleRevenue = 0;

        allRows.forEach(row => {
            const haystack = row.getAttribute('data-search') || '';
            const matches  = !term || haystack.includes(term);
            row.style.display = matches ? '' : 'none';
            if (matches) {
                visibleCount++;
                visibleRevenue += parseFloat(row.getAttribute('data-revenue') || '0') || 0;
            }
        });

        // Update summary strip
        const summary = document.getElementById('revenueEntriesSummary');
        if (summary) {
            const viewAll = window._revenueEntriesViewAll || window._revenueReportViewAll;
            if (term) {
                summary.innerHTML =
                    `<strong>نتائج البحث:</strong> ${visibleCount} إدخال — إجمالي: <strong>${Math.round(visibleRevenue).toLocaleString()} ج.م</strong>`;
            } else {
                const total = data.reduce((s, r) => s + (r.total_value || 0), 0);
                const label = viewAll ? 'إجمالي الإيرادات' : 'إجمالي إيراداتك';
                summary.innerHTML =
                    `<strong>${label}:</strong> ${total.toLocaleString()} ج.م &nbsp;|&nbsp; <strong>عدد الإدخالات:</strong> ${allRows.length}`;
            }
        }
    }

    function generateRevenueTableWithSearch(data, viewAll, userId, adminUser) {
        const totalRevenue = data.reduce((sum, r) => sum + r.total_value, 0);

        return `
            <!-- Search bar -->
            <div class="mb-3 flex flex-wrap gap-2 items-center">
                <div class="flex-1 min-w-[200px] relative">
                    <input type="text" id="revenueEntrySearch"
                           placeholder="🔍  بحث بالاسم، الرقم القومي، أو رقم القرار..."
                           class="w-full p-2 pl-8 border rounded-lg text-sm focus:ring-2 focus:ring-blue-300"
                           oninput="filterRevenueEntries()">
                </div>
                <div id="revenueEntriesSummary"
                     class="text-sm bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 whitespace-nowrap">
                    <strong>${viewAll ? 'إجمالي الإيرادات:' : 'إجمالي إيراداتك:'}</strong> ${totalRevenue.toLocaleString()} ج.م
                    &nbsp;|&nbsp; <strong>عدد الإدخالات:</strong> ${data.length}
                </div>
            </div>
            ${adminUser ? `<div class="mb-2 px-3 py-1.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-semibold">
                🔐 وضع المدير العام — صلاحية الحذف مفعّلة لحسابك فقط
            </div>` : ''}
            <!-- Table -->
            <div class="overflow-x-auto">
            <table class="w-full text-sm border">
                <thead class="bg-gray-100 sticky top-0">
                    <tr>
                        <th class="p-2 border">التاريخ</th>
                        <th class="p-2 border">رقم القرار</th>
                        <th class="p-2 border">المريض</th>
                        <th class="p-2 border">الرقم القومي</th>
                        <th class="p-2 border">القسم الرئيسي</th>
                        <th class="p-2 border">القسم الفرعي</th>
                        <th class="p-2 border">الفئة المالية</th>
                        <th class="p-2 border">نوع الخدمة</th>
                        <th class="p-2 border">القيمة</th>
                        ${viewAll ? '<th class="p-2 border">تم بواسطة</th>' : ''}
                        <th class="p-2 border">إجراءات</th>
                    </tr>
                </thead>
                <tbody id="revenueEntriesTbody">
                    ${renderRevenueRows(data, viewAll, userId, adminUser)}
                </tbody>
                <tfoot class="bg-gray-100 font-bold">
                    <tr>
                        <td colspan="8" class="p-2 border text-right">الإجمالي</td>
                        <td class="p-2 border">${totalRevenue.toLocaleString()} ج.م</td>
                        ${viewAll ? '<td class="p-2 border"></td>' : ''}
                        <td class="p-2 border"></td>
                    </tr>
                </tfoot>
            </table>
            </div>
        `;
    }

    function renderRevenueRows(data, viewAll, userId, adminUser) {
        if (data.length === 0) {
            const cols = 10 + (viewAll ? 1 : 0);
            return `<tr><td colspan="${cols}" class="p-4 text-center text-gray-400">لا توجد نتائج تطابق البحث</td></tr>`;
        }
        return data.map(r => {
            // Edit: own entry always; admin/manager can edit any
            const canEdit   = viewAll || (userId && r.created_by === userId);
            // Delete: admin ONLY — no one else regardless of viewAll or ownership
            const canDelete = adminUser;
            const isCross   = r.department_id !== r.sub_department_id;
            const rowBg     = r.total_value === 0 ? 'bg-purple-50' : isCross ? 'bg-orange-50' : '';
            const searchKey = [r.patients?.name, String(r.patients?.national_id || ''), r.decree_number, r.main_department?.name_ar, r.sub_department?.name_ar].filter(Boolean).join(' ').toLowerCase();
            const svcType   = r.service_type ? (r.service_type === 'أخرى' ? `أخرى (${r.service_type_other || '-'})` : r.service_type) : '-';
            return `
            <tr class="border-b hover:bg-gray-50 ${rowBg}" data-search="${searchKey.replace(/"/g,'&quot;')}" data-revenue="${r.total_value || 0}">
                <td class="p-2 border">${r.revenue_date}</td>
                <td class="p-2 border font-mono text-xs">${r.decree_number || '-'}</td>
                <td class="p-2 border">${r.patients?.name || '-'}</td>
                <td class="p-2 border font-mono text-xs">${r.patients?.national_id || '-'}</td>
                <td class="p-2 border text-xs">${r.main_department?.name_ar || '-'}${r.economy_actual_department_name ? `<div class="mt-0.5 text-sky-700 bg-sky-50 border border-sky-200 rounded px-1 inline-block">📍 ${r.economy_actual_department_name}</div>` : ''}</td>
                <td class="p-2 border text-xs ${isCross ? 'text-orange-700 font-semibold' : ''}">${r.sub_department?.name_ar || '-'}</td>
                <td class="p-2 border text-xs">${r.financial_categories?.category_name || '-'}</td>
                <td class="p-2 border text-xs ${r.service_type === 'دواء' ? 'text-teal-700 font-semibold' : ''}">${svcType}</td>
                <td class="p-2 border font-semibold ${(r.total_value || 0) === 0 ? 'text-purple-600' : ''}">${(r.total_value || 0).toLocaleString()} ج.م</td>
                ${viewAll ? `<td class="p-2 border text-xs">${r.created_by_name || 'غير معروف'}</td>` : ''}
                <td class="p-2 border whitespace-nowrap">
                    ${canEdit ? `<button onclick="editRevenueEntry(${r.id})" class="text-blue-500 hover:text-blue-700 text-xs px-1.5 py-0.5 border border-blue-300 rounded hover:bg-blue-50"><i class="ri-edit-line"></i> تعديل</button>` : ''}
                    ${canDelete ? `<button onclick="deleteRevenueEntry(${r.id})" class="text-red-500 hover:text-red-700 text-xs px-1.5 py-0.5 border border-red-300 rounded hover:bg-red-50 mr-1"><i class="ri-delete-bin-line"></i> حذف</button>` : ''}
                </td>
            </tr>`;
        }).join('');
    }

    // Search patients with debounce for large database
    async function searchPatientsForRevenue() {
        const searchTerm = document.getElementById('revenuePatientSearch').value.trim();
        const dropdown = document.getElementById('revenuePatientDropdown');

        if (searchTerm.length < 2) {
            dropdown.classList.add('hidden');
            return;
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        if (patientSearchTimeout) clearTimeout(patientSearchTimeout);

        patientSearchTimeout = setTimeout(async () => {
            try {
                const response = await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number&or=(name.ilike.%25${encodeURIComponent(searchTerm)}%25,national_id.ilike.%25${encodeURIComponent(searchTerm)}%25,patient_file_number.ilike.%25${encodeURIComponent(searchTerm)}%25)&limit=50&order=name.asc`,
                    { headers: headers }
                );

                const results = response.data;

                if (results.length > 0) {
                    dropdown.innerHTML = results.map(p => `
                        <div class="dropdown-item p-3 border-b cursor-pointer hover:bg-gray-100" 
                             onclick="selectPatientForRevenue(${p.id}, '${p.name.replace(/'/g, "\\'")}', '${p.national_id}')">
                            <div class="font-semibold">${p.name}</div>
                            <div class="text-sm text-gray-600">📄 ${p.national_id} ${p.patient_file_number ? '| ملف: ' + p.patient_file_number : ''}</div>
                        </div>
                    `).join('');
                    dropdown.classList.remove('hidden');
                } else {
                    dropdown.innerHTML = '<div class="dropdown-item p-3 text-gray-500">❌ لا توجد نتائج تطابق البحث</div>';
                    dropdown.classList.remove('hidden');
                }
            } catch(e) {
                console.error('Search error:', e);
                dropdown.innerHTML = '<div class="dropdown-item p-3 text-red-500">خطأ في البحث</div>';
                dropdown.classList.remove('hidden');
            }
        }, 300);
    }

    function selectPatientForRevenue(id, name, nationalId) {
        document.getElementById('revenuePatientSearch').value = `${name} (${nationalId})`;
        document.getElementById('revenuePatientId').value = id;
        document.getElementById('revenuePatientDropdown').classList.add('hidden');
    }

    // Edit revenue entry
    async function editRevenueEntry(id) {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const response = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(id,name,national_id)&id=eq.${id}`,
                { headers: headers }
            );

            if (response.data && response.data.length > 0) {
                const entry = response.data[0];

                editingRevenueId = entry.id;

                document.getElementById('revenuePatientId').value = entry.patient_id;
                document.getElementById('revenuePatientSearch').value = `${entry.patients?.name} (${entry.patients?.national_id})`;
                document.getElementById('revenueDecreeNumber').value = entry.decree_number || '';
                document.getElementById('revenueDate').value = entry.revenue_date;
                document.getElementById('revenueDepartment').value = entry.department_id;
                onMainDeptChange(); // shows/hides bundle & service-type sections for this dept
                document.getElementById('revenueSubDepartment').value = entry.sub_department_id || '';
                onSubDeptChange();
                document.getElementById('revenueFinancialCategory').value = entry.financial_category_id;
                document.getElementById('revenueValue').value = entry.total_value;
                document.getElementById('revenueNotes').value = entry.notes || '';

                // Restore service-type selection if this entry has one and the
                // section is applicable for its department
                if (entry.service_type && !document.getElementById('serviceTypeSection').classList.contains('hidden')) {
                    document.getElementById('revenueServiceType').value = entry.service_type;
                    onServiceTypeChange();
                    if (entry.service_type === 'أخرى') {
                        document.getElementById('revenueServiceTypeOther').value = entry.service_type_other || '';
                    }
                }

                // Restore economy actual-department selection if this entry has
                // one and the section is applicable (main dept = "الاقتصادي")
                if (entry.economy_actual_department_id && !document.getElementById('economyActualDeptSection').classList.contains('hidden')) {
                    document.getElementById('revenueEconomyActualDept').value = entry.economy_actual_department_id;
                }

                document.getElementById('editModeIndicator').classList.remove('hidden');
                document.getElementById('saveRevenueBtn').innerHTML = '<i class="ri-save-line"></i> تحديث الإيراد';
                document.getElementById('cancelEditBtn').classList.remove('hidden');

                document.getElementById('revenueSection').scrollIntoView({ behavior: 'smooth' });

                window.showToast('يمكنك الآن تعديل البيانات', 'info');
            }
        } catch(e) {
            console.error('Error loading entry for edit:', e);
            window.showToast('خطأ في تحميل البيانات للتعديل', 'error');
        }
    }

    // Delete revenue entry (own entries for staff; any entry for admin/manager)
    async function deleteRevenueEntry(id) {
        // ── Admin-only guard ──────────────────────────────────────────────────
        const admin = await isAdminUser();
        if (!admin) {
            window.showToast('❌ الحذف مخصص للمدير العام فقط — ليس لديك صلاحية هذه العملية', 'error');
            return;
        }

        const reason = prompt('⚠️ سيتم حذف هذا الإيراد نهائياً وأرشفته في سجل الحذف.\nيمكنك إضافة سبب الحذف (اختياري):');
        if (reason === null) return; // user pressed Cancel on the prompt itself

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            // ── Step 1: fetch the full live entry so we archive everything ──────
            const fetchRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${id}&select=*,patients(name)`,
                { headers }
            );
            const entry = fetchRes.data && fetchRes.data[0];
            if (!entry) {
                window.showToast('لم يتم العثور على الإيراد (ربما تم حذفه بالفعل)', 'error');
                loadRevenueEntriesList();
                return;
            }

            // ── Step 2: identify who is deleting it ──────────────────────────────
            const deleterId = getCurrentUserId();
            const deleterName = window.currentUserProfile?.full_name
                || window.currentUser?.user?.email?.split('@')[0]
                || 'غير معروف';

            // ── Step 3: write the audit/archive row BEFORE deleting the live one ─
            const archiveRow = {
                original_id: entry.id,
                entry_snapshot: entry,
                revenue_date: entry.revenue_date,
                total_value: entry.total_value,
                patient_id: entry.patient_id,
                patient_name: entry.patients?.name || null,
                department_id: entry.department_id,
                sub_department_id: entry.sub_department_id,
                decree_number: entry.decree_number || null,
                notes: entry.notes || null,
                deleted_by: deleterId,
                deleted_by_name: deleterName,
                deletion_reason: reason || null
            };

            await axios.post(
                `${SUPABASE_URL}/rest/v1/revenue_entries_deleted`,
                archiveRow,
                { headers: { ...headers, Prefer: 'return=minimal' } }
            );

            // ── Step 4: only now delete the live entry ───────────────────────────
            await axios.delete(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${id}`, { headers });

            window.showToast('✅ تم حذف الإيراد وحفظ نسخة منه في سجل الحذف', 'success');
            loadRevenueEntriesList();
            loadTodayStats();
        } catch(e) {
            console.error('Error deleting entry:', e);
            // If the archive insert failed, we deliberately never reach the
            // axios.delete call above, so the live entry is safe. Surface a
            // clear message so the admin knows the delete did NOT happen.
            window.showToast('⚠️ تعذر حذف الإيراد — لم يتم الحذف حفاظاً على سجل الإيرادات', 'error');
        }
    }

    // View / browse deleted revenue entries (admin only)
    async function loadDeletedRevenueEntries(limit = 200) {
        const admin = await isAdminUser();
        if (!admin) {
            window.showToast('❌ سجل الحذف مخصص للمدير العام فقط', 'error');
            return [];
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};

        try {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/revenue_entries_deleted?select=*&order=deleted_at.desc&limit=${limit}`,
                { headers }
            );
            return res.data || [];
        } catch(e) {
            console.error('Error loading deleted revenue entries:', e);
            window.showToast('خطأ في تحميل سجل الحذف', 'error');
            return [];
        }
    }

    // Cancel edit
    function cancelEditRevenue() {
        editingRevenueId = null;
        clearRevenueForm();
        document.getElementById('editModeIndicator').classList.add('hidden');
        document.getElementById('saveRevenueBtn').innerHTML = '<i class="ri-save-line"></i> تسجيل الإيراد';
        document.getElementById('cancelEditBtn').classList.add('hidden');
        loadRevenueEntriesList();
    }

    // ── Collecting dept detection ─────────────────────────────────────────────
    function isCollectingDept(deptName) {
        if (!deptName) return false;
        return COLLECTING_DEPT_KEYWORDS.some(kw => deptName.includes(kw));
    }

    // ── Called when main dept changes ─────────────────────────────────────────
    function onMainDeptChange() {
        const mainId  = document.getElementById('revenueDepartment').value;
        const dept    = departments.find(d => d.id === parseInt(mainId));
        const isBundle= dept ? isCollectingDept(dept.name_ar) : false;

        const bundleSection = document.getElementById('bundleModeSection');
        const subRow        = document.getElementById('revenueSubDepartment').closest('.mb-4');
        const valueSection  = document.getElementById('revenueValueContainer');

        if (isBundle) {
            // Show bundle section; hide sub-dept row (not needed in bundle mode)
            bundleSection.classList.remove('hidden');
            subRow.classList.add('hidden');
            // Force sub = main (collecting dept collects itself as the anchor)
            document.getElementById('revenueSubDepartment').value = mainId;
            // Show decree value label hint
            valueSection.querySelector('label').textContent = 'قيمة القرار الكاملة (ج.م) *';
            // Reset bundle rows
            bundleRows = [];
            bundleRowCounter = 0;
            document.getElementById('bundleRowsContainer').innerHTML = '';
            updateBundleBalance();
        } else {
            bundleSection.classList.add('hidden');
            subRow.classList.remove('hidden');
            valueSection.querySelector('label').textContent = 'قيمة الإيراد (ج.م) *';
            hideCrossBanner();
        }

        // ── Service-type dropdown: only for the 8 mixed-service depts, and
        //    never in bundle mode (bundle rows already specify the providing
        //    department per row, so the service type is implicit there). ──
        const serviceTypeSection = document.getElementById('serviceTypeSection');
        const needsServiceType   = !isBundle && dept && isServiceTypeDept(dept.name_ar);
        if (serviceTypeSection) {
            if (needsServiceType) {
                serviceTypeSection.classList.remove('hidden');
            } else {
                serviceTypeSection.classList.add('hidden');
                const sel = document.getElementById('revenueServiceType');
                const oth = document.getElementById('revenueServiceTypeOther');
                if (sel) sel.value = '';
                if (oth) { oth.value = ''; oth.classList.add('hidden'); }
            }
        }

        // ── Economy actual-department tracker: only for "الاقتصادي", never in
        //    bundle mode. Does not affect main/sub dept selection at all. ──────
        const economySection = document.getElementById('economyActualDeptSection');
        const needsEconomyDept = !isBundle && dept && isEconomyDept(dept.name_ar);
        if (economySection) {
            if (needsEconomyDept) {
                economySection.classList.remove('hidden');
            } else {
                economySection.classList.add('hidden');
                const econSel = document.getElementById('revenueEconomyActualDept');
                if (econSel) econSel.value = '';
            }
        }

        onSubDeptChange();
    }

    // ── Called when the service-type dropdown changes ─────────────────────────
    function onServiceTypeChange() {
        const val   = document.getElementById('revenueServiceType')?.value;
        const other = document.getElementById('revenueServiceTypeOther');
        if (!other) return;
        if (val === 'أخرى') {
            other.classList.remove('hidden');
        } else {
            other.classList.add('hidden');
            other.value = '';
        }
    }

    // ── Called when sub dept changes ──────────────────────────────────────────
    function onSubDeptChange() {
        const mainId = document.getElementById('revenueDepartment').value;
        const subId  = document.getElementById('revenueSubDepartment').value;
        if (!mainId || !subId) { hideCrossBanner(); hidePathologyBanner(); return; }

        const mainDept = departments.find(d => d.id === parseInt(mainId));
        const subDept  = departments.find(d => d.id === parseInt(subId));

        if (!mainDept || !subDept) { hideCrossBanner(); hidePathologyBanner(); return; }

        const isCross = (mainId !== subId);

        if (isCross) {
            // Show cross warning banner
            document.getElementById('crossMainName').textContent = mainDept.name_ar;
            document.getElementById('crossSubName').textContent  = subDept.name_ar;
            document.getElementById('crossDeptBanner').classList.remove('hidden');
            // Show pathology mode suggestion
            document.getElementById('pathologyContribBanner').classList.remove('hidden');
        } else {
            hideCrossBanner();
            hidePathologyBanner();
        }
    }

    function hideCrossBanner() {
        document.getElementById('crossDeptBanner')?.classList.add('hidden');
    }
    function hidePathologyBanner() {
        const el = document.getElementById('pathologyContribBanner');
        if (el) el.classList.add('hidden');
        const chk = document.getElementById('pathologyModeCheck');
        if (chk) chk.checked = false;
        togglePathologyMode(); // reset value field
    }

    function togglePathologyMode() {
        const isPathMode = document.getElementById('pathologyModeCheck')?.checked;
        const valueInput = document.getElementById('revenueValue');
        if (isPathMode) {
            valueInput.value = '0';
            valueInput.readOnly = true;
            valueInput.classList.add('bg-gray-100', 'text-gray-400');
        } else {
            valueInput.readOnly = false;
            valueInput.classList.remove('bg-gray-100', 'text-gray-400');
            if (valueInput.value === '0') valueInput.value = '';
        }
    }

    // ── Bundle row management ─────────────────────────────────────────────────
    function addBundleRow() {
        const rid = ++bundleRowCounter;
        bundleRows.push({ id: rid, deptId: '', deptName: '', value: 0 });

        const deptOptions = departments.map(d =>
            `<option value="${d.id}">${d.name_ar}</option>`
        ).join('');

        const row = document.createElement('div');
        row.id = `bundleRow_${rid}`;
        row.className = 'flex gap-2 items-center bg-white border border-indigo-200 rounded-lg p-2';
        row.innerHTML = `
            <select onchange="updateBundleRow(${rid}, 'dept', this.value)"
                    class="flex-1 p-1.5 border rounded text-sm">
                <option value="">اختر القسم المشارك</option>
                ${deptOptions}
            </select>
            <input type="number" placeholder="القيمة" min="0" step="0.01"
                   onchange="updateBundleRow(${rid}, 'value', this.value)"
                   oninput="updateBundleRow(${rid}, 'value', this.value)"
                   class="w-32 p-1.5 border rounded text-sm text-left">
            <span class="text-xs text-gray-400">ج.م</span>
            <button type="button" onclick="removeBundleRow(${rid})"
                    class="text-red-400 hover:text-red-600 text-sm px-1">✕</button>
        `;
        document.getElementById('bundleRowsContainer').appendChild(row);
    }

    function updateBundleRow(rid, field, val) {
        const row = bundleRows.find(r => r.id === rid);
        if (!row) return;
        if (field === 'dept') {
            row.deptId   = val;
            const dept   = departments.find(d => d.id === parseInt(val));
            row.deptName = dept ? dept.name_ar : '';
        } else {
            row.value = parseFloat(val) || 0;
        }
        updateBundleBalance();
    }

    function removeBundleRow(rid) {
        bundleRows = bundleRows.filter(r => r.id !== rid);
        document.getElementById(`bundleRow_${rid}`)?.remove();
        updateBundleBalance();
    }

    function onRevenueValueInput() {
        updateBundleBalance();
    }

    function updateBundleBalance() {
        const decreeTotal = parseFloat(document.getElementById('revenueValue')?.value) || 0;
        const allocated   = bundleRows.reduce((s, r) => s + r.value, 0);
        const remaining   = decreeTotal - allocated;

        const dispTotal   = document.getElementById('bundleDecreeTotalDisplay');
        const dispAlloc   = document.getElementById('bundleAllocatedDisplay');
        const dispRem     = document.getElementById('bundleRemainingDisplay');
        const status      = document.getElementById('bundleBalanceStatus');

        if (!dispTotal) return;

        dispTotal.textContent = decreeTotal.toLocaleString();
        dispAlloc.textContent = allocated.toLocaleString();
        dispRem.textContent   = Math.abs(remaining).toLocaleString() + (remaining < 0 ? ' (تجاوز!)' : '');
        dispRem.className     = remaining < -0.01 ? 'font-bold text-red-600' : remaining < 0.01 ? 'font-bold text-green-600' : 'font-bold text-amber-600';

        const saveBtn = document.getElementById('saveRevenueBtn');

        if (document.getElementById('bundleModeSection')?.classList.contains('hidden')) {
            // Not in bundle mode — always enable save
            if (saveBtn) { saveBtn.disabled = false; saveBtn.classList.remove('opacity-50', 'cursor-not-allowed'); }
            status.classList.add('hidden');
            return;
        }

        if (decreeTotal <= 0) {
            status.classList.remove('hidden');
            status.className = 'mb-3 p-2 rounded-lg text-xs text-center font-bold bg-gray-100 text-gray-600';
            status.textContent = 'أدخل قيمة القرار الكاملة أولاً';
            if (saveBtn) { saveBtn.disabled = true; saveBtn.classList.add('opacity-50', 'cursor-not-allowed'); }
            return;
        }

        const balanced = Math.abs(remaining) < 0.01;
        status.classList.remove('hidden');
        if (balanced) {
            status.className = 'mb-3 p-2 rounded-lg text-xs text-center font-bold bg-green-100 text-green-700';
            status.textContent = '✅ التوزيع متوازن — يمكن حفظ القرار';
            if (saveBtn) { saveBtn.disabled = false; saveBtn.classList.remove('opacity-50', 'cursor-not-allowed'); }
        } else {
            status.className = 'mb-3 p-2 rounded-lg text-xs text-center font-bold bg-red-100 text-red-700';
            status.textContent = remaining > 0
                ? `⚠️ لا يزال ${remaining.toLocaleString()} ج.م غير موزع — أضف أقساماً أو عدّل القيم`
                : `❌ تجاوز ${Math.abs(remaining).toLocaleString()} ج.م — قلّل قيم الأقسام`;
            if (saveBtn) { saveBtn.disabled = true; saveBtn.classList.add('opacity-50', 'cursor-not-allowed'); }
        }
    }

    // Save or update revenue entry
    async function saveRevenueEntry() {
        // ── Double-submit guard ────────────────────────────────────────────────
        // Prevents duplicate revenue_entries rows when the network is slow: the
        // success toast/UI reset can be delayed, so a user re-clicking "save"
        // before the first request resolves used to fire a second (or third...)
        // insert. This flag + immediate button lock makes repeated clicks no-ops
        // until the in-flight request finishes (success OR failure).
        if (_isSavingRevenue) return;
        _isSavingRevenue = true;

        const saveBtnEl = document.getElementById('saveRevenueBtn');
        const saveBtnOriginalHTML = saveBtnEl ? saveBtnEl.innerHTML : '';
        if (saveBtnEl) {
            saveBtnEl.disabled = true;
            saveBtnEl.classList.add('opacity-60', 'cursor-not-allowed');
            saveBtnEl.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جارٍ الحفظ...';
        }

        try {
            await _doSaveRevenueEntry();
        } finally {
            _isSavingRevenue = false;
            if (saveBtnEl) {
                saveBtnEl.disabled = false;
                saveBtnEl.classList.remove('opacity-60', 'cursor-not-allowed');
                saveBtnEl.innerHTML = saveBtnOriginalHTML || '<i class="ri-save-line"></i> تسجيل الإيراد';
            }
        }
    }

    // Actual save logic — unchanged business logic, just wrapped by the guard above.
    async function _doSaveRevenueEntry() {
        const patientId         = document.getElementById('revenuePatientId').value;
        const decreeNumber      = document.getElementById('revenueDecreeNumber').value.trim();
        const revenueDate       = document.getElementById('revenueDate').value;
        const departmentId      = document.getElementById('revenueDepartment').value;
        const subDepartmentId   = document.getElementById('revenueSubDepartment').value;
        const financialCategoryId = document.getElementById('revenueFinancialCategory').value;
        const totalValue        = document.getElementById('revenueValue').value;
        const notes             = document.getElementById('revenueNotes').value;
        const isBundleMode      = !document.getElementById('bundleModeSection').classList.contains('hidden');
        const isPathologyMode   = document.getElementById('pathologyModeCheck')?.checked || false;
        const serviceTypeVisible = !document.getElementById('serviceTypeSection').classList.contains('hidden');
        const serviceType        = document.getElementById('revenueServiceType')?.value || '';
        const serviceTypeOther   = document.getElementById('revenueServiceTypeOther')?.value.trim() || '';
        const economySectionVisible = !document.getElementById('economyActualDeptSection').classList.contains('hidden');
        const economyActualDeptId   = document.getElementById('revenueEconomyActualDept')?.value || '';

        // ── Validation ────────────────────────────────────────────────────────
        if (!patientId)    { window.showToast('الرجاء اختيار مريض', 'error'); return; }
        if (!revenueDate)  { window.showToast('الرجاء اختيار تاريخ الخدمة', 'error'); return; }
        if (!departmentId) { window.showToast('الرجاء اختيار القسم الرئيسي', 'error'); return; }
        if (!financialCategoryId) { window.showToast('الرجاء اختيار الفئة المالية', 'error'); return; }
        if (serviceTypeVisible) {
            if (!serviceType) { window.showToast('الرجاء اختيار نوع الخدمة المقدمة', 'error'); return; }
            if (serviceType === 'أخرى' && !serviceTypeOther) { window.showToast('الرجاء تحديد نوع الخدمة في حقل "أخرى"', 'error'); return; }
        }
        if (economySectionVisible && !economyActualDeptId) {
            window.showToast('الرجاء اختيار القسم الذي تلقى فيه المريض الخدمة فعلياً', 'error');
            return;
        }

        const numericValue = parseFloat(totalValue);

        if (!isPathologyMode) {
            if (!totalValue || numericValue <= 0) {
                window.showToast('الرجاء إدخال قيمة صحيحة للإيراد', 'error');
                return;
            }
        }

        // Bundle mode extra validation
        if (isBundleMode) {
            if (bundleRows.length === 0) {
                window.showToast('الرجاء إضافة قسم مشارك واحد على الأقل في وضع القرار المجمّع', 'error');
                return;
            }
            const allocated = bundleRows.reduce((s, r) => s + r.value, 0);
            if (Math.abs(numericValue - allocated) > 0.01) {
                window.showToast('مجموع التوزيع لا يساوي قيمة القرار — يرجى التصحيح', 'error');
                return;
            }
            for (const row of bundleRows) {
                if (!row.deptId) {
                    window.showToast('الرجاء اختيار القسم لكل صف في التوزيع', 'error');
                    return;
                }
            }
        } else {
            if (!subDepartmentId) {
                window.showToast('الرجاء اختيار القسم الفرعي', 'error');
                return;
            }
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId  = getCurrentUserId();

        const baseData = {
            patient_id:           parseInt(patientId),
            revenue_date:         revenueDate,
            financial_category_id:parseInt(financialCategoryId),
            notes:                notes || null,
            created_by:           userId,
        };
        if (decreeNumber) baseData.decree_number = decreeNumber;

        try {
            if (isBundleMode) {
                // ── Bundle mode logic ─────────────────────────────────────────────
                // The correct model:
                //   1. ONE direct entry: main=sub=collecting dept, value=FULL decree
                //      → This is what counts as real revenue for O.R/ICU/BMT
                //   2. ONE cross entry per contributing dept: main=that dept, sub=collecting dept
                //      → These are tracking-only (main≠sub), value = that dept's portion
                //      → They show up in stats as "services provided by Lab/Pharmacy/etc"
                //      → They do NOT get double-counted in revenue because main≠sub
                //
                // This way:
                //   - O.R shows: direct revenue = full decree value ✓
                //   - Lab shows: provided 800 EGP (cross entry), collected 0 from this decree ✓
                //   - No duplication in revenue flash ✓

                const mainDeptId   = parseInt(departmentId);
                const collectingDeptName = departments.find(d => d.id === mainDeptId)?.name_ar || '';

                // Entry 1: Full decree as direct revenue for the collecting dept (main=sub)
                const directEntry = { ...baseData,
                    department_id:     mainDeptId,
                    sub_department_id: mainDeptId,   // direct: main = sub
                    total_value:       numericValue,
                    notes:             (notes ? notes + ' | ' : '') + `قرار مجمّع — الإيراد الكلي — ${bundleRows.length} قسم مشارك`,
                };

                if (editingRevenueId) {
                    await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${editingRevenueId}`, directEntry, { headers });
                } else {
                    await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, directEntry, { headers });
                }

                // Entries 2…N: Cross-tracking entries for each contributing dept (main≠sub)
                for (const row of bundleRows) {
                    const crossEntry = { ...baseData,
                        department_id:     parseInt(row.deptId),  // main = service provider
                        sub_department_id: mainDeptId,            // sub  = revenue collector
                        total_value:       row.value,
                        notes:             (notes ? notes + ' | ' : '') + `تتبع متقاطع — قدّمها: ${row.deptName} ← حصّلها: ${collectingDeptName}`,
                    };
                    await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, crossEntry, { headers });
                }

                // Build receipt data for bundle
                const patientName = document.getElementById('revenuePatientSearch').value.split('(')[0].trim();
                const patientNatId = document.getElementById('revenuePatientSearch').value.match(/\(([^)]+)\)/)?.[1] || '-';
                const catName = financialCategories.find(c => c.id === parseInt(financialCategoryId))?.category_name || '-';
                const receiptData = {
                    type: 'bundle',
                    patientName,
                    patientId: patientId,
                    patientNatId,
                    decreeNumber,
                    date: revenueDate,
                    mainDept: collectingDeptName,
                    subDept: collectingDeptName,
                    financialCategory: catName,
                    totalValue: numericValue,
                    notes,
                    bundleRows: bundleRows.map(r => ({ deptName: r.deptName, value: r.value })),
                    submittedBy: window.currentUserProfile?.full_name || window.currentUser?.user?.email?.split('@')[0] || 'غير معروف',
                    printedAt: new Date().toLocaleString('ar-EG'),
                };

                window.showToast(`✅ تم حفظ القرار المجمّع — ${bundleRows.length + 1} إدخالات تلقائية`, 'success');
                cancelEditRevenue();
                _lastReceiptData = receiptData;
                _showPrintReceiptBtn();

            } else {
                // ── Standard single entry (direct or cross or pathology tracking) ──
                const revenueData = {
                    ...baseData,
                    department_id:     parseInt(departmentId),
                    sub_department_id: parseInt(subDepartmentId),
                    total_value:       isPathologyMode ? 0 : numericValue,
                };

                // Service-type tag — only set for the 8 mixed-service departments
                if (serviceTypeVisible) {
                    revenueData.service_type       = serviceType;
                    revenueData.service_type_other = serviceType === 'أخرى' ? serviceTypeOther : null;
                } else {
                    revenueData.service_type       = null;
                    revenueData.service_type_other = null;
                }

                // Economy actual-department tag — only set when main dept = "الاقتصادي".
                // Purely informational: department_id/sub_department_id stay
                // "الاقتصادي" as always, so direct-revenue calculation is unaffected.
                revenueData.economy_actual_department_id = economySectionVisible && economyActualDeptId
                    ? parseInt(economyActualDeptId)
                    : null;

                if (isPathologyMode) {
                    revenueData.notes = (notes ? notes + ' | ' : '') + 'تتبع مساهمة — قيمة صفر';
                }

                const mainDeptNameStd = departments.find(d => d.id === parseInt(departmentId))?.name_ar || '-';
                const subDeptNameStd  = departments.find(d => d.id === parseInt(subDepartmentId))?.name_ar || '-';
                const catNameStd      = financialCategories.find(c => c.id === parseInt(financialCategoryId))?.category_name || '-';
                const patientNameStd  = document.getElementById('revenuePatientSearch').value.split('(')[0].trim();
                const patientNatIdStd = document.getElementById('revenuePatientSearch').value.match(/\(([^)]+)\)/)?.[1] || '-';

                if (editingRevenueId) {
                    await axios.patch(`${SUPABASE_URL}/rest/v1/revenue_entries?id=eq.${editingRevenueId}`, revenueData, { headers });
                    window.showToast('تم تحديث الإيراد بنجاح', 'success');
                    cancelEditRevenue();
                } else {
                    await axios.post(`${SUPABASE_URL}/rest/v1/revenue_entries`, revenueData, { headers });
                    window.showToast(isPathologyMode ? '✅ تم تسجيل مساهمة التتبع (قيمة صفر)' : 'تم تسجيل الإيراد بنجاح', 'success');
                    clearRevenueForm();
                }

                const receiptData = {
                    type: isPathologyMode ? 'tracking' : (parseInt(departmentId) === parseInt(subDepartmentId) ? 'direct' : 'cross'),
                    patientName:       patientNameStd,
                    patientId:         patientId,
                    patientNatId:      patientNatIdStd,
                    decreeNumber,
                    date:              revenueDate,
                    mainDept:          mainDeptNameStd,
                    subDept:           subDeptNameStd,
                    financialCategory: catNameStd,
                    totalValue:        isPathologyMode ? 0 : numericValue,
                    notes,
                    bundleRows:        [],
                    submittedBy:       window.currentUserProfile?.full_name || window.currentUser?.user?.email?.split('@')[0] || 'غير معروف',
                    printedAt:         new Date().toLocaleString('ar-EG'),
                };
                _lastReceiptData = receiptData;
                _showPrintReceiptBtn();
            }

            loadTodayStats();
            if (document.getElementById('revenueReportStartDate').value && document.getElementById('revenueReportEndDate').value) {
                generateRevenueReport();
            }
            loadRevenueEntriesList();

        } catch(e) {
            console.error('Save error:', e);
            window.showToast('خطأ في التسجيل: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    // ── Revenue Receipt Printer ───────────────────────────────────────────────
    // Prints a thermal-receipt-sized confirmation slip (80mm width).
    // Used as proof that RCM has recorded the service — must be attached to
    // the medical order form before the department provides the service.
    function printRevenueReceipt(data) {
        const logoUrl = 'https://gssqbqefjyxkegsfdnfd.supabase.co/storage/v1/object/public/logos/logo.png';

        // Type label and color
        const typeMap = {
            direct:   { label: 'إيراد مباشر',          color: '#1a6b3c', bg: '#d4edda' },
            cross:    { label: 'خدمة متقاطعة',         color: '#8B4513', bg: '#fff3cd' },
            bundle:   { label: 'قرار حكومي مجمّع',     color: '#1B3A6B', bg: '#d6e4f0' },
            tracking: { label: 'تتبع مساهمة (صفر)',    color: '#6A0DAD', bg: '#f3e5f5' },
        };
        const typeInfo = typeMap[data.type] || typeMap.direct;

        // Bundle breakdown rows
        const bundleSection = data.bundleRows && data.bundleRows.length > 0 ? `
            <div style="margin:6px 0;border-top:1px dashed #ccc;padding-top:6px;">
                <div style="font-size:8px;font-weight:bold;color:#333;margin-bottom:3px;">توزيع الخدمات المشاركة:</div>
                ${data.bundleRows.map(r => `
                    <div style="display:flex;justify-content:space-between;font-size:8px;padding:1px 0;">
                        <span style="color:#555;">${r.deptName}</span>
                        <span style="font-weight:bold;">${(r.value||0).toLocaleString()} ج.م</span>
                    </div>
                `).join('')}
                <div style="display:flex;justify-content:space-between;font-size:8px;padding:2px 0;border-top:1px solid #ccc;margin-top:2px;font-weight:bold;">
                    <span>إجمالي القرار</span>
                    <span>${(data.totalValue||0).toLocaleString()} ج.م</span>
                </div>
            </div>` : '';

        const html = `<!DOCTYPE html>
<html dir="rtl">
<head>
<meta charset="UTF-8">
<title>إيصال إيراد</title>
<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    @page {
        size: 80mm auto;
        margin: 3mm;
    }
    @media print {
        body { width: 74mm; margin: 0; padding: 0; }
        .no-print { display: none !important; }
    }
    body {
        font-family: 'Segoe UI', 'Tajawal', Arial, sans-serif;
        direction: rtl;
        width: 74mm;
        max-width: 74mm;
        background: white;
        font-size: 9px;
        color: #222;
        padding: 4px;
    }
    .receipt-wrap {
        border: 1px solid #333;
        border-radius: 4px;
        padding: 6px;
    }
    .logo-row {
        text-align: center;
        margin-bottom: 4px;
    }
    .logo-row img {
        height: 38px;
        width: auto;
        object-fit: contain;
    }
    .header-bar {
        background: #1a3a5c;
        color: white;
        text-align: center;
        padding: 4px;
        border-radius: 3px;
        font-size: 9px;
        font-weight: bold;
        margin-bottom: 5px;
    }
    .header-sub {
        font-size: 7px;
        opacity: 0.85;
        margin-top: 1px;
    }
    .type-badge {
        text-align: center;
        background: ${typeInfo.bg};
        color: ${typeInfo.color};
        font-weight: bold;
        font-size: 8.5px;
        padding: 3px;
        border-radius: 3px;
        border: 1px solid ${typeInfo.color}44;
        margin-bottom: 5px;
    }
    .row {
        display: flex;
        justify-content: space-between;
        font-size: 8px;
        padding: 2px 0;
        border-bottom: 1px dotted #eee;
    }
    .row:last-child { border-bottom: none; }
    .label { color: #666; }
    .value { font-weight: bold; color: #111; text-align: left; max-width: 55%; word-break: break-word; }
    .total-box {
        background: #1a3a5c;
        color: white;
        text-align: center;
        padding: 5px;
        border-radius: 3px;
        margin: 6px 0;
        font-size: 11px;
        font-weight: bold;
    }
    .sig-area {
        border-top: 1px dashed #aaa;
        margin-top: 8px;
        padding-top: 5px;
        text-align: center;
        font-size: 7.5px;
        color: #555;
    }
    .sig-line {
        display: inline-block;
        width: 60px;
        border-top: 1px solid #333;
        margin: 10px 6px 0;
        font-size: 7px;
    }
    .footer-note {
        text-align: center;
        font-size: 7px;
        color: #888;
        margin-top: 5px;
        border-top: 1px dashed #ddd;
        padding-top: 4px;
    }
    .print-btn {
        display: block;
        width: 100%;
        background: #1a3a5c;
        color: white;
        border: none;
        padding: 8px;
        border-radius: 4px;
        font-size: 12px;
        cursor: pointer;
        margin-top: 8px;
    }
</style>
</head>
<body>

<div class="receipt-wrap">
    <!-- Logo -->
    <div class="logo-row">
        <img src="${logoUrl}" alt="Logo">
    </div>

    <!-- Header bar -->
    <div class="header-bar">
        إيصال تسجيل إيراد
        <div class="header-sub">Goustave Roussy International Egypt — Revenue Entry Receipt</div>
    </div>

    <!-- Entry type badge -->
    <div class="type-badge">● ${typeInfo.label}</div>

    <!-- Patient info -->
    <div class="row"><span class="label">اسم المريض</span><span class="value">${data.patientName || '-'}</span></div>
    <div class="row"><span class="label">الرقم القومي</span><span class="value">${data.patientNatId || '-'}</span></div>
    ${data.decreeNumber ? `<div class="row"><span class="label">رقم القرار</span><span class="value">${data.decreeNumber}</span></div>` : ''}
    <div class="row"><span class="label">تاريخ الخدمة</span><span class="value">${data.date || '-'}</span></div>

    <!-- Department info -->
    <div class="row"><span class="label">القسم المقدِّم</span><span class="value">${data.mainDept || '-'}</span></div>
    <div class="row"><span class="label">القسم المحصِّل</span><span class="value">${data.subDept || '-'}</span></div>
    <div class="row"><span class="label">الفئة المالية</span><span class="value">${data.financialCategory || '-'}</span></div>

    ${data.notes ? `<div class="row"><span class="label">ملاحظات</span><span class="value">${data.notes}</span></div>` : ''}

    <!-- Bundle breakdown if applicable -->
    ${bundleSection}

    <!-- Total -->
    <div class="total-box">
        ${data.type === 'tracking' ? 'تتبع مساهمة — قيمة صفر' : `القيمة المسجّلة: ${(data.totalValue||0).toLocaleString()} ج.م`}
    </div>

    <!-- Submitted by & time -->
    <div class="row"><span class="label">سجّل بواسطة</span><span class="value">${data.submittedBy}</span></div>
    <div class="row"><span class="label">وقت الطباعة</span><span class="value">${data.printedAt}</span></div>

    <!-- Signature area -->
    <div class="sig-area">
        يُرفق هذا الإيصال بطلب الخدمة كإثبات لتسجيل الإيراد
        <br>
        <span class="sig-line">توقيع RCM</span>
        <span class="sig-line">توقيع القسم</span>
    </div>

    <!-- Footer -->
    <div class="footer-note">
        ⚠️ لا تُقدَّم الخدمة إلا بعد إرفاق هذا الإيصال بأمر الخدمة
    </div>
</div>

<button class="print-btn no-print" onclick="window.print()">🖨️ طباعة الإيصال</button>

</body>
</html>`;

        const win = window.open('', '_blank', 'width=380,height=650');
        if (!win) {
            window.showToast('الرجاء السماح بالنوافذ المنبثقة لطباعة الإيصال', 'error');
            return;
        }
        win.document.write(html);
        win.document.close();
        setTimeout(() => win.print(), 600);
    }

    // ── Print receipt helpers ─────────────────────────────────────────────────
    function _showPrintReceiptBtn() {
        let btn = document.getElementById('printLastReceiptBtn');
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'printLastReceiptBtn';
            btn.type = 'button';
            btn.className = 'flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-sm font-semibold transition shadow';
            btn.innerHTML = '<i class="ri-printer-line"></i> طباعة الإيصال';
            btn.onclick = () => { if (_lastReceiptData) printRevenueReceipt(_lastReceiptData); };
            // Insert next to the save button
            const saveBtn = document.getElementById('saveRevenueBtn');
            if (saveBtn && saveBtn.parentElement) {
                saveBtn.parentElement.insertBefore(btn, saveBtn.nextSibling);
            } else {
                // Fallback: prepend to the revenue section
                const sec = document.getElementById('revenueSection');
                if (sec) sec.prepend(btn);
            }
        }
        btn.classList.remove('hidden');
        // Hide again after 5 minutes to avoid clutter
        clearTimeout(btn._hideTimer);
        btn._hideTimer = setTimeout(() => { btn.classList.add('hidden'); }, 5 * 60 * 1000);
    }

    // Expose globally so other scripts can print the last receipt if needed
    window.printLastRevenueReceipt = function () {
        if (_lastReceiptData) { printRevenueReceipt(_lastReceiptData); }
        else window.showToast('لا يوجد إيصال محفوظ — سجّل إيراداً أولاً', 'error');
    };

    function clearRevenueForm() {
        document.getElementById('revenuePatientSearch').value = '';
        document.getElementById('revenuePatientId').value = '';
        document.getElementById('revenueDecreeNumber').value = '';
        document.getElementById('revenueDate').value = new Date().toISOString().split('T')[0];
        document.getElementById('revenueDepartment').value = '';
        document.getElementById('revenueSubDepartment').value = '';
        document.getElementById('revenueFinancialCategory').value = '';
        document.getElementById('revenueValue').value = '';
        document.getElementById('revenueNotes').value = '';

        // Reset bundle mode
        bundleRows = [];
        bundleRowCounter = 0;
        document.getElementById('bundleModeSection')?.classList.add('hidden');
        document.getElementById('bundleRowsContainer') && (document.getElementById('bundleRowsContainer').innerHTML = '');
        document.getElementById('bundleBalanceStatus')?.classList.add('hidden');
        document.getElementById('revenueSubDepartment').closest('.mb-4')?.classList.remove('hidden');

        // Reset pathology mode
        const chk = document.getElementById('pathologyModeCheck');
        if (chk) chk.checked = false;
        document.getElementById('pathologyContribBanner')?.classList.add('hidden');
        document.getElementById('crossDeptBanner')?.classList.add('hidden');
        const valInput = document.getElementById('revenueValue');
        if (valInput) { valInput.readOnly = false; valInput.classList.remove('bg-gray-100', 'text-gray-400'); }
        document.getElementById('revenueValueContainer')?.querySelector('label') &&
            (document.getElementById('revenueValueContainer').querySelector('label').textContent = 'قيمة الإيراد (ج.م) *');

        // Reset service-type section
        document.getElementById('serviceTypeSection')?.classList.add('hidden');
        const stSel = document.getElementById('revenueServiceType');
        if (stSel) stSel.value = '';
        const stOther = document.getElementById('revenueServiceTypeOther');
        if (stOther) { stOther.value = ''; stOther.classList.add('hidden'); }

        // Reset economy actual-department section
        document.getElementById('economyActualDeptSection')?.classList.add('hidden');
        const econSel = document.getElementById('revenueEconomyActualDept');
        if (econSel) econSel.value = '';

        // Re-enable save button
        const saveBtn = document.getElementById('saveRevenueBtn');
        if (saveBtn) { saveBtn.disabled = false; saveBtn.classList.remove('opacity-50', 'cursor-not-allowed'); }
    }

    // Load today's statistics
    async function loadTodayStats() {
        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const today = new Date().toISOString().split('T')[0];
        const viewAll = await canViewAllData();
        const userId = getCurrentUserId();

        if (!viewAll && !userId) {
            document.getElementById('todayStats').innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد إيرادات اليوم</div>';
            return;
        }

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=department_id,sub_department_id,total_value,decree_number,created_by&revenue_date=eq.${today}`;

            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            }

            const response = await axios.get(query, { headers });
            const data = response.data;

            const totalRevenue = data.reduce((sum, r) => sum + r.total_value, 0);
            const totalEntries = data.length;

            const deptStats = {};
            data.forEach(r => {
                const dept = departments.find(d => d.id === r.department_id);
                const deptName = dept?.name_ar || 'غير معروف';
                deptStats[deptName] = (deptStats[deptName] || 0) + r.total_value;
            });

            const subDeptStats = {};
            data.forEach(r => {
                if (r.sub_department_id) {
                    const subDept = departments.find(d => d.id === r.sub_department_id);
                    const subDeptName = subDept?.name_ar || 'غير معروف';
                    subDeptStats[subDeptName] = (subDeptStats[subDeptName] || 0) + r.total_value;
                }
            });

            // OPTIMIZED: Batch fetch user names for stats
            const userMap = new Map();
            if (viewAll && data.length > 0) {
                const userIds = data.map(r => r.created_by).filter(id => id);
                const uniqueUserIds = [...new Set(userIds)];
                if (uniqueUserIds.length > 0) {
                    const batchNames = await fetchUserNamesBatch(uniqueUserIds);
                    for (const [id, name] of Object.entries(batchNames)) {
                        userMap.set(id, name);
                    }
                }
            }

            const userStats = {};
            for (const r of data) {
                let userName = 'غير معروف';
                if (viewAll && r.created_by) {
                    userName = userMap.get(r.created_by) || 'غير معروف';
                } else if (!viewAll) {
                    userName = 'أنا';
                }
                userStats[userName] = (userStats[userName] || 0) + r.total_value;
            }

            const statsHtml = `
                <div class="bg-blue-50 p-3 rounded-lg text-center">
                    <div class="text-2xl font-bold text-blue-600">${totalRevenue.toLocaleString()} ج.م</div>
                    <div class="text-sm text-gray-600">إجمالي إيرادات اليوم</div>
                </div>
                <div class="bg-green-50 p-3 rounded-lg text-center">
                    <div class="text-2xl font-bold text-green-600">${totalEntries}</div>
                    <div class="text-sm text-gray-600">عدد العمليات</div>
                </div>
                <div class="col-span-2">
                    <div class="font-semibold mb-2">حسب القسم الرئيسي:</div>
                    ${Object.entries(deptStats).map(([dept, amount]) => `
                        <div class="flex justify-between text-sm py-1 border-b">
                            <span>${dept}</span>
                            <span class="font-bold">${amount.toLocaleString()} ج.م</span>
                        </div>
                    `).join('')}
                    ${Object.keys(subDeptStats).length > 0 ? `
                        <div class="font-semibold mb-2 mt-3">حسب القسم الفرعي:</div>
                        ${Object.entries(subDeptStats).map(([dept, amount]) => `
                            <div class="flex justify-between text-sm py-1 border-b">
                                <span>${dept}</span>
                                <span class="font-bold">${amount.toLocaleString()} ج.م</span>
                            </div>
                        `).join('')}
                    ` : ''}
                    <div class="font-semibold mb-2 mt-3">حسب الموظف:</div>
                    ${Object.entries(userStats).map(([user, amount]) => `
                        <div class="flex justify-between text-sm py-1 border-b">
                            <span>${user}</span>
                            <span class="font-bold">${amount.toLocaleString()} ج.م</span>
                        </div>
                    `).join('')}
                </div>
            `;

            document.getElementById('todayStats').innerHTML = statsHtml;

        } catch(e) {
            console.error('Error loading today stats:', e);
            document.getElementById('todayStats').innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد إيرادات اليوم</div>';
        }
    }

    // Module-level helper — renders one revenue table (direct or cross).
    // Each <tr> carries data-search (for instant show/hide) and data-revenue (for totals).
    function buildRevenueTableModule(rows, viewAll) {
        if (rows.length === 0) return '<div class="text-center text-gray-400 py-4">لا توجد إدخالات</div>';
        const subTotal = rows.reduce((s, r) => s + (r.total_value || 0), 0);
        const colSpanBase = viewAll ? 10 : 9;
        return `
        <div class="overflow-x-auto">
        <table class="w-full text-sm border">
            <thead class="bg-gray-100 sticky top-0">
                <tr>
                    <th class="p-2 border">التاريخ</th>
                    <th class="p-2 border">رقم القرار</th>
                    <th class="p-2 border">المريض</th>
                    <th class="p-2 border">الرقم القومي</th>
                    <th class="p-2 border">القسم المقدم للخدمة</th>
                    <th class="p-2 border">القسم المحصل للإيراد</th>
                    <th class="p-2 border">الفئة المالية</th>
                    <th class="p-2 border">نوع الخدمة</th>
                    <th class="p-2 border">القيمة (ج.م)</th>
                    ${viewAll ? '<th class="p-2 border">تم بواسطة</th>' : ''}
                    <th class="p-2 border">ملاحظات</th>
                    <th class="p-2 border">إجراءات</th>
                </tr>
            </thead>
            <tbody>
                ${rows.map(r => {
                    const searchKey = [r.patients?.name, String(r.patients?.national_id || ''), r.decree_number, r.main_department?.name_ar, r.sub_department?.name_ar].filter(Boolean).join(' ').toLowerCase().replace(/"/g, '&quot;');
                    const svcType = r.service_type ? (r.service_type === 'أخرى' ? `أخرى (${r.service_type_other || '-'})` : r.service_type) : '-';
                    return `
                    <tr class="border-b hover:bg-gray-50" data-search="${searchKey}" data-revenue="${r.total_value || 0}">
                        <td class="p-2 border">${r.revenue_date}<\/td>
                        <td class="p-2 border font-mono">${r.decree_number || '-'}<\/td>
                        <td class="p-2 border">${r.patients?.name || '-'}<\/td>
                        <td class="p-2 border">${r.patients?.national_id || '-'}<\/td>
                        <td class="p-2 border">${r.main_department?.name_ar || '-'}${r.economy_actual_department_name ? `<div class="mt-0.5 text-sky-700 bg-sky-50 border border-sky-200 rounded px-1 inline-block text-xs">📍 ${r.economy_actual_department_name}<\/div>` : ''}<\/td>
                        <td class="p-2 border">${r.sub_department?.name_ar || '-'}<\/td>
                        <td class="p-2 border">${r.financial_categories?.category_name || '-'}<\/td>
                        <td class="p-2 border ${r.service_type === 'دواء' ? 'text-teal-700 font-semibold' : ''}">${svcType}<\/td>
                        <td class="p-2 border font-bold">${(r.total_value || 0).toLocaleString()} ج.م<\/td>
                        ${viewAll ? `<td class="p-2 border">${r.created_by_name || '-'}<\/td>` : ''}
                        <td class="p-2 border">${r.notes || '-'}<\/td>
                        <td class="p-2 border">
                            <button onclick="editRevenueEntry(${r.id})" class="text-blue-500 hover:text-blue-700 text-sm"><i class="ri-edit-line"><\/i> تعديل<\/button>
                        <\/td>
                    <\/tr>`;
                }).join('')}
            </tbody>
            <tfoot class="bg-gray-100 font-bold">
                <tr><td colspan="${colSpanBase}" class="p-2 border text-left">الإجمالي (${rows.length} عملية)<\/td><td class="p-2 border">${subTotal.toLocaleString()} ج.م<\/td><td colspan="2" class="p-2 border"><\/td><\/tr>
            </tfoot>
        </table>
        </div>`;
    }

    // Generate revenue report - OPTIMIZED with batch user name fetching
    async function generateRevenueReport() {
        const startDate = document.getElementById('revenueReportStartDate').value;
        const endDate = document.getElementById('revenueReportEndDate').value;
        const departmentId = document.getElementById('revenueReportDepartment').value;
        const subDepartmentId = document.getElementById('revenueReportSubDepartment').value;
        const financialCategoryId = document.getElementById('revenueReportFinancialCategory').value;

        if (!startDate || !endDate) {
            window.showToast('الرجاء اختيار الفترة الزمنية', 'error');
            return;
        }

        const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
        const headers = window.getHeaders ? window.getHeaders() : {};
        const userId = getCurrentUserId();
        const viewAll = await canViewAllData();

        if (!viewAll && !userId) {
            window.showToast('الرجاء تسجيل الدخول لعرض التقرير', 'error');
            return;
        }

        try {
            let query = `${SUPABASE_URL}/rest/v1/revenue_entries?select=*,patients(name,national_id),financial_categories(category_name)&revenue_date=gte.${startDate}&revenue_date=lte.${endDate}&order=revenue_date.desc`;

            if (departmentId !== 'all') {
                query += `&department_id=eq.${departmentId}`;
            }
            if (subDepartmentId !== 'all') {
                query += `&sub_department_id=eq.${subDepartmentId}`;
            }
            if (financialCategoryId !== 'all') {
                query += `&financial_category_id=eq.${financialCategoryId}`;
            }
            if (!viewAll) {
                query += `&created_by=eq.${userId}`;
            }

            // dept_viewer: restrict to their allowed departments (overrides any user selection)
            const allowedDepts = window.currentUserAllowedDeptIds || [];
            if (allowedDepts.length > 0 && departmentId === 'all') {
                // Replace any department filter with allowed scope
                query = query.replace(/&department_id=eq\.\d+/, '');
                query += `&department_id=in.(${allowedDepts.join(',')})`;
            }

            // Use paginated fetch to get ALL rows beyond the default 1000-row Supabase cap
            let data = await fetchAllPages(query, headers);

            // Resolve department names client-side from already-loaded departments array
            data = data.map(r => ({
                ...r,
                main_department: { name_ar: departments.find(d => d.id === r.department_id)?.name_ar || '-' },
                sub_department: { name_ar: departments.find(d => d.id === r.sub_department_id)?.name_ar || '-' },
                economy_actual_department_name: r.economy_actual_department_id
                    ? (departments.find(d => d.id === r.economy_actual_department_id)?.name_ar || '-')
                    : null
            }));

            // OPTIMIZED: Batch fetch ALL user names in ONE API call
            if (viewAll && data.length > 0) {
                const userIds = data.map(r => r.created_by).filter(id => id);
                if (userIds.length > 0) {
                    const userNames = await fetchUserNamesBatch(userIds);
                    for (let i = 0; i < data.length; i++) {
                        data[i].created_by_name = userNames[data[i].created_by] || 'غير معروف';
                    }
                }
            }

            currentRevenueData = data.map(r => ({
                ...r,
                created_by_name: r.created_by_name || 'غير معروف'
            }));

            // Store for client-side search filtering (persists across report re-renders)
            window._revenueEntriesData    = currentRevenueData;
            window._revenueReportMode     = true;
            window._revenueReportViewAll  = viewAll;

            const totalRevenue = currentRevenueData.reduce((sum, r) => sum + r.total_value, 0);
            const totalPatients = new Set(currentRevenueData.map(r => r.patient_id)).size;

            const deptSummary = {};
            currentRevenueData.forEach(r => {
                const deptName = r.main_department?.name_ar || 'غير معروف';
                deptSummary[deptName] = (deptSummary[deptName] || 0) + r.total_value;
            });

            document.getElementById('revenueSummaryCards').innerHTML = `
                <div class="bg-blue-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-blue-600">${totalRevenue.toLocaleString()} ج.م</div>
                    <div class="text-xs text-gray-600">إجمالي الإيرادات</div>
                </div>
                <div class="bg-green-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-green-600">${totalPatients}</div>
                    <div class="text-xs text-gray-600">عدد المرضى</div>
                </div>
                <div class="bg-purple-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-purple-600">${currentRevenueData.length}</div>
                    <div class="text-xs text-gray-600">عدد العمليات</div>
                </div>
                <div class="bg-orange-50 p-3 rounded-lg text-center">
                    <div class="text-xl font-bold text-orange-600">${Object.keys(deptSummary).length}</div>
                    <div class="text-xs text-gray-600">الأقسام النشطة</div>
                </div>
            `;

            if (currentRevenueData.length === 0) {
                document.getElementById('revenueReportResults').innerHTML = '<div class="text-center text-gray-400 py-8">لا توجد بيانات في هذه الفترة</div>';
                return;
            }

            // Split into direct (main=sub) and cross (main≠sub)
            const directData = currentRevenueData.filter(r => r.department_id === r.sub_department_id);
            const crossData  = currentRevenueData.filter(r => r.department_id !== r.sub_department_id);

            // Preserve any active search term so re-renders don't lose the filter
            const existingSearch = document.getElementById('revenueEntrySearch')?.value || '';

            document.getElementById('revenueReportResults').innerHTML = `
                <!-- Persistent search bar — stays visible across all report views -->
                <div class="mb-3 flex flex-wrap gap-2 items-center">
                    <div class="flex-1 min-w-[200px] relative">
                        <input type="text" id="revenueEntrySearch"
                               value="${existingSearch.replace(/"/g, '&quot;')}"
                               placeholder="🔍  بحث بالاسم، الرقم القومي، رقم القرار، أو القسم..."
                               class="w-full p-2 pl-8 border rounded-lg text-sm focus:ring-2 focus:ring-blue-300"
                               oninput="filterRevenueEntries()">
                    </div>
                    <div id="revenueEntriesSummary"
                         class="text-sm bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 whitespace-nowrap">
                        <strong>إجمالي الإيرادات:</strong> ${totalRevenue.toLocaleString()} ج.م
                        &nbsp;|&nbsp; <strong>عدد العمليات:</strong> ${currentRevenueData.length}
                    </div>
                </div>
                <!-- Report tables — replaced by filterRevenueEntries on search -->
                <div id="revenueReportContent">
                    <div class="mb-6">
                        <div class="flex items-center gap-2 mb-3">
                            <span class="inline-block w-3 h-3 rounded-full bg-emerald-500"></span>
                            <h3 class="font-bold text-emerald-700">الإيرادات المباشرة <span class="text-gray-500 font-normal text-sm">(القسم المقدم = القسم المحصل)</span></h3>
                            <span class="ml-auto text-sm font-bold text-emerald-700">${directData.reduce((s,r)=>s+r.total_value,0).toLocaleString()} ج.م</span>
                        </div>
                        ${buildRevenueTableModule(directData, viewAll)}
                    </div>
                    <div>
                        <div class="flex items-center gap-2 mb-3">
                            <span class="inline-block w-3 h-3 rounded-full bg-orange-500"></span>
                            <h3 class="font-bold text-orange-700">الخدمات المتقاطعة <span class="text-gray-500 font-normal text-sm">(قسم مقدم الخدمة يختلف عن قسم التحصيل)</span></h3>
                            <span class="ml-auto text-sm font-bold text-orange-700">${crossData.reduce((s,r)=>s+r.total_value,0).toLocaleString()} ج.م</span>
                        </div>
                        ${buildRevenueTableModule(crossData, viewAll)}
                    </div>
                </div>
            `;

        } catch(e) {
            console.error('Report error:', e);
            window.showToast('خطأ في إنشاء التقرير: ' + (e.response?.data?.message || e.message), 'error');
        }
    }

    function buildExportRows(rows) {
        return rows.map(r => ({
            'التاريخ': r.revenue_date,
            'رقم القرار': r.decree_number || '-',
            'المريض': r.patients?.name || '-',
            'الرقم القومي': r.patients?.national_id || '-',
            'القسم المقدم للخدمة': r.main_department?.name_ar || '-',
            'القسم المحصل للإيراد': r.sub_department?.name_ar || '-',
            'الفئة المالية': r.financial_categories?.category_name || '-',
            'نوع الخدمة': r.service_type ? (r.service_type === 'أخرى' ? `أخرى - ${r.service_type_other || ''}` : r.service_type) : '-',
            'القسم الفعلي (اقتصادي)': r.economy_actual_department_name || '-',
            'القيمة (ج.م)': r.total_value,
            'تم بواسطة': r.created_by_name || '-',
            'ملاحظات': r.notes || '-'
        }));
    }

    function exportDirectToExcel() {
        const rows = currentRevenueData.filter(r => r.department_id === r.sub_department_id);
        if (!rows.length) { window.showToast('لا توجد إيرادات مباشرة للتصدير', 'error'); return; }
        const ws = XLSX.utils.json_to_sheet(buildExportRows(rows));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'الإيرادات المباشرة');
        XLSX.writeFile(wb, `direct_revenue_${new Date().toISOString().slice(0,10)}.xlsx`);
        window.showToast('تم تصدير الإيرادات المباشرة بنجاح', 'success');
    }

    function exportCrossToExcel() {
        const rows = currentRevenueData.filter(r => r.department_id !== r.sub_department_id);
        if (!rows.length) { window.showToast('لا توجد خدمات متقاطعة للتصدير', 'error'); return; }
        const ws = XLSX.utils.json_to_sheet(buildExportRows(rows));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'الخدمات المتقاطعة');
        XLSX.writeFile(wb, `cross_revenue_${new Date().toISOString().slice(0,10)}.xlsx`);
        window.showToast('تم تصدير الخدمات المتقاطعة بنجاح', 'success');
    }

    function printRevenueReport() {
        const content = document.getElementById('revenueReportResults').innerHTML;
        const summary = document.getElementById('revenueSummaryCards').innerHTML;
        const startDate = document.getElementById('revenueReportStartDate').value;
        const endDate = document.getElementById('revenueReportEndDate').value;

        const printWindow = window.open('', '_blank');
        printWindow.document.write(`
            <html dir="rtl">
            <head><title>تقرير الإيرادات - ${startDate} إلى ${endDate}</title>
            <style>
                body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 20px; font-size: 12px; }
                table { width: 100%; border-collapse: collapse; margin-top: 20px; }
                th, td { border: 1px solid #ddd; padding: 6px; text-align: right; }
                th { background-color: #f2f2f2; }
                .summary { display: flex; gap: 20px; margin-bottom: 20px; flex-wrap: wrap; }
                .summary-card { padding: 10px; border: 1px solid #ddd; border-radius: 5px; text-align: center; min-width: 120px; }
                @media print {
                    body { margin: 0; padding: 10px; }
                }
            </style>
            </head>
            <body>
            <h2>تقرير الإيرادات</h2>
            <p>الفترة: من ${startDate} إلى ${endDate}</p>
            <div class="summary">${summary}</div>
            ${content}
            </body>
            </html>
        `);
        printWindow.document.close();
        printWindow.print();
    }

    function setupClickOutside() {
        document.addEventListener('click', function(e) {
            const dropdown = document.getElementById('revenuePatientDropdown');
            const searchInput = document.getElementById('revenuePatientSearch');
            if (dropdown && searchInput) {
                if (!searchInput.contains(e.target) && !dropdown.contains(e.target)) {
                    dropdown.classList.add('hidden');
                }
            }
        });
    }

    function attachEventListeners() {
        const searchInput = document.getElementById('revenuePatientSearch');
        if (searchInput) {
            searchInput.removeEventListener('input', searchPatientsForRevenue);
            searchInput.addEventListener('input', searchPatientsForRevenue);
        }

        const today = new Date().toISOString().split('T')[0];
        const dateInput = document.getElementById('revenueDate');
        if (dateInput) dateInput.value = today;

        const now = new Date();
        const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
        const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split('T')[0];

        const startDateInput = document.getElementById('revenueReportStartDate');
        const endDateInput = document.getElementById('revenueReportEndDate');
        if (startDateInput) startDateInput.value = firstDay;
        if (endDateInput) endDateInput.value = lastDay;

        setupClickOutside();
    }

    async function init() {
        console.log('💰 Initializing Revenue Management Module...');

        try {
            createRevenueSection();
            addRevenueSidebarButton();
            await loadRevenueData();
            attachEventListeners();
            await loadTodayStats();
            await generateRevenueReport();
            await loadRevenueEntriesList();

            window.searchPatientsForRevenue = searchPatientsForRevenue;
            window.selectPatientForRevenue = selectPatientForRevenue;
            window.saveRevenueEntry = saveRevenueEntry;
            window.editRevenueEntry = editRevenueEntry;
            window.cancelEditRevenue = cancelEditRevenue;
            window.deleteRevenueEntry = deleteRevenueEntry;
            window.loadDeletedRevenueEntries = loadDeletedRevenueEntries;
            window.generateRevenueReport = generateRevenueReport;
            window.exportDirectToExcel = exportDirectToExcel;
            window.exportCrossToExcel = exportCrossToExcel;
            window.printRevenueReport = printRevenueReport;
            window.onMainDeptChange = onMainDeptChange;
            window.onSubDeptChange = onSubDeptChange;
            window.onServiceTypeChange = onServiceTypeChange;
            window.togglePathologyMode = togglePathologyMode;
            window.addBundleRow = addBundleRow;
            window.updateBundleRow = updateBundleRow;
            window.removeBundleRow = removeBundleRow;
            window.onRevenueValueInput = onRevenueValueInput;
            window.printRevenueReceipt = printRevenueReceipt;
            window.filterRevenueEntries = filterRevenueEntries;

            console.log('✅ Revenue Management Module ready');
            window.revenueModuleReady = true;

        } catch(e) {
            console.error('❌ Revenue Management Module failed:', e);
            window.revenueModuleReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();