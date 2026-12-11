import { useCallback, useEffect, useState } from 'react';
import {
  BrandLogo,
  GoogleCalendarIcon,
  OutlookCalendarIcon,
} from '@/components/Icons';
import { OnboardingCard } from '@/components/OnboardingCard';
import {
  DEFAULT_SETTINGS,
  RECENT_SYNCED_EVENTS_KEY,
  SETTINGS_STORAGE_KEY,
  loadRecentSyncedEvents,
  loadSettings,
  saveSettings,
} from '@/utils/settingsStore';
import type {
  PreviewDraftResponse,
  SyncedCalendarEvent,
  TabStatusResponse,
  UserSettings,
} from '@/utils/types';

function formatEventSchedule(event: SyncedCalendarEvent): string {
  if (!event.startISO) return 'Date TBD';
  if (event.isAllDay) {
    return `${event.startISO} · All day`;
  }
  const start = new Date(event.startISO);
  if (Number.isNaN(start.getTime())) return event.startISO;

  const datePart = start.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const startTime = start.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (event.endISO) {
    const end = new Date(event.endISO);
    if (!Number.isNaN(end.getTime())) {
      const endTime = end.toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      });
      return `${datePart} · ${startTime} – ${endTime}`;
    }
  }
  return `${datePart} · ${startTime}`;
}

export default function App() {
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [events, setEvents] = useState<SyncedCalendarEvent[]>([]);
  const [tabStatus, setTabStatus] = useState<TabStatusResponse | null>(null);
  const [scanningTab, setScanningTab] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);

  const queryActiveTab = useCallback(async (action: 'FORM2CAL_GET_TAB_STATUS' | 'FORM2CAL_SCAN_TAB') => {
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs[0];
      if (!activeTab?.id) {
        setTabStatus(null);
        return null;
      }
      const response = (await browser.tabs.sendMessage(activeTab.id, {
        type: action,
      })) as TabStatusResponse | undefined;
      if (response && typeof response === 'object') {
        setTabStatus(response);
        return response;
      }
      setTabStatus(null);
      return null;
    } catch {
      setTabStatus(null);
      return null;
    }
  }, []);

  useEffect(() => {
    void loadSettings().then(setSettings);
    void loadRecentSyncedEvents().then(setEvents);
    void queryActiveTab('FORM2CAL_GET_TAB_STATUS');

    const handleStorageChange = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName === 'sync' && changes[SETTINGS_STORAGE_KEY]?.newValue) {
        setSettings({
          ...DEFAULT_SETTINGS,
          ...(changes[SETTINGS_STORAGE_KEY].newValue as Partial<UserSettings>),
        });
      }
      if (areaName === 'local' && changes[RECENT_SYNCED_EVENTS_KEY]) {
        const nextList = changes[RECENT_SYNCED_EVENTS_KEY].newValue;
        setEvents(Array.isArray(nextList) ? (nextList as SyncedCalendarEvent[]) : []);
      }
    };

    browser.storage.onChanged.addListener(handleStorageChange);
    return () => {
      browser.storage.onChanged.removeListener(handleStorageChange);
    };
  }, [queryActiveTab]);

  const handleScanCurrentTab = async () => {
    setScanningTab(true);
    setScanMessage(null);
    try {
      const res = await queryActiveTab('FORM2CAL_SCAN_TAB');
      if (!res || !res.onSupportedForm) {
        setScanMessage('Open a Google Form or Microsoft Form to scan.');
      } else if (res.isTracking) {
        setScanMessage('Event registration form detected — live banner active.');
      } else {
        setScanMessage(res.skipReason || 'Not detected as an event registration form.');
      }
    } finally {
      setScanningTab(false);
    }
  };

  const handlePreviewCurrentTab = async () => {
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs[0];
      if (!activeTab?.id) return;
      const response = (await browser.tabs.sendMessage(activeTab.id, {
        type: 'FORM2CAL_PREVIEW_DRAFT',
      })) as PreviewDraftResponse | undefined;
      if (response?.success) {
        window.close();
      } else {
        setScanMessage(response?.message || 'Could not open preview on this tab.');
      }
    } catch {
      setScanMessage('Reload the form tab and try again.');
    }
  };

  const handleToggleEnabled = async (checked: boolean) => {
    setSettings((prev) => ({ ...prev, enabled: checked }));
    await saveSettings({ enabled: checked });
  };

  const handleOpenOptions = () => {
    void browser.runtime.openOptionsPage();
  };

  const handleDismissOnboarding = async () => {
    setSettings((prev) => ({ ...prev, onboardingDismissed: true }));
    await saveSettings({ onboardingDismissed: true });
  };

  const hasConnectedCalendar =
    (settings.googleAuthenticated && settings.googleConnected) ||
    (settings.outlookAuthenticated && settings.outlookConnected);
  const isAnyAccountLinked = settings.googleAuthenticated || settings.outlookAuthenticated;

  return (
    <div className="popup-shell">
      <header className="popup-header">
        <div className="popup-brand">
          <BrandLogo size={28} className="popup-logo-svg" />
          <div className="popup-title-wrap">
            <span className="popup-title">CalOnz</span>
            <span className="popup-status">
              <span
                className={`status-dot ${settings.enabled ? 'status-dot--active' : ''}`}
              />
              {settings.enabled ? 'Active' : 'Paused'}
            </span>
          </div>
        </div>

        <div className="popup-header-controls">
          <label className="toggle-switch" title="Enable or pause CalOnz">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => void handleToggleEnabled(e.target.checked)}
              aria-label="Toggle CalOnz active status"
            />
            <span className="toggle-track" />
          </label>

          <button
            type="button"
            className="icon-btn"
            onClick={handleOpenOptions}
            title="Open CalOnz Settings"
            aria-label="Open Settings"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </header>

      <main className="popup-content">
        {!settings.onboardingDismissed && (
          <OnboardingCard
            variant="popup"
            showConnectCta={!isAnyAccountLinked}
            onConnectClick={handleOpenOptions}
            onDismiss={() => void handleDismissOnboarding()}
          />
        )}

        <section className="tab-scan-card" aria-label="Current Tab">
          <div className="tab-scan-row">
            <div className="tab-scan-copy">
              <span className="tab-scan-title">
                {tabStatus?.onSupportedForm
                  ? tabStatus.isTracking
                    ? 'Event form detected'
                    : 'Not an event form'
                  : 'Current tab'}
              </span>
              <span className="tab-scan-sub">
                {scanMessage ??
                  (tabStatus?.onSupportedForm
                    ? tabStatus.isTracking
                      ? tabStatus.eventTitle ||
                        (tabStatus.platform === 'google-forms'
                          ? 'Google Forms'
                          : 'Microsoft Forms')
                      : tabStatus.skipReason ||
                        tabStatus.eventTitle ||
                        'No event date/time detected yet'
                    : 'Navigate to Google Forms or Microsoft Forms')}
              </span>
            </div>
            <div className="tab-scan-actions">
              {tabStatus?.onSupportedForm && tabStatus.isTracking && tabStatus.hasDraft && (
                <button
                  type="button"
                  className="scan-btn scan-btn--primary"
                  onClick={() => void handlePreviewCurrentTab()}
                >
                  Preview
                </button>
              )}
              <button
                type="button"
                className="scan-btn"
                disabled={scanningTab}
                onClick={() => void handleScanCurrentTab()}
              >
                {scanningTab ? 'Scanning…' : 'Scan Tab'}
              </button>
            </div>
          </div>
        </section>

        <div className="section-heading">
          <span>Recent Synced Events</span>
          <span>{events.length} / 5</span>
        </div>

        {events.length === 0 ? (
          <div className="empty-state">
            <p className="empty-title">No synced events yet</p>
            <p className="empty-desc">
              Submit an event registration on Google Forms or Microsoft Forms and it will appear
              here automatically.
            </p>
          </div>
        ) : (
          <div className="event-list">
            {events.map((item) => {
              const sourceClass =
                item.sourcePlatform === 'google-forms' ? 'badge--google' : 'badge--outlook';
              const sourceText =
                item.sourcePlatform === 'google-forms' ? 'Google Form' : 'MS Form';
              const targetClass =
                item.targetCalendar === 'google' ? 'badge--google' : 'badge--outlook';
              const targetText =
                item.targetCalendar === 'google' ? 'Google Cal' : 'Outlook';

              return (
                <article key={item.id} className="event-card">
                  <h2 className="event-title">{item.title}</h2>
                  <div className="event-time">{formatEventSchedule(item)}</div>
                  {item.location && <div className="event-location">{item.location}</div>}
                  <div className="event-card-footer">
                    <div className="badge-group">
                      {item.eventCategory && item.eventCategory !== 'Event' && (
                        <span className="badge badge--category">{item.eventCategory}</span>
                      )}
                      <span className={`badge ${sourceClass}`}>{sourceText}</span>
                      <span className={`badge badge--icon ${targetClass}`}>
                        {item.targetCalendar === 'google' ? (
                          <GoogleCalendarIcon size={12} />
                        ) : (
                          <OutlookCalendarIcon size={12} />
                        )}
                        {targetText}
                      </span>
                    </div>
                    <a
                      className="calendar-link"
                      href={item.calendarUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open in Calendar ↗
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      <footer className="popup-footer">
        <span>
          {hasConnectedCalendar ? 'Auto-sync ready' : 'Connect a calendar to auto-sync'}
        </span>
        <button type="button" className="footer-link" onClick={handleOpenOptions}>
          Settings →
        </button>
      </footer>
    </div>
  );
}
