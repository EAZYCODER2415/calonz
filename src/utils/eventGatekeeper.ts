import * as chrono from 'chrono-node';
import type { FormQuestionSnapshot, FormSnapshot, GatekeeperResult } from './types';

export const NON_EVENT_DATE_LABEL_RE =
  /\b(date of birth|birth\s*date|birthday|d\.?o\.?b\.?|graduation|grad\s*date|expected\s*grad|matriculation\s*year|year\s*of\s*study|enrol(?:l)?ment\s*date)\b/i;

const RELATIVE_DURATION_ONLY_RE =
  /^(?:in\s+|about\s+|around\s+|approx\.?\s*)?\d+\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)$/i;

const EXPLICIT_TIME_RE = /\b\d{1,2}\s*:\s*\d{2}\b|\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b/i;

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const RECENT_PAST_WINDOW_MS = 120 * 24 * 60 * 60 * 1000;

const NON_PERSON_NAME_LABEL_RE =
  /\b(event|workshop|hackathon|seminar|webinar|session|club|society|organi[sz]ation|org|company|firm|school|university|faculty|team|group|project|product|course|module|class|subject|speaker|instructor|lecturer|professor|prof|host|venue|location)\s+name\b/i;

const ATTENDEE_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  {
    name: 'email',
    regex: /\b(e-?mail|contact\s*email|school\s*email|university\s*email|edu\s*email)\b/i,
  },
  {
    name: 'full-name',
    regex:
      /\b(full(?:\s+[a-z-]+){0,2}\s+name|your\s+(?:[a-z-]+\s+)?name|(?:preferred|legal|official|matriculated|registered|english|given|first|last|family|attendee|participant|student|member|applicant|registrant)\s+name|surname|full\s*name\s*\(|name\s*\((?:as\s+(?:per|in)|full|matriculated|legal|nric|passport|student))\b|^name(?:\s*[:\-–—(\[]|$)/i,
  },
  {
    name: 'student-id',
    regex: /\b(student\s*id|student\s*no\.?|student\s*number|matric(?:ulation|ulated)?\s*(?:no\.?|num(?:ber)?|id)|admin\s*no\.?)\b/i,
  },
  {
    name: 'handle',
    regex: /\b(telegram|tele\s*handle|discord|whatsapp|contact\s*(?:no\.?|number)|phone\s*(?:no\.?|number)|mobile\s*(?:no\.?|number))\b/i,
  },
];

const EVENT_SEMANTIC_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'workshop', regex: /\bworkshops?\b/i },
  { label: 'hackathon', regex: /\bhackathons?\b/i },
  { label: 'seminar', regex: /\bseminars?\b/i },
  { label: 'webinar', regex: /\bwebinars?\b/i },
  { label: 'rsvp', regex: /\brsvp\b/i },
  { label: 'session', regex: /\bsessions?\b/i },
  { label: 'timeslot', regex: /\btime\s*slots?\b/i },
  { label: 'bootcamp', regex: /\bbootcamps?\b/i },
  { label: 'orientation', regex: /\borientation\b/i },
  { label: 'recruitment', regex: /\brecruitment\b/i },
  { label: 'talk', regex: /\b(?:tech\s*talk|fireside\s*chat|panel\s*(?:talk|discussion)|guest\s*talk|info\s*session|career\s*fair|open\s*house|town\s*hall)\b/i },
  { label: 'meetup', regex: /\b(?:meetup|networking|mixer|showcase|demo\s*day|symposium|conference|competition|expo|forum|gala|social\s*night)\b/i },
  { label: 'registration', regex: /\b(?:event\s*registration|registration|register\s+(?:for|now|here)|sign[\s-]*up|attendance)\b/i },
  { label: 'venue', regex: /\b(?:venue|location)\b/i },
  { label: 'room', regex: /\b(?:room\s+[a-z0-9]|seminar\s*room|meeting\s*room)\b/i },
  { label: 'LT', regex: /\b(?:LT\s*\d+|lecture\s*theat(?:re|er)|auditorium)\b/i },
  { label: 'zoom', regex: /\b(?:zoom|zoom\.us|google\s*meet|meet\.google\.com|ms\s*teams|microsoft\s*teams)\b/i },
];

const FEEDBACK_SURVEY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'rate-experience', regex: /\brate\s+(?:your|this|the)\s+(?:experience|event|workshop|session|seminar|course)\b/i },
  { label: 'how-satisfied', regex: /\bhow\s+(?:satisfied|happy|helpful|useful)\b/i },
  { label: 'course-feedback', regex: /\b(?:course|module|class|event|workshop|post-?event)\s+(?:feedback|evaluation|survey)\b/i },
  { label: 'feedback-form', regex: /\b(?:feedback\s+form|evaluation\s+form|satisfaction\s+survey|post-?event\s+(?:form|survey|questionnaire))\b/i },
  { label: 'recommend-nps', regex: /\b(?:how\s+likely\s+are\s+you\s+to\s+recommend|net\s+promoter)\b/i },
  { label: 'overall-rating', regex: /\b(?:overall\s+rating|rate\s+the\s+speaker|rate\s+our)\b/i },
  { label: 'thanks-attending', regex: /\bthank(?:s|\s+you)\s+for\s+(?:attending|participating|joining|coming)\b/i },
  { label: 'share-feedback', regex: /\b(?:share\s+your\s+feedback|your\s+feedback\s+(?:matters|helps)|leave\s+(?:a\s+)?review)\b/i },
];

const PAST_TENSE_EVENT_RE =
  /\b(?:thank(?:s|\s+you)\s+for\s+(?:attending|participating|joining|coming)|held\s+on|took\s+place|was\s+held|attended\s+(?:our|the)|post-?event|feedback|evaluation|survey)\b/i;

export function isNonEventDateQuestion(question: FormQuestionSnapshot): boolean {
  return NON_EVENT_DATE_LABEL_RE.test(question.label);
}

/**
 * Filter chrono-node results to high-confidence event dates/times,
 * rejecting vague survey phrases like "May we contact you?", "2nd year", or "5 minutes".
 */
export function findConfidentChronoMatches(
  text: string,
  referenceDate: Date = new Date(),
  options: { forwardDate?: boolean } = {},
): chrono.ParsedResult[] {
  if (!text.trim()) return [];

  const forwardDate = options.forwardDate ?? true;
  const results = chrono.parse(text, referenceDate, { forwardDate });
  return results.filter((res) => {
    const matched = res.text.trim();
    if (!matched) return false;

    if (RELATIVE_DURATION_ONLY_RE.test(matched)) {
      return false;
    }

    const start = res.start;
    const hasExplicitCalendarDate = start.isCertain('month') && start.isCertain('day');
    const hasExplicitClockTime =
      start.isCertain('hour') &&
      (start.isCertain('meridiem') || start.isCertain('minute') || EXPLICIT_TIME_RE.test(matched));

    return hasExplicitCalendarDate || hasExplicitClockTime;
  });
}

function getTemporalStaticText(snapshot: FormSnapshot): string {
  const parts: string[] = [];
  if (snapshot.title) parts.push(snapshot.title);
  if (snapshot.description) parts.push(snapshot.description);
  for (const q of snapshot.questions) {
    if (isNonEventDateQuestion(q)) continue;
    if (q.label) parts.push(q.label);
    if (q.description) parts.push(q.description);
    if (q.allOptions.length > 0) parts.push(q.allOptions.join('\n'));
  }
  return parts.join('\n');
}

function hasUserFutureDateOverride(snapshot: FormSnapshot, referenceDate: Date): boolean {
  const cutoff = referenceDate.getTime() - SEVEN_DAYS_MS;

  for (const q of snapshot.questions) {
    if (isNonEventDateQuestion(q)) continue;

    if (q.dateValue) {
      const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(q.dateValue.trim());
      if (isoMatch) {
        const parsed = new Date(
          Number(isoMatch[1]),
          Number(isoMatch[2]) - 1,
          Number(isoMatch[3]),
        );
        if (parsed.getTime() >= cutoff) return true;
      } else {
        const matches = findConfidentChronoMatches(q.dateValue, referenceDate, {
          forwardDate: false,
        });
        if (matches.some((m) => m.start.date().getTime() >= cutoff)) return true;
      }
    }

    if (q.selectedOptions.length > 0) {
      const matches = findConfidentChronoMatches(q.selectedOptions.join('\n'), referenceDate, {
        forwardDate: true,
      });
      if (
        matches.some(
          (m) =>
            m.start.isCertain('month') &&
            m.start.isCertain('day') &&
            m.start.date().getTime() >= cutoff,
        )
      ) {
        return true;
      }
    }
  }

  return false;
}

interface DateRecencyAssessment {
  hasAnyCalendarDate: boolean;
  hasFutureOrRecentDate: boolean;
  hasRecurringOrTimeSchedule: boolean;
  allDatesArePast: boolean;
  pastDateSnippets: string[];
}

function assessStaticDateRecency(
  temporalText: string,
  fullStaticText: string,
  referenceDate: Date,
): DateRecencyAssessment {
  const nowMs = referenceDate.getTime();
  const pastCutoffMs = nowMs - SEVEN_DAYS_MS;
  const hasPastContext = PAST_TENSE_EVENT_RE.test(fullStaticText);

  // Parse without forwardDate first so we can detect explicit past years AND recent past dates
  const rawMatches = findConfidentChronoMatches(temporalText, referenceDate, {
    forwardDate: false,
  });
  const dateMatches = rawMatches.filter(
    (m) => m.start.isCertain('month') && m.start.isCertain('day'),
  );
  // Explicit clock times or weekday+time phrases (e.g. "Every Friday 6:00 PM") are active schedules
  const hasRecurringOrTimeSchedule = rawMatches.some(
    (m) => !(m.start.isCertain('month') && m.start.isCertain('day')) && m.start.isCertain('hour'),
  );

  if (dateMatches.length === 0) {
    return {
      hasAnyCalendarDate: false,
      hasFutureOrRecentDate: false,
      hasRecurringOrTimeSchedule,
      allDatesArePast: false,
      pastDateSnippets: [],
    };
  }

  let hasFutureOrRecentDate = false;
  const pastDateSnippets: string[] = [];

  for (const m of dateMatches) {
    const parsedMs = m.start.date().getTime();
    const hasExplicitYear = m.start.isCertain('year');

    if (hasExplicitYear) {
      if (parsedMs < pastCutoffMs) {
        pastDateSnippets.push(m.text.trim());
      } else {
        hasFutureOrRecentDate = true;
      }
    } else {
      // For yearless dates (e.g. "Oct 10" vs "Jan 15" when today is Dec 8):
      // Only treat as past when it falls in the recent-past window (7–120 days ago)
      // alongside past-tense/post-event feedback context; otherwise forwardDate applies.
      const ageMs = nowMs - parsedMs;
      if (hasPastContext && ageMs > SEVEN_DAYS_MS && ageMs <= RECENT_PAST_WINDOW_MS) {
        pastDateSnippets.push(m.text.trim());
      } else {
        hasFutureOrRecentDate = true;
      }
    }
  }

  return {
    hasAnyCalendarDate: true,
    hasFutureOrRecentDate,
    hasRecurringOrTimeSchedule,
    allDatesArePast:
      pastDateSnippets.length > 0 && !hasFutureOrRecentDate && !hasRecurringOrTimeSchedule,
    pastDateSnippets: Array.from(new Set(pastDateSnippets)).slice(0, 3),
  };
}

function evaluateTemporalSignal(
  snapshot: FormSnapshot,
  temporalText: string,
  referenceDate: Date,
) {
  const evidence: string[] = [];
  let score = 0;

  let hasWidget = false;
  for (const q of snapshot.questions) {
    if (isNonEventDateQuestion(q)) continue;
    if (q.hasDateInput || q.hasTimeInput) {
      hasWidget = true;
      const kinds = [q.hasDateInput ? 'date' : null, q.hasTimeInput ? 'time' : null]
        .filter(Boolean)
        .join('+');
      evidence.push(`input(${kinds}): ${q.label || 'unnamed'}`);
    }
  }
  if (hasWidget) {
    score += 30;
  }

  const chronoMatches = findConfidentChronoMatches(temporalText, referenceDate, {
    forwardDate: true,
  });
  if (chronoMatches.length > 0) {
    const uniqueSnippets = Array.from(new Set(chronoMatches.map((m) => m.text.trim()))).slice(0, 4);
    for (const snippet of uniqueSnippets) {
      evidence.push(`chrono: "${snippet}"`);
    }
    const hasBothDateAndTime = chronoMatches.some(
      (m) => m.start.isCertain('month') && m.start.isCertain('day') && m.start.isCertain('hour'),
    );
    const hasSeparateDate = chronoMatches.some(
      (m) => m.start.isCertain('month') && m.start.isCertain('day'),
    );
    const hasSeparateTime = chronoMatches.some((m) => m.start.isCertain('hour'));

    if (hasBothDateAndTime || (hasSeparateDate && hasSeparateTime)) {
      score += 40;
    } else {
      score += 25;
    }
  }

  return {
    matched: evidence.length > 0,
    score: Math.min(45, score),
    evidence,
    hasWidget,
  };
}

function evaluateAttendeeIdentitySignal(snapshot: FormSnapshot) {
  const matchedCategories = new Set<string>();
  const evidence: string[] = [];

  for (const q of snapshot.questions) {
    if (q.inputTypes.includes('email')) {
      if (!matchedCategories.has('email')) {
        matchedCategories.add('email');
        evidence.push(`input[type=email]: ${q.label || 'email'}`);
      }
    }

    const haystack = `${q.label} ${q.description}`.trim();
    if (!haystack) continue;

    for (const pattern of ATTENDEE_PATTERNS) {
      if (pattern.name === 'full-name' && NON_PERSON_NAME_LABEL_RE.test(q.label)) {
        continue;
      }
      if (!matchedCategories.has(pattern.name) && pattern.regex.test(haystack)) {
        matchedCategories.add(pattern.name);
        evidence.push(`${pattern.name}: "${q.label}"`);
      }
    }
  }

  const count = matchedCategories.size;
  const score = count === 0 ? 0 : count === 1 ? 15 : 25;

  return {
    matched: count > 0,
    score,
    evidence,
  };
}

function evaluateEventSemanticsSignal(snapshot: FormSnapshot) {
  const evidence: string[] = [];
  const text = snapshot.staticText;

  for (const item of EVENT_SEMANTIC_PATTERNS) {
    if (item.regex.test(text)) {
      evidence.push(item.label);
    }
  }

  const score = Math.min(30, evidence.length * 10);
  return {
    matched: evidence.length > 0,
    score,
    evidence,
  };
}

function evaluateNegativePenalties(
  snapshot: FormSnapshot,
  dateRecency: DateRecencyAssessment,
  hasEventDateWidget: boolean,
  userFutureOverride: boolean,
) {
  const evidence: string[] = [];
  let penalty = 0;

  const feedbackMatches: string[] = [];
  for (const item of FEEDBACK_SURVEY_PATTERNS) {
    if (item.regex.test(snapshot.staticText)) {
      feedbackMatches.push(item.label);
    }
  }

  const hasFutureEventDate =
    userFutureOverride ||
    dateRecency.hasFutureOrRecentDate ||
    dateRecency.hasRecurringOrTimeSchedule ||
    hasEventDateWidget;

  if (feedbackMatches.length > 0) {
    evidence.push(...feedbackMatches.map((m) => `survey:${m}`));
    penalty += feedbackMatches.length >= 2 ? 40 : 25;
  }

  if (snapshot.hasScaleWidgets && !hasFutureEventDate) {
    evidence.push('scale-grid-without-future-date');
    penalty += 30;
  } else if (snapshot.hasScaleWidgets && feedbackMatches.length > 0) {
    evidence.push('feedback-scale-grid');
    penalty += 20;
  }

  const pastOnlySuppressed =
    dateRecency.allDatesArePast && !hasEventDateWidget && !userFutureOverride;

  if (pastOnlySuppressed) {
    evidence.push(
      `past-only-dates(>7d): ${dateRecency.pastDateSnippets.join(', ')}`,
    );
    penalty += 45;
  }

  // Pure post-event / evaluation survey suppression:
  // Suppress if feedback language appears without any upcoming date, OR if Likert + feedback
  // dominate the form without a clear registration CTA/date picker.
  const isFeedbackSurveyWithoutFutureEvent =
    (feedbackMatches.length > 0 && !dateRecency.hasFutureOrRecentDate && !userFutureOverride) ||
    (feedbackMatches.length >= 2 && snapshot.hasScaleWidgets && !userFutureOverride);

  const isScaleOnlyWithoutFutureDate = snapshot.hasScaleWidgets && !hasFutureEventDate;

  return {
    signal: {
      matched: penalty > 0,
      score: penalty,
      evidence,
    },
    suppress:
      pastOnlySuppressed ||
      isFeedbackSurveyWithoutFutureEvent ||
      isScaleOnlyWithoutFutureDate,
  };
}

/**
 * Evaluate a FormSnapshot against Signals A (Temporal), B (Attendee Identity),
 * C (Event Semantics), and negative false-positive penalties (feedback surveys,
 * Likert grids without future dates, and past-only dates > 7 days ago).
 */
export function evaluateEventForm(
  snapshot: FormSnapshot,
  referenceDate: Date = new Date(),
): GatekeeperResult {
  if (snapshot.isConfirmationPage) {
    return {
      isEventForm: false,
      confidenceScore: 0,
      signals: {
        temporal: { matched: false, score: 0, evidence: [] },
        attendeeIdentity: { matched: false, score: 0, evidence: [] },
        eventSemantics: { matched: false, score: 0, evidence: [] },
        negativePenalties: { matched: false, score: 0, evidence: [] },
      },
    };
  }

  const temporalText = getTemporalStaticText(snapshot);
  const temporalEval = evaluateTemporalSignal(snapshot, temporalText, referenceDate);
  const attendeeIdentity = evaluateAttendeeIdentitySignal(snapshot);
  const eventSemantics = evaluateEventSemanticsSignal(snapshot);

  const dateRecency = assessStaticDateRecency(temporalText, snapshot.staticText, referenceDate);
  const userFutureOverride = hasUserFutureDateOverride(snapshot, referenceDate);
  const negatives = evaluateNegativePenalties(
    snapshot,
    dateRecency,
    temporalEval.hasWidget,
    userFutureOverride,
  );

  const rawScore =
    temporalEval.score +
    attendeeIdentity.score +
    eventSemantics.score -
    negatives.signal.score;
  const confidenceScore = Math.max(0, Math.min(100, rawScore));

  const meetsPositiveGate =
    temporalEval.matched && (attendeeIdentity.matched || eventSemantics.matched);

  const isEventForm = meetsPositiveGate && !negatives.suppress && confidenceScore >= 35;

  return {
    isEventForm,
    confidenceScore,
    signals: {
      temporal: {
        matched: temporalEval.matched,
        score: temporalEval.score,
        evidence: temporalEval.evidence,
      },
      attendeeIdentity,
      eventSemantics,
      negativePenalties: negatives.signal,
    },
  };
}

/**
 * Wait for SPA / dynamic form DOM hydration using MutationObserver with a settle debounce.
 */
export function waitForFormHydration(
  isReady: () => boolean,
  options: { debounceMs?: number; maxWaitMs?: number } = {},
): Promise<void> {
  const debounceMs = options.debounceMs ?? 300;
  const maxWaitMs = options.maxWaitMs ?? 8000;

  return new Promise((resolve) => {
    let settled = false;
    let debounceTimer: number | undefined;

    const finish = () => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      window.clearTimeout(maxTimer);
      resolve();
    };

    const scheduleCheck = () => {
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        if (isReady()) {
          finish();
        }
      }, debounceMs);
    };

    const observer = new MutationObserver(() => {
      scheduleCheck();
    });

    const maxTimer = window.setTimeout(finish, maxWaitMs);

    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }

    scheduleCheck();
  });
}
