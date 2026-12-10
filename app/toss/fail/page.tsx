'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useLayoutEffect, useRef, useState } from 'react';
import { CARD_REGISTER_CANCELED_MESSAGE, CARD_REGISTER_SYSTEM_MESSAGE } from '@/app/lib/toss/messages';

function safeCode(code: string) {
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : '';
}

function TossFailInner() {
  const router = useRouter();
  const [plan, setPlan] = useState<'monthly' | 'yearly'>('monthly');
  const [message, setMessage] = useState('카드 등록 결과를 확인하고 있습니다.');
  const [code, setCode] = useState('');
  const started = useRef(false);

  useLayoutEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const rawCode = params.get('code') || '';
    const rawMessage = params.get('message') || '';
    const nextPlan = params.get('plan') === 'yearly' ? 'yearly' : 'monthly';
    const visibleCode = safeCode(rawCode);
    setPlan(nextPlan);
    setCode(visibleCode);
    const cleanPath = `/toss/fail?plan=${nextPlan}`;
    if (params.has('code') || params.has('message') || params.has('orderId')) {
      window.history.replaceState(window.history.state, '', cleanPath);
      router.replace(cleanPath);
    }
    if (visibleCode === 'USER_CANCEL' || visibleCode === 'PAY_PROCESS_CANCELED') {
      setMessage(CARD_REGISTER_CANCELED_MESSAGE);
    }
    const postedKey = `toss-card-fail:${nextPlan}:${visibleCode}`;
    if (!rawCode && !rawMessage && window.sessionStorage.getItem(postedKey) === '1') {
      return;
    }
    window.sessionStorage.setItem(postedKey, '1');

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/toss/card-event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ code: visibleCode, message: rawMessage, plan: nextPlan }),
        });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && typeof data.error === 'string' && data.error) {
          setMessage(data.error);
        }
      } catch {
        if (!cancelled) setMessage(CARD_REGISTER_SYSTEM_MESSAGE);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <div className="max-w-[560px] mx-auto py-16 px-6 text-center">
      <h1 className="text-xl font-bold mb-4">토스 카드 등록</h1>
      <p className="text-zinc-600 mb-2">{message}</p>
      {code && code !== 'USER_CANCEL' ? (
        <p className="text-sm text-zinc-500 mb-8">문의 시 코드를 알려 주세요: {code}</p>
      ) : (
        <div className="mb-8" />
      )}
      <Link
        href={`/subscribe?plan=${plan}`}
        className="inline-flex items-center justify-center rounded-lg bg-blue-600 px-5 py-2.5 font-semibold text-white hover:bg-blue-700"
      >
        구독 페이지로 돌아가기
      </Link>
    </div>
  );
}

export default function TossFailPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-[560px] mx-auto py-16 text-center text-zinc-600">불러오는 중…</div>
      }
    >
      <TossFailInner />
    </Suspense>
  );
}
