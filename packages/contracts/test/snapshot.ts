import { z } from "zod"
import * as contracts from "../src/index.ts"

export const directory = new URL("./snapshots/", import.meta.url)
export const filename = new URL(`v${contracts.PROTOCOL_VERSION}.json`, directory)

export function serializeSchemas() {
  const registry = z.registry<{ id: string }>()
  for (const name of Object.keys(contracts).sort() as (keyof typeof contracts)[]) {
    const schema = contracts[name]
    if (schema instanceof z.ZodType) registry.add(schema, { id: name })
  }
  const { schemas } = z.toJSONSchema(registry, { reused: "ref" })
  return JSON.stringify({ version: contracts.PROTOCOL_VERSION, schemas }, null, 2) + "\n"
}

export const localFile = new URL("local.json", directory)

export function serializeLocal() {
  const { Hello, Welcome, Incompatible, AgentQuery, AgentPage, Command, Receipt, ReceiptLookup,
    ReceiptError, Event, Projection, WaitTimeout, ItemRequest, ItemPage, SessionInfo, Decision } = contracts
  const commands = ["batch", "continue", "resolveWaiting", "finishRun", "nameSession", "worktree",
    "sessionInfo", "queueEdit", "queueRemove", "queueSendNow", "dispatch", "resume", "answer", "stop",
    "subscribe", "unsubscribe", "acknowledge"]
  const [first, ...body] = Command.shape.body.options.filter(option => commands.some(k => option.shape.kind.safeParse(k).success))
  const [item, ...items] = Projection.shape.item.options.filter(option => ["counts", "delivery"].includes(option.shape.kind.value))
  const messages = {
    Hello, Welcome, Incompatible, AgentQuery, AgentPage,
    Command: Command.extend({ body: z.discriminatedUnion("kind", [first, ...body]) }),
    Receipt, ReceiptLookup, ReceiptError,
    Event: Event.extend({ projection: Projection.extend({ item: z.discriminatedUnion("kind", [item, ...items]) }) }),
    WaitTimeout, ItemRequest, ItemPage, SessionInfo, Decision,
  }
  const schemas = Object.fromEntries(Object.entries(messages).map(([name, schema]) => [name, z.toJSONSchema(schema)]))
  return JSON.stringify({ version: contracts.LOCAL_VERSION, schemas }, null, 2) + "\n"
}
