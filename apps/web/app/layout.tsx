import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "HIP-4 Settlement Research",
  description:
    "An auditable historical analysis of Hyperliquid prediction market prices and settlement outcomes.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
