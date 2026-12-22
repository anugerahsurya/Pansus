export const memberRoles = ['admin', 'kabadmin', 'operator', 'petugas', 'reader', 'superadmin'] as const
export const accountRoles = [...memberRoles, 'developer'] as const
export type MemberRole = typeof memberRoles[number]
export type Role = typeof accountRoles[number]
// Roles bound to one kabupaten/kota code (e.g. 1309).
export const regionalRoles: readonly Role[] = ['kabadmin', 'petugas']
// Management rank: a manager may hand a dashboard to someone of equal or lower rank.
export const managerRank: Partial<Record<Role, number>> = { developer: 4, superadmin: 3, admin: 2, kabadmin: 1 }

export type SuperadminPolicy = { dashboards: boolean; users: boolean }
export const defaultSuperadminPolicy: SuperadminPolicy = { dashboards: true, users: false }
export type AccountPermissions = { dashboards: boolean; users: boolean; roles: boolean }
export type Account = {
  id: string; tenant: string; email: string; name: string; role: Role; avatar?: number; region?: string;
  permissions: AccountPermissions;
}
export const avatarCount = 20
export const roleLabels: Record<Role, string> = {
  developer: 'Developer', superadmin: 'Superadmin', admin: 'Admin satker', kabadmin: 'Admin kab/kota',
  operator: 'Operator', petugas: 'Petugas', reader: 'Pembaca',
}
