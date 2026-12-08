import * as xlsx from 'xlsx'
import type { InputFile } from './index'

type TextItem = { str: string; x: number; y: number; w: number; h: number }
type Line = { y: number; items: TextItem[] }

const norm = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ')

function groupLines(items: TextItem[]): Line[] {
  const sorted = [...items].filter(item => item.str.trim().length > 0).sort((a, b) => b.y - a.y || a.x - b.x)
  const lines: Line[] = []
  for (const item of sorted) {
    const existing = lines.find(line => Math.abs(line.y - item.y) <= 3.5)
    if (existing) existing.items.push(item)
    else lines.push({ y: item.y, items: [item] })
  }
  for (const line of lines) line.items.sort((a, b) => a.x - b.x)
  return lines
}

function mergeCellsOnLine(items: TextItem[], gapThreshold = 6): { x: number; right: number; text: string }[] {
  const cells: { x: number; right: number; text: string }[] = []
  for (const item of items) {
    const text = item.str.trim()
    if (!text) continue
    const last = cells.at(-1)
    if (last && item.x - last.right <= gapThreshold) {
      last.text = `${last.text} ${text}`.replace(/\s+/g, ' ').trim()
      last.right = Math.max(last.right, item.x + item.w)
    } else {
      cells.push({ x: item.x, right: item.x + item.w, text })
    }
  }
  return cells
}

function assignColumns(cells: { x: number; right: number; text: string }[], anchors: number[]): string[] {
  const row = Array.from({ length: anchors.length }, () => '')
  for (const cell of cells) {
    const center = (cell.x + cell.right) / 2
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < anchors.length; i++) {
      const dist = Math.abs(center - anchors[i])
      if (dist < bestDist) { bestDist = dist; best = i }
    }
    row[best] = row[best] ? `${row[best]} ${cell.text}` : cell.text
  }
  return row.map(v => v.trim())
}

function parseCellValue(raw: string): string | number {
  const text = raw.trim()
  if (!text) return ''
  if (/^\d{1,3}(?:\.\d{3})*,\d+\s*%$/.test(text) || /^\d+(?:[.,]\d+)?\s*%$/.test(text)) {
    const num = Number(text.replace(/\s*%$/, '').replace(/\./g, '').replace(',', '.'))
    if (Number.isFinite(num)) return num
  }
  return text
}

export async function convertPdfToExcel(file: InputFile): Promise<{
  filename: string; bytes: Uint8Array; rows: number; columns: string[]; sheets: string[];
}> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const loading = pdfjs.getDocument({ data: new Uint8Array(file.bytes), useSystemFonts: true, disableFontFace: true })
  const doc = await loading.promise
  const pageLines: Line[][] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const content = await page.getTextContent()
    const items: TextItem[] = []
    for (const raw of content.items) {
      if (!('str' in raw) || !raw.str.trim()) continue
      const tx = raw.transform
      items.push({ str: raw.str, x: tx[4], y: tx[5], w: raw.width || raw.str.length * 4.5, h: Math.abs(tx[3]) || 8 })
    }
    pageLines.push(groupLines(items))
  }

  // Detect column anchors from the widest multi-column lines on page 1
  const firstPage = pageLines[0] ?? []
  let headerIdx = -1
  let bestCount = 0
  for (let i = 0; i < Math.min(firstPage.length, 25); i++) {
    const cells = mergeCellsOnLine(firstPage[i].items)
    if (cells.length >= 4 && cells.length > bestCount) {
      bestCount = cells.length
      headerIdx = i
    }
  }
  if (headerIdx < 0) throw new Error('Tidak ditemukan struktur tabel pada berkas PDF ini.')

  // Collect header lines (may wrap onto 2 lines right after headerIdx before first numeric/data row)
  const headerCells = mergeCellsOnLine(firstPage[headerIdx].items)
  const anchors = headerCells.map(cell => (cell.x + cell.right) / 2)
  const headerNames = headerCells.map(cell => cell.text)

  let dataStartOnFirst = headerIdx + 1
  while (dataStartOnFirst < Math.min(firstPage.length, headerIdx + 3)) {
    const line = firstPage[dataStartOnFirst]
    const cells = mergeCellsOnLine(line.items)
    const mapped = assignColumns(cells, anchors)
    const looksLikeData = mapped.some(v => /\d+\s*\/\s*\d+/.test(v) || /\d+[.,]\d+%/.test(v) || /^\d{6,}$/.test(v))
    if (looksLikeData || cells.length >= anchors.length - 1 && /^\d+$/.test(mapped[0])) break
    for (let i = 0; i < anchors.length; i++) {
      if (mapped[i]) headerNames[i] = `${headerNames[i]} ${mapped[i]}`.replace(/\s+/g, ' ').trim()
    }
    dataStartOnFirst++
  }

  const headerSignature = norm(headerNames.join(' '))
  const rawRows: string[][] = []

  for (let pageIndex = 0; pageIndex < pageLines.length; pageIndex++) {
    const lines = pageLines[pageIndex]
    let start = pageIndex === 0 ? dataStartOnFirst : 0
    if (pageIndex > 0) {
      // Skip repeated table header lines at top of subsequent pages
      while (start < Math.min(lines.length, 4)) {
        const mapped = assignColumns(mergeCellsOnLine(lines[start].items), anchors)
        const text = norm(mapped.join(' '))
        if (text && headerSignature.includes(text.split(' ')[0]) && !/\d{4,}/.test(text)) {
          start++
          continue
        }
        break
      }
    }
    for (let i = start; i < lines.length; i++) {
      const cells = mergeCellsOnLine(lines[i].items)
      const mapped = assignColumns(cells, anchors)
      const nonEmpty = mapped.filter(Boolean).length
      if (!nonEmpty) continue
      const isContinuation = !mapped[0] && rawRows.length > 0 && nonEmpty < Math.ceil(anchors.length / 2)
      if (isContinuation) {
        const prev = rawRows[rawRows.length - 1]
        for (let c = 0; c < anchors.length; c++) {
          if (mapped[c]) prev[c] = prev[c] ? `${prev[c]} ${mapped[c]}` : mapped[c]
        }
      } else {
        rawRows.push(mapped)
      }
    }
  }

  if (!rawRows.length) throw new Error('Tabel PDF ditemukan tetapi tidak ada baris data yang dapat diekstrak.')

  // Expand "X / Y" ratio columns (e.g. "56 / 488") into two numeric columns: "<Header>" and "Target <Header>"
  const ratioCols = new Set<number>()
  for (let c = 0; c < headerNames.length; c++) {
    const nonEmpty = rawRows.map(r => r[c]).filter(Boolean)
    if (nonEmpty.length > 0 && nonEmpty.filter(v => /^\d+\s*\/\s*\d+$/.test(v)).length / nonEmpty.length >= 0.7) {
      ratioCols.add(c)
    }
  }

  const finalHeaders: string[] = []
  for (let c = 0; c < headerNames.length; c++) {
    finalHeaders.push(headerNames[c] || `Kolom ${c + 1}`)
    if (ratioCols.has(c)) finalHeaders.push('Target')
  }

  const finalRows: (string | number)[][] = rawRows.map(row => {
    const out: (string | number)[] = []
    for (let c = 0; c < headerNames.length; c++) {
      const cell = row[c] ?? ''
      if (ratioCols.has(c)) {
        const m = cell.match(/^(\d+)\s*\/\s*(\d+)$/)
        out.push(m ? Number(m[1]) : parseCellValue(cell))
        out.push(m ? Number(m[2]) : 0)
      } else {
        out.push(parseCellValue(cell))
      }
    }
    return out
  })

  const book = xlsx.utils.book_new()
  const mainSheet = xlsx.utils.aoa_to_sheet([finalHeaders, ...finalRows])
  xlsx.utils.book_append_sheet(book, mainSheet, 'Data PDF')
  const sheets = ['Data PDF']

  // If the table contains Kabupaten/Kota code & numeric Direview/Target, also add a ready-to-use "Rekap Kabupaten" sheet
  const kabCodeIdx = finalHeaders.findIndex(h => /^kode\s*kab/i.test(h))
  const kabNameIdx = finalHeaders.findIndex(h => /^nama\s*kab/i.test(h))
  const reviewIdx = finalHeaders.findIndex(h => /direview|selesai/i.test(h) && !/status/i.test(h))
  const targetIdx = finalHeaders.findIndex(h => /^target$/i.test(h))
  const statusIdx = finalHeaders.findIndex(h => /^status$/i.test(h))
  if (kabCodeIdx >= 0 && targetIdx >= 0 && reviewIdx >= 0) {
    const groups = new Map<string, { code: string; name: string; totalSls: number; belum: number; progress: number; clerical: number; direview: number; target: number }>()
    for (const row of finalRows) {
      const code = String(row[kabCodeIdx] ?? '').trim()
      if (!/^\d{4}$/.test(code)) continue
      const name = kabNameIdx >= 0 ? String(row[kabNameIdx] ?? '').trim() : code
      const entry = groups.get(code) ?? { code, name, totalSls: 0, belum: 0, progress: 0, clerical: 0, direview: 0, target: 0 }
      entry.totalSls++
      const st = statusIdx >= 0 ? norm(String(row[statusIdx] ?? '')) : ''
      if (st.includes('clerical') || st.includes('selesai') && !st.includes('belum')) entry.clerical++
      else if (st.includes('progress')) entry.progress++
      else entry.belum++
      entry.direview += Number(row[reviewIdx] ?? 0) || 0
      entry.target += Number(row[targetIdx] ?? 0) || 0
      groups.set(code, entry)
    }
    if (groups.size > 0) {
      const rekapHeaders = ['Kode Wilayah', 'Nama Kabupaten', 'Total SLS', 'SLS Belum Selesai', 'SLS In Progress', 'SLS Clerical Review', 'Direview', 'Target', 'Progres (%)']
      const rekapRows = [...groups.values()].sort((a, b) => a.code.localeCompare(b.code)).map(g => [
        g.code, g.name, g.totalSls, g.belum, g.progress, g.clerical, g.direview, g.target,
        g.target > 0 ? Number(((g.direview / g.target) * 100).toFixed(2)) : 0,
      ])
      xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([rekapHeaders, ...rekapRows]), 'Rekap Kabupaten')
      sheets.push('Rekap Kabupaten')
    }
  }

  const baseName = file.name.replace(/\.pdf$/i, '') || 'hasil-konversi'
  const bytes = new Uint8Array(xlsx.write(book, { type: 'array', bookType: 'xlsx' }))
  return { filename: `${baseName}.xlsx`, bytes, rows: finalRows.length, columns: finalHeaders, sheets }
}
