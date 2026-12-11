// Runes protocol encoding (https://docs.ordinals.com/runes/specification.html)
// Exact BigInt arithmetic throughout — supplies can exceed 2^53.
import * as bitcoin from "bitcoinjs-lib";

const OP_13 = 0x5d;
export const TAG = { Body: 0n, Divisibility: 1n, Flags: 2n, Spacers: 3n, Rune: 4n, Symbol: 5n, Premine: 6n, Cap: 8n, Amount: 10n, Mint: 20n, Pointer: 22n };
const FLAG_ETCHING = 1n;
const U128_MAX = (1n << 128n) - 1n;

export function leb128(n) {
  n = BigInt(n);
  if (n < 0n || n > U128_MAX) throw new Error("leb128 out of range");
  const out = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n !== 0n) byte |= 0x80;
    out.push(byte);
  } while (n !== 0n);
  return out;
}

/** "UNCOMMON•GOODS" / "UNCOMMON.GOODS" -> { letters: "UNCOMMONGOODS", spacers: bitfield } */
export function parseRuneName(display) {
  let letters = "", spacers = 0n;
  for (const ch of display.toUpperCase()) {
    if (ch === "•" || ch === ".") {
      if (!letters.length) throw new Error("spacer cannot lead");
      spacers |= 1n << BigInt(letters.length - 1);
    } else if (ch >= "A" && ch <= "Z") letters += ch;
    else throw new Error(`Rune names allow only A–Z and spacers (got "${ch}")`);
  }
  if (!letters.length || letters.length > 28) throw new Error("Rune name must be 1–28 letters");
  if (spacers >= 1n << BigInt(letters.length - 1)) throw new Error("trailing spacer");
  return { letters, spacers };
}

export function runeValue(letters) {
  let n = 0n;
  for (let i = 0; i < letters.length; i++) {
    if (i > 0) n += 1n;
    n *= 26n;
    n += BigInt(letters.charCodeAt(i) - 65);
  }
  if (n > U128_MAX) throw new Error("rune name too long");
  return n;
}

export function runeName(value) {
  let n = BigInt(value) + 1n, s = "";
  while (n > 0n) { s = String.fromCharCode(Number((n - 1n) % 26n) + 65) + s; n = (n - 1n) / 26n; }
  return s;
}

/** Bytes committed to in the etching's tapscript: little-endian, trailing zeros trimmed. */
export function commitment(value) {
  const out = [];
  let n = BigInt(value);
  while (n > 0n) { out.push(Number(n & 0xffn)); n >>= 8n; }
  return Buffer.from(out);
}

// Reserved names start at 27 A's (value of "AAAAAAAAAAAAAAAAAAAAAAAAAAA").
export const RESERVED = runeValue("AAAAAAAAAAAAAAAAAAAAAAAAAAA");
// Minimum name length unlock schedule (mainnet): 13 letters at block 840,000,
// one letter shorter every 17,500 blocks, down to 1.
export function minNameLength(height, network = "mainnet") {
  const first = { mainnet: 840000, testnet: 2520000, signet: 0, regtest: 0 }[network] ?? 840000;
  if (height < first) return 13;
  const steps = Math.floor((height - first) / 17500);
  return Math.max(1, 13 - steps);
}

function payloadToScript(ints) {
  const bytes = Buffer.from(ints.flatMap(leb128));
  // data pushes of at most 520 bytes
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 520) chunks.push(bytes.subarray(i, i + 520));
  return bitcoin.script.compile([bitcoin.opcodes.OP_RETURN, OP_13, ...chunks]);
}

/**
 * Etching with the ENTIRE supply premined to output `pointer` (bridge custody).
 * No open-mint terms: supply is final, mirroring the sealed scroll.
 */
export function etchingScript({ name, divisibility, premine, symbol, pointer = 1 }) {
  const { letters, spacers } = parseRuneName(name);
  const ints = [TAG.Flags, FLAG_ETCHING, TAG.Rune, runeValue(letters)];
  if (divisibility) ints.push(TAG.Divisibility, BigInt(divisibility));
  if (spacers) ints.push(TAG.Spacers, spacers);
  if (symbol) ints.push(TAG.Symbol, BigInt(symbol.codePointAt(0)));
  if (premine) ints.push(TAG.Premine, BigInt(premine));
  ints.push(TAG.Pointer, BigInt(pointer));
  return payloadToScript(ints);
}

/** Transfer: edicts = [{ block, tx, amount, output }]; unallocated runes go to `pointer`. */
export function transferScript(edicts, pointer) {
  const ints = [];
  if (pointer !== undefined) ints.push(TAG.Pointer, BigInt(pointer));
  ints.push(TAG.Body);
  const sorted = [...edicts].sort((a, b) => (BigInt(a.block) - BigInt(b.block)) || (BigInt(a.tx) - BigInt(b.tx)) ? (BigInt(a.block) < BigInt(b.block) || (BigInt(a.block) === BigInt(b.block) && BigInt(a.tx) < BigInt(b.tx)) ? -1 : 1) : 0);
  let pb = 0n, pt = 0n;
  for (const e of sorted) {
    const b = BigInt(e.block), t = BigInt(e.tx);
    const db = b - pb, dt = db === 0n ? t - pt : t;
    ints.push(db, dt, BigInt(e.amount), BigInt(e.output));
    pb = b; pt = t;
  }
  return payloadToScript(ints);
}
