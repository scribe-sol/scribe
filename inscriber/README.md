# SCRIBE inscription service

Takes an order from the site, collects payment in SOL, and writes the inscriptions to Bitcoin.

```
site ── POST /api/orders ─▶ validate · look up token on Solana · verify creator signature (ed25519)
                            exact quote (every reveal measured) → { amountSol, treasury, reference }
user ── SOL transfer (with reference key) ─▶ treasury
worker ── sees payment ─▶ commit + reveal on Bitcoin
          new token:   genesis (signed metadata) → kept at the keeper address as the archive root
          every item:  child of genesis (parent/child provenance), delivered to the user's Taproot address
```

- Text/JSON is brotli-compressed; images and PDFs go as-is; large whitepapers use fingerprint mode (sha256 + summary).
- Every signature is verified before a transaction is finalized; all transactions are planned offline, stored, then broadcast in order (resumable).
- One payment can only pay one order; underpayments are ignored; orders expire after 15 minutes.

## Run (signet + devnet)
1. `npm i && node init.mjs` → fund the printed address with signet BTC, set `TREASURY` in `.env`.
2. `node server.mjs` → set `INSCRIBE_API` in `site/js/config.js` to this server's public URL
   (and `BTC_NETWORK: "signet"`, `PAY_RPC: devnet`, `ORD_EXPLORER: signet` while testing).

Tests: `node test/envelope.test.mjs && node test/tx.test.mjs && node test/service.sim.mjs`

## Before mainnet
- Keep only a small BTC float in the funding wallet; top it up from revenue.
- Refunds for failed orders are manual for now (status `paid` with `lastError`).
- Put the server behind HTTPS with rate limits; set `ALLOW_ORIGIN` to your domain.
