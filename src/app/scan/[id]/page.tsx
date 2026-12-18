'use client';

import React, { useState, useEffect, useMemo, Suspense } from 'react';
import { useParams, useRouter, useSearchParams, usePathname } from 'next/navigation';
import Link from 'next/link';
import {
  Wrench,
  QrCode,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Radio,
  ArrowLeft,
  Clock,
  MapPin,
  Tag,
  ShieldCheck,
  History,
  UserCheck,
  CalendarCheck,
} from 'lucide-react';
import { Machine, FloorLine, RepairUrgency, PPMSchedule } from '@/types/cmms';
import {
  createBreakdownTicket,
  relocateMachine,
  subscribeRepairs,
} from '@/lib/services/cmmsService';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/context/AuthContext';
import { AssetHistoryModal } from '@/components/scan/AssetHistoryModal';
import { formatAssetLocation } from '@/lib/formatters';
import { FACTORY_UNITS, matchesUnit } from '@/lib/constants/units';
import { canonicalCompanySlug } from '@/lib/companyIdentity';
import { isTechnicalRole } from '@/lib/constants/roles';
import { LoadingWaveMark, PageLoadingIndicator } from '@/components/layout/PageLoadingIndicator';
import { MONTHLY_PPM_ACTIVITIES } from '@/lib/ppmChecklist';

type ScanTechnician = {
  name: string;
  role?: string;
  unit?: string;
};

function indiaMonthKey(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  return `${year}-${month}`;
}

function MobileScanContent() {
  const { user, isLoading } = useAuth();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const expected = (typeof window !== 'undefined' ? window.location.pathname : pathname).match(/^\/([^/]+)\/scan\//)?.[1]?.toLowerCase() || searchParams.get('company');
  if (isLoading) return <PageLoadingIndicator />;
  if (user && expected && canonicalCompanySlug(expected) !== canonicalCompanySlug(user.companySlug)) return <div className="p-8"><h1>Different company workspace</h1><p>Sign in with an account belonging to this asset’s company.</p><Link href="/login">Go to sign in</Link></div>;
  return <ScanContent companySlug={canonicalCompanySlug(expected || user?.companySlug)} />;
}

function ScanContent({ companySlug }: { companySlug: string }) {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const machineId = typeof params?.id === 'string' ? params.id : '';
  const tabParam = searchParams.get('tab')?.toLowerCase();
  const ppmIdParam = searchParams.get('ppmId')?.trim() || '';
  const initialTab: 'home' | 'report' | 'ppm' | 'relocate' =
    tabParam === 'ppm' || tabParam === 'report' || tabParam === 'relocate' ? tabParam : 'home';

  const { showToast } = useToast();
  const { user, role } = useAuth();

  const [machine, setMachine] = useState<Machine | null>(null);
  const [ppmList, setPpmList] = useState<PPMSchedule[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [tabSelection, setTabSelection] = useState<{
    sourceParam: string;
    tab: 'home' | 'report' | 'ppm' | 'relocate';
  } | null>(null);
  const activeTab: 'home' | 'report' | 'ppm' | 'relocate' =
    tabSelection && tabSelection.sourceParam === (tabParam || '')
      ? tabSelection.tab
      : initialTab;
  const setActiveTab = (tab: 'home' | 'report' | 'ppm' | 'relocate') => {
    setTabSelection({ sourceParam: tabParam || '', tab });
  };

  const [reportAction, setReportAction] = useState<'breakdown' | 'line-change'>('breakdown');
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [assetHistoryCount, setAssetHistoryCount] = useState<number>(0);

  useEffect(() => {
    const onNativeBack = (event: Event) => {
      if (isHistoryModalOpen) {
        event.preventDefault();
        setIsHistoryModalOpen(false);
        return;
      }
      if (activeTab !== initialTab) {
        event.preventDefault();
        setTabSelection({ sourceParam: tabParam || '', tab: initialTab });
      }
    };
    window.addEventListener('geartrack-back', onNativeBack);
    return () => window.removeEventListener('geartrack-back', onNativeBack);
  }, [activeTab, initialTab, isHistoryModalOpen, tabParam]);

  // Breakdown Form
  const [faultType, setFaultType] = useState('Skipping Stitches / Looper Timing Misalignment');
  const [urgency, setUrgency] = useState<RepairUrgency>('CRITICAL');
  const [guestTicketId, setGuestTicketId] = useState('');
  const [faultNotes, setFaultNotes] = useState('');
  const [selectedMechanic, setSelectedMechanic] = useState('');
  const [registeredTechs, setRegisteredTechs] = useState<ScanTechnician[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loadError, setLoadError] = useState('');
  const draftKey = `scan-breakdown:${companySlug}:${machineId}`;
  const loginUrl = `/${companySlug}/login?next=${encodeURIComponent(`/${companySlug}/scan/${encodeURIComponent(machineId)}`)}`;

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(draftKey);
      if (!raw) return;
      const draft = JSON.parse(raw);
      if (typeof draft.faultType === 'string') setFaultType(draft.faultType);
      if (typeof draft.faultNotes === 'string') setFaultNotes(draft.faultNotes);
      if (draft.urgency === 'CRITICAL' || draft.urgency === 'WARNING') setUrgency(draft.urgency);
    } catch { /* A new report can still be entered if browser storage is unavailable. */ }
  }, [draftKey]);

  // Relocate Form
  const [targetLine, setTargetLine] = useState<FloorLine>('Line 01');
  const [targetStation, setTargetStation] = useState('');
  const [relocateReason, setRelocateReason] = useState('');
  const [targetUnit, setTargetUnit] = useState('');
  const [unitRelocationRequestId, setUnitRelocationRequestId] = useState('');
  const [pendingUnitRelocation, setPendingUnitRelocation] = useState<{
    id: string;
    currentUnit: string;
    targetUnit: string;
    requestedAt?: string;
    requestedBy?: string;
    status: string;
  } | null>(null);

  // Preventive Maintenance Form
  const [ppmPerformedBy, setPpmPerformedBy] = useState('');
  const [ppmNotes, setPpmNotes] = useState('');
  const [checkedPpmActivities, setCheckedPpmActivities] = useState<string[]>([]);
  const [isLoadingPpmSchedule, setIsLoadingPpmSchedule] = useState(false);
  const activePpmSchedule =
    (ppmIdParam
      ? ppmList.find((schedule) => schedule.id === ppmIdParam && schedule.status !== 'COMPLETED')
      : null) ||
    ppmList.find((schedule) => schedule.status !== 'COMPLETED') ||
    null;
  const completedThisMonth = ppmList.find((schedule) => {
    if (schedule.status !== 'COMPLETED' || !schedule.completedAt) return false;
    const completedAt = new Date(schedule.completedAt);
    return indiaMonthKey(completedAt) === indiaMonthKey(new Date());
  });
  const currentMonthLabel = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    month: 'long',
    year: 'numeric',
  }).format(new Date());
  const currentPpmChecklist: readonly string[] = activePpmSchedule?.frequency === '6-Month'
    ? [...MONTHLY_PPM_ACTIVITIES, 'Oil Service']
    : MONTHLY_PPM_ACTIVITIES;
  const isPpmChecklistComplete = currentPpmChecklist.every((activity) => checkedPpmActivities.includes(activity));

  // Show all registered technicians across all units (prioritizing machine's unit first)
  const availableMechanics = useMemo(() => {
    const machineUnit = machine?.unit || '';
    return [...registeredTechs].sort((a, b) => {
      const aMatches = machineUnit && matchesUnit(a.unit, machineUnit) ? 1 : 0;
      const bMatches = machineUnit && matchesUnit(b.unit, machineUnit) ? 1 : 0;
      if (aMatches !== bMatches) return bMatches - aMatches;
      const uComp = (a.unit || '').localeCompare(b.unit || '');
      if (uComp !== 0) return uComp;
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [registeredTechs, machine?.unit]);

  // Group technicians by unit for organized dropdown display
  const groupedMechanics = useMemo(() => {
    const groups: Record<string, ScanTechnician[]> = {};
    availableMechanics.forEach((m) => {
      const u = m.unit || 'All Units';
      if (!groups[u]) groups[u] = [];
      groups[u].push(m);
    });
    return groups;
  }, [availableMechanics]);

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(true);
    setMachine(null);
    setRegisteredTechs([]);
    setLoadError('');
    if (!companySlug) {
      setLoadError('This QR code is missing its company. Sign in to your company workspace and scan again.');
      setIsLoading(false);
      return () => controller.abort();
    }
    const url = `/api/public/scan?company=${encodeURIComponent(companySlug)}&id=${encodeURIComponent(machineId)}`;
    fetch(url, { signal: controller.signal, cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 404) return;
          throw new Error(data.error || 'Unable to load asset. Please try again.');
        }
        if (!data.data) throw new Error('The server returned no asset details. Please try again.');
        if (controller.signal.aborted) return;
        setMachine(data.data);
        setRegisteredTechs(Array.isArray(data.technicians) ? data.technicians : []);
        if (Array.isArray(data.ppmSchedules)) {
          setPpmList(data.ppmSchedules);
        }
        setPendingUnitRelocation(data.pendingUnitRelocation || null);
        setTargetLine(data.data.currentLine);
        setTargetStation(data.data.stationNo);
        const sourceUnit = data.data.unit || 'UNIT - 1';
        const destinationUnit = FACTORY_UNITS.find((unit) =>
          unit.id !== 'All Units' && !matchesUnit(sourceUnit, unit.id)
        );
        setTargetUnit(destinationUnit?.id || '');
      })
      .catch((error) => {
        if (!controller.signal.aborted) setLoadError(error.message || 'Unable to load asset. Please try again.');
      })
      .finally(() => { if (!controller.signal.aborted) setIsLoading(false); });
    return () => controller.abort();
  }, [machineId, companySlug]);

  useEffect(() => {
    setAssetHistoryCount(0);
    if (!user || !machine) return;
    return subscribeRepairs((repairs) => {
      const machineRepairs = repairs.filter(
        (r) => r.machineId?.toLowerCase() === machineId.toLowerCase()
      );
      machineRepairs.sort((a, b) => new Date(b.reportedAt || 0).getTime() - new Date(a.reportedAt || 0).getTime());
      setAssetHistoryCount(machineRepairs.length);
    });
  }, [machine?.id, machineId, user]);

  const handleBreakdownSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!machine) return;
    setIsSubmitting(true);

    try {
      if (!user || !['ADMIN', 'ASSET_MANAGER', 'HEAD_MECHANIC_MANAGER'].includes(role || '')) {
        const query = new URLSearchParams({ company: companySlug, id: machine.id });
        const response = await fetch(`/api/public/scan?${query}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'breakdown',
            faultCategory: faultType,
            notes: faultNotes,
            urgency,
            attendedBy: selectedMechanic.trim() || null,
            reportedBy: user ? `${user.name || 'Floor Operator'} (${user.title || 'Line'})` : undefined,
          }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Failed to submit breakdown report');
        setMachine({ ...machine, status: 'BREAKDOWN' });
        setGuestTicketId(result.ticketId);
        setFaultNotes('');
        setSelectedMechanic('');
        try { sessionStorage.removeItem(draftKey); } catch { /* The report is already saved. */ }
        showToast(
          selectedMechanic
            ? `Breakdown #${result.ticketId} dispatched and assigned to ${selectedMechanic}!`
            : 'Breakdown reported to the mechanic queue.',
          'success'
        );
        return;
      }
      const ticketId = await createBreakdownTicket({
        machineId: machine.id,
        machineType: machine.typeName || machine.type,
        line: machine.currentLine,
        reportedAt: new Date().toISOString(),
        reportedBy: `${user?.name || 'Floor Operator'} (${user?.title || 'Line'})`,
        faultCategory: faultType,
        faultDetails: faultNotes.trim() || 'Logged via QR sticker scan on production floor.',
        urgency,
        attendedBy: selectedMechanic.trim() || null,
        assignedBy: user?.name || 'Floor Dispatch',
      });
      setGuestTicketId(ticketId);

      showToast(
        selectedMechanic
          ? `Breakdown #${ticketId} dispatched and assigned to ${selectedMechanic} (${machine.unit || 'Floor'})!`
          : `Breakdown #${ticketId} broadcasted to Mechanic Queue for ${machine.id}!`,
        'success'
      );
      setFaultNotes('');
      setSelectedMechanic('');
      try { sessionStorage.removeItem(draftKey); } catch { /* Report is already saved. */ }
      if (role === 'CEO') {
        router.push('/dashboard/messages');
      } else if (role === 'ADMIN' || role === 'ASSET_MANAGER') {
        router.push('/dashboard/machines');
      } else {
        router.push('/dashboard/calendar');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to dispatch breakdown ticket', 'error');
      console.error(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePpmSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!machine) return;
    if (!activePpmSchedule) {
      showToast('No active PPM schedule is available for this asset.', 'warning');
      return;
    }
    if (!isPpmChecklistComplete) {
      showToast('Complete every checklist item before signing off this PPM.', 'warning');
      return;
    }
    setIsSubmitting(true);
    try {
      const query = new URLSearchParams({ company: companySlug, id: machine.id });
      const response = await fetch(`/api/public/scan?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ppm',
          scheduleId: activePpmSchedule.id,
          task: activePpmSchedule.task,
          frequency: activePpmSchedule.frequency,
          performedBy: ppmPerformedBy.trim() || user?.name || 'QR Floor Technician',
          notes: [
            `${currentMonthLabel} checklist completed:`,
            ...currentPpmChecklist.map((activity) => `- ${activity}`),
            ppmNotes.trim() ? `Technician notes: ${ppmNotes.trim()}` : '',
          ].filter(Boolean).join('\n'),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Failed to record preventive maintenance');
      if (result.ppm) {
        setPpmList((prev) => {
          const exists = prev.some((p) => p.id === result.ppm.id);
          return exists ? prev.map((p) => (p.id === result.ppm.id ? result.ppm : p)) : [result.ppm, ...prev];
        });
      }
      setCheckedPpmActivities([]);
      setPpmNotes('');
      showToast(`Preventive Maintenance recorded for ${machine.id}!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to record preventive maintenance', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenPpmPage = async () => {
    setActiveTab('ppm');
    setIsLoadingPpmSchedule(true);
    try {
      const query = new URLSearchParams({ company: companySlug, id: machineId });
      const response = await fetch(`/api/public/scan?${query}`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to load the PPM schedule.');
      if (!Array.isArray(result.ppmSchedules)) throw new Error('The server returned no PPM schedule data.');
      setPpmList(result.ppmSchedules);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to load the PPM schedule.', 'error');
    } finally {
      setIsLoadingPpmSchedule(false);
    }
  };

  const handleRelocateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!machine) return;
    setIsSubmitting(true);

    try {
      if (!user || !['ADMIN', 'ASSET_MANAGER', 'HEAD_MECHANIC_MANAGER'].includes(role || '')) {
        const query = new URLSearchParams({ company: companySlug, id: machine.id });
        const response = await fetch(`/api/public/scan?${query}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetLine,
            station: targetStation,
            reason: relocateReason,
            movedBy: user?.name || undefined,
          }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Failed to relocate machine');
        setMachine(result.data);
        setTargetStation(result.data.stationNo);
        setRelocateReason('');
        showToast(`Machine ${machine.id} relocated to ${result.data.currentLine} (${result.data.stationNo})`, 'success');
        return;
      }
      await relocateMachine(
        machine.id,
        targetLine,
        targetStation || 'Station 01',
        relocateReason.trim() || 'Floor line balancing',
        user?.name || 'Line Supervisor'
      );

      showToast(`Machine ${machine.id} relocated to ${targetLine} (${targetStation})`, 'success');
      setRelocateReason('');
      router.push('/dashboard');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to relocate machine', 'error');
      console.error(err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUnitRelocationRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!machine) return;
    setIsSubmitting(true);

    try {
      const query = new URLSearchParams({ company: companySlug, id: machine.id });
      const response = await fetch(`/api/public/scan?${query}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'unit-relocation-request',
          targetUnit,
          reason: relocateReason,
          requestedBy: user?.name || undefined,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Failed to submit unit relocation request.');
      if (typeof result.requestId !== 'string') throw new Error('The server did not return a relocation request ID.');
      setUnitRelocationRequestId(result.requestId);
      setPendingUnitRelocation({
        id: result.requestId,
        currentUnit: machine.unit || 'UNIT - 1',
        targetUnit,
        requestedAt: new Date().toISOString(),
        requestedBy: user?.name || 'QR scan',
        status: 'PENDING',
      });
      setRelocateReason('');
      showToast('Unit relocation request sent for approval.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to submit unit relocation request.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const fallbackHref = !user
    ? loginUrl
    : isTechnicalRole(role)
      ? `/${companySlug}/dashboard/scanner`
      : role === 'CEO'
        ? `/${companySlug}/dashboard`
        : `/${companySlug}/dashboard/machines`;

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back();
      return;
    }
    router.push(fallbackHref);
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-800 flex items-center justify-center p-4">
        <div className="text-center"><LoadingWaveMark size="xl" /></div>
      </div>
    );
  }

  if (!machine) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-800 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl p-6 border border-slate-200 shadow-xl text-center space-y-4">
          <div className="w-12 h-12 bg-rose-50 text-rose-600 rounded-2xl flex items-center justify-center mx-auto border border-rose-200">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-lg font-bold text-slate-900">{loadError ? 'Unable to Load Asset' : 'Unregistered QR'}</h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            {loadError || <>Machine tag <code className="bg-slate-100 px-2 py-1 rounded text-amber-700 font-mono border border-slate-200">{machineId}</code> was not found in the factory registry.</>}
          </p>
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl transition cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{!user ? 'Sign in' : 'Back'}</span>
          </button>
        </div>
      </div>
    );
  }

  const isDown = machine.status === 'BREAKDOWN';
  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex flex-col p-4 sm:p-6 antialiased selection:bg-indigo-500 selection:text-white">
      {/* Mobile Top Header with Prominent History Button */}
      <div className="max-w-lg w-full mx-auto flex flex-wrap items-center justify-between py-3 border-b border-slate-200 mb-4 gap-2">
        {!user ? (
          <Link
            href={loginUrl}
            className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1.5 transition font-semibold"
          >
            <ArrowLeft className="w-4 h-4 text-slate-500" />
            <span>Sign in</span>
          </Link>
        ) : (
          <button
            type="button"
            onClick={handleBack}
            className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1.5 transition font-semibold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 text-slate-500" />
            <span>Back</span>
          </button>
        )}

        {/* Top Actions: History Button + Live Status */}
        {user && <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIsHistoryModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl text-xs font-bold shadow-xs transition active:scale-95 cursor-pointer"
            title="Inspect full asset maintenance and relocation history"
          >
            <History className="w-3.5 h-3.5" />
            <span>Asset History</span>
            {assetHistoryCount > 0 && (
              <span className="px-1.5 py-0.2 text-[10px] bg-white/20 rounded-full font-mono">
                {assetHistoryCount}
              </span>
            )}
          </button>

          <div className="hidden sm:flex items-center gap-1.5 bg-emerald-50 text-emerald-700 px-2 py-1 rounded-lg border border-emerald-200 text-[11px] font-bold">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
            <span>Live Floor Terminal</span>
          </div>
        </div>}
      </div>

      {/* Main Card */}
      <div className="max-w-lg w-full mx-auto bg-white rounded-3xl border border-slate-200 shadow-xl overflow-hidden">
        {/* Machine Identity Banner */}
        <div className="p-6 bg-gradient-to-br from-indigo-50/70 via-white to-slate-50 border-b border-slate-200 relative">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-600">
                SCANNED ASSET
              </div>
              <h1 className="text-2xl font-extrabold font-mono text-slate-900 mt-0.5 tracking-tight">
                {machine.id}
              </h1>
              <p className="text-sm font-bold text-indigo-700 mt-0.5">
                {machine.brand} • {machine.model}
              </p>
              <div className="flex items-center gap-1.5 mt-1.5">
                <span className="font-black uppercase tracking-wider bg-slate-900 text-white px-2 py-0.5 rounded text-[10px]">
                  {machine.unit || 'Unit 01'}
                </span>
                <span className="text-xs font-bold text-slate-700 truncate max-w-[200px]">
                  {machine.area || machine.department || 'Sewing Floor'}
                </span>
              </div>
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <span
                className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider ${
                  isDown
                    ? 'bg-rose-50 text-rose-700 border border-rose-200 urgent-pulse'
                    : machine.status === 'BUFFER'
                    ? 'bg-amber-50 text-amber-700 border border-amber-200'
                    : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                }`}
              >
                {machine.status}
              </span>
              {user && <button
                type="button"
                onClick={() => setIsHistoryModalOpen(true)}
                className="text-[11px] font-bold text-slate-500 hover:text-slate-800 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <History className="w-3 h-3" />
                <span>Timeline ({assetHistoryCount})</span>
              </button>}
            </div>
          </div>

          {/* Machine specs strip */}
          <div className="grid grid-cols-2 gap-2 mt-4 text-xs">
            <div className="bg-white p-2.5 rounded-xl border border-slate-200 shadow-2xs">
              <span className="text-[10px] text-slate-500 block font-medium">Class / Type</span>
              <span className="font-semibold text-slate-800 truncate block">
                {machine.typeName || machine.type}
              </span>
            </div>
            <div className="bg-white p-2.5 rounded-xl border border-slate-200 shadow-2xs">
              <span className="text-[10px] text-slate-500 block font-medium">Located Area</span>
              <span className="font-semibold text-emerald-700 flex items-center gap-1">
                <MapPin className="w-3 h-3 text-emerald-600" />
                {formatAssetLocation(machine, true)}
              </span>
            </div>
          </div>

          {machine.previousLine && (
            <div className="mt-2.5 p-2 rounded-xl bg-indigo-50/80 border border-indigo-200 text-[11px] flex items-center justify-between text-indigo-900">
              <div className="flex items-center gap-1.5 truncate">
                <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="text-slate-600">Held before:</span>
                <span className="font-semibold text-slate-900 truncate">{machine.previousLine} ({machine.previousStation || 'Station'})</span>
              </div>
              {machine.lastMovedAt && (
                <span className="text-[10px] text-slate-500 shrink-0 ml-2 font-mono">
                  {new Date(machine.lastMovedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Action Buttons: Breakdown / Line Changes | PPM | Unit Relocate */}
        <div className="flex flex-col gap-2.5 p-4 border-b border-slate-200 text-xs font-bold bg-slate-50">
          <button
            type="button"
            onClick={() => setActiveTab('report')}
            className={`w-full py-3 px-4 rounded-xl border-2 transition flex items-center justify-center gap-2 cursor-pointer ${
              activeTab === 'report'
                ? 'border-rose-600 text-white bg-rose-600 font-extrabold shadow-sm'
                : 'border-slate-200 text-slate-700 bg-white hover:bg-slate-100'
            }`}
          >
            <AlertTriangle className={`w-4 h-4 shrink-0 ${activeTab === 'report' ? 'text-white' : 'text-rose-600'}`} />
            <span>Breakdown / Line Changes</span>
          </button>
          <button
            type="button"
            onClick={() => void handleOpenPpmPage()}
            className={`w-full py-3 px-4 rounded-xl border-2 transition flex items-center justify-center gap-2 cursor-pointer ${
              activeTab === 'ppm'
                ? 'border-emerald-600 text-white bg-emerald-600 font-extrabold shadow-sm'
                : 'border-slate-200 text-slate-700 bg-white hover:bg-slate-100'
            }`}
          >
            <CalendarCheck className={`w-4 h-4 shrink-0 ${activeTab === 'ppm' ? 'text-white' : 'text-emerald-600'}`} />
            <span>PPM</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('relocate')}
            className={`w-full py-3 px-4 rounded-xl border-2 transition flex items-center justify-center gap-2 cursor-pointer ${
              activeTab === 'relocate'
                ? 'border-indigo-600 text-white bg-indigo-600 font-extrabold shadow-sm'
                : 'border-slate-200 text-slate-700 bg-white hover:bg-slate-100'
            }`}
          >
            <ArrowRightLeft className={`w-4 h-4 shrink-0 ${activeTab === 'relocate' ? 'text-white' : 'text-indigo-600'}`} />
            <span>Unit Relocate</span>
          </button>
        </div>

        {activeTab === 'report' && (
          <div className="fixed inset-0 z-[60] overflow-y-auto bg-slate-50">
            <main className="mx-auto min-h-screen w-full max-w-2xl space-y-4 p-4 sm:p-6">
              <header className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <button
                  type="button"
                  onClick={() => setActiveTab('home')}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-100"
                  aria-label="Back to scanned asset"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div className="min-w-0">
                  <h1 className="text-base font-extrabold text-slate-900">
                    {reportAction === 'breakdown' ? 'Book Breakdown Call' : 'Line Relocation'}
                  </h1>
                  <p className="truncate text-xs text-slate-500">{machine.id} · {machine.brand} {machine.model}</p>
                </div>
              </header>

              <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5" aria-label="QR asset action">

              <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1.5" role="tablist" aria-label="Breakdown and line change actions">
                <button
                  type="button"
                  role="tab"
                  aria-selected={reportAction === 'breakdown'}
                  onClick={() => setReportAction('breakdown')}
                  className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-xs font-bold transition ${reportAction === 'breakdown' ? 'bg-rose-600 text-white shadow-sm' : 'text-slate-600 hover:bg-white'}`}
                >
                  <AlertTriangle className="h-4 w-4" />
                  Book Breakdown
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={reportAction === 'line-change'}
                  onClick={() => setReportAction('line-change')}
                  className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-xs font-bold transition ${reportAction === 'line-change' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-white'}`}
                >
                  <ArrowRightLeft className="h-4 w-4" />
                  Line Relocate
                </button>
              </div>

              {reportAction === 'breakdown' ? (
                <form onSubmit={handleBreakdownSubmit} className="space-y-4">
                  {guestTicketId && (
                    <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900" role="status">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                      <span>Breakdown call <strong>{guestTicketId}</strong> booked successfully.</span>
                    </div>
                  )}

                  <div className="space-y-1">
                    <label htmlFor="qr-fault-type" className="block text-xs font-semibold text-slate-700">Fault or defect *</label>
                    <select id="qr-fault-type" value={faultType} onChange={(e) => setFaultType(e.target.value)} required className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-rose-500">
                      <option value="Skipping Stitches / Looper Timing Misalignment">Skipping Stitches / Looper Timing Misalignment</option>
                      <option value="Frequent Needle Breakage (Deflection / Feed clash)">Frequent Needle Breakage (Deflection / Feed clash)</option>
                      <option value="Thread Tension / Seam Puckering (Birdnesting)">Thread Tension / Seam Puckering (Birdnesting)</option>
                      <option value="Motor / Direct-Drive Controller Error Code">Motor / Direct-Drive Controller Error Code</option>
                      <option value="Oil Reservoir Leakage / Siphon Failure">Oil Reservoir Leakage / Siphon Failure</option>
                      <option value="Under-bed Thread Trimmer (UTT) / Cutter Jam">Under-bed Thread Trimmer (UTT) / Cutter Jam</option>
                      <option value="Severe Head Noise & Bearing Vibration">Severe Head Noise &amp; Bearing Vibration</option>
                      <option value="Other">Other / Describe in notes</option>
                    </select>
                  </div>

                  <fieldset className="space-y-2">
                    <legend className="text-xs font-semibold text-slate-700">Severity / production impact *</legend>
                    <div className="grid grid-cols-2 gap-2">
                      <label className={`flex cursor-pointer items-center gap-2 rounded-xl border p-3 text-xs font-bold ${urgency === 'CRITICAL' ? 'border-rose-400 bg-rose-50 text-rose-800 ring-1 ring-rose-300' : 'border-slate-200 bg-white text-slate-700'}`}>
                        <input type="radio" name="qr-breakdown-urgency" checked={urgency === 'CRITICAL'} onChange={() => setUrgency('CRITICAL')} />
                        Critical - line stopped
                      </label>
                      <label className={`flex cursor-pointer items-center gap-2 rounded-xl border p-3 text-xs font-bold ${urgency === 'WARNING' ? 'border-amber-400 bg-amber-50 text-amber-800 ring-1 ring-amber-300' : 'border-slate-200 bg-white text-slate-700'}`}>
                        <input type="radio" name="qr-breakdown-urgency" checked={urgency === 'WARNING'} onChange={() => setUrgency('WARNING')} />
                        Warning - still running
                      </label>
                    </div>
                  </fieldset>

                  <div className="space-y-1">
                    <label htmlFor="qr-breakdown-notes" className="block text-xs font-semibold text-slate-700">Issue details</label>
                    <textarea id="qr-breakdown-notes" value={faultNotes} onChange={(e) => setFaultNotes(e.target.value)} maxLength={1000} rows={3} placeholder="Describe the issue, when it started, and any relevant details..." className="w-full resize-y rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-rose-500" />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="qr-assign-technician" className="block text-xs font-semibold text-slate-700">Assign technician (optional)</label>
                    <select id="qr-assign-technician" value={selectedMechanic} onChange={(e) => setSelectedMechanic(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-rose-500">
                      <option value="">Send to mechanic queue</option>
                      {Object.entries(groupedMechanics).map(([unitGroup, techs]) => (
                        <optgroup key={unitGroup} label={unitGroup}>
                          {techs.map((technician, index) => (
                            <option key={`${technician.name}-${index}`} value={technician.name}>
                              {technician.name} ({technician.role || 'Mechanic'}) · {technician.unit || unitGroup}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    {availableMechanics.length === 0 && (
                      <p className="text-[11px] text-slate-500">No active technicians found; this report will go to the mechanic queue.</p>
                    )}
                  </div>

                  <button type="submit" disabled={isSubmitting} className="flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60">
                    <Wrench className="h-4 w-4" />
                    {isSubmitting ? 'Booking breakdown...' : 'Book Breakdown Call'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleRelocateSubmit} className="space-y-4">
                  <div className="rounded-xl border border-indigo-100 bg-indigo-50 p-3 text-xs text-indigo-900">
                    Current location: <strong>{machine.currentLine} · {machine.stationNo || 'Station not set'}</strong>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="qr-target-line" className="block text-xs font-semibold text-slate-700">Destination line *</label>
                    <select id="qr-target-line" value={targetLine} onChange={(e) => setTargetLine(e.target.value as FloorLine)} required className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500">
                      {Array.from({ length: 8 }, (_, index) => `Line ${String(index + 1).padStart(2, '0')}`).map((line) => <option key={line} value={line}>{line}</option>)}
                      <option value="Buffer Workshop">Buffer Workshop</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="qr-target-station" className="block text-xs font-semibold text-slate-700">Destination station *</label>
                    <input id="qr-target-station" type="text" value={targetStation} onChange={(e) => setTargetStation(e.target.value)} maxLength={80} required placeholder="e.g. Station 04" className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="qr-line-change-reason" className="block text-xs font-semibold text-slate-700">Reason for line change</label>
                    <textarea id="qr-line-change-reason" value={relocateReason} onChange={(e) => setRelocateReason(e.target.value)} maxLength={300} rows={3} placeholder="Enter the reason for moving this asset..." className="w-full resize-y rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500" />
                  </div>

                  <button type="submit" disabled={isSubmitting} className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60">
                    <ArrowRightLeft className="h-4 w-4" />
                    {isSubmitting ? 'Moving asset...' : 'Confirm Line Relocation'}
                  </button>
                </form>
              )}
            </section>
            </main>
          </div>
        )}

        {activeTab === 'ppm' && (
          <div className="fixed inset-0 z-[60] overflow-y-auto bg-slate-50">
            <main className="mx-auto min-h-screen w-full max-w-2xl space-y-4 p-4 sm:p-6">
              <header className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <button
                  type="button"
                  onClick={() => setActiveTab('home')}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-100"
                  aria-label="Back to scanned asset"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div className="min-w-0">
                  <h1 className="text-base font-extrabold text-slate-900">Preventive Maintenance</h1>
                  <p className="truncate text-xs text-slate-500">{machine.id} · {machine.brand} {machine.model}</p>
                </div>
              </header>

              {isLoadingPpmSchedule ? (
                <section className="flex flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                  <LoadingWaveMark size="md" />
                  <p className="text-xs font-semibold text-slate-600">Loading scheduled PPM...</p>
                </section>
              ) : activePpmSchedule ? (
                <>
                  <section className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-sm sm:p-5">
                    <div className="flex items-start gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                        <CalendarCheck className="h-5 w-5" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                          {currentMonthLabel} checklist
                        </p>
                        <h2 className="mt-0.5 text-sm font-bold text-slate-900">{activePpmSchedule.task}</h2>
                        <p className="mt-1 text-xs text-slate-500">
                          {activePpmSchedule.frequency} · Due {activePpmSchedule.nextDue}
                          {activePpmSchedule.assignedTo ? ` · Assigned to ${activePpmSchedule.assignedTo}` : ''}
                        </p>
                      </div>
                    </div>
                  </section>

                  <form onSubmit={handlePpmSubmit} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">Complete the maintenance checklist</h2>
                      <p className="mt-1 text-xs text-slate-500">Check each item after it has been inspected or serviced.</p>
                    </div>

                    <div className="space-y-2">
                      {currentPpmChecklist.map((activity, index) => {
                        const checked = checkedPpmActivities.includes(activity);
                        return (
                          <label key={activity} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 transition ${checked ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50 hover:bg-white'}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) => setCheckedPpmActivities((previous) => (
                                event.target.checked
                                  ? [...previous, activity]
                                  : previous.filter((item) => item !== activity)
                              ))}
                              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            />
                            <span className="flex-1 text-xs font-semibold text-slate-800">{activity}</span>
                            <span className="text-[10px] font-mono text-slate-400">{String(index + 1).padStart(2, '0')}</span>
                          </label>
                        );
                      })}
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="qr-ppm-performed-by" className="block text-xs font-semibold text-slate-700">Completed by</label>
                      <input
                        id="qr-ppm-performed-by"
                        type="text"
                        value={ppmPerformedBy}
                        onChange={(event) => setPpmPerformedBy(event.target.value)}
                        maxLength={120}
                        placeholder={user?.name || 'Technician name'}
                        className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="qr-ppm-notes" className="block text-xs font-semibold text-slate-700">Additional notes</label>
                      <textarea
                        id="qr-ppm-notes"
                        value={ppmNotes}
                        onChange={(event) => setPpmNotes(event.target.value)}
                        maxLength={1000}
                        rows={3}
                        placeholder="Add any observations or follow-up work..."
                        className="w-full resize-y rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting || !isPpmChecklistComplete}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {isSubmitting ? 'Saving checklist...' : `Complete PPM (${checkedPpmActivities.length}/${currentPpmChecklist.length})`}
                    </button>
                  </form>
                </>
              ) : completedThisMonth ? (
                <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-center" role="status">
                  <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
                  <h2 className="mt-2 text-sm font-bold text-emerald-900">PPM completed for {currentMonthLabel}</h2>
                  <p className="mt-1 text-xs text-emerald-800">{completedThisMonth.task} · Completed by {completedThisMonth.assignedTo || 'Technician'}</p>
                </section>
              ) : (
                <section className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center">
                  <CalendarCheck className="mx-auto h-8 w-8 text-slate-400" />
                  <h2 className="mt-3 text-sm font-bold text-slate-900">No active PPM schedule</h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-500">
                    Ask the Head Manager to schedule PPM for this machine in the PPM Scheduler. The checklist will appear here once it is scheduled.
                  </p>
                </section>
              )}
            </main>
          </div>
        )}

        {activeTab === 'relocate' && (
          <div className="fixed inset-0 z-[60] overflow-y-auto bg-slate-50">
            <main className="mx-auto min-h-screen w-full max-w-2xl space-y-4 p-4 sm:p-6">
              <header className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <button
                  type="button"
                  onClick={() => setActiveTab('home')}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-100"
                  aria-label="Back to scanned asset"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <div className="min-w-0">
                  <h1 className="text-base font-extrabold text-slate-900">Request Unit Relocation</h1>
                  <p className="truncate text-xs text-slate-500">{machine.id} · {machine.brand} {machine.model}</p>
                </div>
              </header>

              {unitRelocationRequestId ? (
                <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-center" role="status">
                  <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" />
                  <h2 className="mt-2 text-sm font-bold text-emerald-900">Request sent for approval</h2>
                  <p className="mt-1 text-xs text-emerald-800">
                    Request {unitRelocationRequestId} is pending review by the Head Mechanic Manager or Admin.
                  </p>
                  <p className="mt-2 text-xs text-emerald-800">
                    The asset will transfer to {targetUnit} only after one of them approves the request.
                  </p>
                </section>
              ) : pendingUnitRelocation ? (
                <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center" role="status">
                  <Clock className="mx-auto h-8 w-8 text-amber-600" />
                  <h2 className="mt-2 text-sm font-bold text-amber-900">Unit relocation request pending</h2>
                  <p className="mt-1 text-xs text-amber-800">
                    Request <span className="font-mono font-bold">{pendingUnitRelocation.id}</span> to move this asset from{' '}
                    <strong>{pendingUnitRelocation.currentUnit}</strong> to <strong>{pendingUnitRelocation.targetUnit}</strong> is awaiting approval.
                  </p>
                  {pendingUnitRelocation.requestedBy && (
                    <p className="mt-1 text-[11px] text-amber-700">
                      Requested by {pendingUnitRelocation.requestedBy}
                    </p>
                  )}
                </section>
              ) : (
                <form onSubmit={handleUnitRelocationRequest} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                  <div className="rounded-xl border border-indigo-100 bg-indigo-50 p-3 text-xs text-indigo-900">
                    Current unit: <strong>{machine.unit || 'UNIT - 1'}</strong>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-600">
                    Choose a destination unit. The request must be approved by a Head Mechanic Manager or Admin before the asset is transferred.
                  </p>

                  <div className="space-y-1">
                    <label htmlFor="qr-approval-target-unit" className="block text-xs font-semibold text-slate-700">Destination unit *</label>
                    <select
                      id="qr-approval-target-unit"
                      value={targetUnit}
                      onChange={(event) => setTargetUnit(event.target.value)}
                      required
                      className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="" disabled>Select a destination unit</option>
                      {FACTORY_UNITS
                        .filter((unit) => unit.id !== 'All Units' && !matchesUnit(machine.unit || 'UNIT - 1', unit.id))
                        .map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="qr-approval-unit-reason" className="block text-xs font-semibold text-slate-700">Reason for relocation</label>
                    <textarea
                      id="qr-approval-unit-reason"
                      value={relocateReason}
                      onChange={(event) => setRelocateReason(event.target.value)}
                      maxLength={300}
                      rows={3}
                      placeholder="Enter the reason for moving this asset..."
                      className="w-full resize-y rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <button type="submit" disabled={isSubmitting} className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60">
                    <ArrowRightLeft className="h-4 w-4" />
                    {isSubmitting ? 'Sending request...' : 'Request Unit Relocation'}
                  </button>
                </form>
              )}
            </main>
          </div>
        )}

      </div>

      {/* Asset Maintenance & Relocation History Modal */}
      {user && <><AssetHistoryModal
        machine={machine}
        isOpen={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
      />

      </>}
    </div>
  );
}

export default function MobileScanPage() {
  return (
    <Suspense
      fallback={<PageLoadingIndicator label="Loading Asset QR Record…" />}
    >
      <MobileScanContent />
    </Suspense>
  );
}

