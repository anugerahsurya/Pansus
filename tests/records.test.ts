import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { Algorithm, hash } from '@node-rs/argon2'
import * as xlsx from 'xlsx'
import { Monitoring } from '../apps/api/src/monitoring'
import { RecordsService } from '../apps/api/src/records'
import { memoryLogs, Records, type Store } from '../apps/api/src/store'
import type { Dashboard, User } from '../apps/api/src/model'
import type { RecordSchema } from '../packages/contracts/records'

// Synthetic rows only: codes follow the BPS pattern, identity numbers are made up.
const unitA = '1309070001000104', unitB = '1309070002000201', unitC = '1309071004000304'
function workbook() {
  const book = xlsx.utils.book_new()
  const sheet = (name: string, rows: unknown[][]) => xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(rows), name)
  sheet('Master_Usaha', [
    ['usaha_id', 'status_keterkaitan', 'keluarga_ids', 'individu_ids', 'nik_hasil', 'IDSLS', 'Kecamatan', 'Desa', 'SLS', 'SubSLS', 'Nama Usaha PES', 'Status RLU'],
    ['USH-1', 'Ketiganya Terkait', 'KEL-1', 'IND-1, IND-2', '1309000000000011', unitA, 'BONJOL', 'KOTO KACIAK', 'JORONG TABIANG', '04', 'WARUNG NASI', 'Hanya ada di PES'],
    ['USH-2', 'Usaha Saja', '', '', '', unitA, 'BONJOL', 'KOTO KACIAK', 'JORONG TABIANG', '04', 'JUAL CABE', 'Mungkin Match'],
    ['USH-3', 'Usaha Saja', '', '', '1309000000000033', unitB, 'BONJOL', 'LIMO KOTO', 'JORONG AIR ABU', '01', 'BENGKEL', 'Hanya ada di PES'],
  ])
  sheet('Master_Keluarga', [
    ['keluarga_id', 'status_keterkaitan', 'usaha_ids', 'individu_ids', 'no_kk', 'IDSLS', 'Kecamatan', 'Desa', 'Nama Kepala Keluarga PES', 'Status RLK'],
    ['KEL-1', 'Ketiganya Terkait', 'USH-1', 'IND-1, IND-2', '1309000000000101', unitC, 'TIGO NAGARI', 'LADANG PANJANG', 'SUTAN', 'Hanya ada di SE'],
  ])
  sheet('Master_Individu', [
    ['individu_id', 'keluarga_id', 'usaha_ids', 'nik_hasil', 'IDSLS', 'Kecamatan', 'Nama Anggota Keluarga PES', 'Status RLAK'],
    ['IND-1', 'KEL-1', 'USH-1', '1309000000000201', unitC, 'TIGO NAGARI', 'SUTAN', 'Match'],
    ['IND-2', 'KEL-1', 'USH-1', '1309000000000202', unitC, 'TIGO NAGARI', 'RAHMI', 'Hanya ada di SE'],
  ])
  return { name: 'rincian.xlsx', bytes: new Uint8Array(xlsx.write(book, { type: 'array', bookType: 'xlsx' })) }
}
function allocationFile() {
  const book = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([
    ['No', 'Kecamatan', 'Kode Desa', 'Desa', 'Kode SLS', 'Nama SLS', 'Petugas RL', 'Honor', ''],
    [1, 'BONJOL', 1, 'KOTO KACIAK', 104, 'JORONG TABIANG', 'Petugas Satu', 75000, 'satu@petugas.test'],
    [2, 'SIMPANG ALAHAN MATI', 4, 'NAGARI SIMPANG UTARA', 803, 'JORONG MUDIK SIMPANG', 'Petugas Satu', 75000, 'satu@petugas.test'],
    [3, 'BONJOL', 2, 'LIMO KOTO', 201, 'JORONG AIR ABU', 'Petugas Dua', 75000, 'dua@petugas.test'],
  ]), 'Alokasi')
  return { name: 'alokasi.xlsx', bytes: new Uint8Array(xlsx.write(book, { type: 'array', bookType: 'xlsx' })) }
}

test('data rincian hanya terbuka sesuai alokasi Sub-SLS dan setiap akses tercatat', async () => {
  const records = new Records(new Map())
  const objects = new Map<string, Uint8Array>()
  const logs = memoryLogs()
  const store: Store = {
    read: async action => action(records), write: async action => action(records), logs,
    objects: { put: async (key, data) => { objects.set(key, data) }, get: async key => objects.get(key) ?? Promise.reject(new Error('missing')), remove: async key => { objects.delete(key) } },
  }
  const password = 'RahasiaUji!2026'
  const passwordHash = await hash(password, { algorithm: Algorithm.Argon2id })
  records.put<User>('user:dev', { id: 'dev', tenant: 'sumbar', email: 'dev@demo.test', name: 'Dev', role: 'developer', hash: passwordHash })
  const monitoring = new Monitoring(store)
  const service = new RecordsService(monitoring)
  const dev = { session: (await monitoring.login('dev@demo.test', password, 'test')).session }
  await monitoring.createMember(dev, { name: 'Admin Pasaman', email: 'kab@demo.test', role: 'kabadmin', password, region: '1309' })
  await monitoring.createMember(dev, { name: 'Admin Agam', email: 'agam@demo.test', role: 'kabadmin', password, region: '1307' })
  await assert.rejects(monitoring.createMember(dev, { name: 'Tanpa Wilayah', email: 'x@demo.test', role: 'petugas', password }), { status: 422 })
  const kab = { session: (await monitoring.login('kab@demo.test', password, 'test')).session }
  const agam = { session: (await monitoring.login('agam@demo.test', password, 'test')).session }

  const { id } = await monitoring.create(kab, 'records')
  assert.equal(records.get<Dashboard>(`dashboard:${id}`)!.region, '1309')
  await assert.rejects(monitoring.detail(agam, id), { status: 403 })

  const { schema } = await service.inspect(kab, id, workbook())
  assert.equal(schema.root, 'usaha')
  const usaha = schema.entities.find(entity => entity.id === 'usaha')!
  assert.equal(usaha.unit, 'IDSLS')
  assert.equal(usaha.fields.find(field => field.column === 'nik_hasil')?.type, 'masked')
  await assert.rejects(service.save(kab, id, workbook(), schema, { date: '2026-12-22', time: '09:00' }, 'salah-sandi', { ip: 'test' }), { status: 401 })
  const saved = await service.save(kab, id, workbook(), schema satisfies RecordSchema, { date: '2026-12-22', time: '09:00' }, password, { ip: 'test' })
  assert.equal(saved.units, 3)
  const storedRaw = Buffer.concat([...objects.values()].map(buf => gunzipSync(buf))).toString('utf8')
  assert.ok(!storedRaw.includes('1309000000000011'), 'NIK mentah tidak boleh tersimpan di database/storage')
  assert.ok(!storedRaw.includes('1309000000000101'), 'No KK mentah tidak boleh tersimpan di database/storage')

  const review = await service.reviewAllocation(kab, id, allocationFile(), {})
  assert.equal(review.mapping.columns.email, 8)
  assert.deepEqual(review.rows.map(row => row.unit), [unitA, '1309072004000803', unitB])
  await service.saveAllocation(kab, id, allocationFile(), {}, { password, newPassword: 'PetugasBaru!2026' }, { ip: 'test' })
  const officer = records.list<User>('user:').find(user => user.email === 'satu@petugas.test')!
  assert.equal(officer.role, 'petugas')
  assert.equal(officer.region, '1309')

  const satu = { session: (await monitoring.login('satu@petugas.test', 'PetugasBaru!2026', 'test')).session }
  await assert.rejects(service.overview(satu, id, { ip: 'test' }), { status: 404 }, 'belum terbit')
  await assert.rejects(monitoring.publish(kab, id, records.get<Dashboard>(`dashboard:${id}`)!.draftRevision, 'link'), { status: 422 })
  await monitoring.publish(kab, id, records.get<Dashboard>(`dashboard:${id}`)!.draftRevision, 'invite')

  const overview = await service.overview(satu, id, { ip: 'test' })
  assert.equal(overview.masked, true)
  assert.deepEqual(overview.units.map(unit => unit.code), [unitA])
  const page = await service.page(satu, id, { cursor: 0 }, { ip: 'test' })
  assert.deepEqual(page.rows.map(row => row.key).sort(), ['USH-1', 'USH-2'])
  const linked = page.rows.find(row => row.key === 'USH-1')!
  const families = linked.links.find(group => group.entity === 'keluarga')!
  assert.equal(families.rows[0].links.find(group => group.entity === 'individu')!.rows.length, 2)
  assert.equal(linked.links.find(group => group.entity === 'individu')!.rows.length, 0, 'anggota sudah tampil di dalam keluarga')
  assert.match(String(linked.fields.find(field => field.type === 'masked')!.value), /^1309•+11$/)
  await assert.rejects(service.page(satu, id, { unit: unitB, cursor: 0 }, { ip: 'test' }), { status: 403 })
  assert.equal((await service.page(satu, id, { q: '1309000000', cursor: 0 }, { ip: 'test' })).total, 0, 'potongan NIK tidak boleh mencocokkan')
  assert.equal((await service.page(satu, id, { q: '1309000000000011', cursor: 0 }, { ip: 'test' })).total, 1)

  await assert.rejects(service.overview(agam, id, { ip: 'test' }), { status: 403 })
  await monitoring.setManager(kab, id, (records.list<User>('user:').find(user => user.email === 'agam@demo.test'))!.id, true)
  assert.equal((await service.overview(agam, id, { ip: 'test' })).masked, false)

  await service.event(satu, id, 'screenshot_key', { kind: 'PrintScreen' }, { ip: 'test' })
  const { entries } = await service.logs(kab, id, {})
  const actions = entries.map(entry => entry.action)
  for (const action of ['records_view', 'search', 'screenshot_key']) assert.ok(actions.includes(action), action)
  assert.ok(!JSON.stringify(entries).includes('1309000000000011'), 'NIK lengkap tidak boleh masuk log')
})

test('log akses: satu baris per akun dan aktivitas, sekali per hari, hari berikutnya memperbarui baris', async () => {
  const logs = memoryLogs()
  const records = new Records(new Map())
  const store: Store = { read: async action => action(records), write: async action => action(records), logs }
  const monitoring = new Monitoring(store)
  const settle = () => new Promise(resolve => setTimeout(resolve, 20))
  const entry = { tenant: 't', dashboardId: 'd', userId: 'u', email: 'u@example.test', role: 'petugas', action: 'records_view' }
  monitoring.log(entry); await settle()
  monitoring.log({ ...entry, detail: { kedua: true } }); await settle()
  monitoring.log({ ...entry, userId: 'lain' }); await settle()
  let rows = await logs.query({ tenant: 't', dashboardId: 'd', limit: 50 })
  assert.equal(rows.length, 2, 'aktivitas sama di hari yang sama tidak menambah baris')
  const mine = rows.find(row => row.userId === 'u')!
  assert.equal(mine.detail, undefined, 'pengulangan di hari yang sama dilewati')
  const yesterday = new Date(Date.now() - 86_400_000).toISOString()
  await logs.put({ ...mine, at: yesterday, firstAt: yesterday, days: 1 })
  monitoring.log({ ...entry, detail: { hariBaru: true } }); await settle()
  rows = await logs.query({ tenant: 't', dashboardId: 'd', limit: 50 })
  const updated = rows.find(row => row.userId === 'u')!
  assert.equal(rows.length, 2, 'hari berbeda memperbarui baris yang sama')
  assert.equal(updated.days, 2)
  assert.equal(updated.firstAt, yesterday)
  assert.deepEqual(updated.detail, { hariBaru: true })
})
