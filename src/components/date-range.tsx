"use client";

export type DateRange = { from: string; to: string };
export const anyDate: DateRange = { from: "", to: "" };

/** Either end can be open; the same day twice is a single day. */
export function inRange(date: string, { from, to }: DateRange) {
  // Chosen backwards it is still the same range.
  if (from && to && from > to) return date >= to && date <= from;
  return (!from || date >= from) && (!to || date <= to);
}

export function DateRangeFields({
  value,
  min,
  max,
  onChange,
}: {
  value: DateRange;
  min?: string;
  max?: string;
  onChange: (value: DateRange) => void;
}) {
  return (["from", "to"] as const).map((end) => (
    <label key={end}>
      {end === "from" ? "Desde" : "Hasta"}
      <input
        type="date"
        min={min}
        max={max}
        value={value[end]}
        onChange={(event) => onChange({ ...value, [end]: event.target.value })}
      />
    </label>
  ));
}
