import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { ReportSummary } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import PageHeader from "../components/PageHeader.js";
import NavBar from "../components/NavBar.js";
import { btnSecondary, card } from "../lib/ui.js";

const outcomes = {
  dismissed: "Closed",
  removed: "Content removed",
  warned: "Warning issued",
} as const;

function ReportList({ reports, empty }: { reports: ReportSummary[]; empty: string }) {
  if (reports.length === 0) return <p className="text-sm text-gray-500">{empty}</p>;
  return <ul className="divide-y divide-gray-200">
    {reports.map((report) => <li key={report.id} className="space-y-1 py-3">
      <div className="flex items-start justify-between gap-2">
        <p className="capitalize text-sm font-medium">{report.targetType === "user" ? "Profile" : report.targetType}</p>
        <p className="text-sm">{report.decision ? outcomes[report.decision] : "Awaiting review"}</p>
      </div>
      {report.decisionReason && <p className="whitespace-pre-wrap break-words text-sm text-gray-600">{report.decisionReason}</p>}
      <p className="break-all text-xs text-gray-500">Case {report.id}</p>
    </li>)}
  </ul>;
}

export default function ReportsPage() {
  const cases = useQuery({
    queryKey: ["my-reports"],
    queryFn: () => apiFetch<{ submitted: ReportSummary[]; aboutYourContent: ReportSummary[] }>("/reports/mine"),
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const access = useQuery({
    queryKey: ["moderation-access"],
    queryFn: () => apiFetch<{ allowed: boolean }>("/moderation/access"),
  });

  return <main className="app-content app-page space-y-4 pb-24">
    <PageHeader title="Reports" showSearch={false} />
    <NavBar />
    {access.data?.allowed && <Link className={`${btnSecondary} inline-flex`} to="/settings/moderation">Open moderation queue</Link>}
    {cases.isPending && <p role="status" className="text-sm text-gray-500">Loading reports…</p>}
    {cases.isError && <p role="alert" className="text-sm text-red-600">
      Could not load reports. <button className="underline" type="button" onClick={() => void cases.refetch()}>Try again</button>
    </p>}
    {cases.data && <>
      <section className={card}>
        <h2 className="mb-2 font-semibold">Your reports</h2>
        <ReportList reports={cases.data.submitted} empty="You have no reports." />
      </section>
      <section className={card}>
        <h2 className="mb-2 font-semibold">Decisions about your content or account</h2>
        <ReportList reports={cases.data.aboutYourContent} empty="You have no moderation decisions." />
        {!!cases.data.aboutYourContent.length && (
          <Link className="mt-2 inline-block text-sm underline" to="/imprint">Contact support to ask for a review</Link>
        )}
      </section>
    </>}
  </main>;
}
