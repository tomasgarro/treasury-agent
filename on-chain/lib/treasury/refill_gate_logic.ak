//// Refill stream beneficiary gate (`refill_gate`, Spec 1 v2 §1.2).
////
//// Standalone Plutus V3 withdraw-0 script set as `beneficiary` on unmodified
//// library `linear_vesting` UTxOs. Guarantees that any permissionless `Claim`
//// deposits 100% of the claimed assets into the operating account (and never
//// shares a transaction with unrelated spend scripts such as `inbox`), while
//// preserving an `owner` rescue path directly back to the cold vault.
////
//// Reused from `contracts-library-aiken` v0.2.0:
//// - `contracts_library/authorization.{is_authorized}`
//// - `contracts_library/smart_wallet/checks.{sum_at_credential}`
//// - `contracts_library/vesting/types.{VestingDatum}`

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/primitive/bytearray
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, Assets}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/vesting/types.{VestingDatum}

/// Check compile-time parameters on registration (Spec 1 v2 §1.2 G-P1).
pub fn params_valid(
  operating_wallet: Credential,
  vesting_script: ScriptHash,
) -> Bool {
  when operating_wallet is {
    Script(_) -> bytearray.length(vesting_script) == 28
    _ -> False
  }
}

/// Validate `publish` certificates for `refill_gate` (G-P1, G-P2, G-P3).
pub fn validate_publish(
  certificate: Certificate,
  self: Transaction,
  operating_wallet: Credential,
  vesting_script: ScriptHash,
  owner: Credential,
) -> Bool {
  when certificate is {
    // G-P1: Registration checks parameter validity.
    RegisterCredential { credential: Script(_), .. } ->
      params_valid(operating_wallet, vesting_script)
    // G-P2: Unregistration requires owner authorization (prevents third-party DoS).
    UnregisterCredential { credential: Script(_), .. } ->
      authorization.is_authorized(
        owner,
        self.extra_signatories,
        self.withdrawals,
      )
    // G-P3: Any other certificate fails.
    _ -> fail
  }
}

/// Validate `withdraw` for `refill_gate` (G-W1 through G-W7).
pub fn validate_withdraw(
  self: Transaction,
  operating_wallet: Credential,
  operating_token_name: AssetName,
  vesting_script: ScriptHash,
  owner: Credential,
  own_hash: ScriptHash,
) -> Bool {
  // G-W2: Owner rescue path — owner may claim already-vested funds directly
  // back to the cold vault even if `operating` is closed.
  if authorization.is_authorized(owner, self.extra_signatories, self.withdrawals) {
    True
  } else {
    expect Script(operating_hash) = operating_wallet
    if !params_valid(operating_wallet, vesting_script) {
      False
    } else {
      // G-W3: Cross-script double-satisfaction guard — only `operating` and
      // `linear_vesting` script inputs may be spent in this transaction.
      let only_allowed_script_inputs =
        list.all(
          self.inputs,
          fn(input) {
            when input.output.address.payment_credential is {
              Script(h) -> h == operating_hash || h == vesting_script
              _ -> True
            }
          },
        )

      // G-W4: Both input and output sides must carry the `operating` NFT.
      let op_in =
        sum_at_credential(
          list.map(self.inputs, fn(i) { i.output }),
          operating_wallet,
          operating_token_name,
        )
      let op_out =
        sum_at_credential(self.outputs, operating_wallet, operating_token_name)
      let op_present =
        assets.has_nft(op_in, operating_hash, operating_token_name) && assets.has_nft(
          op_out,
          operating_hash,
          operating_token_name,
        )

      // G-W5: Collect all spent `linear_vesting` inputs and verify every one
      // carries an inline `VestingDatum` targeting this gate and `owner`.
      let spent_streams =
        list.filter(
          self.inputs,
          fn(input) {
            input.output.address.payment_credential == Script(vesting_script)
          },
        )
      let streams_valid =
        !list.is_empty(spent_streams) && list.all(
          spent_streams,
          fn(input) {
            when input.output.datum is {
              InlineDatum(raw) -> {
                expect d: VestingDatum = raw
                d.beneficiary == Script(own_hash) && d.locker == owner
              }
              _ -> False
            }
          },
        )

      // G-W6: Matching continuing outputs at `vesting_script` (no split griefing).
      let cont_streams =
        list.filter(
          self.outputs,
          fn(output) {
            output.address.payment_credential == Script(vesting_script) && list.any(
              spent_streams,
              fn(inp) {
                output.address == inp.output.address && output.datum == inp.output.datum
              },
            )
          },
        )
      let no_split_griefing =
        list.length(cont_streams) <= list.length(spent_streams)

      // G-W7: Every claimed asset (v_in - v_out) must increase `operating` by
      // at least `claimed`, and at least one asset must have `claimed > 0`.
      let v_in = sum_outputs(list.map(spent_streams, fn(i) { i.output }))
      let v_out = sum_outputs(cont_streams)
      let (all_deposited, any_claimed) =
        assets.reduce(
          v_in,
          (True, False),
          fn(policy, name, qty_in, acc) {
            let (ok_so_far, claimed_any) = acc
            let qty_out = assets.quantity_of(v_out, policy, name)
            let claimed =
              if qty_in > qty_out {
                qty_in - qty_out
              } else {
                0
              }
            let deposited_ok =
              assets.quantity_of(op_out, policy, name) >= assets.quantity_of(
                op_in,
                policy,
                name,
              ) + claimed
            (ok_so_far && deposited_ok, claimed_any || claimed > 0)
          },
        )

      and {
        only_allowed_script_inputs,
        op_present,
        streams_valid,
        no_split_griefing,
        all_deposited,
        any_claimed,
      }
    }
  }
}

fn sum_outputs(outputs: List<Output>) -> Assets {
  list.foldl(
    outputs,
    assets.zero,
    fn(output, acc) { assets.merge(acc, output.value) },
  )
}
