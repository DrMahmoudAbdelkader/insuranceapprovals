/**
 * O.R Final Bill Module - فاتورة غرفة العمليات النهائية
 *
 * Mirrors the ICU Bill module in every respect (services, RBAC, PDF signing,
 * save/edit/delete, custom services, log, pagination) but uses a distinct
 * surgical / green design so the two bills are immediately distinguishable.
 *
 * DB table  : or_bills   (see accompanying SQL)
 * Global flag: window.orBillReady
 *
 * Signature layout RIGHT → LEFT (same as ICU bill):
 *   col 0 (rightmost)  → stamp + sig4 : يعتمد مدير المستشفى
 *   col 1              → sig2          : موظف حسابات المرضى
 *   col 2              → sig1          : رئيس حسابات المرضى
 *   col 3 (leftmost)   → sig3          : مدير الشئون المالية والإدارية
 */

(function () {
    'use strict';
    console.log('🔪 O.R Bill Module loading...');
    window.orBillReady = false;

    const LOGO_URL     = 'https://gssqbqefjyxkegsfdnfd.supabase.co/storage/v1/object/public/logos/logo.png';
    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';
    const _SIG_BASE    = `${SUPABASE_URL}/storage/v1/object/public/logos/signatures`;

    /* ─── Signature store (shared filenames with ICU — same hospital sigs) ─── */
    const _sigStore = {
        sig1: null, sig2: null, sig3: null, sig4: null, stamp: null,
        loaded: false,
        names: { sig1: '1.png', sig2: '2.png', sig3: '3.png', sig4: '4.png', stamp: 'stamp.png' }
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
                    console.error(`[OR Sign] Failed to fetch ${fname}:`, err);
                    missing.push(fname);
                }
            })
        );
        if (missing.length) throw new Error(`لم يتم العثور على ملفات التوقيع:\n${missing.join(', ')}`);
        _sigStore.loaded = true;
    }

    /* ─── Services (identical list to ICU bill) ─────────────────────────────── */
    const SERVICES = [
        { id: 'stay',  name: 'الإقامة',                             type: 'stay'                          },
        { id: 's2',    name: 'أجر العملية',                          type: 'free'                          },
        { id: 's3',    name: 'رسم قاعة العمليات',                    type: 'free'                          },
        { id: 's4',    name: 'غازات',                                type: 'free'                          },
        { id: 's5',    name: 'أكسجين',                               type: 'per_day',  rate: 80            },
        { id: 's6',    name: 'أشعة',                                 type: 'free'                          },
        { id: 's7',    name: 'تحاليل طبية',                          type: 'free'                          },
        { id: 's8',    name: 'تحاليل باثولوجي',                      type: 'free'                          },
        { id: 's9',    name: 'رسوم نقل دم',                          type: 'free'                          },
        { id: 's10',   name: 'غيارات',                               type: 'free'                          },
        { id: 's11',   name: 'مستلزمات طبية',                        type: 'free'                          },
        { id: 's12',   name: 'علاج إشعاعي',                          type: 'free'                          },
        { id: 's13',   name: 'رسم فيزيائي',                          type: 'free'                          },
        { id: 's14',   name: 'أفلام تخطيط',                          type: 'free'                          },
        { id: 's15',   name: 'تخطيط سيميليتور',                      type: 'free'                          },
        { id: 's16',   name: 'رسوم استخدام جهاز تنفس صناعي',         type: 'per_day',  rate: 360, customDays: true },
        { id: 's17',   name: 'رسوم استخدام أكسجين تنفس صناعي',      type: 'per_day',  rate: 160, customDays: true },
        { id: 's18',   name: 'رسوم استخدام جهاز المونيتور',          type: 'per_day',  rate: 60            },
        { id: 's19',   name: 'رسوم استخدام مضخة محاليل',             type: 'per_day',  rate: 60            },
        { id: 's20',   name: 'مسح ذري',                              type: 'free'                          },
        { id: 's21',   name: 'بدل حقن',                              type: 'free'                          },
        { id: 's22',   name: 'تخفيف ألم',                            type: 'free'                          },
        { id: 's23',   name: 'إشراف طبي',                            type: 'per_day',  rate: 80,  auto: true },
        { id: 's24b',  name: 'خدمات تمريضية',                        type: 'per_day',  rate: 50,  auto: true },
        { id: 's25',   name: 'كشف',                                  type: 'free'                          },
        { id: 's26',   name: 'استشارة',                              type: 'free'                          },
        { id: 's27',   name: 'رسوم جلسات غسيل كلوي',                type: 'per_sess', rate: 685           },
        { id: 's28',   name: 'أدوية بالقسم الداخلي',                type: 'free'                          },
        { id: 's29',   name: 'أدوية غرفة العمليات',                 type: 'free'                          },
        { id: 's30',   name: 'أدوية كيميائية',                       type: 'free'                          },
        { id: 's31',   name: 'تخدير',                                type: 'free'                          },
        { id: 's32',   name: 'مقابل خدمة 10%',                      type: 'free'                          },
        { id: 's33',   name: 'رسوم تركيب Center Line -C.V.C',       type: 'per_day',  rate: 50            },
        { id: 's34',   name: 'رسوم أكسجين',      type: 'per_day',  rate: 80, customDays: true },
        { id: 's35',   name: 'رسوم تركيب قسطره وريديه شريانيه - C.V.P ',      type: 'per_day',  rate: 50, customDays: true },
    ];

    let customServices = [];
    let billCounter    = 1;

    /* ─── Section creation ──────────────────────────────────────────────────── */
    function createSection() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return false;
        if (document.getElementById('orBillSection')) return true;
        const sec = document.createElement('div');
        sec.id        = 'orBillSection';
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
                <i class="ri-surgical-mask-line text-emerald-600"></i>
                فاتورة حساب مريض غرفة العمليات
            </h2>
            <div class="flex gap-2">
                <button onclick="orPreviewBill()" class="bg-emerald-600 text-white px-5 py-2 rounded-lg hover:bg-emerald-700 transition flex items-center gap-2">
                    <i class="ri-eye-line"></i> معاينة الفاتورة
                </button>
                <button onclick="orSignBill()" id="orSignBtn" class="bg-teal-600 text-white px-5 py-2 rounded-lg hover:bg-teal-700 transition flex items-center gap-2">
                    <i class="ri-pen-nib-line"></i> توقيع وتنزيل
                </button>
                <button onclick="orSaveBill()" id="orSaveBtn" class="bg-cyan-600 text-white px-5 py-2 rounded-lg hover:bg-cyan-700 transition flex items-center gap-2">
                    <i class="ri-save-line"></i> حفظ السجل
                </button>
                <button onclick="orResetBill()" class="bg-gray-400 text-white px-4 py-2 rounded-lg hover:bg-gray-500 transition">
                    <i class="ri-refresh-line"></i> تفريغ
                </button>
            </div>
        </div>

        <div class="flex gap-6" style="align-items:flex-start;">

            <!-- FORM PANEL -->
            <div class="bg-white rounded-2xl shadow p-6 flex flex-col gap-5" style="width:480px;min-width:420px;">

                <div>
                    <label class="block text-sm font-semibold mb-1 text-gray-700">🔍 بحث عن مريض</label>
                    <input type="text" id="orPatientSearch"
                           placeholder="اكتب الاسم أو الرقم القومي..."
                           class="w-full p-3 border rounded-xl focus:ring-2 focus:ring-emerald-400 outline-none"
                           oninput="orSearchPatient()">
                    <div id="orPatientDropdown"
                         class="mt-1 border rounded-xl max-h-48 overflow-y-auto hidden bg-white shadow-lg z-50 relative"></div>
                </div>

                <div id="orPatientInfo" class="hidden bg-emerald-50 rounded-xl p-4 text-sm">
                    <div class="grid grid-cols-2 gap-2">
                        <div><span class="text-gray-500">الاسم:</span> <strong id="orPtName">-</strong></div>
                        <div><span class="text-gray-500">الرقم القومي:</span> <strong id="orPtNid">-</strong></div>
                        <div><span class="text-gray-500">رقم الملف:</span> <strong id="orPtFile">-</strong></div>
                        <div><span class="text-gray-500">الحالة (من الملف):</span> <strong id="orPtFinState">-</strong></div>
                    </div>
                    <div class="mt-3 border-t border-emerald-200 pt-3">
                        <label class="block text-xs font-semibold text-emerald-700 mb-1">🏷️ الحالة المالية للفاتورة — يمكن تغييرها</label>
                        <select id="orFinStateOverride"
                                class="w-full p-2 border border-emerald-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-emerald-400 outline-none"
                                onchange="orRenderPreview()">
                            <option value="">— اختر الحالة المالية —</option>
                            <option value="نفقة الدوله">نفقة الدوله</option>
                            <option value="التأمين الصحي الحكومي">التأمين الصحي الحكومي</option>
                            <option value="تأمين صحي خاص">تأمين صحي خاص</option>
                            <option value="نقابة">نقابة</option>
                            <option value="اقتصادي">اقتصادي</option>
                            <option value="تعاقد خاص">تعاقد خاص</option>
                        </select>
                    </div>
                </div>

                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs font-semibold mb-1 text-gray-600">رقم الفاتورة</label>
                        <input type="text" id="orBillNumber" class="w-full p-2 border rounded-lg text-sm" placeholder="تلقائي / يدوي">
                    </div>
                    <div>
                        <label class="block text-xs font-semibold mb-1 text-gray-600">تاريخ الفاتورة</label>
                        <input type="date" id="orBillDate" class="w-full p-2 border rounded-lg text-sm">
                    </div>
                </div>

                <!-- O.R specific: surgery date + duration instead of stay period -->
                <div class="border rounded-xl p-4 bg-emerald-50">
                    <div class="font-semibold text-sm text-emerald-800 mb-3">🔪 بيانات العملية الجراحية</div>
                    <div class="grid grid-cols-2 gap-3">
                        <div>
                            <label class="block text-xs font-semibold mb-1 text-gray-600">من تاريخ</label>
                            <input type="date" id="orStayFrom" class="w-full p-2 border rounded-lg text-sm bg-white" oninput="orCalcDays()">
                        </div>
                        <div>
                            <label class="block text-xs font-semibold mb-1 text-gray-600">إلى تاريخ</label>
                            <input type="date" id="orStayTo" class="w-full p-2 border rounded-lg text-sm bg-white" oninput="orCalcDays()">
                        </div>
                    </div>
                    <div class="mt-3 grid grid-cols-2 gap-3">
                        <div>
                            <label class="block text-xs font-semibold mb-1 text-gray-600">🏥 اسم العملية</label>
                            <input type="text" id="orOperationName"
                                   placeholder="مثال: استئصال الزائدة الدودية"
                                   class="w-full p-2 border rounded-lg text-sm bg-white"
                                   oninput="orRenderPreview()">
                        </div>
                        <div>
                            <label class="block text-xs font-semibold mb-1 text-gray-600">👨‍⚕️ اسم الجراح</label>
                            <input type="text" id="orSurgeonName"
                                   placeholder="د. ..."
                                   class="w-full p-2 border rounded-lg text-sm bg-white"
                                   oninput="orRenderPreview()">
                        </div>
                    </div>
                    <div id="orDaysDisplay" class="mt-3 text-center text-emerald-700 font-bold text-sm hidden">
                        عدد أيام الإقامة: <span id="orDaysCount">0</span> يوم
                        &nbsp;|&nbsp; قيمة الإقامة (390 ج.م/يوم):
                        <span id="orStayValue" class="text-green-700">0</span> ج.م
                    </div>
                </div>

                <div>
                    <div class="font-semibold text-sm text-gray-700 mb-3">📋 الخدمات المقدمة</div>
                    <div id="orServicesList" class="flex flex-col gap-2 max-h-[420px] overflow-y-auto pr-1">
                        ${buildServiceRows()}
                    </div>
                </div>

                <div>
                    <div class="flex justify-between items-center mb-2">
                        <span class="font-semibold text-sm text-gray-700">➕ إضافة خدمة أخرى</span>
                        <button onclick="orAddCustomService()"
                                class="bg-emerald-100 text-emerald-700 px-3 py-1 rounded-lg text-xs hover:bg-emerald-200 transition">
                            + إضافة
                        </button>
                    </div>
                    <div id="orCustomServices" class="flex flex-col gap-2"></div>
                </div>

                <div class="border-t pt-4 flex justify-between items-center">
                    <span class="text-lg font-bold text-gray-700">الإجمالي</span>
                    <span id="orGrandTotal" class="text-2xl font-extrabold text-emerald-700">0 ج.م</span>
                </div>
            </div>

            <!-- LIVE PREVIEW -->
            <div class="flex-1">
                <div class="bg-white rounded-2xl shadow overflow-hidden">
                    <div class="bg-gray-100 px-4 py-2 text-xs text-gray-500 flex items-center gap-2 border-b">
                        <i class="ri-eye-line"></i> معاينة مباشرة للفاتورة — تُحدَّث تلقائياً
                        <span class="mr-auto text-emerald-600 font-medium">← اضغط "توقيع وتنزيل" مباشرةً من هنا</span>
                    </div>
                    <div class="p-4 overflow-auto" style="max-height:85vh;">
                        <div id="orBillPreview" style="min-height:400px;">
                            <div class="text-center text-gray-400 py-20 text-sm">
                                ابحث عن مريض واملأ البيانات لتظهر المعاينة
                            </div>
                        </div>
                    </div>
                </div>
            </div>

        </div>

        <!-- BILLS LOG -->
        <div class="mt-8 bg-white rounded-2xl shadow overflow-hidden" id="orBillsLogPanel">
            <div class="bg-gradient-to-l from-emerald-700 to-emerald-800 px-5 py-3 flex items-center justify-between">
                <div class="flex items-center gap-2 text-white font-bold text-base">
                    <i class="ri-archive-line"></i> سجل فواتير غرفة العمليات المحفوظة
                </div>
                <div class="flex items-center gap-3">
                    <input type="text" id="orLogSearch" placeholder="بحث بالاسم أو رقم الفاتورة أو الرقم القومي أو رقم الملف..."
                           class="px-3 py-1.5 rounded-lg text-sm text-gray-800 w-64 outline-none focus:ring-2 focus:ring-teal-400"
                           oninput="orFilterLog()">
                    <select id="orLogUserFilter" onchange="orFilterLog()"
                            class="px-3 py-1.5 rounded-lg text-sm text-gray-800 w-40 outline-none focus:ring-2 focus:ring-teal-400">
                        <option value="">كل المستخدمين</option>
                    </select>
                    <button onclick="orExportBillsExcel()" class="bg-green-600 hover:bg-green-500 text-white px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 transition">
                        <i class="ri-file-excel-2-line"></i> تصدير Excel
                    </button>
                    <button onclick="orLoadBillsLog()" class="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 transition">
                        <i class="ri-refresh-line"></i> تحديث
                    </button>
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-sm" dir="rtl">
                    <thead>
                        <tr class="bg-slate-50 border-b text-slate-600 text-xs">
                            <th class="px-4 py-3 text-right font-semibold">رقم الفاتورة</th>
                            <th class="px-4 py-3 text-right font-semibold">المريض</th>
                            <th class="px-4 py-3 text-right font-semibold">الرقم القومي</th>
                            <th class="px-4 py-3 text-right font-semibold">اسم العملية</th>
                            <th class="px-4 py-3 text-right font-semibold">من</th>
                            <th class="px-4 py-3 text-right font-semibold">إلى</th>
                            <th class="px-4 py-3 text-right font-semibold">الأيام</th>
                            <th class="px-4 py-3 text-right font-semibold">الإجمالي (ج.م)</th>
                            <th class="px-4 py-3 text-right font-semibold">تاريخ الحفظ</th>
                            <th class="px-4 py-3 text-right font-semibold">بواسطة</th>
                            <th class="px-4 py-3 text-center font-semibold">إجراءات</th>
                        </tr>
                    </thead>
                    <tbody id="orBillsLogBody">
                        <tr><td colspan="11" class="text-center py-10 text-gray-400 text-sm">
                            <i class="ri-loader-4-line animate-spin text-xl block mb-2"></i>
                            جاري تحميل السجلات...
                        </td></tr>
                    </tbody>
                </table>
            </div>
            <div id="orLogPager" class="flex justify-between items-center px-5 py-3 border-t text-xs text-gray-500 hidden">
                <span id="orLogCount"></span>
                <div class="flex gap-2">
                    <button onclick="orLogPage(-1)" id="orLogPrev"
                            class="px-3 py-1 rounded border hover:bg-gray-100 disabled:opacity-40 transition">السابق</button>
                    <span id="orLogPageLabel" class="px-2 py-1"></span>
                    <button onclick="orLogPage(1)" id="orLogNext"
                            class="px-3 py-1 rounded border hover:bg-gray-100 disabled:opacity-40 transition">التالي</button>
                </div>
            </div>
        </div>

        <!-- DELETE MODAL -->
        <div id="orDeleteModal" class="fixed inset-0 bg-black bg-opacity-50 z-50 hidden flex items-center justify-center">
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
                <p class="text-sm text-gray-700 mb-4" id="orDeleteMsg">هل أنت متأكد من حذف هذه الفاتورة؟</p>
                <div class="mb-4">
                    <label class="block text-xs font-semibold text-gray-600 mb-1">
                        سبب الحذف <span class="text-red-500">*</span>
                    </label>
                    <select id="orDeleteReasonSelect" onchange="orHandleReasonSelect()"
                            class="w-full p-2 border rounded-lg text-sm mb-2 focus:ring-2 focus:ring-red-300 outline-none">
                        <option value="">— اختر سبب شائع (اختياري) —</option>
                        <option value="خطأ في الإدخال">خطأ في الإدخال</option>
                        <option value="فاتورة مكررة">فاتورة مكررة</option>
                        <option value="بيانات مريض غير صحيحة">بيانات مريض غير صحيحة</option>
                        <option value="طلب إلغاء من الإدارة">طلب إلغاء من الإدارة</option>
                        <option value="__other__">سبب آخر (اكتب أدناه)</option>
                    </select>
                    <textarea id="orDeleteReasonText" rows="2" placeholder="اكتب سبب الحذف هنا..."
                              class="w-full p-2 border rounded-lg text-sm focus:ring-2 focus:ring-red-300 outline-none"></textarea>
                </div>
                <div class="flex gap-3 justify-end">
                    <button onclick="orCloseDeleteModal()"
                            class="px-4 py-2 rounded-lg border border-gray-300 text-sm hover:bg-gray-50 transition">إلغاء</button>
                    <button onclick="orConfirmDelete()"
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
                inputHTML = `<input type="number" id="or_val_${svc.id}" min="0" step="0.01" placeholder="القيمة (ج.م)"
                               class="w-28 p-1.5 border rounded-lg text-sm text-left"
                               oninput="orUpdateTotals()">`;
            } else if (svc.type === 'per_day' && svc.customDays) {
                inputHTML = `<div class="flex items-center gap-1">
                        <input type="number" id="or_days_${svc.id}" min="0" step="1"
                               placeholder="أيام"
                               class="w-16 p-1.5 border border-emerald-300 rounded-lg text-sm text-left bg-emerald-50 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                               oninput="orCalcCustomDays('${svc.id}', ${svc.rate})">
                        <span class="text-xs text-gray-400 whitespace-nowrap">يوم × ${svc.rate} =</span>
                        <span id="or_val_${svc.id}_calc" class="text-xs text-emerald-700 font-semibold w-20 text-left">0 ج.م</span>
                        <input type="hidden" id="or_val_${svc.id}" value="0">
                    </div>`;
            } else if (svc.type === 'per_day') {
                inputHTML = `<div class="flex items-center gap-1">
                        <span id="or_val_${svc.id}_calc" class="text-xs text-emerald-700 font-semibold w-24 text-left">0 ج.م</span>
                        <input type="hidden" id="or_val_${svc.id}" value="0">
                        <span class="text-xs text-gray-400">(${svc.rate} × أيام)</span>
                    </div>`;
            } else if (svc.type === 'per_sess') {
                inputHTML = `<div class="flex items-center gap-2">
                        <input type="number" id="or_sess_${svc.id}" min="0" step="1" placeholder="عدد الجلسات"
                               class="w-24 p-1.5 border rounded-lg text-sm text-left"
                               oninput="orCalcSessions('${svc.id}', ${svc.rate})">
                        <span id="or_val_${svc.id}_calc" class="text-xs text-emerald-700 font-semibold w-20 text-left">0 ج.م</span>
                        <input type="hidden" id="or_val_${svc.id}" value="0">
                    </div>`;
            }
            const isAuto  = !!svc.auto;
            const rowBg   = isAuto ? 'bg-green-50 border border-green-200' : 'border border-transparent hover:bg-gray-50 hover:border-gray-200';
            const autoTag = isAuto ? ` <span class="text-xs bg-green-100 text-green-700 px-1.5 py-0.5 rounded font-semibold ml-1">تلقائي</span>` : '';
            const hideCls = isAuto ? '' : ' hidden';
            return `
            <div class="flex items-center gap-2 p-2 rounded-lg transition ${rowBg}">
                <input type="checkbox" id="or_chk_${svc.id}" class="w-4 h-4 accent-emerald-600 cursor-pointer flex-shrink-0"
                       onchange="orToggleService('${svc.id}')"${isAuto ? ' checked' : ''}>
                <label for="or_chk_${svc.id}" class="flex-1 text-sm font-medium text-gray-700 cursor-pointer">${svc.name}${autoTag}</label>
                <div id="or_inp_${svc.id}"${hideCls ? ' class="hidden"' : ''}>${inputHTML}</div>
            </div>`;
        }).join('');
    }

    /* ─── Event binding ─────────────────────────────────────────────────────── */
    function bindEvents() {
        const billDateEl = document.getElementById('orBillDate');
        if (billDateEl) billDateEl.value = new Date().toISOString().split('T')[0];
        const billNumEl  = document.getElementById('orBillNumber');
        if (billNumEl && !billNumEl.value)
            billNumEl.value = 'OR-' + new Date().getFullYear() + '-' + String(billCounter++).padStart(4, '0');

        const section = document.getElementById('orBillSection');
        if (section) {
            section.addEventListener('input',  () => { orUpdateTotals(); orRenderPreview(); });
            section.addEventListener('change', () => { orUpdateTotals(); orRenderPreview(); });
        }
        SERVICES.filter(s => s.auto).forEach(s => {
            const chk = document.getElementById(`or_chk_${s.id}`);
            const inp = document.getElementById(`or_inp_${s.id}`);
            if (chk && !chk.checked) chk.checked = true;
            if (inp) inp.classList.remove('hidden');
        });
    }

    /* ─── Patient search ────────────────────────────────────────────────────── */
    window.orSearchPatient = async function () {
        const term = document.getElementById('orPatientSearch').value.trim();
        const drop = document.getElementById('orPatientDropdown');
        if (term.length < 2) { drop.classList.add('hidden'); return; }
        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const [nameRes, nidRes] = await Promise.all([
                axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number,financial_state&name=ilike.%25${encodeURIComponent(term)}%25&limit=30`, { headers }),
                axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number,financial_state&national_id=ilike.%25${encodeURIComponent(term)}%25&limit=30`, { headers })
            ]);
            const seen = new Set(), results = [];
            for (const p of [...nameRes.data, ...nidRes.data])
                if (!seen.has(p.id)) { seen.add(p.id); results.push(p); }
            if (!results.length) {
                drop.innerHTML = '<div class="p-3 text-gray-400 text-sm text-center">لا توجد نتائج</div>';
                drop.classList.remove('hidden'); return;
            }
            drop.innerHTML = results.map(p => `
                <div class="p-3 border-b cursor-pointer hover:bg-emerald-50 transition"
                     onclick="orSelectPatient(${p.id},'${escQ(p.name)}','${escQ(p.national_id)}','${escQ(p.patient_file_number||'')}','${escQ(p.financial_state||'')}')">
                    <div class="font-semibold text-sm">${p.name}</div>
                    <div class="text-xs text-gray-500">ر.ق: ${p.national_id}${p.patient_file_number?' | ملف: '+p.patient_file_number:''}</div>
                </div>`).join('');
            drop.classList.remove('hidden');
        } catch (e) { console.error('OR patient search error:', e); }
    };

    window.orSelectPatient = function (id, name, nid, fileNum, finState) {
        document.getElementById('orPatientSearch').value = name;
        document.getElementById('orPatientDropdown').classList.add('hidden');
        document.getElementById('orPtName').textContent     = name;
        document.getElementById('orPtNid').textContent      = nid;
        document.getElementById('orPtFile').textContent     = fileNum  || '-';
        document.getElementById('orPtFinState').textContent = finState || '-';
        const sel = document.getElementById('orFinStateOverride');
        if (sel && finState) {
            let matched = false;
            for (let i = 0; i < sel.options.length; i++) {
                if (sel.options[i].value === finState) { sel.value = finState; matched = true; break; }
            }
            if (!matched) {
                const opt = document.createElement('option');
                opt.value = finState; opt.textContent = finState;
                sel.appendChild(opt); sel.value = finState;
            }
        }
        document.getElementById('orPatientInfo').classList.remove('hidden');
        orRenderPreview();
    };

    /* ─── Days calculation ──────────────────────────────────────────────────── */
    window.orCalcDays = function () {
        const from    = document.getElementById('orStayFrom').value;
        const to      = document.getElementById('orStayTo').value;
        const display = document.getElementById('orDaysDisplay');
        if (!from || !to) { display.classList.add('hidden'); return; }

        const rawDays = Math.round((new Date(to) - new Date(from)) / 86400000);
        const days    = rawDays <= 0 ? 1 : rawDays;

        document.getElementById('orDaysCount').textContent = days;
        document.getElementById('orStayValue').textContent = (days * 390).toLocaleString();
        display.classList.remove('hidden');

        SERVICES.filter(s => s.type === 'per_day' && !s.customDays).forEach(s => {
            const valEl  = document.getElementById(`or_val_${s.id}`);
            const calcEl = document.getElementById(`or_val_${s.id}_calc`);
            const chkEl  = document.getElementById(`or_chk_${s.id}`);
            const inpEl  = document.getElementById(`or_inp_${s.id}`);
            const total  = days * s.rate;
            if (valEl)  valEl.value = total;
            if (calcEl) calcEl.textContent = total.toLocaleString() + ' ج.م';
            if (s.auto) {
                if (chkEl && !chkEl.checked) chkEl.checked = true;
                if (inpEl) inpEl.classList.remove('hidden');
            }
        });
        orUpdateTotals(); orRenderPreview();
    };

    /* ─── Custom-days services (s16 / s17) ─────────────────────────────────── */
    window.orCalcCustomDays = function (id, rate) {
        const d      = parseInt(document.getElementById(`or_days_${id}`)?.value) || 0;
        const total  = d * rate;
        const valEl  = document.getElementById(`or_val_${id}`);
        const calcEl = document.getElementById(`or_val_${id}_calc`);
        if (valEl)  valEl.value = total;
        if (calcEl) calcEl.textContent = total.toLocaleString() + ' ج.م';
        orUpdateTotals(); orRenderPreview();
    };

    /* ─── Sessions (dialysis) ───────────────────────────────────────────────── */
    window.orCalcSessions = function (id, rate) {
        const sessions = parseInt(document.getElementById(`or_sess_${id}`)?.value) || 0;
        const total    = sessions * rate;
        const valEl    = document.getElementById(`or_val_${id}`);
        const calcEl   = document.getElementById(`or_val_${id}_calc`);
        if (valEl)  valEl.value = total;
        if (calcEl) calcEl.textContent = total.toLocaleString() + ' ج.م';
        orUpdateTotals(); orRenderPreview();
    };

    /* ─── Toggle service ────────────────────────────────────────────────────── */
    window.orToggleService = function (id) {
        const chk = document.getElementById(`or_chk_${id}`);
        const inp = document.getElementById(`or_inp_${id}`);
        if (!inp) return;
        if (chk.checked) {
            inp.classList.remove('hidden');
            const service = SERVICES.find(s => s.id === id);
            if (service && service.type === 'per_day' && !service.customDays) {
                const days = parseInt(document.getElementById('orDaysCount')?.textContent) || 0;
                if (days > 0) {
                    const valEl  = document.getElementById(`or_val_${id}`);
                    const calcEl = document.getElementById(`or_val_${id}_calc`);
                    const total  = days * service.rate;
                    if (valEl)  valEl.value = total;
                    if (calcEl) calcEl.textContent = total.toLocaleString() + ' ج.م';
                }
            }
        } else {
            inp.classList.add('hidden');
            const valEl  = document.getElementById(`or_val_${id}`);
            const sessEl = document.getElementById(`or_sess_${id}`);
            const daysEl = document.getElementById(`or_days_${id}`);
            const calcEl = document.getElementById(`or_val_${id}_calc`);
            if (valEl)  valEl.value = '';
            if (sessEl) sessEl.value = '';
            if (daysEl) daysEl.value = '';
            if (calcEl) calcEl.textContent = '0 ج.م';
        }
        orUpdateTotals(); orRenderPreview();
    };

    /* ─── Custom services (add / update / remove) ──────────────────────────── */
    window.orAddCustomService = function () {
        const idx = customServices.length;
        customServices.push({ name: '', value: 0 });
        const ctr = document.getElementById('orCustomServices');
        if (!ctr) return;
        const rowEl = document.createElement('div');
        rowEl.id        = 'orCustomRow_' + idx;
        rowEl.className = 'flex gap-2 items-center';
        rowEl.innerHTML =
            `<input type="text" placeholder="اسم الخدمة" class="flex-1 p-2 border rounded-lg text-sm"
                    oninput="orUpdateCustom(${idx},'name',this.value)">
             <input type="number" min="0" step="0.01" placeholder="القيمة (ج.م)" value="0"
                    class="w-28 p-2 border rounded-lg text-sm"
                    oninput="orUpdateCustom(${idx},'value',this.value)">
             <button onclick="orRemoveCustom(${idx})"
                     class="text-red-400 hover:text-red-600 text-lg leading-none">✕</button>`;
        ctr.appendChild(rowEl);
        orUpdateTotals(); orRenderPreview();
    };

    window.orUpdateCustom = function (idx, field, val) {
        if (!customServices[idx]) return;
        if (field === 'value') customServices[idx].value = parseFloat(val) || 0;
        else customServices[idx][field] = val;
        orUpdateTotals(); orRenderPreview();
    };

    window.orRemoveCustom = function (idx) {
        customServices[idx] = null;
        const rowEl = document.getElementById('orCustomRow_' + idx);
        if (rowEl) rowEl.remove();
        orUpdateTotals(); orRenderPreview();
    };

    /* ─── Service lines ─────────────────────────────────────────────────────── */
    function getServiceLines() {
        const days  = parseInt(document.getElementById('orDaysCount')?.textContent) || 0;
        const lines = [];
        if (days > 0) lines.push({ name: `الإقامة (${days} يوم × 390 ج.م)`, value: days * 390 });
        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk = document.getElementById(`or_chk_${s.id}`);
            if (!chk || !chk.checked) return;
            const val = parseFloat(document.getElementById(`or_val_${s.id}`)?.value) || 0;
            if (val > 0) {
                let label = s.name;
                if (s.type === 'per_day' && s.customDays) {
                    const cd = parseInt(document.getElementById(`or_days_${s.id}`)?.value) || 0;
                    label += ` (${cd} يوم × ${s.rate} ج.م)`;
                } else if (s.type === 'per_day') {
                    label += ` (${days} يوم × ${s.rate} ج.م)`;
                }
                if (s.type === 'per_sess') {
                    const sess = parseInt(document.getElementById(`or_sess_${s.id}`)?.value) || 0;
                    label += ` (${sess} جلسة × ${s.rate} ج.م)`;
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

    window.orUpdateTotals = function () {
        const lines = getServiceLines();
        const total = lines.reduce((s, l) => s + l.value, 0);
        const el    = document.getElementById('orGrandTotal');
        if (el) el.textContent = total.toLocaleString('ar-EG') + ' ج.م';
    };

    /* ─── Bill HTML generator (distinct O.R surgical design) ───────────────── */
    function buildBillHTML(forPrint = false) {
        const name          = document.getElementById('orPtName')?.textContent          || '-';
        const nid           = document.getElementById('orPtNid')?.textContent           || '-';
        const fileNum       = document.getElementById('orPtFile')?.textContent          || '-';
        const finState      = document.getElementById('orFinStateOverride')?.value
                           || document.getElementById('orPtFinState')?.textContent      || '-';
        const billNo        = document.getElementById('orBillNumber')?.value            || '-';
        const billDate      = document.getElementById('orBillDate')?.value              || '-';
        const stayFrom      = document.getElementById('orStayFrom')?.value              || '';
        const stayTo        = document.getElementById('orStayTo')?.value                || '';
        const operationName = document.getElementById('orOperationName')?.value         || '-';
        const surgeonName   = document.getElementById('orSurgeonName')?.value           || '-';
        const days          = parseInt(document.getElementById('orDaysCount')?.textContent) || 0;
        const lines         = getServiceLines();
        const total         = lines.reduce((s, l) => s + l.value, 0);

        const dateStr  = billDate !== '-' ? new Date(billDate).toLocaleDateString('ar-EG', { year:'numeric', month:'long', day:'numeric' }) : '-';
        const fromStr  = stayFrom ? new Date(stayFrom).toLocaleDateString('ar-EG') : '-';
        const toStr    = stayTo   ? new Date(stayTo).toLocaleDateString('ar-EG')   : '-';
        const scale    = forPrint ? '' : 'transform:scale(0.72);transform-origin:top center;';

        return `
        <div id="orBillDoc" dir="rtl" style="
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

            <!-- TITLE BAR — surgical green theme -->
            <div style="
                background:linear-gradient(135deg,#064e3b,#065f46,#047857);
                color:#fff;text-align:center;padding:5mm 0;
                border-radius:4mm;margin-bottom:2mm;
                position:relative;overflow:hidden;
            ">
                <!-- decorative cross marks -->
                <div style="position:absolute;top:3mm;right:6mm;font-size:14pt;opacity:0.18;">✚</div>
                <div style="position:absolute;top:3mm;left:6mm;font-size:14pt;opacity:0.18;">✚</div>
                <div style="font-size:16pt;font-weight:bold;letter-spacing:1px;">فاتورة حساب مريض غرفة العمليات</div>
                <div style="font-size:9pt;opacity:.85;margin-top:2mm;">Operating Room — O.R Final Bill</div>
            </div>

            <!-- O.R BADGE BAR -->
            <div style="
                background:#ecfdf5;border:1.5px solid #6ee7b7;
                border-radius:3mm;padding:2.5mm 5mm;margin-bottom:5mm;
                display:flex;align-items:center;justify-content:center;gap:8mm;
                font-size:9pt;color:#065f46;font-weight:600;
            ">
                <span>🔪 اسم العملية: <strong>${operationName}</strong></span>
                <span style="border-right:1px solid #6ee7b7;height:1em;"></span>
                <span>👨‍⚕️ الجراح: <strong>${surgeonName}</strong></span>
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
                            <tr><td style="color:#555;padding:1.5mm 0;width:40%;">رقم الفاتورة:</td><td style="font-weight:bold;padding:1.5mm 0;color:#064e3b;">${billNo}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">تاريخ الفاتورة:</td><td style="font-weight:bold;padding:1.5mm 0;">${dateStr}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">فترة الإقامة:</td><td style="font-weight:bold;padding:1.5mm 0;">${fromStr} → ${toStr}</td></tr>
                            <tr><td style="color:#555;padding:1.5mm 0;">عدد أيام الإقامة:</td><td style="font-weight:bold;padding:1.5mm 0;color:#064e3b;">${days} يوم</td></tr>
                        </table>
                    </td>
                </tr>
            </table>

            <!-- SERVICES TABLE — green header -->
            <table style="width:100%;border-collapse:collapse;margin-bottom:5mm;font-size:10pt;">
                <thead>
                    <tr style="background:linear-gradient(90deg,#064e3b,#047857);color:#fff;">
                        <th style="padding:3mm 4mm;text-align:right;">الخدمة / البيان</th>
                        <th style="padding:3mm 4mm;text-align:left;width:35mm;">القيمة (ج.م)</th>
                    </tr>
                </thead>
                <tbody>
                    ${lines.map((l, i) => `
                    <tr style="background:${i%2===0?'#f0fdf4':'#fff'};border-bottom:1px solid #d1fae5;">
                        <td style="padding:2.5mm 4mm;">${l.name}</td>
                        <td style="padding:2.5mm 4mm;text-align:left;font-weight:600;">${l.value.toLocaleString('ar-EG')}</td>
                    </tr>`).join('')}
                    ${lines.length===0?'<tr><td colspan="2" style="padding:6mm;text-align:center;color:#999;">لا توجد خدمات محددة</td></tr>':''}
                </tbody>
                <tfoot>
                    <tr style="background:linear-gradient(90deg,#064e3b,#047857);color:#fff;font-size:12pt;font-weight:bold;">
                        <td style="padding:4mm 4mm;border-top:2px solid #064e3b;">الإجمالي</td>
                        <td style="padding:4mm 4mm;text-align:left;border-top:2px solid #064e3b;">${total.toLocaleString('ar-EG')} ج.م</td>
                    </tr>
                </tfoot>
            </table>

            <!-- AMOUNT IN WORDS -->
            <div style="border:1px solid #6ee7b7;border-radius:3mm;padding:3mm 5mm;font-size:9.5pt;background:#ecfdf5;margin-bottom:6mm;color:#064e3b;">
                <strong>المبلغ الإجمالي:</strong>
                ${numberToArabicWords(total)} جنيهاً مصرياً فقط لا غير
            </div>

            <!-- SIGNATURES — same 4-column layout as ICU bill -->
            <div style="margin-top:auto;padding-top:8mm;border-top:1.5px solid #6ee7b7;flex-shrink:0;">
                <div style="text-align:center;font-size:8pt;color:#666;margin-bottom:3mm;"><strong>التوقيعات</strong></div>
                <table style="width:100%;border-collapse:collapse;font-size:8.5pt;text-align:center;">
                    <tr>
                        <!-- col0: rightmost — stamp -->
                        <td style="width:25%;padding:0 3mm;vertical-align:bottom;">
                            <div style="height:20mm;border:1px dashed #ccc;border-radius:2mm;margin-bottom:2mm;display:flex;align-items:center;justify-content:center;color:#aaa;font-size:7pt;">
                                <span>ختم المستشفى</span>
                            </div>
                            <div style="border-top:2px solid #064e3b;padding-top:2.5mm;font-weight:bold;color:#064e3b;font-size:9pt;">
                                يعتمد مدير المستشفى
                            </div>
                        </td>
                        <!-- col1: sig2 -->
                        <td style="width:25%;padding:0 3mm;vertical-align:bottom;border-right:1px dashed #ddd;">
                            <div style="height:20mm;border:1px dashed #eee;border-radius:2mm;margin-bottom:2mm;"></div>
                            <div style="border-top:2px solid #064e3b;padding-top:2.5mm;font-weight:bold;color:#064e3b;font-size:9pt;">
                                موظف حسابات المرضى
                            </div>
                        </td>
                        <!-- col2: sig1 -->
                        <td style="width:25%;padding:0 3mm;vertical-align:bottom;border-right:1px dashed #ddd;">
                            <div style="height:20mm;border:1px dashed #eee;border-radius:2mm;margin-bottom:2mm;"></div>
                            <div style="border-top:2px solid #064e3b;padding-top:2.5mm;font-weight:bold;color:#064e3b;font-size:9pt;">
                                رئيس حسابات المرضى
                            </div>
                        </td>
                        <!-- col3: leftmost — sig3 -->
                        <td style="width:25%;padding:0 3mm;vertical-align:bottom;border-right:1px dashed #ddd;">
                            <div style="height:20mm;border:1px dashed #eee;border-radius:2mm;margin-bottom:2mm;"></div>
                            <div style="border-top:2px solid #064e3b;padding-top:2.5mm;font-weight:bold;color:#064e3b;font-size:9pt;">
                                مدير الشئون المالية والإدارية
                            </div>
                        </td>
                    </tr>
                </table>
            </div>

            <!-- FOOTER -->
            <div style="text-align:center;margin-top:5mm;font-size:7.5pt;color:#aaa;border-top:1px solid #eee;padding-top:2mm;">
                هذه الفاتورة صادرة من نظام إدارة الإيرادات — O.R Billing System
            </div>
        </div>`;
    }

    /* ─── Preview ───────────────────────────────────────────────────────────── */
    window.orPreviewBill = function () {
        const preview = document.getElementById('orBillPreview');
        if (preview) { preview.innerHTML = buildBillHTML(false); preview.scrollIntoView({ behavior:'smooth', block:'start' }); }
        orUpdateTotals();
    };

    window.orRenderPreview = function () {
        const preview = document.getElementById('orBillPreview');
        if (preview && document.getElementById('orPtName')?.textContent !== '-')
            preview.innerHTML = buildBillHTML(false);
        orUpdateTotals();
    };

    /* ═══════════════════════════════════════════════════════════════════════
       LIBRARY LOADER
    ═══════════════════════════════════════════════════════════════════════ */
    async function _ensureLib(url, globalCheck, timeout = 15000) {
        if (globalCheck()) return;
        if (!document.querySelector(`script[src="${url}"]`)) {
            await new Promise((resolve, reject) => {
                const s  = document.createElement('script');
                s.src    = url;
                s.onload = resolve;
                s.onerror = () => reject(new Error(`Failed to load script: ${url}`));
                document.head.appendChild(s);
            });
        }
        const start = Date.now();
        while (!globalCheck()) {
            if (Date.now() - start > timeout) throw new Error(`Timed out waiting for global from: ${url}`);
            await new Promise(r => setTimeout(r, 80));
        }
    }

    /* ═══════════════════════════════════════════════════════════════════════
       SIGN BUTTON
    ═══════════════════════════════════════════════════════════════════════ */
    window.orSignBill = async function () {
        const ptName = document.getElementById('orPtName')?.textContent;
        if (!ptName || ptName === '-') {
            if (window.showToast) window.showToast('⚠️ يرجى اختيار مريض أولاً قبل التوقيع', 'warning');
            return;
        }
        const signBtn  = document.getElementById('orSignBtn');
        const origHTML = signBtn?.innerHTML;
        try {
            if (signBtn) { signBtn.disabled = true; signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري التهيئة...'; }

            if (!_sigStore.loaded) {
                if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري تحميل التوقيعات...';
                await _loadSignaturesFromSupabase();
            }
            if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري تحميل المكتبات...';
            await Promise.all([
                _ensureLib('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js', () => typeof window.html2canvas === 'function'),
                _ensureLib('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',         () => !!(window.jspdf && window.jspdf.jsPDF)),
                _ensureLib('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js',        () => !!(window.PDFLib && window.PDFLib.PDFDocument)),
            ]);

            if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري إنشاء الفاتورة...';

            // Keep the clone fully opaque (opacity:1 — html2canvas actually
            // applies CSS opacity, so opacity:0 captured as blank) AND keep
            // it the topmost thing in paint order (nothing stacked above it —
            // a "capture mask" on top caused the Arabic header to render as
            // disconnected isolated letters, same as any negative z-index
            // does, since the browser skips proper glyph shaping for
            // elements hidden behind another paint layer). Off-screen
            // horizontally is enough to keep it invisible to the user.
            const clone = document.createElement('div');
            clone.style.cssText = 'position:fixed;top:0;left:-9999px;width:794px;background:#fff;z-index:99999;opacity:1;pointer-events:none;';
            clone.innerHTML = buildBillHTML(true);
            document.body.appendChild(clone);

            const imgs = clone.querySelectorAll('img');
            await Promise.all(Array.from(imgs).map(img =>
                img.complete ? Promise.resolve() :
                new Promise(r => { img.onload = r; img.onerror = r; })
            ));
            try { await document.fonts.ready; } catch (_) {}
            await new Promise(r => setTimeout(r, 350));

            let canvas;
            try {
                canvas = await window.html2canvas(clone, {
                    scale: 2, useCORS: true, allowTaint: false,
                    logging: false, backgroundColor: '#ffffff', windowWidth: 794,
                });
            } finally {
                document.body.removeChild(clone);
            }

            if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري بناء PDF...';
            const { jsPDF } = window.jspdf;
            const pdf     = new jsPDF({ unit:'mm', format:'a4', orientation:'portrait' });
            const imgData = canvas.toDataURL('image/jpeg', 0.97);
            const pageW   = pdf.internal.pageSize.getWidth();
            const pageH   = pdf.internal.pageSize.getHeight();
            pdf.addImage(imgData, 'JPEG', 0, 0, pageW, pageH, '', 'FAST');
            const pdfBlob = pdf.output('blob');

            if (signBtn) signBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري إضافة التوقيعات...';
            const signedBlob = await _applySignaturesToPDF(pdfBlob);

            const billNo   = document.getElementById('orBillNumber')?.value || 'OR';
            const filename = `فاتورة_OR_${ptName.replace(/\s+/g,'_')}_${billNo}_موقعة.pdf`;
            const url = URL.createObjectURL(signedBlob);
            const a   = document.createElement('a');
            a.href = url; a.download = filename;
            document.body.appendChild(a); a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            if (window.showToast) window.showToast('✅ تم التوقيع والتنزيل بنجاح', 'success');
        } catch (err) {
            console.error('OR sign error:', err);
            if (err.message && err.message.includes('signatures')) _sigStore.loaded = false;
            if (window.showToast) window.showToast(`❌ فشل التوقيع: ${err.message}`, 'error');
        } finally {
            if (signBtn) { signBtn.disabled = false; signBtn.innerHTML = origHTML || '<i class="ri-pen-nib-line"></i> توقيع وتنزيل'; }
        }
    };

    /* ─── PDF-lib signature overlay ────────────────────────────────────────── */
    async function _applySignaturesToPDF(pdfBlob) {
        const { PDFDocument } = window.PDFLib;
        const pdfDoc   = await PDFDocument.load(await pdfBlob.arrayBuffer());
        const pages    = pdfDoc.getPages();
        const page     = pages[pages.length - 1];
        const { width, height } = page.getSize();

        const SIG_W          = 125;
        const SIG_H          = 52;
        const STAMP_SIZE     = 105;
        const SIG_BOTTOM_Y   = 85;
        const STAMP_BOTTOM_Y = 75;

        const COL = {
            stamp: width * 0.875,
            sig2:  width * 0.625,
            sig1:  width * 0.375,
            sig3:  width * 0.125,
        };

        async function drawSig(bytes, cx, bottomY, w, h, opacity = 0.88) {
            const img  = await pdfDoc.embedPng(bytes);
            const dims = img.scaleToFit(w, h);
            page.drawImage(img, { x: cx - dims.width / 2, y: bottomY, width: dims.width, height: dims.height, opacity });
        }

        await drawSig(_sigStore.sig4,  COL.stamp, SIG_BOTTOM_Y,   SIG_W,      SIG_H);
        await drawSig(_sigStore.stamp, COL.stamp, STAMP_BOTTOM_Y, STAMP_SIZE, STAMP_SIZE, 1.0);
        await drawSig(_sigStore.sig2,  COL.sig2,  SIG_BOTTOM_Y,   SIG_W,      SIG_H);
        await drawSig(_sigStore.sig1,  COL.sig1,  SIG_BOTTOM_Y,   SIG_W,      SIG_H);
        await drawSig(_sigStore.sig3,  COL.sig3,  SIG_BOTTOM_Y,   SIG_W,      SIG_H);

        return new Blob([await pdfDoc.save()], { type: 'application/pdf' });
    }

    /* ─── Clear signature cache ─────────────────────────────────────────────── */
    window.orClearSignatures = function () {
        Object.keys(_sigStore.names).forEach(k => { _sigStore[k] = null; });
        _sigStore.loaded = false;
        if (window.showToast) window.showToast('🔄 تم مسح ذاكرة التوقيعات', 'info');
    };

    /* ─── Reset ─────────────────────────────────────────────────────────────── */
    window.orResetBill = function () {
        document.getElementById('orPatientSearch').value = '';
        document.getElementById('orPatientInfo').classList.add('hidden');
        document.getElementById('orPtName').textContent     = '-';
        document.getElementById('orPtNid').textContent      = '-';
        document.getElementById('orPtFile').textContent     = '-';
        document.getElementById('orPtFinState').textContent = '-';
        const _fsel = document.getElementById('orFinStateOverride');
        if (_fsel) _fsel.value = '';
        document.getElementById('orStayFrom').value      = '';
        document.getElementById('orStayTo').value        = '';
        document.getElementById('orOperationName').value = '';
        document.getElementById('orSurgeonName').value   = '';
        document.getElementById('orDaysDisplay').classList.add('hidden');
        document.getElementById('orDaysCount').textContent = '0';
        document.getElementById('orStayValue').textContent = '0';
        document.getElementById('orBillDate').value   = new Date().toISOString().split('T')[0];
        document.getElementById('orBillNumber').value = 'OR-' + new Date().getFullYear() + '-' + String(billCounter++).padStart(4, '0');
        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk  = document.getElementById(`or_chk_${s.id}`);
            const inp  = document.getElementById(`or_inp_${s.id}`);
            const val  = document.getElementById(`or_val_${s.id}`);
            const calc = document.getElementById(`or_val_${s.id}_calc`);
            const sess = document.getElementById(`or_sess_${s.id}`);
            const days = document.getElementById(`or_days_${s.id}`);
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
                if (days) days.value = '';
            }
        });
        customServices = [];
        const ctr = document.getElementById('orCustomServices');
        if (ctr) ctr.innerHTML = '';
        document.getElementById('orGrandTotal').textContent = '0 ج.م';
        document.getElementById('orBillPreview').innerHTML  =
            '<div class="text-center text-gray-400 py-20 text-sm">ابحث عن مريض واملأ البيانات لتظهر المعاينة</div>';
        if (window.showToast) window.showToast('تم تفريغ الفاتورة', 'info');
        _editingBillId = null;
        orRenderLog();
        const saveBtn = document.getElementById('orSaveBtn');
        if (saveBtn) saveBtn.innerHTML = '<i class="ri-save-line"></i> حفظ السجل';
    };

    /* ─── Bills log state ───────────────────────────────────────────────────── */
    let _logAllRows = [], _logFiltered = [], _logPage = 1;
    let _editingBillId = null, _pendingDeleteId = null;
    const LOG_PAGE_SIZE = 15;

    // Admin status is cached (it's read synchronously all over the render code)
    // and refreshed asynchronously against the app's real role source, mirroring
    // the revenue module's _loadRole(): window.getSharedRole() first, then the
    // currentUserRole/localStorage cache, then a legacy currentUser.role read as
    // a last resort so nothing breaks if none of the above exist yet.
    let _isAdminCached = false;

    function orIsAdmin() {
        return _isAdminCached;
    }

    async function orRefreshAdminStatus() {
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
            console.error('OR admin-status check failed:', e);
            _isAdminCached = false;
        }
        orRenderLog();
    }

    /* ─── Collect form state ────────────────────────────────────────────────── */
    function orCollectFormState() {
        const days  = parseInt(document.getElementById('orDaysCount')?.textContent) || 0;
        const lines = getServiceLines();
        const cs    = {};
        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk = document.getElementById('or_chk_' + s.id);
            if (chk && chk.checked)
                cs[s.id] = {
                    value:    parseFloat(document.getElementById('or_val_'  + s.id)?.value) || 0,
                    sessions: parseInt(document.getElementById('or_sess_' + s.id)?.value)   || 0,
                };
        });
        return {
            bill_number:      document.getElementById('orBillNumber')?.value         || '',
            bill_date:        document.getElementById('orBillDate')?.value            || '',
            patient_name:     document.getElementById('orPtName')?.textContent       || '',
            patient_nid:      document.getElementById('orPtNid')?.textContent        || '',
            patient_file:     document.getElementById('orPtFile')?.textContent       || '',
            financial_state:  document.getElementById('orFinStateOverride')?.value
                           || document.getElementById('orPtFinState')?.textContent   || '',
            stay_from:        document.getElementById('orStayFrom')?.value || null,
            stay_to:          document.getElementById('orStayTo')?.value   || null,
            stay_days:        days,
            operation_name:   document.getElementById('orOperationName')?.value      || '',
            surgeon_name:     document.getElementById('orSurgeonName')?.value        || '',
            services:         lines,
            custom_services:  customServices.filter(Boolean),
            checked_services: cs,
            grand_total:      lines.reduce((s, l) => s + l.value, 0),
        };
    }

    /* ─── Save / update bill ────────────────────────────────────────────────── */
    window.orSaveBill = async function () {
        const ptName = document.getElementById('orPtName')?.textContent;
        if (!ptName || ptName === '-') {
            if (window.showToast) window.showToast('⚠️ يرجى اختيار مريض أولاً قبل الحفظ', 'warning');
            return;
        }
        const saveBtn  = document.getElementById('orSaveBtn');
        const origHTML = saveBtn ? saveBtn.innerHTML : '';
        try {
            if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = '<i class="ri-loader-4-line animate-spin"></i> جاري الحفظ...'; }
            const state   = orCollectFormState();
            const headers = Object.assign({}, window.getHeaders ? window.getHeaders() : {}, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' });
            const u       = window.currentUser || window.user;
            const uname   = window.currentUserProfile?.full_name
                         || window.currentUser?.user?.email?.split('@')[0]
                         || (u && (u.name || u.email || u.username))
                         || 'غير معروف';

            const payload = {
                bill_number: state.bill_number, bill_date: state.bill_date || null,
                patient_name: state.patient_name, patient_nid: state.patient_nid,
                patient_file: state.patient_file, financial_state: state.financial_state,
                stay_from: state.stay_from || null, stay_to: state.stay_to || null,
                stay_days: state.stay_days,
                operation_name: state.operation_name, surgeon_name: state.surgeon_name,
                services: state.services, custom_services: state.custom_services,
                checked_services: state.checked_services, grand_total: state.grand_total,
            };

            if (_editingBillId) {
                const res = await fetch(SUPABASE_URL + '/rest/v1/or_bills?id=eq.' + _editingBillId, {
                    method: 'PATCH', headers,
                    body: JSON.stringify({ ...payload, updated_by: uname })
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                if (window.showToast) window.showToast('✅ تم تحديث الفاتورة بنجاح', 'success');
                _editingBillId = null;
                if (saveBtn) saveBtn.innerHTML = '<i class="ri-save-line"></i> حفظ السجل';
            } else {
                const res = await fetch(SUPABASE_URL + '/rest/v1/or_bills', {
                    method: 'POST', headers,
                    body: JSON.stringify({ ...payload, created_by: uname, updated_by: uname })
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                if (window.showToast) window.showToast('✅ تم حفظ الفاتورة في السجل', 'success');
            }
            await orLoadBillsLog();
        } catch (err) {
            console.error('OR save error:', err);
            if (window.showToast) window.showToast('❌ فشل الحفظ: ' + err.message, 'error');
        } finally {
            if (saveBtn) { saveBtn.disabled = false; if (!_editingBillId) saveBtn.innerHTML = origHTML || '<i class="ri-save-line"></i> حفظ السجل'; }
        }
    };

    /* ─── Load bills log ────────────────────────────────────────────────────── */
    window.orLoadBillsLog = async function () {
        const tbody = document.getElementById('orBillsLogBody');
        if (!tbody) return;
        tbody.innerHTML = '<tr><td colspan="11" class="text-center py-8 text-gray-400 text-sm"><i class="ri-loader-4-line animate-spin text-xl block mb-2"></i>جاري التحميل...</td></tr>';
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const res     = await fetch(SUPABASE_URL + '/rest/v1/or_bills?select=*&order=created_at.desc&limit=500', { headers });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            _logAllRows = await res.json();
            _logPage    = 1;
            orPopulateUserFilter();
            orFilterLog();
            orRefreshAdminStatus();
        } catch (err) {
            console.error('OR log load:', err);
            if (tbody) tbody.innerHTML = '<tr><td colspan="11" class="text-center py-8 text-red-400">❌ ' + err.message + '</td></tr>';
        }
    };

    /* ─── Populate "filter by user" dropdown from the loaded bills ─────────── */
    function orPopulateUserFilter() {
        const sel = document.getElementById('orLogUserFilter');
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

    window.orFilterLog = function () {
        const q       = ((document.getElementById('orLogSearch') || {}).value || '').trim().toLowerCase();
        const userSel = (document.getElementById('orLogUserFilter') || {}).value || '';
        _logFiltered = _logAllRows.filter(r => {
            const matchesText = !q ||
                (r.patient_name   || '').toLowerCase().includes(q) ||
                (r.bill_number    || '').toLowerCase().includes(q) ||
                (r.patient_nid    || '').includes(q) ||
                (r.patient_file   || '').toLowerCase().includes(q) ||
                (r.operation_name || '').toLowerCase().includes(q);
            const matchesUser = !userSel || r.created_by === userSel || r.updated_by === userSel;
            return matchesText && matchesUser;
        });
        _logPage = 1;
        orRenderLog();
    };

    function orRenderLog() {
        const tbody = document.getElementById('orBillsLogBody');
        if (!tbody) return;
        const total = _logFiltered.length;
        const pages = Math.max(1, Math.ceil(total / LOG_PAGE_SIZE));
        _logPage    = Math.min(_logPage, pages);
        const start = (_logPage - 1) * LOG_PAGE_SIZE;
        const slice = _logFiltered.slice(start, start + LOG_PAGE_SIZE);

        if (!slice.length) {
            tbody.innerHTML = '<tr><td colspan="11" class="text-center py-10 text-gray-400 text-sm">لا توجد فواتير محفوظة</td></tr>';
            const pg = document.getElementById('orLogPager');
            if (pg) pg.classList.add('hidden');
            return;
        }

        const isAdmin = orIsAdmin();
        tbody.innerHTML = slice.map((r, idx) => {
            const editing     = (_editingBillId === r.id);
            const rowBg       = editing ? 'bg-amber-50 border-r-4 border-amber-400' : (idx%2===0?'bg-white':'bg-slate-50');
            const tfmt        = (parseFloat(r.grand_total)||0).toLocaleString('ar-EG');
            const saved       = r.created_at ? new Date(r.created_at).toLocaleDateString('ar-EG') : '-';
            const sfrom       = r.stay_from  ? new Date(r.stay_from).toLocaleDateString('ar-EG')  : '-';
            const sto         = r.stay_to    ? new Date(r.stay_to).toLocaleDateString('ar-EG')    : '-';
            const editBtnCls  = editing ? 'bg-amber-500 text-white' : 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200';
            const editBtn     = `<button onclick="orLoadBillForEdit('${r.id}')"
                class="px-2.5 py-1 rounded-lg text-xs font-medium transition flex items-center gap-1 ${editBtnCls}"
                title="${editing?'إلغاء التعديل':'تحميل للتعديل'}">
                <i class="${editing?'ri-close-line':'ri-edit-line'}"></i>${editing?'إلغاء':'تعديل'}</button>`;
            const safeBN  = (r.bill_number  ||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'");
            const safePT  = (r.patient_name ||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'");
            const delBtn  = isAdmin
                ? `<button onclick="orRequestDelete('${r.id}','${safeBN}','${safePT}')"
                    class="px-2.5 py-1 rounded-lg bg-red-100 text-red-600 text-xs font-medium hover:bg-red-200 transition flex items-center gap-1">
                    <i class="ri-delete-bin-line"></i> حذف</button>` : '';
            return `<tr class="${rowBg} border-b border-gray-100 hover:bg-emerald-50 transition text-sm">
                <td class="px-4 py-3 font-mono text-emerald-700 font-semibold">${r.bill_number||'-'}</td>
                <td class="px-4 py-3 font-medium">${r.patient_name||'-'}</td>
                <td class="px-4 py-3 text-gray-500 font-mono text-xs">${r.patient_nid||'-'}</td>
                <td class="px-4 py-3 text-gray-600 text-xs">${r.operation_name||'-'}</td>
                <td class="px-4 py-3 text-gray-600">${sfrom}</td>
                <td class="px-4 py-3 text-gray-600">${sto}</td>
                <td class="px-4 py-3 text-center font-semibold text-emerald-700">${r.stay_days??'-'}</td>
                <td class="px-4 py-3 font-bold text-emerald-700">${tfmt}</td>
                <td class="px-4 py-3 text-gray-500 text-xs">${saved}</td>
                <td class="px-4 py-3 text-gray-500 text-xs">${r.updated_by||r.created_by||'-'}</td>
                <td class="px-4 py-3"><div class="flex gap-2 items-center justify-center">${editBtn}${delBtn}</div></td>
            </tr>`;
        }).join('');

        const pager = document.getElementById('orLogPager');
        const cEl   = document.getElementById('orLogCount');
        const pLbl  = document.getElementById('orLogPageLabel');
        const prevB = document.getElementById('orLogPrev');
        const nextB = document.getElementById('orLogNext');
        if (pager) {
            pager.classList.remove('hidden');
            if (cEl)  cEl.textContent  = 'إجمالي السجلات: ' + total;
            if (pLbl) pLbl.textContent = 'صفحة ' + _logPage + ' / ' + pages;
            if (prevB) prevB.disabled  = (_logPage <= 1);
            if (nextB) nextB.disabled  = (_logPage >= pages);
        }
    }

    window.orLogPage = function (delta) {
        const pages = Math.ceil(_logFiltered.length / LOG_PAGE_SIZE);
        _logPage    = Math.max(1, Math.min(pages, _logPage + delta));
        orRenderLog();
    };

    /* ─── Excel export (exports exactly what orFilterLog currently shows) ──── */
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

    function orCountBillItems(r) {
        let n = 0;
        if (r.stay_days) n++;
        n += Object.keys(r.checked_services || {}).length;
        n += (r.custom_services || []).filter(c => c && c.name).length;
        return n;
    }

    // Rebuilds a clean {name, qty, unitPrice, total} breakdown per bill from the
    // saved checked_services + custom_services, using the SERVICES catalogue for
    // rates/types (rather than re-parsing the human-readable service labels).
    function orBuildItemBreakdown(r) {
        const items = [];
        if (r.stay_days) {
            items.push({ name: 'الإقامة', qty: r.stay_days, unitPrice: 390, total: r.stay_days * 390 });
        }
        const cs = r.checked_services || {};
        Object.keys(cs).forEach(sid => {
            const svc = SERVICES.find(s => s.id === sid);
            if (!svc) return;
            const data = cs[sid] || {};
            if (svc.type === 'free') {
                items.push({ name: svc.name, qty: 1, unitPrice: data.value || 0, total: data.value || 0 });
            } else if (svc.type === 'per_day' && svc.customDays) {
                const qty = svc.rate > 0 ? Math.round((data.value || 0) / svc.rate) : 0;
                items.push({ name: svc.name, qty, unitPrice: svc.rate, total: data.value || 0 });
            } else if (svc.type === 'per_day') {
                items.push({ name: svc.name, qty: r.stay_days || 0, unitPrice: svc.rate, total: data.value || 0 });
            } else if (svc.type === 'per_sess') {
                items.push({ name: svc.name, qty: data.sessions || 0, unitPrice: svc.rate, total: data.value || 0 });
            }
        });
        (r.custom_services || []).forEach(c => {
            if (!c || !c.name) return;
            items.push({ name: c.name, qty: 1, unitPrice: c.value || 0, total: c.value || 0 });
        });
        return items;
    }

    window.orExportBillsExcel = async function () {
        if (!_logFiltered.length) {
            if (window.showToast) window.showToast('⚠️ لا توجد بيانات لتصديرها — عدّل الفلتر أو اضغط بحث أولاً', 'warning');
            return;
        }
        try {
            await _ensureXLSXLoaded();

            const summaryRows = _logFiltered.map(r => ({
                'رقم الفاتورة':       r.bill_number || '',
                'رقم الملف':         r.patient_file || '',
                'الرقم القومي':      r.patient_nid || '',
                'اسم المريض':        r.patient_name || '',
                'عدد الأصناف':       orCountBillItems(r),
                'من تاريخ':          r.stay_from || '',
                'إلى تاريخ':         r.stay_to || '',
                'عدد أيام الإقامة':  r.stay_days || 0,
                'الإجمالي (ج.م)':    parseFloat(r.grand_total) || 0,
                'تاريخ الحفظ':       r.created_at ? new Date(r.created_at).toLocaleString('ar-EG') : '',
                'بواسطة':            r.updated_by || r.created_by || '',
            }));

            const detailRows = [];
            _logFiltered.forEach(r => {
                orBuildItemBreakdown(r).forEach(item => {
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
            const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
            XLSX.writeFile(wb, `فواتير_غرفة_العمليات_${stamp}.xlsx`);
            if (window.showToast) window.showToast('✅ تم تصدير ' + _logFiltered.length + ' فاتورة إلى Excel', 'success');
        } catch (err) {
            console.error('OR excel export error:', err);
            if (window.showToast) window.showToast('❌ فشل التصدير: ' + err.message, 'error');
        }
    };

    /* ─── Load bill for edit ────────────────────────────────────────────────── */
    window.orLoadBillForEdit = function (id) {
        let row = null;
        for (let i = 0; i < _logAllRows.length; i++) { if (_logAllRows[i].id === id) { row = _logAllRows[i]; break; } }
        if (!row) return;
        if (_editingBillId === id) {
            _editingBillId = null; orRenderLog();
            const sb = document.getElementById('orSaveBtn');
            if (sb) sb.innerHTML = '<i class="ri-save-line"></i> حفظ السجل';
            if (window.showToast) window.showToast('تم إلغاء وضع التعديل', 'info');
            return;
        }
        _editingBillId = id;
        const setTxt = (eid, v) => { const e = document.getElementById(eid); if (e) e.textContent = v||'-'; };
        const setVal = (eid, v) => { const e = document.getElementById(eid); if (e) e.value = v||''; };
        const ps = document.getElementById('orPatientSearch'); if (ps) ps.value = row.patient_name||'';
        setTxt('orPtName', row.patient_name); setTxt('orPtNid', row.patient_nid);
        setTxt('orPtFile', row.patient_file); setTxt('orPtFinState', row.financial_state);
        const _editSel = document.getElementById('orFinStateOverride');
        if (_editSel && row.financial_state) {
            let _matched = false;
            for (let i = 0; i < _editSel.options.length; i++) {
                if (_editSel.options[i].value === row.financial_state) { _editSel.value = row.financial_state; _matched = true; break; }
            }
            if (!_matched) {
                const _opt = document.createElement('option');
                _opt.value = row.financial_state; _opt.textContent = row.financial_state;
                _editSel.appendChild(_opt); _editSel.value = row.financial_state;
            }
        }
        const pi = document.getElementById('orPatientInfo'); if (pi) pi.classList.remove('hidden');
        setVal('orBillNumber',    row.bill_number);
        setVal('orBillDate',      row.bill_date);
        setVal('orStayFrom',      row.stay_from);
        setVal('orStayTo',        row.stay_to);
        setVal('orOperationName', row.operation_name);
        setVal('orSurgeonName',   row.surgeon_name);

        // Reset all services first
        SERVICES.filter(s => s.type !== 'stay').forEach(s => {
            const chk  = document.getElementById('or_chk_'+s.id),
                  inp  = document.getElementById('or_inp_'+s.id),
                  val  = document.getElementById('or_val_'+s.id),
                  calc = document.getElementById('or_val_'+s.id+'_calc'),
                  sess = document.getElementById('or_sess_'+s.id);
            if (chk)  chk.checked = false;
            if (inp)  inp.classList.add('hidden');
            if (val)  val.value = '';
            if (calc) calc.textContent = '0 ج.م';
            if (sess) sess.value = '';
        });
        if (row.stay_from && row.stay_to) orCalcDays();

        // Restore checked services
        const cs = row.checked_services || {};
        Object.keys(cs).forEach(sid => {
            const data = cs[sid];
            const chk  = document.getElementById('or_chk_'+sid),
                  inp  = document.getElementById('or_inp_'+sid),
                  val  = document.getElementById('or_val_'+sid),
                  sess = document.getElementById('or_sess_'+sid);
            let svc = null;
            for (let i = 0; i < SERVICES.length; i++) if (SERVICES[i].id === sid) { svc = SERVICES[i]; break; }
            if (!chk) return;
            chk.checked = true;
            if (inp) inp.classList.remove('hidden');
            if (svc && svc.type === 'free'     && val)  val.value = data.value||'';
            if (svc && svc.type === 'per_sess' && sess) { sess.value = data.sessions||''; orCalcSessions(sid, svc.rate); }
            if (svc && svc.customDays) {
                const daysEl      = document.getElementById('or_days_'+sid);
                const storedVal   = parseFloat(data.value) || 0;
                const restoredDays = svc.rate > 0 ? Math.round(storedVal / svc.rate) : 0;
                if (daysEl) daysEl.value = restoredDays || '';
            }
        });

        // Restore custom services
        customServices = [];
        const ctr = document.getElementById('orCustomServices');
        if (ctr) ctr.innerHTML = '';
        (row.custom_services||[]).forEach(item => {
            if (!item || !item.name) return;
            const idx   = customServices.length;
            customServices.push({ name: item.name, value: item.value||0 });
            const rowEl = document.createElement('div');
            rowEl.id        = 'orCustomRow_'+idx;
            rowEl.className = 'flex gap-2 items-center';
            rowEl.innerHTML = `<input type="text" placeholder="اسم الخدمة" value="${escQ(item.name)}" class="flex-1 p-2 border rounded-lg text-sm" oninput="orUpdateCustom(${idx},'name',this.value)">
                <input type="number" min="0" step="0.01" placeholder="القيمة (ج.م)" value="${item.value||0}" class="w-28 p-2 border rounded-lg text-sm" oninput="orUpdateCustom(${idx},'value',this.value)">
                <button onclick="orRemoveCustom(${idx})" class="text-red-400 hover:text-red-600 text-lg leading-none">✕</button>`;
            if (ctr) ctr.appendChild(rowEl);
        });

        orUpdateTotals(); orRenderPreview(); orRenderLog();
        const sb = document.getElementById('orSaveBtn');
        if (sb) sb.innerHTML = '<i class="ri-save-line"></i> حفظ التعديلات';
        const sec = document.getElementById('orBillSection');
        if (sec) sec.scrollIntoView({ behavior:'smooth', block:'start' });
        if (window.showToast) window.showToast('📝 تم تحميل فاتورة '+(row.bill_number||'')+' للتعديل', 'info');
    };

    /* ─── Delete flow ───────────────────────────────────────────────────────── */
    window.orRequestDelete = function (id, billNum, patientName) {
        if (!orIsAdmin()) { if (window.showToast) window.showToast('❌ صلاحية الحذف للمدير فقط', 'error'); return; }
        _pendingDeleteId = id;
        const msg = document.getElementById('orDeleteMsg');
        if (msg) msg.textContent = `هل أنت متأكد من حذف فاتورة رقم "${billNum}" للمريض "${patientName}"؟ لا يمكن التراجع عن هذا الإجراء.`;
        const selEl = document.getElementById('orDeleteReasonSelect');
        if (selEl) selEl.value = '';
        const txtEl = document.getElementById('orDeleteReasonText');
        if (txtEl) txtEl.value = '';
        const modal = document.getElementById('orDeleteModal');
        if (modal) modal.classList.remove('hidden');
    };

    // Picking a canned reason fills the textarea (still editable); picking
    // "سبب آخر" just clears it so the admin can type their own from scratch.
    window.orHandleReasonSelect = function () {
        const sel = document.getElementById('orDeleteReasonSelect');
        const txt = document.getElementById('orDeleteReasonText');
        if (!sel || !txt) return;
        txt.value = (sel.value && sel.value !== '__other__') ? sel.value : '';
    };

    window.orCloseDeleteModal = function () {
        _pendingDeleteId = null;
        const modal = document.getElementById('orDeleteModal');
        if (modal) modal.classList.add('hidden');
    };

    window.orConfirmDelete = async function () {
        if (!_pendingDeleteId || !orIsAdmin()) { orCloseDeleteModal(); return; }

        // Reason is mandatory — validate BEFORE closing the modal so the admin
        // can fill it in without having to reopen the delete flow.
        const reasonEl = document.getElementById('orDeleteReasonText');
        const reason   = (reasonEl?.value || '').trim();
        if (!reason) {
            if (window.showToast) window.showToast('⚠️ يرجى إدخال سبب الحذف قبل التأكيد', 'warning');
            return;
        }

        const idToDelete = _pendingDeleteId;
        // Grab the full row now, before closing the modal clears any state.
        let row = null;
        for (let i = 0; i < _logAllRows.length; i++) { if (_logAllRows[i].id === idToDelete) { row = _logAllRows[i]; break; } }
        orCloseDeleteModal();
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
                };
                const archiveRes = await fetch(SUPABASE_URL + '/rest/v1/or_bills_deleted', {
                    method: 'POST', headers: archiveHeaders, body: JSON.stringify(archiveRow)
                });
                if (!archiveRes.ok) throw new Error('تعذر أرشفة الفاتورة قبل الحذف (HTTP ' + archiveRes.status + ')');
            }

            // ── Step 2: only now delete the live row ────────────────────────
            const res = await fetch(SUPABASE_URL + '/rest/v1/or_bills?id=eq.' + idToDelete, { method:'DELETE', headers });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            if (_editingBillId === idToDelete) {
                _editingBillId = null;
                const sb = document.getElementById('orSaveBtn');
                if (sb) sb.innerHTML = '<i class="ri-save-line"></i> حفظ السجل';
            }
            if (window.showToast) window.showToast('🗑️ تم حذف الفاتورة وحفظ نسخة منها في سجل الحذف', 'success');
            await orLoadBillsLog();
        } catch (err) {
            console.error('OR delete error:', err);
            if (window.showToast) window.showToast('❌ فشل الحذف — لم يتم الحذف حفاظاً على السجل: ' + err.message, 'error');
        }
    };

    /* ─── Arabic number words ───────────────────────────────────────────────── */
    function numberToArabicWords(n) {
        if (!n || n === 0) return 'صفر';
        const ones     = ['','واحد','اثنان','ثلاثة','أربعة','خمسة','ستة','سبعة','ثمانية','تسعة','عشرة','أحد عشر','اثنا عشر','ثلاثة عشر','أربعة عشر','خمسة عشر','ستة عشر','سبعة عشر','ثمانية عشر','تسعة عشر'];
        const tens     = ['','','عشرون','ثلاثون','أربعون','خمسون','ستون','سبعون','ثمانون','تسعون'];
        const hundreds = ['','مائة','مئتان','ثلاثمائة','أربعمائة','خمسمائة','ستمائة','سبعمائة','ثمانمائة','تسعمائة'];
        n = Math.round(n);
        if (n >= 1000000) return Math.floor(n/1000000) + ' مليون و' + numberToArabicWords(n % 1000000);
        if (n >= 1000) { const t=Math.floor(n/1000),r=n%1000; return (t===1?'ألف':t===2?'ألفان':ones[t]?ones[t]+' آلاف':t+' آلاف')+(r>0?' و'+numberToArabicWords(r):''); }
        if (n >= 100)  { const h=Math.floor(n/100),r=n%100; return hundreds[h]+(r>0?' و'+numberToArabicWords(r):''); }
        if (n >= 20)   { const t=Math.floor(n/10),o=n%10; return tens[t]+(o>0?' و'+ones[o]:''); }
        return ones[n] || String(n);
    }

    /* ─── Print styles ──────────────────────────────────────────────────────── */
    function injectPrintStyles() {
        if (document.getElementById('orBillPrintStyles')) return;
        const style = document.createElement('style');
        style.id    = 'orBillPrintStyles';
        style.textContent = `@media print { body > * { display:none !important; } #orBillPrintTarget { display:block !important; } }`;
        document.head.appendChild(style);
    }

    /* ─── Utility ───────────────────────────────────────────────────────────── */
    function escQ(s) { return String(s||'').replace(/'/g,"\\'").replace(/"/g,'&quot;'); }

    /* ─── Init ──────────────────────────────────────────────────────────────── */
    function init() {
        console.log('🔪 Initializing O.R Bill Module...');
        try {
            createSection();
            ['orUpdateTotals','orCalcDays','orCalcSessions','orToggleService',
             'orAddCustomService','orPreviewBill','orResetBill','orSearchPatient',
             'orSelectPatient','orRenderPreview','orSignBill','orSaveBill',
             'orLoadBillsLog','orFilterLog','orLogPage','orLoadBillForEdit',
             'orRequestDelete','orCloseDeleteModal','orConfirmDelete','orClearSignatures',
             'orExportBillsExcel','orHandleReasonSelect'
            ].forEach(fn => { window[fn] = window[fn]; });
            orRefreshAdminStatus();
            setTimeout(orLoadBillsLog, 400);
            console.log('✅ O.R Bill Module ready');
            window.orBillReady = true;
        } catch (e) {
            console.error('❌ O.R Bill Module failed:', e);
            window.orBillReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();