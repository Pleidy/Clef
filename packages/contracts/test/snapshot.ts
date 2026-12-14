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
