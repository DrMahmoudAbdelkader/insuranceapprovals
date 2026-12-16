/** pipeline-health.js — watchdog for the SF receipts sync and the nightly matcher (read-only, one RPC: ph_overview). */
(function (global) {
    'use strict';
    const URL_ = 'https://mafonoitqwwztotgigjg.supabase.co/rest/v1/rpc/ph_overview';
    const SECTION_ID = 'pipelineHealthSection', MODULE_ID = 'pipelinehealth', TITLE = 'مراقبة سلامة التشغيل';
    // same limits as sf_sync_audit.py (health job)
    const MAX_AGE_H = 30, MAX_RECEIPTS = 25, MAX_MISSING = 5, PERSIST = 3;
    const SITES = { new: 'الموقع الجديد (102233)', old: 'الموقع القديم (101813)' };
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const hours = (ts, now) => (new Date(now) - new Date(ts)) / 36e5;
    const when = ts => ts ? new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }) : '—';

    /** unexplained {missing, mismatched} and explained count of one run; gap is null when cards were not stored */
    function gap(run) {
        const c = run.cards; if (!c || typeof c !== 'object') return { g: null, explained: 0 };
        let missing = 0, mismatched = 0;
        Object.entries(c).forEach(([k, v]) => {
            if (k.startsWith('_') || !v || typeof v !== 'object') return;
            missing += (+v.missing || 0) - (+v.explained_missing || 0);
            mismatched += (+v.mismatched || 0) - (+v.explained_mismatched || 0);
        });
        return { g: { missing, mismatched }, explained: +(c._explained && c._explained.receipts) || 0 };
    }
    /** runs of one site, newest first -> { level: 'ok'|'warn'|'bad', notes: [] } */
    function judge(runs, now) {
        const notes = []; let level = 'ok';
        const add = (l, t) => { notes.push(t); if (l === 'bad' || level === 'ok') level = l; };
        const r = runs[0];
        if (!r) { add('bad', 'لا يوجد أي تشغيل مسجل'); return { level, notes }; }
        const age = hours(r.run_at, now);
        if (age > MAX_AGE_H) add('bad', `آخر تشغيل منذ ${Math.round(age)} ساعة — راجع جدولة GitHub (قد تكون متوقفة)`);
        if (r.status === 'failed') add('bad', 'آخر تشغيل فشل: ' + (r.error || ''));
        const { g, explained } = gap(r);
        if (r.verified === false) {
            const persistent = runs.length >= PERSIST && runs.slice(0, PERSIST).every(x => x.verified === false);
            const small = g && g.missing <= MAX_MISSING && g.missing + g.mismatched <= MAX_RECEIPTS && !persistent;
            add(small ? 'warn' : 'bad', 'اللوحة ≠ السجل' + (g ? `: ${g.missing} مفقودة، ${g.mismatched} مختلفة` : '') + (persistent ? ` (لـ ${PERSIST} مرات متتالية)` : ''));
        }
        if (explained) add('warn', `${explained} فاتورة مختلفة لأسباب من جهة SMC (التفاصيل في وحدة سلامة البيانات)`);
        return { level, notes };
    }
    function judgeMatcher(runs, now) {
        const last = runs.find(x => x.finished_at), done = runs.find(x => x.status === 'done');
        if (!done) return { level: 'bad', notes: ['لا يوجد تشغيل ناجح ضمن آخر 10 مرات'] };
        const notes = []; let level = 'ok';
        if (last && last.status === 'error') { level = 'bad'; notes.push('آخر مطابقة فشلت: ' + (last.error || '')); }
        const age = hours(done.finished_at, now);
        if (age > MAX_AGE_H) { level = 'bad'; notes.push(`آخر مطابقة ناجحة منذ ${Math.round(age)} ساعة`); }
        return { level, notes };
    }

    const LOOK = { ok: ['bg-emerald-50 border-emerald-500', '✔ سليم'], warn: ['bg-amber-50 border-amber-500', '⚠ تنبيه'], bad: ['bg-rose-50 border-rose-600', '✘ يحتاج تدخل'] };
    function card(title, j, extra) {
        const [cls, label] = LOOK[j.level];
        return `<div class="rounded-xl border-r-4 p-4 ${cls}"><div class="font-bold text-gray-800">${esc(title)} — ${label}</div>
          <div class="text-sm text-gray-600">${esc(extra)}</div>${j.notes.map(n => `<div class="text-sm mt-1">${esc(n)}</div>`).join('')}</div>`;
    }
    function table(runs) {
        const rows = runs.map(r => {
            const { g, explained } = gap(r);
            return `<tr class="border-t"><td class="p-2" dir="ltr">${esc(when(r.run_at))}</td><td class="p-2">${r.status === 'failed' ? '✘' : '✔'}</td>
              <td class="p-2">${r.verified == null ? '—' : r.verified ? '✔' : '✘'}</td><td class="p-2">${g ? g.missing + g.mismatched : '—'}</td><td class="p-2">${explained}</td>
              <td class="p-2">${esc(r.verify_diff == null ? '—' : r.verify_diff)}</td><td class="p-2">${r.duration_s == null ? '—' : Math.round(r.duration_s / 60)}</td></tr>`;
        }).join('');
        return `<div class="overflow-x-auto"><table class="w-full text-sm text-right"><thead><tr class="bg-gray-100">${['وقت التشغيل', 'اكتمل', 'مطابق', 'غير مفسَّر', 'مفسَّر (SMC)', 'فرق القيمة', 'دقائق (الإنهاء)'].map(h => `<th class="p-2">${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    function render(d) {
        const blocks = Object.entries(SITES).map(([k, name]) => {
            const runs = (d.sync || []).filter(r => r.site === k), ok = runs.find(r => r.status !== 'failed' && r.verified === true);
            return `<div class="bg-white rounded-xl shadow p-4 space-y-3">${card(name, judge(runs, d.now), `آخر تشغيل: ${when(runs[0] && runs[0].run_at)} · آخر مطابقة كاملة: ${when(ok && ok.run_at)}`)}${table(runs)}</div>`;
        }).join('');
        const m = d.matcher || [], done = m.find(x => x.status === 'done');
        return blocks + card('مطابقة الخدمات المعلقة الليلية', judgeMatcher(m, d.now), 'آخر نجاح: ' + when(done && done.finished_at));
    }

    async function load(sec) {
        const body = sec.querySelector('#phBody'); body.textContent = 'جارٍ التحميل…';
        try {
            const r = await global.axios.post(URL_, {}, { headers: global.getHeaders ? global.getHeaders() : {} });
            body.innerHTML = render(r.data);
        } catch (e) {
            body.textContent = 'تعذّر التحميل: ' + ((e.response && e.response.data && e.response.data.message) || e.message);
        }
    }
    function open() {
        const d = global.document; let sec = d.getElementById(SECTION_ID);
        if (!sec) {
            sec = d.createElement('div'); sec.id = SECTION_ID; sec.className = 'section hidden';
            (d.querySelector('.flex-1.p-6.bg-gray-50.min-h-screen') || d.querySelector('main') || d.body).appendChild(sec);
        }
        const AC = global.AccessControl;
        if (!AC) { sec.textContent = 'تعذّر التحقق من الصلاحيات.'; return; }   // fail closed
        if (!AC.guard(SECTION_ID, MODULE_ID, TITLE)) return;
        if (!sec.querySelector('#phBody')) {
            sec.innerHTML = `<div dir="rtl" class="space-y-4"><div class="bg-white rounded-xl shadow p-4 flex items-center justify-between"><h2 class="text-xl font-bold">${TITLE}</h2><button id="phRefresh" class="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-sm">تحديث</button></div><div id="phBody" class="space-y-4"></div></div>`;
            sec.querySelector('#phRefresh').onclick = () => load(sec);
        }
        sec.classList.remove('hidden'); load(sec);
    }
    global.PipelineHealth = { judge, judgeMatcher, gap, render };
    global.loadPipelineHealth = open;
    global.pipelineHealthReady = true;
})(typeof window !== 'undefined' ? window : globalThis);
