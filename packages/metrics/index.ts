import { activeFields, joinIdentity, type CardAggregation, type CardFilter, type DataRow, type Dataset, type DatasetData, type Field, type RowAggregationOp, type Rule, type Value, type Values, type Widget } from '../contracts/index'
import { isNumericUnit } from '../contracts/fields'
import { compileFormulas, computeStat, evaluate, evaluateCardFormula } from './formula'
export { evaluateCardFormula, interpolateTemplate } from './formula'

const number = (value: Value | undefined): value is number => typeof value === 'number' && Number.isFinite(value)
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
export const progressBands = { complete: '100% atau lebih', medium: '50% hingga <100%', low: '>0% hingga <50%', zero: '0%', unknown: 'Belum ada angka' } as const
export type ProgressBand = keyof typeof progressBands
export function progressRate(values: Values, group: NonNullable<Widget['progressGroup']>): number | null {
  const actual = values[group.field]
  const target = group.target ? values[group.target] : 1
  if (!number(actual) || !number(target) || target <= 0 || actual < 0) return null
  const rate = actual / target
  return Number.isFinite(rate) ? rate : null
}
export function progressBand(values: Values, group: NonNullable<Widget['progressGroup']>): ProgressBand {
  const rate = progressRate(values, group)
  if (rate === null) return 'unknown'
  return rate >= 1 ? 'complete' : rate >= .5 ? 'medium' : rate > 0 ? 'low' : 'zero'
}
export function defaultRowAggregationOp(field: Field): RowAggregationOp {
  if (field.unit === 'category') return 'list'
  if (field.unit === 'datetime') return 'max'
  if (field.unit === 'percent') return 'mean'
  return 'sum'
}

function aggregateRowValues(field: Field, rawValues: (Value | undefined)[], op: RowAggregationOp): Value {
  const valid = rawValues.filter((value): value is string | number => value !== null && value !== undefined && value !== '')
  if (!valid.length) return op === 'count' || op === 'countDistinct' ? 0 : null
  if (op === 'count') return valid.length
  if (op === 'first') return valid[0]
  if (op === 'last') return valid[valid.length - 1]
  if (op === 'countDistinct') {
    return new Set(valid.map(value => String(value).trim().toLowerCase())).size
  }
  if (op === 'list') {
    const seen = new Set<string>()
    const unique: string[] = []
    for (const item of valid) {
      const text = String(item).trim()
      const key = text.toLowerCase()
      if (!text || seen.has(key)) continue
      seen.add(key)
      unique.push(text)
    }
    return unique.length ? unique.join(', ') : null
  }
  if (op === 'mode') {
    const counts = new Map<string, { label: Value; count: number }>()
    for (const item of valid) {
      const key = String(item).trim().toLowerCase()
      const current = counts.get(key)
      if (current) current.count++
      else counts.set(key, { label: item, count: 1 })
    }
    let best: { label: Value; count: number } | undefined
    for (const entry of counts.values()) {
      if (!best || entry.count > best.count) best = entry
    }
    return best ? best.label : null
  }
  if (field.unit === 'datetime') {
    const sorted = valid.map(String).sort()
    return op === 'min' ? sorted[0] : sorted[sorted.length - 1]
  }
  const numbers = valid.filter(number)
  if (!numbers.length) return null
  if (isNumericUnit(field.unit) && (op === 'sum' || op === 'mean' || op === 'median' || op === 'min' || op === 'max' || op === 'variance' || op === 'stdev')) {
    return computeStat(op, numbers, valid.length)
  }
  return computeStat('sum', numbers, valid.length)
}

export function groupDatasetRows(dataset: Dataset, rows: DataRow[]): DataRow[] {
  const groupBy = dataset.groupBy
  if (!groupBy?.enabled) return rows
  const fields = activeFields(dataset).filter(field => !field.formula)
  const fieldsById = new Map(fields.map(field => [field.id, field]))
  const groups = new Map<string, { code: string; name: string; rows: DataRow[]; source?: string; level?: DataRow['level']; parent?: string; village?: DataRow['village'] }>()
  for (const row of rows) {
    let code: string
    let name: string
    if (groupBy.key === joinIdentity) {
      code = row.code
      name = row.name
    } else {
      const raw = row.values[groupBy.key]
      name = raw == null || String(raw).trim() === '' ? '(Tanpa nilai)' : String(raw).trim()
      code = name.toLowerCase().replace(/\s+/g, ' ')
    }
    const existing = groups.get(code)
    if (existing) existing.rows.push(row)
    else groups.set(code, { code, name, rows: [row], source: row.source, ...(groupBy.key === joinIdentity ? { level: row.level, parent: row.parent, village: row.village } : {}) })
  }
  const result: DataRow[] = []
  for (const group of groups.values()) {
    const values: Values = {}
    for (const field of fields) {
      if (groupBy.key !== joinIdentity && field.id === groupBy.key) {
        values[field.id] = group.name
        continue
      }
      if (field.match) {
        const target = fieldsById.get(field.match.field)
        const flags = group.rows.map(item => target && matchesFilter(item.values[target.id], target, field.match!) ? 1 : 0)
        values[field.id] = aggregateRowValues(field, flags, groupBy.rules[field.id] ?? 'sum')
        continue
      }
      const op = groupBy.rules[field.id] ?? defaultRowAggregationOp(field)
      values[field.id] = aggregateRowValues(field, group.rows.map(item => item.values[field.id]), op)
    }
    result.push({
      code: group.code,
      name: group.name,
      values,
      source: group.source,
      ...(group.level ? { level: group.level } : {}),
      ...(group.parent ? { parent: group.parent } : {}),
      ...(group.village ? { village: group.village } : {}),
    })
  }
  return result
}

function matchesFilter(val: Value | undefined, field: Field, filter: CardFilter): boolean {
  if (val === null || val === undefined || val === '') return false
  const rawNum = typeof filter.value === 'number' ? filter.value : Number(String(filter.value).replace(/\s*%$/, '').replace(',', '.'))
  const threshold = field.unit === 'percent' && Number.isFinite(rawNum) && Math.abs(rawNum) > 1 ? rawNum / 100 : rawNum
  if (isNumericUnit(field.unit) && typeof val === 'number' && Number.isFinite(threshold)) {
    return filter.op === 'gte' ? val >= threshold - 1e-9
      : filter.op === 'gt' ? val > threshold + 1e-9
      : filter.op === 'lte' ? val <= threshold + 1e-9
      : filter.op === 'lt' ? val < threshold - 1e-9
      : filter.op === 'eq' ? Math.abs(val - threshold) <= 1e-9
      : Math.abs(val - threshold) > 1e-9
  }
  const needle = String(filter.value).trim().toLowerCase()
  const text = String(val).trim().toLowerCase()
  return filter.op === 'neq' ? text !== needle : text === needle
}

export function applyFormulas(dataset: Dataset, data: DatasetData): DatasetData {
  const formulas = compileFormulas(dataset)
  const fieldsById = new Map(activeFields(dataset).map(field => [field.id, field]))
  const matchFields = activeFields(dataset).filter(field => field.match && !field.formula && !field.derived)
  const statusFields = activeFields(dataset).filter(field => field.statusRules?.length && !field.formula && !field.derived)
  const statusFieldIds = new Set(statusFields.map(field => field.id))
  const preStatusMatches = matchFields.filter(field => !statusFieldIds.has(field.match!.field))
  const postStatusMatches = matchFields.filter(field => statusFieldIds.has(field.match!.field))
  const mapRow = (row: DataRow): DataRow => {
    const values = { ...row.values }
    if (!dataset.groupBy?.enabled) {
      for (const field of preStatusMatches) {
        const target = fieldsById.get(field.match!.field)
        values[field.id] = target && matchesFilter(values[target.id], target, field.match!) ? 1 : 0
      }
    }
    for (const [id, formula] of formulas) values[id] = evaluate(formula, values).value
    if (!dataset.groupBy?.enabled) {
      for (const field of statusFields) {
        let label: string | null = field.statusDefault?.trim() || null
        for (const rule of field.statusRules ?? []) {
          const target = fieldsById.get(rule.field)
          if (target && matchesFilter(values[target.id], target, rule)) { label = rule.label; break }
        }
        values[field.id] = label
      }
      if (postStatusMatches.length) {
        for (const field of postStatusMatches) {
          const target = fieldsById.get(field.match!.field)
          values[field.id] = target && matchesFilter(values[target.id], target, field.match!) ? 1 : 0
        }
        for (const [id, formula] of formulas) values[id] = evaluate(formula, values).value
      }
    }
    return { ...row, values }
  }
  return {
    ...data,
    rows: data.rows.map(mapRow),
    ...(data.detail?.length ? { detail: data.detail.map(mapRow) } : {}),
  }
}

export function aggregate(data: DatasetData, field: string, rule: Rule = { op: 'sum' }, dataset?: Dataset): { value: Value; coverage: number; reason?: string } {
  const valid = data.rows.map(row => row.values[field]).filter(value => value !== null && value !== undefined)
  const numbers = valid.filter(number)
  const result = (value: Value, coverage = valid.length, reason?: string) => ({ value, coverage, reason })
  if (rule.op === 'none') return result(null, 0, 'Tidak diringkas')
  if (rule.op === 'reportedValue') return result(data.reported?.[field] ?? null, 0, data.reported?.[field] == null ? 'Rekap resmi belum tersedia' : 'Rekap resmi dari sumber')
  if (rule.op === 'formula' && dataset) {
    const formulas = compileFormulas(dataset)
    const values: Values = Object.fromEntries(dataset.fields.filter(item => !item.formula).map(item => [item.id, aggregate(data, item.id).value]))
    for (const [id, formula] of formulas) {
      const calculated = evaluate(formula, values)
      if (id === field) return result(calculated.value, valid.length, calculated.reason ?? 'Rumus dari angka provinsi')
      values[id] = calculated.value
    }
  }
  if (rule.op === 'count') return result(valid.length)
  if (rule.op === 'mode') {
    const counts = new Map<Value, number>()
    for (const value of valid) counts.set(value, (counts.get(value) ?? 0) + 1)
    if (!counts.size) return result(null, 0, 'Data belum tersedia')
    const max = Math.max(...counts.values())
    const candidates = [...counts].filter(([, count]) => count === max).map(([value]) => value)
    return candidates.length === 1 ? result(candidates[0]) : result(null, valid.length, `Tidak ada modus tunggal (${candidates.join(', ')})`)
  }
  if (rule.numerator && rule.denominator && ['ratioOfSums', 'weightedMean', 'difference'].includes(rule.op)) {
    const left = rule.numerator
    const right = rule.denominator
    const pairs = data.rows.map(row => [row.values[left], row.values[right]]).filter((pair): pair is [number, number] => number(pair[0]) && number(pair[1]))
    if (rule.op === 'difference') return pairs.length ? result(sum(pairs.map(([a, b]) => a - b)), pairs.length) : result(null, 0, 'Data belum tersedia')
    const denominator = sum(pairs.map(([, value]) => value))
    if (denominator === 0) return result(null, pairs.length, 'Target belum tersedia')
    return result(sum(pairs.map(([a, b]) => rule.op === 'weightedMean' ? a * b : a)) / denominator, pairs.length)
  }
  if (!numbers.length) return result(null, 0, 'Data belum tersedia')
  if (rule.op === 'median' || rule.op === 'min' || rule.op === 'max' || rule.op === 'variance' || rule.op === 'stdev') {
    return result(computeStat(rule.op, numbers, valid.length))
  }
  const total = sum(numbers)
  return result(rule.op === 'mean' ? total / numbers.length : total)
}

export function indicator(data: DatasetData, dataset: Dataset, field: string, target?: string, aggregation?: CardAggregation) {
  const unit = dataset.fields.find(item => item.id === field)?.unit
  if (target) {
    const ratio = aggregate(data, field, { op: 'ratioOfSums', numerator: field, denominator: target })
    return { ...ratio, actual: aggregate(data, field).value, target: aggregate(data, target).value, percent: true }
  }
  const op = aggregation && aggregation !== 'auto' ? aggregation : unit === 'percent' ? (dataset.grain === 'person' ? 'mean' : 'reportedValue') : 'sum'
  const metric = aggregate(data, field, { op })
  const isPercent = unit === 'percent' && op !== 'count' && op !== 'variance'
  return { ...metric, actual: null, target: null, percent: isPercent }
}

export function evaluateCardFilter(data: DatasetData, dataset: Dataset, filter: CardFilter, asPercent = false): { value: number | null; actual: number; target: number; coverage: number; percent: boolean; reason?: string } {
  const field = dataset.fields.find(item => item.id === filter.field)
  const total = data.rows.length
  if (!field) return { value: null, actual: 0, target: total, coverage: 0, percent: asPercent, reason: 'Kolom syarat tidak ditemukan.' }
  let matched = 0
  const rawNum = typeof filter.value === 'number' ? filter.value : Number(String(filter.value).replace(/\s*%$/, '').replace(',', '.'))
  const threshold = field.unit === 'percent' && Number.isFinite(rawNum) && Math.abs(rawNum) > 1 ? rawNum / 100 : rawNum
  const needle = String(filter.value).trim().toLowerCase()
  for (const row of data.rows) {
    const val = row.values[filter.field]
    if (val === null || val === undefined || val === '') continue
    if (isNumericUnit(field.unit) && typeof val === 'number' && Number.isFinite(threshold)) {
      const ok = filter.op === 'gte' ? val >= threshold - 1e-9
        : filter.op === 'gt' ? val > threshold + 1e-9
        : filter.op === 'lte' ? val <= threshold + 1e-9
        : filter.op === 'lt' ? val < threshold - 1e-9
        : filter.op === 'eq' ? Math.abs(val - threshold) <= 1e-9
        : Math.abs(val - threshold) > 1e-9
      if (ok) matched++
    } else {
      const text = String(val).trim().toLowerCase()
      const ok = filter.op === 'neq' ? text !== needle : text === needle
      if (ok) matched++
    }
  }
  const value = asPercent ? (total > 0 ? matched / total : null) : matched
  return { value, actual: matched, target: total, coverage: total, percent: asPercent }
}

export function delta(current: DatasetData, previous: DatasetData | undefined, dataset: Dataset, field: string, target?: string, aggregation?: CardAggregation, cardFormula?: string, cardFilter?: CardFilter, asPercent = false) {
  if (!previous) return { value: null, reason: 'Kondisi H−1 belum tersedia.' }
  if (cardFilter) {
    const now = evaluateCardFilter(current, dataset, cardFilter, asPercent).value
    const before = evaluateCardFilter(previous, dataset, cardFilter, asPercent).value
    return number(now) && number(before) ? { value: now - before, reason: null } : { value: null, reason: 'Angka pembanding belum tersedia.' }
  }
  if (cardFormula) {
    const now = evaluateCardFormula(cardFormula, dataset, current).value
    const before = evaluateCardFormula(cardFormula, dataset, previous).value
    return number(now) && number(before) ? { value: now - before, reason: null } : { value: null, reason: 'Angka pembanding belum tersedia.' }
  }
  const covered = (data: DatasetData) => new Set(data.rows.filter(row => number(row.values[field]) && (!target || number(row.values[target]))).map(row => row.code))
  const a = covered(current), b = covered(previous)
  if (a.size !== b.size || [...a].some(code => !b.has(code))) return { value: null, reason: 'Cakupan wilayah berubah.' }
  const now = indicator(current, dataset, field, target, aggregation).value
  const before = indicator(previous, dataset, field, target, aggregation).value
  return number(now) && number(before) ? { value: now - before, reason: null } : { value: null, reason: 'Angka pembanding belum tersedia.' }
}

export function previousDay(date: string) {
  return new Date(Date.parse(date + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10)
}

export function targetRatio(date: string, deadline: string, start: string, offset: number) {
  const day = (value: string) => (Date.parse(value + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86_400_000 + 1
  return day(deadline) > 0 ? (day(date) - offset) / day(deadline) : null
}

export function weightedTarget(rows: { target: number; deadline: string }[], date: string, start: string, offset: number) {
  let total = 0, weighted = 0
  for (const row of rows) {
    const ratio = targetRatio(date, row.deadline, start, offset)
    if (ratio === null) continue
    total += row.target
    weighted += row.target * ratio
  }
  return total ? weighted / total : null
}

const collator = new Intl.Collator('id-ID')
export function sortRows(rows: DataRow[], field: string, reverse: boolean) {
  const value = (row: DataRow) => field === 'name' ? row.name : field === 'code' ? row.code : row.values[field]
  return [...rows].sort((left, right) => {
    const a = value(left), b = value(right)
    if (a == null) return b == null ? collator.compare(left.code, right.code) : 1
    if (b == null) return -1
    const result = number(a) && number(b) ? a - b : collator.compare(String(a), String(b))
    return (reverse ? -result : result) || collator.compare(left.code, right.code)
  })
}
