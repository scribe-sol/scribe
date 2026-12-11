// ─── SCRIBE site config ───────────────────────────────────────────────
// After you deploy the program (see README), set PROGRAM_ID and CLUSTER.
// For mainnet use a private RPC (Helius, Triton, QuickNode…) — the public
// endpoint rate-limits and blocks getProgramAccounts, which the mint wall needs.
export const CONFIG = {
  CLUSTER: "devnet", // "devnet" | "mainnet-beta"
  RPC: {
    devnet: "https://api.devnet.solana.com",
    "mainnet-beta": "https://api.mainnet-beta.solana.com",
  },
  // RPC used only for the live SLOT / EPOCH / TPS readouts (always mainnet)
  STATS_RPC: "https://api.mainnet-beta.solana.com",
  PROGRAM_ID: "42PibJRANiXDct1y2PYoCvJVRgfmiMsEaGt6T3UrB9RN",
  // Project token shown in the $ card. Swap CA + ticker when the SCRIBE token launches.
  SIGIL_TOKEN: "6onPiskHfbL4CBmpghywdNMFq94QEZaokWVLPawapump",
  TOKEN_TICKER: "$SIGIL",
  X_URL: "https://x.com/sigildotfun",
  // Bridge relayer API (bridge/relayer.mjs). Leave empty to hide live bridge data.
  BRIDGE_API: "",
  BTC_NETWORK: "signet", // "signet" | "mainnet"
  BTC_EXPLORER: "https://mempool.space/signet",
  SITE_URL: "https://www.sigilonsol.fun",
};
