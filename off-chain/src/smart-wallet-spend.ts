/**
 * Reference-script and self-funded Spend builders for the Contracts Library
 * smart wallet on MeshJS 2.0.1.
 *
 * Reused code:
 * - `@contracts-library/meshjs` (0.2.0): smart wallet datum/redeemer encoders,
 *   address derivation, authorization parts, and parameterised withdrawal
 *   scripts.
 * - `@meshsdk/core` (2.0.1): `TxBuilder` and declarative transaction parts.
 *
 * New code:
 * - Reference-script publishing and reference-backed `Mint`, `Deposit`,
 *   register, and withdraw-0 helpers (the 0.2.0 library builders inline scripts,
 *   which exceeds the 16,384-byte transaction limit once the wallet and all
 *   operating-account rules are combined).
 * - `buildSelfFundedWalletSpend`: builds a smart-wallet `Spend` whose only
 *   spent input is the account UTxO and which pays its own fee from the
 *   account's ADA balance, with zero payer inputs and zero change outputs
 *   (the manager key supplies collateral only).
 */

import {
  type Asset,
  type BuiltTx,
  type CertificatePart,
  certificate,
  collateral,
  collateralReturn,
  guard,
  type InputRef,
  mConStr0,
  mint,
  type OutputDatumInput,
  output,
  type PartEntry,
  type Payer,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  spend,
  TxBuildError,
  type TxBuilder,
  type UTxO,
  validity,
  type WithdrawalPart,
  withdrawal,
} from "@meshsdk/core";
import {
  authorizationParts,
  type Credential,
  type DelegatedScript,
  type ScriptAuthorizer,
  smartWalletScriptAddress,
  type WalletDatum,
  walletDatumToData,
  walletDepositRedeemer,
  walletMintRedeemer,
  walletSpendRedeemer,
} from "@contracts-library/meshjs";

/** Label of the wallet's continuation output, which the redeemers point at. */
const WALLET_OUTPUT = "wallet";

/** Default initial fee probe (lovelace): 4-byte CBOR uint, always below minFeeB (155,381). */
export const DEFAULT_INITIAL_FEE_PROBE = 100_000n;

/** Default initial lovelace locked on a freshly minted wallet UTxO (covers large inline datums). */
const DEFAULT_MINT_MIN_LOVELACE = 5_000_000n;

/** A parameterized Plutus script together with the on-chain UTxO holding it as a reference script. */
export interface ReferencedScript {
  /** Label attached to redeemers for diagnostics and execution-budget breakdowns. */
  name: string;
  /** Parameterized Plutus script (used for hash, version, and byte-size accounting). */
  script: PlutusScript;
  /** On-chain UTxO (or OutRef) that carries `script` in its `scriptRef` field. */
  refUtxo: InputRef;
}

/** Byte length of a hex-encoded compiled Plutus script. */
export function scriptByteSize(script: PlutusScript): number {
  return script.code.length / 2;
}

/** Add two Mesh `Asset[]` lists without mutating either input. */
export function addAssets(base: readonly Asset[], extra: readonly Asset[]): Asset[] {
  const totals = new Map<string, bigint>();
  for (const list of [base, extra]) {
    for (const asset of list) {
      totals.set(asset.unit, (totals.get(asset.unit) ?? 0n) + BigInt(asset.quantity));
    }
  }
  const out: Asset[] = [];
  for (const [unit, qty] of totals) {
    if (qty < 0n) throw new Error(`Negative asset quantity for ${unit}: ${qty}`);
    if (qty > 0n || unit === "lovelace") {
      out.push({ unit, quantity: qty.toString() });
    }
  }
  return out;
}

/**
 * Subtract `spent` from `base` without mutating either input.
 * Non-lovelace assets reduced to 0 are omitted; any negative remainder throws.
 */
export function subtractAssets(base: readonly Asset[], spent: readonly Asset[]): Asset[] {
  const totals = new Map<string, bigint>();
  for (const asset of base) {
    totals.set(asset.unit, (totals.get(asset.unit) ?? 0n) + BigInt(asset.quantity));
  }
  for (const asset of spent) {
    const next = (totals.get(asset.unit) ?? 0n) - BigInt(asset.quantity);
    if (next < 0n) {
      throw new Error(
        `Insufficient ${asset.unit} in account: tried to subtract ${asset.quantity} from ${
          totals.get(asset.unit) ?? 0n
        }`,
      );
    }
    totals.set(asset.unit, next);
  }
  const out: Asset[] = [];
  for (const [unit, qty] of totals) {
    if (qty > 0n) {
      out.push({ unit, quantity: qty.toString() });
    }
  }
  return out;
}

/** Build outputs that publish `scripts` as reference scripts at `holderAddress`. */
export function publishRefScriptsParts(
  holderAddress: string,
  scripts: ReadonlyArray<{ name: string; script: PlutusScript }>,
): PartEntry[] {
  return scripts.map(({ name, script }) =>
    output({
      label: `ref:${name}`,
      address: holderAddress,
      value: {},
      scriptRef: script,
    }),
  );
}

/** Register a withdraw-0 script's stake credential using a reference script (CIP-69). */
export function registerWithdrawalScriptRef(ref: ReferencedScript): CertificatePart {
  const scriptHash = resolveScriptHash(ref.script.code, ref.script.version);
  return certificate.stakeRegistration({
    label: `register:${ref.name}`,
    stake: { type: "SCRIPT", value: scriptHash },
    witness: {
      plutus: {
        reference: ref.refUtxo,
        scriptHash,
        version: ref.script.version,
      },
      redeemer: { data: mConStr0([]) },
    },
  });
}

/** Invoke a withdraw-0 script (amount 0) using a reference script. */
export function invokeWithdrawalScriptRef(ref: ReferencedScript): WithdrawalPart {
  const scriptHash = resolveScriptHash(ref.script.code, ref.script.version);
  return withdrawal.plutus({
    label: ref.name,
    script: {
      reference: ref.refUtxo,
      scriptHash,
      version: ref.script.version,
    },
    redeemer: { data: mConStr0([]) },
    amount: 0n,
  });
}

function assertRefsCover(
  refs: readonly ReferencedScript[],
  required: readonly DelegatedScript[],
  label: string,
): void {
  const provided = new Set(
    refs.map((r) => resolveScriptHash(r.script.code, r.script.version)),
  );
  for (const { scriptHash } of required) {
    if (!provided.has(scriptHash)) {
      throw new Error(
        `Missing ${label} reference script for ${scriptHash}: every script in the ` +
          "datum must be provided.",
      );
    }
  }
}

export interface WalletMintRefParams {
  walletRef: ReferencedScript;
  walletTokenName: string;
  seedUtxo: UTxO;
  datum: WalletDatum;
  admin: Credential;
  authorizer?: ScriptAuthorizer;
  registerRefs?: readonly ReferencedScript[];
  networkId?: 0 | 1;
  initialLovelace?: bigint;
}

/**
 * Mint a smart wallet and publish its initial delegated scripts using reference
 * scripts instead of inlining them in the witness set.
 */
export function walletMintRefParts(p: WalletMintRefParams): PartEntry[] {
  const policyId = resolveScriptHash(p.walletRef.script.code, p.walletRef.script.version);
  assertRefsCover(
    p.registerRefs ?? [],
    [...p.datum.spenders, ...p.datum.depositors],
    "registration",
  );

  return [
    authorizationParts(p.admin, p.authorizer),
    (p.registerRefs ?? []).map(registerWithdrawalScriptRef),
    mint.plutus({
      label: `${p.walletRef.name}:mint`,
      script: {
        reference: p.walletRef.refUtxo,
        scriptHash: policyId,
        version: p.walletRef.script.version,
      },
      policyId,
      redeemer: { data: (tx) => walletMintRedeemer(tx.output(WALLET_OUTPUT)) },
      assets: { [p.walletTokenName]: 1n },
    }),
    spend.pubKey({ utxo: p.seedUtxo }),
    output({
      label: WALLET_OUTPUT,
      address: smartWalletScriptAddress(p.walletRef.script, p.networkId ?? 0),
      value: {
        lovelace: p.initialLovelace ?? DEFAULT_MINT_MIN_LOVELACE,
        [policyId + p.walletTokenName]: 1n,
      },
      datum: { type: "inline", data: walletDatumToData(p.datum) },
    }),
  ];
}

export interface WalletDepositRefParams {
  walletRef: ReferencedScript;
  walletUtxo: UTxO;
  datum: WalletDatum;
  deposit: readonly Asset[];
  depositorRefs?: readonly ReferencedScript[];
}

/** Deposit assets into a smart wallet using reference scripts. */
export function walletDepositRefParts(p: WalletDepositRefParams): PartEntry[] {
  const walletHash = resolveScriptHash(p.walletRef.script.code, p.walletRef.script.version);
  assertRefsCover(p.depositorRefs ?? [], p.datum.depositors, "depositor");

  return [
    (p.depositorRefs ?? []).map(invokeWithdrawalScriptRef),
    spend.plutus({
      label: `${p.walletRef.name}:deposit`,
      utxo: p.walletUtxo,
      script: {
        reference: p.walletRef.refUtxo,
        scriptHash: walletHash,
        version: p.walletRef.script.version,
      },
      redeemer: { data: (tx) => walletDepositRedeemer(tx.output(WALLET_OUTPUT)) },
    }),
    output({
      label: WALLET_OUTPUT,
      address: p.walletUtxo.output.address,
      value: addAssets(p.walletUtxo.output.amount, p.deposit),
      datum: { type: "inline", data: walletDatumToData(p.datum) },
    }),
  ];
}

/** One non-wallet payout output on a smart-wallet `Spend`. */
export interface SpendPayoutOutput {
  address: string;
  value: Asset[];
  datum?: OutputDatumInput;
  label?: string;
}

export interface SelfFundedWalletSpendParams {
  builder: TxBuilder;
  walletRef: ReferencedScript;
  walletUtxo: UTxO;
  settingsUtxo: UTxO;
  /** Extra reference inputs read by rules (e.g. protocol Settings or DEX pool). */
  extraReferenceInputs?: readonly UTxO[];
  /**
   * Continuation `WalletDatum` for a given transaction `fee` (lovelace).
   * Stateful cap rules count the transaction fee in ADA outflow, so their next
   * state depends on the exact fee paid by the account.
   */
  datumForFee: (fee: bigint) => WalletDatum;
  /** Approved non-wallet outputs (payees, DEX order, etc.). */
  payouts: readonly SpendPayoutOutput[];
  /** Member key hashes satisfying the M-of-N floor (and owner key when co-signing). */
  signers: readonly string[];
  /** Delegated spender rules invoked as withdraw-0 via reference scripts. */
  spenderRefs: readonly ReferencedScript[];
  /** Extra transaction parts (e.g. native multisig withdraw-0 for owner override). */
  extraParts?: readonly PartEntry[];
  /** POSIX ms validity lower bound (inclusive). */
  validFrom?: number;
  /** POSIX ms validity upper bound (exclusive in Plutus V3 via slot conversion). */
  validUntil?: number;
  /**
   * Collateral provider. Supplies collateral only — never a payment input and
   * never receives a change output.
   */
  collateralPayer: Payer;
  /**
   * Optional explicit collateral UTxO. When provided, `topUpCollateral: false`
   * and `canSelect: () => false` prevent the builder from touching any other
   * UTxO of `collateralPayer`.
   */
  collateralUtxo?: UTxO;
  /** Optional explicit collateral return address (defaults to `collateralPayer`'s change address). */
  collateralReturnAddress?: string;
  /** Initial fee probe (lovelace). Defaults to `DEFAULT_INITIAL_FEE_PROBE` (100,000). */
  initialFeeProbe?: bigint;
  /** Maximum convergence passes. Defaults to 5. */
  maxPasses?: number;
}

export interface SelfFundedWalletSpendResult {
  built: BuiltTx;
  passes: number;
  fee: bigint;
}

/**
 * Assemble the parts of one self-funded smart-wallet `Spend` attempt for an
 * exact `fee` paid out of `walletUtxo`.
 */
export function buildSelfFundedSpendParts(
  p: Omit<
    SelfFundedWalletSpendParams,
    "builder" | "collateralPayer" | "initialFeeProbe" | "maxPasses"
  >,
  fee: bigint,
): PartEntry[] {
  const walletHash = resolveScriptHash(p.walletRef.script.code, p.walletRef.script.version);
  const datum = p.datumForFee(fee);
  assertRefsCover(p.spenderRefs, datum.spenders, "spender");

  const totalPayoutAssets = p.payouts.reduce<Asset[]>(
    (acc, out) => addAssets(acc, out.value),
    [],
  );
  const totalOutflow = addAssets(totalPayoutAssets, [
    { unit: "lovelace", quantity: fee.toString() },
  ]);
  const continuationValue = subtractAssets(p.walletUtxo.output.amount, totalOutflow);

  const bounded = p.validFrom !== undefined || p.validUntil !== undefined;
  return [
    p.signers.map((keyHash) => guard.pubKey({ keyHash })),
    p.spenderRefs.map(invokeWithdrawalScriptRef),
    ...(p.extraParts ?? []),
    bounded && validity({ from: p.validFrom, until: p.validUntil }),
    spend.plutus({
      label: p.walletRef.name,
      utxo: p.walletUtxo,
      script: {
        reference: p.walletRef.refUtxo,
        scriptHash: walletHash,
        version: p.walletRef.script.version,
      },
      redeemer: { data: walletSpendRedeemer() },
    }),
    referenceInput({ utxo: p.settingsUtxo }),
    (p.extraReferenceInputs ?? []).map((utxo) => referenceInput({ utxo })),
    p.collateralUtxo && collateral({ utxo: p.collateralUtxo }),
    p.collateralReturnAddress
      ? collateralReturn({ address: p.collateralReturnAddress })
      : undefined,
    p.payouts.map((out, i) =>
      output({
        label: out.label ?? `payout-${i}`,
        address: out.address,
        value: out.value,
        datum: out.datum,
      }),
    ),
    output({
      label: WALLET_OUTPUT,
      address: p.walletUtxo.output.address,
      value: continuationValue,
      datum: { type: "inline", data: walletDatumToData(datum) },
    }),
  ];
}

/**
 * Build a smart-wallet `Spend` whose only spent input is the account UTxO and
 * which pays its own exact minimum fee from the account's ADA balance.
 *
 * Uses MeshJS 2.0.1's `options.fee` so the balancing residual is identically
 * `0n` (`makeChange(0)` emits no change output and coin selection selects zero
 * payer inputs). Starting from `initialFeeProbe` (default 100,000 lovelace, a
 * 4-byte CBOR uint strictly below Cardano's `minFeeB`), pass 1 evaluates all
 * scripts and returns the exact `minFee` via `FEE_TOO_LOW`; pass 2 rebuilds
 * with `fee = minFee` and converges with exact minimum fee and zero extra
 * inputs or outputs.
 */
export async function buildSelfFundedWalletSpend(
  p: SelfFundedWalletSpendParams,
): Promise<SelfFundedWalletSpendResult> {
  const maxPasses = p.maxPasses ?? 5;
  let fee = p.initialFeeProbe ?? DEFAULT_INITIAL_FEE_PROBE;

  for (let pass = 1; pass <= maxPasses; pass++) {
    const parts = buildSelfFundedSpendParts(p, fee);
    try {
      const built = await p.builder.build(parts, {
        payer: p.collateralPayer,
        fee,
        ...(p.collateralUtxo
          ? { topUpCollateral: false, canSelect: () => false }
          : {}),
      });

      if (built.inputs.length !== 1 || built.selectedInputs.length !== 0) {
        throw new Error(
          `Expected a single account input with zero selected payer inputs, got ` +
            `${built.inputs.length} input(s) (${built.selectedInputs.length} selected)`,
        );
      }
      if (built.change.length !== 0) {
        throw new Error(
          `Expected zero change outputs, got ${built.change.length}`,
        );
      }

      return { built, passes: pass, fee: built.fee };
    } catch (error) {
      if (
        error instanceof TxBuildError &&
        error.code === "FEE_TOO_LOW" &&
        typeof (error.details as { minFee?: unknown } | undefined)?.minFee === "bigint"
      ) {
        const nextFee = (error.details as { minFee: bigint }).minFee;
        if (nextFee <= fee) throw error;
        fee = nextFee;
        continue;
      }
      throw error;
    }
  }

  throw new Error(`Self-funded spend fee did not converge within ${maxPasses} passes`);
}

/** Structured execution-budget and size snapshot for a built (optionally signed) transaction. */
export interface SpendBudgetReport {
  unsignedTxBytes: number;
  signedTxBytes: number | null;
  refScriptBytes: number;
  feeLovelace: bigint;
  passes: number;
  inputs: number;
  selectedInputs: number;
  outputs: number;
  changeOutputs: number;
  warnings: string[];
  totalExUnits: { mem: bigint; steps: bigint };
  redeemers: Array<{
    label: string;
    tag: string;
    index: number;
    mem: bigint;
    steps: bigint;
  }>;
}

/** Extract size, fee, and per-redeemer execution-unit measurements from a built Spend. */
export function measureSpendBudget(
  result: SelfFundedWalletSpendResult,
  allRefs: readonly ReferencedScript[],
): SpendBudgetReport {
  const { built, passes, fee } = result;
  return {
    unsignedTxBytes: built.tx.length / 2,
    signedTxBytes: built.signedTx ? built.signedTx.length / 2 : null,
    refScriptBytes: allRefs.reduce((sum, r) => sum + scriptByteSize(r.script), 0),
    feeLovelace: fee,
    passes,
    inputs: built.inputs.length,
    selectedInputs: built.selectedInputs.length,
    outputs: built.outputs.length,
    changeOutputs: built.change.length,
    warnings: built.warnings.map((w) => w.code),
    totalExUnits: { ...built.exUnits },
    redeemers: built.redeemers.map((r) => ({
      label: r.label ?? `${r.tag}#${r.index}`,
      tag: r.tag,
      index: r.index,
      mem: r.exUnits.mem,
      steps: r.exUnits.steps,
    })),
  };
}
