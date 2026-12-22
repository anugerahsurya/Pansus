import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { Algorithm, hash } from '@node-rs/argon2'
import { Monitoring } from '../apps/api/src/monitoring'
import { memoryLogs, Records, type Store } from '../apps/api/src/store'
import type { Dashboard, Release, User } from '../apps/api/src/model'

test('izin Superadmin mengikuti kebijakan satker dan perubahan kata sandi mengakhiri sesi lain', async () => {
  const records = new Records(new Map())
  const store: Store = { read: async action => action(records), write: async action => action(records), logs: memoryLogs() }
  const firstPassword = 'AkunAwal!2026'
  const secondPassword = 'KataSandiBaru!2026'
  const passwordHash = await hash(firstPassword, { algorithm: Algorithm.Argon2id })
  records.put<User>('user:developer', { id: 'developer', tenant: 'sumbar', email: 'dev@demo.test', name: 'Dev', role: 'developer', hash: passwordHash })
  records.put<User>('user:other', { id: 'other', tenant: 'other', email: 'outside@demo.test', name: 'Satker Lain', role: 'admin', hash: passwordHash })
  const monitoring = new Monitoring(store)
  const dev = await monitoring.login('dev@demo.test', firstPassword, 'test')
  const developer = { session: dev.session }
  const member = await monitoring.createMember(developer, { email: 'super@demo.test', name: 'Superadmin Uji', role: 'superadmin', password: firstPassword })
  const first = await monitoring.login(member.email, firstPassword, 'test')
  const second = await monitoring.login(member.email, firstPassword, 'test')
  const superadmin = { session: first.session }
  const anotherSession = { session: second.session }

  assert.equal(Object.hasOwn(member, 'hash'), false)
  assert.equal(dev.user.permissions.roles, true)
  assert.equal((await monitoring.members(developer)).members.length, 2)
  await assert.rejects(monitoring.changeRole(developer, 'other', 'operator', 'admin'), { status: 404 })
  await assert.rejects(monitoring.changeRole(developer, 'developer', 'reader', 'reader'), { status: 403 })
  const { id } = await monitoring.create(superadmin, 'custom')
  await assert.rejects(monitoring.members(superadmin), { status: 403 })
  const expected = { dashboards: true, users: false }
  const policy = { dashboards: false, users: true }
  await assert.rejects(monitoring.updateSuperadminPolicy(superadmin, policy, expected), { status: 403 })
  await monitoring.updateSuperadminPolicy(developer, policy, expected)
  await assert.rejects(monitoring.updateSuperadminPolicy(developer, policy, expected), { status: 409 })
  await assert.rejects(monitoring.detail(superadmin, id), { status: 403 })
  await assert.rejects(monitoring.create(superadmin, 'custom'), { status: 403 })
  const reader = await monitoring.createMember(superadmin, { email: 'reader@demo.test', name: 'Pembaca Uji', role: 'reader', password: firstPassword })
  await assert.rejects(monitoring.createMember(superadmin, { email: 'admin@demo.test', name: 'Admin Uji', role: 'admin', password: firstPassword }), { status: 403 })
  await assert.rejects(monitoring.changeRole(superadmin, reader.id, 'admin', 'reader'), { status: 403 })
  await monitoring.changeRole(developer, reader.id, 'operator', 'reader')
  assert.equal((await monitoring.members(superadmin)).members[0].role, 'operator')

  await assert.rejects(monitoring.changePassword(superadmin, 'salah', secondPassword, 'test'), { status: 401 })
  await monitoring.updateProfile(superadmin, { name: 'Nama baru', avatar: 8 })
  await monitoring.changePassword(superadmin, firstPassword, secondPassword, 'test')
  assert.equal(await monitoring.me(anotherSession), null)
  assert.equal((await monitoring.me(superadmin))?.avatar, 8)
  await assert.rejects(monitoring.login(member.email, firstPassword, 'test'), { status: 401 })
  const signedIn = await monitoring.login(member.email, secondPassword, 'test')
  assert.equal(signedIn.user.name, 'Nama baru')
})

test('katalog hanya menampilkan rilis yang dapat dibuka akun tersebut', async () => {
  const records = new Records(new Map())
  const store: Store = { read: async action => action(records), write: async action => action(records), logs: memoryLogs() }
  const password = 'AkunKatalog!2026'
  const passwordHash = await hash(password, { algorithm: Algorithm.Argon2id })
  for (const [id, role] of [['admin', 'admin'], ['reader', 'reader'], ['other', 'reader'], ['operator', 'operator']] as const) {
    records.put<User>(`user:${id}`, { id, role, tenant: 'sumbar', email: `${id}@demo.test`, name: id, hash: passwordHash })
  }
  const monitoring = new Monitoring(store)
  const login = async (id: string) => ({ session: (await monitoring.login(`${id}@demo.test`, password, 'test')).session })
  const admin = await login('admin')
  const reader = await login('reader')
  const other = await login('other')
  const seed = async (slug: string, visibility: Dashboard['visibility'], demo = false) => {
    const { id } = await monitoring.create(admin, 'custom', slug)
    const dashboard = records.get<Dashboard>(`dashboard:${id}`)!
    const release: Release = { id: 'release', definition: dashboard.draft, snapshotId: 'snapshot', date: '2026-11-20', time: '22:28', version: 1, createdAt: '2026-11-20T15:28:00Z' }
    records.put(`release:${id}:${release.id}`, release)
    records.put(`dashboard:${id}`, { ...dashboard, slug, visibility, demo, activeRelease: release.id, releaseIds: [release.id] })
    return { id, revision: dashboard.draftRevision }
  }
  await seed('contoh', 'public', true)
  await seed('publik', 'public')
  await seed('langsung', 'direct')
  const invited = await seed('undangan', 'invite')
  const grant = await monitoring.grant(admin, invited.id, 'reader@demo.test')
  const linked = await seed('tautan', 'link')
  const share = await monitoring.grant(admin, linked.id)
  const linkSession = await monitoring.exchange(share.slug, share.secret!, 'test')
  const archived = await seed('arsip', 'public')
  await monitoring.archive(admin, archived.id, archived.revision)
  const draft = await monitoring.create(admin, 'custom', 'Draf')
  await monitoring.operators(admin, draft.id, 'operator', true)
  const operator = await login('operator')
  assert.equal((await monitoring.studio(operator))[0].id, draft.id)
  await assert.rejects(monitoring.setTrashed(operator, draft.id, true, 1), { status: 403 })
  await monitoring.setTrashed(admin, draft.id, true, 1)
  assert.ok((await monitoring.studio(admin)).find(item => item.id === draft.id)?.trashedAt)
  assert.deepEqual(await monitoring.studio(operator), [])
  await assert.rejects(monitoring.detail(admin, draft.id), { status: 404 })
  await assert.rejects(monitoring.setTrashed(admin, draft.id, false, 1), { status: 409 })
  await monitoring.setTrashed(admin, draft.id, false, 2)
  assert.equal((await monitoring.studio(operator))[0].id, draft.id)

  const list = async (credentials: typeof admin) => (await monitoring.catalog(credentials)).map(item => item.slug)
  assert.deepEqual(await list(admin), ['contoh', 'langsung', 'publik', 'tautan', 'undangan'])
  assert.deepEqual(await list(reader), ['contoh', 'publik', 'undangan'])
  assert.deepEqual(await list(other), ['contoh', 'publik'])
  const shared = { ...other, shared: linkSession.value }
  assert.deepEqual(await list(shared), ['contoh', 'publik', 'tautan'])
  await monitoring.revoke(admin, invited.id, grant.id)
  await monitoring.revoke(admin, linked.id, share.id)
  assert.deepEqual(await list(reader), ['contoh', 'publik'])
  assert.deepEqual(await list(shared), ['contoh', 'publik'])
  await assert.rejects(monitoring.catalog({}), { status: 401 })
})

test('rincian assignment menyimpan nama berulang dan kosong dengan akses pengelola', async () => {
  const records = new Records(new Map())
  const password = 'RincianUji!2026'
  const passwordHash = await hash(password, { algorithm: Algorithm.Argon2id })
  for (const [id, role] of [['admin', 'admin'], ['operator', 'operator']] as const) {
    records.put<User>(`user:${id}`, { id, role, tenant: 'sumbar', email: `${id}@demo.test`, name: id, hash: passwordHash })
  }
  const monitoring = new Monitoring({ read: async action => action(records), write: async action => action(records), logs: memoryLogs() })
  const login = async (id: string) => ({ session: (await monitoring.login(`${id}@demo.test`, password, 'test')).session })
  const admin = await login('admin')
  const operator = await login('operator')
  const { id } = await monitoring.create(admin, 'assignment')
  await monitoring.operators(admin, id, 'operator', true)
  const file = { name: 'rincian.csv', bytes: new TextEncoder().encode([
    'STATUS_ASSIGNMENT,KODE_SUB_SLS,NAMA_USAHA,ASSIGNMENT_ID,NAMA_PETUGAS,KBLI_2025',
    'OPEN,1312010001000402,Nama sama,assignment-abc,Anggota satu,12345',
    'OPEN,1312010001000402,Nama sama,assignment-def,Anggota dua,22345',
    'OPEN,1312010001000402,,assignment-ghi,Anggota tiga,32345',
  ].join('\n')) }
  const input = { date: '2026-11-21', time: '08:21', password, expectedRevision: 0 }
  await assert.rejects(monitoring.saveAssignmentDetails(operator, id, file, input, 'test'), { status: 403 })
  await assert.rejects(monitoring.saveAssignmentDetails(admin, id, file, { ...input, password: 'keliru' }, 'test'), { status: 401 })
  const saved = await monitoring.saveAssignmentDetails(admin, id, file, input, 'test')
  assert.deepEqual(saved.rows.map(row => row.name), ['Nama sama', 'Nama sama', null])
  assert.equal(new Set(saved.rows.map(row => row.id)).size, 3)
  assert.ok(!/assignment-abc|Anggota|kbli/i.test(JSON.stringify(saved)))
  assert.equal((await monitoring.detail(admin, id)).preview, null)
  assert.equal((await monitoring.detail(operator, id)).assignmentDetails, undefined)
  await assert.rejects(monitoring.assignmentDetails({}, id), { status: 401 })
  await assert.rejects(monitoring.assignmentDetails(operator, id), { status: 403 })
  await assert.rejects(monitoring.saveAssignmentDetails(admin, id, file, input, 'test'), { status: 409 })
})

test('baseline delta tetap muncul saat pembaruan intra-hari maupun setelah perubahan skema', async () => {
  const records = new Records(new Map())
  const password = 'DeltaUji!2026'
  const passwordHash = await hash(password, { algorithm: Algorithm.Argon2id })
  records.put<User>('user:admin', { id: 'admin', role: 'admin', tenant: 'sumbar', email: 'admin@demo.test', name: 'Admin', hash: passwordHash })
  const monitoring = new Monitoring({ read: async action => action(records), write: async action => action(records), logs: memoryLogs() })
  const admin = { session: (await monitoring.login('admin@demo.test', password, 'test')).session }
  const created = await monitoring.create(admin, 'custom', 'Uji Delta')
  const dashboard = records.get<Dashboard>(`dashboard:${created.id}`)!
  const dsId = dashboard.draft.datasets[0].id
  const f1 = dashboard.draft.datasets[0].fields[0].id
  const makeSnap = (id: string, date: string, time: string, revision: number, value: number, signature: string) => ({
    id, date, time, revision, signature, demo: false, hash: id, createdAt: `${date}T${time}:00Z`,
    grains: { [dsId]: dashboard.draft.datasets[0].grain },
    data: { [dsId]: { rows: [{ code: '1301', name: 'Kepulauan Mentawai', values: { [f1]: value } }] } },
  })
  // 1) Same-day two updates (10:00 -> 11:30)
  records.put(`snapshot:${dashboard.id}:s1`, makeSnap('s1', '2026-12-10', '10:00', 1, 100, 'sig-v1'))
  records.put(`snapshot:${dashboard.id}:s2`, makeSnap('s2', '2026-12-10', '11:30', 2, 150, 'sig-v1'))
  dashboard.snapshotIds = ['s1', 's2']
  records.put(`dashboard:${dashboard.id}`, dashboard)
  const sameDay = (await monitoring.detail(admin, dashboard.id)).preview!
  assert.equal(sameDay.baseline?.[dsId]?.rows[0]?.values[f1], 100)
  assert.deepEqual(sameDay.baselineCondition, { date: '2026-12-10', time: '10:00' })
  // 2) Next-day update with evolved schema signature still compares against H-1 (11:30)
  records.put(`snapshot:${dashboard.id}:s3`, makeSnap('s3', '2026-12-11', '09:00', 3, 210, 'sig-v2-evolved'))
  dashboard.snapshotIds = ['s1', 's2', 's3']
  records.put(`dashboard:${dashboard.id}`, dashboard)
  const nextDay = (await monitoring.detail(admin, dashboard.id)).preview!
  assert.equal(nextDay.baseline?.[dsId]?.rows[0]?.values[f1], 150)
  assert.deepEqual(nextDay.baselineCondition, { date: '2026-12-10', time: '11:30' })
})

test('developer dan superadmin dapat mengatur sandi petugas manapun, kabadmin hanya di wilayahnya', async () => {
  const records = new Records(new Map())
  const pw = 'RahasiaUji!2026'
  const pwHash = await hash(pw, { algorithm: Algorithm.Argon2id })
  records.put<User>('user:dev', { id: 'dev', tenant: 'sumbar', email: 'dev@demo.test', name: 'Dev', role: 'developer', hash: pwHash })
  const monitoring = new Monitoring({ read: async action => action(records), write: async action => action(records), logs: memoryLogs() })
  const dev = { session: (await monitoring.login('dev@demo.test', pw, 'test')).session }
  await monitoring.updateSuperadminPolicy(dev, { dashboards: true, users: true }, { dashboards: true, users: false })
  await monitoring.createMember(dev, { name: 'Superadmin', email: 'sa@demo.test', role: 'superadmin', password: pw })
  await monitoring.createMember(dev, { name: 'Kab Pasaman', email: 'kab1309@demo.test', role: 'kabadmin', password: pw, region: '1309' })
  const p1309 = await monitoring.createMember(dev, { name: 'Petugas 1309', email: 'p1309@demo.test', role: 'petugas', password: pw, region: '1309' })
  const p1307 = await monitoring.createMember(dev, { name: 'Petugas 1307', email: 'p1307@demo.test', role: 'petugas', password: pw, region: '1307' })

  const sa = { session: (await monitoring.login('sa@demo.test', pw, 'test')).session }
  const kab1309 = { session: (await monitoring.login('kab1309@demo.test', pw, 'test')).session }
  const oldSession = { session: (await monitoring.login('p1309@demo.test', pw, 'test')).session }

  // Kabadmin 1309 boleh atur sandi petugas 1309, ditolak untuk petugas 1307
  await monitoring.resetMemberPassword(kab1309, p1309.id, 'SandiBaruKab!2026')
  await assert.rejects(monitoring.resetMemberPassword(kab1309, p1307.id, 'SandiBaruKab!2026'), { status: 403 })
  assert.equal(await monitoring.me(oldSession), null, 'sesi lama petugas berakhir')
  assert.ok((await monitoring.login('p1309@demo.test', 'SandiBaruKab!2026', 'test')).session)

  // Superadmin & developer boleh atur sandi petugas wilayah manapun
  await monitoring.resetMemberPassword(sa, p1307.id, 'SandiBaruSA!2026')
  assert.ok((await monitoring.login('p1307@demo.test', 'SandiBaruSA!2026', 'test')).session)
  await monitoring.resetMemberPassword(dev, p1307.id, 'SandiBaruDev!2026')
  assert.ok((await monitoring.login('p1307@demo.test', 'SandiBaruDev!2026', 'test')).session)
})
