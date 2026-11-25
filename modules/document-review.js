// modules/document-review.js
// ============================================================================
// In-app, single-document labeler — the browser-based equivalent of your
// local medical_pdf_labeler (app.py), scoped to exactly ONE freshly-
// extracted patient PDF at a time (no backlog/multi-PC features, those
// don't apply to a one-file-per-review session). Mirrors app.py's:
//   - CATEGORIES list, codes, labels, and keyboard shortcuts, verbatim
//   - the [[DOCTYPE:CODE]] stamp: same box size/position/font size/color,
//     drawn with real PDF text via pdf-lib (bottom-right corner, 170x26,
//     8px margin) -- query_example.py keeps working unchanged on the output
//   - REMOVE_CODE / OTHER_CODE semantics (drop page / custom label+note)
//   - per-page rotation correction, baked into the page's rotation
//     attribute (lossless), same as app.py's rotate_page()
//   - "Undo last decision" (single most-recent decision, not app.py's full
//     500-entry history stack -- a one-file session doesn't need that depth)
//
// NOT included here (doesn't apply to a single fresh-extraction review):
// Fast Review grid, Flagged tab, Autopilot / visual-similarity suggestions,
// multi-PC split/merge. All can be fast-followed later if useful.
//
// REQUIRES (load before this file, e.g. via CDN in your page's <head>):
//   <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.min.js"></script>
//   <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js"></script>
// (pdfjsLib and PDFLib become globals; set pdfjsLib.GlobalWorkerOptions.workerSrc
//  to the matching pdf.worker.min.js CDN URL once at app startup.)
//
// USAGE (from smc-submissions.js, once a row shows document_review_status
// === 'pending_review' and you have its pipeline_state.review_url):
//
//   DocumentReview.mount(containerEl, {
//       caseId: row.case_id,
//       reviewUrl: row.pipeline_state.review_url,
//       nationalId: row.patient_national_id,   // display only
//       reviewMode: row.pipeline_state.review_mode,   // optional, display only
//       onApproved: () => { /* refresh the list / call phase=finalize */ }
//   });
//
// reviewMode === 'delta' means the file being opened holds ONLY the patient's
// NEW archive pages (the patient's existing labeled file is not shown again).
// It only adds a banner saying so. Nothing else differs on the client: the
// document-review edge function decides where the labeled result is stored
// (delta/<id>.pdf instead of the permanent key) and finalize appends it to the
// labeled file, so uploads, batch mode and onApproved/onFinished behave the same.
//
// BATCH MODE (used by smc-submissions.js "review many, upload once"):
//
//   const instance = DocumentReview.mount(containerEl, {
//       caseId, reviewUrl, nationalId,
//       deferUpload: true,
//       onFinished: ({ pdfBytes }) => { /* pdfBytes is the final labeled +
//                       cleaned PDF as a Blob; nothing was uploaded */ }
//   });
//   instance.destroy();   // call before re-mounting into the SAME container
//
// With deferUpload the module never talks to R2 or the document-review edge
// function. The moment the LAST undecided page of the file gets a decision,
// it automatically builds the final PDF and hands it to onFinished (no
// button to press), so the caller can load the next file straight away and
// upload everything finished so far later. The finish button stays hidden and
// only appears if building the PDF fails, as a manual retry. Without deferUpload nothing changes
// (finish uploads + approves immediately and calls onApproved).
// ============================================================================

(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';

    // Verbatim from app.py's CATEGORIES.
    const CATEGORIES = [
        { code: 'PATHOLOGY_REPORT', label: 'Pathology Report', key: '1' },
        { code: 'MDT_FORM', label: 'MDT Form', key: '2' },
        { code: 'CT_SCAN', label: 'CT Scan', key: '3' },
        { code: 'IHC', label: 'Immunohistochemistry', key: '4' },
        { code: 'MAMMOGRAM', label: 'Mammogram', key: '5' },
        { code: 'PET_SCAN', label: 'PET Scan', key: '6' },
        { code: 'BONE_SCAN', label: 'Bone Scan', key: '7' },
        { code: 'SONOGRAPHY', label: 'Sonography', key: '8' },
        { code: 'ULTRASOUND', label: 'Ultrasound', key: '9' },
        { code: 'LAB_TEST', label: 'Lab Test', key: 'q' },
        { code: 'ID_FRONT', label: 'National ID – Front', key: 'w' },
        { code: 'ID_BACK', label: 'National ID – Back', key: 'e' },
        { code: 'ID_FRONT_BACK', label: 'National ID – Front & Back', key: 'r' },
        { code: 'ECHO', label: 'Echo', key: 't' },
        { code: 'MRI', label: 'M.R.I', key: 'y' },
        { code: 'IMMUNOLOGY', label: 'Immunology', key: 'u' },
        { code: 'NON_HIO_LETTER', label: 'Non-HIO Letter', key: 'i' },
        { code: 'NON_UHIA_LETTER', label: 'Non-UHIA Letter', key: 'o' },
        { code: 'BONE_MARROW_ASPIRATION', label: 'Bone Marrow Aspiration', key: 'p' },
        { code: 'FISH_ANALYSIS', label: 'FISH Analysis', key: 'a' },
        { code: 'BREAST_BIOPSY', label: 'Breast Biopsy', key: 's' },
    ];
    const REMOVE_CODE = '__REMOVE__';
    const OTHER_CODE = '__OTHER__';

    // Injected once, scoped under .doc-review so it can't leak into the
    // host page. FIXED BUG: this component previously shipped ZERO CSS —
    // every element rendered as an unstyled, stacked, default-browser-
    // button block regardless of how big a container it was given, which
    // is why it looked cramped/disordered no matter the modal size.
    let stylesInjected = false;
    function injectStyles() {
        if (stylesInjected || document.getElementById('doc-review-styles')) { stylesInjected = true; return; }
        const style = document.createElement('style');
        style.id = 'doc-review-styles';
        style.textContent = `
            .doc-review { display: flex; flex-direction: column; height: 100%; min-height: 0; font-family: inherit; direction: rtl; }
            .doc-review-header { display: flex; align-items: center; justify-content: space-between; padding: 4px 2px 10px; flex-shrink: 0; }
            .doc-review-progress { font-weight: 700; color: #1e293b; font-size: 15px; }
            .doc-review-national-id { color: #64748b; font-size: 13px; }
            .doc-review-body { display: flex; gap: 16px; flex: 1; min-height: 0; }
            .doc-review-viewer { flex: 1 1 68%; min-width: 0; display: flex; flex-direction: column; background: #f1f5f9; border-radius: 10px; padding: 10px; }
            .doc-review-canvas-wrap { flex: 1; min-height: 0; overflow: auto; display: flex; align-items: flex-start; justify-content: center; background: #e2e8f0; border-radius: 8px; }
            .doc-review-canvas { max-width: 100%; box-shadow: 0 1px 6px rgba(0,0,0,.25); background: #fff; }
            .doc-review-toolbar { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; flex-shrink: 0; }
            .doc-review-toolbar button { padding: 7px 12px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; font-size: 13px; }
            .doc-review-toolbar button:hover { background: #f8fafc; }
            .doc-review-sidebar { flex: 1 1 32%; min-width: 260px; max-width: 340px; display: flex; flex-direction: column; overflow-y: auto; padding-inline-start: 2px; }
            .doc-review-sidebar h4 { font-size: 12px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: .04em; margin: 14px 0 8px; }
            .doc-review-sidebar h4:first-child { margin-top: 0; }
            .doc-review-cats { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
            .doc-review-cat-btn { position: relative; text-align: right; padding: 10px 30px 10px 10px; border-radius: 9px; border: 1px solid #dbeafe; background: #f8fafc; cursor: pointer; font-size: 13px; color: #1e293b; line-height: 1.3; }
            .doc-review-cat-btn:hover { background: #eff6ff; border-color: #93c5fd; }
            .doc-review-cat-btn.active { background: #2563eb; border-color: #2563eb; color: #fff; }
            .doc-review-cat-key { position: absolute; top: 6px; left: 6px; background: rgba(100,116,139,.15); color: #475569; border-radius: 5px; font-size: 10px; padding: 1px 5px; min-width: 14px; text-align: center; }
            .doc-review-cat-btn.active .doc-review-cat-key { background: rgba(255,255,255,.25); color: #fff; }
            .doc-review-other { display: flex; gap: 6px; margin-top: 4px; }
            .doc-review-other input { flex: 1; padding: 7px 9px; border-radius: 8px; border: 1px solid #cbd5e1; font-size: 13px; }
            .doc-review-other button { padding: 7px 12px; border-radius: 8px; border: none; background: #475569; color: #fff; cursor: pointer; font-size: 13px; }
            .doc-review-remove-btn { width: 100%; padding: 10px; border-radius: 9px; border: 1px solid #fecaca; background: #fef2f2; color: #b91c1c; font-weight: 600; cursor: pointer; font-size: 13px; }
            .doc-review-remove-btn:hover { background: #fee2e2; }
            .doc-review-undo-btn { width: 100%; padding: 9px; border-radius: 9px; border: 1px solid #e2e8f0; background: #fff; color: #475569; cursor: pointer; font-size: 13px; margin-top: 8px; }
            .doc-review-finish-btn { width: 100%; padding: 12px; border-radius: 9px; border: none; background: #059669; color: #fff; font-weight: 700; cursor: pointer; font-size: 14px; margin-top: 14px; }
            .doc-review-finish-btn:disabled { background: #94a3b8; cursor: not-allowed; }
            .doc-review-status { flex-shrink: 0; margin-top: 10px; font-size: 13px; color: #475569; min-height: 18px; }
            .doc-review-delta-banner { flex-shrink: 0; margin: 0 0 10px; padding: 8px 12px; border-radius: 8px; background: #fffbeb; border: 1px solid #fcd34d; color: #92400e; font-size: 13px; font-weight: 600; }
        `;
        document.head.appendChild(style);
        stylesInjected = true;
    }

    function getHeaders() {
        return global.getHeaders ? global.getHeaders() : {};
    }

    function decisionForCode(code, note) {
        if (code === REMOVE_CODE) return { code: REMOVE_CODE, label: 'REMOVED', remove: true };
        if (code === OTHER_CODE) {
            const customLabel = (note || '').trim() || 'Other';
            const safeCode = 'OTHER_' + customLabel.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 40);
            return { code: safeCode, label: customLabel, remove: false };
        }
        const cat = CATEGORIES.find((c) => c.code === code);
        if (cat) {
            const d = { code: cat.code, label: cat.label, remove: false };
            if (note) d.note = note;
            return d;
        }
        return { code, label: code, remove: false };
    }

    /** Draws the same stamp app.py's stamp_page() draws: two faint-gray
     * lines (label(+note), then [[DOCTYPE:code]]) in a 170x26 box, 8px
     * margin from the bottom-right corner. */
    async function stampPage(pdfDoc, page, decision, helveticaFont) {
        const { rgb } = global.PDFLib;
        const tagLine = `[[DOCTYPE:${decision.code}]]`;
        const humanLine = decision.note ? `${decision.label} (${decision.note})` : decision.label;

        const { width, height } = page.getSize();
        const boxW = 170, boxH = 26, margin = 8;
        const x0 = width - boxW - margin;
        const y0 = margin; // pdf-lib origin is bottom-left, same corner app.py targets

        const faintGray = rgb(0.75, 0.75, 0.75);
        page.drawText(humanLine, { x: x0 + 4, y: y0 + boxH - 10, size: 5.5, font: helveticaFont, color: faintGray });
        page.drawText(tagLine, { x: x0 + 4, y: y0 + boxH - 20, size: 5.5, font: helveticaFont, color: faintGray });
    }

    function State(reviewUrl, caseId, nationalId) {
        this.reviewUrl = reviewUrl;
        this.caseId = caseId;
        this.nationalId = nationalId;
        this.pdfjsDoc = null;   // pdf.js document, for rendering thumbnails/pages
        this.sourceBytes = null; // raw PDF bytes, kept for the final pdf-lib build
        this.numPages = 0;
        this.pos = 0;           // current page index (0-based)
        this.decisions = [];    // one slot per page, null until decided
        this.rotations = [];    // one slot per page, cumulative degrees (0/90/180/270)
        this.lastDecisionStack = []; // [{pageIndex, prevDecision}], for Undo
    }

    async function loadDocument(container, st) {
        const resp = await fetch(st.reviewUrl);
        if (!resp.ok) throw new Error(`Could not download the pending document (HTTP ${resp.status}).`);
        const buf = await resp.arrayBuffer();
        st.sourceBytes = buf.slice(0); // pdf.js detaches/transfers its copy, keep our own

        st.pdfjsDoc = await pdfjsLib.getDocument({ data: buf }).promise;
        st.numPages = st.pdfjsDoc.numPages;
        st.decisions = new Array(st.numPages).fill(null);
        st.rotations = new Array(st.numPages).fill(0);
    }

    async function renderCurrentPage(canvas, st) {
        const page = await st.pdfjsDoc.getPage(st.pos + 1); // pdf.js is 1-indexed
        const baseViewport = page.getViewport({ scale: 1, rotation: st.rotations[st.pos] });
        // FIXED: previously capped at a fixed 900x1100 target regardless of
        // the actual container size — pages rendered small even inside a
        // large modal, which made already-blurry scans unreadable for
        // labeling. Now sizes to the wrapper's real available space (which
        // itself is now sized to the modal, not a fixed small box).
        const wrap = canvas.parentElement;
        const maxW = Math.max(320, (wrap?.clientWidth || 900) - 24);
        const maxH = Math.max(400, (wrap?.clientHeight || 1100) - 24);
        const scale = Math.min(maxW / baseViewport.width, maxH / baseViewport.height, 3);
        const viewport = page.getViewport({ scale, rotation: st.rotations[st.pos] });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;
    }

    function decidedCount(st) {
        return st.decisions.filter((d) => d !== null).length;
    }

    /** Builds the final cleaned PDF (drop removed pages, bake rotation,
     * stamp kept pages) exactly like app.py's try_finalize_file(), and
     * returns it as a Blob ready to PUT to R2. */
    async function buildFinalPdf(st) {
        const { PDFDocument, StandardFonts } = global.PDFLib;
        const srcDoc = await PDFDocument.load(st.sourceBytes);
        const outDoc = await PDFDocument.create();
        const helvetica = await outDoc.embedFont(StandardFonts.Helvetica);

        const keepIndices = [];
        for (let i = 0; i < st.numPages; i++) {
            if (!st.decisions[i].remove) keepIndices.push(i);
        }
        const copiedPages = await outDoc.copyPages(srcDoc, keepIndices);
        for (let n = 0; n < keepIndices.length; n++) {
            const srcIndex = keepIndices[n];
            const page = copiedPages[n];
            const rotation = st.rotations[srcIndex] || 0;
            if (rotation) page.setRotation(global.PDFLib.degrees((page.getRotation().angle + rotation) % 360));
            outDoc.addPage(page);
            await stampPage(outDoc, page, st.decisions[srcIndex], helvetica);
        }
        const bytes = await outDoc.save();
        return new Blob([bytes], { type: 'application/pdf' });
    }

    async function uploadAndApprove(st, onApproved, setStatus) {
        setStatus('جارِ الحصول على رابط الرفع…');
        const presign = await axios.post(
            `${SUPABASE_URL}/functions/v1/document-review`,
            { action: 'get_put_url', case_id: st.caseId },
            { headers: getHeaders() },
        );
        const putUrl = presign.data.put_url;

        setStatus('جارِ بناء الملف النهائي…');
        const blob = await buildFinalPdf(st);

        setStatus('جارِ الرفع إلى Cloudflare R2…');
        const putResp = await fetch(putUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: blob });
        if (!putResp.ok) throw new Error(`فشل الرفع إلى R2 (HTTP ${putResp.status}).`);

        setStatus('جارِ تأكيد الموافقة…');
        await axios.post(
            `${SUPABASE_URL}/functions/v1/document-review`,
            { action: 'confirm_uploaded', case_id: st.caseId },
            { headers: getHeaders() },
        );

        setStatus('تمت الموافقة على المستند بنجاح.');
        if (onApproved) onApproved();
    }

    function mount(container, opts) {
        injectStyles();
        const st = new State(opts.reviewUrl, opts.caseId, opts.nationalId);

        container.innerHTML = `
            <div class="doc-review">
                ${opts.reviewMode === 'delta' ? '<div class="doc-review-delta-banner">أوراق جديدة فقط من أرشيف DMS — صنّف هذه الصفحات فقط؛ سيتم إضافتها تلقائيًا إلى ملف المريض المصنّف سابقًا.</div>' : ''}
                <div class="doc-review-header">
                    <span class="doc-review-progress"></span>
                    <span class="doc-review-national-id">${opts.nationalId || ''}</span>
                </div>
                <div class="doc-review-body">
                    <div class="doc-review-viewer">
                        <div class="doc-review-canvas-wrap"><canvas class="doc-review-canvas"></canvas></div>
                        <div class="doc-review-toolbar">
                            <button data-act="prev">◀ السابق</button>
                            <button data-act="next">التالي ▶</button>
                            <button data-act="rotate-left">↺ تدوير</button>
                            <button data-act="rotate-right">↻ تدوير</button>
                            <button data-act="undo">تراجع</button>
                        </div>
                    </div>
                    <div class="doc-review-sidebar">
                        <h4>نوع المستند</h4>
                        <div class="doc-review-categories doc-review-cats"></div>
                        <h4>نوع آخر / نادر</h4>
                        <div class="doc-review-other">
                            <input type="text" placeholder="اكتب اسم نوع المستند" data-role="other-input" />
                            <button data-act="other">إضافة</button>
                        </div>
                        <h4>&nbsp;</h4>
                        <button class="doc-review-remove-btn" data-act="remove">🗑️ حذف هذه الصفحة</button>
                        <button class="doc-review-undo-btn" data-act="undo">↩ تراجع عن آخر قرار</button>
                        <button class="doc-review-finish-btn" data-act="finish" disabled${opts.deferUpload ? ' style="display:none"' : ''}>${opts.deferUpload ? 'إعادة محاولة حفظ هذا الملف' : 'إنهاء ورفع للموافقة'}</button>
                    </div>
                </div>
                <div class="doc-review-status"></div>
            </div>`;

        const canvas = container.querySelector('.doc-review-canvas');
        const progressEl = container.querySelector('.doc-review-progress');
        const statusEl = container.querySelector('.doc-review-status');
        const catsEl = container.querySelector('.doc-review-categories');
        const finishBtn = container.querySelector('[data-act="finish"]');
        const otherInput = container.querySelector('[data-role="other-input"]');

        function setStatus(msg) { statusEl.textContent = msg; }

        CATEGORIES.forEach((cat) => {
            const btn = document.createElement('button');
            btn.className = 'doc-review-cat-btn';
            btn.dataset.code = cat.code;
            btn.title = `Shortcut: ${cat.key}`;
            btn.innerHTML = `${escapeForHtml(cat.label)}<span class="doc-review-cat-key">${escapeForHtml(cat.key)}</span>`;
            btn.addEventListener('click', () => applyDecision(cat.code));
            catsEl.appendChild(btn);
        });

        function escapeForHtml(v) {
            return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }

        let destroyed = false;

        function refreshUI() {
            if (destroyed) return;
            progressEl.textContent = `صفحة ${st.pos + 1} / ${st.numPages}  —  تم تحديد ${decidedCount(st)} / ${st.numPages}`;
            finishBtn.disabled = decidedCount(st) !== st.numPages;
            const current = st.decisions[st.pos];
            catsEl.querySelectorAll('.doc-review-cat-btn').forEach((btn) => {
                btn.classList.toggle('active', !!current && btn.dataset.code === current.code);
            });
            renderCurrentPage(canvas, st).catch((e) => setStatus(String(e)));
        }

        // Batch mode: build the final PDF and hand it back (nothing uploaded).
        let finishing = false;
        function finishDeferred() {
            if (finishing || destroyed) return;
            finishing = true;
            finishBtn.disabled = true;
            finishBtn.style.display = 'none';
            setStatus('جارِ حفظ الملف والانتقال للتالي…');
            buildFinalPdf(st).then((blob) => {
                if (destroyed) return;
                if (typeof opts.onFinished === 'function') opts.onFinished({ pdfBytes: blob });
            }).catch((e) => {
                if (destroyed) return;
                finishing = false;
                setStatus('خطأ في حفظ الملف: ' + (e.message || e));
                finishBtn.style.display = '';
                finishBtn.disabled = false;
            });
        }

        function applyDecision(code, note) {
            if (finishing) return; // file already complete and being handed off
            const prev = st.decisions[st.pos];
            st.lastDecisionStack.push({ pageIndex: st.pos, prevDecision: prev });
            st.decisions[st.pos] = decisionForCode(code, note);
            if (st.pos < st.numPages - 1) st.pos += 1;
            refreshUI();
            // Last undecided page just got its decision -> move on automatically.
            if (opts.deferUpload && decidedCount(st) === st.numPages) finishDeferred();
        }

        const onContainerClick = (ev) => {
            if (destroyed) return;
            const act = ev.target?.closest('[data-act]')?.dataset?.act;
            if (!act) return;
            if (finishing && act !== 'finish') return;
            if (act === 'prev') { st.pos = Math.max(0, st.pos - 1); refreshUI(); }
            if (act === 'next') { st.pos = Math.min(st.numPages - 1, st.pos + 1); refreshUI(); }
            if (act === 'rotate-left') { st.rotations[st.pos] = ((st.rotations[st.pos] - 90) % 360 + 360) % 360; refreshUI(); }
            if (act === 'rotate-right') { st.rotations[st.pos] = (st.rotations[st.pos] + 90) % 360; refreshUI(); }
            if (act === 'remove') applyDecision(REMOVE_CODE);
            if (act === 'other') {
                // FIXED: replaced window.prompt() (a jarring native dialog
                // that broke the modal's own visual context) with an
                // inline sidebar input, matching the local app's layout.
                const note = (otherInput.value || '').trim();
                if (note) { applyDecision(OTHER_CODE, note); otherInput.value = ''; }
            }
            if (act === 'undo') {
                const entry = st.lastDecisionStack.pop();
                if (entry) { st.decisions[entry.pageIndex] = entry.prevDecision; st.pos = entry.pageIndex; refreshUI(); }
            }
            if (act === 'finish') {
                finishBtn.disabled = true;
                if (opts.deferUpload) {
                    finishBtn.disabled = false; // finishDeferred() re-disables it
                    finishDeferred();
                } else {
                    uploadAndApprove(st, opts.onApproved, setStatus).catch((e) => {
                        setStatus('خطأ: ' + (e.message || e));
                        finishBtn.disabled = false;
                    });
                }
            }
        };
        container.addEventListener('click', onContainerClick);

        otherInput.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') container.querySelector('[data-act="other"]').click();
        });

        function keyHandler(ev) {
            if (destroyed || !container.isConnected) { document.removeEventListener('keydown', keyHandler); return; }
            if (document.activeElement === otherInput) return; // typing a custom label shouldn't trigger shortcuts
            const cat = CATEGORIES.find((c) => c.key === ev.key);
            if (cat) applyDecision(cat.code);
        }
        document.addEventListener('keydown', keyHandler);

        setStatus('جارِ تحميل المستند…');
        loadDocument(container, st)
            .then(refreshUI)
            .catch((e) => { if (!destroyed) setStatus('تعذر تحميل المستند: ' + (e.message || e)); });

        // Detaches every listener this mount added. Needed whenever the SAME
        // container is re-mounted (batch review reuses one container for
        // file after file): without it the previous file's click/keyboard
        // handlers would keep firing and double-apply every action.
        return {
            destroy() {
                if (destroyed) return;
                destroyed = true;
                container.removeEventListener('click', onContainerClick);
                document.removeEventListener('keydown', keyHandler);
                try { st.pdfjsDoc && st.pdfjsDoc.destroy && st.pdfjsDoc.destroy(); } catch (_) { /* ignore */ }
            },
        };
    }

    global.DocumentReview = { mount };
})(window);
