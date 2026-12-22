import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Eye, Info, Plus, Settings2, Sparkles, Wifi } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import type { Dataset, Definition, UploadMapping, Widget } from '../../../packages/contracts/index'
import { analysisFormat, type AiClarification, type CsvAnalysisStage, type GeminiStatus } from '../../../packages/contracts/csv-analysis'
import { formatDateTime } from '../../../packages/contracts/datetime'
import { widgetLabels } from '../../../packages/widgets/index'
import { ApiError, api, conditionDate, currentWib, fmt, pct, requestCsvAnalysis, type CsvSuggestion, type DashboardDetail, type ImportJob } from './api'
import { Alert } from './common'
import { Select } from './select'
import { SourceWorkbench } from './source-workbench'
import { InitialSetup, type InitialSetupPreview } from './initial-setup'
import { PasswordInput } from './password-input'

const tabularFormats = '.csv,.tsv,.xlsx,.xls,.json,.pdf'
const csvUnits = { count: 'Hitungan', number: 'Angka', percent: 'Persen', category: 'Kategori', datetime: 'Tanggal & jam' }
const geminiLabels: Record<GeminiStatus, string> = { unconfigured: 'Belum dikonfigurasi', configured: 'Belum dicek', ready: 'Terhubung', unavailable: 'Koneksi bermasalah' }
const analysisStages: Record<CsvAnalysisStage, { percent: number; message: string }> = {
  reading: { percent: 20, message: 'Membaca struktur berkas…' },
  mapping: { percent: 45, message: 'Menunggu usulan pemetaan dari Gemini…' },
  validating: { percent: 85, message: 'Memeriksa usulan dengan data sumber…' },
}
type CsvProgress = { label: string; percent: number; message: string }

function ImportErrors({ errors }: { errors: ImportJob['errors'] }) {
  const groups = new Map<string, ImportJob['errors']>()
  for (const issue of errors) {
    const source = issue.location?.split(/, baris |\[\d+\]/u, 1)[0] || 'Unggahan'
    const issues = groups.get(source) ?? []
    issues.push(issue)
    groups.set(source, issues)
  }
  return <div className="form-stack" role="alert" aria-label="Kesalahan pemeriksaan">
    {[...groups].map(([source, issues]) => <section className="notice" key={source}>
      <div><h3>{source}</h3><ul>{issues.map((item, index) => {
        const position = item.location?.slice(source.length).replace(/^,\s*/u, '')
        return <li key={index}>{position && <b>{position} · </b>}{item.message}</li>
      })}</ul></div>
    </section>)}
  </div>
}

function CsvAnalysisDialog({ progress, open, onClose }: { progress: CsvProgress; open: boolean; onClose: () => void }) {
  const element = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const stage = useId()
  useEffect(() => {
    const dialog = element.current
    if (open && !dialog?.open) dialog?.showModal()
    if (!open && dialog?.open) dialog.close()
  }, [open])

  return <dialog ref={element} className="csv-progress-dialog" aria-labelledby={heading} onClose={onClose}>
    <h2 id={heading}>{progress.label}</h2>
    <div className="csv-progress-status">
      <p id={stage} role="status">{progress.message}</p>
      <strong aria-hidden="true">{progress.percent}%</strong>
    </div>
    <progress value={progress.percent} max={100} aria-label="Progres analisis berkas" aria-describedby={stage} />
    <div className="actions">
      <button type="button" className={progress.percent === 100 ? 'button primary' : 'button'} onClick={() => element.current?.close()}>
        {progress.percent === 100 ? 'Lihat usulan' : 'Sembunyikan'}
      </button>
    </div>
  </dialog>
}

export function UploadPanel({ setup, dataLabel, detail, onUpdate, draftPending, onInitialPreview }: {
  setup: boolean; dataLabel: string; detail: DashboardDetail; onUpdate: () => void; draftPending: boolean;
  onInitialPreview: (preview: InitialSetupPreview) => void;
}) {
  const [query, setQuery] = useSearchParams()
  const [date, setDate] = useState(() => currentWib()[0])
  const [time, setTime] = useState(() => currentWib()[1])
  const [workbook, setWorkbook] = useState(detail.uploadProfile ? detail.uploadProfile === 'workbook' : detail.template === 'susenas')
  const [auto, setAuto] = useState(detail.uploadProfile ? detail.uploadProfile === 'auto' : detail.template === 'pes')
  const [batch, setBatch] = useState<File[]>([])
  const [files, setFiles] = useState<Record<string, File | undefined>>({})
  const [inputRevision, setInputRevision] = useState(0)
  const [mappings, setMappings] = useState(detail.mappings)
  const grains = useRef(new Map(detail.draft.datasets.map(dataset => [dataset.id, dataset.grain])))
  const [selectedJob, setJob] = useState<ImportJob>()
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)
  const [analysis, setAnalysis] = useState<CsvProgress>()
  const [aiStatus, setAiStatus] = useState<GeminiStatus>()
  const [checkingAi, setCheckingAi] = useState(false)
  const [showAnalysis, setShowAnalysis] = useState(false)
  const reviewRef = useRef<HTMLElement>(null)
  const [aiError, setAiError] = useState('')
  const [suggestion, setSuggestion] = useState<{ slot: string; result: CsvSuggestion }>()
  const [clarification, setClarification] = useState<{
    slot: string; data: AiClarification; sheet: string; grain: 'district' | 'person'; identity: string; userFocus: string;
  }>()
  const [clarifying, setClarifying] = useState(false)
  const [applied, setApplied] = useState<{ slot: string; designed: boolean }>()
  const [convertingPdf, setConvertingPdf] = useState<string>()
  const [slotWarnings, setSlotWarnings] = useState<Record<string, { message: string; suggestedSlotId?: string; suggestedLabel?: string }>>({})
  const [slotSummaries, setSlotSummaries] = useState<Record<string, { total: number; rows: number }>>({})
  const [convertedDownloads, setConvertedDownloads] = useState<Record<string, { url: string; filename: string; rows: number; sheets: string[] }>>({})
  const [addingSource, setAddingSource] = useState(false)
  const [useDefaultSource, setUseDefaultSource] = useState(false)
  const uploadFormId = useId()
  const [sourceError, setSourceError] = useState('')
  const [idempotency] = useState(() => crypto.randomUUID())
  const closed = detail.activityStatus === 'closed'
  const custom = detail.template === 'custom'
  const assignment = detail.template === 'assignment'
  const physical = detail.draft.datasets.filter(dataset => !dataset.join)
  const slots = workbook ? [{ id: 'workbook', label: 'Workbook Susenas–Seruti', fields: [] }] : [
    ...physical, ...(detail.template === 'pes' ? [{ id: 'sls_detail', label: 'Rincian SSLS (opsional)', fields: [] }] : []),
  ]
  const [needsRecheck, setNeedsRecheck] = useState(false)
  const comparison = useRef(0)
  const jobId = query.get('job')
  const job = selectedJob?.id === jobId && selectedJob.dashboardId === detail.id ? selectedJob : undefined
  const staleRevision = job?.status === 'ready' && (job.draftRevision !== detail.draftRevision || job.activityRevision !== detail.activityRevision)
  const processing = job?.status === 'uploaded' || job?.status === 'validating'
  const suggesting = Boolean(analysis && analysis.percent < 100)
  const aiSlots = auto || workbook ? [] : slots.flatMap(slot => {
    const format = slot.id === 'sls_detail' || mappings[slot.id]?.identityColumns ? undefined : analysisFormat(files[slot.id]?.name ?? '')
    return format ? [{ ...slot, format }] : []
  })
  const health = detail.aiAvailable ? aiStatus ?? (detail.aiHealth === 'unconfigured' ? undefined : detail.aiHealth) ?? 'configured' : 'unconfigured'
  const aiEnabled = detail.aiAvailable && health !== 'unconfigured'
  const analysisHint = !aiEnabled ? 'Gemini belum tersedia di server ini. Pemetaan manual tetap bisa digunakan.' :
    auto || workbook ? 'Untuk menganalisis CSV atau Excel dengan Gemini, pilih satu berkas per dataset.' :
    aiSlots.length ? 'Gemini menyarankan pemetaan dan komponen dari berkas contoh.' :
    'Pilih berkas contoh CSV atau Excel untuk dianalisis.'
  const profile = workbook ? 'workbook' : auto ? 'auto' : 'separate'
  const defaultProfile = detail.template === 'susenas' ? 'workbook' : detail.template === 'pes' ? 'auto' : 'separate'
  const savedProfile = detail.uploadProfile ?? defaultProfile
  const profilePending = profile !== savedProfile || JSON.stringify(mappings) !== JSON.stringify(detail.mappings)
  const savedInputs = detail.savedInputs
  const sameCondition = Boolean(savedInputs && savedInputs.date === date && savedInputs.time === time)
  const matchingInputs = custom ? savedInputs : (sameCondition ? savedInputs : undefined)
  const updatedFiles = slots.some(slot => files[slot.id])
  const missingFiles = slots.some(slot => slot.id !== 'sls_detail' && !files[slot.id] && !matchingInputs?.files[slot.id])
  const usesSaved = slots.some(slot => !files[slot.id] && matchingInputs?.files[slot.id])
  const canReapply = Boolean(sameCondition && savedInputs?.schemaChanged && !missingFiles)
  const checkingFiles = processing && (!assignment || !error)
  const selectionReady = assignment ? batch.length >= 1 && batch.length <= 2
    : auto ? batch.length === 3 : !missingFiles && (updatedFiles || canReapply)
  const tableSources = auto ? [
    ...batch.map((file, index) => ({ id: `auto_${index + 1}`, label: `Ekspor PES ${index + 1}`, file })),
    ...(files.sls_detail ? [{ id: 'sls_detail', label: 'Rincian SSLS', file: files.sls_detail }] : []),
  ] : slots.flatMap(slot => {
    const dataset = physical.find(item => item.id === slot.id)
    const file = files[slot.id]
    return file || dataset && detail.preview?.data[slot.id] ? [{ id: slot.id, label: slot.label, file, dataset }] : []
  })

  useEffect(() => {
    const nextGrains = new Map(detail.draft.datasets.map(dataset => [dataset.id, dataset.grain]))
    const changed = [...grains.current].filter(([id, grain]) => nextGrains.get(id) !== grain).map(([id]) => id)
    grains.current = nextGrains
    if (!changed.length) return
    setMappings(current => {
      const next = { ...current }
      for (const id of changed) {
        if (detail.mappings[id]) next[id] = detail.mappings[id]
        else delete next[id]
      }
      return next
    })
  }, [detail.draft.datasets, detail.mappings])

  useEffect(() => {
    if (setup || !jobId || selectedJob?.id === jobId) return
    let current = true
    api<ImportJob>(`/admin/imports/${jobId}/preview`).then(value => {
      if (!current) return
      if (value.dashboardId !== detail.id) { setError('Unggahan ini berasal dari dashboard lain.'); return }
      setJob(value)
      setDate(value.date)
      setTime(value.time)
    }, failure => { if (current) setError(failure.message) })
    return () => { current = false }
  }, [jobId, detail.id, setup])
  useEffect(() => {
    if (!jobId || !processing) return
    let current = true
    const timer = window.setTimeout(() => api<ImportJob>(`/admin/imports/${jobId}/preview`).then(value => {
      if (!current) return
      setJob(value)
      if (value.status !== 'uploaded' && value.status !== 'validating') onUpdate()
    }, failure => { if (current) setError(failure.message) }), 850)
    return () => { current = false; window.clearTimeout(timer) }
  }, [job, jobId, processing])

  function invalidateCheck() {
    comparison.current++
    if (!jobId) return
    setNeedsRecheck(job?.status !== 'published')
    setJob(undefined)
    setQuery({ tab: setup ? 'sources' : 'data' }, { replace: true })
    setError('')
    setSuccess('')
  }

  async function addSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = String(new FormData(event.currentTarget).get('sourceName') ?? '').trim()
    if (!name || draftPending || detail.draft.datasets.length >= 16) return
    const source: Dataset = {
      id: `sumber_${crypto.randomUUID().slice(0, 8)}`,
      label: name,
      grain: 'district',
      fields: [{ id: 'nilai', label: 'Nilai', unit: 'count', public: false, nullable: true, aliases: [] }],
    }
    setBusy(true); setSourceError('')
    try {
      await api(`/admin/dashboards/${detail.id}/draft`, 'PATCH', {
        expectedRevision: detail.draftRevision,
        definition: { ...detail.draft, datasets: [...detail.draft.datasets, source] },
      })
      setAddingSource(false)
      setSuggestion(undefined)
      onUpdate()
    } catch (failure) { setSourceError((failure as Error).message) }
    finally { setBusy(false) }
  }

  async function saveFromTable(definition: Definition, nextMappings?: Record<string, UploadMapping>) {
    setBusy(true)
    try {
      await api(`/admin/dashboards/${detail.id}/draft`, 'PATCH', { definition, expectedRevision: detail.draftRevision, mappings: nextMappings })
      invalidateCheck()
      if (nextMappings) setMappings(current => ({ ...current, ...nextMappings }))
      setSuggestion(undefined)
      onUpdate()
    } finally { setBusy(false) }
  }

  async function applyInitialSetup(definition: Definition, nextMappings: Record<string, UploadMapping>, selected: File[], expectedRevision: number) {
    setBusy(true)
    try {
      await api(`/admin/dashboards/${detail.id}/draft`, 'PATCH', { definition, expectedRevision, mappings: nextMappings })
      invalidateCheck()
      setFiles(Object.fromEntries(definition.datasets.filter(source => !source.join).map((source, index) => [source.id, selected[index]])))
      setMappings(nextMappings)
      setInputRevision(current => current + 1)
      onUpdate()
    } finally { setBusy(false) }
  }

  async function saveProfile() {
    setBusy(true); setSourceError('')
    try {
      const sourceIds = new Set([...physical.map(item => item.id), ...slots.map(item => item.id)])
      await api(`/admin/dashboards/${detail.id}/draft`, 'PATCH', {
        definition: detail.draft, expectedRevision: detail.draftRevision, uploadProfile: profile,
        mappings: Object.fromEntries(Object.entries(mappings).filter(([slot]) => sourceIds.has(slot))),
      })
      invalidateCheck()
      onUpdate()
    } catch (failure) { setSourceError((failure as Error).message) }
    finally { setBusy(false) }
  }

  function setMapping(slot: string, key: keyof Omit<UploadMapping, 'columns' | 'identityColumns' | 'repair'>, value: string) {
    invalidateCheck()
    const parsed = value.trim() ? key === 'headerRow' || key === 'stopRow' ? Number(value) : value : undefined
    setMappings(current => ({ ...current, [slot]: { ...current[slot], [key]: parsed } }))
  }
  function setColumn(slot: string, key: string, value: string) {
    invalidateCheck()
    setMappings(current => {
      const columns = { ...current[slot]?.columns }
      if (value.trim()) columns[key] = value
      else delete columns[key]
      return { ...current, [slot]: { ...current[slot], columns } }
    })
  }

  async function checkAi() {
    setCheckingAi(true)
    try {
      const { status } = await api<{ status: GeminiStatus }>(`/admin/dashboards/${detail.id}/ai-status`, 'POST')
      setAiStatus(status)
      if ((status !== 'unconfigured') !== detail.aiAvailable) onUpdate()
    }
    catch { setAiStatus('unavailable') }
    finally { setCheckingAi(false) }
  }

  async function clarifySlot(slot: string, sheetOverride?: string) {
    const file = files[slot]
    if (!file || clarifying || suggesting) return
    setClarifying(true); setAiError('')
    const body = new FormData()
    body.append('file', file)
    body.append('slot', slot)
    const sheet = sheetOverride ?? mappings[slot]?.sheet
    if (sheet) body.append('sheet', sheet)
    if (mappings[slot]?.headerRow) body.append('headerRow', String(mappings[slot].headerRow))
    if (mappings[slot]?.stopRow) body.append('stopRow', String(mappings[slot].stopRow))
    if (mappings[slot]?.region) body.append('identity', mappings[slot].region)
    try {
      const data = await api<AiClarification>(`/admin/dashboards/${detail.id}/ai-clarify`, 'POST', body)
      setClarification({
        slot, data,
        sheet: data.selectedSheet ?? data.sheets[0] ?? '',
        grain: data.recommendedGrain,
        identity: data.recommendedIdentity,
        userFocus: '',
      })
    } catch (failure) {
      setAiError((failure as Error).message)
    } finally {
      setClarifying(false)
    }
  }

  async function analyzeFile(slot: string, overrides?: { sheet?: string; grain?: 'district' | 'person'; identity?: string; userFocus?: string }) {
    const file = files[slot]
    if (!file || suggesting || !aiEnabled) return
    const source = aiSlots.find(item => item.id === slot)
    if (!source) return
    const label = `Analisis ${source.format} ${source.label}`
    setAnalysis({ label, percent: 0, message: 'Mengirim berkas untuk dianalisis…' })
    setShowAnalysis(true); setAiError(''); setSuggestion(undefined); setApplied(undefined)
    const body = new FormData()
    body.append('file', file)
    body.append('slot', slot)
    const sheet = overrides?.sheet ?? mappings[slot]?.sheet
    const identity = overrides?.identity ?? mappings[slot]?.region
    if (source.format === 'Excel' && sheet) body.append('sheet', sheet)
    if (mappings[slot]?.headerRow) body.append('headerRow', String(mappings[slot].headerRow))
    if (mappings[slot]?.stopRow) body.append('stopRow', String(mappings[slot].stopRow))
    if (identity) body.append('identity', identity)
    if (overrides?.grain) body.append('grain', overrides.grain)
    if (overrides?.userFocus?.trim()) body.append('userFocus', overrides.userFocus.trim())
    try {
      const result = await requestCsvAnalysis(detail.id, body, stage => {
        const progress = analysisStages[stage]
        setAnalysis(current => ({ label, percent: Math.max(current?.percent ?? 0, progress.percent), message: progress.message }))
      })
      setSuggestion({ slot, result })
      setClarification(undefined)
      setAiStatus('ready')
      setAnalysis({ label, percent: 100, message: 'Analisis selesai. Usulan siap ditinjau.' })
    } catch (failure) {
      const error = failure as Error
      if (error instanceof ApiError && error.code === 'AI_DISABLED') setAiStatus('unconfigured')
      else if (error.name === 'TimeoutError' || error instanceof ApiError && error.status >= 500) setAiStatus('unavailable')
      setAiError(error.name === 'TimeoutError' ? 'Analisis berkas terlalu lama. Coba lagi.' : error.message)
      setShowAnalysis(false)
      setAnalysis(undefined)
      requestAnimationFrame(() => reviewRef.current?.focus())
    }
  }

  async function applySuggestion() {
    if (!suggestion) return
    const { slot, result } = suggestion
    setBusy(true); setAiError(''); setApplied(undefined)
    try {
      if (result.definition) {
        await api(`/admin/dashboards/${detail.id}/draft`, 'PATCH', {
          definition: result.definition, expectedRevision: result.expectedRevision, mappings: { [slot]: result.mapping },
        })
        onUpdate()
      } else if (result.expectedRevision !== detail.draftRevision) {
        throw new Error('Draf sudah berubah. Minta saran ulang untuk konfigurasi terbaru.')
      }
      invalidateCheck()
      setMappings(current => ({ ...current, [slot]: result.mapping }))
      setApplied({ slot, designed: Boolean(result.definition) })
      setSuggestion(undefined)
    } catch (failure) { setAiError((failure as Error).message) }
    finally { setBusy(false) }
  }
  const slotBaselines = (() => {
    const map: Record<string, { refTotal: number; refMaxRow: number; rowCount: number }> = {}
    const previewData = detail.preview?.data
    if (!previewData) return map
    for (const ds of physical) {
      const rows = previewData[ds.id]?.rows
      if (!rows?.length) continue
      const pubNum = ds.fields.filter(f => f.public && f.enabled !== false && (f.unit === 'count' || f.unit === 'number'))
      const totalField = pubNum.find(f => /\btotal\b|\btarget\b|\bassignment\b/i.test(f.label))
      const rawStatusFields = pubNum.filter(f => !f.formula && !/\btotal\b|\btarget\b|\bdiolah\b|\bpersen\b|\bgap\b/i.test(f.label))
      let refTotal = 0
      let refMaxRow = 0
      for (const r of rows) {
        let rowVal = totalField ? (Number(r.values[totalField.id]) || 0) : 0
        if (rowVal <= 0) {
          rowVal = rawStatusFields.reduce((s, f) => s + (Number(r.values[f.id]) || 0), 0)
        }
        refTotal += rowVal
        if (rowVal > refMaxRow) refMaxRow = rowVal
      }
      if (refTotal > 0) map[ds.id] = { refTotal, refMaxRow, rowCount: rows.length }
    }
    return map
  })()

  async function fingerprintFile(file: File) {
    try {
      const XLSX = await import('xlsx')
      const buf = await file.arrayBuffer()
      const wb = XLSX.read(buf, { sheetRows: 500 })
      const sheet = wb.Sheets[wb.SheetNames[0]]
      const rows = sheet ? XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 }) : []
      const headerIdx = rows.findIndex(r => Array.isArray(r) && r.filter(c => c != null && String(c).trim() !== '').length >= 2)
      const hdrRow = headerIdx >= 0 && Array.isArray(rows[headerIdx]) ? rows[headerIdx].map(v => String(v ?? '').trim().toLowerCase()) : []
      const dataRows = headerIdx >= 0 ? rows.slice(headerIdx + 1) : rows.slice(1)
      const text = rows.slice(0, 10).map(r => (Array.isArray(r) ? r.join(' ') : '')).join(' ').toLowerCase()
      const totalColIdx = hdrRow.findIndex(h => /\btotal\b|\btarget\b|\bassignment\b/i.test(h) && !/presentase|persentase|persen|%/i.test(h))
      const masukIdx = hdrRow.findIndex(h => /data\s*rekon\s*masuk/i.test(h) && !/presentase|persentase|persen|%/i.test(h))
      const belumIdx = hdrRow.findIndex(h => /data\s*rekon\s*belum\s*masuk/i.test(h) && !/presentase|persentase|persen|%/i.test(h))
      const skipCols = new Set<number>([0])
      hdrRow.forEach((h, i) => {
        if (/wilayah|kode|idsls|sls|nama|operator|prov|kab|kec|des|presentase|persentase|persen|%|rata|avg/i.test(h)) skipCols.add(i)
      })
      let fileTotal = 0
      let fileMaxRow = 0
      let rowCount = 0
      for (const r of dataRows) {
        if (!Array.isArray(r) || r.every(c => c == null || String(c).trim() === '')) continue
        const firstStr = String(r[0] ?? '').trim().toLowerCase()
        if (/^(total|jumlah|sumatera barat|provinsi)/i.test(firstStr)) continue
        rowCount++
        let rowSum = 0
        if (totalColIdx >= 0) {
          rowSum = Number(r[totalColIdx]) || 0
        } else if (masukIdx >= 0 && belumIdx >= 0) {
          rowSum = (Number(r[masukIdx]) || 0) + (Number(r[belumIdx]) || 0)
        } else {
          for (let i = 0; i < r.length; i++) {
            if (skipCols.has(i)) continue
            const num = Number(r[i])
            if (Number.isFinite(num) && num > 0) rowSum += num
          }
        }
        fileTotal += rowSum
        if (rowSum > fileMaxRow) fileMaxRow = rowSum
      }
      return { file, nameLower: file.name.toLowerCase(), text, fileTotal, fileMaxRow, rowCount }
    } catch {
      return { file, nameLower: file.name.toLowerCase(), text: '', fileTotal: 0, fileMaxRow: 0, rowCount: 0 }
    }
  }

  function detectFileEntity(nameLower: string, text: string): 'usaha' | 'individu' | 'keluarga' | null {
    if (text.includes('usaha baru berdiri') || /\b(usaha|rlu)\b/i.test(nameLower)) return 'usaha'
    if (text.includes('anggota keluarga baru') || /anggota[\s_-]*keluarga/i.test(nameLower) || /\b(individu|rli|rlak)\b/i.test(nameLower)) return 'individu'
    if (text.includes('keluarga baru terbentuk') || /\b(keluarga|rlk)\b/i.test(nameLower)) return 'keluarga'
    return null
  }

  function detectSlotEntity(label: string): 'usaha' | 'individu' | 'keluarga' | null {
    const l = label.toLowerCase()
    if (l.includes('usaha') || l.includes('rlu')) return 'usaha'
    if (l.includes('individu') || l.includes('anggota keluarga') || l.includes('rli') || l.includes('rlak')) return 'individu'
    if (l.includes('keluarga') || l.includes('rlk')) return 'keluarga'
    return null
  }

  function validateFileAgainstSlot(slotId: string, fp: Awaited<ReturnType<typeof fingerprintFile>>) {
    if (fp.fileTotal > 0 || fp.rowCount > 0) {
      setSlotSummaries(cur => ({ ...cur, [slotId]: { total: fp.fileTotal, rows: fp.rowCount } }))
    }
    const slotObj = slots.find(s => s.id === slotId)
    const slotLabel = slotObj?.label ?? slotId
    const slotIsStatus = slotLabel.toLowerCase().includes('status')
    const fileEntity = detectFileEntity(fp.nameLower, fp.text)
    const slotEntity = detectSlotEntity(slotLabel)

    // Jika nama/isi file sudah eksplisit cocok dengan entitas slot (mis. Progres Usaha -> Status Usaha), anggap valid
    if (fileEntity && slotEntity && fileEntity === slotEntity) {
      setSlotWarnings(cur => { const next = { ...cur }; delete next[slotId]; return next })
      return
    }
    // Jika nama/isi file eksplisit bertentangan dengan entitas slot (mis. Progres Keluarga masuk Status Usaha)
    if (fileEntity && slotEntity && fileEntity !== slotEntity) {
      const targetSlot = slots.find(s => s.id !== slotId && s.label.toLowerCase().includes('status') === slotIsStatus && detectSlotEntity(s.label) === fileEntity)
      setSlotWarnings(cur => ({
        ...cur,
        [slotId]: {
          message: `Berkas "${fp.file.name}" teridentifikasi sebagai ${fileEntity.toUpperCase()}, tidak cocok dengan "${slotLabel}".`,
          suggestedSlotId: targetSlot?.id,
          suggestedLabel: targetSlot?.label,
        },
      }))
      return
    }

    const base = slotBaselines[slotId]
    if (!base || fp.fileTotal <= 0 || base.refTotal <= 0) {
      setSlotWarnings(cur => { const next = { ...cur }; delete next[slotId]; return next })
      return
    }
    const curDiff = Math.abs(fp.fileTotal - base.refTotal) / Math.max(fp.fileTotal, base.refTotal, 1)
    if (curDiff <= 0.25) {
      setSlotWarnings(cur => { const next = { ...cur }; delete next[slotId]; return next })
      return
    }
    let best: { id: string; label: string; diff: number; refTotal: number } | null = null
    for (const s of slots) {
      if (s.id === slotId || s.label.toLowerCase().includes('status') !== slotIsStatus) continue
      const sb = slotBaselines[s.id]
      if (!sb || sb.refTotal <= 0) continue
      const d = Math.abs(fp.fileTotal - sb.refTotal) / Math.max(fp.fileTotal, sb.refTotal, 1)
      if (!best || d < best.diff) best = { id: s.id, label: s.label, diff: d, refTotal: sb.refTotal }
    }
    if (best && best.diff <= 0.20 && best.diff < curDiff) {
      setSlotWarnings(cur => ({
        ...cur,
        [slotId]: {
          message: `Total berkas (${fmt.format(fp.fileTotal)}) lebih mendekati "${best!.label}" (${fmt.format(best!.refTotal)}) daripada "${slotLabel}" (${fmt.format(base.refTotal)}). Kemungkinan berkas tertukar.`,
          suggestedSlotId: best!.id,
          suggestedLabel: best!.label,
        },
      }))
    } else if (curDiff > 0.35) {
      setSlotWarnings(cur => ({
        ...cur,
        [slotId]: {
          message: `Total berkas (${fmt.format(fp.fileTotal)}) berbeda cukup jauh dari data sebelumnya untuk "${slotLabel}" (${fmt.format(base.refTotal)}). Pastikan berkas sudah benar.`,
        },
      }))
    } else {
      setSlotWarnings(cur => { const next = { ...cur }; delete next[slotId]; return next })
    }
  }

  async function handleSlotFile(slotId: string, picked: File | undefined) {
    invalidateCheck()
    if (suggestion?.slot === slotId) setSuggestion(undefined)
    setApplied(undefined); setAiError(''); setError('')
    if (!picked) {
      setFiles(current => ({ ...current, [slotId]: undefined }))
      setSlotWarnings(cur => { const next = { ...cur }; delete next[slotId]; return next })
      setSlotSummaries(cur => { const next = { ...cur }; delete next[slotId]; return next })
      return
    }
    if (!/\.pdf$/i.test(picked.name)) {
      setFiles(current => ({ ...current, [slotId]: picked }))
      if (!setup) {
        const fp = await fingerprintFile(picked)
        validateFileAgainstSlot(slotId, fp)
      }
      return
    }
    setConvertingPdf(slotId)
    try {
      const body = new FormData()
      body.append('file', picked)
      const res = await api<{ filename: string; rows: number; columns: string[]; sheets: string[]; base64: string }>('/admin/convert-pdf', 'POST', body)
      const binary = Uint8Array.from(atob(res.base64), ch => ch.charCodeAt(0))
      const excelFile = new File([binary], res.filename, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      const url = URL.createObjectURL(excelFile)
      setFiles(current => ({ ...current, [slotId]: excelFile }))
      setConvertedDownloads(current => {
        if (current[slotId]) URL.revokeObjectURL(current[slotId].url)
        return { ...current, [slotId]: { url, filename: res.filename, rows: res.rows, sheets: res.sheets } }
      })
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setConvertingPdf(undefined)
    }
  }
  async function previewUpload(selectedBatch = batch) {
    const check = comparison.current
    setBusy(true); setError(''); setSuccess('')
    const body = new FormData()
    body.append('date', date); body.append('time', time); body.append('mappings', JSON.stringify(auto ? {} : mappings))
    if (usesSaved && matchingInputs) body.append('reuseSnapshot', matchingInputs.snapshotId)
    if (assignment || auto) selectedBatch.forEach((file, index) => body.append(`${assignment ? 'assignment_auto' : 'auto'}_${index + 1}`, file))
    for (const slot of slots) {
      const file = files[slot.id]
      if (file && (!auto || slot.id === 'sls_detail')) body.append(slot.id, file)
    }
    try {
      const result = await api<ImportJob>(`/admin/dashboards/${detail.id}/imports`, 'POST', body)
      if (comparison.current !== check) return
      setNeedsRecheck(false)
      setJob(result)
      setQuery({ tab: 'data', job: result.id }, { replace: true })
      onUpdate()
    } catch (failure) { setError((failure as Error).message) }
    finally { setBusy(false) }
  }
  async function commit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!job || staleRevision || busy || draftPending || (job.date !== date || job.time !== time)) return
    setBusy(true); setError(''); setSuccess('')
    const fields = new FormData(event.currentTarget)
    try {
      const { proof } = await api<{ proof: string }>('/auth/confirm', 'POST', { jobId: job.id, password: fields.get('password') })
      const result = await api<{ snapshotId: string; releaseId: string | null }>(`/admin/imports/${job.id}/commit`, 'POST', { proof, hash: job.hash, idempotencyKey: idempotency, reason: fields.get('reason') || undefined })
      setJob({ ...job, status: 'published' })
      setSuccess(job.assignmentDetailRows && !job.files.assignment ? 'Rincian assignment (UB) tersimpan.' :
        job.assignmentDetailRows && result.releaseId ? 'Ringkasan Sub-SLS dan rincian assignment (UB) sudah diterapkan.' :
        !result.releaseId ? 'Data tersimpan pada draf. Tinjau sebagai pembaca, lalu terbitkan.' :
        result.releaseId === detail.activeRelease ? 'Data tersimpan. Tinjau hasilnya di pratinjau Studio.' :
          'Pembaruan tersimpan. Periksa kondisi data pada tautan pembaca.')
      setFiles({})
      setBatch([])
      setInputRevision(current => current + 1)
      onUpdate()
    } catch (failure) { setError((failure as Error).message) }
    finally { setBusy(false) }
  }
  const suggestedWidgets = suggestion?.result.definition?.widgets.filter(widget => widget.dataset === suggestion.slot) ?? []
  const widgetSummary = Object.entries(suggestedWidgets.reduce<Record<string, number>>((counts, widget: Widget) => {
    const label = widget.type === 'table' && suggestion?.result.grain === 'person' ? 'Tabel petugas' : widgetLabels[widget.type]
    counts[label] = (counts[label] ?? 0) + 1
    return counts
  }, {}))
  const requiredFiles = auto ? 3 : slots.filter(slot => slot.id !== 'sls_detail').length
  const readyFiles = auto ? Math.min(batch.length, 3) : slots.filter(slot => slot.id !== 'sls_detail' && (files[slot.id] || matchingInputs?.files[slot.id])).length
  const hasSuggestion = suggesting || aiError || suggestion || applied
  const initialUpload = dataLabel === 'Unggah data awal'
  const canAnalyzeInitial = initialUpload && custom && detail.canManage && !closed
  const starterSource = physical[0]
  const placeholder = canAnalyzeInitial && detail.draft.datasets.length === 1 &&
    starterSource?.id === 'wilayah' && starterSource.label === 'Wilayah' && starterSource.grain === 'district' &&
    starterSource.fields.length === 2 && starterSource.fields.every(field => ['target', 'selesai'].includes(field.id) && field.unit === 'count') &&
    !detail.mappings.wilayah
  const waitingForFiles = !setup && placeholder && !updatedFiles && !jobId
  const showUploadForm = !waitingForFiles || useDefaultSource
  return <div className="studio-grid import-layout">
    <section className="panel studio-panel">
      <div className="panel-heading import-heading">
        <div><h2>{setup ? 'Atur sumber data' : dataLabel}</h2></div>
        {!setup && showUploadForm && <span className="pill">{assignment ? '1–2 berkas' : requiredFiles + ' berkas wajib'}</span>}
      </div>
      {closed && <Alert tone="info">Kegiatan selesai. Hubungi pengelola untuk membuka kembali.</Alert>}
      {!setup && canAnalyzeInitial &&
        <InitialSetup detail={detail} locked={busy || processing || draftPending} accept={tabularFormats} apply={applyInitialSetup}
          primary={waitingForFiles && !useDefaultSource} onPreview={onInitialPreview} />}
      {waitingForFiles && <button type="button" className="button subtle default-source-option" aria-controls={uploadFormId}
        aria-expanded={useDefaultSource} onClick={() => setUseDefaultSource(current => !current)}>
        {useDefaultSource ? 'Sembunyikan format Wilayah bawaan' : 'Pakai format Wilayah bawaan'}
      </button>}
      {setup && custom && <section className="upload-sources form-stack" aria-label="Sumber data">
        <div className="editor-fields-heading">
          <h3>{requiredFiles} sumber data</h3>
          {detail.canManage && <button type="button" className="button primary" aria-expanded={addingSource} disabled={closed || busy || suggesting || processing || draftPending || detail.draft.datasets.length >= 16} onClick={() => { setAddingSource(!addingSource); setSourceError('') }}><Plus size={16} /> Tambah sumber data</button>}
        </div>
        {placeholder && <div className="actions"><Link className="button primary" to="?tab=data">
          Pilih beberapa berkas untuk unggah awal <ArrowRight size={16} aria-hidden="true" />
        </Link></div>}
        {detail.canManage && detail.draft.datasets.length >= 16 && <p className="muted-text">Batas 16 sumber dan tabel hasil per dashboard tercapai.</p>}
        {addingSource && <form className="form-stack" onSubmit={addSource}>
          <label>Nama sumber baru<input name="sourceName" type="text" required maxLength={100} placeholder="Misalnya Progres pencacahan" autoFocus /></label>
          <button className="button primary" disabled={closed || busy || suggesting || processing || draftPending}>Simpan sumber</button>
        </form>}
      </section>}
      {setup && sourceError && <Alert>{sourceError}</Alert>}
      <form id={uploadFormId} hidden={!showUploadForm} className="form-stack upload-form" onSubmit={event => { event.preventDefault(); if (!setup) void previewUpload() }}>
        <fieldset key={inputRevision} disabled={closed || busy || suggesting || (assignment && processing && !error)} className="form-stack bare-fieldset">
          {!setup && <div className="import-dates form-stack">
            <div className="form-columns"><label>Tanggal kondisi<input type="date" required value={date} onChange={event => { setDate(event.target.value); invalidateCheck() }} /></label><label>Jam kondisi (WIB)<input type="time" required value={time} onChange={event => { setTime(event.target.value); invalidateCheck() }} /></label></div>
            {assignment && detail.preview && <button type="button" className="button subtle" onClick={() => { setDate(detail.preview!.condition.date); setTime(detail.preview!.condition.time); invalidateCheck() }}>Pakai kondisi ringkasan terakhir · {conditionDate(detail.preview.condition.date)} · {detail.preview.condition.time} WIB</button>}
            {!assignment && savedInputs && !sameCondition && <button type="button" className="button subtle" onClick={() => { invalidateCheck(); setDate(savedInputs.date); setTime(savedInputs.time) }}>Pakai kondisi terakhir · {conditionDate(savedInputs.date)} · {savedInputs.time} WIB</button>}
            {!assignment && matchingInputs && <p className="muted-text">{sameCondition ? 'Berkas tersimpan bisa dipakai kembali pada kondisi ini.' : 'Cukup unggah berkas yang berubah (misalnya progres harian); sumber tetap lainnya otomatis memakai berkas tersimpan terakhir.'}</p>}
          </div>}
          {!setup && !assignment && !auto && !workbook && slots.length > 1 &&
            <div className="actions">
              <label className="button input-picker">
                Pilih beberapa berkas (otomatis cocokkan)
                <input type="file" aria-label="Pilih beberapa berkas sekaligus untuk dicocokkan otomatis" multiple accept={tabularFormats} onChange={async event => {
                  invalidateCheck()
                  const selected = Array.from(event.target.files ?? [])
                  event.target.value = ''
                  if (!selected.length) return
                  if (selected.length > slots.length) { setError(`Pilih maksimal ${slots.length} berkas sesuai jumlah sumber.`); return }

                  // Read full sheet fingerprint (headers + total & max row magnitude) from each file
                  const fingerprints = await Promise.all(selected.map(file => fingerprintFile(file)))

                  const scoreSlot = (fp: (typeof fingerprints)[number], slot: (typeof slots)[number]) => {
                    let score = 0
                    const labelLower = slot.label.toLowerCase()
                    const ds = physical.find(d => d.id === slot.id)
                    const fieldTokens = ds ? ds.fields.flatMap(f => [f.label, ...f.aliases]).map(t => t.toLowerCase()).filter(Boolean) : []
                    for (const tok of fieldTokens) {
                      if (fp.text.includes(tok)) score += 10
                    }

                    const isStatusSlot = labelLower.includes('status')
                    const isStatusFile = fp.text.includes('submitted by pencacah') && !fp.text.includes('data rekon')
                    if (isStatusSlot && isStatusFile) score += 80
                    if (!isStatusSlot && fp.text.includes('data rekon masuk')) score += 80
                    if (isStatusSlot !== isStatusFile) score -= 120

                    // Prioritas 1: Pencocokan eksplisit entitas (Usaha / Anggota Keluarga=Individu / Keluarga) dari nama file & kolom khas
                    const fileEntity = detectFileEntity(fp.nameLower, fp.text)
                    const slotEntity = detectSlotEntity(slot.label)
                    if (fileEntity && slotEntity) {
                      score += fileEntity === slotEntity ? 220 : -220
                    } else {
                      // Prioritas 2 (jika nama file generik & kolom sama): kedekatan total & angka tertinggi baris terhadap snapshot terakhir
                      const base = slotBaselines[slot.id]
                      if (base && fp.fileTotal > 0 && base.refTotal > 0) {
                        const totalDiff = Math.abs(fp.fileTotal - base.refTotal) / Math.max(fp.fileTotal, base.refTotal, 1)
                        const maxDiff = base.refMaxRow > 0 && fp.fileMaxRow > 0
                          ? Math.abs(fp.fileMaxRow - base.refMaxRow) / Math.max(fp.fileMaxRow, base.refMaxRow, 1)
                          : totalDiff
                        const closeness = (totalDiff * 0.65) + (maxDiff * 0.35)
                        if (closeness <= 0.05) score += 130
                        else if (closeness <= 0.15) score += 90
                        else if (closeness <= 0.30) score += 35
                        else if (closeness >= 0.45) score -= 75
                      }
                    }
                    return score
                  }

                  // Greedy best-match assignment
                  const pairs: { fpIdx: number; slotId: string; score: number }[] = []
                  fingerprints.forEach((fp, fpIdx) => {
                    for (const slot of slots) pairs.push({ fpIdx, slotId: slot.id, score: scoreSlot(fp, slot) })
                  })
                  pairs.sort((a, b) => b.score - a.score)
                  const usedFiles = new Set<number>()
                  const usedSlots = new Set<string>()
                  const matched: Record<string, File> = {}
                  const matchedFps: Record<string, (typeof fingerprints)[number]> = {}
                  for (const p of pairs) {
                    if (usedFiles.has(p.fpIdx) || usedSlots.has(p.slotId)) continue
                    usedFiles.add(p.fpIdx)
                    usedSlots.add(p.slotId)
                    matched[p.slotId] = fingerprints[p.fpIdx].file
                    matchedFps[p.slotId] = fingerprints[p.fpIdx]
                  }
                  setFiles(current => ({ ...current, ...matched }))
                  for (const [sid, fp] of Object.entries(matchedFps)) validateFileAgainstSlot(sid, fp)
                  setError('')
                  setSuccess(`${Object.keys(matched).length} berkas dikenali otomatis berdasarkan kolom & kesesuaian total nilai.`)
                }} />
              </label>
              <span className="muted-text">Pilih semua berkas sekaligus (urutan bebas); sistem mencocokkan otomatis berdasarkan isi kolom.</span>
            </div>}
            {setup && detail.template === 'susenas' && <label>Profil sumber<Select value={workbook ? 'workbook' : 'separate'} options={[{ value: 'workbook', label: 'Satu workbook Susenas dan Seruti' }, { value: 'separate', label: 'Berkas terpisah per dataset' }]} onChange={value => { invalidateCheck(); setWorkbook(value === 'workbook'); setSuggestion(undefined) }} /></label>}
            {setup && detail.template === 'pes' && <label>Cara memilih berkas<Select value={auto ? 'auto' : 'manual'} options={[{ value: 'auto', label: 'Deteksi otomatis' }, { value: 'manual', label: `Pilih per dataset${detail.aiAvailable ? ' (manual atau Gemini)' : ''}` }]} onChange={value => { invalidateCheck(); setAuto(value === 'auto'); setSuggestion(undefined) }} /></label>}
          {assignment && setup ? <div className="table-scroll input-table" role="region" aria-label="Sumber bawaan Assignment" tabIndex={0}>
            <table><thead><tr><th scope="col">Sumber bawaan</th><th scope="col">Penggunaan</th></tr></thead>
              <tbody><tr><th scope="row">Ringkasan Sub-SLS</th><td>Progres pada dashboard</td></tr>
                <tr><th scope="row">Rincian assignment (UB)</th><td>Rincian untuk admin dan developer</td></tr></tbody>
            </table>
          </div> : <div className="table-scroll input-table" role="region" aria-label={setup ? 'Sumber dan berkas contoh' : 'Berkas yang dibutuhkan'} tabIndex={0}>
            <table>
              <thead><tr><th scope="col">Sumber</th><th scope="col">Berkas</th><th scope="col">Pilih</th></tr></thead>
              <tbody>
                {assignment && <tr><th scope="row">Ringkasan Sub-SLS atau rincian UB<small>Pilih satu atau keduanya. Jenis berkas dikenali otomatis.</small></th>
                  <td><div id="assignment-upload-selection" className="upload-file-names" aria-live="polite">{batch.length} dari 2 berkas dipilih
                    {batch.map((file, index) => <small key={index}>{file.name}</small>)}
                    {batch.length > 2 && <small>Pilih maksimal 2 berkas.</small>}</div></td>
                  <td><label className="button primary input-picker">Pilih berkas<input type="file" multiple accept={tabularFormats} aria-label="Berkas ringkasan dan rincian UB" aria-describedby="assignment-upload-selection" onChange={event => {
                    const selected = Array.from(event.target.files ?? [])
                    invalidateCheck(); setBatch(selected)
                    if (selected.length > 0 && selected.length <= 2 && date && time && !draftPending) void previewUpload(selected)
                  }} /></label></td>
                </tr>}
                {auto && <tr><th scope="row">Ekspor progres PES<small>3 berkas · SLS, Non-UB, UB</small></th>
                  <td><div id="batch-selection" className="upload-file-names" aria-live="polite">{batch.length}/3 dipilih{batch.map((file, index) => <small key={index}>{file.name}</small>)}</div></td>
                  <td><label className="button primary input-picker">Pilih berkas<input aria-label="Tiga ekspor progres PES" aria-describedby="batch-selection" type="file" multiple accept={tabularFormats} onChange={event => { invalidateCheck(); setBatch(Array.from(event.target.files ?? [])) }} /></label></td>
                </tr>}
                {!assignment && !auto && slots.length > 1 && <tr>
                  <th scope="row">Satu workbook Excel untuk semua sumber<small>Pilih 1 berkas .xlsx jika semua sumber berada pada sheet berbeda dalam berkas yang sama.</small></th>
                  <td className="upload-file-name">Otomatis mengisi {slots.length} sumber sekaligus</td>
                  <td><label className="button subtle input-picker">Pilih 1 berkas<input aria-label="Pilih satu berkas Excel untuk semua sumber" type="file" accept=".xlsx,.xls" onChange={event => {
                    const picked = event.target.files?.[0]
                    if (!picked) return
                    invalidateCheck()
                    setFiles(current => ({ ...current, ...Object.fromEntries(slots.map(slot => [slot.id, picked])) }))
                    event.target.value = ''
                  }} /></label></td>
                </tr>}
                {!assignment && slots.filter(slot => !auto || slot.id === 'sls_detail').map(slot => {
                  const savedFile = matchingInputs?.files[slot.id]
                  const converted = convertedDownloads[slot.id]
                  return <tr key={slot.id}>
                    <th scope="row">{slot.id === 'sls_detail' ? 'Rincian SSLS' : slot.label}{slot.id === 'sls_detail' && <small>Opsional</small>}</th>
                    <td className="upload-file-name">
                      {convertingPdf === slot.id ? 'Mengonversi PDF ke Excel…' : files[slot.id]?.name || savedFile || 'Belum dipilih'}
                      {!files[slot.id] && savedFile && <small>Tersimpan</small>}
                      {files[slot.id] && slotSummaries[slot.id] && slotSummaries[slot.id].total > 0 && (
                        <small>Total: {fmt.format(slotSummaries[slot.id].total)} · {fmt.format(slotSummaries[slot.id].rows)} baris</small>
                      )}
                      {converted && <small>PDF → Excel ({converted.rows} baris · {converted.sheets.join(', ')}) · <a href={converted.url} download={converted.filename}>Unduh .xlsx</a></small>}
                      {slotWarnings[slot.id] && <div className="slot-mismatch-warning" role="alert">
                        <span>⚠️ {slotWarnings[slot.id].message}</span>
                        {slotWarnings[slot.id].suggestedSlotId && files[slot.id] && (
                          <button type="button" className="text-button" onClick={() => {
                            const targetId = slotWarnings[slot.id].suggestedSlotId!
                            const currentFile = files[slot.id]
                            const otherFile = files[targetId]
                            setFiles(cur => ({ ...cur, [targetId]: currentFile, [slot.id]: otherFile }))
                            setSlotWarnings(cur => {
                              const next = { ...cur }
                              delete next[slot.id]
                              delete next[targetId]
                              return next
                            })
                          }}>Pindahkan ke {slotWarnings[slot.id].suggestedLabel}</button>
                        )}
                      </div>}
                    </td>
                    <td><label className="button primary input-picker">{files[slot.id] || savedFile ? 'Ganti berkas' : 'Pilih berkas'}<input aria-label={slot.label} type="file" accept={workbook ? '.xlsx,.xls' : tabularFormats} required={!setup && slot.id !== 'sls_detail' && !files[slot.id] && !savedFile} onChange={event => {
                      void handleSlotFile(slot.id, event.target.files?.[0])
                    }} /></label></td>
                  </tr>
                })}
              </tbody>
            </table>
          </div>}
          {setup && !assignment && tableSources.length > 0 && <a href="#tabel-sumber" className="button subtle source-jump">Lihat tabel sumber</a>}

          {setup && !assignment && <section className="upload-step form-stack csv-assist" aria-label="Bantuan Gemini">
            <div className="ai-panel-heading">
              <h3>Bantuan Gemini</h3>
              <div className="ai-connection">
                <span className="ai-health" data-status={health} role="status">{suggesting ? 'Sedang menganalisis' : checkingAi ? 'Memeriksa koneksi…' : geminiLabels[health]}</span>
                <button className="icon-button" type="button" aria-label="Cek koneksi Gemini" title="Cek koneksi Gemini" onClick={() => void checkAi()} disabled={checkingAi}><Wifi size={18} aria-hidden="true" /></button>
              </div>
            </div>
            <p>{analysisHint}</p>
            {!auto && !workbook && (aiSlots.length ? <div className="actions">
              {aiSlots.map(slot => <button className="button" type="button" key={`clarify-${slot.id}`} onClick={() => void clarifySlot(slot.id)} disabled={clarifying || suggesting || processing || draftPending}>{clarifying ? 'Memeriksa struktur…' : `Konfirmasi AI (Tahap 1) · ${slot.label}`}</button>)}
              {aiSlots.map(slot => <button className="button primary" type="button" key={slot.id} onClick={() => void analyzeFile(slot.id)} disabled={!aiEnabled || processing || draftPending}><Sparkles size={15} aria-hidden="true" /> Analisis {slot.format} {slot.label}</button>)}
            </div> : null)}
            {clarification && <div className="form-stack component-editor-panel" role="region" aria-label="Konfirmasi AI Tahap 1">
              <div className="component-editor-header">
                <div><h3>Konfirmasi Implementasi (AI Tahap 1)</h3><p className="muted-text">{clarification.data.summary}</p></div>
                <button type="button" className="button subtle compact-btn" onClick={() => setClarification(undefined)}>Tutup</button>
              </div>
              {clarification.data.questions.map(q => <p key={q} className="muted-text">• {q}</p>)}
              {clarification.data.sheets.length > 1 && <label>Lembar Excel (Sheet)<Select value={clarification.sheet} options={clarification.data.sheets.map(name => ({ value: name, label: name }))} onChange={value => {
                setMapping(clarification.slot, 'sheet', value)
                void clarifySlot(clarification.slot, value)
              }} /></label>}
              {clarification.data.identityOptions.length > 0 && <label>Tingkat data & kolom kunci<Select value={`${clarification.grain}:${clarification.identity}`} options={clarification.data.identityOptions.map(opt => ({ value: `${opt.grain}:${opt.header}`, label: opt.label }))} onChange={value => {
                const sep = value.indexOf(':')
                const grain = value.slice(0, sep) as 'district' | 'person'
                const identity = value.slice(sep + 1)
                setClarification(current => current && { ...current, grain, identity })
              }} /></label>}
              {clarification.data.codeColumns.length > 0 && <p className="muted-text"><b>Kolom kode (disimpan sebagai teks/string):</b> {clarification.data.codeColumns.join(', ')}</p>}
              {clarification.data.metricColumns.length > 0 && <p className="muted-text"><b>Metrik utama (untuk kartu & grafik):</b> {clarification.data.metricColumns.join(', ')}</p>}
              <label>Fokus dashboard / instruksi tambahan (opsional)<input value={clarification.userFocus} maxLength={300} placeholder="Contoh: Tampilkan Jumlah SLS dikerjakan, progres direview/target, dan tabel per petugas" onChange={event => setClarification(current => current && { ...current, userFocus: event.target.value })} /></label>
              <div className="actions">
                <button type="button" className="button primary" disabled={!aiEnabled || suggesting || processing || draftPending} onClick={() => void analyzeFile(clarification.slot, {
                  sheet: clarification.sheet || undefined,
                  grain: clarification.grain,
                  identity: clarification.identity || undefined,
                  userFocus: clarification.userFocus || undefined,
                })}><Sparkles size={15} aria-hidden="true" /> Susun Dashboard (AI Tahap 2)</button>
              </div>
            </div>}
            {!auto && <details className="mapping"><summary><Settings2 size={16} aria-hidden="true" /> Pemetaan berkas</summary><p>Opsional: tentukan lembar, baris judul, atau kolom identitas secara manual jika ingin menyesuaikan.</p>
              {slots.map(slot => <details className="mapping-slot" key={slot.id}><summary>{slot.label}</summary>
                <div className="form-stack mapping-fields">
                  <fieldset className="form-stack mapping-group"><legend>Pengaturan berkas</legend>
                    <label>Nama lembar<input value={mappings[slot.id]?.sheet ?? ''} onChange={event => setMapping(slot.id, 'sheet', event.target.value)} placeholder="Otomatis" /></label>
                    <label>Baris judul<input type="number" min="1" value={mappings[slot.id]?.headerRow ?? ''} onChange={event => setMapping(slot.id, 'headerRow', event.target.value)} placeholder="Otomatis" /></label>
                    <label>Baris terakhir<input type="number" min="2" value={mappings[slot.id]?.stopRow ?? ''} onChange={event => setMapping(slot.id, 'stopRow', event.target.value)} placeholder="Otomatis" /></label>
                    {!workbook && slot.id !== 'sls_detail' && <label>Jalur daftar JSON<input value={mappings[slot.id]?.jsonPath ?? ''} onChange={event => setMapping(slot.id, 'jsonPath', event.target.value)} placeholder="Contoh data.wilayah" /></label>}
                  </fieldset>
                  {!workbook && slot.id !== 'sls_detail' && <fieldset className="form-stack mapping-group"><legend>Pemetaan kolom</legend>
                    {mappings[slot.id]?.identityColumns ? <p className="muted-text">Kunci gabungan · {mappings[slot.id].identityColumns!.join(' + ')}</p> :
                      <label>{detail.draft.datasets.find(item => item.id === slot.id)?.grain === 'person' ? 'Judul kolom nama atau kode petugas' : 'Judul kolom wilayah atau identitas'}<input value={mappings[slot.id]?.region ?? ''} onChange={event => setMapping(slot.id, 'region', event.target.value)} placeholder="Otomatis" /></label>}
                    {slot.fields.filter(field => field.enabled !== false && !field.derived && !field.formula).map(field => <label key={field.id}>{field.label}<input value={mappings[slot.id]?.columns?.[field.id] ?? ''} onChange={event => setColumn(slot.id, field.id, event.target.value)} placeholder="Judul sumber atau jalur JSON" /></label>)}
                  </fieldset>}
                </div>
              </details>)}
            </details>}
          </section>}
          {!assignment && <p className="muted-text">{profilePending ? 'Perubahan pengaturan hanya berlaku di halaman ini sampai disimpan atau unggahan diterapkan.' : `Profil ${detail.uploadProfile ? 'tersimpan' : 'bawaan'} · ${profile === 'workbook' ? 'Satu workbook' : profile === 'auto' ? 'Deteksi otomatis PES' : 'Berkas per sumber'}.`}{setup && ' Berkas contoh dipilih di perangkat ini.'}</p>}
          <div className="actions import-submit">
            {setup && !assignment && profilePending && <button className="button" type="button" disabled={draftPending || processing || suggesting} onClick={() => void saveProfile()}>Simpan pengaturan sumber</button>}
            {setup ? <button className="button primary" type="button" disabled={draftPending || processing || suggesting} onClick={() => setQuery({ tab: 'data' })}>Lanjut ke unggah</button> : <>
              {!assignment && <span className="muted-text" role="status">{readyFiles} dari {requiredFiles} berkas wajib siap</span>}
              <button className="button primary" disabled={draftPending || checkingFiles || !selectionReady}>{busy || checkingFiles ? 'Memproses…' : needsRecheck || staleRevision ? 'Periksa ulang' : 'Periksa unggahan'}</button>
            </>}
          </div>
        </fieldset>
      </form>
    </section>
    <div className="import-review" hidden={setup && !hasSuggestion}>
    {setup && hasSuggestion && <section ref={reviewRef} tabIndex={-1} className="panel studio-panel ai-suggestion" aria-label="Usulan Gemini">
      <div className="panel-heading"><h2>Usulan Gemini</h2></div>
      {suggesting && !showAnalysis && analysis && <div className="form-stack">
        <p role="status">{analysis.percent}% · {analysis.message}</p>
        <button type="button" className="button" onClick={() => setShowAnalysis(true)}>Lihat progres analisis</button>
      </div>}
      {aiError && <Alert>{aiError}</Alert>}
      {applied && <Alert tone="success">{applied.designed ? 'Struktur sumber dan komponen sudah disiapkan. Lanjutkan ke unggah.' : 'Pemetaan sudah siap. Lanjutkan ke unggah.'}
        {detail.canManage && <div className="actions">
          <button className="text-button" type="button" onClick={() => setQuery({ tab: 'editor', section: 'fields', source: applied.slot })}>Atur kolom sumber</button>
          {applied.designed && <button className="text-button" type="button" onClick={() => setQuery({ tab: 'editor', section: 'widgets' })}>Poles di Editor</button>}
        </div>}
      </Alert>}
      {suggestion && <div className="form-stack">
        <p>{suggestion.result.model} · {suggestion.result.rows} {suggestion.result.grain === 'person' ? 'petugas / individu' : 'wilayah'} diperiksa{suggestion.result.mapping.sheet && ` · Lembar ${suggestion.result.mapping.sheet}`} · Baris judul {suggestion.result.mapping.headerRow}</p>
        <div className="table-scroll source-scroll" tabIndex={0} role="region" aria-label="Pemetaan yang disarankan"><table>
          <thead><tr><th scope="col">Kolom</th><th scope="col">Judul sumber</th><th scope="col">Tipe</th></tr></thead>
          <tbody><tr><th scope="row">{suggestion.result.grain === 'person' ? 'Identitas petugas / individu' : 'Wilayah'}</th><td>{suggestion.result.mapping.region}</td><td>Kunci</td></tr>
          {suggestion.result.fields.map(field => <tr key={field.id}><th scope="row">{field.label}</th><td>{suggestion.result.mapping.columns?.[field.id]}</td>
            <td>{csvUnits[field.unit]}{field.scale === 'fraction' ? ' (0–1)' : field.scale === 'percentage' ? ' (0–100)' : ''}{!field.public ? ' · Privat' : ''}</td></tr>)}</tbody>
        </table></div>
        {widgetSummary.length > 0 && <div className="form-stack">
          <h3>Komponen dashboard yang disiapkan</h3>
          <div className="ai-widget-pills">{widgetSummary.map(([name, count]) => <span className="tag" key={name}><i aria-hidden="true" />{count} {name}</span>)}</div>
        </div>}
        {suggestion.result.definition && <p>Usulan langsung menyiapkan kolom serta komponen kartu, grafik, dan tabel untuk sumber {slots.find(slot => slot.id === suggestion.slot)?.label}.</p>}
        {Boolean(suggestion.result.recommendations?.length) && <div className="form-stack"><h3>Rekomendasi tampilan</h3>{suggestion.result.recommendations?.map(message => <p key={message}>{message}</p>)}</div>}
        {suggestion.result.warnings.map(message => <p key={message}>{message}</p>)}
        <div className="actions">
          <button type="button" className="button primary" disabled={busy || closed || processing || draftPending} onClick={() => void applySuggestion()}>{suggestion.result.definition ? 'Terapkan ke draf' : 'Gunakan pemetaan'}</button>
          <button type="button" className="button" disabled={busy} onClick={() => { setSuggestion(undefined); setAiError('') }}>Abaikan usulan</button>
        </div>
      </div>}
    </section>}
    {!setup && needsRecheck && <Alert tone="info">Masukan berubah. Periksa ulang untuk mengonfirmasi kondisi terbaru.</Alert>}
    {!setup && (error || success || job) && <section className="panel studio-panel" aria-live="polite">
      <div className="panel-heading"><div><h2>Hasil pemeriksaan</h2>{job && <p>{conditionDate(job.date)} · {job.time} WIB</p>}</div></div>
      {error && <Alert>{error}</Alert>}
      {success && <Alert tone="success">{success}
        <div className="actions">
          {detail.canManage && <button type="button" className="button primary" onClick={() => setQuery({ tab: 'editor', section: 'widgets' })}>Susun tampilan</button>}
          <button type="button" className="button subtle" onClick={() => setQuery({ tab: 'preview' })}><Eye size={16} aria-hidden="true" /> Lihat pratinjau</button>
        </div>
      </Alert>}
      {processing && <Alert tone="info">Worker sedang memeriksa berkas. Anda dapat membuka kembali pekerjaan ini dari riwayat unggahan.</Alert>}
      {!!job?.errors.length && <ImportErrors errors={job.errors} />}
      {job?.warnings.map((item, index) => <Alert key={index} tone="info">{item.message}</Alert>)}
      {!!job?.errors.length && <a href={`/api/admin/imports/${job.id}/errors`} className="button">Unduh daftar kesalahan</a>}
      {detail.canManage && !assignment && job?.errors.some(item => ['COLUMN_MISSING', 'AMBIGUOUS_SHEET', 'AMBIGUOUS_HEADER', 'MAPPING_CONFLICT', 'AMBIGUOUS_JSON'].includes(item.code)) &&
        <button type="button" className="button primary" onClick={() => setQuery({ tab: 'sources' })}>Perbaiki pemetaan sumber</button>}
      {detail.canManage && job?.errors.some(item => item.code === 'DATETIME_MAPPING') &&
        <p>Contoh tanggal dan jam yang sesuai adalah 24/11/2026 15:58:00. <Link className="button" to="?tab=editor&section=fields">Buka pengaturan kolom</Link></p>}
      {job?.status === 'published' && !success && <Alert tone="success">Pekerjaan ini sudah diterapkan.</Alert>}
      {job?.assignmentDetailRows && ['ready', 'published'].includes(job.status) && <div className="result-card">
        <div className="sample"><b>Rincian assignment (UB)</b><p>{fmt.format(job.assignmentDetailRows)} assignment · {job.files.assignment_detail}</p></div>
      </div>}
      {!!job?.differences.length && <div className="import-results">{job.differences.map(diff => {
        const dataset = detail.draft.datasets.find(item => item.id === diff.id)
        const person = dataset?.grain === 'person'
        const record = dataset?.grain === 'record'
        const entity = person ? 'petugas' : record ? 'observasi' : assignment ? 'Sub-SLS' : 'wilayah'
        return <details className="result-card" key={diff.id}>
          <summary><span><b>{dataset?.label ?? diff.id}</b><small>{diff.rows} {entity}{diff.detailed ? ` · ${diff.detailed} rincian SSLS` : ''}</small></span>{!person && !record && <span>{assignment ? 'Total assignment' : 'Target'} <b>{diff.target == null ? '—' : fmt.format(diff.target)}</b></span>}{diff.source && <small className="result-source">{diff.source}</small>}</summary>
          <div className="sample">{person || record ? <p>{diff.newCodes.length} {entity} baru · {diff.gone.length} {entity} keluar dari data</p> :
            <p>{assignment ? 'Total sebelumnya' : 'Target sebelumnya'} {diff.before == null ? '—' : fmt.format(diff.before)}{diff.newCodes.length ? ` · ${assignment ? 'Sub-SLS' : 'Wilayah'} baru ${diff.newCodes.join(', ')}` : ''}{diff.gone.length ? ` · ${assignment ? 'Sub-SLS' : 'Wilayah'} hilang ${diff.gone.join(', ')}` : ''}</p>}
            {!!diff.samples.length && <details><summary>Contoh baris</summary><div className="table-scroll" tabIndex={0} role="region" aria-label={`Contoh baris ${dataset?.label ?? diff.id}`}>
              <table><thead><tr><th scope="col">{person ? 'Petugas' : record ? 'Identitas' : 'Wilayah'}</th>{Object.keys(diff.samples[0].values).map(key =>
                <th scope="col" key={key}>{dataset?.fields.find(field => field.id === key)?.label ?? key}</th>
              )}</tr></thead><tbody>{diff.samples.map(row => <tr key={row.code}><th scope="row">{row.name}</th>
                {Object.keys(diff.samples[0].values).map(key => {
                  const value = row.values[key]
                  const unit = dataset?.fields.find(field => field.id === key)?.unit
                  return <td key={key}>{value == null ? '—' : unit === 'datetime' && typeof value === 'string' ? formatDateTime(value) :
                    typeof value === 'number' ? (unit === 'percent' ? pct : fmt).format(value) : value}</td>
                })}</tr>)}</tbody></table>
            </div></details>}</div>
        </details>
      })}</div>}
      {job?.collection?.map(item => <p className="empty-inline" key={item.date}>Backup/Split · {conditionDate(item.date)}{item.time && ` · ${item.time} WIB`} · {item.count} wilayah</p>)}
      {staleRevision && <Alert tone="info">Konfigurasi dashboard berubah. Pilih berkas dan periksa ulang.</Alert>}
      {job?.status === 'ready' && !staleRevision && !closed && <form key={job.id} className="form-stack confirmation" onSubmit={commit}>
        <p><Info size={16} /> Masukkan kata sandi untuk menerapkan kondisi {conditionDate(job.date)} · {job.time} WIB.</p>
        <p className="muted-text">{Object.values(job.files).join(', ')}</p>
        {job.warnings.length > 0 && <label>Alasan menerima peringatan<input name="reason" required minLength={3} maxLength={300} /></label>}
        <label>Kata sandi konfirmasi<PasswordInput name="password" autoComplete="current-password" required maxLength={200} /></label>
        <button className="button primary" disabled={busy || draftPending}>{busy ? 'Menerapkan…' : 'Terapkan hasil unggahan'}</button>
      </form>}
    </section>}
    {!setup && detail.jobs.length > 0 && <details className="panel studio-panel import-history">
      <summary><strong>Riwayat unggahan</strong><span className="pill">{detail.jobs.length}</span></summary>
      {detail.jobs.length ? <div className="table-scroll input-table" role="region" aria-label="Daftar riwayat unggahan" tabIndex={0}><table>
        <thead><tr><th scope="col">Kondisi</th><th scope="col">Status</th><th scope="col">Aksi</th></tr></thead>
        <tbody>{detail.jobs.map(item => <tr key={item.id}>
          <th scope="row">{conditionDate(item.date)} · {item.time} WIB<small>{Object.values(item.files).join(', ')}</small></th>
          <td><span className="pill">{item.status === 'ready' ? 'Siap' : item.status === 'published' ? 'Tersimpan' : ['uploaded', 'validating'].includes(item.status) ? 'Memeriksa' : 'Perlu koreksi'}</span></td>
          <td><button type="button" className="button subtle" aria-pressed={item.id === jobId} aria-label={'Lihat unggahan ' + conditionDate(item.date) + ' ' + item.time} onClick={() => {
            if (item.id === jobId) return
            setError(''); setSuccess(''); setNeedsRecheck(false); setJob(undefined); setFiles({}); setBatch([]); setInputRevision(current => current + 1); setQuery({ tab: 'data', job: item.id })
          }}>Lihat</button></td>
        </tr>)}</tbody>
      </table></div> : <p className="empty-inline">Belum ada unggahan.</p>}
    </details>}
    </div>
    {setup && !assignment && (tableSources.length > 0 || detail.draft.datasets.some(dataset => dataset.join)) && <SourceWorkbench detail={detail} sources={tableSources} mappings={mappings}
      locked={closed || busy || suggesting || processing || draftPending} save={saveFromTable} />}
    {analysis && <CsvAnalysisDialog progress={analysis} open={showAnalysis} onClose={() => {
      setShowAnalysis(false)
      if (analysis.percent === 100) reviewRef.current?.focus()
    }} />}
  </div>
}
