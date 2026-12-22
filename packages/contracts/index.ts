import { z } from 'zod'
import { activeFields, isNumericUnit } from './fields'
export { activeFields } from './fields'

export const idSchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).refine(id => id !== 'constructor' && id !== 'prototype')
export const dateSchema = z.iso.date()
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
export const visibilitySchema = z.enum(['public', 'direct', 'link', 'invite'])
export const aggregateSchema = z.enum(['sum', 'count', 'mean', 'median', 'min', 'max', 'variance', 'stdev', 'mode', 'ratioOfSums', 'weightedMean', 'none', 'reportedValue', 'difference', 'formula'])
export const cardAggregationSchema = z.enum(['auto', 'sum', 'mean', 'median', 'min', 'max', 'variance', 'stdev', 'count'])
export const rowAggregationOps = ['sum', 'mean', 'median', 'min', 'max', 'count', 'variance', 'stdev', 'list', 'mode', 'first', 'last', 'countDistinct'] as const
export const rowAggregationOpSchema = z.enum(rowAggregationOps)
export const numericRowAggregationOps = ['sum', 'mean', 'median', 'min', 'max', 'count', 'variance', 'stdev'] as const
export const percentRowAggregationOps = ['mean', 'median', 'min', 'max', 'count', 'variance', 'stdev'] as const
export const categoryRowAggregationOps = ['list', 'mode', 'first', 'last', 'countDistinct', 'count'] as const
export const datetimeRowAggregationOps = ['max', 'min', 'first', 'last', 'list', 'count'] as const
export const cardFilterOpSchema = z.enum(['gte', 'gt', 'eq', 'lte', 'lt', 'neq'])
export const cardFilterSchema = z.object({
  field: idSchema,
  op: cardFilterOpSchema,
  value: z.union([z.number(), z.string().trim().min(1).max(120)]),
})
export const statusRuleSchema = z.object({
  field: idSchema,
  op: cardFilterOpSchema,
  value: z.union([z.number(), z.string().trim().max(120)]),
  label: z.string().trim().min(1).max(60),
})
export const ruleSchema = z.object({
  op: aggregateSchema, numerator: idSchema.optional(), denominator: idSchema.optional(),
})
const fieldSchema = z.object({
  id: idSchema, label: z.string().trim().min(1).max(100),
  unit: z.enum(['count', 'number', 'percent', 'category', 'datetime']), aliases: z.array(z.string().min(1).max(120)).max(16).default([]),
  scale: z.enum(['fraction', 'percentage']).optional(), nullable: z.boolean().default(true),
  public: z.boolean().default(true), derived: z.boolean().optional(), enabled: z.boolean().optional(),
  formula: z.string().trim().min(1).max(256).optional(),
  match: cardFilterSchema.optional(),
  statusRules: z.array(statusRuleSchema).max(8).optional(),
  statusDefault: z.string().trim().max(60).optional(),
})
export const joinIdentity = '$row'
const joinKey = z.object({ dataset: idSchema, field: z.union([idSchema, z.literal(joinIdentity)]) })
export const joinSchema = z.object({
  left: joinKey, right: joinKey,
  columns: z.record(idSchema, z.object({ side: z.enum(['left', 'right']), field: idSchema })),
})
export const observationGrains = ['district', 'subdistrict', 'village', 'sls', 'sub_sls', 'person', 'record'] as const
export type ObservationGrain = typeof observationGrains[number]
export const observationLabels: Record<ObservationGrain, string> = {
  district: 'Kabupaten/kota', subdistrict: 'Kecamatan', village: 'Desa/kelurahan', sls: 'SLS',
  sub_sls: 'Sub-SLS', person: 'Individu', record: 'Baris beridentitas',
}
export const groupBySchema = z.object({
  enabled: z.boolean(),
  key: z.union([idSchema, z.literal(joinIdentity)]).default(joinIdentity),
  rules: z.record(idSchema, rowAggregationOpSchema).default({}),
})
const datasetSchema = z.object({
  id: idSchema, label: z.string().trim().min(1).max(100), grain: z.enum(observationGrains).default('district'),
  fields: z.array(fieldSchema).min(1).max(50), publicDetail: z.boolean().optional(), join: joinSchema.optional(),
  groupBy: groupBySchema.optional(),
})
const widgetType = z.enum(['progress', 'kpi', 'bars', 'donut', 'table', 'text', 'day_counter', 'link', 'schedule', 'velocity', 'map'])
export const widgetWidths = ['quarter', 'third', 'half', 'two-thirds', 'full'] as const
export const dashboardThemes = ['teal', 'blue', 'plum', 'economy', 'slate'] as const
export const heroArts = ['none', 'geometric', 'economy', 'agriculture', 'population', 'statistics'] as const
const widgetSchema = z.object({
  id: idSchema, title: z.string().trim().min(1).max(120), version: z.literal(1).default(1),
  width: z.enum(widgetWidths).default('half'), type: widgetType,
  dataset: idSchema.optional(), field: idSchema.optional(), fields: z.array(idSchema).max(16).optional(),
  target: idSchema.optional(), description: z.string().max(1000).optional(),
  aggregation: cardAggregationSchema.optional(),
  formula: z.string().trim().min(1).max(256).optional(),
  filter: cardFilterSchema.optional(),
  dayCounter: z.object({
    startDate: dateSchema,
    prefix: z.string().trim().min(1).max(80).default('Monitoring'),
    unitLabel: z.string().trim().min(1).max(30).default('Hari'),
    startNumber: z.number().int().min(0).max(999).default(1),
    mode: z.enum(['condition', 'today']).default('condition'),
  }).optional(),
  url: z.url({ protocol: /^https?$/ }).max(500).optional(),
  provinceFooter: z.object({ enabled: z.boolean(), rules: z.record(idSchema, ruleSchema) }).optional(),
  progressGroup: z.object({ field: idSchema, target: idSchema.optional() }).optional(),
  deltaFields: z.array(idSchema).max(16).optional(),
  badgeFields: z.array(idSchema).max(16).optional(),
  mapDatasets: z.array(idSchema).max(16).optional(),
})
export const summaryReportSchema = z.object({
  mode: z.enum(['default', 'rl_table']).default('default'),
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional(),
  openField: z.string().trim().max(40).optional(),
  draftField: z.string().trim().max(40).optional(),
  totalField: z.string().trim().max(40).optional(),
  doneField: z.string().trim().max(40).optional(),
  footerLeft: z.string().trim().max(100).optional(),
})
export const definitionSchema = z.object({
  schemaVersion: z.literal(1), title: z.string().trim().min(3).max(100),
  description: z.string().trim().max(300), satker: z.string().trim().min(2).max(100),
  period: z.string().trim().min(1).max(60), timezone: z.literal('Asia/Jakarta'),
  theme: z.enum(dashboardThemes),
  heroArt: z.enum(heroArts).optional(),
  baselineFrom: dateSchema.optional(),
  summaryReport: summaryReportSchema.optional(),
  datasets: z.array(datasetSchema).min(1).max(16),
  widgets: z.array(widgetSchema).max(24),
}).superRefine((definition, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  const datasets = new Map(definition.datasets.map(dataset => [dataset.id, dataset]))
  if (datasets.size !== definition.datasets.length) issue('ID dataset harus unik.')
  if (new Set(definition.widgets.map(widget => widget.id)).size !== definition.widgets.length) issue('ID komponen harus unik.')
  for (const dataset of definition.datasets) {
    if (new Set(dataset.fields.map(field => field.id)).size !== dataset.fields.length) issue(`ID kolom pada ${dataset.label} harus unik.`)
    const fields = activeFields(dataset)
    if (!fields.length) issue(`Gunakan setidaknya satu kolom pada ${dataset.label}.`)
    if (dataset.groupBy?.enabled) {
      const { key, rules } = dataset.groupBy
      const keyField = key === joinIdentity ? undefined : fields.find(field => field.id === key && !field.formula)
      if (key !== joinIdentity && !keyField) issue(`Pilih kolom kunci agregasi yang aktif untuk ${dataset.label}.`)
      for (const [id, op] of Object.entries(rules)) {
        const field = fields.find(item => item.id === id)
        if (!field || field.formula) continue
        const allowed: readonly string[] = field.unit === 'percent' ? percentRowAggregationOps : isNumericUnit(field.unit) ? numericRowAggregationOps : field.unit === 'datetime' ? datetimeRowAggregationOps : categoryRowAggregationOps
        if (!allowed.includes(op)) issue(`Aturan agregasi ${op} tidak sesuai untuk kolom ${field.label}.`)
      }
    }
    if (!dataset.join) continue
    const { left, right, columns } = dataset.join
    const leftSource = datasets.get(left.dataset), rightSource = datasets.get(right.dataset)
    const leftField = leftSource && activeFields(leftSource).find(field => field.id === left.field)
    const rightField = rightSource && activeFields(rightSource).find(field => field.id === right.field)
    const hasCycle = (start: string, target: string, seen = new Set<string>()): boolean => {
      if (start === target) return true
      if (seen.has(start)) return false
      seen.add(start)
      const ds = datasets.get(start)
      return Boolean(ds?.join && (hasCycle(ds.join.left.dataset, target, seen) || hasCycle(ds.join.right.dataset, target, seen)))
    }
    if (!leftSource || !rightSource || left.dataset === right.dataset || hasCycle(left.dataset, dataset.id) || hasCycle(right.dataset, dataset.id) || (!dataset.groupBy?.enabled && dataset.grain !== leftSource.grain) ||
      left.field !== joinIdentity && !leftField || right.field !== joinIdentity && !rightField) {
      issue(`Pilih dua sumber dan kolom kunci yang aktif untuk ${dataset.label}.`)
      continue
    }
    for (const field of fields) {
      if (field.formula || field.match || field.statusRules?.length) continue
      const column = columns[field.id]
      const source = column && (column.side === 'left' ? leftSource : rightSource)
      const input = source && activeFields(source).find(item => item.id === column.field)
      if (!input || !field.derived || input.unit !== field.unit || input.scale !== field.scale || field.public && !input.public) {
        issue(`Kolom ${field.label} di ${dataset.label} harus terhubung ke kolom sumber yang aktif dan sesuai satuan serta aksesnya.`)
      }
    }
  }
  for (const widget of definition.widgets) {
    if (widget.type === 'link') {
      if (!widget.url) issue(`Isi alamat tautan untuk ${widget.title}.`)
      continue
    }
    if (widget.type === 'schedule' || widget.type === 'text' || widget.type === 'day_counter') continue
    const dataset = widget.dataset && datasets.get(widget.dataset)
    if (!dataset) { issue(`Pilih dataset untuk ${widget.title}.`); continue }
    const fields = new Map(activeFields(dataset).map(field => [field.id, field]))
    const hasCardFormula = ['progress', 'kpi'].includes(widget.type) && (Boolean(widget.formula) || Boolean(widget.filter))
    const ids = [widget.field, widget.target, ...(widget.fields ?? [])].filter(Boolean) as string[]
    if (!hasCardFormula && (!ids.length || ids.some(id => !fields.get(id)?.public))) issue(`Pilih kolom publik yang tersedia untuk ${widget.title}.`)
    if (hasCardFormula && ids.some(id => !fields.get(id)?.public)) issue(`Pilih kolom publik yang tersedia untuk ${widget.title}.`)
    if (widget.filter && !fields.get(widget.filter.field)?.public) issue(`Pilih kolom publik untuk syarat hitung pada ${widget.title}.`)
    if (['progress', 'kpi', 'bars'].includes(widget.type) && !hasCardFormula && !widget.field) issue(`Pilih indikator utama untuk ${widget.title}.`)
    if (['table', 'donut'].includes(widget.type) && !widget.fields?.length) issue(`Pilih kolom untuk ${widget.title}.`)
    if (widget.type !== 'table' && ids.some(id => !isNumericUnit(fields.get(id)?.unit))) issue(`Pilih indikator numerik untuk ${widget.title}.`)
    if (widget.type === 'donut' && ids.some(id => fields.get(id)?.unit !== 'count')) issue(`Pilih kategori hitungan yang saling lepas untuk ${widget.title}.`)
    if (widget.type === 'bars' && ((widget.fields?.length ?? 0) > 3 || widget.fields?.some(id => fields.get(id)?.unit !== fields.get(widget.field ?? '')?.unit))) issue(`Pilih maksimal empat seri dengan satuan yang sama untuk ${widget.title}.`)
    if (widget.progressGroup) {
      const { field, target } = widget.progressGroup
      const progress = fields.get(field)
      const denominator = target ? fields.get(target) : undefined
      if (widget.type !== 'table' || dataset.grain !== 'person' || !progress?.public || (target
        ? !denominator?.public || field === target || progress.unit !== denominator.unit || !['number', 'count'].includes(progress.unit)
        : progress.unit !== 'percent')) issue(`Pilih kolom persentase atau pasangan aktual dan target yang sesuai untuk ${widget.title}.`)
    }
    for (const [id, rule] of Object.entries(widget.provinceFooter?.rules ?? {})) {
      const field = fields.get(id)
      if (!field?.public || (!isNumericUnit(field.unit) && !['none', 'mode', 'count', 'reportedValue'].includes(rule.op))) issue(`Aturan ringkasan ${id} tidak sesuai dengan tipe kolom.`)
      if (rule.op === 'formula' && !field?.formula) issue(`Kolom ${id} memerlukan rumus untuk ringkasan provinsi.`)
      const operands = [rule.numerator, rule.denominator].filter(Boolean) as string[]
      if (['ratioOfSums', 'weightedMean', 'difference'].includes(rule.op) && operands.length !== 2) issue(`Pilih dua kolom ringkasan untuk ${id}.`)
      if (operands.some(operand => !fields.get(operand)?.public || !isNumericUnit(fields.get(operand)?.unit))) issue(`Pilih komponen numerik publik untuk ringkasan ${id}.`)
    }
  }
})

export type Definition = z.infer<typeof definitionSchema>
export type SummaryReportConfig = z.infer<typeof summaryReportSchema>
export type Dataset = z.infer<typeof datasetSchema>
export type Field = z.infer<typeof fieldSchema>
export type DatasetJoin = z.infer<typeof joinSchema>
export type DatasetGroupBy = z.infer<typeof groupBySchema>
export type RowAggregationOp = z.infer<typeof rowAggregationOpSchema>
export type Widget = z.infer<typeof widgetSchema>
export type CardAggregation = z.infer<typeof cardAggregationSchema>
export type CardFilter = z.infer<typeof cardFilterSchema>
export type CardFilterOp = z.infer<typeof cardFilterOpSchema>
export type StatusRule = z.infer<typeof statusRuleSchema>
export type Rule = z.infer<typeof ruleSchema>
export type Visibility = z.infer<typeof visibilitySchema>
export type Value = number | string | null
export type Values = Record<string, Value>
export type AreaLevel = 'district' | 'subdistrict' | 'village' | 'sls'
export type DataRow = { code: string; name: string; values: Values; source?: string; level?: AreaLevel; parent?: string; village?: { name: string; subdistrict: string } }
export type DatasetData = { rows: DataRow[]; reported?: Values; detail?: DataRow[] }
export type SnapshotData = Record<string, DatasetData>
export type Condition = { date: string; time: string }
export type AssignmentDetailRow = {
  id: string; name: string | null; subSls: string; subSlsName: string | null;
  status: string; prelist: string | null; existence: string | null;
}
export type AssignmentDetails = Condition & { revision: number; rows: AssignmentDetailRow[] }
export type ExportFormat = 'png' | 'pdf'
export type CollectionReport = { date: string; time: string | null; rows: { code: string; name: string; backup: boolean | null; split: boolean | null; received: string | null }[] }
export type Notice = { code: string; message: string; location?: string }
export type UploadRepair = { column: string; location: string; value: string }
export type UploadMapping = { sheet?: string; headerRow?: number; jsonPath?: string; stopRow?: number; region?: string; identityColumns?: [string, string]; columns?: Record<string, string>;
  repair?: { fileHash: string; cells: UploadRepair[] } }
export const templateIds = ['pes', 'susenas', 'assignment', 'custom', 'records'] as const
export type TemplateId = typeof templateIds[number]
export type ReleaseSummary = Condition & { id: string; version: number; createdAt: string }
export type TrendPoint = { date: string; time: string; datasets: Record<string, Record<string, number>> }
export type Report = {
  id: string; slug: string; definition: Definition; template: TemplateId; demo: boolean; condition: Condition;
  data: SnapshotData; baseline: SnapshotData | null; baselineCondition?: Condition | null; baselineReason: string | null; history: ReleaseSummary[];
  trendHistory?: TrendPoint[];
  collection?: CollectionReport[];
  currentRelease: string; activityStatus: 'active' | 'closed'; closedAt: string | null;
  dormant?: boolean; dormantReason?: string | null;
}
