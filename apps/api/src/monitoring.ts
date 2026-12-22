import { createHash, randomUUID } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { hash as passwordHash, verify, Algorithm } from '@node-rs/argon2'
import { z } from 'zod'
import { activeFields, dateSchema, definitionSchema, timeSchema, type AssignmentDetails, type CollectionReport, type Condition, type Dataset, type Definition, type Notice, type Report, type SnapshotData, type TemplateId, type UploadMapping, type Visibility } from '../../../packages/contracts/index'
import type { CsvAnalysisStage, InitialAnalysis, InitialRelation } from '../../../packages/contracts/csv-analysis'
import { managerRank, regionalRoles, type MemberRole, type SuperadminPolicy } from '../../../packages/contracts/accounts'
import type { Allocation } from '../../../packages/contracts/records'
import { aggregate, applyFormulas, previousDay } from '../../../packages/metrics/index'
import { compileFormulas, evaluate, parseFormula } from '../../../packages/metrics/formula'
import { ImportError, inspectInitialFile, joinDataset, normalizeUpload, previewSource, readAssignmentDetails, readDataset, resolveAssignmentBatch, type InputFile } from '../../../packages/adapters/index'
import { templateDefinition, templates } from '../../../templates/index'
import { exampleDates, exampleFiles } from '../../../fixtures/synthetic/index'
import { account, audit, datasetSignature, fail, hash, now, permissions, superadminPolicy, superadminPolicyKey, token, type AccessSession, type Dashboard, type Grant, type ImportJob, type Proof, type Release, type Session, type Snapshot, type User } from './model'
import type { AccessLog, Records, Store } from './store'
import { openObjects, type Objects } from './objects'
import { JobQueue } from './queues'
import { cachedGeminiStatus, checkGeminiStatus, clarifyAnalysisFile, geminiAvailable, getGeminiSettingsSummary, setGeminiApiKey, suggestCsv, suggestInitialLayout } from './gemini'
import { labelBpsRow } from './location-reference'

export type Credentials = { session?: string; shared?: string }
const duration = 8 * 60 * 60 * 1000
const byCondition = (a: Condition, b: Condition) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time)
const releaseKey = (d: Dashboard, id: string) => `release:${d.id}:${id}`
const snapshotKey = (d: Dashboard, id: string) => `snapshot:${d.id}:${id}`
const assignmentDetailsKey = (id: string) => `assignment-details:${id}`
const privateAssignmentRows = (file: InputFile) => readAssignmentDetails(file).map(row => ({ ...row, id: hash(row.id) }))
const importObject = (job: string, slot: string) => `imports/${job}/${slot}`
const requireDashboard = (db: Records, id: string) => db.get<Dashboard>(`dashboard:${id}`) ?? fail(404, 'NOT_FOUND', 'Dashboard tidak ditemukan.')
// Admin kab/kota manages only dashboards it owns or that were handed to it; higher roles manage the whole satker.
export const canManage = (db: Records, user: User, dashboard: Dashboard) => user.tenant === dashboard.tenant && permissions(db, user).dashboards &&
  (user.role !== 'kabadmin' || dashboard.owner === user.id || (dashboard.managers ?? []).includes(user.id))
export const canEdit = (db: Records, user: User, dashboard: Dashboard) => canManage(db, user, dashboard) || (user.tenant === dashboard.tenant && user.role === 'operator' && dashboard.operators.includes(user.id))
const canUpload = (db: Records, user: User, dashboard: Dashboard) => !dashboard.trashedAt && dashboard.template !== 'records' && canEdit(db, user, dashboard) && (dashboard.template !== 'assignment' || user.role === 'admin' || user.role === 'developer' || user.role === 'kabadmin')
export const allocationKey = (id: string) => `allocation:${id}`
export const allocatedUnits = (db: Records, user: User, dashboard: Dashboard) => user.tenant === dashboard.tenant
  ? db.get<Allocation>(allocationKey(dashboard.id))?.officers.find(officer => officer.email === user.email.toLowerCase())?.units
  : undefined
const rank = (user: User) => managerRank[user.role] ?? 0
const sessionKey = (session: string) => 'session:' + hash(session)
const userKey = (id: string) => 'user:' + id
const hasPersonalRows = (definition: Definition) => definition.datasets.some(dataset => dataset.grain === 'person')
function checkPersonalAccess(definition: Definition, visibility: Visibility, template?: TemplateId) {
  if (template === 'records' && visibility !== 'invite') fail(422, 'RECORDS_REQUIRE_ACCOUNTS', 'Dashboard data rincian individu hanya dapat dibuka oleh akun yang masuk: pengelola, petugas sesuai alokasi, atau undangan.')
  if (hasPersonalRows(definition) && visibility === 'public') fail(422, 'PERSONAL_DATA_REQUIRES_INVITES', 'Dashboard yang memuat progres per orang tidak dapat masuk katalog publik. Gunakan tautan langsung, tautan berkode, atau undangan.')
}
const reservedSlugs = new Set(['api', 'assets', 'd', 'masuk', 'bagikan', 'katalog', 'template', 'panduan', 'profil', 'pengguna', 'studio', 'render', 'health', 'admin', 'auth', 'share', 'dashboards', 'jobs', 'exports', 'internal'])
export const slugSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Gunakan huruf kecil, angka, dan tanda hubung (-).').min(3, 'Minimal 3 karakter.').max(60, 'Maksimal 60 karakter.').refine(value => !reservedSlugs.has(value), 'Alamat tautan tersebut dicadangkan oleh sistem.')
const assertOpen = (dashboard: Dashboard) => { if (dashboard.activityStatus === 'closed') fail(409, 'ACTIVITY_CLOSED', 'Kegiatan sudah selesai. Hubungi admin untuk membuka kembali.') }
const putDashboard = (db: Records, dashboard: Dashboard) => db.put(`dashboard:${dashboard.id}`, dashboard)
function checkRevision(actual: number, expected: number) {
  if (actual !== expected) fail(409, 'REVISION_CONFLICT', 'Ada perubahan sejak halaman ini dibuka. Muat ulang dan tinjau data terbaru.')
}
function safeDefinition(input: unknown) {
  const result = definitionSchema.safeParse(input)
  if (!result.success) fail(422, 'INVALID_DEFINITION', result.error.issues[0].message, result.error.issues[0].path.join('.'))
  try { for (const dataset of result.data.datasets) compileFormulas(dataset) }
  catch (error) { fail(422, 'INVALID_FORMULA', (error as Error).message) }
  return result.data
}

function wibToday() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' }).format(new Date())
}
function wibTimeNow() {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
}

const sumbarKabNames: Record<string, string> = {
  '1301': 'Kepulauan Mentawai', '1302': 'Pesisir Selatan', '1303': 'Solok', '1304': 'Sijunjung',
  '1305': 'Tanah Datar', '1306': 'Padang Pariaman', '1307': 'Agam', '1308': 'Lima Puluh Kota',
  '1309': 'Pasaman', '1310': 'Solok Selatan', '1311': 'Dharmasraya', '1312': 'Pasaman Barat',
  '1371': 'Kota Padang', '1372': 'Kota Solok', '1373': 'Kota Sawahlunto', '1374': 'Kota Padang Panjang',
  '1375': 'Kota Bukittinggi', '1376': 'Kota Payakumbuh', '1377': 'Kota Pariaman',
}

function parseRluNumber(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const cleaned = Number(value.replace(/[^\d.-]/g, ''))
    if (Number.isFinite(cleaned)) return cleaned
  }
  return 0
}

function normalizeFasihRluPayload(payload: unknown) {
  const root = payload && typeof payload === 'object' ? payload as Record<string, unknown> : undefined
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.result) && root.result[0] && typeof root.result[0] === 'object' && Array.isArray((root.result[0] as Record<string, unknown>).data)
      ? (root.result[0] as Record<string, unknown>).data as unknown[]
      : Array.isArray(root?.data)
        ? root.data
        : Array.isArray(root?.rows)
          ? root.rows
          : null
  if (!rawList || !rawList.length) fail(422, 'INVALID_RLU_PAYLOAD', 'Payload RLU kosong atau format Superset tidak dikenali.')

  const rows = rawList.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const rec = item as Record<string, unknown>
    const kabRaw = String(rec.KABUPATEN ?? rec.kabupaten ?? rec.name ?? rec.wilayah ?? '').trim()
    const codeMatch = kabRaw.match(/\b(13\d{2})\b/) ?? String(rec.code ?? '').match(/\b(13\d{2})\b/)
    const code = codeMatch?.[1] ?? kabRaw.slice(0, 12)
    if (!code) return []
    const strippedName = kabRaw.replace(/^13\d{2}\s*[-–]\s*/u, '').trim()
    const name = sumbarKabNames[code] ?? (strippedName || code)
    const assignment = parseRluNumber(rec.Assignment ?? rec.assignment)
    const open = parseRluNumber(rec.Open ?? rec.open)
    const draft = parseRluNumber(rec.Draft ?? rec.draft)
    const reject = parseRluNumber(rec.Reject ?? rec.reject)
    const diolah = parseRluNumber(rec.DIOLAH ?? rec.diolah)
    const submit = parseRluNumber(rec.Submit ?? rec.submit)
    const approve = parseRluNumber(rec.Approve ?? rec.approve)
    const complete = parseRluNumber(rec.Complete ?? rec.complete)
    const edit = parseRluNumber(rec.Edit ?? rec.edit)
    const revoke = parseRluNumber(rec.Revoke ?? rec.revoke)
    const progress = assignment > 0 ? diolah / assignment : 0
    return [{
      code,
      name,
      values: { assignment, open, draft, reject, diolah, submit, approve, complete, edit, revoke, progress },
    }]
  })

  if (!rows.length) fail(422, 'INVALID_RLU_PAYLOAD', 'Tidak ada baris kabupaten/kota yang valid pada payload RLU.')
  const sum = (key: string) => rows.reduce((total, row) => total + (Number(row.values[key as keyof typeof row.values]) || 0), 0)
  const totalAssignment = sum('assignment')
  const totalDiolah = sum('diolah')
  return {
    rows,
    reported: {
      assignment: totalAssignment,
      open: sum('open'),
      draft: sum('draft'),
      reject: sum('reject'),
      diolah: totalDiolah,
      submit: sum('submit'),
      approve: sum('approve'),
      complete: sum('complete'),
      edit: sum('edit'),
      revoke: sum('revoke'),
      progress: totalAssignment > 0 ? totalDiolah / totalAssignment : 0,
    },
  }
}
function diffDays(fromDate: string, toDate: string) {
  const a = Date.parse(`${fromDate}T00:00:00Z`), b = Date.parse(`${toDate}T00:00:00Z`)
  return Number.isFinite(a) && Number.isFinite(b) ? Math.floor((b - a) / 86_400_000) : 0
}
function inflateSnapshot(snapshot: Snapshot): Snapshot {
  if (!snapshot.compressedData) return snapshot
  const data = JSON.parse(gunzipSync(Buffer.from(snapshot.compressedData, 'base64')).toString('utf8')) as SnapshotData
  return { ...snapshot, data }
}
function latestSnapshot(db: Records, dashboard: Dashboard): Snapshot | undefined {
  return dashboard.snapshotIds.map(id => db.get<Snapshot>(snapshotKey(dashboard, id))!).sort((a, b) => Number(a.demo) - Number(b.demo) || byCondition(b, a) || b.revision - a.revision)[0]
}
function isDashboardDormant(db: Records, dashboard: Dashboard) {
  if (dashboard.dormant) return true
  if (dashboard.autoSleep === false || dashboard.demo) return false
  const latest = latestSnapshot(db, dashboard)
  if (!latest) return false
  const today = wibToday()
  return diffDays(latest.date, today) > 3 && dashboard.wokenAt !== today
}
export function addRelease(db: Records, dashboard: Dashboard, definition: Definition, snapshot: Snapshot) {
  const existing = dashboard.releaseIds.map(id => db.get<Release>(releaseKey(dashboard, id))).find(item => item && item.snapshotId === snapshot.id)
  if (existing) {
    const updated: Release = { ...existing, definition, date: snapshot.date, time: snapshot.time, createdAt: now() }
    db.put(releaseKey(dashboard, updated.id), updated)
    return updated
  }
  const release: Release = { id: randomUUID(), snapshotId: snapshot.id, definition, date: snapshot.date, time: snapshot.time, createdAt: now(), version: dashboard.releaseIds.length + 1 }
  db.put(releaseKey(dashboard, release.id), release)
  dashboard.releaseIds.push(release.id)
  return release
}
const sameGrain = (snapshot: Snapshot, dataset: Dataset) => (snapshot.grains?.[dataset.id] ?? 'district') === dataset.grain
function reusableInputs(dashboard: Dashboard, snapshot: Snapshot, job: ImportJob) {
  return Object.fromEntries(dashboard.draft.datasets.filter(dataset => sameGrain(snapshot, dataset) && Object.hasOwn(job.files, dataset.id)).map(dataset => [dataset.id, job.files[dataset.id]]))
}
function snapshotData(definition: Definition, snapshot: Snapshot, publicOnly: boolean): SnapshotData {
  return Object.fromEntries(definition.datasets.flatMap(dataset => {
    const source = snapshot.data[dataset.id]
    if (!source || !sameGrain(snapshot, dataset)) return []
    const normalized = applyFormulas(dataset, source)
    const fields = activeFields(dataset).filter(field => !publicOnly || field.public)
    const project = (values: Record<string, string | number | null>) => Object.fromEntries(fields.map(field => [field.id, values[field.id] ?? null]))
    const projectRow = ({ source, ...row }: (typeof normalized.rows)[number]) => ({
      ...(snapshot.demo ? row : labelBpsRow(row, dataset.grain === 'sub_sls')),
      ...(!publicOnly ? { source } : {}), values: project(row.values),
    })
    return [[dataset.id, { rows: normalized.rows.map(projectRow), reported: normalized.reported && project(normalized.reported), detail: (!publicOnly || dataset.publicDetail) ? normalized.detail?.map(projectRow) : undefined }]]
  }))
}
const publicDefinition = (definition: Definition): Definition => ({ ...definition, datasets: definition.datasets.map(({ join: _join, ...dataset }) => ({ ...dataset, fields: activeFields(dataset).filter(field => field.public).map(({ aliases: _aliases, ...field }) => ({ ...field, aliases: [] })) })) })

const wibDay = (iso: string) => new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString().slice(0, 10)

export class Monitoring {
  private readonly attempts = new Map<string, { count: number; until: number }>()
  readonly objects: Objects
  readonly onDemandJobs: boolean
  private readonly imports = new JobQueue('bps-monitoring-imports')
  private importRunning = false
  private dummyHash = ''
  constructor(readonly store: Store, { onDemandJobs = false } = {}) {
    this.objects = store.objects ?? openObjects()
    this.onDemandJobs = onDemandJobs
  }

  async initialize() {
    this.dummyHash = await passwordHash(token(), { algorithm: Algorithm.Argon2id })
    const savedGemini = await this.store.read(db => db.get<{ apiKey?: string }>('settings:gemini'))
    if (savedGemini?.apiKey) setGeminiApiKey(savedGemini.apiKey)
    const production = this.onDemandJobs || process.env.NODE_ENV === 'production'
    const hasUser = await this.store.read(db => db.list<User>('user:').length > 0)
    if (!hasUser && (!this.onDemandJobs || process.env.ADMIN_PASSWORD)) {
      const password = process.env.ADMIN_PASSWORD || (!production ? 'Monitoring!2026' : '')
      if (password.length < 12) throw new Error('Set ADMIN_PASSWORD (minimum 12 characters) before the first start.')
      const users: User[] = [{ id: 'admin', tenant: 'sumbar', role: 'admin', name: 'Admin Sumatera Barat', email: process.env.ADMIN_EMAIL || 'admin@example.test', hash: await passwordHash(password, { algorithm: Algorithm.Argon2id }) }]
      if (!production && !process.env.ADMIN_PASSWORD) {
        for (const role of ['operator', 'reader'] as const) users.push({ id: role, tenant: 'sumbar', role, name: role === 'operator' ? 'Operator Data' : 'Pembaca Undangan', email: `${role}@example.test`, hash: users[0].hash })
        if (process.env.NODE_ENV === 'test') users.push({ id: 'developer', tenant: 'sumbar', role: 'developer', name: 'Developer Pengujian', email: 'developer@example.test', hash: users[0].hash })
      }
      await this.store.write(db => {
        if (!db.list<User>('user:').length) for (const user of users) db.put(`user:${user.id}`, user)
      })
    }
    if (!production || (this.onDemandJobs && process.env.SEED_DEMOS !== 'false') || process.env.SEED_DEMOS === 'true') {
      await this.store.write(db => {
        for (const name of ['pes', 'susenas'] as const) {
          const existing = db.get<Dashboard>(`dashboard:demo-${name}`)
          if (existing && (!existing.demo || existing.demoVersion === 2)) continue
          const dashboard = this.newDashboard(name, 'sumbar', 'admin', true)
          dashboard.id = `demo-${name}`
          dashboard.demoVersion = 2
          dashboard.slug = name === 'pes' ? 'progres-lapangan-pes' : 'pengolahan-susenas-seruti'
          for (const day of [0, 1] as const) {
            const files = exampleFiles(name, day)
            const { data, collection } = normalizeUpload(name, dashboard.draft.datasets, files)
            const snapshot = this.addSnapshot(db, dashboard, { date: exampleDates[name][day], time: name === 'pes' && day ? '13:00' : '15:10' }, data, `synthetic-${day}`, true, collection)
            dashboard.activeRelease = addRelease(db, dashboard, dashboard.draft, snapshot).id
          }
          dashboard.visibility = 'public'
          putDashboard(db, dashboard)
        }
      })
    }
  }

  user(db: Records, credentials: Credentials) {
    if (!credentials.session || !/^[\w-]{43}$/.test(credentials.session)) return undefined
    const session = db.get<Session>(sessionKey(credentials.session))
    if (!session || session.expires <= Date.now()) return
    const user = db.get<User>(userKey(session.userId))
    return user && (user.passwordVersion ?? 0) === (session.passwordVersion ?? 0) ? user : undefined
  }
  requireUser(db: Records, credentials: Credentials) { return this.user(db, credentials) ?? fail(401, 'LOGIN_REQUIRED', 'Masuk untuk melanjutkan.') }
  canManage(db: Records, user: User, dashboard: Dashboard) { return canManage(db, user, dashboard) }
  async verifyPassword(user: User, password: string, ip: string) {
    const key = `confirm:${user.id}:${ip}`
    this.rate(key)
    if (!await verify(user.hash, password)) fail(401, 'PASSWORD_INCORRECT', 'Kata sandi akun tidak sesuai.')
    this.attempts.delete(key)
  }
  rateEvents(key: string, limit = 120) {
    const timestamp = Date.now()
    const current = this.attempts.get('events:' + key)
    const value = !current || current.until <= timestamp ? { count: 0, until: timestamp + 60_000 } : current
    if (++value.count > limit) fail(429, 'RATE_LIMIT', 'Terlalu banyak permintaan. Tunggu sebentar.')
    this.attempts.set('events:' + key, value)
  }
  // Access logs never block the request they describe. One row per user, dashboard and action keeps the
  // log small: repeats on the same WIB day are skipped, and a later day updates that row instead of adding one.
  log(entry: Omit<AccessLog, 'id' | 'at'>) {
    const at = now()
    const actor = entry.userId ?? `anon:${entry.ip ?? '-'}`
    const id = createHash('sha256').update([entry.tenant, entry.dashboardId ?? '-', actor, entry.action].join('|')).digest('hex').slice(0, 32)
    void (async () => {
      const previous = await this.store.logs.get(id)
      if (previous && wibDay(previous.at) === wibDay(at)) return
      await this.store.logs.put({
        ...entry, id, at, agent: entry.agent?.slice(0, 200),
        firstAt: previous?.firstAt ?? previous?.at ?? at, days: (previous?.days ?? (previous ? 1 : 0)) + 1,
      })
    })().catch(error => console.error('ACCESS_LOG_FAILED', error instanceof Error ? error.message : error))
  }
  async logView(credentials: Credentials, dashboardId: string, ip: string, agent?: string) {
    const entry = await this.store.read(db => {
      const dashboard = db.get<Dashboard>(`dashboard:${dashboardId}`)
      if (!dashboard || dashboard.demo) return
      const user = this.user(db, credentials)
      return { tenant: dashboard.tenant, dashboardId, userId: user?.id ?? null, email: user?.email ?? null, role: user?.role ?? (credentials.shared ? 'tautan' : 'publik') }
    })
    if (entry) this.log({ ...entry, action: 'view', ip, agent })
  }
  async me(credentials: Credentials) { return this.store.read(db => { const user = this.user(db, credentials); return user ? account(db, user) : null }) }

  private rate(key: string) {
    const timestamp = Date.now()
    if (this.attempts.size > 5000) for (const [key, value] of this.attempts) if (value.until <= timestamp) this.attempts.delete(key)
    if (this.attempts.size >= 10_000 && !this.attempts.has(key)) fail(429, 'RATE_LIMIT', 'Terlalu banyak percobaan. Coba lagi nanti.')
    const current = this.attempts.get(key)
    const value = !current || current.until <= timestamp ? { count: 0, until: timestamp + 300_000 } : current
    if (++value.count > 8) fail(429, 'RATE_LIMIT', 'Terlalu banyak percobaan. Coba lagi dalam lima menit.')
    this.attempts.set(key, value)
  }
  async login(email: string, password: string, ip: string) {
    this.rate(`ip:${ip}`)
    this.rate(`email:${email}`)
    const user = await this.store.read(db => db.list<User>('user:').find(item => item.email.toLowerCase() === email))
    const valid = await verify(user?.hash ?? this.dummyHash, password)
    if (!user || !valid) fail(401, 'LOGIN_FAILED', 'Email atau kata sandi tidak sesuai.')
    this.attempts.delete(`email:${email}`)
    const session = token()
    const result = await this.store.write(db => {
      const current = db.get<User>(userKey(user.id))
      if (!current || current.hash !== user.hash) fail(401, 'LOGIN_FAILED', 'Email atau kata sandi tidak sesuai.')
      db.put<Session>(sessionKey(session), { userId: user.id, expires: Date.now() + duration, passwordVersion: current.passwordVersion })
      // Expired sessions, share sessions, and proofs would otherwise stay in every bulk read.
      const timestamp = Date.now()
      for (const prefix of ['session:', 'share:', 'proof:']) {
        for (const [key, value] of db.entries<{ expires?: number }>(prefix)) if ((value.expires ?? Infinity) <= timestamp) db.delete(key)
      }
      return { session, user: account(db, current) }
    })
    this.log({ tenant: user.tenant, dashboardId: null, userId: user.id, email: user.email, role: user.role, action: 'login', ip })
    return result
  }
  async logout(credentials: Credentials) {
    if (credentials.session) await this.store.write(db => db.delete(sessionKey(credentials.session!)))
  }

  async updateProfile(credentials: Credentials, input: { name: string; avatar: number | null }) {
    return this.store.write(db => {
      const user = this.requireUser(db, credentials)
      const next = { ...user, name: input.name, avatar: input.avatar ?? undefined }
      db.put(userKey(user.id), next)
      return account(db, next)
    })
  }
  async changePassword(credentials: Credentials, currentPassword: string, nextPassword: string, ip: string) {
    const user = await this.store.read(db => this.requireUser(db, credentials))
    const rateKey = `password:${user.id}:${ip}`
    this.rate(rateKey)
    if (!await verify(user.hash, currentPassword)) fail(401, 'PASSWORD_INCORRECT', 'Kata sandi saat ini tidak sesuai.')
    if (currentPassword === nextPassword) fail(422, 'PASSWORD_UNCHANGED', 'Gunakan kata sandi baru yang berbeda.')
    const nextHash = await passwordHash(nextPassword, { algorithm: Algorithm.Argon2id })
    await this.store.write(db => {
      const current = this.requireUser(db, credentials)
      if (current.hash !== user.hash) fail(409, 'PASSWORD_CHANGED', 'Kata sandi baru saja berubah. Ulangi dengan kata sandi saat ini.')
      const key = sessionKey(credentials.session!)
      const session = db.get<Session>(key)!
      const passwordVersion = (current.passwordVersion ?? 0) + 1
      db.put(userKey(current.id), { ...current, hash: nextHash, passwordVersion })
      db.put(key, { ...session, passwordVersion })
      db.put('audit:' + token(), { user: user.id, tenant: user.tenant, action: 'password_changed', at: now() })
    })
    this.attempts.delete(rateKey)
    return { ok: true }
  }
  async members(credentials: Credentials) {
    return this.store.read(db => {
      const user = this.requireUser(db, credentials)
      const access = permissions(db, user)
      if (!access.users) fail(403, 'FORBIDDEN', 'Anda tidak punya izin mengelola pengguna.')
      const visible = (item: User) => access.roles || (user.role === 'kabadmin'
        ? item.region === user.region && (item.role === 'petugas' || item.role === 'reader')
        : item.role === 'operator' || item.role === 'reader' || item.role === 'petugas' || item.role === 'kabadmin')
      return {
        members: db.list<User>('user:').filter(item => item.tenant === user.tenant && visible(item)).map(item => account(db, item)),
        policy: access.roles ? superadminPolicy(db, user.tenant) : undefined,
      }
    })
  }
  async createMember(credentials: Credentials, input: { name: string; email: string; role: MemberRole; password: string; region?: string }) {
    const authorized = (db: Records) => {
      const user = this.requireUser(db, credentials)
      const access = permissions(db, user)
      const allowed: readonly MemberRole[] = access.roles ? ['admin', 'kabadmin', 'operator', 'petugas', 'reader', 'superadmin'] : user.role === 'kabadmin' ? ['petugas', 'reader'] : ['kabadmin', 'operator', 'petugas', 'reader']
      if (!access.users || !allowed.includes(input.role)) fail(403, 'FORBIDDEN', 'Anda tidak punya izin menambahkan pengguna dengan role ini.')
      if (user.role === 'kabadmin') input.region = user.region
      if (regionalRoles.includes(input.role) && !input.region) fail(422, 'REGION_REQUIRED', 'Pilih kabupaten/kota untuk Admin kab/kota dan Petugas.')
      return user
    }
    await this.store.read(authorized)
    const hash = await passwordHash(input.password, { algorithm: Algorithm.Argon2id })
    return this.store.write(db => {
      const creator = authorized(db)
      if (db.list<User>('user:').some(user => user.email.toLowerCase() === input.email)) fail(409, 'EMAIL_EXISTS', 'Email tersebut sudah terdaftar.')
      const member: User = { id: randomUUID(), tenant: creator.tenant, email: input.email, name: input.name, role: input.role, hash, ...(input.region && { region: input.region }) }
      db.put(userKey(member.id), member)
      db.put('audit:' + token(), { user: creator.id, tenant: creator.tenant, action: 'member_created', memberId: member.id, role: member.role, at: now() })
      return account(db, member)
    })
  }
  async changeRole(credentials: Credentials, id: string, role: MemberRole, expectedRole: MemberRole, region?: string) {
    return this.store.write(db => {
      const user = this.requireUser(db, credentials)
      if (!permissions(db, user).roles) fail(403, 'FORBIDDEN', 'Hanya developer yang dapat mengubah role pengguna.')
      const member = db.get<User>(userKey(id))
      if (!member || member.tenant !== user.tenant) fail(404, 'NOT_FOUND', 'Pengguna tidak ditemukan.')
      if (member.role === 'developer') fail(403, 'FORBIDDEN', 'Role developer dikelola melalui server.')
      if (member.role !== expectedRole) fail(409, 'ROLE_CHANGED', 'Role sudah berubah. Muat ulang daftar pengguna.')
      const nextRegion = region ?? member.region
      if (regionalRoles.includes(role) && !nextRegion) fail(422, 'REGION_REQUIRED', 'Pilih kabupaten/kota untuk Admin kab/kota dan Petugas.')
      const next = { ...member, role, ...(nextRegion && { region: nextRegion }) }
      db.put(userKey(id), next)
      db.put('audit:' + token(), { user: user.id, tenant: user.tenant, action: 'role_changed', memberId: id, before: member.role, role, at: now() })
      return account(db, next)
    })
  }
  async resetMemberPassword(credentials: Credentials, id: string, nextPassword: string) {
    const check = (db: Records) => {
      const user = this.requireUser(db, credentials)
      const access = permissions(db, user)
      if (!access.users) fail(403, 'FORBIDDEN', 'Anda tidak punya izin mengatur kata sandi pengguna.')
      const member = db.get<User>(userKey(id))
      if (!member || member.tenant !== user.tenant) fail(404, 'NOT_FOUND', 'Pengguna tidak ditemukan.')
      if (member.role === 'developer') fail(403, 'FORBIDDEN', 'Kata sandi developer hanya dapat diubah oleh akun sendiri.')
      const canReset =
        user.role === 'developer'
        || (user.role === 'superadmin' && ['petugas', 'kabadmin', 'operator', 'reader', 'admin'].includes(member.role))
        || (user.role === 'kabadmin' && member.region === user.region && (member.role === 'petugas' || member.role === 'reader'))
      if (!canReset) fail(403, 'FORBIDDEN', 'Anda tidak punya izin mengatur kata sandi pengguna di wilayah atau peran ini.')
      return { user, member }
    }
    await this.store.read(check)
    const nextHash = await passwordHash(nextPassword, { algorithm: Algorithm.Argon2id })
    return this.store.write(db => {
      const { user, member } = check(db)
      const passwordVersion = (member.passwordVersion ?? 0) + 1
      const next = { ...member, hash: nextHash, passwordVersion }
      db.put(userKey(member.id), next)
      db.put('audit:' + token(), { user: user.id, tenant: user.tenant, action: 'member_password_reset', memberId: member.id, role: member.role, at: now() })
      return { ok: true }
    })
  }
  async updateSuperadminPolicy(credentials: Credentials, policy: SuperadminPolicy, expected: SuperadminPolicy) {
    return this.store.write(db => {
      const user = this.requireUser(db, credentials)
      if (!permissions(db, user).roles) fail(403, 'FORBIDDEN', 'Hanya developer yang dapat mengubah izin superadmin.')
      const current = superadminPolicy(db, user.tenant)
      if (current.dashboards !== expected.dashboards || current.users !== expected.users) fail(409, 'POLICY_CHANGED', 'Izin sudah berubah. Muat ulang pengaturan role.')
      db.put(superadminPolicyKey(user.tenant), policy)
      db.put('audit:' + token(), { user: user.id, tenant: user.tenant, action: 'superadmin_policy_changed', before: current, policy, at: now() })
      return policy
    })
  }

  private newDashboard(template: TemplateId, tenant: string, owner: string, demo = false, title?: string): Dashboard {
    const id = randomUUID()
    const draft = templateDefinition(template)
    if (demo && template === 'pes') draft.datasets[0].publicDetail = true
    if (title) draft.title = title
    const slug = draft.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 54) || 'dashboard'
    return {
      id, slug: `${slug}-${id.slice(0, 8)}`, tenant, owner, template, draft, demo, draftRevision: 1, activityRevision: 0,
      accessRevision: 0, activityStatus: 'active', closedAt: null, visibility: 'invite', activeRelease: null, snapshotIds: [], releaseIds: [], mappings: {}, operators: [], grants: [],
    }
  }
  addSnapshot(db: Records, dashboard: Dashboard, condition: Condition, data: SnapshotData, fileHash: string, demo: boolean, collection?: CollectionReport[]) {
    const grains = Object.fromEntries(dashboard.draft.datasets.map(dataset => [dataset.id, dataset.grain]))
    const sameDaySnapshots = !demo
      ? dashboard.snapshotIds.map(id => db.get<Snapshot>(snapshotKey(dashboard, id))).filter((item): item is Snapshot => Boolean(item && !item.demo && item.date === condition.date))
      : []
    const existingSameDay = sameDaySnapshots.sort((a, b) => b.revision - a.revision || byCondition(b, a))[0]
    const snapshot: Snapshot = existingSameDay
      ? { ...existingSameDay, ...condition, data, compressedData: undefined, collection, hash: fileHash, demo, createdAt: now(), revision: ++dashboard.activityRevision, signature: datasetSignature(dashboard.draft), grains }
      : { id: randomUUID(), ...condition, data, collection, hash: fileHash, demo, createdAt: now(), revision: ++dashboard.activityRevision, signature: datasetSignature(dashboard.draft), grains }
    db.put(snapshotKey(dashboard, snapshot.id), snapshot)
    if (!existingSameDay) {
      dashboard.snapshotIds.push(snapshot.id)
    } else if (sameDaySnapshots.length > 1) {
      const duplicateIds = new Set(sameDaySnapshots.filter(s => s.id !== snapshot.id).map(s => s.id))
      dashboard.snapshotIds = dashboard.snapshotIds.filter(id => !duplicateIds.has(id))
      for (const dup of sameDaySnapshots) {
        if (dup.id !== snapshot.id) {
          db.put(snapshotKey(dashboard, dup.id), { ...dup, ...condition, data, compressedData: undefined, collection, hash: fileHash, revision: snapshot.revision, signature: snapshot.signature, grains })
        }
      }
    }
    dashboard.dormant = false
    dashboard.wokenAt = wibToday()
    // Compress snapshots older than 2 days (keeping the 2 newest uncompressed for fast hot reads).
    const all = dashboard.snapshotIds.map(id => db.get<Snapshot>(snapshotKey(dashboard, id))).filter((s): s is Snapshot => Boolean(s))
      .sort((a, b) => byCondition(b, a) || b.revision - a.revision)
    for (const old of all.slice(2)) {
      if (!old.compressedData && diffDays(old.date, condition.date) > 2 && Object.keys(old.data ?? {}).length > 0) {
        const compressedData = gzipSync(JSON.stringify(old.data)).toString('base64')
        db.put(snapshotKey(dashboard, old.id), { ...old, data: {}, compressedData })
      }
    }
    return snapshot
  }
  authorize(db: Records, credentials: Credentials, dashboard: Dashboard) {
    if (dashboard.archivedAt || dashboard.trashedAt || !dashboard.activeRelease) return false
    if (dashboard.demo) return !!this.user(db, credentials)
    if (dashboard.visibility === 'public' || dashboard.visibility === 'direct') return true
    const user = this.user(db, credentials)
    if (user && canEdit(db, user, dashboard)) return true
    if (user && allocatedUnits(db, user, dashboard)) return true
    const active = (grant: Grant) => !grant.expires || grant.expires > Date.now()
    if (dashboard.visibility === 'invite') return !!user && dashboard.grants.some(grant => grant.mode === 'invite' && grant.email === user.email.toLowerCase() && active(grant))
    if (!credentials.shared || !/^[\w-]{43}$/.test(credentials.shared)) return false
    const session = db.get<AccessSession>('share:' + hash(credentials.shared))
    return !!session && session.dashboardId === dashboard.id && session.expires > Date.now() && dashboard.grants.some(grant => grant.id === session.grantId && grant.mode === 'link' && active(grant))
  }
  async catalog(credentials: Credentials) {
    return this.store.read(db => {
      const user = this.requireUser(db, credentials)
      return db.list<Dashboard>('dashboard:').flatMap(dashboard => {
        if (!dashboard.activeRelease || !this.authorize(db, credentials, dashboard)) return []
        if (dashboard.visibility === 'direct' && !canEdit(db, user, dashboard)) return []
        const release = db.get<Release>(releaseKey(dashboard, dashboard.activeRelease))
        if (!release || (dashboard.visibility === 'public' && hasPersonalRows(release.definition))) return []
        const { title, description, period, satker, theme } = release.definition
        return [{ slug: dashboard.slug, title, description, period, satker, theme, template: dashboard.template, demo: dashboard.demo, activityStatus: dashboard.activityStatus, date: release.date, time: release.time, dormant: isDashboardDormant(db, dashboard) }]
      }).sort((a, b) => byCondition(b, a) || a.title.localeCompare(b.title, 'id-ID'))
    })
  }

  private report(db: Records, dashboard: Dashboard, release?: Release, ignoreDormant = false): Report {
    const rawSnapshot = release ? db.get<Snapshot>(snapshotKey(dashboard, release.snapshotId)) : latestSnapshot(db, dashboard)
    if (!rawSnapshot) fail(404, 'DATA_EMPTY', 'Belum ada data kondisi yang bisa ditampilkan.')
    const definition = release?.definition ?? dashboard.draft
    const history = dashboard.releaseIds.map(id => db.get<Release>(releaseKey(dashboard, id))!)
      .filter(item => dashboard.visibility !== 'public' || !hasPersonalRows(item.definition))
      .sort((a, b) => byCondition(b, a) || b.version - a.version)
    if (!ignoreDormant && isDashboardDormant(db, dashboard)) {
      return {
        id: dashboard.id, slug: dashboard.slug, template: dashboard.template, demo: rawSnapshot.demo,
        definition: release ? publicDefinition(definition) : definition, condition: { date: rawSnapshot.date, time: rawSnapshot.time },
        data: {}, baseline: null, baselineCondition: null, baselineReason: null,
        currentRelease: release?.id ?? '', history: history.map(({ id, date, time, createdAt, version }) => ({ id, date, time, createdAt, version })),
        activityStatus: dashboard.activityStatus, closedAt: dashboard.closedAt,
        dormant: true, dormantReason: `Data dashboard dinonaktifkan sementara karena tidak ada pembaruan lebih dari 3 hari (kondisi terakhir ${rawSnapshot.date}).`,
      }
    }
    const snapshot = inflateSnapshot(rawSnapshot)
    const previous = previousDay(snapshot.date)
    const isEarlier = (item: Snapshot) => item.id !== snapshot.id && item.demo === snapshot.demo && (!definition.baselineFrom || item.date >= definition.baselineFrom) && (byCondition(item, snapshot) < 0 || (byCondition(item, snapshot) === 0 && item.revision < snapshot.revision))
    const sortDesc = (items: Snapshot[]) => [...items].sort((a, b) => b.date.localeCompare(a.date) || b.revision - a.revision || byCondition(b, a))
    const pickFrom = (items: Snapshot[], allowSameDay: boolean): Snapshot | undefined => {
      const sorted = sortDesc(items.filter(isEarlier))
      const prevDay = sorted.filter(item => item.date === previous)
      const earlierDays = sorted.filter(item => item.date < snapshot.date)
      const sameDay = allowSameDay ? sorted.filter(item => item.date === snapshot.date) : []
      return prevDay.find(item => item.signature === snapshot.signature)
        ?? prevDay[0]
        ?? earlierDays.find(item => item.signature === snapshot.signature)
        ?? earlierDays[0]
        ?? sameDay.find(item => item.signature === snapshot.signature)
        ?? sameDay[0]
    }
    const allSnapshots = dashboard.snapshotIds.map(id => db.get<Snapshot>(snapshotKey(dashboard, id))).filter((item): item is Snapshot => Boolean(item))
    let baseline: Snapshot | undefined
    if (release) {
      const releaseSnapshots = history.filter(item => item.id !== release.id).map(item => db.get<Snapshot>(snapshotKey(dashboard, item.snapshotId))).filter((item): item is Snapshot => Boolean(item))
      const combined = new Map<string, Snapshot>()
      for (const s of [...releaseSnapshots, ...allSnapshots]) combined.set(s.id, s)
      baseline = pickFrom([...combined.values()], false)
        ?? pickFrom(allSnapshots, false)
        ?? pickFrom(releaseSnapshots, true)
        ?? pickFrom(allSnapshots, true)
    } else {
      baseline = pickFrom(allSnapshots, true)
    }
    const hydratedBaseline = baseline ? inflateSnapshot(baseline) : undefined
    const baselineData: SnapshotData = hydratedBaseline ? snapshotData(definition, hydratedBaseline, !!release) : {}
    // Per-dataset fallback: if a newly-added dataset is missing from the primary baseline, fall back to the latest earlier snapshot that has it.
    const earlierSnapshots = sortDesc(allSnapshots.filter(isEarlier))
    for (const dataset of definition.datasets) {
      if (baselineData[dataset.id]) continue
      const fallback = earlierSnapshots.find(item => {
        const hydrated = inflateSnapshot(item)
        return Boolean(hydrated.data[dataset.id]) && sameGrain(hydrated, dataset)
      })
      if (!fallback) continue
      const single = snapshotData({ ...definition, datasets: [dataset] }, inflateSnapshot(fallback), !!release)
      if (single[dataset.id]) baselineData[dataset.id] = single[dataset.id]
    }
    const hasBaseline = Object.keys(baselineData).length > 0
    const trendSnapshots = [...allSnapshots]
      .filter(item => item.demo === snapshot.demo && (!definition.baselineFrom || item.date >= definition.baselineFrom) && byCondition(item, snapshot) <= 0)
      .sort((a, b) => byCondition(a, b) || a.revision - b.revision)
    const byDate = new Map<string, Snapshot>()
    for (const item of trendSnapshots) byDate.set(item.date, item)
    const trendHistory = [...byDate.values()].slice(-14).map(item => {
      const hydrated = item.id === snapshot.id ? snapshot : inflateSnapshot(item)
      const dataMap = snapshotData(definition, hydrated, !!release)
      const datasets: Record<string, Record<string, number>> = {}
      for (const ds of definition.datasets) {
        const dsData = dataMap[ds.id]
        if (!dsData) continue
        const totals: Record<string, number> = {}
        for (const field of ds.fields) {
          if (field.unit !== 'count' && field.unit !== 'number') continue
          const reportedVal = dsData.reported?.[field.id]
          if (typeof reportedVal === 'number' && Number.isFinite(reportedVal)) {
            totals[field.id] = reportedVal
          } else {
            totals[field.id] = dsData.rows.reduce((sum, r) => sum + (typeof r.values[field.id] === 'number' ? Number(r.values[field.id]) : 0), 0)
          }
        }
        datasets[ds.id] = totals
      }
      return { date: hydrated.date, time: hydrated.time, datasets }
    })
    return {
      id: dashboard.id, slug: dashboard.slug, template: dashboard.template, demo: snapshot.demo,
      definition: release ? publicDefinition(definition) : definition, condition: { date: snapshot.date, time: snapshot.time },
      data: snapshotData(definition, snapshot, !!release), baseline: hasBaseline ? baselineData : null,
      baselineCondition: hasBaseline && hydratedBaseline ? { date: hydratedBaseline.date, time: hydratedBaseline.time } : null,
      collection: definition.widgets.some(widget => widget.type === 'schedule') ? snapshot.collection : undefined,
      baselineReason: hasBaseline ? null : baseline ? 'Definisi atau sumber H−1 berbeda.' : 'Kondisi H−1 belum tersedia.',
      currentRelease: release?.id ?? '', history: history.map(({ id, date, time, createdAt, version }) => ({ id, date, time, createdAt, version })),
      trendHistory,
      activityStatus: dashboard.activityStatus, closedAt: dashboard.closedAt,
    }
  }
  async wakeReader(credentials: Credentials, slugOrId: string, selected?: string, idLookup = false) {
    return this.store.write(db => {
      const dashboard = idLookup ? db.get<Dashboard>('dashboard:' + slugOrId) : db.list<Dashboard>('dashboard:').find(item => item.slug === slugOrId)
      if (!dashboard || !this.authorize(db, credentials, dashboard)) fail(404, 'NOT_FOUND', 'Dashboard tidak ditemukan atau akses diperlukan.')
      dashboard.dormant = false
      dashboard.wokenAt = wibToday()
      putDashboard(db, dashboard)
      const release = db.get<Release>(releaseKey(dashboard, selected || dashboard.activeRelease!))
      if (!release || (dashboard.visibility === 'public' && hasPersonalRows(release.definition))) fail(404, 'NOT_FOUND', 'Versi laporan tidak ditemukan.')
      return this.report(db, dashboard, release, true)
    })
  }
  async wakeStudio(credentials: Credentials, id: string) {
    return this.store.write(db => {
      const { dashboard } = this.protect(db, credentials, id)
      dashboard.dormant = false
      dashboard.wokenAt = wibToday()
      putDashboard(db, dashboard)
      return { ok: true }
    })
  }
  async setSleepSettings(credentials: Credentials, id: string, input: { autoSleep?: boolean; dormant?: boolean }) {
    return this.store.write(db => {
      const { dashboard } = this.protect(db, credentials, id, true)
      if (input.autoSleep !== undefined) dashboard.autoSleep = input.autoSleep
      if (input.dormant !== undefined) {
        dashboard.dormant = input.dormant
        dashboard.wokenAt = input.dormant ? null : wibToday()
      }
      putDashboard(db, dashboard)
      return { autoSleep: dashboard.autoSleep ?? true, dormant: isDashboardDormant(db, dashboard) }
    })
  }
  async reader(credentials: Credentials, slugOrId: string, selected?: string, idLookup = false) {
    return this.store.read(db => {
      const dashboard = idLookup ? db.get<Dashboard>('dashboard:' + slugOrId) : db.list<Dashboard>('dashboard:').find(item => item.slug === slugOrId)
      if (!dashboard || !this.authorize(db, credentials, dashboard)) fail(404, 'NOT_FOUND', 'Dashboard tidak ditemukan atau akses diperlukan.')
      if (selected && !dashboard.releaseIds.includes(selected)) fail(404, 'NOT_FOUND', 'Versi laporan tidak ditemukan.')
      const release = db.get<Release>(releaseKey(dashboard, selected || dashboard.activeRelease!))
      if (!release || (dashboard.visibility === 'public' && hasPersonalRows(release.definition))) fail(404, 'NOT_FOUND', 'Versi laporan tidak ditemukan.')
      return this.report(db, dashboard, release)
    })
  }
  async studio(credentials: Credentials) {
    return this.store.read(db => {
      const user = this.requireUser(db, credentials)
      return db.list<Dashboard>('dashboard:').filter(dashboard => !dashboard.demo && (dashboard.trashedAt ? canManage(db, user, dashboard) : canEdit(db, user, dashboard)))
        .map(dashboard => {
          const { id, slug, draft, template, activityStatus, visibility, activeRelease, archivedAt, trashedAt, draftRevision, region } = dashboard
          const owner = db.get<User>(userKey(dashboard.owner))
          return { id, slug, title: draft.title, template, activityStatus, visibility, activeRelease, archivedAt, trashedAt, draftRevision, region: region ?? null, owner: owner?.name ?? null, shared: dashboard.owner !== user.id && (dashboard.managers ?? []).includes(user.id), dormant: isDashboardDormant(db, dashboard), lastDate: latestSnapshot(db, dashboard)?.date ?? null }
        })
    })
  }
  protect(db: Records, credentials: Credentials, id: string, manage = false) {
    const user = this.requireUser(db, credentials)
    const dashboard = requireDashboard(db, id)
    if (dashboard.demo || !(manage ? canManage(db, user, dashboard) : canEdit(db, user, dashboard))) fail(403, 'FORBIDDEN', 'Anda tidak punya izin untuk dashboard ini.')
    if (dashboard.trashedAt) fail(404, 'DASHBOARD_TRASHED', 'Dashboard ada di Sampah Studio. Pulihkan untuk membukanya kembali.')
    return { user, dashboard }
  }
  async setTrashed(credentials: Credentials, id: string, trashed: boolean, expected: number) {
    return this.store.write(db => {
      const user = this.requireUser(db, credentials)
      const dashboard = requireDashboard(db, id)
      if (dashboard.demo || !canManage(db, user, dashboard)) fail(403, 'FORBIDDEN', 'Anda tidak punya izin menghapus atau memulihkan dashboard ini.')
      if (Boolean(dashboard.trashedAt) === trashed) return { trashedAt: dashboard.trashedAt ?? null }
      checkRevision(dashboard.draftRevision, expected)
      dashboard.trashedAt = trashed ? now() : null
      dashboard.draftRevision++
      dashboard.activityRevision++
      dashboard.accessRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, trashed ? 'trash' : 'restore', dashboard, {})
      return { trashedAt: dashboard.trashedAt }
    })
  }
  async deletePermanently(credentials: Credentials, id: string) {
    const objectKeys: string[] = []
    await this.store.write(db => {
      const user = this.requireUser(db, credentials)
      const dashboard = requireDashboard(db, id)
      if (dashboard.demo || !canManage(db, user, dashboard)) fail(403, 'FORBIDDEN', 'Anda tidak punya izin menghapus permanen dashboard ini.')
      if (!dashboard.trashedAt) fail(422, 'TRASH_REQUIRED', 'Pindahkan dashboard ke Sampah terlebih dahulu sebelum menghapus permanen.')
      for (const sid of dashboard.snapshotIds) db.delete(snapshotKey(dashboard, sid))
      for (const rid of dashboard.releaseIds) db.delete(releaseKey(dashboard, rid))
      db.delete(assignmentDetailsKey(id))
      for (const job of db.list<ImportJob>('import:')) {
        if (job.dashboardId !== id) continue
        for (const slot of Object.keys(job.files)) objectKeys.push(importObject(job.id, slot))
        db.delete('import:' + job.id)
      }
      db.delete('dashboard:' + id)
      audit(db, user.id, 'delete_permanent', dashboard, { snapshots: dashboard.snapshotIds.length, releases: dashboard.releaseIds.length })
    })
    await Promise.allSettled(objectKeys.map(key => this.objects.remove(key)))
    return { deleted: true }
  }
  private protectUpload(db: Records, credentials: Credentials, id: string) {
    const auth = this.protect(db, credentials, id)
    if (!canUpload(db, auth.user, auth.dashboard)) fail(403, 'FORBIDDEN', 'Unggahan Assignment Sub-SLS hanya tersedia bagi Admin atau Developer.')
    return auth
  }
  private protectAssignmentDetails(db: Records, credentials: Credentials, id: string) {
    const auth = this.protectUpload(db, credentials, id)
    if (auth.dashboard.template !== 'assignment') fail(404, 'NOT_FOUND', 'Rincian assignment tidak tersedia pada dashboard ini.')
    return auth
  }

  async assignmentDetails(credentials: Credentials, id: string) {
    return this.store.read(db => {
      this.protectAssignmentDetails(db, credentials, id)
      return db.get<AssignmentDetails>(assignmentDetailsKey(id)) ?? null
    })
  }

  async saveAssignmentDetails(credentials: Credentials, id: string, file: InputFile, input: Condition & { password: string; expectedRevision: number }, ip: string) {
    const user = await this.store.read(db => {
      const auth = this.protectAssignmentDetails(db, credentials, id)
      assertOpen(auth.dashboard)
      return auth.user
    })
    const rateKey = `confirm:${user.id}:${ip}`
    this.rate(rateKey)
    if (!await verify(user.hash, input.password)) fail(401, 'PASSWORD_INCORRECT', 'Kata sandi akun tidak sesuai.')
    this.attempts.delete(rateKey)
    let rows: AssignmentDetails['rows']
    try { rows = privateAssignmentRows(file) }
    catch (error) {
      if (error instanceof ImportError) fail(422, error.notice.code, error.message, error.notice.location)
      throw error
    }
    return this.store.write(db => {
      const auth = this.protectAssignmentDetails(db, credentials, id)
      assertOpen(auth.dashboard)
      if (user.id !== auth.user.id || user.passwordVersion !== auth.user.passwordVersion) fail(403, 'CONFIRM_REQUIRED', 'Konfirmasi kata sandi perlu diulang.')
      const revision = db.get<AssignmentDetails>(assignmentDetailsKey(id))?.revision ?? 0
      checkRevision(revision, input.expectedRevision)
      const details = { date: input.date, time: input.time, rows, revision: revision + 1 }
      db.put(assignmentDetailsKey(id), details)
      audit(db, user.id, 'assignment_details_update', auth.dashboard, { revision: details.revision, rows: rows.length })
      return details
    })
  }
  async create(credentials: Credentials, template: TemplateId, title?: string) {
    return this.store.write(db => {
      const user = this.requireUser(db, credentials)
      if (!permissions(db, user).dashboards) fail(403, 'FORBIDDEN', 'Anda tidak punya izin membuat dashboard.')
      const dashboard = this.newDashboard(template, user.tenant, user.id, false, title)
      if (user.region) dashboard.region = user.region
      if (template === 'pes' || template === 'susenas') for (const day of [0, 1] as const) {
        const { data, collection } = normalizeUpload(template, dashboard.draft.datasets, exampleFiles(template, day))
        this.addSnapshot(db, dashboard, { date: exampleDates[template][day], time: '14:00' }, data, `synthetic-${day}`, true, collection)
      }
      putDashboard(db, dashboard)
      audit(db, user.id, 'create', dashboard)
      return { id: dashboard.id }
    })
  }
  async createRluSumbar(credentials: Credentials, title?: string) {
    return this.store.write(db => {
      const user = this.requireUser(db, credentials)
      if (!permissions(db, user).dashboards) fail(403, 'FORBIDDEN', 'Anda tidak punya izin membuat dashboard.')
      const dashboard = this.newDashboard('custom', user.tenant, user.id, false, title?.trim() || 'Progres Rekonsiliasi Lapangan Usaha (RLU) Sumbar')
      const rluDataset: Dataset = {
        id: 'rlu',
        label: 'Rekap RLU Sumbar',
        grain: 'district',
        fields: [
          { id: 'assignment', label: 'Assignment', unit: 'count', aliases: [], nullable: false, public: true, enabled: true },
          { id: 'open', label: 'Open', unit: 'count', aliases: [], nullable: false, public: true, enabled: true },
          { id: 'draft', label: 'Draft', unit: 'count', aliases: [], nullable: false, public: true, enabled: true },
          { id: 'reject', label: 'Rejected', unit: 'count', aliases: [], nullable: false, public: true, enabled: true },
          { id: 'diolah', label: 'Diolah', unit: 'count', aliases: [], nullable: false, public: true, enabled: true },
          { id: 'submit', label: 'Submit', unit: 'count', aliases: [], nullable: false, public: true, enabled: true },
          { id: 'approve', label: 'Approve', unit: 'count', aliases: [], nullable: false, public: true, enabled: true },
          { id: 'complete', label: 'Complete', unit: 'count', aliases: [], nullable: false, public: true, enabled: true },
          { id: 'edit', label: 'Edit', unit: 'count', aliases: [], nullable: false, public: false, enabled: true },
          { id: 'revoke', label: 'Revoke', unit: 'count', aliases: [], nullable: false, public: false, enabled: true },
          { id: 'progress', label: 'Capaian Diolah', unit: 'percent', aliases: [], nullable: false, public: true, enabled: true },
        ],
      }
      dashboard.draft = {
        ...dashboard.draft,
        title: title?.trim() || 'Progres Rekonsiliasi Lapangan Usaha (RLU) Sumbar',
        description: 'Pemantauan rekapitulasi harian progres RLU Provinsi Sumatera Barat per kabupaten/kota dari FASIH.',
        period: 'PES SE2026',
        satker: 'BPS Provinsi Sumatera Barat',
        theme: 'blue',
        datasets: [rluDataset],
        widgets: [
          { id: 'rlu_progress', version: 1, type: 'progress', title: 'Capaian RLU Diolah', dataset: 'rlu', field: 'diolah', target: 'assignment', width: 'quarter' },
          { id: 'rlu_assignment', version: 1, type: 'kpi', title: 'Total Assignment', dataset: 'rlu', field: 'assignment', aggregation: 'sum', width: 'quarter' },
          { id: 'rlu_open', version: 1, type: 'kpi', title: 'Masih Open', dataset: 'rlu', field: 'open', aggregation: 'sum', width: 'quarter' },
          { id: 'rlu_draft', version: 1, type: 'kpi', title: 'Status Draft', dataset: 'rlu', field: 'draft', aggregation: 'sum', width: 'quarter' },
          { id: 'rlu_map', version: 1, type: 'map', title: 'Peta Capaian RLU Sumbar', description: 'Sebaran persentase Diolah per kabupaten/kota di Sumatera Barat.', dataset: 'rlu', field: 'diolah', target: 'assignment', width: 'full' },
          {
            id: 'rlu_table',
            version: 1,
            type: 'table',
            title: 'Rekapitulasi RLU per Kabupaten/Kota',
            dataset: 'rlu',
            fields: ['assignment', 'open', 'draft', 'reject', 'diolah', 'submit', 'approve', 'complete', 'progress'],
            width: 'full',
            provinceFooter: { enabled: true, rules: { progress: { op: 'ratioOfSums', numerator: 'diolah', denominator: 'assignment' } } },
          },
          { id: 'rlu_velocity', version: 1, type: 'velocity', title: 'Tren & Laju Pengolahan Harian', description: 'Kecepatan penambahan Diolah per hari, estimasi selesai (ETA), dan wilayah tercepat.', dataset: 'rlu', field: 'diolah', target: 'assignment', width: 'full' },
        ],
      }
      putDashboard(db, dashboard)
      audit(db, user.id, 'create_rlu_sumbar', dashboard)
      return { id: dashboard.id }
    })
  }
  async directIngest(credentials: Credentials, id: string, input: { sourceType: 'fasih_rlu_superset' | 'json_rows'; datasetId?: string; date?: string; time?: string; payload: unknown }) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id)
      if (!canUpload(db, user, dashboard)) fail(403, 'FORBIDDEN', 'Anda tidak punya izin memperbarui data dashboard ini.')
      assertOpen(dashboard)
      const targetDataset = (input.datasetId ? dashboard.draft.datasets.find(d => d.id === input.datasetId) : dashboard.draft.datasets[0])
        ?? fail(422, 'DATASET_NOT_FOUND', 'Dataset tujuan tidak ditemukan pada dashboard.')
      const condition: Condition = {
        date: input.date && dateSchema.safeParse(input.date).success ? input.date : wibToday(),
        time: input.time && timeSchema.safeParse(input.time).success ? input.time : wibTimeNow(),
      }
      let datasetData: SnapshotData[string]
      if (input.sourceType === 'fasih_rlu_superset') {
        datasetData = normalizeFasihRluPayload(input.payload)
      } else {
        const rows = Array.isArray(input.payload) ? input.payload : []
        if (!rows.length) fail(422, 'INVALID_PAYLOAD', 'Payload baris JSON kosong.')
        datasetData = {
          rows: rows.map((row, idx) => {
            const rec = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>
            const code = String(rec.code ?? idx + 1)
            const name = String(rec.name ?? code)
            const values = (rec.values && typeof rec.values === 'object' ? rec.values : rec) as Record<string, string | number | null>
            return { code, name, values }
          }),
        }
      }
      const hadSameDay = dashboard.snapshotIds.some(sid => {
        const existing = db.get<Snapshot>(snapshotKey(dashboard, sid))
        return existing && !existing.demo && existing.date === condition.date
      })
      const snapshotData: SnapshotData = { [targetDataset.id]: datasetData }
      const fileHash = hash(JSON.stringify({ sourceType: input.sourceType, condition, datasetData }))
      const snapshot = this.addSnapshot(db, dashboard, condition, snapshotData, fileHash, false)
      if (dashboard.activeRelease) {
        const release = addRelease(db, dashboard, dashboard.draft, snapshot)
        dashboard.activeRelease = release.id
      }
      putDashboard(db, dashboard)
      audit(db, user.id, 'direct_ingest', dashboard, { sourceType: input.sourceType, date: condition.date, rows: datasetData.rows.length, overwritten: hadSameDay })
      return {
        snapshotId: snapshot.id,
        date: condition.date,
        time: condition.time,
        rows: datasetData.rows.length,
        overwritten: hadSameDay,
        published: Boolean(dashboard.activeRelease),
      }
    })
  }
  async detail(credentials: Credentials, id: string) {
    return this.store.read(db => {
      const { user, dashboard } = this.protect(db, credentials, id)
      const manage = canManage(db, user, dashboard)
      const dashboardJobs = db.list<ImportJob>('import:').filter(job => job.dashboardId === id)
      const jobs = dashboardJobs.filter(job => manage || job.owner === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      const snapshot = latestSnapshot(db, dashboard)
      const applied = snapshot && dashboardJobs.find(job => job.status === 'published' && job.snapshotId === snapshot.id)
      const active = dashboard.activeRelease ? db.get<Release>(releaseKey(dashboard, dashboard.activeRelease)) : undefined
      const { grants, operators, managers = [], ...detail } = dashboard
      const self = rank(user)
      const managerCandidates = manage ? db.list<User>('user:').filter(member => member.tenant === dashboard.tenant && member.id !== dashboard.owner && rank(member) > 0 && rank(member) <= self && member.role !== 'developer')
        .map(member => ({ id: member.id, name: member.name, email: member.email, role: member.role, region: member.region ?? null, assigned: managers.includes(member.id) })) : []
      const owner = db.get<User>(userKey(dashboard.owner))
      return {
        ...detail, canManage: manage, canClose: manage, canUpload: canUpload(db, user, dashboard), aiAvailable: geminiAvailable(), aiHealth: cachedGeminiStatus(),
        owner: owner ? { id: owner.id, name: owner.name, email: owner.email, role: owner.role } : null, managers: managerCandidates,
        grants: manage ? grants.map(({ hash: _hash, ...grant }) => grant) : [],
        operators: manage ? db.list<User>('user:').filter(member => member.role === 'operator' && member.tenant === dashboard.tenant).map(member => ({ id: member.id, name: member.name, email: member.email, assigned: operators.includes(member.id) })) : [],
        jobs: jobs.map(({ data: _data, hash: _hash, mappings: _mappings, reusedFiles: _reusedFiles, baseSnapshotId: _baseSnapshotId, assignmentBatch: _assignmentBatch, ...job }) => job),
        assignmentDetails: dashboard.template === 'assignment' && canUpload(db, user, dashboard) ? db.get<AssignmentDetails>(assignmentDetailsKey(id)) : undefined,
        activePersonal: active ? hasPersonalRows(active.definition) : false,
        uploadProfile: dashboard.uploadProfile ?? (applied && (applied.files.workbook ? 'workbook' : applied.files.auto_1 ? 'auto' : 'separate')),
        savedInputs: dashboard.template === 'custom' && snapshot && applied ? { snapshotId: applied.snapshotId, date: applied.date, time: applied.time,
          files: reusableInputs(dashboard, snapshot, applied), schemaChanged: snapshot.signature !== datasetSignature(dashboard.draft) } : undefined,
        preview: dashboard.snapshotIds.length ? this.report(db, dashboard) : null,
      }
    })
  }
  async saveDraft(credentials: Credentials, id: string, body: { definition: unknown; expectedRevision: number; mappings?: Record<string, UploadMapping>; uploadProfile?: Dashboard['uploadProfile'] }) {
    const definition = safeDefinition(body.definition)
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      checkRevision(dashboard.draftRevision, body.expectedRevision)
      const original = templateDefinition(dashboard.template)
      if (dashboard.template !== 'custom' && (definition.datasets.length !== original.datasets.length || original.datasets.some(dataset => {
        const next = definition.datasets.find(item => item.id === dataset.id)
        return !next || next.join || next.grain !== dataset.grain || dataset.fields.some(field => !activeFields(next).some(item => item.id === field.id && item.unit === field.unit && item.scale === field.scale && item.derived === field.derived))
      }))) fail(422, 'REQUIRED_TEMPLATE_FIELDS', 'Kolom baku template diperlukan untuk membaca sumber kegiatan.')
      const dedicatedSlots = dashboard.template === 'susenas' ? ['workbook'] : dashboard.template === 'pes' ? ['sls_detail'] : []
      if (body.uploadProfile === 'workbook' && dashboard.template !== 'susenas' || body.uploadProfile === 'auto' && dashboard.template !== 'pes') {
        fail(422, 'INVALID_UPLOAD_PROFILE', 'Profil berkas tidak sesuai dengan templat.')
      }
      if (body.mappings && Object.keys(body.mappings).some(id => !dedicatedSlots.includes(id) && !definition.datasets.some(dataset => dataset.id === id))) {
        fail(422, 'INVALID_MAPPING', 'Pemetaan harus merujuk ke dataset pada draf.')
      }
      if (body.mappings && Object.entries(body.mappings).some(([id, mapping]) => mapping.identityColumns &&
        !definition.datasets.some(dataset => dataset.id === id && !dataset.join && dataset.grain === 'record'))) {
        fail(422, 'INVALID_COMPOSITE_KEY', 'Kunci gabungan digunakan untuk sumber Baris beridentitas.')
      }
      dashboard.mappings = Object.fromEntries(Object.entries(dashboard.mappings).filter(([id]) => {
        const before = dashboard.draft.datasets.find(dataset => dataset.id === id)
        const after = definition.datasets.find(dataset => dataset.id === id)
        return dedicatedSlots.includes(id) || after && before?.grain === after.grain
      }))
      dashboard.draft = definition
      if (body.uploadProfile) dashboard.uploadProfile = body.uploadProfile
      if (body.mappings) dashboard.mappings = { ...dashboard.mappings, ...body.mappings }
      dashboard.draftRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'draft', dashboard, { revision: dashboard.draftRevision })
      return { draftRevision: dashboard.draftRevision, definition }
    })
  }

  async aiClarify(credentials: Credentials, id: string, file: InputFile, input: { slot: string; sheet?: string; headerRow?: number; stopRow?: number; identity?: string }) {
    const { dashboard } = await this.store.read(db => this.protect(db, credentials, id))
    assertOpen(dashboard)
    const dataset = dashboard.draft.datasets.find(item => item.id === input.slot)
    if (!dataset || dataset.join) fail(422, 'AI_SLOT', 'Pilih sumber berkas yang tersedia pada draf.')
    try { return clarifyAnalysisFile(file, input) }
    catch (error) {
      if (error instanceof ImportError) fail(422, error.notice.code, error.message, error.notice.location)
      throw error
    }
  }
  async aiDraft(credentials: Credentials, id: string, file: InputFile, input: { slot: string; sheet?: string; headerRow?: number; stopRow?: number; identity?: string; grain?: 'district' | 'person'; userFocus?: string }, onProgress?: (stage: CsvAnalysisStage) => void) {
    const { user, dashboard, snapshot, manage } = await this.store.read(db => {
      const auth = this.protectUpload(db, credentials, id)
      return { ...auth, snapshot: latestSnapshot(db, auth.dashboard), manage: canManage(db, auth.user, auth.dashboard) }
    })
    assertOpen(dashboard)
    const dataset = dashboard.draft.datasets.find(item => item.id === input.slot)
    if (!dataset || dataset.join) fail(422, 'AI_SLOT', 'Pilih sumber berkas yang tersedia pada draf.')
    const design = dashboard.template === 'custom' && !snapshot?.data[dataset.id] && manage
    this.rate(`gemini:${user.id}`)
    try {
      return await suggestCsv({ ...input, file, dataset, design, definition: dashboard.draft, template: dashboard.template, expectedRevision: dashboard.draftRevision, onProgress })
    } catch (error) {
      if (error instanceof ImportError) fail(422, error.notice.code, error.message, error.notice.location)
      throw error
    }
  }
  async aiStatus(credentials: Credentials, id: string) {
    await this.store.read(db => this.protect(db, credentials, id))
    return { status: await checkGeminiStatus() }
  }
  async aiSettings(credentials: Credentials) {
    await this.store.read(db => {
      const user = this.requireUser(db, credentials)
      if (!permissions(db, user).dashboards) fail(403, 'FORBIDDEN', 'Hanya admin yang dapat mengelola pengaturan AI Gemini.')
    })
    return getGeminiSettingsSummary()
  }
  async updateAiSettings(credentials: Credentials, apiKey?: string | null) {
    await this.store.write(db => {
      const user = this.requireUser(db, credentials)
      if (!permissions(db, user).dashboards) fail(403, 'FORBIDDEN', 'Hanya admin yang dapat mengelola pengaturan AI Gemini.')
      const clean = apiKey?.trim() || ''
      if (clean) db.put('settings:gemini', { apiKey: clean, updatedAt: now(), updatedBy: user.id })
      else db.delete('settings:gemini')
      setGeminiApiKey(clean || undefined)
    })
    const status = await checkGeminiStatus()
    return { ...getGeminiSettingsSummary(), status }
  }

  async initialAnalysis(credentials: Credentials, id: string, files: InputFile[], useAi: boolean): Promise<InitialAnalysis> {
    const { dashboard, user, snapshot } = await this.store.read(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      return { user, dashboard, snapshot: latestSnapshot(db, dashboard) }
    })
    assertOpen(dashboard)
    if (dashboard.template !== 'custom' || (snapshot && !snapshot.demo)) fail(422, 'INITIAL_ANALYSIS_ONLY', 'Analisis beberapa berkas tersedia sebelum penerapan data pertama pada dashboard kustom.')
    if (!files.length || files.length > 8) fail(422, 'INITIAL_FILE_COUNT', 'Pilih satu sampai delapan berkas.')
    if (useAi) this.rate(`gemini:${user.id}`)
    try {
      const inspected = files.map(inspectInitialFile)
      const sources = inspected.map(({ profile }) => profile)
      const relations: InitialRelation[] = []
      const keyWords = (name: string) => name.split(/[ _-]+/).filter(Boolean).sort().join(' ')
      for (const [from, a] of inspected.entries()) for (const [to, b] of inspected.entries()) {
        if (from === to) continue
        for (const left of a.profile.columns) for (const right of b.profile.columns) {
          if (!right.primary || !a.keys.has(left.index) || !b.keys.has(right.index)) continue
          const header = keyWords(left.header)
          const sameNamedKey = header === keyWords(right.header) && /\b(?:id|kode|code|key)\b/.test(header) && header.includes(' ')
          const sameGeography = left.grain && left.grain === right.grain && left.grain !== 'person'
          if (!sameNamedKey && !sameGeography) continue
          const ids = a.keys.get(left.index)!
          const lookup = b.keys.get(right.index)!
          let matched = 0
          for (const key of ids) if (lookup.has(key)) matched++
          if (matched >= 2 && matched / ids.size >= .8) relations.push({
            from: { source: from, column: left.index }, to: { source: to, column: right.index }, matched, total: ids.size,
          })
        }
      }
      const ranked = relations.sort((a, b) => b.matched / b.total - a.matched / a.total || b.matched - a.matched).slice(0, 20)
      const advice = useAi && await suggestInitialLayout(sources, ranked)
      if (advice) {
        for (const item of advice.sources) {
          const source = sources[item.source]
          if (!source) continue
          const identity = source.columns.find(column => column.index === item.identity && column.primary)
          if (identity && (!identity.private || identity.index === source.identity) &&
            (!source.grain || source.grain === 'record' || source.grain === identity.grain)) {
            source.identity = identity.index
            source.grain = identity.grain ?? 'record'
          }
          const actual = source.columns.find(column => column.index === item.progress?.actual && !column.private)
          const target = source.columns.find(column => column.index === item.progress?.target && !column.private)
          if (item.progress && actual && (actual.unit === 'percent' && item.progress.target === undefined ||
            target && target.index !== actual.index && target.unit === actual.unit && ['count', 'number'].includes(actual.unit) && /target|sasaran/i.test(target.header))) {
            source.progress = item.progress
          }
        }
        for (const index of advice.relations) if (ranked[index]) ranked[index].preferred = true
      }
      return { sources, relations: ranked, expectedRevision: dashboard.draftRevision, method: advice ? 'gemini' : 'local',
        warning: useAi && !advice ? 'Gemini belum tersedia. Hasil pemeriksaan struktur lokal tetap dapat digunakan.' : undefined,
        preview: useAi ? inspected.map(source => source.preview()) : undefined }
    } catch (error) {
      if (error instanceof ImportError) fail(422, error.notice.code, error.message, error.notice.location)
      throw error
    }
  }

  async inspectSource(credentials: Credentials, id: string, slot: string, file: InputFile, mapping: UploadMapping) {
    const dataset = await this.store.read(db => {
      const { dashboard } = this.protectUpload(db, credentials, id)
      const dataset = dashboard.draft.datasets.find(item => item.id === slot && !item.join)
      const isTemplateInput = dashboard.template === 'pes' && /^(auto_[123]|sls_detail)$/.test(slot) || dashboard.template === 'susenas' && slot === 'workbook'
      if (!dataset && !isTemplateInput) fail(422, 'INVALID_SOURCE', 'Sumber berkas tidak tersedia pada draf.')
      return dataset
    })
    try { return previewSource(file, dataset, mapping) }
    catch (error) {
      if (error instanceof ImportError) fail(422, error.notice.code, error.message, error.notice.location)
      throw error
    }
  }

  async previewJoin(credentials: Credentials, id: string, expectedRevision: number, candidate: unknown, files: Record<string, InputFile>, mappings: Record<string, UploadMapping>) {
    const { dashboard, snapshot } = await this.store.read(db => {
      const { dashboard } = this.protect(db, credentials, id, true)
      assertOpen(dashboard)
      if (dashboard.template !== 'custom') fail(422, 'JOIN_CUSTOM_ONLY', 'Penggabungan tersedia pada dashboard Susun sendiri.')
      checkRevision(dashboard.draftRevision, expectedRevision)
      return { dashboard, snapshot: latestSnapshot(db, dashboard) }
    })
    const dataset = safeDefinition({ ...dashboard.draft, datasets: [...dashboard.draft.datasets, candidate] }).datasets.at(-1)!
    if (!dataset.join) fail(422, 'INVALID_JOIN', 'Pilih hubungan antara dua sumber.')
    const sourceIds = [dataset.join.left.dataset, dataset.join.right.dataset]
    if (Object.keys(files).length && (Object.keys(files).length !== 2 || sourceIds.some(slot => !Object.hasOwn(files, slot)))) {
      fail(422, 'JOIN_SOURCE_REQUIRED', 'Pilih berkas baru untuk kedua sumber, atau gunakan kedua sumber dari kondisi yang sudah diterapkan.')
    }
    try {
      const resolveSource = (slot: string, seen = new Set<string>()): SnapshotData[string] => {
        if (seen.has(slot)) fail(422, 'JOIN_CYCLE', 'Terjadi siklus pada penggabungan sumber.')
        seen.add(slot)
        const source = dashboard.draft.datasets.find(item => item.id === slot)!
        const file = files[slot]
        const current = snapshot && sameGrain(snapshot, source) ? snapshot.data[slot] : undefined
        if (file) return readDataset(file, source, mappings[slot] ?? dashboard.mappings[slot] ?? {}, false)
        if (current) return applyFormulas(source, current)
        if (source.join) {
          const leftData = resolveSource(source.join.left.dataset, new Set(seen))
          const rightData = resolveSource(source.join.right.dataset, new Set(seen))
          return joinDataset(source, { [source.join.left.dataset]: leftData, [source.join.right.dataset]: rightData }).data
        }
        fail(422, 'JOIN_SOURCE_REQUIRED', 'Pilih berkas untuk kedua sumber sebelum memeriksa hasil penggabungan.')
      }
      const data = Object.fromEntries(sourceIds.map(slot => [slot, resolveSource(slot)]))
      const result = joinDataset(dataset, data)
      return { matched: result.matched, unmatched: result.unmatched, rows: result.data.rows.slice(0, 6), condition: Object.keys(files).length ? undefined : snapshot && { date: snapshot.date, time: snapshot.time } }
    } catch (error) {
      if (error instanceof ImportError) fail(422, error.notice.code, error.message, error.notice.location)
      throw error
    }
  }

  async prepare(credentials: Credentials, id: string, condition: Condition, files: Record<string, InputFile>, inputMappings: Record<string, UploadMapping> | undefined, reuseSnapshot?: string) {
    const { user, dashboard, applied, schemaChanged } = await this.store.read(db => {
      const auth = this.protectUpload(db, credentials, id)
      if (!reuseSnapshot) return { ...auth, applied: undefined, schemaChanged: false }
      const snapshot = latestSnapshot(db, auth.dashboard)
      if (auth.dashboard.template !== 'custom' || snapshot?.id !== reuseSnapshot) {
        fail(409, 'SOURCE_CONDITION_CHANGED', 'Kondisi sumber tersimpan berubah. Muat ulang halaman dan periksa berkas untuk kondisi ini.')
      }
      const sameCondition = byCondition(condition, snapshot) === 0
      const job = db.list<ImportJob>('import:').find(job => job.dashboardId === id && job.status === 'published' && job.snapshotId === snapshot.id)
      if (!job) fail(409, 'SOURCE_CONDITION_CHANGED', 'Berkas untuk kondisi ini perlu diunggah kembali.')
      return { ...auth, applied: { ...job, sameCondition, files: reusableInputs(auth.dashboard, snapshot, job) }, schemaChanged: snapshot.signature !== datasetSignature(auth.dashboard.draft) }
    })
    assertOpen(dashboard)
    const mappings = inputMappings ?? dashboard.mappings
    let detailRows: AssignmentDetails['rows'] | undefined
    const batchSlots = Object.keys(files).filter(slot => /^assignment_auto_\d+$/.test(slot))
    if (batchSlots.length) {
      if (dashboard.template !== 'assignment' || batchSlots.length !== Object.keys(files).length) fail(422, 'FILE_SLOTS', 'Pilih berkas ringkasan atau rincian UB pada dashboard Assignment Sub-SLS.')
      try {
        files = resolveAssignmentBatch(batchSlots.map(slot => files[slot]), mappings.assignment)
        if (files.assignment_detail) detailRows = privateAssignmentRows(files.assignment_detail)
      } catch (error) {
        if (error instanceof ImportError) fail(422, error.notice.code, error.message, error.notice.location)
        throw error
      }
    }
    const slots = Object.keys(files)
    if (!slots.length && (!schemaChanged || !applied?.sameCondition || dashboard.draft.datasets.some(dataset => !dataset.join && !Object.hasOwn(applied?.files ?? {}, dataset.id)))) {
      fail(422, 'FILE_REQUIRED', 'Pilih setidaknya satu berkas untuk diunggah.')
    }
    const reused = applied ? await Promise.all(dashboard.draft.datasets.filter(({ id }) => !Object.hasOwn(files, id) && Object.hasOwn(applied.files, id)).map(async ({ id: slot, label }) => {
      const objectJob = applied.reusedFiles?.[slot] ?? applied.id
      try {
        const bytes = await this.objects.get(importObject(objectJob, slot))
        return { slot, objectJob, file: { name: applied.files[slot], bytes } }
      } catch {
        fail(503, 'SOURCE_UNAVAILABLE', `Berkas tersimpan untuk ${label} belum dapat dibaca. Pilih berkas kembali.`)
      }
    })) : []
    const allFiles = { ...Object.fromEntries(reused.map(({ slot, file }) => [slot, file])), ...files }
    const autoSlots = ['auto_1', 'auto_2', 'auto_3']
    const completeBatch = dashboard.template === 'pes' && autoSlots.every(slot => Object.hasOwn(files, slot))
    const contents = Object.entries(allFiles).map(([slot, file]) => [
      completeBatch && autoSlots.includes(slot) ? 'auto' : slot,
      file.name.toLowerCase().split('.').at(-1),
      hash(file.bytes),
    ]).sort()
    const signature = datasetSignature(dashboard.draft)
    const fileHash = hash(JSON.stringify([condition, contents, mappings, signature]))
    const summaryHash = detailRows && files.assignment ? hash(JSON.stringify([condition, contents.filter(([slot]) => slot === 'assignment'), mappings, signature])) : undefined
    const objectSlots = slots.filter(slot => !detailRows || slot !== 'assignment_detail')
    const jobId = randomUUID()
    const discard = () => Promise.allSettled(objectSlots.map(slot => this.objects.remove(importObject(jobId, slot))))
    let result
    try {
      for (const slot of objectSlots) {
        try {
          await this.objects.put(importObject(jobId, slot), files[slot].bytes)
        } catch {
          await discard()
          fail(503, 'STORAGE_UNAVAILABLE', 'Berkas belum tersimpan. Coba unggah lagi.')
        }
      }
      result = await this.store.write(db => {
        const current = this.protectUpload(db, credentials, id).dashboard
        assertOpen(current)
        const details = detailRows ? db.get<AssignmentDetails>(assignmentDetailsKey(id)) : undefined
        if (details && byCondition(condition, details) < 0) fail(409, 'ASSIGNMENT_DETAILS_OLDER', 'Tanggal dan jam rincian lebih lama daripada rincian aktif. Untuk menambah riwayat, pilih berkas ringkasan saja.')
        if (reused.length && latestSnapshot(db, current)?.id !== reuseSnapshot) {
          fail(409, 'SOURCE_CONDITION_CHANGED', 'Berkas untuk kondisi ini sudah berubah. Muat ulang dan buat pemeriksaan baru.')
        }
        const previous = db.list<ImportJob>('import:').find(job => {
          if (job.dashboardId !== id || job.owner !== user.id || job.hash !== fileHash) return false
          return job.status === 'published' || (
            ['ready', 'uploaded', 'validating'].includes(job.status) &&
            job.activityRevision === current.activityRevision && job.draftRevision === current.draftRevision &&
            (!job.assignmentBatch || job.assignmentBatch.expectedRevision === (details?.revision ?? 0)) &&
            (!job.baseSnapshotId || job.baseSnapshotId === reuseSnapshot)
          )
        })
        if (previous) return this.importPreview(db, current, previous)
        const pending = db.list<ImportJob>('import:').filter(job => job.dashboardId === id && ['uploaded', 'validating'].includes(job.status))
        if (pending.length >= 5) fail(429, 'IMPORT_LIMIT', 'Terlalu banyak berkas menunggu. Coba kembali sebentar lagi.')
        checkRevision(current.activityRevision, dashboard.activityRevision)
        checkRevision(current.draftRevision, dashboard.draftRevision)
        const job: ImportJob = {
          id: jobId, dashboardId: id, owner: user.id, ...condition, hash: fileHash, status: 'uploaded', warnings: [], errors: [],
          mappings, draftRevision: current.draftRevision, activityRevision: current.activityRevision, createdAt: now(),
          files: Object.fromEntries(Object.entries(allFiles).map(([slot, file]) => [slot, file.name])),
          ...(detailRows && { assignmentBatch: { rows: detailRows, expectedRevision: details?.revision ?? 0, summaryHash }, assignmentDetailRows: detailRows.length }),
          ...(reused.length ? { reusedFiles: Object.fromEntries(reused.map(({ slot, objectJob }) => [slot, objectJob])), baseSnapshotId: reuseSnapshot } : {}),
        }
        db.put('import:' + job.id, job)
        audit(db, user.id, 'import_upload', current, { jobId: job.id })
        return this.importPreview(db, current, job)
      })
    } catch (error) {
      // Keep staged objects if the final write result could not be determined.
      if (error instanceof Error && 'getStatus' in error) await discard()
      throw error
    }
    if (result.id !== jobId) await discard()
    else this.imports.send(result.id)
    return result
  }
  startImports() { this.imports.start(id => this.processImports(id)) }
  private async processImports(requested?: string) {
    if (this.importRunning) return
    this.importRunning = true
    try { await this.runImport(requested) } finally { this.importRunning = false }
  }
  private async runImport(requested?: string) {
    const pending = (job: ImportJob) => (!requested || requested === job.id) && (job.status === 'uploaded' || (job.status === 'validating' && (job.lease ?? 0) <= Date.now()))
    if (!await this.store.read(db => db.list<ImportJob>('import:').some(pending))) return
    const claim = randomUUID()
    const work = await this.store.write(db => {
      const job = db.list<ImportJob>('import:').find(pending)
      if (!job) return
      const dashboard = requireDashboard(db, job.dashboardId)
      job.status = 'validating'
      job.claim = claim
      job.lease = Date.now() + 90_000
      db.put('import:' + job.id, job)
      return { job, dashboard }
    })
    if (!work) return
    const { job, dashboard } = work
    let data: SnapshotData | undefined
    let sources: Record<string, string> | undefined
    let collection: CollectionReport[] | undefined
    let warnings: Notice[] = []
    let status: ImportJob['status'] = 'ready'
    const errors: Notice[] = []
    try {
      const inputs = Object.entries(job.files).filter(([slot]) => !job.assignmentBatch || slot !== 'assignment_detail')
      const files = Object.fromEntries(await Promise.all(inputs.map(async ([slot, name]) => [slot, { name, bytes: await this.objects.get(importObject(job.reusedFiles?.[slot] ?? job.id, slot)) }])))
      if (job.assignmentBatch && !inputs.length) data = {}
      else ({ data, warnings, collection, sources } = normalizeUpload(dashboard.template, dashboard.draft.datasets, files, job.mappings))
      for (const slot of sampleSlots(dashboard.template, data)) errors.push({ code: 'EXAMPLE_DATA', message: `Dataset ${slot} masih berisi berkas contoh yang disediakan. Ganti dengan data kegiatan untuk menerbitkannya.` })
    } catch (error) {
      if (error instanceof ImportError) errors.push(error.notice)
      else {
        console.error('IMPORT_FAILED', job.id, error)
        status = 'failed'
        const detail = error instanceof Error && error.message ? ` (${error.message})` : ''
        errors.push({ code: 'IMPORT_FAILED', message: `Berkas belum dapat diproses${detail}. Coba unggah kembali.` })
      }
    }
    await this.store.write(db => {
      const saved = db.get<ImportJob>('import:' + job.id)
      if (!saved || saved.claim !== claim) return
      const current = requireDashboard(db, job.dashboardId)
      const owner = db.get<User>('user:' + job.owner)
      if (!owner || !canUpload(db, owner, current)) errors.push({ code: 'FORBIDDEN', message: 'Izin unggah pada dashboard telah berubah.' })
      else if (current.activityStatus === 'closed') errors.push({ code: 'ACTIVITY_CLOSED', message: 'Kegiatan ditutup sebelum pemeriksaan selesai.' })
      else if (current.activityRevision !== job.activityRevision || current.draftRevision !== job.draftRevision) errors.push({ code: 'REVISION_CONFLICT', message: 'Dashboard berubah. Buat pratinjau ulang untuk data ini.' })
      saved.status = status === 'failed' ? status : errors.length ? 'invalid' : 'ready'
      saved.data = saved.status === 'ready' ? data : undefined
      saved.sources = sources
      saved.collection = saved.status === 'ready' ? collection : undefined
      if (saved.status !== 'ready') delete saved.assignmentBatch
      saved.errors = errors
      saved.warnings = warnings
      delete saved.lease
      delete saved.claim
      db.put('import:' + job.id, saved)
      audit(db, job.owner, 'import_preview', current, { jobId: job.id, status: saved.status })
    })
  }
  private importPreview(db: Records, dashboard: Dashboard, job: ImportJob) {
    const previous = latestSnapshot(db, dashboard)
    const differences = Object.entries(job.data ?? {}).map(([id, data]) => {
      const from = previous?.data[id]
      const totalField = dashboard.template === 'assignment' ? 'total_semua_assignment' : 'target'
      const target = aggregate(data, totalField).value
      const before = from && !previous?.demo ? aggregate(from, totalField).value : null
      const newCodes = data.rows.filter(row => !from?.rows.some(item => item.code === row.code)).map(row => row.name)
      const gone = from?.rows.filter(row => !data.rows.some(item => item.code === row.code)).map(row => row.name) ?? []
      return { id, source: job.sources?.[id] ?? job.files[id] ?? job.files.workbook, rows: data.rows.length, detailed: data.detail?.filter(row => row.level === 'sls').length, target, before, newCodes, gone, samples: data.rows.slice(0, 3), reported: data.reported }
    })
    const { data: _data, collection, claim: _claim, lease: _lease, reusedFiles: _reusedFiles, baseSnapshotId: _baseSnapshotId, assignmentBatch: _assignmentBatch, ...publicJob } = job
    return { ...publicJob, differences, collection: collection?.map(({ date, time, rows }) => ({ date, time, count: rows.length })) }
  }
  private getJob(db: Records, credentials: Credentials, id: string) {
    const job = db.get<ImportJob>('import:' + id) ?? fail(404, 'NOT_FOUND', 'Pekerjaan unggahan tidak ditemukan.')
    const { user, dashboard } = this.protectUpload(db, credentials, job.dashboardId)
    if (job.owner !== user.id && !canManage(db, user, dashboard)) fail(404, 'NOT_FOUND', 'Pekerjaan unggahan tidak ditemukan.')
    return { job, user, dashboard }
  }
  async preview(credentials: Credentials, id: string) {
    if (this.onDemandJobs) {
      const { job } = await this.store.read(db => this.getJob(db, credentials, id))
      if (job.status === 'uploaded' || (job.status === 'validating' && (job.lease ?? 0) <= Date.now())) await this.processImports(id)
    }
    return this.store.read(db => { const { dashboard, job } = this.getJob(db, credentials, id); return this.importPreview(db, dashboard, job) })
  }
  async confirm(credentials: Credentials, id: string, password: string, ip: string) {
    const { user, job } = await this.store.read(db => this.getJob(db, credentials, id))
    if (job.status !== 'ready') fail(409, 'IMPORT_NOT_READY', 'Pekerjaan ini belum siap diterapkan.')
    this.rate(`confirm:${user.id}:${ip}`)
    if (!await verify(user.hash, password)) fail(401, 'PASSWORD_INCORRECT', 'Kata sandi akun tidak sesuai.')
    this.attempts.delete(`confirm:${user.id}:${ip}`)
    const proof = token()
    await this.store.write(db => db.put<Proof>('proof:' + hash(proof), { userId: user.id, jobId: id, dashboardId: job.dashboardId, hash: job.hash, expires: Date.now() + 180_000, passwordVersion: user.passwordVersion }))
    return { proof }
  }
  async commit(credentials: Credentials, id: string, body: { proof: string; hash: string; idempotencyKey: string; reason?: string }) {
    return this.store.write(db => {
      const { job, user, dashboard } = this.getJob(db, credentials, id)
      if (job.status === 'published' && job.commitKey === body.idempotencyKey && job.hash === body.hash) return { snapshotId: job.snapshotId, releaseId: job.appliedRelease }
      assertOpen(dashboard)
      if (job.status !== 'ready' || !job.data) fail(409, 'IMPORT_NOT_READY', 'Pekerjaan ini sudah diterapkan atau masih memerlukan koreksi.')
      checkRevision(dashboard.activityRevision, job.activityRevision)
      checkRevision(dashboard.draftRevision, job.draftRevision)
      if (job.baseSnapshotId && latestSnapshot(db, dashboard)?.id !== job.baseSnapshotId) {
        fail(409, 'SOURCE_CONDITION_CHANGED', 'Berkas untuk kondisi ini sudah berubah. Muat ulang dan buat pemeriksaan baru.')
      }
      const proofKey = 'proof:' + hash(body.proof)
      const proof = db.get<Proof>(proofKey)
      if (!proof || proof.expires <= Date.now() || proof.jobId !== id || proof.userId !== user.id || proof.dashboardId !== dashboard.id || proof.hash !== job.hash || job.hash !== body.hash || (proof.passwordVersion ?? 0) !== (user.passwordVersion ?? 0)) fail(403, 'CONFIRM_REQUIRED', 'Konfirmasi kata sandi untuk pratinjau ini perlu diulang.')
      if (job.warnings.length && !body.reason) fail(422, 'REASON_REQUIRED', 'Tulis alasan untuk menerapkan unggahan dengan peringatan.')
      const condition = { date: job.date, time: job.time }
      const batch = job.assignmentBatch
      if (batch) {
        const revision = db.get<AssignmentDetails>(assignmentDetailsKey(dashboard.id))?.revision ?? 0
        checkRevision(revision, batch.expectedRevision)
      }
      let snapshotId: string | undefined
      if (!batch || Object.hasOwn(job.data, 'assignment')) {
        const summaryHash = batch?.summaryHash ?? job.hash
        const duplicate = dashboard.snapshotIds.map(snapshot => db.get<Snapshot>(snapshotKey(dashboard, snapshot))!).find(item => item.hash === summaryHash)
        if (duplicate && !batch) fail(409, 'DUPLICATE_SNAPSHOT', 'Data dengan kondisi dan pemetaan yang sama sudah tersimpan.')
        if (duplicate) snapshotId = duplicate.id
        else {
          const active = dashboard.activeRelease ? db.get<Release>(releaseKey(dashboard, dashboard.activeRelease)) : undefined
          const snapshot = this.addSnapshot(db, dashboard, condition, job.data, summaryHash, false, job.collection)
          snapshotId = snapshot.id
          if (active && datasetSignature(active.definition) === snapshot.signature) {
            const release = addRelease(db, dashboard, active.definition, snapshot)
            if (byCondition(release, active) >= 0) dashboard.activeRelease = release.id
          }
          if (!(dashboard.template === 'pes' && Object.hasOwn(job.files, 'auto_1'))) dashboard.mappings = job.mappings
        }
      }
      if (batch) db.put<AssignmentDetails>(assignmentDetailsKey(dashboard.id), { ...condition, rows: batch.rows, revision: batch.expectedRevision + 1 })
      job.status = 'published'
      job.snapshotId = snapshotId
      job.commitKey = body.idempotencyKey
      job.appliedRelease = dashboard.activeRelease
      delete job.data
      delete job.collection
      delete job.assignmentBatch
      db.put('import:' + id, job)
      db.delete(proofKey)
      putDashboard(db, dashboard)
      audit(db, user.id, 'import_commit', dashboard, { jobId: id, snapshotId, assignmentDetailRows: job.assignmentDetailRows, reason: body.reason })
      return { snapshotId, releaseId: dashboard.activeRelease }
    })
  }

  private applySlug(db: Records, dashboard: Dashboard, rawSlug?: string) {
    if (!rawSlug || rawSlug === dashboard.slug) return
    const parsed = slugSchema.safeParse(rawSlug)
    if (!parsed.success) fail(422, 'INVALID_SLUG', parsed.error.issues[0].message)
    const conflict = db.list<Dashboard>('dashboard:').some(item => item.id !== dashboard.id && item.slug === parsed.data)
    if (conflict) fail(409, 'SLUG_TAKEN', 'Alamat tautan tersebut sudah digunakan dashboard lain. Pilih nama lain.')
    dashboard.slug = parsed.data
  }
  async updateSlug(credentials: Credentials, id: string, slug: string) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      this.applySlug(db, dashboard, slug)
      putDashboard(db, dashboard)
      audit(db, user.id, 'slug', dashboard, { slug: dashboard.slug })
      return { slug: dashboard.slug }
    })
  }
  async publish(credentials: Credentials, id: string, expected: number, visibility: Visibility, slug?: string) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      checkRevision(dashboard.draftRevision, expected)
      checkPersonalAccess(dashboard.draft, visibility, dashboard.template)
      this.applySlug(db, dashboard, slug)
      const snapshots = dashboard.snapshotIds.map(item => db.get<Snapshot>(snapshotKey(dashboard, item))!).filter(snapshot => !snapshot.demo)
        .filter(snapshot => snapshot.signature === datasetSignature(dashboard.draft)).sort((a, b) => byCondition(a, b) || a.revision - b.revision)
      if (!snapshots.length) fail(422, 'DATA_REQUIRED', dashboard.template === 'records' ? 'Unggah data rincian sebelum menerbitkan dashboard.' : 'Terapkan semua berkas kegiatan dengan definisi saat ini sebelum menerbitkan dashboard.')
      if (!dashboard.draft.widgets.length && dashboard.template !== 'records') fail(422, 'WIDGET_REQUIRED', 'Tambahkan komponen agar dashboard dapat ditampilkan.')
      for (const snapshot of snapshots.slice(0, -1)) if (!dashboard.releaseIds.some(release => db.get<Release>(releaseKey(dashboard, release))!.snapshotId === snapshot.id)) addRelease(db, dashboard, dashboard.draft, snapshot)
      const release = addRelease(db, dashboard, dashboard.draft, snapshots.at(-1)!)
      if (dashboard.visibility !== visibility || dashboard.archivedAt) dashboard.accessRevision++
      dashboard.archivedAt = null
      dashboard.visibility = visibility
      dashboard.activeRelease = release.id
      dashboard.draftRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'publish', dashboard, { releaseId: release.id, visibility })
      return { releaseId: release.id, slug: dashboard.slug }
    })
  }
  async rollback(credentials: Credentials, id: string, releaseId: string, expected: number) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      checkRevision(dashboard.draftRevision, expected)
      const previous = db.get<Release>(releaseKey(dashboard, releaseId)) ?? fail(404, 'NOT_FOUND', 'Rilis tidak ditemukan.')
      checkPersonalAccess(previous.definition, dashboard.visibility, dashboard.template)
      const snapshot = db.get<Snapshot>(snapshotKey(dashboard, previous.snapshotId))!
      const release = addRelease(db, dashboard, previous.definition, snapshot)
      dashboard.activeRelease = release.id
      dashboard.draftRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'rollback', dashboard, { releaseId: release.id, previous: releaseId })
      return { releaseId: release.id }
    })
  }
  async changeStatus(credentials: Credentials, id: string, close: boolean, revision: number, reason?: string) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      if (!canManage(db, user, dashboard)) fail(403, 'FORBIDDEN', 'Anda tidak punya izin mengubah status kegiatan.')
      checkRevision(dashboard.activityRevision, revision)
      const status = close ? 'closed' : 'active'
      if (dashboard.activityStatus === status) return { activityStatus: status, activityRevision: revision }
      dashboard.activityStatus = status
      dashboard.closedAt = close ? now() : null
      dashboard.activityRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, close ? 'close' : 'reopen', dashboard, { reason })
      return { activityStatus: status, activityRevision: dashboard.activityRevision }
    })
  }

  async changeAccess(credentials: Credentials, id: string, visibility: Visibility) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      const active = dashboard.activeRelease ? db.get<Release>(releaseKey(dashboard, dashboard.activeRelease)) : undefined
      checkPersonalAccess(active?.definition ?? dashboard.draft, visibility, dashboard.template)
      if (dashboard.visibility === visibility) return { visibility }
      dashboard.visibility = visibility
      dashboard.accessRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'access', dashboard, { visibility })
      return { visibility }
    })
  }
  async archive(credentials: Credentials, id: string, expected: number, reason?: string) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      checkRevision(dashboard.draftRevision, expected)
      if (!dashboard.activeRelease) fail(422, 'NOT_PUBLISHED', 'Terbitkan dashboard sebelum mengarsipkannya.')
      if (dashboard.archivedAt) return { archivedAt: dashboard.archivedAt }
      dashboard.archivedAt = now()
      dashboard.draftRevision++
      dashboard.accessRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'archive', dashboard, { reason })
      return { archivedAt: dashboard.archivedAt }
    })
  }
  async grant(credentials: Credentials, id: string, invite?: string, hours?: number) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      if (!invite && dashboard.template === 'records') fail(422, 'RECORDS_REQUIRE_ACCOUNTS', 'Data rincian individu tidak dapat dibagikan melalui tautan berkode.')
      const secret = invite ? undefined : token()
      if (dashboard.grants.length >= 50) fail(422, 'GRANT_LIMIT', 'Cabut undangan atau tautan sebelum menambahkan izin baru.')
      const grant: Grant = invite ? { mode: 'invite', id: randomUUID(), email: invite.toLowerCase() } : { mode: 'link', id: randomUUID(), hash: hash(secret!), expires: hours ? Date.now() + hours * 3_600_000 : undefined }
      if (invite) dashboard.grants = dashboard.grants.filter(item => item.email !== grant.email)
      else dashboard.grants = dashboard.grants.filter(item => item.mode !== 'link')
      dashboard.grants.push(grant)
      dashboard.accessRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'grant', dashboard, { grantId: grant.id, mode: grant.mode })
      return { id: grant.id, slug: dashboard.slug, secret }
    })
  }
  async revoke(credentials: Credentials, id: string, grant: string) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      dashboard.grants = dashboard.grants.filter(item => item.id !== grant)
      dashboard.accessRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'revoke', dashboard, { grantId: grant })
      return { ok: true }
    })
  }
  async exchange(slug: string, secret: string, ip: string) {
    this.rate(`share:${ip}`)
    const value = token()
    return this.store.write(db => {
      const dashboard = db.list<Dashboard>('dashboard:').find(item => item.slug === slug)
      const grant = dashboard?.grants.find(item => item.mode === 'link' && item.hash === hash(secret) && (!item.expires || item.expires > Date.now()))
      if (!dashboard?.activeRelease || dashboard.archivedAt || dashboard.trashedAt || !['link', 'direct'].includes(dashboard.visibility) || !grant) fail(404, 'NOT_FOUND', 'Tautan tidak berlaku atau sudah dicabut.')
      db.put<AccessSession>('share:' + hash(value), { dashboardId: dashboard.id, grantId: grant.id, expires: Math.min(Date.now() + duration, grant.expires ?? Infinity) })
      return { value, slug }
    })
  }
  async operators(credentials: Credentials, id: string, memberId: string, enabled: boolean) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      const member = db.get<User>('user:' + memberId)
      if (!member || member.tenant !== dashboard.tenant || member.role !== 'operator') fail(404, 'NOT_FOUND', 'Operator tidak ditemukan pada satker.')
      dashboard.operators = [...new Set([...dashboard.operators.filter(operator => operator !== memberId), ...(enabled ? [memberId] : [])])]
      dashboard.accessRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'operator', dashboard, { memberId, enabled })
      return { ok: true }
    })
  }
  async setManager(credentials: Credentials, id: string, memberId: string, enabled: boolean) {
    return this.store.write(db => {
      const { user, dashboard } = this.protect(db, credentials, id, true)
      const member = db.get<User>(userKey(memberId))
      if (!member || member.tenant !== dashboard.tenant || !rank(member) || member.role === 'developer') fail(404, 'NOT_FOUND', 'Akun pengelola tidak ditemukan pada satker.')
      if (member.id === dashboard.owner) fail(422, 'OWNER_FIXED', 'Pembuat dashboard selalu menjadi pengelola.')
      if (rank(member) > rank(user)) fail(403, 'FORBIDDEN', 'Dashboard hanya dapat diberikan kepada role yang setara atau di bawah Anda.')
      dashboard.managers = [...new Set([...(dashboard.managers ?? []).filter(item => item !== memberId), ...(enabled ? [memberId] : [])])]
      dashboard.accessRevision++
      putDashboard(db, dashboard)
      audit(db, user.id, 'manager', dashboard, { memberId, enabled })
      return { ok: true }
    })
  }
  async formula(credentials: Credentials, id: string, datasetId: string, fieldId: string, formula: string) {
    return this.store.read(db => {
      const { dashboard } = this.protect(db, credentials, id, true)
      const dataset = structuredClone(dashboard.draft.datasets.find(item => item.id === datasetId))
      if (!dataset) fail(422, 'DATASET_UNKNOWN', 'Dataset tidak tersedia.')
      const field = dataset.fields.find(item => item.id === fieldId)
      if (field) field.formula = formula
      else dataset.fields.push({ id: fieldId, label: fieldId, public: true, nullable: true, unit: 'number', aliases: [], formula })
      let tree
      try { compileFormulas(dataset); tree = parseFormula(formula, dataset) }
      catch (error) { fail(422, 'INVALID_FORMULA', (error as Error).message) }
      const data = latestSnapshot(db, dashboard)?.data[datasetId]
      const rows = data ? applyFormulas(dataset, data).rows.slice(0, 4) : []
      return { dependencies: [...tree.fields].map(key => ({ id: key, label: dataset.fields.find(field => field.id === key)?.label ?? key })), rows: rows.map(row => ({ name: row.name, ...evaluate(tree.expression, row.values) })) }
    })
  }
}

export const uploadSchema = z.object({ date: dateSchema, time: timeSchema, mappings: z.string().max(20_000).optional(), reuseSnapshot: z.uuid().optional() })
export const mappingsSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.object({
  sheet: z.string().trim().max(80).optional(), headerRow: z.number().int().min(1).max(10_000).optional(), stopRow: z.number().int().min(2).max(10_100).optional(),
  jsonPath: z.string().trim().max(160).optional(), region: z.string().trim().max(120).optional(), columns: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().trim().min(1).max(120)).optional(),
  identityColumns: z.tuple([z.string().trim().min(1).max(120), z.string().trim().min(1).max(120)]).optional(),
  repair: z.object({ fileHash: z.string().regex(/^[0-9a-f]{64}$/), cells: z.array(z.object({
    column: z.string().min(1).max(120), location: z.string().min(1).max(275), value: z.string().max(250),
  })).max(60) }).optional(),
}).refine(({ region, identityColumns }) => !identityColumns || !region &&
  identityColumns[0].toLowerCase().replace(/\s+/g, ' ') !== identityColumns[1].toLowerCase().replace(/\s+/g, ' '),
  { message: 'Pilih dua kolom berbeda untuk kunci gabungan.' }))
export const templateCatalog = () => Object.entries(templates).map(([id, { name, description, definition }]) => ({ id, name, description, definition }))

const samples = new Map<TemplateId, Record<string, Set<string>>>()
function sampleSlots(template: TemplateId, data: SnapshotData) {
  if (template !== 'pes' && template !== 'susenas') return []
  const { datasets } = templateDefinition(template)
  const fingerprint = (dataset: Definition['datasets'][number], snapshot: SnapshotData) => hash(JSON.stringify(snapshot[dataset.id].rows.map(row => [row.code, ...dataset.fields.filter(field => !field.formula).map(field => row.values[field.id])]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))))
  if (!samples.has(template)) {
    const examples = ([0, 1] as const).map(day => normalizeUpload(template, datasets, exampleFiles(template, day)).data)
    samples.set(template, Object.fromEntries(datasets.map(dataset => [dataset.id, new Set(examples.map(example => fingerprint(dataset, example)))])))
  }
  const expected = samples.get(template)!
  return datasets.filter(dataset => expected[dataset.id].has(fingerprint(dataset, data))).map(dataset => dataset.label)
}
