import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import * as xlsx from 'xlsx'
import { csvAnalysisStream } from '../../packages/contracts/csv-analysis'
import { exampleFiles } from '../../fixtures/synthetic/index'
import { templateDefinition } from '../../templates/index'

const secret = 'Monitoring!2026'
const headers = { 'X-Monitoring-Request': '1' }
const uploadInput = (page: Page, label: string) => page.locator('input[type=file]').and(page.getByLabel(label, { exact: true }))
const fixture = (day: 0 | 1) => {
  const files = exampleFiles('pes', day)
  for (const slot of ['sls', 'nonub', 'ub']) {
    const lines = new TextDecoder().decode(files[slot].bytes).trim().split('\n')
    const first = lines[1].split(',')
    first[1] = String(Number(first[1]) - 1)
    first[2] = String(Number(first[2]) + 1)
    lines[1] = first.join(',')
    if (day === 1 && slot === 'sls') {
      lines[0] = 'SLS sedang,SLS selesai,level_2_full_code,SLS belum'
      for (let index = 1; index < lines.length; index++) {
        const [code, a, b, c] = lines[index].split(',')
        lines[index] = [b, c, code, a].join(',')
      }
    }
    files[slot] = { ...files[slot], bytes: new TextEncoder().encode(lines.join('\n')) }
  }
  return files
}
async function login(request: APIRequestContext, role = 'admin') {
  const response = await request.post('/api/auth/login', { headers, data: { email: `${role}@example.test`, password: secret } })
  expect(response.ok()).toBeTruthy()
}
let adminState: Awaited<ReturnType<APIRequestContext['storageState']>> | undefined
const withAdmin = test.extend({
  storageState: async ({ playwright, baseURL }, use) => {
    if (!adminState) {
      const auth = await playwright.request.newContext({ baseURL })
      try {
        await login(auth)
        adminState = await auth.storageState()
      } finally {
        await auth.dispose()
      }
    }
    await use(adminState)
  },
})
async function importReady(request: APIRequestContext, id: string) {
  let job
  await expect.poll(async () => { job = await (await request.get(`/api/admin/imports/${id}/preview`)).json(); return job.status }).toBe('ready')
  return job!
}

withAdmin('unggah ulang CSV Sub-SLS memvalidasi otomatis dan memperbarui tautan pembaca', async ({ page, request, playwright, baseURL }) => {
  const created = await request.post('/api/admin/dashboards', { headers, data: { template: 'assignment' } })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()
  const route = `/api/admin/dashboards/${id}`
  const fields = templateDefinition('assignment').datasets[0].fields.filter(field => !field.formula).map(field => field.id)
  function csv(submitted: number, reverse = false) {
    const columns = ['kode_sub_sls', ...fields]
    const values: Record<string, string | number> = {
      kode_sub_sls: '1312010001000402', no: 1, total_semua_assignment: 10, total_prelist: 10,
      prelist_open_draft: 10 - submitted, prelist_submit: submitted, prelist_keluarga_dtsen: 10,
    }
    if (reverse) columns.reverse()
    return Buffer.from(columns.map(column => column.toUpperCase()).join(',') + '\n' + columns.map(column => values[column] ?? 0).join(','))
  }
  async function apply(condition: { date: string; time: string }, submitted: number, file: Buffer, includeDetails = false) {
    await page.goto(`/studio/${id}?tab=access`)
    await page.getByRole('button', { name: 'Atur sumber', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Sumber bawaan Assignment' })).toBeVisible()
    await page.getByRole('button', { name: /^(Unggah data awal|Perbarui data)$/ }).click()
    await expect(page.getByRole('region', { name: 'Berkas yang dibutuhkan' })).toBeVisible()
    await page.getByLabel('Tanggal kondisi').fill(condition.date)
    await page.getByLabel('Jam kondisi (WIB)').fill(condition.time)
    const summary = { name: 'ringkasan.csv', mimeType: 'text/csv', buffer: file }
    const details = { name: 'rincian.csv', mimeType: 'text/csv', buffer: Buffer.from('NAMA_USAHA,STATUS_ASSIGNMENT,ASSIGNMENT_ID,KODE_SUB_SLS,KBLI_2025\nContoh privat,OPEN,rincian-rahasia,1312010001000402,12345') }
    await uploadInput(page, 'Berkas ringkasan dan rincian UB').setInputFiles(includeDetails ? [details, summary] : summary)
    await expect(page.getByLabel('Kata sandi konfirmasi')).toBeVisible({ timeout: 12_000 })
    const jobId = new URL(page.url()).searchParams.get('job')!
    const check = await (await request.get(`/api/admin/imports/${jobId}/preview`)).json()
    const { differences } = check
    expect(differences[0].samples[0].values.total_submit).toBe(submitted)
    if (includeDetails) {
      expect(check.assignmentDetailRows).toBe(1)
      expect(JSON.stringify(check)).not.toContain('Contoh privat')
      await expect(page.getByText('2 dari 2 berkas dipilih')).toBeVisible()
    }
    await page.getByLabel('Kata sandi konfirmasi').fill(secret)
    await page.getByRole('button', { name: 'Terapkan hasil unggahan' }).click()
    await expect(page.getByText(/Data tersimpan pada draf|Pembaruan tersimpan|Ringkasan Sub-SLS dan rincian assignment \(UB\) sudah diterapkan/)).toBeVisible()
  }
  await apply({ date: '2026-11-20', time: '10:00' }, 6, csv(6))
  const state = await (await request.get(route)).json()
  const publication = await request.post(`${route}/publish`, { headers, data: { expectedRevision: state.draftRevision, visibility: 'invite' } })
  expect(publication.ok()).toBeTruthy()
  const { slug } = await publication.json()
  await apply({ date: '2026-11-21', time: '10:00' }, 8, csv(8, true))
  const report = await (await request.get(`/api/d/${slug}`)).json()
  expect(report.condition).toEqual({ date: '2026-11-21', time: '10:00' })
  expect(report.data.assignment.rows[0].values.total_submit).toBe(8)
  expect(report.baseline.assignment.rows[0].values.total_submit).toBe(6)
  await apply({ date: '2026-11-21', time: '10:00' }, 8, csv(8, true), true)
  const afterDetails = await (await request.get(`/api/d/${slug}`)).json()
  expect(afterDetails.currentRelease).toBe(report.currentRelease)
  expect(afterDetails.history).toHaveLength(report.history.length)
  expect(JSON.stringify(afterDetails)).not.toContain('Contoh privat')
  const detailData = await (await request.get(`${route}/assignment-details`)).json()
  expect(detailData.details?.rows[0].name).toBe('Contoh privat')
  expect(JSON.stringify(detailData)).not.toMatch(/rincian-rahasia|12345|kbli/i)
  await page.goto(`/${slug}`)
  await expect(page.getByRole('heading', { name: 'Progres Assignment Sub-SLS', level: 1 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Perbarui data', exact: true })).toHaveCount(0)

  expect((await request.patch(`${route}/operators/operator`, { headers, data: { enabled: true } })).ok()).toBeTruthy()
  const operator = await playwright.request.newContext({ baseURL })
  const developer = await playwright.request.newContext({ baseURL })
  try {
    await login(operator, 'operator')
    await login(developer, 'developer')
    expect((await (await operator.get(route)).json()).canUpload).toBe(false)
    expect((await (await developer.get(route)).json()).canUpload).toBe(true)
    expect((await operator.post(`${route}/imports`, { headers, multipart: { date: '2026-11-22', time: '10:00', assignment: { name: 'assignment.csv', mimeType: 'text/csv', buffer: csv(9) } } })).status()).toBe(403)
  } finally {
    await operator.dispose()
    await developer.dispose()
  }
})

test('pengunjung diarahkan ke login dan contoh hanya tersedia dengan sesi', async ({ page, request }) => {
  await page.goto('/')
  await expect(page).toHaveURL('/masuk')
  await expect(page.getByRole('heading', { name: 'Masuk ke portal' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Navigasi utama' })).toHaveCount(0)
  await expect(page.getByText('Ringkasan contoh')).toHaveCount(0)
  await page.goto('/katalog')
  await expect(page).toHaveURL('/masuk?lanjut=%2Fkatalog')
  for (const path of ['/api/catalog', '/api/templates', '/api/templates/pes/examples/0/sls']) {
    expect((await request.get(path)).status()).toBe(401)
  }
  expect((await request.get('/api/d/progres-lapangan-pes')).status()).toBe(404)
})

withAdmin('konfigurasi CSV tersimpan bersama draf dan menolak pemetaan dataset asing', async ({ request }) => {
  const created = await request.post('/api/admin/dashboards', { headers, data: { template: 'custom' } })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()
  const path = `/api/admin/dashboards/${id}`
  const draft = await (await request.get(path)).json()
  const mapping = { headerRow: 1, region: 'wilayah pelaksanaan', columns: { target: 'volume', selesai: 'realisasi' } }
  const payload = { definition: draft.draft, expectedRevision: draft.draftRevision }
  const invalid = await request.patch(`${path}/draft`, { headers, data: { ...payload, mappings: { unknown: mapping } } })
  expect(invalid.status()).toBe(422)
  const saved = await request.patch(`${path}/draft`, { headers, data: { ...payload, mappings: { wilayah: mapping } } })
  expect(saved.ok()).toBeTruthy()
  const reloaded = await (await request.get(path)).json()
  expect(reloaded.mappings.wilayah).toEqual(mapping)
})

withAdmin('badge kategori tabel tersimpan dan tampil pada snapshot yang sama', async ({ page, request }) => {
  const definition = templateDefinition('custom')
  const [dataset] = definition.datasets
  dataset.fields.push({ id: 'pemeriksa', label: 'Admin Pemeriksa', unit: 'category', aliases: [], nullable: true, public: true })
  const tableWidget = definition.widgets.find(widget => widget.type === 'table')!
  tableWidget.fields!.push('pemeriksa')
  const created = await request.post('/api/admin/dashboards', { headers, data: { template: 'custom' } })
  const { id } = await created.json()
  const path = `/api/admin/dashboards/${id}`
  const { draftRevision } = await (await request.get(path)).json()
  const configured = await request.patch(`${path}/draft`, { headers, data: { definition, expectedRevision: draftRevision } })
  expect(configured.ok()).toBeTruthy()
  const file = Buffer.from('kode wilayah,target,selesai,pemeriksa\n1303,100,40,Admin A\n1304,100,100,Admin B\n1371,100,0,Admin A\n1372,100,0,')
  const uploaded = await request.post(`${path}/imports`, { headers, multipart: { date: '2026-12-10', time: '08:38', wilayah: { name: 'finalisasi.csv', mimeType: 'text/csv', buffer: file } } })
  expect(uploaded.ok()).toBeTruthy()
  const job = await importReady(request, (await uploaded.json()).id)
  const { proof } = await (await request.post('/api/auth/confirm', { headers, data: { jobId: job.id, password: secret } })).json()
  const committed = await request.post(`/api/admin/imports/${job.id}/commit`, { headers, data: { proof, hash: job.hash, idempotencyKey: crypto.randomUUID() } })
  expect(committed.ok()).toBeTruthy()
  const { snapshotId } = await committed.json()

  await page.goto(`/studio/${id}?tab=editor&section=widgets`)
  await page.getByRole('button', { name: `Pilih atau seret ${tableWidget.title}` }).click()
  const badges = page.getByRole('group', { name: 'Badge kategori' })
  await expect(badges.getByRole('checkbox')).toHaveCount(1)
  await badges.getByRole('checkbox', { name: 'Admin Pemeriksa' }).check()
  await expect(page.getByText('Semua perubahan tersimpan', { exact: true })).toBeVisible()
  await page.goto(`/studio/${id}?tab=preview`)
  const table = page.getByRole('region', { name: 'Tabel Wilayah', exact: true })
  const adminA = table.locator('.category-badge').filter({ hasText: 'Admin A' })
  const adminB = table.locator('.category-badge').filter({ hasText: 'Admin B' })
  await expect(table.locator('.category-badge')).toHaveCount(3)
  const tone = await adminA.first().getAttribute('data-tone')
  await expect(adminA.last()).toHaveAttribute('data-tone', tone!)
  await expect(adminB).not.toHaveAttribute('data-tone', tone!)
  await table.getByRole('button', { name: 'Admin Pemeriksa' }).click()
  await expect(adminA.first()).toHaveAttribute('data-tone', tone!)
  const state = await (await request.get(path)).json()
  expect(state.savedInputs.snapshotId).toBe(snapshotId)
  expect(state.draft.widgets.find((widget: { id: string }) => widget.id === tableWidget.id).badgeFields).toEqual(['pemeriksa'])
})

withAdmin('unggahan Excel mengaktifkan tombol Gemini dan pop-up progres sampai hasil siap', async ({ page }) => {
  const created = await page.request.post('/api/admin/dashboards', { headers, data: { template: 'custom' } })
  const { id } = await created.json()
  await page.route(`**/api/admin/dashboards/${id}`, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), aiAvailable: true } })
  })
  let finish!: () => void
  const ready = new Promise<void>(resolve => { finish = resolve })
  await page.route(`**/api/admin/dashboards/${id}/ai-drafts`, async route => {
    expect(route.request().postData()).toContain('filename="progres.xlsx"')
    await ready
    await route.fulfill({
      contentType: csvAnalysisStream,
      body: [
        { type: 'progress', stage: 'mapping' },
        { type: 'progress', stage: 'validating' },
        { type: 'result', data: { model: 'gemini-test', rows: 1, warnings: [], fields: [], mapping: { region: 'wilayah', headerRow: 1, sheet: 'Progres' } } },
      ].map(event => JSON.stringify(event) + '\n').join(''),
    })
  })
  await page.goto(`/studio/${id}?tab=sources`)
  const book = xlsx.utils.book_new()
  const sheet = xlsx.utils.aoa_to_sheet([
    ['wilayah', 'target', 'selesai', 'waktu pengisian'],
    ['1303', 10, 5, Date.UTC(2026, 10, 20, 12, 0, 1) / 86_400_000 + 25_569],
  ])
  sheet.D2.z = 'dd/mm/yyyy hh:mm:ss'
  xlsx.utils.book_append_sheet(book, sheet, 'Progres')
  await uploadInput(page, 'Wilayah').setInputFiles({
    name: 'progres.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(xlsx.write(book, { type: 'array', bookType: 'xlsx' })),
  })
  const analyze = page.getByRole('button', { name: 'Analisis Excel Wilayah' })
  await expect(analyze).toBeEnabled()
  await analyze.click()
  const dialog = page.getByRole('dialog', { name: 'Analisis Excel Wilayah' })
  await expect(dialog.getByRole('progressbar')).toHaveJSProperty('value', 0)
  await dialog.getByRole('button', { name: 'Sembunyikan' }).click()
  await expect(dialog).toBeHidden()
  await expect(analyze).toBeDisabled()
  await page.getByRole('button', { name: 'Lihat progres analisis' }).click()
  finish()
  await expect(dialog.getByRole('progressbar')).toHaveJSProperty('value', 100)
  await dialog.getByRole('button', { name: 'Lihat usulan' }).click()
  await expect(page.getByRole('region', { name: 'Usulan Gemini' }).getByText(/1 wilayah diperiksa · Lembar Progres/)).toBeVisible()
  const source = page.getByRole('article', { name: 'Wilayah', exact: true })
  await expect(source.getByRole('columnheader', { name: /waktu pengisian.*Tanggal & jam/ })).toBeVisible()
  await expect(source.getByRole('cell', { name: '20/11/2026 12:00:01' })).toBeVisible()
  await source.getByRole('button', { name: 'Edit kolom' }).click()
  await source.getByRole('combobox', { name: 'Pilih kolom untuk ditambahkan' }).selectOption('waktu pengisian')
  await source.getByRole('button', { name: 'Tambah', exact: true }).click()
  await expect(source.getByRole('combobox', { name: 'Tipe kolom waktu pengisian' })).toHaveValue('datetime')
  await source.getByRole('button', { name: 'Simpan kolom' }).click()
  await page.getByRole('button', { name: 'Lanjut ke unggah' }).click()
  await page.getByLabel('Tanggal kondisi').fill('2026-11-20')
  await page.getByLabel('Jam kondisi (WIB)').fill('13:00')
  await page.getByRole('button', { name: /Periksa (unggahan|ulang)/ }).click()
  await page.getByLabel('Kata sandi konfirmasi').fill(secret)
  await page.getByRole('button', { name: 'Terapkan hasil unggahan' }).click()
  await expect(page.getByText(/Data tersimpan pada draf/)).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Atur sumber', exact: true }).click()
  await expect(source.getByRole('cell', { name: '20/11/2026 12:00:01' })).toBeVisible()
})

withAdmin('Bantuan Gemini terlihat pada profil bawaan dan memberi petunjuk sesuai ketersediaan', async ({ page }) => {
  const created = await page.request.post('/api/admin/dashboards', { headers, data: { template: 'pes' } })
  const { id } = await created.json()
  let aiAvailable = false
  await page.route(`**/api/admin/dashboards/${id}`, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), aiAvailable } })
  })
  await page.goto(`/studio/${id}?tab=sources`)
  const help = page.getByRole('region', { name: 'Bantuan Gemini' })
  await expect(help.getByText(/Gemini belum tersedia/)).toBeVisible()
  await expect(help.getByText('Belum dikonfigurasi')).toBeVisible()
  await expect(help.getByRole('button', { name: /Analisis/ })).toHaveCount(0)
  aiAvailable = true
  await page.route(`**/api/admin/dashboards/${id}/ai-status`, route => route.fulfill({ json: { status: 'ready' } }))
  await page.reload()
  await help.getByRole('button', { name: 'Cek koneksi Gemini' }).click()
  await expect(help.getByText('Terhubung')).toBeVisible()
  await page.getByLabel('Cara memilih berkas').selectOption('manual')
  await expect(page.getByLabel('Cara memilih berkas')).toHaveValue('manual')
  const source = uploadInput(page, 'Non-UB')
  await source.setInputFiles({
    name: 'nonub.csv', mimeType: 'text/csv', buffer: Buffer.from('wilayah,target,selesai\n1303,10,5'),
  })
  await expect(help.getByRole('button', { name: 'Analisis CSV Non-UB', exact: true })).toBeEnabled()
})

withAdmin('tabel sumber dapat mengatur kolom dan menyimpan join untuk pembaruan berikutnya', async ({ page }) => {
  const created = await page.request.post('/api/admin/dashboards', { headers, data: { template: 'custom' } })
  const { id } = await created.json()
  const path = `/api/admin/dashboards/${id}`
  const draft = await (await page.request.get(path)).json()
  await page.route(`**${path}`, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), aiAvailable: true } })
  })
  await page.route(`**${path}/ai-drafts`, async route => {
    await route.fulfill({
      contentType: csvAnalysisStream,
      body: JSON.stringify({ type: 'result', data: {
        model: 'gemini-test', rows: 1, warnings: [], fields: draft.draft.datasets[0].fields,
        mapping: { region: 'wilayah', columns: { target: 'sasaran', selesai: 'realisasi' }, headerRow: 1 },
        definition: draft.draft, expectedRevision: draft.draftRevision,
      } }) + '\n',
    })
  })
  const csv = (name: string, contents: string) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(contents) })
  await page.goto(`/studio/${id}?tab=sources`)
  await uploadInput(page, 'Wilayah').setInputFiles(csv('progres.csv', 'wilayah,sasaran,realisasi,catatan\n1303,10,5,Lengkap'))
  await page.getByRole('button', { name: 'Analisis CSV Wilayah' }).click()
  await page.getByRole('button', { name: 'Lihat usulan' }).click()
  await page.getByRole('button', { name: 'Terapkan ke draf' }).click()
  await page.getByRole('button', { name: 'Atur kolom sumber' }).click()
  const fields = page.getByRole('region', { name: 'Kolom data' })
  await expect(fields.getByText('Target', { exact: false }).first()).toBeVisible()
  await expect(page.getByLabel('Judul kegiatan')).toHaveCount(0)
  await fields.getByRole('button', { name: 'Tambah kolom' }).click()
  await expect(fields.getByRole('textbox', { name: 'Nama kolom' })).toBeFocused()
  await fields.getByRole('textbox', { name: 'Nama kolom' }).fill('Catatan')
  await fields.getByRole('combobox', { name: 'Satuan' }).selectOption('category')
  await page.getByRole('button', { name: 'Simpan draf' }).click()
  await expect(page.getByText('Semua perubahan tersimpan')).toBeVisible()
  await page.getByRole('button', { name: 'Keterangan umum' }).click()
  await expect(page.getByRole('region', { name: 'Keterangan umum' }).getByLabel('Judul kegiatan')).toBeVisible()
  await expect(fields).toHaveCount(0)
  await page.getByText('Sensus Ekonomi', { exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Sensus Ekonomi' })).toBeChecked()
  await expect(page.locator('.design-preview .dashboard-content')).toHaveClass(/theme-economy/)
  await page.getByRole('button', { name: 'Simpan draf' }).click()
  await expect(page.getByText('Semua perubahan tersimpan')).toBeVisible()

  const check = page.getByRole('button', { name: /Periksa (unggahan|ulang)/ })
  const apply = async (message = /Data tersimpan pada draf/) => {
    await check.click()
    await page.getByLabel('Kata sandi konfirmasi').fill(secret)
    await page.getByRole('button', { name: 'Terapkan hasil unggahan' }).click()
    await expect(page.getByText(message)).toBeVisible()
  }
  await page.getByRole('button', { name: 'Atur sumber', exact: true }).click()
  await expect(uploadInput(page, 'Wilayah')).toHaveJSProperty('value', 'C:\\fakepath\\progres.csv')
  const tables = page.getByRole('region', { name: 'Tabel sumber' })
  const wilayah = tables.getByRole('article', { name: 'Wilayah', exact: true })
  await expect(wilayah.getByRole('cell', { name: 'Lengkap' })).toBeVisible()
  await wilayah.getByRole('button', { name: 'Edit kolom' }).click()
  await wilayah.getByRole('checkbox', { name: 'Gunakan Catatan' }).uncheck()
  await wilayah.getByRole('button', { name: 'Simpan kolom' }).click()
  await expect(wilayah.getByText('Tidak dipakai')).toBeVisible()
  await page.getByRole('button', { name: /^(Unggah data awal|Perbarui data)$/ }).click()
  await expect(page.getByRole('region', { name: 'Bantuan Gemini' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Tambah sumber data' })).toHaveCount(0)
  await page.getByLabel('Tanggal kondisi').fill('2026-11-14')
  await page.getByLabel('Jam kondisi (WIB)').fill('13:00')
  await apply()
  await page.getByRole('button', { name: 'Atur sumber', exact: true }).click()
  await page.getByRole('button', { name: 'Tambah sumber data' }).click()
  await page.getByLabel('Nama sumber baru').fill('Validasi')
  await page.getByRole('button', { name: 'Simpan sumber' }).click()
  await expect(page.getByRole('heading', { name: '2 sumber data' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Sumber dan berkas contoh' }).getByRole('cell', { name: 'progres.csv Tersimpan' })).toBeVisible()
  await uploadInput(page, 'Validasi').setInputFiles(csv('validasi.csv', 'wilayah,nilai\n1303,2'))
  await page.getByRole('button', { name: /^(Unggah data awal|Perbarui data)$/ }).click()
  await expect(page.getByText('2 berkas wajib', { exact: true })).toBeVisible()
  await page.getByLabel('Jam kondisi (WIB)').fill('14:00')
  await expect(check).toBeDisabled()
  await page.getByRole('button', { name: /Pakai kondisi terakhir/ }).click()
  await apply()
  const beforeJoin = await (await page.request.get(path)).json()
  expect(beforeJoin.preview.data.wilayah.rows[0].values.selesai).toBe(5)
  expect(beforeJoin.preview.data[beforeJoin.draft.datasets[1].id].rows[0].values.nilai).toBe(2)

  await page.getByRole('button', { name: 'Atur sumber', exact: true }).click()
  await tables.getByRole('button', { name: 'Hubungkan kolom' }).click()
  await tables.getByRole('button', { name: 'Pilih kunci Wilayah · Identitas' }).click()
  await tables.getByRole('button', { name: 'Pilih kunci Validasi · Identitas' }).click()
  await tables.getByLabel('Nama tabel hasil').fill('Gabungan wilayah')
  let finishJoin!: () => void
  const canFinish = new Promise<void>(resolve => { finishJoin = resolve })
  await page.route(`**${path}/join-preview`, async route => {
    await canFinish
    await route.continue()
  })
  await tables.getByRole('button', { name: 'Periksa penggabungan' }).click()
  await expect(tables.getByRole('progressbar', { name: 'Progres penggabungan' })).toBeVisible()
  finishJoin()
  await expect(tables.getByText(/1 cocok · 0 tanpa pasangan/)).toBeVisible()
  await tables.getByRole('button', { name: 'Simpan penggabungan' }).click()
  await expect(tables.getByRole('heading', { name: 'Hubungan tersimpan' })).toBeVisible()
  await page.getByRole('button', { name: /^(Unggah data awal|Perbarui data)$/ }).click()
  await apply()
  const after = await (await page.request.get(path)).json()
  expect(Object.keys(after.savedInputs.files)).toEqual(expect.arrayContaining(['wilayah', after.draft.datasets[1].id]))
  const joined = after.draft.datasets.find((dataset: { join?: unknown }) => dataset.join)
  expect(after.preview.data[joined.id].rows[0].values).toEqual({ gabungan_1: 10, gabungan_2: 5, gabungan_3: 2 })
  expect(Object.keys(after.savedInputs.files)).toHaveLength(2)

  const published = await page.request.post(`${path}/publish`, { headers, data: { visibility: 'public', expectedRevision: after.draftRevision } })
  expect(published.ok()).toBeTruthy()
  await page.reload()
  await expect(page.getByText('2 berkas wajib', { exact: true })).toBeVisible()
  await page.getByLabel('Tanggal kondisi').fill('2026-11-15')
  await page.getByLabel('Jam kondisi (WIB)').fill('14:00')
  await uploadInput(page, 'Wilayah').setInputFiles(csv('progres-baru.csv', 'wilayah,sasaran,realisasi\n1303,10,8'))
  await expect(check).toBeDisabled()
  await uploadInput(page, 'Validasi').setInputFiles(csv('validasi-baru.csv', 'wilayah,nilai\n1303,3'))
  await apply(/Pembaruan tersimpan/)
  const report = await (await page.request.get(`/api/d/${after.slug}`)).json()
  expect(report.condition).toEqual({ date: '2026-11-15', time: '14:00' })
  expect(report.data.wilayah.rows[0].values.selesai).toBe(8)
  expect(report.data[joined.id].rows[0].values).toEqual({ gabungan_1: 10, gabungan_2: 8 })
  expect(report.definition.theme).toBe('economy')
})

test('gulir pratinjau, profil dan tampilan progres petugas dengan undangan', async ({ page, request, browser }) => {
  await login(page.request)
  await page.setViewportSize({ width: 1280, height: 600 })
  await page.goto('/template')
  const template = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Pengolahan Susenas–Seruti' }) })
  await template.getByRole('button', { name: 'Gunakan contoh' }).click()
  await expect(page.getByRole('heading', { name: 'Unggah data awal' })).toBeVisible()
  await page.getByRole('button', { name: 'Desain', exact: true }).click()
  const preview = page.getByRole('region', { name: 'Isi pratinjau dashboard' })
  await expect(preview.getByRole('heading', { name: 'Pengolahan Susenas–Seruti', exact: true })).toBeVisible()
  expect(await preview.evaluate(panel => panel.scrollHeight > panel.clientHeight)).toBeTruthy()
  expect(await page.evaluate(() => {
    const main = document.querySelector('main')!
    return document.scrollingElement!.scrollHeight - (main.getBoundingClientRect().bottom + scrollY)
  })).toBeLessThanOrEqual(1)
  await preview.focus()
  await page.keyboard.press('End')
  await expect(preview.getByRole('link', { name: /Buka tautan/ })).toBeInViewport()
  await page.getByRole('link', { name: 'Profil', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Ubah kata sandi' })).toBeVisible()
  const avatar = page.getByRole('radio', { name: 'Avatar 20', exact: true })
  await expect(page.getByRole('radio', { name: /^Avatar \d+$/ })).toHaveCount(20)
  await page.locator('.avatar-option').filter({ has: avatar }).click()
  await page.getByRole('button', { name: 'Simpan profil' }).click()
  await expect(page.getByText('Profil disimpan.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Profil', exact: true }).locator('img')).toHaveAttribute('src', '/avatars/20.webp')
  await page.getByRole('button', { name: 'Mode gelap' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark')
  await page.reload()
  await expect(page.getByRole('button', { name: 'Mode gelap' })).toHaveAttribute('aria-pressed', 'true')
  await expect(avatar).toBeChecked()

  const created = await page.request.post('/api/admin/dashboards', { headers, data: { template: 'custom' } })
  const { id } = await created.json()
  const route = `/api/admin/dashboards/${id}`
  const { draft, draftRevision, slug } = await (await page.request.get(route)).json()
  draft.datasets = [{ id: 'wilayah', grain: 'person', label: 'Petugas', fields: [{ id: 'progres', label: 'Progres', unit: 'percent' }] }]
  draft.widgets = [{ id: 'orang', title: 'Progres petugas', type: 'table', width: 'full', dataset: 'wilayah', fields: ['progres'], progressGroup: { field: 'progres' } }]
  const saved = await page.request.patch(`${route}/draft`, { headers, data: { definition: draft, expectedRevision: draftRevision } })
  expect(saved.ok()).toBeTruthy()
  const { draftRevision: revision } = await saved.json()
  const buffer = Buffer.from(['nama petugas,progres', ...Array.from({ length: 105 }, (_, i) => `Petugas ${i + 1},${['100%', '50%', '49%', '0%', ''][i % 5]}`)].join('\n'))
  const upload = await page.request.post(`${route}/imports`, { headers, multipart: { date: '2026-11-20', time: '10:00', wilayah: { name: 'petugas.csv', mimeType: 'text/csv', buffer } } })
  expect(upload.ok()).toBeTruthy()
  const job = await importReady(page.request, (await upload.json()).id)
  const { proof } = await (await page.request.post('/api/auth/confirm', { headers, data: { jobId: job.id, password: secret } })).json()
  const committed = await page.request.post(`/api/admin/imports/${job.id}/commit`, { headers, data: { proof, hash: job.hash, idempotencyKey: 'fcf43427-42e9-4c5b-b15f-44559fbcafbe' } })
  expect(committed.ok()).toBeTruthy()
  const publish = (visibility: string) => page.request.post(`${route}/publish`, { headers, data: { visibility, expectedRevision: revision } })
  expect((await publish('public')).status()).toBe(422)
  expect((await publish('invite')).ok()).toBeTruthy()
  expect((await request.get(`/api/d/${slug}`)).status()).toBe(404)
  expect((await page.request.patch(`${route}/access`, { headers, data: { visibility: 'link' } })).ok()).toBeTruthy()
  const grant = await (await page.request.post(`${route}/grants`, { headers, data: {} })).json()
  expect((await request.post('/api/share/exchange', { headers, data: { slug, secret: grant.secret } })).ok()).toBeTruthy()
  expect((await request.get(`/api/d/${slug}`)).ok()).toBeTruthy()
  await page.goto(`/d/${slug}`)
  const people = page.getByRole('region', { name: 'Tabel Petugas' })
  await expect(people.getByRole('row')).toHaveCount(101)
  await page.getByRole('button', { name: 'Berikutnya', exact: true }).click()
  await expect(people.getByRole('row')).toHaveCount(6)
  for (const group of ['100% atau lebih (21)', '50% hingga <100% (21)', '>0% hingga <50% (21)', '0% (21)', 'Belum ada angka (21)']) {
    await page.getByRole('button', { name: group, exact: true }).click()
    await expect(people.getByRole('row')).toHaveCount(22)
  }
  const anonymous = await browser.newContext()
  try {
    const origin = new URL(page.url()).origin
    const reportPath = `${origin}/api/d/${slug}`
    expect((await anonymous.request.get(reportPath)).status()).toBe(404)
    await page.goto(`/studio/${id}?tab=access`)
    await page.getByLabel('Hak baca', { exact: false }).selectOption('direct')
    await page.getByRole('button', { name: 'Ubah hak baca' }).click()
    await expect(page.getByText('Hak baca diperbarui.')).toBeVisible()
    const reader = await anonymous.newPage()
    await reader.goto(`${origin}/${slug}`)
    await expect(reader.getByRole('region', { name: 'Tabel Petugas' }).getByRole('row')).toHaveCount(101)
    const active = (await (await anonymous.request.get(reportPath)).json()).currentRelease

    await page.goto('/studio')
    await page.getByRole('textbox', { name: 'Cari dashboard' }).fill(id)
    const row = page.getByRole('row').filter({ hasText: id })
    await expect(row.getByRole('link')).toBeVisible()
    await row.getByLabel(/^Opsi/).click()
    await row.getByRole('button', { name: /^Hapus/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Hapus dashboard?' })
    await expect(dialog).toContainText(id)
    await dialog.getByRole('button', { name: 'Batal' }).click()
    expect((await anonymous.request.get(reportPath)).ok()).toBeTruthy()
    await row.getByLabel(/^Opsi/).click()
    await row.getByRole('button', { name: /^Hapus/ }).click()
    await dialog.getByRole('button', { name: 'Pindahkan ke Sampah' }).click()
    await expect(page.getByText('Dashboard dipindahkan ke Sampah.')).toBeVisible()
    await expect(row).toHaveCount(0)
    expect((await anonymous.request.get(reportPath)).status()).toBe(404)
    await page.getByRole('button', { name: /^Sampah/ }).click()
    await row.getByRole('button', { name: /^Pulihkan/ }).click()
    await expect(page.getByText('Dashboard dipulihkan.')).toBeVisible()
    const restored = await anonymous.request.get(reportPath)
    expect(restored.ok()).toBeTruthy()
    expect((await restored.json()).currentRelease).toBe(active)
  } finally { await anonymous.close() }
})

async function uploadFromStudio(page: Page, day: 0 | 1) {
  const files = fixture(day)
  await page.getByLabel('Tanggal kondisi').fill(day ? '2026-11-14' : '2026-11-13')
  await page.getByLabel('Jam kondisi (WIB)').fill('14:00')
  const payload = (slot: string) => ({ name: files[slot].name, mimeType: 'text/csv', buffer: Buffer.from(files[slot].bytes) })
  if (!day) {
    await page.getByLabel('Tiga ekspor progres PES').setInputFiles(['ub', 'sls', 'nonub'].map(payload))
  } else {
    await page.getByRole('button', { name: 'Atur sumber', exact: true }).click()
    await page.getByLabel('Cara memilih berkas').selectOption('manual')
    await page.getByRole('button', { name: /^(Unggah data awal|Perbarui data)$/ }).click()
    for (const [label, slot] of [['SLS', 'sls'], ['Non-UB', 'nonub'], ['UB', 'ub']] as const) {
      await uploadInput(page, label).setInputFiles(payload(slot))
    }
  }
  await page.getByRole('button', { name: /Periksa (unggahan|ulang)/ }).click()
  await expect(page.getByRole('heading', { name: 'Hasil pemeriksaan' })).toBeVisible()
  await expect(page.getByText('37.470', { exact: true })).toBeVisible()
  await page.getByLabel('Kata sandi konfirmasi').fill(secret)
  await page.getByRole('button', { name: 'Terapkan hasil unggahan' }).click()
  await expect(page.getByText(/Data tersimpan pada draf|Pembaruan tersimpan/)).toBeVisible()
}

test('PES melalui Studio, perubahan alias, tautan yang sama dan dua pembaca', async ({ page, browser }) => {
  await page.goto('/template?dari=studio')
  await expect(page).toHaveURL('/masuk?lanjut=%2Ftemplate%3Fdari%3Dstudio')
  await page.getByLabel('Email', { exact: true }).fill('admin@example.test')
  await page.getByLabel('Kata sandi', { exact: true }).fill(secret)
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
  await expect(page).toHaveURL('/template?dari=studio')
  await page.getByRole('button', { name: 'Gunakan contoh' }).first().click()
  await expect(page.getByRole('heading', { name: 'Progres Lapangan PES SE2026', level: 1 })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Perbarui data', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Desain', exact: true }).click()
  const editor = page.getByLabel('Judul kegiatan')
  const live = page.getByRole('region', { name: 'Isi pratinjau dashboard' })
  await expect(live).toBeVisible()
  await editor.fill('Progres PES untuk pemeriksaan')
  await expect(live.getByRole('heading', { name: 'Progres PES untuk pemeriksaan' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Buka navigasi' }).click()
  const navigation = page.getByRole('navigation', { name: 'Navigasi utama' })
  await expect(navigation.getByRole('link', { name: 'Studio pengelola' })).toHaveAttribute('aria-current', 'page')
  await page.keyboard.press('Escape')
  await expect(navigation).toBeHidden()
  await expect(page.getByRole('button', { name: 'Buka navigasi' })).toBeFocused()
  await expect(live).toBeHidden()
  await page.getByRole('button', { name: 'Pratinjau langsung', exact: true }).click()
  await expect(live.getByRole('heading', { name: 'Progres PES untuk pemeriksaan' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
  await page.setViewportSize({ width: 1280, height: 800 })
  await editor.fill('Progres Lapangan PES SE2026')
  await expect(page.getByRole('status').filter({ hasText: 'Semua perubahan tersimpan' })).toBeVisible()
  await page.getByRole('button', { name: 'Terbitkan & akses' }).click()
  await expect(page.getByRole('button', { name: 'Terbitkan dashboard' })).toBeDisabled()
  await page.getByRole('button', { name: /^(Unggah data awal|Perbarui data)$/ }).click()
  await uploadFromStudio(page, 0)
  await page.getByRole('button', { name: 'Terbitkan & akses' }).click()
  await page.getByLabel('Hak baca').selectOption('public')
  await page.getByRole('button', { name: 'Terbitkan dashboard' }).click()
  await expect(page.getByText('Dashboard terbit.')).toBeVisible()
  const readerPath = await page.getByRole('link', { name: 'Buka tautan pembaca' }).getAttribute('href')
  const reader = await browser.newContext()
  const readerPage = await reader.newPage()
  await readerPage.goto(new URL(readerPath!, page.url()).href)
  await expect(readerPage.locator('.hero-meta')).toContainText('13 November 2026')
  await expect(readerPage.getByRole('navigation', { name: 'Navigasi utama' })).toHaveCount(0)
  await expect(readerPage.getByRole('link', { name: 'Lihat katalog kegiatan' })).toHaveCount(0)
  await page.getByRole('button', { name: /^(Unggah data awal|Perbarui data)$/ }).click()
  await uploadFromStudio(page, 1)
  await expect(page.getByRole('link', { name: 'Buka tautan pembaca' })).toHaveAttribute('href', readerPath!)
  await readerPage.reload()
  await expect(readerPage.locator('.hero-meta')).toContainText('14 November 2026')
  await expect(readerPage.getByText('Naik 7,38 poin persentase', { exact: true })).toBeVisible()
  const second = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await second.goto(readerPage.url())
  await expect(second.locator('.hero-meta')).toContainText('14 November 2026')
  expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
  await reader.close()
  await second.close()
})

withAdmin('dashboard menata kartu dan grafik berdampingan serta membuka rincian', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/')
  await expect(page.locator('.hero')).toHaveCSS('border-bottom-width', '0px')
  const cells = page.locator('.metric-cell')
  await expect(cells).toHaveCount(3)
  expect(new Set(await cells.evaluateAll(cards => cards.map(card => card.getBoundingClientRect().y))).size).toBe(1)
  const charts = page.locator('.dashboard-cell > .chart')
  await expect(charts).toHaveCount(2)
  expect(new Set(await charts.evaluateAll(cards => cards.map(card => card.getBoundingClientRect().y))).size).toBe(1)
  const details = page.getByRole('button', { name: 'Lihat rincian SLS selesai', exact: true })
  await details.click()
  const dialog = page.getByRole('dialog', { name: 'SLS selesai' })
  await expect(dialog.getByText('Perubahan H−1', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Naik 7,38 poin persentase', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('row')).toHaveCount(10)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(details).toBeFocused()
  const barDetails = page.getByRole('button', { name: 'Lihat rincian Penyelesaian SLS per wilayah' })
  await barDetails.click()
  await expect(page.getByRole('dialog').getByRole('row')).toHaveCount(10)
  await page.getByRole('button', { name: 'Tutup rincian' }).click()
  await page.getByRole('combobox', { name: 'Kondisi data' }).selectOption({ index: 1 })
  await expect(page.locator('.hero-meta')).toContainText('13 November 2026')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator('.chart-fill').first()).toHaveCSS('transition-property', 'none')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(new Set(await charts.evaluateAll(cards => cards.map(card => card.getBoundingClientRect().y))).size).toBe(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

withAdmin('PNG menghasilkan ringkasan satu gambar yang ringkas', async ({ page, request }, info) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Progres Lapangan PES SE2026' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('portal-desktop.png'), fullPage: true })
  await page.getByText('Unduh Progres', { exact: true }).click()
  await page.getByRole('button', { name: 'Ringkasan PNG', exact: true }).click()
  const download = page.getByRole('link', { name: 'Unduh PNG', exact: true })
  await expect(download).toBeVisible({ timeout: 35_000 })
  const response = await request.get((await download.getAttribute('href'))!)
  expect(response.ok()).toBeTruthy()
  const png = await response.body()
  expect(png.subarray(1, 4).toString()).toBe('PNG')
  expect(png.readUInt32BE(20)).toBeLessThan(1450)
  const saved = await Promise.all([page.waitForEvent('download'), download.click()])
  expect((await readFile((await saved[0].path())!)).equals(png)).toBeTruthy()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: info.outputPath('portal-ponsel.png'), fullPage: true })
})

withAdmin('Unduh Progres menghasilkan PDF untuk laporan panjang', async ({ page, request }, info) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Progres Lapangan PES SE2026' })).toBeVisible()
  await page.getByText('Unduh Progres', { exact: true }).click()
  await page.getByRole('checkbox', { name: /Sertakan rincian sampai SLS/ }).check()
  await page.getByRole('button', { name: 'Rincian PDF', exact: true }).click()
  const download = page.getByRole('link', { name: 'Unduh PDF', exact: true })
  await expect(download).toBeVisible({ timeout: 45_000 })
  const response = await request.get((await download.getAttribute('href'))!)
  expect(response.ok()).toBeTruthy()
  expect(response.headers()['content-type']).toContain('application/pdf')
  const pdf = await response.body()
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length).toBeGreaterThan(1)
  await test.info().attach('laporan-panjang', { body: pdf, contentType: 'application/pdf' })
  const file = info.outputPath('laporan-panjang.pdf')
  const { writeFile } = await import('node:fs/promises')
  await writeFile(file, pdf)
})

withAdmin('rincian berjenjang dan ZIP untuk semua SLS', async ({ page, request }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Buka rincian Kab. Solok', exact: true }).click()
  await page.getByRole('button', { name: 'Buka rincian Kecamatan 040', exact: true }).click()
  await page.getByRole('button', { name: 'Buka rincian Desa/kelurahan 001', exact: true }).click()
  await expect(page.getByText('1303/040/001/000102', { exact: true })).toBeVisible()
  const report = await (await request.get('/api/d/progres-lapangan-pes')).json()
  const created = await (await request.post(`/api/dashboards/${report.id}/exports`, { headers, data: { releaseId: report.currentRelease, includeDetail: true } })).json()
  let job
  await expect.poll(async () => { job = await (await request.get(`/api/jobs/${created.id}`)).json(); return job.status }, { timeout: 45_000 }).toBe('ready')
  const downloaded = await request.get(`/api/exports/${created.id}/download`)
  expect(downloaded.ok()).toBeTruthy()
  const pages = unzipSync(new Uint8Array(await downloaded.body()))
  expect(Object.keys(pages).length).toBe(job!.pages)
  expect(job!.pages).toBeGreaterThan(8)
})

withAdmin('impor idempoten, konflik penutupan, lalu cabut tautan dan periksa undangan', async ({ request, playwright, baseURL }) => {
  const created = await request.post('/api/admin/dashboards', { headers, data: { template: 'custom', title: 'Pilot akses' } })
  expect(created.ok()).toBeTruthy()
  const { id } = await created.json()
  const route = `/api/admin/dashboards/${id}`
  const body = (day: string) => ({ date: day, time: '15:00', wilayah: { name: 'wilayah.csv', mimeType: 'text/csv', buffer: Buffer.from('kode wilayah,target,selesai\n1303,100,30\n1371,100,40') } })
  const prepared = await request.post(`${route}/imports`, { headers, multipart: body('2026-11-14') })
  const upload = await prepared.json()
  expect(upload.status).toBe('uploaded')
  const job = await importReady(request, upload.id)
  const duplicate = await request.post(`${route}/imports`, { headers, multipart: body('2026-11-14') })
  expect((await duplicate.json()).id).toBe(job.id)
  const proof = async (job: { id: string }) => (await (await request.post('/api/auth/confirm', { headers, data: { jobId: job.id, password: secret } })).json()).proof
  const key = { hash: job.hash, idempotencyKey: 'd1a71a92-804a-4e31-b95a-3f88e5b14995', proof: await proof(job) }
  const committed = await request.post(`/api/admin/imports/${job.id}/commit`, { headers, data: key })
  expect(committed.ok()).toBeTruthy()
  const retry = await request.post(`/api/admin/imports/${job.id}/commit`, { headers, data: key })
  expect((await retry.json()).snapshotId).toBe((await committed.json()).snapshotId)
  const state = await (await request.get(route)).json()
  const published = await request.post(`${route}/publish`, { headers, data: { visibility: 'link', expectedRevision: state.draftRevision } })
  expect(published.ok()).toBeTruthy()
  const future = await (await request.post(`${route}/imports`, { headers, multipart: body('2026-11-15') })).json()
  const pending = await importReady(request, future.id)
  const pendingProof = await proof(pending)
  const closed = await request.post(`${route}/close`, { headers, data: { expectedActivityRevision: state.activityRevision } })
  expect(closed.ok()).toBeTruthy()
  const denied = await request.post(`/api/admin/imports/${pending.id}/commit`, { headers, data: { hash: pending.hash, proof: pendingProof, idempotencyKey: '138af859-31c0-4090-9ea7-d57e5f34296b' } })
  expect(denied.status()).toBe(409)
  expect((await denied.json()).code).toBe('ACTIVITY_CLOSED')
  const blockedUpload = await request.post(`${route}/imports`, { headers, multipart: body('2026-11-15') })
  expect(blockedUpload.status()).toBe(409)
  const grant = await (await request.post(`${route}/grants`, { headers, data: {} })).json()
  const anon = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  const readerPath = `/api/d/${state.slug}`
  expect((await anon.get(readerPath)).status()).toBe(404)
  expect((await anon.get('/api/catalog')).status()).toBe(401)
  expect((await anon.post('/api/share/exchange', { headers, data: { slug: state.slug, secret: grant.secret } })).ok()).toBeTruthy()
  expect((await (await anon.get(readerPath)).json()).activityStatus).toBe('closed')
  const queued = await (await anon.post(`/api/dashboards/${id}/exports`, { headers, data: { releaseId: (await published.json()).releaseId } })).json()
  expect(queued.status).toBe('queued')
  await request.delete(`${route}/grants/${grant.id}`, { headers })
  expect((await anon.get(readerPath)).status()).toBe(404)
  expect((await anon.get(`/api/jobs/${queued.id}`)).status()).toBe(404)
  await request.patch(`${route}/access`, { headers, data: { visibility: 'invite' } })
  await request.post(`${route}/grants`, { headers, data: { email: 'reader@example.test' } })
  expect((await anon.get(readerPath)).status()).toBe(404)
  await login(anon, 'reader')
  expect((await anon.get(readerPath)).ok()).toBeTruthy()
  expect((await anon.get(`${route}/preview`)).status()).toBe(403)
  const afterClose = await (await request.get(route)).json()
  expect((await request.post(`${route}/reopen`, { headers, data: { expectedActivityRevision: afterClose.activityRevision, reason: 'Lanjutkan pilot' } })).ok()).toBeTruthy()
  const reopened = await (await request.get(route)).json()
  const next = await (await request.post(`${route}/imports`, { headers, multipart: body('2026-11-15') })).json()
  const candidate = await importReady(request, next.id)
  const nextProof = await proof(candidate)
  const [commitRace, closeRace] = await Promise.all([
    request.post(`/api/admin/imports/${candidate.id}/commit`, { headers, data: { hash: candidate.hash, proof: nextProof, idempotencyKey: '44be8199-41f6-4407-823c-ba39c93137be' } }),
    request.post(`${route}/close`, { headers, data: { expectedActivityRevision: reopened.activityRevision } }),
  ])
  expect([commitRace, closeRace].filter(response => response.ok())).toHaveLength(1)
  expect([commitRace, closeRace].filter(response => response.status() === 409)).toHaveLength(1)
  expect((await request.post(`${route}/archive`, { headers, data: { expectedRevision: reopened.draftRevision } })).ok()).toBeTruthy()
  expect((await anon.get(readerPath)).status()).toBe(404)
  expect((await request.get(route)).ok()).toBeTruthy()
  await anon.dispose()
})

withAdmin('perubahan kondisi PES membatalkan konfirmasi lama dan pengaturan tersimpan setelah muat ulang', async ({ page, request }) => {
  const { id } = await (await request.post('/api/admin/dashboards', { headers, data: { template: 'pes' } })).json()
  await page.goto(`/studio/${id}?tab=data`)
  const date = page.getByLabel('Tanggal kondisi')
  await date.fill('2026-11-23')
  await page.getByLabel('Jam kondisi (WIB)').fill('09:00')
  const files = fixture(0)
  const batch = ['sls', 'ub', 'nonub'].map(slot => ({ name: files[slot].name, mimeType: 'text/csv', buffer: Buffer.from(files[slot].bytes) }))
  await page.getByLabel('Tiga ekspor progres PES').setInputFiles(batch)
  await page.getByRole('button', { name: 'Periksa unggahan', exact: true }).click()
  const confirmation = page.getByLabel('Kata sandi konfirmasi')
  await expect(confirmation).toBeVisible()
  const oldJob = new URL(page.url()).searchParams.get('job')
  await date.fill('2026-11-24')
  await expect(confirmation).toHaveCount(0)
  await expect(page.getByText(/Masukan berubah/)).toBeVisible()
  await page.getByRole('button', { name: 'Periksa ulang', exact: true }).click()
  await expect(confirmation).toBeVisible()
  expect(new URL(page.url()).searchParams.get('job')).not.toBe(oldJob)
  await expect(page.locator('.confirmation')).toContainText('24 November 2026')
  await page.getByRole('button', { name: 'Atur sumber' }).click()
  await page.getByLabel('Cara memilih berkas').selectOption('manual')
  await page.getByRole('button', { name: 'Simpan pengaturan sumber' }).click()
  await expect(page.getByText(/Profil tersimpan/)).toBeVisible()
  await page.goto(`/studio/${id}?tab=data`)
  const slots = page.getByRole('region', { name: 'Berkas yang dibutuhkan' })
  await expect(slots.getByRole('row')).toHaveCount(5)
})

withAdmin('keluar dari editor menunggu simpan dan perubahan gagal dapat dipulihkan', async ({ page, request }) => {
  const { id } = await (await request.post('/api/admin/dashboards', { headers, data: { template: 'custom' } })).json()
  await page.goto(`/studio/${id}`)
  const title = page.getByLabel('Judul kegiatan')
  const exit = page.getByRole('navigation', { name: 'Lokasi halaman' }).getByRole('link', { name: 'Studio pengelola' })
  await title.fill('Judul tersimpan ketika keluar')
  await exit.click()
  await expect(page).toHaveURL('/studio')
  await page.getByRole('link', { name: /Buka Judul tersimpan ketika keluar/ }).click()
  await expect(title).toHaveValue('Judul tersimpan ketika keluar')
  await page.route(`**/api/admin/dashboards/${id}/draft`, route => route.fulfill({ status: 503, json: { message: 'Simulasi simpan gagal.' } }))
  await title.fill('Judul tersimpan di perangkat')
  await exit.click()
  const dialog = page.getByRole('dialog', { name: 'Draf belum tersimpan' })
  await expect(dialog).toContainText('Simulasi simpan gagal.')
  await dialog.getByRole('button', { name: 'Tetap mengedit' }).click()
  await expect(title).toHaveValue('Judul tersimpan di perangkat')
  page.once('dialog', native => native.accept())
  await page.reload()
  await page.getByRole('button', { name: 'Pulihkan edit lokal' }).click()
  await expect(title).toHaveValue('Judul tersimpan di perangkat')
  await page.unrouteAll()
  await page.getByRole('button', { name: 'Simpan draf' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Semua perubahan tersimpan' })).toBeVisible()
})

withAdmin('kanvas desain menerima komponen dan kolom lalu menyimpan urutan setelah drag', async ({ page, request }) => {
  const { id } = await (await request.post('/api/admin/dashboards', { headers, data: { template: 'custom' } })).json()
  const path = `/api/admin/dashboards/${id}`
  const { draft, draftRevision } = await (await request.get(path)).json()
  const blank = await request.patch(`${path}/draft`, { headers, data: { definition: { ...draft, widgets: [] }, expectedRevision: draftRevision } })
  expect(blank.ok()).toBeTruthy()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/studio/${id}?tab=editor&section=widgets`)
  const canvas = page.getByRole('region', { name: 'Isi pratinjau dashboard' })
  const firstDrop = canvas.getByRole('region', { name: 'Area tambah komponen' })
  await page.getByRole('button', { name: 'Grafik batang', exact: true }).dragTo(firstDrop)
  const cells = canvas.locator('[data-layout-widget]')
  await expect(cells).toHaveCount(1)
  await page.getByRole('button', { name: 'Kartu angka', exact: true }).click()
  await expect(cells).toHaveCount(2)
  await canvas.getByRole('button', { name: 'Pilih atau seret Kartu angka' }).dragTo(cells.first())
  await expect(cells.first()).toContainText('Kartu angka')
  await page.getByRole('button', { name: 'Batalkan perubahan terakhir' }).click()
  await expect(cells.first()).toContainText('Grafik batang')
  await canvas.getByRole('button', { name: 'Pindah Grafik batang ke bawah' }).click()
  await expect(cells.first()).toContainText('Kartu angka')
  await page.getByText('Kolom dari Wilayah', { exact: true }).click()
  await page.locator('.canvas-field-list').getByRole('button').first().dragTo(cells.first())
  await expect(cells).toHaveCount(3)
  await expect(page.getByText('Semua perubahan tersimpan')).toBeVisible()
  const order = await cells.evaluateAll(items => items.map(item => item.getAttribute('data-layout-widget')))
  await page.reload()
  await expect(cells).toHaveCount(3)
  expect(await cells.evaluateAll(items => items.map(item => item.getAttribute('data-layout-widget')))).toEqual(order)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByText('Urutan komponen', { exact: true }).click()
  await expect(page.locator('.canvas-touch-list li')).toHaveCount(3)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

withAdmin('profil menjelaskan izin Admin dan Developer dapat membuka pengguna serta pengaturan peran', async ({ page, playwright, baseURL, browser }) => {
  await page.goto('/profil')
  await expect(page.getByText(/Pengguna dan peran dikelola oleh Developer/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Kelola peran' })).toHaveCount(0)
  const auth = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
  try {
    await login(auth, 'developer')
    const dev = await browser.newContext({ baseURL, storageState: await auth.storageState() })
    try {
      const manager = await dev.newPage()
      await manager.goto('/profil')
      await manager.getByRole('link', { name: 'Kelola peran' }).click()
      await expect(manager.getByRole('heading', { name: 'Izin Superadmin' })).toBeVisible()
      await expect(manager.getByRole('button', { name: 'Simpan role' }).first()).toBeVisible()
      await manager.getByRole('navigation', { name: 'Pengaturan pengguna' }).getByRole('link', { name: 'Pengguna', exact: true }).click()
      await expect(manager.getByRole('heading', { name: 'Tambah pengguna' })).toBeVisible()
      const table = manager.getByRole('region', { name: 'Tabel pengguna' })
      const collator = new Intl.Collator('id-ID', { sensitivity: 'base', numeric: true })
      await expect(table.locator('.role-badge[data-role="developer"]').first()).toHaveText('Developer')
      for (const [index, name] of ['Nama', 'Email', 'Peran'].entries()) {
        const heading = table.getByRole('columnheader', { name, exact: true })
        const toggle = heading.getByRole('button', { name, exact: true })
        const values = table.locator(`tbody tr > :nth-child(${index + 1})`)
        if (index !== 0) await toggle.click()
        await expect(heading).toHaveAttribute('aria-sort', 'ascending')
        const order = await values.allTextContents()
        expect(order.length).toBeGreaterThan(1)
        expect(order).toEqual(order.toSorted(collator.compare))
        await toggle.press('Enter')
        await expect(heading).toHaveAttribute('aria-sort', 'descending')
        expect(await values.allTextContents()).toEqual(order.toSorted((a, b) => collator.compare(b, a)))
      }
      await manager.setViewportSize({ width: 390, height: 844 })
      expect(await manager.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    } finally { await dev.close() }
  } finally { await auth.dispose() }
})

withAdmin('unggah awal beberapa sumber mengenali kunci dan memperbaiki sel sebelum menyimpan angka', async ({ page, request }) => {
  await page.goto('/template')
  await page.getByRole('button', { name: 'Susun sendiri', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Unggah data awal' })).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').at(-1)
  const picker = page.getByLabel('Pilih berkas awal')
  await expect(picker).toBeVisible()
  await expect(picker).toHaveAttribute('multiple', '')
  await expect(uploadInput(page, 'Wilayah')).toBeHidden()
  await page.getByRole('button', { name: 'Pakai format Wilayah bawaan' }).click()
  await expect(uploadInput(page, 'Wilayah')).toBeVisible()
  await page.getByRole('button', { name: 'Sembunyikan format Wilayah bawaan' }).click()
  await page.getByRole('button', { name: 'Atur sumber', exact: true }).click()
  await page.getByRole('link', { name: 'Pilih beberapa berkas untuk unggah awal' }).click()
  await expect(picker).toBeVisible()
  await picker.setInputFiles([
    { name: 'progres-desa.csv', mimeType: 'text/csv', buffer: Buffer.from([
      'kode desa,kode kecamatan,progres (%),skor,status',
      '1312010001,1312010,70%,10,Berjalan',
      '1312010002,1312010,20%,2,Selesai',
      '1312010003,1312010,30%,8,Berjalan',
      '1312020001,1312020,90%,salah,Selesai',
      '1312020002,1312020,10%,0,Berjalan',
    ].join('\n')) },
    { name: 'referensi-kecamatan.csv', mimeType: 'text/csv', buffer: Buffer.from(
      'kode kecamatan,keterangan\n1312010,Kecamatan satu\n1312020,Kecamatan dua',
    ) },
  ])
  await page.getByRole('button', { name: 'Periksa struktur', exact: true }).click()
  const sources = page.locator('.initial-source')
  await expect(sources).toHaveCount(2)
  const desa = sources.first()
  await expect(desa.getByLabel('Satu baris mewakili')).toHaveValue('village')
  await expect(desa.getByLabel('Kunci utama')).toHaveValue('0')
  await page.getByText('Kandidat relasi (1)', { exact: true }).click()
  await expect(page.getByText(/2\/2 nilai unik cocok/)).toBeVisible()
  const score = desa.getByLabel('Tipe skor', { exact: true })
  await expect(score).toHaveValue('count')
  await score.selectOption('category')
  const scoreRow = desa.getByRole('row').filter({ has: page.getByLabel('Tipe skor', { exact: true }) })
  await expect(scoreRow.getByText('Alfabet')).toBeVisible()
  await score.selectOption('number')
  await expect(scoreRow.getByText('Numerik')).toBeVisible()
  await scoreRow.getByText('1 nilai perlu diperiksa').click()
  await scoreRow.getByPlaceholder('Isi nilai koreksi').fill('12')
  await page.getByRole('button', { name: 'Simpan struktur dan pilih berkas ini' }).click()
  await expect(page.getByText('2 dari 2 berkas wajib siap')).toBeVisible()
  await page.getByLabel('Tanggal kondisi').fill('2026-11-26')
  await page.getByLabel('Jam kondisi (WIB)').fill('15:00')
  await page.getByRole('button', { name: 'Periksa unggahan', exact: true }).click()
  await page.getByLabel('Kata sandi konfirmasi').fill(secret)
  await page.getByRole('button', { name: 'Terapkan hasil unggahan' }).click()
  await expect(page.getByRole('button', { name: 'Perbarui data', exact: true })).toBeVisible()
  const state = await (await request.get(`/api/admin/dashboards/${id}`)).json()
  const [first, second] = state.draft.datasets
  expect([first.grain, second.grain]).toEqual(['village', 'subdistrict'])
  expect(state.preview.data[first.id].rows.find((row: { code: string }) => row.code === '1312020001').values.kolom_4).toBe(12)
  expect(state.preview.data[first.id].rows[0].values.kolom_3).toBe(.7)
  expect(state.draft.widgets.some((widget: { type: string }) => widget.type === 'progress')).toBeTruthy()
  await page.goto(`/studio/${id}?tab=preview`)
  const table = page.getByRole('region', { name: 'Tabel progres-desa', exact: true })
  await table.getByRole('button', { name: 'skor', exact: true }).click()
  await expect(table.locator('tbody tr > :nth-child(4)')).toHaveText(['0', '2', '8', '10', '12'])
})

withAdmin('pemeriksaan Gemini membuka pratinjau dan unggah awal menerima kunci gabungan', async ({ page }) => {
  const created = await page.request.post('/api/admin/dashboards', { headers, data: { template: 'custom' } })
  const { id } = await created.json()
  const path = `/api/admin/dashboards/${id}`
  const before = await (await page.request.get(path)).json()
  await page.route(`**${path}`, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), aiAvailable: true } })
  })
  let finish!: () => void
  const ready = new Promise<void>(resolve => { finish = resolve })
  await page.route(`**${path}/initial-analysis`, async route => {
    expect(route.request().postData()).toMatch(/name="useAi"\r\n\r\ntrue/)
    const response = await route.fetch()
    await ready
    await route.fulfill({ response })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`/studio/${id}?tab=data`)
  await page.getByLabel('Pilih berkas awal').setInputFiles({
    name: 'progres-status.csv', mimeType: 'text/csv', buffer: Buffer.from([
      'wilayah,status,volume', '1303,Berjalan,10', '1303,Selesai,10', '1304,Berjalan,10', '1304,Selesai,10',
    ].join('\n')),
  })
  await page.getByRole('switch', { name: 'Gunakan Gemini' }).press('Space')
  await page.getByRole('button', { name: 'Periksa struktur', exact: true }).click()
  await expect(page.getByText('Gemini sedang menganalisis berkas…')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Memeriksa struktur…' })).toBeDisabled()
  finish()
  await expect(page).toHaveURL(/tab=preview&initial=1$/)
  await expect(page.getByRole('heading', { name: 'Pratinjau usulan dashboard' })).toBeFocused()
  await expect(page.getByText('Ada berkas yang masih perlu kunci utama.', { exact: false })).toBeVisible()
  const table = page.getByRole('region', { name: 'Tabel progres-status' })
  await expect(table.getByRole('rowheader', { name: 'Baris 1' })).toBeVisible()
  await expect(table.getByRole('cell', { name: 'Berjalan' }).first()).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  const after = await (await page.request.get(path)).json()
  expect(after.draftRevision).toBe(before.draftRevision)
  await page.getByRole('link', { name: 'Tinjau struktur dan lanjutkan unggah' }).click()
  await page.getByLabel('Kunci utama').selectOption({ label: 'Gabungan dua kolom' })
  const save = page.getByRole('button', { name: 'Simpan struktur dan pilih berkas ini' })
  await expect(save).toBeDisabled()
  const second = page.getByLabel('Kolom kunci kedua')
  await expect(second).toBeDisabled()
  await page.getByLabel('Kolom kunci pertama').selectOption({ label: 'wilayah' })
  await expect(second.locator('option')).toHaveText(['Pilih kolom kedua', 'status'])
  await second.selectOption({ label: 'status' })
  await expect(page.getByText('Gabungan kedua kolom terisi dan unik di seluruh berkas.')).toBeVisible()
  await save.click()
  await expect(page.getByText('1 dari 1 berkas wajib siap')).toBeVisible()
  await page.getByRole('button', { name: 'Periksa unggahan', exact: true }).click()
  await expect(page.getByText('4 observasi', { exact: true })).toBeVisible()
  await page.getByLabel('Kata sandi konfirmasi').fill(secret)
  await page.getByRole('button', { name: 'Terapkan hasil unggahan' }).click()
  await expect(page.getByRole('button', { name: 'Perbarui data', exact: true })).toBeVisible()
  const saved = await (await page.request.get(path)).json()
  const [source] = saved.draft.datasets
  expect(source.grain).toBe('record')
  expect(saved.mappings[source.id].identityColumns).toEqual(['wilayah', 'status'])
  expect(saved.preview.data[source.id].rows.map((row: { values: Record<string, unknown> }) => Object.values(row.values))).toEqual([
    ['1303', 'Berjalan', 10], ['1303', 'Selesai', 10], ['1304', 'Berjalan', 10], ['1304', 'Selesai', 10],
  ])
  await page.goto(`/studio/${id}?tab=data`)
  await uploadInput(page, 'progres-status').setInputFiles({
    name: 'progres-berulang.csv', mimeType: 'text/csv', buffer: Buffer.from('wilayah,status,volume\n1303,Berjalan,10\n1303,Berjalan,12'),
  })
  await page.getByRole('button', { name: 'Periksa unggahan', exact: true }).click()
  await expect(page.getByText('Gabungan kedua nilai kunci muncul lebih dari sekali.')).toBeVisible()
})
