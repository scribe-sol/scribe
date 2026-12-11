// SCRIBE bridge admin CLI
//   node cli.mjs init                 create custody seed + bridge authority key, write .env
//   node cli.mjs address              show custody address (fund it with BTC for fees/etching)
//   node cli.mjs graduate <NAME> [--symbol X]   etch the scroll's Rune on Bitcoin and open the bridge (resumable)
//   node cli.mjs status               proof of backing for every graduated scroll
//   node cli.mjs pause <NAME> on|off  pause / unpause one bridge
import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import { setup, log, sleep, loadEnv } from "./lib/core.mjs";
import { buildCommit, buildReveal, DUST } from "./lib/btc.mjs";
import { parseRuneName, minNameLength } from "./lib/runes.mjs";

const [cmd, ...args] = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf("--" + n); return i >= 0 ? args[i + 1] : undefined; };

if (cmd === "init") {
  loadEnv();
  const envPath = new URL("./.env", import.meta.url);
  if (existsSync(envPath) && !args.includes("--force")) { console.log(".env already exists (use --force to overwrite — this replaces the custody keys!)"); process.exit(1); }
  mkdirSync(new URL("./keys/", import.meta.url), { recursive: true });
  const kp = Keypair.generate();
  const kpPath = new URL("./keys/bridge-authority.json", import.meta.url).pathname;
  writeFileSync(kpPath, JSON.stringify([...kp.secretKey]), { mode: 0o600 });
  writeFileSync(envPath, [
    "# SCRIBE bridge — KEEP THIS FILE SECRET. CUSTODY_SEED controls every bridged Rune.",
    "BTC_NETWORK=signet",
    "ESPLORA_URL=https://mempool.space/signet/api",
    "ORD_URL=http://127.0.0.1:80",
    "SOL_RPC=https://api.devnet.solana.com",
    `PROGRAM_ID=${process.env.PROGRAM_ID || "42PibJRANiXDct1y2PYoCvJVRgfmiMsEaGt6T3UrB9RN"}`,
    `CUSTODY_SEED=${randomBytes(32).toString("hex")}`,
    `BRIDGE_KEYPAIR=${kpPath}`,
    "CONFIRMATIONS=2",
    "PORT=8787",
    "",
  ].join("\n"), { mode: 0o600 });
  const { keys } = setup();
  console.log("Bridge authority (set on-chain with set_bridge_authority):", kp.publicKey.toBase58());
  console.log("Custody address (fund with signet BTC):", keys.custody.address);
  process.exit(0);
}

const { cfg, keys, esplora, sol, state } = setup();
const S = state.data;
S.custodyRunes ||= [];

if (cmd === "address") {
  const utxos = await esplora.utxos(keys.custody.address);
  console.log(keys.custody.address, "·", utxos.reduce((a, u) => a + u.value, 0), "sats in", utxos.length, "utxos");
} else if (cmd === "status") {
  for (const [mint, r] of Object.entries(S.runes)) {
    const custody = S.custodyRunes.reduce((a, u) => a + (u.balances[mint] || 0n), 0n);
    const b = await sol.bridgeState(new PublicKey(mint));
    const onBtc = r.premine - custody;
    console.log(`${r.name} (${r.runeId.block}:${r.runeId.tx})  supply ${r.premine}  on Bitcoin ${onBtc}  locked on Solana ${b?.locked}  ${b && b.locked >= onBtc ? "BACKED ✓" : "CHECK ✗"}${b?.paused ? " PAUSED" : ""}`);
  }
} else if (cmd === "pause") {
  const mint = sol.mintPda(args[0].toUpperCase().replace(/•/g, "."));
  console.log(await sol.send([sol.pauseIx(mint, args[1] !== "off")]));
} else if (cmd === "graduate") {
  await graduate(args[0], flag("symbol"));
} else {
  console.log("commands: init | address | graduate <NAME> [--symbol X] | status | pause <NAME> on|off");
}

async function graduate(scrollName, symbol) {
  if (!scrollName) throw new Error("usage: graduate <SCROLL_NAME>");
  const onchainName = scrollName.toUpperCase().replace(/•/g, ".");
  const mint = sol.mintPda(onchainName);
  const mintKey = mint.toBase58();
  if (S.runes[mintKey]) return log("already graduated:", S.runes[mintKey]);

  // 1. scroll must be sealed (final supply), name must be a valid, unlocked Rune name
  const sigilAi = await sol.conn.getAccountInfo(sol.sigil(mint));
  if (!sigilAi) throw new Error("no such scroll on " + cfg.solRpc);
  const supplyInfo = await sol.conn.getTokenSupply(mint);
  const decimals = supplyInfo.value.decimals;
  const premine = BigInt(supplyInfo.value.amount);
  const mintInfo = await sol.conn.getParsedAccountInfo(mint);
  if (mintInfo.value.data.parsed.info.mintAuthority) throw new Error("scroll is not sealed yet — supply must be final before it can graduate");
  const display = onchainName.replace(/\./g, "•");
  const { letters } = parseRuneName(display);
  const height = await esplora.tip();
  const minLen = minNameLength(height, cfg.network);
  if (letters.length < minLen) throw new Error(`Rune names need ≥ ${minLen} letters on ${cfg.network} at height ${height}; "${letters}" has ${letters.length}`);

  const E = (S.etchings[mintKey] ||= {});
  // 2. commit (needs 6 confirmations before the reveal is valid)
  if (!E.commitTxid) {
    const fee = await esplora.feeRate();
    const fees = (await esplora.utxos(keys.custody.address)).filter((u) => !S.custodyRunes.some((r) => r.txid === u.txid && r.vout === u.vout) && u.value > DUST);
    const c = buildCommit({ keys, name: display, feeUtxos: fees, feeRate: fee });
    E.commitTxid = c.txid; E.commitValue = c.value; state.save();
    await esplora.broadcast(c.hex);
    log("commit broadcast", c.txid, "— waiting for 6 confirmations (≈1 hour). You can stop and re-run this command.");
  }
  for (;;) {
    const n = await esplora.confirmations(E.commitTxid);
    if (n >= 6) break;
    log(`commit confirmations: ${n}/6`); await sleep(60000);
  }
  // 3. reveal = etching; entire supply premined to custody
  if (!E.revealTxid) {
    const r = buildReveal({ keys, name: display, divisibility: decimals, premine, symbol, commit: { txid: E.commitTxid, vout: 0, value: E.commitValue }, feeRate: await esplora.feeRate() });
    E.revealTxid = r.txid; state.save();
    await esplora.broadcast(r.hex);
    log("etching broadcast", r.txid);
  }
  let id;
  while (!(id = await esplora.runeIdOf(E.revealTxid))) { log("waiting for the etching to confirm…"); await sleep(30000); }
  // 4. open the bridge on Solana
  const sig = await sol.send([sol.graduateIx(mint, id.block, id.tx)]);
  S.runes[mintKey] = { name: display, letters, runeId: id, decimals, premine };
  S.custodyRunes.push({ txid: E.revealTxid, vout: 1, value: DUST, balances: { [mintKey]: premine } });
  state.save();
  log(`🎓 ${display} graduated: Rune ${id.block}:${id.tx}, bridge open (${sig})`);
}
