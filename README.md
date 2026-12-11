# SCRIBE — Bitcoin history for Solana tokens

Solana is where tokens live. Bitcoin is where their history lives forever.
Inscribe a token's metadata, whitepaper, art, manifesto and milestones on Bitcoin (Ordinals),
verified by the creator's Solana wallet and linked into one parent/child timeline.

```
site/                 the website (archive flow, explore, token timelines) — /launchpad has the older launchpad
inscriber/            inscription service core + tests (envelopes, commit/reveal, orders, payments)
netlify/functions/    inscribe-api (orders + archives API) and inscribe-tick (every minute: payments → Bitcoin)
program/, bridge/     launchpad program + Graduate-to-Bitcoin bridge (later phase)
```

## Deploy (Netlify, testnet first)
1. Push this repo to GitHub, then Netlify → Add new site → Import from GitHub → pick the repo. Build settings come from `netlify.toml`.
2. Locally run `cd inscriber && npm i && node init.mjs` → it prints the Bitcoin address to fund (signet BTC) and creates `inscriber/.env`.
3. Netlify → Site configuration → Environment variables — copy from `inscriber/.env`:
   `SERVICE_SEED` (secret!), `BTC_NETWORK=signet`, `TREASURY` (your Solana wallet), `PAY_RPC=https://api.devnet.solana.com`, `TOKEN_RPC`, `SERVICE_FEE_SOL`.
4. Redeploy. `https://<site>/api/health` shows the funding + keeper addresses. Done — orders work end to end.

Mainnet: set `BTC_NETWORK=mainnet`, `PAY_RPC` to mainnet (private RPC recommended), and in `site/js/config.js`
switch `MEMPOOL_API`, `ORD_EXPLORER`, `BTC_NETWORK`, `PAY_RPC` to their mainnet values.

## How it works (on-chain)

| Rune concept | SIGIL program |
|---|---|
| Etching | `etch`: creates the SPL mint at PDA `["mint", NAME]` (so names are unique forever), Metaplex metadata, and mints the premine to the etcher |
| Terms: cap, amount, start/end | `cap` (number of mints), `amount_per_mint`, `duration_secs` (0 = open until cap) |
| Mint | `mint_sigil`: fixed `price_lamports` goes to the etcher, `fee_bps` (1%) goes to the treasury, tokens go to the minter. Enforces cap, deadline and `max_per_wallet` (per-wallet PDA counter) |
| Supply final | The mint that hits the cap revokes the mint authority in the same transaction. After a deadline, anyone can call `seal`. There is **no freeze authority**. |

Names: A–Z, 0–9, with `.` as a spacer (shown as `•`), up to 28 characters.

## Deploy

1. **Program**: new deployments must be **sBPFv3** (SIMD-0500). Solana Playground still builds the old format, so build with Agave CLI 4.3+ / Anchor 1.2+ — or push to GitHub and download `sigil.so` from the `build-program` workflow, then deploy it (Playground → Build & Deploy → upload program binary, or `solana program deploy sigil.so`).
   ```bash
   cd program
   anchor build   # or: cargo build-sbf --arch v3   # uses target/deploy/sigil-keypair.json (program id 42PibJ…B9RN)
   anchor deploy --provider.cluster devnet
   ```
   The program keypair is in `program/target/deploy/sigil-keypair.json`. **Back it up and keep it secret.** It controls upgrades. To use a fresh ID instead, run `anchor keys sync` and update `PROGRAM_ID` in `site/js/config.js` and `scripts/admin.mjs`.

2. **Initialize the fee config** (once, from your admin wallet):
   ```bash
   npm i
   RPC=https://api.devnet.solana.com node scripts/admin.mjs init --fee 100 --treasury <TREASURY_WALLET>
   RPC=https://api.devnet.solana.com node scripts/admin.mjs set  --fee 100 --treasury <TREASURY_WALLET> --uri https://www.sigilonsol.fun/m/
   ```

3. **Site**: drag the repo into Netlify (the `netlify.toml` is set up), or host `site/` anywhere static.
   - Brand assets are in `site/assets/` (logo.png, mark.png, favicon.png, og.jpg).
   - The token card uses `SIGIL_TOKEN` + `TOKEN_TICKER` in `site/js/config.js`. Swap them when the SCRIBE token launches.
   - `site/js/config.js`: set `CLUSTER` to `"mainnet-beta"` and use a private RPC (Helius etc.) for mainnet. The public RPC blocks `getProgramAccounts`, which the mint wall uses.

4. **Mainnet**: get an audit or at least a thorough devnet test first. Then `anchor deploy --provider.cluster mainnet`, re-run step 2 against mainnet, and flip `CLUSTER`.

## Fee split
On-chain, the 1% fee goes to the treasury wallet. The 50/30/20 split (buyback-burn / holders / treasury) is done from that wallet. It isn't automated in this version.

## Tests
`cd program && cargo test --test layout` dumps the exact instruction and account bytes. The site's encoder was checked byte-for-byte against them.

## Naming note
On-screen the brand is SCRIBE and items are "scrolls" (inscribe → mint → seal). The on-chain program keeps its internal names (`sigil` program, `Sigil` account, `etch` instruction). Users never see those, and keeping them means the build already verified stays valid.
