'use client';

import { useEffect, useState } from 'react';

type Summary = {
  cardRegisterAttempts: number;
  chargeAttempts: number;
  succeededCount: number;
  succeededAmount: number;
  cardRegisterFailed: number;
  initialChargeFailed: number;
  renewalFailed: number;
  canceled: number;
  ipBlocked: number;
  proxyOrServerError: number;
  needsReview: number;
};

type Attempt = {
  id: string;
  email: string;
  attemptType: string;
  plan: string | null;
  amount: number | null;
  orderId: string | null;
  stage: string;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  reconcileCount: number;
  createdAt: string;
  updatedAt: string;
};

const label: Record<string, string> = {
  CARD_REGISTER: '카드 등록',
  INITIAL_CHARGE: '첫 결제',
  RENEWAL: '정기결제',
  MANUAL_RETRY: '수동 재결제',
  PENDING: '처리 중',
  PROCESSING: '처리 중',
  SUCCEEDED: '성공',
  FAILED: '실패',
  CANCELED: '고객 취소',
  NEEDS_REVIEW: '결과 확인 필요',
};

export default function PaymentAttemptsPanel() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (type) params.set('type', type);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/akman/payment-attempts?${params.toString()}`, {
          credentials: 'include',
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '조회 실패');
        if (cancelled) return;
        setSummary(data.summary);
        setAttempts(data.attempts || []);
        setError('');
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : '조회 실패');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status, type, from, to]);

  const box = { border: '1px solid #ddd', padding: '8px 10px', background: '#fafafa', fontSize: 13 };
  return (
    <section style={{ marginBottom: 28 }}>
      <h2 style={{ fontSize: 18, marginBottom: 8 }}>결제 시도</h2>
      <p style={{ color: '#666', fontSize: 13, marginTop: 0 }}>
        카드 등록과 실제 결제 시도는 따로 집계합니다. 이 화면에서 다시 청구하지 않습니다.
      </p>
      {summary && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginBottom: 12 }}>
          {[
            ['카드 등록 시도', summary.cardRegisterAttempts],
            ['결제 시도', summary.chargeAttempts],
            ['결제 성공', `${summary.succeededCount}건 / ${summary.succeededAmount.toLocaleString()}원`],
            ['카드 등록 실패', summary.cardRegisterFailed],
            ['첫 결제 실패', summary.initialChargeFailed],
            ['정기결제 실패', summary.renewalFailed],
            ['고객 취소', summary.canceled],
            ['IP 차단', summary.ipBlocked],
            ['서버·프록시 오류', summary.proxyOrServerError],
            ['결과 확인 필요', summary.needsReview],
          ].map(([name, value]) => (
            <div key={String(name)} style={box}>
              <div style={{ color: '#666' }}>{name}</div>
              <div style={{ fontWeight: 700 }}>{value}</div>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ height: 32 }} />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ height: 32 }} />
        <select value={type} onChange={(e) => setType(e.target.value)} style={{ height: 32 }}>
          <option value="">유형 전체</option>
          <option value="CARD_REGISTER">카드 등록</option>
          <option value="INITIAL_CHARGE">첫 결제</option>
          <option value="RENEWAL">정기결제</option>
          <option value="MANUAL_RETRY">수동 재결제</option>
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ height: 32 }}>
          <option value="">상태 전체</option>
          <option value="SUCCEEDED">성공</option>
          <option value="FAILED">실패</option>
          <option value="CANCELED">고객 취소</option>
          <option value="NEEDS_REVIEW">결과 확인 필요</option>
          <option value="PROCESSING">처리 중</option>
        </select>
      </div>
      {error && <p style={{ color: '#a40000' }}>{error}</p>}
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ background: '#f5f5f5' }}>
            {['일시', '계정', '유형', '상태', '금액', '코드', '내용', '대조'].map((head) => (
              <th key={head} style={{ border: '1px solid #ccc', padding: 8, textAlign: 'left' }}>{head}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {attempts.length === 0 ? (
            <tr>
              <td colSpan={8} style={{ border: '1px solid #ccc', padding: 16, textAlign: 'center', color: '#888' }}>
                결제 시도가 없습니다.
              </td>
            </tr>
          ) : (
            attempts.map((row) => (
              <tr key={row.id}>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{new Date(row.createdAt).toLocaleString('ko-KR')}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{row.email}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{label[row.attemptType] || row.attemptType}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{label[row.status] || row.status}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{row.amount?.toLocaleString() || '-'}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{row.errorCode || '-'}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{row.errorMessage || '-'}</td>
                <td style={{ border: '1px solid #ccc', padding: 8 }}>{row.reconcileCount}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </section>
  );
}
