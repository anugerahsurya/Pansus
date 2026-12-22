/**
 * Migrasi seluruh data dari Apps Script (Google Sheets/Excel) ke Supabase Postgres.
 *
 * Cara pakai:
 *   $env:APPSCRIPT_STORE_URL="https://script.google.com/macros/s/.../exec"
 *   $env:APPSCRIPT_STORE_TOKEN="..." # opsional jika memakai token
 *   $env:DATABASE_URL="postgresql://postgres.rdknonetdrrhzmnwyiiy:PASSWORD@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
 *   npx tsx scripts/migrate-appscript-to-supabase.ts
 */
import '../apps/api/src/config'
import { gunzipSync } from 'node:zlib'
import { Pool } from 'pg'

function decodeRecordValue(raw: string): unknown {
  if (raw.startsWith('gz:')) {
    return JSON.parse(gunzipSync(Buffer.from(raw.slice(3), 'base64')).toString('utf8'))
  }
  return JSON.parse(raw)
}

async function main() {
  const gasUrl = process.env.APPSCRIPT_STORE_URL
  const gasToken = process.env.APPSCRIPT_STORE_TOKEN
  const pgUri = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.SUPABASE_DB_URL

  if (!gasUrl) throw new Error('APPSCRIPT_STORE_URL wajib diisi untuk membaca data lama.')
  if (!pgUri) throw new Error('DATABASE_URL / SUPABASE_DB_URL wajib diisi untuk menulis ke Supabase.')

  console.log('1. Membaca seluruh record dari Apps Script...')
  const res = await fetch(gasUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(gasToken ? { action: 'readAll', token: gasToken } : { action: 'readAll' }),
    redirect: 'follow',
  })
  if (!res.ok) throw new Error(`Apps Script HTTP ${res.status}`)
  const payload = await res.json() as { ok?: boolean; error?: string; revision?: string; entries?: [string, string][] }
  if (!payload.ok || !Array.isArray(payload.entries)) {
    throw new Error(payload.error || 'Respons Apps Script tidak valid.')
  }
  console.log(`   Ditemukan ${payload.entries.length} record (revision=${payload.revision ?? '0'}).`)

  console.log('2. Menghubungkan ke Supabase Postgres...')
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
    let migratedRecords = 0
    let migratedUsers = 0
    let migratedDashboards = 0
    let migratedLogs = 0
    for (const [key, raw] of payload.entries) {
      if (key === '_serialization') continue
      const parsed = decodeRecordValue(raw)
      if (key.startsWith('accesslog:') && parsed && typeof parsed === 'object') {
        const entry = parsed as { id: string; at: string; tenant: string; dashboardId?: string | null }
        await client.query(
          'INSERT INTO monitoring_access_logs (id, at, tenant, dashboard_id, body) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (id) DO NOTHING',
          [entry.id, entry.at, entry.tenant, entry.dashboardId ?? null, JSON.stringify(entry)],
        )
        migratedLogs++
      } else {
        await client.query(
          'INSERT INTO monitoring_records (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
          [key, JSON.stringify(parsed)],
        )
        migratedRecords++
        if (key.startsWith('user:')) migratedUsers++
        if (key.startsWith('dashboard:')) migratedDashboards++
      }
    }
    const revNum = Number(payload.revision) || 1
    await client.query(
      "INSERT INTO monitoring_records (key, value) VALUES ('_serialization', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [JSON.stringify(revNum)],
    )
    await client.query('COMMIT')
    console.log(`3. Migrasi selesai! ${migratedRecords} record (${migratedUsers} akun terdaftar, ${migratedDashboards} dashboard) + ${migratedLogs} access log berhasil ditulis ke Supabase.`)
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
    await pool.end()
  }
}

main().catch(err => {
  console.error('Migrasi gagal:', err)
  process.exit(1)
})
