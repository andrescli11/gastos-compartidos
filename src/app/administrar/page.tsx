import AppShell from "@/components/app-shell";
import AdminWorkspace from "@/components/admin-workspace";
export const dynamic = "force-dynamic";
export default function AdminPage() {
  return (
    <AppShell>
      <AdminWorkspace />
    </AppShell>
  );
}
