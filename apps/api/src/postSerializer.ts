import type { CircleRef, FeedPost, MediaType, PostVisibility } from "@app/shared";
import { publicUserSelect, toPublicUser } from "./serializers.js";

export const postWithCountsInclude = {
  author: { select: publicUserSelect },
  poll: { select: { id: true } },
  circle: { select: { id: true, name: true } },
  _count: { select: { replies: true, comments: true } },
} as const;

export function toFeedPost(post: {
  id: string;
  author: Parameters<typeof toPublicUser>[0];
  text: string | null;
  imageKey: string | null;
  mediaType: string;
  createdAt: Date;
  visibility: string;
  circle: CircleRef | null;
  parentPostId: string | null;
  poll: { id: string } | null;
  factCheckCount: number;
  _count: { replies: number; comments: number };
}): FeedPost {
  return {
    id: post.id,
    author: toPublicUser(post.author),
    text: post.text,
    imageKey: post.imageKey,
    mediaType: post.mediaType as MediaType,
    createdAt: post.createdAt.toISOString(),
    visibility: post.visibility as PostVisibility,
    circle: post.circle ? { id: post.circle.id, name: post.circle.name } : null,
    parentPostId: post.parentPostId,
    pollId: post.poll?.id ?? null,
    replyCount: post._count.replies,
    commentCount: post._count.comments,
    factCheckCount: post.factCheckCount,
  };
}
