//// Unit and composed attack tests for `refill_gate` + `linear_vesting` + cold
//// `vault` + hot `operating` account (Spec 1 v2 §1.2).
////
//// Each transaction test runs the real library `linear_vesting` logic
//// (`validate_claim` / `validate_cancel`), library `smart_wallet` checks
//// (`signed_m_of_n`, `validate_spend_continuation`, `validate_deposit`), and
//// `refill_gate` together against the same transaction.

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
use contracts_library/settings/types as settings_types
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/types.{WalletConfig, WalletDatum}
use contracts_library/vesting/linear
use contracts_library/vesting/types as vesting_types
use refill_gate as gate_validator

const gate_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const operating_hash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const vault_hash = #"bcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbc"

const vesting_hash =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const other_script_hash =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const vault_settings_policy =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

const owner_key = #"11111111111111111111111111111111111111111111111111111111"

const founder2_key =
  #"12121212121212121212121212121212121212121212121212121212"

const founder3_key =
  #"13131313131313131313131313131313131313131313131313131313"

const agent_key = #"22222222222222222222222222222222222222222222222222222222"

const attacker_key =
  #"99999999999999999999999999999999999999999999999999999999"

const token_policy =
  #"d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1"

const token_name = "MIN"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const operating_token = "OPERATING"

const vault_token = "VAULT"

const settings_token = "settings"

const ada = 1_000_000

const start_ms = 1_797_100_000_000

const end_ms = 1_797_103_600_000

const recovery_ms = 1_797_104_500_000

const stream_ada = 600_000_000

const stream_tok = 6_000_000_000

fn owner_cred() -> Credential {
  VerificationKey(owner_key)
}

fn operating_cred() -> Credential {
  Script(operating_hash)
}

fn op_value(lovelace: Int, tok: Int) -> Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(token_policy, token_name, tok)
    |> assets.add(operating_hash, operating_token, 1)
}

fn vault_value(lovelace: Int, tok: Int) -> Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(token_policy, token_name, tok)
    |> assets.add(vault_hash, vault_token, 1)
}

fn empty_wallet_datum() -> WalletDatum {
  WalletDatum { spenders: [], depositors: [] }
}

fn operating_output(value: Assets) -> Output {
  Output {
    address: from_script(operating_hash),
    value,
    datum: InlineDatum(empty_wallet_datum()),
    reference_script: None,
  }
}

fn operating_input(value: Assets) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 0 },
    output: operating_output(value),
  }
}

fn vault_output(value: Assets) -> Output {
  Output {
    address: from_script(vault_hash),
    value,
    datum: InlineDatum(empty_wallet_datum()),
    reference_script: None,
  }
}

fn vault_input(value: Assets) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 5 },
    output: vault_output(value),
  }
}

fn vault_settings_ref() -> Input {
  let cfg: Data =
    WalletConfig {
      members: [owner_key, founder2_key, founder3_key],
      threshold: 2,
    }
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: 9 },
    output: Output {
      address: from_script(vault_settings_policy),
      value: assets.from_lovelace(2 * ada)
        |> assets.add(vault_settings_policy, settings_token, 1),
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

fn stream_datum_for(locker: Credential) -> vesting_types.VestingDatum {
  vesting_types.VestingDatum {
    beneficiary: Script(gate_hash),
    locker,
    vesting: [
      vesting_types.VestedAsset {
        policy: ada_policy_id,
        name: ada_asset_name,
        total: stream_ada,
      },
      vesting_types.VestedAsset {
        policy: token_policy,
        name: token_name,
        total: stream_tok,
      },
    ],
    start_time: start_ms,
    end_time: end_ms,
    recovery_time: recovery_ms,
  }
}

fn stream_datum() -> vesting_types.VestingDatum {
  stream_datum_for(owner_cred())
}

fn stream_output(value: Assets, datum: vesting_types.VestingDatum) -> Output {
  Output {
    address: from_script(vesting_hash),
    value,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn stream_input(idx: Int, value: Assets, datum: vesting_types.VestingDatum) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: tx_id, output_index: idx },
    output: stream_output(value, datum),
  }
}

fn key_output(key: ByteArray, value: Assets) -> Output {
  Output {
    address: from_verification_key(key),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

fn run_gate_publish(cert: Certificate, tx: Transaction) -> Bool {
  gate_validator.refill_gate.publish(
    operating_cred(),
    operating_token,
    vesting_hash,
    owner_cred(),
    0,
    cert,
    tx,
  )
}

fn run_gate_withdraw(tx: Transaction) -> Bool {
  gate_validator.refill_gate.withdraw(
    operating_cred(),
    operating_token,
    vesting_hash,
    owner_cred(),
    0,
    Script(gate_hash),
    tx,
  )
}

fn run_vault_spend(tx: Transaction, old_val: Assets) -> Bool {
  and {
    checks.signed_m_of_n(tx, vault_settings_policy, settings_token),
    checks.validate_spend_continuation(
      empty_wallet_datum(),
      old_val,
      from_script(vault_hash),
      vault_hash,
      vault_token,
      tx,
    ),
  }
}

// ================================================================ Controls

test control_register_refill_gate() {
  run_gate_publish(
    RegisterCredential { credential: Script(gate_hash), deposit: Never },
    placeholder,
  )
}

test control_vault_opens_refill_stream() {
  let old_val = vault_value(2_000 * ada, 50_000_000_000)
  let new_val = vault_value(1_399 * ada, 44_000_000_000)
  let lock_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(old_val)],
      reference_inputs: [vault_settings_ref()],
      outputs: [
        stream_output(lock_val, stream_datum()),
        vault_output(new_val),
      ],
      extra_signatories: [owner_key, founder2_key],
    }
  run_vault_spend(tx, old_val)
}

test control_permissionless_partial_refill_to_operating() {
  // Halfway through the 1-hour stream: 300 ADA + 3,000 MIN vested.
  let mid_ms = start_ms + ( end_ms - start_ms ) / 2
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let s_rem_val =
    assets.from_lovelace(300_000_000)
      |> assets.add(token_policy, token_name, 3_000_000_000)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let op_in_ref = OutputReference { transaction_id: tx_id, output_index: 0 }
  let caller_fee_in =
    Input {
      output_reference: OutputReference { transaction_id: tx_id, output_index: 2 },
      output: key_output(agent_key, assets.from_lovelace(10 * ada)),
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_in, caller_fee_in],
      outputs: [
        operating_output(op_value(400 * ada, 3_000_000_000)),
        stream_output(s_rem_val, stream_datum()),
        key_output(agent_key, assets.from_lovelace(9 * ada)),
      ],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(mid_ms),
    }
  and {
    linear.validate_claim(stream_datum(), s_in.output, tx),
    run_gate_withdraw(tx),
    checks.validate_deposit(0, op_in_ref, operating_token, tx),
  }
}

test control_permissionless_full_refill_after_end_time() {
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let op_in_ref = OutputReference { transaction_id: tx_id, output_index: 0 }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_in],
      outputs: [operating_output(op_value(700 * ada, stream_tok))],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(end_ms),
    }
  and {
    linear.validate_claim(stream_datum(), s_in.output, tx),
    run_gate_withdraw(tx),
    checks.validate_deposit(0, op_in_ref, operating_token, tx),
  }
}

test control_owner_rescues_vested_to_vault() {
  // Owner claims vested portion straight to vault even without `operating` in tx.
  let mid_ms = start_ms + ( end_ms - start_ms ) / 2
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let s_rem_val =
    assets.from_lovelace(300_000_000)
      |> assets.add(token_policy, token_name, 3_000_000_000)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [s_in],
      outputs: [
        vault_output(
          assets.from_lovelace(300_000_000)
            |> assets.add(token_policy, token_name, 3_000_000_000),
        ),
        stream_output(s_rem_val, stream_datum()),
      ],
      withdrawals: [Pair(Script(gate_hash), 0)],
      extra_signatories: [owner_key],
      validity_range: interval.after(mid_ms),
    }
  linear.validate_claim(stream_datum(), s_in.output, tx) && run_gate_withdraw(
    tx,
  )
}

test control_owner_cancels_unclaimed_after_recovery() {
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [s_in],
      outputs: [vault_output(s_in_val)],
      extra_signatories: [owner_key],
      validity_range: interval.entirely_after(recovery_ms),
    }
  linear.validate_cancel(stream_datum(), tx)
}

test control_owner_unregisters_refill_gate() {
  let tx = Transaction { ..placeholder, extra_signatories: [owner_key] }
  run_gate_publish(
    UnregisterCredential { credential: Script(gate_hash), refund: Never },
    tx,
  )
}

// ================================================================ Attacks

test refill_claim_to_agent_address_rejected() fail {
  let s_in_val = assets.from_lovelace(stream_ada)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [s_in],
      outputs: [key_output(agent_key, s_in_val)],
      withdrawals: [Pair(Script(gate_hash), 0)],
      extra_signatories: [agent_key],
      validity_range: interval.after(end_ms),
    }
  run_gate_withdraw(tx)
}

test refill_partial_deposit_skimmed_rejected() fail {
  // Halfway claim releases 300 ADA, attacker deposits only 290 ADA into operating.
  let mid_ms = start_ms + ( end_ms - start_ms ) / 2
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let s_rem_val =
    assets.from_lovelace(300_000_000)
      |> assets.add(token_policy, token_name, 3_000_000_000)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_in],
      outputs: [
        operating_output(op_value(390 * ada, 3_000_000_000)),
        stream_output(s_rem_val, stream_datum()),
        key_output(attacker_key, assets.from_lovelace(10 * ada)),
      ],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(mid_ms),
    }
  run_gate_withdraw(tx)
}

test refill_claim_with_operating_spend_rejected() fail {
  // Combining a positive stream claim with `operating` Spend fails because
  // `refill_gate` requires `op_out >= op_in + claimed` (strictly larger),
  // while `smart_wallet` Spend requires `op_out <= op_in` (`value_contains`).
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let old_op_val = op_value(100 * ada, 0)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(old_op_val), s_in],
      outputs: [operating_output(op_value(700 * ada, stream_tok))],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(end_ms),
    }
  and {
    run_gate_withdraw(tx),
    checks.validate_spend_continuation(
      empty_wallet_datum(),
      old_op_val,
      from_script(operating_hash),
      operating_hash,
      operating_token,
      tx,
    ),
  }
}

test refill_claim_without_operating_nft_rejected() fail {
  let s_in_val = assets.from_lovelace(stream_ada)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let fake_op_out =
    Output {
      address: from_script(operating_hash),
      value: assets.from_lovelace(700 * ada),
      datum: InlineDatum(empty_wallet_datum()),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_in],
      outputs: [fake_op_out],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(end_ms),
    }
  run_gate_withdraw(tx)
}

test refill_claim_ahead_of_schedule_rejected() fail {
  // At 25% elapsed only 150 ADA vested; attacker tries to leave only 300 ADA.
  let quarter_ms = start_ms + ( end_ms - start_ms ) / 4
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let s_rem_val =
    assets.from_lovelace(300_000_000)
      |> assets.add(token_policy, token_name, 3_000_000_000)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_in],
      outputs: [
        operating_output(op_value(400 * ada, 3_000_000_000)),
        stream_output(s_rem_val, stream_datum()),
      ],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(quarter_ms),
    }
  linear.validate_claim(stream_datum(), s_in.output, tx) && run_gate_withdraw(
    tx,
  )
}

test refill_claim_before_start_time_rejected() fail {
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_in],
      outputs: [
        operating_output(op_value(100 * ada, 0)),
        stream_output(s_in_val, stream_datum()),
      ],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(start_ms - 1_000),
    }
  // Even if linear_vesting accepted a 0-claim, refill_gate G-W7 rejects claimed == 0.
  linear.validate_claim(stream_datum(), s_in.output, tx) && run_gate_withdraw(
    tx,
  )
}

test refill_early_cancel_before_recovery_rejected() fail {
  let s_in_val = assets.from_lovelace(stream_ada)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [s_in],
      outputs: [vault_output(s_in_val)],
      extra_signatories: [owner_key],
      validity_range: interval.after(end_ms),
    }
  linear.validate_cancel(stream_datum(), tx)
}

test refill_non_owner_cancel_rejected() fail {
  let s_in_val = assets.from_lovelace(stream_ada)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [s_in],
      outputs: [key_output(attacker_key, s_in_val)],
      extra_signatories: [attacker_key],
      validity_range: interval.entirely_after(recovery_ms),
    }
  linear.validate_cancel(stream_datum(), tx)
}

test refill_non_owner_unregister_gate_rejected() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [attacker_key] }
  run_gate_publish(
    UnregisterCredential { credential: Script(gate_hash), refund: Never },
    tx,
  )
}

test refill_fake_stream_different_locker_mixed_rejected() fail {
  let s_real_val = assets.from_lovelace(stream_ada)
  let s_fake_val = assets.from_lovelace(10 * ada)
  let s_real = stream_input(1, s_real_val, stream_datum())
  let s_fake =
    stream_input(2, s_fake_val, stream_datum_for(VerificationKey(attacker_key)))
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_real, s_fake],
      outputs: [operating_output(op_value(710 * ada, 0))],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(end_ms),
    }
  run_gate_withdraw(tx)
}

test refill_continuation_split_griefing_rejected() fail {
  // 1 stream input split into 2 matching continuation outputs -> fails G-W6.
  let mid_ms = start_ms + ( end_ms - start_ms ) / 2
  let s_in_val =
    assets.from_lovelace(stream_ada)
      |> assets.add(token_policy, token_name, stream_tok)
  let half_rem =
    assets.from_lovelace(150_000_000)
      |> assets.add(token_policy, token_name, 1_500_000_000)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_in],
      outputs: [
        operating_output(op_value(400 * ada, 3_000_000_000)),
        stream_output(half_rem, stream_datum()),
        stream_output(half_rem, stream_datum()),
      ],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(mid_ms),
    }
  run_gate_withdraw(tx)
}

test refill_combined_with_other_script_input_rejected() fail {
  // Spending a third script (e.g. `inbox`) in the same tx -> fails G-W3.
  let s_in_val = assets.from_lovelace(stream_ada)
  let s_in = stream_input(1, s_in_val, stream_datum())
  let inbox_in =
    Input {
      output_reference: OutputReference { transaction_id: tx_id, output_index: 3 },
      output: Output {
        address: from_script(other_script_hash),
        value: assets.from_lovelace(50 * ada),
        datum: NoDatum,
        reference_script: None,
      },
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [operating_input(op_value(100 * ada, 0)), s_in, inbox_in],
      outputs: [operating_output(op_value(700 * ada, 0))],
      withdrawals: [Pair(Script(gate_hash), 0)],
      validity_range: interval.after(end_ms),
    }
  run_gate_withdraw(tx)
}

test vault_single_signer_below_threshold_rejected() fail {
  // Only 1 of 3 founders signs a 2-of-3 vault Spend.
  let old_val = vault_value(2_000 * ada, 50_000_000_000)
  let new_val = vault_value(1_399 * ada, 50_000_000_000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(old_val)],
      reference_inputs: [vault_settings_ref()],
      outputs: [
        key_output(owner_key, assets.from_lovelace(600 * ada)),
        vault_output(new_val),
      ],
      extra_signatories: [owner_key],
    }
  run_vault_spend(tx, old_val)
}

test vault_agent_key_cannot_spend_vault_rejected() fail {
  // Session agent key is not in `vault_settings.members`.
  let old_val = vault_value(2_000 * ada, 50_000_000_000)
  let new_val = vault_value(1_900 * ada, 50_000_000_000)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [vault_input(old_val)],
      reference_inputs: [vault_settings_ref()],
      outputs: [
        key_output(agent_key, assets.from_lovelace(99 * ada)),
        vault_output(new_val),
      ],
      extra_signatories: [agent_key],
    }
  run_vault_spend(tx, old_val)
}

test refill_gate_rejects_other_certificate() fail {
  run_gate_publish(
    DelegateCredential {
      credential: Script(gate_hash),
      delegate: DelegateBlockProduction { stake_pool: owner_key },
    },
    placeholder,
  )
}
