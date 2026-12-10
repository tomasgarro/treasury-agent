//// Composed adversarial tests for the operating account (Spec 1 v2 §1.5).
////
//// Each scenario runs the Contracts Library smart wallet core checks
//// (`signed_m_of_n`, `withdrawals_invoked`, `validate_spend_continuation`,
//// `validate_deposit`, `withdrawals_kept_unchanged`), `operating_settings`,
//// and every active operating-account spender rule (`token_period_cap`,
//// `session_key`, `full_recipient_allow_list`, `recipient_datum_check`,
//// `fee_cap`) against the SAME transaction.

use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use cardano/address.{
  Credential, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{Assets, ada_asset_name, ada_policy_id}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types as settings_types
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/types.{WalletConfig, WalletDatum}
use contracts_library/smart_wallet/withdrawal_scripts/fee_cap_logic
use contracts_library/smart_wallet/withdrawal_scripts/full_recipient_list_logic
use contracts_library/smart_wallet/withdrawal_scripts/recipient_datum_logic.{
  BytesOfLength,
}
use session_key as sk_validator
use token_period_cap as cap_validator
use treasury/asset_outflow.{AssetLimit}
use treasury/session_key_logic.{SessionState}
use treasury/token_period_cap_logic.{CapState}

const op_hash = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const op_token = "OPERATING"

const op_settings_policy =
  #"c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1"

const settings_token = "settings"

const owner_key = #"11111111111111111111111111111111111111111111111111111111"

const agent_key = #"22222222222222222222222222222222222222222222222222222222"

const payee_key = #"33333333333333333333333333333333333333333333333333333333"

const cap_hash = #"51515151515151515151515151515151515151515151515151515151"

const sk_hash = #"52525252525252525252525252525252525252525252525252525252"

const allow_hash = #"53535353535353535353535353535353535353535353535353535353"

const datum_hash = #"54545454545454545454545454545454545454545454545454545454"

const fee_hash = #"55555555555555555555555555555555555555555555555555555555"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const invoice_hash_32b =
  #"abababababababababababababababababababababababababababababababab"

const ada = 1_000_000

const hour_ms = 3_600_000

const expires_at_ms = 1_797_184_800_000

const period_cap_ada = 100 * ada

const session_budget_ada = 300 * ada

const max_fee = 2 * ada

const tx_fee = 700_000

fn cap_limits() -> List<AssetLimit> {
  [AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: period_cap_ada }]
}

fn session_budgets() -> List<AssetLimit> {
  [
    AssetLimit {
      policy: ada_policy_id,
      name: ada_asset_name,
      max: session_budget_ada,
    },
  ]
}

fn op_datum(cap: CapState, ses: SessionState) -> WalletDatum {
  let cap_d: Data = cap
  let ses_d: Data = ses
  let zero_d: Data = 0
  WalletDatum {
    spenders: [
      Pair(cap_hash, cap_d),
      Pair(sk_hash, ses_d),
      Pair(allow_hash, zero_d),
      Pair(datum_hash, zero_d),
      Pair(fee_hash, zero_d),
    ],
    depositors: [],
  }
}

fn op_value(lovelace: Int) -> Assets {
  assets.from_lovelace(lovelace) |> assets.add(op_hash, op_token, 1)
}

fn op_output(value: Assets, datum: WalletDatum) -> Output {
  Output {
    address: from_script(op_hash),
    value,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn op_input_ref() -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: 0 }
}

fn op_input(value: Assets, datum: WalletDatum) -> Input {
  Input { output_reference: op_input_ref(), output: op_output(value, datum) }
}

fn settings_ref(members: List<VerificationKeyHash>) -> Input {
  let cfg: Data = WalletConfig { members, threshold: 1 }
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 8 },
    output: Output {
      address: from_script(op_settings_policy),
      value: assets.from_lovelace(2 * ada)
        |> assets.add(op_settings_policy, settings_token, 1),
      datum: InlineDatum(
        settings_types.SettingsDatum {
          current: cfg,
          next: None,
          next_apply: None,
        },
      ),
      reference_script: None,
    },
  }
}

fn all_withdrawals() -> Pairs<Credential, Int> {
  [
    Pair(Script(cap_hash), 0),
    Pair(Script(sk_hash), 0),
    Pair(Script(allow_hash), 0),
    Pair(Script(datum_hash), 0),
    Pair(Script(fee_hash), 0),
  ]
}

fn approved_payee_output(lovelace: Int) -> Output {
  Output {
    address: from_verification_key(payee_key),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(invoice_hash_32b),
    reference_script: None,
  }
}

/// Evaluate the full composed Spend stack on `tx`:
/// smart_wallet core + operating_settings + all 5 spender rules.
fn run_full_spend(tx: Transaction, old_val: Assets, old_datum: WalletDatum) -> Bool {
  let op_cred = Script(op_hash)
  let owner = VerificationKey(owner_key)
  let allowed_addrs = [from_verification_key(payee_key)]
  let datum_rules = [Pair(VerificationKey(payee_key), BytesOfLength(32))]
  and {
    // Smart wallet core checks
    checks.signed_m_of_n(tx, op_settings_policy, settings_token),
    checks.withdrawals_invoked(old_datum.spenders, tx.withdrawals),
    checks.validate_spend_continuation(
      old_datum,
      old_val,
      from_script(op_hash),
      op_hash,
      op_token,
      tx,
    ),
    // Rule 1: token_period_cap
    cap_validator.token_period_cap.withdraw(
      op_cred,
      op_token,
      owner,
      hour_ms,
      cap_limits(),
      0,
      Script(cap_hash),
      tx,
    ),
    // Rule 2: session_key
    sk_validator.session_key.withdraw(
      op_cred,
      op_token,
      owner,
      agent_key,
      expires_at_ms,
      session_budgets(),
      0,
      Script(sk_hash),
      tx,
    ),
    // Rule 3: full_recipient_allow_list (library)
    full_recipient_list_logic.only_allowed_recipients(tx, op_cred, allowed_addrs),
    // Rule 4: recipient_datum_check (library)
    recipient_datum_logic.payouts_match_rules(tx, op_cred, datum_rules),
    // Rule 5: fee_cap (library)
    fee_cap_logic.fee_within_cap(tx, max_fee),
  }
}

// ================================================================ Scenarios

test adv_full_set_honest_session_spend() {
  let payout = 40 * ada
  let outflow = payout + tx_fee
  let old_val = op_value(500 * ada)
  let old_d = op_datum(CapState { period: 0, spent: [0] }, SessionState { spent: [0] })
  let new_d =
    op_datum(
      CapState { period: 1_797_102_000_000, spent: [outflow] },
      SessionState { spent: [outflow] },
    )
  let tx =
    Transaction {
      ..placeholder,
      inputs: [op_input(old_val, old_d)],
      reference_inputs: [settings_ref([owner_key, agent_key])],
      outputs: [
        approved_payee_output(payout),
        op_output(op_value(500 * ada - outflow), new_d),
      ],
      fee: tx_fee,
      withdrawals: all_withdrawals(),
      extra_signatories: [agent_key],
      validity_range: interval.entirely_between(
        1_797_098_400_000,
        1_797_102_000_000,
      ),
    }
  run_full_spend(tx, old_val, old_d)
}

test adv_session_revoked_in_settings_rejected() fail {
  // Owner removed `agent_key` from `operating_settings.members`.
  let payout = 40 * ada
  let outflow = payout + tx_fee
  let old_val = op_value(500 * ada)
  let old_d = op_datum(CapState { period: 0, spent: [0] }, SessionState { spent: [0] })
  let new_d =
    op_datum(
      CapState { period: 1_797_102_000_000, spent: [outflow] },
      SessionState { spent: [outflow] },
    )
  let tx =
    Transaction {
      ..placeholder,
      inputs: [op_input(old_val, old_d)],
      reference_inputs: [settings_ref([owner_key])],
      outputs: [
        approved_payee_output(payout),
        op_output(op_value(500 * ada - outflow), new_d),
      ],
      fee: tx_fee,
      withdrawals: all_withdrawals(),
      extra_signatories: [agent_key],
      validity_range: interval.entirely_between(
        1_797_098_400_000,
        1_797_102_000_000,
      ),
    }
  run_full_spend(tx, old_val, old_d)
}

test adv_session_budget_caps_across_periods() fail {
  // 3 prior periods spent 240 ADA total; a fresh 4th period tries 80 ADA
  // (under 100 ADA period cap, but 240 + 80.7 > 300 ADA lifetime session budget).
  let payout = 80 * ada
  let outflow = payout + tx_fee
  let old_val = op_value(500 * ada)
  let old_d =
    op_datum(
      CapState { period: 1_797_102_000_000, spent: [80 * ada] },
      SessionState { spent: [240 * ada] },
    )
  let new_d =
    op_datum(
      CapState { period: 1_797_105_600_000, spent: [outflow] },
      SessionState { spent: [240 * ada + outflow] },
    )
  let tx =
    Transaction {
      ..placeholder,
      inputs: [op_input(old_val, old_d)],
      reference_inputs: [settings_ref([owner_key, agent_key])],
      outputs: [
        approved_payee_output(payout),
        op_output(op_value(500 * ada - outflow), new_d),
      ],
      fee: tx_fee,
      withdrawals: all_withdrawals(),
      extra_signatories: [agent_key],
      validity_range: interval.entirely_between(
        1_797_102_000_000,
        1_797_105_600_000,
      ),
    }
  run_full_spend(tx, old_val, old_d)
}

test adv_period_cap_blocks_burst_within_session_budget() fail {
  // Single-period spend of 120 ADA is inside 300 ADA session budget, but
  // exceeds the 100 ADA per-period cap.
  let payout = 120 * ada
  let outflow = payout + tx_fee
  let old_val = op_value(500 * ada)
  let old_d = op_datum(CapState { period: 0, spent: [0] }, SessionState { spent: [0] })
  let new_d =
    op_datum(
      CapState { period: 1_797_102_000_000, spent: [outflow] },
      SessionState { spent: [outflow] },
    )
  let tx =
    Transaction {
      ..placeholder,
      inputs: [op_input(old_val, old_d)],
      reference_inputs: [settings_ref([owner_key, agent_key])],
      outputs: [
        approved_payee_output(payout),
        op_output(op_value(500 * ada - outflow), new_d),
      ],
      fee: tx_fee,
      withdrawals: all_withdrawals(),
      extra_signatories: [agent_key],
      validity_range: interval.entirely_between(
        1_797_098_400_000,
        1_797_102_000_000,
      ),
    }
  run_full_spend(tx, old_val, old_d)
}

test adv_update_cannot_reset_cap_or_session_in_one_tx() fail {
  // Keeping the same cap_hash/sk_hash while zeroing their state in
  // UpdatePermissions fails core `withdrawals_kept_unchanged`.
  let old_d =
    op_datum(
      CapState { period: 1_797_102_000_000, spent: [90 * ada] },
      SessionState { spent: [200 * ada] },
    )
  let reset_d = op_datum(CapState { period: 0, spent: [0] }, SessionState { spent: [0] })
  checks.withdrawals_kept_unchanged(old_d.spenders, reset_d.spenders)
}

test adv_deposit_cannot_touch_rule_data() fail {
  // A Deposit trying to zero CapState/SessionState fails core `validate_deposit`.
  let old_val = op_value(100 * ada)
  let old_d =
    op_datum(
      CapState { period: 1_797_102_000_000, spent: [90 * ada] },
      SessionState { spent: [200 * ada] },
    )
  let reset_d = op_datum(CapState { period: 0, spent: [0] }, SessionState { spent: [0] })
  let tx =
    Transaction {
      ..placeholder,
      inputs: [op_input(old_val, old_d)],
      outputs: [op_output(op_value(200 * ada), reset_d)],
    }
  checks.validate_deposit(0, op_input_ref(), op_token, tx)
}
