import { writeFileSync } from "node:fs"
import { filename, serializeSchemas } from "./snapshot.ts"

// Published versions are immutable. Only a new protocol version gets a new file.
writeFileSync(filename, serializeSchemas(), { flag: "wx" })
