/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «صرف جديد» · formerly purchases-enhanced.js ══ */
/**
 * Purchases Enhanced Module — Multi-item dispensing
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
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const $ = id => document.getElementById(id);
    const MAX_DROPDOWN = 60;
    const PAGE = 1000;          // the API never returns more than this per request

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
        return Object.keys(_typeNames).map(id => ({ id, name: _typeNames[id], label: catUI(_typeNames[id]).label, order: _typeOrder[id] == null ? 999 : _typeOrder[id] }))
            .sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label, 'ar'));
    }
    const STAY_TYPE_NAMES = ['رسوم اقامه'];                       // service_types.type_name whose services may carry a from–to period
    const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
    let _custom = false;                                          // true while «صنف آخر» is the selected entry

    let _submitting = false;
    let _typeFilter = '';       // '' = all categories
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
    const isStayItem = it => !!it && STAY_TYPE_NAMES.includes(String(it._type || '').trim());
    function isoToUtc(d) { const m = ISO_RE.test(d || '') ? d.split('-').map(Number) : null; return m ? Date.UTC(m[0], m[1] - 1, m[2]) : NaN; }
    // days of stay: to − from (the discharge day is not a day of stay); «شامل» also counts the discharge day; a same-day stay counts as 1
    function stayDays(from, to, inclusive) {
        const a = isoToUtc(from), b = isoToUtc(to);
        if (isNaN(a) || isNaN(b) || b < a) return 0;
        return Math.max(1, Math.round((b - a) / 86400000) + (inclusive ? 1 : 0));
    }
    function storageGet(k) { try { return window.localStorage.getItem(k); } catch (_) { return null; } }
    function storageSet(k, v) { try { window.localStorage.setItem(k, v); } catch (_) { /* private mode — ignore */ } }

    function effPrice(r) {
        const pub = U.num(r.public_price), hi = U.num(r.hi_price);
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
    const approvalIsExpired = (a, today) => !!a && (a.status !== 'active' || (a.expiry_date && a.expiry_date < today));

    function relabelDispenseDate() {
        const inp = $('purchaseDate'); if (!inp) return;
        let lb = document.querySelector('label[for="purchaseDate"]');
        if (!lb && inp.parentNode) lb = inp.parentNode.querySelector('label');
        if (lb && !lb.dataset.hiRelabeled) {
            lb.textContent = 'تاريخ الصرف الفعلي (يُطبَّق على كل البنود — ويمكن تحديد تاريخ مختلف لأي بند من السلة)';
            lb.dataset.hiRelabeled = '1';
        }
    }

    let _histSeq = 0;
    async function fetchPurchaseHistory(approvalId) {
        const H = { headers: window.getHeaders() };
        const hq = cols => `${SUPABASE_URL}/rest/v1/purchases?select=${cols}` +
            `&approval_id=eq.${U.intId(approvalId)}&order=service_date.desc,id.desc&limit=1000`;
        let rows;
        try { rows = (await axios.get(hq('id,service_item_id,quantity,unit_price,service_date,created_by,created_at,custom_item_name,custom_type_id,stay_from,stay_to'), H)).data || []; }
        catch (e) { if (e?.response?.status !== 400) throw e; rows = (await axios.get(hq('id,service_item_id,quantity,unit_price,service_date,created_by,created_at'), H)).data || []; }   // columns not migrated yet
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
        // submitting users (best effort — falls back to a short uid)
        const users = {};
        const uids = [...new Set(rows.map(r => r.created_by).filter(Boolean))];
        if (uids.length && USER_TABLE) {
            try {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/${USER_TABLE}?select=*&id=in.(${uids.join(',')})&limit=1000`, H);
                (r.data || []).forEach(u => { users[u.id] = USER_NAME_COLS.map(c => u[c]).find(Boolean) || ''; });
            } catch (e) { console.warn('history: user names lookup failed', e); }
        }
        return rows.map(r => ({
            item: (r.custom_item_name ? clean(r.custom_item_name) + ' (صنف آخر' + (_typeNames[String(r.custom_type_id)] ? ' · ' + catUI(_typeNames[String(r.custom_type_id)]).label : '') + ')'
                   : (names[r.service_item_id] || ('#' + r.service_item_id))) +
                (r.stay_from && r.stay_to ? ` — إقامة ${r.stay_from} ← ${r.stay_to}` : ''),
            qty: r.quantity, price: r.unit_price, date: r.service_date,
            at: r.created_at,
            by: r.created_by ? (users[r.created_by] || ('مستخدم ' + String(r.created_by).slice(0, 8))) : '—'
        }));
    }

    function closeHistoryDialog() { const d = $('hiHistOverlay'); if (d) d.remove(); }
    async function showApprovalHistory(approvalId) {
        closeHistoryDialog();
        if (!approvalId) return;
        const my = ++_histSeq;
        let rows;
        try { rows = await fetchPurchaseHistory(approvalId); }
        catch (e) { console.error('history error', e); U.toast('تعذر تحميل سجل الصرف السابق: ' + U.errMsg(e), 'error'); return; }
        if (my !== _histSeq) return;                                  // user picked another approval meanwhile
        if (!rows.length) { U.toast('لا توجد مشتريات سابقة مسجلة على هذه الموافقة', 'info'); return; }
        const e = U.escapeHtml;
        const total = rows.reduce((a, r) => a + U.num(r.qty) * U.num(r.price), 0);
        const ov = document.createElement('div');
        ov.id = 'hiHistOverlay'; ov.dir = 'rtl';
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
        ov.innerHTML = `
          <div role="dialog" aria-modal="true" style="background:#fff;border-radius:18px;max-width:860px;width:100%;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 30px 60px -20px rgba(15,23,42,.5)">
            <div style="padding:16px 20px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;justify-content:space-between;gap:10px">
              <div><div style="font-weight:800;font-size:16px;color:#0f172a">سجل الصرف السابق على هذه الموافقة</div>
                   <div style="font-size:12.5px;color:#64748b;margin-top:2px">${rows.length} سطر · إجمالي القيمة ${e(U.money(total, 2))}</div></div>
              <button type="button" data-hist-close style="border:0;background:#f1f5f9;border-radius:10px;padding:8px 14px;font-weight:700;cursor:pointer">إغلاق ✕</button>
            </div>
            <div style="overflow:auto;padding:0 8px 8px">
              <table style="width:100%;border-collapse:collapse;font-size:13px">
                <thead><tr style="position:sticky;top:0;background:#f8fafc;text-align:right">
                  <th style="padding:10px 8px">اسم الصنف</th><th style="padding:10px 8px;text-align:center">الكمية</th>
                  <th style="padding:10px 8px;text-align:center">تاريخ الصرف</th><th style="padding:10px 8px">المستخدم المسجِّل</th>
                  <th style="padding:10px 8px;text-align:center">وقت التسجيل</th></tr></thead>
                <tbody>${rows.map(r => `<tr style="border-top:1px solid #e2e8f0">
                  <td style="padding:8px">${e(r.item)}</td>
                  <td style="padding:8px;text-align:center;font-weight:700">${e(r.qty)}</td>
                  <td style="padding:8px;text-align:center">${e(r.date || '—')}</td>
                  <td style="padding:8px">${e(r.by)}</td>
                  <td style="padding:8px;text-align:center;color:#64748b;font-size:12px">${e(r.at ? String(r.at).replace('T', ' ').slice(0, 16) : '—')}</td></tr>`).join('')}
                </tbody></table>
            </div>
          </div>`;
        ov.addEventListener('click', ev => { if (ev.target === ov || (ev.target.closest && ev.target.closest('[data-hist-close]'))) closeHistoryDialog(); });
        document.body.appendChild(ov);
    }
    document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closeHistoryDialog(); });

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
        #cartItemsBody .pe-price-in{width:92px!important;text-align:center;padding:5px 6px!important;border-radius:8px!important}
        .pe-edited{display:block;font-size:10.5px;color:#b45309;font-weight:700;margin-top:2px}
        .pe-del{border:0;background:#fef2f2;color:#dc2626;border-radius:9px;width:30px;height:30px;cursor:pointer}
        .pe-del:hover{background:#fee2e2}
        #hiCartSummary{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:4px 0 10px}
        #hiCartSummary .pe-pill{background:#f1f5f9;border-radius:999px;padding:4px 12px;font-size:12px;font-weight:700;color:#334155}
        #hiCartSummary .pe-pill b{color:#0f172a}
        #hiCartSummary button{margin-inline-start:auto;border:0;background:transparent;color:#dc2626;font-weight:700;font-size:12px;cursor:pointer}
        #cartTotal{font-weight:900;font-size:20px;color:#047857}

        #hiReady{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0 8px;font-size:12px}
        #hiReady .pe-rd{border-radius:999px;padding:3px 11px;font-weight:700;background:#f1f5f9;color:#64748b}
        #hiReady .pe-rd.ok{background:#d1fae5;color:#065f46}
        #hiReady .pe-rd.no{background:#fef3c7;color:#92400e}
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
        const tries = [FULL_COLS + ',hi_price', FULL_COLS, BASE_COLS];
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
            const hint = document.createElement('div'); hint.id = 'hiSearchHint'; wrap.appendChild(hint);
            input.setAttribute('autocomplete', 'off');
        }
        return wrap;
    }

    function updateSearchHint() {
        const input = $('serviceItemSearchInput'), hint = $('hiSearchHint');
        const name = _typeFilter ? _typeNames[_typeFilter] : '';
        const ui = name ? catUI(name) : null;
        if (input) input.placeholder = ui ? `ابحث داخل «${ui.label}» — اكتب جزءًا من الاسم…` : 'ابحث في كل الخدمات — اكتب جزءًا من الاسم (عربي أو إنجليزي)…';
        if (hint) hint.textContent = ui ? (ui.hint || '') : 'اكتب كلمة أو أكثر بأي ترتيب، أو اختر نوع الخدمة من الأعلى لتضييق البحث.';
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
                <li><b>اكتب جزءًا من اسم الخدمة</b> واختر من القائمة بالماوس أو بالأسهم وزر Enter.</li>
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
    async function _searchPatientsNow() {
        const input = $('purchasePatientSearch');
        const resultsDiv = $('purchasePatientResults');
        if (!input || !resultsDiv) return;
        const term = input.value.trim();
        if (term.length < 2) { resultsDiv.classList.add('hidden'); return; }

        const tok = _patientSeq.next();
        try {
            const safe = encodeURIComponent(U.searchTerm(term));
            const patients = typeof window.searchPatients === 'function'
                ? await window.searchPatients(term, 50)
                : (await axios.get(
                    `${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,patient_file_number` +
                    `&or=(name.ilike.*${safe}*,national_id.ilike.*${safe}*,patient_file_number.ilike.*${safe}*)` +
                    `&order=name.asc&limit=50`, { headers: window.getHeaders() })).data || [];
            if (!_patientSeq.isCurrent(tok)) return;       // a newer keystroke already replaced this search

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
        } catch (e) {
            console.error('Search error:', e);
            resultsDiv.innerHTML = '<div class="pe-hint" style="color:#dc2626">خطأ في البحث</div>';
            resultsDiv.classList.remove('hidden');
        }
    }
    const searchPatientsForPurchase = U.debounce(_searchPatientsNow, 300);

    async function selectPatientForPurchase(id, name, nationalId) {
        injectStyles();
        $('purchasePatientSearch').value = `${name}${nationalId ? ` (${nationalId})` : ''}`;
        window.selectedPatientForPurchase = id;
        $('purchasePatientResults').classList.add('hidden');
        $('purchaseForm').classList.remove('hidden');
        relabelDispenseDate();
        window.cartItems = [];
        _lastVariant = ''; _ddView = null;
        renderCartTable();
        if ($('purchaseDate')) $('purchaseDate').value = '';   // v5: NO default — the dispensing date must be entered deliberately
        v5OnApproval('');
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
                `${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,description,expiry_date,status` +
                `&patient_id=eq.${U.intId(id)}` +
                (admin ? '' : `&status=eq.active&or=(expiry_date.is.null,expiry_date.gte.${today})`) +
                `&order=issue_date.desc,id.desc`,
                { headers: window.getHeaders() }
            );
            const rows = res.data || [];
            if (rows.length) {
                selectApproval.innerHTML = '<option value="">اختر الموافقة</option>' + rows.map(a =>
                    `<option value="${U.escapeHtml(a.id)}" data-desc="${U.escapeHtml(a.description || '')}" data-expired="${approvalIsExpired(a, today) ? '1' : ''}">` +
                    `${approvalIsExpired(a, today) ? '⛔ منتهية · ' : ''}${U.escapeHtml(a.approval_number)} - ${U.escapeHtml(a.description || 'بدون وصف')}` +
                    `${a.expiry_date ? ' (ينتهي ' + U.escapeHtml(a.expiry_date) + ')' : ''}</option>`).join('');
                if (rows.length === 1) { selectApproval.value = String(rows[0].id); onApprovalChange(); }   // convenience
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
    }

    function onApprovalChange() {
        const sel = $('purchaseApproval');
        const descDiv = $('approvalDescription');
        if (!sel || !descDiv) { updateReady(); return; }
        const opt = sel.options[sel.selectedIndex];
        descDiv.innerText = (sel.value && opt) ? 'الوصف: ' + (opt.dataset.desc || '') + (opt.dataset.expired ? '\n⚠ موافقة منتهية — التسجيل عليها متاح للمسؤولين فقط' : '') : '';
        updateReady();
        closeHistoryDialog();                    // v5: the previous-dispensing history opens ONLY when its button is clicked (never as an automatic popup)
        v5OnApproval(sel.value);
    }

    // ── Service dropdown: list step, then (compound prices only) the variants step ──
    function highlight(text, tokens) {
        const e = U.escapeHtml;
        const s = clean(text);
        if (!tokens.length) return e(s);
        const re = new RegExp('(' + tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
        return s.split(re).map((part, i) => (i % 2 ? `<mark>${e(part)}</mark>` : e(part))).join('');
    }

    function searchItems(term, typeId) {
        let list = window.allServiceItemsForSearch || [];
        if (typeId) list = list.filter(i => String(i.type_id) === String(typeId));
        const n = norm(term);
        if (!n) return list;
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
        scored.sort((a, b) => b[0] - a[0]);          // stable: equal scores keep the alphabetical order
        return scored.map(x => x[1]);
    }

    // one entry per compound-price group (all its variants are reached in the 2nd step), one entry per ordinary service
    function toEntries(list) {
        const groups = window.__hiGroups || new Map();
        const seen = new Set(), out = [];
        for (const it of list) {
            if (it._gk && groups.has(it._gk)) {
                if (seen.has(it._gk)) continue;
                seen.add(it._gk);
                out.push({ kind: 'group', key: it._gk, items: groups.get(it._gk) });
            } else out.push({ kind: 'item', item: it });
        }
        return out;
    }

    function priceHtml(item) {
        if (!(item._price > 0)) return '<div class="pe-it-price none">بدون سعر — أدخله يدويًا</div>';
        return `<div class="pe-it-price">${U.money(item._price, 2)}<small>ج.م${item._psrc === 'public-fallback' ? ' · سعر عام' : ''}</small></div>`;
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
                </div>
            </div>
            <div class="pe-it-price">${prices.length ? (lo === hi ? U.money(lo, 2) : 'من ' + U.money(lo, 2)) : 'بدون سعر'}<small>${prices.length && lo !== hi ? 'إلى ' + U.money(hi, 2) + ' ج.م ‹' : 'ج.م ‹'}</small></div>
        </div>`;
    }

    function customRowHtml() {
        return `<div class="pe-custom-row pe-row" role="option" data-custom="1"><div>➕ صنف آخر<small>غير موجود بالقائمة — أكتب اسمه وتصنيفه ويُسجَّل على هذا الصرف فقط</small></div><span>‹</span></div>`;
    }

    function setActive(idx) {
        const dd = $('serviceItemsDropdown'); if (!dd) return;
        const rows = dd.querySelectorAll('.pe-row');
        if (!rows.length) { _activeIdx = -1; return; }
        _activeIdx = (idx + rows.length) % rows.length;
        rows.forEach((r, i) => r.classList.toggle('is-active', i === _activeIdx));
        if (rows[_activeIdx].scrollIntoView) rows[_activeIdx].scrollIntoView({ block: 'nearest' });
    }

    async function showServiceItemsDropdown(force) {
        injectStyles();
        mountSearchWrap();
        const searchInput = $('serviceItemSearchInput');
        const dropdown = $('serviceItemsDropdown');
        if (!searchInput || !dropdown) return;
        // a focus / click event on the search box must NOT throw away the choices step that was just opened
        if (_ddView != null && force !== true && !dropdown.classList.contains('hidden')) return;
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
        const entries = toEntries(filtered);
        const tokens = norm(term) ? clean(term).toLowerCase().split(/\s+/).filter(Boolean) : [];

        if (entries.length) {
            const shown = entries.slice(0, MAX_DROPDOWN);
            dropdown.innerHTML = shown.map(en => en.kind === 'group' ? groupRowHtml(en, tokens) : itemRowHtml(en.item, tokens)).join('') +
                (entries.length > shown.length
                    ? `<div class="pe-hint">يوجد ${entries.length - shown.length} نتيجة أخرى — أكمل الكتابة أو اختر نوع الخدمة لتضييق النتائج</div>` : '') + customRowHtml();
        } else {
            dropdown.innerHTML = '<div class="pe-hint">❌ لا توجد خدمات تطابق البحث' + (_typeFilter ? ' في هذا النوع — جرّب «كل الخدمات»' : '') + '</div>' + customRowHtml();
        }
        dropdown.classList.remove('hidden');
        setActive(0);                                  // v5: first match is pre-selected → type, Enter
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
        _ddView = key; _ddPath = path;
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
                <div class="pe-it-price">${ps.length ? (lo === hi ? U.money(lo, 2) : 'من ' + U.money(lo, 2)) : 'بدون سعر'}<small>${ps.length && lo !== hi ? 'إلى ' + U.money(hi, 2) + ' ج.م' : 'ج.م'}</small></div>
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
    function showStayBox() {
        const box = extraBox('hiStayBox'); if (!box) return;
        box.innerHTML = `<div class="pe-st">
            <label class="pe-st-tog"><input type="checkbox" id="hiStayOn"> 🛏️ تحديد فترة الإقامة (من – إلى) — السعر المُدخل هو سعر <b>اليوم الواحد</b></label>
            <div id="hiStayFields" style="display:none">
                <div class="pe-st-grid">
                    <div><label for="hiStayFrom">من تاريخ</label><input type="date" id="hiStayFrom"></div>
                    <div><label for="hiStayTo">إلى تاريخ</label><input type="date" id="hiStayTo"></div>
                </div>
                <label class="pe-st-tog"><input type="checkbox" id="hiStayIncl"> احتساب يوم الخروج أيضًا (شامل اليومين)</label>
                <div id="hiStaySum"></div>
            </div>
        </div>`;
        box.style.display = 'block';
    }
    function readStay() {
        const on = !!($('hiStayOn') && $('hiStayOn').checked);
        if (!on) return null;
        const from = $('hiStayFrom').value, to = $('hiStayTo').value, incl = !!$('hiStayIncl').checked;
        return { from, to, incl, days: stayDays(from, to, incl) };
    }
    function updateStay() {
        const on = !!($('hiStayOn') && $('hiStayOn').checked);
        const f = $('hiStayFields'); if (f) f.style.display = on ? 'block' : 'none';
        const qty = $('cartQuantity'), sum = $('hiStaySum');
        if (!on) { if (qty) qty.readOnly = false; if (sum) sum.textContent = ''; return; }
        const st = readStay(), price = U.num($('cartPrice') && $('cartPrice').value);
        if (qty) { qty.readOnly = true; if (st.days > 0) qty.value = String(st.days); }
        if (!sum) return;
        const bad = !st.from || !st.to || st.days <= 0;
        sum.classList.toggle('bad', bad);
        if (st.from && st.to && st.to < st.from) { sum.textContent = '⚠ تاريخ النهاية قبل تاريخ البداية'; return; }
        sum.innerHTML = bad ? 'اختر تاريخ البداية وتاريخ النهاية لحساب المدة.'
            : `مدة الإقامة: <b>${st.days}</b> يوم` + (price > 0 ? ` × ${U.money(price, 2)} = <b>${U.money(U.round2(st.days * price), 2)}</b> ج.م` : ' — أدخل سعر اليوم الواحد');
    }

    function selectCustomItem() {
        const inp = $('serviceItemSearchInput');
        const typed = clean(inp.value);
        hideQuote();                                                   // clears any previous quote / stay panel and resets _custom
        $('selectedServiceItemId').value = CUSTOM_ID;
        $('serviceItemsDropdown').classList.add('hidden');
        _ddView = null; _ddPath = [];
        _custom = true;
        inp.value = 'صنف آخر (يدوي)';
        const pi = $('cartPrice'); if (pi) { pi.value = ''; delete pi.dataset.auto; pi.readOnly = false; }
        showCustomBox(typed === 'صنف آخر (يدوي)' ? '' : typed);
        const n = $('hiCustomName'); if (n) n.focus();
    }
    function updatePriceNote() {
        const el = $('hiQuoteDelta'); if (!el) return;
        const cur = U.num($('cartPrice') && $('cartPrice').value);
        if (_listPrice === null || !(cur > 0) || U.round2(cur) === U.round2(_listPrice)) { el.style.display = 'none'; el.textContent = ''; return; }
        const diff = U.round2(cur - _listPrice), pct = _listPrice ? Math.round((diff / _listPrice) * 1000) / 10 : 0;
        el.style.display = 'block';
        el.textContent = `⚠ تم تعديل السعر: المقترح ${U.money(_listPrice, 2)} ← ${U.money(cur, 2)} (${diff > 0 ? '+' : ''}${U.money(diff, 2)} ج.م، ${pct > 0 ? '+' : ''}${pct}%)`;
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
        const pub = U.num(item.public_price);
        box.innerHTML = `<div class="pe-q">
            <div class="pe-q-top">
                <div>
                    <div class="pe-q-name">${e(clean(item.item_name))}</div>
                    <div class="pe-it-meta">
                        ${item._type ? `<span class="pe-tag">${e(catUI(item._type).label)}</span>` : ''}
                        ${item.variant_label ? `<span class="pe-tag var">${e(item.variant_label)}</span>` : ''}
                    </div>
                </div>
                <div class="pe-q-price">${b ? 'عرض السعر — ' + e(b.title) + '<br>' : (item._psrc === 'hi' ? 'سعر التأمين المقترح<br>' : 'السعر المقترح<br>')}<b>${hasPrice ? U.money(item._price, 2) + ' ج.م' : 'غير محدد'}</b>${item.price_year ? ' <span>(أسعار ' + e(item.price_year) + ')</span>' : ''}
                    ${item._psrc === 'hi' && pub > 0 && U.round2(pub) !== U.round2(item._price) ? `<br><span style="color:#94a3b8">السعر العام للمرجعية: ${U.money(pub, 2)}</span>` : ''}</div>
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

    function selectServiceItem(id, name, price) {
        const it = (window.allServiceItemsForSearch || []).find(i => String(i.id) === String(id));
        $('serviceItemSearchInput').value = it ? clean(it.item_name) : clean(name);
        $('selectedServiceItemId').value = id;
        $('serviceItemsDropdown').classList.add('hidden');
        _ddView = null; _ddPath = [];
        hideExtras();
        if (it && it._gk && it.variant_label) { const pr = splitVariant(it.variant_label); _lastVariant = pr[pr.length - 1]; }     // remember the grade chosen for the next compound-price service
        let p = it ? it._price : price;
        const listPrice = (p !== undefined && p !== null && p !== '' && U.num(p) > 0) ? U.num(p) : null;
        _listPrice = listPrice;
        const priceInput = $('cartPrice');
        // (re)fill when empty OR when the current value was only auto-filled by a previous selection; a price the user typed is kept
        if (priceInput && (!priceInput.value || priceInput.dataset.auto === '1')) {
            if (listPrice !== null) { priceInput.value = listPrice; priceInput.dataset.auto = '1'; }   // proposal only; cartPrice stays editable
            else { priceInput.value = ''; priceInput.dataset.auto = '1'; }
        }
        if (priceInput) {                                                    // v5: a catalogue price is fixed; only price-less services are typed
            priceInput.readOnly = listPrice !== null;
            priceInput.title = listPrice !== null ? 'السعر ثابت من قائمة الأسعار ولا يمكن تعديله' : '';
            if (listPrice !== null) { priceInput.value = listPrice; priceInput.dataset.auto = '1'; }
        }
        renderQuote(it);
        if (isStayItem(it)) showStayBox();                                   // optional from–to period for accommodation-type services
        if (listPrice === null && priceInput) priceInput.focus();
        else if ($('cartQuantity')) $('cartQuantity').focus();
    }

    // ── Cart ─────────────────────────────────────────────────────────────────
    function addItemToCart() {
        const quantity0 = parseInt($('cartQuantity').value, 10);
        let price      = U.round2($('cartPrice').value);
        const items = cart();

        // ── one-off «صنف آخر» ───────────────────────────────────────────
        if ($('selectedServiceItemId').value === CUSTOM_ID) {
            const name = clean($('hiCustomName') && $('hiCustomName').value);
            const typeId = U.intId($('hiCustomType') && $('hiCustomType').value);
            const typeName = typeId !== null ? _typeNames[String(typeId)] : null;
            if (!name)                         { U.toast('اكتب اسم الصنف', 'error'); if ($('hiCustomName')) $('hiCustomName').focus(); return; }
            if (!typeName)                     { U.toast('اختر تصنيف الخدمة من القائمة — إلزامي ليُدرج الصنف تحته في المطالبة', 'error'); return; }
            if (!(quantity0 > 0))              { U.toast('الكمية يجب أن تكون أكبر من صفر', 'error'); return; }
            if (!(price > 0))                  { U.toast('السعر يجب أن يكون أكبر من صفر — أدخل السعر', 'error'); return; }
            const same = items.find(i => !i.service_item_id && i.custom_type_id === typeId && norm(i.item_name) === norm(name) && U.round2(i.unit_price) === price && !i.service_date);
            if (same) { same.quantity += quantity0; same.total = U.round2(same.quantity * same.unit_price); }
            else items.push({ service_item_id: null, item_name: name, custom_item_name: name, custom_type_id: typeId, quantity: quantity0, unit_price: price,
                              total: U.round2(quantity0 * price), list_price: null, type_name: catUI(typeName).label, stay_from: null, stay_to: null });
            return afterAdd();
        }

        const itemId   = U.intId($('selectedServiceItemId').value);
        const cat      = (window.allServiceItemsForSearch || []).find(i => i.id === itemId);
        if (cat && cat._price > 0) price = U.round2(cat._price);      // v5: the list price is authoritative (the server enforces it too)
        const itemName = clean((cat && cat.item_name) || $('serviceItemSearchInput').value);   // the catalogue name of the chosen id, never stale text

        if (itemId === null || !itemName)    { U.toast('اختر خدمة من القائمة أولاً (الخطوة 2)', 'error'); return; }

        // ── optional stay period: quantity = number of days, price = price of ONE day ──
        const st = isStayItem(cat) ? readStay() : null;
        if (st) {
            if (!ISO_RE.test(st.from) || !ISO_RE.test(st.to)) { U.toast('حدد تاريخ بداية ونهاية فترة الإقامة', 'error'); return; }
            if (st.to < st.from)                               { U.toast('تاريخ نهاية الإقامة قبل تاريخ البداية', 'error'); return; }
        }
        const quantity = st ? st.days : quantity0;
        if (!(quantity > 0))                 { U.toast('الكمية يجب أن تكون أكبر من صفر', 'error'); return; }
        if (!(price > 0))                    { U.toast('السعر يجب أن يكون أكبر من صفر — أدخل السعر', 'error'); return; }

        // merge only when it is the same item AT THE SAME PRICE (a line with a stay period is never merged: its dates are part of it)
        const existing = st ? null : items.find(i => i.service_item_id === itemId && !i.stay_from && !i.service_date && U.round2(i.unit_price) === price);
        if (existing) {
            existing.quantity += quantity;
            existing.total = U.round2(existing.quantity * existing.unit_price);
        } else {
            items.push({
                service_item_id: itemId, item_name: itemName, quantity, unit_price: price, total: U.round2(quantity * price),
                list_price: (cat && cat._price > 0) ? cat._price : null, type_name: (cat && cat._type) ? catUI(cat._type).label : '',
                custom_item_name: null, custom_type_id: null, stay_from: st ? st.from : null, stay_to: st ? st.to : null
            });
        }
        afterAdd();
    }

    function afterAdd() {
        renderCartTable();
        $('cartQuantity').value = '1';
        $('cartPrice').value = ''; delete $('cartPrice').dataset.auto; $('cartPrice').readOnly = false;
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
        const btn = document.querySelector('[onclick*="submitMultiPurchase"]'); if (!btn || !btn.parentNode) return;
        let el = $('hiReady');
        if (!el) { el = document.createElement('div'); el.id = 'hiReady'; el.dir = 'rtl'; btn.parentNode.insertBefore(el, btn); }
        const ap = $('purchaseApproval') && $('purchaseApproval').value;
        const dt = $('purchaseDate') && $('purchaseDate').value;
        const n = cart().length;
        const pill = (ok, t) => `<span class="pe-rd ${ok ? 'ok' : 'no'}">${ok ? '✓' : '○'} ${t}</span>`;
        el.innerHTML = '<span style="font-weight:800;color:#334155">قبل الحفظ:</span>' +
            pill(!!ap, 'اختيار الموافقة') + pill(n ? cart().every(l => ISO_RE.test(l.service_date || dt || '')) : ISO_RE.test(dt || ''), 'تاريخ الصرف لكل بند') + pill(n > 0, n ? `${n} بند في السلة` : 'أضف بندًا واحدًا على الأقل');
    }

    function renderCartTable() {
        injectStyles(); v5Style();
        const tbody = $('cartItemsBody');
        if (!tbody) return;
        const items = cart();
        const sum = cartSummary();
        const hd = v5HeaderDate();
        if (!items.length) {
            tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-400">🛒 السلة فارغة — اختر نوع الخدمة ثم ابحث عنها وأضفها</td></tr>';
            $('cartTotal').innerText = '0.00';
            if (sum) sum.innerHTML = '';
            updateReady(); v5RenderDraftBanner();
            return;
        }
        let total = 0, qty = 0;
        tbody.innerHTML = items.map((item, idx) => {
            total += item.total; qty += item.quantity;
            const locked = v5Lock(item);
            const dateCtl = `<div class="pe-ln-dt"><input type="date" class="pe-line-date ${item.service_date ? '' : 'is-default'}" data-idx="${idx}" value="${U.escapeHtml(item.service_date || hd || '')}" title="تاريخ صرف هذا البند">
                ${!item.stay_from ? `<button type="button" class="v5-act" data-v5="datedown" data-idx="${idx}" title="تطبيق هذا التاريخ على البنود التالية">⤓ للتالي</button><button type="button" class="v5-act" data-v5="repeat" data-idx="${idx}" title="تكرار البند لعدة أيام متتالية">↻ أيام</button>` : ''}</div>`;
            return `<tr class="border-b pe-line">
                <td class="p-2"><div class="pe-ln-name">${U.escapeHtml(item.item_name)}${item.custom_type_id ? '<span class="pe-ln-tag">صنف آخر</span>' : ''}</div>${item.type_name ? `<div class="pe-ln-cat">${U.escapeHtml(item.type_name)}</div>` : ''}
                    ${item.stay_from ? `<span class="pe-ln-stay">🛏️ فترة الإقامة: ${U.escapeHtml(item.stay_from)} ← ${U.escapeHtml(item.stay_to)} (${U.escapeHtml(item.quantity)} يوم × سعر اليوم)</span>` : ''}${dateCtl}</td>
                <td class="p-2 text-center">${item.stay_from ? `<b>${U.escapeHtml(item.quantity)}</b> <span class="pe-ln-cat">يوم</span>` : `<span class="pe-step">
                    <button type="button" data-act="dec" data-idx="${idx}" aria-label="إنقاص">−</button>
                    <input type="number" min="1" step="1" class="pe-line-qty" data-idx="${idx}" value="${U.escapeHtml(item.quantity)}">
                    <button type="button" data-act="inc" data-idx="${idx}" aria-label="زيادة">+</button></span>`}</td>
                <td class="p-2 text-center"><input type="number" min="0" step="0.01" class="pe-price-in pe-line-price" data-idx="${idx}" value="${U.escapeHtml(item.unit_price)}" ${locked ? 'readonly title="السعر ثابت من قائمة الأسعار"' : ''}></td>
                <td class="p-2 text-center font-semibold">${U.money(item.total, 2)}</td>
                <td class="p-2 text-center"><button type="button" class="pe-del" data-act="del" data-idx="${idx}" aria-label="حذف"><i class="ri-delete-bin-line"></i></button></td>
            </tr>`;
        }).join('');
        $('cartTotal').innerText = U.money(total, 2);
        if (sum) sum.innerHTML = `<span class="pe-pill">البنود: <b>${items.length}</b></span><span class="pe-pill">إجمالي الكميات: <b>${qty}</b></span>
            <button type="button" data-act="clear">تفريغ السلة</button>`;
        updateReady();
        v5SaveDraft();
    }

    function removeCartItem(idx) {
        cart().splice(idx, 1);
        renderCartTable();
    }

    function updateLine(idx, patch) {
        const it = cart()[idx]; if (!it) return;
        if (patch.service_date !== undefined) { it.service_date = ISO_RE.test(patch.service_date || '') ? patch.service_date : null; renderCartTable(); return; }
        if (patch.quantity !== undefined) {
            if (it.stay_from) { U.toast('كمية بند الإقامة تُحسب من الفترة — احذف البند وأضفه بفترة جديدة', 'info'); renderCartTable(); return; }
            const q = parseInt(patch.quantity, 10); if (q > 0) it.quantity = q;
        }
        if (patch.unit_price !== undefined) {
            if (v5Lock(it)) { U.toast('السعر ثابت من قائمة الأسعار ولا يمكن تعديله', 'info'); renderCartTable(); return; }
            const p = U.round2(patch.unit_price); if (p > 0) it.unit_price = p; else U.toast('السعر يجب أن يكون أكبر من صفر', 'error');
        }
        it.total = U.round2(it.quantity * it.unit_price);
        renderCartTable();
    }

    // ── Submit ───────────────────────────────────────────────────────────────
    async function submitMultiPurchase() {
        if (_submitting) return;
        const approvalId  = U.intId($('purchaseApproval').value);
        const serviceDate = $('purchaseDate').value;
        const items       = cart();

        if (approvalId === null)        { U.toast('اختر الموافقة', 'error'); return; }
        if (!items.length)              { U.toast('أضف أصنافاً', 'error'); return; }
        const effDate = i => i.service_date || serviceDate;
        const noDate = items.filter(i => !ISO_RE.test(effDate(i) || '')).length;
        if (noDate) { U.toast(`حدد تاريخ الصرف الفعلي — ${noDate} بند بلا تاريخ`, 'error'); if (!ISO_RE.test(serviceDate || '') && $('purchaseDate')) $('purchaseDate').focus(); return; }
        const lastDate = items.map(effDate).sort().slice(-1)[0];
        const future = items.filter(i => effDate(i) > U.localISODate()).length;
        if (future && !confirm(`${future} بند بتاريخ في المستقبل. هل تريد المتابعة؟`)) return;

        const btn = document.querySelector('[onclick*="submitMultiPurchase"]');
        const btnHtml = btn ? btn.innerHTML : '';
        _submitting = true;
        if (btn) { btn.disabled = true; btn.classList.add('opacity-50'); btn.innerHTML = '⏳ جارٍ الحفظ...'; }

        let saved = false;
        try {
            // the approval may have expired / been cancelled since it was selected
            const chk = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=status,expiry_date&id=eq.${approvalId}`, { headers: window.getHeaders() });
            const ap = chk.data && chk.data[0];
            const lapsed = !ap || !/^(active|expired)$/i.test(String(ap.status || '')) || (ap.expiry_date && ap.expiry_date < lastDate);
            if (lapsed) {
                // only admins may record purchases on an expired approval (a cancelled one is never allowed)
                const cancelled = !ap || /^(cancel+ed|rejected|deleted)$/i.test(String(ap.status || ''));
                if (!isAdminUser() || cancelled) {
                    U.toast(cancelled ? 'هذه الموافقة ملغاة ولا يمكن التسجيل عليها' : 'هذه الموافقة لم تعد سارية في تاريخ الخدمة المحدد — التسجيل على الموافقات المنتهية للمسؤولين فقط', 'error');
                    return;
                }
                if (!confirm('⚠ هذه الموافقة منتهية. ستسجَّل المشتريات عليها بصلاحية المسؤول. هل تريد المتابعة؟')) return;
            }

            // first dispensing for a health-insurance patient who still has no الرقم التأميني / قانون الانتفاع: mandatory dialog.
            // Fails CLOSED: without the helper module nothing is saved.
            const HI = window.HIPatientInsurance;
            if (!HI) { U.toast('وحدة بيانات التأمين غير محمّلة — أعد تحميل الصفحة', 'error'); return; }
            if (!(await HI.ensureForPatient(window.selectedPatientForPurchase))) { U.toast('لم يتم حفظ الصرف: الرقم التأميني وقانون الانتفاع إلزاميان للمريض', 'error'); return; }
            const hb = $('hiInsuranceBar'); if (hb) HI.mountBar(hb, window.selectedPatientForPurchase);

            // v5: ONE server call validates everything (dates, locked prices, claimed approval, duplicates) and saves all lines or none
            const lines = items.map(i => ({
                service_item_id: i.service_item_id || null, custom_item_name: i.custom_item_name || null, custom_type_id: i.custom_type_id || null,
                quantity: i.quantity, unit_price: i.unit_price, service_date: effDate(i), stay_from: i.stay_from || null, stay_to: i.stay_to || null
            }));
            let res = await v5Rpc('hi_save_dispensing', { p_approval_id: approvalId, p_lines: lines, p_allow_duplicates: false });
            if (res && res.ok === false && res.code === 'DUPLICATES') {
                if (!(await v5ConfirmDuplicates(res.duplicates || []))) { U.toast('لم يتم الحفظ — راجع البنود المكررة', 'info'); return; }
                res = await v5Rpc('hi_save_dispensing', { p_approval_id: approvalId, p_lines: lines, p_allow_duplicates: true });
            }
            if (!res || res.ok !== true) throw new Error('تعذر الحفظ');
            saved = true;
            v5DropDraft(String(approvalId));

            U.toast(`تم تسجيل ${items.length} صنف بنجاح`, 'success');
            window.cartItems = [];
            _lastVariant = '';
            renderCartTable();
            $('purchaseForm').classList.add('hidden');
            $('purchasePatientSearch').value = '';
            $('purchaseDate').value = '';
            $('purchaseApproval').innerHTML = '<option value="">اختر الموافقة</option>';
            if ($('approvalDescription')) $('approvalDescription').innerText = '';
            if ($('hiInsuranceBar')) $('hiInsuranceBar').innerHTML = '';
            hideQuote();
            window.selectedPatientForPurchase = null;
            v5OnApproval('');
        } catch (e) {
            console.error('Submit error:', e);
            const raw = String(U.errMsg(e) || '');
            if (e?.response?.status === 404 && /hi_save_dispensing|PGRST202/.test(raw))
                U.toast('نفّذ ملف hi_workflow_v5.sql في قاعدة البيانات أولاً', 'error');
            else if (/custom_item_name|custom_type_id|stay_from|stay_to|service_item_id/.test(raw) || e?.response?.status === 400 && /column|schema/i.test(raw))
                U.toast('تعذر الحفظ: نفّذ ملف hi_custom_items_and_stay_periods.sql في قاعدة البيانات أولاً (' + raw + ')', 'error');
            else U.toast('خطأ في حفظ البيانات: ' + raw, 'error');
        } finally {
            _submitting = false;
            if (btn) { btn.disabled = false; btn.classList.remove('opacity-50'); btn.innerHTML = btnHtml; }
        }

        // dashboard refresh is best-effort and must never look like a save failure
        if (saved && typeof window.loadDashboard === 'function') {
            try { await window.loadDashboard(); } catch (e) { console.warn('dashboard refresh failed (data was saved):', e); }
        }
    }

    // ── delegated events (one set for the whole screen) ──────────────────────
    function _wireDelegation() {
        if (window.__peDelegated) return;
        window.__peDelegated = true;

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
                if (a === 'hideguide') { storageSet('hiGuideHidden', '1'); renderTypeBar(); return; }
                if (a === 'showguide') { storageSet('hiGuideHidden', '0'); renderTypeBar(); return; }
                if (a === 'del')   { removeCartItem(idx); return; }
                if (a === 'inc')   { const l = cart()[idx]; if (l) updateLine(idx, { quantity: l.quantity + 1 }); return; }
                if (a === 'dec')   { const l = cart()[idx]; if (l && l.quantity > 1) updateLine(idx, { quantity: l.quantity - 1 }); return; }
                if (a === 'clear') { if (confirm('تفريغ كل الأصناف من السلة؟')) { window.cartItems = []; renderCartTable(); } return; }
            }
            // click elsewhere closes the two dropdowns
            const dd = $('serviceItemsDropdown');
            if (dd && !dd.classList.contains('hidden') && !t.closest('#serviceItemsDropdown') && t.id !== 'serviceItemSearchInput') { dd.classList.add('hidden'); _ddView = null; _ddPath = []; }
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
            if (t.id === 'hiStayOn' || t.id === 'hiStayFrom' || t.id === 'hiStayTo' || t.id === 'hiStayIncl') {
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
                else if (ev.key === 'Escape' && open) { if (_ddView != null) backOneStep(); else dd.classList.add('hidden'); }   // Esc: variants → list → closed
            } else if ((t.id === 'cartQuantity' || t.id === 'cartPrice') && ev.key === 'Enter') {
                ev.preventDefault(); addItemToCart();
            }
        });
    }
    _wireDelegation();

    // manual refresh (button under the category cards) — also useful right after running a catalogue migration
    async function refreshServiceCatalog() {
        const bar = $('hiTypeBar');
        if (bar) { const m = bar.querySelector('.pe-catmeta'); if (m) m.textContent = 'جارٍ التحديث…'; }
        try { await ensureCatalog(true); U.toast(`تم تحديث القائمة: ${(window.allServiceItemsForSearch || []).length} صنف`, 'success'); }
        catch (e) { renderTypeBar(); U.toast('تعذر تحديث القائمة: ' + U.errMsg(e), 'error'); }
    }


    // ════════════════════════════════════════════════════════════════════════════════════════════════
    // v5 — server-side saving, per-line dates, locked prices, duplicate warning, drafts, repeat-last,
    //      frequent items, ready-made bundles, keyboard shortcuts.   (needs hi_workflow_v5.sql)
    // ════════════════════════════════════════════════════════════════════════════════════════════════
    const V5_TTL = 7 * 24 * 3600 * 1000;
    let _v5Approval = '', _v5Seq = 0;

    function v5Rpc(name, body) {
        return axios.post(`${SUPABASE_URL}/rest/v1/rpc/${name}`, body || {}, { headers: { ...window.getHeaders(), 'Content-Type': 'application/json' } }).then(r => r.data);
    }
    function v5AddDays(iso, n) { const d = new Date(isoToUtc(iso) + n * 86400000); return d.toISOString().slice(0, 10); }
    function v5Lock(item) { return !!item && item.list_price != null && !item.custom_type_id; }   // catalogue price is fixed
    function v5HeaderDate() { const e = $('purchaseDate'); return e ? e.value : ''; }
    function v5Money(n) { return U.money(n, 2); }

    function v5Style() {
        if ($('hiV5Style')) return;
        const st = document.createElement('style'); st.id = 'hiV5Style';
        st.textContent = `
        #hiV5Panel{margin:8px 0 12px}
        #hiV5Panel .v5-row{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px}
        #hiV5Panel button.v5-btn{border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;font-weight:700;border-radius:10px;padding:7px 12px;font-size:13px;cursor:pointer}
        #hiV5Panel button.v5-btn:hover{background:#e0e7ff}
        #hiV5Chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
        #hiV5Chips .v5-lbl{font-size:12px;color:#64748b;font-weight:700}
        #hiV5Chips button{border:1px solid #cbd5e1;background:#fff;border-radius:999px;padding:4px 11px;font-size:12px;cursor:pointer}
        #hiV5Chips button:hover{background:#f1f5f9;border-color:#6366f1}
        #hiV5Chips button b{color:#6366f1;margin-inline-start:4px}
        .v5-draft{background:#fffbeb;border:1px solid #fcd34d;border-radius:10px;padding:8px 12px;margin-bottom:8px;font-size:13px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
        .v5-draft button{border-radius:8px;padding:3px 10px;font-weight:700;cursor:pointer;border:1px solid #d97706;background:#fff;color:#92400e}
        .v5-ovl{position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px}
        .v5-card{background:#fff;border-radius:16px;width:760px;max-width:100%;max-height:90vh;overflow:auto;padding:18px 20px;box-shadow:0 20px 50px rgba(0,0,0,.3)}
        .v5-card h3{font-size:17px;font-weight:800;margin:0 0 10px}
        .v5-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px}
        .v5-bun{border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px;cursor:pointer;background:#fff;text-align:right}
        .v5-bun:hover{border-color:#6366f1;background:#f8faff}
        .v5-bun.sug{border-color:#f59e0b;background:#fffbeb}
        .v5-bun .n{font-weight:800}.v5-bun .m{font-size:12px;color:#64748b;margin-top:3px}
        .v5-tbl{width:100%;border-collapse:collapse;font-size:13px}.v5-tbl td,.v5-tbl th{border-bottom:1px solid #eef2f7;padding:6px 8px;text-align:right}
        .v5-tbl input[type=number]{width:70px;padding:3px 6px;border:1px solid #cbd5e1;border-radius:6px}
        .v5-foot{display:flex;gap:8px;justify-content:space-between;align-items:center;margin-top:12px;flex-wrap:wrap}
        .v5-foot button{border-radius:10px;padding:8px 16px;font-weight:800;cursor:pointer;border:0}
        .v5-pri{background:#4f46e5;color:#fff}.v5-sec{background:#e2e8f0;color:#334155}.v5-warn{background:#d97706;color:#fff}
        .pe-line-date{border:1px solid #cbd5e1;border-radius:8px;padding:2px 6px;font-size:12px;margin-top:4px}
        .pe-line-date.is-default{color:#94a3b8}
        .v5-act{border:0;background:transparent;color:#4f46e5;font-size:11px;font-weight:700;cursor:pointer;padding:2px 4px}
        .v5-act:hover{text-decoration:underline}`;
        document.head.appendChild(st);
    }

    function v5Dialog(html) {
        v5Style();
        const o = document.createElement('div'); o.className = 'v5-ovl'; o.dir = 'rtl';
        o.innerHTML = `<div class="v5-card">${html}</div>`;
        document.body.appendChild(o);
        const close = () => o.remove();
        o.addEventListener('mousedown', ev => { if (ev.target === o) close(); });
        return { el: o, card: o.firstElementChild, close };
    }

    // ── draft per approval (survives refresh) ──
    function v5DraftKey(ap) { return `hiDraft:${(window.currentUser && window.currentUser.user && window.currentUser.user.id) || 'u'}:${ap}`; }
    function v5SaveDraft() {
        const ap = $('purchaseApproval') && $('purchaseApproval').value;
        if (!ap || !cart().length) return;
        storageSet(v5DraftKey(ap), JSON.stringify({ t: Date.now(), date: v5HeaderDate(), items: cart() }));
    }
    function v5ReadDraft(ap) {
        try { const d = JSON.parse(storageGet(v5DraftKey(ap)) || 'null'); if (d && Array.isArray(d.items) && d.items.length && Date.now() - d.t < V5_TTL) return d; } catch (_) { /* ignore */ }
        return null;
    }
    function v5DropDraft(ap) { try { window.localStorage.removeItem(v5DraftKey(ap)); } catch (_) { /* ignore */ } }
    function v5RenderDraftBanner() {
        const box = $('hiV5Draft'); if (!box) return;
        const d = _v5Approval && !cart().length ? v5ReadDraft(_v5Approval) : null;
        if (!d) { box.innerHTML = ''; return; }
        const when = new Date(d.t).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
        box.innerHTML = `<div class="v5-draft">📝 <span>مسودة محفوظة لهذه الموافقة — <b>${d.items.length}</b> بند (${U.escapeHtml(when)})</span>
            <button type="button" data-v5="draft-restore">استرجاع</button><button type="button" data-v5="draft-drop">حذف المسودة</button></div>`;
    }

    // ── panel (draft banner · repeat · bundles · frequent chips) ──
    function v5MountPanel() {
        v5Style();
        let p = $('hiV5Panel'); if (p) return p;
        const wrap = mountSearchWrap(); if (!wrap || !wrap.parentNode) return null;
        p = document.createElement('div'); p.id = 'hiV5Panel'; p.dir = 'rtl'; p.style.display = 'none';
        p.innerHTML = `<div id="hiV5Draft"></div>
            <div class="v5-row"><button type="button" class="v5-btn" id="hiV5HistBtn" data-v5="history" style="display:none">🕘 سجل الصرف السابق</button><button type="button" class="v5-btn" data-v5="last">↻ تكرار آخر صرف</button><button type="button" class="v5-btn" data-v5="bundles">📦 حزم جاهزة</button></div>
            <div id="hiV5Chips"></div>`;
        wrap.parentNode.insertBefore(p, wrap);
        return p;
    }
    // shows the «سجل الصرف السابق» button (with the number of saved lines) only when this approval already has dispensing
    async function v5HistoryCount(ap, seq) {
        const b = $('hiV5HistBtn'); if (!b) return;
        b.style.display = 'none';
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=id&approval_id=eq.${U.intId(ap)}&limit=1`,
                { headers: { ...window.getHeaders(), Prefer: 'count=exact', Range: '0-0', 'Range-Unit': 'items' } });
            if (seq !== _v5Seq) return;
            const m = /\/(\d+)$/.exec(String((r.headers && r.headers['content-range']) || ''));
            const n = m ? parseInt(m[1], 10) : (r.data || []).length;
            if (n > 0) { b.textContent = `🕘 سجل الصرف السابق (${n})`; b.style.display = ''; }
        } catch (_) { if (seq === _v5Seq) { b.textContent = '🕘 سجل الصرف السابق'; b.style.display = ''; } }   // the count is decoration only
    }
    async function v5OnApproval(ap) {
        _v5Approval = ap || '';
        const p = v5MountPanel(); if (!p) return;
        const seq = ++_v5Seq;
        if (!_v5Approval) { p.style.display = 'none'; return; }
        p.style.display = '';
        v5RenderDraftBanner();
        v5HistoryCount(_v5Approval, seq);
        const chips = $('hiV5Chips'); if (chips) chips.innerHTML = '';
        try {
            const rows = await v5Rpc('hi_frequent_items', { p_approval_id: parseInt(_v5Approval, 10), p_limit: 10 });
            if (seq !== _v5Seq || !chips) return;
            if (!rows || !rows.length) return;
            chips.innerHTML = '<span class="v5-lbl">الأكثر استخدامًا:</span>' + rows.map(r =>
                `<button type="button" data-v5="chip" data-id="${U.escapeHtml(r.service_item_id)}" title="${U.escapeHtml(clean(r.item_name))}">${U.escapeHtml(clean(r.item_name).slice(0, 38))}<b>×${U.escapeHtml(r.uses)}</b></button>`).join('');
        } catch (e) { /* chips are optional — never block dispensing */ console.warn('frequent items unavailable', U.errMsg(e)); }
    }

    // ── adding lines coming from drafts / last session / bundles ──
    function v5PushLine(l) {
        const items = cart(), qty = Number(l.quantity);
        if (!(qty > 0)) return 'skip';
        if (l.service_item_id) {
            const cat = (window.allServiceItemsForSearch || []).find(i => i.id === Number(l.service_item_id));
            if (!cat) return 'skip';
            const price = cat._price > 0 ? U.round2(cat._price) : U.round2(l.unit_price || 0);
            if (!(price > 0)) return 'noprice';
            const ex = items.find(i => i.service_item_id === cat.id && !i.stay_from && !i.service_date && U.round2(i.unit_price) === price);
            if (ex) { ex.quantity += qty; ex.total = U.round2(ex.quantity * ex.unit_price); }
            else items.push({ service_item_id: cat.id, item_name: clean(cat.item_name), quantity: qty, unit_price: price, total: U.round2(qty * price),
                list_price: cat._price > 0 ? cat._price : null, type_name: cat._type ? catUI(cat._type).label : '', custom_item_name: null, custom_type_id: null, stay_from: null, stay_to: null });
            return 'ok';
        }
        const name = clean(l.custom_item_name || l.item_name), price = U.round2(l.unit_price || 0);
        const tn = _typeNames[String(l.custom_type_id)];
        if (!name || !tn || !(price > 0)) return 'skip';
        items.push({ service_item_id: null, item_name: name, custom_item_name: name, custom_type_id: l.custom_type_id, quantity: qty, unit_price: price,
            total: U.round2(qty * price), list_price: null, type_name: catUI(tn).label, stay_from: null, stay_to: null });
        return 'ok';
    }
    function v5Report(res, source) {
        const ok = res.filter(r => r === 'ok').length, bad = res.length - ok;
        U.toast(`${source}: أُضيف ${ok} بند${bad ? ` — تعذّر ${bad} (صنف غير متاح أو بلا سعر)` : ''}`, bad ? 'warning' : 'success');
        renderCartTable();
    }

    async function v5LastSessions() {
        if (!_v5Approval) { U.toast('اختر الموافقة أولاً', 'error'); return; }
        let sessions;
        try { await ensureCatalog(); sessions = await v5Rpc('hi_last_sessions', { p_approval_id: parseInt(_v5Approval, 10), p_limit: 5 }); }
        catch (e) { U.toast('تعذر تحميل آخر صرف: ' + U.errMsg(e), 'error'); return; }
        if (!sessions || !sessions.length) { U.toast('لا يوجد صرف سابق على هذه الموافقة', 'info'); return; }
        const d = v5Dialog(`<h3>↻ تكرار صرف سابق</h3><div style="font-size:12px;color:#64748b;margin-bottom:8px">تُنسخ الأصناف والكميات إلى السلة بأسعار القائمة الحالية، ثم تحدّد تاريخ الصرف. بنود الإقامة لا تُنسخ.</div>
            ${sessions.map((s, i) => `<div class="v5-bun" style="margin-bottom:8px" data-i="${i}"><div class="n">📅 ${U.escapeHtml(s.service_date)} — ${s.lines.length} بند</div>
                <div class="m">${U.escapeHtml(s.lines.slice(0, 4).map(l => clean(l.item_name) + ' ×' + l.quantity).join(' · '))}${s.lines.length > 4 ? ' …' : ''}</div></div>`).join('')}
            <div class="v5-foot"><span></span><button class="v5-sec" type="button" data-close>إغلاق</button></div>`);
        d.card.addEventListener('click', ev => {
            if (ev.target.closest('[data-close]')) { d.close(); return; }
            const row = ev.target.closest('.v5-bun'); if (!row) return;
            const s = sessions[parseInt(row.dataset.i, 10)];
            if (cart().length && !confirm('ستُضاف الأصناف إلى السلة الحالية. متابعة؟')) return;
            d.close();
            v5Report(s.lines.map(v5PushLine), 'تكرار الصرف');
        });
    }

    async function v5Bundles() {
        if (!_v5Approval) { U.toast('اختر الموافقة أولاً', 'error'); return; }
        let list;
        try { await ensureCatalog(); list = await v5Rpc('hi_bundles_for_approval', { p_approval_id: parseInt(_v5Approval, 10) }); }
        catch (e) { U.toast('تعذر تحميل الحزم: ' + U.errMsg(e), 'error'); return; }
        if (!list || !list.length) { U.toast('لا توجد حزم معرّفة بعد', 'info'); return; }
        const d = v5Dialog('');
        const showList = () => {
            d.card.innerHTML = `<h3>📦 حزم جاهزة</h3><div class="v5-grid">${list.map((b, i) => {
                const tot = b.items.reduce((s, it) => s + (it.active && it.list_price ? it.quantity * it.list_price : 0), 0);
                return `<div class="v5-bun ${b.suggested ? 'sug' : ''}" data-i="${i}"><div class="n">${b.suggested ? '⭐ ' : ''}${U.escapeHtml(b.name)}</div>
                    <div class="m">${b.items.length} صنف · ${v5Money(tot)} ج.م${b.note ? '<br>' + U.escapeHtml(b.note) : ''}</div></div>`; }).join('')}</div>
                <div class="v5-foot"><span style="font-size:12px;color:#64748b">⭐ مقترحة لوصف هذه الموافقة</span><button class="v5-sec" type="button" data-close>إغلاق</button></div>`;
        };
        const showBundle = i => {
            const b = list[i];
            d.card.innerHTML = `<h3>📦 ${U.escapeHtml(b.name)}</h3>${b.note ? `<div style="font-size:12px;color:#64748b;margin-bottom:8px">${U.escapeHtml(b.note)}</div>` : ''}
                <table class="v5-tbl"><thead><tr><th></th><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead><tbody>${b.items.map((it, j) => {
                    const ok = it.active && it.list_price > 0;
                    return `<tr style="${ok ? '' : 'opacity:.45'}"><td><input type="checkbox" data-j="${j}" ${ok ? 'checked' : 'disabled'}></td><td>${U.escapeHtml(clean(it.item_name))}${ok ? '' : ' <i style="font-size:11px">(غير متاح / بلا سعر)</i>'}</td>
                    <td><input type="number" min="1" step="1" data-q="${j}" value="${U.escapeHtml(it.quantity)}"></td><td>${ok ? v5Money(it.list_price) : '—'}</td><td data-t="${j}">${ok ? v5Money(it.quantity * it.list_price) : '—'}</td></tr>`; }).join('')}</tbody></table>
                <div class="v5-foot"><span id="v5BunTot" style="font-weight:800"></span><span><button class="v5-sec" type="button" data-back>رجوع</button> <button class="v5-pri" type="button" data-add>إضافة المحدد للسلة</button></span></div>`;
            const recalc = () => {
                let t = 0;
                b.items.forEach((it, j) => {
                    const on = d.card.querySelector(`[data-j="${j}"]`), q = d.card.querySelector(`[data-q="${j}"]`), cell = d.card.querySelector(`[data-t="${j}"]`);
                    const line = on && on.checked ? (parseInt(q.value, 10) || 0) * it.list_price : 0;
                    if (it.list_price > 0 && cell) cell.textContent = v5Money((parseInt(q.value, 10) || 0) * it.list_price);
                    t += line;
                });
                const el = d.card.querySelector('#v5BunTot'); if (el) el.textContent = 'إجمالي المحدد: ' + v5Money(t) + ' ج.م';
            };
            d.card.oninput = recalc; d.card.onchange = recalc; recalc();
            d.card.onclick = ev => {
                if (ev.target.closest('[data-back]')) { showList(); wireList(); return; }
                if (!ev.target.closest('[data-add]')) return;
                const lines = [];
                b.items.forEach((it, j) => {
                    const on = d.card.querySelector(`[data-j="${j}"]`), q = parseInt(d.card.querySelector(`[data-q="${j}"]`).value, 10);
                    if (on && on.checked && q > 0) lines.push({ service_item_id: it.service_item_id, quantity: q, unit_price: it.list_price });
                });
                if (!lines.length) { U.toast('لم يتم تحديد أي صنف', 'error'); return; }
                d.close(); v5Report(lines.map(v5PushLine), 'الحزمة «' + b.name + '»');
            };
        };
        const wireList = () => {
            d.card.oninput = null; d.card.onchange = null;
            d.card.onclick = ev => {
                if (ev.target.closest('[data-close]')) { d.close(); return; }
                const c = ev.target.closest('.v5-bun'); if (c) showBundle(parseInt(c.dataset.i, 10));
            };
        };
        showList(); wireList();
    }

    function v5RepeatLine(idx) {
        const items = cart(), it = items[idx]; if (!it) return;
        if (it.stay_from) { U.toast('بند الإقامة له فترته الخاصة — لا يُكرَّر بالأيام', 'info'); return; }
        const base = it.service_date || v5HeaderDate();
        if (!ISO_RE.test(base || '')) { U.toast('حدد تاريخ هذا البند أولاً', 'error'); return; }
        const n = parseInt(prompt('عدد الأيام المتتالية (يشمل هذا اليوم) — مثال: 7', '7'), 10);
        if (!(n >= 2 && n <= 62)) return;
        it.service_date = base;
        const copies = [];
        for (let k = 1; k < n; k++) copies.push(Object.assign({}, it, { service_date: v5AddDays(base, k) }));
        items.splice(idx + 1, 0, ...copies);
        renderCartTable();
        U.toast(`تم إنشاء ${n} سطرًا بتواريخ متتالية`, 'success');
    }

    // one delegated listener for everything new (kept separate from the v4 handlers)
    document.addEventListener('click', async ev => {
        const t = ev.target && ev.target.closest ? ev.target.closest('[data-v5],[data-act="clear"]') : null; if (!t) return;
        if (t.dataset.act === 'clear') { setTimeout(() => { if (!cart().length && _v5Approval) { v5DropDraft(_v5Approval); v5RenderDraftBanner(); } }, 0); return; }
        const a = t.dataset.v5, idx = parseInt(t.dataset.idx, 10);
        if (a === 'history') showApprovalHistory(_v5Approval);
        else if (a === 'last') v5LastSessions();
        else if (a === 'bundles') v5Bundles();
        else if (a === 'chip') { try { await ensureCatalog(); } catch (_) { return; } const it = (window.allServiceItemsForSearch || []).find(i => String(i.id) === String(t.dataset.id)); if (it) selectServiceItem(it.id, it.item_name, it._price); }
        else if (a === 'draft-restore') {
            const d = v5ReadDraft(_v5Approval); if (!d) return;
            window.cartItems = d.items; if (d.date && $('purchaseDate') && !$('purchaseDate').value) $('purchaseDate').value = d.date;
            renderCartTable(); v5RenderDraftBanner(); U.toast('تم استرجاع المسودة', 'success');
        }
        else if (a === 'draft-drop') { v5DropDraft(_v5Approval); v5RenderDraftBanner(); }
        else if (a === 'repeat') v5RepeatLine(idx);
        else if (a === 'datedown') {
            const items = cart(), src = items[idx]; if (!src) return;
            const d = src.service_date || v5HeaderDate(); if (!ISO_RE.test(d || '')) { U.toast('حدد تاريخ هذا البند أولاً', 'error'); return; }
            for (let k = idx + 1; k < items.length; k++) if (!items[k].stay_from) items[k].service_date = d;
            renderCartTable();
        }
    });
    document.addEventListener('change', ev => {
        const t = ev.target; if (!t || !t.classList) return;
        if (t.classList.contains('pe-line-date')) updateLine(parseInt(t.dataset.idx, 10), { service_date: t.value });
        if (t.id === 'purchaseDate') renderCartTable();
    });
    // keyboard: select-all on quantity/price, Ctrl+Enter saves, F2 jumps to the search box
    document.addEventListener('focusin', ev => { const t = ev.target; if (t && (t.id === 'cartQuantity' || t.id === 'cartPrice') && t.select) setTimeout(() => t.select(), 0); });
    document.addEventListener('keydown', ev => {
        const form = $('purchaseForm'); if (!form || form.classList.contains('hidden')) return;
        if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); submitMultiPurchase(); }
        else if (ev.key === 'F2') { ev.preventDefault(); const s = $('serviceItemSearchInput'); if (s) { s.focus(); s.select(); } }
    });

    // duplicate warning dialog → Promise<boolean>
    function v5ConfirmDuplicates(dups) {
        return new Promise(resolve => {
            const d = v5Dialog(`<h3>⚠ تنبيه: صنف مسجل بنفس التاريخ</h3>
                <div style="font-size:13px;color:#475569;margin-bottom:8px">الأصناف التالية سبق تسجيلها على هذه الموافقة بنفس التاريخ. يمكنك المتابعة إن كان التكرار مقصودًا.</div>
                <table class="v5-tbl"><thead><tr><th>الصنف</th><th>التاريخ</th><th>المسجل سابقًا</th></tr></thead><tbody>${dups.map(x =>
                    `<tr><td>${U.escapeHtml(clean(x.item))}</td><td>${U.escapeHtml(x.date)}</td><td>${x.where === 'saved' ? 'كمية ' + U.escapeHtml(x.existing_qty) : 'مكرر داخل هذه السلة'}</td></tr>`).join('')}</tbody></table>
                <div class="v5-foot"><button class="v5-sec" type="button" data-no>رجوع للمراجعة</button><button class="v5-warn" type="button" data-yes>حفظ رغم التكرار</button></div>`);
            d.card.addEventListener('click', ev => { if (ev.target.closest('[data-yes]')) { d.close(); resolve(true); } else if (ev.target.closest('[data-no]')) { d.close(); resolve(false); } });
            d.el.addEventListener('mousedown', ev => { if (ev.target === d.el) resolve(false); });
        });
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
    relabelDispenseDate();
    updateReady();
    console.log('✅ Purchases Enhanced module loaded (v5 — server-side save, per-line dates, locked prices, duplicate warning, drafts, repeat-last, bundles; v4.2 — one-off «صنف آخر», stay periods, admin late purchases, past-entries dialog, unified categories, compound-price steps, guided UI)');
})();