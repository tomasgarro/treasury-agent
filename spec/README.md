# Protocol specification

This folder holds the **specification** of treasury-agent: what the protocol
does and why it is safe, written as plain text (Markdown) for people to read.
Nothing in it is executed or built.

Use it to design a change before writing validators, and to review changes
against: if the code and the spec disagree, one of them is wrong.

## Conventions

- One document per protocol or feature (e.g. `giftcard.md`). Add new ones next
  to it and list them below.
- Each document describes **actors**, **assets**, **validators** (parameters,
  datum, redeemer, and the rules they enforce), **transactions** (inputs,
  outputs, mint), and the **invariants** the protocol must keep.
- Keep the spec in step with the code: a pull request that changes a validator
  updates its spec in the same change.
- Formal, machine-checked specifications belong to the formal-methods
  component, not here. This folder is the human-readable source of intent.

## Documents

The treasury mandate: an AI manager acting on a Contracts Library smart wallet
only within rules the chain enforces.

- [`01-caps-and-keys.md`](01-caps-and-keys.md): the shared model, and the
  `token_period_cap`, `key_expiry` and `cosign_above` withdrawal rules.
- [`02-swap-rule.md`](02-swap-rule.md): Minswap V2 orders with proceeds coming
  home and a price floor (`swap_floor`, `inbox`).
- [`03-delegation.md`](03-delegation.md): delegating the account's stake only
  to approved pools (`stake_guard`).
- [`04-payments.md`](04-payments.md): payments to approved payees carrying the
  blake2b-256 hash of their invoice.
- [`05-settings.md`](05-settings.md): the pause switch, fee rate and fee
  address (`pause_gate`).
- [`06-mcp-tools.md`](06-mcp-tools.md): the MCP tools the AI manager uses.
- [`07-activity-report.md`](07-activity-report.md): what the owner sees of
  every action and rejected attempt.
- [`decisions.md`](decisions.md): answers to the open questions raised in the
  specs above. Where a spec lists a default and this file decides otherwise,
  this file wins.
- [`demo-numbers.md`](demo-numbers.md): proposed demo mandate parameters,
  boundary test vectors, and spike verification criteria.

The scaffold's example:

- [`giftcard.md`](giftcard.md): the gift-card example protocol shipped with the
  generated project. It goes once the mandate validators replace it.
