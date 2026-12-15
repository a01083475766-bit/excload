/**
 * 등록정보 동기화 격리 테스트 DB 안전 검사.
 * 접속 문자열, 비밀번호, 암호 키는 보고서에 넣지 않는다.
 * 송장전송 테스트 가드의 조건을 바꾸지 않는다.
 */

import { EXCLOAD_PROD_SUPABASE_REF, EXCLOAD_TEST_SUPABASE_REF } from './excload-db-env-shared.mjs';

export const WORKSPACE_SYNC_TEST_ENV_FILE = '.env.workspace-sync-test.local';
export const WORKSPACE_SYNC_TEST_PORT = 54329;
export const WORKSPACE_SYNC_TEST_USER = 'excload_ws_admin';
export const WORKSPACE_SYNC_PRIMARY_DB = 'excload_workspace_sync_test';
export const WORKSPACE_SYNC_RETENTION_DB = 'excload_payment_test';

const APPROVED_HOSTS = new Set(['127.0.0.1', 'localhost']);
const APPROVED_DATABASES = new Set([WORKSPACE_SYNC_PRIMARY_DB, WORKSPACE_SYNC_RETENTION_DB]);

const FORBIDDEN_ENV_KEYS = [
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_MONTHLY_PRICE_ID',
  'STRIPE_YEARLY_PRICE_ID',
  'TOSS_SECRET_KEY',
  'TOSS_SECRET_KEY_TEST',
  'TOSS_CLIENT_KEY',
  'TOSS_CLIENT_KEY_TEST',
  'TOSS_PROXY_HMAC_LIVE',
  'TOSS_PROXY_HMAC_TEST',
  'TOSS_PROXY_ALLOW_LIVE',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'NAVER_SHOPPING_CLIENT_ID',
  'NAVER_SHOPPING_CLIENT_SECRET',
];

/**
 * @param {string} value
 */
function isOn(value) {
  return String(value ?? '').trim().toLowerCase() === 'true' || String(value ?? '').trim().toLowerCase() === 'yes';
}

/**
 * @param {string} raw
 */
export function parsePostgresUrl(raw) {
  try {
    const url = new URL(String(raw ?? '').trim());
    const protocol = url.protocol.replace(':', '');
    if (protocol !== 'postgresql' && protocol !== 'postgres') return null;
    const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
    const port = url.port ? Number(url.port) : 5432;
    return {
      host: url.hostname,
      port,
      database,
      username: decodeURIComponent(url.username),
      hasPassword: url.password.length > 0,
      hasSearch: url.search.length > 0,
    };
  } catch {
    return null;
  }
}

/**
 * @param {string} raw
 * @param {string} expectedDatabase
 */
function evaluateUrl(raw, expectedDatabase) {
  /** @type {string[]} */
  const reasons = [];
  const parsed = parsePostgresUrl(raw);
  if (!parsed) {
    return { ok: false, reasons: ['url-unreadable'], parsed: null };
  }
  const blob = String(raw);
  if (blob.includes(EXCLOAD_PROD_SUPABASE_REF)) reasons.push('production-ref');
  if (blob.includes(EXCLOAD_TEST_SUPABASE_REF)) reasons.push('remote-test-ref');
  if (/supabase/i.test(blob)) reasons.push('supabase-host');
  if (!APPROVED_HOSTS.has(parsed.host)) reasons.push('host');
  if (parsed.port !== WORKSPACE_SYNC_TEST_PORT) reasons.push('port');
  if (parsed.database !== expectedDatabase || !APPROVED_DATABASES.has(parsed.database)) reasons.push('database');
  if (parsed.username !== WORKSPACE_SYNC_TEST_USER) reasons.push('user');
  if (!parsed.hasPassword) reasons.push('password-missing');
  if (parsed.hasSearch) reasons.push('search-params');
  return { ok: reasons.length === 0, reasons, parsed };
}

/**
 * @param {Record<string, string>} env
 * @param {string} databaseKey
 * @param {string} directKey
 * @param {string} expectedDatabase
 */
function evaluatePair(env, databaseKey, directKey, expectedDatabase) {
  const databaseUrl = env[databaseKey] ?? '';
  const directUrl = env[directKey] ?? '';
  const database = evaluateUrl(databaseUrl, expectedDatabase);
  const direct = evaluateUrl(directUrl, expectedDatabase);
  const same = databaseUrl.length > 0 && databaseUrl === directUrl;
  return {
    ok: database.ok && direct.ok && same,
    database,
    direct,
    same,
    host: database.parsed?.host ?? '',
    port: database.parsed?.port ?? 0,
    databaseName: database.parsed?.database ?? '',
  };
}

/**
 * @param {string} raw
 */
function encryptionKeyOk(raw) {
  if (!raw || !raw.trim()) return false;
  try {
    return Buffer.from(raw.trim(), 'base64').length === 32;
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   env: Record<string, string>,
 *   envFileName: string,
 *   envFileExists: boolean,
 *   requireRetentionPair?: boolean,
 * }} input
 */
export function evaluateWorkspaceSyncTestDb(input) {
  /** @type {{ name: string, status: 'pass' | 'fail', detail: string }[]} */
  const checks = [];
  const fileOk = input.envFileExists && input.envFileName === WORKSPACE_SYNC_TEST_ENV_FILE;
  checks.push({
    name: 'env-file',
    status: fileOk ? 'pass' : 'fail',
    detail: fileOk ? WORKSPACE_SYNC_TEST_ENV_FILE : 'missing-or-wrong-file',
  });

  const primary = evaluatePair(input.env, 'DATABASE_URL', 'DIRECT_URL', WORKSPACE_SYNC_PRIMARY_DB);
  checks.push({
    name: 'primary-database',
    status: primary.ok ? 'pass' : 'fail',
    detail: primary.ok
      ? `${primary.host}:${primary.port}/${primary.databaseName}`
      : 'rejected',
  });

  const retention = evaluatePair(
    input.env,
    'WORKSPACE_SYNC_RETENTION_DATABASE_URL',
    'WORKSPACE_SYNC_RETENTION_DIRECT_URL',
    WORKSPACE_SYNC_RETENTION_DB,
  );
  const retentionRequired = input.requireRetentionPair !== false;
  const retentionPresent =
    Boolean(input.env.WORKSPACE_SYNC_RETENTION_DATABASE_URL) ||
    Boolean(input.env.WORKSPACE_SYNC_RETENTION_DIRECT_URL);
  checks.push({
    name: 'retention-database',
    status: !retentionRequired && !retentionPresent ? 'pass' : retention.ok ? 'pass' : 'fail',
    detail: retention.ok ? `${retention.host}:${retention.port}/${retention.databaseName}` : 'rejected',
  });

  const forbidden = FORBIDDEN_ENV_KEYS.filter((key) => String(input.env[key] ?? '').trim().length > 0);
  checks.push({
    name: 'external-service-env',
    status: forbidden.length === 0 ? 'pass' : 'fail',
    detail: forbidden.length === 0 ? 'absent' : 'present',
  });

  const migrateOn =
    isOn(input.env.PRISMA_MIGRATE_DEPLOY) || isOn(input.env.CONFIRM_PRODUCTION_MIGRATE);
  checks.push({
    name: 'migrate-approval',
    status: migrateOn ? 'fail' : 'pass',
    detail: migrateOn ? 'enabled' : 'off',
  });

  const syncOn =
    isOn(input.env.WORKSPACE_SETTINGS_SYNC_ENABLED) ||
    isOn(input.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED);
  checks.push({
    name: 'sync-switch',
    status: syncOn ? 'fail' : 'pass',
    detail: syncOn ? 'enabled' : 'off',
  });

  const blob = Object.values(input.env).join('\n');
  const remote =
    blob.includes(EXCLOAD_PROD_SUPABASE_REF) ||
    blob.includes(EXCLOAD_TEST_SUPABASE_REF) ||
    /supabase/i.test(blob);
  checks.push({
    name: 'remote-database-marker',
    status: remote ? 'fail' : 'pass',
    detail: remote ? 'present' : 'absent',
  });

  const keyOk = encryptionKeyOk(input.env.EXCLOAD_WORKSPACE_SETTINGS_KEY ?? '');
  const sealOk = encryptionKeyOk(input.env.TOSS_BILLING_KEY_ENCRYPTION_KEY ?? '');
  checks.push({
    name: 'workspace-encryption-key',
    status: keyOk ? 'pass' : 'fail',
    detail: keyOk ? '32-byte' : 'missing-or-invalid',
  });
  checks.push({
    name: 'retention-seal-key',
    status: sealOk ? 'pass' : 'fail',
    detail: sealOk ? '32-byte' : 'missing-or-invalid',
  });

  const failedNames = checks.filter((check) => check.status === 'fail').map((check) => check.name);
  return {
    ok: failedNames.length === 0,
    checks,
    failedNames,
    primary,
    retention,
  };
}

/**
 * 이미 안전 검사를 통과한 프로세스 안의 접속 대상만 다시 확인한다.
 * 동기화 스위치는 이 검사에서 보지 않는다. 파일 검사는 evaluateWorkspaceSyncTestDb 가 담당한다.
 *
 * @param {Record<string, string>} env
 * @param {string} expectedDatabase
 */
export function evaluateWorkspaceSyncConnection(env, expectedDatabase) {
  const pair = evaluatePair(env, 'DATABASE_URL', 'DIRECT_URL', expectedDatabase);
  const blob = `${env.DATABASE_URL ?? ''}\n${env.DIRECT_URL ?? ''}`;
  const remote =
    blob.includes(EXCLOAD_PROD_SUPABASE_REF) ||
    blob.includes(EXCLOAD_TEST_SUPABASE_REF) ||
    /supabase/i.test(blob);
  const migrateOn = isOn(env.PRISMA_MIGRATE_DEPLOY) || isOn(env.CONFIRM_PRODUCTION_MIGRATE);
  const forbidden = FORBIDDEN_ENV_KEYS.filter((key) => String(env[key] ?? '').trim().length > 0);
  return {
    ok: pair.ok && !remote && !migrateOn && forbidden.length === 0,
    pair,
    remote,
    migrateOn,
    forbidden,
  };
}

/**
 * @param {ReturnType<typeof evaluateWorkspaceSyncTestDb>} result
 */
export function formatWorkspaceSyncPreflight(result) {
  const lines = [
    `workspace-sync test db preflight: ${result.ok ? 'PASS' : 'FAIL'}`,
    ...result.checks.map((check) => `- ${check.name}: ${check.status} (${check.detail})`),
  ];
  return lines.join('\n');
}

/**
 * @param {string} text
 * @param {string[]} secrets
 */
export function reportContainsSecrets(text, secrets) {
  return secrets.filter((secret) => secret && text.includes(secret));
}
