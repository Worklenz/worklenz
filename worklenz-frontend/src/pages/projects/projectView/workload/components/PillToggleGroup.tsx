// One switch for the whole workload tab. The look comes from `.wl-segmented` in styles/views.css.
export interface PillOption<T extends string> {
  label: string;
  value: T;
}

interface PillToggleGroupProps<T extends string> {
  value: T;
  options: PillOption<T>[];
  onChange: (value: T) => void;
}

function PillToggleGroup<T extends string>({ value, options, onChange }: PillToggleGroupProps<T>) {
  return (
    <div className="wl-segmented" role="group">
      {options.map(opt => (
        <button
          key={opt.value}
          type="button"
          className={value === opt.value ? 'is-active' : undefined}
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export default PillToggleGroup;
