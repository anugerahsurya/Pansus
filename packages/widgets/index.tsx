import { useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useReactTable, getCoreRowModel, flexRender, type ColumnDef } from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ArrowUpRight, CalendarDays, Check, ChevronDown, ChevronRight, ChevronsUpDown, Download, ExternalLink, FileText, Maximize2, Search, X } from 'lucide-react'
import * as XLSX from 'xlsx'
import type { CollectionReport, DataRow, Dataset, Field, Report, Value, Widget } from '../contracts/index'
import { formatDateTime } from '../contracts/datetime'
import { groupedBarLimit, singleBarLimit } from '../contracts/visualization'
import { aggregate, delta, evaluateCardFilter, evaluateCardFormula, indicator, interpolateTemplate, previousDay, progressBand, progressBands, progressRate, sortRows, weightedTarget, type ProgressBand } from '../metrics/index'
import { pesPace, pesRegions } from '../../templates/regions'
import { api, conditionDate, fmt, pct, type Sorts } from '../../apps/web/src/api'
import { villageGroups } from './village-groups'

const stateColors = ['var(--report-series-3, var(--bps-orange))', 'var(--report-series-4, var(--bps-sky))', 'var(--report-series-2, var(--bps-green))', 'var(--report-accent, var(--brand))', 'var(--report-deep, var(--brand-dark))']
const barColors = ['var(--report-accent, var(--brand))', 'var(--report-series-2, var(--bps-green))', 'var(--report-series-3, var(--bps-orange))', 'var(--report-series-4, var(--bps-sky))']
const deltaFmt = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 })
const empty = { rows: [] }
const rowLabels = {
  district: { entity: 'wilayah', rowHeader: 'Kabupaten / Kota', emptyMessage: 'Data wilayah belum tersedia.' },
  subdistrict: { entity: 'kecamatan', rowHeader: 'Kecamatan', emptyMessage: 'Data kecamatan belum tersedia.' },
  village: { entity: 'desa/kelurahan', rowHeader: 'Desa / Kelurahan', emptyMessage: 'Data desa atau kelurahan belum tersedia.' },
  sls: { entity: 'SLS', rowHeader: 'Kode SLS', emptyMessage: 'Data SLS belum tersedia.' },
  record: { entity: 'observasi', rowHeader: 'Identitas', emptyMessage: 'Data observasi belum tersedia.' },
  person: { entity: 'petugas', rowHeader: 'Nama atau kode petugas', emptyMessage: 'Data petugas belum tersedia.' },
  sub_sls: { entity: 'Sub-SLS', rowHeader: 'Kode Sub-SLS', emptyMessage: 'Data Sub-SLS belum tersedia.' },
}
function shown(value: Value | undefined, unit?: Field['unit']) {
  if (unit === 'datetime' && typeof value === 'string') return formatDateTime(value)
  if (unit === 'category') return value == null ? '—' : String(value)
  return value == null ? '—' : typeof value === 'number' ? unit === 'percent' ? pct.format(value) : fmt.format(value) : value
}
const metricTypes = new Set(['progress', 'kpi'])
const fieldLabel = (dataset: Dataset, id: string) => dataset.fields.find(field => field.id === id)?.label ?? id
const bandKeys: ProgressBand[] = ['zero', 'low', 'medium', 'complete', 'unknown']
const bandCounts = (): Record<ProgressBand, number> => ({ complete: 0, medium: 0, low: 0, zero: 0, unknown: 0 })
const categoryKey = (value: string) => value.trim().toLocaleLowerCase('id-ID')
const categoryToneCount = 6
function semanticBadgeTone(value: string): 'success' | 'warning' | 'danger' | undefined {
  const text = categoryKey(value)
  if (/\b(?:belum|ditolak|reject|rejected|revoked|error|gagal|batal)\b/.test(text)) return 'danger'
  if (/\b(?:telah|sudah|selesai|completed|clean|disetujui|approved|tuntas)\b/.test(text)) return 'success'
  if (/\b(?:siap|proses|sedang|in progress|clerical|review|submitted|menunggu|pending|draft|open)\b/.test(text)) return 'warning'
  return undefined
}

export const widgetLabels: Record<Widget['type'], string> = {
  progress: 'Kartu progres', kpi: 'Kartu angka', bars: 'Grafik batang', donut: 'Diagram donat', table: 'Tabel wilayah', text: 'Kartu teks', day_counter: 'Kartu hari kegiatan', schedule: 'Kartu jadwal', link: 'Kartu tautan',
}

function HeroArt({ art }: { art?: Report['definition']['heroArt'] }) {
  const mode = art ?? 'geometric'
  if (mode === 'none') return null
  return <div className={`hero-art hero-art-${mode}`} aria-hidden="true">
    {mode === 'geometric' && <svg viewBox="0 0 320 180" fill="none">
      <circle className="art-float-slow" cx="255" cy="45" r="56" stroke="currentColor" strokeOpacity=".16" strokeWidth="1.5" />
      <circle className="art-float" cx="255" cy="45" r="32" fill="currentColor" fillOpacity=".08" />
      <rect className="art-float-delay" x="155" y="102" width="44" height="44" rx="10" stroke="currentColor" strokeOpacity=".18" strokeWidth="1.5" transform="rotate(14 155 102)" />
      <path d="M90 155 L145 110 L195 130 L265 72 L308 92" stroke="currentColor" strokeOpacity=".24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle className="art-pulse" cx="265" cy="72" r="5" fill="currentColor" fillOpacity=".55" />
      <circle cx="145" cy="110" r="4" fill="currentColor" fillOpacity=".35" />
    </svg>}
    {mode === 'economy' && <svg viewBox="0 0 320 180" fill="none">
      <g className="art-float-slow" stroke="currentColor" strokeOpacity=".22" strokeWidth="1.5">
        <rect x="132" y="112" width="24" height="54" rx="5" fill="currentColor" fillOpacity=".12" />
        <rect x="166" y="88" width="24" height="78" rx="5" fill="currentColor" fillOpacity=".16" />
        <rect x="200" y="66" width="24" height="100" rx="5" fill="currentColor" fillOpacity=".2" />
        <rect x="234" y="42" width="24" height="124" rx="5" fill="currentColor" fillOpacity=".26" />
      </g>
      <path className="art-float" d="M118 118 C156 106, 186 78, 258 32" stroke="currentColor" strokeOpacity=".5" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M246 31 L260 31 L258 45" stroke="currentColor" strokeOpacity=".5" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle className="art-pulse" cx="282" cy="118" r="22" fill="currentColor" fillOpacity=".1" stroke="currentColor" strokeOpacity=".25" strokeWidth="1.5" />
      <path d="M276 118 H288 M282 111 V125" stroke="currentColor" strokeOpacity=".45" strokeWidth="2" strokeLinecap="round" />
    </svg>}
    {mode === 'agriculture' && <svg viewBox="0 0 320 180" fill="none">
      <circle className="art-pulse" cx="262" cy="46" r="24" fill="currentColor" fillOpacity=".16" />
      <circle cx="262" cy="46" r="38" stroke="currentColor" strokeOpacity=".12" strokeWidth="1.5" strokeDasharray="4 6" />
      <path d="M88 164 C140 120, 210 122, 316 156" stroke="currentColor" strokeOpacity=".22" strokeWidth="2" fill="currentColor" fillOpacity=".07" />
      <path d="M120 170 C176 136, 238 140, 318 172" stroke="currentColor" strokeOpacity=".18" strokeWidth="1.5" />
      <g className="art-float-slow" stroke="currentColor" strokeOpacity=".42" strokeWidth="2" strokeLinecap="round">
        <path d="M196 154 C196 112, 206 88, 224 66" />
        <path d="M202 122 C188 116, 182 104, 186 92 C198 96, 204 108, 202 122Z" fill="currentColor" fillOpacity=".16" />
        <path d="M210 102 C226 96, 236 104, 234 118 C220 118, 212 112, 210 102Z" fill="currentColor" fillOpacity=".16" />
        <path d="M216 82 C204 76, 200 66, 206 56 C216 62, 220 72, 216 82Z" fill="currentColor" fillOpacity=".2" />
      </g>
    </svg>}
    {mode === 'population' && <svg viewBox="0 0 320 180" fill="none">
      <path className="art-float-slow" d="M135 128 C172 86, 228 84, 272 116" stroke="currentColor" strokeOpacity=".2" strokeWidth="1.5" strokeDasharray="4 5" />
      <g className="art-float" fill="currentColor" fillOpacity=".18" stroke="currentColor" strokeOpacity=".34" strokeWidth="1.5">
        <circle cx="212" cy="68" r="16" />
        <path d="M182 124 C182 104, 195 92, 212 92 C229 92, 242 104, 242 124" strokeLinecap="round" />
      </g>
      <g className="art-float-delay" fill="currentColor" fillOpacity=".12" stroke="currentColor" strokeOpacity=".26" strokeWidth="1.5">
        <circle cx="154" cy="86" r="12" />
        <path d="M132 132 C132 116, 142 106, 154 106 C166 106, 176 116, 176 132" strokeLinecap="round" />
        <circle cx="270" cy="86" r="12" />
        <path d="M248 132 C248 116, 258 106, 270 106 C282 106, 292 116, 292 132" strokeLinecap="round" />
      </g>
    </svg>}
    {mode === 'statistics' && <svg viewBox="0 0 320 180" fill="none">
      <g className="art-float-slow" stroke="currentColor" strokeOpacity=".15" strokeWidth="1">
        <line x1="110" y1="45" x2="298" y2="45" /><line x1="110" y1="85" x2="298" y2="85" /><line x1="110" y1="125" x2="298" y2="125" />
      </g>
      <path className="art-float" d="M112 138 C142 132, 152 84, 184 92 C214 100, 224 48, 256 58 C276 64, 286 38, 298 32" stroke="currentColor" strokeOpacity=".48" strokeWidth="2.5" strokeLinecap="round" />
      <circle className="art-pulse" cx="184" cy="92" r="5" fill="currentColor" fillOpacity=".5" />
      <circle className="art-pulse" cx="256" cy="58" r="6" fill="currentColor" fillOpacity=".6" />
      <rect className="art-float-delay" x="234" y="100" width="56" height="44" rx="8" fill="currentColor" fillOpacity=".12" stroke="currentColor" strokeOpacity=".26" strokeWidth="1.5" />
      <path d="M246 128 V118 M258 128 V112 M270 128 V122" stroke="currentColor" strokeOpacity=".45" strokeWidth="3" strokeLinecap="round" />
    </svg>}
  </div>
}

export function Hero({ report, heading: Heading = 'h1', showCondition = true }: { report: Report; heading?: 'h1' | 'h2' | 'h3'; showCondition?: boolean }) {
  const { definition, condition } = report
  return <section className={'hero theme-' + definition.theme}>
    <HeroArt art={definition.heroArt} />
    <div className="hero-copy">
      <span className="hero-satker">{definition.satker}</span>
      <Heading className="hero-title">{definition.title}</Heading>
      {definition.description && <p>{definition.description}</p>}
      {(showCondition || report.activityStatus === 'closed') && <div className="hero-meta">
        {showCondition && <span><CalendarDays size={15} aria-hidden="true" /> {conditionDate(condition.date)} · {condition.time} WIB</span>}
        {report.activityStatus === 'closed' && <span className="hero-closed"><Check size={15} aria-hidden="true" /> Selesai{report.closedAt && ' · ' + conditionDate(new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone: 'Asia/Jakarta' }).format(new Date(report.closedAt)))}</span>}
      </div>}
    </div>
  </section>
}

function summarizeProgress(dataset: Dataset, data: Report['data'][string], group: NonNullable<Widget['progressGroup']>) {
  const counts = bandCounts()
  let totalRate = 0
  for (const row of data.rows) {
    counts[progressBand(row.values, group)]++
    totalRate += progressRate(row.values, group) ?? 0
  }
  const measured = data.rows.length - counts.unknown
  const reported = indicator(data, dataset, group.field, group.target).value
  const meanRate = measured ? totalRate / measured : null
  const useMean = !group.target && (dataset.grain === 'person' || reported == null)
  const value = useMean ? meanRate : reported
  const label = group.target ? 'Capaian berbobot target' : useMean ? 'Rata-rata progres' : 'Capaian dari rekap sumber'
  return { counts, measured, value, label }
}

function SummaryNumbers({ total, entity, summary, exportMode }: {
  total: number; entity: string; summary: ReturnType<typeof summarizeProgress>; exportMode?: boolean;
}) {
  return <dl className={exportMode ? 'export-summary-metrics' : 'panel live-progress-summary'} aria-label="Ringkasan progres">
    <div><dt>Total {entity}</dt><dd>{fmt.format(total)}</dd></div>
    <div><dt>{summary.label}</dt><dd>{typeof summary.value === 'number' ? pct.format(summary.value) : '—'}</dd>
      <small>{fmt.format(summary.measured)} {entity} dengan angka</small></div>
    <div><dt>Mencapai target</dt><dd>{fmt.format(summary.counts.complete)}</dd></div>
  </dl>
}

export function ProgressSummary({ report }: { report: Report }) {
  const { definition } = report
  const usedIds = new Set(definition.widgets.map(widget => widget.dataset).filter((id): id is string => Boolean(id)))
  const activeSources = definition.datasets.filter(dataset => report.data[dataset.id] && (!usedIds.size || usedIds.has(dataset.id)))
  const sources = activeSources.length ? activeSources : definition.datasets.filter(dataset => report.data[dataset.id])
  const topCards = definition.widgets.filter(widget => ['progress', 'kpi', 'day_counter', 'text'].includes(widget.type)).slice(0, 6)
  const resolve = (text?: string, dataset?: Dataset) => text ? interpolateTemplate(text, definition.datasets, report.data, dataset) : text
  const renderTopCard = (item: Widget) => {
    const dataset = definition.datasets.find(ds => ds.id === item.dataset)
    if (item.type === 'text') return <article className="panel resource text-card" key={item.id}><span className="metric-icon"><FileText size={18} /></span><h3>{resolve(item.title, dataset)}</h3><p className="text-card-body">{resolve(item.description, dataset) || ''}</p></article>
    if (item.type === 'day_counter') {
      const cfg = item.dayCounter ?? { startDate: report.condition.date, prefix: item.title || 'Monitoring', unitLabel: 'Hari', startNumber: 1, mode: 'condition' as const }
      const todayWib = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
      const refDate = cfg.mode === 'today' ? todayWib : report.condition.date
      const diffDays = Math.round((Date.parse(`${refDate}T00:00:00Z`) - Date.parse(`${cfg.startDate}T00:00:00Z`)) / 86_400_000)
      const dayNumber = diffDays >= 0 ? cfg.startNumber + diffDays : diffDays
      const headline = diffDays >= 0 ? `${cfg.unitLabel} ${dayNumber}` : `H−${Math.abs(diffDays)}`
      return <article className="panel metric day-counter-card" key={item.id}>
        <div className="metric-head"><div><span className="metric-label">{cfg.prefix}</span><h3>{resolve(item.title, dataset) || `${cfg.prefix} – ${headline}`}</h3></div><span className="metric-icon"><CalendarDays size={18} /></span></div>
        <div className="metric-amount"><strong>{headline}</strong></div>
        {item.description && <p className="text-card-body">{resolve(item.description, dataset)}</p>}
        <div className="metric-foot"><span>Mulai {conditionDate(cfg.startDate)}</span><span className="comparison-reason">{cfg.mode === 'today' ? 'Otomatis sesuai kalender' : `Kondisi ${conditionDate(refDate)}`}</span></div>
      </article>
    }
    if (!dataset) return null
    return <Metric key={item.id} widget={item} dataset={dataset} report={report} print />
  }
  const cardColumns = topCards.length <= 1 ? 1 : topCards.length === 2 || topCards.length === 4 ? 2 : 3
  return <div className={`export-summary theme-${definition.theme}`}>
    <Hero report={report} />
    <h2 className="export-summary-title">Ringkasan progres</h2>
    {topCards.length > 0 && <div className="export-summary-cards" style={{ gridTemplateColumns: `repeat(${cardColumns}, minmax(0, 1fr))` }}>
      {topCards.map(renderTopCard)}
    </div>}
    <div className="export-summary-grid">{sources.slice(0, 4).map(dataset => {
      const data = report.data[dataset.id]
      const fields = dataset.fields.filter(field => field.public && field.enabled !== false)
      const progressCard = definition.widgets.find(widget => widget.dataset === dataset.id && widget.type === 'progress' &&
        !widget.formula && !widget.filter && (widget.target || fields.some(field => field.id === widget.field && field.unit === 'percent')) &&
        (!widget.aggregation || widget.aggregation === 'auto' || widget.aggregation === 'mean' && dataset.grain === 'person'))
      const percentFields = fields.filter(field => field.unit === 'percent')
      const group = definition.widgets.find(widget => widget.dataset === dataset.id && widget.progressGroup)?.progressGroup ??
        (progressCard?.field ? { field: progressCard.field, target: progressCard.target } : percentFields.length === 1 ? { field: percentFields[0].id } : undefined)
      const entity = rowLabels[dataset.grain].entity
      if (!group) return <article className="panel export-summary-card" key={dataset.id}>
        <h3>{dataset.label}</h3><strong>{fmt.format(data.rows.length)} {entity}</strong>
        <dl>{fields.filter(field => field.unit === 'count').slice(0, 3).map(field => <div key={field.id}><dt>{field.label}</dt><dd>{shown(aggregate(data, field.id, { op: 'sum' }, dataset).value)}</dd></div>)}</dl>
      </article>
      const summary = summarizeProgress(dataset, data, group)
      const { counts } = summary
      return <article className="panel export-summary-card" key={dataset.id}>
        <h3>{dataset.label} · {fieldLabel(dataset, group.field)}</h3>
        <SummaryNumbers total={data.rows.length} entity={entity} summary={summary} exportMode />
        <ul className="export-distribution" aria-label="Distribusi progres">{bandKeys.map(key => <li key={key} data-band={key}>
          <span>{progressBands[key]}</span><div className="export-distribution-track"><span style={{ width: `${data.rows.length ? counts[key] / data.rows.length * 100 : 0}%` }} /></div><b>{fmt.format(counts[key])}</b>
        </li>)}</ul>
      </article>
    })}</div>
    <p className="export-summary-note">{sources.length > 4 && `Ringkasan 4 dari ${sources.length} sumber. `}Lihat laporan PDF untuk rincian lengkap.</p>
  </div>
}

function CardDetails({ title, dataset, report, children }: { title: string; dataset: Dataset; report: Report; children: () => ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="card-detail-trigger" aria-label={`Lihat rincian ${title}`} title="Lihat rincian" onClick={() => {
      dialog.current?.showModal()
      setOpen(true)
    }}><Maximize2 size={15} aria-hidden="true" /></button>
    <dialog ref={dialog} className="card-detail-dialog" aria-labelledby={heading} onClose={() => setOpen(false)}>
      <header><div><h2 id={heading}>{title}</h2><p>{dataset.label} · {conditionDate(report.condition.date)} · {report.condition.time} WIB{report.demo ? ' · Data sintetis' : ''}</p></div>
        <button className="icon-button" type="button" aria-label="Tutup rincian" onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" /></button>
      </header>
      {open && <div className="card-detail-body">{children()}</div>}
    </dialog>
  </>
}

function DetailTable({ columns, rows, rowHeader = 'Kabupaten / Kota', emptyMessage = 'Data wilayah belum tersedia.' }: { columns: string[]; rows: { code: string; name: string; values: string[] }[]; rowHeader?: string; emptyMessage?: string }) {
  if (!rows.length) return <p className="empty-inline">{emptyMessage}</p>
  return <div className="table-scroll" tabIndex={0} role="region" aria-label={`Angka per ${rowHeader.toLowerCase()}`}>
    <table><thead><tr><th scope="col">{rowHeader}</th>{columns.map((label, index) => <th scope="col" key={index}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.code}><th scope="row">{row.name}{/^\d{16}$/.test(row.code) && row.name !== row.code && <small className="sub-sls-code">{row.code}</small>}</th>{row.values.map((value, index) => <td key={index}>{value}</td>)}</tr>)}</tbody>
    </table>
  </div>
}

function Metric({ widget, dataset, report, print }: { widget: Widget; dataset: Dataset; report: Report; print: boolean }) {
  const data = report.data[dataset.id] ?? empty
  const previous = report.baseline?.[dataset.id]
  const field = dataset.fields.find(item => item.id === widget.field)
  const cardFormula = widget.formula?.trim() || undefined
  const cardFilter = widget.filter
  const result = cardFilter
    ? evaluateCardFilter(data, dataset, cardFilter, widget.type === 'progress')
    : cardFormula
      ? { ...evaluateCardFormula(cardFormula, dataset, data), actual: null, target: null }
      : indicator(data, dataset, widget.field!, widget.target, widget.aggregation)
  const change = delta(data, previous, dataset, widget.field ?? '', widget.target, widget.aggregation, cardFormula, cardFilter, widget.type === 'progress')
  const value = result.value
  const ratio = typeof value === 'number' && result.percent ? value : null
  const metricColor = dataset.id === 'nonub' ? ' metric-green' : dataset.id === 'ub' ? ' metric-orange' : ''
  const difference = change.value == null ? null : Math.abs(change.value * (result.percent ? 100 : 1))
  const direction = difference == null || fmt.format(difference) === '0' ? null : change.value! < 0 ? 'Turun' : 'Naik'
  const deltaLabel = difference == null ? '—' : direction ? `${direction} ${fmt.format(difference)}${result.percent ? ' poin persentase' : ''}` : 'Tetap'
  const comparisonReason = change.reason === 'Kondisi H−1 belum tersedia.'
    ? report.baselineReason === 'Definisi atau sumber H−1 berbeda.' ? report.baselineReason : `Belum ada data ${conditionDate(previousDay(report.condition.date))}.`
    : change.reason
  const stage = widget.field as keyof typeof pesPace.offsets
  const pace = report.template === 'pes' && widget.target === 'target' && (dataset.id === 'nonub' || dataset.id === 'ub') && Object.hasOwn(pesPace.offsets, stage)
    ? weightedTarget(data.rows.flatMap(row => {
      const day = pesRegions.find(entry => entry[0] === row.code)?.[4]
      return day ? [{ target: Number(row.values.target ?? 0), deadline: `2026-11-${day}` }] : []
    }), report.condition.date, pesPace.start, pesPace.offsets[stage]) : null
  const people = dataset.grain === 'person'
  const { entity, rowHeader, emptyMessage } = rowLabels[dataset.grain]
  const aggText: Record<string, string> = {
    sum: 'jumlah', mean: 'rata-rata', median: 'median', min: 'nilai minimum', max: 'nilai maksimum', variance: 'varians', stdev: 'simpangan baku', count: 'jumlah baris terisi',
  }
  return <article className={'panel metric' + metricColor}>
    <div className="metric-head"><div><span className="metric-label">{dataset.label}</span><h3>{widget.title}</h3></div>
      {!print && <CardDetails title={widget.title} dataset={dataset} report={report}>{() => {
        const h1 = previous && (cardFilter
          ? evaluateCardFilter(previous, dataset, cardFilter, widget.type === 'progress').value
          : cardFormula
            ? evaluateCardFormula(cardFormula, dataset, previous).value
            : indicator(previous, dataset, widget.field!, widget.target, widget.aggregation).value)
        const label = field?.label ?? widget.title
        const target = widget.target
        const opSym: Record<string, string> = { gte: '≥', gt: '>', eq: '=', lte: '≤', lt: '<', neq: '≠' }
        const methodText = cardFilter ? `Cara hitung: jumlah ${entity} dengan ${fieldLabel(dataset, cardFilter.field)} ${opSym[cardFilter.op] ?? cardFilter.op} ${cardFilter.value} dari total ${data.rows.length} ${entity}.` : cardFormula ? `Rumus kartu: ${cardFormula}` :
          target ? `Cara hitung: jumlah ${label} dibagi jumlah ${fieldLabel(dataset, target)} pada ${entity} dengan kedua angka tersedia.` :
          widget.aggregation && widget.aggregation !== 'auto' ? `Cara hitung: ${aggText[widget.aggregation]} ${label} dari ${entity} yang memiliki nilai.` :
          result.percent ? (people ? 'Cara hitung: rata-rata dari seluruh petugas yang memiliki nilai.' : 'Angka provinsi memakai rekap resmi dari sumber. Tabel menampilkan angka tiap wilayah.') : `Cara hitung: jumlah ${label} dari ${entity} yang memiliki nilai.`
        return <>
          <dl className="detail-facts">
            <div><dt>Nilai saat ini</dt><dd>{shown(value, result.percent ? 'percent' : 'number')}</dd></div>
            <div><dt>Pembanding{previous && ` · ${conditionDate(report.baselineCondition?.date ?? previousDay(report.condition.date))}${report.baselineCondition?.date === report.condition.date ? ` ${report.baselineCondition.time} WIB` : ''}`}</dt><dd>{shown(h1, result.percent ? 'percent' : 'number')}</dd></div>
            <div><dt>Perubahan</dt><dd>{deltaLabel}</dd></div>
          </dl>
          <p>{methodText}</p>
          {comparisonReason && <p>{comparisonReason}</p>}
          {pace !== null && <p>Target waktu {pct.format(pace)} dihitung dari tenggat masing-masing wilayah, dengan bobot sesuai target penugasan.</p>}
          {!cardFormula && widget.field && <DetailTable rowHeader={rowHeader} emptyMessage={emptyMessage} columns={target ? [label, fieldLabel(dataset, target), 'Capaian'] : [label]} rows={data.rows.map(row => {
            const actual = row.values[widget.field!]
            const goal = target ? row.values[target] : null
            const values = [shown(actual, field?.unit)]
            if (target) values.push(shown(goal), shown(typeof actual === 'number' && typeof goal === 'number' && goal > 0 ? actual / goal : null, 'percent'))
            return { ...row, values }
          })} />}
        </>
      }}</CardDetails>}
    </div>
    <div className="metric-amount"><strong>{shown(value, result.percent ? 'percent' : 'number')}</strong>{difference != null &&
      <span className={'delta ' + (!direction ? 'delta-none' : direction === 'Turun' ? 'delta-down' : 'delta-up')}>{direction === 'Turun' ? <ArrowDown size={12} aria-hidden="true" /> : direction && <ArrowUp size={12} aria-hidden="true" />} {deltaLabel}</span>}</div>
    {widget.type === 'progress' && <div className="progress-track" aria-hidden="true"><span className="chart-fill" style={{ transform: `scaleX(${Math.max(0, Math.min(1, ratio ?? 0))})` }} /></div>}
    <div className="metric-foot">{cardFilter ? <span><b>{shown(result.actual)}</b> dari {shown(result.target)} {entity}</span> : widget.target && !cardFormula ? <span><b>{shown(result.actual)}</b> dari {shown(result.target)} {dataset.grain === 'sub_sls' ? 'assignment' : 'target'}</span> : <span>{result.reason ?? `${result.coverage} ${entity} tercatat`}</span>}<span className="comparison-reason">{comparisonReason ?? 'vs. H−1'}</span></div>
    {pace !== null && <div className="metric-foot pace" title={ratio != null && ratio >= pace ? 'Mencapai target waktu' : 'Di bawah target waktu'}><span>Target waktu</span><b>{pct.format(pace)}</b></div>}
  </article>
}

function Bars({ widget, dataset, report, print }: { widget: Widget; dataset: Dataset; report: Report; print: boolean }) {
  const data = report.data[dataset.id] ?? empty
  const unit = widget.target ? 'percent' : dataset.fields.find(field => field.id === widget.field)?.unit
  const series = [...new Set([widget.field!, ...(widget.fields ?? [])])].map((id, index) => ({ id, label: fieldLabel(dataset, id), color: barColors[index] }))
  const rows = data.rows.map(row => {
    const target = row.values[widget.target ?? '']
    const bars = series.map(item => {
      const raw = row.values[item.id]
      return typeof raw !== 'number' ? null : widget.target ? typeof target === 'number' && target > 0 ? raw / target : null : raw
    })
    return { ...row, bars }
  })
  const sorted = rows.toSorted((a, b) => (b.bars[0] ?? -Infinity) - (a.bars[0] ?? -Infinity))
  const visible = print ? sorted : sorted.slice(0, series.length > 1 ? groupedBarLimit : singleBarLimit)
  const high = rows.reduce((value, row) => Math.max(value, ...row.bars.map(bar => bar ?? 0)), unit === 'percent' ? 1 : 0)
  const low = rows.reduce((value, row) => Math.min(value, ...row.bars.map(bar => bar ?? 0)), 0)
  const range = high - low || 1
  const zero = (0 - low) / range * 100
  const { entity, rowHeader, emptyMessage } = rowLabels[dataset.grain]
  return <article className="panel chart bars-panel">
    <div className="chart-title"><div><h3>{widget.title}</h3>{widget.description && <p>{widget.description}</p>}</div>
      {!print && <CardDetails title={widget.title} dataset={dataset} report={report}>{() => <>
        <p>{widget.target ? `Angka tiap ${entity} dihitung dengan membagi indikator dengan ${fieldLabel(dataset, widget.target)}. Baris tanpa pembagi positif ditandai kosong.` : `Batang membandingkan nilai yang tercatat di setiap ${entity}.`}</p>
        <DetailTable rowHeader={rowHeader} emptyMessage={emptyMessage} columns={series.map(item => item.label)} rows={sorted.map(row => ({ ...row, values: row.bars.map(value => shown(value, unit)) }))} />
      </>}</CardDetails>}
    </div>
    {series.length > 1 && <div className="series-legend">{series.map(item => <span key={item.id}><i style={{ background: item.color }} />{item.label}</span>)}</div>}
    {rows.length ? <div className="bar-list" aria-label={widget.title}>{visible.map(row => <div key={row.code} className={series.length > 1 ? 'bar-group' : undefined}>
      {row.bars.map((bar, index) => {
        const offset = (Math.min(0, bar ?? 0) - low) / range * 100
        const size = Math.abs(bar ?? 0) / range
        return <div className="bar-row" key={series[index].id}><span title={row.name}>{index === 0 ? row.name : <span aria-hidden="true">&nbsp;</span>}</span>
          {series.length > 1 && <span className="sr-only">{series[index].label}</span>}
          <span aria-hidden="true" className="bar-track">{low < 0 && <span className="bar-zero" style={{ left: `${zero}%` }} />}
            <i className="chart-fill" style={{ transform: `translateX(${offset}%) scaleX(${size})`, background: series[index].color }} />
          </span><b>{shown(bar, unit)}</b></div>
      })}
    </div>)}</div> : <p className="empty-inline">{emptyMessage}</p>}
    {visible.length < sorted.length && <p className="chart-caption">{visible.length} dari {sorted.length} {entity}, diurutkan menurut {series[0].label}.</p>}
  </article>
}

function Donut({ widget, dataset, report, print }: { widget: Widget; dataset: Dataset; report: Report; print: boolean }) {
  const data = report.data[dataset.id] ?? empty
  const { rowHeader, emptyMessage } = rowLabels[dataset.grain]
  const stats = (widget.fields ?? []).map((id, index) => ({ id, label: fieldLabel(dataset, id), amount: Number(aggregate(data, id).value ?? 0), color: stateColors[index % stateColors.length] }))
  const total = stats.reduce((sum, item) => sum + item.amount, 0)
  let position = 0
  return <article className="panel chart donut-panel">
    <div className="chart-title"><div><h3>{widget.title}</h3><p>{widget.description || `Komposisi ${dataset.label}`}</p></div>
      {!print && <CardDetails title={widget.title} dataset={dataset} report={report}>{() => <>
        <p>Persentase membagi jumlah tiap status dengan total seluruh status yang ditampilkan.</p>
        <DetailTable rowHeader={rowHeader} emptyMessage={emptyMessage} columns={stats.map(item => item.label)} rows={data.rows.map(row => ({ ...row, values: stats.map(item => shown(row.values[item.id])) }))} />
      </>}</CardDetails>}
    </div>
    <div className="donut-body">
      <div className="donut">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="42" fill="none" stroke="var(--wash)" strokeWidth="12" />
          {stats.map(item => {
            const size = total ? item.amount / total * 100 : 0
            const offset = position
            position += size
            return <circle key={item.id} className="donut-segment" cx="50" cy="50" r="42" pathLength="100" fill="none" stroke={item.color} strokeWidth="12"
              style={{ strokeDasharray: `${size} 100`, strokeDashoffset: -offset }} />
          })}
        </svg>
        <span><strong>{total ? fmt.format(total) : '—'}</strong><small>{total ? `Total ${dataset.label}` : 'Data kosong'}</small></span>
      </div>
      <div className="legend">{stats.map(item => <div className="legend-row" key={item.id}><span><i style={{ background: item.color }} /> {item.label}</span><b>{fmt.format(item.amount)}</b><small>{total ? pct.format(item.amount / total) : '—'}</small></div>)}</div>
    </div>
  </article>
}

function Collection({ reports, print }: { reports: CollectionReport[]; print: boolean }) {
  const [selected, setSelected] = useState(reports.length - 1)
  const status = (value: boolean | null) => value == null ? '—' : value ? 'Sudah' : 'Belum'
  return <div className="collections">
    {!print && <label className="check">Kondisi pengumpulan <select value={selected} onChange={event => setSelected(Number(event.target.value))}>{reports.map((report, index) => <option value={index} key={index}>{conditionDate(report.date)}{report.time && ` · ${report.time} WIB`}</option>)}</select></label>}
    {(print ? reports : reports.slice(selected, selected + 1)).map(report => <div className="table-scroll" key={`${report.date}-${report.time}`}>
      {print && <p className="collection-label">{conditionDate(report.date)}{report.time && ` · ${report.time} WIB`}</p>}
      <table><thead><tr><th scope="col">Kabupaten / Kota</th><th scope="col">Backup</th><th scope="col">Split</th><th scope="col">Diterima</th></tr></thead>
      <tbody>{report.rows.map(row => <tr key={row.code}><th scope="row">{row.name}</th><td>{status(row.backup)}</td><td>{status(row.split)}</td><td>{row.received ?? '—'}</td></tr>)}</tbody></table>
    </div>)}
  </div>
}

type VillageGrouping = { enabled: boolean; onChange: (enabled: boolean) => void }

function AreaTable({ widget, dataset, report, print, sort, onSort, page, villageGrouping }: { widget: Widget; dataset: Dataset; report: Report; print: boolean; sort?: Sorts[string]; onSort?: (sort: Sorts[string] | undefined) => void; page?: number; villageGrouping?: VillageGrouping }) {
  const [query, setQuery] = useState('')
  const [band, setBand] = useState<ProgressBand | 'all'>('all')
  const [colFilters, setColFilters] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [fetched, setFetched] = useState<Record<string, DataRow[]>>({})
  const [loading, setLoading] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  const data = report.data[dataset.id] ?? empty
  const people = dataset.grain === 'person'
  const subSls = dataset.grain === 'sub_sls'
  const { entity, rowHeader } = rowLabels[dataset.grain]
  const rowLabel = dataset.grain === 'district' ? 'kabupaten/kota' : entity
  const term = query.toLocaleLowerCase('id-ID').trim()
  const categoryParts = (value: Value): string[] => {
    if (typeof value !== 'string') return []
    const trimmed = value.trim()
    if (!trimmed) return []
    return trimmed.includes(', ') ? trimmed.split(', ').map(part => part.trim()).filter(Boolean) : [trimmed]
  }
  const categoryFilters = useMemo(() => {
    const result: { id: string; label: string; options: { key: string; label: string; count: number }[] }[] = []
    for (const id of widget.fields ?? []) {
      const field = dataset.fields.find(item => item.id === id)
      if (!field || field.unit !== 'category') continue
      const counts = new Map<string, { label: string; count: number }>()
      for (const row of data.rows) {
        const seen = new Set<string>()
        for (const part of categoryParts(row.values[id])) {
          const key = categoryKey(part)
          if (seen.has(key)) continue
          seen.add(key)
          const existing = counts.get(key)
          if (existing) existing.count++
          else counts.set(key, { label: part, count: 1 })
        }
      }
      if (counts.size >= 2 && counts.size <= 80) {
        const options = [...counts.entries()]
          .map(([key, item]) => ({ key, label: item.label, count: item.count }))
          .sort((a, b) => a.label.localeCompare(b.label, 'id-ID'))
        result.push({ id: field.id, label: field.label, options })
      }
    }
    return result
  }, [widget.fields, dataset.fields, data.rows])
  const activeColFilters = useMemo(() => Object.entries(colFilters).filter(([, value]) => Boolean(value)), [colFilters])
  const hasActiveFilters = Boolean(term || band !== 'all' || activeColFilters.length)
  const filteredBaseRows = useMemo(() => {
    if (!activeColFilters.length) return data.rows
    return data.rows.filter(row => activeColFilters.every(([fieldId, selectedKey]) =>
      categoryParts(row.values[fieldId]).some(part => categoryKey(part) === selectedKey)
    ))
  }, [data.rows, activeColFilters])
  const groupingEnabled = villageGrouping?.enabled ?? false
  const villages = useMemo(() => groupingEnabled ? villageGroups(filteredBaseRows, widget, dataset, term) : undefined, [groupingEnabled, filteredBaseRows, widget, dataset, term])
  const areaHeader = groupingEnabled ? 'Desa/kelurahan dan Sub-SLS' : rowHeader
  const searchLabel = subSls ? 'desa, nama SLS, atau kode Sub-SLS' : entity
  const group = widget.progressGroup
  const grouped = useMemo(() => {
    const counts = bandCounts()
    const bands = new Map<string, ProgressBand>()
    if (group) for (const row of data.rows) {
      const value = progressBand(row.values, group)
      counts[value]++
      bands.set(row.code, value)
    }
    return { counts, bands }
  }, [data.rows, group])
  const children = useMemo(() => {
    const result = new Map<string, DataRow[]>()
    for (const row of data.detail ?? []) if (row.parent) result.set(row.parent, [...(result.get(row.parent) ?? []), row])
    return result
  }, [data.detail])
  async function expand(parent: string) {
    if (expanded.has(parent)) { setExpanded(current => new Set([...current].filter(code => code !== parent))); return }
    if (villages?.children.has(parent)) { setExpanded(current => new Set(current).add(parent)); return }
    setError('')
    setLoading(current => new Set(current).add(parent))
    try {
      if (report.currentRelease && !Object.hasOwn(fetched, parent)) {
        const rows: DataRow[] = []
        let cursor: number | null = 0
        while (cursor !== null) {
          const params = new URLSearchParams({ release: report.currentRelease, dataset: dataset.id, parent, cursor: String(cursor) })
          const batch: { rows: DataRow[]; nextCursor: number | null } = await api(`/dashboards/${report.id}/children?${params}`)
          rows.push(...batch.rows)
          cursor = batch.nextCursor
        }
        setFetched(current => ({ ...current, [parent]: rows }))
      }
      setExpanded(current => new Set(current).add(parent))
    } catch (failure) { setError((failure as Error).message) }
    finally { setLoading(current => new Set([...current].filter(code => code !== parent))) }
  }
  const baselineByCode = useMemo(() => {
    const map = new Map<string, DataRow>()
    for (const row of report.baseline?.[dataset.id]?.rows ?? []) map.set(row.code, row)
    return map
  }, [report.baseline, dataset.id])
  const slsSubtitleField = useMemo(() => {
    const fields = dataset.fields.filter(field => field.enabled !== false && field.unit === 'category')
    return fields.find(field => /\b(?:nama sls|nama sub sls|nama jorong|jorong|sls)\b/i.test(field.label.replace(/[_-]+/g, ' ')) && !/\bkode\b/i.test(field.label))
      ?? fields.find(field => /\b(?:nama desa|nama kelurahan|desa|kelurahan)\b/i.test(field.label.replace(/[_-]+/g, ' ')) && !/\bkode\b/i.test(field.label))
  }, [dataset.fields])
  const badgeTones = useMemo(() => {
    const tones = new Map<string, Map<string, number>>()
    for (const id of widget.badgeFields ?? []) {
      const categories = new Set<string>()
      for (const rows of [data.rows, data.detail ?? []]) for (const row of rows) {
        const value = row.values[id]
        if (typeof value === 'string' && value.trim()) categories.add(categoryKey(value))
      }
      tones.set(id, new Map([...categories].sort().map((value, index) => [value, index % categoryToneCount])))
    }
    return tones
  }, [data.rows, data.detail, widget.badgeFields])
  const columns = useMemo<ColumnDef<DataRow>[]>(() => [
    { id: 'name', header: areaHeader, accessorFn: row => row.name },
    ...(widget.fields ?? []).map(id => {
      const field = dataset.fields.find(item => item.id === id)
      return {
        id,
        header: field?.label ?? id,
        accessorFn: (row: DataRow) => row.values[id],
        cell: (context: { getValue: () => unknown; row: { original: DataRow } }) => {
          const val = context.getValue() as Value
          const tones = badgeTones.get(id)
          if (tones && field?.unit === 'category' && typeof val === 'string' && val.trim()) {
            const parts = val.includes(', ') ? val.split(', ').filter(Boolean) : [val]
            if (parts.length > 1) {
              const preview = parts.slice(0, 3)
              const rest = parts.length - preview.length
              return <div className="cell-stack" title={val}>
                {preview.map((part, idx) => <span key={idx} className="category-badge" data-tone={semanticBadgeTone(part) ?? tones.get(categoryKey(part)) ?? (idx % categoryToneCount)}>{part}</span>)}
                {rest > 0 && <small className="cell-stack-more">+{rest} lainnya</small>}
              </div>
            }
            return <span className="category-badge" data-tone={semanticBadgeTone(val) ?? tones.get(categoryKey(val))}>{val}</span>
          }
          if (field?.unit === 'category' && typeof val === 'string' && val.includes(', ')) {
            const parts = val.split(', ').filter(Boolean)
            if (parts.length > 1) {
              const preview = parts.slice(0, 3)
              const rest = parts.length - preview.length
              return <div className="cell-stack" title={val}>
                {preview.map((part, idx) => <span key={idx}>{part}</span>)}
                {rest > 0 && <small className="cell-stack-more">+{rest} lainnya</small>}
              </div>
            }
          }
          const formatted = shown(val, field?.unit)
          const showDelta = widget.deltaFields ? widget.deltaFields.includes(id) : true
          if (showDelta && field && ['count', 'number', 'percent'].includes(field.unit) && typeof val === 'number') {
            const prev = baselineByCode.get(context.row.original.code)?.values[id]
            if (typeof prev === 'number' && Number.isFinite(prev)) {
              const diff = val - prev
              if (Math.abs(diff) > 1e-6) {
                const sign = diff > 0 ? '+' : ''
                let deltaText = ''
                if (field.unit === 'percent') deltaText = `${sign}${deltaFmt.format(diff * 100)} pp`
                else if (prev !== 0) deltaText = `${sign}${deltaFmt.format((diff / Math.abs(prev)) * 100)}%`
                else deltaText = `${sign}${fmt.format(diff)}`
                const shortDate = (iso: string) => {
                  const [y, m, d] = iso.split('-').map(Number)
                  if (!y || !m || !d) return iso
                  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short' }).format(new Date(Date.UTC(y, m - 1, d)))
                }
                const periodTag = report.baselineCondition
                  ? report.baselineCondition.date === report.condition.date
                    ? `${report.baselineCondition.time} WIB`
                    : shortDate(report.baselineCondition.date)
                  : ''
                const prevLabel = report.baselineCondition
                  ? `Perubahan terhadap nilai sebelumnya (${conditionDate(report.baselineCondition.date)} · ${report.baselineCondition.time} WIB): ${shown(prev, field.unit)}`
                  : `Perubahan terhadap nilai periode sebelumnya: ${shown(prev, field.unit)}`
                return <div className="cell-metric">
                  <span>{formatted}</span>
                  <small className={diff > 0 ? 'cell-delta up' : 'cell-delta down'} title={prevLabel}>{deltaText}</small>
                  <small className="cell-prev" title={prevLabel}>dr {shown(prev, field.unit)}{periodTag ? ` (${periodTag})` : ''}</small>
                </div>
              }
            }
          }
          return formatted
        },
      }
    }),
    ...(print && group ? [{ id: 'progress_band', header: 'Kelompok progres', accessorFn: (row: DataRow) => progressBands[grouped.bands.get(row.code) ?? 'unknown'] }] : []),
  ], [widget.fields, widget.deltaFields, dataset.fields, grouped, group, areaHeader, print, baselineByCode, badgeTones, report.baselineCondition])
  const rows = useMemo(() => {
    const sorted = (rows: DataRow[]) => sort ? sortRows(rows, sort.field, sort.reverse) : rows
    if (villages) return sorted(villages.parents).flatMap(parent => term || expanded.has(parent.code)
      ? [parent, ...sorted(villages.children.get(parent.code)!)] : [parent])
    const matches = (row: DataRow) => [row.name, row.code, row.village?.name, row.village?.subdistrict].join(' ').toLocaleLowerCase('id-ID').includes(term)
    const selected = term ? filteredBaseRows.filter(row => matches(row) || data.detail?.some(child => child.code.startsWith(`${row.code}/`) && matches(child))) : filteredBaseRows
    const visit = (list: DataRow[]): DataRow[] => sorted(list).flatMap(row => {
      const descendants = fetched[row.code] ?? children.get(row.code) ?? []
      if (!print && !expanded.has(row.code) && !term) return [row]
      const filtered = term && !matches(row) ? descendants.filter(child => matches(child) || data.detail?.some(other => other.code.startsWith(`${child.code}/`) && matches(other))) : descendants
      return [row, ...visit(filtered)]
    })
    return visit(band === 'all' || !group || print ? selected : selected.filter(row => grouped.bands.get(row.code) === band))
  }, [filteredBaseRows, data.detail, term, sort, print, children, fetched, expanded, band, group, grouped, villages])
  const visibleCount = villages ? [...villages.children.values()].reduce((total, rows) => total + rows.length, 0) : rows.filter(row => !row.parent).length
  const [pageChoice, setPageChoice] = useState<{ rows: typeof rows; index: number }>()
  const pageSize = print ? 40 : 30
  const paginated = !print && rows.length > pageSize
  const pageIndex = page ?? (pageChoice?.rows === rows ? pageChoice.index : 0)
  const displayRows = useMemo(() => page != null || paginated
    ? rows.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize) : rows, [rows, page, paginated, pageIndex, pageSize])
  const table = useReactTable({ data: displayRows, columns, getCoreRowModel: getCoreRowModel(), getRowId: row => row.code })
  const showFooter = widget.provinceFooter?.enabled && (page == null || (page + 1) * pageSize >= rows.length)
  function toggle(field: string) {
    const next = sort?.field !== field ? { field, reverse: false } : sort.reverse ? undefined : { field, reverse: true }
    onSort?.(next)
  }
  function downloadFilteredExcel() {
    const selectedFields = (widget.fields ?? []).map(id => dataset.fields.find(item => item.id === id)).filter((f): f is Field => Boolean(f))
    const hasDistinctCode = rows.some(row => row.code && row.code !== row.name)
    const exportRows = rows.map(row => {
      const record: Record<string, string | number | null> = {}
      if (hasDistinctCode) record[rowHeader] = row.code
      record[people ? 'Nama Petugas' : subSls ? 'Nama SLS / Wilayah' : rowHeader] = row.name
      if (slsSubtitleField) {
        const sub = row.values[slsSubtitleField.id]
        if (typeof sub === 'string' && sub.trim() && !selectedFields.some(f => f.id === slsSubtitleField.id)) {
          record[slsSubtitleField.label] = sub.trim()
        }
      }
      for (const field of selectedFields) {
        const raw = row.values[field.id]
        if (raw == null) { record[field.label] = ''; continue }
        if (field.unit === 'percent' && typeof raw === 'number') {
          record[field.label] = Number((raw * 100).toFixed(2))
        } else if (field.unit === 'datetime' && typeof raw === 'string') {
          record[field.label] = formatDateTime(raw)
        } else {
          record[field.label] = raw
        }
      }
      return record
    })
    const sheet = XLSX.utils.json_to_sheet(exportRows)
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, widget.title.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Data')
    const slug = widget.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'tabel'
    XLSX.writeFile(book, `${slug}-${report.condition.date}${hasActiveFilters ? '-filtered' : ''}.xlsx`)
  }
  return <article className="panel area-panel" data-widget-id={widget.id}>
    <div className="area-title"><div><h3>{widget.title}</h3><p>{visibleCount}{!print && hasActiveFilters ? ' dari ' + data.rows.length : ''} {rowLabel}{villages && ` · ${villages.parents.length} desa/kelurahan`}{term && ' sesuai pencarian'}{activeColFilters.length > 0 && ' · difilter'}</p></div>
      {!print && <div className="area-actions">
        {villageGrouping && <label className="check village-grouping"><input type="checkbox" checked={groupingEnabled} onChange={event => villageGrouping.onChange(event.target.checked)} /> Kelompokkan per desa/kelurahan</label>}
        <label className="search compact-search"><Search size={16} /><input aria-label={`Cari ${searchLabel} pada ${dataset.label}`} value={query} onChange={event => setQuery(event.target.value)} placeholder={subSls ? 'Cari desa atau Sub-SLS…' : `Cari ${entity}…`} /></label>
        <button type="button" className="button subtle table-export-button" disabled={!rows.length} onClick={downloadFilteredExcel} title={hasActiveFilters ? `Unduh ${rows.length} baris hasil filter ke Excel` : `Unduh ${rows.length} baris ke Excel`}><Download size={15} aria-hidden="true" /> Unduh Excel</button>
      </div>}
    </div>
    {!print && categoryFilters.length > 0 && <div className="table-category-filters" role="group" aria-label={`Filter kolom kategorik pada ${dataset.label}`}>
      {categoryFilters.map(filter => {
        const selected = colFilters[filter.id] ?? ''
        return <label key={filter.id} className={selected ? 'category-filter active' : 'category-filter'}>
          <span>{filter.label}</span>
          <select
            aria-label={`Filter ${filter.label}`}
            value={selected}
            onChange={event => {
              const next = event.target.value
              setColFilters(current => {
                const copy = { ...current }
                if (next) copy[filter.id] = next
                else delete copy[filter.id]
                return copy
              })
            }}
          >
            <option value="">Semua ({filter.options.length})</option>
            {filter.options.map(opt => <option key={opt.key} value={opt.key}>{opt.label} ({opt.count})</option>)}
          </select>
        </label>
      })}
      {activeColFilters.length > 0 && <button type="button" className="text-button category-filter-reset" onClick={() => setColFilters({})}>Reset filter</button>}
    </div>}
    {!print && group && <>
      <div className="segmented progress-groups" role="group" aria-label="Kelompok progres petugas">
        <button type="button" className={band === 'all' ? 'selected' : ''} aria-pressed={band === 'all'} onClick={() => setBand('all')}>Semua ({data.rows.length})</button>
        {bandKeys.map(key => <button type="button" key={key} className={band === key ? 'selected' : ''} aria-pressed={band === key} onClick={() => setBand(key)}>
          {progressBands[key]} ({grouped.counts[key]})
        </button>)}
      </div>
      <label className="progress-filter-select">Kelompok progres<select aria-label="Kelompok progres" value={band} onChange={event => setBand(event.target.value as ProgressBand | 'all')}>
        <option value="all">Semua ({data.rows.length})</option>
        {bandKeys.map(key => <option value={key} key={key}>{progressBands[key]} ({grouped.counts[key]})</option>)}
      </select></label>
    </>}
    {error && <p className="empty-inline" role="alert">{error}</p>}
    <div className={people && !print ? 'table-scroll person-table-scroll' : 'table-scroll'} tabIndex={print ? undefined : 0} aria-label={`Tabel ${dataset.label}`} role={print ? undefined : 'region'}><table>
      <thead>{table.getHeaderGroups().map(group => <tr key={group.id}>{group.headers.map(header => <th key={header.id} scope="col" aria-sort={sort?.field === header.id ? sort.reverse ? 'descending' : 'ascending' : undefined}>
        {print ? flexRender(header.column.columnDef.header, header.getContext()) : <button onClick={() => toggle(header.id)}>{flexRender(header.column.columnDef.header, header.getContext())} {sort?.field === header.id ? sort.reverse ? <ArrowDown size={13} /> : <ArrowUp size={13} /> : <ChevronsUpDown size={13} />}</button>}
      </th>)}</tr>)}</thead>
      <tbody>{table.getRowModel().rows.map(row => {
        const villageRows = villages?.children.get(row.id)
        const open = expanded.has(row.id)
        const name = row.original.name
        const villageLabel = villageRows && <span className="village-info"><b>{name}</b><small>{row.original.village?.subdistrict && `${row.original.village.subdistrict} · `}{row.id} · {villageRows.length} Sub-SLS</small></span>
        const indent = subSls && row.original.parent ? 27 : (row.id.split('/').length - 1) * 11
        return <tr key={row.id} className={villageRows ? 'village-row' : row.original.parent ? 'child-row' : undefined}>{row.getVisibleCells().map((cell, index) => index === 0 ? <th scope="row" key={cell.id}>
          {villageRows ? (term ? villageLabel : <button type="button" className="village-disclosure" aria-expanded={open} aria-label={`${open ? 'Ciutkan' : 'Buka rincian'} ${name}`} onClick={() => void expand(row.id)}>
            {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}{villageLabel}
          </button>) : <span className={subSls ? 'region-name sub-sls-name' : 'region-name'} style={{ paddingInlineStart: people ? undefined : `${indent}px` }}>
            {!print && !term && children.has(row.id) && <button type="button" className="expand-button" aria-expanded={open} aria-label={`${open ? 'Ciutkan' : 'Buka rincian'} ${name}`} disabled={loading.has(row.id)} onClick={() => void expand(row.id)}>{open ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}</button>}
            {(() => {
              const subRaw = slsSubtitleField ? row.original.values[slsSubtitleField.id] : undefined
              const subText = typeof subRaw === 'string' && subRaw.trim() ? subRaw.trim() : undefined
              if (!people && subText && /^\d{10,16}$/.test(name)) {
                return <span className="stacked-identity"><strong>{subText}</strong><small>{name}</small></span>
              }
              if (people && subText) {
                const items = subText.split(', ').filter(Boolean)
                const compact = items.length > 2 ? `${items.slice(0, 2).join(', ')} (+${items.length - 2} lainnya)` : subText
                return <span className="stacked-identity"><strong>{name}</strong><small title={subText}>{compact}</small></span>
              }
              return <><span>{name}</span>{!people && (!subSls || name !== row.id) && <small>{row.id}</small>}</>
            })()}
          </span>}
        </th> : <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>
      })}</tbody>
      {showFooter && !people && <tfoot><tr><th scope="row">{subSls ? 'Total cakupan' : 'Provinsi Sumatera Barat'}{query && <small>{subSls ? 'Seluruh Sub-SLS' : 'Seluruh provinsi'}</small>}</th>{(widget.fields ?? []).map(id => {
        const field = dataset.fields.find(field => field.id === id)
        const result = aggregate(data, id, widget.provinceFooter?.rules[id] ?? { op: field?.unit === 'count' ? 'sum' : 'none' }, dataset)
        return <td key={id} title={result.reason ?? `${result.coverage} dari ${data.rows.length} ${entity}`}>
          {shown(result.value, widget.provinceFooter?.rules[id]?.op === 'ratioOfSums' ? 'percent' : field?.unit)}
          {print && result.reason && <small>{result.reason}</small>}
        </td>
      })}</tr></tfoot>}
    </table></div>
    {!rows.length && <p className="empty-inline">Tidak ada {entity} yang cocok. {!print && hasActiveFilters &&
      <button type="button" className="text-button" onClick={() => { setQuery(''); setBand('all'); setColFilters({}) }}>Tampilkan semua</button>}</p>}
    {paginated && <div className="result-pagination" aria-label={`Halaman ${entity}`}>
      <button className="button subtle" type="button" disabled={pageIndex === 0} onClick={() => setPageChoice({ rows, index: pageIndex - 1 })}>Sebelumnya</button>
      <span role="status">{fmt.format(pageIndex * pageSize + 1)}–{fmt.format(Math.min(rows.length, (pageIndex + 1) * pageSize))} dari {fmt.format(rows.length)} · Hal. {pageIndex + 1}/{Math.ceil(rows.length / pageSize)}</span>
      <button className="button subtle" type="button" disabled={(pageIndex + 1) * pageSize >= rows.length} onClick={() => setPageChoice({ rows, index: pageIndex + 1 })}>Berikutnya</button>
    </div>}
  </article>
}

export type LayoutControls = {
  before: (widget: Widget) => ReactNode;
  drop: (widget: Widget) => Pick<React.HTMLAttributes<HTMLDivElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'> & { 'data-drop'?: boolean };
  end: ReactNode;
  unavailable?: ReadonlySet<string>;
}

export function DashboardWidgets({ report, sorts = {}, onSort, print = false, layout }: {
  report: Report; sorts?: Sorts; onSort?: (id: string, sort: Sorts[string] | undefined) => void; print?: boolean; layout?: LayoutControls;
}) {
  const [active, setActive] = useState<Record<string, string>>({})
  const [groupedByVillage, setGroupedByVillage] = useState<Record<string, boolean>>({})
  const [wideTable, setWideTable] = useState<string>()
  const { definition } = report
  const widget = (item: Widget, page?: number) => {
    const dataset = definition.datasets.find(dataset => dataset.id === item.dataset)
    const resolve = (text?: string) => text ? interpolateTemplate(text, definition.datasets, report.data, dataset) : text
    if (item.type === 'text') return <article className="panel resource text-card"><span className="metric-icon"><FileText size={19} /></span><h3>{resolve(item.title)}</h3><p className="text-card-body">{resolve(item.description) || 'Tambahkan teks keterangan pada editor komponen.'}</p></article>
    if (item.type === 'day_counter') {
      const cfg = item.dayCounter ?? { startDate: report.condition.date, prefix: item.title || 'Monitoring', unitLabel: 'Hari', startNumber: 1, mode: 'condition' as const }
      const todayWib = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
      const refDate = cfg.mode === 'today' ? todayWib : report.condition.date
      const diffDays = Math.round((Date.parse(`${refDate}T00:00:00Z`) - Date.parse(`${cfg.startDate}T00:00:00Z`)) / 86_400_000)
      const dayNumber = diffDays >= 0 ? cfg.startNumber + diffDays : diffDays
      const headline = diffDays >= 0 ? `${cfg.unitLabel} ${dayNumber}` : `H−${Math.abs(diffDays)}`
      return <article className="panel metric day-counter-card">
        <div className="metric-head"><div><span className="metric-label">{cfg.prefix}</span><h3>{resolve(item.title) || `${cfg.prefix} – ${headline}`}</h3></div><span className="metric-icon"><CalendarDays size={18} /></span></div>
        <div className="metric-amount"><strong>{headline}</strong></div>
        {item.description && <p className="text-card-body">{resolve(item.description)}</p>}
        <div className="metric-foot"><span>Mulai {conditionDate(cfg.startDate)}</span><span className="comparison-reason">{cfg.mode === 'today' ? 'Otomatis sesuai kalender' : `Kondisi ${conditionDate(refDate)}`}</span></div>
      </article>
    }
    if (item.type === 'schedule') return <article className="panel resource"><span className="metric-icon"><CalendarDays size={19} /></span><h3>{resolve(item.title)}</h3><p className="text-card-body">{resolve(item.description) || definition.period}</p>{report.collection?.length ? <Collection reports={report.collection} print={print} /> : null}</article>
    if (item.type === 'link' && item.url) return <article className="panel resource"><span className="metric-icon"><ExternalLink size={19} /></span><h3>{resolve(item.title)}</h3><p className="text-card-body">{resolve(item.description)}</p>{print ? <p>{item.url}</p> : <a href={item.url} target="_blank" rel="noopener noreferrer">Buka tautan <ArrowUpRight size={15} /><span className="sr-only"> (tab baru)</span></a>}</article>
    if (!dataset) return null
    if (item.type === 'progress' || item.type === 'kpi') return <Metric widget={item} dataset={dataset} report={report} print={print} />
    if (item.type === 'bars') return <Bars widget={{ ...item, description: resolve(item.description) }} dataset={dataset} report={report} print={print} />
    if (item.type === 'donut') return <Donut widget={{ ...item, description: resolve(item.description) }} dataset={dataset} report={report} print={print} />
    if (item.type === 'table') return <AreaTable key={item.id + report.currentRelease} widget={item} dataset={dataset} report={report} print={print} sort={sorts[item.id]} onSort={sort => onSort?.(item.id, sort)} page={page} villageGrouping={dataset.grain === 'sub_sls' && !print ? {
      enabled: groupedByVillage[dataset.id] ?? false,
      onChange: enabled => setGroupedByVillage(current => ({ ...current, [dataset.id]: enabled })),
    } : undefined} />
    return null
  }
  const grouped = (items: Widget[]) => <div className="dashboard-grid">{items.map(item => {
    const metric = metricTypes.has(item.type)
    const expandable = !layout && !print && item.type === 'table' && item.width !== 'full'
    const expanded = expandable && wideTable === item.id
    const width = expanded ? 'full' : metric && item.width === 'half' ? 'third' : item.width
    return <div className={`dashboard-cell widget-size-${width}${metric ? ' metric-cell' : ''}${expandable && !expanded ? ' compact-table-cell' : ''}`} key={item.id}
      data-layout-widget={layout ? item.id : undefined} {...layout?.drop(item)}>
      {layout?.before(item)}
      {expandable && <button className="button table-width-control" type="button" aria-pressed={expanded} onClick={() => setWideTable(expanded ? undefined : item.id)}><Maximize2 size={14} aria-hidden="true" /> {expanded ? 'Kembalikan lebar tabel' : 'Perlebar tabel'}</button>}
      {layout?.unavailable?.has(item.id) ? <p className="panel canvas-placeholder">Lengkapi pengaturan komponen.</p> : widget(item)}
    </div>
  })}</div>
  if (layout) return <div className={`dashboard-content design-canvas theme-${definition.theme}`}>
    {grouped(definition.widgets)}{layout.end}
  </div>
  const groups: { kind: 'metric' | 'table' | 'other'; items: Widget[] }[] = []
  for (const item of definition.widgets) {
    const topCard = metricTypes.has(item.type) || ((item.type === 'text' || item.type === 'day_counter') && item.width !== 'full')
    const kind = item.type === 'table' && (print || item.width === 'full') ? 'table' :
      topCard && groups.every(group => group.kind === 'metric') ? 'metric' : 'other'
    const last = groups.at(-1)
    if (last?.kind === kind) last.items.push(item)
    else groups.push({ kind, items: [item] })
  }
  const printHeading = <div className="print-heading"><b>{definition.title}</b><span>{conditionDate(report.condition.date)} · {report.condition.time} WIB{report.demo ? ' · Data sintetis' : ''}</span></div>
  return <div className={`dashboard-content theme-${definition.theme}`}>{print && <div className="report-export-part"><Hero report={report} /></div>}
    {groups.map((group, index) => {
      const key = group.items[0].id
      if (group.kind === 'table' && print) return group.items.flatMap(item => {
        const data = report.data[item.dataset ?? '']
        const length = (data?.rows.length ?? 0) + (data?.detail?.length ?? 0)
        return Array.from({ length: Math.max(1, Math.ceil(length / 40)) }, (_, page) => <div className="report-export-part export-table-part export-section-break" key={`${item.id}-${page}`}>{printHeading}{widget(item, page)}</div>)
      })
      if (group.kind === 'table') {
        const selected = group.items.find(item => item.id === active[key]) ?? group.items[0]
        const dataset = definition.datasets.find(dataset => dataset.id === selected.dataset)
        const { entity } = rowLabels[dataset?.grain ?? 'district']
        const data = dataset && report.data[dataset.id]
        const summary = dataset?.grain === 'person' && data && selected.progressGroup ? summarizeProgress(dataset, data, selected.progressGroup) : null
        return <section className="section" key={key}>
          {summary && data ? <SummaryNumbers total={data.rows.length} entity={entity} summary={summary} /> : <div className="section-heading"><h2>Rincian {entity}</h2></div>}
          {group.items.length > 1 && <div className="segmented" aria-label="Pilih tabel">{group.items.map(item => <button key={item.id} aria-pressed={selected.id === item.id} className={selected.id === item.id ? 'selected' : ''} onClick={() => setActive(current => ({ ...current, [key]: item.id }))}>{group.items.filter(other => other.dataset === item.dataset).length > 1 ? item.title : definition.datasets.find(dataset => dataset.id === item.dataset)?.label ?? item.title}</button>)}</div>}
          {widget(selected)}
        </section>
      }
      const firstMetrics = index === 0 && group.kind === 'metric'
      const section = <section className="section" key={key}>
        {group.kind === 'metric' && groups.findIndex(item => item.kind === 'metric') === index && <div className="section-heading"><h2>Ringkasan capaian</h2></div>}
        {grouped(group.items)}
      </section>
      return print ? <div className={firstMetrics ? 'report-export-part' : 'report-export-part export-section-break'} key={key}>{firstMetrics ? null : printHeading}{section}</div> : section
    })}
  </div>
}
