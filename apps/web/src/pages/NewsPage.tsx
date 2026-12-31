import { useState } from "react";
import type { FormEvent } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { MAX_NEWS_DELIVERY_TIMES, newsScheduleSchema } from "@app/shared";
import type { NewsEdition, NewsPreview, NewsScheduleInput, NewsSource } from "@app/shared";
import { useAuth } from "../auth/AuthContext.js";
import FeedViews, { useFeedSwipe } from "../components/FeedViews.js";
import { NewsEditionSkeleton } from "../components/LoadingSkeleton.js";
import PageHeader from "../components/PageHeader.js";
import PullToRefresh from "../components/PullToRefresh.js";
import { EmptyState, ErrorState } from "../components/StateMessage.js";
import { apiFetch } from "../lib/api.js";
import { newsQuery } from "../lib/prefetch.js";
import { getTimeZone } from "../lib/theme.js";
import { btnPrimary, btnSecondary, input } from "../lib/ui.js";

function formatTime(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function NewsSourceForm({ source, userId, initiallyOpen = false }: { source: NewsSource; userId: string; initiallyOpen?: boolean }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<{ times: string[]; newsOnly: boolean; timeZone: string } | null>(null);
  const [invalid, setInvalid] = useState(false);
  const settings = draft ?? {
    times: source.minutes.map(formatTime),
    newsOnly: source.newsOnly,
    timeZone: source.minutes.length ? source.timeZone : getTimeZone(),
  };
  const save = useMutation({
    mutationFn: (schedule: NewsScheduleInput) => apiFetch<{ source: NewsSource }>(`/news/sources/${source.id}`, {
      method: "PATCH", body: JSON.stringify(schedule),
    }),
    onSuccess: ({ source: saved }) => {
      queryClient.setQueryData<{ sources: NewsSource[] }>(["news", userId, "sources"], (current) => current && ({
        sources: current.sources.map((row) => row.id === saved.id ? saved : row),
      }));
      setDraft(null);
      void queryClient.invalidateQueries({ queryKey: ["feed"] });
    },
  });
  function change(values: Partial<typeof settings>) {
    setInvalid(false);
    save.reset();
    setDraft({ ...settings, ...values });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = newsScheduleSchema.safeParse({
      minutes: settings.times.map((time) => {
        const [hour, minute] = time.split(":").map(Number);
        return hour * 60 + minute;
      }),
      newsOnly: settings.times.length > 0 && settings.newsOnly,
      timeZone: settings.timeZone,
    });
    setInvalid(!parsed.success);
    if (parsed.success) save.mutate(parsed.data);
  }

  const account = source.displayName || `@${source.handle}`;
  const timeZones = Array.from(new Set([
    settings.timeZone, getTimeZone(), "UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? []),
  ])).sort();

  return (
    <details open={initiallyOpen} className="border-t border-gray-200 first:border-t-0">
      <summary className="cursor-pointer rounded-lg py-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]">
        <span className="font-semibold text-gray-900">{account}</span>
        <span className="ml-2 text-gray-500">{source.minutes.length ? source.minutes.map(formatTime).join(", ") : "Off"}</span>
      </summary>
      <form aria-label={`News schedule for ${account}`} onSubmit={submit} className="space-y-3 pb-4 pl-4">
        <fieldset disabled={save.isPending} className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {settings.times.map((time, index) => (
              <div key={index} className="flex min-w-0 items-center gap-1">
                <input
                  type="time" required value={time} aria-label={`Delivery time ${index + 1}`}
                  className={`${input} min-h-11 w-32`}
                  onChange={(event) => change({
                    times: settings.times.map((value, position) => position === index ? event.target.value : value),
                  })}
                />
                <button type="button" className={`${btnSecondary} min-h-11 min-w-11`}
                  aria-label={`Remove delivery time ${index + 1}`}
                  onClick={() => change({ times: settings.times.filter((_, position) => position !== index) })}>
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            ))}
            {settings.times.length < MAX_NEWS_DELIVERY_TIMES && (
              <button type="button" className={`${btnSecondary} min-h-11`}
                onClick={() => change({ times: [...settings.times, settings.times.length ? "" : "08:00"] })}>
                Add time
              </button>
            )}
          </div>
          {settings.times.length > 0 && (
            <>
              <label className="flex flex-col items-start gap-1 text-sm text-gray-700">
                Time zone
                <select value={settings.timeZone} onChange={(event) => change({ timeZone: event.target.value })}
                  className={`${input} min-h-11 max-w-full`}>
                  {timeZones.map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
                </select>
              </label>
              <label className="flex min-h-11 items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={settings.newsOnly}
                  onChange={(event) => change({ newsOnly: event.target.checked })} />
                Show posts only in News
              </label>
            </>
          )}
          {draft && <button type="submit" className={`${btnPrimary} min-h-11`}>{save.isPending ? "Saving…" : "Save schedule"}</button>}
        </fieldset>
        {invalid && <p role="alert" className="text-sm text-red-600">Choose a different time for each delivery.</p>}
        {save.isError && <p role="alert" className="text-sm text-red-600">Could not save your schedule. Try again.</p>}
        {save.isSuccess && !draft && <p role="status" className="text-sm text-gray-600">Schedule saved.</p>}
        {!draft && source.nextAt && (
          <p className="text-xs text-gray-500">Next edition due {new Intl.DateTimeFormat("en-US", {
            dateStyle: "medium", timeStyle: "short", timeZone: source.timeZone,
          }).format(new Date(source.nextAt))}</p>
        )}
      </form>
    </details>
  );
}

function EditionCard({ edition }: { edition: NewsEdition }) {
  const instant = new Date(edition.scheduledAt);
  const timeZone = getTimeZone();
  const day = new Intl.DateTimeFormat("en-US", { timeZone, month: "long", day: "numeric", year: "numeric" }).format(instant);
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(instant);
  const firstBySource = new Map<string, NewsEdition["items"][number]>();
  for (const item of edition.items) {
    if (!firstBySource.has(item.source)) firstBySource.set(item.source, item);
  }
  const featuredIds = new Set([...firstBySource.values()].map(({ id }) => id));
  const firstItems = [...firstBySource.values(), ...edition.items.filter(({ id }) => !featuredIds.has(id))].slice(0, 6);
  const previewIds = new Set(firstItems.map(({ id }) => id));
  const moreItems = edition.items.filter(({ id }) => !previewIds.has(id));
  function renderItem(item: NewsEdition["items"][number]) {
    return (
      <li key={item.id}>
        <a href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Open original from ${item.source}`}
          className="news-story">
          <span className="news-source">
            <span>{item.source}</span>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 18 18 6M6 6h12v12" />
            </svg>
          </span>
          {item.excerpt && <span className="news-excerpt">{item.excerpt}</span>}
        </a>
      </li>
    );
  }
  return (
    <section className="news-edition">
      <h2 className="news-edition-date">
        <time dateTime={edition.scheduledAt}>
          <span>{day}</span><span className="news-edition-time">{time}</span>
        </time>
      </h2>
      <ul className="news-edition-items">{firstItems.map(renderItem)}</ul>
      {moreItems.length > 0 && (
        <details className="news-edition-more">
          <summary className="cursor-pointer py-2 text-sm font-medium">Show {moreItems.length} more</summary>
          <ul className="news-edition-items">{moreItems.map(renderItem)}</ul>
        </details>
      )}
    </section>
  );
}

function NewsUpdates({ userId, first, updatedAt, busy, failed, onRefresh }: {
  userId: string; first: NewsEdition; updatedAt: number; busy: boolean; failed: boolean; onRefresh: () => void;
}) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const preview = useQuery({
    queryKey: ["news", userId, "preview"],
    queryFn: ({ signal }) => apiFetch<NewsPreview>("/news/preview", { signal }),
    initialData: { latest: { id: first.id, scheduledAt: first.scheduledAt, itemCount: first.items.length } },
    initialDataUpdatedAt: updatedAt,
    staleTime: 10_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
  });
  const latest = preview.data.latest;
  const delivery = latest && `${latest.id}:${latest.itemCount}`;
  const newEdition = latest && latest.scheduledAt > first.scheduledAt;
  const updatedEdition = latest && latest.id === first.id && latest.itemCount > first.items.length;
  return (
    <div className="news-updates" aria-live="polite" aria-atomic="true">
      {(failed || ((newEdition || updatedEdition) && delivery !== dismissed)) && (
        <div className="glass-surface">
          <button type="button" className="pressable" onClick={onRefresh} disabled={busy}>
            <span aria-hidden="true">↑ </span>
            {failed ? "Retry update" : newEdition ? "New edition" : "Edition updated"}
          </button>
          {!failed && <button type="button" className="pressable" aria-label="Dismiss update"
            onClick={() => setDismissed(delivery)}>×</button>}
        </div>
      )}
    </div>
  );
}

export default function NewsPage() {
  const userId = useAuth().user!.id;
  const feedSwipe = useFeedSwipe();
  const [params, setParams] = useSearchParams();
  const [showSchedule, setShowSchedule] = useState(false);
  const editionId = params.get("edition");
  const scheduleId = params.get("schedule");
  const scheduleOpen = showSchedule || !!scheduleId;
  const sources = useQuery({
    queryKey: ["news", userId, "sources"],
    queryFn: () => apiFetch<{ sources: NewsSource[] }>("/news/sources"),
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const editions = useInfiniteQuery({
    ...newsQuery(userId),
    enabled: !editionId,
    // Only an empty inbox can be updated automatically without moving the reader.
    refetchInterval: (query) => query.state.data?.pages[0].editions.length ? false : 60_000,
    refetchOnWindowFocus: (query) => !query.state.data?.pages[0].editions.length,
    refetchOnMount: (query) => !query.state.data?.pages[0].editions.length,
    refetchOnReconnect: (query) => !query.state.data?.pages[0].editions.length,
  });
  const first = editions.data?.pages[0].editions[0];
  const showPreview = !editionId && !scheduleOpen && !!first;
  async function showLatest() {
    const result = await editions.refetch();
    if (result.isSuccess) window.scrollTo({ top: 0, behavior: "instant" });
  }
  const selected = useQuery({
    queryKey: ["news", userId, "edition", editionId],
    queryFn: () => apiFetch<{ edition: NewsEdition }>(`/news/editions/${encodeURIComponent(editionId!)}`),
    enabled: !!editionId,
  });
  const list = editions.data?.pages.flatMap((page) => page.editions) ?? [];
  const anyScheduled = sources.data?.sources.some((source) => source.minutes.length > 0);

  return (
    <main {...feedSwipe} className="app-content app-page min-w-0 overflow-x-clip min-[1152px]:overflow-x-visible">
      <PullToRefresh onRefresh={async () => {
        if (editionId) await selected.refetch();
        else await Promise.all([sources.refetch(), editions.refetch()]);
      }} />
      <PageHeader title="News" leading={<FeedViews />} tools={!editionId && (
        <button type="button" className="news-schedule-button pressable" aria-expanded={scheduleOpen}
          aria-controls="delivery-schedule" aria-label="Delivery schedule"
          onClick={() => {
            if (scheduleId) setParams({}, { replace: true });
            setShowSchedule(!scheduleOpen);
          }}>
          <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
            <circle cx="12" cy="12" r="9.5" /><path d="M12 6.5V12l3.5 2" />
          </svg>
          <span>Schedule</span>
        </button>
      )} />
      {showPreview && <NewsUpdates userId={userId} first={first} updatedAt={editions.dataUpdatedAt}
        busy={editions.isFetching} failed={editions.isRefetchError} onRefresh={showLatest} />}
      {editionId ? (
        <div className="space-y-3">
          <Link to="/news" className={`${btnSecondary} pressable inline-flex min-h-11 items-center`}>All editions</Link>
          {selected.isLoading && <NewsEditionSkeleton />}
          {selected.isError && <ErrorState onRetry={() => void selected.refetch()}>Could not open this edition.</ErrorState>}
          {selected.data && <EditionCard edition={selected.data.edition} />}
        </div>
      ) : (
        <div className="news-content">
          <section id="delivery-schedule" aria-label="Delivery schedule" className="news-schedule" hidden={!scheduleOpen}>
            {sources.isLoading && <p role="status" className="mt-2 text-sm text-gray-500">Loading sources…</p>}
            {sources.isError && <ErrorState onRetry={() => void sources.refetch()}>Could not load your sources.</ErrorState>}
            {sources.data && (
              <>
                <div>
                  {sources.data.sources.map((source) => (
                    <NewsSourceForm key={source.id} source={source} userId={userId} initiallyOpen={source.id === scheduleId} />
                  ))}
                  {!sources.data.sources.length && <p className="mb-2 text-sm text-gray-600">Follow a Bluesky account to schedule its updates.</p>}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
                  <Link to="/people?source=bluesky" className={`${btnSecondary} inline-flex min-h-11 items-center`}>Find Bluesky accounts</Link>
                  {anyScheduled && <Link to="/notifications" className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">Manage push alerts</Link>}
                </div>
              </>
            )}
          </section>
          {editions.isLoading && <NewsEditionSkeleton />}
          {editions.isError && !editions.isFetchNextPageError && !showPreview && (
            <ErrorState onRetry={() => void editions.refetch()}>Could not load News editions.</ErrorState>
          )}
          {!scheduleOpen && editions.isSuccess && !list.length && sources.isSuccess && (
            <EmptyState icon="posts"
              hint={anyScheduled ? "New posts will appear here at your next scheduled time." : "Choose the accounts you follow and when you want to read their latest posts."}
              action={sources.data.sources.length > 0
                ? <button type="button" className="empty-action pressable" onClick={() => setShowSchedule(true)}>
                  {anyScheduled ? "View schedule" : "Choose delivery times"}
                </button>
                : <Link className="empty-action pressable" to="/people?source=bluesky">Find Bluesky accounts</Link>}>
              {anyScheduled ? "Your first edition is on its way" : "News on your schedule"}
            </EmptyState>
          )}
          {!scheduleOpen && editions.isSuccess && !list.length && sources.isError && (
            <ErrorState onRetry={() => void sources.refetch()}>Could not load your sources.</ErrorState>
          )}
          {list.map((edition) => <EditionCard key={edition.id} edition={edition} />)}
          {editions.hasNextPage && (
            <button type="button" className={`${btnSecondary} min-h-11`} disabled={editions.isFetching}
              onClick={() => void editions.fetchNextPage()}>
              {editions.isFetchNextPageError ? "Retry loading older editions" : "Load older editions"}
            </button>
          )}
        </div>
      )}
    </main>
  );
}
