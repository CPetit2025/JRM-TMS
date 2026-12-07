import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { webBuildId, webVersion } from "@/lib/app-version";

// Inter se descarga al compilar y se sirve desde el propio servidor: no hace falta internet al usarla
const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

export const metadata: Metadata = {
  title: "Torre de Control - JRM | TMS",
  description: "Plataforma Integral de Gestión de Despacho y Transporte",
};

import { Toaster } from 'sonner'

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" data-build-id={webBuildId} data-app-version={webVersion}>
      <body className={`${inter.className} antialiased min-h-dvh bg-[#F5F4F2]`}>
        {children}
        <Toaster richColors position="top-right" />
      </body>
    </html>
  );
}
