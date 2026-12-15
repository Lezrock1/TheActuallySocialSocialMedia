import { useState } from "react";
import type { FormEvent } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { MAX_NEWS_DELIVERY_TIMES, newsScheduleSchema } from "@app/shared";
import type { NewsEdition, NewsEditionPage, NewsScheduleInput, NewsSource } from "@app/shared";
import { useAuth } from "../auth/AuthContext.js";
import FeedViews, { useFeedSwipe } from "../components/FeedViews.js";
import { CardListSkeleton } from "../components/LoadingSkeleton.js";
import NavBar from "../components/NavBar.js";
import PageHeader from "../components/PageHeader.js";
import PullToRefresh from "../components/PullToRefresh.js";
import { ErrorState } from "../components/StateMessage.js";
import { apiFetch } from "../lib/api.js";
import { getTimeZone } from "../lib/theme.js";
import { btnPrimary, btnSecondary, card, input } from "../lib/ui.js";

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
          <p className="text-xs text-gray-500">Next edition due {new Intl.DateTimeFormat(undefined, {
            dateStyle: "medium", timeStyle: "short", timeZone: source.timeZone,
          }).format(new Date(source.nextAt))}</p>
        )}
      </form>
    </details>
  );
}

function EditionCard({ edition }: { edition: NewsEdition }) {
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short", timeZone: getTimeZone() });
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
      <li key={item.id} className="py-3 last:pb-0">
        <p className="text-sm font-semibold text-gray-900">{item.source}</p>
        {item.excerpt && <p className="mt-1 break-words text-sm leading-6 text-gray-700">{item.excerpt}</p>}
        <a href={item.url} target="_blank" rel="noopener noreferrer"
          className="mt-1 inline-flex min-h-10 items-center text-sm font-medium underline underline-offset-2">
          Open original<span className="sr-only"> from {item.source}</span> <span aria-hidden="true" className="ml-1">↗</span>
        </a>
      </li>
    );
  }
  return (
    <section className="news-edition">
      <h2 className="news-edition-date">
        <time dateTime={edition.scheduledAt}>{when.format(new Date(edition.scheduledAt))}</time>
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

export default function NewsPage() {
  const userId = useAuth().user!.id;
  const feedSwipe = useFeedSwipe();
  const [params] = useSearchParams();
  const editionId = params.get("edition");
  const scheduleId = params.get("schedule");
  const sources = useQuery({
    queryKey: ["news", userId, "sources"],
    queryFn: () => apiFetch<{ sources: NewsSource[] }>("/news/sources"),
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const editions = useInfiniteQuery({
    queryKey: ["news", userId, "editions"],
    queryFn: ({ pageParam }) => apiFetch<NewsEditionPage>(pageParam
      ? `/news/editions?before=${encodeURIComponent(pageParam)}` : "/news/editions"),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: !editionId,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const selected = useQuery({
    queryKey: ["news", userId, "edition", editionId],
    queryFn: () => apiFetch<{ edition: NewsEdition }>(`/news/editions/${encodeURIComponent(editionId!)}`),
    enabled: !!editionId,
  });
  const list = editions.data?.pages.flatMap((page) => page.editions) ?? [];
  const anyScheduled = sources.data?.sources.some((source) => source.minutes.length > 0);

  return (
    <main {...feedSwipe} className="app-content app-page min-w-0 overflow-x-clip">
      <PullToRefresh onRefresh={async () => {
        if (editionId) await selected.refetch();
        else await Promise.all([sources.refetch(), editions.refetch()]);
      }} />
      <PageHeader title="News" leading={<FeedViews />} />
      <NavBar />
      {editionId ? (
        <div className="space-y-3">
          <Link to="/news" className={`${btnSecondary} pressable inline-flex min-h-11 items-center`}>All editions</Link>
          {selected.isLoading && <CardListSkeleton rows={1} />}
          {selected.isError && <ErrorState onRetry={() => void selected.refetch()}>Could not open this edition.</ErrorState>}
          {selected.data && <EditionCard edition={selected.data.edition} />}
        </div>
      ) : (
        <div className="space-y-4">
          <details className="news-schedule" open={!!scheduleId || list.length === 0}>
            <summary className="pressable">
              <span>Delivery schedule</span>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="news-schedule-chevron h-4 w-4 text-gray-500"
                stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </summary>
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
          </details>
          {editions.isLoading && <CardListSkeleton rows={1} />}
          {editions.isError && <ErrorState onRetry={() => void editions.refetch()}>Could not load News editions.</ErrorState>}
          {editions.isSuccess && !list.length && anyScheduled && (
            <p className={`${card} text-sm text-gray-600`}>Your first edition will appear here when a scheduled source has new posts.</p>
          )}
          {list.map((edition) => <EditionCard key={edition.id} edition={edition} />)}
          {editions.hasNextPage && (
            <button type="button" className={`${btnSecondary} min-h-11`} disabled={editions.isFetchingNextPage}
              onClick={() => void editions.fetchNextPage()}>Load older editions</button>
          )}
        </div>
      )}
    </main>
  );
}
