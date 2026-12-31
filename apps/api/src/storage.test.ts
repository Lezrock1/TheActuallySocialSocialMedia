import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("@aws-sdk/client-s3", () => {
  class Command { constructor(readonly input: unknown) {} }
  return {
    S3Client: class { send = send; },
    CreateBucketCommand: Command,
    DeleteObjectCommand: Command,
    GetObjectCommand: Command,
    HeadBucketCommand: Command,
    PutObjectCommand: Command,
  };
});
vi.mock("./env.js", () => ({ env: { s3Bucket: "test" } }));
vi.mock("./db.js", () => {
  const count = () => ({ count: vi.fn().mockResolvedValue(0) });
  return {
    prisma: {
      post: count(), story: count(), snap: count(), user: count(), message: count(),
      comment: count(), momentPost: count(), musicMix: count(),
      mediaDeletion: { upsert: vi.fn(), findMany: vi.fn().mockResolvedValue([]), delete: vi.fn(), update: vi.fn() },
      mediaAsset: { deleteMany: vi.fn() },
    },
  };
});

import { prisma } from "./db.js";
import { deleteMediaIfUnreferenced } from "./storage.js";

describe("deleteMediaIfUnreferenced", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("keeps audio that a music mix still plays", async () => {
    vi.mocked(prisma.musicMix.count).mockResolvedValueOnce(1);
    await deleteMediaIfUnreferenced("mix-audio");
    expect(prisma.mediaDeletion.upsert).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("queues media without references for deletion", async () => {
    await deleteMediaIfUnreferenced("orphan");
    expect(prisma.mediaDeletion.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: "orphan" } }));
  });
});
