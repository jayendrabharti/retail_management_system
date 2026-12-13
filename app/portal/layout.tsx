import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PortalNotice } from "./portal-form";

export const metadata: Metadata = {
  title: "Customer portal | SEED",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function PortalLayout({ children }: { children: ReactNode }) {
  return <div className="min-h-dvh bg-muted/30">
    <header className="border-b bg-background">
      <div className="mx-auto max-w-5xl px-5 py-4">
        <Link href="/portal" className="font-semibold">SEED Customer portal</Link>
      </div>
    </header>
    <main className="mx-auto grid max-w-5xl gap-6 px-5 py-8"><PortalNotice />{children}</main>
  </div>;
}

