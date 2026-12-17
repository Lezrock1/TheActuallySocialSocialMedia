import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { FeedPreferences } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import AppDialog from "./AppDialog.js";

export default function ResetSuggestions({ userId, disabled, onReset, short }: {
  userId: string;
  disabled?: boolean;
  onReset?: () => void;
  short?: boolean;
}) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const reset = useMutation({
    scope: { id: "feedback-" + userId },
    mutationFn: () => apiFetch("/feed/suggestions/feedback", { method: "DELETE" }),
    onSuccess: async () => {
      const key = ["feed-preferences", userId];
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<FeedPreferences>(key, previous => previous && ({
        ...previous, suggestionRevision: previous.suggestionRevision + 1, suggestionFeedback: [],
      }));
      void client.invalidateQueries({ queryKey: key });
      void client.resetQueries({ queryKey: ["feed", "discovery", userId] });
      onReset?.();
      setOpen(false);
    },
  });
  return <>
    <button type="button" className="feed-card-action pressable" disabled={disabled || reset.isPending}
      aria-label="Reset suggestions" onClick={() => { reset.reset(); setOpen(true); }}>
      {short ? "Reset" : "Reset suggestions"}
    </button>
    <AppDialog open={open} title="Reset suggestions?" description={reset.isError
      ? "Could not reset suggestions. Try again."
      : "This deletes your training and all More and Less choices. Your sources and daily time stay the same."}
      confirmLabel="Reset" danger pending={reset.isPending}
      onClose={() => setOpen(false)} onConfirm={() => reset.mutate()} />
  </>;
}
