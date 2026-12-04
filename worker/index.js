// Better Bookmarks: Raindrop sign-in server (Cloudflare Worker).
//
// Raindrop's OAuth needs the app's client secret, which must not ship inside
// the extension. This worker keeps the secret and does three things:
//   GET  /start?redirect=…  remembers where to return, sends the user to Raindrop
//   GET  /callback          Raindrop returns here; forwards the one-time code to the extension
//   POST /token, /refresh   trades a code or refresh token for tokens
// It stores nothing: no tokens, no logs of tokens, no user data.
//
// Settings (Cloudflare → Workers → better-bookmarks-auth → Settings → Variables):
//   RAINDROP_CLIENT_ID      plain text
//   RAINDROP_CLIENT_SECRET  secret (encrypted)

const RAINDROP_AUTHORIZE = 'https://raindrop.io/oauth/authorize';
const RAINDROP_TOKEN = 'https://raindrop.io/oauth/access_token';
// Only Chromium extension sign-in addresses: https://<32 letters a-p>.chromiumapp.org/
const EXTENSION_REDIRECT = /^https:\/\/[a-p]{32}\.chromiumapp\.org\/$/;
const COOKIE = 'bb_return';

function json(body, status = 200, origin = '') {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...(origin.startsWith('chrome-extension://') ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {})
    }
  });
}

function readCookie(request, name) {
  const match = (request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

async function exchange(env, body) {
  const response = await fetch(RAINDROP_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: env.RAINDROP_CLIENT_ID, client_secret: env.RAINDROP_CLIENT_SECRET, ...body })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) return { error: data.error || `raindrop_${response.status}` };
  // Pass on only what the extension needs.
  return { access_token: data.access_token, refresh_token: data.refresh_token, expires_in: data.expires_in };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const callback = `${url.origin}/callback`;

    // The extension calls /token and /refresh from its own origin (CORS).
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...(origin.startsWith('chrome-extension://') ? { 'Access-Control-Allow-Origin': origin } : {}),
        'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400'
      } });
    }
    if (!env.RAINDROP_CLIENT_ID || !env.RAINDROP_CLIENT_SECRET) return json({ error: 'server_not_configured' }, 503, origin);

    if (request.method === 'GET' && url.pathname === '/start') {
      const redirect = url.searchParams.get('redirect') || '';
      if (!EXTENSION_REDIRECT.test(redirect)) return new Response('Unknown extension address', { status: 400 });
      const state = crypto.randomUUID();
      const authorize = new URL(RAINDROP_AUTHORIZE);
      authorize.searchParams.set('client_id', env.RAINDROP_CLIENT_ID);
      authorize.searchParams.set('redirect_uri', callback);
      authorize.searchParams.set('response_type', 'code');
      authorize.searchParams.set('state', state);
      // The sign-in window keeps this cookie for 10 minutes so /callback knows where to return.
      return new Response(null, { status: 302, headers: {
        Location: authorize.toString(),
        'Set-Cookie': `${COOKIE}=${encodeURIComponent(JSON.stringify({ redirect, state }))}; Path=/callback; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
        'Cache-Control': 'no-store'
      } });
    }

    if (request.method === 'GET' && url.pathname === '/callback') {
      let saved = null;
      try { saved = JSON.parse(readCookie(request, COOKIE) || 'null'); } catch { saved = null; }
      if (!saved || !EXTENSION_REDIRECT.test(saved.redirect)) return new Response('Sign-in expired. Please try again from the extension.', { status: 400 });
      const returnedState = url.searchParams.get('state');
      if (returnedState && returnedState !== saved.state) return new Response('Sign-in did not match. Please try again.', { status: 400 });
      const target = new URL(saved.redirect);
      const code = url.searchParams.get('code');
      if (code) target.searchParams.set('code', code);
      else target.searchParams.set('error', url.searchParams.get('error') || 'no_code');
      return new Response(null, { status: 302, headers: {
        Location: target.toString(),
        'Set-Cookie': `${COOKIE}=; Path=/callback; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
        'Cache-Control': 'no-store'
      } });
    }

    if (request.method === 'POST' && (url.pathname === '/token' || url.pathname === '/refresh')) {
      const body = await request.json().catch(() => ({}));
      const result = url.pathname === '/token'
        ? (typeof body.code === 'string' ? await exchange(env, { grant_type: 'authorization_code', code: body.code, redirect_uri: callback }) : { error: 'missing_code' })
        : (typeof body.refresh_token === 'string' ? await exchange(env, { grant_type: 'refresh_token', refresh_token: body.refresh_token }) : { error: 'missing_refresh_token' });
      return json(result, result.error ? 400 : 200, origin);
    }

    return new Response('Better Bookmarks sign-in server', { status: 404 });
  }
};
