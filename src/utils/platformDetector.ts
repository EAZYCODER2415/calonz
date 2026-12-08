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
    const isFormResponsePath = /\/formResponse(\?|$|\/)/i.test(url);
    if (isFormResponsePath && !hasQuestions) {
      return true;
    }

    const bodyText = doc.body?.innerText ?? '';
    if (
      !hasQuestions &&
      /your response has been recorded|you've already responded|no longer accepting responses/i.test(
        bodyText,
      )
    ) {
      return true;
    }
    return false;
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
