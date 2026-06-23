/**
 * APP CACHE — Eliminates 70%+ of redundant Supabase API calls
 *
 * ROOT CAUSE of duplicates found in HAR:
 *   - revenue_entries  → fetched 24× (6,810ms wasted)
 *   - service_items    → fetched 16× (5,519ms wasted)
 *   - financial_categories → fetched 8× (1,663ms wasted)
 *   - departments      → fetched 6× (1,566ms wasted)
 *   - profiles         → fetched 6× (2,240ms wasted)
 *
 * HOW IT WORKS:
 *   When module A calls AppCache.get('departments'), it fetches from Supabase 
 *   and stores the result. When module B calls AppCache.get('departments') 
 *   0.1 seconds later, it gets the same result instantly from memory — 
 *   NO second network call is made.
 *
 *   If the same fetch is already IN-FLIGHT (parallel calls), subsequent callers
 *   wait for the first one to finish and share the result. No duplicate calls.
 *
 * HOW TO USE:
 *   1. Add this file to your /modules/ folder
 *   2. Load it FIRST in index.html (before all other modules)
 *   3. Call AppCache.init(supabase) after Supabase client is created
 *   4. Replace your existing fetch calls with AppCache.get('key') calls
 *
 * CACHE TTLs:
 *   - Reference data (departments, categories, service types): 60 minutes
 *   - Service items: 30 minutes
 *   - Revenue entries: 2 minutes (changes frequently)
 *   - User profile: 15 minutes
 */

const AppCache = (() => {
  let _supabase = null;
  const _cache = new Map();
  const _inflight = new Map();

  function init(supabaseClient) {
    _supabase = supabaseClient;
    console.log('[AppCache] Initialized');
  }

  function _isFresh(entry, ttlMs) {
    return entry && (Date.now() - entry.timestamp) < ttlMs;
  }

  async function _deduplicate(key, fetchFn) {
    if (_inflight.has(key)) {
      console.log(`[AppCache] Waiting for in-flight request: ${key}`);
      return _inflight.get(key);
    }

    const promise = fetchFn().finally(() => _inflight.delete(key));
    _inflight.set(key, promise);
    return promise;
  }

  async function _fetchAndCache(key, fetchFn, ttlMs) {
    const cached = _cache.get(key);
    if (_isFresh(cached, ttlMs)) {
      console.log(`[AppCache] HIT: ${key}`);
      return { data: cached.data, error: null };
    }

    return _deduplicate(key, async () => {
      console.log(`[AppCache] FETCH: ${key}`);
      const result = await fetchFn();
      if (!result.error) {
        _cache.set(key, { data: result.data, timestamp: Date.now() });
      }
      return result;
    });
  }

  function invalidate(key) {
    if (key) {
      _cache.delete(key);
    } else {
      _cache.clear();
      console.log('[AppCache] Cache cleared');
    }
  }

  // ────────────────────────────────────────────────────────────────
  // PRELOADED REFERENCE DATA
  // Call AppCache.preloadAll() once after login to warm up all caches
  // in parallel. Then all modules get instant responses.
  // ────────────────────────────────────────────────────────────────
  async function preloadAll() {
    console.log('[AppCache] Preloading all reference data in parallel...');
    const start = Date.now();

    await Promise.all([
      getDepartments(),
      getFinancialCategories(),
      getServiceTypes(),
      getServiceItems(),
      getPredefinedDescriptions(),
    ]);

    console.log(`[AppCache] Preload complete in ${Date.now() - start}ms`);
  }

  // ────────────────────────────────────────────────────────────────
  // INDIVIDUAL CACHED FETCHERS
  // Replace your existing fetches with these
  // ────────────────────────────────────────────────────────────────

  const TTL_60 = 60 * 60 * 1000; // 60 minutes
  const TTL_30 = 30 * 60 * 1000; // 30 minutes
  const TTL_15 = 15 * 60 * 1000; // 15 minutes
  const TTL_2  =  2 * 60 * 1000; //  2 minutes

  function getDepartments(activeOnly = true) {
    const key = `departments_${activeOnly}`;
    return _fetchAndCache(key, () => {
      let q = _supabase.from('departments').select('id,name_ar,name_en,parent_id').order('name_ar');
      if (activeOnly) q = q.eq('is_active', true);
      return q;
    }, TTL_60);
  }

  function getFinancialCategories(activeOnly = true) {
    const key = `financial_categories_${activeOnly}`;
    return _fetchAndCache(key, () => {
      let q = _supabase.from('financial_categories').select('id,category_name').order('category_name');
      if (activeOnly) q = q.eq('is_active', true);
      return q;
    }, TTL_60);
  }

  function getServiceTypes(activeOnly = true) {
    const key = `service_types_${activeOnly}`;
    return _fetchAndCache(key, () => {
      let q = _supabase.from('service_types').select('id,type_name').order('type_name');
      if (activeOnly) q = q.eq('is_active', true);
      return q;
    }, TTL_60);
  }

  function getServiceItems() {
    return _fetchAndCache('service_items', () => {
      return _supabase
        .from('service_items')
        .select('id,item_name,type_id,type_name,public_price,cost_percentage')
        .eq('is_active', true)
        .order('id');
    }, TTL_30);
  }

  function getPredefinedDescriptions() {
    return _fetchAndCache('predefined_descriptions', () => {
      return _supabase
        .from('predefined_descriptions')
        .select('*')
        .order('created_at');
    }, TTL_60);
  }

  async function getUserProfile(userId) {
    const key = `profile_${userId}`;
    return _fetchAndCache(key, () => {
      return _supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();
    }, TTL_15);
  }

  /**
   * Revenue entries — short cache (2 min) since they change often.
   * Pass the same filters you currently use; the cache key includes the filters.
   */
  function getRevenueEntries(filters = {}) {
    const key = `revenue_entries_${JSON.stringify(filters)}`;
    return _fetchAndCache(key, () => {
      let q = _supabase
        .from('revenue_entries')
        .select(`
          id, department_id, sub_department_id, total_value, 
          revenue_date, financial_category_id, patient_id,
          created_by, created_at, is_refunded, decree_number
        `)
        .order('revenue_date', { ascending: false });

      if (filters.department_id) q = q.eq('department_id', filters.department_id);
      if (filters.from_date)     q = q.gte('revenue_date', filters.from_date);
      if (filters.to_date)       q = q.lte('revenue_date', filters.to_date);
      if (filters.limit)         q = q.limit(filters.limit);
      if (filters.offset)        q = q.range(filters.offset, filters.offset + (filters.limit || 50) - 1);

      return q;
    }, TTL_2);
  }

  /**
   * Invalidate revenue cache after a new entry is submitted.
   * Call this in your revenue module after a successful INSERT.
   */
  function invalidateRevenueCache() {
    for (const key of _cache.keys()) {
      if (key.startsWith('revenue_entries')) _cache.delete(key);
    }
    console.log('[AppCache] Revenue cache invalidated after new entry');
  }

  /**
   * Pending decree orders + items in ONE joined query.
   * This replaces the 8 separate N+1 calls seen in the HAR.
   */
  async function getPendingDecreeOrdersWithItems() {
    return _fetchAndCache('pending_decree_orders_full', async () => {
      const { data: orders, error } = await _supabase
        .from('pending_decree_orders')
        .select(`
          *,
          patients(name, national_id),
          pending_decree_items(
            id, service_item_id, service_item_name,
            service_type_id, service_type_name,
            quantity, unit_price, total_value
          )
        `)
        .order('created_at', { ascending: false });

      return { data: orders, error };
    }, TTL_2);
  }

  // ────────────────────────────────────────────────────────────────
  // MIGRATION HELPER
  // Shows which calls are being saved on each page load (dev mode)
  // ────────────────────────────────────────────────────────────────
  function getStats() {
    const stats = [];
    for (const [key, entry] of _cache) {
      stats.push({
        key,
        age: Math.round((Date.now() - entry.timestamp) / 1000) + 's ago',
        size: JSON.stringify(entry.data).length + ' bytes'
      });
    }
    return stats;
  }

  return {
    init,
    preloadAll,
    invalidate,
    getDepartments,
    getFinancialCategories,
    getServiceTypes,
    getServiceItems,
    getPredefinedDescriptions,
    getUserProfile,
    getRevenueEntries,
    invalidateRevenueCache,
    getPendingDecreeOrdersWithItems,
    getStats,
  };
})();

if (typeof window !== 'undefined') {
  window.AppCache = AppCache;
}
