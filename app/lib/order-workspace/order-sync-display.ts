'use client';

import type { SyncPhase } from '@/app/lib/order-workspace/persist';

export type OrderSyncDisplay = {
  active: boolean;
  phase: SyncPhase | null;
  pendingChanges: number;
  unsharedCount: number;
};

const listeners = new Set<() => void>();
let snapshot: OrderSyncDisplay = { active: false, phase: null, pendingChanges: 0, unsharedCount: 0 };

export function subscribeOrderSyncDisplay(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getOrderSyncDisplay(): OrderSyncDisplay {
  return snapshot;
}

export function publishOrderSyncDisplay(next: OrderSyncDisplay): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

export function clearOrderSyncDisplay(): void {
  publishOrderSyncDisplay({ active: false, phase: null, pendingChanges: 0, unsharedCount: 0 });
}
