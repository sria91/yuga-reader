import { describe, expect, it } from 'vitest';
import { safeExternalUrl } from './links.ts';

describe('safeExternalUrl', () => {
  it('allows web and email links, normalised', () => {
    expect(safeExternalUrl('https://example.com/a b')).toBe('https://example.com/a%20b');
    expect(safeExternalUrl(' HTTP://Example.COM ')).toBe('http://example.com/');
    expect(safeExternalUrl('mailto:author@example.com')).toBe('mailto:author@example.com');
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'intent://scan/#Intent;scheme=zxing;end',
    'tel:+15555550100',
    'sms:+15555550100',
    'x-apple.systempreferences:com.apple.preference.security',
    'blob:https://example.com/uuid',
    'https://bank.example@evil.example/',
    'https://user:pass@example.com/',
    'https://',
    'chapter2.xhtml#s1',
    '',
  ])('refuses %s', (href) => {
    expect(safeExternalUrl(href)).toBeNull();
  });
});
