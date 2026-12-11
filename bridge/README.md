# SCRIBE bridge — Graduate to Bitcoin

A **sealed** scroll can graduate: its final supply is etched as a real Rune on Bitcoin
(premined into the bridge custody address) and a 1:1 bridge opens between the chains.

```
Solana → Bitcoin   user calls bridge_out (tokens lock in the program vault, event emitted)
                   relayer pays the same amount of the Rune from custody to the user's BTC address
Bitcoin → Solana   user sends the Rune to their personal deposit address
                   after N confirmations the relayer calls bridge_in (vault → user), then sweeps to custody
Invariant          tokens locked in the vault == Runes outside custody   (GET /api/status, `node cli.mjs status`)
```

Safety built in: on-chain replay guard (one receipt per Bitcoin output, forever), refunds on Solana
for bad addresses or over-limit amounts, every Bitcoin tx recorded before broadcast and rebroadcast
after a crash, per-bridge pause switch, optional `MAX_PER_TX`.

## Run it (Solana devnet + Bitcoin signet)
1. `npm i` then `node cli.mjs init` → creates `.env`, the custody seed and the bridge authority key.
2. Program admin: `set_bridge_authority(<printed bridge authority>)` (see ../scripts/admin.mjs) and send
   it ~0.5 devnet SOL for rent/fees.
3. Fund the printed custody address with signet BTC (any signet faucet) — pays for etchings and payouts.
4. Run an **ord** server indexing signet (`ord --signet --index-runes server`) and set `ORD_URL`.
5. `node cli.mjs graduate QUILL•INK` — commit (6 confirmations, resumable), reveal, then opens the bridge.
6. `node relayer.mjs` — serves the API on `PORT` (set `BRIDGE_API` in site/js/config.js to its public URL).

Tests: `node test/runes.test.mjs && node test/btc.test.mjs && node test/sol.test.mjs && node test/relayer.sim.mjs`

## Before mainnet — required
- **Custody**: replace the single hot key with a 2-of-3 Taproot multisig (MuSig2 / script path) including an
  independent co-signer; same for the Solana bridge authority (Squads multisig).
- Independent security audit of program + relayer; rate limits and per-day caps; monitoring & alerting
  on the backing invariant (auto-pause if it breaks).
- Legal review: operating a bridge means holding users' assets.
