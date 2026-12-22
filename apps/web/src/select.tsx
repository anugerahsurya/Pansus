import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search } from 'lucide-react'

export type SelectOption = { value: string; label: string; disabled?: boolean }

const searchFrom = 9

export function Select({ value, options, onChange, disabled, ariaLabel, placeholder, className, name }: {
  value: string; options: SelectOption[]; onChange: (value: string) => void; disabled?: boolean;
  ariaLabel?: string; placeholder?: string; className?: string; name?: string;
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const [place, setPlace] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number }>()
  const selected = options.find(option => option.value === value)
  const searchable = options.length >= searchFrom
  const shown = useMemo(() => {
    const term = query.trim().toLowerCase()
    return term ? options.filter(option => option.label.toLowerCase().includes(term)) : options
  }, [options, query])

  const measure = () => {
    const box = trigger.current?.getBoundingClientRect()
    if (!box) return
    const below = window.innerHeight - box.bottom - 12, above = box.top - 12
    const up = below < 220 && above > below
    const width = Math.max(box.width, 200)
    const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8))
    setPlace(up ? { left, width, bottom: window.innerHeight - box.top + 6, maxHeight: Math.min(340, above) }
      : { left, width, top: box.bottom + 6, maxHeight: Math.min(340, below) })
  }

  const show = () => {
    if (disabled) return
    setQuery('')
    setActive(Math.max(0, options.findIndex(option => option.value === value)))
    measure()
    setOpen(true)
  }
  const close = (refocus = true) => {
    setOpen(false)
    if (refocus) trigger.current?.focus()
  }
  const pick = (option: SelectOption | undefined) => {
    if (!option || option.disabled) return
    if (option.value !== value) onChange(option.value)
    close()
  }

  useLayoutEffect(() => {
    if (!open) return
    if (searchable) search.current?.focus()
    else list.current?.focus()
  }, [open, searchable])

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      const target = event.target as Node
      if (!trigger.current?.contains(target) && !list.current?.parentElement?.contains(target)) close(false)
    }
    const reflow = (event: Event) => {
      if (list.current?.contains(event.target as Node)) return
      measure()
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', reflow)
    window.addEventListener('scroll', reflow, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', reflow)
      window.removeEventListener('scroll', reflow, true)
    }
  }, [open])

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const step = (from: number, by: number) => {
    if (!shown.length) return -1
    let next = from
    for (let count = 0; count < shown.length; count++) {
      next = (next + by + shown.length) % shown.length
      if (!shown[next].disabled) return next
    }
    return from
  }

  const onKey = (event: KeyboardEvent) => {
    const key = event.key
    if (key === 'ArrowDown' || key === 'ArrowUp') { event.preventDefault(); setActive(current => step(current, key === 'ArrowDown' ? 1 : -1)) }
    else if (key === 'Home' || key === 'End') {
      if (event.target === search.current) return
      event.preventDefault(); setActive(key === 'Home' ? step(-1, 1) : step(shown.length, -1))
    }
    else if (key === 'Enter' || (key === ' ' && event.target !== search.current)) { event.preventDefault(); pick(shown[active]) }
    else if (key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    else if (key === 'Tab') close(false)
    else if (!searchable && key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now()
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + key.toLowerCase(), at: now }
      const found = shown.findIndex(option => !option.disabled && option.label.toLowerCase().startsWith(typed.current.text))
      if (found >= 0) setActive(found)
    }
  }

  const onTriggerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); show() }
  }

  const activeId = active >= 0 && shown[active] ? `${id}-${active}` : undefined
  const label = selected?.label ?? placeholder ?? 'Pilih…'

  return <>
    <button type="button" ref={trigger} id={`${id}-trigger`} className={`react-select select-trigger${className ? ` ${className}` : ''}`}
      disabled={disabled} aria-label={ariaLabel ? `${ariaLabel}: ${label}` : undefined} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? `${id}-list` : undefined}
      data-placeholder={selected ? undefined : ''} onClick={() => open ? close() : show()} onKeyDown={onTriggerKey}>
      <span className="select-value">{label}</span>
      <ChevronDown size={16} aria-hidden="true" className="select-chevron" />
    </button>
    {name && <input type="hidden" name={name} value={value} />}
    {open && place && createPortal(
      <div className="select-popover" style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }} onKeyDown={onKey}>
        {searchable && <label className="select-search"><Search size={15} aria-hidden="true" />
          <input ref={search} value={query} onChange={event => { setQuery(event.currentTarget.value); setActive(0) }} placeholder="Cari pilihan…"
            aria-label={`Cari ${ariaLabel ?? 'pilihan'}`} aria-controls={`${id}-list`} aria-activedescendant={activeId} role="combobox" aria-expanded="true" aria-autocomplete="list" />
        </label>}
        <ul ref={list} id={`${id}-list`} role="listbox" tabIndex={-1} aria-label={ariaLabel} aria-activedescendant={searchable ? undefined : activeId}>
          {shown.map((option, index) => <li key={option.value} id={`${id}-${index}`} data-index={index} role="option"
            aria-selected={option.value === value} aria-disabled={option.disabled || undefined} data-active={index === active || undefined}
            onPointerMove={() => !option.disabled && setActive(index)} onClick={() => pick(option)}>
            <span>{option.label}</span>
            {option.value === value && <Check size={15} aria-hidden="true" />}
          </li>)}
          {!shown.length && <li className="select-empty" role="presentation">Tidak ada pilihan yang cocok</li>}
        </ul>
      </div>, trigger.current?.closest('dialog') ?? document.body)}
  </>
}
