import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useReactTable, getCoreRowModel, flexRender, type ColumnDef } from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ArrowUpRight, CalendarDays, Check, ChevronDown, ChevronRight, ChevronsUpDown, Download, ExternalLink, FileText, Maximize2, RotateCw, Search, X } from 'lucide-react'
import type { CollectionReport, DataRow, Dataset, DatasetData, Field, Report, SummaryReportConfig, Value, Widget } from '../contracts/index'
import { formatDateTime } from '../contracts/datetime'
import { groupedBarLimit, singleBarLimit } from '../contracts/visualization'
import { aggregate, delta, evaluateCardFilter, evaluateCardFormula, indicator, interpolateTemplate, previousDay, progressBand, progressBands, progressRate, sortRows, weightedTarget, type ProgressBand } from '../metrics/index'
import { pesPace, pesRegions } from '../../templates/regions'
import { api, conditionDate, fmt, pct, type Sorts } from '../../apps/web/src/api'
import { villageGroups } from './village-groups'
import { Select } from '../../apps/web/src/select'
import { SUMBAR_DISTRICTS, SUMBAR_MAP_VIEWBOX } from './sumbar-map'

const stateColors = ['var(--report-series-3, var(--bps-orange))', 'var(--report-series-4, var(--bps-sky))', 'var(--report-series-2, var(--bps-green))', 'var(--report-accent, var(--brand))', 'var(--report-deep, var(--brand-dark))']
const barColors = ['var(--report-accent, var(--brand))', 'var(--report-series-2, var(--bps-green))', 'var(--report-series-3, var(--bps-orange))', 'var(--report-series-4, var(--bps-sky))']
const deltaFmt = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 })
const pct1 = new Intl.NumberFormat('id-ID', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })

function useCountUp(target: number | null | undefined, enabled: boolean, durationMs = 450) {
  const [display, setDisplay] = useState<number | null>(target ?? null)
  const prevRef = useRef<number>(typeof target === 'number' && Number.isFinite(target) ? target : 0)

  useEffect(() => {
    if (!enabled || typeof target !== 'number' || !Number.isFinite(target)) {
      setDisplay(target ?? null)
      if (typeof target === 'number' && Number.isFinite(target)) prevRef.current = target
      return
    }
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setDisplay(target)
      prevRef.current = target
      return
    }
    const from = prevRef.current === target ? 0 : prevRef.current
    const start = performance.now()
    let raf = 0
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs)
      const eased = 1 - Math.pow(1 - t, 3)
      setDisplay(from + (target - from) * eased)
      if (t < 1) {
        raf = requestAnimationFrame(step)
      } else {
        setDisplay(target)
        prevRef.current = target
      }
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target, enabled, durationMs])

  return display
}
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
  if (/\b(?:belum|ditolak|reject|rejected|revoked|error|gagal|batal|unmatched|tidak cocok|dummy)\b/.test(text)) return 'danger'
  if (/\b(?:mungkin|kemungkinan|perlu dicek|perlu diperiksa)\b/.test(text)) return 'warning'
  if (/^(?:match|cocok)$|\bketiganya terkait\b/.test(text)) return 'success'
  if (/\b(?:telah|sudah|selesai|completed|clean|disetujui|approved|tuntas)\b/.test(text)) return 'success'
  if (/\b(?:siap|proses|sedang|in progress|clerical|review|submitted|menunggu|pending|draft|open)\b/.test(text)) return 'warning'
  return undefined
}

/** One tone per category value: semantic when the wording says so, otherwise stable per value. */
export function categoryTone(value: string): string {
  const semantic = semanticBadgeTone(value)
  if (semantic) return semantic
  let code = 0
  for (const char of categoryKey(value)) code = (code * 31 + char.charCodeAt(0)) >>> 0
  return String(code % 5)
}

export const widgetLabels: Record<Widget['type'], string> = {
  progress: 'Kartu progres', kpi: 'Kartu angka', bars: 'Grafik batang', donut: 'Diagram donat', table: 'Tabel wilayah', text: 'Kartu teks', day_counter: 'Kartu hari kegiatan', schedule: 'Kartu jadwal', link: 'Kartu tautan', velocity: 'Tren & laju harian', map: 'Peta wilayah',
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

type RlDistrictMetric = { name: string; target: number; open: number; draft: number; done: number }

function findFieldByNames(fields: Field[], preferredId: string | undefined, patterns: RegExp[]): Field | undefined {
  if (preferredId) {
    const exact = fields.find(f => f.id === preferredId)
    if (exact) return exact
  }
  return fields.find(f => patterns.some(re => re.test(f.id) || re.test(f.label)))
}

function extractRlDistrictMetrics(dataset: Dataset, data: DatasetData | undefined, cfg?: SummaryReportConfig): Map<string, RlDistrictMetric> {
  const result = new Map<string, RlDistrictMetric>()
  if (!data?.rows?.length) return result
  const fields = dataset.fields.filter(f => f.public && f.enabled !== false)
  const isNum = (f: Field) => f.unit === 'count' || f.unit === 'number'
  const openFields = cfg?.openField
    ? fields.filter(f => f.id === cfg.openField)
    : fields.filter(f => isNum(f) && /\bopen\b/i.test(f.label))
  const draftFields = cfg?.draftField
    ? fields.filter(f => f.id === cfg.draftField)
    : fields.filter(f => isNum(f) && /\bdraft?\b/i.test(f.label))
  const rejectFields = fields.filter(f => isNum(f) && /\breject/i.test(f.label))
  const totalF = findFieldByNames(fields, cfg?.totalField, [/^target$/i, /^total$/i, /^assignment$/i, /\btotal\b/i, /\btarget\b/i, /\bassignment\b/i])
  const doneF = findFieldByNames(fields, cfg?.doneField, [/^selesai$/i, /^diolah$/i, /selain\s*open/i, /\bdiolah\b/i])

  const excludedIds = new Set<string>([
    ...openFields.map(f => f.id),
    ...draftFields.map(f => f.id),
    ...rejectFields.map(f => f.id),
    ...(totalF ? [totalF.id] : []),
    ...(doneF ? [doneF.id] : []),
  ])
  // Semua kolom status lain (Submit, Approved by admin, Completed by admin, Edited by admin, dll.) masuk ke Diolah
  const otherStatusFields = fields.filter(
    f => isNum(f) && !excludedIds.has(f.id) && !/\bpetugas\b|\bsls\b|\bpersen\b|\bpct\b|\bgap\b/i.test(f.label),
  )

  for (const r of data.rows) {
    if (!r?.code) continue
    const code = String(r.code).slice(0, 4)
    const open = openFields.reduce((s, f) => s + (Number(r.values[f.id]) || 0), 0)
    const rawDraft = draftFields.reduce((s, f) => s + (Number(r.values[f.id]) || 0), 0)
    const reject = rejectFields.reduce((s, f) => s + (Number(r.values[f.id]) || 0), 0)
    const draft = rawDraft + reject
    const otherStatusSum = otherStatusFields.reduce((s, f) => s + (Number(r.values[f.id]) || 0), 0)
    let done = doneF ? (Number(r.values[doneF.id]) || 0) : 0
    let target = totalF ? (Number(r.values[totalF.id]) || 0) : 0

    if (totalF && target > 0) {
      // Semua status selain Open, Draft, dan Reject (termasuk Submit, Approved/Completed/Edited by admin, dll.) masuk Diolah
      done = Math.max(0, target - open - draft)
    } else if (otherStatusFields.length > 0) {
      done = otherStatusSum
      target = open + draft + done
    } else if (openFields.length || draftFields.length || rejectFields.length || doneF) {
      if (reject > 0 && doneF && /\bdiolah\b/i.test(doneF.label) && done >= reject) {
        done = Math.max(0, done - reject)
      }
      target = open + draft + done
    }

    const prev = result.get(code)
    if (prev) {
      prev.target += target
      prev.open += open
      prev.draft += draft
      prev.done += done
    } else {
      result.set(code, { name: r.name, target, open, draft, done })
    }
  }
  return result
}

function computeScheduleTarget(conditionDateStr: string, startDate?: string, endDate?: string) {
  const start = startDate || '2026-12-16'
  const end = endDate || '2026-12-25'
  const totalDays = Math.max(1, Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1)
  const dailyRate = 1 / totalDays
  const diffFromStart = Math.round((Date.parse(`${conditionDateStr}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000)
  const elapsedDays = diffFromStart < 0 ? 0 : Math.min(totalDays, diffFromStart + 1)
  const cumulativeTarget = Math.min(1, elapsedDays * dailyRate)
  return { start, end, totalDays, dailyRate, elapsedDays, cumulativeTarget }
}

function progressTargetStatus(ratio: number, target: number): 'above' | 'equal' | 'below' {
  if (Math.abs(ratio - target) < 0.0005) return 'equal'
  return ratio > target ? 'above' : 'below'
}

function shortDateLabel(iso: string): string {
  const dt = new Date(`${iso}T00:00:00Z`)
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(dt)
}

function selectRlDatasets(datasets: Dataset[], dataMap: Record<string, DatasetData>, preferredIds?: string[]): Dataset[] {
  const withData = datasets.filter(ds => dataMap[ds.id]?.rows?.length)
  if (preferredIds?.length) {
    const picked = withData.filter(ds => preferredIds.includes(ds.id))
    if (picked.length) return picked
  }
  const nonJoinDistrict = withData.filter(ds => !ds.join && ds.grain === 'district' && !/gabungan/i.test(ds.label))
  const statusNamed = nonJoinDistrict.filter(ds => /^status\s+/i.test(ds.label))
  if (statusNamed.length) return statusNamed
  if (nonJoinDistrict.length) return nonJoinDistrict
  return withData
}

function RlSummaryExport({ report }: { report: Report }) {
  const { definition } = report
  const cfg = definition.summaryReport
  const sources = selectRlDatasets(definition.datasets, report.data)
  const schedule = computeScheduleTarget(report.condition.date, cfg?.startDate, cfg?.endDate)

  const perSourceCurrent = sources.map(ds => ({
    dataset: ds,
    map: extractRlDistrictMetrics(ds, report.data[ds.id], cfg),
  }))
  const perSourceBaseline = report.baseline
    ? sources.map(ds => ({
        dataset: ds,
        map: extractRlDistrictMetrics(ds, report.baseline?.[ds.id], cfg),
      }))
    : null

  const presentCodes = new Set<string>()
  for (const { map } of perSourceCurrent) {
    for (const code of map.keys()) presentCodes.add(code)
  }

  const orderedCodes = SUMBAR_DISTRICTS.filter(d => presentCodes.has(d.code)).map(d => d.code)
  for (const code of presentCodes) {
    if (!orderedCodes.includes(code)) orderedCodes.push(code)
  }

  const rows = orderedCodes.map(code => {
    const districtRef = SUMBAR_DISTRICTS.find(item => item.code === code)
    let fallbackName = districtRef?.name ?? code
    const cells = perSourceCurrent.map(({ map }, idx) => {
      const m = map.get(code)
      if (m?.name && !districtRef) fallbackName = m.name
      const target = m?.target ?? 0
      const open = m?.open ?? 0
      const draft = m?.draft ?? 0
      const done = m?.done ?? 0
      const ratio = target > 0 ? done / target : null
      const base = perSourceBaseline?.[idx]?.map.get(code)
      const baseRatio = base && base.target > 0 ? base.done / base.target : null
      const deltaPp = ratio != null && baseRatio != null ? (ratio - baseRatio) * 100 : null
      return { target, open, draft, done, ratio, deltaPp }
    })
    return { code, name: fallbackName, cells }
  })

  const sourceTotals = sources.map((_, idx) => {
    const cur = rows.reduce(
      (acc, r) => ({
        target: acc.target + r.cells[idx].target,
        open: acc.open + r.cells[idx].open,
        draft: acc.draft + r.cells[idx].draft,
        done: acc.done + r.cells[idx].done,
      }),
      { target: 0, open: 0, draft: 0, done: 0 },
    )
    const ratio = cur.target > 0 ? cur.done / cur.target : null
    const baseMap = perSourceBaseline?.[idx]?.map
    const baseTot = baseMap
      ? [...baseMap.values()].reduce((acc, v) => ({ target: acc.target + v.target, done: acc.done + v.done }), { target: 0, done: 0 })
      : null
    const baseRatio = baseTot && baseTot.target > 0 ? baseTot.done / baseTot.target : null
    const deltaPp = ratio != null && baseRatio != null ? (ratio - baseRatio) * 100 : null
    return { ...cur, ratio, deltaPp }
  })

  const endShort = shortDateLabel(schedule.end)
  const startShort = shortDateLabel(schedule.start)
  const groupColors = ['rl-grp-peach', 'rl-grp-blue', 'rl-grp-green', 'rl-grp-purple']
  const prevDateStr = previousDay(report.condition.date)

  return <div className={`export-summary rl-export-summary theme-${definition.theme}`}>
    <h2 className="sr-only">Ringkasan progres</h2>
    <Hero report={report} />
    <p className="rl-summary-baseline">
      {report.baseline && report.baselineCondition
        ? `Pembanding H-1: ${conditionDate(report.baselineCondition.date)} · ${report.baselineCondition.time} WIB`
        : `Pembanding H-1 untuk ${conditionDate(prevDateStr)} belum tersedia.`}
    </p>

    <div className="rl-table-wrap">
      <table className="rl-summary-table">
        <thead>
          <tr className="rl-group-row">
            <th colSpan={2} className="rl-grp-wilayah">Wilayah</th>
            {sources.map((ds, idx) => (
              <th key={ds.id} colSpan={5} className={groupColors[idx % groupColors.length]}>
                {ds.label}
              </th>
            ))}
          </tr>
          <tr className="rl-col-row">
            <th className="rl-col-left">Kabupaten/kota</th>
            <th className="rl-col-center">Tenggat</th>
            {sources.map(ds => (
              <Fragment key={ds.id}>
                <th className="rl-col-num rl-group-start">Target</th>
                <th className="rl-col-num">Open</th>
                <th className="rl-col-num">Draft</th>
                <th className="rl-col-num">Selain<br />Open &amp; Draft</th>
                <th className="rl-col-num">Progres<br /><small>min. {pct.format(schedule.cumulativeTarget)}</small></th>
              </Fragment>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.code}>
              <td className="rl-col-left">{row.name}</td>
              <td className="rl-col-center"><span className="rl-deadline-pill">{endShort}</span></td>
              {row.cells.map((cell, idx) => {
                const hasData = cell.ratio != null
                const status = hasData ? progressTargetStatus(cell.ratio!, schedule.cumulativeTarget) : null
                const cls = !status ? 'rl-col-num rl-pct-cell' : `rl-col-num rl-pct-cell is-${status}`
                return <Fragment key={`${row.code}-${idx}`}>
                  <td className="rl-col-num rl-group-start">{fmt.format(cell.target)}</td>
                  <td className="rl-col-num">{fmt.format(cell.open)}</td>
                  <td className="rl-col-num">{fmt.format(cell.draft)}</td>
                  <td className="rl-col-num">{fmt.format(cell.done)}</td>
                  <td className={cls}>
                    <strong>{hasData ? pct.format(cell.ratio!) : '—'}</strong>
                    {cell.deltaPp != null && Math.abs(cell.deltaPp) >= 0.01 && (
                      <small>{cell.deltaPp >= 0 ? '+' : ''}{deltaFmt.format(cell.deltaPp)} pp</small>
                    )}
                  </td>
                </Fragment>
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="rl-total-row">
            <td className="rl-col-left">Sumatera Barat</td>
            <td className="rl-col-center">—</td>
            {sourceTotals.map((tot, idx) => {
              const hasData = tot.ratio != null
              const status = hasData ? progressTargetStatus(tot.ratio!, schedule.cumulativeTarget) : null
              const cls = !status ? 'rl-col-num rl-pct-cell' : `rl-col-num rl-pct-cell is-${status}`
              return <Fragment key={`tot-${idx}`}>
                <td className="rl-col-num rl-group-start">{fmt.format(tot.target)}</td>
                <td className="rl-col-num">{fmt.format(tot.open)}</td>
                <td className="rl-col-num">{fmt.format(tot.draft)}</td>
                <td className="rl-col-num">{fmt.format(tot.done)}</td>
                <td className={cls}>
                  <strong>{hasData ? pct.format(tot.ratio!) : '—'}</strong>
                  {tot.deltaPp != null && Math.abs(tot.deltaPp) >= 0.01 && (
                    <small>{tot.deltaPp >= 0 ? '+' : ''}{deltaFmt.format(tot.deltaPp)} pp</small>
                  )}
                </td>
              </Fragment>
            })}
          </tr>
        </tfoot>
      </table>
    </div>

    <section className="rl-target-section">
      <h3>Target kumulatif hari ini</h3>
      <div className="rl-target-box">
        <div>
          <span className="rl-target-label">Tenggat {endShort} (Periode {startShort} – {endShort} · {schedule.totalDays} hari)</span>
          <span className="rl-target-detail">
            Target harian <strong>{pct.format(schedule.dailyRate)}</strong> · Hari ke-{schedule.elapsedDays} · Target kumulatif{' '}
            <strong>{pct.format(schedule.cumulativeTarget)}</strong>
          </span>
        </div>
      </div>
      <p className="rl-target-legend">Hijau: di atas target kumulatif. Kuning: sama dengan target. Merah: di bawah target. Rekap provinsi memakai target tertimbang wilayah.</p>
      <p className="rl-target-legend"><strong>Keterangan status:</strong> <em>Draft</em> mencakup Draft dan Reject (termasuk Reject Admin). <em>Selain Open &amp; Draft (Diolah)</em> mencakup Submit, Approved by Admin, Completed by Admin, Edited by Admin, dan status lainnya selain Open, Draft, serta Reject.</p>
    </section>

    <footer className="rl-summary-footer">
      <span>{cfg?.footerLeft || 'Tim IT BPS Provinsi Sumatera Barat'}</span>
      <span>{rows.length} kabupaten/kota</span>
    </footer>
  </div>
}

export function ProgressSummary({ report }: { report: Report }) {
  const { definition } = report
  const hasAutoRlStatus = definition.datasets.some(ds => !ds.join && ds.grain === 'district' && /^status\s+/i.test(ds.label) && report.data[ds.id]?.rows?.length)
  if (definition.summaryReport?.mode === 'rl_table' || (definition.summaryReport?.mode === undefined && hasAutoRlStatus)) {
    return <RlSummaryExport report={report} />
  }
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
  const animatedValue = useCountUp(typeof value === 'number' ? value : null, !print)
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
  const [flipped, setFlipped] = useState(false)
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

  const frontContent = <>
    <div className="metric-head"><div><span className="metric-label">{dataset.label}</span><h3>{widget.title}</h3></div>
      {!print && <div className="metric-card-tools">
        <button type="button" className="icon-button subtle-flip" aria-label={`Balik kartu ${widget.title}`} title="Balik kartu untuk lihat rumus & delta" onClick={() => setFlipped(true)}><RotateCw size={14} aria-hidden="true" /></button>
        <CardDetails title={widget.title} dataset={dataset} report={report}>{() => <>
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
        </>}</CardDetails>
      </div>}
    </div>
    <div className="metric-amount"><strong>{shown(typeof value === 'number' ? animatedValue : value, result.percent ? 'percent' : 'number')}</strong>{difference != null &&
      <span className={'delta ' + (!direction ? 'delta-none' : direction === 'Turun' ? 'delta-down' : 'delta-up')}>{direction === 'Turun' ? <ArrowDown size={12} aria-hidden="true" /> : direction && <ArrowUp size={12} aria-hidden="true" />} {deltaLabel}</span>}</div>
    {widget.type === 'progress' && <div className="progress-track" aria-hidden="true"><span className="chart-fill" style={{ transform: `scaleX(${Math.max(0, Math.min(1, ratio ?? 0))})` }} /></div>}
    <div className="metric-foot">{cardFilter ? <span><b>{shown(result.actual)}</b> dari {shown(result.target)} {entity}</span> : widget.target && !cardFormula ? <span><b>{shown(result.actual)}</b> dari {shown(result.target)} {dataset.grain === 'sub_sls' ? 'assignment' : 'target'}</span> : <span>{result.reason ?? `${result.coverage} ${entity} tercatat`}</span>}<span className="comparison-reason">{comparisonReason ?? 'vs. H−1'}</span></div>
    {pace !== null && <div className="metric-foot pace" title={ratio != null && ratio >= pace ? 'Mencapai target waktu' : 'Di bawah target waktu'}><span>Target waktu</span><b>{pct.format(pace)}</b></div>}
  </>

  if (print) {
    return <article className={'panel metric' + metricColor}>{frontContent}</article>
  }

  return <article className={'flip-card' + (flipped ? ' is-flipped' : '')}>
    <div className="flip-card-inner">
      <div className={'panel metric flip-face flip-front' + metricColor}>{frontContent}</div>
      <div className={'panel metric flip-face flip-back' + metricColor}>
        <div className="metric-head">
          <div><span className="metric-label">Ringkasan & Rumus</span><h3>{widget.title}</h3></div>
          <button type="button" className="icon-button subtle-flip" aria-label={`Kembali ke depan ${widget.title}`} title="Kembali" onClick={() => setFlipped(false)}><RotateCw size={14} aria-hidden="true" /></button>
        </div>
        <dl className="flip-back-facts">
          <div><dt>Saat ini</dt><dd>{shown(value, result.percent ? 'percent' : 'number')}</dd></div>
          <div><dt>H−1</dt><dd>{shown(h1, result.percent ? 'percent' : 'number')}</dd></div>
          <div><dt>Delta</dt><dd>{deltaLabel}</dd></div>
        </dl>
        <p className="flip-back-method">{methodText}</p>
      </div>
    </div>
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
    {!print && <div className="check condition-select"><span>Kondisi pengumpulan</span> <Select className="react-select-inline" ariaLabel="Kondisi pengumpulan" value={String(selected)} onChange={next => setSelected(Number(next))}
      options={reports.map((report, index) => ({ value: String(index), label: `${conditionDate(report.date)}${report.time ? ` · ${report.time} WIB` : ''}` }))} /></div>}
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
  const numericColumns = useMemo(() => new Set((widget.fields ?? []).filter(id => {
    const unit = dataset.fields.find(field => field.id === id)?.unit
    return unit === 'count' || unit === 'number' || unit === 'percent'
  })), [widget.fields, dataset.fields])
  const badgeTones = useMemo(() => {
    const tones = new Map<string, Map<string, number>>()
    // Category columns with few distinct values read better as badges, even when not picked explicitly.
    const automatic = (widget.fields ?? []).filter(id => {
      if (dataset.fields.find(field => field.id === id)?.unit !== 'category') return false
      const values = new Set<string>()
      for (const row of data.rows) {
        const value = row.values[id]
        if (typeof value === 'string' && value.trim()) values.add(categoryKey(value))
        if (values.size > 12) return false
      }
      return values.size > 0 && values.size < Math.max(2, data.rows.length)
    })
    for (const id of new Set([...(widget.badgeFields ?? []), ...automatic])) {
      const categories = new Set<string>()
      for (const rows of [data.rows, data.detail ?? []]) for (const row of rows) {
        const value = row.values[id]
        if (typeof value === 'string' && value.trim()) categories.add(categoryKey(value))
      }
      tones.set(id, new Map([...categories].sort().map((value, index) => [value, index % categoryToneCount])))
    }
    return tones
  }, [data.rows, data.detail, widget.badgeFields, widget.fields, dataset.fields])
  const rlSchedule = useMemo(() => {
    const cfg = report.definition.summaryReport
    const hasAutoRl = report.definition.datasets.some(ds => !ds.join && ds.grain === 'district' && /^status\s+/i.test(ds.label) && report.data[ds.id]?.rows?.length)
    if (cfg?.mode === 'rl_table' || (cfg?.mode === undefined && hasAutoRl)) {
      return computeScheduleTarget(report.condition.date, cfg?.startDate, cfg?.endDate)
    }
    return null
  }, [report.definition, report.data, report.condition.date])
  const { diolahMetaByField, isCombinedStatusTable } = useMemo(() => {
    const parseGroup = (label: string): { group: string; label: string } | undefined => {
      const statusDot = label.match(/^(.+?)\s*·\s*Status\s+(.+)$/i)
      if (statusDot) return { label: statusDot[1].trim(), group: statusDot[2].trim() }
      const dot = label.match(/^(.+?)\s*·\s*(.+)$/)
      if (dot) return { label: dot[1].trim(), group: dot[2].trim() }
      const unitSuffix = label.match(/^(Open|Draft|Submit|Reject|Diolah|Total|Capaian|Persentase)\s+(Usaha|Individu|Keluarga)$/i)
      if (unitSuffix) return { label: unitSuffix[1].trim(), group: unitSuffix[2].trim() }
      return undefined
    }
    const allFields = dataset.fields.filter(f => f.public && f.enabled !== false)
    const metaMap = new Map<string, {
      totalField?: Field
      openField?: Field
      draftField?: Field
      rejectField?: Field
    }>()
    for (const id of widget.fields ?? []) {
      const field = dataset.fields.find(item => item.id === id)
      const rawLabel = field?.label ?? id
      const isDiolahCol = /\bdiolah\b/i.test(rawLabel) || /selain\s*open/i.test(rawLabel)
      if (!isDiolahCol) continue
      const groupName = parseGroup(rawLabel)?.group
      const siblingFields = groupName
        ? allFields.filter(f => parseGroup(f.label)?.group?.toLowerCase() === groupName.toLowerCase())
        : allFields
      metaMap.set(id, {
        totalField: siblingFields.find(f => /\btotal\b|\btarget\b|\bassignment\b/i.test(f.label)),
        openField: siblingFields.find(f => /\bopen\b/i.test(f.label)),
        draftField: siblingFields.find(f => /\bdraft?\b/i.test(f.label)),
        rejectField: siblingFields.find(f => /\breject/i.test(f.label)),
      })
    }
    return {
      diolahMetaByField: metaMap,
      isCombinedStatusTable: metaMap.size >= 2 || (Boolean(dataset.join) && metaMap.size >= 1),
    }
  }, [dataset.fields, dataset.join, widget.fields])
  const computeDiolah = (rowVals: Record<string, Value>, fieldId: string) => {
    const meta = diolahMetaByField.get(fieldId)
    const raw = Number(rowVals[fieldId]) || 0
    if (!meta) return { done: raw, tot: 0, ratio: null as number | null }
    const o = meta.openField ? (Number(rowVals[meta.openField.id]) || 0) : 0
    const d = meta.draftField ? (Number(rowVals[meta.draftField.id]) || 0) : 0
    const rej = meta.rejectField ? (Number(rowVals[meta.rejectField.id]) || 0) : 0
    const rawTot = meta.totalField ? (Number(rowVals[meta.totalField.id]) || 0) : 0
    const tot = rawTot > 0 ? rawTot : (o + d + rej + raw)
    const hasSisaFields = Boolean(meta.openField || meta.draftField || meta.rejectField)
    // Mekanisme FASIH: DIOLAH = assignment telah di-submit selain Rejected (Submitted/Approved/Completed/Edited/Revoked)
    // = Total Assignment − SISA (OPEN + DRAFT + Rejected)
    const done = tot > 0 && hasSisaFields ? Math.max(0, tot - o - d - rej) : raw
    return { done, tot, ratio: tot > 0 ? done / tot : null }
  }
  const isRowAllComplete = (row: DataRow): boolean => {
    if (!isCombinedStatusTable || diolahMetaByField.size === 0) return false
    let checked = 0
    for (const fieldId of diolahMetaByField.keys()) {
      const { done, tot } = computeDiolah(row.values, fieldId)
      if (tot <= 0) continue
      checked++
      if (done < tot) return false
    }
    return checked > 0
  }
  const columns = useMemo<ColumnDef<DataRow>[]>(() => {
    const parseGroup = (label: string): { group: string; label: string } | undefined => {
      const statusDot = label.match(/^(.+?)\s*·\s*Status\s+(.+)$/i)
      if (statusDot) return { label: statusDot[1].trim(), group: statusDot[2].trim() }
      const dot = label.match(/^(.+?)\s*·\s*(.+)$/)
      if (dot) return { label: dot[1].trim(), group: dot[2].trim() }
      const unitSuffix = label.match(/^(Open|Draft|Submit|Reject|Diolah|Total|Capaian|Persentase)\s+(Usaha|Individu|Keluarga)$/i)
      if (unitSuffix) return { label: unitSuffix[1].trim(), group: unitSuffix[2].trim() }
      return undefined
    }
    const leafDefs = (widget.fields ?? []).map(id => {
      const field = dataset.fields.find(item => item.id === id)
      const rawLabel = field?.label ?? id
      const parsed = parseGroup(rawLabel)
      const isDiolahCol = diolahMetaByField.has(id)
      const useFasihDiolah = isCombinedStatusTable && isDiolahCol
      const def: ColumnDef<DataRow> = {
        id,
        header: () => {
          const labelText = parsed ? parsed.label : rawLabel
          if (isDiolahCol && rlSchedule) {
            const tip = useFasihDiolah
              ? 'DIOLAH = assignment telah di-submit selain Rejected (Submitted/Approved/Completed/Edited/Revoked), dihitung dari Total − (Open + Draft + Rejected) · % = proporsi terhadap Total · ▲▼ = perubahan dibanding periode sebelumnya'
              : 'Jumlah = dokumen selain Open & Draft · % = proporsi terhadap Total · ▲▼ = perubahan dibanding periode sebelumnya'
            return <span className="th-with-info">{labelText}<span className="th-info-icon" title={tip} aria-label={tip}>i</span></span>
          }
          return labelText
        },
        accessorFn: (row: DataRow) => useFasihDiolah ? computeDiolah(row.values, id).done : row.values[id],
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
          const isZero = typeof val === 'number' && val === 0
          const formatted = shown(val, field?.unit)
          let diolahInfo: { ratio: number; status: 'above' | 'equal' | 'below'; tip: string } | null = null
          if (rlSchedule && typeof val === 'number' && Number.isFinite(val)) {
            let ratio: number | null = null
            if (field?.unit === 'percent') {
              ratio = val
            } else if (isDiolahCol) {
              ratio = computeDiolah(context.row.original.values, id).ratio
            }
            if (ratio != null) {
              const status = progressTargetStatus(ratio, rlSchedule.cumulativeTarget)
              const statusLabel = status === 'above' ? 'Di atas target' : status === 'equal' ? 'Sama dengan target' : 'Di bawah target'
              const tip = `${pct1.format(ratio)} dari Total · ${statusLabel} kumulatif Hari ke-${rlSchedule.elapsedDays} (${pct1.format(rlSchedule.cumulativeTarget)})`
              diolahInfo = { ratio, status, tip }
            }
          }
          const showDelta = widget.deltaFields ? widget.deltaFields.includes(id) : true
          let deltaNode: ReactNode = null
          if (showDelta && field && ['count', 'number', 'percent'].includes(field.unit) && typeof val === 'number') {
            const prevRow = baselineByCode.get(context.row.original.code)
            const prev = prevRow
              ? (useFasihDiolah ? computeDiolah(prevRow.values, id).done : prevRow.values[id])
              : undefined
            if (typeof prev === 'number' && Number.isFinite(prev)) {
              const diff = val - prev
              if (Math.abs(diff) > 1e-6) {
                const sign = diff > 0 ? '+' : '−'
                const absVal = Math.abs(diff)
                const deltaText = field.unit === 'percent'
                  ? `${sign}${deltaFmt.format(absVal * 100)} pp`
                  : `${sign}${fmt.format(absVal)}`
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
                  ? `Perubahan dibanding ${conditionDate(report.baselineCondition.date)} · ${report.baselineCondition.time} WIB: ${shown(prev, field.unit)}`
                  : `Perubahan dibanding periode sebelumnya: ${shown(prev, field.unit)}`
                deltaNode = <>
                  <span className={`delta-chip ${diff > 0 ? 'is-up' : 'is-down'}`} title={prevLabel}>
                    <span aria-hidden="true">{diff > 0 ? '▲' : '▼'}</span> {deltaText}
                  </span>
                  {!diolahInfo && <small className="cell-prev" title={prevLabel}>dr {shown(prev, field.unit)}{periodTag ? ` (${periodTag})` : ''}</small>}
                </>
              }
            }
          }
          if (diolahInfo) {
            return <div className="diolah-cell" title={diolahInfo.tip}>
              <div className="diolah-main">
                <strong className={isZero ? 'diolah-count val-zero' : 'diolah-count'}>{formatted}</strong>
                {field?.unit !== 'percent' && (
                  <span className={`pct-badge is-${diolahInfo.status}`}>
                    {pct1.format(diolahInfo.ratio)}
                  </span>
                )}
              </div>
              <div className="diolah-delta">
                {deltaNode ?? <span className="delta-chip is-flat" title="Tidak ada perubahan / belum ada pembanding">–</span>}
              </div>
            </div>
          }
          if (deltaNode) {
            return <div className="cell-metric"><span className={isZero ? 'val-zero' : undefined}>{formatted}</span>{deltaNode}</div>
          }
          return isZero ? <span className="val-zero">{formatted}</span> : formatted
        },
      }
      return { def, rawLabel, group: parsed?.group }
    })
    const groupCounts = new Map<string, number>()
    for (const item of leafDefs) {
      if (item.group) groupCounts.set(item.group, (groupCounts.get(item.group) ?? 0) + 1)
    }
    const useGroups = [...groupCounts.values()].some(count => count >= 2)
    const groupedFields: ColumnDef<DataRow>[] = []
    if (useGroups) {
      let currentGroup: string | undefined
      let bucket: ColumnDef<DataRow>[] = []
      const flush = () => {
        if (!bucket.length) return
        if (currentGroup && (groupCounts.get(currentGroup) ?? 0) >= 2) {
          groupedFields.push({ id: `group:${currentGroup}`, header: currentGroup, columns: bucket })
        } else {
          groupedFields.push(...bucket)
        }
        bucket = []
      }
      for (const item of leafDefs) {
        const g = item.group && (groupCounts.get(item.group) ?? 0) >= 2 ? item.group : undefined
        if (g !== currentGroup) {
          flush()
          currentGroup = g
        }
        bucket.push(g ? item.def : { ...item.def, header: item.rawLabel })
      }
      flush()
    } else {
      for (const item of leafDefs) groupedFields.push({ ...item.def, header: item.rawLabel })
    }
    return [
      { id: 'name', header: areaHeader, accessorFn: row => row.name },
      ...groupedFields,
      ...(print && group ? [{ id: 'progress_band', header: 'Kelompok progres', accessorFn: (row: DataRow) => progressBands[grouped.bands.get(row.code) ?? 'unknown'] }] : []),
    ]
  }, [widget.fields, widget.deltaFields, dataset.fields, grouped, group, areaHeader, print, baselineByCode, badgeTones, report.baselineCondition, diolahMetaByField, isCombinedStatusTable, rlSchedule])
  const rows = useMemo(() => {
    const sorted = (rows: DataRow[]) => {
      if (!sort) return rows
      if (isCombinedStatusTable && diolahMetaByField.has(sort.field)) {
        return [...rows].sort((a, b) => {
          const av = computeDiolah(a.values, sort.field).done
          const bv = computeDiolah(b.values, sort.field).done
          return sort.reverse ? bv - av : av - bv
        })
      }
      return sortRows(rows, sort.field, sort.reverse)
    }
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
  }, [filteredBaseRows, data.detail, term, sort, print, children, fetched, expanded, band, group, grouped, villages, isCombinedStatusTable, diolahMetaByField])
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
  async function downloadFilteredExcel() {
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
        const raw = isCombinedStatusTable && diolahMetaByField.has(field.id)
          ? computeDiolah(row.values, field.id).done
          : row.values[field.id]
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
    const XLSX = await import('xlsx')
    const sheet = XLSX.utils.json_to_sheet(exportRows)
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, widget.title.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Data')
    const slug = widget.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'tabel'
    XLSX.writeFile(book, `${slug}-${report.condition.date}${hasActiveFilters ? '-filtered' : ''}.xlsx`)
  }
  return <article className="panel area-panel" data-widget-id={widget.id}>
    <div className="area-title"><div><h3>{widget.title}</h3><p>{visibleCount}{!print && hasActiveFilters ? ' dari ' + data.rows.length : ''} {rowLabel}{villages && ` · ${villages.parents.length} desa/kelurahan`}{term && ' sesuai pencarian'}{activeColFilters.length > 0 && ' · difilter'}{rlSchedule && <> · Target kumulatif Hari ke-{rlSchedule.elapsedDays}: <strong>{pct.format(rlSchedule.cumulativeTarget)}</strong> ({pct.format(rlSchedule.dailyRate)}/hari)</>}</p></div>
      {!print && <div className="area-actions">
        {villageGrouping && <label className="check village-grouping"><input type="checkbox" checked={groupingEnabled} onChange={event => villageGrouping.onChange(event.target.checked)} /> Kelompokkan per desa/kelurahan</label>}
        <label className="search compact-search"><Search size={16} /><input aria-label={`Cari ${searchLabel} pada ${dataset.label}`} value={query} onChange={event => setQuery(event.target.value)} placeholder={subSls ? 'Cari desa atau Sub-SLS…' : `Cari ${entity}…`} /></label>
        <button type="button" className="button subtle table-export-button" disabled={!rows.length} onClick={downloadFilteredExcel} title={hasActiveFilters ? `Unduh ${rows.length} baris hasil filter ke Excel` : `Unduh ${rows.length} baris ke Excel`}><Download size={15} aria-hidden="true" /> Unduh Excel</button>
      </div>}
    </div>
    {!print && categoryFilters.length > 0 && <div className="table-category-filters" role="group" aria-label={`Filter kolom kategorik pada ${dataset.label}`}>
      {categoryFilters.map(filter => {
        const selected = colFilters[filter.id] ?? ''
        return <div key={filter.id} className={selected ? 'category-filter active' : 'category-filter'}>
          <span>{filter.label}</span>
          <Select
            ariaLabel={`Filter ${filter.label}`}
            value={selected}
            options={[{ value: '', label: `Semua (${filter.options.length})` }, ...filter.options.map(opt => ({ value: opt.key, label: `${opt.label} (${opt.count})` }))]}
            onChange={next => {
              setColFilters(current => {
                const copy = { ...current }
                if (next) copy[filter.id] = next
                else delete copy[filter.id]
                return copy
              })
            }}
          />
        </div>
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
      <div className="progress-filter-select"><span>Kelompok progres</span><Select ariaLabel="Kelompok progres" value={band} onChange={next => setBand(next as ProgressBand | 'all')}
        options={[{ value: 'all', label: `Semua (${data.rows.length})` }, ...bandKeys.map(key => ({ value: key, label: `${progressBands[key]} (${grouped.counts[key]})` }))]} /></div>
    </>}
    {rlSchedule && <div className="table-legend-bar" role="note">
      <span><strong>Angka</strong> = jumlah dokumen</span>
      <span aria-hidden="true">·</span>
      <span>Progres (min. <strong>{pct1.format(rlSchedule.cumulativeTarget)}</strong>): <span className="pct-badge is-above">&gt; min</span> <span className="pct-badge is-equal">= min</span> <span className="pct-badge is-below">&lt; min</span></span>
      <span aria-hidden="true">·</span>
      <span><span className="delta-chip is-up">▲</span><span className="delta-chip is-down">▼</span> = perubahan dibanding {report.baselineCondition ? `${conditionDate(report.baselineCondition.date)} ${report.baselineCondition.time} WIB` : 'kemarin'}</span>
      {isCombinedStatusTable && <>
        <span aria-hidden="true">·</span>
        <span><span className="complete-row-badge">✓ 100%</span> = semua status selesai 100%</span>
      </>}
    </div>}
    {error && <p className="empty-inline" role="alert">{error}</p>}
    <div className={people && !print ? 'table-scroll person-table-scroll' : 'table-scroll'} tabIndex={print ? undefined : 0} aria-label={`Tabel ${dataset.label}`} role={print ? undefined : 'region'}><table className={rlSchedule ? 'monitoring-table' : undefined}>
      <thead>{(() => {
        const headerGroups = table.getHeaderGroups()
        let groupIdx = 0
        return headerGroups.map((headerGroup, rowIndex) => <tr key={headerGroup.id}>{headerGroup.headers.map(header => {
          if (headerGroups.length > 1 && rowIndex > 0 && header.column.depth === 0) return null
          if (header.subHeaders.length > 0 && !header.isPlaceholder) {
            const gClass = `table-group-header table-group-tint-${(groupIdx++) % 3}`
            return <th key={header.id} scope="colgroup" colSpan={header.colSpan} className={gClass}>{flexRender(header.column.columnDef.header, header.getContext())}</th>
          }
          const spanRows = headerGroups.length > 1 && rowIndex === 0 && header.isPlaceholder ? headerGroups.length : undefined
          return <th key={header.id} scope="col" rowSpan={spanRows} className={numericColumns.has(header.column.id) ? 'num' : undefined} aria-sort={sort?.field === header.column.id ? sort.reverse ? 'descending' : 'ascending' : undefined}>
            {print ? flexRender(header.column.columnDef.header, header.getContext()) : <button onClick={() => toggle(header.column.id)}>{flexRender(header.column.columnDef.header, header.getContext())} {sort?.field === header.column.id ? sort.reverse ? <ArrowDown size={13} /> : <ArrowUp size={13} /> : <ChevronsUpDown size={13} />}</button>}
          </th>
        })}</tr>)
      })()}</thead>
      <tbody>{table.getRowModel().rows.map(row => {
        const villageRows = villages?.children.get(row.id)
        const open = expanded.has(row.id)
        const name = row.original.name
        const allComplete = isRowAllComplete(row.original)
        const villageLabel = villageRows && <span className="village-info"><b>{name}</b><small>{row.original.village?.subdistrict && `${row.original.village.subdistrict} · `}{row.id} · {villageRows.length} Sub-SLS</small></span>
        const indent = subSls && row.original.parent ? 27 : (row.id.split('/').length - 1) * 11
        const rowClass = [villageRows ? 'village-row' : row.original.parent ? 'child-row' : '', allComplete ? 'row-all-complete' : ''].filter(Boolean).join(' ') || undefined
        return <tr key={row.id} className={rowClass}>{row.getVisibleCells().map((cell, index) => index === 0 ? <th scope="row" key={cell.id}>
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
              return <><span>{name}</span>{!people && (!subSls || name !== row.id) && <small>{row.id}</small>}{allComplete && <span className="complete-row-badge" title="Seluruh status pada tabel gabungan telah mencapai 100%">✓ 100%</span>}</>
            })()}
          </span>}
        </th> : <td key={cell.id} className={numericColumns.has(cell.column.id) ? 'num' : undefined}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>
      })}</tbody>
      {showFooter && !people && <tfoot><tr><th scope="row">{subSls ? 'Total cakupan' : 'Provinsi Sumatera Barat'}{query && <small>{subSls ? 'Seluruh Sub-SLS' : 'Seluruh provinsi'}</small>}</th>{(widget.fields ?? []).map(id => {
        const field = dataset.fields.find(field => field.id === id)
        const result = aggregate(data, id, widget.provinceFooter?.rules[id] ?? { op: field?.unit === 'count' ? 'sum' : 'none' }, dataset)
        const unit = widget.provinceFooter?.rules[id]?.op === 'ratioOfSums' ? 'percent' : field?.unit
        const isDiolahCol = diolahMetaByField.has(id)
        const useFasihDiolah = isCombinedStatusTable && isDiolahCol
        let displayFooterVal = result.value
        let footerRatio: number | null = null
        let footerBaseVal: number | null = null
        if (rlSchedule && typeof result.value === 'number' && Number.isFinite(result.value)) {
          if (unit === 'percent') {
            footerRatio = result.value
          } else if (isDiolahCol) {
            let totSum = 0
            let doneSum = 0
            for (const r of data.rows) {
              const { done, tot } = computeDiolah(r.values, id)
              totSum += tot
              doneSum += done
            }
            if (useFasihDiolah) displayFooterVal = doneSum
            if (totSum > 0) footerRatio = doneSum / totSum
            if (useFasihDiolah) {
              const baseRows = report.baseline?.[dataset.id]?.rows
              if (baseRows?.length) {
                let prevDoneSum = 0
                for (const r of baseRows) prevDoneSum += computeDiolah(r.values, id).done
                footerBaseVal = prevDoneSum
              }
            }
          }
        }
        const formattedFooter = shown(displayFooterVal, unit)
        let footerBadge: ReactNode = null
        if (rlSchedule && footerRatio != null && typeof displayFooterVal === 'number' && Number.isFinite(displayFooterVal)) {
          const status = progressTargetStatus(footerRatio, rlSchedule.cumulativeTarget)
          const statusLabel = status === 'above' ? 'Di atas target' : status === 'equal' ? 'Sama dengan target' : 'Di bawah target'
          const tip = `${pct1.format(footerRatio)} dari Total · ${statusLabel} kumulatif Hari ke-${rlSchedule.elapsedDays} (${pct1.format(rlSchedule.cumulativeTarget)})`
          let baseVal = footerBaseVal
          if (baseVal == null && !useFasihDiolah) {
            const baseData = report.baseline?.[dataset.id]
            const baseAgg = baseData ? aggregate(baseData, id, widget.provinceFooter?.rules[id] ?? { op: field?.unit === 'count' ? 'sum' : 'none' }, dataset) : null
            baseVal = typeof baseAgg?.value === 'number' && Number.isFinite(baseAgg.value) ? baseAgg.value : null
          }
          const diff = baseVal != null ? displayFooterVal - baseVal : null
          const deltaText = diff != null && Math.abs(diff) > 1e-6
            ? (unit === 'percent' ? `${diff > 0 ? '+' : '−'}${deltaFmt.format(Math.abs(diff) * 100)} pp` : `${diff > 0 ? '+' : '−'}${fmt.format(Math.abs(diff))}`)
            : null
          footerBadge = <div className="diolah-cell" title={tip}>
            <div className="diolah-main">
              <strong className="diolah-count">{formattedFooter}</strong>
              {unit !== 'percent' && <span className={`pct-badge is-${status}`}>{pct1.format(footerRatio)}</span>}
            </div>
            <div className="diolah-delta">
              {deltaText
                ? <span className={`delta-chip ${diff! > 0 ? 'is-up' : 'is-down'}`}><span aria-hidden="true">{diff! > 0 ? '▲' : '▼'}</span> {deltaText}</span>
                : <span className="delta-chip is-flat" title="Tidak ada perubahan / belum ada pembanding">–</span>}
            </div>
          </div>
        }
        const isZeroFooter = typeof displayFooterVal === 'number' && displayFooterVal === 0
        return <td key={id} className={numericColumns.has(id) ? 'num' : undefined} title={result.reason ?? `${result.coverage} dari ${data.rows.length} ${entity}`}>
          {footerBadge ?? (isZeroFooter ? <span className="val-zero">{formattedFooter}</span> : formattedFooter)}
          {print && result.reason && <small>{result.reason}</small>}
        </td>
      })}</tr></tfoot>}
    </table></div>
    {rlSchedule && (isCombinedStatusTable
      ? <p className="table-status-note"><strong>Keterangan status (Progres Pencacahan FASIH):</strong> <em>Total (Assignment)</em> = jumlah semua assignment (semua harus di-submit) · <em>Open</em> = assignment belum diisi · <em>Draft</em> = assignment diisi dan disimpan sementara · <em>Diolah</em> = assignment telah di-submit dengan status assignment selain Rejected (<strong>Submitted / Approved / Completed / Edited / Revoked</strong>), dihitung dari <em>Total − (Open + Draft + Rejected)</em> · <em>Sisa</em> = jumlah assignment yang masih <strong>Open / Draft / Rejected</strong>. Baris yang disorot hijau (<span className="complete-row-badge">✓ 100%</span>) menandakan seluruh status pada tabel gabungan telah mencapai 100%.</p>
      : <p className="table-status-note"><strong>Keterangan status:</strong> <em>Draft</em> mencakup Draft dan Reject (termasuk Reject Admin). <em>Diolah</em> mencakup assignment yang telah di-submit selain Rejected (Submitted, Approved, Completed, Edited, Revoked).</p>
    )}
    {!rows.length && <p className="empty-inline">Tidak ada {entity} yang cocok. {!print && hasActiveFilters &&
      <button type="button" className="text-button" onClick={() => { setQuery(''); setBand('all'); setColFilters({}) }}>Tampilkan semua</button>}</p>}
    {paginated && <div className="result-pagination" aria-label={`Halaman ${entity}`}>
      <button className="button subtle" type="button" disabled={pageIndex === 0} onClick={() => setPageChoice({ rows, index: pageIndex - 1 })}>Sebelumnya</button>
      <span role="status">{fmt.format(pageIndex * pageSize + 1)}–{fmt.format(Math.min(rows.length, (pageIndex + 1) * pageSize))} dari {fmt.format(rows.length)} · Hal. {pageIndex + 1}/{Math.ceil(rows.length / pageSize)}</span>
      <button className="button subtle" type="button" disabled={(pageIndex + 1) * pageSize >= rows.length} onClick={() => setPageChoice({ rows, index: pageIndex + 1 })}>Berikutnya</button>
    </div>}
  </article>
}

const mapTiers = [
  { id: 'sangat-baik', label: '≥ 95%', color: '#059669', min: 0.95 },
  { id: 'tinggi', label: '85–94%', color: '#10b981', min: 0.85 },
  { id: 'baik', label: '70–84%', color: '#06b6d4', min: 0.70 },
  { id: 'sedang', label: '55–69%', color: '#f59e0b', min: 0.55 },
  { id: 'perhatian', label: '40–54%', color: '#f97316', min: 0.40 },
  { id: 'kritis', label: '< 40%', color: '#ef4444', min: 0 },
  { id: 'kosong', label: 'Belum ada data', color: '#cbd5e1', min: -1 },
] as const

function classifyMapRatio(ratio: number | null) {
  if (ratio == null || !Number.isFinite(ratio)) return mapTiers[6]
  for (const tier of mapTiers) {
    if (tier.min >= 0 && ratio >= tier.min) return tier
  }
  return mapTiers[5]
}

function SumbarMapWidget({ widget, dataset, report }: { widget: Widget; dataset: Dataset; report: Report }) {
  const availableDatasets = useMemo(
    () => selectRlDatasets(report.definition.datasets, report.data, widget.mapDatasets),
    [report.definition.datasets, report.data, widget.mapDatasets],
  )
  const defaultDsId = availableDatasets.some(ds => ds.id === dataset.id)
    ? dataset.id
    : (availableDatasets[0]?.id ?? dataset.id)
  const [activeDatasetId, setActiveDatasetId] = useState<string>(defaultDsId)
  const selectedDataset = availableDatasets.find(ds => ds.id === activeDatasetId) ?? availableDatasets[0] ?? dataset
  const currentData = report.data[selectedDataset.id] ?? empty
  const [selectedCode, setSelectedCode] = useState<string | null>(null)
  const [hoveredCode, setHoveredCode] = useState<string | null>(null)

  const computeRatioMap = (ds: Dataset, data: DatasetData) => {
    const m = new Map<string, { name: string; actual: number; target: number | null; ratio: number | null }>()
    const useWidgetFields = ds.id === dataset.id && Boolean(widget.field)
    if (useWidgetFields) {
      const fieldId = widget.field ?? ds.fields.find(f => f.unit === 'count' || f.unit === 'number')?.id ?? ''
      const targetId = widget.target
      const maxActual = !targetId ? Math.max(1, ...data.rows.map(r => Number(r.values[fieldId]) || 0)) : 1
      for (const r of data.rows) {
        if (!r?.code) continue
        const code = String(r.code).slice(0, 4)
        const actual = Number(r.values[fieldId]) || 0
        const target = targetId ? (Number(r.values[targetId]) || 0) : null
        const ratio = target != null ? (target > 0 ? actual / target : null) : actual / maxActual
        m.set(code, { name: r.name, actual, target, ratio })
      }
      return m
    }
    const rlMap = extractRlDistrictMetrics(ds, data, report.definition.summaryReport)
    for (const [code, info] of rlMap.entries()) {
      const ratio = info.target > 0 ? info.done / info.target : null
      m.set(code, { name: info.name, actual: info.done, target: info.target, ratio })
    }
    return m
  }

  const rowMap = useMemo(
    () => computeRatioMap(selectedDataset, currentData),
    [selectedDataset, currentData, dataset.id, widget.field, widget.target, report.definition.summaryReport],
  )

  const allDatasetMaps = useMemo(
    () => availableDatasets.map(ds => ({ dataset: ds, map: computeRatioMap(ds, report.data[ds.id] ?? empty) })),
    [availableDatasets, report.data, dataset.id, widget.field, widget.target, report.definition.summaryReport],
  )

  const tierCounts = useMemo(() => {
    const counts = new Map<string, number>(mapTiers.map(t => [t.id, 0]))
    for (const d of SUMBAR_DISTRICTS) {
      const info = rowMap.get(d.code)
      const tier = classifyMapRatio(info ? info.ratio : null)
      counts.set(tier.id, (counts.get(tier.id) ?? 0) + 1)
    }
    return counts
  }, [rowMap])

  const activeCode = hoveredCode ?? selectedCode
  const activeDistrict = activeCode ? SUMBAR_DISTRICTS.find(d => d.code === activeCode) : null
  const activeInfo = activeCode ? rowMap.get(activeCode) : null
  const activeTier = classifyMapRatio(activeInfo ? activeInfo.ratio : null)

  return <article className="panel chart map-panel">
    <div className="chart-title">
      <div>
        <span className="metric-label">{selectedDataset.label} · 19 Kab/Kota</span>
        <h3>{widget.title}</h3>
        {widget.description && <p>{widget.description}</p>}
      </div>
      {availableDatasets.length > 1 && (
        <div className="segmented map-dataset-tabs" role="tablist" aria-label="Pilih indikator peta">
          {availableDatasets.map(ds => (
            <button
              key={ds.id}
              type="button"
              role="tab"
              aria-selected={selectedDataset.id === ds.id}
              className={selectedDataset.id === ds.id ? 'selected' : ''}
              onClick={() => setActiveDatasetId(ds.id)}
            >
              {ds.label}
            </button>
          ))}
        </div>
      )}
    </div>
    <div className="map-stage">
      <svg viewBox={SUMBAR_MAP_VIEWBOX} className="map-svg" role="img" aria-label={`Peta ${widget.title}`}>
        {SUMBAR_DISTRICTS.map(d => {
          const info = rowMap.get(d.code)
          const tier = classifyMapRatio(info ? info.ratio : null)
          const isActive = activeCode === d.code
          return <path
            key={d.code}
            d={d.d}
            fill={tier.color}
            fillOpacity={info ? 0.88 : 0.65}
            fillRule="evenodd"
            stroke={isActive ? '#0f172a' : '#ffffff'}
            strokeWidth={isActive ? 2.4 : 1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="map-polygon"
            tabIndex={0}
            aria-label={`${d.name}: ${info ? (info.ratio != null ? pct.format(info.ratio) : fmt.format(info.actual)) : 'Belum ada data'}`}
            onMouseEnter={() => setHoveredCode(d.code)}
            onMouseLeave={() => setHoveredCode(null)}
            onFocus={() => setHoveredCode(d.code)}
            onBlur={() => setHoveredCode(null)}
            onClick={() => setSelectedCode(prev => prev === d.code ? null : d.code)}
          />
        })}
      </svg>
      <aside className="map-detail-card" aria-live="polite">
        {activeDistrict ? <>
          <div className="map-detail-head">
            <div>
              <span className="map-detail-code">Kode {activeDistrict.code}</span>
              <h4>{activeInfo?.name ?? activeDistrict.name}</h4>
            </div>
            <span className="map-detail-badge" style={{ background: activeTier.color }}>
              {activeInfo?.ratio != null ? pct.format(activeInfo.ratio) : '—'}
            </span>
          </div>
          {allDatasetMaps.length > 1 ? (
            <div className="map-multi-progress">
              {allDatasetMaps.map(({ dataset: ds, map }) => {
                const entry = map.get(activeDistrict.code)
                const ratio = entry?.ratio ?? null
                const tier = classifyMapRatio(ratio)
                return <div key={ds.id} className="map-multi-item">
                  <div className="map-multi-row">
                    <span>{ds.label}</span>
                    <strong>{ratio != null ? pct.format(ratio) : '—'}</strong>
                  </div>
                  <div className="progress-track" aria-hidden="true">
                    <span className="chart-fill" style={{ background: tier.color, transform: `scaleX(${Math.max(0, Math.min(1, ratio ?? 0))})` }} />
                  </div>
                </div>
              })}
            </div>
          ) : activeInfo ? <>
            {activeInfo.ratio != null && <div className="progress-track" aria-hidden="true"><span className="chart-fill" style={{ background: activeTier.color, transform: `scaleX(${Math.max(0, Math.min(1, activeInfo.ratio))})` }} /></div>}
            <dl className="map-detail-stats">
              <div><dt>Capaian</dt><dd>{fmt.format(activeInfo.actual)}</dd></div>
              {activeInfo.target != null && <div><dt>Target</dt><dd>{fmt.format(activeInfo.target)}</dd></div>}
              {activeInfo.target != null && <div><dt>Sisa</dt><dd>{fmt.format(Math.max(0, activeInfo.target - activeInfo.actual))}</dd></div>}
            </dl>
          </> : <p className="muted-text">Wilayah ini belum memiliki data pada snapshot aktif.</p>}
        </> : <p className="muted-text">Arahkan kursor atau klik salah satu kabupaten/kota pada peta untuk melihat progres RLU, RLK, dan RLAK.</p>}
      </aside>
    </div>
    <div className="map-legend-bar" role="region" aria-label="Klasifikasi capaian">
      <div className="map-scale" title="Skala capaian: < 40%, 40–54%, 55–69%, 70–84%, 85–94%, ≥ 95%">
        <span className="map-scale-label">0%</span>
        <div className="map-scale-track" aria-hidden="true">
          {mapTiers.slice(0, 6).reverse().map(t => (
            <span key={t.id} style={{ background: t.color }} title={t.label} />
          ))}
        </div>
        <span className="map-scale-label">95%+</span>
      </div>
      <div className="map-legend-active" role="list">
        {mapTiers.filter(t => (tierCounts.get(t.id) ?? 0) > 0).map(t => {
          const count = tierCounts.get(t.id) ?? 0
          return <span key={t.id} className="map-legend-pill" role="listitem">
            <i style={{ background: t.color }} aria-hidden="true" />
            <span>{t.label}</span>
            <b>{count}</b>
          </span>
        })}
      </div>
    </div>
  </article>
}

function VelocityTrend({ widget, dataset, report }: { widget: Widget; dataset: Dataset; report: Report }) {
  const fieldId = widget.field ?? dataset.fields.find(f => f.unit === 'count' || f.unit === 'number')?.id ?? ''
  const field = dataset.fields.find(f => f.id === fieldId)
  const targetFieldId = widget.target
  const currentData = report.data[dataset.id] ?? empty
  const prevData = report.baseline?.[dataset.id]

  const points = (report.trendHistory ?? [])
    .map(pt => ({
      date: pt.date,
      time: pt.time,
      value: pt.datasets[dataset.id]?.[fieldId] ?? 0,
      target: targetFieldId ? (pt.datasets[dataset.id]?.[targetFieldId] ?? 0) : undefined,
    }))
    .filter((_, idx, arr) => arr.length > 0 && idx >= 0)

  const latest = points[points.length - 1] ?? {
    date: report.condition.date,
    time: report.condition.time,
    value: currentData.reported?.[fieldId] ?? currentData.rows.reduce((s, r) => s + (Number(r.values[fieldId]) || 0), 0),
    target: targetFieldId ? (currentData.reported?.[targetFieldId] ?? currentData.rows.reduce((s, r) => s + (Number(r.values[targetFieldId]) || 0), 0)) : undefined,
  }
  const first = points[0] ?? latest
  const spanDays = Math.max(1, Math.round((Date.parse(`${latest.date}T00:00:00Z`) - Date.parse(`${first.date}T00:00:00Z`)) / 86_400_000))
  const velocity = points.length >= 2 ? (latest.value - first.value) / spanDays : null
  const remaining = latest.target != null ? Math.max(0, latest.target - latest.value) : null
  const etaDays = velocity != null && velocity > 0 && remaining != null ? Math.ceil(remaining / velocity) : null
  const etaDate = etaDays != null ? (() => {
    const d = new Date(`${latest.date}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() + etaDays)
    return conditionDate(d.toISOString().slice(0, 10))
  })() : null

  const prevPoint = points.length >= 2 ? points[points.length - 2] : null
  const dailyDelta = prevPoint ? latest.value - prevPoint.value : null

  // Top 3 regions by daily delta (if baseline exists) or by current value
  const topRegions = useMemo(() => {
    const prevMap = new Map((prevData?.rows ?? []).map(r => [r.code, Number(r.values[fieldId]) || 0]))
    return currentData.rows
      .map(r => {
        const cur = Number(r.values[fieldId]) || 0
        const prev = prevMap.get(r.code)
        const diff = prev != null ? cur - prev : null
        return { code: r.code, name: r.name, cur, diff }
      })
      .sort((a, b) => (b.diff ?? b.cur) - (a.diff ?? a.cur))
      .slice(0, 3)
  }, [currentData.rows, prevData?.rows, fieldId])

  const vals = points.length ? points.map(p => p.value) : [latest.value]
  const minVal = Math.min(...vals)
  const maxVal = Math.max(...vals)
  const range = Math.max(1, maxVal - minVal)
  const svgW = 360, svgH = 72, padX = 10, padY = 10
  const coords = (points.length >= 2 ? points : [latest, latest]).map((p, i, arr) => {
    const x = padX + (i / Math.max(1, arr.length - 1)) * (svgW - padX * 2)
    const y = svgH - padY - ((p.value - minVal) / range) * (svgH - padY * 2)
    return { x, y, date: p.date, value: p.value }
  })
  const polyline = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
  const area = `${padX},${svgH - padY} ${polyline} ${(svgW - padX)},${svgH - padY}`

  return <article className="panel chart velocity-panel">
    <div className="chart-title">
      <div>
        <span className="metric-label">{dataset.label} · {points.length || 1} hari</span>
        <h3>{widget.title}</h3>
        {widget.description && <p>{widget.description}</p>}
      </div>
    </div>
    <div className="velocity-stats">
      <div className="velocity-stat">
        <span>Laju rata-rata</span>
        <strong>{velocity != null ? `${velocity >= 0 ? '+' : ''}${deltaFmt.format(velocity)} / hari` : 'Hari ke-1'}</strong>
        <small>{velocity != null ? `Rentang ${spanDays} hari` : 'Butuh snapshot H+1'}</small>
      </div>
      <div className="velocity-stat">
        <span>{etaDays != null ? 'Estimasi selesai' : 'Sisa beban'}</span>
        <strong>{etaDays != null ? `~${fmt.format(etaDays)} hari` : remaining != null ? fmt.format(remaining) : fmt.format(latest.value)}</strong>
        <small>{etaDate ? `Target ${etaDate}` : remaining != null ? `${field?.label ?? 'Capaian'} tersisa` : (field?.label ?? 'Total saat ini')}</small>
      </div>
      <div className="velocity-stat">
        <span>Perubahan harian</span>
        <strong>{dailyDelta != null ? `${dailyDelta >= 0 ? '+' : ''}${fmt.format(dailyDelta)}` : '—'}</strong>
        <small>{prevPoint ? `vs ${conditionDate(prevPoint.date)}` : 'Baseline belum ada'}</small>
      </div>
    </div>
    <div className="velocity-chart">
      <svg viewBox={`0 0 ${svgW} ${svgH}`} role="img" aria-label={`Grafik tren ${widget.title}`}>
        <polygon points={area} fill="var(--brand)" fillOpacity="0.08" />
        <polyline fill="none" stroke="var(--brand)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" points={polyline} />
        {coords.map((c, idx) => <circle key={idx} cx={c.x} cy={c.y} r={idx === coords.length - 1 ? 3.8 : 2.5} fill="var(--paper)" stroke="var(--brand)" strokeWidth="2" />)}
      </svg>
      <div className="velocity-axis">
        <span>{conditionDate(first.date)}</span>
        <span>{fmt.format(latest.value)} {field?.label ?? ''}</span>
      </div>
    </div>
    {topRegions.length > 0 && <div className="velocity-leaders">
      <span className="velocity-leaders-title">{prevData ? 'Pertumbuhan tertinggi hari ini' : 'Capaian tertinggi saat ini'}</span>
      <ul>{topRegions.map(r => <li key={r.code}><span>{r.name}</span><b>{r.diff != null ? `${r.diff >= 0 ? '+' : ''}${fmt.format(r.diff)} (${fmt.format(r.cur)})` : fmt.format(r.cur)}</b></li>)}</ul>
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
    if (item.type === 'map') return <SumbarMapWidget widget={item} dataset={dataset} report={report} />
    if (item.type === 'velocity') return <VelocityTrend widget={item} dataset={dataset} report={report} />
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
  const hasTable = definition.widgets.some(item => item.type === 'table')
  const groups: { kind: 'metric' | 'table' | 'other'; items: Widget[] }[] = []
  for (const item of definition.widgets) {
    const topCard = metricTypes.has(item.type) || ((item.type === 'text' || item.type === 'day_counter') && item.width !== 'full')
    const kind = ((item.type === 'table' && (print || item.width === 'full')) || (!print && hasTable && item.type === 'velocity')) ? 'table' :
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
          {group.items.length > 1 && <div className="segmented" aria-label="Pilih tampilan rincian">{group.items.map(item => <button key={item.id} aria-pressed={selected.id === item.id} className={selected.id === item.id ? 'selected' : ''} onClick={() => setActive(current => ({ ...current, [key]: item.id }))}>{item.type === 'velocity' ? item.title : group.items.filter(other => other.dataset === item.dataset && other.type === 'table').length > 1 ? item.title : item.type === 'table' && group.items.some(other => other.type === 'velocity') ? item.title : definition.datasets.find(dataset => dataset.id === item.dataset)?.label ?? item.title}</button>)}</div>}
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
