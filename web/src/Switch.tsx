// The Aurora switch: an almost square track and knob, for a setting that is
// on or off (docs/design.md). A checkbox underneath, with the switch role, so
// the keyboard and screen readers treat it as one.

export function Switch({
  id,
  checked,
  disabled = false,
  label,
  onChange,
}: {
  /** For a label around or beside it to name it (`htmlFor`). */
  id?: string;
  checked: boolean;
  disabled?: boolean;
  /** Its name when no visible label wraps it. */
  label?: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <input
      id={id}
      type="checkbox"
      role="switch"
      aria-checked={checked}
      className="switch"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}
