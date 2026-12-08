import { useId, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import type { AssignmentDetails } from '../../../packages/contracts/index'
import { conditionDate, fmt } from './api'
import { Alert, useData } from './common'

const statusLabels: Record<string, string> = {
  'COMPLETED BY PENGAWAS': 'Selesai oleh pengawas',
  'REJECTED BY PENGAWAS': 'Ditolak oleh pengawas',
  'SUBMITTED BY PENCACAH': 'Dikirim oleh pencacah',
  OPEN: 'Open', DRAFT: 'Draft',
}
const statusLabel = (status: string) => statusLabels[status.toUpperCase()] ?? status

export function AssignmentDetailsSection({ details, theme }: { details: AssignmentDetails; theme: string }) {
  const heading = useId()
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const pageSize = 100
  const search = query.trim().toLocaleLowerCase('id-ID')
  const rows = useMemo(() => search ? details.rows.filter(row =>
    [row.name, row.subSls, row.subSlsName, row.status, statusLabel(row.status), row.existence].join(' ').toLocaleLowerCase('id-ID').includes(search)
  ) : details.rows, [details.rows, search])
  const statuses = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of details.rows) {
      const name = statusLabel(row.status)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'id-ID'))
  }, [details.rows])
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1))
  const first = pageIndex * pageSize
  const high = statuses[0]?.[1] ?? 1
  return <section className={`section assignment-details theme-${theme}`} aria-labelledby={heading}>
    <div className="section-heading"><div><h2 id={heading}>Rincian per assignment</h2><p>{conditionDate(details.date)} · {details.time} WIB · {fmt.format(details.rows.length)} assignment · Akses pengelola</p></div></div>
    <article className="panel chart bars-panel">
      <div className="chart-title"><div><h3>Jumlah assignment menurut status</h3></div></div>
      <div className="bar-list">{statuses.map(([status, count]) => <div className="bar-row" key={status}>
        <span title={status}>{status}</span><span className="bar-track" aria-hidden="true"><i className="chart-fill" style={{ transform: `scaleX(${count / high})` }} /></span><b>{fmt.format(count)}</b>
      </div>)}</div>
    </article>
    <article className="panel area-panel">
      <div className="area-title"><div><h3>Daftar assignment</h3><p>{fmt.format(rows.length)} {search ? 'hasil pencarian' : 'assignment'}</p></div>
        <label className="search compact-search"><Search size={16} aria-hidden="true" /><input value={query} onChange={event => { setQuery(event.target.value); setPage(0) }} placeholder="Cari nama atau status…" aria-label="Cari nama assignment, Sub-SLS, atau status" /></label>
      </div>
      <div className="table-scroll person-table-scroll" role="region" tabIndex={0} aria-label="Tabel rincian assignment"><table>
        <thead><tr><th scope="col">Nama assignment</th><th scope="col">Sub-SLS</th><th scope="col">Status</th><th scope="col">Jenis prelist</th><th scope="col">Keberadaan</th></tr></thead>
        <tbody>{rows.slice(first, first + pageSize).map(row => <tr key={row.id}>
          <th scope="row">{row.name ?? 'Nama belum diisi'}</th>
          <td>{row.subSlsName && <>{row.subSlsName}<br /></>}{row.subSls}</td>
          <td>{statusLabel(row.status)}</td><td>{row.prelist ?? '—'}</td><td>{row.existence ?? '—'}</td>
        </tr>)}</tbody>
      </table></div>
      {rows.length > pageSize && <div className="result-pagination" role="group" aria-label="Halaman rincian assignment">
        <button type="button" className="button subtle" disabled={pageIndex === 0} onClick={() => setPage(pageIndex - 1)}>Sebelumnya</button>
        <span role="status">{fmt.format(first + 1)}–{fmt.format(Math.min(first + pageSize, rows.length))} dari {fmt.format(rows.length)}</span>
        <button type="button" className="button subtle" disabled={first + pageSize >= rows.length} onClick={() => setPage(pageIndex + 1)}>Berikutnya</button>
      </div>}
      {!rows.length && <p className="empty-inline">Tidak ada assignment yang cocok.</p>}
    </article>
  </section>
}

export function ReaderAssignmentDetails({ id, theme }: { id: string; theme: string }) {
  const { data, loading, error, reload } = useData<{ details: AssignmentDetails | null }>(`/admin/dashboards/${id}/assignment-details`, id)
  if (data?.details && !error) return <AssignmentDetailsSection details={data.details} theme={theme} />
  return <section className="section panel studio-panel" aria-label="Rincian per assignment">
    {loading ? <p role="status">Memuat rincian assignment…</p> : error
      ? <Alert>{error} <button type="button" className="button" onClick={reload}>Coba lagi</button></Alert>
      : <p className="empty-inline">Belum ada berkas rincian assignment (UB) untuk dashboard ini.</p>}
  </section>
}
