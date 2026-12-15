/**
 * OpenAI Chat Completions / Responses의 store 옵션.
 * OpenAI 호스트에만 store:false를 붙인다.
 * AI_API_URL이 다른 제공업체를 가리키면 알 수 없는 필드로 거부될 수 있어 생략한다.
 */
export function withOpenAiStoreOptOut(
  apiUrl: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  try {
    const host = new URL(apiUrl).hostname.toLowerCase();
    if (host === 'api.openai.com' || host.endsWith('.openai.com')) {
      return { ...body, store: false };
    }
  } catch {
    // URL 파싱 실패 시 store를 강제하지 않는다.
  }
  return body;
}

export function isOpenAiApiHost(apiUrl: string): boolean {
  try {
    const host = new URL(apiUrl).hostname.toLowerCase();
    return host === 'api.openai.com' || host.endsWith('.openai.com');
  } catch {
    return false;
  }
}
