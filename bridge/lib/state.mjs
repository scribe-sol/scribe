// Crash-safe JSON state (write to temp file, then rename). BigInts stored as "123n".
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";

const rep = (_, v) => (typeof v === "bigint" ? v.toString() + "n" : v);
const rev = (_, v) => (typeof v === "string" && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v);

export class State {
  constructor(file) {
    this.file = file;
    this.data = existsSync(file) ? JSON.parse(readFileSync(file, "utf8"), rev) : {};
    const d = this.data;
    d.runes ||= {};        // mint -> { name, runeId:{block,tx}, decimals, premine, runeUtxos:[{txid,vout,value,amount}] }
    d.outDone ||= {};      // "<solSig>:<nonce>" -> { btcTxid } | { refund }
    d.inDone ||= {};       // "<txid>:<vout>" -> { solSig, recipient, amount }
    d.deposits ||= {};     // solanaWallet -> { index, address }
    d.sweeps ||= {};       // "<txid>:<vout>" -> sweepTxid
    d.lastSig ||= null;    // newest processed program signature
    d.etchings ||= {};     // mint -> { commitTxid, revealTxid }
  }
  save() {
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.data, rep, 2));
    renameSync(tmp, this.file);
  }
}
