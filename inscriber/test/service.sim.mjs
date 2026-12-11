import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createPrivateKey, sign } from "node:crypto";
import * as bitcoin from "bitcoinjs-lib";
import { parseWitness } from "micro-ordinals";
import { brotliDecompressSync } from "node:zlib";
import { Keypair } from "@solana/web3.js";

const dir = mkdtempSync(tmpdir() + "/ins-");
const treasury = Keypair.generate().publicKey.toBase58();
const { makeService, config } = await import("../lib/service.mjs");
const { MemoryStore } = await import("../lib/stores.mjs");
const svc = makeService({ CFG: config({ SERVICE_SEED: "44".repeat(32), TREASURY: treasury }), store: new MemoryStore() });
const { deps, createOrder, tick } = svc;
const S = new Proxy({}, { get: (_, k) => svc.store.state[k] || {} });

// creator wallet + token
const creator = Keypair.generate();
const mint = Keypair.generate().publicKey.toBase58();
const token = { mint, name: "Quill Ink", symbol: "INK", decimals: 6, supply: "1000000000000000", mintAuthority: null, updateAuthority: creator.publicKey.toBase58(), creators: [], deployer: null };
deps.tokens = { lookup: async (m) => { if (m !== mint) throw new Error("not a token mint"); return token; } };
const signMsg = (kp, msg) => {
  const jwk = { kty: "OKP", crv: "Ed25519", d: Buffer.from(kp.secretKey.slice(0, 32)).toString("base64url"), x: Buffer.from(kp.publicKey.toBytes()).toString("base64url") };
  return sign(null, Buffer.from(msg), createPrivateKey({ key: jwk, format: "jwk" })).toString("base64");
};
const message = `SCRIBE archive\nI am the creator of Solana token ${mint} ($INK).\nI authorize inscribing its history on Bitcoin.\nTimestamp: ${new Date().toISOString()}`;
const verification = { signer: creator.publicKey.toBase58(), message, signature: signMsg(creator, message) };

// chains
const w = deps.wallet;
const user = bitcoin.payments.p2tr({ internalPubkey: Buffer.alloc(32, 9), network: w.network }).address;
let funding = [{ txid: "f1".repeat(32), vout: 0, value: 2_000_000, status: { confirmed: true } }];
const broadcasts = [];
deps.feeRates = async () => ({ fastestFee: 6, halfHourFee: 4, hourFee: 2 });
deps.prices = async () => ({ btcUsd: 100000, solUsd: 200 });
deps.utxos = async () => funding;
deps.broadcast = async (hex) => { broadcasts.push(hex); const tx = bitcoin.Transaction.fromHex(hex);
  // keep funding utxos realistic: drop spent, add change outputs paying the funding address
  funding = funding.filter((u) => !tx.ins.some((i) => Buffer.from(i.hash).reverse().toString("hex") === u.txid && i.index === u.vout));
  tx.outs.forEach((o, i) => { if (o.script.equals(w.funding.output)) funding.push({ txid: tx.getId(), vout: i, value: o.value, status: { confirmed: false } }); });
  return tx.getId(); };
const payments = {};
deps.pay = {
  getSignaturesForAddress: async (ref) => payments[ref.toBase58()] ? [{ signature: payments[ref.toBase58()].sig, err: null }] : [],
  getTransaction: async (sig) => { const p = Object.values(payments).find((x) => x.sig === sig);
    return { meta: { err: null, preBalances: [5e9, 0, 0], postBalances: [5e9 - p.amount, p.amount, 0] }, transaction: { message: { staticAccountKeys: [Keypair.generate().publicKey, { toBase58: () => treasury }, { toBase58: () => p.ref }] } } }; },
};
const pay = (o, amount = o.amountLamports) => { payments[o.reference] = { sig: "SIG" + o.id, amount, ref: o.reference }; };

// 1) first order: verified, manifesto + artwork (+ metadata folded into genesis)
const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(2000, 3)]);
const o1 = await createOrder({ mint, btcAddress: user, speed: "halfHourFee", verification,
  items: [{ kind: "metadata" }, { kind: "manifesto", text: "# Why INK\nFair launches, forever on Bitcoin." }, { kind: "artwork", name: "logo.png", data: png.toString("base64") }] });
assert.equal(o1.status, "awaiting_payment"); assert.equal(o1.verified, true);
assert.deepEqual(o1.items.map((i) => i.kind), ["genesis", "manifesto", "artwork"]);
assert.ok(o1.amountSol > 0.06 && o1.amountSol < 0.2, "price " + o1.amountSol);
await tick(); assert.equal(S.orders[o1.id].status, "awaiting_payment", "not paid yet");
assert.equal((await svc.getOrder(o1.id)).status, "awaiting_payment");
pay(o1, o1.amountLamports - 1); await tick(); assert.equal(S.orders[o1.id].status, "awaiting_payment", "underpayment ignored");
pay(o1); await tick();
const d1 = S.orders[o1.id];
assert.equal(d1.status, "done", d1.lastError);
assert.equal(broadcasts.length, 5, "commitA, genesis reveal, commitB, 2 reveals");
const gTx = bitcoin.Transaction.fromHex(broadcasts[1]);
const [g] = parseWitness(gTx.ins[0].witness);
assert.equal(g.tags.contentEncoding, "br");
const gDoc = JSON.parse(brotliDecompressSync(Buffer.from(g.body)).toString());
assert.equal(gDoc.type, "genesis"); assert.equal(gDoc.verification.signer, creator.publicKey.toBase58()); assert.equal(g.tags.metadata.verified, true);
const art = parseWitness(bitcoin.Transaction.fromHex(broadcasts[4]).ins[1].witness)[0];
assert.equal(art.tags.contentType, "image/png"); assert.equal(art.tags.parent, d1.inscriptions[0].id);
const a = S.archives[mint];
assert.equal(a.verified, true); assert.equal(a.entries.length, 3); assert.equal(a.root.utxo.txid, bitcoin.Transaction.fromHex(broadcasts[4]).getId());

// 2) second order on same archive (community, unverified): milestone chains from the root, no new genesis
const o2 = await createOrder({ mint, btcAddress: user, items: [{ kind: "milestone", title: "10,000 holders", text: "Day 30." }] });
assert.deepEqual(o2.items.map((i) => i.kind), ["milestone"]); assert.equal(o2.verified, false);
pay(o2); await tick();
assert.equal(S.orders[o2.id].status, "done", S.orders[o2.id].lastError);
const ms = bitcoin.Transaction.fromHex(broadcasts[6]);
assert.equal(Buffer.from(ms.ins[0].hash).reverse().toString("hex"), bitcoin.Transaction.fromHex(broadcasts[4]).getId(), "spends latest parent");
assert.equal(parseWitness(ms.ins[1].witness)[0].tags.parent, d1.inscriptions[0].id);
assert.equal(S.archives[mint].entries.length, 4);

// 3) rejections
await assert.rejects(createOrder({ mint, btcAddress: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", items: [{ kind: "milestone", title: "x" }] }), /Taproot/);
const imp = Keypair.generate(); const m2 = message;
await assert.rejects(createOrder({ mint, btcAddress: user, verification: { signer: imp.publicKey.toBase58(), message: m2, signature: signMsg(imp, m2) }, items: [{ kind: "milestone", title: "x" }] }), /isn't one of this token's creator/);
await assert.rejects(createOrder({ mint, btcAddress: user, verification: { ...verification, signature: signMsg(imp, message) }, items: [{ kind: "milestone", title: "x" }] }), /invalid/);
await assert.rejects(createOrder({ mint, btcAddress: user, items: [{ kind: "whitepaper", name: "wp.pdf", data: Buffer.concat([Buffer.from("%PDF-1.7"), Buffer.alloc(500_000)]).toString("base64") }] }), /fingerprint/);
await assert.rejects(createOrder({ mint, btcAddress: user, items: [{ kind: "artwork", data: Buffer.from("not an image").toString("base64") }] }), /PNG/);
// 4) one payment can't pay for two orders
const o3 = await createOrder({ mint, btcAddress: user, items: [{ kind: "milestone", title: "x" }] });
payments[o3.reference] = { sig: "SIG" + o1.id, amount: o3.amountLamports, ref: o3.reference }; await tick();
assert.equal(S.orders[o3.id].status, "awaiting_payment", "reused payment rejected");
console.log("service simulation: quote ✓ verified genesis ✓ children ✓ chaining ✓ payments ✓ rejections ✓");
