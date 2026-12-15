/**
 * 1단계 등록정보 동기화 허용 키.
 * 변환 내역, 미리보기, 원본 파일, 체험용 키는 포함하지 않는다.
 */

export const WORKSPACE_SETTINGS_MAX_BYTES = 500 * 1024;

export type WorkspaceSettingKind = 'singleton' | 'format-list' | 'string-map' | 'nested-map';
export type WorkspaceSettingScope = 'colon' | 'underscore';

export type WorkspaceSettingDefinition = {
  kind: WorkspaceSettingKind;
  scope: WorkspaceSettingScope;
  /** 미리보기가 열려 있으면 서버 값으로 로컬 선택 양식·고정입력을 바꾸지 않는다. */
  live: boolean;
};

/**
 * 계정에서 공유하는 등록정보.
 * 현재 선택 양식, 활성 브리지, 고정 입력값, 상품코드 선택 ID,
 * 열별 자동 적용 여부는 기기 localStorage에만 둔다.
 */
export const WORKSPACE_SETTING_DEFINITIONS = {
  recent_excel_formats_v1: { kind: 'format-list', scope: 'colon', live: false },
  macro_format_recent_excel_formats_v1: { kind: 'format-list', scope: 'colon', live: false },
  invoiceFileConvert_recent_excel_formats_v1: { kind: 'format-list', scope: 'colon', live: false },
  logistics_convert_recent_excel_formats_v1: { kind: 'format-list', scope: 'colon', live: false },
  logistics_recent_mapping_formats_v1: { kind: 'format-list', scope: 'underscore', live: false },
  logistics_product_column_code_maps_v1: { kind: 'nested-map', scope: 'underscore', live: false },
  logistics_simple_column_code_maps_v1: { kind: 'nested-map', scope: 'underscore', live: false },
} as const satisfies Record<string, WorkspaceSettingDefinition>;

/** 서버 동기화 허용 목록에서 뺀 기기별 키. 기존 localStorage 값은 지우지 않는다. */
export const DEVICE_LOCAL_SETTING_KEYS = [
  'onc_courier_template_v1',
  'activeCourierBridgeFile',
  'orderConvert_fixed_header_values_v1',
  'macro_format_onc_template_v1',
  'macro_format_fixed_header_values_v1',
  'macro_format_activeBridgeFile',
  'invoiceFileConvert_courier_template_v1',
  'invoiceFileConvert_fixed_header_values_v1',
  'invoiceFileConvert_activeCourierBridgeFile',
  'logistics_convert_onc_courier_template_v1',
  'logistics_convert_fixed_header_values_v1',
  'logistics_activeCourierBridgeFile',
  'logistics_selected_mapping_id_v1',
  'logistics_column_auto_apply_v1',
] as const;

export type WorkspaceSettingKey = keyof typeof WORKSPACE_SETTING_DEFINITIONS;

export const WORKSPACE_SETTING_KEYS = Object.keys(
  WORKSPACE_SETTING_DEFINITIONS,
) as WorkspaceSettingKey[];

const ORDER_PREVIEW_PAGES = ['order-convert', 'order-integration'] as const;
const MACRO_PREVIEW_PAGES = ['macro-format'] as const;
const INVOICE_PREVIEW_PAGES = ['invoice-file-convert'] as const;
const LOGISTICS_PREVIEW_PAGES = ['logistics-convert'] as const;

export function previewPagesForSetting(key: WorkspaceSettingKey): readonly string[] {
  if (key.startsWith('macro_format_')) return MACRO_PREVIEW_PAGES;
  if (key.startsWith('invoiceFileConvert_')) return INVOICE_PREVIEW_PAGES;
  if (key.startsWith('logistics_')) return LOGISTICS_PREVIEW_PAGES;
  return ORDER_PREVIEW_PAGES;
}

export function isWorkspaceSettingKey(value: string): value is WorkspaceSettingKey {
  return Object.prototype.hasOwnProperty.call(WORKSPACE_SETTING_DEFINITIONS, value);
}
