import { describe, expect, it, beforeEach } from 'vitest';
import {
  decryptWorkspaceSetting,
  encryptWorkspaceSetting,
  isWorkspaceSettingsEncryptionConfigured,
  workspaceSettingsAad,
} from '@/app/lib/workspace-settings/crypto';

beforeEach(() => {
  process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = Buffer.alloc(32, 9).toString('base64');
});

describe('workspace settings crypto', () => {
  it('사용자와 설정 키가 같으면 복호화된다', () => {
    const aad = workspaceSettingsAad('user-1', 'orderConvert_fixed_header_values_v1');
    const encrypted = encryptWorkspaceSetting('{"보내는사람":"홍길동"}', aad);
    expect(decryptWorkspaceSetting(encrypted, aad)).toBe('{"보내는사람":"홍길동"}');
  });

  it('다른 사용자 AAD로는 복호화되지 않는다', () => {
    const encrypted = encryptWorkspaceSetting('secret', workspaceSettingsAad('user-1', 'activeCourierBridgeFile'));
    expect(() =>
      decryptWorkspaceSetting(encrypted, workspaceSettingsAad('user-2', 'activeCourierBridgeFile')),
    ).toThrow();
  });

  it('같은 내용도 매번 다른 IV로 암호화하고 변조하면 실패한다', () => {
    const aad = workspaceSettingsAad('user-1', 'activeCourierBridgeFile');
    const first = encryptWorkspaceSetting('same', aad);
    const second = encryptWorkspaceSetting('same', aad);
    expect(first.iv).not.toBe(second.iv);
    expect(first.keyVersion).toBe(1);
    const tampered = Buffer.from(first.ciphertext, 'base64');
    tampered[0] ^= 0xff;
    expect(() =>
      decryptWorkspaceSetting({ ...first, ciphertext: tampered.toString('base64') }, aad),
    ).toThrow();
  });

  it('키가 없거나 길이가 다르거나 다른 키면 복호화하지 않는다', () => {
    const aad = workspaceSettingsAad('user-1', 'activeCourierBridgeFile');
    const encrypted = encryptWorkspaceSetting('same', aad);
    process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = Buffer.alloc(32, 3).toString('base64');
    expect(() => decryptWorkspaceSetting(encrypted, aad)).toThrow();

    process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY = Buffer.alloc(16, 3).toString('base64');
    expect(() => encryptWorkspaceSetting('same', aad)).toThrow(/32바이트/);
    expect(isWorkspaceSettingsEncryptionConfigured()).toBe(false);

    delete process.env.EXCLOAD_WORKSPACE_SETTINGS_KEY;
    expect(() => encryptWorkspaceSetting('same', aad)).toThrow(/환경변수/);
    expect(isWorkspaceSettingsEncryptionConfigured()).toBe(false);
  });
});
