// Solana side of the bridge: instruction encoders + event decoding for the SCRIBE program.
import { Connection, PublicKey, Transaction, TransactionInstruction, SystemProgram, Keypair, ComputeBudgetProgram, sendAndConfirmTransaction } from "@solana/web3.js";
import { createHash } from "node:crypto";

export const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const sha = (s) => createHash("sha256").update(s).digest();
export const disc = (kind, name) => sha(`${kind}:${name}`).subarray(0, 8);

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s) => { const e = Buffer.from(s); return Buffer.concat([u32(e.length), e]); };

export class Sol {
  constructor({ rpc, programId, authority }) {
    this.conn = new Connection(rpc, "confirmed");
    this.pid = new PublicKey(programId);
    this.auth = authority; // Keypair (bridge authority)
  }
  pda(...seeds) { return PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : s instanceof PublicKey ? s.toBuffer() : s)), this.pid)[0]; }
  config() { return this.pda("config"); }
  mintPda(name) { return this.pda("mint", name); }
  sigil(mint) { return this.pda("sigil", mint); }
  bridge(mint) { return this.pda("bridge", mint); }
  ata(mint, owner) { return PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()], ATA)[0]; }
  receipt(ref, vout) { return this.pda("receipt", ref, u32(vout)); }

  ix(name, data, keys) {
    return new TransactionInstruction({ programId: this.pid, data: Buffer.concat([disc("global", name), ...data]), keys: keys.map(([pubkey, w, s]) => ({ pubkey, isWritable: !!w, isSigner: !!s })) });
  }
  async send(ixs) {
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200000 }), ...ixs);
    return sendAndConfirmTransaction(this.conn, tx, [this.auth], { commitment: "confirmed" });
  }

  graduateIx(mint, runeBlock, runeTx) {
    const b = this.bridge(mint);
    return this.ix("graduate", [u64(runeBlock), u32(runeTx)], [
      [this.auth.publicKey, 1, 1], [this.config()], [this.sigil(mint)], [mint], [b, 1], [this.ata(mint, b), 1],
      [TOKEN], [ATA], [SystemProgram.programId]]);
  }
  bridgeInIx(mint, recipient, amount, btcRef, vout) {
    const b = this.bridge(mint);
    return this.ix("bridge_in", [u64(amount), Buffer.from(btcRef), u32(vout)], [
      [this.auth.publicKey, 1, 1], [this.config()], [mint], [b, 1], [this.ata(mint, b), 1],
      [recipient], [this.ata(mint, recipient), 1], [this.receipt(btcRef, vout), 1], [TOKEN], [ATA], [SystemProgram.programId]]);
  }
  pauseIx(mint, paused) {
    return this.ix("set_bridge_paused", [Buffer.from([paused ? 1 : 0])], [[this.auth.publicKey, 0, 1], [this.config()], [this.bridge(mint), 1]]);
  }
  async receiptExists(btcRef, vout) { return !!(await this.conn.getAccountInfo(this.receipt(btcRef, vout))); }

  async bridgeState(mint) {
    const ai = await this.conn.getAccountInfo(this.bridge(mint));
    if (!ai) return null;
    const d = ai.data; let o = 8;
    const m = new PublicKey(d.subarray(o, (o += 32)));
    const runeBlock = d.readBigUInt64LE(o); o += 8;
    const runeTx = d.readUInt32LE(o); o += 4;
    const locked = d.readBigUInt64LE(o); o += 8;
    const outNonce = d.readBigUInt64LE(o); o += 8;
    const inCount = d.readBigUInt64LE(o); o += 8;
    return { mint: m, runeBlock: Number(runeBlock), runeTx, locked, outNonce, inCount, paused: d[o] === 1 };
  }

  /** Anchor events from a transaction's logs ("Program data: <base64>"). */
  static events(logs = []) {
    const out = [];
    const D = { BridgedOut: disc("event", "BridgedOut"), Graduated: disc("event", "Graduated"), BridgedIn: disc("event", "BridgedIn") };
    for (const l of logs) {
      const m = l.match(/^Program data: (.+)$/);
      if (!m) continue;
      const b = Buffer.from(m[1], "base64");
      const d = b.subarray(0, 8);
      if (d.equals(D.BridgedOut)) {
        let o = 8;
        const mint = new PublicKey(b.subarray(o, (o += 32))), user = new PublicKey(b.subarray(o, (o += 32)));
        const amount = b.readBigUInt64LE(o); o += 8;
        const len = b.readUInt32LE(o); o += 4;
        const btcAddress = b.subarray(o, (o += len)).toString();
        const nonce = b.readBigUInt64LE(o);
        out.push({ type: "BridgedOut", mint, user, amount, btcAddress, nonce });
      }
    }
    return out;
  }
}

export { PublicKey, Keypair };
export const encodeForTest = { u16, u32, u64, str };
