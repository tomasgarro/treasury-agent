> **v2 alignment note** (2026-12-10): unchanged in structure; see `decisions.md` (v2 alignment: `cosign_above` is dropped, amounts count against `token_period_cap` and `session_key` on `operating`, larger payouts go to the cold vault multisig).

## Spec 4 of 7: payments with an invoice hash

Status: ready to build. It is configuration of two library rules plus builders and tests; no new validator unless 4.6 question 2 is answered yes.

### 4.1 What a payment is

A manager Spend with one or more outputs to approved payees. Each payee output carries an inline datum `PaymentReceipt { invoice_hash }`, where `invoice_hash` is the 32-byte blake2b-256 of the invoice file's bytes. The amounts count as outflow under `token_period_cap` and `cosign_above` (spec 1).

### 4.2 Enforcement

| Requirement | Enforced by | Kind |
|---|---|---|
| Only approved payees | `full_recipient_allow_list`: each payee's full address (payment and stake part) is on the list, next to the order address and `home` from spec 2 | library, configuration |
| Every payee output carries a 32-byte hash | `recipient_datum_check`: one rule per payee payment credential, constructor 0 with one field `BytesOfLength(32)`. A datum hash or a missing datum is rejected for a listed credential | library, configuration |
| Within the caps | `token_period_cap` per asset per period; `cosign_above` per transaction | spec 1 |

Adding or removing a payee is one `UpdatePermissions` that swaps the list instance and the datum-check instance together. The cap instance is not touched, so its counters are not reset.

### 4.3 Output datum or metadata: what each proves

| | Output datum (specified) | Transaction metadata |
|---|---|---|
| Can a script enforce it? | Yes. Without the hash the Spend is rejected | No. Scripts cannot see metadata; a payment without it would still validate |
| What it proves | This output, to this payee, for this amount, was committed together with this hash. Anyone holding the invoice file can recompute the hash and match it | Only that the submitter chose to attach the hash |
| What it does not prove | That the invoice is genuine, that the hash is of an invoice at all (32 bytes of form, not intent), or that the same invoice was not paid twice | The same, and also not that the hash belongs to a given output when a transaction pays several payees |
| Stays readable after the payee spends the output? | Yes, in the transaction record | Yes |
| Cost to the payee | The payee's wallet must be able to spend a UTxO with an inline datum at a key address. Exchange deposit addresses may not credit such outputs | None |

Decision in this spec: **datum, enforced.** Optional and unenforced: a metadata label with the invoice number in plain text for the report. Duplicate invoice hashes are not prevented on-chain; the activity report flags them (spec 7).

Not covered: `Close` (the admin's drain) and anything the owner does outside `Spend`. Those appear in the report as owner actions without receipts.

### 4.4 Tests (core plus the full rule set on one transaction)

Controls: `control_payment_with_receipt`, `control_two_payees_in_one_tx`, `control_payee_swap_in_one_update_keeps_cap_state`. Attacks: `payee_not_on_list_rejected`, `payment_without_invoice_hash_rejected`, `payment_invoice_hash_wrong_length_rejected`, `payment_receipt_as_datum_hash_rejected`, `payment_to_restaked_payee_address_rejected`, `payment_over_period_cap_rejected`, `payment_above_threshold_without_cosign_rejected`, `manager_self_payment_rejected`. Yaci: one payment, then the hash of a sample invoice file is recomputed and matched from chain data alone.

### 4.5 Reused, new, acceptance

Reused: `full_recipient_allow_list`, `recipient_datum_check`, the rules of spec 1. New: the receipt datum type, the configuration, the MeshJS payment builder, the tests.

- [ ] Every test in 4.4 exists.
- [ ] One real wallet on preprod spends a received payment that carries the receipt datum; the result is in the README.
- [ ] The README states the "does not prove" row of 4.3.

### 4.6 Open questions for Tomas

1. **Datum (enforced) as specified, or metadata only?** Default: datum.
2. **"Within their caps", per payee.** Spec 1 caps each asset for the whole account, not each payee. A per-payee cap would be a second thin validator over the cap's logic module, measuring what is paid to one address instead of what leaves the account, with its own counters: roughly half a day with tests. Default if no answer: **leave it out of v1** and say the cap is per asset.
3. **Should the receipt carry a second field**, such as a milestone or purchase-order reference? Default: the hash only.
