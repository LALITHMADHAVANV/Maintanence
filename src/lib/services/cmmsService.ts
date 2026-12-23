import { normalizeMachineLocation } from '@/lib/machineZone';
import {
  Machine,
  MachineStatus,
  SparePart,
  RepairTicket,
  RepairUrgency,
  PPMSchedule,
  FloorLine,
  PartRequisition,
  RequisitionStatus,
  AppNotification,
} from '@/types/cmms';

// Local storage keys for offline/immediate UI responsiveness
const STORAGE_KEYS = {
  MACHINES: 'sahana_machines',
  PARTS: 'sahana_parts',
  REPAIRS: 'sahana_repairs',
  PPM: 'sahana_ppm',
  REQUISITIONS: 'sahana_requisitions',
  NOTIFICATIONS: 'sahana_notifications',
  SEEDED: 'sahana_seeded',
};

// In-memory subscriber registry for reactive updates
type Listener<T> = (data: T) => void;
const listeners = {
  machines: new Set<Listener<Machine[]>>(),
  parts: new Set<Listener<SparePart[]>>(),
  repairs: new Set<Listener<RepairTicket[]>>(),
  ppm: new Set<Listener<PPMSchedule[]>>(),
  requisitions: new Set<Listener<PartRequisition[]>>(),
  notifications: new Set<Listener<AppNotification[]>>(),
};

function getActiveTenant(): string {
  if (typeof window === 'undefined') return 'sahana';
  try {
    const active = localStorage.getItem('cmms_active_company') || localStorage.getItem('cmms_active_tenant');
    if (active) {
      const a = active.toLowerCase().trim();
      if (a === 'maintanence' || a === 'sahana') return 'sahana';
      return a;
    }
    const stored = localStorage.getItem('cmms_current_user') || localStorage.getItem('sahana_current_user');
    if (stored) {
      const u = JSON.parse(stored);
      if (u?.companySlug) return u.companySlug.toLowerCase().trim();
      const email = (u?.email || '').toLowerCase();
      const company = (u?.company || '').toLowerCase();
      if (email.includes('texplus') || company.includes('texplus')) return 'texplus';
      return 'sahana';
    }
  } catch { }
  return 'sahana';
}

function getLocal<T>(key: string, defaultVal: T): T {
  if (typeof window === 'undefined') return defaultVal;
  try {
    const tenant = getActiveTenant();
    const tenantKey = `${tenant}_${key}`;
    const scopedRaw = localStorage.getItem(tenantKey);
    if (scopedRaw) return JSON.parse(scopedRaw);

    if (tenant === 'maintanence' || tenant === 'sahana') {
      const raw = localStorage.getItem(key) || localStorage.getItem(key.replace('sahana_', 'textech_'));
      return raw ? JSON.parse(raw) : defaultVal;
    }
    return defaultVal;
  } catch {
    return defaultVal;
  }
}

function setLocal<T>(key: string, val: T): void {
  if (typeof window === 'undefined') return;
  try {
    const tenant = getActiveTenant();
    const tenantKey = `${tenant}_${key}`;
    localStorage.setItem(tenantKey, JSON.stringify(val));
    if (tenant === 'maintanence' || tenant === 'sahana') {
      localStorage.setItem(key, JSON.stringify(val));
    }
  } catch (err) {
    console.warn('LocalStorage error:', err);
  }
}

function notifyLocal<T>(channel: keyof typeof listeners, data: T) {
  listeners[channel].forEach((listener) => {
    try {
      (listener as Listener<T>)(data);
    } catch (e) {
      console.error(`Listener error on ${channel}:`, e);
    }
  });
}

export function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  const target = url;
  const headers = new Headers(init?.headers);

  if (typeof window !== 'undefined') {
    try {
      const activeTenant = getActiveTenant();
      if (activeTenant) {
        headers.set('x-company-slug', activeTenant);
        headers.set('x-tenant-id', activeTenant);
      }
    } catch { }
  }

  const isRead = !init?.method || ['GET', 'HEAD'].includes(init.method.toUpperCase());
  // Allow development route compilation to finish before falling back.
  const readTimeoutMs = process.env.NODE_ENV === 'development' ? 60000 : 20000;
  const signal = isRead
    ? (init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(readTimeoutMs)]) : AbortSignal.timeout(readTimeoutMs))
    : init?.signal;
  return fetch(target, { credentials: 'include', ...init, headers, signal });
}

/**
 * Initialize local storage state (Seed injection disabled per multi-tenant architecture)
 */
export function initLocalSeedData(): void {
  // Requirement 6: "Never create sample, seed, or demo data."
  return;
}

/**
 * Clear all demo work orders & repair tickets from MongoDB and local storage
 */
export async function clearAllRepairs(): Promise<void> {
  if (typeof window !== 'undefined') {
    setLocal(STORAGE_KEYS.REPAIRS, []);
    setLocal(STORAGE_KEYS.NOTIFICATIONS, []);
    localStorage.removeItem(STORAGE_KEYS.REPAIRS);
    localStorage.removeItem('sahana_repairs');
    localStorage.removeItem('textech_repairs');
    notifyLocal('repairs', []);
    notifyLocal('notifications', []);
  }
  try {
    await apiFetch('/api/repairs?all=true', { method: 'DELETE' });
  } catch (err) {
    console.error('Failed to clear repairs from MongoDB:', err);
  }
}

/**
 * Reset local database to empty/initial
 */
export async function resetToSeedData(): Promise<void> {
  if (typeof window !== 'undefined') {
    setLocal(STORAGE_KEYS.MACHINES, []);
    setLocal(STORAGE_KEYS.PARTS, []);
    setLocal(STORAGE_KEYS.REPAIRS, []);
    setLocal(STORAGE_KEYS.PPM, []);
    setLocal(STORAGE_KEYS.REQUISITIONS, []);
    localStorage.removeItem(STORAGE_KEYS.SEEDED);

    notifyLocal('machines', []);
    notifyLocal('parts', []);
    notifyLocal('repairs', []);
    notifyLocal('ppm', []);
    notifyLocal('requisitions', []);
  }
}

/* ======================================================================
   MACHINES SERVICE (MongoDB via /api/machines)
   ====================================================================== */

let lastFetchMachinesTime = 0;
let inFlightMachines: Promise<void> | null = null;

export async function fetchMachinesOnce(force = false): Promise<void> {
  // Reuse pending reads even when a refresh is forced.
  if (inFlightMachines) return inFlightMachines;
  const now = Date.now();
  if (!force && now - lastFetchMachinesTime < 3000) {
    return;
  }
  lastFetchMachinesTime = now;
  inFlightMachines = (async () => {
    try {
      const res = await apiFetch('/api/machines');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        const machines = json.data.map((machine: Machine) => normalizeMachineLocation(machine, getActiveTenant()));
        setLocal(STORAGE_KEYS.MACHINES, machines);
        notifyLocal('machines', machines);
      }
    } catch (err) {
      console.warn('MongoDB fetch machines fallback:', err);
    } finally {
      inFlightMachines = null;
    }
  })();
  return inFlightMachines;
}

export function subscribeMachines(callback: (machines: Machine[]) => void): () => void {
  initLocalSeedData();
  const current = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []).map(machine => normalizeMachineLocation(machine, getActiveTenant()));
  callback(current);
  listeners.machines.add(callback);

  fetchMachinesOnce();

  return () => {
    listeners.machines.delete(callback);
  };
}

export async function createMachine(machine: Machine): Promise<void> {
  machine = normalizeMachineLocation(machine, getActiveTenant());
  const current = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);
  const existsIndex = current.findIndex((m) => m.id.toLowerCase() === machine.id.toLowerCase());
  let updated: Machine[];

  if (existsIndex >= 0) {
    updated = [...current];
    updated[existsIndex] = machine;
  } else {
    updated = [machine, ...current];
  }
  setLocal(STORAGE_KEYS.MACHINES, updated);
  notifyLocal('machines', updated);

  try {
    await apiFetch('/api/machines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(machine),
    });
  } catch (e) {
    console.error('MongoDB createMachine error:', e);
  }
}

export async function relocateMachine(
  machineId: string,
  targetLine: FloorLine,
  stationNo: string = '',
  reason: string = 'Line rebalancing',
  mechanicName: string = 'Staff'
): Promise<void> {
  let currentMachines = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);
  let machine = currentMachines.find((m) => m.id.toLowerCase() === machineId.toLowerCase());
  if (!machine) {
    const fetchRes = await apiFetch(`/api/machines?id=${encodeURIComponent(machineId)}`);
    const fetchJson = await fetchRes.json().catch(() => null);
    if (fetchRes.ok && fetchJson?.data) {
      machine = normalizeMachineLocation(fetchJson.data as Machine, getActiveTenant());
      currentMachines = [machine, ...currentMachines];
    }
  }
  if (!machine) {
    throw new Error(`Machine ${machineId} not found`);
  }

  const canonicalId = machine.id;
  const oldLine = machine.currentLine;
  const oldStation = machine.stationNo || '';
  const newStation = stationNo.trim();
  const newStatus = targetLine === 'Buffer Workshop' ? 'BUFFER' : targetLine === 'Scrap Bay' ? 'SCRAP' : 'ACTIVE';
  const movedAt = new Date().toISOString();

  const moveRecord = {
    fromLine: oldLine,
    ...(oldStation ? { fromStation: oldStation } : {}),
    toLine: targetLine,
    ...(newStation ? { toStation: newStation } : {}),
    movedAt,
    movedBy: mechanicName,
    reason,
  };

  const patchRes = await apiFetch('/api/machines', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: canonicalId,
      updates: {
        currentLine: targetLine,
        area: targetLine,
        department: targetLine.includes('Line') ? 'Sewing Floor' : (targetLine as any),
        ...(newStation ? { stationNo: newStation } : {}),
        status: newStatus,
        previousLine: oldLine,
        ...(oldStation ? { previousStation: oldStation } : {}),
        lastMovedAt: movedAt,
        lastMovedReason: reason,
        lastMovedBy: mechanicName,
        relocationHistory: [moveRecord, ...(machine.relocationHistory || [])],
      },
    }),
  });
  if (!patchRes.ok) {
    const payload = await patchRes.json().catch(() => null);
    throw new Error(payload?.error || 'Failed to relocate machine');
  }

  const updatedMachines = currentMachines.map((m) =>
    m.id === canonicalId
      ? {
        ...m,
        currentLine: targetLine,
        area: targetLine,
        department: targetLine.includes('Line') ? 'Sewing Floor' : (targetLine as any),
        stationNo: newStation,
        status: newStatus,
        previousLine: oldLine,
        previousStation: oldStation,
        lastMovedAt: movedAt,
        lastMovedReason: reason,
        lastMovedBy: mechanicName,
        relocationHistory: [moveRecord, ...(m.relocationHistory || [])],
      }
      : m
  );
  setLocal(STORAGE_KEYS.MACHINES, updatedMachines);
  notifyLocal('machines', updatedMachines);

  // Log relocation event in repairs history ledger
  const relocationRecord: RepairTicket = {
    id: `HIST-${Date.now().toString().slice(-4)}`,
    machineId: canonicalId,
    machineType: machine.typeName || machine.type,
    line: targetLine,
    reportedAt: movedAt,
    reportedBy: mechanicName,
      faultCategory: 'Line Rebalancing',
      faultDetails: `Relocated from ${oldLine} to ${targetLine}. Reason: ${reason}`,
      urgency: 'WARNING',
      status: 'COMPLETED',
      attendedBy: mechanicName,
      resolvedAt: movedAt,
      downtimeMinutes: 15,
      actionTaken: `Transferred machine from ${oldLine} to ${targetLine}. Re-leveled on floor, connected pneumatics, and tested sewing tension.`,
    partsUsed: [],
  };

  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const updatedRepairs = [relocationRecord, ...currentRepairs];
  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);

  try {
    await apiFetch('/api/repairs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(relocationRecord),
    });
  } catch (e) {
    console.error('MongoDB relocateMachine history log error:', e);
  }
}

export async function bulkLineChangeMachines(input: {
  machineIds: string[];
  targetLine: string;
  targetZone?: string;
  remarks: string;
  styleNo?: string;
  ocnNo?: string;
  layoutProofImage?: string;
  layoutProofName?: string;
}): Promise<{ updatedCount: number; message: string }> {
  const res = await apiFetch('/api/machines/bulk-line-change', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.success) {
    throw new Error(payload?.error || 'Failed to update machine lines.');
  }

  await Promise.all([fetchMachinesOnce(true), fetchRepairsOnce(true)]);
  return {
    updatedCount: Number(payload.updatedCount) || input.machineIds.length,
    message: typeof payload.message === 'string' ? payload.message : 'Bulk line change completed.',
  };
}

export async function updateMachineStatus(
  machineId: string,
  status: MachineStatus
): Promise<void> {
  const currentMachines = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);
  const updatedMachines = currentMachines.map((m) =>
    m.id === machineId ? { ...m, status } : m
  );
  setLocal(STORAGE_KEYS.MACHINES, updatedMachines);
  notifyLocal('machines', updatedMachines);

  try {
    await apiFetch('/api/machines', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: machineId, updates: { status } }),
    });
  } catch (e) {
    console.error('MongoDB updateMachineStatus error:', e);
  }
}

export async function updateMachine(
  machineId: string,
  updates: Partial<Machine>
): Promise<void> {
  const currentMachines = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);
  const originalMachine = currentMachines.find(machine => machine.id === machineId);
  if (originalMachine) {
    const location = normalizeMachineLocation({ ...originalMachine, ...updates }, getActiveTenant());
    updates = { ...updates, zone: location.zone, currentLine: location.currentLine, ...(location.area !== undefined ? { area: location.area } : {}), ...(location.location !== undefined ? { location: location.location } : {}) };
  }
  const updatedMachines = currentMachines.map((m) =>
    m.id === machineId ? { ...m, ...updates } : m
  );
  setLocal(STORAGE_KEYS.MACHINES, updatedMachines);
  notifyLocal('machines', updatedMachines);

  try {
    await apiFetch('/api/machines', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: machineId, updates }),
    });
  } catch (e) {
    console.error('MongoDB updateMachine error:', e);
  }
}

export async function deleteMachine(machineId: string): Promise<void> {
  const currentMachines = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);
  const updatedMachines = currentMachines.filter((m) => m.id !== machineId);
  setLocal(STORAGE_KEYS.MACHINES, updatedMachines);
  notifyLocal('machines', updatedMachines);

  try {
    await apiFetch('/api/machines', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: machineId }),
    });
  } catch (e) {
    console.error('MongoDB deleteMachine error:', e);
  }
}

/* ======================================================================
   SPARE PARTS SERVICE (MongoDB via /api/parts)
   ====================================================================== */

let lastFetchPartsTime = 0;
let inFlightParts: Promise<void> | null = null;

export async function fetchPartsOnce(force = false): Promise<void> {
  // Reuse pending reads even when a refresh is forced.
  if (inFlightParts) return inFlightParts;
  const now = Date.now();
  if (!force && now - lastFetchPartsTime < 3000) {
    return;
  }
  lastFetchPartsTime = now;
  inFlightParts = (async () => {
    try {
      const res = await apiFetch('/api/parts');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setLocal(STORAGE_KEYS.PARTS, json.data);
        notifyLocal('parts', json.data);
      }
    } catch (err) {
      console.warn('MongoDB fetch parts fallback:', err);
    } finally {
      inFlightParts = null;
    }
  })();
  return inFlightParts;
}

export function subscribeParts(callback: (parts: SparePart[]) => void): () => void {
  initLocalSeedData();
  const current = getLocal<SparePart[]>(STORAGE_KEYS.PARTS, []);
  callback(current);
  listeners.parts.add(callback);

  fetchPartsOnce();

  return () => {
    listeners.parts.delete(callback);
  };
}

export async function adjustPartStock(partId: string, delta: number): Promise<void> {
  const currentParts = getLocal<SparePart[]>(STORAGE_KEYS.PARTS, []);
  const target = currentParts.find((p) => p.partId === partId);
  if (!target) return;

  const newStock = Math.max(0, target.stock + delta);
  const updatedParts = currentParts.map((p) =>
    p.partId === partId ? { ...p, stock: newStock } : p
  );
  setLocal(STORAGE_KEYS.PARTS, updatedParts);
  notifyLocal('parts', updatedParts);

  try {
    await apiFetch('/api/parts', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partId, updates: { stock: newStock } }),
    });
  } catch (e) {
    console.error('MongoDB adjustPartStock error:', e);
  }
}

export async function restockPart(partId: string, quantity: number, poRef?: string, vendor?: string, purchaseDate?: string): Promise<void> {
  if (quantity <= 0) return;
  const currentParts = getLocal<SparePart[]>(STORAGE_KEYS.PARTS, []);
  const target = currentParts.find((p) => p.partId === partId);
  if (!target) return;

  const newStock = target.stock + quantity;
  const updates: Partial<SparePart> = { stock: newStock };
  if (vendor?.trim()) updates.vendor = vendor.trim();
  if (purchaseDate?.trim()) updates.purchaseDate = purchaseDate.trim();
  const updatedParts = currentParts.map((p) =>
    p.partId === partId ? { ...p, ...updates } : p
  );
  setLocal(STORAGE_KEYS.PARTS, updatedParts);
  notifyLocal('parts', updatedParts);

  try {
    await apiFetch('/api/parts', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partId, updates }),
    });
  } catch (e) {
    console.error('MongoDB restockPart error:', e);
  }
}

/* ======================================================================
   REPAIRS & WORK ORDERS SERVICE (MongoDB via /api/repairs)
   ====================================================================== */

let lastFetchRepairsTime = 0;
let inFlightRepairs: Promise<void> | null = null;

export async function fetchRepairsOnce(force = false): Promise<void> {
  // Reuse pending reads even when a refresh is forced.
  if (inFlightRepairs) return inFlightRepairs;
  const now = Date.now();
  if (!force && now - lastFetchRepairsTime < 3000) {
    return;
  }
  lastFetchRepairsTime = now;
  inFlightRepairs = (async () => {
    try {
      const res = await apiFetch('/api/repairs');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setLocal(STORAGE_KEYS.REPAIRS, json.data);
        notifyLocal('repairs', json.data);
      }
    } catch (err) {
      console.warn('MongoDB fetch repairs fallback:', err);
    } finally {
      inFlightRepairs = null;
    }
  })();
  return inFlightRepairs;
}

export function subscribeRepairs(callback: (repairs: RepairTicket[]) => void): () => void {
  initLocalSeedData();
  const current = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  callback(current);
  listeners.repairs.add(callback);

  fetchRepairsOnce();

  return () => {
    listeners.repairs.delete(callback);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('cmms_tenant_changed', () => {
    initLocalSeedData();
    fetchMachinesOnce(true);
    fetchPartsOnce(true);
    fetchRepairsOnce(true);
  });
}


export async function createBreakdownTicket(
  ticketData: Omit<
    RepairTicket,
    'id' | 'status' | 'resolvedAt' | 'downtimeMinutes' | 'actionTaken' | 'partsUsed' | 'attendedBy'
  > & { attendedBy?: string | null; assignedBy?: string }
): Promise<string> {
  const ticketId = `WO-${Math.floor(1000 + Math.random() * 9000)}`;
  const newTicket: RepairTicket = {
    ...ticketData,
    id: ticketId,
    status: ticketData.attendedBy ? 'ASSIGNED' : 'PENDING',
    attendedBy: ticketData.attendedBy ?? null,
    assignedBy: ticketData.assignedBy || (ticketData.attendedBy ? 'Floor Dispatch' : undefined),
    resolvedAt: null,
    downtimeMinutes: 0,
    actionTaken: '',
    partsUsed: [],
  };

  // 1. Update repairs list
  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const updatedRepairs = [newTicket, ...currentRepairs];
  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);

  // 2. Set machine status to BREAKDOWN
  const currentMachines = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);
  const updatedMachines = currentMachines.map((m) =>
    m.id === ticketData.machineId ? { ...m, status: 'BREAKDOWN' as const } : m
  );
  setLocal(STORAGE_KEYS.MACHINES, updatedMachines);
  notifyLocal('machines', updatedMachines);

  try {
    await apiFetch('/api/repairs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newTicket),
    });
    await apiFetch('/api/machines', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: ticketData.machineId, updates: { status: 'BREAKDOWN' } }),
    });
  } catch (e) {
    console.error('MongoDB createBreakdownTicket error:', e);
  }

  return ticketId;
}

export async function startRepairTicket(
  ticketId: string,
  attendedBy?: string,
  partsUsedInputs: Array<{ partId: string; quantity: number; returnType?: 'RETURNABLE' | 'SCRAP' }> = []
): Promise<void> {
  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const currentParts = getLocal<SparePart[]>(STORAGE_KEYS.PARTS, []);
  const startedAt = new Date().toISOString();

  const resolvedPartsUsed = partsUsedInputs
    .filter((pu) => pu.partId && pu.quantity > 0)
    .map((pu) => {
      const part = currentParts.find((p) => p.partId === pu.partId);
      const returnType = pu.returnType || (part?.oldPartReturnRequired ? 'RETURNABLE' : 'SCRAP');
      return {
        partId: pu.partId,
        sku: part?.sku || pu.partId,
        name: part?.name || 'Standard Spare Part',
        quantity: pu.quantity,
        returnType,
        storeIssueStatus: 'PENDING_ISSUE' as const,
      };
    });

  const result = await apiFetch('/api/repairs', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: ticketId,
      updates: {
        status: 'IN_PROGRESS',
        startedAt,
        attendedBy: attendedBy || undefined,
        partsUsed: resolvedPartsUsed.length > 0 ? resolvedPartsUsed : undefined,
      },
    }),
  });

  if (!result.ok) throw new Error('Could not save repair and spare usage.');

  let foundTicket = false;
  const updatedRepairs = currentRepairs.map((t) => {
    if (t.id === ticketId || (t as any).ticketId === ticketId) {
      foundTicket = true;
      return {
        ...t,
        status: 'IN_PROGRESS' as const,
        startedAt: t.startedAt || startedAt,
        attendedBy: attendedBy || t.attendedBy,
        partsUsed: resolvedPartsUsed.length > 0 ? resolvedPartsUsed : t.partsUsed,
      };
    }
    return t;
  });

  if (!foundTicket) {
    updatedRepairs.unshift({
      id: ticketId,
      machineId: '',
      machineType: '',
      faultCategory: 'Mechanical Fault',
      urgency: 'HIGH',
      status: 'IN_PROGRESS',
      reportedAt: startedAt,
      startedAt,
      attendedBy,
      partsUsed: resolvedPartsUsed,
    } as unknown as RepairTicket);
  }

  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);

}

export async function stopRepairTicket(ticketId: string, notes?: string): Promise<void> {
  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const ticket = currentRepairs.find((t) => t.id === ticketId);
  if (!ticket) return;

  const now = Date.now();
  let addedMinutes = 0;
  if (ticket.startedAt) {
    const startMs = new Date(ticket.startedAt).getTime();
    if (!isNaN(startMs) && startMs < now) {
      addedMinutes = Math.max(1, Math.round((now - startMs) / 60000));
    }
  }

  const newDowntime = (ticket.downtimeMinutes || 0) + addedMinutes;
  const newActionTaken = notes
    ? `${ticket.actionTaken ? ticket.actionTaken + ' | ' : ''}Work paused: ${notes}`
    : ticket.actionTaken;

  const updatedRepairs = currentRepairs.map((t) =>
    t.id === ticketId
      ? {
        ...t,
        status: 'ASSIGNED' as const,
        startedAt: null,
        downtimeMinutes: newDowntime,
        actionTaken: newActionTaken,
      }
      : t
  );
  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);

  try {
    await apiFetch('/api/repairs', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: ticketId,
        updates: {
          status: 'ASSIGNED',
          startedAt: null,
          downtimeMinutes: newDowntime,
          actionTaken: newActionTaken,
        },
      }),
    });
  } catch (e) {
    console.error('MongoDB stopRepairTicket error:', e);
  }
}

export async function rejectRepairTicket(
  ticketId: string,
  rejectedBy: string = 'Supervisor',
  reason: string = 'False report / operator error'
): Promise<void> {
  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const currentMachines = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);

  const ticket = currentRepairs.find((t) => t.id === ticketId);
  if (!ticket) return;

  const nowIso = new Date().toISOString();
  const rejectionNote = reason.trim()
    ? `Rejected by ${rejectedBy}: ${reason.trim()}`
    : `Rejected by ${rejectedBy}`;

  // 1. Update ticket status to REJECTED and record who declined it
  const updatedRepairs = currentRepairs.map((t) =>
    t.id === ticketId
      ? {
        ...t,
        status: 'REJECTED' as const,
        resolvedAt: nowIso,
        completedAt: nowIso,
        actionTaken: rejectionNote,
        attendedBy: rejectedBy,
      }
      : t
  );

  // 2. Restore machine status to ACTIVE immediately
  const updatedMachines = currentMachines.map((m) =>
    m.id === ticket.machineId ? { ...m, status: 'ACTIVE' as const } : m
  );

  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  setLocal(STORAGE_KEYS.MACHINES, updatedMachines);
  notifyLocal('repairs', updatedRepairs);
  notifyLocal('machines', updatedMachines);

  try {
    await apiFetch('/api/repairs', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: ticketId,
        updates: {
          status: 'REJECTED',
          resolvedAt: nowIso,
          completedAt: nowIso,
          actionTaken: rejectionNote,
          attendedBy: rejectedBy,
          rejectedBy,
          rejectionReason: reason,
        },
      }),
    });

    await apiFetch('/api/machines', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: ticket.machineId,
        updates: { status: 'ACTIVE' },
      }),
    });
  } catch (e) {
    console.error('MongoDB rejectRepairTicket error:', e);
  }
}

export async function resolveRepairTicket(
  ticketId: string,
  downtimeMinutes: number,
  actionTaken: string,
  attendedBy: string,
  partsUsedInputs: Array<{ partId: string; quantity: number }> = [],
  details?: {
    repairCost?: number;
    partsCost?: number;
    issuesIdentified?: string;
    proofImage?: string;
    completedAt?: string;
  }
): Promise<void> {
  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const currentParts = getLocal<SparePart[]>(STORAGE_KEYS.PARTS, []);
  const currentMachines = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);

  let ticket = currentRepairs.find((t) => t.id === ticketId || (t as any).ticketId === ticketId);
  if (!ticket) {
    // If ticket was not yet stored in localStorage, construct a fallback ticket so resolving never crashes!
    ticket = {
      id: ticketId,
      machineId: '',
      machineType: '',
      faultCategory: 'Mechanical Fault',
      urgency: 'HIGH',
      status: 'IN_PROGRESS',
      reportedAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      attendedBy,
    } as unknown as RepairTicket;
  }

  // If partsUsedInputs was provided, use it; otherwise, use parts already reserved on the ticket from the start step!
  const effectivePartsInputs = (partsUsedInputs && partsUsedInputs.length > 0)
    ? partsUsedInputs
    : (ticket.partsUsed || []).map((p) => ({ partId: p.partId, quantity: p.quantity }));

  const resolvedPartsUsed = effectivePartsInputs
    .filter((pu) => pu.partId && pu.quantity > 0)
    .map((pu) => {
      const part = currentParts.find((p) => p.partId === pu.partId);
      const prior = (ticket.partsUsed || []).find((existing) => existing.partId === pu.partId);
      return {
        partId: pu.partId,
        sku: part?.sku || pu.partId,
        name: part?.name || 'Standard Spare Part',
        quantity: pu.quantity,
        ...(prior?.returnType ? { returnType: prior.returnType } : {}),
        storeIssueStatus: prior?.storeIssueStatus || ('PENDING_ISSUE' as const),
        ...(prior?.issuedAt ? { issuedAt: prior.issuedAt } : {}),
        ...(prior?.issuedBy ? { issuedBy: prior.issuedBy } : {}),
        ...(prior?.oldPartReturned !== undefined ? { oldPartReturned: prior.oldPartReturned } : {}),
        ...(prior?.receivedByPerson ? { receivedByPerson: prior.receivedByPerson } : {}),
        ...(prior?.receiverEmpId ? { receiverEmpId: prior.receiverEmpId } : {}),
        ...(prior?.storeRemarks ? { storeRemarks: prior.storeRemarks } : {}),
      };
    });

  // Calculate default parts cost if not passed
  const calculatedPartsCost = resolvedPartsUsed.reduce((sum, pu) => {
    const part = currentParts.find((p) => p.partId === pu.partId);
    return sum + (part ? part.unitCost * pu.quantity : pu.quantity * 250);
  }, 0);
  const finalRepairCost = typeof details?.repairCost === 'number' && details.repairCost >= 0
    ? details.repairCost
    : calculatedPartsCost;

  const nowIso = details?.completedAt || new Date().toISOString();

  let calculatedTimeSpent = downtimeMinutes;
  if (ticket.startedAt) {
    const startMs = new Date(ticket.startedAt).getTime();
    if (!isNaN(startMs)) {
      calculatedTimeSpent = Math.max(1, Math.round((Date.now() - startMs) / 60000));
    }
  }

  // 1. Update repairs document
  let ticketUpdated = false;
  const updatedRepairs = currentRepairs.map((t) => {
    if (t.id === ticketId || (t as any).ticketId === ticketId) {
      ticketUpdated = true;
      return {
        ...t,
        status: 'COMPLETED' as const,
        resolvedAt: nowIso,
        completedAt: nowIso,
        downtimeMinutes,
        actionTaken,
        attendedBy,
        partsUsed: resolvedPartsUsed,
        repairCost: finalRepairCost,
        partsCost: details?.partsCost ?? calculatedPartsCost,
        issuesIdentified: details?.issuesIdentified || t.faultDetails || '',
        completionProofImage: details?.proofImage || t.completionProofImage,
      };
    }
    return t;
  });

  if (!ticketUpdated) {
    updatedRepairs.unshift({
      ...ticket,
      status: 'COMPLETED' as const,
      resolvedAt: nowIso,
      completedAt: nowIso,
      downtimeMinutes,
      actionTaken,
      attendedBy,
      partsUsed: resolvedPartsUsed,
      repairCost: finalRepairCost,
      partsCost: details?.partsCost ?? calculatedPartsCost,
      issuesIdentified: details?.issuesIdentified || '',
      completionProofImage: details?.proofImage,
    });
  }

  // 2. Set machine status to ACTIVE and increment totalDowntimeMinutes
  const updatedMachines = currentMachines.map((m) => {
    if (m.id !== ticket.machineId) return m;
    return {
      ...m,
      status: 'ACTIVE' as const,
      totalDowntimeMinutes: (m.totalDowntimeMinutes || 0) + downtimeMinutes,
    };
  });

  try {
    const res = await apiFetch('/api/repairs', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: ticketId,
        updates: {
          status: 'COMPLETED',
          resolvedAt: nowIso,
          completedAt: nowIso,
          startedAt: ticket.startedAt,
          downtimeMinutes,
          timeSpentMinutes: calculatedTimeSpent,
          actionTaken,
          attendedBy,
          partsUsed: resolvedPartsUsed,
          repairCost: finalRepairCost,
          issuesIdentified: details?.issuesIdentified,
          completionProofImage: details?.proofImage,
        },
      }),
    });

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `Could not save completed work (HTTP ${res.status}).`);
    }

    // Commit the local view only after the shared server accepted the update.
    // This prevents a phone from showing a completed ticket that admins cannot see.
    setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
    setLocal(STORAGE_KEYS.MACHINES, updatedMachines);
    notifyLocal('repairs', updatedRepairs);
    notifyLocal('machines', updatedMachines);

    if (ticket.machineId) {
      const machineDoc = currentMachines.find((m) => m.id === ticket.machineId);
      await apiFetch('/api/machines', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: ticket.machineId,
          updates: {
            status: 'ACTIVE',
            totalDowntimeMinutes: (machineDoc?.totalDowntimeMinutes || 0) + downtimeMinutes,
          },
        }),
      }).catch((e) => console.warn('machines patch warning:', e));
    }
  } catch (err) {
    console.error('MongoDB resolveRepairTicket error:', err);
    throw err;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// NOTIFICATIONS SERVICE
// ─────────────────────────────────────────────────────────────────────────────

export function subscribeNotifications(callback: (notifications: AppNotification[]) => void): () => void {
  initLocalSeedData();
  const current = getLocal<AppNotification[]>(STORAGE_KEYS.NOTIFICATIONS, [
    {
      id: 'NOTIF-INIT-01',
      type: 'GENERAL',
      title: 'GEAR TRACK Online',
      message: 'System operational with real-time sync across maintenance & store terminals.',
      senderName: 'System Core',
      createdAt: new Date().toISOString(),
      acknowledged: true,
    },
  ]);
  callback(current);
  listeners.notifications.add(callback);
  return () => {
    listeners.notifications.delete(callback);
  };
}

export function sendAppNotification(
  notif: Omit<AppNotification, 'id' | 'createdAt' | 'acknowledged'>
): AppNotification {
  const newNotif: AppNotification = {
    ...notif,
    id: `NOTIF-${Date.now().toString().slice(-6)}`,
    createdAt: new Date().toISOString(),
    acknowledged: false,
  };
  const current = getLocal<AppNotification[]>(STORAGE_KEYS.NOTIFICATIONS, []);
  const updated = [newNotif, ...current].slice(0, 50);
  setLocal(STORAGE_KEYS.NOTIFICATIONS, updated);
  notifyLocal('notifications', updated);
  return newNotif;
}

export function acknowledgeAppNotification(id: string): void {
  const current = getLocal<AppNotification[]>(STORAGE_KEYS.NOTIFICATIONS, []);
  const updated = current.map((n) =>
    n.id === id ? { ...n, acknowledged: true, acknowledgedAt: new Date().toISOString() } : n
  );
  setLocal(STORAGE_KEYS.NOTIFICATIONS, updated);
  notifyLocal('notifications', updated);
}

export async function assignRepairTicket(
  ticketId: string,
  mechanicName: string,
  assignedBy?: string,
  handover?: { serviceMechanicId?: string; repairDueDate?: string; serviceHandoverNote?: string }
): Promise<void> {
  // Save on the server before updating the local queue, so a rejected handover
  // cannot look successful or remove work from the current mechanic's desk.
  const response = await apiFetch('/api/repairs', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: ticketId, updates: {
      attendedBy: mechanicName, assignedBy: assignedBy || 'Senior Mechanic', status: 'ASSIGNED',
      ...(handover?.serviceMechanicId ? { transferToService: true, ...handover } : {}),
    } }),
  });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.error || 'Unable to transfer repair.');
  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const updatedRepairs = currentRepairs.map((r) =>
    r.id === ticketId
      ? {
        ...r,
        attendedBy: mechanicName,
        assignedBy: assignedBy || r.assignedBy || 'Senior Mechanic',
        status: (r.status === 'COMPLETED' ? 'COMPLETED' : 'ASSIGNED') as RepairTicket['status'],
        ...(handover?.serviceMechanicId ? { ...handover, serviceTransferredAt: new Date().toISOString(), serviceStation: 'Service Station', startedAt: null } : {}),
      }
      : r
  );
  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);

}

export interface AssignMechanicTaskInput {
  machineId: string;
  machineType?: string;
  line?: string;
  taskTitle: string;
  faultDetails: string;
  urgency: RepairUrgency;
  assignedTo: string;
  assignedBy: string;
  scheduledDate: string; // 'YYYY-MM-DD'
  shift?: string;
  taskCategory?: string;
}

export async function assignMechanicTask(input: AssignMechanicTaskInput): Promise<string> {
  const currentMachines = getLocal<Machine[]>(STORAGE_KEYS.MACHINES, []);
  const targetMachine = currentMachines.find(
    (m) => m.id.toLowerCase() === input.machineId.toLowerCase()
  );

  const machineType =
    input.machineType || targetMachine?.typeName || targetMachine?.type || 'Sewing Machine';
  const line = input.line || targetMachine?.currentLine || 'Line 01';

  const ticketId = `WO-${Math.floor(1000 + Math.random() * 9000)}`;
  const now = new Date();
  const timeStr = now.toTimeString().split(' ')[0];
  const isoTimestamp = `${input.scheduledDate}T${timeStr}.000Z`;

  const newTicket: RepairTicket = {
    id: ticketId,
    machineId: input.machineId,
    machineType,
    line,
    reportedAt: isoTimestamp,
    reportedBy: input.assignedBy || 'Senior Mechanic Dispatch',
    faultCategory: input.taskTitle,
    faultDetails: input.shift ? `[${input.shift}] ${input.faultDetails}` : input.faultDetails,
    urgency: input.urgency,
    status: 'ASSIGNED',
    attendedBy: input.assignedTo,
    assignedBy: input.assignedBy,
    resolvedAt: null,
    downtimeMinutes: 0,
    actionTaken: `Assigned by ${input.assignedBy} to ${input.assignedTo}`,
    partsUsed: [],
  };

  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const updatedRepairs = [newTicket, ...currentRepairs];
  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);

  if (targetMachine) {
    const newStatus: MachineStatus =
      input.urgency === 'CRITICAL' ? 'BREAKDOWN' : 'UNDER_MAINTENANCE';
    const updatedMachines = currentMachines.map((m) =>
      m.id.toLowerCase() === input.machineId.toLowerCase() ? { ...m, status: newStatus } : m
    );
    setLocal(STORAGE_KEYS.MACHINES, updatedMachines);
    notifyLocal('machines', updatedMachines);

    try {
      await apiFetch('/api/machines', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: targetMachine.id, updates: { status: newStatus } }),
      });
    } catch (e) {
      console.error('MongoDB assignMechanicTask machine update error:', e);
    }
  }

  try {
    await apiFetch('/api/repairs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newTicket),
    });
  } catch (e) {
    console.error('MongoDB assignMechanicTask ticket insert error:', e);
  }

  if (input.taskCategory === 'PPM') {
    const newPPM: PPMSchedule = {
      id: `PPM-${Math.floor(1000 + Math.random() * 9000)}`,
      machineId: input.machineId,
      task: input.taskTitle,
      intervalDays: 14,
      frequency: 'Weekly',
      lastServiced: new Date().toISOString().slice(0, 10),
      nextDue: input.scheduledDate,
      status: 'PENDING',
    };
    const currentPpm = getLocal<PPMSchedule[]>(STORAGE_KEYS.PPM, []);
    const updatedPpm = [newPPM, ...currentPpm];
    setLocal(STORAGE_KEYS.PPM, updatedPpm);
    notifyLocal('ppm', updatedPpm);

    try {
      await apiFetch('/api/ppm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newPPM),
      });
    } catch (e) {
      console.error('MongoDB assignMechanicTask PPM insert error:', e);
    }
  }

  return ticketId;
}

/* ======================================================================
   PREVENTIVE MAINTENANCE (PPM) SERVICE (MongoDB via /api/ppm)
   ====================================================================== */

let lastFetchPPMTime = 0;
let inFlightPPM: Promise<void> | null = null;

export async function fetchPPMSchedulesOnce(force = false): Promise<void> {
  // Reuse pending reads even when a refresh is forced.
  if (inFlightPPM) return inFlightPPM;
  const now = Date.now();
  if (!force && now - lastFetchPPMTime < 3000) {
    return;
  }
  lastFetchPPMTime = now;
  inFlightPPM = (async () => {
    try {
      const res = await apiFetch('/api/ppm');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setLocal(STORAGE_KEYS.PPM, json.data);
        notifyLocal('ppm', json.data);
      }
    } catch (err) {
      console.warn('MongoDB fetch ppm fallback:', err);
    } finally {
      inFlightPPM = null;
    }
  })();
  return inFlightPPM;
}

export function subscribePPMSchedules(callback: (schedules: PPMSchedule[]) => void): () => void {
  initLocalSeedData();
  const current = getLocal<PPMSchedule[]>(STORAGE_KEYS.PPM, []);
  callback(current);
  listeners.ppm.add(callback);

  fetchPPMSchedulesOnce();

  return () => {
    listeners.ppm.delete(callback);
  };
}

export async function startPPMTask(
  scheduleId: string,
  mechanicName: string = 'Technician'
): Promise<void> {
  const currentSchedules = getLocal<PPMSchedule[]>(STORAGE_KEYS.PPM, []);
  const existing = currentSchedules.find((s) => s.id === scheduleId);
  const now = new Date().toISOString();
  const startedAt = existing?.startedAt || now;
  const assignedTo = existing?.assignedTo || mechanicName;

  const res = await apiFetch('/api/ppm', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: scheduleId,
      updates: {
        startedAt,
        assignedTo,
        status: 'IN_PROGRESS',
      },
    }),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw new Error(payload?.error || 'Failed to start PPM task');
  }

  const updatedSchedules = currentSchedules.map((s) =>
    s.id === scheduleId
      ? {
        ...s,
        startedAt,
        assignedTo,
        status: 'IN_PROGRESS' as const,
      }
      : s
  );
  setLocal(STORAGE_KEYS.PPM, updatedSchedules);
  notifyLocal('ppm', updatedSchedules);
}

export async function stopPPMTask(scheduleId: string): Promise<void> {
  const res = await apiFetch('/api/ppm', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: scheduleId,
      updates: {
        startedAt: null,
        status: 'SCHEDULED',
      },
    }),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw new Error(payload?.error || 'Failed to pause PPM task');
  }

  const currentSchedules = getLocal<PPMSchedule[]>(STORAGE_KEYS.PPM, []);
  const updatedSchedules = currentSchedules.map((s) =>
    s.id === scheduleId
      ? {
        ...s,
        startedAt: undefined,
        status: 'SCHEDULED' as const,
      }
      : s
  );
  setLocal(STORAGE_KEYS.PPM, updatedSchedules);
  notifyLocal('ppm', updatedSchedules);
}

export async function completePPMTask(
  scheduleId: string,
  mechanicName: string = 'Staff',
  proofImage?: string,
  durationMinutes?: number,
  notes?: string
): Promise<void> {
  const currentSchedules = getLocal<PPMSchedule[]>(STORAGE_KEYS.PPM, []);
  const target = currentSchedules.find((s) => s.id === scheduleId);
  if (!target) return;

  const today = new Date();
  const nextDueDate = new Date(today);
  nextDueDate.setDate(nextDueDate.getDate() + (target.intervalDays || 14));

  // Calculate actual elapsed minutes between startedAt and completion for MTTR
  let calculatedDuration = durationMinutes;
  if (!calculatedDuration && target.startedAt) {
    const startMs = new Date(target.startedAt).getTime();
    const elapsedMins = Math.round((today.getTime() - startMs) / 60000);
    calculatedDuration = Math.max(1, elapsedMins);
  }
  const finalDuration = calculatedDuration || 20;
  const assignedTo = target.assignedTo || mechanicName;
  const completedAt = today.toISOString();
  const lastServiced = today.toISOString().slice(0, 10);
  const nextDue = nextDueDate.toISOString().slice(0, 10);

  const patchRes = await apiFetch('/api/ppm', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: scheduleId,
      updates: {
        lastServiced,
        nextDue,
        status: 'COMPLETED',
        completedAt,
        assignedTo,
        actualDurationMinutes: finalDuration,
        completionProofImage: proofImage,
        technicianNotes: notes,
      },
    }),
  });
  if (!patchRes.ok) {
    const payload = await patchRes.json().catch(() => null);
    throw new Error(payload?.error || 'Failed to complete PPM task');
  }

  const updatedSchedules = currentSchedules.map((s) =>
    s.id === scheduleId
      ? {
        ...s,
        lastServiced,
        nextDue,
        status: 'COMPLETED' as const,
        completedAt,
        assignedTo,
        completionProofImage: proofImage,
        actualDurationMinutes: finalDuration,
        technicianNotes: notes,
      }
      : s
  );
  setLocal(STORAGE_KEYS.PPM, updatedSchedules);
  notifyLocal('ppm', updatedSchedules);

  const ppmHistoryEntry: RepairTicket = {
    id: `HIST-${Math.floor(1000 + Math.random() * 9000)}`,
    machineId: target.machineId,
    machineType: 'Sewing Machinery',
    line: 'Floor Maintenance',
    reportedAt: target.startedAt || completedAt,
    reportedBy: target.assignedBy || 'System Routine PPM',
    faultCategory: 'Preventive Overhaul',
    faultDetails: target.task,
    urgency: 'WARNING',
    status: 'COMPLETED',
    attendedBy: mechanicName,
    resolvedAt: completedAt,
    downtimeMinutes: finalDuration,
    actionTaken:
      notes ||
      `Executed scheduled PPM overhaul: ${target.task}. Verified calibration, cleaned lint, lubricated mechanism. Inspection proof archived.`,
    partsUsed: [],
  };

  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const updatedRepairs = [ppmHistoryEntry, ...currentRepairs];
  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);

  try {
    await apiFetch('/api/repairs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ppmHistoryEntry),
    });
  } catch (e) {
    console.error('MongoDB completePPMTask repair history error:', e);
  }
}

export async function createPPMSchedule(schedule: PPMSchedule): Promise<void> {
  const res = await apiFetch('/api/ppm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(schedule),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw new Error(payload?.error || 'Failed to save PPM schedule');
  }

  const currentSchedules = getLocal<PPMSchedule[]>(STORAGE_KEYS.PPM, []);
  const updatedSchedules = currentSchedules.some((item) => item.id === schedule.id)
    ? currentSchedules.map((item) => item.id === schedule.id ? schedule : item)
    : [schedule, ...currentSchedules];
  setLocal(STORAGE_KEYS.PPM, updatedSchedules);
  notifyLocal('ppm', updatedSchedules);
}

export async function createBulkPPMSchedules(schedules: PPMSchedule[]): Promise<void> {
  if (schedules.length === 0) return;

  const res = await apiFetch('/api/ppm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(schedules),
  });
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    throw new Error(payload?.error || 'Failed to bulk schedule PPM');
  }

  const currentSchedules = getLocal<PPMSchedule[]>(STORAGE_KEYS.PPM, []);
  const byId = new Map(currentSchedules.map((item) => [item.id, item]));
  schedules.forEach((schedule) => byId.set(schedule.id, schedule));
  const updatedSchedules = Array.from(byId.values());
  setLocal(STORAGE_KEYS.PPM, updatedSchedules);
  notifyLocal('ppm', updatedSchedules);
}

/* ======================================================================
   MONTHLY INDENTS & CRITICAL CEO REQUISITIONS (MongoDB via /api/requisitions)
   ====================================================================== */

let lastFetchRequisitionsTime = 0;
let inFlightRequisitions: Promise<void> | null = null;

export async function fetchRequisitionsOnce(force = false): Promise<void> {
  // Reuse pending reads even when a refresh is forced.
  if (inFlightRequisitions) return inFlightRequisitions;
  const now = Date.now();
  if (!force && now - lastFetchRequisitionsTime < 3000) {
    return;
  }
  lastFetchRequisitionsTime = now;
  inFlightRequisitions = (async () => {
    try {
      const res = await apiFetch('/api/requisitions');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setLocal(STORAGE_KEYS.REQUISITIONS, json.data);
        notifyLocal('requisitions', json.data);
      }
    } catch (err) {
      console.warn('MongoDB fetch requisitions fallback:', err);
    } finally {
      inFlightRequisitions = null;
    }
  })();
  return inFlightRequisitions;
}

export function subscribeRequisitions(
  callback: (requisitions: PartRequisition[]) => void
): () => void {
  initLocalSeedData();
  const current = getLocal<PartRequisition[]>(STORAGE_KEYS.REQUISITIONS, []);
  callback(current);
  listeners.requisitions.add(callback);

  fetchRequisitionsOnce();

  return () => {
    listeners.requisitions.delete(callback);
  };
}

export async function createRequisition(
  reqData: Omit<PartRequisition, 'id' | 'createdAt' | 'status'> & {
    status?: PartRequisition['status'];
  }
): Promise<string> {
  const reqId = `REQ-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`;
  const defaultStatus =
    reqData.status ||
    (reqData.type === 'CRITICAL_CEO'
      ? 'PENDING_CEO_APPROVAL'
      : reqData.type === 'URGENT_NEED'
        ? 'PENDING_MANAGER_APPROVAL'
        : 'PENDING_REVIEW');

  const newReq: PartRequisition = {
    ...reqData,
    id: reqId,
    status: defaultStatus,
    createdAt: new Date().toISOString(),
  };

  const currentReqs = getLocal<PartRequisition[]>(STORAGE_KEYS.REQUISITIONS, []);
  const updated = [newReq, ...currentReqs];
  setLocal(STORAGE_KEYS.REQUISITIONS, updated);
  notifyLocal('requisitions', updated);

  try {
    await apiFetch('/api/requisitions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newReq),
    });
  } catch (err) {
    console.error('MongoDB createRequisition error:', err);
  }

  return reqId;
}

export async function updateRequisitionStatus(
  reqId: string,
  status: RequisitionStatus,
  reviewerNotes?: string
): Promise<void> {
  const currentReqs = getLocal<PartRequisition[]>(STORAGE_KEYS.REQUISITIONS, []);
  const updated = currentReqs.map((r) =>
    r.id === reqId ? { ...r, status, reviewNotes: reviewerNotes || r.reviewNotes } : r
  );
  setLocal(STORAGE_KEYS.REQUISITIONS, updated);
  notifyLocal('requisitions', updated);

  try {
    await apiFetch('/api/requisitions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: reqId,
        updates: {
          status,
          reviewNotes: reviewerNotes || undefined,
        },
      }),
    });
  } catch (err) {
    console.error('MongoDB updateRequisitionStatus error:', err);
  }
}

export async function approveRequisition(
  reqId: string,
  reviewerName: string,
  notes: string,
  status: RequisitionStatus
): Promise<void> {
  const finalNotes = 'Approved by ' + reviewerName + ': ' + notes;
  await updateRequisitionStatus(reqId, status, finalNotes);
}

export async function rejectRequisition(
  reqId: string,
  reviewerName: string,
  notes: string
): Promise<void> {
  const finalNotes = 'Rejected by ' + reviewerName + ': ' + notes;
  await updateRequisitionStatus(reqId, 'REJECTED', finalNotes);
}

export async function fulfillMonthlyIndent(
  id: string,
  storePersonName: string = 'M. Arumugam (Stores In-Charge)',
  storeNotes: string = 'Inward shipment received into crib and verified against QC pass',
  actionType: 'RECEIVE_INTO_CRIB' | 'DISPATCH_TO_LINE' = 'RECEIVE_INTO_CRIB'
): Promise<void> {
  const currentReqs = getLocal<PartRequisition[]>(STORAGE_KEYS.REQUISITIONS, []);
  const targetReq = currentReqs.find((r) => r.id === id);
  if (!targetReq) return;

  const newStatus = actionType === 'DISPATCH_TO_LINE' ? 'FULFILLED' : 'ORDERED';

  const updatedReqs = currentReqs.map((r) =>
    r.id === id
      ? {
        ...r,
        status: newStatus as RequisitionStatus,
        assignedStorePerson: storePersonName,
        fulfilledAt: new Date().toISOString(),
        storeNotes,
      }
      : r
  );

  setLocal(STORAGE_KEYS.REQUISITIONS, updatedReqs);
  notifyLocal('requisitions', updatedReqs);

  if (actionType === 'RECEIVE_INTO_CRIB' && targetReq.items && targetReq.items.length > 0) {
    const currentParts = getLocal<SparePart[]>(STORAGE_KEYS.PARTS, []);
    const updatedParts = currentParts.map((p) => {
      const match = targetReq.items?.find((item) => item.partId === p.partId);
      if (match) {
        return { ...p, stock: p.stock + match.quantity };
      }
      return p;
    });
    setLocal(STORAGE_KEYS.PARTS, updatedParts);
    notifyLocal('parts', updatedParts);

    try {
      for (const item of targetReq.items) {
        const partDoc = currentParts.find((p) => p.partId === item.partId);
        if (partDoc) {
          await apiFetch('/api/parts', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              partId: item.partId,
              updates: { stock: partDoc.stock + item.quantity },
            }),
          });
        }
      }
    } catch (err) {
      console.warn('MongoDB stock intake warning:', err);
    }
  }

  try {
    await apiFetch('/api/requisitions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        updates: {
          status: newStatus,
          assignedStorePerson: storePersonName,
          fulfilledAt: new Date().toISOString(),
          storeNotes,
        },
      }),
    });
  } catch (err) {
    console.error('MongoDB fulfillMonthlyIndent error:', err);
  }
}

export async function fulfillMechanicIndent(
  id: string,
  storePersonName: string = 'Store In-Charge',
  storeNotes: string = 'Part verified, scrap returned, and handed over to mechanic at crib window',
  issuedQty?: number
): Promise<void> {
  const currentReqs = getLocal<PartRequisition[]>(STORAGE_KEYS.REQUISITIONS, []);
  const targetReq = currentReqs.find((r) => r.id === id);
  if (!targetReq) return;

  const updatedReqs = currentReqs.map((r) =>
    r.id === id
      ? {
        ...r,
        status: 'FULFILLED' as RequisitionStatus,
        assignedStorePerson: storePersonName,
        fulfilledAt: new Date().toISOString(),
        storeNotes,
      }
      : r
  );

  setLocal(STORAGE_KEYS.REQUISITIONS, updatedReqs);
  notifyLocal('requisitions', updatedReqs);

  // Deduct stock from parts
  const partId = targetReq.partId;
  const qtyToDeduct = issuedQty || targetReq.quantity || 1;
  if (partId) {
    await adjustPartStock(partId, -qtyToDeduct);
  }

  try {
    await apiFetch('/api/requisitions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        updates: {
          status: 'FULFILLED',
          assignedStorePerson: storePersonName,
          fulfilledAt: new Date().toISOString(),
          storeNotes,
        },
      }),
    });
  } catch (err) {
    console.error('MongoDB fulfillMechanicIndent error:', err);
  }
}

export async function issueRepairSparePart(params: {
  ticketId: string;
  partId: string;
  partIndex?: number;
  quantity: number;
  returnType: 'RETURNABLE' | 'SCRAP';
  oldPartReturned: boolean;
  issuedBy: string;
  receivedByPerson?: string;
  receiverEmpId?: string;
  storeRemarks?: string;
}): Promise<void> {
  const res = await apiFetch('/api/repairs', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: params.ticketId,
      updates: {
        storeIssuePart: {
          partId: params.partId,
          partIndex: params.partIndex,
          quantity: params.quantity,
          returnType: params.returnType,
          oldPartReturned: params.oldPartReturned,
          issuedBy: params.issuedBy,
          receivedByPerson: params.receivedByPerson,
          receiverEmpId: params.receiverEmpId,
          storeRemarks: params.storeRemarks,
        },
      },
    }),
  });
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || 'Failed to mark repair spare as issued.');
  }
  const data = await res.json().catch(() => ({}));

  // Deduct stock after server records issuance
  if (params.partId && params.quantity > 0) {
    await adjustPartStock(params.partId, -params.quantity);
  }

  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const updatedRepairs = currentRepairs.map((t) =>
    t.id === params.ticketId || (t as unknown as { ticketId?: string }).ticketId === params.ticketId
      ? {
          ...t,
          partsUsed: Array.isArray(data.partsUsed) ? data.partsUsed : t.partsUsed,
        }
      : t
  );
  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);
}

export async function updateRepairSpareReturnType(params: {
  ticketId: string;
  partId: string;
  partIndex?: number;
  returnType: 'RETURNABLE' | 'SCRAP';
}): Promise<void> {
  const res = await apiFetch('/api/repairs', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: params.ticketId,
      updates: {
        storeClassifyPart: {
          partId: params.partId,
          partIndex: params.partIndex,
          returnType: params.returnType,
        },
      },
    }),
  });
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.error || 'Failed to update spare type.');
  }
  const data = await res.json().catch(() => ({}));
  const currentRepairs = getLocal<RepairTicket[]>(STORAGE_KEYS.REPAIRS, []);
  const updatedRepairs = currentRepairs.map((t) =>
    t.id === params.ticketId || (t as unknown as { ticketId?: string }).ticketId === params.ticketId
      ? {
          ...t,
          partsUsed: Array.isArray(data.partsUsed) ? data.partsUsed : t.partsUsed,
        }
      : t
  );
  setLocal(STORAGE_KEYS.REPAIRS, updatedRepairs);
  notifyLocal('repairs', updatedRepairs);
}

