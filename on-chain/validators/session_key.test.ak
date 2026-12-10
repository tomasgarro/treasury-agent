//// Unit, attack, and property tests for `session_key` (Spec 1 v2 §1.4).

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/fuzz
use aiken/interval
use cardano/address.{
  Credential, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets.{Assets, ada_asset_name, ada_policy_id}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use session_key as sk_validator
use treasury/asset_outflow.{AssetLimit}
use treasury/session_key_logic.{SessionState}

const own_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const new_own_hash =
  #"abababababababababababababababababababababababababababab"

const wallet_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const other_wallet_policy =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const owner_key = #"11111111111111111111111111111111111111111111111111111111"

const session_key_hash =
  #"22222222222222222222222222222222222222222222222222222222"

const other_member_key =
  #"23232323232323232323232323232323232323232323232323232323"

const payee_key = #"33333333333333333333333333333333333333333333333333333333"

const payee2_key = #"44444444444444444444444444444444444444444444444444444444"

const token_policy =
  #"d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1"

const unlisted_policy =
  #"e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1"

const token_name = "MIN"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const wallet_token = "OPERATING"

const expires_at_ms = 1_797_184_800_000

const ada_budget = 300_000_000

const tok_budget = 20_000_000_000

const fee_lovelace = 700_000

fn default_budgets() -> List<AssetLimit> {
  [
    AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: ada_budget },
    AssetLimit { policy: token_policy, name: token_name, max: tok_budget },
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

fn session_data(s: SessionState) -> Data {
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

fn wallet_output(value: Assets, state: SessionState) -> Output {
  wallet_output_with(value, [Pair(own_hash, session_data(state))])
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

fn wallet_input(value: Assets, state: SessionState) -> Input {
  wallet_input_with(value, [Pair(own_hash, session_data(state))])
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
  owner: Credential,
  key: VerificationKeyHash,
  expires: Int,
  budgets: List<AssetLimit>,
  cert: Certificate,
  tx: Transaction,
) -> Bool {
  sk_validator.session_key.publish(
    wallet,
    wallet_token,
    owner,
    key,
    expires,
    budgets,
    0,
    cert,
    tx,
  )
}

fn run_withdraw(
  wallet: Credential,
  owner: Credential,
  key: VerificationKeyHash,
  expires: Int,
  budgets: List<AssetLimit>,
  tx: Transaction,
) -> Bool {
  sk_validator.session_key.withdraw(
    wallet,
    wallet_token,
    owner,
    key,
    expires,
    budgets,
    0,
    Script(own_hash),
    tx,
  )
}

fn run_default_withdraw(tx: Transaction) -> Bool {
  run_withdraw(
    wallet_cred(),
    owner_cred(),
    session_key_hash,
    expires_at_ms,
    default_budgets(),
    tx,
  )
}

// ================================================================ Publish

test session_publish_accepts_zero_state() {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), SessionState { spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    owner_cred(),
    session_key_hash,
    expires_at_ms,
    default_budgets(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test session_publish_rejects_nonzero_state() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), SessionState { spent: [1, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    owner_cred(),
    session_key_hash,
    expires_at_ms,
    default_budgets(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test session_publish_rejects_state_length_mismatch() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), SessionState { spent: [0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    owner_cred(),
    session_key_hash,
    expires_at_ms,
    default_budgets(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test session_publish_rejects_seconds_or_slot_timestamp() fail {
  // Timestamp given in seconds (< 1_000_000_000_000) is rejected.
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), SessionState { spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    owner_cred(),
    session_key_hash,
    1_797_184_800,
    default_budgets(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test session_publish_rejects_key_equals_owner() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), SessionState { spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    owner_cred(),
    owner_key,
    expires_at_ms,
    default_budgets(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test session_publish_rejects_bad_budgets() fail {
  let bad_budgets = [
    AssetLimit { policy: token_policy, name: token_name, max: tok_budget },
    AssetLimit { policy: ada_policy_id, name: ada_asset_name, max: ada_budget },
  ]
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), SessionState { spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    owner_cred(),
    session_key_hash,
    expires_at_ms,
    bad_budgets,
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test session_publish_rejects_bad_key_length() fail {
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        wallet_output(wallet_value(5_000_000, 0), SessionState { spent: [0, 0] }),
      ],
    }
  run_publish(
    wallet_cred(),
    owner_cred(),
    #"1234",
    expires_at_ms,
    default_budgets(),
    RegisterCredential { credential: Script(own_hash), deposit: Never },
    tx,
  )
}

test session_unregister_rejected_while_listed() fail {
  let st = SessionState { spent: [10_000_000, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(5_000_000, 0), st)],
      outputs: [wallet_output(wallet_value(5_000_000, 0), st)],
    }
  run_publish(
    wallet_cred(),
    owner_cred(),
    session_key_hash,
    expires_at_ms,
    default_budgets(),
    UnregisterCredential { credential: Script(own_hash), refund: Never },
    tx,
  )
}

// ================================================================ Controls

test control_session_spend_within_budget_before_expiry() {
  let payout_ada = 40_000_000
  let payout_tok = 2_000_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 30_000_000_000),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(
          payee_key,
          assets.from_lovelace(payout_ada)
            |> assets.add(token_policy, token_name, payout_tok),
        ),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 30_000_000_000 - payout_tok),
          SessionState { spent: [ada_outflow, payout_tok] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 60_000),
    }
  run_default_withdraw(tx)
}

test control_session_spend_exactly_at_budget() {
  let prior_ada = 200_000_000
  let prior_tok = 15_000_000_000
  let payout_ada = ada_budget - prior_ada - fee_lovelace
  let payout_tok = tok_budget - prior_tok
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 30_000_000_000),
          SessionState { spent: [prior_ada, prior_tok] },
        ),
      ],
      outputs: [
        payee_output(
          payee_key,
          assets.from_lovelace(payout_ada)
            |> assets.add(token_policy, token_name, payout_tok),
        ),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 30_000_000_000 - payout_tok),
          SessionState { spent: [ada_budget, tok_budget] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.between(expires_at_ms - 10_000, expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test control_exclusive_upper_equal_expiry() {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.entirely_before(expires_at_ms),
    }
  run_default_withdraw(tx)
}

test control_inclusive_upper_one_before_expiry() {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test control_owner_after_expiry_and_over_budget_leaves_state() {
  let st = SessionState { spent: [ada_budget, tok_budget] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 30_000_000_000), st)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(450_000_000)),
        wallet_output(wallet_value(49_300_000, 30_000_000_000), st),
      ],
      fee: fee_lovelace,
      extra_signatories: [owner_key],
      validity_range: interval.after(expires_at_ms + 86_400_000),
    }
  run_default_withdraw(tx)
}

test control_session_swapped_in_one_update() {
  // One UpdatePermissions tx unregisters the old session_key instance and
  // registers the fresh replacement instance with zeroed state.
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [ada_budget, 0] },
        ),
      ],
      outputs: [
        wallet_output_with(
          wallet_value(500_000_000, 0),
          [Pair(new_own_hash, session_data(SessionState { spent: [0, 0] }))],
        ),
      ],
      certificates: [
        UnregisterCredential { credential: Script(own_hash), refund: Never },
        RegisterCredential { credential: Script(new_own_hash), deposit: Never },
      ],
    }
  let unreg_ok =
    run_publish(
      wallet_cred(),
      owner_cred(),
      session_key_hash,
      expires_at_ms,
      default_budgets(),
      UnregisterCredential { credential: Script(own_hash), refund: Never },
      tx,
    )
  let reg_ok =
    run_publish(
      wallet_cred(),
      owner_cred(),
      session_key_hash,
      expires_at_ms + 86_400_000,
      default_budgets(),
      RegisterCredential { credential: Script(new_own_hash), deposit: Never },
      tx,
    )
  unreg_ok && reg_ok
}

// ================================================================ Attacks

test expired_key_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.between(expires_at_ms + 1, expires_at_ms + 1_000),
    }
  run_default_withdraw(tx)
}

test expiry_backdated_lower_rejected() fail {
  // Lower bound before expiry, upper bound after expiry -> must fail.
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.between(expires_at_ms - 60_000, expires_at_ms + 1),
    }
  run_default_withdraw(tx)
}

test expiry_infinite_upper_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.after(expires_at_ms - 60_000),
    }
  run_default_withdraw(tx)
}

test expiry_inclusive_upper_equal_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms),
    }
  run_default_withdraw(tx)
}

test session_over_budget_rejected() fail {
  // Exactly 1 lovelace past budget (max + 1).
  let prior_ada = 200_000_000
  let payout_ada = ada_budget - prior_ada - fee_lovelace + 1
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [prior_ada, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_budget + 1, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_second_tx_exceeding_budget_rejected() fail {
  // Prior session spends totaled 260 ADA; another 50 ADA pushes over 300 ADA.
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [260_000_000, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(50_000_000)),
        wallet_output(
          wallet_value(500_000_000 - 50_000_000 - fee_lovelace, 0),
          SessionState { spent: [310_000_000 + fee_lovelace, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_split_across_outputs_counts_total() fail {
  // Two outputs of 160 ADA each exceed 300 ADA session budget when summed.
  let total_out = 320_000_000 + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(160_000_000)),
        payee_output(payee2_key, assets.from_lovelace(160_000_000)),
        wallet_output(
          wallet_value(500_000_000 - total_out, 0),
          SessionState { spent: [total_out, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_fee_counts_on_ada_line() fail {
  // Payout alone equals budget (300 ADA), but fee pushes ADA outflow over budget.
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(ada_budget)),
        wallet_output(
          wallet_value(500_000_000 - ada_budget - fee_lovelace, 0),
          SessionState { spent: [ada_budget + fee_lovelace, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_unlisted_asset_outflow_rejected() fail {
  let in_val =
    wallet_value(500_000_000, 0) |> assets.add(unlisted_policy, "JUNK", 10)
  let out_val =
    wallet_value(500_000_000 - fee_lovelace, 0)
      |> assets.add(unlisted_policy, "JUNK", 9)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(in_val, SessionState { spent: [0, 0] })],
      outputs: [
        payee_output(payee_key, assets.from_asset(unlisted_policy, "JUNK", 1)),
        wallet_output(out_val, SessionState { spent: [fee_lovelace, 0] }),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_state_not_advanced_rejected() fail {
  let payout_ada = 20_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let st = SessionState { spent: [10_000_000, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 0), st)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(wallet_value(500_000_000 - ada_outflow, 0), st),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_state_decreased_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [50_000_000, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [40_000_000, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_state_length_changed_rejected() fail {
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_outflow] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_wrong_signer_rejected() fail {
  // Another non-owner member (not `session_key_hash`) signs -> rejected by W3.
  let payout_ada = 10_000_000
  let ada_outflow = payout_ada + fee_lovelace
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [0, 0] },
        ),
      ],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(payout_ada)),
        wallet_output(
          wallet_value(500_000_000 - ada_outflow, 0),
          SessionState { spent: [ada_outflow, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [other_member_key],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_non_owner_signer_does_not_unlock() fail {
  // Non-owner signer tries to spend after expiry leaving state unchanged.
  let st = SessionState { spent: [0, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 0), st)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(10_000_000)),
        wallet_output(wallet_value(489_300_000, 0), st),
      ],
      fee: fee_lovelace,
      extra_signatories: [other_member_key],
      validity_range: interval.after(expires_at_ms + 1_000),
    }
  run_default_withdraw(tx)
}

test session_owner_cannot_rewrite_state() fail {
  let current = SessionState { spent: [50_000_000, 1_000] }
  let rewritten = SessionState { spent: [0, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 10_000), current)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(10_000_000)),
        wallet_output(wallet_value(489_300_000, 10_000), rewritten),
      ],
      fee: fee_lovelace,
      extra_signatories: [owner_key],
      validity_range: interval.everything,
    }
  run_default_withdraw(tx)
}

test session_decoy_output_cannot_hide_outflow() fail {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(500_000_000, 0),
          SessionState { spent: [250_000_000, 0] },
        ),
      ],
      outputs: [
        Output {
          address: from_script(wallet_policy),
          value: assets.from_lovelace(100_000_000),
          datum: NoDatum,
          reference_script: None,
        },
        wallet_output(
          wallet_value(500_000_000 - 100_000_000 - fee_lovelace, 0),
          SessionState { spent: [250_000_000 + fee_lovelace, 0] },
        ),
      ],
      fee: fee_lovelace,
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_default_withdraw(tx)
}

test session_rule_for_other_wallet_fails_closed() fail {
  let st = SessionState { spent: [0, 0] }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(500_000_000, 0), st)],
      outputs: [wallet_output(wallet_value(499_300_000, 0), st)],
      fee: fee_lovelace,
      extra_signatories: [owner_key],
      validity_range: interval.before(expires_at_ms - 1),
    }
  run_withdraw(
    Script(other_wallet_policy),
    owner_cred(),
    session_key_hash,
    expires_at_ms,
    default_budgets(),
    tx,
  )
}

// ================================================================ Properties

test prop_session_accumulates(
  (prior_ada, out_ada, prior_tok, out_tok) via fuzz.tuple4(
    fuzz.int_between(0, ada_budget),
    fuzz.int_between(0, ada_budget),
    fuzz.int_between(0, tok_budget),
    fuzz.int_between(0, tok_budget),
  ),
) {
  let start_ada = 900_000_000
  let start_tok = 50_000_000_000
  let next_ada = prior_ada + out_ada
  let next_tok = prior_tok + out_tok
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        wallet_input(
          wallet_value(start_ada, start_tok),
          SessionState { spent: [prior_ada, prior_tok] },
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
          SessionState { spent: [next_ada, next_tok] },
        ),
      ],
      extra_signatories: [session_key_hash],
      validity_range: interval.before(expires_at_ms - 1),
    }
  let expected = next_ada <= ada_budget && next_tok <= tok_budget
  fuzz.label_if(@"within-budget", expected)
  fuzz.label_if(@"over-budget", !expected)
  run_default_withdraw(tx) == expected
}

test prop_session_expiry(
  (is_owner, offset) via fuzz.tuple(
    fuzz.either(fuzz.constant(True), fuzz.constant(False)),
    fuzz.int_between(-100_000, 100_000),
  ),
) {
  let upper = expires_at_ms + offset
  let out_ada = 10_000_000
  let start_ada = 500_000_000
  let current = SessionState { spent: [0, 0] }
  let next =
    if is_owner {
      current
    } else {
      SessionState { spent: [out_ada, 0] }
    }
  let signer =
    if is_owner {
      owner_key
    } else {
      session_key_hash
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [wallet_input(wallet_value(start_ada, 0), current)],
      outputs: [
        payee_output(payee_key, assets.from_lovelace(out_ada)),
        wallet_output(wallet_value(start_ada - out_ada, 0), next),
      ],
      extra_signatories: [signer],
      validity_range: interval.before(upper),
    }
  let expected = is_owner || upper < expires_at_ms
  fuzz.label_if(@"owner", is_owner)
  fuzz.label_if(@"before", !is_owner && upper < expires_at_ms)
  fuzz.label_if(@"after", !is_owner && upper >= expires_at_ms)
  run_default_withdraw(tx) == expected
}

fn session_owner_scenario() -> Fuzzer<(Int, Int)> {
  fuzz.tuple(
    fuzz.int_between(0, ada_budget * 2),
    fuzz.either(fuzz.constant(0), fuzz.int_between(1, 100)),
  )
}

test prop_session_owner_leaves_state(
  (out_ada, rewrite_delta) via session_owner_scenario(),
) {
  let start_ada = 900_000_000
  let current = SessionState { spent: [50_000_000, 2_000] }
  let next = SessionState { spent: [50_000_000 + rewrite_delta, 2_000] }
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
