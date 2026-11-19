/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ shared design system + shared business rules ══
 * Load this file BEFORE every other hi-*.js module.
 *
 * 1) One look for every screen (same tokens the modern screens already use: slate + indigo, 14px radius).
 *    Classes are prefixed hiu-: hiu-card, hiu-head, hiu-toolbar, hiu-in, hiu-btn, hiu-chip, hiu-badge, hiu-table, hiu-kpis …
 * 2) ONE definition of the rules the modules used to re-implement separately, so they cannot drift apart:
 *      today()        – local calendar date (never toISOString(), which is UTC and flips at the wrong hour in Cairo)
 *      isExpired(a)   – an approval is expired when its status says so OR expiry_date < as-of date (expiry day itself is still valid)
 *      effStatus(a)   – 'sent_to_insurance' | 'expired' | 'active'
 *      NOT_REFUNDED   – PostgREST filter "is_refunded IS NOT TRUE" (keeps NULL rows; `neq.true` silently drops them)
 *      extInfo(no)    – approval EXTENSIONS: an extension is an ordinary approvals row numbered <main number>_R<n> (_R1, _R2 …).
 *                       It has its own dates, its own dispensings, refunds and claim — extInfo only tells main from extension.
 */
(function () {
    'use strict';
    if (window.HIUI) return;

    const pad = n => String(n).padStart(2, '0');
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    /* ───────────── shared rules ───────────── */
    function today() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
    function isExpired(a, asOf) {
        if (!a) return false;
        const ref = asOf || today();
        return a.status === 'expired' || (!!a.expiry_date && String(a.expiry_date) < ref);
    }
    function effStatus(a, asOf) {
        if (!a) return 'active';
        if (a.status === 'sent_to_insurance') return 'sent_to_insurance';
        return isExpired(a, asOf) ? 'expired' : 'active';
    }
    const STATUS_AR = { active: 'سارية', expired: 'منتهية', sent_to_insurance: 'أُرسلت للتأمين' };
    const STATUS_TONE = { active: 'ok', expired: 'bad', sent_to_insurance: 'info' };
    const NOT_REFUNDED = 'is_refunded=not.is.true';

    function fmtDate(iso) {                       // YYYY-MM-DD → DD/MM/YYYY (the one printed/displayed form)
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
        return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso ? String(iso) : '');
    }

    /* ───────────── design system ───────────── */
    const CSS = `
    .hiu-page{direction:rtl;font-family:inherit;color:#0f172a}
    .hiu-card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;box-shadow:0 1px 2px rgba(15,23,42,.04);padding:16px;margin-bottom:16px}
    .hiu-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px}
    .hiu-title{font-size:21px;font-weight:800;line-height:1.3}
    .hiu-sub{font-size:12px;color:#64748b;margin-top:2px}
    .hiu-h{font-size:15px;font-weight:800;margin:0 0 10px}
    .hiu-toolbar{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end}
    .hiu-field{display:flex;flex-direction:column;min-width:140px}
    .hiu-lbl{display:block;font-size:12px;font-weight:700;color:#475569;margin-bottom:4px}
    .hiu-in{width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;font-size:13px;outline:none;transition:.15s;box-sizing:border-box}
    .hiu-in:focus{border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.15)}
    .hiu-btn{padding:8px 16px;border-radius:10px;font-weight:700;font-size:13px;border:1px solid transparent;cursor:pointer;transition:.15s;display:inline-flex;align-items:center;gap:6px}
    .hiu-btn:disabled{opacity:.55;cursor:not-allowed}
    .hiu-btn-primary{background:#4f46e5;color:#fff}.hiu-btn-primary:hover:not(:disabled){background:#4338ca}
    .hiu-btn-ghost{background:#f1f5f9;color:#334155;border-color:#e2e8f0}.hiu-btn-ghost:hover:not(:disabled){background:#e2e8f0}
    .hiu-btn-ok{background:#059669;color:#fff}.hiu-btn-ok:hover:not(:disabled){background:#047857}
    .hiu-btn-danger{background:#fff;color:#dc2626;border-color:#fecaca}.hiu-btn-danger:hover:not(:disabled){background:#fef2f2}
    .hiu-btn-sm{padding:4px 10px;font-size:12px;border-radius:8px}
    .hiu-chip{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:700;border:1px solid transparent;background:#eef2ff;color:#4338ca;cursor:pointer;transition:.15s}
    .hiu-chip:hover{background:#e0e7ff}.hiu-chip.active{background:#4f46e5;color:#fff}
    .hiu-badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;white-space:nowrap}
    .hiu-badge.ok{background:#dcfce7;color:#166534}.hiu-badge.bad{background:#fee2e2;color:#991b1b}.hiu-badge.warn{background:#fef3c7;color:#92400e}
    .hiu-badge.info{background:#dbeafe;color:#1e40af}.hiu-badge.mute{background:#f1f5f9;color:#475569}
    .hiu-twrap{overflow:auto;border:1px solid #e2e8f0;border-radius:12px;max-height:68vh}
    .hiu-table{width:100%;border-collapse:separate;border-spacing:0;font-size:13px}
    .hiu-table th{position:sticky;top:0;z-index:1;background:#f8fafc;color:#475569;font-weight:700;text-align:right;padding:10px 12px;border-bottom:1px solid #e2e8f0;white-space:nowrap}
    .hiu-table td{padding:10px 12px;border-bottom:1px solid #f1f5f9;vertical-align:top}
    .hiu-table tbody tr:hover{background:#f8fafc}
    .hiu-table tfoot td{font-weight:800;background:#f8fafc}
    .hiu-num{font-variant-numeric:tabular-nums;white-space:nowrap}
    .hiu-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-bottom:14px}
    .hiu-kpi{border:1px solid #e2e8f0;border-radius:14px;padding:12px 14px;background:#fff}
    .hiu-kpi .l{font-size:12px;color:#64748b}.hiu-kpi .v{font-size:21px;font-weight:800;margin-top:2px}.hiu-kpi .s{font-size:11px;color:#94a3b8;margin-top:2px}
    .hiu-empty{text-align:center;color:#94a3b8;padding:36px 12px;font-size:14px}
    .hiu-empty.bad{color:#dc2626}.hiu-empty.warn{color:#b45309}
    .hiu-notice{padding:10px 14px;border-radius:10px;font-size:13px;margin-bottom:12px;border:1px solid transparent}
    .hiu-notice.warn{background:#fffbeb;color:#92400e;border-color:#fde68a}.hiu-notice.info{background:#eff6ff;color:#1e40af;border-color:#bfdbfe}
    .hiu-notice.bad{background:#fef2f2;color:#991b1b;border-color:#fecaca}.hiu-notice.ok{background:#f0fdf4;color:#166534;border-color:#bbf7d0}
    .hiu-spin{display:inline-block;width:18px;height:18px;border:3px solid #c7d2fe;border-top-color:#4f46e5;border-radius:50%;animation:hiuspin .8s linear infinite}
    @keyframes hiuspin{to{transform:rotate(360deg)}}
    .hiu-ov{position:fixed;inset:0;z-index:10050;background:rgba(15,23,42,.55);display:flex;align-items:flex-start;justify-content:center;padding:24px 12px;overflow:auto}
    .hiu-modal{background:#fff;border-radius:18px;box-shadow:0 25px 60px rgba(0,0,0,.35);width:100%;max-width:560px;direction:rtl;margin-top:6vh}
    .hiu-modal-h{padding:16px 20px;border-bottom:1px solid #e2e8f0;font-size:17px;font-weight:800}
    .hiu-modal-b{padding:16px 20px}
    .hiu-modal-f{padding:12px 20px;border-top:1px solid #e2e8f0;display:flex;gap:8px;justify-content:flex-start;flex-wrap:wrap}
    @media print{.hiu-ov{display:none!important}}`;

    function ensureStyles() {
        if (document.getElementById('hiuStyles')) return;
        const st = document.createElement('style'); st.id = 'hiuStyles'; st.textContent = CSS;
        (document.head || document.documentElement).appendChild(st);
    }

    /* small markup helpers so every screen builds the same pieces */
    const badge = (text, tone) => `<span class="hiu-badge ${tone || 'mute'}">${esc(text)}</span>`;
    const statusBadge = (a, asOf) => { const s = effStatus(a, asOf); return badge(STATUS_AR[s], STATUS_TONE[s]); };
    const loading = msg => `<div class="hiu-empty"><span class="hiu-spin"></span><div style="margin-top:8px">${esc(msg || 'جاري التحميل...')}</div></div>`;
    const empty = (msg, tone) => `<div class="hiu-empty ${tone || ''}">${esc(msg)}</div>`;
    const notice = (msg, tone) => `<div class="hiu-notice ${tone || 'info'}">${esc(msg)}</div>`;
    const kpi = (label, value, sub) => `<div class="hiu-kpi"><div class="l">${esc(label)}</div><div class="v">${esc(value)}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`;
    const header = (title, sub, actionsHtml) => `<div class="hiu-head"><div><div class="hiu-title">${esc(title)}</div>${sub ? `<div class="hiu-sub">${esc(sub)}</div>` : ''}</div><div style="display:flex;gap:8px;flex-wrap:wrap">${actionsHtml || ''}</div></div>`;

    /* ───────────── approval extensions («استكمال») ───────────── */
    const EXT_RE = /^(.+?)_R(\d+)$/i;
    function extInfo(no) {                         // '2026-3147B0001_R2' → { isExt:true, base:'2026-3147B0001', n:2 }
        const s = String(no ?? '').trim().toUpperCase(), m = EXT_RE.exec(s);
        return m ? { isExt: true, base: m[1], n: Number(m[2]), no: s } : { isExt: false, base: s, n: 0, no: s };
    }
    const baseNumber = no => extInfo(no).base;
    const extBadge = no => { const i = extInfo(no); return i.isExt ? badge('↪ استكمال R' + i.n, 'warn') : ''; };

    ensureStyles();
    window.HIUI = { ensureStyles, esc, today, isExpired, effStatus, STATUS_AR, STATUS_TONE, NOT_REFUNDED, fmtDate, badge, statusBadge, loading, empty, notice, kpi, header, extInfo, baseNumber, extBadge };
    window.hiUiReady = true;
})();
