import type { DatasetData, Field, ObservationGrain } from './index'

export const csvAnalysisStream = 'application/x-ndjson'
export function analysisFormat(name: string) {
  if (/\.csv$/i.test(name)) return 'CSV'
  if (/\.xlsx?$/i.test(name)) return 'Excel'
}
export type CsvAnalysisStage = 'reading' | 'mapping' | 'validating'
export type GeminiStatus = 'unconfigured' | 'configured' | 'ready' | 'unavailable'
export type CsvAnalysisEvent<T> =
  | { type: 'progress'; stage: CsvAnalysisStage }
  | { type: 'result'; data: T }
  | { type: 'error'; status: number; message: string; code?: string }

export type AiClarification = {
  sheets: string[]
  selectedSheet?: string
  hasRegion: boolean
  hasIndividual: boolean
  recommendedGrain: 'district' | 'person'
  recommendedIdentity: string
  identityOptions: { header: string; grain: 'district' | 'person'; label: string }[]
  codeColumns: string[]
  metricColumns: string[]
  questions: string[]
  summary: string
}

export type InitialColumn = {
  index: number; header: string; unit: Field['unit']; scale?: Field['scale']; private: boolean;
  primary: boolean; grain?: ObservationGrain; filled: number; distinct: number;
  issues: { count: number; cells: { location: string; value: string }[] };
}
export type InitialSource = {
  fileHash: string; rows: number; sheet?: string; headerRow?: number; jsonPath?: string;
  columns: InitialColumn[]; identity?: number; identityPairs?: [number, number][]; grain?: ObservationGrain;
  progress?: { actual: number; target?: number };
}
export type InitialRelation = {
  from: { source: number; column: number }; to: { source: number; column: number };
  matched: number; total: number; preferred?: boolean;
}
export type InitialAnalysis = {
  sources: InitialSource[]; relations: InitialRelation[]; expectedRevision: number;
  method: 'local' | 'gemini'; warning?: string;
  preview?: DatasetData[];
}

export const initialColumnId = (index: number) => `kolom_${index + 1}`
export const initialPreviewRows = 50
