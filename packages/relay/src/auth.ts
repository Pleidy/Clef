import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Authentication, Challenge, PhoneCredential, Scope } from "./ports.js";

export const LEASE_MS = 15 * 60_000;

export function challenge(deploymentId: string): Challenge {
  return { type: "challenge", deploymentId, nonce: randomBytes(32).toString("base64url") };
}

function mac(key: string, ...fields: (string | number)[]): string {
  return createHmac("sha256", Buffer.from(key, "hex"))
    .update(JSON.stringify(["clef-relay/v1", ...fields]))
    .digest("hex");
}

function scopeFields({ deploymentId, roomId, deviceId }: Scope) {
  return [deploymentId, roomId, deviceId];
}

function phoneKey(root: string, scope: Scope, generation: number, expiresAt?: number) {
  const fields = [...scopeFields(scope), "phone", generation];
  return expiresAt === undefined
    ? mac(root, "device", ...fields)
    : mac(root, "ticket", ...fields, expiresAt);
}

// Computer only. Deliver both keys inside the paired, encrypted session.
export function issuePhoneCredential(
  root: string, scope: Scope, generation: number, now: number,
): PhoneCredential {
  const { deploymentId, roomId, deviceId } = scope;
  const expiresAt = now + LEASE_MS;
  return {
    deploymentId, roomId, deviceId, role: "phone", generation, expiresAt,
    ticket: phoneKey(root, scope, generation, expiresAt),
    deviceKey: phoneKey(root, scope, generation),
  };
}

export function computerAuth(root: string, scope: Scope, nonce: string): Authentication {
  const { deploymentId, roomId, deviceId } = scope;
  return {
    type: "auth", role: "computer", deploymentId, roomId, deviceId,
    proof: mac(root, "auth", ...scopeFields(scope), "computer", nonce),
  };
}

export function phoneAuth(credential: PhoneCredential, nonce: string, now: number): Authentication {
  const { deploymentId, roomId, deviceId, generation, expiresAt, deviceKey, ticket } = credential;
  const scope = { deploymentId, roomId, deviceId, generation, role: "phone" } as const;
  return now < expiresAt
    ? { type: "auth", ...scope, expiresAt, proof: mac(ticket, "auth", nonce) }
    : { type: "renew", ...scope, proof: mac(deviceKey, "renew", nonce) };
}

export type Principal = Scope & (
  | { role: "computer" }
  | { role: "phone"; generation: number; expiresAt: number }
);

export function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function verify(
  root: string, challenge: Challenge, msg: Record<string, unknown>, now: number,
): Principal | undefined {
  const { type, deploymentId, roomId, deviceId, role, proof, generation, expiresAt } = msg;
  if (deploymentId !== challenge.deploymentId ||
      typeof roomId !== "string" || !roomId || typeof deviceId !== "string" || !deviceId ||
      typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return;

  const scope = { deploymentId, roomId, deviceId };
  const { nonce } = challenge;
  const matches = (expected: string) => timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(proof, "hex"));
  const count = Object.keys(msg).length;
  if (role === "computer" && type === "auth" && count === 6) {
    if (matches(computerAuth(root, scope, nonce).proof)) return { ...scope, role };
    return;
  }
  if (role !== "phone" || !isGeneration(generation)) return;
  if (type === "renew" && count === 7) {
    const key = phoneKey(root, scope, generation);
    if (matches(mac(key, type, nonce))) return { ...scope, role, generation, expiresAt: now + LEASE_MS };
  }
  if (type === "auth" && count === 8 && typeof expiresAt === "number" &&
      Number.isSafeInteger(expiresAt) && expiresAt > now && expiresAt <= now + LEASE_MS) {
    const key = phoneKey(root, scope, generation, expiresAt);
    if (matches(mac(key, type, nonce))) return { ...scope, role, generation, expiresAt };
  }
}
