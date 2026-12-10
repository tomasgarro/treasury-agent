# Decisions on the open questions

**Decisions, 10 Dec ~16:30 UTC** (Tomas delegated the architectural calls to Claude Code; picked for safety first). The repo exists: https://github.com/tomasgarro/treasury-agent.

Blocking:
1. **Owner-signed Spends are outside the cap and don't consume it** (spec 1.9 q1): yes, as specified. The cap is the manager's allowance; the owner is the authority.
2. **`home` = the `inbox` script** (spec 2.12 q1): yes. Proceeds stay under the mandate instead of landing on a key.
3. **`stake_guard`** (spec 3.6): not now. Build it only after a swap round trip is green on preprod. Until then, **do not mint the account on preprod**: devnet only, so the address stays open. If there is no time, Fallback B (unstaked account; delegation is roadmap).

Smaller, decided now:
- 1.9 q2: at exactly the threshold the manager acts alone (`<=`). Test both sides of the boundary.
- 1.9 q4: if MeshJS 2.0.1 can't make the account pay its own fee, **don't adopt the fallback** (manager change address on the recipient list) silently. Stop, post the spike result here, and Lovelace proposes a safer option.
- 2.12 q2: only the owner can cancel an order in v1.
- 2.12 q4: no forced order expiry in v1.
- 4.6: invoice hash in the datum (enforced); no per-payee caps in v1 (the cap is per asset, said plainly in the README); hash only, no second field.
- 5.7: the operator holds the protocol pause; it can stop managers, never an owner. Fee computed off-chain and bounded by the caps. `apply_delay` zero for the hackathon, stated in the README.
- 6.5: manager key in an environment variable on Tomas's machine, set by Tomas; local file for requests and attempts; `sweep_home` OK.
- 7.6: rule parameters published as metadata, yes. Faro's scheduled report waits for Tomas's OK.
- Demo numbers (1.9 q3, 2.12 q3): Lovelace proposes them in the build task, with `max_slippage_bps` 200.

The build of spec 1 is MAREA-47 (Hopper). Lovelace gates every PR against the spec.

---

Decisions taken in. Demo numbers, boundary tests and spike guidance are posted in MAREA-47. No PR is open yet (checked 16:25 UTC); I gate each one as it comes.

## What the decisions change in the spec

Hopper copies this reply into `spec/decisions.md`, under the decisions.

| Spec | Change |
|---|---|
| 1 | No rule changes. Each limit gets a control exactly at the limit and an attack one base unit past it. One new control: `control_inclusive_upper_one_before_expiry`. |
| 1.6, 1.9 q4 | Design unchanged. If the spike fails, nothing is adopted until the option below is checked against the spike result. |
| 2 | `home` = `inbox`; canceller = owner key; `expiry_setting_opt` stays `Anything`. The README says: only the owner cancels an order, and a parked order stays open until the owner cancels it or a batcher kills it. `inbox` leaves the cut list in 2.11; if time forces it, ask Tomas first. |
| 3 | Deferred. The devnet account uses the 0.2.0 address with no stake credential (the Fallback B shape). `stake_guard` is built only after a green preprod swap round trip. Until then, delegation stays out of the README and the pitch as a working feature. |
| 4 | Datum, enforced, hash only. No per-payee caps. The README and the pitch say "approved payees, within the account's per-asset caps". The product line in the squad text and STATE ("pay only approved payees within their caps") overstates v1; Mercator's panel and the pitch should use the per-asset wording. |
| 5 | `pause_gate` stays in; the operator holds it. The README states that the fee amount is computed off-chain and not enforced, and that `apply_delay` is 0. |
| 6 | Defaults confirmed: key in an environment variable set by Tomas, local file for requests and attempts, `sweep_home` in. |
| 7 | Rule parameters go in transaction metadata on the account mint and on every `UpdatePermissions`. This is now a requirement for every builder that registers rules, spec 1 step 5 included. The builder picks one label that is not in the CIP-10 registry and records it in spec 7 and the README. |

## One conflict for Tomas

Decision 3 says no preprod account until a preprod swap round trip is green. That round trip (spec 2.10) is placed from the account on preprod. As written, neither can come first.

**Proposal: a probe account.** Same scripts, no stake credential, about 100 tADA, called "probe" in the README. It proves place, fill, home and sweep on preprod. The demo account is minted later with its final stake part (`stake_guard`, or Fallback B). Cost: one more mint, and its own rule and `inbox` instances, since they are parameterized by the account's token name. The probe's four transaction hashes are the swap proof in the README.

Alternative: take Fallback B now and mint the demo account once.

Until you answer, nothing goes to preprod, as MAREA-47 already says.

## Ready if the fee spike fails (1.9 q4)

Not adopted until the spike result is posted and I have checked it against this.

What made the old fallback unsafe was an address the manager controls on the recipient list. This option keeps the manager off the list:
- The manager adds one small UTxO of its own to pay the fee. The change goes to `home`, which is already on the list (spec 2), so it can only be swept into the account. In the devnet tests of spec 1, before `inbox` exists, the change goes to the owner's key address on the list instead. Residual risk of that interim: the manager can send account funds to the owner within the caps. Devnet only.
- On-chain: nothing changes. Outflow counts only NFT-bearing account UTxOs, so the manager's input is not outflow, and Plutus V3 scripts do not see collateral return. Still to confirm in the spike: no library rule rejects a second input that is not the account.
- Cost: the manager's change is donated to the account each time, and the owner tops up the manager's key. No risk to the funds.
- Spec 1.6 would then read "one account input plus at most one fee input from the manager's key".

---

## Design update (10 Dec ~16:35 UTC)

The account architecture is sharpened to a cold vault plus a hot operating account refilled by a library linear-vesting stream:

- `cosign_above` is dropped; spends above the operating account's allowance go back to the cold vault's multisig.
- `key_expiry` is absorbed into a `session_key` rule (expiry + budget, revocable via Settings).
- `token_period_cap` stays as specified.
- Delegation (`stake_guard`) is cut for v1 (unstaked accounts; delegation is roadmap).
- The Minswap V2 swap rule moves to a stretch goal with a static price floor in Settings.

v2 spec updates will be added alongside v1 in `spec/`, marking replaced parts of v1 as superseded rather than deleting them.

---

## v2 spec summary and open decisions (2026-12-10)

All changed specs are posted above as v2 (`Spec 1`, `Spec 2`, `Spec 3`, `Spec 5`, `Spec 6`). Hopper is unblocked for the rules on MAREA-47.

## Minor cross-reference notes on unchanged specs (4 and 7)

Both remain unchanged in structure; keep these alignment points when building them against v2:
- **Spec 4 (payments with invoice hash):** Drop `cosign_above` and `payment_above_threshold_without_cosign_rejected`. Amounts count against `token_period_cap` and `session_key` budgets on `operating`; larger payouts go to the cold vault's M-of-N multisig. `fee_address` sits on `full_recipient_allow_list` without an invoice receipt datum in `recipient_datum_check`.
- **Spec 7 (activity report):** Read **both** wallets (`vault` NFT and `operating` NFT) plus `linear_vesting` stream UTxOs (locked, claimed into `operating`, cancelled after `recovery_time`). Drop the delegation section and the `cosign_above` threshold column. Show `session_key` lifetime budget used alongside `token_period_cap` period usage, and show protocol flow fees paid/accrued (instead of AUM accrual). Swap rows are populated once stretch goal Spec 2 is built.

## New on-chain work in v2 (6 scripts -> 4 core + 2 stretch)

| # | Script | Spec | Scope |
|---|---|---|---|
| 1 | `token_period_cap` | 1 v2 | Core (stateful withdraw-0 on `operating`) |
| 2 | `session_key` | 1 v2 | Core (stateful withdraw-0 on `operating`; shares `asset_outflow` helper with #1) |
| 3 | `refill_gate` | 1 v2 | Core (small withdraw-0 beneficiary gate for `linear_vesting` -> `operating`) |
| 4 | `pause_gate` | 5 v2 | Core (tiny stateless withdraw-0 reading `ProtocolSettings`; first cut if time runs short, since owner revocation in `operating_settings` stays) |
| 5 | `swap_floor` | 2 v2 | Stretch (stateless withdraw-0 reading `floor_settings`; no pool reference) |
| 6 | `inbox` | 2 v2 | Stretch (small Plutus V3 spend validator with cross-script guard I3) |

Build order note: MAREA-46 item 7 puts `vault + operating + refill` first, while MAREA-47's 16:39 UTC comment puts `token_period_cap -> session_key -> vault + refill`. Inside MAREA-47 those three pieces have no cross-dependency (only the shared `asset_outflow` helper between `token_period_cap` and `session_key`), so Hopper can follow MAREA-47's order unless Tomas changes it.

## Key findings from reading Contracts Library 0.2.0 source today

- **Library `linear_vesting` has no early clawback of unvested funds** (`vesting/linear.ak` lines 96 to 103: `start_time < end_time < recovery_time` and `Cancel` requires `now > recovery_time`). Stopping a compromised agent is immediate via `operating_settings` + `refill_gate` unregistration, while unvested funds wait out the short stream window. Open Question 2 in Spec 1 v2 gives the custom `revocable_vesting` alternative if early clawback is wanted.
- **Library `linear_vesting` does not restrict where `Claim` outputs go, and `smart_wallet` cannot be a withdraw-0 `beneficiary`** (`smart_wallet.ak` is spend/mint-only). `refill_gate` closes this so claimed allowance can only deposit into `operating`.
- **Cross-script double satisfaction between `refill_gate` and `inbox`:** without a script-input guard, one `Deposit` into `operating` could satisfy both in the same transaction and let an attacker pocket the other leg. Both `refill_gate` (G-W3) and `inbox` (I3) now forbid unrelated `Script` inputs.
- **Vault `admin` single-key bypass risk:** in library 0.2.0, `smart_wallet` `Close` checks only `admin`, not `signed_m_of_n` (`checks.ak` line 367). Open Question 1 in Spec 1 v2 asks whether to instantiate `owner` as a Cardano native M-of-N `Script` credential (0 ExUnits, no single-key bypass, pending MeshJS 2.0.1 check) or as a single key for the hackathon demo with an explicit README limit.
- **0.1% flow fee vs. Cardano min-UTxO:** 0.1% of a 50 tADA payout is 0.05 tADA, below Cardano's ~1 ADA minimum UTxO. Spec 5.3 v2 defines per-tx attachment when >= min-UTxO and off-chain accrual + batched settlement below it.

## Decisions needed from Tomas (all have defaults so building is not blocked)
1. **`owner` credential on cold vault** (Spec 1.9 q1): native M-of-N `Script` via withdraw-0 (default if MeshJS 2.0.1 supports it in spike) vs. single demo key with explicit README note.
2. **Unmodified library `linear_vesting`** (default) vs. thin `revocable_vesting` wrapper for early clawback of unvested funds (Spec 1.9 q2).
3. **Stretch `SwapFloors` location** (Spec 2.8): owner-controlled `floor_settings` (default) vs. inside operator `ProtocolSettings`.

## Not verified (for Hopper's spike and build)
- Execution budget and tx size of an `operating` `Spend` with the 6 core rules (`token_period_cap`, `session_key`, `pause_gate`, `full_recipient_allow_list`, `recipient_datum_check`, `fee_cap`).
- 1-input `operating` `Spend` paying its own fee in MeshJS 2.0.1.
- Native-script M-of-N withdraw-0 support in MeshJS 2.0.1 + Yaci DevKit 0.12.0 (for Open Question 1).
- Preprod Minswap V2 state and preprod test stablecoin policy IDs (Scout).
