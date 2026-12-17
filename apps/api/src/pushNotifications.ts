import webpush from "web-push";
import { sealPushAlert } from "./sealPush.js";
import { env } from "./env.js";
import { prisma } from "./db.js";
import { createPushPayload, type PushPayloadInput } from "./pushPayload.js";

type PushInput = Omit<PushPayloadInput, "actorUsername"> & {
  recipientId: string;
  actorId: string;
};

const DIGEST_TTL_SECONDS = 12 * 60 * 60;

function configureWebPush(): boolean {
  if (!env.webPushPublicKey || !env.webPushPrivateKey) return false;
  webpush.setVapidDetails(env.webPushSubject, env.webPushPublicKey, env.webPushPrivateKey);
  return true;
}

async function deliver(
  subscriptions: { id: string; endpoint: string; p256dh: string; auth: string; pushPublicKey: string | null }[],
  payload: string,
  ttl: number,
): Promise<boolean> {
  // A Moment may target every installation. Limit simultaneous KEM operations
  // and outbound connections without serializing the usual one-device alert.
  async function send(subscription: (typeof subscriptions)[number]) {
    try {
      const alert = await sealPushAlert(payload, subscription.pushPublicKey);
      await webpush.sendNotification({
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      }, alert, { TTL: ttl, timeout: 10_000 });
      return true;
    } catch (error) {
      const statusCode =
        typeof error === "object" && error !== null && "statusCode" in error
          ? error.statusCode
          : undefined;
      if (statusCode === 404 || statusCode === 410) {
        await prisma.webPushSubscription.deleteMany({
          where: { id: subscription.id },
        });
        return true;
      }
      return false;
    }
  }
  let next = 0;
  let delivered = true;
  async function consume() {
    while (next < subscriptions.length) {
      if (!await send(subscriptions[next++])) delivered = false;
    }
  }
  await Promise.all(Array.from({ length: Math.min(12, subscriptions.length) }, consume));
  return delivered;
}

export async function sendWebPushNotification(input: PushInput): Promise<void> {
  if (!configureWebPush()) return;

  const [actor, subscriptions] = await Promise.all([
    prisma.user.findUnique({
      where: { id: input.actorId },
      select: { username: true },
    }),
    prisma.webPushSubscription.findMany({
      where: { userId: input.recipientId },
    }),
  ]);
  if (!actor || subscriptions.length === 0) return;

  const payload = JSON.stringify(createPushPayload({
    ...input,
    actorUsername: actor.username,
  }));
  await deliver(subscriptions, payload, 60);
}

// One push to every subscribed device when the daily Moment opens; carries no user content.
export async function sendMomentPushToEveryone(): Promise<void> {
  if (!configureWebPush()) return;
  const subscriptions = await prisma.webPushSubscription.findMany();
  if (subscriptions.length === 0) return;
  const payload = JSON.stringify({
    title: "It's Moment time!",
    body: "Capture what you're up to right now. You have 3 minutes.",
    url: "/?moment=1",
    tag: "moment",
  });
  await deliver(subscriptions, payload, 180);
}

// One summary push for everything held back during quiet hours; carries no content.
export async function sendQuietHoursDigest(userId: string, count: number): Promise<void> {
  if (count <= 0 || !configureWebPush()) return;
  const subscriptions = await prisma.webPushSubscription.findMany({ where: { userId } });
  if (subscriptions.length === 0) return;

  const payload = JSON.stringify({
    title: "InTouch",
    body: count === 1
      ? "1 new notification while you were away"
      : `${count} new notifications while you were away`,
    url: "/notifications",
    tag: "quiet-hours-digest",
  });
  await deliver(subscriptions, payload, DIGEST_TTL_SECONDS);
}

export async function sendNewsEditionPush(userId: string, editionId: string, count: number): Promise<boolean> {
  if (count <= 0 || !configureWebPush()) return true;
  const subscriptions = await prisma.webPushSubscription.findMany({ where: { userId } });
  const payload = JSON.stringify({
    title: "News",
    body: count === 1 ? "Your news edition has 1 new post." : `Your news edition has ${count} new posts.`,
    url: `/news?edition=${encodeURIComponent(editionId)}`,
    tag: `news-${editionId}`,
  });
  return deliver(subscriptions, payload, DIGEST_TTL_SECONDS);
}
