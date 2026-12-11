import assert from "node:assert/strict";
import { parseWitness } from "micro-ordinals";
import { CBOR } from "micro-ordinals/cbor.js";
import { envelopeScript, cbor, inscriptionIdBytes } from "../lib/envelope.mjs";
import { brotliDecompressSync } from "node:zlib";

const xonly = Buffer.alloc(32, 2);
const parent = "ab".repeat(32) + "i3";
const meta = { p: "scribe", v: 1, mint: "6onPiskHfbL4CBmpghywdNMFq94QEZaokWVLPawapump", n: 70000, ok: true, list: ["a", 1] };
const text = "# Manifesto\n" + "Solana is where tokens live. Bitcoin is where their history lives forever. ".repeat(30);
const big = Buffer.alloc(1500, 7); // multi-chunk binary body
const e1 = envelopeScript(xonly, { contentType: "text/markdown;charset=utf-8", body: Buffer.from(text), parent, metadata: meta });
const e2 = envelopeScript(xonly, { contentType: "image/webp", body: big });
const dummy = [Buffer.alloc(64)], cb = Buffer.alloc(33, 0xc0);
const [i1] = parseWitness([...dummy, e1.script, cb]);
const [i2] = parseWitness([...dummy, e2.script, cb]);
assert.equal(i1.tags.contentType, "text/markdown;charset=utf-8");
assert.equal(i1.tags.contentEncoding, "br"); assert.equal(e1.encoding, "br");
assert.equal(Buffer.from(brotliDecompressSync(Buffer.from(i1.body))).toString(), text);
assert.equal(i1.tags.parent, parent, "parent round-trips");
assert.deepEqual(i1.tags.metadata, meta, "CBOR metadata round-trips");
assert.ok(e1.bodyBytes < text.length / 3, "compressed");
assert.equal(i2.tags.contentType, "image/webp"); assert.equal(Buffer.from(i2.body).length, 1500); assert.equal(i2.tags.contentEncoding, undefined);
assert.deepEqual(CBOR.decode(cbor({ a: 1, b: "x", c: [true, null] })), { a: 1, b: "x", c: [true, null] });
assert.equal(inscriptionIdBytes("ab".repeat(32) + "i0").length, 32);
assert.equal(inscriptionIdBytes("ab".repeat(32) + "i256").toString("hex").slice(64), "0001");
console.log("envelope: all tests passed (verified with micro-ordinals parser)");
