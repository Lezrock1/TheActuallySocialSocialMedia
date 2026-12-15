import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext.js";
import { apiFetch } from "../lib/api.js";

export default function CommunityRulesNotice() {
  const { user } = useAuth();
  const client = useQueryClient();
  const queryKey = ["community-rules", user?.id];
  const rules = useQuery({
    queryKey,
    queryFn: () => apiFetch<{ required: boolean; version: string }>("/auth/community-rules"),
    enabled: !!user,
  });
  const accept = useMutation({
    mutationFn: (version: string) => apiFetch("/auth/community-rules", {
      method: "POST",
      body: JSON.stringify({ version }),
    }),
    onSuccess: (_, version) => client.setQueryData(queryKey, { required: false, version }),
  });

  if (!rules.data?.required) return null;
  const { version } = rules.data;
  return (
    <div className="app-content app-community-rules">
      <aside aria-labelledby="community-rules-title" className="community-rules-card grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-3 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-4 sm:px-4 sm:py-3">
        <span className="community-rules-icon grid h-10 w-10 place-items-center rounded-xl" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
            <path d="M7 3.5h7.5L19 8v11a1.5 1.5 0 0 1-1.5 1.5h-10A2.5 2.5 0 0 1 5 18V6a2.5 2.5 0 0 1 2-2.5ZM14 3.5V8h5M8.5 12h7M8.5 15.5h5" />
          </svg>
        </span>
        <div className="min-w-0">
          <h2 id="community-rules-title" className="text-[0.9375rem] font-semibold leading-5 tracking-tight">Community rules</h2>
          <p className="community-rules-description mt-0.5 text-[0.8125rem] leading-[1.125rem]">Review and accept before sharing.</p>
        </div>
        <div className="col-start-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 sm:col-start-3 sm:row-start-1 sm:justify-end sm:gap-x-3">
          <Link to="/community" className="community-rules-link pressable inline-flex min-h-11 items-center gap-1 rounded-lg text-[0.8125rem] font-semibold">
            Read rules <span aria-hidden="true">→</span>
          </Link>
          <button type="button" className="community-rules-accept pressable inline-flex min-h-11 min-w-28 items-center justify-center gap-1.5 rounded-xl px-3 text-[0.8125rem] font-semibold"
            disabled={accept.isPending} onClick={() => accept.mutate(version)}>
            {accept.isPending && <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-current border-r-transparent motion-reduce:animate-none" />}
            {accept.isPending ? "Saving…" : "Accept rules"}
          </button>
        </div>
        {accept.isError && <p role="alert" className="col-start-2 pt-1 text-[0.8125rem] text-red-600 sm:col-span-2">Could not save your choice. Try again.</p>}
      </aside>
    </div>
  );
}
