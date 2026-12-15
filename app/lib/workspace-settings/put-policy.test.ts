import { describe, expect, it } from 'vitest';
import { evaluateWorkspaceDelete, evaluateWorkspacePut } from '@/app/lib/workspace-settings/put-policy';

const row = {
  revision: 2,
  lastRequestId: 'req-new',
  deletedAt: null,
  payloadHash: 'hash-b',
};

describe('evaluateWorkspacePut', () => {
  it('같은 요청 ID와 같은 본문은 다시 쓰지 않는다', () => {
    expect(
      evaluateWorkspacePut(row, { revision: 1, requestId: 'req-new', payloadHash: 'hash-b' }),
    ).toEqual({ type: 'replay' });
  });

  it('같은 요청 ID에 다른 본문이 오면 거절한다', () => {
    expect(
      evaluateWorkspacePut(row, { revision: 1, requestId: 'req-new', payloadHash: 'other' }),
    ).toEqual({ type: 'reject-replay-mismatch' });
  });

  it('이전 버전 재전송은 거절한다', () => {
    expect(
      evaluateWorkspacePut(row, { revision: 1, requestId: 'req-old', payloadHash: 'hash-a' }),
    ).toEqual({ type: 'reject-stale' });
  });

  it('현재 버전과 같은 내용이면 갱신하지 않는다', () => {
    expect(
      evaluateWorkspacePut(row, { revision: 2, requestId: 'req-same', payloadHash: 'hash-b' }),
    ).toEqual({ type: 'unchanged' });
  });

  it('현재 버전의 새 내용만 다음 버전으로 저장한다', () => {
    expect(
      evaluateWorkspacePut(row, { revision: 2, requestId: 'req-next', payloadHash: 'hash-c' }),
    ).toEqual({ type: 'apply', nextRevision: 3, restore: false });
  });
});

describe('evaluateWorkspaceDelete', () => {
  it('삭제된 행을 더 낮은 버전으로 다시 만들지 않는다', () => {
    expect(
      evaluateWorkspaceDelete(
        { ...row, deletedAt: '2026-12-01T00:00:00.000Z', revision: 4 },
        { revision: 2, requestId: 'again' },
      ),
    ).toEqual({ type: 'reject-stale' });
  });
});
