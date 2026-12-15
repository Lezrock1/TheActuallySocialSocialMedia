import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ModerationCase } from "@app/shared";
import { ApiError, apiFetch } from "../lib/api.js";
import { btnSecondary, card, input } from "../lib/ui.js";
import AppDialog from "../components/AppDialog.js";
import PageHeader from "../components/PageHeader.js";
import NavBar from "../components/NavBar.js";

type Decision = "dismissed" | "removed" | "warned";
const actions: Record<Decision, string> = {
  dismissed: "Close report",
  removed: "Remove content",
  warned: "Warn account",
};
const apiBase = import.meta.env.VITE_API_BASE ?? "http://localhost:4000";

export default function ModerationPage() {
  const client = useQueryClient();
  const [active, setActive] = useState<{ report: ModerationCase; decision: Decision } | null>(null);
  const [reason, setReason] = useState("");
  const [validationError, setValidationError] = useState(false);
  const [saved, setSaved] = useState(false);
  const queue = useQuery({
    queryKey: ["moderation-queue"],
    queryFn: () => apiFetch<{ reports: ModerationCase[] }>("/moderation/reports"),
    retry: false,
    staleTime: 0,
  });
  const review = useMutation({
    mutationFn: ({ id, decision, reason }: { id: string; decision: Decision; reason: string }) =>
      apiFetch(`/moderation/reports/${id}/decision`, { method: "POST", body: JSON.stringify({ decision, reason }) }),
    onSuccess: (_, submission) => {
      client.setQueryData<{ reports: ModerationCase[] }>(["moderation-queue"], (cache) =>
        cache ? { reports: cache.reports.filter((report) => report.id !== submission.id) } : cache
      );
      void client.invalidateQueries({ queryKey: ["moderation-queue"] });
      void client.invalidateQueries({ queryKey: ["my-reports"] });
      setSaved(true);
      setActive(null);
    },
  });

  function select(report: ModerationCase, decision: Decision) {
    review.reset();
    setValidationError(false);
    setSaved(false);
    setReason("");
    setActive({ report, decision });
  }

  return <main className="app-content app-page space-y-4 pb-24">
    <PageHeader title="Moderation" showSearch={false} />
    <NavBar />
    {saved && <p role="status" className="text-sm text-green-700">Decision saved.</p>}
    {queue.isPending && <p role="status" className="text-sm text-gray-500">Loading reports…</p>}
    {queue.isError && <p role="alert" className="text-sm text-red-600">
      {queue.error instanceof ApiError && queue.error.status === 404
        ? "You don’t have access to the moderation queue."
        : <>Could not load reports. <button className="underline" type="button" onClick={() => void queue.refetch()}>Try again</button></>}
    </p>}
    {queue.data?.reports.length === 0 && <p className="text-sm text-gray-500">The queue is clear.</p>}
    {queue.data?.reports.map((report) => <article key={report.id} className={`${card} space-y-3`}>
      <header className="text-sm">
        <p className="font-semibold">{report.targetType === "user" ? "Profile" : report.targetType} reported by @{report.reporter.username}</p>
        {report.subject && <p className="text-gray-500">About @{report.subject.username}</p>}
      </header>
      <p className="whitespace-pre-wrap break-words text-sm">{report.reason}</p>
      {report.content && <blockquote className="space-y-2 border-l-2 border-gray-200 pl-3 text-sm text-gray-600">
        {report.content.text && <p className="whitespace-pre-wrap break-words">{report.content.text}</p>}
        {report.content.hasImage && <img alt="Reported media" className="max-h-52 max-w-full rounded-lg object-contain"
          src={`${apiBase}/moderation/reports/${report.id}/image`} loading="lazy" />}
      </blockquote>}
      <p className="break-all text-xs text-gray-500">Case {report.id}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnSecondary} onClick={() => select(report, "dismissed")}>{actions.dismissed}</button>
        {report.content && <button type="button" className={btnSecondary} onClick={() => select(report, "warned")}>{actions.warned}</button>}
        {report.content && report.targetType !== "user" && (
          <button type="button" className={`${btnSecondary} text-red-700`} onClick={() => select(report, "removed")}>{actions.removed}</button>
        )}
      </div>
    </article>)}
    {active && <AppDialog open title={actions[active.decision]} confirmLabel="Save decision"
      description="The reporting person and anyone affected by an action can read your reason."
      danger={active.decision === "removed"} pending={review.isPending} onClose={() => setActive(null)}
      onConfirm={() => {
        if (!reason.trim()) { setValidationError(true); return; }
        if (!review.isPending) review.mutate({ id: active.report.id, decision: active.decision, reason });
      }}>
      <label className="block text-sm">Reason for decision
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} className={`${input} mt-2`} rows={4} maxLength={500} />
      </label>
      {validationError && <p role="alert" className="mt-2 text-sm text-red-600">Enter a reason for the decision.</p>}
      {review.isError && <p role="alert" className="mt-2 text-sm text-red-600">{review.error.message}</p>}
    </AppDialog>}
  </main>;
}
