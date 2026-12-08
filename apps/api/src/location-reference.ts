import type { DataRow } from '../../../packages/contracts/index'
import slsNames from '../../../templates/sls-names.json' with { type: 'json' }
import villages from '../../../templates/villages.json' with { type: 'json' }

// Names from msubsls_26_1_1300 (semester 2026_1) are shared by Sub-SLS under the same 14-digit SLS.
const slsByCode: Record<string, string> = slsNames
// The September 2026 BPS–Dagri crosswalk supplies the BPS village and subdistrict labels.
const villageByCode: Record<string, string[]> = villages
const subdistrictByCode = new Map<string, string>()
for (const [code, [, subdistrict]] of Object.entries(villageByCode)) {
  if (subdistrict) subdistrictByCode.set(code.slice(0, 7), subdistrict)
}

export function labelBpsRow(row: DataRow, subSls: boolean): DataRow {
  if (row.level === 'subdistrict' && /^\d{7}$/.test(row.code)) {
    const label = subdistrictByCode.get(row.code)
    return label ? { ...row, name: label } : row
  }
  if (!subSls && row.level !== 'sls' && row.level !== 'village') return row
  const code = row.code.replaceAll('/', '')
  const village = villageByCode[code.slice(0, 10)]
  if (!subSls && row.level === 'village') return village ? { ...row, name: village[0] } : row
  const name = slsByCode[code.slice(0, 14)] ?? row.name
  return { ...row, name, ...(subSls && village && { village: { name: village[0], subdistrict: village[1] } }) }
}
