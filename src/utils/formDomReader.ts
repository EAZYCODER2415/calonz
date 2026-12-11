import { isConfirmationPage } from './platformDetector';
import type { FormPlatform, FormQuestionSnapshot, FormSnapshot } from './types';

const LIKERT_OPTION_RE =
  /^(strongly\s+(dis)?agree|somewhat\s+(dis)?agree|(dis)?agree|neutral|neither\s+agree\s+nor\s+disagree|very\s+(dis)?satisfied|(dis)?satisfied|very\s+poor|poor|fair|good|very\s+good|excellent|never|rarely|sometimes|often|always|not\s+at\s+all\s+likely|extremely\s+likely)$/i;

const PLATFORM_CHROME_LINE_RE =
  /^(?:\*+\s*(?:indicates\s+required\s+question|required)|required|sign\s+in\s+to\s+google\s+to\s+save\s+your\s+progress\.?|learn\s+more|switch\s+account|not\s+shared|draft\s+saved|saving\.{0,3}|clear\s+form|clear\s+selection|your\s+email|record\s+\S+@\S+\s+as\s+the\s+email\s+to\s+be\s+included\s+with\s+my\s+response|start(\s+now)?|begin|next|back|previous|submit|google\s+forms|microsoft\s+forms|never\s+give\s+out\s+your\s+password\.?|powered\s+by\s+microsoft\s+forms|privacy\s+and\s+cookies|terms\s+of\s+use|report\s+abuse|this\s+content\s+is\s+neither\s+created\s+nor\s+endorsed\s+by\s+google\.?|hi,?\s+.+\.\s*when\s+you\s+submit\s+this\s+form.*|when\s+you\s+submit\s+this\s+form,\s+the\s+owner\s+will\s+see\s+your\s+name\s+and\s+email\s+address\.?|the\s+owner\s+will\s+see\s+your\s+name\s+and\s+email\s+address\.?|select\s+your\s+answer|enter\s+your\s+answer|your\s+answer|choose|other:?)$/i;

const VALIDATION_ERROR_RE =
  /^(?:this\s+is\s+a\s+required\s+question|this\s+question\s+is\s+required\.?|must\s+be\s+a\s+valid\s+.+|invalid\s+.+|please\s+enter\s+.+)$/i;

const CONTROL_SELECTOR =
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea, select, [role="radio"], [role="checkbox"], [role="listbox"], [role="combobox"], [role="slider"], table[role="grid"], [role="grid"]';

const HEADING_SELECTOR = '[role="heading"], h1, h2, h3, h4, legend';

const OVERLAY_HOST_ID = 'form2cal-toast-host';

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

function isElementVisible(el: Element | null): boolean {
  if (!el) return false;
  if (el.closest(`#${OVERLAY_HOST_ID}, [role="dialog"], [role="alertdialog"]`)) return false;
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

function isGenericPlatformName(text: string): boolean {
  return /^(google\s+forms|microsoft\s+forms|forms)$/i.test(text.trim());
}

/**
 * Resolve referenced ARIA text (aria-labelledby / aria-describedby) within a document.
 */
function resolveAriaIdRefs(
  doc: Document,
  attrValue: string | null | undefined,
  scope?: Element,
): string[] {
  if (!attrValue) return [];
  const results: string[] = [];
  for (const id of attrValue.split(/\s+/)) {
    if (!id) continue;
    const refEl = doc.getElementById(id);
    if (!refEl) continue;
    if (scope && !scope.contains(refEl)) continue;
    if (refEl.getAttribute('role') === 'alert') continue;
    const text = extractMultilineText(refEl);
    if (text && !VALIDATION_ERROR_RE.test(text.trim())) {
      results.push(text);
    }
  }
  return uniqueNonEmpty(results);
}

/**
 * Remove nested containers so we only process leaf question cards once.
 */
function deduplicateContainers(candidates: Element[]): Element[] {
  const unique = Array.from(new Set(candidates)).filter((el) => !el.closest(`#${OVERLAY_HOST_ID}`));
  return unique.filter(
    (el) => !unique.some((other) => other !== el && el.contains(other)),
  );
}

/**
 * Discover question containers structurally using ARIA landmarks, semantic HTML,
 * and control-to-card ancestry — without relying on obfuscated CSS class names
 * or platform-specific test attributes.
 */
function discoverQuestionContainers(doc: Document): Element[] {
  const containers: Element[] = [];

  // Strategy 1: Standard ARIA listitems (Google Forms & accessible list-based forms)
  const listItems = Array.from(doc.querySelectorAll('[role="listitem"]')).filter((el) => {
    if (!isElementVisible(el)) return false;
    // Skip tiny nav/menu/breadcrumb list items that have neither controls nor headings
    const hasControl = Boolean(el.querySelector(CONTROL_SELECTOR));
    const hasHeading = Boolean(el.querySelector(HEADING_SELECTOR));
    return hasControl || hasHeading;
  });
  if (listItems.length > 0) {
    containers.push(...deduplicateContainers(listItems));
  }

  // Strategy 2: Semantic <fieldset> / role="group" / structural card discovery for any controls
  // not already covered by Strategy 1 (covers Microsoft Forms Fluent UI, custom layouts, etc.)
  const uncoveredControls = Array.from(doc.querySelectorAll(CONTROL_SELECTOR)).filter(
    (ctrl) =>
      isElementVisible(ctrl) &&
      !containers.some((existing) => existing.contains(ctrl)),
  );

  const discoveredFromControls: Element[] = [];

  for (const ctrl of uncoveredControls) {
    // Prefer an explicit <fieldset> or accessible group container first
    const fieldset = ctrl.closest('fieldset');
    if (fieldset && isElementVisible(fieldset)) {
      discoveredFromControls.push(fieldset);
      continue;
    }

    // Walk up to find the question card wrapping this control and its heading/label
    let bestCard: Element | null = null;
    let current: Element | null = ctrl.parentElement;

    for (let depth = 0; depth < 7 && current; depth++) {
      if (
        current.tagName === 'BODY' ||
        current.tagName === 'HTML' ||
        current.tagName === 'FORM' ||
        current.tagName === 'MAIN' ||
        current.getAttribute('role') === 'list' ||
        current.getAttribute('role') === 'main'
      ) {
        break;
      }

      // Stop if climbing further would merge already-discovered question containers
      if (containers.some((existing) => current!.contains(existing))) {
        break;
      }

      // Check how many distinct top-level question headings exist inside this ancestor
      const headings = Array.from(current.querySelectorAll(HEADING_SELECTOR)).filter(
        (h) => isElementVisible(h) && cleanInlineText(h.textContent).length > 0,
      );
      if (headings.length > 1) {
        break;
      }

      // Check if this ancestor contains an aria-labelledby target for the control
      const labelledByIds = (
        ctrl.getAttribute('aria-labelledby') ??
        ctrl.closest('[aria-labelledby]')?.getAttribute('aria-labelledby') ??
        ''
      )
        .split(/\s+/)
        .filter(Boolean);
      const containsLabelTarget = labelledByIds.some((id) => {
        const target = doc.getElementById(id);
        return Boolean(target && current!.contains(target));
      });

      const hasHeading = headings.length === 1;
      const hasStandaloneLabel = Boolean(
        current.querySelector('label, [role="heading"], h2, h3, h4'),
      );

      if (hasHeading || containsLabelTarget) {
        bestCard = current;
        break;
      }

      if (!bestCard && hasStandaloneLabel) {
        bestCard = current;
      }

      current = current.parentElement;
    }

    if (bestCard) {
      discoveredFromControls.push(bestCard);
    } else if (ctrl.parentElement) {
      discoveredFromControls.push(ctrl.parentElement);
    }
  }

  if (discoveredFromControls.length > 0) {
    containers.push(...deduplicateContainers(discoveredFromControls));
  }

  // Re-deduplicate and sort in document order
  const finalContainers = deduplicateContainers(containers);
  finalContainers.sort((a, b) => {
    const pos = a.compareDocumentPosition(b);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });

  return finalContainers;
}

/**
 * Find the primary form title heading using semantic HTML & ARIA roles.
 */
function findFormTitleHeading(
  doc: Document,
  questionContainers: Element[],
): Element | null {
  const isOutsideQuestions = (el: Element) =>
    !questionContainers.some((q) => q.contains(el));

  const level1Headings = Array.from(
    doc.querySelectorAll('[role="heading"][aria-level="1"], h1'),
  ).filter(
    (el) =>
      isElementVisible(el) &&
      isOutsideQuestions(el) &&
      cleanInlineText(el.textContent).length > 0 &&
      !isGenericPlatformName(cleanInlineText(el.textContent)),
  );
  if (level1Headings.length > 0) {
    return level1Headings[0] ?? null;
  }

  // Fallback: first visible heading outside question containers inside <main> or <form>
  const scope = doc.querySelector('main, [role="main"], form') ?? doc.body;
  if (scope) {
    const headings = Array.from(scope.querySelectorAll('[role="heading"], h1, h2')).filter(
      (el) =>
        isElementVisible(el) &&
        isOutsideQuestions(el) &&
        cleanInlineText(el.textContent).length > 0 &&
        !isGenericPlatformName(cleanInlineText(el.textContent)),
    );
    if (headings.length > 0) {
      return headings[0] ?? null;
    }
  }

  return null;
}

/**
 * Extract the form-level header/cover description without depending on platform-specific
 * CSS classes or automation IDs.
 */
function extractFormHeaderDescription(
  doc: Document,
  headingEl: Element | null,
  title: string,
  questionContainers: Element[],
): string {
  const lines: string[] = [];
  const seen = new Set<string>();

  const pushBlock = (block: string) => {
    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (title && line.toLowerCase() === title.toLowerCase()) continue;
      if (PLATFORM_CHROME_LINE_RE.test(line)) continue;
      if (VALIDATION_ERROR_RE.test(line)) continue;
      const key = line.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        lines.push(line);
      }
    }
  };

  if (headingEl) {
    // 1. Check aria-describedby on the heading or its immediate wrapper
    for (const text of resolveAriaIdRefs(doc, headingEl.getAttribute('aria-describedby'))) {
      pushBlock(text);
    }

    // 2. Walk up from the heading to find the enclosing header/cover card that does NOT
    // contain any question containers (on cover screens with 0 questions, include up to <main>/<form>).
    let headerCard: Element | null = headingEl.parentElement;
    let current: Element | null = headingEl.parentElement;

    for (let depth = 0; depth < 6 && current; depth++) {
      if (current.tagName === 'BODY' || current.tagName === 'HTML') {
        break;
      }
      const containsQuestions =
        questionContainers.some((q) => current!.contains(q)) ||
        Boolean(current.querySelector('[role="list"]'));
      if (containsQuestions) {
        break;
      }
      headerCard = current;
      if (
        current.tagName === 'MAIN' ||
        current.tagName === 'FORM' ||
        current.getAttribute('role') === 'main'
      ) {
        break;
      }
      current = current.parentElement;
    }

    if (headerCard) {
      pushBlock(extractMultilineText(headerCard));
    }
  }

  // 3. If no description was found on a cover/startup screen (0 questions), scan <main>/<form>
  // excluding buttons and footer chrome.
  if (lines.length === 0 && questionContainers.length === 0) {
    const root = doc.querySelector('main, [role="main"], form') ?? doc.body;
    if (root) {
      pushBlock(extractMultilineText(root));
    }
  }

  return lines.join('\n');
}

function extractControlOptionText(ctrl: Element): string {
  const explicitAttr =
    ctrl.getAttribute('data-value') ||
    ctrl.getAttribute('data-answer-value') ||
    ctrl.getAttribute('aria-label');
  if (explicitAttr) {
    return cleanInlineText(explicitAttr);
  }

  const label = ctrl.closest('label');
  if (label) {
    return cleanInlineText(label.textContent);
  }

  if (ctrl instanceof HTMLInputElement && ctrl.id) {
    const linked = ctrl.ownerDocument?.querySelector(`label[for="${CSS.escape(ctrl.id)}"]`);
    if (linked) return cleanInlineText(linked.textContent);
  }

  const ownText = cleanInlineText(ctrl.textContent);
  if (ownText) return ownText;

  // Check immediate wrapper for choice text (when input sits beside a span/div label)
  const parentText = cleanInlineText(ctrl.parentElement?.textContent);
  if (parentText && parentText.length <= 200) return parentText;

  if (ctrl instanceof HTMLInputElement && ctrl.value && ctrl.value !== 'on') {
    return cleanInlineText(ctrl.value);
  }

  return '';
}

function extractQuestionLabel(doc: Document, item: Element): string {
  // 1. Semantic heading or <legend> inside the question container
  const heading = item.querySelector(HEADING_SELECTOR);
  if (heading && isElementVisible(heading)) {
    const cleaned = cleanQuestionLabel(heading.textContent ?? '');
    if (cleaned) return cleaned;
  }

  // 2. aria-labelledby on the container or its primary control
  const labelledOwners = [
    item,
    ...Array.from(item.querySelectorAll('[aria-labelledby]')),
  ];
  for (const owner of labelledOwners) {
    const refs = resolveAriaIdRefs(doc, owner.getAttribute('aria-labelledby'), item);
    for (const ref of refs) {
      const cleaned = cleanQuestionLabel(ref);
      if (cleaned && !PLATFORM_CHROME_LINE_RE.test(cleaned)) {
        return cleaned;
      }
    }
  }

  // 3. Explicit <label for="..."> or enclosing <label> for non-choice inputs
  const firstTextControl = item.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    'input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]):not([type="submit"]):not([type="button"]), textarea, select',
  );
  if (firstTextControl) {
    if (firstTextControl.id) {
      const linkedLabel = doc.querySelector(`label[for="${CSS.escape(firstTextControl.id)}"]`);
      const cleaned = cleanQuestionLabel(linkedLabel?.textContent ?? '');
      if (cleaned) return cleaned;
    }
    const wrappingLabel = firstTextControl.closest('label');
    if (wrappingLabel) {
      const cleaned = cleanQuestionLabel(wrappingLabel.textContent ?? '');
      if (cleaned) return cleaned;
    }
    const attrLabel = cleanQuestionLabel(
      firstTextControl.getAttribute('aria-label') ||
        firstTextControl.getAttribute('placeholder') ||
        '',
    );
    if (attrLabel && !PLATFORM_CHROME_LINE_RE.test(attrLabel)) {
      return attrLabel;
    }
  }

  // 4. First meaningful non-option text line inside the question card
  const firstLine = extractMultilineText(item)
    .split(/\r?\n/)
    .map((line) => cleanQuestionLabel(line))
    .find((line) => line && !PLATFORM_CHROME_LINE_RE.test(line) && !VALIDATION_ERROR_RE.test(line));

  return firstLine ?? '';
}

function extractQuestionDescription(
  doc: Document,
  item: Element,
  label: string,
  allOptions: string[],
  hasControls: boolean,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const optionSet = new Set(allOptions.map((o) => o.toLowerCase()));
  const normalizedLabel = label.toLowerCase();

  const pushLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    const lower = line.toLowerCase();
    if (normalizedLabel && cleanQuestionLabel(line).toLowerCase() === normalizedLabel) return;
    if (optionSet.has(lower)) return;
    if (PLATFORM_CHROME_LINE_RE.test(line) || VALIDATION_ERROR_RE.test(line)) return;
    if (!seen.has(lower)) {
      seen.add(lower);
      parts.push(line);
    }
  };

  // 1. aria-describedby targets inside the question item
  const describedOwners = [item, ...Array.from(item.querySelectorAll('[aria-describedby]'))];
  for (const owner of describedOwners) {
    for (const ref of resolveAriaIdRefs(doc, owner.getAttribute('aria-describedby'), item)) {
      for (const line of ref.split(/\r?\n/)) {
        pushLine(line);
      }
    }
  }

  // 2. For description-only info blocks (no controls) or blocks with remaining explanatory text,
  // extract text lines outside controls/options/buttons.
  if (!hasControls || parts.length === 0) {
    const clone = item.cloneNode(true) as Element;
    clone
      .querySelectorAll(
        'input, textarea, select, button, [role="button"], [role="radio"], [role="checkbox"], [role="listbox"], [role="option"], [role="combobox"], [role="alert"], [role="slider"], table[role="grid"], [role="grid"]',
      )
      .forEach((node) => node.remove());

    // Also remove <label> elements wrapping radio/checkbox choices if they remain
    clone.querySelectorAll('label').forEach((lbl) => {
      const text = cleanInlineText(lbl.textContent).toLowerCase();
      if (optionSet.has(text)) lbl.remove();
    });

    const residual = extractMultilineText(clone);
    for (const line of residual.split(/\r?\n/)) {
      pushLine(line);
    }
  }

  return parts.join('\n');
}

function extractQuestionFromContainer(
  doc: Document,
  item: Element,
): FormQuestionSnapshot | null {
  const label = extractQuestionLabel(doc, item);

  const inputTypes: string[] = [];
  const textValues: string[] = [];
  const selectedOptions: string[] = [];
  const allOptions: string[] = [];
  let hasDateInput = false;
  let hasTimeInput = false;
  let hasScaleWidget = Boolean(
    item.querySelector(
      '[role="slider"], input[type="range"], table[role="grid"], [role="grid"]',
    ),
  );
  let dateValue: string | null = null;
  let timeValue: string | null = null;

  // Multiple radiogroups inside a single question indicates a Likert / rating matrix grid
  if (item.querySelectorAll('[role="radiogroup"]').length >= 2) {
    hasScaleWidget = true;
  }

  // Native <input> and <textarea>
  const inputs = item.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]), textarea',
  );

  let hourVal = '';
  let minuteVal = '';
  let meridianVal = '';

  inputs.forEach((input) => {
    const type = (
      input instanceof HTMLTextAreaElement ? 'textarea' : input.type || 'text'
    ).toLowerCase();

    if (type === 'radio' || type === 'checkbox') {
      inputTypes.push(type);
      const optText = extractControlOptionText(input);
      if (optText && optText !== '__other_option__') {
        allOptions.push(optText);
        if ((input as HTMLInputElement).checked) {
          selectedOptions.push(optText);
        }
      }
      return;
    }

    inputTypes.push(type);
    const ariaLabel = (input.getAttribute('aria-label') ?? '').toLowerCase();
    const placeholder = (input.getAttribute('placeholder') ?? '').toLowerCase();
    const nameAttr = (input.getAttribute('name') ?? '').toLowerCase();
    const val = (input.value || input.getAttribute('data-initial-value') || '').trim();

    const isDateWidget =
      type === 'date' ||
      type === 'datetime-local' ||
      /\bdate\b/.test(ariaLabel) ||
      /m\/d\/yyyy|dd\/mm\/yyyy|yyyy-mm-dd|select\s+a?\s*date|input\s+date|\bdate\b/i.test(
        placeholder,
      ) ||
      Boolean(input.closest('[role="dialog"][aria-label*="date" i]'));

    const isTimeWidget =
      type === 'time' ||
      type === 'datetime-local' ||
      /\btime\b/.test(ariaLabel) ||
      /hh:mm|select\s+a?\s*time/i.test(placeholder);

    if (/^hours?$/.test(ariaLabel) || /^hours?$/.test(nameAttr)) {
      hasTimeInput = true;
      if (val) hourVal = val;
    } else if (/^minutes?$/.test(ariaLabel) || /^minutes?$/.test(nameAttr)) {
      hasTimeInput = true;
      if (val) minuteVal = val;
    } else if (isDateWidget || isTimeWidget) {
      if (isDateWidget) {
        hasDateInput = true;
        if (val) dateValue = val;
      }
      if (isTimeWidget) {
        hasTimeInput = true;
        if (val) timeValue = val;
      }
    } else if (val) {
      textValues.push(val);
    }
  });

  // ARIA radio & checkbox controls (Google Forms, Fluent UI Microsoft Forms)
  item.querySelectorAll('[role="radio"], [role="checkbox"]').forEach((ctrl) => {
    const role = ctrl.getAttribute('role') ?? 'radio';
    inputTypes.push(role);
    const optText = extractControlOptionText(ctrl);
    if (optText && optText !== '__other_option__') {
      allOptions.push(optText);
      if (ctrl.getAttribute('aria-checked') === 'true') {
        selectedOptions.push(optText);
      }
    }
  });

  // ARIA listboxes (dropdowns & Google Forms AM/PM selector)
  item.querySelectorAll('[role="listbox"]').forEach((listbox) => {
    const listboxLabel = (listbox.getAttribute('aria-label') ?? '').toLowerCase();
    listbox.querySelectorAll('[role="option"]').forEach((opt) => {
      const optText = cleanInlineText(
        opt.getAttribute('data-value') || opt.getAttribute('aria-label') || opt.textContent,
      );
      if (!optText || /^(choose|select)\b/i.test(optText)) return;

      const isSelected = opt.getAttribute('aria-selected') === 'true';
      if ((listboxLabel.includes('am or pm') || /^(am|pm)$/i.test(optText)) && hasTimeInput) {
        if (isSelected) meridianVal = optText.toUpperCase();
      } else {
        allOptions.push(optText);
        if (isSelected) selectedOptions.push(optText);
      }
    });
  });

  // ARIA comboboxes (Fluent UI / modern Microsoft Forms dropdowns)
  item.querySelectorAll('[role="combobox"]').forEach((combo) => {
    inputTypes.push('combobox');
    const selectedText = cleanInlineText(
      combo instanceof HTMLInputElement ? combo.value : combo.textContent,
    );
    if (
      selectedText &&
      !/^(select\s+your\s+answer|select\s+an\s+option|choose|select)\b/i.test(selectedText)
    ) {
      allOptions.push(selectedText);
      selectedOptions.push(selectedText);
    }
  });

  // Native <select> dropdowns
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
    timeValue = meridianVal ? `${hourVal}:${paddedMin} ${meridianVal}` : `${hourVal}:${paddedMin}`;
  }

  const dedupedOptions = uniqueNonEmpty(allOptions);
  if (!hasScaleWidget && detectScaleFromOptions(dedupedOptions)) {
    hasScaleWidget = true;
  }

  const hasControls =
    inputTypes.length > 0 || dedupedOptions.length > 0 || hasDateInput || hasTimeInput;

  const qDesc = extractQuestionDescription(doc, item, label, dedupedOptions, hasControls);

  if (!label && !qDesc && !hasControls) {
    return null;
  }

  return {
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
  };
}

/**
 * Detect built-in platform identity/email collection banners or standalone email inputs
 * (Google Forms "Collect email addresses" and Microsoft Forms org SSO identity notice).
 */
function detectImplicitAttendeeIdentityQuestion(
  doc: Document,
  existingQuestions: FormQuestionSnapshot[],
): FormQuestionSnapshot | null {
  const alreadyHasEmail = existingQuestions.some(
    (q) => q.inputTypes.includes('email') || /\be-?mail\b/i.test(q.label),
  );
  if (alreadyHasEmail) return null;

  const standaloneEmailInput = Array.from(
    doc.querySelectorAll<HTMLInputElement>('input[type="email"]'),
  ).find((el) => isElementVisible(el));

  if (standaloneEmailInput) {
    const val = standaloneEmailInput.value.trim();
    return {
      label: 'Email',
      description: '',
      inputTypes: ['email'],
      textValues: val ? [val] : [],
      selectedOptions: [],
      allOptions: [],
      hasDateInput: false,
      hasTimeInput: false,
      hasScaleWidget: false,
      dateValue: null,
      timeValue: null,
    };
  }

  // Check page text for built-in verified email / identity collection notices
  // (Google Forms "Record <email> as the email..." or Microsoft Forms "the owner will see your name and email address")
  const bodyText = doc.body?.innerText ?? '';
  if (
    /record\s+\S+@\S+\s+as\s+the\s+email/i.test(bodyText) ||
    /when\s+you\s+submit\s+this\s+form,\s+the\s+owner\s+will\s+see\s+your\s+name\s+and\s+email/i.test(
      bodyText,
    )
  ) {
    return {
      label: 'Email',
      description: '',
      inputTypes: ['email'],
      textValues: [],
      selectedOptions: [],
      allOptions: [],
      hasDateInput: false,
      hasTimeInput: false,
      hasScaleWidget: false,
      dateValue: null,
      timeValue: null,
    };
  }

  return null;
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
 * Snapshot the active form DOM into a normalized structure using semantic HTML,
 * WAI-ARIA roles, and structural hierarchy — resilient across both Google Forms
 * and Microsoft Forms layouts without hardcoded CSS class selectors.
 */
export function readFormSnapshot(
  platform: FormPlatform,
  doc: Document = document,
  url: string = window.location.href,
): FormSnapshot {
  const confirmation = isConfirmationPage(platform, doc, url);
  const questionContainers = confirmation ? [] : discoverQuestionContainers(doc);
  const headingEl = findFormTitleHeading(doc, questionContainers);

  const rawTitle = cleanInlineText(headingEl?.textContent) || doc.title;
  const title = rawTitle
    .replace(/\s*[-–—|]\s*(Google|Microsoft)\s+Forms\s*$/i, '')
    .trim();

  const description = confirmation
    ? ''
    : extractFormHeaderDescription(doc, headingEl, title, questionContainers);

  const questions: FormQuestionSnapshot[] = [];
  for (const container of questionContainers) {
    const parsed = extractQuestionFromContainer(doc, container);
    if (parsed) {
      questions.push(parsed);
    }
  }

  if (!confirmation) {
    const implicitIdentity = detectImplicitAttendeeIdentityQuestion(doc, questions);
    if (implicitIdentity) {
      questions.unshift(implicitIdentity);
    }
  }

  const staticText = buildStaticText(title, description, questions);
  return {
    platform,
    url,
    title,
    description,
    questions,
    staticText,
    hasScaleWidgets: questions.some((q) => q.hasScaleWidget),
    isConfirmationPage: confirmation,
  };
}
