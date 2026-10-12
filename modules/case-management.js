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
  const BASE = "https://rwvxhoubyztyeeyhamrn.supabase.co";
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
    profiles = [], finCats = [], lk = [], loaded = false, selectedPatient = null, searchTimer;

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const headers = () => (window.getHeaders ? window.getHeaders() : {});
  const url = (p) => `${BASE}/rest/v1/${p}`;
  const uid = () => window.currentUser?.user?.id || window.currentUser?.id || null;
  const toast = (m, t = "success") => (window.showToast ? window.showToast(m, t) : alert(m));
  const get = (p, params = {}) => axios.get(url(p), { headers: headers(), params });
  const post = (p, b) => axios.post(url(p), b, { headers: { ...headers(), Prefer: "return=representation" } });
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
  const canEdit = (c) => !!uid() && [c.case_manager_id, c.supervisor_id].includes(uid());
  const canRegister = () => !!(me()?.is_case_manager || me()?.is_case_manager_supervisor);
  const catLabel = (k) => OVR.find((c) => c.key === k)?.label || k;
  const isSupervisor = () => !!me()?.is_case_manager_supervisor;
  // Dropdown lists live in cm_lookups (editable in the database without touching this file)
  const LK = (list, parent) => lk.filter((r) => r.active && r.list_key === list && (parent === undefined || r.parent_code === parent)).map((r) => [r.code, r.label]);
  const lkLabel = (list, code) => lk.find((r) => r.list_key === list && r.code === code)?.label || code || "—";
  const hoursSince = (d) => (Date.now() - new Date(d).getTime()) / 36e5;
  const dur = (h) => (h == null || isNaN(h) ? "—" : h < 48 ? `${Number(h).toFixed(1)} h` : `${(h / 24).toFixed(1)} d`);
  const pct = (a, n) => (n ? `${Math.round((a / n) * 100)}%` : "—");
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const badge = (t, cls) => `<span class="text-xs px-2 py-1 rounded ${cls}">${esc(t)}</span>`;
  const statusBadge = (st) => badge(...(STATUS[st] || [st, "bg-gray-100"]));

  function ensure() {
    if ($(SECTION_ID)) return;
    const host = document.querySelector(".flex-1.p-6.bg-gray-50.min-h-screen") || document.querySelector("main") || document.body;
    const d = document.createElement("div");
    d.id = SECTION_ID;
    d.className = "section hidden";
    d.innerHTML = '<div class="flex justify-between items-center mb-6"><h2 class="text-2xl font-bold">Case Management</h2><div id="cmTabs" class="flex gap-2"></div></div><div id="cmBody"></div>';
    host.appendChild(d);
  }

  async function lookups() {
    if (loaded) return;
    try {
      const p = await get("profiles", {
        select: "id,full_name,role,is_active,is_case_manager,is_case_manager_supervisor",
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
    loaded = true;
  }

  function renderTabs() {
    const t = [["cases", "Cases"], ["new", "+ Register Case"], ["pending", "My Pending Actions"]];
    if (isSupervisor()) t.push(["perf", "Performance"]);
    $("cmTabs").innerHTML = t
      .map(([k, l]) => `<button class="report-tab px-4 py-2 ${tab === k ? "active" : ""}" data-tab="${k}">${l}</button>`)
      .join("");
    document.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; openCase = null; reporting = null; render(); }));
  }

  async function render() {
    ensure();
    renderTabs();
    const b = $("cmBody");
    b.innerHTML = '<div class="text-center p-8 text-gray-400">Loading...</div>';
    await lookups();
    renderTabs(); // profile flags are known now
    try {
      if (openCase) return reporting === "issue" ? await issueForm(b) : reporting === "ovr" ? await incidentForm(b) : await caseDetail(b);
      if (tab === "new") return newCase(b);
      if (tab === "pending") return await pending(b);
      if (tab === "perf" && isSupervisor()) return await performance(b);
      return await casesList(b);
    } catch (e) {
      b.innerHTML = `<div class="text-red-600 p-5">${esc(errMsg(e, "Failed to load. Make sure case_management_v2.sql, patch2 and patch3 have been applied."))}</div>`;
    }
  }

  /* ---------------- Cases list ---------------- */
  async function casesList(b) {
    const [r, oi, sr] = await Promise.all([
      get("cm_cases_computed", { select: "*", order: "created_at.desc" }),
      get("cm_case_issues", { select: "case_id", status: "neq.resolved" }),
      get("cm_cases", { select: "id,case_status" }),
    ]);
    const all = r.data || [];
    const openBy = {}, st = {};
    (oi.data || []).forEach((x) => (openBy[x.case_id] = (openBy[x.case_id] || 0) + 1));
    (sr.data || []).forEach((x) => (st[x.id] = x.case_status));
    const rs = (showMine ? all.filter(canEdit) : all).filter((c) => showClosed || st[c.id] !== "closed");
    b.innerHTML = `<div class="flex justify-between items-center mb-3"><div class="flex gap-5"><label class="flex items-center gap-2 text-sm"><input type="checkbox" id="cmMine" ${showMine ? "checked" : ""}> Show only cases I manage or supervise</label><label class="flex items-center gap-2 text-sm"><input type="checkbox" id="cmClosed" ${showClosed ? "checked" : ""}> Include closed cases</label></div><button id="cmGoNew" class="bg-indigo-600 text-white px-4 py-2 rounded">+ Register New Case</button></div>
    <div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Case No.", "Status", "Patient", "DMS No.", "Category", "Financial Category", "Cancer Type", "Journey Stage", "Open Issues", "Case Manager", "Supervisor", "Registered", ""].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${
      rs.map((c) => `<tr class="border-b"><td class="p-2">${esc(c.case_number)}</td><td class="p-2">${st[c.id] === "closed" ? badge("Closed", "bg-gray-200 text-gray-700") : badge("Active", "bg-emerald-100 text-emerald-800")}</td><td class="p-2">${esc(c.patient_name)}</td><td class="p-2">${esc(c.patient_dms_number || "—")}</td><td class="p-2">${esc(c.case_category)}</td><td class="p-2">${esc(c.financial_category_name || "—")}</td><td class="p-2">${esc(c.cancer_type)}</td><td class="p-2">${c.current_stage_no ? esc(`${c.current_stage_no}. ${c.current_stage_label || ""}`) : '<span class="text-amber-700">Not defined</span>'}</td><td class="p-2">${openBy[c.id] ? `<b class="text-amber-700">${openBy[c.id]}</b>` : "0"}</td><td class="p-2">${esc(pname(c.case_manager_id))}</td><td class="p-2">${esc(pname(c.supervisor_id))}</td><td class="p-2">${fmt(c.created_at)}</td><td class="p-2"><button class="text-indigo-600" data-open="${c.id}">${canEdit(c) ? "Open / Edit" : "View"}</button></td></tr>`).join("") ||
      '<tr><td colspan="13" class="p-6 text-center text-gray-400">No cases</td></tr>'}</tbody></table></div>`;
    $("cmMine").onchange = (e) => { showMine = e.target.checked; render(); };
    $("cmClosed").onchange = (e) => { showClosed = e.target.checked; render(); };
    $("cmGoNew").onclick = () => { tab = "new"; render(); };
    b.querySelectorAll("[data-open]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.open); render(); }));
  }

  /* ---------------- Pending actions (issues + optional OVRs) ---------------- */
  async function pending(b) {
    const u = encodeURIComponent(uid() || "");
    const who = `or=(case_manager_id.eq.${u},supervisor_id.eq.${u})`;
    const [ir, vr] = await Promise.all([
      get(`cm_case_issues_computed?select=*&status=neq.resolved&${who}&order=logged_at.asc`),
      get(`cm_ovr_incidents_computed?select=*&status=eq.pending_action&${who}&order=submitted_at.asc`),
    ]);
    const today = new Date().toISOString().slice(0, 10);
    const rows = [
      ...(ir.data || []).map((i) => {
        const late = !i.first_action_at && hoursSince(i.logged_at) > i.sla_response_hours;
        const fu = i.next_follow_up_due && i.next_follow_up_due < today;
        return { kind: "Issue", no: i.issue_number, case_id: i.case_id, case_no: i.case_number, patient: i.patient_name,
          subject: `${lkLabel("issue_domain", i.issue_domain)} › ${lkLabel("issue_type", i.issue_type)}`,
          prio: badge(PRIORITIES.find(([k]) => k === i.priority)?.[1] || i.priority, PRIO_CLS[i.priority] || ""),
          at: i.logged_at, status: statusBadge(i.status),
          flag: late ? '<span class="text-red-700">Response target missed</span>' : fu ? '<span class="text-red-700">Follow-up overdue</span>' : i.next_follow_up_due ? `Follow-up ${esc(i.next_follow_up_due)}` : "" };
      }),
      ...(vr.data || []).map((i) => ({ kind: "OVR", no: i.incident_number, case_id: i.case_id, case_no: i.case_number, patient: i.patient_name,
        subject: (i.incident_categories || []).map(catLabel).join(", "), prio: "—", at: i.submitted_at, status: statusBadge(i.status), flag: "" })),
    ].sort((a, b2) => new Date(a.at) - new Date(b2.at));
    b.innerHTML = `<div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr>${["Type", "No.", "Case", "Patient", "Subject", "Priority", "Status", "Reported", "Waiting", "Flag", ""].map((h) => `<th class="p-2 text-left">${h}</th>`).join("")}</tr></thead><tbody>${
      rows.map((r) => `<tr class="border-b"><td class="p-2">${r.kind}</td><td class="p-2">${esc(r.no)}</td><td class="p-2">${esc(r.case_no)}</td><td class="p-2">${esc(r.patient)}</td><td class="p-2">${esc(r.subject)}</td><td class="p-2">${r.prio}</td><td class="p-2">${r.status}</td><td class="p-2">${fmt(r.at)}</td><td class="p-2">${dur(hoursSince(r.at))}</td><td class="p-2">${r.flag}</td><td class="p-2"><button class="text-indigo-600" data-open="${r.case_id}">Open</button></td></tr>`).join("") ||
      '<tr><td colspan="11" class="p-6 text-center text-gray-400">Nothing is waiting for an action</td></tr>'}</tbody></table></div>`;
    b.querySelectorAll("[data-open]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.open); tab = "cases"; render(); }));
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
        cancer_type: v.cancer || lkLabel("cancer_group", v.cancerGroup),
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
      get("cm_cases", { select: "id,case_status,closed_at,closure_reason,cancer_group,cancer_stage,diagnosis_date,first_treatment_date", id: `eq.${openCase}` }),
      get("cm_ovr_incidents", { select: "id,detected_by,contributing_factors,physician_notified,disclosed_to_patient,preventability", case_id: `eq.${openCase}` }),
      get("cm_case_reviews", { select: "*", case_id: `eq.${openCase}`, order: "reviewed_at.desc" }),
    ]);
    const c = cr.data?.[0];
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
    const row = (l, v) => `<div><span class="text-gray-500">${l}:</span> ${esc(v ?? "—")}</div>`;
    b.innerHTML = `<button class="text-indigo-600 mb-3" id="cmBack">← Back to cases</button>
    <div class="bg-white rounded shadow p-5 mb-4"><div class="flex justify-between items-start"><h3 class="font-bold text-lg">${esc(c.case_number)} — ${esc(c.patient_name)}</h3>
      <span class="text-xs px-2 py-1 rounded ${edit ? "bg-emerald-100 text-emerald-800" : "bg-gray-100 text-gray-600"}">${edit ? "You can edit this case" : "View only"}</span></div>
      <div class="grid md:grid-cols-3 gap-2 text-sm mt-3">${row("DMS No.", c.patient_dms_number)}${row("Phone", c.patient_phone)}${row("Age / Gender", `${c.age ?? "—"} / ${c.gender ?? "—"}`)}${row("Cancer Type", c.cancer_type)}${row("Category", c.case_category)}${row("Financial Category", c.financial_category_name)}${row("Case Manager", pname(c.case_manager_id))}${row("Supervisor", pname(c.supervisor_id))}${row("Registered", fmt(c.created_at))}${row("Case Status", closed ? `Closed — ${lkLabel("closure_reason", x.closure_reason)} (${fmt(x.closed_at)})` : "Active")}</div></div>
    ${patientPanel(c, edit)}
    ${journeyPanel(c, stages, jlog, editOpen)}
    ${clinicalPanel(x, edit)}
    <div class="flex justify-between items-center mb-3"><h4 class="font-bold">Case Issues &amp; Follow-up (${issues.length})</h4>${editOpen ? '<button id="cmReportIssue" class="bg-indigo-600 text-white px-4 py-2 rounded">+ Log Case Issue</button>' : closed ? '<span class="text-xs text-gray-500">Case is closed: reopen it to log new issues</span>' : ""}</div>
    ${issues.map((i) => issueCard(i, acts.filter((a) => a.issue_id === i.id), editOpen)).join("") || '<div class="bg-white rounded shadow p-6 text-center text-gray-400 mb-4">No issues logged on this case</div>'}
    <div class="flex justify-between items-center mb-1 mt-6"><h4 class="font-bold">Formal OVR Reports (${ovrs.length})</h4>${edit ? '<button id="cmReportOvr" class="border border-indigo-600 text-indigo-700 px-4 py-2 rounded">+ File OVR (optional)</button>' : ""}</div>
    <p class="text-xs text-gray-500 mb-3">Use an OVR only when the event must be reported as a formal Occurrence Variance Report. Everyday case problems are logged as Case Issues above.</p>
    ${ovrs.map((i) => incidentCard(i, edit)).join("") || '<div class="bg-white rounded shadow p-6 text-center text-gray-400">No OVR reports filed on this case</div>'}
    ${reviewPanel(c, reviews)}${lifecyclePanel(x, edit)}`;
    $("cmBack").onclick = () => { openCase = null; render(); };
    if (editOpen) $("cmReportIssue").onclick = () => { reporting = "issue"; render(); };
    if (edit) $("cmReportOvr").onclick = () => { reporting = "ovr"; render(); };
    bindActionForms(b);
    bindJourney(c, stages);
    bindExtras(c, x);
    bindPatientEdit(c);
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
    const canReview = !!uid() && uid() === c.supervisor_id && uid() !== c.case_manager_id;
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
    }).filter((r) => r.flags.length).sort((a, b2) => b2.flags.length - a.flags.length || new Date(a.x.logged_at) - new Date(b2.x.logged_at)).slice(0, 30);
    const th = (hs) => `<thead class="bg-gray-100"><tr>${hs.map((h) => `<th class="p-2 text-left whitespace-nowrap">${h}</th>`).join("")}</tr></thead>`;
    b.innerHTML = `<div class="flex justify-between items-center mb-3"><div><h3 class="font-bold text-lg">Case Manager Performance</h3><p class="text-xs text-gray-500">Your team's cases only. Targets come from the priority table (cm_priority_sla). Period applies to items logged in it.</p></div>
      <select id="perfPeriod" class="p-2 border rounded-lg">${PERIODS.map(([v, l]) => `<option value="${v}" ${v === perfDays ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="bg-white rounded shadow overflow-auto mb-6"><table class="w-full text-sm">${th(["Case Manager", "Cases", "Issues Logged", "Open", "No Action Yet", "Escalated", "Resolved", "Avg First Response", "Avg Resolution", "Response On Target", "Resolved On Target", "Overdue Follow-ups", "OVRs Filed", "OVRs Pending", "Avg OVR Response"])}<tbody>${
      rows.map((r) => `<tr class="border-b"><td class="p-2 font-medium">${esc(pname(r.id))}</td><td class="p-2">${r.cases}</td><td class="p-2">${r.logged}</td><td class="p-2">${r.open}</td><td class="p-2">${r.noAction}</td><td class="p-2">${r.esc}</td><td class="p-2">${r.resolved}</td><td class="p-2">${dur(r.avgResp)}</td><td class="p-2">${dur(r.avgRes)}</td><td class="p-2">${r.respPct}</td><td class="p-2">${r.resPct}</td><td class="p-2">${r.overdueFu ? `<b class="text-red-700">${r.overdueFu}</b>` : 0}</td><td class="p-2">${r.ovr}</td><td class="p-2">${r.ovrPending}</td><td class="p-2">${dur(r.ovrAvg)}</td></tr>`).join("") ||
      '<tr><td colspan="15" class="p-6 text-center text-gray-400">No case managers with cases under your supervision yet</td></tr>'}</tbody></table></div>
    <h4 class="font-bold mb-2">Needs Attention (all open issues with a flag)</h4>
    <div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm">${th(["Issue", "Case", "Patient", "Case Manager", "Issue", "Priority", "Status", "Age", "Flags", ""])}<tbody>${
      attention.map(({ x, flags }) => `<tr class="border-b"><td class="p-2">${esc(x.issue_number)}</td><td class="p-2">${esc(x.case_number)}</td><td class="p-2">${esc(x.patient_name)}</td><td class="p-2">${esc(pname(x.case_manager_id))}</td><td class="p-2">${esc(lkLabel("issue_domain", x.issue_domain))} › ${esc(lkLabel("issue_type", x.issue_type))}</td><td class="p-2">${badge(PRIORITIES.find(([k]) => k === x.priority)?.[1] || x.priority, PRIO_CLS[x.priority] || "")}</td><td class="p-2">${statusBadge(x.status)}</td><td class="p-2">${dur(hoursSince(x.logged_at))}</td><td class="p-2 text-red-700">${flags.map(esc).join(" · ")}</td><td class="p-2"><button class="text-indigo-600" data-open="${x.case_id}">Open</button></td></tr>`).join("") ||
      '<tr><td colspan="10" class="p-6 text-center text-gray-400">Nothing needs attention</td></tr>'}</tbody></table></div>`;
    $("perfPeriod").onchange = (e) => { perfDays = Number(e.target.value); render(); };
    b.querySelectorAll("[data-open]").forEach((x) => (x.onclick = () => { openCase = Number(x.dataset.open); tab = "cases"; render(); }));
  }

  window.loadCaseManagement = () => { ensure(); render(); };
  // Lets other modules (Case Management Analytics) open a case directly
  window.cmOpenCase = (id) => { openCase = Number(id); tab = "cases"; reporting = null; ensure(); render(); };
  ensure();
})();