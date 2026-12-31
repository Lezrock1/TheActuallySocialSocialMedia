import Fastify, { LogController } from "fastify";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import { env } from "./env.js";
import { checkMediaStorage, ensureBucket } from "./storage.js";
import { prisma } from "./db.js";
import { ensureBootstrapInvitation } from "./invitations.js";
import { startQuietHoursDigestJob } from "./quietHoursDigest.js";
import { createRealtimeServer } from "./realtime.js";
import { startCleanupJob } from "./cleanup.js";
import { startMomentJob } from "./moments.js";
import { momentRoutes } from "./routes/moments.js";
import { authRoutes } from "./routes/auth.js";
import { followRoutes } from "./routes/follow.js";
import { postRoutes } from "./routes/posts.js";
import { mediaRoutes } from "./routes/media.js";
import { storyRoutes } from "./routes/stories.js";
import { snapRoutes } from "./routes/snaps.js";
import { conversationRoutes } from "./routes/conversations.js";
import { aiRoutes } from "./routes/ai.js";
import { userRoutes } from "./routes/users.js";
import { invitationRoutes } from "./routes/invitations.js";
import { circleRoutes } from "./routes/circles.js";
import { accountExportRoutes } from "./routes/accountExport.js";
import { commentRoutes } from "./routes/comments.js";
import { legalRoutes } from "./routes/legal.js";
import { moderationRoutes } from "./routes/moderation.js";
import { closeFriendRoutes } from "./routes/closeFriends.js";
import { notificationRoutes } from "./routes/notifications.js";
import { encryptionRoutes } from "./routes/encryption.js";
import { pollRoutes } from "./routes/polls.js";
import { deploymentRoutes } from "./routes/deployment.js";
import { qualityRoutes } from "./routes/quality.js";
import { usageRoutes } from "./routes/usage.js";
import { musicRoutes } from "./routes/music.js";
import { externalRoutes } from "./routes/external.js";
import { newsRoutes } from "./routes/news.js";
import { feedPreferenceRoutes } from "./routes/feedPreferences.js";
import { startNewsJob } from "./news.js";
import { BusyError } from "./auth/passwords.js";
import { sendRateLimited } from "./rateLimit.js";
import { createRequestBudget } from "./requestBudget.js";
import { AUTH_COOKIE_NAME } from "./auth/middleware.js";
import { verifyAuthToken } from "./auth/token.js";

async function main(): Promise<void> {
  // Caddy is the only ingress and sets X-Forwarded-For, so the client IP is trustworthy.
  const app = Fastify({
    logger: true,
    trustProxy: true,
    logController: new LogController({ disableRequestLogging: true }),
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof BusyError) {
      return reply.code(503).header("Retry-After", "5").send({ error: "Server is busy. Please try again shortly." });
    }
    if (error && typeof error === "object" && "statusCode" in error &&
        typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) {
      const message = "message" in error && typeof error.message === "string" ? error.message : "Request failed";
      return reply.code(error.statusCode).send({ error: message });
    }
    request.log.error({ method: request.method, route: request.routeOptions.url, status: 500 }, "API request failed");
    return reply.code(500).send({ error: "Internal server error" });
  });

  await app.register(cors, {
    origin: env.corsOrigin,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
  });
  await app.register(cookie);
  await app.register(multipart);

  const requestBudget = createRequestBudget();
  app.addHook("onRequest", async (request, reply) => {
    if (request.url === "/health" || request.method === "OPTIONS") return;
    let userId: string | undefined;
    const token = request.cookies[AUTH_COOKIE_NAME];
    if (token) {
      try {
        userId = verifyAuthToken(token).userId;
      } catch {
        // An invalid token is simply treated like a visitor.
      }
    }
    const result = requestBudget.hit(request.ip, userId);
    if (!result.allowed) sendRateLimited(reply, result.retryAfterSeconds);
  });

  await ensureBucket();
  await ensureBootstrapInvitation();

  const io = createRealtimeServer(app.server);
  app.decorate("io", io);
  startCleanupJob(app.log);
  startQuietHoursDigestJob(app.log);
  startMomentJob(app.log);
  startNewsJob(app.log);

  app.get("/health", async () => ({ ok: true }));
  let readiness: Promise<boolean> | undefined;
  app.get("/ready", async (_request, reply) => {
    // Share an in-flight check so an unavailable database cannot accumulate probes.
    readiness ??= Promise.allSettled([
      prisma.$queryRaw`SELECT 1`,
      checkMediaStorage(AbortSignal.timeout(2000)),
    ]).then((results) => results.every((result) => result.status === "fulfilled"))
      .finally(() => { readiness = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 2500); });
    const ok = await Promise.race([readiness, deadline]);
    clearTimeout(timer);
    return reply.header("Cache-Control", "no-store").code(ok ? 200 : 503).send({ ok });
  });

  await app.register(authRoutes);
  await app.register(followRoutes);
  await app.register(postRoutes);
  await app.register(mediaRoutes);
  await app.register(storyRoutes);
  await app.register(snapRoutes);
  await app.register(conversationRoutes);
  await app.register(aiRoutes);
  await app.register(userRoutes);
  await app.register(invitationRoutes);
  await app.register(commentRoutes);
  await app.register(momentRoutes);
  await app.register(moderationRoutes);
  await app.register(legalRoutes);
  await app.register(closeFriendRoutes);
  await app.register(circleRoutes);
  await app.register(accountExportRoutes);
  await app.register(notificationRoutes);
  await app.register(encryptionRoutes);
  await app.register(pollRoutes);
  await app.register(deploymentRoutes);
  await app.register(usageRoutes);
  await app.register(qualityRoutes);
  await app.register(musicRoutes);
  await app.register(externalRoutes);
  await app.register(newsRoutes);
  await app.register(feedPreferenceRoutes);

  await app.listen({ port: env.port, host: "0.0.0.0" });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
