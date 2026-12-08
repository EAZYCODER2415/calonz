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
  mergeFormSnapshots,
  saveDraft,
  savePendingSubmission,
} from '@/utils/sessionDraftStore';
import type { FormPlatform, FormSnapshot, GatekeeperResult } from '@/utils/types';

const CAPTURE_DEBOUNCE_MS = 1500;
const MUTATION_DEBOUNCE_MS = 300;
const INPUT_SYNC_DEBOUNCE_MS = 300;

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
    if (target.closest('button[data-automation-id="submitButton"]')) {
      return true;
    }
    const btn = target.closest('button');
    if (btn) {
      const label = (btn.textContent ?? '').replace(/\s+/g, ' ').trim();
      const aria = (btn.getAttribute('aria-label') ?? '').trim();
      if (/^submit$/i.test(label) || /^submit$/i.test(aria)) {
        return true;
      }
    }
  }

  const submitInput = target.closest('button[type="submit"], input[type="submit"]');
  return Boolean(submitInput);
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

/**
 * Structural fingerprint so routine typing does not re-run full gatekeeper scans,
 * while Start Now / Next / Back section swaps and option changes update cleanly.
 */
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
    let accumulatedSnapshot: FormSnapshot | null = await loadDraft(formKey);
    let activeGatekeeper: GatekeeperResult | null = null;
    let submitHooksAttached = false;
    let lastFingerprint = '';
    let lastCaptureTime = 0;
    let hasSubmitted = false;
    let evalTimer: number | undefined;
    let inputSyncTimer: number | undefined;

    const handleConfirmationView = async () => {
      await clearDraft(formKey);
      const unconsumed = await getUnconsumedPendingEvent();
      if (
        unconsumed &&
        getCanonicalFormKey(unconsumed.sourcePlatform, unconsumed.sourceUrl) === formKey
      ) {
        console.log('[Form2Cal] Confirmation page reached — unconsumed pendingEvent ready:', {
          submissionId: unconsumed.submissionId,
          title: unconsumed.title,
          consumed: unconsumed.consumed,
        });
      }
    };

    const syncLiveDraft = (reEvaluateGatekeeper: boolean) => {
      const liveSnapshot = readFormSnapshot(platform);
      if (liveSnapshot.isConfirmationPage) return;

      accumulatedSnapshot = mergeFormSnapshots(accumulatedSnapshot, liveSnapshot);
      void saveDraft(formKey, accumulatedSnapshot);

      if (reEvaluateGatekeeper) {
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
      if (!activeGatekeeper) return;

      const now = Date.now();
      if (now - lastCaptureTime < CAPTURE_DEBOUNCE_MS) {
        return;
      }
      lastCaptureTime = now;
      hasSubmitted = true;

      // Flush pending debounce timers and merge live DOM with already-synced session draft
      // so fast DOM unmounting on submit never drops the last typed/selected field.
      if (inputSyncTimer !== undefined) {
        window.clearTimeout(inputSyncTimer);
        inputSyncTimer = undefined;
      }

      const liveSnapshot = readFormSnapshot(platform);
      const mergedSnapshot = mergeFormSnapshots(accumulatedSnapshot, liveSnapshot);
      accumulatedSnapshot = mergedSnapshot;

      const submissionId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `f2c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      const extractedEvent = extractEvent(mergedSnapshot, activeGatekeeper, new Date(), submissionId);

      void clearDraft(formKey);

      console.log(
        `[Form2Cal] Submission captured (${triggerSource}) — ExtractedEvent:`,
        extractedEvent,
      );

      void savePendingSubmission(extractedEvent)
        .then((stored) => {
          console.log('[Form2Cal] Saved pendingEvent to chrome.storage.local:', {
            submissionId: stored.submissionId,
            consumed: stored.consumed,
          });
        })
        .catch((err) => {
          console.error('[Form2Cal] Failed to save pendingEvent to chrome.storage.local:', err);
        });
    };

    const attachSubmitHooks = () => {
      if (submitHooksAttached) return;
      submitHooksAttached = true;

      // Non-blocking capture-phase listeners so form submission/navigation is never interrupted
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

    const evaluateCurrentDom = (force = false) => {
      const liveSnapshot = readFormSnapshot(platform);

      if (liveSnapshot.isConfirmationPage) {
        observer.disconnect();
        void handleConfirmationView();
        return;
      }

      const fingerprint = getStructuralFingerprint(liveSnapshot);
      if (!force && fingerprint === lastFingerprint) {
        return;
      }
      lastFingerprint = fingerprint;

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
      }
    };

    const scheduleEvaluation = () => {
      if (evalTimer !== undefined) window.clearTimeout(evalTimer);
      evalTimer = window.setTimeout(() => evaluateCurrentDom(false), MUTATION_DEBOUNCE_MS);
    };

    // Fast-submit race guard & selection-aware override:
    // Continuously debounce-sync inputs and selection controls (~300ms) into chrome.storage.session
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
        // Re-evaluate gatekeeper on change in case user entered/selected a future date override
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

    // Capture current screen state right before SPA or multi-page transitions (Start Now / Next / Continue / Back)
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (isStepTransitionElement(event.target)) {
          const preTransitionSnapshot = readFormSnapshot(platform);
          if (!preTransitionSnapshot.isConfirmationPage) {
            accumulatedSnapshot = mergeFormSnapshots(accumulatedSnapshot, preTransitionSnapshot);
            void saveDraft(formKey, accumulatedSnapshot);
          }
        }
      },
      true,
    );

    const observer = new MutationObserver(() => {
      scheduleEvaluation();
    });

    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }

    // Handle Back/Forward bfcache restores without triggering duplicate submissions
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) {
        scheduleEvaluation();
      }
    });

    window.addEventListener('pagehide', () => {
      if (!hasSubmitted && accumulatedSnapshot && !accumulatedSnapshot.isConfirmationPage) {
        void saveDraft(formKey, accumulatedSnapshot);
      }
      observer.disconnect();
      if (evalTimer !== undefined) window.clearTimeout(evalTimer);
      if (inputSyncTimer !== undefined) window.clearTimeout(inputSyncTimer);
    });

    // Run initial evaluation once the current DOM settles
    scheduleEvaluation();
  },
});
