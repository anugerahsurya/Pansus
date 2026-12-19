import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, BarChart3, CalendarClock, Check, ExternalLink, FileText, GripVertical, Map as MapIcon, PanelTop, Pencil, Plus, Redo2, Save, Table2, Target, Trash2, TrendingUp, Undo2, X } from 'lucide-react'
import { useBlocker, useSearchParams } from 'react-router-dom'
import { activeFields, dashboardThemes, heroArts, observationGrains, observationLabels, widgetWidths, type CardAggregation, type CardFilterOp, type Definition, type Field, type Rule, type Widget } from '../../../packages/contracts/index'
import { isNumericUnit } from '../../../packages/contracts/fields'
import { donutCategoryLimit, groupedBarLimit, singleBarLimit } from '../../../packages/contracts/visualization'
import { widgetLabels } from '../../../packages/widgets/index'
import { ApiError, api, fmt, type DashboardDetail } from './api'
import { Alert, useAuth } from './common'
import { DraftPreview } from './preview'
import { Select } from './select'
import { GroupByEditor, sanitizeGroupBy } from './source-workbench'

const aggLabels: Record<Rule['op'], string> = {
  sum: 'Jumlah (Sum)', count: 'Jumlah baris terisi (Count)', mean: 'Rata-rata (Mean)', median: 'Median',
  min: 'Minimum', max: 'Maksimum', variance: 'Varians (Variance)', stdev: 'Simpangan baku (Stdev)',
  mode: 'Modus', weightedMean: 'Rata-rata tertimbang', ratioOfSums: 'Rasio jumlah', none: 'Kosongkan',
  reportedValue: 'Rekap resmi dari sumber', difference: 'Selisih', formula: 'Rumus dari angka provinsi',
}
const cardAggOptions: { value: CardAggregation; label: string }[] = [
  { value: 'auto', label: 'Otomatis (sesuai tipe kolom)' },
  { value: 'sum', label: 'Jumlah (Sum)' },
  { value: 'mean', label: 'Rata-rata (Mean)' },
  { value: 'median', label: 'Median' },
  { value: 'min', label: 'Minimum' },
  { value: 'max', label: 'Maksimum' },
  { value: 'variance', label: 'Varians (Variance)' },
  { value: 'stdev', label: 'Simpangan baku (Stdev)' },
  { value: 'count', label: 'Jumlah baris terisi (Count)' },
]
const units: Record<Field['unit'], string> = { count: 'Hitungan bulat', number: 'Angka', percent: 'Persentase', category: 'Kategori', datetime: 'Tanggal & jam' }
const widthLabels: Record<Widget['width'], string> = { quarter: 'Seperempat', third: 'Sepertiga', half: 'Setengah', 'two-thirds': 'Dua pertiga', full: 'Penuh' }
const themeLabels: Record<Definition['theme'], string> = { teal: 'Biru BPS', blue: 'Biru Gelap BPS', plum: 'Hijau Wilayah', economy: 'Sensus Ekonomi', slate: 'Abu Netral' }
const heroArtLabels: Record<(typeof heroArts)[number], string> = {
  none: 'Polos', geometric: 'Geometris', economy: 'Ekonomi', agriculture: 'Pertanian', population: 'Kependudukan', statistics: 'Statistik',
}
const primaryWidgets = [
  { type: 'table', icon: Table2 }, { type: 'bars', icon: BarChart3 },
  { type: 'map', icon: MapIcon }, { type: 'velocity', icon: TrendingUp },
  { type: 'progress', icon: Target }, { type: 'kpi', icon: PanelTop },
  { type: 'day_counter', icon: CalendarClock }, { type: 'text', icon: FileText },
] as const

type CanvasDrag = { kind: 'move'; id: string } | { kind: 'add'; type: Widget['type']; dataset: string; field?: string }

function paletteFields(dataset: Definition['datasets'][number], type: Widget['type']) {
  return activeFields(dataset).filter(field => field.public && (type === 'table' || (type === 'donut' ? field.unit === 'count' : isNumericUnit(field.unit))))
}

function identity(prefix: string) { return `${prefix}_${crypto.randomUUID().slice(0, 8)}` }

export function Editor({ detail, onUpdate, onPendingChange, active }: { detail: DashboardDetail; onUpdate: () => void; onPendingChange: (pending: boolean) => void; active: boolean }) {
  const [query, setQuery] = useSearchParams()
  const { user } = useAuth()
  const recoveryKey = `pansus:draf:${user?.id}:${detail.id}`
  const [recovery, setRecovery] = useState<{ draft: Definition; revision: number } | null>(() => {
    try {
      const entry = JSON.parse(localStorage.getItem(recoveryKey) ?? 'null')
      return entry?.draft && JSON.stringify(entry.draft) !== JSON.stringify(detail.draft) ? entry : null
    } catch { return null }
  })
  const [draft, setDraft] = useState(detail.draft)
  const [revision, setRevision] = useState(detail.draftRevision)
  const [past, setPast] = useState<Definition[]>([])
  const [future, setFuture] = useState<Definition[]>([])
  const [saved, setSaved] = useState(JSON.stringify(detail.draft))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [manualSave, setManualSave] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [newField, setNewField] = useState<string>()
  const [editingWidget, setEditingWidget] = useState<string>()
  const [paletteSource, setPaletteSource] = useState<string>()
  const [dragging, setDragging] = useState(false)
  const [dropTarget, setDropTarget] = useState<string>()
  const dragItem = useRef<CanvasDrag | null>(null)
  const settings = useRef<HTMLElement>(null)
  const selectedWidget = draft.widgets.find(widget => widget.id === editingWidget)
  const paletteDataset = draft.datasets.find(source => source.id === paletteSource) ?? draft.datasets[0]
  const fieldPalette = activeFields(paletteDataset).filter(field => field.public)
  const atLimit = draft.widgets.length >= 24
  const section = query.get('section') ?? 'details'
  const dataset = draft.datasets.find(item => item.id === query.get('source')) ?? draft.datasets[0]
  const [compactView, setCompactView] = useState<'edit' | 'preview'>('edit')
  const deferredDraft = useDeferredValue(draft)
  const inFlight = useRef(false)
  const dirty = JSON.stringify(draft) !== saved
  const status = busy ? 'Menyimpan…' : error ? 'Gagal menyimpan draf' : dirty ? 'Perubahan belum disimpan' : 'Semua perubahan tersimpan'
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty || busy
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirtyRef.current && currentLocation.pathname !== nextLocation.pathname)
  const leaveDialog = useRef<HTMLDialogElement>(null)
  const lastRecovery = useRef<string | null>(null)
  const updateRef = useRef(onUpdate)
  updateRef.current = onUpdate

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const ch = new BroadcastChannel(`pansus-live-preview:${detail.id}`)
    ch.postMessage({ type: 'draft', definition: draft })
    ch.onmessage = event => {
      if (event.data?.type === 'ping') ch.postMessage({ type: 'draft', definition: draft })
    }
    return () => ch.close()
  }, [detail.id, draft])

  const save = useCallback(async () => {
    if (!dirty || conflict || inFlight.current) return
    inFlight.current = true
    setBusy(true); setError('')
    try {
      const normalizedDraft: Definition = {
        ...draft,
        widgets: draft.widgets.map(w => ({ ...w, id: w.id.replace(/-/g, '_') })),
      }
      const result = await api<{ draftRevision: number; definition: Definition }>(`/admin/dashboards/${detail.id}/draft`, 'PATCH', { definition: normalizedDraft, expectedRevision: revision })
      setManualSave(false); setDraft(normalizedDraft); setSaved(JSON.stringify(normalizedDraft)); setRevision(result.draftRevision); updateRef.current()
    } catch (failure) {
      const revisionChanged = failure instanceof ApiError && failure.code === 'REVISION_CONFLICT'
      setConflict(revisionChanged)
      setError((failure as Error).message)
      if (revisionChanged) updateRef.current()
    }
    finally { inFlight.current = false; setBusy(false) }
  }, [detail.id, draft, revision, dirty, conflict])

  useEffect(() => {
    if (!dirty || busy || error || conflict || manualSave) return
    const timer = window.setTimeout(save, 1200)
    return () => window.clearTimeout(timer)
  }, [save, dirty, busy, error, conflict, manualSave])

  useEffect(() => {
    if (dirty || busy || detail.draftRevision <= revision) return
    setDraft(detail.draft)
    setSaved(JSON.stringify(detail.draft))
    setRevision(detail.draftRevision)
    setPast([])
    setFuture([])
  }, [busy, detail.draft, detail.draftRevision, dirty, revision])

  useLayoutEffect(() => { onPendingChange(dirty || busy) }, [onPendingChange, dirty, busy])
  useLayoutEffect(() => {
    try {
      if (dirty) {
        lastRecovery.current = JSON.stringify({ draft, revision })
        localStorage.setItem(recoveryKey, lastRecovery.current)
      } else if (!recovery && lastRecovery.current && localStorage.getItem(recoveryKey) === lastRecovery.current) {
        localStorage.removeItem(recoveryKey)
        lastRecovery.current = null
      }
    } catch { /* Penyimpanan lokal dapat dinonaktifkan oleh browser. */ }
  }, [dirty, draft, revision, recoveryKey, recovery])
  useEffect(() => {
    if (!dirty && !busy) return
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty, busy])
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    if (!dirty && !busy) blocker.proceed()
    else if (!busy && !error && !conflict && !manualSave) void save()
  }, [blocker, dirty, busy, error, conflict, manualSave, save])
  useEffect(() => {
    const dialog = leaveDialog.current
    if (blocker.state === 'blocked' && (error || manualSave) && !busy && !dialog?.open) dialog?.showModal()
    else if (blocker.state !== 'blocked' && dialog?.open) dialog.close()
  }, [blocker.state, error, busy, manualSave])

  function discardRecovery() {
    try {
      if (!lastRecovery.current || localStorage.getItem(recoveryKey) === lastRecovery.current) localStorage.removeItem(recoveryKey)
    } catch { /* Penyimpanan lokal dapat dinonaktifkan oleh browser. */ }
    setRecovery(null)
  }

  function setSection(next: string) {
    setNewField(undefined)
    setQuery({ tab: 'editor', section: next, ...(next === 'fields' ? { source: dataset.id } : {}) }, { replace: true })
  }
  function addField() {
    const field: Field = { id: identity('field'), label: 'Kolom baru', unit: 'count', nullable: true, public: false, aliases: [] }
    updateFields([...dataset.fields, field])
    setNewField(field.id)
  }
  function updateFields(fields: Field[]) {
    change({ ...draft, datasets: draft.datasets.map(item => item.id === dataset.id ? { ...item, fields, groupBy: sanitizeGroupBy(item.groupBy, fields) } : item) })
  }
  function change(next: Definition) {
    setPast(current => [...current.slice(-79), draft]); setFuture([]); setDraft(next); if (!conflict) setError('')
  }
  function undo() {
    const next = past.at(-1)
    if (!next) return
    setFuture(current => [draft, ...current]); setPast(current => current.slice(0, -1)); setDraft(next); if (!conflict) setError('')
  }
  function redo() {
    if (!future[0]) return
    setPast(current => [...current, draft]); setDraft(future[0]); setFuture(current => current.slice(1)); if (!conflict) setError('')
  }
  const setWidget = (id: string, next: Widget) => change({ ...draft, widgets: draft.widgets.map(widget => widget.id === id ? next : widget) })
  function openSettings(id: string) {
    setEditingWidget(id)
    setCompactView('edit')
    requestAnimationFrame(() => settings.current?.focus({ preventScroll: false }))
  }
  function insertWidget(item: Extract<CanvasDrag, { kind: 'add' }>, before?: string) {
    if (atLimit) return
    const source = draft.datasets.find(dataset => dataset.id === item.dataset)
    if (!source) return
    const fields = paletteFields(source, item.type)
    const field = item.field ? fields.find(field => field.id === item.field) : fields[0]
    const width: Widget['width'] = item.type === 'table' ? 'full' : item.type === 'progress' || item.type === 'kpi' ? 'third' : 'half'
    const id = identity('widget')
    const title = item.field && field ? field.label : item.type === 'table' ? (source.grain === 'person' ? 'Tabel petugas' : `Tabel ${source.label}`) : widgetLabels[item.type]
    const base = { id, title: title.slice(0, 100), type: item.type, version: 1 as const, width }
    let next: Widget
    if (item.type === 'link' || item.type === 'schedule' || item.type === 'text' || item.type === 'day_counter') {
      const startDate = detail.preview?.condition.date ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
      next = item.type === 'day_counter'
        ? { ...base, title: 'Periode Monitoring', width: 'third', dataset: undefined, dayCounter: { startDate, prefix: 'Monitoring', unitLabel: 'Hari', startNumber: 1, mode: 'condition' }, description: '' }
        : item.type === 'text'
          ? { ...base, title: 'Catatan', width: 'full', dataset: source.id, description: '' }
          : { ...base, dataset: undefined }
    } else {
      if (!field) return
      next = { ...base, dataset: source.id }
      if (item.type === 'table' || item.type === 'donut') next.fields = (item.field ? [field] : fields.slice(0, 3)).map(field => field.id)
      else next.field = field.id
      if (item.type === 'table' && source.grain !== 'person') next.provinceFooter = { enabled: true, rules: {} }
    }
    const items = [...draft.widgets]
    const index = before ? items.findIndex(widget => widget.id === before) : items.length
    if (index < 0) return
    items.splice(index, 0, next)
    change({ ...draft, widgets: items })
    openSettings(id)
  }
  function moveWidget(id: string, before?: string) {
    if (id === before) return
    const widget = draft.widgets.find(item => item.id === id)
    if (!widget) return
    const items = draft.widgets.filter(item => item.id !== id)
    const target = before ? items.findIndex(item => item.id === before) : items.length
    if (target < 0) return
    items.splice(target, 0, widget)
    if (items.some((item, index) => item !== draft.widgets[index])) change({ ...draft, widgets: items })
  }
  function startDrag(event: DragEvent<HTMLButtonElement>, item: CanvasDrag) {
    event.dataTransfer.setData('application/x-pansus-widget', item.kind)
    event.dataTransfer.effectAllowed = item.kind === 'move' ? 'move' : 'copy'
    dragItem.current = item
    setDragging(true)
  }
  function endDrag() {
    dragItem.current = null
    setDragging(false)
    setDropTarget(undefined)
  }
  function dropZone(before?: string) {
    const target = before ?? 'end'
    return {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!dragItem.current) return
        event.preventDefault()
        event.dataTransfer.dropEffect = dragItem.current.kind === 'move' ? 'move' : 'copy'
        setDropTarget(target)
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        const related = event.relatedTarget
        if (!(related instanceof Node) || !event.currentTarget.contains(related)) setDropTarget(current => current === target ? undefined : current)
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const item = dragItem.current
        if (!item) return
        event.preventDefault()
        if (item.kind === 'add') insertWidget(item, before)
        else moveWidget(item.id, before)
        endDrag()
      },
    }
  }
  const layout = section === 'widgets' ? {
    drop: (widget: Widget) => ({ 'data-drop': dropTarget === widget.id || undefined, ...dropZone(widget.id) }),
    before: (widget: Widget) => {
      const index = draft.widgets.findIndex(item => item.id === widget.id)
      const selected = widget.id === editingWidget
      return <div className="canvas-widget-tools" data-selected={selected || undefined}>
        <button type="button" className="canvas-grip" draggable aria-label={`Pilih atau seret ${widget.title}`} aria-pressed={selected}
          onDragStart={event => startDrag(event, { kind: 'move', id: widget.id })} onDragEnd={endDrag} onClick={() => openSettings(widget.id)}><GripVertical size={16} aria-hidden="true" /><span>{widget.title}</span></button>
        <button type="button" className="icon-button compact-icon" aria-label={`Pindah ${widget.title} ke atas`} disabled={index <= 0}
          onClick={() => moveWidget(widget.id, draft.widgets[index - 1]?.id)}><ArrowUp size={14} /></button>
        <button type="button" className="icon-button compact-icon" aria-label={`Pindah ${widget.title} ke bawah`} disabled={index < 0 || index === draft.widgets.length - 1}
          onClick={() => moveWidget(widget.id, draft.widgets[index + 2]?.id)}><ArrowDown size={14} /></button>
      </div>
    },
    end: <div className="canvas-insert" role="region" aria-label="Area tambah komponen" data-drop={dropTarget === 'end' || undefined} {...dropZone()}>
      {draft.widgets.length ? 'Lepas di sini untuk menaruh di akhir' : 'Seret atau pilih komponen untuk memulai'}
    </div>,
  } : undefined
  function paletteButton(type: Widget['type'], label: string, icon: React.ReactNode, field?: string) {
    const publicFields = paletteFields(paletteDataset, type)
    const needsFields = type !== 'link' && type !== 'schedule' && type !== 'text' && type !== 'day_counter'
    const disabled = atLimit || needsFields && !publicFields.length
    const item = { kind: 'add', type, dataset: paletteDataset.id, field } as const
    return <button key={field ?? type} type="button" className="button canvas-palette-button" disabled={disabled}
      draggable={!disabled} onDragStart={event => startDrag(event, item)} onDragEnd={endDrag} onClick={() => insertWidget(item)}
      title={disabled && !atLimit ? 'Sumber ini belum memiliki kolom publik yang sesuai' : undefined}>{icon}<span>{label}</span><Plus size={14} aria-hidden="true" /></button>
  }
  return <div className="design-workspace" data-view={compactView} data-dragging={dragging || undefined}>
    <div className="design-view-control segmented" aria-label="Tampilan perancangan">
      <button type="button" aria-pressed={compactView === 'edit'} className={compactView === 'edit' ? 'selected' : ''} onClick={() => setCompactView('edit')}>Editor</button>
      <button type="button" aria-pressed={compactView === 'preview'} className={compactView === 'preview' ? 'selected' : ''} onClick={() => setCompactView('preview')}>Pratinjau langsung</button>
    </div>
    <div className="design-split">
    <section className="panel studio-panel design-editor">
    <div className="page-heading compact-heading"><div><h2>Editor dashboard</h2><p role="status">{status}</p></div><div className="actions">
      <button type="button" className="button subtle" onClick={() => window.open(`/studio/${detail.id}/live-preview`, `pansus-preview-${detail.id}`, 'width=1280,height=860')} title="Buka pratinjau langsung di jendela baru (cocok untuk monitor kedua)"><ExternalLink size={15} aria-hidden="true" /> Jendela Baru</button>
      <button type="button" className="icon-button" aria-label="Batalkan perubahan terakhir" disabled={!past.length} onClick={undo}><Undo2 size={18} /></button><button type="button" className="icon-button" aria-label="Ulangi perubahan terakhir" disabled={!future.length} onClick={redo}><Redo2 size={18} /></button>
      <button type="button" className="button primary" disabled={!dirty || busy || conflict} onClick={save}><Save size={16} /> Simpan draf</button></div></div>
    {error && <Alert>{error}{conflict && <button type="button" className="text-button" onClick={() => {
      setRecovery({ draft, revision }); setDraft(detail.draft); setSaved(JSON.stringify(detail.draft))
      setRevision(detail.draftRevision); setError(''); setConflict(false); setPast([]); setFuture([])
    }}>Muat draf terbaru</button>}</Alert>}
    {recovery && <Alert tone="info">Ada edit dari sesi sebelumnya. {recovery.revision !== detail.draftRevision && 'Versi server telah berubah. Periksa pratinjau sebelum menyimpan pemulihan.'}
      <div className="actions">
        <button type="button" className="button" onClick={() => { setManualSave(recovery.revision !== detail.draftRevision); setDraft(recovery.draft); setRecovery(null) }}>Pulihkan edit lokal</button>
        <button type="button" className="button subtle" onClick={discardRecovery}>Buang edit lokal</button>
      </div>
    </Alert>}
    <dialog className="csv-progress-dialog" ref={leaveDialog} aria-labelledby="leave-editor-title" onCancel={event => { event.preventDefault(); if (blocker.state === 'blocked') blocker.reset() }}>
      <div className="form-stack"><h2 id="leave-editor-title">Draf belum tersimpan</h2><p>{error || 'Tinjau dan simpan hasil pemulihan sebelum keluar.'}</p>
        <div className="actions">
          <button type="button" className="button primary" onClick={() => { if (blocker.state === 'blocked') blocker.reset() }}>Tetap mengedit</button>
          <button type="button" className="button" onClick={() => { discardRecovery(); if (blocker.state === 'blocked') blocker.proceed() }}>Buang perubahan</button>
        </div>
      </div>
    </dialog>
    <div className="segmented" aria-label="Bagian editor"><button type="button" aria-pressed={section === 'details'} className={section === 'details' ? 'selected' : ''} onClick={() => setSection('details')}>Keterangan umum</button><button type="button" aria-pressed={section === 'fields'} className={section === 'fields' ? 'selected' : ''} onClick={() => setSection('fields')}>Kolom data</button><button type="button" aria-pressed={section === 'widgets'} className={section === 'widgets' ? 'selected' : ''} onClick={() => setSection('widgets')}>Komponen</button></div>
    {section === 'details' && <section className="form-stack" aria-label="Keterangan umum">
      <label>Judul kegiatan<input value={draft.title} maxLength={100} onChange={event => change({ ...draft, title: event.target.value })} /></label>
      <label>Deskripsi<textarea value={draft.description} maxLength={300} onChange={event => change({ ...draft, description: event.target.value })} /></label>
      <label>Satker<input value={draft.satker} maxLength={100} onChange={event => change({ ...draft, satker: event.target.value })} /></label>
      <label>Periode<input value={draft.period} maxLength={60} onChange={event => change({ ...draft, period: event.target.value })} /></label>
      <label>Acuan delta mulai tanggal (opsional)<input type="date" value={draft.baselineFrom ?? ''} onChange={event => change({ ...draft, baselineFrom: event.target.value || undefined })} /><small>Kosongkan untuk memakai seluruh riwayat, atau isi tanggal hari ini agar delta hanya membandingkan data mulai tanggal tersebut.</small></label>
      <fieldset className="theme-picker">
        <legend>Preset tampilan</legend>
        <div className="theme-options">{dashboardThemes.map(theme => <label className="theme-option" key={theme}>
          <input type="radio" name="dashboard-theme" value={theme} checked={draft.theme === theme} onChange={() => change({ ...draft, theme })} />
          <span className={`theme-swatch theme-${theme}`} aria-hidden="true"><i /><i /><i /></span>
          <span className="theme-option-label">{themeLabels[theme]}{draft.theme === theme && <Check size={15} aria-hidden="true" />}</span>
        </label>)}</div>
      </fieldset>
      <fieldset className="theme-picker">
        <legend>Ilustrasi vektor header (opsional)</legend>
        <div className="hero-art-options">{heroArts.map(art => <label className="theme-option" key={art}>
          <input type="radio" name="dashboard-hero-art" value={art} checked={(draft.heroArt ?? 'geometric') === art} onChange={() => change({ ...draft, heroArt: art })} />
          <span className="theme-option-label">{heroArtLabels[art]}{(draft.heroArt ?? 'geometric') === art && <Check size={15} aria-hidden="true" />}</span>
        </label>)}</div>
      </fieldset>
      <fieldset className="theme-picker form-stack">
        <legend>Ringkasan PNG &amp; Target Pendataan</legend>
        <label>Mode ringkasan PNG
          <Select
            value={draft.summaryReport?.mode ?? 'default'}
            options={[
              { value: 'default', label: 'Ringkasan standar (kartu & distribusi)' },
              { value: 'rl_table', label: 'Tabel 1 ringkas (Target, Open, Draft, Selain Open & Draft, % Progres)' },
            ]}
            onChange={value => change({
              ...draft,
              summaryReport: {
                ...draft.summaryReport,
                mode: value as 'default' | 'rl_table',
              },
            })}
          />
        </label>
        {draft.summaryReport?.mode === 'rl_table' && <>
          <div className="grid-two">
            <label>Tanggal awal pendataan
              <input type="date" value={draft.summaryReport?.startDate ?? ''} onChange={event => change({
                ...draft,
                summaryReport: { ...draft.summaryReport, mode: 'rl_table', startDate: event.target.value || undefined },
              })} />
            </label>
            <label>Tanggal akhir pendataan
              <input type="date" value={draft.summaryReport?.endDate ?? ''} onChange={event => change({
                ...draft,
                summaryReport: { ...draft.summaryReport, mode: 'rl_table', endDate: event.target.value || undefined },
              })} />
            </label>
          </div>
          {draft.summaryReport?.startDate && draft.summaryReport?.endDate && draft.summaryReport.endDate >= draft.summaryReport.startDate && (() => {
            const days = Math.round((Date.parse(`${draft.summaryReport.endDate}T00:00:00Z`) - Date.parse(`${draft.summaryReport.startDate}T00:00:00Z`)) / 86_400_000) + 1
            const dailyPct = (100 / Math.max(1, days)).toFixed(2).replace('.', ',')
            return <small>Durasi pendataan: <strong>{days} hari</strong> · Target capaian harian rata-rata: <strong>{dailyPct}%/hari</strong></small>
          })()}
          <label>Teks footer kiri PNG (opsional)
            <input value={draft.summaryReport?.footerLeft ?? ''} maxLength={100} placeholder="Tim IT BPS Provinsi Sumatera Barat" onChange={event => change({
              ...draft,
              summaryReport: { ...draft.summaryReport, mode: 'rl_table', footerLeft: event.target.value || undefined },
            })} />
          </label>
        </>}
      </fieldset>
    </section>}
    {section === 'fields' && <section className="form-stack" aria-label="Kolom data">
      {draft.datasets.length > 1 && <label>Sumber data<Select value={dataset.id} options={draft.datasets.map(item => ({ value: item.id, label: item.label }))} onChange={value => {
        setNewField(undefined)
        setQuery({ tab: 'editor', section: 'fields', source: value }, { replace: true })
      }} /></label>}
      {detail.template === 'custom' && <label>Nama sumber<input value={dataset.label} maxLength={100} onChange={event => change({ ...draft, datasets: draft.datasets.map(item => item.id === dataset.id ? { ...item, label: event.target.value } : item) })} /></label>}
      {detail.template === 'custom' && (!dataset.join || dataset.groupBy?.enabled) && <label>Satu baris mewakili<Select value={dataset.grain} options={observationGrains.map(grain => ({ value: grain, label: observationLabels[grain] }))} onChange={value => {
        const grain = value as typeof dataset.grain
        change({
          ...draft,
          datasets: draft.datasets.map(item => item.id === dataset.id ? { ...item, grain } : item),
          widgets: draft.widgets.map(widget => widget.dataset !== dataset.id ? widget : { ...widget, progressGroup: undefined, provinceFooter: grain === 'person' ? undefined : widget.provinceFooter }),
        })
      }} /></label>}
      <div className="editor-fields-heading"><h3>Kolom {dataset.label} <small>{dataset.fields.length}/50</small></h3>
        <div className="actions">
          {detail.template === 'custom' && draft.datasets.length > 1 && <button type="button" className="button subtle danger-text" onClick={() => {
            const usedWidget = draft.widgets.find(w => w.dataset === dataset.id)
            if (usedWidget) { setError(`Lepaskan komponen "${usedWidget.title}" yang memakai sumber ini terlebih dahulu.`); return }
            const usedJoin = draft.datasets.find(d => d.id !== dataset.id && (d.join?.left.dataset === dataset.id || d.join?.right.dataset === dataset.id))
            if (usedJoin) { setError(`Hapus penggabungan "${usedJoin.label}" yang memakai sumber ini terlebih dahulu.`); return }
            const remaining = draft.datasets.filter(item => item.id !== dataset.id)
            setNewField(undefined)
            setError('')
            change({ ...draft, datasets: remaining })
            setQuery({ tab: 'editor', section: 'fields', source: remaining[0].id }, { replace: true })
          }}><Trash2 size={15} aria-hidden="true" /> Hapus {dataset.join ? 'penggabungan' : 'sumber'}</button>}
          <button type="button" className="button" disabled={dataset.fields.length >= 50} onClick={addField}><Plus size={16} /> {dataset.join ? 'Tambah kolom rumus' : 'Tambah kolom'}</button>
        </div>
      </div>
      {((detail.template === 'pes' && dataset.id === 'sls') || (dataset.grain === 'district' && dataset.groupBy?.enabled)) && <label className="check"><input type="checkbox" checked={dataset.publicDetail ?? false} onChange={event => change({ ...draft, datasets: draft.datasets.map(item => item.id === dataset.id ? { ...item, publicDetail: event.target.checked } : item) })} /> Izinkan pembaca membuka rincian dropdown (Kab/Kota → Sub-SLS)</label>}
      {dataset.fields.map(field => <FieldEditor key={`${dataset.id}:${field.id}`} field={field} allFields={dataset.fields} dashboard={detail.id} dataset={dataset.id} focus={newField === field.id} removable={dataset.fields.length > 1} configurable={detail.template === 'custom'} fixed={field.derived || detail.template !== 'custom' && !field.id.startsWith('field_')} onChange={next => updateFields(dataset.fields.map(value => value.id === field.id ? next : value))} onRemove={() => {
        const used = draft.widgets.some(widget => widget.dataset === dataset.id && [widget.field, widget.target, widget.progressGroup?.field, widget.progressGroup?.target, ...(widget.fields ?? []), ...Object.keys(widget.provinceFooter?.rules ?? {}), ...Object.values(widget.provinceFooter?.rules ?? {}).flatMap(rule => [rule.numerator, rule.denominator])].includes(field.id)) || dataset.fields.some(item => item.formula?.toLowerCase().match(/[a-z][a-z0-9_]*/g)?.includes(field.id))
        if (used) { setError('Lepaskan kolom ini dari komponen atau rumus sebelum menghapusnya.'); return }
        updateFields(dataset.fields.filter(value => value.id !== field.id))
      }} />)}
      {detail.template === 'custom' && <GroupByEditor fields={dataset.fields} groupBy={dataset.groupBy} onChange={groupBy => change({
        ...draft,
        datasets: draft.datasets.map(item => item.id === dataset.id ? { ...item, groupBy } : item),
      })} />}
    </section>}
    {section === 'widgets' && <div className="form-stack canvas-sidebar">
      <div className="canvas-palette form-stack">
        {draft.datasets.length > 1 && <label>Sumber komponen<Select value={paletteDataset.id} options={draft.datasets.map(item => ({ value: item.id, label: item.label }))} onChange={setPaletteSource} /></label>}
        <div><h3>Tambah komponen</h3><p className="muted-text">Seret ke kanvas atau klik untuk menambah. Seret pegangan untuk mengubah urutan.</p></div>
        <div className="canvas-palette-grid">{primaryWidgets.map(({type, icon: Icon}) => paletteButton(type, widgetLabels[type], <Icon size={16} aria-hidden="true" />))}</div>
        {fieldPalette.length > 0 && <details><summary>Kolom dari {paletteDataset.label}</summary>
          <div className="canvas-field-list">{fieldPalette.map(field => paletteButton(isNumericUnit(field.unit) ? 'kpi' : 'table', field.label, <GripVertical size={14} aria-hidden="true" />, field.id))}</div>
        </details>}
        <details><summary>Komponen lain</summary>
          <div className="canvas-palette-grid">{(['donut', 'schedule', 'link'] as const).map(type => paletteButton(type, widgetLabels[type], null))}</div>
        </details>
        {!fieldPalette.length && <button type="button" className="text-button" onClick={() => setSection('fields')}>Atur kolom data</button>}
        {atLimit && <p className="muted-text">Batas 24 komponen tercapai.</p>}
      </div>
      {selectedWidget && <section ref={settings} tabIndex={-1} className="component-editor-panel form-stack" aria-label={`Edit ${selectedWidget.title}`}>
        <div className="component-editor-header">
          <div><h3>{selectedWidget.title}</h3><p className="muted-text">{widgetLabels[selectedWidget.type]}</p></div>
          <div className="actions">
            <button type="button" className="icon-button compact-icon danger-text" aria-label={`Hapus ${selectedWidget.title}`} onClick={() => {
              change({ ...draft, widgets: draft.widgets.filter(item => item.id !== editingWidget) })
              setEditingWidget(undefined)
            }}><Trash2 size={15} aria-hidden="true" /></button>
            <button type="button" className="icon-button compact-icon" aria-label="Tutup pengaturan komponen" onClick={() => setEditingWidget(undefined)}><X size={15} aria-hidden="true" /></button>
          </div>
        </div>
        <WidgetEditor key={selectedWidget.id} widget={selectedWidget} definition={draft} rows={detail.preview?.data[selectedWidget.dataset ?? '']?.rows.length} onChange={next => setWidget(selectedWidget.id, next)} />
      </section>}
      <details className="canvas-touch-list"><summary>Urutan komponen</summary>
        <ol>{draft.widgets.map((widget, index) => <li key={widget.id}>
          <button type="button" className="button" onClick={() => openSettings(widget.id)}><Pencil size={14} aria-hidden="true" />{widget.title}</button>
          <button type="button" className="icon-button" aria-label={`Pindah ${widget.title} ke atas`} disabled={!index} onClick={() => moveWidget(widget.id, draft.widgets[index - 1]?.id)}><ArrowUp size={14} /></button>
          <button type="button" className="icon-button" aria-label={`Pindah ${widget.title} ke bawah`} disabled={index === draft.widgets.length - 1} onClick={() => moveWidget(widget.id, draft.widgets[index + 2]?.id)}><ArrowDown size={14} /></button>
        </li>)}</ol>
      </details>
    </div>}
    </section>
    {active && <section className="design-preview" aria-labelledby="live-preview-title">
      <div className="design-preview-heading"><h2 id="live-preview-title">{layout ? 'Kanvas dashboard' : 'Pratinjau langsung'}</h2></div>
      <div className="design-preview-body" tabIndex={0} role="region" aria-label="Isi pratinjau dashboard">
        <DraftPreview detail={detail} draft={layout ? draft : deferredDraft} inline layout={layout} />
      </div>
    </section>}
    </div>
  </div>
}

function FieldEditor({ field, allFields, dashboard, dataset, fixed, configurable, focus, removable, onChange, onRemove }: { field: Field; allFields: Field[]; dashboard: string; dataset: string; fixed?: boolean; configurable: boolean; focus: boolean; removable: boolean; onChange: (field: Field) => void; onRemove: () => void }) {
  const [preview, setPreview] = useState<{ dependencies: { id: string; label: string }[]; rows: { name: string; value: number | null; reason?: string }[] }>()
  const [error, setError] = useState('')
  const nameInput = useRef<HTMLInputElement>(null)
  useEffect(() => { if (focus) nameInput.current?.focus() }, [focus])
  const numericRefs = allFields.filter(item => item.id !== field.id && item.enabled !== false && isNumericUnit(item.unit))
  async function check() {
    setError(''); setPreview(undefined)
    try { setPreview(await api(`/admin/dashboards/${dashboard}/formulas/preview`, 'POST', { dataset, field: field.id, formula: field.formula })) }
    catch (error) { setError((error as Error).message) }
  }
  return <details className="editor-item editor-field" open={focus || undefined}>
    <summary>{field.label} <small>{field.enabled === false ? 'Tidak dipakai' : units[field.unit]}</small></summary>
    <div className="editor-item-body form-stack">
    <div className="field-editor-heading"><code title="ID untuk rumus">&lt;{field.id}&gt;</code>{!fixed && removable && <button type="button" className="icon-button danger-text" aria-label={`Hapus ${field.label}`} onClick={onRemove}><Trash2 size={16} /></button>}</div>
    <label>Nama kolom<input ref={nameInput} value={field.label} maxLength={100} onChange={event => onChange({ ...field, label: event.target.value })} /></label>
    <label>Satuan<Select value={field.unit} disabled={fixed} ariaLabel="Satuan" options={Object.entries(units).map(([key, label]) => ({ value: key, label }))} onChange={value => {
      const unit = value as Field['unit']
      onChange({ ...field, unit, scale: unit === 'percent' ? field.scale : undefined })
    }} /></label>
    {field.unit === 'percent' && <label>Skala angka sumber<Select value={field.scale ?? 'percentage'} disabled={fixed} options={[{ value: 'percentage', label: 'Persen (0–100)' }, { value: 'fraction', label: 'Pecahan (0–1)' }]} onChange={value => onChange({ ...field, scale: value as Field['scale'] })} /></label>}
    {!field.derived && <label>Alias judul sumber (pisahkan dengan |)<input key={field.aliases.join(' | ')} defaultValue={field.aliases.join(' | ')} onBlur={event => { const aliases = event.target.value.split('|').map(alias => alias.trim()).filter(Boolean); if (JSON.stringify(aliases) !== JSON.stringify(field.aliases)) onChange({ ...field, aliases }) }} /></label>}
    {configurable && <label className="check"><input type="checkbox" checked={field.enabled !== false} onChange={event => onChange({ ...field, enabled: event.target.checked ? undefined : false })} /> Gunakan kolom</label>}
    <label className="check"><input type="checkbox" checked={field.public} disabled={field.enabled === false} onChange={event => onChange({ ...field, public: event.target.checked })} /> Boleh ditampilkan kepada pembaca</label>
    {!field.derived && field.unit === 'count' && !field.formula && (() => {
      const otherFields = allFields.filter(item => item.id !== field.id && item.enabled !== false && !item.match)
      if (!otherFields.length) return null
      const matchTarget = otherFields.find(item => item.id === field.match?.field)
      const ops: { value: CardFilterOp; label: string }[] = isNumericUnit(matchTarget?.unit)
        ? [{ value: 'gte', label: '≥' }, { value: 'gt', label: '>' }, { value: 'eq', label: '=' }, { value: 'lte', label: '≤' }, { value: 'lt', label: '<' }, { value: 'neq', label: '≠' }]
        : [{ value: 'eq', label: '= (sama dengan)' }, { value: 'neq', label: '≠ (bukan)' }]
      return <div className="form-stack">
        <label className="check">
          <input type="checkbox" checked={Boolean(field.match)} onChange={event => {
            if (!event.target.checked) onChange({ ...field, match: undefined })
            else onChange({ ...field, match: { field: otherFields[0].id, op: isNumericUnit(otherFields[0].unit) ? 'gte' : 'eq', value: otherFields[0].unit === 'percent' ? 100 : '' } })
          }} />
          <strong>Hitung indikator 1/0 bersyarat (mis. Status = Telah Difinalisasi)</strong>
        </label>
        {field.match && <div className="form-stack mapping">
          <div className="form-columns">
            <label>Kolom acuan<Select value={field.match.field} options={otherFields.map(item => ({ value: item.id, label: item.label }))} onChange={value => {
              const target = otherFields.find(item => item.id === value)
              onChange({ ...field, match: { field: value, op: isNumericUnit(target?.unit) ? 'gte' : 'eq', value: target?.unit === 'percent' ? 100 : '' } })
            }} /></label>
            <label>Operator<Select value={field.match.op} options={ops} onChange={value => onChange({ ...field, match: { ...field.match!, op: value as CardFilterOp } })} /></label>
          </div>
          <label>Nilai syarat<input value={String(field.match.value)} maxLength={120} placeholder="mis. Telah Difinalisasi atau 100" onChange={event => {
            const raw = event.target.value
            const parsed = isNumericUnit(matchTarget?.unit) && /^-?\d+(?:[.,]\d+)?$/.test(raw.trim()) ? Number(raw.trim().replace(',', '.')) : raw
            onChange({ ...field, match: { ...field.match!, value: parsed } })
          }} /></label>
          <p className="muted-text">Bernilai <code>1</code> jika syarat cocok dan <code>0</code> jika tidak — otomatis bisa dijumlahkan (Sum) saat agregasi per petugas/admin.</p>
        </div>}
      </div>
    })()}
    {!field.derived && field.unit === 'category' && !field.formula && (() => {
      const otherFields = allFields.filter(item => item.id !== field.id && item.enabled !== false && !item.statusRules?.length)
      if (!otherFields.length) return null
      const rules = field.statusRules ?? []
      const updateRule = (idx: number, patch: Partial<{ field: string; op: CardFilterOp; value: number | string; label: string }>) => {
        const next = rules.map((rule, i) => i === idx ? { ...rule, ...patch } : rule)
        onChange({ ...field, statusRules: next })
      }
      return <div className="form-stack">
        <label className="check">
          <input type="checkbox" checked={rules.length > 0} onChange={event => {
            if (!event.target.checked) onChange({ ...field, statusRules: undefined, statusDefault: undefined })
            else {
              const first = otherFields[0]
              onChange({ ...field, statusRules: [{ field: first.id, op: isNumericUnit(first.unit) ? 'gt' : 'eq', value: isNumericUnit(first.unit) ? 0 : '', label: 'Ada Reject' }], statusDefault: 'Belum Selesai' })
            }
          }} />
          <strong>Status kategori bersyarat (aturan teks otomatis dari kolom lain)</strong>
        </label>
        {rules.length > 0 && <div className="form-stack mapping">
          {rules.map((rule, idx) => {
            const target = otherFields.find(item => item.id === rule.field)
            const ops: { value: CardFilterOp; label: string }[] = isNumericUnit(target?.unit)
              ? [{ value: 'gt', label: '>' }, { value: 'gte', label: '≥' }, { value: 'eq', label: '=' }, { value: 'lte', label: '≤' }, { value: 'lt', label: '<' }, { value: 'neq', label: '≠' }]
              : [{ value: 'eq', label: '=' }, { value: 'neq', label: '≠' }]
            return <div key={idx} className="form-stack">
              <div className="form-columns">
                <label>Jika kolom<Select value={rule.field} options={otherFields.map(item => ({ value: item.id, label: item.label }))} onChange={value => {
                  const nextTarget = otherFields.find(item => item.id === value)
                  updateRule(idx, { field: value, op: isNumericUnit(nextTarget?.unit) ? 'gt' : 'eq', value: isNumericUnit(nextTarget?.unit) ? 0 : '' })
                }} /></label>
                <label>Operator<Select value={rule.op} options={ops} onChange={value => updateRule(idx, { op: value as CardFilterOp })} /></label>
              </div>
              <div className="form-columns">
                <label>Nilai syarat<input value={String(rule.value)} maxLength={120} onChange={event => {
                  const raw = event.target.value
                  const parsed = isNumericUnit(target?.unit) && /^-?\d+(?:[.,]\d+)?$/.test(raw.trim()) ? Number(raw.trim().replace(',', '.')) : raw
                  updateRule(idx, { value: parsed })
                }} /></label>
                <label>Label status<input value={rule.label} maxLength={60} placeholder="mis. Approved / Ada Reject" onChange={event => updateRule(idx, { label: event.target.value })} /></label>
              </div>
              {rules.length > 1 && <button type="button" className="text-button" onClick={() => onChange({ ...field, statusRules: rules.filter((_, i) => i !== idx) })}>Hapus aturan #{idx + 1}</button>}
            </div>
          })}
          {rules.length < 8 && <button type="button" className="button subtle" onClick={() => {
            const first = otherFields[0]
            onChange({ ...field, statusRules: [...rules, { field: first.id, op: isNumericUnit(first.unit) ? 'gte' : 'eq', value: first.unit === 'percent' ? 100 : 1, label: 'Approved' }] })
          }}>+ Tambah aturan status</button>}
          <label>Label bawaan (jika tidak ada aturan cocok)<input value={field.statusDefault ?? ''} maxLength={60} placeholder="mis. Belum Selesai" onChange={event => onChange({ ...field, statusDefault: event.target.value || undefined })} /></label>
          <p className="muted-text">Dievaluasi berurutan dari atas ke bawah per baris; otomatis mendukung Badge kategori berwarna & Filter kolom kategorik.</p>
        </div>}
      </div>
    })()}
    {!field.derived && !field.match && (isNumericUnit(field.unit) || field.formula) && <div className="form-stack"><label>Hitung dengan rumus (opsional)<input value={field.formula ?? ''} maxLength={256} onChange={event => { setError(''); setPreview(undefined); onChange({ ...field, formula: event.target.value || undefined }) }} placeholder="contoh: <kolom_1> * 10 atau round(<selesai> / <target> * 100)" /></label>
      {numericRefs.length > 0 && <div className="formula-chips" aria-label="Sisipkan kolom ke rumus">
        {numericRefs.map(item => <button key={item.id} type="button" className="formula-chip" onClick={() => {
          setError(''); setPreview(undefined)
          onChange({ ...field, formula: `${field.formula ? `${field.formula} ` : ''}<${item.id}>` })
        }}>&lt;{item.id}&gt; <small>{item.label}</small></button>)}
      </div>}
      {field.formula && <button type="button" className="button subtle" onClick={check}>Periksa rumus</button>}{error && <Alert>{error}</Alert>}{preview && <div className="formula-preview"><p>Kolom terkait {preview.dependencies.map(item => `<${item.label}>`).join(', ') || '—'}</p>{preview.rows.map(row => <p key={row.name}>{row.name} <b>{row.value == null ? '—' : fmt.format(row.value)}</b> {row.reason}</p>)}{!preview.rows.length && <p>Unggah data untuk melihat contoh hasil.</p>}</div>}
    </div>}
    </div>
  </details>
}

function WidgetEditor({ widget, definition, rows, onChange }: { widget: Widget; definition: Definition; rows?: number; onChange: (item: Widget) => void }) {
  const [pendingGroup, setPendingGroup] = useState<string>()
  const dataWidget = widget.type !== 'schedule' && widget.type !== 'link' && widget.type !== 'text' && widget.type !== 'day_counter'
  const isCard = widget.type === 'kpi' || widget.type === 'progress'
  const dataset = definition.datasets.find(item => item.id === widget.dataset) ?? (widget.type === 'text' || widget.type === 'schedule' || widget.type === 'link' ? definition.datasets[0] : undefined)
  const available = dataset ? activeFields(dataset).filter(field => field.public && (widget.type === 'table' || widget.type === 'text' || widget.type === 'schedule' || widget.type === 'link' || isNumericUnit(field.unit))) : []
  const choiceOptions = available.map(field => ({ value: field.id, label: field.label }))
  const multiple = widget.type === 'table' || widget.type === 'donut'
  const badgeOptions = widget.type === 'table' ? available.filter(field => field.unit === 'category' && widget.fields?.includes(field.id)) : []
  const group = widget.progressGroup
  const groupField = dataset?.fields.find(field => field.id === (pendingGroup ?? group?.field))
  const widthOptions = widgetWidths.map(width => ({
    value: width,
    label: width === 'half' && isCard ? 'Sepertiga (format lama)' : widthLabels[width],
  }))
  const appendDescription = (snippet: string) => onChange({ ...widget, description: `${widget.description ?? ''}${snippet}` })
  const appendCardFormula = (snippet: string) => onChange({ ...widget, formula: `${widget.formula ? `${widget.formula} ` : ''}${snippet}` })

  return <div className="form-stack">
    <div className="form-columns">
      <label>Judul komponen<input value={widget.title} onChange={event => onChange({ ...widget, title: event.target.value })} /></label>
      <label>Lebar di layar lebar<Select value={widget.width} options={widthOptions} onChange={value => onChange({ ...widget, width: value as Widget['width'] })} /></label>
    </div>
    {(dataWidget || widget.type === 'text') && <label>Dataset<Select value={widget.dataset ?? (widget.type === 'text' ? dataset?.id ?? '' : '')} options={[{ value: '', label: 'Pilih dataset' }, ...definition.datasets.map(d => ({ value: d.id, label: d.label }))]} onChange={value => {
      setPendingGroup(undefined)
      onChange({ ...widget, dataset: value || undefined, field: undefined, fields: [], target: undefined, formula: undefined, progressGroup: undefined, deltaFields: undefined, badgeFields: undefined, provinceFooter: widget.provinceFooter && { enabled: widget.provinceFooter.enabled, rules: {} } })
    }} /></label>}
    {widget.type === 'donut' && <p className="muted-text">Donat cocok untuk 2–{donutCategoryLimit} kategori hitungan yang saling lepas dan membentuk satu total.</p>}
    {widget.type === 'bars' && <p className="muted-text">Grafik ringkas memuat hingga {(widget.fields?.length ?? 0) ? groupedBarLimit : singleBarLimit} {dataset?.grain === 'person' ? 'orang' : 'wilayah'}.{rows != null && rows > ((widget.fields?.length ?? 0) ? groupedBarLimit : singleBarLimit) ? ` Gunakan tabel untuk melihat seluruh ${rows} baris.` : ''}</p>}
    {dataWidget && !multiple && <div className="form-columns">
      <label>Angka yang dihitung<Select value={widget.field ?? ''} options={[{ value: '', label: 'Pilih kolom' }, ...choiceOptions]} onChange={value => onChange({ ...widget, field: value || undefined })} /></label>
      <label>Dibagi dengan<Select value={widget.target ?? ''} options={[{ value: '', label: 'Nilai langsung' }, ...choiceOptions]} onChange={value => onChange({ ...widget, target: value || undefined })} /></label>
    </div>}
    {isCard && !widget.target && <div className="form-stack">
      <label className="check">
        <input type="checkbox" checked={Boolean(widget.filter)} onChange={event => {
          if (!event.target.checked) onChange({ ...widget, filter: undefined })
          else {
            const firstPublic = dataset ? activeFields(dataset).find(f => f.public) : undefined
            if (firstPublic) onChange({ ...widget, filter: { field: firstPublic.id, op: 'gte', value: firstPublic.unit === 'percent' ? 100 : 1 }, formula: undefined })
          }
        }} />
        <strong>Hitung baris yang memenuhi syarat (mis. SLS selesai 100%)</strong>
      </label>
      {widget.filter && dataset && (() => {
        const allPublic = activeFields(dataset).filter(f => f.public)
        const filterField = allPublic.find(f => f.id === widget.filter?.field)
        const filterOps: { value: CardFilterOp; label: string }[] = isNumericUnit(filterField?.unit)
          ? [{ value: 'gte', label: '≥ (lebih besar / sama dengan)' }, { value: 'gt', label: '> (lebih dari)' }, { value: 'eq', label: '= (sama dengan)' }, { value: 'lte', label: '≤ (kurang / sama dengan)' }, { value: 'lt', label: '< (kurang dari)' }, { value: 'neq', label: '≠ (tidak sama dengan)' }]
          : [{ value: 'eq', label: '= (sama dengan teks)' }, { value: 'neq', label: '≠ (bukan teks)' }]
        return <div className="form-stack mapping">
          <div className="form-columns">
            <label>Kolom syarat<Select value={widget.filter.field} options={allPublic.map(f => ({ value: f.id, label: f.label }))} onChange={value => {
              const nextField = allPublic.find(f => f.id === value)
              onChange({ ...widget, filter: { field: value, op: isNumericUnit(nextField?.unit) ? 'gte' : 'eq', value: nextField?.unit === 'percent' ? 100 : '' } })
            }} /></label>
            <label>Operator<Select value={widget.filter.op} options={filterOps} onChange={value => onChange({ ...widget, filter: { ...widget.filter!, op: value as CardFilterOp } })} /></label>
          </div>
          <label>Nilai syarat<input value={String(widget.filter.value)} maxLength={120} placeholder={filterField?.unit === 'percent' ? '100 (untuk 100%)' : 'Nilai angka atau teks'} onChange={event => {
            const raw = event.target.value
            const parsed = isNumericUnit(filterField?.unit) && /^-?\d+(?:[.,]\d+)?$/.test(raw.trim()) ? Number(raw.trim().replace(',', '.')) : raw
            onChange({ ...widget, filter: { ...widget.filter!, value: parsed } })
          }} /></label>
          {filterField?.unit === 'percent' && <p className="muted-text">Untuk kolom persentase, isi <code>100</code> untuk syarat ≥ 100%.</p>}
        </div>
      })()}
      {!widget.filter && <>
        <label>Cara hitung kartu<Select value={widget.aggregation ?? 'auto'} options={cardAggOptions} onChange={value => onChange({ ...widget, aggregation: value === 'auto' ? undefined : value as CardAggregation })} /></label>
        <label>Rumus khusus kartu (opsional)<input value={widget.formula ?? ''} maxLength={256} placeholder="contoh: sum(<kolom_1>), stdev(<kolom_2>), variance(<kolom_2>), <kolom_1>[0]" onChange={event => onChange({ ...widget, formula: event.target.value || undefined })} /></label>
        <p className="muted-text">Mendukung <code>sum</code>, <code>mean</code>, <code>median</code>, <code>min</code>, <code>max</code>, <code>variance</code>, <code>stdev</code>, <code>count</code>, dan indeks baris <code>&lt;kolom&gt;[0]</code>.</p>
        {available.length > 0 && <div className="formula-chips" aria-label="Sisipkan rumus kartu">
          {['sum', 'mean', 'stdev', 'variance', 'min', 'max'].map(fn => <button key={fn} type="button" className="formula-chip" onClick={() => appendCardFormula(`${fn}(<${available[0].id}>)`)}>{fn}(&lt;{available[0].id}&gt;)</button>)}
          {available.slice(0, 5).map(field => <button key={field.id} type="button" className="formula-chip" onClick={() => appendCardFormula(`<${field.id}>`)}>&lt;{field.id}&gt; <small>{field.label}</small></button>)}
        </div>}
      </>}
    </div>}
    {widget.type === 'bars' && widget.field && <div className="check-grid" aria-label="Seri tambahan">{available.filter(field => field.id !== widget.field && field.unit === available.find(item => item.id === widget.field)?.unit).map(field => <label className="check" key={field.id}><input type="checkbox" checked={widget.fields?.includes(field.id) ?? false} disabled={(widget.fields?.length ?? 0) >= 3 && !widget.fields?.includes(field.id)} onChange={event => onChange({ ...widget, fields: event.target.checked ? [...(widget.fields ?? []), field.id] : widget.fields?.filter(id => id !== field.id) })} /> {field.label}</label>)}</div>}
    {multiple && <div className="check-grid">{available.filter(field => widget.type !== 'donut' || field.unit === 'count').map(field => <label key={field.id} className="check"><input type="checkbox" checked={widget.fields?.includes(field.id) ?? false} onChange={event => {
      const ids = (widget.fields ?? []).filter(id => id !== field.id)
      if (event.target.checked) ids.push(field.id)
      const nextDeltas = widget.deltaFields
        ? event.target.checked && isNumericUnit(field.unit)
          ? [...new Set([...widget.deltaFields.filter(id => ids.includes(id)), field.id])]
          : widget.deltaFields.filter(id => ids.includes(id))
        : undefined
      onChange({ ...widget, fields: ids, field: undefined, deltaFields: nextDeltas,
        badgeFields: widget.badgeFields?.filter(id => ids.includes(id)) })
    }} /> {field.label}</label>)}</div>}
    {badgeOptions.length > 0 && <fieldset className="form-stack bare-fieldset">
      <legend>Badge kategori</legend>
      <div className="check-grid">{badgeOptions.map(field => <label className="check" key={field.id}>
        <input type="checkbox" checked={widget.badgeFields?.includes(field.id) ?? false} onChange={event => {
          const current = widget.badgeFields ?? []
          const next = event.target.checked ? [...current, field.id] : current.filter(id => id !== field.id)
          onChange({ ...widget, badgeFields: next.length ? next : undefined })
        }} /> {field.label}
      </label>)}</div>
    </fieldset>}
    {widget.type === 'table' && (() => {
      const selectedNumeric = (widget.fields ?? []).map(id => available.find(field => field.id === id)).filter((field): field is Field => Boolean(field && isNumericUnit(field.unit)))
      if (!selectedNumeric.length) return null
      const activeDeltas = widget.deltaFields ?? selectedNumeric.map(field => field.id)
      return <div className="form-stack">
        <span className="muted-text">Tampilkan delta perubahan (vs hari sebelumnya) pada kolom:</span>
        <div className="check-grid">{selectedNumeric.map(field => <label key={field.id} className="check">
          <input type="checkbox" checked={activeDeltas.includes(field.id)} onChange={event => {
            const next = event.target.checked
              ? [...new Set([...activeDeltas, field.id])]
              : activeDeltas.filter(id => id !== field.id)
            onChange({ ...widget, deltaFields: next })
          }} /> {field.label}
        </label>)}</div>
      </div>
    })()}
    {widget.type === 'table' && dataset?.grain === 'person' && <div className="form-stack">
      <label>Kelompok berdasarkan progres<Select value={pendingGroup ?? group?.field ?? ''} options={[
        { value: '', label: 'Tanpa kelompok' },
        ...available.filter(field => field.unit === 'percent' || ['count', 'number'].includes(field.unit) && available.some(item => item.id !== field.id && item.unit === field.unit)).map(field => ({ value: field.id, label: field.label })),
      ]} onChange={value => {
        const field = available.find(item => item.id === value)
        if (field && field.unit !== 'percent') { setPendingGroup(field.id); return }
        setPendingGroup(undefined)
        onChange({ ...widget, progressGroup: field ? { field: field.id } : undefined })
      }} /></label>
      {groupField && groupField.unit !== 'percent' && <label>Kolom target<Select value={pendingGroup ? '' : group?.target ?? ''} options={[
        { value: '', label: 'Pilih target', disabled: true },
        ...available.filter(field => field.id !== groupField.id && field.unit === groupField.unit).map(field => ({ value: field.id, label: field.label })),
      ]} onChange={value => {
        if (!value) return
        setPendingGroup(undefined)
        onChange({ ...widget, progressGroup: { field: groupField.id, target: value } })
      }} /></label>}
    </div>}
    {widget.type === 'table' && dataset?.grain !== 'person' && <div className="form-stack"><label className="check"><input type="checkbox" checked={widget.provinceFooter?.enabled ?? false} onChange={event => onChange({ ...widget, provinceFooter: { enabled: event.target.checked, rules: widget.provinceFooter?.rules ?? {} } })} /> Tampilkan baris Provinsi Sumatera Barat</label>
      {widget.provinceFooter?.enabled && widget.fields?.map(id => {
        const field = available.find(item => item.id === id)
        const rule = widget.provinceFooter!.rules[id] ?? { op: field?.unit === 'count' ? 'sum' : 'none' }
        const update = (next: Rule) => onChange({ ...widget, provinceFooter: { enabled: true, rules: { ...widget.provinceFooter?.rules, [id]: next } } })
        const opOptions = Object.entries(aggLabels).filter(([key]) => (isNumericUnit(field?.unit) || ['none', 'count', 'mode', 'reportedValue'].includes(key)) && (key !== 'formula' || field?.formula)).map(([key, label]) => ({ value: key, label }))
        return <div className="form-columns" key={id}><label>{field?.label ?? id}<Select value={rule.op} options={opOptions} onChange={value => update({ op: value as Rule['op'] })} /></label>
          {['ratioOfSums', 'weightedMean', 'difference'].includes(rule.op) && <><label>Kolom nilai<Select value={rule.numerator ?? ''} options={[{ value: '', label: 'Pilih' }, ...choiceOptions]} onChange={value => update({ ...rule, numerator: value || undefined })} /></label><label>Kolom pembagi atau bobot<Select value={rule.denominator ?? ''} options={[{ value: '', label: 'Pilih' }, ...choiceOptions]} onChange={value => update({ ...rule, denominator: value || undefined })} /></label></>}</div>
      })}</div>}
    {widget.type === 'day_counter' && (() => {
      const cfg = widget.dayCounter ?? { startDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date()), prefix: 'Monitoring', unitLabel: 'Hari', startNumber: 1, mode: 'condition' as const }
      const setCfg = (patch: Partial<typeof cfg>) => onChange({ ...widget, dayCounter: { ...cfg, ...patch } })
      return <div className="form-stack">
        <div className="form-columns">
          <label>Teks label bebas<input value={cfg.prefix} maxLength={80} placeholder="mis. Monitoring, Matching PES" onChange={event => setCfg({ prefix: event.target.value || 'Monitoring' })} /></label>
          <label>Satuan hitungan<input value={cfg.unitLabel} maxLength={30} placeholder="Hari" onChange={event => setCfg({ unitLabel: event.target.value || 'Hari' })} /></label>
        </div>
        <div className="form-columns">
          <label>Tanggal mulai (Hari 1)<input type="date" value={cfg.startDate} onChange={event => event.target.value && setCfg({ startDate: event.target.value })} /></label>
          <label>Acuan pertambahan hari<Select value={cfg.mode} options={[
            { value: 'condition', label: 'Tanggal kondisi data (naik saat update)' },
            { value: 'today', label: 'Tanggal kalender hari ini (WIB)' },
          ]} onChange={value => setCfg({ mode: value as 'condition' | 'today' })} /></label>
        </div>
        <p className="muted-text">Angka hari akan bertambah otomatis (Hari 1, Hari 2, Hari 3, dst.) seiring pertambahan hari dari tanggal mulai.</p>
      </div>
    })()}
    {widget.type === 'map' && definition.datasets.length > 1 && <div className="form-stack">
      <span className="muted-text">Dataset yang ditampilkan di peta (opsional, kosongkan untuk otomatis)</span>
      <div className="check-grid">
        {definition.datasets.map(ds => {
          const checked = widget.mapDatasets?.includes(ds.id) ?? false
          return <label className="check-option" key={ds.id}>
            <input type="checkbox" checked={checked} onChange={event => {
              const current = widget.mapDatasets ?? []
              const next = event.target.checked
                ? [...current, ds.id]
                : current.filter(id => id !== ds.id)
              onChange({ ...widget, mapDatasets: next.length ? next : undefined })
            }} />
            <span>{ds.label}</span>
          </label>
        })}
      </div>
    </div>}
    {widget.type === 'link' && <label>Alamat tautan (HTTPS/HTTP)<input type="url" value={widget.url ?? ''} onChange={event => onChange({ ...widget, url: event.target.value || undefined })} /></label>}
    {['text', 'day_counter', 'link', 'schedule', 'bars', 'donut'].includes(widget.type) && <div className="form-stack">
      <label>{widget.type === 'text' ? 'Isi teks / penjelasan' : 'Keterangan'}<textarea value={widget.description ?? ''} maxLength={1000} placeholder={widget.type === 'text' ? 'Tulis penjelasan atau sisipkan data tabel, misalnya: Periode <kolom_1>[0] · Total <sum(kolom_2)>' : 'Keterangan tambahan (bisa menyisipkan <kolom>[0])'} onChange={event => onChange({ ...widget, description: event.target.value })} /></label>
      {available.length > 0 && <div className="formula-chips" aria-label="Sisipkan nilai kolom ke teks">
        <button type="button" className="formula-chip" onClick={() => appendDescription('<identitas>[0]')}>&lt;identitas&gt;[0]</button>
        {available.slice(0, 6).map(field => <button key={field.id} type="button" className="formula-chip" onClick={() => appendDescription(`<${field.id}>[0]`)}>&lt;{field.id}&gt;[0] <small>{field.label}</small></button>)}
      </div>}
    </div>}
  </div>
}
