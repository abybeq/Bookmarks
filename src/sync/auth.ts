// ============================================
// RAINDROP SYNC: SIGN-IN
// Raindrop's OAuth needs the app's client secret, which must not ship inside
// the extension. A tiny server (Cloudflare Worker, see /worker) keeps the
// secret and trades the one-time code for tokens. The extension never sees
// the secret; the server never stores tokens.
//
// Flow:
//   1. launchWebAuthFlow opens  <server>/start?redirect=<this extension's address>
//   2. the server sends the user to Raindrop's "Allow access" page
//   3. Raindrop returns to <server>/callback, which forwards the code here
//   4. the extension posts the code to <server>/token and gets tokens back
// ============================================
import type { AuthTokens } from './store';

export const AUTH_SERVER = 'https://better-bookmarks-auth.abybeq.workers.dev';

interface TokenResponse { access_token?: string; refresh_token?: string; expires_in?: number; error?: string }

function toTokens(data: TokenResponse): AuthTokens {
  if (!data.access_token) throw new Error(data.error || 'Raindrop did not return a token');
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined
  };
}

async function post(path: string, body: Record<string, string>): Promise<TokenResponse> {
  const response = await fetch(AUTH_SERVER + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000)
  });
  const data = await response.json().catch(() => ({})) as TokenResponse;
  if (!response.ok) throw new Error(data.error || `Sign-in server answered ${response.status}`);
  return data;
}

/** Opens Raindrop's sign-in window and returns tokens. Throws when the user cancels. */
export async function signIn(): Promise<AuthTokens> {
  const redirect = chrome.identity.getRedirectURL();
  const url = `${AUTH_SERVER}/start?redirect=${encodeURIComponent(redirect)}`;
  const result = await chrome.identity.launchWebAuthFlow({ url, interactive: true }).catch((error: unknown) => {
    const text = error instanceof Error ? error.message : String(error);
    // The browser allows one sign-in window per extension at a time.
    if (/only one web auth flow/i.test(text)) throw new Error('A Raindrop sign-in window is already open. Finish or close it.');
    if (/did not approve/i.test(text)) throw new Error('Sign-in was cancelled');
    throw error;
  });
  if (!result) throw new Error('Sign-in was cancelled');
  const params = new URL(result).searchParams;
  const error = params.get('error');
  if (error) throw new Error(error === 'access_denied' ? 'Access was not allowed' : `Raindrop sign-in failed: ${error}`);
  const code = params.get('code');
  if (!code) throw new Error('Sign-in failed');
  return toTokens(await post('/token', { code }));
}

/** Gets a fresh access token with the refresh token. Returns null when Raindrop refuses. */
export async function renewTokens(tokens: AuthTokens): Promise<AuthTokens | null> {
  if (!tokens.refreshToken) return null;
  try {
    const renewed = toTokens(await post('/refresh', { refresh_token: tokens.refreshToken }));
    return { ...renewed, refreshToken: renewed.refreshToken ?? tokens.refreshToken };
  } catch (error) {
    console.warn('Could not renew the Raindrop token:', error);
    return null;
  }
}
