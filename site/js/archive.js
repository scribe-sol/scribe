// SCRIBE — Bitcoin history for Solana tokens.
import { Connection, PublicKey, Transaction, SystemProgram } from "./vendor/web3.js";
import { CONFIG } from "./config.js";
import { carve } from "./sigil.js";

const $ = (s, r = document) => r.querySelector(s) || document.createElement("div");
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = (n, d = 2) => (n == null || isNaN(n) ? "—" : Number(n).toLocaleString("en-US", { maximumFractionDigits: d }));
const short = (k) => { const s = String(k); return s.length > 12 ? s.slice(0, 4) + "…" + s.slice(-4) : s; };
const kb = (b) => (b < 1024 ? b + " B" : nf(b / 1024, 1) + " KB");
const DEMO = window.SCRIBE_DEMO || new URLSearchParams(location.search).has("demo");
const conn = new Connection(CONFIG.SOL_RPC, "confirmed");
const payConn = new Connection(CONFIG.PAY_RPC || CONFIG.SOL_RPC, "confirmed");
const API = (p, o) => fetch(CONFIG.INSCRIBE_API.replace(/\/$/, "") + p, o).then(async (r) => { const j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || r.status); return j; });
const META = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const PROGRAM_AUTHORITIES = new Set(["TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM"]); // pump.fun metadata authority (not a person)
const S = { fees: null, btcUsd: 0, solUsd: 0, height: 0, token: null, items: [], wallet: null, verified: null };
let uid = 0;

function toast(html, ms = 4000) { const t = $("#toast"); t.innerHTML = html; t.classList.add("show"); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove("show"), ms); }
async function getJSON(u) { const r = await fetch(u); if (!r.ok) throw new Error(r.status); return r.json(); }

// ── live Bitcoin data ──
async function btc() {
  try {
    const [fees, height] = await Promise.all([getJSON(`${CONFIG.MEMPOOL_API}/v1/fees/recommended`), fetch(`${CONFIG.MEMPOOL_API}/blocks/tip/height`).then((r) => r.text())]);
    S.fees = fees; S.height = Number(height);
    $("#st-height").textContent = nf(S.height, 0); $("#t-height").textContent = nf(S.height, 0);
    $("#st-fee").textContent = fees.halfHourFee; $("#t-fee").textContent = fees.halfHourFee;
    $("#t-next").textContent = `fastest ${fees.fastestFee} · economy ${fees.hourFee} sat/vB`;
    $("#c-rate").value = fees.halfHourFee;
  } catch {}
  try { const p = await getJSON("https://mempool.space/api/v1/prices"); S.btcUsd = p.USD > 0 ? p.USD : 0; } catch {}
  try { const p = await getJSON("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd"); S.solUsd = p.solana.usd; } catch {}
  refreshPrices();
}

// ── cost model ──
// Inscription reveal ≈ envelope bytes / 4 (witness discount) + tx overhead; commit shared per order.
const revealVb = (bytes) => Math.ceil((bytes + 120) / 4) + 110;
const COMMIT_VB = 160;
const rate = () => (S.fees ? S.fees[$("#speed").value] || S.fees.halfHourFee : 5);
const satsUsd = (s) => (S.btcUsd ? (s / 1e8) * S.btcUsd : null);
const usd = (n) => (!(n > 0) ? "—" : n < 1 ? "$" + n.toFixed(2) : "$" + nf(n, n < 100 ? 2 : 0));
function costSats(bytes, r) { return revealVb(bytes) * r + CONFIG.POSTAGE_SATS; }
function refreshPrices() {
  const r = S.fees?.halfHourFee || 5;
  const p = (b) => { const s = costSats(b, r); return `${nf(s, 0)} sats · ${usd(satsUsd(s))}`; };
  $("#p-small").textContent = p(3 * 1024); $("#p-art").textContent = p(50 * 1024); $("#p-wp").textContent = p(300 * 1024);
  $("#t-cost1k").textContent = `1 KB inscription ≈ ${usd(satsUsd(costSats(1024, r)))}`;
  calc(); renderQuote();
}
function calc() {
  const b = (+$("#c-kb").value || 0) * 1024, r = +$("#c-rate").value || 1;
  const vb = revealVb(b), s = costSats(b, r);
  $("#c-out").innerHTML = `<dt>Size on chain</dt><dd>${nf(vb, 0)} vB</dd><dt>Network fee</dt><dd>${nf(vb * r, 0)} sats</dd><dt>Postage</dt><dd>${CONFIG.POSTAGE_SATS} sats</dd><dt>Total</dt><dd>${nf(s, 0)} sats · ${usd(satsUsd(s))}</dd>`;
}

// ── token lookup (any SPL mint) ──
function readStr(d, o) { const n = d.readUInt32LE ? d.readUInt32LE(o) : new DataView(d.buffer, d.byteOffset).getUint32(o, true); const s = new TextDecoder().decode(d.slice(o + 4, o + 4 + n)).replace(/\0+$/, "").trim(); return [s, o + 4 + n]; }
function decodeMetadata(d) {
  let o = 1;
  const updateAuthority = new PublicKey(d.slice(o, o + 32)).toBase58(); o += 32;
  o += 32; // mint
  let name, symbol, uri;
  [name, o] = readStr(d, o); [symbol, o] = readStr(d, o); [uri, o] = readStr(d, o);
  o += 2; // seller fee
  const creators = [];
  if (d[o] === 1) { o += 1; const n = new DataView(d.buffer, d.byteOffset).getUint32(o, true); o += 4;
    for (let i = 0; i < n; i++) { creators.push({ address: new PublicKey(d.slice(o, o + 32)).toBase58(), verified: d[o + 32] === 1 }); o += 34; } }
  return { updateAuthority, name, symbol, uri, creators };
}
async function deployer(mint) {
  // oldest signature that touched the mint = its creation; fee payer = deployer (best effort)
  let before, oldest;
  for (let i = 0; i < 4; i++) {
    const page = await conn.getSignaturesForAddress(mint, { before, limit: 1000 });
    if (!page.length) break;
    oldest = page[page.length - 1].signature; before = oldest;
    if (page.length < 1000) break;
    if (i === 3) return null; // very active token: skip
  }
  if (!oldest) return null;
  const tx = await conn.getTransaction(oldest, { maxSupportedTransactionVersion: 0 });
  const keys = tx?.transaction?.message?.staticAccountKeys || tx?.transaction?.message?.accountKeys;
  return keys?.[0]?.toBase58?.() || null;
}
async function lookup(raw) {
  const mint = new PublicKey(raw.trim());
  const info = await conn.getParsedAccountInfo(mint);
  const parsed = info.value?.data?.parsed;
  if (!parsed || parsed.type !== "mint") throw new Error("That address isn't a token mint.");
  const t = { mint: mint.toBase58(), decimals: parsed.info.decimals, supply: Number(parsed.info.supply) / 10 ** parsed.info.decimals,
    mintAuthority: parsed.info.mintAuthority, freezeAuthority: parsed.info.freezeAuthority, program: info.value.owner.toBase58() };
  const [mpda] = PublicKey.findProgramAddressSync([new TextEncoder().encode("metadata"), META.toBytes(), mint.toBytes()], META);
  const mi = await conn.getAccountInfo(mpda);
  if (mi) Object.assign(t, decodeMetadata(mi.data));
  if (t.uri) try { const j = await getJSON(t.uri); t.image = j.image; t.description = j.description; t.links = { website: j.website || j.extensions?.website, twitter: j.twitter || j.extensions?.twitter }; } catch {}
  t.deployer = await deployer(mint).catch(() => null);
  return t;
}
function candidates(t) {
  const c = [];
  if (t.updateAuthority && !PROGRAM_AUTHORITIES.has(t.updateAuthority)) c.push(["Update authority", t.updateAuthority]);
  for (const cr of t.creators || []) if (cr.verified) c.push(["Verified creator", cr.address]);
  if (t.mintAuthority) c.push(["Mint authority", t.mintAuthority]);
  if (t.deployer) c.push(["Deployer", t.deployer]);
  return c.filter(([, a], i, arr) => arr.findIndex(([, b]) => b === a) === i);
}
const avatar = (t, cls = "") => t.image ? `<img src="${esc(t.image)}" alt="" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : carve(t.symbol || t.mint || "SCRIBE", { uid: cls + uid++ }).svg;

async function doLookup() {
  const v = $("#mint-in").value.trim();
  const box = $("#tok");
  if (!v) return;
  box.innerHTML = `<p class="small muted">Reading Solana…</p>`;
  try {
    const t = DEMO ? demoToken(v) : await lookup(v);
    S.token = t; S.verified = null;
    box.innerHTML = `<div class="tokcard"><div class="img">${avatar(t, "l")}</div><div>
      <h4>${esc(t.name || "Unnamed token")} <span class="sym">${esc(t.symbol ? "$" + t.symbol : "")}</span></h4>
      <dl class="mono"><dt>Mint</dt><dd>${short(t.mint)}</dd><dt>Supply</dt><dd>${nf(t.supply, 0)}</dd>
      <dt>Mint authority</dt><dd>${t.mintAuthority ? short(t.mintAuthority) : "none (fixed supply)"}</dd>${t.deployer ? `<dt>Deployer</dt><dd>${short(t.deployer)}</dd>` : ""}</dl></div></div>`;
    S.items = S.items.filter((i) => i.kind !== "metadata");
    addItem("metadata");
    renderVerify();
  } catch (e) { box.innerHTML = `<p class="notice err small">${esc(e.message || "Couldn't read that token.")}</p>`; }
}

// ── creator verification (Solana wallet signature) ──
function provider() { return window.phantom?.solana || window.backpack?.solana || window.solflare || window.solana || null; }
async function connect() {
  const p = provider();
  if (!p) { toast("No Solana wallet found — install Phantom, Solflare or Backpack."); return null; }
  const r = await p.connect();
  S.wallet = (r?.publicKey || p.publicKey).toString();
  $("#wallet span").textContent = short(S.wallet);
  renderVerify();
  return S.wallet;
}
function archiveMessage(t) {
  return `SCRIBE archive\nI am the creator of Solana token ${t.mint}${t.symbol ? " ($" + t.symbol + ")" : ""}.\nI authorize inscribing its history on Bitcoin.\nTimestamp: ${new Date().toISOString()}`;
}
async function verifySig(pubkeyB58, msg, sig) {
  try {
    const key = await crypto.subtle.importKey("raw", new PublicKey(pubkeyB58).toBytes(), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(msg));
  } catch { return null; } // browser without Ed25519 support: signature still inscribed for anyone to check
}
function renderVerify() {
  const box = $("#verify-box"), t = S.token;
  if (!t) return;
  const c = candidates(t);
  const list = c.length ? `<div class="cands">${c.map(([k, a]) => `<div class="cand"><span>${k}</span><span>${short(a)}</span></div>`).join("")}</div>` : `<p class="vwarn">We couldn't find a creator wallet on-chain for this token. You can still archive it — it'll be marked community-archived.</p>`;
  if (S.verified) { box.innerHTML = list + `<div class="vok">✓ Signed by ${short(S.verified.signer)} — ${esc(S.verified.role)}. This archive will carry the verified badge.</div>`; return; }
  box.innerHTML = list + (S.wallet ? `<button class="btn wide" id="sign">Sign as creator</button><p class="small muted" style="margin-top:8px">Not the creator? Skip this — fans can archive too, without the badge.</p>` : `<button class="btn wide" id="sign">Connect wallet to sign</button>`);
  $("#sign").onclick = async () => {
    try {
      if (!S.wallet && !(await connect())) return;
      const role = c.find(([, a]) => a === S.wallet)?.[0];
      if (!role && !DEMO) return toast(`This wallet (${short(S.wallet)}) isn't one of the token's creator wallets.`);
      const msg = archiveMessage(t);
      let sig;
      if (DEMO) sig = new Uint8Array(64);
      else { const p = provider(); const r = await p.signMessage(new TextEncoder().encode(msg), "utf8"); sig = r.signature || r; }
      const ok = DEMO ? true : await verifySig(S.wallet, msg, sig);
      if (ok === false) return toast("That signature didn't check out — try again.");
      S.verified = { signer: S.wallet, role: role || "Update authority", message: msg, signature: btoa(String.fromCharCode(...sig)) };
      renderVerify(); renderQuote();
    } catch (e) { toast(esc(/reject/i.test(e.message) ? "Cancelled in wallet." : e.message)); }
  };
}

// ── items to inscribe ──
const KIND = { metadata: ["{ }", "Token metadata"], whitepaper: ["¶", "Whitepaper"], artwork: ["✦", "Artwork"], manifesto: ["❡", "Manifesto"], milestone: ["◷", "Milestone"], collectible: ["◈", "Collectibles"] };
const EDITION_VB = 175; // a delegate edition reveal: points at the artwork instead of re-inscribing it
const qtyOf = (it) => (it.kind === "collectible" ? Math.max(1, Math.min(100, it.qty | 0)) : 1);
const itemSats = (it, r) => (it.kind === "collectible" ? qtyOf(it) * (EDITION_VB * r + CONFIG.POSTAGE_SATS) : costSats(it.bytes, r));
async function gzipSize(bytes) {
  try { const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip")); return (await new Response(cs).arrayBuffer()).byteLength; } catch { return bytes.length; }
}
async function sha256Hex(buf) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join(""); }
function metadataJSON(t) {
  return JSON.stringify({ p: "scribe", v: 1, type: "token-metadata", chain: "solana", mint: t.mint, name: t.name, symbol: t.symbol, decimals: t.decimals, supply: t.supply,
    mint_authority: t.mintAuthority || null, freeze_authority: t.freezeAuthority || null, update_authority: t.updateAuthority || null, deployer: t.deployer || null,
    uri: t.uri || null, image: t.image || null, description: t.description || null, links: t.links || {} });
}
async function addItem(kind, file) {
  const it = { id: ++uid, kind, mode: "direct", text: "", title: "", file: null, bytes: 0, size: 0, hash: null, url: null };
  if (kind === "metadata") { if (!S.token) return toast("Look up a token first."); it.text = metadataJSON(S.token); }
  if (kind === "collectible") { if (S.items.some((x) => x.kind === "collectible")) return toast("One collectibles drop per order."); it.qty = 21; it.title = S.token ? `${S.token.symbol || S.token.name} collectible` : ""; }
  if (kind === "whitepaper" || kind === "artwork") {
    if (!file) { const fi = $("#file-in"); fi.accept = kind === "artwork" ? "image/*" : ".pdf,.md,.txt,.html"; fi.onchange = () => fi.files[0] && addItem(kind, fi.files[0]); fi.value = ""; fi.click(); return; }
    it.file = file; it.size = file.size; it.buf = await file.arrayBuffer(); it.hash = await sha256Hex(it.buf);
    if (kind === "artwork") it.url = URL.createObjectURL(file);
    if (kind === "whitepaper" && file.size > CONFIG.DIRECT_MAX_KB * 1024) it.mode = "fingerprint";
  }
  S.items.push(it);
  await measure(it); renderItems();
}
async function measure(it) {
  if (it.kind === "collectible") { it.bytes = 0; return; }
  if (it.kind === "whitepaper" && it.mode === "fingerprint") {
    it.bytes = new TextEncoder().encode(JSON.stringify({ p: "scribe", type: "whitepaper-fingerprint", sha256: it.hash, file: it.file.name, size: it.size, summary: it.text || "" })).length;
  } else if (it.buf) it.bytes = it.kind === "artwork" ? it.buf.byteLength : await gzipSize(new Uint8Array(it.buf));
  else it.bytes = await gzipSize(new TextEncoder().encode(it.kind === "milestone" ? JSON.stringify({ title: it.title, text: it.text }) : it.text));
}
function renderItems() {
  const box = $("#items");
  if (!S.items.length) { box.innerHTML = `<p class="small muted empty-items">Add at least one item.</p>`; renderQuote(); return; }
  const r = rate();
  box.innerHTML = S.items.map((it) => {
    const [ic, label] = KIND[it.kind];
    const s = itemSats(it, r);
    let body = "";
    if (it.kind === "collectible") { const art = S.items.some((x) => x.kind === "artwork");
      body = `<input type="text" data-ti="${it.id}" placeholder="Collection name" value="${esc(it.title)}" />
      <div class="meta">Editions <input type="number" min="1" max="100" data-q="${it.id}" value="${qtyOf(it)}" style="width:80px;display:inline-block" /> · each one shows this order's artwork, numbered #1…#${qtyOf(it)}, sent to your wallet to give away or sell</div>
      ${art ? "" : `<p class="small" style="color:#ffd58a">Add an artwork to this order — the collectibles display it.</p>`}`; }
    if (it.kind === "metadata") body = `<div class="meta">${esc(S.token?.name || "")} · mint, supply, authorities, links — read from Solana</div>`;
    if (it.kind === "manifesto") body = `<textarea data-t="${it.id}" placeholder="Why this token exists, in your words…">${esc(it.text)}</textarea>`;
    if (it.kind === "milestone") body = `<input type="text" data-ti="${it.id}" placeholder="Milestone title (e.g. 10,000 holders)" value="${esc(it.title)}" /><textarea data-t="${it.id}" placeholder="What happened">${esc(it.text)}</textarea>`;
    if (it.kind === "artwork") body = `<div class="meta">${esc(it.file.name)} · ${kb(it.size)}</div><img class="preview-img" src="${it.url}" alt="" />${it.size > 200 * 1024 ? `<p class="small" style="color:#ffd58a">Tip: export as WebP under 100 KB to cut the cost a lot.</p>` : ""}`;
    if (it.kind === "whitepaper") body = `<div class="meta">${esc(it.file.name)} · ${kb(it.size)} · sha256 ${it.hash.slice(0, 10)}…</div>
      <div class="modes"><button class="chip ${it.mode === "direct" ? "on" : ""}" data-mode="direct" data-i="${it.id}">Inscribe whole file</button><button class="chip ${it.mode === "fingerprint" ? "on" : ""}" data-mode="fingerprint" data-i="${it.id}">Fingerprint + summary</button></div>
      ${it.mode === "fingerprint" ? `<textarea data-t="${it.id}" placeholder="Short summary inscribed with the fingerprint">${esc(it.text)}</textarea>` : ""}`;
    return `<div class="item"><span class="ik">${ic}</span><div><h4>${label}${it.kind === "whitepaper" ? (it.mode === "fingerprint" ? " · fingerprint" : " · full file") : ""}</h4>${body}</div>
      <div class="cost">${nf(s, 0)} sats<small>${it.kind === "collectible" ? qtyOf(it) + " × ~" + EDITION_VB + " vB" : kb(it.bytes) + " on chain"} · ${usd(satsUsd(s))}</small><button class="x" data-del="${it.id}" title="Remove">✕</button></div></div>`;
  }).join("");
  renderQuote();
}
function renderQuote() {
  const box = $("#quote");
  if (!S.items.length) { box.innerHTML = `<p class="muted">Add items to see the cost.</p>`; return; }
  const r = rate(), n = S.items.reduce((a, it) => a + qtyOf(it), 0);
  const net = S.items.reduce((a, it) => a + (it.kind === "collectible" ? qtyOf(it) * EDITION_VB : revealVb(it.bytes)) * r, 0) + COMMIT_VB * r * (S.items.some((x) => x.kind === "collectible") ? 2 : 1);
  const post = n * CONFIG.POSTAGE_SATS, btcTotal = net + post;
  const btcInSol = S.btcUsd && S.solUsd ? (btcTotal / 1e8) * S.btcUsd / S.solUsd : null;
  const svc = S.items.reduce((a, it) => a + (it.kind === "collectible" ? 0.002 * qtyOf(it) : CONFIG.SERVICE_FEE_SOL), 0);
  const totalSol = btcInSol == null ? null : btcInSol + svc;
  box.innerHTML = `<dl><dt>Inscriptions</dt><dd>${n}${S.verified ? " · ✓ verified" : ""}</dd><dt>Bitcoin network fee</dt><dd>${nf(net, 0)} sats @ ${r} sat/vB</dd>
    <dt>Postage</dt><dd>${nf(post, 0)} sats</dd><dt>Bitcoin total</dt><dd>${nf(btcTotal, 0)} sats · ${usd(satsUsd(btcTotal))}</dd>
    <dt>SCRIBE fee</dt><dd>${nf(svc, 3)} SOL</dd><dt class="tot">You pay</dt><dd class="tot">${totalSol == null ? "—" : nf(totalSol, 4) + " SOL"}</dd></dl>`;
}
async function inscribe() {
  const msg = $("#ins-msg");
  try {
    if (!S.token) throw new Error("Look up a token first.");
    if (!S.items.length) throw new Error("Add something to inscribe.");
    if (S.items.some((x) => x.kind === "collectible") && !S.items.some((x) => x.kind === "artwork")) throw new Error("Collectibles need an artwork in the same order.");
    const addr = $("#btc-addr").value.trim();
    const hrp = CONFIG.BTC_NETWORK === "mainnet" ? "bc1p" : "tb1p";
    if (!new RegExp(`^${hrp}[02-9ac-hj-np-z]{58}$`).test(addr) && !DEMO) throw new Error(`Use a Bitcoin Taproot address (starts with ${hrp}) — Ordinals wallets like Xverse, Unisat or Leather give you one.`);
    if (DEMO) { msg.className = "notice small ok"; msg.textContent = "Demo preview — on the live site this opens your wallet to pay in SOL, then your inscriptions land in ~1 Bitcoin block."; return; }
    if (!CONFIG.INSCRIBE_API) { msg.className = "notice small"; msg.innerHTML = `Inscriptions open soon. Your quote is saved in this browser — follow <a href="${CONFIG.X_URL}" target="_blank" rel="noopener">@sigildotfun</a> for launch.`; try { localStorage.setItem("scribe.order", JSON.stringify({ mint: S.token.mint, addr, n: S.items.length, at: Date.now() })); } catch {} return; }
    // live: create order (server re-checks everything and quotes exactly) → pay in SOL → watch it land on Bitcoin
    msg.className = "notice small"; msg.textContent = "Preparing your order…";
    const body = { mint: S.token.mint, btcAddress: addr, speed: $("#speed").value, verification: S.verified,
      items: await Promise.all(S.items.map(async (it) => ({ kind: it.kind, mode: it.mode, quantity: it.kind === "collectible" ? qtyOf(it) : undefined, source: it.kind === "collectible" ? "order" : undefined, title: it.title, text: it.text, name: it.file?.name, size: it.size, sha256: it.hash,
        data: it.buf && it.mode !== "fingerprint" ? b64(it.buf) : null }))) };
    const o = await API("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    S.order = o;
    msg.className = "notice small";
    msg.innerHTML = `<b>${o.items.length} inscription${o.items.length > 1 ? "s" : ""}</b>${o.items[0].genesis ? " (including this token's genesis)" : ""} · ${nf(o.sats, 0)} sats on Bitcoin.<br>
      <button class="btn big wide" id="pay" style="margin-top:10px">Pay ${nf(o.amountSol, 4)} SOL & inscribe</button><span class="small muted">Quote holds for 15 minutes.</span>`;
    $("#pay").onclick = () => payOrder(o);
  } catch (e) { msg.className = "notice small err"; msg.textContent = e.message; }
}

const b64 = (buf) => { const u = new Uint8Array(buf); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const STEPS = { awaiting_payment: "Waiting for your payment…", paid: "Payment received — writing to Bitcoin…", inscribing: "Broadcasting to Bitcoin…", done: "Done", expired: "This quote expired — create a new one." };
async function payOrder(o) {
  const msg = $("#ins-msg");
  try {
    if (!S.wallet && !(await connect())) return;
    const p = provider();
    const ix = SystemProgram.transfer({ fromPubkey: new PublicKey(S.wallet), toPubkey: new PublicKey(o.treasury), lamports: o.amountLamports });
    ix.keys.push({ pubkey: new PublicKey(o.reference), isSigner: false, isWritable: false }); // lets the service find this payment
    const tx = new Transaction().add(ix);
    tx.feePayer = new PublicKey(S.wallet);
    tx.recentBlockhash = (await payConn.getLatestBlockhash()).blockhash;
    if (p.signAndSendTransaction) await p.signAndSendTransaction(tx);
    else await payConn.sendRawTransaction((await p.signTransaction(tx)).serialize());
    msg.className = "notice small"; msg.textContent = STEPS.awaiting_payment;
    watchOrder(o.id);
  } catch (e) { msg.className = "notice small err"; msg.textContent = /reject/i.test(e.message) ? "Cancelled in wallet." : e.message; }
}
async function watchOrder(id) {
  const msg = $("#ins-msg");
  for (let i = 0; i < 400; i++) {
    let o; try { o = await API("/api/orders/" + id); } catch { await new Promise((r) => setTimeout(r, 5000)); continue; }
    if (o.status === "done") {
      msg.className = "notice small ok";
      msg.innerHTML = `✓ Inscribed on Bitcoin — they'll show in your wallet after the next block.<br>${o.inscriptions.map((x) => `${esc(x.title)}: <a target="_blank" rel="noopener" href="${CONFIG.ORD_EXPLORER}${x.id}">${short(x.id)}</a>`).join("<br>")}<br><a href="#/t/${o.mint}">Open the archive →</a>`;
      loadArchives(); return;
    }
    msg.className = o.status === "expired" ? "notice small err" : "notice small"; msg.textContent = STEPS[o.status] || o.status;
    if (o.status === "expired") return;
    await new Promise((r) => setTimeout(r, 4000));
  }
}
let LIVE = null; // archives from the service
async function loadArchives() {
  if (!CONFIG.INSCRIBE_API || DEMO) return;
  try { LIVE = await API("/api/archives"); renderExplore(); } catch {}
}

// ── explore + token archive page ──
const SAMPLES = [
  { mint: "QU1LLinkArch1ve11111111111111111111111111111", name: "Quill Ink", symbol: "INK", verified: true, items: ["Genesis", "Whitepaper", "Artwork", "Manifesto", "10k holders"], at: 2, block: 927412 },
  { mint: "M00nCatArch1ve111111111111111111111111111111", name: "Moon Cat", symbol: "MCAT", verified: true, items: ["Genesis", "Artwork", "Raydium listing"], at: 5, block: 927390 },
  { mint: "N1ghtLetterArch1ve11111111111111111111111111", name: "Night Letter", symbol: "NITE", verified: false, items: ["Genesis", "Manifesto"], at: 9, block: 927301 },
  { mint: "0rb1tArch1ve1111111111111111111111111111111", name: "Orbit", symbol: "ORBIT", verified: true, items: ["Genesis", "Whitepaper fingerprint", "Artwork", "Collectibles ×100"], at: 14, block: 927188 },
  { mint: "SatsScr0llArch1ve111111111111111111111111111", name: "Sats Scroll", symbol: "SSCR", verified: true, items: ["Genesis", "Metadata", "1 year anniversary"], at: 22, block: 926955 },
  { mint: "UncommonG00dsArch1ve11111111111111111111111", name: "Uncommon Goods", symbol: "GOODS", verified: false, items: ["Genesis", "Artwork"], at: 31, block: 926720 },
];
function renderExplore() {
  const grid = $("#explore-grid");
  if (LIVE && LIVE.length) {
    $("#t-archives").textContent = LIVE.length; $("#t-insc").textContent = LIVE.reduce((a, x) => a + x.count, 0) + " inscriptions"; $("#t-verified").textContent = LIVE.filter((x) => x.verified).length;
    grid.innerHTML = LIVE.map((s) => `<div class="ac" data-t="${esc(s.mint)}"><div class="top2"><div class="av">${s.image ? `<img src="${esc(s.image)}" alt="" style="width:100%;height:100%;object-fit:cover" referrerpolicy="no-referrer">` : carve(s.symbol || s.mint, { uid: "lv" + s.mint.slice(0, 6) }).svg}</div>
      <div style="min-width:0"><h4>${esc(s.name || "Token")} <span class="sym mono" style="color:var(--vio2);font-size:.8rem">${s.symbol ? "$" + esc(s.symbol) : ""}</span></h4><div class="sub">${short(s.mint)}</div></div>
      <span style="margin-left:auto">${s.verified ? `<span class="vbadge">✓ creator</span>` : `<span class="ubadge">community</span>`}</span></div>
      <div class="strip">${s.kinds.slice(0, 6).map((k) => `<span class="tagk">${esc(k)}</span>`).join("")}</div>
      <div class="ft"><span>${s.count} inscriptions</span><span>${new Date(s.updatedAt).toLocaleDateString()}</span></div></div>`).join("");
    return;
  }
  const list = SAMPLES;
  $("#t-archives").textContent = DEMO ? list.length : "0";
  $("#t-insc").textContent = DEMO ? list.reduce((a, s) => a + s.items.length, 0) + " inscriptions" : "first archives open soon";
  $("#t-verified").textContent = DEMO ? list.filter((s) => s.verified).length : "0";
  grid.innerHTML = (DEMO ? "" : `<p class="small muted" style="grid-column:1/-1;margin:0 0 4px">Examples of what archives look like — live archives appear here once inscriptions open.</p>`) + list.map((s) => `
    <div class="ac" data-t="${s.mint}"><div class="top2"><div class="av">${carve(s.symbol, { uid: "x" + s.symbol }).svg}</div>
      <div style="min-width:0"><h4>${esc(s.name)} <span class="sym mono" style="color:var(--vio2);font-size:.8rem">$${esc(s.symbol)}</span></h4><div class="sub">${short(s.mint)}</div></div>
      <span style="margin-left:auto">${s.verified ? `<span class="vbadge">✓ creator</span>` : `<span class="ubadge">community</span>`}</span></div>
      <div class="strip">${s.items.map((i) => `<span class="tagk">${esc(i)}</span>`).join("")}</div>
      <div class="ft"><span>${s.items.length} inscriptions · block ${nf(s.block, 0)}</span><span>${s.at}h ago</span></div></div>`).join("");
}
async function tokenPageLive(id) {
  const v = $("#tview");
  v.innerHTML = `<p class="muted">Loading archive…</p>`;
  let a; try { a = await API("/api/archives/" + id); } catch { return tokenPage(id, true); }
  v.innerHTML = `<a href="#/explore" class="more">← All archives</a>
    <div class="thead" style="margin-top:18px"><div class="av">${a.image ? `<img src="${esc(a.image)}" alt="" referrerpolicy="no-referrer">` : carve(a.symbol || a.mint, { uid: "lh" }).svg}</div>
      <div><p class="eyebrow">Bitcoin archive</p><h1>${esc(a.name || "Token")}</h1><div class="facts">${a.symbol ? `<span class="pill mono">$${esc(a.symbol)}</span>` : ""}<span class="pill mono">mint ${short(a.mint)}</span>${a.verified ? `<span class="vbadge">✓ creator-verified · ${short(a.signer)}</span>` : `<span class="ubadge">community archive</span>`}</div></div>
      <div><a class="btn" href="#/archive" onclick="document.getElementById('mint-in').value='${esc(a.mint)}'">Add a milestone</a></div></div>
    <div class="tl">${a.entries.map((e) => `<div class="ev ${e.genesis ? "genesis" : ""}"><div class="card"><div><div class="when">${new Date(e.at).toLocaleString()} · ${e.genesis ? "genesis" : "child of genesis"} · ${esc(e.contentType)}</div><h3>${esc(e.title)}</h3>
      <div class="ins">inscription <a href="${CONFIG.ORD_EXPLORER}${e.id}" target="_blank" rel="noopener">${short(e.id)}</a></div></div>
      ${/^image\//.test(e.contentType) ? `<div class="art"><img src="${CONFIG.ORD_EXPLORER.replace("/inscription/", "/content/")}${e.id}" alt="" style="width:100%;height:100%;object-fit:cover"></div>` : ""}</div></div>`).join("")}</div>`;
}
function tokenPage(id, fallback) {
  if (CONFIG.INSCRIBE_API && !DEMO && !fallback) return tokenPageLive(id);
  const s = SAMPLES.find((x) => x.mint === id);
  const v = $("#tview");
  if (!s) { v.innerHTML = `<div class="card" style="text-align:center;padding:50px"><h2>No archive yet</h2><p class="muted">This token's history isn't on Bitcoin yet.</p><a class="btn" href="#/archive" onclick="document.getElementById('mint-in').value='${esc(id)}'">Archive it</a></div>`; return; }
  const ev = s.items.map((name, i) => {
    const genesis = i === 0;
    const iid = (s.block * 1000 + i).toString(16).padStart(64, "a") + "i0";
    const text = genesis ? `The root of ${s.name}'s archive. Every later inscription is its child, so Bitcoin itself links the timeline together.`
      : /Whitepaper/.test(name) ? "The original whitepaper as published at launch." : /Artwork/.test(name) ? "The original art, inscribed as it was." : /Manifesto/.test(name) ? "The founding words, in the creator's voice." : `Milestone: ${name}.`;
    return `<div class="ev ${genesis ? "genesis" : ""}"><div class="card"><div><div class="when">block ${nf(s.block + i * 37, 0)} · ${genesis ? "genesis" : "child of genesis"}</div><h3>${esc(name)}</h3><p>${text}</p>
      <div class="ins">inscription <a href="${CONFIG.ORD_EXPLORER}${iid}" target="_blank" rel="noopener">${short(iid)}</a> · sample</div>
      ${genesis && s.verified ? `<div class="sigbox">✓ signed by the creator wallet · ed25519 · message + signature inscribed</div>` : ""}</div>
      ${/Artwork|Genesis/.test(name) ? `<div class="art">${carve(s.symbol + name, { uid: "e" + i }).svg}</div>` : ""}</div></div>`;
  }).join("");
  v.innerHTML = `<a href="#/explore" class="more">← All archives</a>
    <div class="thead" style="margin-top:18px"><div class="av">${carve(s.symbol, { uid: "h" }).svg}</div>
      <div><p class="eyebrow">Bitcoin archive</p><h1>${esc(s.name)}</h1><div class="facts"><span class="pill mono">$${esc(s.symbol)}</span><span class="pill mono">mint ${short(s.mint)}</span>${s.verified ? `<span class="vbadge">✓ creator-verified</span>` : `<span class="ubadge">community archive</span>`}</div></div>
      <div><a class="btn" href="#/archive" onclick="document.getElementById('mint-in').value='${esc(s.mint)}'">Add a milestone</a></div></div>
    ${DEMO ? "" : `<p class="small muted">Sample archive — shows what a token's page looks like.</p>`}
    <div class="tl">${ev}</div>`;
}

// ── demo token lookup ──
function demoToken(v) {
  const s = SAMPLES.find((x) => x.mint === v) || SAMPLES[0];
  return { mint: v.length > 30 ? v : s.mint, name: s.name, symbol: s.symbol, decimals: 6, supply: 1e9, mintAuthority: null, freezeAuthority: null, updateAuthority: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", deployer: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", creators: [] };
}

// ── routing ──
function route() {
  const h = location.hash.replace(/^#\/?/, "");
  $("#nav").classList.remove("open");
  const tm = h.match(/^t\/(.+)$/);
  $("#home-view").hidden = !!tm; $("#token-view").hidden = !tm;
  if (tm) { tokenPage(decodeURIComponent(tm[1])); window.scrollTo(0, 0); return; }
  $$("#nav a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#/" + h));
  const el = h ? document.getElementById(h) : null;
  (el || document.body).scrollIntoView({ behavior: "smooth" });
}

// ── wire up ──
$("#x-link").href = CONFIG.X_URL;
if (DEMO) $("#netbar").textContent = "Design preview · sample data";
$("#burger").onclick = () => $("#nav").classList.toggle("open");
$("#wallet").onclick = () => (S.wallet ? toast("Connected " + short(S.wallet)) : connect().catch((e) => toast(esc(e.message))));
$("#mint-go").onclick = doLookup;
$("#mint-in").addEventListener("keydown", (e) => e.key === "Enter" && doLookup());
$(".adders").onclick = (e) => { const b = e.target.closest("[data-add]"); if (b) addItem(b.dataset.add); };
$("#items").addEventListener("input", async (e) => {
  const t = e.target.dataset.t, ti = e.target.dataset.ti, q = e.target.dataset.q;
  const it = S.items.find((x) => x.id === +(t || ti || q)); if (!it) return;
  if (q) it.qty = +e.target.value; else if (t) it.text = e.target.value; else it.title = e.target.value;
  await measure(it);
  const cost = e.target.closest(".item")?.querySelector(".cost"); const s = itemSats(it, rate());
  if (cost) cost.firstChild.textContent = nf(s, 0) + " sats";
  renderQuote();
});
$("#items").addEventListener("change", (e) => { if (e.target.dataset.q) renderItems(); });
$("#items").addEventListener("click", async (e) => {
  const d = e.target.closest("[data-del]"); if (d) { S.items = S.items.filter((x) => x.id !== +d.dataset.del); return renderItems(); }
  const m = e.target.closest("[data-mode]"); if (m) { const it = S.items.find((x) => x.id === +m.dataset.i); it.mode = m.dataset.mode; await measure(it); renderItems(); }
});
$("#speed").onchange = () => { renderItems(); };
$("#inscribe").onclick = inscribe;
["#c-kb", "#c-rate"].forEach((s) => $(s).addEventListener("input", calc));
$("#explore-grid").onclick = (e) => { const c = e.target.closest("[data-t]"); if (c) location.hash = "#/t/" + c.dataset.t; };
$("#modal-x").onclick = () => ($("#modal").hidden = true);
window.addEventListener("hashchange", route);
renderExplore(); loadArchives(); calc(); btc(); setInterval(btc, 60000);
try { const p = provider(); p?.connect?.({ onlyIfTrusted: true }).then((r) => { S.wallet = (r?.publicKey || p.publicKey)?.toString(); if (S.wallet) $("#wallet span").textContent = short(S.wallet); }).catch(() => {}); } catch {}
if (DEMO) { $("#mint-in").value = SAMPLES[0].mint; doLookup(); }
if (location.hash.length > 2) setTimeout(route, 200);
