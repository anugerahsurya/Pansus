export type SelectOption = { value: string; label: string; disabled?: boolean }

export function Select({ value, options, onChange, disabled, ariaLabel, placeholder, className, name }: {
  value: string; options: SelectOption[]; onChange: (value: string) => void; disabled?: boolean;
  ariaLabel?: string; placeholder?: string; className?: string; name?: string;
}) {
  return <select className={`react-select${className ? ` ${className}` : ''}`} name={name} value={value} disabled={disabled} aria-label={ariaLabel}
    onChange={event => onChange(event.currentTarget.value)}>
    {placeholder && !options.some(option => option.value === value) && <option value={value} disabled>{placeholder}</option>}
    {options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
  </select>
}
