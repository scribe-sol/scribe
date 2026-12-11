// End-to-end simulation of the relayer against in-memory Solana + Bitcoin.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as bitcoin from "bitcoinjs-lib";
import { Runestone } from "runelib";
import { Keypair, PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";

const dir = mkdtempSync(tmpdir() + "/sim-");
const kp = Keypair.generate(); writeFileSync(dir + "/kp.json", JSON.stringify([...kp.secretKey]));
Object.assign(process.env, { PROGRAM_ID: "42PibJRANiXDct1y2PYoCvJVRgfmiMsEaGt6T3UrB9RN", CUSTODY_SEED: "22".repeat(32), BRIDGE_KEYPAIR: dir + "/kp.json",
  STATE_FILE: dir + "/state.json", RELAYER_ONCE: "1", PORT: "0", CONFIRMATIONS: "2" });

const disc = (k, n) => createHash("sha256").update(`${k}:${n}`).digest().subarray(0, 8);
const mint = new PublicKey(Buffer.alloc(32, 9)), user = Keypair.generate().publicKey, other = Keypair.generate().publicKey;
const evt = (amount, addr, nonce, u = user) => { const a = Buffer.from(addr); const b = Buffer.alloc(8 + 32 + 32 + 8 + 4 + a.length + 8); let o = 0;
  disc("event", "BridgedOut").copy(b, o); o += 8; mint.toBuffer().copy(b, o); o += 32; u.toBuffer().copy(b, o); o += 32; b.writeBigUInt64LE(amount, o); o += 8; b.writeUInt32LE(a.length, o); o += 4; a.copy(b, o); o += a.length; b.writeBigUInt64LE(nonce, o);
  return "Program data: " + b.toString("base64"); };

const btcUser = bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 5), network: bitcoin.networks.testnet }).address;
const broadcasts = [], solSent = [], receipts = new Set();
let depositAddr;

globalThis.__scribeMock = ({ keys, esplora, ord, sol, state }) => {
  state.data.runes[mint.toBase58()] = { name: "QUILL•INK", letters: "QUILLINK", runeId: { block: 200100, tx: 7 }, decimals: 6, premine: 1_000_000n };
  state.data.custodyRunes = [{ txid: "aa".repeat(32), vout: 1, value: 546, balances: { [mint.toBase58()]: 1_000_000n } }];
  depositAddr = keys.deposit(other.toBase58()).address;
  state.data.deposits[other.toBase58()] = { index: 0, address: depositAddr };
  esplora.utxos = async (a) => a === keys.custody.address ? [{ txid: "aa".repeat(32), vout: 1, value: 546, status: { confirmed: true, block_height: 1 } }, { txid: "bb".repeat(32), vout: 0, value: 200000, status: { confirmed: true, block_height: 1 } }]
    : a === depositAddr ? [{ txid: "cc".repeat(32), vout: 1, value: 546, status: { confirmed: true, block_height: 98 } }] : [];
  esplora.tip = async () => 100; esplora.feeRate = async () => 2;
  esplora.broadcast = async (hex) => { broadcasts.push(hex); return bitcoin.Transaction.fromHex(hex).getId(); };
  ord.runes = async (o) => o === "cc".repeat(32) + ":1" ? new Map([["QUILLINK", 2500n]]) : new Map();
  sol.conn.getSignaturesForAddress = async (_, { until }) => until ? [] : [{ signature: "SIG2", err: null }, { signature: "SIG1", err: null }];
  sol.conn.getTransaction = async (s) => ({ meta: { logMessages: s === "SIG1" ? [evt(40_000n, btcUser, 1n)] : [evt(7n, "not-a-btc-address-xxxxxxxxxx", 2n)] } });
  sol.receiptExists = async (ref, vout) => receipts.has(Buffer.from(ref).toString("hex") + vout);
  sol.send = async (ixs) => { for (const ix of ixs) solSent.push(ix); return "SOLSIG" + solSent.length; };
  sol.bridgeState = async () => ({ locked: 40_000n, paused: false });
};

const { status } = await import("../relayer.mjs");
const v = (o) => o?._value;

// 1) Solana -> Bitcoin payout: 40,000 to btcUser
const pay = bitcoin.Transaction.fromHex(broadcasts[0]);
const rs = v(Runestone.decipher(broadcasts[0]));
assert.equal(rs.edicts.length, 1); assert.equal(BigInt(rs.edicts[0].amount), 40000n);
assert.equal(rs.edicts[0].id.block, 200100); assert.equal(rs.edicts[0].id.idx, 7);
assert.equal(bitcoin.address.fromOutputScript(pay.outs[1].script, bitcoin.networks.testnet), btcUser);
// 2) invalid address -> refunded on Solana via bridge_in to the user
const refundIx = solSent.find((ix) => ix.data.subarray(0, 8).equals(disc("global", "bridge_in")) && ix.keys[5].pubkey.equals(user));
assert.ok(refundIx, "refund issued"); assert.equal(refundIx.data.readBigUInt64LE(8), 7n);
// 3) Bitcoin -> Solana: deposit of 2,500 released to `other`, then swept to custody
const rel = solSent.find((ix) => ix.data.subarray(0, 8).equals(disc("global", "bridge_in")) && ix.keys[5].pubkey.equals(other));
assert.ok(rel, "release issued"); assert.equal(rel.data.readBigUInt64LE(8), 2500n);
assert.equal(Buffer.from(rel.data.subarray(16, 48)).toString("hex"), "cc".repeat(32)); assert.equal(rel.data.readUInt32LE(48), 1);
assert.equal(broadcasts.length, 2, "payout + sweep");
assert.equal(v(v(Runestone.decipher(broadcasts[1])).pointer), 1);
// 4) accounting: custody = 1,000,000 - 40,000 + 2,500 ; on Bitcoin = 37,500 ; locked 40,000 >= 37,500 → backed
const st = await status();
assert.equal(st.runes[0].custody, "962500"); assert.equal(st.runes[0].onBitcoin, "37500"); assert.equal(st.runes[0].backed, true);
console.log("relayer simulation: payout ✓ refund ✓ deposit release ✓ sweep ✓ backing ✓");
