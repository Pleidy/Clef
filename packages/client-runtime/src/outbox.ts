import type { Command, Connection, OperationId, Receipt, ReceiptError } from "./ports.ts";

type Text = Command & { body: Extract<Command["body"], { kind: "resume" }> };
export type LocalReceipt = {
  operationId: OperationId;
  state: "queued" | "withdrawn" | "sending" | "accepted" | "rejected" | "undelivered" | "unknown";
  label?: string;
};

// One outbox per host. Only unsent text can be changed. A sent operation
// retains its ID until the engine resolves it, even across connection changes.
export class Outbox {
  private connection?: Connection;
  private queued = new Map<OperationId, Text>();
  private sent = new Map<OperationId, Command>();
  private receipts = new Map<OperationId, LocalReceipt>();

  receipt(id: OperationId) {
    return this.receipts.get(id);
  }

  messages() {
    return Array.from(this.queued.values(), command => ({ ...command, body: { ...command.body } }));
  }

  submit(command: Command): LocalReceipt {
    const { operationId } = command;
    const previous = this.receipt(operationId);
    if (previous) return previous;
    if (command.body.kind === "resume") {
      this.queued.set(operationId, { ...command, body: { ...command.body } });
      this.receipts.set(operationId, { operationId, state: "queued" });
      this.flush(command.body.sessionId);
    } else if (this.connection) {
      this.dispatch(this.connection, command);
    } else {
      this.receipts.set(operationId, { operationId, state: "undelivered", label: "未送达" });
    }
    return this.receipts.get(operationId)!;
  }

  edit(id: OperationId, text: string) {
    const message = this.queued.get(id);
    if (!message) return false;
    message.body.prompt = text;
    return true;
  }

  withdraw(id: OperationId) {
    if (!this.queued.delete(id)) return false;
    this.receipts.set(id, { operationId: id, state: "withdrawn" });
    return true;
  }

  disconnect() {
    this.connection = undefined;
    for (const operationId of this.sent.keys()) {
      this.receipts.set(operationId, { operationId, state: "unknown" });
    }
  }

  async reconcile(link: Connection, current: () => boolean) {
    for (const id of this.sent.keys()) {
      const receipt = await link.lookup(id);
      if (!current()) return;
      this.record(receipt);
    }
  }

  resume(link: Connection) {
    this.connection = link;
    for (const session of new Set(this.messages().map(m => m.body.sessionId))) this.flush(session);
  }

  private flush(session: string) {
    if (!this.connection) return;
    for (const cmd of this.sent.values()) {
      if (cmd.body.kind === "resume" && cmd.body.sessionId === session) return;
    }
    for (const cmd of this.queued.values()) {
      if (cmd.body.sessionId !== session) continue;
      this.queued.delete(cmd.operationId);
      this.dispatch(this.connection, cmd);
      return;
    }
  }

  private record(receipt: Receipt | ReceiptError) {
    const { operationId } = receipt;
    const state = receipt.type === "receipt.error" ? (receipt.code === "unknown" ? "unknown" : "rejected")
      : receipt.result.status === "rejected" ? "rejected" : "accepted";
    this.receipts.set(operationId, { operationId, state });
    if (state !== "unknown") this.sent.delete(operationId);
  }

  private dispatch(link: Connection, cmd: Command) {
    const { operationId } = cmd;
    this.sent.set(operationId, cmd);
    this.receipts.set(operationId, { operationId, state: "sending" });
    void link.send(cmd).then(receipt => {
      if (link !== this.connection) return;
      this.record(receipt);
      if (cmd.body.kind === "resume") this.flush(cmd.body.sessionId);
    }, () => {
      if (link === this.connection) this.record({ type: "receipt.error", operationId, code: "unknown" });
    });
  }
}
