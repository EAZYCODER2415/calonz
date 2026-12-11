import type { FormPlatform } from './types';

/**
 * Identify whether the given URL belongs to a supported form platform.
 * Strictly limited to Google Forms and Microsoft Forms hosts.
 */
export function detectPlatform(url: string = window.location.href): FormPlatform | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();

  if (host === 'docs.google.com' && (path === '/forms' || path.startsWith('/forms/'))) {
    return 'google-forms';
  }

  if (host === 'forms.office.com' || host === 'forms.cloud.microsoft') {
    return 'microsoft-forms';
  }

  return null;
}

/**
 * Exclude form builder / editor URLs where a creator is editing a form rather than responding.
 */
export function isFormEditorPage(
  platform: FormPlatform,
  url: string = window.location.href,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  const path = parsed.pathname.toLowerCase();

  if (platform === 'google-forms') {
    return /\/(edit|responses)(\/|$)/.test(path);
  }

  if (platform === 'microsoft-forms') {
    return /designpage|\/design(\/|$)/i.test(path);
  }

  return false;
}

const ACTIVE_FORM_CONTROL_SELECTOR =
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea, select, [role="radio"], [role="checkbox"], [role="listbox"], [role="combobox"], [role="slider"]';

const FORM_ACTION_BUTTON_RE =
  /^(submit(\s+(form|response|registration))?|next|back|previous|continue|start(\s+now)?|begin)$/i;

const CONFIRMATION_TEXT_RE =
  /your response has been recorded|your response was submitted|thanks!\s*(your response was submitted)?|thank you for (your )?(submitting|response|registering)|submit another response|you've already responded|already submitted this form|no longer accepting responses|this form is currently not accepting responses/i;

function isVisibleOutsideOverlay(el: Element): boolean {
  if (el.closest('#form2cal-toast-host')) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el instanceof HTMLElement) {
    if (el.hidden) return false;
    const style = window.getComputedStyle?.(el);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) {
      return false;
    }
  }
  return true;
}

/**
 * Detect post-submission confirmation views ("Your response has been recorded",
 * "Your response was submitted") semantically across Google Forms and Microsoft Forms
 * without relying on hardcoded CSS classes or test automation IDs.
 */
export function isConfirmationPage(
  platform: FormPlatform,
  doc: Document = document,
  url: string = window.location.href,
): boolean {
  const hasVisibleControls = Array.from(doc.querySelectorAll(ACTIVE_FORM_CONTROL_SELECTOR)).some(
    isVisibleOutsideOverlay,
  );

  const hasVisibleActionButton = Array.from(
    doc.querySelectorAll('button, [role="button"], input[type="submit"]'),
  ).some((btn) => {
    if (!isVisibleOutsideOverlay(btn)) return false;
    if (btn.matches('input[type="submit"], button[type="submit"]')) return true;
    const text = (btn.textContent ?? '').replace(/\s+/g, ' ').trim();
    const aria = (btn.getAttribute('aria-label') ?? '').trim();
    if (/submit\s+another/i.test(text) || /submit\s+another/i.test(aria)) return false;
    return FORM_ACTION_BUTTON_RE.test(text) || FORM_ACTION_BUTTON_RE.test(aria);
  });

  // Active form step, cover screen ("Start now"), or multi-page section on /formResponse
  if (hasVisibleControls || hasVisibleActionButton) {
    return false;
  }

  const bodyText = doc.body?.innerText ?? '';
  if (CONFIRMATION_TEXT_RE.test(bodyText)) {
    return true;
  }

  if (platform === 'google-forms') {
    const isFormResponsePath = /\/formResponse(\?|$|\/)/i.test(url);
    return isFormResponsePath && bodyText.trim().length > 0;
  }

  return false;
}

/**
 * Derive a canonical per-form key (stripping /viewform, /formResponse, extra query params,
 * and section hashes) so all steps of a multi-page form share one session draft record.
 */
export function getCanonicalFormKey(
  platform: FormPlatform,
  url: string = window.location.href,
): string {
  try {
    const parsed = new URL(url);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');

    if (platform === 'google-forms') {
      const publicMatch = /\/forms(?:\/u\/\d+)?\/d\/e\/([^/]+)/i.exec(cleanPath);
      if (publicMatch?.[1]) return `form2cal:draft:google-forms:e:${publicMatch[1]}`;
      const directMatch = /\/forms(?:\/u\/\d+)?\/d\/([^/]+)/i.exec(cleanPath);
      if (directMatch?.[1]) return `form2cal:draft:google-forms:d:${directMatch[1]}`;

      const stripped = cleanPath.replace(/\/(viewform|formResponse)$/i, '');
      return `form2cal:draft:google-forms:${stripped}`;
    }

    if (platform === 'microsoft-forms') {
      const formId = parsed.searchParams.get('id');
      if (formId) return `form2cal:draft:microsoft-forms:id:${formId}`;

      const shortMatch = /\/r\/([^/]+)/i.exec(cleanPath);
      if (shortMatch?.[1]) return `form2cal:draft:microsoft-forms:r:${shortMatch[1]}`;

      const pathMatch = /\/pages\/responsepage\.aspx$/i.test(cleanPath)
        ? cleanPath.toLowerCase()
        : cleanPath;
      return `form2cal:draft:microsoft-forms:${pathMatch}`;
    }

    return `form2cal:draft:${platform}:${parsed.origin}${cleanPath}`;
  } catch {
    return `form2cal:draft:${platform}:unknown`;
  }
}

export const getFormSessionKey = getCanonicalFormKey;

/**
 * Normalize a Google Forms or Microsoft Forms URL into a clean, shareable canonical form URL
 * (stripping /formResponse, tracking query params, and section hashes) so users can trace any
 * saved calendar event directly back to the original registration form.
 */
export function getCanonicalFormUrl(
  platform: FormPlatform,
  url: string = window.location.href,
): string {
  try {
    const parsed = new URL(url);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');

    if (platform === 'google-forms') {
      const publicMatch = /\/forms(?:\/u\/\d+)?\/d\/e\/([^/]+)/i.exec(cleanPath);
      if (publicMatch?.[1]) {
        return `https://docs.google.com/forms/d/e/${publicMatch[1]}/viewform`;
      }
      const directMatch = /\/forms(?:\/u\/\d+)?\/d\/([^/]+)/i.exec(cleanPath);
      if (directMatch?.[1]) {
        return `https://docs.google.com/forms/d/${directMatch[1]}/viewform`;
      }
      const normalizedPath = cleanPath.replace(/\/formResponse$/i, '/viewform');
      return `${parsed.origin}${normalizedPath}`;
    }

    if (platform === 'microsoft-forms') {
      const formId = parsed.searchParams.get('id');
      if (formId) {
        return `${parsed.origin}/Pages/ResponsePage.aspx?id=${encodeURIComponent(formId)}`;
      }
      const shortMatch = /\/r\/([^/]+)/i.exec(cleanPath);
      if (shortMatch?.[1]) {
        return `${parsed.origin}/r/${shortMatch[1]}`;
      }
      return `${parsed.origin}${cleanPath}`;
    }

    return `${parsed.origin}${cleanPath}`;
  } catch {
    return url;
  }
}
