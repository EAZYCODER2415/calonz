export type FormPlatform = 'google-forms' | 'microsoft-forms';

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
