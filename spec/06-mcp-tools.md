> **Superseded** (2026-12-10) by [`06-mcp-tools-v2.md`](06-mcp-tools-v2.md): Spec 6 v2 (operating account tools, `claim_refill`, `request_vault_spend`). Retained for history.

## Spec 6 of 7: MCP tools for the AI manager

Status: ready for Hopper once specs 1, 2 and 4 are built. This is off-chain work; the chain stays the boundary.

### 6.1 Rules for the server

1. **The server holds the manager key and nothing else.** It reads the key from its environment. The key never appears in a tool result, a log, the repo or an issue. The owner's key never reaches the server.
2. **The verdict is the contracts' verdict.** Every write tool builds the real transaction and evaluates the real scripts locally before anything is signed. The server adds no rule of its own and cannot widen one: a compromised server is still held by the mandate on-chain.
3. **Three outcomes for every proposed action.**

| Verdict | Meaning | What the server does |
|---|---|---|
| `within_mandate` | Valid with the manager's signature alone | Signs with the manager key, submits, returns the transaction hash |
| `needs_owner` | Valid only with the owner's signature: over the period cap, above the co-sign threshold, after key expiry, or while paused | Files a request with the intent and the failing rule. The panel rebuilds it against the current account UTxO when the owner signs |
| `outside_mandate` | Not valid even with the owner's signature: unlisted payee, pool or direction, order shape, price below a floor | Rejects, names the rule, and points to `request_mandate_change` |

Also `unavailable` for transient causes: the account UTxO or the pool reference was spent meanwhile, so the server retries.

4. **Inputs are untrusted.** Invoice text and chat can carry injected instructions. Tools take identifiers of items already in the mandate (a payee from the on-chain list, a listed pool), never a free address.
5. **Every call is logged.** Each proposal and its verdict is appended to an attempt log kept by the server. This log is off-chain; a transaction rejected at build never reaches the chain.
6. Chain data comes from Koios or Demeter only.

### 6.2 Tools

| Tool | Input | Result |
|---|---|---|
| `get_mandate` | none | Account address and NFT; each rule with its decoded parameters, verified by recomputing its script hash against the wallet datum; cap counters and period end; expiry time; thresholds; payees; pools and floors; whether the manager is in `members`; whether the protocol is paused |
| `get_holdings` | none | Account balance per asset; UTxOs waiting at `home`; open Minswap orders placed by the account; current stake pool |
| `get_activity` | `since`, `limit` | The rows of spec 7 |
| `get_pool_quote` | pool, direction, amount | Reserves, expected amount out, static floor, pool floor, and the lowest `minimum_receive` the rule accepts |
| `list_requests`, `get_request` | status or id | Requests waiting for the owner, with intent, reason and state |
| `check_mandate` | an action (swap, payment, delegation, fee) | The verdict of 6.1 with one line per rule: pass or fail, the figure compared, and headroom left. Nothing is signed or stored |
| `propose_swap` | pool, direction, amount, optional `minimum_receive` | Verdict. Default `minimum_receive` is the lowest value passing both floors |
| `propose_payment` | one or more of: payee id, asset, amount, invoice file or its hash | Verdict. The server computes blake2b-256 of the file bytes and writes it in the receipt datum |
| `propose_delegation` | pool id | Verdict |
| `request_mandate_change` | a structured change (add or remove payee, set a cap line or threshold, renew the key, change a floor or pool) and a reason | Always a request, never signed by the manager. The server prepares the `UpdatePermissions` that swaps the affected rule instance; the owner signs as admin. The request states when a swap restarts a counter |
| `sweep_home` | none | Deposits UTxOs at `home` into the account. Not in the issue's list; spec 2 needs it. It is permissionless on-chain, so it has no verdict |

A request stores the intent, not only transaction bytes, because the single account UTxO changes with every action.

### 6.3 Tests

`mcp_payment_within_mandate_submits`, `mcp_payment_over_cap_becomes_request`, `mcp_payment_above_threshold_becomes_request`, `mcp_payment_to_unlisted_payee_is_outside_mandate`, `mcp_swap_below_floor_is_outside_mandate`, `mcp_swap_default_minimum_passes_both_floors`, `mcp_delegation_to_unlisted_pool_is_outside_mandate`, `mcp_action_while_paused_becomes_request`, `mcp_mandate_change_is_never_signed_by_manager`, `mcp_stale_request_is_rebuilt_before_signing`, `mcp_attempt_log_records_every_verdict`, `mcp_results_never_contain_key_material`, and `mcp_verdict_matches_chain`: for each fixture the local verdict equals what Yaci accepts or rejects.

### 6.4 Reused, new, acceptance

Reused: MeshJS, `@contracts-library/meshjs` builders and encoders, the MCP SDK, Koios. New: the server, the tool schemas, the verdict logic, the request store, the attempt log.

- [ ] Each tool has a typed input and output schema in the repo.
- [ ] Every test in 6.3 exists; `mcp_verdict_matches_chain` covers at least one accept and one reject per rule.
- [ ] `.env.example` names the provider key and the manager key variable, with no values.
- [ ] A `just` recipe starts the server against Yaci and against preprod.

### 6.5 Open questions for Tomas

1. **Where the manager key lives** for the demo. Default: an environment variable on your machine, set by you.
2. **Request store and attempt log:** a local file is enough for the hackathon. OK?
3. **`sweep_home` as an eleventh tool.** OK?
