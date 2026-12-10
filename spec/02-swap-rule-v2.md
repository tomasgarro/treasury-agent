## Spec 2 of 7 (v2, stretch goal): the swap rule (Minswap V2 orders, static floor in Settings, `inbox`)

Status: stretch goal, build step 7 (supersedes Spec 2 v1). Written 2026-12-10 against `contracts-library` 0.2.0 and `minswap/minswap-dex-v2` main @ `c3293ad`. Preprod hashes and batcher status come from `dex_orders_preprod.md` (2026-12-07) and are not re-checked today.

### What changed from v1
- **Moved to the end as a stretch goal** (after vault/operating/refill, `token_period_cap`, `session_key`, payees, MCP server and panel).
- **Pool reference check (v1 S7/S8) and `max_slippage_bps` are dropped.** No oracle and no on-chain `PoolDatum` decoding or AMM math.
- **Static price floors move from a compile-time parameter into Settings** (`floor_settings`, an owner-controlled library `settings` instance; see Spec 5 v2), so the owner can adjust floors as markets move without running `UpdatePermissions` on the operating account.
- **Cross-script double-satisfaction guard added to `inbox` (I3)** so an `inbox` sweep can never share a transaction with a `refill_gate` claim to count the same deposit twice.
- **`canceller` uses `OAMSignature` or `OAMWithdrawScript` matching `owner`** (never `OAMSpendScript(operating)`).

### 2.1 Flow (on the hot operating account)
1. **Place:** A session-key Spend on `operating` creates **one** output at Minswap's V2 order address with an inline `OrderDatum`. Runs Plutus V3 scripts only.
2. **Fill:** Minswap's batcher pays proceeds to `success_receiver = inbox`.
3. **Sweep:** Anyone sweeps `inbox` into `operating` via `Deposit`.
4. **Refunds / cancel:** Batcher kills or expired cancels pay `refund_receiver = inbox`. Owner cancels use `owner` authorization (only the owner can cancel in v1; no forced order expiry in v1; decisions 2.12 q2 and q4).

### 2.2 Who enforces what

| Requirement | Enforced by | Kind |
|---|---|---|
| Funds leave only to approved payees, `fee_address`, Minswap order address and `inbox` | `full_recipient_allow_list` | library, configuration |
| `canceller`, both receivers = `inbox`, `EODNoDatum`, allowed LP assets, `SwapExactIn` with `SAOSpecificAmount` >= 1, `minimum_receive` >= 1, `killable = True`, `max_batcher_fee` in `[0, 2_000_000]`, `expiry_setting_opt = Anything` | `recipient_datum_check` keyed on `order_script` | library, configuration |
| One order per tx; static price floor read from `floor_settings`; order funded | `swap_floor` | **new rule (stretch)** |
| Proceeds and refunds re-enter `operating` | `inbox` | **new validator (stretch)** |
| Rate and lifetime size | `token_period_cap`, `session_key` (Spec 1 v2) | Spec 1 v2 |

`canceller` is `OAMSignature(pkh)` if `owner` is `VerificationKey(pkh)`, or `OAMWithdrawScript(h)` if `owner` is `Script(h)`. Never `OAMSpendScript(operating)` (as found in Minswap source: any input at the account, including a permissionless `Deposit`, would satisfy it and let anyone cancel and steal the order).

### 2.3 `swap_floor` (stateless withdraw-0 rule, new, stretch)

**Parameters:** `wallet` (`Script(operating_hash)`), `wallet_token_name`, `order_script` (Minswap V2 order validator hash), `pool_auth_policy` (Minswap authen policy), `floor_settings_policy`, `floor_settings_token_name`. **Data:** `0`. No owner bypass: order shape and floors bind every Spend on `operating`.

**Type stored in `floor_settings` `current`:** `SwapFloors { floors: List<SwapFloor { lp_name: AssetName, asset_a: AssetClass, asset_b: AssetClass, a_to_b: Bool, num: Int, den: Int }> }`, where `AssetClass { policy: PolicyId, name: AssetName }` and `num / den` is the least units of asset bought per unit of asset sold (base units).

| # | Check | Where |
|---|---|---|
| P1 | `order_script`, `pool_auth_policy` and `floor_settings_policy` are each 28 bytes | publish (register) |
| P2 | `withdrawal.stateless_data_valid` | publish (register) |
| S1 | `Data` is `0` on input and output (`reference_withdraw`) | withdraw |
| S2 | Collect every output whose payment credential is `Script(order_script)`. None: pass (no `floor_settings` reference input needed for ordinary payouts). More than one: fail | withdraw |
| S3 | Single order output carries an inline `OrderDatum` (datum hash or no datum fails) | withdraw |
| S4 | `step` is `SwapExactIn` with `SAOSpecificAmount(amount)`, `amount > 0`, `minimum_receive > 0`. Every other step and `SAOAll` fail | withdraw |
| S5 | Read `SwapFloors` from `reference_inputs` via `get_settings_datum(self, floor_settings_policy, floor_settings_token_name)` (missing, without strict NFT, or malformed fails closed). Require `floors` non-empty, no duplicate `(lp_name, a_to_b)`, and every line has `num > 0` and `den > 0` | withdraw |
| S6 | `lp_asset.policy == pool_auth_policy`, and a line exists in `floors` for `(lp_asset.name, direction)` | withdraw |
| S7 | Static floor: `minimum_receive * den >= amount * num` | withdraw |
| S8 | Order output holds at least `amount` of the asset sold (`asset_a` if `a_to_b`, else `asset_b`) | withdraw |

**Invariants:** SWP-1: every Minswap order placed from `operating` is a fixed-amount `SwapExactIn` on a pool and direction listed in `floor_settings`, funded with at least `amount`, with `minimum_receive` at or above the Settings static floor. SWP-2: at most one order per transaction. SWP-3: `Data` stays `0`.

### 2.4 `inbox` (spend validator, new, Plutus V3, stretch)

**Parameters:** `wallet_hash` (`operating` hash), `wallet_token_name`, `owner`. Datum and redeemer ignored; accepts datumless UTxOs (required because Minswap's `EODNoDatum` produces datumless fill outputs).

| # | Check |
|---|---|
| I1 | `owner`-authorized: pass (rescue path if `operating` is closed) |
| I2 | Otherwise: NFT-bearing `operating` input and output both exist. `total` = summed value of **all** inputs at `Script(own_hash)`. For every asset in (`op_in + total`), `op_out` holds at least that quantity |
| I3 | **Cross-script double-satisfaction guard (new in v2):** on the I2 path, every transaction input with a `Script` payment credential is `Script(wallet_hash)` or `Script(own_hash)`. Prevents combining an `inbox` sweep with a `refill_gate` claim to double-count one deposit |

**Invariants:** INB-1: without `owner` authorization, sweeping `inbox` grows `operating`'s NFT-bearing UTxO by at least everything swept. INB-2: sweeper pays fees from a key UTxO and cannot skim any asset. INB-3: cannot double-satisfy with `refill_gate` or any third spend script.

### 2.5 What can and cannot be checked on-chain

| Can | Cannot |
|---|---|
| Order datum shape, canceller, receivers = `inbox`, `EODNoDatum`, batcher fee cap, one order per tx | Execution price beyond `minimum_receive` (enforced by Minswap at fill time) |
| `minimum_receive` at or above the owner's static floor in `floor_settings` | Live market price (no oracle). If market price rises above the static floor, a compromised agent could set `minimum_receive` down to the static floor; the owner maintains `floor_settings`, and `token_period_cap` + `session_key` bound total loss |
| Proceeds and refunds can only land at `inbox` and sweep into `operating` | Whether or when Minswap's preprod batcher fills an order; a parked order priced too high waits for owner cancel |

The README states the right column plainly.

### 2.6 Tests (updated from v1)

- `swap_floor` controls: `control_swap_at_floor`, `control_no_order_output_needs_no_settings`, `order_datum_fixture_decodes` (real preprod datum fetched via Koios).
- `swap_floor` attacks: `swap_below_min_price_rejected`, `swap_min_receive_zero_rejected`, `swap_missing_floor_settings_rejected`, `swap_fake_floor_settings_without_nft_rejected`, `swap_malformed_floor_settings_rejected`, `swap_duplicate_floor_entry_rejected`, `swap_nonpositive_floor_rejected`, `swap_unlisted_pool_rejected`, `swap_unlisted_direction_rejected`, `swap_step_not_exact_in_rejected`, `swap_amount_all_option_rejected`, `swap_order_datum_hash_rejected`, `swap_order_no_datum_rejected`, `swap_two_orders_in_one_tx_rejected`, `swap_order_underfunded_rejected`, `swap_data_rewrite_rejected`.
- `swap_floor` property: `prop_swap_floor` (labels accepted, below-floor).
- Composed set (core + all rules): `adv_honest_swap_order` (control), `proceeds_to_other_address_rejected`, `refund_to_other_address_rejected`, `canceller_not_owner_rejected`, `canceller_spend_script_account_rejected`, `receiver_is_account_address_rejected`, `receiver_datum_not_none_rejected`, `batcher_fee_over_max_rejected`, `order_address_restaked_rejected`, `payout_to_unlisted_address_rejected`, `swap_over_period_cap_rejected`, `swap_over_session_budget_rejected`.
- `inbox`: all v1 `inbox` tests plus `inbox_combined_with_refill_double_satisfaction_rejected`.
- Devnet / preprod: `e2e_inbox_spends_datumless_utxo` (Yaci); on preprod (if stretch reached): place, fill, `inbox`, sweep, four tx hashes in README.

### 2.7 Demo floors & acceptance criteria

Demo floors (from 2026-12-07 ADA/tMIN pool reserves in `dex_orders_preprod.md`, not re-read today; re-read via Koios on build day and re-derive at ~17.5% under spot if spot moved >10%): ADA->tMIN `num 70, den 1`; tMIN->ADA `num 97, den 10_000`.

- [ ] `swap_floor` and `inbox` are thin validators over logic modules; `swap_floor` has `else(_) { fail }`.
- [ ] Every test in 2.6 exists; every property label is reached.
- [ ] Real preprod `OrderDatum` fixture fetched via Koios and committed with its tx hash.
- [ ] Preprod `order_script`, order address and `pool_auth_policy` read from `@minswap/sdk` on build day and listed in README.
- [ ] README states the "Cannot" column of 2.5 and that only the owner cancels an order.
- [ ] No configuration sets `canceller` to `OAMSpendScript` of `operating`.

### 2.8 Open question for Tomas
- **Where do `SwapFloors` live?** Default: dedicated per-account `floor_settings` (owner-controlled library `settings` instance), so the protocol operator cannot weaken a team's floor. Alternative: inside operator-controlled `ProtocolSettings` (one fewer Settings NFT in the demo, with the operator trust assumption stated in the README).
