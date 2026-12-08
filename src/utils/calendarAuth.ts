import type {
  CalendarListItem,
  CalendarTarget,
  ExtractedEvent,
  ProviderTokenRecord,
  ReminderMinutes,
} from './types';

const OAUTH_TOKENS_KEY = 'oauthTokens';
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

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

function getProviderConfig(provider: CalendarTarget) {
  if (provider === 'google') {
    const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
    const tokenEndpoint =
      (import.meta.env.VITE_GOOGLE_TOKEN_PROXY_URL ?? '').trim() ||
      GOOGLE_DEFAULT_TOKEN_ENDPOINT;

    if (!clientId) {
      throw new Error(
        'Google Calendar sign-in is not configured yet. Add VITE_GOOGLE_CLIENT_ID to your .env file and rebuild the extension.',
      );
    }

    return {
      clientId,
      authEndpoint: GOOGLE_AUTH_ENDPOINT,
      tokenEndpoint,
      scopes: GOOGLE_SCOPES,
      redirectUri: browser.identity.getRedirectURL('google'),
    };
  }

  const clientId = (import.meta.env.VITE_MICROSOFT_CLIENT_ID ?? '').trim();
  const tenant = (import.meta.env.VITE_MICROSOFT_TENANT_ID ?? '').trim() || 'common';

  if (!clientId) {
    throw new Error(
      'Microsoft Outlook sign-in is not configured yet. Add VITE_MICROSOFT_CLIENT_ID to your .env file and rebuild the extension.',
    );
  }

  return {
    clientId,
    authEndpoint: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
    tokenEndpoint: `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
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

async function parseErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const json = (await response.json()) as {
      error?: string | { message?: string };
      error_description?: string;
      message?: string;
    };
    if (typeof json.error_description === 'string' && json.error_description) {
      return json.error_description;
    }
    if (typeof json.error === 'object' && json.error?.message) {
      return json.error.message;
    }
    if (typeof json.message === 'string' && json.message) {
      return json.message;
    }
    if (typeof json.error === 'string' && json.error) {
      return json.error;
    }
  } catch {
    // Ignore non-JSON bodies
  }
  return `${fallback} (HTTP ${response.status})`;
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

  const response = await fetch(config.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!response.ok) {
    const msg = await parseErrorMessage(response, 'Sign-in failed while exchanging auth code');
    throw new Error(msg);
  }

  const payload = (await response.json()) as OAuthTokenResponse;
  if (!payload.access_token) {
    throw new Error(payload.error_description || 'No access token returned by provider.');
  }

  const expiresInSec = Number(payload.expires_in ?? 3600);
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? null,
    expiresAt: Date.now() + Math.max(60, expiresInSec) * 1000,
  };
}

export async function refreshProviderToken(
  provider: CalendarTarget,
): Promise<ProviderTokenRecord> {
  const existing = await getStoredToken(provider);
  if (!existing?.refreshToken) {
    await clearProviderToken(provider);
    throw new Error(
      `Your ${provider === 'google' ? 'Google Calendar' : 'Microsoft Outlook'} session expired. Please reconnect in Settings.`,
    );
  }

  const config = getProviderConfig(provider);
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: config.clientId,
    refresh_token: existing.refreshToken,
  });

  if (provider === 'outlook') {
    body.set('scope', config.scopes);
  }

  const response = await fetch(config.tokenEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!response.ok) {
    await clearProviderToken(provider);
    throw new Error(
      `Your ${provider === 'google' ? 'Google Calendar' : 'Microsoft Outlook'} session expired. Please reconnect in Settings.`,
    );
  }

  const payload = (await response.json()) as OAuthTokenResponse;
  if (!payload.access_token) {
    await clearProviderToken(provider);
    throw new Error('Could not refresh calendar access token. Please reconnect in Settings.');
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
    throw new Error(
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

  let response = await fetch(url, {
    ...init,
    headers: buildHeaders(token),
  });

  if (response.status === 401) {
    const refreshed = await refreshProviderToken(provider);
    token = refreshed.accessToken;
    response = await fetch(url, {
      ...init,
      headers: buildHeaders(token),
    });
  }

  return response;
}

/**
 * Launch interactive OAuth 2.0 PKCE authentication via chrome.identity.launchWebAuthFlow.
 */
export async function connectCalendarProvider(provider: CalendarTarget): Promise<{
  userEmail: string;
  calendars: CalendarListItem[];
}> {
  const config = getProviderConfig(provider);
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
  const redirectResponseUrl = await browser.identity.launchWebAuthFlow({
    url: authUrl,
    interactive: true,
  });

  if (!redirectResponseUrl) {
    throw new Error('Sign-in was cancelled.');
  }

  const parsedCallback = new URL(redirectResponseUrl);
  const callbackError = parsedCallback.searchParams.get('error');
  if (callbackError) {
    const desc = parsedCallback.searchParams.get('error_description') || callbackError;
    throw new Error(`Sign-in declined: ${desc}`);
  }

  const returnedState = parsedCallback.searchParams.get('state');
  const authCode = parsedCallback.searchParams.get('code');

  if (!returnedState || returnedState !== state) {
    throw new Error('Sign-in verification failed (state mismatch). Please try again.');
  }
  if (!authCode) {
    throw new Error('No authorization code was returned. Please try again.');
  }

  const tokenResult = await exchangeAuthCodeForTokens(provider, authCode, codeVerifier);

  // Temporarily persist token so listCalendars & profile lookup can use authorizedFetch
  await saveProviderToken({
    provider,
    accessToken: tokenResult.accessToken,
    refreshToken: tokenResult.refreshToken,
    expiresAt: tokenResult.expiresAt,
    userEmail: '',
    connectedAt: new Date().toISOString(),
  });

  try {
    const [userEmail, calendars] = await Promise.all([
      fetchUserEmail(provider),
      listCalendars(provider),
    ]);

    await saveProviderToken({
      provider,
      accessToken: tokenResult.accessToken,
      refreshToken: tokenResult.refreshToken,
      expiresAt: tokenResult.expiresAt,
      userEmail,
      connectedAt: new Date().toISOString(),
    });

    return { userEmail, calendars };
  } catch (err) {
    await clearProviderToken(provider);
    throw err;
  }
}

export async function disconnectCalendarProvider(provider: CalendarTarget): Promise<void> {
  const existing = await getStoredToken(provider);
  await clearProviderToken(provider);

  if (provider === 'google' && existing?.accessToken) {
    try {
      await fetch(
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
      'google',
      `${GOOGLE_CALENDAR_BASE}/calendars/primary`,
    );
    if (response.ok) {
      const json = (await response.json()) as { id?: string; summary?: string };
      if (json.id && json.id.includes('@')) {
        return json.id;
      }
      if (json.summary) return json.summary;
    }
    return 'Google Account';
  }

  const response = await authorizedFetch(
    'outlook',
    `${MS_GRAPH_BASE}/me?$select=mail,userPrincipalName`,
  );
  if (response.ok) {
    const json = (await response.json()) as { mail?: string; userPrincipalName?: string };
    return json.mail || json.userPrincipalName || 'Microsoft Account';
  }
  return 'Microsoft Account';
}

export async function listCalendars(provider: CalendarTarget): Promise<CalendarListItem[]> {
  if (provider === 'google') {
    const response = await authorizedFetch(
      'google',
      `${GOOGLE_CALENDAR_BASE}/users/me/calendarList?minAccessRole=writer`,
    );
    if (!response.ok) {
      throw new Error(await parseErrorMessage(response, 'Could not load Google calendars'));
    }

    const json = (await response.json()) as {
      items?: Array<{ id?: string; summary?: string; primary?: boolean }>;
    };

    const items: CalendarListItem[] = [];
    for (const cal of json.items ?? []) {
      if (!cal.id) continue;
      items.push({
        id: cal.primary ? 'primary' : cal.id,
        summary: cal.primary ? 'Primary Calendar' : cal.summary || cal.id,
        primary: Boolean(cal.primary),
      });
    }

    items.sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));
    return items.length > 0 ? items : [{ id: 'primary', summary: 'Primary Calendar', primary: true }];
  }

  const response = await authorizedFetch(
    'outlook',
    `${MS_GRAPH_BASE}/me/calendars?$select=id,name,isDefaultCalendar,canEdit`,
  );
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Could not load Outlook calendars'));
  }

  const json = (await response.json()) as {
    value?: Array<{ id?: string; name?: string; isDefaultCalendar?: boolean; canEdit?: boolean }>;
  };

  const items: CalendarListItem[] = [];
  for (const cal of json.value ?? []) {
    if (!cal.id || cal.canEdit === false) continue;
    items.push({
      id: cal.isDefaultCalendar ? 'primary' : cal.id,
      summary: cal.isDefaultCalendar ? 'Primary Calendar' : cal.name || 'Calendar',
      primary: Boolean(cal.isDefaultCalendar),
    });
  }

  items.sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)));
  return items.length > 0 ? items : [{ id: 'primary', summary: 'Primary Calendar', primary: true }];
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
      event.startISO && /^\d{4}-\d{2}-\d{2}/.test(event.startISO)
        ? event.startISO.slice(0, 10)
        : formatLocalDateYYYYMMDD(event.startISO ? new Date(event.startISO) : new Date());
    const rawEnd =
      event.endISO && /^\d{4}-\d{2}-\d{2}/.test(event.endISO)
        ? event.endISO.slice(0, 10)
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
    const response = await authorizedFetch('google', endpoint, {
      method: 'POST',
      body: JSON.stringify(buildGoogleEventBody(event, reminderMinutes)),
    });

    if (!response.ok) {
      throw new Error(await parseErrorMessage(response, 'Could not add event to Google Calendar'));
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

  const response = await authorizedFetch('outlook', endpoint, {
    method: 'POST',
    body: JSON.stringify(buildOutlookEventBody(event, reminderMinutes)),
  });

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Could not add event to Outlook Calendar'));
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
    const response = await authorizedFetch('google', endpoint, {
      method: 'PATCH',
      body: JSON.stringify(buildGoogleEventBody(event, reminderMinutes)),
    });

    if (!response.ok) {
      throw new Error(await parseErrorMessage(response, 'Could not update Google Calendar event'));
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

  const response = await authorizedFetch('outlook', endpoint, {
    method: 'PATCH',
    body: JSON.stringify(buildOutlookEventBody(event, reminderMinutes)),
  });

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Could not update Outlook Calendar event'));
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

  const response = await authorizedFetch(provider, endpoint, { method: 'DELETE' });

  // 204 No Content, 404 Not Found, and 410 Gone all mean the event is no longer on the calendar
  if (!response.ok && response.status !== 404 && response.status !== 410) {
    throw new Error(
      await parseErrorMessage(
        response,
        `Could not remove event from ${provider === 'google' ? 'Google' : 'Outlook'} Calendar`,
      ),
    );
  }
}
