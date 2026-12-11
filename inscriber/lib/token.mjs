// Server-side Solana token lookup + creator-signature verification.
import { Connection, PublicKey } from "@solana/web3.js";
import { createPublicKey, verify } from "node:crypto";

const META = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const PROGRAM_AUTHORITIES = new Set(["TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM"]); // pump.fun metadata authority

function readStr(d, o) { const n = d.readUInt32LE(o); return [d.subarray(o + 4, o + 4 + n).toString("utf8").replace(/\0+$/, "").trim(), o + 4 + n]; }
export function decodeMetadata(d) {
  let o = 1;
  const updateAuthority = new PublicKey(d.subarray(o, o + 32)).toBase58(); o += 64;
  let name, symbol, uri;
  [name, o] = readStr(d, o); [symbol, o] = readStr(d, o); [uri, o] = readStr(d, o);
  o += 2;
  const creators = [];
  if (d[o] === 1) { o += 1; const n = d.readUInt32LE(o); o += 4; for (let i = 0; i < n; i++) { creators.push({ address: new PublicKey(d.subarray(o, o + 32)).toBase58(), verified: d[o + 32] === 1 }); o += 34; } }
  return { updateAuthority, name, symbol, uri, creators };
}

export class Tokens {
  constructor(rpc) { this.conn = new Connection(rpc, "confirmed"); this.cache = new Map(); }
  async deployer(mint) {
    let before, oldest;
    for (let i = 0; i < 4; i++) {
      const page = await this.conn.getSignaturesForAddress(mint, { before, limit: 1000 });
      if (!page.length) break;
      oldest = page[page.length - 1].signature; before = oldest;
      if (page.length < 1000) break;
      if (i === 3) return null;
    }
    if (!oldest) return null;
    const tx = await this.conn.getTransaction(oldest, { maxSupportedTransactionVersion: 0 });
    const keys = tx?.transaction?.message?.staticAccountKeys || tx?.transaction?.message?.accountKeys;
    return keys?.[0]?.toBase58?.() || null;
  }
  async lookup(mintStr) {
    if (this.cache.has(mintStr)) return this.cache.get(mintStr);
    const mint = new PublicKey(mintStr);
    const info = await this.conn.getParsedAccountInfo(mint);
    const p = info.value?.data?.parsed;
    if (!p || p.type !== "mint") throw new Error("not a token mint");
    const t = { mint: mint.toBase58(), decimals: p.info.decimals, supply: p.info.supply, mintAuthority: p.info.mintAuthority, freezeAuthority: p.info.freezeAuthority, program: info.value.owner.toBase58() };
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), META.toBuffer(), mint.toBuffer()], META);
    const mi = await this.conn.getAccountInfo(pda);
    if (mi) Object.assign(t, decodeMetadata(mi.data));
    if (t.uri) try { const j = await (await fetch(t.uri, { signal: AbortSignal.timeout(6000) })).json(); t.image = j.image; t.description = j.description; t.links = { website: j.website || j.extensions?.website, twitter: j.twitter || j.extensions?.twitter }; } catch {}
    t.deployer = await this.deployer(mint).catch(() => null);
    this.cache.set(mintStr, t);
    return t;
  }
}

export function creatorCandidates(t) {
  const c = [];
  if (t.updateAuthority && !PROGRAM_AUTHORITIES.has(t.updateAuthority)) c.push(["Update authority", t.updateAuthority]);
  for (const cr of t.creators || []) if (cr.verified) c.push(["Verified creator", cr.address]);
  if (t.mintAuthority) c.push(["Mint authority", t.mintAuthority]);
  if (t.deployer) c.push(["Deployer", t.deployer]);
  return c;
}

/** Ed25519 check of a Solana wallet signature over `message`. */
export function verifySolanaSig(pubkeyB58, message, signatureB64) {
  try {
    const x = Buffer.from(new PublicKey(pubkeyB58).toBytes()).toString("base64url");
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
    return verify(null, Buffer.from(message, "utf8"), key, Buffer.from(signatureB64, "base64"));
  } catch { return false; }
}

/** Returns { verified, signer, role } or throws if a signature is present but invalid. */
export function checkVerification(token, v) {
  if (!v) return { verified: false };
  if (!v.message?.includes(token.mint)) throw new Error("signed message must name this token's mint");
  const ts = Date.parse((v.message.match(/Timestamp: (.+)$/m) || [])[1]);
  if (!ts || Math.abs(Date.now() - ts) > 24 * 3600e3) throw new Error("signature is too old — sign again");
  if (!verifySolanaSig(v.signer, v.message, v.signature)) throw new Error("creator signature is invalid");
  const role = creatorCandidates(token).find(([, a]) => a === v.signer)?.[0];
  if (!role) throw new Error("the signing wallet isn't one of this token's creator wallets");
  return { verified: true, signer: v.signer, role, message: v.message, signature: v.signature };
}
