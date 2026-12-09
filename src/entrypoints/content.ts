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
  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = toastCss;
  shadow.appendChild(styleEl);

  const container = document.createElement('div');
  shadow.appendChild(container);

  (document.documentElement || document.body).appendChild(host);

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

function isSubmitTriggerElement(target: EventTarget | null, platform: FormPlatform): boolean {
  if (!(target instanceof Element)) return false;

  if (platform === 'google-forms') {
    const roleBtn = target.closest('div[role="button"]');
    if (roleBtn) {
      const label = (roleBtn.textContent ?? '').replace(/\s+/g, ' ').trim();
      const aria = (roleBtn.getAttribute('aria-label') ?? '').trim();
      if (/^submit$/i.test(label) || /^submit$/i.test(aria)) {
        return true;
      }
    }
  }

  if (platform === 'microsoft-forms') {
    const autoSubmit = target.closest('[data-automation-id*="submit" i]');
    if (autoSubmit) {
      const autoId = (autoSubmit.getAttribute('data-automation-id') ?? '').toLowerCase();
      if (!autoId.includes('another')) {
        return true;
      }
    }
    const btn = target.closest('button, div[role="button"]');
    if (btn) {
      const label = (btn.textContent ?? '').replace(/\s+/g, ' ').trim();
      const aria = (btn.getAttribute('aria-label') ?? '').trim();
      if (
        /^submit(\s+(form|response|registration))?$/i.test(label) ||
        /^submit(\s+(form|response|registration))?$/i.test(aria)
      ) {
        return true;
      }
    }
  }

  const submitInput = target.closest('button[type="submit"], input[type="submit"]');
  return Boolean(submitInput);
}

/**
 * Verify whether a Submit button is actually rendered on the current page/section.
 * Prevents multi-page Google Forms "Next" section submits (which fire a native <form> submit)
 * from being misclassified as final form submission.
 */
function hasVisibleSubmitButton(platform: FormPlatform): boolean {
  if (platform === 'google-forms') {
    const buttons = document.querySelectorAll('div[role="button"], button, input[type="submit"]');
    return Array.from(buttons).some((el) => {
      if (el instanceof HTMLElement && el.offsetParent === null) return false;
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      const aria = (el.getAttribute('aria-label') ?? '').trim();
      return /^submit$/i.test(text) || /^submit$/i.test(aria) || el.matches('input[type="submit"]');
    });
  }

  if (platform === 'microsoft-forms') {
    if (document.querySelector('[data-automation-id="submitButton"]')) {
      return true;
    }
    const buttons = document.querySelectorAll('button, div[role="button"], input[type="submit"]');
    return Array.from(buttons).some((el) => {
      if (el instanceof HTMLElement && el.offsetParent === null) return false;
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      const aria = (el.getAttribute('aria-label') ?? '').trim();
      return (
        /^submit(\s+(form|response|registration))?$/i.test(text) ||
        /^submit(\s+(form|response|registration))?$/i.test(aria) ||
        el.matches('input[type="submit"]')
      );
    });
  }

  return false;
}

function isStepTransitionElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const clickable = target.closest('button, div[role="button"]');
  if (!clickable) return false;

  const text = (clickable.textContent ?? '').replace(/\s+/g, ' ').trim();
  const aria = (clickable.getAttribute('aria-label') ?? '').trim();
  const autoId = (clickable.getAttribute('data-automation-id') ?? '').toLowerCase();

  return (
    autoId.includes('start') ||
    autoId.includes('next') ||
    autoId.includes('back') ||
    /^(start(\s+now)?|begin|next|continue|back|previous)$/i.test(text) ||
    /^(start(\s+now)?|begin|next|continue|back|previous)$/i.test(aria)
  );
}

function isSelectionControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      '[role="radio"], [role="checkbox"], [role="option"], [role="listbox"], [role="combobox"], select, label, input[type="radio"], input[type="checkbox"]',
    ),
  );
}

function getStructuralFingerprint(snapshot: FormSnapshot): string {
  const questionSummary = snapshot.questions
    .map(
      (q) =>
        `${q.label}|${q.hasDateInput ? 'd' : ''}${q.hasTimeInput ? 't' : ''}${q.hasScaleWidget ? 's' : ''}|${q.allOptions.length}`,
    )
    .join(';');
  return `${snapshot.isConfirmationPage ? '1' : '0'}::${snapshot.title}::${snapshot.description.length}::${questionSummary}`;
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
      if (!settings.enabled) {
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
            '[Form2Cal] Submission captured (spa-confirmation-fallback) — ExtractedEvent:',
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
          console.log('[Form2Cal] Event registration form detected:', {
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

      void clearDraft(formKey);
      hasCrossPageDraft = false;

      console.log(
        `[Form2Cal] Submission captured (${triggerSource}) — ExtractedEvent:`,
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
          console.error('[Form2Cal] Failed to save pendingEvent to chrome.storage.local:', err);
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

    const evaluateCurrentDom = async (force = false) => {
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
        // Ensure banner stays mounted if DOM settled and we're actively tracking
        if (activeGatekeeper?.isEventForm && activeOverlayKind === 'none' && !bannerClosedByUser) {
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
          console.log('[Form2Cal] Event registration form detected:', {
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

      if (msg.type === 'FORM2CAL_GET_TAB_STATUS') {
        void (async () => {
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

          sendResponse({
            onSupportedForm: !liveSnapshot.isConfirmationPage,
            platform,
            isTracking,
            hasDraft,
            eventTitle: merged.title || undefined,
            confidenceScore: gk.confidenceScore,
          } satisfies TabStatusResponse);
        })();
        return true;
      }

      if (msg.type === 'FORM2CAL_PREVIEW_DRAFT') {
        void openDraftPreview().then(() => {
          sendResponse({
            success: true,
            message: 'Opened parsed details preview.',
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

    const observer = new MutationObserver(() => {
      scheduleEvaluation(false);
    });

    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }

    // Re-evaluate cleanly on bfcache Back/Forward restores or SPA history changes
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

    // Run immediately on initial load/reload AND schedule a settled follow-up check
    void evaluateCurrentDom(true);
    scheduleEvaluation(false);
  },
});
