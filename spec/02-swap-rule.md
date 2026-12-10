> **Superseded** (2026-12-10) by [`02-swap-rule-v2.md`](02-swap-rule-v2.md): Spec 2 v2 (stretch goal, static price floor in Settings, `inbox` cross-script guard). Retained for history.

## Spec 2 of 7: the swap rule (Minswap V2 orders, proceeds home, price floor)

Status: ready to build. Written 2026-12-10. Library facts as in spec 1. Minswap facts were read today in `minswap/minswap-dex-v2` main @ `c3293ad` (`lib/amm_dex_v2/types.ak`, `order_validation.ak`, `utils.ak`, `math.ak`, `validators/order_validator.ak`, `amm-v2-docs/amm-v2-specs.md`). Preprod hashes and batcher activity come from the 7 Dec notes (`dex_orders_preprod.md`) and are **not re-checked today**.

### 2.1 Flow

1. **Place.** A manager Spend creates one output at the Minswap order address with an inline `OrderDatum`. Creating an output runs no Minswap script, so this transaction runs Plutus V3 scripts only.
2. **Fill.** Minswap's batcher pays the proceeds to `success_receiver`.
3. **Home.** `success_receiver` and `refund_receiver` are both `home`, a small new script (`inbox`) that can only be emptied into the account through a wallet `Deposit`.
4. **Refunds.** A batcher kill or an expired-order cancel pays `refund_receiver`, also `home`. An owner cancel is signed by the owner's key.

### 2.2 Facts this design rests on (read in source)

| Fact | Consequence |
|---|---|
| A fill requires `minimum_receive > 0` and `amount_out >= minimum_receive`. `amount_out = (10000 - fee) * in * reserve_out / (10000 * reserve_in + (10000 - fee) * in)`, using the reserves stored in the pool datum. | Whatever floor we force on `minimum_receive` at placement holds at fill, or the order does not fill. |
| The fill output must go to `success_receiver`, with value exactly order value minus batcher fee minus amount in plus amount out. For a script receiver the output datum must match the receiver-datum field; `EODNoDatum` means no datum. | Leftover value comes home. `home` must accept UTxOs with no datum, so it must be Plutus V3. |
| `CancelOrderByOwner` checks only the canceller's authorization. Nothing constrains the outputs. | Whoever is canceller can take the order's funds. |
| `OAMSpendScript(h)` is satisfied by **any input** at script `h`. The account's `Deposit` redeemer needs no signature. | **`canceller = OAMSpendScript(account)` lets anyone cancel and take the funds** by adding a no-op deposit. The 7 Dec notes proposed it; do not use it. |
| An NFT-less output at the account's credential is unspendable forever (wallet spec). | Receivers must never be the account's own address. |
| A legitimate pool UTxO holds one pool NFT (`pool_auth_policy`, `MSP`); its datum stores `asset_a`, `asset_b`, `reserve_a`, `reserve_b` and the base fee numerators. Anyone can create a pool for a new pair, and a pool asset can itself be an LP token. | Authenticate the pool reference by the NFT **and** by the asset pair in its datum, not by LP tokens alone. |

### 2.3 Who enforces what

| Requirement | Enforced by | Kind |
|---|---|---|
| Funds leave only to the order address, `home` and approved payees | `full_recipient_allow_list` | library, configuration |
| Canceller, both receivers, no receiver datums, allowed pools, order type, batcher fee | `recipient_datum_check`, rule keyed on the order script credential | library, configuration |
| Minimum receive against a price floor and against the pool; fixed amount; one order per transaction; order funded | `swap_floor` | **new rule** |
| Proceeds and refunds re-enter the account | `inbox` | **new validator** |
| Size per transaction and per period | `cosign_above`, `token_period_cap` (spec 1): a swap is outflow of the asset sold, plus ADA for batcher fee and deposit | spec 1 |

**Why the full-address list and not `payment_staking_allow_list`:** in 0.2.0 a non-empty staking list rejects every output that has no stake credential, and the Minswap order address we pay is the enterprise one, with no stake part. With an empty staking list, any stake credential may be attached to the order or to a payee. The full-address list pins each address exactly.

### 2.4 `recipient_datum_check` configuration for the order credential

| `OrderDatum` field | Check |
|---|---|
| `canceller` | `Equals(OAMSignature(owner key hash))` |
| `refund_receiver` | `Equals(home address)` |
| `refund_receiver_datum` | `Equals(EODNoDatum)` |
| `success_receiver` | `Equals(home address)` |
| `success_receiver_datum` | `Equals(EODNoDatum)` |
| `lp_asset` | `OneOf(the allowed pools' LP assets)` |
| `step` | Constructor 0 (`SwapExactIn`) with fields: direction `Anything`; amount option constructor 0 (`SAOSpecificAmount`) holding an integer >= 1; `minimum_receive` integer >= 1; `killable` `Equals(True)` |
| `max_batcher_fee` | `IntBetween(0, 2_000_000)` |
| `expiry_setting_opt` | `Anything`. The pair inside is encoded as a list, which `DataCheck` cannot inspect |

`killable = True` so a batcher can refund an order that misses its minimum. The same `recipient_datum_check` instance later carries the payee receipt rules (spec 4).

### 2.5 `swap_floor` (stateless, new)

**Parameters:** `wallet`, `wallet_token_name`, `order_script` (Minswap order validator hash), `pool_auth_policy` (Minswap's authen policy: pool NFT and LP tokens), `max_slippage_bps`, `floors: List<SwapFloor { lp_name, asset_a, asset_b, a_to_b, num, den }>`. One line per pool and direction. `num / den` is the least amount of the asset bought per unit of the asset sold, in base units. **Data:** `0`. No owner branch: order shape binds the owner too.

| # | Check | Where |
|---|---|---|
| P1 | `0 <= max_slippage_bps < 10000`; `floors` not empty; no two lines with the same `(lp_name, a_to_b)`; `num >= 0`, `den > 0`; both hashes are 28 bytes | publish (register) |
| P2 | `withdrawal.stateless_data_valid` | publish (register) |
| S1 | `Data` is `0` on input and output (`reference_withdraw`) | withdraw |
| S2 | Take every output whose payment credential is `order_script`. None: pass. More than one: fail | withdraw |
| S3 | Its datum is inline and decodes as Minswap's `OrderDatum`. A datum hash or no datum fails | withdraw |
| S4 | `step` is `SwapExactIn` with `SAOSpecificAmount(amount)`, `amount > 0`, `minimum_receive > 0`. Every other step and `SAOAll` fail | withdraw |
| S5 | `lp_asset.policy == pool_auth_policy` and a line exists for `(lp_asset.name, direction)` | withdraw |
| S6 | Static floor: `minimum_receive * den >= amount * num` | withdraw |
| S7 | Some reference input holds exactly 1 of (`pool_auth_policy`, `MSP`) and at least 1 of (`pool_auth_policy`, `lp_name`), carries an inline `PoolDatum`, and that datum's `asset_a` and `asset_b` equal the line's | withdraw |
| S8 | Pool floor: with reserves and base fee taken by direction from that datum, `expected` = Minswap's `calculate_amount_out`; require `minimum_receive * 10000 >= expected * (10000 - max_slippage_bps)` | withdraw |
| S9 | The order output holds at least `amount` of the asset sold | withdraw |

It iterates outputs itself because it needs each order's value; the library hook `payout_datums_valid` passes only address and datum.

**Invariants:** SWP-1: every Minswap order created by a Spend of this account is a fixed-amount `SwapExactIn` on a listed pool and direction, with `minimum_receive` at or above both floors as of the pool state the transaction references. SWP-2: at most one such order per transaction. SWP-3: `Data` stays `0`.

### 2.6 `inbox` (spend validator, new, Plutus V3)

**Parameters:** `wallet_hash`, `wallet_token_name`, `owner`. Datum and redeemer are ignored; UTxOs with no datum are spendable.

| # | Check |
|---|---|
| I1 | Owner-authorized: pass. This is the rescue path, the only one once the account is closed |
| I2 | Otherwise: there is an NFT-bearing account input and an NFT-bearing account output. `total` = the summed value of **all** inputs at this script's own credential. For every asset in (account input value + `total`), the account output holds at least that quantity |

A wallet `Spend` cannot satisfy I2 (its continuation is a subset), so in practice the account is consumed with `Deposit`, and the core's own deposit checks apply. Summing all inbox inputs closes double satisfaction. The sweeper pays the fee from its own key and cannot take anything, ADA included.

**Invariants:** INB-1: without owner authorization, spending inbox UTxOs grows the account's NFT-bearing UTxO by at least everything they held. INB-2: an inbox UTxO never pays the party that sweeps it.

**Stated limits:** sweeping is permissionless; assets bought must be on the account's deposit allow-list or the sweep fails (owner rescue remains); a sweep competes for the single account UTxO.

### 2.7 What can and cannot be checked on-chain

| Can | Cannot |
|---|---|
| Every field of the order datum, and how `minimum_receive` relates to the amount sold | The price actually obtained beyond `minimum_receive`; that is Minswap's validator at fill time |
| That the pool state used is the live one: a reference input must be unspent when the transaction is validated | A fair market price. There is no oracle; pool reserves can be moved within a block |
| That the pool UTxO is Minswap's own, by pool NFT and asset pair | That a batcher will fill, or when. Preprod's batcher is Minswap's |
| That proceeds, leftovers and kill or expiry refunds can only land at `home`, and from there only in the account | The batch's dynamic fee. S8 uses the base fee, so `max_slippage_bps` must leave room for it |
| Size per transaction and per period | That an order gets filled. A manager can park up to the capped amount in orders priced too high; the owner cancels them |

The pool floor (S8) stops absent, stale or zero minimums. It does **not** stop a manager who first moves the pool with its own capital. The static floor (S6), the cap and the co-sign threshold bound that loss. The README should say this in these words.

### 2.8 Tests

| Kind | Names |
|---|---|
| `swap_floor` controls | `control_swap_at_floor`, `control_no_order_output_needs_no_pool`, `order_datum_fixture_decodes`, `pool_datum_fixture_decodes` (both fixtures are real preprod datums), `expected_out_matches_minswap_vector` (25434557769208, 413300185707175, 1000000000, fee 30 gives 16200168971, Minswap's own test) |
| `swap_floor` attacks | `swap_below_min_price_rejected`, `swap_below_pool_floor_rejected`, `swap_min_receive_zero_rejected`, `swap_without_pool_reference_rejected`, `swap_fake_pool_without_nft_rejected`, `swap_other_pool_same_lp_token_rejected` (pool NFT present, different asset pair), `swap_pool_datum_hash_rejected`, `swap_unlisted_pool_rejected`, `swap_unlisted_direction_rejected`, `swap_step_not_exact_in_rejected`, `swap_amount_all_option_rejected`, `swap_order_datum_hash_rejected`, `swap_order_no_datum_rejected`, `swap_two_orders_in_one_tx_rejected`, `swap_order_underfunded_rejected`, `swap_data_rewrite_rejected`, `swap_publish_rejects_bad_floors` |
| `swap_floor` property | `prop_swap_floor` (labels accepted, below-static, below-pool) |
| Composed set, core plus all rules on one transaction | `adv_honest_swap_order` (control), `proceeds_to_other_address_rejected`, `refund_to_other_address_rejected`, `canceller_not_owner_rejected`, `canceller_spend_script_account_rejected`, `receiver_is_account_address_rejected`, `receiver_datum_not_none_rejected`, `batcher_fee_over_max_rejected`, `order_address_restaked_rejected`, `payout_to_unlisted_address_rejected`, `manager_self_payment_rejected`, `swap_over_period_cap_rejected` |
| `inbox` | `control_sweep_into_account`, `control_owner_rescue_after_close`, `inbox_sweep_to_other_address_rejected`, `inbox_partial_sweep_rejected`, `inbox_two_utxos_counted_once_rejected`, `inbox_sweep_with_account_spend_rejected`, `inbox_sweep_without_account_rejected`, `inbox_decoy_account_output_without_nft_rejected`, `inbox_sweeper_cannot_skim_ada`, `inbox_non_owner_rescue_rejected` |
| Devnet and preprod | `e2e_inbox_spends_datumless_utxo` (Yaci); preprod: place from the account, batcher fill, proceeds at `home`, sweep by `Deposit`, with the four transaction hashes in the README |

### 2.9 Reused and new

| Reused (name it) | New |
|---|---|
| `full_recipient_allow_list`, `recipient_datum_check` and its `DataCheck` language, `reference_publish`, `reference_withdraw`, `authorization.is_authorized`, wallet `Deposit`, `asset_deposit_allow_list`; Minswap V2's deployed order contract, its datum layouts and its `calculate_amount_out` formula (Minswap, credited) | `swap_floor`, `inbox`, the order and pool datum types as declared in this repo, their tests, the MeshJS order and sweep builders |

### 2.10 Acceptance criteria

- [ ] `swap_floor` and `inbox` are thin validators over logic modules; `swap_floor` has `else(_) { fail }`.
- [ ] Every test in 2.8 exists; each attack has a control; every property label is reached.
- [ ] Both datum fixtures are fetched from preprod through Koios and committed with their transaction hashes.
- [ ] The preprod values of `order_script`, the order address and `pool_auth_policy` are read from `@minswap/sdk` on build day and listed in the README.
- [ ] One full preprod round trip is recorded (place, fill, home, sweep).
- [ ] The README states the two "cannot" items on price in 2.7.
- [ ] No configuration anywhere sets `canceller` to `OAMSpendScript` of the account.

### 2.11 If something must go

Cut S7 and S8 (the pool reference) first and keep S6. The static floor alone still refuses zero or absent minimums and needs no reference input, no pool datum type and no pool authentication. What is lost: the floor no longer follows the market, so the owner must maintain it. Cut `inbox` second: `home` becomes the owner's key address with no other change, but proceeds then leave the account and the manager cannot trade them again.

### 2.12 Open questions for Tomas

1. **`home` = the `inbox` script** (default) or the owner's key address? See 2.11 for the trade.
2. **Only the owner can cancel an order in v1** (canceller = owner key). A manager cancel that cannot redirect funds needs one more small script. Leave it out?
3. **Pools, directions and floors for the demo.** On 7 Dec the liquid preprod pool was ADA/tMIN; test stablecoins are still Scout's open item. Suggested `max_slippage_bps`: 200.
4. **Should an order be forced to carry an expiry**, so a parked order can be refunded by anyone after a deadline? It needs a typed check in `swap_floor` plus an off-chain cancel that runs Minswap's V2 script. Default: not in v1.
