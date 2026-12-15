import { NextResponse } from 'next/server';
import { withOpenAiStoreOptOut } from '@/app/lib/ai/openai-store-opt-out';

const enableAIDebugLog = process.env.AI_DEBUG_LOG === 'true';

/**
 * header-map 핸들러
 * 헤더 매핑: unknownHeaders를 baseHeaders로 매핑
 *
 * 라우트 파일은 HTTP 핸들러만 export 할 수 있으므로, 서버 내부 호출은 이 모듈에서 가져온다.
 */
export async function handleHeaderMap(
  body: { type: 'header-map'; unknownHeaders: string[]; baseHeaders: readonly string[] },
  apiKey: string
): Promise<NextResponse> {
  const { unknownHeaders, baseHeaders } = body;

  if (!Array.isArray(unknownHeaders) || unknownHeaders.length === 0) {
    return NextResponse.json(
      { error: 'unknownHeaders는 비어있지 않은 배열이어야 합니다.' },
      { status: 400 }
    );
  }

  const baseHeaderList = baseHeaders.join(', ');

  const prompt = `다음 택배사 헤더들을 한글 기준헤더로 매핑하세요.

**기준헤더 목록 (${baseHeaders.length}개):**
${baseHeaderList}

**매핑할 헤더:**
${unknownHeaders.join(', ')}

**응답 형식 (JSON):**
{
  "헤더명1": "한글기준헤더1",
  "헤더명2": "한글기준헤더2",
  ...
}

**규칙:**
1. 각 헤더를 가장 적합한 한글 기준헤더로 매핑하세요.
2. 매핑이 불가능한 헤더는 제외하세요.
3. JSON 형식으로만 응답하세요.
4. 기준헤더는 정확히 일치해야 합니다.`;

  const apiUrl = process.env.AI_API_URL || 'https://api.openai.com/v1/chat/completions';
  const model = process.env.AI_MODEL || 'gpt-4o-mini';

  try {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(
        withOpenAiStoreOptOut(apiUrl, {
          model,
          messages: [
            {
              role: 'system',
              content: `당신은 주문/물류 템플릿 헤더를 시스템 기준헤더(BASE_HEADERS)로 매핑하는 전문가입니다.

입력은 "매핑 실패한 원본 헤더(unknownHeaders)" 입니다.
목표는 각 원본 헤더를 BASE_HEADERS 중 가장 적합한 하나로 매핑하는 것입니다.

[절대 규칙]
1) BASE_HEADERS 목록에 있는 값만 반환한다. 새 헤더 생성 금지.
2) 응답은 JSON 객체만 반환한다. 설명/주석/코드블록 금지.
3) 헤더 의미가 불명확하면 억지로 매핑하지 말고 해당 키를 결과에서 제외한다.
4) 동일한 원본 헤더는 항상 동일한 기준헤더로 매핑한다.
5) 라벨 의미 우선, 문자열 유사도는 보조로만 사용한다.

[의미 분리 규칙 - 매우 중요]
- 결제구분(신용카드/가상계좌/포인트 등) ≠ 운임구분(선불/착불).
- 주문배송비(주문서 표시 배송비) ≠ 운임(실제 계약 운임).
- 주문번호 ≠ 주문ID ≠ 상품주문번호/제휴주문번호.
- 택배사(이름) ≠ 택배사코드(숫자/코드).
- 배송메시지(고객 요청) ≠ 출고지시사항(창고/피킹 지시).

[우선 매핑 힌트]
- 수취인/받는분/수령인/고객명 -> 받는사람
- 연락처/휴대폰/핸드폰/전화번호 -> 받는사람전화1 (특별한 구분 없으면 전화1 우선)
- 배송지/수령지/주소 -> 받는사람주소1
- 우편번호/ZIP/postcode -> 받는사람우편번호
- 송장번호/운송장/tracking -> 운송장번호
- 배송업체/배송사/택배회사 -> 택배사
- 배송사코드/carrier code -> 택배사코드
- 주문금액/총액/실결제 -> 결제금액
- 배송비 -> 주문배송비
- 배송비구분 -> 주문배송비구분
- 선불/착불/지불조건 -> 운임구분
- 앱표식/플랫폼 표식은 배송메시지로 보내지 말고 가능한 관련 식별자/판매처를 우선 판단

[주소/전화 보수 규칙]
- 주소2, 전화2는 원본 헤더에 2/상세/보조 의미가 명확할 때만 매핑한다.
- 불명확한 단일 "주소", "전화번호"는 주소1/전화1에 매핑한다.

[반환 형식 예시]
{
  "원본헤더A": "기준헤더A",
  "원본헤더B": "기준헤더B"
}`,
            },
            {
              role: 'user',
              content: prompt,
            },
          ],
          temperature: 0.2,
          response_format: { type: 'json_object' },
        }),
      ),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[AI Gateway] header-map API error:', {
        status: response.status,
        bodyBytes: errorText.length,
      });
      return NextResponse.json(
        { error: '헤더 매핑에 실패했습니다.' },
        { status: 500 }
      );
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content || '{}';

    let mappingResult: Record<string, string>;
    try {
      mappingResult = JSON.parse(content);
      if (enableAIDebugLog) {
        console.log('[AI Gateway] header-map parsed', {
          mappedCount: Object.keys(mappingResult).length,
        });
      }
    } catch (parseError) {
      console.error('[AI Gateway] header-map JSON 파싱 실패:', parseError);
      return NextResponse.json(
        { error: '헤더 매핑 결과를 처리할 수 없습니다.' },
        { status: 500 }
      );
    }

    const validMapping: Record<string, string> = {};
    const invalidHeaders: Array<{ header: string; baseHeader: string; reason: string }> = [];

    for (const [header, baseHeader] of Object.entries(mappingResult)) {
      if (typeof baseHeader !== 'string') {
        invalidHeaders.push({ header, baseHeader: String(baseHeader), reason: 'not_string' });
        continue;
      }

      if (!baseHeaders.includes(baseHeader as string)) {
        invalidHeaders.push({ header, baseHeader, reason: 'not_in_baseHeaders' });
        continue;
      }

      validMapping[header] = baseHeader;
    }

    if (enableAIDebugLog) {
      console.log('[AI Gateway] header-map validation summary:', {
        totalMappings: Object.keys(mappingResult).length,
        validMappings: Object.keys(validMapping).length,
        invalidMappings: invalidHeaders.length,
      });
    }

    return NextResponse.json(validMapping);
  } catch (error) {
    console.error('[AI Gateway] header-map error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '헤더 매핑 처리 중 오류가 발생했습니다.' },
      { status: 500 }
    );
  }
}
