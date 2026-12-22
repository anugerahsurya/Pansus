import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ChevronDown, MapPin, Search, ShieldAlert, Upload, UserRoundCheck, X } from 'lucide-react'
import { categoryTone } from '../../../packages/widgets/index'
import {
  accessActionLabels, allocationRoleLabels, allocationRoles, recordFieldTypeLabels, recordFieldTypes,
  type AccessAction, type Allocation, type AllocationMapping, type AllocationReview, type AllocationRole, type RecordCard, type RecordFieldType,
  type RecordSchema, type RecordsOverview, type RecordsPage, type RecordUnit,
} from '../../../packages/contracts/records'
import { roleLabels, type Role } from '../../../packages/contracts/accounts'
import { api, conditionDate, currentWib, dateTime, fmt, type DashboardDetail } from './api'
import { Alert, Loading, useAuth, useData } from './common'
import { Select } from './select'
import { PasswordInput } from './password-input'

const unitLabel = (unit: Pick<RecordUnit, 'subdistrict' | 'village' | 'name' | 'code'>) => [unit.subdistrict, unit.village, unit.name].filter(Boolean).join(' · ') || unit.code
const display = (value: RecordCard['fields'][number]['value']) => value === null || value === '' ? '—' : typeof value === 'number' ? fmt.format(value) : value

export function Badge({ value }: { value: string }) {
  return <span className="category-badge" data-tone={categoryTone(value)}>{value}</span>
}

function sendEvent(id: string, action: AccessAction, detail?: Record<string, string>) {
  void api(`/dashboards/${id}/access-events`, 'POST', { action, detail }).catch(() => {})
}

// Browsers cannot block screenshots, and Windows swallows Win+Shift+S and (on Windows 11) Print Screen
// before the page sees them. What does reach the page: the Win/Shift keydowns, and the window losing focus
// when the snipping overlay opens while the pointer is still over the page. Those signals are recorded.
function useScreenGuard(id: string, onDetect: (kind: string) => void) {
  useEffect(() => {
    let reportedAt = 0
    const report = (action: AccessAction, kind: string) => {
      const now = Date.now()
      if (now - reportedAt < 4000) return
      reportedAt = now
      sendEvent(id, action, { kind })
      onDetect(kind)
    }
    const mac = /mac|iphone|ipad/i.test(navigator.userAgent)
    const command = mac ? 'Cmd' : 'Win'
    let pointerInside = true, lastKey = '', lastKeyAt = 0, metaAt = 0, pressedAt = 0
    const keydown = (event: KeyboardEvent) => {
      const key = event.key
      const lower = key.toLowerCase()
      lastKey = key; lastKeyAt = Date.now()
      if (key === 'Meta' || key === 'OS') metaAt = lastKeyAt
      if (key === 'PrintScreen' || event.code === 'PrintScreen') report('screenshot_key', 'Tombol Print Screen')
      else if ((key === 'Shift' && event.metaKey) || ((key === 'Meta' || key === 'OS') && event.shiftKey)) report('screenshot_key', `Pintasan ${command}+Shift (tangkap layar)`)
      else if (event.metaKey && event.shiftKey && ['3', '4', '5', 's'].includes(lower)) report('screenshot_key', `Pintasan ${command}+Shift+${lower.toUpperCase()}`)
      else if ((event.ctrlKey || event.metaKey) && lower === 'p') report('print', 'Pintasan cetak')
    }
    const keyup = (event: KeyboardEvent) => { if (event.key === 'PrintScreen' || event.code === 'PrintScreen') report('screenshot_key', 'Tombol Print Screen') }
    // Clicking a link that opens a new tab also blurs the window; that is not a capture.
    const blur = () => {
      const at = Date.now()
      if (at - pressedAt < 1500) return
      window.setTimeout(() => {
        if (document.visibilityState !== 'visible' || !pointerInside || document.hasFocus()) return
        if (at - metaAt < 2000) report('screenshot_key', `Pintasan tombol ${command} (Snipping Tool/Game Bar)`)
        else if (at - lastKeyAt > 1200 || lastKey === 'PrintScreen') report('screenshot_key', 'Dugaan tangkap layar (Print Screen/Snipping Tool)')
      }, 150)
    }
    const press = () => { pressedAt = Date.now() }
    const enter = () => { pointerInside = true }
    const leave = () => { pointerInside = false }
    const print = () => report('print', 'Dialog cetak')
    let copied = 0
    const copy = () => { if (Date.now() - copied > 10_000) { copied = Date.now(); sendEvent(id, 'copy', { kind: 'Salin teks' }) } }
    window.addEventListener('keyup', keyup, true)
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('blur', blur)
    window.addEventListener('pointerdown', press, true)
    document.documentElement.addEventListener('pointerenter', enter)
    document.documentElement.addEventListener('pointermove', enter, { passive: true })
    document.documentElement.addEventListener('pointerleave', leave)
    window.addEventListener('beforeprint', print)
    document.addEventListener('copy', copy)
    return () => {
      window.removeEventListener('keyup', keyup, true)
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('pointerdown', press, true)
      document.documentElement.removeEventListener('pointerenter', enter)
      document.documentElement.removeEventListener('pointermove', enter)
      document.documentElement.removeEventListener('pointerleave', leave)
      window.removeEventListener('beforeprint', print)
      document.removeEventListener('copy', copy)
    }
  }, [id, onDetect])
}


export function RecordsReader({ id, heading }: { id: string; heading?: ReactNode }) {
  const { user } = useAuth()
  const overview = useData<RecordsOverview>(`/dashboards/${id}/records/overview`)
  const data = overview.data
  const [entity, setEntity] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [unit, setUnit] = useState('')
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [page, setPage] = useState<RecordsPage>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(() => { try { return !sessionStorage.getItem('pansus-rahasia:' + id) } catch { return true } })
  const [warning, setWarning] = useState('')
  const noticeDialog = useRef<HTMLDialogElement>(null)
  const warningDialog = useRef<HTMLDialogElement>(null)
  const request = useRef(0)
  const current = entity || data?.root || ''
  const currentEntity = data?.entities.find(item => item.id === current)
  const masked = data?.masked ?? true

  useScreenGuard(id, useCallback((kind: string) => setWarning(kind), []))
  useEffect(() => { if (notice && data && masked) noticeDialog.current?.showModal() }, [notice, data, masked])
  useEffect(() => { if (warning) warningDialog.current?.showModal() }, [warning])
  useEffect(() => { const timer = setTimeout(() => setSearch(query.trim()), 350); return () => clearTimeout(timer) }, [query])

  const load = useCallback(async (cursor: number) => {
    if (!current) return
    const ticket = ++request.current
    setLoading(true); setError('')
    const params = new URLSearchParams({ entity: current, cursor: String(cursor) })
    if (search) params.set('q', search)
    if (unit) params.set('unit', unit)
    const active = Object.fromEntries(Object.entries(filters).filter(([, value]) => value))
    if (Object.keys(active).length) params.set('filters', JSON.stringify(active))
    try {
      const result = await api<RecordsPage>(`/dashboards/${id}/records?${params}`)
      if (ticket !== request.current) return
      setPage(previous => cursor && previous ? { ...result, rows: [...previous.rows, ...result.rows] } : result)
    } catch (failure) { if (ticket === request.current) setError((failure as Error).message) }
    finally { if (ticket === request.current) setLoading(false) }
  }, [id, current, search, unit, filters])
  useEffect(() => { void load(0) }, [load])

  const opened = useRef(new Set<string>())
  const onOpen = (row: RecordCard) => {
    const key = `${row.entity}:${row.key}`
    if (opened.current.has(key)) return
    opened.current.add(key)
    sendEvent(id, 'open_record', { entity: row.entity, key: row.key })
  }
  const activeFilters = Object.values(filters).filter(Boolean).length + (unit ? 1 : 0) + (search ? 1 : 0)
  const unitsByArea = useMemo(() => (data?.units ?? []).toSorted((a, b) => unitLabel(a).localeCompare(unitLabel(b), 'id-ID')), [data?.units])

  if (overview.loading && !data) return <Loading />
  if (overview.error) return <div className="panel state-panel"><h2>Data rincian belum dapat dibuka</h2><p>{overview.error}</p><button type="button" className="button" onClick={overview.reload}>Coba lagi</button></div>
  if (!data) return null
  return <div className="records-view">
    <header className="records-header">
      <div className="records-heading">
        {heading ?? <h1>{data.title}</h1>}
        <p>Kondisi {conditionDate(data.date)} · {data.time} WIB · {data.scope === 'all' ? `semua ${data.units.length} ${data.unitLabel}` : `${data.units.length} ${data.unitLabel} sesuai alokasi Anda`}</p>
      </div>
      {masked && <p className="records-privacy"><ShieldAlert size={16} aria-hidden="true" /> NIK dan No. KK disamarkan. Setiap akses tercatat atas nama {user?.email}.</p>}
    </header>
    {data.scope === 'none' ? <div className="panel state-panel"><h2>Belum ada wilayah untuk akun ini</h2><p>Alokasi Anda belum memuat {data.unitLabel} yang ada pada data. Hubungi admin kabupaten/kota.</p></div> : <>
      <nav className="records-tabs" aria-label="Jenis data">
        {data.entities.map(item => <button key={item.id} type="button" aria-pressed={item.id === current} onClick={() => { setEntity(item.id); setFilters({}); setPage(undefined) }}>
          {item.label}<span>{fmt.format(item.total)}</span>
        </button>)}
      </nav>
      <div className="records-toolbar">
        <label className="search records-search"><Search size={17} aria-hidden="true" />
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder={`Cari nama, ID, atau NIK lengkap ${currentEntity?.label.toLowerCase() ?? ''}`} aria-label={`Cari ${currentEntity?.label ?? 'data'}`} />
          {query && <button type="button" className="icon-plain" aria-label="Hapus pencarian" onClick={() => setQuery('')}><X size={16} /></button>}
        </label>
        {data.units.length > 1 && <Select ariaLabel={data.unitLabel} className="records-unit" value={unit} onChange={setUnit}
          options={[{ value: '', label: `Semua ${data.unitLabel} (${data.units.length})` }, ...unitsByArea.map(item => ({ value: item.code, label: `${unitLabel(item)} · ${fmt.format(item.counts[current] ?? 0)}` }))]} />}
      </div>
      {!!currentEntity?.filters.length && <div className="records-filters">
        {currentEntity.filters.map(filter => <fieldset key={filter.column} className="chip-group">
          <legend>{filter.label}</legend>
          <div>{filter.values.slice(0, 8).map(option => {
            const selected = filters[filter.column] === option.value
            return <button key={option.value} type="button" className="chip" aria-pressed={selected} onClick={() => setFilters(currentFilters => ({ ...currentFilters, [filter.column]: selected ? '' : option.value }))}>
              <span className="chip-dot" data-tone={categoryTone(option.value)} aria-hidden="true" />{option.value}<span className="chip-count">{fmt.format(option.count)}</span>
            </button>
          })}</div>
        </fieldset>)}
      </div>}
      <div className="records-status" role="status">
        {page && <span>{page.total ? `Menampilkan ${fmt.format(page.rows.length)} dari ${fmt.format(page.total)} ${currentEntity?.label.toLowerCase()}` : ''}</span>}
        {activeFilters > 0 && <button type="button" className="text-button" onClick={() => { setQuery(''); setUnit(''); setFilters({}) }}>Hapus {activeFilters} filter</button>}
      </div>
      {error && <Alert>{error}</Alert>}
      {page && !page.rows.length && !loading && <div className="panel state-panel"><h2>Tidak ada {currentEntity?.label.toLowerCase()} yang cocok</h2>
        <p>{search ? 'Periksa ejaan atau gunakan NIK lengkap 16 digit.' : 'Ubah filter untuk melihat baris lain.'}</p></div>}
      {page && !!page.rows.length && <ul className="record-list">{page.rows.map(row => <RecordItem key={row.key} row={row} onOpen={onOpen} />)}</ul>}
      {page?.nextCursor != null && <button type="button" className="button records-more" disabled={loading} onClick={() => void load(page.nextCursor!)}>{loading ? 'Memuat…' : `Muat ${Math.min(20, page.total - page.rows.length)} berikutnya`}</button>}
      {!page && loading && <Loading />}
    </>}
    <dialog ref={noticeDialog} className="csv-progress-dialog records-dialog" aria-labelledby={`rahasia-${id}`} onCancel={event => event.preventDefault()}>
      <div className="form-stack">
        <h2 id={`rahasia-${id}`}>Data ini bersifat rahasia</h2>
        <p>Halaman ini memuat data individu untuk keperluan tugas lapangan. Jangan mengambil tangkapan layar, memotret layar, atau membagikan isinya.</p>
        <p>Setiap pembukaan, pencarian, dan tangkapan layar yang terdeteksi tercatat atas nama <strong>{user?.email}</strong> dan dapat dilihat admin.</p>
        <div className="actions"><button type="button" className="button primary" onClick={() => {
          try { sessionStorage.setItem('pansus-rahasia:' + id, '1') } catch { /* Storage can be blocked. */ }
          sendEvent(id, 'notice_ack')
          noticeDialog.current?.close(); setNotice(false)
        }}>Saya mengerti</button></div>
      </div>
    </dialog>
    <dialog ref={warningDialog} className="csv-progress-dialog records-dialog" aria-labelledby={`peringatan-${id}`} onClose={() => setWarning('')}>
      <div className="form-stack">
        <h2 id={`peringatan-${id}`}>Tangkapan layar tidak diizinkan</h2>
        <p>{warning} terdeteksi dan sudah tercatat di log akses atas nama {user?.email}. Hapus gambar yang terlanjur tersimpan.</p>
        <div className="actions"><button type="button" className="button primary" onClick={() => warningDialog.current?.close()}>Tutup</button></div>
      </div>
    </dialog>
  </div>
}

// "lat, long" in any text column, optionally wrapped in quotes as exported spreadsheets often do.
function coordinates(value: RecordCard['fields'][number]['value']) {
  if (typeof value !== 'string') return null
  const match = value.trim().replace(/^['"`]+|['"`]+$/g, '').match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)$/)
  if (!match) return null
  const lat = Number(match[1]), lng = Number(match[2])
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null
  return { lat: match[1], lng: match[2] }
}

function Coordinates({ lat, lng }: { lat: string; lng: string }) {
  return <span className="coordinate-value">
    <span>{lat}, {lng}</span>
    <a className="button subtle maps-link" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`} target="_blank" rel="noopener noreferrer"
      aria-label={`Buka koordinat ${lat}, ${lng} di Google Maps`}><MapPin size={15} aria-hidden="true" /> Buka di Google Maps</a>
  </span>
}

function Facts({ fields }: { fields: RecordCard['fields'] }) {
  if (!fields.length) return null
  return <dl className="record-facts">{fields.map(field => {
    const point = field.type === 'text' ? coordinates(field.value) : null
    return <div key={field.label} className={point ? 'is-coordinate' : undefined}>
      <dt>{field.label}</dt>
      <dd>{field.type === 'category' && field.value !== null && field.value !== '' ? <Badge value={String(field.value)} />
        : field.type === 'masked' ? <span className="masked-value">{display(field.value)}</span>
        : point ? <Coordinates {...point} /> : display(field.value)}</dd>
    </div>
  })}</dl>
}

function linkSummary(row: RecordCard) {
  const counts = new Map<string, number>()
  for (const group of row.links) for (const item of group.rows) {
    counts.set(group.label, (counts.get(group.label) ?? 0) + 1)
    for (const inner of item.links) for (const _child of inner.rows) counts.set(inner.label, (counts.get(inner.label) ?? 0) + 1)
  }
  return [...counts].map(([label, count]) => `${count} ${label.toLowerCase()}`).join(' · ')
}

function RecordItem({ row, onOpen }: { row: RecordCard; onOpen: (row: RecordCard) => void }) {
  const [open, setOpen] = useState(false)
  const badges = row.fields.filter(field => field.list && field.value !== null && field.value !== '')
  const links = linkSummary(row)
  const body = `rincian-${row.entity}-${row.key}`
  return <li className={open ? 'record-item is-open' : 'record-item'}>
    <button type="button" className="record-summary" aria-expanded={open} aria-controls={body} onClick={() => { setOpen(!open); if (!open) onOpen(row) }}>
      <span className="record-name"><span>{row.title}</span><small>{row.key}{row.subtitle ? ` · ${row.subtitle}` : ''}</small></span>
      <span className="record-badges">{badges.map(field => <Badge key={field.label} value={String(field.value)} />)}</span>
      <span className="record-count">{links || 'Tanpa keterkaitan'}</span>
      <ChevronDown className="record-chevron" size={18} aria-hidden="true" />
    </button>
    {open && <div className="record-body" id={body}>
      <Facts fields={row.fields} />
      <div className="record-groups">{row.links.filter(group => group.rows.length || !group.shownElsewhere).map(group => <section key={group.entity} className="record-group">
        <h3>{group.label} terkait <span>{group.rows.length || '—'}</span></h3>
        {group.rows.length ? <ul>{group.rows.map(item => <LinkedItem key={item.key} row={item} onOpen={onOpen} />)}</ul> : <p className="record-empty">—</p>}
      </section>)}</div>
    </div>}
  </li>
}

function LinkedItem({ row, onOpen }: { row: RecordCard; onOpen: (row: RecordCard) => void }) {
  const badges = row.fields.filter(field => field.list && field.value !== null && field.value !== '')
  return <li className="linked-item">
    <div className="linked-head"><span className="record-name"><span>{row.title}</span><small>{row.key}{row.subtitle ? ` · ${row.subtitle}` : ''}</small></span>
      <span className="record-badges">{badges.map(field => <Badge key={field.label} value={String(field.value)} />)}</span></div>
    {row.links.filter(group => group.rows.length || !group.shownElsewhere).map(group => <div key={group.entity} className="linked-members">
      <h4>{group.label} <span>{group.rows.length || '—'}</span></h4>
      {group.rows.length ? <ul>{group.rows.map(member => <li key={member.key}>
        <span>{member.title}</span>{member.fields.filter(field => field.list && field.value).map(field => <Badge key={field.label} value={String(field.value)} />)}
      </li>)}</ul> : <p className="record-empty">—</p>}
    </div>)}
    <details onToggle={event => { if ((event.target as HTMLDetailsElement).open) onOpen(row) }}><summary>Atribut lengkap</summary><Facts fields={row.fields} /></details>
  </li>
}

/* Studio: upload and review the linked workbook. */
type Inspection = { schema: RecordSchema; sheets: { name: string; rows: number; columns: { header: string; samples: string[] }[] }[] }
type RecordsStatus = {
  meta: { revision: number; date: string; time: string; uploadedAt: string; file: string; schema: RecordSchema; units: RecordUnit[]; totals: Record<string, number> } | null;
  allocation: (Omit<Allocation, 'officers'> & { officers: (Allocation['officers'][number] & { account: 'ready' | 'missing' | 'other-role'; role: string | null })[] }) | null;
}

export function RecordsSetup({ detail, reload }: { detail: DashboardDetail; reload: () => void }) {
  const status = useData<RecordsStatus>(`/admin/dashboards/${detail.id}/records/status`)
  const [file, setFile] = useState<File>()
  const [inspection, setInspection] = useState<Inspection>()
  const [schema, setSchema] = useState<RecordSchema>()
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState<{ error?: boolean; text: string }>()
  const [today, now] = currentWib()
  async function inspect(selected: File) {
    setFile(selected); setInspection(undefined); setSchema(undefined); setMessage(undefined); setWorking(true)
    const body = new FormData(); body.append('file', selected)
    try { const result = await api<Inspection>(`/admin/dashboards/${detail.id}/records/inspect`, 'POST', body); setInspection(result); setSchema(result.schema) }
    catch (failure) { setMessage({ error: true, text: (failure as Error).message }) }
    finally { setWorking(false) }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || !schema) return
    const fields = new FormData(event.currentTarget)
    const body = new FormData()
    body.append('file', file); body.append('schema', JSON.stringify(schema))
    for (const key of ['date', 'time', 'password']) body.append(key, String(fields.get(key)))
    setWorking(true); setMessage(undefined)
    try {
      const result = await api<{ units: number; totals: Record<string, number> }>(`/admin/dashboards/${detail.id}/records`, 'POST', body)
      setMessage({ text: `Data rincian tersimpan: ${result.units} ${schema.unitLabel}, ${Object.entries(result.totals).map(([id, total]) => `${fmt.format(total)} ${schema.entities.find(item => item.id === id)?.label.toLowerCase()}`).join(', ')}.` })
      setInspection(undefined); setSchema(undefined); setFile(undefined)
      status.reload(); reload()
    } catch (failure) { setMessage({ error: true, text: (failure as Error).message }) }
    finally { setWorking(false) }
  }
  const updateEntity = (index: number, change: Partial<RecordSchema['entities'][number]>) => setSchema(current => current && { ...current, entities: current.entities.map((entity, position) => position === index ? { ...entity, ...change } : entity) })
  const meta = status.data?.meta
  return <div className="records-setup">
    {message && <Alert tone={message.error ? 'error' : 'success'}>{message.text}</Alert>}
    <section className="panel studio-panel">
      <div className="panel-heading"><div><h2>Data rincian aktif</h2><p>Satu workbook dengan beberapa lembar yang saling terhubung lewat kolom ID.</p></div></div>
      {status.loading && !status.data ? <Loading /> : meta ? <dl className="summary-list">
        <div><dt>Berkas</dt><dd>{meta.file}</dd></div>
        <div><dt>Kondisi</dt><dd>{conditionDate(meta.date)} · {meta.time} WIB</dd></div>
        <div><dt>Diunggah</dt><dd>{dateTime(meta.uploadedAt)}</dd></div>
        <div><dt>Cakupan</dt><dd>{fmt.format(meta.units.length)} {meta.schema.unitLabel}</dd></div>
        {meta.schema.entities.map(entity => <div key={entity.id}><dt>{entity.label}</dt><dd>{fmt.format(meta.totals[entity.id] ?? 0)} baris</dd></div>)}
      </dl> : <p className="empty-inline">Belum ada data rincian. Unggah workbook untuk memulai.</p>}
    </section>
    <section className="panel studio-panel">
      <div className="panel-heading"><div><h2>{meta ? 'Ganti data rincian' : 'Unggah data rincian'}</h2><p>XLSX, XLS, atau CSV hingga 20 MB. Struktur diperiksa dulu sebelum disimpan.</p></div></div>
      <label className="file-drop"><Upload size={18} aria-hidden="true" /><span>{file ? file.name : 'Pilih workbook'}</span>
        <input type="file" accept=".xlsx,.xls,.csv" disabled={working} onChange={event => { const selected = event.target.files?.[0]; if (selected) void inspect(selected); event.target.value = '' }} /></label>
      {working && !schema && <p className="muted-text">Memeriksa struktur workbook…</p>}
    </section>
    {schema && inspection && <form className="panel studio-panel wide records-schema" onSubmit={save}>
      <div className="panel-heading"><div><h2>Tinjau struktur</h2><p>Periksa entitas, kolom judul, dan tipe tiap kolom. Kolom kategori tampil sebagai badge dan dapat dipakai sebagai filter.</p></div></div>
      <div className="form-grid">
        <label>Daftar utama<Select value={schema.root} options={schema.entities.map(entity => ({ value: entity.id, label: entity.label }))} onChange={root => setSchema({ ...schema, root })} /></label>
        <label>Nama satuan wilayah<input value={schema.unitLabel} maxLength={40} onChange={event => setSchema({ ...schema, unitLabel: event.target.value })} /></label>
      </div>
      {schema.entities.map((entity, index) => {
        const sheet = inspection.sheets.find(item => item.name === entity.sheet)
        const columns = (sheet?.columns ?? []).map(column => ({ value: column.header, label: column.header }))
        return <details key={entity.id} className="schema-entity" open={index === 0}>
          <summary><span>{entity.label}</span><small>Lembar {entity.sheet} · {fmt.format(sheet?.rows ?? 0)} baris · kunci {entity.key}{entity.unit ? ` · wilayah ${entity.unit}` : ' · tanpa kolom wilayah'}</small></summary>
          <div className="form-grid">
            <label>Nama tampilan<input value={entity.label} maxLength={60} onChange={event => updateEntity(index, { label: event.target.value })} /></label>
            <label>Kolom judul<Select value={entity.title[0]} options={columns} onChange={value => updateEntity(index, { title: [value, ...entity.title.slice(1).filter(item => item !== value)] })} /></label>
            <label>Judul cadangan<Select value={entity.title[1] ?? ''} options={[{ value: '', label: 'Tidak ada' }, ...columns]} onChange={value => updateEntity(index, { title: [entity.title[0], ...(value ? [value] : [])] })} /></label>
            <label>Kolom wilayah (16 digit)<Select value={entity.unit ?? ''} options={[{ value: '', label: 'Tidak ada' }, ...columns]} onChange={value => updateEntity(index, { unit: value || undefined })} /></label>
          </div>
          {!!entity.links.length && <p className="schema-links">Terhubung ke {entity.links.map(link => `${schema.entities.find(item => item.id === link.entity)?.label} (kolom ${link.column})`).join(', ')}.</p>}
          <div className="table-scroll schema-table" role="region" aria-label={`Kolom ${entity.label}`} tabIndex={0}><table>
            <thead><tr><th scope="col">Kolom</th><th scope="col">Label</th><th scope="col">Tipe</th><th scope="col">Di baris</th><th scope="col">Filter</th><th scope="col">Contoh isi</th></tr></thead>
            <tbody>{entity.fields.map((field, position) => {
              const update = (change: Partial<typeof field>) => updateEntity(index, { fields: entity.fields.map((item, at) => at === position ? { ...item, ...change } : item) })
              const samples = sheet?.columns.find(column => column.header === field.column)?.samples ?? []
              return <tr key={field.column}>
                <th scope="row">{field.column}</th>
                <td><input aria-label={`Label ${field.column}`} value={field.label} maxLength={100} onChange={event => update({ label: event.target.value })} /></td>
                <td><Select ariaLabel={`Tipe ${field.column}`} value={field.type} options={recordFieldTypes.map(type => ({ value: type, label: recordFieldTypeLabels[type] }))} onChange={value => update({ type: value as RecordFieldType, list: value === 'category' ? field.list : false, summary: value === 'category' ? field.summary : false })} /></td>
                <td><input type="checkbox" aria-label={`Tampilkan ${field.column} di baris`} checked={field.list} disabled={field.type !== 'category'} onChange={event => update({ list: event.target.checked })} /></td>
                <td><input type="checkbox" aria-label={`Jadikan ${field.column} filter`} checked={field.summary} disabled={field.type !== 'category'} onChange={event => update({ summary: event.target.checked })} /></td>
                <td className="schema-samples">{field.type === 'masked' ? 'Disamarkan untuk petugas' : samples.join(' · ') || '—'}</td>
              </tr>
            })}</tbody>
          </table></div>
        </details>
      })}
      <div className="form-grid">
        <label>Tanggal kondisi<input type="date" name="date" required defaultValue={today} /></label>
        <label>Jam kondisi (WIB)<input type="time" name="time" required defaultValue={now} /></label>
        <label>Kata sandi akun<PasswordInput name="password" required autoComplete="current-password" maxLength={200} /></label>
      </div>
      <div className="actions"><button className="button primary" disabled={working}>{working ? 'Menyimpan…' : 'Simpan data rincian'}</button>
        <button type="button" className="button subtle" disabled={working} onClick={() => { setInspection(undefined); setSchema(undefined); setFile(undefined) }}>Batal</button></div>
    </form>}
  </div>
}

/* Studio: allocate Sub-SLS to field officers from an uploaded table. */
const accountLabels = { ready: 'Akun petugas siap', missing: 'Akun belum ada', 'other-role': 'Akun dengan role lain', 'invalid-email': 'Email tidak valid' } as const
const accountTones = { ready: 'success', missing: 'warning', 'other-role': '0', 'invalid-email': 'danger' } as const

export function AllocationPanel({ detail }: { detail: DashboardDetail }) {
  const status = useData<RecordsStatus>(`/admin/dashboards/${detail.id}/records/status`)
  const [file, setFile] = useState<File>()
  const [review, setReview] = useState<AllocationReview>()
  const [mapping, setMapping] = useState<Partial<AllocationMapping>>({})
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState<{ error?: boolean; text: string }>()
  const [showAll, setShowAll] = useState(false)
  async function check(selected: File, nextMapping: Partial<AllocationMapping>) {
    setWorking(true); setMessage(undefined)
    const body = new FormData(); body.append('file', selected); body.append('mapping', JSON.stringify(nextMapping))
    try { const result = await api<AllocationReview>(`/admin/dashboards/${detail.id}/allocation/review`, 'POST', body); setReview(result); setMapping(result.mapping) }
    catch (failure) { setMessage({ error: true, text: (failure as Error).message }) }
    finally { setWorking(false) }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file) return
    const fields = new FormData(event.currentTarget)
    const body = new FormData()
    body.append('file', file); body.append('mapping', JSON.stringify(mapping)); body.append('password', String(fields.get('password')))
    const fresh = String(fields.get('newPassword') ?? '')
    if (fresh) body.append('newPassword', fresh)
    setWorking(true); setMessage(undefined)
    try {
      const result = await api<{ officers: number; created: number; skipped: number }>(`/admin/dashboards/${detail.id}/allocation`, 'POST', body)
      setMessage({ text: `Alokasi tersimpan untuk ${result.officers} petugas.${result.created ? ` ${result.created} akun petugas baru dibuat.` : ''}${result.skipped ? ` ${result.skipped} baris dilewati karena wilayah atau email tidak valid.` : ''}` })
      setReview(undefined); setFile(undefined); status.reload()
    } catch (failure) { setMessage({ error: true, text: (failure as Error).message }) }
    finally { setWorking(false) }
  }
  async function remove(email: string) {
    if (!window.confirm(`Cabut seluruh alokasi untuk ${email}?`)) return
    try { await api(`/admin/dashboards/${detail.id}/allocation/${encodeURIComponent(email)}`, 'DELETE'); status.reload() }
    catch (failure) { setMessage({ error: true, text: (failure as Error).message }) }
  }
  const allocation = status.data?.allocation
  const units = new Map((status.data?.meta?.units ?? []).map(unit => [unit.code, unit]))
  const missing = review?.officers.filter(officer => officer.account === 'missing' && officer.units > 0) ?? []
  const rows = review ? showAll ? review.rows : review.rows.filter(row => row.problem || row.account !== 'ready').concat(review.rows.filter(row => !row.problem && row.account === 'ready')).slice(0, 40) : []
  return <div className="records-setup">
    {message && <Alert tone={message.error ? 'error' : 'success'}>{message.text}</Alert>}
    {!status.data?.meta && !status.loading && <Alert tone="info">Unggah data rincian lebih dulu. Alokasi tetap bisa disimpan, tetapi nama Sub-SLS baru tampil setelah data rincian tersedia.</Alert>}
    <section className="panel studio-panel wide">
      <div className="panel-heading"><div><h2>Petugas dan wilayah tugas</h2><p>Setiap petugas hanya dapat membuka {status.data?.meta?.schema.unitLabel ?? 'Sub-SLS'} yang dialokasikan kepadanya.</p></div></div>
      {status.loading && !status.data ? <Loading /> : allocation?.officers.length ? <div className="table-scroll" role="region" aria-label="Alokasi petugas" tabIndex={0}><table className="plain-table">
        <thead><tr><th scope="col">Petugas</th><th scope="col">Akun</th><th scope="col" className="num">Sub-SLS</th><th scope="col">Wilayah</th><th scope="col"><span className="sr-only">Tindakan</span></th></tr></thead>
        <tbody>{allocation.officers.map(officer => <tr key={officer.email}>
          <th scope="row"><span className="stacked"><span>{officer.name}</span><small>{officer.email}</small></span></th>
          <td><span className="category-badge" data-tone={accountTones[officer.account]}>{officer.account === 'other-role' ? officer.role : accountLabels[officer.account]}</span></td>
          <td className="num">{officer.units.length}</td>
          <td className="wrap-cell">{officer.units.slice(0, 3).map(code => units.get(code) ? unitLabel(units.get(code)!) : code).join('; ')}{officer.units.length > 3 && ` dan ${officer.units.length - 3} lainnya`}</td>
          <td><button type="button" className="button subtle danger-text" onClick={() => void remove(officer.email)}>Cabut</button></td>
        </tr>)}</tbody>
      </table><p className="muted-text table-caption">Revisi {allocation.revision} · diperbarui {dateTime(allocation.updatedAt)} dari {allocation.file}</p></div>
        : <p className="empty-inline">Belum ada alokasi. Unggah tabel alokasi di bawah.</p>}
    </section>
    <section className="panel studio-panel wide">
      <div className="panel-heading"><div><h2>Unggah tabel alokasi</h2><p>Satu baris per Sub-SLS. Kolom wilayah, nama mitra, dan email mitra dikenali otomatis dan dapat Anda ubah.</p></div></div>
      <label className="file-drop"><Upload size={18} aria-hidden="true" /><span>{file ? file.name : 'Pilih berkas alokasi (XLSX/CSV)'}</span>
        <input type="file" accept=".xlsx,.xls,.csv" disabled={working} onChange={event => { const selected = event.target.files?.[0]; if (selected) { setFile(selected); void check(selected, {}) } event.target.value = '' }} /></label>
      {review && file && <form className="form-stack" onSubmit={save}>
        <fieldset className="mapping-grid"><legend>Kolom pada berkas</legend>
          {review.sheets.length > 1 && <label>Lembar<Select value={review.sheet} options={review.sheets.map(sheet => ({ value: sheet, label: sheet }))} onChange={sheet => void check(file, { sheet })} /></label>}
          {allocationRoles.map((role: AllocationRole) => <label key={role}>{allocationRoleLabels[role]}
            <Select value={mapping.columns?.[role] === undefined ? '' : String(mapping.columns[role])} options={[{ value: '', label: 'Tidak dipakai' }, ...review.headers.map((header, index) => ({ value: String(index), label: header }))]}
              onChange={value => {
                const columns = { ...(mapping.columns ?? {}) }
                if (value === '') delete columns[role]; else columns[role] = Number(value)
                void check(file, { ...mapping, columns })
              }} /></label>)}
        </fieldset>
        <div className="review-summary">
          <span><b>{fmt.format(review.rows.length - review.unresolved)}</b> dari {fmt.format(review.rows.length)} baris menemukan Sub-SLS</span>
          <span><b>{review.officers.length}</b> petugas</span>
          {missing.length > 0 && <span><b>{missing.length}</b> akun belum ada</span>}
        </div>
        <div className="table-scroll" role="region" aria-label="Tinjauan alokasi" tabIndex={0}><table className="plain-table">
          <thead><tr><th scope="col" className="num">Baris</th><th scope="col">Nama mitra</th><th scope="col">Email mitra</th><th scope="col">Isi wilayah</th><th scope="col">Sub-SLS</th><th scope="col">Status</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.row}>
            <td className="num">{row.row}</td><th scope="row">{row.name || '—'}</th><td>{row.email || '—'}</td><td>{row.input || '—'}</td>
            <td className="wrap-cell">{row.unit ? <span className="stacked"><span>{row.unitName ?? 'Nama belum tersedia'}</span><small>{row.unit}</small></span> : '—'}</td>
            <td><span className="category-badge" data-tone={!row.unit || row.account === 'invalid-email' ? 'danger' : row.problem ? 'warning' : accountTones[row.account]}>{!row.unit ? 'Wilayah tidak ditemukan' : row.account === 'invalid-email' ? accountLabels[row.account] : row.problem ? 'Belum ada di data' : accountLabels[row.account]}</span></td>
          </tr>)}</tbody>
        </table></div>
        {review.rows.length > 40 && <button type="button" className="text-button" onClick={() => setShowAll(!showAll)}>{showAll ? 'Tampilkan 40 baris pertama' : `Tampilkan semua ${review.rows.length} baris`}</button>}
        <div className="form-grid">
          {missing.length > 0 && <label>Kata sandi awal untuk {missing.length} akun petugas baru<PasswordInput name="newPassword" minLength={12} maxLength={200} autoComplete="new-password" placeholder="Kosongkan jika akun dibuat nanti" /></label>}
          <label>Kata sandi akun Anda<PasswordInput name="password" required maxLength={200} autoComplete="current-password" /></label>
        </div>
        <div className="actions"><button className="button primary" disabled={working}>{working ? 'Menyimpan…' : 'Simpan alokasi'}</button>
          <button type="button" className="button subtle" onClick={() => { setReview(undefined); setFile(undefined) }}>Batal</button></div>
      </form>}
    </section>
  </div>
}

/* Studio: access log per dashboard. */
type LogEntry = { id: string; at: string; email: string | null; role: string | null; action: AccessAction; detail?: Record<string, unknown>; ip?: string; agent?: string ; firstAt?: string; days?: number }
const alarming = new Set<AccessAction>(['screenshot_key', 'print', 'copy'])
function describe(entry: LogEntry) {
  const detail = entry.detail ?? {}
  const parts = [detail.kind, detail.q && `kata kunci "${detail.q}"`, detail.unit && `Sub-SLS ${detail.unit}`, detail.key && `${detail.entity ?? ''} ${detail.key}`.trim(),
    detail.filters && Object.keys(detail.filters as object).length ? `filter ${Object.values(detail.filters as object).join(', ')}` : '', typeof detail.results === 'number' && `${detail.results} hasil`]
  return parts.filter(Boolean).join(' · ') || '—'
}
function device(agent?: string) {
  if (!agent) return '—'
  const mobile = /Android|iPhone|iPad|Mobile/i.test(agent)
  const browser = agent.match(/(Edg|Chrome|Firefox|Safari)\/[\d.]+/)?.[1]?.replace('Edg', 'Edge') ?? 'Peramban'
  return `${mobile ? 'Ponsel' : 'Komputer'} · ${browser}`
}

export function AccessLogPanel({ id }: { id: string }) {
  const [action, setAction] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => { const timer = setTimeout(() => setSearch(query.trim()), 350); return () => clearTimeout(timer) }, [query])
  const load = useCallback(async (before?: string) => {
    setLoading(true); setError('')
    const params = new URLSearchParams()
    if (action) params.set('action', action)
    if (search) params.set('q', search)
    if (before) params.set('before', before)
    try {
      const result = await api<{ entries: LogEntry[]; nextBefore: string | null }>(`/admin/dashboards/${id}/access-logs?${params}`)
      setEntries(current => before ? [...current, ...result.entries] : result.entries); setNext(result.nextBefore)
    } catch (failure) { setError((failure as Error).message) }
    finally { setLoading(false) }
  }, [id, action, search])
  useEffect(() => { void load() }, [load])
  return <section className="panel studio-panel wide">
    <div className="panel-heading"><div><h2>Log akses</h2><p>Siapa membuka dashboard ini, apa yang dicari, dan tangkapan layar yang terdeteksi. Satu baris per akun dan aktivitas: aktivitas yang sama pada hari yang sama dicatat sekali, dan hari berikutnya memperbarui baris itu. Waktu dalam WIB.</p></div></div>
    <div className="records-toolbar">
      <label className="search records-search"><Search size={17} aria-hidden="true" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Cari email atau rincian" aria-label="Cari log" /></label>
      <Select ariaLabel="Jenis aktivitas" value={action} onChange={setAction} options={[{ value: '', label: 'Semua aktivitas' }, ...Object.entries(accessActionLabels).filter(([key]) => key !== 'login').map(([value, label]) => ({ value, label }))]} />
    </div>
    {error && <Alert>{error}</Alert>}
    {entries.length ? <div className="table-scroll" role="region" aria-label="Log akses" tabIndex={0}><table className="plain-table">
      <thead><tr><th scope="col">Terakhir</th><th scope="col">Akun</th><th scope="col">Aktivitas</th><th scope="col">Rincian</th><th scope="col">Perangkat</th></tr></thead>
      <tbody>{entries.map(entry => <tr key={entry.id} className={alarming.has(entry.action) ? 'is-alarming' : undefined}>
        <td><span className="stacked"><span>{dateTime(entry.at)}</span>{entry.firstAt && entry.firstAt !== entry.at && <small>Pertama {dateTime(entry.firstAt)} · {entry.days ?? 1} hari</small>}</span></td>
        <th scope="row"><span className="stacked"><span>{entry.email ?? 'Tanpa akun'}</span><small>{entry.role && entry.role in roleLabels ? roleLabels[entry.role as Role] : entry.role ?? ''}</small></span></th>
        <td><span className="category-badge" data-tone={alarming.has(entry.action) ? 'danger' : entry.action === 'notice_ack' ? 'success' : '0'}>{accessActionLabels[entry.action] ?? entry.action}</span></td>
        <td className="wrap-cell">{describe(entry)}</td>
        <td><span className="stacked"><span>{device(entry.agent)}</span><small>{entry.ip}</small></span></td>
      </tr>)}</tbody>
    </table></div> : !loading && <p className="empty-inline">{action || search ? 'Tidak ada aktivitas yang cocok dengan filter.' : 'Belum ada aktivitas tercatat.'}</p>}
    {loading && !entries.length && <Loading />}
    {next && <button type="button" className="button" disabled={loading} onClick={() => void load(next)}>{loading ? 'Memuat…' : 'Muat aktivitas sebelumnya'}</button>}
  </section>
}

export function ManagersPanel({ detail, onChange }: { detail: DashboardDetail; onChange: () => void }) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  async function toggle(member: string, enabled: boolean) {
    setWorking(true); setError('')
    try { await api(`/admin/dashboards/${detail.id}/managers/${member}`, 'PATCH', { enabled }); onChange() }
    catch (failure) { setError((failure as Error).message) }
    finally { setWorking(false) }
  }
  return <details className="panel studio-panel publication-options" open><summary><UserRoundCheck size={16} aria-hidden="true" /> Pengelola dashboard</summary>
    <p className="muted-text">Pengelola dapat mengunggah data, mengatur alokasi petugas, menerbitkan, dan membaca log. Anda dapat memberikan dashboard kepada role yang setara atau di bawah Anda.</p>
    {error && <Alert>{error}</Alert>}
    {detail.owner && <p className="manager-owner">Pembuat: <strong>{detail.owner.name}</strong> · {roleLabels[detail.owner.role]}</p>}
    {detail.managers.length ? detail.managers.map(member => <label className="check" key={member.id}>
      <input type="checkbox" disabled={working} checked={member.assigned} onChange={event => void toggle(member.id, event.target.checked)} />
      {member.name} <small>{roleLabels[member.role]}{member.region ? ` · ${member.region}` : ''} · {member.email}</small>
    </label>) : <p className="empty-inline">Belum ada akun Admin kab/kota atau admin lain yang dapat ditambahkan.</p>}
  </details>
}
