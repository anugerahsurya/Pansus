import type { DataRow, Dataset, Widget } from '../contracts/index'
import { aggregate } from '../metrics/index'

export function villageGroups(rows: DataRow[], widget: Widget, dataset: Dataset, term: string) {
  const children = new Map<string, DataRow[]>()
  for (const row of rows) {
    const text = [row.name, row.code, row.village?.name, row.village?.subdistrict].join(' ').toLocaleLowerCase('id-ID')
    if (term && !text.includes(term)) continue
    const code = row.code.slice(0, 10)
    if (!children.has(code)) children.set(code, [])
    children.get(code)!.push({ ...row, parent: code })
  }
  const parents: DataRow[] = Array.from(children, ([code, rows]) => {
    const village = rows[0].village
    const values = Object.fromEntries((widget.fields ?? []).map(id => {
      const field = dataset.fields.find(item => item.id === id)
      const rule = widget.provinceFooter?.rules[id] ?? { op: field?.unit === 'count' ? 'sum' : 'none' }
      return [id, aggregate({ rows }, id, rule, dataset).value]
    }))
    return { code, name: village?.name ?? `Desa/kelurahan ${code}`, village, level: 'village', values }
  })
  return { parents, children }
}
