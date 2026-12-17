import { describe, expect, it } from "vitest";
import { callHelloSchema, callSignalSchema, computeSafetyNumber, type CallParticipant } from "@app/shared";
import { generatePostQuantumDeviceKey, makeCallKey } from "../../web/src/lib/postQuantumEncryption.js";
import { secureCallChannel, type CallIdentity } from "../../web/src/lib/callEncryption.js";
import { createSFrame } from "../../web/src/lib/sframe.js";

async function setup(userId: string): Promise<CallIdentity> {
  const [device, ephemeral] = await Promise.all([generatePostQuantumDeviceKey(userId), makeCallKey()]);
  return { device, privateKey: ephemeral.privateKey, fingerprints: [device.fingerprint],
    hello: { format: "xwing-sframe-v1", fingerprint: device.fingerprint, temporaryKey: ephemeral.temporaryKey } };
}

function member(identity: CallIdentity): CallParticipant {
  const { userId, publicKey } = identity.device;
  return { ...identity.hello, userId, publicKey, fingerprints: identity.fingerprints };
}

describe("encrypted calls", () => {
  it("only relays sealed signals and requires a fresh public key", async () => {
    const caller = await setup("caller");
    expect(callHelloSchema.safeParse(caller.hello).success).toBe(true);
    expect(callHelloSchema.safeParse({ ...caller.hello, temporaryKey: "" }).success).toBe(false);
    expect(callHelloSchema.safeParse({ ...caller.hello, format: "legacy" }).success).toBe(false);
    const route = { callId: "demo", targetUserId: "friend" };
    expect(callSignalSchema.safeParse({ ...route, kind: "candidate", signal: {} }).success).toBe(false);
    expect(callSignalSchema.safeParse({ ...route, sealed: "aGVsbG8=" }).success).toBe(false);
  });

  it("binds the media key and signaling to the call, device, direction and ephemeral public keys", async () => {
    const [alice, bob, other] = await Promise.all([setup("alice"), setup("bob"), setup("other")]);
    const verified = await computeSafetyNumber(member(alice), member(bob));
    const a = await secureCallChannel("id", alice, member(bob), verified);
    const b = await secureCallChannel("id", bob, member(alice), verified);
    const description = { type: "offer" as const, sdp: "test-media-description" };
    const sealed = await a.seal({ kind: "description", description, wrapped: a.wrapped });
    expect(callSignalSchema.safeParse({ callId: "id", targetUserId: "bob", sealed }).success).toBe(true);
    expect(sealed).not.toContain(description.sdp);
    expect(sealed).not.toContain(a.wrapped);
    const received = await b.open(sealed);
    if (received.kind !== "description") throw new Error("Missing session description");
    expect(received.description).toEqual(description);
    const base = await b.incoming(received.wrapped);
    expect(base.extractable).toBe(false);
    const tx = await createSFrame(a.outgoing, 2, "encrypt");
    const rx = await createSFrame(base, 2, "decrypt");
    const frame = crypto.getRandomValues(new Uint8Array(820));
    expect(await rx((await tx(frame.buffer))!)).toEqual(frame.buffer);

    await expect(a.open(sealed)).rejects.toThrow();
    const different = await secureCallChannel("another", bob, member(alice), verified);
    await expect(different.open(sealed)).rejects.toThrow();
    await expect(different.incoming(a.wrapped)).rejects.toThrow();
    const tampered = (sealed[0] === "A" ? "B" : "A") + sealed.slice(1);
    await expect(b.open(tampered)).rejects.toThrow();
    const wrongEphemeral = await secureCallChannel("id", { ...bob, privateKey: other.privateKey }, member(alice), verified);
    await expect(wrongEphemeral.open(sealed)).rejects.toThrow();
    const wrongDevice = await secureCallChannel("id", { ...bob, device: { ...other.device, userId: "bob" } }, member(alice), verified);
    await expect(wrongDevice.incoming(a.wrapped)).rejects.toThrow();
    await expect(secureCallChannel("id", alice, { ...member(bob), fingerprints: [...bob.fingerprints, other.device.fingerprint] }, verified))
      .rejects.toThrow(/security code/);
    await expect(secureCallChannel("id", alice, { ...member(bob), publicKey: other.device.publicKey }, verified)).rejects.toThrow();
    await expect(secureCallChannel("id", alice, { ...member(bob), temporaryKey: bob.device.publicKey }, verified)).rejects.toThrow();
  });
});
