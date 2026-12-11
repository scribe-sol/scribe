<p align="center">
  <img src="site/assets/mark-hero.png" width="200" alt="SCRIBE">
</p>

<h1 align="center">SCRIBE</h1>

<p align="center"><b>Bitcoin history for Solana tokens.</b><br>
Solana is where tokens live. Bitcoin is where their history lives forever.</p>

<p align="center">
  <a href="https://scribeonsol.fun">scribeonsol.fun</a> ·
  <a href="https://x.com/ScribeSolona">@ScribeSolona</a>
</p>

---

## What SCRIBE does

Any Solana token can write its story to Bitcoin as Ordinals inscriptions: the metadata, whitepaper, artwork, manifesto,
milestones, and collectibles for its holders. The creator's Solana wallet signs it, and every entry links into one
permanent timeline.

The token stays on Solana. No bridge, no wrapped asset. SCRIBE writes a record that outlives every chart, every
frontend and every launchpad.

### The Etchy idea, reversed

[Etchy](https://etchy.fun) launches tokens on Bitcoin and trades them at Solana speed. SCRIBE goes the other way: tokens
launch and trade on Solana, and their history is anchored on Bitcoin, the most durable ledger there is.

## How it works

1. **Find the token.** Paste any SPL mint (pump.fun, Raydium, anywhere). SCRIBE reads its name, supply and
   authorities from Solana.
2. **Verify the creator** (optional). The update authority, a verified creator, the mint authority or the deployer
   signs a message with their wallet. The signature is inscribed with the archive and anyone can check it, so the
   archive gets a ✓ verified badge.
3. **Choose what to inscribe.** Token metadata, a whitepaper (the whole file, or a SHA-256 fingerprint for large ones),
   artwork, a manifesto, milestones, and collectibles: up to 100 numbered editions that show the artwork via Ordinals
   delegates, at about 175 vB each.
4. **Pay in SOL.** You get a quote first: Bitcoin network fee + postage + SCRIBE fee, converted to SOL. The payment is
   detected on Solana with a unique reference key (Solana Pay style).
5. **It's written to Bitcoin.** Commit/reveal transactions go out within about two minutes, and the inscriptions land
   in about one block. They're delivered to your Taproot (`bc1p…`) address.

### On-chain structure

```
genesis inscription  ← root of the token's archive (held by the service's keeper key)
 ├─ whitepaper       ← each entry is an Ordinals child of genesis: its reveal spends the parent,
 ├─ artwork             so Bitcoin itself proves the order and the link
 ├─ manifesto
 ├─ milestone: 10k holders
 └─ collectibles ×21 → tiny delegate inscriptions that display the artwork
```

- Envelope tags: content-type (1), parent (3), metadata as CBOR (5), content-encoding brotli (9), delegate (11)
- Text and JSON are brotli-compressed. Images are inscribed as-is.
- Bitcoin relays at most 25 unconfirmed transactions in a chain, so a busy archive waits for a block instead of failing.
- Only confirmed coins (or the service's own change) are spent. If a funding transaction is ever replaced, the
  service prunes the dead entries, flags the affected orders and rebuilds.

## Repository

```
site/                 the website: archive flow, explore, token timelines (static, no build step)
inscriber/            inscription service: envelopes, commit/reveal planning, orders, payments, tests
netlify/functions/    inscribe-api (orders + archives) and inscribe-tick (every 2 min: payments → Bitcoin)
scripts/              build helpers
program/, bridge/     experimental: earlier launchpad program and Runes bridge (not used by SCRIBE)
```

## Run the tests

```bash
cd inscriber && npm install && npm test
```

The tests cover envelope encoding (checked with an independent Ordinals parser), transaction planning and exact
fees, the full order lifecycle (quotes, payments, verification, rejections) and collectibles. CI runs them on every
push.

## Self-hosting

SCRIBE runs on Netlify (static site + Functions + Blobs).

1. Import the repo into Netlify. The build settings come from `netlify.toml`.
2. Generate a service key: `cd inscriber && node init.mjs --mainnet` (or without `--mainnet` for signet). It prints
   the Bitcoin address to fund.
3. Set the environment variables:

   | Variable | Value |
   |---|---|
   | `SERVICE_SEED` | from `init.mjs`, **mark as secret**, back it up offline |
   | `BTC_NETWORK` | `mainnet` or `signet` |
   | `TREASURY` | the Solana wallet that receives payments |
   | `PAY_RPC` | Solana RPC used to detect payments (mainnet or devnet) |

4. In `site/js/config.js`, set `MEMPOOL_API`, `ORD_EXPLORER`, `BTC_NETWORK` and `PAY_RPC` for the same network.
5. Send BTC to the funding address shown at `/api/health`.

On signet with no variables set, the service creates its own test keys, so a fresh deploy works with zero setup.
Mainnet refuses to start without `SERVICE_SEED` and `TREASURY`.

## Security

- `SERVICE_SEED` controls the fee wallet and every archive root. Keep it out of chats, repos and screenshots.
- The service holds only enough BTC to pay inscription fees. Customer payments go straight to `TREASURY`.
- Creator signatures are ed25519, bound to the mint, and must be less than 24 hours old.
