import { existsSync, writeFileSync } from "node:fs"
import { filename, localFile, serializeLocal, serializeSchemas } from "./snapshot.ts"

if (!existsSync(filename)) writeFileSync(filename, serializeSchemas(), { flag: "wx" })
writeFileSync(localFile, serializeLocal())
