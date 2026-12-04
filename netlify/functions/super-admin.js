const { randomBytes } = require('crypto');
const { getSupabaseConfig, sbFetch } = require('../lib/supabase');
const { secureHandler } = require('../lib/security');
const { parseJsonObject, isValidRestaurantSlug, constantTimeEqual, isWeakPin } = require('../lib/request');

const response = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
const safe = row => { const { admin_code, pin_code, ...visible } = row; return visible; };

exports.handler = secureHandler('super-admin', { limit: 20, windowSeconds: 60, maxBodyBytes: 8192, preserveServerErrorResponse: true }, async event => {
  const body = parseJsonObject(event.body);
  const expected = String(process.env.SUPER_ADMIN_CODE || '');
  if (!body || !expected || typeof body.code !== 'string' || !constantTimeEqual(body.code, expected)) {
    return response(expected ? 401 : 503, { error: expected ? 'Super Admin kodu yanlışdır.' : 'SUPER_ADMIN_CODE Netlify mühitində qurulmayıb.', code: expected ? 'UNAUTHORIZED' : 'SUPER_ADMIN_NOT_CONFIGURED' });
  }
  const { url, key } = getSupabaseConfig();
  try {
    if (body.action === 'list') {
      const rows = await sbFetch(url, key, 'restaurants?select=id,slug,name,is_active,is_paid,payment_status,created_at&order=name.asc');
      return response(200, { restaurants: (rows || []).map(safe) });
    }
    if (body.action === 'create') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
      const adminCode = typeof body.admin_code === 'string' ? body.admin_code.trim() : '';
      const address = typeof body.address === 'string' ? body.address.trim() : '';
      const lat = body.lat === '' || body.lat === null || body.lat === undefined ? null : Number(body.lat);
      const lng = body.lng === '' || body.lng === null || body.lng === undefined ? null : Number(body.lng);
      if (name.length < 2 || name.length > 200 || !isValidRestaurantSlug(slug) || adminCode.length < 4 || adminCode.length > 256 || address.length < 3 || address.length > 500 || lat === null || lng === null || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
        return response(400, { error: 'Restoran adı, slug, ünvan və 4–256 simvolluq admin kodu tələb olunur. Konum koordinatları da düzgün olmalıdır.' });
      }
      let pin;
      do { pin = String(randomBytes(2).readUInt16BE(0) % 9000 + 1000); } while (isWeakPin(pin));
      const rows = await sbFetch(url, key, 'restaurants?select=id,slug,name,is_active,is_paid,payment_status,created_at', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ name, slug, address, lat, lng, is_active: false, is_paid: false, payment_status: 'inactive', admin_code: adminCode, pin_code: pin, stamp_goal: 5, bonus_mode: 'fixed', bonus_fixed_amount: 10, bonus_percent: 0, reward_text: 'BONUS' }) });
      return response(201, { restaurant: safe(rows?.[0] || {}), credentials: { admin_code: adminCode, pin_code: pin } });
    }
    if (body.action === 'credentials') {
      if (typeof body.id !== 'string') return response(400, { error: 'Restoran ID-si yanlışdır.' });
      const rows = await sbFetch(url, key, `restaurants?id=eq.${encodeURIComponent(body.id)}&select=id,name,slug,admin_code,pin_code&limit=1`);
      return rows?.[0] ? response(200, {
        restaurant: { id: rows[0].id, name: rows[0].name, slug: rows[0].slug },
        credentials: { admin_code: rows[0].admin_code || '', pin_code: rows[0].pin_code || '' }
      }) : response(404, { error: 'Restoran tapılmadı.' });
    }
    if (body.action === 'update-credentials') {
      if (typeof body.id !== 'string') return response(400, { error: 'Restoran ID-si yanlışdır.' });
      const patch = {};
      if (body.admin_code !== undefined) {
        if (typeof body.admin_code !== 'string' || body.admin_code.trim().length < 4 || body.admin_code.trim().length > 256) return response(400, { error: 'Admin kodu 4–256 simvol arasında olmalıdır.' });
        patch.admin_code = body.admin_code.trim();
      }
      if (body.pin_code !== undefined) {
        if (typeof body.pin_code !== 'string' || isWeakPin(body.pin_code.trim())) return response(400, { error: 'Kassir PİN kodu asan təxmin edilən olmayan 4 rəqəm olmalıdır.' });
        patch.pin_code = body.pin_code.trim();
      }
      if (!Object.keys(patch).length) return response(400, { error: 'Dəyişdiriləcək kod daxil edilməyib.' });
      const rows = await sbFetch(url, key, `restaurants?id=eq.${encodeURIComponent(body.id)}&select=id`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(patch) });
      return rows?.[0] ? response(200, { ok: true }) : response(404, { error: 'Restoran tapılmadı.' });
    }
    if (body.action === 'payment') {
      if (typeof body.id !== 'string' || !['active', 'inactive', 'suspended'].includes(body.payment_status)) return response(400, { error: 'Restoran və ödəniş statusu düzgün göstərilməyib.' });
      const rows = await sbFetch(url, key, `restaurants?id=eq.${encodeURIComponent(body.id)}&select=id,slug,name,is_active,is_paid,payment_status,created_at`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ is_active: body.payment_status === 'active', is_paid: body.payment_status === 'active', payment_status: body.payment_status }) });
      return rows?.[0] ? response(200, { restaurant: safe(rows[0]) }) : response(404, { error: 'Restoran tapılmadı.' });
    }
    if (body.action === 'delete') {
      if (typeof body.id !== 'string') return response(400, { error: 'Restoran ID-si yanlışdır.' });
      await sbFetch(url, key, `restaurants?id=eq.${encodeURIComponent(body.id)}`, { method: 'DELETE' });
      return response(200, { ok: true });
    }
    return response(400, { error: 'Əməliyyat tanınmadı.' });
  } catch (error) {
    console.error('super-admin error:', error.code || error.message);
    const missing = ['42703', 'PGRST204'].includes(error.code);
    return response(missing ? 503 : error.code === '23505' ? 409 : 500, { error: missing ? 'Əvvəl 20261202100000_restaurant_payment_and_bonus_text.sql migration-ını tətbiq edin.' : error.code === '23505' ? 'Bu slug artıq istifadə olunur.' : 'Super Admin əməliyyatı uğursuz oldu.', code: error.code || 'SERVER_ERROR' });
  }
});
