import { createHmac } from 'node:crypto'
import * as xlsx from 'xlsx'
import {
  maskIdentity, unassignedUnit, type AllocationMapping, type AllocationReview, type AllocationReviewRow, type AllocationRole,
  type RecordEntity, type RecordField, type RecordPartition, type RecordSchema, type RecordUnit, type RecordValue, type StoredRecord,
} from '../contracts/records'

export function hashIdentityDigits(digits: string): string {
  const pepper = process.env.IDENTITY_HASH_PEPPER || 'pansus-bps-1300-identity-v1'
  return createHmac('sha256', pepper).update(digits).digest('hex')
}
import type { InputFile } from './index'

export class RecordsError extends Error {}
type Sheet = { name: string; headers: string[]; rows: RecordValue[][] }

function readSheets(file: InputFile): Sheet[] {
  let book: xlsx.WorkBook
  try { book = xlsx.read(file.bytes, { type: 'array', cellDates: false, dense: true }) }
  catch { throw new RecordsError('Berkas tidak dapat dibaca. Gunakan XLSX, XLS, atau CSV.') }
  return book.SheetNames.map(name => {
    const raw = xlsx.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, defval: null, raw: true, blankrows: false })
    const headerIndex = raw.findIndex(row => row.filter(cell => cell !== null && String(cell).trim() !== '').length >= 2)
    if (headerIndex < 0) return { name, headers: [], rows: [] }
    const headers = raw[headerIndex].map((cell, index) => String(cell ?? '').trim() || `Kolom ${index + 1}`)
    const rows = raw.slice(headerIndex + 1).map(row => headers.map((_, index) => clean(row[index])))
      .filter(row => row.some(cell => cell !== null))
    return { name, headers, rows }
  })
}
function clean(value: unknown): RecordValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = String(value).trim()
  return text === '' ? null : text
}
const words = (text: string) => text.toLowerCase().replace(/[_-]+/g, ' ')
const asText = (value: RecordValue) => value === null ? '' : typeof value === 'number' && Number.isInteger(value) ? value.toFixed(0) : String(value)
const listValues = (value: RecordValue) => asText(value).split(/[,;|]/).map(item => item.trim()).filter(Boolean)
const isUnitCode = (value: string) => /^\d{16}$/.test(value)
const slug = (text: string) => text.toLowerCase().replace(/^(master|data|tabel)[_ -]*/i, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'e$1').slice(0, 40) || 'entitas'
const titleCase = (text: string) => text.replace(/[_-]+/g, ' ').replace(/^(master|data|tabel)\s+/i, '').replace(/\b\w/g, char => char.toUpperCase())

const identityHeader = (header: string) => /nik|no_?kk|\bkk\b|nkk|nib|sbr|npwp/i.test(header.replace(/[_-]+/g, ' ')) || /nik|no_kk|sbr_nib/i.test(header)
const identityValue = (value: RecordValue) => listValues(value).every(part => /^\d{8,}$/.test(part.replace(/[\s/.-]/g, '')) || /^0+(?:\/0+)*$|^9{3,}$/.test(part))
function guessType(header: string, values: RecordValue[]): RecordField['type'] {
  const name = words(header)
  const filled = values.filter(value => value !== null)
  if (!filled.length) return 'hidden'
  if (identityHeader(header) && filled.filter(identityValue).length >= filled.length * .6) return 'masked'
  if (filled.length > 1 && new Set(filled.map(value => asText(value).toLowerCase())).size === 1) return 'hidden'
  const codeLike = /\b(kode|id|idsls|sls|subsls|sub sls|kelurahan|desa kode)\b/.test(name) || /_id$|_ids$/.test(header)
  if (!codeLike && filled.every(value => typeof value === 'number' || /^-?\d+(?:[.,]\d+)?$/.test(String(value)))) return 'number'
  const distinct = new Set(filled.map(value => asText(value).toLowerCase()))
  if (/koordinat|alamat|latitude|longitude/.test(name)) return 'text'
  if (!/\bnama\b/.test(name) && distinct.size <= 15 && distinct.size < Math.max(3, filled.length * .6) && filled.every(value => asText(value).length <= 60)) return 'category'
  return 'text'
}

/** Proposes entities, keys, links, title columns, and field types from a linked workbook. */
export function inspectRecordsWorkbook(file: InputFile) {
  const sheets = readSheets(file)
  if (!sheets.some(sheet => sheet.rows.length)) throw new RecordsError('Workbook tidak memiliki baris data.')
  const candidates = sheets.flatMap(sheet => {
    if (!sheet.rows.length || /relasi|flat|view|ringkasan|summary|rekap/i.test(sheet.name)) return []
    const keyIndex = sheet.headers.findIndex((header, index) => /(^|_)id$/i.test(header.trim()) &&
      new Set(sheet.rows.map(row => asText(row[index]))).size === sheet.rows.length && sheet.rows.every(row => row[index] !== null))
    return keyIndex < 0 ? [] : [{ sheet, keyIndex, key: sheet.headers[keyIndex] }]
  })
  if (!candidates.length) throw new RecordsError('Tidak ditemukan lembar dengan kolom kunci unik (misalnya usaha_id). Pastikan setiap lembar entitas memiliki kolom ID unik.')
  const usedIds = new Set<string>()
  const entities: RecordEntity[] = candidates.map(({ sheet, key }) => {
    let id = slug(key.replace(/_?id$/i, '') || sheet.name)
    while (usedIds.has(id)) id = (id + '_x').slice(0, 40)
    usedIds.add(id)
    return { id, label: titleCase(key.replace(/_?id$/i, '') || sheet.name), sheet: sheet.name, key, title: [key], fields: [], links: [] }
  })
  const keyColumns = new Map(entities.map(entity => [entity.key.toLowerCase(), entity.id]))
  for (const [index, entity] of entities.entries()) {
    const { sheet } = candidates[index]
    const values = (column: number) => sheet.rows.map(row => row[column])
    const unitByName = sheet.headers.findIndex(header => /^(idsls|id_sls|id sls|kode_?sub_?sls|kode sub sls|subsls_id)$/i.test(header.trim()))
    const unitColumn = unitByName >= 0 ? unitByName : sheet.headers.findIndex((header, column) => !identityHeader(header) && header !== entity.key &&
      values(column).some(value => value !== null) && values(column).filter(value => value !== null).every(value => isUnitCode(asText(value))))
    for (const [column, header] of sheet.headers.entries()) {
      if (header === entity.key) continue
      const base = header.toLowerCase().replace(/s$/, '')
      const target = keyColumns.get(base)
      if (target && target !== entity.id) { entity.links.push({ entity: target, column: header }); continue }
      if (column === unitColumn) {
        entity.unit = header
        entity.fields.push({ column: header, label: 'Kode Sub-SLS', type: 'hidden', list: false, summary: false })
        continue
      }
      const type = guessType(header, values(column))
      entity.fields.push({ column: header, label: header.replace(/_/g, ' ').replace(/^\w/, char => char.toUpperCase()), type, list: false, summary: type === 'category' && /status/i.test(header) })
    }
    const label = entity.label.toLowerCase()
    const named = entity.fields.filter(field => /nama/i.test(field.column) && field.type !== 'masked')
    const score = (field: RecordField) => (field.column.toLowerCase().includes(label) ? 3 : 0) + (/anggota|pemilik|individu/i.test(field.column) && !named.some(item => item.column.toLowerCase().includes(label)) ? 2 : 0) - (/kepala/i.test(field.column) && !/keluarga/.test(label) ? 1 : 0)
    const title = named.toSorted((a, b) => score(b) - score(a)).slice(0, 2).map(field => field.column)
    if (title.length) entity.title = title
    const geography = /^(provinsi|kabupaten|kab|kota|kecamatan|desa|kelurahan|sls|subsls|kode.*|.*_?kode.*|kode_kelurahan)$/i
    const listable = entity.fields.filter(field => field.type === 'category' && !entity.title.includes(field.column) && !geography.test(field.column.trim()))
    for (const field of [...listable.filter(field => /status/i.test(field.column)), ...listable.filter(field => !/status/i.test(field.column))].slice(0, 3)) field.list = true
  }
  // The entity linking out to the most others is the natural starting point.
  const root = entities.map((entity, order) => ({ entity, order })).toSorted((a, b) => b.entity.links.length - a.entity.links.length || a.order - b.order)[0].entity.id
  const schema: RecordSchema = { root, unitLabel: 'Sub-SLS', entities }
  return {
    schema,
    sheets: sheets.map(sheet => ({
      name: sheet.name, rows: sheet.rows.length,
      columns: sheet.headers.map((header, index) => ({ header, samples: [...new Set(sheet.rows.map(row => asText(row[index])).filter(Boolean))].slice(0, 4) })),
    })),
  }
}

export function buildRecords(file: InputFile, schema: RecordSchema) {
  const sheets = new Map(readSheets(file).map(sheet => [sheet.name, sheet]))
  const tables = new Map<string, Map<string, StoredRecord>>()
  const unitInfo = new Map<string, { subdistrict: string; village: string; name: string }>()
  const ordered = [...schema.entities].sort((a, b) => Number(b.id === schema.root) - Number(a.id === schema.root))
  for (const entity of ordered) {
    const sheet = sheets.get(entity.sheet) ?? (() => { throw new RecordsError(`Lembar ${entity.sheet} tidak ditemukan pada workbook.`) })()
    const index = (column: string) => {
      const found = sheet.headers.indexOf(column)
      if (found < 0) throw new RecordsError(`Kolom ${column} tidak ditemukan pada lembar ${entity.sheet}.`)
      return found
    }
    const keep = [...new Set([entity.key, ...entity.title, ...entity.fields.filter(field => field.type !== 'hidden').map(field => field.column), ...entity.links.map(link => link.column)])]
    const columns = keep.map(column => [column, index(column)] as const)
    const key = index(entity.key), unit = entity.unit ? index(entity.unit) : -1
    const numeric = new Set(entity.fields.filter(field => field.type === 'number').map(field => field.column))
    const maskedCols = new Set(entity.fields.filter(field => field.type === 'masked').map(field => field.column))
    const rows = new Map<string, StoredRecord>()
    const geo = (pattern: RegExp) => sheet.headers.findIndex(header => pattern.test(header.trim()))
    const [subdistrictAt, villageAt, slsAt, subAt] = [geo(/^kecamatan$/i), geo(/^(desa|kelurahan|desa\/kelurahan|nagari)$/i), geo(/^(sls|nama[ _]sls)$/i), geo(/^sub[ _]?sls$/i)]
    for (const row of sheet.rows) {
      const id = asText(row[key])
      if (!id) continue
      const code = unit >= 0 ? asText(row[unit]) : ''
      if (isUnitCode(code) && !unitInfo.has(code)) {
        const at = (index: number) => index >= 0 ? asText(row[index]) : ''
        unitInfo.set(code, { subdistrict: at(subdistrictAt), village: at(villageAt), name: at(slsAt) + (at(subAt) ? ` · ${at(subAt)}` : '') })
      }
      const identityHashes = new Set<string>()
      const values = Object.fromEntries(columns.map(([column, position]) => {
        const value = row[position]
        if (value === null) return [column, null]
        if (maskedCols.has(column)) {
          const rawStr = typeof value === 'number' ? asText(value) : String(value)
          for (const part of rawStr.split(/\s*[,;|]\s*/)) {
            const digits = part.replace(/\D/g, '')
            if (digits.length >= 8 && !/^(\d)\1+$/.test(digits) && !/^0+$/.test(digits)) {
              identityHashes.add(hashIdentityDigits(digits))
            }
          }
          // Jangan pernah simpan NIK/No KK mentah di database: simpan bentuk tersamar + hash SHA-256 terpisah di `h`.
          return [column, maskIdentity(rawStr)]
        }
        return [column, numeric.has(column) && typeof value !== 'number' ? Number(String(value).replace(',', '.')) : typeof value === 'number' && !numeric.has(column) ? asText(value) : value]
      }))
      rows.set(id, {
        k: id, u: isUnitCode(code) ? code : unassignedUnit, own: true,
        v: values,
        ...(identityHashes.size ? { h: [...identityHashes] } : {}),
      })
    }
    tables.set(entity.id, rows)
  }
  const entityById = new Map(schema.entities.map(entity => [entity.id, entity]))
  const linked = (entityId: string, record: StoredRecord) => (entityById.get(entityId)?.links ?? []).flatMap(link =>
    listValues(record.v[link.column] ?? null).flatMap(id => {
      const target = tables.get(link.entity)?.get(id)
      return target ? [{ entity: link.entity, record: target }] : []
    }))
  const partitions = new Map<string, RecordPartition>()
  const add = (unit: string, entity: string, record: StoredRecord, own: boolean, seen: Set<string>) => {
    const id = `${entity}:${record.k}`
    if (seen.has(id)) return
    seen.add(id)
    const partition = partitions.get(unit) ?? {}
    partitions.set(unit, partition)
    ;(partition[entity] ??= []).push({ ...record, own })
  }
  // Each Sub-SLS holds its own rows plus copies of rows they link to (two steps), so one partition answers a whole card.
  const seenByUnit = new Map<string, Set<string>>()
  for (const [entity, rows] of tables) for (const record of rows.values()) {
    const seen = seenByUnit.get(record.u) ?? new Set<string>()
    seenByUnit.set(record.u, seen)
    add(record.u, entity, record, true, seen)
  }
  for (const [unit, partition] of partitions) {
    const seen = seenByUnit.get(unit)!
    for (const [entity, rows] of Object.entries(partition)) for (const record of rows.filter(item => item.own)) {
      for (const first of linked(entity, record)) {
        if (!seen.has(`${first.entity}:${first.record.k}`)) add(unit, first.entity, first.record, false, seen)
        for (const second of linked(first.entity, first.record)) if (!seen.has(`${second.entity}:${second.record.k}`)) add(unit, second.entity, second.record, false, seen)
      }
    }
  }
  const units: RecordUnit[] = [...partitions.keys()].sort().map(code => {
    const partition = partitions.get(code)!
    const info = unitInfo.get(code)
    return {
      code, name: code === unassignedUnit ? 'Tanpa kode wilayah' : info?.name || code, village: info?.village ?? '', subdistrict: info?.subdistrict ?? '',
      counts: Object.fromEntries(schema.entities.map(item => [item.id, (partition[item.id] ?? []).filter(row => row.own).length])),
    }
  })
  const totals = Object.fromEntries(schema.entities.map(entity => [entity.id, tables.get(entity.id)?.size ?? 0]))
  return { partitions, units, totals }
}

const normalize = (text: string) => text.toUpperCase().normalize('NFKD').replace(/[^A-Z0-9]/g, '')
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function guessAllocation(headers: string[]): AllocationMapping['columns'] {
  const find = (test: (name: string) => boolean, skip: number[] = []) => {
    const index = headers.findIndex((header, position) => !skip.includes(position) && test(words(header)))
    return index < 0 ? undefined : index
  }
  const columns: AllocationMapping['columns'] = {}
  columns.email = find(name => /e-?mail|surel/.test(name))
  columns.unit = find(name => /idsls|id sls|kode sub ?sls|subsls lengkap/.test(name))
  columns.subdistrict = find(name => /^kec|kecamatan/.test(name) && !/kode/.test(name)) ?? find(name => /kode kec/.test(name))
  columns.village = find(name => /kode (desa|kel|nagari)/.test(name))
  columns.sls = find(name => /kode (sub ?)?sls/.test(name), columns.unit === undefined ? [] : [columns.unit])
  const nameCandidates = headers.map((header, index) => ({ header: words(header), index })).filter(item => /petugas|mitra|nama pcl|pencacah|ppl|pml|nama/.test(item.header) && !/sls|desa|kec|jorong|kel/.test(item.header))
  // A sheet often names several people per row; the one just before the email column usually owns that email.
  const nearEmail = columns.email === undefined ? undefined : nameCandidates.filter(item => item.index < columns.email!).at(-1)
  columns.name = (nameCandidates.find(item => /petugas|mitra/.test(item.header)) ?? nearEmail ?? nameCandidates[0])?.index
  for (const key of Object.keys(columns) as AllocationRole[]) if (columns[key] === undefined) delete columns[key]
  return columns
}

export function reviewAllocation(file: InputFile, mapping: Partial<AllocationMapping>, units: RecordUnit[], accounts: Map<string, { role: string }>, villages: Record<string, string[]>, regions: string[] = []): AllocationReview {
  const book = (() => {
    try { return xlsx.read(file.bytes, { type: 'array', dense: true }) }
    catch { throw new RecordsError('Berkas alokasi tidak dapat dibaca. Gunakan XLSX, XLS, atau CSV.') }
  })()
  const sheetName = mapping.sheet && book.SheetNames.includes(mapping.sheet) ? mapping.sheet : book.SheetNames[0]
  const raw = xlsx.utils.sheet_to_json<unknown[]>(book.Sheets[sheetName], { header: 1, defval: null, raw: false, blankrows: false })
  const headerRow = mapping.headerRow ?? Math.max(1, raw.findIndex(row => row.filter(cell => cell !== null && String(cell).trim()).length >= 3) + 1)
  const headers = (raw[headerRow - 1] ?? []).map((cell, index) => String(cell ?? '').trim() || `Kolom ${index + 1}`)
  // Some sheets leave trailing columns (like email) without a header.
  const width = Math.max(headers.length, ...raw.slice(headerRow).map(row => row.length))
  for (let index = headers.length; index < width; index++) headers.push(`Kolom ${index + 1}`)
  const body = raw.slice(headerRow).map(row => headers.map((_, index) => String(row[index] ?? '').trim()))
  if (!mapping.columns?.email) {
    const emailColumn = headers.findIndex((_, index) => body.filter(row => emailPattern.test(row[index])).length >= Math.max(1, body.length * .5))
    if (emailColumn >= 0 && !headers[emailColumn].match(/mail/i)) headers[emailColumn] = `${headers[emailColumn]} (berisi email)`
  }
  const columns = { ...guessAllocation(headers), ...(mapping.columns ?? {}) }
  const byCode = new Map(units.map(unit => [unit.code, unit]))
  const subdistrictName = (code: string) => normalize(villages[code.slice(0, 10)]?.[1] ?? '')
  // Sub-SLS not yet in the data can still be allocated by building the code from the BPS village reference.
  const kabupaten = [...new Set([...regions, ...units.filter(unit => isUnitCode(unit.code)).map(unit => unit.code.slice(0, 4))])]
  const subdistrictCodes = new Map<string, string>()
  for (const [code, [, subdistrict]] of Object.entries(villages)) {
    if (kabupaten.includes(code.slice(0, 4)) && subdistrict) subdistrictCodes.set(`${code.slice(0, 4)}:${normalize(subdistrict)}`, code.slice(0, 7))
  }
  const rows: AllocationReviewRow[] = body.filter(row => row.some(Boolean)).map((row, index) => {
    const cell = (role: AllocationRole) => columns[role] === undefined ? '' : row[columns[role]!] ?? ''
    const email = cell('email').toLowerCase()
    const name = cell('name')
    let unit: string | null = null
    const direct = cell('unit').replace(/\D/g, '')
    const input = direct || [cell('subdistrict'), cell('village'), cell('sls')].filter(Boolean).join(' / ')
    if (isUnitCode(direct)) unit = direct
    else if (cell('subdistrict') && cell('village') && cell('sls')) {
      const subdistrict = cell('subdistrict')
      const village = cell('village').replace(/\D/g, '').padStart(3, '0').slice(-3)
      const sls = cell('sls').replace(/\D/g, '').padStart(6, '0').slice(-6)
      const matches = units.filter(item => item.code.slice(7, 10) === village && item.code.slice(10, 16) === sls &&
        (/^\d+$/.test(subdistrict) ? item.code.slice(4, 7) === subdistrict.padStart(3, '0').slice(-3) : (normalize(item.subdistrict) || subdistrictName(item.code)) === normalize(subdistrict)))
      if (matches.length === 1) unit = matches[0].code
      else if (!matches.length) {
        const prefixes = kabupaten.map(kab => /^\d+$/.test(subdistrict) ? kab + subdistrict.padStart(3, '0').slice(-3) : subdistrictCodes.get(`${kab}:${normalize(subdistrict)}`)).filter(Boolean) as string[]
        const built = prefixes.map(prefix => prefix + village + sls).filter(code => villages[code.slice(0, 10)])
        if (built.length === 1) unit = built[0]
      }
    }
    const known = unit ? byCode.get(unit) : undefined
    const account = !emailPattern.test(email) ? 'invalid-email' : !accounts.has(email) ? 'missing' : accounts.get(email)!.role === 'petugas' ? 'ready' : 'other-role'
    const problem = !unit ? 'Wilayah tidak ditemukan. Periksa kecamatan, kode desa, dan kode SLS.' : !known ? 'Belum ada baris untuk Sub-SLS ini pada data rincian' : undefined
    const reference = unit ? villages[unit.slice(0, 10)] : undefined
    const unitName = known ? [known.subdistrict, known.village, known.name].filter(Boolean).join(' · ') : reference ? [reference[1], reference[0]].join(' · ') : null
    return { row: headerRow + index + 1, email, name, input, unit, unitName, account, problem }
  })
  const officers = new Map<string, AllocationReview['officers'][number]>()
  for (const row of rows) {
    if (!row.email) continue
    const officer = officers.get(row.email) ?? { email: row.email, name: row.name, units: 0, account: row.account }
    if (row.unit) officer.units++
    officers.set(row.email, officer)
  }
  return {
    sheets: book.SheetNames, sheet: sheetName, headerRow, headers, mapping: { sheet: sheetName, headerRow, columns },
    rows, officers: [...officers.values()], unresolved: rows.filter(row => !row.unit).length,
  }
}
