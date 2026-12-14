export interface Clock {
  now(): number;
  after(ms: number, callback: () => void): () => void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  after(ms, callback) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

export interface Challenge {
  type: "challenge";
  deploymentId: string;
  nonce: string;
}

export interface Scope {
  deploymentId: string;
  roomId: string;
  deviceId: string;
}

export interface PhoneCredential extends Scope {
  role: "phone";
  generation: number;
  expiresAt: number;
  ticket: string;
  deviceKey: string;
}

export type Authentication = Scope & { proof: string } & (
  | { type: "auth"; role: "computer" }
  | { type: "auth"; role: "phone"; generation: number; expiresAt: number }
  | { type: "renew"; role: "phone"; generation: number }
);

export interface Frame {
  type: "frame";
  lane: "control" | "bulk";
  sessionId: string;
  ciphertext: string;
}

export interface Revoke {
  type: "revoke";
  generation: number;
}

export type RelayReply =
  | Challenge
  | { type: "ready"; role: "computer"; revokedThrough: number }
  | { type: "ready"; role: "phone"; expiresAt: number; sessionId: string }
  | { type: "revoked"; revokedThrough: number }
  | { type: "peer"; online: false }
  | { type: "peer"; online: true; sessionId: string }
  | Frame;

export interface RelayLimits {
  sourceAttempts?: number;
  handshakes?: number;
  roomConnections?: number;
  roomBytes?: number;
  remoteRoomBytes?: number;
}

export type RelayLog = (entry:
  | { event: "listening" | "stopped" | "failed" | "limited" | "rejected" | "revoked" }
  | { event: "connected" | "disconnected"; role: "computer" | "phone" }
) => void;
