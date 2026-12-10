## Spec 1 of 7 (v2): vault, operating account, refill stream, `token_period_cap` and `session_key`

Status: ready to build (supersedes Spec 1 v1). Written 2026-12-10 against `contracts-library` main @ `34747a1`, `contracts-library-aiken` v0.2.0 @ `1484580`, `@contracts-library/meshjs` 0.2.0, stdlib v4.0.0, Aiken 1.1.24, Plutus V3. All library facts below were verified in that source today (`smart_wallet.ak`, `checks.ak`, `withdrawal.ak`, `authorization.ak`, `vesting/linear.ak`, `docs/smart-wallet/spec.md`, `docs/vesting/spec.md`).

### What changed from v1
- **Cold/hot split replaces `cosign_above`.** The single account splits into a **cold vault** (library `smart_wallet` with an M-of-N floor) and a **hot operating account** (library `smart_wallet` worked by the bounded agent key). Anything larger than the operating account's balance or caps goes back to the cold vault's multisig. `cosign_above` is dropped.
- **Allowance refill stream added.** The cold vault refills the operating account through unmodified library `linear_vesting`, paired with a small new withdraw-0 beneficiary script (`refill_gate`) so claimed funds can only enter the operating account.
- **`session_key` absorbs `key_expiry`.** Adds a cumulative lifetime budget per asset and explicit binding to the session key, revocable through `operating_settings`.
- **`token_period_cap` stays as specified in v1** (with boundary tests on both sides of `<=`).
- **Both wallets are unstaked** (Spec 3 cut; uses the 0.2.0 default address).

### 1.1 Shared model (applies to all v2 specs)

| Term | Meaning |
|---|---|
| Cold vault (`vault`) | Library `smart_wallet` (unstaked). Holds the main treasury behind an M-of-N floor read from `vault_settings` (`WalletConfig { members, threshold }`, e.g. 2-of-3). `spenders`: `fee_cap` (library) only. `depositors`: empty (open funding). |
| Hot operating account (`operating`) | Library `smart_wallet` (unstaked). Holds the working float. Floor read from `operating_settings` (`WalletConfig { members, threshold: 1 }`), where `members` holds the owner key(s) plus the active session key. |
| Owner (`owner`) | `owner: Credential`, compile-time parameter of every new rule and `admin` of both wallets, `locker` of refill streams, and authority on `vault_settings` and `operating_settings`. Checked via `authorization.is_authorized(owner, extra_signatories, withdrawals)`. See Open Question 1 (native M-of-N `Script` vs single key in demo). |
| Session key (`key`) | `VerificationKeyHash` of the bounded bot, AI agent or staff member. Works only `operating`, never `vault`. Revoked immediately by removing `key` from `operating_settings.members`. |
| Owner-authorized | `authorization.is_authorized(owner, extra_signatories, withdrawals)` is true. Bypasses caps, session expiry and budget, and protocol pause without consuming state (Decision 1, unchanged). |
| Session-key Spend | Any `Spend` on `operating` that is not owner-authorized. Bound by every active rule. |
| Outflow of asset `a` | `quantity_of(in, a) - quantity_of(out, a)`, where `in` and `out` are `checks.sum_at_credential` over inputs and outputs (only NFT-bearing wallet UTxOs count). Never negative on `Spend`. ADA is `("", "")`; tx fee and output min-ADA count as ADA outflow. |

Two principles hold across all v2 specs:
1. **Amounts, time and pause are lifted by `owner` authorization. Destination and datum shape rules (`full_recipient_allow_list`, `recipient_datum_check`, `swap_floor`) are not.** Changing those is an `UpdatePermissions` on `operating` (or a direct `Spend` from `vault` by M-of-N).
2. **Parameters are compile-time; only mutable counters live in `Data`.** Stateless rules keep `Data = 0` via `withdrawal.reference_withdraw`.

### 1.2 Refill stream (`linear_vesting` + `refill_gate`, new)

Library `linear_vesting` (`vesting/linear.ak`) checks only `authorization.is_authorized(datum.beneficiary, ...)` and that unvested remainders stay at `linear_vesting`; it does **not** constrain where claimed funds go, and `smart_wallet` has no `withdraw` handler so it cannot be `beneficiary` directly. Setting `beneficiary` to the agent key would let the agent claim straight to its own address and bypass every rule. Therefore `beneficiary = Script(refill_gate_hash)`.

**Stream creation:** The cold vault's M-of-N quorum runs a `Spend` on `vault` creating an output at unmodified library `linear_vesting` with inline `VestingDatum { beneficiary: Script(refill_gate_hash), locker: owner, vesting, start_time, end_time, recovery_time }` (`start_time < end_time < recovery_time`, `vesting` strictly ascending, `total >= 0`, built with `@contracts-library/meshjs` `lockParts`).

**`refill_gate` (standalone withdraw-0 script, new, Plutus V3):** Not listed in `operating`'s `spenders` or `depositors` maps; registered once as a stake credential so `linear_vesting` can invoke it via withdraw-0 on `Claim`.

**Parameters:** `operating_wallet: Credential` (`Script(operating_hash)`), `operating_token_name: AssetName`, `vesting_script: ScriptHash` (library `linear_vesting` hash), `owner: Credential`.

| # | Check | Where |
|---|---|---|
| G-P1 | `RegisterCredential { credential: Script(own_hash), .. }`: `vesting_script` is 28 bytes and `operating_wallet` is `Script(_)` | publish |
| G-P2 | `UnregisterCredential { credential: Script(own_hash), .. }`: `owner`-authorized. Stops third-party DoS by unregistration | publish |
| G-P3 | Any other certificate: fail | publish |
| G-W1 | `expect Script(own_hash) = account` | withdraw |
| G-W2 | **Owner rescue:** if `owner`-authorized, pass. Lets `owner` claim already-vested funds directly back to `vault` (even if `operating` is closed); `linear_vesting` still locks unvested funds | withdraw |
| G-W3 | **Cross-script double-satisfaction guard:** every transaction input whose payment credential is `Script(h)` has `h == operating_hash` or `h == vesting_script`. Key inputs (caller's fee UTxO) are allowed; spending `inbox` or any third script in the same transaction is rejected | withdraw |
| G-W4 | `op_in` and `op_out` (`sum_at_credential` for `operating_wallet`, `operating_token_name`) both carry the `operating` NFT | withdraw |
| G-W5 | `spent_streams` = all inputs at `Script(vesting_script)`. Must be non-empty. Every input in `spent_streams` carries an inline `VestingDatum` with `beneficiary == Script(own_hash)` and `locker == owner` | withdraw |
| G-W6 | `cont_streams` = all outputs at `Script(vesting_script)` whose `(address, datum)` matches some input in `spent_streams`. Require `length(cont_streams) <= length(spent_streams)` (prevents continuation-splitting griefing) | withdraw |
| G-W7 | Let `v_in` = sum of `spent_streams` values and `v_out` = sum of `cont_streams` values. For every asset `(p, n, qty_in)` in `v_in`, let `claimed = max(0, qty_in - quantity_of(v_out, p, n))`; require `quantity_of(op_out, p, n) >= quantity_of(op_in, p, n) + claimed`. Require at least one asset has `claimed > 0` | withdraw |

Because at least one asset has `claimed > 0`, `op_out` strictly grows on that asset, which makes `operating` `Spend` impossible (its continuation must be a subset of input). In practice `operating` runs `Deposit`, so `asset_deposit_allow_list` also runs. Every vested non-ADA asset must be on `operating`'s `asset_deposit_allow_list`.

**Who can stop or change the stream, and what happens to unvested funds:**
- **Who claims:** anyone (permissionless; typically the agent via `claim_refill` or an owner), paying the tx fee from their own key UTxO so 100% of claimed funds enter `operating`.
- **Who changes a stream:** nobody can edit a locked `linear_vesting` datum in place (immutable by library design, `docs/vesting/spec.md` §3.1). To raise the allowance, `vault` M-of-N opens an additional stream (streams compose freely) or deposits directly into `operating`. To lower future allowance, let the current window end and open a smaller stream next.
- **Who stops the stream and what happens to unvested funds:** verified in `vesting/linear.ak` lines 96 to 103, unmodified library `linear_vesting` enforces `start_time < end_time < recovery_time` and forbids `Cancel` until `now > recovery_time`. **Unvested funds cannot be clawed back early** under unmodified library `linear_vesting`. Stopping a compromised agent happens in three steps:
  1. `owner` removes `key` from `operating_settings.members` (immediate in 2 txs with `apply_delay = 0`): the agent can no longer spend anything in `operating`.
  2. `owner` unregisters `refill_gate` (1 tx) or closes `operating`: no third party can claim from the stream.
  3. Unvested funds remain safely locked in `linear_vesting` (unspendable by the agent). As funds vest (or all at once after `end_time`), `owner` claims them straight back to `vault` via G-W2; after `recovery_time`, `owner` (`locker`) can `Cancel` to sweep any remainder back to `vault`.
- **Operational bound:** size each stream to one short allowance window (demo: 1 hour, `recovery_time = end_time + 15 min`; production: e.g. 1 week) so unvested funds at rest stay bounded. See Open Question 2 for the early-clawback alternative.

**Invariants:**
- REF-1: Without `owner` authorization, every asset leaving a refill stream under `Claim` increases `operating`'s NFT-bearing UTxO by at least the claimed amount, and the caller cannot skim any portion.
- REF-2: No refill claim can share a transaction with `inbox` or another spend script to double-count the same deposit.
- REF-3: Only `owner` can unregister `refill_gate` or invoke `Cancel` (strictly after `recovery_time`).

**Tests (vault + refill):**
- Controls: `control_vault_opens_refill_stream`, `control_permissionless_partial_refill_to_operating`, `control_permissionless_full_refill_after_end_time`, `control_owner_rescues_vested_to_vault`, `control_owner_cancels_unclaimed_after_recovery`, `control_owner_unregisters_refill_gate`.
- Attacks (must fail): `refill_claim_to_agent_address_rejected`, `refill_partial_deposit_skimmed_rejected`, `refill_claim_with_operating_spend_rejected`, `refill_claim_without_operating_nft_rejected`, `refill_claim_ahead_of_schedule_rejected`, `refill_claim_before_start_time_rejected`, `refill_early_cancel_before_recovery_rejected`, `refill_non_owner_cancel_rejected`, `refill_non_owner_unregister_gate_rejected`, `refill_fake_stream_different_locker_mixed_rejected`, `refill_continuation_split_griefing_rejected`, `refill_combined_with_other_script_input_rejected`, `vault_single_signer_below_threshold_rejected`, `vault_agent_key_cannot_spend_vault_rejected`.

### 1.3 `token_period_cap` (stateful, new, unchanged from v1)

Applies to `operating`. Bounds the **rate** of spending per fixed period.

**Parameters:** `wallet`, `wallet_token_name`, `owner`, `interval` (ms), `limits: List<AssetLimit { policy, name, max }>` (`max` in base units).
**Data:** `CapState { period: Int, spent: List<Int> }`. Initial state: `period = 0`, all zeros.

| # | Check | Where |
|---|---|---|
| P1 | `interval > 0`; `limits` not empty; strictly ascending by `(policy, name)` (ADA first, no duplicates); every `max > 0`; no line uses the wallet's own policy | publish (register) |
| P2 | Initial `Data` decodes as `CapState` with `period == 0`, `spent` all zero and `length(spent) == length(limits)` | publish (register) |
| P3 | `withdrawal.reference_publish(..., Spender, ...)` unchanged | publish |
| W1 | Read `current` (`own_withdrawal_data_in`) and `next` (`own_withdrawal_data`), typed as `CapState`. Missing wallet, NFT or entry fails | withdraw |
| W2 | `owner`-authorized: require `next == current`. Nothing else checked | withdraw |
| W3 | Session-key branch: validity range has finite lower and upper bounds | withdraw |
| W4 | `period = (lower / interval + 1) * interval`. Whole range inside it: `upper <= period` if exclusive, `upper < period` if inclusive. `period > 0` and `period >= current.period` | withdraw |
| W5 | Closed world: every asset with outflow > 0 has a line in `limits` | withdraw |
| W6 | `base = current.spent` if `current.period == period`, else zeros. For each line `i`: `base[i] + outflow[i] <= max[i]` | withdraw |
| W7 | `next.period == period` and `next.spent` equals `[base[i] + outflow[i]]` exactly | withdraw |

**Invariants:** CAP-1: in any period and line, summed non-owner outflow is at most `max`. CAP-2: no unlisted asset leaves on a non-owner Spend. CAP-3: `CapState` changes only by W7; `owner`-authorized Spends leave it byte-identical.

**Boundary & attack tests:** Same full set as Spec 1.2 v1, with explicit boundary checks: `control_manager_spend_exactly_at_cap` (`base + outflow == max`, fee included on ADA line) and `over_period_cap_rejected` (`max + 1`).

### 1.4 `session_key` (stateful, new; absorbs `key_expiry`, replaces `cosign_above` with the cold/hot split)

Applies to `operating`. Binds one agent/bot/staff key with an **expiry time** and a **cumulative lifetime budget** that never resets across periods, revocable anytime through `operating_settings`.

**Parameters:** `wallet`, `wallet_token_name`, `owner`, `key: VerificationKeyHash`, `expires_at: Int` (POSIX ms; Plutus V3 reads POSIX ms, not slots, so off-chain converts expiry slot to POSIX ms), `budgets: List<AssetLimit>` (same type and validity as `limits`; shares the `asset_outflow` helper module with `token_period_cap`).
**Data:** `SessionState { spent: List<Int> }` (one cumulative total per line of `budgets`, same order). Initial state: all zeros.

| # | Check | Where |
|---|---|---|
| P1 | `expires_at >= 1_000_000_000_000` (rejects seconds or raw slot numbers); `length(key) == 28`; `owner != VerificationKey(key)`; `budgets` not empty, strictly ascending by `(policy, name)` (ADA first), every `max > 0`, no line uses the wallet's own policy | publish (register) |
| P2 | Initial `Data` decodes as `SessionState` with `spent` all zero and `length(spent) == length(budgets)` | publish (register) |
| P3 | `withdrawal.reference_publish(..., Spender, ...)` unchanged | publish |
| W1 | Read `current` (`own_withdrawal_data_in`) and `next` (`own_withdrawal_data`), typed as `SessionState`. Missing wallet, NFT or entry fails | withdraw |
| W2 | `owner`-authorized: require `next == current`. Neither `key`, `expires_at`, nor `budgets` is checked | withdraw |
| W3 | Session-key branch: `list.has(self.extra_signatories, key)`. Even a lone founder key listed in `operating_settings.members` cannot spend the agent's session budget | withdraw |
| W4 | Session-key branch: finite upper bound, `upper <= expires_at` if exclusive, `upper < expires_at` if inclusive. Lower bound is not read | withdraw |
| W5 | Session-key branch: closed world; every asset with outflow > 0 has a line in `budgets` | withdraw |
| W6 | Session-key branch: for each line `i`, `current.spent[i] + outflow[i] <= budgets[i].max` | withdraw |
| W7 | Session-key branch: `next.spent` equals `[current.spent[i] + outflow[i]]` exactly | withdraw |

**Revocation through Settings:** `smart_wallet` core runs `signed_m_of_n` against `operating_settings` on every `Spend`. Removing `key` from `operating_settings.members` (`Propose` + `Apply`, `apply_delay = 0`) revokes `key` immediately with no `UpdatePermissions`. Renewing or rotating to a fresh session (new `expires_at`, `budgets` or `key`) swaps the `session_key` instance in one `UpdatePermissions` (plus updating `operating_settings` if `key` changed).

**Stated limits:** one `session_key` rule per operating account (every spender runs as a conjunction; a team that wants two independent agent keys opens two operating accounts from the same cold vault); gross outflow counts (refills and swap proceeds returning via `Deposit` do not refund the session budget); without an ADA line the key cannot act (fee and min-ADA count on ADA).

**Invariants:**
- SES-1: Without `owner` authorization, only `key` can spend `operating`, and only while `key` is in `operating_settings.members`.
- SES-2: No non-owner Spend validates at or after `expires_at`.
- SES-3: Cumulative outflow across all non-owner Spends for the life of the rule instance is at most `budgets[i].max` per line, and no unlisted asset leaves.
- SES-4: `SessionState` advances only by W7; `owner`-authorized Spends leave it byte-identical.

**Tests (`session_key`):**
- Publish: `session_publish_accepts_zero_state`, `session_publish_rejects_nonzero_state`, `session_publish_rejects_state_length_mismatch`, `session_publish_rejects_seconds_or_slot_timestamp`, `session_publish_rejects_key_equals_owner`, `session_publish_rejects_bad_budgets`, `session_unregister_rejected_while_listed`.
- Controls: `control_session_spend_within_budget_before_expiry`, `control_session_spend_exactly_at_budget` (`max`, fee included on ADA), `control_exclusive_upper_equal_expiry`, `control_inclusive_upper_one_before_expiry` (`expires_at - 1`), `control_owner_after_expiry_and_over_budget_leaves_state`, `control_session_swapped_in_one_update`.
- Attacks (must fail): `expired_key_rejected`, `expiry_backdated_lower_rejected`, `expiry_infinite_upper_rejected`, `expiry_inclusive_upper_equal_rejected`, `session_over_budget_rejected` (`max + 1`), `session_second_tx_exceeding_budget_rejected`, `session_split_across_outputs_counts_total`, `session_fee_counts_on_ada_line`, `session_unlisted_asset_outflow_rejected`, `session_state_not_advanced_rejected`, `session_state_decreased_rejected`, `session_state_length_changed_rejected`, `session_wrong_signer_rejected`, `session_non_owner_signer_does_not_unlock`, `session_owner_cannot_rewrite_state`, `session_decoy_output_cannot_hide_outflow`, `session_rule_for_other_wallet_fails_closed`.
- Properties: `prop_session_accumulates` (labels within-budget, over-budget), `prop_session_expiry` (labels before, after, owner), `prop_session_owner_leaves_state`.

### 1.5 Composition on `operating` and transaction shape

Active spenders on `operating` (core): `token_period_cap`, `session_key`, `pause_gate` (Spec 5), `full_recipient_allow_list`, `recipient_datum_check`, `fee_cap` (6 withdrawal scripts; `swap_floor` is a 7th only if stretch goal Spec 2 is enabled). Active depositor: `asset_deposit_allow_list`.

Composed adversarial suite (core + `operating_settings` + all 6 rules on one tx):
- `adv_full_set_honest_session_spend` (control)
- `adv_session_revoked_in_settings_rejected`
- `adv_session_budget_caps_across_periods` (multiple periods each under `token_period_cap` still fail when cumulative exceeds `session_key` budget)
- `adv_period_cap_blocks_burst_within_session_budget` (single period inside `session_key` budget fails on `token_period_cap`)
- `adv_update_cannot_reset_cap_or_session_in_one_tx`
- `adv_deposit_cannot_touch_rule_data`

**Transaction shape (unchanged from v1 + decision 1.9 q4):** A session-key Spend on `operating` has one input (`operating`) and pays its own fee; the session key supplies collateral only; all rules are attached as reference scripts. If Hopper's MeshJS 2.0.1 spike fails to build a 1-input Spend paying its own fee, stop and post the spike result before adopting any fallback.

### 1.6 Demo numbers (v2, replaces v1 demo numbers)

Units: ms and base units. Tomas can adjust any figure; none changes contract code.

| Parameter | Value | Why |
|---|---|---|
| Cold vault funding | `2_000_000_000` (2,000 tADA) + `50_000_000_000` (50,000 test token / tMIN) | Main treasury behind 2-of-3 M-of-N (`vault_settings`) |
| Refill stream (`linear_vesting`) | `600_000_000` (600 tADA) over `3_600_000` ms (1 hour); `recovery_time = end_time + 900_000` (+15 min) | 10 tADA/min lets a partial claim run within minutes in a live demo |
| Operating initial seed | `100_000_000` (100 tADA) + `10_000_000_000` (10,000 test token / tMIN) | Working float before first claim |
| `token_period_cap.interval` | `3_600_000` (1 hour) | Rollover fits in a recorded demo (README notes 1 to 30 days in production) |
| `token_period_cap` limits | ADA `100_000_000` (100 tADA/h), tMIN `5_000_000_000` (5,000 tMIN/h) | 40 tADA invoice passes; 120 tADA invoice hits cap and escalates to vault |
| `session_key` budgets | ADA `300_000_000` (300 tADA total), tMIN `20_000_000_000` (20,000 tMIN total) | 3 periods of ADA; proves cross-period lifetime cap |
| `session_key.expires_at` | `1_797_184_800_000` (2026-12-13 18:00 UTC) preprod; devnet clock + 1 h / - 1 min in tests | Hard-stop expiry; off-chain shows both slot and UTC |
| `USDM` / `USDCx` | Unit-test fixtures only (made-up policy IDs; cap `250_000_000`, session `1_000_000_000`, 6 decimals assumed, not verified) | Until Scout confirms preprod asset IDs |
| `fee_cap` | Measured full-set Spend fee from spike (b) x 2, rounded up to whole tADA | Bounds Cardano `tx.fee` |

Devnet has no tMIN: mint a throwaway test token under a native script with the same amounts.

### 1.7 Reused and new

| Reused (name in README) | New |
|---|---|
| `smart_wallet` (vault and operating), `settings` (`vault_settings`, `operating_settings`), `linear_vesting` validator and MeshJS `lockParts`/`claimParts`/`cancelParts`, `withdrawal.reference_publish`, `own_withdrawal_data(_in)`, `checks.sum_at_credential`, `authorization.is_authorized`, period arithmetic from `lovelace_spending_period_limit_logic`, `fee_cap`, `full_recipient_allow_list`, `recipient_datum_check`, `asset_deposit_allow_list` | Shared `asset_outflow` helper; `token_period_cap`, `session_key`, `refill_gate` (validators, logic modules, tests); their MeshJS constructors, encoders, reference-script Spend builder and refill claim builder |

### 1.8 Acceptance criteria
- [ ] `token_period_cap`, `session_key` and `refill_gate` are thin validators over logic modules, each with `publish`, `withdraw` and `else(_) { fail }`.
- [ ] Every named test above exists; attacks use `fail` and each has a control; every property label is reached.
- [ ] Adversarial file tests `operating` core + `operating_settings` + all 6 rules on one transaction, and `vault` + `linear_vesting` + `refill_gate` + `operating` end to end.
- [ ] No rule reads the redeemer or another rule's `Data`.
- [ ] On Yaci: full-set Spend on `operating` has 1 input (or approved post-spike shape), size and execution units recorded in the README inside preprod limits.
- [ ] On Yaci: vault opens a refill stream -> partial claim deposits into `operating` -> session key spends within cap -> over-cap, over-session-budget, expired, and revoked-in-Settings Spends all fail -> `owner` Spend succeeds and leaves counters unchanged.
- [ ] Rule parameters are published in transaction metadata on mint and `UpdatePermissions` (decision 7.6).

### 1.9 Open questions for Tomas
1. **`owner` credential for the cold vault (`admin`, `locker`, `vault_settings` auth):** In library 0.2.0, `smart_wallet` `Close` checks only `admin`, not the M-of-N floor. A single-key `admin` can bypass M-of-N by closing the vault. Our new validators already accept any `Credential` (`owner`), so the Aiken code does not change.
   - Option A (no single-key bypass): `owner = Script(native_multisig_hash)` using a Cardano native M-of-N script registered as a stake credential and invoked via withdraw-0 (0 ExUnits, no new Aiken; needs a MeshJS 2.0.1 check).
   - Option B (demo shortcut): `owner = VerificationKey(demo_owner_key)` while `vault` `Spend` enforces 2-of-3 via `vault_settings`, with the README explicitly stating that production uses a multisig/DAO `Script` credential for `admin` and Settings auth.
   - Default: Option A if MeshJS 2.0.1 supports native-script withdraw-0 cleanly in the spike; otherwise Option B with the explicit README note.
2. **Early clawback of unvested refill funds:** Keep unmodified library `linear_vesting` (no early clawback of unvested funds; agent stopped immediately via `operating_settings` + `refill_gate` unregistration; short stream windows), OR wrap `linear.validate_claim` in a thin custom `revocable_vesting` validator so `owner` can claw back unvested funds early to `vault`? Default: **unmodified library `linear_vesting`**.
