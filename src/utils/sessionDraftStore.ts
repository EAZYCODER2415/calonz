import type {
  ExtractedEvent,
  FormQuestionSnapshot,
  FormSnapshot,
  SessionDraftRecord,
  StoredPendingEvent,
} from './types';

const MAX_CONSUMED_IDS = 50;
const CONSUMED_IDS_KEY = 'consumedSubmissionIds';
const PENDING_EVENT_KEY = 'pendingEvent';

function isGenericPlatformTitle(title: string): boolean {
  return /^(google forms|microsoft forms|untitled form)?$/i.test(title.trim());
}

function mergeDescriptions(prevDesc: string, nextDesc: string): string {
  const seen = new Set<string>();
  const lines: string[] = [];

  for (const block of [prevDesc, nextDesc]) {
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line && !seen.has(line)) {
        seen.add(line);
        lines.push(line);
      }
    }
  }
  return lines.join('\n');
}

function uniqueStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function normalizeQuestionKey(label: string, index: number): string {
  const normalized = label.toLowerCase().replace(/\s+/g, ' ').trim();
  return normalized || `__q_${index}`;
}

function mergeQuestion(
  prev: FormQuestionSnapshot,
  curr: FormQuestionSnapshot,
): FormQuestionSnapshot {
  return {
    label: curr.label || prev.label,
    description: mergeDescriptions(prev.description, curr.description),
    inputTypes: uniqueStrings([...prev.inputTypes, ...curr.inputTypes]),
    textValues: curr.textValues.length > 0 ? curr.textValues : prev.textValues,
    selectedOptions: curr.selectedOptions,
    allOptions: uniqueStrings([...prev.allOptions, ...curr.allOptions]),
    hasDateInput: prev.hasDateInput || curr.hasDateInput,
    hasTimeInput: prev.hasTimeInput || curr.hasTimeInput,
    hasScaleWidget: prev.hasScaleWidget || curr.hasScaleWidget,
    dateValue: curr.dateValue ?? prev.dateValue,
    timeValue: curr.timeValue ?? prev.timeValue,
  };
}

/**
 * Non-destructively merge an earlier form snapshot (e.g., "Start Now" cover screen or
 * Page 1 of a multi-section form) with the live DOM snapshot.
 * If the live DOM has already unmounted its questions (fast-submit race), all prior
 * questions and selections are preserved intact.
 */
export function mergeFormSnapshots(
  previous: FormSnapshot | null,
  current: FormSnapshot,
): FormSnapshot {
  if (!previous) return current;

  // Never let a post-submit confirmation screen ("Thanks!", "Your response was submitted")
  // overwrite the captured form title, description, or questions from before submission.
  if (current.isConfirmationPage) {
    return {
      ...previous,
      isConfirmationPage: true,
    };
  }

  const title = !isGenericPlatformTitle(current.title)
    ? current.title
    : !isGenericPlatformTitle(previous.title)
      ? previous.title
      : current.title || previous.title;

  const description = mergeDescriptions(previous.description, current.description);

  let mergedQuestions: FormQuestionSnapshot[];
  if (current.questions.length === 0) {
    mergedQuestions = previous.questions;
  } else {
    const prevByKey = new Map<string, FormQuestionSnapshot>();
    previous.questions.forEach((q, idx) => {
      prevByKey.set(normalizeQuestionKey(q.label, idx), q);
    });

    const seenKeys = new Set<string>();
    const updatedCurrent = current.questions.map((currQ, idx) => {
      const key = normalizeQuestionKey(currQ.label, idx);
      seenKeys.add(key);
      const prevQ = prevByKey.get(key);
      return prevQ ? mergeQuestion(prevQ, currQ) : currQ;
    });

    const retainedPrevious = previous.questions.filter((q, idx) => {
      const key = normalizeQuestionKey(q.label, idx);
      return !seenKeys.has(key);
    });

    mergedQuestions = [...updatedCurrent, ...retainedPrevious];
  }

  const staticParts = [
    title,
    description,
    ...mergedQuestions.flatMap((q) => [q.label, q.description, ...q.allOptions]),
  ].filter(Boolean);

  return {
    ...current,
    title,
    description,
    questions: mergedQuestions,
    staticText: staticParts.join('\n'),
    hasScaleWidgets: previous.hasScaleWidgets || current.hasScaleWidgets,
  };
}

function sanitizeSnapshotForSession(snapshot: FormSnapshot): FormSnapshot {
  return {
    ...snapshot,
    // Keep question metadata, options, and date/time values while minimizing free-text PII
    questions: snapshot.questions.map((q) => ({
      ...q,
      textValues: q.hasDateInput || q.hasTimeInput ? q.textValues : [],
    })),
  };
}

export async function loadDraft(formKey: string): Promise<FormSnapshot | null> {
  try {
    if (browser.storage?.session) {
      const stored = await browser.storage.session.get(formKey);
      const record = stored?.[formKey] as SessionDraftRecord | undefined;
      if (record?.snapshot) {
        return record.snapshot;
      }
    }
  } catch {
    // Fall back to tab-scoped sessionStorage below
  }

  try {
    const raw = window.sessionStorage.getItem(formKey);
    if (!raw) return null;
    const record = JSON.parse(raw) as SessionDraftRecord;
    return record?.snapshot ?? null;
  } catch {
    return null;
  }
}

export async function saveDraft(formKey: string, snapshot: FormSnapshot): Promise<void> {
  const record: SessionDraftRecord = {
    formKey,
    snapshot: sanitizeSnapshotForSession(snapshot),
    updatedAt: new Date().toISOString(),
  };

  let savedToChromeSession = false;
  try {
    if (browser.storage?.session) {
      await browser.storage.session.set({ [formKey]: record });
      savedToChromeSession = true;
    }
  } catch {
    savedToChromeSession = false;
  }

  // Also mirror to window.sessionStorage synchronously as a fast-navigation safety net
  try {
    window.sessionStorage.setItem(formKey, JSON.stringify(record));
  } catch {
    if (!savedToChromeSession) {
      // Ignore restricted storage environments
    }
  }
}

export async function clearDraft(formKey: string): Promise<void> {
  try {
    if (browser.storage?.session) {
      await browser.storage.session.remove(formKey);
    }
  } catch {
    // Ignore
  }

  try {
    window.sessionStorage.removeItem(formKey);
  } catch {
    // Ignore
  }
}

/**
 * Save a newly captured submission under chrome.storage.local.pendingEvent with consumed: false.
 */
export async function savePendingSubmission(
  event: ExtractedEvent,
): Promise<StoredPendingEvent> {
  const storedEvent: StoredPendingEvent = {
    ...event,
    consumed: false,
  };
  await browser.storage.local.set({ [PENDING_EVENT_KEY]: storedEvent });
  return storedEvent;
}

/**
 * Check whether a submissionId has already been consumed by the confirmation toast
 * or Zero-Click Auto-Add flow.
 */
export async function isSubmissionConsumed(submissionId: string): Promise<boolean> {
  if (!submissionId) return false;
  const data = await browser.storage.local.get([CONSUMED_IDS_KEY, PENDING_EVENT_KEY]);
  const consumedIds = (data[CONSUMED_IDS_KEY] as string[] | undefined) ?? [];
  if (consumedIds.includes(submissionId)) {
    return true;
  }

  const pending = data[PENDING_EVENT_KEY] as StoredPendingEvent | undefined;
  return Boolean(pending && pending.submissionId === submissionId && pending.consumed);
}

/**
 * Mark a submissionId as consumed in chrome.storage.local so refreshing /formResponse
 * or navigating Back/Forward never triggers duplicate toasts or duplicate calendar entries.
 */
export async function markSubmissionConsumed(submissionId: string): Promise<void> {
  if (!submissionId) return;

  const data = await browser.storage.local.get([CONSUMED_IDS_KEY, PENDING_EVENT_KEY]);
  const existingIds = (data[CONSUMED_IDS_KEY] as string[] | undefined) ?? [];
  const nextIds = existingIds.includes(submissionId)
    ? existingIds
    : [...existingIds, submissionId].slice(-MAX_CONSUMED_IDS);

  const updates: Record<string, unknown> = {
    [CONSUMED_IDS_KEY]: nextIds,
  };

  const pending = data[PENDING_EVENT_KEY] as StoredPendingEvent | undefined;
  if (pending && pending.submissionId === submissionId) {
    updates[PENDING_EVENT_KEY] = {
      ...pending,
      consumed: true,
      consumedAt: new Date().toISOString(),
    } satisfies StoredPendingEvent;
  }

  await browser.storage.local.set(updates);
}

/**
 * Retrieve the latest unconsumed pending event (returns null if already consumed).
 */
export async function getUnconsumedPendingEvent(): Promise<StoredPendingEvent | null> {
  const data = await browser.storage.local.get([PENDING_EVENT_KEY, CONSUMED_IDS_KEY]);
  const pending = data[PENDING_EVENT_KEY] as StoredPendingEvent | undefined;
  if (!pending) return null;

  const consumedIds = (data[CONSUMED_IDS_KEY] as string[] | undefined) ?? [];
  if (pending.consumed || consumedIds.includes(pending.submissionId)) {
    return null;
  }
  return pending;
}
