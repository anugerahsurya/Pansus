import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync, gzipSync } from 'node:zlib'
import { MongoClient, type ClientSession, type Collection, type Db } from 'mongodb'
import { Pool, type PoolClient } from 'pg'
import { mongoObjects, type Objects } from './objects'

type Entry = { _id: string; value: unknown; revision?: number }
export class Records {
  readonly changed = new Map<string, unknown>()
  constructor(private readonly values: Map<string, unknown>) {}
  get<T>(key: string) { return this.values.get(key) as T | undefined }
  list<T>(prefix: string) {
    return [...this.values].filter(([key]) => key.startsWith(prefix)).map(([, value]) => value as T)
  }
  entries<T>(prefix: string) {
    return [...this.values].filter(([key]) => key.startsWith(prefix)) as [string, T][]
  }
  put<T>(key: string, value: T) {
    this.values.set(key, value)
    this.changed.set(key, value)
  }
  delete(key: string) {
    this.values.delete(key)
    this.changed.set(key, undefined)
  }
}
export type AccessLog = {
  id: string; at: string; tenant: string; dashboardId: string | null; userId: string | null; email: string | null;
  role: string | null; action: string; detail?: Record<string, unknown>; ip?: string; agent?: string;
  // One row per user, dashboard and action: firstAt is the first time, days counts the distinct days seen.
  firstAt?: string; days?: number;
}
export type AccessLogQuery = { tenant: string; dashboardId?: string; action?: string; text?: string; before?: string; limit: number }
export interface AccessLogs {
  get(id: string): Promise<AccessLog | undefined>
  put(entry: AccessLog): Promise<void>
  query(filter: AccessLogQuery): Promise<AccessLog[]>
}
export interface Store {
  objects?: Objects
  logs: AccessLogs
  read<T>(action: (records: Records) => T): Promise<T>
  write<T>(action: (records: Records) => T): Promise<T>
}
export function memoryLogs(): AccessLogs {
  const entries: AccessLog[] = []
  return {
    async get(id) { return entries.find(entry => entry.id === id) },
    async put(entry) { const index = entries.findIndex(item => item.id === entry.id); if (index >= 0) entries[index] = entry; else entries.push(entry) },
    async query(filter) { return entries.filter(entry => matchesLog(entry, filter)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, filter.limit) },
  }
}
// Audit trails are append-only and never read back through Records, so bulk loads skip them.
const skipOnLoad = 'audit:'
const matchesLog = (entry: AccessLog, filter: AccessLogQuery) => entry.tenant === filter.tenant &&
  (!filter.dashboardId || entry.dashboardId === filter.dashboardId) && (!filter.action || entry.action === filter.action) &&
  (!filter.before || entry.at < filter.before) &&
  (!filter.text || `${entry.email ?? ''} ${JSON.stringify(entry.detail ?? {})}`.toLowerCase().includes(filter.text.toLowerCase()))

class LocalStore implements Store {
  private readonly db: DatabaseSync
  private cache?: { version: number; entries: Map<string, unknown> }
  readonly logs: AccessLogs
  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS access_logs (id TEXT PRIMARY KEY, at TEXT NOT NULL, tenant TEXT NOT NULL, dashboard_id TEXT, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS access_logs_dashboard ON access_logs (tenant, dashboard_id, at)`)
    const db = this.db
    this.logs = {
      async get(id) {
        const row = db.prepare('SELECT body FROM access_logs WHERE id = ?').get(id) as { body: string } | undefined
        return row ? JSON.parse(String(row.body)) as AccessLog : undefined
      },
      async put(entry) {
        db.prepare('INSERT INTO access_logs (id, at, tenant, dashboard_id, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, body = excluded.body').run(entry.id, entry.at, entry.tenant, entry.dashboardId, JSON.stringify(entry))
      },
      async query(filter) {
        const rows = db.prepare(`SELECT body FROM access_logs WHERE tenant = ? ${filter.dashboardId ? 'AND dashboard_id = ?' : ''} ${filter.before ? 'AND at < ?' : ''} ORDER BY at DESC LIMIT ?`)
          .all(...[filter.tenant, filter.dashboardId, filter.before].filter((item): item is string => Boolean(item)), filter.text || filter.action ? 5000 : filter.limit)
        return rows.map(row => JSON.parse(String(row.body)) as AccessLog).filter(entry => matchesLog(entry, filter)).slice(0, filter.limit)
      },
    }
  }
  private version() { return Number((this.db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version) }
  private load() {
    const rows = this.db.prepare(`SELECT key, body FROM records WHERE key NOT LIKE '${skipOnLoad}%'`).all()
    return new Map(rows.map(row => [String(row.key), JSON.parse(String(row.body))]))
  }
  // data_version changes whenever another connection (for example the worker) commits.
  async read<T>(action: (records: Records) => T) {
    const version = this.version()
    if (!this.cache || this.cache.version !== version) this.cache = { version, entries: this.load() }
    return action(new Records(new Map(this.cache.entries)))
  }
  async write<T>(action: (records: Records) => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const records = new Records(this.load())
      const result = action(records)
      const upsert = this.db.prepare('INSERT INTO records (key, body) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET body = excluded.body')
      const remove = this.db.prepare('DELETE FROM records WHERE key = ?')
      for (const [key, value] of records.changed) {
        if (value === undefined) remove.run(key)
        else upsert.run(key, JSON.stringify(value))
      }
      this.db.exec('COMMIT')
      this.cache = undefined
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}

class MongoStore implements Store {
  private readonly collection: Collection<Entry>
  readonly objects?: Objects
  readonly logs: AccessLogs
  constructor(private readonly client: MongoClient, database: Db, serverless: boolean) {
    this.collection = database.collection<Entry>('monitoring_records')
    if (serverless && !process.env.S3_BUCKET) this.objects = mongoObjects(database)
    const logs = database.collection<AccessLog & { _id: string }>('monitoring_access_logs')
    void logs.createIndex({ tenant: 1, dashboardId: 1, at: -1 }).catch(() => {})
    this.logs = {
      async get(id) { return await logs.findOne({ _id: id }, { projection: { _id: 0 } }) ?? undefined },
      async put(entry) { await logs.replaceOne({ _id: entry.id }, entry, { upsert: true }) },
      async query(filter) {
        const query: Record<string, unknown> = { tenant: filter.tenant }
        if (filter.dashboardId) query.dashboardId = filter.dashboardId
        if (filter.action) query.action = filter.action
        if (filter.before) query.at = { $lt: filter.before }
        const rows = await logs.find(query, { projection: { _id: 0 } }).sort({ at: -1 }).limit(filter.text ? 5000 : filter.limit).toArray()
        return rows.filter(entry => matchesLog(entry, filter)).slice(0, filter.limit)
      },
    }
  }
  private async records(session?: ClientSession) {
    const entries = await this.collection.find({ _id: { $ne: '_serialization', $not: new RegExp('^' + skipOnLoad) } }, { session }).toArray()
    return new Records(new Map(entries.map(entry => [entry._id, entry.value])))
  }
  async read<T>(action: (records: Records) => T) { return action(await this.records()) }
  async write<T>(action: (records: Records) => T) {
    return this.client.withSession(session => session.withTransaction(async () => {
      await this.collection.updateOne({ _id: '_serialization' }, { $inc: { revision: 1 } }, { upsert: true, session })
      const records = await this.records(session)
      const result = action(records)
      for (const [key, value] of records.changed) {
        if (value === undefined) await this.collection.deleteOne({ _id: key }, { session })
        else await this.collection.updateOne({ _id: key }, { $set: { value } }, { upsert: true, session })
      }
      return result
    }))
  }
}

function postgresObjects(pool: Pool): Objects {
  return {
    async put(key, data) {
      await pool.query(
        'INSERT INTO monitoring_objects (key, data) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data',
        [key, Buffer.from(data)],
      )
    },
    async get(key) {
      const { rows } = await pool.query<{ data: Buffer }>('SELECT data FROM monitoring_objects WHERE key = $1', [key])
      if (!rows.length) throw new Error('Missing object')
      return new Uint8Array(rows[0].data)
    },
    async remove(key) {
      await pool.query('DELETE FROM monitoring_objects WHERE key = $1', [key])
    },
  }
}

class PostgresStore implements Store {
  readonly objects?: Objects
  readonly logs: AccessLogs
  private cache: { revision: string; entries: [string, unknown][] } | null = null
  constructor(private readonly pool: Pool, serverless: boolean) {
    if (serverless && !process.env.S3_BUCKET) this.objects = postgresObjects(pool)
    this.logs = {
      async get(id) {
        const { rows } = await pool.query<{ body: AccessLog }>('SELECT body FROM monitoring_access_logs WHERE id = $1', [id])
        return rows[0]?.body
      },
      async put(entry) {
        await pool.query('INSERT INTO monitoring_access_logs (id, at, tenant, dashboard_id, body) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO UPDATE SET at = EXCLUDED.at, body = EXCLUDED.body', [entry.id, entry.at, entry.tenant, entry.dashboardId, JSON.stringify(entry)])
      },
      async query(filter) {
        const params: unknown[] = [filter.tenant]
        let where = 'tenant = $1'
        if (filter.dashboardId) { params.push(filter.dashboardId); where += ` AND dashboard_id = $${params.length}` }
        if (filter.before) { params.push(filter.before); where += ` AND at < $${params.length}` }
        params.push(filter.text || filter.action ? 5000 : filter.limit)
        const { rows } = await pool.query<{ body: AccessLog }>(`SELECT body FROM monitoring_access_logs WHERE ${where} ORDER BY at DESC LIMIT $${params.length}`, params)
        return rows.map(row => row.body).filter(entry => matchesLog(entry, filter)).slice(0, filter.limit)
      },
    }
  }
  private async records(client?: PoolClient) {
    const runner = client ?? this.pool
    if (!client && this.cache) {
      const rev = await runner.query<{ value: unknown }>("SELECT value FROM monitoring_records WHERE key = '_serialization'")
      const currentRev = rev.rows[0] ? JSON.stringify(rev.rows[0].value) : '0'
      if (currentRev === this.cache.revision) return new Records(new Map(this.cache.entries))
    }
    const { rows } = await runner.query<{ key: string; value: unknown }>(
      `SELECT key, value FROM monitoring_records WHERE key NOT LIKE '${skipOnLoad}%'`,
    )
    let rev = '0'
    const entries: [string, unknown][] = []
    for (const row of rows) {
      if (row.key === '_serialization') rev = JSON.stringify(row.value)
      else entries.push([row.key, row.value])
    }
    if (!client) this.cache = { revision: rev, entries }
    return new Records(new Map(entries))
  }
  async read<T>(action: (records: Records) => T) {
    return action(await this.records())
  }
  async write<T>(action: (records: Records) => T) {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const { rows: revRows } = await client.query<{ value: unknown }>(
        "INSERT INTO monitoring_records (key, value) VALUES ('_serialization', '1'::jsonb) ON CONFLICT (key) DO UPDATE SET value = (CASE WHEN jsonb_typeof(monitoring_records.value) = 'number' THEN (monitoring_records.value::text::bigint + 1) ELSE 1 END)::text::jsonb RETURNING value",
      )
      const records = await this.records(client)
      const result = action(records)
      for (const [key, value] of records.changed) {
        if (value === undefined) {
          await client.query('DELETE FROM monitoring_records WHERE key = $1', [key])
        } else {
          await client.query(
            'INSERT INTO monitoring_records (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
            [key, JSON.stringify(value)],
          )
        }
      }
      await client.query('COMMIT')
      const nextMap = new Map(this.cache?.entries ?? [])
      for (const [key, value] of records.changed) {
        if (value === undefined) nextMap.delete(key)
        else nextMap.set(key, value)
      }
      if (this.cache) this.cache = { revision: JSON.stringify(revRows[0]?.value ?? 0), entries: [...nextMap.entries()] }
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
}

async function callAppsScript<T = Record<string, unknown>>(url: string, token: string | undefined, payload: Record<string, unknown>): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(token ? { ...payload, token } : payload),
    redirect: 'follow',
  })
  if (!response.ok) throw new Error(`Apps Script HTTP ${response.status}`)
  const data = await response.json() as T & { ok?: boolean; error?: string }
  if (!data?.ok) throw new Error(data?.error || 'Apps Script error')
  return data
}

function encodeRecordValue(value: unknown): string {
  const raw = JSON.stringify(value)
  if (raw.length < 1024) return raw
  return 'gz:' + gzipSync(Buffer.from(raw, 'utf8')).toString('base64')
}

function decodeRecordValue(raw: string): unknown {
  if (raw.startsWith('gz:')) {
    return JSON.parse(gunzipSync(Buffer.from(raw.slice(3), 'base64')).toString('utf8'))
  }
  return JSON.parse(raw)
}

function appsScriptObjects(url: string, token: string | undefined): Objects {
  return {
    async put(key, data) {
      await callAppsScript(url, token, { action: 'putObject', key, dataB64: Buffer.from(data).toString('base64') })
    },
    async get(key) {
      const res = await callAppsScript<{ dataB64: string }>(url, token, { action: 'getObject', key })
      return new Uint8Array(Buffer.from(res.dataB64, 'base64'))
    },
    async remove(key) {
      await callAppsScript(url, token, { action: 'removeObject', key })
    },
  }
}

class AppsScriptStore implements Store {
  readonly objects?: Objects
  readonly logs: AccessLogs
  private cache: { revision: string; entries: [string, unknown][] } | null = null
  constructor(private readonly url: string, private readonly token: string | undefined, serverless: boolean) {
    if (serverless && !process.env.S3_BUCKET) this.objects = appsScriptObjects(url, token)
    this.logs = {
      get: id => this.read(records => records.get<AccessLog>('accesslog:' + id)),
      put: async entry => { await this.write(records => records.put('accesslog:' + entry.id, entry)) },
      query: filter => this.read(records => records.list<AccessLog>('accesslog:').filter(entry => matchesLog(entry, filter))
        .sort((a, b) => b.at.localeCompare(a.at)).slice(0, filter.limit)),
    }
  }
  private async records(forceFresh = false) {
    if (!forceFresh && this.cache) {
      const rev = await callAppsScript<{ revision: string }>(this.url, this.token, { action: 'revision' })
      if (String(rev.revision) === this.cache.revision) return new Records(new Map(this.cache.entries))
    }
    const res = await callAppsScript<{ revision: string; entries: [string, string][] }>(this.url, this.token, { action: 'readAll' })
    const entries: [string, unknown][] = res.entries
      .filter(([key]) => key !== '_serialization')
      .map(([key, raw]) => [key, decodeRecordValue(raw)])
    this.cache = { revision: String(res.revision), entries }
    return new Records(new Map(entries))
  }
  async read<T>(action: (records: Records) => T) {
    return action(await this.records())
  }
  async write<T>(action: (records: Records) => T) {
    const records = await this.records(true)
    const result = action(records)
    if (records.changed.size === 0) return result
    const changes = [...records.changed.entries()].map(([key, value]) => ({
      key,
      value: value === undefined ? null : encodeRecordValue(value),
    }))
    const res = await callAppsScript<{ revision: string }>(this.url, this.token, { action: 'writeBatch', changes })
    const nextMap = new Map(this.cache?.entries ?? [])
    for (const [key, value] of records.changed) {
      if (value === undefined) nextMap.delete(key)
      else nextMap.set(key, value)
    }
    this.cache = { revision: String(res.revision), entries: [...nextMap.entries()] }
    return result
  }
}

function normalizePgUri(raw: string): string {
  try {
    const parsed = new URL(raw.trim())
    parsed.searchParams.delete('sslmode')
    parsed.searchParams.delete('uselibpqcompat')
    return parsed.toString()
  } catch {
    return raw.trim()
  }
}

export async function openStore({ serverless = false } = {}): Promise<Store> {
  const rawPgUri = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || process.env.POSTGRES_URL
  if (rawPgUri) {
    const pgUri = normalizePgUri(rawPgUri)
    const pool = new Pool({
      connectionString: pgUri,
      ssl: /localhost|127\.0\.0\.1/.test(pgUri) ? false : { rejectUnauthorized: false },
      max: serverless ? 5 : 10,
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
    })
    try {
      await pool.query('CREATE TABLE IF NOT EXISTS monitoring_records (key TEXT PRIMARY KEY, value JSONB NOT NULL)')
      await pool.query('CREATE TABLE IF NOT EXISTS monitoring_objects (key TEXT PRIMARY KEY, data BYTEA NOT NULL)')
      await pool.query('CREATE TABLE IF NOT EXISTS monitoring_access_logs (id TEXT PRIMARY KEY, at TEXT NOT NULL, tenant TEXT NOT NULL, dashboard_id TEXT, body JSONB NOT NULL)')
      await pool.query('CREATE INDEX IF NOT EXISTS monitoring_access_logs_dashboard ON monitoring_access_logs (tenant, dashboard_id, at DESC)')
      // Enable RLS on exposed public schema tables (Supabase security best practice; direct Postgres role bypasses RLS as owner)
      await pool.query('ALTER TABLE monitoring_records ENABLE ROW LEVEL SECURITY').catch(() => {})
      await pool.query('ALTER TABLE monitoring_objects ENABLE ROW LEVEL SECURITY').catch(() => {})
      await pool.query('ALTER TABLE monitoring_access_logs ENABLE ROW LEVEL SECURITY').catch(() => {})
      return new PostgresStore(pool, serverless)
    } catch (error) {
      await pool.end().catch(() => {})
      throw error
    }
  }
  const gasUrl = process.env.APPSCRIPT_STORE_URL
  if (gasUrl) return new AppsScriptStore(gasUrl, process.env.APPSCRIPT_STORE_TOKEN, serverless)
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI
  if (uri) {
    const client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      socketTimeoutMS: 25000,
      maxPoolSize: serverless ? 5 : 10,
      ignoreUndefined: true,
    })
    try {
      await client.connect()
      const database = client.db(process.env.MONGO_DB || 'bps_monitoring')
      await database.collection<Entry>('monitoring_records')
        .updateOne({ _id: '_serialization' }, { $setOnInsert: { value: 0 } }, { upsert: true })
      return new MongoStore(client, database, serverless)
    } catch (error) {
      await client.close()
      throw error
    }
  }
  if (serverless || process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL/POSTGRES_URL atau MONGO_URI wajib untuk mode produksi.')
  return new LocalStore(resolve(process.env.MONITORING_DB || '.local/monitoring.sqlite'))
}
