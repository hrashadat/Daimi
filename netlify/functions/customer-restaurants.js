const { getSupabaseConfig, sbFetch } = require('../lib/supabase');
const { secureHandler } = require('../lib/security');
const { isValidUuid, encodeQueryValue } = require('../lib/request');
const { normalizeCard } = require('../lib/loyalty');

exports.handler = secureHandler('customer-restaurants', { methods: ['GET'], limit: 60, windowSeconds: 60 }, async event => {
  const customerId = String(event.queryStringParameters?.customerId || '').trim();
  if (!isValidUuid(customerId)) return { statusCode: 400, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Hesab məlumatı yanlışdır.' }) };
  try {
    const { url, key } = getSupabaseConfig();
    const profiles = await sbFetch(url, key, `customers?id=eq.${encodeQueryValue(customerId)}&select=id,phone,first_name,last_name&limit=1`);
    const profile = profiles?.[0];
    if (!profile?.phone) return { statusCode: 404, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Hesab tapılmadı.' }) };
    const [linked, customerCards] = await Promise.all([
      sbFetch(url, key, `customers?phone=eq.${encodeQueryValue(profile.phone)}&select=id,restaurant_id`),
      sbFetch(url, key, `loyalty_cards?visitor_token=eq.${encodeQueryValue(customerId)}&select=restaurant_id`)
    ]);
    const ids = [...new Set([
      ...(linked || []).map(row => row.restaurant_id),
      ...(customerCards || []).map(row => row.restaurant_id)
    ].filter(Boolean))];
    const registeredRestaurants = ids.length
      ? await sbFetch(url, key, `restaurants?id=in.(${ids.map(encodeQueryValue).join(',')})&select=id,slug`)
      : [];
    const result = [];
    for (const id of ids) {
      const [restaurants, cards] = await Promise.all([
        sbFetch(url, key, `restaurants?id=eq.${encodeQueryValue(id)}&is_active=eq.true&is_paid=eq.true&payment_status=eq.active&select=id,slug,name,address,lat,lng,about,stamp_goal,stamp_card_theme,reward_text,bonus_description,bonus_mode,bonus_mode_text,bonus_fixed_amount,bonus_percent,phone,instagram`),
        sbFetch(url, key, `loyalty_cards?restaurant_id=eq.${encodeQueryValue(id)}&visitor_token=eq.${encodeQueryValue(customerId)}&select=id,stamps_count,reward_unlocked,last_stamped_at,total_spent,bonus_balance,bonus_carryover`)
      ]);
      if (restaurants?.[0]) result.push({ restaurant: restaurants[0], card: normalizeCard(restaurants[0], cards?.[0] || {}) });
    }
    return { statusCode: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify({ restaurants: result, registered_slugs: (registeredRestaurants || []).map(row => row.slug).filter(Boolean) }) };
  } catch (error) {
    console.error('customer-restaurants error:', error.code || error.message);
    return { statusCode: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Restoran kartlarını yükləmək mümkün olmadı.' }) };
  }
});
