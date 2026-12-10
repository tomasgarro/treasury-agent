/**
 * Off-chain script constructors, datum encoders, metadata helper, and refill
 * claim builder for Spec 1 v2 (`token_period_cap`, `session_key`, `refill_gate`,
 * and cold-vault / operating-account composition).
 *
 * Reads the compiled Aiken validators strictly through the bundled CIP-57
 * blueprint (`./blueprint.generated.js`, derived from `blueprint/plutus.json`)
 * and degrades gracefully when the blueprint is absent.
 *
 * Reused code:
 * - `@contracts-library/meshjs` (0.2.0): `credentialToData`, `vestingScript`,
 *   `vestingScriptAddress`, `claimParts`, `vestingDatumToData`,
 *   `requiredRemainder`, smart wallet encoders.
 * - `@meshsdk/core` (2.0.1): `applyParamsToScript`, `mConStr0`, `metadata`,
 *   `certificate`, `withdrawal`, `spend`, `output`, `validity`.
 */

import {
  applyParamsToScript,
  type Asset,
  type CertificatePart,
  certificate,
  type Data,
  mConStr0,
  type MetadataPart,
  type MetadataValueInput,
  metadata,
  output,
  type PartEntry,
  type PlutusScript,
  resolveScriptHash,
  spend,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  claimParts,
  type Credential,
  credentialToData,
  requiredRemainder,
  type VestingDatum,
  vestingDatumToData,
  vestingScript,
  type WalletDatum,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  addAssets,
  invokeWithdrawalScriptRef,
  type ReferencedScript,
  registerWithdrawalScriptRef,
  subtractAssets,
  walletDepositRefParts,
} from "./smart-wallet-spend.js";

/**
 * Unregistered CIP-10 transaction metadata label used to publish operating
 * account rule parameters on mint and `UpdatePermissions` (Decision 7.6).
 */
export const TREASURY_RULE_METADATA_LABEL = 79401;

/** One asset cap / session budget line (matches Aiken `AssetLimit`). */
export interface AssetLimit {
  /** Policy ID hex (`""` for ADA). */
  policy: string;
  /** Asset name hex (`""` for ADA). */
  name: string;
  /** Maximum outflow in base units (strictly positive). */
  max: bigint | number;
}

/** Mutable state for `token_period_cap` (matches Aiken `CapState`). */
export interface CapState {
  /** End of current `[start, end)` period in POSIX ms (`0` initially). */
  period: bigint | number;
  /** Cumulative outflow per line of `limits`, in the same order. */
  spent: Array<bigint | number>;
}

/** Mutable state for `session_key` (matches Aiken `SessionState`). */
export interface SessionState {
  /** Cumulative lifetime outflow per line of `budgets`, in the same order. */
  spent: Array<bigint | number>;
}

export interface TokenPeriodCapParams {
  wallet: Credential;
  walletTokenName: string;
  owner: Credential;
  /** Period duration in POSIX ms (must be > 0). */
  interval: bigint | number;
  /** Strictly ascending by `(policy, name)` (ADA first), every `max > 0`. */
  limits: readonly AssetLimit[];
}

export interface SessionKeyParams {
  wallet: Credential;
  walletTokenName: string;
  owner: Credential;
  /** 28-byte VerificationKeyHash of the bounded agent/bot/staff key. */
  key: string;
  /** Expiry timestamp in POSIX ms (>= 1_000_000_000_000). */
  expiresAt: bigint | number;
  /** Strictly ascending by `(policy, name)` (ADA first), every `max > 0`. */
  budgets: readonly AssetLimit[];
}

export interface RefillGateParams {
  operatingWallet: Credential;
  operatingTokenName: string;
  /** 28-byte script hash of unmodified library `linear_vesting`. */
  vestingScriptHash: string;
  owner: Credential;
}

// ------------------------------------------------------------ Blueprint lookup

function requireBlueprintValidator(title: string): string {
  if (!bundledBlueprint) {
    throw new Error(
      `Blueprint not bundled (looking for ${title}). Run \`just build-on-chain\` first.`,
    );
  }
  const found = bundledBlueprint.validators.find((v) => v.title === title);
  if (!found) {
    throw new Error(`Validator "${title}" not found in bundled blueprint.`);
  }
  return found.compiledCode;
}

/** Whether the bundled blueprint includes all three Spec 1 v2 validators. */
export function hasSpec1Validators(): boolean {
  if (!bundledBlueprint) return false;
  const titles = new Set(bundledBlueprint.validators.map((v) => v.title));
  return (
    titles.has("token_period_cap.token_period_cap.withdraw") &&
    titles.has("session_key.session_key.withdraw") &&
    titles.has("refill_gate.refill_gate.withdraw")
  );
}

// ------------------------------------------------------------ Data encoders

export function assetLimitToData(limit: AssetLimit): Data {
  return mConStr0([limit.policy, limit.name, BigInt(limit.max)]);
}

export function capStateToData(state: CapState): Data {
  return mConStr0([BigInt(state.period), state.spent.map((v) => BigInt(v))]);
}

export function initialCapState(limits: readonly AssetLimit[]): CapState {
  return { period: 0, spent: limits.map(() => 0) };
}

export function sessionStateToData(state: SessionState): Data {
  return mConStr0([state.spent.map((v) => BigInt(v))]);
}

export function initialSessionState(budgets: readonly AssetLimit[]): SessionState {
  return { spent: budgets.map(() => 0) };
}

function compareHexBytes(aHex: string, bHex: string): number {
  const a = aHex.toLowerCase();
  const b = bHex.toLowerCase();
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i += 2) {
    const ba = parseInt(a.slice(i, i + 2), 16);
    const bb = parseInt(b.slice(i, i + 2), 16);
    if (ba !== bb) return ba - bb;
  }
  return a.length - b.length;
}

function assertStrictlyAscendingLimits(
  limits: readonly AssetLimit[],
  label: string,
): void {
  if (limits.length === 0) {
    throw new Error(`${label} must not be empty`);
  }
  for (let i = 0; i < limits.length; i++) {
    if (BigInt(limits[i].max) <= 0n) {
      throw new Error(`${label}[${i}].max must be > 0`);
    }
    if (i > 0) {
      const prev = limits[i - 1];
      const curr = limits[i];
      const pCmp = compareHexBytes(prev.policy, curr.policy);
      const nCmp = compareHexBytes(prev.name, curr.name);
      if (pCmp > 0 || (pCmp === 0 && nCmp >= 0)) {
        throw new Error(
          `${label} must be strictly ascending by (policy, name) at index ${i}`,
        );
      }
    }
  }
}

// ------------------------------------------------------------ Script constructors

/** Parameterized Plutus V3 `token_period_cap` withdrawal script. */
export function tokenPeriodCapScript(p: TokenPeriodCapParams): PlutusScript {
  if (BigInt(p.interval) <= 0n) {
    throw new Error("token_period_cap interval must be > 0");
  }
  assertStrictlyAscendingLimits(p.limits, "limits");
  const code = requireBlueprintValidator("token_period_cap.token_period_cap.withdraw");
  return {
    code: applyParamsToScript(
      code,
      [
        credentialToData(p.wallet),
        p.walletTokenName,
        credentialToData(p.owner),
        BigInt(p.interval),
        p.limits.map(assetLimitToData),
      ],
      "Mesh",
    ),
    version: "V3",
  };
}

/** Parameterized Plutus V3 `session_key` withdrawal script. */
export function sessionKeyScript(p: SessionKeyParams): PlutusScript {
  if (BigInt(p.expiresAt) < 1_000_000_000_000n) {
    throw new Error("session_key expiresAt must be POSIX milliseconds (>= 1_000_000_000_000)");
  }
  if (!/^[0-9a-fA-F]{56}$/.test(p.key)) {
    throw new Error("session_key key must be a 28-byte hex VerificationKeyHash");
  }
  if (p.owner.kind === "key" && p.owner.hash.toLowerCase() === p.key.toLowerCase()) {
    throw new Error("session_key key must differ from owner key");
  }
  assertStrictlyAscendingLimits(p.budgets, "budgets");
  const code = requireBlueprintValidator("session_key.session_key.withdraw");
  return {
    code: applyParamsToScript(
      code,
      [
        credentialToData(p.wallet),
        p.walletTokenName,
        credentialToData(p.owner),
        p.key.toLowerCase(),
        BigInt(p.expiresAt),
        p.budgets.map(assetLimitToData),
      ],
      "Mesh",
    ),
    version: "V3",
  };
}

/** Parameterized Plutus V3 `refill_gate` withdraw-0 beneficiary script. */
export function refillGateScript(p: RefillGateParams): PlutusScript {
  if (p.operatingWallet.kind !== "script") {
    throw new Error("refill_gate operatingWallet must be a Script credential");
  }
  if (!/^[0-9a-fA-F]{56}$/.test(p.vestingScriptHash)) {
    throw new Error("refill_gate vestingScriptHash must be a 28-byte hex ScriptHash");
  }
  const code = requireBlueprintValidator("refill_gate.refill_gate.withdraw");
  return {
    code: applyParamsToScript(
      code,
      [
        credentialToData(p.operatingWallet),
        p.operatingTokenName,
        p.vestingScriptHash.toLowerCase(),
        credentialToData(p.owner),
      ],
      "Mesh",
    ),
    version: "V3",
  };
}

/** Register `refill_gate`'s stake credential using its reference script. */
export function registerRefillGateRef(ref: ReferencedScript): CertificatePart {
  return registerWithdrawalScriptRef(ref);
}

/** Unregister `refill_gate`'s stake credential (requires `owner` authorization). */
export function deregisterRefillGateRef(ref: ReferencedScript): CertificatePart {
  const scriptHash = resolveScriptHash(ref.script.code, ref.script.version);
  return certificate.stakeDeregistration({
    label: `deregister:${ref.name}`,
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

// ------------------------------------------------------------ Refill claim builder

export interface ClaimRefillToOperatingParams {
  /** On-chain `linear_vesting` stream UTxO being claimed. */
  vestingUtxo: UTxO;
  /** Optional reference UTxO holding unmodified library `linear_vesting`. */
  vestingRefUtxo?: UTxO;
  /** The stream's inline `VestingDatum`. */
  vestingDatum: VestingDatum;
  /** Registered `refill_gate` reference script (set as `vestingDatum.beneficiary`). */
  refillGateRef: ReferencedScript;
  /** Operating account reference script, UTxO, and current datum (preserved across Deposit). */
  operatingRef: ReferencedScript;
  operatingUtxo: UTxO;
  operatingDatum: WalletDatum;
  /** Any depositor scripts on `operating` (e.g. `asset_deposit_allow_list`). */
  depositorRefs?: readonly ReferencedScript[];
  /** Slot-aligned POSIX ms lower bound (`now` for `linear_vesting`). */
  validFrom: number;
  /** Minimum lovelace floor for a continuing vesting output (default 2 ADA). */
  minVestingLovelace?: bigint;
}

/**
 * Build a permissionless refill claim from `linear_vesting` directly into
 * `operating` via `Deposit`, authorized by `refill_gate` withdraw-0.
 *
 * 100% of the claimed vested assets enter `operating`; the caller's payer
 * wallet covers the transaction fee.
 */
export function claimRefillToOperatingParts(
  p: ClaimRefillToOperatingParams,
): { parts: PartEntry[]; claimed: Asset[] } {
  const minLovelace = p.minVestingLovelace ?? 2_000_000n;
  const remainder = requiredRemainder(p.vestingDatum, p.validFrom);
  const remainderAssets: Asset[] = [];
  if (remainder.length > 0) {
    let hasAda = false;
    for (const a of remainder) {
      const unit = a.policyId === "" ? "lovelace" : a.policyId + a.assetName;
      if (unit === "lovelace") {
        hasAda = true;
        const q = a.total < minLovelace ? minLovelace : a.total;
        if (q > 0n) remainderAssets.push({ unit, quantity: q.toString() });
      } else if (a.total > 0n) {
        remainderAssets.push({ unit, quantity: a.total.toString() });
      }
    }
    if (!hasAda && minLovelace > 0n) {
      remainderAssets.unshift({ unit: "lovelace", quantity: minLovelace.toString() });
    }
  }

  const claimed =
    remainderAssets.length === 0
      ? p.vestingUtxo.output.amount
      : subtractAssets(p.vestingUtxo.output.amount, remainderAssets);

  // Use library `claimParts` when inlining `linear_vesting`, or reference script
  // if provided; always authorize beneficiary manually via `refillGateRef`.
  const vestingParts: PartEntry[] = p.vestingRefUtxo
    ? [
        spend.plutus({
          label: "linear_vesting:claim",
          utxo: p.vestingUtxo,
          script: {
            reference: p.vestingRefUtxo,
            scriptHash: resolveScriptHash(vestingScript().code, vestingScript().version),
            version: "V3",
          },
          redeemer: { data: mConStr0([]) },
        }),
        remainderAssets.length > 0 &&
          output({
            label: "vesting-remainder",
            address: p.vestingUtxo.output.address,
            value: remainderAssets,
            datum: {
              type: "inline",
              data: vestingDatumToData(p.vestingDatum),
            },
          }),
        validity({ from: p.validFrom }),
      ]
    : claimParts({
        vestingUtxo: p.vestingUtxo,
        datum: p.vestingDatum,
        validFrom: p.validFrom,
        minUtxoLovelace: minLovelace,
        authorizer: { manual: true },
      });

  const depositParts = walletDepositRefParts({
    walletRef: p.operatingRef,
    walletUtxo: p.operatingUtxo,
    datum: p.operatingDatum,
    deposit: claimed,
    depositorRefs: p.depositorRefs,
  });

  return {
    claimed,
    parts: [
      vestingParts,
      invokeWithdrawalScriptRef(p.refillGateRef),
      depositParts,
    ],
  };
}

// ------------------------------------------------------------ Rule metadata (Decision 7.6)

export interface RuleMetadataPayload {
  version: 2;
  action: "mint" | "update_permissions";
  account: "vault" | "operating";
  rules: Record<string, MetadataValueInput>;
}

/**
 * Attach rule parameters as CIP-10 transaction metadata under
 * `TREASURY_RULE_METADATA_LABEL` (`79401`) on mint and `UpdatePermissions`
 * (Spec 1 v2 §1.8 & Decision 7.6).
 */
export function ruleParamsMetadataPart(payload: RuleMetadataPayload): MetadataPart {
  return metadata({
    metadataLabel: TREASURY_RULE_METADATA_LABEL,
    value: {
      v: payload.version,
      action: payload.action,
      account: payload.account,
      rules: payload.rules,
    },
  });
}

// Re-export addAssets for callers computing multi-asset refill/payout totals.
export { addAssets };
