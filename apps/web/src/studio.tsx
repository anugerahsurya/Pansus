import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowRight, Check, CheckCircle2, ClipboardCheck, ExternalLink, Eye, FileUp, Globe, Link2, Lock, LogOut, Plus, Search, Settings, Trash2, Users } from 'lucide-react'
import type { ReleaseSummary, Visibility } from '../../../packages/contracts/index'
import { api, conditionDate, type DashboardDetail, type DashboardItem } from './api'
import { Alert, Breadcrumb, Loading, useAuth, useData } from './common'
import { Editor } from './editor'
import { UploadPanel } from './imports'
import { DraftPreview } from './preview'
import { Select } from './select'

export default function Studio() {
  const { user, setUser } = useAuth()
  const navigate = useNavigate()
  const { id } = useParams()
  const [error, setError] = useState('')
  async function logout() {
    try { await api('/auth/logout', 'POST'); setUser(null); navigate('/') }
    catch (error) { setError((error as Error).message) }
  }
  if (user === undefined) return <Loading />
  if (!user || (!user.permissions.dashboards && user.role !== 'operator')) return <>
    <Breadcrumb parts={['Studio pengelola']} /><div className="panel state-panel"><span className="metric-icon"><Lock size={22} /></span><h1>Studio pengelola</h1><p>Masuk dengan akun admin atau operator data untuk mengelola kegiatan.</p><Link className="button primary" to={`/masuk?lanjut=${encodeURIComponent(id ? `/studio/${id}` : '/studio')}`}>Masuk ke studio <ArrowRight size={16} /></Link></div>
  </>
  return <>{error && <Alert>{error}</Alert>}{id ? <Workspace id={id} key={id} /> : <DashboardList admin={user.permissions.dashboards} logout={logout} />}</>
}

function DashboardList({ admin, logout }: { admin: boolean; logout: () => void }) {
  const { data, error, loading, reload } = useData<DashboardItem[]>('/admin/dashboards')
  const [query, setQuery] = useState('')
  const [showTrash, setShowTrash] = useState(false)
  const [selected, setSelected] = useState<DashboardItem>()
  const [working, setWorking] = useState(false)
  const [actionError, setActionError] = useState('')
  const [success, setSuccess] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (selected) dialog.current?.showModal() }, [selected])

  const term = query.trim().toLowerCase().replace(/^\//, '')
  const dashboards = (data ?? []).filter(item => Boolean(item.trashedAt) === showTrash)
  const shown = dashboards.filter(item => [item.title, item.id, item.slug].some(value => value.toLowerCase().includes(term)))
  const trashCount = (data ?? []).filter(item => item.trashedAt).length
  async function move(item: DashboardItem, trashed: boolean) {
    setWorking(true); setActionError(''); setSuccess('')
    try {
      await api(`/admin/dashboards/${item.id}/trash`, 'PATCH', { trashed, expectedRevision: item.draftRevision })
      dialog.current?.close()
      setSuccess(trashed ? 'Dashboard dipindahkan ke Sampah.' : 'Dashboard dipulihkan.')
      reload()
    } catch (failure) {
      setActionError((failure as Error).message)
      reload()
    } finally { setWorking(false) }
  }

  return <>
    <Breadcrumb parts={['Studio pengelola']} />
    <div className="page-heading studio-page-heading"><div><h1>Studio pengelola</h1><p>Kelola draf, sumber data, dan akses laporan satker.</p></div><div className="studio-actions"><button className="button subtle" onClick={logout}><LogOut size={16} /> Keluar</button>{admin && <Link to="/template" className="button primary"><Plus size={17} /> Buat dashboard</Link>}</div></div>
    {loading && !data && <Loading />}{error && <Alert>{error} <button className="text-button" onClick={reload}>Coba lagi</button></Alert>}
    {success && <Alert tone="success">{success}</Alert>}{actionError && !selected && <Alert>{actionError}</Alert>}
    {data && <>
      <div className="studio-toolbar">
        {!!data.length && <label className="search"><Search size={18} aria-hidden="true" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Cari nama dashboard atau ID…" aria-label="Cari dashboard" /></label>}
        {admin && <div className="studio-actions" role="group" aria-label="Daftar dashboard"><button type="button" className="button" aria-pressed={!showTrash} onClick={() => setShowTrash(false)}>Dashboard</button><button type="button" className="button" aria-pressed={showTrash} onClick={() => setShowTrash(true)}><Trash2 size={16} aria-hidden="true" /> Sampah{trashCount ? ` (${trashCount})` : ''}</button></div>}
      </div>
      {!shown.length && <div className="panel state-panel"><h2>{term && dashboards.length ? 'Dashboard tidak ditemukan' : showTrash ? 'Sampah kosong' : 'Belum ada dashboard'}</h2></div>}
      {!!shown.length && <ul className="panel studio-list">{shown.map(item => {
        const name = <span className="studio-list-name"><b>{item.title}</b><small><code>ID {item.id}</code></small><small>{item.archivedAt ? 'Diarsipkan' : item.activeRelease ? accessLabels[item.visibility] : 'Draf'}{item.activityStatus === 'closed' ? ' · Selesai' : ''}{item.activeRelease && ` · /${item.slug}`}</small></span>
        return <li className="studio-list-row" key={item.id}>
          {showTrash ? <div className="studio-list-item">{name}</div> : <Link className="studio-list-item" to={`/studio/${item.id}`}><span className="metric-icon"><ClipboardCheck size={20} /></span>{name}<ArrowRight size={18} aria-hidden="true" /></Link>}
          {admin && (showTrash ? <button type="button" className="button" aria-label={`Pulihkan ${item.title}, ID ${item.id}`} disabled={working || loading} onClick={() => void move(item, false)}>Pulihkan</button> :
            <button type="button" className="button subtle danger-text" aria-label={`Hapus ${item.title}, ID ${item.id}`} disabled={loading} onClick={() => { setActionError(''); setSelected(item) }}><Trash2 size={16} aria-hidden="true" /> Hapus</button>)}
        </li>
      })}</ul>}
    </>}
    <dialog ref={dialog} className="csv-progress-dialog" aria-labelledby="trash-dashboard-title" onCancel={event => { if (working) event.preventDefault() }} onClose={() => { setSelected(undefined); setActionError('') }}>
      {selected && <div className="form-stack">
        <h2 id="trash-dashboard-title">Hapus dashboard?</h2>
        <p><strong>{selected.title}</strong><br /><code>ID {selected.id}</code></p>
        <p>Dashboard dipindahkan ke Sampah dan tautan pembacanya berhenti berlaku. Anda bisa memulihkannya dari Studio.</p>
        {actionError && <Alert>{actionError}</Alert>}
        <div className="actions"><button type="button" className="button" disabled={working} onClick={() => dialog.current?.close()}>Batal</button><button type="button" className="button danger-text" disabled={working || loading} onClick={() => void move(data?.find(item => item.id === selected.id) ?? selected, true)}>{working ? 'Memindahkan…' : 'Pindahkan ke Sampah'}</button></div>
      </div>}
    </dialog>
  </>
}

const accessLabels: Record<Visibility, string> = { public: 'Publik di katalog', direct: 'Tautan langsung tanpa login', link: 'Tautan berbagi berkode', invite: 'Hanya orang yang diundang' }
function WorkflowTree({ detail, tab, onSelect }: { detail: DashboardDetail; tab: string; onSelect: (tab: string) => void }) {
  const hasRealData = Boolean(detail.preview && !detail.preview.demo)
  const hasDesign = detail.draft.widgets.length > 0 && (detail.draftRevision > 1 || detail.draft.title !== 'Dashboard baru')
  const isPublished = Boolean(detail.activeRelease && !detail.archivedAt)
  const steps = detail.canManage ? [
    { id: 'data', label: '1. Unggah & periksa data', done: hasRealData, meta: hasRealData ? `Data masuk · ${conditionDate(detail.preview!.condition.date)}` : 'Belum ada data kegiatan' },
    { id: 'editor', label: '2. Susun & poles tampilan', done: hasDesign, meta: `${detail.draft.widgets.length} komponen` },
    { id: 'preview', label: '3. Pratinjau hasil', done: hasRealData && detail.draft.widgets.length > 0, meta: hasRealData ? 'Siap ditinjau' : 'Menunggu data' },
    { id: 'access', label: '4. Terbitkan & bagikan', done: isPublished, meta: isPublished ? `Terbit · /${detail.slug}` : 'Belum diterbitkan' },
  ] : [
    { id: 'data', label: '1. Unggah & periksa data', done: hasRealData, meta: hasRealData ? `Data masuk · ${conditionDate(detail.preview!.condition.date)}` : 'Belum ada data kegiatan' },
    { id: 'preview', label: '2. Pratinjau hasil', done: hasRealData, meta: hasRealData ? 'Siap ditinjau' : 'Menunggu data' },
  ]
  return <ol className="workflow-tree" aria-label="Progres tahapan penerbitan">
    {steps.map((step, index) => {
      const current = tab === step.id
      return <li key={step.id} className="workflow-step" data-done={step.done || undefined} data-current={current || undefined}>
        <button type="button" className="workflow-node" onClick={() => onSelect(step.id)} aria-current={current ? 'step' : undefined}>
          <span className="workflow-dot" aria-hidden="true">{step.done ? <Check size={13} /> : index + 1}</span>
          <span className="workflow-copy"><b>{step.label}</b><small>{step.meta}</small></span>
        </button>
      </li>
    })}
  </ol>
}

function Workspace({ id }: { id: string }) {
  const [query, setQuery] = useSearchParams()
  const [editorPending, setEditorPending] = useState(false)
  const { data, error, loading, reload } = useData<DashboardDetail>(`/admin/dashboards/${id}`)
  const tab = query.get('tab') ?? (data?.canManage ? 'editor' : 'data')
  const tabs = data?.canManage ? [ ['editor', 'Editor', Settings], ['data', 'Perbarui data', FileUp], ['preview', 'Pratinjau', Eye], ['access', 'Terbitkan & akses', Globe] ] as const : [['data', 'Perbarui data', FileUp], ['preview', 'Pratinjau', Eye]] as const
  return <>
    <Breadcrumb parts={[{ label: 'Studio pengelola', to: '/studio' }, data?.draft.title ?? 'Dashboard']} />
    {loading && !data && <Loading />}{error && <Alert>{error} <button className="text-button" onClick={reload}>Coba lagi</button></Alert>}
    {data && <>
      <div className="page-heading"><div><h1>{data.draft.title}</h1><p>{data.draft.period} · {data.archivedAt ? 'Diarsipkan' : data.activeRelease ? 'Terbit' : 'Draf'}{data.activityStatus === 'closed' && ' · Kegiatan selesai'}</p><p><code>ID {data.id}</code></p></div>
        {data.activeRelease && !data.archivedAt && <Link className="button" to={`/${data.slug}`}><ExternalLink size={16} /> Buka tautan pembaca</Link>}</div>
      <WorkflowTree detail={data} tab={tab} onSelect={route => setQuery({ tab: route })} />
      <nav className="workspace-tabs" aria-label="Langkah pengelolaan">{tabs.map(([route, label, Icon]) => <button key={route} type="button" aria-current={tab === route ? 'page' : undefined} className={tab === route ? 'selected' : ''} onClick={() => setQuery({ tab: route })}><Icon size={17} />{label}</button>)}</nav>
      <div hidden={tab !== 'editor'}>{data.canManage && <Editor detail={data} onUpdate={reload} onPendingChange={setEditorPending} active={tab === 'editor'} />}</div>
      <div hidden={tab !== 'data'}><UploadPanel detail={data} onUpdate={reload} draftPending={editorPending || loading} /></div>
      {tab === 'access' && data.canManage && <Access detail={data} reload={reload} />}
      {tab === 'preview' && <DraftPreview detail={data} />}
    </>}
  </>
}

function normalizeSlug(input: string) {
  return input.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-/, '').slice(0, 60)
}

function Access({ detail, reload }: { detail: DashboardDetail; reload: () => void }) {
  const path = `/admin/dashboards/${detail.id}`
  const [visibility, setVisibility] = useState(detail.visibility)
  const [slug, setSlug] = useState(detail.slug)
  useEffect(() => { setSlug(detail.slug) }, [detail.slug])
  const cleanSlug = slug.replace(/-+$/, '')
  const slugChanged = Boolean(cleanSlug) && cleanSlug !== detail.slug
  const personalRows = detail.draft.datasets.some(dataset => dataset.grain === 'person')
  const selectedVisibility: Visibility = personalRows && visibility === 'public' ? 'link' : visibility
  const canChangeAccess = detail.activeRelease && detail.visibility !== selectedVisibility && (!(personalRows || detail.activePersonal) || selectedVisibility !== 'public')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [working, setWorking] = useState(false)
  const [secret, setSecret] = useState('')
  const [history] = useState<ReleaseSummary[]>(detail.preview?.history ?? [])
  const [release, setRelease] = useState('')
  const [closeForm, setCloseForm] = useState(false)
  const [closingReason, setClosingReason] = useState('')
  const [archiveForm, setArchiveForm] = useState(false)
  const closed = detail.activityStatus === 'closed'
  const hasLinkGrant = detail.grants.some(grant => grant.mode === 'link')
  async function action<T>(callback: () => Promise<T>, message: string, after?: (value: T) => void) {
    setError(''); setSuccess(''); setWorking(true)
    try { const value = await callback(); setSuccess(message); after?.(value); reload() }
    catch (error) { setError((error as Error).message) }
    finally { setWorking(false) }
  }
  async function ensureShareLink(nextVisibility: Visibility) {
    if (nextVisibility !== 'link' || hasLinkGrant) return
    const result = await api<{ secret: string; slug: string }>(`${path}/grants`, 'POST', {})
    setSecret(`${location.origin}/bagikan#${result.slug}.${result.secret}`)
  }
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const email = new FormData(event.currentTarget).get('email')
    await action(() => api(`${path}/grants`, 'POST', { email }), 'Undangan tersimpan.')
  }
  const readerLink = `${location.origin}/${detail.slug}`
  return <>
    {error && <Alert>{error}</Alert>}{success && <Alert tone="success">{success}</Alert>}
    <div className="studio-grid">
      <section className="panel studio-panel"><div className="panel-heading"><span className="metric-icon"><Globe size={20} /></span><div><h2>Terbitkan dashboard</h2><p>Pilih alamat tautan ringkas dan siapa yang dapat membuka laporan.</p></div></div>
        <div className="form-stack">
        <label>Alamat tautan (endpoint)<div className="slug-input-group"><span className="slug-prefix">{location.host}/</span><input value={slug} maxLength={60} placeholder="matching-sbr" onChange={event => setSlug(normalizeSlug(event.target.value))} /></div></label>
        <p className="muted-text">Tautan ringkas: <code>{location.origin}/{cleanSlug || detail.slug}</code>. Gunakan huruf kecil, angka, dan tanda hubung (-).</p>
        {slugChanged && detail.activeRelease && <button type="button" className="button" disabled={working || cleanSlug.length < 3} onClick={() => action(() => api(`${path}/slug`, 'PATCH', { slug: cleanSlug }), 'Alamat tautan diperbarui.')}>Simpan alamat tautan</button>}
        <label>Hak baca<Select value={selectedVisibility} options={Object.entries(accessLabels).filter(([key]) => !personalRows || key !== 'public').map(([key, name]) => ({ value: key, label: name }))} onChange={value => setVisibility(value as Visibility)} /></label>
        <p className="muted-text">{selectedVisibility === 'public' ? 'Siapa pun dapat membuka dashboard. Pembaca yang masuk juga dapat menemukannya di katalog.' : selectedVisibility === 'direct' ? 'Siapa pun yang mengetahui alamat pendek ini dapat melihat data yang ditampilkan tanpa login. Di katalog, dashboard hanya terlihat bagi pengelolanya.' : selectedVisibility === 'link' ? 'Pembaca membuka tautan berbagi berkode untuk mendapat akses tanpa login.' : 'Pembaca yang diundang dapat menemukan dashboard di katalog setelah masuk dengan email undangan.'}</p>
        <div className="actions"><button className="button primary" disabled={working || !detail.preview || detail.preview.demo || cleanSlug.length < 3} onClick={() => action(async () => {
          await api(`${path}/publish`, 'POST', { expectedRevision: detail.draftRevision, visibility: selectedVisibility, slug: cleanSlug })
          await ensureShareLink(selectedVisibility)
        }, 'Dashboard terbit.')}><CheckCircle2 size={16} /> {detail.archivedAt ? 'Terbitkan kembali' : detail.activeRelease ? 'Terbitkan perubahan draf' : 'Terbitkan dashboard'}</button>{canChangeAccess && <button className="button" disabled={working} onClick={() => action(async () => {
          await api(`${path}/access`, 'PATCH', { visibility: selectedVisibility })
          await ensureShareLink(selectedVisibility)
        }, 'Hak baca diperbarui.')}>Ubah hak baca</button>}</div>
        {(!detail.preview || detail.preview.demo) && <Alert tone="info">Terapkan berkas kegiatan untuk mengganti data contoh sebelum menerbitkan.</Alert>}
        {detail.activeRelease && !detail.archivedAt && <>
          {detail.visibility === 'link' && secret && <label>Tautan berbagi (bisa dibuka siapa saja)<input value={secret} readOnly onFocus={event => event.target.select()} /></label>}
          <label>{detail.visibility === 'link' ? 'Tautan pembaca (pengelola / penerima sesi aktif)' : 'Tautan pembaca'}<input value={readerLink} readOnly onFocus={event => event.target.select()} /></label>
          <button className="button subtle" onClick={() => setArchiveForm(!archiveForm)}>Arsipkan dashboard</button>
          {archiveForm && <><Alert tone="info">Dashboard sementara disembunyikan dari katalog dan pembaca. Rilis tersimpan di Studio.</Alert><button className="button" disabled={working} onClick={() => action(() => api(`${path}/archive`, 'POST', { expectedRevision: detail.draftRevision }), 'Dashboard diarsipkan.', () => setArchiveForm(false))}>Konfirmasi pengarsipan</button></>}</>}</div>
      </section>
      <section className="panel studio-panel"><div className="panel-heading"><span className="metric-icon blue-icon"><Link2 size={20} /></span><div><h2>Izin pembaca</h2><p>Kelola tautan berbagi dan undangan email.</p></div></div>
        {detail.visibility === 'link' && detail.activeRelease && <div className="form-stack"><button className="button" disabled={working} onClick={() => action(() => api<{ secret: string; slug: string }>(`${path}/grants`, 'POST', {}), 'Tautan berbagi baru dibuat.', result => setSecret(`${location.origin}/bagikan#${result.slug}.${result.secret}`))}><Link2 size={16} /> Buat atau rotasi tautan</button>
          {secret && <label>Salin tautan berbagi<input value={secret} readOnly onFocus={event => event.target.select()} /></label>}</div>}
        <form onSubmit={invite} className="form-stack"><label>Email undangan<input type="email" name="email" required maxLength={100} placeholder="pembaca@bps.go.id" /></label><button className="button" disabled={working}>Tambah undangan</button></form>
        <div className="job-list">{detail.grants.map(grant => <div className="grant-entry" key={grant.id}><span>{grant.email || 'Tautan berbagi aktif'}</span><button className="button subtle danger-text" disabled={working} onClick={() => action(() => api(`${path}/grants/${grant.id}`, 'DELETE'), 'Izin dicabut.', () => setSecret(''))}>Cabut</button></div>)}</div>
      </section>
      <section className="panel studio-panel"><div className="panel-heading"><span className="metric-icon blue-icon"><Users size={20} /></span><div><h2>Operator data</h2><p>Tugaskan operator satker pada dashboard ini.</p></div></div>
        {detail.operators.map(operator => <label className="check" key={operator.id}><input type="checkbox" disabled={working} checked={operator.assigned} onChange={event => action(() => api(`${path}/operators/${operator.id}`, 'PATCH', { enabled: event.target.checked }), 'Penugasan diperbarui.')} /> {operator.name} <small>{operator.email}</small></label>)}
        {!detail.operators.length && <p className="empty-inline">Belum ada akun operator pada satker ini.</p>}
      </section>
      <section className="panel studio-panel"><div className="panel-heading"><span className="metric-icon"><Settings size={20} /></span><div><h2>Pengaturan kegiatan</h2><p>Kelola status operasional dan rilis yang dibuka pembaca.</p></div></div>
        {detail.canClose && <div className="form-stack"><button className="button" disabled={working} onClick={() => setCloseForm(!closeForm)}>{closed ? 'Buka kembali' : 'Tandai selesai'}</button>
          {closeForm && <form className="form-stack" onSubmit={event => { event.preventDefault(); void action(() => api(`${path}/${closed ? 'reopen' : 'close'}`, 'POST', { expectedActivityRevision: detail.activityRevision, reason: closingReason.trim() || undefined }), closed ? 'Kegiatan dibuka kembali.' : 'Kegiatan ditandai selesai.', () => { setCloseForm(false); setClosingReason('') }) }}>
            {!closed && <Alert tone="info">{detail.preview ? `Kondisi terakhir ${conditionDate(detail.preview.condition.date)} · ${detail.preview.condition.time} WIB. ` : ''}{detail.jobs.filter(job => ['ready', 'uploaded', 'validating'].includes(job.status)).length} unggahan menunggu. Laporan terbit tetap dapat dibaca.</Alert>}
            <label>Alasan {closed ? 'pembukaan kembali' : 'penutupan (opsional)'}<input value={closingReason} onChange={event => setClosingReason(event.target.value)} required={closed} minLength={3} maxLength={300} /></label><button className="button primary" disabled={working}>Konfirmasi {closed ? 'buka kembali' : 'selesai'}</button>
          </form>}
        </div>}
        {!!(detail.preview?.history ?? history).length && <div className="form-stack"><label>Pulihkan rilis<Select value={release} options={[{ value: '', label: 'Pilih kondisi dan versi' }, ...(detail.preview?.history ?? history).map(item => ({ value: item.id, label: `${conditionDate(item.date)} · ${item.time} WIB · v${item.version}` }))]} onChange={setRelease} /></label><button className="button" disabled={working || !release} onClick={() => action(() => api(`${path}/rollback`, 'POST', { releaseId: release, expectedRevision: detail.draftRevision }), 'Rilis sebelumnya dipulihkan sebagai versi baru.')}>Pulihkan rilis pilihan</button></div>}
      </section>
    </div>
  </>
}
