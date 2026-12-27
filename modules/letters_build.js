// Builds the one-sheet mail report from the SMC request registry. Usage: node letters_build.js out.xlsx
const ExcelJS = require('exceljs'), R = require('./decree-letter-report.js');
const BUCKET = s => s === 'قرار نهائى' || s === 'قرار نهائي' ? 'approved' : /خطاب اداري|خطاب ادارى|خطاب إدار/.test(s) ? 'admin_letter' : /ملغ|إلغا|الغا/.test(s) ? 'cancelled' : 'pending';
async function main() {
    const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env, rows = [];
    for (;;) {
        const r = await fetch(`${url}/rest/v1/decree_request_month_seed?select=*&order=id&limit=1000&offset=${rows.length}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
        if (!r.ok) throw new Error(await r.text());
        const part = await r.json(); rows.push(...part); if (part.length < 1000) break;
    }
    const since = new Date(Date.now() - (Number(process.env.LETTER_DAYS) || 30) * 864e5).toISOString().slice(0, 10), today = new Date().toISOString().slice(0, 10);
    const cases = R.build(rows.map(s => ({ ...s, submitted_at: s.request_date, tracking_bucket: s.status_bucket || BUCKET(s.last_known_status || ''),
        admin_letter_response_text: s.letter_text || '', admin_letter_committee_date: s.decision_date || '' })), d => d >= since);
    const wb = R.mailWorkbook(ExcelJS, cases, `${since} ← ${today}`);
    if (wb.worksheets[0].rowCount <= 3) throw new Error('no cases to report');
    await wb.xlsx.writeFile(process.argv[2]);
}
main().catch(e => { console.error(e.message); process.exit(1); });
