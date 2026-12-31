/* Case Management v2
 * Requires case_management_v2.sql to be applied first.
 * Phase 1: register a case (one time)  ·  Phase 2: report incidents (OVR) on a case,
 * then submit the action taken (separately time-stamped).
 * Only the case's Case Manager and Supervisor can edit it; everyone else is view-only.
 * Patch 3 adds: general Case Issues (dropdown-driven, several time-stamped actions each), OVR as an
 * OPTIONAL formal report, and a supervisor Performance tab. Requires case_management_v2_patch3.sql.
 * v3 adds (requires case_management_v3_analytics.sql): case closure / reopen, oncology clinical milestones
 * (cancer group, stage, diagnosis and first-treatment dates), time spent on actions, supervisor case reviews,
 * an optional OVR classification supplement, and oncology / post-BMT OVR categories.
 */
(function () {
  const BASE = "https://mafonoitqwwztotgigjg.supabase.co";
  const SECTION_ID = "casemanagementSection";
  // Table(s) that feed the "Patient Financial Category" dropdown. The first one that exists is used.
  // If yours has a different name, put it first in this list.
  const FIN_TABLES = ["financial_categories", "financial_category", "patient_financial_categories"];

  const CASE_CATEGORIES = [
    "New Case - Referral",
    "مبادره",
    "Pediatric&Hematology",
    "Private - Patient",
    "Bone Marrow Transplantation (BMT) - Patient",
  ];
  const GENDERS = ["Male", "Female"];
  const HARM = [
    ["no_injury", "No injury (Near Miss)"],
    ["minor", "Minor Injury"],
    ["moderate", "Moderate Injury"],
    ["severe", "Severe Injury"],
    ["sentinel", "Death or permanent injury / loss of function (Sentinel Event)"],
  ];
  const MED_CATS = [
    ["A", "A — No error, capacity to cause error"],
    ["B", "B — Error that did not reach the patient"],
    ["C", "C — Error that did not reach the patient but unlikely to cause harm"],
    ["D", "D — Error reached the patient and could have necessitated monitoring and/or intervention"],
    ["E", "E — Error that could have caused temporary harm"],
    ["F", "F — Error that could have caused temporary harm requiring initial or prolonged hospitalization"],
    ["G", "G — Error that could have resulted in permanent harm"],
    ["H", "H — Error that could have necessitated intervention to sustain life"],
    ["I", "I — Error that could have resulted in death"],
  ];
  // Incident Type / Category (from OVR form FRM-QM-001). type: items | flag | text
  const OVR = [
    { key: "patient_identification", label: "Patient Identification", items: ["Missing Label/ID/Barcode", "Wrong Label/ID/Barcode", "Wrong Patient"] },
    { key: "medication_error", label: "Medication Error", name: "Medication's Name", other: true,
      items: ["Prescription", "Preparation & dispensing", "Drug administration error", "Drug condition", "Drug monitoring", "Drug availability", "Chemotherapy"] },
    { key: "documentation", label: "Documentation", name: "Document's Name", other: true,
      items: ["Missing Documentation", "Incomplete Documentation", "Wrong Documentation", "Consent missing/incomplete", "Use of unapproved abbreviations", "Unauthorized entry", "Unauthorized release of information", "Missed/wrong assessment", "Handover"] },
    { key: "laboratory", label: "Laboratory Related", name: "Name of Test", other: true,
      items: ["Critical Value Reporting", "Delayed Test/Delayed Report", "Test Results", "Preanalytical error", "Lost sample", "Wrong order", "Lost specimen", "Specimen transfer", "Specimen integrity", "Blood samples not collected"] },
    { key: "procedure", label: "Procedure Related", name: "Name of Procedure", other: true,
      items: ["Wrong side, wrong procedure, wrong patient", "Anesthesia/procedural sedation related", "Surgical count", "Foreign body retention", "Return to OR in the same day", "Discrepancy between preoperative and postoperative diagnosis", "Surgical complication", "Incorrect preoperative patient preparation", "Surgical specimen handling", "Blood/blood product error", "Delayed/cancelled"] },
    { key: "radiology", label: "Radiology Related", name: "Name of Procedure", other: true,
      items: ["Contrast reaction", "Wrong order", "Incorrect patient preparation", "Delayed/wrong result"] },
    { key: "infection_control", label: "Infection Control Related", other: true,
      items: ["Needle stick injury", "Blood/body fluid splashing", "Break in sterile technique", "Infectious disease exposure", "Hospital acquired infection", "Disease outbreak"] },
    { key: "pressure_ulcer", label: "Hospital Acquired Pressure Ulcer", other: true, items: ["Inaccurate assessment", "No assessment"] },
    { key: "patient_fall", label: "Patient Fall", other: true, items: ["With injury", "Without injury"] },
    { key: "clinical_communication", label: "Clinical Communication", type: "text", textLabel: "Details" },
    { key: "suicidal_attempt", label: "Suicidal Attempt", type: "flag" },
    { key: "blood_products", label: "Use of Blood/Blood Products", other: true,
      items: ["Transfusion reaction", "Delayed/Wrong administration time", "Inappropriate storage of blood"] },
    { key: "admission_discharge", label: "Admission / Discharge", items: ["Early discharge from ICU/Inpatient", "Delayed discharge", "Incomplete process for admission"] },
    { key: "referral_consultation", label: "Referral / Consultation", other: true, items: ["Delayed response", "No documentation for referral/consultation"] },
    { key: "critical_result", label: "Critical Result", items: ["Delay in reporting", "Missed reporting", "Reporting inaccurate data"] },
    { key: "oncology_treatment", label: "Oncology Treatment Related", name: "Regimen / Treatment", other: true,
      items: ["Chemotherapy cycle delayed or missed", "Extravasation", "Infusion hypersensitivity reaction", "Febrile neutropenia not escalated", "Radiotherapy planning / delivery issue", "MDT recommendation not implemented", "Treatment started beyond target interval"] },
    { key: "transplant_related", label: "Transplant / Cellular Therapy Related (post-BMT)", other: true,
      items: ["Post-transplant monitoring missed", "Protective isolation breach", "Cell product handling / labeling", "Delay in product delivery or infusion", "Conditioning regimen discrepancy"] },
    { key: "non_clinical", label: "Non-Clinical Incident",
      items: ["Expired supply", "Equipment misuse", "Fire hazard", "Ethical concern", "Staff/Visitor safety/injury", "Workplace violence", "Medical equipment not available", "Medical equipment misuse", "Medical equipment malfunction", "Chemical spill", "Gas/water leak", "Property damage", "Improper disposal of waste", "Staff injury"] },
    { key: "policy_noncompliance", label: "Non-Compliance with Policy", type: "text", textLabel: "Policy's Name" },
  ];

  const PRIORITIES = [["critical", "Critical"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]];
  const PRIO_CLS = { critical: "bg-red-100 text-red-800", high: "bg-orange-100 text-orange-800", medium: "bg-yellow-100 text-yellow-800", low: "bg-gray-100 text-gray-700" };
  const OUTCOMES = [["resolved", "Resolved"], ["in_progress", "In progress"], ["awaiting_response", "Awaiting response"], ["unable_to_reach", "Unable to reach"], ["declined", "Declined / rejected"], ["escalated", "Escalated to supervisor"]];
  const OUTCOME_LBL = Object.fromEntries(OUTCOMES);
  const NEEDS_FOLLOWUP = ["in_progress", "awaiting_response", "unable_to_reach", "declined"];
  const STATUS = {
    pending_action: ["Pending Action", "bg-amber-100 text-amber-800"],
    in_progress: ["In Progress", "bg-blue-100 text-blue-800"],
    escalated: ["Escalated", "bg-red-100 text-red-800"],
    resolved: ["Resolved", "bg-emerald-100 text-emerald-800"],
    action_submitted: ["Action Submitted", "bg-emerald-100 text-emerald-800"],
  };
  const PERIODS = [[30, "Last 30 days"], [90, "Last 90 days"], [365, "Last 12 months"], [0, "All time"]];
  // Supervisor case-review checklist (CMSA-style: assessment, planning, monitoring, documentation, communication)
  const REVIEW_ITEMS = [
    ["q_assessment", "Intake data and journey stage are complete and accurate"],
    ["q_plan", "Journey stage and next step are current (no unexplained stall)"],
    ["q_classification", "Issues are classified correctly (domain, priority, barrier source)"],
    ["q_documentation", "Actions are documented with outcome and clear notes"],
    ["q_followup", "Follow-up commitments were met"],
    ["q_communication", "Patient / funder communication is documented"],
  ];
  const YNA = [["yes", "Yes"], ["no", "No"], ["na", "Not applicable"]];
  const PREVENT = [["preventable", "Preventable"], ["possibly", "Possibly preventable"], ["not_preventable", "Not preventable"], ["unknown", "Unknown"]];
  const today10 = () => new Date().toISOString().slice(0, 10);

  let tab = "cases", openCase = null, reporting = null, showMine = true, showClosed = false, perfDays = 30,
    profiles = [], finCats = [], lk = [], loaded = false, selectedPatient = null, searchTimer, v4Cache = null;

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const headers = () => (window.getHeaders ? window.getHeaders() : {});
  const url = (p) => `${BASE}/rest/v1/${p}`;
  const uid = () => window.currentUser?.user?.id || window.currentUser?.id || null;
  const toast = (m, t = "success") => { const x = trMsg(m); return window.showToast ? window.showToast(x, t) : alert(x); };
  const confirm = (m) => window.confirm(trMsg(m));
  const get = (p, params = {}) => axios.get(url(p), { headers: headers(), params });
  let listTotals = {}; // cached exact row counts per filter set: page flips no longer re-count the whole view
  const post = (p, b) => { v4Cache = null; listTotals = {}; return axios.post(url(p), b, { headers: { ...headers(), Prefer: "return=representation" } }); }; // any write drops the cached Action Log data
  const val = (id) => document.getElementById(id)?.value?.trim() || null;
  const $ = (id) => document.getElementById(id);
  const fmt = (d) => (d ? new Date(d).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—");
  const errMsg = (e, fallback) => e.response?.data?.message || fallback;

  const select = (id, label, options, required = false) =>
    `<label class="block text-sm font-medium">${label}${required ? " *" : ""}<select id="${id}" class="w-full p-2 border rounded-lg mt-1"><option value="">Select...</option>${options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("")}</select></label>`;
  const input = (id, label, type = "text", required = false, extra = "") =>
    `<label class="block text-sm font-medium">${label}${required ? " *" : ""}<input id="${id}" type="${type}" class="w-full p-2 border rounded-lg mt-1" ${extra}></label>`;
  const area = (id, label, required = false, rows = 3) =>
    `<label class="block text-sm font-medium">${label}${required ? " *" : ""}<textarea id="${id}" rows="${rows}" class="w-full p-2 border rounded-lg mt-1"></textarea></label>`;

  const me = () => profiles.find((p) => p.id === uid());
  const pname = (id) => profiles.find((p) => p.id === id)?.full_name || "—";
  // The one super-supervisor has full access to EVERY case (edit, modify, submit any entry), whoever the case manager / supervisor is.
  const SUPER_UID = "f48663bd-a45f-4dfc-be7f-637cac824b65";
  const isSuper = () => uid() === SUPER_UID || !!me()?.is_cm_super; // hardcoded id kept as a fallback; the DB flag profiles.is_cm_super is the source of truth
  const canEdit = (c) => !!uid() && (isSuper() || [c.case_manager_id, c.supervisor_id].includes(uid()));
  // supervisors may record a patient claim on ANY case (not only the cases they manage or supervise)
  const canClaim = (c) => canEdit(c) || isSupervisor();
  // Transfer: a case manager may send any case ASSIGNED TO THEM to another case manager; the super user may send ANY case.
  // (The database function cm_transfer_case enforces the same rule: this is only the UI gate.)
  const canTransfer = (c) => !!uid() && (isSuper() || c.case_manager_id === uid());
  const canRegister = () => !!(me()?.is_case_manager || me()?.is_case_manager_supervisor);
  const catLabel = (k) => OVR.find((c) => c.key === k)?.label || k;
  const isSupervisor = () => !!me()?.is_case_manager_supervisor || isSuper();
  // Dropdown lists live in cm_lookups (editable in the database without touching this file)
  const lkText = (r) => (uiLang === "ar" && r.label_ar ? r.label_ar : r.label);
  const LK = (list, parent) => lk.filter((r) => r.active && r.list_key === list && (parent === undefined || r.parent_code === parent)).map((r) => [r.code, lkText(r)]);
  const lkLabel = (list, code) => { const r = lk.find((x) => x.list_key === list && x.code === code); return (r && lkText(r)) || code || "—"; };
  const hoursSince = (d) => (Date.now() - new Date(d).getTime()) / 36e5;
  const dur = (h) => (h == null || isNaN(h) ? "—" : h < 48 ? `${Number(h).toFixed(1)} h` : `${(h / 24).toFixed(1)} d`);
  const pct = (a, n) => (n ? `${Math.round((a / n) * 100)}%` : "—");
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const badge = (t, cls) => `<span class="text-xs px-2 py-1 rounded ${cls}">${esc(t)}</span>`;
  const statusBadge = (st) => badge(...(STATUS[st] || [st, "bg-gray-100"]));
  const fmtD = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—");

  /* ---------------- financial-category highlight ----------------
   * Every patient row is coloured by the financial category saved on the PATIENTS table (patients.<column>).
   * The column is detected automatically (first column whose name contains "financ"). If detection picks the wrong one,
   * or your column has another name, type its exact name below, e.g. const PATIENT_FIN_COL = "financial_category_id";
   * The value may be a text name or an id of the financial categories table: both work.
   * If the patients table has no such column, the category saved on the case is used instead. */
  const PATIENT_FIN_COL = "";
  let casePat = {}, patFin = {}, patFinCol = null, patFinAt = 0, patFinNote = "";
  const FIN_PALETTE = [["#dbeafe", "#2563eb"], ["#dcfce7", "#16a34a"], ["#fef3c7", "#d97706"], ["#fce7f3", "#db2777"], ["#ede9fe", "#7c3aed"], ["#ccfbf1", "#0d9488"], ["#ffedd5", "#ea580c"], ["#e0f2fe", "#0284c7"], ["#fee2e2", "#dc2626"], ["#ecfccb", "#65a30d"]];
  const finOrder = [];
  const finColor = (name) => {
    if (!name) return ["#f9fafb", "#d1d5db"];
    let i = finOrder.indexOf(name);
    if (i < 0) i = finOrder.push(name) - 1;
    return FIN_PALETTE[i % FIN_PALETTE.length];
  };
  const finResolve = (v) => { if (v == null || v === "") return ""; const hit = finCats.find(([id]) => String(id) === String(v)); return hit ? hit[1] : String(v); };
  const finOfCase = (caseId, fallback) => { const pid = casePat[caseId]; const v = pid != null ? patFin[pid] : undefined; return v ? v : (fallback || ""); };
  const finName = (c) => finOfCase(c.id, c.financial_category_name);
  const finStyle = (name, late) => { const [bg, bar] = finColor(name); return ` style="${late ? "" : `background:${bg};`}box-shadow:inset 5px 0 0 ${bar}"`; };
  const finRow = (caseId, fallback, late) => finStyle(finOfCase(caseId, fallback), late);
  const finChip = (name) => { if (!name) return "—"; const [bg, bar] = finColor(name); return `<span class="text-xs px-2 py-1 rounded font-medium" style="background:${bg};border:1px solid ${bar};color:#1f2937">${esc(name)}</span>`; };
  const finLegend = () => {
    const names = finOrder.filter(Boolean);
    if (!names.length) return "";
    return `<div class="bg-white rounded shadow p-3 mb-3 flex flex-wrap gap-2 items-center text-xs"><span class="text-gray-600 font-medium">Highlight by financial category:</span>${names.map(finChip).join("")}${patFinNote ? `<span class="text-amber-700">${esc(patFinNote)}</span>` : ""}</div>`;
  };
  // Only the patients that are actually on screen are looked up (one page of the case list, the rows of a tab): never the whole cases / patients tables.
  async function detectFinCol() {
    if (patFinCol !== null) return;
    try {
      finCats.forEach(([, n]) => finColor(n));
      patFinCol = PATIENT_FIN_COL || "";
      if (!patFinCol) {
        const sample = (await get("patients", { select: "*", limit: 1 })).data?.[0] || {};
        const keys = Object.keys(sample).filter((k) => /financ/i.test(k));
        patFinCol = keys.find((k) => /name/i.test(k)) || keys[0] || "";
      }
      patFinNote = patFinCol ? "" : "No financial-category column was found in the patients table: the category saved on the case is used instead.";
    } catch (e) {
      patFinCol = null;
      patFinNote = "The patients table could not be read: the category saved on the case is used instead.";
    }
  }
  // rows: [{ id (case id), patient_id, patient_fin_raw? }]. When the row already carries the patient's raw category (the fast case list does) no request is needed.
  async function loadPatientFin(rows) {
    try {
      await detectFinCol();
      if (Date.now() - patFinAt > 15 * 60 * 1000) { patFin = {}; patFinAt = Date.now(); }
      (rows || []).forEach((r) => {
        if (!r || r.id == null) return;
        casePat[r.id] = r.patient_id;
        if (r.patient_id != null && r.patient_fin_raw !== undefined && patFin[r.patient_id] === undefined) patFin[r.patient_id] = finResolve(r.patient_fin_raw);
      });
      if (!patFinCol) return;
      const need = [...new Set((rows || []).map((r) => r && r.patient_id).filter((p) => p != null && patFin[p] === undefined))];
      const chunks = [];
      for (let i = 0; i < need.length; i += 150) chunks.push(need.slice(i, i + 150));
      await Promise.all(chunks.map(async (ch) => {
        const r = await get("patients", { select: `id,${patFinCol}`, id: `in.(${ch.join(",")})` });
        (r.data || []).forEach((p) => { patFin[p.id] = finResolve(p[patFinCol]); });
        ch.forEach((id) => { if (patFin[id] === undefined) patFin[id] = ""; });
      }));
    } catch (e) {
      patFinNote = "The patients table could not be read: the category saved on the case is used instead.";
    }
  }

  /* ---------------- search & sort toolkit ----------------
   * Everything is client-side on rows that are already loaded, so typing never re-downloads data.
   * Arabic and English both work: Arabic-Indic digits, diacritics, tatweel and alef/yaa/taa-marbuta variants are normalised. */
  const nz = (v) => String(v ?? "").toLowerCase()
    .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
  // every word typed must appear somewhere in the row (name, national ID, DMS number, case number, phone, case manager ...)
  const qHit = (q, ...fields) => { const t = nz(q).split(" ").filter(Boolean); if (!t.length) return true; const h = nz(fields.join(" | ")); return t.every((x) => h.includes(x)); };
  const tms = (d) => (d ? new Date(d).getTime() || 0 : 0);
  const cmpS = (a, z) => String(a ?? "").localeCompare(String(z ?? ""), undefined, { numeric: true, sensitivity: "base" });
  // the search / sort / filter choices are remembered while the user moves between tabs
  const SS = {
    cases: { q: "", sort: "reg_desc", cat: "", fin: "", stage: "", issues: "", stale: "" },
    actions: { q: "", sort: "attn", type: "", late: "" },
    pending: { q: "", sort: "wait_desc", type: "" },
    contacts: { q: "", sort: "days_desc", state: "" },
    perf: { q: "", sort: "flags", cm: "" },
  };
  const SS0 = JSON.parse(JSON.stringify(SS));
  const tbar = (p, st, ph, sorts, filters = []) => `<div class="bg-white rounded shadow p-3 mb-3"><div class="flex flex-wrap gap-3 items-end">
    <label class="block text-sm font-medium flex-1" style="min-width:260px">Search<input id="${p}Q" type="search" value="${esc(st.q)}" placeholder="${ph}" autocomplete="off" class="w-full p-2 border rounded-lg mt-1"></label>
    <label class="block text-sm font-medium">Sort by<select id="${p}Sort" class="p-2 border rounded-lg mt-1 block">${sorts.map(([v, l]) => `<option value="${v}" ${v === st.sort ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    ${filters.map(([k, l, o]) => `<label class="block text-sm font-medium">${l}<select id="${p}F_${k}" class="p-2 border rounded-lg mt-1 block"><option value="">All</option>${o.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(st[k]) ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>`).join("")}
    <button type="button" id="${p}Clear" class="px-3 py-2 border rounded-lg text-sm hover:bg-gray-100">Clear filters</button></div></div>`;
  function wireBar(p, key, filters, repaint, wait = 180) {
    const st = SS[key], q = $(p + "Q");
    let t;
    q.oninput = () => { clearTimeout(t); t = setTimeout(() => { st.q = q.value; repaint(true); }, wait); };
    $(p + "Sort").onchange = (e) => { st.sort = e.target.value; repaint(true); };
    filters.forEach(([k]) => { const el = $(`${p}F_${k}`); if (el) el.onchange = (e) => { st[k] = e.target.value; repaint(true); }; });
    $(p + "Clear").onclick = () => {
      Object.assign(st, SS0[key]); q.value = ""; $(p + "Sort").value = st.sort;
      filters.forEach(([k]) => { const el = $(`${p}F_${k}`); if (el) el.value = ""; });
      repaint(true);
    };
  }
  const shownLine = (n, m) => `<div class="text-xs text-gray-500 mb-2">${n} of ${m} shown</div>`;

  function ensure() {
    if ($(SECTION_ID)) return;
    const host = document.querySelector(".flex-1.p-6.bg-gray-50.min-h-screen") || document.querySelector("main") || document.body;
    const d = document.createElement("div");
    d.id = SECTION_ID;
    d.className = "section hidden";
    d.innerHTML = '<div class="flex justify-between items-center mb-6"><h2 class="text-2xl font-bold">Case Management</h2><div id="cmTabs" class="flex gap-2"></div></div><div id="cmBanner"></div><div id="cmBody"></div>';
    host.appendChild(d);
  }

  async function lookups() {
    if (loaded) return;
    try {
      const p = await get("profiles", {
        select: "id,full_name,role,is_active,is_case_manager,is_case_manager_supervisor,is_cm_super",
        is_active: "eq.true",
        order: "full_name.asc",
      });
      profiles = p.data || [];
    } catch (e) {
      toast("Failed to load users (is case_management_v2.sql applied?)", "error");
      return;
    }
    try {
      lk = (await get("cm_lookups", { select: "*", order: "sort_order.asc,label.asc" })).data || [];
    } catch (e) {
      toast("Failed to load dropdown lists (is case_management_v2_patch3.sql applied?)", "error");
    }
    let found = false;
    for (const t of FIN_TABLES) {
      try {
        const f = await get(t, { select: "*" });
        finCats = (f.data || []).map((r) => [
          r.id,
          r.name ?? r.category_name ?? r.category ?? r.label ?? r.title ?? r.name_en ?? r.name_ar ?? String(r.id),
        ]);
        found = true;
        break;
      } catch (e) { /* try next table name */ }
    }
    if (!found) toast(`Could not load financial categories (tried: ${FIN_TABLES.join(", ")}). Edit FIN_TABLES at the top of the file.`, "error");
    await loadV4Targets();
    loaded = true;
  }

  function renderTabs() {
    const t = [["cases", "Cases"], ["actions", "Action Log"], ["contacts", outreachDue ? `Patient Contacts (${outreachDue})` : "Patient Contacts"], ["new", "+ Register Case"], ["pending", "My Pending Actions"]];
    if (misCount > 0) t.push(["realloc", `Reallocate (${misCount})`]);
    if (isSupervisor()) t.push(["import", "Import Patients"]);
    if (isSupervisor()) t.push(["perf", "Performance"]);
    $("cmTabs").innerHTML = t
      .map(([k, l]) => `<button class="report-tab px-4 py-2 ${tab === k ? "active" : ""}" data-tab="${k}">${l}</button>`)
      .join("") + `<button id="cmLangToggle" class="report-tab px-4 py-2" type="button">${uiLang === "ar" ? "English" : "العربية"}</button>`;
    $("cmLangToggle").onclick = toggleUiLanguage;
    document.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; openCase = null; reporting = null; render(); }));
  }

  async function render() {
    ensure();
    renderTabs();
    const b = $("cmBody");
    const viewKey = `${tab}|${openCase}|${reporting}`;
    const same = b.firstChild && b.dataset.view === viewKey; // re-rendering the same screen (toggle, after a save): dim it instead of blanking it
    if (same) { b.style.opacity = ".55"; b.style.pointerEvents = "none"; }
    else b.innerHTML = '<div class="text-center p-8 text-gray-400">Loading...</div>';
    b.dataset.view = viewKey;
    await lookups();
    hydrateV4Lists();
    renderTabs(); // profile flags are known now
    // a supervisor sees every case by default (the "only my cases" tick boxes stay available)
    if (!mineDefaulted && me()) { mineDefaulted = true; if (isSupervisor()) { showMine = false; alogMine = false; } }
    await detectFinCol();
    try {
      if (reporting === "supinc_search") return supIncSearch(b);
      if (openCase) return reporting === "issue" ? await issueForm(b) : reporting === "ovr" ? await incidentForm(b) : reporting === "action" ? await actionForm4(b) : reporting === "claim" ? await claimForm(b) : reporting === "supinc" ? await supIncForm(b) : reporting === "outreach" ? await outreachForm(b) : await caseDetail(b);
      if (tab === "contacts") return await contactsTab(b);
      if (tab === "realloc") return await reallocTab(b);
      if (tab === "import" && isSupervisor()) return await importTab(b);
      if (tab === "actions") return await actionLogTab(b);
      if (tab === "new") return newCase(b);
      if (tab === "pending") return await pending(b);
      if (tab === "perf" && isSupervisor()) return await performance(b);
      return await casesList(b);
    } catch (e) {
      b.innerHTML = `<div class="text-red-600 p-5">${esc(errMsg(e, "Failed to load. Make sure case_management_v2.sql, patch2 and patch3 have been applied."))}</div>`;
    } finally {
      if (!openCase && !reporting && ["cases", "actions", "pending", "contacts"].includes(tab) && b.firstElementChild && !b.querySelector("#cmFinLegend")) { const lg = finLegend(); if (lg) b.insertAdjacentHTML("afterbegin", lg.replace("<div ", '<div id="cmFinLegend" ')); }
      b.style.opacity = ""; b.style.pointerEvents = "";
      applyUiLanguage();
      refreshOutreachBanner(); // not awaited: the screen is already usable
    }
  }


  /* ---------------- interface language (display only) ---------------- */
  let uiLang = localStorage.getItem("cm_ui_lang") || "en";
  const UI_AR = {"← Back": "→ رجوع", "Action Log": "سجل الإجراءات", "What to do here": "ماذا تفعل هنا", "+ Record Action": "+ تسجيل إجراء", "+ Patient Claim": "+ شكوى / صعوبة من المريض", "+ Record Incident (supervisor)": "+ تسجيل حادثة (للمشرف)", "+ Record Incident": "+ تسجيل حادثة", "Record Action": "تسجيل إجراء", "Patient Claim": "شكوى / صعوبة من المريض", "Record Incident (supervisors only)": "تسجيل حادثة (للمشرفين فقط)", "Use this form when NO incident happened: the patient was admitted for a service, you gave instructions, or the patient asked for something you fulfilled.": "استخدم هذا النموذج عندما لا تكون هناك حادثة: دخل المريض لتلقي خدمة، أو أعطيته تعليمات، أو طلب شيئًا وتمت تلبيته.", "Describe what happened and what you did or instructed. The date and time you save are recorded automatically.": "اكتب ما حدث وما قمت به أو وجّهت به. يُسجَّل تاريخ ووقت الحفظ تلقائيًا.", "If the matter is already finished, choose Yes and close it now. Otherwise choose No and close it later from the case page.": "إذا انتهى الأمر اختر «نعم» وأغلقه الآن، وإلا اختر «لا» وأغلقه لاحقًا من صفحة الحالة.", "If something went wrong, use Log Case Issue or Patient Claim instead.": "إذا حدث خلل ما فاستخدم «تسجيل مشكلة حالة» أو «شكوى / صعوبة من المريض» بدلًا من ذلك.", "Record Type": "نوع السجل", "Service (X)": "الخدمة (X)", "Date & Time of the event": "تاريخ ووقت الحدث", "What happened (admitted for which service / what the patient asked or explained)": "ماذا حدث (دخل لأي خدمة / ما الذي طلبه المريض أو شرحه)", "What the case manager did or instructed": "ما قام به مدير الحالة أو وجّه به", "Is the matter already finished? *": "هل انتهى الأمر؟ *", "Yes, close it now": "نعم، أغلقه الآن", "No, keep it open": "لا، أبقه مفتوحًا", "Closing action": "إجراء الإغلاق", "Closing note (optional)": "ملاحظة الإغلاق (اختياري)", "Save Action": "حفظ الإجراء", "Service actions": "الإجراءات الخدمية", "Patient claims": "شكاوى وصعوبات المريض", "Supervisor incidents": "حوادث المشرفين", "Record non-incident actions, difficulties raised by the patient (claims), and supervisor incidents here. Every entry is time-stamped automatically.": "سجّل هنا الإجراءات التي ليست حوادث، والصعوبات التي يطرحها المريض (الشكاوى)، وحوادث المشرفين. كل إدخال يُختم بالوقت تلقائيًا.", "No service actions recorded on this case": "لا توجد إجراءات خدمية مسجلة على هذه الحالة", "No patient claims recorded on this case": "لا توجد شكاوى مسجلة على هذه الحالة", "No supervisor incidents on this case": "لا توجد حوادث مشرفين على هذه الحالة", "Service open": "إجراء مفتوح", "Claim open": "شكوى مفتوحة", "Awaiting case manager": "بانتظار مدير الحالة", "Awaiting supervisor closure": "بانتظار إغلاق المشرف", "Meets standard": "يستوفي المعيار", "Partially meets standard": "يستوفي المعيار جزئيًا", "Does not meet standard": "لا يستوفي المعيار", "Close this action": "إغلاق هذا الإجراء", "Close Action": "إغلاق الإجراء", "closed after": "أُغلق بعد", "Waiting for the case manager to close this action": "بانتظار إغلاق مدير الحالة لهذا الإجراء", "Closing target exceeded": "تجاوز زمن الإغلاق المستهدف", "What was done": "ما تم تنفيذه", "Event": "الحدث", "Recorded": "سُجّل", "Claim category": "فئة الشكوى", "Claim Category": "فئة الشكوى", "Claim details": "تفاصيل الشكوى", "Claim details (what the patient is facing, in the patient's words)": "تفاصيل الشكوى (ما يواجهه المريض، بكلمات المريض)", "Save Claim": "حفظ الشكوى", "Use this form when the patient raised a difficulty or complaint. Choose the closest category and describe it in free text.": "استخدم هذا النموذج عندما يطرح المريض صعوبة أو شكوى. اختر أقرب فئة واشرحها بنص حر.", "The date and time are recorded automatically and the claim appears in your Pending Actions until you document what you did.": "يُسجَّل التاريخ والوقت تلقائيًا، وتظهر الشكوى في إجراءاتك المعلّقة إلى أن توثّق ما قمت به.", "Document what you did about this claim; resolve it when the patient's difficulty is settled.": "وثّق ما قمت به بشأن هذه الشكوى، وأغلقها عند حل صعوبة المريض.", "Claim logged: now pending your action": "تم تسجيل الشكوى: بانتظار إجرائك", "Failed to save claim": "تعذّر حفظ الشكوى", "Document what you did about this claim": "وثّق ما قمت به بشأن هذه الشكوى", "Action taken regarding this claim": "الإجراء المتخذ بخصوص هذه الشكوى", "Standards check": "فحص مطابقة المعايير", "Standards: in progress": "المعايير: قيد التقييم", "Meets standards": "يستوفي المعايير", "Below standards": "دون المعايير", "First action within {0}": "أول إجراء خلال {0}", "Resolved within {0}": "الحل خلال {0}", "Supervisor review": "مراجعة المشرف", "Not reviewed yet": "لم تتم المراجعة بعد", "Review result": "نتيجة المراجعة", "Review this claim against the standard": "راجع هذه الشكوى وفق المعيار", "Review note (optional)": "ملاحظة المراجعة (اختياري)", "Save Claim Review": "حفظ مراجعة الشكوى", "next follow-up": "المتابعة التالية", "Logged by": "سُجّلت بواسطة", "Raised": "سُجّلت في", "Recorded by": "سجّلها", "Occurred": "وقت الحدوث", "Case manager responsible": "مدير الحالة المسؤول", "Case supervisor": "مشرف الحالة", "Patient and case": "المريض والحالة", "Change patient": "تغيير المريض", "Search the patient by name, national ID, or DMS number *": "ابحث عن المريض بالاسم أو الرقم القومي أو رقم DMS *", "Search a patient to see their registered data and responsible case manager, then record the incident.": "ابحث عن المريض لتظهر بياناته المسجلة ومدير الحالة المسؤول، ثم سجّل الحادثة.", "The incident is attached to the case manager responsible and appears in their Pending Actions.": "تُسجَّل الحادثة على مدير الحالة المسؤول وتظهر في إجراءاته المعلّقة.", "The case manager can add actions until you close the incident. You close it from the case page once it is settled.": "يستطيع مدير الحالة إضافة إجراءات إلى أن تغلق أنت الحادثة. تغلقها من صفحة الحالة بعد حلها.", "No registered case: an incident can only be recorded on a registered case": "لا توجد حالة مسجلة: يمكن تسجيل الحادثة على حالة مسجلة فقط", "Incident Category": "فئة الحادثة", "Date & Time of the incident": "تاريخ ووقت الحادثة", "What happened": "ماذا حدث", "Incident description (at least 15 characters)": "وصف الحادثة (15 حرفًا على الأقل)", "Save Incident": "حفظ الحادثة", "You manage this case yourself. Ask another supervisor to record the incident.": "أنت تدير هذه الحالة بنفسك. اطلب من مشرف آخر تسجيل الحادثة.", "Incident recorded: the case manager can now see it and respond": "تم تسجيل الحادثة: يستطيع مدير الحالة رؤيتها والرد عليها", "Failed to record incident": "تعذّر تسجيل الحادثة", "Awaiting the case manager's response": "بانتظار استجابة مدير الحالة", "Closed by the supervisor": "أغلقها المشرف", "Closed by": "أغلقها", "Closed by the supervisor: no further action is required from the case manager.": "أغلقها المشرف: لا يلزم أي إجراء إضافي من مدير الحالة.", "Record your action": "سجّل إجراءك", "Action taken on this incident": "الإجراء المتخذ بشأن هذه الحادثة", "This action closes the incident": "هذا الإجراء يغلق الحادثة", "Save Incident Action": "حفظ إجراء الحادثة", "Close this incident? The case manager will no longer be able to add actions.": "إغلاق هذه الحادثة؟ لن يستطيع مدير الحالة إضافة إجراءات بعد ذلك.", "Response target missed": "تجاوز زمن الاستجابة المستهدف", "Closure target exceeded": "تجاوز زمن الإغلاق المستهدف", "View only: you cannot act on this incident": "للعرض فقط: لا يمكنك اتخاذ إجراء على هذه الحادثة", "Supervisor": "المشرف", "Closing the incident": "إغلاق الحادثة", "Response target": "زمن الاستجابة المستهدف", "Closure target": "زمن الإغلاق المستهدف", "Incident action saved": "تم حفظ إجراء الحادثة", "Failed to save incident action": "تعذّر حفظ إجراء الحادثة", "Record Action: choose the case": "تسجيل إجراء: اختر الحالة", "Patient Claim: choose the case": "شكوى المريض: اختر الحالة", "Pick the active case you manage or supervise. Type to filter by patient name, DMS number or case number.": "اختر الحالة النشطة التي تديرها أو تشرف عليها. اكتب للتصفية باسم المريض أو رقم DMS أو رقم الحالة.", "Filter by name, DMS number or case number": "صفِّ بالاسم أو رقم DMS أو رقم الحالة", "No active case matches": "لا توجد حالة نشطة مطابقة", "Choose": "اختيار", "Open a case to see its details and to document actions.": "افتح الحالة لعرض تفاصيلها وتوثيق الإجراءات.", "Use + Record Action for routine non-incident work (admissions, instructions, fulfilled requests).": "استخدم «+ تسجيل إجراء» للأعمال الروتينية التي ليست حوادث (دخول، تعليمات، طلبات تمت تلبيتها).", "Use + Patient Claim when the patient raises a difficulty; then document what you did about it.": "استخدم «+ شكوى / صعوبة من المريض» عندما يطرح المريض صعوبة، ثم وثّق ما قمت به.", "Supervisors: use + Record Incident to record an incident against a patient's case manager.": "المشرفون: استخدموا «+ تسجيل حادثة» لتسجيل حادثة على مدير حالة المريض.", "Rows marked in red are late against their target. Click Open to act on them.": "الصفوف الحمراء متأخرة عن المستهدف. اضغط «فتح» لاتخاذ إجراء.", "Include closed / resolved records": "تضمين السجلات المغلقة / المحلولة", "Service action": "إجراء خدمي", "Patient claim": "شكوى مريض", "Supervisor incident": "حادثة مشرف", "Awaiting your review": "بانتظار مراجعتك", "Nothing to show": "لا شيء للعرض", "Follow-up {0}": "المتابعة {0}", "The Action Log is not available yet. Ask the administrator to run case_management_v4_actions.sql in the database.": "سجل الإجراءات غير متاح بعد. اطلب من مسؤول النظام تشغيل ملف case_management_v4_actions.sql في قاعدة البيانات.", "What to do next on this case": "ماذا تفعل لاحقًا في هذه الحالة", "Nothing is waiting on this case. Record new work with the buttons below.": "لا شيء ينتظر في هذه الحالة. سجّل عملًا جديدًا بالأزرار أدناه.", "This case is closed. To record new work, reopen it (Closed Case section at the bottom).": "هذه الحالة مغلقة. لتسجيل عمل جديد أعد فتحها (قسم «حالة مغلقة» بالأسفل).", "Define the patient's current journey stage (Patient Journey section).": "حدّد المرحلة الحالية لرحلة المريض (قسم «رحلة المريض»).", "{0} case issue(s) are open: document an action on each (Case Issues section).": "{0} مشكلة مفتوحة: وثّق إجراءً على كل منها (قسم مشكلات الحالة).", "{0} patient claim(s) are waiting for an action (Action Log section).": "{0} شكوى مريض بانتظار إجراء (قسم سجل الإجراءات).", "{0} service action(s) are still open: close them once the matter is finished (Action Log section).": "{0} إجراء خدمي ما زال مفتوحًا: أغلقه عند انتهاء الأمر (قسم سجل الإجراءات).", "{0} supervisor incident(s) need your response (Action Log section).": "{0} حادثة مشرف تحتاج استجابتك (قسم سجل الإجراءات).", "{0} supervisor incident(s) you recorded are not closed yet (Action Log section).": "{0} حادثة سجّلتها لم تُغلق بعد (قسم سجل الإجراءات).", "{0} resolved claim(s) are waiting for your standards review (Action Log section).": "{0} شكوى محلولة بانتظار مراجعتك للمعايير (قسم سجل الإجراءات).", "Before closing, finish these open Action Log items: {0} service action(s), {1} claim(s), {2} incident(s).": "قبل الإغلاق أنهِ هذه البنود المفتوحة في سجل الإجراءات: {0} إجراء خدمي، {1} شكوى، {2} حادثة.", "Close the open Action Log items first (service actions, claims, incidents)": "أغلق أولًا بنود سجل الإجراءات المفتوحة (إجراءات خدمية، شكاوى، حوادث)", "Action Log: team overview": "سجل الإجراءات: نظرة على الفريق", "Service actions, patient claims and supervisor incidents of your team. A claim meets the standard when its first action and its resolution are within target, unless you review it yourself.": "الإجراءات الخدمية وشكاوى المرضى وحوادث المشرفين لفريقك. تستوفي الشكوى المعيار عندما يكون أول إجراء وحلها ضمن المستهدف، ما لم تراجعها أنت بنفسك.", "Claims meeting standards (team)": "الشكاوى المستوفية للمعايير (الفريق)", "Resolved claims awaiting your review": "شكاوى محلولة بانتظار مراجعتك", "Incidents you recorded": "الحوادث التي سجّلتها", "Your incidents closed on target": "حوادثك المغلقة ضمن المستهدف", "{0} of {1}": "{0} من {1}", "Service actions logged": "إجراءات خدمية مسجلة", "Service closed on target": "مغلقة ضمن المستهدف", "Claims": "الشكاوى", "Open claims": "شكاوى مفتوحة", "Claims meeting standards": "شكاوى مستوفية للمعايير", "Incidents received": "حوادث مستلمة", "Open incidents": "حوادث مفتوحة", "Incident response on target": "الاستجابة للحوادث ضمن المستهدف", "Open claims needing review": "شكاوى بانتظار المراجعة", "No team data in this period": "لا توجد بيانات للفريق في هذه الفترة", "Logged": "المسجلة", "Closed on target": "مغلقة ضمن المستهدف", "Pick the active case": "اختر الحالة النشطة", "Only the case manager or supervisor of this case can record actions": "فقط مدير الحالة أو مشرفها يمكنه تسجيل الإجراءات", "This case is closed. Reopen it before recording new actions": "هذه الحالة مغلقة. أعد فتحها قبل تسجيل إجراءات جديدة", "Record type is required": "نوع السجل مطلوب", "What happened is required": "وصف ما حدث مطلوب", "The action or instruction given is required": "الإجراء أو التعليمات المقدمة مطلوبة", "The date and time cannot be in the future": "لا يمكن أن يكون التاريخ والوقت في المستقبل", "Select the closing action": "اختر إجراء الإغلاق", "Only the case manager or supervisor of this case can close this action": "فقط مدير الحالة أو مشرفها يمكنه إغلاق هذا الإجراء", "This action is already closed": "هذا الإجراء مغلق بالفعل", "Only the case manager or supervisor of this case can record a claim": "فقط مدير الحالة أو مشرفها يمكنه تسجيل شكوى", "This case is closed. Reopen it before recording new claims": "هذه الحالة مغلقة. أعد فتحها قبل تسجيل شكاوى جديدة", "Claim category is required": "فئة الشكوى مطلوبة", "Describe the claim (at least 10 characters)": "اكتب وصف الشكوى (10 أحرف على الأقل)", "Only the case manager or supervisor of this case can act on this claim": "فقط مدير الحالة أو مشرفها يمكنه اتخاذ إجراء على هذه الشكوى", "This claim is already resolved": "هذه الشكوى محلولة بالفعل", "Select a valid outcome": "اختر نتيجة صحيحة", "Method is required": "الوسيلة مطلوبة", "Describe the action taken (at least 10 characters)": "اكتب الإجراء المتخذ (10 أحرف على الأقل)", "Next follow-up date is required": "تاريخ المتابعة التالية مطلوب", "Only the case supervisor (who is not the case manager) can review this claim": "فقط مشرف الحالة (الذي ليس مدير الحالة) يمكنه مراجعة هذه الشكوى", "A claim can be reviewed once it is resolved": "يمكن مراجعة الشكوى بعد حلها", "Select the review result": "اختر نتيجة المراجعة", "Only case management supervisors can record incidents": "فقط مشرفو إدارة الحالات يمكنهم تسجيل الحوادث", "You manage this case yourself. Ask another supervisor to record the incident": "أنت تدير هذه الحالة بنفسك. اطلب من مشرف آخر تسجيل الحادثة", "Incident category is required": "فئة الحادثة مطلوبة", "Select the priority": "اختر الأولوية", "Describe the incident (at least 15 characters)": "اكتب وصف الحادثة (15 حرفًا على الأقل)", "This incident is already closed": "هذه الحادثة مغلقة بالفعل", "You are not allowed to act on this incident": "غير مسموح لك باتخاذ إجراء على هذه الحادثة", "Only the supervisor can close an incident": "فقط المشرف يمكنه إغلاق الحادثة", "Case not found": "الحالة غير موجودة", "Not signed in": "لم يتم تسجيل الدخول", "Action recorded": "تم تسجيل الإجراء", "Action recorded and closed": "تم تسجيل الإجراء وإغلاقه", "Action closed": "تم إغلاق الإجراء", "Claim action saved": "تم حفظ إجراء الشكوى", "Claim review saved": "تم حفظ مراجعة الشكوى", "Failed to save action": "تعذّر حفظ الإجراء", "Failed to close action": "تعذّر إغلاق الإجراء", "Failed to save review": "تعذّر حفظ المراجعة", "Only case management supervisors can record incidents.": "فقط مشرفو إدارة الحالات يمكنهم تسجيل الحوادث.", "Describe the action taken (at least 10 characters).": "اكتب الإجراء المتخذ (10 أحرف على الأقل).", "Done": "تم", "Days": "أيام", "days": "يومًا", "Diagnosis to first treatment": "من التشخيص إلى أول علاج", "Selected patient": "المريض المختار", "Already registered — case": "مسجّل مسبقًا — الحالة", "Case Issues": "مشكلات الحالة", "Case No.:": "رقم الحالة:", "Cases": "الحالات", "My Pending Actions": "إجراءاتي المعلقة", "+ Register Case": "+ تسجيل حالة", "Performance": "الأداء", "English": "الإنجليزية", "Arabic": "العربية"};
  const UI_EN = {"→ رجوع": "← Back", "سجل الإجراءات": "Action Log", "ماذا تفعل هنا": "What to do here", "+ تسجيل إجراء": "+ Record Action", "+ شكوى / صعوبة من المريض": "+ Patient Claim", "+ تسجيل حادثة (للمشرف)": "+ Record Incident (supervisor)", "+ تسجيل حادثة": "+ Record Incident", "تسجيل إجراء": "Record Action", "شكوى / صعوبة من المريض": "Patient Claim", "تسجيل حادثة (للمشرفين فقط)": "Record Incident (supervisors only)", "استخدم هذا النموذج عندما لا تكون هناك حادثة: دخل المريض لتلقي خدمة، أو أعطيته تعليمات، أو طلب شيئًا وتمت تلبيته.": "Use this form when NO incident happened: the patient was admitted for a service, you gave instructions, or the patient asked for something you fulfilled.", "اكتب ما حدث وما قمت به أو وجّهت به. يُسجَّل تاريخ ووقت الحفظ تلقائيًا.": "Describe what happened and what you did or instructed. The date and time you save are recorded automatically.", "إذا انتهى الأمر اختر «نعم» وأغلقه الآن، وإلا اختر «لا» وأغلقه لاحقًا من صفحة الحالة.": "If the matter is already finished, choose Yes and close it now. Otherwise choose No and close it later from the case page.", "إذا حدث خلل ما فاستخدم «تسجيل مشكلة حالة» أو «شكوى / صعوبة من المريض» بدلًا من ذلك.": "If something went wrong, use Log Case Issue or Patient Claim instead.", "نوع السجل": "Record Type", "الخدمة (X)": "Service (X)", "تاريخ ووقت الحدث": "Date & Time of the event", "ماذا حدث (دخل لأي خدمة / ما الذي طلبه المريض أو شرحه)": "What happened (admitted for which service / what the patient asked or explained)", "ما قام به مدير الحالة أو وجّه به": "What the case manager did or instructed", "هل انتهى الأمر؟ *": "Is the matter already finished? *", "نعم، أغلقه الآن": "Yes, close it now", "لا، أبقه مفتوحًا": "No, keep it open", "إجراء الإغلاق": "Closing action", "ملاحظة الإغلاق (اختياري)": "Closing note (optional)", "حفظ الإجراء": "Save Action", "الإجراءات الخدمية": "Service actions", "شكاوى وصعوبات المريض": "Patient claims", "حوادث المشرفين": "Supervisor incidents", "سجّل هنا الإجراءات التي ليست حوادث، والصعوبات التي يطرحها المريض (الشكاوى)، وحوادث المشرفين. كل إدخال يُختم بالوقت تلقائيًا.": "Record non-incident actions, difficulties raised by the patient (claims), and supervisor incidents here. Every entry is time-stamped automatically.", "لا توجد إجراءات خدمية مسجلة على هذه الحالة": "No service actions recorded on this case", "لا توجد شكاوى مسجلة على هذه الحالة": "No patient claims recorded on this case", "لا توجد حوادث مشرفين على هذه الحالة": "No supervisor incidents on this case", "إجراء مفتوح": "Service open", "شكوى مفتوحة": "Claim open", "بانتظار مدير الحالة": "Awaiting case manager", "بانتظار إغلاق المشرف": "Awaiting supervisor closure", "يستوفي المعيار": "Meets standard", "يستوفي المعيار جزئيًا": "Partially meets standard", "لا يستوفي المعيار": "Does not meet standard", "إغلاق هذا الإجراء": "Close this action", "إغلاق الإجراء": "Close Action", "أُغلق بعد": "closed after", "بانتظار إغلاق مدير الحالة لهذا الإجراء": "Waiting for the case manager to close this action", "تجاوز زمن الإغلاق المستهدف": "Closure target exceeded", "ما تم تنفيذه": "What was done", "الحدث": "Event", "سُجّل": "Recorded", "فئة الشكوى": "Claim Category", "تفاصيل الشكوى": "Claim details", "تفاصيل الشكوى (ما يواجهه المريض، بكلمات المريض)": "Claim details (what the patient is facing, in the patient's words)", "حفظ الشكوى": "Save Claim", "استخدم هذا النموذج عندما يطرح المريض صعوبة أو شكوى. اختر أقرب فئة واشرحها بنص حر.": "Use this form when the patient raised a difficulty or complaint. Choose the closest category and describe it in free text.", "يُسجَّل التاريخ والوقت تلقائيًا، وتظهر الشكوى في إجراءاتك المعلّقة إلى أن توثّق ما قمت به.": "The date and time are recorded automatically and the claim appears in your Pending Actions until you document what you did.", "وثّق ما قمت به بشأن هذه الشكوى، وأغلقها عند حل صعوبة المريض.": "Document what you did about this claim; resolve it when the patient's difficulty is settled.", "تم تسجيل الشكوى: بانتظار إجرائك": "Claim logged: now pending your action", "تعذّر حفظ الشكوى": "Failed to save claim", "وثّق ما قمت به بشأن هذه الشكوى": "Document what you did about this claim", "الإجراء المتخذ بخصوص هذه الشكوى": "Action taken regarding this claim", "فحص مطابقة المعايير": "Standards check", "المعايير: قيد التقييم": "Standards: in progress", "يستوفي المعايير": "Meets standards", "دون المعايير": "Below standards", "أول إجراء خلال {0}": "First action within {0}", "الحل خلال {0}": "Resolved within {0}", "مراجعة المشرف": "Supervisor review", "لم تتم المراجعة بعد": "Not reviewed yet", "نتيجة المراجعة": "Review result", "راجع هذه الشكوى وفق المعيار": "Review this claim against the standard", "ملاحظة المراجعة (اختياري)": "Review note (optional)", "حفظ مراجعة الشكوى": "Save Claim Review", "المتابعة التالية": "next follow-up", "سُجّلت بواسطة": "Logged by", "سُجّلت في": "Raised", "سجّلها": "Recorded by", "وقت الحدوث": "Occurred", "مدير الحالة المسؤول": "Case manager responsible", "مشرف الحالة": "Case supervisor", "المريض والحالة": "Patient and case", "تغيير المريض": "Change patient", "ابحث عن المريض بالاسم أو الرقم القومي أو رقم DMS *": "Search the patient by name, national ID, or DMS number *", "ابحث عن المريض لتظهر بياناته المسجلة ومدير الحالة المسؤول، ثم سجّل الحادثة.": "Search a patient to see their registered data and responsible case manager, then record the incident.", "تُسجَّل الحادثة على مدير الحالة المسؤول وتظهر في إجراءاته المعلّقة.": "The incident is attached to the case manager responsible and appears in their Pending Actions.", "يستطيع مدير الحالة إضافة إجراءات إلى أن تغلق أنت الحادثة. تغلقها من صفحة الحالة بعد حلها.": "The case manager can add actions until you close the incident. You close it from the case page once it is settled.", "لا توجد حالة مسجلة: يمكن تسجيل الحادثة على حالة مسجلة فقط": "No registered case: an incident can only be recorded on a registered case", "فئة الحادثة": "Incident Category", "تاريخ ووقت الحادثة": "Date & Time of the incident", "ماذا حدث": "What happened", "وصف الحادثة (15 حرفًا على الأقل)": "Incident description (at least 15 characters)", "حفظ الحادثة": "Save Incident", "أنت تدير هذه الحالة بنفسك. اطلب من مشرف آخر تسجيل الحادثة.": "You manage this case yourself. Ask another supervisor to record the incident.", "تم تسجيل الحادثة: يستطيع مدير الحالة رؤيتها والرد عليها": "Incident recorded: the case manager can now see it and respond", "تعذّر تسجيل الحادثة": "Failed to record incident", "بانتظار استجابة مدير الحالة": "Awaiting the case manager's response", "أغلقها المشرف": "Closed by the supervisor", "أغلقها": "Closed by", "أغلقها المشرف: لا يلزم أي إجراء إضافي من مدير الحالة.": "Closed by the supervisor: no further action is required from the case manager.", "سجّل إجراءك": "Record your action", "الإجراء المتخذ بشأن هذه الحادثة": "Action taken on this incident", "هذا الإجراء يغلق الحادثة": "This action closes the incident", "حفظ إجراء الحادثة": "Save Incident Action", "إغلاق هذه الحادثة؟ لن يستطيع مدير الحالة إضافة إجراءات بعد ذلك.": "Close this incident? The case manager will no longer be able to add actions.", "تجاوز زمن الاستجابة المستهدف": "Response target missed", "للعرض فقط: لا يمكنك اتخاذ إجراء على هذه الحادثة": "View only: you cannot act on this incident", "المشرف": "Supervisor", "إغلاق الحادثة": "Closing the incident", "زمن الاستجابة المستهدف": "Response target", "زمن الإغلاق المستهدف": "Closure target", "تم حفظ إجراء الحادثة": "Incident action saved", "تعذّر حفظ إجراء الحادثة": "Failed to save incident action", "تسجيل إجراء: اختر الحالة": "Record Action: choose the case", "شكوى المريض: اختر الحالة": "Patient Claim: choose the case", "اختر الحالة النشطة التي تديرها أو تشرف عليها. اكتب للتصفية باسم المريض أو رقم DMS أو رقم الحالة.": "Pick the active case you manage or supervise. Type to filter by patient name, DMS number or case number.", "صفِّ بالاسم أو رقم DMS أو رقم الحالة": "Filter by name, DMS number or case number", "لا توجد حالة نشطة مطابقة": "No active case matches", "اختيار": "Choose", "افتح الحالة لعرض تفاصيلها وتوثيق الإجراءات.": "Open a case to see its details and to document actions.", "استخدم «+ تسجيل إجراء» للأعمال الروتينية التي ليست حوادث (دخول، تعليمات، طلبات تمت تلبيتها).": "Use + Record Action for routine non-incident work (admissions, instructions, fulfilled requests).", "استخدم «+ شكوى / صعوبة من المريض» عندما يطرح المريض صعوبة، ثم وثّق ما قمت به.": "Use + Patient Claim when the patient raises a difficulty; then document what you did about it.", "المشرفون: استخدموا «+ تسجيل حادثة» لتسجيل حادثة على مدير حالة المريض.": "Supervisors: use + Record Incident to record an incident against a patient's case manager.", "الصفوف الحمراء متأخرة عن المستهدف. اضغط «فتح» لاتخاذ إجراء.": "Rows marked in red are late against their target. Click Open to act on them.", "تضمين السجلات المغلقة / المحلولة": "Include closed / resolved records", "إجراء خدمي": "Service action", "شكوى مريض": "Patient claim", "حادثة مشرف": "Supervisor incident", "بانتظار مراجعتك": "Awaiting your review", "لا شيء للعرض": "Nothing to show", "المتابعة {0}": "Follow-up {0}", "سجل الإجراءات غير متاح بعد. اطلب من مسؤول النظام تشغيل ملف case_management_v4_actions.sql في قاعدة البيانات.": "The Action Log is not available yet. Ask the administrator to run case_management_v4_actions.sql in the database.", "ماذا تفعل لاحقًا في هذه الحالة": "What to do next on this case", "لا شيء ينتظر في هذه الحالة. سجّل عملًا جديدًا بالأزرار أدناه.": "Nothing is waiting on this case. Record new work with the buttons below.", "هذه الحالة مغلقة. لتسجيل عمل جديد أعد فتحها (قسم «حالة مغلقة» بالأسفل).": "This case is closed. To record new work, reopen it (Closed Case section at the bottom).", "حدّد المرحلة الحالية لرحلة المريض (قسم «رحلة المريض»).": "Define the patient's current journey stage (Patient Journey section).", "{0} مشكلة مفتوحة: وثّق إجراءً على كل منها (قسم مشكلات الحالة).": "{0} case issue(s) are open: document an action on each (Case Issues section).", "{0} شكوى مريض بانتظار إجراء (قسم سجل الإجراءات).": "{0} patient claim(s) are waiting for an action (Action Log section).", "{0} إجراء خدمي ما زال مفتوحًا: أغلقه عند انتهاء الأمر (قسم سجل الإجراءات).": "{0} service action(s) are still open: close them once the matter is finished (Action Log section).", "{0} حادثة مشرف تحتاج استجابتك (قسم سجل الإجراءات).": "{0} supervisor incident(s) need your response (Action Log section).", "{0} حادثة سجّلتها لم تُغلق بعد (قسم سجل الإجراءات).": "{0} supervisor incident(s) you recorded are not closed yet (Action Log section).", "{0} شكوى محلولة بانتظار مراجعتك للمعايير (قسم سجل الإجراءات).": "{0} resolved claim(s) are waiting for your standards review (Action Log section).", "قبل الإغلاق أنهِ هذه البنود المفتوحة في سجل الإجراءات: {0} إجراء خدمي، {1} شكوى، {2} حادثة.": "Before closing, finish these open Action Log items: {0} service action(s), {1} claim(s), {2} incident(s).", "أغلق أولًا بنود سجل الإجراءات المفتوحة (إجراءات خدمية، شكاوى، حوادث)": "Close the open Action Log items first (service actions, claims, incidents)", "سجل الإجراءات: نظرة على الفريق": "Action Log: team overview", "الإجراءات الخدمية وشكاوى المرضى وحوادث المشرفين لفريقك. تستوفي الشكوى المعيار عندما يكون أول إجراء وحلها ضمن المستهدف، ما لم تراجعها أنت بنفسك.": "Service actions, patient claims and supervisor incidents of your team. A claim meets the standard when its first action and its resolution are within target, unless you review it yourself.", "الشكاوى المستوفية للمعايير (الفريق)": "Claims meeting standards (team)", "شكاوى محلولة بانتظار مراجعتك": "Resolved claims awaiting your review", "الحوادث التي سجّلتها": "Incidents you recorded", "حوادثك المغلقة ضمن المستهدف": "Your incidents closed on target", "{0} من {1}": "{0} of {1}", "إجراءات خدمية مسجلة": "Service actions logged", "مغلقة ضمن المستهدف": "Closed on target", "الشكاوى": "Claims", "شكاوى مفتوحة": "Open claims", "شكاوى مستوفية للمعايير": "Claims meeting standards", "حوادث مستلمة": "Incidents received", "حوادث مفتوحة": "Open incidents", "الاستجابة للحوادث ضمن المستهدف": "Incident response on target", "شكاوى بانتظار المراجعة": "Open claims needing review", "لا توجد بيانات للفريق في هذه الفترة": "No team data in this period", "المسجلة": "Logged", "اختر الحالة النشطة": "Pick the active case", "فقط مدير الحالة أو مشرفها يمكنه تسجيل الإجراءات": "Only the case manager or supervisor of this case can record actions", "هذه الحالة مغلقة. أعد فتحها قبل تسجيل إجراءات جديدة": "This case is closed. Reopen it before recording new actions", "نوع السجل مطلوب": "Record type is required", "وصف ما حدث مطلوب": "What happened is required", "الإجراء أو التعليمات المقدمة مطلوبة": "The action or instruction given is required", "لا يمكن أن يكون التاريخ والوقت في المستقبل": "The date and time cannot be in the future", "اختر إجراء الإغلاق": "Select the closing action", "فقط مدير الحالة أو مشرفها يمكنه إغلاق هذا الإجراء": "Only the case manager or supervisor of this case can close this action", "هذا الإجراء مغلق بالفعل": "This action is already closed", "فقط مدير الحالة أو مشرفها يمكنه تسجيل شكوى": "Only the case manager or supervisor of this case can record a claim", "هذه الحالة مغلقة. أعد فتحها قبل تسجيل شكاوى جديدة": "This case is closed. Reopen it before recording new claims", "فئة الشكوى مطلوبة": "Claim category is required", "اكتب وصف الشكوى (10 أحرف على الأقل)": "Describe the claim (at least 10 characters)", "فقط مدير الحالة أو مشرفها يمكنه اتخاذ إجراء على هذه الشكوى": "Only the case manager or supervisor of this case can act on this claim", "هذه الشكوى محلولة بالفعل": "This claim is already resolved", "اختر نتيجة صحيحة": "Select a valid outcome", "الوسيلة مطلوبة": "Method is required", "اكتب الإجراء المتخذ (10 أحرف على الأقل)": "Describe the action taken (at least 10 characters)", "تاريخ المتابعة التالية مطلوب": "Next follow-up date is required", "فقط مشرف الحالة (الذي ليس مدير الحالة) يمكنه مراجعة هذه الشكوى": "Only the case supervisor (who is not the case manager) can review this claim", "يمكن مراجعة الشكوى بعد حلها": "A claim can be reviewed once it is resolved", "اختر نتيجة المراجعة": "Select the review result", "فقط مشرفو إدارة الحالات يمكنهم تسجيل الحوادث": "Only case management supervisors can record incidents", "أنت تدير هذه الحالة بنفسك. اطلب من مشرف آخر تسجيل الحادثة": "You manage this case yourself. Ask another supervisor to record the incident", "فئة الحادثة مطلوبة": "Incident category is required", "اختر الأولوية": "Select the priority", "اكتب وصف الحادثة (15 حرفًا على الأقل)": "Describe the incident (at least 15 characters)", "هذه الحادثة مغلقة بالفعل": "This incident is already closed", "غير مسموح لك باتخاذ إجراء على هذه الحادثة": "You are not allowed to act on this incident", "فقط المشرف يمكنه إغلاق الحادثة": "Only the supervisor can close an incident", "الحالة غير موجودة": "Case not found", "لم يتم تسجيل الدخول": "Not signed in", "تم تسجيل الإجراء": "Action recorded", "تم تسجيل الإجراء وإغلاقه": "Action recorded and closed", "تم إغلاق الإجراء": "Action closed", "تم حفظ إجراء الشكوى": "Claim action saved", "تم حفظ مراجعة الشكوى": "Claim review saved", "تعذّر حفظ الإجراء": "Failed to save action", "تعذّر إغلاق الإجراء": "Failed to close action", "تعذّر حفظ المراجعة": "Failed to save review", "فقط مشرفو إدارة الحالات يمكنهم تسجيل الحوادث.": "Only case management supervisors can record incidents.", "اكتب الإجراء المتخذ (10 أحرف على الأقل).": "Describe the action taken (at least 10 characters).", "تم": "Done", "أيام": "Days", "يومًا": "days", "من التشخيص إلى أول علاج": "Diagnosis to first treatment", "المريض المختار": "Selected patient", "مسجّل مسبقًا — الحالة": "Already registered — case", "مشكلات الحالة": "Case Issues", "رقم الحالة:": "Case No.:", "الحالات": "Cases", "إجراءاتي المعلقة": "My Pending Actions", "+ تسجيل حالة": "+ Register Case", "الأداء": "Performance", "الإنجليزية": "English", "العربية": "Arabic"};
  /* ---------------- interface language engine (display only: stored values, patient names and reports stay as they are) ---------------- */
  // These two were used by the Action Log targets but never declared / loaded (ReferenceError). Targets now come from cm_v4_targets().
  let cfgRows = [], slaRows = [], v4Tg = null;
  const UI_AR_X = {"The date and time is required": "التاريخ والوقت مطلوبان", "Service (X) is required": "الخدمة (X) مطلوبة", "Invalid record type": "نوع السجل غير صالح", "Invalid closing action": "إجراء الإغلاق غير صالح", "Invalid claim category": "فئة الشكوى غير صالحة", "Invalid incident category": "فئة الحادثة غير صالحة", "This claim has already been reviewed": "تمت مراجعة هذه الشكوى بالفعل", "Admitted for a service": "دخول لتلقي خدمة", "Instruction / general guidance given": "تعليمات / إرشاد عام", "Patient explanation (not an incident)": "شرح من المريض (ليس حادثة)", "Patient request fulfilled": "تمت تلبية طلب المريض", "Follow-up call": "مكالمة متابعة", "Other (not an incident)": "أخرى (ليست حادثة)", "Patient informed": "تم إبلاغ المريض", "Request fulfilled": "تمت تلبية الطلب", "Service delivered / confirmed": "تم تقديم الخدمة / تأكيدها", "No further action needed": "لا حاجة لإجراء إضافي", "Handed over to another party": "تمت الإحالة إلى جهة أخرى", "Financial coverage / approval": "التغطية المالية / الموافقة", "Appointment delay": "تأخر موعد", "Medication access": "الحصول على الدواء", "Investigation / scan / lab": "فحص / أشعة / معمل", "Documents / reports": "مستندات / تقارير", "Transport / accommodation": "مواصلات / إقامة", "Staff behaviour": "سلوك العاملين", "Billing / payment": "الفواتير / السداد", "Information / guidance needed": "معلومات / إرشاد مطلوب", "Other": "أخرى", "Delay in handling the case": "تأخر في التعامل مع الحالة", "No follow-up": "عدم المتابعة", "Documentation problem": "مشكلة في التوثيق", "Communication problem": "مشكلة في التواصل", "Wrong information given": "معلومات خاطئة", "Policy non-compliance": "عدم الالتزام بالسياسة", "Patient complaint about the case": "شكوى المريض بخصوص الحالة", "Resolved": "تم الحل", "In progress": "قيد التنفيذ", "Awaiting response": "بانتظار الرد", "Unable to reach": "تعذر الوصول", "Declined / rejected": "مرفوض", "Escalated to supervisor": "تم التصعيد للمشرف", "Critical": "حرجة", "High": "عالية", "Medium": "متوسطة", "Low": "منخفضة", "Pending Action": "بانتظار إجراء", "In Progress": "قيد التنفيذ", "Escalated": "تم التصعيد", "Action Submitted": "تم تسجيل الإجراء", "Closed": "مغلق", "Active": "نشطة", "Case No.": "رقم الحالة", "Status": "الحالة", "Patient": "المريض", "DMS No.": "رقم DMS", "Category": "الفئة", "Financial Category": "الفئة المالية", "Cancer Type": "نوع السرطان", "Journey Stage": "مرحلة الرحلة", "Open Issues": "مشكلات مفتوحة", "Case Manager": "مدير الحالة", "Registered": "تاريخ التسجيل", "Type": "النوع", "No.": "الرقم", "Case": "الحالة", "Subject": "الموضوع", "Priority": "الأولوية", "Reported": "تاريخ البلاغ", "Waiting": "مدة الانتظار", "Flag": "تنبيه", "Open": "فتح", "Open / Edit": "فتح / تعديل", "View": "عرض", "Issue": "مشكلة", "Patient Name": "اسم المريض", "National ID": "الرقم القومي", "Method": "الوسيلة", "Outcome": "النتيجة", "Next follow-up date": "تاريخ المتابعة التالية", "Close Incident": "إغلاق الحادثة", "Incident closed": "تم إغلاق الحادثة", "Failed to close incident": "تعذّر إغلاق الحادثة", "Patient search failed": "تعذّر البحث عن المريض", "You cannot edit this case": "لا يمكنك تعديل هذه الحالة", "Select...": "اختر...", "Type at least 2 characters...": "اكتب حرفين على الأقل...", "Follow-up overdue": "المتابعة متأخرة", "Nothing is waiting for an action": "لا شيء بانتظار إجراء", "No cases": "لا توجد حالات", "Not defined": "غير محدد", "Show only cases I manage or supervise": "عرض الحالات التي أديرها أو أشرف عليها فقط", "Include closed cases": "تضمين الحالات المغلقة", "+ Register New Case": "+ تسجيل حالة جديدة", "Register New Case": "تسجيل حالة جديدة"};
  const UI_AR_X2 = {
    "Register Case": "تسجيل الحالة", "Search by name, national ID, or DMS number": "ابحث بالاسم أو الرقم القومي أو رقم DMS", "Patient DMS Number": "رقم DMS للمريض", "Patient Phone Number (optional)": "رقم هاتف المريض (اختياري)",
    "Case Manager Supervisor": "مشرف مدير الحالة", "Case Category": "فئة الحالة", "Patient Financial Category": "الفئة المالية للمريض", "Cancer Group": "مجموعة السرطان", "Cancer Group (optional)": "مجموعة السرطان (اختياري)",
    "Cancer details (optional: subtype / site)": "تفاصيل السرطان (اختياري: النوع الفرعي / الموضع)", "Age (optional)": "العمر (اختياري)", "Gender (optional)": "الجنس (اختياري)", "Cancer Stage (if known)": "مرحلة السرطان (إن عُرفت)", "Diagnosis Date (if known)": "تاريخ التشخيص (إن عُرف)",
    "No patient found for this search": "لم يُعثر على مريض لهذا البحث", "Patient (search and select from results)": "المريض (ابحث واختر من النتائج)", "This patient already has a registered case and cannot be added again.": "لهذا المريض حالة مسجلة بالفعل ولا يمكن إضافته مرة أخرى.", "Failed to save case": "تعذّر حفظ الحالة",
    "New Case - Referral": "حالة جديدة - إحالة", "Pediatric&Hematology": "الأطفال وأمراض الدم", "Private - Patient": "مريض خاص", "Bone Marrow Transplantation (BMT) - Patient": "مريض زراعة نخاع العظام (BMT)", "Male": "ذكر", "Female": "أنثى",
    "Yes": "نعم", "No": "لا", "Not applicable": "لا ينطبق", "Preventable": "يمكن منعه", "Possibly preventable": "ربما يمكن منعه", "Not preventable": "لا يمكن منعه", "Unknown": "غير معروف",
    "Last 30 days": "آخر 30 يومًا", "Last 90 days": "آخر 90 يومًا", "Last 12 months": "آخر 12 شهرًا", "All time": "كل الفترات",
    "Intake data and journey stage are complete and accurate": "بيانات الاستقبال ومرحلة الرحلة مكتملة ودقيقة", "Journey stage and next step are current (no unexplained stall)": "مرحلة الرحلة والخطوة التالية محدّثة (لا توقف غير مفسَّر)",
    "Issues are classified correctly (domain, priority, barrier source)": "المشكلات مصنفة بشكل صحيح (المجال، الأولوية، مصدر العائق)", "Actions are documented with outcome and clear notes": "الإجراءات موثقة بالنتيجة وملاحظات واضحة",
    "Follow-up commitments were met": "تم الوفاء بالتزامات المتابعة", "Patient / funder communication is documented": "التواصل مع المريض / الجهة الممولة موثق",
    "No injury (Near Miss)": "لا إصابة (حادث وشيك)", "Minor Injury": "إصابة طفيفة", "Moderate Injury": "إصابة متوسطة", "Severe Injury": "إصابة شديدة", "Death or permanent injury / loss of function (Sentinel Event)": "وفاة أو إصابة دائمة / فقدان وظيفة (حدث جسيم)",
    "A — No error, capacity to cause error": "A — لا يوجد خطأ، لكن هناك قابلية لحدوث خطأ", "B — Error that did not reach the patient": "B — خطأ لم يصل إلى المريض", "C — Error that did not reach the patient but unlikely to cause harm": "C — خطأ لم يصل إلى المريض ومن غير المرجح أن يسبب ضررًا",
    "D — Error reached the patient and could have necessitated monitoring and/or intervention": "D — خطأ وصل إلى المريض وقد يستلزم المراقبة و/أو التدخل", "E — Error that could have caused temporary harm": "E — خطأ قد يسبب ضررًا مؤقتًا",
    "F — Error that could have caused temporary harm requiring initial or prolonged hospitalization": "F — خطأ قد يسبب ضررًا مؤقتًا يستلزم دخول المستشفى أو إطالة الإقامة", "G — Error that could have resulted in permanent harm": "G — خطأ قد يؤدي إلى ضرر دائم",
    "H — Error that could have necessitated intervention to sustain life": "H — خطأ قد يستلزم تدخلًا للحفاظ على الحياة", "I — Error that could have resulted in death": "I — خطأ قد يؤدي إلى الوفاة",
    "Patient Identification": "تحديد هوية المريض", "Missing Label/ID/Barcode": "ملصق/هوية/باركود مفقود", "Wrong Label/ID/Barcode": "ملصق/هوية/باركود خاطئ", "Wrong Patient": "مريض خاطئ",
    "Medication Error": "خطأ دوائي", "Medication's Name": "اسم الدواء", "Prescription": "وصف الدواء", "Preparation & dispensing": "التحضير والصرف", "Drug administration error": "خطأ في إعطاء الدواء", "Drug condition": "حالة الدواء", "Drug monitoring": "مراقبة الدواء", "Drug availability": "توافر الدواء", "Chemotherapy": "العلاج الكيميائي",
    "Documentation": "التوثيق", "Document's Name": "اسم المستند", "Missing Documentation": "توثيق مفقود", "Incomplete Documentation": "توثيق ناقص", "Wrong Documentation": "توثيق خاطئ", "Consent missing/incomplete": "إقرار/موافقة مفقودة أو ناقصة", "Use of unapproved abbreviations": "استخدام اختصارات غير معتمدة",
    "Unauthorized entry": "إدخال غير مصرح به", "Unauthorized release of information": "إفشاء معلومات غير مصرح به", "Missed/wrong assessment": "تقييم مفقود/خاطئ", "Handover": "تسليم المناوبة",
    "Laboratory Related": "متعلق بالمعمل", "Name of Test": "اسم التحليل", "Critical Value Reporting": "الإبلاغ عن القيم الحرجة", "Delayed Test/Delayed Report": "تأخر التحليل/التقرير", "Test Results": "نتائج التحليل", "Preanalytical error": "خطأ ما قبل التحليل", "Lost sample": "عينة مفقودة", "Wrong order": "طلب خاطئ", "Lost specimen": "عينة ضائعة", "Specimen transfer": "نقل العينات", "Specimen integrity": "سلامة العينة", "Blood samples not collected": "عدم سحب عينات الدم",
    "Procedure Related": "متعلق بالإجراءات", "Name of Procedure": "اسم الإجراء", "Wrong side, wrong procedure, wrong patient": "جانب خاطئ أو إجراء خاطئ أو مريض خاطئ", "Anesthesia/procedural sedation related": "متعلق بالتخدير/التسكين الإجرائي", "Surgical count": "عدّ الأدوات الجراحية", "Foreign body retention": "احتباس جسم غريب",
    "Return to OR in the same day": "العودة لغرفة العمليات في نفس اليوم", "Discrepancy between preoperative and postoperative diagnosis": "اختلاف بين التشخيص قبل الجراحة وبعدها", "Surgical complication": "مضاعفات جراحية", "Incorrect preoperative patient preparation": "تحضير غير صحيح للمريض قبل الجراحة", "Surgical specimen handling": "التعامل مع العينات الجراحية", "Blood/blood product error": "خطأ في الدم/مشتقاته", "Delayed/cancelled": "تأخير/إلغاء",
    "Radiology Related": "متعلق بالأشعة", "Contrast reaction": "تفاعل مع المادة الصبغية", "Incorrect patient preparation": "تحضير غير صحيح للمريض", "Delayed/wrong result": "نتيجة متأخرة/خاطئة",
    "Infection Control Related": "متعلق بمكافحة العدوى", "Needle stick injury": "وخز إبرة", "Blood/body fluid splashing": "تناثر الدم/سوائل الجسم", "Break in sterile technique": "كسر في التقنية المعقمة", "Infectious disease exposure": "التعرض لمرض معدٍ", "Hospital acquired infection": "عدوى مكتسبة من المستشفى", "Disease outbreak": "تفشي مرض",
    "Hospital Acquired Pressure Ulcer": "قرحة ضغط مكتسبة من المستشفى", "Inaccurate assessment": "تقييم غير دقيق", "No assessment": "لا يوجد تقييم", "Patient Fall": "سقوط المريض", "With injury": "مع إصابة", "Without injury": "بدون إصابة",
    "Clinical Communication": "التواصل الإكلينيكي", "Details": "التفاصيل", "Suicidal Attempt": "محاولة انتحار", "Use of Blood/Blood Products": "استخدام الدم/مشتقاته", "Transfusion reaction": "رد فعل نقل الدم", "Delayed/Wrong administration time": "تأخر/خطأ في وقت الإعطاء", "Inappropriate storage of blood": "تخزين غير مناسب للدم",
    "Admission / Discharge": "الدخول / الخروج", "Early discharge from ICU/Inpatient": "خروج مبكر من العناية المركزة/التنويم", "Delayed discharge": "تأخر الخروج", "Incomplete process for admission": "إجراءات دخول غير مكتملة",
    "Referral / Consultation": "التحويل / الاستشارة", "Delayed response": "تأخر الاستجابة", "No documentation for referral/consultation": "لا يوجد توثيق للتحويل/الاستشارة", "Critical Result": "نتيجة حرجة", "Delay in reporting": "تأخر في الإبلاغ", "Missed reporting": "إبلاغ مفقود", "Reporting inaccurate data": "إبلاغ ببيانات غير دقيقة",
    "Oncology Treatment Related": "متعلق بعلاج الأورام", "Regimen / Treatment": "البروتوكول / العلاج", "Chemotherapy cycle delayed or missed": "تأخر أو فوات دورة العلاج الكيميائي", "Extravasation": "تسرّب الدواء خارج الوريد", "Infusion hypersensitivity reaction": "تفاعل فرط حساسية أثناء التسريب", "Febrile neutropenia not escalated": "نقص العدلات الحموي دون تصعيد",
    "Radiotherapy planning / delivery issue": "مشكلة في تخطيط/إعطاء العلاج الإشعاعي", "MDT recommendation not implemented": "عدم تنفيذ توصية الفريق متعدد التخصصات", "Treatment started beyond target interval": "بدء العلاج بعد المدة المستهدفة",
    "Transplant / Cellular Therapy Related (post-BMT)": "متعلق بالزراعة / العلاج الخلوي (بعد زراعة النخاع)", "Post-transplant monitoring missed": "فوات المتابعة بعد الزراعة", "Protective isolation breach": "خرق العزل الوقائي", "Cell product handling / labeling": "التعامل مع المنتج الخلوي / ترقيمه", "Delay in product delivery or infusion": "تأخر في تسليم أو تسريب المنتج", "Conditioning regimen discrepancy": "اختلاف في بروتوكول التهيئة",
    "Non-Clinical Incident": "حادث غير إكلينيكي", "Expired supply": "مستلزمات منتهية الصلاحية", "Equipment misuse": "سوء استخدام المعدات", "Fire hazard": "خطر حريق", "Ethical concern": "مخاوف أخلاقية", "Staff/Visitor safety/injury": "سلامة/إصابة الموظف أو الزائر", "Workplace violence": "عنف في مكان العمل",
    "Medical equipment not available": "معدات طبية غير متوفرة", "Medical equipment misuse": "سوء استخدام معدات طبية", "Medical equipment malfunction": "عطل في معدات طبية", "Chemical spill": "انسكاب كيميائي", "Gas/water leak": "تسرب غاز/مياه", "Property damage": "تلف ممتلكات", "Improper disposal of waste": "تخلص غير سليم من النفايات", "Staff injury": "إصابة موظف",
    "Non-Compliance with Policy": "عدم الالتزام بالسياسة", "Policy's Name": "اسم السياسة",
    "Patient Contacts": "التواصل مع المرضى", "Import Patients": "استيراد المرضى",
    "⏰ {0} patient(s) need a contact (call or WhatsApp) to stay within the 30-day cycle.": "⏰ {0} مريض بحاجة إلى تواصل (اتصال أو واتساب) للالتزام بدورة الـ 30 يومًا.", "{0} of them are already overdue.": "{0} منهم تجاوزوا الموعد بالفعل.", "Open Patient Contacts": "فتح التواصل مع المرضى",
    "Every active patient must be contacted (outbound call or WhatsApp) at least once every 30 days.": "يجب التواصل مع كل مريض نشط (اتصال صادر أو رسالة واتساب) مرة واحدة على الأقل كل 30 يومًا.",
    "From day 29 the patient is shown as Contact now and a reminder appears at the top of every page.": "ابتداءً من اليوم 30 يظهر المريض بحالة «تواصل الآن» ويظهر تنبيه أعلى كل صفحة.",
    "After contacting the patient press Log contact and record the result: no claim or request, a claim or request raised (it is recorded for you), or could not reach the patient.": "بعد التواصل مع المريض اضغط «تسجيل تواصل» وسجّل النتيجة: لا شكوى ولا طلب، أو طرح المريض شكوى أو طلبًا (يُسجَّل لك تلقائيًا)، أو تعذّر الوصول إلى المريض.",
    "A contact where the patient could not be reached does not stop the clock: try again.": "التواصل الذي تعذّر فيه الوصول إلى المريض لا يوقف العدّاد: حاول مرة أخرى.",
    "Show only patients who need a contact": "عرض المرضى الذين يحتاجون إلى تواصل فقط", "Show my team's patients (supervisor)": "عرض مرضى فريقي (للمشرف)",
    "Overdue": "متأخر", "Contact now (day 29+)": "تواصل الآن (اليوم 30 فأكثر)", "Up to date": "محدّث", "Phone": "الهاتف", "Last contact": "آخر تواصل", "Days since": "الأيام منذ ذلك", "Due by": "الموعد النهائي",
    "No contact yet": "لا يوجد تواصل بعد", "WhatsApp": "واتساب", "Contact now": "تواصل الآن", "Log contact": "تسجيل تواصل", "No patients to show": "لا يوجد مرضى للعرض",
    "Log patient contact": "تسجيل تواصل مع المريض", "Contact channel": "قناة التواصل", "Result of the contact": "نتيجة التواصل", "Outbound call": "اتصال صادر", "WhatsApp message": "رسالة واتساب",
    "Reached: the patient has no claim or request": "تم الوصول: لا توجد شكوى أو طلب", "Reached: the patient raised a claim / difficulty": "تم الوصول: طرح المريض شكوى / صعوبة", "Reached: the patient asked for something (request)": "تم الوصول: طلب المريض شيئًا (طلب)", "Could not reach the patient": "تعذّر الوصول إلى المريض",
    "What the patient asked for": "ما طلبه المريض", "Notes (required when the patient could not be reached)": "ملاحظات (مطلوبة عند تعذّر الوصول إلى المريض)", "Save contact": "حفظ التواصل", "Contact recorded": "تم تسجيل التواصل", "Failed to record contact": "تعذّر تسجيل التواصل",
    "Choose how you contacted the patient and what the result was.": "اختر كيف تواصلت مع المريض وما كانت النتيجة.", "If the patient raised a claim, choose the category and describe it: the claim is created for you and appears in your Pending Actions.": "إذا طرح المريض شكوى فاختر فئتها واشرحها: تُنشأ الشكوى لك وتظهر في إجراءاتك المعلقة.",
    "If the patient asked for something, describe it: it is recorded as an open service action that you close when it is fulfilled.": "إذا طلب المريض شيئًا فاشرحه: يُسجَّل كإجراء خدمي مفتوح تغلقه عند تلبيته.",
    "Only the case manager or supervisor of this case can record a contact": "فقط مدير الحالة أو مشرفها يمكنه تسجيل تواصل", "This case is closed. Reopen it before recording a contact": "هذه الحالة مغلقة. أعد فتحها قبل تسجيل تواصل", "Select the contact channel": "اختر قناة التواصل", "Select the contact result": "اختر نتيجة التواصل",
    "Describe the attempt (no answer, number unavailable, ...)": "اكتب وصف المحاولة (لا يوجد رد، الرقم غير متاح، ...)", "Describe the patient request (at least 10 characters)": "اكتب وصف طلب المريض (10 أحرف على الأقل)",
    "Paste the patient rows copied from Excel, or choose a CSV file. Columns: Patient_DMS_Number, Patient_Name, National_ID, Gender, Phone_Number.": "الصق صفوف المرضى المنسوخة من Excel أو اختر ملف CSV. الأعمدة: Patient_DMS_Number وPatient_Name وNational_ID والجنس وPhone_Number.",
    "Format the National ID and phone columns as Text in Excel so no digits are lost.": "اجعل عمودي الرقم القومي والهاتف من نوع نص (Text) في Excel حتى لا تضيع أي أرقام.",
    "Tick the case managers who will receive patients: the patients are distributed evenly between them.": "حدّد مديري الحالات الذين سيستلمون المرضى: يتم توزيع المرضى بينهم بالتساوي.",
    "Press Check file first: nothing is saved until you press Import now.": "اضغط «فحص الملف» أولًا: لا يُحفظ شيء حتى تضغط «استيراد الآن».",
    "Paste the rows here": "الصق الصفوف هنا", "or choose a CSV file": "أو اختر ملف CSV", "Case managers who receive patients": "مديرو الحالات المستلمون للمرضى", "Supervisor of the imported cases": "مشرف الحالات المستوردة",
    "Check file (no changes)": "فحص الملف (بدون تغييرات)", "Import now": "استيراد الآن", "Rows in the file": "الصفوف في الملف", "Will be imported": "سيتم استيرادها", "Imported": "تم استيرادها", "Skipped": "تم تخطيها", "Rejected": "مرفوضة",
    "Cases per case manager": "الحالات لكل مدير حالة", "Rows that need attention": "صفوف تحتاج انتباهًا", "Row": "الصف", "Result": "النتيجة", "Reason": "السبب", "Download these rows (CSV)": "تنزيل هذه الصفوف (CSV)", "Check the file first": "افحص الملف أولًا",
    "Checking...": "جارٍ الفحص...", "Importing...": "جارٍ الاستيراد...", "Import complete": "اكتمل الاستيراد", "Check complete: nothing was saved": "اكتمل الفحص: لم يُحفظ أي شيء",
    "Import {0} patients and assign them evenly to {1} case manager(s)?": "استيراد {0} مريض وتوزيعهم بالتساوي على {1} من مديري الحالات؟", "No rows found in the pasted text": "لم يتم العثور على صفوف في النص الملصق",
    "Save the sheet as CSV (or copy the cells and paste them in the box)": "احفظ الورقة بصيغة CSV (أو انسخ الخلايا والصقها في المربع)", "National ID looks like scientific notation (format the column as Text in Excel)": "الرقم القومي بصيغة علمية (اجعل العمود نصًّا في Excel)",
    "Patient name is missing": "اسم المريض مفقود", "Duplicate inside the file": "مكرر داخل الملف", "will_import": "سيتم استيراده", "imported": "تم الاستيراد", "skipped": "تم التخطي", "rejected": "مرفوض",
    "Only supervisors can import patients": "فقط المشرفون يمكنهم استيراد المرضى", "Send between 1 and 500 rows at a time": "أرسل من 1 إلى 500 صف في المرة", "Select at least one case manager": "اختر مدير حالة واحدًا على الأقل",
    "Every selected user must be an active case manager": "يجب أن يكون كل مستخدم مختار مدير حالة نشطًا", "Select a valid supervisor": "اختر مشرفًا صحيحًا", "Case category is required": "فئة الحالة مطلوبة", "Financial category is required": "الفئة المالية مطلوبة", "Import failed": "تعذّر الاستيراد", "{0} row(s) read from the file.": "تمت قراءة {0} صف من الملف."
  };
  const UI_AR_X3 = {"Search": "بحث", "Sort by": "ترتيب حسب", "Clear filters": "مسح التصفية", "All": "الكل", "Show": "عرض", "Last activity": "آخر نشاط", "Last action": "آخر إجراء", "{0} ago": "منذ {0}", "{0} of {1} shown": "{0} من {1} معروض", "Search by patient name, national ID, DMS number, case number, phone or case manager": "ابحث باسم المريض أو الرقم القومي أو رقم DMS أو رقم الحالة أو الهاتف أو مدير الحالة", "Search by patient name, national ID, DMS number, case number, entry number, subject or case manager": "ابحث باسم المريض أو الرقم القومي أو رقم DMS أو رقم الحالة أو رقم السجل أو الموضوع أو مدير الحالة", "Search by patient name, national ID, DMS number, case number, entry number or subject": "ابحث باسم المريض أو الرقم القومي أو رقم DMS أو رقم الحالة أو رقم السجل أو الموضوع", "Search by patient name, national ID, phone, DMS number, case number or case manager": "ابحث باسم المريض أو الرقم القومي أو الهاتف أو رقم DMS أو رقم الحالة أو مدير الحالة", "Search by patient name, national ID, case number, issue number or case manager": "ابحث باسم المريض أو الرقم القومي أو رقم الحالة أو رقم المشكلة أو مدير الحالة", "Registered: newest first": "التسجيل: الأحدث أولًا", "Registered: oldest first": "التسجيل: الأقدم أولًا", "Last activity: most recent first": "آخر نشاط: الأحدث أولًا", "Last activity: longest idle first": "آخر نشاط: الأطول خمولًا أولًا", "Patient name: A → Z": "اسم المريض: أ → ي", "Patient name: Z → A": "اسم المريض: ي → أ", "Case No.: low → high": "رقم الحالة: من الأقل إلى الأعلى", "Case No.: high → low": "رقم الحالة: من الأعلى إلى الأقل", "Open issues: most first": "المشكلات المفتوحة: الأكثر أولًا", "Journey stage: earliest first": "مرحلة الرحلة: الأبكر أولًا", "Journey stage: latest first": "مرحلة الرحلة: الأحدث أولًا", "Defined": "محددة", "With open issues": "لديها مشكلات مفتوحة", "No open issues": "بلا مشكلات مفتوحة", "More than 7 days ago": "قبل أكثر من 7 أيام", "More than 14 days ago": "قبل أكثر من 14 يومًا", "More than 30 days ago": "قبل أكثر من 30 يومًا", "No cases match your search or filters": "لا توجد حالات تطابق بحثك أو التصفية", "Nothing matches your search or filters": "لا شيء يطابق بحثك أو التصفية", "Needs attention first (late, then oldest)": "الأحوج للانتباه أولًا (المتأخر ثم الأقدم)", "Recorded: newest first": "التسجيل: الأحدث أولًا", "Recorded: oldest first": "التسجيل: الأقدم أولًا", "Last action: most recent first": "آخر إجراء: الأحدث أولًا", "Last action: oldest first": "آخر إجراء: الأقدم أولًا", "Late only": "المتأخر فقط", "Search by patient name or national ID, and sort by the date recorded or the last action.": "ابحث باسم المريض أو الرقم القومي، ورتّب حسب تاريخ التسجيل أو آخر إجراء.", "Waiting longest first": "الأطول انتظارًا أولًا", "Newest first": "الأحدث أولًا", "Flagged first": "المُنبَّه عنه أولًا", "Oldest first": "الأقدم أولًا", "Most flags first": "الأكثر تنبيهات أولًا", "Case manager: A → Z": "مدير الحالة: أ → ي", "Most days since contact first": "الأكثر أيامًا منذ التواصل أولًا", "Fewest days since contact first": "الأقل أيامًا منذ التواصل أولًا", "Last contact: oldest first": "آخر تواصل: الأقدم أولًا", "Last contact: newest first": "آخر تواصل: الأحدث أولًا", "Due date: soonest first": "تاريخ الاستحقاق: الأقرب أولًا", "Showing the first 100 matches: refine the search to narrow it down": "يعرض أول 100 نتيجة: دقّق البحث لتضييقها", "Pick the active case you manage or supervise. Type to filter by patient name, national ID, DMS number or case number.": "اختر الحالة النشطة التي تديرها أو تشرف عليها. اكتب للتصفية باسم المريض أو الرقم القومي أو رقم DMS أو رقم الحالة.", "Filter by name, national ID, DMS number or case number": "صفِّ بالاسم أو الرقم القومي أو رقم DMS أو رقم الحالة"};
  const UI_AR_X4 = {
    "Highlight by financial category:": "تمييز حسب الفئة المالية:",
    "No financial-category column was found in the patients table: the category saved on the case is used instead.": "لم يتم العثور على عمود للفئة المالية في جدول المرضى: تُستخدم الفئة المحفوظة على الحالة بدلًا منه.",
    "The patients table could not be read: the category saved on the case is used instead.": "تعذّرت قراءة جدول المرضى: تُستخدم الفئة المحفوظة على الحالة بدلًا منه.",
    "Supervisor: you can record an incident or a patient claim": "مشرف: يمكنك تسجيل حادثة أو شكوى مريض",
    "Claim logged: the case manager will see it in their Pending Actions": "تم تسجيل الشكوى: سيراها مدير الحالة في إجراءاته المعلّقة",
    "You are recording this claim as a supervisor on a case you do not manage. The case manager responsible will see it in their Pending Actions and document the action taken.": "أنت تسجّل هذه الشكوى بصفتك مشرفًا على حالة لا تديرها. سيراها مدير الحالة المسؤول في إجراءاته المعلّقة ويوثّق الإجراء المتخذ.",
    "Pick any active case: as a supervisor you can record a claim on a case you do not manage. Type to filter by patient name, national ID, DMS number or case number.": "اختر أي حالة نشطة: بصفتك مشرفًا يمكنك تسجيل شكوى على حالة لا تديرها. اكتب للتصفية باسم المريض أو الرقم القومي أو رقم DMS أو رقم الحالة.",
    "Date of death": "تاريخ الوفاة",
  };
  const UI_AR_X6 = {"Transfer Case": "نقل الحالة", "Transfer to": "نقل إلى", "Reason (optional)": "السبب (اختياري)", "Case transferred": "تم نقل الحالة", "Failed to transfer the case": "تعذّر نقل الحالة", "You cannot transfer this case": "لا يمكنك نقل هذه الحالة", "Select the case manager to transfer to": "اختر مدير الحالة المراد النقل إليه", "The case is already assigned to this case manager": "الحالة مسندة بالفعل لمدير الحالة هذا", "Transfer this case to {0}?": "نقل هذه الحالة إلى {0}؟", "No other active case manager is available.": "لا يوجد مدير حالة نشط آخر متاح.", "This case is closed. Reopen it before transferring.": "هذه الحالة مغلقة. أعد فتحها قبل النقل."};
  const UI_AR_X5 = {"The fast case list is not installed yet: run case_management_v6.sql in the Supabase SQL editor, then reload.": "قائمة الحالات السريعة غير مثبتة بعد: شغّل ملف case_management_v6.sql في محرر SQL ثم أعد التحميل.", "Run case_management_v6.sql in the Supabase SQL editor first.": "شغّل ملف case_management_v6.sql في محرر SQL أولًا.", "Could not load the case list": "تعذّر تحميل قائمة الحالات", "Search failed": "فشل البحث", "Showing the first 30 matches: type more of the name or the national ID to narrow it down": "يعرض أول 30 نتيجة: اكتب المزيد من الاسم أو الرقم القومي لتضييق النتائج", "Pick any active case: as the super supervisor you can record on every case. Type to filter by patient name, national ID, DMS number or case number.": "اختر أي حالة نشطة: بصفتك المشرف الأعلى يمكنك التسجيل على كل الحالات. اكتب للتصفية باسم المريض أو الرقم القومي أو رقم DMS أو رقم الحالة."};
  const UI_ALL = Object.assign(Object.create(null), UI_AR, UI_AR_X, UI_AR_X2, UI_AR_X3, UI_AR_X4, UI_AR_X5, UI_AR_X6);
  // keys that contain {0}, {1}: match the text with the numbers filled in (digits / dates / hours only, so free text is never touched)
  const TR_TEMPLATES = Object.keys(UI_ALL).filter((k) => /\{\d\}/.test(k)).map((k) => ({
    re: new RegExp("^" + k.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(\d)\}/g, "(\\d[\\w.:/%-]*(?: [hd])?)") + "$"),
    ar: UI_ALL[k],
  }));
  const TR_PREFIX = [["Died ", "تاريخ الوفاة: "], ["Selected patient: ", "المريض المختار: "], ["Already registered — case ", "مسجّل مسبقًا — الحالة "], ["Already has a case (", "لديه حالة بالفعل ("]];
  function trText(s) {
    const str = String(s), key = str.trim();
    if (!key) return s;
    const hit = (o) => str.replace(key, () => o);
    if (UI_ALL[key] !== undefined) return hit(UI_ALL[key]);
    // required fields add " *" to the label text: translate the label and keep the star
    if (key.endsWith(" *") && UI_ALL[key.slice(0, -2)] !== undefined) return hit(UI_ALL[key.slice(0, -2)] + " *");
    for (const pf of TR_PREFIX) if (key.startsWith(pf[0]) && key.length > pf[0].length) return hit(pf[1] + key.slice(pf[0].length));
    for (const t of TR_TEMPLATES) {
      const mt = key.match(t.re);
      if (mt) return hit(t.ar.replace(/\{(\d)\}/g, (_, n) => mt[Number(n) + 1]));
    }
    let m;
    if ((m = key.match(/^(.*\S)\s+\((\d+)\)$/)) && UI_ALL[m[1]] !== undefined) return hit(`${UI_ALL[m[1]]} (${m[2]})`);
    if ((m = key.match(/^← Back to case (.+)$/))) return hit(`→ رجوع إلى الحالة ${m[1]}`);
    if ((m = key.match(/^Case (.+) registered$/))) return hit(`تم تسجيل الحالة ${m[1]}`);
    if ((m = key.match(/^This patient is already registered \(case (.+)\)\. A patient cannot be registered twice\.$/))) return hit(`هذا المريض مسجل بالفعل (الحالة ${m[1]}). لا يمكن تسجيل المريض مرتين.`);
    if ((m = key.match(/^Please complete: (.+)$/))) return hit("يرجى استكمال: " + m[1].split(", ").map((p) => (UI_ALL[p] !== undefined ? UI_ALL[p] : p)).join("، "));
    return s;
  }
  function trMsg(m) { return uiLang === "ar" ? trText(m) : m; }
  // the four Action Log lists come from cm_lookups (English label + label_ar) when the rows exist; otherwise the built-in English list is kept
  function hydrateV4Lists() {
    [["action_record_type", REC_TYPES, REC_L], ["action_closing", CLOSE_ACTS, CLOSE_L], ["claim_category", CLAIM_CATS, CLAIM_L], ["sup_incident_category", SUP_CATS, SUP_L]].forEach(([list, arr, map]) => {
      const rows = lk.filter((r) => r.active !== false && r.list_key === list);
      if (!rows.length) return;
      arr.splice(0, arr.length, ...rows.map((r) => [r.code, lkText(r)]));
      Object.keys(map).forEach((k) => delete map[k]);
      rows.forEach((r) => { map[r.code] = lkText(r); });
    });
  }
  async function loadV4Targets() {
    try {
      const t = (await post("rpc/cm_v4_targets", {})).data;
      v4Tg = t && typeof t === "object" ? t : null;
      if (v4Tg && Array.isArray(v4Tg.sla) && v4Tg.sla.length) slaRows = v4Tg.sla;
    } catch (e) { v4Tg = null; }
  }
  let trObserver = null, trTimer = null;
  function translateTree(root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement && n.parentElement.closest("[data-notr],script,style,textarea") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const nodes = [];
    while (w.nextNode()) nodes.push(w.currentNode);
    nodes.forEach((n) => { const t = trText(n.nodeValue); if (t !== n.nodeValue) n.nodeValue = t; });
    root.querySelectorAll("input[placeholder], textarea[placeholder]").forEach((x) => { const p = x.getAttribute("placeholder"), t = trText(p); if (t !== p) x.setAttribute("placeholder", t); });
  }
  function applyUiLanguage() {
    const root = $(SECTION_ID); if (!root) return;
    if (trObserver) trObserver.disconnect();
    root.dir = uiLang === "ar" ? "rtl" : "ltr"; root.lang = uiLang === "ar" ? "ar" : "en";
    const btn = $("cmLangToggle"); if (btn) { btn.setAttribute("data-notr", "1"); btn.textContent = uiLang === "ar" ? "English" : "العربية"; }
    if (uiLang !== "ar") return;
    translateTree(root);
    // anything drawn later (case picker, patient search, filtered tables) is translated too
    if (!trObserver) trObserver = new MutationObserver(() => { clearTimeout(trTimer); trTimer = setTimeout(applyUiLanguage, 40); });
    trObserver.observe(root, { childList: true, subtree: true, characterData: true });
  }
  // Diagnostic: run cmUntranslated() in the browser console while in Arabic mode to list English phrases still on screen (patient names will appear too; ignore them)
  window.cmUntranslated = () => {
    const root = $(SECTION_ID), out = new Set();
    if (!root) return [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) { const n = w.currentNode, t = n.nodeValue.trim(); if (/[A-Za-z]{3,}/.test(t) && !(n.parentElement && n.parentElement.closest("textarea,script,style,[data-notr]"))) out.add(t); }
    return [...out];
  };
  function applyUiLanguageLegacy() {
    const root = $(SECTION_ID); if (!root) return;
    root.dir = uiLang === "ar" ? "rtl" : "ltr"; root.lang = uiLang === "ar" ? "ar" : "en";
    const map = uiLang === "ar" ? UI_AR : UI_EN;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
    while (w.nextNode()) nodes.push(w.currentNode);
    nodes.forEach((n) => { const t = n.nodeValue.trim(); if (map[t]) n.nodeValue = n.nodeValue.replace(t, map[t]); });
    root.querySelectorAll("input[placeholder], textarea[placeholder]").forEach((x) => { const t = x.getAttribute("placeholder"); if (map[t]) x.setAttribute("placeholder", map[t]); });
    const btn = $("cmLangToggle"); if (btn) btn.textContent = uiLang === "ar" ? "English" : "العربية";
  }
  function toggleUiLanguage() { uiLang = uiLang === "ar" ? "en" : "ar"; localStorage.setItem("cm_ui_lang", uiLang); render(); }

  /* ---------------- Cases list ---------------- */
  /* ---------------- Cases list (paginated + patient count per case manager) ---------------- */
  let cmPage = 1, cmPageSize = Math.min(100, Number(localStorage.getItem("cm_page_size")) || 25), cmCmFilter = "";

  // PostgREST caps one response (usually 1000 rows): read every page so counts and the list are complete
  async function getAll(path, params = {}, step = 1000) {
    let out = [];
    for (let off = 0; ; off += step) {
      const r = await get(path, { ...params, limit: step, offset: off });
      const d = r.data || [];
      out = out.concat(d);
      if (d.length < step) break;
    }
    return out;
  }

  // small id -> case lookup (national ID, DMS no., patient id ...) fetched only for the ids a screen actually shows, in chunks, and remembered
  const idCache = {};
  async function casesByIds(ids) {
    const need = [...new Set(ids.filter((x) => x != null && !idCache[x]))];
    const chunks = [];
    for (let i = 0; i < need.length; i += 150) chunks.push(need.slice(i, i + 150));
    await Promise.all(chunks.map(async (ch) => {
      try {
        const r = await get("cm_cases", { select: "id,case_number,patient_id,patient_name,patient_dms_number,patient_national_id,case_manager_id,supervisor_id,case_status", id: `in.(${ch.join(",")})` });
        (r.data || []).forEach((x) => { idCache[x.id] = x; });
      } catch (_) { /* search by national ID is simply unavailable for these rows */ }
    }));
    await loadPatientFin([...new Set(ids.filter((x) => x != null))].map((id) => idCache[id]).filter(Boolean).map((x) => ({ id: x.id, patient_id: x.patient_id })));
    return idCache;
  }

  /* ---- Cases list: the database does the searching, sorting, filtering and paging; only ONE page of rows is ever downloaded ---- */
  const LIST_COLS = "id,case_number,case_status,death_date,patient_id,patient_fin_raw,patient_name,patient_national_id,patient_dms_number,case_category,financial_category_name,cancer_type,current_stage_no,current_stage_label,case_manager_id,supervisor_id,created_at,open_issues,last_activity_at";
  const LIST_COLS_LITE = LIST_COLS.replace("death_date,patient_id,patient_fin_raw,", ""); // fallback if the SQL view lacks the newer columns
  let listLite = false;
  const SORT_Q = {
    reg_desc: "created_at.desc,id.desc", reg_asc: "created_at.asc,id.asc",
    act_desc: "last_activity_at.desc.nullslast,id.desc", act_asc: "last_activity_at.asc.nullsfirst,id.asc",
    name_asc: "patient_name.asc,id.asc", name_desc: "patient_name.desc,id.desc",
    no_asc: "case_number.asc,id.asc", no_desc: "case_number.desc,id.desc",
    issues_desc: "open_issues.desc,last_activity_at.asc.nullsfirst,id.asc",
    stage_asc: "current_stage_no.asc.nullslast,id.asc", stage_desc: "current_stage_no.desc.nullslast,id.desc",
  };
  function listParams(f, o) {
    const p = { select: listLite ? LIST_COLS_LITE : LIST_COLS, order: SORT_Q[f.sort] || SORT_Q.reg_desc };
    const and = [];
    nz(f.q).replace(/[,()*"\\%_:]/g, " ").split(" ").filter(Boolean).forEach((t) => and.push(`search_text.ilike.*${t}*`));
    if (!o.closed) and.push("or(case_status.is.null,case_status.neq.closed)");
    if (f.fin) { // the patient's own financial category when there is one, otherwise the one saved on the case: the same rule as the row colours
      const q = (v) => `"${String(v).replace(/"/g, "")}"`;
      if (listLite) and.push(`financial_category_name.eq.${q(f.fin)}`);
      else {
        const raws = [...new Set([f.fin, ...(finCats || []).filter(([, n]) => n === f.fin).map(([id]) => String(id))])].map(q).join(",");
        and.push(`or(patient_fin_raw.in.(${raws}),and(patient_fin_raw.is.null,financial_category_name.eq.${q(f.fin)}))`);
      }
    }
    if (and.length) p.and = `(${and.join(",")})`;
    if (o.mine) p.or = `(case_manager_id.eq.${uid()},supervisor_id.eq.${uid()})`;
    if (o.cm) p.case_manager_id = o.cm === "none" ? "is.null" : `eq.${o.cm}`;
    if (f.cat) p.case_category = `eq.${f.cat}`;
    if (f.stage) p.current_stage_no = f.stage === "undefined" ? "is.null" : "not.is.null";
    if (f.issues) p.open_issues = f.issues === "with" ? "gt.0" : "eq.0";
    if (f.stale) p.last_activity_at = `lt.${new Date(Date.now() - Number(f.stale) * 864e5).toISOString()}`;
    return p;
  }
  // archive: false until cm_archive.sql has been run, so the module keeps working without it
  let archiveReady = null, showArchived = false;
  const hasArchive = async () => archiveReady ?? (archiveReady = await get("cm_cases", { select: "archived_at", limit: 1 }).then(() => true, () => false));

  async function fetchList(f, o, offset, limit) {
    const arch = (await hasArchive()) && o.archived !== "all" ? { is_archived: o.archived ? "is.true" : "is.false" } : {};
    const params = { ...listParams(f, o), ...arch }, tkey = JSON.stringify(params), cached = listTotals[tkey];
    // the exact count makes PostgREST run the view a second time: ask for it only the first time a filter set is shown
    const run = () => axios.get(url("cm_cases_list_v"), { headers: { ...headers(), ...(cached == null ? { Prefer: "count=exact" } : {}) }, params: { ...params, offset, limit } });
    let r;
    try { r = await run(); }
    catch (e) { if (e.response?.status === 400 && !listLite) { listLite = true; r = await run(); } else throw e; } // view without the newer columns: retry with the basic ones
    const m = /\/(\d+)$/.exec(r.headers?.["content-range"] || "");
    const rows = r.data || [];
    const total = m ? Number(m[1]) : (cached != null ? cached : rows.length);
    if (m) listTotals[tkey] = total;
    await loadPatientFin(rows); // row colours: no request needed, the view already carries the patient's category
    return { rows, total };
  }

  async function splitArchived(sum, mine) {
    if (!(await hasArchive())) return sum;
    const rows = [], by = {};
    for (let offset = 0; ; offset += 1000) {
      const d = (await get("cm_cases", { select: "id,case_manager_id,patient_id", archived_at: "not.is.null", order: "id.asc", limit: 1000, offset, ...(mine ? { or: `(case_manager_id.eq.${uid()},supervisor_id.eq.${uid()})` } : {}) })).data || [];
      rows.push(...d);
      if (d.length < 1000) break;
    }
    rows.forEach((x) => { const e = (by[x.case_manager_id || "none"] ||= { n: 0, p: new Set() }); e.n++; e.p.add(x.patient_id); });
    return sum.map((r) => {
      const a = by[r.case_manager_id || "none"] || { n: 0, p: new Set() };
      return { ...r, cases: showArchived ? a.n : Math.max(0, r.cases - a.n), patients: showArchived ? a.p.size : Math.max(0, r.patients - a.p.size) };
    }).filter((r) => r.cases > 0);
  }

  async function casesList(b) {
    const finOpts = [...new Set((finCats || []).map((x) => x[1]).filter(Boolean))].sort(cmpS).map((x) => [x, x]);
    const F = [
      ["cat", "Category", CASE_CATEGORIES.map((x) => [x, x])],
      ["fin", "Financial Category", finOpts],
      ["stage", "Journey Stage", [["defined", "Defined"], ["undefined", "Not defined"]]],
      ["issues", "Open Issues", [["with", "With open issues"], ["none", "No open issues"]]],
      ["stale", "Last activity", [["7", "More than 7 days ago"], ["14", "More than 14 days ago"], ["30", "More than 30 days ago"]]],
    ];
    const SORTS = [["reg_desc", "Registered: newest first"], ["reg_asc", "Registered: oldest first"], ["act_desc", "Last activity: most recent first"], ["act_asc", "Last activity: longest idle first"],
      ["name_asc", "Patient name: A → Z"], ["name_desc", "Patient name: Z → A"], ["no_asc", "Case No.: low → high"], ["no_desc", "Case No.: high → low"],
      ["issues_desc", "Open issues: most first"], ["stage_asc", "Journey stage: earliest first"], ["stage_desc", "Journey stage: latest first"]];
    b.innerHTML = `<div class="flex justify-between items-center mb-3"><div class="flex gap-5"><label class="flex items-center gap-2 text-sm"><input type="checkbox" id="cmMine" ${showMine ? "checked" : ""}> Show only cases I manage or supervise</label><label class="flex items-center gap-2 text-sm"><input type="checkbox" id="cmClosed" ${showClosed ? "checked" : ""}> Include closed cases</label><label class="flex items-center gap-2 text-sm"><input type="checkbox" id="cmArch" ${showArchived ? "checked" : ""}> Show archived (never contacted) only</label></div><button id="cmGoNew" class="bg-indigo-600 text-white px-4 py-2 rounded">+ Register New Case</button></div>
    ${tbar("cs", SS.cases, "Search by patient name, national ID, DMS number, case number, phone or case manager", SORTS, F)}
    <div id="cmCasesView"><div class="bg-white rounded shadow p-8 text-center text-gray-400">Loading...</div></div>`;
    $("cmMine").onchange = (e) => { showMine = e.target.checked; cmPage = 1; cmCmFilter = ""; render(); };
    $("cmClosed").onchange = (e) => { showClosed = e.target.checked; cmPage = 1; cmCmFilter = ""; render(); };
    $("cmArch").onchange = (e) => { showArchived = e.target.checked; cmPage = 1; cmCmFilter = ""; render(); };
    $("cmGoNew").onclick = () => { tab = "new"; render(); };

    let seq = 0, summary = null;
    const mineOnly = () => showMine && !isSuper(); // the super user is "mine" everywhere
    const paint = async (reset) => {
      if (reset) cmPage = 1;
      const f = SS.cases, my = ++seq, view = $("cmCasesView");
      view.style.opacity = ".55"; // keep the old table on screen while the next page loads: no flashing
      try {
        const o = { mine: mineOnly(), closed: showClosed, cm: cmCmFilter, archived: showArchived };
        const [res, sum] = await Promise.all([
          fetchList(f, o, (cmPage - 1) * cmPageSize, cmPageSize),
          summary ? Promise.resolve(summary) : post("rpc/cm_cases_cm_summary", { p_include_closed: showClosed, p_user: mineOnly() ? uid() : null }).then((r) => splitArchived(r.data || [], mineOnly())).catch(() => []),
        ]);
        if (my !== seq) return; // a newer search is already running
        summary = sum;
        const pages = Math.max(1, Math.ceil(res.total / cmPageSize));
        if (cmPage > pages) { cmPage = pages; return paint(); }
        draw(res, sum, f, pages);
      } catch (e) {
        if (my !== seq) return;
        view.innerHTML = notice(e.response?.status === 404 ? "The fast case list is not installed yet: run case_management_v6.sql in the Supabase SQL editor, then reload." : errMsg(e, "Could not load the case list"), "bg-red-50 text-red-700");
      } finally { if (my === seq) view.style.opacity = "1"; }
    };
    const draw = (res, sum, f, pages) => {
      const rows = res.rows, from = res.total ? (cmPage - 1) * cmPageSize : 0;
      const filtered = !!(f.q || f.cat || f.fin || f.stage || f.issues || f.stale || cmCmFilter);
      const cmRows = sum.map((r) => ({ id: r.case_manager_id || "none", name: r.case_manager_id ? pname(r.case_manager_id) : "Unassigned", cases: Number(r.cases), patients: Number(r.patients) })).sort((a, z) => z.patients - a.patients || a.name.localeCompare(z.name));
      const chips = cmRows.map((r) => `<button type="button" data-cmf="${esc(r.id)}" class="px-3 py-1 rounded border text-sm ${cmCmFilter === r.id ? "bg-indigo-600 text-white border-indigo-600" : "bg-white hover:bg-indigo-50"}">${esc(r.name)}: <b>${r.patients}</b> patient${r.patients === 1 ? "" : "s"}${r.cases !== r.patients ? ` <span class="opacity-70">(${r.cases} cases)</span>` : ""}</button>`).join("");
      const pgBtn = (label, p, dis) => `<button type="button" data-pg="${p}" ${dis ? "disabled" : ""} class="px-3 py-1 border rounded text-sm ${dis ? "text-gray-300 cursor-not-allowed" : "hover:bg-gray-100"}">${label}</button>`;
      const pager = `<div class="flex flex-wrap justify-between items-center gap-3 mt-3 text-sm">
        <div class="text-gray-600">${res.total ? `Showing <b>${from + 1}–${from + rows.length}</b> of <b>${res.total}</b> cases` : "No cases"}</div>
        <div class="flex items-center gap-1">${pgBtn("« First", 1, cmPage === 1)}${pgBtn("‹ Prev", cmPage - 1, cmPage === 1)}<span class="px-2">Page <b>${cmPage}</b> of <b>${pages}</b></span>${pgBtn("Next ›", cmPage + 1, cmPage === pages)}${pgBtn("Last »", pages, cmPage === pages)}</div>
        <label class="flex items-center gap-2">Rows per page <select id="cmPageSize" class="p-1 border rounded">${[10, 25, 50, 100].map((n) => `<option value="${n}" ${n === cmPageSize ? "selected" : ""}>${n}</option>`).join("")}</select></label>
      </div>`;
      $("cmCasesView").innerHTML = `<div class="bg-white rounded shadow p-3 mb-3"><div class="text-sm font-medium mb-2">Patients per case manager${showClosed ? "" : " (active)"}${cmCmFilter ? ' <button type="button" id="cmCmClear" class="ml-2 text-indigo-600 underline">Show all case managers</button>' : ""}</div><div class="flex flex-wrap gap-2">${chips || '<span class="text-gray-400 text-sm">No cases</span>'}</div><div class="text-xs text-gray-500 mt-2">Click a case manager to show only their patients.</div></div>
      <div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Case No.", "Status", "Patient", "National ID", "DMS No.", "Category", "Financial Category", "Cancer Type", "Journey Stage", "Open Issues", "Case Manager", "Supervisor", "Registered", "Last activity", ""].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${
        rows.map((c) => `<tr class="border-b"${finRow(c.id, c.financial_category_name)}><td class="p-2">${esc(c.case_number)}</td><td class="p-2">${c.case_status === "closed" ? badge("Closed", "bg-gray-200 text-gray-700") : badge("Active", "bg-emerald-100 text-emerald-800")}${c.death_date ? `<div class="text-xs text-gray-600 mt-1">Died ${fmtD(c.death_date)}</div>` : ""}</td><td class="p-2">${esc(c.patient_name)}</td><td class="p-2">${esc(c.patient_national_id || "—")}</td><td class="p-2">${esc(c.patient_dms_number || "—")}</td><td class="p-2">${esc(c.case_category)}</td><td class="p-2">${finChip(finName(c))}</td><td class="p-2">${esc(c.cancer_type)}</td><td class="p-2">${c.current_stage_no ? esc(`${c.current_stage_no}. ${c.current_stage_label || ""}`) : '<span class="text-amber-700">Not defined</span>'}</td><td class="p-2">${c.open_issues ? `<b class="text-amber-700">${c.open_issues}</b>` : "0"}</td><td class="p-2">${esc(pname(c.case_manager_id))}</td><td class="p-2">${esc(pname(c.supervisor_id))}</td><td class="p-2">${fmt(c.created_at)}</td><td class="p-2">${fmt(c.last_activity_at)}<div class="text-xs text-gray-500">${dur(hoursSince(c.last_activity_at))} ago</div></td><td class="p-2"><button class="text-indigo-600" data-open="${c.id}">${canEdit(c) ? "Open / Edit" : "View"}</button></td></tr>`).join("") ||
        `<tr><td colspan="15" class="p-6 text-center text-gray-400">${filtered ? "No cases match your search or filters" : "No cases"}</td></tr>`}</tbody></table></div>${pager}`;
      const view = $("cmCasesView");
      view.querySelectorAll("[data-cmf]").forEach((x) => (x.onclick = () => { cmCmFilter = cmCmFilter === x.dataset.cmf ? "" : x.dataset.cmf; paint(true); }));
      if ($("cmCmClear")) $("cmCmClear").onclick = () => { cmCmFilter = ""; paint(true); };
      view.querySelectorAll("[data-pg]").forEach((x) => (x.onclick = () => { if (x.disabled) return; cmPage = Number(x.dataset.pg); paint(); }));
      $("cmPageSize").onchange = (e) => { cmPageSize = Number(e.target.value); localStorage.setItem("cm_page_size", cmPageSize); paint(true); };
      view.querySelectorAll("[data-open]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.open); render(); }));
    };
    wireBar("cs", "cases", F, paint, 350);
    paint();
  }


  /* ---------------- Pending actions (issues + optional OVRs) ---------------- */
  async function pending(b) {
    const u = encodeURIComponent(uid() || "");
    const who = `or=(case_manager_id.eq.${u},supervisor_id.eq.${u})`;
    const [ir, vr] = await Promise.all([
      get(`cm_case_issues_computed?select=*&status=neq.resolved&${who}&order=logged_at.asc`),
      get(`cm_ovr_incidents_computed?select=*&status=eq.pending_action&${who}&order=submitted_at.asc`),
    ]);
    const nid = {}, dms = {};
    const today = new Date().toISOString().slice(0, 10);
    const v4rows = await v4PendingRows();
    const rows = [
      ...v4rows,
      ...(ir.data || []).map((i) => {
        const late = !i.first_action_at && hoursSince(i.logged_at) > i.sla_response_hours;
        const fu = i.next_follow_up_due && i.next_follow_up_due < today;
        return { kind: "Issue", no: i.issue_number, case_id: i.case_id, case_no: i.case_number, patient: i.patient_name,
          subject: `${lkLabel("issue_domain", i.issue_domain)} › ${lkLabel("issue_type", i.issue_type)}`,
          prio: badge(PRIORITIES.find(([k]) => k === i.priority)?.[1] || i.priority, PRIO_CLS[i.priority] || ""),
          at: i.logged_at, last: i.last_action_at || i.logged_at, status: statusBadge(i.status),
          flag: late ? '<span class="text-red-700">Response target missed</span>' : fu ? '<span class="text-red-700">Follow-up overdue</span>' : i.next_follow_up_due ? `Follow-up ${esc(i.next_follow_up_due)}` : "" };
      }),
      ...(vr.data || []).map((i) => ({ kind: "OVR", no: i.incident_number, case_id: i.case_id, case_no: i.case_number, patient: i.patient_name,
        subject: (i.incident_categories || []).map(catLabel).join(", "), prio: "—", at: i.submitted_at, last: i.submitted_at, status: statusBadge(i.status), flag: "" })),
    ];
    await casesByIds(rows.map((r) => r.case_id));
    rows.forEach((r) => { const c = idCache[r.case_id] || {}; nid[r.case_id] = c.patient_national_id; dms[r.case_id] = c.patient_dms_number; });
    const SORTS = [["wait_desc", "Waiting longest first"], ["new_first", "Newest first"], ["last_desc", "Last action: most recent first"], ["last_asc", "Last action: oldest first"],
      ["flag", "Flagged first"], ["patient_asc", "Patient name: A → Z"], ["case_asc", "Case No.: low → high"], ["type", "Type"]];
    const F = [["type", "Type", [...new Set(rows.map((r) => r.kind))].map((k) => [k, k])]];
    const CMP = {
      wait_desc: (a, z) => tms(a.at) - tms(z.at),
      new_first: (a, z) => tms(z.at) - tms(a.at),
      last_desc: (a, z) => tms(z.last) - tms(a.last),
      last_asc: (a, z) => tms(a.last) - tms(z.last),
      flag: (a, z) => Number(!!z.flag) - Number(!!a.flag) || tms(a.at) - tms(z.at),
      patient_asc: (a, z) => cmpS(a.patient, z.patient),
      case_asc: (a, z) => cmpS(a.case_no, z.case_no),
      type: (a, z) => cmpS(a.kind, z.kind) || tms(a.at) - tms(z.at),
    };
    b.innerHTML = `${tbar("pd", SS.pending, "Search by patient name, national ID, DMS number, case number, entry number or subject", SORTS, F)}<div id="pdList"></div>`;
    const paint = () => {
      const f = SS.pending;
      const rs = rows.filter((r) => (!f.type || r.kind === f.type) && qHit(f.q, r.patient, nid[r.case_id], dms[r.case_id], r.case_no, r.no, r.subject, r.kind)).sort(CMP[f.sort] || CMP.wait_desc);
      const filtered = !!(f.q || f.type);
      $("pdList").innerHTML = `${shownLine(rs.length, rows.length)}<div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Type", "No.", "Case", "Patient", "National ID", "Subject", "Priority", "Status", "Reported", "Last action", "Waiting", "Flag", ""].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${
        rs.map((r) => `<tr class="border-b"${finRow(r.case_id)}><td class="p-2">${r.kind}</td><td class="p-2">${esc(r.no)}</td><td class="p-2">${esc(r.case_no)}</td><td class="p-2">${esc(r.patient)}</td><td class="p-2">${esc(nid[r.case_id] || "—")}</td><td class="p-2">${esc(r.subject)}</td><td class="p-2">${r.prio}</td><td class="p-2">${r.status}</td><td class="p-2">${fmt(r.at)}</td><td class="p-2">${fmt(r.last)}</td><td class="p-2">${dur(hoursSince(r.at))}</td><td class="p-2">${r.flag}</td><td class="p-2"><button class="text-indigo-600" data-open="${r.case_id}">Open</button></td></tr>`).join("") ||
        `<tr><td colspan="13" class="p-6 text-center text-gray-400">${filtered ? "Nothing matches your search or filters" : "Nothing is waiting for an action"}</td></tr>`}</tbody></table></div>`;
      $("pdList").querySelectorAll("[data-open]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.open); tab = "cases"; render(); }));
    };
    wireBar("pd", "pending", F, paint);
    paint();
  }

  /* ---------------- Phase 1: register case ---------------- */
  function newCase(b) {
    selectedPatient = null;
    const mgrs = profiles.filter((p) => p.is_case_manager).map((p) => [p.id, p.full_name]);
    const sups = profiles.filter((p) => p.is_case_manager_supervisor).map((p) => [p.id, p.full_name]);
    const warn = !mgrs.length || !sups.length
      ? `<div class="mb-4 p-3 rounded bg-amber-50 text-amber-800 text-sm">${!mgrs.length ? "No active user is flagged as a case manager (profiles.is_case_manager). " : ""}${!sups.length ? "No active user is flagged as a case manager supervisor (profiles.is_case_manager_supervisor). " : ""}Flag them in the profiles table, then reload.</div>`
      : "";
    b.innerHTML = `<div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-4">Register New Case</h3>${warn}
    <div class="relative"><label class="block text-sm font-medium">Search by name, national ID, or DMS number *<input id="cmPatientSearch" class="w-full p-2 border rounded-lg mt-1" autocomplete="off" placeholder="Type at least 2 characters..."></label><div id="cmPatientResults" class="absolute z-10 bg-white border w-full hidden max-h-60 overflow-y-auto"></div></div>
    <div id="cmPatientSelected" class="text-sm text-green-700 mt-2"></div>
    <div class="grid md:grid-cols-2 gap-3 mt-3">
      ${input("pName", "Patient Name", "text", true, "readonly")}${input("pDms", "Patient DMS Number", "text", true, "readonly")}
      ${input("pPhone", "Patient Phone Number (optional)", "tel")}
      ${select("cmManager", "Case Manager", mgrs, true)}${select("cmSupervisor", "Case Manager Supervisor", sups, true)}
      ${select("cmCategory", "Case Category", CASE_CATEGORIES.map((x) => [x, x]), true)}
      ${select("cmFin", "Patient Financial Category", finCats, true)}
      ${select("cmCancerGroup", "Cancer Group", LK("cancer_group"), true)}${input("cmCancer", "Cancer details (optional: subtype / site)")}${input("cmAge", "Age (optional)", "number", false, 'min="0" max="120"')}
      ${select("cmGender", "Gender (optional)", GENDERS.map((x) => [x, x]))}${select("cmStage", "Cancer Stage (if known)", LK("cancer_stage"))}${input("cmDx", "Diagnosis Date (if known)", "date", false, `max="${today10()}"`)}
    </div><button id="saveCase" class="mt-5 bg-indigo-600 text-white px-5 py-2 rounded">Register Case</button></div>`;
    if (mgrs.some(([id]) => id === uid())) $("cmManager").value = uid();
    if (sups.some(([id]) => id === uid())) $("cmSupervisor").value = uid();
    $("cmPatientSearch").oninput = (e) => {
      clearTimeout(searchTimer);
      const t = e.target.value.trim();
      if (t.length < 2) return $("cmPatientResults")?.classList.add("hidden");
      searchTimer = setTimeout(() => searchPatients(t), 250);
    };
    $("saveCase").onclick = saveCase;
  }

  // Returns { [patient_id]: {id, case_number, case_manager_id} } for patients that already have a case.
  async function existingCasesByPatient(ids) {
    const list = [...new Set((ids || []).map(Number).filter(Boolean))];
    if (!list.length) return {};
    const r = await get("cm_cases", { select: "id,case_number,patient_id,case_manager_id", patient_id: `in.(${list.join(",")})` });
    const map = {};
    (r.data || []).forEach((c) => { if (!map[Number(c.patient_id)]) map[Number(c.patient_id)] = c; });
    return map;
  }

  async function searchPatients(t) {
    const box = $("cmPatientResults");
    if (!box) return;
    try {
      const enc = encodeURIComponent(t);
      const r = await axios.get(
        `${BASE}/rest/v1/patients?select=*&or=(name.ilike.%25${enc}%25,national_id.ilike.%25${enc}%25,mr_code.ilike.%25${enc}%25)&limit=50&order=name.asc`,
        { headers: headers() },
      );
      const ps = r.data || [];
      // Patients that already have a registered case (any case manager, any status) cannot be registered again.
      const existing = await existingCasesByPatient(ps.map((p) => p.id));
      box.innerHTML = ps.map((p) => {
        const ex = existing[Number(p.id)];
        return ex
          ? `<div class="p-2 border-b bg-gray-50 text-gray-500 cursor-not-allowed" data-blocked="${Number(p.id)}"><b>${esc(p.name)}</b><div class="text-xs">${esc(p.national_id || "-")} · DMS ${esc(p.mr_code || "—")}</div><div class="text-xs text-red-600">Already registered — case ${esc(ex.case_number || ex.id)}${ex.case_manager_id ? ` (${esc(pname(ex.case_manager_id))})` : ""}</div></div>`
          : `<div class="p-2 border-b cursor-pointer hover:bg-indigo-50" data-pid="${Number(p.id)}"><b>${esc(p.name)}</b><div class="text-xs">${esc(p.national_id || "-")} · DMS ${esc(p.mr_code || "—")}</div></div>`;
      }).join("") || '<div class="p-2">No patient found for this search</div>';
      box.classList.remove("hidden");
      box.querySelectorAll("[data-blocked]").forEach((x) => (x.onclick = () => toast("This patient already has a registered case and cannot be added again.", "error")));
      box.querySelectorAll("[data-pid]").forEach((x) => (x.onclick = () => {
        const p = ps.find((y) => Number(y.id) === Number(x.dataset.pid));
        selectedPatient = p;
        $("pName").value = p.name || "";
        $("pDms").value = p.mr_code || "";
        // Pre-fill phone if the patients table has one; the case manager must confirm/enter it either way.
        $("pPhone").value = p.phone || p.phone_number || p.mobile || "";
        $("cmPatientSelected").textContent = `Selected patient: ${p.name} (${p.national_id || "-"})`;
        box.classList.add("hidden");
      }));
    } catch (e) {
      box.innerHTML = '<div class="p-2 text-red-600">Patient search failed</div>';
      box.classList.remove("hidden");
    }
  }

  async function saveCase() {
    const v = { phone: val("pPhone"), mgr: val("cmManager"), sup: val("cmSupervisor"), cat: val("cmCategory"), fin: val("cmFin"), cancerGroup: val("cmCancerGroup"), cancer: val("cmCancer"), stage: val("cmStage"), dx: val("cmDx"), age: val("cmAge"), gender: val("cmGender") };
    const missing = [];
    if (!selectedPatient) missing.push("Patient (search and select from results)");
    if (!v.mgr) missing.push("Case Manager");
    if (!v.sup) missing.push("Case Manager Supervisor");
    if (!v.cat) missing.push("Case Category");
    if (!v.fin) missing.push("Patient Financial Category");
    if (!v.cancerGroup) missing.push("Cancer Group");
    if (missing.length) return toast(`Please complete: ${missing.join(", ")}`, "error");
    try {
      // Re-check at save time (another user may have registered this patient meanwhile).
      const dup = (await existingCasesByPatient([selectedPatient.id]))[Number(selectedPatient.id)];
      if (dup) {
        selectedPatient = null;
        return toast(`This patient is already registered (case ${dup.case_number || dup.id}). A patient cannot be registered twice.`, "error");
      }
      const r = await post("cm_cases", {
        patient_id: selectedPatient.id,
        patient_name: selectedPatient.name,
        patient_dms_number: selectedPatient.mr_code || null,
        patient_national_id: selectedPatient.national_id || null,
        patient_phone: v.phone || null,
        case_manager_id: v.mgr,
        supervisor_id: v.sup,
        case_category: v.cat,
        financial_category_id: v.fin,
        financial_category_name: finCats.find(([id]) => String(id) === v.fin)?.[1] || null,
        cancer_type: v.cancer || (lk.find((r) => r.list_key === "cancer_group" && r.code === v.cancerGroup)?.label || v.cancerGroup),
        cancer_group: v.cancerGroup,
        cancer_stage: v.stage,
        diagnosis_date: v.dx,
        age: v.age === null ? null : Number(v.age),
        gender: v.gender || null,
      });
      toast(`Case ${r.data?.[0]?.case_number || ""} registered`);
      selectedPatient = null;
      tab = "cases";
      openCase = r.data?.[0]?.id || null;
      render();
    } catch (e) {
      toast(errMsg(e, "Failed to save case"), "error");
    }
  }

  /* ---------------- Phase 2: case detail, incidents, actions ---------------- */
  const describe = (i) =>
    (i.incident_categories || []).map((k) => {
      const d = i.incident_details?.[k] || {};
      const parts = [...(d.items || []), d.other ? `Other: ${d.other}` : "", d.text || ""].filter(Boolean);
      return `<div><b>${esc(catLabel(k))}</b>${d.name ? ` (${esc(d.name)})` : ""}${parts.length ? ": " + esc(parts.join("; ")) : ""}</div>`;
    }).join("");

  async function caseDetail(b) {
    const [cr, ir, vr, xr, ox, rr] = await Promise.all([
      get("cm_cases_computed", { select: "*", id: `eq.${openCase}` }),
      get("cm_case_issues_computed", { select: "*", case_id: `eq.${openCase}`, order: "logged_at.desc" }),
      get("cm_ovr_incidents_computed", { select: "*", case_id: `eq.${openCase}`, order: "submitted_at.desc" }),
      get("cm_cases", { select: "id,case_status,closed_at,closure_reason,cancer_group,cancer_stage,diagnosis_date,first_treatment_date,death_date", id: `eq.${openCase}` }).catch(() => get("cm_cases", { select: "id,case_status,closed_at,closure_reason,cancer_group,cancer_stage,diagnosis_date,first_treatment_date", id: `eq.${openCase}` })),
      get("cm_ovr_incidents", { select: "id,detected_by,contributing_factors,physician_notified,disclosed_to_patient,preventability", case_id: `eq.${openCase}` }),
      get("cm_case_reviews", { select: "*", case_id: `eq.${openCase}`, order: "reviewed_at.desc" }),
    ]);
    const c = cr.data?.[0];
    if (c) await loadPatientFin([{ id: c.id, patient_id: c.patient_id }]);
    if (!c) { b.innerHTML = '<div class="p-5 text-red-600">Case not found</div>'; return; }
    const x = xr.data?.[0] || {}, closed = x.case_status === "closed", reviews = rr.data || [];
    const edit = canEdit(c), editOpen = edit && !closed, issues = ir.data || [];
    const ovrs = (vr.data || []).map((o) => ({ ...o, ...((ox.data || []).find((y) => y.id === o.id) || {}) }));
    const [js, jl, ac] = await Promise.all([
      get("cm_journey_stages", { select: "*", schema_key: `eq.${c.journey_schema}`, order: "stage_no.asc" }),
      get("cm_case_stage_log", { select: "*", case_id: `eq.${c.id}`, order: "created_at.desc" }),
      issues.length ? get("cm_issue_actions", { select: "*", issue_id: `in.(${issues.map((i) => i.id).join(",")})`, order: "action_at.asc" }) : Promise.resolve({ data: [] }),
    ]);
    const stages = js.data || [], jlog = jl.data || [], acts = ac.data || [];
    const v4 = await loadCaseV4(c.id);
    const row = (l, v) => `<div><span class="text-gray-500">${l}:</span> ${esc(v ?? "—")}</div>`;
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back to cases</button>
    <div class="bg-white rounded shadow p-5 mb-4"${finStyle(finName(c))}><div class="flex justify-between items-start"><h3 class="font-bold text-lg">${esc(c.case_number)} — ${esc(c.patient_name)}</h3>
      <span class="text-xs px-2 py-1 rounded ${edit ? "bg-emerald-100 text-emerald-800" : "bg-gray-100 text-gray-600"}">${edit ? "You can edit this case" : isSupervisor() ? "Supervisor: you can record an incident or a patient claim" : "View only"}</span></div>
      <div class="grid md:grid-cols-3 gap-2 text-sm mt-3">${row("DMS No.", c.patient_dms_number)}${row("Phone", c.patient_phone)}${row("Age / Gender", `${c.age ?? "—"} / ${c.gender ?? "—"}`)}${row("Cancer Type", c.cancer_type)}${row("Category", c.case_category)}${row("Financial Category", finName(c))}${row("Case Manager", pname(c.case_manager_id))}${row("Supervisor", pname(c.supervisor_id))}${row("Registered", fmt(c.created_at))}${row("Case Status", closed ? `Closed — ${lkLabel("closure_reason", x.closure_reason)} (${fmt(x.closed_at)})` : "Active")}${x.death_date ? row("Date of death", fmtD(x.death_date)) : ""}</div></div>
    ${transferPanel(c, closed)}
    ${patientPanel(c, edit)}
    ${journeyPanel(c, stages, jlog, editOpen)}
    ${clinicalPanel(x, edit)}
    <div class="flex justify-between items-center mb-3"><h4 class="font-bold">Case Issues &amp; Follow-up (${issues.length})</h4>${editOpen ? '<button id="cmReportIssue" class="bg-indigo-600 text-white px-4 py-2 rounded">+ Log Case Issue</button>' : closed ? '<span class="text-xs text-gray-500">Case is closed: reopen it to log new issues</span>' : ""}</div>
    ${issues.map((i) => issueCard(i, acts.filter((a) => a.issue_id === i.id), editOpen)).join("") || '<div class="bg-white rounded shadow p-6 text-center text-gray-400 mb-4">No issues logged on this case</div>'}
    <div class="flex justify-between items-center mb-1 mt-6"><h4 class="font-bold">Formal OVR Reports (${ovrs.length})</h4>${edit ? '<button id="cmReportOvr" class="border border-indigo-600 text-indigo-700 px-4 py-2 rounded">+ File OVR (optional)</button>' : ""}</div>
    <p class="text-xs text-gray-500 mb-3">Use an OVR only when the event must be reported as a formal Occurrence Variance Report. Everyday case problems are logged as Case Issues above.</p>
    ${ovrs.map((i) => incidentCard(i, edit)).join("") || '<div class="bg-white rounded shadow p-6 text-center text-gray-400">No OVR reports filed on this case</div>'}
    ${v4Panel(c, v4, closed, edit)}
    ${reviewPanel(c, reviews)}${lifecyclePanel(x, edit)}`;
    $("cmBack").onclick = () => { openCase = null; render(); };
    if (editOpen) $("cmReportIssue").onclick = () => { reporting = "issue"; render(); };
    if (edit) $("cmReportOvr").onclick = () => { reporting = "ovr"; render(); };
    bindActionForms(b);
    bindV4(c);
    bindJourney(c, stages);
    bindExtras(c, x);
    bindPatientEdit(c);
    bindTransfer(c);
  }

  /* ---------------- Transfer a case to another case manager ---------------- */
  // Case managers: only their own cases. Super user: any case, from any case manager.
  function transferPanel(c, closed) {
    if (!canTransfer(c)) return "";
    const targets = profiles.filter((p) => p.is_case_manager && p.is_active !== false && p.id !== c.case_manager_id).map((p) => [p.id, p.full_name]);
    const note = isSuper() && c.case_manager_id !== uid()
      ? "As the super user you can move this case from its current case manager to any other case manager."
      : "This case is assigned to you. You can send it to another case manager; the full case history moves with it.";
    return `<div class="bg-white rounded shadow p-5 mb-4"><h4 class="font-bold mb-1">Transfer Case</h4>
      <p class="text-xs text-gray-500 mb-3">${note} Current case manager: <b>${esc(pname(c.case_manager_id))}</b>.</p>
      ${closed ? '<div class="text-sm text-gray-500">This case is closed. Reopen it before transferring.</div>'
        : !targets.length ? '<div class="text-sm text-amber-700">No other active case manager is available.</div>'
        : `<div class="grid md:grid-cols-3 gap-3 items-end">${select("trTarget", "Transfer to", targets, true)}<div class="md:col-span-2">${input("trNote", "Reason (optional)")}</div></div>
      <button id="trGo" class="mt-3 bg-indigo-600 text-white px-4 py-2 rounded">Transfer Case</button>`}</div>`;
  }
  function bindTransfer(c) {
    const btn = $("trGo");
    if (!btn) return;
    btn.onclick = async () => {
      if (!canTransfer(c)) return toast("You cannot transfer this case", "error");
      const to = val("trTarget");
      if (!to) return toast("Select the case manager to transfer to", "error");
      if (to === c.case_manager_id) return toast("The case is already assigned to this case manager", "error");
      if (!confirm(`Transfer this case to ${pname(to)}?`)) return;
      btn.disabled = true;
      await v4Call("cm_transfer_case", { p_case_id: c.id, p_new_manager_id: to, p_note: val("trNote") }, "Case transferred", "Failed to transfer the case");
      btn.disabled = false;
    };
  }

  /* ---------------- Patient main data (editable by the case manager / supervisor) ---------------- */
  function patientPanel(c, edit) {
    if (!edit) return "";
    const v = (x) => esc(x ?? "");
    return `<details class="bg-white rounded shadow p-5 mb-4"><summary class="cursor-pointer font-bold">Edit patient main data</summary>
      <p class="text-xs text-gray-500 my-2">Changes update the patient file itself and every case linked to this patient.</p>
      <div class="grid md:grid-cols-3 gap-3">
        ${input("peName", "Patient Name", "text", true, `value="${v(c.patient_name)}"`)}${input("peNid", "National ID", "text", false, `value="${v(c.patient_national_id)}"`)}${input("peDms", "DMS Number", "text", false, `value="${v(c.patient_dms_number)}"`)}
        ${input("pePhone", "Phone", "tel", false, `value="${v(c.patient_phone)}"`)}${input("peAge", "Age", "number", false, `min="0" max="120" value="${v(c.age)}"`)}${select("peGender", "Gender", GENDERS.map((g) => [g, g]))}
        ${input("peCancer", "Cancer Type", "text", false, `value="${v(c.cancer_type)}"`)}
      </div><button id="peSave" class="mt-3 bg-indigo-600 text-white px-4 py-2 rounded">Save Patient Data</button></details>`;
  }

  function bindPatientEdit(c) {
    if (!$("peSave")) return;
    $("peGender").value = c.gender || "";
    $("peSave").onclick = async () => {
      if (!val("peName")) return toast("Patient name is required", "error");
      try {
        const r = await post("rpc/cm_update_patient_main", { p_case_id: c.id, p_name: val("peName"), p_national_id: val("peNid"), p_mr_code: val("peDms"), p_phone: val("pePhone"), p_age: val("peAge") === null ? null : Number(val("peAge")), p_gender: val("peGender"), p_cancer_type: val("peCancer") });
        const w = r.data?.warning || r.data?.[0]?.warning;
        toast(w || "Patient data saved", w ? "error" : "success");
        render();
      } catch (e) { toast(errMsg(e, "Failed to save patient data"), "error"); }
    };
  }

  /* ---------------- v3: clinical milestones, closure, supervisor review ---------------- */
  function clinicalPanel(x, edit) {
    const days = x.diagnosis_date && x.first_treatment_date ? Math.round((new Date(x.first_treatment_date) - new Date(x.diagnosis_date)) / 864e5) : null;
    const note = days != null ? `Diagnosis to first treatment: <b>${days} days</b>` : x.diagnosis_date ? "First treatment not recorded yet" : "Diagnosis date not recorded";
    if (!edit) {
      const r = (l, v) => `<div><span class="text-gray-500">${l}:</span> ${esc(v ?? "—")}</div>`;
      return `<div class="bg-white rounded shadow p-5 mb-4"><h4 class="font-bold mb-2">Clinical Milestones</h4><div class="grid md:grid-cols-4 gap-2 text-sm">${r("Cancer group", x.cancer_group ? lkLabel("cancer_group", x.cancer_group) : null)}${r("Stage", x.cancer_stage ? lkLabel("cancer_stage", x.cancer_stage) : null)}${r("Diagnosis date", x.diagnosis_date)}${r("First treatment", x.first_treatment_date)}</div><div class="text-xs text-gray-500 mt-2">${note}</div></div>`;
    }
    return `<div class="bg-white rounded shadow p-5 mb-4"><div class="flex justify-between items-center mb-2"><h4 class="font-bold">Clinical Milestones</h4><span class="text-xs text-gray-500">${note}</span></div>
      ${x.cancer_group ? "" : '<div class="mb-2 p-2 rounded bg-amber-50 text-amber-800 text-sm">Cancer group is not set on this case. Select it so the case is counted correctly in the statistics.</div>'}
      <div class="grid md:grid-cols-4 gap-3">${select("clGroup", "Cancer Group", LK("cancer_group"))}${select("clStage", "Cancer Stage", LK("cancer_stage"))}${input("clDx", "Diagnosis Date", "date", false, `max="${today10()}"`)}${input("clTx", "First Treatment Date", "date", false, `max="${today10()}"`)}</div>
      <button id="clSave" class="mt-3 bg-indigo-600 text-white px-4 py-2 rounded">Save Clinical Details</button></div>`;
  }

  function lifecyclePanel(x, edit) {
    if (!edit) return "";
    if (x.case_status === "closed") {
      return `<div class="bg-white rounded shadow p-5 mt-6"><h4 class="font-bold mb-2">Closed Case</h4><p class="text-sm text-gray-600 mb-2">Closed ${fmt(x.closed_at)} — ${esc(lkLabel("closure_reason", x.closure_reason))}.</p>
        ${area("clReopenNote", "Reason for reopening", true, 2)}<button id="cmReopenBtn" class="mt-2 border border-indigo-600 text-indigo-700 px-4 py-2 rounded">Reopen Case</button></div>`;
    }
    return `<div class="bg-white rounded shadow p-5 mt-6"><h4 class="font-bold mb-1">Close this case</h4><p class="text-xs text-gray-500 mb-3">Close only when no further case-management work is needed. All issues must be resolved first. Closed cases stay in the statistics and can be reopened.</p>
      <div class="grid md:grid-cols-2 gap-3">${select("clReason", "Closure Reason", LK("closure_reason"), true)}${area("clNote", "Note (optional)", false, 2)}</div>
      <button id="cmCloseBtn" class="mt-3 bg-gray-700 text-white px-4 py-2 rounded">Close Case</button></div>`;
  }

  const reviewPct = (r) => {
    const v = REVIEW_ITEMS.map(([k]) => r[k]), yes = v.filter((a) => a === "yes").length, no = v.filter((a) => a === "no").length;
    return yes + no ? Math.round((yes / (yes + no)) * 100) : null;
  };

  function reviewPanel(c, reviews) {
    const canReview = !!uid() && (uid() === c.supervisor_id || isSuper()) && uid() !== c.case_manager_id;
    const hist = reviews.map((r) => `<div class="text-sm border-b py-2"><b>${reviewPct(r) == null ? "All N/A" : reviewPct(r) + "% met"}</b> <span class="text-xs text-gray-500">— ${fmt(r.reviewed_at)} · ${esc(pname(r.reviewer_id))}</span>
      <div class="text-xs text-gray-600">${REVIEW_ITEMS.filter(([k]) => r[k] === "no").map(([, l]) => "Not met: " + esc(l)).join(" · ") || "No items marked as not met"}</div>${r.comment ? `<div class="mt-1 whitespace-pre-wrap">${esc(r.comment)}</div>` : ""}</div>`).join("");
    const form = canReview ? `<details class="mt-2"><summary class="cursor-pointer text-indigo-600 text-sm font-medium">+ Record a supervisor review of this case</summary>
      <div class="grid md:grid-cols-2 gap-3 mt-3">${REVIEW_ITEMS.map(([k, l]) => select(`rv_${k}`, l, YNA, true)).join("")}</div>
      <div class="mt-3">${area("rvComment", "Review comment (optional)", false, 2)}</div><button id="rvSave" class="mt-2 bg-indigo-600 text-white px-4 py-2 rounded">Save Review</button></details>` : "";
    if (!hist && !form) return "";
    return `<div class="bg-white rounded shadow p-5 mt-6"><h4 class="font-bold mb-1">Supervisor Case Reviews (${reviews.length})</h4><p class="text-xs text-gray-500 mb-2">A review is a short audit of the case file. Results feed the case manager's quality score and the supervisor's review coverage.</p>${hist || '<div class="text-sm text-gray-400">No reviews yet</div>'}${form}</div>`;
  }

  function bindExtras(c, x) {
    const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
    if ($("clGroup")) {
      $("clGroup").value = x.cancer_group || ""; $("clStage").value = x.cancer_stage || "";
      $("clDx").value = x.diagnosis_date || ""; $("clTx").value = x.first_treatment_date || "";
    }
    on("clSave", async () => {
      try {
        await post("rpc/cm_set_case_clinical", { p_case_id: c.id, p_cancer_group: val("clGroup"), p_cancer_stage: val("clStage"), p_diagnosis_date: val("clDx"), p_first_treatment_date: val("clTx") });
        toast("Clinical details saved"); render();
      } catch (e) { toast(errMsg(e, "Failed to save clinical details"), "error"); }
    });
    on("cmCloseBtn", async () => {
      const reason = val("clReason");
      if (!reason) return toast("Select the closure reason", "error");
      if (!confirm("Close this case? It can be reopened later.")) return;
      try { await post("rpc/cm_close_case", { p_case_id: c.id, p_reason: reason, p_note: val("clNote") }); toast("Case closed"); render(); }
      catch (e) { toast(errMsg(e, "Failed to close case"), "error"); }
    });
    on("cmReopenBtn", async () => {
      const note = val("clReopenNote");
      if (!note) return toast("Write the reason for reopening", "error");
      try { await post("rpc/cm_reopen_case", { p_case_id: c.id, p_note: note }); toast("Case reopened"); render(); }
      catch (e) { toast(errMsg(e, "Failed to reopen case"), "error"); }
    });
    on("rvSave", async () => {
      const body = { case_id: c.id, comment: val("rvComment") };
      const missing = REVIEW_ITEMS.filter(([k]) => !(body[k] = val(`rv_${k}`)));
      if (missing.length) return toast("Answer every checklist item (use Not applicable where it does not apply)", "error");
      try { await post("cm_case_reviews", body); toast("Review saved"); render(); }
      catch (e) { toast(errMsg(e, "Failed to save review"), "error"); }
    });
  }

 /* =====================================================================================
   * v4: ACTION LOG  (requires case_management_v4_actions.sql)
   *   - Service actions (non-incident work: admissions, instructions, fulfilled requests), closed with a closing action
   *   - Patient claims (categorised difficulties raised by the patient) with time-stamped actions + supervisor review
   *   - Supervisor incidents (recorded by a supervisor against the case manager responsible, answered by the case manager)
   * All timestamps are written by the database. Targets come from cm_priority_sla / cm_perf_config.
   * ===================================================================================== */
  const REC_TYPES = [
    ["admitted_service", "Admitted for a service"], ["instruction", "Instruction / general guidance given"],
    ["patient_explanation", "Patient explanation (not an incident)"], ["request_fulfilled", "Patient request fulfilled"],
    ["follow_up_call", "Follow-up call"], ["other", "Other (not an incident)"],
  ];
  const CLOSE_ACTS = [
    ["patient_informed", "Patient informed"], ["request_fulfilled", "Request fulfilled"], ["service_confirmed", "Service delivered / confirmed"],
    ["no_further", "No further action needed"], ["handed_over", "Handed over to another party"],
  ];
  const CLAIM_CATS = [
    ["financial_coverage", "Financial coverage / approval"], ["appointment_delay", "Appointment delay"], ["medication_access", "Medication access"],
    ["investigation", "Investigation / scan / lab"], ["documents", "Documents / reports"], ["transport_accom", "Transport / accommodation"],
    ["staff_behavior", "Staff behaviour"], ["billing", "Billing / payment"], ["information", "Information / guidance needed"], ["other", "Other"],
  ];
  const SUP_CATS = [
    ["handling_delay", "Delay in handling the case"], ["no_followup", "No follow-up"], ["documentation", "Documentation problem"],
    ["communication", "Communication problem"], ["wrong_info", "Wrong information given"], ["policy", "Policy non-compliance"],
    ["patient_complaint", "Patient complaint about the case"], ["other", "Other"],
  ];
  const REVIEW_RES = [["meets", "Meets standard"], ["partial", "Partially meets standard"], ["not", "Does not meet standard"]];
  const CLAIM_OUT = OUTCOMES.filter(([k]) => k !== "declined");
  const CLAIM_FU = ["in_progress", "awaiting_response", "unable_to_reach"];
  const REC_L = Object.fromEntries(REC_TYPES), CLOSE_L = Object.fromEntries(CLOSE_ACTS), CLAIM_L = Object.fromEntries(CLAIM_CATS), SUP_L = Object.fromEntries(SUP_CATS);
  const STD_B = {
    meets: ["Meets standards", "bg-emerald-100 text-emerald-800"], partial: ["Partially meets standard", "bg-amber-100 text-amber-800"],
    not: ["Below standards", "bg-red-100 text-red-800"], progress: ["Standards: in progress", "bg-gray-100 text-gray-700"],
  };
  let alogMine = true, alogClosed = false, mineDefaulted = false;

  const nowLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const guide = (title, lines) =>
    `<div class="mb-4 p-3 rounded bg-indigo-50 border border-indigo-100 text-sm text-indigo-900"><div class="font-semibold mb-1">${title}</div><ul class="list-disc" style="margin-inline-start:1.25rem">${lines.map((l) => `<li>${l}</li>`).join("")}</ul></div>`;
  const notice = (txt, cls = "bg-amber-50 text-amber-800") => `<div class="mb-4 p-3 rounded text-sm ${cls}">${txt}</div>`;
  const NOT_READY = "The Action Log is not available yet. Ask the administrator to run case_management_v4_actions.sql in the database.";
  const hb = (a, b) => (new Date(b) - new Date(a)) / 36e5;
  const pcT = (m, d) => (d ? `${Math.round((m / d) * 100)}%` : "—");
  const chip = (ok, txt) => `<span class="inline-flex gap-1 items-center px-2 py-0.5 rounded text-xs ${ok ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-600"}"><span>${ok ? "✓" : "○"}</span><span>${txt}</span></span>`;

  /* ---- targets: cm_perf_config keys are discovered by name; cm_priority_sla is the fallback ---- */
  const slaFor = (p) => slaRows.find((x) => x.priority === p) || { response_hours: 24, resolution_hours: 72 };
  const cfNum = (res, d) => {
    const r = cfgRows.find((x) => res.some((re) => re.test(x.key)));
    return r && !isNaN(Number(r.value)) ? Number(r.value) : d;
  };
  const T4 = () => {
    const m = slaFor("medium");
    return {
      claimFirst: v4Tg?.claim_first ?? cfNum([/claim.*(first|resp)/i], m.response_hours),
      claimRes: v4Tg?.claim_resolve ?? cfNum([/claim.*(resol|clos)/i], m.resolution_hours),
      svcClose: v4Tg?.svc_close ?? cfNum([/^t_action_close_hours$/i], 48),
    };
  };

  /* ---- data loading (every call is wrapped: if the SQL is not applied the UI explains it instead of failing) ---- */
  async function loadCaseV4(id) {
    const empty = { ok: false, acts: [], claims: [], cacts: [], incs: [], iacts: [] };
    try {
      const eq = `eq.${id}`;
      const [a, c, s] = await Promise.all([
        get("cm_action_log", { select: "*", case_id: eq, order: "recorded_at.desc" }),
        get("cm_patient_claims", { select: "*", case_id: eq, order: "raised_at.desc" }),
        get("cm_sup_incidents", { select: "*", case_id: eq, order: "recorded_at.desc" }),
      ]);
      const claims = c.data || [], incs = s.data || [];
      const [ca, sa] = await Promise.all([
        claims.length ? get("cm_claim_actions", { select: "*", claim_id: `in.(${claims.map((x) => x.id).join(",")})`, order: "action_at.asc" }) : { data: [] },
        incs.length ? get("cm_sup_incident_actions", { select: "*", incident_id: `in.(${incs.map((x) => x.id).join(",")})`, order: "action_at.asc" }) : { data: [] },
      ]);
      return { ok: true, acts: a.data || [], claims, cacts: ca.data || [], incs, iacts: sa.data || [] };
    } catch (e) { return empty; }
  }

  async function loadAllV4() {
    if (v4Cache && Date.now() - v4Cache.t < 180000) return v4Cache.d; // reused while switching tabs; any save clears it
    try {
      const [a, c, ca, s, sa] = await Promise.all([
        get("cm_action_log", { select: "*", order: "recorded_at.desc", limit: 5000 }),
        get("cm_patient_claims", { select: "*", order: "raised_at.desc", limit: 5000 }),
        get("cm_claim_actions", { select: "*", order: "action_at.asc", limit: 10000 }),
        get("cm_sup_incidents", { select: "*", order: "recorded_at.desc", limit: 5000 }),
        get("cm_sup_incident_actions", { select: "*", order: "action_at.asc", limit: 10000 }),
      ]);
      const ids = [...(a.data || []).map((x) => x.case_id), ...(c.data || []).map((x) => x.case_id), ...(s.data || []).map((x) => x.case_id)];
      await casesByIds(ids);
      const cases = {};
      ids.forEach((id) => { if (idCache[id]) cases[id] = idCache[id]; });
      const d = { ok: true, acts: a.data || [], claims: c.data || [], cacts: ca.data || [], incs: s.data || [], iacts: sa.data || [], cases };
      v4Cache = { t: Date.now(), d };
      return d;
    } catch (e) { return { ok: false, acts: [], claims: [], cacts: [], incs: [], iacts: [], cases: {} }; }
  }

  /* ---- standards and statistics (the same rules are used by the Analytics module) ---- */
  function claimStd(cl, T) {
    const firstH = cl.first_action_at ? hb(cl.raised_at, cl.first_action_at) : null;
    const resH = cl.resolved_at ? hb(cl.raised_at, cl.resolved_at) : null;
    const firstOk = firstH != null && firstH <= T.claimFirst, resOk = resH != null && resH <= T.claimRes;
    let state = "progress";
    if (cl.review_result) state = cl.review_result;
    else if (cl.status === "resolved") state = firstOk && resOk ? "meets" : firstOk || resOk ? "partial" : "not";
    // same as cm_v4_claims_v in the database: an open claim already past the resolve target counts as below standard
    else if (cl.status === "open" && hoursSince(cl.raised_at) > T.claimRes) state = "not";
    return { state, firstOk, resOk, firstH, resH, reviewed: !!cl.review_result };
  }

  function v4Stats(acts, claims, incs, T) {
    const s = {}, sla = (i) => slaFor(i.priority);
    const sc = acts.filter((a) => a.status === "closed"), so = acts.filter((a) => a.status === "open" && hoursSince(a.recorded_at) > T.svcClose);
    Object.assign(s, {
      svcN: acts.length, svcOpen: acts.filter((a) => a.status === "open").length, svcOverdue: so.length,
      svcMet: sc.filter((a) => hb(a.recorded_at, a.closed_at) <= T.svcClose).length, svcDue: sc.length + so.length,
    });
    const res = claims.filter((c) => c.status === "resolved"), opn = claims.filter((c) => c.status === "open");
    const std = [...res, ...opn.filter((c) => hoursSince(c.raised_at) > T.claimRes)].map((c) => claimStd(c, T).state);
    Object.assign(s, {
      clN: claims.length, clOpen: opn.length, clResolved: res.length, clEval: std.length,
      firstDue: claims.filter((c) => c.first_action_at || hoursSince(c.raised_at) > T.claimFirst).length,
      firstMet: claims.filter((c) => c.first_action_at && hb(c.raised_at, c.first_action_at) <= T.claimFirst).length,
      resMet: res.filter((c) => hb(c.raised_at, c.resolved_at) <= T.claimRes).length,
      resDue: res.length + opn.filter((c) => hoursSince(c.raised_at) > T.claimRes).length,
      clMeets: std.filter((x) => x === "meets").length, clPartial: std.filter((x) => x === "partial").length, clNot: std.filter((x) => x === "not").length,
      needReview: res.filter((c) => !c.review_result).length, reviewed: res.filter((c) => c.review_result).length,
    });
    const ic = incs.filter((i) => i.status === "closed"), io = incs.filter((i) => i.status === "open");
    const iover = io.filter((i) => hoursSince(i.recorded_at) > sla(i).resolution_hours);
    Object.assign(s, {
      inN: incs.length, inOpen: io.length,
      respDue: incs.filter((i) => i.first_response_at || hoursSince(i.recorded_at) > sla(i).response_hours).length,
      respMet: incs.filter((i) => i.first_response_at && hb(i.recorded_at, i.first_response_at) <= sla(i).response_hours).length,
      closeMet: ic.filter((i) => hb(i.recorded_at, i.closed_at) <= sla(i).resolution_hours).length, closeDue: ic.length + iover.length,
    });
    return s;
  }

  // 0-100, equal weight on every component that has something to measure
  function v4Score(s, role) {
    const comps = role === "sup"
      ? [[s.closeMet, s.closeDue], [s.reviewed, s.clResolved], [s.clMeets + 0.5 * s.clPartial, s.clEval]]
      : [[s.svcMet, s.svcDue], [s.clMeets + 0.5 * s.clPartial, s.clEval], [s.respMet, s.respDue]]; // same three components and the same partial = 0.5 rule as cm_v4_kpis() in the database
    const v = comps.filter(([, d]) => d > 0).map(([m, d]) => (m / d) * 100);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  }

  const v4Open = (v4) => ({ svc: v4.acts.filter((a) => a.status === "open").length, claims: v4.claims.filter((c) => c.status === "open").length, incs: v4.incs.filter((i) => i.status === "open").length });
  const relMe = (me, ...ids) => ids.includes(me);

  /* ---- "what to do next" box on a case ---- */
  function nextStepsBox(c, closed, issues, v4, edit) {
    const me = uid(), canInc = isSupervisor() && me !== c.case_manager_id;
    if (!edit && !canInc) return "";
    const steps = [];
    if (closed) steps.push("This case is closed. To record new work, reopen it (Closed Case section at the bottom).");
    else {
      if (!c.current_stage_no && edit) steps.push("Define the patient's current journey stage (Patient Journey section).");
      const oi = issues.filter((i) => i.status !== "resolved").length;
      if (oi) steps.push(`${oi} case issue(s) are open: document an action on each (Case Issues section).`);
      if (v4.ok) {
        const o = v4Open(v4), isCM = me === c.case_manager_id;
        if (edit && o.claims) steps.push(`${o.claims} patient claim(s) are waiting for an action (Action Log section).`);
        if (edit && o.svc) steps.push(`${o.svc} service action(s) are still open: close them once the matter is finished (Action Log section).`);
        if (isCM && o.incs) steps.push(`${o.incs} supervisor incident(s) need your response (Action Log section).`);
        const mine = v4.incs.filter((i) => i.status === "open" && i.recorded_by === me).length;
        if (!isCM && mine) steps.push(`${mine} supervisor incident(s) you recorded are not closed yet (Action Log section).`);
        const rev = v4.claims.filter((x) => x.status === "resolved" && !x.review_result).length;
        if (rev && me === c.supervisor_id && me !== c.case_manager_id) steps.push(`${rev} resolved claim(s) are waiting for your standards review (Action Log section).`);
      }
      if (!steps.length) steps.push("Nothing is waiting on this case. Record new work with the buttons below.");
    }
    return `<div class="bg-indigo-50 border border-indigo-100 rounded p-4 mb-4"><div class="font-semibold text-indigo-900 mb-1">What to do next on this case</div><ul class="list-disc text-sm text-indigo-900" style="margin-inline-start:1.25rem">${steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
  }

  /* ---- cards ---- */
  const kv = (l, v) => `<span class="text-gray-500">${l}:</span> ${esc(v ?? "—")}`;

  function svcCard(a, edit) {
    const T = T4(), open = a.status === "open", late = open && hoursSince(a.recorded_at) > T.svcClose;
    const done = !open ? `<div class="mt-3 p-3 rounded bg-emerald-50 text-sm"><b>${esc(CLOSE_L[a.closing_action] || a.closing_action || "—")}</b> <span class="text-xs text-gray-600">· <span>Closed by</span> ${esc(pname(a.closed_by))} · ${fmt(a.closed_at)} · <span>closed after</span> ${dur(hb(a.recorded_at, a.closed_at))}</span>${a.closing_note ? `<div class="mt-1 whitespace-pre-wrap">${esc(a.closing_note)}</div>` : ""}</div>` : "";
    const form = open && edit ? `<div class="mt-3 p-3 border rounded-lg bg-gray-50"><div class="font-medium text-sm mb-2">Close this action</div>
      <div class="grid md:grid-cols-2 gap-3">${select(`v4sc_${a.id}`, "Closing action", CLOSE_ACTS, true)}${area(`v4sn_${a.id}`, "Closing note (optional)", false, 2)}</div>
      <button class="mt-2 bg-gray-700 text-white px-4 py-2 rounded" data-close-svc="${a.id}">Close Action</button></div>`
      : open ? '<div class="mt-3 text-sm text-amber-700">Waiting for the case manager to close this action</div>' : "";
    return `<div class="bg-white rounded shadow p-4 mb-3"><div class="flex justify-between items-start"><div class="flex flex-wrap gap-2 items-center"><b>${esc(a.action_number)}</b>${badge(esc(REC_L[a.record_type] || a.record_type), "bg-indigo-100 text-indigo-800")}${badge(open ? "Service open" : "Closed", open ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800")}${late ? badge("Closing target exceeded", "bg-red-100 text-red-800") : ""}</div>
      <div class="text-xs text-gray-500 text-right"><span>Recorded</span> ${fmt(a.recorded_at)} · ${esc(pname(a.recorded_by))}</div></div>
      <div class="text-sm mt-2 grid md:grid-cols-2 gap-1">${a.service_name ? `<div>${kv("Service (X)", a.service_name)}</div>` : ""}<div>${kv("Event", fmt(a.occurred_at))}</div></div>
      <div class="text-sm mt-2"><b>What happened</b><div class="whitespace-pre-wrap">${esc(a.what_happened)}</div></div>
      <div class="text-sm mt-2"><b>What was done</b><div class="whitespace-pre-wrap">${esc(a.action_given)}</div></div>${done}${form}</div>`;
  }

  function claimCard(cl, acts, edit, c) {
    const T = T4(), st = claimStd(cl, T), open = cl.status === "open";
    const [sl, scls] = STD_B[st.state] || STD_B.progress;
    const noFirst = !cl.first_action_at, lateFirst = noFirst && hoursSince(cl.raised_at) > T.claimFirst;
    const tl = acts.map((a) => `<div class="text-sm border-l-2 border-indigo-200 pl-3 py-1 mb-1"><span class="text-xs text-gray-500">${fmt(a.action_at)} · ${esc(pname(a.action_by))}</span>
      <div><b>${esc(lkLabel("contact_method", a.method))}</b> → <b>${esc(OUTCOME_LBL[a.outcome] || a.outcome)}</b>${a.follow_up_due ? ` · <span>next follow-up</span> ${esc(a.follow_up_due)}` : ""}</div><div class="whitespace-pre-wrap text-gray-700">${esc(a.notes)}</div></div>`).join("");
    const standards = `<div class="mt-2 flex flex-wrap gap-2 items-center">${badge(sl, scls)}${chip(st.firstOk, `First action within ${dur(T.claimFirst)}`)}${chip(st.resOk, `Resolved within ${dur(T.claimRes)}`)}</div>`;
    const reviewBox = cl.review_result
      ? `<div class="mt-3 p-3 rounded bg-purple-50 text-sm"><b>Supervisor review</b>: ${esc((REVIEW_RES.find(([k]) => k === cl.review_result) || [])[1] || cl.review_result)} <span class="text-xs text-gray-500">· ${esc(pname(cl.reviewed_by))} · ${fmt(cl.reviewed_at)}</span>${cl.review_note ? `<div class="mt-1 whitespace-pre-wrap">${esc(cl.review_note)}</div>` : ""}</div>`
      : !open ? '<div class="mt-3 text-xs text-gray-500">Not reviewed yet</div>' : "";
    const canAct = open && edit;
    const form = canAct ? `<div class="mt-3 p-3 border rounded-lg bg-gray-50"><div class="font-medium text-sm mb-1">Action taken regarding this claim</div><div class="text-xs text-gray-500 mb-2">Document what you did about this claim; resolve it when the patient's difficulty is settled.</div>
      <div class="grid md:grid-cols-3 gap-3">${select(`v4cm_${cl.id}`, "Method", LK("contact_method"), true)}${select(`v4co_${cl.id}`, "Outcome", CLAIM_OUT, true)}<div id="v4cfw_${cl.id}" class="hidden">${input(`v4cf_${cl.id}`, "Next follow-up date", "date", true)}</div></div>
      <div class="mt-3">${area(`v4cn_${cl.id}`, "Describe the action taken (at least 10 characters)", true, 3)}</div>
      <button class="mt-2 bg-indigo-600 text-white px-4 py-2 rounded" data-claim-act="${cl.id}">Save Claim Action</button></div>` : "";
    const canRev = cl.status === "resolved" && !cl.review_result && !!uid() && (uid() === cl.supervisor_id || isSuper()) && uid() !== cl.case_manager_id;
    const rform = canRev ? `<div class="mt-3 p-3 border rounded-lg bg-purple-50"><div class="font-medium text-sm mb-2">Review this claim against the standard</div>
      <div class="grid md:grid-cols-2 gap-3">${select(`v4rr_${cl.id}`, "Review result", REVIEW_RES, true)}${area(`v4rn_${cl.id}`, "Review note (optional)", false, 2)}</div>
      <button class="mt-2 bg-purple-700 text-white px-4 py-2 rounded" data-claim-review="${cl.id}">Save Claim Review</button></div>` : "";
    return `<div class="bg-white rounded shadow p-4 mb-3"><div class="flex justify-between items-start"><div class="flex flex-wrap gap-2 items-center"><b>${esc(cl.claim_number)}</b>${badge(open ? "Claim open" : "Resolved", open ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800")}${badge(esc(CLAIM_L[cl.category] || cl.category), "bg-rose-100 text-rose-800")}${lateFirst ? badge("Response target missed", "bg-red-100 text-red-800") : ""}</div>
      <div class="text-xs text-gray-500 text-right"><span>Raised</span> ${fmt(cl.raised_at)} · <span>Logged by</span> ${esc(pname(cl.logged_by))}</div></div>
      <div class="text-sm mt-2 whitespace-pre-wrap">${esc(cl.details)}</div>${standards}
      ${tl ? `<div class="mt-3"><div class="text-xs font-semibold text-gray-500 mb-1">Actions (${acts.length})</div>${tl}</div>` : ""}${form}${reviewBox}${rform}</div>`;
  }

  function incCard(i, acts, c) {
    const me = uid(), sla = slaFor(i.priority), open = i.status === "open";
    const respLate = !i.first_response_at && open && hoursSince(i.recorded_at) > sla.response_hours;
    const closeLate = open && hoursSince(i.recorded_at) > sla.resolution_hours;
    const recActive = profiles.some((p) => p.id === i.recorded_by && p.is_case_manager_supervisor);
    // same rule as the database: the supervisor who recorded it; the case supervisor only when the recorder is no longer an active supervisor
    const isSupSide = isSuper() || (isSupervisor() && (me === i.recorded_by || (me === i.case_supervisor_id && !recActive)));
    const canAct = open && (me === i.case_manager_id || isSupSide);
    const status = !open ? badge("Closed by the supervisor", "bg-gray-200 text-gray-700") : i.first_response_at ? badge("Awaiting supervisor closure", "bg-blue-100 text-blue-800") : badge("Awaiting the case manager's response", "bg-amber-100 text-amber-800");
    const tl = acts.map((a) => `<div class="text-sm border-l-2 border-rose-200 pl-3 py-1 mb-1"><span class="text-xs text-gray-500">${fmt(a.action_at)} · ${esc(pname(a.action_by))} · <span>${a.by_role === "supervisor" ? "Supervisor" : "Case Manager"}</span></span>${a.closes ? ` ${badge("Closing the incident", "bg-gray-200 text-gray-700")}` : ""}<div class="whitespace-pre-wrap">${esc(a.action_text)}</div></div>`).join("");
    const closedBox = !open ? `<div class="mt-3 p-3 rounded bg-gray-50 text-sm"><b>Closed by</b> ${esc(pname(i.closed_by))} · ${fmt(i.closed_at)}${i.closing_note ? `<div class="mt-1 whitespace-pre-wrap">${esc(i.closing_note)}</div>` : ""}<div class="text-xs text-gray-500 mt-1">Closed by the supervisor: no further action is required from the case manager.</div></div>` : "";
    const form = canAct ? `<div class="mt-3 p-3 border rounded-lg bg-gray-50"><div class="font-medium text-sm mb-2">Record your action</div>
      ${area(`v4it_${i.id}`, "Action taken on this incident", true, 3)}
      ${isSupSide ? `<label class="block text-sm mt-2"><input type="checkbox" id="v4ic_${i.id}"> <span>This action closes the incident</span></label>` : ""}
      <button class="mt-2 bg-indigo-600 text-white px-4 py-2 rounded" data-inc-act="${i.id}">Save Incident Action</button>
      ${isSupSide ? `<div class="mt-3 pt-3 border-t"><div class="font-medium text-sm mb-1">Close this incident</div>${input(`v4in_${i.id}`, "Closing note (optional)")}<button class="mt-2 bg-gray-700 text-white px-4 py-2 rounded" data-inc-close="${i.id}">Close Incident</button></div>` : ""}</div>`
      : open ? '<div class="mt-3 text-sm text-gray-500">View only: you cannot act on this incident</div>' : "";
    return `<div class="bg-white rounded shadow p-4 mb-3"><div class="flex justify-between items-start"><div class="flex flex-wrap gap-2 items-center"><b>${esc(i.incident_number)}</b>${status}${badge(PRIORITIES.find(([k]) => k === i.priority)?.[1] || i.priority, PRIO_CLS[i.priority] || "")}${badge(esc(SUP_L[i.category] || i.category), "bg-rose-100 text-rose-800")}${respLate ? badge("Response target missed", "bg-red-100 text-red-800") : ""}${closeLate ? badge("Closure target exceeded", "bg-red-100 text-red-800") : ""}</div>
      <div class="text-xs text-gray-500 text-right"><span>Recorded</span> ${fmt(i.recorded_at)}</div></div>
      <div class="text-sm mt-2 grid md:grid-cols-2 gap-1"><div>${kv("Recorded by", pname(i.recorded_by))}</div><div>${kv("Occurred", fmt(i.occurred_at))}</div><div>${kv("Case manager responsible", pname(i.case_manager_id))}</div><div>${kv("Case supervisor", pname(i.case_supervisor_id))}</div></div>
      <div class="text-sm mt-2 whitespace-pre-wrap">${esc(i.description)}</div>
      ${tl ? `<div class="mt-3">${tl}</div>` : ""}${closedBox}${form}</div>`;
  }

  function v4Panel(c, v4, closed, edit) {
    if (!v4.ok) return notice(NOT_READY);
    const editOpen = edit && !closed, canInc = isSupervisor() && uid() !== c.case_manager_id && !closed, canClm = !editOpen && isSupervisor() && !closed;
    const head = `<div class="flex justify-between items-center mb-1 mt-6"><h4 class="font-bold">Action Log</h4><div class="flex gap-2">${editOpen ? '<button id="v4NewAct" class="border border-indigo-600 text-indigo-700 px-3 py-2 rounded">+ Record Action</button><button id="v4NewClaim" class="border border-rose-600 text-rose-700 px-3 py-2 rounded">+ Patient Claim</button>' : canClm ? '<button id="v4NewClaim" class="border border-rose-600 text-rose-700 px-3 py-2 rounded">+ Patient Claim</button>' : ""}${canInc ? '<button id="v4NewInc" class="border border-gray-700 text-gray-800 px-3 py-2 rounded">+ Record Incident</button>' : ""}</div></div>
      <p class="text-xs text-gray-500 mb-2">Record non-incident actions, difficulties raised by the patient (claims), and supervisor incidents here. Every entry is time-stamped automatically.</p>`;
    const sec = (title, n, html, empty) => `<h5 class="font-semibold text-sm mt-4 mb-2">${title} (${n})</h5>${html || `<div class="bg-white rounded shadow p-4 text-center text-gray-400 text-sm mb-3">${empty}</div>`}`;
    return head
      + sec("Service actions", v4.acts.length, v4.acts.map((a) => svcCard(a, editOpen)).join(""), "No service actions recorded on this case")
      + sec("Patient claims", v4.claims.length, v4.claims.map((x) => claimCard(x, v4.cacts.filter((a) => a.claim_id === x.id), editOpen, c)).join(""), "No patient claims recorded on this case")
      + sec("Supervisor incidents", v4.incs.length, v4.incs.map((x) => incCard(x, v4.iacts.filter((a) => a.incident_id === x.id), c)).join(""), "No supervisor incidents on this case");
  }

  async function v4Call(fn, body, okMsg, failMsg, after) {
    try { await post(`rpc/${fn}`, body); toast(okMsg); if (after) after(); render(); }
    catch (e) { toast(errMsg(e, failMsg), "error"); }
  }

  function bindV4(c) {
    const on = (id, fn) => { const x = $(id); if (x) x.onclick = fn; };
    on("v4NewAct", () => { reporting = "action"; render(); });
    on("v4NewClaim", () => { reporting = "claim"; render(); });
    on("v4NewInc", () => { reporting = "supinc"; render(); });
    document.querySelectorAll("[id^=v4co_]").forEach((sel) => (sel.onchange = () => $(`v4cfw_${sel.id.slice(5)}`)?.classList.toggle("hidden", !CLAIM_FU.includes(sel.value))));
    document.querySelectorAll("[data-close-svc]").forEach((x) => (x.onclick = () => {
      const id = Number(x.dataset.closeSvc), act = val(`v4sc_${id}`);
      if (!act) return toast("Select the closing action", "error");
      v4Call("cm_v4_close_action", { p_id: id, p_closing_action: act, p_note: val(`v4sn_${id}`) }, "Action closed", "Failed to close action");
    }));
    document.querySelectorAll("[data-claim-act]").forEach((x) => (x.onclick = () => {
      const id = Number(x.dataset.claimAct), m = val(`v4cm_${id}`), o = val(`v4co_${id}`), n = val(`v4cn_${id}`), fu = val(`v4cf_${id}`);
      const miss = [];
      if (!m) miss.push("Method");
      if (!o) miss.push("Outcome");
      if (!n || n.length < 10) miss.push("Describe the action taken (at least 10 characters)");
      if (CLAIM_FU.includes(o) && !fu) miss.push("Next follow-up date");
      if (miss.length) return toast(`Please complete: ${miss.join(", ")}`, "error");
      v4Call("cm_v4_claim_action", { p_claim_id: id, p_method: m, p_outcome: o, p_notes: n, p_follow_up_due: CLAIM_FU.includes(o) ? fu : null }, "Claim action saved", "Failed to save claim action");
    }));
    document.querySelectorAll("[data-claim-review]").forEach((x) => (x.onclick = () => {
      const id = Number(x.dataset.claimReview), r = val(`v4rr_${id}`);
      if (!r) return toast("Select the review result", "error");
      v4Call("cm_v4_review_claim", { p_claim_id: id, p_result: r, p_note: val(`v4rn_${id}`) }, "Claim review saved", "Failed to save review");
    }));
    document.querySelectorAll("[data-inc-act]").forEach((x) => (x.onclick = () => {
      const id = Number(x.dataset.incAct), t = val(`v4it_${id}`);
      if (!t || t.length < 10) return toast("Describe the action taken (at least 10 characters)", "error");
      v4Call("cm_v4_incident_action", { p_incident_id: id, p_text: t, p_closes: !!$(`v4ic_${id}`)?.checked }, "Incident action saved", "Failed to save incident action");
    }));
    document.querySelectorAll("[data-inc-close]").forEach((x) => (x.onclick = () => {
      const id = Number(x.dataset.incClose);
      if (!confirm("Close this incident? The case manager will no longer be able to add actions.")) return;
      v4Call("cm_v4_close_incident", { p_incident_id: id, p_note: val(`v4in_${id}`) }, "Incident closed", "Failed to close incident");
    }));
  }

  /* ---- forms ---- */
  async function loadCase(id) { const c = (await get("cm_cases_computed", { select: "*", id: `eq.${id}` })).data?.[0]; if (c) await loadPatientFin([{ id: c.id, patient_id: c.patient_id }]); return c; }

  async function actionForm4(b) {
    const c = await loadCase(openCase);
    if (!c || !canEdit(c)) { reporting = null; return toast("You cannot edit this case", "error"); }
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back to case ${esc(c.case_number)}</button>
    <div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-1">Record Action</h3><p class="text-sm text-gray-600 mb-3">${esc(c.patient_name)}</p>
    ${guide("What to do here", ["Use this form when NO incident happened: the patient was admitted for a service, you gave instructions, or the patient asked for something you fulfilled.", "Describe what happened and what you did or instructed. The date and time you save are recorded automatically.", "If the matter is already finished, choose Yes and close it now. Otherwise choose No and close it later from the case page.", "If something went wrong, use Log Case Issue or Patient Claim instead."])}
    <div class="grid md:grid-cols-2 gap-3">${select("v4Type", "Record Type", REC_TYPES, true)}${input("v4Service", "Service (X)")}${input("v4At", "Date & Time of the event", "datetime-local", true, `max="${nowLocal()}" value="${nowLocal()}"`)}${select("v4Finished", "Is the matter already finished?", [["no", "No, keep it open"], ["yes", "Yes, close it now"]], true)}</div>
    <div class="mt-3">${area("v4What", "What happened (admitted for which service / what the patient asked or explained)", true, 3)}</div>
    <div class="mt-3">${area("v4Given", "What the case manager did or instructed", true, 3)}</div>
    <div id="v4CloseWrap" class="hidden grid md:grid-cols-2 gap-3 mt-3">${select("v4CloseAct", "Closing action", CLOSE_ACTS, true)}${area("v4CloseNote", "Closing note (optional)", false, 2)}</div>
    <button id="v4Save" class="mt-5 bg-indigo-600 text-white px-5 py-2 rounded">Save Action</button></div>`;
    $("v4Finished").value = "no";
    $("v4Finished").onchange = () => $("v4CloseWrap").classList.toggle("hidden", $("v4Finished").value !== "yes");
    $("cmBack").onclick = () => { reporting = null; render(); };
    $("v4Save").onclick = () => {
      const type = val("v4Type"), svc = val("v4Service"), at = val("v4At"), what = val("v4What"), given = val("v4Given"), fin = val("v4Finished") === "yes", ca = val("v4CloseAct");
      const miss = [];
      if (!type) miss.push("Record Type");
      if (type === "admitted_service" && !svc) miss.push("Service (X)");
      if (!what) miss.push("What happened");
      if (!given) miss.push("What the case manager did or instructed");
      if (fin && !ca) miss.push("Closing action");
      if (miss.length) return toast(`Please complete: ${miss.join(", ")}`, "error");
      if (at && new Date(at) > new Date()) return toast("The date and time cannot be in the future", "error");
      v4Call("cm_v4_record_action", { p_case_id: c.id, p_record_type: type, p_service_name: svc, p_occurred_at: at ? new Date(at).toISOString() : null, p_what: what, p_given: given, p_close_now: fin, p_closing_action: fin ? ca : null, p_closing_note: fin ? val("v4CloseNote") : null },
        fin ? "Action recorded and closed" : "Action recorded", "Failed to save action", () => { reporting = null; });
    };
  }

  async function claimForm(b) {
    const c = await loadCase(openCase);
    if (!c || !canClaim(c)) { reporting = null; return toast("You cannot edit this case", "error"); }
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back to case ${esc(c.case_number)}</button>
    <div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-1">Patient Claim</h3><p class="text-sm text-gray-600 mb-3">${esc(c.patient_name)}</p>
    ${guide("What to do here", ["Use this form when the patient raised a difficulty or complaint. Choose the closest category and describe it in free text.", canEdit(c) ? "The date and time are recorded automatically and the claim appears in your Pending Actions until you document what you did." : "You are recording this claim as a supervisor on a case you do not manage. The case manager responsible will see it in their Pending Actions and document the action taken."])}
    ${select("v4Cat", "Claim category", CLAIM_CATS, true)}
    <div class="mt-3">${area("v4Det", "Claim details (what the patient is facing, in the patient's words)", true, 4)}</div>
    <button id="v4Save" class="mt-5 bg-rose-700 text-white px-5 py-2 rounded">Save Claim</button></div>`;
    $("cmBack").onclick = () => { reporting = null; render(); };
    $("v4Save").onclick = () => {
      const cat = val("v4Cat"), det = val("v4Det"), miss = [];
      if (!cat) miss.push("Claim category");
      if (!det || det.length < 10) miss.push("Describe the claim (at least 10 characters)");
      if (miss.length) return toast(`Please complete: ${miss.join(", ")}`, "error");
      v4Call("cm_v4_log_claim", { p_case_id: c.id, p_category: cat, p_details: det }, canEdit(c) ? "Claim logged: now pending your action" : "Claim logged: the case manager will see it in their Pending Actions", "Failed to save claim", () => { reporting = null; });
    };
  }

  async function supIncForm(b) {
    const c = await loadCase(openCase);
    if (!c) { reporting = null; return toast("Case not found", "error"); }
    if (!isSupervisor()) { reporting = null; return toast("Only case management supervisors can record incidents.", "error"); }
    const own = uid() === c.case_manager_id;
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back to case ${esc(c.case_number)}</button>
    <div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-1">Record Incident (supervisors only)</h3>
    ${guide("What to do here", ["The incident is attached to the case manager responsible and appears in their Pending Actions.", "The case manager can add actions until you close the incident. You close it from the case page once it is settled."])}
    <div class="p-3 border rounded-lg bg-gray-50 mb-3"><div class="font-medium text-sm mb-2">Patient and case</div><div class="grid md:grid-cols-3 gap-2 text-sm">
      <div>${kv("Patient Name", c.patient_name)}</div><div>${kv("DMS No.", c.patient_dms_number)}</div><div>${kv("National ID", c.patient_national_id)}</div>
      <div>${kv("Case No.", c.case_number)}</div><div>${kv("Case manager responsible", pname(c.case_manager_id))}</div><div>${kv("Case supervisor", pname(c.supervisor_id))}</div></div>
      <button class="text-indigo-600 text-sm mt-2" id="v4Change">Change patient</button></div>
    ${own ? notice("You manage this case yourself. Ask another supervisor to record the incident.", "bg-red-50 text-red-700") : `
    <div class="grid md:grid-cols-2 gap-3">${select("v4SCat", "Incident Category", SUP_CATS, true)}${select("v4SPrio", "Priority", PRIORITIES, true)}${input("v4SAt", "Date & Time of the incident", "datetime-local", true, `max="${nowLocal()}" value="${nowLocal()}"`)}</div>
    <div class="mt-3">${area("v4SDesc", "Incident description (at least 15 characters)", true, 4)}</div>
    <button id="v4Save" class="mt-5 bg-gray-800 text-white px-5 py-2 rounded">Save Incident</button>`}</div>`;
    $("cmBack").onclick = () => { reporting = null; render(); };
    $("v4Change").onclick = () => { openCase = null; reporting = "supinc_search"; render(); };
    if (own) return;
    $("v4Save").onclick = () => {
      const cat = val("v4SCat"), pr = val("v4SPrio"), at = val("v4SAt"), d = val("v4SDesc"), miss = [];
      if (!cat) miss.push("Incident Category");
      if (!pr) miss.push("Priority");
      if (!d || d.length < 15) miss.push("Describe the incident (at least 15 characters)");
      if (miss.length) return toast(`Please complete: ${miss.join(", ")}`, "error");
      if (at && new Date(at) > new Date()) return toast("The date and time cannot be in the future", "error");
      v4Call("cm_v4_record_incident", { p_case_id: c.id, p_category: cat, p_priority: pr, p_occurred_at: at ? new Date(at).toISOString() : null, p_description: d },
        "Incident recorded: the case manager can now see it and respond", "Failed to record incident", () => { reporting = null; });
    };
  }

  /* ---- supervisor: search a patient's registered case, then record the incident ---- */
  function supIncSearch(b) {
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back</button>
    <div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-1">Record Incident (supervisors only)</h3>
    ${guide("What to do here", ["Search a patient to see their registered data and responsible case manager, then record the incident."])}
    ${input("v4Q", "Search the patient by name, national ID, or DMS number", "text", true, 'autocomplete="off" placeholder="Type at least 2 characters..."')}<div id="v4Res" class="mt-3"></div></div>`;
    $("cmBack").onclick = () => { reporting = null; tab = "actions"; render(); };
    let tm;
    $("v4Q").oninput = (e) => {
      clearTimeout(tm);
      const t = e.target.value.trim();
      if (t.length < 2) { $("v4Res").innerHTML = ""; return; }
      tm = setTimeout(async () => {
        try {
          const enc = encodeURIComponent(t);
          const r = await axios.get(`${BASE}/rest/v1/cm_cases?select=id,case_number,patient_id,patient_name,patient_dms_number,patient_national_id,case_manager_id,supervisor_id,case_status&or=(patient_name.ilike.%25${enc}%25,patient_national_id.ilike.%25${enc}%25,patient_dms_number.ilike.%25${enc}%25)&limit=30&order=patient_name.asc`, { headers: headers() });
          const rs = r.data || [];
          await loadPatientFin(rs.map((x) => ({ id: x.id, patient_id: x.patient_id })));
          $("v4Res").innerHTML = rs.length ? `<div class="border rounded overflow-hidden">${rs.map((x) => `<div class="p-3 border-b hover:bg-indigo-50 cursor-pointer" data-pick="${x.id}"${finRow(x.id)}><b>${esc(x.patient_name)}</b> <span class="text-xs text-gray-500">${esc(x.patient_national_id || "-")} · DMS ${esc(x.patient_dms_number || "—")}</span>
            <div class="text-xs mt-1">${esc(x.case_number)} · ${kv("Case manager responsible", pname(x.case_manager_id))} · ${x.case_status === "closed" ? "Closed" : "Active"}</div></div>`).join("")}</div>`
            : `<div class="text-sm text-amber-700">No registered case: an incident can only be recorded on a registered case</div>`;
          $("v4Res").querySelectorAll("[data-pick]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.pick); reporting = "supinc"; render(); }));
        } catch (e) { $("v4Res").innerHTML = '<div class="text-red-600 text-sm">Patient search failed</div>'; }
      }, 250);
    };
  }

  /* ---- pick an active case before recording an action / claim from the Action Log tab ---- */
  async function pickCase(b) {
    const claim = reporting === "pick_claim";
    let seq = 0;
    const draw = async (q) => {
      const my = ++seq, box = $("v4Pick");
      box.style.opacity = ".55";
      try {
        const anyCase = isSuper() || (claim && isSupervisor()); // same rule as before: claims by any supervisor, everything by the super user
        const res = await fetchList({ q, sort: "name_asc" }, { mine: !anyCase, closed: false, cm: "", archived: "all" }, 0, 30);
        if (my !== seq) return;
        const f = res.rows;
        box.innerHTML = f.length ? `<table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Case No.", "Patient", "National ID", "DMS No.", "Case Manager", ""].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${f.map((c) => `<tr class="border-b"${finRow(c.id)}><td class="p-2">${esc(c.case_number)}</td><td class="p-2">${esc(c.patient_name)}</td><td class="p-2">${esc(c.patient_national_id || "—")}</td><td class="p-2">${esc(c.patient_dms_number || "—")}</td><td class="p-2">${esc(pname(c.case_manager_id))}</td><td class="p-2"><button class="text-indigo-600" data-choose="${c.id}">Choose</button></td></tr>`).join("")}</tbody></table>${res.total > f.length ? '<div class="text-xs text-gray-500 mt-2">Showing the first 30 matches: type more of the name or the national ID to narrow it down</div>' : ""}` : '<div class="p-4 text-center text-gray-400">No active case matches</div>';
        box.querySelectorAll("[data-choose]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.choose); reporting = claim ? "claim" : "action"; render(); }));
      } catch (e) { if (my === seq) box.innerHTML = notice(e.response?.status === 404 ? "Run case_management_v6.sql in the Supabase SQL editor first." : errMsg(e, "Search failed"), "bg-red-50 text-red-700"); }
      finally { if (my === seq) box.style.opacity = "1"; }
    };
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back</button><div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-1">${claim ? "Patient Claim: choose the case" : "Record Action: choose the case"}</h3>
      ${guide("What to do here", [isSuper() ? "Pick any active case: as the super supervisor you can record on every case. Type to filter by patient name, national ID, DMS number or case number." : claim && isSupervisor() ? "Pick any active case: as a supervisor you can record a claim on a case you do not manage. Type to filter by patient name, national ID, DMS number or case number." : "Pick the active case you manage or supervise. Type to filter by patient name, national ID, DMS number or case number."])}
      ${input("v4F", "Filter by name, national ID, DMS number or case number")}<div id="v4Pick" class="mt-3 overflow-auto"></div></div>`;
    $("cmBack").onclick = () => { reporting = null; tab = "actions"; render(); };
    let tm;
    $("v4F").oninput = (e) => { clearTimeout(tm); const v = e.target.value.trim(); tm = setTimeout(() => draw(v), 300); };
    draw("");
  }

  /* ---- Action Log tab ---- */
  /* ================= Patient contacts: every active patient is contacted at least every 30 days ================= */
  const OUT_CHANNELS = [["call", "Outbound call"], ["whatsapp", "WhatsApp message"]];
  const OUT_RESULTS = [["no_issue", "Reached: the patient has no claim or request"], ["claim_raised", "Reached: the patient raised a claim / difficulty"], ["request_raised", "Reached: the patient asked for something (request)"], ["unable_to_reach", "Could not reach the patient"]];
  let outreachDue = 0, outreachOver = 0, ctOnlyDue = true, ctTeam = false;
  const waLink = (ph) => {
    let d = String(ph || "").replace(/[^0-9]/g, "");
    if (!d) return "";
    if (d.startsWith("00")) d = d.slice(2); else if (d.startsWith("0")) d = "20" + d.slice(1);
    return `https://wa.me/${d}`;
  };

  // number of MY active patients that are in day 29+ of the cycle: shown on the tab and as a banner at the top of every page
  // 30-day cycle: the DB view cm_v4_outreach_v adds cx_ columns (timer restarts on ANY logged action; patients never contacted show as "future phase")
  const OUT_DAYS = 30;
  const cxMap = (x) => { if (x.cx_state != null) { x.state = x.cx_state; x.days_since = x.cx_days_since; x.last_contact_at = x.cx_last_activity_at; if (x.cx_last_activity_at) x.due_at = new Date(new Date(x.cx_last_activity_at).getTime() + OUT_DAYS * 864e5).toISOString(); } return x; };
  let misCount = 0;
  let misAt = 0;
  async function refreshMisCount() {
    if (Date.now() - misAt < 180000) return; // was a full count of the view on every single screen change
    misAt = Date.now();
    try { const r = await axios.get(url("cm_misallocated_v"), { headers: { ...headers(), Prefer: "count=exact", Range: "0-0" }, params: { select: "case_id", ...(isSupervisor() ? {} : { current_manager_id: `eq.${uid()}` }) } }); const n = Number(/\/(\d+)$/.exec(r.headers?.["content-range"] || "")?.[1] || 0); if (n !== misCount) { misCount = n; renderTabs(); } } catch (_) { /* reallocation objects not installed yet */ }
  }
  let outreachAt = 0;
  async function refreshOutreachBanner() {
    refreshMisCount();
    if (Date.now() - outreachAt > 180000) { // at most one check every 3 minutes, and it only asks for COUNTS
      outreachAt = Date.now();
      const count = async (extra) => {
        const r = await axios.get(url("cm_v4_outreach_v"), { headers: { ...headers(), Prefer: "count=exact", Range: "0-0" }, params: { select: "case_id", case_manager_id: `eq.${uid()}`, ...extra } });
        return Number(/\/(\d+)$/.exec(r.headers?.["content-range"] || "")?.[1] || 0);
      };
      try { [outreachDue, outreachOver] = await Promise.all([count({ state: "in.(due_soon,overdue)" }), count({ state: "eq.overdue" })]); }
      catch (e) { outreachDue = 0; outreachOver = 0; }
      renderTabs();
    }
    const slot = $("cmBanner");
    if (!slot) return;
    if (!outreachDue || tab === "contacts" || reporting === "outreach") { slot.innerHTML = ""; return; }
    slot.innerHTML = `<div id="cmOutAlert" class="mb-4 p-3 rounded border border-amber-300 bg-amber-50 text-amber-900 text-sm flex flex-wrap gap-3 justify-between items-center"><div><div>⏰ ${outreachDue} patient(s) need a contact (call or WhatsApp) to stay within the 30-day cycle.</div>${outreachOver ? `<div class="text-red-700">${outreachOver} of them are already overdue.</div>` : ""}</div><button id="cmOutGo" class="bg-amber-600 text-white px-3 py-2 rounded">Open Patient Contacts</button></div>`;
    $("cmOutGo").onclick = () => { tab = "contacts"; openCase = null; reporting = null; render(); };
    applyUiLanguage();
  }

  /* ---- patients that belong to another case manager: send them back with one click ---- */
  async function reallocTab(b) {
    const r = await get("cm_misallocated_v", { select: "*", ...(isSupervisor() ? {} : { current_manager_id: `eq.${uid()}` }), limit: 2000 });
    const rows = r.data || [];
    b.innerHTML = `<div class="mb-3"><h3 class="font-bold text-lg">Patients that belong to another case manager</h3><p class="text-xs text-gray-500">These patients are on the reallocation list of a different case manager. Send each one back so it appears in the right worklist. Nothing is lost: the full case history moves with the patient.</p></div>
    <div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Patient", "Case No.", "Currently with", "Belongs to", ""].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${
      rows.map((x) => `<tr class="border-b"><td class="p-2">${esc(x.patient_name)}</td><td class="p-2">${esc(x.case_number)}</td><td class="p-2">${esc(pname(x.current_manager_id))}</td><td class="p-2 font-medium">${esc(pname(x.intended_manager_id))}</td><td class="p-2"><button class="px-3 py-1 bg-indigo-600 text-white rounded text-xs" data-ret="${x.case_id}">Send to ${esc(pname(x.intended_manager_id))}</button></td></tr>`).join("") ||
      '<tr><td colspan="5" class="p-6 text-center text-gray-400">Every patient is with the case manager they belong to</td></tr>'}</tbody></table></div>`;
    b.querySelectorAll("[data-ret]").forEach((btn) => (btn.onclick = async () => { btn.disabled = true; await v4Call("cm_return_case", { p_case_id: Number(btn.dataset.ret) }, "Patient sent back to the right case manager", "Could not send the patient back", () => { refreshMisCount(); render(); }); btn.disabled = false; }));
  }

  async function contactsTab(b) {
    const team = ctTeam && isSupervisor();
    const mgrKey = team ? "supervisor_id" : "case_manager_id";
    const scopeF = team && isSuper() ? {} : { [mgrKey]: `eq.${uid()}` }; // the super-supervisor's team view = every patient
    const r = await get("cm_v4_outreach_v", { select: "*", ...scopeF, ...((await hasArchive()) ? { is_archived: "is.false" } : {}), limit: 5000 });
    const nid = {}, dms = {};
    await casesByIds((r.data || []).map((x) => x.case_id));
    (r.data || []).forEach((x) => { const c = idCache[x.case_id] || {}; nid[x.case_id] = c.patient_national_id; dms[x.case_id] = c.patient_dms_number; });
    const nidOf = (x) => x.patient_national_id || nid[x.case_id] || "";
    const all = (r.data || []).map(cxMap);
    const base = ctOnlyDue ? all.filter((x) => x.state === "due_soon" || x.state === "overdue") : all;
    const cnt = (s) => all.filter((x) => x.state === s).length;
    const box = (cls, n, l) => `<div class="p-3 rounded border ${cls}"><div class="text-2xl font-bold">${n}</div><div class="text-xs">${l}</div></div>`;
    const stBadge = (s) => (s === "overdue" ? badge("Overdue", "bg-red-100 text-red-800") : s === "due_soon" ? badge("Contact now", "bg-amber-100 text-amber-800") : s === "future_phase" ? badge("Future phase", "bg-gray-100 text-gray-700") : badge("Up to date", "bg-emerald-100 text-emerald-800"));
    const head = ["Patient", "National ID", "Phone", "Case No.", ...(team ? ["Case Manager"] : []), "Last contact", "Days since", "Due by", "Status", ""];
    const SORTS = [["days_desc", "Most days since contact first"], ["days_asc", "Fewest days since contact first"], ["last_asc", "Last contact: oldest first"], ["last_desc", "Last contact: newest first"],
      ["due_asc", "Due date: soonest first"], ["name_asc", "Patient name: A → Z"], ["case_asc", "Case No.: low → high"]];
    const F = [["state", "Status", [["overdue", "Overdue"], ["due_soon", "Contact now"], ["ok", "Up to date"], ["future_phase", "Future phase (not yet contacted)"]]]];
    const CMP = {
      days_desc: (a, z) => Number(z.days_since) - Number(a.days_since),
      days_asc: (a, z) => Number(a.days_since) - Number(z.days_since),
      last_asc: (a, z) => tms(a.last_contact_at) - tms(z.last_contact_at),
      last_desc: (a, z) => tms(z.last_contact_at) - tms(a.last_contact_at),
      due_asc: (a, z) => tms(a.due_at) - tms(z.due_at),
      name_asc: (a, z) => cmpS(a.patient_name, z.patient_name),
      case_asc: (a, z) => cmpS(a.case_number, z.case_number),
    };
    b.innerHTML = `${guide("What to do here", ["Every active patient must be contacted (outbound call or WhatsApp) at least once every 30 days.", "From day 29 the patient is shown as Contact now and a reminder appears at the top of every page.", "After contacting the patient press Log contact and record the result: no claim or request, a claim or request raised (it is recorded for you), or could not reach the patient.", "A contact where the patient could not be reached does not stop the clock: try again."])}
    <div class="grid md:grid-cols-3 gap-3 mb-3">${box("bg-red-50 border-red-200", cnt("overdue"), "Overdue")}${box("bg-amber-50 border-amber-200", cnt("due_soon"), "Contact now (day 29+)")}${box("bg-emerald-50 border-emerald-200", cnt("ok"), "Up to date")}</div>
    <div class="flex gap-5 flex-wrap mb-3"><label class="flex items-center gap-2 text-sm"><input type="checkbox" id="ctDue" ${ctOnlyDue ? "checked" : ""}> <span>Show only patients who need a contact</span></label>${isSupervisor() ? `<label class="flex items-center gap-2 text-sm"><input type="checkbox" id="ctTeam" ${ctTeam ? "checked" : ""}> <span>Show my team's patients (supervisor)</span></label>` : ""}</div>
    ${tbar("ct", SS.contacts, "Search by patient name, national ID, phone, DMS number, case number or case manager", SORTS, F)}
    <div id="ctList"></div>`;
    $("ctDue").onchange = (e) => { ctOnlyDue = e.target.checked; render(); };
    if ($("ctTeam")) $("ctTeam").onchange = (e) => { ctTeam = e.target.checked; render(); };
    const paint = () => {
      const f = SS.contacts;
      const rows = base.filter((x) => (!f.state || x.state === f.state) && qHit(f.q, x.patient_name, nidOf(x), x.patient_phone, dms[x.case_id], x.case_number, pname(x.case_manager_id))).sort(CMP[f.sort] || CMP.days_desc);
      const filtered = !!(f.q || f.state);
      $("ctList").innerHTML = `${shownLine(rows.length, base.length)}<div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${head.map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${
        rows.map((x) => {
          const ph = x.patient_phone, wa = waLink(ph);
          return `<tr class="border-b ${x.state === "overdue" ? "bg-red-50" : ""}"${finRow(x.case_id, null, x.state === "overdue")}><td class="p-2">${esc(x.patient_name)}</td><td class="p-2">${esc(nidOf(x) || "—")}</td><td class="p-2">${ph ? `<a class="text-indigo-600" href="tel:${esc(ph)}">${esc(ph)}</a>${wa ? ` · <a class="text-emerald-700" target="_blank" rel="noopener" href="${esc(wa)}">WhatsApp</a>` : ""}` : "—"}</td><td class="p-2">${esc(x.case_number)}</td>${team ? `<td class="p-2">${esc(pname(x.case_manager_id))}</td>` : ""}<td class="p-2">${x.last_contact_at ? fmt(x.last_contact_at) : "No contact yet"}</td><td class="p-2">${Math.floor(Number(x.days_since))}</td><td class="p-2">${new Date(x.due_at).toLocaleDateString("en-GB")}</td><td class="p-2">${stBadge(x.state)}</td><td class="p-2"><button class="text-indigo-600" data-log="${x.case_id}">Log contact</button></td></tr>`;
        }).join("") || `<tr><td colspan="${head.length}" class="p-6 text-center text-gray-400">${filtered ? "Nothing matches your search or filters" : "No patients to show"}</td></tr>`}</tbody></table></div>`;
      $("ctList").querySelectorAll("[data-log]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.log); reporting = "outreach"; render(); }));
    };
    wireBar("ct", "contacts", F, paint);
    paint();
  }

  async function outreachForm(b) {
    const c = await loadCase(openCase);
    if (!c || !canEdit(c)) { reporting = null; return toast("You cannot edit this case", "error"); }
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back</button>
    <div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-1">Log patient contact</h3><p class="text-sm text-gray-600 mb-3">${esc(c.patient_name)} · ${esc(c.patient_phone || "—")}</p>
    ${guide("What to do here", ["Choose how you contacted the patient and what the result was.", "If the patient raised a claim, choose the category and describe it: the claim is created for you and appears in your Pending Actions.", "If the patient asked for something, describe it: it is recorded as an open service action that you close when it is fulfilled."])}
    <div class="grid md:grid-cols-2 gap-3">${select("ocChannel", "Contact channel", OUT_CHANNELS, true)}${select("ocResult", "Result of the contact", OUT_RESULTS, true)}</div>
    <div id="ocClaim" class="hidden mt-3">${select("ocCat", "Claim category", CLAIM_CATS, true)}<div class="mt-3">${area("ocDet", "Claim details (what the patient is facing, in the patient's words)", true, 3)}</div></div>
    <div id="ocReq" class="hidden mt-3">${area("ocReqText", "What the patient asked for", true, 3)}</div>
    <div class="mt-3">${area("ocNotes", "Notes (required when the patient could not be reached)", false, 2)}</div>
    <button id="ocSave" class="mt-5 bg-indigo-600 text-white px-5 py-2 rounded">Save contact</button></div>`;
    $("cmBack").onclick = () => { reporting = null; openCase = null; tab = "contacts"; render(); };
    $("ocResult").onchange = () => { const v = $("ocResult").value; $("ocClaim").classList.toggle("hidden", v !== "claim_raised"); $("ocReq").classList.toggle("hidden", v !== "request_raised"); };
    $("ocSave").onclick = () => {
      const ch = val("ocChannel"), res = val("ocResult"), notes = val("ocNotes"), cat = val("ocCat"), det = val("ocDet"), req = val("ocReqText"), miss = [];
      if (!ch) miss.push("Contact channel");
      if (!res) miss.push("Result of the contact");
      if (res === "claim_raised") { if (!cat) miss.push("Claim category"); if (!det || det.length < 10) miss.push("Describe the claim (at least 10 characters)"); }
      if (res === "request_raised" && (!req || req.length < 10)) miss.push("Describe the patient request (at least 10 characters)");
      if (res === "unable_to_reach" && (!notes || notes.length < 3)) miss.push("Notes (required when the patient could not be reached)");
      if (miss.length) return toast(`Please complete: ${miss.join(", ")}`, "error");
      v4Call("cm_v4_log_outreach", { p_case_id: c.id, p_channel: ch, p_outcome: res, p_notes: notes, p_claim_category: res === "claim_raised" ? cat : null, p_claim_details: res === "claim_raised" ? det : null, p_request_details: res === "request_raised" ? req : null },
        "Contact recorded", "Failed to record contact", () => { reporting = null; openCase = null; tab = "contacts"; });
    };
  }

  /* ================= Import patients (supervisors): even distribution over the selected case managers ================= */
  let impRows = [], impChecked = false;
  const IMP_KEYS = { dms: ["patient_dms_number", "dms", "dms_number", "dms_no", "mr_code", "mrcode"], name: ["patient_name", "name", "full_name"], nid: ["national_id", "nationalid", "national_no", "nid"], gender: ["الجنس", "gender", "sex"], phone: ["phone_number", "phone", "mobile", "tel"] };
  function splitLine(line, d) {
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === d) { out.push(cur); cur = ""; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }
  // columns by header name (Patient_DMS_Number, Patient_Name, National_ID, الجنس, Phone_Number); without a header row the order is DMS, name, national ID, gender, phone
  function parseImport(text) {
    const t = String(text || "").replace(/^\uFEFF/, "").replace(/\r/g, "");
    const lines = t.split("\n").filter((l) => l.trim());
    if (!lines.length) return [];
    const first = lines[0];
    const d = first.includes("\t") ? "\t" : (first.split(";").length > first.split(",").length ? ";" : ",");
    const norm = (s) => String(s || "").trim().toLowerCase().replace(/[\s\-]+/g, "_");
    const head = splitLine(first, d).map(norm);
    const idx = { dms: 0, name: 1, nid: 2, gender: 3, phone: 4 };
    const find = (k) => head.findIndex((h) => IMP_KEYS[k].includes(h));
    let start = 0;
    if (find("name") >= 0 || find("nid") >= 0) { Object.keys(idx).forEach((k) => { const i = find(k); if (i >= 0) idx[k] = i; }); start = 1; }
    return lines.slice(start).map((l, i) => {
      const c = splitLine(l, d), g = (k) => String(c[idx[k]] ?? "").trim();
      return { row: start + i + 1, dms: g("dms"), name: g("name"), nid: g("nid"), gender: g("gender"), phone: g("phone") };
    }).filter((r) => r.dms || r.name || r.nid || r.phone);
  }
  // rows that can never be imported (scientific-notation IDs, duplicates inside the file) are split off before anything is sent
  function prepImport(rows) {
    const ar = "٠١٢٣٤٥٦٧٨٩", dig = (s) => String(s || "").replace(/[٠-٩]/g, (c) => ar.indexOf(c));
    const seen = new Set(), ok = [], bad = [];
    rows.forEach((r) => {
      const nid = dig(r.nid).replace(/\D/g, ""), dms = dig(r.dms).trim();
      if (/e\+/i.test(r.nid)) return bad.push({ row: r.row, name: r.name, status: "rejected", reason: "National ID looks like scientific notation (format the column as Text in Excel)" });
      if ((nid && seen.has("n" + nid)) || (dms && seen.has("d" + dms))) return bad.push({ row: r.row, name: r.name, status: "skipped", reason: "Duplicate inside the file" });
      if (nid) seen.add("n" + nid);
      if (dms) seen.add("d" + dms);
      ok.push(r);
    });
    return { ok, bad };
  }

  function importTab(b) {
    const mgrs = profiles.filter((p) => p.is_case_manager);
    const sups = profiles.filter((p) => p.is_case_manager_supervisor).map((p) => [p.id, p.full_name]);
    impRows = []; impChecked = false;
    b.innerHTML = `${guide("What to do here", ["Paste the patient rows copied from Excel, or choose a CSV file. Columns: Patient_DMS_Number, Patient_Name, National_ID, Gender, Phone_Number.", "Format the National ID and phone columns as Text in Excel so no digits are lost.", "Tick the case managers who will receive patients: the patients are distributed evenly between them.", "Press Check file first: nothing is saved until you press Import now."])}
    <div class="bg-white rounded shadow p-5">
      <label class="block text-sm font-medium">Paste the rows here<textarea id="impText" rows="6" class="w-full p-2 border rounded-lg mt-1 font-mono text-xs" dir="ltr"></textarea></label>
      <div class="mt-2 text-sm"><label>or choose a CSV file <input id="impFile" type="file" accept=".csv,.tsv,.txt,text/csv"></label></div>
      <div id="impPreview" class="mt-2 text-sm text-gray-600"></div>
      <div class="grid md:grid-cols-2 gap-3 mt-4">${select("impCat", "Case Category", CASE_CATEGORIES.map((x) => [x, x]), true)}${select("impFin", "Patient Financial Category", finCats, true)}${select("impCg", "Cancer Group (optional)", LK("cancer_group"))}${select("impSup", "Supervisor of the imported cases", sups, true)}</div>
      <div class="mt-4"><div class="text-sm font-medium mb-1">Case managers who receive patients</div><div class="flex flex-wrap gap-4">${mgrs.map((p) => `<label class="flex items-center gap-2 text-sm"><input type="checkbox" data-impcm value="${esc(p.id)}" checked> <span>${esc(p.full_name)}</span></label>`).join("")}</div></div>
      <div class="mt-4 flex gap-3"><button id="impCheck" class="border border-indigo-600 text-indigo-700 px-4 py-2 rounded">Check file (no changes)</button><button id="impGo" class="bg-indigo-600 text-white px-4 py-2 rounded opacity-50" disabled>Import now</button></div>
      <div id="impOut" class="mt-4"></div></div>`;
    if (sups.some(([id]) => id === uid())) $("impSup").value = uid();
    const refresh = () => {
      impRows = parseImport($("impText").value); impChecked = false;
      $("impGo").disabled = true; $("impGo").classList.add("opacity-50"); $("impOut").innerHTML = "";
      $("impPreview").innerHTML = impRows.length ? `<span>${impRows.length} row(s) read from the file.</span>` : "";
    };
    $("impText").oninput = refresh;
    $("impFile").onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (/\.xlsx?$/i.test(f.name)) { e.target.value = ""; return toast("Save the sheet as CSV (or copy the cells and paste them in the box)", "error"); }
      const buf = await f.arrayBuffer();
      let t = new TextDecoder("utf-8").decode(buf);
      if (t.includes("\uFFFD")) t = new TextDecoder("windows-1256").decode(buf);
      $("impText").value = t;
      refresh();
    };
    const run = async (dry) => {
      const cms = [...document.querySelectorAll("[data-impcm]:checked")].map((x) => x.value);
      const v = { cat: val("impCat"), fin: val("impFin"), cg: val("impCg"), sup: val("impSup") }, miss = [];
      if (!impRows.length) return toast("No rows found in the pasted text", "error");
      if (!cms.length) miss.push("Case managers who receive patients");
      if (!v.cat) miss.push("Case Category");
      if (!v.fin) miss.push("Patient Financial Category");
      if (!v.sup) miss.push("Supervisor of the imported cases");
      if (miss.length) return toast(`Please complete: ${miss.join(", ")}`, "error");
      const { ok, bad } = prepImport(impRows);
      if (!dry && !confirm(`Import ${ok.length} patients and assign them evenly to ${cms.length} case manager(s)?`)) return;
      $("impCheck").disabled = true; $("impGo").disabled = true;
      const sum = { total: impRows.length, imported: 0, skipped: bad.filter((x) => x.status === "skipped").length, rejected: bad.filter((x) => x.status === "rejected").length, per: {}, issues: [...bad] };
      const base = {}, batch = `IMP-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}`;
      const cgLabel = v.cg ? (lk.find((r) => r.list_key === "cancer_group" && r.code === v.cg)?.label || v.cg) : null;
      try {
        for (let i = 0; i < ok.length; i += 150) {
          $("impOut").innerHTML = `<div class="text-sm text-gray-600"><span>${dry ? "Checking..." : "Importing..."}</span> <span>${Math.min(i + 150, ok.length)} / ${ok.length}</span></div>`;
          const r = await post("rpc/cm_v4_bulk_import", {
            p_rows: ok.slice(i, i + 150), p_case_manager_ids: cms, p_supervisor_id: v.sup, p_case_category: v.cat, p_financial_category_id: v.fin,
            p_financial_category_name: finCats.find(([id]) => String(id) === v.fin)?.[1] || null, p_cancer_group: v.cg, p_cancer_type: cgLabel,
            p_dry_run: dry, p_batch: batch, p_base_load: dry ? base : {},
          });
          const d = r.data || {};
          sum.imported += d.imported || 0; sum.skipped += d.skipped || 0; sum.rejected += d.rejected || 0;
          Object.entries(d.per_manager || {}).forEach(([id, n]) => { sum.per[id] = (sum.per[id] || 0) + n; if (dry) base[id] = (base[id] || 0) + n; });
          (d.issues || []).forEach((x) => sum.issues.push(x));
        }
      } catch (e) {
        $("impCheck").disabled = false; $("impOut").innerHTML = "";
        return toast(errMsg(e, "Import failed"), "error");
      }
      impChecked = dry;
      $("impCheck").disabled = false; $("impGo").disabled = !dry; $("impGo").classList.toggle("opacity-50", !dry);
      const cellBox = (l, n, cls) => `<div class="p-3 rounded border ${cls || ""}"><div class="text-2xl font-bold">${n}</div><div class="text-xs">${l}</div></div>`;
      $("impOut").innerHTML = `<div class="font-semibold mb-2">${dry ? "Check complete: nothing was saved" : "Import complete"}</div>
        <div class="grid md:grid-cols-4 gap-3 mb-3">${cellBox("Rows in the file", sum.total)}${cellBox(dry ? "Will be imported" : "Imported", sum.imported, "bg-emerald-50 border-emerald-200")}${cellBox("Skipped", sum.skipped, "bg-amber-50 border-amber-200")}${cellBox("Rejected", sum.rejected, "bg-red-50 border-red-200")}</div>
        <div class="font-medium text-sm mb-1">Cases per case manager</div><div class="flex flex-wrap gap-3 mb-3">${Object.entries(sum.per).map(([id, n]) => `<span class="px-3 py-1 rounded bg-indigo-50 text-indigo-800 text-sm">${esc(pname(id))}: ${n}</span>`).join("")}</div>
        ${sum.issues.length ? `<div class="font-medium text-sm mb-1">Rows that need attention</div><div class="bg-white rounded shadow overflow-auto mb-2"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Row", "Patient", "Result", "Reason"].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${sum.issues.slice(0, 200).map((x) => `<tr class="border-b"><td class="p-2">${esc(x.row)}</td><td class="p-2">${esc(x.name || "—")}</td><td class="p-2">${esc(x.status)}</td><td class="p-2">${esc(x.reason || "")}</td></tr>`).join("")}</tbody></table></div><button id="impDl" class="text-indigo-600 text-sm">Download these rows (CSV)</button>` : ""}`;
      if ($("impDl")) $("impDl").onclick = () => {
        const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
        const csv = ["row,patient,result,reason", ...sum.issues.map((x) => [x.row, x.name, x.status, x.reason].map(q).join(","))].join("\r\n");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
        a.download = "import_issues.csv";
        document.body.appendChild(a); a.click(); a.remove();
      };
      applyUiLanguage();
    };
    $("impCheck").onclick = () => run(true);
    $("impGo").onclick = () => { if (!impChecked) return toast("Check the file first", "error"); run(false); };
  }

  const typeBadge = (t, cls) => badge(t, cls);

  function v4Rows(d, T) {
    const me = uid(), cs = (id) => d.cases[id] || {}, rows = [];
    const lastC = {}, lastI = {};
    (d.cacts || []).forEach((x) => { if (tms(x.action_at) > tms(lastC[x.claim_id])) lastC[x.claim_id] = x.action_at; });
    (d.iacts || []).forEach((x) => { if (tms(x.action_at) > tms(lastI[x.incident_id])) lastI[x.incident_id] = x.action_at; });
    d.acts.forEach((a) => {
      const open = a.status === "open", late = open && hoursSince(a.recorded_at) > T.svcClose;
      rows.push({ k: "Service action", cls: "bg-indigo-100 text-indigo-800", no: a.action_number, case_id: a.case_id, subj: `${REC_L[a.record_type] || a.record_type}${a.service_name ? ` · ${a.service_name}` : ""}`,
        status: open ? badge("Service open", "bg-amber-100 text-amber-800") : badge("Closed", "bg-emerald-100 text-emerald-800"), at: a.recorded_at, last: a.closed_at || a.recorded_at, open, late, flag: late ? "Closing target exceeded" : "",
        mine: relMe(me, a.case_manager_id, a.supervisor_id, a.recorded_by) });
    });
    d.claims.forEach((cl) => {
      const st = claimStd(cl, T), open = cl.status === "open", lateF = open && !cl.first_action_at && hoursSince(cl.raised_at) > T.claimFirst;
      const needs = cl.status === "resolved" && !cl.review_result && me === cl.supervisor_id && me !== cl.case_manager_id;
      rows.push({ k: "Patient claim", cls: "bg-rose-100 text-rose-800", no: cl.claim_number, case_id: cl.case_id, subj: CLAIM_L[cl.category] || cl.category,
        status: badge(...STD_B[st.state]), at: cl.raised_at, last: lastC[cl.id] || cl.resolved_at || cl.raised_at, open: open || needs, late: lateF, flag: needs ? "Awaiting your review" : lateF ? "Response target missed" : open ? "Claim open" : "",
        mine: relMe(me, cl.case_manager_id, cl.supervisor_id, cl.logged_by) });
    });
    d.incs.forEach((i) => {
      const open = i.status === "open", sla = slaFor(i.priority), lateR = open && !i.first_response_at && hoursSince(i.recorded_at) > sla.response_hours, lateC = open && hoursSince(i.recorded_at) > sla.resolution_hours;
      rows.push({ k: "Supervisor incident", cls: "bg-gray-200 text-gray-800", no: i.incident_number, case_id: i.case_id, subj: SUP_L[i.category] || i.category,
        status: !open ? badge("Closed by the supervisor", "bg-gray-200 text-gray-700") : i.first_response_at ? badge("Awaiting supervisor closure", "bg-blue-100 text-blue-800") : badge("Awaiting the case manager's response", "bg-amber-100 text-amber-800"),
        at: i.recorded_at, last: lastI[i.id] || i.recorded_at, open, late: lateR || lateC, flag: lateR ? "Response target missed" : lateC ? "Closure target exceeded" : "",
        mine: relMe(me, i.case_manager_id, i.case_supervisor_id, i.recorded_by) });
    });
    return rows.map((r) => ({ ...r, c: cs(r.case_id) }));
  }

  async function actionLogTab(b) {
    const d = await loadAllV4();
    if (!d.ok) { b.innerHTML = notice(NOT_READY); return; }
    const T = T4();
    const base = v4Rows(d, T).filter((r) => (!alogMine || r.mine) && (alogClosed || r.open));
    const SORTS = [["attn", "Needs attention first (late, then oldest)"], ["rec_desc", "Recorded: newest first"], ["rec_asc", "Recorded: oldest first"], ["last_desc", "Last action: most recent first"], ["last_asc", "Last action: oldest first"],
      ["patient_asc", "Patient name: A → Z"], ["case_asc", "Case No.: low → high"], ["type", "Type"]];
    const F = [["type", "Type", [["Service action", "Service action"], ["Patient claim", "Patient claim"], ["Supervisor incident", "Supervisor incident"]]], ["late", "Show", [["late", "Late only"]]]];
    const CMP = {
      attn: (x, y) => Number(y.late) - Number(x.late) || tms(x.at) - tms(y.at),
      rec_desc: (x, y) => tms(y.at) - tms(x.at),
      rec_asc: (x, y) => tms(x.at) - tms(y.at),
      last_desc: (x, y) => tms(y.last) - tms(x.last),
      last_asc: (x, y) => tms(x.last) - tms(y.last),
      patient_asc: (x, y) => cmpS(x.c.patient_name, y.c.patient_name),
      case_asc: (x, y) => cmpS(x.c.case_number, y.c.case_number),
      type: (x, y) => cmpS(x.k, y.k) || tms(x.at) - tms(y.at),
    };
    b.innerHTML = `${guide("What to do here", ["Open a case to see its details and to document actions.", "Use + Record Action for routine non-incident work (admissions, instructions, fulfilled requests).", "Use + Patient Claim when the patient raises a difficulty; then document what you did about it.", ...(isSupervisor() ? ["Supervisors: use + Record Incident to record an incident against a patient's case manager."] : []), "Rows marked in red are late against their target. Click Open to act on them.", "Search by patient name or national ID, and sort by the date recorded or the last action."])}
    <div class="flex justify-between items-center mb-3 flex-wrap gap-2"><div class="flex gap-5 flex-wrap"><label class="flex items-center gap-2 text-sm"><input type="checkbox" id="alMine" ${alogMine ? "checked" : ""}> <span>Show only cases I manage or supervise</span></label><label class="flex items-center gap-2 text-sm"><input type="checkbox" id="alClosed" ${alogClosed ? "checked" : ""}> <span>Include closed / resolved records</span></label></div>
      <div class="flex gap-2"><button id="alAct" class="bg-indigo-600 text-white px-4 py-2 rounded">+ Record Action</button><button id="alClaim" class="bg-rose-700 text-white px-4 py-2 rounded">+ Patient Claim</button>${isSupervisor() ? '<button id="alInc" class="bg-gray-800 text-white px-4 py-2 rounded">+ Record Incident (supervisor)</button>' : ""}</div></div>
    ${tbar("al", SS.actions, "Search by patient name, national ID, DMS number, case number, entry number, subject or case manager", SORTS, F)}
    <div id="alList"></div>`;
    $("alMine").onchange = (e) => { alogMine = e.target.checked; render(); };
    $("alClosed").onchange = (e) => { alogClosed = e.target.checked; render(); };
    $("alAct").onclick = () => { reporting = "pick_action"; render(); };
    $("alClaim").onclick = () => { reporting = "pick_claim"; render(); };
    if ($("alInc")) $("alInc").onclick = () => { reporting = "supinc_search"; render(); };
    const paint = () => {
      const f = SS.actions;
      const rows = base.filter((r) => (!f.type || r.k === f.type) && (!f.late || r.late)
        && qHit(f.q, r.c.patient_name, r.c.patient_national_id, r.c.patient_dms_number, r.c.case_number, r.no, r.subj, r.k, pname(r.c.case_manager_id))).sort(CMP[f.sort] || CMP.attn);
      const filtered = !!(f.q || f.type || f.late);
      $("alList").innerHTML = `${shownLine(rows.length, base.length)}<div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Type", "No.", "Case", "Patient", "National ID", "Subject", "Status", "Recorded", "Last action", "Waiting", "Flag", ""].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${
        rows.map((r) => `<tr class="border-b ${r.late ? "bg-red-50" : ""}"${finRow(r.case_id, null, r.late)}><td class="p-2">${typeBadge(r.k, r.cls)}</td><td class="p-2">${esc(r.no)}</td><td class="p-2">${esc(r.c.case_number)}</td><td class="p-2">${esc(r.c.patient_name)}</td><td class="p-2">${esc(r.c.patient_national_id || "—")}</td><td class="p-2">${esc(r.subj)}</td><td class="p-2">${r.status}</td><td class="p-2">${fmt(r.at)}</td><td class="p-2">${fmt(r.last)}</td><td class="p-2">${dur(hoursSince(r.at))}</td><td class="p-2 text-red-700">${r.flag ? `<span>${r.flag}</span>` : ""}</td><td class="p-2"><button class="text-indigo-600" data-open="${r.case_id}">Open</button></td></tr>`).join("") ||
        `<tr><td colspan="12" class="p-6 text-center text-gray-400">${filtered ? "Nothing matches your search or filters" : "Nothing to show"}</td></tr>`}</tbody></table></div>`;
      $("alList").querySelectorAll("[data-open]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.open); tab = "cases"; reporting = null; render(); }));
    };
    wireBar("al", "actions", F, paint);
    paint();
  }

  /* ---- rows added to "My Pending Actions" ---- */
  async function v4PendingRows() {
    const d = await loadAllV4();
    if (!d.ok) return [];
    const T = T4(), me = uid();
    return v4Rows(d, T).filter((r) => r.open && r.mine && (r.k !== "Supervisor incident" || true)).map((r) => ({
      kind: r.k, no: r.no, case_id: r.case_id, case_no: r.c.case_number, patient: r.c.patient_name, subject: r.subj, prio: "—", at: r.at, last: r.last, status: r.status,
      flag: r.flag ? `<span class="text-red-700">${r.flag}</span>` : "",
    }));
  }

  /* ---- supervisor Performance tab: Action Log team overview ---- */
  async function appendTeamOverview(b) {
    const d = await loadAllV4();
    if (!d.ok) { b.insertAdjacentHTML("beforeend", notice(NOT_READY)); return; }
    const me = uid(), T = T4(), since = perfDays ? Date.now() - perfDays * 864e5 : 0, inP = (t) => new Date(t).getTime() >= since;
    let teamCases = Object.values(d.cases).filter((c) => c.supervisor_id === me);
    try { teamCases = (await get("cm_cases", { select: "id,case_manager_id,supervisor_id", supervisor_id: `eq.${me}`, limit: 10000 })).data || teamCases; } catch (_) { /* fall back to the cases that have entries */ }
    const ids = new Set(teamCases.map((c) => c.id));
    const acts = d.acts.filter((a) => ids.has(a.case_id) && inP(a.recorded_at)), claims = d.claims.filter((x) => ids.has(x.case_id) && inP(x.raised_at));
    const incsT = d.incs.filter((i) => ids.has(i.case_id) && inP(i.recorded_at)), mineInc = d.incs.filter((i) => i.recorded_by === me && inP(i.recorded_at));
    const team = v4Stats(acts, claims, incsT, T), my = v4Stats([], [], mineInc, T);
    const cms = [...new Set(teamCases.map((c) => c.case_manager_id))];
    const rows = cms.map((id) => {
      const cc = new Set(teamCases.filter((c) => c.case_manager_id === id).map((c) => c.id));
      return { id, s: v4Stats(acts.filter((a) => cc.has(a.case_id)), claims.filter((x) => cc.has(x.case_id)), incsT.filter((i) => cc.has(i.case_id)), T) };
    });
    const kp = (l, v, s) => `<div class="bg-white rounded shadow p-3"><div class="text-2xl font-bold">${v}</div><div class="text-sm font-medium">${l}</div><div class="text-xs text-gray-500">${s || ""}</div></div>`;
    b.insertAdjacentHTML("beforeend", `<h4 class="font-bold mt-8 mb-1">Action Log: team overview</h4>
      <p class="text-xs text-gray-500 mb-3">Service actions, patient claims and supervisor incidents of your team. A claim meets the standard when its first action and its resolution are within target, unless you review it yourself.</p>
      <div class="grid md:grid-cols-4 gap-3 mb-4">${kp("Claims meeting standards (team)", pcT(team.clMeets, team.clResolved), `${team.clMeets} of ${team.clResolved}`)}${kp("Resolved claims awaiting your review", team.needReview, "")}${kp("Incidents you recorded", my.inN, `${my.inOpen} open`)}${kp("Your incidents closed on target", pcT(my.closeMet, my.closeDue), `${my.closeMet} of ${my.closeDue}`)}</div>
      <div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Case Manager", "Service actions logged", "Service open", "Service closed on target", "Claims", "Open claims", "Claims meeting standards", "Open claims needing review", "Incidents received", "Open incidents", "Incident response on target"].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${
        rows.map(({ id, s }) => `<tr class="border-b"><td class="p-2 font-medium">${esc(pname(id))}</td><td class="p-2">${s.svcN}</td><td class="p-2">${s.svcOpen}</td><td class="p-2">${pcT(s.svcMet, s.svcDue)}</td><td class="p-2">${s.clN}</td><td class="p-2">${s.clOpen}</td><td class="p-2">${pcT(s.clMeets, s.clResolved)}</td><td class="p-2">${s.needReview}</td><td class="p-2">${s.inN}</td><td class="p-2">${s.inOpen}</td><td class="p-2">${pcT(s.respMet, s.respDue)}</td></tr>`).join("") ||
        '<tr><td colspan="11" class="p-6 text-center text-gray-400">No team data in this period</td></tr>'}</tbody></table></div>`);
  }

  /* ---------------- Patient journey (forward-only stage tracking) ---------------- */
  const SCHEMA_NAMES = { state_fund: "State Fund journey", health_uhia: "Health Care Organization / UHIA journey", private: "Private journey" };
  const TYPE_BADGE = { initial: ["Stage defined", "bg-indigo-100 text-indigo-800"], advance: ["Advanced", "bg-emerald-100 text-emerald-800"], update: ["Update", "bg-gray-100 text-gray-700"] };

  function journeyPanel(c, stages, jlog, edit) {
    const cur = c.current_stage_no;
    const lbl = (n) => stages.find((s) => s.stage_no === n)?.label || "";
    const steps = stages.map((s) => {
      const done = cur && s.stage_no < cur, now = cur === s.stage_no;
      const cls = now ? "bg-indigo-600 text-white font-semibold" : done ? "bg-emerald-50 text-emerald-800" : "bg-gray-50 text-gray-500";
      return `<div class="px-3 py-1 rounded text-sm ${cls}">${done ? "✓ " : now ? "▶ " : ""}${s.stage_no}. ${esc(s.label)}${s.label_ar ? ` <span class="text-xs opacity-70" dir="rtl">(${esc(s.label_ar)})</span>` : ""}</div>`;
    }).join("");
    const opts = (list) => list.map((s) => `<option value="${s.stage_no}">${s.stage_no}. ${esc(s.label)}</option>`).join("");
    let controls = "";
    if (edit && !cur) {
      controls = `<div class="mt-4 p-3 border rounded-lg bg-indigo-50"><div class="font-medium text-sm mb-2">Step 1 — define the patient's current stage (this can be done only once)</div>
        <select id="cmJInit" class="w-full p-2 border rounded-lg"><option value="">Select current stage...</option>${opts(stages)}</select>
        <textarea id="cmJInitNote" rows="2" class="w-full p-2 border rounded-lg mt-2" placeholder="Note (optional)"></textarea>
        <button id="cmJInitBtn" class="mt-2 bg-indigo-600 text-white px-4 py-2 rounded">Set Current Stage</button></div>`;
    } else if (edit) {
      const later = stages.filter((s) => s.stage_no > cur);
      controls = `<div class="grid md:grid-cols-2 gap-3 mt-4">
        <div class="p-3 border rounded-lg"><div class="font-medium text-sm mb-2">Add an update on the current stage</div>
          <textarea id="cmJUpd" rows="2" class="w-full p-2 border rounded-lg" placeholder="What is happening at stage ${cur}?"></textarea>
          <button id="cmJUpdBtn" class="mt-2 bg-indigo-600 text-white px-4 py-2 rounded">Add Update</button></div>
        <div class="p-3 border rounded-lg"><div class="font-medium text-sm mb-2">Move the patient forward</div>${later.length
          ? `<select id="cmJNext" class="w-full p-2 border rounded-lg"><option value="">Select next stage...</option>${opts(later)}</select>
             <textarea id="cmJAdvNote" rows="2" class="w-full p-2 border rounded-lg mt-2" placeholder="Note (optional)"></textarea>
             <button id="cmJAdvBtn" class="mt-2 bg-emerald-600 text-white px-4 py-2 rounded">Advance Stage</button>
             <div class="text-xs text-gray-500 mt-1">The journey only moves forward; earlier stages cannot be selected.</div>`
          : '<div class="text-sm text-emerald-700">The patient has reached the final stage.</div>'}</div></div>`;
    } else if (!cur) controls = '<div class="mt-3 text-sm text-amber-700">The current stage has not been defined yet.</div>';
    const history = jlog.map((l) => {
      const [t, cls] = TYPE_BADGE[l.entry_type] || [l.entry_type, "bg-gray-100"];
      return `<div class="text-sm border-b py-2"><span class="text-xs px-2 py-0.5 rounded ${cls}">${t}</span> <b>${l.stage_no}. ${esc(lbl(l.stage_no))}</b> <span class="text-xs text-gray-500">— ${fmt(l.created_at)} · ${esc(pname(l.created_by))}</span>${l.note ? `<div class="mt-1 whitespace-pre-wrap">${esc(l.note)}</div>` : ""}</div>`;
    }).join("");
    return `<div class="bg-white rounded shadow p-5 mb-4"><div class="flex justify-between items-center mb-3"><h4 class="font-bold">Patient Journey — ${esc(SCHEMA_NAMES[c.journey_schema] || c.journey_schema)}</h4>
      <span class="text-sm">${cur ? `Current stage: <b>${cur}. ${esc(c.current_stage_label || "")}</b>` : '<span class="text-amber-700">Current stage not defined</span>'}</span></div>
      <div class="grid md:grid-cols-2 gap-1">${steps || '<div class="text-sm text-gray-400">No stages configured for this journey (run case_management_v2_patch2.sql)</div>'}</div>${controls}
      ${history ? `<details class="mt-4" open><summary class="cursor-pointer font-medium text-sm text-indigo-600">Journey history (${jlog.length})</summary><div class="mt-1">${history}</div></details>` : ""}</div>`;
  }

  async function addStageEntry(c, type, stageNo, note) {
    try {
      await post("cm_case_stage_log", { case_id: c.id, entry_type: type, stage_no: stageNo, note: note || null });
      toast(type === "initial" ? "Current stage defined" : type === "advance" ? "Patient moved to the next stage" : "Update added");
      render();
    } catch (e) {
      toast(errMsg(e, "Failed to save journey entry"), "error");
    }
  }

  function bindJourney(c, stages) {
    const on = (id, fn) => { const x = $(id); if (x) x.onclick = fn; };
    on("cmJInitBtn", () => {
      const n = Number(val("cmJInit"));
      if (!n) return toast("Select the patient's current stage", "error");
      addStageEntry(c, "initial", n, val("cmJInitNote"));
    });
    on("cmJUpdBtn", () => {
      const note = val("cmJUpd");
      if (!note) return toast("Write the update first", "error");
      addStageEntry(c, "update", c.current_stage_no, note);
    });
    on("cmJAdvBtn", () => {
      const n = Number(val("cmJNext"));
      if (!n) return toast("Select the next stage", "error");
      addStageEntry(c, "advance", n, val("cmJAdvNote"));
    });
  }

  /* ---------------- Case issues: card, action form, logging ---------------- */
  // One shared form for issue actions (withOutcome) and OVR actions (key "i<ID>" / "o<ID>").
  function actionForm(key, withOutcome) {
    return `<div class="mt-3 p-3 border rounded-lg bg-gray-50"><div class="font-medium text-sm mb-2">Document an action</div>
      <div class="grid md:grid-cols-3 gap-3">${select(`act_type_${key}`, "Action Type", LK("action_type"), true)}${select(`act_party_${key}`, "Contacted / Coordinated With", LK("contact_party"), true)}${select(`act_method_${key}`, "Method", LK("contact_method"), true)}
      ${withOutcome ? select(`act_out_${key}`, "Outcome", OUTCOMES, true) + `<div id="act_resWrap_${key}" class="hidden">${select(`act_res_${key}`, "How was it resolved", LK("resolution_category"), true)}</div><div id="act_fuWrap_${key}" class="hidden">${input(`act_fu_${key}`, "Next follow-up date", "date", true)}</div>` + input(`act_min_${key}`, "Time spent (minutes, optional)", "number", false, 'min="0" max="600"') : ""}</div>
      <div class="mt-3">${area(`act_notes_${key}`, "Notes (optional)", false, 2)}</div>
      <button class="mt-2 bg-indigo-600 text-white px-4 py-2 rounded" data-save-act="${key}">Submit Action</button></div>`;
  }

  function bindActionForms(b) {
    b.querySelectorAll("[data-save-act]").forEach((x) => (x.onclick = () => saveAction(x.dataset.saveAct)));
    b.querySelectorAll("[id^=act_out_]").forEach((sel) => (sel.onchange = () => {
      const k = sel.id.slice("act_out_".length);
      $(`act_resWrap_${k}`).classList.toggle("hidden", sel.value !== "resolved");
      $(`act_fuWrap_${k}`).classList.toggle("hidden", !NEEDS_FOLLOWUP.includes(sel.value));
    }));
  }

  async function saveAction(key) {
    const kind = key[0], id = Number(key.slice(1));
    const t = val(`act_type_${key}`), p = val(`act_party_${key}`), m = val(`act_method_${key}`), notes = val(`act_notes_${key}`);
    const missing = [];
    if (!t) missing.push("Action Type");
    if (!p) missing.push("Contacted / Coordinated With");
    if (!m) missing.push("Method");
    let out = null, res = null, fu = null;
    if (kind === "i") {
      out = val(`act_out_${key}`);
      if (!out) missing.push("Outcome");
      if (out === "resolved") { res = val(`act_res_${key}`); if (!res) missing.push("How was it resolved"); }
      if (NEEDS_FOLLOWUP.includes(out)) { fu = val(`act_fu_${key}`); if (!fu) missing.push("Next follow-up date"); }
    }
    if (missing.length) return toast(`Please complete: ${missing.join(", ")}`, "error");
    try {
      if (kind === "i") await post("cm_issue_actions", { issue_id: id, action_type: t, contact_party: p, contact_method: m, outcome: out, resolution_category: res, follow_up_due: fu, notes, time_spent_min: Number(val(`act_min_${key}`)) || null });
      else await post("cm_incident_actions", { incident_id: id, action_type: t, contact_party: p, contact_method: m, action_text: notes });
      toast("Action submitted");
      render();
    } catch (e) {
      toast(errMsg(e, "Failed to submit action"), "error");
    }
  }

  function issueCard(i, acts, edit) {
    const resolved = i.status === "resolved";
    const noResp = !i.first_action_at;
    const respLate = noResp && hoursSince(i.logged_at) > i.sla_response_hours;
    const today = new Date().toISOString().slice(0, 10);
    const fuLate = !resolved && i.next_follow_up_due && i.next_follow_up_due < today;
    const tl = acts.map((a) => `<div class="text-sm border-l-2 border-indigo-200 pl-3 py-1 mb-1"><span class="text-xs text-gray-500">${fmt(a.action_at)} · ${esc(pname(a.action_by))}</span>
      <div><b>${esc(lkLabel("action_type", a.action_type))}</b> · ${esc(lkLabel("contact_party", a.contact_party))} · ${esc(lkLabel("contact_method", a.contact_method))} → <b>${esc(OUTCOME_LBL[a.outcome] || a.outcome)}</b>${a.resolution_category ? ` (${esc(lkLabel("resolution_category", a.resolution_category))})` : ""}${a.follow_up_due ? ` · next follow-up ${esc(a.follow_up_due)}` : ""}</div>
      ${a.notes ? `<div class="text-gray-700 whitespace-pre-wrap">${esc(a.notes)}</div>` : ""}</div>`).join("");
    const footer = resolved
      ? `<div class="mt-3 p-3 rounded bg-emerald-50 text-sm">Resolved ${fmt(i.resolved_at)} · resolution time <b>${dur(i.resolution_hours)}</b> (target ${dur(i.sla_resolution_hours)})</div>`
      : edit ? actionForm(`i${i.id}`, true)
      : '<div class="mt-3 text-sm text-amber-700">Awaiting action from the case manager</div>';
    return `<div class="bg-white rounded shadow p-4 mb-3">
      <div class="flex justify-between items-start"><div class="flex flex-wrap gap-2 items-center"><b>${esc(i.issue_number)}</b>${statusBadge(i.status)}${badge(PRIORITIES.find(([k]) => k === i.priority)?.[1] || i.priority, PRIO_CLS[i.priority] || "")}${respLate ? badge("Response target missed", "bg-red-100 text-red-800") : ""}${fuLate ? badge("Follow-up overdue", "bg-red-100 text-red-800") : ""}</div>
        <div class="text-xs text-gray-500 text-right">Logged ${fmt(i.logged_at)} · ${esc(pname(i.logged_by))}</div></div>
      <div class="text-sm mt-2"><b>${esc(lkLabel("issue_domain", i.issue_domain))}</b> › ${esc(lkLabel("issue_type", i.issue_type))}</div>
      <div class="text-sm text-gray-600 mt-1">Identified by: ${esc(lkLabel("issue_source", i.issue_source))} · Barrier source: ${esc(lkLabel("barrier_owner", i.barrier_owner))} · Patient impact: ${esc(lkLabel("patient_impact", i.patient_impact))}${i.journey_stage_no ? ` · Journey stage at logging: ${i.journey_stage_no}` : ""}</div>
      ${i.notes ? `<div class="text-sm mt-2 whitespace-pre-wrap">${esc(i.notes)}</div>` : ""}
      <div class="text-xs text-gray-500 mt-2">${noResp ? `Waiting for first action: ${dur(hoursSince(i.logged_at))} (target ${dur(i.sla_response_hours)})` : `First action after ${dur(i.response_hours)} (target ${dur(i.sla_response_hours)})`}</div>
      ${tl ? `<div class="mt-3"><div class="text-xs font-semibold text-gray-500 mb-1">Actions (${acts.length})</div>${tl}</div>` : ""}${footer}</div>`;
  }

  async function issueForm(b) {
    const c = (await get("cm_cases_computed", { select: "*", id: `eq.${openCase}` })).data?.[0];
    if (!c || !canEdit(c)) { reporting = null; return toast("You cannot edit this case", "error"); }
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back to case ${esc(c.case_number)}</button>
    <div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-1">Log Case Issue</h3>
    <p class="text-xs text-gray-500 mb-4">${esc(c.patient_name)} · journey stage: ${c.current_stage_no ? esc(`${c.current_stage_no}. ${c.current_stage_label || ""}`) : "not defined"}. The logging time is recorded automatically; the action taken is documented afterwards as a separate step.</p>
    <div class="grid md:grid-cols-2 gap-3">
      ${select("isDomain", "Issue Domain", LK("issue_domain"), true)}${select("isType", "Issue Type", [], true)}
      ${select("isSource", "Identified By", LK("issue_source"), true)}${select("isBarrier", "Barrier Source", LK("barrier_owner"), true)}
      ${select("isPriority", "Priority", PRIORITIES, true)}${select("isImpact", "Patient Impact", LK("patient_impact"), true)}
    </div>
    <div class="mt-3">${area("isNotes", "Notes (optional)", false, 4)}</div>
    <button id="isSave" class="mt-5 bg-indigo-600 text-white px-5 py-2 rounded">Log Issue</button></div>`;
    $("cmBack").onclick = () => { reporting = null; render(); };
    $("isDomain").onchange = () => {
      $("isType").innerHTML = '<option value="">Select...</option>' + LK("issue_type", $("isDomain").value).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
    };
    $("isSave").onclick = () => saveIssue(c);
  }

  async function saveIssue(c) {
    const v = { domain: val("isDomain"), type: val("isType"), source: val("isSource"), barrier: val("isBarrier"), prio: val("isPriority"), impact: val("isImpact") };
    const missing = [];
    if (!v.domain) missing.push("Issue Domain");
    if (!v.type) missing.push("Issue Type");
    if (!v.source) missing.push("Identified By");
    if (!v.barrier) missing.push("Barrier Source");
    if (!v.prio) missing.push("Priority");
    if (!v.impact) missing.push("Patient Impact");
    if (missing.length) return toast(`Please complete: ${missing.join(", ")}`, "error");
    try {
      await post("cm_case_issues", { case_id: c.id, issue_domain: v.domain, issue_type: v.type, issue_source: v.source, barrier_owner: v.barrier, priority: v.prio, patient_impact: v.impact, notes: val("isNotes") });
      toast("Issue logged: now pending action");
      reporting = null;
      render();
    } catch (e) {
      toast(errMsg(e, "Failed to log issue"), "error");
    }
  }

  /* ---------------- Optional formal OVR card ---------------- */
  function incidentCard(i, edit) {
    const done = i.status === "action_submitted";
    const harm = HARM.find(([k]) => k === i.harm_degree)?.[1] || i.harm_degree;
    const actionBlock = done
      ? `<div class="mt-3 p-3 rounded bg-emerald-50 text-sm"><b>Action taken</b> — ${fmt(i.action_at)} by ${esc(pname(i.action_by))} · response time ${dur(Number(i.response_hours))}<div>${esc(lkLabel("action_type", i.action_type))}${i.contact_party ? ` · ${esc(lkLabel("contact_party", i.contact_party))}` : ""}${i.contact_method ? ` · ${esc(lkLabel("contact_method", i.contact_method))}` : ""}</div>${i.action_text ? `<div class="mt-1 whitespace-pre-wrap">${esc(i.action_text)}</div>` : ""}</div>`
      : edit ? actionForm(`o${i.id}`, false)
      : '<div class="mt-3 text-sm text-amber-700">Awaiting action from the case manager</div>';
    return `<div class="bg-white rounded shadow p-4 mb-3"><div class="flex justify-between"><div><b>${esc(i.incident_number)}</b> ${statusBadge(i.status)}</div><div class="text-xs text-gray-500">Reported ${fmt(i.submitted_at)}</div></div>
    <div class="text-sm mt-2">Incident date: ${fmt(i.incident_at)} · Location: ${esc(lkLabel("ovr_location", i.location))} · Harm: ${esc(harm)}${i.med_error_category ? ` · Med. error category: ${esc(i.med_error_category)}` : ""}</div>
    <div class="text-sm mt-2">${describe(i)}</div>
    <details class="text-sm mt-2"><summary class="cursor-pointer text-indigo-600">Full report</summary><div class="mt-2 space-y-1">
      <div><b>Summary:</b> ${esc(i.summary)}</div><div><b>Protocol:</b> ${esc(i.protocol || "—")} · <b>Physician in charge:</b> ${esc(i.physician_in_charge || "—")}</div>
      <div><b>Immediate corrective action:</b> ${i.immediate_action_taken ? "Yes — " + esc(i.immediate_action_text || "") : "No"}</div>
      <div><b>Root cause (reporter's opinion):</b> ${esc(i.root_cause || "—")}</div><div><b>Recommendation:</b> ${esc(i.recommendation || "—")}</div>
      <div><b>Reporter:</b> ${esc(i.reporter_name || "—")} ${esc(i.reporter_phone || "")} ${esc(i.contact_info || "")}</div>${ovrSupp(i)}</div></details>${actionBlock}</div>`;
  }

  function ovrSupp(i) {
    const parts = [
      i.detected_by ? `Detected by: ${esc(lkLabel("ovr_detected_by", i.detected_by))}` : "",
      i.preventability ? `Preventability: ${esc(PREVENT.find(([k]) => k === i.preventability)?.[1] || i.preventability)}` : "",
      i.disclosed_to_patient ? `Disclosed to patient/family: ${esc(i.disclosed_to_patient.replace("_", " "))}` : "",
      i.physician_notified != null ? `Physician notified: ${i.physician_notified ? "yes" : "no"}` : "",
      (i.contributing_factors || []).length ? `Contributing factors: ${i.contributing_factors.map((f) => esc(lkLabel("ovr_factor", f))).join(", ")}` : "",
    ].filter(Boolean);
    return parts.length ? `<div><b>Classification:</b> ${parts.join(" · ")}</div>` : "";
  }

  const ovrSuppForm = () => `<details class="border rounded-lg mt-4"><summary class="cursor-pointer p-2 bg-stone-100 font-medium">Classification supplement (optional, improves the analysis)</summary><div class="p-3 grid md:grid-cols-2 gap-3">
    ${select("ovrDetected", "How / by whom was it detected", LK("ovr_detected_by"))}${select("ovrPrevent", "Preventability (reporter's view)", PREVENT)}
    ${select("ovrDisclosed", "Disclosed to patient / family", [["yes", "Yes"], ["no", "No"], ["not_applicable", "Not applicable"]])}${select("ovrPhysNotified", "Physician notified", [["yes", "Yes"], ["no", "No"]])}
    <div class="md:col-span-2"><div class="text-sm font-medium mb-1">Contributing factors</div><div class="grid md:grid-cols-3 gap-1">${LK("ovr_factor").map(([v, l]) => `<label class="text-sm"><input type="checkbox" class="ovrFactor" value="${esc(v)}"> ${esc(l)}</label>`).join("")}</div></div></div></details>`;

  /* ---------------- OVR incident form ---------------- */
  function catBlock(c) {
    let inner = "";
    if (c.type === "flag") inner = `<label class="block text-sm"><input type="checkbox" class="cmFlag" data-cat="${c.key}"> ${esc(c.label)}</label>`;
    else if (c.type === "text") inner = input(`cmText_${c.key}`, c.textLabel);
    else {
      if (c.name) inner += `<div class="mb-2">${input(`cmName_${c.key}`, c.name)}</div>`;
      inner += `<div class="grid md:grid-cols-3 gap-1">${c.items.map((it) => `<label class="text-sm"><input type="checkbox" class="cmItem" data-cat="${c.key}" data-item="${esc(it)}"> ${esc(it)}</label>`).join("")}</div>`;
      if (c.other) inner += `<div class="mt-2">${input(`cmOther_${c.key}`, "Other (specify)")}</div>`;
    }
    return `<details class="border rounded-lg mb-2"><summary class="cursor-pointer p-2 bg-stone-100 font-medium">${esc(c.label)}</summary><div class="p-3">${inner}</div></details>`;
  }

  async function incidentForm(b) {
    const c = (await get("cm_cases", { select: "*", id: `eq.${openCase}` })).data?.[0];
    if (!c || !canEdit(c)) { reporting = null; return toast("You cannot edit this case", "error"); }
    const radio = (name, opts) => opts.map(([v, l]) => `<label class="block text-sm"><input type="radio" name="${name}" value="${esc(v)}"> ${esc(l)}</label>`).join("");
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back to case ${esc(c.case_number)}</button>
    <div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-1">Occurrence Variance Report (OVR)</h3><p class="text-xs text-gray-500 mb-4">Optional formal report. Reporting date/time is recorded automatically when you submit; the action taken is documented afterwards as a separate step.</p>
    <h4 class="font-bold mb-2">Patient's Information</h4><div class="grid md:grid-cols-3 gap-3 text-sm mb-3"><div><span class="text-gray-500">Name:</span> ${esc(c.patient_name)}</div><div><span class="text-gray-500">MRN (DMS):</span> ${esc(c.patient_dms_number || "—")}</div><div><span class="text-gray-500">Diagnosis:</span> ${esc(c.cancer_type)}</div></div>
    <div class="grid md:grid-cols-2 gap-3">${input("ovrProtocol", "Protocol")}${input("ovrPhysician", "Physician in Charge")}</div>
    <h4 class="font-bold mt-5 mb-2">Incident's Information</h4><div class="grid md:grid-cols-2 gap-3">${input("ovrAt", "Date & Time of Incident", "datetime-local", true)}${select("ovrLocation", "Location of Incident", LK("ovr_location"), true)}${input("ovrReporter", "Reporter's Name (optional)")}${input("ovrPhone", "Phone Number (optional)", "tel")}</div>
    <h4 class="font-bold mt-5 mb-2">Degree of Harm / Injury incurred because of the incident *</h4><div class="space-y-1">${radio("ovrHarm", HARM)}</div>
    <h4 class="font-bold mt-5 mb-2">Incident Type / Category * <span class="text-xs font-normal text-gray-500">(select all that apply)</span></h4>${OVR.map(catBlock).join("")}
    <div id="ovrMedWrap" class="mt-3 hidden">${select("ovrMed", "Medication Error Category", MED_CATS, true)}</div>
    <h4 class="font-bold mt-5 mb-2">Was there an immediate corrective action taken at the time of the incident? *</h4><div class="flex gap-4 mb-2">${radio("ovrImm", [["yes", "Yes"], ["no", "No"]]).replace(/block /g, "")}</div>${area("ovrImmText", "If YES, what was it?")}
    <div class="grid gap-3 mt-4">${area("ovrSummary", "Incident Summary", true, 5)}${area("ovrRoot", "What do you think is the root cause of this incident?")}${area("ovrRec", "What do you recommend to prevent the recurrence of this incident?")}${input("ovrContact", "Your Contact Information (optional)")}</div>
    ${ovrSuppForm()}<button id="ovrSave" class="mt-5 bg-indigo-600 text-white px-5 py-2 rounded">Submit Incident</button></div>`;
    $("ovrReporter").value = me()?.full_name || "";
    $("cmBack").onclick = () => { reporting = null; render(); };
    const sync = () => $("ovrMedWrap").classList.toggle("hidden", !collect().details.medication_error);
    b.querySelectorAll("input[type=checkbox], input[id^=cmOther_], input[id^=cmName_]").forEach((x) => x.addEventListener("input", sync));
    $("ovrSave").onclick = () => saveIncident(c);
  }

  // Reads the category checkboxes/inputs into { categories:[keys], details:{key:{items,name,other,text}} }
  function collect() {
    const details = {};
    OVR.forEach((c) => {
      const d = {};
      if (c.type === "flag") { if (document.querySelector(`.cmFlag[data-cat="${c.key}"]`)?.checked) d.flag = true; }
      else if (c.type === "text") { const t = val(`cmText_${c.key}`); if (t) d.text = t; }
      else {
        const items = [...document.querySelectorAll(`.cmItem[data-cat="${c.key}"]:checked`)].map((x) => x.dataset.item);
        const other = val(`cmOther_${c.key}`);
        if (items.length) d.items = items;
        if (other) d.other = other;
        const name = val(`cmName_${c.key}`);
        if (name && (items.length || other)) d.name = name;
      }
      if (Object.keys(d).length) details[c.key] = d;
    });
    return { categories: Object.keys(details), details };
  }

  async function saveIncident(c) {
    const { categories, details } = collect();
    const radioVal = (n) => document.querySelector(`input[name="${n}"]:checked`)?.value || null;
    const at = val("ovrAt"), loc = val("ovrLocation"), harm = radioVal("ovrHarm"), imm = radioVal("ovrImm"),
      med = val("ovrMed"), immText = val("ovrImmText"), summary = val("ovrSummary");
    const missing = [];
    if (!at) missing.push("Date & Time of Incident");
    if (!loc) missing.push("Location of Incident");
    if (!harm) missing.push("Degree of Harm");
    if (!categories.length) missing.push("Incident Type / Category");
    if (details.medication_error && !med) missing.push("Medication Error Category");
    if (!imm) missing.push("Immediate corrective action (Yes/No)");
    if (imm === "yes" && !immText) missing.push("Immediate corrective action description");
    if (!summary) missing.push("Incident Summary");
    if (missing.length) return toast(`Please complete: ${missing.join(", ")}`, "error");
    const factors = [...document.querySelectorAll(".ovrFactor:checked")].map((f) => f.value);
    try {
      await post("cm_ovr_incidents", {
        case_id: c.id,
        protocol: val("ovrProtocol"),
        physician_in_charge: val("ovrPhysician"),
        incident_at: new Date(at).toISOString(),
        location: loc,
        reporter_name: val("ovrReporter"),
        reporter_phone: val("ovrPhone"),
        harm_degree: harm,
        med_error_category: details.medication_error ? med : null,
        incident_categories: categories,
        incident_details: details,
        summary,
        immediate_action_taken: imm === "yes",
        immediate_action_text: imm === "yes" ? immText : null,
        root_cause: val("ovrRoot"),
        recommendation: val("ovrRec"),
        contact_info: val("ovrContact"),
        detected_by: val("ovrDetected"),
        preventability: val("ovrPrevent"),
        disclosed_to_patient: val("ovrDisclosed"),
        physician_notified: ({ yes: true, no: false })[val("ovrPhysNotified")] ?? null,
        contributing_factors: factors.length ? factors : null,
      });
      toast("OVR filed: now pending action");
      reporting = null;
      render();
    } catch (e) {
      toast(errMsg(e, "Failed to save incident"), "error");
    }
  }

  /* ---------------- Supervisor performance report ---------------- */
  async function performance(b) {
    const me_ = encodeURIComponent(uid() || "");
    const [ir, vr, cr] = await Promise.all([
      get("cm_case_issues_computed", { select: "*", supervisor_id: `eq.${me_}`, order: "logged_at.desc" }),
      get("cm_ovr_incidents_computed", { select: "*", supervisor_id: `eq.${me_}` }),
      get("cm_cases", { select: "id,case_manager_id", supervisor_id: `eq.${me_}`, case_status: "eq.active" }),
    ]);
    const issuesAll = ir.data || [], ovrsAll = vr.data || [], cases = cr.data || [];
    const since = perfDays ? Date.now() - perfDays * 864e5 : 0;
    const issues = issuesAll.filter((x) => new Date(x.logged_at).getTime() >= since);
    const ovrs = ovrsAll.filter((x) => new Date(x.submitted_at).getTime() >= since);
    const today = new Date().toISOString().slice(0, 10);
    const ids = [...new Set([...cases.map((c) => c.case_manager_id), ...issuesAll.map((x) => x.case_manager_id), ...ovrsAll.map((x) => x.case_manager_id)])];
    const rows = ids.map((id) => {
      const is = issues.filter((x) => x.case_manager_id === id), ov = ovrs.filter((x) => x.case_manager_id === id);
      const open = is.filter((x) => x.status !== "resolved");
      const due = is.filter((x) => x.first_action_at || hoursSince(x.logged_at) > x.sla_response_hours);
      const metResp = due.filter((x) => x.first_action_at && Number(x.response_hours) <= x.sla_response_hours);
      const resolved = is.filter((x) => x.status === "resolved");
      const metRes = resolved.filter((x) => Number(x.resolution_hours) <= x.sla_resolution_hours);
      const responded = is.filter((x) => x.first_action_at).map((x) => Number(x.response_hours));
      const ovrDone = ov.filter((x) => x.status === "action_submitted");
      return {
        id, cases: cases.filter((c) => c.case_manager_id === id).length, logged: is.length, open: open.length,
        noAction: is.filter((x) => x.status === "pending_action").length, esc: is.filter((x) => x.status === "escalated").length,
        resolved: resolved.length, avgResp: avg(responded), avgRes: avg(resolved.map((x) => Number(x.resolution_hours))),
        respPct: pct(metResp.length, due.length), resPct: pct(metRes.length, resolved.length),
        overdueFu: open.filter((x) => x.next_follow_up_due && x.next_follow_up_due < today).length,
        ovr: ov.length, ovrPending: ov.length - ovrDone.length, ovrAvg: avg(ovrDone.map((x) => Number(x.response_hours))),
      };
    }).sort((a, b2) => b2.open - a.open);
    const attention = issuesAll.filter((x) => x.status !== "resolved").map((x) => {
      const flags = [];
      if (!x.first_action_at && hoursSince(x.logged_at) > x.sla_response_hours) flags.push("Response target missed");
      if (hoursSince(x.logged_at) > x.sla_resolution_hours) flags.push("Resolution target exceeded");
      if (x.next_follow_up_due && x.next_follow_up_due < today) flags.push("Follow-up overdue");
      if (x.status === "escalated") flags.push("Escalated");
      return { x, flags };
    }).filter((r) => r.flags.length).sort((a, b2) => b2.flags.length - a.flags.length || new Date(a.x.logged_at) - new Date(b2.x.logged_at));
    const th = (hs) => `<thead class="bg-gray-100"><tr>${hs.map((h) => `<th class="p-2 text-left whitespace-nowrap">${h}</th>`).join("")}</tr></thead>`;
    const PSORTS = [["flags", "Most flags first"], ["age_desc", "Oldest first"], ["age_asc", "Newest first"], ["last_desc", "Last action: most recent first"], ["last_asc", "Last action: oldest first"], ["patient_asc", "Patient name: A → Z"], ["cm_asc", "Case manager: A → Z"], ["case_asc", "Case No.: low → high"]];
    const PF = [["cm", "Case Manager", ids.filter(Boolean).map((id) => [id, pname(id)])]];
    const PCMP = {
      flags: (a, z) => z.flags.length - a.flags.length || tms(a.x.logged_at) - tms(z.x.logged_at),
      age_desc: (a, z) => tms(a.x.logged_at) - tms(z.x.logged_at),
      age_asc: (a, z) => tms(z.x.logged_at) - tms(a.x.logged_at),
      last_desc: (a, z) => tms(z.x.last_action_at || z.x.logged_at) - tms(a.x.last_action_at || a.x.logged_at),
      last_asc: (a, z) => tms(a.x.last_action_at || a.x.logged_at) - tms(z.x.last_action_at || z.x.logged_at),
      patient_asc: (a, z) => cmpS(a.x.patient_name, z.x.patient_name),
      cm_asc: (a, z) => cmpS(pname(a.x.case_manager_id), pname(z.x.case_manager_id)),
      case_asc: (a, z) => cmpS(a.x.case_number, z.x.case_number),
    };
    b.innerHTML = `<div class="flex justify-between items-center mb-3"><div><h3 class="font-bold text-lg">Case Manager Performance</h3><p class="text-xs text-gray-500">Your team's cases only. Targets come from the priority table (cm_priority_sla). Period applies to items logged in it.</p></div>
      <select id="perfPeriod" class="p-2 border rounded-lg">${PERIODS.map(([v, l]) => `<option value="${v}" ${v === perfDays ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="bg-white rounded shadow overflow-auto mb-6"><table class="w-full text-sm">${th(["Case Manager", "Cases", "Issues Logged", "Open", "No Action Yet", "Escalated", "Resolved", "Avg First Response", "Avg Resolution", "Response On Target", "Resolved On Target", "Overdue Follow-ups", "OVRs Filed", "OVRs Pending", "Avg OVR Response"])}<tbody>${
      rows.map((r) => `<tr class="border-b"><td class="p-2 font-medium">${esc(pname(r.id))}</td><td class="p-2">${r.cases}</td><td class="p-2">${r.logged}</td><td class="p-2">${r.open}</td><td class="p-2">${r.noAction}</td><td class="p-2">${r.esc}</td><td class="p-2">${r.resolved}</td><td class="p-2">${dur(r.avgResp)}</td><td class="p-2">${dur(r.avgRes)}</td><td class="p-2">${r.respPct}</td><td class="p-2">${r.resPct}</td><td class="p-2">${r.overdueFu ? `<b class="text-red-700">${r.overdueFu}</b>` : 0}</td><td class="p-2">${r.ovr}</td><td class="p-2">${r.ovrPending}</td><td class="p-2">${dur(r.ovrAvg)}</td></tr>`).join("") ||
      '<tr><td colspan="15" class="p-6 text-center text-gray-400">No case managers with cases under your supervision yet</td></tr>'}</tbody></table></div>
    <h4 class="font-bold mb-2">Needs Attention (all open issues with a flag)</h4>
    ${tbar("pf", SS.perf, "Search by patient name, national ID, case number, issue number or case manager", PSORTS, PF)}
    <div id="pfList"></div>`;
    const nidP = {};
    await casesByIds(attention.map(({ x }) => x.case_id));
    attention.forEach(({ x }) => { nidP[x.case_id] = (idCache[x.case_id] || {}).patient_national_id; });
    const paintP = () => {
      const f = SS.perf;
      const rs = attention.filter(({ x }) => (!f.cm || x.case_manager_id === f.cm) && qHit(f.q, x.patient_name, nidP[x.case_id], x.case_number, x.issue_number, pname(x.case_manager_id), lkLabel("issue_domain", x.issue_domain), lkLabel("issue_type", x.issue_type))).sort(PCMP[f.sort] || PCMP.flags);
      const filtered = !!(f.q || f.cm);
      $("pfList").innerHTML = `${shownLine(Math.min(rs.length, 100), attention.length)}<div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm">${th(["Issue", "Case", "Patient", "National ID", "Case Manager", "Issue", "Priority", "Status", "Age", "Last action", "Flags", ""])}<tbody>${
        rs.slice(0, 100).map(({ x, flags }) => `<tr class="border-b"><td class="p-2">${esc(x.issue_number)}</td><td class="p-2">${esc(x.case_number)}</td><td class="p-2">${esc(x.patient_name)}</td><td class="p-2">${esc(nidP[x.case_id] || "—")}</td><td class="p-2">${esc(pname(x.case_manager_id))}</td><td class="p-2">${esc(lkLabel("issue_domain", x.issue_domain))} › ${esc(lkLabel("issue_type", x.issue_type))}</td><td class="p-2">${badge(PRIORITIES.find(([k]) => k === x.priority)?.[1] || x.priority, PRIO_CLS[x.priority] || "")}</td><td class="p-2">${statusBadge(x.status)}</td><td class="p-2">${dur(hoursSince(x.logged_at))}</td><td class="p-2">${fmt(x.last_action_at || x.logged_at)}</td><td class="p-2 text-red-700">${flags.map(esc).join(" · ")}</td><td class="p-2"><button class="text-indigo-600" data-open="${x.case_id}">Open</button></td></tr>`).join("") ||
        `<tr><td colspan="12" class="p-6 text-center text-gray-400">${filtered ? "Nothing matches your search or filters" : "Nothing needs attention"}</td></tr>`}</tbody></table></div>${rs.length > 100 ? '<div class="text-xs text-gray-500 mt-2">Showing the first 100 matches: refine the search to narrow it down</div>' : ""}`;
      $("pfList").querySelectorAll("[data-open]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.open); tab = "cases"; render(); }));
    };
    wireBar("pf", "perf", PF, paintP);
    paintP();
    $("perfPeriod").onchange = (e) => { perfDays = Number(e.target.value); render(); };
    b.querySelectorAll("[data-open]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.open); tab = "cases"; render(); }));
  }

  window.loadCaseManagement = () => { ensure(); render(); };
  // Lets other modules (Case Management Analytics) open a case directly
  window.cmOpenCase = (id) => { openCase = Number(id); tab = "cases"; reporting = null; ensure(); render(); };
  ensure();
})();