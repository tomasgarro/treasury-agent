> **Superseded** (2026-12-10) by section 1.6 of [`01-caps-and-keys-v2.md`](01-caps-and-keys-v2.md) (v2 demo numbers for vault, operating account, refill stream, `token_period_cap`, and `session_key`). Retained for history.

## Demo numbers for the mandate (Lovelace, 10 Dec)

Asked for in the decisions comment on MAREA-46 (spec 1.9 q3, 2.12 q3). Units as in spec 1: ms and base units. Tomas can change any number; none of them changes code.

### Spec 1 rules (this issue)

| Parameter | Value | Why |
|---|---|---|
| `interval` | `3_600_000` (1 hour) | A rollover fits in a recorded demo. The README says a real treasury would use 1 to 30 days. |
| ADA line, cap `max` | `300_000_000` (300 tADA) | Fee, min-ADA and Minswap's 2 tADA batcher fee all count on this line, so it must sit well above one action. |
| ADA line, `cosign_above` | `100_000_000` (100 tADA) | A 50 tADA swap passes alone; a 120 tADA payment needs the owner; three 100 tADA actions in one hour hit the cap. |
| tMIN line, cap `max` | `20_000_000_000` (20,000 tMIN) | Room to sell back several buys in one period. |
| tMIN line, `cosign_above` | `5_000_000_000` (5,000 tMIN) | About 59 tADA at the 7 Dec price, so selling back one 50 tADA buy passes alone. |
| USDM and USDCx lines | cap `1_000_000_000`, threshold `250_000_000` | Unit-test fixtures only, with made-up policy IDs, until Scout finds them on preprod. 6 decimals assumed, not verified. Not in the devnet or preprod account. |
| `key_expiry.expires_at` | `1_797_184_800_000` (2026-12-13 18:00 UTC), preprod demo | The key dies at the hard stop. On devnet the test takes it from the devnet clock: one live instance at now + 1 hour, one expired instance at now - 1 minute (P1 allows a past value). |
| `fee_cap` | Fee of the full-set Spend measured in spike (b), times 2, rounded up to whole tADA | No number before the spike. |
| Account funding | 1,000 tADA | Enough for several capped periods. |

- tMIN on preprod: policy `e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72`, name `MIN` (hex `4d494e`), from the 7 Dec notes. 6 decimals assumed, not verified.
- tMIN does not exist on Yaci. For devnet, mint a throwaway test token with a native-script policy and use the same amounts.
- `limits` and `thresholds` are sorted ascending by `(policy, name)`, ADA first: `[ADA, tMIN]`. Fixtures with made-up policies are sorted by their bytes.

### Spec 2 numbers (for the swap build, recorded here as asked)

| Parameter | Value |
|---|---|
| Pool | Minswap V2 ADA/tMIN on preprod, both directions. LP asset name read from `@minswap/sdk` or Koios on build day |
| `max_slippage_bps` | `200` (decided) |
| Static floor ADA to tMIN | `num 70, den 1`: 70 tMIN units per lovelace, 17.7% under the 7 Dec spot of 85.09 |
| Static floor tMIN to ADA | `num 97, den 10_000`: 0.0097 lovelace per tMIN unit, 17.5% under the 7 Dec spot of 0.011753 |
| `max_batcher_fee` | `IntBetween(0, 2_000_000)`, as in spec 2.4 |
| Demo swap | 50 tADA to tMIN, then about 4,000 tMIN back |
| Protocol settings | `fee_bps_per_year` 25 |

The spot comes from the 7 Dec pool output in `dex_orders_preprod.md` (403,449 tADA and 34,328,534,641,209 tMIN units). Not re-read today. On build day re-read the reserves through Koios; if spot moved more than 10%, re-derive both floors at 17.5% under spot and post them here before writing fixtures.

### Boundary tests (decision 1.9 q2: test both sides)

Every limit gets a control exactly at the limit and an attack one base unit past it:
- Cap: `control_manager_spend_exactly_at_cap` with `base + outflow == max`; `over_period_cap_rejected` with `max + 1`.
- Threshold: `control_manager_alone_at_threshold` with `outflow == max`; `cosign_missing_above_threshold_rejected` with `max + 1`.
- Expiry: `control_exclusive_upper_equal_expiry` and `expiry_inclusive_upper_equal_rejected` (spec 1.3), plus one new control, `control_inclusive_upper_one_before_expiry` (inclusive upper at `expires_at - 1` passes).
- On the ADA line the transaction fee is outflow: build the "exactly at" fixtures with the fee included.

### Spike step 2(a): try this before calling it failed

1. Two passes: build once to learn the fee, then rebuild with the account's continuation output reduced by exactly that fee, so nothing is left over for change. If MeshJS 2.0.1 then adds no payer input and no change output, (a) passes.
2. If it still adds either, stop and post here, as the decisions comment says: the transaction body or MeshJS's error, the extra input or output, and the fee. A safer option is drafted in my reply on MAREA-46; I confirm it against what you post. Nothing is adopted before that.
