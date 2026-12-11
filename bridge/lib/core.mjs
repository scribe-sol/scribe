// Shared bridge setup: env config, keys, clients, state.
import { readFileSync, existsSync } from "node:fs";
import { Keys, Esplora, Ord } from "./btc.mjs";
import { Sol, Keypair } from "./sol.mjs";
import { State } from "./state.mjs";

export function loadEnv(file = new URL("../.env", import.meta.url)) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

export function setup() {
  loadEnv();
  const E = process.env;
  const need = (k) => { if (!E[k]) throw new Error(`missing ${k} in bridge/.env (run: node cli.mjs init)`); return E[k]; };
  const network = E.BTC_NETWORK || "signet";
  const cfg = {
    network,
    esplora: E.ESPLORA_URL || (network === "mainnet" ? "https://mempool.space/api" : "https://mempool.space/signet/api"),
    ord: E.ORD_URL || "http://127.0.0.1:80",
    solRpc: E.SOL_RPC || "https://api.devnet.solana.com",
    programId: need("PROGRAM_ID"),
    confirmations: Number(E.CONFIRMATIONS || (network === "mainnet" ? 6 : 2)),
    maxPerTx: E.MAX_PER_TX ? BigInt(E.MAX_PER_TX) : null,
    port: Number(E.PORT || 8787),
    stateFile: E.STATE_FILE || new URL("../state.json", import.meta.url).pathname,
    pollMs: Number(E.POLL_MS || 20000),
  };
  const authority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(need("BRIDGE_KEYPAIR"), "utf8"))));
  return {
    cfg,
    keys: new Keys(need("CUSTODY_SEED"), network),
    esplora: new Esplora(cfg.esplora),
    ord: new Ord(cfg.ord),
    sol: new Sol({ rpc: cfg.solRpc, programId: cfg.programId, authority }),
    state: new State(cfg.stateFile),
  };
}

export const log = (...a) => console.log(new Date().toISOString(), ...a);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
