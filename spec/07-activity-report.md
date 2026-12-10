> **v2 alignment note** (2026-12-10): unchanged in structure; see `decisions.md` (v2 alignment: read both `vault` and `operating` NFTs plus `linear_vesting` streams; show `session_key` budget and protocol flow fees; drop delegation and `cosign_above`).

## Spec 7 of 7: the activity report

Status: ready to build once specs 1, 2 and 4 are on preprod. Off-chain, read-only.

### 7.1 What it reads

| Data | Where on-chain | How it is read |
|---|---|---|
| The account's life | Every transaction that moves the wallet NFT | Classified by wallet redeemer: `Mint` (opened), `Spend`, `Deposit`, `UpdatePermissions`, `Close` |
| Who acted | Required signers of each `Spend` | Owner key present: owner or co-signed. Otherwise: manager alone |
| What left | Account input value minus continuation value, per asset | The same outflow the rules compute |
| Swap orders | Outputs at the Minswap order credential in a `Spend`, inline datum | Pool, direction, amount sold, `minimum_receive` |
| Swap results | The transaction that later spends each order output | Fill: amount received at `home`, so the price obtained. Refund after a kill or expiry. Owner cancel |
| Proceeds coming home | UTxOs at `home`, and the `Deposit` transactions that sweep them | Waiting and swept |
| Payments | Outputs to listed payees in a `Spend`, inline datum | Payee, asset, amount, invoice hash |
| Limits in use | The cap rule's entry in the current wallet datum | Spent per asset this period, period end |
| The mandate | Script hashes in the wallet datum's `spenders` and `depositors` | See 7.2 |
| Mandate changes | `UpdatePermissions` transactions with their register and unregister certificates | Which rule instance replaced which, when |
| Settings | Both Settings UTxOs and their history | Whether the manager is a member; protocol paused; fee rate and address over time |
| Delegation | Delegation certificates of the account's stake credential | Current pool and history |
| Fees | Outputs to `fee_address` | Paid, next to the amount accrued at the published rate |

### 7.2 Showing the mandate when the chain holds only hashes

Rule parameters are compiled into each script, so the chain shows hashes, not caps or payees. The report takes the parameters from a published source and **proves** them: it applies them to the compiled rule, recomputes the hash and matches it to the wallet datum. A hash it cannot reproduce is shown as "unknown rule", never guessed.

Proposed source: each account mint and each `UpdatePermissions` carries the parameters of the rules it registers as transaction metadata. The mandate and its whole history can then be rebuilt from the chain alone. Metadata is not enforced by any script; the hash match is what makes it trustworthy.

### 7.3 What the owner sees

| Section | Content |
|---|---|
| Mandate now | Caps, thresholds, key expiry with time left, payees, pools and floors, each marked verified by hash |
| Holdings | Account balance per asset, value waiting at `home`, open orders, stake pool |
| Activity | One row per transaction, newest first: what, who, amounts, transaction hash |
| Swaps | Per order: amount sold, minimum asked, the two floors at placement, amount received, state (open, filled, refunded, cancelled) |
| Payments | Per payment: payee, amount, invoice hash. A control to drop a file, hash it and find its payment. A flag on any hash used twice |
| Limits used | Per asset: spent of cap this period; largest single action against the threshold |
| Owner actions | Co-signed Spends, mandate changes, `Close`: everything done outside the manager's allowance |
| Rejected attempts | From the MCP attempt log (spec 6). **Labelled off-chain**: a transaction rejected at build never reaches the chain. A transaction that failed on-chain and lost its collateral is shown from chain data |

No fiat values in v1. Amounts are in each asset's own units; a price would need an oracle.

### 7.4 Tests

`report_classifies_every_wallet_redeemer`, `report_distinguishes_manager_alone_from_cosigned`, `report_links_order_to_its_fill`, `report_shows_refunded_and_cancelled_orders`, `report_payment_shows_invoice_hash`, `report_finds_payment_from_invoice_file`, `report_flags_duplicate_invoice_hash`, `report_mandate_parameters_match_script_hashes`, `report_shows_unknown_rule_hash_as_unknown`, `report_marks_rejected_attempts_as_offchain`, `report_flows_sum_to_current_balance`, `report_runs_from_koios_alone`.

### 7.5 Reused, new, acceptance

Reused: Koios, MeshJS decoders, the library's datum encoders. New: the classifier, the datum decoders for orders and receipts, the hash verification, the report view (Mercator).

- [ ] Every figure in the report carries a transaction hash.
- [ ] Deleting the local attempt log changes only the "Rejected attempts" section.
- [ ] `report_flows_sum_to_current_balance` passes on the preprod demo account.
- [ ] The mandate section shows "verified" only after the hash match.

### 7.6 Open questions for Tomas

1. **Publish rule parameters as metadata** on mint and on every mandate change, as in 7.2? Default: yes. The alternative is a mandate file in the repo, which the chain cannot back up.
2. **Faro's nightly report** would be this same generator on a schedule. A scheduled run needs your OK before anyone sets it up.
