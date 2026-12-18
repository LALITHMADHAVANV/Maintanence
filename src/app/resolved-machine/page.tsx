'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Check } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { canonicalCompanySlug } from '@/lib/companyIdentity';
import { formatMachineTypeLabel } from '@/lib/machineCatalog';
import { PageLoadingIndicator } from '@/components/layout/PageLoadingIndicator';
import type { Machine, RepairTicket } from '@/types/cmms';

function ResolvedMachineContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user, isLoading: authLoading } = useAuth();

  const pathCompany = useMemo(() => {
    const browserPath = typeof window !== 'undefined' ? window.location.pathname : pathname;
    return browserPath.match(/^\/([^/]+)\/resolved-machine(?:\/|$)/i)?.[1]?.toLowerCase() || '';
  }, [pathname]);

  const companySlug = useMemo(() => {
    return canonicalCompanySlug(pathCompany || searchParams.get('company') || user?.companySlug);
  }, [pathCompany, searchParams, user?.companySlug]);

  const ticketIdParam = searchParams.get('ticketId')?.trim() || '';
  const machineIdParam = searchParams.get('machineId')?.trim() || '';
  const unitParam = searchParams.get('unit')?.trim() || '';
  const machineTypeParam = searchParams.get('machineType')?.trim() || '';

  const [ticket, setTicket] = useState<RepairTicket | null>(null);
  const [machine, setMachine] = useState<Machine | null>(null);
  const [fetchingDetails, setFetchingDetails] = useState(false);

  const hasCompanyMismatch = Boolean(
    user && pathCompany && canonicalCompanySlug(pathCompany) !== canonicalCompanySlug(user.companySlug)
  );

  useEffect(() => {
    if (authLoading || user) return;
    const currentPath =
      typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}`
        : `/${companySlug}/resolved-machine`;
    const loginPath = companySlug ? `/${encodeURIComponent(companySlug)}/login` : '/login';
    router.replace(`${loginPath}?next=${encodeURIComponent(currentPath)}`);
  }, [authLoading, companySlug, router, user]);

  useEffect(() => {
    if (!user || hasCompanyMismatch) return;
    if (!ticketIdParam && !machineIdParam) return;

    let cancelled = false;
    const loadAssetDetails = async () => {
      setFetchingDetails(true);
      try {
        let resolvedMachineId = machineIdParam;

        if (ticketIdParam) {
          const ticketRes = await fetch(
            `/api/repairs?id=${encodeURIComponent(ticketIdParam)}`,
            { cache: 'no-store', credentials: 'include' }
          );
          if (ticketRes.ok) {
            const ticketJson = await ticketRes.json();
            if (!cancelled && ticketJson?.data) {
              setTicket(ticketJson.data as RepairTicket);
              if (!resolvedMachineId && typeof ticketJson.data.machineId === 'string') {
                resolvedMachineId = ticketJson.data.machineId.trim();
              }
            }
          }
        }

        if (resolvedMachineId) {
          const machineRes = await fetch(
            `/api/machines?id=${encodeURIComponent(resolvedMachineId)}`,
            { cache: 'no-store', credentials: 'include' }
          );
          if (machineRes.ok) {
            const machineJson = await machineRes.json();
            if (!cancelled && machineJson?.data) {
              setMachine(machineJson.data as Machine);
            }
          }
        }
      } catch (err) {
        console.warn('Could not refresh resolved machine details:', err);
      } finally {
        if (!cancelled) setFetchingDetails(false);
      }
    };

    void loadAssetDetails();
    return () => {
      cancelled = true;
    };
  }, [user, hasCompanyMismatch, ticketIdParam, machineIdParam]);

  const handleClose = useCallback(() => {
    const dashboardUrl = companySlug ? `/${encodeURIComponent(companySlug)}/dashboard` : '/dashboard';
    if (typeof window !== 'undefined') {
      const sameOriginReferrer =
        document.referrer &&
        document.referrer.startsWith(window.location.origin) &&
        !document.referrer.includes('/login');
      if (sameOriginReferrer && window.history.length > 1) {
        router.back();
        return;
      }
    }
    router.replace(dashboardUrl);
  }, [companySlug, router]);

  useEffect(() => {
    const onNativeBack = (event: Event) => {
      event.preventDefault();
      handleClose();
    };
    window.addEventListener('geartrack-back', onNativeBack);
    return () => window.removeEventListener('geartrack-back', onNativeBack);
  }, [handleClose]);

  if (authLoading || !user) {
    return <PageLoadingIndicator label="Opening resolved machine…" />;
  }

  if (hasCompanyMismatch) {
    return (
      <div className="min-h-dvh bg-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-bold text-slate-900">Different company workspace</h1>
          <p className="mt-2 text-sm text-slate-600">
            Sign in with an account belonging to this asset&apos;s company to view the resolved machine details.
          </p>
          <Link
            href="/login"
            className="mt-5 inline-flex items-center justify-center rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white"
          >
            Go to sign in
          </Link>
        </div>
      </div>
    );
  }

  const displayAssetId = machine?.id || ticket?.machineId || machineIdParam || '—';
  const displayUnitNo = machine?.unit || ticket?.unit || unitParam || '—';
  const displayMachineType =
    formatMachineTypeLabel(
      machine?.type,
      machine?.typeName || ticket?.machineType || machineTypeParam
    ) || '—';
  const displayTicketId = ticket?.id || ticketIdParam;

  const detailRows = [
    { label: 'Asset ID', value: displayAssetId },
    { label: 'Unit No', value: displayUnitNo },
    { label: 'Machine Type', value: displayMachineType },
    ...(displayTicketId ? [{ label: 'Ticket ID', value: displayTicketId }] : []),
  ];

  return (
    <main className="min-h-dvh bg-slate-100 px-5 py-8 pt-[calc(2rem+env(safe-area-inset-top,0px))] pb-[calc(2rem+env(safe-area-inset-bottom,0px))] flex flex-col items-center justify-between">
      <div className="w-full max-w-md flex-1 flex flex-col items-center justify-center">
        {/* Big green tick */}
        <div
          className="flex h-28 w-28 items-center justify-center rounded-full bg-emerald-100/90 ring-8 ring-emerald-50 shadow-sm"
          aria-hidden="true"
        >
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-emerald-500 shadow-md shadow-emerald-500/25">
            <Check className="h-11 w-11 text-white" strokeWidth={3.25} />
          </div>
        </div>

        <h1 className="mt-6 text-center text-2xl font-extrabold tracking-tight text-slate-900">
          Resolve Machine
        </h1>
        <span className="mt-2 inline-flex items-center rounded-full bg-emerald-100 px-3 py-1 text-[11px] font-bold tracking-wider text-emerald-700 uppercase">
          ACTIVE • RESTORED
        </span>

        {/* Asset data card */}
        <section
          aria-label="Resolved asset details"
          className="mt-7 w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
        >
          <dl className="divide-y divide-slate-100">
            {detailRows.map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-4 px-5 py-4"
              >
                <dt className="text-sm font-medium text-slate-500 shrink-0">
                  {row.label}
                </dt>
                <dd className="text-right text-sm font-bold text-slate-900 break-words">
                  {fetchingDetails && row.value === '—' ? 'Loading…' : row.value}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        {ticket?.attendedBy && (
          <p className="mt-3 text-center text-xs font-medium text-slate-500">
            Completed by <span className="font-semibold text-slate-700">{ticket.attendedBy}</span>
          </p>
        )}
      </div>

      {/* Bottom Close button */}
      <div className="mt-8 w-full max-w-md">
        <button
          type="button"
          onClick={handleClose}
          className="w-full cursor-pointer rounded-xl border border-emerald-500/40 bg-slate-900 px-6 py-3.5 text-sm font-bold text-white shadow-sm transition hover:bg-slate-800 active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
        >
          Close
        </button>
      </div>
    </main>
  );
}

export default function ResolvedMachinePage() {
  return (
    <Suspense fallback={<PageLoadingIndicator label="Opening resolved machine…" />}>
      <ResolvedMachineContent />
    </Suspense>
  );
}
