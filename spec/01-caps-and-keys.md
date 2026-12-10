> **Superseded** (2026-12-10) by [`01-caps-and-keys-v2.md`](01-caps-and-keys-v2.md): Spec 1 v2 (cold vault, operating account, refill stream, `token_period_cap`, `session_key`; `cosign_above` dropped). Retained for history.

## Spec 1 of 7: caps and keys (`token_period_cap`, `key_expiry`, `cosign_above`)

Status: ready to build. Written 2026-12-10 against the published 0.2.0 release: `contracts-library` main @ `34747a1`, `contracts-library-aiken` tag v0.2.0 @ `1484580`, `@contracts-library/meshjs` 0.2.0, stdlib v4.0.0, Aiken 1.1.24, Plutus V3. The wallet spec is marked Draft, so every hash and builder here is tied to 0.2.0. All library facts below were read in that source today.

### 1.1 Shared model (applies to all seven specs)

| Term | Meaning |
|---|---|
| Account | One library smart wallet: a single UTxO carrying the wallet NFT. `wallet = Script(wallet_hash)`, `wallet_token_name`. |
| Owner | `owner: Credential`, a compile-time parameter of each new rule. Must be the same party as the wallet `admin` and as the propose and apply authority of the account's config Settings. v1 deploys and tests with a key. |
| Manager | The AI manager's key: the other member of the M-of-N floor. Floor = threshold 1 of `[owner key, manager key]`, read by the wallet from its config Settings instance (library `settings` validator, not `settings_typed`). |
| Owner-authorized | `authorization.is_authorized(owner, extra_signatories, withdrawals)` from the library. The rules never read Settings members to learn who the owner is. |
| Manager-alone | Any `Spend` that is not owner-authorized. The rules do not name the manager key, so any future non-owner member is bound the same way. |
| Outflow of asset a | `quantity_of(in, a) - quantity_of(out, a)`, where `in` and `out` are `checks.sum_at_credential` over the transaction inputs and outputs (only NFT-bearing wallet UTxOs count). The core guarantees it is never negative on `Spend`. ADA is the asset `("", "")`; the transaction fee and every output's min-ADA are part of its outflow. |

Two principles the whole mandate follows:

1. **Amounts and time are lifted by the owner's signature. Where funds may go, and in what shape, is not.** The three rules here have an owner branch. The recipient list, datum checks and swap rule (spec 2) bind the owner too; changing them is an `UpdatePermissions`, which is what `request_mandate_change` will produce.
2. **Every parameter is compile-time; nothing security-relevant lives in `Data`.** Stateless rules keep `Data = 0` through `withdrawal.reference_withdraw`. Changing a number means a new script hash, swapped in one `UpdatePermissions` (unregister old, register new).

What the library already gives and we do not rebuild: every listed spender runs on every `Spend` (`withdrawals_invoked`); the continuation keeps address, `depositors` and the `spenders` key set and its value is a subset of the input; state is byte-identical across `Deposit` and `UpdatePermissions`; `reference_publish` rejects any certificate other than register and unregister.

### 1.2 `token_period_cap` (stateful, new)

**Parameters:** `wallet`, `wallet_token_name`, `owner`, `interval` (ms), `limits: List<AssetLimit { policy, name, max }>` with `max` in base units.

**Data:** `CapState { period: Int, spent: List<Int> }`. `spent` has one entry per line of `limits`, same order. Initial state: `period = 0`, all zeros.

| # | Check | Where |
|---|---|---|
| P1 | `interval > 0`; `limits` not empty; strictly ascending by `(policy, name)`, so no duplicates and ADA first; every `max > 0`; no line uses the wallet's own policy | publish (register) |
| P2 | Initial `Data` decodes as `CapState` with `period == 0`, `spent` all zero and `length(spent) == length(limits)` | publish (register) |
| P3 | Register, unregister and "any other certificate fails" are `withdrawal.reference_publish(…, Spender, …)` unchanged | publish |
| W1 | Read `current` with `own_withdrawal_data_in` and `next` with `own_withdrawal_data`, both typed. Missing wallet, NFT or entry fails | withdraw |
| W2 | Owner-authorized: require `next == current`. Nothing else is checked | withdraw |
| W3 | Manager-alone: validity range has finite lower and upper bounds | withdraw |
| W4 | `period = (lower / interval + 1) * interval`. Whole range inside it: `upper <= period` if the upper bound is exclusive, `upper < period` if inclusive. `period > 0` and `period >= current.period` | withdraw |
| W5 | Closed world: every asset with outflow > 0 has a line in `limits` | withdraw |
| W6 | `base = current.spent` if `current.period == period`, else zeros. For each line i: `base[i] + outflow[i] <= max[i]` | withdraw |
| W7 | `next.period == period` and `next.spent` equals the list of `base[i] + outflow[i]` exactly | withdraw |

W3, W4 and the shape of W6 and W7 are the library's `lovelace_spending_period_limit_logic`, kept on purpose. New: any asset, several lines in one instance, the closed world, the owner branch.

**Invariants**
- CAP-1: in any period and for any line, the outflow summed over manager-alone Spends is at most `max`.
- CAP-2: a manager-alone Spend moves no asset that has no line.
- CAP-3: `Data` changes only by W7; an owner-authorized Spend leaves it byte-identical.

**Stated limits:** fixed buckets, so up to 2 x `max` can leave across a period boundary; fixed-length periods only; the admin can reset the counters by removing and re-adding the rule in two transactions or by swapping the instance; the cap counts gross outflow, so swap proceeds returning by `Deposit` do not refund it; without an ADA line the manager cannot act at all, because fee and min-ADA are ADA outflow.

**Tests**

| Kind | Names |
|---|---|
| Publish | `cap_publish_accepts_zero_state`, `cap_publish_rejects_nonzero_state`, `cap_publish_rejects_state_length_mismatch`, `cap_publish_rejects_unsorted_or_duplicate_limits`, `cap_publish_rejects_nonpositive_max`, `cap_publish_rejects_nonpositive_interval`, `cap_unregister_rejected_while_listed` |
| Controls | `control_manager_spend_under_cap`, `control_manager_spend_exactly_at_cap`, `control_rollover_resets_spent`, `control_owner_spend_over_cap_leaves_state` |
| Attacks (must fail) | `over_period_cap_rejected`, `cap_second_tx_same_period_rejected`, `cap_split_across_outputs_counts_total`, `unlisted_asset_outflow_rejected`, `cap_other_name_same_policy_rejected`, `cap_decoy_output_cannot_hide_outflow`, `cap_state_not_advanced_rejected`, `cap_state_length_changed_rejected`, `cap_interval_spanning_periods_rejected`, `cap_historical_period_rejected`, `cap_inclusive_upper_at_period_end_rejected`, `cap_infinite_upper_rejected`, `cap_infinite_lower_rejected`, `cap_owner_spend_cannot_rewrite_state`, `cap_non_owner_signer_is_not_owner`, `cap_rule_for_other_wallet_fails_closed` |
| Properties | `prop_cap_accumulates` (labels within-cap, over-cap), `prop_cap_rollover`, `prop_cap_split_invariant` (same total in k outputs gives the same verdict), `prop_owner_leaves_state` |

### 1.3 `key_expiry` (stateless, new)

**Parameters:** `wallet`, `wallet_token_name`, `owner`, `expires_at` (POSIX ms). Scripts see time, not slots; the off-chain side converts. **Data:** `0`.

| # | Check | Where |
|---|---|---|
| P1 | `expires_at >= 1_000_000_000_000`. This rejects a timestamp given in seconds | publish (register) |
| P2 | `withdrawal.stateless_data_valid` | publish (register) |
| W1 | `Data` is `0` on input and output (`reference_withdraw`) | withdraw |
| W2 | Owner-authorized, **or** the upper bound is finite and `upper <= expires_at` if exclusive, `upper < expires_at` if inclusive. The lower bound is not read | withdraw |

**Invariants:** EXP-1: no Spend without owner authorization validates at or after `expires_at`. EXP-2: `Data` stays `0`.

**Stated limits:** renewal is a new instance swapped by the admin; there is no extension in place. Before expiry this rule constrains nothing. It cannot stop `Deposit`, `UpdatePermissions` or `Close`, which never invoke spender rules.

**Tests:** controls `control_manager_before_expiry`, `control_exclusive_upper_equal_expiry`, `control_owner_after_expiry`, `control_expiry_swapped_in_one_update`. Attacks: `expired_key_rejected`, `expiry_backdated_lower_rejected` (lower before, upper after), `expiry_infinite_upper_rejected`, `expiry_inclusive_upper_equal_rejected`, `expiry_data_rewrite_rejected`, `expiry_non_owner_signer_does_not_unlock`, `expiry_publish_rejects_seconds_timestamp`, `expiry_publish_rejects_nonzero_data`. Property: `prop_expiry` (labels before, after, owner).

### 1.4 `cosign_above` (stateless, new)

**Parameters:** `wallet`, `wallet_token_name`, `owner`, `thresholds: List<AssetLimit>` (same type and validity as `limits`). **Data:** `0`.

| # | Check | Where |
|---|---|---|
| P1 | `thresholds` not empty, strictly ascending, every `max > 0` | publish (register) |
| P2 | `withdrawal.stateless_data_valid` | publish (register) |
| W1 | `Data` is `0` on input and output | withdraw |
| W2 | Owner-authorized, **or** for every line `outflow <= max`. Both branches are one expression in this one rule. At exactly the threshold the manager may act alone; strictly above needs the owner | withdraw |

Open world: an asset with no threshold line is not limited by this rule. The cap's closed world covers it.

**Invariants:** COS-1: a Spend without owner authorization has `outflow <= max` on every line. COS-2: `Data` stays `0`.

**Stated limits:** it has no memory, so it must be deployed together with `token_period_cap`; a threshold above the cap's `max` never triggers (the off-chain config check warns).

**Tests:** controls `control_manager_alone_at_threshold`, `control_owner_cosigned_above_threshold`. Attacks: `cosign_missing_above_threshold_rejected`, `cosign_split_outputs_sum_counted`, `cosign_fee_counts_on_ada_line`, `cosign_non_owner_signer_does_not_unlock`, `cosign_redeemer_ignored`, `cosign_data_rewrite_rejected`, `cosign_decoy_output_cannot_hide_outflow`, `cosign_publish_rejects_bad_thresholds`, `cosign_rule_for_other_wallet_fails_closed`. Property: `prop_cosign` (labels below, above-signed, above-unsigned).

### 1.5 How they compose with the library

| Library part | Effect together with these rules |
|---|---|
| M-of-N floor + config Settings | Threshold 1 of `[owner, manager]`. The owner removes the manager from `members` through Settings to revoke it at once; no new code. |
| `full_recipient_allow_list` | Binds every Spend, owner included. Independent of these rules. It also refuses any Spend carrying a registration certificate, proposal or treasury donation, so rule registration only ever happens in `UpdatePermissions`. |
| `spending_window` | Optional, off by default. It has no owner branch, so it throttles co-signed Spends too. If on, one validity range must satisfy all of: inside one cap period, `upper <= expires_at`, width `<= window`. |
| `fee_cap` | On. The account pays its own fee (1.6), so the fee is already on the ADA line; `fee_cap` stops one transaction from burning that line as fee. |
| `lovelace_spending_limit`, `lovelace_spending_period_limit` | Not used. ADA is a line in our rules. Reason to say in the README: the library limits count lovelace only and have no co-signer branch. |
| `asset_deposit_allow_list` (depositor) | On. It bounds how many distinct assets the account can hold, which bounds the cost of W5 and closes the junk-token deposit surface (library issue #99). |

One adversarial file runs the core `smart_wallet.spend` and every rule on the same transaction, as the library's `adversarial.test.ak` does: `adv_full_set_honest_manager_spend` (control), `adv_cosign_and_cap_block_splitting` (the k-th transaction fails on the cap), `adv_update_cannot_reset_cap_in_one_tx`, `adv_deposit_cannot_touch_rule_data`.

### 1.6 Transaction shape the builder must hit

- **A manager Spend has one input, the account, and the account pays the fee.** The manager's key supplies collateral only. Reason: the recipient list checks every non-wallet output, so a manager change output would need the manager on the approved list, and then the manager could pay itself up to the caps.
- **Rules are attached as reference scripts.** The wallet is 5,780 bytes and each rule 1.7 to 2.5 KB before parameters; the full set inline does not fit in one transaction. `walletSpendParts` in 0.2.0 inlines scripts and builds a single payout, so Spend parts are hand-built with `spend.plutus`, `withdrawal.plutus` with a reference, and `output`.

### 1.7 Reused and new

| Reused (name it in the README) | New |
|---|---|
| Smart wallet validator, `withdrawal.reference_publish`, `reference_withdraw`, `own_withdrawal_data(_in)`, `stateless_data_valid`, `checks.sum_at_credential`, `authorization.is_authorized`, the period arithmetic of `lovelace_spending_period_limit_logic`, `settings`, `fee_cap`, `full_recipient_allow_list`, `asset_deposit_allow_list`, MeshJS register, deregister and invoke parts | `token_period_cap`, `key_expiry`, `cosign_above`: validators, logic modules, tests; `AssetLimit`; their MeshJS constructors, encoders and the reference-script Spend builder |

### 1.8 Acceptance criteria

- [ ] Each rule is a thin validator over a logic module, with `publish`, `withdraw` and `else(_) { fail }`.
- [ ] Every test named above exists; attacks use `fail`, each has a matching control.
- [ ] Every property label is reached (the library's label-coverage check passes).
- [ ] The adversarial file runs the core and all rules on one transaction.
- [ ] No rule reads the redeemer, another rule's `Data`, or Settings members.
- [ ] On Yaci: a manager Spend with the full set has exactly one input and no output outside the approved list; its size and execution units are recorded in the README and are inside the preprod limits.
- [ ] On Yaci: over-cap, expired and above-threshold Spends are rejected at build; the owner-co-signed versions pass.
- [ ] README lists each rule's parameters with units (ms, base units).

### 1.9 Open questions for Tomas

1. **Owner-signed Spends are outside the cap and do not consume it.** The cap is the manager's allowance. Alternative: the cap binds everyone and the owner raises it by swapping the rule. Default if no answer: as specified.
2. **At exactly the threshold the manager acts alone** (`<=`). The library's own limit is strict (`<`). Default: `<=`.
3. **First mandate numbers** for the demo: period length, and cap and threshold per line for ADA, USDM, USDCx. Needed for fixtures, not for the code.
4. **If the builder cannot make the account pay its own fee with MeshJS 2.0.1** (its coin selection adds a payer input and a change output): the fallback is to put the manager's change address on the recipient list and write the residual risk in the README (the manager can pay itself up to the caps). OK as fallback?
