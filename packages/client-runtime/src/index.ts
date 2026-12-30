import type { Clock, Connection, DraftStore, Json, Route, Transport } from "./ports.ts";
import { Outbox } from "./outbox.ts";
import { Streams } from "./streams.ts";

export type * from "./ports.ts";
export type { Window } from "./streams.ts";
export type { LocalReceipt } from "./outbox.ts";

// The phone generates a new random ID for each pairing. This label is for
// display only, never for authorizing a device or looking up its credentials.
export function pairingLabel(deviceId: string) {
  return deviceId.replace(/[^a-z0-9]/gi, "").slice(0, 6).toUpperCase();
}

// A preference is meaningful only for the exact model and service being displayed.
export function chooseEffort(levels: readonly string[], ...preferences: (string | undefined)[]) {
  for (const value of preferences) if (value && levels.includes(value)) return value;
  return levels.find(value => value.toLowerCase() === "medium") ?? levels[Math.floor((levels.length - 1) / 2)];
}

export const systemClock: Clock = {
  now: () => Date.now(),
  random: () => Math.random(),
  after(ms, callback) {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
};

const priority: Route[] = ["lan", "mesh", "relay"];
const stableMs = 30_000;

type Link = Pick<Connection, "close" | "probe" | "onClose">;
interface Candidate<C> {
  route: Route;
  controller: AbortController;
  link?: C;
}

export class ConnectionCoordinator<C extends Link> {
  private clock: Clock;
  private routes: () => Route[];
  private prepare: (route: Route, signal: AbortSignal) => Promise<C>;
  private sync: (link: C, route: Route, current: () => boolean) => Promise<void>;
  private offline: (failures?: ReadonlyMap<Route, unknown>) => void;
  private failures = 0;
  private timing: { meshTimeoutMs: number; maxRetryMs: number };
  private cancelRetry?: () => void;
  private cancelStable?: () => void;
  private round?: Set<Candidate<C>>;
  private link?: C;
  private detach?: () => void;
  private probing?: C;
  private sleeping = false;
  private route?: Route;
  private synced = false;
  constructor(routes: () => Route[], prepare: (route: Route, signal: AbortSignal) => Promise<C>,
    sync: (link: C, route: Route, current: () => boolean) => Promise<void>, offline: (failures?: ReadonlyMap<Route, unknown>) => void,
    clock: Clock = systemClock, timing = { meshTimeoutMs: 1_500, maxRetryMs: 30_000 }) {
    this.timing = timing;
    this.routes = routes;
    this.prepare = prepare;
    this.sync = sync;
    this.offline = offline;
    this.clock = clock;
  }

  get status() {
    return {
      connected: !!this.link, route: this.route, synced: this.synced,
      connecting: !!this.round && !this.link,
    };
  }

  connect() {
    if (this.link || this.round || this.sleeping || this.cancelRetry) return;
    this.race(this.routes());
  }

  suspend() {
    this.sleeping = true;
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.disconnect();
  }

  foreground() {
    if (this.sleeping) this.failures = 0;
    this.sleeping = false;
    return this.networkChanged();
  }

  async networkChanged() {
    if (this.sleeping || this.round) return;
    const link = this.link;
    if (!link) {
      this.cancelRetry?.();
      this.cancelRetry = undefined;
      this.connect();
      return;
    }
    if (this.probing === link) return;
    this.probing = link;
    const healthy = await link.probe().catch(() => false);
    if (link !== this.link) return;
    this.probing = undefined;
    if (!healthy) {
      this.disconnect();
      this.connect();
    } else if (this.route !== "lan") {
      // Keep the healthy remote connection until the direct path can sync.
      const routes = this.routes();
      const upgrade = priority.find(route => routes.includes(route) && priority.indexOf(route) < priority.indexOf(this.route!));
      if (upgrade) this.race([upgrade]);
    }
  }

  private race(routes: Route[]) {
    const round = new Set<Candidate<C>>();
    this.round = round;
    const ready: Candidate<C>[] = [];
    const failures = new Map<Route, unknown>();
    const failed = (candidate: Candidate<C>, reason?: unknown) => {
      if (this.round !== round || !round.delete(candidate)) return;
      failures.set(candidate.route, reason);
      candidate.controller.abort();
      if (!round.size) {
        this.round = undefined;
        if (!this.link) {
          this.offline(failures);
          this.retry();
        }
      }
    };
    const choose = () => {
      if (this.round !== round) return;
      // Ready completions in this microtask turn share the route tie-break.
      const winner = ready.filter(c => round.has(c)).sort(
        (a, b) => priority.indexOf(a.route) - priority.indexOf(b.route),
      )[0];
      if (!winner) return;
      round.delete(winner);
      void this.activate(winner.link!, winner.route);
    };

    for (const route of routes) {
      const candidate: Candidate<C> = { route, controller: new AbortController() };
      round.add(candidate);
      const cancelTimeout = this.clock.after(route === "mesh" ? this.timing.meshTimeoutMs : 6_000, () => failed(candidate));
      candidate.controller.signal.addEventListener("abort", cancelTimeout);
      void this.prepare(route, candidate.controller.signal).then(link => {
        cancelTimeout();
        candidate.link = link;
        if (!round.has(candidate) || this.round !== round) return;
        ready.push(candidate);
        if (ready.length === 1) queueMicrotask(choose);
      }, reason => failed(candidate, reason));
    }
    if (!round.size) this.round = undefined;
  }

  async activate(link: C, route: Route) {
    this.disconnect();
    this.link = link;
    this.route = route;
    const current = () => link === this.link;
    const lost = () => {
      if (!current()) return;
      this.disconnect();
      this.retry();
    };
    this.detach = link.onClose(lost);
    try {
      await this.sync(link, route, current);
      if (!current()) return;
      this.synced = true;
      this.cancelStable = this.clock.after(stableMs, () => { this.failures = 0; });
    } catch {
      lost();
    }
  }

  private disconnect() {
    const round = this.round;
    this.round = undefined;
    round?.forEach(c => c.controller.abort());
    this.cancelStable?.();
    this.detach?.();
    this.detach = undefined;
    const previous = this.link;
    this.link = undefined;
    this.route = undefined;
    this.probing = undefined;
    this.synced = false;
    if (previous) this.offline();
    previous?.close();
  }

  private retry() {
    if (this.sleeping) return;
    const ceiling = Math.min(this.timing.maxRetryMs, 1000 * 2 ** this.failures++);
    const ms = Math.round(ceiling * (0.5 + this.clock.random() / 2));
    this.cancelRetry = this.clock.after(ms, () => {
      this.cancelRetry = undefined;
      this.connect();
    });
  }
}

class Host extends ConnectionCoordinator<Connection> {
  readonly outbox = new Outbox();
  readonly streams: Streams;
  readonly id: string;
  access?: { permissions: Json; todos: Json };

  constructor(id: string, transport: Transport, clock: Clock) {
    super(() => transport.routes(id), async (route, signal) => {
      const link = await transport.connect(id, route, signal);
      if (signal.aborted) {
        link.close();
        throw signal.reason;
      }
      signal.addEventListener("abort", () => link.close(), { once: true });
      await link.authenticate();
      if (!signal.aborted) await link.readyToSync();
      return link;
    }, async (link, _, current) => {
      const access = await link.permissionsAndTodos();
      if (!current()) return;
      this.access = access;
      await this.outbox.reconcile(link, current);
      if (!current()) return;
      this.streams.resume(link);
      this.outbox.resume(link);
    }, () => {
      this.outbox.disconnect();
      this.streams.disconnect();
    }, clock);
    this.id = id;
    this.streams = new Streams(id, clock);
  }
}

export type DraftScope = { host: string; project: string; session: string } |
  { host: string; project: string; launch: string };

function draftKey(scope: DraftScope) {
  return JSON.stringify([scope.host, scope.project,
    ...("session" in scope ? ["session", scope.session] : ["launch", scope.launch])]);
}

export class ClientRuntime {
  private hosts = new Map<string, Host>();
  private transport: Transport;
  private store: DraftStore;
  private clock: Clock;

  constructor(transport: Transport, store: DraftStore, clock: Clock = systemClock) {
    this.transport = transport;
    this.store = store;
    this.clock = clock;
  }

  host(id: string) {
    let owner = this.hosts.get(id);
    if (!owner) {
      owner = new Host(id, this.transport, this.clock);
      this.hosts.set(id, owner);
    }
    return owner;
  }

  readDraft(scope: DraftScope) {
    return this.store.read(draftKey(scope));
  }

  saveDraft(scope: DraftScope, text: string) {
    return this.store.write(draftKey(scope), text);
  }
}
