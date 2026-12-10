import { afterEach, describe, expect, it } from 'vitest';
import { openBillingKey, readStoredBillingKey, sealBillingKey } from '@/app/lib/toss/billing-key-secret';

const KEY = Buffer.alloc(32, 7).toString('base64');

describe('billing key recovery seal', () => {
  afterEach(() => {
    delete process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY;
  });

  it('stores ciphertext and restores the original key', () => {
    process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY = KEY;
    const plain = 'billing_test_key_12345678';
    const sealed = sealBillingKey(plain);
    expect(sealed).toBeTruthy();
    expect(sealed).not.toContain(plain);
    expect(sealed?.startsWith('v1.')).toBe(true);
    expect(openBillingKey(sealed)).toBe(plain);
  });

  it('does not return plaintext when the encryption key is missing or the value is raw', () => {
    expect(sealBillingKey('billing_test_key_12345678')).toBeNull();
    process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY = KEY;
    expect(openBillingKey('billing_test_key_12345678')).toBeNull();
    expect(openBillingKey('v1.bad')).toBeNull();
  });

  it('reads a legacy plaintext user key and a ciphertext sealed with the previous key', () => {
    const previous = Buffer.alloc(32, 4).toString('base64');
    process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY = previous;
    const sealed = sealBillingKey('billing_old_key');
    process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY = KEY;
    process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY_PREVIOUS = previous;
    expect(openBillingKey(sealed)).toBe('billing_old_key');
    expect(readStoredBillingKey('billing_plain_key')).toEqual({
      ok: true,
      billingKey: 'billing_plain_key',
      legacy: true,
    });
    expect(readStoredBillingKey('v1.bad.tag.cipher')).toEqual({
      ok: false,
      code: 'BILLING_KEY_DECRYPT_FAILED',
    });
    delete process.env.TOSS_BILLING_KEY_ENCRYPTION_KEY_PREVIOUS;
  });
});
