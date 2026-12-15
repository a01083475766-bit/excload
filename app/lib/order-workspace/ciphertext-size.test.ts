import { describe, expect, it } from 'vitest';
import { BASE_HEADERS_ARRAY } from '@/app/pipeline/order/order-pipeline';
import { canonicalJson } from '@/app/lib/workspace-settings/canonical';
import { encryptOrderPayload } from '@/app/lib/order-workspace/crypto';

function packedBytes(value: unknown): number {
  const packed = encryptOrderPayload(canonicalJson(value), 'order-row:size-user:size-ws:size-row');
  return Buffer.byteLength(packed.ciphertext) + Buffer.byteLength(packed.iv) + Buffer.byteLength(packed.authTag);
}

describe('order ciphertext size', () => {
  it('같은 주문이라도 빈 기본 헤더를 모두 넣으면 암호문이 커진다', () => {
    process.env.EXCLOAD_ORDER_WORKSPACE_KEY = Buffer.alloc(32, 9).toString('base64');
    const sparse = {
      받는사람: '김하나',
      받는사람주소1: '서울시 강남구 테헤란로 1',
      상품명: '사과',
      수량: '1',
      배송메시지: '문앞',
    };
    const full: Record<string, string> = {};
    for (const header of BASE_HEADERS_ARRAY) full[header] = '';
    Object.assign(full, sparse);
    const withCustom = {
      standardRow: sparse,
      customColumns: [{ sourceKey: 'file\u001f메모', header: '메모', value: '부재시 경비실' }],
    };
    const oneRow = ['김하나', '서울시 강남구 테헤란로 1', '사과', '1', '문앞', '고정발송'];
    const snapshotOf = (count: number) => ({
      headers: ['받는분성명', '받는분주소(전체)', '품목명', '수량', '배송메시지1', '보내는분성명'],
      rows: Array.from({ length: count }, () => oneRow),
    });
    const sizes = {
      headerCount: BASE_HEADERS_ARRAY.length,
      sparsePlain: Buffer.byteLength(canonicalJson(sparse)),
      fullPlain: Buffer.byteLength(canonicalJson(full)),
      sparsePacked: packedBytes(sparse),
      fullPacked: packedBytes(full),
      customPacked: packedBytes(withCustom),
      snapshot1: packedBytes(snapshotOf(1)),
      snapshot100: packedBytes(snapshotOf(100)),
      snapshot1000: packedBytes(snapshotOf(1000)),
      snapshot2500: packedBytes(snapshotOf(2500)),
    };
    console.log(`ciphertext-sizes ${JSON.stringify(sizes)}`);
    expect(sizes.sparsePacked).toBeLessThan(800);
    expect(sizes.fullPacked).toBeGreaterThan(sizes.sparsePacked);
    expect(sizes.fullPlain).toBeGreaterThan(1500);
  });
});
