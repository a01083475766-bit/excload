/**
 * 서버와 클라이언트가 각각 켜져야 주문 작업공간 동기화가 동작한다.
 * 등록정보 동기화 스위치와 별개이며, 둘 다 미설정이면 기존 로컬 주문변환만 유지된다.
 */

export function isOrderWorkspaceSyncServerEnabled(): boolean {
  return process.env.ORDER_WORKSPACE_SYNC_ENABLED === 'true';
}

export function isOrderWorkspaceSyncClientEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ORDER_WORKSPACE_SYNC_ENABLED === 'true';
}

/** 공통 다운로드는 주문 동기화가 켜진 뒤에만 동작한다. 기본값은 꺼짐이다. */
export function isOrderExportServerEnabled(): boolean {
  return isOrderWorkspaceSyncServerEnabled() && process.env.ORDER_EXPORT_ENABLED === 'true';
}

export function isOrderExportClientEnabled(): boolean {
  return isOrderWorkspaceSyncClientEnabled() && process.env.NEXT_PUBLIC_ORDER_EXPORT_ENABLED === 'true';
}
