// Ordinals inscription envelopes (https://docs.ordinals.com/inscriptions.html)
//   <xonly pubkey> OP_CHECKSIG OP_FALSE OP_IF "ord" [tag value]* OP_0 <body chunks> OP_ENDIF
// Tags are written as explicit 1-byte pushes (never OP_1..OP_16) so every indexer parses them.
import { brotliCompressSync, constants } from "node:zlib";

const OP_0 = 0x00, OP_IF = 0x63, OP_ENDIF = 0x68, OP_CHECKSIG = 0xac;
export const TAG = { contentType: 1, pointer: 2, parent: 3, metadata: 5, metaprotocol: 7, contentEncoding: 9, delegate: 11 };

/** Raw data push (always a push opcode, even for 1-byte values). */
export function push(data) {
  const b = Buffer.from(data);
  if (b.length === 0) return Buffer.from([OP_0]);
  if (b.length < 76) return Buffer.concat([Buffer.from([b.length]), b]);
  if (b.length < 256) return Buffer.concat([Buffer.from([0x4c, b.length]), b]);
  if (b.length <= 520) { const l = Buffer.alloc(2); l.writeUInt16LE(b.length); return Buffer.concat([Buffer.from([0x4d]), l, b]); }
  throw new Error("push > 520 bytes");
}
const chunks = (b, n = 520) => { const out = []; for (let i = 0; i < b.length; i += n) out.push(b.subarray(i, i + n)); return out; };

/** Inscription id "<txid>i<index>" -> bytes for the parent tag (txid reversed, index LE without trailing zeros). */
export function inscriptionIdBytes(id) {
  const m = /^([0-9a-f]{64})i(\d+)$/.exec(id);
  if (!m) throw new Error("bad inscription id " + id);
  const txid = Buffer.from(m[1], "hex").reverse();
  let idx = Number(m[2]); const ib = [];
  while (idx > 0) { ib.push(idx & 0xff); idx >>>= 8; }
  return Buffer.concat([txid, Buffer.from(ib)]);
}

// ── minimal CBOR (maps, arrays, text, uint, bool, null) for the metadata tag ──
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
  if (n < 2 ** 32) { const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b; }
  const b = Buffer.alloc(9); b[0] = (major << 5) | 27; b.writeBigUInt64BE(BigInt(n), 1); return b;
}
export function cbor(v) {
  if (v === null || v === undefined) return Buffer.from([0xf6]);
  if (v === true) return Buffer.from([0xf5]);
  if (v === false) return Buffer.from([0xf4]);
  if (typeof v === "number") {
    if (Number.isInteger(v) && v >= 0) return head(0, v);
    if (Number.isInteger(v) && v < 0) return head(1, -1 - v);
    return cbor(String(v));
  }
  if (typeof v === "string") { const b = Buffer.from(v, "utf8"); return Buffer.concat([head(3, b.length), b]); }
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  const entries = Object.entries(v).filter(([, x]) => x !== undefined);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

const TEXTY = /^(text\/|application\/(json|javascript|xml)|image\/svg)/;
/**
 * Build the tapscript leaf for one inscription.
 * spec: { contentType, body: Buffer, parent?: "<txid>i<n>", metadata?: object, compress?: bool }
 */
export function envelopeScript(xonlyPubkey, spec) {
  let body = Buffer.from(spec.body || []);
  let encoding = null;
  if (spec.compress !== false && TEXTY.test(spec.contentType) && body.length > 64) {
    const br = brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT } });
    if (br.length < body.length) { body = br; encoding = "br"; }
  }
  const parts = [push(xonlyPubkey), Buffer.from([OP_CHECKSIG, OP_0, OP_IF]), push(Buffer.from("ord"))];
  if (spec.contentType) parts.push(push([TAG.contentType]), push(Buffer.from(spec.contentType)));
  if (spec.parent) parts.push(push([TAG.parent]), push(inscriptionIdBytes(spec.parent)));
  if (spec.metadata) for (const c of chunks(cbor(spec.metadata))) parts.push(push([TAG.metadata]), push(c));
  if (encoding) parts.push(push([TAG.contentEncoding]), push(Buffer.from(encoding)));
  if (spec.delegate) parts.push(push([TAG.delegate]), push(inscriptionIdBytes(spec.delegate)));
  if (body.length) { parts.push(Buffer.from([OP_0])); for (const c of chunks(body)) parts.push(push(c)); }
  parts.push(Buffer.from([OP_ENDIF]));
  return { script: Buffer.concat(parts), bodyBytes: body.length, encoding };
}
