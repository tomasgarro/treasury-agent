//// Thin Plutus V3 withdrawal validator for `session_key` (Spec 1 v2 §1.4).
////
//// Reused from `contracts-library-aiken` v0.2.0:
//// - `contracts_library/smart_wallet/withdrawal.{reference_publish, Spender}`

use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use treasury/asset_outflow.{AssetLimit}
use treasury/session_key_logic.{
  initial_state_valid, params_valid, validate_withdraw,
}

validator session_key(
  wallet: Credential,
  wallet_token_name: AssetName,
  owner: Credential,
  key: VerificationKeyHash,
  expires_at: Int,
  budgets: List<AssetLimit>,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) {
        params_valid(expires_at, key, owner, budgets, wallet) && initial_state_valid(
          d,
          budgets,
        )
      },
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
      key,
      expires_at,
      budgets,
    )
  }

  else(_) {
    fail
  }
}
