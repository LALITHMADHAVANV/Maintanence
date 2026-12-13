'use client';

import { useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { LoadingWaveMark } from './PageLoadingIndicator';

export function AppDataLoading({ children }: { children: React.ReactNode }) {
  return children;
}

/** Keep the page mounted so subscriptions can finish beneath the loading state. */
export function PageDataLoading({ children }: { children: ReactNode }) {
  return <div className="relative min-h-[50dvh]">
    {children}
  </div>;
}
