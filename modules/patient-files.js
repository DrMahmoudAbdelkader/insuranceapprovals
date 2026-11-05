// modules/patient-files.js  —  «ملف المريض»   (v2: new interface, lighter on the database)
// ============================================================================
// Staff scan new / renewed papers (national ID, reports, ...) with the scanner-printer they already have, drop the files
// here, review + label the pages with the SAME reviewer used for decree documents (document-review.js), and the pages are
// put at the TOP of the patient's PDF in Cloudflare R2 (<national_id>.pdf). Every later decree request uses that file.
//
//  Patient file states (derived from what really is in R2 by the `patient-file` edge function):
//    READY         a reviewed file exists            -> «إضافة أوراق جديده لملف المريض» puts new pages on top
//    NEEDS_REVIEW  extracted from SMC, not reviewed   -> scans are merged on top of the SMC extract, then reviewed + saved
//    NEEDS_SCAN    nothing anywhere                   -> extract from SMC first (or start from scans when SMC has none)
//    FETCHING      SMC extraction running
//  HOLDS are NOTES only (an ID-card letter can put the patient «بانتظار تحديث الملف»); they clear automatically when a scan
//  carrying the needed paper type is saved. A hold never blocks a decree request.
//
// v2 changes
//  * New interface: patient folder card, real 3-step flow, thumbnails of the pages about to be added, progress bar,
//    result summary, change history, recent patients (browser-local).
//  * Lock on the SMC extract: the file you reviewed is only saved if nobody put new scans on top of it meanwhile
//    (expected_pending_etag -> the edge function answers 409 instead of silently dropping their pages).
//  * Lighter on the database: status calls are cached 10 s per patient and de-duplicated while in flight, the
//    «extracting» poll backs off (15 s -> 30 s -> 60 s) and gives up after 20 min, nothing polls while the tab is hidden.
//  * Uploads to R2 retry once on a dropped connection (safe: they go to a staging key, never to the live file).
//
// Needs: axios, shared getHeaders(), edge function `patient-file`, modules/document-review.js
//        (pdf.js + pdf-lib are loaded lazily from cdnjs).
//
// USAGE (unchanged)
//   PatientFiles.open({ nationalId: '2780...' });                // modal, from any button in any module
//   PatientFiles.open({ nationalId, hint: 'ID_CARD' });          // from the ID-card tab: pre-explains what to scan
//   PatientFiles.open({});                                        // modal with a national-id search box
//   PatientFiles.go(nationalId, hint)                             // opens the sidebar page (loader.js route 'patientfiles')
// ============================================================================
(function (global) {
    'use strict';

    const SUPABASE_URL = 'https://rwvxhoubyztyeeyhamrn.supabase.co';
    const EDGE = `${SUPABASE_URL}/functions/v1/patient-file`;
    const ID_CODES = ['ID_FRONT', 'ID_BACK', 'ID_FRONT_BACK'];
    const MAX_IMG_SIDE = 2000;           // px, ~A4 at 240 dpi - readable, small
    const JPEG_QUALITY = 0.8;
    const BIG_FILE_BYTES = 80 * 1048576; // warn before merging a very large existing file in the browser
    const STATUS_TTL_MS = 10000;         // client-side cache of one patient's status
    const POLL_STEPS_MS = [15000, 30000, 60000];
    const POLL_MAX_MS = 20 * 60 * 1000;
    const RECENT_KEY = 'pf_recent_patients';

    const STATE = {
        READY: { label: 'جاهز', tone: 'ok' },
        NEEDS_REVIEW: { label: 'مستخرج من SMC — يحتاج مراجعة', tone: 'warn' },
        NEEDS_SCAN: { label: 'لا يوجد ملف', tone: 'bad' },
        FETCHING: { label: 'جارٍ الاستخراج من SMC', tone: 'info' },
    };
    // Arabic names for the labels the reviewer stamps (codes come from document-review.js CATEGORIES)
    const DOC_AR = {
        PATHOLOGY_REPORT: 'تقرير باثولوجي', MDT_FORM: 'نموذج MDT', CT_SCAN: 'أشعة مقطعية', IHC: 'صبغات مناعية', MAMMOGRAM: 'ماموجرام',
        PET_SCAN: 'PET', BONE_SCAN: 'مسح عظام', SONOGRAPHY: 'سونار', ULTRASOUND: 'موجات صوتية', LAB_TEST: 'تحاليل', ID_FRONT: 'بطاقة (وجه)',
        ID_BACK: 'بطاقة (ظهر)', ID_FRONT_BACK: 'بطاقة (وجه وظهر)', ECHO: 'إيكو', MRI: 'رنين مغناطيسي', IMMUNOLOGY: 'مناعة',
        NON_HIO_LETTER: 'خطاب غير تأمين صحي', NON_UHIA_LETTER: 'خطاب غير تأمين شامل', BONE_MARROW_ASPIRATION: 'شفط نخاع', FISH_ANALYSIS: 'FISH', BREAST_BIOPSY: 'خزعة ثدي',
    };
    const KIND_AR = { ADD_TOP: 'إضافة أوراق أعلى الملف', NEW: 'إنشاء الملف', REPLACE: 'إضافة مع استبدال البطاقة', SMC_APPROVED: 'اعتماد ملف SMC', RESTORE: 'استرجاع نسخة سابقة' };
    const SOURCE_AR = { SMC: 'SMC', SCAN: 'مسح ضوئي', LEGACY: 'أرشيف قديم', RESTORE: 'استرجاع' };

    // ---------------------------------------------------------------- helpers
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const headers = () => (global.getHeaders ? global.getHeaders() : {});
    const cleanNid = (s) => String(s || '').replace(/[^a-zA-Z0-9]/g, '');   // same cleaning as the edge function / r2_client._key_for
    const mb = (n) => (Number(n || 0) / 1048576).toFixed(1);
    const fmtDate = (iso) => {
        if (!iso) return '—';
        const d = new Date(iso);
        return isNaN(d) ? String(iso).slice(0, 16).replace('T', ' ') : d.toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
    };
    function toast(msg, type) {
        if (typeof global.showToast === 'function') return global.showToast(msg, type);
        if (typeof global.toast === 'function') return global.toast(msg, type);
        console.log(`[patient-files] ${msg}`);
    }
    const inflight = new Map();
    async function call(action, body) {
        // identical status calls made while one is already running share the same request
        const key = action === 'status' ? `status|${body.national_id}` : null;
        if (key && inflight.has(key)) return inflight.get(key);
        const p = (async () => {
            try {
                const r = await axios.post(EDGE, { action, ...body }, { headers: headers() });
                return r.data;
            } catch (e) {
                const m = e?.response?.data?.error || e.message || 'خطأ غير معروف';
                const err = new Error(m); err.status = e?.response?.status; throw err;
            } finally { if (key) inflight.delete(key); }
        })();
        if (key) inflight.set(key, p);
        return p;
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
    function recentGet() { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').slice(0, 6); } catch (_) { return []; } }
    function recentPush(nid, name) {
        try {
            const list = recentGet().filter((x) => x.nid !== nid);
            list.unshift({ nid, name: name || '' });
            localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
        } catch (_) { /* private mode: no recents, nothing breaks */ }
    }

    // ------------------------------------------------- PDF building / merging (unchanged logic)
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

    /** DOCTYPE labels stamped on pages by the reviewer ([[DOCTYPE:CODE]]) -> string[][] (codes per page) */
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
    /** PUT to the presigned STAGING url; one retry on a dropped connection / 5xx (the object is only a candidate until confirm). */
    async function putToStaging(url, bytes) {
        let lastErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: new Blob([bytes], { type: 'application/pdf' }) });
                if (r.ok) return;
                lastErr = new Error(`فشل الرفع إلى R2 (HTTP ${r.status}).`);
                if (r.status < 500) break;
            } catch (e) { lastErr = new Error('انقطع الاتصال أثناء الرفع إلى R2.'); }
            await new Promise((ok) => setTimeout(ok, 1500));
        }
        throw lastErr;
    }
    /** begin -> PUT to staging -> confirm (server verifies, backs up old file, swaps atomically, clears holds). */
    async function commit(nid, bytes, meta, setStatus) {
        setStatus('جارِ تجهيز الحفظ…', 70);
        const b = await call('begin_commit', { national_id: nid, expected_etag: meta.expectedEtag || null });
        setStatus(`جارِ رفع الملف (${mb(bytes.length)} MB)…`, 80);
        await putToStaging(b.put_url, bytes);
        setStatus('جارِ التحقق والحفظ…', 92);
        return call('confirm_commit', {
            national_id: nid, token: b.token, expected_etag: meta.expectedEtag || null, kind: meta.kind, pages: meta.pages,
            pages_added: meta.added, pages_removed: meta.removed, doc_codes: meta.codes || [], note: meta.note || null,
            from_pending: !!meta.fromPending, expected_pending_etag: meta.expectedPendingEtag || null,
        });
    }
    /** scans merged on top of the SMC extract -> replaces pending/<nid>.pdf (unlabeled; nothing uses it until it is reviewed) */
    async function putPending(nid, bytes, expectedPendingEtag, setStatus) {
        setStatus('جارِ تجهيز الحفظ…', 60);
        const b = await call('begin_commit', { national_id: nid, expected_etag: null });
        setStatus(`جارِ رفع الملف المدمج (${mb(bytes.length)} MB)…`, 75);
        await putToStaging(b.put_url, bytes);
        setStatus('جارِ التحقق…', 90);
        return call('confirm_pending', { national_id: nid, token: b.token, expected_pending_etag: expectedPendingEtag || null });
    }

    // ------------------------------------------------------- reviewer wrapper
    /** Opens document-review.js over `reviewUrl`; resolves with {bytes} (labeled, cleaned) or null if closed. */
    function reviewPdf(reviewUrl, nid, title) {
        return new Promise((resolve) => {
            const ov = document.createElement('div');
            ov.className = 'pf-overlay pf-overlay-review';
            ov.innerHTML = `<div class="pf-review-shell" dir="rtl">
                <div class="pf-review-top"><div class="pf-review-title">${esc(title)}</div>
                <button type="button" class="pf-btn pf-quiet" data-x>إغلاق بدون حفظ</button></div>
                <div class="pf-review-mount" data-mount></div></div>`;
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

    // ------------------------------------------------------------------ styles
    let stylesIn = false;
    function injectStyles() {
        if (stylesIn || document.getElementById('pf-styles')) { stylesIn = true; return; }
        const st = document.createElement('style'); st.id = 'pf-styles';
        st.textContent = `
        .pf{--ink:#17242d;--muted:#5b6b77;--line:#d9e1e7;--canvas:#f4f7f9;--surface:#fff;--brand:#0b6e7f;--brand-d:#08566a;--brand-soft:#e3f1f4;
            --ok:#0f7a55;--ok-bg:#e7f6ef;--warn:#9a5a06;--warn-bg:#fdf3e1;--bad:#b4321f;--bad-bg:#fdecea;--info:#1f5fbf;--info-bg:#e8f0fd;
            font-family:inherit;color:var(--ink);font-size:14px;line-height:1.55;direction:rtl;text-align:right}
        .pf *{box-sizing:border-box}
        .pf button{font-family:inherit;cursor:pointer}
        .pf-search{display:flex;gap:8px}
        .pf-search input{flex:1;min-width:0;padding:11px 13px;border:1px solid var(--line);border-radius:10px;font-size:15px;direction:ltr;text-align:right;background:var(--surface);color:var(--ink);letter-spacing:.02em}
        .pf-search input:focus{outline:2px solid var(--brand);outline-offset:1px;border-color:var(--brand)}
        .pf-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:9px 15px;border-radius:10px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-size:14px;font-weight:600;line-height:1.2;min-height:40px}
        .pf-btn:hover{background:var(--canvas)}
        .pf-btn:focus-visible,.pf-tile button:focus-visible,.pf-link:focus-visible,.pf-chip:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
        .pf-primary{background:var(--brand);border-color:var(--brand);color:#fff}
        .pf-primary:hover{background:var(--brand-d)}
        .pf-go{background:var(--ok);border-color:var(--ok);color:#fff}
        .pf-go:hover{background:#0b6347}
        .pf-quiet{background:transparent}
        .pf-busy [data-act]{opacity:.55;pointer-events:none}
        .pf-recent{display:flex;flex-wrap:wrap;gap:6px;margin:9px 0 0;align-items:center;font-size:12px;color:var(--muted)}
        .pf-chip{border:1px solid var(--line);background:var(--surface);border-radius:999px;padding:3px 11px;font-size:12px;color:var(--ink)}
        .pf-chip:hover{background:var(--brand-soft);border-color:var(--brand)}
        .pf-chip b{font-weight:600}
        .pf-chip span{direction:ltr;display:inline-block;color:var(--muted);margin-inline-start:4px}
        .pf-card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin-top:14px}
        .pf-file{border-inline-start:5px solid var(--line)}
        .pf-file.pf-t-ok{border-inline-start-color:var(--ok)} .pf-file.pf-t-warn{border-inline-start-color:#d98a10}
        .pf-file.pf-t-bad{border-inline-start-color:var(--bad)} .pf-file.pf-t-info{border-inline-start-color:var(--info)}
        .pf-file-head{display:flex;flex-wrap:wrap;gap:14px 24px;justify-content:space-between;align-items:flex-start}
        .pf-pill{display:inline-block;padding:2px 11px;border-radius:999px;font-size:12px;font-weight:700}
        .pf-p-ok{background:var(--ok-bg);color:var(--ok)} .pf-p-warn{background:var(--warn-bg);color:var(--warn)}
        .pf-p-bad{background:var(--bad-bg);color:var(--bad)} .pf-p-info{background:var(--info-bg);color:var(--info)}
        .pf-name{font-size:20px;font-weight:800;margin:8px 0 0;line-height:1.3}
        .pf-id{font-size:13px;color:var(--muted);direction:ltr;text-align:right;margin-top:2px}
        .pf-facts{display:grid;grid-template-columns:repeat(4,auto);gap:4px 22px;margin:0}
        .pf-facts div{min-width:0}
        .pf-facts dt{font-size:11px;color:var(--muted);margin:0}
        .pf-facts dd{margin:0;font-weight:700;font-size:15px}
        .pf-lead{margin:12px 0 0;color:var(--muted);max-width:68ch}
        .pf-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
        .pf-note{margin-top:12px;padding:10px 12px;border-radius:10px;font-size:13px;background:var(--info-bg);color:#17458f;border:1px solid #c4d8f7}
        .pf-note.pf-warn{background:var(--warn-bg);color:#6e4104;border-color:#f1d49a}
        .pf-note.pf-bad{background:var(--bad-bg);color:#8a2514;border-color:#f3c3bb}
        .pf-note.pf-ok{background:var(--ok-bg);color:#0a5a3e;border-color:#b6e2d0}
        .pf-note b{font-weight:700}
        .pf-link{background:none;border:0;padding:0 4px;color:var(--muted);text-decoration:underline;font-size:12px}
        .pf-sec-title{font-size:15px;font-weight:800;margin:0 0 4px}
        .pf-sub{font-size:13px;color:var(--muted);margin:0}
        .pf-steps{display:flex;gap:0;list-style:none;margin:14px 0 0;padding:0}
        .pf-steps li{flex:1;display:flex;align-items:center;gap:8px;font-size:13px;color:var(--muted);font-weight:600;position:relative;padding-inline-end:10px}
        .pf-steps li i{width:26px;height:26px;border-radius:50%;border:2px solid var(--line);display:inline-flex;align-items:center;justify-content:center;font-style:normal;font-size:12px;background:var(--surface);flex:none}
        .pf-steps li:not(:last-child)::after{content:"";flex:1;height:2px;background:var(--line);margin-inline-start:6px}
        .pf-steps li.on{color:var(--brand-d)} .pf-steps li.on i{border-color:var(--brand);background:var(--brand);color:#fff}
        .pf-steps li.done{color:var(--ok)} .pf-steps li.done i{border-color:var(--ok);background:var(--ok);color:#fff}
        .pf-drop{margin-top:12px;border:2px dashed #9fb0bc;border-radius:12px;padding:18px;text-align:center;background:var(--canvas)}
        .pf-drop.over{border-color:var(--brand);background:var(--brand-soft)}
        .pf-drop-title{font-weight:700}
        .pf-drop-btns{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:10px}
        .pf-drop label.pf-btn input{display:none}
        .pf-tip{margin-top:12px;text-align:right;font-size:13px;color:var(--muted)}
        .pf-tip summary{cursor:pointer;color:var(--brand-d);font-weight:600}
        .pf-tip p{margin:6px 0 0;max-width:70ch}
        .pf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:10px;margin-top:14px;text-align:center}
        .pf-tile{position:relative;background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:6px;cursor:grab}
        .pf-tile.drag{opacity:.4} .pf-tile.target{outline:2px solid var(--brand)}
        .pf-thumb{height:132px;border-radius:6px;background:var(--canvas);display:flex;align-items:center;justify-content:center;overflow:hidden;color:var(--muted);font-size:12px;font-weight:700}
        .pf-thumb img{max-width:100%;max-height:100%;object-fit:contain}
        .pf-num{position:absolute;top:10px;inset-inline-start:10px;background:var(--ink);color:#fff;border-radius:6px;font-size:11px;font-weight:700;padding:0 6px;min-width:20px;text-align:center}
        .pf-fname{font-size:11px;margin-top:5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:ltr}
        .pf-fmeta{font-size:11px;color:var(--muted)}
        .pf-tile-ctl{display:flex;justify-content:center;gap:4px;margin-top:4px}
        .pf-tile-ctl button{border:1px solid var(--line);background:var(--surface);border-radius:6px;width:30px;height:28px;font-size:13px;color:var(--ink)}
        .pf-tile-ctl button:hover{background:var(--canvas)} .pf-tile-ctl .rm{color:var(--bad)}
        .pf-bar-row{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
        .pf-total{font-size:13px;color:var(--muted)}
        .pf-progress{margin-top:14px}
        .pf-track{height:8px;border-radius:99px;background:var(--line);overflow:hidden}
        .pf-track i{display:block;height:100%;width:0;background:var(--brand);border-radius:99px}
        .pf-status{margin-top:8px;font-size:13px;color:var(--muted);min-height:20px}
        .pf-status.err{color:var(--bad);font-weight:600}
        .pf-hist{list-style:none;margin:8px 0 0;padding:0}
        .pf-hist li{display:flex;gap:10px;align-items:baseline;padding:7px 0;border-bottom:1px solid var(--canvas);font-size:13px}
        .pf-hist li:last-child{border-bottom:0}
        .pf-hist time{color:var(--muted);font-size:12px;min-width:112px;direction:ltr;text-align:right}
        .pf-ver{display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--canvas);font-size:13px}
        .pf-ver span{flex:1}
        .pf-empty{margin-top:14px;padding:26px 18px;text-align:center;border:1px dashed var(--line);border-radius:14px;color:var(--muted)}
        .pf-empty b{display:block;color:var(--ink);font-size:15px;margin-bottom:4px}
        .pf-overlay{position:fixed;inset:0;background:rgba(15,23,42,.58);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px}
        .pf-overlay-review{z-index:10001}
        .pf-modal{width:min(820px,96vw);max-height:92vh;overflow:auto;background:var(--surface,#fff);border-radius:16px;padding:20px;position:relative}
        .pf-modal-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}
        .pf-modal-top h3{margin:0;font-size:18px;font-weight:800}
        .pf-review-shell{width:96vw;height:92vh;max-width:1600px;background:#fff;border-radius:14px;display:flex;flex-direction:column;padding:14px}
        .pf-review-top{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px}
        .pf-review-title{font-weight:700}
        .pf-review-mount{flex:1;min-height:0}
        @media (max-width:640px){
            .pf-facts{grid-template-columns:repeat(2,auto)} .pf-card{padding:14px}
            .pf-grid{grid-template-columns:repeat(auto-fill,minmax(108px,1fr))} .pf-thumb{height:108px}
            .pf-steps li span{display:none} .pf-steps li.on span{display:inline}
        }
        @media (prefers-reduced-motion:no-preference){.pf-track i{transition:width .25s ease}}
        `;
        document.head.appendChild(st);
        stylesIn = true;
    }

    // ------------------------------------------------------------------ UI
    function mount(container, opts = {}) {
        injectStyles();
        const S = {
            nid: cleanNid(opts.nationalId), info: null, infoAt: 0, loadErr: null, files: [], busy: false, hint: opts.hint || null,
            step: 0, result: null, poll: null, pollStart: 0, pollN: 0, versions: null, seq: 0, drag: null,
        };
        container.innerHTML = '';
        const root = document.createElement('div');
        root.className = 'pf'; root.dir = 'rtl';
        root.innerHTML = `
            <div class="pf-search">
                <input data-nid inputmode="numeric" autocomplete="off" placeholder="الرقم القومي أو رقم الجواز" value="${esc(S.nid)}" aria-label="الرقم القومي أو رقم الجواز">
                <button type="button" class="pf-btn pf-primary" data-act="search">بحث</button>
            </div>
            <div class="pf-recent" data-recent></div>
            <div data-view></div>
            <div class="pf-progress" data-progress hidden><div class="pf-track"><i data-bar></i></div></div>
            <div class="pf-status" data-status role="status" aria-live="polite"></div>`;
        container.appendChild(root);
        const $ = (sel) => root.querySelector(sel);

        // ---- small UI helpers (static shell: these survive re-renders of the view)
        function status(msg, pct, isErr) {
            const el = $('[data-status]'); el.textContent = msg || ''; el.classList.toggle('err', !!isErr);
            const pr = $('[data-progress]');
            if (pct == null) { pr.hidden = true; } else { pr.hidden = false; $('[data-bar]').style.width = `${Math.max(2, Math.min(100, pct))}%`; }
        }
        function setBusy(b, msg, pct) {
            S.busy = b; root.classList.toggle('pf-busy', b);
            root.querySelectorAll('input[data-nid]').forEach((x) => { x.disabled = b; });
            if (b) status(msg || '', pct == null ? 5 : pct); else status(msg || '', null);
        }
        const unloadGuard = (e) => {
            if (!root.isConnected) { window.removeEventListener('beforeunload', unloadGuard); return; }
            if (S.busy || S.files.length) { e.preventDefault(); e.returnValue = ''; }
        };
        window.addEventListener('beforeunload', unloadGuard);

        function renderRecent() {
            const list = recentGet().filter((x) => x.nid !== S.nid);
            $('[data-recent]').innerHTML = list.length
                ? `<span>آخر ما فتحته:</span>${list.map((x) => `<button type="button" class="pf-chip" data-act="recent" data-nid="${esc(x.nid)}">${x.name ? `<b>${esc(x.name)}</b>` : ''}<span>${esc(x.nid)}</span></button>`).join('')}` : '';
        }

        // ---- loading (cached + de-duplicated; polling only while SMC extraction runs)
        function stopPoll() { clearTimeout(S.poll); S.poll = null; }
        function schedulePoll() {
            stopPoll();
            if (S.info?.state !== 'FETCHING') return;
            if (!S.pollStart) S.pollStart = Date.now();
            if (Date.now() - S.pollStart > POLL_MAX_MS) { status('تأخر الاستخراج من SMC أكثر من المتوقع — أعد البحث بعد قليل أو أعد طلب الاستخراج.', null, true); return; }
            const wait = POLL_STEPS_MS[Math.min(S.pollN, POLL_STEPS_MS.length - 1)]; S.pollN += 1;
            S.poll = setTimeout(async () => {
                if (!root.isConnected) return;
                if (document.hidden) { schedulePoll(); return; }       // a hidden tab costs nothing
                try { await load(true); } catch (_) { schedulePoll(); }
            }, wait);
        }
        async function load(force) {
            if (S.nid.length < 6) { S.info = null; S.loadErr = null; renderView(); renderRecent(); return; }
            if (!force && S.info && S.info.national_id === S.nid && Date.now() - S.infoAt < STATUS_TTL_MS) { renderView(); return; }
            try {
                S.info = await call('status', { national_id: S.nid }); S.infoAt = Date.now(); S.loadErr = null;
                if (S.info.state !== 'FETCHING') { S.pollStart = 0; S.pollN = 0; }
                recentPush(S.nid, S.info.patient_name);
            } catch (e) { S.info = null; S.loadErr = e.message; toast(e.message, 'error'); }
            renderView(); renderRecent(); schedulePoll();
        }

        // ---- view
        function actionsFor(i) {
            const b = (act, label, cls = 'pf-primary') => `<button type="button" class="pf-btn ${cls}" data-act="${act}">${label}</button>`;
            let a = '';
            if (i.state === 'READY') a += b('add', 'إضافة أوراق جديدة لأعلى الملف') + b('view', 'عرض الملف الحالي', '') + b('versions', 'النسخ السابقة', 'pf-quiet');
            if (i.state === 'NEEDS_REVIEW') {
                if (!(i.waiting_cases || []).length) a += b('review-pending', 'مراجعة ملف SMC وحفظه (بدون إضافة)');
                a += b('view-pending', 'معاينة ملف SMC', '');
            }
            if (i.state === 'NEEDS_SCAN') {
                a += b('fetch', 'استخراج الملف من SMC');
                if (i.can_start_blank) a += b('add', 'ابدأ الملف من الأوراق الجديدة وحدها', '');
            }
            if (i.state === 'FETCHING') a += b('refresh', 'تحديث الحالة', '');
            return a;
        }
        function leadFor(i) {
            const w = (i.waiting_cases || []).length;
            if (i.state === 'READY') return 'الملف معتمد ويُستخدم مباشرة في أي طلب قرار — لا شيء يُرفع من جديد. الأوراق الجديدة تُوضع أعلى الملف بعد تصنيفها.';
            if (i.state === 'NEEDS_REVIEW') return w
                ? `ملف SMC هذا بانتظار اعتماد ${w} طلب قرار — يُراجع ويُعتمد من «إرسال طلبات SMC». يمكنك إضافة أوراقك فوقه من هنا قبل ذلك.`
                : 'استُخرج هذا الملف من موقع SMC ولم يُراجع بعد، ولن يُستخدم في أي طلب قبل اعتماده. لإضافة أوراقك فوقه: اسحبها في المربع أدناه ثم تابع — تُدمج مع ملف SMC في ملف واحد ثم تُراجع.';
            if (i.state === 'NEEDS_SCAN') return i.can_start_blank
                ? 'لا يوجد للمريض ملف على SMC. يمكنك بدء ملفه من الأوراق الممسوحة.'
                : 'لا يوجد ملف للمريض. استخرج ملفه من موقع SMC أولاً لتُضاف أوراقك فوقه؛ إن لم يكن له ملف هناك ستُتاح لك البداية من أوراقك.';
            return 'يجري الآن البحث عن ملف المريض في SMC واستخراجه، وقد يستغرق بضع دقائق. يمكنك تجهيز ملفاتك في المربع أدناه، وعند انتهاء الاستخراج اضغط «متابعة» فتوضع أوراقك أعلى ملف SMC.';
        }
        function stepsHtml() {
            const labels = ['الأوراق', 'التصنيف', 'الحفظ'];
            return `<ol class="pf-steps" aria-label="مراحل الإضافة">${labels.map((t, k) => {
                const n = k + 1, cls = S.step === n ? 'on' : (S.step > n || (S.result && !S.step) ? 'done' : '');
                return `<li class="${cls}"><i>${cls === 'done' ? '✓' : n}</i><span>${t}</span></li>`;
            }).join('')}</ol>`;
        }
        function intakeHtml(i) {
            const title = i.state === 'READY' ? 'أوراق جديدة تُضاف أعلى ملف المريض'
                : i.state === 'NEEDS_REVIEW' ? 'أوراقك تُدمج أعلى ملف SMC'
                : i.state === 'NEEDS_SCAN' ? 'أوراق لبدء الملف' : 'جهّز أوراقك أثناء الاستخراج';
            return `<section class="pf-card" data-intake>
                <h4 class="pf-sec-title">${title}</h4>
                <p class="pf-sub">ملفات PDF أو صور من الماسح أو الهاتف. تُضاف الصفحات بالترتيب الظاهر أدناه، ثم تصنّفها قبل الحفظ.</p>
                ${(S.files.length || S.step || S.result) ? stepsHtml() : ''}
                <div class="pf-drop" data-drop>
                    <div class="pf-drop-title">اسحب الملفات هنا</div>
                    <div class="pf-drop-btns">
                        <label class="pf-btn">اختيار ملفات<input data-file type="file" multiple accept="application/pdf,image/*"></label>
                        <label class="pf-btn">تصوير بالهاتف<input data-cam type="file" accept="image/*" capture="environment"></label>
                    </div>
                    <details class="pf-tip"><summary>كيف أمسح الأوراق من جهازي؟</summary>
                        <p>افتح برنامج الماسح (HP Smart أو Windows Scan) ثم امسح واحفظ PDF أو JPG في مجلد ثابت (مثل «المستندات\\Scanned Documents»). بعدها اضغط «اختيار ملفات» وافتح نفس المجلد، أو اسحب الملفات إلى هذا المربع.</p></details>
                </div>
                <div data-files></div>
            </section>`;
        }
        function holdsHtml(i) {
            if (!(i.holds || []).length) return '';
            return `<div class="pf-note pf-bad"><b>تنبيه: خطاب إداري ينتظر أوراقاً جديدة</b> — لا يمنع إرسال أي طلب قرار.
                ${i.holds.map((h) => `<div style="margin-top:6px">• ${esc(h.reason)} <span style="color:var(--muted)">(المطلوب: ${esc((h.needed_codes || []).map((c) => DOC_AR[c] || c).join('، ') || 'أي إضافة')})</span>
                <button type="button" class="pf-link" data-act="hold-clear" data-id="${Number(h.id)}">إزالة التنبيه</button></div>`).join('')}</div>`;
        }
        function historyHtml(i) {
            const list = i.recent_additions || [];
            if (!list.length) return '';
            return `<section class="pf-card"><h4 class="pf-sec-title">آخر التعديلات على الملف</h4><ul class="pf-hist">${list.map((x) => `
                <li><time>${esc(fmtDate(x.added_at))}</time><span>${esc(KIND_AR[x.kind] || x.kind)}${x.pages_added ? ` — ${Number(x.pages_added)} صفحة` : ''}${x.pages_removed ? ` — حُذفت ${Number(x.pages_removed)}` : ''}${(x.doc_codes || []).length ? ` <span style="color:var(--muted)">(${esc(x.doc_codes.map((c) => DOC_AR[c] || c).join('، '))})</span>` : ''}</span></li>`).join('')}</ul></section>`;
        }
        function versionsHtml() {
            if (!S.versions) return '';
            return `<section class="pf-card"><h4 class="pf-sec-title">النسخ السابقة</h4>${S.versions.length ? S.versions.map((x) => `
                <div class="pf-ver"><span>${esc(fmtDate(x.at))} — ${mb(x.size)} MB</span>
                <button type="button" class="pf-btn" data-act="ver-view" data-key="${esc(x.key)}">عرض</button>
                <button type="button" class="pf-btn pf-quiet" data-act="ver-restore" data-key="${esc(x.key)}">استرجاع (مدير)</button></div>`).join('') : '<p class="pf-sub">لا توجد نسخ سابقة.</p>'}</section>`;
        }
        function resultHtml() {
            const r = S.result; if (!r) return '';
            return `<div class="pf-note pf-ok"><b>${esc(r.title)}</b>${(r.lines || []).map((l) => `<div>${esc(l)}</div>`).join('')}</div>`;
        }
        function renderView() {
            const v = $('[data-view]'); const i = S.info;
            if (!i) {
                v.innerHTML = S.loadErr
                    ? `<div class="pf-empty"><b>تعذر تحميل حالة الملف</b>${esc(S.loadErr)}<div class="pf-actions" style="justify-content:center"><button type="button" class="pf-btn pf-primary" data-act="refresh">إعادة المحاولة</button></div></div>`
                    : `<div class="pf-empty"><b>ابدأ بكتابة الرقم القومي</b>اكتب الرقم القومي أو رقم الجواز ثم اضغط «بحث» لرؤية حالة ملف المريض وإضافة أوراق جديدة له.</div>`;
                if (S.hint === 'ID_CARD') v.innerHTML = hintHtml() + v.innerHTML;
                return;
            }
            const st = STATE[i.state] || STATE.NEEDS_SCAN;
            const cur = i.current || null, pend = i.state === 'NEEDS_REVIEW' ? i.pending : null;
            const file = cur || pend;
            const facts = file ? `<dl class="pf-facts">
                ${cur && i.row?.pages ? `<div><dt>الصفحات</dt><dd>${Number(i.row.pages)}</dd></div>` : ''}
                <div><dt>الحجم</dt><dd>${mb(file.size)} MB</dd></div>
                ${cur && i.row?.version ? `<div><dt>النسخة</dt><dd>${Number(i.row.version)}</dd></div>` : ''}
                <div><dt>آخر تعديل</dt><dd>${esc(fmtDate(i.row?.updated_at || file.at))}</dd></div></dl>` : '';
            const lf = i.last_fetch && i.last_fetch.status !== 'DONE' && i.state !== 'READY'
                ? `<div class="pf-note pf-warn">آخر استخراج من SMC: ${esc(i.last_fetch.message || i.last_fetch.status)}</div>` : '';
            v.innerHTML = `${hintHtml()}
                <section class="pf-card pf-file pf-t-${st.tone}">
                    <div class="pf-file-head">
                        <div><span class="pf-pill pf-p-${st.tone}">${st.label}</span>
                            <h3 class="pf-name">${esc(i.patient_name || 'مريض بدون اسم مسجّل')}</h3>
                            <div class="pf-id">${esc(i.national_id)}</div></div>${facts}
                    </div>
                    <p class="pf-lead">${esc(leadFor(i))}</p>${lf}
                    <div class="pf-actions">${actionsFor(i)}</div>
                </section>
                ${holdsHtml(i)}${resultHtml()}${intakeHtml(i)}${historyHtml(i)}${versionsHtml()}`;
            renderFiles();
        }
        function hintHtml() {
            return S.hint === 'ID_CARD'
                ? `<div class="pf-note pf-warn" style="margin-top:14px"><b>خطاب البطاقة:</b> امسح بطاقة الرقم القومي <b>السارية (وجه وظهر)</b> وأضفها هنا، وصنّف الصفحتين «National ID» في المراجعة. سينتقل الطلب تلقائياً لتبويب «جاهز لإعادة الطلب».</div>` : '';
        }

        // ---- scan intake (thumbnails, ordering)
        const thumbQ = []; let thumbRun = false;
        async function runThumbs() {
            if (thumbRun) return; thumbRun = true;
            try {
                while (thumbQ.length) {
                    const f = thumbQ.shift();
                    if (!S.files.includes(f)) continue;
                    try {
                        if (f.size > 25 * 1048576) continue;      // a preview is not worth parsing a huge file twice
                        await ensureDeps();
                        const doc = await global.pdfjsLib.getDocument({ data: new Uint8Array(await f.file.arrayBuffer()) }).promise;
                        f.pages = doc.numPages;
                        const page = await doc.getPage(1);
                        const vp0 = page.getViewport({ scale: 1 });
                        const vp = page.getViewport({ scale: 150 / vp0.width });
                        const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
                        await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
                        f.thumb = cv.toDataURL('image/jpeg', 0.6);
                        doc.destroy && doc.destroy();
                    } catch (_) { /* no preview: the tile still shows the file name, the PDF itself is fine */ }
                    if (root.isConnected) renderFiles();
                }
            } finally { thumbRun = false; }
        }
        function addFiles(list) {
            const all = [...list];
            const ok = all.filter((f) => f.type === 'application/pdf' || /^image\//.test(f.type) || /\.(pdf|jpe?g|png|webp)$/i.test(f.name));
            if (ok.length < all.length) toast('تم تجاهل ملفات ليست PDF أو صوراً.', 'warning');
            ok.forEach((file) => {
                const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
                const f = { id: ++S.seq, file, name: file.name, size: file.size, isPdf, url: isPdf ? null : URL.createObjectURL(file), thumb: null, pages: isPdf ? null : 1 };
                S.files.push(f); if (isPdf) thumbQ.push(f);
            });
            S.result = null; renderView(); runThumbs();
        }
        function dropFile(id) {
            const k = S.files.findIndex((x) => x.id === id); if (k < 0) return;
            if (S.files[k].url) URL.revokeObjectURL(S.files[k].url);
            S.files.splice(k, 1);
        }
        function clearFiles() { S.files.forEach((f) => f.url && URL.revokeObjectURL(f.url)); S.files = []; thumbQ.length = 0; }
        function renderFiles() {
            const box = $('[data-files]'); if (!box) return;
            if (!S.files.length) { box.innerHTML = ''; return; }
            const total = S.files.reduce((n, f) => n + f.size, 0);
            const pages = S.files.reduce((n, f) => n + (f.pages || 0), 0);
            const fetching = S.info?.state === 'FETCHING';
            box.innerHTML = `<div class="pf-grid">${S.files.map((f, k) => `
                <div class="pf-tile" draggable="true" data-id="${f.id}">
                    <span class="pf-num">${k + 1}</span>
                    <div class="pf-thumb">${f.url ? `<img src="${f.url}" alt="" decoding="async">` : (f.thumb ? `<img src="${f.thumb}" alt="">` : 'PDF')}</div>
                    <div class="pf-fname" title="${esc(f.name)}">${esc(f.name)}</div>
                    <div class="pf-fmeta">${(f.size / 1024).toFixed(0)} KB${f.isPdf && f.pages ? ` · ${f.pages} ص` : ''}</div>
                    <div class="pf-tile-ctl">
                        <button type="button" data-act="left" data-id="${f.id}" title="تقديم" aria-label="تقديم">▶</button>
                        <button type="button" data-act="right" data-id="${f.id}" title="تأخير" aria-label="تأخير">◀</button>
                        <button type="button" class="rm" data-act="rm" data-id="${f.id}" title="حذف" aria-label="حذف">✕</button>
                    </div></div>`).join('')}</div>
                <div class="pf-bar-row"><div class="pf-total">${S.files.length} ملف · ${mb(total)} MB${pages ? ` · ${pages}+ صفحة` : ''}</div>
                ${fetching
                    ? `<div class="pf-note" style="margin:0">بانتظار انتهاء استخراج SMC — ملفاتك محفوظة في هذه الصفحة (لا تغلقها).</div>`
                    : `<button type="button" class="pf-btn pf-go" data-act="process">متابعة: تصنيف الصفحات وحفظها</button>`}</div>`;
        }
        function moveFile(id, dir) {
            const k = S.files.findIndex((x) => x.id === id), j = k + dir;
            if (k < 0 || j < 0 || j >= S.files.length) return;
            [S.files[k], S.files[j]] = [S.files[j], S.files[k]]; renderFiles();
        }

        // ---- main flows
        const prog = (msg, pct) => status(msg, pct);
        async function processScans() {
            const i = S.info;
            if (!S.files.length) return;
            if (i.state === 'NEEDS_SCAN' && !i.can_start_blank) { toast('استخرج ملف المريض من SMC أولاً — لا يُبدأ الملف من الأوراق وحدها قبل ذلك.', 'warning'); return; }
            if (i.state === 'NEEDS_SCAN' && !confirm('لا يوجد ملف للمريض. سيُحفظ ملفه من هذه الأوراق الجديدة وحدها (بدون ملف SMC).\nإن كان له ملف على SMC فالأفضل «استخراج الملف من SMC» أولاً لتُضاف أوراقك فوقه.\nمتابعة بالأوراق وحدها؟')) return;
            if (i.current && i.current.size > BIG_FILE_BYTES && !confirm(`ملف المريض الحالي كبير (${mb(i.current.size)} MB) وقد يبطئ المتصفح أثناء الدمج. المتابعة؟`)) return;
            S.step = 1; S.result = null; renderView();
            setBusy(true, 'جارِ تحويل الملفات إلى PDF…', 5);
            try {
                await ensureDeps();
                const scanBytes = await buildScanPdf(S.files.map((f) => f.file), (n, t) => prog(`جارِ تحويل الملف ${n} من ${t}…`, 5 + Math.round((n / t) * 20)));
                if (i.state === 'NEEDS_REVIEW') {
                    // SMC file already extracted: scans go on top and the merged file REPLACES pending/<nid>.pdf.
                    // The review itself then happens in the place that already owns it, so no decree request is orphaned.
                    const g = await call('get_url', { national_id: S.nid, which: 'pending' });
                    prog('جارِ تنزيل ملف SMC…', 35);
                    const smc = await download(g.url);
                    prog('جارِ دمج أوراقك أعلى ملف SMC…', 50);
                    const mm = await mergeOnTop(scanBytes, smc, []);
                    const pr = await putPending(S.nid, mm.bytes, g.etag, prog);
                    clearFiles(); S.step = 0;
                    S.result = { title: `أُضيفت ${mm.added} صفحة أعلى ملف SMC`, lines: ['الملف المدمج بانتظار المراجعة والاعتماد.'] };
                    toast(`أُضيفت ${mm.added} صفحة أعلى ملف SMC.`, 'success');
                    await load(true);
                    if ((pr.waiting_cases || []).length) {
                        setBusy(false, 'تمت الإضافة. ملف SMC بانتظار اعتماد طلبات قرار: افتح «إرسال طلبات SMC» وأنهِ مراجعته هناك — ستجد أوراقك في أعلاه.');
                    } else {
                        setBusy(false);
                        await reviewPending();
                    }
                    return;
                }
                const scanUrl = URL.createObjectURL(new Blob([scanBytes], { type: 'application/pdf' }));
                S.step = 2; renderView(); setBusy(false, '', null);
                const rv = await reviewPdf(scanUrl, S.nid, i.state === 'READY' ? 'صنّف الأوراق الجديدة — ستُضاف أعلى ملف المريض' : 'صنّف أوراق المريض — ستكوّن ملفه الأول');
                URL.revokeObjectURL(scanUrl);
                if (!rv) { S.step = 0; renderView(); status('أُغلقت المراجعة — لم يُحفظ شيء.'); return; }
                S.step = 3; renderView();
                setBusy(true, 'جارِ قراءة التصنيف…', 40);
                const stamps = await readStamps(rv.bytes);
                const pagesNew = stamps.length;
                if (!pagesNew) { S.step = 0; renderView(); setBusy(false, 'حذفت كل الصفحات — لم يُحفظ شيء.'); return; }
                const codes = [...new Set(stamps.flat())];
                let existing = null, drop = [], expectedEtag = null;
                if (i.state === 'READY') {
                    const g = await call('get_url', { national_id: S.nid, which: 'current' });
                    expectedEtag = g.etag;
                    prog('جارِ تنزيل ملف المريض الحالي…', 50);
                    existing = await download(g.url);
                    if (codes.some((c) => ID_CODES.includes(c))) {
                        const ex = await readStamps(existing);
                        const idPages = ex.map((c, k) => (c.some((x) => ID_CODES.includes(x)) ? k : -1)).filter((k) => k >= 0);
                        if (idPages.length && confirm(`أضفت بطاقة رقم قومي جديدة، وفي الملف الحالي ${idPages.length} صفحة بطاقة قديمة.\nحذف البطاقة القديمة واستبدالها بالجديدة؟\n(موافق = استبدال، إلغاء = إبقاء القديمة أيضاً)`)) drop = idPages;
                    }
                }
                prog('جارِ دمج الصفحات الجديدة أعلى الملف…', 62);
                const m = existing ? await mergeOnTop(rv.bytes, existing, drop) : { bytes: rv.bytes, pages: pagesNew, added: pagesNew, removed: 0 };
                const res = await commit(S.nid, m.bytes, {
                    kind: existing ? (drop.length ? 'REPLACE' : 'ADD_TOP') : 'NEW', expectedEtag, pages: m.pages, added: m.added, removed: m.removed, codes,
                }, prog);
                clearFiles(); S.step = 0;
                S.result = {
                    title: `تم الحفظ — أُضيفت ${m.added} صفحة أعلى الملف`,
                    lines: [`الملف الآن ${m.pages} صفحة (نسخة ${res.version}).`, ...(m.removed ? [`حُذفت ${m.removed} صفحة بطاقة قديمة.`] : []),
                        ...(codes.length ? [`الأنواع المضافة: ${codes.map((c) => DOC_AR[c] || c).join('، ')}.`] : []),
                        ...(res.cleared_holds?.length ? ['ورُفع التنبيه المرتبط بهذه الأوراق.'] : []), 'سيُستخدم الملف الجديد في أي طلب قرار قادم.'],
                };
                toast(`تم الحفظ — أُضيفت ${m.added} صفحة${res.cleared_holds?.length ? ' ورُفع التنبيه' : ''}.`, 'success');
                if (typeof opts.onSaved === 'function') opts.onSaved({ nationalId: S.nid, codes, result: res });
                S.infoAt = 0; await load(true);
                setBusy(false);
            } catch (e) {
                S.step = 0; renderView();
                setBusy(false, 'خطأ: ' + e.message, null); status('خطأ: ' + e.message, null, true); toast(e.message, 'error');
            }
        }

        async function reviewPending() {
            setBusy(true, 'جارِ تحميل ملف SMC…', 10);
            try {
                await ensureDeps();
                const g = await call('get_url', { national_id: S.nid, which: 'pending' });
                const pendingEtag = g.etag;
                S.step = 2; renderView(); setBusy(false);
                const rv = await reviewPdf(g.url, S.nid, 'راجع وصنّف الملف المستخرج من SMC — لن يُستخدم في أي طلب قبل حفظه');
                if (!rv) { S.step = 0; renderView(); status('أُغلقت المراجعة — لم يُحفظ شيء.'); return; }
                S.step = 3; renderView();
                setBusy(true, 'جارِ الحفظ…', 40);
                const stamps = await readStamps(rv.bytes);
                if (!stamps.length) { S.step = 0; renderView(); setBusy(false, 'حذفت كل الصفحات — لم يُحفظ شيء.'); return; }
                const codes = [...new Set(stamps.flat())];
                const res = await commit(S.nid, rv.bytes, { kind: 'NEW', expectedEtag: null, pages: stamps.length, added: stamps.length, removed: 0, codes, fromPending: true, expectedPendingEtag: pendingEtag }, prog);
                S.step = 0;
                S.result = { title: 'تم اعتماد ملف المريض', lines: [`الملف ${stamps.length} صفحة (نسخة ${res.version}).`, 'سيُستخدم في أي طلب قرار قادم.'] };
                toast('تم اعتماد ملف المريض.', 'success');
                if (typeof opts.onSaved === 'function') opts.onSaved({ nationalId: S.nid, codes, result: res });
                S.infoAt = 0; await load(true);
                setBusy(false);
            } catch (e) { S.step = 0; renderView(); setBusy(false, 'خطأ: ' + e.message, null); status('خطأ: ' + e.message, null, true); toast(e.message, 'error'); }
        }

        async function openFile(which, key) {
            try { const g = await call('get_url', { national_id: S.nid, which, key }); window.open(g.url, '_blank', 'noopener'); }
            catch (e) { toast(e.message, 'error'); }
        }
        async function showVersions() {
            try { S.versions = (await call('list_versions', { national_id: S.nid })).versions || []; renderView(); }
            catch (e) { toast(e.message, 'error'); }
        }

        // ---- events
        function startSearch() {
            const n = cleanNid($('[data-nid]').value);
            if (n.length < 6) { status('اكتب رقماً قومياً أو رقم جواز صحيحاً (6 خانات على الأقل).', null, true); return Promise.resolve(); }
            const same = n === S.nid;
            S.nid = n; if (!same) { clearFiles(); S.result = null; S.versions = null; S.step = 0; S.pollStart = 0; S.pollN = 0; }
            status('', null);
            return load(false);      // same patient within 10 s -> served from the browser cache, no request at all
        }
        root.addEventListener('click', async (ev) => {
            const el = ev.target.closest('[data-act]'); if (!el || S.busy) return;
            const a = el.dataset.act, id = Number(el.dataset.id);
            try {
                if (a === 'search') await startSearch();
                else if (a === 'recent') { $('[data-nid]').value = el.dataset.nid; await startSearch(); }
                else if (a === 'refresh') await load(true);
                else if (a === 'add') { $('[data-drop]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); $('[data-file]')?.click(); }
                else if (a === 'process') await processScans();
                else if (a === 'left') moveFile(id, -1);
                else if (a === 'right') moveFile(id, 1);
                else if (a === 'rm') { dropFile(id); S.step = 0; S.files.length ? renderFiles() : renderView(); }
                else if (a === 'review-pending') await reviewPending();
                else if (a === 'view') await openFile('current');
                else if (a === 'view-pending') await openFile('pending');
                else if (a === 'versions') await showVersions();
                else if (a === 'ver-view') await openFile('version', el.dataset.key);
                else if (a === 'ver-restore') {
                    if (!confirm('استرجاع هذه النسخة؟ ستُحفظ النسخة الحالية أولاً.')) return;
                    await call('restore', { national_id: S.nid, key: el.dataset.key }); toast('تم الاسترجاع.', 'success'); S.versions = null; await load(true);
                }
                else if (a === 'fetch') {
                    await call('request_fetch', { national_id: S.nid });
                    toast('بدأ الاستخراج من SMC — يستغرق بضع دقائق.', 'success'); S.pollStart = 0; S.pollN = 0; await load(true);
                }
                else if (a === 'hold-clear') {
                    if (!confirm('إزالة التنبيه بدون إضافة أوراق؟ الملف الحالي سيبقى كما هو.')) return;
                    await call('hold_clear', { hold_id: id }); await load(true);
                }
            } catch (e) { toast(e.message, 'error'); status(e.message, null, true); }
        });
        root.addEventListener('change', (ev) => {
            if (ev.target.matches('[data-file],[data-cam]')) { addFiles(ev.target.files); ev.target.value = ''; }
        });
        root.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.matches('[data-nid]')) startSearch(); });
        // drop zone + tile re-ordering
        root.addEventListener('dragover', (ev) => {
            const tile = ev.target.closest('.pf-tile'), z = ev.target.closest('[data-drop]');
            if (S.drag && tile) { ev.preventDefault(); root.querySelectorAll('.pf-tile.target').forEach((t) => t.classList.remove('target')); tile.classList.add('target'); }
            else if (z) { ev.preventDefault(); z.classList.add('over'); }
        });
        root.addEventListener('dragleave', (ev) => { ev.target.closest?.('[data-drop]')?.classList.remove('over'); });
        root.addEventListener('dragstart', (ev) => { const t = ev.target.closest?.('.pf-tile'); if (t) { S.drag = Number(t.dataset.id); t.classList.add('drag'); ev.dataTransfer.effectAllowed = 'move'; try { ev.dataTransfer.setData('text/plain', String(S.drag)); } catch (_) { /* */ } } });
        root.addEventListener('dragend', () => { S.drag = null; root.querySelectorAll('.pf-tile').forEach((t) => t.classList.remove('drag', 'target')); });
        root.addEventListener('drop', (ev) => {
            const tile = ev.target.closest('.pf-tile'), z = ev.target.closest('[data-drop]');
            if (S.drag && tile) {
                ev.preventDefault();
                const from = S.files.findIndex((x) => x.id === S.drag), to = S.files.findIndex((x) => x.id === Number(tile.dataset.id));
                if (from >= 0 && to >= 0 && from !== to) { const [m] = S.files.splice(from, 1); S.files.splice(to, 0, m); }
                S.drag = null; renderFiles();
            } else if (z) {
                ev.preventDefault(); z.classList.remove('over');
                if (ev.dataTransfer?.files?.length) addFiles(ev.dataTransfer.files);
            }
        });

        renderRecent();
        load(false);
        return {
            reload: () => load(true),
            setNid(n, hint) { S.nid = cleanNid(n); S.hint = hint || null; const inp = $('[data-nid]'); if (inp) inp.value = S.nid; clearFiles(); S.result = null; S.versions = null; S.step = 0; return load(false); },
            destroy() { stopPoll(); clearFiles(); window.removeEventListener('beforeunload', unloadGuard); container.innerHTML = ''; },
        };
    }

    function open(opts = {}) {
        injectStyles();
        const ov = document.createElement('div');
        ov.className = 'pf-overlay';
        ov.innerHTML = `<div class="pf-modal" dir="rtl" role="dialog" aria-modal="true" aria-label="ملف المريض">
            <div class="pf-modal-top"><h3>ملف المريض</h3><button type="button" class="pf-btn pf-quiet" data-x>إغلاق</button></div><div data-m></div></div>`;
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
        injectStyles();
        const pre = global._pfPrefill || null; global._pfPrefill = null;
        const hint = global._pfHint || null; global._pfHint = null;
        if (pageInst && sec.querySelector('[data-pfpage]')) { if (pre) pageInst.setNid(pre, hint); return; }   // already open: no reload, no DB call
        sec.innerHTML = `<div data-pfpage style="max-width:960px;margin:0 auto;padding:4px 2px">
            <h2 style="font-weight:800;font-size:22px;margin:0 0 4px">ملف المريض</h2>
            <p style="font-size:13px;color:#5b6b77;margin:0 0 14px">اكتب الرقم القومي، أضف الأوراق الجديدة، صنّفها، فتُحفظ أعلى ملف المريض ويستخدمها أي طلب قرار قادم. لا شيء هنا يمنع إرسال أي طلب.</p>
            <div data-m></div></div>`;
        pageInst = mount(sec.querySelector('[data-m]'), { nationalId: pre || '', hint });
    }
    /** open the page for a patient from any other module (falls back to the modal if the router is missing) */
    function go(nationalId, hint) {
        if (global._rcmNavigate) { global._pfPrefill = cleanNid(nationalId); global._pfHint = hint || null; global._rcmNavigate('patientfiles'); }
        else open({ nationalId, hint });
    }
    global.loadPatientFiles = loadPatientFiles;
    global.patientFilesReady = true;
    global.PatientFiles = { open, go, mount, _t: { mergeOnTop, readStamps, buildScanPdf } };
    console.log('✅ Patient files module loaded (v2)');
})(window);