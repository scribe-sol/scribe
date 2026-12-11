// ─── SCRIBE site config ───────────────────────────────────────────────
export const CONFIG = {
  // Solana RPC used to look up tokens (mainnet). Use a private RPC (Helius etc.) in production.
  SOL_RPC: "https://api.mainnet-beta.solana.com",
  // Bitcoin data (fees, block height). mempool.space allows browser requests.
  MEMPOOL_API: "https://mempool.space/api",
  // MAINNET: Bitcoin mainnet inscriptions, payments in SOL on Solana mainnet.
  ORD_EXPLORER: "https://ordinals.com/inscription/",
  BTC_NETWORK: "mainnet",
  PAY_RPC: "https://api.mainnet-beta.solana.com",
  // Inscription service backend. Empty = orders can't be submitted yet ("opening soon").
  INSCRIBE_API: "/", // same-origin Netlify functions
  // Pricing knobs (shown to users before they sign)
  POSTAGE_SATS: 330,            // sats kept inside each inscription
  SERVICE_FEE_SOL: 0.02,        // SCRIBE fee per inscription
  DIRECT_MAX_KB: 120,           // above this, whitepapers default to fingerprint mode
  X_URL: "https://x.com/ScribeSolona",
};
