import type { Metadata } from "next";
import "./globals.css";
// Every rendered document needs a fresh CSP nonce, including link entry pages.
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Gastos compartidos",
  description: "Registra gastos y repártelos con otras personas.",
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
