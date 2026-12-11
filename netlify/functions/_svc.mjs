// Shared setup for the Netlify functions.
// Testnet convenience: if SERVICE_SEED / TREASURY aren't set, the service creates its own and keeps them
// in the site's private Blobs store, so a fresh deploy works with zero configuration.
// On mainnet both MUST come from environment variables (refuses otherwise).
import { getStore } from "@netlify/blobs";
import { randomBytes } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { makeService, config as cfgFromEnv } from "../../inscriber/lib/service.mjs";
import { BlobStore } from "../../inscriber/lib/stores.mjs";

export async function service() {
  // mainnet keeps its own store, so test-network orders and archives never mix with real ones
  const blobs = getStore(process.env.BTC_NETWORK === "mainnet" ? "scribe-mainnet" : "scribe");
  const E = { ...process.env };
  const mainnet = E.BTC_NETWORK === "mainnet";
  if (!E.SERVICE_SEED || !E.TREASURY) {
    if (mainnet) throw new Error("SERVICE_SEED and TREASURY must be set as environment variables on mainnet");
    let keys = await blobs.get("secrets/testnet", { type: "json", consistency: "strong" });
    if (!keys) {
      const t = Keypair.generate();
      keys = { seed: randomBytes(32).toString("hex"), treasurySecret: Buffer.from(t.secretKey).toString("base64"), treasury: t.publicKey.toBase58(), createdAt: Date.now() };
      await blobs.setJSON("secrets/testnet", keys);
    }
    E.SERVICE_SEED ||= keys.seed;
    E.TREASURY ||= keys.treasury;
  }
  return makeService({ CFG: cfgFromEnv(E), store: new BlobStore(blobs) });
}
