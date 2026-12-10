//// Operating account — stateful `token_period_cap` withdrawal rule logic.
////
//// Caps cumulative non-owner outflow per fixed `[start, end)` time bucket
//// across any configured list of assets (ADA and native tokens), with a closed
//// world check (no unlisted asset may leave on a non-owner Spend) and an owner
//// bypass that leaves state unchanged.
////
//// Reused from `contracts-library-aiken` v0.2.0:
//// - `contracts_library/authorization.{is_authorized}`
//// - `contracts_library/smart_wallet/withdrawal.{own_withdrawal_data, own_withdrawal_data_in}`
//// - Period boundary arithmetic `(lower / interval + 1) * interval` and
////   validity-range check structure from `lovelace_spending_period_limit_logic`.

use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Credential}
use cardano/assets.{AssetName}
use cardano/transaction.{Transaction}
use contracts_library/authorization
use contracts_library/smart_wallet/withdrawal
use treasury/asset_outflow.{
  AssetLimit, all_outflows_listed, check_spent_transition, limits_valid,
  wallet_in_out, zero_spent, zeros_matching,
}

/// Mutable state stored in the wallet datum's `spenders` map under this
/// script's hash. `period` is the end (POSIX ms) of the current `[start, end)`
/// bucket (`0` before any Spend); `spent` holds one cumulative outflow counter
/// per line of `limits`, in the same order.
pub type CapState {
  period: Int,
  spent: List<Int>,
}

/// Check compile-time parameters (Spec 1.3 P1).
pub fn params_valid(
  interval: Int,
  limits: List<AssetLimit>,
  wallet: Credential,
) -> Bool {
  interval > 0 && limits_valid(limits, wallet)
}

/// Check initial `Data` on registration (Spec 1.3 P2).
pub fn initial_state_valid(data: Data, limits: List<AssetLimit>) -> Bool {
  expect state: CapState = data
  state.period == 0 && zeros_matching(state.spent, limits)
}

/// Validate one `Spend` withdrawal (Spec 1.3 W1-W7).
pub fn validate_withdraw(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  owner: Credential,
  own_hash: ScriptHash,
  interval: Int,
  limits: List<AssetLimit>,
) -> Bool {
  // W1: Read input and output states typed as CapState. Fails closed if the
  // wallet UTxO, NFT, or this script's entry is missing on either side.
  let current_raw =
    withdrawal.own_withdrawal_data_in(self, wallet, wallet_token_name, own_hash)
  let next_raw =
    withdrawal.own_withdrawal_data(self, wallet, wallet_token_name, own_hash)
  expect current: CapState = current_raw
  expect next: CapState = next_raw

  // W2: Owner-authorized Spend leaves CapState byte-identical; nothing else checked.
  if authorization.is_authorized(owner, self.extra_signatories, self.withdrawals) {
    next_raw == current_raw
  } else {
    // Defense-in-depth parameter guard (already enforced at publish time).
    if params_valid(interval, limits, wallet) {
      // W3: Finite lower and upper validity bounds.
      expect Finite(lower) = self.validity_range.lower_bound.bound_type
      expect Finite(upper) = self.validity_range.upper_bound.bound_type

      // W4: Fixed-grid period arithmetic and containment.
      let period = ( lower / interval + 1 ) * interval
      let same_period =
        if self.validity_range.upper_bound.is_inclusive {
          upper < period
        } else {
          upper <= period
        }

      let (in_val, out_val) = wallet_in_out(self, wallet, wallet_token_name)
      let base_spent =
        if current.period == period {
          current.spent
        } else {
          zero_spent(limits)
        }

      and {
        same_period,
        period > 0,
        period >= current.period,
        // W5: Closed world — no unlisted asset may leave.
        all_outflows_listed(in_val, out_val, limits),
        // W6 + W7: Per-line cap check and exact next-state transition.
        next.period == period,
        check_spent_transition(limits, base_spent, next.spent, in_val, out_val),
      }
    } else {
      False
    }
  }
}
