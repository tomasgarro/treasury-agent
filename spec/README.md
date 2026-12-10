# Protocol specification

This folder holds the **specification** of treasury-agent: what the protocol
does and why it is safe, written as plain text (Markdown) for people to read.
Nothing in it is executed or built.

Use it to design a change before writing validators, and to review changes
against: if the code and the spec disagree, one of them is wrong.

## Conventions

- One document per protocol or feature (e.g. `01-caps-and-keys-v2.md`).
- Each document describes **actors**, **assets**, **validators** (parameters,
  datum, redeemer, and the rules they enforce), **transactions** (inputs,
  outputs, mint), and the **invariants** the protocol must keep.
- Keep the spec in step with the code: a pull request that changes a validator
  updates its spec in the same change.
- Formal, machine-checked specifications belong to the formal-methods
  component, not here. This folder is the human-readable source of intent.

## Documents

### Active specification (v2: cold vault + hot operating account)

The operating account for Cardano teams: bots, AI agents and staff spend within
on-chain rules, refilled from a cold multisig vault via a vesting stream.

- [`01-caps-and-keys-v2.md`](01-caps-and-keys-v2.md): cold vault, hot operating
  account, `linear_vesting` + `refill_gate` stream, `token_period_cap`,
  `session_key`, and v2 demo numbers.
- [`02-swap-rule-v2.md`](02-swap-rule-v2.md): stretch goal: Minswap V2 orders
  with static price floors in Settings and `inbox` proceeds guard.
- [`03-delegation-v2.md`](03-delegation-v2.md): delegation cut for v1 (unstaked
  accounts; roadmap).
- [`04-payments.md`](04-payments.md): payments to approved payees carrying the
  blake2b-256 hash of their invoice (see v2 alignment note in `decisions.md`).
- [`05-settings-v2.md`](05-settings-v2.md): `vault_settings`,
  `operating_settings`, protocol `pause_gate`, 0.1% flow fee, and optional
  `floor_settings`.
- [`06-mcp-tools-v2.md`](06-mcp-tools-v2.md): MCP tools for the agent
  (`claim_refill`, `request_vault_spend`, payment/swap tools).
- [`07-activity-report.md`](07-activity-report.md): on-chain activity report
  for the owner (see v2 alignment note in `decisions.md`).
- [`decisions.md`](decisions.md): architectural decisions, v1-to-v2 alignment
  notes, and open questions with defaults.

### Superseded v1 drafts (retained for history)

- [`01-caps-and-keys.md`](01-caps-and-keys.md) (superseded by `01-caps-and-keys-v2.md`)
- [`02-swap-rule.md`](02-swap-rule.md) (superseded by `02-swap-rule-v2.md`)
- [`03-delegation.md`](03-delegation.md) (superseded by `03-delegation-v2.md`)
- [`05-settings.md`](05-settings.md) (superseded by `05-settings-v2.md`)
- [`06-mcp-tools.md`](06-mcp-tools.md) (superseded by `06-mcp-tools-v2.md`)
- [`demo-numbers.md`](demo-numbers.md) (superseded by `01-caps-and-keys-v2.md` §1.6)

### Scaffold example

- [`giftcard.md`](giftcard.md): the gift-card example protocol shipped with the
  generated project. It goes once the mandate validators replace it.
