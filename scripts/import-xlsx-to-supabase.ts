/**
 * Import seluruh database Pansus (sheet _kv_records & _kv_objects) dari file Excel
 * (mis. "Pelatihan Matching PES SE2026/Pansus BPS.xlsx") langsung ke Supabase Postgres.
 *
 * Cara pakai:
 *   cd "D:\BPS\2. IPDS\19. Pansus BPS 1300"
 *   $env:SUPABASE_DB_URL="postgresql://postgres.rdknonetdrrhzmnwyiiy:<PASSWORD>@aws-1-eu-west-1.pooler.supabase.com:6543/postgres"
 *   npx tsx scripts/import-xlsx-to-supabase.ts
 */
import '../apps/api/src/config'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { Pool } from 'pg'
import * as XLSX from 'xlsx'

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

function decodeRecordValue(raw: string): unknown {
  if (raw.startsWith('gz:')) {
    return JSON.parse(gunzipSync(Buffer.from(raw.slice(3), 'base64')).toString('utf8'))
  }
  return JSON.parse(raw)
}

function reassembleSheet(book: XLSX.WorkBook, sheetName: string): Map<string, string> {
  const sheet = book.Sheets[sheetName]
  if (!sheet) return new Map()
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
  const grouped = new Map<string, { idx: number; payload: string }[]>()
  for (const r of rows.slice(1)) {
    if (!Array.isArray(r) || !r[0]) continue
    const key = String(r[0])
    const idx = Number(r[1]) || 0
    const payload = r[2] == null ? '' : String(r[2])
    const list = grouped.get(key) ?? []
    list.push({ idx, payload })
    grouped.set(key, list)
  }
  const result = new Map<string, string>()
  for (const [key, parts] of grouped) {
    parts.sort((a, b) => a.idx - b.idx)
    result.set(key, parts.map(p => p.payload).join(''))
  }
  return result
}

async function main() {
  const xlsxPath = resolve(process.argv[2] || 'Pelatihan Matching PES SE2026/Pansus BPS.xlsx')
  const rawPgUri = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || process.env.POSTGRES_URL
  if (!rawPgUri) throw new Error('SUPABASE_DB_URL (atau DATABASE_URL) wajib diisi.')

  console.log(`1. Membaca workbook: ${xlsxPath}`)
  const book = XLSX.read(readFileSync(xlsxPath), { type: 'buffer' })
  const kvRecords = reassembleSheet(book, '_kv_records')
  const kvObjects = reassembleSheet(book, '_kv_objects')
  console.log(`   Ditemukan ${kvRecords.size} key di _kv_records dan ${kvObjects.size} objek di _kv_objects.`)

  console.log('2. Menghubungkan ke Supabase Postgres...')
  const pgUri = normalizePgUri(rawPgUri)
  const pool = new Pool({
    connectionString: pgUri,
    ssl: /localhost|127\.0\.0\.1/.test(pgUri) ? false : { rejectUnauthorized: false },
  })

  const client = await pool.connect()
  try {
    await client.query('CREATE TABLE IF NOT EXISTS monitoring_records (key TEXT PRIMARY KEY, value JSONB NOT NULL)')
    await client.query('CREATE TABLE IF NOT EXISTS monitoring_objects (key TEXT PRIMARY KEY, data BYTEA NOT NULL)')
    await client.query('CREATE TABLE IF NOT EXISTS monitoring_access_logs (id TEXT PRIMARY KEY, at TEXT NOT NULL, tenant TEXT NOT NULL, dashboard_id TEXT, body JSONB NOT NULL)')
    await client.query('CREATE INDEX IF NOT EXISTS monitoring_access_logs_dashboard ON monitoring_access_logs (tenant, dashboard_id, at DESC)')
    await client.query('ALTER TABLE monitoring_records ENABLE ROW LEVEL SECURITY').catch(() => {})
    await client.query('ALTER TABLE monitoring_objects ENABLE ROW LEVEL SECURITY').catch(() => {})
    await client.query('ALTER TABLE monitoring_access_logs ENABLE ROW LEVEL SECURITY').catch(() => {})

    await client.query('BEGIN')
    let recordsCount = 0
    let usersCount = 0
    let dashboardsCount = 0
    let logsCount = 0
    let objectsCount = 0

    for (const [key, rawPayload] of kvRecords) {
      if (!rawPayload) continue
      const parsed = decodeRecordValue(rawPayload)
      if (key.startsWith('accesslog:') && parsed && typeof parsed === 'object') {
        const entry = parsed as { id?: string; at?: string; tenant?: string; dashboardId?: string | null }
        if (entry.id && entry.at && entry.tenant) {
          await client.query(
            'INSERT INTO monitoring_access_logs (id, at, tenant, dashboard_id, body) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (id) DO NOTHING',
            [entry.id, entry.at, entry.tenant, entry.dashboardId ?? null, JSON.stringify(entry)],
          )
          logsCount++
          continue
        }
      }
      await client.query(
        'INSERT INTO monitoring_records (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [key, JSON.stringify(parsed)],
      )
      recordsCount++
      if (key.startsWith('user:')) usersCount++
      if (key.startsWith('dashboard:')) dashboardsCount++
    }

    // Pastikan _serialization terisi agar cache PostgresStore sinkron
    if (!kvRecords.has('_serialization')) {
      await client.query(
        "INSERT INTO monitoring_records (key, value) VALUES ('_serialization', '1'::jsonb) ON CONFLICT (key) DO UPDATE SET value = (CASE WHEN jsonb_typeof(monitoring_records.value) = 'number' THEN (monitoring_records.value::text::bigint + 1) ELSE 1 END)::text::jsonb",
      )
    }

    for (const [key, b64] of kvObjects) {
      if (!b64) continue
      const bytes = Buffer.from(b64, 'base64')
      await client.query(
        'INSERT INTO monitoring_objects (key, data) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data',
        [key, bytes],
      )
      objectsCount++
    }

    await client.query('COMMIT')
    console.log(`3. Import selesai!`)
    console.log(`   - monitoring_records : ${recordsCount} baris (${usersCount} akun terdaftar, ${dashboardsCount} dashboard)`)
    console.log(`   - monitoring_access_logs : ${logsCount} baris`)
    console.log(`   - monitoring_objects : ${objectsCount} objek`)
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
    await pool.end()
  }
}

main().catch(err => {
  console.error('Import gagal:', err)
  process.exit(1)
})
