export interface FilterChip<T extends string> {
  value: T;
  label: string;
  shortLabel?: string;
  locked?: boolean;
  activeClass?: string;
  inactiveClass?: string;
}

/** Pill row; the parent decides whether chips select exclusively or toggle independently. */
export default function FilterChips<T extends string>({
  label,
  heading,
  chips,
  isActive,
  onSelect,
  disabled,
}: {
  label: string;
  heading?: string;
  chips: FilterChip<T>[];
  isActive: (value: T) => boolean;
  onSelect: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="mb-4">
      {heading && <p className="mb-1.5 px-0.5 text-xs font-medium text-gray-500">{heading}</p>}
      <div className="list-filters">
        {chips.map((chip) => {
          const active = isActive(chip.value);
          return (
            <button
              key={chip.value}
              type="button"
              aria-pressed={active}
              disabled={disabled || chip.locked}
              aria-label={chip.shortLabel ? chip.label : undefined}
              title={chip.locked ? "Always on" : chip.shortLabel ? chip.label : undefined}
              onClick={() => onSelect(chip.value)}
              className={`list-filter pressable ${(active ? chip.activeClass : chip.inactiveClass) ?? ""} ${chip.locked ? "opacity-70" : ""}`}
            >
              {chip.shortLabel ?? chip.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
