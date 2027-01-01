export type OtpTarget =
  { kind: 'single'; input: HTMLInputElement } | { kind: 'segmented'; inputs: HTMLInputElement[] };

const MAX_HINTS = 20;
const MAX_BODY_HINT_CHARS = 50_000;
const OTP_TYPES = new Set(['text', 'tel', 'number', 'password']);
const SEGMENTED_TYPES = new Set(['text', 'tel', 'number']);
const REJECT_AUTOCOMPLETE = new Set([
  'current-password',
  'new-password',
  'username',
  'email',
  'cc-number',
  'cc-csc',
  'postal-code',
]);

const OTP_KEYWORD_RE =
  /\b(otp|totp|2fa|mfa|two[-_\s]?factor|authenticator|verification\s*code|security\s*code|one[-_\s]?time|passcode|mfa[-_]?code|auth[-_]?code)\b/i;

const EXPLICIT_OTP_RE = /\b(otp|totp|2fa|mfa|two[-_\s]?factor|authenticator|one[-_\s]?time)\b/i;

const REJECT_KEYWORD_RE =
  /\b(search|query|email|username|password|passwd|postal|zip|phone|card|cvv|cvc)\b/i;

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const AWS_ACCOUNT_ID_RE = /\b\d{12}\b/g;

function isInputVisible(input: HTMLInputElement): boolean {
  if (input.disabled || input.readOnly) {
    return false;
  }
  const type = (input.getAttribute('type') ?? 'text').toLowerCase();
  if (type === 'hidden') {
    return false;
  }
  if (input.getAttribute('aria-hidden') === 'true') {
    return false;
  }

  let el: HTMLElement | null = input;
  while (el) {
    const style = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
    if (
      style &&
      (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')
    ) {
      return false;
    }
    if (el.hidden) {
      return false;
    }
    el = el.parentElement;
  }

  return true;
}

function getInputLabelText(input: HTMLInputElement, doc: Document): string {
  const parts: string[] = [];
  if (input.id) {
    try {
      const escaped =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(input.id)
          : input.id.replace(/["\\]/g, '\\$&');
      const label = doc.querySelector(`label[for="${escaped}"]`);
      if (label?.textContent) {
        parts.push(label.textContent);
      }
    } catch {
      // Ignore malformed IDs in selector matching
    }
  }
  const wrappingLabel = input.closest('label');
  if (wrappingLabel?.textContent) {
    parts.push(wrappingLabel.textContent);
  }
  return parts.join(' ');
}

function getInputMetadata(input: HTMLInputElement, doc: Document): string {
  return [
    input.getAttribute('name') ?? '',
    input.id ?? '',
    input.getAttribute('placeholder') ?? '',
    input.getAttribute('aria-label') ?? '',
    getInputLabelText(input, doc),
  ].join(' ');
}

function findSegmentedGroupFor(anchor: HTMLInputElement): HTMLInputElement[] | null {
  let container: HTMLElement | null = anchor.parentElement;
  for (let depth = 0; depth < 3 && container; depth += 1) {
    const candidates = Array.from(container.querySelectorAll('input')).filter((el) => {
      if (!isInputVisible(el)) return false;
      const type = (el.getAttribute('type') ?? 'text').toLowerCase();
      return SEGMENTED_TYPES.has(type) && el.maxLength === 1;
    });
    if (candidates.length >= 6 && candidates.length <= 8 && candidates.includes(anchor)) {
      return candidates;
    }
    container = container.parentElement;
  }
  return null;
}

function findAnySegmentedGroup(doc: Document): HTMLInputElement[] | null {
  const singleCharInputs = Array.from(doc.querySelectorAll('input')).filter((el) => {
    if (!isInputVisible(el)) return false;
    const type = (el.getAttribute('type') ?? 'text').toLowerCase();
    return SEGMENTED_TYPES.has(type) && el.maxLength === 1;
  });

  if (singleCharInputs.length < 6) {
    return null;
  }

  for (const input of singleCharInputs) {
    const group = findSegmentedGroupFor(input);
    if (group) {
      return group;
    }
  }
  return null;
}

/** Detects single or segmented 6/7/8-box 2FA/OTP inputs on the page. */
export function detectOtpInputs(doc: Document): OtpTarget | null {
  const allInputs = Array.from(doc.querySelectorAll('input'));

  // Priority 1: autocomplete="one-time-code"
  for (const input of allInputs) {
    if (!isInputVisible(input)) continue;
    const autocomplete = (input.getAttribute('autocomplete') ?? '').toLowerCase();
    if (autocomplete.includes('one-time-code')) {
      if (input.maxLength === 1) {
        const group = findSegmentedGroupFor(input);
        if (group) {
          return { kind: 'segmented', inputs: group };
        }
      }
      return { kind: 'single', input };
    }
  }

  // Priority 2: Segmented 6/7/8-box OTP inputs
  const segmented = findAnySegmentedGroup(doc);
  if (segmented) {
    return { kind: 'segmented', inputs: segmented };
  }

  // Priority 3: OTP keyword heuristics
  for (const input of allInputs) {
    if (!isInputVisible(input)) continue;
    const type = (input.getAttribute('type') ?? 'text').toLowerCase();
    if (!OTP_TYPES.has(type)) continue;

    const autocompleteTokens = (input.getAttribute('autocomplete') ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (autocompleteTokens.some((tok) => REJECT_AUTOCOMPLETE.has(tok))) {
      continue;
    }

    const meta = getInputMetadata(input, doc);
    if (REJECT_KEYWORD_RE.test(meta) && !EXPLICIT_OTP_RE.test(meta)) {
      continue;
    }

    const maxLen = input.maxLength;
    const validLength = maxLen === -1 || (maxLen >= 6 && maxLen <= 12);
    if (validLength && OTP_KEYWORD_RE.test(meta)) {
      return { kind: 'single', input };
    }
  }

  return null;
}

function addHint(hints: string[], seen: Set<string>, raw: string | null | undefined): void {
  if (!raw || hints.length >= MAX_HINTS) {
    return;
  }
  const cleaned = raw.trim().toLowerCase();
  if (cleaned.length < 3 || cleaned.length > 128 || seen.has(cleaned)) {
    return;
  }
  seen.add(cleaned);
  hints.push(cleaned);
}

/** Extracts non-sensitive account hints (email, username, AWS account ID/alias) for ranking. */
export function extractAccountHints(doc: Document, pageUrl: string): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();

  try {
    const parsed = new URL(pageUrl);
    const awsAliasMatch = /^([^.]+)\.signin\.aws\.amazon\.com$/i.exec(parsed.hostname);
    if (awsAliasMatch?.[1]) {
      addHint(hints, seen, awsAliasMatch[1]);
    }
    const urlIds = (parsed.pathname + parsed.search).match(AWS_ACCOUNT_ID_RE);
    if (urlIds) {
      for (const id of urlIds) {
        addHint(hints, seen, id);
      }
    }
  } catch {
    // Ignore invalid URL
  }

  for (const input of Array.from(doc.querySelectorAll('input'))) {
    const type = (input.getAttribute('type') ?? 'text').toLowerCase();
    const autocomplete = (input.getAttribute('autocomplete') ?? '').toLowerCase();
    const nameId = `${input.getAttribute('name') ?? ''} ${input.id ?? ''}`.toLowerCase();
    if (type === 'password' || autocomplete.includes('one-time-code')) {
      continue;
    }
    if (type === 'hidden') {
      // Allow hidden email fields on step-2 2FA forms ONLY when value strictly matches an email
      if (
        (autocomplete === 'email' || autocomplete === 'username' || /(email|user)/i.test(nameId)) &&
        input.value &&
        /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(input.value.trim())
      ) {
        addHint(hints, seen, input.value);
      }
      continue;
    }
    if (
      type === 'email' ||
      autocomplete === 'username' ||
      autocomplete === 'email' ||
      /(email|user|account)/i.test(nameId)
    ) {
      if (input.value) {
        addHint(hints, seen, input.value);
      }
    }
  }

  const bodyText = (doc.body?.textContent ?? '').slice(0, MAX_BODY_HINT_CHARS);
  if (bodyText) {
    const emails = bodyText.match(EMAIL_RE);
    if (emails) {
      for (const email of emails) {
        addHint(hints, seen, email);
      }
    }
    const accountIds = bodyText.match(AWS_ACCOUNT_ID_RE);
    if (accountIds) {
      for (const id of accountIds) {
        addHint(hints, seen, id);
      }
    }
  }

  return hints;
}

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const win = input.ownerDocument?.defaultView;
  const proto = win?.HTMLInputElement?.prototype ?? HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
}

function dispatchValueEvents(input: HTMLInputElement): void {
  const win = input.ownerDocument?.defaultView;
  const EventCtor = win?.Event ?? Event;
  input.dispatchEvent(new EventCtor('input', { bubbles: true }));
  input.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

/** Fills a single or segmented OTP target in a React/Vue/Angular-safe way. */
export function fillOtpInputs(target: OtpTarget, code: string): boolean {
  const cleanCode = code.replace(/\s+/g, '');
  if (!cleanCode) {
    return false;
  }

  if (target.kind === 'single') {
    target.input.focus();
    setNativeInputValue(target.input, cleanCode);
    dispatchValueEvents(target.input);
    return true;
  }

  const count = Math.min(cleanCode.length, target.inputs.length);
  if (count === 0) {
    return false;
  }
  for (let i = 0; i < count; i += 1) {
    const input = target.inputs[i]!;
    setNativeInputValue(input, cleanCode[i]!);
    dispatchValueEvents(input);
  }
  target.inputs[count - 1]?.focus();
  return true;
}
