import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as xlsx from 'xlsx'
import { definitionSchema, templateIds, type Dataset, type DatasetData, type UploadMapping } from '../packages/contracts/index'
import { formatDateTime } from '../packages/contracts/datetime'
import { evaluate, compileFormulas, evaluateCardFormula, interpolateTemplate, parseFormula } from '../packages/metrics/formula'
import { aggregate, applyFormulas, delta, evaluateCardFilter, indicator, previousDay, sortRows, targetRatio, weightedTarget } from '../packages/metrics/index'
import { ImportError, inspectInitialFile, normalizeUpload, previewSource, profileAnalysisFile, readDataset } from '../packages/adapters/index'
import { exampleFiles } from '../fixtures/synthetic/index'
import { templateDefinition } from '../templates/index'
import { labelBpsRow } from '../apps/api/src/location-reference'
import { villageGroups } from '../packages/widgets/village-groups'

test('koreksi nilai berlaku hanya untuk berkas yang ditinjau dan penyortiran mengikuti tipe kolom', () => {
  const file = { name: 'observasi.csv', bytes: Buffer.from('kode sls,nilai,kategori\n13120100010001,2,B\n13120100010002,typo,A') }
  const { profile } = inspectInitialFile(file)
  const dataset: Dataset = {
    id: 'sumber', label: 'Observasi', grain: 'sls',
    fields: [{ id: 'nilai', label: 'nilai', unit: 'number', aliases: [], nullable: true, public: true },
      { id: 'kategori', label: 'kategori', unit: 'category', aliases: [], nullable: true, public: true }],
  }
  const repair = { fileHash: profile.fileHash, cells: [{ location: 'observasi.csv, baris 3', column: 'nilai', value: '12' }] }
  const mapping = { region: 'kode sls', repair }
  const { rows } = readDataset(file, dataset, mapping, false)
  assert.equal(profile.grain, 'sls')
  assert.deepEqual(sortRows(rows, 'nilai', false).map(row => row.values.nilai), [2, 12])
  assert.deepEqual(sortRows(rows, 'kategori', false).map(row => row.values.kategori), ['A', 'B'])
  assert.throws(() => readDataset({ ...file, bytes: Buffer.from('kode sls,nilai,kategori\n13120100010001,2,B\n13120100010002,typo-baru,A') }, dataset, mapping, false),
    (error: unknown) => error instanceof ImportError && error.notice.code === 'INVALID_NUMBER')
})

const encode = (name: string, content: string) => ({ name, bytes: new TextEncoder().encode(content) })
const row = (code: string, values: DatasetData['rows'][number]['values']) => ({ code, name: code, values })

test('kunci gabungan menerima kolom berulang dan menjaga identitas saat urutan berubah', () => {
  const header = 'wilayah,status,volume'
  const lines = ['001,Berjalan,10', '001,Selesai,10', '002,Berjalan,10', '002,Selesai,10']
  const file = (rows: string[]) => encode('wilayah-status.csv', [header, ...rows].join('\n'))
  const dataset: Dataset = { id: 'sumber', label: 'Kondisi', grain: 'record', fields: [
    { id: 'wilayah', label: 'wilayah', unit: 'category', aliases: [], nullable: false, public: true },
    { id: 'status', label: 'status', unit: 'category', aliases: [], nullable: false, public: true },
  ] }
  const mapping: UploadMapping = { identityColumns: ['wilayah', 'status'] }
  assert.deepEqual(inspectInitialFile(file(lines)).profile.identityPairs, [[0, 1]])
  const { rows } = readDataset(file(lines), dataset, mapping, false)
  assert.equal(new Set(rows.map(row => row.code)).size, 4)
  assert.deepEqual(rows.map(row => Object.values(row.values)), [['001', 'Berjalan'], ['001', 'Selesai'], ['002', 'Berjalan'], ['002', 'Selesai']])
  assert.deepEqual(readDataset(file(lines.toReversed()), dataset, { identityColumns: ['status', 'wilayah'] }, false).rows.map(row => row.code),
    rows.toReversed().map(row => row.code))
  const duplicated = [...lines, '001,berjalan,12']
  assert.deepEqual(inspectInitialFile(file(duplicated)).profile.identityPairs, [])
  assert.throws(() => readDataset(file(duplicated), dataset, mapping, false),
    (error: unknown) => error instanceof ImportError && error.notice.code === 'DUPLICATE_COMPOSITE_KEY' && error.notice.location === 'wilayah-status.csv, baris 6')
  assert.throws(() => readDataset(file([...lines, '002,,12']), dataset, mapping, false),
    (error: unknown) => error instanceof ImportError && error.notice.code === 'INCOMPLETE_COMPOSITE_KEY')
  assert.throws(() => readDataset(file(lines), { ...dataset, grain: 'district' }, mapping, false),
    (error: unknown) => error instanceof ImportError && error.notice.code === 'INVALID_COMPOSITE_KEY')
})

test('tanggal dan jam Excel serta CSV terdeteksi dan tersimpan hingga detik', () => {
  const dataset: Dataset = {
    id: 'wilayah', label: 'Wilayah', grain: 'district',
    fields: [
      { id: 'waktu', label: 'Waktu', unit: 'datetime', aliases: [], public: false, nullable: true },
      { id: 'jumlah', label: 'Jumlah', unit: 'count', aliases: [], public: true, nullable: false },
    ],
  }
  const seconds = [1, 5, 9, 13]
  const regions = ['1303', '1306', '1307', '1309']
  const labels = seconds.map(second => '20/11/2026 12:00:' + String(second).padStart(2, '0'))
  const canonical = seconds.map(second => '2026-11-20T12:00:' + String(second).padStart(2, '0'))
  const makeWorkbook = (date1904: boolean, bookType: 'xlsx' | 'xls') => {
    const book = xlsx.utils.book_new()
    book.Workbook = { WBProps: { date1904 } }
    const sheet = xlsx.utils.aoa_to_sheet([
      ['Wilayah', 'Waktu', 'Jumlah'],
      ...seconds.map((second, index) => [regions[index], Date.UTC(2026, 10, 20, 12, 0, second) / 86_400_000 + (date1904 ? 24_107 : 25_569), 46_000]),
    ])
    for (const index of seconds.keys()) sheet['B' + (index + 2)].z = 'dd/mm/yyyy hh:mm:ss'
    xlsx.utils.book_append_sheet(book, sheet, 'Data')
    return { name: 'uji.' + bookType, bytes: new Uint8Array(xlsx.write(book, { type: 'array', bookType })) }
  }
  const csv = encode('uji.csv', 'wilayah,waktu,jumlah\n' + labels.map((label, index) => [regions[index], label.replace(' ', '   '), 46_000].join(',')).join('\n'))

  for (const file of [csv, makeWorkbook(false, 'xlsx'), makeWorkbook(true, 'xlsx'), makeWorkbook(false, 'xls')]) {
    assert.deepEqual(previewSource(file, dataset, {}).columns.map(column => column.unit), ['count', 'datetime', 'count'])
    assert.equal(profileAnalysisFile(file, {}).columns[1].kind, 'datetime')
    const data = readDataset(file, dataset, {}, false)
    assert.deepEqual(data.rows.map(row => row.values.waktu), canonical)
    assert.deepEqual(data.rows.map(row => formatDateTime(String(row.values.waktu))), labels)
    assert.ok(data.rows.every(row => row.values.jumlah === 46_000))
    assert.deepEqual(sortRows(data.rows, 'waktu', true).map(row => row.values.waktu), [...canonical].reverse())
  }

  const invalidDate = encode('salah.csv', 'wilayah,waktu,jumlah\n1303,31/11/2026 12:00:01,46000')
  assert.throws(() => readDataset(invalidDate, dataset, {}, false), (error: unknown) => error instanceof ImportError && error.notice.code === 'INVALID_DATETIME')
})

const sampleDataset: Dataset = { id: 'sample', label: 'Contoh', grain: 'district', fields: ['a', 'b', 'c', 'd'].map(id => ({ id, label: id.toUpperCase(), aliases: [], public: true, unit: 'count', nullable: true, formula: id === 'd' ? 'A * B + C' : undefined })) }

test('kontrak seluruh template dan referensi widget', () => {
  for (const name of templateIds) assert.ok(definitionSchema.safeParse(templateDefinition(name)).success)
  const definition = templateDefinition('pes')
  definition.datasets[0].fields.find(field => field.id === 'selesai')!.public = false
  assert.equal(definitionSchema.safeParse(definition).success, false)
})

test('ekspor assignment menyimpan kode Sub-SLS utuh dan menandai selisih per baris', () => {
  const { datasets } = templateDefinition('assignment')
  const fields = datasets[0].fields.filter(field => !field.formula)
  const headers = ['KODE_SUB_SLS', ...fields.map(field => field.id.toUpperCase())]
  const makeRow = (code: string, variance: number) => {
    const values: Record<string, number> = {
      no: 1, total_semua_assignment: 10, total_prelist: 6, prelist_open_draft: 2, prelist_submit: 4,
      prelist_keluarga_dtsen: 6, total_assignment_baru: 4, baru_submit: 4, baru_nonbku: 4, selisih_validasi: variance,
    }
    return [code, ...fields.map(field => values[field.id] ?? 0)].join(',')
  }
  const codes = ['1312001001000001', '1312001001000002', '1312001001000003']
  const lines = codes.map((code, index) => makeRow(code, [0, -1, 1][index]))
  const file = encode('assignment.csv', [headers.join(','), ...lines].join('\n'))
  const { data, warnings } = normalizeUpload('assignment', datasets, { assignment: file })
  assert.deepEqual(data.assignment.rows.map(row => row.code), codes)
  assert.deepEqual(data.assignment.rows.map(row => row.values.perlu_diperiksa), [0, 1, 1])
  assert.equal(aggregate(data.assignment, 'total_submit').value, 24)
  assert.equal(indicator(data.assignment, datasets[0], 'total_submit', 'total_semua_assignment').value, .8)
  assert.equal(warnings[0]?.code, 'ASSIGNMENT_RECONCILIATION')
  const duplicate = encode('duplicate.csv', [headers.join(','), lines[0], lines[0]].join('\n'))
  assert.throws(() => readDataset(duplicate, datasets[0], {}, false), (error: unknown) => error instanceof ImportError && error.notice.code === 'DUPLICATE_REGION')
})

test('nama SLS dan kelompok desa memakai prefiks BPS serta mempertahankan identitas Sub-SLS', () => {
  const { datasets, widgets } = templateDefinition('assignment')
  const widget = widgets.find(item => item.id === 'ringkasan')!
  const ids = ['1312010001000402', '1312010001000805', '1312020003000101', '1312000999000100']
  const rows = ids.map((code, index) => labelBpsRow(row(code, { total_semua_assignment: index + 1 }), true))
  const result = villageGroups(rows, widget, datasets[0], '')
  assert.equal(result.parents.length, 3)
  assert.equal(result.parents[0].name, 'Aia Bangih')
  assert.equal(result.parents[0].values.total_semua_assignment, 3)
  assert.equal(result.parents[2].name, 'Desa/kelurahan 1312000999')
  assert.deepEqual(result.children.get('1312010001')?.map(child => child.code), ids.slice(0, 2))
  assert.equal(rows[0].name, 'JORONG PASAR BARU BARAT')
  assert.equal(rows[2].name, 'JORONG SUKOREJO')
  assert.equal(villageGroups(rows, widget, datasets[0], 'aia bangih').children.get('1312010001')?.length, 2)
  assert.equal(villageGroups(rows, widget, datasets[0], 'kampung padang utara').parents[0].values.total_semua_assignment, 2)
})

test('kontrol PES dan definisi PPL, PML, final, gap', () => {
  const { data } = normalizeUpload('pes', templateDefinition('pes').datasets, exampleFiles('pes', 1))
  assert.equal(aggregate(data.sls, 'target').value, 244)
  assert.equal(aggregate(data.nonub, 'target').value, 37470)
  assert.equal(aggregate(data.ub, 'target').value, 250)
  assert.equal(aggregate(data.ub, 'final').value, 49)
  assert.equal(data.sls.detail?.filter(row => row.level === 'sls').length, 244)
  assert.ok(data.sls.detail?.some(row => row.code === '1303/040/001/000102' && row.parent === '1303/040/001'))
  for (const { values: v } of data.nonub.rows) {
    const pml = Number(v.completed) + Number(v.rejected) + Number(v.revoked)
    assert.equal(v.pml, pml)
    assert.equal(v.ppl, pml + Number(v.submitted))
    assert.equal(v.final, v.completed)
    assert.equal(v.gap, v.submitted)
  }
  assert.equal(targetRatio('2026-11-14', '2026-11-27', '2026-11-01', 1), 13 / 27)
  assert.ok(Math.abs(weightedTarget([{ target: 30, deadline: '2026-11-23' }, { target: 50, deadline: '2026-11-27' }], '2026-11-14', '2026-11-01', 0)! - ((30 * 14 / 23 + 50 * 14 / 27) / 80)) < 1e-12)
})

test('PES mendeteksi batch lintas format dan membedakan UB dari target per wilayah', () => {
  const files = exampleFiles('pes', 1)
  const datasets = templateDefinition('pes').datasets
  const { data: expected } = normalizeUpload('pes', datasets, files)
  const grid = (file: typeof files.sls) => new TextDecoder().decode(file.bytes).trim().split(/\r?\n/).map(line => line.split(','))
  const [slsHeaders, ...slsRows] = grid(files.sls)
  const slsLong = encode('ringkasan.tsv', [
    'Ekspor progres dari aplikasi',
    'level_2_full_code\tstatus\tjumlah',
    ...slsRows.flatMap(([code, ...counts]) => counts.map((count, index) => `${code}.0\t${slsHeaders[index + 1]}\t${Number(count || 0)}`)),
  ].join('\n'))
  const book = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['Laporan penugasan']]), 'Petunjuk')
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([['Data assignment'], [], ...grid(files.ub)]), 'Ekspor')
  const ubWorkbook = { name: 'assignment.xlsx', bytes: new Uint8Array(xlsx.write(book, { type: 'array', bookType: 'xlsx' })) }
  const [headers, ...records] = grid(files.nonub)
  const nonubJson = encode('assignment.json', JSON.stringify({ data: { rows: records.map(record => Object.fromEntries(headers.map((header, index) => [header, record[index]]))) } }))
  const { data, sources } = normalizeUpload('pes', datasets, { auto_1: ubWorkbook, auto_2: nonubJson, auto_3: slsLong })
  assert.deepEqual(sources, { sls: slsLong.name, ub: ubWorkbook.name, nonub: nonubJson.name })
  for (const slot of ['ub', 'nonub', 'sls']) assert.deepEqual(data[slot].rows.map(row => row.values), expected[slot].rows.map(row => row.values))
  assert.throws(() => normalizeUpload('pes', datasets, { auto_1: ubWorkbook, auto_2: files.ub, auto_3: slsLong }),
    (error: unknown) => error instanceof ImportError && error.notice.code === 'PES_UB_UNCERTAIN')
})

test('rumus aman, presedensi, null, siklus, satuan dan izin', () => {
  const check = (formula: string) => evaluate(parseFormula(formula).expression, { a: 2, b: 5, c: 3 })
  assert.deepEqual(check('A * B + C'), { value: 13 })
  assert.deepEqual(check('2*(5+3)'), { value: 16 })
  assert.equal(check('2 / (c - 3)').reason, 'Pembagi bernilai nol.')
  assert.equal(check('2 * missing').value, null)
  assert.equal(check('-2 * -3').value, 6)
  assert.deepEqual(evaluate(parseFormula('<A> * 10 + <B>', sampleDataset).expression, { a: 2, b: 5, c: 3 }), { value: 25 })
  assert.deepEqual(evaluate(parseFormula('round(sqrt(<a> * 8))', sampleDataset).expression, { a: 2, b: 5, c: 3 }), { value: 4 })
  const statsData: DatasetData = {
    rows: [
      { code: 'p1', name: 'Petugas Satu', values: { nilai: 10, periode: 'Triwulan I 2026' } },
      { code: 'p2', name: 'Petugas Dua', values: { nilai: 20, periode: 'Triwulan I 2026' } },
      { code: 'p3', name: 'Petugas Tiga', values: { nilai: 30, periode: 'Triwulan I 2026' } },
    ],
  }
  const statsDataset: Dataset = {
    id: 'petugas', label: 'Petugas', grain: 'person',
    fields: [
      { id: 'nilai', label: 'Nilai Capaian', unit: 'number', aliases: [], public: true, nullable: true },
      { id: 'periode', label: 'Periode Data', unit: 'category', aliases: [], public: true, nullable: true },
    ],
  }
  assert.equal(aggregate(statsData, 'nilai', { op: 'sum' }).value, 60)
  assert.equal(aggregate(statsData, 'nilai', { op: 'median' }).value, 20)
  assert.equal(aggregate(statsData, 'nilai', { op: 'min' }).value, 10)
  assert.equal(aggregate(statsData, 'nilai', { op: 'max' }).value, 30)
  assert.equal(aggregate(statsData, 'nilai', { op: 'variance' }).value, 100)
  assert.equal(aggregate(statsData, 'nilai', { op: 'stdev' }).value, 10)
  assert.equal(indicator(statsData, statsDataset, 'nilai', undefined, 'stdev').value, 10)
  assert.equal(evaluateCardFormula('sum(<nilai>) * 2', statsDataset, statsData).value, 120)
  assert.equal(evaluateCardFormula('stdev(<Nilai Capaian>) + <nilai>[0]', statsDataset, statsData).value, 20)
  assert.equal(evaluateCardFormula('variance(<nilai>)', statsDataset, statsData).value, 100)
  assert.equal(
    interpolateTemplate('Update di periode <Periode Data>[0] oleh <identitas>[0], total <sum(nilai)>, sd <stdev(nilai)>', [statsDataset], { petugas: statsData }, statsDataset),
    'Update di periode Triwulan I 2026 oleh Petugas Satu, total 60, sd 10',
  )
  assert.throws(() => parseFormula('2; 1'))
  assert.throws(() => parseFormula('b = 1'))
  const cycle = structuredClone(sampleDataset)
  cycle.fields[0].formula = 'd + 1'
  assert.throws(() => compileFormulas(cycle), /a → d → a/)
  const privateDataset = structuredClone(sampleDataset)
  privateDataset.fields[0].public = false
  assert.throws(() => compileFormulas(privateDataset), /kolom terbatas/)
  const incompatible = structuredClone(sampleDataset)
  incompatible.fields[0].unit = 'percent'
  incompatible.fields[3].formula = 'a + b'
  assert.throws(() => compileFormulas(incompatible), /Satuan/)
})

test('agregasi, rekap terpisah, delta kalender dan sorting numerik', () => {
  const data = { rows: [row('1', { a: 2, b: 5, c: 3, d: 13, score: 20, category: 'A' }), row('2', { a: 1, b: 4, c: 0, d: 4, score: null, category: 'B' }), row('3', { score: 40 })], reported: { score: 5 } }
  assert.equal(aggregate(data, 'd').value, 17)
  assert.equal(aggregate(data, 'd', { op: 'formula' }, sampleDataset).value, 30)
  assert.deepEqual(aggregate(data, 'score', { op: 'mean' }), { value: 30, coverage: 2, reason: undefined })
  assert.equal(aggregate(data, 'score', { op: 'reportedValue' }).value, 5)
  assert.equal(aggregate(data, 'category', { op: 'mode' }).value, null)
  assert.equal(aggregate(data, 'category', { op: 'none' }).value, null)
  const report = (a: number, b: number) => ({ rows: [row('1', { a, b })] })
  assert.ok(Math.abs(delta(report(42, 120), report(30, 100), sampleDataset, 'a', 'b').value! - 0.05) < 1e-12)
  assert.equal(delta(report(42, 120), undefined, sampleDataset, 'a', 'b').value, null)
  assert.equal(indirectRatio(), 10 / 12)
  function indirectRatio() { return aggregate({ rows: [row('1', { a: 1, b: 2 }), row('2', { a: 9, b: 10 })] }, 'a', { op: 'ratioOfSums', numerator: 'a', denominator: 'b' }).value }
  assert.equal(previousDay('2026-01-01'), '2025-12-31')
  assert.equal(previousDay('2024-03-01'), '2024-02-29')
  const rows = [row('null', { x: null }), row('100', { x: 100 }), row('2', { x: 2 }), row('10', { x: 10 })]
  assert.deepEqual(sortRows(rows, 'x', false).map(row => row.code), ['2', '10', '100', 'null'])
  assert.deepEqual(sortRows(rows, 'x', true).map(row => row.code), ['100', '10', '2', 'null'])
})

test('CSV, XLSX, XLS dan JSON memberi nilai yang sama dan alias tidak tergantung posisi', () => {
  const csv = encode('data.csv', '\ufeffKode wilayah;C;A;B\r\n1303;3;2;5\r\n1371;0;1;4')
  const reordered = encode('berubah.csv', 'B,A versi kedua,Kode wilayah,C\n5,2,1303,3\n4,1,1371,0')
  const json = encode('data.json', JSON.stringify({ data: { wilayah: [{ code: '1303', a: { nilai: 2 }, b: 5, c: 3 }, { code: '1371', a: { nilai: 1 }, b: 4, c: 0 }] } }))
  const sheet = xlsx.utils.aoa_to_sheet([['Kode wilayah', 'A', 'B', 'C'], ['1303 Solok', 2, 5, 3], ['1371', 1, 4, 0]])
  const book = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(book, sheet, 'Data')
  const external = structuredClone(sampleDataset)
  external.fields[0].aliases = ['A versi kedua']
  const datasets = [external]
  const files = [csv, reordered, json, ...(['xlsx', 'xls'] as const).map(ext => ({ name: `data.${ext}`, bytes: new Uint8Array(xlsx.write(book, { type: 'array', bookType: ext === 'xls' ? 'biff8' : 'xlsx' })) }))]
  const data = files.map(file => normalizeUpload('custom', datasets, { sample: file }, file.name.endsWith('.json') ? { sample: { jsonPath: 'data.wilayah', columns: { a: 'a.nilai' } } } : {}).data.sample.rows.map(({ code, values }) => [code, values]))
  for (const item of data) assert.deepEqual(item, [['1303', { a: 2, b: 5, c: 3, d: 13 }], ['1371', { a: 1, b: 4, c: 0, d: 4 }]])
  assert.throws(() => normalizeUpload('custom', datasets, { sample: encode('salah.xls', 'Kode wilayah,A,B,C\n1303,2,5,3') }), (error: unknown) => error instanceof ImportError && error.notice.code === 'INVALID_WORKBOOK')
  assert.throws(() => normalizeUpload('custom', datasets, { sample: encode('duplikat.csv', 'Kode wilayah,A,B,C\n1303,2,5,3\n1303,4,3,0') }), (error: unknown) => error instanceof ImportError && error.notice.location?.includes('baris 3') === true)
})

test('blok workbook Susenas–Seruti, formula dan rekap provinsi', () => {
  const { data, warnings, collection } = normalizeUpload('susenas', templateDefinition('susenas').datasets, exampleFiles('susenas', 1))
  assert.equal(data.susenas.rows.length, 19)
  assert.equal(data.seruti.rows.length, 19)
  assert.equal(data.susenas.rows[0].values.target, 210)
  assert.equal(data.seruti.rows[0].values.target, 80)
  assert.ok(Math.abs(Number(data.susenas.rows[0].values.progress) - 0.535) < 1e-10)
  assert.ok(Math.abs(Number(data.susenas.reported?.progress) - 0.715) < 1e-10)
  assert.equal(data.seruti.reported?.inti, 0.69)
  assert.deepEqual(collection?.map(item => [item.date, item.time, item.rows.length]), [['2026-03-10', null, 19], ['2026-03-17', '09:10', 19]])
  assert.deepEqual(warnings, [])
})

test('agregasi baris berdasarkan nilai unik kolom (kategori list/mode & numerik sum/mean + rumus)', () => {
  const dataset: Dataset = {
    id: 'petugas', label: 'Progres Petugas', grain: 'person',
    fields: [
      { id: 'wilayah', label: 'Wilayah', unit: 'category', aliases: [], nullable: true, public: true },
      { id: 'status', label: 'Status', unit: 'category', aliases: [], nullable: true, public: true },
      { id: 'direview', label: 'Direview', unit: 'count', aliases: [], nullable: true, public: true },
      { id: 'target', label: 'Target', unit: 'count', aliases: [], nullable: true, public: true },
      { id: 'progres', label: 'Progres', unit: 'percent', aliases: [], nullable: true, public: true, formula: 'direview / target' },
    ],
    groupBy: {
      enabled: true,
      key: '$row',
      rules: { wilayah: 'list', status: 'mode', direview: 'sum', target: 'sum' },
    },
  }
  const csv = encode('petugas.csv', [
    'Nama Petugas,Wilayah,Status,Direview,Target',
    'User A,Wilayah B,Selesai,20,50',
    'User A,Wilayah C,Proses,10,50',
    'User A,Wilayah D,Selesai,30,100',
    'User A,Wilayah B,Selesai,40,50',
    'User B,Wilayah E,Proses,25,100',
  ].join('\n'))
  const { data } = normalizeUpload('custom', [dataset], { petugas: csv })
  assert.equal(data.petugas.rows.length, 2)
  const userA = data.petugas.rows.find(item => item.name === 'User A')!
  assert.equal(userA.values.wilayah, 'Wilayah B, Wilayah C, Wilayah D')
  assert.equal(userA.values.status, 'Selesai')
  assert.equal(userA.values.direview, 100)
  assert.equal(userA.values.target, 250)
  assert.ok(Math.abs(Number(userA.values.progres) - 0.4) < 1e-10)
  const userB = data.petugas.rows.find(item => item.name === 'User B')!
  assert.equal(userB.values.wilayah, 'Wilayah E')
  assert.equal(userB.values.direview, 25)
  assert.equal(userB.values.target, 100)
  assert.ok(Math.abs(Number(userB.values.progres) - 0.25) < 1e-10)
  const completed = evaluateCardFilter(data.petugas, dataset, { field: 'progres', op: 'gte', value: 40 }, false)
  assert.equal(completed.value, 1)
  assert.equal(completed.target, 2)
  const completedPct = evaluateCardFilter(data.petugas, dataset, { field: 'progres', op: 'gte', value: 40 }, true)
  assert.equal(completedPct.value, 0.5)
  const byStatus = evaluateCardFilter(data.petugas, dataset, { field: 'status', op: 'eq', value: 'Selesai' }, false)
  assert.equal(byStatus.value, 1)
})

test('applyFormulas mengevaluasi match yang menargetkan kolom statusRules', () => {
  const dataset: Dataset = {
    id: 'uji_status',
    label: 'Uji Status',
    grain: 'sub_sls',
    fields: [
      { id: 'pct', label: 'Approved (%)', unit: 'percent', aliases: [], nullable: false, public: true },
      {
        id: 'status',
        label: 'Status',
        unit: 'category',
        aliases: [],
        nullable: false,
        public: true,
        statusDefault: 'Belum Selesai',
        statusRules: [{ field: 'pct', op: 'gte', value: 100, label: 'Approved' }],
      },
      {
        id: 'is_approved',
        label: 'Approved 100%',
        unit: 'count',
        aliases: [],
        nullable: false,
        public: true,
        match: { field: 'status', op: 'eq', value: 'Approved' },
      },
    ],
  }
  const result = applyFormulas(dataset, {
    rows: [
      { code: '1303080005000102', name: 'SLS 1', values: { pct: 1 } },
      { code: '1303080005000103', name: 'SLS 2', values: { pct: 0.5 } },
    ],
  })
  assert.equal(result.rows[0].values.status, 'Approved')
  assert.equal(result.rows[0].values.is_approved, 1)
  assert.equal(result.rows[1].values.status, 'Belum Selesai')
  assert.equal(result.rows[1].values.is_approved, 0)
})
