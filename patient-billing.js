/**
 * Patient Final Bill (Payslip) Module
 *
 * Lets a department supervisor assemble one consolidated bill for a patient:
 *   1. Pharmacy/services block — pulled automatically from RCM-authorized,
 *      not-yet-finalized prescription_orders. Read-only.
 *   2. Accommodation block — room grade + nights, per-category lines.
 *   3. Surgery block — room grade + complexity tier, one click fans out into
 *      OR fee + surgeon fee + assistant fee + anesthesia fee. Repeatable.
 *   4. Extras block — insurance deposit + flat-catalog search for anything else.
 *
 * Pricing tier (reference vs economy) resolved from:
 *   patients.financial_state => financial_categories.pricing_tier
 *
 * Prices loaded from DB table `service_item_price_variants` if it exists.
 * Falls back to EMBEDDED_PRICES constants (clearly marked as placeholders).
 *
 * Requires: patient-billing-schema.sql applied to Supabase before saving bills.
 * Economy price formula for flat items: public_price x 1.6
 */

(function () {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';

    // ── Fixed vocabulary ────────────────────────────────────────────────────
    const ROOM_GRADES = [
        'جناح رويال', 'جناح مميز', 'جناح عادي',
        'أولى فاخر', 'أولى ممتازة', 'أولى عادية',
        'ثانية فاخر', 'ثانية ممتازة', 'ثانية عادية'
    ];
    const ROOM_GRADES_WITH_THIRD = [...ROOM_GRADES, 'الدرجة الثالثة'];
    const COMPLEXITY_TIERS = [
        'متقدمة', 'ذات طابع خاص', 'مهارة خاصة', 'كبرى',
        'متوسطة', 'صغرى', 'بسيطة', 'أمراض باطنة'
    ];
    const NEWBORN_TIERS  = ['الدرجات الأولى والأجنحة', 'الدرجات الثانية'];
    const ICU_LEVELS     = ['الرعاية المركزة', 'الرعاية المتوسطة', 'رعاية الأطفال المبتسرين'];
    const ECONOMY_MULTIPLIER = 1.6;

    const ACCOMM_CATEGORIES = [
        { code: 'accommodation_main',        label: 'إقامة (أجر اليوم)',                   roomList: 'standard', unit: 'يوم' },
        { code: 'accommodation_facilities',  label: 'مرافق الإقامة (مرافق على سرير)',       roomList: 'standard', unit: 'يوم' },
        { code: 'nursing_non_surgical',      label: 'خدمة تمريضية (غير جراحي)',             roomList: 'standard', unit: 'يوم' },
        { code: 'nursing_surgical_preop',    label: 'خدمة تمريضية (قبل عملية)',             roomList: 'standard', unit: 'يوم' },
        { code: 'nursing_surgical_postop',   label: 'خدمة تمريضية (بعد عملية)',             roomList: 'standard', unit: 'يوم' },
        { code: 'newborn_bed',               label: 'سرير الرضيع',                          roomList: 'newborn',  unit: 'يوم' },
        { code: 'medical_care_non_surgical', label: 'رعاية طبية يومية (باطنة / بدون عملية)',roomList: 'standard', unit: 'يوم' },
        { code: 'interdoctor_consultation',  label: 'استشارة طبيب آخر',                     roomList: 'standard', unit: 'مرة' }
    ];

    // ── Embedded placeholder prices (reference values in ج.م) ───────────────
    // ⚠️  UPDATE THESE from your DMS price list Excel before going live.
    //     Apply patient-billing-schema.sql + price seed SQL to Supabase to
    //     enable DB-backed pricing (takes priority over these constants).
    //     Economy price = reference × 1.6 (formula applied automatically here).
    // Room grade index order matches ROOM_GRADES above (0=رويال … 8=ثانية عادية)
    // Complexity index order matches COMPLEXITY_TIERS above (0=متقدمة … 7=أمراض باطنة)
    const EMBEDDED = {
        accommodation_main:        { byGrade: [2500,1800,1400,1000, 800, 650, 450, 380, 300] },
        accommodation_facilities:  { byGrade: [1000, 720, 560, 400, 320, 260, 180, 150, 120] },
        nursing_non_surgical:      { byGrade: [ 800, 600, 480, 360, 300, 240, 170, 140, 110] },
        nursing_surgical_preop:    { byGrade: [ 800, 600, 480, 360, 300, 240, 170, 140, 110] },
        nursing_surgical_postop:   { byGrade: [ 800, 600, 480, 360, 300, 240, 170, 140, 110] },
        newborn_bed:               { byNewborn: [800, 400] },
        medical_care_non_surgical: { byGrade: [ 600, 480, 380, 280, 230, 190, 130, 110,  90] },
        interdoctor_consultation:  { byGrade: [ 400, 300, 250, 200, 170, 140, 100,  85,  70] },
        or_opening_fee: { byGradeAndTier: [
            [10000,8500,7500,6500,5500,4500,3500,2500],
            [ 8000,6800,6000,5200,4400,3600,2800,2000],
            [ 6400,5440,4800,4160,3520,2880,2240,1600],
            [ 5000,4250,3750,3250,2750,2250,1750,1250],
            [ 4000,3400,3000,2600,2200,1800,1400,1000],
            [ 3200,2720,2400,2080,1760,1440,1120, 800],
            [ 2200,1870,1650,1430,1210, 990, 770, 550],
            [ 1800,1530,1350,1170, 990, 810, 630, 450],
            [ 1400,1190,1050, 910, 770, 630, 490, 350]
        ]},
        surgeon_fee: { byGradeAndTier: [
            [16000,13600,12000,10400,8800,7200,5600,4000],
            [12800,10880, 9600, 8320,7040,5760,4480,3200],
            [10240, 8704, 7680, 6656,5632,4608,3584,2560],
            [ 8000, 6800, 6000, 5200,4400,3600,2800,2000],
            [ 6400, 5440, 4800, 4160,3520,2880,2240,1600],
            [ 5120, 4352, 3840, 3328,2816,2304,1792,1280],
            [ 3520, 2992, 2640, 2288,1936,1584,1232, 880],
            [ 2880, 2448, 2160, 1872,1584,1296,1008, 720],
            [ 2240, 1904, 1680, 1456,1232,1008, 784, 560]
        ]},
        anesthesia_fee: { byGradeAndTier: [
            [6000,5100,4500,3900,3300,2700,2100,1500],
            [4800,4080,3600,3120,2640,2160,1680,1200],
            [3840,3264,2880,2496,2112,1728,1344, 960],
            [3000,2550,2250,1950,1650,1350,1050, 750],
            [2400,2040,1800,1560,1320,1080, 840, 600],
            [1920,1632,1440,1248,1056, 864, 672, 480],
            [1320,1122, 990, 858, 726, 594, 462, 330],
            [1080, 918, 810, 702, 594, 486, 378, 270],
            [ 840, 714, 630, 546, 462, 378, 294, 210]
        ]},
        insurance_deposit:     { byGrade: [3000,2400,1900,1500,1200,1000,700,580,460] },
        insurance_deposit_icu: { byNewborn: [1500, 1000, 800] }
    };

    // ── State ───────────────────────────────────────────────────────────────
    let _patientSearchResults = [];   // indexed by onclick — avoids JSON-in-onclick issues
    let selectedPatient    = null;
    let pricingTier        = 'reference';   // 'reference' | 'economy'
    let matrixCache        = {};            // category_code -> [{room_grade, complexity_tier, reference_price, economy_price}]
    let matrixLoaded       = false;
    let flatCatalogCache   = [];            // [{id, item_name, type_id, public_price}] for extras search
    let pharmacyLines      = [];            // read-only [{order_number, item_name, qty, unit_price, total, order_id}]
    let billLines          = [];            // supervisor lines [{localId, group, category, label, roomGrade, complexityTier, qty, unitPrice, total}]
    let surgeryGroupCounter = 0;
    let localIdCounter     = 0;

    function nextId() { return ++localIdCounter; }
    function fmt(n) { return (parseFloat(n)||0).toLocaleString('en-EG',{minimumFractionDigits:2}); }

    // ── Price lookup ────────────────────────────────────────────────────────
    function lookupPrice(categoryCode, roomGrade, complexityTier) {
        // 1. Try DB matrix
        if (matrixLoaded && matrixCache[categoryCode]) {
            const rows = matrixCache[categoryCode];
            const row = rows.find(r => {
                const rg = !r.room_grade    || r.room_grade    === roomGrade;
                const ct = !r.complexity_tier || r.complexity_tier === complexityTier;
                return rg && ct;
            });
            if (row) return pricingTier === 'economy' ? (row.economy_price||0) : (row.reference_price||0);
        }
        // 2. Embedded fallback
        const emb = EMBEDDED[categoryCode];
        if (!emb) return 0;
        let refPrice = 0;
        if (emb.byGradeAndTier) {
            const gi = ROOM_GRADES.indexOf(roomGrade);
            const ci = COMPLEXITY_TIERS.indexOf(complexityTier);
            if (gi < 0 || ci < 0) return 0;
            refPrice = (emb.byGradeAndTier[gi] || [])[ci] || 0;
        } else if (emb.byGrade) {
            const gi = ROOM_GRADES_WITH_THIRD.indexOf(roomGrade);
            if (gi < 0) return 0;
            refPrice = emb.byGrade[gi] || 0;
        } else if (emb.byNewborn) {
            const ni = [...NEWBORN_TIERS, ...ICU_LEVELS].indexOf(roomGrade);
            if (ni < 0) return 0;
            refPrice = emb.byNewborn[ni] || 0;
        }
        return pricingTier === 'economy' ? Math.round(refPrice * ECONOMY_MULTIPLIER) : refPrice;
    }

    // ── Build UI ─────────────────────────────────────────────────────────────
    function createBillingSection() {
        const mainContainer =
            document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') ||
            document.querySelector('.flex-1.overflow-auto') ||
            document.querySelector('main') ||
            document.querySelector('#mainContent') ||
            (document.querySelectorAll('.section')[0]?.parentElement);
        if (!mainContainer) { console.error('Patient Billing: main container not found'); return false; }
        if (document.getElementById('patientBillingSection')) return true;

        const section = document.createElement('div');
        section.id = 'patientBillingSection';
        section.className = 'section hidden';
        section.innerHTML = `
        <!-- Patient search -->
        <div class="bg-white rounded-xl shadow p-6 mb-4">
            <h2 class="text-2xl font-bold mb-1">📋 الفاتورة النهائية للمريض</h2>
            <p class="text-gray-500 text-sm mb-5">ابحث عن المريض ثم أضف الإقامة والعمليات والخدمات وأنشئ الفاتورة</p>

            <div class="bg-gray-50 rounded-xl p-4 mb-2 border">
                <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-user-search-line"></i> بحث عن المريض</h3>
                <input type="text" id="pbPatientSearch"
                       placeholder="ابحث بالاسم أو الرقم القومي أو رقم الملف..."
                       class="w-full p-3 border rounded-xl"
                       oninput="pbSearchPatient()">
                <div id="pbPatientResults" class="mt-2"></div>
                <div id="pbSelectedPatientInfo" class="hidden mt-3 p-3 bg-indigo-50 border border-indigo-200 rounded-xl text-sm"></div>
            </div>
        </div>

        <!-- Work area (hidden until patient selected) -->
        <div id="pbWorkArea" class="hidden">

            <!-- ── 1. Pharmacy block ── -->
            <div class="bg-white rounded-xl shadow p-5 mb-4">
                <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-capsule-line"></i> الأدوية والخدمات الموصوفة (وصفات معتمدة مالياً)</h3>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm border">
                        <thead class="bg-gray-100"><tr>
                            <th class="p-2 border">رقم الأمر</th>
                            <th class="p-2 border text-right">الصنف</th>
                            <th class="p-2 border">الكمية</th>
                            <th class="p-2 border">السعر المعتمد</th>
                            <th class="p-2 border">الإجمالي</th>
                        </tr></thead>
                        <tbody id="pbPharmacyBody"></tbody>
                    </table>
                </div>
                <div id="pbPharmacyEmpty" class="text-center text-gray-400 py-4 text-sm hidden">لا توجد وصفات معتمدة لهذا المريض</div>
                <div class="text-left text-sm font-semibold mt-2">
                    إجمالي الأدوية والخدمات: <span id="pbPharmacySubtotal" class="text-indigo-700">0.00</span> ج.م
                </div>
            </div>

            <!-- ── 2. Accommodation block ── -->
            <div class="bg-white rounded-xl shadow p-5 mb-4">
                <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-hotel-bed-line"></i> الإقامة والخدمات اليومية</h3>
                <div class="flex flex-wrap gap-2 items-end mb-3 bg-gray-50 p-3 rounded-xl border">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">نوع الخدمة</label>
                        <select id="pbAccommCategory" class="p-2 border rounded-lg text-sm" onchange="pbOnAccommCategoryChange()">
                            ${ACCOMM_CATEGORIES.map(c=>`<option value="${c.code}">${c.label}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">الدرجة</label>
                        <select id="pbAccommRoom" class="p-2 border rounded-lg text-sm"></select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">الأيام / المرات</label>
                        <input type="number" id="pbAccommQty" value="1" min="1" class="p-2 border rounded-lg text-sm w-20">
                    </div>
                    <div id="pbAccommPricePreview" class="text-xs text-gray-500 self-center"></div>
                    <button onclick="pbAddAccommodationLine()" class="bg-gray-700 text-white px-4 py-2 rounded-lg text-sm hover:bg-gray-800">
                        <i class="ri-add-line"></i> إضافة
                    </button>
                </div>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm border">
                        <thead class="bg-gray-100"><tr>
                            <th class="p-2 border text-right">الخدمة</th>
                            <th class="p-2 border">الدرجة</th>
                            <th class="p-2 border">الأيام</th>
                            <th class="p-2 border">السعر</th>
                            <th class="p-2 border">الإجمالي</th>
                            <th class="p-2 border">حذف</th>
                        </tr></thead>
                        <tbody id="pbAccommBody"></tbody>
                    </table>
                </div>
                <div class="text-left text-sm font-semibold mt-2">
                    إجمالي الإقامة: <span id="pbAccommSubtotal" class="text-indigo-700">0.00</span> ج.م
                </div>
            </div>

            <!-- ── 3. Surgery block ── -->
            <div class="bg-white rounded-xl shadow p-5 mb-4">
                <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-surgical-mask-line"></i> العمليات الجراحية</h3>
                <div class="flex flex-wrap gap-2 items-end mb-3 bg-gray-50 p-3 rounded-xl border">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">درجة الإقامة وقت العملية</label>
                        <select id="pbOpRoom" class="p-2 border rounded-lg text-sm">
                            ${ROOM_GRADES_WITH_THIRD.map(r=>`<option value="${r}">${r}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">درجة تعقيد العملية</label>
                        <select id="pbOpComplex" class="p-2 border rounded-lg text-sm">
                            ${COMPLEXITY_TIERS.map(t=>`<option value="${t}">${t}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">اسم العملية (اختياري)</label>
                        <input type="text" id="pbOpName" placeholder="مثال: استئصال زائدة" class="p-2 border rounded-lg text-sm w-48">
                    </div>
                    <button onclick="pbAddSurgeryGroup()" class="bg-indigo-600 text-white px-4 py-2 rounded-lg text-sm hover:bg-indigo-700">
                        <i class="ri-add-line"></i> إضافة عملية
                    </button>
                </div>
                <p class="text-xs text-gray-400 mb-3">سيتم إضافة: رسوم غرفة العمليات + رسوم الجراح الاستشاري + رسوم مساعد الجراح (10%) + رسوم التخدير</p>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm border">
                        <thead class="bg-gray-100"><tr>
                            <th class="p-2 border text-right">البند</th>
                            <th class="p-2 border">الدرجة</th>
                            <th class="p-2 border">التعقيد</th>
                            <th class="p-2 border">السعر</th>
                            <th class="p-2 border">حذف</th>
                        </tr></thead>
                        <tbody id="pbSurgeryBody"></tbody>
                    </table>
                </div>
                <div class="text-left text-sm font-semibold mt-2">
                    إجمالي العمليات: <span id="pbSurgerySubtotal" class="text-indigo-700">0.00</span> ج.م
                </div>
            </div>

            <!-- ── 4. Extras block ── -->
            <div class="bg-white rounded-xl shadow p-5 mb-4">
                <h3 class="font-semibold mb-3 text-indigo-700"><i class="ri-add-circle-line"></i> إضافات أخرى</h3>

                <!-- Insurance deposit -->
                <div class="mb-4 p-3 bg-amber-50 rounded-xl border border-amber-200">
                    <p class="font-medium text-sm mb-2 text-amber-800">تأمين الإقامة / Insurance Deposit</p>
                    <div class="flex flex-wrap gap-2 items-end">
                        <div>
                            <label class="block text-xs text-gray-500 mb-1">نوع الإقامة</label>
                            <select id="pbInsDepRoomType" class="p-2 border rounded-lg text-sm" onchange="pbOnInsDepTypeChange()">
                                <option value="standard">درجة عادية (غرف)</option>
                                <option value="icu">رعاية مركزة / متوسطة</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-xs text-gray-500 mb-1">الدرجة</label>
                            <select id="pbInsDepRoom" class="p-2 border rounded-lg text-sm"></select>
                        </div>
                        <button onclick="pbAddInsuranceDeposit()" class="bg-amber-600 text-white px-4 py-2 rounded-lg text-sm hover:bg-amber-700">
                            <i class="ri-add-line"></i> إضافة تأمين
                        </button>
                    </div>
                </div>

                <!-- Flat catalog search -->
                <div class="p-3 bg-gray-50 rounded-xl border">
                    <p class="font-medium text-sm mb-2">بحث في كتالوج الخدمات</p>
                    <div class="flex gap-2">
                        <input type="text" id="pbExtraSearch"
                               placeholder="ابحث بالاسم..."
                               class="flex-1 p-2 border rounded-lg text-sm"
                               oninput="pbSearchExtra()">
                    </div>
                    <div id="pbExtraResults" class="mt-2"></div>
                </div>

                <div class="overflow-x-auto mt-3">
                    <table class="w-full text-sm border">
                        <thead class="bg-gray-100"><tr>
                            <th class="p-2 border text-right">البند</th>
                            <th class="p-2 border">الكمية</th>
                            <th class="p-2 border">السعر</th>
                            <th class="p-2 border">الإجمالي</th>
                            <th class="p-2 border">حذف</th>
                        </tr></thead>
                        <tbody id="pbExtrasBody"></tbody>
                    </table>
                </div>
                <div class="text-left text-sm font-semibold mt-2">
                    إجمالي الإضافات: <span id="pbExtrasSubtotal" class="text-indigo-700">0.00</span> ج.م
                </div>
            </div>

            <!-- ── Grand total + actions ── -->
            <div class="bg-white rounded-xl shadow p-5 mb-4">
                <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
                    <div class="bg-blue-50 rounded-lg p-3 text-center">
                        <div class="text-xs text-gray-500">أدوية وخدمات</div>
                        <div class="font-bold text-indigo-700" id="pbTotalPharmacy">0.00</div>
                    </div>
                    <div class="bg-green-50 rounded-lg p-3 text-center">
                        <div class="text-xs text-gray-500">إقامة</div>
                        <div class="font-bold text-green-700" id="pbTotalAccomm">0.00</div>
                    </div>
                    <div class="bg-purple-50 rounded-lg p-3 text-center">
                        <div class="text-xs text-gray-500">عمليات</div>
                        <div class="font-bold text-purple-700" id="pbTotalSurgery">0.00</div>
                    </div>
                    <div class="bg-amber-50 rounded-lg p-3 text-center">
                        <div class="text-xs text-gray-500">إضافات</div>
                        <div class="font-bold text-amber-700" id="pbTotalExtras">0.00</div>
                    </div>
                </div>
                <div class="flex items-center justify-between bg-indigo-700 text-white rounded-xl px-6 py-4 mb-5">
                    <span class="text-lg font-bold">الإجمالي الكلي للفاتورة</span>
                    <span class="text-2xl font-bold" id="pbGrandTotal">0.00 ج.م</span>
                </div>
                <div class="mb-4">
                    <label class="block text-sm font-medium mb-1">ملاحظات الفاتورة (اختياري)</label>
                    <input type="text" id="pbBillNotes" placeholder="أي ملاحظات..." class="w-full p-2 border rounded-lg text-sm">
                </div>
                <div class="flex flex-wrap gap-3">
                    <button onclick="pbPrintBill()" class="bg-emerald-600 text-white px-6 py-3 rounded-xl hover:bg-emerald-700 font-semibold">
                        <i class="ri-printer-line"></i> طباعة الفاتورة
                    </button>
                    <button onclick="pbSaveBill()" class="bg-indigo-600 text-white px-6 py-3 rounded-xl hover:bg-indigo-700 font-semibold">
                        <i class="ri-save-line"></i> حفظ مسودة
                    </button>
                    <button onclick="pbResetBill()" class="bg-gray-400 text-white px-5 py-3 rounded-xl hover:bg-gray-500">
                        <i class="ri-refresh-line"></i> تفريغ
                    </button>
                </div>
                <div id="pbPricingWarning" class="hidden mt-3 p-3 bg-amber-50 border border-amber-300 rounded-lg text-sm text-amber-800">
                    ⚠️ الأسعار المعروضة تقريبية (من القيم المدمجة). لتفعيل الأسعار الدقيقة، طبّق ملف <strong>patient-billing-schema.sql</strong> ثم بيانات الأسعار على Supabase.
                </div>
            </div>

        </div><!-- /pbWorkArea -->
        `;

        mainContainer.appendChild(section);
        pbOnAccommCategoryChange();
        pbOnInsDepTypeChange();
        return true;
    }

    // ── Patient search ────────────────────────────────────────────────────
    async function pbSearchPatient() {
        const q = (document.getElementById('pbPatientSearch')?.value || '').trim();
        const resultsDiv = document.getElementById('pbPatientResults');
        if (!q || q.length < 2) { if (resultsDiv) resultsDiv.innerHTML = ''; return; }

        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/patients`
                + `?select=id,name,national_id,patient_file_number,financial_state`
                + `&or=(name.ilike.*${encodeURIComponent(q)}*,national_id.ilike.*${encodeURIComponent(q)}*,patient_file_number.ilike.*${encodeURIComponent(q)}*)`
                + `&limit=8`,
                { headers }
            );
            _patientSearchResults = res.data || [];
            if (!_patientSearchResults.length) {
                resultsDiv.innerHTML = '<div class="text-gray-400 text-sm p-2">لا توجد نتائج</div>';
                return;
            }
            resultsDiv.innerHTML = _patientSearchResults.map((p, idx) => `
                <div class="p-2 border-b hover:bg-indigo-50 cursor-pointer text-sm rounded"
                     onclick="pbSelectPatient(${idx})">
                    <strong>${p.name}</strong>
                    <span class="text-gray-500 mr-2">${p.national_id || '-'}</span>
                    <span class="text-xs text-gray-400 mr-2">ملف: ${p.patient_file_number || '-'}</span>
                    <span class="text-xs text-blue-600">${p.financial_state || '-'}</span>
                </div>`).join('');
        } catch(e) {
            if (resultsDiv) resultsDiv.innerHTML = '<div class="text-red-400 text-sm p-2">خطأ في البحث</div>';
        }
    }

    // Called from UI when supervisor manually switches pricing tier
    window.pbSetPricingTier = function(tier) {
        pricingTier = tier;
        const refBtn = document.getElementById('pbTierRefBtn');
        const ecoBtn = document.getElementById('pbTierEcoBtn');
        if (refBtn) refBtn.className = tier === 'reference'
            ? 'px-3 py-1 text-xs rounded-lg bg-gray-700 text-white font-bold'
            : 'px-3 py-1 text-xs rounded-lg bg-gray-100 text-gray-600 hover:bg-gray-200';
        if (ecoBtn) ecoBtn.className = tier === 'economy'
            ? 'px-3 py-1 text-xs rounded-lg bg-emerald-600 text-white font-bold'
            : 'px-3 py-1 text-xs rounded-lg bg-gray-100 text-gray-600 hover:bg-gray-200';
        pbUpdateAccommPreview();
    };

    async function pbSelectPatient(idx) {
        const p = _patientSearchResults[idx];
        if (!p) return;
        selectedPatient = p;

        // Pricing tier defaults to reference; supervisor picks manually via toggle
        pricingTier = 'reference';

        // Update patient info panel with manual pricing tier toggle
        const infoEl = document.getElementById('pbSelectedPatientInfo');
        infoEl.innerHTML = `
            <div class="flex flex-wrap gap-4 items-center">
                <div><span class="text-gray-400 text-xs block">المريض</span><strong>${p.name}</strong></div>
                <div><span class="text-gray-400 text-xs block">الرقم القومي</span><span class="font-mono">${p.national_id||'-'}</span></div>
                <div><span class="text-gray-400 text-xs block">رقم الملف</span><span class="font-mono">${p.patient_file_number||'-'}</span></div>
                <div><span class="text-gray-400 text-xs block">الحالة المالية</span><span>${p.financial_state||'-'}</span></div>
                <div class="mr-auto">
                    <span class="text-gray-400 text-xs block mb-1">نوع التسعير</span>
                    <div class="flex gap-1">
                        <button id="pbTierRefBtn"
                                onclick="pbSetPricingTier('reference')"
                                class="px-3 py-1 text-xs rounded-lg bg-gray-700 text-white font-bold">
                            مرجعي
                        </button>
                        <button id="pbTierEcoBtn"
                                onclick="pbSetPricingTier('economy')"
                                class="px-3 py-1 text-xs rounded-lg bg-gray-100 text-gray-600 hover:bg-gray-200">
                            💰 اقتصادي
                        </button>
                    </div>
                </div>
            </div>`;
        infoEl.classList.remove('hidden');
        document.getElementById('pbPatientResults').innerHTML = '';

        // Load matrix from DB (once)
        if (!matrixLoaded) await pbLoadMatrix();

        document.getElementById('pbWorkArea').classList.remove('hidden');
        await pbLoadPharmacyItems();
        pbRenderAll();
    }

    // ── Load price matrix from DB ─────────────────────────────────────────
    async function pbLoadMatrix() {
        try {
            const headers = window.getHeaders ? window.getHeaders() : {};
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/service_item_price_variants`
                + `?select=category_code,room_grade,complexity_tier,reference_price,economy_price`
                + `&is_active=eq.true&limit=2000`,
                { headers }
            );
            matrixCache = {};
            (res.data || []).forEach(row => {
                if (!matrixCache[row.category_code]) matrixCache[row.category_code] = [];
                matrixCache[row.category_code].push(row);
            });
            matrixLoaded = true;
            const hasData = Object.keys(matrixCache).length > 0;
            const warnEl = document.getElementById('pbPricingWarning');
            if (warnEl) warnEl.classList.toggle('hidden', hasData);
        } catch(e) {
            matrixLoaded = true; // don't retry
            const warnEl = document.getElementById('pbPricingWarning');
            if (warnEl) warnEl.classList.remove('hidden');
        }
    }

    // ── Load authorized prescriptions ──────────────────────────────────────
    async function pbLoadPharmacyItems() {
        pharmacyLines = [];
        const pbodyEl = document.getElementById('pbPharmacyBody');
        const pemptyEl = document.getElementById('pbPharmacyEmpty');
        if (pbodyEl) pbodyEl.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-400">جاري التحميل...</td></tr>';

        if (!selectedPatient) return;

        const headers = window.getHeaders ? window.getHeaders() : {};
        try {
            const ordersRes = await axios.get(
                `${SUPABASE_URL}/rest/v1/prescription_orders`
                + `?select=id,order_number`
                + `&patient_id=eq.${selectedPatient.id}`
                + `&status=eq.authorized`,
                { headers }
            );
            const orders = ordersRes.data || [];

            for (const ord of orders) {
                const itemsRes = await axios.get(
                    `${SUPABASE_URL}/rest/v1/prescription_order_items`
                    + `?select=id,service_item_id,quantity,public_price,total`
                    + `&order_id=eq.${ord.id}`,
                    { headers }
                );
                const items = itemsRes.data || [];

                // Fetch item names
                if (items.length > 0) {
                    const ids = items.map(i => i.service_item_id).filter(Boolean);
                    let nameMap = {};
                    if (ids.length > 0) {
                        try {
                            const nmRes = await axios.get(
                                `${SUPABASE_URL}/rest/v1/service_items`
                                + `?select=id,item_name`
                                + `&id=in.(${ids.join(',')})`,
                                { headers }
                            );
                            (nmRes.data || []).forEach(si => { nameMap[si.id] = si.item_name; });
                        } catch(e) {}
                    }

                    items.forEach(i => {
                        // Use public_price as the authorized price (unit_price column does not exist in this schema)
                        const authorizedPrice = parseFloat(i.public_price ?? 0);
                        const qty = parseFloat(i.quantity) || 1;
                        pharmacyLines.push({
                            order_number: ord.order_number,
                            order_id: ord.id,
                            item_name: nameMap[i.service_item_id] || `صنف #${i.service_item_id}`,
                            qty,
                            unit_price: authorizedPrice,
                            total: qty * authorizedPrice
                        });
                    });
                }
            }

            pbRenderPharmacy();
        } catch(e) {
            if (pbodyEl) pbodyEl.innerHTML = `<tr><td colspan="5" class="p-3 text-center text-red-400">خطأ: ${e.message}</td></tr>`;
        }
    }

    function pbRenderPharmacy() {
        const tbody = document.getElementById('pbPharmacyBody');
        const emptyEl = document.getElementById('pbPharmacyEmpty');
        if (!tbody) return;

        if (!pharmacyLines.length) {
            tbody.innerHTML = '';
            if (emptyEl) emptyEl.classList.remove('hidden');
        } else {
            if (emptyEl) emptyEl.classList.add('hidden');
            tbody.innerHTML = pharmacyLines.map(l => `
                <tr class="border-b bg-blue-50">
                    <td class="p-2 border font-mono text-xs">${l.order_number}</td>
                    <td class="p-2 border">${l.item_name}</td>
                    <td class="p-2 border text-center">${l.qty}</td>
                    <td class="p-2 border text-center">${fmt(l.unit_price)} ج.م</td>
                    <td class="p-2 border text-center font-semibold">${fmt(l.total)} ج.م</td>
                </tr>`).join('');
        }

        const subtotal = pharmacyLines.reduce((s,l) => s + l.total, 0);
        document.getElementById('pbPharmacySubtotal').textContent = fmt(subtotal);
        pbUpdateGrandTotal();
    }

    // ── Accommodation block ───────────────────────────────────────────────
    function pbOnAccommCategoryChange() {
        const code = document.getElementById('pbAccommCategory')?.value;
        const roomSel = document.getElementById('pbAccommRoom');
        if (!roomSel) return;
        const cat = ACCOMM_CATEGORIES.find(c => c.code === code);
        let options = [];
        if (cat?.roomList === 'newborn') {
            options = NEWBORN_TIERS;
        } else {
            options = ROOM_GRADES;
        }
        roomSel.innerHTML = options.map(o => `<option value="${o}">${o}</option>`).join('');
        pbUpdateAccommPreview();
    }

    function pbUpdateAccommPreview() {
        const code = document.getElementById('pbAccommCategory')?.value;
        const room = document.getElementById('pbAccommRoom')?.value;
        if (!code || !room) return;
        const price = lookupPrice(code, room, null);
        const previewEl = document.getElementById('pbAccommPricePreview');
        if (previewEl) previewEl.textContent = price > 0 ? `السعر: ${fmt(price)} ج.م` : '';
    }

    function pbAddAccommodationLine() {
        const code = document.getElementById('pbAccommCategory')?.value;
        const room = document.getElementById('pbAccommRoom')?.value;
        const qty = parseFloat(document.getElementById('pbAccommQty')?.value) || 1;
        const cat = ACCOMM_CATEGORIES.find(c => c.code === code);
        if (!code || !room) return;
        const price = lookupPrice(code, room, null);
        billLines.push({
            localId: nextId(),
            group: 'accommodation',
            category: code,
            label: `${cat?.label || code}`,
            roomGrade: room,
            complexityTier: null,
            qty,
            unitPrice: price,
            total: qty * price
        });
        pbRenderAll();
    }

    // ── Surgery block ─────────────────────────────────────────────────────
    function pbAddSurgeryGroup() {
        const room    = document.getElementById('pbOpRoom')?.value;
        const complex = document.getElementById('pbOpComplex')?.value;
        const opName  = (document.getElementById('pbOpName')?.value || '').trim();
        if (!room || !complex) return;

        surgeryGroupCounter++;
        const groupLabel = opName
            ? `عملية ${surgeryGroupCounter}: ${opName}`
            : `العملية رقم ${surgeryGroupCounter}`;
        const groupKey = `surgery_${surgeryGroupCounter}`;

        const orFee       = lookupPrice('or_opening_fee', room, complex);
        const surgeonFee  = lookupPrice('surgeon_fee',    room, complex);
        const assistFee   = Math.round(surgeonFee * 0.10);
        const anesthFee   = lookupPrice('anesthesia_fee', room, complex);

        const lines = [
            { label: `${groupLabel} — رسوم غرفة العمليات`,    code: 'or_opening_fee', price: orFee },
            { label: `${groupLabel} — رسوم الجراح الاستشاري`, code: 'surgeon_fee',    price: surgeonFee },
            { label: `${groupLabel} — رسوم مساعد الجراح (10%)`,code: 'assistant_fee',  price: assistFee },
            { label: `${groupLabel} — رسوم التخدير`,           code: 'anesthesia_fee', price: anesthFee }
        ];

        lines.forEach(l => {
            billLines.push({
                localId: nextId(),
                group: groupKey,
                category: l.code,
                label: l.label,
                roomGrade: room,
                complexityTier: complex,
                qty: 1,
                unitPrice: l.price,
                total: l.price
            });
        });

        document.getElementById('pbOpName').value = '';
        pbRenderAll();
    }

    // ── Insurance deposit ─────────────────────────────────────────────────
    function pbOnInsDepTypeChange() {
        const type = document.getElementById('pbInsDepRoomType')?.value;
        const sel = document.getElementById('pbInsDepRoom');
        if (!sel) return;
        const opts = type === 'icu' ? ICU_LEVELS : ROOM_GRADES;
        sel.innerHTML = opts.map(o => `<option value="${o}">${o}</option>`).join('');
    }

    function pbAddInsuranceDeposit() {
        const type = document.getElementById('pbInsDepRoomType')?.value;
        const room = document.getElementById('pbInsDepRoom')?.value;
        const catCode = type === 'icu' ? 'insurance_deposit_icu' : 'insurance_deposit';
        const price = lookupPrice(catCode, room, null);
        billLines.push({
            localId: nextId(),
            group: 'extras',
            category: catCode,
            label: `تأمين الإقامة — ${room}`,
            roomGrade: room,
            complexityTier: null,
            qty: 1,
            unitPrice: price,
            total: price
        });
        pbRenderAll();
    }

    // ── Flat catalog search ───────────────────────────────────────────────
    async function pbSearchExtra() {
        const q = (document.getElementById('pbExtraSearch')?.value || '').trim();
        const resultsEl = document.getElementById('pbExtraResults');
        if (!q || q.length < 2) { if (resultsEl) resultsEl.innerHTML = ''; return; }

        // Use cache if available
        if (!flatCatalogCache.length) {
            try {
                const headers = window.getHeaders ? window.getHeaders() : {};
                const res = await axios.get(
                    `${SUPABASE_URL}/rest/v1/service_items`
                    + `?select=id,item_name,type_id,public_price`
                    + `&is_active=eq.true&limit=2000`,
                    { headers }
                );
                flatCatalogCache = res.data || [];
            } catch(e) {}
        }

        const lq = q.toLowerCase();
        const hits = flatCatalogCache.filter(i =>
            i.item_name?.toLowerCase().includes(lq)
        ).slice(0, 10);

        if (!resultsEl) return;
        if (!hits.length) { resultsEl.innerHTML = '<div class="text-gray-400 text-xs p-2">لا توجد نتائج</div>'; return; }

        resultsEl.innerHTML = hits.map(i => {
            const displayPrice = pricingTier === 'economy'
                ? Math.round((i.public_price || 0) * ECONOMY_MULTIPLIER)
                : (i.public_price || 0);
            return `<div class="p-2 border-b hover:bg-indigo-50 cursor-pointer text-sm flex justify-between items-center"
                         onclick="pbAddExtraLine(${i.id})">
                <span>${i.item_name}</span>
                <span class="text-indigo-600 font-semibold">${fmt(displayPrice)} ج.م</span>
            </div>`;
        }).join('');
    }

    function pbAddExtraLine(itemId) {
        const item = flatCatalogCache.find(i => i.id === itemId);
        if (!item) return;
        const refPrice = parseFloat(item.public_price) || 0;
        const price = pricingTier === 'economy' ? Math.round(refPrice * ECONOMY_MULTIPLIER) : refPrice;
        billLines.push({
            localId: nextId(),
            group: 'extras',
            category: 'flat_item',
            label: item.item_name,
            roomGrade: null,
            complexityTier: null,
            qty: 1,
            unitPrice: price,
            total: price
        });
        document.getElementById('pbExtraSearch').value = '';
        document.getElementById('pbExtraResults').innerHTML = '';
        pbRenderAll();
    }

    // ── Remove line / group ───────────────────────────────────────────────
    function pbRemoveLine(localId) {
        billLines = billLines.filter(l => l.localId !== localId);
        pbRenderAll();
    }

    function pbRemoveSurgeryGroup(groupKey) {
        billLines = billLines.filter(l => l.group !== groupKey);
        pbRenderAll();
    }

    // ── Render all blocks ─────────────────────────────────────────────────
    function pbRenderAll() {
        pbRenderPharmacy();
        pbRenderAccomm();
        pbRenderSurgery();
        pbRenderExtras();
        pbUpdateGrandTotal();
    }

    function pbRenderAccomm() {
        const tbody = document.getElementById('pbAccommBody');
        if (!tbody) return;
        const lines = billLines.filter(l => l.group === 'accommodation');
        if (!lines.length) { tbody.innerHTML = '<tr><td colspan="6" class="p-3 text-center text-gray-400">لا توجد بنود</td></tr>'; }
        else {
            tbody.innerHTML = lines.map(l => `
                <tr class="border-b hover:bg-gray-50">
                    <td class="p-2 border">${l.label}</td>
                    <td class="p-2 border text-center text-xs">${l.roomGrade || '-'}</td>
                    <td class="p-2 border text-center">
                        <input type="number" min="1" value="${l.qty}"
                               onchange="pbUpdateLineQty(${l.localId}, this.value)"
                               class="w-16 p-1 border rounded text-center text-sm">
                    </td>
                    <td class="p-2 border text-center">${fmt(l.unitPrice)} ج.م</td>
                    <td class="p-2 border text-center font-semibold">${fmt(l.total)} ج.م</td>
                    <td class="p-2 border text-center">
                        <button onclick="pbRemoveLine(${l.localId})" class="text-red-400 hover:text-red-600">✕</button>
                    </td>
                </tr>`).join('');
        }
        const sub = lines.reduce((s,l) => s + l.total, 0);
        document.getElementById('pbAccommSubtotal').textContent = fmt(sub);
    }

    function pbRenderSurgery() {
        const tbody = document.getElementById('pbSurgeryBody');
        if (!tbody) return;
        const lines = billLines.filter(l => l.group.startsWith('surgery_'));

        if (!lines.length) {
            tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-400">لا توجد عمليات</td></tr>';
        } else {
            // Group by group key
            const groups = {};
            lines.forEach(l => { if (!groups[l.group]) groups[l.group] = []; groups[l.group].push(l); });
            tbody.innerHTML = Object.entries(groups).map(([gk, glines]) => {
                const groupTotal = glines.reduce((s,l) => s + l.total, 0);
                return glines.map((l, idx) => `
                    <tr class="border-b hover:bg-purple-50">
                        <td class="p-2 border text-sm">${l.label}</td>
                        <td class="p-2 border text-center text-xs">${l.roomGrade || '-'}</td>
                        <td class="p-2 border text-center text-xs">${l.complexityTier || '-'}</td>
                        <td class="p-2 border text-center font-semibold">${fmt(l.total)} ج.م</td>
                        <td class="p-2 border text-center">
                            ${idx === 0
                                ? `<button onclick="pbRemoveSurgeryGroup('${gk}')" class="text-red-400 hover:text-red-600 text-xs px-2 py-0.5 border border-red-300 rounded">حذف العملية</button>`
                                : ''}
                        </td>
                    </tr>`).join('')
                    + `<tr class="bg-purple-50 font-semibold text-sm">
                        <td colspan="3" class="p-2 border text-left">إجمالي ${glines[0].label.split('—')[0].trim()}</td>
                        <td class="p-2 border text-center">${fmt(groupTotal)} ج.م</td>
                        <td class="p-2 border"></td>
                    </tr>`;
            }).join('');
        }

        const sub = lines.reduce((s,l) => s + l.total, 0);
        document.getElementById('pbSurgerySubtotal').textContent = fmt(sub);
    }

    function pbRenderExtras() {
        const tbody = document.getElementById('pbExtrasBody');
        if (!tbody) return;
        const lines = billLines.filter(l => l.group === 'extras');
        if (!lines.length) { tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-400">لا توجد إضافات</td></tr>'; }
        else {
            tbody.innerHTML = lines.map(l => `
                <tr class="border-b hover:bg-gray-50">
                    <td class="p-2 border">${l.label}</td>
                    <td class="p-2 border text-center">
                        <input type="number" min="1" value="${l.qty}"
                               onchange="pbUpdateLineQty(${l.localId}, this.value)"
                               class="w-16 p-1 border rounded text-center text-sm">
                    </td>
                    <td class="p-2 border text-center">${fmt(l.unitPrice)} ج.م</td>
                    <td class="p-2 border text-center font-semibold">${fmt(l.total)} ج.م</td>
                    <td class="p-2 border text-center">
                        <button onclick="pbRemoveLine(${l.localId})" class="text-red-400 hover:text-red-600">✕</button>
                    </td>
                </tr>`).join('');
        }
        const sub = lines.reduce((s,l) => s + l.total, 0);
        document.getElementById('pbExtrasSubtotal').textContent = fmt(sub);
    }

    function pbUpdateLineQty(localId, val) {
        const line = billLines.find(l => l.localId === localId);
        if (!line) return;
        line.qty = parseFloat(val) || 1;
        line.total = line.qty * line.unitPrice;
        pbRenderAll();
    }

    function pbUpdateGrandTotal() {
        const pharTotal = pharmacyLines.reduce((s,l) => s + l.total, 0);
        const accTotal  = billLines.filter(l => l.group === 'accommodation').reduce((s,l) => s + l.total, 0);
        const surTotal  = billLines.filter(l => l.group.startsWith('surgery_')).reduce((s,l) => s + l.total, 0);
        const extTotal  = billLines.filter(l => l.group === 'extras').reduce((s,l) => s + l.total, 0);
        const grand = pharTotal + accTotal + surTotal + extTotal;

        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = fmt(v); };
        set('pbTotalPharmacy', pharTotal);
        set('pbTotalAccomm',   accTotal);
        set('pbTotalSurgery',  surTotal);
        set('pbTotalExtras',   extTotal);
        const gel = document.getElementById('pbGrandTotal');
        if (gel) gel.textContent = fmt(grand) + ' ج.م';
        return grand;
    }

    // ── Save bill (draft) ─────────────────────────────────────────────────
    async function pbSaveBill() {
        if (!selectedPatient) { window.showToast('اختر مريضاً أولاً', 'error'); return; }
        if (!pharmacyLines.length && !billLines.length) {
            window.showToast('أضف بنوداً للفاتورة أولاً', 'error'); return;
        }

        const headers = window.getHeaders ? window.getHeaders() : {};
        const grand = pbUpdateGrandTotal();
        const notes = document.getElementById('pbBillNotes')?.value.trim() || null;

        try {
            // Try to save to patient_bills table
            const billData = {
                patient_id:          selectedPatient.id,
                pricing_tier:        pricingTier,
                pharmacy_total:      pharmacyLines.reduce((s,l)=>s+l.total,0),
                accommodation_total: billLines.filter(l=>l.group==='accommodation').reduce((s,l)=>s+l.total,0),
                surgery_total:       billLines.filter(l=>l.group.startsWith('surgery_')).reduce((s,l)=>s+l.total,0),
                extras_total:        billLines.filter(l=>l.group==='extras').reduce((s,l)=>s+l.total,0),
                grand_total:         grand,
                status:              'draft',
                notes,
                created_by:          window.currentUser?.user?.id || null
            };
            await axios.post(
                `${SUPABASE_URL}/rest/v1/patient_bills`,
                billData,
                { headers: { ...headers, 'Prefer': 'return=representation' } }
            );
            window.showToast('✅ تم حفظ الفاتورة كمسودة', 'success');
        } catch(e) {
            // Table may not exist yet — just show print prompt
            window.showToast('⚠️ لم يتم حفظ الفاتورة (طبّق patient-billing-schema.sql أولاً). يمكنك الطباعة مباشرة.', 'error');
        }
    }

    // ── Print bill ────────────────────────────────────────────────────────
    function pbPrintBill() {
        if (!selectedPatient) { window.showToast('اختر مريضاً أولاً', 'error'); return; }

        const logoUrl   = 'https://gssqbqefjyxkegsfdnfd.supabase.co/storage/v1/object/public/logos/logo.png';
        const printDate = new Date().toLocaleDateString('ar-EG', { year:'numeric', month:'long', day:'numeric' });
        const printTime = new Date().toLocaleTimeString('ar-EG');
        const p         = selectedPatient;
        const grand     = pbUpdateGrandTotal();
        const notes     = document.getElementById('pbBillNotes')?.value.trim();
        const tierLabel = pricingTier === 'economy' ? '💰 اقتصادي' : 'مرجعي';

        const pharRows = pharmacyLines.map((l, i) => `
            <tr>
                <td style="border:1px solid #ddd;padding:4px;text-align:center">${i+1}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right">${l.item_name}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:center">${l.qty}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:center">${fmt(l.unit_price)}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:center;font-weight:bold">${fmt(l.total)} ج.م</td>
            </tr>`).join('');

        const billRows = billLines.map((l, i) => `
            <tr>
                <td style="border:1px solid #ddd;padding:4px;text-align:center">${pharmacyLines.length+i+1}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:right">${l.label}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:center">${l.qty}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:center">${fmt(l.unitPrice)}</td>
                <td style="border:1px solid #ddd;padding:4px;text-align:center;font-weight:bold">${fmt(l.total)} ج.م</td>
            </tr>`).join('');

        const pharSub = pharmacyLines.reduce((s,l)=>s+l.total,0);
        const accSub  = billLines.filter(l=>l.group==='accommodation').reduce((s,l)=>s+l.total,0);
        const surSub  = billLines.filter(l=>l.group.startsWith('surgery_')).reduce((s,l)=>s+l.total,0);
        const extSub  = billLines.filter(l=>l.group==='extras').reduce((s,l)=>s+l.total,0);

        const html = `<!DOCTYPE html>
<html dir="rtl">
<head>
<meta charset="UTF-8">
<title>فاتورة نهائية — ${p.name}</title>
<style>
    @media print { .no-print{display:none;} body{margin:0;} }
    body { font-family:'Segoe UI','Tajawal',Arial,sans-serif; direction:rtl; padding:12px; font-size:10px; color:#222; background:white; }
    .header-bar { background:#1a3a5c; color:white; text-align:center; padding:8px; border-radius:5px 5px 0 0; }
    table { width:100%; border-collapse:collapse; margin:8px 0; }
    th { background:#f2f2f2; border:1px solid #ddd; padding:5px; font-size:9px; }
    .section-hdr { background:#e8edf5; font-weight:bold; font-size:9px; padding:4px 6px; }
    .total-row { background:#d4edda; font-weight:bold; }
    .sub-row { background:#f0f4ff; font-style:italic; }
    .sig-line { display:inline-block; width:130px; border-top:1px solid #333; padding-top:3px; font-size:8px; text-align:center; margin:0 10px; }
    .print-btn { display:block; margin:15px auto; padding:10px 30px; background:#1a3a5c; color:white; border:none; border-radius:6px; font-size:13px; cursor:pointer; }
    .info-grid { display:grid; grid-template-columns:1fr 1fr 1fr 1fr; gap:4px; font-size:9px; background:#f5f5f5; padding:8px; margin:6px 0; border-radius:4px; }
    .info-cell .lbl { color:#999; font-size:8px; }
    .summary-row { display:flex; justify-content:space-between; padding:3px 8px; font-size:9px; }
    .summary-row.total { background:#1a3a5c; color:white; font-size:11px; font-weight:bold; border-radius:3px; margin-top:4px; }
</style>
</head>
<body>
<div style="border:1px solid #ccc;padding:12px;border-radius:5px;">

    <div class="header-bar">
        <div style="font-size:10px;">Goustave Roussy International Egypt</div>
        <div style="font-size:14px;font-weight:bold;">فاتورة نهائية للمريض — Patient Final Bill</div>
    </div>

    <div style="display:flex;justify-content:space-between;align-items:center;background:#f8f9fa;padding:6px 10px;">
        <img src="${logoUrl}" style="height:45px;width:auto;object-fit:contain;">
        <div style="text-align:center;">
            <div style="font-size:11px;font-weight:bold;color:#1a3a5c;">نظام الإيرادات — RCM</div>
            <div style="font-size:8px;color:#666;">تاريخ الطباعة: ${printDate} ${printTime}</div>
        </div>
    </div>

    <div class="info-grid">
        <div class="info-cell"><div class="lbl">المريض</div><strong>${p.name}</strong></div>
        <div class="info-cell"><div class="lbl">الرقم القومي</div>${p.national_id||'-'}</div>
        <div class="info-cell"><div class="lbl">رقم الملف</div>${p.patient_file_number||'-'}</div>
        <div class="info-cell"><div class="lbl">الحالة / التسعير</div>${p.financial_state||'-'} (${tierLabel})</div>
    </div>

    <table>
        <thead>
            <tr>
                <th style="width:5%">#</th>
                <th style="width:40%;text-align:right">البند</th>
                <th style="width:10%">الكمية</th>
                <th style="width:15%">سعر الوحدة</th>
                <th style="width:15%">الإجمالي</th>
            </tr>
        </thead>
        <tbody>
            ${pharmacyLines.length ? `<tr><td colspan="5" class="section-hdr">أولاً: الأدوية والخدمات الموصوفة (وصفات معتمدة مالياً)</td></tr>${pharRows}` : ''}
            ${billLines.filter(l=>l.group==='accommodation').length ? `<tr><td colspan="5" class="section-hdr">ثانياً: الإقامة والخدمات اليومية</td></tr>${billLines.filter(l=>l.group==='accommodation').map((l,i)=>`<tr><td style="border:1px solid #ddd;padding:4px;text-align:center">${(pharmacyLines.length||0)+i+1}</td><td style="border:1px solid #ddd;padding:4px;text-align:right">${l.label} — ${l.roomGrade||''}</td><td style="border:1px solid #ddd;padding:4px;text-align:center">${l.qty}</td><td style="border:1px solid #ddd;padding:4px;text-align:center">${fmt(l.unitPrice)}</td><td style="border:1px solid #ddd;padding:4px;text-align:center;font-weight:bold">${fmt(l.total)} ج.م</td></tr>`).join('')}` : ''}
            ${billLines.filter(l=>l.group.startsWith('surgery_')).length ? `<tr><td colspan="5" class="section-hdr">ثالثاً: رسوم العمليات الجراحية</td></tr>${billLines.filter(l=>l.group.startsWith('surgery_')).map((l,i)=>`<tr><td style="border:1px solid #ddd;padding:4px;text-align:center">${(pharmacyLines.length+billLines.filter(x=>x.group==='accommodation').length)+i+1}</td><td style="border:1px solid #ddd;padding:4px;text-align:right">${l.label}</td><td style="border:1px solid #ddd;padding:4px;text-align:center">1</td><td style="border:1px solid #ddd;padding:4px;text-align:center">${fmt(l.unitPrice)}</td><td style="border:1px solid #ddd;padding:4px;text-align:center;font-weight:bold">${fmt(l.total)} ج.م</td></tr>`).join('')}` : ''}
            ${billLines.filter(l=>l.group==='extras').length ? `<tr><td colspan="5" class="section-hdr">رابعاً: إضافات أخرى</td></tr>${billLines.filter(l=>l.group==='extras').map((l,i)=>`<tr><td style="border:1px solid #ddd;padding:4px;text-align:center">${(pharmacyLines.length+billLines.filter(x=>x.group==='accommodation'||x.group.startsWith('surgery_')).length)+i+1}</td><td style="border:1px solid #ddd;padding:4px;text-align:right">${l.label}</td><td style="border:1px solid #ddd;padding:4px;text-align:center">${l.qty}</td><td style="border:1px solid #ddd;padding:4px;text-align:center">${fmt(l.unitPrice)}</td><td style="border:1px solid #ddd;padding:4px;text-align:center;font-weight:bold">${fmt(l.total)} ج.م</td></tr>`).join('')}` : ''}
        </tbody>
    </table>

    <div style="max-width:280px;margin-right:auto;">
        ${pharSub  > 0 ? `<div class="summary-row"><span>أدوية وخدمات موصوفة</span><span>${fmt(pharSub)} ج.م</span></div>` : ''}
        ${accSub   > 0 ? `<div class="summary-row"><span>إقامة وخدمات يومية</span><span>${fmt(accSub)} ج.م</span></div>` : ''}
        ${surSub   > 0 ? `<div class="summary-row"><span>رسوم العمليات</span><span>${fmt(surSub)} ج.م</span></div>` : ''}
        ${extSub   > 0 ? `<div class="summary-row"><span>إضافات أخرى</span><span>${fmt(extSub)} ج.م</span></div>` : ''}
        <div class="summary-row total"><span>الإجمالي الكلي</span><span>${fmt(grand)} ج.م</span></div>
    </div>

    ${notes ? `<div style="font-size:9px;color:#555;margin-top:6px;padding:4px 8px;background:#fffde7;border-radius:4px;">ملاحظات: ${notes}</div>` : ''}

    <div style="display:flex;justify-content:space-around;align-items:flex-end;margin-top:28px;padding-top:8px;">
        <span class="sig-line">توقيع المريض / ولي الأمر</span>
        <span class="sig-line">توقيع المسؤول المالي</span>
        <span class="sig-line">توقيع رئيس القسم</span>
    </div>

    <div style="text-align:center;font-size:7px;color:#aaa;margin-top:8px;border-top:1px dashed #ddd;padding-top:4px;">
        وثيقة مالية — Patient Final Bill | ${new Date().toISOString().slice(0,19)}
    </div>
</div>

<button class="print-btn no-print" onclick="window.print()">🖨️ طباعة الفاتورة</button>

</body>
</html>`;

        const win = window.open('', '_blank', 'width=850,height=750');
        if (!win) { window.showToast('الرجاء السماح بالنوافذ المنبثقة', 'error'); return; }
        win.document.write(html);
        win.document.close();
        setTimeout(() => win.print(), 700);
    }

    // ── Reset ─────────────────────────────────────────────────────────────
    function pbResetBill() {
        if (!confirm('هل تريد تفريغ الفاتورة وبدء فاتورة جديدة؟')) return;
        selectedPatient = null;
        pricingTier = 'reference';
        pharmacyLines = [];
        billLines = [];
        surgeryGroupCounter = 0;
        localIdCounter = 0;

        const srchEl = document.getElementById('pbPatientSearch');
        if (srchEl) srchEl.value = '';
        document.getElementById('pbPatientResults')?.innerHTML && (document.getElementById('pbPatientResults').innerHTML = '');
        document.getElementById('pbSelectedPatientInfo')?.classList.add('hidden');
        document.getElementById('pbWorkArea')?.classList.add('hidden');
        document.getElementById('pbBillNotes') && (document.getElementById('pbBillNotes').value = '');
    }

    // ── Init ───────────────────────────────────────────────────────────────
    function init() {
        try {
            createBillingSection();

            window.pbSearchPatient      = pbSearchPatient;
            window.pbSetPricingTier     = window.pbSetPricingTier; // already assigned above
            window.pbSelectPatient      = pbSelectPatient;
            window.pbOnAccommCategoryChange = pbOnAccommCategoryChange;
            window.pbAddAccommodationLine   = pbAddAccommodationLine;
            window.pbAddSurgeryGroup        = pbAddSurgeryGroup;
            window.pbOnInsDepTypeChange     = pbOnInsDepTypeChange;
            window.pbAddInsuranceDeposit    = pbAddInsuranceDeposit;
            window.pbSearchExtra            = pbSearchExtra;
            window.pbAddExtraLine           = pbAddExtraLine;
            window.pbRemoveLine             = pbRemoveLine;
            window.pbRemoveSurgeryGroup     = pbRemoveSurgeryGroup;
            window.pbUpdateLineQty          = pbUpdateLineQty;
            window.pbSaveBill               = pbSaveBill;
            window.pbPrintBill              = pbPrintBill;
            window.pbResetBill              = pbResetBill;

            window.patientBillingReady = true;
            console.log('✅ Patient Billing Module ready');
        } catch(e) {
            console.error('❌ Patient Billing Module failed:', e);
            window.patientBillingReady = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();