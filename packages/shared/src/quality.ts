import { z } from "zod";

export const QUALITY_ROUTES = [
  "friends", "news", "snaps", "chats", "people", "profile", "post", "tag",
  "settings", "auth", "notifications", "invitations", "circles", "dashboard", "other",
] as const;
export type QualityRoute = (typeof QUALITY_ROUTES)[number];

const duration = z.number().min(0).max(120_000);
const requestOutcome = z.enum(["ok", "http4xx", "http5xx", "network", "error", "retry"]);
const qualityEvent = z.discriminatedUnion("metric", [
  z.strictObject({
    route: z.enum(QUALITY_ROUTES),
    metric: z.enum(["lcp", "inp", "cls"]),
    outcome: z.literal("ok"),
    value: duration,
  }),
  z.strictObject({
    route: z.enum(QUALITY_ROUTES),
    metric: z.enum(["api", "upload", "media"]),
    outcome: requestOutcome,
    value: duration,
  }),
  z.strictObject({
    route: z.enum(QUALITY_ROUTES),
    metric: z.literal("runtime"),
    outcome: z.enum(["exception", "rejection"]),
    value: z.literal(0),
  }),
]);
export type QualityEvent = z.infer<typeof qualityEvent>;

export const qualityReleaseSchema = z.string().regex(/^(?:[a-f0-9]{7,40}|development)$/);
export const qualityBatchSchema = z.strictObject({
  release: qualityReleaseSchema,
  events: z.array(qualityEvent).min(1).max(32),
});
