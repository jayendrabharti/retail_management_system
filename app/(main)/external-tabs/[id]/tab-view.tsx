"use client";

import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentBusiness } from "@/providers/BusinessProvider";

export default function ExternalTabView({ id, businessId, label, mode }: {
  id: string; businessId: string; label: string; mode: "LINK" | "EMBED";
}) {
  const current = useCurrentBusiness();
  if (current.businessId !== businessId) {
    return <p className="p-4 text-sm text-muted-foreground">This tab is unavailable in the selected business.</p>;
  }
  const path = "/external-tabs/" + id;
  return <section className="mx-auto grid w-full min-w-0 max-w-6xl gap-3 p-1 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="min-w-0 break-words text-xl font-semibold sm:text-2xl">{label}</h1>
      <Button asChild variant="outline" className="max-w-full">
        <a href={path + "/open"} rel="noopener noreferrer" referrerPolicy="no-referrer" target="_blank">
          <ExternalLink aria-hidden="true" /> Open externally
        </a>
      </Button>
    </div>
    {mode === "EMBED" ? <>
      <p className="text-sm text-muted-foreground">If the page is blank, shows an error, or needs you to sign in, choose Open externally.</p>
      <iframe src={path + "/frame"} title={label} referrerPolicy="no-referrer" className="h-[65dvh] min-h-60 w-full rounded-md border bg-white" />
    </> : <p className="text-sm text-muted-foreground">Use Open externally to open this link in a new browser tab.</p>}
  </section>;
}
