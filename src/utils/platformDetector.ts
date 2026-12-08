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
    return path.includes('designpage');
  }

  return false;
}

/**
 * Detect post-submission confirmation views ("Your response has been recorded") so we
 * do not run the gatekeeper against a thank-you screen.
 */
export function isConfirmationPage(
  platform: FormPlatform,
  doc: Document = document,
  url: string = window.location.href,
): boolean {
  if (platform === 'google-forms') {
    const hasQuestions = doc.querySelectorAll('div[role="listitem"]').length > 0;
    const hasInteractiveControls = Boolean(
      doc.querySelector('input:not([type="hidden"]), textarea, [role="radio"], [role="checkbox"], [role="listbox"]'),
    );
    const hasFormNavButton = Array.from(doc.querySelectorAll('div[role="button"], button')).some(
      (btn) => {
        const text = (btn.textContent ?? '').replace(/\s+/g, ' ').trim();
        const aria = (btn.getAttribute('aria-label') ?? '').trim();
        return /^(submit|next|back|continue|start(\s+now)?)$/i.test(text) ||
          /^(submit|next|back|continue|start(\s+now)?)$/i.test(aria);
      },
    );

    // Multi-page Google Forms render subsequent sections on /formResponse with Next/Submit buttons
    if (hasQuestions || hasInteractiveControls || hasFormNavButton) {
      return false;
    }

    const isFormResponsePath = /\/formResponse(\?|$|\/)/i.test(url);
    const bodyText = doc.body?.innerText ?? '';
    if (
      /your response has been recorded|you've already responded|no longer accepting responses/i.test(
        bodyText,
      )
    ) {
      return true;
    }
    return isFormResponsePath && bodyText.trim().length > 0;
  }

  if (platform === 'microsoft-forms') {
    if (
      doc.querySelector('[data-automation-id="thankYouMessage"]') ||
      doc.querySelector('[data-automation-id="submitAnotherResponse"]')
    ) {
      return true;
    }

    const hasQuestions = doc.querySelectorAll('[data-automation-id="questionItem"]').length > 0;
    const hasStartButton = Array.from(doc.querySelectorAll('button')).some((btn) =>
      /^(start(\s+now)?|begin)$/i.test((btn.textContent ?? '').replace(/\s+/g, ' ').trim()),
    );
    if (hasStartButton) {
      return false;
    }

    const bodyText = doc.body?.innerText ?? '';
    if (
      !hasQuestions &&
      /your response was submitted|this form is currently not accepting responses|already submitted this form/i.test(
        bodyText,
      )
    ) {
      return true;
    }
    return false;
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
      const publicMatch = /\/forms\/d\/e\/([^/]+)/i.exec(cleanPath);
      if (publicMatch?.[1]) return `form2cal:draft:google-forms:e:${publicMatch[1]}`;
      const directMatch = /\/forms\/d\/([^/]+)/i.exec(cleanPath);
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
      const publicMatch = /\/forms\/d\/e\/([^/]+)/i.exec(cleanPath);
      if (publicMatch?.[1]) {
        return `https://docs.google.com/forms/d/e/${publicMatch[1]}/viewform`;
      }
      const directMatch = /\/forms\/d\/([^/]+)/i.exec(cleanPath);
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
