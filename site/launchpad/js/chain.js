// On-chain glue for the SIGIL program (no Anchor client needed — hand-rolled borsh).
import {
  Buffer,
  Connection, PublicKey, Transaction, TransactionInstruction, SystemProgram,
  SYSVAR_RENT_PUBKEY, ComputeBudgetProgram, LAMPORTS_PER_SOL,
} from "./vendor/web3.js";
globalThis.Buffer = globalThis.Buffer || Buffer;
import { CONFIG } from "./config.js";

export { PublicKey, LAMPORTS_PER_SOL };

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const METADATA_PROGRAM = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

export const programId = () => new PublicKey(CONFIG.PROGRAM_ID);
let _conn;
export const conn = () => (_conn ||= new Connection(CONFIG.RPC[CONFIG.CLUSTER], "confirmed"));
let _stats;
export const statsConn = () => (_stats ||= new Connection(CONFIG.STATS_RPC, "confirmed"));

// ── encoding ──
const te = new TextEncoder();
async function sha256(s) { return new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(s))); }
const discCache = {};
export async function disc(kind, name) {
  const k = kind + ":" + name;
  return (discCache[k] ||= (await sha256(k)).slice(0, 8));
}
class W {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push(v & 255, (v >> 8) & 255); return this; }
  u64(v) { let x = BigInt.asUintN(64, BigInt(v)); for (let i = 0; i < 8; i++) { this.b.push(Number(x & 255n)); x >>= 8n; } return this; }
  i64(v) { return this.u64(BigInt.asUintN(64, BigInt(v))); }
  str(s) { const e = te.encode(s); this.u32(e.length); this.b.push(...e); return this; }
  u32(v) { this.b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); return this; }
  bytes() { return Uint8Array.from(this.b); }
}
class R {
  constructor(d, o = 0) { this.d = d; this.o = o; this.v = new DataView(d.buffer, d.byteOffset, d.byteLength); }
  u8() { return this.d[this.o++]; }
  u16() { const v = this.v.getUint16(this.o, true); this.o += 2; return v; }
  u32() { const v = this.v.getUint32(this.o, true); this.o += 4; return v; }
  u64() { const v = this.v.getBigUint64(this.o, true); this.o += 8; return v; }
  i64() { const v = this.v.getBigInt64(this.o, true); this.o += 8; return v; }
  pk() { const p = new PublicKey(this.d.slice(this.o, this.o + 32)); this.o += 32; return p; }
  str() { const n = this.u32(); const s = new TextDecoder().decode(this.d.slice(this.o, this.o + n)); this.o += n; return s; }
}
const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function b58(bytes) {
  let n = 0n; for (const x of bytes) n = n * 256n + BigInt(x);
  let s = ""; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of bytes) { if (x === 0) s = "1" + s; else break; }
  return s;
}
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

// ── PDAs ──
const pda = (seeds, prog = programId()) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === "string" ? te.encode(s) : s instanceof PublicKey ? s.toBytes() : s)), prog)[0];
export const configPda = () => pda(["config"]);
export const mintPda = (name) => pda(["mint", name]);
export const sigilPda = (mint) => pda(["sigil", mint]);
export const walletMintsPda = (sigil, wallet) => pda(["minted", sigil, wallet]);
export const bridgePda = (mint) => pda(["bridge", mint]);
export const metadataPda = (mint) => pda(["metadata", METADATA_PROGRAM, mint], METADATA_PROGRAM);
export const ata = (mint, owner) => pda([owner, TOKEN_PROGRAM, mint], ATA_PROGRAM);

// ── decoding ──
export async function decodeConfig(data) {
  const r = new R(data, 8);
  return { admin: r.pk(), treasury: r.pk(), feeBps: r.u16(), sigilCount: r.u64(), uriBase: r.str() };
}
export function decodeSigil(data, address) {
  const r = new R(data, 8);
  const s = {
    address, etcher: r.pk(), mint: r.pk(), name: r.str(), symbol: r.str(), decimals: r.u8(),
    cap: r.u64(), amountPerMint: r.u64(), priceLamports: r.u64(), maxPerWallet: r.u16(),
    premine: r.u64(), startTs: Number(r.i64()), endTs: Number(r.i64()), minted: r.u64(),
    sealed: r.u8() === 1, index: Number(r.u64()),
  };
  const now = Date.now() / 1000;
  s.status = s.sealed || s.minted >= s.cap ? "sealed" : s.endTs && now > s.endTs ? "closed" : now < s.startTs ? "upcoming" : "minting";
  s.progress = Number(s.minted) / Number(s.cap);
  return s;
}

export async function fetchConfig() {
  const ai = await conn().getAccountInfo(configPda());
  return ai ? decodeConfig(ai.data) : null;
}
export async function fetchSigils(filters = []) {
  const d = await disc("account", "Sigil");
  const res = await conn().getProgramAccounts(programId(), {
    filters: [{ memcmp: { offset: 0, bytes: b58(d) } }, ...filters],
  });
  return res.map(({ pubkey, account }) => decodeSigil(account.data, pubkey)).sort((a, b) => b.index - a.index);
}
export const fetchSigilsByEtcher = (wallet) => fetchSigils([{ memcmp: { offset: 8, bytes: wallet.toBase58() } }]);
export async function fetchSigilByName(name) {
  const ai = await conn().getAccountInfo(sigilPda(mintPda(name)));
  return ai ? decodeSigil(ai.data, sigilPda(mintPda(name))) : null;
}
export async function fetchMyMints(wallet) {
  const d = await disc("account", "WalletMints");
  const res = await conn().getProgramAccounts(programId(), {
    filters: [{ memcmp: { offset: 0, bytes: b58(d) } }, { memcmp: { offset: 40, bytes: wallet.toBase58() } }],
  });
  return res.map(({ account }) => { const r = new R(account.data, 8); return { sigil: r.pk(), wallet: r.pk(), count: r.u16() }; });
}
export async function walletMintCount(sigil, wallet) {
  const ai = await conn().getAccountInfo(walletMintsPda(sigil, wallet));
  if (!ai) return 0;
  return new R(ai.data, 72).u16();
}

// ── instructions ──
const acc = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });

export async function etchIx(etcher, t) {
  const mint = mintPda(t.name), sigil = sigilPda(mint);
  const data = cat(await disc("global", "etch"), new W()
    .str(t.name).str(t.symbol).u8(t.decimals).u64(t.cap).u64(t.amountPerMint).u64(t.priceLamports)
    .u16(t.maxPerWallet).u64(t.premine).i64(t.durationSecs).bytes());
  return new TransactionInstruction({
    programId: programId(), data: Buffer.from(data),
    keys: [
      acc(etcher, true, true), acc(configPda(), true), acc(mint, true), acc(sigil, true),
      acc(ata(mint, etcher), true), acc(metadataPda(mint), true), acc(METADATA_PROGRAM),
      acc(TOKEN_PROGRAM), acc(ATA_PROGRAM), acc(SystemProgram.programId), acc(SYSVAR_RENT_PUBKEY),
    ],
  });
}
export async function mintIx(minter, s, treasury) {
  const data = await disc("global", "mint_sigil");
  return new TransactionInstruction({
    programId: programId(), data: Buffer.from(data),
    keys: [
      acc(minter, true, true), acc(configPda()), acc(treasury, true), acc(s.address, true),
      acc(s.etcher, true), acc(s.mint, true), acc(walletMintsPda(s.address, minter), true),
      acc(ata(s.mint, minter), true), acc(TOKEN_PROGRAM), acc(ATA_PROGRAM), acc(SystemProgram.programId),
    ],
  });
}
export async function bridgeOutIx(user, mint, amount, btcAddress) {
  const b = bridgePda(mint);
  const data = cat(await disc("global", "bridge_out"), new W().u64(amount).str(btcAddress).bytes());
  return new TransactionInstruction({
    programId: programId(), data: Buffer.from(data),
    keys: [acc(user, false, true), acc(mint), acc(b, true), acc(ata(mint, b), true), acc(ata(mint, user), true), acc(TOKEN_PROGRAM)],
  });
}
export function decodeBridge(data, address) {
  const r = new R(data, 8);
  return { address, mint: r.pk(), runeBlock: Number(r.u64()), runeTx: r.u32(), locked: r.u64(), outNonce: r.u64(), inCount: r.u64(), paused: r.u8() === 1 };
}
export async function fetchBridges() {
  const d = await disc("account", "Bridge");
  const res = await conn().getProgramAccounts(programId(), { filters: [{ memcmp: { offset: 0, bytes: b58(d) } }] });
  return res.map(({ pubkey, account }) => decodeBridge(account.data, pubkey));
}
export async function tokenBalance(mint, owner) {
  try { const r = await conn().getTokenAccountBalance(ata(mint, owner)); return BigInt(r.value.amount); } catch { return 0n; }
}

export async function sealIx(caller, s) {
  return new TransactionInstruction({
    programId: programId(), data: Buffer.from(await disc("global", "seal")),
    keys: [acc(caller, false, true), acc(s.address, true), acc(s.mint, true), acc(TOKEN_PROGRAM)],
  });
}

// ── wallet ──
export function getProvider() {
  const w = globalThis;
  return w.phantom?.solana || w.backpack?.solana || w.solflare || w.solana || null;
}
export async function connectWallet(silent = false) {
  const p = getProvider();
  if (!p) throw new Error("No Solana wallet found. Install Phantom, Solflare or Backpack.");
  const r = await p.connect(silent ? { onlyIfTrusted: true } : undefined);
  return new PublicKey((r?.publicKey || p.publicKey).toString());
}
export async function disconnectWallet() { try { await getProvider()?.disconnect(); } catch {} }

export async function send(payer, ixs, cu = 0) {
  const c = conn();
  const tx = new Transaction();
  if (cu) tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }));
  tx.add(...ixs);
  tx.feePayer = payer;
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  const p = getProvider();
  let sig;
  if (p.signAndSendTransaction) {
    const r = await p.signAndSendTransaction(tx);
    sig = r.signature || r;
  } else {
    const signed = await p.signTransaction(tx);
    sig = await c.sendRawTransaction(signed.serialize());
  }
  const conf = await c.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (conf.value.err) throw new Error("Transaction failed: " + JSON.stringify(conf.value.err));
  return sig;
}

export const explorer = (kind, id) =>
  `https://solscan.io/${kind}/${id}${CONFIG.CLUSTER === "devnet" ? "?cluster=devnet" : ""}`;

// Friendly program errors (Anchor custom error codes start at 6000)
const ERRS = ["Name must be A-Z, 0-9 with single • spacers", "Bad symbol", "Bad decimals", "Cap and amount must be > 0", "Overflow", "This scroll is sealed", "Mint cap reached", "Mint window closed", "You've hit the per-wallet mint limit", "Scroll is still open", "Fee too high", "URI too long", "Scroll must be sealed before it can graduate", "Only the bridge authority can do this", "The bridge is paused", "That Bitcoin address isn't valid"];
export function niceError(e) {
  const m = String(e?.message || e);
  const hex = m.match(/custom program error: 0x([0-9a-f]+)/i);
  if (hex) { const c = parseInt(hex[1], 16) - 6000; if (ERRS[c]) return ERRS[c]; }
  if (/already in use/.test(m)) return "That name is already etched.";
  if (/User rejected|rejected the request/i.test(m)) return "Cancelled in wallet.";
  if (/insufficient|0x1\b/.test(m)) return "Not enough SOL.";
  return m.slice(0, 180);
}
