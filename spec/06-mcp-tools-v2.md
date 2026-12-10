## Spec 6 of 7 (v2): MCP tools for the agent

Status: ready for Hopper after Spec 1 v2 and Spec 4 are built (supersedes Spec 6 v1). Written 2026-12-10.

### What changed from v1
- **Control-first framing:** the MCP server is one bounded client holding the `session_key` for the hot operating account. It never touches cold-vault signer keys or `owner` authority.
- **Verdicts updated for the cold/hot split:** `cosign_above` is gone. Actions exceeding the operating account balance, `token_period_cap`, or `session_key` budget become **vault Spend requests** (or **refill requests**) for the cold vault's M-of-N multisig in the panel.
- **Added `claim_refill`** (permissionless `linear_vesting` claim into `operating` via `refill_gate`) and **`explain_rejection`** (explains any logged rejection or dry-run failure, naming the failing rule and next step).
- **Removed `propose_delegation`** (Spec 3 cut).
- **Swap tools (`get_swap_floors`, `propose_swap`, `sweep_home`) moved to stretch goal** (build step 7) and read static floors from `floor_settings` instead of an on-chain pool quote.
- **Flow fee replaces AUM fee** (~0.1% from `ProtocolSettings`, attached when >= min-UTxO or logged as accrued).

### 6.1 Rules for the server
1. **Key isolation:** holds only the agent's `session_key` (read from an environment variable on Tomas's machine, set by Tomas; decision 6.5). Never holds cold-vault keys or `owner` keys. Key material never appears in tool results, logs, repo or issues.
2. **The contracts decide:** every write tool builds the real transaction and evaluates the real Plutus scripts locally before signing. A compromised server is still held by the on-chain mandate.
3. **Verdicts for every proposed action:**

| Verdict | Meaning | What the server does |
|---|---|---|
| `within_mandate` | Valid on `operating` with `session_key` alone | Signs with `session_key`, submits, returns tx hash |
| `needs_vault_or_owner` | Exceeds `operating` balance, `token_period_cap`, or `session_key` budget; or `session_key` is expired/revoked; or protocol is paused | Files a structured request in the local request store (vault M-of-N Spend, refill stream, or session renewal) naming the failing rule. The panel renders the proposal and rebuilds against the live UTxO when signers approve |
| `outside_mandate` | Blocked by destination or datum rules (unlisted payee, bad invoice hash, unlisted pool or price below `floor_settings` floor) | Rejects, names the failing rule, points to `request_mandate_change` (or a one-off cold-vault Spend request for the multisig) |
| `unavailable` | Transient contention (UTxO spent meanwhile) | Reports contention; caller retries |

4. **Untrusted inputs:** invoice text and chat are untrusted. Tools accept IDs from the on-chain mandate (listed payee ID, listed pool ID), never raw arbitrary addresses for autonomous Spend.
5. **Local stores (decision 6.5):** every call and verdict is appended to a local attempt log; requests are stored as structured intents (not only tx bytes, because wallet UTxOs change on every action).
6. **Chain data:** Koios or Demeter only (never Blockfrost).
7. **Flow fee:** reads `flow_fee_bps` and `fee_address` from `ProtocolSettings`; attaches the fee output when >= min-UTxO, otherwise records accrued fee in the local log (Spec 5.3 v2).

### 6.2 Tools

**Core (build step 5):**

| Tool | Input | Result |
|---|---|---|
| `get_mandate` | none | Vault address/NFT and M-of-N `vault_settings`; `operating` address/NFT and `operating_settings` (session key active or revoked); each rule with hash-verified parameters (from tx metadata per decision 7.6): `token_period_cap` limits, spent and period end; `session_key` expiry slot + POSIX ms, budgets and remaining lifetime headroom; approved payees; `fee_cap`; `ProtocolSettings` pause state and `flow_fee_bps` |
| `get_holdings` | none | Cold vault balances; operating account balances; active `linear_vesting` refill streams (locked, vested claimable now, unvested, `end_time`, `recovery_time`); accrued off-chain flow fee |
| `get_activity` | `since`, `limit` | Rows of Spec 7 (vault, refills, operating spends, owner actions, off-chain rejected attempts) |
| `list_requests`, `get_request` | `status` or `id` | Pending/completed requests for vault M-of-N or `owner`, with intent, failing rule and state |
| `check_mandate` | an action (payment, or stretch swap) | Dry-run verdict with one line per rule (pass/fail, figure compared, headroom left). Nothing signed or stored |
| `explain_rejection` | `attempt_id` or an action | Plain explanation of why an attempt was (or would be) rejected, exact rule and numbers, and valid paths forward (wait for period rollover, run `claim_refill`, submit a vault M-of-N request, or run `request_mandate_change`) |
| `propose_payment` | list of `{ payee_id, asset, amount, invoice_file_or_hash }` | Computes blake2b-256 of invoice bytes, writes `PaymentReceipt` inline datum, applies flow-fee rule, returns verdict (`within_mandate` submits; over balance/cap/budget files a vault Spend request) |
| `claim_refill` | optional `stream_utxo` (default all claimable) | Permissionless `linear_vesting` `Claim` + `refill_gate` withdraw-0 + `operating` `Deposit`; agent key pays tx fee only; returns tx hash and deposited amounts |
| `request_mandate_change` | structured change (add/remove payee, adjust `token_period_cap`, renew/rotate `session_key`, open new refill stream from `vault`, update `floor_settings`) + reason | Always files a request for `owner` / vault M-of-N; never signed by `session_key`. States if a rule swap resets a counter |

**Stretch goal (build step 7, enabled once Spec 2 v2 is built):**

| Tool | Input | Result |
|---|---|---|
| `get_swap_floors` | none | Active `SwapFloors` read from `floor_settings` (optional live Koios pool reserves marked advisory only) |
| `propose_swap` | `pool_id`, `direction`, `amount`, optional `minimum_receive` (defaults to `floor_settings` floor) | Verdict; builds Minswap V2 `SwapExactIn` order to `inbox` with `floor_settings` reference input |
| `sweep_home` | none | Permissionless `inbox` -> `operating` `Deposit` |

### 6.3 Tests
Core: `mcp_payment_within_mandate_submits`, `mcp_payment_over_period_cap_becomes_vault_request`, `mcp_payment_over_session_budget_becomes_vault_request`, `mcp_payment_over_operating_balance_becomes_vault_request`, `mcp_payment_after_expiry_becomes_renewal_request`, `mcp_payment_while_revoked_becomes_renewal_request`, `mcp_payment_while_paused_becomes_owner_request`, `mcp_payment_to_unlisted_payee_is_outside_mandate`, `mcp_claim_refill_deposits_into_operating`, `mcp_explain_rejection_names_failing_rule`, `mcp_mandate_change_is_never_signed_by_session_key`, `mcp_stale_request_is_rebuilt_before_signing`, `mcp_attempt_log_records_every_verdict`, `mcp_results_never_contain_key_material`, `mcp_verdict_matches_chain` (for each rule, local verdict equals Yaci accept/reject).
Stretch: `mcp_swap_below_settings_floor_is_outside_mandate`, `mcp_swap_default_minimum_passes_floor`, `mcp_sweep_home_deposits_into_operating`.

### 6.4 Reused, new and acceptance
Reused: MeshJS, `@contracts-library/meshjs` builders/encoders, MCP SDK, Koios. New: server, typed tool schemas, verdict & rejection explainer, request store, attempt log, flow-fee tracker.
- [ ] Every tool has a typed input and output schema in the repo.
- [ ] Every core test in 6.3 exists; `mcp_verdict_matches_chain` covers at least one accept and one reject per active rule.
- [ ] `.env.example` names the provider key and session-key variable, with no values.
- [ ] `just` recipes start the server against Yaci and against preprod.
