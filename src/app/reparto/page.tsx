import AppShell from "@/components/app-shell";
import SplitOwner from "@/components/split-owner";
export default async function SplitPage({
  searchParams,
}: {
  searchParams: Promise<{ gasto?: string | string[] }>;
}) {
  const { gasto } = await searchParams;
  return (
    <AppShell wide>
      <SplitOwner expense={typeof gasto === "string" ? gasto : ""} />
    </AppShell>
  );
}
