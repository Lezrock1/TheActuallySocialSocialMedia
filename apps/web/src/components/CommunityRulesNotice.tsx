import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext.js";
import { apiFetch } from "../lib/api.js";
import { btnSecondary } from "../lib/ui.js";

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
  return <aside aria-label="Community rules" className="mx-auto my-2 max-w-2xl rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Link to="/community" className="underline">Read the community rules before sharing content.</Link>
      <button type="button" className={btnSecondary} disabled={accept.isPending} onClick={() => accept.mutate(version)}>
        {accept.isPending ? "Saving…" : "Accept rules"}
      </button>
    </div>
    {accept.isError && <p role="alert" className="mt-2 text-sm text-red-600">Could not save your choice. Try again.</p>}
  </aside>;
}
