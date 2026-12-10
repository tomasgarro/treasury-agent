import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  certificate,
  deserializeAddress,
  guard,
  mConStr0,
  MeshWallet,
  type NativeScript,
  networkConfig,
  type NetworkInput,
  output,
  type PlutusScript,
  referenceInput,
  resolveNativeScriptHash,
  resolveScriptHash,
  spend,
  TxBuilder,
  type UTxO,
  withdrawal,
  YaciProvider,
} from "@meshsdk/core";
import {
  applyParts,
  feeCapScript,
  fullRecipientAllowListScript,
  launchParts,
  lockParts,
  proposalTiming,
  proposeParts,
  recipientDatumCheckScript,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  type VestingDatum,
  vestingScript,
  vestingScriptAddress,
  type WalletConfig,
  walletConfigToData,
  type WalletDatum,
  walletDatumToData,
  walletSpendRedeemer,
  walletUpdatePermissionsRedeemer,
} from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import {
  buildSelfFundedWalletSpend,
  invokeWithdrawalScriptRef,
  measureSpendBudget,
  publishRefScriptsParts,
  type ReferencedScript,
  registerWithdrawalScriptRef,
  scriptByteSize,
  subtractAssets,
  walletDepositRefParts,
  walletMintRefParts,
} from "./smart-wallet-spend.js";
import {
  type AssetLimit,
  capStateToData,
  claimRefillToOperatingParts,
  hasSpec1Validators,
  initialCapState,
  initialSessionState,
  refillGateScript,
  registerRefillGateRef,
  ruleParamsMetadataPart,
  sessionKeyScript,
  sessionStateToData,
  tokenPeriodCapScript,
} from "./treasury-rules.js";

// End-to-end Spec 1 v2 integration test on Yaci DevKit:
//   1. Cold `vault` (2-of-3 M-of-N, native 2-of-3 multisig `owner` Script
//      credential) opens a `linear_vesting` refill stream targeting `refill_gate`.
//   2. Permissionless partial refill claim deposits 100% of vested ADA into hot
//      `operating` account via `refill_gate` withdraw-0 + `operating` Deposit.
//   3. Session key runs a 1-input self-funded `Spend` on `operating` with the
//      REAL compiled `token_period_cap` and `session_key` validators plus
//      `full_recipient_allow_list`, `recipient_datum_check`, and `fee_cap`,
//      recording exact execution units and signed tx size.
//   4. Over-period-cap and over-session-budget Spends fail.
//   5. `owner` (2-of-3 native multisig withdraw-0) spends over cap and leaves
//      `CapState` and `SessionState` byte-identical on chain.
//   6. Swapping `session_key` to an expired instance in one `UpdatePermissions`
//      causes session Spends to fail (`expired_key_rejected`).
//   7. Removing the session key from `operating_settings` (Propose + Apply)
//      revokes the key immediately at the wallet core.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasSpec1Validators();

const ADA = 1_000_000n;
const VAULT_TOKEN = "5641554c54"; // hex("VAULT")
const OPERATING_TOKEN = "4f5045524154494e47"; // hex("OPERATING")
const INVOICE_HASH_32B = "ab".repeat(32);

const PREPROD_MAX_TX_BYTES = 16_384;
const PREPROD_MAX_EX_MEM = 14_000_000n;
const PREPROD_MAX_EX_STEPS = 10_000_000_000n;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface DevnetAccount {
  wallet: MeshWallet;
  address: string;
  keyHash: string;
}

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for devnet state");
}

async function createAccount(
  provider: YaciProvider,
  topupsAda: string[],
): Promise<DevnetAccount> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("Account has no payment key hash");

  for (const ada of topupsAda) {
    for (let attempt = 1; ; attempt++) {
      try {
        await provider.addressTopup(address, ada);
        break;
      } catch (err) {
        if (attempt >= 6) throw err;
        await wait(1_500 * attempt);
      }
    }
  }
  if (topupsAda.length > 0) {
    await poll(
      () => provider.fetchAddressUTxOs(address),
      (utxos) => utxos.length >= topupsAda.length,
    );
  }
  return { wallet, address, keyHash: pubKeyHash };
}

async function signAndSubmit(built: BuiltTx, signers: MeshWallet[]): Promise<string> {
  await built.sign({ signers });
  await built.submit();
  return built.txHash;
}

function stripRedundantDataHash(u: UTxO): UTxO {
  if (u.output.plutusData && u.output.dataHash) {
    const { dataHash: _ignored, ...rest } = u.output;
    return { ...u, output: rest };
  }
  return u;
}

async function waitForOutputAt(
  provider: YaciProvider,
  txHash: string,
  address: string,
  alsoWaitAddress?: string,
): Promise<UTxO> {
  await waitForTx(provider, txHash, address);
  if (alsoWaitAddress && alsoWaitAddress !== address) {
    await waitForTx(provider, txHash, alsoWaitAddress);
  }
  const utxos = await provider.fetchUTxOs(txHash);
  const match = utxos.find((u) => u.output.address === address);
  if (!match) throw new Error(`Expected output from ${txHash} at ${address}`);
  return stripRedundantDataHash(match);
}

async function publishRefScripts(
  builder: TxBuilder,
  provider: YaciProvider,
  funder: DevnetAccount,
  holderAddress: string,
  scripts: ReadonlyArray<{ name: string; script: PlutusScript }>,
  excludeRefs: ReadonlyArray<{ txHash: string; outputIndex: number }>,
  batchSize = 2,
): Promise<ReferencedScript[]> {
  const excluded = new Set(excludeRefs.map((r) => `${r.txHash}#${r.outputIndex}`));
  const results: ReferencedScript[] = [];
  for (let i = 0; i < scripts.length; i += batchSize) {
    const batch = scripts.slice(i, i + batchSize);
    const built = await builder.build(publishRefScriptsParts(holderAddress, batch), {
      payer: funder.wallet,
      canSelect: (u) => !excluded.has(`${u.txHash}#${u.outputIndex}`),
    });
    const txHash = await signAndSubmit(built, [funder.wallet]);
    await waitForTx(provider, txHash, holderAddress);
    await waitForTx(provider, txHash, funder.address);
    const txUtxos = await provider.fetchUTxOs(txHash);
    for (const item of batch) {
      const builtOut = built.outputs.find((o) => o.label === `ref:${item.name}`);
      if (!builtOut) throw new Error(`Missing output for ref:${item.name}`);
      const onChain = txUtxos.find((u) => u.input.outputIndex === builtOut.outputIndex);
      if (!onChain) throw new Error(`Missing on-chain ref UTxO ${txHash}#${builtOut.outputIndex}`);
      results.push({ name: item.name, script: item.script, refUtxo: onChain });
    }
  }
  return results;
}

async function alignedPeriodWindow(
  provider: YaciProvider,
  network: NetworkInput,
  intervalMs: number,
  windowWidthSlots = 60,
): Promise<{ validFrom: number; validUntil: number; periodEnd: number }> {
  const { zeroTime, zeroSlot, slotLength } = networkConfig(network).slotConfig;
  const block = await provider.get("blocks/latest");
  const tipSlot = Number(block.slot);
  const slotStartMs = (slot: number) => zeroTime + (slot - zeroSlot) * slotLength;

  const tipMs = slotStartMs(tipSlot);
  const currentPeriodEnd = (Math.floor(tipMs / intervalMs) + 1) * intervalMs;
  const lowerSlot =
    currentPeriodEnd - tipMs < 15_000 ? Math.max(zeroSlot, tipSlot - 30) : tipSlot;
  const validFrom = slotStartMs(lowerSlot);
  const periodEnd = (Math.floor(validFrom / intervalMs) + 1) * intervalMs;
  const maxUpperSlot = zeroSlot + Math.floor((periodEnd - zeroTime) / slotLength);
  const upperSlot = Math.min(lowerSlot + windowWidthSlots, maxUpperSlot);
  const validUntil = slotStartMs(upperSlot);
  return { validFrom, validUntil, periodEnd };
}

(canRun ? describe : describe.skip)(
  "Spec 1 v2 end-to-end: vault, refill stream, token_period_cap, session_key (Yaci devnet)",
  () => {
    it("runs full lifecycle: refill -> session spend -> cap/budget/expiry/revocation rejections -> owner bypass", async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const network = await resolveNetwork(
        {
          network: "preprod",
          networkId: 0,
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
          mnemonic: [],
        },
        provider,
      );
      const builder = new TxBuilder({ network, provider });

      // Accounts: 3 founders (2-of-3 native multisig owner), bounded agent
      // session key, approved payee, and reference-script holder.
      const founder1 = await createAccount(provider, ["10000", "10000", "10000", "10000"]);
      const founder2 = await createAccount(provider, []);
      const founder3 = await createAccount(provider, []);
      const agent = await createAccount(provider, ["10", "50"]);
      const payee = await createAccount(provider, []);
      const refHolder = await createAccount(provider, []);

      const agentUtxos = await provider.fetchAddressUTxOs(agent.address);
      const agentCollateral = agentUtxos.find(
        (u) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0") === 10n * ADA,
      );
      expect(agentCollateral).toBeDefined();

      // Owner credential: 2-of-3 native M-of-N script (Option A, 0 ExUnits).
      const ownerMultisig: NativeScript = {
        type: "atLeast",
        required: 2,
        scripts: [
          { type: "sig", keyHash: founder1.keyHash },
          { type: "sig", keyHash: founder2.keyHash },
          { type: "sig", keyHash: founder3.keyHash },
        ],
      };
      const ownerHash = resolveNativeScriptHash(ownerMultisig);
      const ownerCred = { kind: "script", hash: ownerHash } as const;
      const ownerAuthParts = () => [
        guard.pubKey({ keyHash: founder1.keyHash }),
        guard.pubKey({ keyHash: founder2.keyHash }),
        withdrawal.native({ script: ownerMultisig, amount: 0n }),
      ];

      // 1. Register the native 2-of-3 owner stake credential once.
      const regOwnerBuilt = await builder.build(
        [
          guard.pubKey({ keyHash: founder1.keyHash }),
          guard.pubKey({ keyHash: founder2.keyHash }),
          certificate.stakeRegistration({
            stake: { type: "SCRIPT", value: ownerHash },
            witness: { native: ownerMultisig },
          }),
        ],
        { payer: founder1.wallet },
      );
      await waitForTx(
        provider,
        await signAndSubmit(regOwnerBuilt, [founder1.wallet, founder2.wallet]),
        founder1.address,
      );

      // 2. Launch `vault_settings` (2-of-3) and `operating_settings` (1-of-[founder1, agent]).
      const f1UtxosA = await provider.fetchAddressUTxOs(founder1.address);
      const vaultSettingsSeed = f1UtxosA[0];
      const opSettingsSeed = f1UtxosA[1];
      const vaultSettingsScript = settingsScript({
        seedUtxo: vaultSettingsSeed.input,
        proposeAuth: ownerCred,
        applyAuth: ownerCred,
        applyDelay: 0,
        settingsTokenName: SETTINGS_TOKEN_NAME,
      });
      const vaultSettingsPolicy = resolveScriptHash(
        vaultSettingsScript.code,
        vaultSettingsScript.version,
      );
      const vaultSettingsAddr = settingsScriptAddress(vaultSettingsScript, 0);
      const vaultConfig: WalletConfig = {
        members: [founder1.keyHash, founder2.keyHash, founder3.keyHash],
        threshold: 2,
      };
      const vaultSettingsDatum: SettingsDatum = {
        current: walletConfigToData(vaultConfig),
        next: null,
        nextApply: null,
      };
      const vsBuilt = await builder.build(
        [
          launchParts({
            script: vaultSettingsScript,
            seedUtxo: vaultSettingsSeed,
            datum: vaultSettingsDatum,
            applyAuth: ownerCred,
            authorizer: { manual: true },
            networkId: 0,
            minUtxoLovelace: 3_000_000n,
          }),
          ownerAuthParts(),
        ],
        {
          payer: founder1.wallet,
          canSelect: (u) =>
            u.txHash !== opSettingsSeed.input.txHash ||
            u.outputIndex !== opSettingsSeed.input.outputIndex,
        },
      );
      const vaultSettingsUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(vsBuilt, [founder1.wallet, founder2.wallet]),
        vaultSettingsAddr,
        founder1.address,
      );

      const opSettingsScript = settingsScript({
        seedUtxo: opSettingsSeed.input,
        proposeAuth: ownerCred,
        applyAuth: ownerCred,
        applyDelay: 0,
        settingsTokenName: SETTINGS_TOKEN_NAME,
      });
      const opSettingsPolicy = resolveScriptHash(
        opSettingsScript.code,
        opSettingsScript.version,
      );
      const opSettingsAddr = settingsScriptAddress(opSettingsScript, 0);
      const opConfigInitial: WalletConfig = {
        members: [founder1.keyHash, agent.keyHash],
        threshold: 1,
      };
      const opSettingsDatumInitial: SettingsDatum = {
        current: walletConfigToData(opConfigInitial),
        next: null,
        nextApply: null,
      };
      const osBuilt = await builder.build(
        [
          launchParts({
            script: opSettingsScript,
            seedUtxo: opSettingsSeed,
            datum: opSettingsDatumInitial,
            applyAuth: ownerCred,
            authorizer: { manual: true },
            networkId: 0,
            minUtxoLovelace: 3_000_000n,
          }),
          ownerAuthParts(),
        ],
        { payer: founder1.wallet },
      );
      let opSettingsUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(osBuilt, [founder1.wallet, founder2.wallet]),
        opSettingsAddr,
        founder1.address,
      );

      // 3. Derive vault, operating account, all real Spec 1 v2 rules, and refill_gate.
      const f1UtxosB = await provider.fetchAddressUTxOs(founder1.address);
      const vaultSeed = f1UtxosB[0];
      const opSeed = f1UtxosB[1];

      const vaultScript = smartWalletScript({
        seedUtxo: vaultSeed.input,
        settingsPolicy: vaultSettingsPolicy,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        walletTokenName: VAULT_TOKEN,
        admin: ownerCred,
      });
      const vaultHash = resolveScriptHash(vaultScript.code, vaultScript.version);
      const vaultAddr = smartWalletScriptAddress(vaultScript, 0);
      const vaultFeeCap = feeCapScript({
        wallet: { kind: "script", hash: vaultHash },
        walletTokenName: VAULT_TOKEN,
        maxFee: 3_000_000,
      });

      const opScript = smartWalletScript({
        seedUtxo: opSeed.input,
        settingsPolicy: opSettingsPolicy,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        walletTokenName: OPERATING_TOKEN,
        admin: ownerCred,
      });
      const opHash = resolveScriptHash(opScript.code, opScript.version);
      const opAddr = smartWalletScriptAddress(opScript, 0);
      const opCred = { kind: "script", hash: opHash } as const;

      const intervalMs = 3_600_000; // 1 hour
      const capLimits: AssetLimit[] = [{ policy: "", name: "", max: 60n * ADA }];
      const sessionBudgets: AssetLimit[] = [{ policy: "", name: "", max: 100n * ADA }];

      const { zeroTime, zeroSlot, slotLength } = networkConfig(network).slotConfig;
      const latestBlock = await provider.get("blocks/latest");
      const nowMs = zeroTime + (Number(latestBlock.slot) - zeroSlot) * slotLength;
      const liveExpiresAt = nowMs + 3_600_000;
      const expiredAt = nowMs - 60_000;

      const capScript = tokenPeriodCapScript({
        wallet: opCred,
        walletTokenName: OPERATING_TOKEN,
        owner: ownerCred,
        interval: intervalMs,
        limits: capLimits,
      });
      const liveSessionScript = sessionKeyScript({
        wallet: opCred,
        walletTokenName: OPERATING_TOKEN,
        owner: ownerCred,
        key: agent.keyHash,
        expiresAt: liveExpiresAt,
        budgets: sessionBudgets,
      });
      const expiredSessionScript = sessionKeyScript({
        wallet: opCred,
        walletTokenName: OPERATING_TOKEN,
        owner: ownerCred,
        key: agent.keyHash,
        expiresAt: expiredAt,
        budgets: sessionBudgets,
      });
      const allowListScript = fullRecipientAllowListScript({
        wallet: opCred,
        walletTokenName: OPERATING_TOKEN,
        allowed: [payee.address],
      });
      const datumCheckScript = recipientDatumCheckScript({
        wallet: opCred,
        walletTokenName: OPERATING_TOKEN,
        rules: [
          { credential: { kind: "key", hash: payee.keyHash }, check: { kind: "bytesOfLength", length: 32 } },
        ],
      });
      const opFeeCapScript = feeCapScript({
        wallet: opCred,
        walletTokenName: OPERATING_TOKEN,
        maxFee: 2_000_000,
      });

      const vestScript = vestingScript();
      const vestHash = resolveScriptHash(vestScript.code, vestScript.version);
      const gateScript = refillGateScript({
        operatingWallet: opCred,
        operatingTokenName: OPERATING_TOKEN,
        vestingScriptHash: vestHash,
        owner: ownerCred,
      });
      const gateHash = resolveScriptHash(gateScript.code, gateScript.version);

      // Publish all reference scripts (excluding vaultSeed and opSeed from selection).
      const allPublished = await publishRefScripts(
        builder,
        provider,
        founder1,
        refHolder.address,
        [
          { name: "vault", script: vaultScript },
          { name: "vault_fee_cap", script: vaultFeeCap },
          { name: "operating", script: opScript },
          { name: "token_period_cap", script: capScript },
          { name: "session_key", script: liveSessionScript },
          { name: "session_key_expired", script: expiredSessionScript },
          { name: "full_recipient_allow_list", script: allowListScript },
          { name: "recipient_datum_check", script: datumCheckScript },
          { name: "fee_cap", script: opFeeCapScript },
          { name: "refill_gate", script: gateScript },
          { name: "linear_vesting", script: vestScript },
        ],
        [vaultSeed.input, opSeed.input],
      );
      const byName = (n: string) => {
        const found = allPublished.find((r) => r.name === n);
        if (!found) throw new Error(`Missing published ref ${n}`);
        return found;
      };
      const vaultRef = byName("vault");
      const vaultFeeCapRef = byName("vault_fee_cap");
      const opRef = byName("operating");
      const capRef = byName("token_period_cap");
      const liveSessionRef = byName("session_key");
      const expiredSessionRef = byName("session_key_expired");
      const allowRef = byName("full_recipient_allow_list");
      const datumRef = byName("recipient_datum_check");
      const feeCapRef = byName("fee_cap");
      const gateRef = byName("refill_gate");
      const vestRef = byName("linear_vesting");

      const capHash = resolveScriptHash(capScript.code, capScript.version);
      const liveSessionHash = resolveScriptHash(liveSessionScript.code, liveSessionScript.version);
      const expiredSessionHash = resolveScriptHash(
        expiredSessionScript.code,
        expiredSessionScript.version,
      );
      const allowHash = resolveScriptHash(allowListScript.code, allowListScript.version);
      const datumHash = resolveScriptHash(datumCheckScript.code, datumCheckScript.version);
      const feeCapHash = resolveScriptHash(opFeeCapScript.code, opFeeCapScript.version);
      const vaultFeeCapHash = resolveScriptHash(vaultFeeCap.code, vaultFeeCap.version);

      // 4. Mint cold `vault` (funded with 2,000 tADA) and register `refill_gate`.
      const vaultDatum: WalletDatum = {
        spenders: [{ scriptHash: vaultFeeCapHash, data: 0 }],
        depositors: [],
      };
      const mintVaultBuilt = await builder.build(
        [
          walletMintRefParts({
            walletRef: vaultRef,
            walletTokenName: VAULT_TOKEN,
            seedUtxo: vaultSeed,
            datum: vaultDatum,
            admin: ownerCred,
            authorizer: { manual: true },
            registerRefs: [vaultFeeCapRef],
            networkId: 0,
            initialLovelace: 2_000n * ADA,
          }),
          registerRefillGateRef(gateRef),
          ruleParamsMetadataPart({
            version: 2,
            action: "mint",
            account: "vault",
            rules: { maxFee: 3_000_000 },
          }),
          ownerAuthParts(),
        ],
        {
          payer: founder1.wallet,
          canSelect: (u) =>
            u.txHash !== opSeed.input.txHash || u.outputIndex !== opSeed.input.outputIndex,
        },
      );
      const vaultUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(mintVaultBuilt, [founder1.wallet, founder2.wallet]),
        vaultAddr,
        founder1.address,
      );

      // 5. Mint hot `operating` account (seeded with 100 tADA) with all 5 real rules
      // and CIP-10 rule-parameter metadata (Decision 7.6).
      const activeSpenderRefs = [capRef, liveSessionRef, allowRef, datumRef, feeCapRef];
      const initialOpDatum: WalletDatum = {
        spenders: [
          { scriptHash: capHash, data: capStateToData(initialCapState(capLimits)) },
          { scriptHash: liveSessionHash, data: sessionStateToData(initialSessionState(sessionBudgets)) },
          { scriptHash: allowHash, data: 0 },
          { scriptHash: datumHash, data: 0 },
          { scriptHash: feeCapHash, data: 0 },
        ],
        depositors: [],
      };
      const mintOpBuilt = await builder.build(
        [
          walletMintRefParts({
            walletRef: opRef,
            walletTokenName: OPERATING_TOKEN,
            seedUtxo: opSeed,
            datum: initialOpDatum,
            admin: ownerCred,
            authorizer: { manual: true },
            registerRefs: activeSpenderRefs,
            networkId: 0,
            initialLovelace: 100n * ADA,
          }),
          ruleParamsMetadataPart({
            version: 2,
            action: "mint",
            account: "operating",
            rules: {
              intervalMs,
              adaPeriodCap: Number(60n * ADA),
              adaSessionBudget: Number(100n * ADA),
              expiresAtMs: liveExpiresAt,
              maxFee: 2_000_000,
            },
          }),
          ownerAuthParts(),
        ],
        { payer: founder1.wallet },
      );
      let opUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(mintOpBuilt, [founder1.wallet, founder2.wallet]),
        opAddr,
        founder1.address,
      );

      // 6. Cold `vault` (2-of-3 founders) opens a 600 tADA `linear_vesting` refill
      // stream with `beneficiary = Script(gateHash)` and `locker = ownerCred`.
      const streamStart = nowMs - 30_000; // already 50% vested so partial claim works immediately
      const streamEnd = nowMs + 30_000;
      const streamRecovery = nowMs + 90_000;
      const streamDatum: VestingDatum = {
        beneficiary: { kind: "script", hash: gateHash },
        locker: ownerCred,
        vesting: [{ policyId: "", assetName: "", total: 600n * ADA }],
        startTime: streamStart,
        endTime: streamEnd,
        recoveryTime: streamRecovery,
      };
      const openStreamBuilt = await builder.build(
        [
          guard.pubKey({ keyHash: founder1.keyHash }),
          guard.pubKey({ keyHash: founder2.keyHash }),
          invokeWithdrawalScriptRef(vaultFeeCapRef),
          spend.plutus({
            label: "vault:open-refill",
            utxo: vaultUtxo,
            script: {
              reference: vaultRef.refUtxo,
              scriptHash: vaultHash,
              version: "V3",
            },
            redeemer: { data: walletSpendRedeemer() },
          }),
          referenceInput({ utxo: vaultSettingsUtxo }),
          lockParts({ datum: streamDatum, networkId: 0 }),
          output({
            label: "wallet",
            address: vaultAddr,
            value: subtractAssets(vaultUtxo.output.amount, [
              { unit: "lovelace", quantity: (600n * ADA).toString() },
            ]),
            datum: { type: "inline", data: walletDatumToData(vaultDatum) },
          }),
        ],
        { payer: founder1.wallet },
      );
      const streamUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(openStreamBuilt, [founder1.wallet, founder2.wallet]),
        vestingScriptAddress(0),
        founder1.address,
      );

      // 7. Permissionless partial refill claim deposits 100% of vested ADA into `operating`!
      const claimTip = await provider.get("blocks/latest");
      const claimNowMs = zeroTime + (Number(claimTip.slot) - zeroSlot) * slotLength;
      const { parts: refillParts, claimed } = claimRefillToOperatingParts({
        vestingUtxo: streamUtxo,
        vestingRefUtxo: vestRef.refUtxo as UTxO,
        vestingDatum: streamDatum,
        refillGateRef: gateRef,
        operatingRef: opRef,
        operatingUtxo: opUtxo,
        operatingDatum: initialOpDatum,
        validFrom: claimNowMs,
      });
      const claimedAda = BigInt(claimed.find((a) => a.unit === "lovelace")?.quantity ?? "0");
      expect(claimedAda).toBeGreaterThan(0n);

      // Agent pays only tx fee from its 50 ADA UTxO; 100% of claimed ADA enters `operating`.
      const refillBuilt = await builder.build(refillParts, { payer: agent.wallet });
      const opBeforeRefill = BigInt(opUtxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);
      opUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(refillBuilt, [agent.wallet]),
        opAddr,
        agent.address,
      );
      const opAfterRefill = BigInt(opUtxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);
      expect(opAfterRefill).toBe(opBeforeRefill + claimedAda);
      console.log(
        `\n[E2E] Refill claim confirmed: claimed ${claimedAda} lovelace into operating ` +
          `(${opBeforeRefill} -> ${opAfterRefill}), fee=${refillBuilt.fee}`,
      );

      // 8. Session key Spend inside caps passes (1 input, 0 change, REAL compiled rules!).
      const win1 = await alignedPeriodWindow(provider, network, intervalMs);
      const payout1 = 40n * ADA;
      const spend1 = await buildSelfFundedWalletSpend({
        builder,
        walletRef: opRef,
        walletUtxo: opUtxo,
        settingsUtxo: opSettingsUtxo,
        datumForFee: (fee) => {
          const out = payout1 + fee;
          return {
            spenders: [
              { scriptHash: capHash, data: capStateToData({ period: win1.periodEnd, spent: [out] }) },
              { scriptHash: liveSessionHash, data: sessionStateToData({ spent: [out] }) },
              { scriptHash: allowHash, data: 0 },
              { scriptHash: datumHash, data: 0 },
              { scriptHash: feeCapHash, data: 0 },
            ],
            depositors: [],
          };
        },
        payouts: [
          {
            label: "payee",
            address: payee.address,
            value: [{ unit: "lovelace", quantity: payout1.toString() }],
            datum: { type: "inline", data: INVOICE_HASH_32B },
          },
        ],
        signers: [agent.keyHash],
        spenderRefs: activeSpenderRefs,
        validFrom: win1.validFrom,
        validUntil: win1.validUntil,
        collateralPayer: agent.wallet,
        collateralUtxo: agentCollateral,
        collateralReturnAddress: agent.address,
      });
      expect(spend1.built.inputs).toHaveLength(1);
      expect(spend1.built.selectedInputs).toHaveLength(0);
      expect(spend1.built.change).toHaveLength(0);

      const spend1Hash = await signAndSubmit(spend1.built, [agent.wallet]);
      const realBudget = measureSpendBudget(spend1, [opRef, ...activeSpenderRefs]);
      console.log(
        `\n[E2E REAL VALIDATORS BUDGET] signed=${realBudget.signedTxBytes} B ` +
          `(preprod 16384 B), refScripts=${realBudget.refScriptBytes} B, ` +
          `fee=${realBudget.feeLovelace}, passes=${realBudget.passes}, ` +
          `mem=${realBudget.totalExUnits.mem} (${((Number(realBudget.totalExUnits.mem) / Number(PREPROD_MAX_EX_MEM)) * 100).toFixed(2)}%), ` +
          `steps=${realBudget.totalExUnits.steps} (${((Number(realBudget.totalExUnits.steps) / Number(PREPROD_MAX_EX_STEPS)) * 100).toFixed(2)}%)`,
      );
      for (const r of realBudget.redeemers) {
        console.log(`  - ${r.label} [${r.tag}#${r.index}]: mem=${r.mem}, steps=${r.steps}`);
      }
      expect(realBudget.signedTxBytes!).toBeLessThan(PREPROD_MAX_TX_BYTES);
      expect(realBudget.totalExUnits.mem).toBeLessThan(PREPROD_MAX_EX_MEM);
      expect(realBudget.totalExUnits.steps).toBeLessThan(PREPROD_MAX_EX_STEPS);

      opUtxo = await waitForOutputAt(provider, spend1Hash, opAddr);
      const spentSoFar = payout1 + spend1.fee;

      // 9a. Over `token_period_cap` ONLY rejected (30 ADA pushes period to ~71 > 60 ADA,
      // while staying under the 100 ADA lifetime session budget).
      await expect(
        buildSelfFundedWalletSpend({
          builder,
          walletRef: opRef,
          walletUtxo: opUtxo,
          settingsUtxo: opSettingsUtxo,
          datumForFee: (fee) => {
            const next = spentSoFar + 30n * ADA + fee;
            return {
              spenders: [
                { scriptHash: capHash, data: capStateToData({ period: win1.periodEnd, spent: [next] }) },
                { scriptHash: liveSessionHash, data: sessionStateToData({ spent: [next] }) },
                { scriptHash: allowHash, data: 0 },
                { scriptHash: datumHash, data: 0 },
                { scriptHash: feeCapHash, data: 0 },
              ],
              depositors: [],
            };
          },
          payouts: [
            {
              address: payee.address,
              value: [{ unit: "lovelace", quantity: (30n * ADA).toString() }],
              datum: { type: "inline", data: INVOICE_HASH_32B },
            },
          ],
          signers: [agent.keyHash],
          spenderRefs: activeSpenderRefs,
          validFrom: win1.validFrom,
          validUntil: win1.validUntil,
          collateralPayer: agent.wallet,
          collateralUtxo: agentCollateral,
          collateralReturnAddress: agent.address,
        }),
      ).rejects.toThrow(/token_period_cap/);

      // 9b. Over `session_key` lifetime budget rejected (70 ADA > 100 ADA total).
      await expect(
        buildSelfFundedWalletSpend({
          builder,
          walletRef: opRef,
          walletUtxo: opUtxo,
          settingsUtxo: opSettingsUtxo,
          datumForFee: (fee) => {
            const next = spentSoFar + 70n * ADA + fee;
            return {
              spenders: [
                { scriptHash: capHash, data: capStateToData({ period: win1.periodEnd, spent: [next] }) },
                { scriptHash: liveSessionHash, data: sessionStateToData({ spent: [next] }) },
                { scriptHash: allowHash, data: 0 },
                { scriptHash: datumHash, data: 0 },
                { scriptHash: feeCapHash, data: 0 },
              ],
              depositors: [],
            };
          },
          payouts: [
            {
              address: payee.address,
              value: [{ unit: "lovelace", quantity: (70n * ADA).toString() }],
              datum: { type: "inline", data: INVOICE_HASH_32B },
            },
          ],
          signers: [agent.keyHash],
          spenderRefs: activeSpenderRefs,
          validFrom: win1.validFrom,
          validUntil: win1.validUntil,
          collateralPayer: agent.wallet,
          collateralUtxo: agentCollateral,
          collateralReturnAddress: agent.address,
        }),
      ).rejects.toThrow();

      // 10. Owner (2-of-3 native multisig withdraw-0) spends 120 tADA (over both
      // period cap and remaining session budget) and leaves CapState & SessionState
      // byte-identical on chain! Uses 1-input self-funded Spend so no change output
      // violates `full_recipient_allow_list`.
      const ownerPayout = 120n * ADA;
      const datumBeforeOwnerSpend = opUtxo.output.plutusData;
      const founder1UtxosForCollat = await provider.fetchAddressUTxOs(founder1.address);
      const founder1Collateral = founder1UtxosForCollat.find(
        (u) =>
          u.output.amount.length === 1 &&
          u.output.amount[0].unit === "lovelace" &&
          BigInt(u.output.amount[0].quantity) >= 5_000_000n,
      );
      if (!founder1Collateral) throw new Error("Missing pure-ADA collateral UTxO for founder1");

      const unchangedDatum: WalletDatum = {
        spenders: [
          { scriptHash: capHash, data: capStateToData({ period: win1.periodEnd, spent: [spentSoFar] }) },
          { scriptHash: liveSessionHash, data: sessionStateToData({ spent: [spentSoFar] }) },
          { scriptHash: allowHash, data: 0 },
          { scriptHash: datumHash, data: 0 },
          { scriptHash: feeCapHash, data: 0 },
        ],
        depositors: [],
      };
      const ownerSpendResult = await buildSelfFundedWalletSpend({
        builder,
        walletRef: opRef,
        walletUtxo: opUtxo,
        settingsUtxo: opSettingsUtxo,
        datumForFee: () => unchangedDatum,
        payouts: [
          {
            address: payee.address,
            value: [{ unit: "lovelace", quantity: ownerPayout.toString() }],
            datum: { type: "inline", data: INVOICE_HASH_32B },
          },
        ],
        signers: [founder1.keyHash, founder2.keyHash],
        spenderRefs: activeSpenderRefs,
        extraParts: [withdrawal.native({ script: ownerMultisig, amount: 0n })],
        collateralPayer: founder1.wallet,
        collateralUtxo: founder1Collateral,
        collateralReturnAddress: founder1.address,
      });
      opUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(ownerSpendResult.built, [founder1.wallet, founder2.wallet]),
        opAddr,
      );
      // Counters stayed byte-identical across the owner Spend.
      expect(opUtxo.output.plutusData).toBeDefined();
      expect(opUtxo.output.plutusData).toBe(datumBeforeOwnerSpend);

      // 11. Swap `session_key` to an expired instance in one `UpdatePermissions`
      // (while `agent` is still in `operating_settings`), then verify `agent`
      // Spend is rejected specifically by `session_key_expired`.
      const expiredDatum: WalletDatum = {
        spenders: [
          { scriptHash: capHash, data: capStateToData({ period: win1.periodEnd, spent: [spentSoFar] }) },
          { scriptHash: expiredSessionHash, data: sessionStateToData(initialSessionState(sessionBudgets)) },
          { scriptHash: allowHash, data: 0 },
          { scriptHash: datumHash, data: 0 },
          { scriptHash: feeCapHash, data: 0 },
        ],
        depositors: [],
      };
      const swapSessionBuilt = await builder.build(
        [
          ...ownerAuthParts(),
          certificate.stakeDeregistration({
            label: "deregister:session_key",
            stake: { type: "SCRIPT", value: liveSessionHash },
            witness: {
              plutus: { reference: liveSessionRef.refUtxo, scriptHash: liveSessionHash, version: "V3" },
              redeemer: { data: mConStr0([]) },
            },
          }),
          registerWithdrawalScriptRef(expiredSessionRef),
          spend.plutus({
            label: "operating:update-permissions",
            utxo: opUtxo,
            script: { reference: opRef.refUtxo, scriptHash: opHash, version: "V3" },
            redeemer: { data: (tx) => walletUpdatePermissionsRedeemer(tx.output("wallet")) },
          }),
          output({
            label: "wallet",
            address: opAddr,
            value: opUtxo.output.amount,
            datum: { type: "inline", data: walletDatumToData(expiredDatum) },
          }),
          ruleParamsMetadataPart({
            version: 2,
            action: "update_permissions",
            account: "operating",
            rules: { expiresAtMs: expiredAt },
          }),
        ],
        { payer: founder1.wallet },
      );
      opUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(swapSessionBuilt, [founder1.wallet, founder2.wallet]),
        opAddr,
        founder1.address,
      );

      const expiredSpenderRefs = [capRef, expiredSessionRef, allowRef, datumRef, feeCapRef];
      const win2 = await alignedPeriodWindow(provider, network, intervalMs);
      await expect(
        buildSelfFundedWalletSpend({
          builder,
          walletRef: opRef,
          walletUtxo: opUtxo,
          settingsUtxo: opSettingsUtxo,
          datumForFee: (fee) => {
            const out = 10n * ADA + fee;
            const nextCapSpent = win2.periodEnd === win1.periodEnd ? spentSoFar + out : out;
            return {
              spenders: [
                { scriptHash: capHash, data: capStateToData({ period: win2.periodEnd, spent: [nextCapSpent] }) },
                { scriptHash: expiredSessionHash, data: sessionStateToData({ spent: [out] }) },
                { scriptHash: allowHash, data: 0 },
                { scriptHash: datumHash, data: 0 },
                { scriptHash: feeCapHash, data: 0 },
              ],
              depositors: [],
            };
          },
          payouts: [
            {
              address: payee.address,
              value: [{ unit: "lovelace", quantity: (10n * ADA).toString() }],
              datum: { type: "inline", data: INVOICE_HASH_32B },
            },
          ],
          signers: [agent.keyHash],
          spenderRefs: expiredSpenderRefs,
          validFrom: win2.validFrom,
          validUntil: win2.validUntil,
          collateralPayer: agent.wallet,
          collateralUtxo: agentCollateral,
          collateralReturnAddress: agent.address,
        }),
      ).rejects.toThrow(/session_key_expired/);

      // 12. Swap back to live `session_key` and revoke `agent` in `operating_settings`
      // (Propose + Apply with 0 delay, 8s TTL), then verify `agent` Spend fails
      // specifically at `operating` core (`signed_m_of_n`).
      const restoreDatum: WalletDatum = {
        spenders: [
          { scriptHash: capHash, data: capStateToData({ period: win1.periodEnd, spent: [spentSoFar] }) },
          { scriptHash: liveSessionHash, data: sessionStateToData(initialSessionState(sessionBudgets)) },
          { scriptHash: allowHash, data: 0 },
          { scriptHash: datumHash, data: 0 },
          { scriptHash: feeCapHash, data: 0 },
        ],
        depositors: [],
      };
      const restoreBuilt = await builder.build(
        [
          ...ownerAuthParts(),
          certificate.stakeDeregistration({
            label: "deregister:session_key_expired",
            stake: { type: "SCRIPT", value: expiredSessionHash },
            witness: {
              plutus: { reference: expiredSessionRef.refUtxo, scriptHash: expiredSessionHash, version: "V3" },
              redeemer: { data: mConStr0([]) },
            },
          }),
          registerWithdrawalScriptRef(liveSessionRef),
          spend.plutus({
            label: "operating:restore-session",
            utxo: opUtxo,
            script: { reference: opRef.refUtxo, scriptHash: opHash, version: "V3" },
            redeemer: { data: (tx) => walletUpdatePermissionsRedeemer(tx.output("wallet")) },
          }),
          output({
            label: "wallet",
            address: opAddr,
            value: opUtxo.output.amount,
            datum: { type: "inline", data: walletDatumToData(restoreDatum) },
          }),
        ],
        { payer: founder1.wallet },
      );
      opUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(restoreBuilt, [founder1.wallet, founder2.wallet]),
        opAddr,
        founder1.address,
      );

      const revokeBlock = await provider.get("blocks/latest");
      const revokeFrom = zeroTime + (Number(revokeBlock.slot) - zeroSlot) * slotLength;
      const revokeTiming = { validFrom: revokeFrom, applyDelay: 0, ttlMs: 8_000 };
      const revokedConfig: WalletConfig = { members: [founder1.keyHash], threshold: 1 };
      const proposeBuilt = await builder.build(
        [
          proposeParts({
            ...revokeTiming,
            script: opSettingsScript,
            settingsUtxo: opSettingsUtxo,
            datum: opSettingsDatumInitial,
            newValue: walletConfigToData(revokedConfig),
            proposeAuth: ownerCred,
            authorizer: { manual: true },
          }),
          ownerAuthParts(),
        ],
        { payer: founder1.wallet },
      );
      opSettingsUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(proposeBuilt, [founder1.wallet, founder2.wallet]),
        opSettingsAddr,
        founder1.address,
      );
      const applyAfter = proposalTiming(revokeTiming).nextApply;
      await waitUntil(provider, applyAfter + 2_000);
      const applyBlock = await provider.get("blocks/latest");
      const applyFrom = Math.max(
        applyAfter + 1_000,
        zeroTime + (Number(applyBlock.slot) - zeroSlot) * slotLength,
      );
      const applyBuilt = await builder.build(
        [
          applyParts({
            script: opSettingsScript,
            settingsUtxo: opSettingsUtxo,
            datum: {
              current: opSettingsDatumInitial.current,
              next: walletConfigToData(revokedConfig),
              nextApply: applyAfter,
            },
            validFrom: applyFrom,
            applyAuth: ownerCred,
            authorizer: { manual: true },
          }),
          ownerAuthParts(),
        ],
        { payer: founder1.wallet },
      );
      opSettingsUtxo = await waitForOutputAt(
        provider,
        await signAndSubmit(applyBuilt, [founder1.wallet, founder2.wallet]),
        opSettingsAddr,
        founder1.address,
      );

      // Re-attempt agent Spend against revoked `operating_settings` with live rules -> rejected at `operating` core!
      const win3 = await alignedPeriodWindow(provider, network, intervalMs);
      await expect(
        buildSelfFundedWalletSpend({
          builder,
          walletRef: opRef,
          walletUtxo: opUtxo,
          settingsUtxo: opSettingsUtxo,
          datumForFee: (fee) => {
            const out = 5n * ADA + fee;
            const nextCapSpent = win3.periodEnd === win1.periodEnd ? spentSoFar + out : out;
            return {
              spenders: [
                { scriptHash: capHash, data: capStateToData({ period: win3.periodEnd, spent: [nextCapSpent] }) },
                { scriptHash: liveSessionHash, data: sessionStateToData({ spent: [out] }) },
                { scriptHash: allowHash, data: 0 },
                { scriptHash: datumHash, data: 0 },
                { scriptHash: feeCapHash, data: 0 },
              ],
              depositors: [],
            };
          },
          payouts: [
            {
              address: payee.address,
              value: [{ unit: "lovelace", quantity: (5n * ADA).toString() }],
              datum: { type: "inline", data: INVOICE_HASH_32B },
            },
          ],
          signers: [agent.keyHash],
          spenderRefs: activeSpenderRefs,
          validFrom: win3.validFrom,
          validUntil: win3.validUntil,
          collateralPayer: agent.wallet,
          collateralUtxo: agentCollateral,
          collateralReturnAddress: agent.address,
        }),
      ).rejects.toThrow(/operating/);

      console.log(
        `\n[E2E] Full Spec 1 v2 devnet lifecycle PASSED ` +
          `(script sizes: token_period_cap=${scriptByteSize(capScript)} B, ` +
          `session_key=${scriptByteSize(liveSessionScript)} B, ` +
          `refill_gate=${scriptByteSize(gateScript)} B)`,
      );
    }, 600_000);
  },
);
