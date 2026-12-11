import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConfirmationToast } from '@/components/ConfirmationToast';
import toastCss from '@/components/ConfirmationToast.css?inline';
import { LiveStatusBanner } from '@/components/LiveStatusBanner';
import { extractEvent } from '@/utils/eventExtractor';
import { evaluateEventForm } from '@/utils/eventGatekeeper';
import { readFormSnapshot } from '@/utils/formDomReader';
import {
  detectPlatform,
  getCanonicalFormKey,
  isFormEditorPage,
} from '@/utils/platformDetector';
import {
  clearDraft,
  getUnconsumedPendingEvent,
  loadDraft,
  markSubmissionConsumed,
  mergeFormSnapshots,
  saveDraft,
  savePendingSubmission,
} from '@/utils/sessionDraftStore';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  loadSettings,
  resolveActiveCalendar,
} from '@/utils/settingsStore';
import type {
  CalendarTarget,
  ExtractedEvent,
  Form2CalMessage,
  FormPlatform,
  FormSnapshot,
  GatekeeperResult,
  PreviewDraftResponse,
  TabStatusResponse,
  UserSettings,
} from '@/utils/types';

const CAPTURE_DEBOUNCE_MS = 1500;
const STEP_TRANSITION_GUARD_MS = 2500;
const MUTATION_DEBOUNCE_MS = 250;
const INPUT_SYNC_DEBOUNCE_MS = 250;
const RECENT_PENDING_WINDOW_MS = 3 * 60 * 1000;
const OVERLAY_HOST_ID = 'form2cal-toast-host';

type ActiveOverlayKind = 'none' | 'banner' | 'toast';

let activeOverlayRoot: Root | null = null;
let activeOverlayHost: HTMLElement | null = null;
let activeOverlayKind: ActiveOverlayKind = 'none';

function ensureOverlayRoot(): Root {
  if (activeOverlayRoot && activeOverlayHost && activeOverlayHost.isConnected) {
    return activeOverlayRoot;
  }

  unmountOverlay();

  const host = document.createElement('div');
  host.id = OVERLAY_HOST_ID;
  host.style.setProperty('position', 'fixed', 'important');
  host.style.setProperty('top', '20px', 'important');
  host.style.setProperty('right', '20px', 'important');
  host.style.setProperty('z-index', '2147483647', 'important');
  host.style.setProperty('display', 'block', 'important');
  host.style.setProperty('visibility', 'visible', 'important');
  host.style.setProperty('opacity', '1', 'important');
  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = toastCss;
  shadow.appendChild(styleEl);

  const container = document.createElement('div');
  shadow.appendChild(container);

  (document.body || document.documentElement).appendChild(host);

  const root = createRoot(container);
  activeOverlayHost = host;
  activeOverlayRoot = root;
  return root;
}

function unmountOverlay(): void {
  if (activeOverlayRoot) {
    activeOverlayRoot.unmount();
    activeOverlayRoot = null;
  }
  if (activeOverlayHost) {
    activeOverlayHost.remove();
    activeOverlayHost = null;
  }
  const orphan = document.getElementById(OVERLAY_HOST_ID);
  if (orphan) orphan.remove();
  activeOverlayKind = 'none';
}

function formatBannerSchedule(event: ExtractedEvent): string | undefined {
  if (!event.startISO) return undefined;
  if (event.isAllDay) return `${event.startISO} · All day`;

  const start = new Date(event.startISO);
  if (Number.isNaN(start.getTime())) return undefined;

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

function mountLiveStatusBanner(options: {
  eventTitle?: string;
  scheduleSummary?: string;
  location?: string | null;
  hasDraft: boolean;
  onPreview: () => void;
  onClose: () => void;
}): void {
  const root = ensureOverlayRoot();
  activeOverlayKind = 'banner';
  root.render(
    createElement(LiveStatusBanner, {
      eventTitle: options.eventTitle,
      scheduleSummary: options.scheduleSummary,
      location: options.location,
      hasDraft: options.hasDraft,
      onPreview: options.onPreview,
      onClose: options.onClose,
    }),
  );
}

function mountConfirmationToast(
  event: ExtractedEvent,
  options: {
    defaultTarget: CalendarTarget;
    reviewBeforeSaving: boolean;
    onBack?: () => void;
  },
): void {
  unmountOverlay();
  const root = ensureOverlayRoot();
  activeOverlayKind = 'toast';

  root.render(
    createElement(ConfirmationToast, {
      event,
      defaultTarget: options.defaultTarget,
      reviewBeforeSaving: options.reviewBeforeSaving,
      onBack: options.onBack,
      onDismiss: unmountOverlay,
    }),
  );
}

const SUBMIT_BUTTON_LABEL_RE =
  /^(submit(\s+(form|response|registration))?|send(\s+response)?|register(\s+now)?|confirm(\s+registration)?)$/i;

const STEP_TRANSITION_LABEL_RE =
  /^(start(\s+now)?|begin|next(\s+(page|section))?|continue|back|previous(\s+(page|section))?)$/i;

function isVisibleButton(el: Element): boolean {
  if (el.closest(`#${OVERLAY_HOST_ID}`)) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el instanceof HTMLElement) {
    if (el.hidden) return false;
    const style = window.getComputedStyle?.(el);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  }
  return true;
}

function isSubmitButtonElement(el: Element): boolean {
  if (!isVisibleButton(el)) return false;

  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const aria = (el.getAttribute('aria-label') ?? '').trim();
  if (/submit\s+another/i.test(text) || /submit\s+another/i.test(aria)) {
    return false;
  }

  if (el.matches('button[type="submit"], input[type="submit"]')) {
    return !STEP_TRANSITION_LABEL_RE.test(text) && !STEP_TRANSITION_LABEL_RE.test(aria);
  }

  return SUBMIT_BUTTON_LABEL_RE.test(text) || SUBMIT_BUTTON_LABEL_RE.test(aria);
}

function isSubmitTriggerElement(target: EventTarget | null, _platform: FormPlatform): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(`#${OVERLAY_HOST_ID}`)) return false;

  const clickable = target.closest('button, [role="button"], input[type="submit"]');
  return clickable ? isSubmitButtonElement(clickable) : false;
}

/**
 * Verify whether a Submit button is actually rendered on the current page/section.
 * Prevents multi-page "Next" section submits (which fire a native <form> submit)
 * from being misclassified as final form submission.
 */
function hasVisibleSubmitButton(_platform: FormPlatform): boolean {
  const buttons = document.querySelectorAll('button, [role="button"], input[type="submit"]');
  return Array.from(buttons).some(isSubmitButtonElement);
}

function isStepTransitionElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(`#${OVERLAY_HOST_ID}`)) return false;

  const clickable = target.closest('button, [role="button"]');
  if (!clickable || !isVisibleButton(clickable)) return false;

  const text = (clickable.textContent ?? '').replace(/\s+/g, ' ').trim();
  const aria = (clickable.getAttribute('aria-label') ?? '').trim();

  return STEP_TRANSITION_LABEL_RE.test(text) || STEP_TRANSITION_LABEL_RE.test(aria);
}

function isSelectionControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      '[role="radio"], [role="checkbox"], [role="option"], [role="listbox"], [role="combobox"], select, label, input[type="radio"], input[type="checkbox"]',
    ),
  );
}

function describeSkipReason(result: GatekeeperResult): string {
  if (result.signals.negativePenalties.matched) {
    return 'Skipped as a feedback, survey, or past-event form';
  }
  if (!result.signals.temporal.matched) {
    return 'No event date or time detected on this page yet';
  }
  if (!result.signals.attendeeIdentity.matched && !result.signals.eventSemantics.matched) {
    return 'No event or registration fields detected on this page yet';
  }
  return 'Not enough event details detected yet';
}

function getStructuralFingerprint(snapshot: FormSnapshot): string {
  const questionSummary = snapshot.questions
    .map(
      (q) =>
        `${q.label}|${q.description.length}|${q.hasDateInput ? 'd' : ''}${q.hasTimeInput ? 't' : ''}${q.hasScaleWidget ? 's' : ''}|${q.allOptions.join(',')}`,
    )
    .join(';');
  return `${snapshot.isConfirmationPage ? '1' : '0'}::${snapshot.title}::${snapshot.description}::${questionSummary}`;
}

export default defineContentScript({
  matches: [
    'https://docs.google.com/forms/*',
    'https://forms.office.com/*',
    'https://forms.cloud.microsoft/*',
  ],
  runAt: 'document_idle',

  async main() {
    const platform = detectPlatform(window.location.href);
    if (!platform || isFormEditorPage(platform, window.location.href)) {
      return;
    }

    const formKey = getCanonicalFormKey(platform, window.location.href);
    const loadedDraft = await loadDraft(formKey);
    let accumulatedSnapshot: FormSnapshot | null = loadedDraft;
    let hasCrossPageDraft = Boolean(loadedDraft);
    let activeGatekeeper: GatekeeperResult | null = null;
    let submitHooksAttached = false;
    let bannerClosedByUser = false;
    let lastFingerprint = '';
    let lastSectionKey = '';
    let lastCaptureTime = 0;
    let lastStepTransitionTime = 0;
    let hasSubmitted = false;
    let confirmationHandled = false;
    let inFlightPendingEvent: ExtractedEvent | null = null;
    let inFlightSavePromise: Promise<void> | null = null;
    let evalTimer: number | undefined;
    let inputSyncTimer: number | undefined;
    let evaluatingDom = false;
    let queuedEvalForce: boolean | null = null;

    const showInPageLiveBanner = (gatekeeperOverride?: GatekeeperResult | null) => {
      if (bannerClosedByUser || activeOverlayKind === 'toast') return;
      if (!accumulatedSnapshot || accumulatedSnapshot.isConfirmationPage) return;

      const gk = gatekeeperOverride ?? activeGatekeeper ?? evaluateEventForm(accumulatedSnapshot);
      const preview = extractEvent(accumulatedSnapshot, gk);

      mountLiveStatusBanner({
        eventTitle: preview.title !== 'Untitled Event' ? preview.title : undefined,
        scheduleSummary: formatBannerSchedule(preview),
        location: preview.location,
        hasDraft: Boolean(accumulatedSnapshot.title || accumulatedSnapshot.questions.length > 0),
        onPreview: () => {
          void openDraftPreview();
        },
        onClose: () => {
          bannerClosedByUser = true;
          unmountOverlay();
        },
      });
    };

    const openDraftPreview = async () => {
      const liveSnapshot = readFormSnapshot(platform);
      const merged = mergeFormSnapshots(accumulatedSnapshot, liveSnapshot);
      accumulatedSnapshot = merged;

      const gk = evaluateEventForm(merged);
      const settings = await loadSettings();
      const extracted = extractEvent(merged, gk);
      const defaultTarget: CalendarTarget =
        resolveActiveCalendar(settings) ?? settings.preferredCalendar;

      mountConfirmationToast(extracted, {
        defaultTarget,
        reviewBeforeSaving: true,
        onBack: () => {
          activeOverlayKind = 'none';
          bannerClosedByUser = false;
          showInPageLiveBanner(gk);
        },
      });
    };

    const generateSubmissionId = (): string =>
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `f2c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    const handleConfirmationView = async () => {
      if (confirmationHandled) return;
      confirmationHandled = true;

      const wasBannerVisible = activeOverlayKind === 'banner';
      const draftBeforeClear =
        accumulatedSnapshot && !accumulatedSnapshot.isConfirmationPage
          ? accumulatedSnapshot
          : await loadDraft(formKey);

      if (inFlightSavePromise) {
        try {
          await inFlightSavePromise;
        } catch {
          // Proceed with in-memory fallback below
        }
      }

      const settings = await loadSettings();
      const bodyText = document.body?.innerText ?? '';
      const isClosedOrAlreadyResponded =
        /no longer accepting responses|this form is currently not accepting responses|you've already responded|already submitted this form/i.test(
          bodyText,
        );
      if (!settings.enabled || isClosedOrAlreadyResponded) {
        if (activeOverlayKind === 'banner') unmountOverlay();
        await clearDraft(formKey);
        hasCrossPageDraft = false;
        inFlightPendingEvent = null;
        return;
      }

      let eventToShow: ExtractedEvent | null = null;

      if (inFlightPendingEvent) {
        eventToShow = inFlightPendingEvent;
        inFlightPendingEvent = null;
      } else {
        const unconsumed = await getUnconsumedPendingEvent();
        if (unconsumed) {
          const eventFormKey = getCanonicalFormKey(unconsumed.sourcePlatform, unconsumed.sourceUrl);
          const isSameForm = eventFormKey === formKey;
          const extractedAgeMs = Date.now() - new Date(unconsumed.extractedAt).getTime();
          const isRecentSamePlatform =
            unconsumed.sourcePlatform === platform &&
            extractedAgeMs >= 0 &&
            extractedAgeMs <= RECENT_PENDING_WINDOW_MS;

          if (isSameForm || isRecentSamePlatform) {
            eventToShow = unconsumed;
          }
        }
      }

      // SPA fallback (especially for Microsoft Forms): if the form transitioned in-place to
      // the thank-you view without a matching submit-button hook firing, extract directly
      // from the accumulated pre-submit snapshot so the live banner becomes a confirmation toast.
      if (!eventToShow && draftBeforeClear && !draftBeforeClear.isConfirmationPage) {
        const fallbackGk = activeGatekeeper ?? evaluateEventForm(draftBeforeClear);
        if (fallbackGk.isEventForm || wasBannerVisible) {
          const submissionId = generateSubmissionId();
          const fallbackEvent = extractEvent(
            draftBeforeClear,
            fallbackGk,
            new Date(),
            submissionId,
          );
          console.log(
            '[CalOnz] Submission captured (spa-confirmation-fallback) — ExtractedEvent:',
            fallbackEvent,
          );
          try {
            await savePendingSubmission(fallbackEvent);
          } catch {
            // Still render toast even if storage write fails transiently
          }
          eventToShow = fallbackEvent;
        }
      }

      await clearDraft(formKey);
      hasCrossPageDraft = false;

      if (!eventToShow) {
        if (activeOverlayKind === 'banner') {
          unmountOverlay();
        }
        return;
      }

      // Mark consumed immediately before mounting so refreshes never duplicate the toast or save
      await markSubmissionConsumed(eventToShow.submissionId);

      const resolvedTarget = resolveActiveCalendar(settings);
      const defaultTarget: CalendarTarget = resolvedTarget ?? settings.preferredCalendar;
      const reviewBeforeSaving = settings.reviewBeforeSaving || resolvedTarget === null;

      mountConfirmationToast(eventToShow, {
        defaultTarget,
        reviewBeforeSaving,
      });
    };

    const syncLiveDraft = (reEvaluateGatekeeper: boolean) => {
      const liveSnapshot = readFormSnapshot(platform);
      if (liveSnapshot.isConfirmationPage) return;

      accumulatedSnapshot = mergeFormSnapshots(accumulatedSnapshot, liveSnapshot);
      void saveDraft(formKey, accumulatedSnapshot);

      const result = evaluateEventForm(accumulatedSnapshot);
      if (result.isEventForm) {
        const wasAlreadyActive = Boolean(activeGatekeeper);
        activeGatekeeper = result;
        if (!wasAlreadyActive) {
          console.log('[CalOnz] Event registration form detected:', {
            platform,
            title: accumulatedSnapshot.title,
            confidenceScore: result.confidenceScore,
            signals: result.signals,
          });
          attachSubmitHooks();
        }
        // Always refresh the in-page live banner so edited dates/timeslots update immediately
        showInPageLiveBanner(result);
      } else if (reEvaluateGatekeeper && hasCrossPageDraft) {
        const hasPartialContinuitySignals =
          !result.signals.negativePenalties.matched &&
          (result.signals.temporal.matched || result.signals.eventSemantics.matched);
        if (hasPartialContinuitySignals) {
          attachSubmitHooks();
          showInPageLiveBanner(result);
        }
      }
    };

    const scheduleInputSync = (reEvaluateGatekeeper = false) => {
      if (inputSyncTimer !== undefined) window.clearTimeout(inputSyncTimer);
      inputSyncTimer = window.setTimeout(() => {
        syncLiveDraft(reEvaluateGatekeeper);
      }, INPUT_SYNC_DEBOUNCE_MS);
    };

    const captureAndPersist = (triggerSource: string) => {
      const effectiveGatekeeper =
        activeGatekeeper ??
        (accumulatedSnapshot && !accumulatedSnapshot.isConfirmationPage
          ? evaluateEventForm(accumulatedSnapshot)
          : null);

      if (!effectiveGatekeeper || (!effectiveGatekeeper.isEventForm && activeOverlayKind !== 'banner')) {
        return;
      }

      // Guard against multi-page Google Forms "Next" button firing a native <form> submit event
      if (triggerSource === 'form-submit') {
        if (
          Date.now() - lastStepTransitionTime < STEP_TRANSITION_GUARD_MS ||
          !hasVisibleSubmitButton(platform)
        ) {
          return;
        }
      }

      const now = Date.now();
      if (now - lastCaptureTime < CAPTURE_DEBOUNCE_MS) {
        return;
      }
      lastCaptureTime = now;
      hasSubmitted = true;

      if (inputSyncTimer !== undefined) {
        window.clearTimeout(inputSyncTimer);
        inputSyncTimer = undefined;
      }

      const liveSnapshot = readFormSnapshot(platform);
      const mergedSnapshot = liveSnapshot.isConfirmationPage
        ? (accumulatedSnapshot ?? liveSnapshot)
        : mergeFormSnapshots(accumulatedSnapshot, liveSnapshot);
      accumulatedSnapshot = mergedSnapshot;

      const submissionId = generateSubmissionId();
      const extractedEvent = extractEvent(
        mergedSnapshot,
        effectiveGatekeeper,
        new Date(),
        submissionId,
      );
      inFlightPendingEvent = extractedEvent;

      console.log(
        `[CalOnz] Submission captured (${triggerSource}) — ExtractedEvent:`,
        extractedEvent,
      );

      inFlightSavePromise = savePendingSubmission(extractedEvent)
        .then(() => {
          if (activeOverlayKind !== 'toast') {
            confirmationHandled = false;
            scheduleEvaluation();
          }
        })
        .catch((err) => {
          console.error('[CalOnz] Failed to save pendingEvent to chrome.storage.local:', err);
        })
        .finally(() => {
          inFlightSavePromise = null;
        });
    };

    const attachSubmitHooks = () => {
      if (submitHooksAttached) return;
      submitHooksAttached = true;

      document.addEventListener(
        'pointerdown',
        (event) => {
          if (isSubmitTriggerElement(event.target, platform)) {
            captureAndPersist('pointerdown');
          }
        },
        true,
      );

      document.addEventListener(
        'click',
        (event) => {
          if (isSubmitTriggerElement(event.target, platform)) {
            captureAndPersist('click');
          }
        },
        true,
      );

      document.addEventListener(
        'keydown',
        (event) => {
          if (
            (event.key === 'Enter' || event.key === ' ') &&
            isSubmitTriggerElement(event.target, platform)
          ) {
            captureAndPersist('keydown');
          }
        },
        true,
      );

      document.addEventListener(
        'submit',
        () => {
          captureAndPersist('form-submit');
        },
        true,
      );
    };

    const runEvaluateCurrentDom = async (force = false) => {
      const settings = await loadSettings();
      if (!settings.enabled) {
        if (activeOverlayKind === 'banner') unmountOverlay();
        return;
      }

      const liveSnapshot = readFormSnapshot(platform);

      if (liveSnapshot.isConfirmationPage) {
        // Keep observer active so SPA "Submit another response" or Back transitions are detected
        await handleConfirmationView();
        return;
      }

      // If transitioning back from a confirmation view (e.g. "Submit another response"), reset state
      if (confirmationHandled) {
        confirmationHandled = false;
        hasSubmitted = false;
        inFlightPendingEvent = null;
        bannerClosedByUser = false;
        activeGatekeeper = null;
        accumulatedSnapshot = null;
        lastFingerprint = '';
        lastSectionKey = '';
      }

      const fingerprint = getStructuralFingerprint(liveSnapshot);
      const sectionKey = liveSnapshot.questions.map((q) => q.label).join('|');
      const isNewSection = Boolean(sectionKey && sectionKey !== lastSectionKey);

      if (!force && fingerprint === lastFingerprint) {
        // Ensure banner stays mounted if DOM settled or host was detached while we're actively tracking
        const bannerDetached =
          activeOverlayKind === 'none' || !activeOverlayHost || !activeOverlayHost.isConnected;
        if (activeGatekeeper?.isEventForm && bannerDetached && !bannerClosedByUser) {
          showInPageLiveBanner(activeGatekeeper);
        }
        return;
      }
      lastFingerprint = fingerprint;

      if (isNewSection) {
        lastSectionKey = sectionKey;
        // Re-show and update the live banner when moving to a new form page/section
        bannerClosedByUser = false;
      }

      accumulatedSnapshot = mergeFormSnapshots(accumulatedSnapshot, liveSnapshot);
      void saveDraft(formKey, accumulatedSnapshot);

      if (
        !accumulatedSnapshot.title &&
        !accumulatedSnapshot.description &&
        accumulatedSnapshot.questions.length === 0
      ) {
        return;
      }

      const result = evaluateEventForm(accumulatedSnapshot);

      const hasPartialContinuitySignals =
        hasCrossPageDraft &&
        !result.signals.negativePenalties.matched &&
        (result.signals.temporal.matched || result.signals.eventSemantics.matched);

      if (result.isEventForm) {
        const wasAlreadyActive = Boolean(activeGatekeeper);
        activeGatekeeper = result;

        if (!wasAlreadyActive) {
          console.log('[CalOnz] Event registration form detected:', {
            platform,
            title: accumulatedSnapshot.title,
            confidenceScore: result.confidenceScore,
            signals: result.signals,
          });
          attachSubmitHooks();
        }
        showInPageLiveBanner(result);
      } else if (hasPartialContinuitySignals) {
        attachSubmitHooks();
        showInPageLiveBanner(result);
      } else {
        console.log('[CalOnz] Form scanned (not tracking):', {
          platform,
          title: accumulatedSnapshot.title,
          confidenceScore: result.confidenceScore,
          reason: describeSkipReason(result),
          signals: result.signals,
        });
      }
    };

    const evaluateCurrentDom = async (force = false) => {
      if (evaluatingDom) {
        queuedEvalForce = queuedEvalForce === true || force;
        return;
      }
      evaluatingDom = true;
      try {
        await runEvaluateCurrentDom(force);
      } finally {
        evaluatingDom = false;
        if (queuedEvalForce !== null) {
          const nextForce = queuedEvalForce;
          queuedEvalForce = null;
          void evaluateCurrentDom(nextForce);
        }
      }
    };

    const scheduleEvaluation = (force = false) => {
      if (evalTimer !== undefined) window.clearTimeout(evalTimer);
      evalTimer = window.setTimeout(() => void evaluateCurrentDom(force), MUTATION_DEBOUNCE_MS);
    };

    // Hide/restore in-page status banner live if user toggles global Active/Paused in Popup
    browser.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync' || !changes[SETTINGS_STORAGE_KEY]?.newValue) return;
      const next = {
        ...DEFAULT_SETTINGS,
        ...(changes[SETTINGS_STORAGE_KEY].newValue as Partial<UserSettings>),
      };
      if (!next.enabled) {
        if (activeOverlayKind === 'banner') unmountOverlay();
      } else {
        bannerClosedByUser = false;
        scheduleEvaluation(true);
      }
    });

    browser.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
      const msg = message as Form2CalMessage | undefined;
      if (!msg || typeof msg !== 'object' || !('type' in msg)) {
        return undefined;
      }

      if (msg.type === 'FORM2CAL_GET_TAB_STATUS' || msg.type === 'FORM2CAL_SCAN_TAB') {
        void (async () => {
          try {
            if (msg.type === 'FORM2CAL_SCAN_TAB') {
              bannerClosedByUser = false;
              await evaluateCurrentDom(true);
            }

            const liveSnapshot = readFormSnapshot(platform);
            const merged = mergeFormSnapshots(accumulatedSnapshot, liveSnapshot);
            const gk = evaluateEventForm(merged);

            const hasPartialContinuitySignals =
              hasCrossPageDraft &&
              !liveSnapshot.isConfirmationPage &&
              !gk.signals.negativePenalties.matched &&
              (gk.signals.temporal.matched || gk.signals.eventSemantics.matched);

            const isTracking =
              !liveSnapshot.isConfirmationPage &&
              (Boolean(activeGatekeeper?.isEventForm) || gk.isEventForm || hasPartialContinuitySignals);

            const hasDraft = isTracking && Boolean(merged.title || merged.questions.length > 0);

            if (msg.type === 'FORM2CAL_SCAN_TAB' && !liveSnapshot.isConfirmationPage) {
              accumulatedSnapshot = merged;
              if (isTracking) {
                activeGatekeeper = gk;
                attachSubmitHooks();
                showInPageLiveBanner(gk);
              }
            }

            sendResponse({
              onSupportedForm: !liveSnapshot.isConfirmationPage,
              platform,
              isTracking,
              hasDraft,
              eventTitle: merged.title || undefined,
              confidenceScore: gk.confidenceScore,
              skipReason: isTracking ? undefined : describeSkipReason(gk),
            } satisfies TabStatusResponse);
          } catch {
            sendResponse({
              onSupportedForm: true,
              platform,
              isTracking: false,
              hasDraft: false,
            } satisfies TabStatusResponse);
          }
        })();
        return true;
      }

      if (msg.type === 'FORM2CAL_PREVIEW_DRAFT') {
        void openDraftPreview()
          .then(() => {
            sendResponse({
              success: true,
              message: 'Opened parsed details preview.',
            } satisfies PreviewDraftResponse);
          })
          .catch((err) => {
            sendResponse({
              success: false,
              message: err instanceof Error ? err.message : 'Could not open preview.',
            } satisfies PreviewDraftResponse);
          });
        return true;
      }

      return undefined;
    });

    document.addEventListener(
      'input',
      () => {
        hasSubmitted = false;
        scheduleInputSync(false);
      },
      true,
    );

    document.addEventListener(
      'change',
      () => {
        hasSubmitted = false;
        scheduleInputSync(true);
      },
      true,
    );

    document.addEventListener(
      'click',
      (event) => {
        if (isSelectionControlTarget(event.target)) {
          hasSubmitted = false;
          scheduleInputSync(true);
        }
      },
      true,
    );

    const recordStepTransition = (target: EventTarget | null) => {
      if (!isStepTransitionElement(target)) return;
      lastStepTransitionTime = Date.now();
      const preTransitionSnapshot = readFormSnapshot(platform);
      if (!preTransitionSnapshot.isConfirmationPage) {
        accumulatedSnapshot = mergeFormSnapshots(accumulatedSnapshot, preTransitionSnapshot);
        hasCrossPageDraft = true;
        void saveDraft(formKey, accumulatedSnapshot);
      }
    };

    document.addEventListener(
      'pointerdown',
      (event) => recordStepTransition(event.target),
      true,
    );

    document.addEventListener(
      'click',
      (event) => recordStepTransition(event.target),
      true,
    );

    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          recordStepTransition(event.target);
        }
      },
      true,
    );

    const observer = new MutationObserver((mutations) => {
      const onlyOwnOverlay = mutations.every((m) => {
        if (m.target instanceof Element && m.target.id === OVERLAY_HOST_ID) return true;
        const touchedNodes = [...Array.from(m.addedNodes), ...Array.from(m.removedNodes)];
        return (
          touchedNodes.length > 0 &&
          touchedNodes.every((n) => n instanceof Element && n.id === OVERLAY_HOST_ID)
        );
      });
      if (onlyOwnOverlay) return;
      scheduleEvaluation(false);
    });

    const observeTarget = document.body ?? document.documentElement;
    if (observeTarget) {
      observer.observe(observeTarget, { childList: true, subtree: true });
    }

    // Re-evaluate cleanly on full load, bfcache Back/Forward restores, or SPA history changes
    window.addEventListener('load', () => {
      scheduleEvaluation(true);
    });

    window.addEventListener('pageshow', () => {
      bannerClosedByUser = false;
      scheduleEvaluation(true);
    });

    window.addEventListener('popstate', () => {
      bannerClosedByUser = false;
      scheduleEvaluation(true);
    });

    window.addEventListener('hashchange', () => {
      bannerClosedByUser = false;
      scheduleEvaluation(true);
    });

    window.addEventListener('pagehide', () => {
      if (!hasSubmitted && accumulatedSnapshot && !accumulatedSnapshot.isConfirmationPage) {
        void saveDraft(formKey, accumulatedSnapshot);
      }
      if (evalTimer !== undefined) window.clearTimeout(evalTimer);
      if (inputSyncTimer !== undefined) window.clearTimeout(inputSyncTimer);
    });

    // Run immediately on initial load/reload AND schedule settled follow-up retries
    // so late-hydrating Google Forms / Microsoft Forms DOM always triggers the live banner
    void evaluateCurrentDom(true);
    window.setTimeout(() => {
      if (activeOverlayKind === 'none' && !bannerClosedByUser) {
        void evaluateCurrentDom(true);
      }
    }, 600);
    window.setTimeout(() => {
      if (activeOverlayKind === 'none' && !bannerClosedByUser) {
        void evaluateCurrentDom(true);
      }
    }, 1500);
  },
});
