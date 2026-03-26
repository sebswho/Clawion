# Clawion

Clawion is a self-hosted server operations agent for single-host VPS and Docker setups.
It is built to feel less like a noisy alert bot and more like an on-call SRE that can:

- detect incidents early
- explain what it thinks is happening
- auto-remediate low-risk failures
- require approval for higher-risk actions
- keep an incident timeline and replay trail
- send operator-facing incident cards through Feishu/Lark-first integrations

## What It Monitors

Clawion currently watches the highest-signal v1 surfaces:

- unhealthy Docker containers
- failed systemd units
- invalid nginx configs
- root filesystem pressure

Each finding is converted into an incident with:

- a signal
- a hypothesis
- a runbook proposal
- an approval state when needed
- a timeline
- a postmortem summary after action or operator decision

## What It Will Auto-Do

Clawion only auto-executes low-risk remediations today:

- restart an unhealthy Docker container and verify it becomes healthy again

Higher-risk runbooks become approval-gated incidents:

- restart a failed systemd unit
- prune Docker images
- restore from backup

## Quickstart

Clawion is intentionally Bun-only.

```bash
bun install
bun run selftest
```

### Run a one-shot heartbeat

```bash
bun run src/cli.ts status --json
```

### Browse incidents from the CLI

```bash
bun run src/cli.ts incidents list --json
bun run src/cli.ts incidents show <incident-id> --json
bun run src/cli.ts incidents replay <incident-id>
```

### Approve, reject, or snooze incident actions

```bash
bun run src/cli.ts approvals approve <incident-id> --json
bun run src/cli.ts approvals reject <incident-id> --json
bun run src/cli.ts approvals snooze <incident-id> --json
```

### Start the local incident API

```bash
bun run src/cli.ts daemon serve --port 8787
```

Available routes:

- `GET /api/incidents`
- `GET /api/incidents/:id`
- `GET /api/incidents/:id/replay`
- `POST /api/incidents/:id/approve`
- `POST /api/incidents/:id/reject`
- `POST /api/incidents/:id/snooze`
- `GET /api/stream`

### Configure Feishu/Lark delivery

```bash
bun run src/cli.ts channels feishu connect \
  --app-id cli_xxx \
  --app-secret secret_xxx \
  --target feishu:ops-room \
  --approval-operator ou_xxx \
  --severity-threshold high \
  --dedupe-window-ms 300000
```

Clawion currently ships a Feishu/Lark-first channel interface and card renderer.
The first production-facing workflow is:

1. Clawion opens an incident
2. Clawion renders a structured Feishu card
3. the operator approves, rejects, or snoozes
4. Clawion updates the incident timeline and replay trail

### Seed a demo incident

```bash
bun run src/cli.ts demo up
bun run src/cli.ts demo inject systemd-failed --json
bun run src/cli.ts incidents list --json
bun run src/cli.ts demo reset
```

## Current CLI Surface

- `clawion findings`
- `clawion status`
- `clawion doctor`
- `clawion run <playbook>`
- `clawion approve <job>`
- `clawion history`
- `clawion incidents list`
- `clawion incidents show <incident-id>`
- `clawion incidents replay <incident-id>`
- `clawion approvals approve <incident-id>`
- `clawion approvals reject <incident-id>`
- `clawion approvals snooze <incident-id>`
- `clawion channels feishu connect`
- `clawion demo up|inject|reset`
- `clawion daemon serve`

## Safety Model

Clawion is deliberately opinionated about safety:

- runbooks are command-allowlisted
- destructive actions stay approval-gated
- verification decides whether an action is actually resolved
- every action leaves a timeline trail
- incident replay is treated as a first-class artifact, not an afterthought
- LLM-style explanation is planned for summarization, not for privileged execution decisions

## Testing

The repository uses a TDD-oriented test layout:

- unit tests for finding generation, policy decisions, backup guards, and Feishu card rendering
- integration tests for guarded execution behavior
- CLI flow tests for incidents, approvals, demo commands, and daemon serve
- API tests for incident listing, replay, approval actions, and SSE

Run the full verification pipeline:

```bash
bun run selftest
```

See [tests/README.md](/Users/swamartin/.config/superpowers/worktrees/Clawion/codex-incident-feishu-v1/tests/README.md) for the test map.
