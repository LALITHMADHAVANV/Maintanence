'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  CalendarDays,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  CheckCircle2,
  Wrench,
  X,
  Play,
  Pause,
  ArrowRightLeft,
} from 'lucide-react';
import type { Machine, RepairTicket, PPMSchedule } from '@/types/cmms';
import { isTechnicalRole, canAccessRoute } from '@/lib/constants/roles';
import { useAuth } from '@/context/AuthContext';
import { canFollowServiceRepairs } from '@/lib/serviceRepairs';
import { serviceStationMachines } from '@/lib/serviceStationMachines';

interface MaintenanceMilestonesAndTasksProps {
  repairs: RepairTicket[];
  ppmSchedules: PPMSchedule[];
  machines: Machine[];
  userName?: string;
  role?: string;
  compact?: boolean;
  hideAttendance?: boolean;
  hideFullCalendarLink?: boolean;
  defaultTab?: 'schedules' | 'month_grid';
  onOpenResolve?: (ticket: RepairTicket) => void;
  onStartRepair?: (ticket: RepairTicket) => void;
  onStopRepair?: (ticket: RepairTicket) => void;
  onReassignRepair?: (ticket: RepairTicket) => void;
  onCompletePPM?: (ppmId: string, machineId: string) => void;
  onStartPPM?: (ppm: PPMSchedule) => void;
  onStopPPM?: (ppm: PPMSchedule) => void;
  onInspectPPM?: (ppm: PPMSchedule) => void;
  onOpenCalendarDate?: (dateString: string) => void;
  onOpenFullCalendar?: () => void;
}

export interface DeliveryItem {
  id: string;
  type: 'TICKET' | 'PPM';
  machineId: string;
  machineName: string;
  line: string;
  dueDateFormatted: string;
  daysLeftText: string;
  isOverdue: boolean;
  currentStage: string;
  subStage: string;
  progressText: string;
  riskBadgeText: string;
  riskBadgeStyle: string;
  rawPriority: number;
  assignedTo: string;
  ticketObj?: RepairTicket;
  ppmObj?: PPMSchedule;
}

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toIstDateKey(value?: string | null): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(parsed);
}

export function MaintenanceMilestonesAndTasks({
  repairs = [],
  ppmSchedules = [],
  machines = [],
  userName = 'Technician',
  role = 'MECHANIC',
  compact = false,
  hideAttendance = false,
  hideFullCalendarLink = false,
  onOpenResolve,
  onStartRepair,
  onStopRepair,
  onReassignRepair,
  onCompletePPM,
  onStartPPM,
  onStopPPM,
  onInspectPPM,
  onOpenCalendarDate,
  onOpenFullCalendar,
}: MaintenanceMilestonesAndTasksProps) {
  const router = useRouter();
  const { user } = useAuth();
  const companySlug = (user?.companySlug || 'sahana').toLowerCase();
  const isSenior = canFollowServiceRepairs(role);
  const todayKey = useMemo(() => toIstDateKey(new Date().toISOString()), []);
  const [selectedGridDate, setSelectedGridDate] = useState<string>(() => toDateKey(new Date()));
  const [isDateDropdownOpen, setIsDateDropdownOpen] = useState(true);
  const [selectedTaskDetail, setSelectedTaskDetail] = useState<{
    id: string;
    title: string;
    type: 'TICKET' | 'PPM' | 'SERVICE_STATION';
    machineId: string;
    line: string;
    stage: string;
    dueText: string;
    dueBadgeStyle: string;
    ticketObj?: RepairTicket;
    ppmObj?: PPMSchedule;
  } | null>(null);

  const [currentMonthDate, setCurrentMonthDate] = useState<Date>(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1)
  );

  type LiveTechUser = {
    uid: string;
    employeeId?: string;
    name: string;
    title?: string;
    role: string;
    status?: string;
  };

  const [liveTechUsers, setLiveTechUsers] = useState<LiveTechUser[]>([]);

  useEffect(() => {
    fetch('/api/users')
      .then((r) => r.json())
      .then((data) => {
        if (data.users && Array.isArray(data.users)) {
          const techs = (data.users as LiveTechUser[]).filter((u) =>
            isTechnicalRole(u.role) && u.status !== 'INACTIVE'
          );
          setLiveTechUsers(techs);
        }
      })
      .catch(() => {});
  }, []);

  const serviceStationEntries = useMemo(
    () => serviceStationMachines(machines, repairs),
    [machines, repairs]
  );

  const serviceStationByMachineId = useMemo(() => {
    const map = new Map<string, { machine: Machine; repair: RepairTicket | undefined }>();
    for (const entry of serviceStationEntries) {
      map.set(entry.machine.id, entry);
    }
    return map;
  }, [serviceStationEntries]);

  // ─── MONTH GRID CELLS (CALCULATED DIRECTLY FROM LIVE DATA) ───────────────
  const monthGridCells = useMemo(() => {
    const year = currentMonthDate.getFullYear();
    const month = currentMonthDate.getMonth();

    // First day of current month (0 = Sun, 1 = Mon, ..., 6 = Sat)
    const firstDayIndex = new Date(year, month, 1).getDay();
    const daysInCurrentMonth = new Date(year, month + 1, 0).getDate();
    const daysInPrevMonth = new Date(year, month, 0).getDate();

    const cells: {
      dayNumber: number;
      dateString: string;
      isCurrentMonth: boolean;
      isToday: boolean;
      workCount: number;
      hasCritical: boolean;
    }[] = [];

    // 1. Previous month trailing days
    for (let i = firstDayIndex - 1; i >= 0; i--) {
      const dNum = daysInPrevMonth - i;
      const prevDate = new Date(year, month - 1, dNum);
      const dStr = toDateKey(prevDate);
      cells.push({
        dayNumber: dNum,
        dateString: dStr,
        isCurrentMonth: false,
        isToday: false,
        workCount: 0,
        hasCritical: false,
      });
    }

    // 2. Current month days
    for (let d = 1; d <= daysInCurrentMonth; d++) {
      const curDate = new Date(year, month, d);
      const dStr = toDateKey(curDate);
      const isToday = dStr === todayKey;

      const dayRepairs = repairs.filter(
        (r) => r.status !== 'COMPLETED' && r.status !== 'REJECTED' && toIstDateKey(r.reportedAt) === dStr
      );
      const additionalTodayRepairs = isToday
        ? repairs.filter(
            (r) =>
              r.status !== 'COMPLETED' &&
              r.status !== 'REJECTED' &&
              !dayRepairs.some((dr) => dr.id === r.id)
          )
        : [];
      const dayPpms = ppmSchedules.filter((p) => {
        if (p.status === 'COMPLETED') return false;
        const dueKey = toIstDateKey(p.nextDue);
        if (dueKey === dStr) return true;
        return isToday && (p.status === 'OVERDUE' || p.status === 'IN_PROGRESS' || Boolean(p.startedAt) || !dueKey || dueKey < todayKey);
      });
      const allDayRepairs = [...dayRepairs, ...additionalTodayRepairs];
      const dayServiceStation = serviceStationEntries.filter(({ repair }) => {
        const dueKey = toIstDateKey(repair?.repairDueDate);
        if (dueKey === dStr) return true;
        return isToday && (!dueKey || dueKey < todayKey);
      });
      const extraServiceStationCount = dayServiceStation.filter(
        ({ machine }) => !allDayRepairs.some((r) => r.machineId === machine.id)
      ).length;
      const workCount = allDayRepairs.length + dayPpms.length + extraServiceStationCount;

      const hasCritical =
        allDayRepairs.some((r) => r.urgency === 'CRITICAL') ||
        dayServiceStation.some(({ repair }) => {
          const dueKey = toIstDateKey(repair?.repairDueDate);
          return repair?.urgency === 'CRITICAL' || (Boolean(dueKey) && dueKey < todayKey);
        });

      cells.push({
        dayNumber: d,
        dateString: dStr,
        isCurrentMonth: true,
        isToday,
        workCount,
        hasCritical,
      });
    }

    // 3. Next month trailing days to complete 35 or 42 cells (uniform grid)
    const targetCellCount = cells.length <= 35 ? 35 : 42;
    const remaining = targetCellCount - cells.length;
    for (let d = 1; d <= remaining; d++) {
      const nextDate = new Date(year, month + 1, d);
      const dStr = toDateKey(nextDate);
      cells.push({
        dayNumber: d,
        dateString: dStr,
        isCurrentMonth: false,
        isToday: false,
        workCount: 0,
        hasCritical: false,
      });
    }

    return cells;
  }, [currentMonthDate, repairs, ppmSchedules, serviceStationEntries, todayKey]);

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const monthShortNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthLabel = `${monthNames[currentMonthDate.getMonth()]} ${currentMonthDate.getFullYear()}`;
  const currentMonthShort = monthShortNames[currentMonthDate.getMonth()];

  const handlePrevMonth = () => {
    setCurrentMonthDate((prev) => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
  };

  const handleNextMonth = () => {
    setCurrentMonthDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
  };

  const handleGoToToday = () => {
    const now = new Date();
    setCurrentMonthDate(new Date(now.getFullYear(), now.getMonth(), 1));
    setSelectedGridDate(toDateKey(now));
    setIsDateDropdownOpen(true);
  };

  // ─── 4. SCHEDULED WORKS ON SELECTED DATE (FOR DROPDOWN) ───────────────────
  const scheduledWorksForSelectedDate = useMemo(() => {
    const isToday = selectedGridDate === todayKey;

    const dateRepairs = repairs.filter(
      (r) =>
        r.status !== 'COMPLETED' &&
        r.status !== 'REJECTED' &&
        toIstDateKey(r.reportedAt) === selectedGridDate
    );

    const datePpms = ppmSchedules.filter((p) => {
      if (p.status === 'COMPLETED') return false;
      const dueKey = toIstDateKey(p.nextDue);
      if (dueKey === selectedGridDate) return true;
      return isToday && (p.status === 'OVERDUE' || p.status === 'IN_PROGRESS' || Boolean(p.startedAt) || !dueKey || dueKey < todayKey);
    });

    // If selected date is today, also include all open pending/assigned/in-progress repairs
    const additionalRepairs = isToday
      ? repairs.filter(
        (r) =>
          r.status !== 'COMPLETED' &&
          r.status !== 'REJECTED' &&
          !dateRepairs.some((dr) => dr.id === r.id)
      )
      : [];

    const allDateRepairs = [...dateRepairs, ...additionalRepairs];
    const dateServiceStation = serviceStationEntries.filter(({ repair }) => {
      const dueKey = toIstDateKey(repair?.repairDueDate);
      if (dueKey === selectedGridDate) return true;
      return isToday && (!dueKey || dueKey < todayKey);
    });

    interface ScheduledWorkCard {
      id: string;
      rawId: string;
      type: 'TICKET' | 'PPM' | 'SERVICE_STATION';
      machineId: string;
      machineName: string;
      title: string;
      line: string;
      downtime: string;
      urgency: string;
      status: string;
      statusText: string;
      statusBadgeStyle: string;
      attendedBy: string;
      isServiceStation?: boolean;
      ticketObj?: RepairTicket;
      ppmObj?: PPMSchedule;
    }

    const mappedRepairs: ScheduledWorkCard[] = allDateRepairs.map((r) => {
      const mch = machines.find((m) => m.id === r.machineId);
      const isCrit = r.urgency === 'CRITICAL';
      const ssEntry = serviceStationByMachineId.get(r.machineId);
      const dueKey = toIstDateKey(r.repairDueDate);
      const isSsOverdue = Boolean(ssEntry && dueKey && dueKey < todayKey);
      return {
        id: r.id,
        rawId: r.id,
        type: 'TICKET',
        machineId: r.machineId,
        machineName: mch?.type || mch?.brand || r.machineId,
        title: r.faultCategory || r.faultDetails || 'Breakdown Work Order',
        line: ssEntry ? `${r.line || mch?.currentLine || 'Service Station'} · Service Station` : (r.line || mch?.currentLine || 'Line 01'),
        downtime: ssEntry
          ? dueKey
            ? `Service due ${dueKey}${isSsOverdue ? ' · Overdue' : ''}`
            : 'In Service Station'
          : `${r.downtimeMinutes || 0}m downtime`,
        urgency: r.urgency,
        status: r.status,
        statusText: isCrit ? 'Critical Action' : r.status === 'IN_PROGRESS' ? 'In Progress' : 'Assigned',
        statusBadgeStyle: isCrit
          ? 'bg-rose-50 text-rose-800 border border-rose-200'
          : r.status === 'IN_PROGRESS'
            ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
            : 'bg-amber-50 text-amber-800 border border-amber-200',
        attendedBy: r.attendedBy || 'Unassigned',
        isServiceStation: Boolean(ssEntry),
        ticketObj: r,
      };
    });

    const mappedPpms: ScheduledWorkCard[] = datePpms.map((p) => {
      const mch = machines.find((m) => m.id === p.machineId);
      const isOverdue = p.status === 'OVERDUE';
      return {
        id: p.id,
        rawId: p.id,
        type: 'PPM',
        machineId: p.machineId,
        machineName: mch?.type || mch?.brand || p.machineId,
        title: p.task || `${p.frequency} Routine Overhaul`,
        line: mch?.currentLine || 'Line 01',
        downtime: `${p.frequency} Maintenance`,
        urgency: isOverdue ? 'CRITICAL' : 'NORMAL',
        status: p.status,
        statusText: isOverdue ? 'Overdue Overhaul' : 'On Schedule',
        statusBadgeStyle: isOverdue
          ? 'bg-rose-50 text-rose-800 border border-rose-200'
          : 'bg-emerald-50 text-emerald-800 border border-emerald-200',
        attendedBy: p.assignedTo || 'PPM Specialist',
        ppmObj: p,
      };
    });

    const mappedServiceStation: ScheduledWorkCard[] = dateServiceStation
      .filter(({ machine }) => !allDateRepairs.some((r) => r.machineId === machine.id))
      .map(({ machine, repair }) => {
        const dueKey = toIstDateKey(repair?.repairDueDate);
        const isOverdue = Boolean(dueKey && dueKey < todayKey);
        return {
          id: `ss-${machine.id}`,
          rawId: repair?.id || machine.id,
          type: 'SERVICE_STATION',
          machineId: machine.id,
          machineName: machine.type || machine.brand || machine.id,
          title: repair?.faultCategory || repair?.faultDetails || 'Machine in Service Station',
          line: machine.unit ? `${machine.unit} · Service Station` : 'Service Station',
          downtime: dueKey
            ? `Repair due ${dueKey}${isOverdue ? ' · Overdue' : ''}`
            : 'Awaiting return to floor',
          urgency: isOverdue || repair?.urgency === 'CRITICAL' ? 'CRITICAL' : 'NORMAL',
          status: repair?.status || 'UNDER_MAINTENANCE',
          statusText: repair ? repair.status.replaceAll('_', ' ') : 'Awaiting Return',
          statusBadgeStyle: isOverdue
            ? 'bg-rose-50 text-rose-800 border border-rose-200'
            : 'bg-amber-50 text-amber-800 border border-amber-200',
          attendedBy: repair?.attendedBy || 'Unassigned',
          isServiceStation: true,
          ticketObj: repair,
        };
      });

    return [...mappedRepairs, ...mappedPpms, ...mappedServiceStation];
  }, [selectedGridDate, todayKey, repairs, ppmSchedules, machines, serviceStationEntries, serviceStationByMachineId]);

  const formattedSelectedDate = useMemo(() => {
    try {
      const [y, m, d] = selectedGridDate.split('-').map(Number);
      const dateObj = new Date(y, m - 1, d);
      return dateObj.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return selectedGridDate;
    }
  }, [selectedGridDate]);

  const attendanceList = useMemo(() => {
    return liveTechUsers.map((m) => ({
      id: m.employeeId || m.uid,
      initial: (m.name || 'T').charAt(0).toUpperCase(),
      name: m.name,
      role: m.title || m.role,
      status: (m.status === 'INACTIVE' ? ('Inactive' as const) : m.status === 'ON_LEAVE' ? ('On Leave' as const) : ('Active' as const)) as 'Active' | 'On Leave' | 'Inactive',
    }));
  }, [liveTechUsers]);

  const attendanceStats = useMemo(() => {
    const total = attendanceList.length;
    const present = attendanceList.filter((m) => m.status === 'Active').length;
    const onLeave = attendanceList.filter((m) => m.status === 'On Leave').length;
    const absent = total - present - onLeave;
    const pct = total > 0 ? (present / total) * 100 : 0;
    return { total, present, onLeave, absent, pct };
  }, [attendanceList]);

  const showAttendanceCard = isSenior && !hideAttendance;

  return (
    <div
      className={
        showAttendanceCard
          ? compact
            ? 'grid grid-cols-1 lg:grid-cols-3 gap-3.5 w-full items-stretch'
            : 'grid grid-cols-1 lg:grid-cols-3 gap-5 w-full items-stretch'
          : 'grid grid-cols-1 w-full items-stretch'
      }
    >
      {/* =================================================================== */}
      {/* WORK SCHEDULE & MONTH GRID CALENDAR                                 */}
      {/* =================================================================== */}
      <div className={`${showAttendanceCard ? 'lg:col-span-2' : 'w-full'} bg-white ${compact ? 'rounded-2xl border border-slate-200/90 p-3 sm:p-3.5 shadow-2xs' : 'rounded-3xl border border-slate-200/90 p-4 sm:p-5 shadow-sm'} flex flex-col justify-between`}>
        {/* Header Strip */}
        <div className="shrink-0">
          <div className="flex items-center justify-between gap-2.5 flex-wrap pb-2 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-indigo-50 text-indigo-600 shrink-0">
                <CalendarDays className="w-4 h-4 text-indigo-600" />
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className={`${compact ? 'text-sm' : 'text-base'} font-bold text-slate-900 tracking-tight`}>
                  Work Schedule
                </h2>
                <span className="px-2 py-0.5 text-[10px] rounded-full border border-indigo-200 bg-indigo-50 text-indigo-700 font-bold">
                  Month Grid
                </span>
              </div>
            </div>

            {/* Link to Full calendar when allowed for role */}
            {!hideFullCalendarLink && canAccessRoute(role, '/dashboard/calendar') && (
              <button
                type="button"
                onClick={() => {
                  if (onOpenFullCalendar) {
                    onOpenFullCalendar();
                  } else {
                    router.push(`/${companySlug}/dashboard/calendar`);
                  }
                }}
                className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 transition flex items-center gap-1 cursor-pointer shrink-0"
              >
                <span>{isSenior ? 'Full calendar →' : 'Pending Tasks →'}</span>
              </button>
            )}
          </div>
        </div>

        {/* MONTH GRID VIEW WITH SQUARE DATE CELLS & SCHEDULED WORKS PANEL */}
        <div className="flex-1 min-h-0 mt-2.5 flex flex-col lg:flex-row gap-4 items-start">
          {/* Left: Square Calendar Grid */}
          <div className="w-full max-w-[340px] lg:w-[320px] xl:w-[340px] shrink-0 mx-auto lg:mx-0 space-y-2">
            {/* Month Navigation Toolbar */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handlePrevMonth}
                  className="p-1 rounded-lg border border-slate-200 bg-slate-50/60 hover:bg-slate-100 text-slate-700 transition cursor-pointer"
                  title="Previous month"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-xs sm:text-sm font-extrabold text-slate-900 px-1">
                  {monthLabel}
                </span>
                <button
                  type="button"
                  onClick={handleNextMonth}
                  className="p-1 rounded-lg border border-slate-200 bg-slate-50/60 hover:bg-slate-100 text-slate-700 transition cursor-pointer"
                  title="Next month"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleGoToToday}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-indigo-600 border border-indigo-400 bg-white hover:bg-indigo-50 transition cursor-pointer shadow-2xs"
                >
                  Today ({currentMonthShort})
                </button>
              </div>
            </div>

            {/* Day of Week Headers */}
            <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-extrabold text-slate-500 uppercase tracking-wider">
              <div>SUN</div>
              <div>MON</div>
              <div>TUE</div>
              <div>WED</div>
              <div>THU</div>
              <div>FRI</div>
              <div>SAT</div>
            </div>

            {/* 7-Column Square Date Cells Grid */}
            <div className="grid grid-cols-7 gap-1">
              {monthGridCells.map((cell, idx) => {
                const isSelected = cell.dateString === selectedGridDate;
                const isToday = cell.isToday;
                const hasWorks = cell.workCount > 0;

                return (
                  <button
                    key={cell.dateString || `cell-${idx}`}
                    type="button"
                    onClick={() => {
                      if (cell.dateString) {
                        setSelectedGridDate(cell.dateString);
                        setIsDateDropdownOpen(true);
                        if (onOpenCalendarDate) {
                          onOpenCalendarDate(cell.dateString);
                        }
                      }
                    }}
                    className={`aspect-square w-full rounded-lg p-1 flex flex-col justify-between text-left transition cursor-pointer relative ${!cell.isCurrentMonth
                        ? 'border border-slate-100 bg-white text-slate-300'
                        : isToday || isSelected
                          ? 'border border-indigo-500 bg-[#F0EFFE] text-slate-900 shadow-2xs'
                          : hasWorks
                            ? 'border border-indigo-200/80 bg-indigo-50/30 hover:border-indigo-400 text-slate-900'
                            : 'border border-slate-200/70 bg-white hover:border-indigo-300 text-slate-700'
                      } ${isSelected ? 'ring-1 ring-indigo-500' : ''
                      }`}
                  >
                    {/* Top Row: Day Number and Today Dot */}
                    <div className="flex items-center justify-between w-full leading-none">
                      <span
                        className={`text-[11px] font-bold ${!cell.isCurrentMonth
                            ? 'text-slate-300'
                            : isToday
                              ? 'text-indigo-700 font-extrabold'
                              : isSelected || hasWorks
                                ? 'text-slate-900 font-extrabold'
                                : 'text-slate-700'
                          }`}
                      >
                        {cell.dayNumber}
                      </span>
                      {isToday && (
                        <span className="w-1.5 h-1.5 rounded-full bg-indigo-600" />
                      )}
                    </div>

                    {/* Bottom Row: Compact Work Orders Pill */}
                    {hasWorks && (
                      <div>
                        <span
                          className={`inline-flex items-center gap-0.5 rounded py-0 px-1 text-[9px] leading-tight font-bold shadow-2xs ${cell.hasCritical
                              ? 'bg-rose-600 text-white'
                              : 'bg-indigo-600 text-white'
                            }`}
                        >
                          <Wrench className="w-2 h-2" />
                          <span>{cell.workCount}</span>
                        </span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Scheduled Works Panel Extending to Corner */}
          <div className="flex-1 min-w-0 w-full bg-white rounded-xl border border-slate-200/90 shadow-2xs overflow-hidden">
              <button
                type="button"
                onClick={() => setIsDateDropdownOpen((prev) => !prev)}
                className="w-full px-3 py-2 flex items-center justify-between text-left hover:bg-slate-50/70 transition cursor-pointer border-b border-slate-100"
              >
                <div className="flex items-center gap-2">
                  <div className="w-6 h-6 rounded-md bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                    <CalendarDays className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                    <span>Scheduled Works: {formattedSelectedDate}</span>
                    {selectedGridDate === todayKey && (
                      <span className="px-1.5 py-0.5 rounded-full text-[9px] font-black bg-indigo-100 text-indigo-700">
                        TODAY
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 text-slate-700">
                    {scheduledWorksForSelectedDate.length} {scheduledWorksForSelectedDate.length === 1 ? 'Work' : 'Works'}
                  </span>
                  <div
                    className={`p-0.5 rounded-md text-slate-400 transition-transform duration-200 ${isDateDropdownOpen ? 'rotate-180' : ''
                      }`}
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </div>
                </div>
              </button>

              {isDateDropdownOpen && (
                <div className="p-2.5 space-y-2 max-h-[250px] overflow-y-auto bg-slate-50/40">
                  {scheduledWorksForSelectedDate.length === 0 ? (
                    <div className="py-3 text-center text-[11px] font-medium text-slate-400">
                      No works scheduled on {formattedSelectedDate}
                    </div>
                  ) : (
                    scheduledWorksForSelectedDate.map((item) => (
                      <div
                        key={item.id}
                        className="bg-white rounded-lg border border-slate-200/90 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:border-indigo-300 hover:shadow-xs transition"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs sm:text-sm font-extrabold text-slate-900 font-mono">
                              {item.machineId}
                            </span>
                            <span className="text-xs text-slate-500 font-medium truncate">
                              · {item.machineName}
                            </span>
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 font-mono">
                              {item.line}
                            </span>
                            {item.isServiceStation && (
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-orange-50 text-orange-800 border border-orange-200">
                                Service Station
                              </span>
                            )}
                            <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${item.statusBadgeStyle}`}>
                              {item.statusText}
                            </span>
                          </div>
                          <p className="text-xs text-slate-700 font-semibold truncate">
                            {item.title}
                          </p>
                          <div className="text-[11px] text-slate-400 flex items-center gap-3">
                            <span>Technician: <strong className="text-slate-600">{item.attendedBy}</strong></span>
                            <span>•</span>
                            <span>{item.downtime}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                          {(item.type === 'TICKET' || item.type === 'SERVICE_STATION') && item.ticketObj && (
                            item.ticketObj.status !== 'IN_PROGRESS' ? (
                              <div className="flex items-center gap-1.5">
                                {onStartRepair && (
                                  <button
                                    type="button"
                                    onClick={() => onStartRepair(item.ticketObj!)}
                                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white transition cursor-pointer shadow-2xs flex items-center gap-1.5"
                                  >
                                    <Play className="w-3.5 h-3.5 fill-white" />
                                    <span>Start Work</span>
                                  </button>
                                )}
                                {onOpenResolve && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenResolve(item.ticketObj!)}
                                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white transition cursor-pointer shadow-2xs flex items-center gap-1.5"
                                  >
                                    <Wrench className="w-3.5 h-3.5" />
                                    <span>Resolve</span>
                                  </button>
                                )}
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                {onStopRepair && (
                                  <button
                                    type="button"
                                    onClick={() => onStopRepair(item.ticketObj!)}
                                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 transition cursor-pointer shadow-2xs flex items-center gap-1.5"
                                    title="Pause or stop work"
                                  >
                                    <Pause className="w-3.5 h-3.5" />
                                    <span>Stop Work</span>
                                  </button>
                                )}
                                {onOpenResolve && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenResolve(item.ticketObj!)}
                                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition cursor-pointer shadow-2xs flex items-center gap-1.5"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>Resolve</span>
                                  </button>
                                )}
                              </div>
                            )
                          )}
                          {item.type === 'PPM' && item.ppmObj && (
                            !item.ppmObj.startedAt && item.ppmObj.status !== 'IN_PROGRESS' ? (
                              <button
                                type="button"
                                onClick={() => {
                                  if (onStartPPM) onStartPPM(item.ppmObj!);
                                  else if (onCompletePPM) onCompletePPM(item.ppmObj!.id, item.ppmObj!.machineId);
                                }}
                                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-600 text-white transition cursor-pointer shadow-2xs flex items-center gap-1.5"
                              >
                                <span>⚡ Start PPM</span>
                              </button>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                {onStopPPM && (
                                  <button
                                    type="button"
                                    onClick={() => onStopPPM(item.ppmObj!)}
                                    className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 transition cursor-pointer flex items-center gap-1"
                                  >
                                    <Pause className="w-3.5 h-3.5" />
                                    <span>Stop</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (onInspectPPM) onInspectPPM(item.ppmObj!);
                                    else if (onCompletePPM) onCompletePPM(item.ppmObj!.id, item.ppmObj!.machineId);
                                  }}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white transition cursor-pointer shadow-2xs flex items-center gap-1.5"
                                >
                                  <span>📷 Inspect &amp; Complete</span>
                                </button>
                              </div>
                            )
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedTaskDetail({
                                id: item.id,
                                title: item.title,
                                type: item.type,
                                machineId: item.machineId,
                                line: item.line,
                                stage: item.statusText,
                                dueText: item.downtime,
                                dueBadgeStyle: item.statusBadgeStyle,
                                ticketObj: item.ticketObj,
                                ppmObj: item.ppmObj,
                              });

                            }}
                            className="px-2.5 py-1.5 rounded-xl text-xs font-bold border border-slate-200 text-slate-700 hover:bg-slate-100 transition cursor-pointer"
                          >
                            Inspect
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
      </div>

      {/* =================================================================== */}
      {/* CARD 3: ATTENDANCE TODAY (FOR SENIORS)                             */}
      {/* =================================================================== */}
      {isSenior && !hideAttendance && (
        <div className={`lg:col-span-1 bg-white ${compact ? 'rounded-2xl border border-slate-200/90 p-3.5 sm:p-4 shadow-2xs h-[385px] min-h-[375px] max-h-[395px]' : 'rounded-3xl border border-slate-200/90 p-5 sm:p-6 shadow-sm min-h-[520px]'} flex flex-col justify-between`}>
          {/* Header Strip */}
          <div className={`flex items-center justify-between ${compact ? 'pb-2' : 'pb-3'} border-b border-slate-100 shrink-0 gap-2`}>
            <h2 className={`${compact ? 'text-sm' : 'text-base sm:text-lg'} font-bold text-slate-900 tracking-tight`}>
              Team availability
            </h2>

            <button
              type="button"
              onClick={() => router.push('/dashboard/mechanic-roster')}
              className={`${compact ? 'px-2.5 py-0.5 text-[11px]' : 'px-3.5 py-1 text-xs'} rounded-full font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 transition cursor-pointer flex items-center gap-1`}
            >
              <span>Open</span>
              <ChevronRight className={`${compact ? 'w-3 h-3' : 'w-3.5 h-3.5'}`} />
            </button>
          </div>

          {/* Top Section: Active accounts & Total Team */}
          <div className={`${compact ? 'mt-2 p-2.5 rounded-xl gap-2.5' : 'mt-3.5 p-3.5 rounded-2xl gap-3'} bg-slate-50/70 border border-slate-200/80 flex items-center justify-between shrink-0`}>
            {/* Donut Gauge + Turnout Label */}
            <div className={`flex items-center ${compact ? 'gap-2.5' : 'gap-3'}`}>
              <div className={`relative ${compact ? 'w-9 h-9' : 'w-12 h-12'} flex items-center justify-center shrink-0`}>
                <svg className={`${compact ? 'w-9 h-9' : 'w-12 h-12'} -rotate-90`} viewBox="0 0 36 36">
                  <path
                    className="text-slate-200"
                    strokeWidth="3.5"
                    stroke="currentColor"
                    fill="none"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                  />
                  <path
                    className="text-emerald-500"
                    strokeDasharray={`${attendanceStats.pct}, 100`}
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    stroke="currentColor"
                    fill="none"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                  />
                </svg>
                <span className={`absolute ${compact ? 'text-[10px]' : 'text-xs'} font-black text-slate-900 font-mono`}>{attendanceStats.pct.toFixed(0)}%</span>
              </div>
              <div>
                <div className={`${compact ? 'text-xs' : 'text-xs sm:text-sm'} font-bold text-slate-900 leading-tight`}>
                  Overall Turnout
                </div>
                <div className={`${compact ? 'text-[10px]' : 'text-[11px]'} text-slate-500 font-medium`}>
                  Registered account status
                </div>
              </div>
            </div>

            {/* Total Team Badge */}
            <div className={`bg-white rounded-xl border border-slate-200/90 ${compact ? 'px-2 py-1' : 'px-3 py-1.5'} text-center shrink-0 shadow-2xs`}>
              <div className={`${compact ? 'text-[9px]' : 'text-[10px]'} text-slate-400 font-bold uppercase tracking-wider`}>Total Team</div>
              <div className={`${compact ? 'text-xs' : 'text-sm'} font-black text-slate-900 font-mono`}>{attendanceStats.total} staff</div>
            </div>
          </div>

          {/* Turnout Ratio Progress Bar */}
          <div className={`${compact ? 'space-y-1 mt-2' : 'space-y-1.5 mt-3'} shrink-0`}>
            <div className="flex items-center justify-between text-xs">
              <span className={`${compact ? 'text-[10px]' : 'text-[11px]'} font-bold text-slate-600`}>Turnout Ratio</span>
              <span className={`${compact ? 'text-[11px]' : 'text-xs'} font-bold text-slate-800 font-mono`}>{attendanceStats.present} of {attendanceStats.total} active</span>
            </div>
            <div className={`${compact ? 'h-2' : 'h-2.5'} w-full rounded-full overflow-hidden flex bg-rose-500`}>
              <div className="h-full bg-emerald-500 transition-all duration-500" style={{ width: `${attendanceStats.pct.toFixed(1)}%` }} />
            </div>
          </div>

          {/* 3 Metric Cards: Present, Absent, On Leave */}
          <div className={`grid grid-cols-3 ${compact ? 'gap-1.5 mt-2' : 'gap-2 mt-3'} shrink-0`}>
            {/* Present */}
            <div className={`bg-emerald-50/70 border border-emerald-200/80 ${compact ? 'rounded-xl p-1.5' : 'rounded-2xl p-2.5'} text-center`}>
              <div className={`${compact ? 'text-[10px]' : 'text-[11px]'} font-bold text-emerald-700`}>Active</div>
              <div className={`${compact ? 'text-base mt-0' : 'text-xl mt-0.5'} font-black text-emerald-700 font-mono`}>{attendanceStats.present}</div>
            </div>

            {/* Absent */}
            <div className={`bg-rose-50/70 border border-rose-200/80 ${compact ? 'rounded-xl p-1.5' : 'rounded-2xl p-2.5'} text-center`}>
              <div className={`${compact ? 'text-[10px]' : 'text-[11px]'} font-bold text-rose-700`}>Inactive</div>
              <div className={`${compact ? 'text-base mt-0' : 'text-xl mt-0.5'} font-black text-rose-700 font-mono`}>{attendanceStats.absent}</div>
            </div>

            {/* On Leave */}
            <div className={`bg-amber-50/70 border border-amber-200/80 ${compact ? 'rounded-xl p-1.5' : 'rounded-2xl p-2.5'} text-center`}>
              <div className={`${compact ? 'text-[10px]' : 'text-[11px]'} font-bold text-amber-700`}>On Leave</div>
              <div className={`${compact ? 'text-base mt-0' : 'text-xl mt-0.5'} font-black text-amber-700 font-mono`}>{attendanceStats.onLeave}</div>
            </div>
          </div>

          {/* LIVE ROSTER STATUS List */}
          <div className={`${compact ? 'space-y-1 mt-2 pt-1.5' : 'space-y-2 mt-3 pt-2.5'} border-t border-slate-100 flex-1 min-h-0 flex flex-col`}>
            <div className={`${compact ? 'text-[9px]' : 'text-[10px]'} font-black uppercase tracking-wider text-slate-400 shrink-0`}>
              LIVE ROSTER STATUS
            </div>
            <div className={`space-y-1.5 overflow-y-auto ${compact ? 'max-h-[105px]' : 'max-h-[175px]'} pr-1 divide-y divide-slate-100/80 scrollbar-thin`}>
              {attendanceList.map((m) => (
                <div key={m.id} className={`${compact ? 'pt-1.5' : 'pt-2'} first:pt-0 flex items-center justify-between gap-2.5`}>
                  <div className="flex items-center gap-2 min-w-0">
                    <div className={`${compact ? 'w-6 h-6 text-[10px]' : 'w-7 h-7 text-xs'} rounded-full bg-slate-100 text-slate-700 font-extrabold flex items-center justify-center shrink-0 font-mono`}>
                      {m.initial}
                    </div>
                    <div className="min-w-0">
                      <div className={`${compact ? 'text-[11px]' : 'text-xs'} font-bold text-slate-900 truncate`}>{m.name}</div>
                      <div className={`${compact ? 'text-[9px]' : 'text-[10px]'} text-slate-400 font-medium truncate`}>{m.role}</div>
                    </div>
                  </div>
                  <span
                    className={`${compact ? 'px-2 py-0.2 text-[9px]' : 'px-2.5 py-0.5 text-[10px]'} rounded-full font-bold border shrink-0 ${m.status === 'Active'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : m.status === 'Inactive'
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-amber-50 text-amber-700 border-amber-200'
                      }`}
                  >
                    {m.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* DRAWER: POPUP FOR ALL TASKS ("OPEN >")                             */}
      {/* =================================================================== */}
      {/* TASK DETAIL POPUP INSPECTOR */}
      {selectedTaskDetail && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in duration-200 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <span className="p-2 rounded-xl bg-indigo-50 text-indigo-600">
                  <Wrench className="w-5 h-5" />
                </span>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Task Details</h3>
                  <p className="text-[11px] text-slate-400 font-mono">#{selectedTaskDetail.id}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTaskDetail(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="bg-slate-50 p-3 rounded-2xl space-y-1.5 border border-slate-100">
                <div className="text-slate-400 text-[10px] uppercase font-bold tracking-wider">Title / Task</div>
                <div className="text-sm font-bold text-slate-900">{selectedTaskDetail.title}</div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                  <div className="text-[10px] text-slate-400 font-bold uppercase">Machine</div>
                  <div className="text-xs font-bold text-slate-800 font-mono mt-0.5">{selectedTaskDetail.machineId}</div>
                </div>
                <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                  <div className="text-[10px] text-slate-400 font-bold uppercase">Line / Stage</div>
                  <div className="text-xs font-bold text-slate-800 mt-0.5">{selectedTaskDetail.line} · {selectedTaskDetail.stage}</div>
                </div>
              </div>

              <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-100 flex items-center justify-between">
                <span className="text-[10px] text-slate-400 font-bold uppercase">Schedule Status</span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${selectedTaskDetail.dueBadgeStyle}`}>
                  {selectedTaskDetail.dueText}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-2 flex-wrap">
              {selectedTaskDetail.ticketObj && (
                <>
                  {onReassignRepair && (
                    <button
                      type="button"
                      onClick={() => {
                        const t = selectedTaskDetail.ticketObj!;
                        setSelectedTaskDetail(null);
                        onReassignRepair(t);
                      }}
                      className="px-3.5 py-2.5 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5 shadow-2xs"
                      title="Assign / Hand over this ticket to another colleague in the same unit"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Assign to Colleague</span>
                    </button>
                  )}
                  {selectedTaskDetail.ticketObj.status !== 'IN_PROGRESS' ? (
                    <>
                      {onStartRepair && (
                        <button
                          type="button"
                          onClick={() => {
                            const t = selectedTaskDetail.ticketObj!;
                            setSelectedTaskDetail(null);
                            onStartRepair(t);
                          }}
                          className="flex-1 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          <Play className="w-4 h-4 fill-white" />
                          <span>Start Work</span>
                        </button>
                      )}
                      {onOpenResolve && (
                        <button
                          type="button"
                          onClick={() => {
                            const t = selectedTaskDetail.ticketObj!;
                            setSelectedTaskDetail(null);
                            onOpenResolve(t);
                          }}
                          className="flex-1 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          <Wrench className="w-4 h-4" />
                          <span>Resolve &amp; Log Parts</span>
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      {onStopRepair && (
                        <button
                          type="button"
                          onClick={() => {
                            const t = selectedTaskDetail.ticketObj!;
                            setSelectedTaskDetail(null);
                            onStopRepair(t);
                          }}
                          className="flex-1 py-2.5 bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          <Pause className="w-4 h-4" />
                          <span>Stop / Pause Work</span>
                        </button>
                      )}
                      {onOpenResolve && (
                        <button
                          type="button"
                          onClick={() => {
                            const t = selectedTaskDetail.ticketObj!;
                            setSelectedTaskDetail(null);
                            onOpenResolve(t);
                          }}
                          className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>Resolve &amp; Log Parts</span>
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
              {selectedTaskDetail.ppmObj && (
                !selectedTaskDetail.ppmObj.startedAt && selectedTaskDetail.ppmObj.status !== 'IN_PROGRESS' ? (
                  <button
                    type="button"
                    onClick={() => {
                      const p = selectedTaskDetail.ppmObj!;
                      setSelectedTaskDetail(null);
                      if (onStartPPM) onStartPPM(p);
                      else if (onCompletePPM) onCompletePPM(p.id, p.machineId);
                    }}
                    className="flex-1 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <span>⚡ Start PPM Inspection</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      const p = selectedTaskDetail.ppmObj!;
                      setSelectedTaskDetail(null);
                      if (onInspectPPM) onInspectPPM(p);
                      else if (onCompletePPM) onCompletePPM(p.id, p.machineId);
                    }}
                    className="flex-1 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <span>📷 Inspect &amp; Complete (Upload Proof)</span>
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => setSelectedTaskDetail(null)}
                className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
