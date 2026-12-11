import assert from "node:assert/strict";
import * as bitcoin from "bitcoinjs-lib";
import { Runestone } from "runelib";
import { Keys, buildPayout, buildSweep, buildCommit, buildReveal, isValidAddress } from "../lib/btc.mjs";

const keys = new Keys("11".repeat(32), "signet");
assert.ok(keys.custody.address.startsWith("tb1p"));
const dep = keys.deposit("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin");
assert.ok(dep.address.startsWith("tb1p")); assert.notEqual(dep.address, keys.custody.address);
assert.equal(keys.deposit("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin").address, dep.address, "deterministic");
const fake = (n, value) => ({ txid: n.repeat(64).slice(0, 64), vout: 0, value });
const v = (o) => o?._value;

// payout: 2 users, rune change back to custody, outputs decode right
const user1 = bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 7), network: keys.network }).address;
const p = buildPayout({ keys, runeId: { block: 200000, tx: 3 }, payouts: [{ address: user1, amount: 1500n }, { address: dep.address, amount: 25n }],
  runeUtxos: [{ ...fake("a", 546), amount: 10_000n }], feeUtxos: [fake("b", 50_000)], feeRate: 2 });
const tx = bitcoin.Transaction.fromHex(p.hex);
const rs = v(Runestone.decipher(p.hex));
assert.equal(rs.edicts.length, 2); assert.equal(v(rs.pointer), 3); assert.equal(p.runeChange.amount, 8475n);
assert.equal(bitcoin.address.fromOutputScript(tx.outs[1].script, keys.network), user1);
assert.equal(tx.outs[3].script.toString("hex"), keys.custody.output.toString("hex"));
const fee = 546 + 50000 - tx.outs.reduce((a, o) => a + o.value, 0);
assert.ok(fee > 0 && fee < 2000, "sane fee " + fee);
assert.throws(() => buildPayout({ keys, runeId: { block: 1, tx: 1 }, payouts: [{ address: user1, amount: 99n }], runeUtxos: [{ ...fake("a", 546), amount: 10n }], feeUtxos: [], feeRate: 2 }), /balance/);

// sweep: deposit -> custody (pointer 1), signed by both keys
const s = buildSweep({ keys, deposit: dep, depositUtxos: [fake("c", 546)], feeUtxos: [fake("d", 20_000)], feeRate: 2 });
const st = bitcoin.Transaction.fromHex(s.hex);
assert.equal(v(v(Runestone.decipher(s.hex)) .pointer), 1);
assert.equal(st.outs[1].script.toString("hex"), keys.custody.output.toString("hex"));
assert.equal(st.ins.length, 2);

// etching: commit then reveal (script-path spend with the name commitment)
const c = buildCommit({ keys, name: "QUILL•INK", feeUtxos: [fake("e", 100_000)], feeRate: 2 });
const r = buildReveal({ keys, name: "QUILL•INK", divisibility: 6, premine: 10_000_000_000_000n, symbol: "✒", commit: { txid: c.txid, vout: 0, value: c.value }, feeRate: 2 });
const rt = bitcoin.Transaction.fromHex(r.hex);
assert.equal(rt.ins[0].witness.length, 3, "sig + leaf + control block");
const et = v(v(Runestone.decipher(r.hex)).etching);
assert.equal(BigInt(v(et.premine)), 10_000_000_000_000n);
assert.equal(rt.outs[1].script.toString("hex"), keys.custody.output.toString("hex"));
assert.ok(isValidAddress(user1, keys.network)); assert.ok(!isValidAddress("bc1qnotanaddress", keys.network));
console.log("btc: all tests passed");
