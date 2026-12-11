export type FormPlatform = 'google-forms' | 'microsoft-forms';

export type CalendarTarget = 'google' | 'outlook';

export type EventCategory =
  | 'Hackathon'
  | 'Workshop'
  | 'Networking / Mixer'
  | 'Seminar'
  | 'Event';

export type ReminderMinutes = 15 | 30 | 60 | null;

export type SyncErrorCode =
  | 'NOT_CONNECTED'
  | 'AUTH_EXCHANGE_FAILED'
  | 'ADMIN_CONSENT_BLOCKED'
  | 'TOKEN_EXPIRED'
  | 'NETWORK_OFFLINE'
  | 'UNKNOWN_SYNC_ERROR';

export type CalendarListGroup = 'my' | 'other';

export interface CalendarListItem {
  id: string;
  summary: string;
  primary?: boolean;
  group: CalendarListGroup;
  groupName?: string;
  canWrite: boolean;
  accessRole?: string;
  backgroundColor?: string;
}

export interface ProviderTokenRecord {
  provider: CalendarTarget;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  userEmail: string;
  connectedAt: string;
}

export interface UserSettings {
  enabled: boolean;
  googleAuthenticated: boolean;
  googleAccountEmail?: string;
  googleConnected: boolean;
  googleCalendarId: string;
  outlookAuthenticated: boolean;
  outlookAccountEmail?: string;
  outlookConnected: boolean;
  outlookCalendarId: string;
  preferredCalendar: CalendarTarget;
  reviewBeforeSaving: boolean;
  defaultReminderMinutes: ReminderMinutes;
  onboardingDismissed: boolean;
}

export interface FormQuestionSnapshot {
  label: string;
  description: string;
  inputTypes: string[];
  textValues: string[];
  selectedOptions: string[];
  allOptions: string[];
  hasDateInput: boolean;
  hasTimeInput: boolean;
  hasScaleWidget: boolean;
  dateValue: string | null;
  timeValue: string | null;
}

export interface FormSnapshot {
  platform: FormPlatform;
  url: string;
  title: string;
  description: string;
  questions: FormQuestionSnapshot[];
  /** Static text from form title, description, question labels, and choice labels (excludes user-typed text). */
  staticText: string;
  hasScaleWidgets: boolean;
  isConfirmationPage: boolean;
}

export interface GatekeeperSignal {
  matched: boolean;
  score: number;
  evidence: string[];
}

export interface GatekeeperResult {
  isEventForm: boolean;
  confidenceScore: number;
  signals: {
    temporal: GatekeeperSignal;
    attendeeIdentity: GatekeeperSignal;
    eventSemantics: GatekeeperSignal;
    negativePenalties: GatekeeperSignal;
  };
}

export interface ExtractedEvent {
  submissionId: string;
  title: string;
  eventCategory: EventCategory;
  description: string | null;
  startISO: string | null;
  endISO: string | null;
  isAllDay: boolean;
  timezone: string;
  location: string | null;
  organizerContact: string | null;
  sourcePlatform: FormPlatform;
  sourceUrl: string;
  confidenceScore: number;
  extractedAt: string;
}

export interface StoredPendingEvent extends ExtractedEvent {
  consumed: boolean;
  consumedAt?: string;
}

export interface SessionDraftRecord {
  formKey: string;
  snapshot: FormSnapshot;
  updatedAt: string;
}

export interface SyncedCalendarEvent {
  id: string;
  remoteEventId: string;
  calendarId: string;
  submissionId: string;
  title: string;
  eventCategory: EventCategory;
  description: string | null;
  startISO: string | null;
  endISO: string | null;
  isAllDay: boolean;
  timezone: string;
  location: string | null;
  sourcePlatform: FormPlatform;
  sourceUrl: string;
  targetCalendar: CalendarTarget;
  calendarUrl: string;
  syncedAt: string;
}

export type Form2CalMessage =
  | {
      type: 'ADD_EVENT';
      payload: {
        event: ExtractedEvent;
        targetCalendar: CalendarTarget;
      };
    }
  | {
      type: 'REMOVE_EVENT';
      payload: {
        submissionId: string;
      };
    }
  | {
      type: 'AUTH_CONNECT';
      payload: {
        provider: CalendarTarget;
      };
    }
  | {
      type: 'AUTH_DISCONNECT';
      payload: {
        provider: CalendarTarget;
      };
    }
  | {
      type: 'FETCH_CALENDARS';
      payload: {
        provider: CalendarTarget;
      };
    }
  | {
      type: 'OPEN_OPTIONS';
    }
  | {
      type: 'FORM2CAL_GET_TAB_STATUS';
    }
  | {
      type: 'FORM2CAL_SCAN_TAB';
    }
  | {
      type: 'FORM2CAL_PREVIEW_DRAFT';
    };

export interface SyncEventResponse {
  success: boolean;
  syncedEvent?: SyncedCalendarEvent;
  errorCode?: SyncErrorCode;
  userMessage?: string;
  error?: string;
}

export interface UndoSyncResponse {
  success: boolean;
  error?: string;
}

export interface AuthConnectResponse {
  success: boolean;
  userEmail?: string;
  calendars?: CalendarListItem[];
  errorCode?: SyncErrorCode;
  userMessage?: string;
  error?: string;
}

export interface AuthDisconnectResponse {
  success: boolean;
  error?: string;
}

export interface FetchCalendarsResponse {
  success: boolean;
  calendars?: CalendarListItem[];
  errorCode?: SyncErrorCode;
  error?: string;
}

export interface TabStatusResponse {
  onSupportedForm: boolean;
  platform: FormPlatform | null;
  isTracking: boolean;
  hasDraft: boolean;
  eventTitle?: string;
  confidenceScore?: number;
  skipReason?: string;
}

export interface PreviewDraftResponse {
  success: boolean;
  message?: string;
}
