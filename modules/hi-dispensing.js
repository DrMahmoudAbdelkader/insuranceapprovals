/* v4.25 (Nov 2026) — DATE-FRAME GUARD + EDITABLE YEAR.
 *  • A dispensing date (every day of a repeated period, and a bill moved to another approval) must lie inside the approval's own issue_date … expiry_date. Refused for EVERYONE, admins and the owner included.
 *    The admin privilege stays: pick an approval that is already expired today and record dispensings dated inside its frame (confirm box kept).
 *  • Year part of the dispensing date: defaults to the current year, admins can click it and type another year (e.g. 2025) without paging the calendar back; other users keep it fixed.
 */
/* v4.24 (Nov 2026) — CLAIMED APPROVALS ARE MARKED BEFORE DISPENSING STARTS + OWNER-ONLY REOPEN.
 *  • The approval picker is split in two groups: «موافقات متاحة للصرف» and «🔒 مُطالَب بها». A claimed approval shows the claim name, is disabled for ordinary users and admins (expired or not),
 *    is never auto-picked, and the save is stopped with a clear message (the database rule stays the last line of defence).
 *  • The APP OWNER ONLY (OWNER_USER_ID / AccessControl.isOwner — NOT every admin) gets «🔓 إعادة فتح للصرف» on a claimed approval: reason is mandatory, it is logged (approval_claim_reopens),
 *    and the reopen closes by itself when the next claim is created (or by «🔒 إغلاق» ). Needs sql/hi_claimed_approval_guard.sql — without it nothing is reopened and the lock simply stays.
 *  • «⇄ نقل» never offers a claimed approval as a target.
/* v4.23 (Nov 2026) — IV / injectable OUTPATIENT visit = TWO separate lines: «كشف طبي» 40 + «إشراف طبي» 75 (= 115). Oral outpatient visit = «كشف طبي» 40 only (unchanged).
/* v4.22 (Nov 2026) — BILL KIND TABS (عيادة خارجية / إقامة داخلية / رعاية مركزة / عمليات) + mandatory outpatient visit fee choice (40 / 75 / none-when-no-meds),
 *  IV warning (insisting locks the line: notes = visit_fee:manual), one fee per visit, residence-period checks (discharge day inside the stay). Needs hi_med_standard_names.sql for the route columns (works without it using drug names). */
/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «صرف جديد» · formerly purchases-enhanced.js ══ */
/**
 * Purchases Enhanced Module — Multi-item dispensing
 * v4.18 — MOVE A SAVED BILL: «⇄ نقل إلى موافقة أخرى» button in the history panel of an approval (beside «صرف جديد من هذا الصرف» / «تعديل هذا الصرف نفسه») moves all its lines to another approval of the SAME patient (logged in the edit trail).
 * v4.17 — REPEAT BILL FOR A PERIOD: «🔁 تكرار نفس الصرف يوميًا حتى» under the dispensing date saves the same cart once for every day from the start date to the end date, in one request.
 * v4.16 — RESTORED: Tab on the approval box jumps straight to the item search (window-level capture listener, auto-picks a single approval, retries focus; isShown no longer fails for position:fixed parents).
 * v4.15 — (1) APPROVAL PICKER: option text now starts with the EXPIRY DATE (+ days left) and a shortened description; the full description + expiry badge show in the panel under the select.
 *        (2) PRICE RANGE FILTER «من / إلى» + sort next to the item search (price used = hi_price, else public_price; items without a price are hidden while a price limit is set).
 * v4.14 — BILLS LIST REDESIGNED AS A TABLE (lower half of the screen): sortable columns, filters (text · my bills only · user · submission/dispensing date range), paging. Row click = items + edit history.
 * v4.13 — FULL EDIT TRAIL: every saved edit of a bill writes one row to hi_purchase_edit_log (who · when · what: date / added / removed / qty / price). The bills list shows the creator AND the
 *        last editor with time, per-line «added by / last edited by», and the whole edit history of a bill when it is opened (needs hi_purchase_edit_log.sql; works without it, showing only the last edit).
 * v4.12 — «فواتير الصرف الأخيرة» list on the empty screen: every user sees the latest bills, HIS OWN FIRST and highlighted, each with «✏️ تعديل» (owner or admin).
 *        Editing re-uses the v4.4 in-place edit; the patient AND the approval are LOCKED while editing (a bill on a wrong patient is refunded in the refund module, then re-entered).
 * v4.11 — KEYBOARD-FIRST FLOW: patient search is focused automatically (page open / after every save); Enter picks the patient, then the cursor walks by itself
 *        patient → approval → date (month, day) → item search → quantity → Enter adds → … → Ctrl+Enter saves → back to the patient search. F2 = patient search, F3 = date (month), F4 = item search.
 *        The empty page now shows a start panel (steps, today's counters, recent patients with Alt+1…9, shortcut list).
 * v4.10 — SEGMENTED DISPENSING DATE: fixed read-only current year + empty MM + DD parts; auto-jump month→day, ← → ↑ ↓ keys, paste support (see mountDateField).
 * v4.9 — PRICES KEEP TWO DECIMALS: all price parsing / rounding / display uses local helpers (pnum, round2, money2) → 17.6 is shown and saved as 17.60, never as 18.
 * v4.8 — MOST-USED ITEMS FIRST: the service search ranks items by how often they were dispensed (last POP_SAMPLE purchase lines). Relevance still wins when text is typed;
 *        popularity breaks ties, and orders the list when nothing is typed. Items above POP_BADGE uses get a «🔥 شائع» tag. Counts are cached in localStorage (6h) and refreshed in the background.
 *        Bundle loading is now paged (previously silently truncated at 1000 bundle items).
 * v4.7 — (1) BUNDLES: the saved bundles (hi_bundles + hi_bundle_items, built in «تكوين الحِزم») appear as one-click buttons above the service search.
 *            One click copies ALL the bundle's items into the cart with the bundle quantities and the CURRENT catalogue price; a warning banner asks the user to
 *            review quantities/prices (every line stays editable), delete the lines he does not want in this bill, or add other items the normal way. Nothing is saved until «حفظ».
 *        (2) DISPENSING DATE IS NEVER AUTO-FILLED: the field only holds the YEAR («2026-»); the user types month + day (or picks from the 📅 calendar).
 *            Saving is refused until a real, complete date is entered.
 * v4.5 — history shows each bill as one line with TWO actions: «📋 صرف جديد من هذا الصرف» (copies its items into the cart, saved as a NEW bill, original untouched — the default way to resubmit)
 *        and «✏️ تعديل هذا الصرف نفسه» (in-place edit, v4.4 below).
 * v4.4 — «✏️ استدعاء وتعديل»: recall a past dispensing (one date of the chosen approval) from the history panel, remove / add / change lines, save right away
 *        (new lines are INSERTED, changed qty/price/date PATCHED, removed lines DELETED on the purchases table).
 * v4 — drop-in replacement for v3 (same file name, same global function names, same element ids → index.html is unchanged).
 *
 * WHAT CHANGED IN v4
 *   • CATEGORIES: the chip "tabs" are replaced by a clean card grid in a FIXED order (service_types.display_order), with an Arabic
 *     display label + icon + one-line instruction per category (CATEGORY_UI below — display only, the DB names are untouched).
 *     Empty categories are hidden. Works with the unified catalogue (hi_catalog_cleanup_v3.sql).
 *   • BLANK GAP ABOVE THE LIST — FIXED: the search box now lives in its own `position:relative` wrapper (#hiSearchWrap) and the dropdown is
 *     anchored to THAT wrapper. Before, the dropdown was anchored to a grid cell stretched by the tall category chips next to it,
 *     so it opened ~150px below the input. The category block now takes its own full row so it can never stretch the search cell.
 *   • COMPOUND PRICING («نفس الخدمة بأكثر من سعر»): services whose price depends on a variable — room grade (درجة الإقامة), surgery class,
 *     stay length, physician rank — are shown ONCE in the list as a group (price_group). Choosing it opens a second step «اختر الدرجة»
 *     with every variant and its price; the grade chosen last is highlighted on the next group so the whole bill uses one grade consistently.
 *   • PRICE: the proposed price is now the health-insurance price (hi_price), falling back to public_price only when hi_price is empty
 *     (tagged «سعر عام» so nobody mistakes it). One switch: PRICE_MODE below.
 *   • GUIDANCE: dismissible 4-step guide, a context hint under the search box, a readiness checklist (approval / date / items) next to the
 *     save button, and a confirmation when any line price was changed from the proposed one.
 *   • display: «&amp;» in old names is shown as «&»; a price-less service says so and asks for a manual price.
 *
 * WHAT CHANGED IN v4.2
 *   • «صنف آخر» — a last row in the service list lets the user type a one-off item name + pick one of the real service categories (service_types).
 *     It is NOT added to the catalogue: it is saved only on its own purchases row (service_item_id = NULL, custom_item_name, custom_type_id → service_types.id)
 *     and is printed on the claim like any other item, grouped under the chosen category.
 *   • STAY PERIOD — for every service of the «رسوم اقامه» category (accommodation, monitor, infusion pump, oxygen, ventilator…) an optional
 *     «تحديد فترة الإقامة (من – إلى)» switch opens two date fields. Quantity = number of days (read-only, derived from the dates), the price
 *     entered/proposed is the price of ONE day, the line total = days × day price. The period is saved on the row (stay_from, stay_to) and printed on the claim.
 *   Needs hi_custom_items_and_stay_periods.sql (new purchases columns) to be run once.
 *
 * KEPT FROM v3: paged catalogue loading (the API returns max 1000 rows per request) · single cart state (window.cartItems) · double-submit
 *   lock · save-vs-dashboard error separation · approval re-check at submit · same item at a different price = separate line · escaping +
 *   delegated handlers · mandatory insurance dialog · search that ignores diacritics / alef / ya / ta-marbuta variants.
 */

(function () {
    'use strict';

    if (!window.RCM) { console.error('purchases-enhanced: shared-utils.js (window.RCM) is required'); return; }
    const U = window.RCM;
    // v4.9 · PRICES KEEP THEIR PIASTRES — local number helpers, so a price such as 17.6 is read as 17.60 and never rounded to 18
    // (independent of any rounding inside the shared window.RCM helpers).
    const pnum   = v => { if (v == null || v === '') return 0; const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).trim()); return isFinite(n) ? n : 0; };
    const round2 = v => Math.round((pnum(v) + Number.EPSILON) * 100) / 100;
    const money2 = (v, d) => { const k = (d == null ? 2 : d); return pnum(v).toLocaleString('en-US', { minimumFractionDigits: k, maximumFractionDigits: k }); };
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const $ = id => document.getElementById(id);
    const MAX_DROPDOWN = 60;
    const PAGE = 1000;          // the API never returns more than this per request

    // ── Audit helpers (shared by the three hi-* modules — whichever loads first defines them) ──
    //  cairoTime(v): any timestamp → «YYYY-MM-DD HH:mm» in Cairo local time (Africa/Cairo handles the summer-time switch by itself).
    //                A value with no UTC offset («2026-10-28 11:05:00») is treated as UTC, which is how the database stores it.
    //  userNames(ids): auth uid → display name (profiles table), cached; unknown ids fall back to «مستخدم xxxxxxxx».
    const AUD = window.hiAudit || (window.hiAudit = (function () {
        const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
        function cairoTime(v) {
            if (!v) return '—';
            let s = String(v).trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;                                              // a plain date has no time to convert
            if (/^\d{4}-\d{2}-\d{2}[T ]\d/.test(s) && !/(Z|[+-]\d{2}(:?\d{2})?)$/.test(s)) s = s.replace(' ', 'T') + 'Z';
            const d = new Date(s); if (isNaN(d.getTime())) return String(v);
            const p = {}; fmt.formatToParts(d).forEach(x => { p[x.type] = x.value; });
            return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
        }
        const cache = {};
        async function userNames(ids) {
            const want = [...new Set((ids || []).filter(Boolean).map(String))];
            const miss = want.filter(i => !(i in cache));
            for (let i = 0; i < miss.length; i += 100) {
                const part = miss.slice(i, i + 100);
                try {
                    const r = await axios.get(`${SUPABASE_URL}/rest/v1/profiles?select=*&id=in.(${part.map(encodeURIComponent).join(',')})&limit=1000`, { headers: window.getHeaders ? window.getHeaders() : {} });
                    (r.data || []).forEach(u => { cache[String(u.id)] = ['full_name', 'username', 'email'].map(c => u[c]).find(Boolean) || ''; });
                    part.forEach(id => { if (!(id in cache)) cache[id] = ''; });
                } catch (e) { console.warn('audit: user names lookup failed', e); }
            }
            const out = {}; want.forEach(id => { out[id] = cache[id] || ('مستخدم ' + id.slice(0, 8)); });
            return out;
        }
        return { cairoTime, userNames };
    })());

    // 'hi'     → proposed price = hi_price (fallback public_price when hi_price is empty)  ← health-insurance workflow
    // 'public' → proposed price = public_price (v3 behaviour)
    const PRICE_MODE = 'hi';

    // Display-only decoration per category (key = service_types.type_name exactly). Unknown categories still work (they just show their DB name).
    const CATEGORY_UI = {
        'Medication':                   { label: 'الأدوية',                    icon: '💊', hint: 'اكتب اسم الدواء التجاري أو المادة الفعالة. لكل جنيس سعره — اختر العبوة والتركيز المطابقين لما صُرف.' },
        'Lab Investigation':            { label: 'التحاليل الطبية',            icon: '🧪', hint: 'اكتب اسم التحليل بالإنجليزية أو العربية (مثال: CBC أو صورة دم).' },
        'Scan/Radiology':               { label: 'الأشعة والتصوير',            icon: '🩻', hint: 'أشعة عادية / مقطعية / رنين / موجات صوتية / مسح ذري — اكتب نوع الفحص ثم المنطقة (مثال: مقطعية صدر).' },
        'Pathology':                    { label: 'الباثولوجي',                 icon: '🔬', hint: 'التسعير حسب حجم العينة (صغيرة / كلية / جذرية) أو نوع الصبغة المناعية.' },
        'Intervention_Radiology':       { label: 'الأشعة التداخلية والقسطرة',  icon: '💉', hint: 'السعر لا يشمل المستلزمات — أضفها من «المستلزمات» عند الحاجة.' },
        'O.R':                          { label: 'العمليات والجراحة',          icon: '🏥', hint: 'أتعاب الجراح والتخدير ورسم غرفة العمليات: اختر تصنيف العملية ثم درجة إقامة المريض. عند أكثر من عملية: الأعلى كاملة + 50% من كل عملية أخرى (حد أقصى 3).' },
        'Medical Care & Consultations': { label: 'الرعاية الطبية والكشف',      icon: '🩺', hint: 'الكشف حسب درجة الطبيب (أخصائي / استشاري / خبير) والرعاية اليومية حسب درجة الإقامة ومدتها.' },
        'Specialty & Therapy Services': { label: 'الأقسام التخصصية والعلاج',   icon: '🧑‍⚕️', hint: 'ابدأ باسم القسم (عيون، عظام، أنف وأذن، أسنان، علاج طبيعي، غسيل كلوي) ثم الإجراء.' },
        'رسوم اقامه':                   { label: 'الإقامة والمرافق',           icon: '🛏️', hint: 'الكمية = عدد الليالي. اختر درجة الإقامة، ومرافق المريض بند منفصل.' },
        'Consumables':                  { label: 'المستلزمات',                 icon: '🧰', hint: 'اكتب اسم المستلزم أو مقاسه (مثال: كانيولا 18).' },
        'Blood Transfusion':            { label: 'نقل الدم',                   icon: '🩸', hint: 'الدم يُعامل كمستلزم؛ راجع الكمية بعناية.' },
        'Other_Services':               { label: 'خدمات أخرى',                 icon: '📋', hint: 'خدمات لا تندرج تحت الأقسام الأخرى.' }
    };
    const ALL_UI = { label: 'كل الخدمات', icon: '📚' };

    // ── v4.2: one-off «صنف آخر» + stay period ───────────────────────────────
    const CUSTOM_ID = 'custom';                                   // value of #selectedServiceItemId while a one-off item is being entered
    // the category of a one-off item is ALWAYS one of the real service categories (service_types.id) — it is what the claim groups and counts it under
    function customTypeList() {
        const real = Object.keys(_typeNames).filter(id => CATEGORY_UI[_typeNames[id]]);          // v4.6: only the categories the screen knows — legacy price-list names («تحاليل طبية» …) printed as separate tables on the claim
        return (real.length ? real : Object.keys(_typeNames)).map(id => ({ id, name: _typeNames[id], label: catUI(_typeNames[id]).label, order: _typeOrder[id] == null ? 999 : _typeOrder[id] }))
            .sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label, 'ar'));
    }
    // v4.16 — EVERY residence-type service carries the from–to period, not only the ones whose category happens to be named «رسوم اقامه».
    // The ICU / intermediate care / incubator / patient-and-companion stay / air-mattress prices (type 41) failed before: they were matched by the category NAME only.
    // Now matched by name, by category id, by price_basis_code and, for per-day wording, by the item name.
    const STAY_TYPE_NAMES = ['رسوم اقامه', 'الرعاية المركزة والحضانات', 'اقامه', 'إقامة داخلية', 'رسوم مرافق مريض', 'رسوم فتح غرفه القسم الداخلي', 'رسوم فتح غرفه قسم البرايفت'];
    const STAY_TYPE_IDS = ['41'];                                 // service_types.id of the residence / ICU / incubator category
    const STAY_BASIS_RE = /^(ICU_|NEO|STAY_)/;                    // price_basis_code of those prices: ICU_DAY, ICU_DEVICE, NEO, STAY_PATIENT, STAY_COMPANION, STAY_EXTRA
    const STAY_DAILY_TYPE_IDS = ['41', '42', '15'];               // categories where an item worded «يوميًا / لليلة / في اليوم» is a per-day charge
    const STAY_DAILY_RE = /يومي(?!ن)|لليلة|في اليوم/;      // «يوميًا / يومية / يوميا» — but NOT «يومين» (a 2-day tier, not a per-day price)
    const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
    let _custom = false;                                          // true while «صنف آخر» is the selected entry
    let _lastStay = null;                                         // v4.16: last from–to period used in this dispensing → pre-filled for the next daily service
    let _icu = { open: false, from: '', to: '', add: {} };   // v4.16: ICU quick panel state
    let _ward = { open: false, from: '', to: '', prices: [80, 50, 80], xName: '', xPrice: '' }; // inpatient ward quick panel

    let _submitting = false;
    let _bundles = null;        // v4.7: active bundles [{id,name,note,items:[{service_item_id,quantity}]}] — null until loaded
    let _bundleErr = false;     // bundles could not be read (table missing / no permission) → the box stays hidden
    let _bundleBusy = false;
    let _bundleNames = [];      // bundles added to the CURRENT cart
    let _bundleAck = true;      // false while a bundle was added and the user has not confirmed he reviewed quantities/prices
    let _copyFrom = null;       // v4.5: {date} while the cart holds a COPY of a past bill that will be saved as a NEW bill (the original is never touched)
    let _edit = null;           // v4.4: {approvalId, date, rows:{id→original row}} while a past dispensing is recalled for editing; null = normal new dispensing
    let _histGroups = [];       // previous dispensings (bills) of the history panel currently shown — source for «استدعاء»
    let _typeFilter = '';       // '' = all categories
    let _pf = { from: null, to: null, sort: 'auto' };   // v4.15: price-range filter + sort of the item search
    let _lastRenderKey = null;  // search term + category of the list on screen (avoids re-rendering — and losing the highlight — on focus/click/keyup)
    let _activeIdx = -1;        // keyboard highlight in the dropdown
    let _typeNames = {};        // id -> name (fresh)
    let _typeOrder = {};        // id -> display_order
    let _loadInfo = { count: 0, at: null, error: null };
    let _lastVariant = '';      // the grade (variant label) chosen last in this bill — highlighted on the next group
    let _ddView = null;         // null = list, or a group key while the variants step is open
    let _ddPath = [];           // choices already made inside the open group (e.g. ['تصنيف أ'] before the room grade is picked)
    let _ddChoices = [];        // the values listed in the current step (rows refer to them by index)
    const _patientSeq = U.sequence();

    // ── small helpers ────────────────────────────────────────────────────────
    const clean = s => String(s == null ? '' : s).replace(/&amp;/gi, '&').replace(/\s{2,}/g, ' ').trim();
    const catUI = name => CATEGORY_UI[String(name || '').trim()] || { label: name || '', icon: '📁', hint: '' };
    const isDailyWording = it => STAY_DAILY_RE.test(String((it && it.item_name) || '') + ' ' + String((it && it.price_group) || ''));
    const isStayItem = it => !!it && (STAY_TYPE_NAMES.includes(String(it._type || '').trim())
        || STAY_TYPE_IDS.includes(String(it.type_id))
        || STAY_BASIS_RE.test(String(it.price_basis_code || ''))
        || (STAY_DAILY_TYPE_IDS.includes(String(it.type_id)) && isDailyWording(it)));
    function isoToUtc(d) { const m = ISO_RE.test(d || '') ? d.split('-').map(Number) : null; return m ? Date.UTC(m[0], m[1] - 1, m[2]) : NaN; }
    // days of stay: to − from (the discharge day is never counted); a same-day stay counts as 1
    function stayDays(from, to) {
        const a = isoToUtc(from), b = isoToUtc(to);
        if (isNaN(a) || isNaN(b) || b < a) return 0;
        return Math.max(1, Math.round((b - a) / 86400000));
    }
    function storageGet(k) { try { return window.localStorage.getItem(k); } catch (_) { return null; } }
    function storageSet(k, v) { try { window.localStorage.setItem(k, v); } catch (_) { /* private mode — ignore */ } }

    function effPrice(r) {
        const pub = pnum(r.public_price), hi = pnum(r.hi_price);
        if (PRICE_MODE === 'hi' && hi > 0) return { v: hi, src: 'hi' };
        return pub > 0 ? { v: pub, src: PRICE_MODE === 'hi' ? 'public-fallback' : 'public' } : { v: 0, src: 'none' };
    }
    // A variant label may carry SEVERAL choices in one string (surgery class + room grade: «فئة أ - درجة أولى»).
    // It is split on  " - " " – " " — " " | " " / " " > " "›"  so each choice becomes its own step. Single-choice labels give one part.
    function splitVariant(label) {
        const parts = String(label == null ? '' : label).split(/\s+[-–—|\/>]\s+|\s*›\s*/).map(x => x.trim()).filter(Boolean);
        return parts.length ? parts : [''];
    }
    function groupDepth(arr) {                    // number of steps = the part count shared by ALL variants (otherwise 1 step, the full label)
        const n = splitVariant(arr[0].variant_label).length;
        return n > 1 && arr.every(i => splitVariant(i.variant_label).length === n) ? n : 1;
    }
    function variantParts(it, depth) { return depth > 1 ? splitVariant(it.variant_label) : [String(it.variant_label || '')]; }
    function dimOf(items) {                       // what the variants of a group vary by — used in the instruction text
        const t = items.map(i => String(i.variant_label || '')).join(' ');
        if (/جناح|أولى|اولى|ثانية|ثانيه|ثالثة|ثالثه|غرفة|درجات/.test(t)) return 'درجة الإقامة';
        if (/يوم|يومان/.test(t)) return 'مدة الإقامة';
        if (/استشاري|أخصائي|اخصائي|خبير/.test(t)) return 'درجة الطبيب';
        if (/م\.ك/.test(t)) return 'الجرعة';
        if (/فيلم|لقطة|ساعة|نصف/.test(t)) return 'المدة / عدد مرات الإضافة';
        return 'الخيار المناسب';
    }


    // ══ v4.1 · EXPIRED APPROVALS (admins only) + PAST-ENTRIES DIALOG + ONE DISPENSING DATE PER SUBMISSION ══
    // Admin = profiles.role === 'admin' (window.currentUserRole, set by permissions.js / loader.js / index.html) OR the app owner account.
    const OWNER_USER_ID = '9b8fa9a6-0567-4a93-8e21-d0f8bc098394';   // same id as shared-utils.js / loader.js
    const USER_TABLE   = 'profiles';                       // auth uid → display name
    const USER_NAME_COLS = ['full_name', 'username', 'email'];   // first non-empty column is shown
    function isAdminUser() {
        try {
            if (window.AccessControl && typeof window.AccessControl.isOwner === 'function' && window.AccessControl.isOwner()) return true;
            if (window.currentUser && window.currentUser.user && window.currentUser.user.id === OWNER_USER_ID) return true;
            const role = window.currentUserRole || storageGet('_cachedUserRole');
            return role === 'admin';
        } catch (_) { return false; }
    }
    // v4.25: DATE FRAME — a dispensing date must lie inside [issue_date … expiry_date] of its approval. NO ONE is exempt (admin / owner included):
    // the admin privilege is only to pick an approval that is already expired TODAY and to record dispensings dated inside its own frame.
    const isoDay = v => String(v || '').slice(0, 10);
    function frameProblem(ap, dates, no) {
        if (!ap) return '';
        const iss = isoDay(ap.issue_date), exp = isoDay(ap.expiry_date), ds = (dates || []).filter(Boolean).map(isoDay).sort();
        if (!ds.length) return '';
        const lo = ds[0], hi = ds[ds.length - 1], label = no ? ` (${no})` : '';
        if (iss && lo < iss) return `تاريخ الصرف ${fmtDMY(lo)} قبل بداية الموافقة${label} (${fmtDMY(iss)}) — لا يمكن تسجيل صرف خارج فترة الموافقة`;
        if (exp && hi > exp) return `تاريخ الصرف ${fmtDMY(hi)} بعد انتهاء الموافقة${label} (${fmtDMY(exp)}) — لا يمكن تسجيل صرف خارج فترة الموافقة`;
        return '';
    }
    const approvalIsExpired = (a, today) => !!a && (a.status !== 'active' || (a.expiry_date && a.expiry_date < today));

    // ══ v4.24 · CLAIMED APPROVALS ══
    // «claimed» = the approval is inside a real claim; the database refuses new purchases on it. The screen asks the SAME question up front (RPC hi_approval_claim_state, one source of truth
    // with the database rule); if the RPC is not installed yet it falls back to claim_approvals + financial_claims. The OWNER alone can reopen such an approval (RPC hi_reopen_claimed_approval).
    function isOwnerUser() {                      // stricter than isAdminUser(): the app owner only
        try {
            if (window.AccessControl && typeof window.AccessControl.isOwner === 'function' && window.AccessControl.isOwner()) return true;
            return !!(window.currentUser && window.currentUser.user && window.currentUser.user.id === OWNER_USER_ID);
        } catch (_) { return false; }
    }
    let _claimState = {};                          // approval id → { claimed, claimNo, claimedAt, reopened, reason, reopenedAt }
    async function loadClaimStates(ids) {
        ids = [...new Set((ids || []).map(x => String(x)).filter(x => /^\d+$/.test(x)))];
        const out = {}; if (!ids.length) return out;
        const H = { ...window.getHeaders(), 'Content-Type': 'application/json' };
        try {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_approval_claim_state`, { p_ids: ids.map(Number) }, { headers: H });
            (r.data || []).forEach(x => { out[String(x.approval_id)] = { claimed: !!x.claimed, claimNo: x.claim_number || (x.claim_id != null ? '#' + x.claim_id : ''), claimedAt: x.claimed_at || '', reopened: !!x.reopened, reason: x.reopen_reason || '', reopenedAt: x.reopened_at || '' }; });
            return out;
        } catch (e) {
            if (e?.response?.status !== 404) console.warn('hi_approval_claim_state failed, using the fallback', e?.message);
        }
        try {                                      // fallback: read the claim links directly (no reopen knowledge → the lock simply stays)
            const ca = (await axios.get(`${SUPABASE_URL}/rest/v1/claim_approvals?select=approval_id,claim_id&approval_id=in.(${ids.join(',')})&limit=5000`, { headers: window.getHeaders() })).data || [];
            const cids = [...new Set(ca.map(x => x.claim_id).filter(x => x != null))];
            const fc = {}; if (cids.length) ((await axios.get(`${SUPABASE_URL}/rest/v1/financial_claims?select=id,claim_number,generated_at,rejected_at&id=in.(${cids.join(',')})&limit=5000`, { headers: window.getHeaders() })).data || []).forEach(c => { fc[String(c.id)] = c; });
            ca.forEach(x => { const c = fc[String(x.claim_id)]; if (!c || c.rejected_at) return;         // a rejected claim no longer locks the approval
             out[String(x.approval_id)] = { claimed: true, claimNo: c.claim_number || ('#' + c.id), claimedAt: c.generated_at || '', reopened: false, reason: '', reopenedAt: '' }; });
        } catch (e2) { console.warn('claim state could not be read — the database rule still protects the save', e2?.message); }
        return out;
    }
    const claimLocked = id => { const c = _claimState[String(id)]; return !!(c && c.claimed && !c.reopened); };
    const fmtClaimAt = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };

    // ══ v4.7 · DISPENSING DATE: never defaulted to today — only the year is pre-filled, the user completes month + day ══
    function isRealISO(v) {
        if (!ISO_RE.test(v || '')) return false;
        const [y, m, d] = v.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
    }
    const yearPrefix = () => String(new Date().getFullYear()) + '-';
    function markDate() {
        const inp = $('purchaseDate'); if (!inp) return;
        const ok = isRealISO(inp.value);
        inp.classList.toggle('pe-date-ok', ok);
        inp.classList.toggle('pe-date-bad', !ok);
        const sg = $('hiDateSegs'); if (sg) { sg.classList.toggle('pe-date-ok', ok); sg.classList.toggle('pe-date-bad', !ok); }
    }
    function resetDispenseDate() {
        const inp = $('purchaseDate'); if (!inp) return;
        inp.value = yearPrefix();
        markDate();
    }
    // «2026-» → the user types 1 0 2 8 → «2026-10-28». First digit of the month > 1 (or of the day > 3) is zero-padded automatically.
    function maskDate(raw, deleting) {
        raw = String(raw || '');
        const dmy = raw.match(/^\s*(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})\s*$/);            // pasted «28/10/2026» → ISO
        if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
        const sepEnd = /[-\/.\s]$/.test(raw);
        const digits = raw.replace(/\D/g, '');
        const Y = digits.slice(0, 4);
        const r = digits.slice(4).split('');
        let M = '', D = '';
        if (r.length) {
            if (+r[0] > 1) M = '0' + r.shift();
            else if (r[0] === '1' && r[1] !== undefined && +r[1] > 2) { M = '01'; r.shift(); }
            else M = r.splice(0, 2).join('');
        }
        if (M.length === 2 && r.length) { if (+r[0] > 3) D = '0' + r.shift(); else D = r.splice(0, 2).join(''); }
        if (sepEnd && !D && M.length === 1) M = '0' + M;
        if (sepEnd && D.length === 1) D = '0' + D;
        let out = Y;
        if (M) out += '-' + M;
        if (D) out += '-' + D;
        if (!deleting && sepEnd && Y.length === 4 && D.length !== 2 && (M.length === 0 || M.length === 2)) out += '-';
        return out;
    }
    // ── v4.10 · SEGMENTED DISPENSING DATE:  [2026 fixed] - [MM] - [DD] ──
    // The year is the current year, read-only and never removed. The cursor starts on the MONTH (empty): type 1 0 → it jumps to the day by itself → type 2 8 → done.
    //   ← / → move between the parts · ↑ / ↓ change the value · «/» «-» «.» or space = next part · Backspace on an empty day goes back to the month.
    //   Year part: only ↑ / ↓ can change it (for a dispensing made in December and entered in January). The real #purchaseDate input stays the single source of truth
    //   (same .value API as before: «YYYY-MM-DD», or incomplete → refused at save), so every other part of the module works unchanged.
    function mountDateField() {
        const inp = $('purchaseDate'); if (!inp || inp.dataset.hiDate) return;
        inp.dataset.hiDate = '1';
        const keep = isRealISO(inp.value) ? inp.value : '';
        try { inp.type = 'text'; } catch (_) { /* stays a date input — still hidden below */ }
        inp.removeAttribute('min'); inp.removeAttribute('max'); inp.removeAttribute('required');
        inp.style.display = 'none'; inp.tabIndex = -1; inp.setAttribute('aria-hidden', 'true');
        const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        const wrap = document.createElement('div'); wrap.id = 'hiDateWrap'; wrap.style.cssText = 'display:flex;gap:6px;align-items:stretch;position:relative';
        inp.parentNode.insertBefore(wrap, inp); wrap.appendChild(inp);
        const segs = document.createElement('div'); segs.id = 'hiDateSegs'; segs.className = 'hi-segs'; segs.dir = 'ltr';
        segs.innerHTML = '<input id="hiDateY" class="hi-seg y" tabindex="-1" size="4" maxlength="4" inputmode="numeric" autocomplete="off" aria-label="السنة" title="السنة الحالية افتراضيًا — للمسؤول: انقر واكتب السنة مباشرة (مثل 2025) · ↑ ↓ للتغيير">' +
            '<span class="hi-sep">-</span><input id="hiDateM" class="hi-seg" inputmode="numeric" maxlength="2" placeholder="MM" autocomplete="off" aria-label="الشهر">' +
            '<span class="hi-sep">-</span><input id="hiDateD" class="hi-seg" inputmode="numeric" maxlength="2" placeholder="DD" autocomplete="off" aria-label="اليوم">';
        wrap.appendChild(segs);
        const Y = segs.querySelector('#hiDateY'), M = segs.querySelector('#hiDateM'), D = segs.querySelector('#hiDateD');
        const cal = document.createElement('button'); cal.type = 'button'; cal.id = 'hiDateCal'; cal.tabIndex = -1; cal.title = 'اختيار التاريخ من التقويم'; cal.textContent = '📅';
        const pk = document.createElement('input'); pk.type = 'date'; pk.id = 'hiDatePicker'; pk.tabIndex = -1; pk.setAttribute('aria-hidden', 'true');
        pk.style.cssText = 'position:absolute;opacity:0;pointer-events:none;width:1px;height:1px;left:0;bottom:0;padding:0;border:0';
        wrap.appendChild(cal); wrap.appendChild(pk);
        const hint = document.createElement('div'); hint.id = 'hiDateHint'; hint.dir = 'rtl';
        hint.innerHTML = '⚠ تاريخ الصرف <b>لا يُملأ تلقائياً</b> — السنة الحالية افتراضيًا (للمسؤول: انقر على السنة واكتبها مباشرة): اكتب <b>الشهر</b> ثم <b>اليوم</b> (ينتقل المؤشر تلقائياً) · الأسهم ← → للتنقل و ↑ ↓ لتغيير القيمة.';
        wrap.parentNode.insertBefore(hint, wrap.nextSibling);

        const digits = v => String(v || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '');
        const setNative = v => proto.set.call(inp, v);
        const compose = () => Y.value + '-' + M.value + (D.value ? '-' + D.value : '');
        function fill(v) {                                          // value written by other code («2026-», «2026-10-28», a recalled bill's date) → segments
            const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''), y = /^(\d{4})/.exec(v || '');
            Y.value = m ? m[1] : (y ? y[1] : String(new Date().getFullYear())); Y.dataset.last = Y.value;
            M.value = m ? m[2] : ''; D.value = m ? m[3] : '';
        }
        function commit() {                                         // segments → the real input + readiness + colour
            setNative(compose()); markDate();
            inp.dispatchEvent(new Event('input', { bubbles: true }));
            if (isRealISO(inp.value)) inp.dispatchEvent(new Event('change', { bubbles: true }));
        }
        Object.defineProperty(inp, 'value', { configurable: true, get() { return proto.get.call(inp); }, set(v) { proto.set.call(inp, v); fill(String(v == null ? '' : v)); markDate(); } });
        const go = (el, atEnd) => { el.focus(); setTimeout(() => { try { el.select(); } catch (_) { /* ignore */ } }, 0); };
        window.hiFocusDate = () => go(M);

        function onMonth() {
            let v = digits(M.value), carry = '';
            if (v.length === 1) { if (+v > 1) { M.value = '0' + v; commit(); go(D); return; } M.value = v; commit(); return; }
            if (v.length >= 2) {
                if (v[0] === '1' && +v[1] > 2) { M.value = '01'; carry = v.slice(1); }        // «1» then «5» = month 1, day starting with 5
                else { M.value = v.slice(0, 2) === '00' ? '01' : v.slice(0, 2); carry = v.slice(2); }
                commit(); go(D);
                if (carry) { D.value = carry; onDay(); }
                return;
            }
            M.value = ''; commit();
        }
        function onDay() {
            let v = digits(D.value);
            if (v.length === 1) { D.value = +v > 3 ? '0' + v : v; commit(); return; }
            if (v.length >= 2) { let d = v.slice(0, 2); if (+d > 31) d = '31'; if (d === '00') d = '01'; D.value = d; commit(); return; }   // v4.14.2: completing the date no longer jumps to the item search — focus stays until the bill is saved
            D.value = ''; commit();
        }
        M.addEventListener('input', onMonth); D.addEventListener('input', onDay);
        [M, D].forEach(el => { el.addEventListener('focus', () => setTimeout(() => { try { el.select(); } catch (_) { /* ignore */ } }, 0)); el.addEventListener('click', () => { try { el.select(); } catch (_) { /* ignore */ } }); });
        Y.addEventListener('focus', () => { try { Y.select(); } catch (_) { /* ignore */ } });
        Y.dataset.last = Y.value || String(new Date().getFullYear());
        Y.addEventListener('click', () => { try { Y.select(); } catch (_) { /* ignore */ } });
        Y.addEventListener('input', () => {                          // v4.25: admins type the year directly; everyone else keeps the fixed year
            if (!isAdminUser()) { Y.value = Y.dataset.last; return; }
            const v = digits(Y.value).slice(0, 4); Y.value = v;
            if (v.length === 4) { Y.dataset.last = v; commit(); go(M); }
        });
        Y.addEventListener('blur', () => {                           // an unfinished year («20») falls back to the last complete one
            if (!/^\d{4}$/.test(Y.value)) { Y.value = Y.dataset.last || String(new Date().getFullYear()); commit(); }
        });

        const step = (el, d, lo, hi) => { const cur = parseInt(el.value, 10); let n = isNaN(cur) ? (d > 0 ? lo : hi) : cur + d; if (n > hi) n = lo; if (n < lo) n = hi; el.value = String(n).padStart(2, '0'); commit(); try { el.select(); } catch (_) { /* ignore */ } };
        segs.addEventListener('keydown', ev => {
            const el = ev.target, k = ev.key;
            if (k === 'Enter') { ev.preventDefault(); if (!isRealISO(inp.value)) U.toast('أكمل الشهر واليوم أولاً', 'warning'); return; }   // v4.14.2: Enter on a complete date no longer jumps to the item search
            if (k === 'ArrowLeft')  { ev.preventDefault(); if (el === D) go(M); else if (el === M) go(Y); return; }
            if (k === 'ArrowRight') { ev.preventDefault(); if (el === Y) go(M); else if (el === M) go(D); return; }
            if (k === 'ArrowUp' || k === 'ArrowDown') {
                ev.preventDefault(); const d = k === 'ArrowUp' ? 1 : -1;
                if (el === M) step(M, d, 1, 12); else if (el === D) step(D, d, 1, 31);
                else if (el === Y) { Y.value = String((parseInt(Y.value, 10) || new Date().getFullYear()) + d); Y.dataset.last = Y.value; commit(); try { Y.select(); } catch (_) { /* ignore */ } }
                return;
            }
            if (el === Y) { if (!isAdminUser() && (k.length === 1 || k === 'Backspace' || k === 'Delete')) ev.preventDefault(); return; }       // v4.25: only admins may type over the year
            if (k === 'Backspace' && !el.value && el === D) { ev.preventDefault(); go(M); return; }
            if (/^[\/\-.,\s]$/.test(k)) {                              // separator = "this part is finished"
                ev.preventDefault();
                if (el === M && M.value) { if (M.value.length === 1) M.value = '0' + M.value; commit(); go(D); }
                else if (el === D && D.value.length === 1) { D.value = '0' + D.value; commit(); }
            }
        });
        segs.addEventListener('paste', ev => {                          // «28/10/2026» or «2026-10-28» pasted into any part
            const t = (ev.clipboardData && ev.clipboardData.getData('text')) || '';
            let m = /(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/.exec(t), y, mo, d;
            if (m) { y = m[1]; mo = m[2]; d = m[3]; } else if ((m = /(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/.exec(t))) { d = m[1]; mo = m[2]; y = m[3]; } else return;
            ev.preventDefault(); Y.value = y; Y.dataset.last = y; M.value = mo.padStart(2, '0'); D.value = d.padStart(2, '0'); commit(); go(D);
        });

        fill(keep || yearPrefix()); markDate();
        cal.addEventListener('click', () => {
            pk.value = isRealISO(inp.value) ? inp.value : '';
            try { if (pk.showPicker) pk.showPicker(); else { pk.focus(); pk.click(); } } catch (_) { pk.focus(); pk.click(); }
        });
        pk.addEventListener('change', () => { if (pk.value) { inp.value = pk.value; markDate(); inp.dispatchEvent(new Event('input', { bubbles: true })); updateReady(); } });
    }

    function relabelDispenseDate() {
        const inp = $('purchaseDate'); if (!inp) return;
        mountDateField(); mountRangeBox();
        let lb = document.querySelector('label[for="purchaseDate"]');
        if (!lb && inp.parentNode) lb = inp.parentNode.querySelector('label');
        if (lb && !lb.dataset.hiRelabeled) {
            lb.textContent = 'تاريخ الصرف الفعلي (يُطبَّق على كل الأصناف المختارة)';
            lb.dataset.hiRelabeled = '1';
        }
    }

    let _histSeq = 0;
    // audit columns (last_edited_by / last_edited_at, see hi_audit_trail.sql) are optional on the read side: if the migration has not been run
    // the select answers 400 and we fall back to the next, narrower column list. _histTryIdx remembers which one works.
    let _histTryIdx = 0;
    const _histHasAudit = () => _histTryIdx === 0 || _histTryIdx === 2;
    async function fetchPurchaseHistory(approvalId) {
        const H = { headers: window.getHeaders() };
        const hq = cols => `${SUPABASE_URL}/rest/v1/purchases?select=${cols}` +
            `&approval_id=eq.${U.intId(approvalId)}&order=service_date.desc,id.desc&limit=1000`;
        const BASE = 'id,service_item_id,quantity,unit_price,service_date,created_by,created_at';
        const EXT = ',custom_item_name,custom_type_id,stay_from,stay_to', AUDC = ',last_edited_by,last_edited_at';
        const tries = [BASE + EXT + AUDC, BASE + EXT, BASE + AUDC, BASE];            // widest first; columns not migrated yet → next one
        let rows = null, lastErr = null;
        for (let i = _histTryIdx; i < tries.length; i++) {
            try { rows = (await axios.get(hq(tries[i]), H)).data || []; _histTryIdx = i; lastErr = null; break; }
            catch (e) { if (e?.response?.status !== 400) throw e; lastErr = e; }
        }
        if (!rows) throw lastErr;
        if (!rows.length) return [];

        // item names: from the loaded catalogue first, the rest from the DB
        const names = {};
        (window.allServiceItemsForSearch || []).forEach(i => { names[i.id] = clean(i.item_name); });
        const missing = [...new Set(rows.map(r => r.service_item_id))].filter(id => id != null && !(id in names));
        if (missing.length) {
            try {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/service_items_backup?select=id,item_name&id=in.(${missing.join(',')})&limit=1000`, H);
                (r.data || []).forEach(i => { names[i.id] = clean(i.item_name); });
            } catch (e) { console.warn('history: item names lookup failed', e); }
        }
        // creators + last editors (best effort — falls back to a short uid)
        const users = await AUD.userNames(rows.flatMap(r => [r.created_by, r.last_edited_by]));
        return rows.map(r => ({
            item: (r.custom_item_name ? clean(r.custom_item_name) + ' (صنف آخر' + (_typeNames[String(r.custom_type_id)] ? ' · ' + catUI(_typeNames[String(r.custom_type_id)]).label : '') + ')'
                   : (names[r.service_item_id] || ('#' + r.service_item_id))) +
                (r.stay_from && r.stay_to ? ` — إقامة ${r.stay_from} ← ${r.stay_to}` : ''),
            qty: r.quantity, price: r.unit_price, date: r.service_date,
            id: r.id, service_item_id: r.service_item_id, custom_item_name: r.custom_item_name || null, custom_type_id: r.custom_type_id || null,
            stay_from: r.stay_from || null, stay_to: r.stay_to || null, name: r.custom_item_name ? clean(r.custom_item_name) : (names[r.service_item_id] || ('#' + r.service_item_id)),
            at: r.created_at,
            by: r.created_by ? users[String(r.created_by)] : '—', byId: r.created_by || null,
            editedAt: r.last_edited_at || null, editedBy: r.last_edited_by ? users[String(r.last_edited_by)] : null
        }));
    }

    // ── v4.3: previous dispensings on the chosen approval — shown ON DEMAND in a panel under the approval (no popup) ──
    function ensureHistBox() {
        let box = $('hiHistBox');
        if (!box) {
            const d = $('approvalDescription'); if (!d || !d.parentNode) return null;
            box = document.createElement('div'); box.id = 'hiHistBox'; box.dir = 'rtl';
            d.parentNode.insertBefore(box, d.nextSibling);
        }
        return box;
    }
    const HIST_BTN_TXT = '📜 عرض الصرف السابق على هذه الموافقة';
    function resetHistory(approvalId) {              // called when the approval (or patient) changes: button only, panel closed
        _histSeq++;
        const box = ensureHistBox(); if (!box) return;
        box.innerHTML = approvalId
            ? `<button type="button" class="pe-histbtn" data-act="togglehist" data-aid="${U.escapeHtml(approvalId)}">${HIST_BTN_TXT}</button><div id="hiHistPanel"></div>`
            : '';
    }
    async function toggleHistory(btn) {
        const panel = $('hiHistPanel'); if (!btn || !panel) return;
        if (panel.innerHTML) { panel.innerHTML = ''; btn.textContent = HIST_BTN_TXT; _histSeq++; return; }   // second press hides it
        await loadHistoryPanel(btn.dataset.aid);
        if ($('hiHistPanel') && $('hiHistPanel').innerHTML) btn.textContent = '🔼 إخفاء الصرف السابق';
    }
    async function loadHistoryPanel(approvalId) {
        const panel = $('hiHistPanel'); if (!panel || !approvalId) return;
        const my = ++_histSeq;
        panel.innerHTML = '<div class="pe-hint">جارٍ تحميل الصرف السابق…</div>';
        let rows;
        try { rows = await fetchPurchaseHistory(approvalId); }
        catch (e) { console.error('history error', e); if (my === _histSeq) panel.innerHTML = '<div class="pe-hint" style="color:#dc2626">تعذر تحميل سجل الصرف السابق: ' + U.escapeHtml(U.errMsg(e)) + '</div>'; return; }
        if (my !== _histSeq) return;                                  // user picked another approval / closed the panel meanwhile
        if (!rows.length) { panel.innerHTML = '<div class="pe-hint">لا يوجد صرف سابق مسجَّل على هذه الموافقة</div>'; return; }
        const e = U.escapeHtml;
        const total = rows.reduce((a, r) => a + pnum(r.qty) * pnum(r.price), 0);
        // one «bill» = the rows saved by ONE submission (same تاريخ الصرف + same وقت التسجيل); newest first
        const gmap = {};
        rows.forEach(r => { const k = (r.date || '') + '|' + (r.at || ''); (gmap[k] = gmap[k] || { date: r.date || '', at: r.at || '', by: r.by, rows: [] }).rows.push(r); });
        _histGroups = Object.values(gmap).sort((x, y) => (y.date.localeCompare(x.date)) || (y.at.localeCompare(x.at)));
        // The bill's CREATOR is the user of its OLDEST line (lines added later by an edit have higher ids and carry the editor's id),
        // so editing a bill can never turn the editor into its creator. The LAST EDIT is the newest edit stamp among the lines left.
        _histGroups.forEach(g => {
            const first = g.rows.reduce((a, r) => (a == null || pnum(r.id) < pnum(a.id)) ? r : a, null);
            if (first) { g.by = first.by; g.byId = first.byId; }
            { const me = window.currentUser?.user?.id || null; g.mine = !!(me && g.byId && String(g.byId) === String(me)); }
            const ed = g.rows.filter(r => r.editedAt).sort((a, b) => String(b.editedAt).localeCompare(String(a.editedAt)))[0];
            g.edit = ed ? { by: ed.editedBy, at: ed.editedAt } : null;
        });
        const detail = g => `<table>
              <thead><tr><th>اسم الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead>
              <tbody>${g.rows.map(r => `<tr><td>${e(r.item)}</td><td class="c"><b>${e(r.qty)}</b></td><td class="c">${e(money2(pnum(r.price), 2))}</td><td class="c"><b>${e(money2(pnum(r.qty) * pnum(r.price), 2))}</b></td></tr>`).join('')}</tbody></table>`;
        const lines = _histGroups.map((g, gi) => {
            const gt = g.rows.reduce((a, r) => a + pnum(r.qty) * pnum(r.price), 0);
            return `<div class="pe-bill">
              <div class="pe-bill-head" data-act="togglebill" data-gi="${gi}">
                <span class="pe-bill-arrow">◂</span>
                <b>${e(g.date || 'بدون تاريخ')}</b>
                <span>${g.rows.length} بند</span>
                <span>${e(money2(gt, 2))} ج.م</span>
                <span class="m">👤 أنشأه: <b>${e(g.by)}</b> · ${e(AUD.cairoTime(g.at))}</span>
                ${g.edit ? `<span class="m pe-edited">✏️ آخر تعديل: <b>${e(g.edit.by)}</b> · ${e(AUD.cairoTime(g.edit.at))}</span>` : ''}
                <button type="button" class="pe-recall pe-recall-new" data-act="recall" data-mode="copy" data-gi="${gi}">📋 صرف جديد من هذا الصرف</button>
                <button type="button" class="pe-recall" data-act="recall" data-mode="edit" data-gi="${gi}">✏️ تعديل هذا الصرف نفسه</button>
                ${g.mine || isAdminUser() ? `<button type="button" class="pe-recall pe-recall-move" data-act="movebill" data-gi="${gi}" title="نقل هذا الصرف إلى موافقة أخرى لنفس المريض">⇄ نقل إلى موافقة أخرى</button>` : ''}
              </div>
              <div class="pe-bill-body" id="hiBill${gi}" style="display:none">${detail(g)}</div>
            </div>`;
        }).join('');
        panel.innerHTML = `
          <div class="pe-hist">
            <div class="pe-hist-top"><b>سجل الصرف السابق على هذه الموافقة</b>
              <span>${_histGroups.length} صرف · ${rows.length} سطر · إجمالي القيمة ${e(money2(total, 2))} ج.م</span></div>
            <div class="pe-hist-scroll">${lines}</div>
          </div>`;
    }


    // ══ v4.4 · RECALL A PAST DISPENSING → remove / add / change lines → save right away ══
    // «استدعاء» loads the saved purchases rows of ONE previous submission (bill) of the chosen approval into the cart (each line remembers its row id).
    // On save the cart is compared with what was loaded: removed lines are DELETED, changed lines (qty / price / date) are PATCHED, new lines are INSERTED.
    function editBanner() {
        { const locked = !!_edit, ps = $('purchasePatientSearch'), sel = $('purchaseApproval');      // v4.12: the patient and the approval of a saved bill can never be changed
          if (ps) { ps.readOnly = locked; ps.classList.toggle('hi-locked', locked); }
          if (sel) sel.disabled = locked; }
        let el = $('hiEditBanner');
        if (!_edit && !_copyFrom) { if (el) el.remove(); return; }
        if (!el) {
            const body = $('cartItemsBody'); const table = body && body.closest('table'); if (!table) return;
            el = document.createElement('div'); el.id = 'hiEditBanner'; el.dir = 'rtl';
            table.parentNode.insertBefore(el, table);
        }
        if (!_edit) {
            el.style.cssText = 'border-color:#10b981;background:#ecfdf5;color:#065f46';
            el.innerHTML = `<span>📋 صرف جديد منسوخ من صرف <b>${U.escapeHtml(_copyFrom.date || '—')}</b> — احذف أو أضف أو عدّل البنود، اختر تاريخ الصرف، ثم احفظ: سيُسجَّل <b>كصرف جديد مستقل</b> والصرف الأصلي لن يتغير</span>
            <button type="button" data-act="canceledit">إلغاء</button>`;
            return;
        }
        el.style.cssText = '';
        el.innerHTML = `<span>✏️ وضع تعديل صرف سابق بتاريخ <b>${U.escapeHtml(_edit.date || '—')}</b> — احذف أو أضف أو عدّل البنود ثم اضغط حفظ، وسيُطبَّق التعديل على السجل مباشرة<br><small>🔒 المريض والموافقة لا يُعدَّلان. إن كان الصرف على مريض خطأ: استرده من وحدة الاسترداد ثم سجّل صرفاً جديداً للمريض الصحيح.</small></span>
            <button type="button" data-act="canceledit">إلغاء التعديل</button>`;
    }
    function exitEdit(clearCart) {
        const was = !!_edit || !!_copyFrom;
        const fromList = _fromList; _fromList = false;
        _edit = null; _copyFrom = null;
        if (was && clearCart) window.cartItems = [];
        editBanner();
        if (was) renderCartTable();
        if (was && fromList && clearCart) goStart();                  // v4.12: the patient was opened only to edit that bill
    }
    function recallPurchases(gi, mode) {
        mode = mode === 'edit' ? 'edit' : 'copy';        // default = copy → saved as a NEW bill
        const g = _histGroups[gi];
        const rows = g ? g.rows : [];
        const date = g ? g.date : '';
        if (!rows.length) { U.toast('لا توجد بنود لهذا الصرف', 'warning'); return; }
        const cur = cart();
        if (cur.length && !confirm((_edit || _copyFrom) ? 'في السلة تعديلات لم تُحفظ — سيتم تجاهلها واستدعاء هذا الصرف بدلاً منها. هل تريد المتابعة؟' : 'السلة الحالية فيها بنود لم تُحفظ، وسيتم استبدالها بالصرف المستدعى. هل تريد المتابعة؟')) return;
        const approvalId = U.intId($('purchaseApproval') && $('purchaseApproval').value);
        if (approvalId === null) { U.toast('اختر الموافقة أولاً', 'error'); return; }
        const catById = {}; (window.allServiceItemsForSearch || []).forEach(i => { catById[i.id] = i; });
        const orig = {};
        window.cartItems = rows.slice().reverse().map(r => {
            const cat = r.service_item_id != null ? catById[r.service_item_id] : null;
            const typeName = r.custom_type_id ? _typeNames[String(r.custom_type_id)] : (cat && cat._type);
            if (mode === 'edit') orig[r.id] = { quantity: pnum(r.qty), unit_price: round2(r.price), service_date: r.date, name: r.name };
            return {
                ...(mode === 'edit' ? { _pid: r.id } : {}),
                service_item_id: r.service_item_id || null, item_name: r.name, quantity: pnum(r.qty), unit_price: round2(r.price),
                total: round2(pnum(r.qty) * pnum(r.price)), list_price: null, type_name: typeName ? catUI(typeName).label : '',
                custom_item_name: r.custom_item_name, custom_type_id: r.custom_type_id, stay_from: r.stay_from, stay_to: r.stay_to
            };
        });
        if (mode === 'edit') {
            _copyFrom = null;
            _edit = { approvalId, date: date || '', at: g.at || null, rows: orig };
            if ($('purchaseDate') && date) $('purchaseDate').value = date;
        } else {
            _edit = null;
            _copyFrom = { date: date || '' };
            resetDispenseDate();                                           // the new bill needs its own dispensing date — chosen on purpose, not inherited
        }
        editBanner();
        renderCartTable();
        updateReady();
        U.toast(mode === 'edit' ? `تم استدعاء ${rows.length} بند للتعديل على الصرف الأصلي` : `تم نسخ ${rows.length} بند — عدّل ثم اختر تاريخ الصرف واحفظ كصرف جديد`, 'info');
        const f = $('purchaseForm'); if (f && f.scrollIntoView) f.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // save of a recalled dispensing: insert new → patch changed → delete removed (a failure never loses data that was not meant to go)
    async function saveEditedPurchases(approvalId, serviceDate, items) {
        const H = window.getHeaders();
        const base = `${SUPABASE_URL}/rest/v1/purchases`;
        const kept = new Set(items.filter(i => i._pid != null).map(i => i._pid));
        const delIds = Object.keys(_edit.rows).map(Number).filter(id => !kept.has(id));
        const dateChanged = serviceDate !== _edit.date;
        const patches = items.filter(i => i._pid != null).map(i => {
            const o = _edit.rows[i._pid]; const body = {};
            if (pnum(i.quantity) !== o.quantity) body.quantity = i.quantity;
            if (round2(i.unit_price) !== o.unit_price) body.unit_price = i.unit_price;
            if (dateChanged) body.service_date = serviceDate;
            return Object.keys(body).length ? { id: i._pid, body } : null;
        }).filter(Boolean);
        const fresh = items.filter(i => i._pid == null);
        if (!delIds.length && !patches.length && !fresh.length) { U.toast('لا توجد تغييرات للحفظ', 'info'); return false; }

        const changes = {                                                  // v4.13: what exactly this edit did — written to hi_purchase_edit_log after a successful save
            date: dateChanged ? [_edit.date, serviceDate] : null,
            added: fresh.map(i => ({ name: i.item_name, qty: pnum(i.quantity), price: round2(i.unit_price) })),
            removed: delIds.map(id => ({ name: (_edit.rows[id] || {}).name || ('#' + id), qty: (_edit.rows[id] || {}).quantity, price: (_edit.rows[id] || {}).unit_price })),
            changed: items.filter(i => i._pid != null).map(i => { const o = _edit.rows[i._pid]; const q = pnum(i.quantity) !== o.quantity, pr = round2(i.unit_price) !== o.unit_price;
                return (q || pr) ? { name: i.item_name || o.name, qty: q ? [o.quantity, pnum(i.quantity)] : null, price: pr ? [o.unit_price, round2(i.unit_price)] : null } : null; }).filter(Boolean)
        };
        const billAt = _edit.at || null, billDate0 = _edit.date || null;
        const parts = [];
        if (fresh.length) parts.push(`إضافة ${fresh.length}`);
        if (patches.length) parts.push(`تعديل ${patches.length}`);
        if (delIds.length) parts.push(`حذف ${delIds.length}`);
        if (!confirm(`سيتم تطبيق التعديل مباشرة على الصرف الأصلي نفسه: ${parts.join(' · ')}.` + (delIds.length ? `\n⚠ ${delIds.length} بند سيُحذف نهائيًا من الصرف الأصلي ولن يُحفظ في أي صرف جديد. لحفظ البنود المختارة كصرف جديد دون المساس بالأصل: إلغاء، ثم «صرف جديد من هذا الصرف».` : '') + `\nهل تريد المتابعة؟`)) return false;
        if (!items.length && !confirm('⚠ ستُحذف كل بنود هذا الصرف نهائيًا. هل أنت متأكد؟')) return false;

        const uid = window.currentUser?.user?.id || null;
        // who made this edit and when (the database trigger re-stamps both from the real login + server clock; this keeps it working without the trigger)
        const hasAudit = _histHasAudit();
        const stamp = hasAudit ? { last_edited_by: uid, last_edited_at: new Date().toISOString() } : {};
        const done = [];
        try {
            if (fresh.length) {
                const needsExt = fresh.some(i => i.custom_type_id || i.stay_from);
                const rows = fresh.map(item => {
                    const row = { approval_id: approvalId, service_item_id: item.service_item_id || null, quantity: item.quantity, unit_price: item.unit_price, service_date: serviceDate, created_by: uid };
                    if (_edit.at) row.created_at = _edit.at;          // keep the added lines inside the SAME bill in the history
                    Object.assign(row, stamp);                        // …but record that they were added by this edit
                    if (needsExt) { row.custom_item_name = item.custom_item_name || null; row.custom_type_id = item.custom_type_id || null; row.stay_from = item.stay_from || null; row.stay_to = item.stay_to || null; }
                    return row;
                });
                await axios.post(base, rows, { headers: { ...H, Prefer: 'return=minimal' } });
                done.push('الإضافة');
            }
            for (const pt of patches) {
                const r = await axios.patch(`${base}?id=eq.${U.intId(pt.id)}`, { ...pt.body, ...stamp }, { headers: { ...H, Prefer: 'return=representation' } });
                if (!r.data || !r.data.length) throw new Error('لم يُسمح بتعديل السطر #' + pt.id + ' (صلاحيات)');
            }
            if (patches.length) done.push('التعديل');
            if (delIds.length) {
                const r = await axios.delete(`${base}?id=in.(${delIds.map(U.intId).join(',')})`, { headers: { ...H, Prefer: 'return=representation' } });
                if (!r.data || r.data.length !== delIds.length) throw new Error(`تم حذف ${(r.data || []).length} من ${delIds.length} فقط (صلاحيات)`);
                done.push('الحذف');
                // lines were removed: stamp the lines that stay (the ones already patched/added above carry the stamp) so the bill shows this edit
                const untouched = [...kept].filter(id => !patches.some(pt => pt.id === id));
                if (hasAudit && untouched.length) {
                    try { await axios.patch(`${base}?id=in.(${untouched.map(U.intId).join(',')})`, stamp, { headers: { ...H, Prefer: 'return=minimal' } }); }
                    catch (e) { console.warn('edit stamp skipped (the edit itself was saved):', e); }
                }
            }
        } catch (e) {
            console.error('Edit-save error:', e);
            U.toast('تعذر إكمال حفظ التعديل' + (done.length ? ' (تم تنفيذ: ' + done.join('، ') + ')' : '') + ': ' + U.errMsg(e) + ' — أعد فتح الصرف السابق للتأكد من الحالة الفعلية', 'error');
            _edit = null; editBanner(); window.cartItems = []; renderCartTable();
            const btn = $('hiHistPanel') && document.querySelector('[data-act="togglehist"]'); if (btn) { $('hiHistPanel').innerHTML = ''; toggleHistory(btn); }
            return false;
        }
        await logBillEdit(approvalId, billAt, billDate0, changes);          // v4.13 (best effort — never turns a saved edit into an error)
        _billsAt = 0;
        U.toast('تم حفظ التعديل على الصرف السابق', 'success');
        _edit = null; editBanner(); window.cartItems = []; _lastVariant = ''; renderCartTable();
        resetDispenseDate();
        updateReady();
        if (_fromList) { goStart(); return true; }                        // v4.12: edited from the bills list → back to the list (it reloads) and to the patient search
        const btn = document.querySelector('[data-act="togglehist"]');       // refresh the open history panel
        if (btn && $('hiHistPanel')) { $('hiHistPanel').innerHTML = ''; await toggleHistory(btn); }
        return true;
    }

    // ── styles (scoped to this screen) ───────────────────────────────────────
    function injectStyles() {
        if ($('hiDispStyle')) return;
        const st = document.createElement('style');
        st.id = 'hiDispStyle';
        st.textContent = `
        #purchaseForm{background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:20px;box-shadow:0 1px 2px rgba(15,23,42,.04),0 8px 24px -12px rgba(15,23,42,.12)}
        #purchaseForm label{font-size:12.5px;font-weight:700;color:#475569;margin-bottom:6px;display:block}
        #purchaseForm input:not([type=checkbox]):not([type=radio]),#purchaseForm select,#purchaseForm textarea,#purchasePatientSearch{
            width:100%;border:1.5px solid #e2e8f0;border-radius:12px;padding:10px 12px;font-size:14px;background:#f8fafc;color:#0f172a;transition:border-color .15s,box-shadow .15s,background .15s}
        #purchaseForm input:focus,#purchaseForm select:focus,#purchasePatientSearch:focus{outline:none;border-color:#6366f1;background:#fff;box-shadow:0 0 0 4px rgba(99,102,241,.14)}
        #purchaseForm input::placeholder,#purchasePatientSearch::placeholder{color:#94a3b8}
        #approvalDescription:not(:empty){margin-top:8px;padding:8px 12px;border-radius:10px;background:#f1f5f9;border:1px dashed #cbd5e1;color:#475569;font-size:12.5px;line-height:1.7}
        #purchaseForm [onclick*="addItemToCart"]{background:linear-gradient(135deg,#6366f1,#4f46e5);color:#fff;border:0;border-radius:12px;padding:10px 18px;font-weight:700;font-size:14px;cursor:pointer;box-shadow:0 6px 14px -6px rgba(79,70,229,.7);transition:transform .1s,box-shadow .15s}
        #purchaseForm [onclick*="addItemToCart"]:hover{transform:translateY(-1px);box-shadow:0 10px 18px -8px rgba(79,70,229,.8)}
        [onclick*="submitMultiPurchase"]{background:linear-gradient(135deg,#059669,#047857)!important;color:#fff!important;border:0!important;border-radius:14px!important;padding:13px 20px!important;font-weight:800!important;font-size:15px!important;width:100%;cursor:pointer;box-shadow:0 10px 20px -10px rgba(5,150,105,.8);transition:transform .1s,opacity .15s}
        [onclick*="submitMultiPurchase"]:hover:not(:disabled){transform:translateY(-1px)}
        [onclick*="submitMultiPurchase"]:disabled{cursor:wait}

        #purchasePatientResults{background:#fff;border:1px solid #e2e8f0;border-radius:14px;box-shadow:0 18px 40px -16px rgba(15,23,42,.35);max-height:380px;overflow-y:auto;z-index:50;padding:4px}
        #purchasePatientResults .pe-patient-row{display:flex;gap:10px;align-items:center;padding:9px 10px!important;border:0!important;border-radius:10px;cursor:pointer}
        #purchasePatientResults .pe-patient-row:hover{background:#eef2ff}
        .pe-avatar{flex:0 0 auto;width:36px;height:36px;border-radius:50%;background:linear-gradient(135deg,#a5b4fc,#6366f1);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:14px}

        /* search box + its dropdown: the wrapper is the ONLY positioning context → the list always opens right under the input */
        #hiSearchWrap{position:relative;width:100%}
        #hiSearchWrap #serviceItemSearchInput{width:100%}
        #serviceItemsDropdown{position:absolute!important;inset-inline:0;top:100%!important;margin:6px 0 0!important;padding:4px!important;background:#fff;border:1px solid #e2e8f0;border-radius:14px;
            box-shadow:0 18px 40px -16px rgba(15,23,42,.35);max-height:min(62vh,420px);overflow-y:auto;overscroll-behavior:contain;z-index:60;scrollbar-width:thin}
        #hiSearchHint{margin-top:6px;font-size:12px;line-height:1.7;color:#64748b}

        /* step guide + category cards */
        #hiTypeBar{width:100%;margin:2px 0 12px}
        .pe-guide{border:1px solid #c7d2fe;background:linear-gradient(180deg,#eef2ff,#f8faff);border-radius:14px;padding:10px 14px;margin:0 0 12px;font-size:12.5px;line-height:1.9;color:#1e293b}
        .pe-guide-top{display:flex;justify-content:space-between;align-items:center;gap:10px;font-weight:800;color:#3730a3}
        .pe-guide-top button{border:0;background:#fff;border-radius:8px;padding:2px 10px;font-size:11.5px;font-weight:700;color:#475569;cursor:pointer}
        .pe-guide ol{margin:4px 0 0;padding-inline-start:20px}
        .pe-guide li b{color:#3730a3}
        .pe-steptitle{font-size:12.5px;font-weight:800;color:#334155;margin:2px 0 8px;display:flex;align-items:center;gap:8px}
        .pe-steptitle i{font-style:normal;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:#4f46e5;color:#fff;font-size:11px}
        .pe-cats{display:grid;grid-template-columns:repeat(auto-fill,minmax(138px,1fr));gap:8px}
        .pe-cat{display:flex;align-items:center;gap:9px;padding:9px 11px;border:1.5px solid #e2e8f0;background:#fff;border-radius:12px;cursor:pointer;text-align:start;transition:border-color .12s,background .12s,box-shadow .12s;min-width:0}
        .pe-cat:hover{border-color:#a5b4fc;background:#f8faff}
        .pe-cat.on{border-color:#4f46e5;background:#eef2ff;box-shadow:0 0 0 3px rgba(79,70,229,.13)}
        .pe-cat .ic{font-size:19px;flex:0 0 auto;line-height:1}
        .pe-cat .tx{min-width:0;flex:1}
        .pe-cat b{display:block;font-size:12.5px;line-height:1.35;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .pe-cat small{font-size:11px;color:#64748b;font-weight:600}
        .pe-cat.on b{color:#3730a3}
        .pe-catmeta{margin-top:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:11.5px;color:#64748b}
        .pe-catmeta button{border:0;background:#f1f5f9;border-radius:8px;padding:3px 9px;cursor:pointer;color:#334155;font-weight:700}
        .pe-catmeta button:hover{background:#e2e8f0}
        .pe-catmeta.err{color:#b91c1c}

        .pe-custom-row{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 11px;border-radius:10px;cursor:pointer;margin:4px 0 0;border:1.5px dashed #a5b4fc;background:#f8faff;color:#3730a3;font-weight:800;font-size:13px}
        .pe-custom-row small{display:block;font-weight:600;color:#64748b;font-size:11px}
        .pe-custom-row:hover,.pe-custom-row.is-active{background:#eef2ff}
        #hiCustomBox .pe-cu,#hiStayBox .pe-st{border:1px solid #c7d2fe;background:linear-gradient(180deg,#eef2ff,#f8faff);border-radius:14px;padding:12px 14px;font-size:12.5px;line-height:1.8;color:#1e293b}
        #hiCustomBox .pe-cu-title{font-weight:800;color:#3730a3;margin-bottom:8px}
        #hiCustomBox .pe-cu-cats{display:flex;gap:8px;flex-wrap:wrap}
        #hiCustomBox .pe-cu-cats label,#hiStayBox .pe-st-tog{display:inline-flex!important;align-items:center;gap:6px;margin:0!important;padding:7px 12px;border:1.5px solid #e2e8f0;border-radius:10px;background:#fff;cursor:pointer;font-weight:700!important;color:#334155!important}
        #hiCustomBox .pe-cu-cats input,#hiStayBox .pe-st-tog input{width:auto!important}
        #hiStayBox .pe-st-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0 8px}
        #hiStayBox #hiStaySum{margin-top:8px;font-weight:700;color:#047857}
        #hiStayBox #hiStaySum.bad{color:#b45309}
        #cartItemsBody .pe-ln-tag{display:inline-block;font-size:10.5px;font-weight:700;padding:1px 8px;border-radius:999px;background:#fef3c7;color:#92400e;margin-inline-start:6px}
        #cartItemsBody .pe-ln-stay{display:block;font-size:11px;color:#047857;font-weight:700}
        .pe-item-row,.pe-group-row{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:9px 11px;border-radius:10px;cursor:pointer;margin:0}
        .pe-item-row:hover,.pe-item-row.is-active,.pe-group-row:hover,.pe-group-row.is-active{background:#eef2ff}
        #serviceItemsDropdown .pe-row.is-active{background:#e0e7ff!important;box-shadow:inset 0 0 0 2px #6366f1}
        .pe-group-row{border-inline-start:3px solid #6366f1}
        .pe-it-name{font-weight:700;font-size:13.5px;color:#0f172a;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        .pe-it-name mark{background:#fde68a;color:inherit;border-radius:3px;padding:0 1px}
        .pe-it-meta{display:flex;flex-wrap:wrap;gap:5px;margin-top:3px;align-items:center}
        .pe-tag{font-size:10.5px;font-weight:700;padding:1px 8px;border-radius:999px;background:#e0e7ff;color:#3730a3}
        .pe-tag.var{background:#f1f5f9;color:#475569}
        .pe-tag.grp{background:#ede9fe;color:#5b21b6}
        .pe-tag.warn{background:#fee2e2;color:#b91c1c}
        .pe-tag.fb{background:#fef3c7;color:#92400e}
        .pe-it-price{flex:0 0 auto;text-align:left;font-weight:800;color:#047857;font-size:14px;white-space:nowrap}
        .pe-it-price small{display:block;font-size:10px;font-weight:600;color:#94a3b8}
        .pe-it-price.none{color:#b45309;font-weight:700;font-size:12px}
        #serviceItemSearchInput{scroll-margin-top:14px}
        #purchaseApproval{text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
        #approvalDescription .ap-top{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px}
        #approvalDescription .ap-no{font-weight:800;color:#0f172a}
        #approvalDescription .ap-exp{padding:2px 10px;border-radius:999px;font-weight:800;font-size:12px;border:1px solid transparent}
        #approvalDescription .ap-exp.ok{background:#dcfce7;color:#166534;border-color:#86efac}
        #approvalDescription .ap-exp.soon{background:#fef3c7;color:#92400e;border-color:#fcd34d}
        #approvalDescription .ap-exp.bad{background:#fee2e2;color:#991b1b;border-color:#fca5a5}
        #approvalDescription .ap-exp.none{background:#e2e8f0;color:#475569}
        #approvalDescription .ap-desc{white-space:normal;word-break:break-word;line-height:1.9;max-height:none}
        #approvalDescription .ap-warn{margin-top:6px;color:#b91c1c;font-weight:700}
        #approvalDescription .ap-claimed{margin-top:8px;padding:8px 12px;border-radius:10px;border:2px solid #dc2626;background:#fef2f2;color:#991b1b;line-height:1.9}
        #approvalDescription .ap-claimed.reopened{border-color:#d97706;background:#fffbeb;color:#92400e}
        #approvalDescription .ap-claimed button{margin-inline-start:8px;padding:3px 12px;border-radius:8px;border:1px solid currentColor;background:#fff;font-weight:800;cursor:pointer}
        #purchaseApproval optgroup{font-weight:800}
        #purchaseApproval option:disabled{color:#94a3b8}
        #hiPriceFilter{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:8px;padding:8px 10px;border:1px dashed #cbd5e1;border-radius:12px;background:#f8fafc}
        #hiPriceFilter.on{border-color:#f59e0b;background:#fffbeb}
        #hiPriceFilter .pf-lab{font-size:12.5px;font-weight:800;color:#334155}
        #hiPriceFilter .pf-f{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:700;color:#475569}
        #purchaseForm #hiPriceFilter input{width:110px;padding:7px 10px;border-radius:10px;text-align:center}
        #purchaseForm #hiPriceFilter select{width:auto;padding:7px 10px;border-radius:10px;font-size:12.5px}
        #hiPriceFilter button{border:0;background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:4px 10px;font-size:12px;font-weight:700;color:#475569;cursor:pointer}
        #hiPriceFilter button:hover{background:#fee2e2;color:#991b1b}
        #hiPriceFilter .pf-info{font-size:12px;font-weight:700;color:#92400e}
        .pe-hint{padding:10px 12px;color:#64748b;font-size:12.5px;text-align:center}
        .pe-skel{height:44px;margin:6px;border-radius:10px;background:linear-gradient(90deg,#f1f5f9,#e2e8f0,#f1f5f9);background-size:200% 100%;animation:peSk 1.1s infinite}
        @keyframes peSk{to{background-position:-200% 0}}

        /* variants step (compound pricing) */
        .pe-vhead{display:flex;gap:10px;align-items:center;padding:8px 8px 10px;border-bottom:1px solid #eef2f7;margin-bottom:4px;position:sticky;top:0;background:#fff;z-index:1}
        .pe-vhead button{border:0;background:#f1f5f9;border-radius:9px;padding:5px 10px;font-weight:700;font-size:12px;color:#334155;cursor:pointer;flex:0 0 auto}
        .pe-vhead button:hover{background:#e2e8f0}
        .pe-vtitle{font-weight:800;font-size:13.5px;color:#0f172a;line-height:1.5}
        .pe-vsub{font-size:12px;color:#4338ca;font-weight:700}
        .pe-var-label{font-weight:700;font-size:13.5px;color:#0f172a;line-height:1.6}
        .pe-last{font-size:10.5px;font-weight:800;color:#047857;background:#d1fae5;border-radius:999px;padding:1px 8px;margin-inline-start:6px}

        #hiQuoteBox .pe-q{border:1px solid #c7d2fe;background:linear-gradient(180deg,#eef2ff,#f8faff);border-radius:14px;padding:12px 14px;font-size:12.5px;line-height:1.8;color:#1e293b}
        #hiQuoteBox .pe-q-top{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start}
        #hiQuoteBox .pe-q-name{font-weight:800;font-size:14px;line-height:1.5}
        #hiQuoteBox .pe-q-price{font-size:12px;color:#475569;text-align:left}
        #hiQuoteBox .pe-q-price b{font-size:17px;color:#047857}
        #hiQuoteBox details{margin-top:6px}
        #hiQuoteBox summary{cursor:pointer;font-weight:700;color:#4338ca}
        #hiQuoteBox .pe-warn{color:#b91c1c;font-weight:700;margin-top:4px}
        #hiQuoteBox .pe-note{color:#92400e;font-weight:700;margin-top:4px}

        #cartItemsBody tr.pe-line td{padding:10px 8px!important;vertical-align:middle}
        #cartItemsBody tr.pe-line:hover{background:#f8fafc}
        .pe-ln-name{font-weight:700;font-size:13px;color:#0f172a;line-height:1.5}
        .pe-ln-cat{font-size:11px;color:#64748b}
        .pe-step{display:inline-flex;align-items:center;border:1.5px solid #e2e8f0;border-radius:10px;overflow:hidden;background:#fff}
        .pe-step button{width:28px;height:30px;border:0;background:#f1f5f9;cursor:pointer;font-weight:800;color:#334155}
        .pe-step button:hover{background:#e0e7ff}
        #cartItemsBody .pe-step input{width:46px!important;border:0!important;border-radius:0!important;text-align:center;padding:4px 0!important;background:#fff!important;box-shadow:none!important}
        #cartPrice{pointer-events:auto!important;user-select:text!important}
        #cartItemsBody .pe-price-in{pointer-events:auto!important}
        #cartItemsBody .pe-price-in{width:92px!important;text-align:center;padding:5px 6px!important;border-radius:8px!important}
        .pe-edited{display:block;font-size:10.5px;color:#b45309;font-weight:700;margin-top:2px}
        .pe-del{border:0;background:#fef2f2;color:#dc2626;border-radius:9px;width:30px;height:30px;cursor:pointer}
        .pe-del:hover{background:#fee2e2}
        #hiCartSummary{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:4px 0 10px}
        #hiCartSummary .pe-pill{background:#f1f5f9;border-radius:999px;padding:4px 12px;font-size:12px;font-weight:700;color:#334155}
        #hiCartSummary .pe-pill b{color:#0f172a}
        #hiCartSummary button{margin-inline-start:auto;border:0;background:transparent;color:#dc2626;font-weight:700;font-size:12px;cursor:pointer}
        #cartTotal{font-weight:900;font-size:20px;color:#047857}

        .pe-histbtn{margin-top:8px;border:1.5px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:12px;padding:8px 14px;font-weight:800;font-size:13px;cursor:pointer;transition:background .12s}
        .pe-histbtn:hover{background:#e0e7ff}
        .pe-bill{border-bottom:1px solid #e2e8f0}
        .pe-bill-head{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:9px 14px;cursor:pointer;font-size:13px;background:#fff}
        .pe-bill-head:hover{background:#f8fafc}
        .pe-bill-head .m{color:#64748b;font-size:12px}
        .pe-bill-head .pe-edited{color:#b45309}
        .pe-bill-head .pe-recall:first-of-type{margin-inline-start:auto}
        .pe-bill-arrow{display:inline-block;transition:transform .12s;color:#64748b}
        .pe-bill.open .pe-bill-arrow{transform:rotate(-90deg)}
        .pe-bill-body{padding:4px 14px 12px;background:#f8fafc;overflow:auto}
        .pe-recall{border:1.5px solid #fcd34d;background:#fef3c7;color:#92400e;border-radius:10px;padding:6px 12px;font-weight:800;font-size:12.5px;cursor:pointer}
        .pe-recall:hover{background:#fde68a}
        .pe-recall-new{border-color:#6ee7b7;background:#d1fae5;color:#065f46}
        .pe-recall-new:hover{background:#a7f3d0}
        .pe-recall-move{border-color:#a5b4fc;background:#e0e7ff;color:#3730a3}
        .pe-recall-move:hover{background:#c7d2fe}
        #hiEditBanner{margin:10px 0;padding:10px 14px;border:2px solid #f59e0b;background:#fffbeb;color:#92400e;border-radius:12px;font-size:13px;font-weight:700;display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
        #hiEditBanner button{border:1px solid #d97706;background:#fff;color:#92400e;border-radius:8px;padding:4px 12px;font-weight:800;cursor:pointer}
        .pe-ln-saved{display:inline-block;margin-inline-start:6px;font-size:10.5px;font-weight:800;background:#e0e7ff;color:#3730a3;border-radius:6px;padding:1px 6px}
        .pe-ln-new{display:inline-block;margin-inline-start:6px;font-size:10.5px;font-weight:800;background:#d1fae5;color:#065f46;border-radius:6px;padding:1px 6px}
        .pe-hist{margin-top:10px;border:1px solid #e2e8f0;border-radius:14px;background:#fff;overflow:hidden}
        .pe-hist-top{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-size:12.5px;color:#64748b}
        .pe-hist-top b{color:#0f172a;font-size:13.5px}
        .pe-hist-scroll{max-height:380px;overflow:auto}
        .pe-hist table{width:100%;border-collapse:collapse;font-size:12.5px}
        .pe-hist th{position:sticky;top:0;background:#f1f5f9;padding:8px;text-align:right;font-weight:800;color:#334155;white-space:nowrap}
        .pe-hist td{padding:7px 8px;border-top:1px solid #eef2f6;vertical-align:top}
        .pe-hist td.c,.pe-hist th:nth-child(n+2):nth-child(-n+5){text-align:center}
        .pe-hist td.m{color:#64748b;font-size:11.5px;white-space:nowrap}
        #hiReady{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0 8px;font-size:12px}
        #hiReady .pe-rd{border-radius:999px;padding:3px 11px;font-weight:700;background:#f1f5f9;color:#64748b}
        #hiReady .pe-rd.ok{background:#d1fae5;color:#065f46}
        #hiReady .pe-rd.no{background:#fef3c7;color:#92400e}

        /* v4.7 dispensing date */
        #purchaseForm #purchaseDate.pe-date-bad{border-color:#f59e0b;background:#fffbeb}
        #purchaseForm #purchaseDate.pe-date-ok{border-color:#10b981;background:#f0fdf4}
        .hi-segs{display:flex;align-items:center;gap:2px;flex:1 1 auto;min-width:0;border:1.5px solid #cbd5e1;border-radius:12px;padding:6px 14px;background:#fff;font-size:17px;direction:ltr}
        .hi-segs:focus-within{border-color:#6366f1;box-shadow:0 0 0 3px #c7d2fe}
        .hi-segs.pe-date-bad{border-color:#f59e0b;background:#fffbeb}.hi-segs.pe-date-ok{border-color:#10b981;background:#f0fdf4}
        .hi-segs .hi-seg{border:0!important;outline:0!important;box-shadow:none!important;background:transparent!important;text-align:center;font-weight:800;padding:2px 0!important;margin:0!important;width:3.2ch!important;min-width:0}
        .hi-segs .hi-seg.y{width:4.8ch!important;color:#475569;cursor:text;background:#f1f5f9!important;border-radius:6px!important}
        .hi-segs .hi-seg::placeholder{color:#cbd5e1;font-weight:600}.hi-sep{color:#94a3b8;font-weight:700}
        #hiDateCal{flex:0 0 auto;border:1.5px solid #c7d2fe;background:#eef2ff;border-radius:12px;padding:0 14px;cursor:pointer;font-size:19px;line-height:1}
        #hiDateCal:hover{background:#e0e7ff}
        #hiDateHint{margin-top:5px;font-size:11.5px;line-height:1.7;color:#92400e}
        /* v4.7 bundles */
        .pe-tag.hot{background:#ffedd5;color:#9a3412}
        #hiBundleBox:not(:empty){margin:2px 0 14px;flex:1 1 100%;width:100%;min-width:0;grid-column:1/-1}
        .pe-bd{border:1px solid #99f6e4;background:linear-gradient(180deg,#f0fdfa,#f8fffe);border-radius:16px;padding:14px 16px}
        .pe-bd-top{display:flex;gap:10px 14px;align-items:center;flex-wrap:wrap}
        .pe-bd-title{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:800;color:#0f766e}
        .pe-bd-count{font-size:11px;font-weight:800;background:#ccfbf1;color:#0f766e;border-radius:999px;padding:1px 9px}
        .pe-bd-sub{flex:1 1 260px;font-size:12px;line-height:1.7;color:#64748b}
        .pe-bd-tools{display:flex;gap:8px;align-items:center;margin-inline-start:auto}
        .pe-bd-find{width:190px;max-width:100%;border:1.5px solid #99f6e4;background:#fff;border-radius:10px;padding:5px 10px;font-size:12.5px;outline:0}
        .pe-bd-find:focus{border-color:#14b8a6;box-shadow:0 0 0 3px rgba(20,184,166,.15)}
        .pe-bd-top button{border:1px solid #99f6e4;background:#fff;border-radius:10px;padding:5px 12px;font-size:12px;font-weight:700;color:#0f766e;cursor:pointer}
        .pe-bd-top button:hover{background:#ccfbf1}
        .pe-bd-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;margin-top:12px;max-height:min(46vh,340px);overflow-y:auto;padding:2px 2px 4px;overscroll-behavior:contain;scrollbar-width:thin}
        .pe-bd-btn{display:flex;align-items:center;gap:10px;min-width:0;text-align:start;border:1.5px solid #99f6e4;background:#fff;color:#0f766e;border-radius:12px;padding:10px 12px;cursor:pointer;transition:background .12s,border-color .12s,box-shadow .12s,transform .12s}
        .pe-bd-btn:hover{background:#f0fdfa;border-color:#14b8a6;box-shadow:0 6px 16px -10px rgba(13,148,136,.7);transform:translateY(-1px)}
        .pe-bd-btn:disabled{opacity:.5;cursor:wait;transform:none}
        .pe-bd-plus{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:8px;background:#ccfbf1;color:#0f766e;font-size:16px;font-weight:800;line-height:1}
        .pe-bd-btn:hover .pe-bd-plus{background:#0d9488;color:#fff}
        .pe-bd-nm{flex:1;min-width:0;font-size:13px;font-weight:800;line-height:1.5;color:#115e59;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
        .pe-bd-btn small{flex:0 0 auto;font-weight:700;color:#475569;font-size:11px;background:#f1f5f9;border-radius:999px;padding:2px 8px;white-space:nowrap}
        .pe-bd-none{grid-column:1/-1;text-align:center;font-size:12.5px;color:#94a3b8;padding:14px 0}
        #hiBundleWarn{margin:10px 0;padding:12px 14px;border:2px solid #f59e0b;background:#fffbeb;color:#92400e;border-radius:12px;font-size:13px;font-weight:700;line-height:1.9}
        #hiBundleWarn button{display:block;margin-top:8px;border:0;background:#059669;color:#fff;border-radius:9px;padding:6px 16px;font-weight:800;cursor:pointer}
        #cartItemsBody .pe-ln-bd{display:inline-block;font-size:10.5px;font-weight:700;padding:1px 8px;border-radius:999px;background:#ccfbf1;color:#0f766e;margin-inline-start:6px}
        #cartItemsBody .pe-ln-np{display:inline-block;font-size:10.5px;font-weight:800;padding:1px 8px;border-radius:999px;background:#fee2e2;color:#b91c1c;margin-inline-start:6px}
        `;
        document.head.appendChild(st);
    }

    // ── shared state accessors ───────────────────────────────────────────────
    function cart() {
        if (!Array.isArray(window.cartItems)) window.cartItems = [];
        return window.cartItems;
    }

    // ── text normalisation for search ────────────────────────────────────────
    const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
    function norm(s) {
        return String(s == null ? '' : s).toLowerCase()
            .replace(/&amp;/gi, '&')
            .replace(/[\u064B-\u065F\u0670\u0640]/g, '')       // tashkeel + tatweel
            .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
            .replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d))
            .replace(/\s+/g, ' ').trim();
    }

    // ── catalogue loading (PAGED — the API caps every request at 1000 rows) ───
    const BASE_COLS = 'id,type_id,item_name,public_price,is_active';
    const ROUTE_COLS = ',standard_name,administration_route,route_detail';      // v4.22 (sql/hi_med_standard_names.sql) — optional
    const FULL_COLS = BASE_COLS + ',price_group,variant_label,price_basis_code,price_source,price_year,price_review,price_review_note';

    function fetchPage(select, offset, withCount) {
        const qs = new URLSearchParams({ select, is_active: 'eq.true', order: 'id.asc', limit: String(PAGE), offset: String(offset) });
        const headers = { ...window.getHeaders() };
        if (withCount) headers.Prefer = 'count=exact';
        return axios.get(`${SUPABASE_URL}/rest/v1/service_items_backup?${qs.toString()}`, { headers });
    }

    async function loadAllItems(select) {
        const first = await fetchPage(select, 0, true);
        let rows = Array.isArray(first.data) ? first.data.slice() : [];
        const step = rows.length;                                   // the real page size the server applies
        const cr = (first.headers && (first.headers['content-range'] || first.headers['Content-Range'])) || '';
        const m = /\/(\d+)\s*$/.exec(cr);
        const total = m ? parseInt(m[1], 10) : null;

        if (step > 0 && total !== null) {
            const offsets = [];
            for (let o = step; o < total; o += step) offsets.push(o);
            const pages = await Promise.all(offsets.map(o => fetchPage(select, o, false)));
            pages.forEach(p => { if (Array.isArray(p.data)) rows = rows.concat(p.data); });
        } else if (step > 0) {                                      // no Content-Range exposed → walk the pages
            let last = step;
            for (let o = step, guard = 0; last >= step && guard < 60; o += step, guard++) {
                const p = await fetchPage(select, o, false);
                const d = Array.isArray(p.data) ? p.data : [];
                rows = rows.concat(d); last = d.length;
            }
        }
        const seen = new Map();
        rows.forEach(r => seen.set(r.id, r));                       // de-duplicate
        return Array.from(seen.values());
    }

    // richest column set first; a 400 (column does not exist yet) falls through to the next one
    async function loadItemsWithFallback() {
        const tries = [FULL_COLS + ',hi_price' + ROUTE_COLS, FULL_COLS + ',hi_price', FULL_COLS, BASE_COLS];
        let lastErr;
        for (const cols of tries) {
            try { return await loadAllItems(cols); }
            catch (e) { if (e?.response?.status !== 400) throw e; lastErr = e; }
        }
        throw lastErr;
    }

    async function loadTypesFresh() {
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name,is_active,display_order&order=display_order.asc,type_name.asc&limit=1000`, { headers: window.getHeaders() });
            return (r.data || []).filter(t => t.is_active !== false);
        } catch (e) {
            console.warn('fresh service types failed, falling back to AppCache:', e);
            if (window.AppCache) {
                try { const r = await window.AppCache.getServiceTypes(false); if (!r.error && r.data) return r.data; } catch (_) { /* ignore */ }
            }
            return Array.isArray(window.serviceTypes) ? window.serviceTypes : [];
        }
    }

    // ── v4.8 · item popularity — items that appear most in saved bills come first in the search list ──
    // Counts how often each catalogue item was dispensed in the most recent POP_SAMPLE purchase lines («صنف آخر» lines have no id and are skipped).
    // Cached in localStorage for POP_TTL_MS so opening the screen never waits for it; refreshed in the background.
    const POP_SAMPLE = 8000, POP_TTL_MS = 6 * 3600 * 1000, POP_KEY = 'hiItemPop_v1', POP_BADGE = 5;
    function applyPopularity(rows, map) {
        (rows || []).forEach(r => { r._pop = map ? (map[String(r.id)] || 0) : 0; });
    }
    let _popBusy = false;
    async function refreshPopularity() {
        if (_popBusy) return; _popBusy = true;
        try {
            const H = { headers: window.getHeaders() };
            const counts = {};
            for (let off = 0; off < POP_SAMPLE; off += PAGE) {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=service_item_id&service_item_id=not.is.null&order=id.desc&limit=${PAGE}&offset=${off}`, H);
                const d = Array.isArray(r.data) ? r.data : [];
                d.forEach(x => { const k = String(x.service_item_id); counts[k] = (counts[k] || 0) + 1; });
                if (d.length < PAGE) break;
            }
            storageSet(POP_KEY, JSON.stringify({ at: Date.now(), map: counts }));
            window.__hiPop = counts;
            applyPopularity(window.allServiceItemsForSearch, counts);
            _lastRenderKey = null;                                   // next dropdown render uses the new order
        } catch (e) { console.warn('item popularity could not be loaded', e?.message); }
        finally { _popBusy = false; }
    }
    function initPopularity(rows) {
        let cached = null;
        try { cached = JSON.parse(storageGet(POP_KEY) || 'null'); } catch (_) { cached = null; }
        if (cached && cached.map) { window.__hiPop = cached.map; applyPopularity(rows, cached.map); }
        if (!cached || !cached.at || Date.now() - cached.at > POP_TTL_MS) refreshPopularity();     // background, never awaited
    }
    window.hiRefreshItemPopularity = refreshPopularity;      // also usable from the bundle builder / console
    // the bundle builder fires this after every save / edit / toggle / delete → the one-click bundle buttons reload without a page refresh
    // the price tab of the bundle builder fires this after it updates hi_price → reload the catalogue so new prices are proposed immediately
    window.addEventListener('hi-prices-changed', () => { ensureCatalog(true).catch(() => {}); });
    window.addEventListener('hi-bundles-changed', () => { _bundles = null; loadBundles(true).then(renderBundleBox).catch(() => {}); });

    async function ensureCatalog(force) {
        // purchases.service_item_id references service_items_backup (not service_items): always use this FK-backed catalogue.
        if (force) window.__purchaseCatalogPromise = null;
        if (!window.__purchaseCatalogPromise) {
            window.__purchaseCatalogPromise = (async () => {
                const [types, rows] = await Promise.all([loadTypesFresh(), loadItemsWithFallback()]);
                _typeNames = {}; _typeOrder = {};
                types.forEach(t => { _typeNames[String(t.id)] = t.type_name; _typeOrder[String(t.id)] = (t.display_order == null ? 999 : Number(t.display_order)); });
                // make new categories visible to the rest of the app too, without replacing anything it already holds
                const old = Array.isArray(window.serviceTypes) ? window.serviceTypes : [];
                const known = new Set(old.map(t => String(t.id)));
                types.forEach(t => { if (!known.has(String(t.id))) old.push(t); });
                window.serviceTypes = old;

                // compound-price groups: same price_group + a variant label, at least 2 variants in the same category
                const groups = new Map();
                rows.forEach(r => {
                    r._type = _typeNames[String(r.type_id)] || '';
                    const p = effPrice(r); r._price = p.v; r._psrc = p.src;
                    r._n = norm([r.item_name, r.variant_label, r.price_group].filter(Boolean).join(' '));
                    r._gk = '';
                    if (r.price_group && r.variant_label) {
                        const k = r.type_id + '|' + r.price_group;
                        if (!groups.has(k)) groups.set(k, []);
                        groups.get(k).push(r);
                    }
                });
                groups.forEach((arr, k) => {
                    if (arr.length < 2) { groups.delete(k); return; }
                    arr.sort((a, b) => (a._price - b._price) || String(a.variant_label).localeCompare(String(b.variant_label), 'ar'));
                    arr.forEach(r => { r._gk = k; });
                });
                window.__hiGroups = groups;

                rows.sort((a, b) => String(a.item_name || '').localeCompare(String(b.item_name || ''), 'ar'));
                window.allServiceItemsForSearch = rows;
                window.allServiceItems = rows;
                initPopularity(rows);
                _loadInfo = { count: rows.length, at: new Date(), error: null };
                return rows;
            })().catch(error => {
                window.__purchaseCatalogPromise = null;
                _loadInfo = { count: 0, at: null, error };
                throw error;
            });
        }
        const rows = await window.__purchaseCatalogPromise;
        renderTypeBar();
        return rows;
    }

    // ── search box wrapper: the dropdown is anchored to THIS element only ────
    function mountSearchWrap() {
        const input = $('serviceItemSearchInput'), dd = $('serviceItemsDropdown');
        if (!input || !dd) return null;
        let wrap = $('hiSearchWrap');
        if (!wrap) {
            wrap = document.createElement('div'); wrap.id = 'hiSearchWrap';
            input.parentNode.insertBefore(wrap, input);
            wrap.appendChild(input); wrap.appendChild(dd);
            const pf = document.createElement('div'); pf.id = 'hiPriceFilter'; pf.dir = 'rtl';
            pf.innerHTML = '<span class="pf-lab">💰 فلترة بالسعر</span>' +
                '<span class="pf-f">من <input id="hiPriceFrom" type="text" inputmode="decimal" autocomplete="off" placeholder="أقل سعر"></span>' +
                '<span class="pf-f">إلى <input id="hiPriceTo" type="text" inputmode="decimal" autocomplete="off" placeholder="أعلى سعر"></span>' +
                '<select id="hiPriceSort" tabindex="-1" title="ترتيب النتائج"><option value="auto">ترتيب: الأنسب</option><option value="asc">السعر: الأقل أولاً</option><option value="desc">السعر: الأعلى أولاً</option></select>' +
                '<button type="button" id="hiPriceClear" tabindex="-1" style="display:none">✕ مسح الفلتر</button><span class="pf-info" id="hiPriceInfo"></span>';
            wrap.appendChild(pf);
            const hint = document.createElement('div'); hint.id = 'hiSearchHint'; wrap.appendChild(hint);
            input.setAttribute('autocomplete', 'off');
        }
        return wrap;
    }

    function updateSearchHint() {
        const input = $('serviceItemSearchInput'), hint = $('hiSearchHint');
        const name = _typeFilter ? _typeNames[_typeFilter] : '';
        const ui = name ? catUI(name) : null;
        if (input) input.placeholder = ui ? `ابحث داخل «${ui.label}» — جزء من الاسم · استخدم * عند الشك: ` : 'ابحث في كل الخدمات — جزء من الاسم (عربي/إنجليزي) · استخدم * عند الشك: ';
        if (hint) hint.textContent = (ui ? (ui.hint || '') : 'اكتب كلمة أو أكثر بأي ترتيب، أو اختر نوع الخدمة من الأعلى لتضييق البحث.') + ' ';
    }

    // ── category cards (replace the long <select> and the old chip tabs) ─────
    function typeBar() {
        let bar = $('hiTypeBar');
        if (bar) return bar;
        const sel = $('purchaseType');
        const input = $('serviceItemSearchInput');
        if (!sel && !input) return null;
        bar = document.createElement('div');
        bar.id = 'hiTypeBar'; bar.dir = 'rtl';
        let cell;
        if (sel) { sel.style.display = 'none'; sel.parentNode.insertBefore(bar, sel.nextSibling); cell = sel.parentNode; }
        else { const wrap = mountSearchWrap() || input.parentNode; wrap.parentNode.insertBefore(bar, wrap); cell = bar.parentNode; }
        // the category block takes the whole row of the form grid, so it can never stretch the search cell next to it
        if (cell && cell.style) { cell.style.gridColumn = '1 / -1'; cell.style.flex = '1 1 100%'; cell.style.width = '100%'; cell.style.minWidth = '0'; }
        return bar;
    }

    function renderTypeBar() {
        const bar = typeBar(); if (!bar) return;
        mountSearchWrap();
        const e = U.escapeHtml;
        const rows = window.allServiceItemsForSearch || [];
        const counts = new Map();
        rows.forEach(r => counts.set(String(r.type_id), (counts.get(String(r.type_id)) || 0) + 1));
        const cats = Array.from(counts.entries())
            .map(([id, n]) => ({ id, n, name: _typeNames[id] || ('#' + id) }))
            .sort((a, b) => ((_typeOrder[a.id] == null ? 999 : _typeOrder[a.id]) - (_typeOrder[b.id] == null ? 999 : _typeOrder[b.id])) || a.name.localeCompare(b.name, 'ar'));   // fixed order; empty categories are not shown
        if (_typeFilter && !counts.has(_typeFilter)) _typeFilter = '';
        const card = (id, ui, n) => `<button type="button" class="pe-cat${_typeFilter === id ? ' on' : ''}" data-type="${e(id)}" aria-pressed="${_typeFilter === id}">` +
            `<span class="ic">${ui.icon}</span><span class="tx"><b title="${e(ui.label)}">${e(ui.label)}</b><small>${n} خدمة</small></span></button>`;
        const guideOn = storageGet('hiGuideHidden') !== '1';
        const guide = guideOn ? `<div class="pe-guide">
            <div class="pe-guide-top"><span>💡 كيف أضيف الخدمات؟</span><button type="button" data-act="hideguide">إخفاء الإرشادات</button></div>
            <ol>
                <li><b>اختر نوع الخدمة</b> من البطاقات (أو «كل الخدمات»).</li>
                <li><b>اكتب جزءًا من اسم الخدمة</b> واختر من القائمة بالماوس أو بالأسهم وزر Enter. غير متأكد من الكتابة؟ ضع <b>*</b> مكان الجزء المجهول: <b>sod*100</b> (يبدأ بـ sod ثم 100 بعده) · <b>*0.9*100</b> (يحوي 0.9 ثم 100 بعده، دون أن يبدأ بهما).</li>
                <li>إذا كان سعر الخدمة يتغير حسب <b>درجة الإقامة / تصنيف العملية / درجة الطبيب</b> ستظهر لك خطوة «اختر الدرجة» — اختر ما ينطبق على المريض.</li>
                <li>خدمة غير موجودة بالقائمة؟ اختر آخر سطر <b>«➕ صنف آخر»</b> واكتب اسمها واختر تصنيفها من تصنيفات الخدمات — تُسجَّل على هذا الصرف فقط.</li>
                <li>خدمات <b>الإقامة والمرافق</b> (إقامة، مونيتور، مضخة، أكسجين، تنفس صناعي…): فعّل «تحديد فترة الإقامة» وأدخل <b>من – إلى</b> فتُحسب الأيام والإجمالي (السعر = سعر اليوم الواحد).</li>
                <li>راجع <b>الكمية والسعر</b> ثم اضغط «إضافة»، وبعد الانتهاء راجع السلة والتاريخ ثم <b>حفظ</b>.</li>
            </ol></div>` : '';
        const meta = _loadInfo.error
            ? `<div class="pe-catmeta err">تعذر تحميل الخدمات <button type="button" data-act="reload">إعادة المحاولة</button></div>`
            : `<div class="pe-catmeta"><span>${rows.length} خدمة متاحة</span><button type="button" data-act="reload" title="تحديث قائمة الخدمات">⟳ تحديث</button>${guideOn ? '' : '<button type="button" data-act="showguide">؟ إرشادات الاستخدام</button>'}</div>`;
        bar.innerHTML = guide + `<div class="pe-steptitle"><i>1</i> اختر نوع الخدمة</div><div class="pe-cats">` +
            card('', ALL_UI, rows.length) + cats.map(c => card(c.id, catUI(c.name), c.n)).join('') + `</div>` + meta;
        const sel = $('purchaseType'); if (sel) sel.value = _typeFilter;        // keep the hidden select in sync for any code that reads it
        updateSearchHint();
    }

    function setTypeFilter(id) {
        _typeFilter = id || '';
        renderTypeBar();
        const inp = $('serviceItemSearchInput');
        if (inp) { showServiceItemsDropdown(); inp.focus(); }
    }

    // ── Patient search ───────────────────────────────────────────────────────
    let _fromList = false, _bills = [], _billsAt = 0, _billsLoading = false, _billsQ = '', _billsMine = false, _billsUser = '', _billsDateBy = 'at', _billsFrom = '', _billsTo = '', _billsSort = { k: 'at', d: -1 }, _billsPage = 0, _billsSize = 25;
    let _ptInflight = '', _ptLastTerm = '', _ptActive = -1, _ptBusy = false, _ptHover = false, _curPatient = null;     // v4.11: keyboard flow state
    async function _searchPatientsNow() {
        const input = $('purchasePatientSearch');
        const resultsDiv = $('purchasePatientResults');
        if (!input || !resultsDiv) return;
        const term = input.value.trim();
        if (input.dataset.picked && input.dataset.picked === input.value) return;       // v4.11: a late debounced search must not re-open the list after a patient was chosen
        if (term.length < 2) { resultsDiv.classList.add('hidden'); _ptLastTerm = ''; return; }
        // v4.11: keys that don't change the text (arrows, Enter, Shift…) also reach this function through the page's own key handler → same term = nothing to do
        if (term === _ptInflight) return;
        if (term === _ptLastTerm && !resultsDiv.classList.contains('hidden')) return;

        const tok = _patientSeq.next();
        _ptInflight = term;
        try {
            const safe = encodeURIComponent(U.searchTerm(term));
            const patients = typeof window.searchPatients === 'function'
                ? await window.searchPatients(term, 50)
                : (await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number` +
                    `&or=(name.ilike.*${safe}*,national_id.ilike.*${safe}*,patient_file_number.ilike.*${safe}*)` +
                    `&order=name.asc&limit=50`, { headers: window.getHeaders() })).data || [];
            _ptInflight = '';
            if (!_patientSeq.isCurrent(tok)) return;       // a newer keystroke already replaced this search
            const prevHtml = resultsDiv.innerHTML, prevTerm = _ptLastTerm, prevAct = _ptActive, wasVis = !resultsDiv.classList.contains('hidden');

            if (patients.length) {
                resultsDiv.innerHTML = patients.map(p => `
                    <div class="pe-patient-row"
                         data-id="${U.escapeHtml(p.id)}" data-name="${U.escapeHtml(p.name)}" data-nid="${U.escapeHtml(p.national_id || '')}">
                        <div class="pe-avatar">${U.escapeHtml(String(p.name || '?').trim().charAt(0) || '?')}</div>
                        <div>
                            <div class="font-semibold">${U.escapeHtml(p.name)}</div>
                            <div class="text-sm text-gray-600">
                                الرقم القومي: ${U.escapeHtml(p.national_id || '-')}
                                ${p.patient_file_number ? '| رقم الملف: ' + U.escapeHtml(p.patient_file_number) : ''}
                            </div>
                        </div>
                    </div>`).join('');
            } else {
                resultsDiv.innerHTML = '<div class="pe-hint">لا توجد نتائج</div>';
            }
            resultsDiv.classList.remove('hidden');
            _ptLastTerm = term; _ptActive = -1;
            if (wasVis && prevTerm === term && prevHtml === resultsDiv.innerHTML && prevAct >= 0) ptSetActive(prevAct, true);   // identical re-draw (repeated search) → keep the highlight where it was
            else if (patients.length && !_ptHover) ptSetActive(0, true);                                         // v4.11: first result is pre-selected → Enter takes it
        } catch (e) {
            _ptInflight = '';
            console.error('Search error:', e);
            resultsDiv.innerHTML = '<div class="pe-hint" style="color:#dc2626">خطأ في البحث</div>';
            resultsDiv.classList.remove('hidden');
        }
    }
    const searchPatientsForPurchase = U.debounce(_searchPatientsNow, 300);

    async function selectPatientForPurchase(id, name, nationalId) {
        injectStyles();
        if (cart().length && !confirm('في السلة بنود لم تُحفظ بعد — سيتم تفريغها عند اختيار مريض آخر. هل تريد المتابعة؟')) { const r = $('purchasePatientResults'); if (r) r.classList.add('hidden'); return; }
        $('purchasePatientSearch').value = `${name}${nationalId ? ` (${nationalId})` : ''}`;
        $('purchasePatientSearch').dataset.picked = $('purchasePatientSearch').value;
        _curPatient = { id, name, nid: nationalId || '' };
        window.selectedPatientForPurchase = id;
        $('purchasePatientResults').classList.add('hidden');
        $('purchaseForm').classList.remove('hidden');
        relabelDispenseDate();
        _edit = null; _copyFrom = null; editBanner();
        window.cartItems = [];
        _lastStay = null; _icu = { open: false, from: '', to: '', add: {} }; _ward = { open: false, from: '', to: '', prices: [80, 50, 80], xName: '', xPrice: '' };
        _lastVariant = ''; _ddView = null;
        resetHistory('');
        renderCartTable();
        mountDateField(); mountRangeBox(); resetDispenseDate();                      // v4.7: NO default of today — only the year is filled, the user must complete the date on purpose
        loadBundles().then(renderBundleBox).catch(() => {});        // v4.7: one-click bundles
        try { renderIcuBox(); renderWardBox(); } catch (e) { console.warn('residence boxes', e); }   // ICU + inpatient residence
        _kind = 'out'; _fee = null; try { renderKindBox(); } catch (e) { console.warn('kind box', e); }          // v4.22: bill-kind tabs
        ensureCatalog().catch(() => { /* surfaced when the dropdown is opened */ });  // warm the item list while the user picks an approval

        // insurance number + usufruct law of this patient (health-insurance patients only) with a deliberate edit button
        let bar = $('hiInsuranceBar');
        if (!bar) { bar = document.createElement('div'); bar.id = 'hiInsuranceBar'; const sa = $('purchaseApproval'); sa.parentNode.insertBefore(bar, sa); }
        if (window.HIPatientInsurance) window.HIPatientInsurance.mountBar(bar, id); else bar.innerHTML = '';

        const selectApproval = $('purchaseApproval');
        selectApproval.innerHTML = '<option value="">جاري التحميل...</option>';
        try {
            const today = U.localISODate();
            // normal users: only approvals still valid today (status can lag until updateExpiredApprovals runs)
            // admins: ALL approvals of the patient, expired ones are tagged and may receive late purchases
            const admin = isAdminUser();
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,description,issue_date,expiry_date,status` +
                `&patient_id=eq.${U.intId(id)}` +
                (admin ? '' : `&status=eq.active&or=(expiry_date.is.null,expiry_date.gte.${today})`) +
                `&order=issue_date.desc,id.desc`,
                { headers: window.getHeaders() }
            );
            const rows = res.data || [];
            _claimState = await loadClaimStates(rows.map(a => a.id));
            _apRows = rows;
            if (rows.length) {
                renderApprovalSelect(selectApproval, rows, today, true);
            } else {
                selectApproval.innerHTML = '<option value="">لا توجد موافقات سارية لهذا المريض</option>';
                U.toast('لا توجد موافقات سارية لهذا المريض', 'warning');
            }
        } catch (e) {
            console.error('Error loading approvals:', e);
            selectApproval.innerHTML = '<option value="">تعذر تحميل الموافقات</option>';
            U.toast('خطأ في تحميل الموافقات', 'error');
        }
        updateReady();
        renderStartPanel();
        focusAfterPatient();
    }

    let _apRows = [];
    // draws the approval picker: usable approvals first, claimed ones (🔒) in their own group; `auto` = first draw (may auto-pick / warn), false = silent redraw after a reopen / close
    function renderApprovalSelect(selectApproval, rows, today, auto) {
        const optHtml = a => {
            const lab = approvalLabel(a, today), cs = _claimState[String(a.id)] || {}, locked = claimLocked(a.id);
            const pre = locked ? '🔒 مُطالَب بها' + (cs.claimNo ? ' (' + cs.claimNo + ')' : '') + ' · ' : (cs.claimed && cs.reopened ? '🔓 مُعاد فتحها · ' : '');
            const dis = locked && !isOwnerUser();                      // the owner must be able to pick it to reach «إعادة فتح»
            return `<option value="${U.escapeHtml(a.id)}"${dis ? ' disabled' : ''} title="${U.escapeHtml(pre + lab.full)}" data-no="${U.escapeHtml(a.approval_number || '')}" data-desc="${U.escapeHtml(a.description || '')}" data-expiry="${U.escapeHtml(a.expiry_date || '')}" data-expired="${approvalIsExpired(a, today) ? '1' : ''}" data-claimed="${cs.claimed ? '1' : ''}" data-locked="${locked ? '1' : ''}" data-claim-no="${U.escapeHtml(cs.claimNo || '')}" data-claim-at="${U.escapeHtml(cs.claimedAt || '')}" data-reopened="${cs.claimed && cs.reopened ? '1' : ''}" data-reopen-reason="${U.escapeHtml(cs.reason || '')}">${U.escapeHtml(pre + lab.short)}</option>`;
        };
        const usable = rows.filter(a => !claimLocked(a.id)), lockedRows = rows.filter(a => claimLocked(a.id));
        selectApproval.innerHTML = '<option value="">اختر الموافقة</option>' +
            (lockedRows.length ? `<optgroup label="✅ موافقات متاحة للصرف (${usable.length})">${usable.map(optHtml).join('')}</optgroup><optgroup label="🔒 موافقات مُطالَب بها — لا يُسجَّل عليها (${lockedRows.length})">${lockedRows.map(optHtml).join('')}</optgroup>` : usable.map(optHtml).join(''));
        if (auto && usable.length === 1) { selectApproval.value = String(usable[0].id); onApprovalChange(); }   // convenience: the only approval that can still take a dispensing
        else if (auto && !usable.length) { U.toast(isOwnerUser() ? 'كل موافقات المريض مُطالَب بها — يمكنك إعادة فتح إحداها (للمالك فقط)' : 'كل موافقات هذا المريض مُطالَب بها — لا توجد موافقة متاحة للصرف', 'warning'); }
    }

    // v4.15 — approval helpers
    function fmtDMY(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || ''); }
    function approvalLabel(a, today) {
        const expired = approvalIsExpired(a, today);
        const d = clean(a.description || '') || 'بدون وصف';
        const left = a.expiry_date ? Math.round((isoToUtc(a.expiry_date) - isoToUtc(today)) / 86400000) : null;
        const exp = a.expiry_date ? `⏳ ${left < 0 ? 'انتهت' : 'تنتهي'} ${fmtDMY(a.expiry_date)}${left >= 0 ? ' (' + left + ' يوم)' : ''} · ` : '';
        const extM = /_R(\d+)$/i.exec(String(a.approval_number || '')), notYet = a.issue_date && a.issue_date > today;       // extension («استكمال») = its own approval; not-yet-started ones are flagged
        const head = `${expired ? '⛔ ' : ''}${notYet ? '🕓 تبدأ ' + fmtDMY(a.issue_date) + ' · ' : ''}${exp}${extM ? '↪ استكمال · ' : ''}${a.approval_number || ''}`;
        const short = head + ' · ' + (d.length > 38 ? d.slice(0, 38) + '…' : d);
        return { short, full: head + ' · ' + d };
    }

    // the red / amber box under the approval: claimed + (owner only) the reopen / close buttons
    function claimPanelHtml(id, opt) {
        if (!opt || !opt.dataset.claimed) return '';
        const e = U.escapeHtml, no = opt.dataset.claimNo || '', at = fmtClaimAt(opt.dataset.claimAt), owner = isOwnerUser();
        if (opt.dataset.reopened) return `<div class="ap-claimed reopened">🔓 <b>موافقة مُطالَب بها (${e(no)}${at ? ' · ' + e(at) : ''}) — مُعاد فتحها للصرف</b> بقرار المالك${opt.dataset.reopenReason ? ' · السبب: ' + e(opt.dataset.reopenReason) : ''}. المشتريات الجديدة ستدخل المطالبة القادمة.` +
            (owner ? ` <button type="button" data-act="ownerclose" data-id="${e(id)}">🔒 إغلاق مرة أخرى</button>` : '') + '</div>';
        return `<div class="ap-claimed">🔒 <b>موافقة مُطالَب بها (${e(no)}${at ? ' · ' + e(at) : ''})</b> — لن يُحفظ أي صرف عليها. اختر موافقة أخرى.` +
            (owner ? ` <button type="button" data-act="ownerreopen" data-id="${e(id)}">🔓 إعادة فتح للصرف (المالك فقط)</button>` : '') + '</div>';
    }
    async function ownerReopenApproval(id) {
        if (!isOwnerUser()) { U.toast('إعادة الفتح لمالك التطبيق فقط', 'error'); return; }
        const sel = $('purchaseApproval'), opt = sel && sel.options[sel.selectedIndex];
        const no = (opt && opt.dataset.no) || ('#' + id), cn = (opt && opt.dataset.claimNo) || '';
        const reason = (prompt(`إعادة فتح الموافقة ${no} (المطالبة ${cn}) لتسجيل صرف جديد عليها.\nاكتب سبب القرار (إلزامي — يُسجَّل باسمك):`) || '').trim();
        if (!reason) return;
        if (reason.length < 5) { U.toast('اكتب سببًا واضحًا (5 أحرف على الأقل)', 'error'); return; }
        if (!confirm(`تأكيد: فتح الموافقة ${no} للصرف رغم مطالبتها (${cn}).\nالمشتريات الجديدة ستدخل المطالبة القادمة.\nالسبب: ${reason}`)) return;
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_reopen_claimed_approval`, { p_approval_id: Number(id), p_reason: reason }, { headers: { ...window.getHeaders(), 'Content-Type': 'application/json' } });
            U.toast('تم فتح الموافقة للصرف — سُجّل القرار باسمك', 'success');
            await refreshClaimUi(id);
        } catch (e) {
            const m = String(U.errMsg(e) || '');
            U.toast(e?.response?.status === 404 ? 'نفّذ ملف hi_claimed_approval_guard.sql في قاعدة البيانات أولاً' : 'تعذر فتح الموافقة: ' + m, 'error');
        }
    }
    async function ownerCloseReopen(id) {
        if (!isOwnerUser()) { U.toast('لمالك التطبيق فقط', 'error'); return; }
        if (!confirm('إغلاق الموافقة مرة أخرى (لن يُقبل صرف جديد عليها)؟')) return;
        try {
            await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_close_reopened_approval`, { p_approval_id: Number(id) }, { headers: { ...window.getHeaders(), 'Content-Type': 'application/json' } });
            U.toast('أُغلقت الموافقة مرة أخرى', 'success'); await refreshClaimUi(id);
        } catch (e) { U.toast('تعذر الإغلاق: ' + U.errMsg(e), 'error'); }
    }
    // after a reopen / close: re-read the states and redraw the picker keeping the same approval selected
    async function refreshClaimUi(keepId) {
        const sel = $('purchaseApproval'); if (!sel || !_apRows.length) return;
        _claimState = await loadClaimStates(_apRows.map(r => r.id));
        renderApprovalSelect(sel, _apRows, U.localISODate(), false);                 // the cart and the date stay untouched
        if (keepId != null && Array.from(sel.options).some(o => o.value === String(keepId))) sel.value = String(keepId);
        onApprovalChange();
    }

    function onApprovalChange() {
        if (_edit || _copyFrom) exitEdit(true);   // a recalled dispensing belongs to ONE approval
        const sel = $('purchaseApproval');
        const descDiv = $('approvalDescription');
        if (!sel || !descDiv) { updateReady(); return; }
        const opt = sel.options[sel.selectedIndex];
        if (sel.value && opt) {
            const e = U.escapeHtml, exp = opt.dataset.expiry || '', today = U.localISODate();
            const left = exp ? Math.round((isoToUtc(exp) - isoToUtc(today)) / 86400000) : null;
            const cls = !exp ? 'none' : (opt.dataset.expired || left < 0) ? 'bad' : (left <= 30 ? 'soon' : 'ok');
            const txt = !exp ? 'بدون تاريخ انتهاء' : (left < 0 ? `انتهت في ${fmtDMY(exp)} (منذ ${-left} يوم)` : left === 0 ? `تنتهي اليوم ${fmtDMY(exp)}` : `تنتهي في ${fmtDMY(exp)} · متبقي ${left} يوم`);
            descDiv.innerHTML = `<div class="ap-top"><span class="ap-no">رقم الموافقة: ${e(opt.dataset.no || '')}</span>${/_R\d+$/i.test(opt.dataset.no || '') ? '<span class="ap-no" style="background:#fef3c7;color:#92400e">↪ موافقة استكمال</span>' : ''}<span class="ap-exp ${cls}">⏳ ${e(txt)}</span></div>` +
                `<div class="ap-desc"><b>الوصف:</b> ${e(opt.dataset.desc || 'بدون وصف')}</div>` +
                (opt.dataset.expired ? '<div class="ap-warn">⚠ موافقة منتهية — التسجيل عليها متاح للمسؤولين فقط</div>' : '') + claimPanelHtml(sel.value, opt);
            sel.title = opt.title || '';
        } else { descDiv.innerHTML = ''; sel.title = ''; }
        updateReady();
        resetHistory(sel.value);                 // v4.3: just a «عرض الصرف السابق» button — the details open only when it is pressed
    }

    // ── Service dropdown: list step, then (compound prices only) the variants step ──
    function highlight(text, tokens) {
        const e = U.escapeHtml;
        const s = clean(text);
        if (!tokens.length) return e(s);
        const re = new RegExp('(' + tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
        return s.split(re).map((part, i) => (i % 2 ? `<mark>${e(part)}</mark>` : e(part))).join('');
    }

    // v4.3 — WILDCARD SEARCH.  «*» in the query = "anything may be here (or nothing)".
    //   sod*100      → name STARTS with «sod», and later contains «100» (not necessarily right after it)
    //   *0.9*100     → name contains «0.9» (anywhere, not at the start) and, after it, «100»
    //   sod*0.9*100  → any number of wildcards; the pieces must appear in the order typed
    //   a wildcard-free query keeps the old behaviour (words in any order).  Only «*» is a wildcard — «%» (and every other character) is searched literally; write \* to search for a literal star.
    function parseWild(term) {
        const raw = String(term == null ? '' : term);
        if (!/(^|[^\\])\*/.test(raw)) return null;                 // no (unescaped) wildcard
        const segs = []; let cur = '', lead = false, i = 0;
        for (; i < raw.length; i++) {
            const c = raw[i];
            if (c === '\\' && raw[i + 1] === '*') { cur += raw[++i]; continue; }
            if (c === '*') { if (!segs.length && !cur.trim()) lead = true; if (cur.trim()) segs.push(norm(cur)); cur = ''; continue; }
            cur += c;
        }
        if (cur.trim()) segs.push(norm(cur));
        return segs.length ? { segs, anchored: !lead } : { segs: [], anchored: false };
    }
    function wildMatch(hay, w) {                                      // → span of the match (smaller = tighter) or -1
        let pos = 0, start = -1;
        for (let k = 0; k < w.segs.length; k++) {
            const seg = w.segs[k];
            const p = (k === 0 && w.anchored) ? (hay.startsWith(seg) ? 0 : -1) : hay.indexOf(seg, pos);
            if (p < 0) return -1;
            if (k === 0) start = p;
            pos = p + seg.length;
        }
        return pos - start;
    }
    function searchTokens(term) {                                     // pieces to highlight in the results
        const w = parseWild(term);
        if (w) return w.segs;
        return norm(term) ? clean(term).toLowerCase().split(/\s+/).filter(Boolean) : [];
    }

    const popDesc = (a, b) => ((b._pop || 0) - (a._pop || 0));        // v4.8: most frequently dispensed first (Array.sort is stable → ties keep the alphabetical order)
    function searchItemsBase(term, typeId) {
        let list = window.allServiceItemsForSearch || [];
        if (typeId) list = list.filter(i => String(i.type_id) === String(typeId));
        const w = parseWild(term);
        if (w) {
            if (!w.segs.length) return [...list].sort(popDesc);        // only stars typed → everything, popular first
            const hits = [];
            for (const i of list) {
                const span = wildMatch(i._n || norm(i.item_name), w);
                if (span >= 0) hits.push([span, i]);
            }
            hits.sort((a, b) => (a[0] - b[0]) || popDesc(a[1], b[1]));   // tightest match first; ties → most used, then alphabetical
            return hits.map(x => x[1]);
        }
        const n = norm(term);
        if (!n) return [...list].sort(popDesc);                       // nothing typed → the most used items (of the chosen category) on top
        const toks = n.split(' ');
        const scored = [];
        for (const i of list) {
            const hay = i._n || norm(i.item_name);
            let ok = true, score = 0;
            for (const t of toks) {
                const p = hay.indexOf(t);
                if (p < 0) { ok = false; break; }
                score += p === 0 ? 3 : (hay.charAt(p - 1) === ' ' ? 2 : 0);
            }
            if (ok) scored.push([score, i]);
        }
        scored.sort((a, b) => (b[0] - a[0]) || popDesc(a[1], b[1]));   // best match first; equal matches → most used first, then alphabetical
        return scored.map(x => x[1]);
    }

    // one entry per compound-price group (all its variants are reached in the 2nd step), one entry per ordinary service
    // v4.15 — PRICE RANGE FILTER + SORT.  Price used = item._price (hi_price, else public_price). Items without a price never pass while a limit is set.
    function pfParse(v) {
        const t = String(v == null ? '' : v).replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d)).replace(/[٬,\s]/g, '').replace(/٫/g, '.');
        if (!t) return null;
        const n = parseFloat(t); return isFinite(n) && n >= 0 ? n : null;
    }
    function pfBounds() {
        let lo = _pf.from, hi = _pf.to;
        if (lo == null && hi == null) return null;
        if (lo != null && hi != null && lo > hi) { const x = lo; lo = hi; hi = x; }      // «من» bigger than «إلى» → treated as the same window
        return { lo, hi };
    }
    const pfIn = b => i => i._price > 0 && (b.lo == null || i._price >= b.lo - 1e-9) && (b.hi == null || i._price <= b.hi + 1e-9);
    const pfKey = () => (_pf.from == null ? '' : _pf.from) + '~' + (_pf.to == null ? '' : _pf.to) + '~' + _pf.sort;
    function searchItems(term, typeId) {
        let res = searchItemsBase(term, typeId);
        const b = pfBounds();
        if (b) res = res.filter(pfIn(b));
        const typed = !!(parseWild(term) ? true : norm(term));
        let mode = _pf.sort;
        if (mode === 'auto') mode = (b && !typed) ? ((b.lo == null && b.hi != null) ? 'desc' : 'asc') : 'rel';   // limit set, nothing typed → by price (only «إلى» → closest to the limit first)
        if (mode === 'asc')  res = [...res].sort((x, y) => ((x._price > 0 ? x._price : Infinity) - (y._price > 0 ? y._price : Infinity)) || 0);
        if (mode === 'desc') res = [...res].sort((x, y) => (y._price || 0) - (x._price || 0));
        return res;
    }
    function pfSync(n) {
        const box = $('hiPriceFilter'); if (!box) return;
        const b = pfBounds(), clr = $('hiPriceClear'), info = $('hiPriceInfo');
        box.classList.toggle('on', !!b || _pf.sort !== 'auto');
        if (clr) clr.style.display = (b || _pf.sort !== 'auto' || $('hiPriceFrom').value || $('hiPriceTo').value) ? '' : 'none';
        if (info) info.textContent = b ? ((n == null ? '' : n + ' نتيجة · ') + 'الفلتر مفعّل' + (_pf.from != null && _pf.to != null && _pf.from > _pf.to ? ' (تم تبديل الحدّين)' : '') + ' — الأصناف بلا سعر مخفية') : (n == null ? '' : '');
    }
    function pfClear() {
        _pf = { from: null, to: null, sort: 'auto' };
        const f = $('hiPriceFrom'), t = $('hiPriceTo'), s = $('hiPriceSort');
        if (f) f.value = ''; if (t) t.value = ''; if (s) s.value = 'auto';
        pfSync(); _ddView = null; _ddPath = []; _lastRenderKey = null; showServiceItemsDropdown(true);
    }
    function _wirePriceFilter() {
        const refresh = U.debounce(() => { _ddView = null; _ddPath = []; _lastRenderKey = null; showServiceItemsDropdown(true); }, 180);
        document.addEventListener('input', ev => {
            const t = ev.target; if (!t || (t.id !== 'hiPriceFrom' && t.id !== 'hiPriceTo')) return;
            _pf.from = pfParse($('hiPriceFrom').value); _pf.to = pfParse($('hiPriceTo').value);
            pfSync(); refresh();
        });
        document.addEventListener('change', ev => {
            const t = ev.target; if (!t || t.id !== 'hiPriceSort') return;
            _pf.sort = t.value; pfSync(); refresh();
        });
        document.addEventListener('click', ev => {
            const t = ev.target; if (t && t.closest && t.closest('#hiPriceClear')) pfClear();
        });
        document.addEventListener('keydown', ev => {
            const t = ev.target; if (!t) return;
            // Tab in the item search → «من» → «إلى» (↑ ↓ in the item search keep choosing items from the list, exactly as before)
            if (t.id === 'serviceItemSearchInput' && ev.key === 'Tab' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
                const f = $('hiPriceFrom'); if (f && isShown(f)) { ev.preventDefault(); f.focus(); try { f.select(); } catch (_) { /* ignore */ } }
                return;
            }
            if (t.id !== 'hiPriceFrom' && t.id !== 'hiPriceTo') return;
            if (ev.key === 'Enter') {                                   // Enter in a price box → back to the item search with the filtered list open
                ev.preventDefault();
                if (t.id === 'hiPriceFrom' && ev.key === 'Enter' && !$('hiPriceTo').value) { $('hiPriceTo').focus(); return; }
                const i = $('serviceItemSearchInput'); if (i) { i.focus(); showServiceItemsDropdown(true); }
            }
        }, true);
    }

    function toEntries(list, pb) {
        const groups = window.__hiGroups || new Map();
        const seen = new Set(), out = [];
        for (const it of list) {
            if (it._gk && groups.has(it._gk)) {
                if (seen.has(it._gk)) continue;
                seen.add(it._gk);
                out.push({ kind: 'group', key: it._gk, items: pb ? groups.get(it._gk).filter(pfIn(pb)) : groups.get(it._gk) });
            } else out.push({ kind: 'item', item: it });
        }
        return out;
    }

    function priceHtml(item) {
        if (!(item._price > 0)) return '<div class="pe-it-price none">بدون سعر — أدخله يدويًا</div>';
        return `<div class="pe-it-price">${money2(item._price, 2)}<small>ج.م${item._psrc === 'public-fallback' ? ' · سعر عام' : ''}</small></div>`;
    }

    function itemRowHtml(item, tokens) {
        const e = U.escapeHtml;
        return `<div class="pe-item-row pe-row" role="option" data-id="${e(item.id)}" data-name="${e(clean(item.item_name))}" data-price="${item._price > 0 ? e(item._price) : ''}">
            <div style="min-width:0">
                <div class="pe-it-name">${highlight(item.item_name, tokens)}</div>
                <div class="pe-it-meta">
                    ${item._type ? `<span class="pe-tag">${e(catUI(item._type).label)}</span>` : ''}
                    ${item.variant_label ? `<span class="pe-tag var">${e(item.variant_label)}</span>` : ''}
                    ${item._psrc === 'public-fallback' ? '<span class="pe-tag fb">لا يوجد سعر تأمين</span>' : ''}
                    ${item.price_review ? '<span class="pe-tag warn">⚠ يحتاج مراجعة</span>' : ''}
                    ${(item._pop || 0) >= POP_BADGE ? `<span class="pe-tag hot" title="صُرف ${item._pop} مرة في الفواتير الأخيرة">🔥 شائع</span>` : ''}
                </div>
            </div>
            ${priceHtml(item)}
        </div>`;
    }

    function groupRowHtml(g, tokens) {
        const e = U.escapeHtml;
        const first = g.items[0];
        const prices = g.items.map(i => i._price).filter(p => p > 0);
        const lo = prices.length ? Math.min(...prices) : 0, hi = prices.length ? Math.max(...prices) : 0;
        return `<div class="pe-group-row pe-row" role="option" data-gk="${e(g.key)}">
            <div style="min-width:0">
                <div class="pe-it-name">${highlight(first.price_group, tokens)}</div>
                <div class="pe-it-meta">
                    ${first._type ? `<span class="pe-tag">${e(catUI(first._type).label)}</span>` : ''}
                    <span class="pe-tag grp">${g.items.length} خيارات حسب ${e(dimOf(g.items))}</span>
                    ${g.items.reduce((m, i) => m + (i._pop || 0), 0) >= POP_BADGE ? '<span class="pe-tag hot">🔥 شائع</span>' : ''}
                </div>
            </div>
            <div class="pe-it-price">${prices.length ? (lo === hi ? money2(lo, 2) : 'من ' + money2(lo, 2)) : 'بدون سعر'}<small>${prices.length && lo !== hi ? 'إلى ' + money2(hi, 2) + ' ج.م ‹' : 'ج.م ‹'}</small></div>
        </div>`;
    }

    // v4.25 — a one-off «➕ صنف آخر» item can be created by the APP OWNER ONLY (admins and regular users cannot). Enforced in three places:
    // the row is not offered (here), selectCustomItem() refuses, and the add-to-cart step refuses a custom item (covers any stale / scripted path).
    const customAllowed = () => isOwnerUser();
    const CUSTOM_DENIED = 'إضافة صنف جديد (غير موجود بالقائمة) متاحة لمالك التطبيق فقط — اختر صنفًا من القائمة أو اطلب من المالك إضافته';
    function customRowHtml() {
        if (!customAllowed()) return '<div class="pe-hint" style="font-size:12px">لا يوجد الصنف المطلوب؟ إضافة صنف جديد متاحة لمالك التطبيق فقط.</div>';
        return `<div class="pe-custom-row pe-row" role="option" data-custom="1"><div>➕ صنف آخر<small>غير موجود بالقائمة — أكتب اسمه وتصنيفه ويُسجَّل على هذا الصرف فقط</small></div><span>‹</span></div>`;
    }

    function setActive(idx) {
        const dd = $('serviceItemsDropdown'); if (!dd) return;
        const rows = dd.querySelectorAll('.pe-row');
        if (!rows.length) { _activeIdx = -1; return; }
        _activeIdx = Math.max(0, Math.min(rows.length - 1, idx < 0 && _activeIdx <= 0 ? rows.length - 1 : idx >= rows.length && _activeIdx >= rows.length - 1 ? 0 : idx));
        rows.forEach((r, i) => r.classList.toggle('is-active', i === _activeIdx));
        // scroll the dropdown itself (not the page) so the highlighted row is always fully visible
        const r = rows[_activeIdx];
        const head = dd.querySelector('.pe-vhead');
        const topPad = head && getComputedStyle(head).position === 'sticky' ? head.offsetHeight : 0;
        const rt = r.offsetTop, rb = rt + r.offsetHeight;
        if (rt - topPad < dd.scrollTop) dd.scrollTop = Math.max(0, rt - topPad - 4);
        else if (rb > dd.scrollTop + dd.clientHeight) dd.scrollTop = rb - dd.clientHeight + 4;
    }

    async function showServiceItemsDropdown(force) {
        injectStyles();
        mountSearchWrap();
        const searchInput = $('serviceItemSearchInput');
        const dropdown = $('serviceItemsDropdown');
        if (!searchInput || !dropdown) return;
        // a focus / click event on the search box must NOT throw away the choices step that was just opened
        if (_ddView != null && force !== true && !dropdown.classList.contains('hidden')) return;
        const _key = searchInput.value.trim() + '|' + (_typeFilter || '') + '|' + pfKey();
        if (force !== true && _ddView == null && !dropdown.classList.contains('hidden') && _key === _lastRenderKey && dropdown.querySelector('.pe-row')) return;
        _ddView = null; _ddPath = [];

        if (!window.__purchaseCatalogPromise || !(window.allServiceItemsForSearch || []).length) {
            dropdown.innerHTML = '<div class="pe-skel"></div><div class="pe-skel"></div><div class="pe-skel"></div>';
            dropdown.classList.remove('hidden');
        }
        try {
            await ensureCatalog();
        } catch (e) {
            dropdown.innerHTML = '<div class="pe-hint" style="color:#dc2626">تعذر تحميل قائمة الخدمات — اضغط «إعادة المحاولة» أعلاه</div>';
            dropdown.classList.remove('hidden');
            renderTypeBar();
            U.toast('تعذر تحميل قائمة الخدمات: ' + U.errMsg(e), 'error');
            return;
        }

        const term = searchInput.value.trim();
        const filtered = searchItems(term, _typeFilter);
        const entries = toEntries(filtered, pfBounds());
        pfSync(entries.length);
        const tokens = searchTokens(term);

        if (entries.length) {
            const shown = entries.slice(0, MAX_DROPDOWN);
            dropdown.innerHTML = shown.map(en => en.kind === 'group' ? groupRowHtml(en, tokens) : itemRowHtml(en.item, tokens)).join('') +
                (entries.length > shown.length
                    ? `<div class="pe-hint">يوجد ${entries.length - shown.length} نتيجة أخرى — أكمل الكتابة أو اختر نوع الخدمة لتضييق النتائج</div>` : '') + customRowHtml();
        } else {
            dropdown.innerHTML = '<div class="pe-hint">❌ لا توجد خدمات تطابق البحث' + (pfBounds() ? ' ضمن نطاق السعر المحدد — وسّع النطاق أو اضغط «مسح الفلتر»' : '') + (_typeFilter ? ' في هذا النوع — جرّب «كل الخدمات»' : '') + '</div>' + customRowHtml();
        }
        _activeIdx = -1;
        _lastRenderKey = _key;
        dropdown.classList.remove('hidden');
        // v4.15: typing at the bottom of the screen → lift the search box so the list under it is visible (never scrolls when the list already fits)
        if (document.activeElement === searchInput) {
            const r = searchInput.getBoundingClientRect(), d = dropdown.getBoundingClientRect();
            if (r.top > 140 && d.bottom > window.innerHeight - 8) { try { searchInput.scrollIntoView({ block: 'start', inline: 'nearest' }); } catch (_) { /* ignore */ } }
        }
    }
    const filterServiceItemsDropdown = U.debounce(showServiceItemsDropdown, 150);

    // step 2..n of a compound price: choose class / grade / rank (one step per choice) → the final choice selects the service
    function openGroup(key, path) {
        const dd = $('serviceItemsDropdown');
        const arr = (window.__hiGroups || new Map()).get(key);
        if (!dd || !arr) return;
        const e = U.escapeHtml;
        path = Array.isArray(path) ? path : [];
        const depth = groupDepth(arr);
        const lvl = path.length;
        _ddView = key; _ddPath = path; _lastRenderKey = null;
        const inPath = it => { const pr = variantParts(it, depth); return path.every((v, k) => pr[k] === v); };
        const pool = arr.filter(inPath);
        const isLeaf = lvl >= depth - 1;
        const lvlItems = pool.map(it => variantParts(it, depth)[lvl]);
        const dim = depth === 1 ? dimOf(arr)
            : (lvl === 0 && /O\.R/i.test(arr[0]._type || '') ? 'تصنيف العملية' : (lvl === depth - 1 ? 'درجة الإقامة' : dimOf(pool.map(x => ({ variant_label: variantParts(x, depth)[lvl] })))));
        const crumbs = path.length ? `<div class="pe-vsub" style="color:#047857">${path.map(x => e(x)).join(' ‹ ')}</div>` : '';
        let body = '';
        if (isLeaf) {
            _ddChoices = pool;
            body = pool.map(it => {
                const lab = variantParts(it, depth)[lvl];
                return `<div class="pe-item-row pe-row pe-var" role="option" data-id="${e(it.id)}" data-name="${e(clean(it.item_name))}" data-price="${it._price > 0 ? e(it._price) : ''}">
                <div style="min-width:0">
                    <div class="pe-var-label">${e(lab)}${_lastVariant && lab === _lastVariant ? '<span class="pe-last">✓ نفس الدرجة السابقة</span>' : ''}</div>
                    ${it._psrc === 'public-fallback' ? '<span class="pe-tag fb">لا يوجد سعر تأمين</span>' : ''}${it.price_review ? ' <span class="pe-tag warn">⚠ يحتاج مراجعة</span>' : ''}
                </div>
                ${priceHtml(it)}
            </div>`;
            }).join('');
        } else {
            const vals = []; lvlItems.forEach(v => { if (!vals.includes(v)) vals.push(v); });
            _ddChoices = vals;
            body = vals.map((v, vi) => {
                const ps = pool.filter(it => variantParts(it, depth)[lvl] === v).map(it => it._price).filter(x => x > 0);
                const lo = ps.length ? Math.min(...ps) : 0, hi = ps.length ? Math.max(...ps) : 0;
                const cnt = pool.filter(it => variantParts(it, depth)[lvl] === v).length;
                return `<div class="pe-item-row pe-row pe-vstep-row" role="option" data-vi="${vi}">
                <div style="min-width:0"><div class="pe-var-label">${e(v)}</div><div class="pe-it-meta"><span class="pe-tag grp">${cnt} خيارات ›</span></div></div>
                <div class="pe-it-price">${ps.length ? (lo === hi ? money2(lo, 2) : 'من ' + money2(lo, 2)) : 'بدون سعر'}<small>${ps.length && lo !== hi ? 'إلى ' + money2(hi, 2) + ' ج.م' : 'ج.م'}</small></div>
            </div>`;
            }).join('');
        }
        dd.innerHTML = `<div class="pe-vhead">
                <button type="button" data-act="back">→ رجوع</button>
                <div><div class="pe-vtitle">${e(clean(arr[0].price_group))}</div>${crumbs}<div class="pe-vsub">اختر ${e(dim)}${depth > 1 ? ` (الخطوة ${lvl + 1} من ${depth})` : ''} — السعر يتغير حسب الاختيار</div></div>
            </div>` + body;
        dd.classList.remove('hidden');
        dd.scrollTop = 0;
        _activeIdx = -1;
        if (isLeaf && _lastVariant) {
            const idx = pool.findIndex(r => variantParts(r, depth)[lvl] === _lastVariant);
            if (idx >= 0) setActive(idx);
        }
    }
    // pressing a non-final choice → go one step deeper
    function stepGroup(vi) {
        if (_ddView == null) return;
        const v = _ddChoices[vi];
        if (v === undefined || typeof v === 'object') return;
        openGroup(_ddView, _ddPath.concat([v]));
    }
    function backOneStep() {
        if (_ddView != null && _ddPath.length) openGroup(_ddView, _ddPath.slice(0, -1));
        else { showServiceItemsDropdown(true); }
        const i = $('serviceItemSearchInput'); if (i) i.focus();
    }

    // ── Price quotation: why the proposed price is what it is ────────────────
    // Needs hi_price_bases + the new columns of service_items_backup. Without them only the compact selected-service panel is shown
    // and the screen behaves exactly as before (price pre-filled, editable).
    let _bases = null, _listPrice = null, _quoteItem = null;
    async function getBases() {
        if (_bases) return _bases;
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/hi_price_bases?select=code,title,basis,rules,source`, { headers: window.getHeaders() });
            _bases = {}; (r.data || []).forEach(b => { _bases[b.code] = b; });
        } catch (e) { _bases = {}; }
        return _bases;
    }
    function quoteBox() {
        let box = $('hiQuoteBox');
        if (box) return box;
        const pi = $('cartPrice'); if (!pi) return null;
        const anchor = pi.closest('div') || pi;
        box = document.createElement('div');
        box.id = 'hiQuoteBox'; box.dir = 'rtl'; box.style.cssText = 'grid-column:1/-1;width:100%;margin:8px 0;display:none';
        (anchor.parentNode || document.body).insertBefore(box, anchor.nextSibling);
        pi.addEventListener('input', () => { pi.dataset.auto = '0'; updatePriceNote(); });
        return box;
    }
    function hideQuote() { const b = $('hiQuoteBox'); if (b) { b.style.display = 'none'; b.innerHTML = ''; } _listPrice = null; _quoteItem = null; hideExtras(); }

    // ── v4.2 extra panels under the price field: «صنف آخر» form + stay period ──
    function extraBox(id) {
        let b = $(id); if (b) return b;
        const q = quoteBox(), pi = $('cartPrice'); if (!q || !pi) return null;
        b = document.createElement('div');
        b.id = id; b.dir = 'rtl'; b.style.cssText = 'grid-column:1/-1;width:100%;margin:8px 0;display:none';
        q.parentNode.insertBefore(b, q.nextSibling);
        return b;
    }
    function hideExtras() {
        _custom = false;
        ['hiCustomBox', 'hiStayBox'].forEach(id => { const b = $(id); if (b) { b.style.display = 'none'; b.innerHTML = ''; } });
        const q = $('cartQuantity'); if (q) q.readOnly = false;
    }
    function showCustomBox(typed) {
        const box = extraBox('hiCustomBox'); if (!box) return;
        const e = U.escapeHtml;
        box.innerHTML = `<div class="pe-cu">
            <div class="pe-cu-title">➕ صنف آخر — يُسجَّل على هذا الصرف فقط ولا يُضاف إلى قائمة الخدمات</div>
            <label for="hiCustomName">اسم الصنف</label>
            <input type="text" id="hiCustomName" maxlength="200" autocomplete="off" placeholder="اكتب اسم الصنف كما يظهر في المطالبة" value="${e(typed || '')}">
            <label style="margin-top:10px">التصنيف (يُدرج الصنف تحته في المطالبة)</label>
            <select id="hiCustomType"><option value="">— اختر تصنيف الخدمة —</option>${customTypeList().map(t => `<option value="${e(t.id)}">${e(t.label)}${t.label !== t.name ? ' (' + e(t.name) + ')' : ''}</option>`).join('')}</select>
            <div class="pe-note" style="margin-top:8px">أدخل <b>السعر</b> و<b>الكمية</b> في الخانتين أعلاه ثم اضغط «إضافة».</div>
        </div>`;
        box.style.display = 'block';
    }
    function showStayBox(it) {
        const box = extraBox('hiStayBox'); if (!box) return;
        box.innerHTML = `<div class="pe-st">
            <label class="pe-st-tog"><input type="checkbox" id="hiStayOn"> 🛏️ تحديد فترة الإقامة (من – إلى) — السعر المُدخل هو سعر <b>اليوم الواحد</b></label>
            <div id="hiStayFields" style="display:none">
                <div class="pe-st-grid">
                    <div><label for="hiStayFrom">من تاريخ</label><input type="date" id="hiStayFrom"></div>
                    <div><label for="hiStayTo">إلى تاريخ</label><input type="date" id="hiStayTo"></div>
                </div>
                <div id="hiStaySum"></div>
            </div>
        </div>`;
        box.style.display = 'block';
        // v4.16: a per-day service starts with the period ON (the dates are what makes the quantity) and the dates of the last stay line already filled in
        if (it && isDailyWording(it)) {
            const on = $('hiStayOn'); if (on) on.checked = true;
            if (_lastStay) { $('hiStayFrom').value = _lastStay.from; $('hiStayTo').value = _lastStay.to; }
            updateStay();
        }
    }
    function readStay() {
        const on = !!($('hiStayOn') && $('hiStayOn').checked);
        if (!on) return null;
        const from = $('hiStayFrom').value, to = $('hiStayTo').value;
        return { from, to, days: stayDays(from, to) };
    }
    function updateStay() {
        const on = !!($('hiStayOn') && $('hiStayOn').checked);
        const f = $('hiStayFields'); if (f) f.style.display = on ? 'block' : 'none';
        const qty = $('cartQuantity'), sum = $('hiStaySum');
        if (!on) { if (qty) qty.readOnly = false; if (sum) sum.textContent = ''; return; }
        const st = readStay(), price = pnum($('cartPrice') && $('cartPrice').value);
        if (qty) { qty.readOnly = true; if (st.days > 0) qty.value = String(st.days); }
        if (!sum) return;
        const bad = !st.from || !st.to || st.days <= 0;
        sum.classList.toggle('bad', bad);
        if (st.from && st.to && st.to < st.from) { sum.textContent = '⚠ تاريخ النهاية قبل تاريخ البداية'; return; }
        sum.innerHTML = bad ? 'اختر تاريخ البداية وتاريخ النهاية لحساب المدة.'
            : `مدة الإقامة: <b>${st.days}</b> يوم` + (price > 0 ? ` × ${money2(price, 2)} = <b>${money2(round2(st.days * price), 2)}</b> ج.م` : ' — أدخل سعر اليوم الواحد');
    }

    function selectCustomItem() {
        if (!customAllowed()) { U.toast(CUSTOM_DENIED, 'error'); return; }
        const inp = $('serviceItemSearchInput');
        const typed = clean(inp.value);
        hideQuote();                                                   // clears any previous quote / stay panel and resets _custom
        $('selectedServiceItemId').value = CUSTOM_ID;
        $('serviceItemsDropdown').classList.add('hidden');
        _ddView = null; _ddPath = [];
        _custom = true;
        inp.value = 'صنف آخر (يدوي)';
        const pi = $('cartPrice'); if (pi) { pi.value = ''; delete pi.dataset.auto; }
        unlockPrice();
        showCustomBox(typed === 'صنف آخر (يدوي)' ? '' : typed);
        const n = $('hiCustomName'); if (n) n.focus();
    }
    function updatePriceNote() {
        const el = $('hiQuoteDelta'); if (!el) return;
        const cur = pnum($('cartPrice') && $('cartPrice').value);
        if (_listPrice === null || !(cur > 0) || round2(cur) === round2(_listPrice)) { el.style.display = 'none'; el.textContent = ''; return; }
        const diff = round2(cur - _listPrice), pct = _listPrice ? Math.round((diff / _listPrice) * 1000) / 10 : 0;
        el.style.display = 'block';
        el.textContent = `⚠ تم تعديل السعر: المقترح ${money2(_listPrice, 2)} ← ${money2(cur, 2)} (${diff > 0 ? '+' : ''}${money2(diff, 2)} ج.م، ${pct > 0 ? '+' : ''}${pct}%)`;
    }
    async function renderQuote(item) {
        const box = quoteBox(); if (!box) return;
        _quoteItem = item || null;
        if (!item) { box.style.display = 'none'; box.innerHTML = ''; return; }
        const e = U.escapeHtml;
        const bases = item.price_basis_code ? await getBases() : {};
        if (_quoteItem !== item) return;                                   // another item was chosen meanwhile
        const b = item.price_basis_code ? bases[item.price_basis_code] : null;
        const hasPrice = item._price > 0;
        const pub = pnum(item.public_price);
        box.innerHTML = `<div class="pe-q">
            <div class="pe-q-top">
                <div>
                    <div class="pe-q-name">${e(clean(item.item_name))}</div>
                    <div class="pe-it-meta">
                        ${item._type ? `<span class="pe-tag">${e(catUI(item._type).label)}</span>` : ''}
                        ${item.variant_label ? `<span class="pe-tag var">${e(item.variant_label)}</span>` : ''}
                    </div>
                </div>
                <div class="pe-q-price">${b ? 'عرض السعر — ' + e(b.title) + '<br>' : (item._psrc === 'hi' ? 'سعر التأمين المقترح<br>' : 'السعر المقترح<br>')}<b>${hasPrice ? money2(item._price, 2) + ' ج.م' : 'غير محدد'}</b>${item.price_year ? ' <span>(أسعار ' + e(item.price_year) + ')</span>' : ''}
                    ${item._psrc === 'hi' && pub > 0 && round2(pub) !== round2(item._price) ? `<br><span style="color:#94a3b8">السعر العام للمرجعية: ${money2(pub, 2)}</span>` : ''}</div>
            </div>
            ${!hasPrice ? '<div class="pe-note">هذه الخدمة بدون سعر في القائمة — أدخل السعر يدويًا في خانة «السعر».</div>' : ''}
            ${item._psrc === 'public-fallback' ? '<div class="pe-note">لا يوجد سعر تأمين لهذه الخدمة — تم اقتراح السعر العام، راجعه قبل الإضافة.</div>' : ''}
            ${b ? `<details open><summary>كيف يُحسب السعر؟</summary>
                <div>${e(b.basis)}</div>
                ${b.rules ? `<div style="color:#92400e">قواعد إضافية: ${e(b.rules)}</div>` : ''}
                ${item.price_source ? `<div style="color:#64748b">المصدر: ${e(item.price_source)}</div>` : ''}
            </details>` : ''}
            ${item.price_review ? `<div class="pe-warn">⚠ ${e(item.price_review_note || 'السعر يحتاج مراجعة')}</div>` : ''}
            <div id="hiQuoteDelta" style="display:none;color:#b45309;font-weight:700"></div>
        </div>`;
        box.style.display = 'block';
        updatePriceNote();
    }

    // ── price field is ALWAYS editable: the catalogue price is only a proposal, users must be able to correct a wrong price ──
    function unlockPrice() {
        const pi = document.getElementById('cartPrice'); if (!pi) return;
        pi.readOnly = false; pi.disabled = false;
        pi.step = '0.01'; if (!pi.min) pi.min = '0';                 // v4.9: the price box accepts piastres (a step of 1 would flag 17.60 as invalid)
        pi.removeAttribute('readonly'); pi.removeAttribute('disabled');
        pi.style.pointerEvents = 'auto'; pi.style.userSelect = 'text';
        pi.classList.remove('bg-gray-100', 'cursor-not-allowed', 'opacity-50');
    }

    function selectServiceItem(id, name, price) {
        const it = (window.allServiceItemsForSearch || []).find(i => String(i.id) === String(id));
        $('serviceItemSearchInput').value = it ? clean(it.item_name) : clean(name);
        $('selectedServiceItemId').value = id;
        $('serviceItemsDropdown').classList.add('hidden');
        _ddView = null; _ddPath = [];
        hideExtras();
        if (it && it._gk && it.variant_label) { const pr = splitVariant(it.variant_label); _lastVariant = pr[pr.length - 1]; }     // remember the grade chosen for the next compound-price service
        let p = it ? it._price : price;
        const listPrice = (p !== undefined && p !== null && p !== '' && pnum(p) > 0) ? pnum(p) : null;
        _listPrice = listPrice;
        const priceInput = $('cartPrice');
        unlockPrice();
        // (re)fill when empty OR when the current value was only auto-filled by a previous selection; a price the user typed is kept
        if (priceInput && (!priceInput.value || priceInput.dataset.auto === '1')) {
            if (listPrice !== null) { priceInput.value = listPrice; priceInput.dataset.auto = '1'; }   // proposal only; cartPrice stays editable
            else { priceInput.value = ''; priceInput.dataset.auto = '1'; }
        }
        renderQuote(it);
        if (isStayItem(it)) showStayBox(it);                                 // optional from–to period for accommodation-type services
        if (listPrice === null && priceInput) { priceInput.focus(); try { priceInput.select(); } catch (_) { /* ignore */ } }
        else if ($('cartQuantity')) { const q = $('cartQuantity'); q.focus(); try { q.select(); } catch (_) { /* ignore */ } }   // v4.11: typing a number replaces the default 1
    }

    // ── Cart ─────────────────────────────────────────────────────────────────
    function addItemToCart() {
        const quantity0 = parseInt($('cartQuantity').value, 10);
        const price    = round2($('cartPrice').value);
        const items = cart();

        // ── one-off «صنف آخر» ───────────────────────────────────────────
        if ($('selectedServiceItemId').value === CUSTOM_ID) {
            if (!customAllowed()) { hideQuote(); $('selectedServiceItemId').value = ''; { const si = $('serviceItemSearchInput'); if (si) si.value = ''; } U.toast(CUSTOM_DENIED, 'error'); return; }
            const name = clean($('hiCustomName') && $('hiCustomName').value);
            const typeId = U.intId($('hiCustomType') && $('hiCustomType').value);
            const typeName = typeId !== null ? _typeNames[String(typeId)] : null;
            if (!name)                         { U.toast('اكتب اسم الصنف', 'error'); if ($('hiCustomName')) $('hiCustomName').focus(); return; }
            if (!typeName)                     { U.toast('اختر تصنيف الخدمة من القائمة — إلزامي ليُدرج الصنف تحته في المطالبة', 'error'); return; }
            if (!(quantity0 > 0))              { U.toast('الكمية يجب أن تكون أكبر من صفر', 'error'); return; }
            if (!(price > 0))                  { U.toast('السعر يجب أن يكون أكبر من صفر — أدخل السعر', 'error'); return; }
            const same = items.find(i => !i.service_item_id && i.custom_type_id === typeId && norm(i.item_name) === norm(name) && round2(i.unit_price) === price);
            if (same) { same.quantity += quantity0; same.total = round2(same.quantity * same.unit_price); }
            else items.push({ service_item_id: null, item_name: name, custom_item_name: name, custom_type_id: typeId, quantity: quantity0, unit_price: price,
                              total: round2(quantity0 * price), list_price: null, type_name: catUI(typeName).label, stay_from: null, stay_to: null });
            return afterAdd();
        }

        const itemId   = U.intId($('selectedServiceItemId').value);
        const cat      = (window.allServiceItemsForSearch || []).find(i => i.id === itemId);
        const itemName = clean((cat && cat.item_name) || $('serviceItemSearchInput').value);   // the catalogue name of the chosen id, never stale text

        if (itemId === null || !itemName)    { U.toast('اختر خدمة من القائمة أولاً (الخطوة 2)', 'error'); return; }

        // ── optional stay period: quantity = number of days, price = price of ONE day ──
        const st = isStayItem(cat) ? readStay() : null;
        if (st) {
            if (!ISO_RE.test(st.from) || !ISO_RE.test(st.to)) { U.toast('حدد تاريخ بداية ونهاية فترة الإقامة', 'error'); return; }
            if (st.to < st.from)                               { U.toast('تاريخ نهاية الإقامة قبل تاريخ البداية', 'error'); return; }
        }
        if (st) _lastStay = { from: st.from, to: st.to };
        const quantity = st ? st.days : quantity0;
        if (!(quantity > 0))                 { U.toast('الكمية يجب أن تكون أكبر من صفر', 'error'); return; }
        if (!(price > 0))                    { U.toast('السعر يجب أن يكون أكبر من صفر — أدخل السعر', 'error'); return; }

        // merge only when it is the same item AT THE SAME PRICE (a line with a stay period is never merged: its dates are part of it)
        const existing = st ? null : items.find(i => i.service_item_id === itemId && !i.stay_from && round2(i.unit_price) === price);
        if (existing) {
            existing.quantity += quantity;
            existing.total = round2(existing.quantity * existing.unit_price);
        } else {
            items.push({
                service_item_id: itemId, item_name: itemName, quantity, unit_price: price, total: round2(quantity * price),
                list_price: (cat && cat._price > 0) ? cat._price : null, type_name: (cat && cat._type) ? catUI(cat._type).label : '',
                custom_item_name: null, custom_type_id: null, stay_from: st ? st.from : null, stay_to: st ? st.to : null
            });
        }
        afterAdd();
    }

    function afterAdd() {
        renderCartTable();
        $('cartQuantity').value = '1';
        $('cartPrice').value = ''; delete $('cartPrice').dataset.auto;
        $('serviceItemSearchInput').value = '';
        $('selectedServiceItemId').value = '';
        hideQuote();
        U.toast('تم إضافة الصنف', 'success');
        $('serviceItemSearchInput').focus();
    }

    function cartSummary() {
        let el = $('hiCartSummary');
        if (el) return el;
        const body = $('cartItemsBody'); const table = body && body.closest('table');
        if (!table) return null;
        el = document.createElement('div'); el.id = 'hiCartSummary'; el.dir = 'rtl';
        table.parentNode.insertBefore(el, table);
        return el;
    }

    // «what is still missing before saving» next to the save button
    function updateReady() {
        try { rangeSync(); } catch (_) { /* box not mounted yet */ }
        const btn = document.querySelector('[onclick*="submitMultiPurchase"]'); if (!btn || !btn.parentNode) return;
        let el = $('hiReady');
        if (!el) { el = document.createElement('div'); el.id = 'hiReady'; el.dir = 'rtl'; btn.parentNode.insertBefore(el, btn); }
        const ap = $('purchaseApproval') && $('purchaseApproval').value;
        const dt = $('purchaseDate') && $('purchaseDate').value;
        const n = cart().length;
        const pill = (ok, t) => `<span class="pe-rd ${ok ? 'ok' : 'no'}">${ok ? '✓' : '○'} ${t}</span>`;
        el.innerHTML = '<span style="font-weight:800;color:#334155">قبل الحفظ:</span>' +
            pill(!!ap && !claimLocked(ap), (ap && claimLocked(ap)) ? 'الموافقة مُطالَب بها — اختر غيرها' : 'اختيار الموافقة') + pill(isRealISO(dt || ''), 'تاريخ الصرف الفعلي (الشهر واليوم)') + pill(n > 0, n ? `${n} بند في السلة` : 'أضف بندًا واحدًا على الأقل');
    }

    function renderCartTable() {
        injectStyles();
        try { renderKindBox(); } catch (e) { console.warn('kind box', e); }
        const tbody = $('cartItemsBody');
        if (!tbody) return;
        const items = cart();
        const sum = cartSummary();
        if (!items.some(i => i._bundle)) { _bundleNames = []; _bundleAck = true; }     // no bundle line left in the cart → nothing to confirm
        renderBundleWarning();
        if (!items.length) {
            tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-400">' + (_edit ? '🗑 كل بنود هذا الصرف محذوفة — اضغط حفظ لتأكيد الحذف، أو أضف بنودًا، أو «إلغاء التعديل»' : '🛒 السلة فارغة — اختر نوع الخدمة ثم ابحث عنها وأضفها') + '</td></tr>';
            $('cartTotal').innerText = '0.00';
            if (sum) sum.innerHTML = '';
            updateReady();
            return;
        }
        let total = 0, qty = 0;
        tbody.innerHTML = items.map((item, idx) => {
            total += item.total; qty += item.quantity;
            const edited = item.list_price != null && round2(item.unit_price) !== round2(item.list_price);
            return `<tr class="border-b pe-line">
                <td class="p-2"><div class="pe-ln-name">${U.escapeHtml(item.item_name)}${item.custom_type_id ? '<span class="pe-ln-tag">صنف آخر</span>' : ''}${item._bundle ? `<span class="pe-ln-bd">🧩 ${U.escapeHtml(item._bundle)}</span>` : ''}${!(pnum(item.unit_price) > 0) ? '<span class="pe-ln-np">⚠ بدون سعر — أدخله</span>' : ''}${_edit ? (item._pid != null ? '<span class="pe-ln-saved">محفوظ</span>' : '<span class="pe-ln-new">جديد</span>') : ''}</div>${item.type_name ? `<div class="pe-ln-cat">${U.escapeHtml(item.type_name)}</div>` : ''}
                    ${item._icu ? '<span class="pe-ln-bd">🏥 حزمة الرعاية المركزة</span>' : ''}${item.stay_from ? `<span class="pe-ln-stay">🛏️ فترة الإقامة: ${U.escapeHtml(item.stay_from)} ← ${U.escapeHtml(item.stay_to)} (${U.escapeHtml(item.quantity)} يوم × سعر اليوم)</span>` : ''}</td>
                <td class="p-2 text-center">${item.stay_from ? `<b>${U.escapeHtml(item.quantity)}</b> <span class="pe-ln-cat">يوم</span>` : `<span class="pe-step">
                    <button type="button" data-act="dec" data-idx="${idx}" aria-label="إنقاص">−</button>
                    <input type="number" min="1" step="1" class="pe-line-qty" data-idx="${idx}" value="${U.escapeHtml(item.quantity)}">
                    <button type="button" data-act="inc" data-idx="${idx}" aria-label="زيادة">+</button></span>`}</td>
                <td class="p-2 text-center"><input type="number" min="0" step="0.01" class="pe-price-in pe-line-price" data-idx="${idx}" value="${U.escapeHtml(item.unit_price)}">
                    ${edited ? `<span class="pe-edited">⚠ المقترح ${money2(item.list_price, 2)}</span>` : ''}</td>
                <td class="p-2 text-center font-semibold">${money2(item.total, 2)}</td>
                <td class="p-2 text-center"><button type="button" class="pe-del" data-act="del" data-idx="${idx}" aria-label="حذف"><i class="ri-delete-bin-line"></i></button></td>
            </tr>`;
        }).join('');
        $('cartTotal').innerText = money2(total, 2);
        if (sum) sum.innerHTML = `<span class="pe-pill">البنود: <b>${items.length}</b></span><span class="pe-pill">إجمالي الكميات: <b>${qty}</b></span>
            <button type="button" data-act="clear">تفريغ السلة</button>`;
        updateReady();
    }

    function removeCartItem(idx) {
        const it = cart()[idx];
        // v4.16: a line of the ICU package belongs to its siblings (same period) — offer to remove the whole package
        if (it && it._icu && cart().filter(x => x._icu === it._icu).length > 1
            && confirm('هذا البند من حزمة الرعاية المركزة.\nموافق = حذف الحزمة كلها (الإقامة + الإشراف + التمريض + الأجهزة)\nإلغاء = حذف هذا البند فقط')) {
            window.cartItems = cart().filter(x => x._icu !== it._icu);
            renderCartTable();
            return;
        }
        cart().splice(idx, 1);
        renderCartTable();
    }

    function updateLine(idx, patch) {
        const it = cart()[idx]; if (!it) return;
        if (patch.quantity !== undefined) {
            if (it.stay_from) { U.toast('كمية بند الإقامة تُحسب من الفترة — احذف البند وأضفه بفترة جديدة', 'info'); renderCartTable(); return; }
            const q = parseInt(patch.quantity, 10); if (q > 0) it.quantity = q;
        }
        if (patch.unit_price !== undefined) { const p = round2(patch.unit_price); if (p > 0) it.unit_price = p; else U.toast('السعر يجب أن يكون أكبر من صفر', 'error'); }
        it.total = round2(it.quantity * it.unit_price);
        renderCartTable();
    }

    // ══ v4.16 · ICU BILL ═════════════════════════════════════════════════════════════════════════════════════════════
    // The ICU bill used to be typed as lump values in icu-bill.js. Here the part that is ALWAYS the same is generated from ONE period:
    //   الإقامة + الخدمة التمريضية + رعاية الأخصائي (الإشراف الطبي)  → three catalogue lines, SAME from–to, SAME day count (to − from; same day = 1 day),
    //   + optional daily devices (monitor, pump, ventilator …) that may use a shorter period of their own, + once-only items (CVP, defibrillator).
    // Everything else (medications, consumables, labs, pathology, scans, blood, O.R. …) is NOT a lump value any more: it is entered item by item
    // (search / bundles / «صنف آخر»), or saved as a separate bill.
    // The claim (hi-claims.js) reads the saved purchases rows only — no new table and no new column.
    const ICU_CORE = [
        { role: 'stay',       label: 'الإقامة بالرعاية المركزة',                         id: 5623, exp: 390, re: /الرعاية المركزة[\s\S]*[اإ]قام/ },
        { role: 'nursing',    label: 'الخدمة التمريضية بالرعاية المركزة',                id: 5624, exp: 80, re: /الرعاية المركزة[\s\S]*خدمة تمريضية/ },
        { role: 'specialist', label: 'رعاية الأخصائي / الإشراف الطبي بالرعاية المركزة',  id: 5625, exp: 50, re: /الرعاية المركزة[\s\S]*رعاية أخصائي/ }
    ];
    const ICU_ADDONS = [
        { key: 'monitor',  label: 'المونيتور',                      id: 5626, re: /المونيتور يوميا/,                                 per: 'day' },
        { key: 'pump',     label: 'مضخة محاليل / سرنجة',            id: 5633, re: /مضخة محاليل أو سرنجة/,                           per: 'day' },
        { key: 'vent',     label: 'جهاز التنفس الصناعي',            id: 5630, re: /^جهاز التنفس الصناعي يوميا/,                      per: 'day' },
        { key: 'ventO2',   label: 'أكسجين التنفس الصناعي',          id: 5637, re: /الاكسجين المستخدم عن طريق جهاز التنفس/,          per: 'day' },
        { key: 'o2',       label: 'أكسجين وحدات الرعاية',           id: 5617, exp: 80, re: /استخدام الأكسجين بوحدات الرعاية/,                per: 'day' },
        { key: 'mattress', label: 'مرتبة هوائية',                   id: 6389, re: /مرتبة هوائية/,                                    per: 'day' },
        { key: 'cvp',      label: 'تركيب قسطرة وريدية CVP',         id: 5629, re: /قسطرة وريدية C V P بالرعاية المركزة/,             per: 'count' },
        { key: 'shock',    label: 'جهاز صدمات كهربائية للقلب',      id: 5631, re: /جهاز صدمات كهربائية للقلب/,                       per: 'count' }
    ];
    function icuResolve(sp) {
        const cat = window.allServiceItemsForSearch || [];
        const byId = cat.find(i => String(i.id) === String(sp.id));
        if (byId && sp.re.test(clean(byId.item_name))) return byId;
        return cat.find(i => String(i.type_id) === '41' && sp.re.test(clean(i.item_name))) || null;    // the catalogue was re-numbered → find it by name
    }
    function injectIcuStyles() {
        if ($('hiIcuStyle')) return;
        const st = document.createElement('style'); st.id = 'hiIcuStyle';
        st.textContent = `
        #hiIcuBox{grid-column:1/-1;width:100%;margin:8px 0}
        #hiIcuBox .icu-w{border:1px solid #fecdd3;background:linear-gradient(180deg,#fff1f2,#fff);border-radius:14px;padding:10px 14px;font-size:12.5px;line-height:1.7}
        #hiIcuBox .icu-t{font-weight:800;color:#9f1239}
        #hiIcuBox .icu-t button,#hiIcuBox .icu-btn{border:1.5px solid #fb7185;background:#fff;color:#9f1239;border-radius:10px;padding:6px 12px;font-weight:800;cursor:pointer}
        #hiIcuBox .icu-btn.go{background:#e11d48;color:#fff;border-color:#e11d48}
        #hiIcuBox .icu-btn:disabled{opacity:.45;cursor:not-allowed}
        #hiIcuBox .icu-g{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0}
        #hiIcuBox label{display:block;font-weight:700;color:#475569}
        #hiIcuBox input[type=date],#hiIcuBox input[type=number]{border:1.5px solid #e2e8f0;border-radius:8px;padding:5px 8px;background:#fff}
        #hiIcuBox .icu-chk{display:inline-flex;align-items:center;gap:6px;margin:2px 0}
        #hiIcuBox .icu-ads{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:6px;margin-top:6px}
        #hiIcuBox .icu-ad{border:1px solid #e2e8f0;border-radius:10px;padding:6px 10px;background:#fff}
        #hiIcuBox .icu-miss{opacity:.5}
        #hiIcuBox .icu-pr{color:#64748b;font-weight:600;font-size:11.5px}
        #hiIcuBox .icu-sub{margin-top:4px;padding-top:4px;border-top:1px dashed #e2e8f0}
        #hiIcuBox table{width:100%;border-collapse:collapse;margin-top:8px;background:#fff}
        #hiIcuBox th,#hiIcuBox td{border:1px solid #e2e8f0;padding:4px 8px;text-align:center}
        #hiIcuBox th{background:#f8fafc}
        #hiIcuBox .icu-warn{color:#b45309;font-weight:700;margin-top:6px}
        #hiIcuBox .icu-note{color:#64748b;font-size:11.5px;margin-top:6px}`;
        document.head.appendChild(st);
    }

    function icuBox() {
        let box = $('hiIcuBox');
        if (box && box.isConnected) return box;
        const ref = $('hiTypeBar') || $('hiSearchWrap') || $('serviceItemSearchInput');
        if (!ref || !ref.parentNode) return null;
        injectIcuStyles();
        box = document.createElement('div'); box.id = 'hiIcuBox'; box.dir = 'rtl';
        ref.parentNode.insertBefore(box, ref);
        try { if (/flex/.test(getComputedStyle(ref.parentNode).display)) ref.parentNode.style.flexWrap = 'wrap'; } catch (_) {}
        box.addEventListener('click', ev => {
            const a = ev.target && ev.target.closest && ev.target.closest('[data-icu]'); if (!a) return;
            ev.stopPropagation();
            if (a.dataset.icu === 'toggle') { _icu.open = !_icu.open; renderIcuBox(); }
            else if (a.dataset.icu === 'add') icuAddToCart();
        });
        const onField = ev => {
            const t = ev.target; if (!t || !t.dataset || !t.dataset.icuF) return;
            const f = t.dataset.icuF, k = t.dataset.k;
            if (f === 'from') _icu.from = t.value;
            else if (f === 'to') _icu.to = t.value;
            else if (k) {
                const st = _icu.add[k] = _icu.add[k] || { on: false, own: false, from: '', to: '', qty: 1 };
                if (f === 'on') st.on = !!t.checked;
                else if (f === 'own') {
                    st.own = !!t.checked;
                    if (st.own && !st.from) {                                  // a different period starts from the stay period
                        st.from = _icu.from; st.to = _icu.to;
                        const a = box.querySelector(`[data-icu-f="afrom"][data-k="${k}"]`), b = box.querySelector(`[data-icu-f="ato"][data-k="${k}"]`);
                        if (a) a.value = st.from; if (b) b.value = st.to;
                    }
                }
                else if (f === 'afrom') st.from = t.value;
                else if (f === 'ato') st.to = t.value;
                else if (f === 'qty') st.qty = t.value;
            }
            icuSyncVisibility(); icuRefreshSum();
        };
        box.addEventListener('input', onField);
        box.addEventListener('change', onField);
        box.addEventListener('keydown', ev => { ev.stopPropagation(); });        // typing here must never trigger the page shortcuts
        return box;
    }
    function icuSyncVisibility() {
        const box = $('hiIcuBox'); if (!box) return;
        ICU_ADDONS.forEach(sp => {
            const st = _icu.add[sp.key] || {};
            const sub = box.querySelector(`[data-sub="${sp.key}"]`), own = box.querySelector(`[data-own="${sp.key}"]`);
            if (sub) sub.style.display = st.on ? '' : 'none';
            if (own) own.style.display = (st.on && st.own) ? '' : 'none';
        });
    }

    function renderIcuBox() {
        const box = icuBox(); if (!box) return;
        const e = U.escapeHtml;
        if (!_icu.open) {
            box.innerHTML = `<div class="icu-w"><div class="icu-t"><button type="button" data-icu="toggle">🏥 فاتورة عناية مركزة — إدخال سريع</button>
                <span class="icu-pr"> الإقامة + الإشراف الطبي + الرعاية التمريضية تُضاف معًا من فترة واحدة، والباقي صنفًا صنفًا</span></div></div>`;
            return;
        }
        if (!_icu.from && _lastStay) { _icu.from = _lastStay.from; _icu.to = _lastStay.to; }
        const row = sp => {
            const c = icuResolve(sp), st = _icu.add[sp.key] || {};
            const pr = c ? (c._price > 0 ? money2(c._price, 2) + ' ج.م ' + (sp.per === 'day' ? '/ يوم' : '/ مرة') : 'بدون سعر') : 'غير موجود في قائمة الخدمات';
            const sub = sp.per === 'count'
                ? `<label>العدد <input type="number" min="1" step="1" value="${e(st.qty || 1)}" data-icu-f="qty" data-k="${sp.key}" style="width:70px"></label>`
                : `<label class="icu-chk"><input type="checkbox" data-icu-f="own" data-k="${sp.key}" ${st.own ? 'checked' : ''}> فترة مختلفة عن الإقامة</label>
                   <span data-own="${sp.key}" style="display:${st.on && st.own ? '' : 'none'}">من <input type="date" data-icu-f="afrom" data-k="${sp.key}" value="${e(st.from || '')}"> إلى <input type="date" data-icu-f="ato" data-k="${sp.key}" value="${e(st.to || '')}"></span>`;
            return `<div class="icu-ad${c ? '' : ' icu-miss'}">
                <label class="icu-chk"><input type="checkbox" data-icu-f="on" data-k="${sp.key}" ${st.on ? 'checked' : ''} ${c ? '' : 'disabled'}> ${e(sp.label)} <span class="icu-pr">${pr}</span></label>
                <div class="icu-sub" data-sub="${sp.key}" style="display:${st.on ? '' : 'none'}">${sub}</div></div>`;
        };
        box.innerHTML = `<div class="icu-w">
            <div class="icu-t"><button type="button" data-icu="toggle">🏥 فاتورة عناية مركزة — إدخال سريع ▲</button></div>
            <div class="icu-g">
                <div><label>تاريخ دخول الرعاية المركزة</label><input type="date" data-icu-f="from" value="${e(_icu.from)}"></div>
                <div><label>تاريخ الخروج / نهاية الفترة</label><input type="date" data-icu-f="to" value="${e(_icu.to)}"></div>
            </div>
            <div class="icu-note">القاعدة نفسها لفاتورة العناية المركزة: عدد الأيام = تاريخ الخروج − تاريخ الدخول، واليوم الواحد يُحتسب يومًا. الإقامة والإشراف الطبي والتمريض تأخذ نفس الأيام دائمًا.</div>
            <div style="margin-top:8px;font-weight:800;color:#334155">أجهزة وخدمات يومية / مرات (اختيارية)</div>
            <div class="icu-ads">${ICU_ADDONS.map(row).join('')}</div>
            <div id="hiIcuSum"></div>
            <div style="margin-top:8px"><button type="button" class="icu-btn go" id="hiIcuAdd" data-icu="add">➕ إضافة الحزمة إلى السلة</button>
                <span class="icu-note"> ثم أضف الأدوية والمستلزمات والتحاليل والأشعة والدم وغيرها صنفًا صنفًا بالبحث المعتاد.</span></div>
        </div>`;
        icuSyncVisibility(); icuRefreshSum();
    }

    // the lines the panel would add (or the reason it cannot)
    function icuLines() {
        const catalog = window.allServiceItemsForSearch || [];
        if (!catalog.length) return { error: 'قائمة الخدمات لم تُحمَّل بعد — انتظر لحظة ثم أعد المحاولة' };
        if (!ISO_RE.test(_icu.from) || !ISO_RE.test(_icu.to)) return { error: 'حدد تاريخ دخول الرعاية المركزة وتاريخ الخروج' };
        if (_icu.to < _icu.from) return { error: 'تاريخ الخروج قبل تاريخ الدخول' };
        const days = stayDays(_icu.from, _icu.to);
        const lines = [], missing = [], priceWarn = [];
        ICU_CORE.forEach(sp => {
            const c = icuResolve(sp); if (!c) { missing.push(sp.label); return; }
            if (sp.exp && c._price !== sp.exp) priceWarn.push(`${sp.label}: القائمة ${c._price} ≠ المعتمد ${sp.exp}`);
            lines.push({ cat: c, label: sp.label, qty: days, price: c._price, from: _icu.from, to: _icu.to, core: true });
        });
        let err = '';
        ICU_ADDONS.forEach(sp => {
            const st = _icu.add[sp.key]; if (!st || !st.on) return;
            const c = icuResolve(sp); if (!c) { missing.push(sp.label); return; }
            if (sp.per === 'count') { lines.push({ cat: c, label: sp.label, qty: Math.max(1, parseInt(st.qty, 10) || 1), price: c._price, from: null, to: null }); return; }
            let f = _icu.from, t = _icu.to;
            if (st.own) {
                f = st.from; t = st.to;
                if (!ISO_RE.test(f) || !ISO_RE.test(t) || t < f) { err = err || `فترة «${sp.label}» غير صحيحة`; return; }
            }
            if (sp.exp && c._price !== sp.exp) priceWarn.push(`${sp.label}: القائمة ${c._price} ≠ المعتمد ${sp.exp}`);
            lines.push({ cat: c, label: sp.label, qty: stayDays(f, t), price: c._price, from: f, to: t, outside: f < _icu.from || t > _icu.to });
        });
        if (err) return { error: err };
        return { days, lines, missing, priceWarn };
    }
    function icuRefreshSum() {
        const el = $('hiIcuSum'), btn = $('hiIcuAdd'); if (!el) return;
        const e = U.escapeHtml, r = icuLines();
        if (r.error) { el.innerHTML = `<div class="icu-warn">${e(r.error)}</div>`; if (btn) btn.disabled = true; return; }
        let total = 0;
        const body = r.lines.map(l => {
            const t = round2(l.qty * (l.price || 0)); total += t;
            return `<tr><td style="text-align:right">${e(l.label)}${l.outside ? ' <span class="icu-warn">⚠ خارج فترة الإقامة</span>' : ''}</td><td>${l.qty} ${l.from ? 'يوم' : 'مرة'}${l.from && (l.from !== _icu.from || l.to !== _icu.to) ? `<div class="icu-pr">${e(l.from)} ← ${e(l.to)}</div>` : ''}</td><td>${l.price > 0 ? money2(l.price, 2) : '—'}</td><td>${money2(t, 2)}</td></tr>`;
        }).join('');
        const noPrice = r.lines.filter(l => !(l.price > 0));
        el.innerHTML = `<table><thead><tr><th>البند</th><th>الأيام / العدد</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead><tbody>${body}
            <tr style="font-weight:800;background:#f8fafc"><td colspan="3" style="text-align:left">إجمالي الحزمة (${r.days} يوم)</td><td>${money2(total, 2)}</td></tr></tbody></table>`
            + (r.missing.length ? `<div class="icu-warn">⚠ غير موجود في قائمة الخدمات: ${r.missing.map(e).join('، ')}</div>` : '')
            + (r.priceWarn.length ? `<div class="icu-warn">⚠ سعر مختلف عن المعتمد (إشراف طبي 50 · تمريض 80 · أكسجين 80 · إقامة 390): ${r.priceWarn.map(e).join('، ')}</div>` : '')
            + (noPrice.length ? `<div class="icu-warn">⚠ بدون سعر في القائمة: ${noPrice.map(l => e(l.label)).join('، ')}</div>` : '');
        if (btn) btn.disabled = !!(r.missing.length || noPrice.length);
    }
    async function icuAddToCart() {
        try { await ensureCatalog(); } catch (_) { /* surfaced by icuLines */ }
        const r = icuLines();
        if (r.error) { U.toast(r.error, 'error'); return; }
        if (r.missing.length || r.lines.some(l => !(l.price > 0))) { U.toast('بعض بنود الحزمة بلا سعر أو غير موجودة في القائمة — راجع الجدول', 'error'); return; }
        const items = cart();
        // the same period twice would double-bill the whole stay
        const dup = items.some(i => i._icu && i.stay_from && i.stay_from < _icu.to && _icu.from < i.stay_to);
        if (dup && !confirm('في السلة حزمة عناية مركزة بفترة متداخلة مع هذه الفترة. إضافة حزمة أخرى ستكرر الإقامة. هل تريد المتابعة؟')) return;
        const pk = 'icu' + Date.now().toString(36);
        r.lines.forEach(l => items.push({
            service_item_id: l.cat.id, item_name: clean(l.cat.item_name), quantity: l.qty, unit_price: l.price, total: round2(l.qty * l.price),
            list_price: l.cat._price > 0 ? l.cat._price : null, type_name: l.cat._type ? catUI(l.cat._type).label : '',
            custom_item_name: null, custom_type_id: null, stay_from: l.from || null, stay_to: l.to || null, _icu: pk
        }));
        _lastStay = { from: _icu.from, to: _icu.to };
        _icu.add = {}; _icu.open = false;
        renderIcuBox(); renderCartTable();
        U.toast(`تمت إضافة حزمة الرعاية المركزة: ${r.days} يوم — أكمل الأدوية والمستلزمات والتحاليل والأشعة صنفًا صنفًا`, 'success');
        const sid = $('serviceItemSearchInput'); if (sid) sid.focus();
    }

    // ── Inpatient / ward residence quick entry (editable daily rates) ──
    function wardTypeId() {
        const hit = Object.keys(_typeNames).find(id => /رسوم\s*اقامه|إقامة داخلية|الرعاية المركزة والحضانات/i.test(_typeNames[id] || ''));
        return hit || '41';
    }
    function wardBox() {
        let box = $('hiWardBox'); if (box && box.isConnected) return box;
        const ref = $('hiIcuBox'); if (!ref || !ref.parentNode) return null;
        box = document.createElement('div'); box.id = 'hiWardBox'; box.dir = 'rtl'; box.style.cssText = 'grid-column:1/-1;width:100%;margin:8px 0';
        ref.parentNode.insertBefore(box, ref.nextSibling);
        box.addEventListener('click', ev => { const b=ev.target.closest('[data-ward]'); if(!b)return; ev.stopPropagation(); if(b.dataset.ward==='toggle'){_ward.open=!_ward.open;renderWardBox();} else if(b.dataset.ward==='add') wardAddToCart(); else if(b.dataset.ward==='extra') wardAddExtra(); });
        const update=ev=>{const t=ev.target;if(!t.dataset.wardf)return;if(t.dataset.wardf==='from')_ward.from=t.value;else if(t.dataset.wardf==='to')_ward.to=t.value;else if(t.dataset.wardf==='xname'||t.dataset.wardf==='xprice')return;else _ward.prices[Number(t.dataset.i)]=t.value;};   // v4.21: NO re-render here — rebuilding the box on every date change replaced the input while typing (day «24» became «02»)
        box.addEventListener('change',update); box.addEventListener('input',ev=>{{const w=ev.target.dataset.wardf; if(w==='price')_ward.prices[Number(ev.target.dataset.i)]=ev.target.value; else if(w==='xname')_ward.xName=ev.target.value; else if(w==='xprice')_ward.xPrice=ev.target.value;}});
        return box;
    }
    function renderWardBox() {
        const box=wardBox(); if(!box)return;
        const e=U.escapeHtml;
        if(!_ward.open){box.innerHTML='<div style="border:1px solid #93c5fd;background:#eff6ff;border-radius:12px;padding:8px 12px;font-size:12px"><button type="button" data-ward="toggle" style="font-weight:800;color:#1d4ed8">🛏️ إقامة داخلية — إدخال سريع</button><span style="margin-right:8px;color:#475569">الإقامة والإشراف والتمريض تُسجل لكل يوم مع إمكانية تعديل كل سعر</span></div>';return;}
        const labs=['إقامة مريض - القسم الداخلي','إشراف طبي - إقامة داخلية','خدمة تمريضية - إقامة داخلية'], defs=[80,50,80];
        box.innerHTML=`<div style="border:1px solid #93c5fd;background:#eff6ff;border-radius:12px;padding:10px 14px;font-size:12px;line-height:1.7"><div style="font-weight:800;color:#1d4ed8"><button type="button" data-ward="toggle">🛏️ إقامة داخلية — إدخال سريع ▲</button></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0"><label>تاريخ الدخول <input type="date" data-wardf="from" value="${e(_ward.from)}"></label><label>تاريخ الخروج / نهاية الإقامة <input type="date" data-wardf="to" value="${e(_ward.to)}"></label></div>
        <div style="color:#475569">الأيام = تاريخ الخروج − تاريخ الدخول، واليوم الواحد يُحتسب يومًا. الأسعار بالجنيه لكل يوم.</div>
        ${labs.map((x,i)=>`<label style="display:inline-flex;align-items:center;gap:6px;margin:6px 14px 6px 0">${x} <input type="number" min="0.01" step="0.01" data-wardf="price" data-i="${i}" value="${e(_ward.prices[i] ?? defs[i])}" style="width:95px"> ج.م/يوم</label>`).join('')}
        <div><button type="button" data-ward="add" style="background:#2563eb;color:white;border:0;border-radius:8px;padding:7px 12px;font-weight:700">➕ إضافة بنود الإقامة إلى السلة</button></div>
        <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #93c5fd"><b>خدمة أخرى تُحسب على مدة الإقامة</b> (الكمية = عدد الأيام، والسعر تُدخله أنت لكل بند):<br>
        <input type="text" data-wardf="xname" value="${e(_ward.xName||'')}" placeholder="اسم الخدمة" style="width:220px;margin:4px 0 0 6px"> <input type="number" min="0.01" step="0.01" data-wardf="xprice" value="${e(_ward.xPrice||'')}" placeholder="السعر/يوم" style="width:95px"> ج.م/يوم
        <button type="button" data-ward="extra" style="background:#0f766e;color:white;border:0;border-radius:8px;padding:5px 10px;font-weight:700;margin-right:6px">➕ إضافة الخدمة</button></div>
        <div style="color:#475569;margin-top:6px">الأدوية والتحاليل والأشعة والمستلزمات داخل فترة الإقامة تُدخل كصرف عادي بتاريخ يقع ضمن فترة الإقامة — تُعتبر تلقائيًا «داخلي» في المطالبة والتقرير الطبي، وما قبلها أو بعدها يُعامل كعيادة خارجية.</div></div>`;
    }
    function wardAddExtra() {
        const name=String(_ward.xName||'').trim(), price=round2(_ward.xPrice);
        if(!ISO_RE.test(_ward.from)||!ISO_RE.test(_ward.to)||_ward.to<_ward.from){U.toast('حدد فترة إقامة صحيحة', 'error');return;}
        if(!name){U.toast('اكتب اسم الخدمة','error');return;} if(!(price>0)){U.toast('أدخل سعرًا أكبر من صفر','error');return;}
        const typeId=wardTypeId(), typeName=_typeNames[typeId]||'رسوم اقامه', days=stayDays(_ward.from,_ward.to);
        if(!days){U.toast('فترة الإقامة غير صحيحة','error');return;}
        cart().push({service_item_id:null,item_name:name,custom_item_name:name,custom_type_id:Number(typeId),quantity:days,unit_price:price,total:round2(days*price),list_price:null,type_name:catUI(typeName).label,stay_from:_ward.from,stay_to:_ward.to,_ward:true});
        _ward.xName='';_ward.xPrice='';_lastStay={from:_ward.from,to:_ward.to};renderWardBox();renderCartTable();U.toast(`تمت إضافة «${name}» لمدة ${days} يوم`,'success');
    }
    async function wardAddToCart() {
        if(!ISO_RE.test(_ward.from)||!ISO_RE.test(_ward.to)||_ward.to<_ward.from){U.toast('حدد فترة إقامة صحيحة', 'error');return;}
        const typeId=wardTypeId(), typeName=_typeNames[typeId]||'رسوم اقامه', days=stayDays(_ward.from,_ward.to);
        if(!days){U.toast('فترة الإقامة غير صحيحة','error');return;}
        const labels=['إقامة مريض - القسم الداخلي','إشراف طبي - إقامة داخلية','خدمة تمريضية - إقامة داخلية'];
        const items=cart();
        if(_ward.prices.some(v=>!(round2(v)>0))){U.toast('أدخل سعرًا أكبر من صفر لكل خدمة إقامة', 'error');return;}
        labels.forEach((name,i)=>{const price=round2(_ward.prices[i]); items.push({service_item_id:null,item_name:name,custom_item_name:name,custom_type_id:Number(typeId),quantity:days,unit_price:price,total:round2(days*price),list_price:null,type_name:catUI(typeName).label,stay_from:_ward.from,stay_to:_ward.to,_ward:true});});
        _lastStay={from:_ward.from,to:_ward.to};renderCartTable();U.toast(`تمت إضافة بنود الإقامة الداخلية: ${days} يوم`, 'success');
    }

    // ── before the first save of a dispensing: overlapping stay periods ──
    async function icuPreSaveChecks(approvalId, items) {
        const sk = i => i.service_item_id ? String(i.service_item_id) : 'n:' + String(i.custom_item_name || i.item_name || '');
        const stays = items.filter(i => (i.service_item_id || i.custom_item_name) && i.stay_from && i.stay_to);
        const overlap = (a, b) => (a.stay_from < b.stay_to && b.stay_from < a.stay_to) || (a.stay_from === b.stay_from && a.stay_to === b.stay_to);
        if (stays.length) {
            const clash = [];
            for (let i = 0; i < stays.length; i++) for (let j = i + 1; j < stays.length; j++)
                if (sk(stays[i]) === sk(stays[j]) && overlap(stays[i], stays[j])) clash.push(`${stays[i].item_name}: ${stays[i].stay_from} ← ${stays[i].stay_to} (مكرر داخل السلة)`);
            try {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=service_item_id,custom_item_name,stay_from,stay_to&approval_id=eq.${approvalId}&stay_from=not.is.null&limit=2000`, { headers: window.getHeaders() });
                (r.data || []).forEach(o => stays.forEach(n => {
                    if ((o.service_item_id ? String(o.service_item_id) : 'n:' + String(o.custom_item_name || '')) === sk(n) && o.stay_from && o.stay_to && overlap(o, n)) clash.push(`${n.item_name}: ${n.stay_from} ← ${n.stay_to} (مسجل سابقًا ${o.stay_from} ← ${o.stay_to})`);
                }));
            } catch (e) { console.warn('stay overlap check skipped', e); }          // column missing / network → the check is advisory, never blocks the save
            if (clash.length && !confirm('⚠ فترات إقامة متداخلة لنفس الخدمة على هذه الموافقة — الحفظ سيكرر الفوترة:\n\n• ' + clash.slice(0, 8).join('\n• ') + '\n\nهل تريد الحفظ رغم ذلك؟')) return false;
        }
        return true;
    }

    // ══ v4.7 · BUNDLES — one click puts every item of a saved bundle into the cart; nothing is saved until «حفظ» ══
    // Tables: hi_bundles (id,name,note,is_active,sort_order) · hi_bundle_items (bundle_id,service_item_id,quantity,sort_order) — written by «تكوين الحِزم من فاتورة».
    // Price of every line = the CURRENT catalogue price (same rule as a manually added item); quantity = the bundle quantity. All of it stays editable in the cart.
    async function loadBundles(force) {
        if (_bundles && !force) return _bundles;
        const H = { headers: window.getHeaders() };
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/hi_bundles?select=id,name,note,sort_order&is_active=eq.true&order=sort_order.asc,id.asc&limit=1000`, H);
            const bs = r.data || [];
            const items = [];
            for (let i = 0; i < bs.length; i += 25) {                      // v4.8: 25 bundles per request + paging → never truncated at 1000 rows
                const ids = bs.slice(i, i + 25).map(b => U.intId(b.id)).filter(x => x !== null);
                if (!ids.length) continue;
                for (let off = 0; ; off += 1000) {
                    const ri = await axios.get(`${SUPABASE_URL}/rest/v1/hi_bundle_items?select=bundle_id,service_item_id,quantity,sort_order&bundle_id=in.(${ids.join(',')})&order=bundle_id.asc,sort_order.asc,service_item_id.asc&limit=1000&offset=${off}`, H);
                    const d = ri.data || []; items.push(...d);
                    if (d.length < 1000) break;
                }
            }
            const by = {}; items.forEach(it => { (by[String(it.bundle_id)] = by[String(it.bundle_id)] || []).push(it); });
            _bundles = bs.map(b => ({ id: b.id, name: clean(b.name), note: b.note || '', items: by[String(b.id)] || [] })).filter(b => b.items.length);
            _bundleErr = false;
        } catch (e) { console.warn('bundles: could not be loaded', e); _bundles = []; _bundleErr = true; }
        return _bundles;
    }

    function bundleBox() {
        let box = $('hiBundleBox');
        if (box && box.isConnected) return box;
        const ref = $('hiTypeBar') || $('hiSearchWrap') || $('serviceItemSearchInput');
        if (!ref || !ref.parentNode) return null;
        box = document.createElement('div'); box.id = 'hiBundleBox'; box.dir = 'rtl';
        ref.parentNode.insertBefore(box, ref);
        // the bundles box gets its own full-width row (if the parent is a flex row it wraps instead of squeezing the box next to the guide)
        try { if (/flex/.test(getComputedStyle(ref.parentNode).display)) ref.parentNode.style.flexWrap = 'wrap'; } catch (_) {}
        if (ref.id === 'hiTypeBar') { ref.style.flex = '1 1 100%'; ref.style.minWidth = '0'; }
        // live filter of the bundle cards (only shown when there are many bundles)
        box.addEventListener('input', ev => {
            const t = ev.target; if (!t || !t.classList || !t.classList.contains('pe-bd-find')) return;
            const q = clean(t.value).toLowerCase(); let shown = 0;
            box.querySelectorAll('.pe-bd-btn').forEach(btn => { const ok = !q || (btn.dataset.nm || '').includes(q); btn.style.display = ok ? '' : 'none'; if (ok) shown++; });
            const none = box.querySelector('.pe-bd-none'); if (none) none.style.display = shown ? 'none' : '';
        });
        box.addEventListener('keydown', ev => { if (ev.target && ev.target.classList && ev.target.classList.contains('pe-bd-find')) ev.stopPropagation(); });
        return box;
    }
    function renderBundleBox() {
        const box = bundleBox(); if (!box) return;
        const list = _bundles || [];
        if (!list.length) { box.innerHTML = ''; return; }
        const e = U.escapeHtml;
        box.innerHTML = `<div class="pe-bd">
            <div class="pe-bd-top">
                <div class="pe-bd-title">🧩 الحِزم الجاهزة <span class="pe-bd-count">${list.length}</span></div>
                <div class="pe-bd-sub">اضغط على حزمة لإضافة كل أصنافها للسلة دفعة واحدة — ثم راجع الكميات والأسعار قبل الحفظ</div>
                <div class="pe-bd-tools">${list.length > 8 ? '<input type="search" class="pe-bd-find" placeholder="🔎 ابحث في الحِزم…" autocomplete="off">' : ''}
                    <button type="button" data-act="reloadbundles" title="تحديث قائمة الحِزم">↻ تحديث</button></div>
            </div>
            <div class="pe-bd-list">${list.map(b => `<button type="button" class="pe-bd-btn" data-act="addbundle" data-bid="${e(b.id)}" data-nm="${e(String(b.name).toLowerCase())}" title="${e(b.note || b.name)}"><span class="pe-bd-plus">+</span><span class="pe-bd-nm">${e(b.name)}</span><small>${b.items.length} صنف</small></button>`).join('')}<div class="pe-bd-none" style="display:none">لا توجد حزمة بهذا الاسم</div></div>
        </div>`;
    }

    async function addBundleToCart(bid) {
        if (_bundleBusy) return;
        const b = (_bundles || []).find(x => String(x.id) === String(bid)); if (!b) return;
        if (_bundleNames.includes(b.name) && !confirm(`الحزمة «${b.name}» أُضيفت من قبل في هذه الفاتورة. إضافتها مرة أخرى ستزيد الكميات. هل تريد المتابعة؟`)) return;
        _bundleBusy = true;
        document.querySelectorAll('.pe-bd-btn').forEach(x => { x.disabled = true; });
        try {
            await ensureCatalog();
            const catById = {}; (window.allServiceItemsForSearch || []).forEach(i => { catById[String(i.id)] = i; });
            const items = cart();
            let added = 0; const missing = [], noPrice = [];
            b.items.forEach(bi => {
                const cat = catById[String(bi.service_item_id)];
                const qty = pnum(bi.quantity);
                if (!cat) { missing.push('#' + bi.service_item_id); return; }
                if (!(qty > 0)) return;
                const price = round2(cat._price > 0 ? cat._price : 0);
                if (!(price > 0)) noPrice.push(clean(cat.item_name));
                const same = items.find(i => i.service_item_id === cat.id && !i.stay_from && round2(i.unit_price) === price);
                if (same) { same.quantity += qty; same.total = round2(same.quantity * same.unit_price); if (!same._bundle) same._bundle = b.name; }
                else items.push({
                    service_item_id: cat.id, item_name: clean(cat.item_name), quantity: qty, unit_price: price, total: round2(qty * price),
                    list_price: cat._price > 0 ? cat._price : null, type_name: cat._type ? catUI(cat._type).label : '',
                    custom_item_name: null, custom_type_id: null, stay_from: null, stay_to: null, _bundle: b.name
                });
                added++;
            });
            if (!added) { U.toast('تعذر إضافة الحزمة: أصنافها غير موجودة في قائمة الخدمات الحالية', 'error'); return; }
            if (!_bundleNames.includes(b.name)) _bundleNames.push(b.name);
            _bundleAck = false;
            renderCartTable();
            let msg = `تمت إضافة الحزمة «${b.name}» (${added} صنف) — راجع الكميات والأسعار قبل الحفظ`;
            if (missing.length) msg += ` · تعذر إضافة ${missing.length} صنف غير موجود في القائمة`;
            if (noPrice.length) msg += ` · ${noPrice.length} صنف بدون سعر: أدخل السعر`;
            U.toast(msg, missing.length || noPrice.length ? 'warning' : 'success');
            const w = $('hiBundleWarn'); if (w && w.scrollIntoView) w.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (e) { console.error('add bundle error', e); U.toast('تعذر إضافة الحزمة: ' + U.errMsg(e), 'error'); }
        finally { _bundleBusy = false; document.querySelectorAll('.pe-bd-btn').forEach(x => { x.disabled = false; }); }
    }

    // persistent warning above the cart while a bundle was added and not yet confirmed
    function renderBundleWarning() {
        let el = $('hiBundleWarn');
        if (!_bundleNames.length || _bundleAck) { if (el) el.remove(); return; }
        if (!el) {
            const body = $('cartItemsBody'); const table = body && body.closest('table'); if (!table) return;
            el = document.createElement('div'); el.id = 'hiBundleWarn'; el.dir = 'rtl';
            table.parentNode.insertBefore(el, table);
        }
        const names = _bundleNames.map(n => '«' + U.escapeHtml(n) + '»').join(' · ');
        el.innerHTML = `⚠ تنبيه — تمت إضافة الحزمة ${names} إلى السلة بنقرة واحدة.<br>
            تأكد من <u>الكميات</u> و<u>الأسعار</u> وعدّلها عند الحاجة قبل الحفظ. يمكنك <u>حذف</u> أي بند لا تريد حفظه في هذه الفاتورة (🗑)، ويمكنك أيضاً <u>إضافة أصناف أخرى</u> بشكل عادي من البحث أعلاه — كل ما في السلة يُحفظ في هذه الفاتورة فقط.
            <button type="button" data-act="ackbundle">✓ راجعت الكميات والأسعار</button>`;
    }

    // ── Submit ───────────────────────────────────────────────────────────────
    // ══ v4.17 · REPEAT THE SAME BILL FOR EVERY DAY OF A PERIOD ══
    // Tick «تكرار نفس الصرف يوميًا حتى», type the END month/day (year = year of the start date) → on save the cart is written once for
    // EVERY date from the dispensing date to the end date (inclusive), all in ONE request (all days saved or none).
    const RANGE_MAX_DAYS = 92;
    function addDaysISO(iso, n) { const [y, m, d] = iso.split('-').map(Number); const dt = new Date(Date.UTC(y, m - 1, d + n)); return dt.toISOString().slice(0, 10); }
    function datesBetween(a, b) { const out = []; for (let d = a; d <= b && out.length <= RANGE_MAX_DAYS + 1; d = addDaysISO(d, 1)) out.push(d); return out; }
    function rangeEnd() {                                            // → { on, end } ; end = '' until a real date is typed
        const on = !!($('hiRepOn') && $('hiRepOn').checked && !_edit);
        const start = ($('purchaseDate') && $('purchaseDate').value) || '';
        const m = (($('hiRepM') || {}).value || '').replace(/\D/g, ''), d = (($('hiRepD') || {}).value || '').replace(/\D/g, '');
        const y = /^\d{4}/.test(start) ? start.slice(0, 4) : String(new Date().getFullYear());
        const end = (m.length === 2 && d.length === 2) ? `${y}-${m}-${d}` : '';
        return { on, end: isRealISO(end) ? end : '' };
    }
    function rangeSync() {
        const box = $('hiRepBox'); if (!box) return;
        const on = $('hiRepOn').checked && !_edit;
        $('hiRepOn').disabled = !!_edit;
        $('hiRepFields').style.display = on ? 'inline-flex' : 'none';
        const info = $('hiRepInfo'), r = rangeEnd(), start = ($('purchaseDate') || {}).value || '', n = cart().length;
        let t = '', bad = false;
        if (_edit) t = 'غير متاح أثناء تعديل صرف سابق';
        else if (on) {
            if (!r.end) { t = 'اكتب الشهر واليوم الأخيرين'; bad = true; }
            else if (!isRealISO(start)) { t = 'أكمل تاريخ بداية الصرف أولاً'; bad = true; }
            else if (r.end < start) { t = 'تاريخ النهاية قبل تاريخ البداية'; bad = true; }
            else {
                const days = datesBetween(start, r.end).length;
                if (days > RANGE_MAX_DAYS) { t = `الحد الأقصى ${RANGE_MAX_DAYS} يومًا`; bad = true; }
                else t = `سيُحفظ ${days} يومًا (${fmtDMY(start)} ← ${fmtDMY(r.end)}) × ${n} بند = ${days * n} سطر`;
            }
        }
        info.textContent = t; info.style.color = bad ? '#dc2626' : '#047857';
    }
    function mountRangeBox() {
        if ($('hiRepBox')) return;
        const anchor = $('hiDateHint') || $('hiDateWrap'); if (!anchor || !anchor.parentNode) return;
        const box = document.createElement('div'); box.id = 'hiRepBox'; box.dir = 'rtl';
        box.style.cssText = 'margin:6px 0;padding:8px 10px;border:1px dashed #94a3b8;border-radius:8px;background:#f8fafc;font-size:13px';
        box.innerHTML = '<label style="font-weight:700;cursor:pointer"><input type="checkbox" id="hiRepOn" style="margin-left:6px">🔁 تكرار نفس الصرف يوميًا حتى تاريخ</label> ' +
            '<span id="hiRepFields" dir="ltr" style="display:none;gap:4px;align-items:center;margin-right:8px">' +
            '<input id="hiRepM" class="hi-seg" inputmode="numeric" maxlength="2" placeholder="MM" autocomplete="off" aria-label="شهر النهاية" style="width:44px;text-align:center">' +
            '<span>-</span><input id="hiRepD" class="hi-seg" inputmode="numeric" maxlength="2" placeholder="DD" autocomplete="off" aria-label="يوم النهاية" style="width:44px;text-align:center"></span>' +
            '<div id="hiRepInfo" style="margin-top:4px;font-weight:700"></div>';
        anchor.parentNode.insertBefore(box, anchor.nextSibling);
        const M = $('hiRepM'), D = $('hiRepD');
        const norm2 = (el, max, next) => {
            let v = el.value.replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, '');
            if (v.length === 1 && +v > (max === 12 ? 1 : 3)) v = '0' + v;
            if (v.length >= 2) { v = v.slice(0, 2); if (+v > max) v = String(max); if (v === '00') v = '01'; if (next) next.focus(); }
            el.value = v; rangeSync();
        };
        M.addEventListener('input', () => norm2(M, 12, D)); D.addEventListener('input', () => norm2(D, 31, null));
        [M, D].forEach(el => el.addEventListener('focus', () => setTimeout(() => { try { el.select(); } catch (_) { /* ignore */ } }, 0)));
        $('hiRepOn').addEventListener('change', () => { rangeSync(); if ($('hiRepOn').checked) M.focus(); updateReady(); });
        document.addEventListener('input', ev => { if (ev.target && ev.target.id === 'purchaseDate') rangeSync(); });
        rangeSync();
    }
    function resetRangeBox() { if (!$('hiRepBox')) return; $('hiRepOn').checked = false; $('hiRepM').value = ''; $('hiRepD').value = ''; rangeSync(); }

    // ═══════════════════════════════════════════════════════════════════════════
    // v4.22 — BILL KIND (tabs) + OUTPATIENT VISIT-FEE CHOICE
    //   The user says WHAT the bill is before saving it, so claims never has to guess:
    //     🩺 عيادة خارجية  → must choose the visit fee: «كشف طبي 40» (oral only) · «كشف طبي 40 + إشراف طبي 75 = 115» (any IV / injectable drug) · «بدون رسم» (only when the bill has no medication)
    //                       an IV drug in a bill chosen as 40 → warning (insisting is allowed and the line is LOCKED so claims never changes it)
    //                       one fee per VISIT: a second bill on the same approval + date never adds a second fee (a missing «إشراف طبي 75» is added when this bill is IV; a second «كشف طبي» is never added)
    //     🛏️ إقامة داخلية / 🏥 رعاية مركزة / 🔪 عمليات → no fee; the bill must carry (or fall inside) a residence period; O.R. also needs an O.R. line
    //   A date inside any residence period of the patient (any of his approvals, discharge day included) is inpatient → no fee.
    //   Claims (hi-claims.js) re-checks every visit with the same rules, so a missed / wrong choice is corrected there.
    // ═══════════════════════════════════════════════════════════════════════════
    let _kind = 'out', _fee = null;                          // _fee: 40 | 75 | 0 (explicit «no fee»: no medication in the bill) | null (not chosen yet)
    const KIND_UI = {
        out:  { l: '🩺 عيادة خارجية',   h: 'صرف عيادة خارجية: اختر رسم الكشف الطبي (40) أو الإشراف الطبي (75) — إلزامي.' },
        ward: { l: '🛏️ إقامة داخلية',   h: 'فاتورة مريض داخلي: أضف فترة الإقامة (من – إلى) من «إقامة داخلية — إدخال سريع». لا يُضاف كشف طبي.' },
        icu:  { l: '🏥 رعاية مركزة',    h: 'فاتورة رعاية مركزة: أضف حزمة الرعاية المركزة بفترتها. لا يُضاف كشف طبي.' },
        or:   { l: '🔪 عمليات (O.R)',   h: 'مريض عمليات: بنود العمليات (رسم فتح الغرفة / أتعاب الجراح والتخدير) + فترة إقامة المريض. لا يُضاف كشف طبي.' }
    };
    const COMPANION_RE = /مرافق|ممرضة خاصة|سرير رضيع/;
    function stayKindOf(name) {
        const n = String(name || '');
        if (COMPANION_RE.test(n)) return null;
        if (/الرعاية المركزة/.test(n) && /[اإ]قام/.test(n)) return 'icu';
        if (/الرعاية المتوسطة/.test(n) && /[اإ]قام/.test(n)) return 'imc';
        if (/حضان/.test(n) && /[اإ]قام/.test(n)) return 'nicu';
        return 'ward';
    }
    const catOf = i => i.service_item_id ? (window.allServiceItemsForSearch || []).find(x => x.id === i.service_item_id) : null;
    const typeNameOf = i => { const c = catOf(i); return c ? String(c._type || '') : (i.custom_type_id ? String(_typeNames[String(i.custom_type_id)] || '') : ''); };
    const isMedLine = i => { const c = catOf(i); return c ? Number(c.type_id) === 1 : /medic|دواء|ادوية|أدوية|صيدل/i.test(typeNameOf(i)); };
    const isOrLine = i => /^o\.?r$/i.test(typeNameOf(i).trim()) || /رسم فتح غرفة العمليات|أتعاب جراح|أتعاب تخدير/.test(String(i.item_name || ''));
    const PAR_NAME_RE = /\b(inj(?:ection)?|amp(?:oule)?s?|vials?|iv|infus(?:ion)?|infu|parenteral|syringe)\b|حقن|وريد|تسريب|امبول|أمبول|فيال|سرنج|محاليل/i;
    // 'par' (IV / injectable) | 'oral' | 'unknown' — the completed catalogue first (administration_route / route_detail), the drug name only when the item has no catalogue route
    function lineRoute(i) {
        const c = catOf(i);
        if (c && (c.administration_route || c.route_detail)) {
            const ar = String(c.administration_route || '').toLowerCase(), rd = String(c.route_detail || '').toLowerCase();
            return (ar === 'parenteral' || /(^|[^a-z])(iv|im|sc)([^a-z]|$)|injectable|infiltration|service fee/.test(rd)) ? 'par' : (ar === 'not applicable' ? 'unknown' : 'oral');
        }
        return PAR_NAME_RE.test(String(i.item_name || '')) ? 'par' : 'unknown';
    }
    const cartStayLines = items => items.filter(i => i.stay_from && i.stay_to && !COMPANION_RE.test(String(i.item_name || '')));
    function kindBox() {
        let box = $('hiKindBox'); if (box && box.isConnected) return box;
        const ref = $('hiIcuBox'); if (!ref || !ref.parentNode) return null;
        box = document.createElement('div'); box.id = 'hiKindBox'; box.dir = 'rtl'; box.style.cssText = 'grid-column:1/-1;width:100%;margin:8px 0';
        ref.parentNode.insertBefore(box, ref);
        box.addEventListener('click', ev => {
            const b = ev.target.closest && ev.target.closest('[data-kind],[data-fee]'); if (!b || b.disabled) return;
            ev.stopPropagation();
            if (b.dataset.kind) { if (_kind !== b.dataset.kind) { _kind = b.dataset.kind; if (_kind !== 'out') _fee = null; } }
            else _fee = Number(b.dataset.fee);
            renderKindBox();
        });
        return box;
    }
    function applyKindVisibility(edit) {
        const icu = $('hiIcuBox'), ward = $('hiWardBox');
        if (icu) icu.style.display = (edit || _kind === 'icu') ? '' : 'none';
        if (ward) ward.style.display = (edit || _kind === 'ward' || _kind === 'or') ? '' : 'none';
    }
    function renderKindBox() {
        const box = kindBox(); if (!box) return;
        if (_edit) { box.style.display = 'none'; applyKindVisibility(true); return; }       // a saved bill keeps its lines; claims re-checks its fee
        box.style.display = '';
        const e = U.escapeHtml, items = cart(), meds = items.filter(isMedLine), iv = meds.filter(i => lineRoute(i) === 'par');
        const tab = k => `<button type="button" data-kind="${k}" style="border:2px solid ${_kind === k ? '#2563eb' : '#cbd5e1'};background:${_kind === k ? '#2563eb' : '#fff'};color:${_kind === k ? '#fff' : '#334155'};border-radius:10px;padding:6px 14px;font-weight:800;cursor:pointer">${KIND_UI[k].l}</button>`;
        const fee = (v, t, dis) => `<button type="button" data-fee="${v}" ${dis ? 'disabled' : ''} style="border:2px solid ${_fee === v ? '#059669' : '#cbd5e1'};background:${_fee === v ? '#059669' : '#fff'};color:${_fee === v ? '#fff' : '#334155'};border-radius:10px;padding:6px 12px;font-weight:800;cursor:${dis ? 'not-allowed' : 'pointer'};opacity:${dis ? .45 : 1}">${t}</button>`;
        let feeHtml = '';
        if (_kind === 'out') {
            const sug = !meds.length ? 'لا توجد أدوية في السلة' : (iv.length ? `⚠ يوجد دواء وريدي / حقن (${e(iv.slice(0, 3).map(i => i.item_name).join('، '))}) ← المقترح <b>كشف طبي 40 + إشراف طبي 75 = 115</b>` : 'الأدوية فموية ← المقترح <b>كشف طبي 40</b>');
            feeHtml = `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center"><span style="font-weight:800;color:#334155">رسم الزيارة (إلزامي):</span>${fee(40, 'كشف طبي — 40 ج.م (فموي)')}${fee(75, 'وريدي / حقن — كشف طبي 40 + إشراف طبي 75 = 115 ج.م')}${fee(0, 'بدون رسم (لا أدوية)', meds.length > 0)}</div>
                <div style="margin-top:4px;font-size:12px;color:${_fee === null ? '#b45309' : '#475569'}">${_fee === null ? '○ لم تختر الرسم بعد — لن يُحفظ الصرف قبل الاختيار. ' : ''}${sug}. زيارة واحدة = رسم واحد مهما تعددت الفواتير في نفس اليوم؛ فموي + وريدي في نفس الزيارة = 115 (كشف 40 + إشراف 75).</div>`;
        }
        box.innerHTML = `<div style="border:1px solid #bfdbfe;background:#eff6ff;border-radius:14px;padding:10px 14px;font-size:12.5px;line-height:1.7"><div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center"><span style="font-weight:800;color:#1e3a8a">نوع الفاتورة:</span>${['out', 'ward', 'icu', 'or'].map(tab).join('')}</div><div style="margin-top:4px;color:#475569">${KIND_UI[_kind].h}</div>${feeHtml}</div>`;
        applyKindVisibility();
    }
    // everything that must be true BEFORE the lines are written; returns { ok, outFee }
    async function kindPreSave(approvalId, items, dates) {
        const err = m => { U.toast(m, 'error'); const b = $('hiKindBox'); if (b && b.scrollIntoView) b.scrollIntoView({ behavior: 'smooth', block: 'center' }); return { ok: false }; };
        const cartStays = cartStayLines(items), hasOR = items.some(isOrLine);
        let stays = [];
        try {
            const ids = [...document.querySelectorAll('#purchaseApproval option')].map(o => o.value).filter(v => /^\d+$/.test(v)); if (!ids.includes(String(approvalId))) ids.push(String(approvalId));
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=approval_id,stay_from,stay_to,custom_item_name,service_items_backup(item_name)&approval_id=in.(${ids.join(',')})&stay_from=not.is.null&stay_to=not.is.null&is_refunded=not.is.true&limit=3000`, { headers: window.getHeaders() });
            (r.data || []).forEach(x => { const nm = String(x.custom_item_name || x.service_items_backup?.item_name || ''); if (!COMPANION_RE.test(nm)) stays.push({ f: String(x.stay_from).slice(0, 10), t: String(x.stay_to).slice(0, 10), k: stayKindOf(nm) }); });
        } catch (e) { console.warn('residence periods could not be read', e?.message); }
        cartStays.forEach(i => stays.push({ f: i.stay_from, t: i.stay_to, k: stayKindOf(i.item_name) }));
        const inStay = (d, kind) => stays.some(s => d >= s.f && d <= s.t && (!kind || s.k === kind));
        if (_kind === 'out') {
            if (cartStays.length || hasOR) return err('هذه فاتورة «عيادة خارجية» لكنها تحتوي بند إقامة / عمليات — اختر تبويب «إقامة داخلية» أو «رعاية مركزة» أو «عمليات» المناسب');
            if (_fee === null) return err('اختر رسم الزيارة (كشف طبي 40 / وريدي 115 / بدون رسم) قبل الحفظ');
            const meds = items.filter(isMedLine), iv = meds.filter(i => lineRoute(i) === 'par'), unk = meds.filter(i => lineRoute(i) === 'unknown');
            if (_fee === 0 && meds.length) return err('الفاتورة تحتوي أدوية — اختر 40 أو 115');
            let manual = false;
            if (_fee === 40 && iv.length) {
                if (!confirm(`⚠ اخترت «كشف طبي 40» لكن الفاتورة تحتوي دواء وريدي / حقن:\n• ${iv.slice(0, 6).map(i => i.item_name).join('\n• ')}\n\nالزيارة التي فيها دواء وريدي تُحتسب «كشف طبي 40» + «إشراف طبي 75» = 115.\nموافق = أصرّ على 40 (يُقفل ولا يغيره النظام) · إلغاء = ارجع وغيّر الاختيار`)) return { ok: false };
                manual = true;
            } else if (_fee === 75 && meds.length && !iv.length && !unk.length) {
                if (!confirm('اخترت زيارة وريدي (115) لكن كل الأدوية في الفاتورة فموية حسب الكتالوج. هل تريد 115 فعلًا؟')) return { ok: false };
                manual = true;
            }
            const skip = new Set(dates.filter(d => inStay(d)));
            if (skip.size && !confirm(`⚠ التواريخ التالية تقع داخل فترة إقامة مسجلة لهذا المريض (يوم الخروج يُحتسب منها):\n${[...skip].join('، ')}\n\nستُعتبر داخلية ولن يُضاف لها كشف طبي. المتابعة؟`)) return { ok: false };
            return { ok: true, outFee: _fee > 0 ? { amount: _fee, manual, skip } : null };
        }
        if (_kind === 'or' && !hasOR) return err('تبويب «عمليات»: أضف بند عمليات واحدًا على الأقل (رسم فتح غرفة العمليات / أتعاب جراح / تخدير)');
        if (_kind === 'icu') { if (!(cartStays.some(i => stayKindOf(i.item_name) === 'icu') || dates.every(d => inStay(d, 'icu')))) return err('تبويب «رعاية مركزة»: أضف إقامة الرعاية المركزة بفترتها (من – إلى) أو اختر تاريخًا داخل فترة رعاية مسجلة'); }
        else if (!(cartStays.length || dates.every(d => inStay(d)))) return err('فاتورة داخلية: أضف فترة الإقامة (من – إلى) أو اختر تاريخًا داخل فترة إقامة مسجلة للمريض');
        return { ok: true, outFee: null };
    }
    // v4.23 — outpatient visit fees are SEPARATE lines:  oral = «كشف طبي» 40 ·  IV / injectable = «كشف طبي» 40 + «إشراف طبي» 75 (115).
    //   Per visit (approval + date) each line exists at most once: a missing line is added, an existing one is never duplicated or repriced.
    //   A visit that has a locked (visit_fee:manual) or already-claimed fee line is never touched.
    async function applyVisitFees(approvalId, dates, fee) {
        const typeId = Object.keys(_typeNames).find(id => /Medical Care & Consultations|الرعاية الطبية والاستشارات|العيادة الخارجية والكشوفات/i.test(_typeNames[id] || ''));
        if (!typeId) { U.toast('تم حفظ الصرف لكن لا يوجد تصنيف «الرعاية الطبية» لتسجيل الكشف — سيُضاف تلقائيًا من المطالبات', 'error'); return; }
        const todo = dates.filter(d => !fee.skip.has(d)); if (!todo.length) return;
        const uid = window.currentUser?.user?.id || null;
        const nameList = encodeURIComponent(['كشف طبي', 'إشراف طبي', 'اشراف طبي'].map(n => `"${n}"`).join(','));
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=id,service_date,unit_price,notes,claim_id,custom_item_name&approval_id=eq.${approvalId}&service_date=in.(${todo.join(',')})&custom_item_name=in.(${nameList})&is_refunded=not.is.true&limit=2000`, { headers: window.getHeaders() });
        const byDate = {}; (r.data || []).forEach(x => (byDate[String(x.service_date).slice(0, 10)] = byDate[String(x.service_date).slice(0, 10)] || []).push(x));
        const tag = fee.manual ? 'visit_fee:manual' : 'visit_fee:auto', ins = [];
        const row = (d, name, price) => ({ approval_id: approvalId, service_item_id: null, quantity: 1, unit_price: price, service_date: d, custom_item_name: name, custom_type_id: Number(typeId), created_by: uid, notes: tag });
        for (const d of todo) {
            const ex = byDate[d] || [];
            if (ex.some(x => x.claim_id != null || x.notes === 'visit_fee:manual')) continue;      // locked / claimed visit
            const hasExam = ex.some(x => /كشف/.test(String(x.custom_item_name || '')));
            const hasSup  = ex.some(x => /[اإ]شراف/.test(String(x.custom_item_name || '')));
            if (!hasExam) ins.push(row(d, 'كشف طبي', 40));
            if (fee.amount === 75 && !hasSup) ins.push(row(d, 'إشراف طبي', 75));
        }
        if (ins.length) await axios.post(`${SUPABASE_URL}/rest/v1/purchases`, ins, { headers: { ...window.getHeaders(), Prefer: 'return=minimal' } });
    }

    function outpatientVisitFee(items) {
        // Residence and O.R.-stay lines make this an inpatient bill; never add outpatient visit fees.
        if (items.some(i => i.stay_from && i.stay_to) || items.some(i => /إقامة|اقامه|رعاية مركزة|الرعاية المتوسطة|حضان|فتح غرفه/i.test(i.item_name||''))) return null;
        const med=items.filter(i=>/Medication|دواء|أدوية|ادوية|صيدل/i.test(String(i.type_name||'')));
        if(!med.length)return null;
        const parenteral=/\b(inj(?:ection)?|amp(?:oule)?s?|vials?|iv|infusion|parenteral|chemo(?:therapy)?)\b|capecitabine|temozolomide|imatinib|hydroxyurea|mercaptopurine|methotrexate|cyclophosphamide|doxorubicin|epirubicin|paclitaxel|docetaxel|cisplatin|carboplatin|oxaliplatin|gemcitabine|etoposide|vincristine|vinblastine|cytarabine|fluorouracil|5-fu|حقن|وريد|تسريب|محلول وريدي/i;
        const amount=med.some(i=>parenteral.test(String(i.item_name||'')))?75:40;
        const names=Object.keys(_typeNames), typeId=names.find(id=>/Medical Care & Consultations|العيادة الخارجية|الرعاية الطبية والاستشارات/i.test(_typeNames[id]||''));
        return typeId?{service_item_id:null,custom_item_name:amount===75?'إشراف طبي':'كشف طبي',custom_type_id:Number(typeId),quantity:1,unit_price:amount,stay_from:null,stay_to:null}:null;
    }
    async function submitMultiPurchase() {
        if (_submitting) return;
        const approvalId  = U.intId($('purchaseApproval').value);
        const serviceDate = $('purchaseDate').value;
        const items       = cart();

        if (approvalId === null)        { U.toast('اختر الموافقة', 'error'); return; }
        if (!isRealISO(serviceDate)) {                      // v4.7: incomplete («2026-») or impossible date → nothing is saved
            markDate();
            U.toast('لم يتم حفظ الصرف: أدخل تاريخ الصرف الفعلي كاملاً (الشهر واليوم) أو اختره من التقويم 📅 — لا يُسجَّل الصرف بتاريخ اليوم تلقائياً', 'error');
            const di = $('hiDateSegs') || $('purchaseDate'); if (window.hiFocusDate) window.hiFocusDate(); if (di && di.scrollIntoView) di.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
        }
        if (!items.length && !_edit)    { U.toast('أضف أصنافاً', 'error'); return; }
        if (_edit && _edit.approvalId !== approvalId) { U.toast('الموافقة المختارة تغيّرت — ألغِ التعديل وأعد الاستدعاء', 'error'); return; }
        if (serviceDate > U.localISODate() && !confirm('تاريخ الخدمة في المستقبل. هل تريد المتابعة؟')) return;
        if (Math.abs(Number(serviceDate.slice(0, 4)) - new Date().getFullYear()) > 1 && !confirm(`⚠ سنة تاريخ الصرف (${serviceDate.slice(0, 4)}) تختلف عن السنة الحالية. هل التاريخ ${serviceDate} صحيح؟`)) return;
        const noPrice = items.filter(i => i._pid == null && !(pnum(i.unit_price) > 0));
        if (noPrice.length) { U.toast(`بند بدون سعر: «${noPrice[0].item_name}» — أدخل السعر أو احذف البند قبل الحفظ`, 'error'); return; }
        if (!_bundleAck && items.some(i => i._bundle) && !confirm('⚠ أضفت حزمة ولم تضغط «راجعت الكميات والأسعار».\nهل راجعت كل البنود (الكميات والأسعار) وحذفت ما لا تريد حفظه، وتريد الحفظ الآن؟')) return;
        const edited = items.filter(i => i.list_price != null && round2(i.unit_price) !== round2(i.list_price)).length;
        if (edited && !confirm(`${edited} بند بسعر مختلف عن السعر المقترح من القائمة. هل راجعتها وتريد المتابعة؟`)) return;

        // v4.17: repeat for every day of the period
        const RG = rangeEnd();
        let dates = [serviceDate];
        if (RG.on) {
            if (!RG.end)                 { U.toast('أدخل شهر ويوم نهاية الفترة (أو ألغِ خيار التكرار اليومي)', 'error'); if ($('hiRepM')) $('hiRepM').focus(); return; }
            if (RG.end < serviceDate)    { U.toast('تاريخ نهاية الفترة قبل تاريخ البداية', 'error'); return; }
            dates = datesBetween(serviceDate, RG.end);
            if (dates.length > RANGE_MAX_DAYS) { U.toast(`الفترة أطول من ${RANGE_MAX_DAYS} يومًا — قسّمها على دفعتين`, 'error'); return; }
            if (items.some(i => i.stay_from || i.stay_to)) { U.toast('لا يمكن تكرار بند فترة إقامة يوميًا (سيتداخل). أزل بند الإقامة أو ألغِ التكرار', 'error'); return; }
            if (RG.end > U.localISODate() && !confirm('تاريخ نهاية الفترة في المستقبل. هل تريد المتابعة؟')) return;
            if (!confirm(`سيتم حفظ نفس ${items.length} بند لكل يوم من ${serviceDate} إلى ${RG.end}\n= ${dates.length} فاتورة منفصلة (${dates.length * items.length} سطر).\n\nهل تريد المتابعة؟`)) return;
        }

        const btn = document.querySelector('[onclick*="submitMultiPurchase"]');
        const btnHtml = btn ? btn.innerHTML : '';
        _submitting = true;
        if (btn) { btn.disabled = true; btn.classList.add('opacity-50'); btn.innerHTML = '⏳ جارٍ الحفظ...'; }

        let saved = false;
        try {
            // the approval may have expired / been cancelled since it was selected
            const chk = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=status,issue_date,expiry_date,approval_number&id=eq.${approvalId}`, { headers: window.getHeaders() });
            const ap = chk.data && chk.data[0];
            // v4.24: claimed approval → stop BEFORE anything is written (fresh read: the state may have changed since the picker was drawn)
            { const cs = (await loadClaimStates([approvalId]))[String(approvalId)]; if (cs) _claimState[String(approvalId)] = cs;
              if (cs && cs.claimed && !cs.reopened) { U.toast(`هذه الموافقة مُطالَب بها (${cs.claimNo || ''}) — لا يُسجَّل عليها صرف جديد. اختر موافقة أخرى${isOwnerUser() ? ' أو أعد فتحها (للمالك)' : ''}`, 'error'); try { onApprovalChange(); } catch (_) {} return; } }
            // v4.25: hard stop for EVERYONE when the date (or any day of a repeated period) is outside the approval's own frame.
            // When editing a saved bill, only a CHANGED date or newly added lines are re-checked (old bills are never blocked just for a qty/price edit).
            if (ap && (!_edit || serviceDate !== _edit.date || items.some(i => i._pid == null))) {
                const fp = frameProblem(ap, dates, ap.approval_number);
                if (fp) { U.toast('🚫 لم يتم حفظ الصرف: ' + fp, 'error'); markDate(); try { if (window.hiFocusDate) window.hiFocusDate(); } catch (_) {} return; }
            }
            const lapsed = !ap || ap.status !== 'active' || (ap.expiry_date && ap.expiry_date < dates[dates.length - 1]);
            if (lapsed) {
                // only admins may record purchases on an expired approval (a cancelled one is never allowed)
                const cancelled = !ap || /^(cancel+ed|rejected|deleted)$/i.test(String(ap.status || ''));
                if (!isAdminUser() || cancelled) {
                    U.toast(cancelled ? 'هذه الموافقة ملغاة ولا يمكن التسجيل عليها' : 'هذه الموافقة لم تعد سارية في تاريخ الخدمة المحدد — التسجيل على الموافقات المنتهية للمسؤولين فقط', 'error');
                    return;
                }
                if (!confirm('⚠ هذه الموافقة منتهية. ستسجَّل المشتريات عليها بصلاحية المسؤول. هل تريد المتابعة؟')) return;
            }

            // v4.4: recalled past dispensing → apply the differences to the saved rows and stop (no new-dispensing flow)
            if (_edit) { await saveEditedPurchases(approvalId, serviceDate, items); return; }
            if (!(await icuPreSaveChecks(approvalId, items))) return;      // v4.16: overlapping stay periods
            const kchk = await kindPreSave(approvalId, items, dates);      // v4.22: bill kind / visit fee / residence checks
            if (!kchk.ok) return;

            // first dispensing for a health-insurance patient who still has no الرقم التأميني / قانون الانتفاع: mandatory dialog.
            // Fails CLOSED: without the helper module nothing is saved.
            const HI = window.HIPatientInsurance;
            if (!HI) { U.toast('وحدة بيانات التأمين غير محمّلة — أعد تحميل الصفحة', 'error'); return; }
            if (!(await HI.ensureForPatient(window.selectedPatientForPurchase))) { U.toast('لم يتم حفظ الصرف: الرقم التأميني وقانون الانتفاع إلزاميان للمريض', 'error'); return; }
            const hb = $('hiInsuranceBar'); if (hb) HI.mountBar(hb, window.selectedPatientForPurchase);

            const uid = window.currentUser?.user?.id || null;
            // every row of one bulk insert must carry the same keys; the v4.2 columns are sent only when a line needs them
            // (so ordinary dispensing keeps working even before the SQL migration has been applied)
            const visitFee = null;   // v4.20: «كشف طبي 40 / إشراف طبي 75» are no longer saved with the dispensing — the claims module adds them per outpatient visit (so a visit inside a residence period is never charged)
            const saveItems = visitFee ? [...items, visitFee] : items;
            const needsExt = saveItems.some(i => i.custom_type_id || i.stay_from);
            const purchases = dates.flatMap(dt => saveItems.map(item => {
                const row = { approval_id: approvalId, service_item_id: item.service_item_id || null, quantity: item.quantity,
                    unit_price: item.unit_price, service_date: dt, created_by: uid };
                if (needsExt) { row.custom_item_name=item.custom_item_name||null; row.custom_type_id=item.custom_type_id||null; row.stay_from=item.stay_from||null; row.stay_to=item.stay_to||null; }
                return row;
            }));

            // one request = one transaction: all lines are saved or none are
            await axios.post(`${SUPABASE_URL}/rest/v1/purchases`, purchases,
                { headers: { ...window.getHeaders(), Prefer: 'return=minimal' } });
            saved = true;
            if (kchk.outFee) { try { await applyVisitFees(approvalId, dates, kchk.outFee); } catch (fe) { console.warn('visit fee', fe); U.toast('تم حفظ الصرف لكن تعذر تسجيل الكشف الطبي — سيُضاف تلقائيًا من وحدة المطالبات', 'error'); } }
            logDispensing(items);                                      // v4.11: today's counters + recent patients

            U.toast(dates.length > 1 ? `تم تسجيل ${items.length} صنف × ${dates.length} يومًا (${purchases.length} سطر) بنجاح` : `تم تسجيل ${items.length} صنف بنجاح`, 'success');
            resetRangeBox();
            _copyFrom = null; editBanner();
            window.cartItems = [];
            _lastVariant = '';
            _kind = 'out'; _fee = null;
            renderCartTable();
            $('purchaseForm').classList.add('hidden');
            $('purchasePatientSearch').value = '';
            resetDispenseDate();
            $('purchaseApproval').innerHTML = '<option value="">اختر الموافقة</option>';
            if ($('approvalDescription')) $('approvalDescription').innerText = '';
            resetHistory('');
            if ($('hiInsuranceBar')) $('hiInsuranceBar').innerHTML = '';
            hideQuote();
            window.selectedPatientForPurchase = null;
            _curPatient = null; _ptLastTerm = ''; _ptActive = -1;
            { const ps = $('purchasePatientSearch'); if (ps) ps.dataset.picked = ''; }
            renderStartPanel();
            focusPatientSearch();                                      // v4.11: ready for the next patient — no mouse needed
        } catch (e) {
            console.error('Submit error:', e);
            const raw = String(U.errMsg(e) || '');
            if (/custom_item_name|custom_type_id|stay_from|stay_to|service_item_id/.test(raw) || e?.response?.status === 400 && /column|schema/i.test(raw))
                U.toast('تعذر الحفظ: نفّذ ملف hi_custom_items_and_stay_periods.sql في قاعدة البيانات أولاً (' + raw + ')', 'error');
            else if ([400, 403, 409].includes(e?.response?.status) && /claim|مطالب/i.test(raw)) U.toast('رفضت قاعدة البيانات الحفظ: الموافقة مُطالَب بها. اختر موافقة أخرى' + (isOwnerUser() ? ' أو أعد فتحها (للمالك)' : '') + ' — ' + raw, 'error');
            else U.toast('خطأ في حفظ البيانات: ' + raw, 'error');
        } finally {
            _submitting = false;
            if (btn) { btn.disabled = false; btn.classList.remove('opacity-50'); btn.innerHTML = btnHtml; }
        }

        // v8: the dispensing is saved — now make sure the patient's diagnosis is known (silent when it already is; otherwise a
        // «please confirm» dialog with the suggested diagnosis + a dropdown). Never blocks and never fails the save.
        if (saved && window.HIDiagnosis) {
            try { await window.HIDiagnosis.ensureForApproval(approvalId); } catch (e) { console.warn('diagnosis check skipped:', e); }
        }
        if (saved) focusPatientSearch();                               // v4.11: again, after the diagnosis dialog (if any) has closed

        // dashboard refresh is best-effort and must never look like a save failure
        if (saved && typeof window.loadDashboard === 'function') {
            try { await window.loadDashboard(); } catch (e) { console.warn('dashboard refresh failed (data was saved):', e); }
        }
    }

    // ── delegated events (one set for the whole screen) ──────────────────────
    function _wireDelegation() {
        if (window.__peDelegated) return;
        window.__peDelegated = true;

        // v4.14.1 · the dispensing form must NEVER submit natively (an Enter pressed in any of its fields would reload / reset the page and look like
        // «a new submission started»). Saving happens ONLY through the «حفظ» button or Ctrl+Enter.
        document.addEventListener('submit', ev => {
            const f = ev.target;
            if (f && (f.id === 'purchaseForm' || (f.closest && f.closest('#purchaseForm')))) { ev.preventDefault(); ev.stopPropagation(); }
        }, true);

        document.addEventListener('click', ev => {
            const t = ev.target; if (!t || !t.closest) return;
            const p = t.closest('.pe-patient-row');
            if (p) { selectPatientForPurchase(p.dataset.id, p.dataset.name, p.dataset.nid); return; }
            if (t.closest('.pe-custom-row')) { selectCustomItem(); return; }
            const g = t.closest('.pe-group-row');
            if (g) { openGroup(g.dataset.gk); return; }
            const vs = t.closest('.pe-vstep-row');
            if (vs) { stepGroup(parseInt(vs.dataset.vi, 10)); return; }
            const it = t.closest('.pe-item-row');
            if (it) { selectServiceItem(it.dataset.id, it.dataset.name, it.dataset.price === '' ? undefined : it.dataset.price); return; }
            const cat = t.closest('.pe-cat');
            if (cat) { setTypeFilter(cat.dataset.type); return; }
            const act = t.closest('[data-act]');
            if (act) {
                const a = act.dataset.act, idx = parseInt(act.dataset.idx, 10);
                if (a === 'reload')    { refreshServiceCatalog(); return; }
                if (a === 'back')      { backOneStep(); return; }
                if (a === 'togglehist') { toggleHistory(act); return; }
                if (a === 'movebill')  { ev.stopPropagation(); moveHistBill(parseInt(act.dataset.gi, 10)); return; }
                if (a === 'recall')    { ev.stopPropagation(); recallPurchases(parseInt(act.dataset.gi, 10), act.dataset.mode); return; }
                if (a === 'togglebill') { const bill = act.closest('.pe-bill'), body = $('hiBill' + act.dataset.gi); if (bill && body) { const open = body.style.display === 'none'; body.style.display = open ? 'block' : 'none'; bill.classList.toggle('open', open); } return; }
                if (a === 'ownerreopen')  { ev.stopPropagation(); ownerReopenApproval(act.dataset.id); return; }
                if (a === 'ownerclose')   { ev.stopPropagation(); ownerCloseReopen(act.dataset.id); return; }
                if (a === 'canceledit') { exitEdit(true); return; }
                if (a === 'addbundle')     { addBundleToCart(act.dataset.bid); return; }
                if (a === 'reloadbundles') { loadBundles(true).then(renderBundleBox); return; }
                if (a === 'ackbundle')     { _bundleAck = true; renderBundleWarning(); U.toast('تم تأكيد مراجعة الكميات والأسعار', 'success'); return; }
                if (a === 'hideguide') { storageSet('hiGuideHidden', '1'); renderTypeBar(); return; }
                if (a === 'showguide') { storageSet('hiGuideHidden', '0'); renderTypeBar(); return; }
                if (a === 'del')   { removeCartItem(idx); return; }
                if (a === 'inc')   { const l = cart()[idx]; if (l) updateLine(idx, { quantity: l.quantity + 1 }); return; }
                if (a === 'dec')   { const l = cart()[idx]; if (l && l.quantity > 1) updateLine(idx, { quantity: l.quantity - 1 }); return; }
                if (a === 'clear') { if (confirm(_edit ? 'سيُحذف كل بند من الصرف المستدعى عند الحفظ. تفريغ السلة؟' : 'تفريغ كل الأصناف من السلة؟')) { window.cartItems = []; renderCartTable(); } return; }
            }
            // click elsewhere closes the two dropdowns
            const dd = $('serviceItemsDropdown');
            if (dd && !dd.classList.contains('hidden') && !t.closest('#serviceItemsDropdown') && !t.closest('#hiPriceFilter') && t.id !== 'serviceItemSearchInput') { dd.classList.add('hidden'); _ddView = null; _ddPath = []; }
            const pr = $('purchasePatientResults');
            if (pr && !pr.classList.contains('hidden') && !t.closest('#purchasePatientResults') && t.id !== 'purchasePatientSearch') pr.classList.add('hidden');
        });

        // pressing a row must not move focus away from the search box (the focus/blur handlers of the input would re-render the list mid-click)
        document.addEventListener('mousedown', ev => {
            const t = ev.target; if (!t || !t.closest) return;
            if (t.closest('#serviceItemsDropdown .pe-row, #serviceItemsDropdown .pe-vhead button')) ev.preventDefault();
        });

        document.addEventListener('change', ev => {
            const t = ev.target; if (!t || !t.classList) return;
            if (t.classList.contains('pe-line-qty'))   updateLine(parseInt(t.dataset.idx, 10), { quantity: t.value });
            if (t.classList.contains('pe-line-price')) updateLine(parseInt(t.dataset.idx, 10), { unit_price: t.value });
            if (t.id === 'purchaseApproval' || t.id === 'purchaseDate') updateReady();
            if (t.id === 'hiStayOn' || t.id === 'hiStayFrom' || t.id === 'hiStayTo') {
                updateStay();
            }
        });

        document.addEventListener('input', ev => {
            const t = ev.target;
            if (t && t.id === 'serviceItemSearchInput') _ddView = null, _ddPath = [];   // typing always returns to the results list
            if (t && t.id === 'serviceItemSearchInput') {                   // text edited after a choice → the choice no longer applies
                const sid = $('selectedServiceItemId');
                if (sid && sid.value) {
                    const it = (window.allServiceItemsForSearch || []).find(i => String(i.id) === String(sid.value));
                    if (!it || clean(it.item_name) !== t.value) { sid.value = ''; hideQuote(); }
                }
            }
            if (t && t.id === 'purchaseDate') updateReady();
            if (t && t.id === 'cartPrice' && $('hiStayOn')) updateStay();
            if (t && (t.id === 'hiStayFrom' || t.id === 'hiStayTo')) updateStay();
        });

        document.addEventListener('keydown', ev => {
            const t = ev.target; if (!t) return;
            if (t.id === 'serviceItemSearchInput') {
                const dd = $('serviceItemsDropdown');
                const open = dd && !dd.classList.contains('hidden');
                if (ev.key === 'ArrowDown') { ev.preventDefault(); if (!open) showServiceItemsDropdown(); else setActive(_activeIdx + 1); }
                else if (ev.key === 'ArrowUp' && open) { ev.preventDefault(); setActive(_activeIdx - 1); }
                else if (ev.key === 'PageDown' && open) { ev.preventDefault(); setActive(Math.min(_activeIdx + 6, dd.querySelectorAll('.pe-row').length - 1)); }
                else if (ev.key === 'PageUp' && open) { ev.preventDefault(); setActive(Math.max(_activeIdx - 6, 0)); }
                else if (ev.key === 'Enter' && open) {
                    const rows = dd.querySelectorAll('.pe-row');
                    const row = rows[_activeIdx >= 0 ? _activeIdx : 0];
                    if (row) {
                        ev.preventDefault();
                        if (row.dataset.custom) selectCustomItem();
                        else if (row.dataset.gk) openGroup(row.dataset.gk);
                        else if (row.dataset.vi !== undefined) stepGroup(parseInt(row.dataset.vi, 10));
                        else selectServiceItem(row.dataset.id, row.dataset.name, row.dataset.price === '' ? undefined : row.dataset.price);
                    }
                }
                else if (ev.key === 'Enter' && !open && !(ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); showServiceItemsDropdown(); }   // v4.14.1: Enter with a closed list opens it — never submits the form
                else if (ev.key === 'Escape' && open) { if (_ddView != null) backOneStep(); else dd.classList.add('hidden'); }   // Esc: variants → list → closed
            } else if ((t.id === 'cartQuantity' || t.id === 'cartPrice') && ev.key === 'Enter' && !(ev.ctrlKey || ev.metaKey)) {
                ev.preventDefault(); addItemToCart();
            }
        }, true);
    }
    _wireDelegation();
    _wirePriceFilter();
    // v4.15: the result list closes by itself as soon as the cursor leaves the item search (F3 / Tab / click into the date, quantity, etc.) — the search box, its list and the price boxes count as «inside»
    document.addEventListener('focusin', ev => {
        const t = ev.target; if (!t || !t.closest) return;
        const dd = $('serviceItemsDropdown');
        if (!dd || dd.classList.contains('hidden')) return;
        if (t.closest('#hiSearchWrap')) return;
        dd.classList.add('hidden'); _ddView = null; _ddPath = [];
    });

    // ══ v4.11 · KEYBOARD-FIRST FLOW + START PANEL ═════════════════════════════
    //   patient search ─Enter→ patient ─→ approval (only if several; ↑↓ then Enter) ─→ month ─→ day ─auto→ item search ─Enter→ quantity ─Enter→ added ─→ … ─Ctrl+Enter→ saved ─→ patient search
    //   F2 = patient search · F3 = date (month) · F4 = item search · Ctrl+Enter = save · Alt+1…9 = one of today's recent patients · Esc closes the patient list
    const isShown = el => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);   // v4.16: offsetParent alone is null for position:fixed parents → F4/Tab silently did nothing
    function focusPatientSearch() {
        const i = $('purchasePatientSearch'); if (!isShown(i)) return;
        i.focus(); try { i.select(); } catch (_) { /* ignore */ }
    }
    // v4.15: the item search is brought to the TOP of the visible area, so the result list that opens under it is fully on screen (works for window scroll and for inner scroll containers)
    function scrollSearchToTop() {
        const i = $('serviceItemSearchInput'); if (!isShown(i)) return;
        try { i.scrollIntoView({ block: 'start', inline: 'nearest' }); } catch (_) { i.scrollIntoView(true); }
    }
    function focusItemSearch() {
        const i = $('serviceItemSearchInput'); if (!isShown(i)) return;
        try { i.focus({ preventScroll: true }); } catch (_) { i.focus(); }
        try { i.select(); } catch (_) { /* ignore */ }
        scrollSearchToTop();
        setTimeout(scrollSearchToTop, 120);                    // again once the result list has opened (the page may have grown)
    }
    window.hiFocusPatientSearch = focusPatientSearch;
    window.hiFocusItemSearch = focusItemSearch;

    function focusAfterPatient(force) {
        if (!window.selectedPatientForPurchase) return;
        const ae = document.activeElement;
        if (!force && ae && ae !== document.body && ae.id !== 'purchasePatientSearch') return;     // the user already moved on — never steal focus
        const sel = $('purchaseApproval');
        if (sel && sel.options.length > 1) sel.focus();                                            // v4.15: ALWAYS land on the approval box (even when one was auto-picked) → ↑ ↓ to choose, then Tab → item search
        else focusPatientSearch();                                                                 // none → try another patient
    }

    // patient result list: ↑ ↓ move, Enter picks (a still-pending debounced search is run immediately first)
    const ptRows = () => { const r = $('purchasePatientResults'); return r && !r.classList.contains('hidden') ? Array.from(r.querySelectorAll('.pe-patient-row')) : []; };
    function ptSetActive(i, noScroll) {
        const rows = ptRows(); if (!rows.length) return;
        _ptActive = (i + rows.length) % rows.length;
        rows.forEach((r, k) => r.classList.toggle('hi-act', k === _ptActive));
        const box = $('purchasePatientResults'); if (box) box.classList.toggle('hi-kb', !noScroll);
        if (!noScroll) { try { rows[_ptActive].scrollIntoView({ block: 'nearest' }); } catch (_) { /* ignore */ } }
    }
    async function ptEnter() {
        if (_ptBusy) return;
        const input = $('purchasePatientSearch'); if (!input) return;
        const term = input.value.trim();
        if (input.dataset.picked && input.dataset.picked === input.value && window.selectedPatientForPurchase) { focusAfterPatient(true); return; }
        if (term.length < 2) { U.toast('اكتب رقم الملف أو الرقم القومي أو جزءًا من الاسم (حرفان على الأقل)', 'warning'); return; }
        _ptBusy = true;
        try {
            if (_ptLastTerm !== term || !ptRows().length) await _searchPatientsNow();
            const rows = ptRows(), row = rows[_ptActive >= 0 ? _ptActive : 0];
            if (!row) { U.toast('لا يوجد مريض بهذا البحث', 'error'); try { input.select(); } catch (_) { /* ignore */ } return; }
            await selectPatientForPurchase(row.dataset.id, row.dataset.name, row.dataset.nid);
        } finally { _ptBusy = false; }
    }

    // today's counters + recent patients (browser-local, resets by itself every day)
    function logRead() {
        try { const o = JSON.parse(storageGet('hiDispLog') || 'null'); if (o && o.d === U.localISODate() && Array.isArray(o.list)) return o; } catch (_) { /* ignore */ }
        return { d: U.localISODate(), list: [] };
    }
    function logDispensing(items) {
        try {
            const p = _curPatient, o = logRead();
            const total = (items || []).reduce((a, i) => a + pnum(i.total), 0);
            o.list.push({ id: p ? p.id : null, name: p ? p.name : '', nid: p ? p.nid : '', n: (items || []).length, total: round2(total), t: Date.now() });
            o.list = o.list.slice(-300);
            storageSet('hiDispLog', JSON.stringify(o)); _billsAt = 0;
        } catch (_) { /* ignore */ }
    }
    function recentPatients() {
        const seen = new Set(), out = [];
        logRead().list.slice().reverse().forEach(r => { if (r.id != null && !seen.has(String(r.id)) && out.length < 9) { seen.add(String(r.id)); out.push(r); } });
        return out;
    }
    function renderStartPanel() {
        const form = $('purchaseForm'); if (!form || !form.parentNode) return;
        let box = $('hiStart');
        if (!box) { box = document.createElement('div'); box.id = 'hiStart'; box.dir = 'rtl'; form.parentNode.insertBefore(box, form); }
        renderBillsPanel();
        if (!form.classList.contains('hidden')) { box.style.display = 'none'; return; }
        const log = logRead(), cnt = log.list.length, sum = log.list.reduce((a, r) => a + pnum(r.total), 0), lines = log.list.reduce((a, r) => a + (r.n || 0), 0);
        const rec = recentPatients();
        const key = k => `<kbd>${k}</kbd>`;
        box.style.display = '';
        box.innerHTML = `
          <div class="hs-hero">
            <div class="hs-title">⌨️ جاهز للصرف التالي <button type="button" class="hs-tg" data-hs-tg>${storageGet('hiStartCompact') === '1' ? '▼ إظهار الاختصارات والإحصاء' : '▲ إخفاء الاختصارات والإحصاء'}</button></div>
            <div class="hs-sub">اكتب <b>رقم الملف</b> أو <b>الرقم القومي</b> أو الاسم في الخانة بالأعلى ثم اضغط ${key('Enter')} — المؤشر ينتقل بعدها تلقائياً.</div>
            <div class="hs-flow"><span>① المريض</span><i>←</i><span>② الموافقة</span><i>←</i><span>③ الشهر واليوم</span><i>←</i><span>④ الأصناف</span><i>←</i><span>⑤ ${key('Ctrl')}+${key('Enter')} حفظ</span></div>
          </div>
          <div class="hs-grid">
            <div class="hs-card"><div class="hs-h">📊 صرف اليوم (على هذا الجهاز)</div>
              <div class="hs-stats"><div><b>${cnt}</b><span>فاتورة</span></div><div><b>${lines}</b><span>بند</span></div><div><b>${money2(sum)}</b><span>جنيه</span></div></div>
              ${cnt ? `<div class="hs-last">آخر حفظ: ${U.escapeHtml(log.list[cnt - 1].name || '—')} · ${new Date(log.list[cnt - 1].t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</div>` : '<div class="hs-last">لم يُحفظ شيء اليوم بعد</div>'}
            </div>
            <div class="hs-card"><div class="hs-h">🕘 مرضى صُرف لهم اليوم <small>(للصرف مرة أخرى)</small></div>
              ${rec.length ? '<div class="hs-rec">' + rec.map((r, k) => `<button type="button" class="hs-chip" data-hs="${k}" title="Alt+${k + 1}"><kbd>${k + 1}</kbd> ${U.escapeHtml(r.name || '—')}</button>`).join('') + '</div>' : '<div class="hs-last">ستظهر هنا أسماء من تم الصرف لهم اليوم</div>'}
            </div>
            <div class="hs-card"><div class="hs-h">⌨️ اختصارات لوحة المفاتيح</div>
              <table class="hs-keys">
                <tr><td>${key('F2')}</td><td>الذهاب لخانة بحث المريض من أي مكان</td></tr>
                <tr><td>${key('F3')}</td><td>الذهاب مباشرة لخانة الشهر في تاريخ الصرف</td></tr>
                <tr><td>${key('F4')}</td><td>الذهاب لخانة بحث الصنف</td></tr>
                <tr><td>${key('↑')} ${key('↓')} ${key('Enter')}</td><td>اختيار مريض / صنف من القائمة</td></tr>
                <tr><td>${key('Enter')}</td><td>في الكمية أو السعر: إضافة الصنف للسلة</td></tr>
                <tr><td>${key('Ctrl')}+${key('Enter')}</td><td>حفظ الصرف والعودة لبحث مريض جديد</td></tr>
                <tr><td>${key('Alt')}+${key('1')}…${key('9')}</td><td>اختيار أحد مرضى اليوم الأخيرين</td></tr>
                <tr><td>${key('Esc')}</td><td>إغلاق القائمة المفتوحة</td></tr>
              </table>
            </div>
          </div>`;
        box.classList.toggle('hs-compact', storageGet('hiStartCompact') === '1');
    }
    function pickRecent(k) {
        const r = recentPatients()[k]; if (!r) return;
        selectPatientForPurchase(r.id, r.name, r.nid);
    }

    // ══ v4.12 · RECENT BILLS LIST (mine first) + EDIT ═════════════════════════
    //   One «bill» = the rows saved by one submission (same approval + same تاريخ الصرف + same وقت التسجيل) — exactly how the history panel groups them.
    //   Creator = the user of the bill's OLDEST line. Owner (or admin) can edit; everyone else sees it read-only.
    async function fetchIn(table, cols, col, ids) {
        const list = [...new Set((ids || []).map(U.intId).filter(x => x !== null))]; if (!list.length) return [];
        const chunks = []; for (let i = 0; i < list.length; i += 80) chunks.push(list.slice(i, i + 80));
        const res = await Promise.all(chunks.map(c => axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=${cols}&${col}=in.(${c.join(',')})&limit=1000`, { headers: window.getHeaders() })));
        return res.flatMap(r => r.data || []);
    }
    async function fetchBillRows() {
        const H = { headers: window.getHeaders() };
        const uid = window.currentUser?.user?.id || null;
        const BASE = 'id,approval_id,service_item_id,quantity,unit_price,service_date,created_by,created_at';
        const tries = [BASE + ',custom_item_name,last_edited_by,last_edited_at', BASE + ',custom_item_name', BASE];      // widest first; a column not migrated yet → next one
        const q = (cols, f) => `${SUPABASE_URL}/rest/v1/purchases?select=${cols}${f}&order=created_at.desc,id.desc&limit=400`;
        const filters = uid ? [`&created_by=eq.${encodeURIComponent(uid)}`, `&or=(created_by.is.null,created_by.neq.${encodeURIComponent(uid)})`] : [''];
        for (const cols of tries) {
            try {
                const res = await Promise.all(filters.map(f => axios.get(q(cols, f), H)));
                const m = new Map(); res.forEach(r => (r.data || []).forEach(x => m.set(x.id, x)));
                return Array.from(m.values());
            } catch (e) { if (e?.response?.status !== 400) throw e; }
        }
        throw new Error('تعذر تحميل الفواتير');
    }
    async function loadBills(force) {
        if (_billsLoading) return;
        if (!force && _bills.length && Date.now() - _billsAt < 20000) { renderBillsList(); return; }
        _billsLoading = true; paintBills('<div class="pe-hint">جارٍ تحميل فواتير الصرف الأخيرة…</div>');
        try {
            const rows = await fetchBillRows();
            const apps = await fetchIn('approvals', 'id,approval_number,patient_id', 'id', rows.map(r => r.approval_id));
            const pats = await fetchIn('patients', 'id,name,national_id,patient_file_number', 'id', apps.map(a => a.patient_id));
            const appById = {}; apps.forEach(a => { appById[a.id] = a; });
            const patById = {}; pats.forEach(p => { patById[p.id] = p; });
            const names = {};
            (window.allServiceItemsForSearch || []).forEach(i => { names[i.id] = clean(i.item_name); });
            const missing = [...new Set(rows.map(r => r.service_item_id))].filter(id => id != null && !(id in names));
            if (missing.length) { try { (await fetchIn('service_items_backup', 'id,item_name', 'id', missing)).forEach(i => { names[i.id] = clean(i.item_name); }); } catch (_) { /* names fall back to #id */ } }
            const users = await AUD.userNames(rows.flatMap(r => [r.created_by, r.last_edited_by]));
            const uid = window.currentUser?.user?.id || null;
            const gm = {};
            rows.forEach(r => { const k = r.approval_id + '|' + (r.service_date || '') + '|' + (r.created_at || ''); (gm[k] = gm[k] || { approvalId: r.approval_id, date: r.service_date || '', at: r.created_at || '', rows: [] }).rows.push(r); });
            _bills = Object.values(gm).map(g => {
                const first = g.rows.reduce((a, r) => (a == null || pnum(r.id) < pnum(a.id)) ? r : a, null);
                const ed = g.rows.filter(r => r.last_edited_at).sort((a, b) => String(b.last_edited_at).localeCompare(String(a.last_edited_at)))[0];
                const ap = appById[g.approvalId] || {}, pt = patById[ap.patient_id] || {};
                g.byId = first ? first.created_by : null;
                g.by = g.byId ? (users[String(g.byId)] || '—') : '—';
                g.mine = !!(uid && g.byId && String(g.byId) === String(uid));
                g.edit = ed ? { by: ed.last_edited_by ? users[String(ed.last_edited_by)] : '', at: ed.last_edited_at } : null;
                g.approvalNo = ap.approval_number || ''; g.patientId = ap.patient_id; g.patientName = pt.name || ''; g.nid = pt.national_id || ''; g.fileNo = pt.patient_file_number || '';
                g.lines = g.rows.slice().sort((a, b) => pnum(a.id) - pnum(b.id)).map(r => ({ name: r.custom_item_name ? clean(r.custom_item_name) : (names[r.service_item_id] || ('#' + r.service_item_id)), qty: pnum(r.quantity), price: pnum(r.unit_price),
                    by: r.created_by ? (users[String(r.created_by)] || '—') : '—', edBy: r.last_edited_by ? (users[String(r.last_edited_by)] || '—') : '', edAt: r.last_edited_at || '' }));
                g.log = null;
                g.total = g.lines.reduce((a, l) => a + l.qty * l.price, 0);
                return g;
            }).sort((x, y) => String(y.at).localeCompare(String(x.at)) || String(y.date).localeCompare(String(x.date)));
            _billsAt = Date.now();
        } catch (e) {
            console.error('bills list error', e);
            _billsLoading = false;
            paintBills('<div class="pe-hint" style="color:#dc2626">تعذر تحميل الفواتير: ' + U.escapeHtml(U.errMsg(e)) + ' <button type="button" class="hb-btn" data-hb="reload">إعادة المحاولة</button></div>');
            return;
        }
        _billsLoading = false;
        renderBillsList();
    }
    function paintBills(html) { const l = $('hiBillsList'); if (l) l.innerHTML = html; }
    function ensureBillsBox() {
        let b = $('hiBills');
        if (!b) { const st = $('hiStart'); if (!st || !st.parentNode) return null; b = document.createElement('div'); b.id = 'hiBills'; b.dir = 'rtl'; st.parentNode.insertBefore(b, st.nextSibling); }
        return b;
    }
    const SORTS = [['at:-1', 'الأحدث تسجيلاً'], ['at:1', 'الأقدم تسجيلاً'], ['mine:-1', 'فواتيري أولاً'], ['date:-1', 'تاريخ الصرف: الأحدث'], ['date:1', 'تاريخ الصرف: الأقدم'],
        ['patient:1', 'اسم المريض (أ ← ي)'], ['patient:-1', 'اسم المريض (ي ← أ)'], ['total:-1', 'الإجمالي: الأعلى'], ['total:1', 'الإجمالي: الأقل'], ['by:1', 'المستخدم (أ ← ي)']];
    function renderBillsPanel() {
        const b = ensureBillsBox(); if (!b) return;
        const form = $('purchaseForm');
        if (form && !form.classList.contains('hidden')) { b.style.display = 'none'; return; }
        b.style.display = '';
        if (!b.dataset.built) {
            b.dataset.built = '1';
            b.innerHTML = `<div class="hb-bar">
                <div class="hb-title">📄 فواتير الصرف المسجّلة <small id="hiBillsCount"></small></div>
                <div class="hb-filters">
                  <input id="hiBillsQ" type="text" autocomplete="off" placeholder="بحث: اسم المريض / الرقم القومي / رقم الملف / رقم الموافقة">
                  <label class="hb-chk"><input type="checkbox" id="hiBillsMine"> فواتيري فقط</label>
                  <select id="hiBillsUser" title="المستخدم"><option value="">كل المستخدمين</option></select>
                  <select id="hiBillsDateBy" title="التاريخ المستخدم في الفلترة"><option value="at">حسب تاريخ التسجيل</option><option value="date">حسب تاريخ الصرف</option></select>
                  <span class="hb-lbl">من</span><input type="date" id="hiBillsFrom" dir="ltr"><span class="hb-lbl">إلى</span><input type="date" id="hiBillsTo" dir="ltr">
                  <select id="hiBillsSort" title="الترتيب">${SORTS.map(x => `<option value="${x[0]}">${x[1]}</option>`).join('')}</select>
                  <button type="button" class="hb-btn" data-hb="resetf">✖ مسح الفلاتر</button>
                  <button type="button" class="hb-btn" data-hb="reload">🔄 تحديث</button>
                </div></div>
              <div id="hiBillsList"></div>
              <div class="hb-note">🔒 عند التعديل لا يمكن تغيير المريض أو الموافقة. إن سُجّل الصرف على مريض خطأ: استرده من وحدة الاسترداد ثم سجّل الصرف من جديد للمريض الصحيح.</div>`;
        }
        loadBills(false);
    }

    // ── v4.13 · FULL EDIT TRAIL (hi_purchase_edit_log): one row per saved edit — who, when, what ──
    let _logWarned = false;
    async function logBillEdit(approvalId, billAt, billDate, changes) {
        try {
            const uid = window.currentUser?.user?.id || null;
            await axios.post(`${SUPABASE_URL}/rest/v1/hi_purchase_edit_log`,
                { approval_id: approvalId, bill_created_at: billAt, bill_date: billDate, edited_by: uid, changes },
                { headers: { ...window.getHeaders(), Prefer: 'return=minimal' } });
        } catch (e) {
            console.warn('edit log not written:', e);
            if (!_logWarned) { _logWarned = true; U.toast('تم حفظ التعديل، لكن سجل التعديلات التفصيلي غير مفعّل — نفّذ ملف hi_purchase_edit_log.sql في قاعدة البيانات', 'warning'); }
        }
    }
    function describeEdit(c) {
        const e = U.escapeHtml, out = [];
        if (!c) return '';
        if (c.moved) out.push(`⇄ نُقلت الفاتورة من الموافقة <b>${e(c.moved[0] || '—')}</b> ← <b>${e(c.moved[1] || '—')}</b>`);
        if (c.date) out.push(`تاريخ الصرف: ${e(c.date[0] || '—')} ← <b>${e(c.date[1])}</b>`);
        (c.added || []).forEach(a => out.push(`➕ إضافة: ${e(a.name)} × ${e(a.qty)} بسعر ${e(money2(a.price))}`));
        (c.removed || []).forEach(a => out.push(`🗑 حذف: ${e(a.name)} × ${e(a.qty)} بسعر ${e(money2(a.price))}`));
        (c.changed || []).forEach(a => out.push(`✏️ ${e(a.name)}:` + (a.qty ? ` الكمية ${e(a.qty[0])} ← <b>${e(a.qty[1])}</b>` : '') + (a.price ? ` السعر ${e(money2(a.price[0]))} ← <b>${e(money2(a.price[1]))}</b>` : '')));
        return out.join(' · ');
    }
    async function loadBillLog(i) {
        const b = _bills[i], box = $('hiBillLog' + i); if (!b || !box) return;
        if (b.log) { box.innerHTML = b.log; return; }
        if (!b.edit) { box.innerHTML = ''; return; }                                   // never edited → nothing to trace
        box.innerHTML = '<div class="pe-hint">جارٍ تحميل سجل التعديلات…</div>';
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/hi_purchase_edit_log?select=edited_by,edited_at,changes&approval_id=eq.${U.intId(b.approvalId)}` +
                `&bill_created_at=eq.${encodeURIComponent(b.at)}&order=edited_at.asc,id.asc&limit=200`, { headers: window.getHeaders() });
            const rows = r.data || [];
            const users = await AUD.userNames(rows.map(x => x.edited_by));
            const e = U.escapeHtml;
            b.log = `<div class="hb-logt">🧾 سجل التعديلات (${rows.length})</div>` + (rows.length
                ? rows.map((x, k) => `<div class="hb-logr"><b>${k + 1}.</b> <span class="hb-lw">${e((x.edited_by && users[String(x.edited_by)]) || '—')}</span> <span class="hb-m">${e(AUD.cairoTime(x.edited_at))}</span> — ${describeEdit(x.changes) || 'تعديل'}</div>`).join('')
                : '<div class="hb-m">لا توجد تفاصيل مسجّلة لتعديلات هذه الفاتورة (قد تكون عُدّلت قبل تفعيل السجل). آخر تعديل ظاهر أعلاه.</div>');
        } catch (er) {
            console.warn('edit log read failed:', er);
            b.log = '<div class="hb-m">سجل التعديلات التفصيلي غير مفعّل بعد (نفّذ hi_purchase_edit_log.sql) — المعروض أعلاه هو آخر تعديل فقط.</div>';
        }
        box.innerHTML = b.log;
    }

    // ══ v4.18 · MOVE A SAVED BILL TO ANOTHER APPROVAL OF THE SAME PATIENT ══
    // Only the approval_id of the bill's lines changes (date, items, quantities, prices, creator, created_at stay) → the bill keeps its identity.
    // Allowed targets: other approvals of the SAME patient, never a cancelled one; non-admins: only approvals still valid on the bill's dispensing date.
    function closeMoveBill() { const o = $('hiMvOverlay'); if (o) o.remove(); }
    async function openMoveDialog(b, after) {
        if (!b) return;
        if (!canEditBill(b)) { U.toast('يمكنك نقل فواتيرك فقط', 'warning'); return; }
        if (!b.patientId) { U.toast('تعذر تحديد مريض هذه الفاتورة', 'error'); return; }
        closeMoveBill();
        const e = U.escapeHtml, today = U.localISODate(), admin = isAdminUser();
        const ov = document.createElement('div'); ov.id = 'hiMvOverlay'; ov.dir = 'rtl';
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px';
        ov.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:680px;width:100%;max-height:calc(100vh - 32px);overflow:auto;padding:18px 20px;box-shadow:0 20px 50px rgba(0,0,0,.3);font-size:14px">
            <div style="font-weight:900;font-size:16px;margin-bottom:6px">⇄ نقل الفاتورة إلى موافقة أخرى</div>
            <div style="color:#475569;margin-bottom:10px">المريض: <b>${e(b.patientName || '—')}</b><br>الفاتورة: صرف <b>${e(b.date || '—')}</b> · ${b.lines.length} بند · <b>${e(money2(b.total))}</b><br>الموافقة الحالية: <b>${e(b.approvalNo || ('#' + b.approvalId))}</b></div>
            <div id="hiMvBody" class="pe-hint">جارٍ تحميل موافقات المريض…</div>
            <div style="display:flex;gap:8px;justify-content:flex-start;margin-top:14px">
              <button type="button" id="hiMvOk" class="hb-act" style="background:#16a34a;color:#fff" disabled>✔ نقل الفاتورة</button>
              <button type="button" id="hiMvCancel" class="hb-act">إلغاء</button></div></div>`;
        document.body.appendChild(ov);
        $('hiMvCancel').onclick = closeMoveBill;
        ov.addEventListener('mousedown', ev => { if (ev.target === ov) closeMoveBill(); });
        let targets = [];
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,description,issue_date,expiry_date,status&patient_id=eq.${U.intId(b.patientId)}&order=issue_date.desc,id.desc&limit=200`, { headers: window.getHeaders() });
            targets = (r.data || []).filter(a => String(a.id) !== String(b.approvalId) && !/^(cancel+ed|rejected|deleted)$/i.test(String(a.status || '')));
            if (!admin) targets = targets.filter(a => a.status === 'active' && (!a.expiry_date || a.expiry_date >= (b.date || today)));
        } catch (er) { $('hiMvBody').innerHTML = '<span style="color:#dc2626">تعذر تحميل الموافقات: ' + e(U.errMsg(er)) + '</span>'; return; }
        const _mvCs = await loadClaimStates(targets.map(a => a.id));
        targets = targets.filter(a => !(_mvCs[String(a.id)] && _mvCs[String(a.id)].claimed && !_mvCs[String(a.id)].reopened));       // v4.24: a claimed approval is never a target
        if (!targets.length) { $('hiMvBody').innerHTML = '<span style="color:#b45309">لا توجد موافقة أخرى مناسبة لنفس المريض' + (admin ? '' : ' (سارية في تاريخ هذا الصرف)') + '.</span>'; return; }
        $('hiMvBody').className = '';
        // The approvals are shown as a list INSIDE the dialog (a native <select> popup printed every long description on a single line, outside the dialog,
        // so the approval number / dates / description could not be read). Each card: number + status + dates, then the full description, wrapped.
        const stAr = { active: 'سارية', expired: 'منتهية', sent_to_insurance: 'أُرسلت للتأمين' };
        const card = a => {
            const lab = approvalLabel(a, today), exp = approvalIsExpired(a, today), ext = /_R(\d+)$/i.exec(String(a.approval_number || ''));
            const stTxt = exp ? 'منتهية' : (stAr[a.status] || a.status || '');
            const stCol = exp ? 'background:#fee2e2;color:#991b1b' : (a.status === 'active' ? 'background:#dcfce7;color:#166534' : 'background:#dbeafe;color:#1e40af');
            const desc = clean(a.description || '');
            return `<label class="hi-mv-row" data-id="${e(a.id)}" data-no="${e(a.approval_number || '')}" data-iss="${e(a.issue_date || '')}" data-exp="${e(a.expiry_date || '')}" style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-bottom:1px solid #e2e8f0;cursor:pointer">
              <input type="radio" name="hiMvPick" value="${e(a.id)}" style="margin-top:4px;flex:0 0 auto">
              <div style="flex:1;min-width:0">
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                  <b dir="ltr" style="font-family:ui-monospace,Consolas,monospace;font-size:13px">${e(a.approval_number || ('#' + a.id))}</b>
                  ${ext ? '<span style="padding:1px 8px;border-radius:999px;font-size:11px;font-weight:700;background:#fef3c7;color:#92400e">↪ استكمال R' + e(ext[1]) + '</span>' : ''}
                  <span style="padding:1px 8px;border-radius:999px;font-size:11px;font-weight:700;${stCol}">${e(stTxt)}</span>
                  <span style="font-size:12px;color:#64748b">${e(fmtDMY(a.issue_date))} ← ${e(fmtDMY(a.expiry_date))}</span>
                </div>
                <div style="margin-top:4px;font-size:12.5px;color:${desc ? '#334155' : '#94a3b8'};line-height:1.6;white-space:normal;overflow-wrap:anywhere;word-break:break-word;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden" title="${e(desc)}">${e(desc || 'بدون وصف')}</div>
              </div></label>`;
        };
        $('hiMvBody').innerHTML = '<div style="font-weight:700;margin-bottom:4px">انقل إلى الموافقة:</div>' +
            '<div id="hiMvList" style="max-height:min(46vh,380px);overflow-y:auto;border:1px solid #cbd5e1;border-radius:10px;background:#fff">' + targets.map(card).join('') + '</div>' +
            '<div style="margin-top:8px;color:#b45309;font-size:12.5px">⚠ إذا كانت الفاتورة قد أُدرجت في مطالبة أو تقرير مُرسل، فالنقل لا يحدّثه تلقائيًا. يُسجَّل النقل في سجل تعديلات الفاتورة.</div>';
        const ok = $('hiMvOk'), list = $('hiMvList');
        let chosen = null;
        list.addEventListener('change', ev => {
            const r = ev.target.closest('.hi-mv-row'); if (!r) return;
            chosen = r; ok.disabled = false;
            list.querySelectorAll('.hi-mv-row').forEach(x => { x.style.background = x === r ? '#eef2ff' : ''; });
        });
        ok.onclick = async () => {
            const opt = chosen; if (!opt) return;
            const newId = U.intId(opt.dataset.id), newNo = opt.dataset.no || ('#' + newId), exp = opt.dataset.exp || '';
            { const fp = frameProblem({ issue_date: opt.dataset.iss || '', expiry_date: exp }, [b.date], newNo); if (fp) { U.toast('🚫 لم يتم النقل: ' + fp, 'error'); return; } }
            if (!confirm(`نقل فاتورة صرف ${b.date} (${b.lines.length} بند، ${money2(b.total)})\nمن الموافقة ${b.approvalNo || ('#' + b.approvalId)}\nإلى الموافقة ${newNo}؟`)) return;
            ok.disabled = true; ok.textContent = '⏳ جارٍ النقل...';
            try {
                const ids = b.rows.map(r => U.intId(r.id));
                // advisory: overlapping stay periods of the same service on the target approval
                try {
                    const own = (await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=service_item_id,stay_from,stay_to&id=in.(${ids.join(',')})&stay_from=not.is.null`, { headers: window.getHeaders() })).data || [];
                    if (own.length) {
                        const ex = (await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=service_item_id,stay_from,stay_to&approval_id=eq.${newId}&stay_from=not.is.null&limit=2000`, { headers: window.getHeaders() })).data || [];
                        const ov2 = (x, y) => (x.stay_from < y.stay_to && y.stay_from < x.stay_to) || (x.stay_from === y.stay_from && x.stay_to === y.stay_to);
                        const clash = own.filter(n => ex.some(o => String(o.service_item_id) === String(n.service_item_id) && ov2(o, n)));
                        if (clash.length && !confirm(`⚠ ${clash.length} بند إقامة يتداخل مع فترات مسجلة سابقًا على الموافقة ${newNo} — النقل سيكرر الفوترة. هل تريد المتابعة؟`)) { ok.disabled = false; ok.textContent = '✔ نقل الفاتورة'; return; }
                    }
                } catch (_) { /* column missing / network → advisory only */ }
                const uid = window.currentUser?.user?.id || null;
                const stamp = _histHasAudit() ? { last_edited_by: uid, last_edited_at: new Date().toISOString() } : {};
                const r = await axios.patch(`${SUPABASE_URL}/rest/v1/purchases?id=in.(${ids.join(',')})&approval_id=eq.${U.intId(b.approvalId)}`,
                    { approval_id: newId, ...stamp }, { headers: { ...window.getHeaders(), Prefer: 'return=representation' } });
                const n = (r.data || []).length;
                if (n !== ids.length) throw new Error(`تم نقل ${n} من ${ids.length} سطر فقط (صلاحيات) — راجع الفاتورة`);
                await logBillEdit(newId, b.at || null, b.date || null, { moved: [b.approvalNo || ('#' + b.approvalId), newNo] });
                closeMoveBill();
                U.toast(`تم نقل الفاتورة (${n} سطر) إلى الموافقة ${newNo}`, 'success');
                _billsAt = 0;
                if (after) { try { await after(); } catch (e2) { console.warn('after-move refresh failed', e2); } }
                if (_bills.length) loadBills(true).catch(() => {});
            } catch (er) {
                console.error('move bill error', er);
                U.toast('تعذر نقل الفاتورة: ' + U.errMsg(er), 'error');
                ok.disabled = false; ok.textContent = '✔ نقل الفاتورة';
            }
        };
    }

    // «⇄ نقل الصرف» inside the history panel of the chosen approval (next to «صرف جديد من هذا الصرف» / «تعديل هذا الصرف نفسه»)
    function moveHistBill(gi) {
        const g = _histGroups[gi]; if (!g) return;
        if (_edit) { U.toast('أنت في وضع تعديل صرف — احفظه أو ألغِه (✖ إلغاء التعديل) قبل النقل', 'warning'); return; }
        const sel = $('purchaseApproval'), aid = sel && sel.value; if (!aid) return;
        const opt = sel.options[sel.selectedIndex];
        const b = { patientId: _curPatient ? _curPatient.id : window.selectedPatientForPurchase, patientName: _curPatient ? _curPatient.name : '',
            approvalId: aid, approvalNo: (opt && opt.dataset.no) || '', date: g.date, at: g.at, rows: g.rows, lines: g.rows, mine: !!g.mine,
            total: g.rows.reduce((a, r) => a + pnum(r.qty) * pnum(r.price), 0) };
        openMoveDialog(b, async () => { _copyFrom = null; editBanner(); await loadHistoryPanel(String(aid)); });
    }

    function canEditBill(b) { return !!(b && (b.mine || isAdminUser())); }
    function billDetail(b, i) {
        const e = U.escapeHtml;
        return `<table class="hb-dt"><thead><tr><th>اسم الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th><th>أُضيف بواسطة</th><th>آخر تعديل للسطر</th></tr></thead><tbody>` +
            b.lines.map(l => `<tr><td>${e(l.name)}</td><td class="c"><b>${e(l.qty)}</b></td><td class="c">${e(money2(l.price))}</td><td class="c"><b>${e(money2(l.qty * l.price))}</b></td>` +
                `<td class="c${l.by !== b.by ? ' hb-diff' : ''}">${e(l.by)}</td><td class="c">${l.edAt ? e(l.edBy || '—') + ' · ' + e(AUD.cairoTime(l.edAt)) : '—'}</td></tr>`).join('') +
            `</tbody></table><div class="hb-log" id="hiBillLog${i}"></div>`;
    }
    // Click-to-copy national ID button (same behaviour as the SMC submissions module)
    function nidBtn(nid) {
        const v = String(nid == null ? '' : nid).trim();
        if (!v || v === '—' || v === '-') return '—';
        const safe = U.escapeHtml(v);
        return `<button type="button" onclick="event.stopPropagation(); hiDispCopyNid(this)" data-value="${safe}" title="نسخ الرقم القومي" style="display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:6px;border:1px solid #e2e8f0;background:#f1f5f9;color:#334155;font-family:monospace;font-size:11px;font-weight:600;cursor:pointer">⧉ ${safe}</button>`;
    }
    window.hiDispCopyNid = function (btn) {
        const value = (btn && btn.dataset && btn.dataset.value) || '';
        if (!value) return;
        const toast = (m, t) => { if (U && U.toast) U.toast(m, t); else if (window.showToast) window.showToast(m, t); };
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
    function billRow(b, i) {
        const e = U.escapeHtml, at = String(AUD.cairoTime(b.at) || '').split(' ');
        return `<tr class="hb-r${b.mine ? ' mine' : ''}" data-hb="toggle" data-bi="${i}">
            <td class="c hb-nw">${e(at[0] || '—')}<div class="hb-s">${e(at[1] || '')}</div></td>
            <td><div class="hb-pt">${e(b.patientName || '—')}</div><div class="hb-s">${b.fileNo ? 'ملف ' + e(b.fileNo) : ''}</div></td>
            <td class="c hb-nw">${nidBtn(b.nid)}</td>
            <td class="c hb-nw">${e(b.approvalNo || '—')}</td>
            <td class="c hb-nw">${e(b.date || '—')}</td>
            <td class="c">${b.lines.length}</td>
            <td class="c hb-nw"><b>${e(money2(b.total))}</b></td>
            <td class="c">${b.mine ? '<span class="hb-me">أنا</span>' : e(b.by)}</td>
            <td class="c">${b.edit ? `<span class="hb-pill">عُدّلت</span><div class="hb-s">${e(b.edit.by || '—')} · ${e(AUD.cairoTime(b.edit.at))}</div>` : '<span class="hb-s">—</span>'}</td>
            <td class="c hb-nw">${canEditBill(b) ? `<button type="button" class="hb-act" data-hb="edit" data-bi="${i}">تعديل</button>` : '<span class="hb-s">عرض فقط</span>'}</td>
          </tr>
          <tr class="hb-dr" id="hiBillDR${i}" style="display:none"><td colspan="10"><div id="hiBillBody${i}">${billDetail(b, i)}</div></td></tr>`;
    }
    function billsView() {
        const q = norm(_billsQ || '');
        const idx = _bills.map((b, i) => i).filter(i => {
            const b = _bills[i];
            if (_billsMine) { if (!b.mine) return false; } else if (_billsUser && b.by !== _billsUser) return false;
            if (q && !norm([b.patientName, b.nid, b.fileNo, b.approvalNo].join(' ')).includes(q)) return false;
            const d = _billsDateBy === 'date' ? String(b.date || '') : String(AUD.cairoTime(b.at) || '').slice(0, 10);
            if (_billsFrom && d < _billsFrom) return false;
            if (_billsTo && d > _billsTo) return false;
            return true;
        });
        const k = _billsSort.k, dir = _billsSort.d;
        const key = b => k === 'date' ? String(b.date || '') : k === 'patient' ? norm(b.patientName) : k === 'total' ? b.total : k === 'by' ? norm(b.by) : String(b.at || '');
        idx.sort((x, y) => {
            const A = _bills[x], B = _bills[y];
            if (k === 'mine' && A.mine !== B.mine) return A.mine ? -1 : 1;
            const ka = key(A), kb = key(B), c = ka < kb ? -1 : ka > kb ? 1 : 0;
            return (k === 'mine' ? 0 : dir * c) || String(B.at || '').localeCompare(String(A.at || ''));
        });
        return idx;
    }
    function renderBillsList() {
        if (!$('hiBillsList')) return;
        const us = $('hiBillsUser');                                                    // users who created at least one of the loaded bills
        if (us) { const names = [...new Set(_bills.map(b => b.by).filter(n => n && n !== '—'))].sort((a, b) => a.localeCompare(b, 'ar'));
            us.innerHTML = '<option value="">كل المستخدمين</option>' + names.map(n => `<option value="${U.escapeHtml(n)}">${U.escapeHtml(n)}</option>`).join(''); us.value = names.includes(_billsUser) ? _billsUser : ''; if (us.value !== _billsUser) _billsUser = ''; us.disabled = _billsMine; }
        const idx = billsView();
        const pages = Math.max(1, Math.ceil(idx.length / _billsSize)); if (_billsPage >= pages) _billsPage = pages - 1; if (_billsPage < 0) _billsPage = 0;
        const from = _billsPage * _billsSize, shown = idx.slice(from, from + _billsSize);
        const cnt = $('hiBillsCount'); if (cnt) cnt.textContent = `(${idx.length}${idx.length !== _bills.length ? ' من ' + _bills.length : ''})`;
        const th = (k, label) => `<th class="hb-sortable" data-hb="sort" data-k="${k}">${label}${_billsSort.k === k ? `<span class="hb-ar">${_billsSort.d > 0 ? '▲' : '▼'}</span>` : ''}</th>`;
        const sel = $('hiBillsSort'); if (sel) sel.value = SORTS.some(x => x[0] === _billsSort.k + ':' + _billsSort.d) ? _billsSort.k + ':' + _billsSort.d : sel.value;
        paintBills(`<div class="hb-wrap"><table class="hb-t"><thead><tr>
            ${th('at', 'تاريخ التسجيل')}${th('patient', 'المريض')}<th>الرقم القومي</th><th>الموافقة</th>${th('date', 'تاريخ الصرف')}<th>البنود</th>${th('total', 'الإجمالي')}${th('by', 'المستخدم')}<th>آخر تعديل</th><th>إجراءات</th>
          </tr></thead><tbody>` +
            (shown.length ? shown.map(i => billRow(_bills[i], i)).join('') : `<tr><td colspan="10" class="hb-empty">${_bills.length ? 'لا توجد فواتير مطابقة للفلاتر' : 'لا توجد فواتير صرف بعد'}</td></tr>`) +
            `</tbody></table></div>
          <div class="hb-pager"><span>${idx.length ? `عرض ${from + 1}–${from + shown.length} من ${idx.length}` : ''}</span>
            <span><button type="button" class="hb-btn" data-hb="prev" ${_billsPage <= 0 ? 'disabled' : ''}>السابق ›</button> <span class="hb-s">صفحة ${_billsPage + 1} / ${pages}</span> <button type="button" class="hb-btn" data-hb="next" ${_billsPage >= pages - 1 ? 'disabled' : ''}>‹ التالي</button></span>
            <select id="hiBillsSize" title="عدد الصفوف">${[25, 50, 100].map(n => `<option value="${n}"${n === _billsSize ? ' selected' : ''}>${n} صف</option>`).join('')}</select></div>`);
    }

    // open one bill for editing: patient → approval → that bill's lines in the cart (the v4.4 «✏️ تعديل هذا الصرف نفسه» path), patient + approval locked
    async function openBillForEdit(i) {
        const b = _bills[i];
        if (!b) return;
        if (!canEditBill(b)) { U.toast('يمكنك تعديل فواتيرك فقط', 'warning'); return; }
        if (!b.patientId) { U.toast('تعذر تحديد مريض هذه الفاتورة', 'error'); return; }
        U.toast('جارٍ فتح الفاتورة للتعديل…', 'info');
        await selectPatientForPurchase(b.patientId, b.patientName, b.nid);
        if (String(window.selectedPatientForPurchase) !== String(b.patientId)) return;               // the unsaved-cart question was answered «no»
        const sel = $('purchaseApproval'); if (!sel) return;
        if (!Array.from(sel.options).some(o => o.value === String(b.approvalId))) {                  // an expired approval is not in the list for ordinary users — keep it selectable for this bill
            const o = document.createElement('option'); o.value = String(b.approvalId); o.textContent = b.approvalNo || ('#' + b.approvalId); sel.appendChild(o);
        }
        sel.value = String(b.approvalId);
        onApprovalChange();
        await loadHistoryPanel(String(b.approvalId));
        const hb = document.querySelector('[data-act="togglehist"]'); if (hb) hb.textContent = '🔼 إخفاء الصرف السابق';
        const gi = _histGroups.findIndex(g => g.date === b.date && g.at === b.at);
        if (gi < 0) { U.toast('تعذر العثور على هذه الفاتورة في سجل الموافقة — حدّث القائمة وأعد المحاولة', 'error'); goStart(); return; }
        recallPurchases(gi, 'edit');
        if (_edit) { _fromList = true; editBanner(); }
    }
    function goStart() {                                    // back to the empty screen (patient closed, list reloaded, cursor in the patient search)
        _fromList = false; _edit = null; _copyFrom = null; editBanner();
        window.cartItems = []; _lastVariant = ''; renderCartTable();
        const f = $('purchaseForm'); if (f) f.classList.add('hidden');
        const ps = $('purchasePatientSearch'); if (ps) { ps.value = ''; ps.dataset.picked = ''; }
        resetDispenseDate();
        const ap = $('purchaseApproval'); if (ap) ap.innerHTML = '<option value="">اختر الموافقة</option>';
        if ($('approvalDescription')) $('approvalDescription').innerText = '';
        resetHistory('');
        if ($('hiInsuranceBar')) $('hiInsuranceBar').innerHTML = '';
        hideQuote();
        window.selectedPatientForPurchase = null; _curPatient = null; _ptLastTerm = ''; _ptActive = -1; _billsAt = 0;
        renderStartPanel(); focusPatientSearch();
    }
    document.addEventListener('click', ev => {
        const t = ev.target && ev.target.closest && ev.target.closest('[data-hb]'); if (!t) return;
        const a = t.dataset.hb, bi = parseInt(t.dataset.bi, 10);
        if (a === 'edit') { ev.stopPropagation(); openBillForEdit(bi); return; }
        if (a === 'toggle') { const dr = $('hiBillDR' + bi); if (dr) { const open = dr.style.display === 'none'; dr.style.display = open ? 'table-row' : 'none'; t.classList.toggle('open', open); if (open) loadBillLog(bi); } return; }
        if (a === 'sort') { const k = t.dataset.k; _billsSort = _billsSort.k === k ? { k, d: -_billsSort.d } : { k, d: (k === 'patient' || k === 'by') ? 1 : -1 }; _billsPage = 0; renderBillsList(); return; }
        if (a === 'prev') { _billsPage--; renderBillsList(); return; }
        if (a === 'next') { _billsPage++; renderBillsList(); return; }
        if (a === 'reload') { loadBills(true); return; }
        if (a === 'resetf') {
            _billsQ = ''; _billsMine = false; _billsUser = ''; _billsDateBy = 'at'; _billsFrom = ''; _billsTo = ''; _billsSort = { k: 'at', d: -1 }; _billsPage = 0;
            ['hiBillsQ', 'hiBillsFrom', 'hiBillsTo'].forEach(id => { if ($(id)) $(id).value = ''; });
            if ($('hiBillsMine')) $('hiBillsMine').checked = false; if ($('hiBillsDateBy')) $('hiBillsDateBy').value = 'at'; if ($('hiBillsSort')) $('hiBillsSort').value = 'at:-1';
            renderBillsList();
        }
    });
    document.addEventListener('input', ev => { if (ev.target && ev.target.id === 'hiBillsQ') { _billsQ = ev.target.value; _billsPage = 0; renderBillsList(); } });
    document.addEventListener('change', ev => {
        const t = ev.target; if (!t || !t.id) return;
        if (t.id === 'hiBillsMine')   { _billsMine = t.checked; _billsPage = 0; renderBillsList(); }
        else if (t.id === 'hiBillsUser')   { _billsUser = t.value; _billsPage = 0; renderBillsList(); }
        else if (t.id === 'hiBillsDateBy') { _billsDateBy = t.value; _billsPage = 0; renderBillsList(); }
        else if (t.id === 'hiBillsFrom')   { _billsFrom = t.value; _billsPage = 0; renderBillsList(); }
        else if (t.id === 'hiBillsTo')     { _billsTo = t.value; _billsPage = 0; renderBillsList(); }
        else if (t.id === 'hiBillsSort')   { const [k, d] = t.value.split(':'); _billsSort = { k, d: parseInt(d, 10) }; _billsPage = 0; renderBillsList(); }
        else if (t.id === 'hiBillsSize')   { _billsSize = parseInt(t.value, 10) || 25; _billsPage = 0; renderBillsList(); }
    });
    document.addEventListener('click', ev => {                                  // collapse / expand the shortcuts + counters above the table
        const g = ev.target && ev.target.closest && ev.target.closest('[data-hs-tg]'); if (!g) return;
        const on = storageGet('hiStartCompact') !== '1'; storageSet('hiStartCompact', on ? '1' : '0');
        const box = $('hiStart'); if (box) box.classList.toggle('hs-compact', on);
        g.textContent = on ? '▼ إظهار الاختصارات والإحصاء' : '▲ إخفاء الاختصارات والإحصاء';
    });

    function injectKeyStyles() {
        if ($('hiKeyStyle')) return;
        const st = document.createElement('style'); st.id = 'hiKeyStyle';
        st.textContent = `
        #purchasePatientResults .pe-patient-row.hi-act{background:#eef2ff;box-shadow:inset 0 0 0 2px #818cf8}
        #purchasePatientResults:hover:not(.hi-kb) .pe-patient-row.hi-act:not(:hover){background:transparent;box-shadow:none}
        #purchasePatientResults .pe-patient-row:hover{background:#eef2ff;box-shadow:inset 0 0 0 2px #818cf8}
        #hiBills{margin-top:16px}
        #hiBills .hb-bar{margin-bottom:10px}
        #hiBills .hb-title{font-size:16px;font-weight:800;color:#0f172a;margin-bottom:8px}
        #hiBills .hb-title small{font-weight:700;font-size:12.5px;color:#64748b;margin-inline-start:6px}
        #hiBills .hb-filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
        #hiBills .hb-filters input[type=text]{flex:1;min-width:230px}
        #hiBills .hb-filters input,#hiBills .hb-filters select,#hiBills #hiBillsSize{border:1px solid #d1d5db;border-radius:8px;padding:6px 10px;font-size:12.5px;background:#fff;color:#111827}
        #hiBills .hb-filters input:focus,#hiBills .hb-filters select:focus{outline:none;border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.14)}
        #hiBills .hb-lbl{font-size:12px;color:#64748b}
        #hiBills .hb-chk{display:inline-flex;gap:5px;align-items:center;font-size:12.5px;font-weight:700;color:#334155;cursor:pointer;background:#eef2ff;border:1px solid #c7d2fe;border-radius:8px;padding:5px 10px}
        #hiBills .hb-chk input{width:auto;padding:0}
        #hiBills .hb-btn{border:1px solid #d1d5db;background:#fff;border-radius:8px;padding:5px 12px;font-size:12.5px;font-weight:700;color:#334155;cursor:pointer}
        #hiBills .hb-btn:hover:not(:disabled){background:#f3f4f6}
        #hiBills .hb-btn:disabled{opacity:.45;cursor:default}
        #hiBills .hb-wrap{max-height:52vh;overflow:auto;background:#fff;border:1px solid #e5e7eb;border-radius:10px}
        #hiBills .hb-t{width:100%;border-collapse:collapse;font-size:13px;color:#111827}
        #hiBills .hb-t th{position:sticky;top:0;z-index:1;background:#f9fafb;border:1px solid #e5e7eb;padding:10px 8px;font-weight:800;text-align:center;white-space:nowrap}
        #hiBills .hb-t td{border:1px solid #eef0f3;padding:8px;vertical-align:middle}
        #hiBills .hb-t .c{text-align:center}
        #hiBills .hb-nw{white-space:nowrap}
        #hiBills .hb-sortable{cursor:pointer;user-select:none}
        #hiBills .hb-sortable:hover{background:#eef2ff}
        #hiBills .hb-ar{margin-inline-start:4px;color:#4f46e5;font-size:10px}
        #hiBills .hb-r{cursor:pointer}
        #hiBills .hb-r:hover td{background:#f8fafc}
        #hiBills .hb-r.mine td{background:#f5f7ff}
        #hiBills .hb-r.mine td:first-child{box-shadow:inset -3px 0 0 #6366f1}
        #hiBills .hb-r.open td{background:#eef2ff}
        #hiBills .hb-pt{font-weight:800}
        #hiBills .hb-s{font-size:11.5px;color:#6b7280}
        #hiBills .hb-me{display:inline-block;background:#e0e7ff;color:#3730a3;border-radius:999px;padding:2px 10px;font-size:11.5px;font-weight:800}
        #hiBills .hb-pill{display:inline-block;background:#fef3c7;color:#92400e;border-radius:999px;padding:2px 10px;font-size:11.5px;font-weight:800}
        #hiBills .hb-act{border:0;background:#e0e7ff;color:#3730a3;border-radius:8px;padding:5px 16px;font-size:12.5px;font-weight:800;cursor:pointer}
        #hiBills .hb-act:hover{background:#c7d2fe}
        #hiBills .hb-empty{text-align:center;color:#6b7280;padding:28px!important}
        #hiBills .hb-dr>td{background:#fcfcfd!important;padding:10px 14px!important}
        #hiBills .hb-dt{width:100%;font-size:12.5px;border-collapse:collapse;background:#fff}
        #hiBills .hb-dt th{position:static;background:#f9fafb;border:1px solid #e5e7eb;padding:5px 8px;font-weight:700;color:#475569;white-space:nowrap}
        #hiBills .hb-dt td{border:1px solid #eef0f3;padding:5px 8px;background:#fff!important}
        #hiBills .hb-diff{color:#b45309;font-weight:800}
        #hiBills .hb-log{margin-top:10px}
        #hiBills .hb-logt{font-size:12.5px;font-weight:800;color:#334155;margin-bottom:4px}
        #hiBills .hb-logr{font-size:12.5px;color:#334155;padding:5px 8px;border-inline-start:3px solid #f59e0b;background:#fffbeb;border-radius:6px;margin-bottom:4px;line-height:1.8}
        #hiBills .hb-lw{font-weight:800;color:#92400e}
        #hiBills .hb-m{color:#6b7280;font-size:12px}
        #hiBills .hb-pager{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-top:8px;font-size:12.5px;color:#475569}
        #hiBills .hb-note{margin-top:10px;font-size:12px;color:#64748b;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;padding:8px 12px}
        #hiStart.hs-compact .hs-grid,#hiStart.hs-compact .hs-flow,#hiStart.hs-compact .hs-sub{display:none}
        #hiStart .hs-tg{margin-inline-start:12px;border:1px solid #c7d2fe;background:#fff;border-radius:8px;padding:3px 10px;font-size:11.5px;font-weight:700;color:#4338ca;cursor:pointer}
        #purchasePatientSearch.hi-locked,#purchaseApproval:disabled{background:#f1f5f9!important;color:#64748b;cursor:not-allowed}
        #hiStart{margin-top:16px}
        #hiStart kbd{display:inline-block;min-width:22px;padding:1px 7px;border:1px solid #cbd5e1;border-bottom-width:2px;border-radius:7px;background:#f8fafc;font:700 12px/1.6 ui-monospace,Consolas,monospace;color:#334155;text-align:center}
        #hiStart .hs-hero{background:linear-gradient(135deg,#eef2ff,#f5f3ff);border:1px solid #c7d2fe;border-radius:18px;padding:18px 20px}
        #hiStart .hs-title{font-size:18px;font-weight:800;color:#3730a3}
        #hiStart .hs-sub{margin-top:6px;font-size:13.5px;color:#475569;line-height:1.9}
        #hiStart .hs-flow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px;font-size:12.5px;font-weight:700;color:#334155}
        #hiStart .hs-flow span{background:#fff;border:1px solid #e0e7ff;border-radius:999px;padding:5px 12px}
        #hiStart .hs-flow i{font-style:normal;color:#a5b4fc}
        #hiStart .hs-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-top:14px}
        #hiStart .hs-card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:14px 16px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
        #hiStart .hs-h{font-size:13px;font-weight:800;color:#334155;margin-bottom:10px}
        #hiStart .hs-h small{font-weight:600;color:#94a3b8}
        #hiStart .hs-stats{display:flex;gap:10px}
        #hiStart .hs-stats div{flex:1;background:#f8fafc;border-radius:12px;padding:8px 6px;text-align:center}
        #hiStart .hs-stats b{display:block;font-size:18px;color:#0f172a}
        #hiStart .hs-stats span{font-size:11.5px;color:#64748b}
        #hiStart .hs-last{margin-top:10px;font-size:12px;color:#64748b}
        #hiStart .hs-rec{display:flex;flex-wrap:wrap;gap:6px}
        #hiStart .hs-chip{border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:999px;padding:5px 12px;font-size:12.5px;font-weight:700;cursor:pointer}
        #hiStart .hs-chip:hover{background:#e0e7ff}
        #hiStart .hs-keys{width:100%;font-size:12.5px;color:#475569;border-collapse:collapse}
        #hiStart .hs-keys td{padding:4px 0;vertical-align:middle}
        #hiStart .hs-keys td:first-child{white-space:nowrap;padding-inline-end:12px}
        `;
        document.head.appendChild(st);
    }

    document.addEventListener('click', ev => {
        const c = ev.target && ev.target.closest && ev.target.closest('#hiStart .hs-chip'); if (c) pickRecent(parseInt(c.dataset.hs, 10));
    });
    document.addEventListener('input', ev => { if (ev.target && ev.target.id === 'purchasePatientSearch') _ptActive = -1; });
    document.addEventListener('mouseover', ev => { _ptHover = !!(ev.target && ev.target.closest && ev.target.closest('#purchasePatientResults')); });
    let _mx = -1, _my = -1;
    document.addEventListener('mousemove', ev => {                      // only a REAL mouse move changes the highlight (a list re-draw under a still mouse must not), and it never scrolls
        if (ev.clientX === _mx && ev.clientY === _my) return;
        _mx = ev.clientX; _my = ev.clientY;
        { const b = $('purchasePatientResults'); if (b) b.classList.remove('hi-kb'); }      // the mouse is in charge again
        const r = ev.target && ev.target.closest && ev.target.closest('#purchasePatientResults .pe-patient-row');
        if (r) { const rows = ptRows(), k = rows.indexOf(r); if (k >= 0 && k !== _ptActive) ptSetActive(k, true); }
    });

    document.addEventListener('keydown', ev => {
        const t = ev.target, k = ev.key;
        if (t && t.id === 'purchasePatientSearch') {
            if (k === 'ArrowDown')      { if (ptRows().length) { ev.preventDefault(); ptSetActive(_ptActive + 1); } return; }
            if (k === 'ArrowUp')        { if (ptRows().length) { ev.preventDefault(); ptSetActive(_ptActive - 1); } return; }
            if (k === 'Enter')          { ev.preventDefault(); ptEnter(); return; }
            if (k === 'Escape')         { const r = $('purchasePatientResults'); if (r) r.classList.add('hidden'); return; }
        }
        // v4.16: Tab on the approval box is handled by the window-level listener below (hiApprovalTab)
        if (t && t.id === 'purchaseApproval' && k === 'Enter') { ev.preventDefault(); if (t.value && window.hiFocusDate) window.hiFocusDate(); return; }
        if (k === 'F2' && isShown($('purchasePatientSearch'))) { ev.preventDefault(); focusPatientSearch(); return; }
        if (k === 'F4' && isShown($('serviceItemSearchInput'))) { ev.preventDefault(); focusItemSearch(); return; }
        if (k === 'F3' && !ev.ctrlKey && !ev.altKey && !ev.metaKey && isShown($('hiDateSegs'))) { ev.preventDefault(); if (window.hiFocusDate) window.hiFocusDate(); return; }   // F3 = jump straight to the MONTH part of the dispensing date
        if (k === 'Enter' && (ev.ctrlKey || ev.metaKey) && isShown($('purchaseForm'))) {
            ev.preventDefault();
            const pending = $('selectedServiceItemId') && $('selectedServiceItemId').value;
            if (pending) { U.toast('صنف مُختار لم يُضف للسلة — اضغط Enter في الكمية لإضافته، أو امسح خانة البحث، ثم Ctrl+Enter للحفظ', 'warning'); return; }
            submitMultiPurchase(); return;
        }
        if (ev.altKey && !ev.ctrlKey && !ev.metaKey) {
            const m = /^(?:Digit|Numpad)([1-9])$/.exec(ev.code || '');
            if (m && isShown($('purchasePatientSearch')) && $('purchaseForm') && $('purchaseForm').classList.contains('hidden')) { ev.preventDefault(); pickRecent(parseInt(m[1], 10) - 1); }
        }
    }, true);

    // v4.16 · APPROVAL → TAB → ITEM SEARCH (restored + hardened)
    //   Registered on WINDOW in the capture phase so no other keydown handler can swallow it first.
    //   • Tab on the approval box (patient already chosen) jumps straight to the item-search box.
    //   • If the approval box still shows the placeholder but the patient has exactly ONE approval, Tab picks it and goes on.
    //   • The jump retries once after 60 ms in case something else grabbed focus meanwhile.
    function jumpToItemSearch() {
        const i = $('serviceItemSearchInput'); if (!i) return false;
        focusItemSearch();
        if (document.activeElement !== i) { try { i.focus(); i.select(); } catch (_) { /* ignore */ } }
        setTimeout(() => { if (document.activeElement !== i) { try { i.focus(); i.select(); } catch (_) { /* ignore */ } } }, 60);
        return true;
    }
    window.addEventListener('keydown', ev => {
        if (ev.key !== 'Tab' || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return;
        const t = ev.target;
        if (!t || t.id !== 'purchaseApproval' || !window.selectedPatientForPurchase) return;
        if (!t.value) {                                                      // nothing chosen: auto-pick the only real approval, otherwise leave Tab alone
            const real = Array.from(t.options || []).filter(o => o.value && !o.disabled && !o.dataset.locked);
            if (real.length !== 1) return;
            t.value = real[0].value;
        }
        const dd = $('approvalDescription'); if (!dd || !dd.innerHTML) onApprovalChange();   // arrow-key choice not processed yet
        ev.preventDefault(); ev.stopPropagation();
        jumpToItemSearch();
    }, true);

    // focus the patient search whenever this screen becomes visible (and nothing else is being typed in)
    function watchPatientSearch() {
        const i = $('purchasePatientSearch'); if (!i || i.dataset.hiWatch) return;
        i.dataset.hiWatch = '1';
        const kick = () => {
            if (!isShown(i) || window.selectedPatientForPurchase) return;
            const ae = document.activeElement;
            if (!ae || !/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae === i) focusPatientSearch();
        };
        if ('IntersectionObserver' in window) new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) setTimeout(kick, 60); }).observe(i);
        kick();
    }
    function initKeyboardFlow() { injectKeyStyles(); renderStartPanel(); watchPatientSearch(); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initKeyboardFlow); else initKeyboardFlow();
    setTimeout(initKeyboardFlow, 800);                                  // in case the screen markup is injected after this script runs

    // manual refresh (button under the category cards) — also useful right after running a catalogue migration
    async function refreshServiceCatalog() {
        const bar = $('hiTypeBar');
        if (bar) { const m = bar.querySelector('.pe-catmeta'); if (m) m.textContent = 'جارٍ التحديث…'; }
        _lastRenderKey = null;
        try { await ensureCatalog(true); U.toast(`تم تحديث القائمة: ${(window.allServiceItemsForSearch || []).length} صنف`, 'success'); }
        catch (e) { renderTypeBar(); U.toast('تعذر تحديث القائمة: ' + U.errMsg(e), 'error'); }
    }

    // Expose functions globally (names unchanged — index.html inline handlers keep working)
    window.searchPatientsForPurchase  = searchPatientsForPurchase;
    window.selectPatientForPurchase   = selectPatientForPurchase;
    window.onApprovalChange           = onApprovalChange;
    window.showServiceItemsDropdown   = showServiceItemsDropdown;
    window.filterServiceItemsDropdown = filterServiceItemsDropdown;
    window.selectServiceItem          = selectServiceItem;
    window.addItemToCart              = addItemToCart;
    window.renderCartTable            = renderCartTable;
    window.removeCartItem             = removeCartItem;
    window.submitMultiPurchase        = submitMultiPurchase;
    window.refreshServiceCatalog      = refreshServiceCatalog;

    injectStyles();
    unlockPrice();
    relabelDispenseDate();
    updateReady();
    console.log('✅ Purchases Enhanced module loaded (v4.8 — most-used items first in search, v4.7 — one-click bundles + mandatory dispensing date, v4.4 — recall & edit past dispensing, v4.3 — wildcard search, on-demand previous dispensings, v4.2: one-off «صنف آخر», stay periods, admin late purchases, past-entries dialog, unified categories, compound-price steps, guided UI)');
})();
