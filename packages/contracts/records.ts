import { z } from 'zod'

// A records dashboard stores linked rows (for example business, family, and member sheets)
// and splits them by a work unit such as the 16-digit Sub-SLS code.
export const recordFieldTypes = ['text', 'number', 'category', 'masked', 'hidden'] as const
export type RecordFieldType = typeof recordFieldTypes[number]
export const recordFieldTypeLabels: Record<RecordFieldType, string> = {
  text: 'Teks', number: 'Angka', category: 'Kategori (badge)', masked: 'Identitas tersamar', hidden: 'Tidak ditampilkan',
}
const column = z.string().trim().min(1).max(120)
export const recordFieldSchema = z.object({
  column, label: z.string().trim().min(1).max(100), type: z.enum(recordFieldTypes),
  list: z.boolean().default(false), summary: z.boolean().default(false),
})
export const recordEntitySchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), label: z.string().trim().min(1).max(60), sheet: z.string().min(1).max(80),
  key: column, title: z.array(column).min(1).max(3), unit: column.optional(),
  fields: z.array(recordFieldSchema).max(80),
  links: z.array(z.object({ entity: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), column })).max(8),
})
export const recordSchemaSchema = z.object({
  root: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  unitLabel: z.string().trim().min(1).max(40).default('Sub-SLS'),
  entities: z.array(recordEntitySchema).min(1).max(8),
}).superRefine((schema, ctx) => {
  const ids = new Set(schema.entities.map(entity => entity.id))
  if (ids.size !== schema.entities.length) ctx.addIssue({ code: 'custom', message: 'ID entitas harus unik.' })
  if (!ids.has(schema.root)) ctx.addIssue({ code: 'custom', message: 'Pilih entitas utama dari daftar entitas.' })
  for (const entity of schema.entities) for (const link of entity.links) {
    if (!ids.has(link.entity) || link.entity === entity.id) ctx.addIssue({ code: 'custom', message: `Tautan ${entity.label} harus menuju entitas lain.` })
  }
})
export type RecordField = z.infer<typeof recordFieldSchema>
export type RecordEntity = z.infer<typeof recordEntitySchema>
export type RecordSchema = z.infer<typeof recordSchemaSchema>

export type RecordValue = string | number | null
export type StoredRecord = { k: string; u: string; v: Record<string, RecordValue>; h?: string[]; own: boolean }
export type RecordPartition = Record<string, StoredRecord[]>
export type RecordUnit = { code: string; name: string; village: string; subdistrict: string; counts: Record<string, number> }
export type RecordsMeta = {
  revision: number; date: string; time: string; uploadedAt: string; uploadedBy: string; file: string;
  schema: RecordSchema; units: RecordUnit[]; totals: Record<string, number>; objectPrefix: string;
}
export const unassignedUnit = '_'

// What the reader receives.
export type RecordCard = {
  entity: string; key: string; unit: string; title: string; subtitle?: string;
  fields: { label: string; type: RecordFieldType; value: RecordValue; list: boolean }[];
  links: { entity: string; label: string; rows: RecordCard[]; shownElsewhere: number }[];
}
export type RecordsOverview = {
  title: string; unitLabel: string; date: string; time: string; masked: boolean; scope: 'all' | 'allocated' | 'none';
  entities: { id: string; label: string; total: number; filters: { column: string; label: string; values: { value: string; count: number }[] }[] }[];
  root: string;
  units: RecordUnit[];
}
export type RecordsPage = { rows: RecordCard[]; total: number; nextCursor: number | null }

// Allocation of work units (Sub-SLS) to field officers.
export const allocationRoles = ['unit', 'subdistrict', 'village', 'sls', 'name', 'email'] as const
export type AllocationRole = typeof allocationRoles[number]
export const allocationRoleLabels: Record<AllocationRole, string> = {
  unit: 'Kode Sub-SLS lengkap (16 digit)', subdistrict: 'Kecamatan (nama atau kode)', village: 'Kode desa',
  sls: 'Kode SLS / Sub-SLS', name: 'Nama mitra', email: 'Email mitra',
}
export const allocationMappingSchema = z.object({
  sheet: z.string().max(80).optional(),
  headerRow: z.number().int().min(1).max(50).optional(),
  columns: z.partialRecord(z.enum(allocationRoles), z.number().int().min(0).max(200)),
})
export type AllocationMapping = z.infer<typeof allocationMappingSchema>
export type AllocationReviewRow = {
  row: number; email: string; name: string; input: string; unit: string | null; unitName: string | null;
  account: 'ready' | 'missing' | 'other-role' | 'invalid-email'; problem?: string;
}
export type AllocationReview = {
  sheets: string[]; sheet: string; headerRow: number; headers: string[]; mapping: AllocationMapping;
  rows: AllocationReviewRow[]; officers: { email: string; name: string; units: number; account: AllocationReviewRow['account'] }[];
  unresolved: number;
}
export type Allocation = {
  revision: number; updatedAt: string; updatedBy: string; file: string;
  officers: { email: string; name: string; units: string[] }[];
}

export const accessActions = ['view', 'records_view', 'search', 'open_record', 'notice_ack', 'screenshot_key', 'print', 'copy', 'login', 'export'] as const
export type AccessAction = typeof accessActions[number]
export const accessActionLabels: Record<AccessAction, string> = {
  view: 'Membuka dashboard', records_view: 'Membuka data rincian', search: 'Mencari / menyaring', open_record: 'Membuka rincian baris',
  notice_ack: 'Menyetujui peringatan kerahasiaan', screenshot_key: 'Terdeteksi tangkapan layar', print: 'Mencetak halaman',
  copy: 'Menyalin teks', login: 'Masuk', export: 'Mengunduh laporan',
}
export const clientAccessActions = ['open_record', 'notice_ack', 'screenshot_key', 'print', 'copy'] as const

export function maskIdentity(value: RecordValue): RecordValue {
  if (value === null || value === '') return value
  const str = String(value)
  if (str.includes('•')) return str
  return str.split(/\s*[,;|]\s*/).map(part => {
    const digits = part.replace(/\D/g, '')
    if (digits.length < 8 || /^(\d)\1+$/.test(digits) || /^0+$/.test(digits)) return '••••'
    return digits.slice(0, 4) + '•'.repeat(Math.max(4, digits.length - 6)) + digits.slice(-2)
  }).join(', ')
}
