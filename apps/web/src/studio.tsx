import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, CheckCircle2, Database, ExternalLink, Eye, FileUp, Globe, Link2, Lock, LogOut, Plus, ScrollText, Search, Settings, Settings2, Trash2, UsersRound, type LucideIcon } from 'lucide-react'
import { initialPreviewRows } from '../../../packages/contracts/csv-analysis'
import type { Definition, ReleaseSummary, Visibility } from '../../../packages/contracts/index'
import { api, conditionDate, type DashboardDetail, type DashboardItem } from './api'
import { Alert, Breadcrumb, canOpenStudio, Loading, useAuth, useData } from './common'
import { Editor } from './editor'
import { UploadPanel } from './imports'
import type { InitialSetupPreview } from './initial-setup'
import { DraftPreview } from './preview'
import { Select } from './select'
import { AccessLogPanel, AllocationPanel, ManagersPanel, RecordsReader, RecordsSetup } from './records'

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
  if (!user || !canOpenStudio(user)) return <>
    <Breadcrumb parts={['Studio pengelola']} /><div className="panel state-panel"><span className="metric-icon"><Lock size={22} /></span><h1>Studio pengelola</h1><p>Akun ini belum memiliki izin mengelola dashboard.</p><Link className="button primary" to="/katalog">Kembali ke katalog <ArrowRight size={16} /></Link></div>
  </>
  return <>{error && <Alert>{error}</Alert>}{id ? <Workspace id={id} key={id} /> : <DashboardList admin={user.permissions.dashboards} logout={logout} />}</>
}

export function LivePreviewWindow() {
  const { id } = useParams()
  const { data, error, loading, reload } = useData<DashboardDetail>(id ? `/admin/dashboards/${id}` : '', id)
  const [liveDraft, setLiveDraft] = useState<Definition>()

  useEffect(() => {
    if (!id || typeof BroadcastChannel === 'undefined') return
    const ch = new BroadcastChannel(`pansus-live-preview:${id}`)
    ch.onmessage = event => {
      if (event.data?.type === 'draft' && event.data.definition) {
        setLiveDraft(event.data.definition as Definition)
      }
    }
    ch.postMessage({ type: 'ping' })
    return () => ch.close()
  }, [id])

  if (loading && !data) return <Loading />
  if (error) return <main className="main"><Alert>{error} <button type="button" className="text-button" onClick={reload}>Coba lagi</button></Alert></main>
  if (!data) return null
  return <main className="main live-preview-main">
    <div className="panel live-preview-bar" role="status">
      <span><strong>Pratinjau Langsung (Monitor Kedua)</strong> · Tersinkron otomatis saat Anda mengedit di Studio</span>
      <button type="button" className="button subtle" onClick={reload}>Muat ulang data</button>
    </div>
    <DraftPreview detail={data} draft={liveDraft ?? data.draft} />
  </main>
}

function DashboardList({ admin, logout }: { admin: boolean; logout: () => void }) {
  const { data, error, loading, reload } = useData<DashboardItem[]>('/admin/dashboards')
  const [query, setQuery] = useState('')
  const [showTrash, setShowTrash] = useState(false)
  const [selected, setSelected] = useState<{ items: DashboardItem[]; permanent: boolean }>()
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())
  const [working, setWorking] = useState(false)
  const [actionError, setActionError] = useState('')
  const [success, setSuccess] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (selected) dialog.current?.showModal() }, [selected])

  const term = query.trim().toLowerCase().replace(/^\//, '')
  const dashboards = (data ?? []).filter(item => Boolean(item.trashedAt) === showTrash)
  const shown = dashboards.filter(item => [item.title, item.id, item.slug].some(value => value.toLowerCase().includes(term)))
  const trashCount = (data ?? []).filter(item => item.trashedAt).length
  const selectedItems = shown.filter(item => checkedIds.has(item.id))
  const allVisibleChecked = shown.length > 0 && shown.every(item => checkedIds.has(item.id))
  const toggleCheck = (id: string) => setCheckedIds(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  async function moveMany(items: DashboardItem[], trashed: boolean) {
    setWorking(true); setActionError(''); setSuccess('')
    try {
      for (const item of items) {
        await api(`/admin/dashboards/${item.id}/trash`, 'PATCH', { trashed, expectedRevision: item.draftRevision })
      }
      dialog.current?.close()
      setCheckedIds(new Set())
      setSuccess(trashed ? `${items.length} dashboard dipindahkan ke Sampah.` : `${items.length} dashboard dipulihkan.`)
      reload()
    } catch (failure) {
      setActionError((failure as Error).message)
      reload()
    } finally { setWorking(false) }
  }
  async function removeManyPermanently(items: DashboardItem[]) {
    setWorking(true); setActionError(''); setSuccess('')
    try {
      for (const item of items) {
        await api(`/admin/dashboards/${item.id}`, 'DELETE')
      }
      dialog.current?.close()
      setCheckedIds(new Set())
      setSuccess(`${items.length} dashboard beserta seluruh data dan berkasnya berhasil dihapus permanen.`)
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
        {admin && <div className="studio-actions" role="group" aria-label="Daftar dashboard"><button type="button" className="button" aria-pressed={!showTrash} onClick={() => { setShowTrash(false); setCheckedIds(new Set()) }}>Dashboard</button><button type="button" className="button" aria-pressed={showTrash} onClick={() => { setShowTrash(true); setCheckedIds(new Set()) }}><Trash2 size={16} aria-hidden="true" /> Sampah{trashCount ? ` (${trashCount})` : ''}</button></div>}
      </div>
      {admin && selectedItems.length > 0 && <div className="panel studio-bulk-bar" role="region" aria-label="Tindakan massal">
        <span><strong>{selectedItems.length}</strong> dashboard dipilih</span>
        <div className="actions">
          {showTrash ? <>
            <button type="button" className="button" disabled={working || loading} onClick={() => void moveMany(selectedItems, false)}>Pulihkan ({selectedItems.length})</button>
            <button type="button" className="button danger-text" disabled={working || loading} onClick={() => { setActionError(''); setSelected({ items: selectedItems, permanent: true }) }}><Trash2 size={15} aria-hidden="true" /> Hapus permanen ({selectedItems.length})</button>
          </> : <button type="button" className="button danger-text" disabled={working || loading} onClick={() => { setActionError(''); setSelected({ items: selectedItems, permanent: false }) }}><Trash2 size={15} aria-hidden="true" /> Pindahkan ke Sampah ({selectedItems.length})</button>}
          <button type="button" className="text-button" onClick={() => setCheckedIds(new Set())}>Batal pilih</button>
        </div>
      </div>}
      {!shown.length && <div className="panel state-panel"><h2>{term && dashboards.length ? 'Dashboard tidak ditemukan' : showTrash ? 'Sampah kosong' : 'Belum ada dashboard'}</h2></div>}
      {!!shown.length && <div className="panel table-scroll studio-directory" role="region" aria-label="Daftar dashboard" tabIndex={0}>
        <table>
          <thead><tr>{admin && <th scope="col" className="check-col"><input type="checkbox" aria-label="Pilih semua dashboard" checked={allVisibleChecked} onChange={event => setCheckedIds(event.target.checked ? new Set(shown.map(item => item.id)) : new Set())} /></th>}<th scope="col">Dashboard</th><th scope="col">Pengelola</th><th scope="col">Status</th><th scope="col">Tindakan</th></tr></thead>
          <tbody>{shown.map(item => <tr key={item.id}>
            {admin && <td className="check-col"><input type="checkbox" aria-label={`Pilih ${item.title}`} checked={checkedIds.has(item.id)} onChange={() => toggleCheck(item.id)} /></td>}
            <th scope="row"><div className="studio-list-name"><span>{item.title}</span><small>{templateNames[item.template]}{item.activeRelease ? ` · /${item.slug}` : ''}</small><small><code>ID {item.id.slice(0, 8)}</code></small></div></th>
            <td><div className="studio-list-name"><span>{item.owner ?? '—'}</span><small>{item.region ? `Wilayah ${item.region}` : 'Satker'}{item.shared ? ' · dibagikan kepada Anda' : ''}</small></div></td>
            <td><span className="pill">{item.archivedAt ? 'Diarsipkan' : item.activeRelease ? 'Terbit' : 'Draf'}</span>
              {item.activityStatus === 'closed' && <small className="directory-meta">Kegiatan selesai</small>}
              {item.dormant && <small className="directory-meta">Data tidur (&gt;3 hari)</small>}
              {item.activeRelease && <small className="directory-meta">{accessLabels[item.visibility]}</small>}</td>
            <td><div className="actions directory-actions">
              {showTrash ? <>
                <button type="button" className="button" aria-label={`Pulihkan ${item.title}, ID ${item.id}`} disabled={working || loading} onClick={() => void moveMany([item], false)}>Pulihkan</button>
                <button type="button" className="button danger-text" aria-label={`Hapus permanen ${item.title}, ID ${item.id}`} disabled={working || loading} onClick={() => { setActionError(''); setSelected({ items: [item], permanent: true }) }}><Trash2 size={15} aria-hidden="true" /> Hapus permanen</button>
              </> :
                <><Link className="button primary" to={`/studio/${item.id}`} aria-label={`Buka ${item.title}, ID ${item.id}`}>Buka</Link>
                  {admin && <details className="directory-menu" onKeyDown={event => {
                    if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() }
                  }}><summary className="button subtle" aria-label={`Opsi ${item.title}, ID ${item.id}`}>Opsi</summary>
                    <button type="button" className="button danger-text" aria-label={`Hapus ${item.title}, ID ${item.id}`} disabled={loading} onClick={event => {
                      const menu = event.currentTarget.closest('details')
                      if (menu) { menu.open = false; menu.querySelector('summary')?.focus() }
                      setActionError(''); setSelected({ items: [item], permanent: false })
                    }}><Trash2 size={16} aria-hidden="true" /> Pindah ke Sampah</button>
                  </details>}</>}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </>}
    <dialog ref={dialog} className="csv-progress-dialog" aria-labelledby="trash-dashboard-title" onCancel={event => { if (working) event.preventDefault() }} onClose={() => { setSelected(undefined); setActionError('') }}>
      {selected && <div className="form-stack">
        <h2 id="trash-dashboard-title">{selected.permanent ? `Hapus permanen ${selected.items.length} dashboard?` : `Pindahkan ${selected.items.length} dashboard ke Sampah?`}</h2>
        <p>{selected.items.slice(0, 5).map(item => <span key={item.id}><strong>{item.title}</strong> (<code>{item.id.slice(0, 8)}</code>)<br /></span>)}{selected.items.length > 5 && <small>+{selected.items.length - 5} dashboard lainnya</small>}</p>
        <p>{selected.permanent
          ? 'Tindakan ini tidak dapat dibatalkan. Seluruh snapshot data, riwayat rilis, dan berkas unggahan akan dihapus permanen untuk menghemat ruang penyimpanan.'
          : 'Dashboard dipindahkan ke Sampah dan tautan pembacanya berhenti berlaku. Anda bisa memulihkannya atau menghapusnya permanen dari menu Sampah.'}</p>
        {actionError && <Alert>{actionError}</Alert>}
        <div className="actions"><button type="button" className="button" disabled={working} onClick={() => dialog.current?.close()}>Batal</button>
          {selected.permanent
            ? <button type="button" className="button danger-text" disabled={working || loading} onClick={() => void removeManyPermanently(selected.items)}>{working ? 'Menghapus…' : `Hapus permanen (${selected.items.length})`}</button>
            : <button type="button" className="button danger-text" disabled={working || loading} onClick={() => void moveMany(selected.items.map(s => data?.find(item => item.id === s.id) ?? s), true)}>{working ? 'Memindahkan…' : `Pindahkan ke Sampah (${selected.items.length})`}</button>}
        </div>
      </div>}
    </dialog>
  </>
}

const templateNames: Record<DashboardItem['template'], string> = { pes: 'Progres PES', susenas: 'Susenas–Seruti', assignment: 'Assignment Sub-SLS', custom: 'Susun sendiri', records: 'Data rincian berelasi' }
const accessLabels: Record<Visibility, string> = { public: 'Publik di katalog', direct: 'Tautan langsung tanpa login', link: 'Tautan berbagi berkode', invite: 'Hanya orang yang diundang' }
function Workspace({ id }: { id: string }) {
  const [query, setQuery] = useSearchParams()
  const [editorPending, setEditorPending] = useState(false)
  const [initialPreview, setInitialPreview] = useState<InitialSetupPreview>()
  const initialPreviewTitle = useRef<HTMLHeadingElement>(null)
  const currentTab = useRef<string>(undefined)
  const { data, error, loading, reload } = useData<DashboardDetail>(`/admin/dashboards/${id}`)
  const initialData = !data?.activeRelease && (!data?.preview || data.preview.demo)
  const dataLabel = initialData ? 'Unggah data awal' : 'Perbarui data'
  const records = data?.template === 'records'
  const steps: [string, string, LucideIcon][] = records
    ? [['records', 'Data rincian', Database], ['allocation', 'Alokasi petugas', UsersRound], ['preview', 'Pratinjau', Eye], ['access', 'Terbitkan & akses', Globe], ['logs', 'Log akses', ScrollText]]
    : [['data', dataLabel, FileUp], ['editor', 'Desain', Settings], ['preview', 'Pratinjau', Eye], ['access', 'Terbitkan & akses', Globe], ['logs', 'Log akses', ScrollText]]
  const tabs = steps.filter(([route]) => route === 'preview' || (route === 'data' ? data?.canUpload : data?.canManage))
  const canSetSources = data?.canManage && data.canUpload
  const requestedTab = query.get('tab')
  const tab = requestedTab === 'sources' && canSetSources ? 'sources'
    : tabs.find(([route]) => route === requestedTab)?.[0] ?? (data?.canManage ? records ? 'records' : 'editor' : tabs[0][0])
  const proposed = tab === 'preview' && query.get('initial') === '1' && initialData && data?.canManage &&
    initialPreview?.expectedRevision === data.draftRevision ? initialPreview : undefined
  useLayoutEffect(() => {
    currentTab.current = tab
    return () => { currentTab.current = undefined }
  }, [tab])
  useEffect(() => { if (proposed) initialPreviewTitle.current?.focus() }, [proposed])

  function openInitialPreview(preview: InitialSetupPreview) {
    if (currentTab.current !== 'data') return
    setInitialPreview(preview)
    setQuery({ tab: 'preview', initial: '1' })
  }
  return <>
    <Breadcrumb parts={[{ label: 'Studio pengelola', to: '/studio' }, data?.draft.title ?? 'Dashboard']} />
    {loading && !data && <Loading />}{error && <Alert>{error} <button className="text-button" onClick={reload}>Coba lagi</button></Alert>}
    {data && <>
      <div className="page-heading workspace-heading"><div><h1>{data.draft.title}</h1>
        <div className="workspace-meta"><span>{data.draft.period} · {data.archivedAt ? 'Diarsipkan' : data.activeRelease ? 'Terbit' : 'Draf'}{data.activityStatus === 'closed' && ' · Kegiatan selesai'}</span>
          <details className="workspace-id"><summary>ID dashboard</summary><code>{data.id}</code></details></div></div>
        <div className="actions">
          {data.activeRelease && !data.archivedAt && data.visibility !== 'link' && <Link className="button" to={`/${data.slug}`}><ExternalLink size={16} /> Buka tautan pembaca</Link>}
        </div></div>
      <nav className="workspace-tabs workspace-actions" aria-label="Langkah pengelolaan">
        {tabs.map(([route, label, Icon]) => <button key={route} type="button" aria-current={tab === route ? 'page' : undefined}
          className={tab === route ? 'button primary' : 'button subtle'} onClick={() => setQuery(route === 'editor' && tab === 'data' && !initialData ? { tab: route, section: 'widgets' } : { tab: route })}>
          <Icon size={16} aria-hidden="true" />{label}
        </button>)}
        {canSetSources && <button type="button" className={`button source-settings-tab ${tab === 'sources' ? 'primary' : 'subtle'}`}
          aria-current={tab === 'sources' ? 'page' : undefined} onClick={() => setQuery({ tab: 'sources' })}><Settings2 size={16} aria-hidden="true" /> Atur sumber</button>}
      </nav>
      {!records && <div hidden={tab !== 'editor'}>{data.canManage && <Editor detail={data} onUpdate={reload} onPendingChange={setEditorPending} active={tab === 'editor'} />}</div>}
      {tab === 'records' && records && data.canManage && <><RecordsInfo detail={data} reload={reload} /><RecordsSetup detail={data} reload={reload} /></>}
      {tab === 'allocation' && records && data.canManage && <AllocationPanel detail={data} />}
      {tab === 'logs' && data.canManage && <AccessLogPanel id={data.id} />}
      {data.canUpload && <div hidden={tab !== 'data' && tab !== 'sources'}>
        <UploadPanel setup={tab === 'sources'} dataLabel={dataLabel} detail={data} onUpdate={reload} draftPending={editorPending || loading} onInitialPreview={openInitialPreview} />
      </div>}
      {tab === 'access' && data.canManage && <Access detail={data} initialData={initialData} pending={editorPending || loading} reload={reload} />}
      {tab === 'preview' && records && <>
        <Alert tone="info">Anda melihat data sebagai pengelola. Petugas hanya melihat Sub-SLS sesuai alokasinya, dengan NIK dan No. KK disamarkan.</Alert>
        <RecordsReader id={data.id} heading={<h2>{data.draft.title}</h2>} />
      </>}
      {tab === 'preview' && !records && (proposed ? <>
        <section className="panel studio-panel initial-preview-intro" aria-labelledby="initial-preview-title">
          <div className="panel-heading"><div>
            <h2 ref={initialPreviewTitle} id="initial-preview-title" tabIndex={-1}>Pratinjau usulan dashboard</h2>
            <p>Contoh hingga {initialPreviewRows} baris per berkas. Struktur dan data belum disimpan.</p>
          </div></div>
          {proposed.warning && <Alert tone="info">{proposed.warning}</Alert>}
          {proposed.needsIdentity && <Alert tone="info">Ada berkas yang masih perlu kunci utama. Tinjau struktur untuk memilih satu kolom atau gabungan dua kolom yang tersedia.</Alert>}
          <Link className="button" to="?tab=data"><ArrowLeft size={16} aria-hidden="true" /> Tinjau struktur dan lanjutkan unggah</Link>
        </section>
        <DraftPreview detail={data} draft={proposed.definition} sample={proposed.data} />
      </> : <DraftPreview detail={data} />)}
    </>}
  </>
}

function normalizeSlug(input: string) {
  return input.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-/, '').slice(0, 60)
}

function Access({ detail, reload, pending, initialData }: { detail: DashboardDetail; reload: () => void; pending: boolean; initialData: boolean }) {
  const path = `/admin/dashboards/${detail.id}`
  const [visibility, setVisibility] = useState(detail.visibility)
  const [slug, setSlug] = useState(detail.slug)
  useEffect(() => { setSlug(detail.slug) }, [detail.slug])
  const cleanSlug = slug.replace(/-+$/, '')
  const slugChanged = Boolean(cleanSlug) && cleanSlug !== detail.slug
  const records = detail.template === 'records'
  const personalRows = detail.draft.datasets.some(dataset => dataset.grain === 'person')
  const selectedVisibility: Visibility = records ? 'invite' : personalRows && visibility === 'public' ? 'link' : visibility
  const canChangeAccess = detail.activeRelease && detail.visibility !== selectedVisibility && (!(personalRows || detail.activePersonal) || selectedVisibility !== 'public')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [working, setWorking] = useState(false)
  const [secret, setSecret] = useState('')
  const [history] = useState<ReleaseSummary[]>(detail.preview?.history ?? [])
  const [release, setRelease] = useState('')
  const [closeForm, setCloseForm] = useState(false)
  const [closingReason, setClosingReason] = useState('')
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
  const shareAddress = detail.visibility === 'link' ? secret : readerLink
  const catalogAccess = { public: 'Semua pengguna yang masuk', direct: 'Pengelola dashboard', link: 'Pengelola dan akun dengan sesi tautan aktif', invite: 'Pengelola dan akun yang diundang' }
  const readerAccess = { public: 'Siapa pun dapat membuka tanpa masuk.', direct: 'Siapa pun yang mengetahui alamat pendek dapat membuka tanpa masuk.', link: 'Pembaca memperoleh akses tanpa masuk melalui tautan berkode.', invite: 'Pembaca masuk menggunakan email yang diundang.' }

  return <>
    {error && <Alert>{error}</Alert>}{success && <Alert tone="success">{success}</Alert>}
    <div className="studio-grid publication-layout">
      <section className="panel studio-panel"><div className="panel-heading"><span className="metric-icon"><Globe size={20} /></span><div><h2>Terbitkan dashboard</h2><p>Pilih alamat tautan ringkas dan siapa yang dapat membuka laporan.</p></div></div>
        <div className="form-stack">
        <label>Alamat tautan<div className="slug-input-group"><span className="slug-prefix">{location.host}/</span><input value={slug} maxLength={60} placeholder="matching-sbr" onChange={event => setSlug(normalizeSlug(event.target.value))} /></div></label>
        <p className="muted-text">Gunakan huruf kecil, angka, dan tanda hubung.</p>
        {slugChanged && detail.activeRelease && <button type="button" className="button" disabled={working || cleanSlug.length < 3} onClick={() => action(() => api(`${path}/slug`, 'PATCH', { slug: cleanSlug }), 'Alamat tautan diperbarui.')}>Simpan alamat tautan</button>}
        {!records && <label>Hak baca<Select value={selectedVisibility} options={Object.entries(accessLabels).filter(([key]) => !personalRows || key !== 'public').map(([key, name]) => ({ value: key, label: name }))} onChange={value => setVisibility(value as Visibility)} /></label>}
        <section className="access-preview" aria-label="Pratinjau akses pembaca">
          <h3>Siapa yang dapat membaca</h3>
          {records ? <>
            <p>Hanya akun yang masuk: pengelola dashboard melihat semua Sub-SLS, petugas melihat Sub-SLS sesuai alokasi.</p>
            <p>NIK dan No. KK disamarkan untuk petugas. Semua akses tercatat di Log akses.</p>
          </> : <>
          <p>{readerAccess[selectedVisibility]}</p>
          <p>Katalog · {catalogAccess[selectedVisibility]}</p></>}
          {personalRows && <p>Data per petugas mencakup kolom yang ditandai tampil untuk pembaca.</p>}
        </section>
        <div className="actions"><button className="button primary" disabled={working || pending || !detail.preview || detail.preview.demo || cleanSlug.length < 3} onClick={() => action(async () => {
          await api(`${path}/publish`, 'POST', { expectedRevision: detail.draftRevision, visibility: selectedVisibility, slug: cleanSlug })
          await ensureShareLink(selectedVisibility)
        }, 'Dashboard terbit.')}><CheckCircle2 size={16} /> {detail.archivedAt ? 'Terbitkan kembali' : detail.activeRelease ? 'Terbitkan perubahan draf' : 'Terbitkan dashboard'}</button>{canChangeAccess && <button className="button" disabled={working} onClick={() => action(async () => {
          await api(`${path}/access`, 'PATCH', { visibility: selectedVisibility })
          await ensureShareLink(selectedVisibility)
        }, 'Hak baca diperbarui.')}>Ubah hak baca</button>}</div>
        {initialData && <Alert tone="info">Terapkan data kegiatan sebelum menerbitkan.
          {detail.canUpload && <Link className="text-button" to="?tab=data">Unggah data awal</Link>}
        </Alert>}
        {detail.activeRelease && !detail.archivedAt && shareAddress && <div className="form-stack">
          <label>{detail.visibility === 'link' ? 'Tautan berbagi berkode' : detail.visibility === 'invite' ? 'Alamat untuk akun undangan' : 'Tautan pembaca aktif'}<input value={shareAddress} readOnly onFocus={event => event.target.select()} /></label>
          <button type="button" className="button" onClick={() => {
            navigator.clipboard.writeText(shareAddress).then(() => setSuccess('Tautan disalin.'), () => setError('Blok alamat tautan lalu salin melalui browser.'))
          }}>Salin tautan</button>
        </div>}
        </div>
      </section>
      <div className="publication-secondary">
      <ManagersPanel detail={detail} onChange={reload} />
      {!records && <details className="panel studio-panel publication-options"><summary>Izin pembaca</summary>
        {detail.visibility === 'link' && detail.activeRelease && !detail.archivedAt && <div className="form-stack"><button className="button" disabled={working} onClick={() => action(() => api<{ secret: string; slug: string }>(`${path}/grants`, 'POST', {}), 'Tautan berbagi baru dibuat.', result => setSecret(`${location.origin}/bagikan#${result.slug}.${result.secret}`))}><Link2 size={16} /> Buat atau rotasi tautan</button>
          {!secret && <p className="muted-text">Tautan baru tampil di panel publikasi setelah dibuat. Rotasi mencabut tautan sebelumnya.</p>}</div>}
        <form onSubmit={invite} className="form-stack"><label>Email undangan<input type="email" name="email" required maxLength={100} placeholder="pembaca@bps.go.id" /></label><button className="button" disabled={working}>Tambah undangan</button></form>
        <div className="job-list">{detail.grants.map(grant => <div className="grant-entry" key={grant.id}><span>{grant.email || 'Tautan berbagi aktif'}</span><button className="button subtle danger-text" disabled={working} onClick={() => action(() => api(`${path}/grants/${grant.id}`, 'DELETE'), 'Izin dicabut.', () => setSecret(''))}>Cabut</button></div>)}</div>
      </details>}
      {!records && <details className="panel studio-panel publication-options"><summary>Operator data</summary>
        {detail.operators.map(operator => <label className="check" key={operator.id}><input type="checkbox" disabled={working} checked={operator.assigned} onChange={event => action(() => api(`${path}/operators/${operator.id}`, 'PATCH', { enabled: event.target.checked }), 'Penugasan diperbarui.')} /> {operator.name} <small>{operator.email}</small></label>)}
        {!detail.operators.length && <p className="empty-inline">Belum ada akun operator pada satker ini.</p>}
      </details>}
      <details className="panel studio-panel publication-options"><summary>Pengaturan kegiatan</summary>
        {detail.canManage && <div className="form-stack">
          <label className="check"><input type="checkbox" disabled={working} checked={detail.autoSleep !== false} onChange={event => action(() => api(`${path}/sleep`, 'PATCH', { autoSleep: event.target.checked }), event.target.checked ? 'Penghematan otomatis (>3 hari) diaktifkan.' : 'Penghematan otomatis dimatikan.')} /> Nonaktifkan data otomatis jika &gt;3 hari tanpa pembaruan</label>
          <button type="button" className="button subtle" disabled={working} onClick={() => action(() => api(`${path}/sleep`, 'PATCH', { dormant: !detail.preview?.dormant }), detail.preview?.dormant ? 'Data dashboard diaktifkan kembali.' : 'Data dashboard ditidurkan sementara.')}>{detail.preview?.dormant ? 'Aktifkan data sekarang' : 'Tidurkan data sementara'}</button>
        </div>}
        {detail.canClose && <div className="form-stack"><button className="button" disabled={working} onClick={() => setCloseForm(!closeForm)}>{closed ? 'Buka kembali' : 'Tandai selesai'}</button>
          {closeForm && <form className="form-stack" onSubmit={event => { event.preventDefault(); void action(() => api(`${path}/${closed ? 'reopen' : 'close'}`, 'POST', { expectedActivityRevision: detail.activityRevision, reason: closingReason.trim() || undefined }), closed ? 'Kegiatan dibuka kembali.' : 'Kegiatan ditandai selesai.', () => { setCloseForm(false); setClosingReason('') }) }}>
            {!closed && <Alert tone="info">{detail.preview ? `Kondisi terakhir ${conditionDate(detail.preview.condition.date)} · ${detail.preview.condition.time} WIB. ` : ''}{detail.jobs.filter(job => ['ready', 'uploaded', 'validating'].includes(job.status)).length} unggahan menunggu. Laporan terbit tetap dapat dibaca.</Alert>}
            <label>Alasan {closed ? 'pembukaan kembali' : 'penutupan (opsional)'}<input value={closingReason} onChange={event => setClosingReason(event.target.value)} required={closed} minLength={3} maxLength={300} /></label><button className="button primary" disabled={working}>Konfirmasi {closed ? 'buka kembali' : 'selesai'}</button>
          </form>}
        </div>}
        {detail.activeRelease && !detail.archivedAt && <details className="form-stack"><summary>Arsipkan dashboard</summary>
          <p>Dashboard disembunyikan dari pembaca dan katalog. Rilis tersimpan di Studio.</p>
          <button className="button" disabled={working || pending} onClick={() => action(() => api(`${path}/archive`, 'POST', { expectedRevision: detail.draftRevision }), 'Dashboard diarsipkan.')}>Konfirmasi pengarsipan</button>
        </details>}
        {!!(detail.preview?.history ?? history).length && <div className="form-stack"><label>Pulihkan rilis<Select value={release} options={[{ value: '', label: 'Pilih kondisi dan versi' }, ...(detail.preview?.history ?? history).map(item => ({ value: item.id, label: `${conditionDate(item.date)} · ${item.time} WIB · v${item.version}` }))]} onChange={setRelease} /></label><button className="button" disabled={working || pending || !release} onClick={() => action(() => api(`${path}/rollback`, 'POST', { releaseId: release, expectedRevision: detail.draftRevision }), 'Rilis sebelumnya dipulihkan sebagai versi baru.')}>Pulihkan rilis pilihan</button></div>}
      </details>
      </div>
    </div>
  </>
}

function RecordsInfo({ detail, reload }: { detail: DashboardDetail; reload: () => void }) {
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [working, setWorking] = useState(false)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const definition = { ...detail.draft, title: String(fields.get('title')).trim(), description: String(fields.get('description')).trim(), period: String(fields.get('period')).trim() }
    setWorking(true); setError(''); setSaved(false)
    try { await api(`/admin/dashboards/${detail.id}/draft`, 'PATCH', { definition, expectedRevision: detail.draftRevision }); setSaved(true); reload() }
    catch (failure) { setError((failure as Error).message) }
    finally { setWorking(false) }
  }
  return <form className="panel studio-panel records-info" onSubmit={save} key={detail.draftRevision}>
    <div className="panel-heading"><div><h2>Informasi dashboard</h2><p>Judul dan keterangan yang dilihat petugas.</p></div></div>
    {error && <Alert>{error}</Alert>}{saved && <Alert tone="success">Informasi dashboard tersimpan. Terbitkan perubahan agar petugas melihatnya.</Alert>}
    <div className="form-grid">
      <label>Judul<input name="title" required minLength={3} maxLength={100} defaultValue={detail.draft.title} /></label>
      <label>Periode<input name="period" required maxLength={60} defaultValue={detail.draft.period} /></label>
      <label className="span-2">Keterangan<textarea name="description" rows={2} maxLength={300} defaultValue={detail.draft.description} /></label>
    </div>
    <div className="actions"><button className="button" disabled={working}>{working ? 'Menyimpan…' : 'Simpan informasi'}</button></div>
  </form>
}
