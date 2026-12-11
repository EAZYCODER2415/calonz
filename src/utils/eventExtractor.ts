import type * as chrono from 'chrono-node';
import { findConfidentChronoMatches, isNonEventDateQuestion } from './eventGatekeeper';
import { getCanonicalFormUrl } from './platformDetector';
import type { EventCategory, ExtractedEvent, FormSnapshot, GatekeeperResult } from './types';

const ONE_HOUR_MS = 60 * 60 * 1000;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

const EXTENDED_DURATION_EVENT_RE = /\b(workshops?|hackathons?)\b/i;

const CATEGORY_RULES: Array<{ category: EventCategory; regex: RegExp }> = [
  {
    category: 'Hackathon',
    regex: /\b(hackathons?|hack\s*day|datathons?|ideathons?|makeathons?|buildathons?|code\s*jam)\b/i,
  },
  {
    category: 'Workshop',
    regex: /\b(workshops?|bootcamps?|hands-?on|lab\s*session|tutorials?|coding\s*clinic|training\s*session)\b/i,
  },
  {
    category: 'Networking / Mixer',
    regex: /\b(networking|mixers?|social\s*(?:night|mixer|event)|fireside\s*chat|coffee\s*chat|meet\s*(?:&|and)\s*greet|meetups?|welcome\s*tea|recruitment\s*tea|orientation)\b/i,
  },
  {
    category: 'Seminar',
    regex: /\b(seminars?|webinars?|symposiums?|colloquiums?|lectures?|panel\s*(?:talk|discussion)?|tech\s*talks?|guest\s*talks?|info\s*sessions?|conferences?|talks?)\b/i,
  },
];

const TRACK_QUESTION_LABEL_RE =
  /\b(track|session|time\s*slot|timeslot|slot|workshop|topic|stream|breakout|cohort|panel)\b/i;

const MEETING_URL_RE =
  /https?:\/\/(?:[a-z0-9-]+\.)?(?:zoom\.us\/(?:j|my|w)\/[^\s<>()]+|meet\.google\.com\/[a-z0-9-]+[^\s<>()]*|teams\.microsoft\.com\/l\/meetup-join\/[^\s<>()]+|webex\.com\/[^\s<>()]+)/i;

const LABELED_LOCATION_RE =
  /(?:^|\n)\s*(?:[-•*▪▸►📌📍🗺️🏢🏫🏠]\s*)*(?:venue|location|where|place|meeting\s*room)\s*[:\-–—]\s*([^\n]+)/i;

const CAMPUS_LOCATION_RE =
  /\b((?:LT\s*\d+[A-Z]?|Lecture\s+Theat(?:re|er)\s*\d+[A-Z]?|Seminar\s+Room\s*[A-Z0-9.\-]+|Room\s+[A-Z0-9][A-Z0-9.\-/]*|SR\s*\d+[A-Z]?|COM\d[\s-][A-Z0-9-]+|Auditorium(?:\s+[A-Z0-9]+)?|Zoom|Google\s+Meet|Microsoft\s+Teams|MS\s+Teams))\b/i;

const LABELED_CONTACT_RE =
  /(?:^|\n)\s*(?:[-•*▪▸►📧✉️📞💬👤]\s*)*(?:contact|enquir(?:y|ies)|inquir(?:y|ies)|questions\??|organi[sz]er|hosted\s+by|reach\s+out(?:\s+to)?)\s*[:\-–—]\s*([^\n]+)/i;

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const TELEGRAM_URL_RE = /(?:https?:\/\/)?t\.me\/[a-zA-Z0-9_]{3,32}/i;
const HANDLE_RE = /(?:^|[\s(])(@[a-zA-Z0-9_]{4,32})\b/;

interface ResolvedTimeRange {
  start: Date | null;
  end: Date | null;
  hasDate: boolean;
  hasTime: boolean;
}

interface ResolvedTemporalSelection {
  startISO: string | null;
  endISO: string | null;
  isAllDay: boolean;
  matchedSelectedOption: string | null;
}

function getLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function formatLocalDateYYYYMMDD(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function generateSubmissionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `f2c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function combineDateAndTime(datePart: Date, timePart: Date): Date {
  const combined = new Date(datePart.getTime());
  combined.setHours(
    timePart.getHours(),
    timePart.getMinutes(),
    timePart.getSeconds(),
    0,
  );
  return combined;
}

function resolveFromChronoMatches(matches: chrono.ParsedResult[]): ResolvedTimeRange {
  if (matches.length === 0) {
    return { start: null, end: null, hasDate: false, hasTime: false };
  }

  // 1. Prefer a single match that contains both explicit date and explicit time
  const fullMatch = matches.find(
    (m) => m.start.isCertain('month') && m.start.isCertain('day') && m.start.isCertain('hour'),
  );
  if (fullMatch) {
    const start = fullMatch.start.date();
    let end = fullMatch.end ? fullMatch.end.date() : null;
    if (end && end.getTime() <= start.getTime()) {
      end = new Date(end.getTime() + 24 * 60 * 60 * 1000);
    }
    return { start, end, hasDate: true, hasTime: true };
  }

  // 2. Otherwise merge the first date-only match with the first time-only match
  const dateMatch = matches.find((m) => m.start.isCertain('month') && m.start.isCertain('day'));
  const timeMatch = matches.find((m) => m.start.isCertain('hour'));

  if (dateMatch && timeMatch) {
    const baseDate = dateMatch.start.date();
    const start = combineDateAndTime(baseDate, timeMatch.start.date());
    let end: Date | null = null;
    if (timeMatch.end) {
      end = combineDateAndTime(baseDate, timeMatch.end.date());
      if (end.getTime() <= start.getTime()) {
        end = new Date(end.getTime() + 24 * 60 * 60 * 1000);
      }
    }
    return { start, end, hasDate: true, hasTime: true };
  }

  if (dateMatch) {
    const start = dateMatch.start.date();
    const end = dateMatch.end ? dateMatch.end.date() : null;
    return { start, end, hasDate: true, hasTime: false };
  }

  if (timeMatch) {
    const start = timeMatch.start.date();
    const end = timeMatch.end ? timeMatch.end.date() : null;
    return { start, end, hasDate: false, hasTime: true };
  }

  return { start: null, end: null, hasDate: false, hasTime: false };
}

function parseUserDateInput(rawDate: string, referenceDate: Date): Date | null {
  const trimmed = rawDate.trim();
  if (!trimmed) return null;

  // Handle native HTML <input type="date"> format YYYY-MM-DD in local time
  const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoDateOnly) {
    const year = Number(isoDateOnly[1]);
    const month = Number(isoDateOnly[2]) - 1;
    const day = Number(isoDateOnly[3]);
    return new Date(year, month, day, 0, 0, 0, 0);
  }

  // Handle native HTML <input type="datetime-local"> YYYY-MM-DDTHH:mm
  const isoDateTime = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(trimmed);
  if (isoDateTime) {
    return new Date(
      Number(isoDateTime[1]),
      Number(isoDateTime[2]) - 1,
      Number(isoDateTime[3]),
      Number(isoDateTime[4]),
      Number(isoDateTime[5]),
      0,
      0,
    );
  }

  const parsed = findConfidentChronoMatches(trimmed, referenceDate);
  return parsed[0]?.start.date() ?? null;
}

function parseUserTimeInput(rawTime: string, referenceDate: Date): ResolvedTimeRange {
  const trimmed = rawTime.trim();
  if (!trimmed) return { start: null, end: null, hasDate: false, hasTime: false };

  const hhmm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (hhmm) {
    const d = new Date(referenceDate.getTime());
    d.setHours(Number(hhmm[1]), Number(hhmm[2]), Number(hhmm[3] ?? 0), 0);
    return { start: d, end: null, hasDate: false, hasTime: true };
  }

  const matches = findConfidentChronoMatches(trimmed, referenceDate);
  return resolveFromChronoMatches(matches);
}

function resolveDefaultDurationMs(snapshot: FormSnapshot, selectedOptions: string[]): number {
  const contextText = [snapshot.title, snapshot.description, ...selectedOptions]
    .filter(Boolean)
    .join('\n');
  return EXTENDED_DURATION_EVENT_RE.test(contextText) ? TWO_HOURS_MS : ONE_HOUR_MS;
}

function resolveDateTimeRange(
  snapshot: FormSnapshot,
  referenceDate: Date,
): ResolvedTemporalSelection {
  const staticText = [snapshot.title, snapshot.description].filter(Boolean).join('\n');
  const headerRange = resolveFromChronoMatches(
    findConfidentChronoMatches(staticText, referenceDate),
  );

  // Priority 1: User-selected option (radio/checkbox/dropdown session or timeslot)
  const selectedSlotTexts = snapshot.questions
    .filter((q) => !isNonEventDateQuestion(q))
    .flatMap((q) => q.selectedOptions);

  let chosenRange: ResolvedTimeRange = { start: null, end: null, hasDate: false, hasTime: false };
  let matchedSelectedOption: string | null = null;
  let selectedDateOnly: { range: ResolvedTimeRange; text: string } | null = null;
  let selectedTimeOnly: { range: ResolvedTimeRange; text: string } | null = null;

  for (const optionText of selectedSlotTexts) {
    const slotMatches = findConfidentChronoMatches(optionText, referenceDate);
    const resolved = resolveFromChronoMatches(slotMatches);
    if (!resolved.start) continue;

    if (resolved.hasDate && resolved.hasTime) {
      chosenRange = resolved;
      matchedSelectedOption = optionText;
      break;
    }
    if (resolved.hasDate && !selectedDateOnly) {
      selectedDateOnly = { range: resolved, text: optionText };
    } else if (resolved.hasTime && !selectedTimeOnly) {
      selectedTimeOnly = { range: resolved, text: optionText };
    }
  }

  if (!chosenRange.start) {
    if (selectedDateOnly && selectedTimeOnly && selectedDateOnly.range.start && selectedTimeOnly.range.start) {
      const mergedStart = combineDateAndTime(selectedDateOnly.range.start, selectedTimeOnly.range.start);
      let mergedEnd = selectedTimeOnly.range.end
        ? combineDateAndTime(selectedDateOnly.range.start, selectedTimeOnly.range.end)
        : null;
      if (mergedEnd && mergedEnd.getTime() <= mergedStart.getTime()) {
        mergedEnd = new Date(mergedEnd.getTime() + 24 * 60 * 60 * 1000);
      }
      chosenRange = { start: mergedStart, end: mergedEnd, hasDate: true, hasTime: true };
      matchedSelectedOption = `${selectedDateOnly.text} · ${selectedTimeOnly.text}`;
    } else if (selectedDateOnly) {
      chosenRange = selectedDateOnly.range;
      matchedSelectedOption = selectedDateOnly.text;
    } else if (selectedTimeOnly) {
      chosenRange = selectedTimeOnly.range;
      matchedSelectedOption = selectedTimeOnly.text;
    }
  }

  // Priority 2: User-entered date/time input widgets
  if (!chosenRange.start) {
    let userDate: Date | null = null;
    let userDateHasTime = false;
    let userTimeRange: ResolvedTimeRange = {
      start: null,
      end: null,
      hasDate: false,
      hasTime: false,
    };

    for (const q of snapshot.questions) {
      if (isNonEventDateQuestion(q)) continue;
      if (q.dateValue && !userDate) {
        userDate = parseUserDateInput(q.dateValue, referenceDate);
        userDateHasTime = q.dateValue.includes('T');
      }
      if (q.timeValue && !userTimeRange.start) {
        userTimeRange = parseUserTimeInput(q.timeValue, referenceDate);
      }
    }

    if (userDate && userTimeRange.start) {
      const start = combineDateAndTime(userDate, userTimeRange.start);
      const end = userTimeRange.end ? combineDateAndTime(userDate, userTimeRange.end) : null;
      chosenRange = { start, end, hasDate: true, hasTime: true };
    } else if (userDate) {
      chosenRange = { start: userDate, end: null, hasDate: true, hasTime: userDateHasTime };
    } else if (userTimeRange.start) {
      chosenRange = userTimeRange;
    }
  }

  // Merge missing date or time component from header when user selected only one half
  if (chosenRange.start && !chosenRange.hasDate && headerRange.start && headerRange.hasDate) {
    const mergedStart = combineDateAndTime(headerRange.start, chosenRange.start);
    let mergedEnd = chosenRange.end
      ? combineDateAndTime(headerRange.start, chosenRange.end)
      : null;
    if (mergedEnd && mergedEnd.getTime() <= mergedStart.getTime()) {
      mergedEnd = new Date(mergedEnd.getTime() + 24 * 60 * 60 * 1000);
    }
    chosenRange = { start: mergedStart, end: mergedEnd, hasDate: true, hasTime: true };
  } else if (
    chosenRange.start &&
    !chosenRange.hasTime &&
    headerRange.start &&
    headerRange.hasTime
  ) {
    const mergedStart = combineDateAndTime(chosenRange.start, headerRange.start);
    let mergedEnd = headerRange.end
      ? combineDateAndTime(chosenRange.start, headerRange.end)
      : null;
    if (mergedEnd && mergedEnd.getTime() <= mergedStart.getTime()) {
      mergedEnd = new Date(mergedEnd.getTime() + 24 * 60 * 60 * 1000);
    }
    chosenRange = { start: mergedStart, end: mergedEnd, hasDate: true, hasTime: true };
  }

  // Priority 3: Fallback to static header/description, then all static form text
  if (!chosenRange.start) {
    chosenRange = headerRange;
  }
  if (!chosenRange.start) {
    const fallbackText = snapshot.questions
      .filter((q) => !isNonEventDateQuestion(q))
      .map((q) => [q.label, q.description, ...q.allOptions].filter(Boolean).join('\n'))
      .join('\n');
    chosenRange = resolveFromChronoMatches(findConfidentChronoMatches(fallbackText, referenceDate));
  }

  if (!chosenRange.start) {
    return {
      startISO: null,
      endISO: null,
      isAllDay: false,
      matchedSelectedOption,
    };
  }

  // Date-only event -> mark isAllDay: true and emit clean local YYYY-MM-DD bounds
  // (exclusive end date per RFC 5545 .ics VALUE=DATE and Google Calendar API standards)
  if (chosenRange.hasDate && !chosenRange.hasTime) {
    const startDateStr = formatLocalDateYYYYMMDD(chosenRange.start);
    const endAnchor = chosenRange.end ?? chosenRange.start;
    const exclusiveEnd = new Date(
      endAnchor.getFullYear(),
      endAnchor.getMonth(),
      endAnchor.getDate() + 1,
    );
    return {
      startISO: startDateStr,
      endISO: formatLocalDateYYYYMMDD(exclusiveEnd),
      isAllDay: true,
      matchedSelectedOption,
    };
  }

  // Timed event -> apply smart default duration (+2h workshop/hackathon, +1h otherwise) if end missing
  let endDate = chosenRange.end;
  if (!endDate) {
    const fallbackDurationMs = resolveDefaultDurationMs(snapshot, selectedSlotTexts);
    endDate = new Date(chosenRange.start.getTime() + fallbackDurationMs);
  }

  return {
    startISO: chosenRange.start.toISOString(),
    endISO: endDate.toISOString(),
    isAllDay: false,
    matchedSelectedOption,
  };
}

function classifyEventCategory(
  snapshot: FormSnapshot,
  selectedOptions: string[],
): EventCategory {
  // Check title first, then selected session/track, then form description so the primary event
  // type wins even if a workshop mentions "networking afterwards" in the footer.
  const tiers = [
    snapshot.title,
    selectedOptions.join(' '),
    snapshot.description,
  ].filter(Boolean);

  for (const tier of tiers) {
    for (const rule of CATEGORY_RULES) {
      if (rule.regex.test(tier)) {
        return rule.category;
      }
    }
  }

  return 'Event';
}

function buildEventDescription(
  snapshot: FormSnapshot,
  title: string,
  matchedSelectedOption: string | null,
  canonicalUrl: string,
): string {
  const normalizedTitle = title.toLowerCase().trim();
  const trackLines: string[] = [];
  const seen = new Set<string>();

  const pushTrack = (label: string, value: string) => {
    const cleaned = value.replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.toLowerCase() === normalizedTitle) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    trackLines.push(`${label}: ${cleaned}`);
  };

  if (matchedSelectedOption) {
    pushTrack('Selected Session', matchedSelectedOption);
  }

  // Also capture any selected track/session/workshop choice even if it did not include a date
  for (const q of snapshot.questions) {
    if (q.selectedOptions.length === 0) continue;
    if (TRACK_QUESTION_LABEL_RE.test(q.label)) {
      for (const opt of q.selectedOptions) {
        pushTrack('Selected Track', opt);
      }
    }
  }

  const parts: string[] = [...trackLines];
  if (snapshot.description.trim()) {
    parts.push(snapshot.description.trim());
  }

  const sourceLine = `Registered via: ${canonicalUrl}`;
  if (!parts.some((p) => p.includes(canonicalUrl))) {
    parts.push(sourceLine);
  }

  return parts.join('\n\n');
}

function cleanLocationValue(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^[:\-–—\s]+/, '')
    .replace(/[.;,\s]+$/, '')
    .trim();
}

function extractLocation(snapshot: FormSnapshot): string | null {
  const selectedTexts = snapshot.questions.flatMap((q) => q.selectedOptions);
  const searchBlocks = [
    ...selectedTexts,
    snapshot.description,
    snapshot.title,
    ...snapshot.questions.map((q) => [q.label, q.description].filter(Boolean).join('\n')),
  ].filter(Boolean);

  // 1. Explicit video meeting link (Zoom, Google Meet, MS Teams, Webex)
  for (const block of searchBlocks) {
    const urlMatch = MEETING_URL_RE.exec(block);
    if (urlMatch) {
      return urlMatch[0].replace(/[).,;]+$/, '');
    }
  }

  // 2. Explicit labeled location line (Venue:, Location:, Where:, Room:)
  for (const block of searchBlocks) {
    const labeled = LABELED_LOCATION_RE.exec(block);
    if (labeled?.[1]) {
      const cleaned = cleanLocationValue(labeled[1]);
      if (cleaned) return cleaned;
    }
  }

  // 3. Campus room code or online platform keyword
  for (const block of searchBlocks) {
    const campus = CAMPUS_LOCATION_RE.exec(block);
    if (campus?.[1]) {
      return cleanLocationValue(campus[1]);
    }
  }

  return null;
}

function extractOrganizerContact(snapshot: FormSnapshot): string | null {
  // Strictly scan static form header & descriptions (never user-entered responses)
  const staticHeaderBlocks = [
    snapshot.description,
    snapshot.title,
    ...snapshot.questions.map((q) => q.description),
  ].filter(Boolean);

  for (const block of staticHeaderBlocks) {
    const labeled = LABELED_CONTACT_RE.exec(block);
    if (labeled?.[1]) {
      const cleaned = labeled[1].trim().replace(/[.;,\s]+$/, '');
      if (cleaned) return cleaned;
    }
  }

  for (const block of staticHeaderBlocks) {
    const email = EMAIL_RE.exec(block);
    if (email) return email[0];
  }

  for (const block of staticHeaderBlocks) {
    const tgUrl = TELEGRAM_URL_RE.exec(block);
    if (tgUrl) return tgUrl[0];
    const handle = HANDLE_RE.exec(block);
    if (handle?.[1]) return handle[1];
  }

  return null;
}

/**
 * Extract a structured ExtractedEvent payload from a form snapshot and gatekeeper result.
 */
export function extractEvent(
  snapshot: FormSnapshot,
  gatekeeper: GatekeeperResult,
  referenceDate: Date = new Date(),
  submissionId: string = generateSubmissionId(),
): ExtractedEvent {
  const title = snapshot.title || 'Untitled Event';
  const canonicalUrl = getCanonicalFormUrl(snapshot.platform, snapshot.url);
  const selectedOptions = snapshot.questions.flatMap((q) => q.selectedOptions);
  const temporal = resolveDateTimeRange(snapshot, referenceDate);

  return {
    submissionId,
    title,
    eventCategory: classifyEventCategory(snapshot, selectedOptions),
    description: buildEventDescription(
      snapshot,
      title,
      temporal.matchedSelectedOption,
      canonicalUrl,
    ),
    startISO: temporal.startISO,
    endISO: temporal.endISO,
    isAllDay: temporal.isAllDay,
    timezone: getLocalTimezone(),
    location: extractLocation(snapshot),
    organizerContact: extractOrganizerContact(snapshot),
    sourcePlatform: snapshot.platform,
    sourceUrl: canonicalUrl,
    confidenceScore: gatekeeper.confidenceScore,
    extractedAt: new Date().toISOString(),
  };
}
