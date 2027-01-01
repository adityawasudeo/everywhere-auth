import { describe, expect, it } from 'vitest';
import {
  matchAccountsForHostname,
  normalizeHostname,
  rankAccountsForPage,
  type AccountRecord,
} from '../src/index.js';

function makeAccount(overrides: Partial<AccountRecord> & { id: string }): AccountRecord {
  return {
    displayName: 'Account',
    issuer: '',
    accountId: '',
    secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    type: 'totp',
    algorithm: 'SHA-1',
    digits: 6,
    period: 30,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    revision: 1,
    ...overrides,
  };
}

describe('domain-matcher', () => {
  it('normalizes valid web URLs/hostnames and rejects non-web/IP/malformed inputs', () => {
    expect(normalizeHostname('https://www.GitHub.com/login')).toBe('github.com');
    expect(normalizeHostname('https://github.com:8443/login')).toBe('github.com');
    expect(normalizeHostname('https://münchen.de/path')).toBe('xn--mnchen-3ya.de');
    expect(normalizeHostname('https://www.com/')).toBe('www.com');
    expect(normalizeHostname('accounts.google.com.')).toBe('accounts.google.com');
    expect(normalizeHostname('chrome://extensions')).toBeNull();
    expect(normalizeHostname('chrome-extension://abcdef/sidepanel.html')).toBeNull();
    expect(normalizeHostname('about:blank')).toBeNull();
    expect(normalizeHostname('file:///tmp/a.html')).toBeNull();
    expect(normalizeHostname('127.0.0.1')).toBeNull();
    expect(normalizeHostname('::1')).toBeNull();
    expect(normalizeHostname('')).toBeNull();
    expect(normalizeHostname('   ')).toBeNull();
    expect(normalizeHostname('https://invalid host/')).toBeNull();
    expect(normalizeHostname(`${'a'.repeat(250)}.com`)).toBeNull();
  });

  it('handles two-part public suffixes, bare public suffixes, and short labels', () => {
    const accounts: AccountRecord[] = [
      makeAccount({ id: 'amz', displayName: 'Amazon UK', issuer: 'Amazon', accountId: 'a@b.com' }),
      makeAccount({ id: 'com', displayName: 'Com Corp', issuer: 'Com', accountId: 'a@corp.test' }),
    ];
    expect([...matchAccountsForHostname(accounts, 'signin.amazon.co.uk')]).toEqual(['amz']);
    // Bare two-part public suffix must NOT extract "com" as a label
    expect(matchAccountsForHostname(accounts, 'com.au').size).toBe(0);
    expect(matchAccountsForHostname(accounts, 'localhost').size).toBe(0);
    expect(matchAccountsForHostname(accounts, 'ab.cd').size).toBe(0);
    expect(matchAccountsForHostname(accounts, null).size).toBe(0);
  });

  it('matches catalog domains, subdomains, related login domains, custom email domains, and custom issuer labels', () => {
    const accounts: AccountRecord[] = [
      makeAccount({
        id: 'gh',
        displayName: 'GitHub Work',
        issuer: 'GitHub',
        accountId: 'alice@gmail.com',
      }),
      makeAccount({
        id: 'google',
        displayName: 'Google',
        issuer: 'Google',
        accountId: 'alice@gmail.com',
      }),
      makeAccount({
        id: 'gmail',
        displayName: 'Personal Gmail',
        issuer: 'Gmail',
        accountId: 'alice@gmail.com',
      }),
      makeAccount({
        id: 'cf',
        displayName: 'Cloudflare DNS',
        issuer: 'Cloudflare',
        accountId: 'ops@acme.io',
      }),
      makeAccount({
        id: 'ms',
        displayName: 'Microsoft Work',
        issuer: 'Microsoft',
        accountId: 'alice@contoso.test',
      }),
      makeAccount({
        id: 'outlook',
        displayName: 'Outlook Personal',
        issuer: 'Outlook',
        accountId: 'alice@outlook.com',
      }),
      makeAccount({ id: 'aws', displayName: 'AWS Prod', issuer: 'AWS', accountId: 'ops@acme.io' }),
      makeAccount({
        id: 'linear',
        displayName: 'Linear',
        issuer: 'Linear',
        accountId: 'dev@acme.io',
      }),
      makeAccount({
        id: 'dead',
        displayName: 'GitHub Old',
        issuer: 'GitHub',
        deletedAt: '2026-01-02T00:00:00.000Z',
      }),
    ];

    expect([...matchAccountsForHostname(accounts, 'github.com')]).toEqual(['gh']);
    expect([...matchAccountsForHostname(accounts, 'gist.github.com')]).toEqual(['gh']);
    expect([...matchAccountsForHostname(accounts, 'accounts.google.com')]).toEqual([
      'google',
      'gmail',
    ]);
    expect([...matchAccountsForHostname(accounts, 'dash.cloudflare.com')]).toEqual(['cf']);
    expect([...matchAccountsForHostname(accounts, 'login.microsoftonline.com')]).toEqual([
      'ms',
      'outlook',
    ]);
    expect([...matchAccountsForHostname(accounts, 'console.aws.amazon.com')]).toEqual(['aws']);
    expect([...matchAccountsForHostname(accounts, 'app.linear.app')]).toEqual(['linear']);
    expect([...matchAccountsForHostname(accounts, 'sso.acme.io')]).toEqual(['cf', 'aws', 'linear']);
  });

  it('prevents lookalike phishing domains and generic email provider false positives', () => {
    const accounts: AccountRecord[] = [
      makeAccount({
        id: 'gh',
        displayName: 'GitHub Work',
        issuer: 'GitHub',
        accountId: 'alice@gmail.com',
      }),
      makeAccount({
        id: 'pp',
        displayName: 'PayPal',
        issuer: 'PayPal',
        accountId: 'alice@gmail.com',
      }),
    ];
    // Generic email domain must NOT match unrelated brand on mail.google.com
    expect(matchAccountsForHostname(accounts, 'mail.google.com').size).toBe(0);
    // Lookalike phishing TLDs must NOT match known catalog brands
    expect(matchAccountsForHostname(accounts, 'github.xyz').size).toBe(0);
    expect(matchAccountsForHostname(accounts, 'paypal.shop').size).toBe(0);
    expect(matchAccountsForHostname(accounts, 'work.xyz').size).toBe(0);
  });

  it('ranks exact email, AWS account ID/alias hints first while preserving anti-phishing', () => {
    const accounts: AccountRecord[] = [
      makeAccount({
        id: 'aws-dev',
        displayName: 'AWS Dev 111122223333',
        issuer: 'AWS',
        accountId: 'dev-iam',
      }),
      makeAccount({
        id: 'aws-prod',
        displayName: 'AWS Prod 999988887777',
        issuer: 'AWS',
        accountId: 'prod-iam',
      }),
      makeAccount({
        id: 'google-a',
        displayName: 'Google Personal',
        issuer: 'Google',
        accountId: 'alice.smith@gmail.com',
      }),
      makeAccount({
        id: 'google-b',
        displayName: 'Google Work',
        issuer: 'Google',
        accountId: 'bob.jones@gmail.com',
      }),
    ];

    const awsRanked = rankAccountsForPage(accounts, 'console.aws.amazon.com', ['999988887777']);
    expect(awsRanked.map((r) => ({ id: r.account.id, exact: r.exactMatch }))).toEqual([
      { id: 'aws-prod', exact: true },
      { id: 'aws-dev', exact: false },
    ]);

    const googleRanked = rankAccountsForPage(accounts, 'accounts.google.com', ['bob.jones']);
    expect(googleRanked.map((r) => ({ id: r.account.id, exact: r.exactMatch }))).toEqual([
      { id: 'google-b', exact: true },
      { id: 'google-a', exact: false },
    ]);

    // Anti-phishing preserved
    expect(rankAccountsForPage(accounts, 'aws.xyz', ['999988887777'])).toEqual([]);
  });
});
