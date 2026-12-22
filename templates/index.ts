import type { Dataset, Definition, Field, Rule, TemplateId, Widget } from '../packages/contracts/index'

const field = (id: string, label: string, aliases: string[] = [], unit: Field['unit'] = 'count'): Field =>
  ({ id, label, aliases, unit, nullable: true, public: true })
const derived = (id: string, label: string) => ({ ...field(id, label), derived: true })
const assignment = [
  field('open', 'Open'), field('draft', 'Draft'),
  field('submitted', 'Submitted by Pencacah'), field('completed', 'Completed by Pengawas'),
  field('rejected', 'Rejected by Pengawas'), field('revoked', 'Revoked by Pengawas'),
  derived('target', 'Target'), derived('ppl', 'Progres PPL'), derived('pml', 'Progres PML'),
  derived('final', 'Selesai final'), derived('gap', 'Selisih PPL–PML'),
]
const pesDatasets: Dataset[] = [
  { id: 'sls', label: 'SLS', grain: 'district', fields: [
    field('belum', 'Belum', ['SLS belum']), field('sedang', 'Sedang', ['SLS sedang']),
    field('selesai', 'Selesai', ['SLS selesai']), derived('target', 'Target'),
  ] },
  { id: 'nonub', label: 'Non-UB', grain: 'district', fields: assignment },
  { id: 'ub', label: 'UB', grain: 'district', fields: assignment },
]
const sumRules = (fields: string[]): Record<string, Rule> => Object.fromEntries(fields.map(id => [id, { op: 'sum' }]))
const version = { version: 1 } as const
const progress = (id: string, title: string, dataset: string, field: string, target?: string): Widget =>
  ({ ...version, id, title, type: 'progress', width: 'third', dataset, field, target })
const table = (id: string, title: string, dataset: string, fields: string[], rules = sumRules(fields)): Widget =>
  ({ ...version, id, title, type: 'table', width: 'full', dataset, fields, provinceFooter: { enabled: true, rules } })
const bars = (id: string, title: string, dataset: string, field: string, target?: string): Widget =>
  ({ ...version, id, title, type: 'bars', width: 'half', dataset, field, target })
const base = { schemaVersion: 1, timezone: 'Asia/Jakarta', satker: 'BPS Provinsi Sumatera Barat', theme: 'teal' } as const
const pes: Definition = {
  ...base, title: 'Progres Lapangan PES SE2026',
  description: 'Pantau penyelesaian SLS dan penugasan Non-UB serta UB pada wilayah sampel Sumatera Barat.',
  period: 'November 2026', datasets: pesDatasets,
  widgets: [
    progress('sls_done', 'SLS selesai', 'sls', 'selesai', 'target'),
    progress('nonub_done', 'Non-UB selesai final', 'nonub', 'final', 'target'),
    progress('ub_done', 'UB selesai final', 'ub', 'final', 'target'),
    { ...bars('sls_region', 'Penyelesaian SLS per wilayah', 'sls', 'selesai', 'target'), width: 'two-thirds' },
    { ...version, id: 'sls_status', title: 'Distribusi status SLS', type: 'donut', width: 'third', dataset: 'sls', fields: ['belum', 'sedang', 'selesai'] },
    table('sls_table', 'Rincian SLS', 'sls', ['target', 'belum', 'sedang', 'selesai']),
    table('nonub_table', 'Rincian penugasan Non-UB', 'nonub', ['target', 'ppl', 'pml', 'final', 'gap']),
    table('ub_table', 'Rincian penugasan UB', 'ub', ['target', 'ppl', 'pml', 'final', 'gap']),
  ],
}
const percent = (id: string, label: string, aliases: string[] = []) => ({ ...field(id, label, aliases, 'percent'), scale: 'percentage' as const })
const susenas: Definition = {
  ...base, title: 'Pengolahan Susenas–Seruti', theme: 'blue',
  description: 'Pantau target dan persentase pengolahan Susenas Maret dan Seruti Triwulan I di 19 kabupaten/kota.',
  period: 'Maret 2026', datasets: [
    { id: 'susenas', label: 'Susenas', grain: 'district', fields: [
      field('target', 'Target'), percent('pencacahan', 'Pencacahan', ['Pencacahan (%)']),
      percent('clean_k', 'Olah K bersih'), percent('error_k', 'Olah K error'),
      { ...percent('olah_k', 'Total olah K'), formula: 'clean_k + error_k' },
      percent('clean_kp', 'Olah KP bersih'), percent('error_kp', 'Olah KP error'),
      { ...percent('olah_kp', 'Total olah KP'), formula: 'clean_kp + error_kp' },
      { ...percent('progress', 'Progres pengolahan'), formula: '(olah_k + olah_kp) / 2' },
    ] },
    { id: 'seruti', label: 'Seruti', grain: 'district', fields: [
      field('target', 'Target'), percent('inti_clean', 'INTI bersih'), percent('inti', 'INTI total'),
      percent('mak_clean', 'MAK bersih'), percent('mak', 'MAK total'),
    ] },
  ],
  widgets: [
    progress('sus_progress', 'Progres pengolahan Susenas', 'susenas', 'progress'),
    progress('ser_progress', 'Progres INTI Seruti', 'seruti', 'inti'),
    bars('sus_region', 'Pengolahan Susenas per wilayah', 'susenas', 'progress'),
    bars('ser_region', 'Pengolahan Seruti per wilayah', 'seruti', 'inti'),
    table('sus_table', 'Rincian Susenas', 'susenas', ['target', 'pencacahan', 'olah_k', 'olah_kp', 'progress'],
      { target: { op: 'sum' }, pencacahan: { op: 'reportedValue' }, olah_k: { op: 'reportedValue' }, olah_kp: { op: 'reportedValue' }, progress: { op: 'reportedValue' } }),
    table('ser_table', 'Rincian Seruti', 'seruti', ['target', 'inti_clean', 'inti', 'mak_clean', 'mak'],
      { target: { op: 'sum' }, inti_clean: { op: 'reportedValue' }, inti: { op: 'reportedValue' }, mak_clean: { op: 'reportedValue' }, mak: { op: 'reportedValue' } }),
    { ...version, id: 'schedule', title: 'Jadwal dan status pengumpulan', type: 'schedule', width: 'full', description: 'Status pengiriman Backup dan Split per kabupaten/kota.' },
    { ...version, id: 'link_backup', title: 'Informasi pengiriman backup', type: 'link', width: 'half', url: 'https://www.bps.go.id/', description: 'Informasi kegiatan melalui portal BPS.' },
  ],
}
const assignmentDataset = 'assignment'
const prelistFields = [
  field('prelist_keluarga_dtsen', 'Keluarga DTSEN'), field('prelist_usaha', 'Usaha'),
  field('prelist_nonbku', 'Non-BKU'), field('prelist_dummy', 'Dummy'),
  field('prelist_keluarga_genlink', 'Keluarga Genlink'), field('prelist_usaha_genlink', 'Usaha Genlink'),
  field('prelist_pola_lainnya', 'Pola lainnya'),
]
const newAssignmentFields = [
  field('baru_keluarga', 'Keluarga'), field('baru_usaha', 'Usaha'), field('baru_usaha_kp', 'Usaha KP'),
  field('baru_nonbku', 'Non-BKU'), field('baru_nama_keluarga_text', 'Nama keluarga (teks)'),
  field('baru_nama_usaha_text', 'Nama usaha (teks)'), field('baru_kosong_fasilitas_text', 'Fasilitas kosong (teks)'),
]
const assignmentReport: Definition = {
  ...base, title: 'Progres Assignment Sub-SLS', theme: 'blue', period: '2026',
  description: 'Pantau status prelist, assignment baru, dan hasil validasi untuk Sub-SLS yang tercakup dalam CSV.',
  datasets: [{ id: assignmentDataset, label: 'Assignment Sub-SLS', grain: 'sub_sls', fields: [
    ...[
      field('no', 'No. sumber'),
      field('total_semua_assignment', 'Total assignment'),
      field('total_prelist', 'Total prelist'), field('prelist_open_draft', 'Prelist open / draft'), field('prelist_submit', 'Prelist submit'),
      ...prelistFields,
      field('total_assignment_baru', 'Total assignment baru'), field('baru_open_draft', 'Baru open / draft'), field('baru_submit', 'Baru submit'),
      ...newAssignmentFields, field('selisih_validasi', 'Selisih validasi CSV', [], 'number'),
    ].map(item => ({ ...item, nullable: false })),
    { ...field('total_submit', 'Total submit'), formula: 'prelist_submit + baru_submit' },
    { ...field('total_open_draft', 'Total open / draft'), formula: 'prelist_open_draft + baru_open_draft' },
    { ...field('perlu_diperiksa', 'Perlu diperiksa'), formula: 'min(1, ceil(abs(selisih_validasi) + abs(total_semua_assignment - total_prelist - total_assignment_baru) + abs(total_prelist - prelist_open_draft - prelist_submit) + abs(total_assignment_baru - baru_open_draft - baru_submit)))' },
  ] }],
  widgets: [
    { ...version, id: 'total_assignment', title: 'Total assignment', type: 'kpi', width: 'quarter', dataset: assignmentDataset, field: 'total_semua_assignment' },
    { ...progress('progres_submit', 'Submit keseluruhan', assignmentDataset, 'total_submit', 'total_semua_assignment'), width: 'quarter' },
    { ...progress('progres_prelist', 'Submit prelist', assignmentDataset, 'prelist_submit', 'total_prelist'), width: 'quarter' },
    { ...progress('progres_baru', 'Submit assignment baru', assignmentDataset, 'baru_submit', 'total_assignment_baru'), width: 'quarter' },
    { ...bars('submit_sub_sls', 'Capaian submit per Sub-SLS', assignmentDataset, 'total_submit', 'total_semua_assignment'), width: 'two-thirds' },
    { ...version, id: 'status_assignment', title: 'Status keseluruhan', type: 'donut', width: 'third', dataset: assignmentDataset, fields: ['total_submit', 'total_open_draft'] },
    table('ringkasan', 'Ringkasan', assignmentDataset, ['total_semua_assignment', 'total_submit', 'total_open_draft', 'total_prelist', 'total_assignment_baru']),
    table('prelist', 'Prelist', assignmentDataset, ['total_prelist', 'prelist_open_draft', 'prelist_submit', ...prelistFields.map(item => item.id)]),
    table('assignment_baru', 'Assignment baru', assignmentDataset, ['total_assignment_baru', 'baru_open_draft', 'baru_submit', ...newAssignmentFields.map(item => item.id)]),
    table('validasi', 'Validasi', assignmentDataset, ['no', 'selisih_validasi', 'perlu_diperiksa'], { no: { op: 'none' }, selisih_validasi: { op: 'none' }, perlu_diperiksa: { op: 'sum' } }),
  ],
}
const custom: Definition = {
  ...base, title: 'Dashboard baru', description: '', period: '2026', datasets: [{
    id: 'wilayah', label: 'Wilayah', grain: 'district', fields: [field('target', 'Target'), field('selesai', 'Selesai')],
  }],
  widgets: [progress('progress_main', 'Progres kegiatan', 'wilayah', 'selesai', 'target'),
    table('detail', 'Rincian wilayah', 'wilayah', ['target', 'selesai'])],
}
const records: Definition = {
  ...base, title: 'Matching usaha, keluarga, dan individu', theme: 'slate', period: '2026',
  description: 'Telusuri keterkaitan usaha, keluarga, dan anggota keluarga per Sub-SLS sesuai alokasi petugas.',
  // The schema needs one dataset; rows themselves live in the linked-records store.
  datasets: [{ id: 'rincian', label: 'Data rincian', grain: 'record', fields: [{ ...field('baris', 'Jumlah baris'), public: false }] }],
  widgets: [],
}
export const templates = {
  pes: { name: 'Progres lapangan PES', description: 'Pantau progres SLS serta penugasan Non-UB dan UB dari tiga ekspor data lapangan.', definition: pes },
  susenas: { name: 'Pengolahan Susenas–Seruti', description: 'Ringkas target dan capaian pengolahan dua kegiatan dari satu workbook atau dua berkas.', definition: susenas },
  assignment: { name: 'Assignment Sub-SLS', description: 'Pantau prelist, assignment baru, dan selisih validasi dari satu ekspor CSV dengan KODE_SUB_SLS.', definition: assignmentReport },
  custom: { name: 'Susun sendiri', description: 'Atur sumber, kolom, dan komponen untuk memantau kegiatan per wilayah atau per petugas.', definition: custom },
  records: { name: 'Data rincian berelasi', description: 'Unggah workbook berisi beberapa lembar yang saling terkait, lalu bagikan per Sub-SLS kepada petugas sesuai alokasi.', definition: records },
}
export const templateDefinition = (id: TemplateId) => structuredClone(templates[id].definition)
