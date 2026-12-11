// Commit / reveal transactions for inscriptions, with parent→child chaining.
//
// Genesis:  commitA -> reveal(genesis) -> genesis lands at the KEEPER address (it's the archive root).
// Children: commitB (one output per child) -> reveal_i spends [parent (keeper key-path), commit_i (script path)]
//           outputs [parent back to keeper, new inscription to the user]. Parent sat = input 0 -> output 0;
//           new inscription = first sat of input 1 = offset P -> output 1 (the user's).
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { BIP32Factory } from "bip32";
import { envelopeScript } from "./envelope.mjs";

bitcoin.initEccLib(ecc);
const bip32 = BIP32Factory(ecc);
export const POSTAGE = 330;
const xonly = (pk) => Buffer.from(pk.subarray(1, 33));
const schnorrOk = (pub, msg, sig) => ecc.verifySchnorr(msg, pub, sig);
function finalize(psbt) { if (!psbt.validateSignaturesOfAllInputs(schnorrOk)) throw new Error("signature check failed"); psbt.finalizeAllInputs(); }

export function net(name) { return name === "mainnet" ? bitcoin.networks.bitcoin : name === "regtest" ? bitcoin.networks.regtest : bitcoin.networks.testnet; }

function keyWallet(node, network) {
  const internal = xonly(node.publicKey);
  const pay = bitcoin.payments.p2tr({ internalPubkey: internal, network });
  return { internal, address: pay.address, output: pay.output, signer: node.tweak(bitcoin.crypto.taggedHash("TapTweak", internal)) };
}

export class Wallet {
  constructor(seedHex, networkName) {
    this.network = net(networkName);
    const root = bip32.fromSeed(Buffer.from(seedHex, "hex"), this.network);
    const base = `m/86'/${networkName === "mainnet" ? 0 : 1}'/1'`;
    this.funding = keyWallet(root.derivePath(`${base}/0/0`), this.network); // pays fees, receives change
    this.keeper = keyWallet(root.derivePath(`${base}/1/0`), this.network);  // holds archive roots (genesis)
    this.scriptNode = root.derivePath(`${base}/2/0`);                        // signs envelope leaves
    this.scriptKey = xonly(this.scriptNode.publicKey);
  }
  /** Taproot address committing to one inscription leaf. */
  commitFor(spec) {
    const { script: leaf, bodyBytes, encoding } = envelopeScript(this.scriptKey, spec);
    const redeem = { output: leaf, redeemVersion: 0xc0 };
    const pay = bitcoin.payments.p2tr({ internalPubkey: this.scriptKey, scriptTree: { output: leaf }, redeem, network: this.network });
    return { leaf, output: pay.output, address: pay.address, controlBlock: pay.witness[pay.witness.length - 1], bodyBytes, encoding };
  }
}

/** Build + sign a reveal. If parent is given it is input 0 and returns to the keeper. */
export function buildReveal({ wallet, commit, commitUtxo, parentUtxo, dest, feeRate }) {
  const psbt = new bitcoin.Psbt({ network: wallet.network });
  const destScript = bitcoin.address.toOutputScript(dest, wallet.network);
  if (parentUtxo) psbt.addInput({ hash: parentUtxo.txid, index: parentUtxo.vout, witnessUtxo: { script: wallet.keeper.output, value: parentUtxo.value }, tapInternalKey: wallet.keeper.internal });
  psbt.addInput({ hash: commitUtxo.txid, index: commitUtxo.vout, witnessUtxo: { script: commit.output, value: commitUtxo.value },
    tapLeafScript: [{ leafVersion: 0xc0, script: commit.leaf, controlBlock: commit.controlBlock }] });
  if (parentUtxo) psbt.addOutput({ script: wallet.keeper.output, value: parentUtxo.value });
  psbt.addOutput({ script: destScript, value: POSTAGE });
  if (parentUtxo) psbt.signInput(0, wallet.keeper.signer);
  psbt.signInput(parentUtxo ? 1 : 0, wallet.scriptNode);
  finalize(psbt);
  const tx = psbt.extractTransaction(true);
  const fee = commitUtxo.value - POSTAGE;
  return { tx, hex: tx.toHex(), txid: tx.getId(), vsize: tx.virtualSize(), fee, rate: fee / tx.virtualSize(), inscriptionVout: parentUtxo ? 1 : 0 };
}

/** Exact value the commit output needs so the reveal pays `feeRate`. */
export function revealCost({ wallet, commit, withParent, dest, feeRate }) {
  const fake = { txid: "11".repeat(32), vout: 0, value: 10_000_000 };
  const r = buildReveal({ wallet, commit, commitUtxo: fake, parentUtxo: withParent ? { txid: "22".repeat(32), vout: 0, value: POSTAGE } : null, dest, feeRate });
  return POSTAGE + Math.ceil(r.vsize * feeRate);
}

/** Commit tx paying each commit address its exact amount from the funding wallet. */
export function buildCommit({ wallet, outputs, fundingUtxos, feeRate }) {
  const need = outputs.reduce((a, o) => a + o.value, 0);
  const sorted = [...fundingUtxos].sort((a, b) => b.value - a.value);
  const sel = []; let sum = 0;
  const size = (nIn, nOut) => Math.ceil(10.5 + nIn * 57.5 + nOut * 43);
  for (const u of sorted) { sel.push(u); sum += u.value; if (sum >= need + size(sel.length, outputs.length + 1) * feeRate + POSTAGE) break; }
  const fee = Math.ceil(size(sel.length, outputs.length + 1) * feeRate);
  if (sum < need + fee) throw new Error(`service wallet needs more BTC (have ${sum} sats, need ${need + fee})`);
  const psbt = new bitcoin.Psbt({ network: wallet.network });
  for (const u of sel) psbt.addInput({ hash: u.txid, index: u.vout, witnessUtxo: { script: wallet.funding.output, value: u.value }, tapInternalKey: wallet.funding.internal });
  for (const o of outputs) psbt.addOutput({ script: o.script, value: o.value });
  const change = sum - need - fee;
  if (change >= POSTAGE) psbt.addOutput({ script: wallet.funding.output, value: change });
  sel.forEach((_, i) => psbt.signInput(i, wallet.funding.signer));
  finalize(psbt);
  const tx = psbt.extractTransaction();
  return { tx, hex: tx.toHex(), txid: tx.getId(), spent: sel, fee, change: change >= POSTAGE ? { vout: outputs.length, value: change } : null };
}

/**
 * Plan every transaction for an order, offline, before anything is broadcast.
 * specs[0] may be { genesis: true, ... } when the token has no archive yet.
 * Returns ordered txs [{hex,txid,kind}] and the resulting inscription ids + new parent utxo.
 */
export function planOrder({ wallet, specs, parent, fundingUtxos, feeRate, dest }) {
  const txs = []; const inscriptions = [];
  let parentId = parent?.id || null, parentUtxo = parent?.utxo || null;
  let funds = [...fundingUtxos];
  const useChange = (c) => { funds = funds.filter((u) => !c.spent.some((s) => s.txid === u.txid && s.vout === u.vout)); if (c.change) funds.push({ txid: c.txid, vout: c.change.vout, value: c.change.value }); };

  let rest = specs;
  if (specs[0]?.genesis) {
    const g = wallet.commitFor(specs[0]);
    const value = revealCost({ wallet, commit: g, withParent: false, dest: wallet.keeper.address, feeRate });
    const c = buildCommit({ wallet, outputs: [{ script: g.output, value }], fundingUtxos: funds, feeRate });
    txs.push({ kind: "commit-genesis", hex: c.hex, txid: c.txid }); useChange(c);
    const r = buildReveal({ wallet, commit: g, commitUtxo: { txid: c.txid, vout: 0, value }, dest: wallet.keeper.address, feeRate });
    txs.push({ kind: "reveal-genesis", hex: r.hex, txid: r.txid });
    parentId = `${r.txid}i0`; parentUtxo = { txid: r.txid, vout: 0, value: POSTAGE };
    inscriptions.push({ id: parentId, kind: specs[0].kind, genesis: true, holder: wallet.keeper.address });
    rest = specs.slice(1);
  }
  const children = rest.filter((s) => !s.edition), editions = rest.filter((s) => s.edition);
  const idOf = []; // spec index (in `specs`) -> inscription id, for delegate references
  if (specs[0]?.genesis) idOf[0] = parentId;
  if (children.length) {
    if (!parentId) throw new Error("no archive root (genesis) for this token");
    const commits = children.map((s) => wallet.commitFor({ ...s, parent: parentId }));
    const values = commits.map((cm) => revealCost({ wallet, commit: cm, withParent: true, dest, feeRate }));
    const c = buildCommit({ wallet, outputs: commits.map((cm, i) => ({ script: cm.output, value: values[i] })), fundingUtxos: funds, feeRate });
    txs.push({ kind: "commit", hex: c.hex, txid: c.txid }); useChange(c);
    commits.forEach((cm, i) => {
      const r = buildReveal({ wallet, commit: cm, commitUtxo: { txid: c.txid, vout: i, value: values[i] }, parentUtxo, dest, feeRate });
      txs.push({ kind: "reveal", hex: r.hex, txid: r.txid });
      inscriptions.push({ id: `${r.txid}i0`, kind: children[i].kind, parent: parentId, holder: dest });
      idOf[specs.indexOf(children[i])] = `${r.txid}i0`;
      parentUtxo = { txid: r.txid, vout: 0, value: POSTAGE };
    });
  }
  if (editions.length) {
    // collectibles: tiny inscriptions that delegate their content to an artwork inscription. Independent
    // reveals (no parent chain), so any number can confirm in the same block.
    const resolved = editions.map((s) => ({ ...s, delegate: typeof s.delegate === "number" ? idOf[s.delegate] : s.delegate }));
    if (resolved.some((s) => !s.delegate)) throw new Error("collectible has no artwork to point at");
    const commits = resolved.map((s) => wallet.commitFor(s));
    const values = commits.map((cm) => revealCost({ wallet, commit: cm, withParent: false, dest, feeRate }));
    const c = buildCommit({ wallet, outputs: commits.map((cm, i) => ({ script: cm.output, value: values[i] })), fundingUtxos: funds, feeRate });
    txs.push({ kind: "commit-editions", hex: c.hex, txid: c.txid }); useChange(c);
    commits.forEach((cm, i) => {
      const r = buildReveal({ wallet, commit: cm, commitUtxo: { txid: c.txid, vout: i, value: values[i] }, dest, feeRate });
      txs.push({ kind: "reveal-edition", hex: r.hex, txid: r.txid });
      inscriptions.push({ id: `${r.txid}i0`, kind: "collectible", delegate: resolved[i].delegate, holder: dest, edition: resolved[i].metadata?.edition });
    });
  }
  const childReveals = children.length + (specs[0]?.genesis ? 1 : 0);
  return { txs, inscriptions, parent: { id: parentId, utxo: parentUtxo }, fundsLeft: funds, chained: childReveals };
}
