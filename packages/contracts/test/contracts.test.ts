import { readdirSync, readFileSync } from "node:fs"
import { expect, test } from "vitest"
import {
  PhoneService, ProviderNetwork, PHONE_GIT_VERSION, PhoneAction, ProviderAdminRequest, PhoneFrame, normalizeQuestions, PhoneNotice, PHONE_REMOTE_VERSION, PHONE_MIN_VERSION, Attempt, Command, PairingInvite, PROTOCOL_VERSION, Snapshot, SNAPSHOT_PAGE_SIZE, WireFrame,
} from "../src/index.ts"
import { directory, filename, serializeSchemas } from "./snapshot.ts"

test("empty service and proxy URLs fail validation without throwing", () => {
  expect(PhoneService.shape.baseUrl.safeParse("").success).toBe(false)
  expect(ProviderNetwork.safeParse({ mode: "proxy", proxyUrl: "" }).success).toBe(false)
})

test("quick questions keep only nonempty string choices and public fields", () => {
  expect(normalizeQuestions({ options: ["no"] })).toEqual([])
  expect(normalizeQuestions([null, {}, { options: [] }, { options: ["a", false] }, { options: [" "] },
    { title: "  Choose  ", options: ["A", "B"], private: "secret" }, { title: 123, options: ["Yes"] }]))
    .toEqual([{ title: "Choose", options: ["A", "B"] }, { options: ["Yes"] }])
})

test("v40 adds session Git actions while phones retain v21", () => {
  expect([PROTOCOL_VERSION, PHONE_GIT_VERSION, PHONE_MIN_VERSION, PHONE_REMOTE_VERSION]).toEqual([41, 40, 21, 21])
  expect(PhoneService.safeParse({
    id: 'legacy-MDQ2YjMxNGEtZjg1OC00NGRmLTkzOGMtMmM2MmU4Yjk2Nzgz', name: 'O-opengo',
    protocol: 'openai-responses', baseUrl: 'https://opencode.ai/zen/go/v1',
    credentialType: 'bearer', models: ['deepseek-v4.1-flash'],
  }).success).toBe(true)
  for (const kind of ['gitStatus','gitSwitch','gitCreateBranch','gitMerge','gitDeleteBranch','gitPull','gitPush']) {
    const action={kind,session:'s',...(!['gitStatus','gitPull','gitPush'].includes(kind) && {branch:'topic'})}
    expect(PhoneAction.parse(action)).toEqual(action)
    expect(PhoneAction.safeParse({...action,cwd:'/tmp'}).success).toBe(false)
  }
  for (const command of [{kind:'integrationUpdates'}, {kind:'updateIntegrations',revision:'checked'}])
    ProviderAdminRequest.parse({ type:'provider.admin',requestId:'1',command })
  expect(ProviderAdminRequest.shape.command.safeParse({kind:'updateIntegrations'}).success).toBe(false)
  for (const command of [{ kind: "history" }, { kind: "takeover", nativeId: "s", runId: "r", prompt: "continue" },
    { kind: "preview", enabled: true }]) {
    ProviderAdminRequest.parse({ type: "provider.admin", requestId: "1", command: { ...command, driver: "gemini" } })
  }
  PhoneFrame.parse({ type: "phone.external", request: "1", session: "s", driver: "gemini",
    state: "available", messages: [], next: null, ticket: "t" })
})

test("all public JSON Schemas match the newest protocol version", () => {
  const versions = readdirSync(directory).map(file => Number(/^v(\d+)\.json$/.exec(file)?.[1] ?? 0))
  expect(PHONE_MIN_VERSION).toBe(PHONE_REMOTE_VERSION)
  expect(PROTOCOL_VERSION).toBe(Math.max(...versions))
  expect(serializeSchemas(), "Bump PROTOCOL_VERSION and run pnpm snapshot for wire changes")
    .toBe(readFileSync(filename, "utf8"))
})

test("phone history and all its nested display fields match the installed v25 schemas", () => {
  const previous = JSON.parse(readFileSync(new URL("v25.json", directory), "utf8")).schemas
  const current = JSON.parse(serializeSchemas()).schemas
  // Shared definition numbers depend on traversal order, including desktop-only schemas.
  function expanded(schemas: typeof current, key: string) {
    return JSON.parse(JSON.stringify(schemas[key], (_, value) => {
      while (value?.$ref?.startsWith("__shared#/$defs/")) value = schemas.__shared.$defs[value.$ref.split("/").at(-1)]
      return value
    }))
  }
  // Project out only additions negotiated at v28 through v40, keeping every installed frame under comparison.
  const decision = expanded(current, "Decision")
  delete decision.properties.stepId
  expect(decision).toEqual(expanded(JSON.parse(readFileSync(new URL("v30.json", directory), "utf8")).schemas, "Decision"))
  const phone = expanded(current, "PhoneFrame")
  phone.oneOf = phone.oneOf.filter(({properties}: {properties: typeof phone}) => {
    if (properties.type.const === "phone.catalog") delete properties.modelServices
    if (properties.type.const === "phone.access") delete properties.hostVersion
    if (properties.type.const === "phone.organize") delete properties.refresh
    if (properties.type.const === "phone.summary") {
      properties.sessions.items.required.splice(1,0,'state')
      delete properties.sessions.items.properties.discovered
      delete properties.sessions.items.properties.activity
      delete properties.sessions.items.properties.canContinue
    }
    if (properties.type.const === "phone.history") {
      delete properties.fullTurn
      delete properties.turnOffset
      delete properties.processTurn
      delete properties.before
    }
    if (properties.type.const === "phone.external") {
      delete properties.branch
      delete properties.turns
      delete properties.fileCount
      delete properties.messages.items.properties.steer
      delete properties.messages.items.properties.fileCount
      delete properties.copyAt
      delete properties.messages.items.properties.outputs
    }
    if (properties.type.const === "phone.activity") {
      delete properties.stepCount
      delete properties.omittedSteps
      delete properties.fileCount
      delete properties.files
      delete properties.messageBreaks
      delete properties.assets.items.properties.path
      delete properties.assets.items.properties.purpose
      for (const key of ["tool","command","error","output","durationMs","additions","deletions"])
        delete properties.steps.items.properties[key]
    }
    if (properties.type.const === "phone.upload") delete properties.part.oneOf[0].properties.name
    if (properties.type.const === "phone.progress") {
      delete properties.name
      delete properties.reason
      delete properties.revision
    }
    return !["phone.queue","phone.branch","phone.externalChanged"].includes(properties.type.const)
  })
  expect(phone).toEqual(expanded(previous, "PhoneFrame"))
  for (const key of ["ExternalLive", "ExternalMessageMeta", "ExternalTool", "ExternalFileChange", "ExternalStep", "ExternalImage"])
    expect(expanded(current, key)).toEqual(expanded(previous, key))
})

test("relay signing accepts exactly one of proof or error", () => {
  const type = 'phone.remoteRelaySigned'
  expect(PhoneNotice.safeParse({ type, roomId: 'room', proof: 'proof' }).success).toBe(true)
  expect(PhoneNotice.safeParse({ type, error: 'not_authorized' }).success).toBe(true)
  expect(PhoneNotice.safeParse({ type, error: 'denied', proof: 'proof', roomId: 'room' }).success).toBe(false)
})

test("hello exchanges a closed interval", () => {
  const hello = { type: "hello", client: "mcp", versions: { min: 1, max: PROTOCOL_VERSION } }
  expect(WireFrame.parse(hello)).toEqual(hello)
  expect(WireFrame.safeParse({ ...hello, versions: { min: 2, max: 1 } }).success).toBe(false)
  const welcome = { type: "welcome", host: "h1", versions: hello.versions, version: PROTOCOL_VERSION + 1 }
  expect(WireFrame.safeParse(welcome).success).toBe(false)
})

test("an answer names one revision of one attempt and cannot use a plain message as approval", () => {
  const decision = { requestId: "q1", attemptId: "a1", revision: 2 }
  const body = { kind: "answer", decision, answer: { kind: "approve", scope: "once" } }
  const command = { type: "command", operationId: "op1", body }
  expect(WireFrame.parse(command)).toEqual(command)
  expect(Command.safeParse({ ...command, body: { ...body, decision: { requestId: "q1" } } }).success).toBe(false)
  expect(Command.safeParse({ ...command, body: { ...body, answer: "是" } }).success).toBe(false)
  expect(Command.safeParse({ type: "command", body }).success).toBe(false)
})

test("a completed review can have failed checks, a live process and an unmerged branch", () => {
  const attempt = {
    taskId: "t1", attemptId: "a2", retryOf: "a1", sessionId: "s1", archived: false,
    work: "completed", checks: "failed", process: "running", merge: "pending",
  }
  expect(Attempt.parse(attempt)).toEqual(attempt)
  const item = { revision: 1, item: { kind: "attempt", value: attempt } }
  const snapshot = {
    type: "snapshot", subscriptionId: "sub1",
    watermark: { host: "h1", stream: "run/r1", generation: 1, seq: 42 },
    items: [item], next: null,
  }
  expect(WireFrame.parse(snapshot)).toEqual(snapshot)
  expect(Snapshot.safeParse({ ...snapshot, items: Array(SNAPSHOT_PAGE_SIZE + 1).fill(item) }).success).toBe(false)
})

test("a delivery retains its decision reference and peek has an explicit receipt", () => {
  const receipt = {
    type: "receipt", operationId: "op2", recordedAt: 1, digest: "d2",
    result: {
      status: "inbox", mode: "peek", pending: 1,
      delivery: {
        resultId: "d1", runId: "r1", seq: 1, ref: "item1", summary: "需要确认",
        payload: { kind: "escalation", decision: { requestId: "q1", attemptId: "a1", revision: 2 } },
      },
    },
  }
  expect(WireFrame.parse(receipt)).toEqual(receipt)
})

test("a block snapshot carries full text and cannot re-append a delta", () => {
  const block = {
    sessionId: "s1", turnId: "n1", messageId: "m1", blockId: "b1",
    kind: "text", mode: "delta", version: 1, text: "好",
  }
  const update = { type: "block", subscriptionId: "sub1", block }
  expect(WireFrame.parse(update)).toEqual(update)
  const event = {
    type: "event", subscriptionId: "sub1", source: "provider",
    cursor: { host: "h1", stream: "session/s1", generation: 1, seq: 2 },
    projection: { revision: 1, item: { kind: "block", value: block } },
  }
  expect(WireFrame.safeParse(event).success).toBe(false)
  const final = { ...block, mode: "final", version: 3, text: "好好" }
  event.projection.item.value = final
  expect(WireFrame.parse(event)).toEqual(event)
})

test("pairing metadata is limited to direct candidates and public fields", () => {
  const invite = {
    inviteId: "i1", host: "h1", name: "Mac", expiresAt: 10,
    candidates: [{ kind: "lan", address: "<host>" }],
  }
  expect(PairingInvite.parse(invite)).toEqual(invite)
  expect(PairingInvite.safeParse({ ...invite, relay: "relay.example.com" }).success).toBe(false)
})

test("README records the generated protocol and supported phone range", () => {
  const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8")
  expect(readme).toContain("PROTOCOL_VERSION = " + PROTOCOL_VERSION)
  expect(readme).toContain("Wire v" + PHONE_MIN_VERSION + "–v" + PROTOCOL_VERSION)
})

test('catalogs and service edits contain metadata only, key transfer is explicit',()=>{
  const service={id:'svc-00000000-0000-4000-8000-000000000001',name:'Test',protocol:'openai-chat',
    baseUrl:'https://example.invalid/v1',models:['one','two'],credentialType:'bearer'}
  const catalog={type:'phone.catalog',projects:[],profiles:[],modelServices:[{...service,hasKey:true}]}
  PhoneFrame.parse(catalog)
  expect(PhoneFrame.safeParse({...catalog,modelServices:[{...service,hasKey:true,key:'secret'}]}).success).toBe(false)
  const frame={type:'phone.action',request:'r'}
  PhoneFrame.parse({...frame,action:{kind:'saveService',service}})
  expect(PhoneFrame.safeParse({...frame,action:{kind:'saveService',service,key:'secret'}}).success).toBe(false)
  PhoneFrame.parse({...frame,action:{kind:'pushServiceKey',service,key:'secret'}})
  PhoneFrame.parse({...frame,action:{kind:'pullServiceKey',id:service.id,baseUrl:service.baseUrl}})
})
