import { currentMonth } from "./space-client";

const monthFormat = new Intl.DateTimeFormat("es-PE", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const currentYear = Number(currentMonth().slice(0, 4));
const monthOptions = Array.from({ length: currentYear - 1998 }, (_, offset) => {
  const year = currentYear + 1 - offset;
  return {
    year,
    months: Array.from({ length: 12 }, (_, index) => {
      const label = monthFormat.format(new Date(Date.UTC(year, index, 1)));
      return {
        value: `${year}-${String(index + 1).padStart(2, "0")}`,
        label: label.charAt(0).toUpperCase() + label.slice(1),
      };
    }),
  };
});
export default function MonthSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (month: string) => void;
}) {
  return (
    <select
      aria-label="Mes de gastos"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {monthOptions.map(({ year, months }) => (
        <optgroup key={year} label={String(year)}>
          {months.map((month) => (
            <option key={month.value} value={month.value}>
              {month.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
