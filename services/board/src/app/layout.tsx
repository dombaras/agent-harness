import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Harness console",
  description: "Local operator console for the development board, testing health and agent loop.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
