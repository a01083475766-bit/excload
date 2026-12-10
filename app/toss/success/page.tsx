'use client';

import { Suspense, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

const DONE_FLAG = 'toss-card-done';
const IN_FLIGHT_FLAG = 'toss-card-inflight';

function authMarker(authKey: string) {
  let hash = 2166136261;
  for (let i = 0; i < authKey.length; i += 1) {
    hash ^= authKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function TossSuccessInner() {
  const router = useRouter();
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [message, setMessage] = useState('카드 등록 결과를 확인하고 있습니다.');
  const [cardSummary, setCardSummary] = useState('');
  const [plan, setPlan] = useState<'monthly' | 'yearly'>('monthly');
  const started = useRef(false);

  useLayoutEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const customerKey = params.get('customerKey') || '';
    const authKey = params.get('authKey') || '';
    const nextPlan = params.get('plan') === 'yearly' ? 'yearly' : 'monthly';
    setPlan(nextPlan);
    const cleanPath = `/toss/success?plan=${nextPlan}`;
    if (params.has('authKey') || params.has('customerKey')) {
      window.history.replaceState(window.history.state, '', cleanPath);
      router.replace(cleanPath);
    }

    if (!customerKey || !authKey) {
      if (window.sessionStorage.getItem(DONE_FLAG) === '1') {
        setStatus('ok');
        setMessage('카드 등록이 완료되었습니다.\n이제 결제를 진행해주세요.');
        return;
      }
      if (window.sessionStorage.getItem(IN_FLIGHT_FLAG) === '1') {
        setStatus('ok');
        setMessage('카드 등록을 처리하고 있습니다.\n구독 페이지에서 등록된 카드를 확인해 주세요.');
        return;
      }
      setStatus('error');
      setMessage('카드 등록 정보가 없습니다. 구독 페이지에서 다시 시도해 주세요.');
      return;
    }
    window.sessionStorage.setItem(IN_FLIGHT_FLAG, '1');

    const usedKey = `toss-card-used:${authMarker(authKey)}`;
    if (window.sessionStorage.getItem(usedKey) === '1') {
      setStatus('ok');
      setMessage('카드 등록 요청은 이미 전달되었습니다.\n구독 페이지에서 등록된 카드를 확인해 주세요.');
      return;
    }
    window.sessionStorage.setItem(usedKey, '1');

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/toss/billing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            customerKey,
            authKey,
            plan: nextPlan === 'yearly' ? 'YEARLY' : 'PRO',
          }),
        });
        const data = await res.json();
        if (res.ok) {
          window.sessionStorage.setItem(DONE_FLAG, '1');
          window.sessionStorage.removeItem(IN_FLIGHT_FLAG);
        }
        if (cancelled) return;
        if (!res.ok) {
          setStatus('error');
          setMessage(typeof data.error === 'string' ? data.error : '빌링키 저장에 실패했습니다.');
          return;
        }
        const company =
          typeof data.cardCompany === 'string' && data.cardCompany.trim()
            ? data.cardCompany.trim()
            : '';
        const number =
          typeof data.maskedCardNumber === 'string' && data.maskedCardNumber.trim()
            ? data.maskedCardNumber.trim()
            : '';
        setCardSummary([company, number].filter(Boolean).join(' '));
        setStatus('ok');
        setMessage('카드 등록이 완료되었습니다.\n이제 결제를 진행해주세요.');
      } catch {
        if (cancelled) return;
        setStatus('error');
        setMessage('카드 등록 결과를 확인하지 못했습니다. 구독 페이지에서 등록된 카드를 확인해 주세요.');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <div className="max-w-[560px] mx-auto py-16 px-6 text-center">
      <h1 className="text-xl font-bold mb-4">토스 카드 등록</h1>
      {status === 'loading' && (
        <p className="text-zinc-600">빌링키를 저장하는 중입니다…</p>
      )}
      {status === 'ok' && (
        <>
          <p className="text-green-700 dark:text-green-400 mb-6 whitespace-pre-line">{message}</p>
          {cardSummary && (
            <p className="text-sm text-zinc-600 mb-4">
              등록된 결제카드: <span className="font-medium text-zinc-800">{cardSummary}</span>
            </p>
          )}
          <div className="flex justify-center">
            <Link
              href={`/subscribe?plan=${plan}`}
              className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-5 py-2.5 font-semibold text-white hover:bg-blue-700"
            >
              결제 진행하기
            </Link>
          </div>
        </>
      )}
      {status === 'error' && (
        <>
          <p className="text-red-600 dark:text-red-400 mb-6">{message}</p>
          <Link
            href={`/subscribe?plan=${plan}`}
            className="text-blue-600 underline underline-offset-2"
          >
            구독 페이지로 돌아가기
          </Link>
        </>
      )}
    </div>
  );
}

export default function TossSuccessPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-[560px] mx-auto py-16 text-center text-zinc-600">불러오는 중…</div>
      }
    >
      <TossSuccessInner />
    </Suspense>
  );
}
