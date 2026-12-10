// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { GiftCardContract, ProtocolSettings } from "treasury-agent-off-chain";
//
// Node-only helpers (reading the blueprint from disk, building a wallet from
// environment variables, persisting the Settings deployment) live behind the
// "treasury-agent-off-chain/node" subpath so they never reach a browser
// bundle.
export * from "./contract.js";
export * from "./settings.js";
export * from "./smart-wallet-spend.js";
export * from "./treasury-rules.js";
