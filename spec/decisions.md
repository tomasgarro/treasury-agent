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
