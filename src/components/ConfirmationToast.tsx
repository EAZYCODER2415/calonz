import { useEffect, useRef, useState } from 'react';
import {
  BrandLogo,
  GoogleCalendarIcon,
  OutlookCalendarIcon,
} from '@/components/Icons';
import { downloadIcsFile } from '@/utils/icsExporter';
import type {
  CalendarTarget,
  EventCategory,
  ExtractedEvent,
  SyncErrorCode,
  SyncEventResponse,
  UndoSyncResponse,
} from '@/utils/types';

function getCategoryClass(category: EventCategory | undefined): string {
  switch (category) {
    case 'Hackathon':
      return 'f2c-cat-pill--hackathon';
    case 'Workshop':
      return 'f2c-cat-pill--workshop';
    case 'Networking / Mixer':
      return 'f2c-cat-pill--networking';
    case 'Seminar':
      return 'f2c-cat-pill--seminar';
    default:
      return '';
  }
}

export interface ConfirmationToastProps {
  event: ExtractedEvent;
  defaultTarget: CalendarTarget;
  reviewBeforeSaving: boolean;
  onBack?: () => void;
  onDismiss: () => void;
}

type ToastViewState = 'review' | 'saving' | 'saved' | 'removed' | 'error';

interface SyncErrorState {
  code: SyncErrorCode;
  message: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDateInputLocal(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatDateTimeInputLocal(date: Date): string {
  return `${formatDateInputLocal(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function toLocalDateInput(iso: string | null, subtractOneDay = false): string {
  if (!iso) return formatDateInputLocal(new Date());
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (dateOnly) {
    const d = new Date(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3]) + (subtractOneDay ? -1 : 0),
    );
    return formatDateInputLocal(d);
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return formatDateInputLocal(new Date());
  if (subtractOneDay) {
    parsed.setDate(parsed.getDate() - 1);
  }
  return formatDateInputLocal(parsed);
}

function toLocalDateTimeInput(
  iso: string | null,
  fallbackOffsetHours = 0,
  fallbackBaseIso: string | null = null,
): string {
  const sourceIso = iso ?? fallbackBaseIso;
  if (!sourceIso) {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1 + fallbackOffsetHours);
    return formatDateTimeInputLocal(d);
  }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(sourceIso.trim());
  if (dateOnly) {
    const d = new Date(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3]),
      9 + fallbackOffsetHours,
      0,
    );
    return formatDateTimeInputLocal(d);
  }
  const parsed = new Date(sourceIso);
  if (Number.isNaN(parsed.getTime())) {
    const d = new Date();
    d.setHours(d.getHours() + fallbackOffsetHours);
    return formatDateTimeInputLocal(d);
  }
  if (!iso && fallbackOffsetHours !== 0) {
    parsed.setHours(parsed.getHours() + fallbackOffsetHours);
  }
  return formatDateTimeInputLocal(parsed);
}

function addOneDayYYYYMMDD(yyyyMmDd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd);
  if (!m) return yyyyMmDd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  return formatDateInputLocal(d);
}

function formatCompactSchedule(event: ExtractedEvent): string {
  if (!event.startISO) return 'Date TBD';
  if (event.isAllDay) {
    return `${event.startISO} · All day`;
  }
  const start = new Date(event.startISO);
  if (Number.isNaN(start.getTime())) return event.startISO;

  const dateStr = start.toLocaleDateString(undefined, {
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
      return `${dateStr} · ${startTime} – ${endTime}`;
    }
  }
  return `${dateStr} · ${startTime}`;
}

export function ConfirmationToast({
  event,
  defaultTarget,
  reviewBeforeSaving,
  onBack,
  onDismiss,
}: ConfirmationToastProps) {
  const [title, setTitle] = useState(event.title);
  const [isAllDay, setIsAllDay] = useState(event.isAllDay);
  const [startValue, setStartValue] = useState(() =>
    event.isAllDay ? toLocalDateInput(event.startISO) : toLocalDateTimeInput(event.startISO, 0),
  );
  const [endValue, setEndValue] = useState(() =>
    event.isAllDay
      ? toLocalDateInput(event.endISO ?? event.startISO, Boolean(event.endISO))
      : toLocalDateTimeInput(event.endISO, 1, event.startISO),
  );
  const [location, setLocation] = useState(event.location ?? '');
  const [targetCalendar, setTargetCalendar] = useState<CalendarTarget>(defaultTarget);

  const [viewState, setViewState] = useState<ToastViewState>(
    reviewBeforeSaving ? 'review' : 'saving',
  );
  const [previousCompactState, setPreviousCompactState] = useState<'saved' | 'removed' | null>(
    null,
  );
  const [hasSavedOnce, setHasSavedOnce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [icsDownloaded, setIcsDownloaded] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<SyncErrorState | null>(null);
  const autoTriggeredRef = useRef(false);

  const buildEditedEvent = (): ExtractedEvent => {
    let startISO: string | null = null;
    let endISO: string | null = null;

    if (isAllDay) {
      startISO = startValue || formatDateInputLocal(new Date());
      const inclusiveEnd = endValue && endValue >= startISO ? endValue : startISO;
      endISO = addOneDayYYYYMMDD(inclusiveEnd);
    } else {
      const parsedStart = startValue ? new Date(startValue) : null;
      const parsedEnd = endValue ? new Date(endValue) : null;
      const validStart = parsedStart && !Number.isNaN(parsedStart.getTime()) ? parsedStart : null;
      const validEnd =
        parsedEnd && !Number.isNaN(parsedEnd.getTime())
          ? validStart && parsedEnd.getTime() <= validStart.getTime()
            ? new Date(validStart.getTime() + 60 * 60 * 1000)
            : parsedEnd
          : validStart
            ? new Date(validStart.getTime() + 60 * 60 * 1000)
            : null;
      startISO = validStart ? validStart.toISOString() : null;
      endISO = validEnd ? validEnd.toISOString() : null;
    }

    return {
      ...event,
      title: title.trim() || 'Untitled Event',
      startISO,
      endISO,
      isAllDay,
      location: location.trim() || null,
    };
  };

  const dispatchAddEvent = async (payloadEvent: ExtractedEvent, target: CalendarTarget) => {
    setBusy(true);
    setErrorMsg(null);
    setSyncError(null);
    if (viewState !== 'review') {
      setViewState('saving');
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setSyncError({
        code: 'NETWORK_OFFLINE',
        message:
          'You appear to be offline — download the .ics file now to add this event manually.',
      });
      setViewState('error');
      setBusy(false);
      return;
    }

    try {
      const response = (await browser.runtime.sendMessage({
        type: 'ADD_EVENT',
        payload: {
          event: payloadEvent,
          targetCalendar: target,
        },
      })) as SyncEventResponse | undefined;

      if (response?.success) {
        const triggerMode = reviewBeforeSaving || hasSavedOnce ? 'manual' : 'auto';
        console.log(`[CalOnz] Event added to ${target} calendar (${triggerMode}):`, {
          title: payloadEvent.title,
          eventCategory: payloadEvent.eventCategory,
          startISO: payloadEvent.startISO,
          endISO: payloadEvent.endISO,
          location: payloadEvent.location,
          targetCalendar: target,
          calendarUrl: response.syncedEvent?.calendarUrl ?? null,
        });
        setHasSavedOnce(true);
        setPreviousCompactState('saved');
        setViewState('saved');
      } else if (response?.errorCode === 'NOT_CONNECTED') {
        setViewState('review');
        setErrorMsg(
          response.userMessage ||
            response.error ||
            'Calendar account is not connected. Connect your account in Settings first.',
        );
      } else {
        setSyncError({
          code: response?.errorCode ?? 'UNKNOWN_SYNC_ERROR',
          message:
            response?.userMessage ||
            response?.error ||
            "Couldn't save directly to your calendar right now — download the .ics file instead.",
        });
        setViewState('error');
      }
    } catch {
      setSyncError({
        code:
          typeof navigator !== 'undefined' && navigator.onLine === false
            ? 'NETWORK_OFFLINE'
            : 'UNKNOWN_SYNC_ERROR',
        message:
          typeof navigator !== 'undefined' && navigator.onLine === false
            ? 'You appear to be offline — download the .ics file now to add this event manually.'
            : "Couldn't save directly to your calendar right now — download the .ics file instead.",
      });
      setViewState('error');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenSettings = () => {
    void browser.runtime.sendMessage({ type: 'OPEN_OPTIONS' }).catch(() => {
      // Ignore if service worker is waking
    });
  };

  const handleUndo = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const response = (await browser.runtime.sendMessage({
        type: 'REMOVE_EVENT',
        payload: { submissionId: event.submissionId },
      })) as UndoSyncResponse | undefined;
      if (!response?.success) {
        setErrorMsg(response?.error || 'Could not remove event from calendar.');
        return;
      }
      console.log('[CalOnz] Event removed from calendar (Undo):', {
        submissionId: event.submissionId,
        title: title.trim() || event.title,
      });
      setHasSavedOnce(false);
      setPreviousCompactState('removed');
      setViewState('removed');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not remove event.');
    } finally {
      setBusy(false);
    }
  };

  const handleExpandReview = (fromState: 'saved' | 'removed') => {
    setPreviousCompactState(fromState);
    setViewState('review');
  };

  const handleBackFromReview = () => {
    if (previousCompactState) {
      setViewState(previousCompactState);
      return;
    }
    if (onBack) {
      onBack();
      return;
    }
    onDismiss();
  };

  useEffect(() => {
    if (reviewBeforeSaving || autoTriggeredRef.current) return;
    autoTriggeredRef.current = true;
    void dispatchAddEvent(event, defaultTarget);
  }, [reviewBeforeSaving, defaultTarget, event]);

  const handleToggleAllDay = (checked: boolean) => {
    setIsAllDay(checked);
    if (checked) {
      setStartValue((prev) => prev.slice(0, 10) || formatDateInputLocal(new Date()));
      setEndValue((prev) => prev.slice(0, 10) || formatDateInputLocal(new Date()));
    } else {
      setStartValue((prev) => `${prev.slice(0, 10) || formatDateInputLocal(new Date())}T09:00`);
      setEndValue((prev) => `${prev.slice(0, 10) || formatDateInputLocal(new Date())}T10:00`);
    }
  };

  const handleDownloadIcs = () => {
    const edited = buildEditedEvent();
    downloadIcsFile(edited);
    setIcsDownloaded(true);
    window.setTimeout(() => setIcsDownloaded(false), 2000);
  };

  const targetLabel = targetCalendar === 'google' ? 'Google' : 'Outlook';
  const sourceLabel = event.sourcePlatform === 'google-forms' ? 'Google Form' : 'Microsoft Form';
  const sourceBadgeClass =
    event.sourcePlatform === 'google-forms' ? 'f2c-badge--google' : 'f2c-badge--outlook';

  // Sync Warning / Error Recovery View with 1-Click .ics Fallback
  if (viewState === 'error' && syncError) {
    const editedSnapshot = buildEditedEvent();
    const toneClass =
      syncError.code === 'UNKNOWN_SYNC_ERROR' ? 'f2c-root--error' : 'f2c-root--warning';

    return (
      <div className={`f2c-root ${toneClass}`} role="alert" aria-live="assertive">
        <div className="f2c-compact">
          <div className="f2c-compact-top">
            <div className="f2c-status-row">
              <span className="f2c-warning-pill" aria-hidden="true">
                !
              </span>
              <h3 className="f2c-status-heading">
                {reviewBeforeSaving
                  ? "Couldn't Save to Calendar"
                  : "Couldn't Auto-Save to Calendar"}
              </h3>
            </div>
            <button
              type="button"
              className="f2c-close"
              onClick={onDismiss}
              aria-label="Close"
            >
              ×
            </button>
          </div>

          <div className="f2c-compact-meta">
            <div className="f2c-compact-title-row">
              <span className="f2c-compact-title">{editedSnapshot.title}</span>
              <span
                className={`f2c-cat-pill ${getCategoryClass(editedSnapshot.eventCategory)}`}
              >
                {editedSnapshot.eventCategory || 'Event'}
              </span>
            </div>
            <span className="f2c-compact-time">
              {formatCompactSchedule(editedSnapshot)}
              {editedSnapshot.location ? ` · ${editedSnapshot.location}` : ''}
            </span>
          </div>

          <p className="f2c-error-callout">{syncError.message}</p>

          <div className="f2c-error-actions">
            <button
              type="button"
              className="f2c-btn f2c-btn--primary"
              onClick={handleDownloadIcs}
            >
              {icsDownloaded ? 'Downloaded ✓' : 'Download .ics'}
            </button>
            <button
              type="button"
              className="f2c-btn f2c-btn--secondary"
              onClick={handleOpenSettings}
            >
              Open Settings
            </button>
            <button
              type="button"
              className="f2c-btn f2c-btn--ghost"
              onClick={() => setViewState('review')}
            >
              Edit
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Compact "Confirm + Undo / View" or "Removed" Toast
  if (viewState === 'saving' || viewState === 'saved' || viewState === 'removed') {
    const editedSnapshot = buildEditedEvent();

    return (
      <div className="f2c-root" role="status" aria-live="polite">
        <div className="f2c-compact">
          <div className="f2c-compact-top">
            <div className="f2c-status-row">
              {viewState === 'saving' && (
                <>
                  <span className="f2c-spinner" aria-hidden="true" />
                  <h3 className="f2c-status-heading">Adding to {targetLabel} Calendar…</h3>
                </>
              )}
              {viewState === 'saved' && (
                <>
                  <span className="f2c-check-pill" aria-hidden="true">
                    ✓
                  </span>
                  <h3 className="f2c-status-heading">Added to {targetLabel} Calendar</h3>
                </>
              )}
              {viewState === 'removed' && (
                <>
                  <span className="f2c-removed-pill" aria-hidden="true">
                    −
                  </span>
                  <h3 className="f2c-status-heading">Removed from Calendar</h3>
                </>
              )}
            </div>
            <button
              type="button"
              className="f2c-close"
              onClick={onDismiss}
              aria-label="Close"
            >
              ×
            </button>
          </div>

          <div className="f2c-compact-meta">
            <div className="f2c-compact-title-row">
              <span className="f2c-compact-title">{editedSnapshot.title}</span>
              <span
                className={`f2c-cat-pill ${getCategoryClass(editedSnapshot.eventCategory)}`}
              >
                {editedSnapshot.eventCategory || 'Event'}
              </span>
            </div>
            <span className="f2c-compact-time">
              {formatCompactSchedule(editedSnapshot)}
              {editedSnapshot.location ? ` · ${editedSnapshot.location}` : ''}
            </span>
          </div>

          {errorMsg && <p className="f2c-error">{errorMsg}</p>}

          {viewState === 'saved' && (
            <div className="f2c-compact-actions">
              <button
                type="button"
                className="f2c-btn f2c-btn--ghost"
                disabled={busy}
                onClick={() => void handleUndo()}
              >
                Undo
              </button>
              <button
                type="button"
                className="f2c-btn f2c-btn--secondary"
                disabled={busy}
                onClick={() => handleExpandReview('saved')}
              >
                View / Edit
              </button>
            </div>
          )}

          {viewState === 'removed' && (
            <div className="f2c-compact-actions">
              <button
                type="button"
                className="f2c-btn f2c-btn--secondary"
                onClick={() => handleExpandReview('removed')}
              >
                View / Edit
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Full Editable "Show Work" Card
  return (
    <div className="f2c-root" role="dialog" aria-label="CalOnz Event Details">
      <div className="f2c-header">
        <div className="f2c-brand">
          <BrandLogo size={24} className="f2c-brand-svg" />
          <span className="f2c-brand-name">CalOnz</span>
          <span className={`f2c-badge ${sourceBadgeClass}`}>{sourceLabel}</span>
        </div>
        <button
          type="button"
          className="f2c-close"
          onClick={onDismiss}
          aria-label="Close"
        >
          ×
        </button>
      </div>

      <div className="f2c-body">
        <div className="f2c-field">
          <div className="f2c-label-row">
            <label className="f2c-label" htmlFor="f2c-title">
              Event Title
            </label>
            <span className={`f2c-cat-pill ${getCategoryClass(event.eventCategory)}`}>
              {event.eventCategory || 'Event'}
            </span>
          </div>
          <input
            id="f2c-title"
            type="text"
            className="f2c-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Event title"
          />
        </div>

        <div className="f2c-field">
          <div className="f2c-label-row">
            <label className="f2c-allday-toggle">
              <input
                type="checkbox"
                checked={isAllDay}
                onChange={(e) => handleToggleAllDay(e.target.checked)}
              />
              <span>All-day event</span>
            </label>
            <span className="f2c-tz">{event.timezone}</span>
          </div>

          <div className="f2c-grid-2">
            <div className="f2c-field">
              <label className="f2c-label" htmlFor="f2c-start">
                Start
              </label>
              <input
                id="f2c-start"
                type={isAllDay ? 'date' : 'datetime-local'}
                className="f2c-input f2c-input--mono"
                value={startValue}
                onChange={(e) => setStartValue(e.target.value)}
              />
            </div>
            <div className="f2c-field">
              <label className="f2c-label" htmlFor="f2c-end">
                End
              </label>
              <input
                id="f2c-end"
                type={isAllDay ? 'date' : 'datetime-local'}
                className="f2c-input f2c-input--mono"
                value={endValue}
                onChange={(e) => setEndValue(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="f2c-field">
          <label className="f2c-label" htmlFor="f2c-location">
            Location / Link
          </label>
          <input
            id="f2c-location"
            type="text"
            className="f2c-input"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="Add room, venue, or Zoom link"
          />
        </div>

        <div className="f2c-field">
          <span className="f2c-label">Target Calendar</span>
          <div className="f2c-target-pills" role="radiogroup" aria-label="Target Calendar">
            <button
              type="button"
              role="radio"
              aria-checked={targetCalendar === 'google'}
              className={`f2c-pill-btn ${
                targetCalendar === 'google' ? 'f2c-pill-btn--active-google' : ''
              }`}
              onClick={() => setTargetCalendar('google')}
            >
              <GoogleCalendarIcon size={16} />
              Google Calendar
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={targetCalendar === 'outlook'}
              className={`f2c-pill-btn ${
                targetCalendar === 'outlook' ? 'f2c-pill-btn--active-outlook' : ''
              }`}
              onClick={() => setTargetCalendar('outlook')}
            >
              <OutlookCalendarIcon size={16} />
              Outlook Calendar
            </button>
          </div>
        </div>

        {errorMsg && <p className="f2c-error">{errorMsg}</p>}

        <div className="f2c-actions">
          <button
            type="button"
            className="f2c-btn f2c-btn--primary"
            disabled={busy}
            onClick={() => void dispatchAddEvent(buildEditedEvent(), targetCalendar)}
          >
            {busy ? (
              <>
                <span className="f2c-spinner" aria-hidden="true" />
                Saving…
              </>
            ) : hasSavedOnce ? (
              'Save Changes'
            ) : (
              'Add to Calendar'
            )}
          </button>

          <button
            type="button"
            className="f2c-btn f2c-btn--secondary"
            onClick={handleDownloadIcs}
          >
            {icsDownloaded ? 'Downloaded ✓' : 'Download .ics'}
          </button>

          <button
            type="button"
            className="f2c-btn f2c-btn--ghost"
            onClick={handleBackFromReview}
          >
            Back
          </button>
        </div>
      </div>
    </div>
  );
}
