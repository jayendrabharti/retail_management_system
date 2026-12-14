"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { getReportingTagContextAction } from "@/actions/reporting-tags";
import { tagTarget, type TagTarget } from "@/lib/reporting-tags";
import { useCurrentBusiness } from "@/providers/BusinessProvider";
import { TagAssignment } from "./tag-assignment";
import { TagManagement } from "./tag-management";
import { TaggedReports } from "./tagged-reports";
import type { TagContext } from "./tag-controls";

const views = { reports: "Tagged reports", assign: "Assign tags", manage: "Manage tags" } as const;
type View = keyof typeof views;

function Analytics() {
  const [view, setView] = useState<View>("reports");
  const [initial, setInitial] = useState<{ target?: TagTarget; record?: string }>({});
  const [context, setContext] = useState<TagContext>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const target = tagTarget.safeParse(query.get("target"));
    if (query.get("view") === "assign") {
      setView("assign");
      setInitial({ target: target.success ? target.data : undefined, record: query.get("record") ?? undefined });
    }
  }, []);
  useEffect(() => {
    let active = true;
    getReportingTagContextAction().then((result) => {
      if (active) { setContext(result.data ?? undefined); setError(result.error ?? ""); }
    }).catch(() => { if (active) { setContext(undefined); setError("Reporting data could not be loaded. Refresh and try again."); } });
    return () => { active = false; };
  }, [version]);

  if (error) return <p role="alert" className="text-destructive">{error}</p>;
  if (!context) return <p role="status" className="text-muted-foreground">Loading reporting tags…</p>;
  return <>
    <nav className="flex flex-wrap gap-2" aria-label="Analytics views">
      {(Object.keys(views) as View[]).filter((item) => item !== "manage" || context.isAdmin).map((item) =>
        <Button type="button" key={item} aria-pressed={view === item} variant={view === item ? "default" : "outline"}
          onClick={() => { setInitial({}); setView(item); }}>{views[item]}</Button>)}
    </nav>
    {view === "reports" && <TaggedReports context={context} />}
    {view === "assign" && <TagAssignment key={`${initial.target ?? ""}:${initial.record ?? ""}`} context={context}
      initialTarget={initial.target} initialRecord={initial.record} />}
    {view === "manage" && context.isAdmin && <TagManagement context={context} refresh={refresh} />}
  </>;
}

export default function AnalyticsPage() {
  const { businessId } = useCurrentBusiness();
  return <main className="mx-auto grid w-full max-w-6xl gap-4"><h1 className="text-2xl font-semibold">Analytics</h1>
    {businessId ? <Analytics key={businessId} /> : <p>Select a business in the sidebar.</p>}
  </main>;
}
