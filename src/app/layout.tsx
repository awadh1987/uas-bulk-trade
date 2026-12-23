import type { Metadata, Viewport } from "next";
import { Cairo, Inter } from "next/font/google";
import "./globals.css";
import { PointerLightController } from "@/components/PointerLightController";
import { ProcessingOverlayProvider } from "@/components/processing/ProcessingOverlayProvider";
import { SlideMotionProvider } from "@/components/SlideMotion";
import { TradingAiConciergeWidget } from "@/components/TradingAiConciergeWidget";
import { buildThemeBootInlineScript } from "@/lib/themeEngine";
import { buildTenantPageMetadata } from "@/lib/seo/tenantMetadata";

const cairo = Cairo({
  subsets: ["arabic", "latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-cairo",
});

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-inter",
});

export async function generateMetadata(): Promise<Metadata> {
  return buildTenantPageMetadata({ routeKind: "root", pathname: "/" });
}

export const viewport: Viewport = {
  themeColor: "#059669",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ar"
      dir="rtl"
      suppressHydrationWarning
      className={`${cairo.variable} ${inter.variable}`}
    >
      <head>
        <script
          dangerouslySetInnerHTML={{ __html: buildThemeBootInlineScript() }}
        />
      </head>
      <body suppressHydrationWarning className="min-h-screen flex flex-col antialiased">
        <PointerLightController />
        <SlideMotionProvider className="min-h-screen flex flex-col">
          <ProcessingOverlayProvider>{children}</ProcessingOverlayProvider>
        </SlideMotionProvider>
        <TradingAiConciergeWidget />
      </body>
    </html>
  );
}
