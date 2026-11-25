// modules/patient-files.js  —  «ملف المريض»
// ============================================================================
// Replaces the DMS archive import. Staff scan new / renewed papers (national ID,
// reports, ...) with the scanner-printer they already have, drop the files here,
// review + label the pages with the SAME reviewer used for decree documents
// (document-review.js), and the pages are put at the TOP of the patient's PDF in
// Cloudflare R2 (<national_id>.pdf). Every later decree request uses that file —
// nothing to upload again.
//
//  Patient file states (derived from what really is in R2):
//    READY         a reviewed file exists            -> «إضافة أوراق جديده لملف المريض» puts new pages on top
//    NEEDS_REVIEW  extracted from SMC, not reviewed   -> «مراجعة ملف SMC» (label + save) - nothing uses it before
//    NEEDS_SCAN    nothing anywhere                   -> «ابدأ الملف من الأوراق الجديده» (scans alone become the file)
//    FETCHING      SMC extraction running
//  HOLDS are NOTES only: an ID-card letter (or a user) can put the patient «بانتظار تحديث الملف»; the note clears automatically when a
//  scan carrying the needed paper type is saved here. A hold never blocks a decree request (the top-up check only WARNS, see topup_gate.py).
//
// Needs: axios, shared getHeaders(), edge function `patient-file`, modules/document-review.js
//        (pdf.js + pdf-lib are loaded lazily from cdnjs, same as smc-submissions.js).
//
// USAGE
//   PatientFiles.open({ nationalId: '2780...' });                // modal, from any button in any module
//   PatientFiles.open({ nationalId, hint: 'ID_CARD' });          // from the ID-card tab: pre-explains what to scan
//   PatientFiles.open({});                                        // modal with a national-id search box
// ============================================================================
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const EDGE = `${SUPABASE_URL}/functions/v1/patient-file`;
    const ID_CODES = ['ID_FRONT', 'ID_BACK', 'ID_FRONT_BACK'];
    const MAX_IMG_SIDE = 2000;      // px, ~A4 at 240 dpi - readable, small
    const JPEG_QUALITY = 0.8;
    const STATE_AR = {
        READY: ['جاهز', '#047857', '#ecfdf5'],
        NEEDS_REVIEW: ['مستخرج من SMC — يحتاج مراجعة', '#b45309', '#fffbeb'],
        NEEDS_SCAN: ['لا يوجد ملف — يحتاج مسح أوراق', '#b91c1c', '#fef2f2'],
        FETCHING: ['جارٍ الاستخراج من SMC…', '#1d4ed8', '#eff6ff'],
    };

    // ---------------------------------------------------------------- helpers
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const headers = () => (global.getHeaders ? global.getHeaders() : {});
    function toast(msg, type) {
        if (typeof global.showToast === 'function') return global.showToast(msg, type);
        if (typeof global.toast === 'function') return global.toast(msg, type);
        console.log(`[patient-files] ${msg}`);
    }
    async function call(action, body) {
        try {
            const r = await axios.post(EDGE, { action, ...body }, { headers: headers() });
            return r.data;
        } catch (e) {
            const m = e?.response?.data?.error || e.message || 'خطأ غير معروف';
            const err = new Error(m); err.status = e?.response?.status; throw err;
        }
    }
    // same cleaning as the edge function / r2_client._key_for: letters + digits (passport numbers contain letters)
    const cleanNid = (s) => String(s || '').replace(/[^a-zA-Z0-9]/g, '');

    // ------------------------------------------------ ID-card letters <-> patient file (ONE shared sync)
    // An ID-card administrative letter (decree_topup_overview.kind = ID_CARD) is resolved the moment a National-ID page is saved
    // in this module AFTER the letter's date. The old design waited for a nightly python job (or «فحص الآن» = a GitHub workflow) to
    // read patient_document_additions, so a card added here showed as «still waiting» in the top-up module and in «إرسال طلبات SMC»
    // for hours/days. Now:
    //   * saving a page labeled National ID here marks that patient's open ID-card letters fixed immediately (1 small query + 1 RPC per letter);
    //   * syncIdCards(items) does the same for cards that were ALREADY added earlier (the «مزامنة البطاقات» buttons of the other two modules).
    // Both only touch rows of the patients involved - no table scan - and use the same RPC the «تم تصحيح البطاقة» button uses.
    const OPEN_EXCL = 'SUBMITTED,RESOLVED,WAIT_FOR_EXPIRY,DISMISSED';
    const REST = `${SUPABASE_URL}/rest/v1`;
    async function restGet(path) { const r = await axios.get(`${REST}/${path}`, { headers: headers() }); return r.data || []; }
    async function markIdFixed(candId, note) {
        await axios.post(`${REST}/rpc/topup_mark_id_fixed`, { p_id: Number(candId), p_note: note || null }, { headers: { ...headers(), 'Content-Type': 'application/json' } });
    }
    const hasIdCode = (codes) => (Array.isArray(codes) ? codes : []).some((c) => ID_CODES.includes(c));

    /** just saved a National-ID page for `nid`: mark its open, unfixed ID-card letters fixed. Returns the number marked. */
    async function fixIdLettersForPatient(nid) {
        const n = cleanNid(nid); if (n.length < 6) return 0;
        const open = await restGet(`decree_topup_overview?select=id&national_id=eq.${n}&kind=eq.ID_CARD&id_fixed_at=is.null&status=not.in.(${OPEN_EXCL})`);
        let done = 0;
        for (const l of open) { try { await markIdFixed(l.id, 'أُضيفت بطاقة جديدة من «ملف المريض»'); done += 1; } catch (e) { console.warn('[patient-files] mark id fixed failed', l.id, e?.response?.data?.message || e.message); } }
        return done;
    }

    /** items: [{ id: <decree_topup candidate id>, national_id, letterDate: ISO|null }]. A letter is fixed when the patient has an addition
     *  carrying an ID_* paper type saved at/after the letter date. Returns { checked, fixed: [ids], notFound: [ids] }. */
    async function syncIdCards(items, onProgress) {
        const list = (items || []).filter((x) => x && x.id && cleanNid(x.national_id).length >= 6);
        const out = { checked: list.length, fixed: [], notFound: [] };
        if (!list.length) return out;
        const nids = [...new Set(list.map((x) => cleanNid(x.national_id)))];
        const byNid = new Map();                            // nid -> [{ id, at }] additions that carry an ID paper, newest first
        for (let i = 0; i < nids.length; i += 50) {
            const chunk = nids.slice(i, i + 50);
            const rows = await restGet(`patient_document_additions?select=id,national_id,added_at,doc_codes&national_id=in.(${chunk.join(',')})&order=added_at.desc&limit=2000`);
            rows.forEach((a) => { if (!hasIdCode(a.doc_codes)) return; const k = cleanNid(a.national_id); if (!byNid.has(k)) byNid.set(k, []); byNid.get(k).push({ id: String(a.id), at: Date.parse(a.added_at) }); });
        }
        // cards the user already rejected on a letter («البطاقة غير سارية») must not be accepted again - same rule as topup_live_checks.check_idcard
        const rejected = new Map();                         // candidate id -> Set of addition ids
        try {
            for (let i = 0; i < list.length; i += 100) {
                const rows = await restGet(`decree_topup_candidates?select=id,idcard_rejected_ids&id=in.(${list.slice(i, i + 100).map((x) => Number(x.id)).join(',')})`);
                rows.forEach((r) => rejected.set(Number(r.id), new Set((r.idcard_rejected_ids || []).map(String))));
            }
        } catch (e) { console.warn('[patient-files] rejected ids not loaded', e?.message || e); }
        let n = 0;
        for (const x of list) {
            n += 1; if (onProgress) onProgress(n, list.length);
            // the letter counts from the START of its day (the nightly job compares dates, not times)
            const letterMs = x.letterDate ? Date.parse(String(x.letterDate).slice(0, 10)) : NaN;
            const rej = rejected.get(Number(x.id)) || new Set();
            const hit = (byNid.get(cleanNid(x.national_id)) || []).find((a) => !rej.has(a.id) && (!Number.isFinite(letterMs) || a.at >= letterMs));
            if (hit) {
                try { await markIdFixed(x.id, `مزامنة: بطاقة محفوظة في ملف المريض بتاريخ ${new Date(hit.at).toISOString().slice(0, 10)}`); out.fixed.push(x.id); }
                catch (e) { console.warn('[patient-files] sync mark failed', x.id, e?.response?.data?.message || e.message); out.notFound.push(x.id); }
            } else out.notFound.push(x.id);
        }
        return out;
    }
    /** tell the other modules (they listen, no DB work) that a patient's file changed */
    function announceSaved(nid, codes, extra) {
        try { global.dispatchEvent(new CustomEvent('patientfile:saved', { detail: { nationalId: nid, codes: codes || [], idCard: hasIdCode(codes), ...(extra || {}) } })); } catch (_) { /* */ }
    }

    function loadScript(src) {
        return new Promise((res, rej) => {
            const s = document.createElement('script'); s.src = src; s.onload = res;
            s.onerror = () => rej(new Error(`تعذر تحميل ${src}`)); document.head.appendChild(s);
        });
    }
    let depsP = null;
    function ensureDeps() {
        if (depsP) return depsP;
        depsP = (async () => {
            if (typeof global.pdfjsLib === 'undefined') {
                global.pdfjsLib = await import('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.min.mjs');
                global.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.worker.min.mjs';
            }
            if (typeof global.PDFLib === 'undefined') await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js');
            if (typeof global.DocumentReview === 'undefined') await loadScript('modules/document-review.js');
        })().catch((e) => { depsP = null; throw e; });
        return depsP;
    }

    // ------------------------------------------------- PDF building / merging
    /** images + PDFs (in the order given) -> one PDF (Uint8Array). Images are downscaled + JPEG-compressed. */
    async function buildScanPdf(files, onProgress) {
        const { PDFDocument } = global.PDFLib;
        const out = await PDFDocument.create();
        let n = 0;
        for (const f of files) {
            n += 1; if (onProgress) onProgress(n, files.length);
            const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
            if (isPdf) {
                const src = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true });
                (await out.copyPages(src, src.getPageIndices())).forEach((p) => out.addPage(p));
                continue;
            }
            const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
            const k = Math.min(1, MAX_IMG_SIDE / Math.max(bmp.width, bmp.height));
            const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
            const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
            const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0, w, h);
            bmp.close && bmp.close();
            const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', JPEG_QUALITY));
            const img = await out.embedJpg(await blob.arrayBuffer());
            const landscape = w > h;
            const pw = landscape ? 842 : 595, ph = landscape ? 595 : 842;       // A4
            const s = Math.min(pw / img.width, ph / img.height);
            const page = out.addPage([pw, ph]);
            page.drawImage(img, { x: (pw - img.width * s) / 2, y: (ph - img.height * s) / 2, width: img.width * s, height: img.height * s });
        }
        return out.save();
    }

    /** DOCTYPE labels stamped on pages by the reviewer ([[DOCTYPE:CODE]]) -> { codesByPage: string[][] } */
    async function readStamps(bytes) {
        const doc = await global.pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
        const codesByPage = [];
        for (let i = 1; i <= doc.numPages; i++) {
            const tc = await (await doc.getPage(i)).getTextContent();
            const text = tc.items.map((x) => x.str).join(' ');
            codesByPage.push([...text.matchAll(/\[\[DOCTYPE:([A-Z0-9_]+)\]\]/g)].map((m) => m[1]));
        }
        doc.destroy && doc.destroy();
        return codesByPage;
    }

    /** new pages FIRST, then the existing file. dropPages = 0-based indexes of the existing file to leave out. */
    async function mergeOnTop(newBytes, existingBytes, dropPages) {
        const { PDFDocument } = global.PDFLib;
        const out = await PDFDocument.create();
        const nw = await PDFDocument.load(newBytes);
        (await out.copyPages(nw, nw.getPageIndices())).forEach((p) => out.addPage(p));
        let kept = 0;
        if (existingBytes) {
            const ex = await PDFDocument.load(existingBytes, { ignoreEncryption: true });
            const drop = new Set(dropPages || []);
            const idx = ex.getPageIndices().filter((i) => !drop.has(i));
            (await out.copyPages(ex, idx)).forEach((p) => out.addPage(p));
            kept = idx.length;
        }
        const bytes = await out.save();
        return { bytes, pages: nw.getPageCount() + kept, added: nw.getPageCount(), removed: (dropPages || []).length };
    }

    // ------------------------------------------------------- R2 transfer
    async function download(url) {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`تعذر تنزيل الملف (HTTP ${r.status}).`);
        return new Uint8Array(await r.arrayBuffer());
    }
    /** begin -> PUT to staging -> confirm (server verifies, backs up old file, swaps atomically, clears holds). */
    async function commit(nid, bytes, meta, setStatus) {
        setStatus('جارِ تجهيز الحفظ…');
        const b = await call('begin_commit', { national_id: nid, expected_etag: meta.expectedEtag || null });
        setStatus(`جارِ رفع الملف (${(bytes.length / 1048576).toFixed(1)} MB)…`);
        const put = await fetch(b.put_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: new Blob([bytes], { type: 'application/pdf' }) });
        if (!put.ok) throw new Error(`فشل الرفع إلى R2 (HTTP ${put.status}).`);
        setStatus('جارِ التحقق والحفظ…');
        return call('confirm_commit', {
            national_id: nid, token: b.token, expected_etag: meta.expectedEtag || null, kind: meta.kind, pages: meta.pages,
            pages_added: meta.added, pages_removed: meta.removed, doc_codes: meta.codes || [], note: meta.note || null, from_pending: !!meta.fromPending,
        });
    }

    /** scans merged on top of the SMC extract -> replaces pending/<nid>.pdf (unlabeled; nothing uses it until it is reviewed) */
    async function putPending(nid, bytes, setStatus) {
        setStatus('جارِ تجهيز الحفظ…');
        const b = await call('begin_commit', { national_id: nid, expected_etag: null });
        setStatus(`جارِ رفع الملف المدمج (${(bytes.length / 1048576).toFixed(1)} MB)…`);
        const put = await fetch(b.put_url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: new Blob([bytes], { type: 'application/pdf' }) });
        if (!put.ok) throw new Error(`فشل الرفع إلى R2 (HTTP ${put.status}).`);
        return call('confirm_pending', { national_id: nid, token: b.token });
    }

    // ------------------------------------------------------- reviewer wrapper
    /** Opens document-review.js over `reviewUrl`; resolves with {bytes} (labeled, cleaned) or null if closed. */
    function reviewPdf(reviewUrl, nid, title) {
        return new Promise((resolve) => {
            const ov = document.createElement('div');
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.65);z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px;';
            ov.innerHTML = `<div style="width:96vw;height:92vh;max-width:1600px;background:#fff;border-radius:14px;position:relative;display:flex;flex-direction:column;padding:14px;">
                <button data-x style="position:absolute;top:10px;left:10px;z-index:1;" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200">✕</button>
                <div style="font-weight:700;margin:0 0 8px 40px;">${esc(title)}</div>
                <div data-mount style="flex:1;min-height:0;"></div></div>`;
            document.body.appendChild(ov);
            let inst = null, done = false;
            const close = (v) => { if (done) return; done = true; try { inst && inst.destroy(); } catch (_) { /* */ } ov.remove(); resolve(v); };
            ov.querySelector('[data-x]').onclick = () => { if (confirm('إغلاق المراجعة بدون حفظ؟ سيضيع تصنيفك لهذه الصفحات.')) close(null); };
            inst = global.DocumentReview.mount(ov.querySelector('[data-mount]'), {
                caseId: 0, reviewUrl, nationalId: nid, deferUpload: true,
                onFinished: async ({ pdfBytes }) => close({ bytes: new Uint8Array(await pdfBytes.arrayBuffer()) }),
            });
        });
    }

    // ------------------------------------------------------------------ UI
    function mount(container, opts = {}) {
        const S = { nid: cleanNid(opts.nationalId), info: null, files: [], busy: false, hint: opts.hint || null, poll: null };
        container.innerHTML = '';
        const root = document.createElement('div');
        root.dir = 'rtl'; root.style.cssText = 'font-family:inherit;color:#1e293b;';
        container.appendChild(root);

        const setBusy = (b, msg) => { S.busy = b; const el = root.querySelector('[data-status]'); if (el) el.textContent = msg || ''; root.querySelectorAll('button[data-act]').forEach((x) => { x.disabled = b; x.style.opacity = b ? .55 : 1; }); };
        const status = (m) => { const el = root.querySelector('[data-status]'); if (el) el.textContent = m || ''; };

        async function load() {
            if (S.nid.length < 6) { render(); return; }
            try { S.info = await call('status', { national_id: S.nid }); }
            catch (e) { S.info = null; toast(e.message, 'error'); }
            render();
            clearInterval(S.poll);
            if (S.info?.state === 'FETCHING') S.poll = setInterval(async () => { if (!root.isConnected) return clearInterval(S.poll); if (document.hidden) return; try { S.info = await call('status', { national_id: S.nid }); if (S.info.state !== 'FETCHING') { clearInterval(S.poll); render(); } } catch (_) { /* */ } }, 20000);
        }

        function render() {
            const i = S.info;
            const st = i ? STATE_AR[i.state] : null;
            const btn = (act, label, cls = 'bg-indigo-600 text-white hover:bg-indigo-700') => `<button data-act="${act}" class="px-3 py-2 rounded-lg text-sm ${cls}" style="margin:3px;">${label}</button>`;
            const hintBox = S.hint === 'ID_CARD'
                ? `<div style="padding:10px 12px;border-radius:10px;background:#fffbeb;border:1px solid #fcd34d;color:#92400e;margin-bottom:10px;font-size:13px;">خطاب البطاقة: امسح بطاقة الرقم القومي <b>السارية (وجه وظهر)</b> وأضفها هنا، وصنّف الصفحتين «National ID» في المراجعة. سينتقل الطلب تلقائياً لتبويب «جاهز لإعادة الطلب».</div>` : '';
            let body = '';
            if (i) {
                body += `<div style="padding:12px;border-radius:10px;background:${st[2]};border:1px solid ${st[1]}33;margin-bottom:10px;">
                    <div style="font-weight:700;color:${st[1]};">${st[0]}</div>
                    <div style="font-size:13px;color:#475569;margin-top:4px;">${esc(i.patient_name || '')} ${i.patient_name ? '—' : ''} ${esc(i.national_id)}</div>
                    ${i.current ? `<div style="font-size:12px;color:#64748b;margin-top:4px;">${i.row?.pages ? i.row.pages + ' صفحة — ' : ''}${(i.current.size / 1048576).toFixed(1)} MB — آخر تعديل ${esc((i.row?.updated_at || i.current.at || '').slice(0, 16).replace('T', ' '))}${i.row?.version ? ' (نسخة ' + i.row.version + ')' : ''}</div>` : ''}
                    ${i.last_fetch && i.last_fetch.status !== 'DONE' && i.state !== 'READY' ? `<div style="font-size:12px;color:#92400e;margin-top:4px;">آخر استخراج من SMC: ${esc(i.last_fetch.message || i.last_fetch.status)}</div>` : ''}
                </div>`;
                if ((i.holds || []).length) {
                    body += `<div style="padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;margin-bottom:10px;font-size:13px;">
                        <b style="color:#b91c1c;">تنبيه: خطاب إداري ينتظر أوراقاً جديدة (لا يمنع إرسال أي طلب قرار):</b>
                        ${i.holds.map((h) => `<div style="margin-top:6px;">• ${esc(h.reason)} <span style="color:#64748b;">(المطلوب: ${esc((h.needed_codes || []).join('، ') || 'أي إضافة')})</span>
                            <button data-act="hold-clear" data-id="${h.id}" style="font-size:11px;color:#64748b;text-decoration:underline;margin-right:6px;">إزالة التنبيه</button></div>`).join('')}
                    </div>`;
                }
                // actions by state
                let acts = '';
                if (i.state === 'READY') acts += btn('add', '＋ إضافة أوراق جديده لملف المريض') + btn('view', 'عرض الملف الحالي', 'bg-slate-100 text-slate-700 hover:bg-slate-200');
                if (i.state === 'NEEDS_REVIEW') acts += ((i.waiting_cases || []).length ? `<div style="padding:8px 10px;border-radius:9px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;font-size:13px;margin:3px;">ملف SMC هذا بانتظار اعتماد ${i.waiting_cases.length} طلب قرار — يُراجع ويُعتمد من «إرسال طلبات SMC» (يمكنك إضافة أوراقك فوقه من هنا قبل ذلك).</div>` : btn('review-pending', '🔍 مراجعة ملف SMC وحفظه (بدون إضافة)')) + btn('view-pending', 'معاينة ملف SMC', 'bg-slate-100 text-slate-700 hover:bg-slate-200') + `<div style="font-size:12px;color:#64748b;margin:4px 3px;">لإضافة أوراقك فوق ملف SMC: اسحب ملفاتك في المربع أدناه ثم «متابعة» — يُدمجان في ملف واحد ثم يُراجعان.</div>`;
                if (i.state === 'NEEDS_SCAN') acts += btn('fetch', '⬇ استخراج الملف من SMC ثم إضافة أوراقي فوقه')
                    + (i.can_start_blank
                        ? btn('add', 'ابدأ الملف من الأوراق الجديده وحدها', 'bg-emerald-600 text-white hover:bg-emerald-700')
                        : `<div style="font-size:12px;color:#92400e;margin:4px 3px;">لا يمكن بدء الملف من الأوراق وحدها قبل البحث عنه في SMC. اضغط «استخراج الملف من SMC» — إن لم يكن للمريض ملف هناك سيُتاح لك البدء من أوراقك.</div>`);
                if (i.state === 'FETCHING') acts += `<span style="font-size:13px;color:#1d4ed8;">يتم الاستخراج من SMC الآن — يمكنك تجهيز ملفاتك في المربع أدناه، وعند انتهاء الاستخراج اضغط «متابعة» فتُوضع أوراقك أعلى ملف SMC.</span>`;
                if (i.state === 'READY') acts += btn('versions', 'النسخ السابقة', 'bg-slate-100 text-slate-700 hover:bg-slate-200');
                body += `<div>${acts}</div>`;
                // scan intake (when adding)
                {
                    body += `<div data-drop style="margin-top:10px;border:2px dashed #94a3b8;border-radius:12px;padding:16px;text-align:center;background:#f8fafc;">
                        <div style="font-weight:600;">اسحب ملفات الماسح هنا (PDF أو صور) — أو</div>
                        <div style="margin-top:8px;">
                            <label class="px-3 py-2 rounded-lg text-sm bg-white border border-slate-300 hover:bg-slate-50" style="cursor:pointer;display:inline-block;margin:3px;">اختيار ملفات<input data-file type="file" multiple accept="application/pdf,image/*" style="display:none;"></label>
                            <label class="px-3 py-2 rounded-lg text-sm bg-white border border-slate-300 hover:bg-slate-50" style="cursor:pointer;display:inline-block;margin:3px;">📷 تصوير بالهاتف<input data-cam type="file" accept="image/*" capture="environment" style="display:none;"></label>
                        </div>
                        <div style="font-size:12px;color:#64748b;margin-top:8px;">على جهازك: افتح برنامج الماسح (HP Smart أو Windows Scan) ← امسح ← احفظ PDF أو JPG في مجلد ثابت (مثل «المستندات\\Scanned Documents»). ثم اضغط «اختيار ملفات» وافتح نفس المجلد، أو اسحب الملفات هنا. الصفحات تُضاف بالترتيب الظاهر أدناه.</div>
                        <div data-files style="margin-top:10px;text-align:right;"></div>
                    </div>`;
                }
                body += `<div data-versions></div>`;
            }
            root.innerHTML = `${hintBox}
                <div style="display:flex;gap:8px;margin-bottom:10px;">
                    <input data-nid placeholder="الرقم القومي / رقم الجواز" value="${esc(S.nid)}" style="flex:1;padding:9px 11px;border:1px solid #cbd5e1;border-radius:9px;font-size:14px;direction:ltr;text-align:right;">
                    <button data-act="search" class="px-4 py-2 rounded-lg text-sm bg-slate-800 text-white hover:bg-slate-900">بحث</button>
                </div>
                ${body}
                <div data-status style="margin-top:10px;font-size:13px;color:#475569;min-height:18px;"></div>`;
            renderFiles();
        }

        function renderFiles() {
            const box = root.querySelector('[data-files]'); if (!box) return;
            if (!S.files.length) { box.innerHTML = ''; return; }
            box.innerHTML = S.files.map((f, k) => `<div style="display:flex;align-items:center;gap:6px;padding:4px 0;border-bottom:1px solid #e2e8f0;font-size:13px;">
                <span style="width:22px;color:#64748b;">${k + 1}</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(f.name)}</span>
                <span style="color:#94a3b8;">${(f.size / 1024).toFixed(0)} KB</span>
                <button data-act="up" data-k="${k}" title="أعلى">▲</button><button data-act="down" data-k="${k}" title="أسفل">▼</button><button data-act="rm" data-k="${k}" title="حذف" style="color:#b91c1c;">✕</button></div>`).join('')
                + (S.info && S.info.state === 'FETCHING' ? `<div style="margin-top:10px;font-size:12px;color:#1d4ed8;">بانتظار انتهاء استخراج SMC — ملفاتك محفوظة في هذه الصفحة (لا تغلقها).</div>` : `<div style="margin-top:10px;text-align:center;"><button data-act="process" class="px-4 py-2 rounded-lg text-sm bg-emerald-600 text-white hover:bg-emerald-700">متابعة: تصنيف الصفحات وحفظها (${S.files.length} ملف)</button></div>`);
        }

        function addFiles(list) {
            const ok = [...list].filter((f) => f.type === 'application/pdf' || /^image\//.test(f.type) || /\.(pdf|jpe?g|png|webp)$/i.test(f.name));
            if (ok.length < list.length) toast('تم تجاهل ملفات ليست PDF أو صوراً.', 'warning');
            S.files.push(...ok); renderFiles();
        }

        // ---- main flows
        async function processScans() {
            const i = S.info;
            if (i.state === 'NEEDS_SCAN' && !i.can_start_blank) { toast('استخرج ملف المريض من SMC أولاً — لا يُبدأ الملف من الأوراق وحدها قبل ذلك.', 'warning'); return; }
            if (i.state === 'NEEDS_SCAN' && !confirm('لا يوجد ملف للمريض. سيُحفظ ملفه من هذه الأوراق الجديده وحدها (بدون ملف SMC).\nإن كان له ملف على SMC فالأفضل «استخراج الملف من SMC» أولاً لتُضاف أوراقك فوقه.\nمتابعة بالأوراق وحدها؟')) return;
            setBusy(true, 'جارِ تحويل الملفات إلى PDF…');
            try {
                await ensureDeps();
                const scanBytes = await buildScanPdf(S.files, (n, t) => status(`جارِ تحويل الملف ${n} من ${t}…`));
                if (i.state === 'NEEDS_REVIEW') {
                    // SMC file already extracted: scans go on top and the merged file REPLACES pending/<nid>.pdf.
                    // The review itself then happens in the place that already owns it, so no decree request is orphaned.
                    const g = await call('get_url', { national_id: S.nid, which: 'pending' });
                    status('جارِ تنزيل ملف SMC…');
                    const smc = await download(g.url);
                    const mm = await mergeOnTop(scanBytes, smc, []);
                    const pr = await putPending(S.nid, mm.bytes, status);
                    S.files = [];
                    toast(`أُضيفت ${mm.added} صفحة أعلى ملف SMC.`, 'success');
                    await load();
                    if ((pr.waiting_cases || []).length) {
                        status('تمت الإضافة. ملف SMC بانتظار اعتماد طلبات قرار: افتح «إرسال طلبات SMC» وأنهِ مراجعته هناك — ستجد أوراقك في أعلاه.');
                    } else {
                        setBusy(false);
                        await reviewPending();
                    }
                    return;
                }
                const scanUrl = URL.createObjectURL(new Blob([scanBytes], { type: 'application/pdf' }));
                setBusy(false);
                const rv = await reviewPdf(scanUrl, S.nid, i.state === 'READY' ? 'صنّف الأوراق الجديدة — ستُضاف أعلى ملف المريض' : 'صنّف أوراق المريض — ستكوّن ملفه الأول');
                URL.revokeObjectURL(scanUrl);
                if (!rv) { status('أُغلقت المراجعة — لم يُحفظ شيء.'); return; }
                setBusy(true, 'جارِ قراءة التصنيف…');
                const stamps = await readStamps(rv.bytes);
                const pagesNew = stamps.length;
                if (!pagesNew) { status('حذفت كل الصفحات — لم يُحفظ شيء.'); setBusy(false); return; }
                const codes = [...new Set(stamps.flat())];
                let existing = null, drop = [], expectedEtag = null;
                if (i.state === 'READY') {
                    const g = await call('get_url', { national_id: S.nid, which: 'current' });
                    expectedEtag = g.etag;
                    status('جارِ تنزيل ملف المريض الحالي…');
                    existing = await download(g.url);
                    if (codes.some((c) => ID_CODES.includes(c))) {
                        const ex = await readStamps(existing);
                        const idPages = ex.map((c, k) => (c.some((x) => ID_CODES.includes(x)) ? k : -1)).filter((k) => k >= 0);
                        if (idPages.length && confirm(`أضفت بطاقة رقم قومي جديدة، وفي الملف الحالي ${idPages.length} صفحة بطاقة قديمة.\nحذف البطاقة القديمة واستبدالها بالجديدة؟\n(موافق = استبدال، إلغاء = إبقاء القديمة أيضاً)`)) drop = idPages;
                    }
                }
                status('جارِ دمج الصفحات الجديدة أعلى الملف…');
                const m = existing ? await mergeOnTop(rv.bytes, existing, drop) : { bytes: rv.bytes, pages: pagesNew, added: pagesNew, removed: 0 };
                const res = await commit(S.nid, m.bytes, {
                    kind: existing ? (drop.length ? 'REPLACE' : 'ADD_TOP') : 'NEW', expectedEtag, pages: m.pages, added: m.added, removed: m.removed, codes,
                }, status);
                S.files = [];
                let idFixed = 0;
                if (hasIdCode(codes)) { try { idFixed = await fixIdLettersForPatient(S.nid); } catch (e) { console.warn('[patient-files] id-letter sync failed', e?.message || e); } }
                toast(`تم الحفظ — أُضيفت ${m.added} صفحة${res.cleared_holds?.length ? ' ورُفع التنبيه' : ''}${idFixed ? ` — وتم تصحيح ${idFixed} خطاب بطاقة` : ''}.`, 'success');
                announceSaved(S.nid, codes, { idLettersFixed: idFixed });
                if (typeof opts.onSaved === 'function') opts.onSaved({ nationalId: S.nid, codes, result: res });
                await load();
                status(`تم الحفظ (نسخة ${res.version}). الملف الجديد سيُستخدم في أي طلب قرار قادم.`);
            } catch (e) {
                status('خطأ: ' + e.message); toast(e.message, 'error');
            } finally { setBusy(false); }
        }

        async function reviewPending() {
            setBusy(true, 'جارِ تحميل ملف SMC…');
            try {
                await ensureDeps();
                const g = await call('get_url', { national_id: S.nid, which: 'pending' });
                setBusy(false);
                const rv = await reviewPdf(g.url, S.nid, 'راجع وصنّف الملف المستخرج من SMC — لن يُستخدم في أي طلب قبل حفظه');
                if (!rv) { status('أُغلقت المراجعة — لم يُحفظ شيء.'); return; }
                setBusy(true, 'جارِ الحفظ…');
                const stamps = await readStamps(rv.bytes);
                if (!stamps.length) { status('حذفت كل الصفحات — لم يُحفظ شيء.'); setBusy(false); return; }
                const pendCodes = [...new Set(stamps.flat())];
                const res = await commit(S.nid, rv.bytes, { kind: 'NEW', expectedEtag: null, pages: stamps.length, added: stamps.length, removed: 0, codes: pendCodes, fromPending: true }, status);
                let idFixed2 = 0;
                if (hasIdCode(pendCodes)) { try { idFixed2 = await fixIdLettersForPatient(S.nid); } catch (e) { console.warn('[patient-files] id-letter sync failed', e?.message || e); } }
                toast(`تم اعتماد ملف المريض${idFixed2 ? ` — وتم تصحيح ${idFixed2} خطاب بطاقة` : ''}.`, 'success');
                announceSaved(S.nid, pendCodes, { idLettersFixed: idFixed2 });
                if (typeof opts.onSaved === 'function') opts.onSaved({ nationalId: S.nid, result: res });
                await load();
            } catch (e) { status('خطأ: ' + e.message); toast(e.message, 'error'); } finally { setBusy(false); }
        }

        async function openFile(which, key) {
            try { const g = await call('get_url', { national_id: S.nid, which, key }); window.open(g.url, '_blank', 'noopener'); }
            catch (e) { toast(e.message, 'error'); }
        }

        async function showVersions() {
            const box = root.querySelector('[data-versions]');
            try {
                const v = (await call('list_versions', { national_id: S.nid })).versions;
                box.innerHTML = `<div style="margin-top:10px;padding:10px;border:1px solid #e2e8f0;border-radius:10px;font-size:13px;"><b>النسخ السابقة</b>` +
                    (v.length ? v.map((x) => `<div style="display:flex;gap:8px;align-items:center;padding:4px 0;"><span style="flex:1;">${esc((x.at || '').slice(0, 16).replace('T', ' '))} — ${(x.size / 1048576).toFixed(1)} MB</span>
                        <button data-act="ver-view" data-key="${esc(x.key)}" class="px-2 py-1 rounded bg-slate-100">عرض</button>
                        <button data-act="ver-restore" data-key="${esc(x.key)}" class="px-2 py-1 rounded bg-amber-100 text-amber-900">استرجاع (مدير)</button></div>`).join('') : '<div style="color:#64748b;">لا توجد نسخ سابقة.</div>') + `</div>`;
            } catch (e) { toast(e.message, 'error'); }
        }

        root.addEventListener('click', async (ev) => {
            const el = ev.target.closest('[data-act]'); if (!el || S.busy) return;
            const a = el.dataset.act, k = Number(el.dataset.k);
            try {
                if (a === 'search') { S.nid = cleanNid(root.querySelector('[data-nid]').value); S.files = []; await load(); }
                else if (a === 'add') { root.querySelector('[data-drop]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); root.querySelector('[data-file]')?.click(); }
                else if (a === 'process') await processScans();
                else if (a === 'up' && k > 0) { [S.files[k - 1], S.files[k]] = [S.files[k], S.files[k - 1]]; renderFiles(); }
                else if (a === 'down' && k < S.files.length - 1) { [S.files[k + 1], S.files[k]] = [S.files[k], S.files[k + 1]]; renderFiles(); }
                else if (a === 'rm') { S.files.splice(k, 1); renderFiles(); }
                else if (a === 'review-pending') await reviewPending();
                else if (a === 'view') await openFile('current');
                else if (a === 'view-pending') await openFile('pending');
                else if (a === 'versions') await showVersions();
                else if (a === 'ver-view') await openFile('version', el.dataset.key);
                else if (a === 'ver-restore') {
                    if (!confirm('استرجاع هذه النسخة؟ ستُحفظ النسخة الحالية أولاً.')) return;
                    await call('restore', { national_id: S.nid, key: el.dataset.key }); toast('تم الاسترجاع.', 'success'); await load();
                }
                else if (a === 'fetch') { await call('request_fetch', { national_id: S.nid }); toast('بدأ الاستخراج من SMC — يستغرق بضع دقائق.', 'success'); await load(); }
                else if (a === 'hold-clear') {
                    if (!confirm('إزالة التنبيه بدون إضافة أوراق؟ الملف الحالي سيبقى كما هو.')) return;
                    await call('hold_clear', { hold_id: Number(el.dataset.id) }); await load();
                }
            } catch (e) { toast(e.message, 'error'); status(e.message); }
        });
        root.addEventListener('change', (ev) => {
            if (ev.target.matches('[data-file],[data-cam]')) { addFiles(ev.target.files); ev.target.value = ''; }
        });
        root.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.matches('[data-nid]')) root.querySelector('[data-act="search"]').click(); });
        ['dragover', 'drop'].forEach((t) => root.addEventListener(t, (ev) => {
            const z = ev.target.closest('[data-drop]'); if (!z) return;
            ev.preventDefault();
            if (t === 'drop') addFiles(ev.dataTransfer.files);
        }));

        load();
        return { reload: load, setNid(n) { S.nid = cleanNid(n); S.files = []; return load(); }, destroy() { clearInterval(S.poll); container.innerHTML = ''; } };
    }

    function open(opts = {}) {
        const ov = document.createElement('div');
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;';
        ov.innerHTML = `<div style="width:min(760px,96vw);max-height:92vh;overflow:auto;background:#fff;border-radius:14px;padding:18px;position:relative;">
            <button data-x style="position:absolute;top:10px;left:10px;" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200">✕</button>
            <h3 style="font-weight:800;font-size:17px;margin:0 0 12px 36px;">ملف المريض</h3><div data-m></div></div>`;
        document.body.appendChild(ov);
        const inst = mount(ov.querySelector('[data-m]'), opts);
        const close = () => { inst.destroy(); ov.remove(); };
        ov.querySelector('[data-x]').onclick = close;
        ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
        return { close, reload: inst.reload };
    }

    // ---------------------------------------------------- full page (sidebar «ملف المريض», wired in loader.js)
    let pageInst = null;
    function loadPatientFiles() {
        const sec = document.getElementById('patientFilesSection'); if (!sec) return;
        const pre = global._pfPrefill || null; global._pfPrefill = null;
        if (pageInst && sec.querySelector('[data-pfpage]')) { if (pre) pageInst.setNid(pre); return; }   // already open: no reload, no DB call
        sec.innerHTML = `<div data-pfpage class="bg-white rounded-xl shadow p-6" style="max-width:980px;margin:0 auto;">
            <h2 style="font-weight:800;font-size:20px;margin:0 0 4px;">ملف المريض</h2>
            <p style="font-size:13px;color:#64748b;margin:0 0 14px;">اكتب الرقم القومي ← أضف الأوراق الجديده ← صنّفها ← تُحفظ أعلى ملف المريض ويستخدمها أي طلب قرار قادم. لا شيء هنا يمنع إرسال أي طلب.</p>
            <div data-m></div></div>`;
        pageInst = mount(sec.querySelector('[data-m]'), { nationalId: pre || '' });
    }
    /** open the page for a patient from any other module (falls back to the modal if the router is missing) */
    function go(nationalId, hint) {
        if (global._rcmNavigate) { global._pfPrefill = cleanNid(nationalId); global._rcmNavigate('patientfiles'); }
        else open({ nationalId, hint });
    }
    global.loadPatientFiles = loadPatientFiles;
    global.patientFilesReady = true;
    global.PatientFiles = { open, go, mount, syncIdCards, fixIdLettersForPatient, _t: { mergeOnTop, readStamps, buildScanPdf } };
    console.log('✅ Patient files module loaded');
})(window);
