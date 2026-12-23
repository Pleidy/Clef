import type { AgentPage, DecisionResult, MergePreview, Command, Cursor, DecisionKey as Decision, Delivery as WireDelivery, OperationId, Receipt, ReceiptError } from "@clef/contracts";
import type { Json } from "@clef/wire";
export type { Command, Cursor, Decision, Json, OperationId, Receipt, ReceiptError };

export interface Clock {
  now(): number;
  random(): number;
  after(ms: number, callback: () => void): () => void;
}

export type Route = "lan" | "mesh" | "relay";
export interface Transport {
  routes(host: string): Route[];
  connect(host: string, route: Route, signal: AbortSignal): Promise<Connection>;
}

export interface Frame {
  kind: "snapshot" | "delta";
  cursor: Cursor;
  // Snapshot replaces the visible window. Each delta replaces changed keys.
  data: Record<string, Json>;
  caughtUp: boolean;
  more?: boolean;
}

export interface Connection {
  authenticate(): Promise<void>;
  readyToSync(): Promise<void>;
  onClose(listener: () => void): () => void;
  close(): void;
  probe(): Promise<boolean>;
  permissionsAndTodos(): Promise<{ permissions: Json; todos: Json }>;
  lookup(id: OperationId): Promise<Receipt | ReceiptError>;
  send(command: Command): Promise<Receipt | ReceiptError>;
  subscribe(request: {
    host: string; stream: string; after?: Cursor; maxSnapshotBytes: number;
  }, receive: (frame: Frame) => void): () => void;
}

export interface DraftStore {
  read(key: string): Promise<string | undefined>;
  write(key: string, text: string): Promise<void>;
}

// The local engine owns the durable inbox and operation ledger. A subscription
// yields FIFO frames from a single consumer, scoped to the requested targets.
export interface Delivery extends Pick<WireDelivery, "resultId"> {
  attemptId: string;
  sessionId?: string;
  name?: string;
  kind: "done" | "question" | "escalation" | "failure" | "progress";
  blocking?: boolean;
  summary?: string;
  checks?: string;
  ref?: string;
  decision?: Decision;
  question?: string;
  options?: string[];
  impact?: string;
  risk?: string;
}

export interface WaitFrame {
  cursor: Cursor;
  pending: number;
  delivery?: Delivery;
  expired?: boolean;
  reason?: "withdrawn";
}

export interface ViewEvent {
  cursor: Cursor;
  id: string;
  revision: number;
  kind: "state" | "result" | "file" | "check" | "error" | "user" | "reasoning" | "command" | "log";
  state?: string;
  ref?: string;
  path?: string;
  summary?: string;
  text?: string;
}

export interface EngineReply {
  workflows?: object[];
  workflow?: object;
  operationId?: string;
  executable?: string;
  run?: string;
  batch?: string;
  attempt?: string;
  turn?: string;
  session?: string;
  state?: string;
  checks?: string;
  summary?: string;
  ref?: string;
  decision?: Decision;
  decided?: DecisionResult;
  preview?: MergePreview;
  currentVersion?: string;
  latestVersion?: string;
  pending?: number;
  started?: string[];
  queue?: { message_id: string; prompt: string; truncated?: boolean }[];
  sessions?: AgentPage["sessions"];
  cursor?: Cursor;
  events?: ViewEvent[];
  snapshot?: boolean;
  item?: AgentPage["item"];
  more?: boolean;
  next?: Cursor | number;
}

export type Args = Record<string, unknown>;
export interface Engine {
  call(name: string, args: Args, signal: AbortSignal): Promise<EngineReply>;
  subscribe(args: Args, signal: AbortSignal): AsyncIterable<WaitFrame>;
  acknowledge(consumer: string, resultId: string, cursor: Cursor, signal: AbortSignal): Promise<void>;
}
