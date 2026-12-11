import assert from "node:assert/strict";
import * as bitcoin from "bitcoinjs-lib";
import { parseWitness } from "micro-ordinals";
import { Keypair } from "@solana/web3.js";
import { makeService, config } from "../lib/service.mjs";
import { MemoryStore } from "../lib/stores.mjs";

const treasury = Keypair.generate().publicKey.toBase58();
const svc = makeService({ CFG: config({ SERVICE_SEED: "66".repeat(32), TREASURY: treasury }), store: new MemoryStore() });
const { deps } = svc; const w = deps.wallet;
const mint = Keypair.generate().publicKey.toBase58();
deps.tokens = { lookup: async () => ({ mint, name: "Moon Cat", symbol: "MCAT", decimals: 6, supply: "1", mintAuthority: null, updateAuthority: null, creators: [] }) };
deps.feeRates = async () => ({ fastestFee: 6, halfHourFee: 4, hourFee: 2 });
deps.prices = async () => ({ btcUsd: 100000, solUsd: 200 });
let funding = [{ txid: "f2".repeat(32), vout: 0, value: 5_000_000 }]; const casts = []; let confirmed = new Set();
deps.utxos = async () => funding;
deps.esplora = async (path) => { const m = path.match(/^\/tx\/([0-9a-f]{64})\/status$/); return { confirmed: !!(m && confirmed.has(m[1])) }; };
deps.broadcast = async (hex) => { casts.push(hex); const tx = bitcoin.Transaction.fromHex(hex);
  funding = funding.filter((u) => !tx.ins.some((i) => Buffer.from(i.hash).reverse().toString("hex") === u.txid && i.index === u.vout));
  tx.outs.forEach((o, i) => { if (o.script.equals(w.funding.output)) funding.push({ txid: tx.getId(), vout: i, value: o.value }); }); return tx.getId(); };
const pays = {};
deps.pay = { getSignaturesForAddress: async (r) => (pays[r.toBase58()] ? [{ signature: "S" + r.toBase58(), err: null }] : []),
  getTransaction: async (sig) => { const ref = sig.slice(1); return { meta: { err: null, preBalances: [9e9, 0, 0], postBalances: [9e9 - pays[ref], pays[ref], 0] }, transaction: { message: { staticAccountKeys: [Keypair.generate().publicKey, { toBase58: () => treasury }, { toBase58: () => ref }] } } }; } };
const user = bitcoin.payments.p2tr({ internalPubkey: Buffer.from("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798", "hex"), network: w.network }).address;
const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(20000, 3)]);
const run = async (o) => { pays[o.reference] = o.amountLamports; await svc.tick(); return svc.store.state.orders[o.id]; };

// artwork + 25 collectibles in one order
const o = await svc.createOrder({ mint, btcAddress: user, items: [{ kind: "artwork", name: "cat.png", data: png.toString("base64") }, { kind: "collectible", quantity: 25, source: "order", title: "Moon Cat OG" }] });
assert.equal(o.items.filter((i) => i.kind === "collectible").length, 25);
const d = await run(o);
assert.equal(d.status, "done", d.lastError);
const kinds = d.plan.txs.map((t) => t.kind);
assert.deepEqual([kinds[0], kinds[1], kinds[2], kinds[3], kinds[4]], ["commit-genesis", "reveal-genesis", "commit", "reveal", "commit-editions"]);
assert.equal(kinds.filter((k) => k === "reveal-edition").length, 25);
const artId = d.inscriptions.find((x) => x.kind === "artwork").id;
// every edition: delegates to the artwork, independent (spends only its own commit output), delivered to the user
const editionHexes = casts.slice(-25);
for (const [n, hex] of editionHexes.entries()) {
  const tx = bitcoin.Transaction.fromHex(hex);
  assert.equal(tx.ins.length, 1, "no parent chain");
  const [ins] = parseWitness(tx.ins[0].witness);
  assert.equal(ins.tags.delegate, artId); assert.equal(ins.tags.metadata.edition, n + 1); assert.equal(ins.tags.metadata.of, 25);
  assert.equal(bitcoin.address.fromOutputScript(tx.outs[0].script, w.network), user);
}
const artBytes = 20008, edVsize = bitcoin.Transaction.fromHex(editionHexes[0]).virtualSize();
assert.ok(edVsize < 200, "edition reveal is tiny: " + edVsize + " vB");
const a = svc.store.state.archives[mint];
assert.equal(a.entries.at(-1).title, "Collectibles ×25"); assert.equal(a.entries.at(-1).editions.length, 25);

// quote reflects the cheap editions: 25 editions cost far less than one more copy of the art
assert.ok(o.sats < 8 * 20000 / 4 * 4, "quote sane: " + o.sats);

// chain-limit safeguard: push the archive's unconfirmed chain near 25, next child order must wait
svc.store.state.archives[mint].chainDepth = 19;
const o2 = await svc.createOrder({ mint, btcAddress: user, items: [{ kind: "milestone", title: "A" }, { kind: "milestone", title: "B" }] });
let d2 = await run(o2);
assert.equal(d2.status, "paid"); assert.match(d2.note, /waiting/);
confirmed.add(svc.store.state.archives[mint].root.utxo.txid);
d2 = (await svc.tick(), svc.store.state.orders[o2.id]);
assert.equal(d2.status, "done", d2.lastError); assert.equal(svc.store.state.archives[mint].chainDepth, 2);
await assert.rejects(svc.createOrder({ mint, btcAddress: user, items: [{ kind: "collectible", quantity: 5, source: "order" }] }), /add an artwork/);
await assert.rejects(svc.createOrder({ mint, btcAddress: user, items: [{ kind: "collectible", quantity: 500, source: "order" }] }), /1–100/);
console.log(`collectibles: artwork + 25 delegate editions ✓ (${edVsize} vB each) · no parent chain ✓ · chain-limit wait ✓ · quote ${o.sats} sats`);
