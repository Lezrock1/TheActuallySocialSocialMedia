import type { FastifyInstance } from "fastify";
import { createStoryReactionSchema, createStorySchema, updateStoryMeetupSchema } from "@app/shared";
import type { PostVisibility, Story, StoryGroup } from "@app/shared";
import { prisma } from "../db.js";
import { requireAuth } from "../auth/middleware.js";
import { publicUserSelect, toPublicUser } from "../serializers.js";
import { deleteMediaIfUnreferenced } from "../storage.js";
import { ownsMedia } from "../mediaAccess.js";
import {
  circleMemberClause,
  getBlockedUserIds,
  getVisibilityGrants,
  isBlocked,
  visibleContentClauses,
} from "../visibility.js";
import { createUserNotification } from "../notifications.js";
import { emitToUsers } from "../realtime.js";

const STORY_LIFETIME_MS = 24 * 60 * 60 * 1000;
const MAX_MEETUP_LEAD_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_LISTED_ATTENDEES = 20;
const MAX_LISTED_VIEWERS = 200;

const storyInclude = {
  author: { select: publicUserSelect },
  reactions: { select: { userId: true, emoji: true } },
  circle: { select: { id: true, name: true } },
  meetup: {
    include: {
      responses: { select: { userId: true, user: { select: publicUserSelect } }, orderBy: { createdAt: "asc" as const } },
    },
  },
} as const;

type StoryRow = Awaited<ReturnType<typeof loadStory>>;

async function loadStory(id: string) {
  return prisma.story.findUnique({ where: { id }, include: storyInclude });
}

function toStoryDto(story: NonNullable<StoryRow>, viewerId: string): Story {
  return {
    id: story.id,
    imageKey: story.imageKey,
    audioKey: story.audioKey,
    audioDurationMs: story.audioDurationMs,
    videoKey: story.videoKey,
    text: story.text,
    createdAt: story.createdAt.toISOString(),
    expiresAt: story.expiresAt.toISOString(),
    visibility: story.visibility as PostVisibility,
    circle: story.circle ? { id: story.circle.id, name: story.circle.name } : null,
    meetup: story.meetup
      ? {
          id: story.meetup.id,
          title: story.meetup.title,
          startsAt: story.meetup.startsAt.toISOString(),
          place: story.meetup.place,
          attendeeCount: story.meetup.responses.length,
          attendees: story.meetup.responses
            .slice(0, MAX_LISTED_ATTENDEES)
            .map((response) => toPublicUser(response.user)),
          isGoing: story.meetup.responses.some((response) => response.userId === viewerId),
          isCancelled: story.meetup.cancelledAt !== null,
        }
      : null,
    reactionCounts: Array.from(
      story.reactions.reduce((counts, reaction) => {
        counts.set(reaction.emoji, (counts.get(reaction.emoji) ?? 0) + 1);
        return counts;
      }, new Map<string, number>()),
      ([emoji, count]) => ({ emoji, count })
    ),
    myReaction: story.reactions.find((reaction) => reaction.userId === viewerId)?.emoji ?? null,
  };
}

// Reacting or RSVPing needs the same access as watching the story.
async function canInteractWithStory(
  viewerId: string,
  story: { authorId: string; visibility: string; circleId: string | null; expiresAt: Date }
): Promise<boolean> {
  if (story.expiresAt <= new Date()) return false;
  if (story.authorId === viewerId) return true;
  if (await isBlocked(viewerId, story.authorId)) return false;
  if (story.visibility === "circle") {
    return !!story.circleId && !!(await prisma.circleMember.findUnique({
      where: { circleId_userId: { circleId: story.circleId, userId: viewerId } },
      select: { id: true },
    }));
  }
  const followsAuthor = await prisma.follow.findUnique({
    where: { followerId_followeeId: { followerId: viewerId, followeeId: story.authorId } },
    select: { id: true },
  });
  if (!followsAuthor) return false;
  if (story.visibility === "close_friends") {
    return !!(await prisma.closeFriend.findUnique({
      where: { ownerId_friendId: { ownerId: story.authorId, friendId: viewerId } },
      select: { id: true },
    }));
  }
  return true;
}

export async function storyRoutes(app: FastifyInstance): Promise<void> {
  async function notifyStoryAudience(story: { authorId: string; visibility: string; circleId: string | null }) {
    const [followers, blocked] = await Promise.all([
      prisma.follow.findMany({ where: { followeeId: story.authorId }, select: { followerId: true } }),
      getBlockedUserIds(story.authorId),
    ]);
    let audience = followers.map((follow) => follow.followerId);
    if (story.visibility === "circle") {
      audience = story.circleId ? (await prisma.circleMember.findMany({ where: { circleId: story.circleId }, select: { userId: true } })).map((member) => member.userId) : [];
    } else if (story.visibility === "close_friends") {
      const closeFriends = await prisma.closeFriend.findMany({ where: { ownerId: story.authorId }, select: { friendId: true } });
      const allowed = new Set(closeFriends.map((friend) => friend.friendId));
      audience = audience.filter((id) => allowed.has(id));
    }
    emitToUsers(app.io, [story.authorId, ...audience.filter((id) => !blocked.includes(id))], "stories:changed", {});
  }
  app.post<{ Params: { id: string } }>("/stories/:id/view", { preHandler: requireAuth }, async (request, reply) => {
    const story = await prisma.story.findUnique({ where: { id: request.params.id } });
    if (!story || !(await canInteractWithStory(request.userId!, story))) return reply.code(404).send({ error: "Story unavailable" });
    await prisma.storyView.upsert({
      where: { storyId_userId: { storyId: story.id, userId: request.userId! } },
      create: { storyId: story.id, userId: request.userId! }, update: {},
    });
    emitToUsers(app.io, [request.userId!, story.authorId], "stories:changed", {});
    return reply.code(204).send();
  });
  // Only the author sees who watched; blocked users and the author's own views are left out.
  app.get<{ Params: { id: string } }>("/stories/:id/viewers", { preHandler: requireAuth }, async (request, reply) => {
    const story = await prisma.story.findUnique({ where: { id: request.params.id }, select: { authorId: true } });
    if (!story || story.authorId !== request.userId) return reply.code(404).send({ error: "Story unavailable" });
    const blocked = await getBlockedUserIds(request.userId!);
    const where = { storyId: request.params.id, userId: { notIn: [request.userId!, ...blocked] } };
    const [views, count] = await Promise.all([
      prisma.storyView.findMany({ where, include: { user: true }, orderBy: [{ viewedAt: "desc" }], take: MAX_LISTED_VIEWERS }),
      prisma.storyView.count({ where }),
    ]);
    return reply.send({
      count,
      viewers: views.map((view) => ({ user: toPublicUser(view.user), viewedAt: view.viewedAt.toISOString() })),
    });
  });
  app.post("/stories", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = createStorySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const input = parsed.data;
    const authorId = request.userId!;
    const requestKey = input.clientRequestId
      ? { authorId_clientRequestId: { authorId, clientRequestId: input.clientRequestId } }
      : null;
    const findPrevious = () => requestKey && prisma.story.findUnique({ where: requestKey, include: storyInclude });
    const previous = await findPrevious();
    if (previous) return reply.send({ story: toStoryDto(previous, authorId) });
    if (!(await ownsMedia(request.userId!, input.imageKey))) {
      return reply.code(403).send({ error: "You can only attach your own uploads" });
    }
    if (input.audioKey && !(await ownsMedia(request.userId!, input.audioKey))) {
      return reply.code(403).send({ error: "You can only attach your own uploads" });
    }
    if (input.videoKey && !(await ownsMedia(request.userId!, input.videoKey))) {
      return reply.code(403).send({ error: "You can only attach your own uploads" });
    }
    const visibility = input.visibility ?? "public";
    if (visibility === "circle") {
      const circle = await prisma.circle.findFirst({
        where: { id: input.circleId, ownerId: request.userId! },
        select: { id: true },
      });
      if (!circle) return reply.code(400).send({ error: "Choose one of your circles" });
    }
    let meetupStart: Date | null = null;
    if (input.meetup) {
      meetupStart = new Date(input.meetup.startsAt);
      const lead = meetupStart.getTime() - Date.now();
      if (lead < 0 || lead > MAX_MEETUP_LEAD_MS) {
        return reply.code(400).send({ error: "Pick a meetup time in the future (within a year)" });
      }
    }

    const result = await prisma.story.create({
      data: {
        authorId,
        clientRequestId: input.clientRequestId,
        imageKey: input.imageKey,
        audioKey: input.audioKey,
        audioDurationMs: input.audioKey ? input.audioDurationMs : null,
        videoKey: input.videoKey,
        text: input.text,
        visibility,
        circleId: visibility === "circle" ? input.circleId : null,
        expiresAt: new Date(Date.now() + STORY_LIFETIME_MS),
        ...(input.meetup && meetupStart
          ? {
              meetup: {
                create: {
                  authorId: request.userId!,
                  title: input.meetup.title || null,
                  startsAt: meetupStart,
                  place: input.meetup.place,
                },
              },
            }
          : {}),
      },
      include: storyInclude,
    }).then((story) => ({ story, created: true })).catch(async (error: unknown) => {
      if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
      const story = await findPrevious();
      if (!story) throw error;
      return { story, created: false };
    });
    if (result.created) await notifyStoryAudience(result.story);
    return reply.code(result.created ? 201 : 200).send({ story: toStoryDto(result.story, authorId) });
  });

  // Active stories from the user and accounts they follow, grouped by author.
  app.get("/stories", { preHandler: requireAuth }, async (request, reply) => {
    const viewerId = request.userId!;
    const [following, blockedIds, grants] = await Promise.all([
      prisma.follow.findMany({
        where: { followerId: viewerId },
        select: { followeeId: true },
      }),
      getBlockedUserIds(viewerId),
      getVisibilityGrants(viewerId),
    ]);
    const authorIds = [viewerId, ...following.map((f) => f.followeeId)].filter(
      (id) => !blockedIds.includes(id)
    );

    const stories = await prisma.story.findMany({
      where: {
        expiresAt: { gt: new Date() },
        OR: [
          { authorId: { in: authorIds }, OR: visibleContentClauses(viewerId, grants) },
          circleMemberClause(grants, blockedIds),
        ],
      },
      include: storyInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });

    if (!stories.length) return reply.send({ groups: [] });
    const ownStoryIds = stories.filter((story) => story.authorId === viewerId).map((story) => story.id);
    const [views, counts] = await Promise.all([
      prisma.storyView.findMany({
        where: { userId: viewerId, storyId: { in: stories.map((story) => story.id) } },
        select: { storyId: true, viewedAt: true },
      }),
      ownStoryIds.length === 0 ? [] : prisma.storyView.groupBy({
        by: ["storyId"],
        where: { storyId: { in: ownStoryIds }, userId: { notIn: [viewerId, ...blockedIds] } },
        _count: { _all: true },
      }),
    ]);
    const viewedAt = new Map(views.map((view) => [view.storyId, view.viewedAt.toISOString()]));
    const viewCounts = new Map(counts.map((row) => [row.storyId, row._count._all]));
    const groups = new Map<string, StoryGroup>();
    for (const story of stories) {
      const storyDto = {
        ...toStoryDto(story, viewerId),
        viewedAt: viewedAt.get(story.id) ?? null,
        ...(story.authorId === viewerId ? { viewCount: viewCounts.get(story.id) ?? 0 } : {}),
      };
      const existing = groups.get(story.authorId);
      if (existing) {
        existing.stories.push(storyDto);
      } else {
        groups.set(story.authorId, {
          author: toPublicUser(story.author),
          stories: [storyDto],
        });
      }
    }

    const orderedGroups = Array.from(groups.values()).sort((a, b) => {
      const latestA = a.stories[a.stories.length - 1]?.createdAt ?? "";
      const latestB = b.stories[b.stories.length - 1]?.createdAt ?? "";
      return latestB.localeCompare(latestA) || a.author.username.localeCompare(b.author.username);
    });
    return reply.send({ groups: orderedGroups });
  });

  app.post<{ Params: { id: string } }>(
    "/stories/:id/reactions",
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = createStoryReactionSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }
      const story = await prisma.story.findUnique({
        where: { id: request.params.id },
        select: { id: true, authorId: true, visibility: true, circleId: true, expiresAt: true },
      });
      if (!story || !(await canInteractWithStory(request.userId!, story))) {
        return reply.code(404).send({ error: "Story not found" });
      }

      const existing = await prisma.storyReaction.findUnique({
        where: {
          storyId_userId: { storyId: story.id, userId: request.userId! },
        },
      });
      let shouldNotifyAuthor = false;
      if (existing?.emoji === parsed.data.emoji) {
        await prisma.storyReaction.delete({ where: { id: existing.id } });
      } else {
        await prisma.storyReaction.upsert({
          where: {
            storyId_userId: { storyId: story.id, userId: request.userId! },
          },
          create: { storyId: story.id, userId: request.userId!, emoji: parsed.data.emoji },
          update: { emoji: parsed.data.emoji },
        });
        shouldNotifyAuthor = true;
      }
      if (shouldNotifyAuthor) {
        await createUserNotification({
          recipientId: story.authorId,
          actorId: request.userId!,
          type: "story_reaction",
          storyId: story.id,
          reactionEmoji: parsed.data.emoji,
          dedupeKey: `story-reaction:${story.id}:${request.userId}`,
        }).catch((error) => request.log.error(error, "Story reaction notification creation failed"));
      }

      const reactions = await prisma.storyReaction.findMany({
        where: { storyId: story.id },
        select: { userId: true, emoji: true },
      });
      const reactionCounts = new Map<string, number>();
      for (const reaction of reactions) {
        reactionCounts.set(reaction.emoji, (reactionCounts.get(reaction.emoji) ?? 0) + 1);
      }
      return reply.send({
        reactionCounts: Array.from(reactionCounts, ([emoji, count]) => ({ emoji, count })),
        myReaction: reactions.find((reaction) => reaction.userId === request.userId)?.emoji ?? null,
      });
    }
  );

  // Toggles "I'm in" for a story meetup.
  app.post<{ Params: { id: string } }>(
    "/meetups/:id/going",
    { preHandler: requireAuth },
    async (request, reply) => {
      const meetup = await prisma.meetup.findUnique({
        where: { id: request.params.id },
        include: { story: { select: { id: true, authorId: true, visibility: true, circleId: true, expiresAt: true } } },
      });
      if (!meetup || !(await canInteractWithStory(request.userId!, meetup.story))) {
        return reply.code(404).send({ error: "Meetup not found" });
      }
      if (meetup.cancelledAt) return reply.code(409).send({ error: "This meetup was cancelled" });

      const existing = await prisma.meetupResponse.findUnique({
        where: { meetupId_userId: { meetupId: meetup.id, userId: request.userId! } },
      });
      if (existing) {
        await prisma.meetupResponse.delete({ where: { id: existing.id } });
      } else {
        await prisma.meetupResponse.create({
          data: { meetupId: meetup.id, userId: request.userId! },
        });
        await createUserNotification({
          recipientId: meetup.authorId,
          actorId: request.userId!,
          type: "meetup_response",
          dedupeKey: `meetup-response:${meetup.id}:${request.userId}`,
        }).catch((error) => request.log.error(error, "Meetup response notification failed"));
      }

      const story = await loadStory(meetup.story.id);
      return reply.send({ meetup: story ? toStoryDto(story, request.userId!).meetup : null });
    }
  );

  app.patch<{ Params: { id: string } }>(
    "/meetups/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = updateStoryMeetupSchema.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const meetup = await prisma.meetup.findUnique({
        where: { id: request.params.id },
        include: { story: { select: { authorId: true, expiresAt: true } }, responses: { select: { userId: true } } },
      });
      if (!meetup || meetup.authorId !== request.userId || meetup.story.expiresAt <= new Date()) {
        return reply.code(404).send({ error: "Meetup not found" });
      }
      if (meetup.cancelledAt) return reply.code(409).send({ error: "This meetup was cancelled" });
      const startsAt = new Date(parsed.data.startsAt);
      const lead = startsAt.getTime() - Date.now();
      if (lead < 0 || lead > MAX_MEETUP_LEAD_MS) {
        return reply.code(400).send({ error: "Pick a meetup time in the future (within a year)" });
      }
      const updated = await prisma.meetup.update({
        where: { id: meetup.id },
        data: { title: parsed.data.title || null, startsAt, place: parsed.data.place },
        include: storyInclude.meetup.include,
      });
      await Promise.all(meetup.responses.map(({ userId }) => createUserNotification({
        recipientId: userId,
        actorId: request.userId!,
        type: "meetup_update",
        dedupeKey: `meetup-update:${meetup.id}:${updated.updatedAt.toISOString()}:${userId}`,
      }).catch((error) => request.log.error(error, "Meetup update notification failed"))));
      const story = await loadStory(meetup.storyId);
      return reply.send({ meetup: story ? toStoryDto(story, request.userId!).meetup : null });
    }
  );

  app.post<{ Params: { id: string } }>(
    "/meetups/:id/cancel",
    { preHandler: requireAuth },
    async (request, reply) => {
      const meetup = await prisma.meetup.findUnique({
        where: { id: request.params.id },
        include: { story: { select: { authorId: true, expiresAt: true } }, responses: { select: { userId: true } } },
      });
      if (!meetup || meetup.authorId !== request.userId || meetup.story.expiresAt <= new Date()) {
        return reply.code(404).send({ error: "Meetup not found" });
      }
      if (meetup.cancelledAt) return reply.code(204).send();
      const cancelledAt = new Date();
      await prisma.meetup.update({ where: { id: meetup.id }, data: { cancelledAt } });
      await Promise.all(meetup.responses.map(({ userId }) => createUserNotification({
        recipientId: userId,
        actorId: request.userId!,
        type: "meetup_cancelled",
        dedupeKey: `meetup-cancelled:${meetup.id}:${cancelledAt.toISOString()}:${userId}`,
      }).catch((error) => request.log.error(error, "Meetup cancellation notification failed"))));
      return reply.code(204).send();
    }
  );

  app.delete<{ Params: { id: string } }>(
    "/stories/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const story = await prisma.story.findUnique({
        where: { id: request.params.id },
      });
      if (!story || story.authorId !== request.userId) {
        return reply.code(404).send({ error: "Story not found" });
      }
      await prisma.story.delete({ where: { id: story.id } });
      await notifyStoryAudience(story);
      await deleteMediaIfUnreferenced(story.imageKey);
      if (story.audioKey) await deleteMediaIfUnreferenced(story.audioKey);
      if (story.videoKey) await deleteMediaIfUnreferenced(story.videoKey);
      return reply.code(204).send();
    }
  );
}
