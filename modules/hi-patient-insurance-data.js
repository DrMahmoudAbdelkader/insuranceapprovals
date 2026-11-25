/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ shared by: «إضافة موافقة جديدة» · «صرف جديد» ══ */
/**
 * hi-patient-insurance-data.js — the two PERMANENT per-patient values of the health-insurance workflow:
 *   patients.insurance_number (الرقم التأميني)  and  patients.usufruct_law (قانون الانتفاع)
 *
 * window.HIPatientInsurance:
 *   ensureForPatient(patientId)        -> Promise<boolean>   first-time MANDATORY capture. Opens a dialog only when the patient is a
 *                                         health-insurance patient who still lacks a value; true = nothing missing / saved, false = cancelled.
 *   editForPatient(patientId, opts)    -> Promise<boolean>   deliberate correction (confirmation step first; blank values are never accepted).
 *   mountBar(element, patientId)       -> shows the two values + an edit button inside `element` (purchases page)
 *   getInsuranceStateNames()           -> Set of lower-cased spellings of financial_categories.id = 1
 *   normalizeInsuranceNumber(v) / getLawOptions()
 *
 * The dialogs always re-read the patient from the database, and every write is conditional on the value that was read
 * (a colleague's change in the meantime is reported instead of being overwritten).
 * Needs for the law dropdown (optional, falls back to the six known laws): rpc hi_usufruct_laws() — see sql/07_usufruct_laws_list.sql.
 * Modules load in parallel, so every caller must use window.HIPatientInsurance lazily (at click/save time), never at load time.
 */
(function () {
    'use strict';
    window.hiPatientInsuranceReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const INSURANCE_CATEGORY_ID = 1;
    const DEFAULT_LAWS = ['معاشات', 'طلبة', 'موظفين', 'مواليد 123', 'ارامل', 'المراه المعيله'];
    const OTHER = '__other__';

    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const $ = id => document.getElementById(id);
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : alert(m));
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const errMsg = e => e?.response?.data?.message || e?.message || '';
    const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

    function normalizeInsuranceNumber(v) {
        return String(v ?? '')
            .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
            .replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
            .replace(INVISIBLE, '').trim();
    }
    const normalizeLaw = v => String(v ?? '').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
    const blank = v => v === null || v === undefined || String(v).trim() === '';

    /* ── health-insurance state spellings ───────────────────────────────── */
    let _names = null;
    async function getInsuranceStateNames() {
        if (_names) return _names;
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/financial_categories?select=category_name,description&id=eq.${INSURANCE_CATEGORY_ID}`, { headers: hdrs() });
        const row = r.data?.[0];
        if (!row) return null;
        _names = new Set([row.category_name, row.description, 'التأمين الصحي'].filter(Boolean).map(v => String(v).trim().toLowerCase()));
        return _names;
    }
    const isInsState = (names, state) => !!names && names.has(String(state ?? '').trim().toLowerCase());

    async function fetchPatient(id) {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id,name,national_id,financial_state,insurance_number,usufruct_law&id=eq.${encodeURIComponent(id)}`, { headers: hdrs() });
        return r.data?.[0] || null;
    }

    let _laws = null;
    async function getLawOptions(force) {
        if (_laws && !force) return _laws;
        const set = new Set(DEFAULT_LAWS);
        try {
            const r = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_usufruct_laws`, {}, { headers: hdrs() });
            (r.data || []).map(x => normalizeLaw(typeof x === 'string' ? x : Object.values(x || {})[0])).filter(Boolean).forEach(x => set.add(x));
        } catch (e) { /* function not created yet -> the six known laws are still offered */ }
        _laws = [...set].sort((a, b) => a.localeCompare(b, 'ar'));
        return _laws;
    }

    // conditional-update filter: the column must still hold exactly what we read
    const same = (col, cur) => (cur === null || cur === undefined) ? `${col}=is.null` : `${col}=eq.${encodeURIComponent(cur)}`;

    /* ── dialog ─────────────────────────────────────────────────────────── */
    function overlay(innerHtml) {
        const old = $('hiInsOverlay'); if (old) old.remove();
        const o = document.createElement('div');
        o.id = 'hiInsOverlay';
        o.dir = 'rtl';
        o.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px;';
        o.innerHTML = `<div style="background:#fff;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.35);width:100%;max-width:520px;max-height:92vh;overflow:auto;padding:20px;font-size:14px;line-height:1.7">${innerHtml}</div>`;
        document.body.appendChild(o);
        return o;
    }
    const closeOverlay = () => { const o = $('hiInsOverlay'); if (o) o.remove(); };
    const who = p => `<div style="color:#475569;margin-bottom:8px">المريض: <b>${esc(p.name)}</b> — الرقم القومي: <b dir="ltr">${esc(p.national_id)}</b></div>`;
    const WARN = `<div style="background:#fef2f2;border:2px solid #dc2626;color:#991b1b;border-radius:8px;padding:10px;font-weight:700;margin:8px 0">
        ⚠️ مهم جدًا: الرقم التأميني يُحفظ بشكل دائم للمريض ويُطبع في غلاف المطالبة. انسخه من مصدره بدقة وراجعه حرفًا بحرف قبل الحفظ — خطأ فيه يعني رفض المطالبة.</div>`;
    const INPUT = 'width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;margin-bottom:6px;';
    const BTN = 'padding:8px 18px;border-radius:8px;font-weight:600;border:none;cursor:pointer;';

    async function lawFieldHtml(current) {
        const laws = await getLawOptions();
        const opts = [...laws];
        if (current && !opts.includes(current)) opts.unshift(current);
        return `<label style="font-weight:600">قانون الانتفاع</label>
            <select id="hiLaw" style="${INPUT}"><option value="">— اختر —</option>${opts.map(l => `<option value="${esc(l)}"${l === current ? ' selected' : ''}>${esc(l)}</option>`).join('')}<option value="${OTHER}">➕ قانون آخر (اكتبه)</option></select>
            <input id="hiLawOther" type="text" placeholder="اكتب قانون الانتفاع" style="${INPUT}display:none" autocomplete="off">`;
    }
    function wireLaw() {
        const sel = $('hiLaw'), other = $('hiLawOther');
        if (sel && other) sel.addEventListener('change', () => { other.style.display = sel.value === OTHER ? 'block' : 'none'; if (sel.value === OTHER) other.focus(); });
    }
    const readLaw = () => { const s = $('hiLaw'); if (!s) return null; return normalizeLaw(s.value === OTHER ? $('hiLawOther').value : s.value); };

    /**
     * One form for both flows.  mode 'first': asks only for what is missing.  mode 'edit': both fields shown, pre-filled with current values.
     * Resolves true after a successful save, false on cancel.
     */
    async function askForm(patient, mode) {
        const edit = mode === 'edit';
        const needIns = edit || blank(patient.insurance_number);
        const needLaw = edit || blank(patient.usufruct_law);
        const lawHtml = needLaw ? await lawFieldHtml(normalizeLaw(patient.usufruct_law)) : '';
        const insHtml = needIns ? `
            <label style="font-weight:600">الرقم التأميني ${edit ? '(القيمة الجديدة)' : ''}</label>
            <input id="hiInsNum" type="text" dir="ltr" autocomplete="off" placeholder="الصق الرقم التأميني هنا" value="${edit ? esc(patient.insurance_number) : ''}" style="${INPUT}">
            <div id="hiInsNum2Wrap"><label style="font-weight:600">أعد لصق الرقم التأميني للتأكيد</label>
            <input id="hiInsNum2" type="text" dir="ltr" autocomplete="off" placeholder="الصق الرقم مرة أخرى" style="${INPUT}"></div>` : '';
        const title = edit ? 'تعديل بيانات التأمين الدائمة' : 'بيانات التأمين الإلزامية — لمرة واحدة';
        const current = edit ? `<div style="background:#f1f5f9;border-radius:8px;padding:8px;margin-bottom:8px">
            القيم الحالية — الرقم التأميني: <b dir="ltr">${esc(patient.insurance_number)}</b> · قانون الانتفاع: <b>${esc(patient.usufruct_law)}</b></div>` : '';
        const o = overlay(`<h3 style="font-size:17px;font-weight:700;margin-bottom:6px">${title}</h3>${who(patient)}${current}${WARN}${insHtml}${lawHtml}
            <div id="hiInsErr" style="color:#dc2626;font-weight:600;min-height:20px"></div>
            <div style="display:flex;gap:8px;justify-content:flex-start;margin-top:10px">
                <button id="hiInsSave" style="${BTN}background:#4f46e5;color:#fff">حفظ</button>
                <button id="hiInsCancel" style="${BTN}background:#e2e8f0;color:#334155">إلغاء</button></div>`);
        wireLaw();
        const err = m => { $('hiInsErr').textContent = m || ''; };
        const insEl = $('hiInsNum');
        if (insEl) {
            // in edit mode the confirmation field is only needed once the number is actually changed
            const sync = () => { const w = $('hiInsNum2Wrap'); if (w && edit) w.style.display = normalizeInsuranceNumber(insEl.value) === normalizeInsuranceNumber(patient.insurance_number) ? 'none' : 'block'; };
            if (edit) { sync(); insEl.addEventListener('input', sync); }
            insEl.focus();
        }

        return new Promise(resolve => {
            $('hiInsCancel').onclick = () => { closeOverlay(); resolve(false); };
            $('hiInsSave').onclick = async () => {
                const btn = $('hiInsSave');
                const newIns = needIns ? normalizeInsuranceNumber($('hiInsNum').value) : normalizeInsuranceNumber(patient.insurance_number);
                const newLaw = needLaw ? readLaw() : normalizeLaw(patient.usufruct_law);
                if (needIns && !newIns) return err('الرقم التأميني مطلوب ولا يمكن حفظه فارغًا');
                if (needLaw && !newLaw) return err('اختر قانون الانتفاع (لا يمكن حفظه فارغًا)');
                const insChanged = needIns && newIns !== normalizeInsuranceNumber(patient.insurance_number);
                const lawChanged = needLaw && newLaw !== normalizeLaw(patient.usufruct_law);
                if (insChanged && newIns !== normalizeInsuranceNumber($('hiInsNum2').value)) return err('الرقمان غير متطابقين — الصق الرقم التأميني نفسه في الحقلين');
                if (edit && !insChanged && !lawChanged) return err('لم يتم تغيير أي قيمة');
                if (edit && !confirm(`تأكيد التعديل الدائم لبيانات المريض ${patient.name}:\n` +
                    (insChanged ? `الرقم التأميني: ${patient.insurance_number}  ←  ${newIns}\n` : '') +
                    (lawChanged ? `قانون الانتفاع: ${patient.usufruct_law}  ←  ${newLaw}\n` : '') + '\nهل أنت متأكد؟')) return;
                if (!edit && !confirm(`تأكيد حفظ الرقم التأميني للمريض ${patient.name}:\n${newIns}\n\nراجع الرقم جيدًا — سيُحفظ بشكل دائم ويُطبع في المطالبة. متابعة؟`)) return;

                const patch = {};
                const filters = [`id=eq.${encodeURIComponent(patient.id)}`];
                if (insChanged || (!edit && needIns)) { patch.insurance_number = newIns; filters.push(same('insurance_number', patient.insurance_number)); }
                if (lawChanged || (!edit && needLaw)) { patch.usufruct_law = newLaw; filters.push(same('usufruct_law', patient.usufruct_law)); }
                btn.disabled = true; err('');
                try {
                    const r = await axios.patch(`${SUPABASE_URL}/rest/v1/patients?${filters.join('&')}`, patch,
                        { headers: { ...hdrs(), Prefer: 'return=representation' } });
                    if (!Array.isArray(r.data) || r.data.length !== 1) {
                        // nothing matched: someone else changed it meanwhile (or no permission) -> show the truth
                        const fresh = await fetchPatient(patient.id);
                        btn.disabled = false;
                        if (!edit && fresh && !blank(fresh.insurance_number) && !blank(fresh.usufruct_law)) { closeOverlay(); toast('تم حفظ بيانات التأمين لهذا المريض بواسطة مستخدم آخر', 'info'); return resolve(true); }
                        return err('لم يتم الحفظ: تغيّرت بيانات المريض بواسطة مستخدم آخر أو لا تملك صلاحية التعديل. أغلق النافذة وأعد المحاولة.');
                    }
                    if (lawChanged || (!edit && needLaw)) _laws = null;     // refresh the dropdown with a newly typed law next time
                    closeOverlay();
                    toast('تم حفظ بيانات التأمين للمريض', 'success');
                    resolve(true);
                } catch (e) { btn.disabled = false; err('خطأ في الحفظ: ' + errMsg(e)); }
            };
        });
    }

    /* ── public flows ───────────────────────────────────────────────────── */
    async function ensureForPatient(patientId) {
        try {
            const [p, names] = await Promise.all([fetchPatient(patientId), getInsuranceStateNames()]);
            if (!p) { toast('المريض غير موجود', 'error'); return false; }
            if (!isInsState(names, p.financial_state)) return true;                         // not a health-insurance patient
            if (!blank(p.insurance_number) && !blank(p.usufruct_law)) return true;           // already stored: never asked again
            return await askForm(p, 'first');
        } catch (e) { toast('تعذر التحقق من بيانات التأمين: ' + errMsg(e), 'error'); return false; }
    }

    async function editForPatient(patientId, opts) {
        try {
            const p = await fetchPatient(patientId);
            if (!p) { toast('المريض غير موجود', 'error'); return false; }
            let ok;
            if (blank(p.insurance_number) || blank(p.usufruct_law)) ok = await askForm(p, 'first');   // nothing to "correct" yet -> first-time capture
            else {
                // deliberate step so the edit can never happen by accident
                const go = await new Promise(res => {
                    overlay(`<h3 style="font-size:17px;font-weight:700;margin-bottom:6px">تعديل بيانات التأمين الدائمة؟</h3>${who(p)}
                        <div style="background:#fffbeb;border:1px solid #f59e0b;border-radius:8px;padding:10px;margin:8px 0">
                        الرقم التأميني الحالي: <b dir="ltr">${esc(p.insurance_number)}</b><br>قانون الانتفاع الحالي: <b>${esc(p.usufruct_law)}</b><br>
                        هذه البيانات تُطبع في المطالبات. عدّلها فقط لتصحيح خطأ.</div>
                        <div style="display:flex;gap:8px;margin-top:10px"><button id="hiGo" style="${BTN}background:#d97706;color:#fff">نعم، أريد التعديل</button>
                        <button id="hiNo" style="${BTN}background:#e2e8f0;color:#334155">إلغاء</button></div>`);
                    $('hiGo').onclick = () => res(true);
                    $('hiNo').onclick = () => { closeOverlay(); res(false); };
                });
                ok = go ? await askForm(p, 'edit') : false;
            }
            if (ok && opts && typeof opts.onSaved === 'function') { try { await opts.onSaved(); } catch (_) {} }
            return ok;
        } catch (e) { toast('تعذر فتح التعديل: ' + errMsg(e), 'error'); return false; }
    }

    async function mountBar(el, patientId) {
        if (!el) return;
        el.innerHTML = '';
        if (patientId === null || patientId === undefined || patientId === '') return;
        try {
            const [p, names] = await Promise.all([fetchPatient(patientId), getInsuranceStateNames()]);
            if (!p || !isInsState(names, p.financial_state)) return;
            const miss = blank(p.insurance_number) || blank(p.usufruct_law);
            const val = (v, ltr) => blank(v) ? '<b style="color:#dc2626">ناقص</b>' : `<b${ltr ? ' dir="ltr"' : ''}>${esc(v)}</b>`;
            el.innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;padding:8px 10px;border-radius:8px;border:1px solid ${miss ? '#f59e0b' : '#cbd5e1'};background:${miss ? '#fffbeb' : '#f8fafc'};margin:6px 0">
                <span>الرقم التأميني: ${val(p.insurance_number, true)}</span><span>قانون الانتفاع: ${val(p.usufruct_law)}</span>
                ${miss ? '<span style="color:#92400e">سيُطلب إدخاله إلزاميًا عند حفظ أول صرف</span>' : ''}
                <button type="button" data-hi-edit style="margin-right:auto;padding:4px 10px;border-radius:6px;border:1px solid #94a3b8;background:#fff;cursor:pointer">✏️ ${miss ? 'إدخال' : 'تعديل'} بيانات التأمين</button></div>`;
            el.querySelector('[data-hi-edit]').onclick = () => editForPatient(patientId, { onSaved: () => mountBar(el, patientId) });
        } catch (e) { console.warn('insurance bar failed', e); }
    }

    window.HIPatientInsurance = { ensureForPatient, editForPatient, mountBar, getInsuranceStateNames, normalizeInsuranceNumber, getLawOptions, isInsuranceState: isInsState };
    window.hiPatientInsuranceReady = true;
    console.log('✅ HI patient insurance data module ready');
})();
