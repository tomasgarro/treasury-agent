## Spec 5 of 7 (v2): Settings (M-of-N configs, protocol pause, flow fee, swap floors)

Status: ready to build (supersedes Spec 5 v1). Written 2026-12-10 against `contracts-library` 0.2.0 (`settings/types.ak`, `settings/spend.ak`, `settings/utils.ak`, `smart_wallet/utils.ak`, `smart_wallet/withdrawal_scripts/fee_cap_logic.ak`).

### What changed from v1
- **AUM fee (`fee_bps_per_year` 0.25%) dropped.** The account is free; replaced by a **flow fee** of about **10 bps (0.1%, estimate)** on agent-executed payouts and swaps, published in `ProtocolSettings`, plus a paid programme mode for grant allocators (off-chain / multi-account reporting tier; no new validator).
- **Clear separation between Cardano tx `fee_cap` and protocol flow fee**, plus explicit handling of Cardano's min-UTxO floor on small flow fees.
- **Settings inventory updated** for the cold/hot split (`vault_settings`, `operating_settings`, `protocol_settings`, and stretch `floor_settings`).

### 5.1 Settings instances (all reuse library `settings`, not `settings_typed`)

`smart_wallet`'s `get_wallet_config` requires `current` to decode strictly as `WalletConfig { members, threshold }`, so wallet configs stay separate from protocol and swap settings.

| Instance | Scope | `current` shape | Authority (`propose` / `apply`) | `apply_delay` | Read on-chain by |
|---|---|---|---|---|---|
| `vault_settings` | One per team | `WalletConfig { members, threshold }` (M-of-N, e.g. 2-of-3) | `owner` | `0` (demo; >0 in prod) | Cold vault `smart_wallet` core on every `Spend` |
| `operating_settings` | One per operating account | `WalletConfig { members, threshold: 1 }` (`owner` key(s) + active `session_key`) | `owner` | `0` (instant key revocation) | Operating account `smart_wallet` core on every `Spend` |
| `protocol_settings` | One per deployment | `ProtocolSettings { paused: Bool, flow_fee_bps: Int, fee_address: Address }` | Operator (Tomas) | `0` (hackathon; stated in README) | `pause_gate` on non-owner `operating` `Spend` |
| `floor_settings` (**stretch, Spec 2 v2**) | One per operating account | `SwapFloors { floors }` | `owner` | `0` | `swap_floor` when a Minswap order output is present |

### 5.2 Owner revocation vs. operator pause

- **Owner's stop (no new code):** `owner` proposes and applies `operating_settings` with `session_key` removed from `members` (2 txs with `apply_delay = 0`). The operating account core (`signed_m_of_n`) rejects the session key from the next block. To stop future refill claims too, `owner` unregisters `refill_gate` (Spec 1.2 v2).
- **Operator's global pause (`pause_gate`, unchanged from v1):**
  - **Parameters:** `wallet` (`Script(operating_hash)`), `wallet_token_name`, `owner`, `settings_policy` (`protocol_settings`), `settings_token_name`. **Data:** `0`.
  - **Publish:** `withdrawal.stateless_data_valid`; `settings_policy` is 28 bytes.
  - **Withdraw:** `Data` is `0` on input and output (`reference_withdraw`). Pass if `owner`-authorized (without reading Settings), **or** `protocol_settings` UTxO is in `reference_inputs` (`get_settings_datum`), `current` decodes as `ProtocolSettings`, and `paused == False`.
  - **Blocks:** every session-key `Spend` on `operating` (payouts, flow-fee settlements, stretch swaps).
  - **Never blocks:** `owner`-authorized `Spend` on `operating`, cold `vault` `Spend`, `Deposit` (including `refill_gate` claims and `inbox` sweeps), `UpdatePermissions`, `Close`, or already-placed Minswap orders.
  - **Invariants:** PAU-1: while `paused == True` or `protocol_settings` is missing/malformed, no non-owner `Spend` on `operating` validates. PAU-2: nothing the operator does to `protocol_settings` can block `owner` or `vault`.

### 5.3 Fees: two distinct fees (clarified for builders and README)

1. **Cardano transaction fee (`tx.fee`), bounded on-chain by library `fee_cap`:**
   - Enforced on every `operating` `Spend` (`tx.fee <= max_fee`), and optionally on `vault`. Stops a compromised session key from burning operating-account ADA as ledger fee.
2. **Protocol flow fee (`flow_fee_bps` in `ProtocolSettings`, default `10` = 0.10% est.):**
   - Applies to agent-executed payouts and swaps; the account itself is free (no AUM fee).
   - **Cardano min-UTxO constraint:** 0.1% of a 50 tADA payout is 0.05 tADA (50,000 lovelace), which is below Cardano's ~1 ADA minimum UTxO and cannot be emitted as a standalone output.
   - **v1 settlement rule (matches decision 5.7 "fee computed off-chain and bounded by the caps"):**
     - `fee_address` is placed on `operating`'s `full_recipient_allow_list` (no invoice receipt datum required for `fee_address` in `recipient_datum_check`).
     - When `floor(amount * flow_fee_bps / 10_000)` meets min-UTxO (e.g. an ADA payout >= 1,000 ADA at 10 bps), the MCP server attaches the fee output to `fee_address` in the same Spend transaction.
     - When it is below min-UTxO (e.g. small demo payouts or native tokens), the MCP server records accrued flow fees off-chain and settles them to `fee_address` once accrued value meets min-UTxO.
   - **On-chain vs. off-chain:** On-chain enforces that fee outputs can only go to `fee_address` (allow-list) and count against `token_period_cap` and `session_key` budgets, and publishes `flow_fee_bps` and `fee_address` with full change history. That the exact 0.1% is paid is **not** enforced on-chain in v1 (stated plainly in the README).
3. **Grant programme mode (paid tier for allocators):** Off-chain reporting/fleet tier over standard free vault + operating accounts; adds no on-chain contract.

### 5.4 Tests, reuse and acceptance

- Controls: `control_session_spend_when_not_paused`, `control_owner_spend_while_paused`, `control_owner_spend_without_settings_reference`, `control_deposit_and_refill_while_paused`, `control_vault_spend_while_protocol_paused`.
- Attacks (must fail): `paused_account_rejects_action`, `paused_account_rejects_swap_order` (stretch), `pause_gate_missing_settings_reference_rejected`, `pause_gate_fake_settings_without_nft_rejected`, `pause_gate_malformed_settings_rejected`, `pause_gate_data_rewrite_rejected`, `session_revoked_in_settings_rejected`.
- Yaci: pause via `protocol_settings`, verify session Spend fails while `owner` Spend and `vault` Spend pass, unpause, verify session Spend passes.
- Reused: library `settings` validator and MeshJS `launchParts`/`proposeParts`/`applyParts`, `get_settings_datum`, `fee_cap`, `smart_wallet` floor check. New: `pause_gate`, `ProtocolSettings` type, tests, flow-fee calculation.
- [ ] Every test above exists.
- [ ] README lists every Settings instance with policy ID, token name, authority and `apply_delay`.
- [ ] README states plainly that `flow_fee_bps` is an estimate computed off-chain (not enforced on-chain), notes the Cardano min-UTxO threshold for per-tx vs. batched settlement, and states `apply_delay = 0` for the hackathon.
