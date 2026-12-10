import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type Asset,
  type BuiltTx,
  certificate,
  deserializeAddress,
  guard,
  MeshWallet,
  mint,
  type NativeScript,
  networkConfig,
  type NetworkInput,
  output,
  type PlutusScript,
  resolveNativeScriptHash,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
  withdrawal,
  YaciProvider,
} from "@meshsdk/core";
import {
  assetAllowListScript,
  feeCapScript,
  fullRecipientAllowListScript,
  launchParts,
  lovelaceSpendingPeriodLimitScript,
  recipientDatumCheckScript,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  spendingPeriodStateToData,
  spendingWindowScript,
  spendingWindowStateToData,
  type WalletConfig,
  walletConfigToData,
  type WalletDatum,
  type WalletParams,
} from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { resolveNetwork, waitForTx } from "./node.js";
import {
  buildSelfFundedSpendParts,
  buildSelfFundedWalletSpend,
  measureSpendBudget,
  publishRefScriptsParts,
  type ReferencedScript,
  scriptByteSize,
  type SpendBudgetReport,
  walletDepositRefParts,
  walletMintRefParts,
} from "./smart-wallet-spend.js";

// Step 2 spike on Yaci DevKit:
//   (a) Prove MeshJS 2.0.1 can build and submit a smart-wallet `Spend` whose
//       only spent input is the account and which pays its own fee (zero payer
//       inputs, zero change outputs; manager supplies collateral only), and
//       compare against naive two-pass without `options.fee`.
//   (b) Measure transaction size (unsigned & signed), reference-script size,
//       fee, and per-redeemer execution units for:
//       - Config 1: operating account with smart_wallet + 5 withdrawal rules
//         (full_recipient_allow_list, recipient_datum_check, fee_cap, plus
//         library stateful stand-ins for token_period_cap and session_key).
//       - Config 2: 7-rule multi-asset upper-bound stress test (adds
//         asset_allow_list for multi-asset scan overhead and spending_window
//         for extra stateful headroom, moving both ADA and a native token).
//
// Gated on INDEXER_URL so `just test-off-chain` skips cleanly with no devnet
// and `just test` runs it automatically against the ephemeral Yaci devnet.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";

const ADA = 1_000_000n;
const WALLET_TOKEN_NAME = "4f5045524154494e47"; // hex("OPERATING")
const INVOICE_HASH_32B = "ab".repeat(32);
const BAD_INVOICE_HASH_16B = "cd".repeat(16);

// Cardano preprod Conway protocol limits for headroom comparisons.
const PREPROD_MAX_TX_BYTES = 16_384;
const PREPROD_MAX_REF_SCRIPT_BYTES = 204_800;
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
  if (!pubKeyHash) throw new Error("Account address has no payment key hash");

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

async function signAndSubmit(built: BuiltTx, signer?: MeshWallet): Promise<string> {
  if (signer) {
    await built.sign({ signers: signer });
  } else {
    await built.sign();
  }
  await built.submit();
  return built.txHash;
}

async function waitForOutputAtAddress(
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
  if (!match) {
    throw new Error(`Expected output from ${txHash} at ${address}`);
  }
  // Yaci Store's UTxO responses may include a dataHash computed over re-encoded
  // CBOR alongside inline plutusData; MeshJS 2.0.1 validates dataHash against
  // raw plutusData bytes, so strip redundant dataHash when inline data is present.
  if (match.output.plutusData && match.output.dataHash) {
    const { dataHash: _ignored, ...restOutput } = match.output;
    return { ...match, output: restOutput };
  }
  return match;
}

/** Publish scripts in small batches so each tx stays well under 16 KB. */
async function publishRefScripts(
  builder: TxBuilder,
  provider: YaciProvider,
  funder: DevnetAccount,
  holderAddress: string,
  scripts: ReadonlyArray<{ name: string; script: PlutusScript }>,
  excludeOutRef: { txHash: string; outputIndex: number },
  batchSize = 2,
): Promise<ReferencedScript[]> {
  const results: ReferencedScript[] = [];
  for (let i = 0; i < scripts.length; i += batchSize) {
    const batch = scripts.slice(i, i + batchSize);
    const parts = publishRefScriptsParts(holderAddress, batch);
    const built = await builder.build(parts, {
      payer: funder.wallet,
      canSelect: (u) =>
        u.txHash !== excludeOutRef.txHash || u.outputIndex !== excludeOutRef.outputIndex,
    });
    const txHash = await signAndSubmit(built, funder.wallet);
    await waitForTx(provider, txHash, holderAddress);
    await waitForTx(provider, txHash, funder.address);
    const txUtxos = await provider.fetchUTxOs(txHash);
    for (const item of batch) {
      const builtOut = built.outputs.find((o) => o.label === `ref:${item.name}`);
      if (!builtOut) throw new Error(`Missing built output for ref:${item.name}`);
      const onChain = txUtxos.find((u) => u.input.outputIndex === builtOut.outputIndex);
      if (!onChain) {
        throw new Error(`Missing on-chain ref UTxO ${txHash}#${builtOut.outputIndex}`);
      }
      results.push({ name: item.name, script: item.script, refUtxo: onChain });
    }
  }
  return results;
}

/** Compute slot-aligned [validFrom, validUntil] guaranteed inside one `interval` bucket. */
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

  // Back up slightly if we are within 15s of a period rollover so [lower, upper]
  // never straddles the period boundary.
  const tipMs = slotStartMs(tipSlot);
  const currentPeriodEnd = (Math.floor(tipMs / intervalMs) + 1) * intervalMs;
  const remainingMs = currentPeriodEnd - tipMs;
  const lowerSlot = remainingMs < 15_000 ? Math.max(zeroSlot, tipSlot - 30) : tipSlot;
  const validFrom = slotStartMs(lowerSlot);
  const periodEnd = (Math.floor(validFrom / intervalMs) + 1) * intervalMs;
  const maxUpperSlot = zeroSlot + Math.floor((periodEnd - zeroTime) / slotLength);
  const upperSlot = Math.min(lowerSlot + windowWidthSlots, maxUpperSlot);
  const validUntil = slotStartMs(upperSlot);

  if (validUntil <= validFrom) {
    throw new Error(`Invalid validity window: [${validFrom}, ${validUntil}]`);
  }
  return { validFrom, validUntil, periodEnd };
}

function pct(value: bigint | number, limit: bigint | number): string {
  const ratio = (Number(value) / Number(limit)) * 100;
  return `${ratio.toFixed(2)}%`;
}

function formatBudgetReport(
  title: string,
  report: SpendBudgetReport,
  refs: readonly ReferencedScript[],
  limits: { maxTxBytes: number; maxExMem: bigint; maxExSteps: bigint },
): string {
  const lines: string[] = [];
  lines.push(`\n=== ${title} ===`);
  lines.push(
    `Tx size: unsigned=${report.unsignedTxBytes} B, signed=${report.signedTxBytes ?? "?"} B ` +
      `(devnet limit ${limits.maxTxBytes} B: ${pct(report.signedTxBytes ?? report.unsignedTxBytes, limits.maxTxBytes)}; ` +
      `preprod ${PREPROD_MAX_TX_BYTES} B: ${pct(report.signedTxBytes ?? report.unsignedTxBytes, PREPROD_MAX_TX_BYTES)})`,
  );
  lines.push(
    `Ref scripts (${refs.length}): ${report.refScriptBytes} B ` +
      `(preprod limit ${PREPROD_MAX_REF_SCRIPT_BYTES} B: ${pct(report.refScriptBytes, PREPROD_MAX_REF_SCRIPT_BYTES)})`,
  );
  for (const r of refs) {
    lines.push(`  - ${r.name}: ${scriptByteSize(r.script)} B`);
  }
  lines.push(
    `Fee: ${report.feeLovelace} lovelace (${(Number(report.feeLovelace) / 1e6).toFixed(6)} ADA) ` +
      `[passes=${report.passes}, inputs=${report.inputs}, selectedInputs=${report.selectedInputs}, ` +
      `outputs=${report.outputs}, change=${report.changeOutputs}, warnings=${JSON.stringify(report.warnings)}]`,
  );
  lines.push(
    `Total ExUnits: mem=${report.totalExUnits.mem} ` +
      `(devnet ${pct(report.totalExUnits.mem, limits.maxExMem)} / preprod ${pct(report.totalExUnits.mem, PREPROD_MAX_EX_MEM)}), ` +
      `steps=${report.totalExUnits.steps} ` +
      `(devnet ${pct(report.totalExUnits.steps, limits.maxExSteps)} / preprod ${pct(report.totalExUnits.steps, PREPROD_MAX_EX_STEPS)})`,
  );
  lines.push("Per-redeemer breakdown:");
  for (const r of report.redeemers) {
    lines.push(
      `  - ${r.label} [${r.tag}#${r.index}]: mem=${r.mem} (${pct(r.mem, PREPROD_MAX_EX_MEM)}), ` +
        `steps=${r.steps} (${pct(r.steps, PREPROD_MAX_EX_STEPS)})`,
    );
  }
  return lines.join("\n");
}

(canRun ? describe : describe.skip)("Smart wallet self-funded Spend & budget spike (Yaci devnet)", () => {
  it("verifies account-pays-own-fee Spend (step 2a) and measures 5-rule & 7-rule budgets (step 2b)", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // Fetch live devnet protocol parameters for exact headroom reporting.
    const rawParams = await provider.get("epochs/parameters");
    const devnetLimits = {
      maxTxBytes: Number(rawParams?.max_tx_size ?? PREPROD_MAX_TX_BYTES),
      maxExMem: BigInt(rawParams?.max_tx_ex_mem ?? PREPROD_MAX_EX_MEM),
      maxExSteps: BigInt(rawParams?.max_tx_ex_steps ?? PREPROD_MAX_EX_STEPS),
    };
    console.log(
      "\n[SPIKE] Devnet protocol parameters:",
      JSON.stringify({
        max_tx_size: rawParams?.max_tx_size,
        max_tx_ex_mem: rawParams?.max_tx_ex_mem,
        max_tx_ex_steps: rawParams?.max_tx_ex_steps,
        min_fee_a: rawParams?.min_fee_a,
        min_fee_b: rawParams?.min_fee_b,
        min_fee_ref_script_cost_per_byte: rawParams?.min_fee_ref_script_cost_per_byte,
        price_mem: rawParams?.price_mem,
        price_step: rawParams?.price_step,
      }),
    );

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

    // Throwaway devnet accounts. Give `manager` a 10 ADA collateral UTxO AND a
    // 50 ADA spendable UTxO so we prove MeshJS selects zero manager payment inputs
    // even when one is available.
    const owner = await createAccount(provider, ["10000", "10000", "10000"]);
    const manager = await createAccount(provider, ["10", "50"]);
    const payee1 = await createAccount(provider, []);
    const payee2 = await createAccount(provider, []);
    const refHolder = await createAccount(provider, []);
    const outsider = await createAccount(provider, []);

    const managerUtxos = await provider.fetchAddressUTxOs(manager.address);
    const managerCollateral = managerUtxos.find(
      (u) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0") === 10n * ADA,
    );
    expect(managerCollateral).toBeDefined();

    // Launch account-config Settings (library `settings`, NOT `settings_typed`).
    const ownerUtxos0 = await builder.readPayer(owner.wallet);
    const settingsSeed = ownerUtxos0.utxos[0];
    expect(settingsSeed).toBeDefined();
    const settingsParams: SettingsParams = {
      seedUtxo: { txHash: settingsSeed.txHash, outputIndex: settingsSeed.outputIndex },
      proposeAuth: { kind: "key", hash: owner.keyHash },
      applyAuth: { kind: "key", hash: owner.keyHash },
      applyDelay: 0,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    };
    const settings = settingsScript(settingsParams);
    const settingsPolicy = resolveScriptHash(settings.code, settings.version);
    const settingsAddr = settingsScriptAddress(settings, 0);
    const walletConfig: WalletConfig = {
      members: [owner.keyHash, manager.keyHash],
      threshold: 1,
    };
    const settingsDatum: SettingsDatum = {
      current: walletConfigToData(walletConfig),
      next: null,
      nextApply: null,
    };
    const settingsBuilt = await builder.build(
      launchParts({
        script: settings,
        seedUtxo: toMeshUtxo(settingsSeed),
        datum: settingsDatum,
        applyAuth: { kind: "key", hash: owner.keyHash },
        networkId: 0,
      }),
      { payer: owner.wallet },
    );
    const settingsTxHash = await signAndSubmit(settingsBuilt, owner.wallet);
    const settingsUtxo = await waitForOutputAtAddress(provider, settingsTxHash, settingsAddr, owner.address);

    // =========================================================================
    // Config 1: Operating account with 5 withdrawal rules (target v2 shape)
    // =========================================================================
    const ownerUtxos1 = await builder.readPayer(owner.wallet);
    const walletSeed1 = ownerUtxos1.utxos[0];
    const walletParams1: WalletParams = {
      seedUtxo: { txHash: walletSeed1.txHash, outputIndex: walletSeed1.outputIndex },
      settingsPolicy,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: WALLET_TOKEN_NAME,
      admin: { kind: "key", hash: owner.keyHash },
    };
    const walletScript1 = smartWalletScript(walletParams1);
    const walletHash1 = resolveScriptHash(walletScript1.code, walletScript1.version);
    const walletAddr1 = smartWalletScriptAddress(walletScript1, 0);
    const walletCred1 = { kind: "script", hash: walletHash1 } as const;

    const interval1 = 3_600_000; // 1 hour (demo-numbers.md)
    const capProxy1 = lovelaceSpendingPeriodLimitScript({
      wallet: walletCred1,
      walletTokenName: WALLET_TOKEN_NAME,
      interval: interval1,
      maxSpend: 300_000_000,
    });
    const sessionProxy1 = lovelaceSpendingPeriodLimitScript({
      wallet: walletCred1,
      walletTokenName: WALLET_TOKEN_NAME,
      interval: 86_400_000, // 24 hours — distinct hash from capProxy1
      maxSpend: 500_000_000,
    });
    const allowList1 = fullRecipientAllowListScript({
      wallet: walletCred1,
      walletTokenName: WALLET_TOKEN_NAME,
      allowed: [payee1.address, payee2.address, owner.address],
    });
    const datumCheck1 = recipientDatumCheckScript({
      wallet: walletCred1,
      walletTokenName: WALLET_TOKEN_NAME,
      rules: [
        { credential: { kind: "key", hash: payee1.keyHash }, check: { kind: "bytesOfLength", length: 32 } },
        { credential: { kind: "key", hash: payee2.keyHash }, check: { kind: "bytesOfLength", length: 32 } },
      ],
    });
    const feeCap1 = feeCapScript({
      wallet: walletCred1,
      walletTokenName: WALLET_TOKEN_NAME,
      maxFee: 3_000_000,
    });

    const published1 = await publishRefScripts(
      builder,
      provider,
      owner,
      refHolder.address,
      [
        { name: "smart_wallet", script: walletScript1 },
        { name: "token_period_cap(proxy:period_limit)", script: capProxy1 },
        { name: "session_key(proxy:period_limit_2)", script: sessionProxy1 },
        { name: "full_recipient_allow_list", script: allowList1 },
        { name: "recipient_datum_check", script: datumCheck1 },
        { name: "fee_cap", script: feeCap1 },
      ],
      { txHash: walletSeed1.txHash, outputIndex: walletSeed1.outputIndex },
    );
    const [walletRef1, ...spenderRefs1] = published1;
    const capHash1 = resolveScriptHash(capProxy1.code, capProxy1.version);
    const sessionHash1 = resolveScriptHash(sessionProxy1.code, sessionProxy1.version);
    const allowHash1 = resolveScriptHash(allowList1.code, allowList1.version);
    const datumHash1 = resolveScriptHash(datumCheck1.code, datumCheck1.version);
    const feeCapHash1 = resolveScriptHash(feeCap1.code, feeCap1.version);

    const initialDatum1: WalletDatum = {
      spenders: [
        { scriptHash: capHash1, data: spendingPeriodStateToData({ period: 0, accSpend: 0 }) },
        { scriptHash: sessionHash1, data: spendingPeriodStateToData({ period: 0, accSpend: 0 }) },
        { scriptHash: allowHash1, data: 0 },
        { scriptHash: datumHash1, data: 0 },
        { scriptHash: feeCapHash1, data: 0 },
      ],
      depositors: [],
    };

    // Mint Config 1 wallet with all 5 rules registered via reference scripts.
    const mintBuilt1 = await builder.build(
      walletMintRefParts({
        walletRef: walletRef1,
        walletTokenName: WALLET_TOKEN_NAME,
        seedUtxo: toMeshUtxo(walletSeed1),
        datum: initialDatum1,
        admin: { kind: "key", hash: owner.keyHash },
        registerRefs: spenderRefs1,
        networkId: 0,
      }),
      { payer: owner.wallet },
    );
    const mintHash1 = await signAndSubmit(mintBuilt1, owner.wallet);
    const mintedUtxo1 = await waitForOutputAtAddress(provider, mintHash1, walletAddr1, owner.address);

    // Deposit 1,000 tADA into the operating account.
    const depBuilt1 = await builder.build(
      walletDepositRefParts({
        walletRef: walletRef1,
        walletUtxo: mintedUtxo1,
        datum: initialDatum1,
        deposit: [{ unit: "lovelace", quantity: (1_000n * ADA).toString() }],
      }),
      { payer: owner.wallet },
    );
    const depHash1 = await signAndSubmit(depBuilt1, owner.wallet);
    const fundedUtxo1 = await waitForOutputAtAddress(provider, depHash1, walletAddr1, owner.address);

    const payoutAda = 50n * ADA;
    const win1 = await alignedPeriodWindow(provider, network, interval1);
    const sessionPeriodEnd1 = (Math.floor(win1.validFrom / 86_400_000) + 1) * 86_400_000;

    const datumForFee1 = (fee: bigint): WalletDatum => {
      const outflow = Number(payoutAda + fee);
      return {
        spenders: [
          { scriptHash: capHash1, data: spendingPeriodStateToData({ period: win1.periodEnd, accSpend: outflow }) },
          { scriptHash: sessionHash1, data: spendingPeriodStateToData({ period: sessionPeriodEnd1, accSpend: outflow }) },
          { scriptHash: allowHash1, data: 0 },
          { scriptHash: datumHash1, data: 0 },
          { scriptHash: feeCapHash1, data: 0 },
        ],
        depositors: [],
      };
    };

    // Empirical check: without `options.fee`, an estimated fee reduction leaves
    // a small residual `rest` (1..minCoin) that forces MeshJS coin selection to
    // pull a manager input and emit a change output to manager's unapproved
    // address, which `full_recipient_allow_list` rejects.
    const naiveEstimateFee = 1_500_000n;
    const naiveParts = buildSelfFundedSpendParts(
      {
        walletRef: walletRef1,
        walletUtxo: fundedUtxo1,
        settingsUtxo,
        datumForFee: datumForFee1,
        payouts: [
          {
            label: "payee1",
            address: payee1.address,
            value: [{ unit: "lovelace", quantity: payoutAda.toString() }],
            datum: { type: "inline", data: INVOICE_HASH_32B },
          },
        ],
        signers: [manager.keyHash],
        spenderRefs: spenderRefs1,
        validFrom: win1.validFrom,
        validUntil: win1.validUntil,
        collateralUtxo: managerCollateral,
        collateralReturnAddress: manager.address,
      },
      naiveEstimateFee,
    );
    let naiveOutcome = "unexpectedly succeeded";
    try {
      const naiveBuilt = await builder.build(naiveParts, { payer: manager.wallet });
      naiveOutcome =
        `built with selectedInputs=${naiveBuilt.selectedInputs.length}, ` +
        `change=${naiveBuilt.change.length}, fee=${naiveBuilt.fee}`;
    } catch (err) {
      naiveOutcome = `rejected as expected without options.fee (${String(err).slice(0, 180)})`;
    }
    console.log("\n[SPIKE 2a] Naive build without options.fee:", naiveOutcome);

    // Step 2(a) + 2(b) Config 1: Self-funded Spend via `options.fee` convergence.
    const spendRes1 = await buildSelfFundedWalletSpend({
      builder,
      walletRef: walletRef1,
      walletUtxo: fundedUtxo1,
      settingsUtxo,
      datumForFee: datumForFee1,
      payouts: [
        {
          label: "payee1",
          address: payee1.address,
          value: [{ unit: "lovelace", quantity: payoutAda.toString() }],
          datum: { type: "inline", data: INVOICE_HASH_32B },
        },
      ],
      signers: [manager.keyHash],
      spenderRefs: spenderRefs1,
      validFrom: win1.validFrom,
      validUntil: win1.validUntil,
      collateralPayer: manager.wallet,
      collateralUtxo: managerCollateral,
      collateralReturnAddress: manager.address,
    });

    // Strict Step 2(a) invariants before submission.
    expect(spendRes1.built.inputs).toHaveLength(1);
    expect(spendRes1.built.inputs[0].txHash).toBe(fundedUtxo1.input.txHash);
    expect(spendRes1.built.inputs[0].outputIndex).toBe(fundedUtxo1.input.outputIndex);
    expect(spendRes1.built.selectedInputs).toHaveLength(0);
    expect(spendRes1.built.change).toHaveLength(0);
    expect(spendRes1.built.outputs).toHaveLength(2);
    expect(spendRes1.built.warnings.some((w) => w.code === "FEE_ABOVE_MINIMUM")).toBe(false);
    expect(spendRes1.built.collateral?.inputs).toHaveLength(1);
    expect(spendRes1.built.collateral?.inputs[0].txHash).toBe(managerCollateral!.input.txHash);

    // Sign with manager ONLY, submit to Yaci DevKit, and confirm on chain.
    const spendHash1 = await signAndSubmit(spendRes1.built, manager.wallet);
    const report1 = measureSpendBudget(spendRes1, published1);
    console.log(
      formatBudgetReport(
        "SPIKE 2b Config 1: 5-rule operating account (ADA payout + 32B invoice datum)",
        report1,
        published1,
        devnetLimits,
      ),
    );

    const contUtxo1 = await waitForOutputAtAddress(provider, spendHash1, walletAddr1);
    const beforeAda1 = BigInt(
      fundedUtxo1.output.amount.find((a) => a.unit === "lovelace")!.quantity,
    );
    const afterAda1 = BigInt(
      contUtxo1.output.amount.find((a) => a.unit === "lovelace")!.quantity,
    );
    expect(beforeAda1 - afterAda1).toBe(payoutAda + spendRes1.fee);

    // Negative controls on Config 1: unapproved recipient & bad invoice datum hash.
    await expect(
      buildSelfFundedWalletSpend({
        builder,
        walletRef: walletRef1,
        walletUtxo: contUtxo1,
        settingsUtxo,
        datumForFee: (fee) => {
          const outflow = Number(payoutAda + spendRes1.fee + payoutAda + fee);
          return {
            spenders: [
              { scriptHash: capHash1, data: spendingPeriodStateToData({ period: win1.periodEnd, accSpend: outflow }) },
              { scriptHash: sessionHash1, data: spendingPeriodStateToData({ period: sessionPeriodEnd1, accSpend: outflow }) },
              { scriptHash: allowHash1, data: 0 },
              { scriptHash: datumHash1, data: 0 },
              { scriptHash: feeCapHash1, data: 0 },
            ],
            depositors: [],
          };
        },
        payouts: [
          {
            address: outsider.address,
            value: [{ unit: "lovelace", quantity: payoutAda.toString() }],
          },
        ],
        signers: [manager.keyHash],
        spenderRefs: spenderRefs1,
        validFrom: win1.validFrom,
        validUntil: win1.validUntil,
        collateralPayer: manager.wallet,
        collateralUtxo: managerCollateral,
        collateralReturnAddress: manager.address,
      }),
    ).rejects.toThrow();

    await expect(
      buildSelfFundedWalletSpend({
        builder,
        walletRef: walletRef1,
        walletUtxo: contUtxo1,
        settingsUtxo,
        datumForFee: (fee) => {
          const outflow = Number(payoutAda + spendRes1.fee + payoutAda + fee);
          return {
            spenders: [
              { scriptHash: capHash1, data: spendingPeriodStateToData({ period: win1.periodEnd, accSpend: outflow }) },
              { scriptHash: sessionHash1, data: spendingPeriodStateToData({ period: sessionPeriodEnd1, accSpend: outflow }) },
              { scriptHash: allowHash1, data: 0 },
              { scriptHash: datumHash1, data: 0 },
              { scriptHash: feeCapHash1, data: 0 },
            ],
            depositors: [],
          };
        },
        payouts: [
          {
            address: payee1.address,
            value: [{ unit: "lovelace", quantity: payoutAda.toString() }],
            datum: { type: "inline", data: BAD_INVOICE_HASH_16B },
          },
        ],
        signers: [manager.keyHash],
        spenderRefs: spenderRefs1,
        validFrom: win1.validFrom,
        validUntil: win1.validUntil,
        collateralPayer: manager.wallet,
        collateralUtxo: managerCollateral,
        collateralReturnAddress: manager.address,
      }),
    ).rejects.toThrow();

    // =========================================================================
    // Config 2: 7-rule multi-asset upper-bound stress test (8 Plutus V3 scripts)
    // Adds asset_allow_list (multi-asset scan) + spending_window (extra stateful
    // rule headroom for pause_gate / Settings read / swap_floor) and moves ADA
    // plus a native test token in one Spend.
    // =========================================================================
    const tokenNativeScript: NativeScript = { type: "sig", keyHash: owner.keyHash };
    const tokenPolicy = resolveNativeScriptHash(tokenNativeScript);
    const tokenNameHex = "4d494e"; // hex("MIN")
    const tokenUnit = tokenPolicy + tokenNameHex;
    const tokenSupply = 50_000_000_000n;
    const tokenPayout = 5_000_000_000n;

    const mintTokenBuilt = await builder.build(
      [
        mint.native({ script: tokenNativeScript, assets: { [tokenNameHex]: tokenSupply } }),
        output({
          address: owner.address,
          value: { lovelace: 5n * ADA, [tokenUnit]: tokenSupply },
        }),
      ],
      { payer: owner.wallet },
    );
    const mintTokenHash = await signAndSubmit(mintTokenBuilt, owner.wallet);
    await waitForTx(provider, mintTokenHash, owner.address);

    const ownerUtxos2 = await provider.fetchAddressUTxOs(owner.address);
    // Pick a pure-ADA seed UTxO so the minted token stays available for deposit.
    const walletSeed2 = ownerUtxos2.find((u) => u.output.amount.length === 1);
    expect(walletSeed2).toBeDefined();

    const walletParams2: WalletParams = {
      seedUtxo: walletSeed2!.input,
      settingsPolicy,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: WALLET_TOKEN_NAME,
      admin: { kind: "key", hash: owner.keyHash },
    };
    const walletScript2 = smartWalletScript(walletParams2);
    const walletHash2 = resolveScriptHash(walletScript2.code, walletScript2.version);
    const walletAddr2 = smartWalletScriptAddress(walletScript2, 0);
    const walletCred2 = { kind: "script", hash: walletHash2 } as const;

    const capProxy2 = lovelaceSpendingPeriodLimitScript({
      wallet: walletCred2,
      walletTokenName: WALLET_TOKEN_NAME,
      interval: interval1,
      maxSpend: 300_000_000,
    });
    const assetScanProxy2 = assetAllowListScript({
      wallet: walletCred2,
      walletTokenName: WALLET_TOKEN_NAME,
      allowed: [[tokenPolicy, [tokenNameHex]]],
    });
    const sessionProxy2 = lovelaceSpendingPeriodLimitScript({
      wallet: walletCred2,
      walletTokenName: WALLET_TOKEN_NAME,
      interval: 86_400_000,
      maxSpend: 500_000_000,
    });
    const extraStatefulProxy2 = spendingWindowScript({
      wallet: walletCred2,
      walletTokenName: WALLET_TOKEN_NAME,
      window: 120_000,
    });
    const allowList2 = fullRecipientAllowListScript({
      wallet: walletCred2,
      walletTokenName: WALLET_TOKEN_NAME,
      allowed: [payee1.address, payee2.address, owner.address],
    });
    const datumCheck2 = recipientDatumCheckScript({
      wallet: walletCred2,
      walletTokenName: WALLET_TOKEN_NAME,
      rules: [
        { credential: { kind: "key", hash: payee1.keyHash }, check: { kind: "bytesOfLength", length: 32 } },
        { credential: { kind: "key", hash: payee2.keyHash }, check: { kind: "bytesOfLength", length: 32 } },
      ],
    });
    const feeCap2 = feeCapScript({
      wallet: walletCred2,
      walletTokenName: WALLET_TOKEN_NAME,
      maxFee: 3_000_000,
    });

    const published2 = await publishRefScripts(
      builder,
      provider,
      owner,
      refHolder.address,
      [
        { name: "smart_wallet", script: walletScript2 },
        { name: "token_period_cap(proxy:period_limit)", script: capProxy2 },
        { name: "token_period_cap(proxy:asset_allow_list)", script: assetScanProxy2 },
        { name: "session_key(proxy:period_limit_2)", script: sessionProxy2 },
        { name: "extra_headroom(proxy:spending_window)", script: extraStatefulProxy2 },
        { name: "full_recipient_allow_list", script: allowList2 },
        { name: "recipient_datum_check", script: datumCheck2 },
        { name: "fee_cap", script: feeCap2 },
      ],
      walletSeed2!.input,
    );
    const [walletRef2, ...spenderRefs2] = published2;
    const capHash2 = resolveScriptHash(capProxy2.code, capProxy2.version);
    const assetHash2 = resolveScriptHash(assetScanProxy2.code, assetScanProxy2.version);
    const sessionHash2 = resolveScriptHash(sessionProxy2.code, sessionProxy2.version);
    const windowHash2 = resolveScriptHash(extraStatefulProxy2.code, extraStatefulProxy2.version);
    const allowHash2 = resolveScriptHash(allowList2.code, allowList2.version);
    const datumHash2 = resolveScriptHash(datumCheck2.code, datumCheck2.version);
    const feeCapHash2 = resolveScriptHash(feeCap2.code, feeCap2.version);

    const initialDatum2: WalletDatum = {
      spenders: [
        { scriptHash: capHash2, data: spendingPeriodStateToData({ period: 0, accSpend: 0 }) },
        { scriptHash: assetHash2, data: 0 },
        { scriptHash: sessionHash2, data: spendingPeriodStateToData({ period: 0, accSpend: 0 }) },
        { scriptHash: windowHash2, data: spendingWindowStateToData({ lastUpper: 0 }) },
        { scriptHash: allowHash2, data: 0 },
        { scriptHash: datumHash2, data: 0 },
        { scriptHash: feeCapHash2, data: 0 },
      ],
      depositors: [],
    };

    const mintBuilt2 = await builder.build(
      walletMintRefParts({
        walletRef: walletRef2,
        walletTokenName: WALLET_TOKEN_NAME,
        seedUtxo: walletSeed2!,
        datum: initialDatum2,
        admin: { kind: "key", hash: owner.keyHash },
        registerRefs: spenderRefs2,
        networkId: 0,
      }),
      { payer: owner.wallet },
    );
    const mintHash2 = await signAndSubmit(mintBuilt2, owner.wallet);
    const mintedUtxo2 = await waitForOutputAtAddress(provider, mintHash2, walletAddr2, owner.address);

    const depositAssets2: Asset[] = [
      { unit: "lovelace", quantity: (1_000n * ADA).toString() },
      { unit: tokenUnit, quantity: tokenSupply.toString() },
    ];
    const depBuilt2 = await builder.build(
      walletDepositRefParts({
        walletRef: walletRef2,
        walletUtxo: mintedUtxo2,
        datum: initialDatum2,
        deposit: depositAssets2,
      }),
      { payer: owner.wallet },
    );
    const depHash2 = await signAndSubmit(depBuilt2, owner.wallet);
    const fundedUtxo2 = await waitForOutputAtAddress(provider, depHash2, walletAddr2, owner.address);

    const win2 = await alignedPeriodWindow(provider, network, interval1, 60);
    const sessionPeriodEnd2 = (Math.floor(win2.validFrom / 86_400_000) + 1) * 86_400_000;

    const spendRes2 = await buildSelfFundedWalletSpend({
      builder,
      walletRef: walletRef2,
      walletUtxo: fundedUtxo2,
      settingsUtxo,
      datumForFee: (fee) => {
        const outflow = Number(payoutAda + fee);
        return {
          spenders: [
            { scriptHash: capHash2, data: spendingPeriodStateToData({ period: win2.periodEnd, accSpend: outflow }) },
            { scriptHash: assetHash2, data: 0 },
            { scriptHash: sessionHash2, data: spendingPeriodStateToData({ period: sessionPeriodEnd2, accSpend: outflow }) },
            { scriptHash: windowHash2, data: spendingWindowStateToData({ lastUpper: win2.validUntil }) },
            { scriptHash: allowHash2, data: 0 },
            { scriptHash: datumHash2, data: 0 },
            { scriptHash: feeCapHash2, data: 0 },
          ],
          depositors: [],
        };
      },
      payouts: [
        {
          label: "payee1-multi-asset",
          address: payee1.address,
          value: [
            { unit: "lovelace", quantity: payoutAda.toString() },
            { unit: tokenUnit, quantity: tokenPayout.toString() },
          ],
          datum: { type: "inline", data: INVOICE_HASH_32B },
        },
      ],
      signers: [manager.keyHash],
      spenderRefs: spenderRefs2,
      validFrom: win2.validFrom,
      validUntil: win2.validUntil,
      collateralPayer: manager.wallet,
      collateralUtxo: managerCollateral,
      collateralReturnAddress: manager.address,
    });

    expect(spendRes2.built.inputs).toHaveLength(1);
    expect(spendRes2.built.selectedInputs).toHaveLength(0);
    expect(spendRes2.built.change).toHaveLength(0);
    expect(spendRes2.built.outputs).toHaveLength(2);

    const spendHash2 = await signAndSubmit(spendRes2.built, manager.wallet);
    const report2 = measureSpendBudget(spendRes2, published2);
    console.log(
      formatBudgetReport(
        "SPIKE 2b Config 2: 7-rule stress test (8 Plutus V3 scripts, ADA + native token payout)",
        report2,
        published2,
        devnetLimits,
      ),
    );

    const contUtxo2 = await waitForOutputAtAddress(provider, spendHash2, walletAddr2);
    const remainingTokens = BigInt(
      contUtxo2.output.amount.find((a) => a.unit === tokenUnit)?.quantity ?? "0",
    );
    expect(remainingTokens).toBe(tokenSupply - tokenPayout);

    // Assert both configurations stay comfortably within Cardano preprod limits.
    for (const report of [report1, report2]) {
      expect(report.signedTxBytes!).toBeLessThan(PREPROD_MAX_TX_BYTES);
      expect(report.refScriptBytes).toBeLessThan(PREPROD_MAX_REF_SCRIPT_BYTES);
      expect(report.totalExUnits.mem).toBeLessThan(PREPROD_MAX_EX_MEM);
      expect(report.totalExUnits.steps).toBeLessThan(PREPROD_MAX_EX_STEPS);
    }

    // =========================================================================
    // Spec 1 v2 Open Question 1: Native 2-of-3 M-of-N script withdraw-0 check
    // Proves `owner = Script(nativeMultisigHash)` works as `applyAuth` / `admin`
    // on library Settings (and smart_wallet) in MeshJS 2.0.1 + Yaci 0.12.0 with
    // 0 Plutus ExUnits for the multisig itself.
    // =========================================================================
    const coOwner1 = await createAccount(provider, []);
    const coOwner2 = await createAccount(provider, []);
    const ownerMultisig: NativeScript = {
      type: "atLeast",
      required: 2,
      scripts: [
        { type: "sig", keyHash: owner.keyHash },
        { type: "sig", keyHash: coOwner1.keyHash },
        { type: "sig", keyHash: coOwner2.keyHash },
      ],
    };
    const ownerMultisigHash = resolveNativeScriptHash(ownerMultisig);
    const ownerScriptCred = { kind: "script", hash: ownerMultisigHash } as const;

    // 1. Register the native M-of-N stake credential (Conway reg_cert needs 2-of-3).
    const regNativeBuilt = await builder.build(
      [
        guard.pubKey({ keyHash: owner.keyHash }),
        guard.pubKey({ keyHash: coOwner1.keyHash }),
        certificate.stakeRegistration({
          stake: { type: "SCRIPT", value: ownerMultisigHash },
          witness: { native: ownerMultisig },
        }),
      ],
      { payer: owner.wallet },
    );
    await regNativeBuilt.sign({ signers: [owner.wallet, coOwner1.wallet] });
    await regNativeBuilt.submit();
    await waitForTx(provider, regNativeBuilt.txHash, owner.address);

    // 2. Launch a library `settings` instance whose `applyAuth` is the native M-of-N
    // Script credential, authorized via `withdrawal.native(..., 0n)` + `manual: true`.
    const msOwnerUtxos = await provider.fetchAddressUTxOs(owner.address);
    const msSeed = msOwnerUtxos.find((u) => u.output.amount.length === 1);
    expect(msSeed).toBeDefined();
    const msSettings = settingsScript({
      seedUtxo: msSeed!.input,
      proposeAuth: ownerScriptCred,
      applyAuth: ownerScriptCred,
      applyDelay: 0,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    });
    const msSettingsAddr = settingsScriptAddress(msSettings, 0);

    // 2a. Negative control: 1-of-3 signature (missing coOwner1) must be rejected by the node.
    const underSignedBuilt = await builder.build(
      [
        launchParts({
          script: msSettings,
          seedUtxo: msSeed!,
          datum: settingsDatum,
          applyAuth: ownerScriptCred,
          authorizer: { manual: true },
          networkId: 0,
        }),
        withdrawal.native({ script: ownerMultisig, amount: 0n }),
      ],
      { payer: owner.wallet },
    );
    await underSignedBuilt.sign({ signers: [owner.wallet] });
    await expect(underSignedBuilt.submit()).rejects.toThrow();

    // 2b. Positive control: 2-of-3 signatures (owner + coOwner1) pass and land on chain.
    const msLaunchBuilt = await builder.build(
      [
        guard.pubKey({ keyHash: coOwner1.keyHash }),
        launchParts({
          script: msSettings,
          seedUtxo: msSeed!,
          datum: settingsDatum,
          applyAuth: ownerScriptCred,
          authorizer: { manual: true },
          networkId: 0,
        }),
        withdrawal.native({ script: ownerMultisig, amount: 0n }),
      ],
      { payer: owner.wallet },
    );
    await msLaunchBuilt.sign({ signers: [owner.wallet, coOwner1.wallet] });
    await msLaunchBuilt.submit();
    const msSettingsUtxo = await waitForOutputAtAddress(
      provider,
      msLaunchBuilt.txHash,
      msSettingsAddr,
      owner.address,
    );
    expect(msSettingsUtxo).toBeDefined();
    // Only the Settings Plutus mint redeemer runs (1 redeemer); native withdraw-0 adds 0 ExUnits.
    expect(msLaunchBuilt.redeemers).toHaveLength(1);
    console.log(
      `\n[SPIKE Q1] Native 2-of-3 M-of-N withdraw-0 PASS: ` +
        `scriptHash=${ownerMultisigHash}, tx=${msLaunchBuilt.txHash}, ` +
        `plutusRedeemers=${msLaunchBuilt.redeemers.length} (0 ExUnits for native multisig), ` +
        `1-of-3 rejected on submit.`,
    );
  }, 600_000);
});
