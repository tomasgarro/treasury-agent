//// Operating account — stateful `session_key` withdrawal rule logic
//// (Spec 1 v2 §1.4; absorbs `key_expiry`).
////
//// Binds one agent/bot/staff VerificationKeyHash to an expiry timestamp
//// (POSIX ms) and a cumulative lifetime budget per asset that never resets
//// across periods. Owner authorization bypasses key, expiry, and budget
//// checks while leaving `SessionState` byte-identical.
////
//// Reused from `contracts-library-aiken` v0.2.0:
//// - `contracts_library/authorization.{is_authorized}`
//// - `contracts_library/smart_wallet/withdrawal.{own_withdrawal_data, own_withdrawal_data_in}`

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Credential, VerificationKey}
use cardano/assets.{AssetName}
use cardano/transaction.{Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/withdrawal
use treasury/asset_outflow.{
  AssetLimit, all_outflows_listed, check_spent_transition, limits_valid,
  wallet_in_out, zeros_matching,
}

/// Minimum valid POSIX millisecond timestamp (2001-09-09 UTC); rejects
/// timestamps accidentally supplied in seconds or raw Cardano slot numbers.
pub const min_posix_ms = 1_000_000_000_000

/// Mutable state stored in the wallet datum's `spenders` map under this
/// script's hash. `spent` holds one cumulative lifetime outflow counter per
/// line of `budgets`, in the same order.
pub type SessionState {
  spent: List<Int>,
}

/// Check compile-time parameters (Spec 1 v2 §1.4 P1).
pub fn params_valid(
  expires_at: Int,
  key: VerificationKeyHash,
  owner: Credential,
  budgets: List<AssetLimit>,
  wallet: Credential,
) -> Bool {
  and {
    expires_at >= min_posix_ms,
    bytearray.length(key) == 28,
    owner != VerificationKey(key),
    limits_valid(budgets, wallet),
  }
}

/// Check initial `Data` on registration (Spec 1 v2 §1.4 P2).
pub fn initial_state_valid(data: Data, budgets: List<AssetLimit>) -> Bool {
  expect state: SessionState = data
  zeros_matching(state.spent, budgets)
}

/// Validate one `Spend` withdrawal (Spec 1 v2 §1.4 W1-W7).
pub fn validate_withdraw(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  owner: Credential,
  own_hash: ScriptHash,
  key: VerificationKeyHash,
  expires_at: Int,
  budgets: List<AssetLimit>,
) -> Bool {
  // W1: Read input and output states typed as SessionState. Fails closed if
  // the wallet UTxO, NFT, or entry is missing on either side.
  let current_raw =
    withdrawal.own_withdrawal_data_in(self, wallet, wallet_token_name, own_hash)
  let next_raw =
    withdrawal.own_withdrawal_data(self, wallet, wallet_token_name, own_hash)
  expect current: SessionState = current_raw
  expect next: SessionState = next_raw

  // W2: Owner-authorized Spend leaves SessionState byte-identical; key,
  // expiry, and budgets are not checked.
  if authorization.is_authorized(owner, self.extra_signatories, self.withdrawals) {
    next_raw == current_raw
  } else {
    if params_valid(expires_at, key, owner, budgets, wallet) {
      // W4: Finite upper bound strictly before expiry (inclusive) or <= expiry
      // (exclusive). Lower bound is intentionally not read.
      expect Finite(upper) = self.validity_range.upper_bound.bound_type
      let before_expiry =
        if self.validity_range.upper_bound.is_inclusive {
          upper < expires_at
        } else {
          upper <= expires_at
        }

      let (in_val, out_val) = wallet_in_out(self, wallet, wallet_token_name)

      and {
        // W3: Explicit binding to the session key.
        list.has(self.extra_signatories, key),
        before_expiry,
        // W5: Closed world — no unlisted asset may leave.
        all_outflows_listed(in_val, out_val, budgets),
        // W6 + W7: Cumulative lifetime budget check and exact state advance.
        check_spent_transition(
          budgets,
          current.spent,
          next.spent,
          in_val,
          out_val,
        ),
      }
    } else {
      False
    }
  }
}
