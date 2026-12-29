import AppShell from "@/components/app-shell";
import SettlementSettings from "@/components/settlement-settings";
export const dynamic = "force-dynamic";
export default function SettlementSettingsPage() {
  return (
    <AppShell>
      <SettlementSettings />
    </AppShell>
  );
}
