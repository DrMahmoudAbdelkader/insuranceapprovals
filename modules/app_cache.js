/**
 * APP CACHE — removes redundant Supabase calls (reference data fetched 6-24x per page load).
 *
 * WHAT WAS WRONG: the original used `_supabase.from(...)` (supabase-js), but this app has NO
 * SDK — it talks to PostgREST through axios + window.getHeaders(). AppCache.init() was never
 * called, so every getter threw / returned nothing and nothing was ever cached.
 *
 * NOW: plain axios + getHeaders(), same public API and the same {data, error} return shape.
 *  - per-user cache keys (a second login on the same PC never sees the previous user's rows)
 *  - in-flight de-duplication (parallel callers share one request)
 *  - stale-if-error (a failed refresh serves the last good copy instead of nothing)
 *  - column fallback: HTTP 400 (unknown column) retries with the next, smaller select list
 *
 * TTLs: reference data 60 min, service items 30, profile 15, revenue/decrees 2.
 */

const AppCache = (() => {
  const SUPABASE_URL = 'https://mafonoitqwwztotgigjg.supabase.co';
  const _cache = new Map();
  const _inflight = new Map();

  const TTL_60 = 60 * 60 * 1000;
  const TTL_30 = 30 * 60 * 1000;
  const TTL_15 = 15 * 60 * 1000;
  const TTL_2  =  2 * 60 * 1000;

  function init() { /* kept for backward compatibility — no client object needed any more */
    console.log('[AppCache] Initialized');
  }

  function _uid() {
    try { return (window.RCM && window.RCM.userId && window.RCM.userId()) || 'anon'; } catch (_) { return 'anon'; }
  }
  const _k = key => `${_uid()}|${key}`;

  function _headers() { return window.getHeaders ? window.getHeaders() : {}; }

  /**
   * GET table with a list of select variants (richest first). Falls through on HTTP 400.
   * `query` is the already-encoded filter/order tail, e.g. "&is_active=eq.true&order=name_ar.asc".
   */
  async function _get(table, selects, query = '', single = false) {
    let lastErr = null;
    for (const sel of selects) {
      try {
        const headers = _headers();
        const res = await axios.get(`${SUPABASE_URL}/rest/v1/${table}?select=${sel}${query}`, { headers });
        const rows = res.data || [];
        return { data: single ? (rows[0] || null) : rows, error: null };
      } catch (e) {
        lastErr = e;
        if (e?.response?.status !== 400) break;   // only an unknown-column 400 is worth retrying
      }
    }
    console.warn(`[AppCache] ${table} failed`, lastErr?.message);
    return { data: null, error: lastErr };
  }

  async function _fetchAndCache(key, fetchFn, ttlMs) {
    const ck = _k(key);
    const cached = _cache.get(ck);
    if (cached && (Date.now() - cached.timestamp) < ttlMs) {
      return { data: cached.data, error: null };
    }
    if (_inflight.has(ck)) return _inflight.get(ck);

    const p = (async () => {
      const result = await fetchFn();
      if (!result.error && result.data !== null) {
        _cache.set(ck, { data: result.data, timestamp: Date.now() });
        return result;
      }
      if (cached) {                                   // stale-if-error
        console.warn(`[AppCache] serving stale copy of ${key}`);
        return { data: cached.data, error: null };
      }
      return result;
    })().finally(() => _inflight.delete(ck));

    _inflight.set(ck, p);
    return p;
  }

  // bare key -> drops every per-user entry whose key starts with it; no key -> everything
  function invalidate(key) {
    if (!key) { _cache.clear(); console.log('[AppCache] Cache cleared'); return; }
    for (const ck of [..._cache.keys()]) {
      const bare = ck.slice(ck.indexOf('|') + 1);
      if (bare.startsWith(key)) _cache.delete(ck);
    }
  }

  async function preloadAll() {
    const t0 = Date.now();
    await Promise.all([
      getDepartments(), getFinancialCategories(), getServiceTypes(),
      getServiceItems(), getPredefinedDescriptions(),
    ]);
    console.log(`[AppCache] Preload complete in ${Date.now() - t0}ms`);
  }

  // ── cached fetchers ────────────────────────────────────────────────────────
  const active = on => (on ? '&is_active=eq.true' : '');

  function getDepartments(activeOnly = true) {
    return _fetchAndCache(`departments_${activeOnly}`, () => _get(
      'departments',
      ['id,name_ar,name_en,parent_id,is_active', 'id,name_ar,name_en,parent_id', 'id,name_ar'],
      `${active(activeOnly)}&order=name_ar.asc`
    ), TTL_60);
  }

  function getFinancialCategories(activeOnly = true) {
    return _fetchAndCache(`financial_categories_${activeOnly}`, () => _get(
      'financial_categories', ['id,category_name,is_active', 'id,category_name'],
      `${active(activeOnly)}&order=category_name.asc`
    ), TTL_60);
  }

  function getServiceTypes(activeOnly = true) {
    return _fetchAndCache(`service_types_${activeOnly}`, () => _get(
      'service_types', ['id,type_name,is_active', 'id,type_name'],
      `${active(activeOnly)}&order=type_name.asc`
    ), TTL_60);
  }

  // > 1000 rows is plausible for service items: page it (PostgREST caps a response at 1000)
  function getServiceItems() {
    return _fetchAndCache('service_items', async () => {
      const selects = [
        'id,item_name,type_id,type_name,public_price,cost_percentage',
        'id,item_name,type_id,public_price,cost_percentage',
        'id,item_name,public_price',
      ];
      let lastErr = null;
      for (const sel of selects) {
        try {
          const q = `${SUPABASE_URL}/rest/v1/service_items?select=${sel}&is_active=eq.true&order=id.asc`;
          const rows = window.fetchAllPages
            ? await window.fetchAllPages(q, _headers())
            : (await axios.get(q, { headers: _headers() })).data;
          return { data: rows || [], error: null };
        } catch (e) {
          lastErr = e;
          if (e?.response?.status !== 400) break;
        }
      }
      return { data: null, error: lastErr };
    }, TTL_30);
  }

  function getPredefinedDescriptions() {
    return _fetchAndCache('predefined_descriptions', async () => {
      let r = await _get('predefined_descriptions', ['*'], '&order=created_at.asc');
      if (r.error) r = await _get('predefined_descriptions', ['*'], '');   // no created_at column
      return r;
    }, TTL_60);
  }

  async function getUserProfile(userId) {
    const id = encodeURIComponent(String(userId ?? ''));
    return _fetchAndCache(`profile_${userId}`, () => _get('profiles', ['*'], `&id=eq.${id}&limit=1`, true), TTL_15);
  }

  /** Revenue entries — 2 min cache; the key includes the filters. */
  function getRevenueEntries(filters = {}) {
    return _fetchAndCache(`revenue_entries_${JSON.stringify(filters)}`, async () => {
      let q = '';
      if (filters.department_id) q += `&department_id=eq.${encodeURIComponent(filters.department_id)}`;
      if (filters.from_date)     q += `&revenue_date=gte.${encodeURIComponent(filters.from_date)}`;
      if (filters.to_date)       q += `&revenue_date=lte.${encodeURIComponent(filters.to_date)}`;
      q += '&order=revenue_date.desc,id.desc';                 // id tie-break = stable paging
      if (filters.limit)  q += `&limit=${parseInt(filters.limit, 10)}`;
      if (filters.offset) q += `&offset=${parseInt(filters.offset, 10)}`;
      return _get('revenue_entries', [
        'id,department_id,sub_department_id,total_value,revenue_date,financial_category_id,patient_id,created_by,created_at,is_refunded,decree_number',
        'id,department_id,total_value,revenue_date,financial_category_id,patient_id,created_by,created_at,is_refunded',
      ], q);
    }, TTL_2);
  }

  function invalidateRevenueCache() { invalidate('revenue_entries'); }

  /** Pending decree orders + items in ONE joined query (replaces the N+1 calls). */
  function getPendingDecreeOrdersWithItems() {
    return _fetchAndCache('pending_decree_orders_full', () => _get(
      'pending_decree_orders',
      [
        '*,patients(name,national_id),pending_decree_items(id,service_item_id,service_item_name,service_type_id,service_type_name,quantity,unit_price,total_value)',
        '*,patients(name,national_id),pending_decree_items(*)',
        '*',
      ],
      '&order=created_at.desc'
    ), TTL_2);
  }

  function getStats() {
    const stats = [];
    for (const [key, entry] of _cache) {
      stats.push({
        key,
        age: Math.round((Date.now() - entry.timestamp) / 1000) + 's ago',
        size: JSON.stringify(entry.data).length + ' bytes',
      });
    }
    return stats;
  }

  return {
    init, preloadAll, invalidate,
    getDepartments, getFinancialCategories, getServiceTypes, getServiceItems,
    getPredefinedDescriptions, getUserProfile, getRevenueEntries,
    invalidateRevenueCache, getPendingDecreeOrdersWithItems, getStats,
  };
})();

if (typeof window !== 'undefined') {
  window.AppCache = AppCache;
}