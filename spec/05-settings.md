> **Superseded** (2026-12-10) by [`05-settings-v2.md`](05-settings-v2.md): Spec 5 v2 (`vault_settings`, `operating_settings`, protocol `pause_gate`, 0.1% flow fee, optional `floor_settings`). Retained for history.

## Spec 5 of 7: Settings (pause, fee rate, fee address)

Status: design ready; question 1 in 5.7 decides who holds the switch. Sources: `docs/settings/spec.md`, `settings/utils.ak`, `smart_wallet/utils.ak` at 0.2.0, read 2026-12-10. The cardano-init template facts come from the 7 Dec notes.

### 5.1 Two Settings instances, and why not one

The wallet reads its M-of-N config from a Settings UTxO and requires `current` to decode exactly as `WalletConfig { members, threshold }` (`get_wallet_config`). Pause and fee fields cannot be added to that datum. So:

| Instance | Validator | `current` | Controlled by | Read on-chain by |
|---|---|---|---|---|
| Account config, one per account | library `settings` | `WalletConfig` | the owner (propose and apply) | the wallet core, on every `Spend` |
| Protocol settings, one per deployment | library `settings` (the scaffold's `settings_typed` accepts only a one-field datum) | `ProtocolSettings { paused, fee_bps_per_year, fee_address }` | the operator (propose and apply) | `pause_gate` (5.3) |

### 5.2 The owner's stop: no new code

The owner proposes and applies a `WalletConfig` whose `members` is the owner alone. From the next block the manager's signature no longer meets the floor, so every manager Spend fails in the wallet core. Restoring the manager is the same two transactions. The config instance uses `apply_delay = 0`.

### 5.3 `pause_gate` (stateless rule, new, small)

**Parameters:** `wallet`, `wallet_token_name`, `owner`, `settings_policy`, `settings_token_name`. **Data:** `0`.

| # | Check | Where |
|---|---|---|
| P1 | `withdrawal.stateless_data_valid`; `settings_policy` is 28 bytes | publish (register) |
| W1 | `Data` is `0` on input and output | withdraw |
| W2 | Owner-authorized, **or** the protocol settings UTxO is a reference input (found by its NFT with the library's `get_settings_datum`), `current` decodes as `ProtocolSettings`, and `paused` is `False` | withdraw |

The owner branch is evaluated without reading Settings. A missing, closed or malformed protocol settings UTxO therefore stops the manager and never the owner.

**Invariants:** PAU-1: while `paused` is `True`, or while the protocol settings UTxO cannot be read, no Spend without owner authorization validates. PAU-2: nothing the operator does to Settings can stop an owner-authorized Spend.

### 5.4 What a pause blocks

| Blocked | Not blocked |
|---|---|
| Every manager-alone `Spend`: new swap orders, payments, fee payments | Owner-authorized `Spend` |
| Manager delegation, because it rides on a `Spend` (spec 3) | `Deposit`, including sweeping `home` into the account, so proceeds still come home |
| | `UpdatePermissions` and `Close` (admin) |
| | Orders already placed: Minswap can still fill or refund them. The owner cancels them with its key |

### 5.5 The fee

`fee_bps_per_year` (25 for 0.25%) and `fee_address` are published in the protocol settings. In v1 the fee is **computed off-chain** by the MCP server (per asset: balance x rate x elapsed time) and paid as an ordinary manager Spend to `fee_address`, which is on the recipient list.

| On-chain | Not on-chain |
|---|---|
| The fee can only go to an address on the recipient list | That the amount equals the accrued fee |
| A fee payment is bounded by the caps and the co-sign threshold like any outflow | That a fee is paid at all. The owner is admin and can remove any rule, so no rule can force it |
| Rate and address are public, with their change history | |

Changing `fee_address` in Settings also requires every account to swap its recipient list. Until then fee payments to the new address are rejected and nothing else is affected.

**What goes, and why:** an on-chain accrual check is a stateful rule holding the time of the last charge and reading balances. That is a fifth rule with its own time arithmetic for a number the owner can opt out of anyway. Out of v1.

### 5.6 Tests, reuse, acceptance

Controls: `control_manager_spend_when_not_paused`, `control_owner_spend_while_paused`, `control_owner_spend_without_settings_reference`, `control_deposit_while_paused`. Attacks: `paused_account_rejects_action`, `paused_account_rejects_swap_order`, `pause_gate_missing_settings_reference_rejected`, `pause_gate_fake_settings_without_nft_rejected`, `pause_gate_malformed_settings_rejected`, `pause_gate_data_rewrite_rejected`, `manager_removed_from_members_rejected` (the owner's stop, a core test with our fixture). Yaci: pause, see a manager Spend rejected, unpause, see it pass, as the scaffold's integration test does for its gift card.

Reused: `settings` validator and its MeshJS builders (`launchParts`, `proposeParts`, `applyParts`), `get_settings_datum`, the wallet's own floor check, the scaffold's pause flow. New: `pause_gate`, `ProtocolSettings`, tests, the fee calculation.

- [ ] Every test above exists.
- [ ] The README names both Settings instances with their policy IDs and who controls each.
- [ ] The README says in plain words that the fee amount is not enforced on-chain.

### 5.7 Open questions for Tomas

1. **Who holds the protocol pause?** As specified: the operator (you), one switch for every account, which can stop managers but never an owner. Alternative: no protocol pause at all; then `pause_gate` and the second instance's on-chain role go, and the pause is the owner's stop in 5.2. If time is short, this is the second piece to cut after delegation.
2. **Fee computed off-chain and bounded by the caps**, as in 5.5. OK for v1?
3. **`apply_delay` of the protocol settings.** Zero makes the pause immediate but lets the operator change rate and address at once. One instance has one delay. Default: zero for the hackathon, stated in the README.
