import { useEffect, useRef, useState } from 'react';
import {
  BrandLogo,
  GoogleCalendarIcon,
  OutlookCalendarIcon,
} from '@/components/Icons';
import { OnboardingCard } from '@/components/OnboardingCard';
import { loadCachedCalendars } from '@/utils/calendarAuth';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  clearRecentSyncedEvents,
  loadSettings,
  resolveActiveCalendar,
  saveSettings,
} from '@/utils/settingsStore';
import type {
  AuthConnectResponse,
  AuthDisconnectResponse,
  CalendarListItem,
  CalendarTarget,
  FetchCalendarsResponse,
  ReminderMinutes,
  UserSettings,
} from '@/utils/types';

const DEFAULT_CALENDAR_OPTION: CalendarListItem = {
  id: 'primary',
  summary: 'Primary Calendar',
  primary: true,
  group: 'my',
  groupName: 'My Calendars',
  canWrite: true,
  accessRole: 'owner',
};

function normalizeCalendarItems(items: CalendarListItem[]): CalendarListItem[] {
  return items.map((cal) => ({
    ...cal,
    group: cal.group ?? (cal.primary ? 'my' : 'other'),
    groupName: cal.groupName ?? (cal.group === 'other' ? 'Other Calendars' : 'My Calendars'),
    canWrite: cal.canWrite ?? true,
  }));
}

function renderGroupedCalendarOptions(calendars: CalendarListItem[]) {
  const normalized = normalizeCalendarItems(calendars);
  const myCalendars = normalized.filter((cal) => cal.group === 'my');
  const otherCalendars = normalized.filter((cal) => cal.group === 'other');

  return (
    <>
      {myCalendars.length > 0 && (
        <optgroup label="My Calendars">
          {myCalendars.map((cal) => (
            <option key={cal.id} value={cal.id} disabled={!cal.canWrite}>
              {cal.canWrite ? cal.summary : `${cal.summary} (Read-only)`}
            </option>
          ))}
        </optgroup>
      )}
      {otherCalendars.length > 0 && (
        <optgroup label="Other Calendars">
          {otherCalendars.map((cal) => (
            <option key={cal.id} value={cal.id} disabled={!cal.canWrite}>
              {cal.canWrite ? cal.summary : `${cal.summary} (Read-only)`}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
}

export default function App() {
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [googleCalendars, setGoogleCalendars] = useState<CalendarListItem[]>([
    DEFAULT_CALENDAR_OPTION,
  ]);
  const [outlookCalendars, setOutlookCalendars] = useState<CalendarListItem[]>([
    DEFAULT_CALENDAR_OPTION,
  ]);

  const [connectingProvider, setConnectingProvider] = useState<CalendarTarget | null>(null);
  const [refreshingProvider, setRefreshingProvider] = useState<CalendarTarget | null>(null);
  const [disconnectModalProvider, setDisconnectModalProvider] = useState<CalendarTarget | null>(
    null,
  );
  const [disconnecting, setDisconnecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [savedVisible, setSavedVisible] = useState(false);
  const [historyCleared, setHistoryCleared] = useState(false);

  const savedTimerRef = useRef<number | undefined>(undefined);

  const flashSaved = () => {
    setSavedVisible(true);
    if (savedTimerRef.current !== undefined) {
      window.clearTimeout(savedTimerRef.current);
    }
    savedTimerRef.current = window.setTimeout(() => setSavedVisible(false), 1600);
  };

  const applyCalendarList = (provider: CalendarTarget, list: CalendarListItem[]) => {
    const normalized = normalizeCalendarItems(list);
    if (provider === 'google') {
      setGoogleCalendars(normalized);
    } else {
      setOutlookCalendars(normalized);
    }
  };

  const fetchCalendarsFor = async (provider: CalendarTarget, showSpinner = false) => {
    if (showSpinner) {
      setRefreshingProvider(provider);
    }
    try {
      const response = (await browser.runtime.sendMessage({
        type: 'FETCH_CALENDARS',
        payload: { provider },
      })) as FetchCalendarsResponse | undefined;

      if (response?.success && response.calendars && response.calendars.length > 0) {
        const normalized = normalizeCalendarItems(response.calendars);
        applyCalendarList(provider, normalized);

        // If the saved calendar is no longer present or is read-only, reset safely to primary
        const currentSettings = await loadSettings();
        const savedId =
          provider === 'google'
            ? currentSettings.googleCalendarId
            : currentSettings.outlookCalendarId;
        const matched = normalized.find((cal) => cal.id === savedId);
        if (savedId !== 'primary' && (!matched || !matched.canWrite)) {
          const fallback = normalized.find((cal) => cal.primary && cal.canWrite)?.id ?? 'primary';
          if (provider === 'google') {
            await persistPartial({ googleCalendarId: fallback });
          } else {
            await persistPartial({ outlookCalendarId: fallback });
          }
        }
      } else if (
        response &&
        !response.success &&
        (response.errorCode === 'NOT_CONNECTED' || response.errorCode === 'TOKEN_EXPIRED')
      ) {
        const providerName = provider === 'google' ? 'Google Calendar' : 'Microsoft Outlook';
        if (provider === 'google') {
          setGoogleCalendars([DEFAULT_CALENDAR_OPTION]);
          await saveSettings({
            googleAuthenticated: false,
            googleAccountEmail: undefined,
            googleConnected: false,
          });
        } else {
          setOutlookCalendars([DEFAULT_CALENDAR_OPTION]);
          await saveSettings({
            outlookAuthenticated: false,
            outlookAccountEmail: undefined,
            outlookConnected: false,
          });
        }
        const refreshed = await loadSettings();
        setSettings(refreshed);
        setAuthError(`Your ${providerName} session is not active on this browser. Click Connect to sign in again.`);
      }
    } catch {
      // Fall back quietly to cached or Primary Calendar option if offline
    } finally {
      if (showSpinner) {
        setRefreshingProvider(null);
      }
    }
  };

  useEffect(() => {
    void loadSettings().then(async (loaded) => {
      setSettings(loaded);
      if (loaded.googleAuthenticated) {
        const cachedGoogle = await loadCachedCalendars('google');
        if (cachedGoogle.length > 0) {
          applyCalendarList('google', cachedGoogle);
        }
        void fetchCalendarsFor('google');
      }
      if (loaded.outlookAuthenticated) {
        const cachedOutlook = await loadCachedCalendars('outlook');
        if (cachedOutlook.length > 0) {
          applyCalendarList('outlook', cachedOutlook);
        }
        void fetchCalendarsFor('outlook');
      }
    });

    const onStorageChange = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName === 'sync' && changes[SETTINGS_STORAGE_KEY]?.newValue) {
        setSettings({
          ...DEFAULT_SETTINGS,
          ...(changes[SETTINGS_STORAGE_KEY].newValue as Partial<UserSettings>),
        });
      }
    };

    browser.storage.onChanged.addListener(onStorageChange);
    return () => {
      browser.storage.onChanged.removeListener(onStorageChange);
      if (savedTimerRef.current !== undefined) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const persistPartial = async (partial: Partial<UserSettings>) => {
    setSettings((prev) => ({ ...prev, ...partial }));
    await saveSettings(partial);
    flashSaved();
  };

  const handleConnect = async (provider: CalendarTarget) => {
    setAuthError(null);
    setConnectingProvider(provider);

    try {
      const response = (await browser.runtime.sendMessage({
        type: 'AUTH_CONNECT',
        payload: { provider },
      })) as AuthConnectResponse | undefined;

      if (response?.success) {
        if (response.calendars && response.calendars.length > 0) {
          applyCalendarList(provider, response.calendars);
        }
        const refreshed = await loadSettings();
        setSettings(refreshed);
        flashSaved();
      } else {
        setAuthError(response?.error || 'Could not complete sign-in. Please try again.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not complete sign-in.');
    } finally {
      setConnectingProvider(null);
    }
  };

  const handleConfirmDisconnect = async () => {
    if (!disconnectModalProvider) return;
    setDisconnecting(true);
    setAuthError(null);

    try {
      const response = (await browser.runtime.sendMessage({
        type: 'AUTH_DISCONNECT',
        payload: { provider: disconnectModalProvider },
      })) as AuthDisconnectResponse | undefined;

      if (response?.success) {
        if (disconnectModalProvider === 'google') {
          setGoogleCalendars([DEFAULT_CALENDAR_OPTION]);
        } else {
          setOutlookCalendars([DEFAULT_CALENDAR_OPTION]);
        }
        const refreshed = await loadSettings();
        setSettings(refreshed);
        flashSaved();
      } else {
        setAuthError(response?.error || 'Could not disconnect account.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not disconnect account.');
    } finally {
      setDisconnecting(false);
      setDisconnectModalProvider(null);
    }
  };

  const handleToggleGoogle = (checked: boolean) => {
    void persistPartial({
      googleConnected: checked,
      preferredCalendar: checked
        ? 'google'
        : settings.outlookAuthenticated && settings.outlookConnected
          ? 'outlook'
          : 'google',
    });
  };

  const handleToggleOutlook = (checked: boolean) => {
    void persistPartial({
      outlookConnected: checked,
      preferredCalendar: checked
        ? 'outlook'
        : settings.googleAuthenticated && settings.googleConnected
          ? 'google'
          : 'outlook',
    });
  };

  const handleReminderChange = (raw: string) => {
    const minutes: ReminderMinutes =
      raw === '15' ? 15 : raw === '30' ? 30 : raw === '60' ? 60 : null;
    void persistPartial({ defaultReminderMinutes: minutes });
  };

  const handleClearHistory = async () => {
    await clearRecentSyncedEvents();
    setHistoryCleared(true);
    window.setTimeout(() => setHistoryCleared(false), 2000);
  };

  const activeCalendar = resolveActiveCalendar(settings);
  const bothConnected = settings.googleAuthenticated && settings.outlookAuthenticated;

  return (
    <main className="options-page">
      <header className="options-header">
        <div className="brand-row">
          <BrandLogo size={38} className="brand-logo" />
          <div>
            <h1 className="header-title">Form2Cal Settings</h1>
            <p className="header-subtitle">
              Connect your calendar and customize how registered events are saved.
            </p>
          </div>
        </div>
        {savedVisible && <span className="saved-pill">Saved ✓</span>}
      </header>

      {authError && (
        <p className="error-banner" role="alert">
          {authError}
        </p>
      )}

      {!settings.onboardingDismissed &&
        !settings.googleAuthenticated &&
        !settings.outlookAuthenticated && (
          <OnboardingCard
            variant="options"
            showConnectCta={false}
            onDismiss={() => void persistPartial({ onboardingDismissed: true })}
          />
        )}

      {/* Card 1: Connected Calendar Accounts */}
      <section className="settings-group" aria-labelledby="heading-accounts">
        <h2 id="heading-accounts" className="group-heading">
          Connected Calendar Accounts
        </h2>
        <div className="settings-card">
          {/* Google Calendar */}
          <div className="setting-row-group">
            <div className="setting-row">
              <div className="setting-left">
                <span className="provider-icon-wrap">
                  <GoogleCalendarIcon size={22} />
                </span>
                <div className="setting-copy">
                  <span className="setting-title-row">
                    <span className="setting-title">Google Calendar</span>
                    {bothConnected && activeCalendar === 'google' && (
                      <span className="active-dest-badge">Default destination</span>
                    )}
                  </span>
                  {settings.googleAuthenticated ? (
                    <span className="account-connected-meta">
                      Connected as{' '}
                      <span className="account-email">
                        {settings.googleAccountEmail || 'Google Account'}
                      </span>
                    </span>
                  ) : (
                    <span className="setting-desc">
                      Automatically add registered events to Google Calendar
                    </span>
                  )}
                </div>
              </div>

              {settings.googleAuthenticated ? (
                <label className="toggle-switch" title="Enable syncing to Google Calendar">
                  <input
                    type="checkbox"
                    checked={settings.googleConnected}
                    onChange={(e) => handleToggleGoogle(e.target.checked)}
                    aria-label="Enable Google Calendar sync"
                  />
                  <span className="toggle-track" />
                </label>
              ) : (
                <button
                  type="button"
                  className="connect-btn"
                  disabled={connectingProvider !== null}
                  onClick={() => void handleConnect('google')}
                >
                  {connectingProvider === 'google' ? 'Connecting…' : 'Connect'}
                </button>
              )}
            </div>

            {settings.googleAuthenticated && (
              <div className="account-controls-row">
                <div className="calendar-picker-group">
                  <label className="compact-label" htmlFor="google-target-cal">
                    Target Calendar
                  </label>
                  <select
                    id="google-target-cal"
                    className="select-input"
                    value={settings.googleCalendarId}
                    onChange={(e) => void persistPartial({ googleCalendarId: e.target.value })}
                  >
                    {renderGroupedCalendarOptions(googleCalendars)}
                  </select>
                  <button
                    type="button"
                    className="icon-refresh-btn"
                    disabled={refreshingProvider === 'google'}
                    onClick={() => void fetchCalendarsFor('google', true)}
                    title="Refresh Google calendar list"
                    aria-label="Refresh Google calendar list"
                  >
                    {refreshingProvider === 'google' ? '…' : '↻'}
                  </button>
                </div>

                <button
                  type="button"
                  className="disconnect-btn"
                  onClick={() => setDisconnectModalProvider('google')}
                >
                  Disconnect
                </button>
              </div>
            )}
          </div>

          {/* Microsoft Outlook */}
          <div className="setting-row-group">
            <div className="setting-row">
              <div className="setting-left">
                <span className="provider-icon-wrap">
                  <OutlookCalendarIcon size={22} />
                </span>
                <div className="setting-copy">
                  <span className="setting-title-row">
                    <span className="setting-title">Microsoft Outlook</span>
                    {bothConnected && activeCalendar === 'outlook' && (
                      <span className="active-dest-badge">Default destination</span>
                    )}
                  </span>
                  {settings.outlookAuthenticated ? (
                    <span className="account-connected-meta">
                      Connected as{' '}
                      <span className="account-email">
                        {settings.outlookAccountEmail || 'Microsoft Account'}
                      </span>
                    </span>
                  ) : (
                    <span className="setting-desc">
                      Automatically add registered events to Outlook Calendar
                    </span>
                  )}
                </div>
              </div>

              {settings.outlookAuthenticated ? (
                <label className="toggle-switch" title="Enable syncing to Microsoft Outlook">
                  <input
                    type="checkbox"
                    checked={settings.outlookConnected}
                    onChange={(e) => handleToggleOutlook(e.target.checked)}
                    aria-label="Enable Microsoft Outlook sync"
                  />
                  <span className="toggle-track" />
                </label>
              ) : (
                <button
                  type="button"
                  className="connect-btn"
                  disabled={connectingProvider !== null}
                  onClick={() => void handleConnect('outlook')}
                >
                  {connectingProvider === 'outlook' ? 'Connecting…' : 'Connect'}
                </button>
              )}
            </div>

            {settings.outlookAuthenticated && (
              <div className="account-controls-row">
                <div className="calendar-picker-group">
                  <label className="compact-label" htmlFor="outlook-target-cal">
                    Target Calendar
                  </label>
                  <select
                    id="outlook-target-cal"
                    className="select-input"
                    value={settings.outlookCalendarId}
                    onChange={(e) => void persistPartial({ outlookCalendarId: e.target.value })}
                  >
                    {renderGroupedCalendarOptions(outlookCalendars)}
                  </select>
                  <button
                    type="button"
                    className="icon-refresh-btn"
                    disabled={refreshingProvider === 'outlook'}
                    onClick={() => void fetchCalendarsFor('outlook', true)}
                    title="Refresh Outlook calendar list"
                    aria-label="Refresh Outlook calendar list"
                  >
                    {refreshingProvider === 'outlook' ? '…' : '↻'}
                  </button>
                </div>

                <button
                  type="button"
                  className="disconnect-btn"
                  onClick={() => setDisconnectModalProvider('outlook')}
                >
                  Disconnect
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Card 2: Submission Experience */}
      <section className="settings-group" aria-labelledby="heading-submission">
        <h2 id="heading-submission" className="group-heading">
          Submission Experience
        </h2>
        <div className="settings-card">
          <div className="setting-row-group">
            <div className="setting-row">
              <div className="setting-copy">
                <span className="setting-title">Show work before submission</span>
                <span className="setting-desc">
                  Review and edit parsed event details before saving to your calendar
                </span>
              </div>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={settings.reviewBeforeSaving}
                  onChange={(e) => void persistPartial({ reviewBeforeSaving: e.target.checked })}
                  aria-label="Show work before submission"
                />
                <span className="toggle-track" />
              </label>
            </div>
          </div>

          <div className="setting-row-group">
            <div className="setting-row">
              <div className="setting-copy">
                <label className="setting-title" htmlFor="default-reminder-select">
                  Default Event Reminder
                </label>
                <span className="setting-desc">
                  Choose when your calendar should notify you before an event starts
                </span>
              </div>
              <select
                id="default-reminder-select"
                className="select-input"
                value={settings.defaultReminderMinutes === null ? 'default' : String(settings.defaultReminderMinutes)}
                onChange={(e) => handleReminderChange(e.target.value)}
              >
                <option value="default">Use calendar default</option>
                <option value="15">15 minutes before</option>
                <option value="30">30 minutes before</option>
                <option value="60">1 hour before</option>
              </select>
            </div>
          </div>
        </div>
      </section>

      {/* Card 3: Data & Privacy */}
      <section className="settings-group" aria-labelledby="heading-privacy">
        <h2 id="heading-privacy" className="group-heading">
          Data &amp; Privacy
        </h2>
        <div className="settings-card">
          <div className="setting-row-group">
            <div className="setting-row">
              <div className="setting-copy">
                <span className="setting-title">Sync history</span>
                <span className="setting-desc">
                  Clear the list of recently synced events shown in the Form2Cal popup
                </span>
              </div>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => void handleClearHistory()}
              >
                {historyCleared ? 'Cleared ✓' : 'Clear sync history'}
              </button>
            </div>
          </div>

          <p className="privacy-note">
            Form detection runs locally in your browser. Event details are only sent to your
            chosen calendar when a registration form is submitted.
          </p>
        </div>
      </section>

      {/* Disconnect Confirmation Modal */}
      {disconnectModalProvider && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="disconnect-modal-title"
        >
          <div className="modal-card">
            <div className="modal-top">
              <div className="modal-brand">
                <span className="provider-icon-wrap">
                  {disconnectModalProvider === 'google' ? (
                    <GoogleCalendarIcon size={22} />
                  ) : (
                    <OutlookCalendarIcon size={22} />
                  )}
                </span>
                <div>
                  <h3 id="disconnect-modal-title" className="modal-title">
                    Are You Sure?
                  </h3>
                  <p className="modal-sub">
                    Disconnect{' '}
                    {disconnectModalProvider === 'google'
                      ? 'Google Calendar'
                      : 'Microsoft Outlook'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="modal-close"
                disabled={disconnecting}
                onClick={() => setDisconnectModalProvider(null)}
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <p className="modal-body">
              Form2Cal will stop syncing new form submissions to{' '}
              <strong>
                {disconnectModalProvider === 'google' ? 'Google Calendar' : 'Microsoft Outlook'}
              </strong>{' '}
              and clear your local authentication tokens from this browser. Events already saved on
              your calendar will not be affected.
            </p>

            <div className="modal-actions">
              <button
                type="button"
                className="secondary-btn"
                disabled={disconnecting}
                onClick={() => setDisconnectModalProvider(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="danger-solid-btn"
                disabled={disconnecting}
                onClick={() => void handleConfirmDisconnect()}
              >
                {disconnecting ? 'Disconnecting…' : 'Yes, Disconnect'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
