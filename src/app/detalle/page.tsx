import MonthExpenses from "@/components/month-expenses";
export default async function MonthPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string | string[] }>;
}) {
  const { mes } = await searchParams;
  return (
    <MonthExpenses
      initial={
        typeof mes === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(mes)
          ? mes
          : undefined
      }
    />
  );
}
