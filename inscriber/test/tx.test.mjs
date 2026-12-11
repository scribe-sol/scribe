import assert from "node:assert/strict";
import * as bitcoin from "bitcoinjs-lib";
import { parseWitness } from "micro-ordinals";
import { Wallet, planOrder, POSTAGE } from "../lib/tx.mjs";

const w = new Wallet("33".repeat(32), "signet");
const user = bitcoin.payments.p2tr({ internalPubkey: Buffer.alloc(32, 9), network: w.network }).address;
const funds = [{ txid: "f0".repeat(32), vout: 1, value: 300_000 }];
const specs = [
  { genesis: true, kind: "genesis", contentType: "application/json", body: Buffer.from(JSON.stringify({ mint: "X", name: "Quill" })), metadata: { p: "scribe", type: "genesis" } },
  { kind: "manifesto", contentType: "text/markdown;charset=utf-8", body: Buffer.from("# Why\n" + "fair launches forever. ".repeat(40)), metadata: { p: "scribe", type: "manifesto" } },
  { kind: "artwork", contentType: "image/webp", body: Buffer.alloc(3000, 5), metadata: { p: "scribe", type: "artwork" } },
];
const plan = planOrder({ wallet: w, specs, fundingUtxos: funds, feeRate: 3, dest: user });
assert.deepEqual(plan.txs.map((t) => t.kind), ["commit-genesis", "reveal-genesis", "commit", "reveal", "reveal"]);
const T = plan.txs.map((t) => bitcoin.Transaction.fromHex(t.hex));
// genesis reveal: spends commitA:0, sends root to keeper
assert.equal(T[1].ins[0].hash.reverse().toString("hex"), plan.txs[0].txid);
assert.equal(bitcoin.address.fromOutputScript(T[1].outs[0].script, w.network), w.keeper.address);
const gId = plan.inscriptions[0].id;
// children: input0 = parent (keeper), input1 = commit; output0 = keeper (parent back), output1 = user (new inscription)
for (const k of [3, 4]) {
  const t = T[k];
  assert.equal(t.ins.length, 2); assert.equal(t.outs.length, 2);
  assert.equal(bitcoin.address.fromOutputScript(t.outs[0].script, w.network), w.keeper.address);
  assert.equal(bitcoin.address.fromOutputScript(t.outs[1].script, w.network), user);
  assert.equal(t.outs[1].value, POSTAGE);
  const [ins] = parseWitness(t.ins[1].witness);
  assert.equal(ins.tags.parent, gId, "child points at genesis");
}
// parent chain: reveal 2 spends reveal 1's output 0
assert.equal(T[4].ins[0].hash.reverse().toString("hex"), plan.txs[3].txid);
assert.equal(T[3].ins[0].hash.reverse().toString("hex"), plan.txs[1].txid);
// fees: each reveal pays ~3 sat/vB
for (const k of [1, 3, 4]) {
  const t = T[k];
  const inVal = k === 1 ? T[0].outs[0].value : T[2].outs[k - 3].value + POSTAGE;
  const fee = inVal - t.outs.reduce((a, o) => a + o.value, 0);
  const rate = fee / t.virtualSize();
  assert.ok(rate >= 3 && rate < 3.2, "reveal fee rate " + rate);
}
// commit B outputs funded from commit A's change
assert.equal(T[2].ins[0].hash.reverse().toString("hex"), plan.txs[0].txid);
assert.equal(plan.parent.id, gId); assert.equal(plan.parent.utxo.txid, plan.txs[4].txid);
// second order on the same archive: no genesis, parent chained from previous plan
const p2 = planOrder({ wallet: w, specs: [{ kind: "milestone", contentType: "text/markdown", body: Buffer.from("# 10k holders"), metadata: { p: "scribe" } }], parent: plan.parent, fundingUtxos: plan.fundsLeft, feeRate: 2, dest: user });
assert.deepEqual(p2.txs.map((t) => t.kind), ["commit", "reveal"]);
assert.equal(bitcoin.Transaction.fromHex(p2.txs[1].hex).ins[0].hash.reverse().toString("hex"), plan.txs[4].txid);
assert.throws(() => planOrder({ wallet: w, specs, fundingUtxos: [{ txid: "aa".repeat(32), vout: 0, value: 1000 }], feeRate: 3, dest: user }), /needs more BTC/);
console.log("tx: genesis + children, parent chaining, exact fees, funding — all tests passed");
