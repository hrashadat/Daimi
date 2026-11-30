const { isValidRestaurantSlug, parseJsonObject } = require('../lib/request');
const { getSupabaseConfig, sbFetch } = require('../lib/supabase');
const { secureHandler } = require('../lib/security');
const { normalizePushSubscription } = require('../lib/push');

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: JSON.stringify(payload)
  };
}

exports.handler = secureHandler('push-subscription', {
  limit: 30,
  windowSeconds: 60,
  maxBodyBytes: 16384,
  preserveServerErrorResponse: true
}, async event => {
  const body = parseJsonObject(event.body);
  if (!body) return jsonResponse(400, { error: 'Sorğu məlumatı etibarsızdır.' });
  const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
  const subscription = normalizePushSubscription(body.subscription);
  if (!isValidRestaurantSlug(slug) || !subscription) {
    return jsonResponse(400, { error: 'Restoran linki və etibarlı push abunəliyi tələb olunur.' });
  }

  try {
    const { url, key } = getSupabaseConfig();
    const restaurants = await sbFetch(url, key,
      `restaurants?slug=eq.${encodeURIComponent(slug)}&is_active=eq.true&select=id&limit=1`);
    const restaurant = restaurants?.[0];
    if (!restaurant) return jsonResponse(404, { error: 'Restoran tapılmadı.' });

    await sbFetch(url, key, 'push_subscriptions?on_conflict=restaurant_id%2Cendpoint', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{
        restaurant_id: restaurant.id,
        endpoint: subscription.endpoint,
        subscription,
        updated_at: new Date().toISOString()
      }])
    });
    return jsonResponse(200, { ok: true });
  } catch (error) {
    console.error('push-subscription error:', error);
    const missingTable = error.code === '42P01' || error.code === 'PGRST205';
    return jsonResponse(missingTable ? 503 : 500, {
      error: missingTable
        ? 'Push abunəlikləri üçün 20261201090000_add_push_subscriptions.sql migration-ını Supabase-də tətbiq edin.'
        : 'Push abunəliyini yadda saxlamaq mümkün olmadı.',
      code: missingTable ? 'PUSH_SCHEMA_MISSING' : 'SERVER_ERROR'
    });
  }
});
