import { isConfirmationPage } from './platformDetector';
import type { FormPlatform, FormQuestionSnapshot, FormSnapshot } from './types';

const LIKERT_OPTION_RE =
  /^(strongly\s+(dis)?agree|somewhat\s+(dis)?agree|(dis)?agree|neutral|neither\s+agree\s+nor\s+disagree|very\s+(dis)?satisfied|(dis)?satisfied|very\s+poor|poor|fair|good|very\s+good|excellent|never|rarely|sometimes|often|always|not\s+at\s+all\s+likely|extremely\s+likely)$/i;

function cleanInlineText(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function extractMultilineText(el: Element | null | undefined): string {
  if (!el) return '';
  const raw = el instanceof HTMLElement && el.innerText ? el.innerText : (el.textContent ?? '');
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function cleanQuestionLabel(raw: string): string {
  return cleanInlineText(raw)
    .replace(/^\d+\.\s*/, '')
    .replace(/\s*\*+\s*$/, '')
    .replace(/\s*Required\s*$/i, '')
    .trim();
}

function uniqueNonEmpty(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const cleaned = cleanInlineText(item);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

function detectScaleFromOptions(options: string[]): boolean {
  if (options.length < 3) return false;

  // Numeric linear scale (e.g., 1..5, 1..7, 0..10)
  const numericOptions = options.filter((o) => /^\d{1,2}$/.test(o));
  if (numericOptions.length >= 4 && numericOptions.length === options.length) {
    return true;
  }

  // Standard Likert choices (at least 3 matching Likert terms)
  const likertMatches = options.filter((o) => LIKERT_OPTION_RE.test(o));
  return likertMatches.length >= 3;
}

function readGoogleForm(doc: Document, url: string): FormSnapshot {
  const headingEl =
    doc.querySelector('div[role="heading"][aria-level="1"]') ??
    doc.querySelector('.F9yp7e') ??
    doc.querySelector('h1');

  const rawTitle = cleanInlineText(headingEl?.textContent) || doc.title;
  const title = rawTitle.replace(/\s*-\s*Google Forms\s*$/i, '').trim();

  // Header description sits inside the title card, typically in .cBGGJ
  const descCandidates: string[] = [];
  const headerDescEls = doc.querySelectorAll('.cBGGJ');
  headerDescEls.forEach((el) => {
    if (!el.closest('div[role="listitem"]')) {
      const text = extractMultilineText(el);
      if (text) descCandidates.push(text);
    }
  });
  const description = descCandidates.join('\n');

  const questions: FormQuestionSnapshot[] = [];
  const items = doc.querySelectorAll('div[role="listitem"]');

  items.forEach((item) => {
    const labelEl = item.querySelector('div[role="heading"]');
    const label = cleanQuestionLabel(labelEl?.textContent ?? '');

    const qDescEl = item.querySelector('.gubaDc, .cBGGJ');
    const qDesc = extractMultilineText(qDescEl);

    const inputTypes: string[] = [];
    const textValues: string[] = [];
    const selectedOptions: string[] = [];
    const allOptions: string[] = [];
    let hasDateInput = false;
    let hasTimeInput = false;
    let hasScaleWidget = false;
    let dateValue: string | null = null;
    let timeValue: string | null = null;

    const inputs = item.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input:not([type="hidden"]), textarea',
    );

    let hourVal = '';
    let minuteVal = '';
    let meridianVal = '';

    inputs.forEach((input) => {
      const type = (
        input instanceof HTMLTextAreaElement ? 'textarea' : input.type || 'text'
      ).toLowerCase();
      inputTypes.push(type);

      const ariaLabel = (input.getAttribute('aria-label') ?? '').toLowerCase();
      const val = input.value.trim();

      if (type === 'date' || type === 'datetime-local') {
        hasDateInput = true;
        if (type === 'datetime-local') hasTimeInput = true;
        if (val) dateValue = val;
      } else if (type === 'time') {
        hasTimeInput = true;
        if (val) timeValue = val;
      } else if (ariaLabel === 'date' || /\bdate\b/.test(ariaLabel)) {
        hasDateInput = true;
        if (val) dateValue = val;
      } else if (ariaLabel === 'hour') {
        hasTimeInput = true;
        if (val) hourVal = val;
      } else if (ariaLabel === 'minute') {
        hasTimeInput = true;
        if (val) minuteVal = val;
      } else if (val) {
        textValues.push(val);
      }
    });

    // Multiple radiogroups inside one question item indicates a Google Forms Likert/grid matrix
    const radioGroups = item.querySelectorAll('[role="radiogroup"]');
    if (radioGroups.length >= 2) {
      hasScaleWidget = true;
    }

    // Radio buttons
    item.querySelectorAll('[role="radio"]').forEach((radio) => {
      const optText = cleanInlineText(
        radio.getAttribute('data-value') ||
          radio.getAttribute('aria-label') ||
          radio.closest('label')?.textContent ||
          radio.textContent,
      );
      if (optText && optText !== '__other_option__') {
        allOptions.push(optText);
        if (radio.getAttribute('aria-checked') === 'true') {
          selectedOptions.push(optText);
        }
      }
    });

    // Checkboxes
    item.querySelectorAll('[role="checkbox"]').forEach((checkbox) => {
      const optText = cleanInlineText(
        checkbox.getAttribute('data-answer-value') ||
          checkbox.getAttribute('aria-label') ||
          checkbox.closest('label')?.textContent ||
          checkbox.textContent,
      );
      if (optText && optText !== '__other_option__') {
        allOptions.push(optText);
        if (checkbox.getAttribute('aria-checked') === 'true') {
          selectedOptions.push(optText);
        }
      }
    });

    // Dropdowns (also used by Google Forms time picker for AM/PM)
    item.querySelectorAll('[role="listbox"]').forEach((listbox) => {
      const listboxLabel = (listbox.getAttribute('aria-label') ?? '').toLowerCase();
      const options = listbox.querySelectorAll('[role="option"]');
      options.forEach((opt) => {
        const optText = cleanInlineText(opt.getAttribute('data-value') || opt.textContent);
        if (!optText || /^choose$/i.test(optText)) return;

        const isSelected = opt.getAttribute('aria-selected') === 'true';
        if (
          (listboxLabel.includes('am or pm') || /^(am|pm)$/i.test(optText)) &&
          hasTimeInput
        ) {
          if (isSelected) meridianVal = optText.toUpperCase();
        } else {
          allOptions.push(optText);
          if (isSelected) selectedOptions.push(optText);
        }
      });
    });

    // Native <select> fallback
    item.querySelectorAll<HTMLSelectElement>('select').forEach((select) => {
      inputTypes.push('select');
      Array.from(select.options).forEach((opt) => {
        const optText = cleanInlineText(opt.textContent);
        if (optText && !/^(choose|select)\b/i.test(optText)) {
          allOptions.push(optText);
          if (opt.selected) selectedOptions.push(optText);
        }
      });
    });

    if (hourVal && !timeValue) {
      const paddedMin = minuteVal ? minuteVal.padStart(2, '0') : '00';
      timeValue = meridianVal
        ? `${hourVal}:${paddedMin} ${meridianVal}`
        : `${hourVal}:${paddedMin}`;
    }

    const dedupedOptions = uniqueNonEmpty(allOptions);
    if (!hasScaleWidget && detectScaleFromOptions(dedupedOptions)) {
      hasScaleWidget = true;
    }

    if (
      !label &&
      inputTypes.length === 0 &&
      dedupedOptions.length === 0 &&
      !hasDateInput &&
      !hasTimeInput
    ) {
      return;
    }

    questions.push({
      label,
      description: qDesc,
      inputTypes: uniqueNonEmpty(inputTypes),
      textValues: uniqueNonEmpty(textValues),
      selectedOptions: uniqueNonEmpty(selectedOptions),
      allOptions: dedupedOptions,
      hasDateInput,
      hasTimeInput,
      hasScaleWidget,
      dateValue,
      timeValue,
    });
  });

  const staticText = buildStaticText(title, description, questions);
  return {
    platform: 'google-forms',
    url,
    title,
    description,
    questions,
    staticText,
    hasScaleWidgets: questions.some((q) => q.hasScaleWidget),
    isConfirmationPage: isConfirmationPage('google-forms', doc, url),
  };
}

function readMicrosoftForm(doc: Document, url: string): FormSnapshot {
  const titleEl =
    doc.querySelector('[data-automation-id="formTitle"]') ??
    doc.querySelector('div[role="heading"][aria-level="1"]') ??
    doc.querySelector('h1');
  const rawTitle = cleanInlineText(titleEl?.textContent) || doc.title;
  const title = rawTitle.replace(/\s*-\s*Microsoft Forms\s*$/i, '').trim();

  const descParts: string[] = [];
  const descSelectors = [
    '[data-automation-id="formSubTitle"]',
    '[data-automation-id="formDescription"]',
  ];
  for (const selector of descSelectors) {
    doc.querySelectorAll(selector).forEach((el) => {
      const text = extractMultilineText(el);
      if (text && !descParts.includes(text)) {
        descParts.push(text);
      }
    });
  }

  const items = doc.querySelectorAll('[data-automation-id="questionItem"]');

  // On Microsoft Forms cover / startup screens ("Start now"), subtitle text may live in
  // sibling text blocks outside formSubTitle before any questionItem mounts.
  if (items.length === 0 && descParts.length === 0 && titleEl) {
    const coverRoot =
      titleEl.closest('[data-automation-id*="cover" i]') ??
      titleEl.closest('main') ??
      titleEl.parentElement?.parentElement;
    if (coverRoot) {
      const coverText = extractMultilineText(coverRoot)
        .split('\n')
        .filter((line) => {
          const normalized = line.trim();
          if (!normalized || normalized === title) return false;
          if (/^(start(\s+now)?|begin|next|submit|microsoft forms)$/i.test(normalized)) return false;
          return true;
        })
        .join('\n');
      if (coverText) {
        descParts.push(coverText);
      }
    }
  }

  const description = descParts.join('\n');

  const questions: FormQuestionSnapshot[] = [];

  items.forEach((item) => {
    const labelEl = item.querySelector('[data-automation-id="questionTitle"]');
    const label = cleanQuestionLabel(labelEl?.textContent ?? '');

    const qDescEl = item.querySelector('[data-automation-id="questionSubTitle"]');
    const qDesc = extractMultilineText(qDescEl);

    const inputTypes: string[] = [];
    const textValues: string[] = [];
    const selectedOptions: string[] = [];
    const allOptions: string[] = [];
    let hasDateInput = false;
    let hasTimeInput = false;
    let hasScaleWidget = Boolean(
      item.querySelector(
        '[data-automation-id="likertContainer"], [data-automation-id="ratingContainer"], [data-automation-id="npsContainer"], [role="slider"], table[role="grid"]',
      ),
    );
    let dateValue: string | null = null;
    let timeValue: string | null = null;

    const inputs = item.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input:not([type="hidden"]), textarea',
    );

    inputs.forEach((input) => {
      const type = (
        input instanceof HTMLTextAreaElement ? 'textarea' : input.type || 'text'
      ).toLowerCase();

      if (type === 'radio' || type === 'checkbox') {
        inputTypes.push(type);
        const choiceLabel = cleanInlineText(
          input.closest('label')?.textContent ||
            input.closest('[data-automation-id="choiceItem"]')?.textContent ||
            input.getAttribute('aria-label') ||
            input.value,
        );
        if (choiceLabel) {
          allOptions.push(choiceLabel);
          if ((input as HTMLInputElement).checked) {
            selectedOptions.push(choiceLabel);
          }
        }
        return;
      }

      inputTypes.push(type);
      const placeholder = (input.getAttribute('placeholder') ?? '').toLowerCase();
      const ariaLabel = (input.getAttribute('aria-label') ?? '').toLowerCase();
      const val = input.value.trim();

      const isDateWidget =
        type === 'date' ||
        type === 'datetime-local' ||
        Boolean(input.closest('[data-automation-id="datePicker"]')) ||
        /date|m\/d\/yyyy|dd\/mm\/yyyy|yyyy-mm-dd/i.test(placeholder) ||
        /\bdate\b/.test(ariaLabel);

      const isTimeWidget =
        type === 'time' ||
        type === 'datetime-local' ||
        /\btime\b/.test(ariaLabel);

      if (isDateWidget) {
        hasDateInput = true;
        if (val) dateValue = val;
      }
      if (isTimeWidget) {
        hasTimeInput = true;
        if (val) timeValue = val;
      }
      if (!isDateWidget && !isTimeWidget && val) {
        textValues.push(val);
      }
    });

    // ARIA radio / checkbox controls (Fluent UI / newer MS Forms)
    item.querySelectorAll('[role="radio"], [role="checkbox"]').forEach((ctrl) => {
      const role = ctrl.getAttribute('role') ?? 'radio';
      inputTypes.push(role);
      const optText = cleanInlineText(
        ctrl.getAttribute('aria-label') || ctrl.textContent,
      );
      if (optText) {
        allOptions.push(optText);
        if (ctrl.getAttribute('aria-checked') === 'true') {
          selectedOptions.push(optText);
        }
      }
    });

    // Fluent UI dropdowns (listbox / combobox)
    item.querySelectorAll('[role="listbox"] [role="option"]').forEach((opt) => {
      const optText = cleanInlineText(opt.textContent || opt.getAttribute('aria-label'));
      if (optText && !/^(select|choose)\b/i.test(optText)) {
        allOptions.push(optText);
        if (opt.getAttribute('aria-selected') === 'true') {
          selectedOptions.push(optText);
        }
      }
    });

    item.querySelectorAll('[role="combobox"]').forEach((combo) => {
      inputTypes.push('combobox');
      const selectedText = cleanInlineText(combo.textContent);
      if (
        selectedText &&
        !/^(select your answer|select an option|choose)\b/i.test(selectedText)
      ) {
        allOptions.push(selectedText);
        selectedOptions.push(selectedText);
      }
    });

    // Native <select> dropdowns
    item.querySelectorAll<HTMLSelectElement>('select').forEach((select) => {
      inputTypes.push('select');
      Array.from(select.options).forEach((opt) => {
        const text = cleanInlineText(opt.textContent);
        if (text && !/^(select|choose)\b/i.test(text)) {
          allOptions.push(text);
          if (opt.selected) selectedOptions.push(text);
        }
      });
    });

    const dedupedOptions = uniqueNonEmpty(allOptions);
    if (!hasScaleWidget && detectScaleFromOptions(dedupedOptions)) {
      hasScaleWidget = true;
    }

    questions.push({
      label,
      description: qDesc,
      inputTypes: uniqueNonEmpty(inputTypes),
      textValues: uniqueNonEmpty(textValues),
      selectedOptions: uniqueNonEmpty(selectedOptions),
      allOptions: dedupedOptions,
      hasDateInput,
      hasTimeInput,
      hasScaleWidget,
      dateValue,
      timeValue,
    });
  });

  const staticText = buildStaticText(title, description, questions);
  return {
    platform: 'microsoft-forms',
    url,
    title,
    description,
    questions,
    staticText,
    hasScaleWidgets: questions.some((q) => q.hasScaleWidget),
    isConfirmationPage: isConfirmationPage('microsoft-forms', doc, url),
  };
}

function readGenericFallback(
  platform: FormPlatform,
  doc: Document,
  url: string,
): FormSnapshot {
  const title = cleanInlineText(doc.querySelector('h1')?.textContent || doc.title)
    .replace(/\s*-\s*(Google|Microsoft) Forms\s*$/i, '')
    .trim();
  const description = extractMultilineText(doc.querySelector('form p, main p'));

  const questions: FormQuestionSnapshot[] = [];
  const inputs = doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea',
  );

  inputs.forEach((input) => {
    const type = (
      input instanceof HTMLTextAreaElement ? 'textarea' : input.type || 'text'
    ).toLowerCase();
    const id = input.id;
    const labelEl = id ? doc.querySelector(`label[for="${CSS.escape(id)}"]`) : input.closest('label');
    const label = cleanQuestionLabel(
      labelEl?.textContent || input.getAttribute('aria-label') || input.placeholder || input.name,
    );
    const val = input.value.trim();

    questions.push({
      label,
      description: '',
      inputTypes: [type],
      textValues: type !== 'date' && type !== 'time' && val ? [val] : [],
      selectedOptions: [],
      allOptions: [],
      hasDateInput: type === 'date' || type === 'datetime-local',
      hasTimeInput: type === 'time' || type === 'datetime-local',
      hasScaleWidget: type === 'range',
      dateValue: type === 'date' || type === 'datetime-local' ? val || null : null,
      timeValue: type === 'time' ? val || null : null,
    });
  });

  const staticText = buildStaticText(title, description, questions);
  return {
    platform,
    url,
    title,
    description,
    questions,
    staticText,
    hasScaleWidgets: questions.some((q) => q.hasScaleWidget),
    isConfirmationPage: isConfirmationPage(platform, doc, url),
  };
}

function buildStaticText(
  title: string,
  description: string,
  questions: FormQuestionSnapshot[],
): string {
  const parts: string[] = [];
  if (title) parts.push(title);
  if (description) parts.push(description);
  for (const q of questions) {
    if (q.label) parts.push(q.label);
    if (q.description) parts.push(q.description);
    if (q.allOptions.length > 0) parts.push(q.allOptions.join('\n'));
  }
  return parts.join('\n');
}

/**
 * Snapshot the active form DOM into a normalized structure.
 */
export function readFormSnapshot(
  platform: FormPlatform,
  doc: Document = document,
  url: string = window.location.href,
): FormSnapshot {
  const snapshot =
    platform === 'google-forms' ? readGoogleForm(doc, url) : readMicrosoftForm(doc, url);

  if (snapshot.questions.length === 0 && !snapshot.isConfirmationPage) {
    const fallback = readGenericFallback(platform, doc, url);
    if (fallback.questions.length > 0) {
      return {
        ...fallback,
        title: snapshot.title || fallback.title,
        description: snapshot.description || fallback.description,
        staticText: buildStaticText(
          snapshot.title || fallback.title,
          snapshot.description || fallback.description,
          fallback.questions,
        ),
      };
    }
  }

  return snapshot;
}
