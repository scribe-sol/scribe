// ─── SCRIBE site config ───────────────────────────────────────────────
export const CONFIG = {
  // Solana RPC used to look up tokens (mainnet). Use a private RPC (Helius etc.) in production.
  SOL_RPC: "https://api.mainnet-beta.solana.com",
  // Bitcoin data (fees, block height, BTC price). mempool.space allows browser requests.
  MEMPOOL_API: "https://mempool.space/signet/api",
  // TESTNET settings (Bitcoin signet + Solana devnet payments). For mainnet: ordinals.com, "mainnet", mainnet RPC.
  ORD_EXPLORER: "https://signet.ordinals.com/inscription/",
  BTC_NETWORK: "signet",
  PAY_RPC: "https://api.devnet.solana.com",
  // Inscription service backend. Empty = orders can't be submitted yet ("opening soon").
  INSCRIBE_API: "/", // same-origin Netlify functions
  // Pricing knobs (shown to users before they sign)
  POSTAGE_SATS: 330,            // sats kept inside each inscription
  SERVICE_FEE_SOL: 0.02,        // SCRIBE fee per inscription
  DIRECT_MAX_KB: 120,           // above this, whitepapers default to fingerprint mode
  X_URL: "https://x.com/ScribeSolona",
};
