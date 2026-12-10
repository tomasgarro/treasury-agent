//// Thin Plutus V3 withdrawal validator for `token_period_cap` (Spec 1 v2 §1.3).
////
//// Reused from `contracts-library-aiken` v0.2.0:
//// - `contracts_library/smart_wallet/withdrawal.{reference_publish, Spender}`

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use treasury/asset_outflow.{AssetLimit}
use treasury/token_period_cap_logic.{
  initial_state_valid, params_valid, validate_withdraw,
}

validator token_period_cap(
  wallet: Credential,
  wallet_token_name: AssetName,
  owner: Credential,
  interval: Int,
  limits: List<AssetLimit>,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) { params_valid(interval, limits, wallet) && initial_state_valid(d, limits) },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    validate_withdraw(
      self,
      wallet,
      wallet_token_name,
      owner,
      own_hash,
      interval,
      limits,
    )
  }

  else(_) {
    fail
  }
}
