import type { Metadata } from "next";
import SplitGuest from "@/components/split-guest";
export const metadata: Metadata = {
  title: "Te invitaron a un gasto",
  robots: { index: false, follow: false },
};
export default function JoinExpense() {
  return <SplitGuest />;
}
