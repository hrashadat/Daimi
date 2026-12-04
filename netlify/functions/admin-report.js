const { constantTimeEqual, isBoundedString, isValidRestaurantSlug, parseJsonObject } = require('../lib/request');
const { getSupabaseConfig, getSupabaseErrorMessage, sbFetch } = require('../lib/supabase');
const { secureHandler } = require('../lib/security');

async function loadAll(url, key, resource, query, pageSize = 500) {
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await sbFetch(url, key, `${resource}?${query}&limit=${pageSize}&offset=${offset}`);
    rows.push(...(page || []));
    if (!page || page.length < pageSize) return rows;
  }
}

function periodStart(date, kind) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  if (kind === 'week') {
    const mondayOffset = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - mondayOffset);
  } else start.setDate(1);
  return start;
}

function stampChange(tx) {
  const action = String(tx.action || '').toLowerCase();
  const type = String(tx.tx_type || '').toLowerCase();
  if (action === 'stamp_removed' || type === 'stamp_removed' || Number(tx.stamp_delta) < 0) return -1;
  if (action === 'stamp_added' || type === 'stamp_added' || Number(tx.stamp_delta) > 0) return 1;
  return 0;
}

function summarize(transactions, start, end) {
  let spend = 0;
  let visits = 0;
  const customerVisitCounts = new Map();
  for (const tx of transactions) {
    const time = Date.parse(tx.created_at);
    if (!Number.isFinite(time) || time < start.getTime() || time >= end.getTime()) continue;
    const delta = stampChange(tx);
    if (!delta) continue;
    const rawAmount = Number(tx.bill_amount ?? tx.amount ?? 0);
    const amount = Number.isFinite(rawAmount) ? Math.abs(rawAmount) : 0;
    spend += delta * amount;
    visits += delta;
    if (tx.customer_id) customerVisitCounts.set(tx.customer_id, (customerVisitCounts.get(tx.customer_id) || 0) + delta);
  }
  const activeCustomers = [...customerVisitCounts.values()].filter(count => count > 0).length;
  return { spend: Number(spend.toFixed(2)), visits, active_customers: activeCustomers };
}

function buildDailyTrend(transactions, now) {
  const end = new Date(now);
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 29);
  const days = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(start);
    date.setUTCDate(start.getUTCDate() + index);
    return { date: date.toISOString().slice(0, 10), spend: 0, visits: 0 };
  });
  const byDate = new Map(days.map(day => [day.date, day]));
  for (const tx of transactions) {
    const delta = stampChange(tx);
    if (!delta) continue;
    const date = new Date(tx.created_at);
    if (!Number.isFinite(date.getTime())) continue;
    const day = byDate.get(date.toISOString().slice(0, 10));
    const rawAmount = Number(tx.bill_amount ?? tx.amount ?? 0);
    const amount = Number.isFinite(rawAmount) ? Math.abs(rawAmount) : 0;
    if (day) { day.spend += delta * amount; day.visits += delta; }
  }
  return days.map(day => ({ ...day, spend: Number(day.spend.toFixed(2)) }));
}

exports.handler = secureHandler('admin-report', { limit: 20, preserveServerErrorResponse: true }, async event => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Yalnız POST sorğularına icazə verilir.' }) };
  try {
    const body = parseJsonObject(event.body);
    const slug = typeof body?.slug === 'string' ? body.slug.trim().toLowerCase() : '';
    const accessCode = typeof body?.accessCode === 'string' ? body.accessCode.trim() : '';
    if (!isValidRestaurantSlug(slug) || !accessCode || !isBoundedString(accessCode, 256)) {
      return { statusCode: 400, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Restoran və admin kodu tələb olunur.' }) };
    }
    const { url, key } = getSupabaseConfig();
    const restaurants = await sbFetch(url, key, `restaurants?slug=eq.${encodeURIComponent(slug)}&is_active=eq.true&select=id,admin_code&limit=1`);
    const restaurant = restaurants?.[0];
    if (!restaurant || !constantTimeEqual(String(restaurant.admin_code || '').trim(), accessCode)) {
      return { statusCode: 401, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Admin kodu yanlışdır.' }) };
    }
    const restaurantId = encodeURIComponent(restaurant.id);
    const [customers, transactions] = await Promise.all([
      loadAll(url, key, 'customers', `restaurant_id=eq.${restaurantId}&select=id&order=id.asc`),
      loadAll(url, key, 'card_transactions', `restaurant_id=eq.${restaurantId}&select=customer_id,visitor_token,action,tx_type,amount,bill_amount,stamp_delta,created_at&order=created_at.desc,id.desc`)
    ]);
    const normalizedTransactions = transactions.map(tx => ({
      ...tx,
      customer_id: tx.customer_id || (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tx.visitor_token || '') ? tx.visitor_token : null)
    }));
    const now = new Date();
    const weekStart = periodStart(now, 'week');
    const monthStart = periodStart(now, 'month');
    const previousMonthEnd = new Date(monthStart);
    const previousMonthStart = new Date(monthStart);
    previousMonthStart.setMonth(previousMonthStart.getMonth() - 1);
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({
        generated_at: now.toISOString(),
        customer_count: customers.length,
        daily_trend: buildDailyTrend(normalizedTransactions, now),
        weekly: summarize(normalizedTransactions, weekStart, now),
        monthly: summarize(normalizedTransactions, monthStart, now),
        previous_month: summarize(normalizedTransactions, previousMonthStart, previousMonthEnd)
      })
    };
  } catch (error) {
    console.error('admin-report error:', { code: error.code || null, message: error.message || null, details: error.details || null, hint: error.hint || null });
    const schemaText = [error.message, error.details, error.hint].filter(Boolean).join(' ');
    const missingColumn = schemaText.match(/column\s+(?:[\w"]+\.)?[\"]?([\w]+)[\"]?\s+(?:does not exist|of relation)/i)?.[1];
    const message = missingColumn
      ? `Hesabat üçün Supabase-də "${missingColumn}" sütunu tapılmadı.`
      : getSupabaseErrorMessage(error);
    return { statusCode: ['42703', '42P01', 'PGRST204'].includes(error.code) ? 503 : 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: message, code: error.code || 'SERVER_ERROR' }) };
  }
});
