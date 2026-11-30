const webPush = require('web-push');
const { constantTimeEqual, isBoundedString, isValidRestaurantSlug, parseJsonObject } = require('../lib/request');
const { getSupabaseConfig, sbFetch } = require('../lib/supabase');
const { secureHandler } = require('../lib/security');
const { getVapidConfig } = require('../lib/push');

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: JSON.stringify(payload)
  };
}

async function loadSubscriptions(url, key, restaurantId) {
  const pageSize = 500;
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await sbFetch(url, key,
      `push_subscriptions?restaurant_id=eq.${encodeURIComponent(restaurantId)}&select=id,subscription&order=created_at.asc&limit=${pageSize}&offset=${offset}`);
    rows.push(...(page || []));
    if (!page || page.length < pageSize) return rows;
  }
}

exports.handler = secureHandler('broadcast-push', {
  limit: 10,
  windowSeconds: 300,
  maxBodyBytes: 8192,
  preserveServerErrorResponse: true
}, async event => {
  const body = parseJsonObject(event.body);
  if (!body) return jsonResponse(400, { error: 'Sorğu məlumatı etibarsızdır.' });

  const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
  const accessValue = body.accessCode ?? body.adminCode ?? body.admin_code;
  const accessCode = typeof accessValue === 'string' ? accessValue.trim() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!isValidRestaurantSlug(slug) || !accessCode || !isBoundedString(accessCode, 256) ||
      !title || title.length > 120 || !message || message.length > 500) {
    return jsonResponse(400, { error: 'Restoran, admin kodu, 120 simvoldan qısa başlıq və 500 simvoldan qısa mesaj tələb olunur.' });
  }

  const vapid = getVapidConfig();
  if (!vapid) return jsonResponse(503, { error: 'Push göndərmək üçün VAPID açarları Netlify mühitində qurulmayıb.', code: 'PUSH_NOT_CONFIGURED' });

  try {
    const { url, key } = getSupabaseConfig();
    const restaurants = await sbFetch(url, key,
      `restaurants?slug=eq.${encodeURIComponent(slug)}&is_active=eq.true&select=id,slug,admin_code&limit=1`);
    const restaurant = restaurants?.[0];
    if (!restaurant || !String(restaurant.admin_code || '').trim() ||
        !constantTimeEqual(String(restaurant.admin_code).trim(), accessCode)) {
      return jsonResponse(401, { error: 'Admin kodu yanlışdır.' });
    }

    const subscriptions = await loadSubscriptions(url, key, restaurant.id);
    if (!subscriptions.length) return jsonResponse(200, { ok: true, total: 0, sent: 0, failed: 0, removed: 0 });

    webPush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
    const payload = JSON.stringify({
      title,
      body: message,
      url: `./index.html?slug=${encodeURIComponent(restaurant.slug)}`,
      tag: `daimi-${restaurant.slug}`
    });
    let sent = 0;
    let failed = 0;
    const expiredIds = [];

    for (let offset = 0; offset < subscriptions.length; offset += 25) {
      const batch = subscriptions.slice(offset, offset + 25);
      const results = await Promise.all(batch.map(async row => {
        try {
          await webPush.sendNotification(row.subscription, payload, { TTL: 86400, urgency: 'normal' });
          return { id: row.id, ok: true };
        } catch (error) {
          return { id: row.id, ok: false, statusCode: Number(error.statusCode) || 0 };
        }
      }));
      for (const result of results) {
        if (result.ok) sent += 1;
        else {
          failed += 1;
          if (result.statusCode === 404 || result.statusCode === 410) expiredIds.push(result.id);
        }
      }
    }

    if (expiredIds.length) {
      try {
        await sbFetch(url, key,
          `push_subscriptions?id=in.(${expiredIds.join(',')})&restaurant_id=eq.${encodeURIComponent(restaurant.id)}`,
          { method: 'DELETE' });
      } catch (error) {
        console.warn('Expired push subscriptions could not be removed:', error.code || error.message);
      }
    }

    return jsonResponse(200, {
      ok: true,
      total: subscriptions.length,
      sent,
      failed,
      removed: expiredIds.length
    });
  } catch (error) {
    console.error('broadcast-push error:', error);
    const missingTable = error.code === '42P01' || error.code === 'PGRST205';
    return jsonResponse(missingTable ? 503 : 500, {
      error: missingTable
        ? 'Push abunəlikləri üçün 20261201090000_add_push_subscriptions.sql migration-ını Supabase-də tətbiq edin.'
        : 'Push bildirişini göndərmək mümkün olmadı.',
      code: missingTable ? 'PUSH_SCHEMA_MISSING' : 'SERVER_ERROR'
    });
  }
});
