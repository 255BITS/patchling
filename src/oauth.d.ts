/**
 * "Sign in with NanoGPT" — OAuth 2.0 Authorization Code flow with PKCE (S256).
 *
 * Reference: https://nano-gpt.com/blog/sign-in-with-nanogpt-oauth-pkce
 *
 * Endpoints:
 *   register : POST https://nano-gpt.com/oauth/register
 *   authorize: GET  https://nano-gpt.com/oauth/authorize
 *   token    : POST https://nano-gpt.com/oauth/token
 *
 * The low-level functions are environment-agnostic. The high-level
 * `beginSignIn` / `completeSignIn` helpers drive the browser redirect flow and
 * stash the returned access token as the PATCHLING_LLM_API_KEY override so the
 * rest of gptdiff-js can use it transparently.
 */
export declare const NANOGPT_ORIGIN = "https://nano-gpt.com";
export declare const REGISTER_URL = "https://nano-gpt.com/oauth/register";
export declare const AUTHORIZE_URL = "https://nano-gpt.com/oauth/authorize";
export declare const TOKEN_URL = "https://nano-gpt.com/oauth/token";
export declare const DEFAULT_SCOPE = "api.use models.read";
/**
 * Base64url-encode an ArrayBuffer or Uint8Array (no padding).
 * @param {ArrayBuffer | Uint8Array} buffer
 * @returns {string}
 */
export declare function base64UrlEncode(buffer: ArrayBuffer | Uint8Array): string;
/** Generate a high-entropy PKCE code verifier (base64url, 43+ chars). */
export declare function generateCodeVerifier(byteLength?: number): string;
/**
 * Compute the S256 code challenge for a verifier.
 * @param {string} verifier
 * @returns {Promise<string>}
 */
export declare function generateCodeChallenge(verifier: string): Promise<string>;
/** Generate a random CSRF `state` value. */
export declare function generateState(byteLength?: number): string;
/** Generate a complete PKCE pair: `{ verifier, challenge }`. */
export declare function generatePkce(): Promise<{
    verifier: string;
    challenge: string;
}>;
/**
 * Dynamically register a public client with NanoGPT.
 * @param {object} [opts]
 * @param {string} [opts.clientName]
 * @param {string} [opts.redirectUri]
 * @param {typeof fetch} [opts.fetchImpl]
 * @returns {Promise<{ client_id: string, [k: string]: any }>}
 */
export declare function registerClient({ clientName, redirectUri, fetchImpl }?: {
    clientName?: string;
    redirectUri?: string;
    fetchImpl?: typeof fetch;
}): Promise<{
    client_id: string;
    [k: string]: any;
}>;
/**
 * Build the authorization URL the user's browser should be sent to.
 * @param {object} opts
 * @param {string} opts.clientId
 * @param {string} opts.redirectUri
 * @param {string} [opts.scope]
 * @param {string} opts.state
 * @param {string} opts.codeChallenge
 * @returns {string}
 */
export declare function buildAuthorizeUrl({ clientId, redirectUri, scope, state, codeChallenge, }: {
    clientId: string;
    redirectUri: string;
    scope?: string;
    state: string;
    codeChallenge: string;
}): string;
/**
 * Exchange an authorization code for an access token.
 * @param {object} opts
 * @param {string} opts.clientId
 * @param {string} opts.redirectUri
 * @param {string} opts.code
 * @param {string} opts.codeVerifier
 * @param {typeof fetch} [opts.fetchImpl]
 * @returns {Promise<{ access_token: string, token_type: string, scope: string }>}
 */
export declare function exchangeCodeForToken({ clientId, redirectUri, code, codeVerifier, fetchImpl, }: {
    clientId: string;
    redirectUri: string;
    code: string;
    codeVerifier: string;
    fetchImpl?: typeof fetch;
}): Promise<{
    access_token: string;
    token_type: string;
    scope: string;
}>;
/**
 * Start the sign-in redirect. Stores the PKCE verifier, state, client_id and
 * redirect_uri in sessionStorage and navigates the browser to NanoGPT.
 *
 * @param {object} opts
 * @param {string} [opts.clientId]  a pre-registered NanoGPT client_id (ngpt_...)
 * @param {string} [opts.redirectUri] defaults to the current page URL
 * @param {string} [opts.scope]
 * @param {boolean} [opts.redirect=true] navigate automatically
 * @returns {Promise<string>} the authorization URL
 */
export declare function beginSignIn({ clientId, redirectUri, scope, redirect, }?: {
    clientId?: string;
    redirectUri?: string;
    scope?: string;
    redirect?: boolean;
}): Promise<string>;
/**
 * Complete the sign-in after NanoGPT redirects back with `?code=...&state=...`.
 * Validates state, exchanges the code, registers the access token as the
 * PATCHLING_LLM_API_KEY override, and removes callback parameters from the URL.
 * Declined, expired or incomplete callbacks throw and preserve any existing key.
 *
 * @param {object} [opts]
 * @param {string} [opts.search] query string to parse (defaults to window.location.search)
 * @param {typeof fetch} [opts.fetchImpl]
 * @returns {Promise<string | null>} the access token, or null if no code present
 */
export declare function completeSignIn({ search, fetchImpl }?: {
    search?: string;
    fetchImpl?: typeof fetch;
}): Promise<string | null>;
