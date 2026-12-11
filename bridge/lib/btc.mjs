// Bitcoin side of the bridge: custody keys, esplora (mempool.space-compatible)
// chain API, ord indexer for rune balances, and transaction builders.
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { BIP32Factory } from "bip32";
import { createHash } from "node:crypto";
import { etchingScript, transferScript, commitment, parseRuneName, runeValue } from "./runes.mjs";

bitcoin.initEccLib(ecc);
const bip32 = BIP32Factory(ecc);
export const DUST = 546;

export function net(name) {
  return name === "mainnet" ? bitcoin.networks.bitcoin : name === "regtest" ? bitcoin.networks.regtest : bitcoin.networks.testnet; // signet/testnet share params
}
const xonly = (pk) => Buffer.from(pk.subarray(1, 33));

/** Key-path taproot wallet for one BIP32 node. */
function p2trWallet(node, network) {
  const internal = xonly(node.publicKey);
  const pay = bitcoin.payments.p2tr({ internalPubkey: internal, network });
  const tweak = bitcoin.crypto.taggedHash("TapTweak", internal);
  const signer = node.tweak(tweak);
  return { internal, address: pay.address, output: pay.output, signer, node };
}

export class Keys {
  constructor(seedHex, networkName) {
    this.network = net(networkName);
    this.root = bip32.fromSeed(Buffer.from(seedHex, "hex"), this.network);
    const coin = networkName === "mainnet" ? 0 : 1;
    this.base = `m/86'/${coin}'/0'`;
    this.custody = p2trWallet(this.root.derivePath(`${this.base}/0/0`), this.network);
  }
  /** Deterministic deposit address for a Solana wallet. */
  depositIndex(solanaPubkey) {
    return createHash("sha256").update("scribe-deposit:" + solanaPubkey).digest().readUInt32BE(0) & 0x7fffffff;
  }
  deposit(solanaPubkey) {
    const i = this.depositIndex(solanaPubkey);
    return { index: i, ...p2trWallet(this.root.derivePath(`${this.base}/1/${i}`), this.network) };
  }
  /** Script-path wallet used for the etching commitment. */
  etchCommit(name) {
    const node = this.root.derivePath(`${this.base}/2/0`);
    const internal = xonly(node.publicKey);
    const c = commitment(runeValue(parseRuneName(name).letters));
    const leaf = bitcoin.script.compile([internal, bitcoin.opcodes.OP_CHECKSIG, bitcoin.opcodes.OP_0, bitcoin.opcodes.OP_IF, c, bitcoin.opcodes.OP_ENDIF]);
    const scriptTree = { output: leaf };
    const redeem = { output: leaf, redeemVersion: 0xc0 };
    const pay = bitcoin.payments.p2tr({ internalPubkey: internal, scriptTree, redeem, network: this.network });
    return { address: pay.address, output: pay.output, leaf, controlBlock: pay.witness[pay.witness.length - 1], node };
  }
}

// ── chain API (esplora) ──
export class Esplora {
  constructor(base) { this.base = base.replace(/\/$/, ""); }
  async get(path, text = false) {
    const r = await fetch(this.base + path);
    if (!r.ok) throw new Error(`esplora ${path}: ${r.status} ${await r.text()}`);
    return text ? r.text() : r.json();
  }
  utxos(addr) { return this.get(`/address/${addr}/utxo`); }
  tip() { return this.get(`/blocks/tip/height`, true).then(Number); }
  status(txid) { return this.get(`/tx/${txid}/status`); }
  txids(blockHash) { return this.get(`/block/${blockHash}/txids`); }
  async feeRate() { try { const f = await this.get(`/v1/fees/recommended`); return Math.max(2, f.halfHourFee || 2); } catch { return 2; } }
  async broadcast(hex) {
    const r = await fetch(this.base + "/tx", { method: "POST", body: hex });
    const t = await r.text();
    if (!r.ok) throw new Error("broadcast failed: " + t);
    return t.trim();
  }
  async confirmations(txid) {
    const s = await this.status(txid);
    if (!s.confirmed) return 0;
    return (await this.tip()) - s.block_height + 1;
  }
  /** Rune id (block:tx index) of a confirmed transaction. */
  async runeIdOf(txid) {
    const s = await this.status(txid);
    if (!s.confirmed) return null;
    const ids = await this.txids(s.block_hash);
    return { block: s.block_height, tx: ids.indexOf(txid) };
  }
}

// ── ord indexer (rune balances per output) ──
export class Ord {
  constructor(base) { this.base = base.replace(/\/$/, ""); }
  /** -> Map(runeName -> BigInt amount) for txid:vout. Exact: amounts parsed as BigInt. */
  async runes(outpoint) {
    const r = await fetch(`${this.base}/output/${outpoint}`, { headers: { Accept: "application/json" } });
    if (r.status === 404) return new Map();
    if (!r.ok) throw new Error(`ord ${outpoint}: ${r.status}`);
    const raw = (await r.text()).replace(/"amount"\s*:\s*(\d+)/g, '"amount":"$1"');
    const j = JSON.parse(raw);
    const m = new Map();
    const runes = j.runes || {};
    if (Array.isArray(runes)) for (const [name, v] of runes) m.set(name.replace(/•/g, ""), BigInt(v.amount));
    else for (const [name, v] of Object.entries(runes)) m.set(name.replace(/•/g, ""), BigInt(v.amount ?? v));
    return m;
  }
}

// ── transaction building ──
const vbytes = (nIn, outs) => Math.ceil(10.5 + nIn * 57.5 + outs.reduce((a, s) => a + 9 + s.length, 0));

function pickFees(feeUtxos, need) {
  const sel = []; let sum = 0;
  for (const u of [...feeUtxos].sort((a, b) => b.value - a.value)) { sel.push(u); sum += u.value; if (sum >= need) return { sel, sum }; }
  throw new Error(`custody needs more BTC for fees (have ${sum} sats, need ${need})`);
}

/**
 * Pay out a rune from custody to several Bitcoin addresses in one tx.
 * runeUtxos: [{ txid, vout, value, amount }] holding this rune at custody.
 * Returns { hex, txid, runeChange: { vout, amount } }.
 */
export function buildPayout({ keys, runeId, payouts, runeUtxos, feeUtxos, feeRate }) {
  const total = payouts.reduce((a, p) => a + BigInt(p.amount), 0n);
  const have = runeUtxos.reduce((a, u) => a + BigInt(u.amount), 0n);
  if (have < total) throw new Error(`custody rune balance ${have} < payouts ${total}`);
  const network = keys.network;
  const edicts = payouts.map((p, i) => ({ block: runeId.block, tx: runeId.tx, amount: p.amount, output: i + 1 }));
  const changeIdx = payouts.length + 1;
  const outs = [
    { script: transferScript(edicts, changeIdx), value: 0 },
    ...payouts.map((p) => ({ script: bitcoin.address.toOutputScript(p.address, network), value: DUST })),
    { script: keys.custody.output, value: DUST }, // rune change stays in custody
  ];
  const runeIn = runeUtxos.reduce((a, u) => a + u.value, 0);
  const sizeGuess = vbytes(runeUtxos.length + 2, [...outs.map((o) => o.script), keys.custody.output]);
  const need = outs.reduce((a, o) => a + o.value, 0) + sizeGuess * feeRate - runeIn;
  const { sel, sum } = need > 0 ? pickFees(feeUtxos, need + DUST) : { sel: [], sum: 0 };
  const inputs = [...runeUtxos, ...sel];
  const fee = vbytes(inputs.length, [...outs.map((o) => o.script), keys.custody.output]) * feeRate;
  const change = runeIn + sum - outs.reduce((a, o) => a + o.value, 0) - fee;
  if (change >= DUST) outs.push({ script: keys.custody.output, value: change });
  const psbt = new bitcoin.Psbt({ network });
  for (const u of inputs) psbt.addInput({ hash: u.txid, index: u.vout, witnessUtxo: { script: keys.custody.output, value: u.value }, tapInternalKey: keys.custody.internal });
  for (const o of outs) psbt.addOutput(o);
  inputs.forEach((_, i) => psbt.signInput(i, keys.custody.signer));
  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), txid: tx.getId(), runeChange: { vout: changeIdx, amount: have - total, value: DUST }, spent: inputs };
}

/** Move a rune deposit (at a user's deposit address) into custody. */
export function buildSweep({ keys, deposit, depositUtxos, feeUtxos, feeRate }) {
  const network = keys.network;
  const outs = [{ script: transferScript([], 1), value: 0 }, { script: keys.custody.output, value: DUST }];
  const depIn = depositUtxos.reduce((a, u) => a + u.value, 0);
  const size = vbytes(depositUtxos.length + 1, [...outs.map((o) => o.script), keys.custody.output]);
  const need = DUST + size * feeRate - depIn;
  const { sel, sum } = need > 0 ? pickFees(feeUtxos, need + DUST) : { sel: [], sum: 0 };
  const change = depIn + sum - DUST - vbytes(depositUtxos.length + sel.length, [...outs.map((o) => o.script), keys.custody.output]) * feeRate;
  if (change >= DUST) outs.push({ script: keys.custody.output, value: change });
  const psbt = new bitcoin.Psbt({ network });
  for (const u of depositUtxos) psbt.addInput({ hash: u.txid, index: u.vout, witnessUtxo: { script: deposit.output, value: u.value }, tapInternalKey: deposit.internal });
  for (const u of sel) psbt.addInput({ hash: u.txid, index: u.vout, witnessUtxo: { script: keys.custody.output, value: u.value }, tapInternalKey: keys.custody.internal });
  for (const o of outs) psbt.addOutput(o);
  depositUtxos.forEach((_, i) => psbt.signInput(i, deposit.signer));
  sel.forEach((_, i) => psbt.signInput(depositUtxos.length + i, keys.custody.signer));
  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), txid: tx.getId(), spent: [...depositUtxos, ...sel] };
}

/** Step 1 of etching: fund the commitment output (must confirm 6 blocks). */
export function buildCommit({ keys, name, feeUtxos, feeRate, amount = 20000 }) {
  const c = keys.etchCommit(name);
  const outs = [{ script: c.output, value: amount }];
  const { sel, sum } = pickFees(feeUtxos, amount + 300 * feeRate);
  const fee = vbytes(sel.length, [c.output, keys.custody.output]) * feeRate;
  const change = sum - amount - fee;
  if (change >= DUST) outs.push({ script: keys.custody.output, value: change });
  const psbt = new bitcoin.Psbt({ network: keys.network });
  for (const u of sel) psbt.addInput({ hash: u.txid, index: u.vout, witnessUtxo: { script: keys.custody.output, value: u.value }, tapInternalKey: keys.custody.internal });
  for (const o of outs) psbt.addOutput(o);
  sel.forEach((_, i) => psbt.signInput(i, keys.custody.signer));
  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), txid: tx.getId(), vout: 0, value: amount, spent: sel };
}

/** Step 2: reveal = the etching. Entire supply premined to custody (output 1). */
export function buildReveal({ keys, name, divisibility, premine, symbol, commit, feeRate }) {
  const c = keys.etchCommit(name);
  const outs = [
    { script: etchingScript({ name, divisibility, premine, symbol, pointer: 1 }), value: 0 },
    { script: keys.custody.output, value: DUST },
  ];
  const fee = Math.ceil((vbytes(1, outs.map((o) => o.script)) + 40) * feeRate);
  const change = commit.value - DUST - fee;
  if (change >= DUST) outs.push({ script: keys.custody.output, value: change });
  const psbt = new bitcoin.Psbt({ network: keys.network });
  psbt.addInput({
    hash: commit.txid, index: commit.vout, sequence: 0xfffffffd,
    witnessUtxo: { script: c.output, value: commit.value },
    tapLeafScript: [{ leafVersion: 0xc0, script: c.leaf, controlBlock: c.controlBlock }],
  });
  for (const o of outs) psbt.addOutput(o);
  psbt.signInput(0, c.node);
  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), txid: tx.getId() };
}

export function isValidAddress(addr, network) {
  try { bitcoin.address.toOutputScript(addr, network); return true; } catch { return false; }
}
