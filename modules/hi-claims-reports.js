/* ══ HEALTH-INSURANCE WORKFLOW (hi-*) ══ page: «تقارير المطالبات» · formerly claims-reports.js ══ */
/**
 * Claims Reports Module
 * Patched: escaped output (XSS), paged fetches (no silent 1000/500 truncation),
 * chunked IN() lookups that throw on failure, inclusive end-date on timestamps,
 * local-date defaults (no UTC off-by-one), race-safe + permission-checked closeClaim,
 * not-claimed report aligned with the claims module (claim_id IS NULL).
 * v8 (Nov 2026): «إعادة طباعة» on every claim row — reprints the claim EXACTLY as it was first claimed and printed, from the frozen print copy that hi-claims.js stores
 *     when the claim is created (table hi_claim_snapshots). Claims made before that have no copy: they are rebuilt from the current data (clearly flagged) and the owner / admin
 *     can then «حفظ كنسخة أصلية». The report also marks which claims have an exact copy.
 */

(function() {
    console.log('📊 Claims Reports Module loading...');

    window.claimsReportsReady = false;
    const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
    const U = window.RCM;                                   // shared-utils.js must load first
    const esc = v => (U ? U.escapeHtml(v) : String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
    const fmt = v => (U && U.money ? U.money(v) : Number(v || 0).toLocaleString());
    const num = v => (U && U.num ? U.num(v) : (Number(v) || 0));
    const errMsg = e => (U && U.errMsg ? U.errMsg(e) : (e?.response?.data?.message || e?.message || ''));
    let _reportSeq = 0;                                     // ignore stale responses
    let _closing = false;

    const getHeaders = () => (window.getHeaders ? window.getHeaders() : {});

    function localISO(d) {
        if (U && U.localISODate) return U.localISODate(d);
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }
    function nextDayISO(iso) {
        const [y, m, d] = iso.split('-').map(Number);
        return localISO(new Date(y, m - 1, d + 1));
    }

    // Paged GET (PostgREST caps a response at 1000 rows)
    async function getAll(url) {
        if (typeof window.fetchAllPages === 'function') return window.fetchAllPages(url, getHeaders());
        const out = [];
        for (let from = 0; ; from += 1000) {
            const r = await axios.get(url, { headers: { ...getHeaders(), Range: `${from}-${from + 999}`, 'Range-Unit': 'items' } });
            const rows = r.data || [];
            out.push(...rows);
            if (rows.length < 1000) break;
        }
        return out;
    }

    // Chunked IN() lookup (long URLs fail past ~2k chars); throws on failure.
    // v7: always local — the shared helper turned the uuid "9b8fa9a6-0567-…" into the number 9 (HAR: profiles?id=in.(9) → 400 invalid uuid),
    // which killed the whole report. Values are only URL-encoded here, never converted.
    async function fetchIn(table, col, ids, select) {
        const list = [...new Set((ids || []).filter(v => v !== null && v !== undefined && v !== '').map(v => String(v)))];
        const out = [];
        for (let i = 0; i < list.length; i += 50) {
            const part = list.slice(i, i + 50).map(v => encodeURIComponent(v)).join(',');
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=${select}&${col}=in.(${part})`, { headers: getHeaders() });
            out.push(...(r.data || []));
        }
        return out;
    }

    function canCloseClaims() {
        if (window.AccessControl && window.AccessControl.canAccess) return window.AccessControl.canAccess('claims');
        return typeof window.hasPermission === 'function' ? window.hasPermission('close_claim') : false;
    }

    function createReportsSection() {
        const mainContainer = document.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen');
        if (!mainContainer) return false;

        if (document.getElementById('claimsreportsSection')) return true;

        const reportsSection = document.createElement('div');
        reportsSection.id = 'claimsreportsSection';
        reportsSection.className = 'section hidden';
        if (window.HIUI) window.HIUI.ensureStyles();
        reportsSection.dir = 'rtl';
        reportsSection.innerHTML = `
            <div class="hiu-page">
              <div class="hiu-card">
                <div class="hiu-head"><div><div class="hiu-title">تقارير المطالبات المالية</div>
                  <div class="hiu-sub">المطالبات الشهرية وحالتها، والصرف الذي ما زال بانتظار المطالبة</div></div></div>
                <div class="hiu-toolbar">
                    <div class="hiu-field"><label class="hiu-lbl">من تاريخ</label><input type="date" id="reportClaimDateFrom" class="hiu-in"></div>
                    <div class="hiu-field"><label class="hiu-lbl">إلى تاريخ</label><input type="date" id="reportClaimDateTo" class="hiu-in"></div>
                    <div class="hiu-field"><label class="hiu-lbl">حالة المطالبة</label>
                        <select id="reportClaimStatus" class="hiu-in">
                            <option value="all">الجميع</option>
                            <option value="not_claimed">غير مطالب بها (بانتظار المطالبة)</option>
                            <option value="claimed">مطالب بها - قيد الانتظار</option>
                            <option value="closed">مغلقة - معتمدة</option>
                            <option value="modified">معدّلة (مرتجع)</option>
                            <option value="rejected">مرفوضة</option>
                        </select></div>
                    <div class="hiu-field"><label class="hiu-lbl">المريض</label><input type="text" id="reportClaimPatient" placeholder="اسم المريض" class="hiu-in"></div>
                    <button onclick="generateClaimsReport()" class="hiu-btn hiu-btn-primary">إنشاء التقرير</button>
                </div>
              </div>
              <div id="claimsReportResults"><div class="hiu-empty">اختر الفترة لعرض التقرير</div></div>
            </div>
        `;

        // The sidebar button is owned by loader.js (MODULE buttons + access-control); the old
        // hand-made sidebar injection here bypassed permissions and the router, so it was removed.
        mainContainer.appendChild(reportsSection);
        return true;
    }

    async function generateClaimsReport() {
        const dateFrom = document.getElementById('reportClaimDateFrom').value;
        const dateTo = document.getElementById('reportClaimDateTo').value;
        const status = document.getElementById('reportClaimStatus').value;
        const patientName = document.getElementById('reportClaimPatient').value.trim();
        const container = document.getElementById('claimsReportResults');
        const seq = ++_reportSeq;

        if (dateFrom && dateTo && dateFrom > dateTo) {
            window.showToast('تاريخ البداية بعد تاريخ النهاية', 'error');
            return;
        }

        container.innerHTML = '<div class="hiu-card"><div class="hiu-empty"><span class="hiu-spin"></span><div style="margin-top:8px">جاري تحميل البيانات...</div></div></div>';

        try {
            if (status === 'not_claimed') {
                await _reportNotClaimed(dateFrom, dateTo, patientName, container, seq);
            } else {
                await _reportClaims(dateFrom, dateTo, status, patientName, container, seq);
            }
        } catch(e) {
            if (seq !== _reportSeq) return;
            console.error('Report error:', e);
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty bad">حدث خطأ في تحميل البيانات</div></div>';
            window.showToast('خطأ في إنشاء التقرير: ' + esc(errMsg(e)), 'error');
        }
    }

    // ── Not-claimed report ────────────────────────────────────────────────
    // Uses claim_id IS NULL (same rule the claims module uses to decide what can still be billed)
    async function _reportNotClaimed(dateFrom, dateTo, patientNameFilter, container, seq) {
        let url = `${SUPABASE_URL}/rest/v1/purchases` +
            `?select=id,quantity,unit_price,service_date,approval_id,` +
            `approvals!inner(approval_number,issue_date,expiry_date,status,patient_id),` +
            `custom_item_name,custom_type_id,stay_from,stay_to,` +
            `service_items_backup(item_name)` +
            `&claim_id=is.null&is_refunded=not.is.true` +
            `&order=service_date.desc,id.desc`;
        if (dateFrom) url += `&service_date=gte.${encodeURIComponent(dateFrom)}`;
        if (dateTo)   url += `&service_date=lte.${encodeURIComponent(dateTo)}`;

        const purchases = await getAll(url);
        if (seq !== _reportSeq) return;

        if (purchases.length === 0) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty">لا توجد بيانات</div></div>';
            return;
        }

        const patientIds = [...new Set(purchases.map(p => p.approvals?.patient_id).filter(Boolean))];
        const patientMap = {};
        (await fetchIn('patients', 'id', patientIds, 'id,name,national_id')).forEach(p => { patientMap[p.id] = p; });
        if (seq !== _reportSeq) return;

        let enriched = purchases.map(p => ({ ...p, patient: patientMap[p.approvals?.patient_id] || null }));

        if (patientNameFilter) {
            const lc = patientNameFilter.toLowerCase();
            enriched = enriched.filter(p => (p.patient?.name || '').toLowerCase().includes(lc));
        }

        displayNotClaimedReport(enriched, container);
    }

    function displayNotClaimedReport(purchases, container) {
        if (!purchases.length) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty">لا توجد بيانات</div></div>';
            return;
        }
        const val = p => num(p.quantity) * num(p.unit_price);
        const today = localISO(new Date());
        // the SAME rule the claims screen uses: only purchases of approvals that have already expired go into the next monthly claim
        const due = p => (window.HIUI ? window.HIUI.isExpired(p.approvals, today) : (p.approvals?.expiry_date && p.approvals.expiry_date < today));
        const dueRows = purchases.filter(due), waitRows = purchases.filter(p => !due(p));
        const sum = rows => rows.reduce((t, p) => t + val(p), 0);
        const kpi = (l, v, s) => `<div class="hiu-kpi"><div class="l">${esc(l)}</div><div class="v">${v}</div><div class="s">${esc(s)}</div></div>`;

        container.innerHTML = `
            <div class="hiu-kpis">
                ${kpi('كل الصرف غير المطالب به', fmt(sum(purchases)) + ' ج.م', purchases.length + ' عملية')}
                ${kpi('داخل مطالبة الشهر القادم', fmt(sum(dueRows)) + ' ج.م', dueRows.length + ' عملية — موافقاتها منتهية')}
                ${kpi('مؤجّل للشهور التالية', fmt(sum(waitRows)) + ' ج.م', waitRows.length + ' عملية — موافقاتها سارية')}
            </div>
            <div class="hiu-card" style="padding:0"><div class="hiu-twrap" style="border:0">
            <table class="hiu-table">
                <thead><tr>
                    <th>المريض</th><th>الرقم القومي</th><th>رقم الموافقة</th><th>حالة الموافقة</th><th>الصنف</th>
                    <th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th><th>تاريخ الخدمة</th>
                </tr></thead>
                <tbody>
                    ${purchases.map(p => `
                        <tr>
                            <td>${esc(p.patient?.name || 'غير معروف')}</td>
                            <td class="hiu-num">${esc(p.patient?.national_id || '-')}</td>
                            <td class="hiu-num">${esc(p.approvals?.approval_number || '-')}</td>
                            <td>${due(p) ? '<span class="hiu-badge bad">منتهية — تُطالَب</span>' : '<span class="hiu-badge ok">سارية — مؤجلة</span>'}</td>
                            <td>${esc(p.custom_item_name || p.service_items_backup?.item_name || '-')}${p.custom_item_name ? ' <span class="hiu-badge warn">صنف آخر</span>' : ''}${p.stay_from && p.stay_to ? ` <span class="hiu-sub">(${esc(p.stay_from)} ← ${esc(p.stay_to)})</span>` : ''}</td>
                            <td class="hiu-num">${esc(p.quantity)}${p.stay_from ? ' يوم' : ''}</td>
                            <td class="hiu-num">${fmt(p.unit_price)}${p.stay_from ? ' / يوم' : ''}</td>
                            <td class="hiu-num">${fmt(val(p))} ج.م</td>
                            <td class="hiu-num">${esc(window.HIUI ? window.HIUI.fmtDate(p.service_date) : (p.service_date || '-'))}</td>
                        </tr>`).join('')}
                </tbody>
            </table></div></div>
        `;
    }

    // ── Claims report ─────────────────────────────────────────────────────
    async function _reportClaims(dateFrom, dateTo, status, patientNameFilter, container, seq) {
        let url = `${SUPABASE_URL}/rest/v1/financial_claims?select=*&order=generated_at.desc,id.desc`;
        if (dateFrom) url += `&generated_at=gte.${encodeURIComponent(dateFrom)}`;
        // generated_at is a timestamp: "<= 2026-03-31" would drop everything generated on the 31st
        if (dateTo)   url += `&generated_at=lt.${encodeURIComponent(nextDayISO(dateTo))}`;
        if (status !== 'all') url += `&status=eq.${encodeURIComponent(status)}`;

        const claims = await getAll(url);
        if (seq !== _reportSeq) return;

        if (claims.length === 0) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty">لا توجد بيانات</div></div>';
            return;
        }

        const claimIds = claims.map(c => c.id);
        const caByClaimId = {};
        (await fetchIn('claim_approvals', 'claim_id', claimIds,
            'claim_id,approvals(approval_number,patients(name,national_id))')).forEach(ca => {
            (caByClaimId[ca.claim_id] = caByClaimId[ca.claim_id] || []).push(ca);
        });

        // names of the users who generated the claims — cosmetic: if this lookup fails the claims are still listed
        const userNameMap = {};
        try {
            const userIds = [...new Set(claims.map(c => c.generated_by).filter(Boolean))];
            (await fetchIn('profiles', 'id', userIds, 'id,full_name')).forEach(u => { userNameMap[u.id] = u.full_name; });
        } catch (e) { console.warn('claims report: user names not loaded', e?.message); }
        if (seq !== _reportSeq) return;

        // which claims have a frozen print copy — cosmetic (flag only, the payload is not downloaded): if it fails every claim is simply shown as «no copy»
        const snapIds = new Set();
        try { (await fetchIn('hi_claim_snapshots', 'claim_id', claimIds, 'claim_id')).forEach(x => snapIds.add(String(x.claim_id))); }
        catch (e) { console.warn('claims report: snapshot flags not loaded', e?.message); }
        if (seq !== _reportSeq) return;

        const enriched = claims.map(claim => ({
            ...claim,
            claim_approvals: caByClaimId[claim.id] || [],
            generated_by_name: userNameMap[claim.generated_by] || 'غير معروف',
            has_snapshot: snapIds.has(String(claim.id))
        }));

        displayClaimsReport(enriched, patientNameFilter, container);
    }

    function displayClaimsReport(claims, patientNameFilter, container) {
        let filtered = claims;
        if (patientNameFilter) {
            const lc = patientNameFilter.toLowerCase();
            filtered = claims.filter(claim =>
                (claim.claim_approvals || []).some(ca =>
                    (ca.approvals?.patients?.name || '').toLowerCase().includes(lc)
                )
            );
        }

        if (!filtered.length) {
            container.innerHTML = '<div class="hiu-card"><div class="hiu-empty">لا توجد بيانات</div></div>';
            return;
        }

        const statusLabel = { claimed: 'قيد الانتظار', closed: 'مغلقة - معتمدة', rejected: 'مرفوضة', modified: 'معدّلة (مرتجع)' };
        const statusTone = { claimed: 'warn', closed: 'ok', rejected: 'bad', modified: 'info' };
        const mayClose = canCloseClaims();
        const mayVoid = canVoidClaims();
        const fd = d => (window.HIUI && d ? window.HIUI.fmtDate(String(d).slice(0, 10)) : (d ? new Date(d).toLocaleDateString('en-GB') : '-'));   // DD/MM/YYYY, same as the printed claim

        const totalClaimsValue = filtered.reduce((sum, c) => sum + num(c.total_value), 0);
        const totalNet = filtered.reduce((sum, c) => sum + num(c.net_total != null ? c.net_total : c.total_value), 0);

        container.innerHTML = `
            ${mayVoid && filtered.some(c => c.status === 'claimed') ? '<div class="hiu-notice warn">لإزالة مطالبة تجريبية: اضغط <b>إلغاء المطالبة</b> على صفّها (للمطالبات «قيد الانتظار» فقط) — تعود كل فواتيرها إلى «غير مطالب بها».</div>' : ''}
            <div class="hiu-kpis">
                <div class="hiu-kpi"><div class="l">عدد المطالبات</div><div class="v">${filtered.length}</div></div>
                <div class="hiu-kpi"><div class="l">القيمة الإجمالية</div><div class="v">${fmt(totalClaimsValue)} ج.م</div></div>
                <div class="hiu-kpi"><div class="l">الصافي بعد الخصم</div><div class="v">${fmt(totalNet)} ج.م</div></div>
            </div>
            <div class="hiu-card" style="padding:0"><div class="hiu-twrap" style="border:0">
            <table class="hiu-table">
                <thead><tr>
                    <th>رقم المطالبة</th><th>تاريخ الإنشاء</th><th>عدد الموافقات</th><th>القيمة الإجمالية</th>
                    <th>الصافي بعد الخصم</th><th>الحالة</th><th>تم بواسطة</th><th>إجراءات</th>
                </tr></thead>
                <tbody>
                    ${filtered.map(claim => `
                        <tr>
                            <td class="hiu-num"><b>${esc(claim.claim_number || claim.id)}</b>${claim.has_snapshot ? ' <span class="hiu-badge ok" title="محفوظ بها نسخة الطباعة الأولى — تُعاد طباعتها طبق الأصل">نسخة أصلية</span>' : ''}</td>
                            <td class="hiu-num">${esc(fd(claim.generated_at))}</td>
                            <td class="hiu-num">${(claim.claim_approvals || []).length}</td>
                            <td class="hiu-num">${fmt(claim.total_value)} ج.م</td>
                            <td class="hiu-num">${claim.net_total != null ? fmt(claim.net_total) + ' ج.م' : '-'}</td>
                            <td><span class="hiu-badge ${statusTone[claim.status] || 'mute'}">${esc(statusLabel[claim.status] || claim.status)}</span></td>
                            <td>${esc(claim.generated_by_name)}</td>
                            <td style="white-space:nowrap">
                                <button data-claim-id="${esc(claim.id)}" data-claim-number="${esc(claim.claim_number || claim.id)}" onclick="reprintClaim(this.dataset.claimId, this.dataset.claimNumber, 'options')" class="hiu-btn hiu-btn-sm" title="${claim.has_snapshot ? 'إعادة الطباعة طبق الأصل من النسخة المحفوظة — مع كل خيارات الطباعة (النوع، التقارير، التوقيع، الغطاء الرئيسي، الأغطية فقط، PDF / Excel)' : 'مطالبة بلا نسخة محفوظة — تُعاد من البيانات الحالية وقد تختلف عن الطباعة الأولى'}">🖨 إعادة طباعة / خيارات${claim.has_snapshot ? '' : ' <small>(من البيانات الحالية)</small>'}</button>
                                <button data-claim-id="${esc(claim.id)}" data-claim-number="${esc(claim.claim_number || claim.id)}" onclick="reprintClaim(this.dataset.claimId, this.dataset.claimNumber, 'pdf-covers')" class="hiu-btn hiu-btn-sm" title="إعادة طباعة أغطية المطالبة فقط (طباعة / PDF)">🖨 الأغطية PDF</button>
                                <button data-claim-id="${esc(claim.id)}" data-claim-number="${esc(claim.claim_number || claim.id)}" onclick="reprintClaim(this.dataset.claimId, this.dataset.claimNumber, 'xlsx')" class="hiu-btn hiu-btn-sm" title="تنزيل أغطية المطالبة كملف Excel">📊 الأغطية Excel</button>
                                ${claim.status === 'claimed' && mayClose
                                    ? `<button data-claim-id="${esc(claim.id)}" data-claim-number="${esc(claim.claim_number || claim.id)}" onclick="closeClaim(this.dataset.claimId, this.dataset.claimNumber)" class="hiu-btn hiu-btn-ok hiu-btn-sm">إغلاق</button>`
                                    : ''}
                                ${claim.status === 'claimed' && mayVoid
                                    ? ` <button data-claim-id="${esc(claim.id)}" data-claim-number="${esc(claim.claim_number || claim.id)}" onclick="voidClaim(this.dataset.claimId, this.dataset.claimNumber)" class="hiu-btn hiu-btn-danger hiu-btn-sm" title="إلغاء المطالبة وإرجاع فواتيرها إلى «غير مطالب بها»">إلغاء المطالبة</button>`
                                    : ''}
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table></div></div>
        `;
    }

    // v6: owner / admin only — undo a claim that is still 'claimed' (e.g. a test claim) so its bills go back to "not claimed".
    // Same sequence as the claims module's rollbackClaim, but every step is checked and the claim row is only deleted if it is still 'claimed'.
    const OWNER_USER_ID = '9b8fa9a6-0567-4a93-8e21-d0f8bc098394';
    function canVoidClaims() {
        try {
            if (window.AccessControl && typeof window.AccessControl.isOwner === 'function' && window.AccessControl.isOwner()) return true;
        } catch (_) {}
        const uid = (U && U.userId ? U.userId() : null) || window.currentUser?.user?.id || window.currentUser?.id;
        if (uid === OWNER_USER_ID) return true;
        let role = window.currentUserRole; try { role = role || localStorage.getItem('_cachedUserRole'); } catch (_) {}
        return role === 'admin';
    }
    // v7: a Postgres statement timeout (57014) / gateway timeout means the atomic RPC was rolled back — safe to retry step by step
    function isTimeoutErr(e) {
        const st = e?.response?.status;
        const code = e?.response?.data?.code;
        const msg = String(e?.response?.data?.message || e?.message || '');
        return code === '57014' || st === 504 || st === 408 || /statement timeout|timeout/i.test(msg);
    }
    // v7: release the claim's purchases in small batches (by id) instead of ONE big PATCH on claim_id, so no single statement can time out.
    // Idempotent: a retry just picks up whatever is still attached to the claim.
    async function releasePurchasesInChunks(id, chunkSize = 50) {
        let released = 0;
        for (let guard = 0; guard < 500; guard++) {
            const r = await axios.get(`${SUPABASE_URL}/rest/v1/purchases?select=id&claim_id=eq.${id}&limit=${chunkSize}`, { headers: getHeaders() });
            const ids = (r.data || []).map(x => x.id).filter(x => x != null);
            if (!ids.length) return released;
            await axios.patch(`${SUPABASE_URL}/rest/v1/purchases?id=in.(${ids.map(encodeURIComponent).join(',')})`,
                { claim_id: null, claim_status: 'not_claimed' },
                { headers: { ...getHeaders(), Prefer: 'return=minimal' } });
            released += ids.length;
        }
        throw new Error('تعذر إرجاع كل الفواتير (عدد كبير) — أعد المحاولة');
    }
    // v7: delete child rows of a claim in batches (by id) — falls back to a single delete if the table has no id column
    async function deleteChildrenInChunks(table, id, chunkSize = 100) {
        for (let guard = 0; guard < 500; guard++) {
            let r;
            try { r = await axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=id&claim_id=eq.${id}&limit=${chunkSize}`, { headers: getHeaders() }); }
            catch (e) {
                if (e?.response?.status === 400) { // no "id" column — one plain delete
                    await axios.delete(`${SUPABASE_URL}/rest/v1/${table}?claim_id=eq.${id}`, { headers: { ...getHeaders(), Prefer: 'return=minimal' } });
                    return;
                }
                throw e;
            }
            const ids = (r.data || []).map(x => x.id).filter(x => x != null);
            if (!ids.length) return;
            await axios.delete(`${SUPABASE_URL}/rest/v1/${table}?id=in.(${ids.map(encodeURIComponent).join(',')})`, { headers: { ...getHeaders(), Prefer: 'return=minimal' } });
        }
    }
    async function voidClaim(claimId, claimNumber) {
        if (!canVoidClaims()) { window.showToast('إلغاء المطالبة متاح للمالك / المدير فقط', 'error'); return; }
        const typed = prompt(`سيتم إلغاء المطالبة ${claimNumber} وإرجاع كل فواتيرها إلى «غير مطالب بها» وحذف الفواتير النهائية الخاصة بها.\nللتأكيد اكتب رقم المطالبة كما هو:`);
        if (typed === null) return;
        if (String(typed).trim() !== String(claimNumber).trim()) { window.showToast('رقم المطالبة غير مطابق — لم يتم أي إجراء', 'error'); return; }
        const id = encodeURIComponent(claimId);
        const h = { ...getHeaders(), Prefer: 'return=representation' };
        try {
            // preferred: ONE atomic call (hi_workflow_v6.sql) — everything is undone or nothing is
            try {
                const rr = await axios.post(`${SUPABASE_URL}/rest/v1/rpc/hi_void_claim`, { p_claim_id: /^\d+$/.test(String(claimId)) ? Number(claimId) : claimId },
                    { headers: { ...getHeaders(), 'Content-Type': 'application/json' } });
                if (rr.data && rr.data.ok) {
                    window.showToast(`تم إلغاء المطالبة ${claimNumber} — أُعيد ${rr.data.purchases_released ?? ''} صرف إلى «غير مطالب بها»`, 'success');
                    await generateClaimsReport();
                    return;
                }
            } catch (re) {
                if (re?.response?.status !== 404 && !isTimeoutErr(re)) throw re;   // a real refusal (not owner/admin, not 'claimed' …) — show it
                console.warn(isTimeoutErr(re) ? 'hi_void_claim timed out (rolled back) — using the batched fallback' : 'hi_void_claim not installed — using the step-by-step fallback');
                window.showToast('العملية تستغرق وقتاً أطول — جارٍ الإلغاء على دفعات…', 'info');
            }
            const cur = await axios.get(`${SUPABASE_URL}/rest/v1/financial_claims?select=id,status&id=eq.${id}`, { headers: getHeaders() });
            if (!cur.data || cur.data[0]?.status !== 'claimed') throw new Error('المطالبة لم تعد في حالة «قيد الانتظار» — لا يمكن إلغاؤها');
            const ca = await axios.get(`${SUPABASE_URL}/rest/v1/claim_approvals?select=approval_id&claim_id=eq.${id}`, { headers: getHeaders() });
            const approvalIds = (ca.data || []).map(r => r.approval_id).filter(x => x != null);
            await deleteChildrenInChunks('final_invoices', id);
            await releasePurchasesInChunks(id);
            await deleteChildrenInChunks('claim_approvals', id);
            const del = await axios.delete(`${SUPABASE_URL}/rest/v1/financial_claims?id=eq.${id}&status=eq.claimed`, { headers: h });
            if ((del.data || []).length !== 1) throw new Error('تعذر حذف سجل المطالبة (قد تمنع صلاحيات قاعدة البيانات ذلك) — الفواتير أُعيدت لكن السجل باقٍ');
            // approvals the claim had marked as sent_to_insurance go back to expired / active by their expiry date
            if (approvalIds.length) {
                const today = U && U.localISODate ? U.localISODate() : new Date().toISOString().slice(0, 10);
                const aps = await fetchIn('approvals', 'id', approvalIds, 'id,expiry_date,status');
                for (const a of aps.filter(x => x.status === 'sent_to_insurance')) {
                    const back = a.expiry_date && a.expiry_date < today ? 'expired' : 'active';
                    try { await axios.patch(`${SUPABASE_URL}/rest/v1/approvals?id=eq.${a.id}`, { status: back }, { headers: { ...getHeaders(), Prefer: 'return=minimal' } }); } catch (e) { console.warn('approval status restore failed', a.id, e?.message); }
                }
            }
            window.showToast(`تم إلغاء المطالبة ${claimNumber} — الفواتير عادت إلى «غير مطالب بها»`, 'success');
            await generateClaimsReport();
        } catch (e) {
            console.error('voidClaim', e);
            window.showToast('تعذر إلغاء المطالبة: ' + esc(errMsg(e)), 'error');
            try { await generateClaimsReport(); } catch (_) {}
        }
    }

    async function closeClaim(claimId, claimNumber) {
        if (_closing) return;
        if (!canCloseClaims()) {
            window.showToast('غير مصرح لك بإغلاق المطالبات', 'error');
            return;
        }
        if (!confirm(`تأكيد إغلاق المطالبة ${claimNumber} بعد اعتمادها من التأمين؟`)) return;

        _closing = true;
        const headers = { ...getHeaders(), Prefer: 'return=representation' };
        const id = encodeURIComponent(claimId);

        try {
            // Only a claim that is STILL 'claimed' can be closed (stops double-close / closing a rejected claim)
            const r = await axios.patch(
                `${SUPABASE_URL}/rest/v1/financial_claims?id=eq.${id}&status=eq.claimed`,
                { status: 'closed', closed_at: new Date().toISOString(), closed_by: (U && U.userId ? U.userId() : window.currentUser?.user?.id) || null },
                { headers }
            );
            if (!(r.data || []).length) {
                window.showToast('تغيّرت حالة المطالبة. أعد تحميل التقرير.', 'error');
                return;
            }

            try {
                await axios.patch(
                    `${SUPABASE_URL}/rest/v1/purchases?claim_id=eq.${id}`,
                    { claim_status: 'closed' },
                    { headers: { ...getHeaders(), Prefer: 'return=minimal' } }
                );
            } catch (e2) {
                // keep claim and purchases consistent: put the claim back to 'claimed'
                try {
                    await axios.patch(`${SUPABASE_URL}/rest/v1/financial_claims?id=eq.${id}`,
                        { status: 'claimed', closed_at: null, closed_by: null },
                        { headers: { ...getHeaders(), Prefer: 'return=minimal' } });
                } catch (e3) { console.error('close rollback failed', e3); }
                throw e2;
            }

            window.showToast(`تم إغلاق المطالبة ${esc(claimNumber)} بنجاح`, 'success');
            generateClaimsReport();
        } catch(e) {
            console.error('Close claim error:', e);
            window.showToast('خطأ في إغلاق المطالبة: ' + esc(errMsg(e)), 'error');
        } finally {
            _closing = false;
        }
    }

    // v8 — reprint a claim exactly as it was first printed. The printing code lives in hi-claims.js (same builders as the first print), which reads the frozen copy.
    let _reprinting = false;
    // mode: 'options' = the full options window (type / report / signatures / main cover / covers only · PDF or Excel) · undefined = the full claim in the print center · 'pdf-covers' = covers only (print / PDF) · 'xlsx' = covers as an Excel file
    async function reprintClaim(id, claimNumber, mode) {
        if (_reprinting) return;
        if (typeof window.reprintClaimSnapshot !== 'function') {
            window.showToast('وحدة «المطالبات المالية» لم تُحمَّل بعد — افتح صفحة المطالبات المالية مرة واحدة ثم أعد المحاولة', 'error');
            return;
        }
        _reprinting = true;
        try {
            await window.reprintClaimSnapshot(id, claimNumber, {
                canFreeze: canVoidClaims(),
                ...(mode === 'xlsx' ? { format: 'xlsx' } : {}),
                ...(mode === 'options' ? { askOptions: true } : {}),
                ...(mode === 'pdf-covers' ? { coversOnly: true } : {})
            });
        }
        finally { _reprinting = false; }
    }

    function init() {
        console.log('📊 Initializing Claims Reports Module...');

        try {
            createReportsSection();

            // Default to the current month using LOCAL dates (toISOString() is UTC and shifts the day)
            const now = new Date();
            const firstDay = localISO(new Date(now.getFullYear(), now.getMonth(), 1));
            const lastDay = localISO(new Date(now.getFullYear(), now.getMonth() + 1, 0));

            const startDateInput = document.getElementById('reportClaimDateFrom');
            const endDateInput = document.getElementById('reportClaimDateTo');
            if (startDateInput) startDateInput.value = firstDay;
            if (endDateInput) endDateInput.value = lastDay;

            window.generateClaimsReport = generateClaimsReport;
            window.closeClaim = closeClaim;
            window.voidClaim = voidClaim;
            window.reprintClaim = reprintClaim;

            console.log('✅ Claims Reports Module ready');
            window.claimsReportsReady = true;

        } catch(e) {
            console.error('❌ Claims Reports Module failed:', e);
            window.claimsReportsReady = false;
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();