/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «مرتجع صرف» · v2 ══ */
/**
 * Refunds v2
 *  • partial refunds BY QUANTITY (return 1 of 5) — a stay period can only be refunded whole
 *  • claimed purchases are LOCKED: they are shown (with their claim number) but can never be refunded
 *  • one atomic server call (hi_refund_purchase) instead of three client requests + manual rollback
 *  • redesigned screen: status tabs, results grouped per approval, refund drawer with live totals
 * Needs: hi_workflow_v5.sql
 */
(function () {
    'use strict';
    window.refundsModuleReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
    const num = v => (U && U.num ? U.num(v) : (Number(v) || 0));
    const round2 = v => (U && U.round2 ? U.round2(v) : Math.round((Number(v) + Number.EPSILON) * 100) / 100);
    const fmt = v => (U && U.money ? U.money(v) : num(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const hdr = () => ({ ...(window.getHeaders ? window.getHeaders() : {}), 'Content-Type': 'application/json' });
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'info'); };
    const $ = id => document.getElementById(id);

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

    const MAX_ROWS = 500;
    const REASONS = [
        ['wrong_entry', 'إدخال خاطئ (كمية/سعر/صنف)'], ['accidental_submit', 'تم الإدخال عن طريق الخطأ'], ['duplicate', 'إدخال مكرر'],
        ['expired_approval', 'موافقة منتهية عند التسجيل'], ['patient_cancelled', 'إلغاء من المريض'], ['insurance_rejection', 'رفض من التأمين'], ['other', 'سبب آخر']
    ];

    let mode = 'open';                       // open | claimed | refunded
    let rows = [];                           // purchases currently on screen
    let claimNo = {};                        // claim id → claim number
    let refundInfo = {};                     // refund id → { by, at } (who refunded it and when — Cairo time shown)
    let current = null;                      // purchase being refunded
    let patientId = null, patientLabel = '';
    let pSeq = 0, sSeq = 0, busy = false, debounce = null;

    function canRefund() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('refunds');
        return typeof window.hasPermission === 'function' ? window.hasPermission('refund_purchase') : false;
    }
    const filterValue = s => encodeURIComponent(String(s || '').replace(/[,()*%\\"]/g, ' ').trim());

    function injectStyles() {
        if ($('rfStyle')) return;
        const st = document.createElement('style'); st.id = 'rfStyle';
        st.textContent = `
        #refundsSection .rf-wrap{max-width:1100px;margin:0 auto}
        .rf-hero{background:linear-gradient(135deg,#be123c,#e11d48);color:#fff;border-radius:18px;padding:18px 22px;margin-bottom:14px}
        .rf-hero h2{font-size:21px;font-weight:800;margin:0}.rf-hero p{opacity:.9;font-size:13px;margin:4px 0 0}
        .rf-panel{background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:14px;margin-bottom:12px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
        .rf-filters{display:grid;grid-template-columns:2fr 1.3fr 1fr auto;gap:10px;align-items:end}
        @media(max-width:800px){.rf-filters{grid-template-columns:1fr 1fr}}
        .rf-filters label{display:block;font-size:12px;font-weight:700;color:#475569;margin-bottom:4px}
        .rf-in{width:100%;border:1px solid #cbd5e1;border-radius:11px;padding:9px 12px;font-size:14px;background:#fff}
        .rf-in:focus{outline:2px solid #fda4af;border-color:#e11d48}
        .rf-btn{border:0;border-radius:11px;padding:10px 18px;font-weight:800;cursor:pointer;background:#e11d48;color:#fff}
        .rf-btn:hover{background:#be123c}.rf-btn:disabled{opacity:.5;cursor:not-allowed}
        .rf-btn.sec{background:#e2e8f0;color:#334155}.rf-btn.sec:hover{background:#cbd5e1}
        .rf-tabs{display:flex;gap:6px;margin-top:12px;flex-wrap:wrap}
        .rf-tab{border:1px solid #e2e8f0;background:#f8fafc;border-radius:999px;padding:6px 14px;font-size:13px;font-weight:700;cursor:pointer;color:#475569}
        .rf-tab.on{background:#fff1f2;border-color:#e11d48;color:#be123c}
        .rf-grp{background:#fff;border:1px solid #e5e7eb;border-radius:14px;margin-bottom:10px;overflow:hidden}
        .rf-gh{background:#f8fafc;padding:10px 14px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;border-bottom:1px solid #e5e7eb}
        .rf-gh b{font-size:14px}.rf-gh span{font-size:12px;color:#64748b}
        .rf-row{display:grid;grid-template-columns:2.4fr .8fr .9fr 1fr 1fr auto;gap:8px;padding:9px 14px;border-bottom:1px solid #f1f5f9;align-items:center;font-size:13px}
        .rf-row:last-child{border-bottom:0}
        @media(max-width:800px){.rf-row{grid-template-columns:1fr 1fr}}
        .rf-it{font-weight:700}.rf-tag{display:inline-block;font-size:11px;border-radius:999px;padding:1px 8px;margin-inline-start:6px;background:#fef3c7;color:#92400e}
        .rf-lock{background:#f1f5f9;color:#475569;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:700}
        .rf-do{border:1px solid #fecdd3;background:#fff1f2;color:#be123c;border-radius:9px;padding:5px 14px;font-weight:800;cursor:pointer}
        .rf-do:hover{background:#ffe4e6}
        .rf-empty{text-align:center;color:#94a3b8;padding:36px 0;font-size:14px}
        .rf-pick{position:absolute;z-index:60;background:#fff;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.15);width:100%;max-height:230px;overflow:auto;margin-top:4px}
        .rf-pick div.rf-pi{padding:9px 12px;cursor:pointer;border-bottom:1px solid #f1f5f9}.rf-pick div.rf-pi:hover{background:#fff1f2}
        .rf-ovl{position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9998;display:none;align-items:center;justify-content:center;padding:12px}
        .rf-ovl.on{display:flex}
        .rf-card{background:#fff;border-radius:18px;width:520px;max-width:100%;max-height:92vh;overflow:auto;box-shadow:0 25px 60px rgba(0,0,0,.35)}
        .rf-ch{background:#fff1f2;padding:14px 18px;border-bottom:1px solid #fecdd3;border-radius:18px 18px 0 0}.rf-ch h3{margin:0;font-size:17px;font-weight:800;color:#9f1239}
        .rf-cb{padding:16px 18px}
        .rf-det{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px;font-size:13px;line-height:1.8}
        .rf-qty{display:flex;align-items:center;gap:8px;margin:6px 0}
        .rf-qty button.s{width:34px;height:34px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;font-size:18px;font-weight:800;cursor:pointer}
        .rf-qty input{width:90px;text-align:center;font-size:18px;font-weight:800;border:2px solid #e11d48;border-radius:10px;padding:5px}
        .rf-sum{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:10px 0}
        .rf-sum div{background:#fff1f2;border-radius:11px;padding:8px 10px;font-size:12px;color:#9f1239}.rf-sum b{display:block;font-size:16px;margin-top:2px}
        .rf-sum div.k{background:#f0fdf4;color:#166534}
        .rf-rs{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px}
        .rf-rs label{border:1px solid #e2e8f0;border-radius:999px;padding:5px 12px;font-size:12.5px;cursor:pointer;background:#fff}
        .rf-rs input{display:none}.rf-rs label:has(input:checked){background:#e11d48;color:#fff;border-color:#e11d48}
        .rf-note{font-size:12px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:6px 10px;margin:6px 0}
        .rf-foot{display:flex;gap:8px;padding:12px 18px;border-top:1px solid #f1f5f9}.rf-foot button{flex:1}
        .rf-recent summary{cursor:pointer;font-weight:800;font-size:14px;color:#475569}
        .rf-recent table{width:100%;font-size:12.5px;margin-top:8px;border-collapse:collapse}.rf-recent td,.rf-recent th{padding:5px 8px;border-bottom:1px solid #f1f5f9;text-align:right}`;
        document.head.appendChild(st);
    }

    function createRefundsSection() {
        const main = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!main) return false;
        if ($('refundsSection')) return true;
        injectStyles();
        const sec = document.createElement('div');
        sec.id = 'refundsSection'; sec.className = 'section hidden'; sec.dir = 'rtl';
        sec.innerHTML = `
        <div class="rf-wrap">
          <div class="rf-hero"><h2>↩ مرتجع صرف</h2><p>يمكن ارتجاع الصرف <b>غير المُطالَب به</b> فقط — كليًا أو بكمية جزئية. البنود الداخلة في مطالبة مقفلة ولا تُعدَّل.</p></div>
          <div class="rf-panel">
            <div class="rf-filters">
              <div style="position:relative"><label>المريض (الاسم أو الرقم القومي)</label>
                <input id="refundPatientSearch" class="rf-in" autocomplete="off" placeholder="اكتب حرفين على الأقل…">
                <div id="refundPatientResults" class="rf-pick hidden"></div></div>
              <div><label>رقم الموافقة</label><input id="refundApprovalSearch" class="rf-in" placeholder="رقم الموافقة"></div>
              <div><label>من تاريخ</label><input id="refundDateFrom" type="date" class="rf-in"></div>
              <div><button type="button" class="rf-btn" data-rf="search">بحث</button></div>
            </div>
            <div class="rf-tabs" id="rfTabs">
              <button type="button" class="rf-tab on" data-rf="tab" data-m="open">قابل للارتجاع</button>
              <button type="button" class="rf-tab" data-rf="tab" data-m="claimed">🔒 مُطالَب به (مقفل)</button>
              <button type="button" class="rf-tab" data-rf="tab" data-m="refunded">تم ارتجاعه</button>
            </div>
          </div>
          <div id="refundResults"><div class="rf-empty">ابحث عن مريض أو رقم موافقة لعرض الصرف</div></div>
          <div class="rf-panel rf-recent" id="rfRecent" style="display:none"></div>
        </div>
        <div id="refundModal" class="rf-ovl"><div class="rf-card">
          <div class="rf-ch"><h3>تأكيد الارتجاع</h3></div>
          <div class="rf-cb">
            <div id="refundPurchaseDetails" class="rf-det"></div>
            <div style="margin-top:12px;font-weight:800;font-size:13px">الكمية المرتجعة</div>
            <div class="rf-qty"><button type="button" class="s" data-rf="qminus">−</button><input id="refundQty" type="number" min="1" step="1"><button type="button" class="s" data-rf="qplus">+</button>
              <button type="button" class="rf-btn sec" style="padding:6px 12px" data-rf="qall">الكل</button></div>
            <div id="rfStayNote" class="rf-note" style="display:none">بند الإقامة يُرتجع كاملًا فقط.</div>
            <div class="rf-sum"><div>قيمة المرتجع<b id="rfAmt">0.00</b></div><div class="k">المتبقي بعد الارتجاع<b id="rfRem">—</b></div></div>
            <div style="font-weight:800;font-size:13px">سبب الارتجاع *</div>
            <div class="rf-rs" id="rfReasons">${REASONS.map(([v, l]) => `<label><input type="radio" name="refundReason" value="${v}">${l}</label>`).join('')}</div>
            <div id="otherReasonDiv" style="display:none"><textarea id="refundOtherReason" rows="2" class="rf-in" placeholder="وضّح سبب الارتجاع…"></textarea></div>
            <textarea id="refundNotes" rows="2" class="rf-in" style="margin-top:8px" placeholder="ملاحظات إضافية (اختياري)"></textarea>
          </div>
          <div class="rf-foot"><button type="button" id="refundConfirmBtn" class="rf-btn" data-rf="confirm">تأكيد الارتجاع</button><button type="button" class="rf-btn sec" data-rf="close">إلغاء</button></div>
        </div></div>`;
        main.appendChild(sec);
        return true;
    }

    // ── patient picker ────────────────────────────────────────────────────
    function searchPatientsForRefund() {
        const input = $('refundPatientSearch'), box = $('refundPatientResults'); if (!input || !box) return;
        const term = input.value.trim();
        if (patientId && input.value !== patientLabel) { patientId = null; patientLabel = ''; }
        if (term.length < 2) { box.classList.add('hidden'); return; }
        if (term === patientLabel) return;
        clearTimeout(debounce);
        debounce = setTimeout(async () => {
            const seq = ++pSeq, v = filterValue(term); if (!v) return;
            try {
                const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id&or=(name.ilike.*${v}*,national_id.ilike.*${v}*)&order=name.asc&limit=10`, { headers: hdr() });
                if (seq !== pSeq) return;
                const list = r.data || [];
                box.innerHTML = list.length ? list.map(p => `<div class="rf-pi" data-rf="pick" data-id="${esc(p.id)}" data-name="${esc(p.name)}" data-nid="${esc(p.national_id || '')}"><b>${esc(p.name)}</b><div style="font-size:12px;color:#64748b">${p.national_id ? esc(p.national_id) : 'بدون رقم قومي'}</div></div>`).join('')
                    : '<div style="padding:10px;color:#94a3b8;text-align:center">لا توجد نتائج</div>';
                box.classList.remove('hidden');
            } catch (e) { if (seq === pSeq) { box.innerHTML = `<div style="padding:10px;color:#dc2626">${esc(errMsg(e) || 'خطأ في البحث')}</div>`; box.classList.remove('hidden'); } }
        }, 350);
    }
    function selectRefundPatient(id, name, nid) {
        patientId = id; patientLabel = nid ? `${name} (${nid})` : name;
        $('refundPatientSearch').value = patientLabel; $('refundPatientResults').classList.add('hidden');
        searchPurchasesForRefund();
    }

    // ── search ────────────────────────────────────────────────────────────
    async function searchPurchasesForRefund() {
        const text = $('refundPatientSearch').value.trim(), apNo = $('refundApprovalSearch').value.trim(), from = $('refundDateFrom').value;
        const box = $('refundResults');
        if (!patientId && text.length < 3 && !apNo) { box.innerHTML = '<div class="rf-empty">اختر مريضًا أو اكتب رقم الموافقة أولًا</div>'; return; }
        const seq = ++sSeq;
        box.innerHTML = '<div class="rf-empty">جاري البحث…</div>';
        try {
            let q = `${SUPABASE_URL}/rest/v1/purchases?select=id,service_date,quantity,unit_price,custom_item_name,stay_from,stay_to,claim_id,is_refunded,refund_id,` +
                `approvals!inner(id,approval_number,patient_id,patients!inner(id,name,national_id)),service_items_backup(item_name)&order=service_date.desc,id.desc&limit=${MAX_ROWS}`;
            if (mode === 'open') q += '&is_refunded=not.is.true&claim_id=is.null';
            else if (mode === 'claimed') q += '&is_refunded=not.is.true&claim_id=not.is.null';
            else q += '&is_refunded=eq.true';
            if (patientId) q += `&approvals.patient_id=eq.${encodeURIComponent(patientId)}`;
            else if (text.length >= 3) { const v = filterValue(text); if (v) q += `&approvals.patients.name=ilike.*${v}*`; }
            if (apNo) { const a = filterValue(apNo); if (a) q += `&approvals.approval_number=ilike.*${a}*`; }
            if (from) q += `&service_date=gte.${encodeURIComponent(from)}`;
            const r = await axios.get(q, { headers: hdr() });
            if (seq !== sSeq) return;
            rows = r.data || [];
            claimNo = {};
            const ids = [...new Set(rows.map(p => p.claim_id).filter(Boolean))];
            if (ids.length) {
                try {
                    const c = await axios.get(`${SUPABASE_URL}/rest/v1/financial_claims?select=id,claim_number&id=in.(${ids.map(encodeURIComponent).join(',')})`, { headers: hdr() });
                    (c.data || []).forEach(x => { claimNo[x.id] = x.claim_number; });
                } catch (_) { /* claim numbers are decoration only */ }
            }
            if (seq !== sSeq) return;
            await loadRefundInfo(rows);
            if (seq !== sSeq) return;
            render();
        } catch (e) {
            if (seq !== sSeq) return;
            console.error('refund search', e);
            box.innerHTML = `<div class="rf-empty" style="color:#dc2626">${esc(errMsg(e) || 'خطأ في البحث')}</div>`;
        }
    }

    // who refunded each purchase and when — best effort (purchase_refunds.refunded_by comes from hi_audit_trail.sql; without it only the time is shown)
    async function loadRefundInfo(list) {
        refundInfo = {};
        const ids = [...new Set(list.map(p => p.refund_id).filter(Boolean))];
        if (!ids.length) return;
        const inList = ids.map(encodeURIComponent).join(',');
        let data = null;
        try { data = (await axios.get(`${SUPABASE_URL}/rest/v1/purchase_refunds?select=id,refunded_by,refunded_at&id=in.(${inList})`, { headers: hdr() })).data; }
        catch (e) {
            if (e?.response?.status !== 400) { console.warn('refund info skipped', e); return; }
            try { data = (await axios.get(`${SUPABASE_URL}/rest/v1/purchase_refunds?select=id,refunded_at&id=in.(${inList})`, { headers: hdr() })).data; }
            catch (e2) { console.warn('refund info skipped', e2); return; }
        }
        const names = await AUD.userNames((data || []).map(x => x.refunded_by));
        (data || []).forEach(x => { refundInfo[x.id] = { by: x.refunded_by ? names[String(x.refunded_by)] : null, at: x.refunded_at }; });
    }
    const whoWhen = (by, at) => `${by ? '👤 ' + esc(by) + ' · ' : ''}${esc(AUD.cairoTime(at))}`;

    function render() {
        const box = $('refundResults');
        if (!rows.length) { box.innerHTML = `<div class="rf-empty">${mode === 'open' ? 'لا يوجد صرف قابل للارتجاع' : mode === 'claimed' ? 'لا يوجد صرف مُطالَب به' : 'لا توجد مرتجعات'}</div>`; return; }
        const groups = new Map();
        rows.forEach((p, i) => { const k = p.approvals?.id; if (!groups.has(k)) groups.set(k, []); groups.get(k).push([p, i]); });
        const can = canRefund();
        const cap = rows.length >= MAX_ROWS ? `<div class="rf-note">تم عرض أول ${MAX_ROWS} نتيجة — ضيّق البحث بالتاريخ أو رقم الموافقة.</div>` : '';
        box.innerHTML = cap + [...groups.values()].map(list => {
            const a = list[0][0].approvals || {}, pt = a.patients || {};
            const sum = list.reduce((s, [p]) => s + round2(num(p.quantity) * num(p.unit_price)), 0);
            return `<div class="rf-grp"><div class="rf-gh"><div><b>${esc(pt.name || '-')}</b> <span>· ${esc(pt.national_id || '')}</span></div>
                <span>موافقة <b style="font-family:monospace">${esc(a.approval_number || '-')}</b> · ${list.length} بند · ${fmt(sum)} ج.م</span></div>
                ${list.map(([p, i]) => rowHtml(p, i, can)).join('')}</div>`;
        }).join('');
    }
    function rowHtml(p, i, can) {
        const name = p.custom_item_name || p.service_items_backup?.item_name || '-';
        const total = round2(num(p.quantity) * num(p.unit_price));
        let act;
        if (mode === 'open') act = can ? `<button type="button" class="rf-do" data-rf="open" data-i="${i}">ارتجاع</button>` : '<span class="rf-lock">لا صلاحية</span>';
        else if (mode === 'claimed') act = `<span class="rf-lock">🔒 ${esc(claimNo[p.claim_id] || 'مطالبة #' + p.claim_id)}</span>`;
        else act = '<span class="rf-lock">مُرتجع</span>';
        const ri = p.refund_id != null ? refundInfo[p.refund_id] : null;
        if (ri) act += `<div style="font-size:11px;color:#9f1239;margin-top:4px;white-space:nowrap">↩ ${whoWhen(ri.by, ri.at)}</div>`;
        return `<div class="rf-row"><div class="rf-it">${esc(name)}${p.custom_item_name ? '<span class="rf-tag">صنف آخر</span>' : ''}${p.stay_from ? `<div style="font-size:11px;color:#64748b;font-weight:400">🛏️ ${esc(p.stay_from)} ← ${esc(p.stay_to)}</div>` : ''}</div>
            <div>${esc(p.quantity)}${p.stay_from ? ' يوم' : ''}</div><div>${fmt(p.unit_price)}</div><div><b>${fmt(total)}</b></div><div>${esc(p.service_date || '-')}</div><div>${act}</div></div>`;
    }

    // ── refund drawer ─────────────────────────────────────────────────────
    function openRefundModal(i) {
        if (!canRefund()) { toast('غير مصرح لك بتسجيل مرتجع', 'error'); return; }
        const p = rows[i]; if (!p) return;
        if (p.claim_id) { toast('هذا الصرف مُطالَب به ولا يمكن ارتجاعه', 'error'); return; }
        current = p;
        const name = p.custom_item_name || p.service_items_backup?.item_name || '-';
        $('refundPurchaseDetails').innerHTML = `<b>${esc(p.approvals?.patients?.name || '-')}</b> · موافقة ${esc(p.approvals?.approval_number || '-')}<br>
            الصنف: <b>${esc(name)}</b> · التاريخ: ${esc(p.service_date)}<br>الكمية المسجلة: <b>${esc(p.quantity)}</b> × ${fmt(p.unit_price)} = <b>${fmt(round2(num(p.quantity) * num(p.unit_price)))} ج.م</b>`;
        const q = $('refundQty'); q.max = p.quantity; q.step = Number.isInteger(num(p.quantity)) ? '1' : 'any'; q.value = p.quantity; q.disabled = !!p.stay_from;
        $('rfStayNote').style.display = p.stay_from ? '' : 'none';
        document.querySelectorAll('input[name="refundReason"]').forEach(r => { r.checked = false; });
        $('refundOtherReason').value = ''; $('refundNotes').value = ''; $('otherReasonDiv').style.display = 'none';
        calc(); $('refundModal').classList.add('on');
        setTimeout(() => { const f = document.querySelector('input[name="refundReason"]'); if (f && f.focus) f.focus(); }, 50);
    }
    function closeRefundModal() { $('refundModal').classList.remove('on'); current = null; }
    function toggleOtherReason() {
        const v = (document.querySelector('input[name="refundReason"]:checked') || {}).value;
        $('otherReasonDiv').style.display = v === 'other' ? '' : 'none';
    }
    function calc() {
        if (!current) return;
        const max = num(current.quantity); let q = num($('refundQty').value);
        if (!(q > 0)) q = 0; if (q > max) q = max;
        $('rfAmt').textContent = fmt(round2(q * num(current.unit_price))) + ' ج.م';
        $('rfRem').textContent = q >= max ? 'لا شيء (ارتجاع كامل)' : (round2(max - q)) + ' × ' + fmt(current.unit_price);
    }
    async function confirmRefund() {
        if (busy || !current) return;
        if (!canRefund()) { toast('غير مصرح لك بتسجيل مرتجع', 'error'); return; }
        const reason = (document.querySelector('input[name="refundReason"]:checked') || {}).value;
        const other = $('refundOtherReason').value.trim(), notes = $('refundNotes').value.trim();
        const max = num(current.quantity), q = current.stay_from ? max : num($('refundQty').value);
        if (!reason) { toast('اختر سبب الارتجاع', 'error'); return; }
        if (reason === 'other' && !other) { toast('وضّح سبب الارتجاع', 'error'); return; }
        if (!(q > 0) || q > max) { toast(`الكمية يجب أن تكون بين 1 و ${max}`, 'error'); return; }
        const btn = $('refundConfirmBtn'); busy = true; btn.disabled = true; const old = btn.textContent; btn.textContent = '⏳ جارٍ الحفظ…';
        try {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_refund_purchase`,
                { p_purchase_id: current.id, p_quantity: q, p_reason: reason, p_reason_other: reason === 'other' ? other : null, p_notes: notes || null }, { headers: hdr() });
            const d = r.data || {};
            toast(d.full ? 'تم ارتجاع الصرف بالكامل' : `تم ارتجاع ${d.refunded_quantity} — المتبقي ${d.remaining_quantity}`, 'success');
            closeRefundModal(); loadRecent();
            await searchPurchasesForRefund();
        } catch (e) {
            const m = String(errMsg(e) || '');
            toast(e?.response?.status === 404 && /hi_refund_purchase|PGRST202/.test(m) ? 'نفّذ ملف hi_workflow_v5.sql في قاعدة البيانات أولًا' : 'تعذر الارتجاع: ' + m, 'error');
        } finally { busy = false; btn.disabled = false; btn.textContent = old; }
    }

    // ── recent refunds (audit glance) — optional, silently skipped if the relationship is missing ──
    async function loadRecent() {
        const box = $('rfRecent'); if (!box) return;
        try {
            const recentSel = by => `${SUPABASE_URL}/rest/v1/purchase_refunds?select=id,refund_reason,refunded_quantity,original_quantity,refunded_total,original_total,refunded_at${by ? ',refunded_by' : ''},purchases(service_date,custom_item_name,service_items_backup(item_name),approvals(approval_number,patients(name)))&order=refunded_at.desc&limit=8`;
            let r;
            try { r = await axios.get(recentSel(true), { headers: hdr() }); }
            catch (e) { if (e?.response?.status !== 400) throw e; r = await axios.get(recentSel(false), { headers: hdr() }); }      // refunded_by not migrated yet
            const list = r.data || []; if (!list.length) { box.style.display = 'none'; return; }
            const names = await AUD.userNames(list.map(x => x.refunded_by));
            const lbl = Object.fromEntries(REASONS);
            box.style.display = '';
            box.innerHTML = `<details><summary>آخر المرتجعات (${list.length})</summary><table><thead><tr><th>المريض</th><th>الصنف</th><th>الكمية</th><th>القيمة</th><th>السبب</th><th>بواسطة</th><th>التاريخ والوقت (القاهرة)</th></tr></thead><tbody>${list.map(x => {
                const p = x.purchases || {};
                return `<tr><td>${esc(p.approvals?.patients?.name || '-')}</td><td>${esc(p.custom_item_name || p.service_items_backup?.item_name || '-')}</td>
                <td>${esc(x.refunded_quantity ?? x.original_quantity)}</td><td>${fmt(x.refunded_total ?? x.original_total)}</td><td>${esc(lbl[x.refund_reason] || x.refund_reason)}</td><td>${esc(x.refunded_by ? names[String(x.refunded_by)] : '—')}</td><td dir="ltr" style="white-space:nowrap">${esc(AUD.cairoTime(x.refunded_at))}</td></tr>`; }).join('')}</tbody></table></details>`;
        } catch (_) { box.style.display = 'none'; }
    }

    function wire() {
        document.addEventListener('click', e => {
            const t = e.target.closest ? e.target.closest('[data-rf]') : null;
            if (t) {
                const a = t.dataset.rf;
                if (a === 'search') searchPurchasesForRefund();
                else if (a === 'tab') { mode = t.dataset.m; document.querySelectorAll('#rfTabs .rf-tab').forEach(b => b.classList.toggle('on', b === t)); searchPurchasesForRefund(); }
                else if (a === 'pick') selectRefundPatient(t.dataset.id, t.dataset.name, t.dataset.nid);
                else if (a === 'open') openRefundModal(parseInt(t.dataset.i, 10));
                else if (a === 'close') closeRefundModal();
                else if (a === 'confirm') confirmRefund();
                else if (a === 'qminus' || a === 'qplus' || a === 'qall') {
                    if (!current || current.stay_from) return;
                    const q = $('refundQty'), max = num(current.quantity); let v = num(q.value) || 1;
                    v = a === 'qall' ? max : a === 'qplus' ? v + 1 : v - 1; q.value = Math.max(1, Math.min(max, v)); calc();
                }
                return;
            }
            const box = $('refundPatientResults'), inp = $('refundPatientSearch');
            if (box && inp && !box.contains(e.target) && e.target !== inp) box.classList.add('hidden');
            if (e.target && e.target.id === 'refundModal') closeRefundModal();
        });
        document.addEventListener('input', e => {
            if (e.target.id === 'refundPatientSearch') searchPatientsForRefund();
            else if (e.target.id === 'refundQty') calc();
        });
        document.addEventListener('change', e => { if (e.target.name === 'refundReason') toggleOtherReason(); });
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && $('refundModal') && $('refundModal').classList.contains('on')) closeRefundModal();
            if (e.key === 'Enter' && (e.target.id === 'refundApprovalSearch' || e.target.id === 'refundDateFrom')) searchPurchasesForRefund();
        });
        document.addEventListener('focusin', e => { if (e.target.id === 'refundPatientSearch') searchPatientsForRefund(); });
    }

    function init() {
        try {
            createRefundsSection();
            window.searchPatientsForRefund = searchPatientsForRefund;
            window.selectRefundPatient = selectRefundPatient;
            window.searchPurchasesForRefund = searchPurchasesForRefund;
            window.openRefundModal = openRefundModal;
            window.confirmRefund = confirmRefund;
            window.closeRefundModal = closeRefundModal;
            window.toggleOtherReason = toggleOtherReason;
            wire(); loadRecent();
            window.refundsModuleReady = true;
            console.log('✅ Refunds v2 ready (partial refunds · claimed lines locked · atomic server call)');
        } catch (e) { console.error('❌ Refunds module failed:', e); window.refundsModuleReady = false; }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
