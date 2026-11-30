const { secureHandler } = require('../lib/security');
const { getVapidConfig } = require('../lib/push');

exports.handler = secureHandler('push-config', {
  methods: ['GET'],
  limit: 60,
  windowSeconds: 60,
  maxBodyBytes: 1024,
  preserveServerErrorResponse: true
}, async () => {
  const config = getVapidConfig();
  if (!config) {
    return {
      statusCode: 503,
      headers: { 'Cache-Control': 'no-store' },
      body: JSON.stringify({ error: 'VAPID push açarları Netlify mühitində qurulmayıb.', code: 'PUSH_NOT_CONFIGURED' })
    };
  }
  return {
    statusCode: 200,
    headers: { 'Cache-Control': 'no-store' },
    body: JSON.stringify({ publicKey: config.publicKey })
  };
});
