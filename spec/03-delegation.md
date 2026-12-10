> **Superseded** (2026-12-10) by [`03-delegation-v2.md`](03-delegation-v2.md): Spec 3 v2 (delegation cut for v1; unstaked accounts). Retained for history.

## Spec 3 of 7: the delegation rule

Status: findings are firm; the design needs one decision from Tomas (3.6) before it is built. Sources as in spec 1, plus Aiken stdlib v4.0.0 `cardano/certificate.ak`, read 2026-12-10.

### 3.1 The two questions

| Question | Answer | Source |
|---|---|---|
| Can the library smart wallet delegate its stake? | Not by itself. The wallet validator has only `spend` and `mint` handlers and fails on everything else, so it can never witness a certificate. The account **address** can carry any stake credential, chosen at mint and kept by every transition: "it is outside the authorization model". Whoever controls that credential delegates. `@contracts-library/meshjs` 0.2.0 mints the account with **no** stake credential. | wallet spec §4; `smart_wallet.ak`; `mint.ak` (only the payment credential is checked); `smartWalletScriptAddress` |
| Can a withdrawal rule see certificates? | Yes, a rule can read the transaction's certificates (the library's `hidden_outflow_logic` does). But a rule runs only when the wallet is spent with `Spend`, and a delegation certificate needs only the stake credential's own witness. A rule cannot force itself into a delegation transaction. | `withdrawals_invoked` in `checks.ak`; ledger rules |

So the delegation rule cannot be a withdrawal rule. It has to **be the stake credential**: a script with a `publish` handler, set as the stake part of the account address at mint.

### 3.2 `stake_guard` (new script, the account's stake credential)

**Parameters:** `wallet_hash`, `wallet_token_name`, `owner`, `pools: List<StakePoolId>`.

| # | Certificate or purpose | Check |
|---|---|---|
| G1 | `RegisterCredential` for itself | Owner-authorized |
| G2 | `DelegateCredential` to `DelegateBlockProduction { stake_pool }` | Owner-authorized (any pool), **or** `stake_pool` is in `pools` **and** the account's NFT-bearing UTxO is an input of this transaction spent with the wallet redeemer `Spend` (read from the transaction's redeemers) |
| G3 | `DelegateVote` or `DelegateBoth` | Owner-authorized only. Voting power stays with the owner |
| G4 | `UnregisterCredential` for itself | Owner-authorized |
| G5 | Any other certificate, including `RegisterAndDelegateCredential` | Fail |
| G6 | Reward withdrawal (`withdraw`) | Owner-authorized only in v1 |
| G7 | Every other purpose | Fail |

G2 makes a manager delegation ride on a real wallet `Spend`. That brings the floor signature, `key_expiry`, `pause_gate` and the caps with it, with no copy of their logic here. A `Deposit` does not count, because it needs no signature.

**Invariants:** DEL-1: without owner authorization, the account's stake is delegated only to a pool in `pools`, and only in a transaction that passes the whole mandate. DEL-2: without owner authorization there is no vote delegation, no unregistration and no reward withdrawal.

**Stated limits**
- The stake credential is fixed at mint, so `pools` is fixed for the life of the account. The owner can still delegate anywhere itself. Changing the manager's list means a new account.
- The account must be minted with a hand-built output part, because the 0.2.0 mint builder always uses the stake-less address. On-chain this is allowed.
- Rewards cannot be shown this week: preprod epochs are 5 days and the first rewards arrive several epochs after delegation (from memory, not re-checked). The certificate and the delegated pool are visible at once.
- From memory, not re-checked: reward withdrawals now require a vote delegation, so the owner sets one (G3) before the first withdrawal.

### 3.3 Tests

Controls: `control_manager_delegates_to_listed_pool`, `control_owner_delegates_to_any_pool`, `control_owner_registers_and_unregisters`. Attacks: `delegation_to_unlisted_pool_rejected`, `delegation_without_account_spend_rejected`, `delegation_with_account_deposit_rejected`, `delegation_with_decoy_account_input_rejected` (no NFT), `vote_delegation_by_manager_rejected`, `register_and_delegate_certificate_rejected`, `unregister_by_manager_rejected`, `reward_withdrawal_by_manager_rejected`. Composed with the core and rules: `delegation_after_key_expiry_rejected`, `paused_account_rejects_delegation`. Preprod: one delegation by the manager to a listed pool, hash in the README, pool read back through Koios.

### 3.4 Reused and new

Reused: the wallet's mint, which accepts any stake credential; `authorization.is_authorized`; the whole rule set through G2. New: `stake_guard`, its tests, the custom mint output part.

### 3.5 Acceptance criteria

- [ ] The account address in the README shows the `stake_guard` hash as its stake part.
- [ ] Every test in 3.3 exists, each attack with a control.
- [ ] The two "from memory" items in 3.2 are checked on preprod or against the ledger docs and the README states the result.

### 3.6 Open question for Tomas, with the fallback

**Build `stake_guard`, or fall back?** It is one small script, about eleven tests and a custom mint part, and it changes the account address, so it must be decided **before the account is first minted on preprod**.

- Fallback A: the stake part is the owner's key. The owner delegates by hand; `propose_delegation` only files a request. No on-chain rule, and the "approved pools" claim leaves the pitch.
- Fallback B: no stake credential (the 0.2.0 default). The account is unstaked; delegation is roadmap.

My recommendation: build it only after the swap round trip is green on preprod. Of the whole spec, this is the first piece to cut: it adds a script and a mint change, and its payoff (rewards) cannot be shown before 13 Dec.
