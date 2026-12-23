'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Building2,
  Camera,
  CheckSquare,
  Filter,
  Layers,
  MapPin,
  Search,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useNav } from '@/context/NavContext';
import { useToast } from '@/context/ToastContext';
import { canonicalCompanySlug } from '@/lib/companyIdentity';
import { isTechnicalRole, normalizeRole } from '@/lib/constants/roles';
import {
  getFactoryUnitsFromSettings,
  getZonesForUnit,
  hasAllUnitsAccess,
  isUserAdmin,
  matchesUnit,
  normalizeUnit,
} from '@/lib/constants/units';
import { resolveMachineZone } from '@/lib/machineZone';
import { bulkLineChangeMachines, fetchMachinesOnce, subscribeMachines } from '@/lib/services/cmmsService';
import type { Machine } from '@/types/cmms';

const REMARK_OPTIONS = [
  'Layout Change',
  'Breakdown Replacement',
] as const;

export default function BulkLineChangePage() {
  const { user, role } = useAuth();
  const { selectedUnit } = useNav();
  const { showToast } = useToast();

  const [machines, setMachines] = useState<Machine[]>([]);
  const [unitOverride, setUnitOverride] = useState('');
  const [filterZone, setFilterZone] = useState('ALL');
  const [filterLine, setFilterLine] = useState('ALL');
  const [filterMachineType, setFilterMachineType] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMachineIds, setSelectedMachineIds] = useState<string[]>([]);
  const [targetLine, setTargetLine] = useState('');
  const [remarkOption, setRemarkOption] = useState<string>('');
  const [styleNo, setStyleNo] = useState('');
  const [ocnNo, setOcnNo] = useState('');
  const [layoutProofImage, setLayoutProofImage] = useState<string>('');
  const [layoutProofName, setLayoutProofName] = useState<string>('');
  const [isReadingProof, setIsReadingProof] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const companySlug = canonicalCompanySlug(user?.companySlug) || 'sahana';
  const assignedUnit = user?.unit?.trim() || '';
  const canSwitchUnits = isUserAdmin(user?.role || role) || hasAllUnitsAccess(assignedUnit);

  useEffect(() => {
    const unsub = subscribeMachines(setMachines);
    void fetchMachinesOnce(true);
    return () => unsub();
  }, [companySlug]);

  const availableUnits = useMemo(() => {
    const configured = getFactoryUnitsFromSettings(companySlug).map((u) => u.code);
    const machineUnits = machines.map((m) => m.unit).filter((u): u is string => Boolean(u));
    const map = new Map<string, string>();
    [...configured, ...machineUnits].forEach((u) => {
      if (!u || hasAllUnitsAccess(u)) return;
      const key = normalizeUnit(u);
      if (key && !map.has(key)) map.set(key, u);
    });
    return Array.from(map.values());
  }, [machines, companySlug]);

  const activeUnit = useMemo(() => {
    if (!canSwitchUnits && assignedUnit && !hasAllUnitsAccess(assignedUnit)) {
      return assignedUnit;
    }
    if (unitOverride && !hasAllUnitsAccess(unitOverride)) {
      return unitOverride;
    }
    if (selectedUnit && !hasAllUnitsAccess(selectedUnit)) {
      return selectedUnit;
    }
    return availableUnits[0] || 'UNIT - 1';
  }, [canSwitchUnits, assignedUnit, unitOverride, selectedUnit, availableUnits]);

  const unitMachines = useMemo(() => {
    return machines
      .filter((machine) => matchesUnit(machine.unit, activeUnit))
      .map((machine) => ({
        ...machine,
        zone: resolveMachineZone(machine, companySlug) || machine.zone || '',
      }));
  }, [machines, activeUnit, companySlug]);

  const unitZones = useMemo(() => {
    const baseZones = getZonesForUnit(activeUnit, companySlug);
    const seen = new Set(baseZones.map((z) => z.id.toLowerCase()));
    const extraZones: typeof baseZones = [];

    unitMachines.forEach((machine) => {
      const z = (machine.zone || '').trim();
      if (!z || seen.has(z.toLowerCase())) return;
      seen.add(z.toLowerCase());
      extraZones.push({
        id: z,
        name: z,
        description: `${z} lines`,
        defaultLines: [],
      });
    });

    const combined = [...baseZones, ...extraZones];
    // For Unit 2, keep only the 2nd unit's zone (avoid multiple unrelated zones)
    if (normalizeUnit(activeUnit) === 'unit2') {
      const peacockOrFirst = combined.filter(
        (z) => z.id.toUpperCase() === 'PEACOCK' || combined.length === 1
      );
      return peacockOrFirst.length > 0 ? peacockOrFirst : combined.slice(0, 1);
    }
    return combined;
  }, [activeUnit, companySlug, unitMachines]);

  const zoneLineGroups = useMemo(() => {
    return unitZones.map((zone) => {
      const machineLines = unitMachines
        .filter((m) => (m.zone || '').toLowerCase() === zone.id.toLowerCase() && m.currentLine)
        .map((m) => String(m.currentLine).trim());
      const lines = Array.from(new Set([...zone.defaultLines, ...machineLines].filter(Boolean)));
      return {
        zoneId: zone.id,
        zoneName: zone.name,
        lines,
      };
    });
  }, [unitZones, unitMachines]);

  const allUnitLines = useMemo(() => {
    const fromGroups = zoneLineGroups.flatMap((g) => g.lines);
    const fromMachines = unitMachines
      .map((m) => (m.currentLine ? String(m.currentLine).trim() : ''))
      .filter(Boolean);
    return Array.from(new Set([...fromGroups, ...fromMachines]));
  }, [zoneLineGroups, unitMachines]);

  const filterLineOptions = useMemo(() => {
    if (filterZone === 'ALL') return allUnitLines;
    const matchedGroup = zoneLineGroups.find(
      (g) => g.zoneId.toLowerCase() === filterZone.toLowerCase()
    );
    const machineLines = unitMachines
      .filter((m) => (m.zone || '').toLowerCase() === filterZone.toLowerCase() && m.currentLine)
      .map((m) => String(m.currentLine).trim());
    return Array.from(new Set([...(matchedGroup?.lines || []), ...machineLines].filter(Boolean)));
  }, [filterZone, allUnitLines, zoneLineGroups, unitMachines]);

  const machineTypeOptions = useMemo(() => {
    const set = new Set<string>();
    unitMachines.forEach((machine) => {
      const typeLabel = (machine.typeName || machine.type || '').trim();
      if (typeLabel) set.add(typeLabel);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [unitMachines]);

  const resolvedFilterZone =
    filterZone === 'ALL' || unitZones.some((z) => z.id.toLowerCase() === filterZone.toLowerCase())
      ? filterZone
      : 'ALL';
  const resolvedFilterLine =
    filterLine === 'ALL' || filterLineOptions.some((l) => l.toLowerCase() === filterLine.toLowerCase())
      ? filterLine
      : 'ALL';
  const resolvedFilterType =
    filterMachineType === 'ALL' || machineTypeOptions.includes(filterMachineType)
      ? filterMachineType
      : 'ALL';

  const filteredMachines = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unitMachines.filter((machine) => {
      if (
        resolvedFilterZone !== 'ALL' &&
        (machine.zone || '').toLowerCase() !== resolvedFilterZone.toLowerCase()
      ) {
        return false;
      }
      if (
        resolvedFilterLine !== 'ALL' &&
        String(machine.currentLine || '').toLowerCase() !== resolvedFilterLine.toLowerCase()
      ) {
        return false;
      }
      if (resolvedFilterType !== 'ALL') {
        const typeLabel = (machine.typeName || machine.type || '').trim();
        if (typeLabel !== resolvedFilterType) return false;
      }
      if (q) {
        const hay = [
          machine.id,
          machine.name,
          machine.brand,
          machine.model,
          machine.type,
          machine.typeName,
          machine.currentLine,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [unitMachines, resolvedFilterZone, resolvedFilterLine, resolvedFilterType, searchQuery]);

  const activeSelectedIds = useMemo(() => {
    const validIds = new Set(unitMachines.map((m) => m.id));
    return selectedMachineIds.filter((id) => validIds.has(id));
  }, [selectedMachineIds, unitMachines]);

  const selectedIdSet = useMemo(() => new Set(activeSelectedIds), [activeSelectedIds]);
  const allFilteredSelected =
    filteredMachines.length > 0 && filteredMachines.every((m) => selectedIdSet.has(m.id));

  const resolvedTargetLine =
    targetLine && allUnitLines.includes(targetLine) ? targetLine : allUnitLines[0] || '';

  const targetZoneForSelection = useMemo(() => {
    if (!resolvedTargetLine) return unitZones[0]?.id || '';
    const matched = zoneLineGroups.find((g) =>
      g.lines.some((line) => line.toLowerCase() === resolvedTargetLine.toLowerCase())
    );
    return matched?.zoneId || unitZones[0]?.id || '';
  }, [resolvedTargetLine, zoneLineGroups, unitZones]);

  const handleToggleAllFiltered = () => {
    if (allFilteredSelected) {
      const visibleIds = new Set(filteredMachines.map((m) => m.id));
      setSelectedMachineIds((prev) => prev.filter((id) => !visibleIds.has(id)));
    } else {
      const merged = new Set([...activeSelectedIds, ...filteredMachines.map((m) => m.id)]);
      setSelectedMachineIds(Array.from(merged));
    }
  };

  const handleToggleMachine = (id: string) => {
    setSelectedMachineIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleLayoutProofChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('Select a valid image file (JPG, PNG, WebP).', 'warning');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      showToast('Photo size must be under 15 MB.', 'warning');
      return;
    }

    setIsReadingProof(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });

      const compressed = await new Promise<string>((resolve) => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 1200;
          const scale = Math.min(1, maxDim / Math.max(img.width || maxDim, img.height || maxDim));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.78));
        };
        img.onerror = () => resolve(dataUrl);
        img.src = dataUrl;
      });

      setLayoutProofImage(compressed);
      setLayoutProofName(file.name);
      showToast('Layout photo proof attached.', 'success');
    } catch {
      showToast('Failed to read layout photo.', 'error');
    } finally {
      setIsReadingProof(false);
    }
  };

  const handleApplyBulkLineChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeSelectedIds.length === 0) {
      showToast('Select at least one machine to move.', 'warning');
      return;
    }
    if (!resolvedTargetLine) {
      showToast('Select a destination line.', 'warning');
      return;
    }
    const finalRemarks = remarkOption.trim();
    if (!finalRemarks) {
      showToast('Select remarks for the bulk line change.', 'warning');
      return;
    }

    const isLayoutChange = finalRemarks === 'Layout Change';
    if (isLayoutChange && !layoutProofImage) {
      showToast('Please upload a layout photo for proof.', 'warning');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await bulkLineChangeMachines({
        machineIds: activeSelectedIds,
        targetLine: resolvedTargetLine,
        targetZone: targetZoneForSelection,
        remarks: finalRemarks,
        styleNo: isLayoutChange ? styleNo.trim() || undefined : undefined,
        ocnNo: isLayoutChange ? ocnNo.trim() || undefined : undefined,
        layoutProofImage: isLayoutChange ? layoutProofImage : undefined,
        layoutProofName: isLayoutChange ? layoutProofName || undefined : undefined,
      });
      showToast(result.message, 'success');
      setSelectedMachineIds([]);
      setRemarkOption('');
      setStyleNo('');
      setOcnNo('');
      setLayoutProofImage('');
      setLayoutProofName('');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to apply bulk line change.',
        'error'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const isUnitLocked = !canSwitchUnits && Boolean(assignedUnit) && !hasAllUnitsAccess(assignedUnit);
  const normalizedActorRole = normalizeRole(user?.role || role);
  const roleLabel =
    normalizedActorRole === 'SENIOR_MECHANIC' || normalizedActorRole === 'SENIOR_ELECTRICIAN'
      ? 'Senior Supervisor'
      : isTechnicalRole(normalizedActorRole)
        ? 'Technician'
        : 'Operations';

  return (
    <div className="min-h-screen min-w-0 bg-[#f8fafc] text-slate-800 p-3 sm:p-6 space-y-5">
      {/* Page Header & Unit Scope */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <ArrowRightLeft className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-black text-slate-900">Bulk Line Change</h1>
                <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700">
                  <Building2 className="h-3 w-3" />
                  {activeUnit}
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                  {roleLabel}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Filter {activeUnit} machines by zone, line, and machine type, select assets, choose destination line &amp; remarks, and move in bulk.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isUnitLocked ? (
              <label className="flex items-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
                <span>Unit</span>
                <select
                  aria-label="Select unit for bulk line change"
                  value={activeUnit}
                  onChange={(e) => {
                    setUnitOverride(e.target.value);
                    setFilterZone('ALL');
                    setFilterLine('ALL');
                    setFilterMachineType('ALL');
                    setSelectedMachineIds([]);
                    setTargetLine('');
                  }}
                  className="bg-transparent font-bold text-slate-900 outline-none cursor-pointer"
                >
                  {availableUnits.map((u) => (
                    <option key={normalizeUnit(u)} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
                Scoped strictly to {activeUnit} ({unitZones.map((z) => z.id).join(', ')})
              </div>
            )}
          </div>
        </div>

        {/* Filters: Zone, Line, Machine Type + Search */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 pt-2 border-t border-slate-100">
          <label className="space-y-1 text-xs">
            <span className="flex items-center gap-1 font-bold uppercase tracking-wider text-slate-600 text-[10px]">
              <Layers className="h-3 w-3 text-indigo-600" />
              Zone
            </span>
            <select
              aria-label="Filter by zone"
              value={resolvedFilterZone}
              onChange={(e) => {
                setFilterZone(e.target.value);
                setFilterLine('ALL');
              }}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
            >
              {unitZones.length > 1 && <option value="ALL">All Zones ({activeUnit})</option>}
              {unitZones.length === 1 && <option value="ALL">{unitZones[0].name} (All)</option>}
              {unitZones.map((zone) => (
                <option key={zone.id} value={zone.id}>
                  {zone.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-xs">
            <span className="flex items-center gap-1 font-bold uppercase tracking-wider text-slate-600 text-[10px]">
              <MapPin className="h-3 w-3 text-emerald-600" />
              Line
            </span>
            <select
              aria-label="Filter by line"
              value={resolvedFilterLine}
              onChange={(e) => setFilterLine(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="ALL">All Lines ({filterLineOptions.length})</option>
              {filterLineOptions.map((line) => (
                <option key={line} value={line}>
                  {line}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-xs">
            <span className="flex items-center gap-1 font-bold uppercase tracking-wider text-slate-600 text-[10px]">
              <Wrench className="h-3 w-3 text-amber-600" />
              Machine Type
            </span>
            <select
              aria-label="Filter by machine type"
              value={resolvedFilterType}
              onChange={(e) => setFilterMachineType(e.target.value)}
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="ALL">All Machine Types ({machineTypeOptions.length})</option>
              {machineTypeOptions.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-xs">
            <span className="flex items-center gap-1 font-bold uppercase tracking-wider text-slate-600 text-[10px]">
              <Search className="h-3 w-3 text-slate-500" />
              Search Asset
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Machine ID, brand, model..."
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </label>
        </div>

        {/* Selection summary bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-slate-600">
            <Filter className="h-3.5 w-3.5 text-indigo-600" />
            <span>
              Showing <strong>{filteredMachines.length}</strong> of <strong>{unitMachines.length}</strong> machines in <strong>{activeUnit}</strong>
            </span>
            {activeSelectedIds.length > 0 && (
              <span className="rounded-full bg-indigo-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
                {activeSelectedIds.length} selected
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={filteredMachines.length === 0}
              onClick={handleToggleAllFiltered}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              {allFilteredSelected ? <CheckSquare className="h-3.5 w-3.5 text-indigo-600" /> : <Square className="h-3.5 w-3.5 text-slate-400" />}
              <span>{allFilteredSelected ? 'Unselect Visible' : 'Select All Visible'}</span>
            </button>
            {activeSelectedIds.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedMachineIds([])}
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
              >
                Clear ({activeSelectedIds.length})
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Machines Table */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <div className="max-h-[48vh] overflow-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-600">
              <tr>
                <th className="w-10 px-3 py-3 text-center">
                  <input
                    type="checkbox"
                    aria-label="Select all filtered machines"
                    checked={allFilteredSelected}
                    onChange={handleToggleAllFiltered}
                    className="h-4 w-4 rounded border-slate-300 accent-indigo-600 cursor-pointer"
                  />
                </th>
                <th className="px-3 py-3">Machine ID</th>
                <th className="px-3 py-3">Name / Model</th>
                <th className="px-3 py-3">Machine Type</th>
                <th className="px-3 py-3">Zone</th>
                <th className="px-3 py-3">Current Line</th>
                <th className="px-3 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {filteredMachines.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-slate-400">
                    No machines in {activeUnit} match the selected Zone, Line, or Machine Type filters.
                  </td>
                </tr>
              ) : (
                filteredMachines.map((machine) => {
                  const checked = selectedIdSet.has(machine.id);
                  return (
                    <tr
                      key={machine.id}
                      onClick={() => handleToggleMachine(machine.id)}
                      className={`cursor-pointer transition ${
                        checked ? 'bg-indigo-50/70 hover:bg-indigo-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="px-3 py-2.5 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select machine ${machine.id}`}
                          checked={checked}
                          onChange={() => handleToggleMachine(machine.id)}
                          className="h-4 w-4 rounded border-slate-300 accent-indigo-600 cursor-pointer"
                        />
                      </td>
                      <td className="px-3 py-2.5 font-mono font-bold text-slate-900">{machine.id}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-800">{machine.name || machine.model || 'Machine'}</div>
                        <div className="text-[11px] text-slate-500">{machine.brand || ''} {machine.model || ''}</div>
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-700">
                        {machine.typeName || machine.type || '—'}
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">{machine.zone || '—'}</td>
                      <td className="px-3 py-2.5 font-semibold text-indigo-700">{machine.currentLine || '—'}</td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            machine.status === 'BREAKDOWN'
                              ? 'bg-rose-100 text-rose-700'
                              : machine.status === 'IDLE' || machine.status === 'BUFFER'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {machine.status}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Bottom Controls: Separate Unit Destination Line Dropdown & Remarks ("Layout") Dropdown */}
      <form
        onSubmit={handleApplyBulkLineChange}
        className="rounded-2xl border border-indigo-200 bg-white p-4 sm:p-5 shadow-sm space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-sm font-black text-slate-900">
              Move Selected Machines ({activeUnit})
            </h2>
            <p className="text-xs text-slate-500">
              Choose the destination line for {activeUnit} and select the remarks below.
            </p>
          </div>
          <span className="rounded-full bg-indigo-50 border border-indigo-200 px-3 py-1 text-xs font-bold text-indigo-700">
            {activeSelectedIds.length} Machine(s) Selected
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 items-end">
          {/* Destination Line Dropdown for this Separate Unit */}
          <label className="space-y-1 text-xs">
            <span className="block font-bold uppercase tracking-wider text-slate-700 text-[10px]">
              Line List ({activeUnit}) *
            </span>
            <select
              aria-label="Destination line"
              value={resolvedTargetLine}
              onChange={(e) => setTargetLine(e.target.value)}
              required
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-900 outline-none focus:ring-2 focus:ring-indigo-500"
            >
              {zoneLineGroups.length > 1 ? (
                zoneLineGroups.map((group) => (
                  <optgroup key={group.zoneId} label={group.zoneName}>
                    {group.lines.map((line) => (
                      <option key={`${group.zoneId}-${line}`} value={line}>
                        {line}
                      </option>
                    ))}
                  </optgroup>
                ))
              ) : (
                allUnitLines.map((line) => (
                  <option key={line} value={line}>
                    {unitZones[0]?.id ? `${unitZones[0].id} — ${line}` : line}
                  </option>
                ))
              )}
            </select>
          </label>

          {/* Remarks Dropdown (defaults empty; Layout Change shows Style No. & OCN No.) */}
          <label className="space-y-1 text-xs">
            <span className="block font-bold uppercase tracking-wider text-slate-700 text-[10px]">
              Remarks *
            </span>
            <select
              aria-label="Remarks"
              value={remarkOption}
              onChange={(e) => {
                const next = e.target.value;
                setRemarkOption(next);
                if (next !== 'Layout Change') {
                  setStyleNo('');
                  setOcnNo('');
                  setLayoutProofImage('');
                  setLayoutProofName('');
                }
              }}
              required
              className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs font-bold text-slate-900 outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="">-- Select Remark --</option>
              {REMARK_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>

          <button
            type="submit"
            disabled={
              isSubmitting ||
              isReadingProof ||
              activeSelectedIds.length === 0 ||
              !resolvedTargetLine ||
              !remarkOption ||
              (remarkOption === 'Layout Change' && !layoutProofImage)
            }
            className="flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <ArrowRightLeft className="h-4 w-4" />
            <span>
              {isSubmitting
                ? 'Moving Machines...'
                : `Apply Bulk Line Change (${activeSelectedIds.length})`}
            </span>
          </button>
        </div>

        {remarkOption === 'Layout Change' && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="block font-bold uppercase tracking-wider text-slate-700 text-[10px]">
                  Style No.
                </span>
                <input
                  type="text"
                  aria-label="Style No."
                  value={styleNo}
                  onChange={(e) => setStyleNo(e.target.value)}
                  maxLength={80}
                  placeholder="Type Style No. (e.g. ST-204)"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="block font-bold uppercase tracking-wider text-slate-700 text-[10px]">
                  OCN No.
                </span>
                <input
                  type="text"
                  aria-label="OCN No."
                  value={ocnNo}
                  onChange={(e) => setOcnNo(e.target.value)}
                  maxLength={80}
                  placeholder="Type OCN No. (e.g. OCN-108)"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </label>
            </div>

            <div className="space-y-1.5 text-xs">
              <span className="block font-bold uppercase tracking-wider text-slate-700 text-[10px]">
                Layout Photo (Proof) *
              </span>
              {!layoutProofImage ? (
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-indigo-300 bg-white px-4 py-3 text-xs font-bold text-indigo-700 transition hover:bg-indigo-50/60">
                  <Camera className="h-4 w-4 shrink-0" />
                  <span>{isReadingProof ? 'Processing photo...' : 'Upload or Capture Layout Photo for Proof'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    aria-label="Upload layout photo for proof"
                    onChange={handleLayoutProofChange}
                    className="hidden"
                  />
                </label>
              ) : (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-white p-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={layoutProofImage}
                      alt={layoutProofName || 'Layout proof'}
                      className="h-12 w-12 rounded-lg border border-slate-200 object-cover shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-slate-800">
                        {layoutProofName || 'Layout Proof Photo'}
                      </p>
                      <p className="text-[11px] font-semibold text-emerald-700">
                        Proof photo attached
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setLayoutProofImage('');
                      setLayoutProofName('');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-100 cursor-pointer shrink-0"
                  >
                    <X className="h-3 w-3" />
                    <span>Remove</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </form>
    </div>
  );
}
