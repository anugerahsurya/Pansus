import { useEffect, useState } from 'react'

export type LoadingSnapshot = {
  active: boolean
  visible: boolean
  percent: number
  label: string
  elapsedSec: number
  count: number
}

type Task = { id: number; label: string; percent: number | null; startedAt: number }

export class LoadingTracker {
  private tasks = new Map<number, Task>()
  private nextId = 1
  private listeners = new Set<(state: LoadingSnapshot) => void>()
  private timer: number | undefined
  private hideTimer: number | undefined
  private showDelayTimer: number | undefined
  private state: LoadingSnapshot = { active: false, visible: false, percent: 0, label: '', elapsedSec: 0, count: 0 }

  subscribe(fn: (state: LoadingSnapshot) => void) {
    this.listeners.add(fn)
    fn(this.state)
    return () => { this.listeners.delete(fn) }
  }

  private emit() {
    for (const fn of this.listeners) fn(this.state)
  }

  private compute() {
    const list = [...this.tasks.values()]
    if (!list.length) {
      if (this.timer) { window.clearInterval(this.timer); this.timer = undefined }
      if (this.showDelayTimer) { window.clearTimeout(this.showDelayTimer); this.showDelayTimer = undefined }
      if (this.state.visible) {
        this.state = { ...this.state, active: false, percent: 100, label: 'Selesai', count: 0 }
        this.emit()
        this.hideTimer = window.setTimeout(() => {
          this.state = { active: false, visible: false, percent: 0, label: '', elapsedSec: 0, count: 0 }
          this.emit()
        }, 380)
      } else {
        this.state = { active: false, visible: false, percent: 0, label: '', elapsedSec: 0, count: 0 }
        this.emit()
      }
      return
    }
    const now = Date.now()
    const earliest = Math.min(...list.map(t => t.startedAt))
    const elapsedSec = Math.max(0, (now - earliest) / 1000)
    const latest = list[list.length - 1]
    const explicit = list.map(t => t.percent).filter((p): p is number => p !== null)
    const asymptotic = Math.min(92, Math.round(18 + 74 * (1 - Math.exp(-elapsedSec / 2.6))))
    const percent = explicit.length ? Math.round(explicit.reduce((a, b) => a + b, 0) / explicit.length) : asymptotic
    this.state = {
      active: true,
      visible: this.state.visible,
      percent: Math.max(this.state.active ? this.state.percent : 8, Math.min(99, percent)),
      label: latest.label,
      elapsedSec,
      count: list.length,
    }
    this.emit()
  }

  begin(label = 'Memuat data…') {
    if (this.hideTimer) { window.clearTimeout(this.hideTimer); this.hideTimer = undefined }
    const id = this.nextId++
    this.tasks.set(id, { id, label, percent: null, startedAt: Date.now() })
    if (!this.timer) {
      this.timer = window.setInterval(() => this.compute(), 180)
    }
    if (!this.state.visible && !this.showDelayTimer) {
      this.showDelayTimer = window.setTimeout(() => {
        this.showDelayTimer = undefined
        if (this.tasks.size > 0) {
          this.state = { ...this.state, visible: true }
          this.compute()
        }
      }, 80)
    }
    this.compute()
    return id
  }

  step(id: number, percent: number, label?: string) {
    const task = this.tasks.get(id)
    if (!task) return
    task.percent = Math.max(0, Math.min(99, percent))
    if (label) task.label = label
    this.compute()
  }

  end(id: number) {
    this.tasks.delete(id)
    this.compute()
  }
}

export const globalLoader = new LoadingTracker()

export function GlobalLoadingBar() {
  const [snap, setSnap] = useState<LoadingSnapshot>(() => ({ active: false, visible: false, percent: 0, label: '', elapsedSec: 0, count: 0 }))
  useEffect(() => globalLoader.subscribe(setSnap), [])
  if (!snap.visible) return null
  return (
    <div className="global-loading" role="status" aria-live="polite" aria-label={snap.label}>
      <div className="global-loading-track"><span className="global-loading-fill" style={{ width: `${snap.percent}%` }} /></div>
      <div className="global-loading-pill">
        <svg className="spinner-ring spinner-sm" viewBox="0 0 36 36" fill="none" aria-hidden="true">
          <circle className="spinner-track" cx="18" cy="18" r="14" strokeWidth="3.5" />
          <path className="spinner-arc" d="M18 4a14 14 0 0 1 14 14" strokeWidth="3.5" strokeLinecap="round" />
        </svg>
        <span className="global-loading-label">{snap.label}</span>
        <strong className="global-loading-pct">{snap.percent}%</strong>
        {snap.elapsedSec >= 1 && <small className="global-loading-time">{snap.elapsedSec.toFixed(1)} dtk</small>}
      </div>
    </div>
  )
}
