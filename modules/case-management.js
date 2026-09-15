/* Case Management — schema-aligned implementation
 * Requires case_management_patch.sql to be applied first (consolidates
 * patient_id/patient_record_id and creates cm_incidents_computed).
 */
(function () {
  const BASE = "https://gssqbqefjyxkegsfdnfd.supabase.co";
  const SECTION_ID = "casemanagementSection";
  const STEPS = [
    "1. استقبال المريض",
    "2. التقييم الطبي",
    "3. رفع الطلب ومتابعة الطلب",
    "4. القرار",
    "5. تنفيذ الخدمة",
    "6. المتابعة بعد تنفيذ الخدمة",
  ];
  const ACTIONS = [
    "استقبال المريض وتسجيل البيانات",
    "مراجعة الملف / البيانات",
    "تحديد الخدمة المطلوبة",
    "مراجعة الطلب والمستندات",
    "رفع الطلب للجهة المختصة",
    "متابعة حالة الطلب",
    "اعتماد / موافقة",
    "رفض / طلب استكمال بيانات",
    "إبلاغ المريض بالقرار",
    "تحديد موعد / إجراء الخدمة",
    "تنفيذ الخدمة",
    "تأكيد صرف الدواء / العلاج",
    "متابعة المريض بعد الخدمة",
    "إغلاق الحالة",
    "تصعيد الحالة",
  ];
  const JOURNEY_STATUS = [
    "مستقر",
    "يحتاج متابعة",
    "يحتاج استكمال بيانات",
    "بانتظار موافقة",
    "تمت الموافقة",
    "تم رفض الطلب",
    "تم تنفيذ الخدمة",
    "تم الإغلاق",
    "تم التصعيد",
  ];
  const STATUS = [
    ["open", "مفتوحة"],
    ["in_progress", "جاري العمل"],
    ["escalated", "مصعدة للإدارة"],
    ["resolved", "تم الحل"],
    ["reopened", "معاد فتحها"],
    ["closed", "مغلقة"],
  ];
  const PRIORITY = [
    ["routine", "عادي"],
    ["urgent", "عاجل"],
    ["critical", "حرج"],
  ];
  const FALLBACK = {
    patient_type: [
      "حالة جديدة",
      "متابعة",
      "حالة مزمنة",
      "حالة جراحية",
      "حالة طارئة",
      "أخرى",
    ],
    source: [
      "OPD",
      "Call Center",
      "Complaint",
      "Social Media",
      "MDT",
      "Surgery",
      "Pharmacy",
      "State Fund",
      "Radiology",
      "Laboratory",
      "Other",
    ],
    complexity: ["منخفضة", "متوسطة", "عالية"],
    escalation: [
      "لا يوجد",
      "قائد الفريق",
      "د. ندى",
      "د رغده",
      "الإدارة العليا",
    ],
    department: [
      "العيادات الخارجية",
      "الصيدلية",
      "نفقة الدولة",
      "الأشعة",
      "المعمل",
      "Call Center",
      "الشكاوى",
      "Social Media",
      "الجراحة",
      "MDT",
      "العظام",
      "المخ والأعصاب",
      "المناظير",
      "أخرى",
    ],
  };
  let tab = "mine",
    categories = [],
    outcomes = [],
    profiles = [],
    criteria = [],
    selectedPatient = null,
    searchTimer;
  const esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const headers = () => (window.getHeaders ? window.getHeaders() : {});
  const url = (p) => `${BASE}/rest/v1/${p}`;
  const uid = () =>
    window.currentUser?.user?.id || window.currentUser?.id || null;
  const role = () =>
    window.currentUserRole || window.currentUser?.role || "staff";
  const canManage = () => ["admin", "manager"].includes(role());
  // RLS on cm_incidents only lets admin/manager/supervisor see every case
  // manager's rows (see cm_incidents_select policy) — a plain "staff" user
  // hitting the "team" tab would just see their own single row with no
  // indication why, so the tab itself is gated to match what RLS allows.
  const canSeeTeam = () => ["admin", "manager", "supervisor"].includes(role());
  const toast = (m, t = "success") =>
    window.showToast ? window.showToast(m, t) : alert(m);
  const get = (p, params = {}) =>
    axios.get(url(p), { headers: headers(), params });
  const post = (p, b) =>
    axios.post(url(p), b, {
      headers: { ...headers(), Prefer: "return=representation" },
    });
  const patch = (p, b) =>
    axios.patch(url(p), b, {
      headers: { ...headers(), Prefer: "return=minimal" },
    });
  const select = (id, label, options, required = false) =>
    `<label class="block text-sm font-medium">${label}${required ? " *" : ""}<select id="${id}" class="w-full p-2 border rounded-lg mt-1" ${required ? "required" : ""}><option value="">اختر...</option>${options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("")}</select></label>`;
  const input = (id, label, type = "text", value = "") =>
    `<label class="block text-sm font-medium">${label}<input id="${id}" type="${type}" value="${esc(value)}" class="w-full p-2 border rounded-lg mt-1"></label>`;
  const val = (id) => document.getElementById(id)?.value?.trim() || null;
  function ensure() {
    if (document.getElementById(SECTION_ID)) return;
    const host =
      document.querySelector(".flex-1.p-6.bg-gray-50.min-h-screen") ||
      document.querySelector("main") ||
      document.body;
    const d = document.createElement("div");
    d.id = SECTION_ID;
    d.className = "section hidden";
    d.innerHTML =
      '<div class="flex justify-between items-center mb-6"><h2 class="text-2xl font-bold">متابعة الحالات</h2><div id="cmTabs" class="flex gap-2"></div></div><div id="cmBody"></div>';
    host.appendChild(d);
  }
  async function lookups() {
    if (categories.length) return;
    try {
      const [c, o, p] = await Promise.all([
        get("cm_categories", {
          select: "id,label_ar,label_en",
          active: "eq.true",
          order: "sort_order.asc",
        }),
        get("cm_outcome_impacts", {
          select: "id,label_ar,label_en",
          active: "eq.true",
          order: "sort_order.asc",
        }),
        get("profiles", {
          select: "id,full_name,role,is_active,is_case_manager",
          is_active: "eq.true",
          role: "in.(staff,supervisor,manager,admin)",
          order: "full_name.asc",
        }),
      ]);
      categories = c.data || [];
      outcomes = o.data || [];
      profiles = p.data || [];
    } catch (e) {
      toast("تعذر تحميل القوائم أو المستخدمين", "error");
    }
  }
  // Resolve a profiles.id to a display name from the already-loaded
  // `profiles` array — used instead of PostgREST embedding
  // (manager:case_manager_id(full_name)), which requires a foreign key
  // that doesn't exist on cm_caseload_criteria/cm_incidents and fails with
  // "Could not find a relationship..." if you try it.
  const profileName = (id) =>
    profiles.find((p) => p.id === id)?.full_name || id || "—";
  // Case managers are now an explicit, small allow-list rather than "every
  // active staff/supervisor in profiles" — set profiles.is_case_manager =
  // true for the handful of accounts that should appear here (see
  // case_manager_flag.sql). Everything in this module that builds a
  // case-manager dropdown or list should read from this helper so there's
  // one source of truth.
  const caseManagers = () => profiles.filter((p) => p.is_case_manager);
  function renderTabs() {
    const a = [
      ["mine", "قائمتي"],
      ["new", "تسجيل حالة"],
    ];
    if (canSeeTeam()) a.push(["team", "لوحة الفريق"]);
    if (canManage()) a.push(["admin", "إعداد المجموعات"]);
    document.getElementById("cmTabs").innerHTML = a
      .map(
        (x) =>
          `<button class="report-tab px-4 py-2 ${tab === x[0] ? "active" : ""}" data-tab="${x[0]}">${x[1]}</button>`,
      )
      .join("");
    document.querySelectorAll("[data-tab]").forEach(
      (b) =>
        (b.onclick = () => {
          tab = b.dataset.tab;
          render();
        }),
    );
  }
  async function render() {
    ensure();
    // If a role change (or a stale "team"/"admin" tab from before this
    // session's role was known) left `tab` pointing somewhere this user
    // can no longer see, fall back to "mine" rather than rendering blank.
    if (tab === "team" && !canSeeTeam()) tab = "mine";
    if (tab === "admin" && !canManage()) tab = "mine";
    renderTabs();
    const b = document.getElementById("cmBody");
    b.innerHTML =
      '<div class="text-center p-8 text-gray-400">جاري التحميل...</div>';
    await lookups();
    if (tab === "new") return newCase(b);
    if (tab === "team") return dashboard(b, false);
    if (tab === "admin") return admin(b);
    return dashboard(b, true);
  }
  async function rows(mine) {
    const q =
      mine && uid() ? `&case_manager_id=eq.${encodeURIComponent(uid())}` : "";
    const r = await get(
      `cm_incidents_computed?select=*${q}&order=opened_at.desc`,
    );
    return r.data || [];
  }
  function status(s) {
    return Object.fromEntries(STATUS)[s] || s || "—";
  }
  // Groups rows by a key function into { label: count }, dropping empty
  // keys, sorted by count descending. Used for the two breakdown tables
  // below — case-manager and category are already on every row from
  // cm_incidents_computed, no extra query needed.
  function groupCount(rs, keyFn) {
    const m = {};
    rs.forEach((x) => {
      const k = keyFn(x) || "—";
      m[k] = (m[k] || 0) + 1;
    });
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  }
  function breakdownTable(title, rows) {
    return `<div class="bg-white rounded shadow p-4"><h4 class="font-bold mb-2 text-sm">${esc(title)}</h4><table class="w-full text-sm">${rows.map(([k, n]) => `<tr class="border-b"><td class="p-1">${esc(k)}</td><td class="p-1 text-left font-bold">${n}</td></tr>`).join("") || '<tr><td class="p-2 text-gray-400">لا توجد بيانات</td></tr>'}</table></div>`;
  }
  function dashboardBody(b, rs) {
    const open = rs.filter((x) => !["resolved", "closed"].includes(x.status)),
      resolved = rs.filter((x) => ["resolved", "closed"].includes(x.status)),
      overdue = rs.filter((x) => x.is_overdue).length;
    const avg = resolved.length
      ? (
          resolved.reduce((a, x) => a + Number(x.resolution_hours || 0), 0) /
          resolved.length
        ).toFixed(1)
      : "0";
    // sla_met is only non-null on cm_incidents_computed when a case is both
    // resolved AND has a matching cm_sla_targets row for its priority —
    // that's the eligible population for a meaningful compliance %.
    const slaEligible = rs.filter((x) => x.sla_met === true || x.sla_met === false);
    const slaPct = slaEligible.length
      ? Math.round(
          (slaEligible.filter((x) => x.sla_met).length / slaEligible.length) *
            100,
        )
      : null;
    const byManager = groupCount(open, (x) => x.case_manager_name);
    const byCategory = groupCount(open, (x) => x.category_label_ar);
    b.innerHTML = `<div class="grid grid-cols-5 gap-3 mb-5"><div class="bg-white p-4 rounded shadow">إجمالي الحالات<div class="text-2xl font-bold">${rs.length}</div></div><div class="bg-white p-4 rounded shadow">مفتوحة<div class="text-2xl font-bold">${open.length}</div></div><div class="bg-white p-4 rounded shadow">متأخرة عن SLA<div class="text-2xl font-bold text-red-600">${overdue}</div></div><div class="bg-white p-4 rounded shadow">متوسط الحل<div class="text-2xl font-bold">${avg} س</div></div><div class="bg-white p-4 rounded shadow">الالتزام بـ SLA<div class="text-2xl font-bold">${slaPct === null ? "—" : slaPct + "%"}</div></div></div><div class="grid md:grid-cols-2 gap-3 mb-5">${breakdownTable("الحالات المفتوحة حسب مدير الحالة", byManager)}${breakdownTable("الحالات المفتوحة حسب الفئة", byCategory)}</div><div class="bg-white rounded shadow overflow-auto"><table class="w-full text-sm"><thead class="bg-gray-100"><tr><th class="p-2">رقم الحالة</th><th class="p-2">المريض</th><th class="p-2">مدير الحالة</th><th class="p-2">الفئة</th><th class="p-2">الأولوية</th><th class="p-2">الحالة</th><th class="p-2">الرحلة الحالية</th><th class="p-2">إجراء</th></tr></thead><tbody>${rs.map((x) => `<tr class="border-b"><td class="p-2">${esc(x.case_number || x.id)}</td><td class="p-2">${esc(x.patient_name)}</td><td class="p-2">${esc(x.case_manager_name)}</td><td class="p-2">${esc(x.category_label_ar)}</td><td class="p-2">${esc(Object.fromEntries(PRIORITY)[x.priority])}</td><td class="p-2">${esc(status(x.status))}</td><td class="p-2">${esc(x.current_journey_status || "—")}<br><span class="text-xs">${esc(x.current_journey_step || "")}</span></td><td class="p-2">${["resolved", "closed"].includes(x.status) ? '<span class="text-emerald-600 text-xs">✓ تم الحل</span>' : `<button class="text-indigo-600" data-resolve="${x.id}">تسجيل الحل</button>`}</td></tr>`).join("") || '<tr><td colspan="8" class="p-6 text-center text-gray-400">لا توجد حالات</td></tr>'}</tbody></table></div>`;
    b.querySelectorAll("[data-resolve]").forEach(
      (x) => (x.onclick = () => resolveCase(Number(x.dataset.resolve))),
    );
  }
  async function dashboard(b, mine) {
    try {
      dashboardBody(b, await rows(mine));
    } catch (e) {
      b.innerHTML = '<div class="text-red-600 p-5">تعذر تحميل الحالات — تأكد من وجود عرض cm_incidents_computed في قاعدة البيانات</div>';
    }
  }
  function patientPicker() {
    // IDs are prefixed with "cm" (cmPatientSearch/cmPatientResults/
    // cmPatientSelected) because revenue.js renders its own patient search
    // box using the plain ids "patientSearch"/"patientResults"/
    // "patientSelected". Two elements sharing an id is invalid HTML, and
    // document.getElementById() then returns whichever one appears first
    // in the DOM — so typing a national ID here could silently update (or
    // query against) revenue.js's hidden box instead of this one. Unique
    // ids remove the ambiguity entirely.
    return `<div class="relative"><label class="block text-sm font-medium">ابحث بالاسم أو الرقم القومي أو رقم الملف *<input id="cmPatientSearch" class="w-full p-2 border rounded-lg mt-1" autocomplete="off" placeholder="اكتب حرفين على الأقل..."></label><div id="cmPatientResults" class="absolute z-10 bg-white border w-full hidden max-h-60 overflow-y-auto"></div></div><div id="cmPatientSelected" class="text-sm text-green-700 mt-2"></div><div class="grid md:grid-cols-2 gap-3 mt-3">${input("pName", "اسم المريض")}${input("pNational", "الرقم القومي")}${input("pFile", "رقم الملف")}${input("pPhone", "الهاتف")}</div>`;
  }
  function newCase(b) {
    b.innerHTML = `<div class="bg-white rounded shadow p-5"><h3 class="font-bold text-lg mb-4">تسجيل واقعة / حالة جديدة</h3>${patientPicker()}<div class="grid md:grid-cols-2 gap-3 mt-4">${select(
      "manager",
      "مدير الحالة",
      caseManagers().map((x) => [x.id, x.full_name]),
      true,
    )}${select(
      "teamLead",
      "قائد الفريق",
      profiles
        .filter((x) => ["supervisor", "manager", "admin"].includes(x.role))
        .map((x) => [x.id, x.full_name]),
    )}${select(
      "patientType",
      "نوع المريض",
      FALLBACK.patient_type.map((x) => [x, x]),
    )}${select(
      "source",
      "المصدر",
      FALLBACK.source.map((x) => [x, x]),
    )}${select(
      "category",
      "فئة الحالة",
      categories.map((x) => [x.id, x.label_ar]),
      true,
    )}${select(
      "department",
      "القسم",
      FALLBACK.department.map((x) => [x, x]),
    )}${select("priority", "الأولوية", PRIORITY, true)}${select(
      "complexity",
      "التعقيد",
      FALLBACK.complexity.map((x) => [x, x]),
    )}${select("status", "الحالة", STATUS, true)}${select(
      "escalation",
      "التصعيد",
      FALLBACK.escalation.map((x) => [x, x]),
    )}${input("finding", "وصف الحالة")}${input("rootCause", "السبب الجذري")}${input("criteriaType", "نوع معيار المجموعة")}${input("criteriaValue", "قيمة معيار المجموعة")}</div><hr class="my-5"><h4 class="font-bold mb-3">المرحلة الحالية في رحلة المريض</h4><div class="grid md:grid-cols-2 gap-3">${select("journeyStep", "Journey Step", STEPS, true)}${select("journeyAction", "Journey Action", ACTIONS, true)}${select("journeyStatus", "Patient Journey Status", JOURNEY_STATUS, true)}${input("journeyNotes", "ملاحظات الرحلة")}</div><button id="saveCase" class="mt-5 bg-indigo-600 text-white px-5 py-2 rounded">حفظ الحالة</button></div>`;
    document.getElementById("cmPatientSearch").oninput = (e) => {
      clearTimeout(searchTimer);
      const t = e.target.value.trim();
      if (t.length < 2) {
        document.getElementById("cmPatientResults")?.classList.add("hidden");
        return;
      }
      searchTimer = setTimeout(() => searchPatients(t), 250);
    };
    document.getElementById("saveCase").onclick = saveCase;
  }
  async function searchPatients(t) {
    const box = document.getElementById("cmPatientResults");
    if (!box) return;
    const searchTerm = String(t || "").trim();
    if (searchTerm.length < 2) {
      box.classList.add("hidden");
      return;
    }
    try {
      // Matches searchPatientsForRevenue() in revenue.js exactly: same
      // %25-wrapped ilike pattern, but across name/national_id/file_number
      // via an or=(...) filter instead of national_id alone — the earlier
      // version restricted this to national_id only, which is why
      // searching by name returned nothing.
      const enc = encodeURIComponent(searchTerm);
      const requestUrl =
        `${BASE}/rest/v1/patients?select=id,name,national_id,patient_file_number` +
        `&or=(name.ilike.%25${enc}%25,national_id.ilike.%25${enc}%25,patient_file_number.ilike.%25${enc}%25)` +
        `&limit=50&order=name.asc`;
      const response = await axios.get(requestUrl, { headers: headers() });
      const ps = response.data || [];
      box.innerHTML =
        ps
          .map(
            (p) =>
              `<div class="p-2 border-b cursor-pointer hover:bg-indigo-50" data-pid="${Number(p.id)}"><b>${esc(p.name)}</b><div class="text-xs">${esc(p.national_id || "-")} · ملف ${esc(p.patient_file_number || "—")}</div></div>`,
          )
          .join("") || '<div class="p-2">لم يتم العثور على مريض بهذا البحث</div>';
      box.classList.remove("hidden");
      box.querySelectorAll("[data-pid]").forEach(
        (x) =>
          (x.onclick = () => {
            const p = ps.find((y) => Number(y.id) === Number(x.dataset.pid));
            selectedPatient = p;
            [
              ["pName", p.name],
              ["pNational", p.national_id],
              ["pFile", p.patient_file_number],
            ].forEach(
              ([id, v]) => (document.getElementById(id).value = v || ""),
            );
            document.getElementById("cmPatientSelected").textContent =
              `تم اختيار المريض: ${p.name} (${p.national_id || "-"})`;
            box.classList.add("hidden");
          }),
      );
    } catch (e) {
      box.innerHTML = '<div class="p-2 text-red-600">تعذر البحث عن المريض</div>';
      box.classList.remove("hidden");
    }
  }
  async function saveCase() {
    // The `required` attribute on the <select>/<input> elements does
    // nothing here — there's no real <form>, so nothing ever enforces it.
    // Validate every DB-required field up front instead of letting a
    // missing one surface as a confusing failure partway through the
    // two-step insert below (case row created, journey row rejected).
    const manager = val("manager"),
      finding = val("finding"),
      category = val("category"),
      priority = val("priority"),
      caseStatus = val("status"),
      journeyStep = val("journeyStep"),
      journeyAction = val("journeyAction"),
      journeyStatus = val("journeyStatus");
    const missing = [];
    if (!selectedPatient) missing.push("المريض (ابحث واختر من النتائج)");
    if (!manager) missing.push("مدير الحالة");
    if (!finding) missing.push("وصف الحالة");
    if (!category) missing.push("فئة الحالة");
    if (!priority) missing.push("الأولوية");
    if (!caseStatus) missing.push("الحالة");
    if (!journeyStep) missing.push("Journey Step");
    if (!journeyAction) missing.push("Journey Action");
    if (!journeyStatus) missing.push("Patient Journey Status");
    if (missing.length) {
      toast(`أكمل الحقول التالية: ${missing.join("، ")}`, "error");
      return;
    }
    const prof = profiles.find((x) => x.id === manager);
    const payload = {
      case_manager_id: manager,
      team_lead_id: val("teamLead"),
      criteria_type: val("criteriaType"),
      criteria_value: val("criteriaValue"),
      patient_id: selectedPatient.id,
      patient_name: val("pName"),
      patient_file_number: val("pFile"),
      patient_national_id: val("pNational"),
      patient_phone: val("pPhone"),
      patient_type: val("patientType"),
      source: val("source"),
      category_id: Number(category),
      department: val("department"),
      priority,
      complexity: val("complexity"),
      finding_description: finding,
      root_cause: val("rootCause"),
      status: caseStatus,
      escalation_level: val("escalation"),
      created_by: uid(),
    };
    let incident;
    try {
      const r = await post("cm_incidents", payload);
      incident = r.data?.[0];
      if (!incident) throw new Error("لم تتم إعادة الحالة من الخادم");
    } catch (e) {
      toast(
        e.response?.data?.message || "فشل حفظ الحالة، راجع الأعمدة والقيود",
        "error",
      );
      return;
    }
    try {
      await post("cm_incident_journey", {
        incident_id: incident.id,
        journey_step: journeyStep,
        journey_action: journeyAction,
        journey_status: journeyStatus,
        notes: val("journeyNotes"),
        created_by: uid(),
      });
      toast(`تم تسجيل الحالة لمدير الحالة ${prof?.full_name || ""}`);
    } catch (e) {
      // The case itself WAS created — only the journey entry failed. Say so
      // plainly instead of a generic error that implies nothing was saved.
      toast(
        `تم إنشاء الحالة رقم ${incident.case_number || incident.id}، لكن تسجيل مرحلة الرحلة فشل: ${e.response?.data?.message || "خطأ غير معروف"}`,
        "error",
      );
    }
    selectedPatient = null;
    tab = "mine";
    render();
  }
  // Outcome/Impact (cm_outcome_impacts) was loaded into `outcomes` but never
  // written anywhere — the view could display outcome_label_ar but nothing
  // ever set outcome_impact_id. It belongs at resolution time, not at case
  // creation, since the impact of a case is only known once it's closed.
  // Replaces the old prompt()-based flow with a real modal so both the
  // outcome and the notes are captured together before the patch fires.
  function closeResolveModal() {
    document.getElementById("cmResolveModal")?.remove();
  }
  function resolveCase(id) {
    closeResolveModal();
    const m = document.createElement("div");
    m.id = "cmResolveModal";
    m.className =
      "fixed inset-0 bg-black/40 flex items-center justify-center z-50";
    m.innerHTML = `<div class="bg-white rounded-lg shadow-lg p-5 w-full max-w-md"><h3 class="font-bold text-lg mb-3">تسجيل حل الحالة</h3>${select(
      "resolveOutcome",
      "النتيجة / الأثر (Outcome / Impact)",
      outcomes.map((x) => [x.id, x.label_ar]),
      true,
    )}<label class="block text-sm font-medium mt-3">الإجراء المتخذ / ملاحظات الحل *<textarea id="resolveNote" rows="3" class="w-full p-2 border rounded-lg mt-1"></textarea></label><div class="flex justify-end gap-2 mt-4"><button id="resolveCancel" class="px-4 py-2 rounded border">إلغاء</button><button id="resolveConfirm" class="px-4 py-2 rounded bg-indigo-600 text-white">حفظ</button></div></div>`;
    document.body.appendChild(m);
    m.onclick = (e) => {
      if (e.target === m) closeResolveModal();
    };
    document.getElementById("resolveCancel").onclick = closeResolveModal;
    document.getElementById("resolveConfirm").onclick = async () => {
      const outcomeId = val("resolveOutcome");
      const note = val("resolveNote");
      if (!outcomeId) return toast("اختر النتيجة / الأثر", "error");
      if (!note) return toast("وصف الإجراء مطلوب", "error");
      try {
        await patch(`cm_incidents?id=eq.${id}`, {
          status: "resolved",
          outcome_impact_id: Number(outcomeId),
          action_taken: note,
          resolved_at: new Date().toISOString(),
        });
        toast("تم تحديث الحالة");
        closeResolveModal();
        render();
      } catch (e) {
        toast(
          e.response?.data?.message || "تعذر تحديث الحالة",
          "error",
        );
      }
    };
  }
  async function admin(b) {
    b.innerHTML = `<div class="grid lg:grid-cols-2 gap-4"><div class="bg-white p-5 rounded shadow"><h3 class="font-bold mb-3">Case Managers  </h3><table class="w-full text-sm"><tbody>${caseManagers().map((p) => `<tr class="border-b"><td class="p-2">${esc(p.full_name)}</td><td class="p-2">${esc(p.role)}</td><td class="p-2 font-mono text-xs">${esc(p.id)}</td></tr>`).join("") || '<tr><td class="p-2 text-gray-400" colspan="3">لا يوجد مديرو حالات معيّنون بعد</td></tr>'}</tbody></table></div><div class="bg-white p-5 rounded shadow"><h3 class="font-bold mb-3">إضافة مجموعة تحميل</h3><div class="space-y-3">${select(
      "criteriaManager",
      "مدير الحالة",
      caseManagers().map((x) => [x.id, x.full_name]),
      true,
    )}${select(
      "criteriaTypeAdmin",
      "نوع المعيار",
      [
        ["patient_type", "نوع المريض"],
        ["source", "المصدر"],
        ["category", "فئة الحالة"],
        ["department", "القسم"],
        ["priority", "الأولوية"],
      ],
      true,
    )}${input("criteriaValueAdmin", "قيمة المعيار")}<button id="addCriteria" class="bg-indigo-600 text-white px-4 py-2 rounded">حفظ المجموعة</button></div></div></div><div class="bg-white p-5 rounded shadow mt-4"><h3 class="font-bold mb-3">مجموعات الحالات الحالية</h3><div id="criteriaRows">جاري التحميل...</div></div>`;
    try {
      // No embed here (manager:case_manager_id(full_name) et al) — that
      // syntax requires a foreign key from cm_caseload_criteria to
      // profiles, which doesn't exist in this schema and made PostgREST
      // reject the whole query, which is why this tab showed "تعذر
      // التحميل". Plain select, names resolved client-side instead.
      const r = await get("cm_caseload_criteria", {
        select: "*",
        active: "eq.true",
        order: "created_at.desc",
      });
      criteria = r.data || [];
      document.getElementById("criteriaRows").innerHTML =
        criteria
          .map(
            (x) =>
              `<div class="border-b p-2">${esc(profileName(x.case_manager_id))} — ${esc(x.criteria_type)}: ${esc(x.criteria_value)}</div>`,
          )
          .join("") || "لا توجد مجموعات";
    } catch (e) {
      document.getElementById("criteriaRows").textContent =
        "تعذر تحميل المجموعات";
    }
    document.getElementById("addCriteria").onclick = async () => {
      const manager = val("criteriaManager"),
        v = val("criteriaValueAdmin");
      if (!manager) return toast("اختر مدير الحالة", "error");
      if (!v) return toast("أدخل قيمة المعيار", "error");
      try {
        await post("cm_caseload_criteria", {
          case_manager_id: manager,
          criteria_type: val("criteriaTypeAdmin"),
          criteria_value: v,
          active: true,
        });
        toast("تم حفظ المجموعة");
        admin(b);
      } catch (e) {
        toast("تعذر حفظ المجموعة", "error");
      }
    };
  }
  window.loadCaseManagement = () => {
    ensure();
    render();
  };
  ensure();
})();