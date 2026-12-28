import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AI DJ Fiesta — Cabina Inteligente",
  description:
    "Reproductor de YouTube blindado y cola inteligente por energía y género para fiestas en casa.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className="dark">
      <body className="min-h-screen bg-slate-950 text-slate-50 selection:bg-emerald-500/30 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
