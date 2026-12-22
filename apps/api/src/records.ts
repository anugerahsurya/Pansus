import { randomUUID } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Algorithm, hash as passwordHash } from '@node-rs/argon2'
import { roleLabels } from '../../../packages/contracts/accounts'
import {
  maskIdentity, recordSchemaSchema, unassignedUnit, type AccessAction, type Allocation, type AllocationMapping, type RecordCard, type RecordEntity,
  type RecordPartition, type RecordSchema, type RecordsMeta, type RecordsOverview, type RecordsPage, type StoredRecord,
} from '../../../packages/contracts/records'
import type { Condition } from '../../../packages/contracts/index'
import { buildRecords, hashIdentityDigits, inspectRecordsWorkbook, RecordsError, reviewAllocation } from '../../../packages/adapters/records'
import type { InputFile } from '../../../packages/adapters/index'
import villages from '../../../templates/villages.json' with { type: 'json' }
import { audit, fail, hash, now, type Dashboard, type User } from './model'
import { addRelease, allocatedUnits, allocationKey, type Credentials, type Monitoring } from './monitoring'
import type { Records } from './store'

const metaKey = (id: string) => `records-meta:${id}`
const objectKey = (prefix: string, unit: string) => `${prefix}/${unit === unassignedUnit ? 'tanpa-wilayah' : unit}.json`
const pageSize = 20
type Scope = { user: User; dashboard: Dashboard; meta: RecordsMeta; units: string[]; manage: boolean }
type Context = { ip: string; agent?: string }

function guard<T>(action: () => T): T {
  try { return action() }
  catch (error) {
    if (error instanceof RecordsError) fail(422, 'RECORDS_INVALID', error.message)
    throw error
  }
}

export class RecordsService {
  // Partitions are immutable per upload revision, so a small in-process cache is always safe.
  private readonly partitions = new Map<string, RecordPartition>()
  constructor(private readonly app: Monitoring) {}

  private manageRecords(db: Records, credentials: Credentials, id: string) {
    const auth = this.app.protect(db, credentials, id, true)
    if (auth.dashboard.template !== 'records') fail(404, 'NOT_FOUND', 'Data rincian tidak tersedia pada dashboard ini.')
    return auth
  }

  async inspect(credentials: Credentials, id: string, file: InputFile) {
    await this.app.store.read(db => this.manageRecords(db, credentials, id))
    return guard(() => inspectRecordsWorkbook(file))
  }

  async save(credentials: Credentials, id: string, file: InputFile, rawSchema: unknown, condition: Condition, password: string, context: Context) {
    const parsed = recordSchemaSchema.safeParse(rawSchema)
    if (!parsed.success) fail(422, 'INVALID_SCHEMA', parsed.error.issues[0].message)
    const schema = parsed.data
    const { user } = await this.app.store.read(db => this.manageRecords(db, credentials, id))
    await this.app.verifyPassword(user, password, context.ip)
    const built = guard(() => buildRecords(file, schema))
    const revision = Date.now()
    const prefix = `records/${id}/r${revision}`
    const written: string[] = []
    try {
      for (const [unit, partition] of built.partitions) {
        const key = objectKey(prefix, unit)
        await this.app.objects.put(key, gzipSync(JSON.stringify(partition)))
        written.push(key)
      }
    } catch {
      await Promise.allSettled(written.map(key => this.app.objects.remove(key)))
      fail(503, 'STORAGE_UNAVAILABLE', 'Data rincian belum tersimpan. Coba unggah lagi.')
    }
    let previous: RecordsMeta | undefined
    try {
      await this.app.store.write(db => {
        const { dashboard, user: current } = this.manageRecords(db, credentials, id)
        previous = db.get<RecordsMeta>(metaKey(id))
        const meta: RecordsMeta = {
          revision, ...condition, uploadedAt: now(), uploadedBy: current.id, file: file.name.slice(0, 140), schema,
          units: built.units, totals: built.totals, objectPrefix: prefix,
        }
        db.put(metaKey(id), meta)
        // A light snapshot keeps conditions, releases, and history working like other dashboards.
        const snapshot = this.app.addSnapshot(db, dashboard, condition, {}, hash(JSON.stringify([condition, revision])), false)
        if (dashboard.activeRelease) dashboard.activeRelease = addRelease(db, dashboard, dashboard.draft, snapshot).id
        db.put(`dashboard:${dashboard.id}`, dashboard)
        audit(db, current.id, 'records_upload', dashboard, { revision, units: built.units.length, totals: built.totals })
      })
    } catch (error) {
      await Promise.allSettled(written.map(key => this.app.objects.remove(key)))
      throw error
    }
    if (previous) await Promise.allSettled(previous.units.map(unit => this.app.objects.remove(objectKey(previous!.objectPrefix, unit.code))))
    return { revision, units: built.units.length, totals: built.totals }
  }

  async status(credentials: Credentials, id: string) {
    return this.app.store.read(db => {
      this.manageRecords(db, credentials, id)
      const meta = db.get<RecordsMeta>(metaKey(id))
      const allocation = db.get<Allocation>(allocationKey(id))
      const users = new Map(db.list<User>('user:').map(user => [user.email.toLowerCase(), user]))
      return {
        meta: meta ? { revision: meta.revision, date: meta.date, time: meta.time, uploadedAt: meta.uploadedAt, file: meta.file, schema: meta.schema, units: meta.units, totals: meta.totals } : null,
        allocation: allocation ? {
          ...allocation,
          officers: allocation.officers.map(officer => {
            const account = users.get(officer.email)
            return { ...officer, account: account ? account.role === 'petugas' ? 'ready' : 'other-role' : 'missing', role: account ? roleLabels[account.role] : null }
          }),
        } : null,
      }
    })
  }

  // Resolves who may see which Sub-SLS. Managers see everything; petugas see only their allocation.
  private scope(db: Records, credentials: Credentials, id: string): Scope {
    const user = this.app.requireUser(db, credentials)
    const dashboard = db.get<Dashboard>(`dashboard:${id}`)
    if (!dashboard || dashboard.template !== 'records' || dashboard.trashedAt) fail(404, 'NOT_FOUND', 'Dashboard tidak ditemukan.')
    const meta = db.get<RecordsMeta>(metaKey(id)) ?? fail(404, 'DATA_EMPTY', 'Data rincian belum diunggah.')
    if (this.app.canManage(db, user, dashboard)) return { user, dashboard, meta, units: meta.units.map(unit => unit.code), manage: true }
    if (!dashboard.activeRelease || dashboard.archivedAt) fail(404, 'NOT_FOUND', 'Dashboard tidak ditemukan atau belum terbit.')
    const allocated = allocatedUnits(db, user, dashboard)
    if (!allocated) fail(403, 'NOT_ALLOCATED', 'Akun Anda belum mendapat alokasi wilayah pada dashboard ini. Hubungi admin kabupaten/kota.')
    const known = new Set(meta.units.map(unit => unit.code))
    return { user, dashboard, meta, units: allocated.filter(code => known.has(code)), manage: false }
  }

  private async load(meta: RecordsMeta, units: string[]) {
    const result: RecordPartition[] = []
    for (const unit of units) {
      const key = objectKey(meta.objectPrefix, unit)
      let partition = this.partitions.get(key)
      if (!partition) {
        try { partition = JSON.parse(gunzipSync(await this.app.objects.get(key)).toString('utf8')) as RecordPartition }
        catch { fail(503, 'STORAGE_UNAVAILABLE', 'Sebagian data rincian belum dapat dibaca. Coba muat ulang.') }
        this.partitions.set(key, partition)
        if (this.partitions.size > 300) this.partitions.delete(this.partitions.keys().next().value!)
      }
      result.push(partition)
    }
    return result
  }

  private logEntry(scope: Scope, action: AccessAction, context: Context, detail?: Record<string, unknown>) {
    this.app.log({ tenant: scope.dashboard.tenant, dashboardId: scope.dashboard.id, userId: scope.user.id, email: scope.user.email, role: scope.user.role, action, detail, ip: context.ip, agent: context.agent })
  }

  async overview(credentials: Credentials, id: string, context: Context): Promise<RecordsOverview> {
    const scope = await this.app.store.read(db => this.scope(db, credentials, id))
    const partitions = await this.load(scope.meta, scope.units)
    this.logEntry(scope, 'records_view', context, { units: scope.units.length })
    const { schema } = scope.meta
    return {
      title: scope.dashboard.draft.title, unitLabel: schema.unitLabel, date: scope.meta.date, time: scope.meta.time,
      masked: !scope.manage, scope: scope.manage ? 'all' : scope.units.length ? 'allocated' : 'none', root: schema.root,
      units: scope.meta.units.filter(unit => scope.units.includes(unit.code)),
      entities: schema.entities.map(entity => {
        const rows = ownRows(partitions, entity.id)
        const filterFields = entity.fields.filter(field => field.type === 'category' && (field.list || field.summary)).slice(0, 5)
        return {
          id: entity.id, label: entity.label, total: rows.length,
          filters: filterFields.map(field => {
            const counts = new Map<string, number>()
            for (const row of rows) {
              const value = text(row.v[field.column] ?? null)
              if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
            }
            return { column: field.column, label: field.label, values: [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'id-ID')) }
          }),
        }
      }),
    }
  }

  async page(credentials: Credentials, id: string, query: { entity?: string; q?: string; unit?: string; filters?: Record<string, string>; cursor: number }, context: Context): Promise<RecordsPage> {
    const scope = await this.app.store.read(db => this.scope(db, credentials, id))
    const { schema } = scope.meta
    const entity = schema.entities.find(item => item.id === (query.entity ?? schema.root)) ?? fail(422, 'ENTITY_UNKNOWN', 'Jenis data tidak tersedia.')
    if (query.unit && !scope.units.includes(query.unit)) fail(403, 'NOT_ALLOCATED', 'Sub-SLS ini tidak termasuk alokasi Anda.')
    const units = query.unit ? [query.unit] : scope.units
    const partitions = await this.load(scope.meta, units)
    const index = buildIndex(partitions)
    const unitNames = new Map(scope.meta.units.map(unit => [unit.code, [unit.subdistrict, unit.village, unit.name].filter(Boolean).join(' · ')]))
    const filters = Object.entries(query.filters ?? {}).filter(([column, value]) => value && entity.fields.some(field => field.column === column && field.type === 'category'))
    const terms = (query.q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const searchable = entity.fields.filter(field => field.type === 'text' || field.type === 'category' || field.type === 'number').map(field => field.column)
    const masked = entity.fields.filter(field => field.type === 'masked').map(field => field.column)
    const rows = ownRows(partitions, entity.id).filter(row => {
      if (filters.some(([column, value]) => text(row.v[column] ?? null).toLowerCase() !== value.toLowerCase())) return false
      if (!terms.length) return true
      const haystack = [row.k, row.u, unitNames.get(row.u) ?? '', ...entity.title.map(column => text(row.v[column] ?? null)), ...searchable.map(column => text(row.v[column] ?? null))].join(' ').toLowerCase()
      // Masked numbers (NIK, No KK, dll.) disimpan sebagai hash SHA-256 di `row.h`, sehingga hanya cocok dengan nilai penuh.
      const identities = masked.flatMap(column => text(row.v[column] ?? null).split(/[,;|]/).map(part => part.replace(/\D/g, '')))
      return terms.every(term => {
        if (haystack.includes(term)) return true
        const termDigits = term.replace(/\D/g, '')
        if (termDigits.length < 8) return false
        if (row.h?.includes(hashIdentityDigits(termDigits))) return true
        return identities.some(digits => scope.manage ? digits.includes(termDigits) : digits === termDigits)
      })
    })
    // Most connected first: rows linked to more kinds of data, then to more records; unlinked rows last.
    const scores = new Map(rows.map(row => [row.k, linkScore(entity, row, index)]))
    rows.sort((a, b) => {
      const left = scores.get(a.k)!, right = scores.get(b.k)!
      return right.kinds - left.kinds || right.records - left.records || title(entity, a).localeCompare(title(entity, b), 'id-ID') || a.k.localeCompare(b.k)
    })
    if (terms.length || filters.length || query.unit) {
      const shownQuery = (query.q ?? '').replace(/\d{8,}/g, digits => maskIdentity(digits) as string)
      this.logEntry(scope, 'search', context, { entity: entity.id, q: shownQuery || undefined, unit: query.unit, filters: Object.fromEntries(filters), results: rows.length })
    }
    const cards = rows.slice(query.cursor, query.cursor + pageSize).map(row => card(schema, entity, row, index, unitNames, !scope.manage, 0))
    return { rows: cards, total: rows.length, nextCursor: rows.length > query.cursor + pageSize ? query.cursor + pageSize : null }
  }

  async event(credentials: Credentials, id: string, action: AccessAction, detail: Record<string, string> | undefined, context: Context) {
    const scope = await this.app.store.read(db => this.scope(db, credentials, id))
    this.app.rateEvents(scope.user.id)
    this.logEntry(scope, action, context, detail)
    return { ok: true }
  }

  async reviewAllocation(credentials: Credentials, id: string, file: InputFile, mapping: Partial<AllocationMapping>) {
    const { meta, accounts, region } = await this.app.store.read(db => {
      const { dashboard, user } = this.manageRecords(db, credentials, id)
      return {
        meta: db.get<RecordsMeta>(metaKey(id)), region: dashboard.region ?? user.region,
        accounts: new Map(db.list<User>('user:').filter(item => item.tenant === dashboard.tenant).map(item => [item.email.toLowerCase(), { role: item.role }])),
      }
    })
    return guard(() => reviewAllocation(file, mapping, meta?.units ?? [], accounts, villages as Record<string, string[]>, region ? [region] : []))
  }

  async saveAllocation(credentials: Credentials, id: string, file: InputFile, mapping: Partial<AllocationMapping>, input: { password: string; newPassword?: string }, context: Context) {
    const review = await this.reviewAllocation(credentials, id, file, mapping)
    const { user } = await this.app.store.read(db => this.manageRecords(db, credentials, id))
    await this.app.verifyPassword(user, input.password, context.ip)
    const officers = new Map<string, Allocation['officers'][number]>()
    for (const row of review.rows) {
      if (!row.unit || row.account === 'invalid-email') continue
      const officer = officers.get(row.email) ?? { email: row.email, name: row.name || row.email, units: [] }
      if (!officer.units.includes(row.unit)) officer.units.push(row.unit)
      officers.set(row.email, officer)
    }
    if (!officers.size) fail(422, 'ALLOCATION_EMPTY', 'Belum ada baris alokasi yang valid. Periksa kolom email dan wilayah.')
    const missing = review.officers.filter(officer => officer.account === 'missing' && officers.has(officer.email))
    const hashes = new Map<string, string>()
    if (missing.length && input.newPassword) {
      for (const officer of missing) hashes.set(officer.email, await passwordHash(input.newPassword, { algorithm: Algorithm.Argon2id }))
    }
    return this.app.store.write(db => {
      const { dashboard, user: current } = this.manageRecords(db, credentials, id)
      const previous = db.get<Allocation>(allocationKey(id))
      const region = dashboard.region ?? current.region
      let created = 0
      for (const [email, passwordHashValue] of hashes) {
        if (db.list<User>('user:').some(item => item.email.toLowerCase() === email)) continue
        const officer = officers.get(email)!
        const officerRegion = officer.units[0]?.slice(0, 4) ?? region
        if (current.role === 'kabadmin' && officerRegion !== current.region) fail(403, 'FORBIDDEN', 'Admin kab/kota hanya dapat membuat akun petugas di wilayahnya sendiri.')
        const member: User = { id: randomUUID(), tenant: dashboard.tenant, email, name: officer.name, role: 'petugas', hash: passwordHashValue, region: officerRegion }
        db.put(`user:${member.id}`, member)
        db.put('audit:' + randomUUID(), { user: current.id, tenant: dashboard.tenant, action: 'member_created', memberId: member.id, role: member.role, at: now() })
        created++
      }
      const allocation: Allocation = { revision: (previous?.revision ?? 0) + 1, updatedAt: now(), updatedBy: current.id, file: file.name.slice(0, 140), officers: [...officers.values()] }
      db.put(allocationKey(id), allocation)
      dashboard.accessRevision++
      db.put(`dashboard:${dashboard.id}`, dashboard)
      audit(db, current.id, 'allocation', dashboard, { revision: allocation.revision, officers: allocation.officers.length, units: allocation.officers.reduce((sum, officer) => sum + officer.units.length, 0), created })
      return { revision: allocation.revision, officers: allocation.officers.length, created, skipped: review.rows.length - [...officers.values()].reduce((sum, officer) => sum + officer.units.length, 0) }
    })
  }

  async removeOfficer(credentials: Credentials, id: string, email: string) {
    return this.app.store.write(db => {
      const { dashboard, user } = this.manageRecords(db, credentials, id)
      const allocation = db.get<Allocation>(allocationKey(id)) ?? fail(404, 'NOT_FOUND', 'Alokasi belum tersedia.')
      allocation.officers = allocation.officers.filter(officer => officer.email !== email.toLowerCase())
      allocation.revision++
      allocation.updatedAt = now()
      db.put(allocationKey(id), allocation)
      dashboard.accessRevision++
      db.put(`dashboard:${dashboard.id}`, dashboard)
      audit(db, user.id, 'allocation_remove', dashboard, { email })
      return { ok: true }
    })
  }

  async logs(credentials: Credentials, id: string, query: { before?: string; action?: string; q?: string }) {
    const tenant = await this.app.store.read(db => this.app.protect(db, credentials, id, true).dashboard.tenant)
    const entries = await this.app.store.logs.query({ tenant, dashboardId: id, action: query.action, text: query.q, before: query.before, limit: 50 })
    return { entries, nextBefore: entries.length === 50 ? entries.at(-1)!.at : null }
  }
}

const text = (value: StoredRecord['v'][string]) => value === null || value === undefined ? '' : String(value)
const title = (entity: RecordEntity, row: StoredRecord) => entity.title.map(column => text(row.v[column] ?? null)).find(Boolean) ?? row.k
function ownRows(partitions: RecordPartition[], entity: string) {
  const seen = new Map<string, StoredRecord>()
  for (const partition of partitions) for (const row of partition[entity] ?? []) if (row.own && !seen.has(row.k)) seen.set(row.k, row)
  return [...seen.values()]
}
function buildIndex(partitions: RecordPartition[]) {
  const index = new Map<string, Map<string, StoredRecord>>()
  for (const partition of partitions) for (const [entity, rows] of Object.entries(partition)) {
    const table = index.get(entity) ?? new Map<string, StoredRecord>()
    index.set(entity, table)
    for (const row of rows) if (!table.has(row.k) || row.own) table.set(row.k, row)
  }
  return index
}
function linkScore(entity: RecordEntity, row: StoredRecord, index: Map<string, Map<string, StoredRecord>>) {
  let kinds = 0, records = 0
  for (const link of entity.links) {
    const found = new Set(text(row.v[link.column] ?? null).split(/[,;|]/).map(item => item.trim()).filter(key => key && index.get(link.entity)?.has(key))).size
    if (found) { kinds++; records += found }
  }
  return { kinds, records }
}
function card(schema: RecordSchema, entity: RecordEntity, row: StoredRecord, index: Map<string, Map<string, StoredRecord>>, unitNames: Map<string, string>, masked: boolean, depth: number, from?: string): RecordCard {
  const fields = entity.fields.filter(field => field.type !== 'hidden' && !entity.title.includes(field.column)).map(field => ({
    label: field.label, type: field.type, list: field.list,
    value: field.type === 'masked' && masked ? maskIdentity(row.v[field.column] ?? null) : row.v[field.column] ?? null,
  }))
  const resolve = (link: RecordEntity['links'][number]) => text(row.v[link.column] ?? null).split(/[,;|]/).map(item => item.trim()).filter(Boolean)
    .flatMap(key => { const target = index.get(link.entity)?.get(key); return target ? [target] : [] })
  const entityById = new Map(schema.entities.map(item => [item.id, item]))
  let links: RecordCard['links'] = []
  if (depth < 2) {
    links = entity.links.filter(link => link.entity !== from).map(link => {
      const target = entityById.get(link.entity)!
      return { entity: link.entity, label: target.label, shownElsewhere: 0, rows: resolve(link).map(item => card(schema, target, item, index, unitNames, masked, depth + 1, entity.id)) }
    })
    // Rows already shown inside an earlier group (family members under their family) are not repeated later.
    const nested = new Set<string>()
    links = links.map(group => {
      const rows = group.rows.filter(item => !nested.has(`${group.entity}:${item.key}`))
      for (const item of rows) for (const inner of item.links) for (const child of inner.rows) nested.add(`${inner.entity}:${child.key}`)
      return { ...group, rows, shownElsewhere: group.rows.length - rows.length }
    })
  }
  return { entity: entity.id, key: row.k, unit: row.u, title: title(entity, row), subtitle: unitNames.get(row.u), fields, links }
}
