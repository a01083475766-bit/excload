'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  CLOSED_REFUND_STATUSES,
  buildRefundConfirmation,
  describeRefundFailure,
  formatWon,
  hasRecordedUsage,
  parseWonInput,
  planLabel,
  providerLabel,
  refundStatusLabel,
  validatePartialAmount,
} from '@/app/lib/toss/refund-admin-view';

type RefundStatus =
  | 'REQUESTED'
  | 'APPROVED'
  | 'PROCESSING'
  | 'PARTIAL_REFUNDED'
  | 'COMPLETED'
  | 'FAILED'
  | 'NEEDS_REVIEW'
  | 'REJECTED';

interface RefundSummary {
  requested: number;
  processing: number;
  completed: number;
  partial: number;
  failed: number;
  rejected: number;
  linkedPaymentAmount: number;
  completedRefundAmount: number;
  todayCompletedRefundAmount: number;
}

interface UsageReview {
  paidAt: string;
  requestedAt: string;
  elapsedDays: number;
  consumedPoints: number;
  textConvertCount: number;
  downloadCount: number;
  otherUsageCount: number;
  orderSyncBatches: number;
  shipmentUploads: number;
  courierDownloads: number;
  notCollected: string[];
}

interface RefundRow {
  id: string;
  userId: string;
  status: RefundStatus;
  settlement: string | null;
  reason: string | null;
  customerReason: string | null;
  reviewedBy: string | null;
  createdAt: string;
  processedAt: string | null;
  member: {
    email: string;
    name: string | null;
    plan: string;
    points: number;
    createdAt: string;
    subscriptionStatus: string | null;
    nextBillingDate: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  payment: {
    amount: number;
    plan: string;
    provider: string;
    paidAt: string;
    refundedAmount: number;
    remainingAmount: number;
    controlsCurrentAccess: boolean;
  } | null;
  attempt: {
    status: string;
    cancelAmount: number;
    balanceAmount: number | null;
    errorCode: string | null;
    errorMessage: string | null;
    hasTransactionKey: boolean;
    completedAt: string | null;
  } | null;
  usageHold: { beforePoints: number; heldPoints: number; currentPoints: number; restorePoints: number } | null;
  usageReview: UsageReview | null;
}

type StatusGroup = 'all' | 'requested' | 'processing' | 'completed' | 'partial' | 'failed' | 'rejected';
type ActionMode = 'full' | 'partial' | 'reject';

const STATUS_GROUP: Record<Exclude<StatusGroup, 'all'>, RefundStatus[]> = {
  requested: ['REQUESTED', 'APPROVED'],
  processing: ['PROCESSING'],
  completed: ['COMPLETED'],
  partial: ['PARTIAL_REFUNDED'],
  failed: ['FAILED', 'NEEDS_REVIEW'],
  rejected: ['REJECTED'],
};

function seoulDate(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

function seoulDateTime(iso: string | null): string {
  if (!iso) return '-';
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

function elapsedLabel(paidAt: string, requestedAt: string): string {
  const ms = new Date(requestedAt).getTime() - new Date(paidAt).getTime();
  if (ms < 0) return '-';
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  return days > 0 ? `${days}일 ${hours}시간` : `${hours}시간`;
}

export default function AkmanRefundsPage() {
  const router = useRouter();
  const [rows, setRows] = useState<RefundRow[]>([]);
  const [summary, setSummary] = useState<RefundSummary | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [emailQuery, setEmailQuery] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  const [planFilter, setPlanFilter] = useState<'ALL' | 'PRO' | 'YEARLY'>('ALL');
  const [providerFilter, setProviderFilter] = useState<'ALL' | 'TOSS' | 'STRIPE'>('ALL');
  const [statusGroup, setStatusGroup] = useState<StatusGroup>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortMode, setSortMode] = useState<'open-oldest' | 'latest'>('open-oldest');
  const [actionMode, setActionMode] = useState<ActionMode>('full');
  const [partialAmount, setPartialAmount] = useState('');
  const [access, setAccess] = useState<'end' | 'continue'>('end');
  const [renewal, setRenewal] = useState<'stop' | 'keep'>('stop');
  const [consent, setConsent] = useState(false);
  const [decisionNote, setDecisionNote] = useState('');
  const [adminNote, setAdminNote] = useState('');
  const [partialReason, setPartialReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadRows = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/akman/refund-requests', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || '환불 신청 목록을 불러오지 못했습니다.');
      setRows(data.requests || []);
      setSummary(data.summary || null);
      setFetchedAt(data.fetchedAt || new Date().toISOString());
    } catch (e) {
      setRows([]);
      setError(e instanceof Error ? e.message : '환불 신청 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRows();
  }, []);

  const filtered = useMemo(() => {
    const email = emailQuery.trim().toLowerCase();
    const name = nameQuery.trim().toLowerCase();
    const next = rows.filter((row) => {
      if (statusGroup !== 'all' && !STATUS_GROUP[statusGroup].includes(row.status)) return false;
      if (email && !(row.member?.email || '').toLowerCase().includes(email)) return false;
      if (name && !(row.member?.name || '').toLowerCase().includes(name)) return false;
      if (planFilter !== 'ALL' && row.payment?.plan !== planFilter) return false;
      if (providerFilter !== 'ALL' && row.payment?.provider !== providerFilter) return false;
      const day = seoulDate(row.createdAt);
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;
      return true;
    });
    next.sort((a, b) => {
      if (sortMode === 'latest') return b.createdAt.localeCompare(a.createdAt);
      const rank = (status: RefundStatus) => (status === 'REQUESTED' || status === 'APPROVED' ? 0 : status === 'FAILED' || status === 'NEEDS_REVIEW' ? 1 : status === 'PROCESSING' ? 2 : 3);
      return rank(a.status) - rank(b.status) || a.createdAt.localeCompare(b.createdAt);
    });
    return next;
  }, [rows, emailQuery, nameQuery, planFilter, providerFilter, statusGroup, dateFrom, dateTo, sortMode]);

  useEffect(() => {
    if (filtered.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !filtered.some((row) => row.id === selectedId)) setSelectedId(filtered[0].id);
  }, [filtered, selectedId]);

  const selected = rows.find((row) => row.id === selectedId) || null;
  const closed = selected ? CLOSED_REFUND_STATUSES.has(selected.status) : false;
  const failure = selected
    ? describeRefundFailure({ status: selected.status, settlement: selected.settlement, attempt: selected.attempt })
    : null;
  const parsedPartial = parseWonInput(partialAmount);
  const partialCheck = selected?.payment && parsedPartial.ok
    ? validatePartialAmount(parsedPartial.amount, selected.payment.remainingAmount)
    : null;
  const actionAmount = selected?.payment
    ? actionMode === 'full'
      ? selected.payment.remainingAmount
      : actionMode === 'partial' && parsedPartial.ok
        ? parsedPartial.amount
        : 0
    : 0;
  const confirmation = selected?.payment && selected.member
    ? buildRefundConfirmation({
        action: actionMode,
        name: selected.member.name || '닉네임 없음',
        email: selected.member.email,
        planLabel: planLabel(selected.payment.plan),
        originalAmount: selected.payment.amount,
        refundedAmount: selected.payment.refundedAmount,
        amount: actionAmount,
        endAccess: actionMode !== 'reject' && (actionMode === 'full' || access === 'end'),
        stopRenewal: actionMode === 'full' || access === 'end' || renewal !== 'keep',
        heldPoints: selected.usageHold?.heldPoints ?? 0,
      })
    : null;

  const openConfirm = () => {
    if (!selected?.payment) return;
    setFormError(null);
    if (actionMode === 'partial') {
      if (!parsedPartial.ok) {
        setFormError(parsedPartial.error);
        return;
      }
      const checked = validatePartialAmount(parsedPartial.amount, selected.payment.remainingAmount);
      if (!checked.ok) {
        setFormError(checked.error);
        return;
      }
      if (access === 'continue' && renewal === 'keep' && !consent) {
        setFormError('정기결제를 유지하려면 고객 동의를 확인해 주세요.');
        return;
      }
      if (access === 'continue' && renewal === 'keep' && selected.member?.cancelAtPeriodEnd) {
        setFormError('고객이 구독 취소를 신청한 상태에서는 자동결제를 다시 켜지 않습니다.');
        return;
      }
    }
    if (actionMode === 'full' && selected.payment.remainingAmount < 1) {
      setFormError('카드 취소 가능 잔액이 없습니다.');
      return;
    }
    if (actionMode === 'reject' && decisionNote.trim().length < 2) {
      setFormError('고객에게 전달할 거절 사유를 입력해 주세요.');
      return;
    }
    setConfirming(true);
  };

  const executeConfirmed = async () => {
    if (!selected || submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await fetch('/api/akman/refund-requests', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          id: selected.id,
          action: actionMode,
          amount: actionMode === 'partial' && parsedPartial.ok ? parsedPartial.amount : undefined,
          access: actionMode === 'partial' ? access : 'end',
          renewal: actionMode === 'partial' && access === 'continue' ? renewal : 'stop',
          customerConsent: consent,
          decisionNote,
          adminNote,
          partialReason: actionMode === 'partial' ? partialReason : '',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || '환불 처리에 실패했습니다.');
      setConfirming(false);
      setPartialAmount('');
      setDecisionNote('');
      setAdminNote('');
      setPartialReason('');
      await loadRows();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : '환불 처리에 실패했습니다.');
      setConfirming(false);
      await loadRows();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="refund-admin">
      <style>{`
        .refund-admin { width: min(1680px, calc(100% - 32px)); margin: 0 auto; padding: 20px 0 40px; color: #18181b; font-family: system-ui, sans-serif; }
        .refund-admin h1 { margin: 0; font-size: 22px; }
        .refund-top, .refund-filters, .refund-summary, .refund-amounts { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
        .refund-top { justify-content: space-between; margin-bottom: 8px; }
        .refund-summary, .refund-amounts, .refund-filters { margin-top: 12px; }
        .refund-card, .refund-select, .refund-input, .refund-admin button { border: 1px solid #d0d5dd; background: #fff; border-radius: 6px; }
        .refund-card { min-width: 132px; padding: 8px 10px; text-align: left; cursor: pointer; }
        .refund-card strong, .refund-amount strong { display: block; font-size: 18px; margin-top: 2px; }
        .refund-card small, .refund-muted { color: #667085; font-size: 12px; }
        .refund-card.active { border-color: #2563eb; background: #eff6ff; }
        .refund-amount { min-width: 180px; padding: 8px 10px; border: 1px solid #eaecf0; border-radius: 6px; background: #fff; }
        .refund-input, .refund-select { height: 32px; padding: 0 8px; font-size: 13px; }
        .refund-workspace { display: grid; grid-template-columns: minmax(320px, 35%) minmax(0, 1fr); gap: 16px; margin-top: 16px; align-items: start; }
        .refund-list, .refund-detail { border: 1px solid #eaecf0; border-radius: 8px; background: #fff; }
        .refund-list { max-height: calc(100vh - 280px); overflow: auto; }
        .refund-item { width: 100%; border: 0; border-bottom: 1px solid #f2f4f7; border-left: 3px solid transparent; background: #fff; text-align: left; padding: 10px 12px; cursor: pointer; }
        .refund-item.selected { background: #eff6ff; border-left-color: #2563eb; }
        .refund-item p { margin: 2px 0; overflow-wrap: anywhere; }
        .refund-detail { padding: 16px; }
        .refund-section { padding: 12px 0; border-top: 1px solid #f2f4f7; }
        .refund-section h2 { margin: 0 0 8px; font-size: 15px; }
        .refund-grid { display: grid; grid-template-columns: 140px minmax(0, 1fr); gap: 6px 10px; font-size: 14px; }
        .refund-money { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
        .refund-money div { border: 1px solid #eaecf0; border-radius: 6px; padding: 8px; }
        .refund-money strong { display: block; margin-top: 4px; font-size: 20px; }
        .refund-reason { white-space: pre-wrap; overflow-wrap: anywhere; background: #f8fafc; border-radius: 6px; padding: 10px; font-size: 14px; }
        .refund-actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .refund-admin button { height: 32px; padding: 0 10px; font-size: 13px; cursor: pointer; }
        .refund-primary { background: #1d4ed8 !important; color: #fff; border-color: #1d4ed8 !important; }
        .refund-danger { background: #b42318 !important; color: #fff; border-color: #b42318 !important; }
        .refund-status { display: inline-block; border-radius: 999px; padding: 2px 8px; font-size: 12px; font-weight: 700; }
        .status-REQUESTED, .status-APPROVED { background: #fffbeb; color: #b45309; }
        .status-PROCESSING { background: #eff6ff; color: #1d4ed8; }
        .status-COMPLETED { background: #ecfdf5; color: #047857; }
        .status-PARTIAL_REFUNDED { background: #f0fdfa; color: #0f766e; }
        .status-FAILED { background: #fef3f2; color: #b42318; }
        .status-NEEDS_REVIEW { background: #fff7ed; color: #b54708; }
        .status-REJECTED { background: #f2f4f7; color: #475467; }
        .refund-modal { position: fixed; inset: 0; background: rgba(24,24,27,.45); display: flex; align-items: center; justify-content: center; padding: 20px; z-index: 50; }
        .refund-dialog { width: min(560px, 100%); background: #fff; border-radius: 8px; padding: 16px; }
        .refund-dialog li { margin: 4px 0; }
        @media (max-width: 1100px) { .refund-workspace { grid-template-columns: 1fr; } .refund-list { max-height: 420px; } .refund-money { grid-template-columns: 1fr; } }
      `}</style>

      <div className="refund-top">
        <div>
          <h1>환불 관리</h1>
          <p className="refund-muted">고객의 환불 신청을 검토하고 결제 취소 및 환불 결과를 관리합니다.</p>
        </div>
        <div className="refund-actions">
          <button type="button" onClick={() => router.push('/akman')}>관리자 대시보드로 돌아가기</button>
          <button type="button" onClick={() => void loadRows()}>새로고침</button>
        </div>
      </div>
      <p className="refund-muted">마지막 조회 {seoulDateTime(fetchedAt)}</p>

      {summary && (
        <>
          <div className="refund-summary">
            {([
              ['requested', '접수 대기', summary.requested],
              ['processing', '환불 처리 중', summary.processing],
              ['completed', '전액 환불 완료', summary.completed],
              ['partial', '부분 환불 완료', summary.partial],
              ['failed', '환불 실패 및 결과 확인 필요', summary.failed],
              ['rejected', '환불 거절', summary.rejected],
            ] as const).map(([key, label, count]) => (
              <button key={key} type="button" className={`refund-card${statusGroup === key ? ' active' : ''}`} onClick={() => setStatusGroup(key)}>
                <small>{label}</small>
                <strong>{count.toLocaleString('ko-KR')}</strong>
              </button>
            ))}
            <button type="button" className={`refund-card${statusGroup === 'all' ? ' active' : ''}`} onClick={() => setStatusGroup('all')}>
              <small>전체 신청</small>
              <strong>{(summary.requested + summary.processing + summary.completed + summary.partial + summary.failed + summary.rejected).toLocaleString('ko-KR')}</strong>
            </button>
          </div>
          <div className="refund-amounts">
            <div className="refund-amount"><small>환불 신청에 연결된 결제금액</small><strong>{formatWon(summary.linkedPaymentAmount)}</strong></div>
            <div className="refund-amount"><small>실제 완료된 환불금액</small><strong>{formatWon(summary.completedRefundAmount)}</strong></div>
            <div className="refund-amount"><small>오늘 완료된 환불금액</small><strong>{formatWon(summary.todayCompletedRefundAmount)}</strong></div>
          </div>
        </>
      )}

      <div className="refund-filters">
        <input className="refund-input" value={emailQuery} onChange={(event) => setEmailQuery(event.target.value)} placeholder="회원 이메일" aria-label="회원 이메일 검색" />
        <input className="refund-input" value={nameQuery} onChange={(event) => setNameQuery(event.target.value)} placeholder="회원 닉네임" aria-label="회원 닉네임 검색" />
        <select className="refund-select" value={planFilter} onChange={(event) => setPlanFilter(event.target.value as typeof planFilter)} aria-label="상품 필터">
          <option value="ALL">월간·연간 전체</option>
          <option value="PRO">월간 PRO</option>
          <option value="YEARLY">연간</option>
        </select>
        <select className="refund-select" value={providerFilter} onChange={(event) => setProviderFilter(event.target.value as typeof providerFilter)} aria-label="결제 제공자 필터">
          <option value="ALL">결제사 전체</option>
          <option value="TOSS">토스페이먼츠</option>
          <option value="STRIPE">Stripe</option>
        </select>
        <input className="refund-input" type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} aria-label="신청 시작일" />
        <input className="refund-input" type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} aria-label="신청 종료일" />
        <select className="refund-select" value={sortMode} onChange={(event) => setSortMode(event.target.value as typeof sortMode)} aria-label="정렬">
          <option value="open-oldest">오래된 미처리 신청순</option>
          <option value="latest">최신 신청순</option>
        </select>
      </div>

      {loading && <p>불러오는 중…</p>}
      {error && <p style={{ color: '#b42318' }}>{error}</p>}

      <div className="refund-workspace">
        <div className="refund-list">
          {!loading && filtered.length === 0 && <p style={{ padding: 12 }}>조건에 맞는 환불 신청이 없습니다.</p>}
          {filtered.map((row) => {
            const recorded = row.usageReview ? hasRecordedUsage(row.usageReview) : false;
            return (
              <button key={row.id} type="button" className={`refund-item${row.id === selectedId ? ' selected' : ''}`} onClick={() => setSelectedId(row.id)}>
                <p><strong>{row.member?.name || '닉네임 없음'}</strong> <span className={`refund-status status-${row.status}`}>{refundStatusLabel(row.status)}</span></p>
                <p>{row.member?.email}</p>
                <p className="refund-muted">{seoulDateTime(row.createdAt)} · {planLabel(row.payment?.plan)} · {formatWon(row.payment?.amount || 0)}</p>
                <p className="refund-muted">취소 가능 잔액 {formatWon(row.payment?.remainingAmount || 0)} · {recorded ? '기록된 이용 있음' : '기록된 이용 이력 없음'}{row.member?.cancelAtPeriodEnd ? ' · 구독 종료 예정' : ''}</p>
              </button>
            );
          })}
        </div>

        <div className="refund-detail">
          {!selected && <p>왼쪽에서 환불 신청을 선택해 주세요.</p>}
          {selected && (
            <>
              <section className="refund-section" style={{ borderTop: 0 }}>
                <h2>회원 정보</h2>
                <div className="refund-grid">
                  <span>닉네임</span><strong>{selected.member?.name || '닉네임 없음'}</strong>
                  <span>이메일</span><span>{selected.member?.email || '-'}</span>
                  <span>현재 플랜</span><span>{planLabel(selected.member?.plan)}</span>
                  <span>구독 상태</span><span>{selected.member?.cancelAtPeriodEnd ? '구독 종료 예정' : selected.member?.plan === 'FREE' ? '무료' : '유료 이용 중'}</span>
                  <span>가입일</span><span>{seoulDateTime(selected.member?.createdAt || null)}</span>
                  <span>유료 이용 종료일</span><span>{seoulDateTime(selected.member?.nextBillingDate || null)}</span>
                  <span>구독 취소</span><span>{selected.member?.cancelAtPeriodEnd ? '신청됨' : '없음'}</span>
                </div>
                <p style={{ marginTop: 8 }}><a href={`/akman/users/${selected.userId}`}>회원 상세 관리 페이지</a></p>
                <details>
                  <summary>내부 사용자 ID</summary>
                  <p className="refund-muted">{selected.userId}</p>
                </details>
              </section>

              <section className="refund-section">
                <h2>결제 정보</h2>
                <div className="refund-grid">
                  <span>결제 제공자</span><span>{providerLabel(selected.payment?.provider)}</span>
                  <span>결제 상품</span><span>{planLabel(selected.payment?.plan)}</span>
                  <span>최초 결제일</span><span>{seoulDateTime(selected.payment?.paidAt || null)}</span>
                  <span>환불 신청일</span><span>{seoulDateTime(selected.createdAt)}</span>
                  <span>결제 이후 경과</span><span>{selected.payment ? elapsedLabel(selected.payment.paidAt, selected.createdAt) : '-'}</span>
                </div>
                <div className="refund-money">
                  <div><span>최초 결제금액</span><strong>{formatWon(selected.payment?.amount || 0)}</strong></div>
                  <div><span>누적 환불금액</span><strong>{formatWon(selected.payment?.refundedAmount || 0)}</strong></div>
                  <div><span>카드 취소 가능 잔액</span><strong>{formatWon(selected.payment?.remainingAmount || 0)}</strong></div>
                </div>
                <p className="refund-muted">카드 취소 가능 잔액은 고객에게 지급할 확정 환불금액이 아닙니다.</p>
              </section>

              <section className="refund-section">
                <h2>이용 내역</h2>
                <p className="refund-muted">최초 결제 이후부터 환불 신청 시점까지 기록입니다.</p>
                {selected.usageReview && hasRecordedUsage(selected.usageReview) ? (
                  <div className="refund-grid">
                    <span>사용량 차감 합계</span><strong>{selected.usageReview.consumedPoints.toLocaleString('ko-KR')}</strong>
                    <span>텍스트 변환</span><span>{selected.usageReview.textConvertCount.toLocaleString('ko-KR')}회</span>
                    <span>다운로드</span><span>{selected.usageReview.downloadCount.toLocaleString('ko-KR')}회</span>
                    <span>기타 차감</span><span>{selected.usageReview.otherUsageCount.toLocaleString('ko-KR')}회</span>
                    <span>주문연동 조회</span><span>{selected.usageReview.orderSyncBatches.toLocaleString('ko-KR')}건</span>
                    <span>송장 업로드</span><span>{selected.usageReview.shipmentUploads.toLocaleString('ko-KR')}건</span>
                    <span>택배 다운로드</span><span>{selected.usageReview.courierDownloads.toLocaleString('ko-KR')}건</span>
                  </div>
                ) : (
                  <p><strong>기록된 이용 이력 없음</strong></p>
                )}
                <p className="refund-muted">사용량을 차감하지 않는 미리보기 등 일부 기능은 기록되지 않을 수 있습니다. 이 화면은 전액 환불을 자동으로 확정하지 않습니다.</p>
              </section>

              <section className="refund-section">
                <h2>사용량 보류</h2>
                <div className="refund-grid">
                  <span>신청 전 잔여</span><span>{(selected.usageHold?.beforePoints ?? 0).toLocaleString('ko-KR')}</span>
                  <span>보류된 사용량</span><span>{(selected.usageHold?.heldPoints ?? 0).toLocaleString('ko-KR')}</span>
                  <span>현재 잔여</span><span>{(selected.usageHold?.currentPoints ?? 0).toLocaleString('ko-KR')}</span>
                  <span>복구 대상</span><span>{(selected.usageHold?.restorePoints ?? 0).toLocaleString('ko-KR')}</span>
                </div>
              </section>

              <section className="refund-section">
                <h2>환불 신청 사유</h2>
                <div className="refund-reason">{selected.customerReason || '고객이 입력한 사유가 없습니다.'}</div>
              </section>

              <section className="refund-section">
                <h2>환불 검토 참고</h2>
                <ul>
                  <li>{selected.payment && selected.usageReview && new Date(selected.createdAt).getTime() - new Date(selected.payment.paidAt).getTime() <= 7 * 86_400_000 ? '결제 후 7일 이내' : '결제 후 7일을 넘김'}</li>
                  <li>{selected.usageReview && hasRecordedUsage(selected.usageReview) ? '기록된 서비스 이용 있음' : '기록된 서비스 이용 없음'}</li>
                  <li>{selected.payment?.plan === 'YEARLY' ? '연간 할인 상품' : '월간 상품'}</li>
                  <li>{(selected.payment?.refundedAmount || 0) > 0 && (selected.payment?.remainingAmount || 0) > 0 ? '기존 부분 환불 있음' : '기존 부분 환불 없음'}</li>
                  <li>{selected.member?.cancelAtPeriodEnd ? '구독 종료 예정' : '구독 종료 예정 아님'}</li>
                  <li>{selected.payment?.controlsCurrentAccess ? '현재 구독을 발생시킨 결제' : '현재 구독과 연결되지 않은 과거 결제'}</li>
                </ul>
              </section>

              {failure && (
                <section className="refund-section">
                  <h2>실패 원인</h2>
                  <p><strong>{failure.category}</strong></p>
                  <p>{failure.detail}</p>
                  <p className="refund-muted">{failure.tossCalled ? '취소 요청이 토스까지 전달되었습니다. 다시 실행하기 전에 저장된 취소 결과와 잔액을 확인합니다.' : '토스 취소 API는 호출되지 않았습니다. 결제 승인과 취소 가능 잔액은 그대로입니다.'}</p>
                </section>
              )}

              {closed && (
                <section className="refund-section">
                  <h2>최종 처리 결과</h2>
                  <div className="refund-grid">
                    <span>결과</span><strong>{refundStatusLabel(selected.status)}</strong>
                    <span>실제 환불금액</span><span>{formatWon(selected.attempt?.cancelAmount || selected.payment?.refundedAmount || 0)}</span>
                    <span>남은 결제 잔액</span><span>{formatWon(selected.attempt?.balanceAmount ?? selected.payment?.remainingAmount ?? 0)}</span>
                    <span>처리 관리자</span><span>{selected.reviewedBy || '-'}</span>
                    <span>처리 시각</span><span>{seoulDateTime(selected.processedAt)}</span>
                  </div>
                  {selected.reason && <div className="refund-reason" style={{ marginTop: 8 }}>{selected.reason}</div>}
                  <p className="refund-muted">추가 환불이 필요하면 이 신청을 다시 실행하지 않고 새 환불 신청으로 구분합니다.</p>
                </section>
              )}

              {!closed && (
                <section className="refund-section">
                  <h2>환불 처리</h2>
                  <div className="refund-actions" role="radiogroup" aria-label="환불 처리 유형">
                    {(['full', 'partial', 'reject'] as const).map((mode) => (
                      <button key={mode} type="button" className={actionMode === mode ? 'refund-primary' : ''} onClick={() => { setActionMode(mode); setFormError(null); }}>
                        {mode === 'full' ? '전액 환불' : mode === 'partial' ? '부분 환불' : '환불 거절'}
                      </button>
                    ))}
                  </div>
                  {actionMode === 'full' && (
                    <p>카드 취소 가능 잔액 {formatWon(selected.payment?.remainingAmount || 0)}을 전부 취소합니다. 이 결제가 현재 구독이면 유료 이용을 종료하고 FREE와 무료 사용량을 적용하며 다음 정기결제와 플랜 변경 예약을 제거합니다.</p>
                  )}
                  {actionMode === 'partial' && (
                    <>
                      <p>부분 환불 금액을 입력합니다. 남은 금액 전부는 전액 환불로 처리합니다.</p>
                      <input className="refund-input" value={partialAmount} onChange={(event) => setPartialAmount(event.target.value)} placeholder="예: 10,000" aria-label="부분 환불 금액" />
                      <div className="refund-grid" style={{ marginTop: 8 }}>
                        <span>최초 결제금액</span><span>{formatWon(selected.payment?.amount || 0)}</span>
                        <span>기존 환불금액</span><span>{formatWon(selected.payment?.refundedAmount || 0)}</span>
                        <span>이번 환불금액</span><span>{parsedPartial.ok ? formatWon(parsedPartial.amount) : '-'}</span>
                        <span>처리 후 잔액</span><span>{parsedPartial.ok ? formatWon(Math.max(0, (selected.payment?.remainingAmount || 0) - parsedPartial.amount)) : '-'}</span>
                      </div>
                      {partialCheck && !partialCheck.ok && <p style={{ color: '#b42318' }}>{partialCheck.error}</p>}
                      <label>부분 환불 사유</label>
                      <textarea value={partialReason} onChange={(event) => setPartialReason(event.target.value)} rows={3} style={{ width: '100%', marginTop: 4 }} />
                      <p>이용 처리</p>
                      <div className="refund-actions">
                        <button type="button" className={access === 'end' ? 'refund-primary' : ''} onClick={() => setAccess('end')}>유료 이용 종료 및 FREE 전환</button>
                        <button type="button" className={access === 'continue' ? 'refund-primary' : ''} onClick={() => setAccess('continue')}>기존 유료 이용 기간 유지</button>
                      </div>
                      <p className="refund-muted">중도 해지 환불은 이용 종료로 검토합니다. 장애 보상처럼 이용을 남겨야 하는 경우에만 이용 유지를 선택합니다. 이용 유지 시 보류 사용량 {(selected.usageHold?.restorePoints ?? 0).toLocaleString('ko-KR')}이 복구됩니다.</p>
                      {access === 'continue' && (
                        <>
                          <p>이후 정기결제</p>
                          <div className="refund-actions">
                            <button type="button" className={renewal === 'stop' ? 'refund-primary' : ''} onClick={() => setRenewal('stop')}>다음 정기결제 중단</button>
                            <button type="button" className={renewal === 'keep' ? 'refund-primary' : ''} disabled={selected.member?.cancelAtPeriodEnd} onClick={() => setRenewal('keep')}>다음 정기결제 유지</button>
                          </div>
                          {selected.member?.cancelAtPeriodEnd && <p>고객이 구독 취소를 신청했습니다. 환불 처리만으로 자동결제를 다시 켜지 않습니다.</p>}
                          {renewal === 'keep' && !selected.member?.cancelAtPeriodEnd && (
                            <label><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> 고객이 다음 정기결제 유지에 동의함</label>
                          )}
                        </>
                      )}
                    </>
                  )}
                  {actionMode === 'reject' && (
                    <>
                      <p>결제는 취소하지 않고, 보류된 사용량을 복구합니다. 구독과 구독 취소 예약은 유지하며 즉시 추가 결제하지 않습니다.</p>
                      <label>고객에게 전달할 사유</label>
                      <textarea value={decisionNote} onChange={(event) => setDecisionNote(event.target.value)} rows={3} style={{ width: '100%', marginTop: 4 }} />
                      <label>내부 메모</label>
                      <textarea value={adminNote} onChange={(event) => setAdminNote(event.target.value)} rows={2} style={{ width: '100%', marginTop: 4 }} />
                    </>
                  )}
                  {formError && <p style={{ color: '#b42318' }}>{formError}</p>}
                  <div style={{ marginTop: 12 }}>
                    <button type="button" className="refund-danger" disabled={submitting} onClick={openConfirm}>
                      {actionMode === 'reject' ? '거절 내용 확인' : `${formatWon(actionAmount)} 환불 내용 확인`}
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>

      {confirming && confirmation && (
        <div className="refund-modal" role="presentation">
          <div className="refund-dialog" role="dialog" aria-modal="true" aria-labelledby="refund-confirm-title">
            <h2 id="refund-confirm-title">{confirmation.title}</h2>
            <ul>{confirmation.lines.map((line) => <li key={line}>{line}</li>)}</ul>
            <p>{confirmation.warning}</p>
            <div className="refund-actions">
              <button type="button" disabled={submitting} onClick={() => setConfirming(false)}>닫기</button>
              <button type="button" className="refund-danger" disabled={submitting} onClick={() => void executeConfirmed()}>
                {submitting ? '처리 중...' : confirmation.executeLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
