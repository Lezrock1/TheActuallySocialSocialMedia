import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { ReportTargetType } from "@app/shared";
import { useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../lib/api.js";
import { input } from "../lib/ui.js";
import AppDialog from "./AppDialog.js";

const labels: Record<ReportTargetType, string> = { post: "post", user: "profile", comment: "comment", story: "story" };

export default function ReportButton({ type, id, className, iconOnly = false, withIcon = false, onOpenChange }: {
  type: ReportTargetType;
  id: string;
  className?: string;
  iconOnly?: boolean;
  withIcon?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const lock = useRef(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  function showReport(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
  }

  async function submit() {
    if (lock.current) return;
    if (!reason.trim()) {
      setError("Enter a reason for the report.");
      return;
    }
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      await apiFetch("/reports", {
        method: "POST",
        body: JSON.stringify({ targetType: type, targetId: id, reason }),
      });
      void queryClient.invalidateQueries({ queryKey: ["my-reports"] });
      setSent(true);
      setReason("");
      showReport(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not send this report. Try again.");
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  return <>
    {sent ? <span role="status"><Link to="/settings/reports" className={className}>Report sent</Link></span> : (
      <button type="button" className={className} aria-label={`Report ${labels[type]}`} title={iconOnly ? `Report ${labels[type]}` : undefined} onClick={() => showReport(true)}>
        {(iconOnly || withIcon) && (
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]">
            <path d="M5 21V4m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0" />
          </svg>
        )}
        {!iconOnly && "Report"}
      </button>
    )}
    <AppDialog open={open} title={`Report ${labels[type]}`} confirmLabel="Send report" pending={pending}
      onClose={() => showReport(false)} onConfirm={() => void submit()}>
      <label className="block text-sm font-medium">
        What happened?
        <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={4} maxLength={500}
          className={`${input} mt-2`} placeholder="Reason for this report" />
      </label>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    </AppDialog>
  </>;
}
