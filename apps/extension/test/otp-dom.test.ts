import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectOtpInputs, extractAccountHints, fillOtpInputs } from '../src/otp-dom.js';

describe('otp-dom', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('detects single autocomplete="one-time-code" input and fills it with input/change events', () => {
    document.body.innerHTML = `
      <form>
        <input id="code" type="text" autocomplete="one-time-code" />
      </form>
    `;
    const target = detectOtpInputs(document);
    expect(target?.kind).toBe('single');
    if (target?.kind !== 'single') return;

    const onInput = vi.fn();
    const onChange = vi.fn();
    target.input.addEventListener('input', onInput);
    target.input.addEventListener('change', onChange);

    expect(fillOtpInputs(target, '287 082')).toBe(true);
    expect(target.input.value).toBe('287082');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('detects segmented 6-box OTP inputs and fills each box', () => {
    document.body.innerHTML = `
      <div class="otp-group">
        <input type="text" maxlength="1" />
        <input type="text" maxlength="1" />
        <input type="text" maxlength="1" />
        <input type="text" maxlength="1" />
        <input type="text" maxlength="1" />
        <input type="text" maxlength="1" />
      </div>
    `;
    const target = detectOtpInputs(document);
    expect(target?.kind).toBe('segmented');
    if (target?.kind !== 'segmented') return;

    expect(fillOtpInputs(target, '654321')).toBe(true);
    expect(target.inputs.map((i) => i.value)).toEqual(['6', '5', '4', '3', '2', '1']);
  });

  it('detects OTP keyword heuristics and rejects false-positive inputs', () => {
    document.body.innerHTML = `
      <form>
        <input type="search" name="query" placeholder="Search" />
        <input type="email" name="email" autocomplete="email" />
        <input type="password" name="password" autocomplete="current-password" />
        <input type="text" name="postal_code" placeholder="ZIP code" />
        <input type="text" name="card_cvv" autocomplete="cc-csc" />
      </form>
    `;
    expect(detectOtpInputs(document)).toBeNull();

    document.body.innerHTML = `
      <form>
        <label for="mfa">Enter your 2FA verification code</label>
        <input id="mfa" type="tel" maxlength="6" />
      </form>
    `;
    const target = detectOtpInputs(document);
    expect(target?.kind).toBe('single');
  });

  it('extracts email and AWS account ID/alias hints while ignoring passwords', () => {
    document.body.innerHTML = `
      <form>
        <input type="hidden" name="email" value="hidden.step2@example.com" />
        <input type="hidden" name="user_csrf" value="not-an-email-token-12345" />
        <input type="email" name="email" value="Alice.Work@Example.com" />
        <input type="password" name="password" value="super-secret-password" />
        <p>Signing in to account 123456789012 for ops@acme.io</p>
      </form>
    `;
    const hints = extractAccountHints(document, 'https://prod-alias.signin.aws.amazon.com/oauth');
    expect(hints).toContain('prod-alias');
    expect(hints).toContain('hidden.step2@example.com');
    expect(hints).toContain('alice.work@example.com');
    expect(hints).toContain('ops@acme.io');
    expect(hints).toContain('123456789012');
    expect(hints).not.toContain('super-secret-password');
    expect(hints).not.toContain('not-an-email-token-12345');
  });
});
