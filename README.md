# Clef

**Local-first AI agent orchestrator, iPhone companion, and native Mac remote control for Apple silicon.**

`v1.0.0` · `Build 10114` · `Wire v38` · [简体中文](README.zh-CN.md)

---

Clef runs multi-provider coding agents locally on your Mac behind a persistent background engine (`clefd`), allowing you to dispatch parallel subtasks, inspect diffs and checks in isolated Git worktrees before merging, supervise progress from a paired iPhone or LAN browser, and take direct low-latency remote control of your Mac when away from the desk.

## Core Capabilities

- **Conversation and review** tools let you search a conversation, jump to a question, and send review comments together. Clef keeps queued messages when quota runs out and shows the full Claude plan before approval.
- **Live sessions** adapt to the number of conversations and summarize the current turn. Handled approvals and answers appear in the timeline. The floating panel shows the current step and follows new output until you scroll up.
- **Conversation history** shows the full activity of external master sessions and nested subagents. Completed turns collapse actions and reasoning, and Clef keeps a local copy of external master sessions that dispatched tasks. Clef reads compressed Codex logs and joins segments at their recorded cutoffs, including the history shared before a fork.
- **Extensions** include Model insights, Live reporting, Phone & relay, Remote control, and Usage & quotas. Turn each extension on or off on its own settings page without losing its data.
- **Model insights** are optional under **Settings → Model insights**. Clef reads the [ModelDial leaderboard](https://modeldial.com/leaderboard/coding) and [group monitoring](https://modeldial.com/status) without sending prompts, API keys or account details. Group measurements cannot diagnose an individual account. Worker recommendations require confirmation. See the [data license](https://modeldial.com/data-license) before distribution.
- **Settings → Live reporting** lets you share generation speed and usage under a nickname. It is off by default. Preview what will be sent before you start. Clef stands by while Agent Speed is reporting.

- **Multi-Provider Agent Orchestration**: Coordinate Codex, Claude Code, Antigravity, OpenCode, Pi, and DSH from a unified conversation ledger. Closing the desktop window does not interrupt active runs; `clefd` keeps tasks running in the background.
- **Worktree Isolation & Review Gates**: Execute edits in isolated Git worktrees, review per-turn file diffs and check outcomes before merging, fork/rewind turns, and answer inline quick-reply prompts or blocking approvals.
- **iPhone conversations** show a one-line activity summary between paragraphs. Tap a summary for details. When a turn finishes normally, activity folds into “Processed in …” above the result.
- **Encrypted iPhone Companion & Sync**: Pair an iPhone over LAN or Tailscale using short-lived 6-digit verified invitations. Real-time message streams, approvals, inline quick replies, titles, folders, pins, archives, manual ordering, and acknowledgements sync across control devices. Supports optional trusted-HTTPS LAN browser access and self-hosted WSS relay.
- **Native iPhone-to-Mac Remote Control**: Built directly in Swift (`ScreenCaptureKit`, `VideoToolbox`, `CGEvent`, `AVSampleBufferDisplayLayer`) with end-to-end encryption over direct LAN/Tailscale or `/clef-remote` relay:
  - Hardware-accelerated HEVC/H.264 Retina streaming (up to 60 FPS on 60 Hz displays, zero-copy full-screen passthrough, GPU local zoom/pan)
  - Direct touch mode and precision trackpad mode (two-finger scroll with inertia, three-finger Spaces / Mission Control gestures, hardware keyboard bar)
  - Zero-idle power design: zero periodic timers when disconnected; trackpad-only mode stops capture, encoding, and 60 Hz cursor polling immediately
  - Privacy Screen, remote lock/unlock, offline dictation, bidirectional clipboard, and resumable file transfer
- **CLI & MCP Integration**: Bundled `clef` CLI and stdio MCP server (`agent_start`, `agent_batch`, `agent_wait`, `agent_reply`, `agent_view`, `agent_finish_run`) for programmatic or master-agent orchestration.

## Architecture

```text
┌───────────────────────────── macOS (Apple silicon) ─────────────────────────────┐
│                                                                                 │
│  Clef.app (Electron Shell)  ◄── Unix IPC ──►  clefd (LaunchAgent · Wire v38)    │
│       │                                          ├── Providers (Codex/Claude/…) │
│       │ stdio JSON-RPC                           ├── SQLite Ledger & Outputs    │
│       ▼                                          ├── CLI & MCP Server           │
│  clef-remote-host (Swift)                        └── Mobile / Browser Peer      │
│  ScreenCaptureKit · VideoToolbox · CGEvent                    ▲                 │
│       ▲                                                       │                 │
└───────┼───────────────────────────────────────────────────────┼─────────────────┘
        │ E2E Encrypted (LAN / Tailscale / /clef-remote WSS)    │ E2E Encrypted
        ▼                                                       ▼
              iPhone App (Expo / React Native + Native ClefRemoteKit)
```

### Repository Layout

| Path | Responsibility |
| --- | --- |
| `apps/desktop` | macOS Electron desktop shell, renderer UI, settings, remote-control bridge |
| `apps/mobile` | iPhone client (`Expo` / React Native) + native `clef-remote` Expo module |
| `packages/contracts` | Shared Zod schemas, phone and desktop protocol (`PROTOCOL_VERSION = 38`), [local CLI and MCP compatibility](packages/contracts/README.md) |
| `packages/engine` | Background daemon (`clefd`), ledger, projections, mobile peer, file tools |
| `packages/providers` | Provider adapters and stream parsers (Codex, Claude Code, Antigravity, etc.) |
| `packages/mcp` | Bundled stdio MCP server and orchestration skill definitions |
| `packages/relay` | Self-hosted zero-knowledge WSS relay (`/clef` + `/clef-remote` binary rooms) |
| `packages/remote-kit` | Shared Swift crypto, framing, pointer/pad engine, video repair, and bitrate logic |
| `packages/remote-host` | Native macOS ARM64 remote-control helper (`clef-remote-host`) |
| `packages/remote-bridge` | Host lifecycle manager and LAN/Tailscale candidate discovery |

To add an extension, create `apps/desktop/src/extensions/<id>/` with `manifest.ts` (name, dependencies, and stored data), `main.ts`, and `renderer.tsx`. Add one export each to the parent `main.ts` and `renderer.ts`. For engine code, add `packages/engine/src/extensions/<id>/` and register it in the parent `index.ts`.

## Installation (Apple Silicon macOS)

Verify the release archive and run the bundled installer from the folder containing `Clef.zip`, `Clef.app.sig`, and `SHA256SUMS`:

```sh
shasum -a 256 -c SHA256SUMS
ditto -x -k Clef.zip .
res="$PWD/Clef.app/Contents/Resources"
codesign --verify --deep --strict "$PWD/Clef.app"
"$res/node-runtime/bin/node" "$res/clefd/install.mjs"
```

The installer deploys `/Applications/Clef.app`, registers the per-user LaunchAgent `com.clef.clefd.v38`, and launches Clef. Node `24.23.0`, `clefd`, `clef-remote-host`, the `clef` CLI, and the MCP server are bundled inside the app.

Later releases can be applied via the in-app updater (keep `Clef.app.sig` alongside the extracted app when selecting a local update). The updater verifies the update signature, drains active work, and retains a rollback snapshot until activation succeeds.

When Clef finds changes to connected clients on startup, choose **Update now** to back up and update the listed integrations. Choose **Later** to skip this reminder for the same changes. You can apply or undo the last update in **Settings → Integrations → Client integration updates**. Reopen the affected clients to load the new configuration. New tasks and reviews use the target provider’s configured permissions unless the caller or workflow explicitly requests a different mode.

## Getting Started

### 1. Configure Providers & Start a Task

1. Open **Settings → Providers** to verify installed provider CLIs, sign-in status, and model profiles.
2. Select a project directory (or temporary workspace) and start a chat. Enable isolated Git worktrees when you want to review and approve changes before merging.
3. Dispatch subtasks, respond to blocking approvals or inline quick-reply prompts, and inspect diffs and check results before confirming a merge. External Antigravity master sessions are read-only in Clef.

Manage project notifications in **Settings → Projects**. Read activity is at the bottom of **Needs you**. Find updates, storage, and diagnostics in **Settings → Maintenance**.

### 2. Pair an iPhone, Browser, or Private Relay

1. Install the companion [iPhone client](apps/mobile/README.md). The desktop engine accepts **Wire v21–v38** clients (ModelDial summaries require **v24+** on both ends).
2. On the same LAN or Tailscale network, open **Settings → Phone & relay** on the Mac, scan the QR invitation within two minutes, verify the 6-digit code, and confirm on both devices.
3. For LAN browser access, configure trusted HTTPS via `phone-https.json` (see [apps/mobile/README.md](apps/mobile/README.md)).
4. For remote access outside the LAN after direct pairing, deploy the [private relay](deploy/relay/README.md) and configure its WSS URL and deployment secret on the Mac.

### 3. Enable Native Mac Remote Control

1. On the Mac, open **Settings → Remote control**, turn on the extension, authorize your paired iPhone, and grant macOS **Screen Recording** and **Accessibility** permissions (plus **Speech Recognition** if using offline dictation).
2. On the iPhone, open **Settings → Devices & connections** and tap **Control computer** on the authorized Mac card.
3. Use the toolbar menu (`···`) to switch between full Retina screen streaming and zero-video **Trackpad-only** mode, adjust quality presets, toggle Privacy Screen, or transfer files and clipboard contents.

## Sync & Deletion Semantics

- **Cross-device sync**: Custom titles, folders, pins, archives, manual ordering, and **Noted** acknowledgements sync across control devices. **Noted** clears reminders without approving or answering blocking requests; read-only acknowledgements stay local.
- **Permanent deletion**: Archiving hides a chat non-destructively. **Permanent deletion** is irreversible—it stops running tasks and removes Clef history and child sessions across all devices (blocked if other tasks depend on it). Project source files, native provider histories, and modified worktrees are preserved; clean isolated worktrees and unshared temporary workspaces may be cleaned up.

## CLI & MCP Usage

### CLI

```sh
export PATH="/Applications/Clef.app/Contents/Resources/clefd:$PATH"
clef list-sessions --json
clef start --run-id review-1 --provider codex --prompt "Review the test coverage"
clef wait --run-id review-1 --json
```

### MCP Server

Configure automatically from **Settings → Integrations**, or add the stdio entry manually:

```json
{
  "mcpServers": {
    "clef": {
      "command": "/Applications/Clef.app/Contents/Resources/node-runtime/bin/node",
      "args": ["/Applications/Clef.app/Contents/Resources/clefd/mcp.js"]
    }
  }
}
```

Use `agent_start` or `agent_batch` to launch workers, pass the returned cursor to `agent_wait`, respond with `agent_reply`, inspect reports with `agent_view`, and close runs with `agent_finish_run`. See [packages/mcp/SKILL.md](packages/mcp/SKILL.md).

## Building from Source

Requires **Apple silicon macOS**, **Node 24.23.0**, **pnpm 10.34.10**, and **Xcode Command Line Tools** (Swift toolchain).

```sh
pnpm install --frozen-lockfile
pnpm version:check
pnpm check:protocol
pnpm check:boundaries
pnpm typecheck
pnpm lint
pnpm check:artifacts
```

Package a local signed `.app`. The script automatically selects a valid `Apple Development` identity so macOS TCC permissions persist across rebuilds, and fails if none is found. Set `CLEF_ALLOW_ADHOC=1` to permit falling back to ad-hoc signing, or `CLEF_MAC_SIGN_IDENTITY=-` to force ad-hoc signing:

```sh
CLEF_APP_ONLY=1 bash scripts/package.sh
```

For full signed release artifacts (`Clef.zip`, `Clef.app.sig`, `SHA256SUMS`), supply the matching PEM private key via `CLEF_UPDATE_PRIVATE_KEY`:

```sh
bash scripts/package.sh
```

Default output directory: `/private/tmp/clef-release/`. See [scripts/README.md](scripts/README.md) and [docs/next/protocol.md](docs/next/protocol.md).

## Security Model

- Relay deployment secrets and device credentials are stored in the OS Keychain; per-device remote-control auth keys are derived via HKDF inside `clefd` and never written to disk in plaintext.
- All mobile and remote-control traffic is end-to-end encrypted (`X25519` + `ChaCha20-Poly1305` / `HKDF-SHA256`), whether over LAN, Tailscale, or self-hosted WSS relay.
- Electron fuses enforce `OnlyLoadAppFromAsar` and `EnableEmbeddedAsarIntegrityValidation`, and disable `RunAsNode` and CLI inspect flags.
