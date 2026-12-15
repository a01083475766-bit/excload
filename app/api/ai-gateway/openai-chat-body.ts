import { withOpenAiStoreOptOut } from '@/app/lib/ai/openai-store-opt-out';

/** normalize-29 Chat Completions 요청 본문. 모델·메시지 형식은 호출부와 동일하게 유지한다. */
export function buildNormalize29OpenAiBody(
  apiUrl: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  return withOpenAiStoreOptOut(apiUrl, body);
}

/** 커머스 뉴스레터 초안 Chat Completions 요청 본문. */
export function buildNewsletterOpenAiBody(
  apiUrl: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  return withOpenAiStoreOptOut(apiUrl, body);
}
