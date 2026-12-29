'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Download,
  RotateCcw,
  Save,
  Search,
  Sheet,
  Trash2,
  X,
} from 'lucide-react';
import type { Machine } from '@/types/cmms';
import { apiFetch, fetchMachinesOnce } from '@/lib/services/cmmsService';
import { useToast } from '@/context/ToastContext';

interface AssetBulkEditSheetProps {
  machines: Machine[];
}

type EditableField =
  | 'newId'
  | 'name'
  | 'brand'
  | 'model'
  | 'serialNo'
  | 'category'
  | 'type'
  | 'unit'
  | 'zone'
  | 'currentLine'
  | 'stationNo'
  | 'purchaseDate'
  | 'cost'
  | 'status'
  | 'ownershipType';

interface ColumnDef {
  key: EditableField;
  label: string;
  width: string;
  inputType: 'text' | 'number' | 'select';
  options?: string[];
  placeholder?: string;
}

const COLUMNS: ColumnDef[] = [
  { key: 'name', label: 'Asset Name', width: 'min-w-[170px]', inputType: 'text' },
  { key: 'brand', label: 'Brand', width: 'min-w-[120px]', inputType: 'text' },
  { key: 'model', label: 'Model', width: 'min-w-[130px]', inputType: 'text' },
  { key: 'serialNo', label: 'Serial No', width: 'min-w-[130px]', inputType: 'text' },
  {
    key: 'category',
    label: 'Category',
    width: 'min-w-[130px]',
    inputType: 'select',
    options: ['MACHINE', 'FURNITURE', 'TABLE', 'CHAIR', 'VEHICLE', 'UTILITY', 'LIGHT', 'FAN', 'APPLIANCE'],
  },
  { key: 'type', label: 'Type', width: 'min-w-[120px]', inputType: 'text' },
  {
    key: 'unit',
    label: 'Unit',
    width: 'min-w-[120px]',
    inputType: 'select',
    options: ['UNIT - 1', 'UNIT-2'],
  },
  { key: 'zone', label: 'Zone', width: 'min-w-[120px]', inputType: 'text' },
  { key: 'currentLine', label: 'Line / Area', width: 'min-w-[140px]', inputType: 'text' },
  { key: 'stationNo', label: 'Station', width: 'min-w-[100px]', inputType: 'text' },
  { key: 'purchaseDate', label: 'Year / Date', width: 'min-w-[125px]', inputType: 'text', placeholder: 'YYYY or YYYY-MM-DD' },
  { key: 'cost', label: 'Cost (₹)', width: 'min-w-[105px]', inputType: 'number' },
  {
    key: 'status',
    label: 'Status',
    width: 'min-w-[155px]',
    inputType: 'select',
    options: ['ACTIVE', 'IDLE', 'BUFFER', 'BREAKDOWN', 'UNDER_MAINTENANCE', 'SCRAP'],
  },
  {
    key: 'ownershipType',
    label: 'Ownership',
    width: 'min-w-[115px]',
    inputType: 'select',
    options: ['', 'OWNED', 'LEASED', 'RENTED'],
  },
];

function getBaseValue(machine: Machine, field: EditableField): string {
  if (field === 'newId') return machine.id;
  const rec = machine as unknown as Record<string, unknown>;
  const val = rec[field];
  if (field === 'cost') return val === undefined || val === null ? '0' : String(val);
  return val === undefined || val === null ? '' : String(val);
}

export function AssetBulkEditSheet({ machines }: AssetBulkEditSheetProps) {
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [search, setSearch] = useState('');
  const [unitFilter, setUnitFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [fillColumn, setFillColumn] = useState<EditableField>('zone');
  const [fillValue, setFillValue] = useState('');
  const [edits, setEdits] = useState<Record<string, Partial<Record<EditableField, string>>>>({});
  const [errorMsg, setErrorMsg] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (open) dialogRef.current?.showModal();
  }, [open]);

  const sortedMachines = useMemo(() => {
    const parseSerial = (m: Machine): number | null => {
      const rec = m as unknown as Record<string, unknown>;
      const raw = rec.sNo ?? m.serialNo;
      if (raw === undefined || raw === null || raw === '') return null;
      const num = Number(String(raw).trim());
      return Number.isFinite(num) ? num : null;
    };
    return [...machines].sort((a, b) => {
      const sa = parseSerial(a);
      const sb = parseSerial(b);
      if (sa !== null && sb !== null && sa !== sb) return sa - sb;
      if (sa !== null && sb === null) return -1;
      if (sa === null && sb !== null) return 1;
      return String(a.id || '').localeCompare(String(b.id || ''), undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [machines]);

  const filteredMachines = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortedMachines.filter((m) => {
      if (modifiedOnly && !edits[m.id]) return false;
      if (unitFilter !== 'ALL' && String(m.unit || '') !== unitFilter) return false;
      if (statusFilter !== 'ALL' && String(m.status || '').toUpperCase() !== statusFilter) return false;
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        String(m.name || '').toLowerCase().includes(q) ||
        String(m.brand || '').toLowerCase().includes(q) ||
        String(m.model || '').toLowerCase().includes(q) ||
        String(m.serialNo || '').toLowerCase().includes(q) ||
        String(m.currentLine || '').toLowerCase().includes(q) ||
        String(m.zone || '').toLowerCase().includes(q)
      );
    });
  }, [sortedMachines, search, unitFilter, statusFilter, modifiedOnly, edits]);

  const editedRowCount = Object.keys(edits).length;

  const getCellValue = (machine: Machine, field: EditableField): string => {
    const edited = edits[machine.id];
    if (edited && Object.hasOwn(edited, field)) return edited[field] ?? '';
    return getBaseValue(machine, field);
  };

  const isCellDirty = (machine: Machine, field: EditableField): boolean => {
    const edited = edits[machine.id];
    return Boolean(edited && Object.hasOwn(edited, field));
  };

  const setCellValue = (machine: Machine, field: EditableField, value: string) => {
    const base = getBaseValue(machine, field);
    setEdits((prev) => {
      const next = { ...prev };
      const rowEdits = { ...(next[machine.id] || {}) };
      if (value === base) {
        delete rowEdits[field];
      } else {
        rowEdits[field] = value;
      }
      if (Object.keys(rowEdits).length === 0) {
        delete next[machine.id];
      } else {
        next[machine.id] = rowEdits;
      }
      return next;
    });
  };

  const handlePaste = (
    e: React.ClipboardEvent<HTMLInputElement | HTMLSelectElement>,
    startRowIdx: number,
    startColIdx: number
  ) => {
    const text = e.clipboardData.getData('text/plain');
    // Only intercept multi-cell Excel/Sheets TSV pastes
    if (!text.includes('\t') && !text.includes('\n')) return;
    e.preventDefault();

    const matrix = text
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => line.split('\t'));

    setEdits((prev) => {
      const next = { ...prev };
      matrix.forEach((cols, rOffset) => {
        const machine = filteredMachines[startRowIdx + rOffset];
        if (!machine) return;
        const rowEdits = { ...(next[machine.id] || {}) };
        cols.forEach((cellVal, cOffset) => {
          const targetColIdx = startColIdx + cOffset;
          const cleaned = cellVal.trim();
          const fieldKey: EditableField | undefined =
            targetColIdx === -1 ? 'newId' : COLUMNS[targetColIdx]?.key;
          if (!fieldKey) return;
          const base = getBaseValue(machine, fieldKey);
          if (cleaned === base) delete rowEdits[fieldKey];
          else rowEdits[fieldKey] = cleaned;
        });
        if (Object.keys(rowEdits).length === 0) delete next[machine.id];
        else next[machine.id] = rowEdits;
      });
      return next;
    });
    showToast(`Pasted ${matrix.length} row(s) from clipboard`, 'success');
  };

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>,
    rowIdx: number,
    colIdx: number
  ) => {
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      if (e.currentTarget.tagName === 'SELECT' && e.key === 'ArrowDown') return;
      e.preventDefault();
      const target = dialogRef.current?.querySelector<HTMLElement>(
        `[data-cell="${rowIdx + 1}-${colIdx}"]`
      );
      target?.focus();
    } else if (e.key === 'ArrowUp') {
      if (e.currentTarget.tagName === 'SELECT') return;
      e.preventDefault();
      const target = dialogRef.current?.querySelector<HTMLElement>(
        `[data-cell="${rowIdx - 1}-${colIdx}"]`
      );
      target?.focus();
    }
  };

  const handleFillFiltered = () => {
    if (filteredMachines.length === 0) return;
    setEdits((prev) => {
      const next = { ...prev };
      for (const machine of filteredMachines) {
        const base = getBaseValue(machine, fillColumn);
        const rowEdits = { ...(next[machine.id] || {}) };
        if (fillValue === base) delete rowEdits[fillColumn];
        else rowEdits[fillColumn] = fillValue;
        if (Object.keys(rowEdits).length === 0) delete next[machine.id];
        else next[machine.id] = rowEdits;
      }
      return next;
    });
    showToast(`Filled "${fillValue}" in ${filteredMachines.length} row(s)`, 'success');
  };

  const handleNumberIdsSequential = () => {
    if (filteredMachines.length === 0) return;
    setEdits((prev) => {
      const next = { ...prev };
      filteredMachines.forEach((machine, idx) => {
        const targetId = String(idx + 1);
        const rowEdits = { ...(next[machine.id] || {}) };
        if (targetId === machine.id) delete rowEdits.newId;
        else rowEdits.newId = targetId;
        if (Object.keys(rowEdits).length === 0) delete next[machine.id];
        else next[machine.id] = rowEdits;
      });
      return next;
    });
    showToast(`Numbered Asset IDs 1 to ${filteredMachines.length}. Click Save Changes to apply.`, 'success');
  };

  const handleRevertRow = (id: string) => {
    setEdits((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleExportExcel = async () => {
    const XLSX = await import('xlsx');
    const rows = filteredMachines.map((m) => {
      const obj: Record<string, string | number> = { 'Asset ID': m.id };
      for (const col of COLUMNS) {
        const val = getCellValue(m, col.key);
        obj[col.label] = col.key === 'cost' ? Number(val) || 0 : val;
      }
      return obj;
    });
    const sheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Assets');
    XLSX.writeFile(workbook, `assets-bulk-edit-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleSave = async () => {
    const rows = Object.entries(edits).map(([id, updates]) => ({ id, updates }));
    if (rows.length === 0) return;
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await apiFetch('/api/machines/bulk-edit', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save changes.');
      }
      await fetchMachinesOnce(true);
      setEdits({});
      if (Array.isArray(data.errors) && data.errors.length > 0) {
        setErrorMsg(`Saved ${data.savedRows} row(s). Issues: ${data.errors.slice(0, 3).join(' | ')}`);
        showToast(`Saved ${data.savedRows} row(s) with ${data.errors.length} issue(s)`, 'error');
      } else {
        showToast(`Saved ${data.savedRows} asset(s) successfully!`, 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save changes.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteFiltered = async () => {
    if (filteredMachines.length === 0) return;
    const count = filteredMachines.length;
    const confirmText = window.prompt(
      `This will permanently delete ${count} visible asset(s). Type DELETE to confirm:`
    );
    if (confirmText?.trim() !== 'DELETE') {
      if (confirmText !== null) showToast('Deletion cancelled — type DELETE exactly to confirm.', 'error');
      return;
    }
    setDeleting(true);
    setErrorMsg('');
    try {
      const ids = filteredMachines.map((m) => m.id);
      const res = await apiFetch('/api/machines/bulk-edit', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to delete assets.');
      }
      setEdits({});
      await fetchMachinesOnce(true);
      showToast(`Deleted ${data.deletedCount} asset(s). You can now upload the new Excel file.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete assets.';
      setErrorMsg(msg);
      showToast(msg, 'error');
    } finally {
      setDeleting(false);
    }
  };

  const close = () => {
    if (saving || deleting) return;
    setOpen(false);
    setErrorMsg('');
  };

  const selectedFillCol = COLUMNS.find((c) => c.key === fillColumn) || COLUMNS[0];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-100 transition cursor-pointer"
      >
        <Sheet className="w-3.5 h-3.5" />
        <span>Bulk Edit (Sheet)</span>
      </button>

      {open && (
        <dialog
          ref={dialogRef}
          aria-label="Bulk Edit Assets Spreadsheet"
          onCancel={(e) => {
            e.preventDefault();
            close();
          }}
          className="m-auto w-[96vw] max-w-[96vw] h-[92vh] max-h-[92vh] rounded-2xl bg-white p-0 shadow-2xl backdrop:bg-slate-950/60 overflow-hidden"
        >
          <div className="flex flex-col h-full">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-900 px-5 py-3.5 text-white shrink-0">
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-lg bg-emerald-500/20 text-emerald-300">
                  <Sheet className="w-4 h-4" />
                </span>
                <div>
                  <h2 className="text-sm sm:text-base font-bold leading-tight">
                    Bulk Edit Assets — Excel Sheet View
                  </h2>
                  <p className="text-[11px] text-slate-300">
                    Edit cells inline, paste directly from Excel/Google Sheets, press Enter/Arrows to move rows. Year-only dates (e.g. 2024) save as YYYY-01-01.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving || deleting || filteredMachines.length === 0}
                  onClick={() => void handleDeleteFiltered()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {deleting ? 'Deleting...' : `Delete Visible (${filteredMachines.length})`}
                </button>
                {editedRowCount > 0 && (
                  <span className="px-2.5 py-1 rounded-full bg-amber-400/20 border border-amber-300/40 text-amber-200 text-xs font-bold">
                    {editedRowCount} row(s) edited
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleExportExcel()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/20 px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Excel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={close}
                  aria-label="Close bulk editor"
                  className="rounded-lg p-1.5 hover:bg-white/15 disabled:opacity-50 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Filter & Fill Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search ID, name, brand, line..."
                    className="pl-8 pr-3 py-1.5 w-56 rounded-lg border border-slate-300 bg-white text-xs focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <select
                  value={unitFilter}
                  onChange={(e) => setUnitFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="ALL">All Units</option>
                  <option value="UNIT - 1">UNIT - 1</option>
                  <option value="UNIT-2">UNIT-2</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="IDLE">IDLE</option>
                  <option value="BUFFER">BUFFER</option>
                  <option value="BREAKDOWN">BREAKDOWN</option>
                  <option value="UNDER_MAINTENANCE">UNDER_MAINTENANCE</option>
                  <option value="SCRAP">SCRAP</option>
                </select>
                <button
                  type="button"
                  onClick={handleNumberIdsSequential}
                  disabled={filteredMachines.length === 0}
                  title="Set Asset IDs sequentially from 1 to total visible rows"
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 px-2.5 py-1.5 text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  # IDs 1 → {filteredMachines.length}
                </button>
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer ml-1">
                  <input
                    type="checkbox"
                    checked={modifiedOnly}
                    onChange={(e) => setModifiedOnly(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600"
                  />
                  Modified only
                </label>
              </div>

              {/* Fill column across filtered rows */}
              <div className="flex flex-wrap items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1">
                <span className="text-[11px] font-bold text-slate-500">Fill:</span>
                <select
                  value={fillColumn}
                  onChange={(e) => {
                    setFillColumn(e.target.value as EditableField);
                    setFillValue('');
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium"
                >
                  {COLUMNS.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
                {selectedFillCol.inputType === 'select' ? (
                  <select
                    value={fillValue}
                    onChange={(e) => setFillValue(e.target.value)}
                    className="rounded border border-slate-200 px-2 py-1 text-xs w-32"
                  >
                    <option value="">Select value</option>
                    {selectedFillCol.options?.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt || '(blank)'}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={selectedFillCol.inputType === 'number' ? 'number' : 'text'}
                    value={fillValue}
                    onChange={(e) => setFillValue(e.target.value)}
                    placeholder="New value..."
                    className="rounded border border-slate-200 px-2 py-1 text-xs w-28"
                  />
                )}
                <button
                  type="button"
                  onClick={handleFillFiltered}
                  className="inline-flex items-center gap-1 rounded bg-slate-800 hover:bg-slate-700 text-white px-2.5 py-1 text-[11px] font-bold cursor-pointer"
                >
                  <ArrowDownToLine className="w-3 h-3" />
                  Apply ({filteredMachines.length})
                </button>
              </div>
            </div>

            {errorMsg && (
              <div role="alert" className="bg-rose-50 border-b border-rose-200 px-4 py-2 text-xs font-medium text-rose-800 shrink-0">
                {errorMsg}
              </div>
            )}

            {/* Spreadsheet Grid */}
            <div className="flex-1 overflow-auto bg-white">
              <table className="w-full border-collapse text-xs">
                <thead className="sticky top-0 z-20 bg-slate-100 text-slate-700 shadow-xs">
                  <tr>
                    <th className="sticky left-0 z-30 bg-slate-200 border border-slate-300 px-2 py-2 text-center font-bold w-10">
                      #
                    </th>
                    <th className="sticky left-10 z-30 bg-slate-200 border border-slate-300 px-2.5 py-2 text-left font-bold min-w-[140px]">
                      Asset ID
                    </th>
                    {COLUMNS.map((col) => (
                      <th
                        key={col.key}
                        className={`border border-slate-300 px-2.5 py-2 text-left font-bold whitespace-nowrap ${col.width}`}
                      >
                        {col.label}
                      </th>
                    ))}
                    <th className="border border-slate-300 px-2 py-2 text-center font-bold w-14">
                      Reset
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMachines.length === 0 ? (
                    <tr>
                      <td colSpan={COLUMNS.length + 3} className="p-8 text-center text-slate-500">
                        No assets match your current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredMachines.map((machine, rowIdx) => {
                      const rowDirty = Boolean(edits[machine.id]);
                      return (
                        <tr
                          key={machine.id}
                          className={rowDirty ? 'bg-amber-50/40' : 'hover:bg-slate-50/70'}
                        >
                          <td className="sticky left-0 z-10 bg-slate-50 border border-slate-200 px-2 py-1 text-center text-[11px] font-mono text-slate-500">
                            {rowIdx + 1}
                          </td>
                          <td
                            className={`sticky left-10 z-10 border border-slate-200 p-0 font-mono font-bold whitespace-nowrap ${
                              isCellDirty(machine, 'newId') ? 'bg-amber-100/90' : rowDirty ? 'bg-amber-50' : 'bg-white'
                            }`}
                          >
                            <input
                              type="text"
                              data-cell={`${rowIdx}--1`}
                              value={getCellValue(machine, 'newId')}
                              onChange={(e) => setCellValue(machine, 'newId', e.target.value)}
                              onPaste={(e) => handlePaste(e, rowIdx, -1)}
                              onKeyDown={(e) => handleKeyDown(e, rowIdx, -1)}
                              aria-label={`Asset ID for ${machine.id}`}
                              className="w-full h-full px-2.5 py-1.5 font-mono text-xs font-bold text-slate-800 bg-transparent outline-none focus:bg-white focus:ring-2 focus:ring-inset focus:ring-emerald-500"
                            />
                          </td>
                          {COLUMNS.map((col, colIdx) => {
                            const dirty = isCellDirty(machine, col.key);
                            const value = getCellValue(machine, col.key);
                            const cellClass = `w-full h-full px-2 py-1.5 text-xs bg-transparent outline-none focus:bg-white focus:ring-2 focus:ring-inset focus:ring-emerald-500 ${
                              dirty ? 'bg-amber-100/70 font-semibold text-amber-950' : 'text-slate-800'
                            }`;
                            return (
                              <td key={col.key} className="border border-slate-200 p-0">
                                {col.inputType === 'select' ? (
                                  <select
                                    data-cell={`${rowIdx}-${colIdx}`}
                                    value={value}
                                    onChange={(e) => setCellValue(machine, col.key, e.target.value)}
                                    onPaste={(e) => handlePaste(e, rowIdx, colIdx)}
                                    onKeyDown={(e) => handleKeyDown(e, rowIdx, colIdx)}
                                    className={cellClass}
                                  >
                                    {!col.options?.includes(value) && value && (
                                      <option value={value}>{value}</option>
                                    )}
                                    {col.options?.map((opt) => (
                                      <option key={opt} value={opt}>
                                        {opt || '—'}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <input
                                    type={col.inputType}
                                    min={col.inputType === 'number' ? 0 : undefined}
                                    data-cell={`${rowIdx}-${colIdx}`}
                                    value={value}
                                    placeholder={col.placeholder}
                                    onChange={(e) => setCellValue(machine, col.key, e.target.value)}
                                    onPaste={(e) => handlePaste(e, rowIdx, colIdx)}
                                    onKeyDown={(e) => handleKeyDown(e, rowIdx, colIdx)}
                                    className={cellClass}
                                  />
                                )}
                              </td>
                            );
                          })}
                          <td className="border border-slate-200 px-1 py-1 text-center">
                            {rowDirty && (
                              <button
                                type="button"
                                onClick={() => handleRevertRow(machine.id)}
                                title="Revert row changes"
                                className="p-1 rounded hover:bg-amber-200/70 text-amber-800 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 shrink-0">
              <div className="text-xs text-slate-600">
                Showing <strong>{filteredMachines.length}</strong> of <strong>{machines.length}</strong> assets
                {editedRowCount > 0 && (
                  <span className="ml-2 font-semibold text-amber-700">
                    • {editedRowCount} unsaved row(s)
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving || deleting || filteredMachines.length === 0}
                  onClick={() => void handleDeleteFiltered()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {deleting ? 'Deleting...' : `Delete Visible (${filteredMachines.length})`}
                </button>
                {editedRowCount > 0 && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setEdits({})}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Revert All
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={close}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={saving || editedRowCount === 0}
                  onClick={() => void handleSave()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-bold text-white shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? 'Saving...' : `Save ${editedRowCount > 0 ? editedRowCount : ''} Changes`}
                </button>
              </div>
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
