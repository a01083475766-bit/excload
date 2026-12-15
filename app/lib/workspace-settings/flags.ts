/**
 * 서버와 클라이언트가 각각 켜져야 동기화가 동작한다.
 * 둘 다 미설정이면 기존 localStorage 동작만 유지된다.
 */

export function isWorkspaceSettingsSyncServerEnabled(): boolean {
  return process.env.WORKSPACE_SETTINGS_SYNC_ENABLED === 'true';
}

export function isWorkspaceSettingsSyncClientEnabled(): boolean {
  return process.env.NEXT_PUBLIC_WORKSPACE_SETTINGS_SYNC_ENABLED === 'true';
}
