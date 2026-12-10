## Spec 3 of 7 (v2): delegation (cut for hackathon v1)

Status: **cut this week; roadmap only** (supersedes Spec 3 v1). Decided by Tomas 2026-12-10 ~16:35 UTC.

### What changed from v1
- `stake_guard` is **not built** for the hackathon.
- Both the cold vault and the hot operating account are **unstaked** (no stake credential, the `@contracts-library/meshjs` 0.2.0 default `smartWalletScriptAddress`).
- This resolves the earlier preprod-address conflict: there is no stake credential waiting on a swap round trip. (Devnet-only remains in force until Tomas authorizes preprod.)
- No custom mint output part, no `propose_delegation` MCP tool, no delegation tab/section in v1 UI or activity report, and no "approved pools" claim in the README or pitch (listed under Roadmap only).

### Kept for roadmap reference
The v1 source findings (`smart_wallet.ak`, `docs/smart-wallet/spec.md` §4, stdlib v4.0.0 `cardano/certificate.ak`) remain valid for post-hackathon work: `smart_wallet` is spend/mint-only and its stake credential is outside its authorization model, so any future policy-gated delegation must be a dedicated stake-credential script (`stake_guard`) set at mint.
