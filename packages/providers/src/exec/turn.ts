import type { ProviderEvent, Turn } from "../events.ts";

export type ImageInput = { type: "image"; mimeType: string; data: string };
export type Send = (frame: object) => Promise<void>;
export type Tokens = Omit<Extract<ProviderEvent, { type: "usage" }>, keyof Turn | "type" | "scope">;
export function tokens(input: number, output: number, cacheRead = 0, cacheWrite = 0,
                       reasoning = 0, total = input + output): Tokens {
  return { input, output, cacheRead, cacheWrite, reasoning, total };
}

export function addUsage(previous: Tokens | undefined, next: Tokens) {
  if (!previous) return next;
  return tokens(previous.input + next.input, previous.output + next.output, previous.cacheRead + next.cacheRead,
    previous.cacheWrite + next.cacheWrite, previous.reasoning + next.reasoning, previous.total + next.total);
}

export function failure(turn: Turn, message: string): ProviderEvent[] {
  return [{ ...turn, type: "error", message, retryable: false }, { ...turn, type: "turn.completed", status: "failed" }];
}

export interface SessionOptions {
  attemptId: string;
  routeId: string;
  fork?: boolean;
}

export function checkImages(supported: boolean, images: readonly ImageInput[]) {
  if (images.length && !supported) throw new Error("当前执行端或模型未声明图片输入能力");
}
