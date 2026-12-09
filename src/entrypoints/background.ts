import {
  classifyCalendarError,
  connectCalendarProvider,
  createRemoteCalendarEvent,
  deleteRemoteCalendarEvent,
  disconnectCalendarProvider,
  listCalendars,
  updateRemoteCalendarEvent,
} from '@/utils/calendarAuth';
import {
  MAX_RECENT_SYNCED_EVENTS,
  RECENT_SYNCED_EVENTS_KEY,
  getCalendarIdForTarget,
  loadRecentSyncedEvents,
  loadSettings,
  saveSettings,
} from '@/utils/settingsStore';
import type {
  AuthConnectResponse,
  AuthDisconnectResponse,
  CalendarTarget,
  ExtractedEvent,
  FetchCalendarsResponse,
  Form2CalMessage,
  SyncedCalendarEvent,
  SyncEventResponse,
  UndoSyncResponse,
} from '@/utils/types';

async function handleAddOrUpdateEvent(
  event: ExtractedEvent,
  targetCalendar: CalendarTarget,
): Promise<SyncEventResponse> {
  const settings = await loadSettings();
  const calendarId = getCalendarIdForTarget(settings, targetCalendar);
  const reminderMinutes = settings.defaultReminderMinutes;

  const existingList = await loadRecentSyncedEvents();
  const previousSynced = existingList.find((item) => item.submissionId === event.submissionId);

  let remoteResult: { remoteEventId: string; calendarUrl: string };
  let isUpdate = false;

  if (
    previousSynced &&
    previousSynced.remoteEventId &&
    previousSynced.targetCalendar === targetCalendar &&
    previousSynced.calendarId === calendarId
  ) {
    isUpdate = true;
    remoteResult = await updateRemoteCalendarEvent(
      targetCalendar,
      calendarId,
      previousSynced.remoteEventId,
      event,
      reminderMinutes,
    );
  } else {
    if (previousSynced?.remoteEventId) {
      try {
        await deleteRemoteCalendarEvent(
          previousSynced.targetCalendar,
          previousSynced.calendarId || 'primary',
          previousSynced.remoteEventId,
        );
      } catch {
        // Proceed with creating the replacement event even if old cleanup fails
      }
    }

    remoteResult = await createRemoteCalendarEvent(
      targetCalendar,
      calendarId,
      event,
      reminderMinutes,
    );
  }

  const syncedEvent: SyncedCalendarEvent = {
    id: `${targetCalendar}-${remoteResult.remoteEventId}`,
    remoteEventId: remoteResult.remoteEventId,
    calendarId,
    submissionId: event.submissionId,
    title: event.title || 'Untitled Event',
    eventCategory: event.eventCategory || 'Event',
    description: event.description,
    startISO: event.startISO,
    endISO: event.endISO,
    isAllDay: event.isAllDay,
    timezone: event.timezone,
    location: event.location,
    sourcePlatform: event.sourcePlatform,
    sourceUrl: event.sourceUrl,
    targetCalendar,
    calendarUrl: remoteResult.calendarUrl,
    syncedAt: new Date().toISOString(),
  };

  const deduped = existingList.filter((item) => item.submissionId !== syncedEvent.submissionId);
  const updated = [syncedEvent, ...deduped].slice(0, MAX_RECENT_SYNCED_EVENTS);
  await browser.storage.local.set({
    [RECENT_SYNCED_EVENTS_KEY]: updated,
    pendingEvent: {
      ...event,
      consumed: true,
      consumedAt: syncedEvent.syncedAt,
    },
  });

  console.log('[Form2Cal] Calendar event synced:', {
    action: isUpdate ? 'updated' : 'created',
    title: syncedEvent.title,
    eventCategory: syncedEvent.eventCategory,
    targetCalendar: syncedEvent.targetCalendar,
    calendarId: syncedEvent.calendarId,
    startISO: syncedEvent.startISO,
    endISO: syncedEvent.endISO,
    syncedAt: syncedEvent.syncedAt,
  });

  return {
    success: true,
    syncedEvent,
  };
}

async function handleRemoveEvent(submissionId: string): Promise<UndoSyncResponse> {
  const existing = await loadRecentSyncedEvents();
  const target = existing.find((item) => item.submissionId === submissionId);

  if (target?.remoteEventId) {
    await deleteRemoteCalendarEvent(
      target.targetCalendar,
      target.calendarId || 'primary',
      target.remoteEventId,
    );
  }

  const updated = existing.filter((item) => item.submissionId !== submissionId);
  await browser.storage.local.set({ [RECENT_SYNCED_EVENTS_KEY]: updated });

  console.log('[Form2Cal] Calendar event removed (Undo):', {
    submissionId,
    title: target?.title ?? null,
    targetCalendar: target?.targetCalendar ?? null,
  });

  return { success: true };
}

async function handleAuthConnect(provider: CalendarTarget): Promise<AuthConnectResponse> {
  const { userEmail, calendars } = await connectCalendarProvider(provider);

  if (provider === 'google') {
    await saveSettings({
      googleAuthenticated: true,
      googleAccountEmail: userEmail,
      googleConnected: true,
      googleCalendarId: 'primary',
      preferredCalendar: 'google',
    });
  } else {
    await saveSettings({
      outlookAuthenticated: true,
      outlookAccountEmail: userEmail,
      outlookConnected: true,
      outlookCalendarId: 'primary',
      preferredCalendar: 'outlook',
    });
  }

  return {
    success: true,
    userEmail,
    calendars,
  };
}

async function handleAuthDisconnect(provider: CalendarTarget): Promise<AuthDisconnectResponse> {
  await disconnectCalendarProvider(provider);
  const current = await loadSettings();

  if (provider === 'google') {
    await saveSettings({
      googleAuthenticated: false,
      googleAccountEmail: undefined,
      googleConnected: false,
      googleCalendarId: 'primary',
      preferredCalendar:
        current.outlookAuthenticated && current.outlookConnected ? 'outlook' : 'google',
    });
  } else {
    await saveSettings({
      outlookAuthenticated: false,
      outlookAccountEmail: undefined,
      outlookConnected: false,
      outlookCalendarId: 'primary',
      preferredCalendar:
        current.googleAuthenticated && current.googleConnected ? 'google' : 'outlook',
    });
  }

  return { success: true };
}

async function handleFetchCalendars(provider: CalendarTarget): Promise<FetchCalendarsResponse> {
  const calendars = await listCalendars(provider);
  return { success: true, calendars };
}

export default defineBackground(() => {
  const enableSessionStorageForContentScripts = async () => {
    try {
      if (browser.storage?.session?.setAccessLevel) {
        await browser.storage.session.setAccessLevel({
          accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS',
        });
      }
    } catch {
      // Ignore if unsupported in the current browser build
    }
  };

  void enableSessionStorageForContentScripts();

  browser.runtime.onInstalled.addListener(() => {
    void enableSessionStorageForContentScripts();
  });

  browser.runtime.onStartup.addListener(() => {
    void enableSessionStorageForContentScripts();
  });

  browser.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    const msg = message as Form2CalMessage | undefined;
    if (!msg || typeof msg !== 'object' || !('type' in msg)) {
      return undefined;
    }

    if (msg.type === 'OPEN_OPTIONS') {
      void browser.runtime.openOptionsPage();
      sendResponse({ success: true });
      return undefined;
    }

    if (msg.type === 'ADD_EVENT') {
      void handleAddOrUpdateEvent(msg.payload.event, msg.payload.targetCalendar)
        .then((res) => sendResponse(res))
        .catch((err) => {
          const classified = classifyCalendarError(err);
          console.warn('[Form2Cal Background] ADD_EVENT failed:', {
            code: classified.code,
            message: classified.userMessage,
          });
          sendResponse({
            success: false,
            errorCode: classified.code,
            userMessage: classified.userMessage,
            error: classified.userMessage,
          } satisfies SyncEventResponse);
        });
      return true;
    }

    if (msg.type === 'REMOVE_EVENT') {
      void handleRemoveEvent(msg.payload.submissionId)
        .then((res) => sendResponse(res))
        .catch((err) => {
          const classified = classifyCalendarError(err);
          console.warn('[Form2Cal Background] REMOVE_EVENT failed:', {
            code: classified.code,
            message: classified.userMessage,
          });
          sendResponse({
            success: false,
            error: classified.userMessage,
          } satisfies UndoSyncResponse);
        });
      return true;
    }

    if (msg.type === 'AUTH_CONNECT') {
      void handleAuthConnect(msg.payload.provider)
        .then((res) => sendResponse(res))
        .catch((err) => {
          const classified = classifyCalendarError(err);
          console.warn('[Form2Cal Background] AUTH_CONNECT failed:', {
            provider: msg.payload.provider,
            code: classified.code,
            message: classified.userMessage,
          });
          sendResponse({
            success: false,
            errorCode: classified.code,
            userMessage: classified.userMessage,
            error: classified.userMessage,
          } satisfies AuthConnectResponse);
        });
      return true;
    }

    if (msg.type === 'AUTH_DISCONNECT') {
      void handleAuthDisconnect(msg.payload.provider)
        .then((res) => sendResponse(res))
        .catch((err) => {
          const classified = classifyCalendarError(err);
          sendResponse({
            success: false,
            error: classified.userMessage,
          } satisfies AuthDisconnectResponse);
        });
      return true;
    }

    if (msg.type === 'FETCH_CALENDARS') {
      void handleFetchCalendars(msg.payload.provider)
        .then((res) => sendResponse(res))
        .catch((err) => {
          const classified = classifyCalendarError(err);
          sendResponse({
            success: false,
            errorCode: classified.code,
            error: classified.userMessage,
          } satisfies FetchCalendarsResponse);
        });
      return true;
    }

    return undefined;
  });
});
