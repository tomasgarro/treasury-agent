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
