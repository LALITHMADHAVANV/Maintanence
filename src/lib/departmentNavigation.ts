import { canAccessRoute, normalizeRole } from '@/lib/constants/roles';

export const departmentMenuGroups = [
  { label: 'Overview', items: [['/dashboard', 'Dashboard'], ['/dashboard/calendar', 'Team Overview'], ['/dashboard/mechanic-roster', 'Process In-Charges'], ['/dashboard/relocation-requests', 'Unit Relocation Requests'], ['/dashboard/messages', 'Notifications']] },
  { label: 'Work & equipment', items: [['/dashboard/scanner', 'QR Scanner'], ['/dashboard/ppm-scheduler', 'PPM Scheduler'], ['/dashboard/history', 'Breakdown Status'], ['/dashboard/asset-types', 'Asset'], ['/dashboard/lease-assets', 'Lease Assets'], ['/dashboard/machines', 'Asset Registration'], ['/dashboard/asset-log', 'Asset Log'], ['/dashboard/bulk-line-change', 'Bulk Line Change']] },
  { label: 'Store & administration', items: [['/dashboard/store-inbox', 'Mechanic Indents'], ['/dashboard/inventory', 'Stock Maintenance'], ['/dashboard/kpi', 'Department KPI'], ['/dashboard/settings', 'Settings']] },
];

export const departmentMenuPaths = new Set(departmentMenuGroups.flatMap(group => group.items.map(([path]) => path)));
export const departmentNavigationChanged = 'department-navigation-changed';

export function applyRoleNavigationRules(roleName: string | null | undefined, paths: string[]): string[] {
  const isRelocationApprover = ['ADMIN', 'HEAD_MECHANIC_MANAGER'].includes(normalizeRole(roleName));
  const filteredPaths = paths.filter(path => isRelocationApprover
    ? path !== '/dashboard/mechanic-roster'
    : path !== '/dashboard/relocation-requests');
  return isRelocationApprover
    ? [...new Set([...filteredPaths, '/dashboard/relocation-requests'])]
    : filteredPaths;
}

export function departmentDefaultNavigation(name: string): string[] {
  if (!name.trim()) return [];
  const role = normalizeRole(name);
  return applyRoleNavigationRules(role, [...departmentMenuPaths].filter(path => canAccessRoute(role, path)));
}
