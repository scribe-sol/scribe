// Admin tool for the SIGIL program.
//   node scripts/admin.mjs init  --fee 100 --treasury <PUBKEY>
//   node scripts/admin.mjs set   --fee 100 --treasury <PUBKEY> --uri https://www.sigilonsol.fun/m/
//   node scripts/admin.mjs show
// Env: RPC (default devnet), KEYPAIR (default ~/.config/solana/id.json), PROGRAM_ID
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, sendAndConfirmTransaction } from "@solana/web3.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const args = Object.fromEntries(process.argv.slice(3).reduce((a, v, i, arr) => (v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const RPC = process.env.RPC || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey(process.env.PROGRAM_ID || "42PibJRANiXDct1y2PYoCvJVRgfmiMsEaGt6T3UrB9RN");
const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.KEYPAIR || `${homedir()}/.config/solana/id.json`, "utf8"))));
const conn = new Connection(RPC, "confirmed");
const disc = (n) => createHash("sha256").update("global:" + n).digest().subarray(0, 8);
const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM_ID);
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const str = (s) => { const e = Buffer.from(s); const l = Buffer.alloc(4); l.writeUInt32LE(e.length); return Buffer.concat([l, e]); };

async function show() {
  const ai = await conn.getAccountInfo(config);
  if (!ai) return console.log("config not initialized at", config.toBase58());
  const d = ai.data; let o = 8;
  const admin = new PublicKey(d.subarray(o, (o += 32))), treasury = new PublicKey(d.subarray(o, (o += 32)));
  const fee = d.readUInt16LE(o); o += 2; const count = d.readBigUInt64LE(o); o += 8;
  const ul = d.readUInt32LE(o); o += 4; const uri = d.subarray(o, o + ul).toString();
  console.log({ config: config.toBase58(), admin: admin.toBase58(), treasury: treasury.toBase58(), feeBps: fee, sigils: Number(count), uriBase: uri });
}
async function run(ix) { const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [kp]); console.log("tx", sig); await show(); }

const cmd = process.argv[2];
const treasury = new PublicKey(args.treasury || kp.publicKey);
const fee = Number(args.fee ?? 100);
if (cmd === "init") {
  await run(new TransactionInstruction({ programId: PROGRAM_ID, data: Buffer.concat([disc("initialize"), u16(fee)]), keys: [
    { pubkey: kp.publicKey, isSigner: true, isWritable: true }, { pubkey: config, isSigner: false, isWritable: true },
    { pubkey: treasury, isSigner: false, isWritable: false }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }] }));
  if (args.uri) console.log("now run: set --uri", args.uri);
} else if (cmd === "set") {
  const newAdmin = new PublicKey(args.admin || kp.publicKey);
  await run(new TransactionInstruction({ programId: PROGRAM_ID, data: Buffer.concat([disc("update_config"), u16(fee), newAdmin.toBuffer(), str(args.uri || "")]), keys: [
    { pubkey: kp.publicKey, isSigner: true, isWritable: false }, { pubkey: config, isSigner: false, isWritable: true },
    { pubkey: treasury, isSigner: false, isWritable: false }] }));
} else await show();
