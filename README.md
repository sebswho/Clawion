# Clawion
Clawion — A proactive server agent that combines the precision of a claw with the authority of a lion. Inspired by kejilion.sh and the OpenClaw/IronClaw ecosystem, Clawion autonomously monitors, diagnoses, and acts to keep your infrastructure healthy — before problems escalate.

## Bun Workflow

Clawion is intentionally Bun-only.

- Install dependencies: `bun install`
- Run tests: `bun test`
- Type-check: `bun run typecheck`
- Build: `bun run build`
- Full self-test flow: `bun run selftest`

`npm` and `pnpm` are not part of the project workflow.

## Current v1 Surface

The current implementation includes:

- `clawion findings`
- `clawion status`
- `clawion doctor`
- `clawion run <playbook>`
- `clawion approve <job>`
- `clawion history`
- `clawion daemon`

## Testing

The project uses a TDD-oriented test layout:

- Unit tests for finding generation, policy decisions, and backup guards
- Integration tests for executor behavior and safety gating
- CLI flow tests for findings, status, approval, and history commands
- A Bun-only verification pipeline that runs tests, type-checking, and build together

See [tests/README.md](/Users/swamartin/workspace/projects/Clawion/tests/README.md) for the testing map.
