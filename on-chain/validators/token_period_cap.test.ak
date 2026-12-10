//// Unit, attack, and property tests for `token_period_cap` (Spec 1 v1 §1.2 & v2 §1.3).

use aiken/crypto.{ScriptHash}
use aiken/fuzz
use aiken/interval
use cardano/address.{
  Credential, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{Assets, ada_asset_name, ada_policy_id}
use cardano/certificate.{
  Certificate, DelegateBlockProduction, DelegateCredential, RegisterCredential,
  UnregisterCredential,
}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use token_period_cap as cap_validator
use treasury/asset_outflow.{AssetLimit}
use treasury/token_period_cap_logic.{CapState}

const own_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const other_wallet_policy =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const owner_key = #"11111111111111111111111111111111111111111111111111111111"

const owner_script_hash =
  #"12121212121212121212121212121212121212121212121212121212"

const manager_key = #"22222222222222222222222222222222222222222222222222222222"

const payee_key = #"33333333333333333333333333333333333333333333333333333333"

const payee2_key = #"44444444444444444444444444444444444444444444444444444444"

const token_policy =
  #"d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1"

const unlisted_policy =
  #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

const token_name = "MIN"

const other_token_name = "MIN2"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const wallet_token = "OPERATING"

const interval_ms = 3_600_000

const ada_cap = 100_000_000

const tok_cap = 5_000_000_000

const fee_lovelace = 700_000

fn default_limits() -> List<AssetLimit> {
  [
    AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: ada_cap },
    AssetLimit { policy: token_policy, name: token_name, max: tok_cap },
  ]
}

fn wallet_cred() -> Credential {
  Script(wallet_policy)
}

fn owner_cred() -> Credential {
  VerificationKey(owner_key)
}

fn nft() -> Assets {
  assets.from_asset(wallet_policy, wallet_token, 1)
}

fn wallet_value(ada: Int, tok: Int) -> Assets {
  assets.from_lovelace(ada)
    |> assets.add(token_policy, token_name, tok)
    |> assets.merge(nft())
}

fn cap_data(s: CapState) -> Data {
  let d: Data = s
  d
}

fn wallet_output_with(
  value: Assets,
  spenders: Pairs<ScriptHash, Data>,
) -> Output {
  Output {
    address: from_script(wallet_policy),
    value,
    datum: InlineDatum(WalletDatum { spenders, depositors: [] }),
    reference_script: None,
  }
}

fn wallet_output(value: Assets, state: CapState) -> Output {
  wallet_output_with(value, [Pair(own_hash, cap_data(state))])
}

fn wallet_input_with(
  value: Assets,
  spenders: Pairs<ScriptHash, Data>,
) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 0 },
    output: wallet_output_with(value, spenders),
  }
}

fn wallet_input(value: Assets, state: CapState) -> Input {
  wallet_input_with(value, [Pair(own_hash, cap_data(state))])
}

fn payee_output(key: ByteArray, value: Assets) -> Output {
  Output {
    address: from_verification_key(key),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

fn run_publish(
  wallet: Credential,
  interval_val: Int,
  limits: List<AssetLimit>,
  cert: Certificate,
  tx: Transaction,
) -> Bool {
  cap_validator.token_period_cap.publish(
    wallet,
    wallet_token,
    owner_cred(),
    interval_val,
    limits,
    0,
    cert,
    tx,
  )
}

fn run_withdraw(
  wallet: Credential,
  owner: Credential,
  interval_val: Int,
  limits: List<AssetLimit>,
  tx: Transaction,
) -> Bool {
  cap_validator.token_period_cap.withdraw(
    wallet,
    wallet_token,
    owner,
    interval_val,
    limits,
    0,
    Script(own_hash),
    tx,
  )
}

fn run_default_withdraw(tx: Transaction) -> Bool {
  run_withdraw(wallet_cred(), owner_cred(), interval_ms, default_limits(), tx)
}

// ================================================================ Publish

test cap_publish_accepts_zero_state() {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    default_limits(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_publish_rejects_nonzero_state() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(
          wallet_value(5_000_000, 0),
          CapState { period: 0, spent: [1, 0] },
        ),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    default_limits(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_publish_rejects_state_length_mismatch() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    default_limits(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_publish_rejects_unsorted_or_duplicate_limits() fail {
  let reversed_limits = [
    AssetLimit { policy: token_policy, name: token_name, max: tok_cap },
    AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: ada_cap },
  ]
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    reversed_limits,
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_publish_rejects_duplicate_limits() fail {
  let dup_limits = [
    AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: ada_cap },
    AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: ada_cap },
  ]
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    dup_limits,
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_publish_rejects_nonpositive_max() fail {
  let bad_limits = [
    AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: 0 },
    AssetLimit { policy: token_policy, name: token_name, max: tok_cap },
  ]
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    bad_limits,
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_publish_rejects_nonpositive_interval() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    0,
    default_limits(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_publish_rejects_wallet_policy_in_limits() fail {
  let bad_limits = [
    AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: ada_cap },
    AssetLimit { policy: wallet_policy, name: wallet_token, max: 1 },
  ]
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    bad_limits,
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_publish_rejects_empty_limits() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [] }),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    [],
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test cap_unregister_accepted_on_removal() {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(5_000_000, 0),
          CapState { period: 7_200_000, spent: [10, 0] },
        ),
      ],
      outputs: [wallet_output_with(wallet_value(5_000_000, 0), [])],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    default_limits(),
    UnregisterCredential { credential: Script(own_hash), refund: Never },
    tx,
  )
}

test cap_unregister_rejected_while_listed() fail {
  let st = CapState { period: 7_200_000, spent: [10, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(5_000_000, 0), st)],
      outputs: [wallet_output(wallet_value(5_000_000, 0), st)],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    default_limits(),
    UnregisterCredential { credential: Script(own_hash), refund: Never },
    tx,
  )
}

test cap_publish_rejects_other_certificate() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), CapState { period: 0, spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    interval_ms,
    default_limits(),
    DelegateCredential {
      credential: Script(own_hash),
      delegate: DelegateBlockProduction { stake_pool: owner_key },
    },
    tx,
  )
}

// ================================================================ Controls

test control_manager_spend_under_cap() {
  let payout_ada = 40_000_000
  let payout_tok = 1_000_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 0, spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(
          payee_key,
          assets.from_lovelace(payout_ada)
            |> assets.add(token_policy, token_name, payout_tok),
        ),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000 - payout_tok),
          CapState { period: 7_200_000, spent: [ada_outflow, payout_tok] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.entirely_between(3_600_000, 7_200_000),
    }
  run_default_withdraw(tx)
}

test control_manager_spend_exactly_at_cap() {
  // base + (payout + fee) == ada_cap exactly, and base + payout_tok == tok_cap.
  let prior_ada = 30_000_000
  let prior_tok = 2_000_000_000
  let payout_ada = ada_cap - prior_ada - fee_lovelace
  let payout_tok = tok_cap - prior_tok
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [prior_ada, prior_tok] },
        ),
      ],
      outputs: [
        payee_output(
          payee_key,
          assets.from_lovelace(payout_ada)
            |> assets.add(token_policy, token_name, payout_tok),
        ),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000 - payout_tok),
          CapState { period: 7_200_000, spent: [ada_cap, tok_cap] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(3_700_000, 7_199_999),
    }
  run_default_withdraw(tx)
}

test control_rollover_resets_spent() {
  // Previous period was maxed out; new period starts fresh at 0.
  let payout_ada = 80_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [ada_cap, tok_cap] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          CapState { period: 10_800_000, spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(7_200_000, 7_300_000),
    }
  run_default_withdraw(tx)
}

test control_owner_spend_over_cap_leaves_state() {
  // Owner exceeds both caps and even omits validity bounds; state stays unchanged.
  let st = CapState { period: 7_200_000, spent: [25_000_000, 1_000_000] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 10_000_000_000), st)],
      outputs: [
        payee_output(
          payee_key,
          assets.from_lovelace(400_000_000)
            |> assets.add(token_policy, token_name, 9_000_000_000),
        ),
        wallet_output(wallet_value(99_300_000, 1_000_000_000), st),
      ],
      fee: fee_lovelace,
      extra_signatories: [owner_key],
      validity_range: interval.everything,
    }
  run_default_withdraw(tx)
}

test control_owner_script_spend_over_cap_leaves_state() {
  // Owner as a Script credential (e.g. native M-of-N withdraw-0) bypasses caps too.
  let st = CapState { period: 7_200_000, spent: [25_000_000, 1_000_000] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 10_000_000_000), st)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(400_000_000)),
        wallet_output(wallet_value(99_300_000, 10_000_000_000), st),
      ],
      fee: fee_lovelace,
      withdrawals: [Pair(Script(owner_script_hash), 0)],
      validity_range: interval.everything,
    }
  run_withdraw(
    wallet_cred(),
    Script(owner_script_hash),
    interval_ms,
    default_limits(),
    tx,
  )
}

// ================================================================ Attacks

test over_period_cap_rejected() fail {
  // Exactly 1 lovelace over ada_cap (fee included).
  let prior_ada = 30_000_000
  let payout_ada = ada_cap - prior_ada - fee_lovelace + 1
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [prior_ada, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          CapState { period: 7_200_000, spent: [ada_cap + 1, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(3_700_000, 7_199_999),
    }
  run_default_withdraw(tx)
}

test cap_second_tx_same_period_rejected() fail {
  // First spend used 60 ADA; second spend of 50 ADA pushes total to 110 > 100.
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [60_000_000, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(50_000_000)),
        wallet_output(
          wallet_value(500_000_000 - 50_000_000 - fee_lovelace, 10_000_000_000),
          CapState { period: 7_200_000, spent: [110_000_000 + fee_lovelace, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test cap_split_across_outputs_counts_total() fail {
  // Two outputs of 55 ADA each (each under 100 ADA cap) sum over cap.
  let total_out = 110_000_000 + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 0, spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(55_000_000)),
        payee_output(payee2_key, assets.from_lovelace(55_000_000)),
        wallet_output(
          wallet_value(500_000_000 - total_out, 10_000_000_000),
          CapState { period: 7_200_000, spent: [total_out, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test unlisted_asset_outflow_rejected() fail {
  // Account holds an unlisted token and manager tries to move 1 unit of it.
  let in_val =
    wallet_value(500_000_000, 10_000_000_000)
      |> assets.add(unlisted_policy, "JUNK", 10)
  let out_val =
    wallet_value(500_000_000 - fee_lovelace, 10_000_000_000)
      |> assets.add(unlisted_policy, "JUNK", 9)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(in_val, CapState { period: 0, spent: [0, 0] })],
      outputs: [
        payee_output(
          payee_key,
          assets.from_asset(unlisted_policy, "JUNK", 1),
        ),
        wallet_output(
          out_val,
          CapState { period: 7_200_000, spent: [fee_lovelace, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test cap_other_name_same_policy_rejected() fail {
  // Same policy as listed `token_policy`, but different asset name `MIN2`.
  let in_val =
    wallet_value(500_000_000, 10_000_000_000)
      |> assets.add(token_policy, other_token_name, 100)
  let out_val =
    wallet_value(500_000_000 - fee_lovelace, 10_000_000_000)
      |> assets.add(token_policy, other_token_name, 99)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(in_val, CapState { period: 0, spent: [0, 0] })],
      outputs: [
        payee_output(
          payee_key,
          assets.from_asset(token_policy, other_token_name, 1),
        ),
        wallet_output(
          out_val,
          CapState { period: 7_200_000, spent: [fee_lovelace, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test cap_decoy_output_cannot_hide_outflow() fail {
  // Attacker sends 60 ADA to an NFT-less decoy output at the wallet's script address
  // and claims only fee_lovelace left the account.
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [50_000_000, 0] },
        ),
      ],
      outputs: [
        Output {
          address: from_script(wallet_policy),
          value: assets.from_lovelace(60_000_000),
          datum: NoDatum,
          reference_script: None,
        },
        wallet_output(
          wallet_value(500_000_000 - 60_000_000 - fee_lovelace, 10_000_000_000),
          CapState { period: 7_200_000, spent: [50_000_000 + fee_lovelace, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test cap_state_not_advanced_rejected() fail {
  let payout_ada = 20_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let st = CapState { period: 7_200_000, spent: [10_000_000, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 10_000_000_000), st)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          st,
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test cap_state_length_changed_rejected() fail {
  let payout_ada = 20_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          CapState { period: 7_200_000, spent: [ada_outflow] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test cap_interval_spanning_periods_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          CapState { period: 7_200_000, spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(7_100_000, 7_300_000),
    }
  run_default_withdraw(tx)
}

test cap_historical_period_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 10_800_000, spent: [50_000_000, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          CapState { period: 7_200_000, spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test cap_inclusive_upper_at_period_end_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          CapState { period: 7_200_000, spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.between(3_600_000, 7_200_000),
    }
  run_default_withdraw(tx)
}

test cap_infinite_upper_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          CapState { period: 7_200_000, spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.after(4_000_000),
    }
  run_default_withdraw(tx)
}

test cap_infinite_lower_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 10_000_000_000),
          CapState { period: 7_200_000, spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 10_000_000_000),
          CapState { period: 7_200_000, spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [manager_key],
      validity_range: interval.before(7_100_000),
    }
  run_default_withdraw(tx)
}

test cap_owner_spend_cannot_rewrite_state() fail {
  let current = CapState { period: 7_200_000, spent: [25_000_000, 1_000_000] }
  let rewritten = CapState { period: 7_200_000, spent: [0, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 10_000_000_000), current)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(10_000_000)),
        wallet_output(wallet_value(489_300_000, 10_000_000_000), rewritten),
      ],
      fee: fee_lovelace,
      extra_signatories: [owner_key],
      validity_range: interval.everything,
    }
  run_default_withdraw(tx)
}

test cap_non_owner_signer_is_not_owner() fail {
  // Non-owner signer tries to spend over cap leaving state unchanged.
  let st = CapState { period: 7_200_000, spent: [0, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 10_000_000_000), st)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(200_000_000)),
        wallet_output(wallet_value(299_300_000, 10_000_000_000), st),
      ],
      fee: fee_lovelace,
      extra_signatories: [payee_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_default_withdraw(tx)
}

test cap_rule_for_other_wallet_fails_closed() fail {
  // Rule parameterized for `other_wallet_policy` fails closed even with owner sig.
  let st = CapState { period: 7_200_000, spent: [0, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 10_000_000_000), st)],
      outputs: [wallet_output(wallet_value(499_300_000, 10_000_000_000), st)],
      fee: fee_lovelace,
      extra_signatories: [owner_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  run_withdraw(
    Script(other_wallet_policy),
    owner_cred(),
    interval_ms,
    default_limits(),
    tx,
  )
}

// ================================================================ Properties

fn two_asset_scenario() -> Fuzzer<(Int, Int, Int, Int)> {
  fuzz.tuple4(
    fuzz.int_between(0, ada_cap),
    fuzz.int_between(0, ada_cap),
    fuzz.int_between(0, tok_cap),
    fuzz.int_between(0, tok_cap),
  )
}

test prop_cap_accumulates(
  (prior_ada, out_ada, prior_tok, out_tok) via two_asset_scenario(),
) {
  let start_ada = 500_000_000
  let start_tok = 20_000_000_000
  let next_ada = prior_ada + out_ada
  let next_tok = prior_tok + out_tok
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(start_ada, start_tok),
          CapState { period: 7_200_000, spent: [prior_ada, prior_tok] },
        ),
      ],
      outputs: [
        payee_output(
          payee_key,
          assets.from_lovelace(out_ada)
            |> assets.add(token_policy, token_name, out_tok),
        ),
        wallet_output(
          wallet_value(start_ada - out_ada, start_tok - out_tok),
          CapState { period: 7_200_000, spent: [next_ada, next_tok] },
        ),
      ],
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  let expected = next_ada <= ada_cap && next_tok <= tok_cap
  fuzz.label_if(@"within-cap", expected)
  fuzz.label_if(@"over-cap", !expected)
  run_default_withdraw(tx) == expected
}

fn rollover_scenario() -> Fuzzer<(Int, Int, Int, Int)> {
  fuzz.tuple4(
    fuzz.int_between(0, ada_cap),
    fuzz.int_between(0, ada_cap * 2),
    fuzz.int_between(0, tok_cap),
    fuzz.int_between(0, tok_cap * 2),
  )
}

fn split_scenario() -> Fuzzer<(Int, Int, Int)> {
  fuzz.tuple3(
    fuzz.int_between(1, ada_cap),
    fuzz.int_between(1, ada_cap),
    fuzz.int_between(0, ada_cap / 2),
  )
}

fn owner_state_scenario() -> Fuzzer<(Int, Int)> {
  fuzz.tuple(
    fuzz.int_between(0, ada_cap * 3),
    fuzz.either(fuzz.constant(0), fuzz.int_between(1, 100)),
  )
}

test prop_cap_rollover(
  (prior_ada, out_ada, prior_tok, out_tok) via rollover_scenario(),
) {
  let start_ada = 500_000_000
  let start_tok = 20_000_000_000
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(start_ada, start_tok),
          CapState { period: 7_200_000, spent: [prior_ada, prior_tok] },
        ),
      ],
      outputs: [
        payee_output(
          payee_key,
          assets.from_lovelace(out_ada)
            |> assets.add(token_policy, token_name, out_tok),
        ),
        wallet_output(
          wallet_value(start_ada - out_ada, start_tok - out_tok),
          CapState { period: 10_800_000, spent: [out_ada, out_tok] },
        ),
      ],
      extra_signatories: [manager_key],
      validity_range: interval.between(7_500_000, 7_600_000),
    }
  let expected = out_ada <= ada_cap && out_tok <= tok_cap
  fuzz.label_if(@"within-cap", expected)
  fuzz.label_if(@"over-cap", !expected)
  run_default_withdraw(tx) == expected
}

test prop_cap_split_invariant(
  (part1, part2, prior_ada) via split_scenario(),
) {
  let total = part1 + part2
  let start_ada = 500_000_000
  let current = CapState { period: 7_200_000, spent: [prior_ada, 0] }
  let next = CapState { period: 7_200_000, spent: [prior_ada + total, 0] }
  let cont = wallet_output(wallet_value(start_ada - total, 0), next)

  let single_tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(start_ada, 0), current)],
      outputs: [payee_output(payee_key, assets.from_lovelace(total)), cont],
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  let split_tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(start_ada, 0), current)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(part1)),
        payee_output(payee2_key, assets.from_lovelace(part2)),
        cont,
      ],
      extra_signatories: [manager_key],
      validity_range: interval.between(4_000_000, 4_100_000),
    }
  let expected = prior_ada + total <= ada_cap
  fuzz.label_if(@"within-cap", expected)
  fuzz.label_if(@"over-cap", !expected)
  let single_ok = run_default_withdraw(single_tx)
  let split_ok = run_default_withdraw(split_tx)
  single_ok == expected && split_ok == expected
}

test prop_owner_leaves_state(
  (out_ada, rewrite_delta) via owner_state_scenario(),
) {
  let start_ada = 500_000_000
  let current = CapState { period: 7_200_000, spent: [42_000_000, 1_000] }
  let next =
    CapState {
      period: 7_200_000,
      spent: [42_000_000 + rewrite_delta, 1_000],
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(start_ada, 10_000), current)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(out_ada)),
        wallet_output(wallet_value(start_ada - out_ada, 10_000), next),
      ],
      extra_signatories: [owner_key],
      validity_range: interval.everything,
    }
  let expected = rewrite_delta == 0
  fuzz.label_if(@"unchanged-pass", expected)
  fuzz.label_if(@"rewritten-fail", !expected)
  run_default_withdraw(tx) == expected
}
