import { describe, expect, it } from "vitest";
import { resolveScriptHash } from "@meshsdk/core";

import {
  assetLimitToData,
  capStateToData,
  hasSpec1Validators,
  initialCapState,
  initialSessionState,
  refillGateScript,
  ruleParamsMetadataPart,
  sessionKeyScript,
  sessionStateToData,
  tokenPeriodCapScript,
  TREASURY_RULE_METADATA_LABEL,
} from "./treasury-rules.js";

const WALLET_HASH = "aa".repeat(28);
const OWNER_KEY = "11".repeat(28);
const AGENT_KEY = "22".repeat(28);
const VESTING_HASH = "33".repeat(28);
const TOKEN_POLICY = "d1".repeat(28);
const WALLET_TOKEN_NAME = "4f5045524154494e47";
const EXPIRES_AT = 1_797_184_800_000;

const bundled = hasSpec1Validators();

describe("treasury-rules off-chain encoders and scripts", () => {
  it("encodes AssetLimit, CapState, and SessionState deterministically", () => {
    const limits = [
      { policy: "", name: "", max: 100_000_000n },
      { policy: TOKEN_POLICY, name: "4d494e", max: 5_000_000_000n },
    ];
    expect(assetLimitToData(limits[0])).toEqual({
      alternative: 0,
      fields: ["", "", 100_000_000n],
    });
    expect(capStateToData(initialCapState(limits))).toEqual({
      alternative: 0,
      fields: [0n, [0n, 0n]],
    });
    expect(sessionStateToData(initialSessionState(limits))).toEqual({
      alternative: 0,
      fields: [[0n, 0n]],
    });
  });

  it("emits rule parameters metadata under label 79401", () => {
    const part = ruleParamsMetadataPart({
      version: 2,
      action: "mint",
      account: "operating",
      rules: { intervalMs: 3_600_000, expiresAtMs: EXPIRES_AT },
    });
    expect(part.kind).toBe("metadata");
    expect(part.label).toBeUndefined();
    expect(TREASURY_RULE_METADATA_LABEL).toBe(79401);
  });

  it.runIf(bundled)("parameterizes token_period_cap, session_key, and refill_gate from blueprint", () => {
    const limits = [
      { policy: "", name: "", max: 100_000_000n },
      { policy: TOKEN_POLICY, name: "4d494e", max: 5_000_000_000n },
    ];
    const cap = tokenPeriodCapScript({
      wallet: { kind: "script", hash: WALLET_HASH },
      walletTokenName: WALLET_TOKEN_NAME,
      owner: { kind: "key", hash: OWNER_KEY },
      interval: 3_600_000,
      limits,
    });
    const sk = sessionKeyScript({
      wallet: { kind: "script", hash: WALLET_HASH },
      walletTokenName: WALLET_TOKEN_NAME,
      owner: { kind: "key", hash: OWNER_KEY },
      key: AGENT_KEY,
      expiresAt: EXPIRES_AT,
      budgets: limits,
    });
    const gate = refillGateScript({
      operatingWallet: { kind: "script", hash: WALLET_HASH },
      operatingTokenName: WALLET_TOKEN_NAME,
      vestingScriptHash: VESTING_HASH,
      owner: { kind: "key", hash: OWNER_KEY },
    });

    const capHash = resolveScriptHash(cap.code, cap.version);
    const skHash = resolveScriptHash(sk.code, sk.version);
    const gateHash = resolveScriptHash(gate.code, gate.version);
    expect(capHash).toMatch(/^[0-9a-f]{56}$/);
    expect(skHash).toMatch(/^[0-9a-f]{56}$/);
    expect(gateHash).toMatch(/^[0-9a-f]{56}$/);
    expect(new Set([capHash, skHash, gateHash]).size).toBe(3);
  });

  it.runIf(bundled)("rejects unsorted limits, seconds expiry, and key==owner before building", () => {
    expect(() =>
      tokenPeriodCapScript({
        wallet: { kind: "script", hash: WALLET_HASH },
        walletTokenName: WALLET_TOKEN_NAME,
        owner: { kind: "key", hash: OWNER_KEY },
        interval: 3_600_000,
        limits: [
          { policy: TOKEN_POLICY, name: "4d494e", max: 10 },
          { policy: "", name: "", max: 10 },
        ],
      }),
    ).toThrow(/strictly ascending/);

    expect(() =>
      sessionKeyScript({
        wallet: { kind: "script", hash: WALLET_HASH },
        walletTokenName: WALLET_TOKEN_NAME,
        owner: { kind: "key", hash: OWNER_KEY },
        key: AGENT_KEY,
        expiresAt: 1_797_184_800, // seconds, not ms
        budgets: [{ policy: "", name: "", max: 10 }],
      }),
    ).toThrow(/POSIX milliseconds/);

    expect(() =>
      sessionKeyScript({
        wallet: { kind: "script", hash: WALLET_HASH },
        walletTokenName: WALLET_TOKEN_NAME,
        owner: { kind: "key", hash: OWNER_KEY },
        key: OWNER_KEY,
        expiresAt: EXPIRES_AT,
        budgets: [{ policy: "", name: "", max: 10 }],
      }),
    ).toThrow(/differ from owner/);
  });
});
