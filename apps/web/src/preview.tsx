import { useMemo, useState } from 'react'
import { definitionSchema, type Definition, type Report, type SnapshotData } from '../../../packages/contracts/index'
import { applyFormulas } from '../../../packages/metrics/index'
import { DashboardWidgets, type LayoutControls } from '../../../packages/widgets/index'
import { conditionDate, currentWib, type DashboardDetail, type Sorts } from './api'
import { Alert } from './common'
import { AssignmentDetailsSection } from './assignment-details'

export function DraftPreview({ detail, draft = detail.draft, inline = false, layout, sample }: {
  detail: DashboardDetail; draft?: Definition; inline?: boolean; layout?: LayoutControls; sample?: SnapshotData;
}) {
  const [sorts, setSorts] = useState<Sorts>({})
  const snapshot = sample ? null : detail.preview
  const { report, error, unavailable } = useMemo(() => {
    const [date, time] = currentWib()
    const base: Report = snapshot ?? {
      id: detail.id, slug: detail.slug, template: detail.template, definition: draft, demo: false,
      condition: { date, time }, data: sample ?? {}, baseline: null, baselineReason: null, history: [], currentRelease: '',
      activityStatus: detail.activityStatus, closedAt: detail.closedAt,
    }
    const identity = { ...draft, title: draft.title.trim() || 'Judul kegiatan' }
    const result = definitionSchema.safeParse(identity)
    const unavailable = new Set<string>()
    const definition = result.success ? result.data : identity
    if (!result.success) for (const widget of identity.widgets) {
      if (!definitionSchema.safeParse({ ...identity, widgets: [widget] }).success) unavailable.add(widget.id)
    }
    try {
      const calculate = (source: SnapshotData): SnapshotData => Object.fromEntries(definition.datasets.map(dataset => {
        const input = source[dataset.id] ?? { rows: [] }
        const data = applyFormulas(dataset, input)
        return [dataset.id, { ...data, detail: dataset.publicDetail ? data.detail : undefined }]
      }))
      return { report: { ...base, definition, data: calculate(base.data), baseline: base.baseline && calculate(base.baseline) },
        unavailable, error: result.success ? undefined : result.error.issues[0]?.message }
    } catch (failure) {
      return { report: { ...base, definition, data: {}, baseline: null }, unavailable: new Set(definition.widgets.map(widget => widget.id)), error: (failure as Error).message }
    }
  }, [draft, snapshot, sample, detail.id, detail.slug, detail.template, detail.activityStatus, detail.closedAt])

  const status = sample ? 'Contoh dari berkas pilihan' : snapshot?.demo ? 'Data contoh' : !snapshot ? 'Belum ada data kegiatan' : `${conditionDate(snapshot.condition.date)} · ${snapshot.condition.time} WIB`
  const Heading = inline ? 'h3' : 'h2'
  const visible = layout ? report : { ...report, definition: { ...report.definition, widgets: report.definition.widgets.filter(widget => !unavailable.has(widget.id)) } }
  return <div className={inline ? 'draft-preview draft-preview-inline' : 'draft-preview'}>
    <header className="preview-header">
      <p><span>{report.definition.satker}</span><span>{status}</span></p>
      <Heading>{report.definition.title}</Heading>
    </header>
    {visible.definition.widgets.length || layout ? <DashboardWidgets report={visible} layout={layout && { ...layout, unavailable }} sorts={sorts} onSort={(id, sort) => setSorts(current => {
        const next = { ...current }
        if (sort) next[id] = sort
        else delete next[id]
        return next
      })} /> : <p className="panel empty-inline">Belum ada komponen untuk ditampilkan.</p>}
    {error && <Alert tone="info">{error}</Alert>}
    {detail.assignmentDetails && <AssignmentDetailsSection details={detail.assignmentDetails} theme={report.definition.theme} />}
  </div>
}
