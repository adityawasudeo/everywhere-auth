import { describe, expect, it } from 'vitest';
import { InvalidOtpAuthUriError, parseOtpAuthUri, serializeOtpAuthUri } from '../src/index.js';

describe('otpauth:// URI parser & serializer', () => {
  it('parses standard TOTP URI with URL-encoded label and query issuer override', () => {
    const parsed = parseOtpAuthUri(
      'otpauth://totp/Example%3A%20alice%40example.com?secret=jbsw-y3dp-ehpk-3pxp&issuer=GitHub&algorithm=sha256&digits=8&period=60'
    );
    expect(parsed).toEqual({
      type: 'totp',
      issuer: 'GitHub',
      accountId: 'alice@example.com',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA-256',
      digits: 8,
      period: 60,
      label: 'Example: alice@example.com',
    });
  });

  it('parses HOTP URI with counter and defaults', () => {
    const parsed = parseOtpAuthUri(
      'otpauth://hotp/Acme:bob@acme.io?secret=JBSWY3DPEHPK3PXP&counter=42&algorithm=SHA512&digits=7'
    );
    expect(parsed.type).toBe('hotp');
    expect(parsed.issuer).toBe('Acme');
    expect(parsed.accountId).toBe('bob@acme.io');
    expect(parsed.counter).toBe(42);
    expect(parsed.algorithm).toBe('SHA-512');
    expect(parsed.digits).toBe(7);
  });

  it('round-trips TOTP and HOTP through serializeOtpAuthUri', () => {
    const totpUri = serializeOtpAuthUri({
      type: 'totp',
      issuer: 'Proton',
      accountId: 'user@proton.me',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
    });
    const roundTripTotp = parseOtpAuthUri(totpUri);
    expect(roundTripTotp.issuer).toBe('Proton');
    expect(roundTripTotp.accountId).toBe('user@proton.me');
    expect(roundTripTotp.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(roundTripTotp.period).toBe(30);

    const hotpUri = serializeOtpAuthUri({
      type: 'hotp',
      issuer: 'YubiKey',
      accountId: 'hw-1',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA-512',
      digits: 8,
      period: 30,
      counter: 7,
    });
    const roundTripHotp = parseOtpAuthUri(hotpUri);
    expect(roundTripHotp.type).toBe('hotp');
    expect(roundTripHotp.counter).toBe(7);
    expect(roundTripHotp.algorithm).toBe('SHA-512');
    expect(roundTripHotp.digits).toBe(8);

    // Colon inside issuer round-trips cleanly without corrupting accountId
    const colonIssuerUri = serializeOtpAuthUri({
      type: 'totp',
      issuer: 'My:App',
      accountId: 'alice@example.com',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA-256',
      digits: 6,
      period: 30,
    });
    const roundTripColon = parseOtpAuthUri(colonIssuerUri);
    expect(roundTripColon.issuer).toBe('My:App');
    expect(roundTripColon.accountId).toBe('alice@example.com');

    // Label without colon parses accountId directly
    const noColon = parseOtpAuthUri('otpauth://totp/alice%40example.com?secret=JBSWY3DPEHPK3PXP');
    expect(noColon.issuer).toBe('');
    expect(noColon.accountId).toBe('alice@example.com');

    // Default HOTP counter = 0 when omitted in serialize
    const defaultHotp = serializeOtpAuthUri({
      type: 'hotp',
      issuer: '',
      accountId: 'token-1',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
    });
    expect(parseOtpAuthUri(defaultHotp).counter).toBe(0);

    const minimalUri = serializeOtpAuthUri({
      type: 'totp',
      issuer: '',
      accountId: '',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
    });
    expect(minimalUri).toContain('otpauth://totp/Account?');
  });

  it('rejects malformed URIs, authority abuse, bare colons, + in secret, and invalid serialize params', () => {
    const invalidUris = [
      'not-a-uri',
      `otpauth://totp/Test:user?secret=${'A'.repeat(4200)}`,
      'https://example.com/totp/test?secret=JBSWY3DPEHPK3PXP',
      'otpauth://unknown/test?secret=JBSWY3DPEHPK3PXP',
      'otpauth://user:pass@totp/Test:user?secret=JBSWY3DPEHPK3PXP',
      'otpauth://totp:8080/Test:user?secret=JBSWY3DPEHPK3PXP',
      'otpauth://totp/?secret=JBSWY3DPEHPK3PXP',
      'otpauth://totp/:?secret=JBSWY3DPEHPK3PXP',
      'otpauth://totp/%E0%A4%A?secret=JBSWY3DPEHPK3PXP',
      'otpauth://totp/Test:user',
      'otpauth://totp/Test:user?secret=INVALID0189',
      'otpauth://totp/Test:user?secret=JBSW+Y3DP+EHPK+3PXP',
      'otpauth://totp/Test:user?secret=%E0%A4%A',
      'otpauth://hotp/Test:user?secret=JBSWY3DPEHPK3PXP',
      'otpauth://hotp/Test:user?secret=JBSWY3DPEHPK3PXP&counter=abc',
      'otpauth://hotp/Test:user?secret=JBSWY3DPEHPK3PXP&counter=99999999999999999999',
      'otpauth://totp/Test:user?secret=JBSWY3DPEHPK3PXP&digits=abc',
      'otpauth://totp/Test:user?secret=JBSWY3DPEHPK3PXP&digits=5',
      'otpauth://totp/Test:user?secret=JBSWY3DPEHPK3PXP&digits=9',
      'otpauth://totp/Test:user?secret=JBSWY3DPEHPK3PXP&period=abc',
      'otpauth://totp/Test:user?secret=JBSWY3DPEHPK3PXP&period=0',
      'otpauth://totp/Test:user?secret=JBSWY3DPEHPK3PXP&period=301',
      'otpauth://totp/Test:user?secret=JBSWY3DPEHPK3PXP&algorithm=MD5',
    ];

    for (const uri of invalidUris) {
      expect(() => parseOtpAuthUri(uri), `Expected failure for: ${uri}`).toThrow(
        InvalidOtpAuthUriError
      );
    }

    // serializeOtpAuthUri rejects invalid parameters
    expect(() =>
      serializeOtpAuthUri({
        type: 'totp',
        issuer: 'A',
        accountId: 'B',
        secret: 'JBSWY3DPEHPK3PXP',
        algorithm: 'SHA-1',
        digits: 6,
        period: 0,
      })
    ).toThrow(InvalidOtpAuthUriError);
    expect(() =>
      serializeOtpAuthUri({
        type: 'hotp',
        issuer: 'A',
        accountId: 'B',
        secret: 'JBSWY3DPEHPK3PXP',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
        counter: -1,
      })
    ).toThrow(InvalidOtpAuthUriError);
    expect(() =>
      serializeOtpAuthUri({
        type: 'totp',
        issuer: 'A',
        accountId: 'B',
        secret: 'JBSWY3DPEHPK3PXP',
        algorithm: 'MD5' as 'SHA-1',
        digits: 6,
        period: 30,
      })
    ).toThrow(InvalidOtpAuthUriError);
    expect(() =>
      serializeOtpAuthUri({
        type: 'totp',
        issuer: 'A',
        accountId: 'B',
        secret: 'JBSWY3DPEHPK3PXP',
        algorithm: 'SHA-1',
        digits: 5 as 6,
        period: 30,
      })
    ).toThrow(InvalidOtpAuthUriError);
  });
});
