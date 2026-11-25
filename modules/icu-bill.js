/**
 * ICU Final Bill Module - فاتورة العناية المركزة النهائية
 *
 * Signature layout RIGHT → LEFT (as printed on A4):
 *   col 0 (rightmost)  → stamp + sig4 : يعتمد مدير المستشفى
 *   col 1              → sig2          : موظف حسابات المرضى       ← MOVED HERE
 *   col 2              → sig1          : رئيس حسابات المرضى
 *   col 3 (leftmost)   → sig3          : مدير الشئون المالية والإدارية  ← MOVED HERE
 *
 * PDF column centres (X=0 is LEFT of page, RTL renders right-to-left):
 *   col3 (sig3/مدير الشئون)   = 12.5% of width  (leftmost on paper)
 *   col2 (sig1/رئيس حسابات)  = 37.5%
 *   col1 (sig2/موظف حسابات)  = 62.5%
 *   col0 (stamp/مدير المستشفى)= 87.5% (rightmost on paper)
 */

/**
 * ADDED IN THIS VERSION
 *  1) FREE PRICING: for any financial category other than id 1 and id 4 (e.g. 2 الاقتصادي,
 *     6 التأمين الصحي الشامل) the daily stay price and every unit price (per-day / per-session)
 *     are typed by the user. The prices used are saved with the bill (unit_prices, pricing_mode).
 *  2) CONTINUATION BILLS (فاتورة استكمال): a bill that claims the value still missing after a
 *     decree covered only part of an ICU bill. Built from the original bill's medications first,
 *     then consumables, scans, lab, blood bank. Never contains stay / supervision / nursing /
 *     per-day devices. Saved in icu_bills with bill_type='continuation' (see SQL file) so the
 *     audit module ignores them when extracting bills.
 */
(function () {
    'use strict';
    console.log('🏥 ICU Bill Module loading...');
    window.icuBillReady = false;

    const LOGO_URL    = 'https://mafonoitqwwztotgigjg.supabase.co/storage/v1/object/public/logos/logo.png';
    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const _SIG_BASE   = `${SUPABASE_URL}/storage/v1/object/public/logos/signatures`;

    const _sigStore = {
        sig1:  null, sig2: null, sig3: null, sig4: null, stamp: null,
        loaded: false,
        names: { sig1: '1.png', sig2: '3.png', sig3: '2.png', sig4: '6.png', stamp: 'stamp.png' }
    };

    async function _loadSignaturesFromSupabase() {
        const missing = [];
        await Promise.all(
            Object.entries(_sigStore.names).map(async ([key, fname]) => {
                const url = `${_SIG_BASE}/${fname}`;
                try {
                    const res = await fetch(url);
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    _sigStore[key] = new Uint8Array(await res.arrayBuffer());
                } catch (err) {
                    console.error(`[ICU Sign] Failed to fetch ${fname}:`, err);
                    missing.push(fname);
                }
            })
        );
        if (missing.length) throw new Error(`لم يتم العثور على ملفات التوقيع:\n${missing.join(', ')}`);
        _sigStore.loaded = true;
    }

    /* ─── Services ─────────────────────────────────────────────────────────── */
    const SERVICES = [
        { id: 'stay',  name: 'الإقامة',                          type: 'stay'     },
        { id: 's2',    name: 'أجر العملية',                       type: 'free'     },
        { id: 's3',    name: 'رسم قاعة العمليات',                 type: 'free'     },
        { id: 's4',    name: 'غازات',                             type: 'free'     },
        { id: 's5',    name: 'أكسجين',                            type: 'per_day',  rate: 80   },
        { id: 's6',    name: 'أشعة',                              type: 'free'     },
        { id: 's7',    name: 'تحاليل طبية',                       type: 'free'     },
        { id: 's8',    name: 'تحاليل باثولوجي',                   type: 'free'     },
        { id: 's9',    name: 'رسوم نقل دم',                       type: 'free'     },
        { id: 's10',   name: 'غيارات',                            type: 'free'     },
        { id: 's11',   name: 'مستلزمات طبية',                     type: 'free'     },
        { id: 's12',   name: 'علاج إشعاعي',                       type: 'free'     },
        { id: 's13',   name: 'رسم فيزيائي',                       type: 'free'     },
        { id: 's14',   name: 'أفلام تخطيط',                       type: 'free'     },
        { id: 's15',   name: 'تخطيط سيميليتور',                   type: 'free'     },
        { id: 's16',   name: 'رسوم استخدام جهاز تنفس صناعي',      type: 'per_day',  rate: 360, customDays: true },
        { id: 's17',   name: 'رسوم استخدام أكسجين تنفس صناعي',   type: 'per_day',  rate: 160, customDays: true },
        { id: 's18',   name: 'رسوم استخدام جهاز المونيتور',       type: 'per_day',  rate: 60   },
        { id: 's19',   name: 'رسوم استخدام مضخة محاليل',          type: 'per_day',  rate: 60   },
        { id: 's20',   name: 'مسح ذري',                           type: 'free'     },
        { id: 's21',   name: 'بدل حقن',                           type: 'free'     },
        { id: 's22',   name: 'تخفيف ألم',                         type: 'free'     },
        { id: 's23',   name: 'إشراف طبي',                         type: 'per_day',  rate: 80,  auto: true },
        { id: 's24b',  name: 'خدمات تمريضية',                     type: 'per_day',  rate: 50,  auto: true },
        { id: 's25',   name: 'كشف',                               type: 'free'     },
        { id: 's26',   name: 'استشارة',                           type: 'free'     },
        { id: 's27',   name: 'رسوم جلسات غسيل كلوي',             type: 'per_sess', rate: 685  },
        { id: 's28',   name: 'أدوية بالقسم الداخلي',             type: 'free'     },
        { id: 's29',   name: 'أدوية غرفة العمليات',              type: 'free'     },
        { id: 's30',   name: 'أدوية كيميائية',                    type: 'free'     },
        { id: 's31',   name: 'تخدير',                             type: 'free'     },
        { id: 's32',   name: 'مقابل خدمة 10%',                   type: 'free'     },
        { id: 's33',   name: 'رسوم تركيب Center Line -C.V.C',      type: 'per_day',  rate: 50, customDays: true },
        { id: 's34',   name: 'رسوم أكسجين',      type: 'per_day',  rate: 80, customDays: true },
        { id: 's35',   name: 'رسوم تركيب قسطره وريديه شريانيه - C.V.P ',      type: 'per_day',  rate: 50, customDays: true },



    ];

    let customServices = [];

    /* ─── Pricing mode + continuation constants ─────────────────────────────────
       FIXED_PRICE_CATEGORY_IDS: financial_categories.id that use the built-in price list
         (1 = التأمين الصحي, 4 = الدولة). ANY other category (e.g. 2 = الاقتصادي,
         6 = التأمين الصحي الشامل) is priced FREELY: the user types the daily stay price
         and the unit prices by hand.
       CONT_GROUPS: the ONLY items a continuation (استكمال) bill may claim, in priority order.
         Stay, medical supervision, nursing and every per-day device/oxygen item are never
         part of a continuation bill (they are calculated on the residence period).
    ─────────────────────────────────────────────────────────────────────────── */
    const STAY_RATE_DEFAULT = 390;
    const FIXED_PRICE_CATEGORY_IDS = [1, 4];
    const CONT_GROUPS = [
        { key: 'meds',        name: 'الأدوية',                    ids: ['s28', 's29', 's30'] },
        { key: 'consumables', name: 'المستلزمات الطبية والغيارات', ids: ['s11', 's10'] },
        { key: 'scan',        name: 'الأشعة',                     ids: ['s6', 's20'] },
        { key: 'lab',         name: 'التحاليل',                   ids: ['s7', 's8'] },
        { key: 'blood',       name: 'بنك الدم',                   ids: ['s9'] },
    ];
    let _contMode = null;   // null = normal bill; object = continuation bill being prepared

    /* ─── Sequential bill-number generation (DB-backed, not in-memory) ──────
       The old implementation used a module-level `let billCounter = 1`
       variable to build numbers like ICU-2026-0001. That variable lives only
       in the browser tab's memory, so every page reload / new tab / new user
       reset it back to 1 — producing duplicate bill numbers across sessions.

       This version always asks Supabase for the highest existing bill_number
       for the current year and returns the next one in sequence. Combined
       with the UNIQUE constraint added to icu_bills.bill_number in the
       database (see the SQL migration), duplicates are no longer possible
       even under concurrent saves from multiple staff members.
    ──────────────────────────────────────────────────────────────────────── */
    async function icuGenerateNextBillNumber() {
        const year    = new Date().getFullYear();
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const res = await fetch(
                `${SUPABASE_URL}/rest/v1/icu_bills?select=bill_number&bill_number=like.ICU-${year}-%25&order=bill_number.desc&limit=1`,
                { headers }
            );
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const rows = await res.json();
            let next = 1;
            if (rows.length && rows[0].bill_number) {
                const m = String(rows[0].bill_number).match(/ICU-\d{4}-(\d+)/);
                if (m) next = parseInt(m[1], 10) + 1;
            }
            return `ICU-${year}-${String(next).padStart(4, '0')}`;
        } catch (err) {
            console.error('[ICU] Failed to generate next bill number, using fallback:', err);
            // Last-resort fallback so the field is never left blank — this is
            // extremely unlikely to collide, and the DB unique constraint will
            // catch it (and trigger the retry-on-conflict in icuSaveBill) even
            // if it somehow does.
            return `ICU-${year}-T${Date.now().toString().slice(-6)}`;
        }
    }

    /* ─── Section creation ──────────────────────────────────────────────────── */
    function createSection() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return false;
        if (document.getElementById('icuBillSection')) return true;
        const sec = document.createElement('div');
        sec.id        = 'icuBillSection';
        sec.className = 'section hidden';
        sec.innerHTML = buildSectionHTML();
        main.appendChild(sec);
        injectPrintStyles();
        bindEvents();
        return true;
    }

    /* ─── Section HTML ──────────────────────────────────────────────────────── */
    function buildSectionHTML() {
        return `
        <div class="mb-4 flex justify-between items-center">
            <h2 class="text-2xl font-bold text-slate-800">
                <i class="ri-file-paper-2-line text-indigo-600"></i>
                Intensive Care Patient Bill
            </h2>
            <div class="flex gap-2">
                <button onclick="icuPreviewBill()" class="bg-indigo-600 text-white px-5 py-2 rounded-lg hover:bg-indigo-700 transition flex items-center gap-2">
                    <i class="ri-eye-line"></i> معاينة الفاتورة
                </button>
                <button onclick="icuSignBill()" id="icuSignBtn" class="bg-purple-600 text-white px-5 py-2 rounded-lg hover:bg-purple-700 transition flex items-center gap-2">
                    <i class="ri-pen-nib-line"></i> توقيع وتنزيل
                </button>
                <button onclick="icuSaveBill()" id="icuSaveBtn" class="bg-teal-600 text-white px-5 py-2 rounded-lg hover:bg-teal-700 transition flex items-center gap-2">
                    <i class="ri-save-line"></i> حفظ السجل
                </button>
                <button onclick="icuOpenContPicker()" class="bg-amber-500 text-white px-4 py-2 rounded-lg hover:bg-amber-600 transition flex items-center gap-2"><i class="ri-add-circle-line"></i> فاتورة استكمال</button>
                <button onclick="icuResetBill()" class="bg-gray-400 text-white px-4 py-2 rounded-lg hover:bg-gray-500 transition">
                    <i class="ri-refresh-line"></i> تفريغ
                </button>
            </div>
        </div>

        <div class="flex gap-6" style="align-items:flex-start;">

            <!-- FORM PANEL -->
            <div class="bg-white rounded-2xl shadow p-6 flex flex-col gap-5" style="width:540px;min-width:460px;">
                <div id="icuContBanner" class="hidden bg-amber-100 border border-amber-400 text-amber-900 rounded-xl p-3 text-sm flex items-center justify-between gap-2">
                    <span id="icuContBannerText" class="font-semibold"></span>
                    <button onclick="icuResetBill()" class="px-3 py-1 rounded-lg bg-white border border-amber-400 text-xs hover:bg-amber-50">خروج من وضع الاستكمال</button>
                </div>

                <div id="icuPatientSearchBlock">
                    <label class="block text-sm font-semibold mb-1 text-gray-700">🔍 بحث عن مريض</label>
                    <input type="text" id="icuPatientSearch"
                           placeholder="اكتب الاسم أو الرقم القومي..."
                           class="w-full p-3 border rounded-xl focus:ring-2 focus:ring-indigo-400 outline-none"
                           oninput="icuSearchPatient()">
                    <div id="icuPatientDropdown"
                         class="mt-1 border rounded-xl max-h-48 overflow-y-auto hidden bg-white shadow-lg z-50 relative"></div>
                </div>

                <div id="icuPatientInfo" class="hidden bg-indigo-50 rounded-xl p-4 text-sm">
                    <div class="grid grid-cols-2 gap-2">
                        <div><span class="text-gray-500">الاسم:</span> <strong id="icuPtName">-</strong></div>
                        <div><span class="text-gray-500">الرقم القومي:</span> <strong id="icuPtNid">-</strong></div>
                        <div><span class="text-gray-500">رقم الملف:</span> <strong id="icuPtFile">-</strong></div>
                        <div><span class="text-gray-500">الحالة (من الملف):</span> <strong id="icuPtFinState">-</strong></div>
                    </div>
                    <div class="mt-3 border-t border-indigo-200 pt-3">
                        <label class="block text-xs font-semibold text-indigo-700 mb-1">🏷️ الحالة المالية للفاتورة — يمكن تغييرها</label>
                        <select id="icuFinStateOverride"
                                class="w-full p-2 border border-indigo-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-400 outline-none"
                                onchange="this.classList.remove('ring-2','ring-red-400','border-red-500');icuApplyPricingMode()">
                            <option value="">— اختر الحالة المالية —</option>
                        </select>
                        <div id="icuPricingNote" class="hidden mt-2 text-xs bg-amber-50 border border-amber-300 text-amber-800 rounded-lg p-2">💰 هذه الفئة المالية لها تسعير مختلف عن الفئتين الأساسيتين — اكتب سعر الإقامة اليومي وأسعار الوحدات يدوياً.</div>
                    </div>
                </div>

                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs font-semibold mb-1 text-gray-600">رقم الفاتورة</label>
                        <input type="text" id="icuBillNumber" class="w-full p-2 border rounded-lg text-sm" placeholder="تلقائي / يدوي">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold mb-1 text-gray-600">تاريخ الفاتورة</label>
                        <input type="date" id="icuBillDate" class="w-full p-2 border rounded-lg text-sm">
                    </div>
                </div>

                <div id="icuStayBlock" class="border rounded-xl p-4 bg-blue-50">
                    <div class="font-semibold text-sm text-blue-800 mb-3">🏥 فترة الإقامة بالعناية المركزة</div>
                    <div class="grid grid-cols-2 gap-3">
                        <div>
                            <label class="block text-xs font-semibold mb-1 text-gray-600">من تاريخ</label>
                            <input type="date" id="icuStayFrom" class="w-full p-2 border rounded-lg text-sm bg-white" oninput="icuCalcDays()">
                        </div>
                        <div>
                            <label class="block text-xs font-semibold mb-1 text-gray-600">إلى تاريخ</label>
                            <input type="date" id="icuStayTo" class="w-full p-2 border rounded-lg text-sm bg-white" oninput="icuCalcDays()">
                        </div>
                    </div>
                    <div id="icuDaysDisplay" class="mt-3 text-center text-blue-700 font-bold text-sm hidden">
                        عدد أيام الإقامة: <span id="icuDaysCount">0</span> يوم
                        &nbsp;|&nbsp; قيمة الإقامة (<span id="icuStayRateTxt">390</span> ج.م/يوم):
                        <span id="icuStayValue" class="text-green-700">0</span> ج.م
                    </div>
                    <div id="icuStayRateWrap" class="hidden mt-3">
                        <label class="block text-xs font-semibold mb-1 text-amber-800">💰 سعر الإقامة اليومي (ج.م) — يُكتب يدوياً لهذه الفئة المالية</label>
                        <input type="number" id="icuStayRate" min="0" step="0.01" placeholder="اكتب سعر اليوم"
                               class="w-full p-2 border border-amber-400 rounded-lg text-sm bg-amber-50" oninput="icuRateChanged()">
                    </div>
                </div>

                <div id="icuContPanel" class="hidden border-2 border-amber-300 rounded-xl p-4 bg-amber-50">
                    <div class="font-semibold text-sm text-amber-800 mb-2">🧾 فاتورة استكمال</div>
                    <div id="icuContParentInfo" class="text-xs text-gray-700 mb-3"></div>
                    <div class="grid grid-cols-2 gap-3">
                        <div>
                            <label class="block text-xs font-semibold mb-1 text-gray-700">إجمالي ما صدر به قرارات سابقة (ج.م)</label>
                            <input type="number" id="icuContCovered" min="0" step="0.01" placeholder="القيمة الصادر بها القرار"
                                   class="w-full p-2 border border-amber-400 rounded-lg text-sm bg-white" oninput="icuContCoveredChanged()">
                        </div>
                        <div>
                            <label class="block text-xs font-semibold mb-1 text-gray-700">المتبقي المطلوب استكماله</label>
                            <div id="icuContRemaining" class="p-2 rounded-lg bg-white border text-sm font-bold text-amber-700">0 ج.م</div>
                        </div>
                    </div>
                    <div class="flex items-center justify-between mt-3">
                        <span class="text-xs text-gray-600">التوزيع: الأدوية ← المستلزمات ← الأشعة ← التحاليل ← بنك الدم (بدون إقامة أو ما يُحسب عليها)</span>
                        <button onclick="icuContAutoAllocate()" class="px-3 py-1 rounded-lg bg-amber-500 text-white text-xs hover:bg-amber-600">توزيع تلقائي</button>
                    </div>
                    <div id="icuContItems"></div>
                    <div id="icuContTotals" class="mt-3 text-sm"></div>
                    <div id="icuContWarn" class="hidden mt-2 border rounded-lg p-2.5 text-xs"></div>
                </div>

                <div id="icuServicesBlock">
                    <div class="font-semibold text-sm text-gray-700 mb-3">📋 الخدمات المقدمة</div>
                    <input type="text" id="icuServiceFilter" placeholder="🔎 ابحث عن خدمة لسهولة الاختيار..."
                           class="w-full p-2.5 mb-3 border rounded-lg text-sm focus:ring-2 focus:ring-indigo-400 outline-none"
                           oninput="icuFilterServices()">
                    <div id="icuServicesList" class="grid grid-cols-1 lg:grid-cols-2 gap-2 max-h-[60vh] min-h-[320px] overflow-y-auto pr-1">
                        ${buildServiceRows()}
                    </div>
                    <div id="icuZeroValueWarning" class="hidden mt-2 bg-red-50 border border-red-300 text-red-700 text-xs rounded-lg p-2.5 flex items-start gap-2">
                        <i class="ri-alert-fill text-red-500 text-base flex-shrink-0"></i>
                        <span id="icuZeroValueWarningText"></span>
                    </div>
                </div>

                <div id="icuCustomBlock">
                    <div class="flex justify-between items-center mb-2">
                        <span class="font-semibold text-sm text-gray-700">➕ إضافة خدمة أخرى</span>
                        <button onclick="icuAddCustomService()"
                                class="bg-indigo-100 text-indigo-700 px-3 py-1 rounded-lg text-xs hover:bg-indigo-200 transition">
                            + إضافة
                        </button>
                    </div>
                    <div id="icuCustomServices" class="flex flex-col gap-2"></div>
                </div>

                <div class="border-t pt-4 flex justify-between items-center">
                    <span class="text-lg font-bold text-gray-700">الإجمالي</span>
                    <span id="icuGrandTotal" class="text-2xl font-extrabold text-emerald-700">0 ج.م</span>
                </div>
            </div>

            <!-- LIVE PREVIEW -->
            <div class="flex-1">
                <div class="bg-white rounded-2xl shadow overflow-hidden">
                    <div class="bg-gray-100 px-4 py-2 text-xs text-gray-500 flex items-center gap-2 border-b">
                        <i class="ri-eye-line"></i> معاينة مباشرة للفاتورة — تُحدَّث تلقائياً
                        <span class="mr-auto text-indigo-600 font-medium">← اضغط "توقيع وتنزيل" مباشرةً من هنا</span>
                    </div>
                    <div class="p-4 overflow-auto" style="max-height:85vh;">
                        <div id="icuBillPreview" style="min-height:400px;">
                            <div class="text-center text-gray-400 py-20 text-sm">
                                ابحث عن مريض واملأ البيانات لتظهر المعاينة
                            </div>
                        </div>
                    </div>
                </div>
            </div>

        </div>

        <!-- BILLS LOG -->
        <div class="mt-8 bg-white rounded-2xl shadow overflow-hidden" id="icuBillsLogPanel">
            <div class="bg-gradient-to-l from-slate-700 to-slate-800 px-5 py-3 flex items-center justify-between">
                <div class="flex items-center gap-2 text-white font-bold text-base">
                    <i class="ri-archive-line"></i> سجل الفواتير المحفوظة
                </div>
                <div class="flex items-center gap-3">
                    <input type="text" id="icuLogSearch" placeholder="بحث بالاسم أو رقم الفاتورة أو الرقم القومي أو رقم الملف..."
                           class="px-3 py-1.5 rounded-lg text-sm text-gray-800 w-64 outline-none focus:ring-2 focus:ring-teal-400"
                           oninput="icuFilterLog()">
                    <select id="icuLogUserFilter" onchange="icuFilterLog()"
                            class="px-3 py-1.5 rounded-lg text-sm text-gray-800 w-40 outline-none focus:ring-2 focus:ring-teal-400">
                        <option value="">كل المستخدمين</option>
                    </select>
                    <button onclick="icuExportBillsExcel()" class="bg-green-600 hover:bg-green-500 text-white px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 transition">
                        <i class="ri-file-excel-2-line"></i> تصدير Excel (المعروض)
                    </button>
                    <button onclick="icuLoadBillsLog()" class="bg-slate-600 hover:bg-slate-500 text-white px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 transition">
                        <i class="ri-refresh-line"></i> تحديث
                    </button>
                </div>
            </div>
            <div id="icuLogFilterBar" class="px-5 py-3 bg-slate-100 border-b border-slate-200 flex flex-wrap items-end gap-x-5 gap-y-3 text-xs text-slate-700">
                <div>
                    <div class="font-semibold mb-1">📅 تاريخ الدخول (من)</div>
                    <div class="flex items-center gap-1.5">
                        <span>من</span><input type="date" id="icuFltFromA" onchange="icuFilterLog()" class="px-2 py-1 rounded-lg border border-slate-300 bg-white outline-none focus:ring-2 focus:ring-teal-400">
                        <span>إلى</span><input type="date" id="icuFltFromB" onchange="icuFilterLog()" class="px-2 py-1 rounded-lg border border-slate-300 bg-white outline-none focus:ring-2 focus:ring-teal-400">
                    </div>
                </div>
                <div>
                    <div class="font-semibold mb-1">📅 تاريخ الخروج (إلى)</div>
                    <div class="flex items-center gap-1.5">
                        <span>من</span><input type="date" id="icuFltToA" onchange="icuFilterLog()" class="px-2 py-1 rounded-lg border border-slate-300 bg-white outline-none focus:ring-2 focus:ring-teal-400">
                        <span>إلى</span><input type="date" id="icuFltToB" onchange="icuFilterLog()" class="px-2 py-1 rounded-lg border border-slate-300 bg-white outline-none focus:ring-2 focus:ring-teal-400">
                    </div>
                </div>
                <div>
                    <div class="font-semibold mb-1">🏷️ الحالة المالية (للفاتورة)</div>
                    <select id="icuFltFin" onchange="icuFilterLog()" class="px-2 py-1 rounded-lg border border-slate-300 bg-white w-48 outline-none focus:ring-2 focus:ring-teal-400">
                        <option value="">كل الحالات المالية</option>
                    </select>
                </div>
                <div>
                    <div class="font-semibold mb-1">🧾 نوع الفاتورة</div>
                    <select id="icuFltType" onchange="icuFilterLog()" class="px-2 py-1 rounded-lg border border-slate-300 bg-white w-40 outline-none focus:ring-2 focus:ring-teal-400">
                        <option value="">الكل</option>
                        <option value="main">الفواتير الأصلية فقط</option>
                        <option value="continuation">فواتير الاستكمال فقط</option>
                    </select>
                </div>
                <button onclick="icuClearLogFilters()" class="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 flex items-center gap-1">
                    <i class="ri-close-circle-line"></i> مسح الفلاتر
                </button>
                <div class="text-slate-500 mr-auto">ملاحظة: «تصدير Excel» يصدّر الفواتير المعروضة في الجدول حسب الفلاتر والترتيب المختار (كل الصفحات).</div>
            </div>
            <div id="icuLogSummaryBar" class="px-5 py-3 bg-teal-50 border-b border-teal-100 hidden">
                <div class="flex flex-wrap gap-x-6 gap-y-2 items-center text-sm">
                    <div class="flex items-center gap-1.5 text-slate-700">
                        <i class="ri-file-list-3-line text-teal-600"></i>
                        <span>عدد الفواتير المعروضه:</span>
                        <span id="icuSumBillCount" class="font-bold text-slate-900"></span>
                    </div>
                    <div class="flex items-center gap-1.5 text-slate-700">
                        <i class="ri-user-line text-teal-600"></i>
                        <span>عدد المرضى:</span>
                        <span id="icuSumPatientCount" class="font-bold text-slate-900"></span>
                    </div>
                    <div class="flex items-center gap-1.5 text-emerald-700">
                        <i class="ri-money-dollar-circle-line"></i>
                        <span>إجمالي المبلغ (الفواتير الأصلية):</span>
                        <span id="icuSumTotalAmount" class="font-bold"></span>
                        <span class="text-xs text-emerald-600">ج.م</span>
                    </div>
                    <div id="icuSumContInfo" class="hidden flex items-center gap-1.5 text-amber-700 text-xs"></div>
                    <div id="icuSumSinglePatientStats" class="hidden flex flex-wrap gap-x-6 gap-y-2 items-center">
                        <div class="flex items-center gap-1.5 text-blue-700">
                            <i class="ri-calendar-2-line"></i>
                            <span>عدد فترات الإقامة:</span>
                            <span id="icuSumPeriodsCount" class="font-bold"></span>
                        </div>
                        <div class="flex items-center gap-1.5 text-indigo-700">
                            <i class="ri-hourglass-line"></i>
                            <span>إجمالي أيام الإقامة (كل الفترات):</span>
                            <span id="icuSumTotalDays" class="font-bold"></span>
                        </div>
                        <div id="icuSumDuplicateNote" class="hidden flex items-center gap-1.5 text-amber-600 text-xs">
                            <i class="ri-alert-line"></i>
                            <span id="icuSumDuplicateText"></span>
                        </div>
                    </div>
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm" dir="rtl">
                    <thead>
                        <tr class="bg-slate-50 border-b text-slate-600 text-xs">
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="bill_number" onclick="icuSortLog('bill_number')">رقم الفاتورة <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="patient_name" onclick="icuSortLog('patient_name')">المريض <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="patient_nid" onclick="icuSortLog('patient_nid')">الرقم القومي <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="stay_from" onclick="icuSortLog('stay_from')">تاريخ الدخول (من) <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="stay_to" onclick="icuSortLog('stay_to')">تاريخ الخروج (إلى) <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="stay_days" onclick="icuSortLog('stay_days')">الأيام <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="grand_total" onclick="icuSortLog('grand_total')">الإجمالي (ج.م) <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="financial_state" onclick="icuSortLog('financial_state')">الحالة المالية (للفاتورة) <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="created_at" onclick="icuSortLog('created_at')">تاريخ الحفظ <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="created_by" onclick="icuSortLog('created_by')">حُفظت بواسطة <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="_last_editor" onclick="icuSortLog('_last_editor')">آخر تعديل بواسطة <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="icu-sort-th px-4 py-3 text-right font-semibold cursor-pointer select-none hover:bg-slate-100" data-sort-key="updated_at" onclick="icuSortLog('updated_at')">تاريخ آخر تعديل <span class="icu-sort-arrow text-gray-300">↕</span></th>
                            <th class="px-4 py-3 text-center font-semibold">إجراءات</th>
                        </tr>
                    </thead>
                    <tbody id="icuBillsLogBody">
                        <tr><td colspan="13" class="text-center py-10 text-gray-400 text-sm">
                            <i class="ri-loader-4-line animate-spin text-xl block mb-2"></i>
                            جاري تحميل السجلات...
                        </td></tr>
                    </tbody>
                </table>
            </div>
            <div id="icuLogPager" class="flex justify-between items-center px-5 py-3 border-t text-xs text-gray-500 hidden">
                <span id="icuLogCount"></span>
                <div class="flex gap-2">
                    <button onclick="icuLogPage(-1)" id="icuLogPrev"
                            class="px-3 py-1 rounded border hover:bg-gray-100 disabled:opacity-40 transition">السابق</button>
                    <span id="icuLogPageLabel" class="px-2 py-1"></span>
                    <button onclick="icuLogPage(1)"  id="icuLogNext"
                            class="px-3 py-1 rounded border hover:bg-gray-100 disabled:opacity-40 transition">التالي</button>
                </div>
            </div>
        </div>

        <!-- DELETE MODAL -->
        <div id="icuDeleteModal" class="fixed inset-0 bg-black bg-opacity-50 z-50 hidden flex items-center justify-center">
            <div class="bg-white rounded-2xl shadow-xl p-6 w-96 text-right" dir="rtl">
                <div class="flex items-center gap-3 mb-4">
                    <div class="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center flex-shrink-0">
                        <i class="ri-delete-bin-line text-red-600 text-lg"></i>
                    </div>
                    <div>
                        <div class="font-bold text-gray-800">تأكيد الحذف</div>
                        <div class="text-xs text-gray-500">هذا الإجراء لا يمكن التراجع عنه</div>
                    </div>
                </div>
                <p class="text-sm text-gray-700 mb-4" id="icuDeleteMsg">هل أنت متأكد من حذف هذه الفاتورة؟</p>
                <div class="mb-4">
                    <label class="block text-xs font-semibold text-gray-600 mb-1">
                        سبب الحذف <span class="text-red-500">*</span>
                    </label>
                    <select id="icuDeleteReasonSelect" onchange="icuHandleReasonSelect()"
                            class="w-full p-2 border rounded-lg text-sm mb-2 focus:ring-2 focus:ring-red-300 outline-none">
                        <option value="">— اختر سبب شائع (اختياري) —</option>
                        <option value="خطأ في الإدخال">خطأ في الإدخال</option>
                        <option value="فاتورة مكررة">فاتورة مكررة</option>
                        <option value="بيانات مريض غير صحيحة">بيانات مريض غير صحيحة</option>
                        <option value="طلب إلغاء من الإدارة">طلب إلغاء من الإدارة</option>
                        <option value="__other__">سبب آخر (اكتب أدناه)</option>
                    </select>
                    <textarea id="icuDeleteReasonText" rows="2" placeholder="اكتب سبب الحذف هنا..."
                              class="w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-red-300 outline-none"></textarea>
                </div>
                <div class="flex gap-3 justify-end">
                    <button onclick="icuCloseDeleteModal()"
                            class="px-4 py-2 rounded-lg border border-gray-300 text-sm hover:bg-gray-50 transition">إلغاء</button>
                    <button onclick="icuConfirmDelete()"
                            class="px-4 py-2 rounded-lg bg-red-600 text-white text-sm hover:bg-red-700 transition">
                        <i class="ri-delete-bin-line"></i> حذف نهائي
                    </button>
                </div>
            </div>
        </div>
        `;
    }

    /* ─── Service rows ──────────────────────────────────────────────────────── */
    function buildServiceRows() {
        return SERVICES.map(svc => {
            if (svc.type === 'stay') return '';
            let inputHTML = '';
            if (svc.type === 'free') {
                inputHTML = `<input type="number" id="val_${svc.id}" min="0" step="0.01" placeholder="القيمة (ج.م)"
                               class="w-28 p-1.5 border rounded-lg text-sm text-left"
                               oninput="icuUpdateTotals()">`;
            } else if (svc.type === 'per_day' && svc.customDays) {
                // s16 / s17 / s33 / s34 / s35: user enters their own number of days
                // (patient may use ventilator/O₂ for fewer days than their total ICU stay)
                inputHTML = `<div class="flex items-center gap-1">
                        <input type="number" id="days_${svc.id}" min="0" step="1"
                               placeholder="أيام"
                               class="w-16 p-1.5 border border-indigo-300 rounded-lg text-sm text-left bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                               oninput="icuCalcCustomDays('${svc.id}', ${svc.rate})">
                        <span class="text-xs text-gray-400 whitespace-nowrap">يوم × ${rateCell(svc)} =</span>
                        <span id="val_${svc.id}_calc" class="text-xs text-blue-700 font-semibold w-20 text-left">0 ج.م</span>
                        <input type="hidden" id="val_${svc.id}" value="0">
                    </div>`;
            } else if (svc.type === 'per_day') {
                inputHTML = `<div class="flex items-center gap-1">
                        <span id="val_${svc.id}_calc" class="text-xs text-blue-700 font-semibold w-24 text-left">0 ج.م</span>
                        <input type="hidden" id="val_${svc.id}" value="0">
                        <span class="text-xs text-gray-400">(${rateCell(svc)} × أيام)</span>
                    </div>`;
            } else if (svc.type === 'per_sess') {
                inputHTML = `<div class="flex items-center gap-2">
                        <input type="number" id="sess_${svc.id}" min="0" step="1" placeholder="عدد الجلسات"
                               class="w-24 p-1.5 border rounded-lg text-sm text-left"
                               oninput="icuCalcSessions('${svc.id}', ${svc.rate})">
                        <span class="text-xs text-gray-400 whitespace-nowrap">× ${rateCell(svc)}</span>
                        <span id="val_${svc.id}_calc" class="text-xs text-blue-700 font-semibold w-20 text-left">0 ج.م</span>
                        <input type="hidden" id="val_${svc.id}" value="0">
                    </div>`;
            }
            const isAuto   = !!svc.auto;
            const rowBg    = isAuto ? 'bg-green-50 border border-green-300' : 'border border-gray-200 bg-white hover:bg-indigo-50 hover:border-indigo-300';
            const autoTag  = isAuto ? ` <span class="text-xs bg-green-100 text-green-700 px-1.5 py-0.5 rounded font-semibold ml-1">تلقائي</span>` : '';
            const hideCls  = isAuto ? '' : ' hidden';
            return `
            <label class="icu-svc-row flex flex-wrap items-center gap-2.5 p-2.5 rounded-lg transition-colors cursor-pointer select-none ${rowBg}" id="row_${svc.id}" data-name="${escQ(svc.name)}">
                <input type="checkbox" id="chk_${svc.id}" class="w-5 h-5 accent-indigo-600 cursor-pointer flex-shrink-0 rounded"
                       onchange="icuToggleService('${svc.id}')"${isAuto ? ' checked' : ''}>
                <span class="flex-1 min-w-[130px] text-sm font-semibold text-gray-800 leading-snug">${svc.name}${autoTag}</span>
                <i class="ri-error-warning-fill text-red-500 text-lg hidden flex-shrink-0 animate-pulse" id="warn_${svc.id}" title="⚠️ الخدمة مختارة والقيمة صفر"></i>
                <div id="inp_${svc.id}" class="w-full sm:w-auto"${hideCls ? ' class="hidden"' : ''}>${inputHTML}</div>
            </label>`;
        }).join('');
    }

    /* ─── Row visual state (checked highlight) ──────────────────────────────── */
    function icuUpdateRowStyle(id) {
        const row = document.getElementById('row_' + id);
        const chk = document.getElementById('chk_' + id);
        if (!row || !chk) return;
        const svc = SERVICES.find(s => s.id === id);
        if (svc && svc.auto) return; // auto rows keep their permanent green styling
        if (chk.checked) {
            row.classList.add('bg-indigo-50', 'border-indigo-300');
            row.classList.remove('bg-white', 'border-gray-200');
        } else {
            row.classList.remove('bg-indigo-50', 'border-indigo-300');
            row.classList.add('bg-white', 'border-gray-200');
        }
    }

    /* ─── Zero-value validation (checked item saved with no price) ─────────── */
    function icuCheckZeroValueItems() {
        const zeroItems = [];
        if (_contMode) return zeroItems;
        {   // free pricing: the daily stay price must be written
            const sd = parseInt(document.getElementById('icuDaysCount')?.textContent) || 0;
            const se = document.getElementById('icuStayRate');
            const bad = icuIsFreePricing() && sd > 0 && !(parseFloat(se?.value) > 0);
            if (se) { se.classList.toggle('ring-2', bad); se.classList.toggle('ring-red-400', bad); }
            if (bad) zeroItems.push('سعر الإقامة اليومي (مطلوب كتابته لهذه الفئة المالية)');
        }
        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk = document.getElementById('chk_' + s.id);
            const row = document.getElementById('row_' + s.id);
            const warn = document.getElementById('warn_' + s.id);
            if (!chk) return;
            const val = parseFloat(document.getElementById('val_' + s.id)?.value) || 0;
            const isZero = chk.checked && val <= 0;
            if (row) {
                row.classList.toggle('ring-2', isZero);
                row.classList.toggle('ring-red-400', isZero);
                row.classList.toggle('bg-red-50', isZero);
            }
            if (warn) warn.classList.toggle('hidden', !isZero);
            if (isZero) zeroItems.push(s.name);
        });
        customServices.forEach((cs, idx) => {
            if (!cs) return;
            const rowEl = document.getElementById('customRow_' + idx);
            const isZero = !!cs.name && (!cs.value || cs.value <= 0);
            if (rowEl) {
                rowEl.classList.toggle('ring-2', isZero);
                rowEl.classList.toggle('ring-red-400', isZero);
                rowEl.classList.toggle('bg-red-50', isZero);
            }
            if (isZero) zeroItems.push(cs.name || `خدمة إضافية`);
        });
        return zeroItems;
    }

    /* ─── Services search/filter ────────────────────────────────────────────── */
    window.icuFilterServices = function () {
        const term = (document.getElementById('icuServiceFilter')?.value || '').trim();
        document.querySelectorAll('#icuServicesList .icu-svc-row').forEach(row => {
            const name = row.getAttribute('data-name') || '';
            row.style.display = (!term || name.indexOf(term) !== -1) ? '' : 'none';
        });
    };

    /* ─── Event binding ─────────────────────────────────────────────────────── */
    function bindEvents() {
        const billDateEl = document.getElementById('icuBillDate');
        if (billDateEl) billDateEl.value = new Date().toISOString().split('T')[0];

        const billNumEl  = document.getElementById('icuBillNumber');
        if (billNumEl && !billNumEl.value) {
            billNumEl.value = '...';
            icuGenerateNextBillNumber().then(num => { if (!_contMode) billNumEl.value = num; });
        }

        const section = document.getElementById('icuBillSection');
        if (section) {
            section.addEventListener('input',  () => { icuUpdateTotals(); icuRenderPreview(); });
            section.addEventListener('change', () => { icuUpdateTotals(); icuRenderPreview(); });
        }
        SERVICES.filter(s => s.auto).forEach(s => {
            const chk = document.getElementById(`chk_${s.id}`);
            const inp = document.getElementById(`inp_${s.id}`);
            if (chk && !chk.checked) chk.checked = true;
            if (inp) inp.classList.remove('hidden');
        });
    }

    // Picks a search result by id. Patient data is read from memory, never from an
    // inline string, so line breaks / quotes / backslashes in names or financial
    // categories cannot break the click.
    window.icuPickPatient = function (id) {
        const p = (window._icuPatientResults || {})[id];
        if (!p) return;
        const clean = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
        window.icuSelectPatient(
            p.id, clean(p.name), clean(p.national_id),
            clean(p.patient_file_number), clean(p.financial_state),
            p.financial_category_id
        );
    };

    /* ─── Patient search ────────────────────────────────────────────────────── */
    window.icuSearchPatient = async function () {
        const term = document.getElementById('icuPatientSearch').value.trim();
        const drop = document.getElementById('icuPatientDropdown');
        if (term.length < 2) { drop.classList.add('hidden'); return; }
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const [nameRes, nidRes] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number,financial_state,financial_category_id&name=ilike.%25${encodeURIComponent(term)}%25&limit=30`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number,financial_state,financial_category_id&national_id=ilike.%25${encodeURIComponent(term)}%25&limit=30`, { headers })
            ]);
            const seen = new Set(), results = [];
            for (const p of [...nameRes.data, ...nidRes.data])
                if (!seen.has(p.id)) { seen.add(p.id); results.push(p); }
            if (!results.length) {
                drop.innerHTML = '<div class="p-3 text-gray-400 text-sm text-center">لا توجد نتائج</div>';
                drop.classList.remove('hidden'); return;
            }
            window._icuPatientResults = {};
            results.forEach(p => { window._icuPatientResults[p.id] = p; });
            drop.innerHTML = results.map(p => `
                <div class="p-3 border-b cursor-pointer hover:bg-indigo-50 transition"
                     onclick="icuPickPatient(${p.id})">
                    <div class="font-semibold text-sm">${p.name}</div>
                    <div class="text-xs text-gray-500">ر.ق: ${p.national_id}${p.patient_file_number?' | ملف: '+p.patient_file_number:''}</div>
                </div>`).join('');
            drop.classList.remove('hidden');
        } catch (e) { console.error('ICU patient search error:', e); }
    };

    /* ─── Financial-category dropdown (id based) ──────────────────────────────
       Option value = financial_categories.id, option text = category name.
       - icuSetFinCategory(id, nameText) selects a patient's / bill's category
         by id. If the id is not in the list (e.g. an inactive category) a
         temporary option is added. Bills saved before the id existed pass
         id = null and are matched by normalised name instead.
       - icuGetFinSelection() returns { id, name } for save / print.
    ──────────────────────────────────────────────────────────────────────── */
    const _finNorm = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    let _finCatsLoaded = false;

    function icuSetFinCategory(id, nameText) {
        const sel = document.getElementById('icuFinStateOverride');
        if (!sel) return;
        Array.from(sel.querySelectorAll('option[data-dynamic="1"]')).forEach(o => o.remove());
        const name = _finNorm(nameText);
        const numId = (id === null || id === undefined || id === '' || id === 'null') ? null : Number(id);
        let found = null;
        if (numId !== null && !Number.isNaN(numId)) {
            found = Array.from(sel.options).find(o => o.value === String(numId)) || null;
            if (!found) {
                found = document.createElement('option');
                found.value = String(numId);
                found.textContent = name || ('#' + numId);
                found.setAttribute('data-dynamic', '1');
                sel.appendChild(found);
            }
        } else if (name) {
            // legacy value without an id: match by normalised name
            found = Array.from(sel.options).find(o => o.value !== '' && _finNorm(o.textContent) === name) || null;
            if (!found) {
                found = document.createElement('option');
                found.value = 'txt:' + name;
                found.textContent = name;
                found.setAttribute('data-dynamic', '1');
                sel.appendChild(found);
            }
        }
        sel.value = found ? found.value : '';
    }

    function icuGetFinSelection() {
        const sel = document.getElementById('icuFinStateOverride');
        const v = sel ? sel.value : '';
        const txt = sel && sel.selectedOptions[0] ? _finNorm(sel.selectedOptions[0].textContent) : '';
        if (v && v.startsWith('txt:')) return { id: null, name: v.slice(4) };
        if (v && !Number.isNaN(Number(v))) return { id: Number(v), name: txt };
        // No fallback to the patient file's category on purpose: the user must
        // explicitly choose the category that applies to THIS bill.
        return { id: null, name: '' };
    }

    // Returns true when a financial category has been chosen; otherwise warns
    // the user, highlights the dropdown and returns false (caller must stop).
    function icuRequireFinCategory(actionLabel) {
        if (icuGetFinSelection().name) return true;
        const sel = document.getElementById('icuFinStateOverride');
        if (sel) {
            sel.classList.add('ring-2', 'ring-red-400', 'border-red-500');
            try { sel.scrollIntoView({ behavior: 'smooth', block: 'center' }); sel.focus(); } catch (_) {}
        }
        if (window.showToast) window.showToast('⚠️ يرجى اختيار الحالة المالية الفعلية للمريض أولاً', 'error');
        window.alert(`⚠️ لا يمكن ${actionLabel}\n\nلم يتم اختيار «الحالة المالية للفاتورة».\nيرجى اختيار الحالة المالية الفعلية للمريض من القائمة (ولا تعتمد على الحالة المسجلة في ملف المريض لأنها قد تكون غير صحيحة).`);
        return false;
    }

    /* Load categories from public.financial_categories (active, by display_order) */
    async function icuLoadFinCategories() {
        const sel = document.getElementById('icuFinStateOverride');
        if (!sel) return;
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const res = await fetch(
                `${SUPABASE_URL}/rest/v1/financial_categories?select=id,category_name&is_active=eq.true&order=display_order.asc,id.asc`,
                { headers }
            );
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const rows = await res.json();
            if (!rows.length) return;
            const cur = sel.value;
            const curText = sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : '';
            Array.from(sel.options).forEach(o => { if (o.value !== '') o.remove(); });
            rows.forEach(r => {
                const o = document.createElement('option');
                o.value = String(r.id);
                o.textContent = _finNorm(r.category_name);
                sel.appendChild(o);
            });
            _finCatsLoaded = true;
            if (cur && cur.startsWith('txt:')) icuSetFinCategory(null, cur.slice(4));
            else if (cur) icuSetFinCategory(cur, curText);
            icuApplyPricingMode();
        } catch (err) {
            console.error('[ICU] Failed to load financial categories:', err);
        }
    }

    window.icuSelectPatient = function (id, name, nid, fileNum, finState, finCatId) {
        document.getElementById('icuPatientSearch').value = name;
        document.getElementById('icuPatientDropdown').classList.add('hidden');
        document.getElementById('icuPtName').textContent     = name;
        document.getElementById('icuPtNid').textContent      = nid;
        document.getElementById('icuPtFile').textContent     = fileNum  || '-';
        document.getElementById('icuPtFinState').textContent = finState || '-';
        // The financial category is intentionally LEFT BLANK: the user must choose the
        // patient's actual category for this bill (the file value shown above is for
        // reference only and may be wrong). Saving is blocked until one is chosen.
        if (!_finCatsLoaded) icuLoadFinCategories();
        icuSetFinCategory(null, '');
        icuApplyPricingMode();
        document.getElementById('icuPatientInfo').classList.remove('hidden');
        icuRenderPreview();
    };

    /* ─── Days calculation ──────────────────────────────────────────────────── */
    window.icuCalcDays = function () {
        const from = document.getElementById('icuStayFrom').value;
        const to   = document.getElementById('icuStayTo').value;
        const display = document.getElementById('icuDaysDisplay');
        if (!from || !to) { display.classList.add('hidden'); return; }

        // Same-day admission+discharge = 1 day (never 0 when both dates are set)
        const rawDays = Math.round((new Date(to) - new Date(from)) / 86400000);
        const days    = rawDays <= 0 ? 1 : rawDays;

        document.getElementById('icuDaysCount').textContent = days;
        const _sr = stayRate();
        document.getElementById('icuStayValue').textContent = (days * _sr).toLocaleString();
        const _srt = document.getElementById('icuStayRateTxt'); if (_srt) _srt.textContent = _sr || '؟';
        display.classList.remove('hidden');

        // Auto-update per_day services — EXCEPT s16/s17 which use their own day input
        SERVICES.filter(s => s.type === 'per_day' && !s.customDays).forEach(s => {
            const valEl  = document.getElementById(`val_${s.id}`);
            const calcEl = document.getElementById(`val_${s.id}_calc`);
            const chkEl  = document.getElementById(`chk_${s.id}`);
            const inpEl  = document.getElementById(`inp_${s.id}`);
            const total  = days * unitRate(s);
            if (valEl)  valEl.value = total;
            if (calcEl) calcEl.textContent = total.toLocaleString() + ' ج.م';
            if (s.auto) {
                if (chkEl && !chkEl.checked) chkEl.checked = true;
                if (inpEl) inpEl.classList.remove('hidden');
            }
        });
        icuUpdateTotals(); icuRenderPreview();
    };

    /* ─── Custom-days services (s16 / s17) ─────────────────────────────────── */
    window.icuCalcCustomDays = function (id, rate) {
        const d     = parseInt(document.getElementById(`days_${id}`)?.value) || 0;
        const _svc = SERVICES.find(s => s.id === id); const total = d * (_svc ? unitRate(_svc) : rate);
        const valEl  = document.getElementById(`val_${id}`);
        const calcEl = document.getElementById(`val_${id}_calc`);
        if (valEl)  valEl.value = total;
        if (calcEl) calcEl.textContent = total.toLocaleString() + ' ج.م';
        icuUpdateTotals(); icuRenderPreview();
    };

    /* ─── Sessions (dialysis) ───────────────────────────────────────────────── */
    window.icuCalcSessions = function (id, rate) {
        const sessions = parseInt(document.getElementById(`sess_${id}`)?.value) || 0;
        const _svc = SERVICES.find(s => s.id === id); const total    = sessions * (_svc ? unitRate(_svc) : rate);
        const valEl    = document.getElementById(`val_${id}`);
        const calcEl   = document.getElementById(`val_${id}_calc`);
        if (valEl)  valEl.value = total;
        if (calcEl) calcEl.textContent = total.toLocaleString() + ' ج.م';
        icuUpdateTotals(); icuRenderPreview();
    };

    /* ─── Toggle service ────────────────────────────────────────────────────── */
window.icuToggleService = function (id) {
    const chk = document.getElementById(`chk_${id}`);
    const inp = document.getElementById(`inp_${id}`);
    if (!inp) return;
    if (chk.checked) {
        inp.classList.remove('hidden');
        // 🔧 Recalculate the value when checked
        const service = SERVICES.find(s => s.id === id);
        if (service && service.type === 'per_day' && !service.customDays) {
            const days = parseInt(document.getElementById('icuDaysCount')?.textContent) || 0;
            if (days > 0) {
                const valEl  = document.getElementById(`val_${id}`);
                const calcEl = document.getElementById(`val_${id}_calc`);
                const total  = days * unitRate(service);
                if (valEl) valEl.value = total;
                if (calcEl) calcEl.textContent = total.toLocaleString() + ' ج.م';
            }
        }
    } else {
        inp.classList.add('hidden');
        const valEl  = document.getElementById(`val_${id}`);
        const sessEl = document.getElementById(`sess_${id}`);
        const daysEl = document.getElementById(`days_${id}`);
        const calcEl = document.getElementById(`val_${id}_calc`);
        if (valEl) valEl.value = '';
        if (sessEl) sessEl.value = '';
        if (daysEl) daysEl.value = '';
        if (calcEl) calcEl.textContent = '0 ج.م';
    }
    icuUpdateRowStyle(id);
    icuUpdateTotals(); icuRenderPreview();
};
    /* ─── Custom services (add / update / remove) ──────────────────────────── */
    window.icuAddCustomService = function () {
        const idx = customServices.length;
        customServices.push({ name: '', value: 0 });
        const ctr = document.getElementById('icuCustomServices');
        if (!ctr) return;
        const rowEl = document.createElement('div');
        rowEl.id        = 'customRow_' + idx;
        rowEl.className = 'flex gap-2 items-center';
        rowEl.innerHTML =
            `<input type="text" placeholder="اسم الخدمة" class="flex-1 p-2 border rounded-lg text-sm"
                    oninput="icuUpdateCustom(${idx},'name',this.value)">
             <input type="number" min="0" step="0.01" placeholder="القيمة (ج.م)" value="0"
                    class="w-28 p-2 border rounded-lg text-sm"
                    oninput="icuUpdateCustom(${idx},'value',this.value)">
             <button onclick="icuRemoveCustom(${idx})"
                     class="text-red-400 hover:text-red-600 text-lg leading-none">✕</button>`;
        ctr.appendChild(rowEl);
        icuUpdateTotals();
        icuRenderPreview();
    };

    window.icuUpdateCustom = function (idx, field, val) {
        if (!customServices[idx]) return;
        if (field === 'value') {
            customServices[idx].value = parseFloat(val) || 0;
        } else {
            customServices[idx][field] = val;
        }
        icuUpdateTotals();
        icuRenderPreview();
    };

    window.icuRemoveCustom = function (idx) {
        customServices[idx] = null;           // null-out so other indices stay valid
        const rowEl = document.getElementById('customRow_' + idx);
        if (rowEl) rowEl.remove();
        icuUpdateTotals();
        icuRenderPreview();
    };

    /* ─── Service lines ─────────────────────────────────────────────────────── */
    function getServiceLines() {
        const days  = parseInt(document.getElementById('icuDaysCount')?.textContent) || 0;
        if (_contMode) return contLines();
        const lines = [];
        const _sr = stayRate();
        if (days > 0 && _sr > 0) lines.push({ name: `الإقامة (${days} يوم × ${_sr} ج.م)`, value: days * _sr });
        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk = document.getElementById(`chk_${s.id}`);
            if (!chk || !chk.checked) return;
            const val = parseFloat(document.getElementById(`val_${s.id}`)?.value) || 0;
            if (val > 0) {
                let label = s.name;
                if (s.type === 'per_day' && s.customDays) {
                    // s16/s17: show the custom day count the user entered, not stay days
                    const cd = parseInt(document.getElementById(`days_${s.id}`)?.value) || 0;
                    label += ` (${cd} يوم × ${unitRate(s)} ج.م)`;
                } else if (s.type === 'per_day') {
                    label += ` (${days} يوم × ${unitRate(s)} ج.م)`;
                }
                if (s.type === 'per_sess') {
                    const sess = parseInt(document.getElementById(`sess_${s.id}`)?.value) || 0;
                    label += ` (${sess} جلسة × ${unitRate(s)} ج.م)`;
                }
                lines.push({ name: label, value: val });
            }
        });
        customServices.forEach(cs => {
            if (!cs || !cs.name || cs.value <= 0) return;
            lines.push({ name: cs.name, value: cs.value });
        });
        return lines;
    }

    window.icuUpdateTotals = function () {
        const lines = getServiceLines();
        const total = lines.reduce((s, l) => s + l.value, 0);
        const el    = document.getElementById('icuGrandTotal');
        if (el) el.textContent = total.toLocaleString('ar-EG') + ' ج.م';

        // Live zero-value check: highlight any checked item whose value is
        // still 0 and surface a visible banner so the mistake can't be
        // saved silently.
        const zeroItems = icuCheckZeroValueItems();
        const banner    = document.getElementById('icuZeroValueWarning');
        const bannerTxt = document.getElementById('icuZeroValueWarningText');
        if (banner && bannerTxt) {
            if (zeroItems.length) {
                bannerTxt.textContent = `⚠️ تنبيه: العناصر التالية مختارة وقيمتها صفر ولن تُحسب ضمن الفاتورة — يرجى إدخال قيمة أو إلغاء اختيارها: ${zeroItems.join('، ')}`;
                banner.classList.remove('hidden');
            } else {
                banner.classList.add('hidden');
            }
        }
    };

    /* ─── Bill HTML generator ───────────────────────────────────────────────── */
    function buildBillHTML(forPrint = false) {
        const name     = document.getElementById('icuPtName')?.textContent     || '-';
        const nid      = document.getElementById('icuPtNid')?.textContent      || '-';
        const fileNum  = document.getElementById('icuPtFile')?.textContent     || '-';
        const finState = icuGetFinSelection().name || '-';
        const billNo   = document.getElementById('icuBillNumber')?.value       || '-';
        const billDate = document.getElementById('icuBillDate')?.value         || '-';
        const stayFrom = document.getElementById('icuStayFrom')?.value         || '';
        const stayTo   = document.getElementById('icuStayTo')?.value           || '';
        const days     = parseInt(document.getElementById('icuDaysCount')?.textContent) || 0;
        const lines    = getServiceLines();
        const total    = lines.reduce((s, l) => s + l.value, 0);

        const cont = _contMode;
        let contBox = '';
        if (cont) {
            const cn = contNumbers();
            contBox = `<div style="border:1px solid #e0b252;background:#fff8e6;border-radius:3mm;padding:3mm 5mm;font-size:9.5pt;margin-bottom:5mm;color:#7a5200;line-height:1.9;">
                <strong>فاتورة استكمال</strong> للفاتورة الأصلية رقم <strong>${cont.parent.bill_number || '-'}</strong> (إجماليها ${cont.parentTotal.toLocaleString('ar-EG')} ج.م)
                — الصادر بقرارات سابقة: <strong>${cont.covered.toLocaleString('ar-EG')} ج.م</strong>
                — المتبقي المطلوب: <strong>${cn.remaining.toLocaleString('ar-EG')} ج.م</strong>.
                <br>لا تشمل هذه الفاتورة قيمة الإقامة ولا ما يُحسب على فترة الإقامة.</div>`;
        }
        const dateStr  = billDate !== '-' ? new Date(billDate).toLocaleDateString('ar-EG', { year:'numeric', month:'long', day:'numeric' }) : '-';
        const fromStr  = stayFrom ? new Date(stayFrom).toLocaleDateString('ar-EG') : '-';
        const toStr    = stayTo   ? new Date(stayTo).toLocaleDateString('ar-EG')   : '-';
        const scale    = forPrint ? '' : 'transform:scale(0.72);transform-origin:top center;';

        return `
        <div id="icuBillDoc" dir="rtl" style="
            font-family:'Segoe UI','Tajawal',Arial,sans-serif;
            width:210mm; min-height:297mm;
            background:#fff;
            padding:12mm 14mm 10mm;
            box-sizing:border-box;
            position:relative;
            display:flex;
            flex-direction:column;
            ${scale}
        ">
            <!-- LOGO -->
            <div style="text-align:center;margin-bottom:6mm;">
                <img src="${LOGO_URL}" alt="شعار المستشفى"
                     style="max-height:22mm;max-width:80mm;object-fit:contain;"
                     onerror="this.style.display='none'">
            </div>

            <!-- TITLE BAR -->
            <div style="background:linear-gradient(135deg,#1e3a5f,#2d6a9f);color:#fff;text-align:center;padding:5mm 0;border-radius:4mm;margin-bottom:5mm;">
                <div style="font-size:16pt;font-weight:bold;letter-spacing:1px;">${cont ? 'فاتورة استكمال — Intensive Care Continuation Bill' : 'Intensive Care Patient Bill'}</div>
                <div style="font-size:9pt;opacity:.85;margin-top:2mm;">${cont ? 'ICU Continuation Bill' : 'ICU Final Bill'}</div>
            </div>

            <!-- PATIENT + META -->
            <table style="width:100%;border-collapse:collapse;margin-bottom:5mm;font-size:10pt;">
                <tr>
                    <td style="width:50%;padding:3mm;vertical-align:top;">
                        <table style="width:100%;border-collapse:collapse;">
                            <tr><td style="color:#555;padding:1.5mm 0;width:35%;">اسم المريض:</td><td style="font-weight:bold;padding:1.5mm 0;">${name}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">الرقم القومي:</td><td style="font-weight:bold;padding:1.5mm 0;">${nid}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">رقم الملف:</td><td style="font-weight:bold;padding:1.5mm 0;">${fileNum}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">الحالة المالية:</td><td style="font-weight:bold;padding:1.5mm 0;">${finState}</td></tr>
                        </table>
                    </td>
                    <td style="width:50%;padding:3mm;vertical-align:top;border-right:1px solid #dde;">
                        <table style="width:100%;border-collapse:collapse;">
                            <tr><td style="color:#555;padding:1.5mm 0;width:40%;">رقم الفاتورة:</td><td style="font-weight:bold;padding:1.5mm 0;color:#1e3a5f;">${billNo}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">تاريخ الفاتورة:</td><td style="font-weight:bold;padding:1.5mm 0;">${dateStr}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">فترة الإقامة:</td><td style="font-weight:bold;padding:1.5mm 0;">${fromStr} → ${toStr}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">عدد أيام الإقامة:</td><td style="font-weight:bold;padding:1.5mm 0;color:#1e3a5f;">${days} يوم</td></tr>
                        </table>
                    </td>
                </tr>
            </table>

            ${contBox}
            <!-- SERVICES TABLE -->
            <table style="width:100%;border-collapse:collapse;margin-bottom:5mm;font-size:10pt;">
                <thead>
                    <tr style="background:#1e3a5f;color:#fff;">
                        <th style="padding:3mm 4mm;text-align:right;">الخدمة / البيان</th>
                        <th style="padding:3mm 4mm;text-align:left;width:35mm;">القيمة (ج.م)</th>
                    </tr>
                </thead>
                <tbody>
                    ${lines.map((l, i) => `
                    <tr style="background:${i%2===0?'#f8fafc':'#fff'};border-bottom:1px solid #e2e8f0;">
                        <td style="padding:2.5mm 4mm;">${l.name}</td>
                        <td style="padding:2.5mm 4mm;text-align:left;font-weight:600;">${l.value.toLocaleString('ar-EG')}</td>
                    </tr>`).join('')}
                    ${lines.length===0?'<tr><td colspan="2" style="padding:6mm;text-align:center;color:#999;">لا توجد خدمات محددة</td></tr>':''}
                </tbody>
                <tfoot>
                    <tr style="background:#1e3a5f;color:#fff;font-size:12pt;font-weight:bold;">
                        <td style="padding:4mm 4mm;border-top:2px solid #1e3a5f;">الإجمالي</td>
                        <td style="padding:4mm 4mm;text-align:left;border-top:2px solid #1e3a5f;">${total.toLocaleString('ar-EG')} ج.م</td>
                    </tr>
                </tfoot>
            </table>

            <!-- AMOUNT IN WORDS -->
            <div style="border:1px solid #c8d8e8;border-radius:3mm;padding:3mm 5mm;font-size:9.5pt;background:#f0f7ff;margin-bottom:6mm;color:#2c5282;">
                <strong>المبلغ الإجمالي:</strong>
                ${numberToArabicWords(total)} جنيهاً مصرياً فقط لا غير
            </div>

            <!-- SIGNATURES
                 RTL order (right→left on paper):
                   col0 (rightmost) = stamp/sig4   = يعتمد مدير المستشفى
                   col1             = sig2          = موظف حسابات المرضى     ← SWAPPED
                   col2             = sig1          = رئيس حسابات المرضى
                   col3 (leftmost)  = sig3          = مدير الشئون المالية والإدارية  ← SWAPPED
            -->
            <div style="margin-top:auto;padding-top:8mm;border-top:1.5px solid #c8d8e8;flex-shrink:0;">
                <div style="text-align:center;font-size:8pt;color:#666;margin-bottom:3mm;"><strong>التوقيعات</strong></div>
                <table style="width:100%;border-collapse:collapse;font-size:8.5pt;text-align:center;">
                    <tr>
                        <!-- col0: rightmost — stamp -->
                        <td style="width:25%;padding:0 3mm;vertical-align:bottom;">
                            <div style="height:20mm;border:1px dashed #ccc;border-radius:2mm;margin-bottom:2mm;display:flex;align-items:center;justify-content:center;color:#aaa;font-size:7pt;">
                                <span>ختم المستشفى</span>
                            </div>
                            <div style="border-top:2px solid #1e3a5f;padding-top:2.5mm;font-weight:bold;color:#1e3a5f;font-size:9pt;">
                                يعتمد مدير المستشفى
                            </div>
                        </td>
                        <!-- col1: sig2 — موظف حسابات المرضى (MOVED from col3) -->
                        <td style="width:25%;padding:0 3mm;vertical-align:bottom;border-right:1px dashed #ddd;">
                            <div style="height:20mm;border:1px dashed #eee;border-radius:2mm;margin-bottom:2mm;"></div>
                            <div style="border-top:2px solid #1e3a5f;padding-top:2.5mm;font-weight:bold;color:#1e3a5f;font-size:9pt;">
                                موظف حسابات المرضى
                            </div>
                        </td>
                        <!-- col2: sig1 — رئيس حسابات المرضى -->
                        <td style="width:25%;padding:0 3mm;vertical-align:bottom;border-right:1px dashed #ddd;">
                            <div style="height:20mm;border:1px dashed #eee;border-radius:2mm;margin-bottom:2mm;"></div>
                            <div style="border-top:2px solid #1e3a5f;padding-top:2.5mm;font-weight:bold;color:#1e3a5f;font-size:9pt;">
                                رئيس حسابات المرضى
                            </div>
                        </td>
                        <!-- col3: leftmost — sig3 — مدير الشئون المالية والإدارية (MOVED from col1) -->
                        <td style="width:25%;padding:0 3mm;vertical-align:bottom;border-right:1px dashed #ddd;">
                            <div style="height:20mm;border:1px dashed #eee;border-radius:2mm;margin-bottom:2mm;"></div>
                            <div style="border-top:2px solid #1e3a5f;padding-top:2.5mm;font-weight:bold;color:#1e3a5f;font-size:9pt;">
                                مدير الشئون المالية والإدارية
                            </div>
                        </td>
                    </tr>
                </table>
            </div>

            <!-- FOOTER -->
            <div style="text-align:center;margin-top:5mm;font-size:7.5pt;color:#aaa;border-top:1px solid #eee;padding-top:2mm;">
                هذه الفاتورة صادرة من نظام إدارة الإيرادات — ICU Billing System
            </div>
        </div>`;
    }

    /* ─── Preview ───────────────────────────────────────────────────────────── */
    window.icuPreviewBill = function () {
        const preview = document.getElementById('icuBillPreview');
        if (preview) { preview.innerHTML = buildBillHTML(false); preview.scrollIntoView({ behavior:'smooth', block:'start' }); }
        icuUpdateTotals();
    };

    window.icuRenderPreview = function () {
        const preview = document.getElementById('icuBillPreview');
        if (preview && document.getElementById('icuPtName')?.textContent !== '-')
            preview.innerHTML = buildBillHTML(false);
        icuUpdateTotals();
    };

    /* ═══════════════════════════════════════════════════════════════════════
       LIBRARY LOADER — waits for the global, not just the script tag
    ═══════════════════════════════════════════════════════════════════════ */
    async function _ensureLib(url, globalCheck, timeout = 15000) {
        // Already available?
        if (globalCheck()) return;

        // Inject script if not yet in DOM
        if (!document.querySelector(`script[src="${url}"]`)) {
            await new Promise((resolve, reject) => {
                const s    = document.createElement('script');
                s.src      = url;
                s.onload   = resolve;
                s.onerror  = () => reject(new Error(`Failed to load script: ${url}`));
                document.head.appendChild(s);
            });
        }

        // Poll until global is defined (handles async eval inside bundle)
        const start = Date.now();
        while (!globalCheck()) {
            if (Date.now() - start > timeout) throw new Error(`Timed out waiting for global from: ${url}`);
            await new Promise(r => setTimeout(r, 80));
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
       SIGN BUTTON — one click:
         1. Ensure libs loaded
         2. Capture the live #icuBillDoc preview DOM → PDF (html2canvas + jsPDF)
         3. Overlay signatures with pdf-lib
         4. Download signed PDF
    ═══════════════════════════════════════════════════════════════════════ */
    window.icuSignBill = async function () {
        const ptName = document.getElementById('icuPtName')?.textContent;
        if (!ptName || ptName === '-') {
            if (window.showToast) window.showToast('⚠️ يرجى اختيار مريض أولاً قبل التوقيع', 'warning');
            return;
        }
        if (!icuRequireFinCategory('توقيع الفاتورة')) return;
        { const ce = icuContValidate(); if (ce) { window.alert('⛔ لا يمكن التوقيع\n\n' + ce); return; } }

        const signBtn    = document.getElementById('icuSignBtn');
        const origHTML   = signBtn?.innerHTML;

        try {
            if (signBtn) { signBtn.disabled = true; signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري التهيئة...'; }

            /* 1 ── Load signature images from Supabase ── */
            if (!_sigStore.loaded) {
                if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري تحميل التوقيعات...';
                await _loadSignaturesFromSupabase();
            }

            /* 2 ── Load libraries (with reliable global-check polling) ── */
            if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري تحميل المكتبات...';
            await Promise.all([
                _ensureLib(
                    'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
                    () => typeof window.html2canvas === 'function'
                ),
                _ensureLib(
                    'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
                    () => !!(window.jspdf && window.jspdf.jsPDF)
                ),
                _ensureLib(
                    'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js',
                    () => !!(window.PDFLib && window.PDFLib.PDFDocument)
                ),
            ]);

            /* 3 ── Make sure the bill preview is rendered ── */
            if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري إنشاء الفاتورة...';

            // Render a fresh full-size (forPrint=true) clone.
            //
            // Two different bugs have lived in this block, and the fix for
            // each one must NOT reintroduce the other:
            //   1. opacity:0 → html2canvas actually applies CSS opacity when
            //      drawing, so the whole capture came out blank (just the
            //      signatures stamped on top of nothing).
            //   2. Placing the clone BEHIND another element in paint order
            //      (a negative z-index, or — as briefly reintroduced here —
            //      a higher z-index opaque "mask" placed on top of it) makes
            //      the browser skip proper Arabic glyph shaping, so the
            //      header renders as disconnected isolated letters instead
            //      of a normal connected Arabic string.
            //
            // The fix that avoids both: keep the clone fully opaque
            // (opacity:1) AND keep it the topmost thing in paint order (a
            // high, positive z-index with nothing stacked above it) — just
            // push it outside the visible viewport horizontally so the user
            // never sees it. No overlay/mask element needed or wanted.
            const clone = document.createElement('div');
            clone.style.cssText = [
                'position:fixed',
                'top:0',
                'left:-9999px',
                'width:794px',
                'background:#fff',
                'z-index:99999',
                'opacity:1',
                'pointer-events:none',
            ].join(';');
            clone.innerHTML = buildBillHTML(true);   // forPrint — no scale transform
            document.body.appendChild(clone);

            // Wait for all images (logo, etc.)
            const imgs = clone.querySelectorAll('img');
            await Promise.all(Array.from(imgs).map(img =>
                img.complete ? Promise.resolve() :
                new Promise(r => { img.onload = r; img.onerror = r; })
            ));

            // Wait for web fonts (Tajawal / Segoe UI) to finish loading —
            // this is critical for correct Arabic glyph shaping in the capture.
            try { await document.fonts.ready; } catch (_) {}
            // Extra breathing room so any late-loading glyphs settle
            await new Promise(r => setTimeout(r, 350));

            // Capture with html2canvas
            let canvas;
            try {
                canvas = await window.html2canvas(clone, {
                    scale:           2,
                    useCORS:         true,
                    allowTaint:      false,
                    logging:         false,
                    backgroundColor: '#ffffff',
                    windowWidth:     794,
                });
            } finally {
                document.body.removeChild(clone);
            }

            /* 4 ── Build PDF from canvas using jsPDF ── */
            if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري بناء PDF...';
            const { jsPDF } = window.jspdf;
            const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
            const imgData  = canvas.toDataURL('image/jpeg', 0.97);
            const pageW    = pdf.internal.pageSize.getWidth();
            const pageH    = pdf.internal.pageSize.getHeight();
            pdf.addImage(imgData, 'JPEG', 0, 0, pageW, pageH, '', 'FAST');
            const pdfBlob  = pdf.output('blob');

            /* 5 ── Overlay signatures with pdf-lib ── */
            if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري إضافة التوقيعات...';
            const signedBlob = await _applySignaturesToPDF(pdfBlob);

            /* 6 ── Download ── */
            const billNo   = document.getElementById('icuBillNumber')?.value || 'ICU';
            const filename = `فاتورة_${ptName.replace(/\s+/g,'_')}_${billNo}_موقعة.pdf`;
            const url = URL.createObjectURL(signedBlob);
            const a   = document.createElement('a');
            a.href = url; a.download = filename;
            document.body.appendChild(a); a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            if (window.showToast) window.showToast('✅ تم التوقيع والتنزيل بنجاح', 'success');

        } catch (err) {
            console.error('ICU sign error:', err);
            if (err.message && err.message.includes('signatures')) _sigStore.loaded = false;
            if (window.showToast) window.showToast(`❌ فشل التوقيع: ${err.message}`, 'error');
        } finally {
            if (signBtn) { signBtn.disabled = false; signBtn.innerHTML = origHTML || '<i class="ri-pen-nib-line"></i> توقيع وتنزيل'; }
        }
    };

    /* ═══════════════════════════════════════════════════════════════════════
       PDF-LIB SIGNATURE OVERLAY
       A4 = 595.28 × 841.89 pt.  pdf-lib Y=0 is BOTTOM of page.

       Column centres on paper (X from left edge):
         col3 (sig3 / مدير الشئون)     = 12.5%  ← leftmost on paper
         col2 (sig1 / رئيس حسابات)     = 37.5%
         col1 (sig2 / موظف حسابات)     = 62.5%
         col0 (stamp / مدير المستشفى)  = 87.5%  ← rightmost on paper
    ═══════════════════════════════════════════════════════════════════════ */
    async function _applySignaturesToPDF(pdfBlob) {
        const { PDFDocument } = window.PDFLib;
        const pdfDoc   = await PDFDocument.load(await pdfBlob.arrayBuffer());
        const pages    = pdfDoc.getPages();
        const page     = pages[pages.length - 1];
        const { width, height } = page.getSize();

        const SIG_W          = 125;
        const SIG_H          = 52;
        const STAMP_SIZE     = 105;
        const SIG_BOTTOM_Y   = 85;   // bottom edge of signature images from page bottom
        const STAMP_BOTTOM_Y = 75;   // stamp a bit lower (taller)

        // X centres — matching the NEW HTML column order
        const COL = {
            stamp: width * 0.875,   // col0 rightmost  → stamp + sig4
            sig2:  width * 0.625,   // col1            → sig2 / موظف حسابات المرضى
            sig1:  width * 0.375,   // col2            → sig1 / رئيس حسابات المرضى
            sig3:  width * 0.125,   // col3 leftmost   → sig3 / مدير الشئون المالية
        };

        async function drawSig(bytes, cx, bottomY, w, h, opacity = 0.88) {
            const img  = await pdfDoc.embedPng(bytes);
            const dims = img.scaleToFit(w, h);
            page.drawImage(img, {
                x: cx - dims.width / 2,
                y: bottomY,
                width:  dims.width,
                height: dims.height,
                opacity,
            });
        }

        // Draw order: sig4 behind stamp, then stamp on top, then the three person sigs
        await drawSig(_sigStore.sig4,  COL.stamp, SIG_BOTTOM_Y,   SIG_W,      SIG_H);
        await drawSig(_sigStore.stamp, COL.stamp, STAMP_BOTTOM_Y, STAMP_SIZE, STAMP_SIZE, 1.0);
        await drawSig(_sigStore.sig2,  COL.sig2,  SIG_BOTTOM_Y,   SIG_W,      SIG_H);
        await drawSig(_sigStore.sig1,  COL.sig1,  SIG_BOTTOM_Y,   SIG_W,      SIG_H);
        await drawSig(_sigStore.sig3,  COL.sig3,  SIG_BOTTOM_Y,   SIG_W,      SIG_H);

        return new Blob([await pdfDoc.save()], { type: 'application/pdf' });
    }

    /* ─── Clear signature cache ─────────────────────────────────────────────── */
    window.icuClearSignatures = function () {
        Object.keys(_sigStore.names).forEach(k => { _sigStore[k] = null; });
        _sigStore.loaded = false;
        if (window.showToast) window.showToast('🔄 تم مسح ذاكرة التوقيعات', 'info');
    };

    /* ─── Reset ─────────────────────────────────────────────────────────────── */
    window.icuResetBill = function (silent) {
        if (_contMode) icuExitContMode();
        document.getElementById('icuPatientSearch').value = '';
        document.getElementById('icuPatientInfo').classList.add('hidden');
        document.getElementById('icuPtName').textContent     = '-';
        document.getElementById('icuPtNid').textContent      = '-';
        document.getElementById('icuPtFile').textContent     = '-';
        document.getElementById('icuPtFinState').textContent = '-';
        icuSetFinCategory(null, '');
        document.getElementById('icuStayFrom').value = '';
        document.getElementById('icuStayTo').value   = '';
        icuApplyPricingMode();
        document.getElementById('icuDaysDisplay').classList.add('hidden');
        document.getElementById('icuDaysCount').textContent = '0';
        document.getElementById('icuStayValue').textContent = '0';
        document.getElementById('icuBillDate').value   = new Date().toISOString().split('T')[0];

        const billNumEl = document.getElementById('icuBillNumber');
        if (billNumEl) {
            billNumEl.value = '...';
            icuGenerateNextBillNumber().then(num => { if (!_contMode) billNumEl.value = num; });
        }

        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk  = document.getElementById(`chk_${s.id}`);
            const inp  = document.getElementById(`inp_${s.id}`);
            const val  = document.getElementById(`val_${s.id}`);
            const calc = document.getElementById(`val_${s.id}_calc`);
            const sess = document.getElementById(`sess_${s.id}`);
            if (s.auto) {
                if (chk)  chk.checked = true;
                if (inp)  inp.classList.remove('hidden');
                if (val)  val.value = '0';
                if (calc) calc.textContent = '0 ج.م';
            } else {
                if (chk)  chk.checked = false;
                if (inp)  inp.classList.add('hidden');
                if (val)  val.value = '';
                if (calc) calc.textContent = '0 ج.م';
                if (sess) sess.value = '';
            }
        });
        customServices = [];
        const ctr = document.getElementById('icuCustomServices');
        if (ctr) ctr.innerHTML = '';
        document.getElementById('icuGrandTotal').textContent = '0 ج.م';
        document.getElementById('icuBillPreview').innerHTML  =
            '<div class="text-center text-gray-400 py-20 text-sm">ابحث عن مريض واملأ البيانات لتظهر المعاينة</div>';
        if (!silent && window.showToast) window.showToast('تم تفريغ الفاتورة', 'info');
        _editingBillId = null;
        icuRenderLog();
        const saveBtn = document.getElementById('icuSaveBtn');
        if (saveBtn) saveBtn.innerHTML = '<i class="ri-save-line"></i> حفظ السجل';
    };

    /* ─── Bills log ─────────────────────────────────────────────────────────── */
    let _logAllRows = [], _logFiltered = [], _logPage = 1;
    let _editingBillId = null, _pendingDeleteId = null;
    const LOG_PAGE_SIZE = 15;

    // Admin status is cached (it's read synchronously all over the render code)
    // and refreshed asynchronously against the app's real role source, mirroring
    // the revenue module's _loadRole(): window.getSharedRole() first, then the
    // currentUserRole/localStorage cache, then a legacy currentUser.role read as
    // a last resort so nothing breaks if none of the above exist yet.
    let _isAdminCached = false;

    function icuIsAdmin() {
        return _isAdminCached;
    }

    async function icuRefreshAdminStatus() {
        try {
            if (typeof window.getSharedRole === 'function') {
                const r = await window.getSharedRole();
                _isAdminCached = !!(r && r.isAdmin);
            } else {
                const role = window.currentUserRole || (window.localStorage && localStorage.getItem('_cachedUserRole')) || '';
                if (role) {
                    _isAdminCached = (role === 'admin');
                } else {
                    const u = window.currentUser || window.user;
                    const r = ((u && (u.role || u.user_role)) || '').toLowerCase();
                    _isAdminCached = (r === 'admin' || r === 'administrator' || r === 'مدير');
                }
            }
        } catch (e) {
            console.error('ICU admin-status check failed:', e);
            _isAdminCached = false;
        }
        icuRenderLog();
    }

    function icuCollectFormState() {
        const days  = parseInt(document.getElementById('icuDaysCount')?.textContent) || 0;
        const lines = getServiceLines();
        const cs    = {};
        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk = document.getElementById('chk_' + s.id);
            if (chk && chk.checked)
                cs[s.id] = {
                    value:    parseFloat(document.getElementById('val_'  + s.id)?.value) || 0,
                    sessions: parseInt(document.getElementById('sess_' + s.id)?.value)   || 0,
                };
        });
        return {
            bill_number:      document.getElementById('icuBillNumber')?.value      || '',
            bill_date:        document.getElementById('icuBillDate')?.value         || '',
            patient_name:     document.getElementById('icuPtName')?.textContent    || '',
            patient_nid:      document.getElementById('icuPtNid')?.textContent     || '',
            patient_file:     document.getElementById('icuPtFile')?.textContent    || '',
            financial_state:  icuGetFinSelection().name,
            financial_category_id: icuGetFinSelection().id,
            stay_from:        document.getElementById('icuStayFrom')?.value || null,
            stay_to:          document.getElementById('icuStayTo')?.value   || null,
            stay_days:        days,
            services:         lines,
            custom_services:  customServices.filter(Boolean),
            checked_services: cs,
            grand_total:      lines.reduce((s, l) => s + l.value, 0),
            pricing_mode:     icuIsFreePricing() ? 'free' : 'fixed',
            unit_prices:      icuCollectUnitPrices(),
        };
    }

    /* ─── Same patient + same stay period detection ─────────────────────────────
       A bill is considered to belong to the "same patient" when the national id
       matches (falls back to the patient name when no national id is present),
       and to the "same period" when stay_from AND stay_to both match.
       Bills with no stay dates cannot define a period, so they are never
       treated as duplicates of each other.
       Returns the matching saved bills, newest first.
    ──────────────────────────────────────────────────────────────────────── */
    async function icuFindSamePeriodBills(state, excludeId) {
        if (!state.stay_from || !state.stay_to) return [];
        const headers = window.getHeaders ? window.getHeaders() : {};
        const nid = (state.patient_nid || '').trim();
        const patientFilter = (nid && nid !== '-')
            ? `patient_nid=eq.${encodeURIComponent(nid)}`
            : `patient_name=eq.${encodeURIComponent((state.patient_name || '').trim())}`;
        let url = `${SUPABASE_URL}/rest/v1/icu_bills?select=id,bill_number,grand_total,created_at,created_by,updated_by` +
                  `&${patientFilter}&stay_from=eq.${state.stay_from}&stay_to=eq.${state.stay_to}` +
                  `&or=(bill_type.is.null,bill_type.neq.continuation)&order=created_at.desc`;
        if (excludeId) url += `&id=neq.${encodeURIComponent(excludeId)}`;
        const res = await fetch(url, { headers });
        if (!res.ok) throw new Error('تعذر التحقق من الفواتير المكررة (HTTP ' + res.status + ')');
        return await res.json();
    }

    const _sameAmount = (a, b) => Math.abs((parseFloat(a) || 0) - (parseFloat(b) || 0)) < 0.005;
    const _fmtEGP     = v => (parseFloat(v) || 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 }) + ' ج.م';

    /* Decides what to do when saving a NEW bill for a patient/period that
       already has saved bill(s). Returns 'insert' | 'update' | 'abort'. */
    function icuResolveSamePeriod(state, existing) {
        // 1) Exact duplicate (same patient + period + amount) → refuse outright
        const exact = existing.find(r => _sameAmount(r.grand_total, state.grand_total));
        if (exact) {
            const msg = `⛔ لا يمكن حفظ هذه الفاتورة — فاتورة مكررة\n\n` +
                `يوجد بالفعل فاتورة محفوظة لنفس المريض ونفس فترة الإقامة بنفس المبلغ:\n` +
                `• رقم الفاتورة: ${exact.bill_number || '-'}\n` +
                `• الإجمالي: ${_fmtEGP(exact.grand_total)}\n\n` +
                `لم يتم حفظ أي شيء.`;
            if (window.showToast) window.showToast('⛔ فاتورة مكررة (نفس المريض ونفس الفترة ونفس المبلغ) — لم يتم الحفظ', 'error');
            window.alert(msg);
            return 'abort';
        }

        // 2) Same patient + period but a different amount → compare against the last submitted bill
        const last    = existing[0];
        const oldVal  = parseFloat(last.grand_total) || 0;
        const newVal  = state.grand_total;
        const higher  = newVal > oldVal;
        const header  = `⚠️ يوجد فاتورة سابقة لنفس المريض ونفس فترة الإقامة بمبلغ مختلف\n\n` +
            `• رقم الفاتورة السابقة: ${last.bill_number || '-'}\n` +
            `• المبلغ السابق: ${_fmtEGP(oldVal)}\n` +
            `• المبلغ الجديد: ${_fmtEGP(newVal)}\n\n`;
        const editTip = `💡 نصيحة: لتصحيح خطأ في فاتورة سابقة، لا تُنشئ فاتورة جديدة — ` +
            `افتح الفاتورة من «سجل الفواتير المحفوظة» واضغط «تعديل» ثم «حفظ التعديلات» في المرة القادمة.\n\n`;

        let body;
        if (higher) {
            body = header + editTip +
                `المبلغ الجديد أعلى من السابق.\n` +
                `هل تريد تحديث الفاتورة السابقة (${last.bill_number || '-'}) لتصبح بالمبلغ الجديد ${_fmtEGP(newVal)}؟\n\n` +
                `«موافق» = تحديث الفاتورة السابقة (بدون إنشاء فاتورة جديدة)\n«إلغاء» = عدم الحفظ`;
        } else {
            body = header + editTip +
                `⚠️⚠️ تحذير إضافي: المبلغ الجديد أقل من المبلغ المسجل سابقاً.\n` +
                `سيتم تعديل الفاتورة السابقة (${last.bill_number || '-'}) إلى قيمة أقل من قيمتها عند الحفظ الأول ` +
                `(من ${_fmtEGP(oldVal)} إلى ${_fmtEGP(newVal)}) — تأكد أن هذا مقصود، ويمكنك بدلاً من ذلك فتح الفاتورة السابقة وتعديلها يدوياً.\n\n` +
                `هل أنت متأكد من تعديل الفاتورة السابقة إلى القيمة الأقل؟\n\n` +
                `«موافق» = تحديث الفاتورة السابقة\n«إلغاء» = عدم الحفظ`;
        }
        if (!window.confirm(body)) {
            if (window.showToast) window.showToast('تم إلغاء الحفظ — لم يتغير أي شيء', 'info');
            return 'abort';
        }
        return 'update';
    }

    /* ─── Save bill (with automatic retry on bill_number conflict) ─────────── */
    window.icuSaveBill = async function () {
        const ptName = document.getElementById('icuPtName')?.textContent;
        if (!ptName || ptName === '-') {
            if (window.showToast) window.showToast('⚠️ يرجى اختيار مريض أولاً قبل الحفظ', 'warning');
            return;
        }
        if (!icuRequireFinCategory('حفظ الفاتورة')) return;
        if (_contMode) return icuSaveContinuation();
        // Hard stop: never allow a bill to be saved while a checked item still
        // has a zero value — this is exactly the scenario that used to save
        // silently with a wrong (understated) total. Force the user to fix it.
        const zeroItemsAtSave = icuCheckZeroValueItems();
        if (zeroItemsAtSave.length) {
            const msg = `⚠️ لا يمكن حفظ الفاتورة: يوجد ${zeroItemsAtSave.length} عنصر مختار بقيمة صفر:\n\n• ${zeroItemsAtSave.join('\n• ')}\n\nيرجى إدخال القيمة الصحيحة أو إلغاء اختيار هذه العناصر قبل الحفظ.`;
            if (window.showToast) window.showToast('⚠️ يوجد عناصر مختارة بقيمة صفر — تم إيقاف الحفظ لمنع فاتورة خاطئة', 'error');
            window.alert(msg);
            const banner = document.getElementById('icuZeroValueWarning');
            if (banner) banner.classList.remove('hidden');
            return;
        }

        const saveBtn  = document.getElementById('icuSaveBtn');
        const origHTML = saveBtn ? saveBtn.innerHTML : '';
        try {
            if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري الحفظ...'; }
            const state   = icuCollectFormState();
            const headers = Object.assign({}, window.getHeaders ? window.getHeaders() : {}, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' });
            const u       = window.currentUser || window.user;
            const uname   = window.currentUserProfile?.full_name
                         || window.currentUser?.user?.email?.split('@')[0]
                         || (u && (u.name || u.email || u.username))
                         || 'غير معروف';

            if (_editingBillId) {
                // Editing is the recommended way to correct a bill — it is allowed to change
                // the amount freely. It is only refused if it would make this bill an exact
                // duplicate (same patient + period + amount) of ANOTHER saved bill.
                const others = await icuFindSamePeriodBills(state, _editingBillId);
                const clash  = others.find(r => _sameAmount(r.grand_total, state.grand_total));
                if (clash) {
                    if (window.showToast) window.showToast('⛔ لا يمكن الحفظ — توجد فاتورة أخرى لنفس المريض والفترة والمبلغ', 'error');
                    window.alert(`⛔ لا يمكن حفظ التعديلات\n\nيوجد فاتورة أخرى (${clash.bill_number || '-'}) لنفس المريض ونفس فترة الإقامة بنفس المبلغ ${_fmtEGP(clash.grand_total)}.\nسيؤدي الحفظ إلى فاتورة مكررة.`);
                    return;
                }
                const res = await fetch(SUPABASE_URL + '/rest/v1/icu_bills?id=eq.' + _editingBillId, {
                    method: 'PATCH', headers,
                    body: JSON.stringify({
                        bill_number: state.bill_number, bill_date: state.bill_date || null,
                        patient_name: state.patient_name, patient_nid: state.patient_nid,
                        patient_file: state.patient_file, financial_state: state.financial_state, financial_category_id: state.financial_category_id,
                        stay_from: state.stay_from || null, stay_to: state.stay_to || null,
                        stay_days: state.stay_days, services: state.services,
                        custom_services: state.custom_services, checked_services: state.checked_services,
                        grand_total: state.grand_total, ...icuExtraCols(), updated_by: uname, updated_at: new Date().toISOString(),
                    })
                });
                if (!res.ok) {
                    if (res.status === 409) {
                        // Unique-constraint conflict on bill_number: regenerate and retry once.
                        state.bill_number = await icuGenerateNextBillNumber();
                        const billNumEl = document.getElementById('icuBillNumber');
                        if (billNumEl) billNumEl.value = state.bill_number;
                        const retryRes = await fetch(SUPABASE_URL + '/rest/v1/icu_bills?id=eq.' + _editingBillId, {
                            method: 'PATCH', headers,
                            body: JSON.stringify({
                                bill_number: state.bill_number, bill_date: state.bill_date || null,
                                patient_name: state.patient_name, patient_nid: state.patient_nid,
                                patient_file: state.patient_file, financial_state: state.financial_state, financial_category_id: state.financial_category_id,
                                stay_from: state.stay_from || null, stay_to: state.stay_to || null,
                                stay_days: state.stay_days, services: state.services,
                                custom_services: state.custom_services, checked_services: state.checked_services,
                                grand_total: state.grand_total, ...icuExtraCols(), updated_by: uname, updated_at: new Date().toISOString(),
                            })
                        });
                        if (!retryRes.ok) throw new Error('HTTP ' + retryRes.status);
                    } else {
                        throw new Error('HTTP ' + res.status);
                    }
                }
                if (window.showToast) window.showToast('✅ تم تحديث الفاتورة بنجاح', 'success');
                _editingBillId = null;
                if (saveBtn) saveBtn.innerHTML = '<i class="ri-save-line"></i> حفظ السجل';
            } else {
                // ── Duplicate / changed-amount protection for NEW bills ──────────
                const existing = await icuFindSamePeriodBills(state, null);
                if (existing.length) {
                    const decision = icuResolveSamePeriod(state, existing);
                    if (decision === 'abort') return;
                    if (decision === 'update') {
                        const target = existing[0]; // the last submitted bill for this patient + period
                        const patchRes = await fetch(SUPABASE_URL + '/rest/v1/icu_bills?id=eq.' + target.id, {
                            method: 'PATCH', headers,
                            body: JSON.stringify({
                                bill_date: state.bill_date || null,
                                patient_name: state.patient_name, patient_nid: state.patient_nid,
                                patient_file: state.patient_file, financial_state: state.financial_state, financial_category_id: state.financial_category_id,
                                stay_from: state.stay_from || null, stay_to: state.stay_to || null,
                                stay_days: state.stay_days, services: state.services,
                                custom_services: state.custom_services, checked_services: state.checked_services,
                                grand_total: state.grand_total, ...icuExtraCols(), updated_by: uname, updated_at: new Date().toISOString(),
                            })
                        });
                        if (!patchRes.ok) throw new Error('HTTP ' + patchRes.status);
                        if (window.showToast) window.showToast(`✅ تم تحديث الفاتورة السابقة ${target.bill_number || ''} بالمبلغ الجديد (لم تُنشأ فاتورة جديدة)`, 'success');
                        await icuLoadBillsLog();
                        return;
                    }
                }
                const doInsert = (billNumber) => fetch(SUPABASE_URL + '/rest/v1/icu_bills', {
                    method: 'POST', headers,
                    body: JSON.stringify({
                        bill_number: billNumber, bill_date: state.bill_date || null,
                        patient_name: state.patient_name, patient_nid: state.patient_nid,
                        patient_file: state.patient_file, financial_state: state.financial_state, financial_category_id: state.financial_category_id,
                        stay_from: state.stay_from || null, stay_to: state.stay_to || null,
                        stay_days: state.stay_days, services: state.services,
                        custom_services: state.custom_services, checked_services: state.checked_services,
                        grand_total: state.grand_total, ...icuExtraCols(), created_by: uname, updated_by: uname,
                    })
                });

                let res = await doInsert(state.bill_number);
                if (!res.ok && res.status === 409) {
                    // Someone else grabbed this number first (unique constraint fired) —
                    // generate a fresh one and retry a single time.
                    state.bill_number = await icuGenerateNextBillNumber();
                    const billNumEl = document.getElementById('icuBillNumber');
                    if (billNumEl) billNumEl.value = state.bill_number;
                    res = await doInsert(state.bill_number);
                }
                if (!res.ok) throw new Error('HTTP ' + res.status);
                if (window.showToast) window.showToast('✅ تم حفظ الفاتورة في السجل', 'success');
            }
            await icuLoadBillsLog();
        } catch (err) {
            console.error('ICU save error:', err);
            if (window.showToast) window.showToast('❌ فشل الحفظ: ' + err.message, 'error');
        } finally {
            if (saveBtn) { saveBtn.disabled = false; if (!_editingBillId) saveBtn.innerHTML = origHTML || '<i class="ri-save-line"></i> حفظ السجل'; }
        }
    };

    window.icuLoadBillsLog = async function () {
        const tbody = document.getElementById('icuBillsLogBody');
        if (!tbody) return;
        tbody.innerHTML = '<tr><td colspan="13" class="text-center py-8 text-gray-400 text-sm"><i class="ri-loader-4-line animate-spin text-xl block mb-2"></i>جاري التحميل...</td></tr>';
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const res     = await fetch(SUPABASE_URL + '/rest/v1/icu_bills?select=*&order=created_at.desc&limit=500', { headers });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            _logAllRows = await res.json();
            _logPage = 1;
            icuPopulateUserFilter();
            icuPopulateFinFilter();
            icuFilterLog();
            icuRefreshAdminStatus();
        } catch (err) {
            console.error('ICU log load:', err);
            if (tbody) tbody.innerHTML = '<tr><td colspan="13" class="text-center py-8 text-red-400">❌ ' + err.message + '</td></tr>';
        }
    };

    /* ─── Populate "filter by user" dropdown from the loaded bills ─────────── */
    function icuPopulateUserFilter() {
        const sel = document.getElementById('icuLogUserFilter');
        if (!sel) return;
        const current = sel.value;
        const names = new Set();
        _logAllRows.forEach(r => {
            if (r.created_by) names.add(r.created_by);
            if (r.updated_by) names.add(r.updated_by);
        });
        const sorted = Array.from(names).sort((a, b) => a.localeCompare('ar'));
        sel.innerHTML = '<option value="">كل المستخدمين</option>' +
            sorted.map(n => `<option value="${escQ(n)}">${n}</option>`).join('');
        if (current && names.has(current)) sel.value = current;
    }

    // Fill the "financial category" filter with the categories actually used on saved bills
    function icuPopulateFinFilter() {
        const sel = document.getElementById('icuFltFin');
        if (!sel) return;
        const current = sel.value;
        const names = new Set();
        let hasNone = false;
        _logAllRows.forEach(r => { const n = (r.financial_state || '').trim(); if (n) names.add(n); else hasNone = true; });
        const sorted = Array.from(names).sort((a, b) => a.localeCompare(b, 'ar'));
        sel.innerHTML = '';
        const addOpt = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; sel.appendChild(o); };
        addOpt('', 'كل الحالات المالية');
        sorted.forEach(n => addOpt(n, n));
        if (hasNone) addOpt('__none__', 'غير محدد');
        if (current && (names.has(current) || (current === '__none__' && hasNone))) sel.value = current;
    }

    window.icuClearLogFilters = function () {
        ['icuLogSearch', 'icuLogUserFilter', 'icuFltFromA', 'icuFltFromB', 'icuFltToA', 'icuFltToB', 'icuFltFin', 'icuFltType']
            .forEach(id => { const e = document.getElementById(id); if (e) e.value = ''; });
        icuFilterLog();
    };

    window.icuFilterLog = function () {
        const q       = ((document.getElementById('icuLogSearch') || {}).value || '').trim().toLowerCase();
        const userSel = (document.getElementById('icuLogUserFilter') || {}).value || '';
        const typeSel = (document.getElementById('icuFltType') || {}).value || '';
        _logFiltered = _logAllRows.filter(r => {
            const matchesText = !q ||
                (r.patient_name || '').toLowerCase().includes(q) ||
                (r.bill_number  || '').toLowerCase().includes(q) ||
                (r.patient_nid  || '').includes(q) ||
                (r.patient_file || '').toLowerCase().includes(q);
            const matchesUser = !userSel || r.created_by === userSel || r.updated_by === userSel;
            const g = id => ((document.getElementById(id) || {}).value || '');
            const day = v => (v ? String(v).slice(0, 10) : '');
            const inRange = (val, a, b) => {
                if (!a && !b) return true;
                const v = day(val);
                if (!v) return false;               // no date → can't be inside a chosen range
                return (!a || v >= a) && (!b || v <= b);
            };
            const finSel = g('icuFltFin');
            const rowFin = (r.financial_state || '').trim();
            const matchesFin = !finSel || (finSel === '__none__' ? !rowFin : rowFin === finSel);
            const matchesType = !typeSel || (typeSel === 'continuation' ? icuIsCont(r) : !icuIsCont(r));
            return matchesText && matchesUser && matchesFin && matchesType &&
                   inRange(r.stay_from, g('icuFltFromA'), g('icuFltFromB')) &&
                   inRange(r.stay_to,   g('icuFltToA'),   g('icuFltToB'));
        });
        icuApplyLogSort();
        _logPage = 1;
        icuRenderLog();
    };

    /* ─── Column sorting for the saved-bills table ─────────────────────────────
       Click a header once = ascending, again = descending.
         numbers : lowest → highest / highest → lowest
         dates   : oldest → newest  / newest → oldest
         text    : A → Z (Arabic alphabet order) / Z → A
       Empty values are always listed last, whichever direction is chosen.
    ──────────────────────────────────────────────────────────────────────── */
    const LOG_SORT_TYPES = {
        bill_number: 'text', patient_name: 'text', patient_nid: 'text',
        financial_state: 'text', created_by: 'text', _last_editor: 'text',
        stay_days: 'number', grand_total: 'number',
        stay_from: 'date', stay_to: 'date', created_at: 'date', updated_at: 'date',
    };
    let _logSortKey = null, _logSortDir = 'asc';

    // The user who last edited the bill — blank if the bill was never edited
    function icuLastEditor(r) {
        if (r.updated_at || (r.updated_by && r.updated_by !== r.created_by)) return r.updated_by || '';
        return '';
    }

    function icuSortValue(r, key) {
        const type = LOG_SORT_TYPES[key];
        const raw  = key === '_last_editor' ? icuLastEditor(r) : r[key];
        if (raw === null || raw === undefined || raw === '') return null;
        if (type === 'number') { const n = parseFloat(raw); return Number.isNaN(n) ? null : n; }
        if (type === 'date')   { const t = new Date(raw).getTime(); return Number.isNaN(t) ? null : t; }
        return String(raw).replace(/\s+/g, ' ').trim();
    }

    function icuApplyLogSort() {
        icuUpdateSortArrows();
        if (!_logSortKey) return;
        const key = _logSortKey, type = LOG_SORT_TYPES[key], dir = _logSortDir === 'asc' ? 1 : -1;
        _logFiltered.sort((a, b) => {
            const va = icuSortValue(a, key), vb = icuSortValue(b, key);
            if (va === null && vb === null) return 0;
            if (va === null) return 1;      // empties always last
            if (vb === null) return -1;
            let c;
            if (type === 'text') c = va.localeCompare(vb, 'ar', { numeric: true, sensitivity: 'base' });
            else c = va - vb;
            return c * dir;
        });
    }

    function icuUpdateSortArrows() {
        document.querySelectorAll('#icuBillsLogPanel .icu-sort-th').forEach(th => {
            const arrow = th.querySelector('.icu-sort-arrow');
            if (!arrow) return;
            const active = th.getAttribute('data-sort-key') === _logSortKey;
            arrow.textContent = active ? (_logSortDir === 'asc' ? '▲' : '▼') : '↕';
            arrow.className   = 'icu-sort-arrow ' + (active ? 'text-indigo-600' : 'text-gray-300');
            th.classList.toggle('bg-indigo-50', active);
        });
    }

    // Click-to-copy national ID button (same behaviour as the SMC submissions module)
    window.icuNidBtn = function (nid) {
        const v = String(nid == null ? '' : nid).trim();
        if (!v || v === '-') return '-';
        const safe = v.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return `<button type="button" onclick="event.stopPropagation(); icuCopyNid(this)" data-value="${safe}" title="نسخ الرقم القومي" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200"><i class="ri-file-copy-line"></i> ${safe}</button>`;
    };
    window.icuCopyNid = function (btn) {
        const value = (btn && btn.dataset && btn.dataset.value) || '';
        if (!value) return;
        const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };
        const fallback = () => {
            try {
                const ta = document.createElement('textarea');
                ta.value = value; ta.style.position = 'fixed'; ta.style.opacity = '0';
                document.body.appendChild(ta); ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                toast(ok ? 'تم نسخ الرقم القومي' : 'تعذر نسخ الرقم القومي', ok ? 'success' : 'error');
            } catch (e) { toast('تعذر نسخ الرقم القومي', 'error'); }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(value).then(() => toast('تم نسخ الرقم القومي', 'success')).catch(fallback);
        } else fallback();
    };

    window.icuSortLog = function (key) {
        if (_logSortKey === key) _logSortDir = (_logSortDir === 'asc') ? 'desc' : 'asc';
        else { _logSortKey = key; _logSortDir = 'asc'; }
        icuFilterLog();
    };

    /* ─── Summary stats for the currently filtered result set ──────────────────
       - total amount / bill count / unique-patient count always shown.
       - When the filter narrows results down to a single patient (by national
         ID), we additionally group their bills by (stay_from, stay_to) since
         that pair uniquely defines one ICU admission/"stay period". The vast
         majority of the time there's exactly one bill per period; on the rare
         occasion two bills were saved for the same period, they still count
         as ONE period (not two) so total-days doesn't get inflated — we just
         flag it in a small note so it's not silently swallowed.
    ──────────────────────────────────────────────────────────────────────── */
    function icuComputeLogSummary(allRows) {
        const rows = allRows.filter(r => !icuIsCont(r));            // continuation bills are a partial re-claim of an
        const contRows = allRows.filter(icuIsCont);                 // original bill: never added to totals / days
        const contTotal = contRows.reduce((s, r) => s + (parseFloat(r.grand_total) || 0), 0);
        const totalAmount = rows.reduce((s, r) => s + (parseFloat(r.grand_total) || 0), 0);
        const totalBills  = rows.length;

        const nidSet = new Set();
        allRows.forEach(r => {
            const nid = (r.patient_nid || '').trim();
            // Rows without a national id shouldn't collapse into one bucket —
            // treat each such row as its own "unknown" patient.
            nidSet.add(nid ? nid : ('__noid_' + r.id));
        });
        const uniquePatients = nidSet.size;

        let periodsCount = null, totalStayDays = null, duplicateBillsInSamePeriod = 0;
        if (uniquePatients === 1 && totalBills > 0) {
            const periodMap = new Map();
            rows.forEach(r => {
                const key = (r.stay_from || '?') + '__' + (r.stay_to || '?');
                const days = parseInt(r.stay_days) || 0;
                if (!periodMap.has(key)) {
                    periodMap.set(key, { days, billCount: 1 });
                } else {
                    const p = periodMap.get(key);
                    p.billCount++;
                    // Same period should carry the same day count; if it
                    // somehow differs across bills, keep the larger figure
                    // rather than double-counting by summing both.
                    p.days = Math.max(p.days, days);
                }
            });
            periodsCount  = periodMap.size;
            totalStayDays = 0;
            periodMap.forEach(p => {
                totalStayDays += p.days;
                if (p.billCount > 1) duplicateBillsInSamePeriod++;
            });
        }

        return { totalAmount, totalBills, uniquePatients, periodsCount, totalStayDays, duplicateBillsInSamePeriod, contCount: contRows.length, contTotal };
    }

    function icuRenderLogSummary() {
        const bar = document.getElementById('icuLogSummaryBar');
        if (!bar) return;
        if (!_logFiltered.length) { bar.classList.add('hidden'); return; }

        const s = icuComputeLogSummary(_logFiltered);
        bar.classList.remove('hidden');

        const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
        setTxt('icuSumBillCount',    s.totalBills.toLocaleString('ar-EG'));
        setTxt('icuSumPatientCount', s.uniquePatients.toLocaleString('ar-EG'));
        setTxt('icuSumTotalAmount',  s.totalAmount.toLocaleString('ar-EG', { maximumFractionDigits: 2 }));

        const singleBlock = document.getElementById('icuSumSinglePatientStats');
        if (singleBlock) {
            const ci = document.getElementById('icuSumContInfo');
            if (ci) {
                if (s.contCount) { ci.classList.remove('hidden'); ci.textContent = `فواتير استكمال: ${s.contCount.toLocaleString('ar-EG')} بقيمة ${s.contTotal.toLocaleString('ar-EG', { maximumFractionDigits: 2 })} ج.م (جزء من الأصلية — غير مضافة للإجمالي)`; }
                else ci.classList.add('hidden');
            }
            if (s.uniquePatients === 1 && s.periodsCount !== null) {
                singleBlock.classList.remove('hidden');
                setTxt('icuSumPeriodsCount', s.periodsCount.toLocaleString('ar-EG'));
                setTxt('icuSumTotalDays',    s.totalStayDays.toLocaleString('ar-EG') + ' يوم');

                const dupNote = document.getElementById('icuSumDuplicateNote');
                if (dupNote) {
                    if (s.duplicateBillsInSamePeriod > 0) {
                        dupNote.classList.remove('hidden');
                        setTxt('icuSumDuplicateText',
                            `تنبيه: يوجد ${s.duplicateBillsInSamePeriod} فترة إقامة لها أكثر من فاتورة واحدة بنفس تاريخ الدخول والخروج`);
                    } else {
                        dupNote.classList.add('hidden');
                    }
                }
            } else {
                singleBlock.classList.add('hidden');
            }
        }
    }

    function icuRenderLog() {
        const tbody = document.getElementById('icuBillsLogBody');
        if (!tbody) return;
        icuRenderLogSummary();
        const total = _logFiltered.length;
        const pages = Math.max(1, Math.ceil(total / LOG_PAGE_SIZE));
        _logPage    = Math.min(_logPage, pages);
        const start = (_logPage - 1) * LOG_PAGE_SIZE;
        const slice = _logFiltered.slice(start, start + LOG_PAGE_SIZE);

        if (!slice.length) {
            tbody.innerHTML = '<tr><td colspan="13" class="text-center py-10 text-gray-400 text-sm">لا توجد فواتير محفوظة</td></tr>';
            const pg = document.getElementById('icuLogPager');
            if (pg) pg.classList.add('hidden');
            return;
        }

        const isAdmin = icuIsAdmin();
        tbody.innerHTML = slice.map((r, idx) => {
            const editing  = (_editingBillId === r.id);
            const isCont   = icuIsCont(r);
            const rowBg    = editing ? 'bg-amber-50 border-r-4 border-amber-400' : (isCont ? 'bg-orange-50' : (idx%2===0?'bg-white':'bg-slate-50'));
            const numCell  = isCont ? `${r.bill_number||'-'}<div class="mt-1"><span class="bg-amber-100 text-amber-800 text-[10px] px-1.5 py-0.5 rounded">استكمال ${r.continuation_seq||''} ← ${r.parent_bill_number||''}</span></div>` : (r.bill_number||'-');
            const tfmt     = (parseFloat(r.grand_total)||0).toLocaleString('ar-EG');
            const saved    = r.created_at ? new Date(r.created_at).toLocaleDateString('ar-EG') : '-';
            const edited   = r.updated_at ? new Date(r.updated_at).toLocaleString('ar-EG') : '-';
            const sfrom    = r.stay_from  ? new Date(r.stay_from).toLocaleDateString('ar-EG')  : '-';
            const sto      = r.stay_to    ? new Date(r.stay_to).toLocaleDateString('ar-EG')    : '-';
            const editBtnCls = editing ? 'bg-amber-500 text-white' : 'bg-indigo-100 text-indigo-700 hover:bg-indigo-200';
            const viewBtn  = `<button onclick="icuViewBill('${r.id}')"
                class="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-700 hover:bg-emerald-200 text-xs font-medium transition flex items-center gap-1"
                title="عرض تفاصيل الفاتورة فقط (بدون تعديل)">
                <i class="ri-eye-line"></i> عرض</button>`;
            const editBtn  = `<button onclick="icuLoadBillForEdit('${r.id}')"
                class="px-2.5 py-1 rounded-lg text-xs font-medium transition flex items-center gap-1 ${editBtnCls}"
                title="${editing?'إلغاء التعديل':'تحميل للتعديل'}">
                <i class="${editing?'ri-close-line':'ri-edit-line'}"></i>${editing?'إلغاء':'تعديل'}</button>`;
            const safeBN   = (r.bill_number  ||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'");
            const safePT   = (r.patient_name ||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'");
            const contBtn  = !isCont ? `<button onclick="icuStartContinuation('${r.id}')"
                class="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800 hover:bg-amber-200 text-xs font-medium transition flex items-center gap-1"
                title="إنشاء فاتورة استكمال لهذه الفاتورة"><i class="ri-add-circle-line"></i> استكمال</button>` : '';
            const delBtn   = isAdmin
                ? `<button onclick="icuRequestDelete('${r.id}','${safeBN}','${safePT}')"
                    class="px-2.5 py-1 rounded-lg bg-red-100 text-red-600 text-xs font-medium hover:bg-red-200 transition flex items-center gap-1">
                    <i class="ri-delete-bin-line"></i> حذف</button>` : '';
            return `<tr class="${rowBg} border-b border-gray-100 hover:bg-blue-50 transition text-sm">
                <td class="px-4 py-3 font-mono text-indigo-700 font-semibold">${numCell}</td>
                <td class="px-4 py-3 font-medium">${r.patient_name||'-'}</td>
                <td class="px-4 py-3 text-gray-500 text-xs">${icuNidBtn(r.patient_nid)}</td>
                <td class="px-4 py-3 text-gray-600">${sfrom}</td>
                <td class="px-4 py-3 text-gray-600">${sto}</td>
                <td class="px-4 py-3 text-center font-semibold text-blue-700">${r.stay_days??'-'}</td>
                <td class="px-4 py-3 font-bold text-emerald-700">${tfmt}</td>
                <td class="px-4 py-3 text-xs"><span class="${r.financial_state ? 'bg-indigo-50 text-indigo-700' : 'bg-red-50 text-red-500'} px-2 py-0.5 rounded">${r.financial_state||'غير محدد'}</span></td>
                <td class="px-4 py-3 text-gray-500 text-xs">${saved}</td>
                <td class="px-4 py-3 text-gray-700 text-xs font-medium">${r.created_by||'-'}</td>
                <td class="px-4 py-3 text-gray-500 text-xs">${icuLastEditor(r)||'-'}</td>
                <td class="px-4 py-3 text-gray-500 text-xs">${edited}</td>
                <td class="px-4 py-3"><div class="flex gap-2 items-center justify-center">${viewBtn}${editBtn}${contBtn}${delBtn}</div></td>
            </tr>`;
        }).join('');

        const pager = document.getElementById('icuLogPager');
        const cEl   = document.getElementById('icuLogCount');
        const pLbl  = document.getElementById('icuLogPageLabel');
        const prevB = document.getElementById('icuLogPrev');
        const nextB = document.getElementById('icuLogNext');
        if (pager) {
            pager.classList.remove('hidden');
            if (cEl)  cEl.textContent  = 'إجمالي السجلات: ' + total;
            if (pLbl) pLbl.textContent = 'صفحة ' + _logPage + ' / ' + pages;
            if (prevB) prevB.disabled  = (_logPage <= 1);
            if (nextB) nextB.disabled  = (_logPage >= pages);
        }
    }

    window.icuLogPage = function (delta) {
        const pages = Math.ceil(_logFiltered.length / LOG_PAGE_SIZE);
        _logPage    = Math.max(1, Math.min(pages, _logPage + delta));
        icuRenderLog();
    };

    /* ─── Excel export (exports exactly what icuFilterLog currently shows) ─── */
    function _ensureXLSXLoaded() {
        if (window.XLSX) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const existing = document.getElementById('xlsxCdnScript');
            if (existing) { existing.addEventListener('load', resolve); existing.addEventListener('error', reject); return; }
            const s = document.createElement('script');
            s.id  = 'xlsxCdnScript';
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
            s.onload  = resolve;
            s.onerror = () => reject(new Error('فشل تحميل مكتبة Excel'));
            document.head.appendChild(s);
        });
    }

    function icuCountBillItems(r) {
        let n = 0;
        if (r.stay_days && !icuIsCont(r)) n++;
        n += Object.keys(r.checked_services || {}).length;
        n += (r.custom_services || []).filter(c => c && c.name).length;
        return n;
    }

    // Rebuilds a clean {name, qty, unitPrice, total} breakdown per bill from the
    // saved checked_services + custom_services, using the SERVICES catalogue for
    // rates/types (rather than re-parsing the human-readable service labels).
    function icuBuildItemBreakdown(r) {
        const items = [];
        if (r.stay_days && !icuIsCont(r)) {
            const _sr = (r.unit_prices && r.unit_prices.stay != null) ? Number(r.unit_prices.stay) : 390;
            items.push({ name: 'الإقامة', qty: r.stay_days, unitPrice: _sr, total: r.stay_days * _sr });
        }
        const cs = r.checked_services || {};
        Object.keys(cs).forEach(sid => {
            const svc = SERVICES.find(s => s.id === sid);
            if (!svc) return;
            const data = cs[sid] || {};
            const ur = (r.unit_prices && r.unit_prices[sid] != null) ? Number(r.unit_prices[sid]) : svc.rate;
            if (svc.type === 'free') {
                items.push({ name: svc.name, qty: 1, unitPrice: data.value || 0, total: data.value || 0 });
            } else if (svc.type === 'per_day' && svc.customDays) {
                const qty = ur > 0 ? Math.round((data.value || 0) / ur) : 0;
                items.push({ name: svc.name, qty, unitPrice: ur, total: data.value || 0 });
            } else if (svc.type === 'per_day') {
                items.push({ name: svc.name, qty: r.stay_days || 0, unitPrice: ur, total: data.value || 0 });
            } else if (svc.type === 'per_sess') {
                items.push({ name: svc.name, qty: data.sessions || 0, unitPrice: ur, total: data.value || 0 });
            }
        });
        (r.custom_services || []).forEach(c => {
            if (!c || !c.name) return;
            items.push({ name: c.name, qty: 1, unitPrice: c.value || 0, total: c.value || 0 });
        });
        return items;
    }

    window.icuExportBillsExcel = async function () {
        if (!_logFiltered.length) {
            if (window.showToast) window.showToast('⚠️ لا توجد بيانات لتصديرها — عدّل الفلتر أو اضغط بحث أولاً', 'warning');
            return;
        }
        try {
            await _ensureXLSXLoaded();

            const mainRows = _logFiltered.filter(r => !icuIsCont(r));
            const contRows = _logFiltered.filter(icuIsCont);
            const summaryRows = mainRows.map(r => ({
                'رقم الفاتورة':       r.bill_number || '',
                'رقم الملف':         r.patient_file || '',
                'الرقم القومي':      r.patient_nid || '',
                'اسم المريض':        r.patient_name || '',
                'عدد الأصناف':       icuCountBillItems(r),
                'من تاريخ':          r.stay_from || '',
                'إلى تاريخ':         r.stay_to || '',
                'عدد أيام الإقامة':  r.stay_days || 0,
                'الإجمالي (ج.م)':    parseFloat(r.grand_total) || 0,
                'تاريخ الحفظ':       r.created_at ? new Date(r.created_at).toLocaleString('ar-EG') : '',
                'الحالة المالية':    r.financial_state || '',
                'حُفظت بواسطة':      r.created_by || '',
                'آخر تعديل بواسطة':  icuLastEditor(r),
                'تاريخ آخر تعديل':   r.updated_at ? new Date(r.updated_at).toLocaleString('ar-EG') : '',
            }));

            const detailRows = [];
            mainRows.forEach(r => {
                icuBuildItemBreakdown(r).forEach(item => {
                    detailRows.push({
                        'رقم الفاتورة':       r.bill_number || '',
                        'اسم المريض':         r.patient_name || '',
                        'اسم الخدمة / الصنف': item.name,
                        'الكمية':             item.qty,
                        'سعر الوحدة (ج.م)':   item.unitPrice,
                        'الإجمالي (ج.م)':     item.total,
                    });
                });
            });

            const wb  = XLSX.utils.book_new();
            const ws1 = XLSX.utils.json_to_sheet(summaryRows);
            const ws2 = XLSX.utils.json_to_sheet(detailRows);
            XLSX.utils.book_append_sheet(wb, ws1, 'البيانات العامة');
            XLSX.utils.book_append_sheet(wb, ws2, 'تفصيل الأصناف');
            if (contRows.length) {   // continuation bills are kept OUT of the main sheets / totals
                const cRows = contRows.map(r => { const i = r.continuation_info || {}; return {
                    'رقم فاتورة الاستكمال': r.bill_number || '', 'الفاتورة الأصلية': r.parent_bill_number || '',
                    'رقم الملف': r.patient_file || '', 'الرقم القومي': r.patient_nid || '', 'اسم المريض': r.patient_name || '',
                    'من تاريخ': r.stay_from || '', 'إلى تاريخ': r.stay_to || '',
                    'إجمالي الفاتورة الأصلية': i.parent_total || '', 'الصادر بقرارات سابقة': i.covered_value || '',
                    'قيمة الاستكمال (ج.م)': parseFloat(r.grand_total) || 0, 'الحالة المالية': r.financial_state || '',
                    'تاريخ الحفظ': r.created_at ? new Date(r.created_at).toLocaleString('ar-EG') : '', 'حُفظت بواسطة': r.created_by || '' }; });
                const cDet = [];
                contRows.forEach(r => icuBuildItemBreakdown(r).forEach(it => cDet.push({ 'رقم فاتورة الاستكمال': r.bill_number || '', 'اسم المريض': r.patient_name || '', 'اسم الصنف': it.name, 'الإجمالي (ج.م)': it.total })));
                XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cRows), 'فواتير الاستكمال');
                XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cDet), 'تفصيل الاستكمال');
            }

            // Third sheet: documents exactly which filters / sort produced this file
            const gv  = id => ((document.getElementById(id) || {}).value || '');
            const gt  = id => { const e = document.getElementById(id); return (e && e.selectedOptions && e.selectedOptions[0] && e.value) ? e.selectedOptions[0].textContent : ''; };
            const sortLabel = _logSortKey
                ? ((document.querySelector(`#icuBillsLogPanel .icu-sort-th[data-sort-key="${_logSortKey}"]`) || {}).textContent || _logSortKey).replace(/[▲▼↕]/g, '').trim() +
                  (_logSortDir === 'asc' ? ' (تصاعدي)' : ' (تنازلي)')
                : 'الأحدث حفظاً (الافتراضي)';
            const info = [
                { 'البند': 'عدد الفواتير الأصلية المصدّرة',  'القيمة': mainRows.length },
                { 'البند': 'عدد فواتير الاستكمال (في أوراق منفصلة)',  'القيمة': contRows.length },
                { 'البند': 'إجمالي المبلغ (ج.م)',     'القيمة': mainRows.reduce((s, r) => s + (parseFloat(r.grand_total) || 0), 0) },
                { 'البند': 'بحث نصي',                'القيمة': gv('icuLogSearch') || 'بدون' },
                { 'البند': 'المستخدم',                'القيمة': gt('icuLogUserFilter') || 'الكل' },
                { 'البند': 'الحالة المالية',           'القيمة': gt('icuFltFin') || 'الكل' },
                { 'البند': 'تاريخ الدخول من - إلى',    'القيمة': (gv('icuFltFromA') || gv('icuFltFromB')) ? `${gv('icuFltFromA') || '…'}  →  ${gv('icuFltFromB') || '…'}` : 'بدون' },
                { 'البند': 'تاريخ الخروج من - إلى',    'القيمة': (gv('icuFltToA') || gv('icuFltToB')) ? `${gv('icuFltToA') || '…'}  →  ${gv('icuFltToB') || '…'}` : 'بدون' },
                { 'البند': 'الترتيب',                 'القيمة': sortLabel },
            ];
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(info), 'الفلاتر المطبقة');
            const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
            XLSX.writeFile(wb, `فواتير_العناية_المركزة_${stamp}.xlsx`);
            if (window.showToast) window.showToast('✅ تم تصدير ' + _logFiltered.length + ' فاتورة إلى Excel', 'success');
        } catch (err) {
            console.error('ICU excel export error:', err);
            if (window.showToast) window.showToast('❌ فشل التصدير: ' + err.message, 'error');
        }
    };

    /* ─── View-only popup for a saved bill (nothing here can change data) ─────── */
    const _vEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

    window.icuCloseViewBill = function () {
        const m = document.getElementById('icuViewBillModal');
        if (m) m.remove();
        document.removeEventListener('keydown', _icuViewEsc);
    };
    function _icuViewEsc(e) { if (e.key === 'Escape') window.icuCloseViewBill(); }

    window.icuViewBill = function (id) {
        const row = _logAllRows.find(r => r.id === id);
        if (!row) return;
        window.icuCloseViewBill();

        const d  = v => v ? new Date(v).toLocaleDateString('ar-EG') : '-';
        const dt = v => v ? new Date(v).toLocaleString('ar-EG') : '-';
        const money = v => (parseFloat(v) || 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 }) + ' ج.م';
        const lines = Array.isArray(row.services) ? row.services : [];
        const itemsHtml = lines.length
            ? lines.map((l, i) => `<tr class="${i % 2 ? 'bg-slate-50' : 'bg-white'} border-b border-gray-100">
                    <td class="px-3 py-2 text-gray-400 text-xs w-10">${i + 1}</td>
                    <td class="px-3 py-2">${_vEsc(l.name)}</td>
                    <td class="px-3 py-2 font-semibold text-emerald-700 whitespace-nowrap">${money(l.value)}</td>
                </tr>`).join('')
            : '<tr><td colspan="3" class="px-3 py-6 text-center text-gray-400">لا توجد بنود محفوظة</td></tr>';
        const lastEditor = icuLastEditor(row);
        const field = (label, value) => `<div class="bg-slate-50 rounded-lg px-3 py-2">
                <div class="text-[11px] text-gray-500 mb-0.5">${label}</div>
                <div class="text-sm font-medium text-gray-800 break-words">${value || '-'}</div></div>`;

        const wrap = document.createElement('div');
        wrap.id = 'icuViewBillModal';
        wrap.className = 'fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-3';
        wrap.setAttribute('dir', 'rtl');
        wrap.onclick = e => { if (e.target === wrap) window.icuCloseViewBill(); };
        wrap.innerHTML = `
            <div class="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden">
                <div class="flex items-center justify-between px-5 py-3 bg-emerald-600 text-white">
                    <div class="font-bold flex items-center gap-2"><i class="ri-eye-line"></i> عرض الفاتورة (للقراءة فقط) — ${_vEsc(row.bill_number || '-')}</div>
                    <button onclick="icuCloseViewBill()" class="text-white/90 hover:text-white text-xl leading-none" title="إغلاق">✕</button>
                </div>
                <div class="p-5 overflow-y-auto space-y-4">
                    <div class="grid grid-cols-2 md:grid-cols-3 gap-2">
                        ${field('المريض', _vEsc(row.patient_name))}
                        ${field('الرقم القومي', icuNidBtn(row.patient_nid))}
                        ${field('رقم الملف', _vEsc(row.patient_file))}
                        ${field('الحالة المالية (للفاتورة)', _vEsc(row.financial_state) || '<span class="text-red-500">غير محدد</span>')}
                        ${field('تاريخ الدخول', d(row.stay_from))}
                        ${field('تاريخ الخروج', d(row.stay_to))}
                        ${field('عدد الأيام', _vEsc(row.stay_days ?? '-'))}
                        ${field('تاريخ الفاتورة', d(row.bill_date))}
                        ${icuIsCont(row) ? field('نوع الفاتورة', 'فاتورة استكمال رقم ' + _vEsc(row.continuation_seq || '')) + field('الفاتورة الأصلية', _vEsc(row.parent_bill_number)) + field('الصادر بقرارات سابقة', money((row.continuation_info || {}).covered_value)) : ''}
                        ${field('تاريخ الحفظ', dt(row.created_at))}
                        ${field('حُفظت بواسطة', _vEsc(row.created_by))}
                        ${field('آخر تعديل بواسطة', _vEsc(lastEditor))}
                        ${field('تاريخ آخر تعديل', row.updated_at ? dt(row.updated_at) : '-')}
                    </div>
                    <div class="border rounded-xl overflow-hidden">
                        <table class="w-full text-sm"><thead><tr class="bg-slate-100 text-slate-600 text-xs">
                            <th class="px-3 py-2 text-right">#</th><th class="px-3 py-2 text-right">البند</th><th class="px-3 py-2 text-right">القيمة</th>
                        </tr></thead><tbody>${itemsHtml}</tbody></table>
                    </div>
                    <div class="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">
                        <span class="font-semibold text-emerald-800">الإجمالي</span>
                        <span class="text-xl font-bold text-emerald-700">${money(row.grand_total)}</span>
                    </div>
                </div>
                <div class="px-5 py-3 border-t bg-slate-50 flex justify-end">
                    <button onclick="icuCloseViewBill()" class="px-4 py-2 rounded-lg bg-gray-200 hover:bg-gray-300 text-sm font-medium">إغلاق</button>
                </div>
            </div>`;
        document.body.appendChild(wrap);
        document.addEventListener('keydown', _icuViewEsc);
    };

    window.icuLoadBillForEdit = function (id) {
        let row = null;
        for (let i = 0; i < _logAllRows.length; i++) { if (_logAllRows[i].id === id) { row = _logAllRows[i]; break; } }
        if (!row) return;
        if (icuIsCont(row)) { icuLoadContForEdit(row); return; }
        if (_contMode) icuExitContMode();
        if (_editingBillId === id) {
            _editingBillId = null; icuRenderLog();
            const sb = document.getElementById('icuSaveBtn');
            if (sb) sb.innerHTML = '<i class="ri-save-line"></i> حفظ السجل';
            if (window.showToast) window.showToast('تم إلغاء وضع التعديل', 'info');
            return;
        }
        _editingBillId = id;
        const setTxt = (eid, v) => { const e = document.getElementById(eid); if (e) e.textContent = v||'-'; };
        const setVal = (eid, v) => { const e = document.getElementById(eid); if (e) e.value = v||''; };
        const ps = document.getElementById('icuPatientSearch'); if (ps) ps.value = row.patient_name||'';
        setTxt('icuPtName', row.patient_name); setTxt('icuPtNid', row.patient_nid);
        setTxt('icuPtFile', row.patient_file); setTxt('icuPtFinState', row.financial_state);
        // Restore the category dropdown by id (older bills fall back to the saved name)
        icuSetFinCategory(row.financial_category_id, row.financial_state);
        icuApplyPricingMode();
        if (icuIsFreePricing()) {   // restore the typed prices (older bills fall back to the standard list)
            const up = row.unit_prices || {};
            const se = document.getElementById('icuStayRate'); if (se) se.value = (up.stay != null ? up.stay : STAY_RATE_DEFAULT);
            SERVICES.forEach(s => { if (s.rate != null) { const re = document.getElementById('rate_' + s.id); if (re) re.value = (up[s.id] != null ? up[s.id] : s.rate); } });
        }
        const pi = document.getElementById('icuPatientInfo'); if (pi) pi.classList.remove('hidden');
        setVal('icuBillNumber', row.bill_number); setVal('icuBillDate', row.bill_date);
        setVal('icuStayFrom',   row.stay_from);   setVal('icuStayTo',   row.stay_to);
        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk  = document.getElementById('chk_'+s.id), inp  = document.getElementById('inp_'+s.id),
                  val  = document.getElementById('val_'+s.id), calc = document.getElementById('val_'+s.id+'_calc'),
                  sess = document.getElementById('sess_'+s.id);
            if (chk)  chk.checked = false;
            if (inp)  inp.classList.add('hidden');
            if (val)  val.value = '';
            if (calc) calc.textContent = '0 ج.م';
            if (sess) sess.value = '';
        });
        if (row.stay_from && row.stay_to) icuCalcDays();
        const cs = row.checked_services || {};
        Object.keys(cs).forEach(sid => {
            const data = cs[sid];
            const chk  = document.getElementById('chk_'+sid), inp  = document.getElementById('inp_'+sid),
                  val  = document.getElementById('val_'+sid), sess = document.getElementById('sess_'+sid);
            let svc = null; for (let i=0;i<SERVICES.length;i++) if (SERVICES[i].id===sid){svc=SERVICES[i];break;}
            if (!chk) return;
            chk.checked = true;
            if (inp) inp.classList.remove('hidden');
            if (svc && svc.type==='free' && val) val.value = data.value||'';
            if (svc && svc.type==='per_sess' && sess) { sess.value = data.sessions||''; icuCalcSessions(sid, svc.rate); }
            // s16/s17/s33/s34/s35: restore their custom day count (back-calculate from
            // stored total value) AND recompute val_/val_calc immediately — previously
            // the days input was restored but the underlying value was left at 0 until
            // the user manually unchecked/rechecked the item. That was the root cause
            // of items showing as checked with a ZERO value after loading a bill for edit.
            if (svc && svc.customDays) {
                const daysEl = document.getElementById('days_'+sid);
                const storedVal = parseFloat(data.value) || 0;
                const _ur = unitRate(svc); const restoredDays = _ur > 0 ? Math.round(storedVal / _ur) : 0;
                if (daysEl) daysEl.value = restoredDays || '';
                icuCalcCustomDays(sid, svc.rate);
            }
            // Plain per_day items (e.g. أكسجين/جهاز مونيتور/مضخة محاليل) aren't touched
            // by any branch above. Force the same recalculation here too so nothing is
            // left at a stale/zero value regardless of call order relative to icuCalcDays().
            if (svc && svc.type === 'per_day' && !svc.customDays) {
                const daysCount = parseInt(document.getElementById('icuDaysCount')?.textContent) || 0;
                const calc = document.getElementById('val_'+sid+'_calc');
                const total = daysCount * unitRate(svc);
                if (val)  val.value = total;
                if (calc) calc.textContent = total.toLocaleString() + ' ج.م';
            }
            icuUpdateRowStyle(sid);
        });
        customServices = [];
        const ctr = document.getElementById('icuCustomServices');
        if (ctr) ctr.innerHTML = '';
        (row.custom_services||[]).forEach(item => {
            if (!item || !item.name) return;
            const idx = customServices.length;
            customServices.push({ name: item.name, value: item.value||0 });
            const rowEl = document.createElement('div');
            rowEl.id = 'customRow_'+idx; rowEl.className = 'flex gap-2 items-center';
            rowEl.innerHTML = `<input type="text" placeholder="اسم الخدمة" value="${escQ(item.name)}" class="flex-1 p-2 border rounded-lg text-sm" oninput="icuUpdateCustom(${idx},'name',this.value)">
                <input type="number" min="0" step="0.01" placeholder="القيمة (ج.م)" value="${item.value||0}" class="w-28 p-2 border rounded-lg text-sm" oninput="icuUpdateCustom(${idx},'value',this.value)">
                <button onclick="icuRemoveCustom(${idx})" class="text-red-400 hover:text-red-600 text-lg leading-none">✕</button>`;
            if (ctr) ctr.appendChild(rowEl);
        });
        icuUpdateTotals(); icuRenderPreview(); icuRenderLog();
        const sb = document.getElementById('icuSaveBtn');
        if (sb) sb.innerHTML = '<i class="ri-save-line"></i> حفظ التعديلات';
        const sec = document.getElementById('icuBillSection');
        if (sec) sec.scrollIntoView({ behavior:'smooth', block:'start' });
        if (window.showToast) window.showToast('📝 تم تحميل فاتورة '+(row.bill_number||'')+' للتعديل', 'info');
    };

    window.icuRequestDelete = function (id, billNum, patientName) {
        if (!icuIsAdmin()) { if (window.showToast) window.showToast('❌ صلاحية الحذف للمدير فقط', 'error'); return; }
        { const r0 = _logAllRows.find(r => r.id === id);
          if (r0 && !icuIsCont(r0)) { const k = _logAllRows.filter(r => r.parent_bill_id === id).length;
            if (k && !window.confirm(`⚠️ لهذه الفاتورة ${k} فاتورة استكمال مرتبطة بها. حذفها سيُفقد فواتير الاستكمال مرجعها. هل تريد المتابعة؟`)) return; } }
        _pendingDeleteId = id;
        const msg = document.getElementById('icuDeleteMsg');
        if (msg) msg.textContent = `هل أنت متأكد من حذف فاتورة رقم "${billNum}" للمريض "${patientName}"؟ لا يمكن التراجع عن هذا الإجراء.`;
        const selEl = document.getElementById('icuDeleteReasonSelect');
        if (selEl) selEl.value = '';
        const txtEl = document.getElementById('icuDeleteReasonText');
        if (txtEl) txtEl.value = '';
        const modal = document.getElementById('icuDeleteModal');
        if (modal) modal.classList.remove('hidden');
    };

    // Picking a canned reason fills the textarea (still editable); picking
    // "سبب آخر" just clears it so the admin can type their own from scratch.
    window.icuHandleReasonSelect = function () {
        const sel = document.getElementById('icuDeleteReasonSelect');
        const txt = document.getElementById('icuDeleteReasonText');
        if (!sel || !txt) return;
        txt.value = (sel.value && sel.value !== '__other__') ? sel.value : '';
    };

    window.icuCloseDeleteModal = function () {
        _pendingDeleteId = null;
        const modal = document.getElementById('icuDeleteModal');
        if (modal) modal.classList.add('hidden');
    };

    window.icuConfirmDelete = async function () {
        if (!_pendingDeleteId || !icuIsAdmin()) { icuCloseDeleteModal(); return; }

        // Reason is mandatory — validate BEFORE closing the modal so the admin
        // can fill it in without having to reopen the delete flow.
        const reasonEl = document.getElementById('icuDeleteReasonText');
        const reason   = (reasonEl?.value || '').trim();
        if (!reason) {
            if (window.showToast) window.showToast('⚠️ يرجى إدخال سبب الحذف قبل التأكيد', 'warning');
            return;
        }

        const idToDelete = _pendingDeleteId;
        // Grab the full row now, before closing the modal clears any state.
        let row = null;
        for (let i = 0; i < _logAllRows.length; i++) { if (_logAllRows[i].id === idToDelete) { row = _logAllRows[i]; break; } }
        icuCloseDeleteModal();
        try {
            const headers  = window.getHeaders ? window.getHeaders() : {};
            const u        = window.currentUser || window.user;
            const deleterId = (window.currentUser && window.currentUser.user && window.currentUser.user.id) || null;
            const deleterName = window.currentUserProfile?.full_name
                         || window.currentUser?.user?.email?.split('@')[0]
                         || (u && (u.name || u.email || u.username))
                         || 'غير معروف';

            // ── Step 1: archive a full snapshot BEFORE deleting the live row.
            //    Only proceed to delete if the archive insert succeeds, so a
            //    failed archive never leaves an un-logged deletion. ─────────
            if (row) {
                const archiveHeaders = Object.assign({}, headers, { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' });
                const archiveRow = {
                    original_id:      row.id,
                    bill_snapshot:    row,
                    bill_number:      row.bill_number || null,
                    patient_name:     row.patient_name || null,
                    patient_nid:      row.patient_nid || null,
                    grand_total:      row.grand_total || null,
                    deleted_by:       deleterId,
                    deleted_by_name:  deleterName,
                    deletion_reason:  reason,
                    deleted_at:       new Date().toISOString(),
                };
                const archiveRes = await fetch(SUPABASE_URL + '/rest/v1/icu_bills_deleted', {
                    method: 'POST', headers: archiveHeaders, body: JSON.stringify(archiveRow)
                });
                if (!archiveRes.ok) throw new Error('تعذر أرشفة الفاتورة قبل الحذف (HTTP ' + archiveRes.status + ')');
            }

            // ── Step 2: only now delete the live row ────────────────────────
            const res = await fetch(SUPABASE_URL + '/rest/v1/icu_bills?id=eq.' + idToDelete, { method:'DELETE', headers });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            if (_editingBillId === idToDelete) {
                _editingBillId = null;
                const sb = document.getElementById('icuSaveBtn');
                if (sb) sb.innerHTML = '<i class="ri-save-line"></i> حفظ السجل';
            }
            if (window.showToast) window.showToast('🗑️ تم حذف الفاتورة وحفظ نسخة منها في سجل الحذف', 'success');
            await icuLoadBillsLog();
        } catch (err) {
            console.error('ICU delete error:', err);
            if (window.showToast) window.showToast('❌ فشل الحذف — لم يتم الحذف حفاظاً على السجل: ' + err.message, 'error');
        }
    };

    /* ═══════════════════════════════════════════════════════════════════════
       FREE PRICING — financial categories other than the two standard ones
       (ids in FIXED_PRICE_CATEGORY_IDS keep the built-in prices; every other
       category, e.g. 2 الاقتصادي and 6 التأمين الصحي الشامل, is typed by hand)
    ═══════════════════════════════════════════════════════════════════════ */
    const _el    = id => document.getElementById(id);
    const _r2    = v => Math.round((parseFloat(v) || 0) * 100) / 100;
    const _money = v => (parseFloat(v) || 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 });
    const _toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); };

    function icuIsFreePricing() {
        if (_contMode) return false;
        const id = icuGetFinSelection().id;
        return id !== null && id !== undefined && !FIXED_PRICE_CATEGORY_IDS.includes(id);
    }
    function stayRate() {
        if (!icuIsFreePricing()) return STAY_RATE_DEFAULT;
        return parseFloat(_el('icuStayRate')?.value) || 0;
    }
    function unitRate(svc) {
        if (!icuIsFreePricing()) return svc.rate;
        return parseFloat(_el('rate_' + svc.id)?.value) || 0;
    }
    // price cell used inside the service rows: plain number (fixed) or an input (free)
    function rateCell(svc) {
        return `<span class="icu-fixed-only">${svc.rate}</span>` +
            `<input type="number" id="rate_${svc.id}" min="0" step="0.01" value="${svc.rate}" ` +
            `title="سعر الوحدة — يُكتب يدوياً لهذه الفئة المالية" ` +
            `class="icu-free-only w-16 p-1 border border-amber-400 rounded text-sm text-left bg-amber-50" ` +
            `oninput="icuRateChanged()">`;
    }
    window.icuRateChanged = function () { icuRecalcAll(); };

    function icuRecalcAll() {
        icuCalcDays();
        SERVICES.filter(s => s.customDays).forEach(s => icuCalcCustomDays(s.id, s.rate));
        SERVICES.filter(s => s.type === 'per_sess').forEach(s => icuCalcSessions(s.id, s.rate));
        icuUpdateTotals(); icuRenderPreview();
    }

    // Called whenever the financial category changes / a bill is loaded / the form is reset
    window.icuApplyPricingMode = function () {
        const sec = _el('icuBillSection');
        if (!sec) return;
        const free = icuIsFreePricing();
        const was  = sec.classList.contains('icu-free');
        sec.classList.toggle('icu-free', free);
        const wrap = _el('icuStayRateWrap'), note = _el('icuPricingNote');
        if (wrap) wrap.classList.toggle('hidden', !free);
        if (note) note.classList.toggle('hidden', !free);
        if (was !== free) {
            // switching between fixed <-> free: stay price starts blank (must be written), unit prices go back to the list
            const si = _el('icuStayRate'); if (si) si.value = '';
            SERVICES.forEach(s => { if (s.rate != null) { const r = _el('rate_' + s.id); if (r) r.value = s.rate; } });
        }
        icuRecalcAll();
    };

    // Prices actually used by this bill (stored with the bill so it can be re-opened / exported exactly)
    function icuCollectUnitPrices() {
        if (!icuIsFreePricing()) return null;
        const up = { stay: stayRate() };
        SERVICES.forEach(s => {
            if (s.rate == null || s.type === 'stay') return;
            const chk = _el('chk_' + s.id);
            if (chk && chk.checked) up[s.id] = unitRate(s);
        });
        return up;
    }
    function icuExtraCols() {
        return { bill_type: 'main', pricing_mode: icuIsFreePricing() ? 'free' : 'fixed', unit_prices: icuCollectUnitPrices() };
    }

    /* ═══════════════════════════════════════════════════════════════════════
       CONTINUATION (استكمال) BILLS
       A decree was issued for LESS than the whole ICU bill. The continuation bill claims
       the remaining value, taken from the ORIGINAL bill's own items in this priority:
         الأدوية ← المستلزمات والغيارات ← الأشعة ← التحاليل ← بنك الدم
       It never contains the stay value nor anything calculated on the stay period
       (إشراف طبي / خدمات تمريضية / أجهزة وأكسجين بالأيام).
       Stored in icu_bills with bill_type='continuation' + parent_bill_id, so the audit
       module can leave it out of its extraction.
    ═══════════════════════════════════════════════════════════════════════ */
    const icuIsCont = r => !!r && r.bill_type === 'continuation';

    function contAvailFor(parent, others) {
        const pcs = parent.checked_services || {};
        const used = {};
        others.forEach(c => {
            const cs = c.checked_services || {};
            Object.keys(cs).forEach(k => { used[k] = (used[k] || 0) + (parseFloat(cs[k] && cs[k].value) || 0); });
        });
        const items = [];
        CONT_GROUPS.forEach((g, gi) => g.ids.forEach(sid => {
            const svc = SERVICES.find(s => s.id === sid);
            const pv  = parseFloat(pcs[sid] && pcs[sid].value) || 0;
            if (!svc || pv <= 0) return;
            items.push({ sid, name: svc.name, group: g.key, groupName: g.name, groupNo: gi + 1,
                         parentValue: pv, avail: _r2(Math.max(0, pv - (used[sid] || 0))), claim: 0 });
        }));
        return items;
    }

    function icuContAllocate() {
        const c = _contMode; if (!c) return;
        let left = c.covered > 0 ? Math.max(0, _r2(c.parentTotal - c.covered)) : 0;
        c.items.forEach(it => { const take = _r2(Math.min(it.avail, left)); it.claim = take; left = _r2(left - take); });
    }
    function contLines() {
        return _contMode ? _contMode.items.filter(i => i.claim > 0).map(i => ({ name: i.name, value: _r2(i.claim) })) : [];
    }
    function contNumbers() {
        const c = _contMode;
        const remaining = Math.max(0, _r2(c.parentTotal - c.covered));
        const requested = _r2(c.items.reduce((s, i) => s + (i.claim || 0), 0));
        return { remaining, requested, shortfall: _r2(Math.max(0, remaining - requested)) };
    }

    // '' = valid, otherwise the Arabic message to show
    function icuContValidate() {
        const c = _contMode; if (!c) return '';
        const n = contNumbers();
        if (!(c.covered > 0)) return 'أدخل «إجمالي ما صدر به قرارات سابقة» أولاً.';
        if (c.covered >= c.parentTotal) return 'القرارات الصادرة تغطي كامل الفاتورة الأصلية — لا يوجد متبقٍ للاستكمال.';
        const over = c.items.find(i => i.claim > i.avail + 0.005);
        if (over) return `البند «${over.name}»: القيمة المطلوبة (${_money(over.claim)}) أكبر من المتاح في الفاتورة الأصلية (${_money(over.avail)}).`;
        if (n.requested <= 0) return 'لا توجد قيمة مطلوبة في أي بند.';
        if (n.requested > n.remaining + 0.005) return `إجمالي المطلوب (${_money(n.requested)}) أكبر من المتبقي (${_money(n.remaining)}).`;
        return '';
    }

    function icuSetContUI(on) {
        ['icuPatientSearchBlock', 'icuStayBlock', 'icuServicesBlock', 'icuCustomBlock']
            .forEach(id => { const e = _el(id); if (e) e.classList.toggle('hidden', on); });
        ['icuContPanel', 'icuContBanner'].forEach(id => { const e = _el(id); if (e) e.classList.toggle('hidden', !on); });
        const sel = _el('icuFinStateOverride'); if (sel) sel.disabled = on;
        const sb = _el('icuSaveBtn');
        if (sb) sb.innerHTML = on ? '<i class="ri-save-line"></i> حفظ فاتورة الاستكمال' : '<i class="ri-save-line"></i> حفظ السجل';
    }

    function icuExitContMode() {
        _contMode = null;
        icuSetContUI(false);
        icuApplyPricingMode();
    }

    async function icuFetchContOf(parentId) {
        const headers = window.getHeaders ? window.getHeaders() : {};
        const res = await fetch(`${SUPABASE_URL}/rest/v1/icu_bills?select=id,bill_number,checked_services,grand_total,continuation_seq` +
            `&parent_bill_id=eq.${encodeURIComponent(parentId)}&bill_type=eq.continuation&order=continuation_seq.asc`, { headers });
        if (!res.ok) throw new Error('تعذر قراءة فواتير الاستكمال (HTTP ' + res.status + ') — تأكد من تنفيذ ملف SQL الخاص بالأعمدة الجديدة');
        return res.json();
    }

    async function icuEnterContMode(parent, editRow) {
        let all;
        try { all = await icuFetchContOf(parent.id); }
        catch (e) { _toast('❌ ' + e.message, 'error'); return false; }
        const others = editRow ? all.filter(o => o.id !== editRow.id) : all;
        const seq    = editRow ? (editRow.continuation_seq || 1) : (all.reduce((m, o) => Math.max(m, o.continuation_seq || 0), 0) + 1);
        const items  = contAvailFor(parent, others);
        if (!items.length) {
            window.alert('⚠️ لا يمكن إنشاء فاتورة استكمال لهذه الفاتورة.\n\nالفاتورة الأصلية ليس بها بنود قابلة للاستكمال (أدوية / مستلزمات / أشعة / تحاليل / بنك دم) ' +
                         'أو أنها استُنفدت بالكامل في فواتير استكمال سابقة.');
            return false;
        }
        const info = (editRow && editRow.continuation_info) || {};
        _contMode = { parent, parentTotal: parseFloat(parent.grand_total) || 0, others, seq, items,
                      editingId: editRow ? editRow.id : null,
                      covered: editRow ? (parseFloat(info.covered_value) || 0) : 0 };
        if (editRow) {
            const cs = editRow.checked_services || {};
            items.forEach(it => { it.claim = parseFloat(cs[it.sid] && cs[it.sid].value) || 0; });
        }
        const setTxt = (id, v) => { const e = _el(id); if (e) e.textContent = v || '-'; };
        const ps = _el('icuPatientSearch'); if (ps) ps.value = parent.patient_name || '';
        setTxt('icuPtName', parent.patient_name); setTxt('icuPtNid', parent.patient_nid);
        setTxt('icuPtFile', parent.patient_file); setTxt('icuPtFinState', parent.financial_state);
        if (!_finCatsLoaded) { try { await icuLoadFinCategories(); } catch (_) {} }
        icuSetFinCategory(parent.financial_category_id, parent.financial_state);
        _el('icuPatientInfo').classList.remove('hidden');
        _el('icuStayFrom').value = parent.stay_from || '';
        _el('icuStayTo').value   = parent.stay_to   || '';
        _el('icuBillDate').value = (editRow && editRow.bill_date) || new Date().toISOString().split('T')[0];
        _el('icuBillNumber').value = editRow ? editRow.bill_number : `${parent.bill_number}-C${seq}`;
        _el('icuContCovered').value = _contMode.covered || '';
        _editingBillId = editRow ? editRow.id : null;
        icuSetContUI(true);
        const bt = _el('icuContBannerText');
        if (bt) bt.textContent = `وضع فاتورة استكمال رقم ${seq} — للفاتورة الأصلية ${parent.bill_number || '-'}`;
        icuCalcDays();
        icuContRefresh(true);
        icuRenderLog();
        return true;
    }

    function icuContRenderItems() {
        const c = _contMode, host = _el('icuContItems'); if (!c || !host) return;
        let html = '', last = '';
        c.items.forEach(it => {
            if (it.group !== last) {
                last = it.group;
                html += `<div class="text-xs font-bold text-amber-800 mt-3 mb-1">الأولوية ${it.groupNo}: ${it.groupName}</div>`;
            }
            html += `<div class="flex items-center gap-2 py-1 border-b border-amber-100 text-sm">
                <span class="flex-1">${it.name}</span>
                <span class="text-xs text-gray-500 whitespace-nowrap">المتاح: ${_money(it.avail)}</span>
                <input type="number" min="0" step="0.01" max="${it.avail}" value="${it.claim || ''}" placeholder="0"
                       class="w-28 p-1.5 border rounded-lg text-sm text-left"
                       oninput="icuContClaimChanged('${it.sid}', this.value)">
            </div>`;
        });
        host.innerHTML = html;
    }

    function icuContRefresh(rerenderItems) {
        const c = _contMode; if (!c) return;
        const n = contNumbers();
        const pi = _el('icuContParentInfo');
        if (pi) pi.innerHTML = `الفاتورة الأصلية: <b>${c.parent.bill_number || '-'}</b> — إجماليها: <b>${_money(c.parentTotal)} ج.م</b>`;
        const rem = _el('icuContRemaining'); if (rem) rem.textContent = _money(n.remaining) + ' ج.م';
        if (rerenderItems) icuContRenderItems();
        const tot = _el('icuContTotals');
        if (tot) tot.innerHTML = `المطلوب بفاتورة الاستكمال: <b class="text-emerald-700">${_money(n.requested)} ج.م</b>` +
            ` &nbsp;|&nbsp; المتبقي بعد الاستكمال: <b>${_money(n.shortfall)} ج.م</b>`;
        const warn = _el('icuContWarn');
        if (warn) {
            let msg = '', cls = '';
            const err = icuContValidate();
            if (!(c.covered > 0)) { msg = 'أدخل إجمالي القيمة الصادر بها قرارات سابقاً ليتم توزيع المتبقي تلقائياً.'; cls = 'bg-blue-50 border-blue-300 text-blue-700'; }
            else if (err) { msg = '⛔ ' + err; cls = 'bg-red-50 border-red-300 text-red-700'; }
            else if (n.shortfall > 0.005) {
                msg = `⚠️ يتبقى ${_money(n.shortfall)} ج.م لا يمكن المطالبة به في فاتورة استكمال، لأنه يخص بنوداً مستبعدة ` +
                      `(الإقامة، الإشراف الطبي، الخدمات التمريضية، الأجهزة والأكسجين المحسوبة بالأيام) أو استُنفدت بنود الفاتورة الأصلية.`;
                cls = 'bg-amber-50 border-amber-300 text-amber-800';
            }
            warn.className = 'mt-2 border rounded-lg p-2.5 text-xs ' + cls + (msg ? '' : ' hidden');
            warn.textContent = msg;
        }
        icuUpdateTotals(); icuRenderPreview();
    }

    window.icuContCoveredChanged = function () {
        const c = _contMode; if (!c) return;
        c.covered = Math.max(0, parseFloat(_el('icuContCovered').value) || 0);
        icuContAllocate();
        icuContRefresh(true);
    };
    window.icuContAutoAllocate = function () {
        const c = _contMode; if (!c) return;
        icuContAllocate(); icuContRefresh(true);
    };
    window.icuContClaimChanged = function (sid, v) {
        const c = _contMode; if (!c) return;
        const it = c.items.find(i => i.sid === sid); if (!it) return;
        it.claim = Math.max(0, parseFloat(v) || 0);
        icuContRefresh(false);
    };

    // Entry point from the log row button
    window.icuStartContinuation = async function (id) {
        const parent = _logAllRows.find(r => r.id === id);
        if (!parent || icuIsCont(parent)) return;
        if (!(parseFloat(parent.grand_total) > 0)) { _toast('⚠️ إجمالي الفاتورة الأصلية صفر', 'warning'); return; }
        window.icuClosePicker();
        window.icuResetBill(true);
        const ok = await icuEnterContMode(parent, null);
        if (ok) {
            const sec = _el('icuBillSection'); if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
            _toast('🧾 وضع فاتورة استكمال — أدخل ما صدر به قرار سابقاً', 'info');
        } else {
            icuExitContMode();
        }
    };

    async function icuLoadContForEdit(row) {
        if (_editingBillId === row.id && _contMode) {
            window.icuResetBill(true);
            _toast('تم إلغاء وضع التعديل', 'info');
            return;
        }
        let parent = _logAllRows.find(r => r.id === row.parent_bill_id);
        if (!parent) {
            try {
                const headers = window.getHeaders ? window.getHeaders() : {};
                const res = await fetch(`${SUPABASE_URL}/rest/v1/icu_bills?select=*&id=eq.${encodeURIComponent(row.parent_bill_id)}`, { headers });
                const arr = res.ok ? await res.json() : [];
                parent = arr[0];
            } catch (_) {}
        }
        if (!parent) { window.alert('⚠️ الفاتورة الأصلية لهذه الاستكمال غير موجودة (ربما حُذفت) — لا يمكن تعديلها.'); return; }
        window.icuResetBill(true);
        const ok = await icuEnterContMode(parent, row);
        if (!ok) { icuExitContMode(); return; }
        const sec = _el('icuBillSection'); if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        _toast('📝 تم تحميل فاتورة الاستكمال ' + (row.bill_number || '') + ' للتعديل', 'info');
    }

    async function icuSaveContinuation() {
        const c = _contMode; if (!c) return;
        const err = icuContValidate();
        if (err) { _toast('⛔ ' + err, 'error'); window.alert('⛔ لا يمكن حفظ فاتورة الاستكمال\n\n' + err); return; }
        const saveBtn = _el('icuSaveBtn'), origHTML = saveBtn ? saveBtn.innerHTML : '';
        try {
            if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري الحفظ...'; }
            const n = contNumbers();
            const state   = icuCollectFormState();
            const headers = Object.assign({}, window.getHeaders ? window.getHeaders() : {}, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' });
            const u = window.currentUser || window.user;
            const uname = window.currentUserProfile?.full_name || window.currentUser?.user?.email?.split('@')[0] || (u && (u.name || u.email || u.username)) || 'غير معروف';

            // never save two continuations of the same parent with the same amount
            const fresh = await icuFetchContOf(c.parent.id);
            const dup = fresh.find(o => o.id !== c.editingId && _sameAmount(o.grand_total, n.requested));
            if (dup) {
                _toast('⛔ توجد فاتورة استكمال أخرى لنفس الفاتورة الأصلية بنفس المبلغ', 'error');
                window.alert(`⛔ فاتورة استكمال مكررة\n\nيوجد بالفعل فاتورة استكمال (${dup.bill_number || '-'}) لنفس الفاتورة الأصلية بنفس المبلغ ${_fmtEGP(dup.grand_total)}.\nلتصحيحها افتحها من السجل واضغط «تعديل».`);
                return;
            }
            const cs = {};
            c.items.filter(i => i.claim > 0).forEach(i => { cs[i.sid] = { value: _r2(i.claim) }; });
            const common = {
                bill_date: state.bill_date || null, patient_name: state.patient_name, patient_nid: state.patient_nid,
                patient_file: state.patient_file, financial_state: state.financial_state, financial_category_id: state.financial_category_id,
                stay_from: c.parent.stay_from || null, stay_to: c.parent.stay_to || null,
                stay_days: (c.parent.stay_days != null ? c.parent.stay_days : state.stay_days),
                services: contLines(), custom_services: [], checked_services: cs, grand_total: n.requested,
                bill_type: 'continuation', parent_bill_id: c.parent.id, parent_bill_number: c.parent.bill_number || null,
                pricing_mode: null, unit_prices: null,
                continuation_info: { parent_total: c.parentTotal, covered_value: c.covered, remaining_needed: n.remaining, requested: n.requested, shortfall: n.shortfall },
            };
            let res;
            if (c.editingId) {
                res = await fetch(SUPABASE_URL + '/rest/v1/icu_bills?id=eq.' + c.editingId, {
                    method: 'PATCH', headers,
                    body: JSON.stringify(Object.assign({}, common, { bill_number: state.bill_number, continuation_seq: c.seq, updated_by: uname, updated_at: new Date().toISOString() }))
                });
            } else {
                const doInsert = () => fetch(SUPABASE_URL + '/rest/v1/icu_bills', {
                    method: 'POST', headers,
                    body: JSON.stringify(Object.assign({}, common, { bill_number: _el('icuBillNumber').value, continuation_seq: c.seq, created_by: uname, updated_by: uname }))
                });
                res = await doInsert();
                if (!res.ok && res.status === 409) {           // bill_number taken: bump the sequence once
                    c.seq += 1;
                    _el('icuBillNumber').value = `${c.parent.bill_number}-C${c.seq}`;
                    res = await doInsert();
                }
            }
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const saved = await res.json().catch(() => null);
            if (!c.editingId && Array.isArray(saved) && saved[0]) { c.editingId = saved[0].id; _editingBillId = saved[0].id; }
            _toast('✅ تم حفظ فاتورة الاستكمال — يمكنك الآن «توقيع وتنزيل»', 'success');
            await icuLoadBillsLog();
        } catch (e) {
            console.error('ICU continuation save error:', e);
            _toast('❌ فشل حفظ فاتورة الاستكمال: ' + e.message, 'error');
        } finally {
            if (saveBtn) { saveBtn.disabled = false; saveBtn.innerHTML = _contMode ? (_contMode.editingId ? '<i class="ri-save-line"></i> حفظ التعديلات' : origHTML) : origHTML; }
        }
    }

    /* ─── Header button: pick the ORIGINAL bill to continue ────────────────── */
    window.icuClosePicker = function () { const m = _el('icuContPickerModal'); if (m) m.remove(); };
    window.icuContPickerFilter = function () {
        const host = _el('icuContPickerList'); if (!host) return;
        const q = ((_el('icuContPickerQ') || {}).value || '').trim().toLowerCase();
        const rows = _logAllRows.filter(r => !icuIsCont(r) && (parseFloat(r.grand_total) || 0) > 0 &&
            (!q || (r.patient_name || '').toLowerCase().includes(q) || (r.bill_number || '').toLowerCase().includes(q) || (r.patient_nid || '').includes(q))).slice(0, 30);
        host.innerHTML = rows.length ? rows.map(r => `
            <div class="p-3 border-b cursor-pointer hover:bg-amber-50" onclick="icuStartContinuation('${r.id}')">
                <div class="font-semibold text-sm">${_vEsc(r.patient_name)} <span class="text-xs text-indigo-600 font-mono">${_vEsc(r.bill_number)}</span></div>
                <div class="text-xs text-gray-500">${_vEsc(r.patient_nid)} | ${r.stay_from ? new Date(r.stay_from).toLocaleDateString('ar-EG') : '-'} ← ${r.stay_to ? new Date(r.stay_to).toLocaleDateString('ar-EG') : '-'} | ${_money(r.grand_total)} ج.م</div>
            </div>`).join('') : '<div class="p-4 text-center text-gray-400 text-sm">لا توجد فواتير أصلية مطابقة</div>';
    };
    window.icuOpenContPicker = function () {
        window.icuClosePicker();
        const wrap = document.createElement('div');
        wrap.id = 'icuContPickerModal';
        wrap.className = 'fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 p-3';
        wrap.setAttribute('dir', 'rtl');
        wrap.onclick = e => { if (e.target === wrap) window.icuClosePicker(); };
        wrap.innerHTML = `<div class="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[85vh] flex flex-col overflow-hidden">
            <div class="flex items-center justify-between px-5 py-3 bg-amber-500 text-white">
                <div class="font-bold">🧾 اختر الفاتورة الأصلية لإنشاء فاتورة استكمال</div>
                <button onclick="icuClosePicker()" class="text-xl leading-none">✕</button>
            </div>
            <div class="p-3 border-b"><input id="icuContPickerQ" type="text" placeholder="اسم المريض أو الرقم القومي أو رقم الفاتورة..."
                 class="w-full p-2.5 border rounded-lg text-sm outline-none focus:ring-2 focus:ring-amber-400" oninput="icuContPickerFilter()"></div>
            <div id="icuContPickerList" class="overflow-y-auto"></div>
        </div>`;
        document.body.appendChild(wrap);
        icuContPickerFilter();
        const q = _el('icuContPickerQ'); if (q) q.focus();
    };

    /* ─── Arabic number words ───────────────────────────────────────────────── */
    function numberToArabicWords(n) {
        if (!n || n === 0) return 'صفر';
        const ones    = ['','واحد','اثنان','ثلاثة','أربعة','خمسة','ستة','سبعة','ثمانية','تسعة','عشرة','أحد عشر','اثنا عشر','ثلاثة عشر','أربعة عشر','خمسة عشر','ستة عشر','سبعة عشر','ثمانية عشر','تسعة عشر'];
        const tens    = ['','','عشرون','ثلاثون','أربعون','خمسون','ستون','سبعون','ثمانون','تسعون'];
        const hundreds= ['','مائة','مئتان','ثلاثمائة','أربعمائة','خمسمائة','ستمائة','سبعمائة','ثمانمائة','تسعمائة'];
        n = Math.round(n);
        if (n >= 1000000) return Math.floor(n/1000000) + ' مليون و' + numberToArabicWords(n % 1000000);
        if (n >= 1000) { const t=Math.floor(n/1000),r=n%1000; return (t===1?'ألف':t===2?'ألفان':ones[t]?ones[t]+' آلاف':t+' آلاف')+(r>0?' و'+numberToArabicWords(r):''); }
        if (n >= 100) { const h=Math.floor(n/100),r=n%100; return hundreds[h]+(r>0?' و'+numberToArabicWords(r):''); }
        if (n >= 20)  { const t=Math.floor(n/10),o=n%10; return tens[t]+(o>0?' و'+ones[o]:''); }
        return ones[n] || String(n);
    }

    /* ─── Print styles ──────────────────────────────────────────────────────── */
    function injectPrintStyles() {
        if (document.getElementById('icuBillPrintStyles')) return;
        const style = document.createElement('style');
        style.id    = 'icuBillPrintStyles';
        style.textContent = `@media print { body > * { display:none !important; } #icuBillPrintTarget { display:block !important; } } .icu-free-only{display:none} #icuBillSection.icu-free .icu-free-only{display:inline-block} #icuBillSection.icu-free .icu-fixed-only{display:none}`;
        document.head.appendChild(style);
    }

    /* ─── Utility ───────────────────────────────────────────────────────────── */
    function escQ(s) { return String(s||'').replace(/[\r\n]+/g,' ').replace(/\\/g,'\\\\').replace(/'/g,"\\'").replace(/"/g,'&quot;'); }

    /* ─── Init ──────────────────────────────────────────────────────────────── */
    function init() {
        console.log('🏥 Initializing ICU Bill Module...');
        try {
            createSection();
            // Expose globals
            ['icuUpdateTotals','icuCalcDays','icuCalcSessions','icuToggleService',
             'icuAddCustomService','icuPreviewBill','icuResetBill','icuSearchPatient',
             'icuSelectPatient','icuRenderPreview','icuSignBill','icuSaveBill',
             'icuLoadBillsLog','icuFilterLog','icuLogPage','icuLoadBillForEdit',
             'icuRequestDelete','icuCloseDeleteModal','icuConfirmDelete','icuClearSignatures',
             'icuExportBillsExcel','icuHandleReasonSelect'
            ].forEach(fn => { window[fn] = window[fn]; });
            icuRefreshAdminStatus();
            setTimeout(icuLoadFinCategories, 300);
            setTimeout(icuLoadBillsLog, 400);
            console.log('✅ ICU Bill Module ready');
            window.icuBillReady = true;
        } catch (e) {
            console.error('❌ ICU Bill Module failed:', e);
            window.icuBillReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();