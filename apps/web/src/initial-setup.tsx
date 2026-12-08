import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, CloudUpload, Eye, FileSpreadsheet, Files, ListChecks, LoaderCircle, Sparkles, Unplug, X } from 'lucide-react'
import { definitionSchema, observationGrains, observationLabels, type Dataset, type Definition, type Field, type ObservationGrain, type SnapshotData, type UploadMapping, type Widget } from '../../../packages/contracts/index'
import { initialColumnId, type InitialAnalysis, type InitialSource } from '../../../packages/contracts/csv-analysis'
import { api, type DashboardDetail } from './api'
import { Alert } from './common'
import { Select } from './select'

const types = [
  { value: 'count', label: 'Hitungan bulat' }, { value: 'number', label: 'Angka' },
  { value: 'percentage', label: 'Persen 0–100' }, { value: 'fraction', label: 'Persen 0–1' },
  { value: 'category', label: 'Kategori / teks' }, { value: 'datetime', label: 'Tanggal & jam' },
] as const
type ColumnType = typeof types[number]['value']
type Choice = { visible: boolean; used: boolean; type: ColumnType }
type ReviewSource = {
  identity?: number; pair?: { first?: number; second?: number }; grain?: ObservationGrain; label: string; progress: boolean;
  columns: Record<number, Choice>; repairs: Record<string, string>;
}
type Apply = (definition: Definition, mappings: Record<string, UploadMapping>, files: File[], expectedRevision: number) => Promise<void>
export type InitialSetupPreview = {
  definition: Definition; data: SnapshotData; expectedRevision: number; warning?: string; needsIdentity: boolean;
}
const numeric = (type: ColumnType) => type !== 'category' && type !== 'datetime'
const repairKey = (column: number, location: string) => JSON.stringify([column, location])
const maxSources = 8
const fileKey = (file: File) => JSON.stringify([file.name, file.size, file.lastModified])
const fileSize = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 })

function pairPartners(profile: InitialSource, first: number | undefined) {
  return (profile.identityPairs ?? []).flatMap(([a, b]) => a === first ? [b] : b === first ? [a] : [])
}

function selections(profile: InitialSource, file: File): ReviewSource {
  return {
    label: file.name.replace(/\.[^.]+$/, '').slice(0, 100).trim() || 'Sumber data',
    identity: profile.identity, grain: profile.grain, progress: Boolean(profile.progress), repairs: {},
    columns: Object.fromEntries(profile.columns.map((column, index) => [column.index, {
      visible: !column.private, used: index < 50, type: column.unit === 'percent' ? column.scale ?? 'percentage' : column.unit,
    }])),
  }
}

function prepareSetup(draft: Definition, analysis: InitialAnalysis, review: ReviewSource[], files: File[], preview = false) {
  const datasets: Dataset[] = []
  const widgets: Widget[] = []
  const mappings: Record<string, UploadMapping> = {}
  const data: SnapshotData = {}
  for (const [index, profile] of analysis.sources.entries()) {
    const choice = review[index]
    const identity = profile.columns.find(column => column.index === choice.identity)
    const first = profile.columns.find(column => column.index === choice.pair?.first)
    const second = profile.columns.find(column => column.index === choice.pair?.second)
    const pair = first && second && pairPartners(profile, first.index).includes(second.index) ? [first.header, second.header] as [string, string] : undefined
    if (!preview) {
      if (choice.pair && !pair) throw new Error(`Pilih dua kolom yang membentuk identitas unik untuk ${files[index].name}.`)
      if (!choice.pair && !identity?.primary) throw new Error(`Pilih kolom identitas untuk ${files[index].name}. Setiap baris harus punya nilai yang berbeda.`)
      if (!choice.grain) throw new Error(`Pilih apa yang diwakili satu baris pada ${files[index].name}.`)
      if (!choice.label.trim()) throw new Error(`Isi nama sumber untuk ${files[index].name}.`)
    }
    const id = index === 0 ? draft.datasets[0].id : `sumber_awal_${index + 1}`
    const selected = profile.columns.filter(column => column !== identity && choice.columns[column.index].used)
    if (preview && !selected.length) continue
    if (!selected.length || selected.length > 50) throw new Error(`Pilih 1–50 kolom data selain kunci untuk ${choice.label}.`)
    const fields = selected.map<Field>(column => {
      const option = choice.columns[column.index]
      const scale = option.type === 'fraction' || option.type === 'percentage' ? option.type : undefined
      const unit = option.type === 'fraction' || option.type === 'percentage' ? 'percent' : option.type
      return { id: initialColumnId(column.index), label: column.header.slice(0, 100), unit, scale, aliases: [], public: option.visible, nullable: true }
    })
    const grain = pair ? 'record' : choice.grain ?? 'record'
    datasets.push({ id, label: choice.label.trim(), grain, fields })
    if (preview) {
      data[id] = analysis.preview?.[index] ?? { rows: [] }
    } else {
      const cells = selected.flatMap(column => numeric(choice.columns[column.index].type) || choice.columns[column.index].type === 'datetime'
        ? column.issues.cells.flatMap(({ location }) => {
          const value = choice.repairs[repairKey(column.index, location)]
          return value === undefined ? [] : [{ location, value, column: column.header }]
        }) : [])
      if (cells.length > 60) throw new Error(`Terlalu banyak koreksi di ${choice.label}. Perbaiki sebagian nilai pada berkas sumber.`)
      mappings[id] = { region: identity?.header, identityColumns: pair, sheet: profile.sheet, headerRow: profile.headerRow, jsonPath: profile.jsonPath,
        columns: Object.fromEntries(selected.map(column => [initialColumnId(column.index), column.header])),
        ...(cells.length && { repair: { fileHash: profile.fileHash, cells } }),
      }
    }
    const visible = fields.filter(field => field.public)
    const actual = visible.find(field => field.id === initialColumnId(profile.progress?.actual ?? -1))
    const target = visible.find(field => field.id === initialColumnId(profile.progress?.target ?? -1))
    const progress = choice.progress && actual && (profile.progress?.target === undefined ? actual.unit === 'percent'
      : target && ['count', 'number'].includes(actual.unit) && actual.unit === target.unit) ? { field: actual.id, target: target?.id } : undefined
    if (progress && actual) widgets.push({ id: `kartu_awal_${index + 1}`, version: 1, type: 'progress', title: target ? actual.label : `Rata-rata ${actual.label}`,
      dataset: id, width: 'third', ...progress, ...(!target && { aggregation: 'mean' }) })
    for (let at = 0; at < visible.length && at < 32; at += 16) {
      widgets.push({ id: `tabel_awal_${index + 1}_${at / 16 + 1}`, version: 1, type: 'table', title: `${choice.label.trim()}${at ? ' (lanjutan)' : ''}`,
        dataset: id, width: 'full', fields: visible.slice(at, at + 16).map(field => field.id),
        ...(grain === 'person' && progress && { progressGroup: progress }) })
    }
  }
  if (JSON.stringify(mappings).length > 20_000) throw new Error('Pemetaan terlalu panjang. Kurangi koreksi di web dan perbaiki sisanya pada berkas sumber.')
  const definition = definitionSchema.safeParse({ ...draft, datasets: preview && !datasets.length ? draft.datasets : datasets, widgets })
  if (!definition.success) throw new Error(definition.error.issues[0].message)
  return { definition: definition.data, mappings, data }
}

export function InitialSetup({ detail, locked, apply, accept, primary, onPreview }: {
  detail: DashboardDetail; locked: boolean; apply: Apply; accept: string; primary: boolean; onPreview: (preview: InitialSetupPreview) => void;
}) {
  const [files, setFiles] = useState<File[]>([])
  const [useAi, setUseAi] = useState(false)
  const [analysis, setAnalysis] = useState<InitialAnalysis>()
  const [review, setReview] = useState<ReviewSource[]>([])
  const [phase, setPhase] = useState<'inspect' | 'save'>()
  const [message, setMessage] = useState('')
  const [fileError, setFileError] = useState('')
  const [applied, setApplied] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const picker = useRef<HTMLInputElement>(null)
  const mounted = useRef(false)
  const pickerHint = useId()
  const geminiHint = useId()
  const disabled = Boolean(phase) || locked
  const keyMissing = analysis?.sources.some(profile => !profile.identityPairs?.length && !profile.columns.some(column => column.primary))
  const pairIncomplete = review.some(source => source.pair && source.pair.second === undefined)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function showPreview(result: InitialAnalysis, defaults: ReviewSource[]) {
    const { definition, data } = prepareSetup(detail.draft, result, defaults, files, true)
    onPreview({ definition, data, expectedRevision: result.expectedRevision, warning: result.warning,
      needsIdentity: result.sources.some(profile => profile.identity === undefined) })
  }

  function replaceFiles(next: File[]) {
    setFiles(next); setAnalysis(undefined); setMessage(''); setFileError(''); setApplied(false)
  }

  function addFiles(incoming: File[]) {
    if (disabled || !incoming.length) return
    const extensions = accept.split(',')
    const unsupported = incoming.find(file => !extensions.some(extension => file.name.toLowerCase().endsWith(extension)))
    if (unsupported) { setFileError(`Format ${unsupported.name} belum didukung.`); return }
    const selected = new Map(files.map(file => [fileKey(file), file]))
    for (const file of incoming) selected.set(fileKey(file), file)
    if (selected.size > maxSources) { setFileError(`Pilih maksimal ${maxSources} berkas sumber.`); return }
    if (selected.size > files.length) replaceFiles([...selected.values()])
    else setFileError('')
  }

  async function inspect() {
    if (!files.length || disabled) return
    setAnalysis(undefined); setMessage(''); setApplied(false); setPhase('inspect')
    try {
      const form = new FormData()
      form.append('useAi', String(useAi))
      files.forEach(file => form.append('files', file))
      const result = await api<InitialAnalysis>(`/admin/dashboards/${detail.id}/initial-analysis`, 'POST', form)
      const defaults = result.sources.map((profile, index) => selections(profile, files[index]))
      setAnalysis(result)
      setReview(defaults)
      if (useAi && mounted.current) showPreview(result, defaults)
    } catch (failure) { setMessage((failure as Error).message) }
    finally { setPhase(undefined) }
  }

  function update(index: number, edit: (source: ReviewSource) => ReviewSource) {
    setReview(current => current.map((source, at) => at === index ? edit(source) : source))
  }

  async function acceptSetup() {
    if (!analysis || disabled || keyMissing || pairIncomplete) return
    setMessage('')
    if (analysis.expectedRevision !== detail.draftRevision) { setMessage('Draf berubah sejak pemeriksaan. Periksa berkas kembali.'); return }
    try {
      const { definition, mappings } = prepareSetup(detail.draft, analysis, review, files)
      setPhase('save')
      await apply(definition, mappings, files, analysis.expectedRevision)
      setApplied(true)
    } catch (failure) { setMessage((failure as Error).message) }
    finally { setPhase(undefined) }
  }

  return <details className="initial-setup" open={primary || undefined}>
    <summary className="initial-summary">
      <span className="initial-summary-icon"><Files size={18} aria-hidden="true" /></span>
      <span className="initial-summary-title">Siapkan beberapa berkas sekaligus</span>
      <ChevronDown className="initial-chevron" size={17} aria-hidden="true" />
    </summary>
    <div className="initial-content form-stack">
      <div className="initial-drop-zone" data-dragging={dragging || undefined}
        onDragEnter={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          dragDepth.current++
          if (!disabled) setDragging(true)
        }}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (!dragDepth.current) setDragging(false)
        }}
        onDrop={event => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          dragDepth.current = 0
          setDragging(false)
          addFiles(Array.from(event.dataTransfer.files))
        }}>
        <span className="initial-upload-icon"><CloudUpload size={23} aria-hidden="true" /></span>
        <span className="initial-drop-copy">
          <strong>Tarik berkas ke sini</strong>
          <small id={pickerHint}>CSV, TSV, Excel, atau JSON · Maks. {maxSources} berkas</small>
        </span>
        <label className="button primary input-picker">
          {files.length ? 'Tambah berkas' : 'Pilih satu atau beberapa berkas'}
          <input ref={picker} type="file" multiple accept={accept} disabled={disabled} aria-label="Pilih berkas awal"
            aria-describedby={pickerHint} onChange={event => {
              addFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }} />
        </label>
      </div>
      <div aria-live="polite" className={files.length ? 'initial-selection-count' : 'sr-only'}>
        {files.length ? `${files.length} berkas dipilih` : 'Belum ada berkas dipilih'}
      </div>
      {!!files.length && <ul className="initial-file-list">
        {files.map(file => <li key={fileKey(file)}>
          <FileSpreadsheet size={17} aria-hidden="true" />
          <span className="initial-file-name">{file.name}</span>
          <span className="initial-file-size">{fileSize.format(file.size / 1024)} KB</span>
          <button className="icon-button initial-remove" type="button" disabled={disabled}
            aria-label={`Hapus ${file.name}`} onClick={() => {
              replaceFiles(files.filter(selected => fileKey(selected) !== fileKey(file)))
              picker.current?.focus()
            }}>
            <X size={16} aria-hidden="true" />
          </button>
        </li>)}
      </ul>}
      {fileError && <Alert>{fileError}</Alert>}
      <div className="initial-action-row">
        <label className="initial-ai check">
          <span className="initial-ai-icon">{detail.aiAvailable ? <Sparkles size={17} aria-hidden="true" /> : <Unplug size={17} aria-hidden="true" />}</span>
          <span className="initial-ai-copy">
            <strong id={`${geminiHint}-label`}>Gunakan Gemini</strong>
            <small id={geminiHint}>{!detail.aiAvailable ? 'Gemini belum tersedia' : 'Opsional · Saran kunci, relasi, dan indikator'}</small>
          </span>
          <input className="sr-only" type="checkbox" role="switch" checked={useAi} disabled={disabled || !detail.aiAvailable}
            aria-labelledby={`${geminiHint}-label`} aria-describedby={geminiHint}
            onChange={event => setUseAi(event.target.checked)} />
          <span className="initial-switch" aria-hidden="true" />
        </label>
        <button type="button" className="button primary initial-inspect" disabled={!files.length || disabled || applied} onClick={() => void inspect()}>
          {phase === 'inspect' ? <LoaderCircle className="initial-spinner" size={16} aria-hidden="true" /> : <ListChecks size={16} aria-hidden="true" />}
          {phase === 'inspect' ? 'Memeriksa struktur…' : 'Periksa struktur'}
        </button>
      </div>
      {useAi && phase !== 'inspect' && <p className="muted-text">Gemini menerima profil struktur dan jumlah kecocokan. Isi baris diperiksa di server Pansus.</p>}
      <div role="status" className={phase === 'inspect' && useAi ? 'initial-analysis-status' : 'sr-only'}>
        {phase === 'inspect' && (useAi ? <><Sparkles size={18} aria-hidden="true" /><span><strong>Gemini sedang menganalisis berkas…</strong><small>Pratinjau dashboard akan terbuka setelah pemeriksaan selesai.</small></span></> : 'Pansus sedang memeriksa struktur berkas.')}
      </div>
      {message && <Alert>{message}</Alert>}
      {analysis && <>
        <div className="initial-review-heading" role="status">
          <span><Check size={15} aria-hidden="true" /> Hasil pemeriksaan</span>
          <small>{analysis.method === 'gemini' ? 'Dibantu Gemini' : 'Diperiksa oleh Pansus'}</small>
        </div>
        {analysis.warning && <Alert tone="info">{analysis.warning}</Alert>}
        {applied && <Alert tone="success">Struktur tersimpan. Lanjutkan dengan Periksa unggahan.</Alert>}
        {!applied && analysis.preview && <div className="actions">
          <button type="button" className="button" disabled={disabled || analysis.expectedRevision !== detail.draftRevision}
            onClick={() => showPreview(analysis, analysis.sources.map((profile, index) => selections(profile, files[index])))}>
            <Eye size={16} aria-hidden="true" /> Lihat pratinjau usulan
          </button>
        </div>}
        {!applied && analysis.sources.map((profile, index) => {
          const choice = review[index]
          const singles = profile.columns.filter(column => column.primary)
          const pairs = profile.identityPairs ?? []
          const candidates = new Set(pairs.flat())
          const partners = new Set(pairPartners(profile, choice.pair?.first))
          const noKey = !singles.length && !pairs.length
          return <details className="initial-source" key={index} open={index === 0 ? true : undefined}>
            <summary className="initial-summary">
              <FileSpreadsheet size={17} aria-hidden="true" />
              <span className="initial-summary-title">{files[index].name}</span>
              <small>{profile.rows} observasi</small>
              <ChevronDown className="initial-chevron" size={15} aria-hidden="true" />
            </summary>
            <fieldset className="form-stack bare-fieldset" disabled={disabled}>
              <div className="form-columns">
                <label>Nama sumber<input value={review[index].label} maxLength={100} onChange={event => update(index, source => ({ ...source, label: event.target.value }))} /></label>
                <label>Satu baris mewakili<Select disabled={Boolean(choice.pair)} value={choice.grain ?? ''} options={[
                  { value: '', label: 'Pilih tingkat data' }, ...observationGrains.map(grain => ({ value: grain, label: observationLabels[grain] })),
                ]} onChange={value => update(index, source => ({ ...source, grain: (value || undefined) as ObservationGrain | undefined }))} /></label>
              </div>
              <label>Kunci utama<Select disabled={noKey} value={choice.pair ? 'pair' : choice.identity?.toString() ?? ''} options={[
                { value: '', label: noKey ? 'Belum ada kunci yang cocok' : 'Pilih kunci utama' },
                ...singles.map(column => ({ value: String(column.index), label: column.header })),
                ...(pairs.length ? [{ value: 'pair', label: 'Gabungan dua kolom' }] : []),
              ]} onChange={value => update(index, source => {
                if (value === 'pair') return { ...source, identity: undefined, pair: {}, grain: 'record' }
                const identity = singles.find(column => String(column.index) === value)
                return { ...source, pair: undefined, identity: identity?.index, grain: identity ? identity.grain ?? 'record' : source.grain }
              })} /></label>
              {noKey ? <Alert>Belum ditemukan satu kolom atau pasangan dua kolom yang terisi dan unik di setiap baris. Periksa nilai kosong atau kombinasi yang berulang, lalu unggah kembali berkas.</Alert> :
                <p className="muted-text">{pairs.length ? 'Untuk data seperti wilayah dan status, pilih Gabungan dua kolom.' : 'Pilih kolom yang terisi dan nilainya berbeda di setiap baris.'}</p>}
              {choice.pair && <>
                <div className="form-columns">
                  <label>Kolom kunci pertama<Select value={choice.pair.first?.toString() ?? ''} options={[
                    { value: '', label: 'Pilih kolom pertama' }, ...profile.columns.filter(column => candidates.has(column.index)).map(column => ({ value: String(column.index), label: column.header })),
                  ]} onChange={value => update(index, source => ({ ...source, pair: { first: value ? Number(value) : undefined } }))} /></label>
                  <label>Kolom kunci kedua<Select disabled={choice.pair.first === undefined} value={choice.pair.second?.toString() ?? ''} options={[
                    { value: '', label: 'Pilih kolom kedua' }, ...profile.columns.filter(column => partners.has(column.index)).map(column => ({ value: String(column.index), label: column.header })),
                  ]} onChange={value => update(index, source => ({ ...source, pair: { ...source.pair, second: value ? Number(value) : undefined } }))} /></label>
                </div>
                <p className="muted-text" role="status">{choice.pair.second === undefined ? 'Pilihan kolom kedua hanya memuat pasangan yang unik di seluruh berkas.' : 'Gabungan kedua kolom terisi dan unik di seluruh berkas.'}</p>
              </>}
              <div className="initial-column-table table-scroll" tabIndex={0} role="region" aria-label={`Kolom ${review[index].label}`}>
                <table><thead><tr><th scope="col">Kolom</th><th scope="col">Pakai</th><th scope="col">Tipe dan urutan</th><th scope="col">Tampil</th></tr></thead>
                  <tbody>{profile.columns.map(column => {
                    const source = review[index]
                    const current = source.columns[column.index]
                    const isIdentity = column.index === source.identity
                    const inPair = column.index === source.pair?.first || column.index === source.pair?.second
                    const edit = (choice: Partial<Choice>) => update(index, state => ({ ...state, columns: { ...state.columns, [column.index]: { ...current, ...choice } } }))
                    return <tr key={column.index}>
                      <th scope="row">{column.header}{isIdentity && <small>Kunci utama</small>}{inPair && <small>Bagian kunci gabungan</small>}
                        {!isIdentity && column.private && <small>Privat secara default</small>}
                        {analysis.relations.some(relation => relation.from.source === index && relation.from.column === column.index) && <small>Kandidat kunci asing</small>}
                        {!isIdentity && current.used && current.type !== 'category' && column.issues.count > 0 && <details className="initial-issues">
                          <summary>{column.issues.count} nilai perlu diperiksa</summary>
                          {column.issues.cells.map(({ location, value }) => <label key={location} className="repair-cell">{location}<small>Isi berkas · {value}</small>
                            <input placeholder="Isi nilai koreksi" maxLength={250} value={source.repairs[repairKey(column.index, location)] ?? ''} onChange={event => {
                              const corrected = event.target.value
                              update(index, state => ({ ...state, repairs: { ...state.repairs, [repairKey(column.index, location)]: corrected } }))
                            }} /></label>)}
                        </details>}
                      </th>
                      <td><input type="checkbox" aria-label={`Gunakan ${column.header}`} checked={isIdentity || current.used} disabled={isIdentity} onChange={event => edit({ used: event.target.checked })} /></td>
                      <td>{isIdentity ? 'Identitas baris' : <><Select ariaLabel={`Tipe ${column.header}`} value={current.type} options={[...types]} onChange={value => edit({ type: value as ColumnType })} />
                        <small>{numeric(current.type) ? 'Numerik' : current.type === 'datetime' ? 'Kronologis' : 'Alfabet'}</small></>}</td>
                      <td>{isIdentity ? 'Label baris' : <input type="checkbox" aria-label={`Tampilkan ${column.header} kepada pembaca`} checked={current.visible}
                        disabled={!current.used} onChange={event => edit({ visible: event.target.checked })} />}</td>
                    </tr>
                  })}</tbody></table>
              </div>
              {profile.progress && <label className="check"><input type="checkbox" checked={review[index].progress} onChange={event => update(index, source => ({ ...source, progress: event.target.checked }))} />
                Siapkan kartu progres · {profile.columns.find(column => column.index === profile.progress?.actual)?.header}
                {profile.progress.target !== undefined && ` ÷ ${profile.columns.find(column => column.index === profile.progress?.target)?.header}`}
              </label>}
            </fieldset>
          </details>
        })}
        {!!analysis.relations.length && <details className="initial-relationship">
          <summary className="initial-summary">
            <span className="initial-summary-title">Kandidat relasi ({analysis.relations.length})</span>
            <ChevronDown className="initial-chevron" size={15} aria-hidden="true" />
          </summary>
          <div className="initial-relation-content">
            <ul className="initial-relations">{analysis.relations.map((relation, index) => <li key={index}>
              <b>{review[relation.from.source].label} · {analysis.sources[relation.from.source].columns.find(column => column.index === relation.from.column)?.header}</b>
              {' → '}{review[relation.to.source].label} · {analysis.sources[relation.to.source].columns.find(column => column.index === relation.to.column)?.header}
              {relation.preferred && ' · Disarankan Gemini'} · {relation.matched}/{relation.total} nilai unik cocok
            </li>)}</ul>
            <p className="muted-text">Gunakan Atur sumber → Hubungkan kolom untuk menerapkan relasi yang dipilih.</p>
          </div>
        </details>}
        {!applied && keyMissing && <p className="muted-text">Perbaiki kolom identitas pada sumber yang ditandai sebelum menyimpan struktur.</p>}
        {!applied && <button type="button" className="button primary" disabled={disabled || keyMissing || pairIncomplete} onClick={() => void acceptSetup()}>
          {phase === 'save' ? 'Menyimpan struktur…' : 'Simpan struktur dan pilih berkas ini'}
        </button>}
      </>}
    </div>
  </details>
}
