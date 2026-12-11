// SCRIBE bridge relayer.
//   Solana -> Bitcoin: watches BridgedOut events, pays the Rune out of custody.
//   Bitcoin -> Solana: watches users' deposit addresses, releases SPL via bridge_in, sweeps to custody.
// Idempotent: every action is recorded before broadcast and rebroadcast after a crash;
// bridge_in is replay-proof on-chain (one receipt per Bitcoin output).
import http from "node:http";
import { createHash } from "node:crypto";
import { setup, log, sleep } from "./lib/core.mjs";
import { buildPayout, buildSweep, isValidAddress, DUST } from "./lib/btc.mjs";
import { Sol, PublicKey } from "./lib/sol.mjs";

const ctx = setup();
if (globalThis.__scribeMock) globalThis.__scribeMock(ctx); // test hook
const { cfg, keys, esplora, ord, sol, state } = ctx;
const S = state.data;
S.custodyRunes ||= []; // [{ txid, vout, value, balances: { mint: amount } }]

const op = (u) => `${u.txid}:${u.vout}`;
const runeByMint = (mint) => S.runes[mint];

async function feeUtxos(exclude = new Set()) {
  const runeOps = new Set(S.custodyRunes.map(op));
  return (await esplora.utxos(keys.custody.address)).filter((u) => !runeOps.has(op(u)) && !exclude.has(op(u)) && u.value > DUST);
}
async function broadcast(hex) {
  try { return await esplora.broadcast(hex); }
  catch (e) { if (/already|known|txn-mempool-conflict|exists/i.test(e.message)) return null; throw e; }
}

// ── crash recovery: rebroadcast anything signed but not confirmed as sent ──
async function recover() {
  for (const [k, v] of [...Object.entries(S.outDone), ...Object.entries(S.sweeps)]) {
    if (v && v.status === "signed" && v.hex) {
      await broadcast(v.hex); v.status = "sent"; delete v.hex; state.save();
      log("recovered broadcast", k, v.btcTxid || v.txid);
    }
  }
}

// ── Solana -> Bitcoin ──
async function newProgramSignatures() {
  const out = [];
  let before;
  for (let page = 0; page < 10; page++) {
    const batch = await sol.conn.getSignaturesForAddress(sol.pid, { before, until: S.lastSig || undefined, limit: 200 });
    if (!batch.length) break;
    out.push(...batch);
    before = batch[batch.length - 1].signature;
    if (batch.length < 200) break;
  }
  return out.reverse(); // oldest first
}

async function processOut() {
  const sigs = await newProgramSignatures();
  for (const s of sigs) {
    if (!s.err) {
      const tx = await sol.conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
      for (const ev of Sol.events(tx?.meta?.logMessages)) {
        if (ev.type !== "BridgedOut") continue;
        const key = `${s.signature}:${ev.nonce}`;
        if (S.outDone[key]) continue;
        await payOut(key, ev);
      }
    }
    S.lastSig = s.signature; state.save();
  }
}

async function payOut(key, ev) {
  const mint = ev.mint.toBase58();
  const r = runeByMint(mint);
  const bad = !r ? "rune not graduated" : !isValidAddress(ev.btcAddress, keys.network) ? "invalid Bitcoin address" : cfg.maxPerTx && ev.amount > cfg.maxPerTx ? "over per-transaction limit" : null;
  if (bad) {
    // refund on Solana — replay-proof ref derived from the Solana event
    const ref = createHash("sha256").update("refund:" + key).digest();
    if (!(await sol.receiptExists(ref, 0))) {
      const sig = await sol.send([sol.bridgeInIx(ev.mint, ev.user, ev.amount, ref, 0)]);
      log("refunded", key, bad, sig);
      S.outDone[key] = { refund: sig, reason: bad, user: ev.user.toBase58(), amount: ev.amount, mint };
    } else S.outDone[key] = { refund: "already", reason: bad, mint };
    state.save();
    return;
  }
  // select custody utxos holding this rune
  const holding = S.custodyRunes.filter((u) => (u.balances[mint] || 0n) > 0n);
  const runeUtxos = []; let acc = 0n;
  for (const u of holding) { runeUtxos.push({ ...u, amount: u.balances[mint] }); acc += u.balances[mint]; if (acc >= ev.amount) break; }
  const feeRate = await esplora.feeRate();
  const p = buildPayout({ keys, runeId: r.runeId, payouts: [{ address: ev.btcAddress, amount: ev.amount }], runeUtxos, feeUtxos: await feeUtxos(), feeRate });
  // carry every rune balance of the spent inputs into the change output
  const change = {};
  for (const u of runeUtxos) for (const [m, a] of Object.entries(u.balances)) change[m] = (change[m] || 0n) + a;
  change[mint] -= ev.amount;
  const spent = new Set(runeUtxos.map(op));
  S.custodyRunes = S.custodyRunes.filter((u) => !spent.has(op(u)));
  if (Object.values(change).some((a) => a > 0n)) S.custodyRunes.push({ txid: p.txid, vout: p.runeChange.vout, value: DUST, balances: change });
  S.outDone[key] = { btcTxid: p.txid, hex: p.hex, status: "signed", user: ev.user.toBase58(), to: ev.btcAddress, amount: ev.amount, mint, at: Date.now() };
  state.save();
  await broadcast(p.hex);
  S.outDone[key].status = "sent"; delete S.outDone[key].hex; state.save();
  log("paid out", r.name, ev.amount, "->", ev.btcAddress, p.txid);
}

// ── Bitcoin -> Solana ──
async function processIn() {
  const tip = await esplora.tip();
  const byName = Object.fromEntries(Object.entries(S.runes).map(([mint, r]) => [r.letters, mint]));
  for (const [wallet, d] of Object.entries(S.deposits)) {
    const utxos = await esplora.utxos(d.address);
    for (const u of utxos) {
      const k = op(u);
      if (S.inDone[k] && S.sweeps[k]) continue;
      if (!u.status?.confirmed || tip - u.status.block_height + 1 < cfg.confirmations) continue;
      const runes = await ord.runes(k);
      const credits = [...runes].filter(([name]) => byName[name]).map(([name, amount]) => ({ mint: byName[name], amount }));
      if (!S.inDone[k]) {
        const ref = Buffer.from(u.txid, "hex");
        const done = [];
        for (const c of credits) {
          if (!(await sol.receiptExists(ref, u.vout))) {
            const sig = await sol.send([sol.bridgeInIx(new PublicKey(c.mint), new PublicKey(wallet), c.amount, ref, u.vout)]);
            done.push({ mint: c.mint, amount: c.amount, sig });
            log("released", S.runes[c.mint].name, c.amount, "->", wallet, sig);
          }
          break; // one receipt per output: one rune per deposit output (UI tells users to send one at a time)
        }
        S.inDone[k] = { wallet, credits: done, at: Date.now(), unknown: [...runes.keys()].filter((n) => !byName[n]) };
        state.save();
      }
      if (!S.sweeps[k] && !runes.size) { S.sweeps[k] = { none: true }; state.save(); continue; }
      if (!S.sweeps[k]) {
        const dep = keys.deposit(wallet);
        const sw = buildSweep({ keys, deposit: dep, depositUtxos: [u], feeUtxos: await feeUtxos(), feeRate: await esplora.feeRate() });
        const balances = {};
        for (const c of credits.slice(0, 1)) balances[c.mint] = c.amount;
        S.custodyRunes.push({ txid: sw.txid, vout: 1, value: DUST, balances });
        S.sweeps[k] = { txid: sw.txid, hex: sw.hex, status: "signed" };
        state.save();
        await broadcast(sw.hex);
        S.sweeps[k].status = "sent"; delete S.sweeps[k].hex; state.save();
        log("swept deposit", k, "->", sw.txid);
      }
    }
  }
}

// ── proof of backing ──
async function status() {
  const out = [];
  for (const [mint, r] of Object.entries(S.runes)) {
    const custody = S.custodyRunes.reduce((a, u) => a + (u.balances[mint] || 0n), 0n);
    const b = await sol.bridgeState(new PublicKey(mint)).catch(() => null);
    const onBitcoin = r.premine - custody; // Runes held by users on Bitcoin
    out.push({ mint, name: r.name, runeId: `${r.runeId.block}:${r.runeId.tx}`, decimals: r.decimals, supply: r.premine.toString(),
      custody: custody.toString(), onBitcoin: onBitcoin.toString(), lockedOnSolana: b ? b.locked.toString() : null,
      backed: b ? b.locked >= onBitcoin : null, paused: b?.paused ?? null });
  }
  return { network: cfg.network, custody: keys.custody.address, runes: out };
}

// ── HTTP API ──
function json(res, code, body) {
  res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" });
  res.end(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") return json(res, 204, {});
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/api/status") return json(res, 200, await status());
    const m = url.pathname.match(/^\/api\/deposit\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
    if (m) {
      const wallet = new PublicKey(m[1]).toBase58();
      if (!S.deposits[wallet]) { const d = keys.deposit(wallet); S.deposits[wallet] = { index: d.index, address: d.address }; state.save(); }
      return json(res, 200, { wallet, address: S.deposits[wallet].address, confirmations: cfg.confirmations });
    }
    const h = url.pathname.match(/^\/api\/history\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
    if (h) {
      const w = h[1];
      return json(res, 200, {
        out: Object.values(S.outDone).filter((x) => x.user === w).slice(-20),
        in: Object.entries(S.inDone).filter(([, x]) => x.wallet === w).map(([k, x]) => ({ outpoint: k, ...x })).slice(-20),
      });
    }
    json(res, 404, { error: "not found" });
  } catch (e) { json(res, 500, { error: e.message }); }
}).listen(cfg.port, () => log(`relayer API on :${cfg.port} · ${cfg.network} · custody ${keys.custody.address}`));

// ── main loop ──
await recover();
for (;;) {
  try { await processOut(); } catch (e) { log("out error:", e.message); }
  try { await processIn(); } catch (e) { log("in error:", e.message); }
  if (process.env.RELAYER_ONCE) { server.close(); break; }
  await sleep(cfg.pollMs);
}
export { status };
