import type {
  CalendarTarget,
  SyncedCalendarEvent,
  UserSettings,
} from './types';

export const SETTINGS_STORAGE_KEY = 'settings';
export const RECENT_SYNCED_EVENTS_KEY = 'recentSyncedEvents';
export const MAX_RECENT_SYNCED_EVENTS = 5;

export const DEFAULT_SETTINGS: UserSettings = {
  enabled: true,
  googleAuthenticated: false,
  googleConnected: false,
  googleCalendarId: 'primary',
  outlookAuthenticated: false,
  outlookConnected: false,
  outlookCalendarId: 'primary',
  preferredCalendar: 'google',
  reviewBeforeSaving: false,
  defaultReminderMinutes: null,
  onboardingDismissed: false,
};

export async function loadSettings(): Promise<UserSettings> {
  try {
    const data = await browser.storage.sync.get(SETTINGS_STORAGE_KEY);
    const saved = data[SETTINGS_STORAGE_KEY] as Partial<UserSettings> | undefined;
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(partial: Partial<UserSettings>): Promise<UserSettings> {
  const current = await loadSettings();
  const next: UserSettings = {
    ...current,
    ...partial,
  };
  await browser.storage.sync.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
}

/**
 * Determine the active destination calendar from authenticated + enabled account toggles.
 */
export function resolveActiveCalendar(settings: UserSettings): CalendarTarget | null {
  const googleActive = settings.googleAuthenticated && settings.googleConnected;
  const outlookActive = settings.outlookAuthenticated && settings.outlookConnected;

  if (googleActive && !outlookActive) {
    return 'google';
  }
  if (outlookActive && !googleActive) {
    return 'outlook';
  }
  if (googleActive && outlookActive) {
    return settings.preferredCalendar === 'outlook' ? 'outlook' : 'google';
  }
  return null;
}

export function getCalendarIdForTarget(
  settings: UserSettings,
  target: CalendarTarget,
): string {
  const raw = target === 'google' ? settings.googleCalendarId : settings.outlookCalendarId;
  return raw?.trim() || 'primary';
}

export async function loadRecentSyncedEvents(): Promise<SyncedCalendarEvent[]> {
  try {
    const data = await browser.storage.local.get(RECENT_SYNCED_EVENTS_KEY);
    const list = data[RECENT_SYNCED_EVENTS_KEY] as SyncedCalendarEvent[] | undefined;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function clearRecentSyncedEvents(): Promise<void> {
  await browser.storage.local.set({ [RECENT_SYNCED_EVENTS_KEY]: [] });
}
