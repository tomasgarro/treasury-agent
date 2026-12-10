import { describe, expect, it } from "vitest";
import {
  type Asset,
  type PlutusScript,
  resolveScriptHash,
  TxBuildError,
  type TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  feeCapScript,
  fullRecipientAllowListScript,
  SETTINGS_TOKEN_NAME,
  smartWalletScript,
  smartWalletScriptAddress,
} from "@contracts-library/meshjs";

import {
  addAssets,
  buildSelfFundedSpendParts,
  buildSelfFundedWalletSpend,
  DEFAULT_INITIAL_FEE_PROBE,
  invokeWithdrawalScriptRef,
  publishRefScriptsParts,
  type ReferencedScript,
  registerWithdrawalScriptRef,
  subtractAssets,
  walletMintRefParts,
} from "./smart-wallet-spend.js";

const ZERO_TX = "00".repeat(32);
const ZERO_HASH = "11".repeat(28);
const WALLET_TOKEN_NAME = "57414c4c4554"; // "WALLET"

function dummyRef(name: string, script: PlutusScript, outputIndex: number): ReferencedScript {
  return { name, script, refUtxo: { txHash: ZERO_TX, outputIndex } };
}

describe("smart-wallet-spend helpers", () => {
  it("adds and subtracts multi-asset values cleanly", () => {
    const base: Asset[] = [
      { unit: "lovelace", quantity: "1000000000" },
      { unit: `${ZERO_HASH}4d494e`, quantity: "5000" },
      { unit: `${"22".repeat(28)}${WALLET_TOKEN_NAME}`, quantity: "1" },
    ];
    const added = addAssets(base, [{ unit: "lovelace", quantity: "5000000" }]);
    expect(added.find((a) => a.unit === "lovelace")?.quantity).toBe("1005000000");

    const remaining = subtractAssets(base, [
      { unit: "lovelace", quantity: "50500000" },
      { unit: `${ZERO_HASH}4d494e`, quantity: "5000" },
    ]);
    expect(remaining.find((a) => a.unit === "lovelace")?.quantity).toBe("949500000");
    // Exhausted non-lovelace asset is dropped from the output value.
    expect(remaining.find((a) => a.unit === `${ZERO_HASH}4d494e`)).toBeUndefined();
    // Wallet NFT stays intact.
    expect(
      remaining.find((a) => a.unit === `${"22".repeat(28)}${WALLET_TOKEN_NAME}`)?.quantity,
    ).toBe("1");
  });

  it("throws when subtracting more than the account holds", () => {
    expect(() =>
      subtractAssets(
        [{ unit: "lovelace", quantity: "1000000" }],
        [{ unit: "lovelace", quantity: "1000001" }],
      ),
    ).toThrow(/Insufficient lovelace/);
  });

  it("builds reference-script publish, register, mint, and withdraw parts", () => {
    const wallet = smartWalletScript({
      seedUtxo: { txHash: ZERO_TX, outputIndex: 0 },
      settingsPolicy: ZERO_HASH,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: WALLET_TOKEN_NAME,
      admin: { kind: "key", hash: ZERO_HASH },
    });
    const walletHash = resolveScriptHash(wallet.code, wallet.version);
    const feeCap = feeCapScript({
      wallet: { kind: "script", hash: walletHash },
      walletTokenName: WALLET_TOKEN_NAME,
      maxFee: 2_000_000,
    });
    const allowList = fullRecipientAllowListScript({
      wallet: { kind: "script", hash: walletHash },
      walletTokenName: WALLET_TOKEN_NAME,
      allowed: ["addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t"],
    });

    const publishParts = publishRefScriptsParts(
      "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
      [
        { name: "smart_wallet", script: wallet },
        { name: "fee_cap", script: feeCap },
      ],
    );
    expect(publishParts).toHaveLength(2);

    const walletRef = dummyRef("smart_wallet", wallet, 1);
    const feeCapRef = dummyRef("fee_cap", feeCap, 2);
    const allowRef = dummyRef("full_recipient_allow_list", allowList, 3);

    expect(registerWithdrawalScriptRef(feeCapRef).kind).toBe("certificate");
    expect(invokeWithdrawalScriptRef(feeCapRef).kind).toBe("withdrawal");

    const seedUtxo: UTxO = {
      input: { txHash: ZERO_TX, outputIndex: 9 },
      output: {
        address: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
        amount: [{ unit: "lovelace", quantity: "10000000" }],
      },
    };
    const datum = {
      spenders: [
        { scriptHash: resolveScriptHash(feeCap.code, feeCap.version), data: 0 },
        { scriptHash: resolveScriptHash(allowList.code, allowList.version), data: 0 },
      ],
      depositors: [],
    };
    const mintParts = walletMintRefParts({
      walletRef,
      walletTokenName: WALLET_TOKEN_NAME,
      seedUtxo,
      datum,
      admin: { kind: "key", hash: ZERO_HASH },
      registerRefs: [feeCapRef, allowRef],
    });
    expect(mintParts.flat().length).toBeGreaterThanOrEqual(5);
  });

  it("converges on FEE_TOO_LOW in two passes and checks zero-change / single-input invariants", async () => {
    const wallet = smartWalletScript({
      seedUtxo: { txHash: ZERO_TX, outputIndex: 0 },
      settingsPolicy: ZERO_HASH,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: WALLET_TOKEN_NAME,
      admin: { kind: "key", hash: ZERO_HASH },
    });
    const walletHash = resolveScriptHash(wallet.code, wallet.version);
    const feeCap = feeCapScript({
      wallet: { kind: "script", hash: walletHash },
      walletTokenName: WALLET_TOKEN_NAME,
      maxFee: 2_000_000,
    });
    const feeCapHash = resolveScriptHash(feeCap.code, feeCap.version);
    const walletRef = dummyRef("smart_wallet", wallet, 1);
    const feeCapRef = dummyRef("fee_cap", feeCap, 2);

    const walletUtxo: UTxO = {
      input: { txHash: "aa".repeat(32), outputIndex: 0 },
      output: {
        address: smartWalletScriptAddress(wallet, 0),
        amount: [
          { unit: "lovelace", quantity: "1000000000" },
          { unit: `${walletHash}${WALLET_TOKEN_NAME}`, quantity: "1" },
        ],
      },
    };
    const settingsUtxo: UTxO = {
      input: { txHash: "bb".repeat(32), outputIndex: 0 },
      output: {
        address: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
        amount: [{ unit: "lovelace", quantity: "2000000" }],
      },
    };
    const seenFees: bigint[] = [];
    const targetFee = 712_345n;

    const fakeBuilder = {
      async build(_parts: unknown, options: { fee?: bigint }) {
        seenFees.push(options.fee ?? 0n);
        if ((options.fee ?? 0n) < targetFee) {
          throw new TxBuildError("FEE_TOO_LOW", "fee too low", {
            details: { fee: options.fee ?? 0n, minFee: targetFee },
          });
        }
        return {
          tx: "00".repeat(800),
          txHash: "cc".repeat(32),
          fee: options.fee!,
          exUnits: { mem: 1_000_000n, steps: 300_000_000n },
          redeemers: [],
          inputs: [{ txHash: walletUtxo.input.txHash, outputIndex: 0 }],
          selectedInputs: [],
          referenceInputs: [],
          outputs: [{}, {}],
          change: [],
          warnings: [],
        };
      },
    } as unknown as TxBuilder;

    const observedDatumFees: bigint[] = [];
    const res = await buildSelfFundedWalletSpend({
      builder: fakeBuilder,
      walletRef,
      walletUtxo,
      settingsUtxo,
      datumForFee: (fee) => {
        observedDatumFees.push(fee);
        return { spenders: [{ scriptHash: feeCapHash, data: 0 }], depositors: [] };
      },
      payouts: [
        {
          address: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
          value: [{ unit: "lovelace", quantity: "50000000" }],
        },
      ],
      signers: [ZERO_HASH],
      spenderRefs: [feeCapRef],
      collateralPayer: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
    });

    expect(res.passes).toBe(2);
    expect(res.fee).toBe(targetFee);
    expect(seenFees).toEqual([DEFAULT_INITIAL_FEE_PROBE, targetFee]);
    expect(observedDatumFees).toEqual([DEFAULT_INITIAL_FEE_PROBE, targetFee]);

    // Sanity check that buildSelfFundedSpendParts throws if a datum spender ref is missing.
    expect(() =>
      buildSelfFundedSpendParts(
        {
          walletRef,
          walletUtxo,
          settingsUtxo,
          datumForFee: () => ({ spenders: [{ scriptHash: feeCapHash, data: 0 }], depositors: [] }),
          payouts: [],
          signers: [ZERO_HASH],
          spenderRefs: [],
        },
        targetFee,
      ),
    ).toThrow(/Missing spender reference script/);
  });
});
