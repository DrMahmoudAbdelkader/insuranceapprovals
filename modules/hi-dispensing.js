/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «صرف جديد» · formerly purchases-enhanced.js ══ */
/**
 * Purchases Enhanced Module — Multi-item dispensing
 * v3  — drop-in replacement for v2 (same file name, same global function names, same element ids → index.html is unchanged).
 *
 * ROOT-CAUSE FIX — «newly added services never appear, old ones do»
 *   The v2 module requested  service_items_backup?limit=10000  but the API (PostgREST / Supabase "max rows") silently returns at most
 *   1000 rows per request. Rows were sorted by item_name, so only the first 1000 names ever reached the dropdown; every service that
 *   sorts after that (all the Arabic-named booklet services, ~1450 of 2450 rows) was simply never loaded.
 *   → the catalogue is now loaded in PAGES (stable order by id, total taken from Content-Range, remaining pages fetched in parallel).
 *   The header of the screen shows how many services were loaded, and there is a refresh button.
 *
 * CATEGORIES
 *   • the service-type list is fetched fresh (never from a stale cache), so categories created by a migration show up immediately;
 *   • the category <select> is replaced by compact chips with item counts; categories that contain no active service are not shown at all;
 *   • search ignores diacritics / alef & ya & ta-marbuta variants / Arabic-Indic digits and matches several words in any order.
 *
 * INTERFACE
 *   • card layout, modern inputs, richer item dropdown (category, variant, price, review flag, keyboard ↑ ↓ Enter Esc, match highlight);
 *   • selected-service panel with the price quotation (price basis, rules, source) – always shown, basis block when available;
 *   • cart: quantity stepper, price editable per line with «modified vs proposed» flag, totals strip, clear-cart;
 *   • Enter in the quantity / price boxes adds the line.
 *
 * KEPT FROM v2:  single cart state (window.cartItems) · double-submit lock · save-vs-dashboard error separation · approval re-check
 *                at submit · same item at a different price = separate line · escaping + delegated handlers · mandatory insurance dialog.
 * ALSO FIXED:    editing the search text after choosing a service used to keep the OLD id with the NEW text in the cart; the selection is
 *                now cleared as soon as the text no longer matches, and the cart always uses the catalogue name of the chosen id.
 */

(function () {
    'use strict';

    if (!window.RCM) { console.error('purchases-enhanced: shared-utils.js (window.RCM) is required'); return; }
    const U = window.RCM;
    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const $ = id => document.getElementById(id);
    const MAX_DROPDOWN = 60;
    const PAGE = 1000;          // the API never returns more than this per request

    let _submitting = false;
    let _typeFilter = '';       // '' = all categories
    let _activeIdx = -1;        // keyboard highlight in the item dropdown
    let _typeNames = {};        // id -> name (fresh)
    let _loadInfo = { count: 0, at: null, error: null };
    const _patientSeq = U.sequence();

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

        #purchasePatientResults,#serviceItemsDropdown{background:#fff;border:1px solid #e2e8f0;border-radius:14px;box-shadow:0 18px 40px -16px rgba(15,23,42,.35);max-height:380px;overflow-y:auto;z-index:50;padding:4px}
        #serviceItemsDropdown{position:absolute;right:0;left:0;top:100%;margin-top:6px}
        #purchasePatientResults .pe-patient-row{display:flex;gap:10px;align-items:center;padding:9px 10px!important;border:0!important;border-radius:10px;cursor:pointer}
        #purchasePatientResults .pe-patient-row:hover{background:#eef2ff}
        .pe-avatar{flex:0 0 auto;width:36px;height:36px;border-radius:50%;background:linear-gradient(135deg,#a5b4fc,#6366f1);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:14px}

        #hiTypeBar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:2px 0 10px}
        .pe-chip{border:1.5px solid #e2e8f0;background:#fff;color:#475569;border-radius:999px;padding:4px 11px;font-size:12px;font-weight:700;cursor:pointer;transition:all .12s;display:inline-flex;gap:6px;align-items:center;line-height:1.6}
        .pe-chip:hover{border-color:#a5b4fc;color:#4338ca}
        .pe-chip.on{background:#4f46e5;border-color:#4f46e5;color:#fff}
        .pe-chip small{font-weight:600;opacity:.7;font-size:11px}
        .pe-meta{margin-inline-start:auto;font-size:11.5px;color:#64748b;display:flex;gap:8px;align-items:center}
        .pe-meta button{border:0;background:#f1f5f9;border-radius:8px;padding:3px 8px;cursor:pointer;color:#334155;font-weight:700}
        .pe-meta button:hover{background:#e2e8f0}
        .pe-meta.err{color:#b91c1c}

        .pe-item-row{display:flex!important;gap:12px;align-items:center;justify-content:space-between;padding:9px 11px!important;border-radius:10px;cursor:pointer;border:0!important}
        .pe-item-row:hover,.pe-item-row.is-active{background:#eef2ff}
        .pe-it-name{font-weight:700;font-size:13.5px;color:#0f172a;line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        .pe-it-name mark{background:#fde68a;color:inherit;border-radius:3px;padding:0 1px}
        .pe-it-meta{display:flex;flex-wrap:wrap;gap:5px;margin-top:3px;align-items:center}
        .pe-tag{font-size:10.5px;font-weight:700;padding:1px 8px;border-radius:999px;background:#e0e7ff;color:#3730a3}
        .pe-tag.var{background:#f1f5f9;color:#475569}
        .pe-tag.warn{background:#fee2e2;color:#b91c1c}
        .pe-it-price{flex:0 0 auto;text-align:left;font-weight:800;color:#047857;font-size:14px;white-space:nowrap}
        .pe-it-price small{display:block;font-size:10px;font-weight:600;color:#94a3b8}
        .pe-it-price.none{color:#94a3b8;font-weight:600}
        .pe-hint{padding:10px 12px;color:#64748b;font-size:12.5px;text-align:center}
        .pe-skel{height:44px;margin:6px;border-radius:10px;background:linear-gradient(90deg,#f1f5f9,#e2e8f0,#f1f5f9);background-size:200% 100%;animation:peSk 1.1s infinite}
        @keyframes peSk{to{background-position:-200% 0}}

        #hiQuoteBox .pe-q{border:1px solid #c7d2fe;background:linear-gradient(180deg,#eef2ff,#f8faff);border-radius:14px;padding:12px 14px;font-size:12.5px;line-height:1.8;color:#1e293b}
        #hiQuoteBox .pe-q-top{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start}
        #hiQuoteBox .pe-q-name{font-weight:800;font-size:14px;line-height:1.5}
        #hiQuoteBox .pe-q-price{font-size:12px;color:#475569;text-align:left}
        #hiQuoteBox .pe-q-price b{font-size:17px;color:#047857}
        #hiQuoteBox details{margin-top:6px}
        #hiQuoteBox summary{cursor:pointer;font-weight:700;color:#4338ca}
        #hiQuoteBox .pe-warn{color:#b91c1c;font-weight:700;margin-top:4px}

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

    async function loadTypesFresh() {
        try {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/service_types?select=id,type_name,is_active&order=type_name.asc&limit=1000`, { headers: window.getHeaders() });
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
                const [types, rows] = await Promise.all([
                    loadTypesFresh(),
                    (async () => {
                        try { return await loadAllItems(FULL_COLS); }          // pricing-basis columns exist after hi_services_catalog_2017*.sql
                        catch (e) { if (e?.response?.status !== 400) throw e; return await loadAllItems(BASE_COLS); }
                    })()
                ]);
                _typeNames = {}; types.forEach(t => { _typeNames[String(t.id)] = t.type_name; });
                // make new categories visible to the rest of the app too, without replacing anything it already holds
                const old = Array.isArray(window.serviceTypes) ? window.serviceTypes : [];
                const known = new Set(old.map(t => String(t.id)));
                types.forEach(t => { if (!known.has(String(t.id))) old.push(t); });
                window.serviceTypes = old;

                rows.forEach(r => {
                    r._n = norm([r.item_name, r.variant_label, r.price_group].filter(Boolean).join(' '));
                    r._type = _typeNames[String(r.type_id)] || '';
                });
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

    // ── category chips (replace the long <select>) ───────────────────────────
    function typeBar() {
        let bar = $('hiTypeBar');
        if (bar) return bar;
        const sel = $('purchaseType');
        const input = $('serviceItemSearchInput');
        const host = sel || input;
        if (!host) return null;
        bar = document.createElement('div');
        bar.id = 'hiTypeBar'; bar.dir = 'rtl';
        if (sel) { sel.style.display = 'none'; sel.parentNode.insertBefore(bar, sel.nextSibling); }
        else { const wrap = input.parentNode; wrap.parentNode.insertBefore(bar, wrap); }
        return bar;
    }

    function renderTypeBar() {
        const bar = typeBar(); if (!bar) return;
        const rows = window.allServiceItemsForSearch || [];
        const counts = new Map();
        rows.forEach(r => counts.set(String(r.type_id), (counts.get(String(r.type_id)) || 0) + 1));
        const cats = Array.from(counts.entries())
            .map(([id, n]) => ({ id, n, name: _typeNames[id] || ('#' + id) }))
            .sort((a, b) => b.n - a.n);                                         // categories with no active service are not shown at all
        if (_typeFilter && !counts.has(_typeFilter)) _typeFilter = '';
        const chip = (id, label, n) => `<button type="button" class="pe-chip${_typeFilter === id ? ' on' : ''}" data-type="${U.escapeHtml(id)}">${U.escapeHtml(label)}<small>${n}</small></button>`;
        const meta = _loadInfo.error
            ? `<span class="pe-meta err">تعذر تحميل الأصناف <button type="button" data-act="reload">إعادة المحاولة</button></span>`
            : `<span class="pe-meta">${rows.length} صنف متاح <button type="button" data-act="reload" title="تحديث قائمة الأصناف">⟳ تحديث</button></span>`;
        bar.innerHTML = chip('', 'الكل', rows.length) + cats.map(c => chip(c.id, c.name, c.n)).join('') + meta;
        const sel = $('purchaseType'); if (sel) sel.value = _typeFilter;        // keep the hidden select in sync for any code that reads it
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
        window.cartItems = [];
        renderCartTable();
        if ($('purchaseDate') && !$('purchaseDate').value) $('purchaseDate').value = U.localISODate();   // convenience: default to today
        ensureCatalog().catch(() => { /* surfaced when the dropdown is opened */ });  // warm the item list while the user picks an approval

        // insurance number + usufruct law of this patient (health-insurance patients only) with a deliberate edit button
        let bar = $('hiInsuranceBar');
        if (!bar) { bar = document.createElement('div'); bar.id = 'hiInsuranceBar'; const sa = $('purchaseApproval'); sa.parentNode.insertBefore(bar, sa); }
        if (window.HIPatientInsurance) window.HIPatientInsurance.mountBar(bar, id); else bar.innerHTML = '';

        const selectApproval = $('purchaseApproval');
        selectApproval.innerHTML = '<option value="">جاري التحميل...</option>';
        try {
            const today = U.localISODate();
            // only approvals that are still valid today (status can lag until updateExpiredApprovals runs)
            const res = await axios.get(
                `${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,description,expiry_date` +
                `&patient_id=eq.${U.intId(id)}&status=eq.active` +
                `&or=(expiry_date.is.null,expiry_date.gte.${today})&order=issue_date.desc,id.desc`,
                { headers: window.getHeaders() }
            );
            const rows = res.data || [];
            if (rows.length) {
                selectApproval.innerHTML = '<option value="">اختر الموافقة</option>' + rows.map(a =>
                    `<option value="${U.escapeHtml(a.id)}" data-desc="${U.escapeHtml(a.description || '')}">` +
                    `${U.escapeHtml(a.approval_number)} - ${U.escapeHtml(a.description || 'بدون وصف')}` +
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
    }

    function onApprovalChange() {
        const sel = $('purchaseApproval');
        const descDiv = $('approvalDescription');
        if (!sel || !descDiv) return;
        const opt = sel.options[sel.selectedIndex];
        descDiv.innerText = (sel.value && opt) ? 'الوصف: ' + (opt.dataset.desc || '') : '';
    }

    // ── Service item dropdown ────────────────────────────────────────────────
    function highlight(text, tokens) {
        const e = U.escapeHtml;
        const s = String(text == null ? '' : text);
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

    function setActive(idx) {
        const dd = $('serviceItemsDropdown'); if (!dd) return;
        const rows = dd.querySelectorAll('.pe-item-row');
        if (!rows.length) { _activeIdx = -1; return; }
        _activeIdx = (idx + rows.length) % rows.length;
        rows.forEach((r, i) => r.classList.toggle('is-active', i === _activeIdx));
        rows[_activeIdx].scrollIntoView({ block: 'nearest' });
    }

    async function showServiceItemsDropdown() {
        injectStyles();
        const searchInput = $('serviceItemSearchInput');
        const dropdown = $('serviceItemsDropdown');
        if (!searchInput || !dropdown) return;
        if (searchInput.parentNode && getComputedStyle(searchInput.parentNode).position === 'static') searchInput.parentNode.style.position = 'relative';

        if (!window.__purchaseCatalogPromise || !(window.allServiceItemsForSearch || []).length) {
            dropdown.innerHTML = '<div class="pe-skel"></div><div class="pe-skel"></div><div class="pe-skel"></div>';
            dropdown.classList.remove('hidden');
        }
        try {
            await ensureCatalog();
        } catch (e) {
            dropdown.innerHTML = '<div class="pe-hint" style="color:#dc2626">تعذر تحميل قائمة الأصناف — اضغط «إعادة المحاولة» أعلاه</div>';
            dropdown.classList.remove('hidden');
            renderTypeBar();
            U.toast('تعذر تحميل قائمة الأصناف: ' + U.errMsg(e), 'error');
            return;
        }

        const term = searchInput.value.trim();
        const filtered = searchItems(term, _typeFilter);
        const tokens = norm(term) ? term.toLowerCase().split(/\s+/).filter(Boolean) : [];

        if (filtered.length) {
            const shown = filtered.slice(0, MAX_DROPDOWN);
            dropdown.innerHTML = shown.map(item => {
                const hasPrice = item.public_price != null && U.num(item.public_price) > 0;
                return `
                <div class="dropdown-item pe-item-row" role="option" data-id="${U.escapeHtml(item.id)}" data-name="${U.escapeHtml(item.item_name)}"
                     data-price="${item.public_price != null ? U.escapeHtml(item.public_price) : ''}">
                    <div style="min-width:0">
                        <div class="pe-it-name">${highlight(item.item_name, tokens)}</div>
                        <div class="pe-it-meta">
                            ${item._type ? `<span class="pe-tag">${U.escapeHtml(item._type)}</span>` : ''}
                            ${item.variant_label ? `<span class="pe-tag var">${U.escapeHtml(item.variant_label)}</span>` : ''}
                            ${item.price_review ? '<span class="pe-tag warn">⚠ يحتاج مراجعة</span>' : ''}
                        </div>
                    </div>
                    <div class="pe-it-price${hasPrice ? '' : ' none'}">${hasPrice ? U.money(item.public_price, 2) + '<small>ج.م</small>' : 'بدون سعر'}</div>
                </div>`;
            }).join('') +
                (filtered.length > shown.length
                    ? `<div class="pe-hint">يوجد ${filtered.length - shown.length} صنف آخر — أكمل الكتابة أو اختر تصنيفاً لتضييق النتائج</div>` : '');
            _activeIdx = -1;
        } else {
            dropdown.innerHTML = '<div class="pe-hint">❌ لا توجد أصناف تطابق البحث' + (_typeFilter ? ' في هذا التصنيف — جرّب «الكل»' : '') + '</div>';
            _activeIdx = -1;
        }
        dropdown.classList.remove('hidden');
    }
    const filterServiceItemsDropdown = U.debounce(showServiceItemsDropdown, 150);

    // ── Price quotation: why the proposed price is what it is ────────────────
    // Needs hi_price_bases + the new columns of service_items_backup. Without them only the compact selected-service panel is shown
    // and the screen behaves exactly as before (price pre-filled from public_price, editable).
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
    function hideQuote() { const b = $('hiQuoteBox'); if (b) { b.style.display = 'none'; b.innerHTML = ''; } _listPrice = null; _quoteItem = null; }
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
        const hasPrice = item.public_price != null && U.num(item.public_price) > 0;
        box.innerHTML = `<div class="pe-q">
            <div class="pe-q-top">
                <div>
                    <div class="pe-q-name">${e(item.item_name)}</div>
                    <div class="pe-it-meta">
                        ${item._type ? `<span class="pe-tag">${e(item._type)}</span>` : ''}
                        ${item.variant_label ? `<span class="pe-tag var">${e(item.variant_label)}</span>` : ''}
                    </div>
                </div>
                <div class="pe-q-price">${b ? 'عرض السعر — ' + e(b.title) + '<br>' : 'السعر المقترح<br>'}<b>${hasPrice ? U.money(item.public_price, 2) + ' ج.م' : 'غير محدد'}</b>${item.price_year ? ' <span>(أسعار ' + e(item.price_year) + ')</span>' : ''}</div>
            </div>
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
        $('serviceItemSearchInput').value = (it && it.item_name) || name;
        $('selectedServiceItemId').value = id;
        $('serviceItemsDropdown').classList.add('hidden');
        let p = price;
        if (p === undefined || p === '') p = it && it.public_price;
        const listPrice = (p !== undefined && p !== null && p !== '' && U.num(p) > 0) ? U.num(p) : null;
        _listPrice = listPrice;
        const priceInput = $('cartPrice');
        // (re)fill when empty OR when the current value was only auto-filled by a previous selection; a price the user typed is kept
        if (priceInput && listPrice !== null && (!priceInput.value || priceInput.dataset.auto === '1')) {
            priceInput.value = listPrice; priceInput.dataset.auto = '1';   // proposal only; cartPrice stays editable
        }
        renderQuote(it);
        if ($('cartQuantity')) $('cartQuantity').focus();
    }

    // ── Cart ─────────────────────────────────────────────────────────────────
    function addItemToCart() {
        const itemId   = U.intId($('selectedServiceItemId').value);
        const quantity = parseInt($('cartQuantity').value, 10);
        const price    = U.round2($('cartPrice').value);
        const cat      = (window.allServiceItemsForSearch || []).find(i => i.id === itemId);
        const itemName = (cat && cat.item_name) || $('serviceItemSearchInput').value.trim();   // the catalogue name of the chosen id, never stale text

        if (itemId === null || !itemName)    { U.toast('اختر صنفاً من القائمة أولاً', 'error'); return; }
        if (!(quantity > 0))                 { U.toast('الكمية يجب أن تكون أكبر من صفر', 'error'); return; }
        if (!(price > 0))                    { U.toast('السعر يجب أن يكون أكبر من صفر', 'error'); return; }

        const items = cart();
        // merge only when it is the same item AT THE SAME PRICE
        const existing = items.find(i => i.service_item_id === itemId && U.round2(i.unit_price) === price);
        if (existing) {
            existing.quantity += quantity;
            existing.total = U.round2(existing.quantity * existing.unit_price);
        } else {
            items.push({
                service_item_id: itemId, item_name: itemName, quantity, unit_price: price, total: U.round2(quantity * price),
                list_price: (cat && U.num(cat.public_price) > 0) ? U.num(cat.public_price) : null, type_name: (cat && cat._type) || ''
            });
        }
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

    function renderCartTable() {
        injectStyles();
        const tbody = $('cartItemsBody');
        if (!tbody) return;
        const items = cart();
        const sum = cartSummary();
        if (!items.length) {
            tbody.innerHTML = '<tr><td colspan="5" class="p-3 text-center text-gray-400">🛒 السلة فارغة — ابحث عن خدمة وأضفها</td></tr>';
            $('cartTotal').innerText = '0.00';
            if (sum) sum.innerHTML = '';
            return;
        }
        let total = 0, qty = 0;
        tbody.innerHTML = items.map((item, idx) => {
            total += item.total; qty += item.quantity;
            const edited = item.list_price != null && U.round2(item.unit_price) !== U.round2(item.list_price);
            return `<tr class="border-b pe-line">
                <td class="p-2"><div class="pe-ln-name">${U.escapeHtml(item.item_name)}</div>${item.type_name ? `<div class="pe-ln-cat">${U.escapeHtml(item.type_name)}</div>` : ''}</td>
                <td class="p-2 text-center"><span class="pe-step">
                    <button type="button" data-act="dec" data-idx="${idx}" aria-label="إنقاص">−</button>
                    <input type="number" min="1" step="1" class="pe-line-qty" data-idx="${idx}" value="${U.escapeHtml(item.quantity)}">
                    <button type="button" data-act="inc" data-idx="${idx}" aria-label="زيادة">+</button></span></td>
                <td class="p-2 text-center"><input type="number" min="0" step="0.01" class="pe-price-in pe-line-price" data-idx="${idx}" value="${U.escapeHtml(item.unit_price)}">
                    ${edited ? `<span class="pe-edited">⚠ المقترح ${U.money(item.list_price, 2)}</span>` : ''}</td>
                <td class="p-2 text-center font-semibold">${U.money(item.total, 2)}</td>
                <td class="p-2 text-center"><button type="button" class="pe-del" data-act="del" data-idx="${idx}" aria-label="حذف"><i class="ri-delete-bin-line"></i></button></td>
            </tr>`;
        }).join('');
        $('cartTotal').innerText = U.money(total, 2);
        if (sum) sum.innerHTML = `<span class="pe-pill">البنود: <b>${items.length}</b></span><span class="pe-pill">إجمالي الكميات: <b>${qty}</b></span>
            <button type="button" data-act="clear">تفريغ السلة</button>`;
    }

    function removeCartItem(idx) {
        cart().splice(idx, 1);
        renderCartTable();
    }

    function updateLine(idx, patch) {
        const it = cart()[idx]; if (!it) return;
        if (patch.quantity !== undefined) { const q = parseInt(patch.quantity, 10); if (q > 0) it.quantity = q; }
        if (patch.unit_price !== undefined) { const p = U.round2(patch.unit_price); if (p > 0) it.unit_price = p; else U.toast('السعر يجب أن يكون أكبر من صفر', 'error'); }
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
        if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) { U.toast('أدخل تاريخ الخدمة', 'error'); return; }
        if (!items.length)              { U.toast('أضف أصنافاً', 'error'); return; }
        if (serviceDate > U.localISODate() && !confirm('تاريخ الخدمة في المستقبل. هل تريد المتابعة؟')) return;

        const btn = document.querySelector('[onclick*="submitMultiPurchase"]');
        const btnHtml = btn ? btn.innerHTML : '';
        _submitting = true;
        if (btn) { btn.disabled = true; btn.classList.add('opacity-50'); btn.innerHTML = '⏳ جارٍ الحفظ...'; }

        let saved = false;
        try {
            // the approval may have expired / been cancelled since it was selected
            const chk = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=status,expiry_date&id=eq.${approvalId}`, { headers: window.getHeaders() });
            const ap = chk.data && chk.data[0];
            if (!ap || ap.status !== 'active' || (ap.expiry_date && ap.expiry_date < serviceDate)) {
                U.toast('هذه الموافقة لم تعد سارية في تاريخ الخدمة المحدد', 'error');
                return;
            }

            // first dispensing for a health-insurance patient who still has no الرقم التأميني / قانون الانتفاع: mandatory dialog.
            // Fails CLOSED: without the helper module nothing is saved.
            const HI = window.HIPatientInsurance;
            if (!HI) { U.toast('وحدة بيانات التأمين غير محمّلة — أعد تحميل الصفحة', 'error'); return; }
            if (!(await HI.ensureForPatient(window.selectedPatientForPurchase))) { U.toast('لم يتم حفظ الصرف: الرقم التأميني وقانون الانتفاع إلزاميان للمريض', 'error'); return; }
            const hb = $('hiInsuranceBar'); if (hb) HI.mountBar(hb, window.selectedPatientForPurchase);

            const uid = window.currentUser?.user?.id || null;
            const purchases = items.map(item => ({
                approval_id:     approvalId,
                service_item_id: item.service_item_id,
                quantity:        item.quantity,
                unit_price:      item.unit_price,
                service_date:    serviceDate,
                created_by:      uid
            }));

            // one request = one transaction: all lines are saved or none are
            await axios.post(`${SUPABASE_URL}/rest/v1/purchases`, purchases,
                { headers: { ...window.getHeaders(), Prefer: 'return=minimal' } });
            saved = true;

            U.toast(`تم تسجيل ${items.length} صنف بنجاح`, 'success');
            window.cartItems = [];
            renderCartTable();
            $('purchaseForm').classList.add('hidden');
            $('purchasePatientSearch').value = '';
            $('purchaseDate').value = '';
            $('purchaseApproval').innerHTML = '<option value="">اختر الموافقة</option>';
            if ($('approvalDescription')) $('approvalDescription').innerText = '';
            if ($('hiInsuranceBar')) $('hiInsuranceBar').innerHTML = '';
            hideQuote();
            window.selectedPatientForPurchase = null;
        } catch (e) {
            console.error('Submit error:', e);
            U.toast('خطأ في حفظ البيانات: ' + U.errMsg(e), 'error');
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
            const it = t.closest('.pe-item-row');
            if (it) { selectServiceItem(it.dataset.id, it.dataset.name, it.dataset.price === '' ? undefined : it.dataset.price); return; }
            const chip = t.closest('.pe-chip');
            if (chip) { setTypeFilter(chip.dataset.type); return; }
            const act = t.closest('[data-act]');
            if (act) {
                const a = act.dataset.act, idx = parseInt(act.dataset.idx, 10);
                if (a === 'reload') { refreshServiceCatalog(); return; }
                if (a === 'del')   { removeCartItem(idx); return; }
                if (a === 'inc')   { const l = cart()[idx]; if (l) updateLine(idx, { quantity: l.quantity + 1 }); return; }
                if (a === 'dec')   { const l = cart()[idx]; if (l && l.quantity > 1) updateLine(idx, { quantity: l.quantity - 1 }); return; }
                if (a === 'clear') { if (confirm('تفريغ كل الأصناف من السلة؟')) { window.cartItems = []; renderCartTable(); } return; }
            }
            // click elsewhere closes the two dropdowns
            const dd = $('serviceItemsDropdown');
            if (dd && !dd.classList.contains('hidden') && !t.closest('#serviceItemsDropdown') && t.id !== 'serviceItemSearchInput') dd.classList.add('hidden');
            const pr = $('purchasePatientResults');
            if (pr && !pr.classList.contains('hidden') && !t.closest('#purchasePatientResults') && t.id !== 'purchasePatientSearch') pr.classList.add('hidden');
        });

        document.addEventListener('change', ev => {
            const t = ev.target; if (!t || !t.classList) return;
            if (t.classList.contains('pe-line-qty'))   updateLine(parseInt(t.dataset.idx, 10), { quantity: t.value });
            if (t.classList.contains('pe-line-price')) updateLine(parseInt(t.dataset.idx, 10), { unit_price: t.value });
        });

        document.addEventListener('input', ev => {
            const t = ev.target;
            if (t && t.id === 'serviceItemSearchInput') {                   // text edited after a choice → the choice no longer applies
                const sid = $('selectedServiceItemId');
                if (sid && sid.value) {
                    const it = (window.allServiceItemsForSearch || []).find(i => String(i.id) === String(sid.value));
                    if (!it || it.item_name !== t.value) { sid.value = ''; hideQuote(); }
                }
            }
        });

        document.addEventListener('keydown', ev => {
            const t = ev.target; if (!t) return;
            if (t.id === 'serviceItemSearchInput') {
                const dd = $('serviceItemsDropdown');
                const open = dd && !dd.classList.contains('hidden');
                if (ev.key === 'ArrowDown') { ev.preventDefault(); if (!open) showServiceItemsDropdown(); else setActive(_activeIdx + 1); }
                else if (ev.key === 'ArrowUp' && open) { ev.preventDefault(); setActive(_activeIdx - 1); }
                else if (ev.key === 'Enter' && open) {
                    const rows = dd.querySelectorAll('.pe-item-row');
                    const row = rows[_activeIdx >= 0 ? _activeIdx : 0];
                    if (row) { ev.preventDefault(); selectServiceItem(row.dataset.id, row.dataset.name, row.dataset.price === '' ? undefined : row.dataset.price); }
                }
                else if (ev.key === 'Escape' && open) dd.classList.add('hidden');
            } else if ((t.id === 'cartQuantity' || t.id === 'cartPrice') && ev.key === 'Enter') {
                ev.preventDefault(); addItemToCart();
            }
        });
    }
    _wireDelegation();

    // manual refresh (button in the category bar) — also useful right after running a catalogue migration
    async function refreshServiceCatalog() {
        const bar = $('hiTypeBar');
        if (bar) { const m = bar.querySelector('.pe-meta'); if (m) m.textContent = 'جارٍ التحديث…'; }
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
    console.log('✅ Purchases Enhanced module loaded (v3 — paged catalogue)');
})();