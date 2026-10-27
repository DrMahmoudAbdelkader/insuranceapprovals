/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ patient diagnosis: the map, the suggestion and the confirmation dialog (v9) ══
 * Needs: hi-ui.js (look) · hi-diagnosis-data.js (window.HI_DX_DATA) · the approvals.diagnosis column (hi_workflow_v6.sql, hi_diagnosis_v9.sql)
 * The loader loads those three, in that order, before every other hi-* module.
 *
 * The diagnosis list is the clinic's own list of 19 cancer types (Breast Cancer, Leukemia, Lymphoma, MPN, Plasma Cell Cancer, Lung, Uterine, Bladder,
 * Brain, Gastrointestinal, Colon, Thyroid, Ovarian, Pancreatic, Skin, Prostate, Gynecological, Sarcoma) plus «Acute Lymphoblastic Leukemia (ALL)»,
 * the diagnosis of the paediatric patients.
 *
 * Where a diagnosis comes from, in this order (the first one that exists wins):
 *   1. approvals.diagnosis already filled                          → nothing to do
 *   2. another approval of the SAME patient has one                → copied silently (same person)
 *   3. the patient's national id is in the clinic's known list     → applied silently (only entries that ARE a diagnosis; categories like «اورام» are not)
 *   4. the three clinic rules (autoRule) → applied silently, in this order:
 *        a. a woman with a hormonal-therapy approval (هرموني / Femara / Arimidex / tamoxifen / Faslodex / Zoladex …)   → Breast Cancer
 *        b. any approval for a mammogram or breast imaging (ماموجرام, موجات/سونار/رنين … على الثدي)                   → Breast Cancer
 *        c. age 16 or younger (from the national id)                                                                    → Acute Lymphoblastic Leukemia (ALL)
 *      hi_diagnosis_v10.sql applies the same three rules (same patterns) to every patient already in the database.
 *   5. otherwise the approval texts + age + sex are scored and the user is asked ONCE to confirm the suggestion or pick the right one;
 *      the answer is stored for the patient, so the question is never asked again.
 *
 * How the score works (hi-diagnosis-data.js explains the numbers):
 *   start from the clinic's own odds — women ≈ 95 % breast / 3 % blood tumours / 2 % the rest; men follow the known male patients (breast ≈ 1 %);
 *   age ≤ 16 → 94 % ALL. Then every keyword found in the approval texts / dispensed item names (drug names, organ names, procedures) adds evidence
 *   for the tumours it points to. A named organ outweighs a drug that several cancers share. Letters that say nothing never contradict the prior,
 *   so they are never reported as a strong suggestion — «prior» tier is worded as a default, not as a finding.
 *
 * A suggestion is NEVER stored by itself — only what the user confirms/chooses is written, to every approval of that patient that still has none.
 */
(function () {
    'use strict';
    if (window.HIDiagnosis) return;

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const U = window.RCM;
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const toast = (m, t) => { if (U && U.toast) U.toast(m, t); else if (window.showToast) window.showToast(m, t); };
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const DATA = () => window.HI_DX_DATA || null;

    /* Arabic gloss shown next to each English name in the list (the English name is what is stored and printed on the medical report) */
    const AR = {
        'Breast Cancer': 'سرطان الثدي', 'Leukemia': 'لوكيميا (سرطان الدم)', 'Acute Lymphoblastic Leukemia (ALL)': 'ابيضاض الدم الليمفاوي الحاد — الأطفال',
        'Lymphoma': 'ليمفوما (الغدد الليمفاوية)', 'Myeloproliferative Neoplasm (MPN)': 'أورام نقوية تكاثرية', 'Plasma Cell Cancer': 'ميلوما / ورم الخلايا البلازمية',
        'Lung Cancer': 'سرطان الرئة', 'Uterine Cancer': 'سرطان الرحم', 'Bladder Cancer': 'سرطان المثانة', 'Brain Cancer': 'ورم المخ',
        'Gastrointestinal Tumor': 'ورم الجهاز الهضمي (معدة / كبد …)', 'Colon Cancer': 'سرطان القولون والمستقيم', 'Thyroid Cancer': 'سرطان الغدة الدرقية',
        'Ovarian Cancer': 'سرطان المبيض', 'Pancreatic Cancer': 'سرطان البنكرياس', 'Skin Cancer': 'سرطان الجلد', 'Prostate Cancer': 'سرطان البروستاتا',
        'Gynecological Malignancies': 'أورام نسائية (عنق الرحم …)', 'Sarcoma': 'ساركوما (عظام / أنسجة رخوة)'
    };
    const optText = l => (AR[l] ? `${l} — ${AR[l]}` : l);

    /* ───────────── text normalisation — an exact port of the one used to build the rules ───────────── */
    const norm = s => String(s ?? '')
        .replace(/[\u064b-\u065f\u0640]/g, '')
        .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
        .replace(/\s+/g, ' ').trim();
    const tokens = t => String(t).toLowerCase().match(/[a-z\u0621-\u064a0-9]+/g) || [];

    /* age & sex from the Egyptian national id (digit 1 = century, 2-7 = YYMMDD, digit 13 odd = male) */
    let _today = null;                                       // test hook
    function _setToday(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso); _today = m ? [+m[1], +m[2], +m[3]] : null; }
    function nowParts() { if (_today) return _today; const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()]; }
    function ageOn(y, m, d) {
        const [ty, tm, td] = nowParts();
        return ty - y - ((tm < m || (tm === m && td < d)) ? 1 : 0);
    }
    function validDate(y, m, d) { const t = new Date(y, m - 1, d); return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d; }
    function demo(nid) {
        const s = String(nid || '').trim();
        if (!/^\d{14}$/.test(s)) return { age: null, sex: null };
        const c = +s[0], yy = +s.slice(1, 3), mo = +s.slice(3, 5), dd = +s.slice(5, 7);
        let y = (c === 2 ? 1900 : 2000) + yy;
        if (!validDate(y, mo, dd)) return { age: null, sex: null };
        let age = ageOn(y, mo, dd);
        // a child typed with century digit 2 instead of 3 would be 100+ years old → read it as 20yy
        if (age > 100 && c === 2 && validDate(2000 + yy, mo, dd)) age = ageOn(2000 + yy, mo, dd);
        return { age, sex: (+s[12]) % 2 ? 'm' : 'f' };
    }

    /* ───────────── the three clinic rules (same patterns as hi_diagnosis_v10.sql) ───────────── */
    const RX_HORM = /هرموني|هرمونيه|فيمار|فيميار|ليتروزول|ليتروزل|اراميدكس|ارميدكس|ارامدكس|اراميديكس|اراميكس|اناستروزول|ارومازين|اروماسين|اكسيمستين|ايكسيمستين|تاموكسيفين|تامكسوفين|تاموكسفين|تاموفين|تاموكسيفن|نولفاديكس|فازلودكس|فازولودكس|فلفيسترانت|زولادكس|femara|arimidex|tamoxifen|nolvadex|faslodex|zoladex|aromasin|letrozole|anastrozole|exemestane|fulvestrant|goserelin/i;
    const RX_MAMMO = /ماموجرام|ماموجرافي|ماموغراف|mammo/i;
    const RX_BREAST = /ثدي|ثديين|ثدين|breast/i;
    const RX_IMG = /موجات|سونار|صوتيه|رنين|مغناطيسي|ايكو|دوبلر|تصوير|اشعه|اشعات|اشاعات|مقطعيه|ماموجرام|sono|mri|ultrasound/i;
    const ALL_LABEL = 'Acute Lymphoblastic Leukemia (ALL)';
    /** @returns {{label, why}|null} — a diagnosis the clinic's rules assign without asking (approval descriptions only) */
    function autoRule(texts, nid) {
        const { age, sex } = demo(nid);
        const ts = (texts || []).filter(Boolean).map(norm);
        if (sex === 'f' && ts.some(t => RX_HORM.test(t))) return { label: 'Breast Cancer', why: 'علاج هرموني' };
        // imaging: ONE approval must name the breast and the imaging (or be a mammogram) — not breast in one letter and «اشعات» in another
        if (ts.some(t => RX_MAMMO.test(t) || (RX_BREAST.test(t) && RX_IMG.test(t)))) return { label: 'Breast Cancer', why: 'ماموجرام / تصوير ثدي' };
        if (age != null && age <= 16) return { label: ALL_LABEL, why: 'العمر 16 سنة أو أقل' };
        return null;
    }
    /* the wording of an approval LETTER stored in the diagnosis column is not a diagnosis */
    const RX_LETTER = /التعاقد|بدون حجز|التحاليل والاشعات|الفحوصات اللازمه|(?:تحتاج|يحتاج) الي|تلقي العلاج/;

    /* ───────────── rule engine ───────────── */
    const PRE = '(?:وال|بال|فال|كال|وب|ول|لل|ال|و|ب|ل|ف|ك)';           // Arabic one-letter / «ال» prefixes a word may carry
    const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let _compiledFor = null, _rules = [];
    function rules() {
        const d = DATA();
        if (!d) return [];
        if (_compiledFor === d) return _rules;
        const pairs = o => o ? Object.entries(o).map(([c, w]) => [+c, w]) : null;
        _rules = d.rules.map(([kind, terms, ws, note, mw]) => {
            let rx;
            if (kind === 'w') rx = new RegExp('^' + PRE + '{0,2}(?:' + terms.map(reEsc).join('|') + ')$');
            else if (kind === 'r') rx = new RegExp('^' + PRE + '{0,2}(?:' + terms[0] + ')$');
            else rx = new RegExp(terms[0]);
            return { kind, rx, ws: pairs(ws), mw: pairs(mw), note };
        });
        _compiledFor = d;
        return _rules;
    }
    /** → Map(ruleIndex → the word that fired it) */
    function fire(texts) {
        const R = rules(), fired = new Map();
        for (const t of texts) {
            const n = norm(t), tk = tokens(n);
            R.forEach((r, i) => {
                if (fired.has(i)) return;
                if (r.kind === 'p') { const m = r.rx.exec(n); if (m) fired.set(i, m[0]); }
                else { const w = tk.find(x => r.rx.test(x)); if (w !== undefined) fired.set(i, w); }
            });
        }
        return fired;
    }

    const NONE = { label: null, idx: -1, p: 0, tier: 'none', prec: 0, alts: [], words: [], age: null, sex: null, kid: false, familyP: 0 };

    /**
     * @param texts approval descriptions and/or dispensed item names
     * @returns {{label, idx, p, tier:'high'|'family'|'possible'|'prior'|'none', prec, alts:[{label,p}], words, age, sex, kid, familyP}}
     *   label is null for tier 'none' (no reliable guess). prec = measured accuracy of this tier on the clinic's known patients.
     */
    function suggest(texts, nid /*, law */) {
        const d = DATA();
        if (!d) return { ...NONE };
        const K = d.labels.length, { age, sex } = demo(nid);
        const kid = age != null && age <= d.kidMaxAge;
        const pri = kid ? d.priors.kid : (sex === 'm' ? d.priors.male : d.priors.adult);
        const sc = Array.from({ length: K }, (_, c) => Math.log(pri[c] || 1e-6) / d.tau);
        const spec = new Array(K).fill(0);
        const iALL = d.labels.indexOf('Acute Lymphoblastic Leukemia (ALL)');
        const isBlood = c => d.blood.includes(c);
        const R = rules(), fired = fire((texts || []).filter(Boolean));
        const words = [];
        for (const [i, word] of fired) {
            const r = R[i], eff = (sex === 'm' && r.mw) ? r.mw : r.ws;
            for (const [c, w0] of eff) {
                let w = w0;
                // children: ALL is the paediatric diagnosis — evidence for the other blood cancers counts less, other organs slightly less
                if (kid && w > 0 && c !== iALL) w *= isBlood(c) ? d.kidScale.blood : d.kidScale.other;
                sc[c] += w; spec[c] += Math.max(w, 0);
            }
            if (!words.includes(word)) words.push(word);
        }
        if (sex === 'm') for (const c of [d.labels.indexOf('Ovarian Cancer'), d.labels.indexOf('Uterine Cancer'), d.labels.indexOf('Gynecological Malignancies')]) sc[c] -= 9;
        if (sex === 'f') sc[d.labels.indexOf('Prostate Cancer')] -= 9;
        const mx = Math.max(...sc), ex = sc.map(v => Math.exp(v - mx)), Z = ex.reduce((a, b) => a + b, 0);
        const pr = ex.map(v => v / Z);
        const order = pr.map((p, c) => c).sort((a, b) => pr[b] - pr[a]);
        const top = order[0], fam = d.blood.reduce((a, c) => a + pr[c], 0), iB = d.labels.indexOf('Breast Cancer');
        let tier = 'none';
        if (kid && top === iALL && pr[top] >= 0.5) tier = 'high';
        else if (pr[top] >= 0.85 && spec[top] > 0) tier = 'high';
        else if (!kid && isBlood(top) && fam >= 0.85 && spec[top] > 0) tier = 'family';
        else if (pr[top] >= 0.5 && spec[top] > 0) tier = 'possible';
        else if (top === iB && spec[top] === 0 && !kid && sex !== 'm') tier = 'prior';
        const rel = d.rel[(kid ? 'kid_' : '') + tier] || {};
        return {
            label: tier === 'none' ? null : d.labels[top], idx: top, p: pr[top], tier, prec: rel.prec || 0,
            alts: order.slice(tier === 'none' ? 0 : 1, 4).filter(c => pr[c] >= 0.08).map(c => ({ label: d.labels[c], p: pr[c] })),
            words: words.slice(0, 8), age, sex, kid, familyP: fam
        };
    }

    /* ───────────── the clinic's sheet ───────────── */
    function labels() { const d = DATA(); return d ? d.labels : []; }
    /** the patient's diagnosis if the clinic's sheet holds a REAL one (not a category) */
    function knownFor(nid) { const d = DATA(); const i = d && d.known[String(nid || '').trim()]; return i == null ? '' : d.labels[i]; }
    /** the sheet's category for the patient when it is NOT a diagnosis ("اورام", "زرع نخاع" …) — a hint only */
    function hintFor(nid) { const d = DATA(); const i = d && d.hint[String(nid || '').trim()]; return i == null ? '' : d.hintLabels[i]; }
    /** old values written by hi_diagnosis_v8.sql → canonical name; '' when the old value was only a category */
    function cleanDx(raw) {
        const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
        if (!s) return '';
        if (RX_LETTER.test(norm(s))) return '';                     // approval wording, not a diagnosis
        const d = DATA(); if (!d) return s;
        const i = d.legacy[norm(s)];
        return i === undefined ? s : (i < 0 ? '' : d.labels[i]);
    }

    /* ───────────── database ───────────── */
    let _warnedColumn = false;
    function columnMissing(e) {
        const raw = String(e?.response?.data?.code || '') + ' ' + String(e?.response?.data?.message || e?.message || '');
        return /42703|column[^.]*diagnosis|diagnosis[^.]*does not exist/i.test(raw);
    }
    function reportColumn() { if (_warnedColumn) return; _warnedColumn = true; toast('عمود التشخيص غير موجود — نفّذ hi_workflow_v6.sql ثم hi_diagnosis_v9.sql أولاً', 'error'); }

    async function loadApproval(approvalId) {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id,approval_number,description,diagnosis,patient_id,patients(id,name,national_id,usufruct_law)&id=eq.${encodeURIComponent(approvalId)}`, { headers: hdrs() });
        return (r.data || [])[0] || null;
    }
    async function loadSiblings(patientId) {
        const r = await axios.get(`${SUPABASE_URL}/rest/v1/approvals?select=id,description,diagnosis&patient_id=eq.${encodeURIComponent(patientId)}&order=issue_date.desc,id.desc&limit=200`, { headers: hdrs() });
        return r.data || [];
    }
    /** write dx to every approval of the patient that has none (or only an old category value) — and to `approvalId` itself, overwriting */
    async function save(patientId, dx, approvalId) {
        const h = { ...hdrs(), Prefer: 'return=minimal' };
        const v = String(dx || '').trim().replace(/\s+/g, ' ');
        if (!v) return false;
        const pid = encodeURIComponent(patientId);
        try {
            await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?patient_id=eq.${pid}&diagnosis=is.null`, { diagnosis: v }, { headers: h });
            await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?patient_id=eq.${pid}&diagnosis=eq.`, { diagnosis: v }, { headers: h }).catch(() => { });   // empty-string rows
            const d = DATA();
            if (d && d.legacyNonDx && d.legacyNonDx.length) {                 // old v8 category values («اورام» …) are not diagnoses
                const list = encodeURIComponent('in.(' + d.legacyNonDx.map(x => '"' + x + '"').join(',') + ')');
                await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?patient_id=eq.${pid}&diagnosis=${list}`, { diagnosis: v }, { headers: h }).catch(() => { });
            }
            await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?patient_id=eq.${pid}&or=${encodeURIComponent('(diagnosis.ilike.*التعاقد*,diagnosis.ilike.*حجز*,diagnosis.ilike.*الفحوصات*,diagnosis.ilike.*التحاليل*)')}`, { diagnosis: v }, { headers: h }).catch(() => { });   // approval wording
            if (approvalId != null) await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?id=eq.${encodeURIComponent(approvalId)}`, { diagnosis: v }, { headers: h });
            return true;
        } catch (e) {
            if (columnMissing(e)) reportColumn(); else toast('تعذر حفظ التشخيص: ' + errMsg(e), 'error');
            return false;
        }
    }

    /* ───────────── dialog ───────────── */
    const OTHER = '__other__';
    const pct = x => Math.round(x * 100) + '%';
    function banner(sug, hint) {
        let b;
        const lab = sug && sug.label ? esc(sug.label) : '';
        const ar = sug && AR[sug.label] ? ` <span style="opacity:.8">(${esc(AR[sug.label])})</span>` : '';
        if (sug && sug.tier === 'high' && sug.kid)
            b = `<div class="hiu-notice warn" style="font-size:14px">⚠ عمر هذا المريض <b>${sug.age} سنة</b> — مرضى هذه الفئة العمرية يُشخَّصون في الغالب بـ <b>«${lab}»</b>${ar}.
                 <div style="font-size:12px;margin-top:4px;opacity:.85">دقة هذا التوقع على مرضاك المعروفين ≈ ${pct(sug.prec)}. يرجى التأكيد أو اختيار التشخيص الصحيح.</div></div>`;
        else if (sug && sug.tier === 'high')
            b = `<div class="hiu-notice warn" style="font-size:14px">⚠ هذا المريض <b>يُرجَّح بدرجة كبيرة</b> أن تشخيصه: <b>«${lab}»</b>${ar}
                 <div style="font-size:12px;margin-top:4px;opacity:.85">مبني على نص موافقاته والأدوية/الفحوصات المذكورة — دقة هذا النوع من التوقع على مرضاك المعروفين ≈ ${pct(sug.prec)}. يرجى التأكيد أو اختيار التشخيص الصحيح.</div></div>`;
        else if (sug && sug.tier === 'family')
            b = `<div class="hiu-notice warn" style="font-size:14px">⚠ النصوص تدل على <b>ورم دموي</b> لكن النوع غير محسوم — الأقرب: <b>«${lab}»</b>${ar}. اختر النوع الصحيح من القائمة.</div>`;
        else if (sug && sug.tier === 'possible')
            b = `<div class="hiu-notice info" style="font-size:14px">قد يكون تشخيص هذا المريض <b>«${lab}»</b>${ar} (توقع ضعيف — دقته ≈ ${pct(sug.prec)}). راجع القائمة قبل التأكيد.</div>`;
        else if (sug && sug.tier === 'prior')
            b = `<div class="hiu-notice info" style="font-size:14px">نصوص الموافقات عامة ولا تحدد نوع الورم. معظم مرضى المركز (≈95%) سرطان الثدي لذلك يُقترح <b>«${lab}»</b> كافتراض فقط (دقته ≈ ${pct(sug.prec)}) — لا تؤكده إلا إذا كنت متأكدًا.</div>`;
        else
            b = `<div class="hiu-notice info" style="font-size:14px">لا يوجد توقع موثوق لتشخيص هذا المريض من نص موافقاته — اختر التشخيص من القائمة.</div>`;
        if (hint) b += `<div class="hiu-sub" style="margin:-6px 0 10px">في ملف التشخيصات القديم مُسجَّل بتصنيف «${esc(hint)}» — تصنيف عام وليس تشخيصًا محددًا.</div>`;
        return b;
    }
    function dialog({ title, patientName, nationalId, approvalNumber, sug, current, evidence }) {
        if (window.HIUI) window.HIUI.ensureStyles();
        return new Promise(resolve => {
            const list = labels(), d = DATA();
            const hint = hintFor(nationalId);
            const ov = document.createElement('div'); ov.className = 'hiu-ov'; ov.id = 'hiDxOverlay';
            const opts = [], seen = new Set();
            const add = (l, tag) => { if (l && !seen.has(l)) { seen.add(l); opts.push(`<option value="${esc(l)}">${tag ? tag + ' ' : ''}${esc(optText(l))}</option>`); } };
            if (current) add(current, '●');
            if (sug && sug.label) add(sug.label, '★ المقترح —');
            (sug?.alts || []).forEach(a => add(a.label, '↳ محتمل —'));
            if (hint && d && /نخاع|دم/.test(norm(hint))) d.blood.forEach(c => add(d.labels[c], '↳ يناسب التصنيف القديم —'));
            list.forEach(l => add(l));
            const sel0 = current || sug?.label || '';
            const ev = evidence && evidence.length ? evidence.slice(0, 3).map(t => `<div class="hiu-sub" style="margin-top:6px;border-right:3px solid #e2e8f0;padding-right:8px">${esc(String(t).slice(0, 220))}</div>`).join('') : '';
            const words = sug && sug.words && sug.words.length ? `<div class="hiu-sub" style="margin-bottom:6px">كلمات دلّت على التوقع: ${sug.words.map(w => `<span class="hiu-badge mute">${esc(w)}</span>`).join(' ')}</div>` : '';

            ov.innerHTML = `
            <div class="hiu-modal" role="dialog" aria-modal="true">
              <div class="hiu-modal-h">${esc(title || 'تأكيد تشخيص المريض')}</div>
              <div class="hiu-modal-b">
                <div style="margin-bottom:10px"><b>${esc(patientName || '')}</b>
                  <div class="hiu-sub">الرقم القومي: ${esc(nationalId || '-')}${approvalNumber ? ` · الموافقة: ${esc(approvalNumber)}` : ''}${sug && sug.age != null ? ` · العمر: ${sug.age} سنة` : ''}</div></div>
                ${banner(sug, hint)}
                <label class="hiu-lbl" for="hiDxSel">التشخيص الصحيح</label>
                <select id="hiDxSel" class="hiu-in"><option value="">— اختر من القائمة —</option>${opts.join('')}<option value="${OTHER}">أخرى (اكتب التشخيص)…</option></select>
                <input id="hiDxOther" class="hiu-in" style="display:none;margin-top:8px" placeholder="اكتب التشخيص" maxlength="120">
                ${words}
                ${ev ? `<details style="margin-top:8px"><summary class="hiu-sub" style="cursor:pointer">نصوص الموافقات التي بُني عليها التوقع</summary>${ev}</details>` : ''}
                <div id="hiDxErr" style="color:#dc2626;font-size:12px;margin-top:8px;min-height:16px"></div>
              </div>
              <div class="hiu-modal-f">
                ${sug && sug.label ? `<button type="button" class="hiu-btn hiu-btn-ok" id="hiDxYes">✔ تأكيد «${esc(sug.label)}»</button>` : ''}
                <button type="button" class="hiu-btn hiu-btn-primary" id="hiDxSave">حفظ التشخيص المختار</button>
                <button type="button" class="hiu-btn hiu-btn-ghost" id="hiDxSkip">تخطي الآن</button>
              </div>
            </div>`;
            document.body.appendChild(ov);
            const $ = id => ov.querySelector('#' + id);
            const sel = $('hiDxSel'), other = $('hiDxOther');
            sel.value = sel0; if (sel.value !== sel0) sel.value = '';
            sel.addEventListener('change', () => { other.style.display = sel.value === OTHER ? '' : 'none'; if (sel.value === OTHER) other.focus(); });
            const done = v => { ov.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
            const onKey = e => { if (e.key === 'Escape') done(null); };
            document.addEventListener('keydown', onKey);
            if ($('hiDxYes')) $('hiDxYes').onclick = () => done(sug.label);
            $('hiDxSave').onclick = () => {
                const v = sel.value === OTHER ? other.value.trim() : sel.value;
                if (!v) { $('hiDxErr').textContent = 'اختر تشخيصًا من القائمة أو اكتبه'; return; }
                done(v);
            };
            $('hiDxSkip').onclick = () => done(null);
            setTimeout(() => ($('hiDxYes') || sel).focus(), 30);
        });
    }

    /** Ask the user to pick/confirm a diagnosis (also used by the claims screen). Resolves to the chosen text or null. */
    function pick(opts) { return dialog(opts || {}); }

    /* ───────────── main entry points ───────────── */
    const _skipped = new Set();            // approvals the user postponed in this page session — not asked again until reload
    const _inflight = new Map();

    /**
     * Called right after a dispensing is saved. Never throws and never blocks the dispensing.
     * @returns {Promise<{status:'has'|'inherited'|'known'|'rule'|'confirmed'|'skipped'|'unavailable', diagnosis?:string}>}
     */
    function ensureForApproval(approvalId) {
        const key = String(approvalId);
        if (_inflight.has(key)) return _inflight.get(key);
        const p = _ensure(approvalId).catch(e => { console.warn('diagnosis check failed (dispensing is saved):', e); return { status: 'unavailable' }; })
            .finally(() => _inflight.delete(key));
        _inflight.set(key, p);
        return p;
    }
    async function _ensure(approvalId) {
        if (_skipped.has(String(approvalId))) return { status: 'skipped' };
        let ap;
        try { ap = await loadApproval(approvalId); }
        catch (e) { if (columnMissing(e)) { reportColumn(); return { status: 'unavailable' }; } throw e; }
        if (!ap) return { status: 'unavailable' };
        const pt = ap.patients || {}, pid = ap.patient_id;

        const own = cleanDx(ap.diagnosis);
        if (own) {
            if (own !== String(ap.diagnosis).replace(/\s+/g, ' ').trim()) await save(pid, own, ap.id);     // old v8 spelling → canonical name, silently
            return { status: 'has', diagnosis: own };
        }

        const sibs = pid != null ? await loadSiblings(pid) : [];
        const sibDx = sibs.map(s => cleanDx(s.diagnosis)).find(Boolean);
        if (sibDx) { if (await save(pid, sibDx, ap.id)) toast(`تم تسجيل تشخيص المريض «${sibDx}» (من موافقته السابقة)`, 'info'); return { status: 'inherited', diagnosis: sibDx }; }

        const known = knownFor(pt.national_id);
        if (known) { if (await save(pid, known, ap.id)) toast(`تم تسجيل تشخيص المريض «${known}» (من قائمة التشخيصات المعروفة)`, 'info'); return { status: 'known', diagnosis: known }; }

        const texts = (sibs.length ? sibs.map(s => s.description) : [ap.description]).filter(Boolean);

        const auto = autoRule(texts, pt.national_id);
        if (auto) { if (await save(pid, auto.label, ap.id)) toast(`تم تسجيل تشخيص المريض «${auto.label}» (${auto.why})`, 'info'); return { status: 'rule', diagnosis: auto.label }; }

        // nothing decides it automatically → score the approval letters and ask the user ONCE
        const sug = suggest(texts, pt.national_id, pt.usufruct_law);
        const chosen = await dialog({ patientName: pt.name, nationalId: pt.national_id, approvalNumber: ap.approval_number, sug, evidence: texts });
        if (!chosen) { _skipped.add(String(approvalId)); return { status: 'skipped' }; }
        if (!(await save(pid, chosen, ap.id))) return { status: 'unavailable' };
        toast(`تم حفظ التشخيص «${chosen}»`, 'success');
        return { status: 'confirmed', diagnosis: chosen };
    }

    /** After a NEW approval is created: give it the diagnosis the patient already has (silent, best effort). */
    async function inheritForPatient(patientId, nationalId) {
        try {
            const sibs = await loadSiblings(patientId);
            if (!sibs.some(s => !cleanDx(s.diagnosis))) return false;
            const dx = sibs.map(s => cleanDx(s.diagnosis)).find(Boolean) || knownFor(nationalId)
                    || (autoRule(sibs.map(s => s.description), nationalId) || {}).label;
            return dx ? await save(patientId, dx) : false;
        } catch (e) { if (columnMissing(e)) _warnedColumn = true; return false; }
    }

    /** Admin one-off: apply the clinic's known-diagnosis list to every matching patient's approvals that have none. */
    async function applyKnownToAll(onProgress) {
        const d = DATA(); if (!d) throw new Error('hi-diagnosis-data.js غير محمّل');
        const byLabel = new Map();
        Object.entries(d.known).forEach(([nid, i]) => { (byLabel.get(i) || byLabel.set(i, []).get(i)).push(nid); });
        const h = { ...hdrs(), Prefer: 'return=representation' };
        let patched = 0, step = 0;
        for (const [i, nids] of byLabel) {
            for (let k = 0; k < nids.length; k += 60) {
                const chunk = nids.slice(k, k + 60);
                const pr = await axios.get(`${SUPABASE_URL}/rest/v1/patients?select=id&national_id=in.(${chunk.map(encodeURIComponent).join(',')})`, { headers: hdrs() });
                const ids = (pr.data || []).map(x => x.id);
                if (ids.length) {
                    const r = await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?patient_id=in.(${ids.join(',')})&diagnosis=is.null&select=id`, { diagnosis: d.labels[i] }, { headers: h });
                    patched += (r.data || []).length;
                }
            }
            if (onProgress) onProgress(++step, byLabel.size, patched);
        }
        return patched;
    }

    window.HIDiagnosis = { ensureForApproval, inheritForPatient, applyKnownToAll, pick, suggest, autoRule, knownFor, hintFor, cleanDx, labels, save, demo, _setToday, _norm: norm };
    window.hiDiagnosisReady = true;
})();
