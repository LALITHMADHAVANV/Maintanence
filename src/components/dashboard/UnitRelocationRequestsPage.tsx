'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, Check, CheckCircle2, Clock3, History, Search, XCircle } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { normalizeRole } from '@/lib/constants/roles';
import { apiFetch, fetchMachinesOnce, fetchPPMSchedulesOnce, fetchRepairsOnce } from '@/lib/services/cmmsService';
import type { UnitRelocationRequest } from '@/types/cmms';

type RequestView = 'PENDING' | 'HISTORY';

export default function UnitRelocationRequestsPage() {
  const { user, role } = useAuth();
  const { showToast } = useToast();
  const currentRole = normalizeRole(user?.role || role);
  const canReview = currentRole === 'ADMIN' || currentRole === 'HEAD_MECHANIC_MANAGER';
  const [requests, setRequests] = useState<UnitRelocationRequest[]>([]);
  const [activeView, setActiveView] = useState<RequestView>('PENDING');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [reviewingId, setReviewingId] = useState('');

  const loadRequests = useCallback(async (showError = false) => {
    if (!canReview) return;
    try {
      const response = await apiFetch('/api/unit-relocation-requests', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to load unit relocation requests.');
      if (!Array.isArray(result.requests)) throw new Error('The server returned invalid relocation request data.');
      setRequests(result.requests);
    } catch (error) {
      console.error('Failed to load unit relocation requests:', error);
      if (showError) showToast(error instanceof Error ? error.message : 'Unable to load unit relocation requests.', 'error');
    } finally {
      setIsLoading(false);
    }
  }, [canReview, showToast]);

  useEffect(() => {
    if (!canReview) return;
    let active = true;
    apiFetch('/api/unit-relocation-requests', { cache: 'no-store' })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Unable to load unit relocation requests.');
        if (!Array.isArray(result.requests)) throw new Error('The server returned invalid relocation request data.');
        if (active) setRequests(result.requests);
      })
      .catch((error) => {
        console.error('Failed to load unit relocation requests:', error);
        if (active) showToast(error instanceof Error ? error.message : 'Unable to load unit relocation requests.', 'error');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    const refreshOnFocus = () => {
      if (document.visibilityState === 'visible') {
        void loadRequests(false);
      }
    };
    const timer = window.setInterval(refreshOnFocus, 30000);
    document.addEventListener('visibilitychange', refreshOnFocus);
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshOnFocus);
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [canReview, loadRequests, showToast]);

  const pendingRequests = useMemo(() => requests.filter((request) => request.status === 'PENDING'), [requests]);
  const historyRequests = useMemo(() => requests.filter((request) => request.status !== 'PENDING'), [requests]);
  const currentRequests = activeView === 'PENDING' ? pendingRequests : historyRequests;
  const filteredRequests = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return currentRequests;
    return currentRequests.filter((request) =>
      [request.id, request.machineId, request.machineName, request.machineType, request.currentUnit,
        request.targetUnit, request.currentLine, request.reason, request.requestedBy, request.reviewedBy]
        .some((value) => value?.toLowerCase().includes(query))
    );
  }, [currentRequests, searchQuery]);

  const reviewRequest = async (request: UnitRelocationRequest, decision: 'approve' | 'reject') => {
    setReviewingId(request.id);
    try {
      const response = await apiFetch('/api/unit-relocation-requests', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: request.id, decision }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to review this relocation request.');

      const status = decision === 'approve' ? 'APPROVED' : 'REJECTED';
      setRequests((current) => current.map((item) => item.id === request.id
        ? { ...item, status, reviewedAt: new Date().toISOString(), reviewedBy: user?.name || 'Reviewer' }
        : item));
      setActiveView('HISTORY');
      if (decision === 'approve') {
        void Promise.allSettled([
          fetchMachinesOnce(true),
          fetchPPMSchedulesOnce(true),
          fetchRepairsOnce(true),
        ]);
      }
      showToast(
        decision === 'approve'
          ? `${request.machineId} transferred to ${request.targetUnit}.`
          : `Relocation request for ${request.machineId} rejected.`,
        decision === 'approve' ? 'success' : 'info',
      );
    } catch (error) {
      console.error('Failed to review unit relocation:', error);
      showToast(error instanceof Error ? error.message : 'Unable to review this relocation request.', 'error');
    } finally {
      setReviewingId('');
    }
  };

  if (!canReview) {
    return (
      <section className="rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-xs">
        <h1 className="text-sm font-bold text-slate-900">Access restricted</h1>
        <p className="mt-1 text-xs text-slate-600">Only Admin and Head Mechanic Manager accounts can review unit relocation requests.</p>
      </section>
    );
  }

  return (
    <div className="space-y-4 pt-0">
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700">
            <ArrowRightLeft className="h-5 w-5" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-sm font-bold tracking-tight text-slate-900 sm:text-base">Unit Relocation Requests</h1>
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                {pendingRequests.length} pending
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500">Review unit transfers and browse the completed request history.</p>
          </div>
        </div>
        <label className="relative w-full sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search machine, unit, or reason..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </label>
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex gap-1 border-b border-slate-200 bg-slate-50 p-2" role="tablist" aria-label="Unit relocation request views">
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'PENDING'}
            onClick={() => setActiveView('PENDING')}
            className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition ${activeView === 'PENDING' ? 'bg-white text-indigo-800 shadow-xs' : 'text-slate-600 hover:bg-white'}`}
          >
            <Clock3 className="h-4 w-4" />
            Pending Requests
            <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">{pendingRequests.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'HISTORY'}
            onClick={() => setActiveView('HISTORY')}
            className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition ${activeView === 'HISTORY' ? 'bg-white text-indigo-800 shadow-xs' : 'text-slate-600 hover:bg-white'}`}
          >
            <History className="h-4 w-4" />
            History
            <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800">{historyRequests.length}</span>
          </button>
        </div>

        {isLoading ? (
          <div className="p-10 text-center text-xs font-medium text-slate-500">Loading relocation requests...</div>
        ) : filteredRequests.length === 0 ? (
          <div className="p-10 text-center">
            <CheckCircle2 className="mx-auto h-8 w-8 text-slate-300" />
            <h2 className="mt-2 text-sm font-bold text-slate-700">
              {activeView === 'PENDING' ? 'No pending requests' : 'No relocation history yet'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {searchQuery ? 'Try a different search.' : 'Unit relocation requests will appear here.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="border-b border-slate-200 bg-white text-[10px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-bold">Machine</th>
                  <th className="px-4 py-3 font-bold">Unit transfer</th>
                  <th className="px-4 py-3 font-bold">Request details</th>
                  <th className="px-4 py-3 font-bold">Status / reviewer</th>
                  <th className="px-4 py-3 text-right font-bold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRequests.map((request) => (
                  <tr key={request.id} className="align-top hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <p className="font-mono font-bold text-slate-900">{request.machineId}</p>
                      <p className="mt-0.5 text-slate-500">{request.machineName}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-bold text-slate-800">{request.currentUnit} <span className="px-1 text-indigo-500">→</span> {request.targetUnit}</p>
                      <p className="mt-0.5 text-slate-500">Line {request.currentLine.replace(/^Line /, '')}</p>
                    </td>
                    <td className="max-w-xs px-4 py-3">
                      <p className="text-slate-700">{request.reason || 'No reason provided.'}</p>
                      <p className="mt-1 text-[10px] text-slate-500">
                        Requested by {request.requestedBy} · {new Date(request.requestedAt).toLocaleString('en-IN')}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        request.status === 'APPROVED'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : request.status === 'REJECTED'
                            ? 'border-rose-200 bg-rose-50 text-rose-800'
                            : 'border-amber-200 bg-amber-50 text-amber-800'
                      }`}>
                        {request.status}
                      </span>
                      {request.reviewedBy && (
                        <p className="mt-1 text-[10px] text-slate-500">
                          {request.reviewedBy} · {request.reviewedAt ? new Date(request.reviewedAt).toLocaleString('en-IN') : ''}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {request.status === 'PENDING' ? (
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void reviewRequest(request, 'approve')}
                            disabled={reviewingId === request.id}
                            aria-label={`Approve unit transfer for ${request.machineId}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => void reviewRequest(request, 'reject')}
                            disabled={reviewingId === request.id}
                            aria-label={`Reject unit transfer for ${request.machineId}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="block text-right text-[10px] text-slate-400">Reviewed</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
