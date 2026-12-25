import { config } from 'zod'

// The renderer CSP disallows dynamic code generation. Set this before loading schemas.
config({ jitless: true })
