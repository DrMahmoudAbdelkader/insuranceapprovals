/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «استيراد الموافقات من Excel» ══ v1 ══ */
/**
 * hi-approvals-import.js — periodic bulk import of the insurer's approvals export (ADMIN ONLY).
 *
 * WHAT IT READS from the insurer's Excel (sheet 1, header in row 1) — nothing else is used:
 *   A «رقم الخطاب»        → approvals.approval_number   (full number, e.g. 2026-3147B00061071651)
 *   B «الرقم القومى»      → looked up in patients.national_id; the PATIENT'S id goes to approvals.patient_id (never the national id)
 *   D «قانون الانتفاع»    → approvals.usufruct_law of EACH approval row (v29: the law belongs to the approval; an earlier approval keeps the law it was printed with).
 *                           patients.usufruct_law is only FILLED when empty (new patients get it at creation) and is never overwritten; a different value is reported, not changed.
 *   E «تاريخ القرار»      → approvals.issue_date
 *   H «الفرع»             → approvals.branch       (same canonical spelling as the add-approval screen: «فرع القاهره» = «فرع القاهرة»)
 *   I «تفاصيل»            → approvals.description
 * Columns are found by their header text first, then by their position (A,B,D,E,H,I) when a header is missing.
 *
 * RULES
 *   • Duplicates (approval number already in `approvals`, or repeated inside the file) are NEVER inserted again.
 *   • The usufruct law is checked for EVERY patient found in the file — also when the approval itself is a duplicate and is skipped.
 *   • A national id that is not in `patients` creates the patient first: national_id + name (Excel column C «اسم المريض») + financial_category_id = NEW_PATIENT_CATEGORY_ID (1)
 *     + usufruct_law from the file + created_by. patients.financial_state is NOT NULL: the DB trigger patients_sync_fin_category is expected to fill it from the category;
 *     if it does not, the insert is retried once with the value read from financial_categories (id 1). Nothing else is written to the new patient.
 *   • An INACTIVE patient (is_active=false, e.g. parked because its national id was suspected wrong) whose national_id equals one in the file is REACTIVATED
 *     (is_active=true, deactivated_at=null, deactivation_reason=null): the insurer's file proves the id. This happens for every such patient in the file, then the approvals are added to it.
 *     A row with no name in the file cannot create a patient.
 *   • approvals has no patient-name column that this module knows of (the name is read through the patient), so no name is written to approvals.
 *   • Legacy short-number approvals are NOT touched here (they never equal a full number, so they are never treated as duplicates).
 *   • Nothing is written before the preview is confirmed; duplicates are re-checked at the moment of saving.
 *   • expiry_date is not in the insurer's export: it is issue_date + the validity chosen on the screen (default one month = the add-approval default).
 *     status = 'expired' when that expiry is already in the past, otherwise 'active' (same rule as the add-approval screen).
 *
 * Access: sidebar button is admin-only (loader.js) and this module refuses to run for any other role. The database (RLS) stays the real lock.
 * Public API: window.loadApprovalsImport() · window.HIApprovalsImport { parseRows, normalizeNid, validateApprovalNumber }
 */
(function () {
    'use strict';
    console.log('📥 HI Approvals Import module loading...');
    window.approvalsImportReady = false;

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const SECTION_ID = 'approvalsImportSection';
    const U = window.RCM;
    const esc = v => (U && U.escapeHtml ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c])));
    const toast = (m, t) => (window.showToast ? window.showToast(m, t) : console.log(m));
    const hdrs = () => (window.getHeaders ? window.getHeaders() : {});
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    const userId = () => (U && U.userId && U.userId()) || window.currentUser?.user?.id || null;
    const $ = id => document.getElementById(id);
    const REST = `${SUPABASE_URL}/rest/v1`;
    const NEW_PATIENT_CATEGORY_ID = 1;                        // financial_categories.id given to every patient created by this module

    /* ══════════════════ pure helpers ══════════════════ */
    const AR = '٠١٢٣٤٥٦٧٨٩', FA = '۰۱۲۳۴۵۶۷۸۹';
    const latinDigits = s => String(s ?? '').replace(/[٠-٩]/g, d => AR.indexOf(d)).replace(/[۰-۹]/g, d => FA.indexOf(d));
    const hnorm = s => String(s ?? '').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
    const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();
    const normalizeNid = v => latinDigits(v).replace(/\D/g, '');
    function validateApprovalNumber(raw) {
        const value = latinDigits(raw).replace(/\s+/g, '').toUpperCase();
        return /^\d{4}-[0-9A-Z]+$/.test(value) ? { ok: true, value } : { ok: false, value };
    }
    const pad = n => String(n).padStart(2, '0');
    const isoOf = (y, m, d) => { const dt = new Date(Date.UTC(y, m - 1, d)); return (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) ? `${y}-${pad(m)}-${pad(d)}` : ''; };
    function parseDate(v) {                                                   // → 'YYYY-MM-DD' or ''
        if (v == null || v === '') return '';
        if (v instanceof Date && !isNaN(v)) return isoOf(v.getFullYear(), v.getMonth() + 1, v.getDate());
        if (typeof v === 'number' && v > 20000 && v < 80000) { const d = new Date(Math.round((v - 25569) * 86400000)); return isoOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
        const s = latinDigits(v).trim();
        let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/); if (m) return isoOf(+m[1], +m[2], +m[3]);
        m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/); if (m) return isoOf(+m[3], +m[2], +m[1]);
        return '';
    }
    const localISO = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const addDaysISO = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return localISO(new Date(y, m - 1, d + n)); };
    const addMonthISO = iso => { const [y, m, d] = iso.split('-').map(Number); const last = new Date(y, m + 1, 0).getDate(); return localISO(new Date(y, m, Math.min(d, last))); };
    const expiryFor = (issue, dur) => dur === '60' ? addDaysISO(issue, 60) : dur === '90' ? addDaysISO(issue, 90) : addMonthISO(issue);

    // Same canonical branch spelling as hi-approvals-entry.js («فرع القاهره» and «فرع القاهرة» are one branch)
    const KNOWN_BRANCHES = ['فرع القاهرة', 'فرع الجيزة', 'فرع القليوبية', 'رئاسة الهيئة', 'فرع الشرقية', 'فرع الفيوم', 'فرع بنى سويف', 'فرع المنيا', 'فرع المنوفية', 'فرع كفر الشيخ', 'فرع سوهاج', 'فرع البحيرة', 'فرع دمياط', 'فرع قنا', 'فرع الغربية'];
    const brKey = s => String(s || '').replace(/\s+/g, ' ').trim().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
    const KNOWN_MAP = new Map(KNOWN_BRANCHES.map(b => [brKey(b), b]));
    const canonBranch = v => { const t = clean(v); return t ? (KNOWN_MAP.get(brKey(t)) || t) : ''; };

    /* ══════════════════ Excel → raw rows ══════════════════ */
    // header text → column index; falls back to the documented letter positions when a header is not found
    const COLS = [
        { key: 'number', label: 'رقم الخطاب',     re: /رقم الخطاب|رقم الموافق/, pos: 0 },
        { key: 'nid',    label: 'الرقم القومى',   re: /الرقم القوم/,          pos: 1 },
        { key: 'law',    label: 'قانون الانتفاع', re: /قانون الانتفاع/,       pos: 3 },
        { key: 'date',   label: 'تاريخ القرار',   re: /تاريخ القرار/,         pos: 4 },
        { key: 'branch', label: 'الفرع',          re: /^الفرع$/,              pos: 7 },
        { key: 'desc',   label: 'تفاصيل',         re: /^تفاصيل$|^التفاصيل$/,  pos: 8 }
    ];
    function parseRows(matrix) {
        if (!matrix || matrix.length < 2) return { rows: [], warnings: ['الملف فارغ أو لا يحتوي صفوف بيانات'] };
        const head = matrix[0].map(h => hnorm(h));
        const idx = {}, warnings = [];
        COLS.forEach(c => {
            let i = head.findIndex(h => c.re.test(h));
            if (i < 0) { i = c.pos; warnings.push(`لم أجد عمود «${c.label}» بالاسم — استخدمت موضعه (${String.fromCharCode(65 + c.pos)})`); }
            idx[c.key] = i;
        });
        const nameIdx = head.findIndex(h => /اسم المريض/.test(h));
        const rows = [];
        for (let r = 1; r < matrix.length; r++) {
            const line = matrix[r] || [];
            if (!line.some(c => String(c ?? '').trim() !== '')) continue;
            rows.push({
                line: r + 1,
                rawNumber: line[idx.number], rawNid: line[idx.nid], rawLaw: line[idx.law], rawDate: line[idx.date], rawBranch: line[idx.branch], rawDesc: line[idx.desc],
                excelName: nameIdx >= 0 ? clean(line[nameIdx]) : ''
            });
        }
        return { rows, warnings };
    }

    /* ══════════════════ REST helpers ══════════════════ */
    const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
    const inList = vals => vals.map(v => `"${String(v).replace(/"/g, '')}"`).join(',');
    async function fetchIn(table, col, values, select) {
        const out = [];
        for (const part of chunk([...new Set(values)], 80)) {
            const r = await axios.get(`${REST}/${table}?select=${select}&${col}=in.(${encodeURIComponent(inList(part))})&limit=5000`, { headers: hdrs() });
            out.push(...(r.data || []));
        }
        return out;
    }
    async function mapLimit(items, limit, fn) {
        let i = 0; const res = new Array(items.length);
        await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const k = i++; res[k] = await fn(items[k], k); } }));
        return res;
    }

    /* ══════════════════ analysis (builds the preview) ══════════════════ */
    const S = { rawRows: [], fileName: '', rows: [], warnings: [], plan: null, busy: false, filter: 'all', dur: 'month', inheritDx: true };

    async function analyse(rawRows) {
        // 1) normalise each row
        const rows = rawRows.map(r => {
            const num = validateApprovalNumber(r.rawNumber), nid = normalizeNid(r.rawNid), issue = parseDate(r.rawDate);
            const problems = [];
            if (!num.ok) problems.push('رقم الخطاب غير صحيح');
            if (nid.length !== 14) problems.push('الرقم القومي ليس 14 رقمًا');
            if (!issue) problems.push('تاريخ القرار غير صحيح');
            return { ...r, number: num.value, nid, issue, law: clean(r.rawLaw), branch: canonBranch(r.rawBranch), desc: clean(r.rawDesc), problems, status: '', patient: null };
        });
        const usable = rows.filter(r => !r.problems.length || (r.nid.length === 14));        // law check needs only a valid national id

        // 2) patients by national id
        const patientsByNid = new Map();
        const pats = await fetchIn('patients', 'national_id', [...new Set(usable.map(r => r.nid))], 'id,name,national_id,usufruct_law,is_active');
        pats.forEach(p => { const k = normalizeNid(p.national_id); if (!patientsByNid.has(k)) patientsByNid.set(k, []); patientsByNid.get(k).push(p); });

        // 3) approvals that already exist (full number equality only)
        const existing = new Set((await fetchIn('approvals', 'approval_number', rows.filter(r => validateApprovalNumber(r.rawNumber).ok).map(r => r.number), 'id,approval_number')).map(a => String(a.approval_number).trim().toUpperCase()));

        // 4) classify. national_id is unique in `patients`, so a candidate list has at most one row (or an inactive one).
        const stubs = new Map();                                   // nid → patient that WILL be created (shared by all rows of that patient)
        const seen = new Set();
        rows.forEach(r => {
            const cand = patientsByNid.get(r.nid) || [];
            const active = cand.filter(p => p.is_active !== false);
            if (cand.length === 1) r.patient = cand[0];                  // active or inactive: the national id is the proof
            if (r.problems.length) { r.status = 'invalid'; return; }
            if (seen.has(r.number)) { r.status = 'dupfile'; return; }
            seen.add(r.number);
            if (existing.has(r.number)) { r.status = 'duplicate'; return; }
            if (active.length > 1) { r.status = 'ambiguous'; return; }
            if (!cand.length) {                                    // not in patients → will be created (needs a name)
                if (!r.excelName) { r.status = 'nopatient'; r.problems.push('اسم المريض فارغ — لا يمكن إنشاء المريض'); return; }
                if (!stubs.has(r.nid)) stubs.set(r.nid, { id: null, name: r.excelName, national_id: r.nid, usufruct_law: '', is_active: true, _new: true });
                r.patient = stubs.get(r.nid); r.newPatient = true;
            }
            r.status = 'new';
        });

        // 5) usufruct law: one decision per patient (keyed by national id), from ALL rows whose patient was found (duplicates included).
        //    When the file disagrees with itself the row with the latest decision date wins. Patients about to be created get it at creation.
        const byPatient = new Map();
        rows.forEach(r => {
            if (!r.patient || !r.law) return;
            const a = byPatient.get(r.nid) || { patient: r.patient, laws: new Map() };
            const cur = a.laws.get(r.law); if (!cur || (r.issue || '') > cur) a.laws.set(r.law, r.issue || '');
            byPatient.set(r.nid, a);
        });
        const lawChanges = [], lawConflicts = [], lawDiffs = [];
        byPatient.forEach(({ patient, laws }) => {
            const sorted = [...laws.entries()].sort((a, b) => (b[1] || '').localeCompare(a[1] || ''));
            const want = sorted[0][0], have = clean(patient.usufruct_law);
            if (sorted.length > 1) lawConflicts.push({ patient, laws: sorted.map(x => x[0]), used: want });
            if (patient._new) { patient.usufruct_law = want; return; }
            if (have !== want) { const c = { patientId: patient.id, name: patient.name, nid: normalizeNid(patient.national_id), from: have, to: want, kind: have ? 'diff' : 'fill' }; (have ? lawDiffs : lawChanges).push(c); }   // v29: a different law is reported only — never overwrites the patient
        });
        const reactivate = [...new Map(rows.filter(r => r.patient && r.patient.is_active === false && r.nid.length === 14).map(r => [r.patient.id, r.patient])).values()];
        const newPatients = [...stubs.values()].filter(p => rows.some(r => r.patient === p && r.status === 'new'));
        return { rows, lawChanges, lawDiffs, lawConflicts, newPatients, reactivate };
    }

    /* ══════════════════ commit ══════════════════ */
    async function commit() {
        const plan = S.plan; if (!plan || S.busy) return;
        const newRows = plan.rows.filter(r => r.status === 'new');
        if (!newRows.length && !plan.lawChanges.length && !plan.reactivate.length) { toast('لا يوجد ما يُحفظ', 'info'); return; }
        if (!confirm(`سيتم:\n• إضافة ${newRows.length} موافقة جديدة\n• إعادة تفعيل ${plan.reactivate.length} مريض موقوف\n• إنشاء ${plan.newPatients.length} مريض جديد (فئة مالية ${NEW_PATIENT_CATEGORY_ID})\n• تعديل قانون الانتفاع لـ ${plan.lawChanges.length} مريض\n\nمتابعة؟`)) return;
        S.busy = true; render();
        const result = { reactOk: 0, reactFail: [], patientsOk: 0, patientsFail: [], lawOk: 0, lawFail: [], added: 0, addFail: [], skippedDup: 0, dx: 0 };
        try {
            // 0) reactivate parked patients whose national id is confirmed by the file
            const reactFailed = new Set();
            await mapLimit(plan.reactivate, 5, async p => {
                try {
                    const r = await axios.patch(`${REST}/patients?id=eq.${encodeURIComponent(p.id)}`, { is_active: true, deactivated_at: null, deactivation_reason: null }, { headers: { ...hdrs(), Prefer: 'return=representation' } });
                    if (Array.isArray(r.data) && r.data.length) { result.reactOk++; p.is_active = true; } else throw new Error('لم يُحدَّث أي صف (صلاحيات؟)');
                } catch (e) { reactFailed.add(p.id); result.reactFail.push({ name: p.name, why: errMsg(e) }); }
            });
            newRows.forEach(r => { if (r.patient && reactFailed.has(r.patient.id)) { r.status = 'failed'; r.problems.push('تعذرت إعادة تفعيل المريض'); } });

            // A) usufruct law (independent of whether the approval is new)
            await mapLimit(plan.lawChanges, 5, async c => {
                try {
                    const r = await axios.patch(`${REST}/patients?id=eq.${encodeURIComponent(c.patientId)}`, { usufruct_law: c.to }, { headers: { ...hdrs(), Prefer: 'return=representation' } });
                    if (Array.isArray(r.data) && r.data.length) result.lawOk++; else result.lawFail.push({ ...c, why: 'لم يُحدَّث أي صف (صلاحيات؟)' });
                } catch (e) { result.lawFail.push({ ...c, why: errMsg(e) }); }
            });

            // B) patients that are not in the table yet: national id + name + financial category (+ law from the file)
            const mkPatient = (p, withState) => ({ national_id: p.national_id, name: p.name, financial_category_id: NEW_PATIENT_CATEGORY_ID, ...(p.usufruct_law ? { usufruct_law: p.usufruct_law } : {}), ...(withState ? { financial_state: withState } : {}), created_by: userId() });
            let catState = null;                                      // read lazily, only if the DB does not fill financial_state itself
            const getCatState = async () => {
                if (catState !== null) return catState;
                catState = '';
                try { const r = await axios.get(`${REST}/financial_categories?select=*&id=eq.${NEW_PATIENT_CATEGORY_ID}&limit=1`, { headers: hdrs() }); const c = r.data?.[0] || {}; catState = clean(['financial_state', 'name', 'name_ar', 'title', 'label'].map(k => c[k]).find(v => v) || ''); } catch (_) { /* leave empty */ }
                return catState;
            };
            const createOne = async p => {
                const send = async withState => (await axios.post(`${REST}/patients?select=id,national_id`, mkPatient(p, withState), { headers: { ...hdrs(), Prefer: 'return=representation' } })).data;
                let d;
                try { d = await send(''); }
                catch (e) {
                    if (/financial_state|not-null|null value/i.test(String(errMsg(e) + JSON.stringify(e?.response?.data || ''))) && await getCatState()) d = await send(await getCatState());
                    else throw e;
                }
                const id = Array.isArray(d) ? d[0]?.id : d?.id;
                if (id == null) throw new Error('لم يُرجع الخادم رقم المريض');
                return id;
            };
            await mapLimit(plan.newPatients, 4, async p => {
                try { p.id = await createOne(p); result.patientsOk++; }
                catch (e) {
                    // maybe created a moment ago by someone else → use it instead of failing
                    try { const f = await fetchIn('patients', 'national_id', [p.national_id], 'id,is_active'); if (f.length === 1 && f[0].is_active !== false) { p.id = f[0].id; return; } } catch (_) { /* ignore */ }
                    result.patientsFail.push({ name: p.name, nid: p.national_id, why: errMsg(e) });
                }
            });
            newRows.forEach(r => { if (r.newPatient && r.patient.id == null) { r.status = 'failed'; r.problems.push('تعذر إنشاء المريض'); } });

            // C) approvals — re-check duplicates right now (someone may have added some since the preview)
            const okRows = newRows.filter(r => r.status === 'new');
            const nowExisting = new Set((await fetchIn('approvals', 'approval_number', okRows.map(r => r.number), 'approval_number')).map(a => String(a.approval_number).trim().toUpperCase()));
            const todo = okRows.filter(r => { if (nowExisting.has(r.number)) { result.skippedDup++; r.status = 'duplicate'; return false; } return true; });
            const today = localISO(), uid = userId();
            const body = r => { const expiry = expiryFor(r.issue, S.dur); return { patient_id: r.patient.id, approval_number: r.number, issue_date: r.issue, expiry_date: expiry, description: r.desc || null, branch: r.branch || null, ...(S.lawCol !== false && r.law ? { usufruct_law: r.law } : {}), status: expiry < today ? 'expired' : 'active', created_by: uid }; };   // v29: the law of the file row goes on the approval (the DB trigger fills the patient's law when the file has none)
            const post = async (rows) => {
                const send = async () => (await axios.post(`${REST}/approvals?select=id,approval_number`, rows.map(body), { headers: { ...hdrs(), Prefer: 'return=representation' } })).data;
                let d;
                try { d = await send(); }
                catch (e) {                                           // approvals.usufruct_law not created yet (sql/09_approval_level_law.sql) → save without it, once
                    if (S.lawCol !== false && /usufruct_law/i.test(String(errMsg(e)) + JSON.stringify(e?.response?.data || ''))) { S.lawCol = false; toast('⚠ عمود قانون الانتفاع غير موجود في approvals — حُفظت الموافقات بدونه. نفّذ sql/09_approval_level_law.sql', 'error'); d = await send(); }
                    else throw e;
                }
                return Array.isArray(d) ? d.length : 0;
            };
            for (const part of chunk(todo, 50)) {
                try {
                    const n = await post(part);
                    if (n === part.length) { result.added += n; part.forEach(r => { r.status = 'saved'; }); continue; }
                    throw new Error(`رجع ${n} من ${part.length} صف`);
                } catch (batchErr) {                                  // the whole batch is atomic in PostgREST → retry row by row to isolate the bad one
                    console.warn('approvals batch failed, retrying one by one', batchErr);
                    for (const r of part) {
                        try { if (await post([r]) === 1) { result.added++; r.status = 'saved'; } else throw new Error('لم يُحفظ'); }
                        catch (e) { r.status = 'failed'; result.addFail.push({ number: r.number, why: errMsg(e) }); }
                    }
                }
            }

            // D) same as the add-approval screen: new approvals inherit the patient's known diagnosis (best effort, never blocks)
            if (S.inheritDx && window.HIDiagnosis?.inheritForPatient) {
                const seenP = new Set();
                for (const r of todo.filter(x => x.status === 'saved')) {
                    if (seenP.has(r.patient.id)) continue; seenP.add(r.patient.id);
                    try { await window.HIDiagnosis.inheritForPatient(r.patient.id, r.patient.national_id); result.dx++; } catch (_) { /* best effort */ }
                }
            }
            S.result = result;
            // The plan on screen is now out of date (rows saved, patients created, laws changed): read the database again with the SAME file,
            // so the preview shows only what is STILL pending (failures, or things fixed meanwhile) and the save button cannot repeat finished work.
            try { S.plan = await analyse(S.rawRows); S.filter = S.plan.rows.some(r => r.status === 'new') ? 'new' : 'all'; }
            catch (e) { console.warn('re-analyse after save failed', e); S.plan = null; }
            toast(`تم: ${result.added} موافقة جديدة، ${result.patientsOk} مريض جديد، ${result.lawOk} تعديل قانون انتفاع${(result.lawFail.length || result.addFail.length || result.patientsFail.length) ? ' — مع بعض الإخفاقات' : ''}`, (result.lawFail.length || result.addFail.length || result.patientsFail.length) ? 'info' : 'success');
            if (window.D && typeof window.D.invalidate === 'function') { try { window.D.invalidate(); } catch (_) { /* ignore */ } }
        } catch (e) { console.error('approvals import', e); toast('تعذر إتمام الحفظ: ' + errMsg(e), 'error'); }
        finally { S.busy = false; render(); }
    }

    /* ══════════════════ report workbook ══════════════════ */
    const STATUS_LABEL = { new: 'جديدة — ستُضاف', saved: 'تمت الإضافة', failed: 'فشل الحفظ', duplicate: 'مكررة — موجودة', dupfile: 'مكررة داخل الملف', nopatient: 'لا يمكن إنشاء المريض', ambiguous: 'أكثر من مريض بنفس الرقم القومي', inactive: 'المريض موقوف (غير نشط)', invalid: 'بيانات غير صالحة' };
    function downloadReport() {
        if (typeof XLSX === 'undefined' || !S.plan) { toast('مكتبة Excel غير محمّلة', 'error'); return; }
        const safe = v => (U && U.xlsxSafe) ? U.xlsxSafe(v) : ((typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v);
        const wb = XLSX.utils.book_new();
        const rows = S.plan.rows.map(r => ({ 'سطر الملف': r.line, 'الحالة': STATUS_LABEL[r.status] || r.status, 'رقم الخطاب': safe(r.number || clean(r.rawNumber)), 'الرقم القومي': r.nid || clean(r.rawNid), 'اسم المريض (Excel)': safe(r.excelName), 'اسم المريض (النظام)': safe(r.newPatient ? '(مريض جديد)' : (r.patient?.name || '')), 'قانون الانتفاع': safe(r.law), 'تاريخ القرار': r.issue, 'الفرع': safe(r.branch), 'التفاصيل': safe(r.desc), 'ملاحظات': r.problems.join(' / ') }));
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'الصفوف');
        const laws = [...S.plan.lawChanges, ...(S.plan.lawDiffs || [])].map(c => ({ 'رقم المريض': c.patientId, 'الاسم': safe(c.name), 'الرقم القومي': c.nid, 'النوع': c.kind === 'fill' ? 'إدخال في المريض (كان فارغًا)' : 'اختلاف عن المريض — لم يُغيَّر', 'القيمة السابقة': safe(c.from), 'القيمة من Excel': safe(c.to) }));
        if (laws.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(laws), 'قانون الانتفاع');
        XLSX.writeFile(wb, `approvals_import_report_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.xlsx`);
    }

    /* ══════════════════ UI ══════════════════ */
    const CSS = `
      #${SECTION_ID} .hai-card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:14px}
      #${SECTION_ID} .hai-chip{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;font-size:13px;cursor:pointer}
      #${SECTION_ID} .hai-chip.on{background:#0f172a;color:#fff;border-color:#0f172a}
      #${SECTION_ID} .hai-btn{padding:8px 16px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;font-size:14px;cursor:pointer}
      #${SECTION_ID} .hai-btn.pri{background:#2563eb;color:#fff;border-color:#2563eb}
      #${SECTION_ID} .hai-btn.ok{background:#059669;color:#fff;border-color:#059669}
      #${SECTION_ID} .hai-btn:disabled{opacity:.5;cursor:not-allowed}
      #${SECTION_ID} table{width:100%;border-collapse:collapse;font-size:13px}
      #${SECTION_ID} th,#${SECTION_ID} td{border:1px solid #e2e8f0;padding:6px 8px;text-align:right;vertical-align:top}
      #${SECTION_ID} th{background:#f1f5f9;position:sticky;top:0}
      #${SECTION_ID} .hai-scroll{max-height:460px;overflow:auto;border-radius:8px}
      #${SECTION_ID} .st-new,#${SECTION_ID} .st-saved{color:#047857;font-weight:600}
      #${SECTION_ID} .st-duplicate,#${SECTION_ID} .st-dupfile{color:#64748b}
      #${SECTION_ID} .st-nopatient,#${SECTION_ID} .st-ambiguous,#${SECTION_ID} .st-invalid,#${SECTION_ID} .st-failed{color:#b91c1c;font-weight:600}`;

    function ensureSection() {
        let sec = $(SECTION_ID);
        if (!sec) {
            sec = document.createElement('div'); sec.id = SECTION_ID; sec.className = 'section hidden';
            const c = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || document.querySelector('main .flex-1') || document.querySelector('main') || document.body;
            c.appendChild(sec);
        }
        sec.dir = 'rtl';
        if (!$('haiStyle')) { const st = document.createElement('style'); st.id = 'haiStyle'; st.textContent = CSS; document.head.appendChild(st); }
        return sec;
    }

    function render() {
        const sec = ensureSection();
        if (window.currentUserRole && window.currentUserRole !== 'admin') {
            sec.innerHTML = `<div class="hai-card" style="color:#b91c1c">هذه الشاشة متاحة لمسؤول النظام (admin) فقط.</div>`; return;
        }
        const p = S.plan;
        const counts = p ? Object.fromEntries(Object.keys(STATUS_LABEL).map(k => [k, p.rows.filter(r => r.status === k).length])) : {};
        const FILTERS = [['all', 'الكل', p ? p.rows.length : 0], ['new', 'جديدة', counts.new], ['saved', 'تمت إضافتها', counts.saved], ['duplicate', 'مكررة', (counts.duplicate || 0) + (counts.dupfile || 0)], ['newpatient', 'مرضى جدد', p ? p.newPatients.length : 0], ['react', 'إعادة تفعيل', p ? p.reactivate.length : 0], ['nopatient', 'مرفوضة (مريض)', (counts.nopatient || 0) + (counts.ambiguous || 0)], ['invalid', 'غير صالحة', (counts.invalid || 0) + (counts.failed || 0)], ['law', 'قانون الانتفاع', p ? p.lawChanges.length : 0]];
        const pick = r => S.filter === 'all' ? true : S.filter === 'duplicate' ? (r.status === 'duplicate' || r.status === 'dupfile') : S.filter === 'react' ? (r.patient && p.reactivate.includes(r.patient)) : S.filter === 'newpatient' ? (r.newPatient && (r.status === 'new' || r.status === 'saved')) : S.filter === 'nopatient' ? (r.status === 'nopatient' || r.status === 'ambiguous') : S.filter === 'invalid' ? (r.status === 'invalid' || r.status === 'failed') : r.status === S.filter;
        let table = '';
        if (p && S.filter === 'law') {
            table = (p.lawChanges.length || (p.lawDiffs || []).length) ? `<table><thead><tr><th>#</th><th>المريض</th><th>الرقم القومي</th><th>النوع</th><th>القيمة الحالية</th><th>القيمة من Excel</th></tr></thead><tbody>${[...p.lawChanges, ...(p.lawDiffs || [])].map((c, i) => `<tr><td>${i + 1}</td><td>${esc(c.name)}</td><td>${esc(c.nid)}</td><td>${c.kind === 'fill' ? 'إدخال في المريض' : '<b style="color:#b45309">اختلاف — يُسجَّل على الموافقة فقط</b>'}</td><td>${esc(c.from || '—')}</td><td><b>${esc(c.to)}</b></td></tr>`).join('')}</tbody></table>` : '<div style="padding:12px;color:#64748b">كل قوانين الانتفاع مطابقة لملف Excel ✔</div>';
            if (p.lawConflicts.length) table += `<div style="padding:8px;color:#b45309;font-size:13px">⚠ ${p.lawConflicts.length} مريض لهم قانونان مختلفان داخل الملف نفسه — اعتُمد قانون أحدث قرار.</div>`;
        } else if (p) {
            const shown = p.rows.filter(pick), cap = 600;
            table = `<table><thead><tr><th>سطر</th><th>الحالة</th><th>رقم الخطاب</th><th>الرقم القومي</th><th>المريض</th><th>قانون الانتفاع</th><th>تاريخ القرار</th><th>الفرع</th><th>التفاصيل</th></tr></thead><tbody>${shown.slice(0, cap).map(r => `<tr><td>${r.line}</td><td class="st-${r.status}">${esc(STATUS_LABEL[r.status] || r.status)}${r.problems.length ? `<div style="font-weight:400">${esc(r.problems.join(' / '))}</div>` : ''}</td><td dir="ltr">${esc(r.number || clean(r.rawNumber))}</td><td dir="ltr">${esc(r.nid || clean(r.rawNid))}</td><td>${esc(r.patient?.name || r.excelName)}${r.patient && r.patient.is_active === false ? '<div style="color:#7c3aed;font-size:12px">↻ مريض موقوف — سيُعاد تفعيله</div>' : ''}${r.newPatient ? '<div style="color:#2563eb;font-size:12px">＋ مريض جديد سيُنشأ</div>' : ''}${r.patient && !r.newPatient && r.excelName && hnorm(r.patient.name) !== hnorm(r.excelName) ? `<div style="color:#b45309;font-size:12px">Excel: ${esc(r.excelName)}</div>` : ''}</td><td>${esc(r.law)}</td><td dir="ltr">${esc(r.issue)}</td><td>${esc(r.branch)}</td><td style="max-width:360px">${esc(r.desc)}</td></tr>`).join('')}</tbody></table>${shown.length > cap ? `<div style="padding:8px;color:#64748b">يُعرض أول ${cap} من ${shown.length} — التقرير الكامل في ملف Excel.</div>` : ''}`;
        }
        const res = S.result;
        sec.innerHTML = `
          <div class="hai-card">
            <h2 style="font-size:20px;font-weight:700;margin-bottom:6px">📥 استيراد الموافقات من Excel</h2>
            <div style="color:#475569;font-size:13px;margin-bottom:12px">يقرأ أعمدة: رقم الخطاب · الرقم القومي · قانون الانتفاع · تاريخ القرار · الفرع · التفاصيل فقط. يعيد تفعيل المريض الموقوف الذي يطابق رقمه القومي، وينشئ المريض الجديد (الاسم + الرقم القومي + فئة مالية 1) إن لم يكن موجودًا، يستبعد المكرر، ويصحّح قانون الانتفاع للمرضى الموجودين حتى لو كانت الموافقة مكررة. لا يُحفظ شيء قبل مراجعتك وتأكيدك.</div>
            <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">
              <button class="hai-btn pri" id="haiPick" ${S.busy ? 'disabled' : ''}>اختيار ملف Excel</button>
              <span style="font-size:13px;color:#475569">${esc(S.fileName || 'لم يُختر ملف')}</span>
              <label style="font-size:13px">مدة الصلاحية:
                <select id="haiDur" ${S.busy ? 'disabled' : ''} style="border:1px solid #cbd5e1;border-radius:6px;padding:3px 6px"><option value="month" ${S.dur === 'month' ? 'selected' : ''}>شهر (الافتراضي)</option><option value="60" ${S.dur === '60' ? 'selected' : ''}>60 يومًا</option><option value="90" ${S.dur === '90' ? 'selected' : ''}>90 يومًا</option></select></label>
              <label style="font-size:13px"><input type="checkbox" id="haiDx" ${S.inheritDx ? 'checked' : ''}> وراثة التشخيص المعروف للموافقات الجديدة</label>
            </div>
            ${S.warnings.length ? `<div style="margin-top:8px;color:#b45309;font-size:13px">${S.warnings.map(esc).join('<br>')}</div>` : ''}
          </div>
          ${S.busy ? `<div class="hai-card" style="text-align:center;color:#475569">جاري المعالجة… لا تغلق الصفحة</div>` : ''}
          ${p && !S.busy ? `
          <div class="hai-card">
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px">${FILTERS.map(([k, l, n]) => `<button class="hai-chip ${S.filter === k ? 'on' : ''}" data-f="${k}">${l} <b>${n || 0}</b></button>`).join('')}</div>
            <div class="hai-scroll">${table}</div>
            <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:12px">
              <button class="hai-btn ok" id="haiCommit" ${(counts.new || p.lawChanges.length) ? '' : 'disabled'}>حفظ: ${(counts.new || 0)} موافقة جديدة + ${p.newPatients.length} مريض جديد + ${p.reactivate.length} إعادة تفعيل + ${p.lawChanges.length} تعديل قانون</button>
              <button class="hai-btn" id="haiReport">⬇ تقرير Excel</button>
            </div>
            ${(counts.nopatient || counts.ambiguous) ? `<div style="margin-top:10px;color:#b91c1c;font-size:13px">⚠ ${(counts.nopatient || 0) + (counts.ambiguous || 0)} موافقة لن تُضاف: مريض مكرر أو بلا اسم في الملف — راجع تبويب «مرفوضة».</div>` : ''}
          </div>` : ''}
          ${res ? `<div class="hai-card" style="border-color:#059669"><b>نتيجة الحفظ</b><ul style="margin:6px 18px;font-size:14px;list-style:disc"><li>موافقات أُضيفت: <b>${res.added}</b>${res.skippedDup ? ` (تخطّي ${res.skippedDup} تكررت أثناء المراجعة)` : ''}</li><li>مرضى أُعيد تفعيلهم: <b>${res.reactOk}</b></li>${res.reactFail.length ? `<li style="color:#b91c1c">فشلت إعادة تفعيل ${res.reactFail.length}: ${res.reactFail.slice(0, 5).map(f => esc(f.name + ' — ' + f.why)).join(' | ')}</li>` : ''}<li>مرضى جدد أُنشئوا: <b>${res.patientsOk}</b></li><li>قوانين انتفاع عُدّلت: <b>${res.lawOk}</b></li>${res.dx ? `<li>مرضى ورثوا التشخيص: ${res.dx}</li>` : ''}${res.addFail.length ? `<li style="color:#b91c1c">فشلت ${res.addFail.length} موافقة: ${res.addFail.slice(0, 5).map(f => esc(f.number + ' — ' + f.why)).join(' | ')}</li>` : ''}${res.patientsFail.length ? `<li style="color:#b91c1c">فشل إنشاء ${res.patientsFail.length} مريض: ${res.patientsFail.slice(0, 5).map(f => esc(f.name + ' — ' + f.why)).join(' | ')}</li>` : ''}${res.lawFail.length ? `<li style="color:#b91c1c">فشل تعديل قانون ${res.lawFail.length} مريض: ${res.lawFail.slice(0, 5).map(f => esc(f.name + ' — ' + f.why)).join(' | ')}</li>` : ''}</ul></div>` : ''}`;
        $('haiPick')?.addEventListener('click', pickFile);
        $('haiDur')?.addEventListener('change', e => { S.dur = e.target.value; });
        $('haiDx')?.addEventListener('change', e => { S.inheritDx = e.target.checked; });
        $('haiCommit')?.addEventListener('click', commit);
        $('haiReport')?.addEventListener('click', downloadReport);
        sec.querySelectorAll('[data-f]').forEach(b => b.addEventListener('click', () => { S.filter = b.dataset.f; render(); }));
    }

    function pickFile() {
        if (typeof XLSX === 'undefined') { toast('مكتبة Excel غير محمّلة', 'error'); return; }
        const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.xlsx,.xls,.csv';
        inp.onchange = async () => {
            const f = inp.files && inp.files[0]; if (!f) return;
            S.busy = true; S.result = null; S.plan = null; S.fileName = f.name; S.filter = 'all'; render();
            try {
                const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
                const matrix = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
                const { rows, warnings } = parseRows(matrix);
                S.warnings = warnings;
                if (!rows.length) { toast('لا توجد صفوف بيانات في الملف', 'error'); return; }
                S.rawRows = rows;
                S.plan = await analyse(rows);
                const c = S.plan.rows.filter(r => r.status === 'new').length;
                S.filter = c ? 'new' : 'all';
            } catch (e) { console.error('approvals import analyse', e); toast('تعذرت قراءة الملف: ' + errMsg(e), 'error'); }
            finally { S.busy = false; render(); }
        };
        inp.click();
    }

    window.loadApprovalsImport = function () { render(); };
    window.HIApprovalsImport = { parseRows, normalizeNid, validateApprovalNumber, parseDate, canonBranch };
    window.approvalsImportReady = true;
    console.log('✅ HI Approvals Import module ready');
})();