import assert from "node:assert/strict";
import * as bitcoin from "bitcoinjs-lib";
import { Runestone } from "runelib";
import { leb128, runeValue, runeName, parseRuneName, commitment, etchingScript, transferScript, minNameLength } from "../lib/runes.mjs";

// spec vectors
assert.equal(runeValue("A"), 0n); assert.equal(runeValue("B"), 1n); assert.equal(runeValue("Z"), 25n);
assert.equal(runeValue("AA"), 26n); assert.equal(runeValue("AB"), 27n); assert.equal(runeValue("ZZ"), 701n); assert.equal(runeValue("AAA"), 702n);
for (const n of ["A","ZZ","UNCOMMONGOODS","QUILLINK","BCGDENLQRQWDSLRUGSNLBTMFIJAV"]) assert.equal(runeName(runeValue(n)), n);
assert.deepEqual(leb128(0), [0]); assert.deepEqual(leb128(127), [127]); assert.deepEqual(leb128(128), [0x80, 1]); assert.deepEqual(leb128(300), [0xac, 0x02]);
assert.deepEqual(parseRuneName("UNCOMMON•GOODS"), { letters: "UNCOMMONGOODS", spacers: 128n });
assert.throws(() => parseRuneName("ABC1"));
assert.equal(minNameLength(840000), 13); assert.equal(minNameLength(927000), 9); assert.equal(minNameLength(0, "signet"), 13); assert.equal(minNameLength(300000, "signet"), 1);

// round-trip through runelib's decoder (independent implementation)
function tx(script) { const t = new bitcoin.Transaction(); t.version = 2; t.addInput(Buffer.alloc(32, 1), 0); t.addOutput(script, 0); t.addOutput(Buffer.from("5120" + "11".repeat(32), "hex"), 546); t.addOutput(Buffer.from("5120" + "22".repeat(32), "hex"), 546); return t.toHex(); }
const premine = 10_000_000_000_000n; // > 2^43 base units
const e = Runestone.decipher(tx(etchingScript({ name: "QUILL•INK", divisibility: 6, premine, symbol: "✒", pointer: 1 })));
const v = (o) => o?._value;
const st = v(e), et = v(st.etching);
assert.equal(v(et.rune).value, runeValue("QUILLINK"));
assert.equal(v(et.divisibility), 6);
assert.equal(v(et.spacers), 16);
assert.equal(BigInt(v(et.premine)), premine);
assert.equal(v(et.symbol), "✒");
assert.equal(v(st.pointer), 1);

const t = Runestone.decipher(tx(transferScript([{ block: 220000, tx: 15, amount: 123456789n, output: 1 }, { block: 220000, tx: 15, amount: 5n, output: 2 }], 2)));
const ts = v(t);
assert.equal(ts.edicts.length, 2);
assert.equal(ts.edicts[0].id.block, 220000); assert.equal(ts.edicts[0].id.idx, 15);
assert.equal(BigInt(ts.edicts[0].amount), 123456789n); assert.equal(Number(ts.edicts[1].output), 2);
assert.equal(commitment(runeValue("QUILLINK")).toString("hex"), (() => { let n = runeValue("QUILLINK"), h = ""; while (n) { h += (n & 255n).toString(16).padStart(2, "0"); n >>= 8n; } return h; })());
console.log("runes: all tests passed");
