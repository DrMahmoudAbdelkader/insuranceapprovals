/* Case Management Analytics  (separate module, reads the Case Management data, writes nothing except settings)
 * Requires case_management_v3_analytics.sql. Loaded by loader.js as modules/case-management-analytics.js.
 * Access: ONLY users flagged profiles.is_case_management_pm = true (set from User Management). No role, including admin, bypasses this.
 * Tabs: Overview (presentation statistics) · Daily Tracker · Needs Attention · Case Managers · Supervisors ·
 *       Settings (scoring weights / targets / service levels) · Method & Standards.
 * All "days" are Cairo calendar days. Self-contained styling (cma- prefix), no Tailwind / Chart.js dependency.
 */
(function () {
  "use strict";
  const BASE = "https://mafonoitqwwztotgigjg.supabase.co";
  const SECTION_ID = "casemanagementanalyticsSection";
  const TZ = "Africa/Cairo";

  /* ---------------- labels ---------------- */
  const JOURNEY = { state_fund: "State fund", health_uhia: "Health care organization / UHIA", private: "Private (cash & contracted programs)" };
  const PAYER = { governmental: "Governmental (state fund, health care org., UHIA)", private: "Private (cash & contracted programs)", unknown: "Unknown" };
  const HARM_L = { no_injury: "No injury (near miss)", minor: "Minor injury", moderate: "Moderate injury", severe: "Severe injury", sentinel: "Sentinel event" };
  const PRIORITY_L = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
  const BAND = {
    excellent: ["Excellent", "cma-p-ex"], good: ["Good", "cma-p-gd"], fair: ["Needs improvement", "cma-p-fr"],
    poor: ["Unsatisfactory", "cma-p-pr"], na: ["Not rated", "cma-p-na"],
  };
  const EVENTS = {
    case_registered: ["Case registered", "#4f46e5"], journey_initial: ["Journey stage defined", "#0d9488"], journey_advance: ["Journey advanced", "#0d9488"],
    journey_update: ["Journey update", "#0d9488"], issue_logged: ["Issue logged", "#d97706"], issue_action: ["Action", "#2563eb"],
    issue_resolved: ["Issue resolved", "#059669"], issue_escalated: ["Escalated", "#dc2626"], ovr_filed: ["OVR filed", "#be123c"],
    ovr_action: ["OVR action", "#be123c"], case_closed: ["Case closed", "#475569"], case_reopened: ["Case reopened", "#7c3aed"],
    case_review: ["Supervisor review", "#9333ea"],
    action_logged: ["Service action recorded", "#4f46e5"], action_closed: ["Service action closed", "#059669"], claim_logged: ["Patient claim logged", "#d97706"],
    claim_action: ["Claim action", "#2563eb"], claim_review: ["Claim standards review", "#9333ea"], sup_incident: ["Supervisor incident", "#be123c"], sup_incident_action: ["Incident action", "#be123c"], outreach_contact: ["Patient contact", "#0d9488"],
  };
  const PERIODS = [
    ["this_month", "This month"], ["last_month", "Last month"], ["last_30", "Last 30 days"], ["last_90", "Last 90 days"],
    ["quarter", "This quarter"], ["ytd", "Year to date"], ["last_12m", "Last 12 months"], ["all", "All time"], ["custom", "Custom range"],
  ];
  const TABS = [
    ["overview", "Overview"], ["actionlog", "Action Log"], ["daily", "Daily Tracker"], ["attention", "Needs Attention"], ["managers", "Case Managers"],
    ["supervisors", "Supervisors"], ["settings", "Settings"], ["method", "Method & Standards"],
  ];

  /* ---------------- styling ---------------- */
  const CSS = `
.cma-wrap{font-family:inherit;color:#1f2937;font-size:14px}
.cma-h{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px}
.cma-h h2{font-size:24px;font-weight:700;margin:0}
.cma-tabs{display:flex;gap:6px;flex-wrap:wrap}
.cma-tab{padding:8px 14px;border-radius:8px;border:1px solid #e5e7eb;background:#fff;cursor:pointer;font-size:13px;font-weight:600;color:#475569}
.cma-tab:hover{background:#f1f5f9}.cma-tab.active{background:#4f46e5;color:#fff;border-color:#4f46e5}
.cma-bar-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;margin-bottom:14px}
.cma-bar-tools label{font-size:12px;color:#64748b;display:flex;flex-direction:column;gap:2px}
.cma-in{padding:6px 8px;border:1px solid #d1d5db;border-radius:8px;font-size:13px;background:#fff}
.cma-btn{padding:7px 12px;border-radius:8px;border:1px solid #4f46e5;background:#4f46e5;color:#fff;cursor:pointer;font-size:13px;font-weight:600}
.cma-btn.alt{background:#fff;color:#4f46e5}.cma-btn:disabled{opacity:.5;cursor:default}
.cma-sp{flex:1}
.cma-card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:14px 16px;margin-bottom:14px}
.cma-card h3{font-size:15px;font-weight:700;margin:0 0 4px}.cma-card .cma-sub{font-size:12px;color:#64748b;margin-bottom:10px}
.cma-sec{font-size:17px;font-weight:700;margin:22px 0 8px;padding-bottom:4px;border-bottom:2px solid #e0e7ff;color:#312e81}
.cma-g2,.cma-g3,.cma-g4,.cma-g6{display:grid;gap:12px;margin-bottom:12px}
.cma-g2{grid-template-columns:repeat(2,minmax(0,1fr))}.cma-g3{grid-template-columns:repeat(3,minmax(0,1fr))}
.cma-g4{grid-template-columns:repeat(4,minmax(0,1fr))}.cma-g6{grid-template-columns:repeat(6,minmax(0,1fr))}
@media(max-width:1100px){.cma-g4,.cma-g6{grid-template-columns:repeat(2,minmax(0,1fr))}.cma-g3,.cma-g2{grid-template-columns:1fr}}
.cma-kpi{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:12px 14px;border-top:4px solid #6366f1}
.cma-kpi .v{font-size:26px;font-weight:700;line-height:1.1}.cma-kpi .l{font-size:12px;color:#475569;margin-top:2px;font-weight:600}.cma-kpi .s{font-size:11px;color:#94a3b8;margin-top:2px}
.cma-kpi.ok{border-top-color:#059669}.cma-kpi.warn{border-top-color:#d97706}.cma-kpi.bad{border-top-color:#dc2626}
.cma-bars{display:flex;flex-direction:column;gap:5px}
.cma-bar{display:grid;grid-template-columns:minmax(120px,38%) 1fr 74px;gap:8px;align-items:center;font-size:12px}
.cma-bl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cma-bt{background:#eef2ff;border-radius:6px;height:14px;overflow:hidden}
.cma-bf{height:100%;border-radius:6px;background:#6366f1}.cma-bv{text-align:right;font-weight:700}.cma-bv span{font-weight:400;color:#94a3b8;margin-left:4px}
.cma-t{width:100%;border-collapse:collapse;font-size:12.5px}
.cma-t th{background:#f8fafc;text-align:left;padding:7px 8px;border-bottom:2px solid #e2e8f0;color:#475569;font-weight:700;white-space:nowrap}
.cma-t td{padding:7px 8px;border-bottom:1px solid #f1f5f9;vertical-align:top}.cma-t tr:hover td{background:#fafbff}
.cma-t .n{text-align:right;font-variant-numeric:tabular-nums}.cma-scroll{overflow-x:auto}
.cma-pill{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;white-space:nowrap}
.cma-p-ex{background:#d1fae5;color:#065f46}.cma-p-gd{background:#dbeafe;color:#1e40af}.cma-p-fr{background:#fef3c7;color:#92400e}
.cma-p-pr{background:#fee2e2;color:#991b1b}.cma-p-na{background:#e5e7eb;color:#475569}
.cma-c-ok{color:#047857;font-weight:700}.cma-c-mid{color:#b45309;font-weight:700}.cma-c-bad{color:#b91c1c;font-weight:700}.cma-c-na{color:#9ca3af}
.cma-note{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:8px;padding:8px 10px;font-size:12.5px;margin-bottom:10px}
.cma-info{background:#eef2ff;border:1px solid #c7d2fe;color:#3730a3;border-radius:8px;padding:8px 10px;font-size:12.5px;margin-bottom:10px}
.cma-err{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:8px;padding:12px;font-size:13px}
.cma-det{margin-bottom:10px}.cma-det>summary{cursor:pointer;font-weight:700;padding:8px 10px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:8px}
.cma-det[open]>summary{border-radius:8px 8px 0 0}.cma-det>div{border:1px solid #e5e7eb;border-top:0;border-radius:0 0 8px 8px;padding:8px;background:#fff}
.cma-link{color:#4338ca;text-decoration:underline;cursor:pointer}
.cma-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px}
.cma-muted{color:#94a3b8}.cma-center{text-align:center;padding:30px;color:#94a3b8}
.cma-trow-d td{background:#f8fafc}
.cma-set{display:grid;grid-template-columns:1fr 110px;gap:6px 12px;align-items:center;font-size:13px;max-width:640px}
.cma-set input{width:100%}
.cma-leg{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;margin-top:6px}
.cma-meth h4{margin:14px 0 4px;font-size:14px}.cma-meth p,.cma-meth li{font-size:13px;line-height:1.55;color:#374151}.cma-meth ul{margin:4px 0 4px 18px;list-style:disc}
`;
  const PRINT_CSS = `
body{margin:18px;background:#fff}.cma-card,.cma-kpi,.cma-det{break-inside:avoid}.cma-det>div{display:block}
.cma-pr-h{border-bottom:3px solid #4f46e5;margin-bottom:12px;padding-bottom:6px}.cma-pr-h h1{margin:0;font-size:22px}.cma-pr-h div{font-size:12px;color:#64748b}
.cma-noprint{display:none!important}@media print{.cma-sec{break-after:avoid}}
`;

  /* ---------------- state ---------------- */
  let tab = "overview", loaded = false, loadErr = null, access = false, renderTok = 0;
  let profiles = [], lk = [], cfg = {}, cfgRows = [], slaRows = [];
  let period = { key: "this_month", from: null, to: null };
  let dailyDate = null, dailyUser = null;
  const store = { exports: {} };

  /* ---------------- helpers ---------------- */
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const headers = () => (window.getHeaders ? window.getHeaders() : {});
  const uid = () => window.currentUser?.user?.id || window.currentUser?.id || null;
  const $ = (id) => document.getElementById(id);
  const toast = (m, t = "success") => (window.showToast ? window.showToast(m, t) : alert(m));
  const get = (p, params = {}) => axios.get(`${BASE}/rest/v1/${p}`, { headers: headers(), params });
  const rpc = (fn, body) => axios.post(`${BASE}/rest/v1/rpc/${fn}`, body, { headers: headers() });
  const errMsg = (e, d) => e?.response?.data?.message || e?.message || d;
  const num = (n) => (n == null || isNaN(n) ? "—" : Number(n).toLocaleString("en-US"));
  const pc = (a, n) => (n > 0 ? (100 * a) / n : null);
  const pcTxt = (v, d = 0) => (v == null ? "—" : `${Number(v).toFixed(d)}%`);
  const hrs = (h) => (h == null || isNaN(h) ? "—" : h < 48 ? `${Number(h).toFixed(1)} h` : `${(h / 24).toFixed(1)} d`);
  const pname = (id) => profiles.find((p) => p.id === id)?.full_name || (id ? "Unknown user" : "—");
  const lkl = (list, code) => (code === "unspecified" || code == null ? "Not recorded" : lk.find((r) => r.list_key === list && r.code === code)?.label || String(code).replace(/_/g, " "));
  const pretty = (c) => (c === "unspecified" ? "Not recorded" : String(c).replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase()));
  const tzOpt = { timeZone: TZ };
  const fmtTime = (d) => (d ? new Date(d).toLocaleTimeString("en-GB", { ...tzOpt, hour: "2-digit", minute: "2-digit" }) : "—");
  const fmtDT = (d) => (d ? new Date(d).toLocaleString("en-GB", { ...tzOpt, dateStyle: "medium", timeStyle: "short" }) : "—");
  const todayStr = () => new Date().toLocaleDateString("en-CA", tzOpt);
  const parseD = (s) => new Date(s + "T00:00:00Z");
  const addDays = (s, n) => { const d = parseD(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const monthStart = (s) => s.slice(0, 8) + "01";
  const addMonths = (s, n) => { const d = parseD(monthStart(s)); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
  const monthEnd = (s) => addDays(addMonths(s, 1), -1);
  const cf = (k, d) => (cfg[k] != null ? Number(cfg[k]) : d);

  function presetRange(k) {
    const t = todayStr();
    if (k === "this_month") return [monthStart(t), t];
    if (k === "last_month") { const s = addMonths(t, -1); return [s, monthEnd(s)]; }
    if (k === "last_30") return [addDays(t, -29), t];
    if (k === "last_90") return [addDays(t, -89), t];
    if (k === "quarter") { const m = Number(t.slice(5, 7)), qm = Math.floor((m - 1) / 3) * 3 + 1; return [`${t.slice(0, 4)}-${String(qm).padStart(2, "0")}-01`, t]; }
    if (k === "ytd") return [t.slice(0, 4) + "-01-01", t];
    if (k === "last_12m") return [addDays(t, -364), t];
    return ["2020-01-01", t];
  }
  function setPreset(k) { period.key = k; if (k !== "custom") [period.from, period.to] = presetRange(k); }

  const band = (b) => { const [t, c] = BAND[b] || BAND.na; return `<span class="cma-pill ${c}">${t}</span>`; };
  const cTone = (v) => (v == null ? "cma-c-na" : v >= 90 ? "cma-c-ok" : v >= 70 ? "cma-c-mid" : "cma-c-bad");
  const cell = (v, met, due) => `<span class="${cTone(v)}" title="${due != null ? `${met} of ${due}` : ""}">${v == null ? "n/a" : pcTxt(v)}</span>`;
  const kpi = (l, v, s = "", tone = "") => `<div class="cma-kpi ${tone}"><div class="v">${v}</div><div class="l">${esc(l)}</div>${s ? `<div class="s">${s}</div>` : ""}</div>`;
  const slaTone = (v) => (v == null ? "" : v >= 90 ? "ok" : v >= 75 ? "warn" : "bad");
  const card = (t, body, sub = "") => `<div class="cma-card"><h3>${esc(t)}</h3>${sub ? `<div class="cma-sub">${sub}</div>` : ""}${body}</div>`;
  const sec = (t) => `<div class="cma-sec">${esc(t)}</div>`;

  function bars(rows, color = "#6366f1") {
    if (!rows.length) return '<div class="cma-muted">No data in this period</div>';
    const max = Math.max(1, ...rows.map((r) => r.n)), tot = rows.reduce((a, r) => a + r.n, 0);
    return `<div class="cma-bars">${rows.map((r) => `<div class="cma-bar"><div class="cma-bl" title="${esc(r.label)}">${esc(r.label)}</div><div class="cma-bt"><div class="cma-bf" style="width:${((r.n / max) * 100).toFixed(1)}%;background:${r.color || color}"></div></div><div class="cma-bv">${num(r.n)}<span>${tot ? Math.round((r.n / tot) * 100) : 0}%</span></div></div>`).join("")}</div>`;
  }
  function table(cols, rows, empty = "No data") {
    if (!rows.length) return `<div class="cma-muted" style="padding:8px">${empty}</div>`;
    return `<div class="cma-scroll"><table class="cma-t"><thead><tr>${cols.map((c) => `<th class="${c.cls || ""}">${esc(c.h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td class="${c.cls || ""}">${c.f(r)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  const caseLink = (id, text) => `<a class="cma-link" data-case="${esc(id)}">${esc(text)}</a>`;
  const exportBtn = (key, label = "Export CSV") => `<button class="cma-btn alt cma-noprint" data-export="${esc(key)}">${esc(label)}</button>`;

  function downloadCsv(name, blocks) {
    const q = (v) => { const s = v == null ? "" : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [];
    blocks.forEach((b, i) => {
      if (i) lines.push("");
      if (b.title) lines.push(q(b.title));
      lines.push(b.headers.map(q).join(","));
      b.rows.forEach((r) => lines.push(r.map(q).join(",")));
    });
    const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `${name}_${todayStr()}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function printArea(title) {
    const src = $("cmaPrint");
    if (!src) return;
    const w = window.open("", "_blank");
    if (!w) return toast("Allow pop-ups to print / save as PDF", "error");
    const periodTxt = ["overview", "managers", "supervisors"].includes(tab) ? `Period: ${period.from} to ${period.to}` : "";
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}${PRINT_CSS}</style></head><body><div class="cma-wrap"><div class="cma-pr-h"><h1>${esc(title)}</h1><div>${periodTxt} · Generated ${esc(fmtDT(new Date()))} (Cairo time)</div></div>${src.innerHTML}</div></body></html>`);
    w.document.close(); w.focus();
    setTimeout(() => { try { w.print(); } catch (_) {} }, 500);
  }

  /* ---------------- scaffolding ---------------- */
  function ensure() {
    if (!$("cmaStyle")) { const s = document.createElement("style"); s.id = "cmaStyle"; s.textContent = CSS; document.head.appendChild(s); }
    let d = $(SECTION_ID);
    if (d && $("cmaBody")) return;
    if (!d) {
      const host = document.querySelector(".flex-1.p-6.bg-gray-50.min-h-screen") || document.querySelector("main") || document.body;
      d = document.createElement("div");
      d.id = SECTION_ID; d.className = "section hidden";
      host.appendChild(d);
    }
    d.innerHTML = '<div class="cma-wrap"><div class="cma-h"><h2>Case Management Analytics</h2><div id="cmaTabs" class="cma-tabs"></div></div><div id="cmaBody"></div></div>';
    if (!d.dataset.cmaBound) { d.dataset.cmaBound = "1"; d.addEventListener("click", onClick); d.addEventListener("change", onChange); }
  }

  function renderTabs() {
    const el = $("cmaTabs"); if (!el) return;
    el.innerHTML = access ? TABS.map(([k, l]) => `<button class="cma-tab ${tab === k ? "active" : ""}" data-tab="${k}">${l}</button>`).join("") : "";
  }

  let bootUid = null;
  // Re-check the flag on every open so a revoked (or newly granted) permission applies without a page reload,
  // and so a different user logging in on the same page never inherits the previous user's access.
  async function recheckAccess() {
    try {
      const r = await get("profiles", { select: "is_case_management_pm", id: `eq.${uid()}` });
      access = r.data?.[0]?.is_case_management_pm === true;
    } catch (_) { access = false; }
  }
  async function boot() {
    if (loaded && bootUid === uid()) {
      const had = access;
      await recheckAccess();
      if (access && !had) { try { lk = (await get("cm_lookups", { select: "*", order: "sort_order.asc" })).data || []; } catch (_) {} await loadConfig(); }
      return;
    }
    loaded = false; access = false; bootUid = uid();
    loadErr = null;
    try {
      profiles = (await get("profiles", { select: "id,full_name,role,is_active,is_case_manager,is_case_manager_supervisor,is_case_management_pm", order: "full_name.asc" })).data || [];
    } catch (e) { loadErr = "Failed to load users. Make sure case_management_v3_analytics.sql has been applied. " + errMsg(e, ""); return; }
    const me = profiles.find((p) => p.id === uid());
    access = !!(me && me.is_case_management_pm === true);
    if (!access) { loaded = true; return; }
    try { lk = (await get("cm_lookups", { select: "*", order: "sort_order.asc" })).data || []; } catch (_) {}
    await loadConfig();
    loaded = true;
  }

  async function loadConfig() {
    try {
      cfgRows = (await get("cm_perf_config", { select: "*", order: "sort_order.asc" })).data || [];
      cfg = {}; cfgRows.forEach((r) => (cfg[r.key] = Number(r.value)));
    } catch (_) {}
    try { slaRows = (await get("cm_priority_sla", { select: "*" })).data || []; } catch (_) {}
  }

  async function render() {
    ensure();
    const sec_ = $(SECTION_ID);
    sec_.classList.remove("hidden"); // we are only called when this section is the active one
    if (!period.from) setPreset(period.key);
    if (!dailyDate) dailyDate = todayStr();
    const tok = ++renderTok;
    renderTabs();
    const b = $("cmaBody");
    b.innerHTML = '<div class="cma-center">Loading…</div>';
    await boot();
    if (tok !== renderTok) return;
    renderTabs();
    if (loadErr) { b.innerHTML = `<div class="cma-err">${esc(loadErr)}</div>`; return; }
    if (!access) { b.innerHTML = '<div class="cma-err">You do not have access to Case Management Analytics. Ask the application owner to grant you the <b>View Case Management Analytics</b> permission.</div>'; return; }
    try {
      const html = await ({ overview, actionlog, daily, attention, managers, supervisors, settings, method }[tab] || overview)();
      if (tok !== renderTok) return;
      b.innerHTML = html;
      afterRender();
    } catch (e) {
      if (tok !== renderTok) return;
      const m = errMsg(e, "Failed to load");
      b.innerHTML = `<div class="cma-err">${esc(m)}<br><span class="cma-muted">If this mentions a missing function or view, run case_management_v3_analytics.sql in the Supabase SQL editor.</span></div>`;
    }
  }

  function periodBar(extra = "") {
    return `<div class="cma-bar-tools cma-noprint"><label>Period<select id="cmaPer" class="cma-in">${PERIODS.map(([k, l]) => `<option value="${k}" ${period.key === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label>From<input id="cmaFrom" type="date" class="cma-in" value="${period.from}"></label><label>To<input id="cmaTo" type="date" class="cma-in" value="${period.to}" max="${todayStr()}"></label>
      <button class="cma-btn" id="cmaApply">Apply</button><span class="cma-sp"></span><button class="cma-btn" data-act="pptx-exec">Download Presentation</button><button class="cma-btn alt" data-act="pptx">Detailed report (all tabs)</button>${extra}</div>`;
  }

  /* ---------------- event delegation ---------------- */
  function onClick(e) {
    const t = e.target.closest("[data-tab],[data-case],[data-export],[data-toggle],[data-user],[data-gouser],[data-act]");
    if (!t) return;
    if (t.dataset.tab) { tab = t.dataset.tab; render(); }
    else if (t.dataset.case) openCase(t.dataset.case);
    else if (t.dataset.export) { const x = store.exports[t.dataset.export]; if (x) downloadCsv(t.dataset.export, x); }
    else if (t.dataset.toggle) { const r = $(t.dataset.toggle); if (r) r.style.display = r.style.display === "none" ? "" : "none"; }
    else if (t.dataset.gouser) { tab = "daily"; dailyUser = t.dataset.gouser; dailyDate = todayStr(); render(); }
    else if (t.dataset.user !== undefined) { dailyUser = t.dataset.user || null; render(); }
    else if (t.dataset.act === "print") printArea(t.dataset.title || "Case Management Report");
    else if (t.dataset.act === "pptx-exec") exportExecPptx(t);
    else if (t.dataset.act === "pptx") exportPptx(t);
    else if (t.dataset.act === "refresh") { ovCache = {}; actorCache = null; render(); }
    else if (t.dataset.act === "prev") { dailyDate = addDays(dailyDate, -1); render(); }
    else if (t.dataset.act === "next") { if (dailyDate < todayStr()) { dailyDate = addDays(dailyDate, 1); render(); } }
    else if (t.dataset.act === "today") { dailyDate = todayStr(); render(); }
    else if (t.dataset.act === "saveSettings") saveSettings();
    else if (t.dataset.act === "reloadCfg") { loaded = false; render(); }
  }
  function onChange(e) {
    if (e.target.id === "cmaPer") { setPreset(e.target.value); render(); }
    else if (e.target.id === "cmaFrom") { period.key = "custom"; period.from = e.target.value; }
    else if (e.target.id === "cmaTo") { period.key = "custom"; period.to = e.target.value; }
    else if (e.target.id === "cmaDay") { dailyDate = e.target.value || todayStr(); render(); }
    else if (e.target.id === "cmaAttMgr") { attMgr = e.target.value; render(); }
  }
  function afterRender() {
    const ap = $("cmaApply");
    if (ap) ap.onclick = () => {
      const f = $("cmaFrom").value, t = $("cmaTo").value;
      if (!f || !t || f > t) return toast("Choose a valid period", "error");
      period.from = f; period.to = t; ovCache = {}; actorCache = null;
      if (!PERIODS.some(([k]) => k !== "custom" && k === period.key && presetRange(k)[0] === f && presetRange(k)[1] === t)) period.key = "custom";
      render();
    };
  }
  function openCase(id) {
    if (window.cmOpenCase) window.cmOpenCase(id);
    if (window._rcmNavigate) window._rcmNavigate("casemanagement");
    else if (window.loadCaseManagement) window.loadCaseManagement();
  }

  /* =========================================================================================
   * ACTION LOG — service actions, patient claims and supervisor incidents
   * ========================================================================================= */
  async function actionlog() {
    let data;
    try {
      const r = await rpc("cm_v4_overview", { p_from: period.from, p_to: period.to });
      data = r.data;
    } catch (e) {
      return `<div class="cma-err">The Action Log analytics are not available. Run <b>case_management_v4_actions.sql</b> and <b>case_management_v4_patch1.sql</b>, then reload.</div>`;
    }
    if (!data) return '<div class="cma-err">You do not have access to Action Log analytics.</div>';
    const a = data.actions || {}, c = data.claims || {}, i = data.incidents || {};
    const pct2 = (m, d) => pcTxt(d ? (100 * m) / d : null, 1);
    const by = (rows, label, list, map) => table([
      { h: label, f: (r) => esc(catLbl(list, map, r.key)) },
      { h: "Count", cls: "n", f: (r) => num(r.n) },
      { h: "Share", cls: "n", f: (r) => pct2(r.n, (rows || []).reduce((x, y) => x + Number(y.n || 0), 0)) },
    ], rows || [], "No data in this period");
    const blocks = [
      { title: `Action Log ${period.from} to ${period.to}`, headers: ["Area", "Measure", "Value"], rows: [
        ["Service actions", "Logged", a.logged], ["Service actions", "Closed", a.closed], ["Service actions", "Open", a.open], ["Service actions", "Overdue open", a.overdue_open], ["Service actions", "Closed on target", pct2(a.met, a.due)],
        ["Patient claims", "Logged", c.logged], ["Patient claims", "Open", c.open], ["Patient claims", "Resolved", c.resolved], ["Patient claims", "Meeting standards", c.meets], ["Patient claims", "Awaiting review", c.awaiting_review],
        ["Supervisor incidents", "Logged", i.logged], ["Supervisor incidents", "Open", i.open], ["Supervisor incidents", "Response on target", pct2(i.resp_met, i.resp_due)], ["Supervisor incidents", "Closed on target", pct2(i.close_met, i.close_due)],
      ]},
    ];
    store.exports.case_management_actionlog = blocks;
    return `${periodBar(`<button class="cma-btn alt" data-act="print" data-title="Case Management — Action Log">Print / Save PDF</button>${exportBtn("case_management_actionlog")}`)}
    <div id="cmaPrint">
      ${sec("Action Log headline figures")}
      <div class="cma-g6">${kpi("Service actions logged", num(a.logged), `${num(a.closed)} closed`)}${kpi("Service actions open", num(a.open), `${num(a.overdue_open)} overdue`, a.overdue_open ? "warn" : "ok")}${kpi("Patient claims", num(c.logged), `${num(c.open)} open`)}${kpi("Claims meeting standards", num(c.meets), `${num(c.evaluated || 0)} evaluated`)}${kpi("Supervisor incidents", num(i.logged), `${num(i.open)} open`)}${kpi("Incident response on target", pct2(i.resp_met, i.resp_due), `${num(i.resp_met || 0)} of ${num(i.resp_due || 0)} due`, slaTone(i.resp_due ? (100 * i.resp_met) / i.resp_due : null))}</div>
      <div class="cma-g3">
        ${card("Service actions", table([{h:"Measure",f:r=>esc(r[0])},{h:"Value",cls:"n",f:r=>esc(r[1])}], [["Logged",a.logged],["Closed",a.closed],["Open",a.open],["Overdue open",a.overdue_open],["Closed on target",pct2(a.met,a.due)],["Average close time",hrs(a.avg_close_h)]]))}
        ${card("Patient claims", table([{h:"Measure",f:r=>esc(r[0])},{h:"Value",cls:"n",f:r=>esc(r[1])}], [["Logged",c.logged],["Open",c.open],["Resolved",c.resolved],["Meets",c.meets],["Partial",c.partial],["Below standards",c.not],["Awaiting review",c.awaiting_review],["Average resolution",hrs(c.avg_resolve_h)]]))}
        ${card("Supervisor incidents", table([{h:"Measure",f:r=>esc(r[0])},{h:"Value",cls:"n",f:r=>esc(r[1])}], [["Logged",i.logged],["Open",i.open],["Closed",i.closed],["Response on target",pct2(i.resp_met,i.resp_due)],["Closure on target",pct2(i.close_met,i.close_due)],["Average response",hrs(i.avg_resp_h)],["Average closure",hrs(i.avg_close_h)]]))}
      </div>
      ${card("Claims by category", by(c.by_category, "Category", "claim_category", CLAIM_L_EN))}
      ${card("Incidents by category", by(i.by_category, "Category", "sup_incident_category", SUP_L_EN))}
      ${card("Incidents by priority", table([{h:"Priority",f:r=>esc(PRIORITY_L[r.key]||pretty(r.key))},{h:"Count",cls:"n",f:r=>num(r.n)}], i.by_priority || [], "No data in this period"))}
      ${v4PeopleCard(await v4Kpis())}
      <div class="cma-info">Standards rule: a resolved claim meets the standard when the first action and resolution are both within target, unless a supervisor review records a result. Stored patient names and database/report labels remain in English; the user-interface language switch belongs to the data-entry module.</div>
    </div>`;
  }

  /* =========================================================================================
   * OVERVIEW — presentation statistics
   * ========================================================================================= */
  const dimRows = (arr, labelFn) => (arr || []).map((r) => ({ label: labelFn(r.key), n: r.total ?? r.issues ?? r.n, raw: r }));

  function trendSvg(rows) {
    if (!rows.length) return '<div class="cma-muted">No data</div>';
    const W = 820, H = 240, L = 40, R = 12, T = 14, B = 34;
    const series = [["cases_new", "New cases", "#4f46e5"], ["issues", "Issues logged", "#d97706"], ["resolved", "Issues resolved", "#059669"], ["ovr", "OVR filed", "#be123c"]];
    const max = Math.max(1, ...rows.flatMap((r) => series.map(([k]) => Number(r[k]) || 0)));
    const x = (i) => L + (rows.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (rows.length - 1));
    const y = (v) => T + (H - T - B) * (1 - v / max);
    let g = "";
    for (let i = 0; i <= 4; i++) { const v = (max * i) / 4, yy = y(v); g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#e5e7eb"/><text x="${L - 6}" y="${yy + 4}" font-size="10" text-anchor="end" fill="#94a3b8">${Math.round(v)}</text>`; }
    rows.forEach((r, i) => { g += `<text x="${x(i)}" y="${H - 14}" font-size="10" text-anchor="middle" fill="#64748b">${esc(r.month.slice(2))}</text>`; });
    series.forEach(([k, , c]) => {
      const pts = rows.map((r, i) => `${x(i)},${y(Number(r[k]) || 0)}`).join(" ");
      g += `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2.2"/>` + rows.map((r, i) => `<circle cx="${x(i)}" cy="${y(Number(r[k]) || 0)}" r="3" fill="${c}"><title>${esc(r.month)}: ${r[k]}</title></circle>`).join("");
    });
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-height:280px">${g}</svg><div class="cma-leg">${series.map(([, l, c]) => `<span><span class="cma-dot" style="background:${c}"></span>${l}</span>`).join("")}</div>`;
  }

  function issueDimTable(arr, labelFn, first) {
    return table([
      { h: first, f: (r) => esc(labelFn(r.key)) }, { h: "Issues", cls: "n", f: (r) => num(r.issues) }, { h: "Open", cls: "n", f: (r) => num(r.open) },
      { h: "First response on target", cls: "n", f: (r) => cell(pc(r.resp_met, r.resp_due), r.resp_met, r.resp_due) },
      { h: "Resolved on target", cls: "n", f: (r) => cell(pc(r.res_met, r.res_due), r.res_met, r.res_due) },
      { h: "Median response", cls: "n", f: (r) => hrs(r.median_resp_h) }, { h: "Median resolution", cls: "n", f: (r) => hrs(r.median_res_h) },
    ], arr || []);
  }

  // the statistics function reads many large views (5 s on average): reuse the answer for 5 minutes; Apply / Refresh force a new one
  let ovCache = {}, actorCache = null;
  async function cachedOverview(from, to) {
    const k = from + "|" + to, c = ovCache[k];
    if (c && Date.now() - c.t < 300000) return c.r;
    const r = await rpc("cm_overview_stats", { p_from: from, p_to: to });
    ovCache[k] = { t: Date.now(), r };
    return r;
  }
  async function overview() {
    const r = await cachedOverview(period.from, period.to);
    const s = r.data, k = s.kpi, cl = s.clinical || {}, dq = s.data_quality || {};
    const respPct = pc(k.resp_met, k.resp_due), resPct = pc(k.res_met, k.res_due);
    const tx = cf("t_dx_to_tx_days", 30), txMax = cf("t_dx_to_tx_max_days", 60);
    const caseCard = (title, arr, fn, sub = "") => card(title, bars(dimRows(arr, fn)), sub);

    // exports
    const blocks = [];
    const addCases = (t, arr, fn) => blocks.push({ title: t, headers: ["Item", "Total cases", "Active", "Closed", "New in period"], rows: (arr || []).map((x) => [fn(x.key), x.total, x.active, x.closed, x.new_in_period]) });
    const addIssues = (t, arr, fn) => blocks.push({ title: t, headers: ["Item", "Issues", "Resolved", "Open", "Response on target %", "Resolution on target %", "Median response h", "Median resolution h"], rows: (arr || []).map((x) => [fn(x.key), x.issues, x.resolved, x.open, pcTxt(pc(x.resp_met, x.resp_due), 1), pcTxt(pc(x.res_met, x.res_due), 1), x.median_resp_h, x.median_res_h]) });
    blocks.push({ title: `Key figures ${period.from} to ${period.to}`, headers: ["Measure", "Value"], rows: Object.entries(k) });
    addCases("Cases by payer class", s.cases_by_payer_class, (x) => PAYER[x] || pretty(x));
    addCases("Cases by financial category", s.cases_by_financial_cat, pretty);
    addCases("Cases by cancer group", s.cases_by_cancer, (x) => (x === "unclassified" ? "Unclassified" : lkl("cancer_group", x)));
    addCases("Cases by stage", s.cases_by_stage_group, (x) => lkl("cancer_stage", x));
    addCases("Cases by age band", s.cases_by_age_band, pretty); addCases("Cases by gender", s.cases_by_gender, pretty);
    addIssues("Issues by domain", s.issues_by_domain, (x) => lkl("issue_domain", x));
    addIssues("Issues by type (top 15)", s.issues_by_type, (x) => lkl("issue_type", x));
    addIssues("Issues by barrier source", s.issues_by_barrier, (x) => lkl("barrier_owner", x));
    addIssues("Issues by patient impact", s.issues_by_impact, (x) => lkl("patient_impact", x));
    addIssues("Issues by priority", s.issues_by_priority, (x) => PRIORITY_L[x] || pretty(x));
    addIssues("Issues by payer class", s.issues_by_payer, (x) => PAYER[x] || pretty(x));
    blocks.push({ title: "Journey stages", headers: ["Pathway", "Stage", "Label", "Cases now", "Stalled", "Avg days", "Median days"], rows: (s.journey || []).map((j) => [JOURNEY[j.journey_schema], j.stage_no, j.label, j.current_cases, j.stalled, j.avg_days, j.median_days]) });
    store.exports["case_management_overview"] = blocks;

    const dxPct = pc(cl.within_target, cl.started_n);
    const journeyHtml = Object.keys(JOURNEY).map((sk, i) => {
      const rows = (s.journey || []).filter((j) => j.journey_schema === sk);
      const maxN = Math.max(1, ...rows.map((j) => j.current_cases));
      return `<details class="cma-det" open><summary>${esc(JOURNEY[sk])} — ${num(rows.reduce((a, j) => a + j.current_cases, 0))} active cases on this pathway</summary><div>${table([
        { h: "#", f: (j) => j.stage_no }, { h: "Stage", f: (j) => esc(j.label) },
        { h: "Active cases now", f: (j) => `<div class="cma-bt" style="min-width:90px;display:inline-block;width:90px;vertical-align:middle"><div class="cma-bf" style="width:${(j.current_cases / maxN) * 100}%"></div></div> <b>${j.current_cases}</b>` },
        { h: `Stalled (≥${cf("t_stalled_stage_days", 30)} d)`, cls: "n", f: (j) => (j.stalled ? `<span class="cma-c-bad">${j.stalled}</span>` : "0") },
        { h: "Cases passed through", cls: "n", f: (j) => num(j.completed) }, { h: "Avg days in stage", cls: "n", f: (j) => (j.avg_days == null ? "—" : j.avg_days) }, { h: "Median days", cls: "n", f: (j) => (j.median_days == null ? "—" : j.median_days) },
      ], rows)}</div></details>`;
    }).join("");

    const ovrQ = s.ovr_quality || {}, ovrR = s.ovr_response || {};
    const dqRow = (l, n, tot) => `<tr><td>${esc(l)}</td><td class="n">${num(n)}</td><td class="n"><span class="${tot ? cTone(100 - (100 * n) / tot) : "cma-c-na"}">${tot ? pcTxt(100 - (100 * n) / tot) : "—"} complete</span></td></tr>`;

    return `${periodBar(`<button class="cma-btn alt" data-act="print" data-title="Case Management — Outcomes Overview">Print / Save PDF</button>${exportBtn("case_management_overview", "Export all tables (CSV)")}`)}
    <div id="cmaPrint">
    ${sec("1. Headline figures")}
    <div class="cma-g6">${kpi("Active cases now", num(k.cases_active), `${num(k.cases_total)} registered to date`)}${kpi("New cases", num(k.cases_new), "registered in period")}${kpi("Cases closed", num(k.cases_closed), "in period")}
      ${kpi("Issues logged", num(k.issues_logged), `${num(k.issues_resolved)} resolved in period`)}${kpi("Open issues now", num(k.issues_open_now), `${num(k.issues_escalated_now)} escalated`, k.issues_escalated_now ? "warn" : "")}
      ${kpi("Actions documented", num(k.actions), `${(k.minutes_logged / 60).toFixed(1)} h of logged effort`)}</div>
    <div class="cma-g4">${kpi("First response on target", pcTxt(respPct), `${k.resp_met} of ${k.resp_due} due · median ${hrs(k.median_resp_h)}`, slaTone(respPct))}${kpi("Resolution on target", pcTxt(resPct), `${k.res_met} of ${k.res_due} due · median ${hrs(k.median_res_h)}`, slaTone(resPct))}
      ${kpi("OVR reports filed", num(k.ovr_filed), `${num(k.ovr_pending)} awaiting action · ${num(k.ovr_sentinel)} sentinel`, k.ovr_sentinel ? "bad" : "")}${kpi("Supervisor case reviews", num(k.reviews), "audits of case files in period")}</div>

    ${sec("2. Caseload profile (cases registered up to the end of the period)")}
    <div class="cma-g2">${caseCard("By payer class", s.cases_by_payer_class, (x) => PAYER[x] || pretty(x), "Governmental = state fund, health care organization, UHIA")}${caseCard("By financial category", s.cases_by_financial_cat, pretty)}</div>
    <div class="cma-g2">${caseCard("By cancer group", s.cases_by_cancer, (x) => (x === "unclassified" ? "Unclassified (not yet selected)" : lkl("cancer_group", x)))}${caseCard("By stage at registration", s.cases_by_stage_group, (x) => lkl("cancer_stage", x))}</div>
    <div class="cma-g3">${caseCard("By age band", s.cases_by_age_band, pretty)}${caseCard("By gender", s.cases_by_gender, pretty)}${caseCard("By case category", s.cases_by_category, pretty)}</div>

    ${sec("3. Oncology care timeliness: diagnosis to first treatment")}
    <div class="cma-info">Measured on cases where both dates were recorded. Target ≤ ${tx} days, outer limit ${txMax} days (editable in Settings; these are starting references, not hospital policy).</div>
    <div class="cma-g4">${kpi("Started treatment in period", num(cl.started_n), "cases with both dates")}${kpi("Median diagnosis → treatment", cl.median_dx_to_tx == null ? "—" : `${cl.median_dx_to_tx} d`, `target ≤ ${tx} d`, cl.median_dx_to_tx == null ? "" : cl.median_dx_to_tx <= tx ? "ok" : cl.median_dx_to_tx <= txMax ? "warn" : "bad")}
      ${kpi(`Within ${tx} days`, pcTxt(dxPct), `${cl.within_target ?? 0} of ${cl.started_n ?? 0} · within ${txMax} d: ${cl.within_outer ?? 0}`, slaTone(dxPct))}${kpi("Breast cancer: median", cl.breast_median_dx_to_tx == null ? "—" : `${cl.breast_median_dx_to_tx} d`, `${cl.breast_within_target ?? 0} of ${cl.breast_started_n ?? 0} within ${tx} d`)}</div>
    <div class="cma-g3">${kpi("Still awaiting first treatment", num(cl.awaiting_treatment), "active, diagnosed, not started")}${kpi(`Waiting longer than ${tx} d`, num(cl.awaiting_beyond_target), "since diagnosis", cl.awaiting_beyond_target ? "warn" : "ok")}${kpi(`Waiting longer than ${txMax} d`, num(cl.awaiting_beyond_outer), "since diagnosis", cl.awaiting_beyond_outer ? "bad" : "ok")}</div>
    ${card("By payer class", table([{ h: "Payer class", f: (x) => esc(PAYER[x.key] || pretty(x.key)) }, { h: "Cases started", cls: "n", f: (x) => num(x.n) }, { h: "Median days", cls: "n", f: (x) => (x.median_days == null ? "—" : x.median_days) }, { h: `Within ${tx} d`, cls: "n", f: (x) => cell(pc(x.within_target, x.n), x.within_target, x.n) }], s.clinical_by_payer || []), "Shows whether funding route changes time to treatment")}

    ${sec("4. Case issues: what is holding patients up")}
    ${card("By domain", issueDimTable(s.issues_by_domain, (x) => lkl("issue_domain", x), "Domain"))}
    <div class="cma-g2">${card("Most frequent issue types (top 15)", bars(dimRows(s.issues_by_type, (x) => lkl("issue_type", x)), "#d97706"))}${card("Barrier source: who is holding the case", bars(dimRows(s.issues_by_barrier, (x) => lkl("barrier_owner", x)), "#dc2626"))}</div>
    <div class="cma-g3">${card("Patient impact", bars(dimRows(s.issues_by_impact, (x) => lkl("patient_impact", x)), "#be123c"))}${card("Who identified the issue", bars(dimRows(s.issues_by_source, (x) => lkl("issue_source", x)), "#0d9488"))}${card("Priority", bars(dimRows(s.issues_by_priority, (x) => PRIORITY_L[x] || pretty(x)), "#7c3aed"))}</div>
    <div class="cma-g2">${card("Issues by payer class", issueDimTable(s.issues_by_payer, (x) => PAYER[x] || pretty(x), "Payer"))}${card("Issues by cancer group", issueDimTable(s.issues_by_cancer, (x) => (x === "unclassified" ? "Unclassified" : lkl("cancer_group", x)), "Cancer group"))}</div>
    ${card("Issues by financial category", issueDimTable(s.issues_by_financial_cat, pretty, "Financial category"))}

    ${sec("5. Trend: last 12 months")}
    ${card("Monthly volumes", trendSvg(s.trend || []))}

    ${sec("6. Patient journey pathways")}
    <div class="cma-info">Where active patients currently sit in each funding pathway, and how long cases stay in each step. “Stalled” = same stage for ${cf("t_stalled_stage_days", 30)} days or more.</div>
    ${journeyHtml}

    ${sec("7. Incidents and quality (OVR)")}
    <div class="cma-g4">${kpi("OVR filed", num(k.ovr_filed), "in period")}${kpi("Preventable (reporter's view)", pcTxt(pc(ovrQ.preventable, ovrQ.total)), `${ovrQ.preventable ?? 0} of ${ovrQ.total ?? 0}`)}${kpi("Disclosed to patient / family", pcTxt(pc(ovrQ.disclosed_yes, ovrQ.total)), `${ovrQ.disclosed_yes ?? 0} yes · ${ovrQ.disclosed_no ?? 0} no`)}${kpi("Median time to action", hrs(ovrR.median_response_h), `${ovrR.actioned ?? 0} actioned`)}</div>
    <div class="cma-g2">${card("By harm degree", bars(dimRows(s.ovr_by_harm, (x) => HARM_L[x] || pretty(x)), "#be123c"))}${card("By incident category", bars(dimRows(s.ovr_by_category, pretty), "#be123c"))}</div>
    <div class="cma-g2">${card("By location", bars(dimRows(s.ovr_by_location, (x) => lkl("ovr_location", x)), "#9f1239"))}${card("Contributing factors", bars(dimRows(s.ovr_by_factor, (x) => lkl("ovr_factor", x)), "#9f1239"))}</div>

    ${sec("8. Data completeness (how far the figures above can be trusted)")}
    ${card("Active cases", `<table class="cma-t"><tbody>${dqRow("Cancer group not selected", dq.unclassified_cancer, dq.active_cases)}${dqRow("Cancer stage not recorded", dq.no_cancer_stage, dq.active_cases)}${dqRow("Diagnosis date not recorded", dq.no_diagnosis_date, dq.active_cases)}${dqRow("Journey stage not defined", dq.no_stage, dq.active_cases)}</tbody></table>`, `Out of ${num(dq.active_cases)} active cases. Case managers complete these on the case page; the diagnosis-to-treatment figures depend on them.`)}
    </div>`;
  }

  /* =========================================================================================
   * DAILY TRACKER
   * ========================================================================================= */
  async function daily() {
    const d = dailyDate;
    const [br, fr, vr, orr] = await Promise.all([
      rpc("cm_daily_board", { p_date: d }),
      get("cm_activity_feed", { select: "*", activity_date: `eq.${d}`, ...(dailyUser ? { actor_id: `eq.${dailyUser}` } : {}), order: "occurred_at.asc", limit: 1000 }),
      get("cm_v4_activity_feed", { select: "*", activity_date: `eq.${d}`, order: "occurred_at.asc", limit: 1000 }).catch(() => ({ data: [] })),
      get("cm_v4_outreach_feed", { select: "*", activity_date: `eq.${d}`, order: "occurred_at.asc", limit: 1000 }).catch(() => ({ data: [] })),
    ]);
    const rows = br.data || [], v4feed = [...(vr.data || []), ...(orr.data || [])];
    const feed = [...(fr.data || []), ...(dailyUser ? v4feed.filter((f) => f.actor_id === dailyUser) : v4feed)].sort((x, y) => new Date(x.occurred_at) - new Date(y.occurred_at));
    const dow = parseD(d).getUTCDay(), weekend = dow === 5 || dow === 6;
    const sum = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
    const v4Actors = new Set(v4feed.map((f) => f.actor_id));
    const idle = rows.filter((r) => !r.first_activity_at && !v4Actors.has(r.user_id));
    store.exports["case_management_daily_board_" + d] = [{ title: `Daily board ${d}`, headers: ["Name", "Role", "First activity", "Last activity", "Cases registered", "Journey entries", "Issues logged", "Actions", "Resolved", "Escalations", "OVR", "Reviews", "Minutes", "Active cases", "Open issues", "No action yet", "Follow-ups today", "Follow-ups overdue", "Response breaches", "Resolution breaches", "Escalated waiting"],
      rows: rows.map((r) => [r.full_name, r.is_case_manager ? "Case manager" : "Supervisor", fmtTime(r.first_activity_at), fmtTime(r.last_activity_at), r.cases_registered, r.journey_entries, r.issues_logged, r.actions_taken, r.issues_resolved, r.escalations, r.ovr_filed, r.reviews_done, r.minutes_logged, r.active_cases, r.open_issues, r.no_action_yet, r.followups_due_today, r.followups_overdue, r.response_breaches, r.resolution_breaches, r.escalated_waiting]) }];
    store.exports["case_management_activity_" + d] = [{ title: `Activity ${d}${dailyUser ? " — " + pname(dailyUser) : ""}`, headers: ["Time", "Person", "Event", "Case", "Patient", "Reference", "Detail", "Outcome", "Priority", "Minutes"],
      rows: feed.map((f) => [fmtTime(f.occurred_at), pname(f.actor_id), f.headline, f.case_number, f.patient_name, f.ref_no, f.detail, f.outcome, f.priority, f.minutes]) }];
    const z = (v, bad) => (v ? `<span class="${bad ? "cma-c-bad" : ""}">${v}</span>` : '<span class="cma-muted">0</span>');
    return `<div class="cma-bar-tools cma-noprint"><button class="cma-btn alt" data-act="prev">◀ Previous day</button><label>Day<input id="cmaDay" type="date" class="cma-in" value="${d}" max="${todayStr()}"></label>
      <button class="cma-btn alt" data-act="next">Next day ▶</button><button class="cma-btn alt" data-act="today">Today</button><span class="cma-sp"></span>
      <button class="cma-btn" data-act="refresh">Refresh</button>${exportBtn("case_management_daily_board_" + d, "Export board")}<button class="cma-btn alt" data-act="print" data-title="Case Management — Daily Tracker ${d}">Print</button></div>
    <div id="cmaPrint">
    <div class="cma-g6">${kpi("Cases registered", sum("cases_registered"))}${kpi("Issues logged", sum("issues_logged"))}${kpi("Actions documented", sum("actions_taken"))}${kpi("Issues resolved", sum("issues_resolved"))}${kpi("Escalations", sum("escalations"), "", sum("escalations") ? "warn" : "")}${kpi("Logged effort", `${(sum("minutes_logged") / 60).toFixed(1)} h`, `${sum("minutes_logged")} min`)}</div>
    ${weekend ? '<div class="cma-info">This day is a weekend (Friday / Saturday): no activity is expected.</div>' : idle.length ? `<div class="cma-note"><b>No recorded work on ${esc(d)}:</b> ${idle.map((r) => esc(r.full_name)).join(", ")}</div>` : '<div class="cma-info">Everyone on the team has recorded work on this day.</div>'}
    ${card("Team board", table([
      { h: "Name", f: (r) => `<a class="cma-link" data-user="${esc(r.user_id)}">${esc(r.full_name)}</a> <span class="cma-pill ${r.is_case_manager ? "cma-p-gd" : "cma-p-fr"}">${r.is_case_manager ? "CM" : "SUP"}</span>` },
      { h: "First", f: (r) => fmtTime(r.first_activity_at) }, { h: "Last", f: (r) => fmtTime(r.last_activity_at) },
      { h: "New cases", cls: "n", f: (r) => z(r.cases_registered) }, { h: "Journey", cls: "n", f: (r) => z(r.journey_entries) }, { h: "Issues logged", cls: "n", f: (r) => z(r.issues_logged) },
      { h: "Actions", cls: "n", f: (r) => z(r.actions_taken) }, { h: "Resolved", cls: "n", f: (r) => z(r.issues_resolved) }, { h: "Escal.", cls: "n", f: (r) => z(r.escalations) },
      { h: "OVR", cls: "n", f: (r) => z(r.ovr_filed) }, { h: "Reviews", cls: "n", f: (r) => z(r.reviews_done) }, { h: "Min", cls: "n", f: (r) => z(r.minutes_logged) },
    ], rows), "Work recorded on the selected day. Click a name to see exactly what that person did.")}
    ${v4DayCard(v4feed)}
    ${card("Standing position (right now)", table([
      { h: "Name", f: (r) => esc(r.full_name) }, { h: "Active cases", cls: "n", f: (r) => num(r.active_cases) }, { h: "Open issues", cls: "n", f: (r) => num(r.open_issues) },
      { h: "No action yet", cls: "n", f: (r) => z(r.no_action_yet, true) }, { h: "Follow-up today", cls: "n", f: (r) => z(r.followups_due_today) }, { h: "Follow-up overdue", cls: "n", f: (r) => z(r.followups_overdue, true) },
      { h: "Past response target", cls: "n", f: (r) => z(r.response_breaches, true) }, { h: "Past resolution target", cls: "n", f: (r) => z(r.resolution_breaches, true) }, { h: "Escalations waiting", cls: "n", f: (r) => z(r.escalated_waiting, true) },
    ], rows), "Open workload as of now (not specific to the selected day).")}
    ${card(`Activity log — ${esc(d)}${dailyUser ? " · " + esc(pname(dailyUser)) : " · whole team"}`, (dailyUser ? '<div class="cma-noprint" style="margin-bottom:6px"><a class="cma-link" data-user="">Show whole team</a></div>' : "") + table([
      { h: "Time", f: (f) => fmtTime(f.occurred_at) }, { h: "Person", f: (f) => esc(pname(f.actor_id)) },
      { h: "Event", f: (f) => { const e = EVENTS[f.event_type] || [f.event_type, "#64748b"]; return `<span class="cma-dot" style="background:${e[1]}"></span>${esc(f.headline || e[0])}`; } },
      { h: "Case", f: (f) => caseLink(f.case_id, `${f.case_number} · ${f.patient_name}`) }, { h: "Ref", f: (f) => esc(f.ref_no) },
      { h: "Detail", f: (f) => esc(f.detail) + (f.outcome ? ` <span class="cma-pill cma-p-na">${esc(pretty(f.outcome))}</span>` : "") + (f.priority ? ` <span class="cma-pill cma-p-fr">${esc(PRIORITY_L[f.priority] || f.priority)}</span>` : "") },
      { h: "Min", cls: "n", f: (f) => (f.minutes ?? "") },
    ], feed, "No recorded activity"), `${feed.length} event(s). Every entry is time-stamped by the system when it was saved.`)}
    </div>`;
  }

  /* =========================================================================================
   * NEEDS ATTENTION
   * ========================================================================================= */
  let attMgr = "";
  async function attention() {
    const [ir, cr] = await Promise.all([
      get("cm_issue_facts", { select: "id,issue_number,case_id,case_number,patient_name,case_manager_id,issue_domain,issue_type,priority,status,logged_at,first_action_at,last_action_at,sla_response_hours,sla_resolution_hours,next_follow_up_due,barrier_owner", status: "neq.resolved", order: "logged_at.asc", limit: 2000 }),
      get("cm_cases_analytics", { select: "id,case_number,patient_name,case_manager_id,payer_class,cancer_group,current_stage_no,current_stage_label,days_in_stage,last_activity_at,diagnosis_date,first_treatment_date,created_at", case_status: "eq.active", limit: 5000 }),
    ]);
    const now = Date.now(), today = todayStr();
    const mine = (x) => !attMgr || x.case_manager_id === attMgr;
    const issues = (ir.data || []).filter(mine), cases = (cr.data || []).filter(mine);
    const ago = (t) => (now - new Date(t).getTime()) / 36e5;
    const tStall = cf("t_stalled_stage_days", 30), tMon = cf("t_monitor_days", 14), tIntake = cf("t_intake_hours", 48), tx = cf("t_dx_to_tx_days", 30);
    const gp = {
      esc: issues.filter((i) => i.status === "escalated"),
      noresp: issues.filter((i) => !i.first_action_at && ago(i.logged_at) > i.sla_response_hours),
      overdue: issues.filter((i) => ago(i.logged_at) > i.sla_resolution_hours),
      fu: issues.filter((i) => i.next_follow_up_due && i.next_follow_up_due < today && i.status !== "escalated"),
      stalled: cases.filter((c) => c.current_stage_no != null && Number(c.days_in_stage) >= tStall),
      idle: cases.filter((c) => c.last_activity_at && ago(c.last_activity_at) > tMon * 24),
      nostage: cases.filter((c) => c.current_stage_no == null && ago(c.created_at) > tIntake),
      tx: cases.filter((c) => c.diagnosis_date && !c.first_treatment_date && (parseD(today) - parseD(c.diagnosis_date)) / 864e5 > tx),
    };
    const v4a = await v4Attention();
    Object.assign(gp, { v4claim: v4a.v4claim.filter(mine), v4review: v4a.v4review.filter(mine), v4svc: v4a.v4svc.filter(mine), v4inc: v4a.v4inc.filter(mine), v4out: v4a.v4out.filter(mine) });
    const vh = [
      { h: "Ref", f: (x) => esc(x.issue_number) }, { h: "Case", f: (x) => caseLink(x.case_id, `${x.case_number} · ${x.patient_name}`) }, { h: "Case manager", f: (x) => esc(pname(x.case_manager_id)) },
      { h: "Subject", f: (x) => esc(x.subject) }, { h: "Open for", cls: "n", f: (x) => hrs(ago(x.at)) }, { h: "Why it is listed", f: (x) => esc(x.flag) },
    ];
    const ih = [
      { h: "Issue", f: (x) => esc(x.issue_number) }, { h: "Case", f: (x) => caseLink(x.case_id, `${x.case_number} · ${x.patient_name}`) }, { h: "Case manager", f: (x) => esc(pname(x.case_manager_id)) },
      { h: "Type", f: (x) => esc(lkl("issue_domain", x.issue_domain) + " › " + lkl("issue_type", x.issue_type)) }, { h: "Priority", f: (x) => esc(PRIORITY_L[x.priority] || x.priority) },
      { h: "Open for", cls: "n", f: (x) => hrs(ago(x.logged_at)) }, { h: "Last action", f: (x) => (x.last_action_at ? fmtDT(x.last_action_at) : '<span class="cma-c-bad">none</span>') },
      { h: "Next follow-up", f: (x) => esc(x.next_follow_up_due || "—") },
    ];
    const ch = [
      { h: "Case", f: (x) => caseLink(x.id, `${x.case_number} · ${x.patient_name}`) }, { h: "Case manager", f: (x) => esc(pname(x.case_manager_id)) },
      { h: "Pathway", f: (x) => esc(x.payer_class === "governmental" ? "Governmental" : pretty(x.payer_class)) }, { h: "Cancer", f: (x) => esc(x.cancer_group === "unclassified" ? "—" : lkl("cancer_group", x.cancer_group)) },
      { h: "Current stage", f: (x) => esc(x.current_stage_no ? `${x.current_stage_no}. ${x.current_stage_label || ""}` : "Not defined") }, { h: "Days in stage", cls: "n", f: (x) => x.days_in_stage ?? "—" },
      { h: "Last activity", f: (x) => fmtDT(x.last_activity_at) }, { h: "Diagnosis", f: (x) => esc(x.diagnosis_date || "—") },
    ];
    const defs = [
      ["esc", "Escalated issues waiting for the supervisor", "bad", ih],
      ["noresp", "No first action, past response target", "bad", ih],
      ["overdue", "Open past resolution target", "bad", ih],
      ["fu", "Follow-up date passed with no new action", "warn", ih],
      ["stalled", `Cases stuck in the same journey stage ≥ ${tStall} days`, "warn", ch],
      ["idle", `Active cases with no recorded activity for > ${tMon} days`, "warn", ch],
      ["nostage", `Journey stage still not defined after ${tIntake} hours`, "warn", ch],
      ["tx", `Diagnosed, no first treatment recorded, > ${tx} days`, "bad", ch],
      ["v4claim", "Patient claims past their first-action or resolution target", "bad", vh],
      ["v4review", "Resolved claims waiting for the supervisor's standards review", "warn", vh],
      ["v4svc", "Open service actions past the closing target", "warn", vh],
      ["v4inc", "Supervisor incidents past their response or closing target", "bad", vh],
      ["v4out", "Patients not contacted within the 30-day cycle (day 29 and later)", "bad", vh],
    ];
    const mgrs = profiles.filter((p) => p.is_case_manager && p.is_active);
    store.exports["case_management_attention"] = defs.map(([k, t]) => ({ title: t, headers: ["Case", "Patient", "Case manager", "Reference / stage"], rows: gp[k].map((x) => [x.case_number, x.patient_name, pname(x.case_manager_id), x.issue_number || x.current_stage_label || ""]) }));
    return `<div class="cma-bar-tools cma-noprint"><label>Case manager<select id="cmaAttMgr" class="cma-in"><option value="">All case managers</option>${mgrs.map((m) => `<option value="${esc(m.id)}" ${attMgr === m.id ? "selected" : ""}>${esc(m.full_name)}</option>`).join("")}</select></label><span class="cma-sp"></span><button class="cma-btn" data-act="refresh">Refresh</button>${exportBtn("case_management_attention", "Export lists")}</div>
    <div class="cma-g4">${defs.map(([k, t, tone]) => kpi(t, gp[k].length, "", gp[k].length ? tone : "ok")).join("")}</div>
    ${defs.map(([k, t, , cols]) => `<details class="cma-det" ${gp[k].length ? "open" : ""}><summary>${esc(t)} (${gp[k].length})</summary><div>${table(cols, gp[k].slice(0, 100), "Nothing to show")}${gp[k].length > 100 ? `<div class="cma-muted" style="padding:6px">Showing first 100 of ${gp[k].length}. Export for the full list.</div>` : ""}</div></details>`).join("")}`;
  }

  /* =========================================================================================
   * SCORECARDS
   * ========================================================================================= */
  async function managers() {
    const r = await rpc("cm_manager_scorecard", { p_from: period.from, p_to: period.to });
    const rows = r.data || [], cap = cf("t_caseload_capacity", 80), minI = cf("t_min_issues", 5);
    const v4 = await v4Kpis();
    const v4By = {};
    (v4 || []).forEach((k) => (v4By[k.user_id] = k));
    rows.forEach((x) => { x.core_actor = coreActorCm(x); const k = v4By[x.manager_id]; x.v4_score = k ? v4CmScore(k) : null; x.score = blend(x.core_actor, x.v4_score); x.band = bandOf(x.score); });
    rows.sort((a, z) => (z.score ?? -1) - (a.score ?? -1));
    const w = (k, d) => cf(k, d);
    const comps = [
      ["c_resp", "First response", "resp_met", "resp_due", "w_cm_response"], ["c_res", "Resolution", "res_met", "res_due", "w_cm_resolution"],
      ["c_fu", "Follow-up kept", "fu_met", "fu_due", "w_cm_followup"], ["c_mon", "Monitoring", "mon_ok", "mon_active", "w_cm_monitoring"],
      ["c_intake", "Intake", "intake_met", "intake_due", "w_cm_intake"], ["c_backlog", "Backlog", null, null, "w_cm_backlog"], ["c_review", "Review", "review_yes", null, "w_cm_review"],
    ];
    store.exports["case_management_manager_scorecard"] = [{ title: `Case manager scorecard ${period.from} to ${period.to}`,
      headers: ["Rank", "Case manager", "Score", "Rating", "Data coverage %", "Active cases", "New cases", "Issues logged", "Actions", "Hours logged", "Open issues", "Open past target", "Avg response h", "Avg resolution h", ...comps.map((c) => c[1] + " %"), "Last activity"],
      rows: rows.map((x, i) => [i + 1, x.full_name, x.score, (BAND[x.band] || BAND.na)[0], x.coverage_pct, x.active_cases, x.new_cases, x.issues_logged, x.actions_count, (x.time_spent_min / 60).toFixed(1), x.open_issues, x.overdue_open, x.avg_response_h, x.avg_resolution_h, ...comps.map((c) => x[c[0]]), fmtDT(x.last_activity_at)]) }];
    const maxScore = 100;
    const chart = rows.filter((x) => x.score != null).map((x) => `<div class="cma-bar"><div class="cma-bl">${esc(x.full_name)}</div><div class="cma-bt"><div class="cma-bf" style="width:${(x.score / maxScore) * 100}%;background:${x.band === "excellent" ? "#059669" : x.band === "good" ? "#2563eb" : x.band === "fair" ? "#d97706" : "#dc2626"}"></div></div><div class="cma-bv">${x.score}</div></div>`).join("");
    const body = rows.map((x, i) => {
      const flags = [];
      if (x.low_volume) flags.push(`Low volume (< ${minI} issues in period): read the score with care`);
      if (x.coverage_pct != null && x.coverage_pct < 60) flags.push(`Only ${x.coverage_pct}% of the scoring weight had data`);
      if (x.active_cases > cap) flags.push(`Caseload ${x.active_cases} is above the reference capacity of ${cap}`);
      const id = "cmaD" + i;
      const detail = `<tr id="${id}" class="cma-trow-d" style="display:none"><td colspan="15"><div class="cma-g3">
        <div><b>How the score was built</b><table class="cma-t"><tbody>${comps.map(([k, l, m, d, wk]) => `<tr><td>${l}</td><td class="n">${SCORED_CM.includes(k) ? num(w(wk, 0)) + " wt" : '<span class="cma-muted">not scored</span>'}</td><td class="n">${cell(x[k], d ? x[m] : null, d ? x[d] : null)}</td><td class="cma-muted">${k === "c_backlog" ? `${x.open_issues - x.overdue_open} of ${x.open_issues} open issues within target` : k === "c_review" ? `${x.review_yes} met · ${x.review_no} not met` : `${x[m]} of ${x[d]}`}</td></tr>`).join("")}</tbody></table></div>
        <div><b>Activity in period</b><table class="cma-t"><tbody><tr><td>New cases</td><td class="n">${x.new_cases}</td></tr><tr><td>Journey updates</td><td class="n">${x.journey_updates}</td></tr><tr><td>Issues logged</td><td class="n">${x.issues_logged}</td></tr><tr><td>Actions documented</td><td class="n">${x.actions_count}</td></tr><tr><td>Effort logged</td><td class="n">${(x.time_spent_min / 60).toFixed(1)} h</td></tr><tr><td>Avg first response</td><td class="n">${hrs(x.avg_response_h)}</td></tr><tr><td>Avg resolution</td><td class="n">${hrs(x.avg_resolution_h)}</td></tr><tr><td>Issues blocked by external parties</td><td class="n">${x.ext_barrier_issues}</td></tr><tr><td>OVR filed</td><td class="n">${x.ovr_filed}</td></tr></tbody></table></div>
        <div><b>Notes</b>${flags.length ? flags.map((f) => `<div class="cma-note" style="margin-top:6px">${esc(f)}</div>`).join("") : '<div class="cma-muted" style="margin-top:6px">No data-quality warnings.</div>'}<div class="cma-muted" style="margin-top:6px">Supervisors: ${esc((x.supervisor_ids || []).map(pname).join("، ") || "—")}<br>Last recorded work: ${esc(fmtDT(x.last_activity_at))}</div><div style="margin-top:8px"><a class="cma-link cma-noprint" data-gouser="${esc(x.manager_id)}">See today's activity</a></div></div></div></td></tr>`;
      return `<tr><td class="n">${x.score == null ? "—" : i + 1}</td><td><a class="cma-link" data-toggle="${id}">${esc(x.full_name)}</a>${flags.length ? ' <span title="' + esc(flags.join(" | ")) + '">⚠</span>' : ""}</td>
        <td class="n"><b style="font-size:15px">${x.score == null ? "—" : x.score}</b></td><td>${band(x.band)}</td><td class="n">${x.coverage_pct == null ? "—" : x.coverage_pct + "%"}</td>
        <td class="n"><span class="${x.active_cases > cap ? "cma-c-bad" : ""}">${x.active_cases}</span></td><td class="n">${x.issues_logged}</td><td class="n">${x.actions_count}</td>
        ${comps.map(([k, , m, d]) => `<td class="n">${cell(x[k], d ? x[m] : null, d ? x[d] : null)}</td>`).join("")}</tr>${detail}`;
    }).join("");
    return `${periodBar(`<button class="cma-btn alt" data-act="print" data-title="Case Manager Performance Scorecard">Print / Save PDF</button>${exportBtn("case_management_manager_scorecard")}`)}
    <div id="cmaPrint">
    <div class="cma-info">Score is built ONLY from work the person actually did: issue first response, resolution and follow-up kept (weights in Settings), combined with the Action Log score (service actions, claims, incident responses). Caseload columns (Monitoring, Intake, Backlog, Review) are shown for information and are <b>not scored</b>. A person with no recorded work in the period is <b>Not rated</b>: no work never means a high score. Click a name for the breakdown. Use alongside the supervisor's case reviews and professional judgement.</div>
    ${card("Overall score", chart ? `<div class="cma-bars">${chart}</div>` : '<div class="cma-muted">No scored case managers in this period</div>', `Rating: Excellent ≥ ${cf("t_band_excellent", 90)} · Good ≥ ${cf("t_band_good", 80)} · Needs improvement ≥ ${cf("t_band_fair", 70)} · below = Unsatisfactory`)}
    ${card("Scorecard", rows.length ? `<div class="cma-scroll"><table class="cma-t"><thead><tr><th>#</th><th>Case manager</th><th>Score</th><th>Rating</th><th>Data</th><th>Active cases</th><th>Issues</th><th>Actions</th>${comps.map((c) => `<th>${c[1]}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>` : '<div class="cma-muted">No data</div>', "Component values are the share of items that met the target (hover for counts).")}
    ${v4CmCard(rows, v4)}
    </div>`;
  }

  async function supervisors() {
    const r = await rpc("cm_supervisor_scorecard", { p_from: period.from, p_to: period.to });
    const v4 = await v4Kpis();
    const rows = r.data || [];
    const v4By = {};
    (v4 || []).forEach((k) => (v4By[k.user_id] = k));
    rows.forEach((x) => {
      const k = v4By[x.supervisor_id] || v4By[x.user_id] || v4By[x.id] || (v4 || []).find((y) => y.full_name === x.full_name);
      x.core_actor = coreActorSup(x); x.v4_score = k ? v4SupScore(k) : null; x.score = blend(x.core_actor, x.v4_score); x.band = bandOf(x.score);
    });
    rows.sort((a, z) => (z.score ?? -1) - (a.score ?? -1));
    store.exports["case_management_supervisor_scorecard"] = [{ title: `Supervisor scorecard ${period.from} to ${period.to}`,
      headers: ["Supervisor", "Score", "Rating", "Data coverage %", "Team size", "Team cases", "Team score", "Escalations answered in target %", "Avg escalation response h", "Reviews done", "Reviews required", "Review coverage %", "Team at/above line %"],
      rows: rows.map((x) => [x.full_name, x.score, (BAND[x.band] || BAND.na)[0], x.coverage_pct, x.team_size, x.team_cases, x.c_team, x.c_escalation, x.avg_esc_response_h, x.reviews_done, x.reviews_required, x.c_review, x.c_consistency]) }];
    return `${periodBar(`<button class="cma-btn alt" data-act="print" data-title="Supervisor Performance Scorecard">Print / Save PDF</button>${exportBtn("case_management_supervisor_scorecard")}`)}
    <div id="cmaPrint"><div class="cma-info">Supervisor score is built ONLY from what the supervisor personally did: escalations answered within ${cf("t_escalation_hours", 24)} h, plus the Action Log work (incidents recorded and closed on target, claim reviews done). Team score, review coverage and team consistency are shown for information and are <b>not scored</b>: a supervisor is never credited or penalised for what the team or other users did. No recorded supervisor work in the period = Not rated.</div>
    ${card("Supervisor scorecard", table([
      { h: "Supervisor", f: (x) => esc(x.full_name) }, { h: "Score", cls: "n", f: (x) => `<b style="font-size:15px">${x.score == null ? "—" : x.score}</b>` }, { h: "Rating", f: (x) => band(x.band) },
      { h: "Data", cls: "n", f: (x) => (x.coverage_pct == null ? "—" : x.coverage_pct + "%") }, { h: "Team", cls: "n", f: (x) => `${x.team_size} CM · ${x.team_cases} cases` },
      { h: "Team score", cls: "n", f: (x) => cell(x.c_team) },
      { h: "Escalations in target", cls: "n", f: (x) => cell(x.c_escalation, x.esc_met, x.esc_due) }, { h: "Avg escalation response", cls: "n", f: (x) => hrs(x.avg_esc_response_h) },
      { h: "Reviews done / required", cls: "n", f: (x) => `${x.reviews_done} / ${x.reviews_required}` }, { h: "Review coverage", cls: "n", f: (x) => cell(x.c_review) },
      { h: "Team consistency", cls: "n", f: (x) => cell(x.c_consistency, x.team_at_or_above, x.team_scored) },
    ], rows, "No supervisors with data in this period"))}${v4SupCard(rows, v4)}</div>`;
  }

  /* =========================================================================================
   * SETTINGS
   * ========================================================================================= */
  async function settings() {
    await loadConfig();
    const groups = [...new Set(cfgRows.map((r) => r.grp))];
    const sumW = (g) => cfgRows.filter((r) => r.grp === g).reduce((a, r) => a + Number(r.value), 0);
    return `<div class="cma-note">Changes apply immediately to <b>all</b> figures, including past periods, because scores are calculated live from the recorded data. The starting values are reference points, not hospital policy: agree them with management before using the scores formally.</div>
    <div class="cma-g2"><div>${groups.map((g) => card(g, `<div class="cma-set">${cfgRows.filter((r) => r.grp === g).map((r) => `<label for="cfg_${esc(r.key)}">${esc(r.label)}</label><input class="cma-in" id="cfg_${esc(r.key)}" data-cfg="${esc(r.key)}" type="number" min="0" step="any" value="${esc(r.value)}">`).join("")}</div>${/weights/.test(g) ? `<div class="cma-muted" style="margin-top:6px">Weights total ${sumW(g)} (they are re-scaled automatically, so they do not need to add up to 100).</div>` : ""}`)).join("")}</div>
    <div>${card("Service levels per priority (hours)", `<div class="cma-sub">First action and resolution targets used by every response / resolution measure.</div><table class="cma-t"><thead><tr><th>Priority</th><th>First action within</th><th>Resolved within</th></tr></thead><tbody>${["critical", "high", "medium", "low"].map((p) => { const s = slaRows.find((x) => x.priority === p) || {}; return `<tr><td>${PRIORITY_L[p]}</td><td><input class="cma-in" style="width:90px" type="number" min="1" data-sla="${p}" data-f="response_hours" value="${esc(s.response_hours)}"></td><td><input class="cma-in" style="width:90px" type="number" min="1" data-sla="${p}" data-f="resolution_hours" value="${esc(s.resolution_hours)}"></td></tr>`; }).join("")}</tbody></table>`)}
    <button class="cma-btn" data-act="saveSettings">Save all changes</button> <button class="cma-btn alt" data-act="reloadCfg">Discard / reload</button></div></div>`;
  }

  async function saveSettings() {
    const hdr = { ...headers(), Prefer: "return=representation" };
    let changed = 0, failed = 0;
    for (const el of document.querySelectorAll("[data-cfg]")) {
      const k = el.dataset.cfg, v = Number(el.value);
      if (isNaN(v) || v < 0) { failed++; continue; }
      if (cfg[k] === v) continue;
      try { const r = await axios.patch(`${BASE}/rest/v1/cm_perf_config`, { value: v }, { headers: hdr, params: { key: `eq.${k}` } }); if ((r.data || []).length) changed++; else failed++; } catch (_) { failed++; }
    }
    const slaMap = {};
    document.querySelectorAll("[data-sla]").forEach((el) => { (slaMap[el.dataset.sla] ||= {})[el.dataset.f] = Number(el.value); });
    for (const [p, body] of Object.entries(slaMap)) {
      const old = slaRows.find((x) => x.priority === p) || {};
      if (!(body.response_hours > 0 && body.resolution_hours > 0)) { failed++; continue; }
      if (old.response_hours === body.response_hours && old.resolution_hours === body.resolution_hours) continue;
      try { const r = await axios.patch(`${BASE}/rest/v1/cm_priority_sla`, body, { headers: hdr, params: { priority: `eq.${p}` } }); if ((r.data || []).length) changed++; else failed++; } catch (_) { failed++; }
    }
    if (failed) toast(`${changed} saved, ${failed} could not be saved (check the values and your project-manager permission)`, "error");
    else toast(changed ? `${changed} setting(s) saved` : "No changes to save");
    await loadConfig(); render();
  }

  /* =========================================================================================
   * METHOD & STANDARDS
   * ========================================================================================= */
  async function method() {
    const wl = (k, d) => num(cf(k, d));
    return `<div class="cma-card cma-meth"><h3>How this module measures case management</h3>
    <p>The design follows the principles used by case management and quality programmes in oncology hospitals worldwide. It is <b>aligned with</b> these frameworks; it is not a certification against any of them, and every threshold is editable in Settings.</p>
    <h4>Frameworks used</h4><ul>
      <li><b>CMSA Standards of Practice for Case Management</b>: the case life-cycle (intake and assessment, planning, coordination, monitoring, transition / closure). Mapped to: case registration and journey stage at intake, issue classification, documented actions with outcome and follow-up date, monitoring of active cases, case closure with a reason and reopening with a note.</li>
      <li><b>Donabedian structure–process–outcome model</b>: process measures (timeliness, follow-through, documentation) are scored per person; outcome measures (diagnosis-to-treatment interval, issues resolved, harm events) are reported for the service.</li>
      <li><b>Balanced scorecard</b>: several weighted perspectives instead of one number, so volume alone cannot hide poor timeliness or poor documentation.</li>
      <li><b>Service-level targets by priority</b> (response and resolution hours), the same approach used in service-management practice, so urgent issues are held to tighter targets.</li>
      <li><b>Oncology timeliness indicators</b>: interval from diagnosis to first treatment (a widely used quality indicator; breast cancer is reported separately). Targets default to ${wl("t_dx_to_tx_days", 30)} / ${wl("t_dx_to_tx_max_days", 60)} days and must be confirmed with the clinical leadership.</li>
      <li><b>Patient-safety incident reporting</b> (JCI / Joint Commission-style, WHO classification principles): harm degree, near miss, sentinel event, contributing factors, disclosure, preventability. Medication errors keep the NCC MERP categories already on the OVR form.</li>
      <li><b>Case-file audit</b> (NCQA / URAC-style): the supervisor's six-item case review (assessment, plan, classification, documentation, follow-up, communication) feeds the quality component.</li>
    </ul>
    <h4>Case manager score</h4><ul>
      <li><b>Scoring rule:</b> only work the person performed is scored (first response, resolution, follow-up kept, plus the Action Log). Monitoring, Intake, Backlog and Review below are displayed but <b>not scored</b>.</li>
      <li><b>First response on target</b> (weight ${wl("w_cm_response", 20)}): issues whose first documented action came within the priority's response target, among those due.</li>
      <li><b>Resolution on target</b> (${wl("w_cm_resolution", 20)}): issues resolved within the priority's resolution target, among those due.</li>
      <li><b>Follow-up kept</b> (${wl("w_cm_followup", 15)}): follow-up dates the case manager set that were honoured with a new action within ${wl("t_followup_grace_days", 1)} day grace.</li>
      <li><b>Monitoring</b> (${wl("w_cm_monitoring", 15)}): active cases with any recorded work in the last ${wl("t_monitor_days", 14)} days.</li>
      <li><b>Intake</b> (${wl("w_cm_intake", 10)}): new cases whose journey stage was defined within ${wl("t_intake_hours", 48)} hours of registration.</li>
      <li><b>Backlog</b> (${wl("w_cm_backlog", 10)}): open issues that are not yet past their resolution target.</li>
      <li><b>Case-review result</b> (${wl("w_cm_review", 10)}): share of supervisor checklist items answered Yes (Not applicable is ignored).</li>
    </ul>
    <h4>Supervisor score</h4><ul>
      <li><b>Scoring rule:</b> only what the supervisor personally did is scored (escalations answered, Action Log work). Team performance, review coverage and team consistency below are displayed but <b>not scored</b>.</li>
      <li><b>Team performance</b> (${wl("w_sup_team", 40)}): case-weighted average of the team's scores.</li>
      <li><b>Escalations answered</b> (${wl("w_sup_escalation", 20)}): escalated issues where the supervisor acted within ${wl("t_escalation_hours", 24)} hours.</li>
      <li><b>Case-review coverage</b> (${wl("w_sup_review", 25)}): reviews done against ${wl("t_reviews_per_cm_month", 4)} per case manager per 30 days.</li>
      <li><b>Team consistency</b> (${wl("w_sup_consistency", 15)}): share of the team at or above the “Needs improvement” line.</li>
    </ul>
    <h4>Action Log score (service actions, patient claims, supervisor incidents)</h4><ul>
      <li><b>Case manager Action Log score</b>: average of service actions closed within ${wl("t_action_close_hours", 48)} h, patient claims meeting the standard (first action and resolution within target; a partial result counts as half), and supervisor incidents answered within the priority's response target. Components with nothing to measure are ignored; a person with no recorded work in the period is <b>Not rated</b> (never 100).</li>
      <li><b>Supervisor Action Log score</b>: average of incidents the supervisor recorded and closed on target and claim reviews the supervisor personally did. Team results are not credited to the supervisor.</li>
      <li><b>Patient contact (30 days)</b>: every active patient must be contacted by outbound call or WhatsApp at least every ${wl("t_outreach_days", 30)} days (the case manager is alerted from day ${wl("t_outreach_alert_days", 29)}). The contact score is the average of coverage (share of the person's active patients contacted within the cycle, right now) and timeliness (share of contacts made within the cycle of the previous contact). A contact where the patient could not be reached does not reset the clock. It is shown for information and is not part of any score, because it measures the caseload rather than work performed.</li>
      <li><b>Combined score</b>: core score x (100 - ${wl("w_v4_blend", 25)})% + Action Log score x ${wl("w_v4_blend", 25)}% (the weight is editable in Settings). Action Log figures are credited to the user who actually performed the action (recorded, logged, answered, resolved or reviewed it), never to the case's case manager by default: a case manager who did nothing gets no Action Log figures.</li>
    </ul>
    <h4>Reading the numbers responsibly</h4><ul>
      <li>A case manager with very few issues in the period is flagged <b>Low volume</b>; the score is shown but is less reliable.</li>
      <li>The <b>Data</b> column shows how much of the scoring weight actually had data behind it.</li>
      <li>Case managers are credited for what is recorded. Complete, honest documentation is therefore part of the measurement, and the Needs Attention tab shows where records look stale.</li>
      <li>Issues blocked by funders or other departments are labelled by <b>barrier source</b>, so delays outside the case manager's control can be seen and escalated rather than counted as personal failure.</li>
      <li>All days are Cairo calendar days; the weekend (Friday / Saturday) is not counted as missing activity on the Daily Tracker.</li>
    </ul></div>`;
  }

  /* =========================================================================================
   * ACTION LOG KPIs (service actions, patient claims, supervisor incidents)
   * Numbers come from cm_v4_kpis() so the data-entry module, this module and the database all agree.
   * ========================================================================================= */
  const REC_L_EN = { admitted_service: "Admitted for a service", instruction: "Instruction / general guidance given", patient_explanation: "Patient explanation (not an incident)", request_fulfilled: "Patient request fulfilled", follow_up_call: "Follow-up call", other: "Other (not an incident)" };
  const CLAIM_L_EN = { financial_coverage: "Financial coverage / approval", appointment_delay: "Appointment delay", medication_access: "Medication access", investigation: "Investigation / scan / lab", documents: "Documents / reports", transport_accom: "Transport / accommodation", staff_behavior: "Staff behaviour", billing: "Billing / payment", information: "Information / guidance needed", other: "Other" };
  const SUP_L_EN = { handling_delay: "Delay in handling the case", no_followup: "No follow-up", documentation: "Documentation problem", communication: "Communication problem", wrong_info: "Wrong information given", policy: "Policy non-compliance", patient_complaint: "Patient complaint about the case", other: "Other" };
  const catLbl = (list, map, k) => lk.find((r) => r.list_key === list && r.code === k)?.label || map[k] || pretty(k);
  const sc1 = (v) => (v == null || isNaN(v) ? "—" : Number(v).toFixed(1));
  const avgNN = (xs) => { const v = xs.filter((x) => x != null && !isNaN(x)).map(Number); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  // same three components as the in-module score (case-management.js v4Score): partial claim = half
  // A score only counts as much as the work behind it: min(1, actions / N) shrinks scores built on a handful of actions (N editable: min_actions_full_score, default 20).
  const minAct = () => Math.max(1, cf("min_actions_full_score", 20));
  const vol = (n) => Math.min(1, Math.max(0, Number(n) || 0) / minAct());
  const cmActs = (k) => (Number(k.sa_logged) || 0) + (Number(k.cl_total) || 0) + (Number(k.ir_total) || 0);
  const supActs = (k) => (Number(k.is_total) || 0) + (Number(k.cr_reviewed) || 0);
  const v4CmScore = (k) => { const s = avgNN([k.c_actions, k.c_claims, k.c_inc_resp]), n = cmActs(k); return s == null || n === 0 ? null : s * vol(n); }; // only work the person performed, weighted by how much of it there is
  const v4SupScore = (k) => { const s = avgNN([k.c_inc_follow, k.c_claim_review]), n = supActs(k); return s == null || n === 0 ? null : s * vol(n); }; // only what the supervisor personally did, weighted by volume
  const blend = (core, v4) => {
    const w = cf("w_v4_blend", 25) / 100;
    if (core == null && v4 == null) return null;
    if (v4 == null) return Number(core);
    if (core == null) return v4;
    return (1 - w) * Number(core) + w * v4;
  };
  const bandOf = (sc) => (sc == null ? "na" : sc >= cf("t_band_excellent", 90) ? "excellent" : sc >= cf("t_band_good", 80) ? "good" : sc >= cf("t_band_fair", 70) ? "fair" : "poor");
  // Issue-handling score of a case manager: ONLY components that measure work the person performed (first response, resolution, follow-up kept).
  // Caseload based components (monitoring, intake, backlog, review) are displayed but never scored. No issue work at all -> null (Not rated), never 100.
  const SCORED_CM = ["c_resp", "c_res", "c_fu"];
  const coreActorCm = (x) => {
    if (!(Number(x.issues_logged) > 0 || Number(x.actions_count) > 0)) return null;
    const parts = [["c_resp", "w_cm_response", 20], ["c_res", "w_cm_resolution", 20], ["c_fu", "w_cm_followup", 15]].filter(([k]) => x[k] != null);
    const wt = parts.reduce((a, [, wk, d]) => a + cf(wk, d), 0);
    return wt > 0 ? (parts.reduce((a, [k, wk, d]) => a + Number(x[k]) * cf(wk, d), 0) / wt) * vol((Number(x.issues_logged) || 0) + (Number(x.actions_count) || 0)) : null;
  };
  // Supervisor: only escalations the supervisor personally answered count; team results are never credited.
  const coreActorSup = (x) => (Number(x.esc_met) > 0 && x.c_escalation != null ? Number(x.c_escalation) * vol(x.esc_met) : null);

  /* ---- ACTOR-BASED Action Log KPIs ----
   * Every figure is credited to the user who actually performed the action (recorded_by / logged_by / action_by / reviewed_by),
   * NOT to the case manager the case belongs to. A case manager who did nothing gets nothing; a supervisor who did the work gets it.
   *  - service action: credited to the user who recorded it (close-on-target measured on it)
   *  - patient claim: "logged" to who logged it; the standards result goes to who resolved it (or, while open and past target, to who last acted on it)
   *  - supervisor incident: "recorded" to the recorder; the response on target goes to the first user who responded
   *  - claim review: credited to the reviewer
   * Team (tm_*) and patient-contact (o_*) figures still come from the database function. */
  const cairoDay = (t) => (t ? new Date(t).toLocaleDateString("en-CA", tzOpt) : null);
  const inPer = (t) => { const d = cairoDay(t); return !!d && d >= period.from && d <= period.to; };
  const hBetween = (a, b) => (new Date(b) - new Date(a)) / 36e5;
  const hSince = (t) => (Date.now() - new Date(t).getTime()) / 36e5;
  async function getAllRows(path, params = {}, step = 1000) {
    let out = [];
    for (let off = 0; ; off += step) {
      const d = (await get(path, { ...params, limit: step, offset: off })).data || [];
      out = out.concat(d);
      if (d.length < step) break;
    }
    return out;
  }
  const ZERO = () => ({ sa_logged: 0, sa_met: 0, sa_due: 0, sa_open: 0, cl_total: 0, cl_meets: 0, cl_partial: 0, cl_evaluated: 0, cl_overdue: 0, ir_total: 0, ir_met: 0, ir_due: 0, is_total: 0, is_met: 0, is_due: 0, is_open: 0, cr_reviewed: 0, cr_resolved: 0 });
  async function actorStats() {
    // these five tables are read in full (every page, every column): keep them for 3 minutes instead of re-reading on each tab change
    if (!actorCache || Date.now() - actorCache.t > 180000) {
      actorCache = { t: Date.now(), d: await Promise.all([
        getAllRows("cm_action_log", { select: "*", order: "id.asc" }),
        getAllRows("cm_patient_claims", { select: "*", order: "id.asc" }),
        getAllRows("cm_claim_actions", { select: "*", order: "id.asc" }),
        getAllRows("cm_sup_incidents", { select: "*", order: "id.asc" }),
        getAllRows("cm_sup_incident_actions", { select: "*", order: "id.asc" }),
        rpc("cm_v4_targets", {}).then((r) => r.data).catch(() => null),
      ]) };
    }
    const [acts, claims, cacts, incs, iacts, tg] = actorCache.d;
    const med = slaRows.find((x) => x.priority === "medium") || { response_hours: 24, resolution_hours: 72 };
    const T = { claimFirst: tg?.claim_first ?? med.response_hours, claimRes: tg?.claim_resolve ?? med.resolution_hours, svcClose: tg?.svc_close ?? cf("t_action_close_hours", 48) };
    const sla = (p) => slaRows.find((x) => x.priority === p) || med;
    const U = {}, u = (id) => (id ? (U[id] ||= ZERO()) : null);
    const byClaim = {}, byInc = {};
    cacts.forEach((a) => (byClaim[a.claim_id] ||= []).push(a));
    iacts.forEach((a) => (byInc[a.incident_id] ||= []).push(a));
    const asc = (xs) => xs.slice().sort((a, b) => new Date(a.action_at) - new Date(b.action_at));

    acts.filter((a) => inPer(a.recorded_at)).forEach((a) => {
      const o = u(a.recorded_by); if (!o) return;
      const open = a.status === "open", late = open && hSince(a.recorded_at) > T.svcClose;
      o.sa_logged++;
      if (open) o.sa_open++;
      if (!open) { o.sa_due++; if (hBetween(a.recorded_at, a.closed_at) <= T.svcClose) o.sa_met++; }
      else if (late) o.sa_due++;
    });

    claims.forEach((cl) => {
      const list = asc(byClaim[cl.id] || []);
      if (inPer(cl.raised_at)) { const lg = u(cl.logged_by); if (lg) lg.cl_total++; }
      if (cl.reviewed_by && inPer(cl.reviewed_at)) u(cl.reviewed_by).cr_reviewed++;
      if (cl.status === "resolved" && !cl.review_result && cl.supervisor_id && inPer(cl.resolved_at)) u(cl.supervisor_id).cr_resolved++;
      if (!inPer(cl.raised_at)) return;
      const open = cl.status === "open", past = open && hSince(cl.raised_at) > T.claimRes;
      if (!(cl.status === "resolved" || past)) return;
      const last = list[list.length - 1];
      const actor = cl.status === "resolved" ? ([...list].reverse().find((a) => a.outcome === "resolved") || last)?.action_by || cl.logged_by : last?.action_by;
      const o = u(actor); if (!o) return; // nobody acted on an overdue claim: it is not credited to anyone's KPI
      const firstOk = cl.first_action_at && hBetween(cl.raised_at, cl.first_action_at) <= T.claimFirst;
      const resOk = cl.resolved_at && hBetween(cl.raised_at, cl.resolved_at) <= T.claimRes;
      const state = cl.review_result ? cl.review_result : cl.status === "resolved" ? (firstOk && resOk ? "meets" : firstOk || resOk ? "partial" : "not") : "not";
      o.cl_evaluated++;
      if (state === "meets") o.cl_meets++; else if (state === "partial") o.cl_partial++;
      if (past) o.cl_overdue++;
    });

    incs.filter((i) => inPer(i.recorded_at)).forEach((i) => {
      const s = sla(i.priority), o = u(i.recorded_by), open = i.status === "open";
      if (o) {
        o.is_total++;
        if (open) o.is_open++;
        if (!open) { o.is_due++; if (hBetween(i.recorded_at, i.closed_at) <= s.resolution_hours) o.is_met++; }
        else if (hSince(i.recorded_at) > s.resolution_hours) o.is_due++;
      }
      if (i.first_response_at) {
        const list = asc(byInc[i.id] || []);
        const first = list.find((a) => a.by_role !== "supervisor") || list[0];
        const r = u(first?.action_by);
        if (r) { r.ir_total++; r.ir_due++; if (hBetween(i.recorded_at, i.first_response_at) <= s.response_hours) r.ir_met++; }
      }
    });
    return U;
  }

  async function v4Kpis() {
    try {
      const rows = (await rpc("cm_v4_kpis", { p_from: period.from, p_to: period.to })).data || [];
      const A = await actorStats(), p = (m, d) => (d > 0 ? (100 * m) / d : null);
      const byId = {};
      rows.forEach((k) => (byId[k.user_id] = k));
      Object.keys(A).forEach((id) => {
        if (byId[id]) return;
        const pr = profiles.find((x) => x.id === id) || {};
        const k = { user_id: id, full_name: pr.full_name || "Unknown user", is_case_manager: !!pr.is_case_manager, is_supervisor: !!pr.is_case_manager_supervisor };
        rows.push(k); byId[id] = k;
      });
      rows.forEach((k) => {
        Object.assign(k, ZERO(), A[k.user_id] || {}); // replaces the case-owner based figures with the actor based ones
        k.c_actions = p(k.sa_met, k.sa_due);
        k.c_claims = p(k.cl_meets + 0.5 * k.cl_partial, k.cl_evaluated);
        k.c_inc_resp = p(k.ir_met, k.ir_due);
        k.c_inc_follow = p(k.is_met, k.is_due);
        k.cr_resolved += k.cr_reviewed; // resolved claims this person had to review (done + still waiting)
        k.c_claim_review = p(k.cr_reviewed, k.cr_resolved);
      });
      try {
        const o = (await rpc("cm_v4_outreach_kpis", { p_from: period.from, p_to: period.to })).data || [], by = {};
        o.forEach((x) => { by[x.user_id] = x; });
        rows.forEach((k) => Object.assign(k, by[k.user_id] || {}));
      } catch (_) { /* patch3 not applied: the patient contact columns stay empty */ }
      return rows;
    } catch (_) { return null; }
  }
  const v4Missing = (t) => card(t, '<div class="cma-muted">Not available yet. Run case_management_v4_patch1.sql and case_management_v4_patch2.sql in the database, then reload.</div>');

  function v4PeopleCard(v4) {
    if (v4 == null) return v4Missing("Action Log by person");
    const list = v4.map((k) => ({ k, cm: k.is_case_manager ? v4CmScore(k) : null, sup: k.is_supervisor ? v4SupScore(k) : null }));
    store.exports.case_management_actionlog_people = [{ title: `Action Log by person ${period.from} to ${period.to}`, headers: ["Name", "Role", "Service actions logged", "Closed on target %", "Claims", "Standards %", "Incidents received", "Response on target %", "Incidents recorded", "Closed on target % (supervisor)", "Case manager Action Log score", "Supervisor Action Log score"],
      rows: list.map(({ k, cm, sup }) => [k.full_name, [k.is_case_manager ? "Case manager" : "", k.is_supervisor ? "Supervisor" : ""].filter(Boolean).join(" + "), k.sa_logged, k.c_actions, k.cl_total, k.c_claims, k.ir_total, k.c_inc_resp, k.is_total, k.c_inc_follow, cm, sup]) }];
    return card("Action Log by person", table([
      { h: "Name", f: ({ k }) => esc(k.full_name) },
      { h: "Role", f: ({ k }) => esc([k.is_case_manager ? "CM" : "", k.is_supervisor ? "SUP" : ""].filter(Boolean).join(" + ")) },
      { h: "Service actions", cls: "n", f: ({ k }) => num(k.sa_logged) },
      { h: "Closed on target", cls: "n", f: ({ k }) => cell(k.c_actions, k.sa_met, k.sa_due) },
      { h: "Claims", cls: "n", f: ({ k }) => num(k.cl_total) },
      { h: "Claims meeting standards", cls: "n", f: ({ k }) => cell(k.c_claims, k.cl_meets, k.cl_evaluated) },
      { h: "Incidents received", cls: "n", f: ({ k }) => num(k.ir_total) },
      { h: "Incident response on target", cls: "n", f: ({ k }) => cell(k.c_inc_resp, k.ir_met, k.ir_due) },
      { h: "Incidents recorded", cls: "n", f: ({ k }) => num(k.is_total) },
      { h: "Incidents closed on target", cls: "n", f: ({ k }) => cell(k.c_inc_follow, k.is_met, k.is_due) },
      { h: "Patient contacts within 30 days", cls: "n", f: ({ k }) => cell(k.c_cov, k.o_covered, k.o_active) },
      { h: "Case manager score", cls: "n", f: ({ cm }) => `<b>${sc1(cm)}</b>` },
      { h: "Supervisor score", cls: "n", f: ({ sup }) => `<b>${sc1(sup)}</b>` },
    ], list, "No data in this period"), "Every figure is credited to the user who actually performed the action, not to the case's case manager. A partial claim counts as half. Components with nothing to measure are ignored.") + `<div class="cma-noprint" style="margin-bottom:14px">${exportBtn("case_management_actionlog_people")}</div>`;
  }

  function v4CmCard(rows, v4) {
    if (v4 == null) return v4Missing("Action Log KPIs and combined score");
    const core = {};
    (rows || []).forEach((x) => { core[x.manager_id] = x.core_actor; });
    const did = (k) => [k.sa_logged, k.cl_total, k.cl_evaluated, k.ir_total].some((n) => Number(n) > 0); // anyone who actually did the work is listed, whatever their role flag
    const list = v4.filter((k) => k.is_case_manager || did(k)).map((k) => { const s4 = v4CmScore(k), s3 = core[k.user_id] ?? null; return { k, s4, s3, c: blend(s3, s4) }; }).sort((a, b) => (b.c ?? -1) - (a.c ?? -1));
    store.exports.case_management_cm_actionlog = [{ title: `Case manager Action Log KPIs ${period.from} to ${period.to}`, headers: ["Case manager", "Service actions logged", "Closed on target %", "Open service actions", "Claims", "Standards %", "Open claims past target", "Incidents received", "Response on target %", "Action Log score", "Core score", "Combined score"],
      rows: list.map(({ k, s4, s3, c }) => [k.full_name, k.sa_logged, k.c_actions, k.sa_open, k.cl_total, k.c_claims, k.cl_overdue, k.ir_total, k.c_inc_resp, s4, s3, c]) }];
    const w = cf("w_v4_blend", 25);
    return card("Action Log KPIs and combined score", table([
      { h: "Case manager", f: ({ k }) => esc(k.full_name) },
      { h: "Service actions", cls: "n", f: ({ k }) => num(k.sa_logged) },
      { h: "Closed on target", cls: "n", f: ({ k }) => cell(k.c_actions, k.sa_met, k.sa_due) },
      { h: "Open", cls: "n", f: ({ k }) => num(k.sa_open) },
      { h: "Claims", cls: "n", f: ({ k }) => num(k.cl_total) },
      { h: "Meeting standards", cls: "n", f: ({ k }) => cell(k.c_claims, k.cl_meets, k.cl_evaluated) },
      { h: "Patients overdue for contact", cls: "n", f: ({ k }) => (k.o_overdue ? `<span class="cma-c-bad">${k.o_overdue}</span>` : (k.o_active == null ? "—" : "0")) },
      { h: "Contacts within 30 days", cls: "n", f: ({ k }) => cell(k.c_cov, k.o_covered, k.o_active) },
      { h: "Contacts on time", cls: "n", f: ({ k }) => cell(k.c_ontime, k.o_ontime, k.o_contacts) },
      { h: "Open claims past target", cls: "n", f: ({ k }) => (k.cl_overdue ? `<span class="cma-c-bad">${k.cl_overdue}</span>` : "0") },
      { h: "Incident response on target", cls: "n", f: ({ k }) => cell(k.c_inc_resp, k.ir_met, k.ir_due) },
      { h: "Action Log score", cls: "n", f: ({ s4 }) => sc1(s4) },
      { h: "Core score", cls: "n", f: ({ s3 }) => sc1(s3) },
      { h: "Combined score", cls: "n", f: ({ c }) => `<b style="font-size:15px">${sc1(c)}</b>` },
    ], list, "No case managers"), `Combined score = core score x ${100 - w}% + Action Log score x ${w}% (weight editable in Settings). Action Log score = average of service actions closed on target, claims meeting the standard and supervisor incidents answered on target.`) + `<div class="cma-noprint" style="margin-bottom:14px">${exportBtn("case_management_cm_actionlog")}</div>`;
  }

  function v4SupCard(rows, v4) {
    if (v4 == null) return v4Missing("Supervisor Action Log KPIs and combined score");
    const core = {};
    (rows || []).forEach((x) => { const sc = x.core_actor; core[x.supervisor_id || x.user_id || x.id || x.full_name] = sc; core["n:" + x.full_name] = sc; });
    const list = v4.filter((k) => k.is_supervisor || [k.is_total, k.cr_reviewed].some((n) => Number(n) > 0)).map((k) => { const s4 = v4SupScore(k), s3 = core[k.user_id] ?? core["n:" + k.full_name] ?? null; return { k, s4, s3, c: blend(s3, s4), team: k.tm_cl_evaluated > 0 ? (100 * (Number(k.tm_cl_meets) + 0.5 * Number(k.tm_cl_partial))) / k.tm_cl_evaluated : null }; }).sort((a, b) => (b.c ?? -1) - (a.c ?? -1));
    store.exports.case_management_sup_actionlog = [{ title: `Supervisor Action Log KPIs ${period.from} to ${period.to}`, headers: ["Supervisor", "Incidents recorded", "Closed on target %", "Open incidents recorded", "Team claims evaluated", "Team claims meeting standards %", "Claim reviews %", "Team open service actions", "Team open incidents", "Action Log score", "Core score", "Combined score"],
      rows: list.map(({ k, s4, s3, c, team }) => [k.full_name, k.is_total, k.c_inc_follow, k.is_open, k.tm_cl_evaluated, team, k.c_claim_review, k.tm_sa_open, k.tm_inc_open, s4, s3, c]) }];
    const w = cf("w_v4_blend", 25);
    return card("Supervisor Action Log KPIs and combined score", table([
      { h: "Supervisor", f: ({ k }) => esc(k.full_name) },
      { h: "Incidents recorded", cls: "n", f: ({ k }) => num(k.is_total) },
      { h: "Closed on target", cls: "n", f: ({ k }) => cell(k.c_inc_follow, k.is_met, k.is_due) },
      { h: "Still open", cls: "n", f: ({ k }) => num(k.is_open) },
      { h: "Team claims meeting standards (not scored)", cls: "n", f: ({ k, team }) => cell(team, k.tm_cl_meets, k.tm_cl_evaluated) },
      { h: "Claim reviews done", cls: "n", f: ({ k }) => cell(k.c_claim_review, k.cr_reviewed, k.cr_resolved) },
      { h: "Team patients contacted within 30 days (not scored)", cls: "n", f: ({ k }) => cell(k.c_team_outreach, k.tm_covered, k.tm_active) },
      { h: "Team open service actions", cls: "n", f: ({ k }) => num(k.tm_sa_open) },
      { h: "Team open incidents", cls: "n", f: ({ k }) => num(k.tm_inc_open) },
      { h: "Action Log score", cls: "n", f: ({ s4 }) => sc1(s4) },
      { h: "Core score", cls: "n", f: ({ s3 }) => sc1(s3) },
      { h: "Combined score", cls: "n", f: ({ c }) => `<b style="font-size:15px">${sc1(c)}</b>` },
    ], list, "No supervisors"), `Combined score = core score x ${100 - w}% + Action Log score x ${w}%. Action Log score = average of: incidents the supervisor recorded and closed on target, claim reviews done on the team's resolved claims. Team columns are information only and are not scored.`) + `<div class="cma-noprint" style="margin-bottom:14px">${exportBtn("case_management_sup_actionlog")}</div>`;
  }

  function v4DayCard(feed) {
    const key = { action_logged: "a", action_closed: "ac", claim_logged: "c", claim_action: "ca", claim_review: "cr", sup_incident: "i", sup_incident_action: "ia", outreach_contact: "oc" };
    const by = {};
    (feed || []).forEach((f) => { const k = key[f.event_type]; if (!k) return; const o = (by[f.actor_id] ||= { a: 0, ac: 0, c: 0, ca: 0, cr: 0, i: 0, ia: 0, oc: 0 }); o[k]++; });
    const rows = Object.entries(by).map(([id, o]) => ({ id, ...o }));
    const z = (v) => (v ? v : '<span class="cma-muted">0</span>');
    return card("Action Log activity on this day", table([
      { h: "Person", f: (r) => esc(pname(r.id)) },
      { h: "Service actions logged", cls: "n", f: (r) => z(r.a) }, { h: "Service actions closed", cls: "n", f: (r) => z(r.ac) },
      { h: "Claims logged", cls: "n", f: (r) => z(r.c) }, { h: "Claim actions", cls: "n", f: (r) => z(r.ca) }, { h: "Claim reviews", cls: "n", f: (r) => z(r.cr) },
      { h: "Incidents recorded", cls: "n", f: (r) => z(r.i) }, { h: "Incident actions", cls: "n", f: (r) => z(r.ia) }, { h: "Patient contacts", cls: "n", f: (r) => z(r.oc) },
    ], rows, "No Action Log activity on this day"), "Service actions, patient claims and supervisor incidents recorded on the selected day (also listed in the activity log below).");
  }

  async function v4Attention() {
    const out = { v4claim: [], v4review: [], v4svc: [], v4inc: [], v4out: [] };
    try {
      const [k, a, i] = await Promise.all([
        get("cm_v4_claims_v", { select: "*", status: "in.(open,resolved)", limit: 3000 }),
        get("cm_v4_actions_v", { select: "*", status: "eq.open", limit: 3000 }),
        get("cm_v4_incidents_v", { select: "*", status: "eq.open", limit: 3000 }),
      ]);
      const ago = (t) => (Date.now() - new Date(t).getTime()) / 36e5;
      (k.data || []).forEach((x) => {
        const base = { case_id: x.case_id, case_number: x.case_number, patient_name: x.patient_name, case_manager_id: x.case_manager_id, issue_number: x.claim_number, subject: catLbl("claim_category", CLAIM_L_EN, x.category), at: x.raised_at };
        if (x.status === "open") {
          const h = ago(x.raised_at), noFirst = !x.first_action_at && h > x.t_first_hours;
          if (noFirst || h > x.t_resolve_hours) out.v4claim.push({ ...base, flag: noFirst ? "No first action within target" : "Past resolution target" });
        } else if (!x.review_result && x.supervisor_id && x.supervisor_id !== x.case_manager_id) out.v4review.push({ ...base, flag: "Resolved, awaiting supervisor review" });
      });
      (a.data || []).forEach((x) => {
        if (ago(x.recorded_at) > x.t_close_hours) out.v4svc.push({ case_id: x.case_id, case_number: x.case_number, patient_name: x.patient_name, case_manager_id: x.case_manager_id, issue_number: x.action_number, subject: `${REC_L_EN[x.record_type] || pretty(x.record_type)}${x.service_name ? " · " + x.service_name : ""}`, at: x.recorded_at, flag: "Closing target exceeded" });
      });
      (i.data || []).forEach((x) => {
        const h = ago(x.recorded_at), lateR = !x.first_response_at && h > x.t_response_hours;
        if (lateR || h > x.t_close_hours) out.v4inc.push({ case_id: x.case_id, case_number: x.case_number, patient_name: x.patient_name, case_manager_id: x.case_manager_id, issue_number: x.incident_number, subject: `${catLbl("sup_incident_category", SUP_L_EN, x.category)} · ${PRIORITY_L[x.priority] || x.priority}`, at: x.recorded_at, flag: lateR ? "Response target missed" : "Closing target exceeded" });
      });
    } catch (_) { /* Action Log views not available: the other lists still work */ }
    try {
      const o = await get("cm_v4_outreach_v", { select: "*", state: "in.(due_soon,overdue)", limit: 3000 });
      (o.data || []).map((x) => { if (x.cx_state != null) { x.state = x.cx_state; x.ref_at = x.cx_last_activity_at || x.ref_at; } return x; }).forEach((x) => out.v4out.push({ case_id: x.case_id, case_number: x.case_number, patient_name: x.patient_name, case_manager_id: x.case_manager_id, issue_number: x.case_number, subject: x.patient_phone || "—", at: x.ref_at, flag: x.state === "overdue" ? "No contact or action for 30+ days" : "Contact due now (day 29 and later)" }));
    } catch (_) { /* patch3 not applied */ }
    return out;
  }


  /* ---------------- PowerPoint export: every analysed tab, zeros removed ---------------- */
  function loadPptxLib() {
    if (window.PptxGenJS) return Promise.resolve();
    return new Promise((res, rej) => { const sc = document.createElement("script"); sc.src = "https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js"; sc.onload = res; sc.onerror = () => rej(new Error("Could not load the PowerPoint library (internet access needed)")); document.head.appendChild(sc); });
  }
  async function exportPptx(btn) {
    const old = btn ? btn.textContent : "";
    const busy = (t) => { if (btn) { btn.disabled = t != null; btn.textContent = t ?? old; } };
    const savedExports = store.exports;
    try {
      busy("Collecting data…");
      await loadPptxLib();
      await boot();
      // run every analysing tab so each one fills its own export blocks, then gather them
      const tabsDef = [["Outcomes Overview", overview], ["Action Log", actionlog], ["Case Manager Scorecard", managers], ["Supervisor Scorecard", supervisors], ["Needs Attention", attention]];
      const sections = [];
      for (const [name, fn] of tabsDef) {
        store.exports = {};
        try { await fn(); } catch (_) { continue; }
        const blocks = [];
        Object.values(store.exports).forEach((arr) => (arr || []).forEach((bl) => blocks.push(bl)));
        sections.push({ name, blocks });
      }
      store.exports = savedExports;
      busy("Building slides…");
      // ---- zero / empty cleaning ----
      const NUM = /^-?\d+(\.\d+)?%?$/;
      const isNum = (v) => typeof v === "number" ? !isNaN(v) : typeof v === "string" && NUM.test(v.trim());
      const toNum = (v) => (typeof v === "number" ? v : parseFloat(String(v).replace("%", "")));
      const empty = (v) => v == null || v === "" || v === "—" || v === "-" || (isNum(v) && toNum(v) === 0);
      const ID_H = /stage|^#|number|no\.|\bid\b|pathway|label|phase/i;
      const clean = (bl) => {
        let heads = bl.headers.slice(), rows = bl.rows.map((r) => r.slice());
        // drop numeric columns that hold only zeros / blanks
        const keep = heads.map((h, c) => { const vals = rows.map((r) => r[c]); const numeric = vals.some(isNum) && !vals.some((v) => v != null && v !== "" && v !== "—" && !isNum(v)); return !(numeric && vals.every(empty)) || c === 0; });
        heads = heads.filter((_, c) => keep[c]); rows = rows.map((r) => r.filter((_, c) => keep[c]));
        // drop rows with no real figure (identifier columns are ignored)
        const measure = heads.map((h, c) => c > 0 && !ID_H.test(h) && rows.some((r) => isNum(r[c])));
        if (measure.some(Boolean)) rows = rows.filter((r) => r.some((v, c) => measure[c] && isNum(v) && toNum(v) !== 0));
        else rows = rows.filter((r) => r.some((v) => !empty(v)));
        return { title: bl.title, headers: heads, rows };
      };
      const fmt = (v) => (v == null || v === "" ? "—" : typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(1)) : String(v).length > 60 ? String(v).slice(0, 58) + "…" : String(v));
      const cleaned = sections.map((sec) => ({ name: sec.name, blocks: sec.blocks.map(clean).filter((bl) => bl.rows.length && bl.headers.length > 1) })).filter((sec) => sec.blocks.length);
      if (!cleaned.length) { alert("Nothing to present: no figures other than zero in this period. Choose a wider period (e.g. All time) and try again."); return; }

      const NAVY = "1F3A5F", ACC = "2E86AB", GREY = "5A6B7F", LINE = "D0D7E2", F = "Calibri";
      const pptx = new window.PptxGenJS(); pptx.layout = "LAYOUT_WIDE"; pptx.title = "Case Management Analytics Report";
      const per = `${period.from} to ${period.to}`;
      const head = (sl, t, sub) => { sl.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.9, fill: { color: NAVY } }); sl.addText(t, { x: 0.5, y: 0.12, w: 12.3, h: 0.66, fontSize: 22, bold: true, color: "FFFFFF", fontFace: F, fit: "shrink" }); if (sub) sl.addText(sub, { x: 0.5, y: 0.95, w: 12.3, h: 0.35, fontSize: 12, color: GREY, fontFace: F }); };
      const hdr = (arr) => arr.map((t) => ({ text: String(t), options: { bold: true, color: "FFFFFF", fill: { color: NAVY }, fontSize: 11, align: "center", valign: "middle" } }));
      // title
      let sl = pptx.addSlide(); sl.background = { color: NAVY };
      sl.addText("Case Management Analytics Report", { x: 0.7, y: 2.4, w: 12, h: 1, fontSize: 40, bold: true, color: "FFFFFF", fontFace: F });
      sl.addText(`Period: ${per}`, { x: 0.7, y: 3.5, w: 12, h: 0.5, fontSize: 20, color: "BFD7EA", fontFace: F });
      sl.addText(`Generated ${todayStr()} · figures equal to zero are left out`, { x: 0.7, y: 4.1, w: 12, h: 0.4, fontSize: 14, color: "BFD7EA", fontFace: F });
      // contents
      sl = pptx.addSlide(); head(sl, "Contents", per);
      sl.addText(cleaned.map((sec) => ({ text: `${sec.name}  ·  ${sec.blocks.length} table${sec.blocks.length > 1 ? "s" : ""}`, options: { bullet: true, breakLine: true } })), { x: 0.8, y: 1.6, w: 11.5, h: 5, fontSize: 20, color: "222222", fontFace: F, paraSpaceAfter: 12 });
      // sections
      const ROWS = 9, COLS = 7;
      cleaned.forEach((sec) => {
        sl = pptx.addSlide(); sl.background = { color: ACC };
        sl.addText(sec.name, { x: 0.7, y: 3, w: 12, h: 1.2, fontSize: 38, bold: true, color: "FFFFFF", fontFace: F });
        sec.blocks.forEach((bl) => {
          const maxRows = /attention|needs/i.test(sec.name) ? 18 : 60;
          const shown = bl.rows.slice(0, maxRows);
          const note = bl.rows.length > shown.length ? `Showing first ${shown.length} of ${bl.rows.length} rows` : `${bl.rows.length} row${bl.rows.length > 1 ? "s" : ""}`;
          // column groups keep the first column on every slide
          const groups = []; for (let c = 1; c < bl.headers.length; c += COLS - 1) groups.push([0, ...bl.headers.map((_, i) => i).slice(c, c + COLS - 1)]);
          const chartable = bl.headers.length <= 3 && shown.length >= 2 && !isNum(shown[0][0]) && shown.every((r) => isNum(r[1]));
          for (let r0 = 0; r0 < shown.length; r0 += ROWS) {
            const pg = shown.slice(r0, r0 + ROWS), pgN = Math.ceil(shown.length / ROWS);
            groups.forEach((g, gi) => {
              const title = bl.title.length > 80 ? bl.title.slice(0, 78) + "…" : bl.title;
              sl = pptx.addSlide(); head(sl, title + (pgN > 1 ? ` (${r0 / ROWS + 1}/${pgN})` : "") + (groups.length > 1 ? ` [cols ${gi + 1}/${groups.length}]` : ""), `${sec.name} · ${note}`);
              const tw = chartable ? 6.4 : 12.3, first = chartable ? 2.6 : 3.2, w = (tw - first) / Math.max(1, g.length - 1);
              sl.addTable([hdr(g.map((i) => bl.headers[i])), ...pg.map((row) => g.map((i, k) => ({ text: fmt(row[i]), options: { fontSize: 11, align: k === 0 ? "left" : "center", valign: "middle" } })))], { x: 0.5, y: 1.5, w: tw, colW: [first, ...Array(g.length - 1).fill(w)], border: { type: "solid", color: LINE, pt: 0.5 }, fontFace: F, rowH: 0.5 });
              if (chartable && gi === 0 && r0 === 0) { const top = shown.slice(0, 12); sl.addChart(pptx.charts.BAR, [{ name: bl.headers[1], labels: top.map((r) => String(r[0]).slice(0, 28)).reverse(), values: top.map((r) => toNum(r[1])).reverse() }], { x: 7.1, y: 1.5, w: 5.7, h: 5.5, barDir: "bar", chartColors: [ACC], showValue: true, catAxisLabelFontSize: 10, valAxisLabelFontSize: 10, showLegend: false, valGridLine: { color: "E5E9F0", size: 0.5 } }); }
            });
          }
        });
      });
      // method
      sl = pptx.addSlide(); head(sl, "How to read this report");
      sl.addText([`Period: ${per}. Only figures different from zero are shown; empty tables, rows and all-zero columns are removed.`, "Each action is credited to the user who performed it, not to the number of patients on the case manager's caseload.", `Scores are scaled by min(1, actions / ${minAct()}), so a handful of actions cannot give a top score.`, "Needs Attention lists only the first rows of each list; use the module for the full list."].map((t) => ({ text: t, options: { bullet: true, breakLine: true } })), { x: 0.7, y: 1.4, w: 12, h: 5, fontSize: 18, color: "222222", fontFace: F, paraSpaceAfter: 10 });
      await pptx.writeFile({ fileName: `Case_Management_Analytics_${period.from}_to_${period.to}.pptx` });
    } catch (e) { alert(errMsg(e, "Could not build the PowerPoint")); }
    finally { store.exports = savedExports; busy(null); }
  }

  /*EXEC_DECK_START*/
  /* ---------------- Executive deck: same look as the dashboard presentation (GR_CONTENT / GR_DARK, teal palette, Arial) ---------------- */
  function buildExecDeck(PptxGenJS, d) {
    const C = { teal: "0B4650", sub: "5C7B7E", card: "FFFFFF", bg: "F4F7F7", navy: "0E2A3A", gray: "4B5A60", border: "E1E8E8", green: "3E9B85", amber: "D19A3A", red: "B3261E", grayBar: "B8C7C9", hdr: "0B4650", alt: "EEF3F3", line: "D9E2E2", okBg: "E3F1EE", warnBg: "FDECEA" };
    const L = { W: 13.333, H: 7.5, MX: 0.6, CW: 12.133, TOP: 1.55, BOT: 6.8, FOOT: 7.02 };
    const pptx = new PptxGenJS(); pptx.layout = "LAYOUT_WIDE"; pptx.title = "Case Management Progress Review";
    const T = (o) => Object.assign({ fontFace: "Arial", isTextBox: true, margin: 0 }, o);
    const shadow = () => ({ type: "outer", color: "000000", opacity: 0.12, blur: 6, offset: 2, angle: 90 });
    pptx.defineSlideMaster({ title: "GR_CONTENT", background: { color: C.bg }, objects: [{ text: { text: "GUSTAVE ROUSSY", options: { x: L.MX, y: L.FOOT, w: 4, h: 0.3, fontFace: "Arial", fontSize: 10, bold: true, color: C.sub, valign: "middle", margin: 0 } } }], slideNumber: { x: L.W - L.MX - 1, y: L.FOOT, w: 1, h: 0.3, fontFace: "Arial", fontSize: 10, color: C.sub, align: "right" } });
    pptx.defineSlideMaster({ title: "GR_DARK", background: { color: C.navy } });
    const n0 = (v) => Number(v || 0).toLocaleString("en-US");
    const pc = (m, t) => (t > 0 ? Math.round((100 * m) / t) : 0);
    const dash = (v) => (Number(v) ? n0(v) : "–");
    const slide = (title, sub) => { const s = pptx.addSlide({ masterName: "GR_CONTENT" }); s.addText(title, T({ x: L.MX, y: 0.38, w: L.CW, h: 0.6, fontSize: title.length > 52 ? 24 : 28, bold: true, color: C.teal, valign: "middle", fit: "shrink" })); if (sub) s.addText(sub, T({ x: L.MX, y: 1.0, w: L.CW, h: 0.35, fontSize: 14, color: C.sub, valign: "middle" })); return s; };
    const card = (s, x, y, w, h, label, value, note, col) => { s.addShape(pptx.ShapeType.roundRect, { x, y, w, h, rectRadius: 0.08, fill: { color: C.card }, line: { color: C.border, width: 0.75 }, shadow: shadow() }); s.addShape(pptx.ShapeType.rect, { x, y: y + 0.18, w: 0.07, h: h - 0.36, fill: { color: col || C.teal }, line: { type: "none" } }); s.addText(label, T({ x: x + 0.25, y: y + 0.14, w: w - 0.4, h: 0.3, fontSize: 12, bold: true, color: C.sub, valign: "middle" })); s.addText(String(value), T({ x: x + 0.25, y: y + 0.45, w: w - 0.4, h: h - 1.0, fontSize: h >= 1.9 ? 38 : 30, bold: true, color: col || C.teal, valign: "middle" })); if (note) s.addText(note, T({ x: x + 0.25, y: y + h - 0.52, w: w - 0.4, h: 0.4, fontSize: 11, color: C.gray, valign: "top" })); };
    const tbl = (s, head, rows, o) => { const hd = head.map((h, i) => ({ text: h, options: { bold: true, color: "FFFFFF", fill: { color: C.hdr }, align: i === 0 ? "left" : "center", valign: "middle", fontSize: 11 } })); const body = rows.map((r, ri) => r.cells.map((c, ci) => ({ text: String(c), options: { fontSize: 11, bold: !!r.total || ci === 0, color: r.total || ci === 0 ? C.teal : C.gray, fill: { color: r.total ? "D5ECE5" : ri % 2 ? C.alt : "FFFFFF" }, align: ci === 0 ? "left" : "center", valign: "middle" } }))); s.addTable([hd, ...body], { x: o.x, y: o.y, w: o.w, colW: o.colW, rowH: o.rowH || 0.42, fontFace: "Arial", border: { type: "solid", pt: 0.5, color: C.line }, margin: [0, 0.08, 0, 0.08] }); };
    const addWd = (dt, n) => { const x = new Date(dt); let k = 0; while (k < n) { x.setDate(x.getDate() + 1); if (x.getDay() !== 5 && x.getDay() !== 6) k++; } return x; };
    const dfmt = (x) => x.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    const band = (v) => (v == null ? "—" : v >= 90 ? "Excellent" : v >= 80 ? "Good" : v >= 70 ? "Fair" : "Needs support");
    const bandCol = (v) => (v == null ? C.gray : v >= 90 ? C.green : v >= 80 ? C.green : v >= 70 ? C.amber : C.red);

    // 1 cover
    let s = pptx.addSlide({ masterName: "GR_DARK" });
    s.addText("GUSTAVE ROUSSY INTERNATIONAL — EGYPT", T({ x: L.MX + 0.1, y: 1.35, w: L.CW - 0.2, h: 0.4, fontSize: 14, bold: true, color: "A9C4CC", charSpacing: 2, valign: "middle" }));
    s.addText("Case Management Progress Review", T({ x: L.MX + 0.1, y: 1.8, w: L.CW - 0.2, h: 1.0, fontSize: 40, bold: true, color: "FFFFFF", valign: "middle" }));
    s.addText("Patient coverage, actions recorded and team performance", T({ x: L.MX + 0.1, y: 2.8, w: L.CW - 0.2, h: 0.45, fontSize: 18, color: "CBD9DC", valign: "middle" }));
    [{ x: L.MX + 0.1, l: "REPORTING PERIOD", v: d.period }, { x: L.MX + 6.1, l: "PREPARED", v: d.generated }].forEach((b) => { s.addShape(pptx.ShapeType.roundRect, { x: b.x, y: 3.85, w: 5.6, h: 1.15, rectRadius: 0.08, fill: { color: "15414F" }, line: { color: "2B5F6C", width: 1 } }); s.addText(b.l, T({ x: b.x + 0.3, y: 4.03, w: 5, h: 0.3, fontSize: 12, bold: true, color: "9FC2C9", charSpacing: 1, valign: "middle" })); s.addText(b.v, T({ x: b.x + 0.3, y: 4.37, w: 5, h: 0.45, fontSize: 17, bold: true, color: "FFFFFF", valign: "middle" })); });
    s.addText("Figures equal to zero are left out. Every action is credited to the person who recorded it.", T({ x: L.MX + 0.1, y: 5.4, w: 11.2, h: 0.5, fontSize: 12, italic: true, color: "9DB6BB", valign: "top" }));
    s.addText("GUSTAVE ROUSSY", T({ x: L.MX + 0.1, y: L.FOOT, w: 4, h: 0.3, fontSize: 12, bold: true, color: "FFFFFF", valign: "middle" }));

    // 2 + 3 coverage
    const S = d.summary || [];
    const tot = S.reduce((a, r) => ({ total: a.total + r.total, contacted: a.contacted + r.contacted, responded: a.responded + r.responded, awaiting: a.awaiting + r.awaiting, notYet: a.notYet + r.notYet, dueNow: a.dueNow + r.dueNow }), { total: 0, contacted: 0, responded: 0, awaiting: 0, notYet: 0, dueNow: 0 });
    const SA = S.filter((r) => !r.unassigned), orphanRow = S.find((r) => r.unassigned);
    const totA = SA.reduce((a, r) => ({ notYet: a.notYet + r.notYet }), { notYet: 0 });
    if (tot.total > 0) {
      s = slide("Patients covered by the case management team", "All patients currently registered in the module, and how many have been reached");
      card(s, L.MX, L.TOP, 3.8, 2.1, "PATIENTS IN THE MODULE", n0(tot.total), "Every patient the hospital currently follows here", C.teal);
      card(s, L.MX + 4.0, L.TOP, 3.8, 2.1, "CONTACTED BY A CASE MANAGER", n0(tot.contacted), `${pc(tot.contacted, tot.total)}% of all patients`, C.green);
      card(s, L.MX, L.TOP + 2.3, 3.8, 2.1, "PATIENT RESPONDED / ACTION LOGGED", n0(tot.responded), `${pc(tot.responded, tot.total)}% of all patients`, C.green);
      card(s, L.MX + 4.0, L.TOP + 2.3, 3.8, 2.1, "MESSAGE SENT, NO REPLY LOGGED YET", n0(tot.awaiting), tot.awaiting ? `${pc(tot.awaiting, tot.total)}% of all patients` : "", C.amber);
      const rest = [[tot.responded, "Responded", C.green], [tot.awaiting, "Awaiting reply", C.amber], [tot.notYet, "Not yet contacted", C.grayBar]].filter((x) => x[0] > 0);
      s.addChart(pptx.charts.DOUGHNUT, [{ name: "Patients", labels: rest.map((x) => x[1]), values: rest.map((x) => x[0]) }], { x: 8.7, y: L.TOP - 0.1, w: 4.0, h: 3.6, holeSize: 58, chartColors: rest.map((x) => x[2]), showLegend: true, legendPos: "b", legendFontSize: 11, legendFontFace: "Arial", showPercent: true, dataLabelColor: "FFFFFF", dataLabelFontSize: 11 });
      s.addShape(pptx.ShapeType.roundRect, { x: 8.7, y: 5.35, w: 3.95, h: 1.0, rectRadius: 0.08, fill: { color: "EDF1F2" }, line: { color: C.border, width: 0.75 } });
      s.addText([{ text: n0(tot.notYet), options: { bold: true, fontSize: 22, color: C.gray } }, { text: "  not yet contacted — next phase", options: { fontSize: 12, color: C.gray } }], T({ x: 8.9, y: 5.35, w: 3.6, h: 1.0, valign: "middle" }));
      s.addText("Responded = any action, contact, claim, issue or incident logged on the patient by a case manager or supervisor.", T({ x: L.MX, y: 6.55, w: 12, h: 0.35, fontSize: 10, italic: true, color: C.sub, valign: "middle" }));

      // financial-category slide: state fund is the main figure, the other categories follow in a smaller font
      const FN = d.fin;
      if (FN && FN.sf && (FN.sf.total + FN.hio.total + FN.uhia.total + FN.other.total) > 0) {
        s = slide("Patients by financial category", "State fund patients first, then the other categories, and how many of each have been contacted");
        card(s, L.MX, L.TOP, 5.9, 2.3, "STATE FUND PATIENTS", n0(FN.sf.total), "Patients whose financial category is state fund", C.teal);
        card(s, L.MX + 6.2, L.TOP, 5.9, 2.3, "STATE FUND PATIENTS CONTACTED", n0(FN.sf.contacted), `${pc(FN.sf.contacted, FN.sf.total)}% of state fund patients`, C.green);
        s.addText("Other financial categories", T({ x: L.MX, y: 4.1, w: 8, h: 0.32, fontSize: 12, bold: true, color: C.sub, valign: "middle" }));
        const og = [["Health care organization (HIO)", FN.hio], ["Universal health insurance (UHIA)", FN.uhia], ["Private & contracted programs", FN.other]].filter((x) => x[1].total > 0);
        const ot = og.reduce((a, x) => ({ total: a.total + x[1].total, contacted: a.contacted + x[1].contacted }), { total: 0, contacted: 0 });
        const orows = og.map((x) => ({ cells: [x[0], n0(x[1].total), dash(x[1].contacted), pc(x[1].contacted, x[1].total) + "%"] }));
        if (og.length > 1) orows.push({ total: true, cells: ["All other categories", n0(ot.total), dash(ot.contacted), pc(ot.contacted, ot.total) + "%"] });
        if (orows.length) tbl(s, ["Category", "Patients", "Contacted", "Reached"], orows, { x: L.MX, y: 4.5, w: 8.2, colW: [3.8, 1.5, 1.5, 1.4], rowH: 0.36 });
        s.addText("Contacted = a case manager has logged any contact or action on the patient. Category = the patient's financial category, otherwise the one saved on the case.", T({ x: L.MX, y: 6.55, w: 12, h: 0.35, fontSize: 10, italic: true, color: C.sub, valign: "middle" }));
      }

      s = slide("Coverage by case manager", "Patients allocated to each case manager and how far they have been reached");
      const rows = S.filter((r) => r.total > 0).sort((a, b) => b.total - a.total).map((r) => ({ cells: [r.name, n0(r.total), dash(r.contacted), dash(r.responded), dash(r.awaiting), dash(r.notYet), pc(r.contacted, r.total) + "%"] }));
      rows.push({ total: true, cells: ["Total", n0(tot.total), dash(tot.contacted), dash(tot.responded), dash(tot.awaiting), dash(tot.notYet), pc(tot.contacted, tot.total) + "%"] });
      tbl(s, ["Case manager", "Patients", "Contacted", "Responded", "Awaiting reply", "Not yet contacted", "Reached"], rows, { x: L.MX, y: L.TOP, w: 7.7, colW: [1.9, 0.9, 1.0, 1.0, 1.0, 1.0, 0.9], rowH: 0.45 });
      const cm = S.filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
      s.addChart(pptx.charts.BAR, [{ name: "Responded", labels: cm.map((r) => r.name), values: cm.map((r) => r.responded) }, { name: "Awaiting reply", labels: cm.map((r) => r.name), values: cm.map((r) => r.awaiting) }, { name: "Not yet contacted", labels: cm.map((r) => r.name), values: cm.map((r) => r.notYet) }], { x: 8.5, y: L.TOP - 0.1, w: 4.3, h: 5.1, barDir: "bar", barGrouping: "stacked", chartColors: [C.green, C.amber, C.grayBar], showLegend: true, legendPos: "b", legendFontSize: 10, catAxisLabelFontSize: 10, valAxisLabelFontSize: 9, catAxisOrientation: "maxMin", valGridLine: { color: "E3EBEB", size: 0.5 } });
    }

    // 4 work recorded
    const K = d.kpi || {};
    const cards = [["Service actions logged", K.sa, K.saMet, K.saDue, "closed on target"], ["Patient claims logged", K.cl, K.clOk, K.clEval, "meet the standard"], ["Incidents recorded by supervisors", K.is, K.isMet, K.isDue, "closed on target"], ["Incidents answered by case managers", K.ir, K.irMet, K.irDue, "answered on target"], ["Claim reviews completed", K.cr], ["Patient contacts logged", K.oc, K.ocOn, K.oc, "made on time"]].filter((c) => c[1] > 0);
    if (cards.length) {
      s = slide("Work recorded by the team", "Actions logged by case managers and supervisors in the reporting period");
      cards.forEach((c, i) => { const x = L.MX + (i % 3) * 4.07, y = L.TOP + Math.floor(i / 3) * 2.45; card(s, x, y, 3.85, 2.2, c[0].toUpperCase(), n0(c[1]), c[3] > 0 ? `${pc(c[2], c[3])}% ${c[4]}` : "", C.teal); });
    }

    // 5 people
    const P = (d.people || []).filter((p) => p.actions > 0).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
    for (let i = 0; i < P.length; i += 9) {
      s = slide("Team activity and scores" + (P.length > 9 ? ` (${i / 9 + 1}/${Math.ceil(P.length / 9)})` : ""), "Scores reflect only the actions each person recorded, not the number of patients allocated");
      const rows = P.slice(i, i + 9).map((p) => ({ cells: [p.name, p.role, n0(p.actions), p.onTime == null ? "–" : p.onTime + "%", p.score == null ? "–" : p.score.toFixed(0) + " / 100", band(p.score)] }));
      tbl(s, ["Name", "Role", "Actions recorded", "Done on time", "Score", "Level"], rows, { x: L.MX, y: L.TOP, w: L.CW, colW: [3.4, 2.0, 1.8, 1.7, 1.7, 1.533], rowH: 0.46 });
      s.addText("Score = average of the on-target results for the work the person performed, scaled down when fewer than " + d.minActions + " actions were recorded, so a few actions cannot give a top score.", T({ x: L.MX, y: 6.4, w: L.CW, h: 0.45, fontSize: 10, italic: true, color: C.sub, valign: "top" }));
    }

    // 6 attention
    const A = (d.attention || []).filter((a) => a[1] > 0);
    if (A.length) {
      s = slide("Needs attention now", "Open items that have passed their target");
      A.slice(0, 6).forEach((a, i) => card(s, L.MX + (i % 3) * 4.07, L.TOP + Math.floor(i / 3) * 2.45, 3.85, 2.2, a[0].toUpperCase(), n0(a[1]), a[2] || "", C.red));
    }

    // 7 plan
    if (totA.notYet > 0) {
      s = slide("Proposed plan: every patient reached", `Assumes ${d.perDay} new patient contacts per case manager per working day (Sunday–Thursday)`);
      const start = new Date(d.start), per = d.perDay;
      const mg = SA.filter((r) => r.notYet > 0).sort((a, b) => b.notYet - a.notYet).map((r) => { const days = Math.ceil(r.notYet / per); return { r, days, end: addWd(start, days) }; });
      const maxDays = Math.max(...mg.map((m) => m.days)), pooled = Math.ceil(totA.notYet / (per * Math.max(1, mg.length)));
      const ms = [[0, "Today", `${n0(totA.notYet)} to reach`]].concat([25, 50, 75, 100].map((p) => [Math.ceil((pooled * p) / 100), p + "% reached", dfmt(addWd(start, Math.ceil((pooled * p) / 100)))]));
      s.addShape(pptx.ShapeType.line, { x: L.MX + 0.5, y: 2.15, w: L.CW - 1.0, h: 0, line: { color: C.teal, width: 2.5 } });
      ms.forEach((m, i) => { const x = L.MX + 0.5 + (i * (L.CW - 1.0)) / 4; s.addShape(pptx.ShapeType.ellipse, { x: x - 0.14, y: 2.01, w: 0.28, h: 0.28, fill: { color: i === 4 ? C.green : C.teal }, line: { color: "FFFFFF", width: 2 } }); s.addText(m[1], T({ x: x - 0.9, y: 1.5, w: 1.8, h: 0.35, fontSize: 13, bold: true, color: C.teal, align: "center", valign: "middle" })); s.addText(m[2], T({ x: x - 0.9, y: 2.4, w: 1.8, h: 0.35, fontSize: 11, color: C.gray, align: "center", valign: "middle" })); });
      const rows = mg.map((m) => ({ cells: [m.r.name, n0(m.r.notYet), per + " / day", Math.ceil(m.days / 5) + " wk", dfmt(m.end)] }));
      tbl(s, ["Case manager", "Patients still to reach", "Daily target", "Weeks needed", "Complete by"], rows, { x: L.MX, y: 3.1, w: 8.2, colW: [2.4, 1.9, 1.3, 1.3, 1.3], rowH: 0.42 });
      card(s, 9.1, 3.1, 3.6, 1.6, "ALL PATIENTS REACHED BY", dfmt(addWd(start, maxDays)), "", C.green);
      s.addText("After the first contact, each patient is followed up again whenever 30 days pass without any contact or logged action." + (orphanRow && orphanRow.notYet > 0 ? ` ${n0(orphanRow.notYet)} patients not yet contacted have no active case manager and are not part of this plan.` : ""), T({ x: 9.1, y: 4.9, w: 3.6, h: 1.6, fontSize: 12, color: C.gray, valign: "top" }));
    }

    s = pptx.addSlide({ masterName: "GR_DARK" });
    s.addText("Thank you", T({ x: 0, y: 3.0, w: L.W, h: 1.0, align: "center", fontSize: 36, color: "FFFFFF", valign: "middle" }));
    s.addText("GUSTAVE ROUSSY International Egypt", T({ x: 0, y: 4.05, w: L.W, h: 0.4, align: "center", fontSize: 14, bold: true, color: "A9C4CC", charSpacing: 2, valign: "middle" }));
    return pptx;
  }
  /*EXEC_DECK_END*/

  /* active patients and contacted patients per financial category (state fund / HIO / UHIA / other) */
  const finGroup = (name) => {
    // fold case, diacritics, hamza/ya/ta-marbuta variants and every space / underscore / dash so spelling differences do not matter
    const t = String(name || "").toLowerCase().replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[\s_\-–—\/\\.,()]+/g, "");
    if (/uhia|universal|شامل/.test(t)) return "uhia"; // checked first so "State fund - UHIA" and "تأمين صحي شامل" are UHIA
    if (/state|نفقه|دوله/.test(t)) return "sf";
    if (/hio|healthinsur|healthcareorg|تامين(ال)?صحي|هيءه|هيئه/.test(t)) return "hio"; // also "التأمين الصحي الحكومي"
    return "other";
  };
  async function finBreakdown() {
    const names = {};
    for (const tb of ["financial_categories", "financial_category", "patient_financial_categories"]) {
      try { ((await get(tb, { select: "*" })).data || []).forEach((r) => { names[String(r.id)] = r.name ?? r.category_name ?? r.category ?? r.label ?? r.title ?? r.name_en ?? r.name_ar ?? String(r.id); }); break; } catch (_) { /* try next table name */ }
    }
    const base = { order: "id.asc", or: "(case_status.is.null,case_status.neq.closed)" };
    let cases;
    try { cases = await getAllRows("cm_cases_list_v", { ...base, select: "id,patient_fin_raw,financial_category_name" }); }
    catch (_) { cases = await getAllRows("cm_cases_list_v", { ...base, select: "id,financial_category_name" }); }
    const out = await getAllRows("cm_v4_outreach_v", { select: "*", order: "case_id.asc" });
    const contacted = new Set(out.filter((x) => x.cx_last_activity_at || x.last_activity_at).map((x) => x.case_id));
    const r = { sf: { total: 0, contacted: 0 }, hio: { total: 0, contacted: 0 }, uhia: { total: 0, contacted: 0 }, other: { total: 0, contacted: 0 } };
    const seen = {};
    cases.forEach((c) => {
      const raw = c.patient_fin_raw;
      const label = (raw != null && raw !== "" ? (names[String(raw)] || raw) : "") || c.financial_category_name || "";
      const gk = finGroup(label), g = r[gk]; g.total++; const hit = contacted.has(c.id); if (hit) g.contacted++;
      const sk = String(label || "(empty)") + " | case: " + String(c.financial_category_name || "(empty)");
      const e = (seen[sk] ||= { group: gk, patients: 0, contacted: 0 }); e.patients++; if (hit) e.contacted++;
    });
    // diagnostic: open the browser console (F12) after pressing Download to see exactly which category label went to which group
    try { console.info("[Case management deck] financial category labels found:"); console.table(seen); } catch (_) { /* console not available */ }
    return r;
  }

  async function exportExecPptx(btn) {
    const old = btn ? btn.textContent : "";
    try {
      if (btn) { btn.disabled = true; btn.textContent = "Building…"; }
      await loadPptxLib(); await boot();
      const N = (v) => Number(v) || 0;
      const [sr, v4, att, fin] = await Promise.all([rpc("cm_exec_summary", {}).catch(() => null), v4Kpis(), v4Attention().catch(() => ({})), finBreakdown().catch(() => null)]);
      // only people who are CURRENTLY an active case manager or supervisor appear in the deck (profile flags), whatever work they did before
      const isStaff = (id) => { const p = profiles.find((x) => x.id === id); return !!(p && p.is_active !== false && (p.is_case_manager || p.is_case_manager_supervisor)); };
      const isCm = (id) => { const p = profiles.find((x) => x.id === id); return !!(p && p.is_active !== false && p.is_case_manager); };
      const summary = []; const orphan = { name: "Not assigned to an active case manager", unassigned: true, total: 0, contacted: 0, responded: 0, awaiting: 0, notYet: 0, dueNow: 0 };
      ((sr && sr.data) || []).forEach((r) => {
        const row = { name: pname(r.manager_id) || "Unassigned", total: N(r.total_patients), contacted: N(r.contacted), responded: N(r.responded), awaiting: N(r.awaiting), notYet: N(r.not_yet), dueNow: N(r.due_now) };
        if (r.manager_id && isCm(r.manager_id)) summary.push(row); else ["total", "contacted", "responded", "awaiting", "notYet", "dueNow"].forEach((f) => (orphan[f] += row[f]));
      });
      if (orphan.total > 0) summary.push(orphan);
      const rows = (v4 || []).filter((k) => isStaff(k.user_id)), sum = (f) => rows.reduce((a, k) => a + N(k[f]), 0);
      const kpi = { sa: sum("sa_logged"), saMet: sum("sa_met"), saDue: sum("sa_due"), cl: sum("cl_total"), clOk: sum("cl_meets") + 0.5 * sum("cl_partial"), clEval: sum("cl_evaluated"), is: sum("is_total"), isMet: sum("is_met"), isDue: sum("is_due"), ir: sum("ir_total"), irMet: sum("ir_met"), irDue: sum("ir_due"), cr: sum("cr_reviewed"), oc: sum("o_contacts"), ocOn: sum("o_ontime") };
      const people = rows.map((k) => { const cmA = N(k.sa_logged) + N(k.cl_total) + N(k.ir_total), supA = N(k.is_total) + N(k.cr_reviewed), m = N(k.sa_met) + N(k.ir_met) + N(k.is_met), dn = N(k.sa_due) + N(k.ir_due) + N(k.is_due); const cmS = cmA > 0 ? v4CmScore(k) : null, supS = supA > 0 ? v4SupScore(k) : null; const sc = [cmS, supS].filter((v) => v != null); return { name: k.full_name, role: [isCm(k.user_id) ? "Case manager" : "", (profiles.find((x) => x.id === k.user_id) || {}).is_case_manager_supervisor ? "Supervisor" : ""].filter(Boolean).join(" + ") || "Staff", actions: cmA + supA + N(k.o_contacts), onTime: dn > 0 ? Math.round((100 * m) / dn) : null, score: sc.length ? Math.max(...sc) : null }; });
      const a = att || {};
      const attention = [["Patient claims past target", (a.v4claim || []).length, "No first action or no resolution in time"], ["Resolved claims awaiting review", (a.v4review || []).length, "Waiting for the supervisor"], ["Service actions open past target", (a.v4svc || []).length, "Closing time exceeded"], ["Incidents past target", (a.v4inc || []).length, "Response or closing time missed"], ["Patients due for contact", (a.v4out || []).length, `No contact or action for ${cf("t_outreach_alert_days", 29)}+ days`]];
      const start = new Date(); const pptx = buildExecDeck(window.PptxGenJS, { period: `${period.from} to ${period.to}`, generated: todayStr(), summary, fin, kpi, people, attention, perDay: cf("plan_contacts_per_day", 20), minActions: minAct(), start: start.toISOString() });
      await pptx.writeFile({ fileName: `Case_Management_Progress_${period.from}_to_${period.to}.pptx` });
    } catch (e) { alert(errMsg(e, "Could not build the PowerPoint")); }
    finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
  }

  /* ---------------- public API ---------------- */
  window.loadCaseManagementAnalytics = () => { ensure(); render(); };
  try { if (document.body) ensure(); else document.addEventListener("DOMContentLoaded", ensure); } catch (_) {}
})();