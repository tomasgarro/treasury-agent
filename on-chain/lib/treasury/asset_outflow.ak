//// Shared asset-limit types and multi-asset outflow helpers for operating
//// account rules (`token_period_cap` and `session_key`).
////
//// Reused from `contracts-library-aiken` v0.2.0:
//// - `contracts_library/smart_wallet/checks.{sum_at_credential}` to sum only
////   NFT-bearing wallet UTxOs on the input and output sides.

use aiken/collection/list
use aiken/primitive/bytearray
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}

/// One asset line in a cap or session budget list.
/// ADA is represented by `policy: ""`, `name: ""`. `max` is in base units.
pub type AssetLimit {
  policy: PolicyId,
  name: AssetName,
  max: Int,
}

/// Strict lexicographic ordering on `(policy, name)` so lists are canonical,
/// duplicate-free, and place ADA (`("", "")`) first whenever listed.
pub fn asset_lt(a: AssetLimit, b: AssetLimit) -> Bool {
  when bytearray.compare(a.policy, b.policy) is {
    Less -> True
    Equal -> bytearray.compare(a.name, b.name) == Less
    Greater -> False
  }
}

/// Validate a compile-time `limits` / `budgets` parameter list:
/// - `wallet` must be a `Script(wallet_policy)` credential;
/// - non-empty;
/// - strictly ascending by `(policy, name)` (no duplicates, ADA first);
/// - every `max > 0`;
/// - no line uses the wallet's own NFT policy.
pub fn limits_valid(limits: List<AssetLimit>, wallet: Credential) -> Bool {
  when wallet is {
    Script(wallet_policy) ->
      when limits is {
        [] -> False
        [first, ..rest] ->
          first.max > 0 && first.policy != wallet_policy && limits_tail_valid(
            first,
            rest,
            wallet_policy,
          )
      }
    _ -> False
  }
}

fn limits_tail_valid(
  prev: AssetLimit,
  rest: List<AssetLimit>,
  wallet_policy: PolicyId,
) -> Bool {
  when rest is {
    [] -> True
    [head, ..tail] ->
      head.max > 0 && head.policy != wallet_policy && asset_lt(prev, head) && limits_tail_valid(
        head,
        tail,
        wallet_policy,
      )
  }
}

/// Check that `values` has the same length as `limits` and every entry is `0`.
pub fn zeros_matching(values: List<Int>, limits: List<AssetLimit>) -> Bool {
  when (values, limits) is {
    ([], []) -> True
    ([v, ..vs], [_, ..ls]) -> v == 0 && zeros_matching(vs, ls)
    _ -> False
  }
}

/// Produce a list of zeros of the same length as `limits`.
pub fn zero_spent(limits: List<AssetLimit>) -> List<Int> {
  list.map(limits, fn(_) { 0 })
}

/// Sum NFT-bearing wallet UTxOs across inputs and outputs.
pub fn wallet_in_out(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
) -> (Assets, Assets) {
  let in_val =
    sum_at_credential(
      list.map(self.inputs, fn(input) { input.output }),
      wallet,
      wallet_token_name,
    )
  let out_val = sum_at_credential(self.outputs, wallet, wallet_token_name)
  (in_val, out_val)
}

/// Net outflow of `(policy, name)` from the wallet (`in - out`).
pub fn outflow_of(
  in_val: Assets,
  out_val: Assets,
  policy: PolicyId,
  name: AssetName,
) -> Int {
  assets.quantity_of(in_val, policy, name) - assets.quantity_of(
    out_val,
    policy,
    name,
  )
}

/// Closed-world check: every asset in `in_val` whose outflow is strictly
/// positive (`qty_in > qty_out`) must have a line in `limits`.
pub fn all_outflows_listed(
  in_val: Assets,
  out_val: Assets,
  limits: List<AssetLimit>,
) -> Bool {
  assets.reduce(
    in_val,
    True,
    fn(policy, name, qty_in, ok) {
      ok && (
        qty_in <= assets.quantity_of(out_val, policy, name) || has_asset(
          limits,
          policy,
          name,
        )
      )
    },
  )
}

fn has_asset(
  limits: List<AssetLimit>,
  policy: PolicyId,
  name: AssetName,
) -> Bool {
  list.any(limits, fn(lim) { lim.policy == policy && lim.name == name })
}

/// Verify in one lockstep pass over `(limits, base_spent, next_spent)`:
/// - all three lists have identical length;
/// - every listed line has non-negative outflow (`outflow >= 0`);
/// - `base[i] + outflow[i] <= limits[i].max`;
/// - `next_spent[i] == base[i] + outflow[i]`.
pub fn check_spent_transition(
  limits: List<AssetLimit>,
  base_spent: List<Int>,
  next_spent: List<Int>,
  in_val: Assets,
  out_val: Assets,
) -> Bool {
  when (limits, base_spent, next_spent) is {
    ([], [], []) -> True
    ([lim, ..rest_l], [base, ..rest_b], [next, ..rest_n]) -> {
      let outflow = outflow_of(in_val, out_val, lim.policy, lim.name)
      let updated = base + outflow
      and {
        outflow >= 0,
        updated <= lim.max,
        next == updated,
        check_spent_transition(rest_l, rest_b, rest_n, in_val, out_val),
      }
    }
    _ -> False
  }
}
