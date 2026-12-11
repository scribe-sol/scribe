// node init.mjs  → creates .env with a fresh service seed and prints the addresses to fund.
import { writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Wallet } from "./lib/tx.mjs";
const f = new URL("./.env", import.meta.url);
if (existsSync(f) && !process.argv.includes("--force")) { console.log(".env exists (use --force to replace — this changes the service wallet!)"); process.exit(1); }
const seed = randomBytes(32).toString("hex"), network = process.argv.includes("--mainnet") ? "mainnet" : "signet";
writeFileSync(f, [
  "# SCRIBE inscriber — KEEP SECRET. SERVICE_SEED controls the fee wallet and every archive root.",
  `BTC_NETWORK=${network}`, `SERVICE_SEED=${seed}`,
  "TREASURY=<your Solana wallet that receives payments>",
  `PAY_RPC=${network === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com"}`,
  "TOKEN_RPC=https://api.mainnet-beta.solana.com", "SERVICE_FEE_SOL=0.02", "PORT=8788", "ALLOW_ORIGIN=*", "",
].join("\n"), { mode: 0o600 });
const w = new Wallet(seed, network);
console.log("Fund this address with BTC (pays inscription fees):", w.funding.address);
console.log("Archive roots are kept at:", w.keeper.address);
console.log("Now set TREASURY in .env, then: node server.mjs");
