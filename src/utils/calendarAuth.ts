import type {
  CalendarListItem,
  CalendarTarget,
  ExtractedEvent,
  ProviderTokenRecord,
  ReminderMinutes,
  SyncErrorCode,
} from './types';

const OAUTH_TOKENS_KEY = 'oauthTokens';
const CACHED_CALENDARS_KEY = 'cachedCalendars';
const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_CALENDAR_PAGES = 5;

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_DEFAULT_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
].join(' ');

const MS_GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const MS_SCOPES = ['Calendars.ReadWrite', 'User.Read', 'offline_access'].join(' ');

export const SYNC_ERROR_MESSAGES: Record<SyncErrorCode, string> = {
  NOT_CONNECTED:
    'Calendar account is not connected. Connect your account in Settings first.',
  AUTH_EXCHANGE_FAILED:
    'Calendar sign-in could not be completed. Check your OAuth configuration and try again.',
  ADMIN_CONSENT_BLOCKED:
    'Your school or organization account blocked calendar access — download the .ics file instead or connect a personal account.',
  TOKEN_EXPIRED:
    'Your calendar session expired — reconnect in Settings or download the .ics file now.',
  NETWORK_OFFLINE:
    'You appear to be offline — download the .ics file now to add this event manually.',
  UNKNOWN_SYNC_ERROR:
    "Couldn't save directly to your calendar right now — download the .ics file instead.",
};

const ADMIN_CONSENT_PATTERN =
  /AADSTS65001|AADSTS90094|AADSTS50020|interaction_required|consent_required|access_denied|admin_policy_enforced|org_internal|ErrorAccessDenied/i;

const TOKEN_EXPIRED_PATTERN =
  /invalid_grant|InvalidAuthenticationToken|AADSTS70000|AADSTS70008|token.*expired|session expired/i;

export class CalendarSyncError extends Error {
  readonly code: SyncErrorCode;
  readonly userMessage: string;

  constructor(code: SyncErrorCode, userMessage?: string) {
    const resolvedMessage = userMessage ?? SYNC_ERROR_MESSAGES[code];
    super(resolvedMessage);
    this.name = 'CalendarSyncError';
    this.code = code;
    this.userMessage = resolvedMessage;
  }
}

interface SanitizedOAuthError {
  status?: number;
  error: string;
  errorDescription: string;
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Strip any URLs or bearer-like tokens before logging or displaying diagnostic details.
 */
function sanitizeDiagnosticText(input: string): string {
  return input
    .replace(/https?:\/\/\S+/gi, '[redacted-url]')
    .replace(/(?:access_token|refresh_token|id_token|code)=[^&\s]+/gi, '[redacted-param]')
    .trim();
}

function logSanitizedAuthFailure(
  stage: string,
  provider: CalendarTarget,
  details: { status?: number; error?: string; errorDescription?: string },
): void {
  console.warn('[CalOnz Auth]', {
    stage,
    provider,
    status: details.status ?? null,
    error: details.error ? sanitizeDiagnosticText(details.error) : null,
    error_description: details.errorDescription
      ? sanitizeDiagnosticText(details.errorDescription)
      : null,
  });
}

function formatAuthExchangeMessage(details: SanitizedOAuthError): string {
  const errCode = sanitizeDiagnosticText(details.error);
  const errDesc = sanitizeDiagnosticText(details.errorDescription);
  const statusPart = details.status ? ` (HTTP ${details.status})` : '';

  if (errCode && errDesc && errDesc.toLowerCase() !== errCode.toLowerCase()) {
    return `Authentication failed${statusPart}: ${errCode} — ${errDesc}`;
  }
  if (errDesc) {
    return `Authentication failed${statusPart}: ${errDesc}`;
  }
  if (errCode) {
    return `Authentication failed${statusPart}: ${errCode}`;
  }
  return `${SYNC_ERROR_MESSAGES.AUTH_EXCHANGE_FAILED}${statusPart}`;
}

export function classifyCalendarError(
  err: unknown,
  httpStatus?: number,
  rawDetail?: string,
): CalendarSyncError {
  if (err instanceof CalendarSyncError) {
    return err;
  }

  // Strictly require navigator.onLine === false before reporting NETWORK_OFFLINE
  if (isBrowserOffline()) {
    return new CalendarSyncError('NETWORK_OFFLINE');
  }

  const combinedText = [
    rawDetail ?? '',
    err instanceof Error ? err.message : typeof err === 'string' ? err : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (ADMIN_CONSENT_PATTERN.test(combinedText)) {
    return new CalendarSyncError('ADMIN_CONSENT_BLOCKED');
  }

  if (httpStatus === 401 || TOKEN_EXPIRED_PATTERN.test(combinedText)) {
    return new CalendarSyncError('TOKEN_EXPIRED');
  }

  if (httpStatus === 400 || httpStatus === 403) {
    const cleanDetail = sanitizeDiagnosticText(combinedText);
    return new CalendarSyncError(
      'AUTH_EXCHANGE_FAILED',
      cleanDetail
        ? `Calendar request failed (HTTP ${httpStatus}): ${cleanDetail}`
        : `Calendar request rejected (HTTP ${httpStatus}).`,
    );
  }

  if (err instanceof Error && err.message) {
    const cleanMsg = sanitizeDiagnosticText(err.message);
    if (cleanMsg) {
      return new CalendarSyncError(
        'UNKNOWN_SYNC_ERROR',
        `Couldn't complete calendar request: ${cleanMsg}`,
      );
    }
  }

  return new CalendarSyncError('UNKNOWN_SYNC_ERROR');
}

type TokenMap = Partial<Record<CalendarTarget, ProviderTokenRecord>>;

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateRandomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function derivePkceChallenge(codeVerifier: string): Promise<string> {
  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return base64UrlEncode(new Uint8Array(digest));
}

async function safeFetch(
  stage: string,
  provider: CalendarTarget,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  if (isBrowserOffline()) {
    throw new CalendarSyncError('NETWORK_OFFLINE');
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (isBrowserOffline()) {
      throw new CalendarSyncError('NETWORK_OFFLINE');
    }
    const errName = err instanceof Error ? err.name : 'FetchError';
    const errMessage = err instanceof Error ? err.message : String(err);
    logSanitizedAuthFailure(stage, provider, {
      error: errName,
      errorDescription: errMessage,
    });
    throw new CalendarSyncError(
      'AUTH_EXCHANGE_FAILED',
      `Could not reach ${provider === 'google' ? 'Google' : 'Microsoft'} servers (${sanitizeDiagnosticText(errMessage)}).`,
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

function parseValidTokenProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLocalDev =
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (!isHttps && !isLocalDev) {
      return '';
    }
    // Never treat a virtual *.chromiumapp.org OAuth redirect URI as an HTTP token proxy server
    if (/\.chromiumapp\.org$/i.test(parsed.hostname)) {
      return '';
    }
    return parsed.toString();
  } catch {
    // Ignore invalid non-URL values (e.g., an accidentally pasted OAuth client secret)
    return '';
  }
}

function getProviderConfig(provider: CalendarTarget) {
  if (provider === 'google') {
    const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
    const rawProxyUrl = (import.meta.env.VITE_GOOGLE_TOKEN_PROXY_URL ?? '').trim();
    const proxyUrl = parseValidTokenProxyUrl(rawProxyUrl);
    if (rawProxyUrl && !proxyUrl) {
      console.warn(
        '[CalOnz Auth] Ignoring invalid VITE_GOOGLE_TOKEN_PROXY_URL (must be an https:// proxy URL, never a client secret or chromiumapp.org redirect). Using direct OAuth flow.',
      );
    }
    const tokenEndpoint = proxyUrl || GOOGLE_DEFAULT_TOKEN_ENDPOINT;

    if (!clientId) {
      throw new CalendarSyncError(
        'AUTH_EXCHANGE_FAILED',
        'Google Calendar sign-in is not configured in this build yet. Add VITE_GOOGLE_CLIENT_ID to .env and rebuild.',
      );
    }

    return {
      clientId,
      authEndpoint: GOOGLE_AUTH_ENDPOINT,
      tokenEndpoint,
      useDirectTokenFlow: !proxyUrl,
      scopes: GOOGLE_SCOPES,
      redirectUri: browser.identity.getRedirectURL('google'),
    };
  }

  const clientId = (import.meta.env.VITE_MICROSOFT_CLIENT_ID ?? '').trim();
  const tenant = (import.meta.env.VITE_MICROSOFT_TENANT_ID ?? '').trim() || 'common';

  if (!clientId) {
    throw new CalendarSyncError(
      'AUTH_EXCHANGE_FAILED',
      'Microsoft Outlook sign-in is not configured in this build yet. Add VITE_MICROSOFT_CLIENT_ID to .env and rebuild.',
    );
  }

  return {
    clientId,
    authEndpoint: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
    tokenEndpoint: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    useDirectTokenFlow: false,
    scopes: MS_SCOPES,
    redirectUri: browser.identity.getRedirectURL('microsoft'),
  };
}

async function readTokenMap(): Promise<TokenMap> {
  const data = await browser.storage.local.get(OAUTH_TOKENS_KEY);
  const map = data[OAUTH_TOKENS_KEY] as TokenMap | undefined;
  return map && typeof map === 'object' ? { ...map } : {};
}

async function writeTokenMap(map: TokenMap): Promise<void> {
  await browser.storage.local.set({ [OAUTH_TOKENS_KEY]: map });
}

export async function getStoredToken(
  provider: CalendarTarget,
): Promise<ProviderTokenRecord | null> {
  const map = await readTokenMap();
  return map[provider] ?? null;
}

async function saveProviderToken(record: ProviderTokenRecord): Promise<void> {
  const map = await readTokenMap();
  map[record.provider] = record;
  await writeTokenMap(map);
}

async function clearProviderToken(provider: CalendarTarget): Promise<void> {
  const map = await readTokenMap();
  delete map[provider];
  await writeTokenMap(map);
}

interface OAuthTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

async function extractSanitizedHttpError(response: Response): Promise<SanitizedOAuthError> {
  try {
    const json = (await response.json()) as {
      error?: string | { code?: string; status?: string; message?: string; errors?: Array<{ reason?: string; message?: string }> };
      error_description?: string;
      message?: string;
    };

    let error = '';
    let errorDescription = '';

    if (typeof json.error === 'string') {
      error = json.error;
    } else if (typeof json.error === 'object' && json.error) {
      error =
        json.error.errors?.[0]?.reason ||
        json.error.status ||
        (json.error.code ? String(json.error.code) : '');
      errorDescription = json.error.message || json.error.errors?.[0]?.message || '';
    }

    if (json.error_description) {
      errorDescription = json.error_description;
    } else if (!errorDescription && json.message) {
      errorDescription = json.message;
    }

    return {
      status: response.status,
      error,
      errorDescription,
    };
  } catch {
    return {
      status: response.status,
      error: response.statusText || `HTTP_${response.status}`,
      errorDescription: '',
    };
  }
}

async function throwClassifiedHttpError(
  stage: string,
  provider: CalendarTarget,
  response: Response,
  isAuthStage = false,
): Promise<never> {
  const parsed = await extractSanitizedHttpError(response);
  logSanitizedAuthFailure(stage, provider, parsed);

  const combined = `${parsed.error} ${parsed.errorDescription}`.trim();

  if (ADMIN_CONSENT_PATTERN.test(combined)) {
    throw new CalendarSyncError('ADMIN_CONSENT_BLOCKED');
  }

  if (response.status === 401 || TOKEN_EXPIRED_PATTERN.test(combined)) {
    throw new CalendarSyncError('TOKEN_EXPIRED');
  }

  if (isAuthStage || response.status === 400 || response.status === 403) {
    throw new CalendarSyncError('AUTH_EXCHANGE_FAILED', formatAuthExchangeMessage(parsed));
  }

  throw classifyCalendarError(null, response.status, combined);
}

async function exchangeAuthCodeForTokens(
  provider: CalendarTarget,
  code: string,
  codeVerifier: string,
): Promise<{ accessToken: string; refreshToken: string | null; expiresAt: number }> {
  const config = getProviderConfig(provider);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: config.clientId,
    code,
    redirect_uri: config.redirectUri,
    code_verifier: codeVerifier,
  });

  const response = await safeFetch('token_exchange', provider, config.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!response.ok) {
    await throwClassifiedHttpError('token_exchange', provider, response, true);
  }

  const payload = (await response.json()) as OAuthTokenResponse;
  if (!payload.access_token) {
    const details: SanitizedOAuthError = {
      status: response.status,
      error: payload.error ?? 'missing_access_token',
      errorDescription: payload.error_description ?? 'Provider did not return an access token.',
    };
    logSanitizedAuthFailure('token_exchange_body', provider, details);
    throw new CalendarSyncError('AUTH_EXCHANGE_FAILED', formatAuthExchangeMessage(details));
  }

  const expiresInSec = Number(payload.expires_in ?? 3600);
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? null,
    expiresAt: Date.now() + Math.max(60, expiresInSec) * 1000,
  };
}

async function launchGoogleDirectTokenFlow(
  interactive: boolean,
  loginHint?: string,
): Promise<{ accessToken: string; expiresAt: number }> {
  const config = getProviderConfig('google');
  const state = generateRandomBase64Url(24);

  const authParams = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'token',
    scope: config.scopes,
    include_granted_scopes: 'true',
    state,
  });

  if (interactive) {
    authParams.set('prompt', 'consent');
  } else {
    authParams.set('prompt', 'none');
    if (loginHint && loginHint.includes('@')) {
      authParams.set('login_hint', loginHint);
    }
  }

  const authUrl = `${config.authEndpoint}?${authParams.toString()}`;
  let redirectResponseUrl: string | undefined;

  try {
    redirectResponseUrl = await browser.identity.launchWebAuthFlow({
      url: authUrl,
      interactive,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logSanitizedAuthFailure('launchWebAuthFlow', 'google', {
      error: 'web_auth_flow_error',
      errorDescription: msg,
    });

    if (isBrowserOffline()) {
      throw new CalendarSyncError('NETWORK_OFFLINE');
    }
    if (!interactive) {
      throw new CalendarSyncError('TOKEN_EXPIRED');
    }
    if (/canceled|cancelled|did not approve/i.test(msg)) {
      throw new CalendarSyncError(
        'AUTH_EXCHANGE_FAILED',
        'Sign-in was cancelled. You can reconnect anytime in Settings.',
      );
    }
    throw new CalendarSyncError(
      'AUTH_EXCHANGE_FAILED',
      `Google sign-in failed: ${sanitizeDiagnosticText(msg)}`,
    );
  }

  if (!redirectResponseUrl) {
    throw new CalendarSyncError(
      interactive ? 'AUTH_EXCHANGE_FAILED' : 'TOKEN_EXPIRED',
      interactive ? 'Sign-in was cancelled. You can reconnect anytime in Settings.' : undefined,
    );
  }

  const parsedCallback = new URL(redirectResponseUrl);
  const hashParams = new URLSearchParams(parsedCallback.hash.replace(/^#/, ''));
  const getParam = (key: string) =>
    hashParams.get(key) ?? parsedCallback.searchParams.get(key);

  const callbackError = getParam('error');
  const callbackErrorDesc = getParam('error_description') ?? '';
  if (callbackError) {
    logSanitizedAuthFailure('oauth_callback', 'google', {
      error: callbackError,
      errorDescription: callbackErrorDesc,
    });
    if (!interactive) {
      throw new CalendarSyncError('TOKEN_EXPIRED');
    }
    if (ADMIN_CONSENT_PATTERN.test(`${callbackError} ${callbackErrorDesc}`)) {
      throw new CalendarSyncError('ADMIN_CONSENT_BLOCKED');
    }
    throw new CalendarSyncError(
      'AUTH_EXCHANGE_FAILED',
      formatAuthExchangeMessage({ error: callbackError, errorDescription: callbackErrorDesc }),
    );
  }

  const returnedState = getParam('state');
  const accessToken = getParam('access_token');
  const expiresInSec = Number(getParam('expires_in') ?? 3600);

  if (!returnedState || returnedState !== state || !accessToken) {
    logSanitizedAuthFailure('oauth_callback_verify', 'google', {
      error: !accessToken ? 'missing_access_token' : 'state_mismatch',
      errorDescription: 'OAuth callback did not contain a valid state and access token.',
    });
    throw new CalendarSyncError(
      interactive ? 'AUTH_EXCHANGE_FAILED' : 'TOKEN_EXPIRED',
      interactive ? 'Sign-in verification could not be completed. Please try again.' : undefined,
    );
  }

  return {
    accessToken,
    expiresAt: Date.now() + Math.max(60, expiresInSec) * 1000,
  };
}

export async function refreshProviderToken(
  provider: CalendarTarget,
): Promise<ProviderTokenRecord> {
  const existing = await getStoredToken(provider);
  const config = getProviderConfig(provider);

  if (provider === 'google' && config.useDirectTokenFlow && !existing?.refreshToken) {
    if (!existing) {
      throw new CalendarSyncError('TOKEN_EXPIRED');
    }
    try {
      const renewed = await launchGoogleDirectTokenFlow(false, existing.userEmail);
      const updated: ProviderTokenRecord = {
        ...existing,
        accessToken: renewed.accessToken,
        expiresAt: renewed.expiresAt,
      };
      await saveProviderToken(updated);
      return updated;
    } catch {
      await clearProviderToken(provider);
      throw new CalendarSyncError('TOKEN_EXPIRED');
    }
  }

  if (!existing?.refreshToken) {
    await clearProviderToken(provider);
    throw new CalendarSyncError('TOKEN_EXPIRED');
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: config.clientId,
    refresh_token: existing.refreshToken,
  });

  if (provider === 'outlook') {
    body.set('scope', config.scopes);
  }

  const response = await safeFetch('token_refresh', provider, config.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!response.ok) {
    const parsed = await extractSanitizedHttpError(response);
    logSanitizedAuthFailure('token_refresh', provider, parsed);
    await clearProviderToken(provider);
    const combined = `${parsed.error} ${parsed.errorDescription}`;
    if (ADMIN_CONSENT_PATTERN.test(combined)) {
      throw new CalendarSyncError('ADMIN_CONSENT_BLOCKED');
    }
    throw new CalendarSyncError('TOKEN_EXPIRED');
  }

  const payload = (await response.json()) as OAuthTokenResponse;
  if (!payload.access_token) {
    await clearProviderToken(provider);
    throw new CalendarSyncError('TOKEN_EXPIRED');
  }

  const expiresInSec = Number(payload.expires_in ?? 3600);
  const updated: ProviderTokenRecord = {
    ...existing,
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? existing.refreshToken,
    expiresAt: Date.now() + Math.max(60, expiresInSec) * 1000,
  };

  await saveProviderToken(updated);
  return updated;
}

async function getValidAccessToken(provider: CalendarTarget): Promise<string> {
  const record = await getStoredToken(provider);
  if (!record) {
    throw new CalendarSyncError(
      'NOT_CONNECTED',
      `${provider === 'google' ? 'Google Calendar' : 'Microsoft Outlook'} is not connected. Connect your account in Settings first.`,
    );
  }

  if (Date.now() >= record.expiresAt - TOKEN_EXPIRY_BUFFER_MS) {
    const refreshed = await refreshProviderToken(provider);
    return refreshed.accessToken;
  }

  return record.accessToken;
}

/**
 * Perform an authenticated fetch against Google Calendar v3 or Microsoft Graph v1.0.
 * Automatically refreshes expired tokens on 401 Unauthorized and retries once.
 */
async function authorizedFetch(
  stage: string,
  provider: CalendarTarget,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  let token = await getValidAccessToken(provider);

  const buildHeaders = (accessToken: string) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return headers;
  };

  let response = await safeFetch(stage, provider, url, {
    ...init,
    headers: buildHeaders(token),
  });

  if (response.status === 401) {
    const refreshed = await refreshProviderToken(provider);
    token = refreshed.accessToken;
    response = await safeFetch(`${stage}_retry`, provider, url, {
      ...init,
      headers: buildHeaders(token),
    });

    if (response.status === 401) {
      logSanitizedAuthFailure(`${stage}_retry`, provider, {
        status: 401,
        error: 'unauthorized_after_refresh',
      });
      await clearProviderToken(provider);
      throw new CalendarSyncError('TOKEN_EXPIRED');
    }
  }

  return response;
}

/**
 * Launch interactive OAuth authentication via chrome.identity.launchWebAuthFlow.
 */
export async function connectCalendarProvider(provider: CalendarTarget): Promise<{
  userEmail: string;
  calendars: CalendarListItem[];
}> {
  if (isBrowserOffline()) {
    throw new CalendarSyncError('NETWORK_OFFLINE');
  }

  const config = getProviderConfig(provider);

  let tokenResult: { accessToken: string; refreshToken: string | null; expiresAt: number };

  if (provider === 'google' && config.useDirectTokenFlow) {
    const direct = await launchGoogleDirectTokenFlow(true);
    tokenResult = {
      accessToken: direct.accessToken,
      refreshToken: null,
      expiresAt: direct.expiresAt,
    };
  } else {
    const codeVerifier = generateRandomBase64Url(64);
    const codeChallenge = await derivePkceChallenge(codeVerifier);
    const state = generateRandomBase64Url(24);

    const authParams = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      response_type: 'code',
      scope: config.scopes,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
    });

    if (provider === 'google') {
      authParams.set('access_type', 'offline');
      authParams.set('prompt', 'consent');
    } else {
      authParams.set('response_mode', 'query');
      authParams.set('prompt', 'select_account');
    }

    const authUrl = `${config.authEndpoint}?${authParams.toString()}`;
    let redirectResponseUrl: string | undefined;

    try {
      redirectResponseUrl = await browser.identity.launchWebAuthFlow({
        url: authUrl,
        interactive: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logSanitizedAuthFailure('launchWebAuthFlow', provider, {
        error: 'web_auth_flow_error',
        errorDescription: msg,
      });
      if (isBrowserOffline()) {
        throw new CalendarSyncError('NETWORK_OFFLINE');
      }
      if (/canceled|cancelled|did not approve/i.test(msg)) {
        throw new CalendarSyncError(
          'AUTH_EXCHANGE_FAILED',
          'Sign-in was cancelled. You can reconnect anytime in Settings.',
        );
      }
      throw new CalendarSyncError(
        'AUTH_EXCHANGE_FAILED',
        `Sign-in failed: ${sanitizeDiagnosticText(msg)}`,
      );
    }

    if (!redirectResponseUrl) {
      throw new CalendarSyncError(
        'AUTH_EXCHANGE_FAILED',
        'Sign-in was cancelled. You can reconnect anytime in Settings.',
      );
    }

    const parsedCallback = new URL(redirectResponseUrl);
    const callbackError = parsedCallback.searchParams.get('error');
    const callbackErrorDesc = parsedCallback.searchParams.get('error_description') ?? '';
    if (callbackError) {
      logSanitizedAuthFailure('oauth_callback', provider, {
        error: callbackError,
        errorDescription: callbackErrorDesc,
      });
      if (ADMIN_CONSENT_PATTERN.test(`${callbackError} ${callbackErrorDesc}`)) {
        throw new CalendarSyncError('ADMIN_CONSENT_BLOCKED');
      }
      throw new CalendarSyncError(
        'AUTH_EXCHANGE_FAILED',
        formatAuthExchangeMessage({ error: callbackError, errorDescription: callbackErrorDesc }),
      );
    }

    const returnedState = parsedCallback.searchParams.get('state');
    const authCode = parsedCallback.searchParams.get('code');

    if (!returnedState || returnedState !== state || !authCode) {
      logSanitizedAuthFailure('oauth_callback_verify', provider, {
        error: !authCode ? 'missing_auth_code' : 'state_mismatch',
      });
      throw new CalendarSyncError(
        'AUTH_EXCHANGE_FAILED',
        'Sign-in verification could not be completed. Please try again.',
      );
    }

    tokenResult = await exchangeAuthCodeForTokens(provider, authCode, codeVerifier);
  }

  await saveProviderToken({
    provider,
    accessToken: tokenResult.accessToken,
    refreshToken: tokenResult.refreshToken,
    expiresAt: tokenResult.expiresAt,
    userEmail: '',
    connectedAt: new Date().toISOString(),
  });

  try {
    const userEmail = await fetchUserEmail(provider);

    await saveProviderToken({
      provider,
      accessToken: tokenResult.accessToken,
      refreshToken: tokenResult.refreshToken,
      expiresAt: tokenResult.expiresAt,
      userEmail,
      connectedAt: new Date().toISOString(),
    });

    const calendars = await listCalendars(provider);
    return { userEmail, calendars };
  } catch (err) {
    await clearProviderToken(provider);
    throw classifyCalendarError(err);
  }
}

export async function disconnectCalendarProvider(provider: CalendarTarget): Promise<void> {
  const existing = await getStoredToken(provider);
  await clearProviderToken(provider);
  await clearCachedCalendars(provider);

  if (provider === 'google' && existing?.accessToken) {
    try {
      await safeFetch(
        'token_revoke',
        'google',
        `${GOOGLE_REVOKE_ENDPOINT}?token=${encodeURIComponent(existing.refreshToken || existing.accessToken)}`,
        { method: 'POST' },
      );
    } catch {
      // Best-effort revocation; local tokens are already cleared
    }
  }
}

async function fetchUserEmail(provider: CalendarTarget): Promise<string> {
  if (provider === 'google') {
    const response = await authorizedFetch(
      'fetch_primary_calendar',
      'google',
      `${GOOGLE_CALENDAR_BASE}/calendars/primary`,
    );
    if (response.ok) {
      const json = (await response.json()) as { id?: string; summary?: string };
      if (json.id && json.id.includes('@')) {
        return json.id;
      }
      if (json.summary) return json.summary;
    } else if (!response.ok) {
      await throwClassifiedHttpError('fetch_primary_calendar', 'google', response, true);
    }
    return 'Google Account';
  }

  const response = await authorizedFetch(
    'fetch_profile',
    'outlook',
    `${MS_GRAPH_BASE}/me?$select=mail,userPrincipalName`,
  );
  if (response.ok) {
    const json = (await response.json()) as { mail?: string; userPrincipalName?: string };
    return json.mail || json.userPrincipalName || 'Microsoft Account';
  } else if (!response.ok) {
    await throwClassifiedHttpError('fetch_profile', 'outlook', response, true);
  }
  return 'Microsoft Account';
}

async function saveCachedCalendars(
  provider: CalendarTarget,
  calendars: CalendarListItem[],
): Promise<void> {
  try {
    const data = await browser.storage.local.get(CACHED_CALENDARS_KEY);
    const map = (data[CACHED_CALENDARS_KEY] as Partial<Record<CalendarTarget, CalendarListItem[]>> | undefined) ?? {};
    await browser.storage.local.set({
      [CACHED_CALENDARS_KEY]: {
        ...map,
        [provider]: calendars,
      },
    });
  } catch {
    // Non-fatal cache write error
  }
}

async function clearCachedCalendars(provider: CalendarTarget): Promise<void> {
  try {
    const data = await browser.storage.local.get(CACHED_CALENDARS_KEY);
    const map = (data[CACHED_CALENDARS_KEY] as Partial<Record<CalendarTarget, CalendarListItem[]>> | undefined) ?? {};
    const next = { ...map };
    delete next[provider];
    await browser.storage.local.set({ [CACHED_CALENDARS_KEY]: next });
  } catch {
    // Ignore
  }
}

export async function loadCachedCalendars(
  provider: CalendarTarget,
): Promise<CalendarListItem[]> {
  try {
    const data = await browser.storage.local.get(CACHED_CALENDARS_KEY);
    const map = data[CACHED_CALENDARS_KEY] as Partial<Record<CalendarTarget, CalendarListItem[]>> | undefined;
    const list = map?.[provider];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function sortCalendarItems(items: CalendarListItem[]): CalendarListItem[] {
  return [...items].sort((a, b) => {
    if (Boolean(a.primary) !== Boolean(b.primary)) {
      return a.primary ? -1 : 1;
    }
    if (a.group !== b.group) {
      return a.group === 'my' ? -1 : 1;
    }
    if (a.canWrite !== b.canWrite) {
      return a.canWrite ? -1 : 1;
    }
    return a.summary.localeCompare(b.summary);
  });
}

async function listGoogleCalendars(): Promise<CalendarListItem[]> {
  const byId = new Map<string, CalendarListItem>();
  let pageToken: string | undefined;

  for (let page = 0; page < MAX_CALENDAR_PAGES; page++) {
    const params = new URLSearchParams({
      maxResults: '250',
      showHidden: 'false',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const response = await authorizedFetch(
      'list_calendars',
      'google',
      `${GOOGLE_CALENDAR_BASE}/users/me/calendarList?${params.toString()}`,
    );
    if (!response.ok) {
      await throwClassifiedHttpError('list_calendars', 'google', response, true);
    }

    const json = (await response.json()) as {
      items?: Array<{
        id?: string;
        summary?: string;
        summaryOverride?: string;
        primary?: boolean;
        accessRole?: string;
        backgroundColor?: string;
        deleted?: boolean;
      }>;
      nextPageToken?: string;
    };

    for (const cal of json.items ?? []) {
      if (!cal.id || cal.deleted) continue;
      const accessRole = (cal.accessRole ?? 'reader').toLowerCase();
      const isPrimary = Boolean(cal.primary);
      const isMyCalendar = isPrimary || accessRole === 'owner';
      const canWrite = isPrimary || accessRole === 'owner' || accessRole === 'writer';
      const normalizedId = isPrimary ? 'primary' : cal.id;
      const label = cal.summaryOverride || cal.summary || cal.id;

      byId.set(normalizedId, {
        id: normalizedId,
        summary: isPrimary ? 'Primary Calendar' : label,
        primary: isPrimary,
        group: isMyCalendar ? 'my' : 'other',
        groupName: isMyCalendar ? 'My Calendars' : 'Other Calendars',
        canWrite,
        accessRole,
        backgroundColor: cal.backgroundColor,
      });
    }

    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }

  const items = sortCalendarItems(Array.from(byId.values()));
  const finalList =
    items.length > 0
      ? items
      : [
          {
            id: 'primary',
            summary: 'Primary Calendar',
            primary: true,
            group: 'my' as const,
            groupName: 'My Calendars',
            canWrite: true,
            accessRole: 'owner',
          },
        ];

  await saveCachedCalendars('google', finalList);
  return finalList;
}

interface GraphCalendarItem {
  id?: string;
  name?: string;
  isDefaultCalendar?: boolean;
  canEdit?: boolean;
  hexColor?: string;
  owner?: { address?: string; name?: string };
}

interface GraphCalendarGroup {
  id?: string;
  name?: string;
}

async function fetchPaginatedGraphCollection<T>(
  stage: string,
  initialUrl: string,
): Promise<T[]> {
  const results: T[] = [];
  let nextUrl: string | undefined = initialUrl;

  for (let page = 0; page < MAX_CALENDAR_PAGES && nextUrl; page++) {
    const response = await authorizedFetch(stage, 'outlook', nextUrl);
    if (!response.ok) {
      await throwClassifiedHttpError(stage, 'outlook', response, true);
    }
    const json = (await response.json()) as {
      value?: T[];
      '@odata.nextLink'?: string;
    };
    if (Array.isArray(json.value)) {
      results.push(...json.value);
    }
    nextUrl = json['@odata.nextLink'];
  }

  return results;
}

async function listOutlookCalendars(): Promise<CalendarListItem[]> {
  const storedToken = await getStoredToken('outlook');
  const userEmailLower = (storedToken?.userEmail ?? '').toLowerCase();

  const byId = new Map<string, CalendarListItem>();

  const registerCalendar = (
    cal: GraphCalendarItem,
    groupName?: string,
    isDefaultGroup = false,
  ) => {
    if (!cal.id) return;
    const isDefault = Boolean(cal.isDefaultCalendar);
    const normalizedId = isDefault ? 'primary' : cal.id;
    const ownerEmail = (cal.owner?.address ?? '').toLowerCase();
    const isMyGroup =
      isDefault ||
      isDefaultGroup ||
      (groupName ? /^my\s+calendars$/i.test(groupName.trim()) : false) ||
      (!groupName && Boolean(userEmailLower && ownerEmail && ownerEmail === userEmailLower));

    const existing = byId.get(normalizedId);
    // Prefer a specific group label from /calendarGroups over the ungrouped /me/calendars pass
    if (existing && existing.groupName && !groupName) {
      return;
    }

    byId.set(normalizedId, {
      id: normalizedId,
      summary: isDefault ? 'Primary Calendar' : cal.name || 'Calendar',
      primary: isDefault,
      group: isMyGroup ? 'my' : 'other',
      groupName: groupName?.trim() || (isMyGroup ? 'My Calendars' : 'Other Calendars'),
      canWrite: cal.canEdit !== false,
      accessRole: cal.canEdit === false ? 'reader' : isMyGroup ? 'owner' : 'writer',
      backgroundColor: cal.hexColor && cal.hexColor !== '' ? cal.hexColor : undefined,
    });
  };

  // 1. Fetch all calendar groups (My Calendars, Other Calendars, Shared Calendars, custom groups)
  let groups: GraphCalendarGroup[] = [];
  try {
    groups = await fetchPaginatedGraphCollection<GraphCalendarGroup>(
      'list_calendar_groups',
      `${MS_GRAPH_BASE}/me/calendarGroups?$select=id,name&$top=100`,
    );
  } catch {
    // Fall back gracefully to /me/calendars if tenant restricts calendarGroups
    groups = [];
  }

  if (groups.length > 0) {
    await Promise.all(
      groups.map(async (group) => {
        if (!group.id) return;
        try {
          const groupCalendars = await fetchPaginatedGraphCollection<GraphCalendarItem>(
            'list_group_calendars',
            `${MS_GRAPH_BASE}/me/calendarGroups/${encodeURIComponent(group.id)}/calendars?$select=id,name,isDefaultCalendar,canEdit,hexColor,owner&$top=100`,
          );
          const groupContainsDefault = groupCalendars.some((cal) => Boolean(cal.isDefaultCalendar));
          for (const cal of groupCalendars) {
            registerCalendar(cal, group.name, groupContainsDefault);
          }
        } catch {
          // Skip inaccessible individual groups without failing the whole list
        }
      }),
    );
  }

  // 2. Also fetch /me/calendars to ensure the default and any ungrouped calendars are included
  const flatCalendars = await fetchPaginatedGraphCollection<GraphCalendarItem>(
    'list_calendars',
    `${MS_GRAPH_BASE}/me/calendars?$select=id,name,isDefaultCalendar,canEdit,hexColor,owner&$top=100`,
  );
  for (const cal of flatCalendars) {
    registerCalendar(cal);
  }

  const items = sortCalendarItems(Array.from(byId.values()));
  const finalList =
    items.length > 0
      ? items
      : [
          {
            id: 'primary',
            summary: 'Primary Calendar',
            primary: true,
            group: 'my' as const,
            groupName: 'My Calendars',
            canWrite: true,
            accessRole: 'owner',
          },
        ];

  await saveCachedCalendars('outlook', finalList);
  return finalList;
}

/**
 * Fetch the complete calendar list (both My Calendars and Other Calendars) for a connected provider.
 */
export async function listCalendars(provider: CalendarTarget): Promise<CalendarListItem[]> {
  return provider === 'google' ? listGoogleCalendars() : listOutlookCalendars();
}

function ensureDescriptionWithSourceUrl(event: ExtractedEvent): string {
  const base = (event.description ?? '').trim();
  if (!event.sourceUrl) return base;
  if (base.includes(event.sourceUrl)) return base;
  return base ? `${base}\n\nRegistered via: ${event.sourceUrl}` : `Registered via: ${event.sourceUrl}`;
}

function formatLocalDateYYYYMMDD(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDaysYYYYMMDD(yyyyMmDd: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd);
  if (!match) return yyyyMmDd;
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days);
  return formatLocalDateYYYYMMDD(d);
}

function normalizeEventBounds(event: ExtractedEvent) {
  if (event.isAllDay || !event.startISO) {
    const startDate =
      event.startISO && /^\d{4}-\d{2}-\d{2}$/.test(event.startISO.trim())
        ? event.startISO.trim()
        : formatLocalDateYYYYMMDD(event.startISO ? new Date(event.startISO) : new Date());
    const rawEnd =
      event.endISO && /^\d{4}-\d{2}-\d{2}$/.test(event.endISO.trim())
        ? event.endISO.trim()
        : event.endISO
          ? formatLocalDateYYYYMMDD(new Date(event.endISO))
          : addDaysYYYYMMDD(startDate, 1);
    const endDate = rawEnd > startDate ? rawEnd : addDaysYYYYMMDD(startDate, 1);
    return { isAllDay: true as const, startDate, endDate };
  }

  const parsedStart = new Date(event.startISO);
  const validStart = Number.isNaN(parsedStart.getTime()) ? new Date() : parsedStart;

  let validEnd: Date;
  if (event.endISO) {
    const parsedEnd = new Date(event.endISO);
    validEnd =
      !Number.isNaN(parsedEnd.getTime()) && parsedEnd.getTime() > validStart.getTime()
        ? parsedEnd
        : new Date(validStart.getTime() + 60 * 60 * 1000);
  } else {
    validEnd = new Date(validStart.getTime() + 60 * 60 * 1000);
  }

  return {
    isAllDay: false as const,
    startDateTime: validStart.toISOString(),
    endDateTime: validEnd.toISOString(),
  };
}

function buildGoogleEventBody(
  event: ExtractedEvent,
  reminderMinutes: ReminderMinutes,
): Record<string, unknown> {
  const bounds = normalizeEventBounds(event);
  const payload: Record<string, unknown> = {
    summary: event.title || 'Untitled Event',
    description: ensureDescriptionWithSourceUrl(event),
    reminders:
      reminderMinutes !== null
        ? {
            useDefault: false,
            overrides: [{ method: 'popup', minutes: reminderMinutes }],
          }
        : { useDefault: true },
  };

  if (event.location) {
    payload.location = event.location;
  }

  if (bounds.isAllDay) {
    payload.start = { date: bounds.startDate };
    payload.end = { date: bounds.endDate };
  } else {
    payload.start = { dateTime: bounds.startDateTime, timeZone: event.timezone || 'UTC' };
    payload.end = { dateTime: bounds.endDateTime, timeZone: event.timezone || 'UTC' };
  }

  return payload;
}

function toGraphUtcDateTime(iso: string): string {
  return new Date(iso).toISOString().replace(/\.\d{3}Z$/, '');
}

function buildOutlookEventBody(
  event: ExtractedEvent,
  reminderMinutes: ReminderMinutes,
): Record<string, unknown> {
  const bounds = normalizeEventBounds(event);
  const payload: Record<string, unknown> = {
    subject: event.title || 'Untitled Event',
    body: {
      contentType: 'text',
      content: ensureDescriptionWithSourceUrl(event),
    },
    isAllDay: bounds.isAllDay,
  };

  if (event.location) {
    payload.location = { displayName: event.location };
  }

  if (bounds.isAllDay) {
    payload.start = {
      dateTime: `${bounds.startDate}T00:00:00`,
      timeZone: event.timezone || 'UTC',
    };
    payload.end = {
      dateTime: `${bounds.endDate}T00:00:00`,
      timeZone: event.timezone || 'UTC',
    };
  } else {
    payload.start = {
      dateTime: toGraphUtcDateTime(bounds.startDateTime),
      timeZone: 'UTC',
    };
    payload.end = {
      dateTime: toGraphUtcDateTime(bounds.endDateTime),
      timeZone: 'UTC',
    };
  }

  if (reminderMinutes !== null) {
    payload.isReminderOn = true;
    payload.reminderMinutesBeforeStart = reminderMinutes;
  }

  return payload;
}

export async function createRemoteCalendarEvent(
  provider: CalendarTarget,
  calendarId: string,
  event: ExtractedEvent,
  reminderMinutes: ReminderMinutes,
): Promise<{ remoteEventId: string; calendarUrl: string }> {
  const targetCalId = calendarId || 'primary';

  if (provider === 'google') {
    const endpoint = `${GOOGLE_CALENDAR_BASE}/calendars/${encodeURIComponent(targetCalId)}/events`;
    const response = await authorizedFetch('create_event', 'google', endpoint, {
      method: 'POST',
      body: JSON.stringify(buildGoogleEventBody(event, reminderMinutes)),
    });

    if (!response.ok) {
      await throwClassifiedHttpError('create_event', 'google', response, false);
    }

    const created = (await response.json()) as { id?: string; htmlLink?: string };
    return {
      remoteEventId: created.id || event.submissionId,
      calendarUrl: created.htmlLink || 'https://calendar.google.com/calendar/u/0/r',
    };
  }

  const endpoint =
    targetCalId === 'primary'
      ? `${MS_GRAPH_BASE}/me/events`
      : `${MS_GRAPH_BASE}/me/calendars/${encodeURIComponent(targetCalId)}/events`;

  const response = await authorizedFetch('create_event', 'outlook', endpoint, {
    method: 'POST',
    body: JSON.stringify(buildOutlookEventBody(event, reminderMinutes)),
  });

  if (!response.ok) {
    await throwClassifiedHttpError('create_event', 'outlook', response, false);
  }

  const created = (await response.json()) as { id?: string; webLink?: string };
  return {
    remoteEventId: created.id || event.submissionId,
    calendarUrl: created.webLink || 'https://outlook.live.com/calendar/0/view/month',
  };
}

export async function updateRemoteCalendarEvent(
  provider: CalendarTarget,
  calendarId: string,
  remoteEventId: string,
  event: ExtractedEvent,
  reminderMinutes: ReminderMinutes,
): Promise<{ remoteEventId: string; calendarUrl: string }> {
  const targetCalId = calendarId || 'primary';

  if (provider === 'google') {
    const endpoint = `${GOOGLE_CALENDAR_BASE}/calendars/${encodeURIComponent(targetCalId)}/events/${encodeURIComponent(remoteEventId)}`;
    const response = await authorizedFetch('update_event', 'google', endpoint, {
      method: 'PATCH',
      body: JSON.stringify(buildGoogleEventBody(event, reminderMinutes)),
    });

    if (!response.ok) {
      await throwClassifiedHttpError('update_event', 'google', response, false);
    }

    const updated = (await response.json()) as { id?: string; htmlLink?: string };
    return {
      remoteEventId: updated.id || remoteEventId,
      calendarUrl: updated.htmlLink || 'https://calendar.google.com/calendar/u/0/r',
    };
  }

  const endpoint =
    targetCalId === 'primary'
      ? `${MS_GRAPH_BASE}/me/events/${encodeURIComponent(remoteEventId)}`
      : `${MS_GRAPH_BASE}/me/calendars/${encodeURIComponent(targetCalId)}/events/${encodeURIComponent(remoteEventId)}`;

  const response = await authorizedFetch('update_event', 'outlook', endpoint, {
    method: 'PATCH',
    body: JSON.stringify(buildOutlookEventBody(event, reminderMinutes)),
  });

  if (!response.ok) {
    await throwClassifiedHttpError('update_event', 'outlook', response, false);
  }

  const updated = (await response.json()) as { id?: string; webLink?: string };
  return {
    remoteEventId: updated.id || remoteEventId,
    calendarUrl: updated.webLink || 'https://outlook.live.com/calendar/0/view/month',
  };
}

export async function deleteRemoteCalendarEvent(
  provider: CalendarTarget,
  calendarId: string,
  remoteEventId: string,
): Promise<void> {
  const targetCalId = calendarId || 'primary';

  const endpoint =
    provider === 'google'
      ? `${GOOGLE_CALENDAR_BASE}/calendars/${encodeURIComponent(targetCalId)}/events/${encodeURIComponent(remoteEventId)}`
      : targetCalId === 'primary'
        ? `${MS_GRAPH_BASE}/me/events/${encodeURIComponent(remoteEventId)}`
        : `${MS_GRAPH_BASE}/me/calendars/${encodeURIComponent(targetCalId)}/events/${encodeURIComponent(remoteEventId)}`;

  const response = await authorizedFetch('delete_event', provider, endpoint, { method: 'DELETE' });

  if (!response.ok && response.status !== 404 && response.status !== 410) {
    await throwClassifiedHttpError('delete_event', provider, response, false);
  }
}
