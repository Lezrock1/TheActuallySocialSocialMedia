import { createHash, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../env.js";

export interface AuthTokenPayload {
  userId: string;
  authVersion?: number;
}

export function signAuthToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, env.jwtSecret, { expiresIn: "30d", jwtid: randomUUID() });
}

export function verifyAuthToken(token: string): AuthTokenPayload & { exp: number } {
  const payload = jwt.verify(token, env.jwtSecret);
  if (typeof payload === "string" || typeof payload.userId !== "string" || typeof payload.exp !== "number") {
    throw new Error("Invalid session");
  }
  return payload as AuthTokenPayload & { exp: number };
}

// Address all tabs using this login without storing the session cookie as a room name.
export function sessionRoom(token: string): string {
  return `session:${createHash("sha256").update(token).digest("hex")}`;
}

// Separate signing key so a download token can never double as a session token.
const exportSecret = `${env.jwtSecret}:account-export`;

export function signExportToken(userId: string): string {
  return jwt.sign({ userId, purpose: "export", jti: randomUUID() }, exportSecret, { expiresIn: "60s" });
}

export function verifyExportToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, exportSecret) as { userId?: string; purpose?: string };
    return payload.purpose === "export" && payload.userId ? payload.userId : null;
  } catch {
    return null;
  }
}
