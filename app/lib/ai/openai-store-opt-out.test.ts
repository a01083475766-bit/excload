import { afterEach, describe, expect, it, vi } from 'vitest';
import { isOpenAiApiHost, withOpenAiStoreOptOut } from '@/app/lib/ai/openai-store-opt-out';

describe('withOpenAiStoreOptOut', () => {
  it('OpenAI 호스트에만 store:false를 붙이고 다른 제공업체 URL에는 붙이지 않는다', () => {
    expect(
      withOpenAiStoreOptOut('https://api.openai.com/v1/chat/completions', { model: 'gpt-4o-mini' }),
    ).toEqual({ model: 'gpt-4o-mini', store: false });
    expect(withOpenAiStoreOptOut('https://example.com/v1/chat/completions', { model: 'x' })).toEqual({
      model: 'x',
    });
    expect(isOpenAiApiHost('https://api.openai.com/v1/responses')).toBe(true);
    expect(isOpenAiApiHost('https://llm.example.net/v1')).toBe(false);
  });
});

describe('OpenAI request bodies include store:false', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('header-map Chat Completions 요청에 store:false를 넣는다', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"원본":"받는사람"}' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { handleHeaderMap } = await import('@/app/lib/ai-gateway/handle-header-map');
    await handleHeaderMap(
      { type: 'header-map', unknownHeaders: ['원본'], baseHeaders: ['받는사람'] },
      'test-key',
    );

    expect(fetchMock).toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).store).toBe(false);
  });

  it('Responses API(openai-client) 요청에 store:false를 넣는다', async () => {
    process.env.OPENAI_API_KEY = 'test-key';
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ output_text: '{}' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { callOpenAI } = await import('@/app/lib/ai/openai-client');
    await callOpenAI('헤더만 매핑');

    expect(fetchMock).toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).store).toBe(false);
  });

  it('normalize-29용 Chat Completions 본문 빌더가 store:false를 넣는다', async () => {
    const { buildNormalize29OpenAiBody } = await import('@/app/api/ai-gateway/openai-chat-body');
    const body = buildNormalize29OpenAiBody('https://api.openai.com/v1/chat/completions', {
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: '수취인 홍길동' },
      ],
      temperature: 0,
      max_tokens: 100,
      response_format: { type: 'json_object' },
    });
    expect(body.store).toBe(false);
    expect((body.messages as { content: string }[])[1]?.content).toBe('수취인 홍길동');
  });

  it('newsletter-draft용 Chat Completions 본문 빌더가 store:false를 넣는다', async () => {
    const { buildNewsletterOpenAiBody } = await import('@/app/api/ai-gateway/openai-chat-body');
    const body = buildNewsletterOpenAiBody('https://api.openai.com/v1/chat/completions', {
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'keywords' },
      ],
      temperature: 0.7,
      max_tokens: 1800,
      response_format: { type: 'json_object' },
    });
    expect(body.store).toBe(false);
  });
});
