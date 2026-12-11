// SCRIBE inscription service core — storage-agnostic (local file or Netlify Blobs).
import { randomBytes, createHash } from "node:crypto";
import { Connection, PublicKey, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import * as bitcoin from "bitcoinjs-lib";
import { Wallet, planOrder, revealCost, POSTAGE } from "./tx.mjs";
import { Tokens, checkVerification } from "./token.mjs";

export function config(E = process.env) {
  return {
    network: E.BTC_NETWORK || "signet",
    esplora: (E.ESPLORA_URL || (E.BTC_NETWORK === "mainnet" ? "https://mempool.space/api" : "https://mempool.space/signet/api")).replace(/\/$/, ""),
    priceApi: "https://mempool.space/api/v1/prices",
    tokenRpc: E.TOKEN_RPC || "https://api.mainnet-beta.solana.com",
    payRpc: E.PAY_RPC || "https://api.devnet.solana.com",
    treasury: E.TREASURY || "",
    seed: E.SERVICE_SEED || "",
    serviceFeeSol: Number(E.SERVICE_FEE_SOL || 0.02),
    fxBuffer: Number(E.FX_BUFFER || 0.05),
    maxBytes: Number(E.MAX_ORDER_BYTES || 400_000),
    maxItems: Number(E.MAX_ITEMS || 10),
    orderTtlMs: 15 * 60e3,
  };
}

export function defaultDeps(CFG) {
  return {
    wallet: CFG.seed ? new Wallet(CFG.seed, CFG.network) : null,
    tokens: new Tokens(CFG.tokenRpc),
    pay: new Connection(CFG.payRpc, "confirmed"),
    async esplora(path, opts) { const r = await fetch(CFG.esplora + path, opts); const t = await r.text(); if (!r.ok) throw new Error(`esplora ${path}: ${t}`); try { return JSON.parse(t); } catch { return t; } },
    async feeRates() { return this.esplora("/v1/fees/recommended"); },
    async prices() {
      const btc = (await (await fetch(CFG.priceApi)).json()).USD;
      const sol = (await (await fetch("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd")).json()).solana.usd;
      return { btcUsd: btc, solUsd: sol };
    },
    async utxos(addr) { return this.esplora(`/address/${addr}/utxo`); },
    async broadcast(hex) { try { return await this.esplora("/tx", { method: "POST", body: hex }); } catch (e) { if (/already|known|exists/i.test(e.message)) return null; throw e; } },
  };
}
const log = (...a) => console.log(new Date().toISOString(), ...a);

export function makeService({ CFG = config(), deps = defaultDeps(CFG), store }) {
// ── content ──
const MAGIC = [[/^\x89PNG/, "image/png"], [/^\xff\xd8\xff/, "image/jpeg"], [/^GIF8/, "image/gif"], [/^RIFF....WEBP/s, "image/webp"], [/^\s*<svg|^<\?xml/i, "image/svg+xml"], [/^%PDF-/, "application/pdf"]];
function sniff(buf) { const head = buf.subarray(0, 16).toString("latin1"); return MAGIC.find(([re]) => re.test(head))?.[1] || null; }
const docType = (name = "") => (/\.md$/i.test(name) ? "text/markdown;charset=utf-8" : /\.html?$/i.test(name) ? "text/html;charset=utf-8" : /\.txt$/i.test(name) ? "text/plain;charset=utf-8" : null);

function metadataDoc(t) {
  return { p: "scribe", v: 1, type: "token-metadata", chain: "solana", mint: t.mint, name: t.name || null, symbol: t.symbol || null, decimals: t.decimals, supply: String(t.supply),
    mint_authority: t.mintAuthority || null, freeze_authority: t.freezeAuthority || null, update_authority: t.updateAuthority || null, deployer: t.deployer || null,
    uri: t.uri || null, image: t.image || null, links: t.links || {} };
}

/** Turn a validated request into inscription specs. Genesis is created automatically for new archives. */
function buildSpecs(req, token, verification, hasArchive) {
  const base = { p: "scribe", v: 1, mint: token.mint, symbol: token.symbol || null, verified: verification.verified };
  const specs = [];
  if (!hasArchive) {
    const doc = { ...metadataDoc(token), type: "genesis", verification: verification.verified ? { signer: verification.signer, role: verification.role, message: verification.message, signature: verification.signature, scheme: "solana-ed25519" } : null };
    specs.push({ genesis: true, kind: "genesis", title: "Genesis", contentType: "application/json", body: Buffer.from(JSON.stringify(doc)), metadata: { ...base, type: "genesis" } });
  }
  for (const it of req.items) {
    const meta = { ...base, type: it.kind };
    if (it.kind === "metadata") {
      if (!hasArchive) continue; // genesis already carries the metadata
      specs.push({ kind: "metadata", title: "Token metadata", contentType: "application/json", body: Buffer.from(JSON.stringify(metadataDoc(token))), metadata: meta });
    } else if (it.kind === "manifesto") {
      if (!it.text?.trim()) throw new Error("manifesto is empty");
      specs.push({ kind: "manifesto", title: "Manifesto", contentType: "text/markdown;charset=utf-8", body: Buffer.from(it.text), metadata: meta });
    } else if (it.kind === "milestone") {
      if (!it.title?.trim()) throw new Error("milestone needs a title");
      specs.push({ kind: "milestone", title: it.title.slice(0, 120), contentType: "text/markdown;charset=utf-8", body: Buffer.from(`# ${it.title}\n\n${it.text || ""}`), metadata: { ...meta, title: it.title.slice(0, 120) } });
    } else if (it.kind === "artwork") {
      const buf = Buffer.from(it.data || "", "base64");
      const ct = sniff(buf);
      if (!ct?.startsWith("image/")) throw new Error("artwork must be PNG, JPEG, GIF, WebP or SVG");
      specs.push({ kind: "artwork", title: it.name || "Artwork", contentType: ct, body: buf, metadata: { ...meta, sha256: createHash("sha256").update(buf).digest("hex") } });
    } else if (it.kind === "whitepaper") {
      if (it.mode === "fingerprint") {
        if (!/^[0-9a-f]{64}$/.test(it.sha256 || "")) throw new Error("fingerprint needs the file's sha256");
        const doc = { p: "scribe", type: "whitepaper-fingerprint", algorithm: "sha256", sha256: it.sha256, file: it.name || null, size: it.size || null, summary: (it.text || "").slice(0, 4000) };
        specs.push({ kind: "whitepaper", title: "Whitepaper (fingerprint)", contentType: "application/json", body: Buffer.from(JSON.stringify(doc)), metadata: meta });
      } else {
        const buf = Buffer.from(it.data || "", "base64");
        const ct = sniff(buf) === "application/pdf" ? "application/pdf" : docType(it.name);
        if (!ct) throw new Error("whitepaper must be PDF, Markdown, HTML or text");
        specs.push({ kind: "whitepaper", title: "Whitepaper", contentType: ct, body: buf, metadata: { ...meta, sha256: createHash("sha256").update(buf).digest("hex"), file: it.name || null } });
      }
    } else if (it.kind === "collectible") {
      const qty = Math.floor(Number(it.quantity));
      if (!(qty >= 1 && qty <= 100)) throw new Error("collectibles: 1–100 editions");
      let delegate;
      if (it.source === "order") {
        delegate = specs.findIndex((x) => x.kind === "artwork");
        if (delegate < 0) throw new Error("add an artwork to this order for the collectibles to show");
      } else if (/^[0-9a-f]{64}i\d+$/.test(it.source || "")) delegate = it.source;
      else throw new Error("collectibles need an artwork");
      for (let n = 1; n <= qty; n++) specs.push({ edition: true, kind: "collectible", title: `Collectible #${n}/${qty}`, delegate, body: Buffer.alloc(0), metadata: { ...meta, edition: n, of: qty, name: (it.title || `${token.symbol || "Archive"} collectible`).slice(0, 80) } });
    } else throw new Error("unknown item kind " + it.kind);
  }
  if (!specs.length) throw new Error("nothing to inscribe");
  return specs;
}

/** Exact sats for an order at feeRate (commit estimate + every reveal measured). */
function quoteSats(specs, feeRate, dest) {
  const w = deps.wallet;
  let sats = 0;
  const hasGenesis = specs[0]?.genesis;
  const dummyParent = "00".repeat(32) + "i0";
  specs.forEach((s, i) => {
    const g = hasGenesis && i === 0;
    const cm = w.commitFor(g ? s : s.edition ? { ...s, delegate: dummyParent } : { ...s, parent: dummyParent });
    sats += revealCost({ wallet: w, commit: cm, withParent: !g && !s.edition, dest: g ? w.keeper.address : dest, feeRate });
  });
  const commits = (hasGenesis ? 1 : 0) + (specs.some((s) => !s.genesis && !s.edition) ? 1 : 0) + (specs.some((s) => s.edition) ? 1 : 0);
  sats += commits * Math.ceil((10.5 + 57.5 * 2 + 43 * (specs.length + 1)) * feeRate);
  return sats;
}

// ── API ──
async function createOrder(req) {
  const S = await store.getState(); S.orders ||= {}; S.archives ||= {};
  if (!deps.wallet || !CFG.treasury) throw new Error("service not configured");
  if (!Array.isArray(req.items) || !req.items.length || req.items.length > CFG.maxItems) throw new Error(`1–${CFG.maxItems} items per order`);
  let dest;
  try { dest = bitcoin.address.toOutputScript(req.btcAddress, deps.wallet.network); } catch { throw new Error("invalid Bitcoin address for " + CFG.network); }
  if (!(dest.length === 34 && dest[0] === 0x51)) throw new Error("use a Taproot (bc1p / tb1p) address so your Ordinals wallet sees the inscriptions");
  const token = await deps.tokens.lookup(req.mint);
  const verification = checkVerification(token, req.verification);
  const archive = S.archives[token.mint];
  const specs = buildSpecs(req, token, verification, !!archive);
  const bytes = specs.reduce((a, s) => a + s.body.length, 0);
  if (bytes > CFG.maxBytes) throw new Error(`order is ${Math.round(bytes / 1024)} KB — max ${Math.round(CFG.maxBytes / 1024)} KB. Use fingerprint mode for large files.`);
  const rates = await deps.feeRates();
  const feeRate = Math.max(1, rates[req.speed] || rates.halfHourFee);
  const sats = quoteSats(specs, feeRate, req.btcAddress);
  const { btcUsd, solUsd } = await deps.prices();
  const btcInSol = (sats / 1e8) * btcUsd / solUsd * (1 + CFG.fxBuffer);
  const amountSol = btcInSol + specs.reduce((a, s) => a + (s.edition ? CFG.serviceFeeSol / 10 : CFG.serviceFeeSol), 0);
  const id = randomBytes(8).toString("hex");
  const reference = Keypair.generate().publicKey.toBase58();
  const order = {
    id, status: "awaiting_payment", createdAt: Date.now(), expiresAt: Date.now() + CFG.orderTtlMs,
    mint: token.mint, name: token.name, symbol: token.symbol, image: token.image || null, btcAddress: req.btcAddress, speed: req.speed || "halfHourFee",
    feeRate, sats, amountLamports: Math.ceil(amountSol * LAMPORTS_PER_SOL), reference, treasury: CFG.treasury, verification,
    items: specs.map((s) => ({ kind: s.kind, title: s.title, contentType: s.contentType, bytes: s.body.length, genesis: !!s.genesis })),
    payload: req.items, // kept to rebuild specs after payment
  };
  await store.putInbox(order); // only the worker writes the main state
  log("order", id, token.symbol, specs.length, "inscriptions", sats, "sats", amountSol.toFixed(4), "SOL");
  return publicOrder(order);
}
const publicOrder = (o) => ({ id: o.id, status: o.status, mint: o.mint, symbol: o.symbol, btcAddress: o.btcAddress, feeRate: o.feeRate, sats: o.sats,
  amountLamports: o.amountLamports, amountSol: o.amountLamports / LAMPORTS_PER_SOL, treasury: o.treasury, reference: o.reference, expiresAt: o.expiresAt,
  verified: o.verification?.verified || false, items: o.items, inscriptions: o.inscriptions || [], error: o.error || null, note: o.note || null, lastError: o.lastError || null, paidSig: o.paidSig || null });

// ── worker: payments ──
async function checkPayment(o, S) {
  if (Date.now() > o.expiresAt + 10 * 60e3) { o.status = "expired"; return; }
  const used = (sig) => Object.values(S.orders).some((x) => x.paidSig === sig); // one payment, one order
  const received = async (sig) => {
    const tx = await deps.pay.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!tx || tx.meta?.err) return null;
    const keys = (tx.transaction.message.staticAccountKeys || tx.transaction.message.accountKeys).map((k) => k.toBase58());
    const ti = keys.indexOf(o.treasury);
    if (ti < 0) return null;
    return { amount: tx.meta.postBalances[ti] - tx.meta.preBalances[ti], hasRef: keys.includes(o.reference) };
  };
  const pay = (sig, how) => { o.status = "paid"; o.paidSig = sig; o.paidAt = Date.now(); delete o.lastError; log("paid", o.id, how, sig); };
  // 1) Solana Pay: the payment carries the order's reference key
  for (const s of await deps.pay.getSignaturesForAddress(new PublicKey(o.reference), { limit: 10 })) {
    if (s.err || used(s.signature)) continue;
    const r = await received(s.signature);
    if (r && r.hasRef && r.amount >= o.amountLamports) return pay(s.signature, "reference");
  }
  // 2) some wallets drop the reference: accept a transfer of the exact quoted amount (unique to the lamport),
  //    made to the treasury after this order was created
  for (const s of await deps.pay.getSignaturesForAddress(new PublicKey(o.treasury), { limit: 25 })) {
    if (s.err || used(s.signature)) continue;
    if (s.blockTime && s.blockTime * 1000 < o.createdAt - 60e3) break; // newest first: older ones can't pay this order
    const r = await received(s.signature);
    if (r && r.amount === o.amountLamports) return pay(s.signature, "exact amount");
  }
}

// ── worker: inscribing ──
async function inscribe(o, S, save) {
  const w = deps.wallet;
  if (!o.plan) {
    const token = await deps.tokens.lookup(o.mint);
    const archive = S.archives[o.mint];
    // one order per archive at a time: children must chain from the latest parent
    if (Object.values(S.orders).some((x) => x !== o && x.mint === o.mint && x.status === "inscribing")) return;
    const specs = buildSpecs({ items: o.payload }, token, o.verification, !!archive);
    // Bitcoin relays at most 25 unconfirmed transactions in a chain. Children chain through the archive root,
    // so a busy archive waits for a confirmation instead of failing.
    const adds = specs.filter((x) => !x.edition && !x.genesis).length;
    if (archive && (archive.chainDepth || 0) + adds > 20) {
      const st = await deps.esplora(`/tx/${archive.root.utxo.txid}/status`).catch(() => ({}));
      if (!st.confirmed) { o.note = "waiting for the previous Bitcoin block to confirm"; return; }
      archive.chainDepth = 0;
    }
    const rates = await deps.feeRates();
    const feeRate = Math.max(o.feeRate, Math.min(rates[o.speed] || o.feeRate, o.feeRate * 1.5)); // we absorb moderate fee spikes
    // spend only confirmed coins or change from our own transactions: a deposit that gets replaced
    // (RBF) would otherwise take every inscription built on it down with it
    const mine = new Set(S.sent || []);
    const funding = (await deps.utxos(w.funding.address)).filter((u) => u.value > POSTAGE && (u.status?.confirmed !== false || mine.has(u.txid)));
    if (!funding.length) { o.note = "waiting for Bitcoin funds to confirm"; return; }
    const plan = planOrder({ wallet: w, specs, parent: archive ? archive.root : null, fundingUtxos: funding, feeRate, dest: o.btcAddress });
    o.plan = { txs: plan.txs.map((t) => ({ ...t, sent: false })), parent: plan.parent, chained: plan.chained,
      inscriptions: plan.inscriptions.map((x) => { const sp = specs.find((q) => q.kind === x.kind && !q._used && (q.genesis === !!x.genesis)) || {}; sp._used = true; return { ...x, title: sp.title || x.kind, contentType: sp.contentType || (x.delegate ? "delegate" : null) }; }) };
    delete o.note;
    o.status = "inscribing"; await save();
  }
  for (const t of o.plan.txs) {
    if (t.sent) continue;
    try { await deps.broadcast(t.hex); }
    catch (e) {
      if (!/missing|spent|conflict|orphan/i.test(e.message)) throw e;
      // an input vanished (e.g. a replaced deposit): prune dead archive entries and plan this order again
      log("order", o.id, "input gone, replanning:", e.message);
      await repairArchive(S, o.mint);
      delete o.plan; o.status = "paid"; o.note = "rebuilding after a dropped Bitcoin transaction";
      await save(); return;
    }
    t.sent = true; (S.sent ||= []).push(t.txid); if (S.sent.length > 500) S.sent.splice(0, S.sent.length - 500);
    await save();
  }
  // record archive
  const a = (S.archives[o.mint] ||= { mint: o.mint, name: o.name, symbol: o.symbol, image: o.image, verified: false, entries: [], createdAt: Date.now() });
  a.root = o.plan.parent;
  a.chainDepth = (a.chainDepth || 0) + (o.plan.chained || 0);
  if (o.verification?.verified) { a.verified = true; a.signer = o.verification.signer; }
  const eds = o.plan.inscriptions.filter((x) => x.kind === "collectible");
  for (const ins of o.plan.inscriptions) if (ins.kind !== "collectible") a.entries.push({ id: ins.id, kind: ins.kind, title: ins.title, contentType: ins.contentType, genesis: !!ins.genesis, parent: ins.parent || null, holder: ins.holder, at: Date.now(), order: o.id });
  if (eds.length) a.entries.push({ id: eds[0].id, kind: "collectibles", title: `Collectibles ×${eds.length}`, contentType: "delegate", delegate: eds[0].delegate, editions: eds.map((x) => x.id), holder: o.btcAddress, at: Date.now(), order: o.id });
  o.inscriptions = o.plan.inscriptions.map((x) => ({ id: x.id, kind: x.kind, title: x.title }));
  for (const t of o.plan.txs) delete t.hex;
  o.status = "done"; o.doneAt = Date.now(); delete o.payload; await save();
  log("inscribed", o.id, o.inscriptions.map((x) => x.id).join(", "));
}

// Walk an archive back to its newest entry that still exists on Bitcoin. Entries whose transactions were
// dropped are removed and their orders marked so they can be re-inscribed.
async function repairArchive(S, mint) {
  const a = S.archives[mint]; if (!a) return;
  const alive = async (txid) => (await deps.esplora(`/tx/${txid}/status`).catch(() => null)) != null;
  while (a.entries.length) {
    const e = a.entries[a.entries.length - 1];
    if (await alive(e.id.split("i")[0])) break;
    a.entries.pop();
    const ord = S.orders[e.order];
    if (ord && ord.status === "done") { ord.status = "dropped"; ord.error = "Bitcoin dropped this inscription (its funding was replaced); it needs to be inscribed again."; }
  }
  const last = [...a.entries].reverse().find((e) => e.kind !== "collectibles");
  if (!last) { delete S.archives[mint]; return; }
  a.root = { id: last.id, utxo: { txid: last.id.split("i")[0], vout: 0, value: POSTAGE } };
  a.chainDepth = 20; // check for a confirmation before chaining more on it
}

async function tick() {
  if (!(await store.lock())) return; // another tick is still running
  try {
    const S = await store.getState();
    S.orders ||= {}; S.archives ||= {};
    const inbox = await store.listInbox();
    for (const o of inbox) S.orders[o.id] ||= o;
    const save = () => store.putState(S);
    await save();
    for (const o of inbox) await store.deleteInbox(o.id);
    for (const o of Object.values(S.orders)) {
      try {
        if (o.status === "awaiting_payment") await checkPayment(o, S);
        if (o.status === "paid" || o.status === "inscribing") await inscribe(o, S, save);
      } catch (e) {
        o.lastError = e.message; log("order", o.id, "error:", e.message);
      }
    }
    await save();
  } finally { await store.unlock(); }
}
async function getOrder(id) {
  const S = await store.getState();
  const o = S.orders?.[id] || (await store.getInbox(id));
  return o ? publicOrder(o) : null;
}
async function listArchives() {
  const S = await store.getState();
  return Object.values(S.archives || {}).sort((a, b) => b.entries.at(-1).at - a.entries.at(-1).at).map((a) => ({ mint: a.mint, name: a.name, symbol: a.symbol, image: a.image, verified: a.verified, count: a.entries.length, kinds: a.entries.map((e) => e.title), updatedAt: a.entries.at(-1).at }));
}
async function getArchive(mint) { return (await store.getState()).archives?.[mint] || null; }
async function health() { const S = await store.getState(); return { network: CFG.network, funding: deps.wallet?.funding.address, keeper: deps.wallet?.keeper.address, treasury: CFG.treasury, orders: Object.keys(S.orders || {}).length, archives: Object.keys(S.archives || {}).length }; }

return { createOrder, getOrder, listArchives, getArchive, health, tick, deps, CFG, store, _buildSpecs: buildSpecs };
}

/** Route an API request (shared by the local server and the Netlify function). */
export async function handle(svc, method, path, body) {
  let m;
  if (method === "POST" && path === "/api/orders") return [200, await svc.createOrder(body)];
  if ((m = path.match(/^\/api\/orders\/([0-9a-f]{16})$/))) { const o = await svc.getOrder(m[1]); return o ? [200, o] : [404, { error: "no such order" }]; }
  if (path === "/api/archives") return [200, await svc.listArchives()];
  if ((m = path.match(/^\/api\/archives\/([1-9A-HJ-NP-Za-km-z]{32,44})$/))) { const a = await svc.getArchive(m[1]); return a ? [200, a] : [404, { error: "no archive" }]; }
  if (path === "/api/health") return [200, await svc.health()];
  return [404, { error: "not found" }];
}
