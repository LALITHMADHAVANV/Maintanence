'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Wrench,
  Armchair,
  Zap,
  Truck,
  LayoutGrid,
  Search,
  Layers,
  X,
} from 'lucide-react';
import type {
  AssetCategory,
  Machine,
  PPMSchedule,
  PartRequisition,
  RepairTicket,
  SparePart,
} from '@/types/cmms';
import {
  subscribeMachines,
  subscribeRepairs,
  subscribePPMSchedules,
  subscribeParts,
  subscribeRequisitions,
  fetchMachinesOnce,
  fetchRepairsOnce,
  fetchPPMSchedulesOnce,
  fetchPartsOnce,
  fetchRequisitionsOnce,
} from '@/lib/services/cmmsService';
import { useAuth } from '@/context/AuthContext';
import { useNav } from '@/context/NavContext';
import { normalizeRole } from '@/lib/constants/roles';
import { getUserScopedUnit, matchesUnit } from '@/lib/constants/units';

export type ExecutiveBreakdownMode =
  | 'tickets'
  | 'maintenance_cost'
  | 'major_problems'
  | 'recurring_problems'
  | 'asset_cost'
  | 'open_tickets'
  | 'on_schedule'
  | 'at_risk'
  | 'overdue'
  | 'resolved';

type MainCategory = 'MACHINE' | 'FURNITURE' | 'UTILITY' | 'VEHICLE' | 'APPLIANCE';

function mapToMainCategory(cat?: AssetCategory | string): MainCategory {
  if (!cat || cat === 'MACHINE') return 'MACHINE';
  if (cat === 'FURNITURE' || cat === 'TABLE' || cat === 'CHAIR') return 'FURNITURE';
  if (cat === 'VEHICLE') return 'VEHICLE';
  if (cat === 'APPLIANCE') return 'APPLIANCE';
  return 'UTILITY';
}

const ASSET_CATEGORY_CONFIG: {
  id: MainCategory;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeClass: string;
  ringClass: string;
}[] = [
  {
    id: 'MACHINE',
    label: 'Sewing & Industrial Machinery',
    icon: Wrench,
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    ringClass: 'border-indigo-500 bg-indigo-50/40 ring-1 ring-indigo-500',
  },
  {
    id: 'FURNITURE',
    label: 'Furniture & Workstations',
    icon: Armchair,
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    ringClass: 'border-amber-500 bg-amber-50/40 ring-1 ring-amber-500',
  },
  {
    id: 'UTILITY',
    label: 'Utilities, Lights & Fans',
    icon: Zap,
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    ringClass: 'border-emerald-500 bg-emerald-50/40 ring-1 ring-emerald-500',
  },
  {
    id: 'VEHICLE',
    label: 'Vehicles & Transport',
    icon: Truck,
    badgeClass: 'bg-purple-50 text-purple-700 border-purple-200',
    ringClass: 'border-purple-500 bg-purple-50/40 ring-1 ring-purple-500',
  },
  {
    id: 'APPLIANCE',
    label: 'Appliances',
    icon: LayoutGrid,
    badgeClass: 'bg-sky-50 text-sky-700 border-sky-200',
    ringClass: 'border-sky-500 bg-sky-50/40 ring-1 ring-sky-500',
  },
];

const DEFAULT_FAULT_MATCHERS: { key: string; matchers: string[] }[] = [
  { key: 'Skipping Stitches / Looper Timing', matchers: ['skipping', 'looper'] },
  { key: 'Frequent Needle Breakage', matchers: ['needle'] },
  { key: 'Thread Tension / Birdnesting', matchers: ['thread', 'tension', 'birdnesting'] },
  { key: 'Motor / Electrical Error', matchers: ['motor', 'electrical', 'circuit', 'phase', 'overload'] },
  { key: 'Oil Reservoir Leakage', matchers: ['oil', 'lubrication', 'siphon'] },
  { key: 'UTT / Cutter Jam', matchers: ['cutter', 'utt', 'trimmer', 'jam'] },
  { key: 'Head Noise & Bearing Vibration', matchers: ['noise', 'bearing', 'vibration'] },
  { key: 'Mechanical Fault', matchers: ['mechanical', 'breakdown', 'line rebalancing'] },
  { key: 'Utility / Lighting / Fan Fault', matchers: ['steam', 'compressor', 'led', 'lamp', 'fan', 'duct', 'pressure'] },
  { key: 'Furniture / Table / Chair Fault', matchers: ['table', 'chair', 'castor', 'lumbar', 'gas-lift', 'laminate'] },
  { key: 'Preventive Maintenance (PPM)', matchers: ['ppm', 'preventive', 'overhaul', 'routine'] },
];

function resolveFaultCategoryLabel(rawFault?: string | null): string {
  const clean = (rawFault || '').trim();
  if (!clean) return 'Mechanical Fault';
  const lower = clean.toLowerCase();
  const matched = DEFAULT_FAULT_MATCHERS.find((cat) =>
    cat.matchers.some((m) => lower.includes(m))
  );
  return matched ? matched.key : clean;
}

function formatINR(amount: number): string {
  return `₹ ${Math.round(amount).toLocaleString('en-IN')}`;
}

function resolveAssetTypeLabel(machine?: Machine, fallbackType?: string): string {
  const raw = (machine?.typeName || machine?.type || fallbackType || '').trim();
  return raw || 'Unclassified';
}

type AbcClass = 'A' | 'B' | 'C';

interface BreakdownRow {
  id: string;
  assetCategory: MainCategory;
  assetType: string;
  machineId: string;
  assetName: string;
  middleText: string;
  lineUnit: string;
  technician: string;
  amount: number;
  abcCostBasis: number;
  statusTag: string;
  urgencyTag?: string;
  downtimeMinutes?: number;
  sortDate: number;
}

const MODE_META: Record<
  ExecutiveBreakdownMode,
  {
    listTitle: string;
    emptyText: string;
    unitLabel: string;
    isMoney: boolean;
    filters: { id: string; label: string }[];
  }
> = {
  tickets: {
    listTitle: 'Tickets List',
    emptyText: 'No breakdown tickets match the selected category filter.',
    unitLabel: 'tickets',
    isMoney: false,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'OPEN', label: 'Open' },
      { id: 'COMPLETED', label: 'Completed' },
      { id: 'CRITICAL', label: 'Critical' },
    ],
  },
  maintenance_cost: {
    listTitle: 'Asset Maintenance Cost List',
    emptyText: 'No maintenance cost records match the selected category filter.',
    unitLabel: 'spent',
    isMoney: true,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'REPAIR', label: 'Repairs' },
      { id: 'PPM', label: 'PPM' },
      { id: 'REQUISITION', label: 'Requisitions' },
    ],
  },
  major_problems: {
    listTitle: 'Major Problems List',
    emptyText: 'No major problems match the selected category filter.',
    unitLabel: 'major',
    isMoney: false,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'CRITICAL', label: 'Critical' },
      { id: 'LONG_DOWNTIME', label: '≥1h Downtime' },
      { id: 'OPEN', label: 'Open' },
    ],
  },
  recurring_problems: {
    listTitle: 'Recurring Problems List',
    emptyText: 'No recurring incidents match the selected category filter.',
    unitLabel: 'incidents',
    isMoney: false,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'OPEN', label: 'Open' },
      { id: 'COMPLETED', label: 'Completed' },
      { id: 'CRITICAL', label: 'Critical' },
    ],
  },
  asset_cost: {
    listTitle: 'Asset Valuation List',
    emptyText: 'No assets match the selected category filter.',
    unitLabel: 'assets',
    isMoney: true,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'ACTIVE', label: 'Active' },
      { id: 'IDLE', label: 'Idle' },
      { id: 'MAINTENANCE', label: 'Maintenance' },
      { id: 'SCRAP', label: 'Scrap' },
    ],
  },
  open_tickets: {
    listTitle: 'Open Tickets List',
    emptyText: 'No open breakdown tickets match the selected category filter.',
    unitLabel: 'open',
    isMoney: false,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'CRITICAL', label: 'Critical' },
      { id: 'IN_PROGRESS', label: 'In Progress' },
      { id: 'ASSIGNED', label: 'Assigned' },
      { id: 'PENDING', label: 'Pending' },
    ],
  },
  on_schedule: {
    listTitle: 'On Schedule PPM List',
    emptyText: 'No completed PPM routines match the selected category filter.',
    unitLabel: 'completed',
    isMoney: false,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'Weekly', label: 'Weekly' },
      { id: 'Monthly', label: 'Monthly' },
      { id: '6-Month', label: '6-Month' },
    ],
  },
  at_risk: {
    listTitle: 'At Risk Tickets (>2h MTTR)',
    emptyText: 'No at-risk tickets match the selected category filter.',
    unitLabel: 'at risk',
    isMoney: false,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'CRITICAL', label: 'Critical' },
      { id: 'IN_PROGRESS', label: 'In Progress' },
      { id: 'PENDING', label: 'Pending' },
    ],
  },
  overdue: {
    listTitle: 'Overdue Work Orders & PPM',
    emptyText: 'No overdue tickets or PPM routines match the selected category filter.',
    unitLabel: 'overdue',
    isMoney: false,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'PPM_OVERDUE', label: 'PPM Overdue' },
      { id: 'TICKET_OVERDUE', label: 'Tickets >4h' },
    ],
  },
  resolved: {
    listTitle: 'Resolved Tickets List',
    emptyText: 'No resolved tickets match the selected category filter.',
    unitLabel: 'resolved',
    isMoney: false,
    filters: [
      { id: 'ALL', label: 'All' },
      { id: 'CRITICAL', label: 'Critical' },
      { id: 'WARNING', label: 'Warning' },
    ],
  },
};

export interface ExecutiveCategoryBreakdownViewProps {
  mode: ExecutiveBreakdownMode;
  hideCategoryCards?: boolean;
  onClose?: () => void;
  initialMachines?: Machine[];
  initialRepairs?: RepairTicket[];
  initialPpmSchedules?: PPMSchedule[];
  initialParts?: SparePart[];
  initialRequisitions?: PartRequisition[];
}

export function ExecutiveCategoryBreakdownView({
  mode,
  hideCategoryCards = false,
  onClose,
  initialMachines,
  initialRepairs,
  initialPpmSchedules,
  initialParts,
  initialRequisitions,
}: ExecutiveCategoryBreakdownViewProps) {
  const router = useRouter();
  const { user, role } = useAuth();
  const { selectedUnit, ticketDate } = useNav();

  const useProvidedData =
    initialMachines !== undefined ||
    initialRepairs !== undefined ||
    initialPpmSchedules !== undefined ||
    initialParts !== undefined ||
    initialRequisitions !== undefined;

  const [liveMachines, setLiveMachines] = useState<Machine[]>([]);
  const [liveRepairs, setLiveRepairs] = useState<RepairTicket[]>([]);
  const [livePpmSchedules, setLivePpmSchedules] = useState<PPMSchedule[]>([]);
  const [liveParts, setLiveParts] = useState<SparePart[]>([]);
  const [liveRequisitions, setLiveRequisitions] = useState<PartRequisition[]>([]);

  const machines = initialMachines ?? liveMachines;
  const repairs = initialRepairs ?? liveRepairs;
  const ppmSchedules = initialPpmSchedules ?? livePpmSchedules;
  const parts = initialParts ?? liveParts;
  const requisitions = initialRequisitions ?? liveRequisitions;

  const [selectedAssetCategory, setSelectedAssetCategory] = useState<'ALL' | MainCategory>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [abcCostFilter, setAbcCostFilter] = useState<'ALL' | AbcClass>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const handleSelectCategory = (category: 'ALL' | MainCategory) => {
    setSelectedAssetCategory(category);
    setTypeFilter('ALL');
  };

  useEffect(() => {
    if (useProvidedData) return;

    const unsubM = subscribeMachines((data) => {
      if (Array.isArray(data)) setLiveMachines(data);
    });
    const unsubR = subscribeRepairs((data) => {
      if (Array.isArray(data)) setLiveRepairs(data);
    });
    const unsubP = subscribePPMSchedules((data) => {
      if (Array.isArray(data)) setLivePpmSchedules(data);
    });
    const unsubSp = subscribeParts((data) => {
      if (Array.isArray(data)) setLiveParts(data);
    });
    const unsubReq = subscribeRequisitions((data) => {
      if (Array.isArray(data)) setLiveRequisitions(data);
    });

    void Promise.allSettled([
      fetchMachinesOnce(true),
      fetchRepairsOnce(true),
      fetchPPMSchedulesOnce(true),
      fetchPartsOnce(true),
      fetchRequisitionsOnce(true),
    ]);

    return () => {
      unsubM();
      unsubR();
      unsubP();
      unsubSp();
      unsubReq();
    };
  }, [useProvidedData]);

  const activeRole = normalizeRole(user?.role || role);
  const companySlug = (user?.companySlug || 'sahana').toLowerCase();
  const effectiveUnit = getUserScopedUnit(user, activeRole, selectedUnit);

  const scopedMachines = useMemo(() => {
    if (!effectiveUnit || effectiveUnit === 'All Units') return machines;
    return machines.filter((m) => matchesUnit(m.unit, effectiveUnit));
  }, [machines, effectiveUnit]);

  const machineMap = useMemo(() => {
    const map = new Map<string, Machine>();
    for (const m of machines) {
      map.set((m.id || '').toUpperCase(), m);
    }
    return map;
  }, [machines]);

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
    []
  );

  const scopedRepairs = useMemo(() => {
    const unitFiltered =
      !effectiveUnit || effectiveUnit === 'All Units'
        ? repairs
        : repairs.filter((r) => {
            const machineIds = new Set(scopedMachines.map((m) => (m.id || '').toUpperCase()));
            return !r.machineId || machineIds.has((r.machineId || '').toUpperCase());
          });
    if (!ticketDate) return unitFiltered;
    return unitFiltered.filter((ticket) => {
      const reported = new Date(ticket.reportedAt);
      return !Number.isNaN(reported.getTime()) && dateFormatter.format(reported) === ticketDate;
    });
  }, [repairs, scopedMachines, effectiveUnit, ticketDate, dateFormatter]);

  const scopedPpms = useMemo(() => {
    if (!effectiveUnit || effectiveUnit === 'All Units') return ppmSchedules;
    const machineIds = new Set(scopedMachines.map((m) => (m.id || '').toUpperCase()));
    return ppmSchedules.filter(
      (p) =>
        !p.machineId ||
        machineIds.has((p.machineId || '').toUpperCase()) ||
        (p.unit ? matchesUnit(p.unit, effectiveUnit) : false)
    );
  }, [ppmSchedules, scopedMachines, effectiveUnit]);

  const scopedRequisitions = useMemo(() => {
    if (!effectiveUnit || effectiveUnit === 'All Units') return requisitions;
    const machineIds = new Set(scopedMachines.map((m) => (m.id || '').toUpperCase()));
    return requisitions.filter(
      (r) => !r.machineId || machineIds.has((r.machineId || '').toUpperCase())
    );
  }, [requisitions, scopedMachines, effectiveUnit]);

  // Build rows normalized to the active mode
  const allRows: BreakdownRow[] = useMemo(() => {
    if (mode === 'asset_cost') {
      return scopedMachines.map((m) => {
        const cost = Number(m.cost) || 0;
        return {
          id: m.id,
          assetCategory: mapToMainCategory(m.category),
          assetType: resolveAssetTypeLabel(m),
          machineId: m.id,
          assetName: m.name || m.type || m.id,
          middleText: [m.brand, m.model].filter(Boolean).join(' ') || m.type || '—',
          lineUnit: `${m.currentLine || '—'} · ${m.unit || '—'}`,
          technician: m.operator || m.status || '—',
          amount: cost,
          abcCostBasis: cost,
          statusTag: m.status || 'ACTIVE',
          sortDate: m.purchaseDate ? new Date(m.purchaseDate).getTime() || 0 : 0,
        };
      });
    }

    if (mode === 'maintenance_cost') {
      const repairRows: BreakdownRow[] = scopedRepairs.map((r) => {
        const m = machineMap.get((r.machineId || '').toUpperCase());
        const partsCost = (r.partsUsed || []).reduce((pAcc, pu) => {
          const part = parts.find((sp) => sp.partId === pu.partId || sp.sku === pu.sku);
          return pAcc + (part ? part.unitCost * pu.quantity : pu.quantity * 250);
        }, 0);
        const amount = Math.max(Number(r.repairCost) || 0, partsCost);
        return {
          id: `rep-${r.id}`,
          assetCategory: mapToMainCategory(m?.category),
          assetType: resolveAssetTypeLabel(m, r.machineType),
          machineId: r.machineId,
          assetName: m?.name || m?.type || r.machineType || r.machineId,
          middleText: resolveFaultCategoryLabel(r.faultCategory || r.faultDetails),
          lineUnit: `${r.line || m?.currentLine || '—'} · ${r.unit || m?.unit || '—'}`,
          technician: r.attendedBy || 'Unassigned',
          amount,
          abcCostBasis: amount,
          statusTag: 'REPAIR',
          sortDate: new Date(r.reportedAt || 0).getTime() || 0,
        };
      });

      const ppmRows: BreakdownRow[] = scopedPpms
        .filter((p) => p.status === 'COMPLETED')
        .map((p) => {
          const m = machineMap.get((p.machineId || '').toUpperCase());
          return {
            id: `ppm-${p.id}`,
            assetCategory: mapToMainCategory(m?.category),
            assetType: resolveAssetTypeLabel(m),
            machineId: p.machineId,
            assetName: m?.name || m?.type || p.machineId,
            middleText: p.task || `${p.frequency} PPM Overhaul`,
            lineUnit: `${m?.currentLine || '—'} · ${p.unit || m?.unit || '—'}`,
            technician: p.assignedTo || 'PPM Team',
            amount: 450,
            abcCostBasis: 450,
            statusTag: 'PPM',
            sortDate: new Date(p.completedAt || p.nextDue || 0).getTime() || 0,
          };
        });

      const reqRows: BreakdownRow[] = scopedRequisitions
        .filter((req) => req.status === 'APPROVED_BY_CEO' || req.status === 'FULFILLED' || req.status === 'ORDERED')
        .map((req) => {
          const m = req.machineId ? machineMap.get(req.machineId.toUpperCase()) : undefined;
          const estCost = Number(req.estimatedCost) || 0;
          return {
            id: `req-${req.id}`,
            assetCategory: mapToMainCategory(m?.category),
            assetType: m ? resolveAssetTypeLabel(m) : 'Spare Requisition',
            machineId: req.machineId || req.partName || req.id,
            assetName: m?.name || m?.type || req.partName || 'Spare Requisition',
            middleText: `Requisition: ${req.partName || req.justification || req.id}`,
            lineUnit: `${req.targetLine || m?.currentLine || 'Store'} · ${req.unit || m?.unit || '—'}`,
            technician: req.requestedBy || '—',
            amount: estCost,
            abcCostBasis: estCost,
            statusTag: 'REQUISITION',
            sortDate: new Date(req.createdAt || 0).getTime() || 0,
          };
        });

      return [...repairRows, ...ppmRows, ...reqRows];
    }

    if (mode === 'on_schedule') {
      return scopedPpms
        .filter((p) => p.status === 'COMPLETED')
        .map((p) => {
          const m = machineMap.get((p.machineId || '').toUpperCase());
          return {
            id: `ppm-${p.id}`,
            assetCategory: mapToMainCategory(m?.category),
            assetType: resolveAssetTypeLabel(m),
            machineId: p.machineId,
            assetName: m?.name || m?.type || p.machineId,
            middleText: p.task || `${p.frequency} PPM Overhaul`,
            lineUnit: `${m?.currentLine || '—'} · ${p.unit || m?.unit || '—'}`,
            technician: p.assignedTo || 'PPM Team',
            amount: 0,
            abcCostBasis: Number(m?.cost) || 0,
            statusTag: p.frequency,
            sortDate: new Date(p.completedAt || p.nextDue || 0).getTime() || 0,
          };
        });
    }

    if (mode === 'overdue') {
      const overduePpms: BreakdownRow[] = scopedPpms
        .filter((p) => p.status === 'OVERDUE')
        .map((p) => {
          const m = machineMap.get((p.machineId || '').toUpperCase());
          return {
            id: `ppm-${p.id}`,
            assetCategory: mapToMainCategory(m?.category),
            assetType: resolveAssetTypeLabel(m),
            machineId: p.machineId,
            assetName: m?.name || m?.type || p.machineId,
            middleText: p.task || `${p.frequency} PPM Overdue`,
            lineUnit: `${m?.currentLine || '—'} · ${p.unit || m?.unit || '—'}`,
            technician: p.assignedTo || 'PPM Team',
            amount: 0,
            abcCostBasis: Number(m?.cost) || 0,
            statusTag: 'PPM_OVERDUE',
            sortDate: new Date(p.nextDue || 0).getTime() || 0,
          };
        });

      const overdueTickets: BreakdownRow[] = scopedRepairs
        .filter((r) => r.status !== 'COMPLETED' && r.downtimeMinutes > 240)
        .map((r) => {
          const m = machineMap.get((r.machineId || '').toUpperCase());
          const partsCost = (r.partsUsed || []).reduce((pAcc, pu) => {
            const part = parts.find((sp) => sp.partId === pu.partId || sp.sku === pu.sku);
            return pAcc + (part ? part.unitCost * pu.quantity : pu.quantity * 250);
          }, 0);
          const repairAmount = Math.max(Number(r.repairCost) || 0, partsCost);
          return {
            id: `rep-${r.id}`,
            assetCategory: mapToMainCategory(m?.category),
            assetType: resolveAssetTypeLabel(m, r.machineType),
            machineId: r.machineId,
            assetName: m?.name || m?.type || r.machineType || r.machineId,
            middleText: resolveFaultCategoryLabel(r.faultCategory || r.faultDetails),
            lineUnit: `${r.line || m?.currentLine || '—'} · ${r.unit || m?.unit || '—'}`,
            technician: r.attendedBy || 'Unassigned',
            amount: repairAmount,
            abcCostBasis: repairAmount > 0 ? repairAmount : Number(m?.cost) || 0,
            statusTag: 'TICKET_OVERDUE',
            urgencyTag: r.urgency,
            downtimeMinutes: r.downtimeMinutes,
            sortDate: new Date(r.reportedAt || 0).getTime() || 0,
          };
        });

      return [...overduePpms, ...overdueTickets];
    }

    let sourceRepairs = scopedRepairs;
    if (mode === 'open_tickets') {
      sourceRepairs = scopedRepairs.filter((r) => r.status !== 'COMPLETED');
    } else if (mode === 'at_risk') {
      sourceRepairs = scopedRepairs.filter((r) => r.status !== 'COMPLETED' && r.downtimeMinutes > 120);
    } else if (mode === 'resolved') {
      sourceRepairs = scopedRepairs.filter((r) => r.status === 'COMPLETED');
    } else if (mode === 'major_problems') {
      sourceRepairs = scopedRepairs.filter(
        (r) => r.urgency === 'CRITICAL' || Boolean(r.downtimeMinutes && r.downtimeMinutes >= 60)
      );
    } else if (mode === 'recurring_problems') {
      const faultCounts: Record<string, number> = {};
      scopedRepairs.forEach((r) => {
        const issue = (r.faultCategory || r.faultDetails || 'Mechanical fault').trim();
        faultCounts[issue] = (faultCounts[issue] || 0) + 1;
      });
      sourceRepairs = scopedRepairs.filter((r) => {
        const issue = (r.faultCategory || r.faultDetails || 'Mechanical fault').trim();
        return (faultCounts[issue] || 0) > 1;
      });
    }

    return sourceRepairs.map((r) => {
      const m = machineMap.get((r.machineId || '').toUpperCase());
      const partsCost = (r.partsUsed || []).reduce((pAcc, pu) => {
        const part = parts.find((sp) => sp.partId === pu.partId || sp.sku === pu.sku);
        return pAcc + (part ? part.unitCost * pu.quantity : pu.quantity * 250);
      }, 0);
      const repairAmount = Math.max(Number(r.repairCost) || 0, partsCost);
      const abcBasis = repairAmount > 0 ? repairAmount : Number(m?.cost) || 0;
      return {
        id: r.id,
        assetCategory: mapToMainCategory(m?.category),
        assetType: resolveAssetTypeLabel(m, r.machineType),
        machineId: r.machineId,
        assetName: m?.name || m?.type || r.machineType || r.machineId,
        middleText: resolveFaultCategoryLabel(r.faultCategory || r.faultDetails),
        lineUnit: `${r.line || m?.currentLine || '—'} · ${r.unit || m?.unit || '—'}`,
        technician: r.attendedBy || 'Unassigned',
        amount: repairAmount,
        abcCostBasis: abcBasis,
        statusTag: r.status,
        urgencyTag: r.urgency,
        downtimeMinutes: r.downtimeMinutes,
        sortDate: new Date(r.reportedAt || 0).getTime() || 0,
      };
    });
  }, [mode, scopedMachines, scopedRepairs, scopedPpms, scopedRequisitions, machineMap, parts]);

  const meta = MODE_META[mode];

  // Category selector card totals
  const categoryCards = useMemo(() => {
    const totalValue = allRows.reduce((acc, row) => acc + (meta.isMoney ? row.amount : 1), 0);
    const divisor = Math.max(totalValue, 1);
    return ASSET_CATEGORY_CONFIG.map((cfg) => {
      const items = allRows.filter((row) => row.assetCategory === cfg.id);
      const val = items.reduce((acc, row) => acc + (meta.isMoney ? row.amount : 1), 0);
      const sharePct = totalValue > 0 ? Math.round((val / divisor) * 100) : 0;
      const openCount = items.filter((r) => r.statusTag !== 'COMPLETED' && r.statusTag !== 'REJECTED').length;
      return {
        ...cfg,
        count: items.length,
        value: val,
        sharePct,
        openCount,
      };
    });
  }, [allRows, meta.isMoney]);

  const totalAllValue = useMemo(
    () => allRows.reduce((acc, row) => acc + (meta.isMoney ? row.amount : 1), 0),
    [allRows, meta.isMoney]
  );

  // Category-aware asset types for Type filter dropdown
  const availableTypes = useMemo(() => {
    const typeSet = new Set<string>();
    const rowsInCategory =
      selectedAssetCategory === 'ALL'
        ? allRows
        : allRows.filter((row) => row.assetCategory === selectedAssetCategory);
    for (const row of rowsInCategory) {
      if (row.assetType) typeSet.add(row.assetType);
    }
    const machinesInCategory =
      selectedAssetCategory === 'ALL'
        ? scopedMachines
        : scopedMachines.filter((m) => mapToMainCategory(m.category) === selectedAssetCategory);
    for (const m of machinesInCategory) {
      typeSet.add(resolveAssetTypeLabel(m));
    }
    return Array.from(typeSet).filter(Boolean).sort((a, b) => a.localeCompare(b));
  }, [allRows, scopedMachines, selectedAssetCategory]);

  // Pareto ABC cost classification across rows matching selected category & type
  const rowsWithAbc = useMemo(() => {
    const scopedByCatAndType = allRows.filter((row) => {
      if (selectedAssetCategory !== 'ALL' && row.assetCategory !== selectedAssetCategory) return false;
      if (typeFilter !== 'ALL' && row.assetType !== typeFilter) return false;
      return true;
    });

    const totalCost = scopedByCatAndType.reduce((acc, r) => acc + Math.max(r.abcCostBasis, 0), 0);
    const positiveSorted = scopedByCatAndType
      .filter((r) => r.abcCostBasis > 0)
      .sort((a, b) => b.abcCostBasis - a.abcCostBasis);

    const classMap = new Map<string, AbcClass>();
    if (totalCost > 0) {
      let runningSum = 0;
      for (const item of positiveSorted) {
        const prevPct = (runningSum / totalCost) * 100;
        const cls: AbcClass = prevPct < 70 ? 'A' : prevPct < 90 ? 'B' : 'C';
        classMap.set(item.id, cls);
        runningSum += item.abcCostBasis;
      }
    }

    return scopedByCatAndType.map((row) => ({
      ...row,
      abcClass: classMap.get(row.id) || ('C' as AbcClass),
    }));
  }, [allRows, selectedAssetCategory, typeFilter]);

  const abcCounts = useMemo(() => {
    return rowsWithAbc.reduce(
      (acc, r) => {
        acc[r.abcClass] += 1;
        return acc;
      },
      { A: 0, B: 0, C: 0 }
    );
  }, [rowsWithAbc]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rowsWithAbc
      .filter((row) => {
        if (abcCostFilter !== 'ALL' && row.abcClass !== abcCostFilter) return false;

        if (statusFilter !== 'ALL') {
          if (mode === 'maintenance_cost' || mode === 'on_schedule' || mode === 'overdue') {
            if (row.statusTag !== statusFilter) return false;
          } else if (mode === 'asset_cost') {
            if (statusFilter === 'MAINTENANCE') {
              if (row.statusTag !== 'UNDER_MAINTENANCE' && row.statusTag !== 'BREAKDOWN') return false;
            } else if (row.statusTag !== statusFilter) {
              return false;
            }
          } else if (mode === 'open_tickets' || mode === 'at_risk') {
            if (statusFilter === 'CRITICAL' && row.urgencyTag !== 'CRITICAL') return false;
            if (statusFilter !== 'CRITICAL' && row.statusTag !== statusFilter) return false;
          } else if (mode === 'resolved') {
            if (row.urgencyTag !== statusFilter) return false;
          } else if (mode === 'major_problems') {
            if (statusFilter === 'CRITICAL' && row.urgencyTag !== 'CRITICAL') return false;
            if (statusFilter === 'LONG_DOWNTIME' && !(row.downtimeMinutes && row.downtimeMinutes >= 60)) return false;
            if (statusFilter === 'OPEN' && (row.statusTag === 'COMPLETED' || row.statusTag === 'REJECTED')) return false;
          } else {
            if (statusFilter === 'OPEN' && (row.statusTag === 'COMPLETED' || row.statusTag === 'REJECTED')) return false;
            if (statusFilter === 'COMPLETED' && row.statusTag !== 'COMPLETED') return false;
            if (statusFilter === 'CRITICAL' && row.urgencyTag !== 'CRITICAL') return false;
          }
        }

        if (q) {
          return (
            row.machineId.toLowerCase().includes(q) ||
            row.assetName.toLowerCase().includes(q) ||
            row.assetType.toLowerCase().includes(q) ||
            row.middleText.toLowerCase().includes(q) ||
            row.lineUnit.toLowerCase().includes(q) ||
            row.technician.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => (meta.isMoney ? b.amount - a.amount : b.sortDate - a.sortDate));
  }, [rowsWithAbc, abcCostFilter, statusFilter, searchQuery, mode, meta.isMoney]);

  return (
    <div className={hideCategoryCards ? 'w-full' : 'space-y-5 pb-12 animate-in fade-in duration-150'}>
      {/* Category Selector Cards (Only shown on dedicated pages) */}
      {!hideCategoryCards && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
          <button
            type="button"
            onClick={() => handleSelectCategory('ALL')}
            className={`p-3.5 rounded-2xl border text-left transition cursor-pointer flex flex-col justify-between ${
              selectedAssetCategory === 'ALL'
                ? 'border-slate-900 bg-slate-900 text-white shadow-xs'
                : 'bg-white border-slate-200 hover:border-slate-300 text-slate-900'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold">All Categories</span>
              <Layers className="w-4 h-4 opacity-80 shrink-0" />
            </div>
            <div className="mt-2.5 flex items-baseline gap-1.5 flex-wrap">
              <span className={`${meta.isMoney ? 'text-lg' : 'text-2xl'} font-black font-mono`}>
                {meta.isMoney ? formatINR(totalAllValue) : allRows.length}
              </span>
              <span className="text-[10px] opacity-75">
                {meta.isMoney ? `${allRows.length} ${mode === 'asset_cost' ? 'assets' : 'entries'}` : meta.unitLabel}
              </span>
            </div>
          </button>

          {categoryCards.map((cat) => {
            const Icon = cat.icon;
            const isSelected = selectedAssetCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => handleSelectCategory(isSelected ? 'ALL' : cat.id)}
                className={`p-3.5 rounded-2xl border text-left transition cursor-pointer flex flex-col justify-between ${
                  isSelected ? cat.ringClass : 'bg-white border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900 truncate">{cat.label}</span>
                  <span className={`p-1.5 rounded-lg border shrink-0 ${cat.badgeClass}`}>
                    <Icon className="w-3.5 h-3.5" />
                  </span>
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-1">
                  <div className="flex items-baseline gap-1 min-w-0">
                    <span className={`${meta.isMoney ? 'text-base' : 'text-2xl'} font-black font-mono text-slate-900 truncate`}>
                      {meta.isMoney ? formatINR(cat.value) : cat.count}
                    </span>
                    <span className="text-[10px] text-slate-400">({cat.sharePct}%)</span>
                  </div>
                  <span className="text-[10px] font-bold text-slate-500 shrink-0">
                    {meta.isMoney
                      ? `${cat.count}`
                      : `${cat.openCount} open`}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Category Table Card */}
      <div className={`bg-white ${hideCategoryCards ? 'rounded-2xl p-4 sm:p-5' : 'rounded-2xl border border-slate-200 p-5 shadow-xs'} space-y-3`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            {onClose ? (
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 transition cursor-pointer shrink-0"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => router.push(`/${companySlug}/dashboard`)}
                className="p-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 transition cursor-pointer shrink-0"
                title="Back to Dashboard"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            )}
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {meta.listTitle} ({filteredRows.length})
              </h2>
              <p className="text-[11px] text-slate-400">
                {selectedAssetCategory === 'ALL' ? 'All Asset Categories' : selectedAssetCategory}
                {typeFilter !== 'ALL' ? ` • ${typeFilter}` : ''}
                {abcCostFilter !== 'ALL' ? ` • Class ${abcCostFilter}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {hideCategoryCards && (
              <select
                value={selectedAssetCategory}
                onChange={(e) => handleSelectCategory(e.target.value as 'ALL' | MainCategory)}
                aria-label="Filter by Asset Category"
                className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-indigo-400 text-slate-700 outline-none transition cursor-pointer max-w-[180px]"
              >
                <option value="ALL">All Categories</option>
                {ASSET_CATEGORY_CONFIG.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}
            {/* Category-Based Type Filter */}
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              aria-label="Filter by Asset Type"
              className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-indigo-400 text-slate-700 outline-none transition cursor-pointer max-w-[190px]"
            >
              <option value="ALL">-- Select Type --</option>
              {availableTypes.map((typeName) => (
                <option key={typeName} value={typeName}>
                  {typeName}
                </option>
              ))}
            </select>

            {/* ABC Cost Filter */}
            <select
              value={abcCostFilter}
              onChange={(e) => setAbcCostFilter(e.target.value as 'ALL' | AbcClass)}
              aria-label="Filter by ABC Cost"
              className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-indigo-400 text-slate-700 outline-none transition cursor-pointer"
            >
              <option value="ALL">ABC Cost: All</option>
              <option value="A">Class A · High Cost ({abcCounts.A})</option>
              <option value="B">Class B · Medium Cost ({abcCounts.B})</option>
              <option value="C">Class C · Low Cost ({abcCounts.C})</option>
            </select>

            <div className="relative w-44 sm:w-52">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search asset, line, technician..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-indigo-400 outline-none transition"
              />
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {meta.filters.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStatusFilter(st.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    statusFilter === st.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={`overflow-x-auto border border-slate-200 rounded-xl ${hideCategoryCards ? 'max-h-[65vh] overflow-y-auto' : ''}`}>
          <table className="w-full text-left text-xs text-slate-800 border-collapse">
            <thead className="bg-slate-50 text-slate-600 font-bold uppercase text-[10px] tracking-wider border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3 font-mono w-14">S.No</th>
                <th className="py-2.5 px-3">Asset &amp; Category</th>
                <th className="py-2.5 px-3">
                  {mode === 'asset_cost'
                    ? 'Brand / Model'
                    : mode === 'maintenance_cost'
                      ? 'Fault / Activity'
                      : 'Fault Category'}
                </th>
                <th className="py-2.5 px-3">Line / Unit</th>
                {meta.isMoney && (
                  <th className="py-2.5 px-3 text-right font-mono">
                    {mode === 'asset_cost' ? 'Asset Cost' : 'Cost'}
                  </th>
                )}
                {mode !== 'asset_cost' && <th className="py-2.5 px-3">Technician</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={mode === 'maintenance_cost' ? 6 : 5} className="py-8 text-center text-slate-400">
                    {meta.emptyText}
                  </td>
                </tr>
              ) : (
                filteredRows.map((row, idx) => (
                  <tr key={row.id} className="hover:bg-slate-50/70 transition">
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-500 whitespace-nowrap tabular-nums">
                      {idx + 1}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-slate-900 font-mono">{row.machineId}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-black border ${
                            row.abcClass === 'A'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : row.abcClass === 'B'
                                ? 'bg-amber-50 text-amber-700 border-amber-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          ABC: {row.abcClass}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {row.assetName} • {row.assetType} • {row.assetCategory}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-medium text-slate-800">{row.middleText}</td>
                    <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">{row.lineUnit}</td>
                    {meta.isMoney && (
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap tabular-nums">
                        {formatINR(row.amount)}
                      </td>
                    )}
                    {mode !== 'asset_cost' && (
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                        {row.technician}
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

interface ExecutiveBreakdownModalProps {
  mode: ExecutiveBreakdownMode | null;
  onClose: () => void;
  machines?: Machine[];
  repairs?: RepairTicket[];
  ppmSchedules?: PPMSchedule[];
  parts?: SparePart[];
  requisitions?: PartRequisition[];
}

export function ExecutiveBreakdownModal({
  mode,
  onClose,
  machines,
  repairs,
  ppmSchedules,
  parts,
  requisitions,
}: ExecutiveBreakdownModalProps) {
  useEffect(() => {
    if (!mode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, onClose]);

  if (!mode) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <ExecutiveCategoryBreakdownView
          key={mode}
          mode={mode}
          hideCategoryCards={true}
          onClose={onClose}
          initialMachines={machines}
          initialRepairs={repairs}
          initialPpmSchedules={ppmSchedules}
          initialParts={parts}
          initialRequisitions={requisitions}
        />
      </div>
    </div>
  );
}
