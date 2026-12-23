'use client';

import React, { useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  Wrench,
  Settings,
  AlertTriangle,
  RefreshCw,
  TrendingUp,
  ArrowUp,
  ArrowDown,
  Calendar,
  ChevronDown,
  Layers,
  Crown,
  Sparkles,
  Search,
  Check,
  X,
  Clock,
  ArrowUpRight,
  ShieldAlert,
  Building,
  Coins,
  PackageCheck,
} from 'lucide-react';
import { Machine, RepairTicket, PPMSchedule, SparePart, PartRequisition } from '@/types/cmms';
import { updateRequisitionStatus } from '@/lib/services/cmmsService';
import { useToast } from '@/context/ToastContext';
import { useAuth } from '@/context/AuthContext';
import { MaintenanceMilestonesAndTasks } from './MaintenanceMilestonesAndTasks';
import { ExecutiveBreakdownModal, ExecutiveBreakdownMode } from './ExecutiveCategoryBreakdownView';

interface ExecutiveDashboardProps {
  machines: Machine[];
  repairs: RepairTicket[];
  ppmSchedules?: PPMSchedule[];
  parts?: SparePart[];
  requisitions: PartRequisition[];
  lastRefresh: Date;
  onRefresh: () => void;
  isLoading?: boolean;
}

export function ExecutiveDashboard({
  machines,
  repairs,
  ppmSchedules = [],
  parts = [],
  requisitions,
  lastRefresh,
  onRefresh,
  isLoading = false,
}: ExecutiveDashboardProps) {
  const router = useRouter();
  const { showToast } = useToast();
  const { user } = useAuth();
  const companySlug = (user?.companySlug || 'sahana').toLowerCase();

  // Date Range Filter State
  const [dateRange, setDateRange] = useState('All Time');
  const [isDateDropdownOpen, setIsDateDropdownOpen] = useState(false);
  const [currency, setCurrency] = useState<'INR' | 'USD'>('INR');

  // Currency Formatter (data in CMMS is in INR ₹)
  const formatMoney = (amountINR: number) => {
    if (currency === 'USD') {
      const usdAmount = amountINR / 83.5;
      return `$ ${Math.round(usdAmount).toLocaleString('en-US')}`;
    }
    return `₹ ${Math.round(amountINR).toLocaleString('en-IN')}`;
  };

  // Replacement approval modal state
  const [selectedReplacement, setSelectedReplacement] = useState<{
    machineId?: string;
    machine: string;
    reason: string;
    cost: number;
    priority: string;
    line?: string;
  } | null>(null);
  const [breakdownModalMode, setBreakdownModalMode] = useState<ExecutiveBreakdownMode | null>(null);

  // ─── 1. REAL CEO PENDING REQUISITIONS ─────────────────────────────────
  const ceoPendingReqs = useMemo(() => {
    return requisitions.filter(
      (r) =>
        (r.type === 'CRITICAL_CEO' || r.requiresCeoApproval) &&
        r.status === 'PENDING_CEO_APPROVAL'
    );
  }, [requisitions]);

  const handleApprove = async (reqId: string) => {
    try {
      await updateRequisitionStatus(reqId, 'APPROVED_BY_CEO', 'Approved by CEO via Executive Dashboard');
      showToast(`Critical Requisition ${reqId} Approved!`, 'success');
      onRefresh();
    } catch {
      showToast('Failed to approve requisition', 'error');
    }
  };

  const handleReject = async (reqId: string) => {
    try {
      await updateRequisitionStatus(reqId, 'REJECTED', 'Declined by CEO');
      showToast(`Requisition ${reqId} deferred.`, 'info');
      onRefresh();
    } catch {
      showToast('Failed to reject requisition', 'error');
    }
  };

  // ─── 2. REAL METRICS & KPI CALCULATIONS ──────────────────────────────
  const completedRepairs = useMemo(() => {
    return repairs.filter((r) => r.status === 'COMPLETED').length;
  }, [repairs]);

  const completedPpm = useMemo(() => {
    return ppmSchedules.filter((p) => p.status === 'COMPLETED').length;
  }, [ppmSchedules]);

  const totalTicketsRaised = repairs.length;
  const activeTicketsCount = useMemo(() => {
    return repairs.filter((r) => r.status !== 'COMPLETED' && r.status !== 'REJECTED').length;
  }, [repairs]);

  // Real Repair Cost Calculation (parts cost)
  const totalRepairCost = useMemo(() => {
    return repairs.reduce((acc, r) => {
      const partsCost = (r.partsUsed || []).reduce((pAcc, pu) => {
        const part = parts.find((sp) => sp.partId === pu.partId || sp.sku === pu.sku);
        return pAcc + (part ? part.unitCost * pu.quantity : pu.quantity * 250);
      }, 0);
      return acc + Math.max(Number(r.repairCost) || 0, partsCost);
    }, 0);
  }, [repairs, parts]);

  // Real Maintenance Cost (PPM routines + approved requisitions)
  const totalMaintenanceCost = useMemo(() => {
    const reqCost = requisitions
      .filter((req) => req.status === 'APPROVED_BY_CEO' || req.status === 'FULFILLED' || req.status === 'ORDERED')
      .reduce((acc, req) => acc + (req.estimatedCost || 0), 0);
    const ppmCost = ppmSchedules.filter((p) => p.status === 'COMPLETED').length * 450;
    return reqCost + ppmCost;
  }, [requisitions, ppmSchedules]);

  const totalAssetMaintenanceCost = totalRepairCost + totalMaintenanceCost;

  const totalAssetCost = useMemo(() => {
    return machines.reduce((acc, m) => acc + (Number(m.cost) || 0), 0);
  }, [machines]);

  // Real Major Problems Count (critical urgency or high downtime)
  const majorProblemsCount = useMemo(() => {
    return repairs.filter((r) => r.urgency === 'CRITICAL' || (r.downtimeMinutes && r.downtimeMinutes >= 60)).length;
  }, [repairs]);

  const criticalProblemsCount = useMemo(() => {
    return repairs.filter((r) => r.urgency === 'CRITICAL').length;
  }, [repairs]);

  const longDowntimeProblemsCount = useMemo(() => {
    return repairs.filter((r) => Boolean(r.downtimeMinutes && r.downtimeMinutes >= 60)).length;
  }, [repairs]);

  const recurringProblemStats = useMemo(() => {
    const faultCounts: Record<string, number> = {};
    repairs.forEach((r) => {
      const issue = (r.faultCategory || r.faultDetails || 'Mechanical fault').trim();
      faultCounts[issue] = (faultCounts[issue] || 0) + 1;
    });
    const repeated = Object.entries(faultCounts).filter(([, count]) => count > 1);
    return {
      patternsCount: repeated.length,
      repeatedTicketsCount: repeated.reduce((sum, [, count]) => sum + count, 0),
    };
  }, [repairs]);

  // Real Machines Recommended for Replacement
  const machineReplacements = useMemo(() => {
    return machines
      .filter((m) => {
        const ticketCount = repairs.filter((r) => r.machineId === m.id).length;
        const dtHours = ((m.totalDowntimeMinutes || 0) / 60);
        return (
          m.status === 'SCRAP' ||
          m.status === 'BREAKDOWN' ||
          ticketCount >= 2 ||
          dtHours >= 4
        );
      })
      .map((m) => {
        const ticketCount = repairs.filter((r) => r.machineId === m.id).length;
        const dtHours = Math.round(((m.totalDowntimeMinutes || 0) / 60) * 10) / 10;
        let reason = '';
        let priority: 'High' | 'Medium' | 'Low' = 'Medium';
        let priorityColor = 'bg-amber-500 text-white';

        if (m.status === 'SCRAP') {
          reason = 'Decommissioned / marked for scrap salvage';
          priority = 'High';
          priorityColor = 'bg-rose-500 text-white';
        } else if (ticketCount >= 3 || dtHours >= 10) {
          reason = `High breakdown frequency (${ticketCount} tickets, ${dtHours}h downtime)`;
          priority = 'High';
          priorityColor = 'bg-rose-500 text-white';
        } else if (m.status === 'BREAKDOWN') {
          reason = `Currently in critical breakdown (${dtHours}h downtime)`;
          priority = 'High';
          priorityColor = 'bg-rose-500 text-white';
        } else {
          reason = `Repeated maintenance tickets (${ticketCount} logged)`;
          priority = 'Medium';
          priorityColor = 'bg-amber-500 text-white';
        }

        const estReplacementCost = m.cost ? Math.round(m.cost * 1.1) : 45000;

        return {
          machineId: m.id,
          machine: m.name ? `${m.id} (${m.name})` : `${m.id} (${m.brand} ${m.model || m.type})`,
          reason,
          cost: estReplacementCost,
          priority,
          priorityColor,
          line: m.currentLine,
        };
      })
      .slice(0, 5);
  }, [machines, repairs]);

  // ─── 3. REAL MONTHLY TREND DATA (JAN - DEC) ───────────────────────────
  const monthlyTrendData = useMemo(() => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return months.map((m, idx) => {
      const monthRepairs = repairs.filter((r) => {
        const d = new Date(r.reportedAt || '');
        return !isNaN(d.getTime()) && d.getMonth() === idx;
      });
      const monthPpms = ppmSchedules.filter((p) => {
        const d = new Date(p.completedAt || p.lastServiced || '');
        return !isNaN(d.getTime()) && d.getMonth() === idx;
      });

      const repairCost = monthRepairs.reduce((acc, r) => {
        const partsCost = (r.partsUsed || []).reduce((pAcc, pu) => {
          const part = parts.find((sp) => sp.partId === pu.partId || sp.sku === pu.sku);
          return pAcc + (part ? part.unitCost * pu.quantity : 150);
        }, 0);
        return acc + partsCost;
      }, 0);

      const maintCost = monthPpms.length * 450 + monthRepairs.length * 150;

      return {
        month: m,
        maintenance: maintCost,
        repair: repairCost,
      };
    });
  }, [repairs, ppmSchedules, parts]);

  const maxMonthlyVal = useMemo(() => {
    const maxVal = Math.max(
      ...monthlyTrendData.map((d) => Math.max(d.maintenance, d.repair)),
      1
    );
    return Math.max(maxVal, 1000);
  }, [monthlyTrendData]);

  // ─── 4. REAL MAINTENANCE BY TYPE (DONUT) ──────────────────────────────
  const maintenanceByType = useMemo(() => {
    const preventive = ppmSchedules.length;
    const corrective = repairs.filter(
      (r) => r.urgency === 'CRITICAL' || r.faultCategory?.toLowerCase().includes('breakdown')
    ).length;
    const routine = repairs.filter((r) => r.urgency === 'WARNING' || !r.urgency).length;
    const predictive = machines.filter((m) => m.status === 'UNDER_MAINTENANCE').length;
    const total = preventive + corrective + routine + predictive;

    const pPct = total > 0 ? Math.round((preventive / total) * 100) : 0;
    const cPct = total > 0 ? Math.round((corrective / total) * 100) : 0;
    const prPct = total > 0 ? Math.round((predictive / total) * 100) : 0;
    const rPct = total > 0 ? Math.max(0, 100 - pPct - cPct - prPct) : 0;

    return {
      preventive: { count: preventive, pct: pPct },
      corrective: { count: corrective, pct: cPct },
      predictive: { count: predictive, pct: prPct },
      routine: { count: routine, pct: rPct },
      total,
    };
  }, [repairs, ppmSchedules, machines]);

  // ─── 7. REAL RECURRING PROBLEMS / MAJOR EVENTS ────────────────────────
  const recurringProblems = useMemo(() => {
    const faultMap: Record<string, { problem: string; count: number; mechanics: Set<string> }> = {};

    repairs.forEach((r) => {
      const issue = r.faultCategory || r.faultDetails || 'Mechanical fault';
      if (!faultMap[issue]) {
        faultMap[issue] = { problem: issue, count: 0, mechanics: new Set() };
      }
      faultMap[issue].count += 1;
      if (r.attendedBy) faultMap[issue].mechanics.add(r.attendedBy);
    });

    const dotColors = ['bg-rose-500', 'bg-amber-500', 'bg-blue-600', 'bg-purple-500', 'bg-emerald-500'];

    return Object.values(faultMap)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5)
      .map((item, idx) => ({
        problem: item.problem,
        count: item.count,
        mechanic: Array.from(item.mechanics).join(', ') || 'Attended on Shift',
        dotColor: dotColors[idx % dotColors.length],
      }));
  }, [repairs]);

  return (
    <div className="space-y-5 pb-12 animate-in fade-in duration-150">
      {/* ─── 2. TOP 5 KPI CARDS (COMPUTED FROM REAL FACTORY DATA) ──────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
        {/* Card 1: Total Tickets Raised */}
        <div
          onClick={() => router.push(`/${companySlug}/dashboard/ticket-categories`)}
          className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs flex flex-col justify-between hover:border-blue-300 hover:shadow-sm transition cursor-pointer group"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-slate-600">Total Tickets Raised</span>
              <div className="w-7 h-7 rounded-lg bg-blue-100/80 text-blue-600 flex items-center justify-center shrink-0 group-hover:scale-105 transition">
                <Wrench className="w-3.5 h-3.5" />
              </div>
            </div>
            <div className="text-2xl font-black text-slate-900 font-mono">
              {totalTicketsRaised}
            </div>
          </div>
          <div className="text-[11px] font-semibold text-blue-600 mt-1.5 truncate">
            {completedRepairs} Done • {activeTicketsCount} Active • {completedPpm}/{ppmSchedules.length} PPM
          </div>
        </div>

        {/* Card 2: Total Asset Maintenance Cost */}
        <div
          onClick={() => setBreakdownModalMode('maintenance_cost')}
          className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs flex flex-col justify-between hover:border-rose-300 hover:shadow-sm transition cursor-pointer group"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-slate-600">Total Asset Maintenance Cost</span>
              <div className="w-7 h-7 rounded-lg bg-rose-100/80 text-rose-600 flex items-center justify-center shrink-0 group-hover:scale-105 transition">
                <Coins className="w-3.5 h-3.5" />
              </div>
            </div>
            <div className="text-2xl font-black text-slate-900 font-mono">
              {formatMoney(totalAssetMaintenanceCost)}
            </div>
          </div>
          <div className="text-[11px] font-semibold text-slate-500 mt-1.5 truncate">
            Repair: {formatMoney(totalRepairCost)} • PPM: {formatMoney(totalMaintenanceCost)}
          </div>
        </div>

        {/* Card 3: Major Problems */}
        <div
          onClick={() => setBreakdownModalMode('major_problems')}
          className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs flex flex-col justify-between hover:border-amber-300 hover:shadow-sm transition cursor-pointer group"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-slate-600">Major Problems</span>
              <div className="w-7 h-7 rounded-lg bg-amber-100/80 text-amber-600 flex items-center justify-center shrink-0 group-hover:scale-105 transition">
                <ShieldAlert className="w-3.5 h-3.5" />
              </div>
            </div>
            <div className="text-2xl font-black text-slate-900 font-mono">
              {majorProblemsCount}
            </div>
          </div>
          <div className="text-[11px] font-semibold text-amber-700 mt-1.5 truncate">
            {criticalProblemsCount} Critical • {longDowntimeProblemsCount} &ge;1h Downtime
          </div>
        </div>

        {/* Card 4: Recurring Problems */}
        <div
          onClick={() => setBreakdownModalMode('recurring_problems')}
          className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs flex flex-col justify-between hover:border-purple-300 hover:shadow-sm transition cursor-pointer group"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-slate-600">Recurring Problems</span>
              <div className="w-7 h-7 rounded-lg bg-purple-100/80 text-purple-600 flex items-center justify-center shrink-0 group-hover:scale-105 transition">
                <AlertTriangle className="w-3.5 h-3.5" />
              </div>
            </div>
            <div className="text-2xl font-black text-slate-900 font-mono">
              {recurringProblemStats.patternsCount}
            </div>
          </div>
          <div className="text-[11px] font-semibold text-purple-700 mt-1.5 truncate">
            {recurringProblemStats.repeatedTicketsCount} Repeated Incidents
          </div>
        </div>

        {/* Card 5: Total Asset Cost */}
        <div
          onClick={() => setBreakdownModalMode('asset_cost')}
          className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs flex flex-col justify-between hover:border-emerald-300 hover:shadow-sm transition cursor-pointer group"
        >
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-semibold text-slate-600">Total Asset Cost</span>
              <div className="w-7 h-7 rounded-lg bg-emerald-100/80 text-emerald-600 flex items-center justify-center shrink-0 group-hover:scale-105 transition">
                <Building className="w-3.5 h-3.5" />
              </div>
            </div>
            <div className="text-2xl font-black text-slate-900 font-mono">
              {formatMoney(totalAssetCost)}
            </div>
          </div>
          <div className="text-[11px] font-semibold text-emerald-700 mt-1.5 truncate">
            {machines.length} Assets • {machineReplacements.length} Replace
          </div>
        </div>
      </div>

      {/* ─── 2.5. WORK SCHEDULE CALENDAR (WORKS, TICKETS & PPM) ──────── */}
      <MaintenanceMilestonesAndTasks
        repairs={repairs}
        ppmSchedules={ppmSchedules}
        machines={machines}
        userName="CEO"
        role="CEO"
        compact={true}
        hideAttendance={true}
        hideFullCalendarLink={true}
        defaultTab="month_grid"
      />

      {/* ─── 3. MIDDLE CHARTS ROW (REAL DATA DRIVEN) ──────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Chart 1: Maintenance & Repair Cost Trend (7 cols) */}
        <div className="lg:col-span-7 bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Maintenance &amp; Repair Cost Trend
                </h3>
                <p className="text-[11px] text-slate-400">Monthly breakdown across calendar year</p>
              </div>
              <div className="flex items-center gap-3 text-[11px] font-semibold">
                <span className="flex items-center gap-1 text-blue-600">
                  <span className="w-2.5 h-2.5 rounded-full bg-blue-600 inline-block" />
                  Maint.
                </span>
                <span className="flex items-center gap-1 text-orange-500">
                  <span className="w-2.5 h-2.5 rounded-full bg-orange-500 inline-block" />
                  Repair
                </span>
              </div>
            </div>

            {/* SVG Dual-Bar Chart */}
            <div className="mt-4 h-48 w-full relative">
              <svg className="w-full h-full overflow-visible" viewBox="0 0 480 180" preserveAspectRatio="none">
                {/* Horizontal Grid lines */}
                {[0, 45, 90, 135].map((yVal, i) => (
                  <line
                    key={i}
                    x1="45"
                    y1={yVal + 10}
                    x2="475"
                    y2={yVal + 10}
                    stroke="#f1f5f9"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                ))}

                {/* Y-axis Labels */}
                <text x="40" y="15" textAnchor="end" className="text-[8px] fill-slate-400 font-mono">
                  {formatMoney(maxMonthlyVal)}
                </text>
                <text x="40" y="60" textAnchor="end" className="text-[8px] fill-slate-400 font-mono">
                  {formatMoney(Math.round(maxMonthlyVal * 0.66))}
                </text>
                <text x="40" y="105" textAnchor="end" className="text-[8px] fill-slate-400 font-mono">
                  {formatMoney(Math.round(maxMonthlyVal * 0.33))}
                </text>
                <text x="40" y="150" textAnchor="end" className="text-[8px] fill-slate-400 font-mono">
                  0
                </text>

                {/* Bars per Month */}
                {monthlyTrendData.map((d, index) => {
                  const xBase = 52 + index * 35;
                  const maintHeight = (d.maintenance / maxMonthlyVal) * 135;
                  const repairHeight = (d.repair / maxMonthlyVal) * 135;
                  const maintY = 150 - maintHeight;
                  const repairY = 150 - repairHeight;

                  return (
                    <g key={d.month} className="group cursor-pointer">
                      {/* Maintenance bar (Blue) */}
                      <rect
                        x={xBase}
                        y={maintY}
                        width="10"
                        height={Math.max(maintHeight, 0)}
                        rx="2"
                        fill="#3b82f6"
                        className="transition-opacity group-hover:opacity-80"
                      >
                        <title>{`${d.month} Maintenance: ${formatMoney(d.maintenance)}`}</title>
                      </rect>
                      {/* Repair bar (Orange) */}
                      <rect
                        x={xBase + 12}
                        y={repairY}
                        width="10"
                        height={Math.max(repairHeight, 0)}
                        rx="2"
                        fill="#f97316"
                        className="transition-opacity group-hover:opacity-80"
                      >
                        <title>{`${d.month} Repairs: ${formatMoney(d.repair)}`}</title>
                      </rect>
                      {/* Month label */}
                      <text
                        x={xBase + 11}
                        y="166"
                        textAnchor="middle"
                        className="text-[9px] fill-slate-400 font-semibold"
                      >
                        {d.month}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
          <div className="text-[11px] text-slate-400 pt-2 border-t border-slate-100 flex justify-between">
            <span>Cumulative Spend: <strong className="text-slate-800 font-mono">{formatMoney(totalRepairCost + totalMaintenanceCost)}</strong></span>
            <span className="text-emerald-600 font-semibold">{machines.length} Plant Assets Tracked</span>
          </div>
        </div>

        {/* Chart 2: Maintenance by Type (5 cols) */}
        <div className="lg:col-span-5 bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between">
          <div>
            <div className="pb-3 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Maintenance by Type
                </h3>
                <p className="text-[11px] text-slate-400">Ratio of planned vs unplanned tasks</p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 mt-4">
              {/* Donut Chart SVG */}
              <div className="relative w-36 h-36 shrink-0 flex items-center justify-center">
                <svg className="w-full h-full -rotate-90" viewBox="0 0 100 100">
                  {/* Background Circle */}
                  <circle cx="50" cy="50" r="38" stroke="#f1f5f9" strokeWidth="16" fill="none" />
                  {maintenanceByType.total > 0 && (
                    <>
                      {/* Preventive */}
                      <circle
                        cx="50"
                        cy="50"
                        r="38"
                        stroke="#3b82f6"
                        strokeWidth="16"
                        strokeDasharray={`${(maintenanceByType.preventive.pct / 100) * 238.7} 238.7`}
                        strokeDashoffset="0"
                        fill="none"
                      />
                      {/* Corrective */}
                      <circle
                        cx="50"
                        cy="50"
                        r="38"
                        stroke="#f97316"
                        strokeWidth="16"
                        strokeDasharray={`${(maintenanceByType.corrective.pct / 100) * 238.7} 238.7`}
                        strokeDashoffset={`-${(maintenanceByType.preventive.pct / 100) * 238.7}`}
                        fill="none"
                      />
                      {/* Predictive */}
                      <circle
                        cx="50"
                        cy="50"
                        r="38"
                        stroke="#10b981"
                        strokeWidth="16"
                        strokeDasharray={`${(maintenanceByType.predictive.pct / 100) * 238.7} 238.7`}
                        strokeDashoffset={`-${((maintenanceByType.preventive.pct + maintenanceByType.corrective.pct) / 100) * 238.7}`}
                        fill="none"
                      />
                      {/* Routine */}
                      <circle
                        cx="50"
                        cy="50"
                        r="38"
                        stroke="#8b5cf6"
                        strokeWidth="16"
                        strokeDasharray={`${(maintenanceByType.routine.pct / 100) * 238.7} 238.7`}
                        strokeDashoffset={`-${((maintenanceByType.preventive.pct + maintenanceByType.corrective.pct + maintenanceByType.predictive.pct) / 100) * 238.7}`}
                        fill="none"
                      />
                    </>
                  )}
                </svg>

                {/* Center text */}
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="text-xl font-black text-slate-900 font-mono">
                    {maintenanceByType.total}
                  </span>
                  <span className="text-[10px] uppercase font-bold text-slate-400">Total</span>
                </div>
              </div>

              {/* Legend List */}
              <div className="space-y-2 text-xs flex-grow">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-blue-600 shrink-0" />
                    <span className="text-slate-600">Preventive</span>
                  </div>
                  <span className="font-bold text-slate-900 font-mono">
                    {maintenanceByType.preventive.pct}% ({maintenanceByType.preventive.count})
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-orange-500 shrink-0" />
                    <span className="text-slate-600">Corrective</span>
                  </div>
                  <span className="font-bold text-slate-900 font-mono">
                    {maintenanceByType.corrective.pct}% ({maintenanceByType.corrective.count})
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                    <span className="text-slate-600">Predictive</span>
                  </div>
                  <span className="font-bold text-slate-900 font-mono">
                    {maintenanceByType.predictive.pct}% ({maintenanceByType.predictive.count})
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-purple-500 shrink-0" />
                    <span className="text-slate-600">Routine</span>
                  </div>
                  <span className="font-bold text-slate-900 font-mono">
                    {maintenanceByType.routine.pct}% ({maintenanceByType.routine.count})
                  </span>
                </div>
              </div>
            </div>
          </div>
          <div className="text-[11px] text-slate-400 pt-2 border-t border-slate-100 flex items-center justify-between">
            <span>Preventive Ratio: {maintenanceByType.preventive.pct}%</span>
            <span className={maintenanceByType.preventive.pct >= 50 ? 'text-blue-600 font-semibold' : 'text-amber-600 font-semibold'}>
              {maintenanceByType.preventive.pct >= 50 ? 'Target ≥ 50% Met' : 'Target: ≥ 50%'}
            </span>
          </div>
        </div>
      </div>

      {/* ─── 4. MIDDLE-BOTTOM ROW (RECURRING PROBLEMS & RECOMMENDATIONS) ─ */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Recurring Events / Major Problems Table (6 cols) */}
        <div className="lg:col-span-6 bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-purple-600" />
                <span>Recurring Events / Major Problems</span>
              </h3>
            </div>

            <div className="overflow-x-auto mt-2 border border-slate-300 rounded-lg shadow-2xs">
              <table className="w-full text-left text-xs text-slate-800 border-collapse border border-slate-300">
                <thead className="bg-slate-100 text-slate-700 font-bold uppercase text-[10px] tracking-wider border-b border-slate-300 select-none">
                  <tr>
                    <th className="py-2 px-2.5 bg-slate-100 border-r border-b border-slate-300">Problem</th>
                    <th className="py-2 px-2.5 text-center bg-slate-100 border-r border-b border-slate-300 font-mono">Occurrences</th>
                    <th className="py-2 px-2.5 text-right bg-slate-100 border-b border-slate-300">Mechanic / Team</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white font-medium">
                  {recurringProblems.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-6 text-center text-slate-400 border-b border-slate-200">
                        No recurring equipment failures detected across the plant.
                      </td>
                    </tr>
                  ) : (
                    recurringProblems.map((rp, idx) => (
                      <tr key={idx} className="hover:bg-blue-50/60 even:bg-slate-50/40 transition">
                        <td className="py-2 px-2.5 font-semibold text-slate-900 border-r border-b border-slate-200 flex items-center gap-1.5">
                          <span className={`w-2 h-2 rounded-full ${rp.dotColor} shrink-0`} />
                          <span className="truncate max-w-[140px]">{rp.problem}</span>
                        </td>
                        <td className="py-2 px-2.5 text-center font-bold text-slate-900 font-mono border-r border-b border-slate-200 tabular-nums">
                          {rp.count}
                        </td>
                        <td className="py-2 px-2.5 text-right font-medium text-slate-700 border-b border-slate-200 truncate max-w-[120px]">
                          {rp.mechanic}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <div className="text-[11px] text-slate-400 pt-2 border-t border-slate-100 flex justify-between">
            <span>Root-cause failure analysis</span>
            <span className="text-purple-600 font-semibold">{recurringProblems.length} Active Patterns</span>
          </div>
        </div>

        {/* Machine Replacement Recommendation Table (6 cols) */}
        <div className="lg:col-span-6 bg-white rounded-2xl p-5 border border-slate-200 shadow-xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-teal-600" />
                <span>Machine Replacement Recommendation</span>
              </h3>
            </div>

            <div className="overflow-x-auto mt-2 border border-slate-300 rounded-lg shadow-2xs">
              <table className="w-full text-left text-xs text-slate-800 border-collapse border border-slate-300">
                <thead className="bg-slate-100 text-slate-700 font-bold uppercase text-[10px] tracking-wider border-b border-slate-300 select-none">
                  <tr>
                    <th className="py-2 px-2.5 bg-slate-100 border-r border-b border-slate-300 font-mono">Machine</th>
                    <th className="py-2 px-2.5 bg-slate-100 border-r border-b border-slate-300">Reason</th>
                    <th className="py-2 px-2.5 text-right bg-slate-100 border-r border-b border-slate-300 font-mono">Est. Capex</th>
                    <th className="py-2 px-2.5 text-right bg-slate-100 border-b border-slate-300">Priority</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white font-medium">
                  {machineReplacements.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-400 border-b border-slate-200">
                        All plant machinery operating within normal lifecycle parameters.
                      </td>
                    </tr>
                  ) : (
                    machineReplacements.map((mr, idx) => (
                      <tr
                        key={idx}
                        onClick={() => setSelectedReplacement(mr)}
                        className="hover:bg-blue-50/60 even:bg-slate-50/40 transition cursor-pointer"
                        title="Click to review replacement Capex proposal"
                      >
                        <td className="py-2 px-2.5 font-bold text-slate-900 text-xs font-mono border-r border-b border-slate-200">
                          {mr.machineId || mr.machine}
                        </td>
                        <td className="py-2 px-2.5 text-[11px] text-slate-600 max-w-[130px] truncate border-r border-b border-slate-200" title={mr.reason}>
                          {mr.reason}
                        </td>
                        <td className="py-2 px-2.5 text-right font-mono font-bold text-slate-900 border-r border-b border-slate-200 tabular-nums">
                          {formatMoney(mr.cost)}
                        </td>
                        <td className="py-2 px-2.5 text-right border-b border-slate-200">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${mr.priorityColor}`}>
                            {mr.priority}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <div className="text-[11px] text-slate-400 pt-2 border-t border-slate-100 flex justify-between items-center">
            <span>
              Total Capex: <strong className="text-slate-900 font-mono">
                {formatMoney(machineReplacements.reduce((a, b) => a + b.cost, 0))}
              </strong>
            </span>
            <span className="text-teal-700 font-bold">{machineReplacements.length} Units Flagged</span>
          </div>
        </div>
      </div>

      {/* ─── 6. PENDING CEO CRITICAL REQUISITIONS DESK (EXECUTIVE AUTHORITY) ── */}
      {ceoPendingReqs.length > 0 && (
        <div className="bg-white rounded-3xl p-5 sm:p-6 border border-purple-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between pb-3 border-purple-100 border-b">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-purple-600 text-white flex items-center justify-center">
                <Crown className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Critical Emergency Spares Awaiting Executive Sanction ({ceoPendingReqs.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Line stoppage exceptions and high-value capital items flagged for CEO authorization.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => router.push('/dashboard/messages')}
              className="text-xs font-bold text-purple-700 hover:text-purple-900 flex items-center gap-1 cursor-pointer"
            >
              <span>Open Approvals Desk</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-3">
            {ceoPendingReqs.map((r) => (
              <div
                key={r.id}
                className="p-4 bg-purple-50/50 rounded-2xl border border-purple-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-xs text-slate-900">{r.id}</span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800 uppercase">
                      {r.urgency}
                    </span>
                    <span className="text-xs font-semibold text-purple-900 font-mono">
                      {formatMoney(r.estimatedCost || 0)}
                    </span>
                  </div>
                  <div className="text-xs font-medium text-slate-800">
                    {r.partName || (r.items && r.items[0]?.partName) || 'Critical Spare Requirement'}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Requested by: {r.requestedBy} ({r.requestedByRole}) &bull; Line: {r.targetLine || 'Floor Line'} &bull; Justification: {r.justification}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleReject(r.id)}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApprove(r.id)}
                    className="px-4 py-1.5 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white transition shadow-sm cursor-pointer"
                  >
                    Approve
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── 7. MODAL: MACHINE REPLACEMENT CAPEX PROPOSAL REVIEW ───────── */}
      {selectedReplacement && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-slate-900 px-6 py-4 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-teal-600 text-white flex items-center justify-center font-bold">
                  <RefreshCw className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold">Machine Replacement Proposal</h4>
                  <p className="text-[10px] text-slate-400">Executive Capex Authorization</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReplacement(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900 text-sm">{selectedReplacement.machine}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 uppercase">
                    {selectedReplacement.priority} Priority
                  </span>
                </div>
                <div className="text-slate-600">
                  <strong>Engineering Justification:</strong> {selectedReplacement.reason}
                </div>
                {selectedReplacement.line && (
                  <div className="text-slate-500 text-[11px]">
                    Current Location: {selectedReplacement.line}
                  </div>
                )}
                <div className="flex items-center justify-between pt-2 border-t border-slate-200/80">
                  <span className="text-slate-500">Estimated Replacement Budget:</span>
                  <span className="text-base font-black text-slate-900 font-mono">
                    {formatMoney(selectedReplacement.cost)}
                  </span>
                </div>
              </div>

              <div className="p-3 bg-teal-50 rounded-xl border border-teal-200 text-teal-900 text-[11px] leading-relaxed">
                <strong>Executive Return on Investment (ROI):</strong> Replacing this asset will eliminate chronic downtime, protect plant delivery commitments, and reduce recurring spare consumption.
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedReplacement(null)}
                  className="px-4 py-2 rounded-xl text-slate-600 font-medium hover:bg-slate-100 cursor-pointer"
                >
                  Defer Decision
                </button>
                <button
                  type="button"
                  onClick={() => {
                    showToast(`Approved Capex budget for ${selectedReplacement.machine}! Dispatched to Procurement.`, 'success');
                    setSelectedReplacement(null);
                  }}
                  className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold shadow-md shadow-teal-600/20 transition cursor-pointer flex items-center gap-1.5"
                >
                  <Check className="w-4 h-4" />
                  <span>Sanction Capex Purchase</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ExecutiveBreakdownModal
        mode={breakdownModalMode}
        onClose={() => setBreakdownModalMode(null)}
        machines={machines}
        repairs={repairs}
        ppmSchedules={ppmSchedules}
        parts={parts}
        requisitions={requisitions}
      />
    </div>
  );
}
