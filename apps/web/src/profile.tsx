import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { ArrowDown, ArrowUp, ChevronsUpDown, KeyRound, LogOut, ShieldCheck, Sparkles, UsersRound } from 'lucide-react'
import { avatarCount, memberRoles, regionalRoles, roleLabels, type Account, type MemberRole, type Role, type SuperadminPolicy } from '../../../packages/contracts/accounts'
import { sumbar } from '../../../templates/regions'
import { api } from './api'
import { Avatar } from './avatar'
import { Alert, Breadcrumb, Loading, useAuth, useData } from './common'
import { Select } from './select'
import { PasswordInput } from './password-input'

function RoleBadge({ role }: { role: Role }) {
  return <span className="role-badge" data-role={role}>{roleLabels[role]}</span>
}

const memberColumns = [
  { key: 'name', label: 'Nama' },
  { key: 'email', label: 'Email' },
  { key: 'role', label: 'Peran' },
  { key: 'region', label: 'Wilayah' },
] as const
const regionNames = new Map<string, string>(sumbar)
const regionOptions = sumbar.map(([code, name]) => ({ value: code, label: name }))
const regionLabel = (code?: string) => code ? regionNames.get(code) ?? code : '—'
type MemberColumn = typeof memberColumns[number]['key']
const memberCollator = new Intl.Collator('id-ID', { sensitivity: 'base', numeric: true })
const memberValue = (member: Account, key: MemberColumn) => key === 'role' ? roleLabels[member.role] : key === 'region' ? member.region ?? '' : member[key]

export function Profile() {
  const { user } = useAuth()
  if (user === undefined) return <Loading />
  return user ? <ProfileForm key={user.id} user={user} /> : <Navigate to="/masuk?lanjut=/profil" replace />
}

function ProfileForm({ user }: { user: Account }) {
  const { setUser } = useAuth()
  const [name, setName] = useState(user.name)
  const [avatar, setAvatar] = useState(user.avatar ?? null)
  const [working, setWorking] = useState('')
  const [feedback, setFeedback] = useState<{ panel: string; message: string; error?: boolean }>()
  async function run(panel: string, work: () => Promise<void>, success?: string) {
    setWorking(panel)
    setFeedback(undefined)
    try { await work(); if (success) setFeedback({ panel, message: success }) }
    catch (failure) { setFeedback({ panel, error: true, message: (failure as Error).message }) }
    finally { setWorking('') }
  }
  const notice = (panel: string) => feedback?.panel === panel && <Alert tone={feedback.error ? 'error' : 'success'}>{feedback.message}</Alert>
  function password(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const newPassword = data.get('newPassword')
    if (newPassword !== data.get('confirmation')) {
      setFeedback({ panel: 'password', error: true, message: 'Konfirmasi kata sandi baru belum cocok.' })
      return
    }
    void run('password', async () => {
      await api('/auth/password', 'PATCH', { currentPassword: data.get('currentPassword'), newPassword })
      form.reset()
    }, 'Kata sandi diperbarui. Sesi di perangkat lain telah berakhir.')
  }
  return <>
    <Breadcrumb parts={['Profil']} />
    <div className="page-heading"><div><h1>Profil</h1><p>Kelola identitas dan keamanan akun Pansus.</p></div>
      <div className="actions">{user.permissions.roles && <Link className="button" to="/pengguna?tab=peran"><ShieldCheck size={16} aria-hidden="true" /> Kelola peran</Link>}
        {user.permissions.users && <Link className="button" to="/pengguna"><UsersRound size={16} /> Kelola pengguna</Link>}
        <button className="button" disabled={Boolean(working)} onClick={() => void run('session', async () => { await api('/auth/logout', 'POST'); setUser(null) })}><LogOut size={16} /> Keluar</button>
      </div></div>
    {notice('session')}
    <div className="studio-grid profile-grid">
      <section className="panel studio-panel">
        <div className="profile-heading"><Avatar number={user.avatar} size={54} /><div><h2>{user.name}</h2><p className="profile-identity"><RoleBadge role={user.role} />{user.email}</p></div></div>
        {!user.permissions.users && (user.role === 'admin' || user.role === 'superadmin') &&
          <p className="muted-text profile-permissions">{user.role === 'admin'
            ? 'Admin satker mengelola dashboard. Pengguna dan peran dikelola oleh Developer.'
            : 'Developer dapat mengaktifkan izin kelola pengguna untuk Superadmin.'}</p>}
        <form className="form-stack" onSubmit={event => {
          event.preventDefault()
          void run('profile', async () => { const next = await api<Account>('/auth/profile', 'PATCH', { name, avatar }); setUser(next); setName(next.name) }, 'Profil disimpan.')
        }}>
          {notice('profile')}
          <label>Nama tampilan<input value={name} required minLength={2} maxLength={100} onChange={event => setName(event.target.value)} /></label>
          <fieldset className="avatar-picker">
            <legend>Foto profil</legend>
            <div className="avatar-options">
              {[null, ...Array.from({ length: avatarCount }, (_, i) => i + 1)].map(number => <label className="avatar-option" key={number ?? 0}>
                <input className="sr-only" type="radio" name="avatar" aria-label={number ? `Avatar ${number}` : 'Avatar bawaan'} checked={avatar === number} onChange={() => setAvatar(number)} />
                <Avatar number={number} />
              </label>)}
            </div>
            <small>Ilustrasi avatar dari <a href="https://visualskills.dev/ip-as-logo" target="_blank" rel="noreferrer">IP as Logo</a>.</small>
          </fieldset>
          <button className="button primary" disabled={Boolean(working) || (name.trim() === user.name && avatar === (user.avatar ?? null))}>Simpan profil</button>
        </form>
      </section>
      <section className="panel studio-panel">
        <div className="panel-heading"><KeyRound size={19} aria-hidden="true" /><div><h2>Ubah kata sandi</h2><p>Gunakan sedikitnya 12 karakter.</p></div></div>
        <form className="form-stack" onSubmit={password}>
          {notice('password')}
          <label>Kata sandi saat ini<PasswordInput name="currentPassword" autoComplete="current-password" maxLength={200} required /></label>
          <label>Kata sandi baru<PasswordInput name="newPassword" autoComplete="new-password" minLength={12} maxLength={200} required /></label>
          <label>Ulangi kata sandi baru<PasswordInput name="confirmation" autoComplete="new-password" minLength={12} maxLength={200} required /></label>
          <button className="button primary" disabled={Boolean(working)}>Perbarui kata sandi</button>
        </form>
      </section>
      {user.permissions.dashboards && <GeminiSettingsCard />}
    </div>
  </>
}

type GeminiSettings = { configured: boolean; source: 'web' | 'env' | 'none'; masked: string | null; status: string; calls: number; lastModel?: string; lastUsedAt?: string }

function GeminiSettingsCard() {
  const [settings, setSettings] = useState<GeminiSettings>()
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ error?: boolean; message: string }>()
  useEffect(() => { api<GeminiSettings>('/admin/ai-settings').then(setSettings, () => {}) }, [])
  async function save(nextKey: string | null) {
    setBusy(true); setFeedback(undefined)
    try {
      const updated = await api<GeminiSettings>('/admin/ai-settings', 'PATCH', { apiKey: nextKey })
      setSettings(updated); setApiKey('')
      setFeedback({ message: nextKey ? 'Kunci API Gemini disimpan dan koneksi diperiksa.' : 'Kunci API khusus web dihapus.' })
    } catch (failure) { setFeedback({ error: true, message: (failure as Error).message }) }
    finally { setBusy(false) }
  }
  return <section className="panel studio-panel wide">
    <div className="panel-heading"><Sparkles size={19} aria-hidden="true" /><div><h2>Integrasi & Pengelolaan API Gemini</h2><p>Kelola kunci API Gemini untuk analisis berkas Excel/CSV/PDF otomatis dan pantau penggunaannya.</p></div></div>
    {feedback && <Alert tone={feedback.error ? 'error' : 'success'}>{feedback.message}</Alert>}
    {settings && <div className="ai-settings-meta">
      <div><small>Status koneksi</small><b>{settings.status === 'ready' ? 'Terhubung' : settings.configured ? 'Terkonfigurasi' : 'Belum dikonfigurasi'}</b></div>
      <div><small>Sumber kunci</small><b>{settings.source === 'web' ? 'Pengaturan web' : settings.source === 'env' ? 'Variabel server (.env)' : 'Belum diatur'}</b></div>
      <div><small>Kunci aktif</small><b>{settings.masked ?? '—'}</b></div>
      <div><small>Total analisis</small><b>{settings.calls} kali{settings.lastModel ? ` · ${settings.lastModel}` : ''}</b></div>
    </div>}
    <form className="form-stack" onSubmit={event => { event.preventDefault(); if (apiKey.trim()) void save(apiKey.trim()) }}>
      <label>Kunci API Gemini (Google AI Studio)<PasswordInput value={apiKey} onChange={event => setApiKey(event.target.value)} placeholder="AIza..." maxLength={256} autoComplete="off" /></label>
      <div className="actions">
        <button type="submit" className="button primary" disabled={busy || !apiKey.trim()}>{busy ? 'Menyimpan…' : 'Simpan & uji koneksi'}</button>
        {settings?.source === 'web' && <button type="button" className="button subtle" disabled={busy} onClick={() => void save(null)}>Hapus kunci web</button>}
      </div>
    </form>
  </section>
}

export function Members() {
  const { user } = useAuth()
  if (user === undefined) return <Loading />
  if (!user) return <Navigate to="/masuk?lanjut=/pengguna" replace />
  if (!user.permissions.users) return <div className="panel state-panel"><h1>Kelola pengguna</h1>
    <p>Peran {roleLabels[user.role]} belum memiliki izin pengelolaan pengguna. Hubungi Developer satker untuk perubahan akun atau peran.</p>
    <Link className="button" to="/profil">Kembali ke profil</Link>
  </div>
  return <MemberDirectory user={user} />
}

const roleDescriptions: Record<Role, string> = {
  developer: 'Akses penuh, termasuk mengubah peran akun lain.',
  superadmin: 'Mengelola semua dashboard dan pengguna sesuai izin satker.',
  admin: 'Membuat dan mengelola dashboard tingkat provinsi, tanpa mengelola akun.',
  kabadmin: 'Mengelola dashboard miliknya atau yang diserahkan kepadanya, serta akun petugas di kabupaten/kotanya.',
  operator: 'Memperbarui data pada dashboard yang ditugaskan.',
  petugas: 'Hanya melihat data rincian Sub-SLS yang dialokasikan. NIK dan No. KK disamarkan.',
  reader: 'Membaca dashboard yang dibagikan kepadanya.',
}

function MemberDirectory({ user }: { user: Account }) {
  const [query] = useSearchParams()
  const manageRoles = user.permissions.roles && query.get('tab') === 'peran'
  const { data, error, loading, reload } = useData<{ members: Account[]; policy?: SuperadminPolicy }>('/admin/members')
  const [saving, setSaving] = useState(false)
  const [newRole, setNewRole] = useState<MemberRole>('reader')
  const [roleDrafts, setRoleDrafts] = useState<Record<string, MemberRole>>({})
  const [region, setRegion] = useState(user.region ?? '')
  const [regionDrafts, setRegionDrafts] = useState<Record<string, string>>({})
  const [sort, setSort] = useState<{ key: MemberColumn; descending: boolean }>({ key: 'name', descending: false })
  const [notice, setNotice] = useState<{ error?: boolean; message: string }>()
  const [resetTarget, setResetTarget] = useState<Account | null>(null)
  const [resetPassword, setResetPassword] = useState('')
  const canResetMember = (member: Account) => {
    if (member.role === 'developer' || member.id === user.id) return false
    if (user.role === 'developer') return true
    if (user.role === 'superadmin') return ['petugas', 'kabadmin', 'operator', 'reader', 'admin'].includes(member.role)
    if (user.role === 'kabadmin') return member.region === user.region && (member.role === 'petugas' || member.role === 'reader')
    return false
  }
  const showPasswordActions = !manageRoles && (user.role === 'developer' || user.role === 'superadmin' || user.role === 'kabadmin')
  const roles = memberRoles.filter(role => user.permissions.roles || (user.role === 'kabadmin' ? role === 'petugas' || role === 'reader' : role === 'reader' || role === 'operator' || role === 'petugas' || role === 'kabadmin'))
  const needsRegion = regionalRoles.includes(newRole) && user.role !== 'kabadmin'
  const members = data?.members.toSorted((a, b) => {
    const primary = memberCollator.compare(memberValue(a, sort.key), memberValue(b, sort.key))
    return (sort.descending ? -primary : primary) ||
      memberCollator.compare(a.name, b.name) || memberCollator.compare(a.email, b.email)
  }) ?? []
  async function submit(action: () => Promise<unknown>, message: string) {
    setSaving(true)
    setNotice(undefined)
    try { await action(); setNotice({ message }); reload() }
    catch (error) { setNotice({ error: true, message: (error as Error).message }) }
    finally { setSaving(false) }
  }
  return <>
    <Breadcrumb parts={[{ label: 'Profil', to: '/profil' }, 'Kelola pengguna']} />
    <div className="page-heading"><div><h1>Pengguna &amp; peran</h1><p>{user.role === 'kabadmin' ? `Akun petugas dan pembaca di ${regionLabel(user.region)}.` : 'Akun dan akses satker Anda.'}</p></div></div>
    {user.permissions.roles && <nav className="workspace-tabs workspace-actions" aria-label="Pengaturan pengguna">
      <Link className={`button ${manageRoles ? 'subtle' : 'primary'}`} aria-current={!manageRoles ? 'page' : undefined} to="/pengguna">Pengguna</Link>
      <Link className={`button ${manageRoles ? 'primary' : 'subtle'}`} aria-current={manageRoles ? 'page' : undefined} to="/pengguna?tab=peran">Peran &amp; izin</Link>
    </nav>}
    {error && <Alert>{error} <button className="text-button" onClick={reload}>Muat ulang</button></Alert>}
    {notice && <Alert tone={notice.error ? 'error' : 'success'}>{notice.message}</Alert>}
    {loading && !data && <Loading />}
    {data && <div className="studio-grid profile-grid">
      {!manageRoles && <section className="panel studio-panel member-add">
        <div className="panel-heading"><div><h2>Tambah pengguna</h2><p>Akun langsung aktif. Sampaikan kata sandi awal secara pribadi dan minta pengguna menggantinya.</p></div></div>
        <form className="form-grid member-form" onSubmit={event => {
          event.preventDefault()
          const form = event.currentTarget
          const fields = Object.fromEntries(new FormData(form))
          void submit(async () => { await api('/admin/members', 'POST', fields); form.reset() }, 'Akun pengguna dibuat.')
        }}>
          <label>Nama<input name="name" required minLength={2} maxLength={100} autoComplete="off" /></label>
          <label>Email<input name="email" type="email" required maxLength={100} autoComplete="off" /></label>
          <label>Role<Select name="role" ariaLabel="Role" value={newRole} options={roles.map(role => ({ value: role, label: roleLabels[role] }))} onChange={value => setNewRole(value as MemberRole)} /></label>
          {needsRegion ? <label>Kabupaten/kota<Select name="region" ariaLabel="Kabupaten/kota" value={region} placeholder="Pilih kabupaten/kota" options={regionOptions} onChange={setRegion} /></label>
            : <div className="member-form-note"><span>Wilayah</span><p>{user.role === 'kabadmin' ? `Terikat ke ${regionLabel(user.region)}` : 'Tidak terikat wilayah'}</p></div>}
          <label>Kata sandi awal<PasswordInput name="password" autoComplete="new-password" minLength={12} maxLength={200} required /><small className="muted-text">Minimal 12 karakter.</small></label>
          <div className="member-form-actions"><button className="button primary" disabled={saving || loading}>Tambah pengguna</button></div>
        </form>
      </section>}
      {!manageRoles && <section className="panel studio-panel role-guide">
        <div className="panel-heading"><div><h2>Peran yang dapat Anda buat</h2><p>Pilih salah satu untuk memakainya di formulir.</p></div></div>
        <ul>
          {roles.map(role => {
            const count = data.members.filter(member => member.role === role).length
            return <li key={role}><button type="button" aria-pressed={newRole === role} onClick={() => setNewRole(role)}>
              <span className="role-guide-head"><RoleBadge role={role} /><small>{count} akun</small></span>
              <span className="role-guide-text">{roleDescriptions[role]}</span>
            </button></li>
          })}
        </ul>
      </section>}
      {manageRoles && data.policy && <section className="panel studio-panel">
        <div className="panel-heading"><div><h2>Izin Superadmin</h2><p>Berlaku untuk semua akun Superadmin di satker ini.</p></div></div>
        <form className="form-stack" key={JSON.stringify(data.policy)} onSubmit={event => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          void submit(() => api('/admin/roles/superadmin', 'PATCH', { expected: data.policy, policy: { dashboards: fields.has('dashboards'), users: fields.has('users') } }), 'Izin Superadmin diperbarui.')
        }}>
          <label className="check"><input name="dashboards" type="checkbox" defaultChecked={data.policy.dashboards} /> Kelola dan terbitkan dashboard satker</label>
          <label className="check"><input name="users" type="checkbox" defaultChecked={data.policy.users} /> Tambah akun Operator dan Pembaca</label>
          <button className="button primary" disabled={saving || loading}>Simpan izin</button>
        </form>
      </section>}
      <section className="panel studio-panel wide">
        <div className="panel-heading"><h2>Daftar pengguna</h2></div>
        {members.length ? <div className="table-scroll member-table" role="region" aria-label="Tabel pengguna" tabIndex={0}>
          <table><thead><tr>{memberColumns.map(({ key, label }) => {
            const active = sort.key === key
            const Icon = active ? sort.descending ? ArrowDown : ArrowUp : ChevronsUpDown
            return <th key={key} scope="col" aria-sort={active ? sort.descending ? 'descending' : 'ascending' : undefined}>
              <button type="button" onClick={() => setSort(current => ({ key, descending: current.key === key && !current.descending }))}>
                {label} <Icon size={14} aria-hidden="true" />
              </button>
            </th>
          })}{(manageRoles || showPasswordActions) && <th scope="col">Tindakan</th>}</tr></thead>
          <tbody>{members.map(member => <tr key={member.id}>
            <th scope="row"><span className="member-name"><Avatar number={member.avatar} size={28} /><span>{member.name}</span></span></th>
            <td className="member-email">{member.email}</td>
            <td><RoleBadge role={member.role} /></td>
            <td>{member.region ? <span className="region-badge" title={`Kode ${member.region}`}>{regionLabel(member.region)}</span> : <span className="muted-text">—</span>}</td>
            {manageRoles && <td>{member.role !== 'developer' ?
              <form className="member-role" key={member.role} onSubmit={event => {
                event.preventDefault()
                const role = new FormData(event.currentTarget).get('role') as MemberRole
                const nextRegion = regionalRoles.includes(role) ? String(new FormData(event.currentTarget).get('region') || member.region || '') || undefined : undefined
                if (regionalRoles.includes(role) && !nextRegion) { setNotice({ error: true, message: 'Pilih kabupaten/kota untuk Admin kab/kota atau Petugas.' }); return }
                if (role !== member.role) void submit(() => api(`/admin/members/${member.id}/role`, 'PATCH', { role, expectedRole: member.role, region: nextRegion }), 'Peran pengguna diperbarui.')
              }}>
                <Select name="role" ariaLabel={`Peran ${member.name}`} value={roleDrafts[member.id] ?? member.role} options={roles.map(role => ({ value: role, label: roleLabels[role] }))} onChange={value => setRoleDrafts(current => ({ ...current, [member.id]: value as MemberRole }))} />
                {regionalRoles.includes(roleDrafts[member.id] ?? member.role) && <Select name="region" ariaLabel={`Wilayah ${member.name}`} value={regionDrafts[member.id] ?? member.region ?? ''} placeholder="Pilih wilayah" options={regionOptions} onChange={value => setRegionDrafts(current => ({ ...current, [member.id]: value }))} />}
                <button className="button compact-btn" disabled={saving || loading}>Simpan role</button>
              </form> : '—'}</td>}
            {showPasswordActions && <td>{canResetMember(member) ? <button type="button" className="button subtle compact-btn" disabled={saving || loading} onClick={() => { setResetTarget(member); setResetPassword('') }}>Atur sandi</button> : <span className="muted-text">—</span>}</td>}
          </tr>)}</tbody></table>
        </div> : <p className="empty-inline">Belum ada pengguna.</p>}
      </section>
      {resetTarget && <dialog open className="csv-progress-dialog" aria-labelledby="reset-pw-title">
        <form className="form-stack" onSubmit={event => {
          event.preventDefault()
          const target = resetTarget
          const pw = resetPassword
          void submit(async () => {
            await api(`/admin/members/${target.id}/password`, 'PATCH', { password: pw })
            setResetTarget(null)
            setResetPassword('')
          }, `Kata sandi ${target.name} berhasil diperbarui.`)
        }}>
          <h2 id="reset-pw-title">Atur kata sandi pengguna</h2>
          <p className="muted-text"><strong>{resetTarget.name}</strong> ({resetTarget.email}) · {roleLabels[resetTarget.role]}{resetTarget.region ? ` · ${regionLabel(resetTarget.region)}` : ''}</p>
          <label>Kata sandi baru
            <PasswordInput value={resetPassword} onChange={event => setResetPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={200} required />
            <small className="muted-text">Minimal 12 karakter. Sesi login lama pengguna akan otomatis berakhir.</small>
          </label>
          <div className="actions">
            <button type="submit" className="button primary" disabled={saving || resetPassword.length < 12}>{saving ? 'Menyimpan…' : 'Simpan kata sandi'}</button>
            <button type="button" className="button subtle" disabled={saving} onClick={() => { setResetTarget(null); setResetPassword('') }}>Batal</button>
          </div>
        </form>
      </dialog>}
    </div>}
  </>
}
