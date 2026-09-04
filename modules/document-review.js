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
//       onApproved: () => { /* refresh the list / call phase=finalize */ }
//   });
// ============================================================================

(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://gssqbqefjyxkegsfdnfd.supabase.co';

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
        const scale = Math.min(900 / baseViewport.width, 1100 / baseViewport.height);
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
        const st = new State(opts.reviewUrl, opts.caseId, opts.nationalId);

        container.innerHTML = `
            <div class="doc-review">
                <div class="doc-review-header">
                    <span class="doc-review-progress"></span>
                    <span class="doc-review-national-id">${opts.nationalId || ''}</span>
                </div>
                <canvas class="doc-review-canvas" style="max-width:100%;border:1px solid #ccc;"></canvas>
                <div class="doc-review-categories"></div>
                <div class="doc-review-controls">
                    <button data-act="prev">◀ السابق</button>
                    <button data-act="next">التالي ▶</button>
                    <button data-act="rotate-left">↺ تدوير</button>
                    <button data-act="rotate-right">↻ تدوير</button>
                    <button data-act="remove">حذف الصفحة</button>
                    <button data-act="other">نوع آخر…</button>
                    <button data-act="undo">تراجع</button>
                    <button data-act="finish" disabled>إنهاء ورفع للموافقة</button>
                </div>
                <div class="doc-review-status"></div>
            </div>`;

        const canvas = container.querySelector('.doc-review-canvas');
        const progressEl = container.querySelector('.doc-review-progress');
        const statusEl = container.querySelector('.doc-review-status');
        const catsEl = container.querySelector('.doc-review-categories');
        const finishBtn = container.querySelector('[data-act="finish"]');

        function setStatus(msg) { statusEl.textContent = msg; }

        CATEGORIES.forEach((cat) => {
            const btn = document.createElement('button');
            btn.className = 'doc-review-cat-btn';
            btn.dataset.code = cat.code;
            btn.title = `Shortcut: ${cat.key}`;
            btn.textContent = `${cat.label} (${cat.key})`;
            btn.addEventListener('click', () => applyDecision(cat.code));
            catsEl.appendChild(btn);
        });

        function refreshUI() {
            progressEl.textContent = `صفحة ${st.pos + 1} / ${st.numPages}  —  تم تحديد ${decidedCount(st)} / ${st.numPages}`;
            finishBtn.disabled = decidedCount(st) !== st.numPages;
            renderCurrentPage(canvas, st).catch((e) => setStatus(String(e)));
        }

        function applyDecision(code, note) {
            const prev = st.decisions[st.pos];
            st.lastDecisionStack.push({ pageIndex: st.pos, prevDecision: prev });
            st.decisions[st.pos] = decisionForCode(code, note);
            if (st.pos < st.numPages - 1) st.pos += 1;
            refreshUI();
        }

        container.addEventListener('click', (ev) => {
            const act = ev.target?.dataset?.act;
            if (!act) return;
            if (act === 'prev') { st.pos = Math.max(0, st.pos - 1); refreshUI(); }
            if (act === 'next') { st.pos = Math.min(st.numPages - 1, st.pos + 1); refreshUI(); }
            if (act === 'rotate-left') { st.rotations[st.pos] = ((st.rotations[st.pos] - 90) % 360 + 360) % 360; refreshUI(); }
            if (act === 'rotate-right') { st.rotations[st.pos] = (st.rotations[st.pos] + 90) % 360; refreshUI(); }
            if (act === 'remove') applyDecision(REMOVE_CODE);
            if (act === 'other') {
                const note = window.prompt('اكتب اسم نوع المستند:');
                if (note) applyDecision(OTHER_CODE, note);
            }
            if (act === 'undo') {
                const entry = st.lastDecisionStack.pop();
                if (entry) { st.decisions[entry.pageIndex] = entry.prevDecision; st.pos = entry.pageIndex; refreshUI(); }
            }
            if (act === 'finish') {
                finishBtn.disabled = true;
                uploadAndApprove(st, opts.onApproved, setStatus).catch((e) => {
                    setStatus('خطأ: ' + (e.message || e));
                    finishBtn.disabled = false;
                });
            }
        });

        document.addEventListener('keydown', function keyHandler(ev) {
            if (!container.isConnected) { document.removeEventListener('keydown', keyHandler); return; }
            const cat = CATEGORIES.find((c) => c.key === ev.key);
            if (cat) applyDecision(cat.code);
        });

        setStatus('جارِ تحميل المستند…');
        loadDocument(container, st)
            .then(refreshUI)
            .catch((e) => setStatus('تعذر تحميل المستند: ' + (e.message || e)));
    }

    global.DocumentReview = { mount };
})(window);
