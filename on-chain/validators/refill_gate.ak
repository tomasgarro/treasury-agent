//// Thin Plutus V3 withdraw-0 beneficiary gate for `linear_vesting` -> `operating`
//// refill streams (Spec 1 v2 §1.2).

use aiken/crypto.{ScriptHash}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use treasury/refill_gate_logic.{validate_publish, validate_withdraw}

validator refill_gate(
  operating_wallet: Credential,
  operating_token_name: AssetName,
  vesting_script: ScriptHash,
  owner: Credential,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    validate_publish(
      certificate,
      self,
      operating_wallet,
      vesting_script,
      owner,
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    validate_withdraw(
      self,
      operating_wallet,
      operating_token_name,
      vesting_script,
      owner,
      own_hash,
    )
  }

  else(_) {
    fail
  }
}
