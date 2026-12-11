import { carve, normalizeName, displayName } from "./sigil.js";
import { CONFIG } from "./config.js";
import * as C from "./chain.js";

const $ = (s, r = document) => r.querySelector(s) || document.createElement("div"); // null-safe
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const S = { wallet: null, config: null, sigils: [], runes: [], solUsd: 0, sound: false, tab: "minting", tps: [], sort: { k: "market_cap", d: -1 } };

// ── formatting ──
const nf = (n, d = 2) => (n == null || isNaN(n) ? "—" : Number(n).toLocaleString("en-US", { maximumFractionDigits: d }));
const usd = (n) => {
  if (n == null || isNaN(n)) return "—";
  n = Number(n);
  if (Math.abs(n) >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  if (Math.abs(n) >= 1) return "$" + n.toFixed(2);
  if (n === 0) return "$0";
  const z = Math.max(2, -Math.floor(Math.log10(Math.abs(n))) + 2);
  return "$" + n.toFixed(Math.min(z, 10));
};
const pct = (n) => (n == null || isNaN(n) ? "—" : `<span class="${n >= 0 ? "up" : "dn"}">${n >= 0 ? "+" : ""}${Number(n).toFixed(2)}%</span>`);
const sol = (lamports) => nf(Number(lamports) / 1e9, 4) + " SOL";
const short = (k) => { const s = k.toString(); return s.slice(0, 4) + "…" + s.slice(-4); };
const age = (ts) => { const s = Date.now() / 1000 - ts; return s < 60 ? Math.floor(s) + "s" : s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d"; };
const units = (base, dec) => Number(base) / 10 ** dec;
const cmp = (n) => Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(Number(n));
function toBase(str, dec) {
  str = String(str).trim(); if (!/^\d*\.?\d*$/.test(str) || str === "" || str === ".") throw new Error("Bad number: " + str);
  const [i, f = ""] = str.split(".");
  return BigInt((i || "0") + f.slice(0, dec).padEnd(dec, "0"));
}
function toast(html, ms = 4500) { const t = $("#toast"); t.innerHTML = html; t.classList.add("show"); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove("show"), ms); }
async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); }

// ── sound ──
let actx;
function chime(kind = "ok") {
  if (!S.sound) return;
  actx ||= new (window.AudioContext || window.webkitAudioContext)();
  const notes = kind === "ok" ? [523, 784, 1046] : [220, 165];
  notes.forEach((f, i) => {
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime + i * 0.09;
    o.type = "triangle"; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.55);
  });
}

// ── brand ──
function setupBrand() {
  $$(".tkr").forEach((e) => (e.textContent = CONFIG.TOKEN_TICKER));
  const logo = $("#logo");
  logo.innerHTML = `<img src="assets/mark.png" alt="SCRIBE">`;
  $("#x-link").href = CONFIG.X_URL;
  if (CONFIG.CLUSTER !== "mainnet-beta") $("#netbar").textContent = `${CONFIG.CLUSTER.toUpperCase()} · test SOL only · program ${short(CONFIG.PROGRAM_ID)}`;
  $("#p-net").textContent = CONFIG.CLUSTER;
  $("#foot-prog").innerHTML = `program <a href="${C.explorer("account", CONFIG.PROGRAM_ID)}" target="_blank">${short(CONFIG.PROGRAM_ID)}</a>`;
}

// ── live Solana stats ──
async function stats() {
  try {
    const c = C.statsConn();
    const [slot, ep] = await Promise.all([c.getSlot(), c.getEpochInfo()]);
    const prog = ep.slotIndex / ep.slotsInEpoch;
    $("#st-slot").textContent = nf(slot, 0); $("#t-slot").textContent = nf(slot, 0); $("#p-slot").textContent = nf(slot, 0);
    $("#st-epoch").textContent = ep.epoch; $("#p-epoch").textContent = ep.epoch; $("#p-prog").textContent = (prog * 100).toFixed(1) + "%";
    $("#epochring").style.strokeDashoffset = String(942 * (1 - prog));
    $("#ringtext").textContent = `SOLANA EPOCH ${ep.epoch} · ${(prog * 100).toFixed(1)}% · LIVE · `.repeat(3);
  } catch {}
}
async function tps() {
  try {
    const s = await C.statsConn().getRecentPerformanceSamples(30);
    S.tps = s.map((x) => x.numTransactions / x.samplePeriodSecs).reverse();
    const now = S.tps.at(-1);
    $("#t-tps").textContent = nf(now, 0); $("#p-tps").textContent = nf(now, 0);
    const cv = $("#tpsspark"), g = cv.getContext("2d"), w = cv.width, h = cv.height;
    const mx = Math.max(...S.tps), mn = Math.min(...S.tps);
    g.clearRect(0, 0, w, h); g.beginPath();
    S.tps.forEach((v, i) => { const x = (i / (S.tps.length - 1)) * w, y = h - 4 - ((v - mn) / (mx - mn || 1)) * (h - 8); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, "#2dd4bf"); gr.addColorStop(1, "#8b5cf6");
    g.strokeStyle = gr; g.lineWidth = 2; g.stroke();
  } catch {}
}
async function solPrice() {
  try {
    const j = await getJSON("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd");
    S.solUsd = j.solana.usd; $("#st-sol").textContent = "$" + nf(S.solUsd, 2); feeCalc(); mintMath();
  } catch {}
}

// ── $SIGIL token ──
async function sigilToken() {
  const ca = CONFIG.SIGIL_TOKEN;
  $("#tok-ca").textContent = ca;
  $("#tok-buy").href = `https://pump.fun/coin/${ca}`; $("#tok-chart").href = `https://dexscreener.com/solana/${ca}`; $("#tok-x").href = CONFIG.X_URL;
  let p = null;
  try {
    const j = await getJSON(`https://api.dexscreener.com/latest/dex/tokens/${ca}`);
    p = (j.pairs || []).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0] || null;
  } catch {}
  if (p) {
    $("#tok-price").textContent = usd(p.priceUsd); $("#tok-mc").textContent = usd(p.marketCap || p.fdv);
    $("#tok-liq").textContent = usd(p.liquidity?.usd); $("#tok-vol").textContent = usd(p.volume?.h24); $("#tok-ch").innerHTML = pct(p.priceChange?.h24);
  }
  S.sigilPair = p;
  const logo = p?.info?.imageUrl ? `<img src="${esc(p.info.imageUrl)}" alt="">` : carve("SCRIBE").svg;
  $("#pinned").innerHTML = `<div class="card pin"><div class="ico">${logo}</div>
    <div style="flex:1;min-width:200px"><b>${esc(CONFIG.TOKEN_TICKER)}</b> <span class="badge minting">pinned</span><div class="ca">${ca}</div></div>
    <div class="mono">${p ? usd(p.priceUsd) + " · " + pct(p.priceChange?.h24) + " · MC " + usd(p.marketCap || p.fdv) : "live on pump.fun"}</div>
    <button class="chip" data-copy="ca">Copy CA</button><a class="chip" href="https://pump.fun/coin/${ca}" target="_blank">Trade ↗</a></div>`;
  renderTopRunes(); renderTopScrolls();
}

// ── Bitcoin Runes (CoinGecko) ──
async function runes() {
  try {
    S.runes = await getJSON("https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=runes&order=market_cap_desc&per_page=100&page=1&price_change_percentage=24h");
    const mc = S.runes.reduce((a, r) => a + (r.market_cap || 0), 0);
    $("#t-runesmc").textContent = usd(mc);
  } catch { S.runes = []; }
  renderTopRunes(); renderRunes();
}
function renderTopRunes() {
  const p = S.sigilPair;
  const self = `<div class="card rc self" onclick="location.hash='#/token'"><div class="t">${p?.info?.imageUrl ? `<img src="${esc(p.info.imageUrl)}">` : `<span style="width:28px">${carve("SCRIBE").svg.replace('width="200"', 'width="28"').replace(/height="\d+"/, 'height="30"')}</span>`}${esc(CONFIG.TOKEN_TICKER)}</div>
    <div class="p">${p ? usd(p.priceUsd) : "—"}</div><div class="s">${p ? "MC " + usd(p.marketCap || p.fdv) + " · " : ""}Solana ${p ? pct(p.priceChange?.h24) : ""}</div></div>`;
  const top = S.runes.slice(0, 7).map((r) => `<a class="card rc" href="https://www.coingecko.com/en/coins/${r.id}" target="_blank" rel="noopener"><div class="t"><img src="${esc(r.image)}" alt="">${esc(r.name)}</div>
    <div class="p">${usd(r.current_price)}</div><div class="s">MC ${usd(r.market_cap)} · ${pct(r.price_change_percentage_24h)}</div></a>`).join("");
  $("#top-runes").innerHTML = self + (top || `<div class="card rc"><div class="s">Runes data unavailable right now.</div></div>`);
}
function renderRunes() {
  const q = $("#rune-q").value.trim().toLowerCase().replace(/[•\s.]/g, "");
  const { k, d } = S.sort;
  const rows = S.runes.filter((r) => !q || (r.name + r.symbol).toLowerCase().replace(/[•\s.]/g, "").includes(q))
    .sort((a, b) => (typeof a[k] === "string" ? a[k].localeCompare(b[k]) : (a[k] ?? -Infinity) - (b[k] ?? -Infinity)) * d);
  $("#tbl-runes tbody").innerHTML = rows.length ? rows.map((r) => `<tr onclick="window.open('https://www.coingecko.com/en/coins/${r.id}','_blank')">
    <td><div class="nm"><img src="${esc(r.image)}" alt="">${esc(r.name)} <span class="muted mono small">${esc(r.symbol.toUpperCase())}</span></div></td>
    <td>${usd(r.current_price)}</td><td>${pct(r.price_change_percentage_24h)}</td><td>${usd(r.market_cap)}</td><td>${usd(r.total_volume)}</td></tr>`).join("")
    : `<tr><td colspan="5" class="empty">${S.runes.length ? "No Runes match." : "Runes data unavailable right now."}</td></tr>`;
}

// ── sigils (on-chain) ──
async function loadSigils() {
  try {
    S.config = await C.fetchConfig();
    if (S.config) $("#fee-pct").textContent = S.config.feeBps / 100;
    S.sigils = S.config ? await C.fetchSigils() : [];
    $("#t-etched").textContent = S.config ? nf(Number(S.config.sigilCount), 0) : "0";
  } catch (e) { console.warn("sigils", e); S.sigils = []; S.loadErr = true; }
  if ((window.SCRIBE_DEMO || new URLSearchParams(location.search).has("demo"))) { S.sigils = demoScrolls(); S.loadErr = false; $("#t-etched").textContent = S.sigils.length; }
  const raised = S.sigils.reduce((a, s) => a + Number(s.minted * s.priceLamports), 0) / 1e9;
  const mints = S.sigils.reduce((a, s) => a + Number(s.minted), 0);
  $("#t-raised").textContent = nf(raised, 2) + " SOL";
  $("#t-mints").textContent = nf(mints, 0) + " mints on-chain";
  renderSigils(); renderWall(); renderTopScrolls(); renderAccount(); feed(); loadBridges();
}

// ── demo data (?demo) — preview the design before anything is on-chain ──
function demoScrolls() {
  const rnd = () => new C.PublicKey(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now() / 1000;
  return [["QUILL.INK", "INK", 10000, 7204, 0.01], ["UNCOMMON.GOODS", "GOODS", 21000, 21000, 0.005], ["MOONCAT", "MCAT", 5000, 1890, 0.02],
    ["SATOSHI.SCROLL", "SATS", 100000, 41200, 0.001], ["NIGHT.LETTER", "NITE", 8000, 8000, 0.015], ["ORBIT", "ORBIT", 12000, 300, 0.01]]
    .map(([name, symbol, cap, minted, price], i) => {
      const s = { address: rnd(), etcher: rnd(), mint: rnd(), name, symbol, decimals: 6, cap: BigInt(cap), amountPerMint: 1000000000n, priceLamports: BigInt(Math.round(price * 1e9)),
        maxPerWallet: 10, premine: 0n, startTs: now - (i + 1) * 5400, endTs: 0, minted: BigInt(minted), sealed: minted >= cap, index: i };
      s.status = s.sealed ? "sealed" : "minting"; s.progress = minted / cap; return s;
    });
}

// ── top scroll cards ──
function scrollCard(s) {
  const supply = units(s.cap * s.amountPerMint + s.premine, s.decimals);
  const tag = s.status === "minting" ? "Minting" : s.status === "sealed" ? "Sealed" : s.status === "closed" ? "Closed" : "Soon";
  return `<div class="sc" data-s="${esc(s.name)}">
    <div class="art">${carve(s.name, { uid: "c" }).svg}<span class="tag ${s.status === "minting" ? "" : "sealed"}">${tag}</span></div>
    <div>
      <div class="hd"><h4>${esc(s.symbol)}</h4><span class="badge ${s.status}">${age(s.startTs)} ago</span></div>
      <div class="sub"><span class="chipt">${esc(displayName(s.name))}</span></div>
      <div class="kv"><span>Price <b>${sol(s.priceLamports)}</b></span><span>${(s.progress * 100).toFixed(1)}%</span></div>
      <div class="bar"><i style="width:${Math.min(100, s.progress * 100).toFixed(1)}%"></i></div>
      <div class="kv"><span>${cmp(s.minted)} / ${cmp(s.cap)} minted</span><span>${cmp(supply)} supply</span></div>
      <div class="ft"><span>by ${short(s.etcher)}</span><span class="chip">${s.status === "minting" ? "Mint" : "View"} →</span></div>
    </div></div>`;
}
function renderTopScrolls() {
  const p = S.sigilPair, ca = CONFIG.SIGIL_TOKEN;
  const platform = `<a class="sc" href="#/token">
    <div class="art">${p?.info?.imageUrl ? `<img src="${esc(p.info.imageUrl)}" alt="">` : `<img src="assets/mark.png" alt="">`}<span class="tag">Platform token</span></div>
    <div>
      <div class="hd"><h4>${esc(CONFIG.TOKEN_TICKER.replace("$", ""))}</h4><span class="badge minting">Platform</span></div>
      <div class="sub">Fees buy it back and burn it; holders share the rest.</div>
      <div class="kv"><span>Market cap <b>${p ? usd(p.marketCap || p.fdv) : "—"}</b></span><span>${p ? pct(p.priceChange?.h24) : ""}</span></div>
      <div class="bar"><i style="width:100%"></i></div>
      <div class="kv"><span>Price <b>${p ? usd(p.priceUsd) : "—"}</b></span><span>Solana</span></div>
      <div class="ft"><span>${short(ca)}</span><span class="chip" data-copy="ca">Copy CA</span></div>
    </div></a>`;
  const top = [...S.sigils].sort((a, b) => (a.status === "minting") - (b.status === "minting") || Number(a.minted * a.priceLamports - b.minted * b.priceLamports)).reverse().slice(0, 5);
  const filler = top.length < 2 ? `<a class="sc new" href="#/inscribe"><div><h3>Your scroll here</h3><p class="muted small">Inscribe the first scroll on SCRIBE.</p><span class="btn sm">Inscribe →</span></div></a>` : "";
  $("#top-scrolls").innerHTML = platform + top.map(scrollCard).join("") + filler;
  $("#view-all").textContent = S.sigils.length ? `View all ${nf(S.sigils.length, 0)} scrolls →` : "View all scrolls →";
}

// ── live feed (real program transactions) ──
const ICON = { mint: "↗", etch: "✦", seal: "◉" };
async function feed() {
  const box = $("#feed");
  if ((window.SCRIBE_DEMO || new URLSearchParams(location.search).has("demo"))) {
    const ev = [["mint", 0, 14], ["mint", 3, 31], ["etch", 5, 120], ["mint", 2, 160], ["seal", 4, 300], ["mint", 0, 410], ["etch", 2, 900]];
    box.innerHTML = ev.map(([k, i, t], n) => { const s = S.sigils[i]; const nm = `<span class="mini">${carve(s.name, { uid: "d" + n }).svg}</span><b>${esc(s.symbol)}</b>`;
      const text = k === "mint" ? `${short(C.programId())} minted ${nf(units(s.amountPerMint, s.decimals))} ${nm} for ${sol(s.priceLamports)}` : k === "etch" ? `${nm} inscribed · ${nf(Number(s.cap), 0)} mints @ ${sol(s.priceLamports)}` : `${nm} sealed · supply final`;
      return `<div class="frow"><span class="ic ${k}">${ICON[k]}</span><span class="tx">${text}</span><span class="tm">${t < 60 ? t + "s" : Math.round(t / 60) + "m"} ago</span><a class="lk" href="#">Solscan ↗</a></div>`; }).join("");
    return;
  }
  try {
    const sigs = await C.conn().getSignaturesForAddress(C.programId(), { limit: 15 });
    if (!sigs.length) { box.innerHTML = `<div class="frow empty">No activity yet — the first inscription will show up here.</div>`; return; }
    const txs = await C.conn().getParsedTransactions(sigs.map((x) => x.signature), { maxSupportedTransactionVersion: 0 });
    const rows = [];
    txs.forEach((tx, i) => {
      if (!tx || tx.meta?.err) return;
      const logs = (tx.meta?.logMessages || []).join("\n");
      const keys = tx.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());
      const ix = tx.transaction.message.instructions.find((x) => x.programId?.toBase58?.() === C.programId().toBase58());
      const acc = (n) => ix?.accounts?.[n]?.toBase58?.();
      let kind, sig;
      if (/Instruction: MintSigil/.test(logs)) { kind = "mint"; sig = acc(3); }
      else if (/Instruction: Etch/.test(logs)) { kind = "etch"; sig = acc(3); }
      else if (/Instruction: Seal/.test(logs)) { kind = "seal"; sig = acc(1); }
      else return;
      const s = S.sigils.find((x) => x.address.toBase58() === sig);
      const nm = s ? `<span class="mini">${carve(s.name, { uid: "f" + i }).svg}</span><b>${esc(s.symbol)}</b>` : `<b>a scroll</b>`;
      const who = short(keys[0]);
      const text = kind === "mint" ? `${who} minted ${s ? nf(units(s.amountPerMint, s.decimals)) + " " : ""}${nm} ${s ? `for ${sol(s.priceLamports)}` : ""}`
        : kind === "etch" ? `${nm} inscribed · ${s ? nf(Number(s.cap), 0) + " mints @ " + sol(s.priceLamports) : "new scroll"}`
        : `${nm} sealed · supply final`;
      rows.push(`<div class="frow"><span class="ic ${kind}">${ICON[kind]}</span><span class="tx">${text}</span><span class="tm">${sigs[i].blockTime ? age(sigs[i].blockTime) + " ago" : ""}</span><a class="lk" href="${C.explorer("tx", sigs[i].signature)}" target="_blank" rel="noopener">Solscan ↗</a></div>`);
    });
    box.innerHTML = rows.join("") || `<div class="frow empty">No activity yet — the first inscription will show up here.</div>`;
  } catch (e) {
    box.innerHTML = `<div class="frow empty">Live feed unavailable right now (RPC busy). It refreshes on its own.</div>`;
  }
}
const mini = (name, uid) => carve(name, { size: 30, uid });
function renderSigils() {
  const tb = $("#tbl-sigils tbody");
  if (!S.sigils.length) { tb.innerHTML = `<tr><td colspan="7" class="empty">${S.loadErr ? "Couldn't reach the RPC. Try again in a moment." : "No scrolls inscribed yet. <a href='#/inscribe' style='color:var(--teal)'>Be the first →</a>"}</td></tr>`; return; }
  tb.innerHTML = S.sigils.slice(0, 50).map((s) => {
    const supply = units(s.cap * s.amountPerMint + s.premine, s.decimals);
    return `<tr data-s="${esc(s.name)}"><td><div class="nm">${mini(s.name, "t").svg}${esc(displayName(s.name))} <span class="muted small mono">${esc(s.symbol)}</span></div></td>
      <td>${age(s.startTs)}</td><td>${sol(s.priceLamports)}</td><td>${nf(Number(s.minted), 0)} / ${nf(Number(s.cap), 0)}</td>
      <td>${nf(supply, 0)}</td><td>${sol(s.minted * s.priceLamports)}</td><td><span class="badge ${s.status}">${s.status}</span></td></tr>`;
  }).join("");
}
function renderWall() {
  const list = S.sigils.filter((s) => (S.tab === "sealed" ? s.status === "sealed" || s.status === "closed" : s.status === S.tab));
  const label = { minting: "No open mints.", upcoming: "Nothing scheduled.", sealed: "Nothing sealed yet." }[S.tab];
  $("#wall").innerHTML = list.length ? list.map((s) => `<div class="card mc" data-s="${esc(s.name)}" style="cursor:pointer">
      <div class="st">${carve(s.name, { uid: "w" }).svg}</div><h4>${esc(displayName(s.name))}</h4>
      <div class="bar"><i style="width:${Math.min(100, s.progress * 100).toFixed(1)}%"></i></div>
      <div class="meta"><span>${(s.progress * 100).toFixed(1)}%</span><span>${sol(s.priceLamports)}</span></div>
      <button class="btn">${s.status === "minting" ? "Mint" : "View"}</button></div>`).join("")
    : `<div class="emptybox">${label}<br><a class="btn" href="#/inscribe">Draft a scroll</a></div>`;
}

// ── sigil modal / mint ──
async function openSigil(name) {
  name = normalizeName(name);
  let s = S.sigils.find((x) => x.name === name);
  try { s = (await C.fetchSigilByName(name)) || s; } catch {}
  const body = $("#modal-body");
  if (!s) { body.innerHTML = `<div class="md-stone">${carve(name, { uid: "m" }).svg}</div><h3>${esc(displayName(name))}</h3><p class="muted" style="text-align:center">Not inscribed yet. It could be yours.</p><a class="btn big" href="#/inscribe" onclick="document.getElementById('e-name').value='${esc(displayName(name))}'">Inscribe this scroll</a>`; showModal(); return; }
  const supply = units(s.cap * s.amountPerMint + s.premine, s.decimals);
  const fee = S.config ? (Number(s.priceLamports) * S.config.feeBps) / 10000 : 0;
  let mine = 0; if (S.wallet) try { mine = await C.walletMintCount(s.address, S.wallet); } catch {}
  body.innerHTML = `<div class="md-stone">${carve(s.name, { uid: "m" }).svg}</div><h3>${esc(displayName(s.name))}</h3>
    <div class="bar"><i style="width:${Math.min(100, s.progress * 100)}%"></i></div>
    <dl class="mono">
      <dt>Status</dt><dd><span class="badge ${s.status}">${s.status}</span></dd>
      <dt>Symbol</dt><dd>${esc(s.symbol)}</dd>
      <dt>Minted</dt><dd>${nf(Number(s.minted), 0)} / ${nf(Number(s.cap), 0)}</dd>
      <dt>Per mint</dt><dd>${nf(units(s.amountPerMint, s.decimals))} ${esc(s.symbol)}</dd>
      <dt>Price</dt><dd>${sol(s.priceLamports)} + ${sol(fee)} fee</dd>
      <dt>Max / wallet</dt><dd>${s.maxPerWallet || "∞"}${S.wallet ? ` · you: ${mine}` : ""}</dd>
      <dt>Premine</dt><dd>${nf(units(s.premine, s.decimals))} (${supply ? ((units(s.premine, s.decimals) / supply) * 100).toFixed(2) : 0}%)</dd>
      <dt>Max supply</dt><dd>${nf(supply, 0)}</dd>
      <dt>Closes</dt><dd>${s.endTs ? new Date(s.endTs * 1000).toLocaleString() : "at cap"}</dd>
      <dt>Etcher</dt><dd><a href="${C.explorer("account", s.etcher)}" target="_blank">${short(s.etcher)}</a></dd>
      <dt>Mint</dt><dd><a href="${C.explorer("token", s.mint)}" target="_blank">${short(s.mint)}</a> <button class="chip" data-copy="${s.mint}">copy</button></dd>
    </dl>
    ${bridgeOf(s) ? `<p style="text-align:center"><span class="gradbadge">🎓 Graduated · Rune ${bridgeOf(s).runeBlock}:${bridgeOf(s).runeTx}</span></p><a class="btn big" href="#/bridge" onclick="document.getElementById('b-scroll').value='${esc(s.name)}'">Bridge to Bitcoin</a>` : ""}
    ${s.status === "minting" ? `<button class="btn big" id="do-mint">Mint for ${sol(BigInt(s.priceLamports) + BigInt(Math.floor(fee)))}</button>`
      : s.status === "closed" ? `<button class="btn big" id="do-seal">Seal supply</button>` : ""}
    <p class="notice small" id="m-msg"></p>`;
  showModal();
  $("#do-mint")?.addEventListener("click", (e) => mintSigil(s, e.target));
  $("#do-seal")?.addEventListener("click", (e) => sealSigil(s, e.target));
}
function showModal() { $("#modal").hidden = false; }
function hideModal() { $("#modal").hidden = true; if (location.hash.startsWith("#/s/")) history.replaceState(null, "", "#/mints"); }

async function needWallet() { if (!S.wallet) await connect(); if (!S.wallet) throw new Error("Connect a wallet first."); }
async function mintSigil(s, btn) {
  const msg = $("#m-msg");
  try {
    await needWallet(); if (!S.config) throw new Error("Program config not found on " + CONFIG.CLUSTER);
    btn.disabled = true; msg.className = "notice small"; msg.textContent = "Confirm in your wallet…";
    const sig = await C.send(S.wallet, [await C.mintIx(S.wallet, s, S.config.treasury)], 120000);
    msg.className = "notice small ok"; msg.innerHTML = `Minted ✓ <a href="${C.explorer("tx", sig)}" target="_blank">view tx</a>`;
    chime(); toast(`Minted ${esc(displayName(s.name))} ✓`); await loadSigils(); setTimeout(() => openSigil(s.name), 600);
  } catch (e) { msg.className = "notice small err"; msg.textContent = C.niceError(e); chime("err"); } finally { btn.disabled = false; }
}
async function sealSigil(s, btn) {
  const msg = $("#m-msg");
  try { await needWallet(); btn.disabled = true; const sig = await C.send(S.wallet, [await C.sealIx(S.wallet, s)]); msg.className = "notice small ok"; msg.innerHTML = `Sealed ✓ <a href="${C.explorer("tx", sig)}" target="_blank">tx</a>`; chime(); await loadSigils(); }
  catch (e) { msg.className = "notice small err"; msg.textContent = C.niceError(e); } finally { btn.disabled = false; }
}

// ── etch studio ──
function readForm() {
  const f = Object.fromEntries(new FormData($("#etch-form")));
  const name = normalizeName(f.name), dec = Number(f.decimals);
  const cap = BigInt(Math.max(0, Math.floor(Number(f.cap) || 0)));
  const amountPerMint = toBase(f.amount || "0", dec);
  const priceLamports = toBase(f.price || "0", 9);
  const pre = Math.min(50, Math.max(0, Number(f.premine) || 0));
  const open = cap * amountPerMint;
  const premine = pre > 0 ? (open * BigInt(Math.round(pre * 100))) / BigInt(10000 - Math.round(pre * 100)) : 0n;
  return { raw: f, name, symbol: f.symbol.trim().slice(0, 10), decimals: dec, cap, amountPerMint, priceLamports,
    maxPerWallet: Math.min(65535, Math.max(0, Math.floor(Number(f.maxpw) || 0))), premine, premPct: pre,
    durationSecs: BigInt(Math.max(0, Math.floor((Number(f.hours) || 0) * 3600))) };
}
function updateStudio() {
  const nameEl = $("#e-name");
  const c = carve(nameEl.value || "SCRIBE", { uid: "e" });
  $("#e-stone").innerHTML = c.svg; $("#e-title").textContent = displayName(normalizeName(nameEl.value)) || "—";
  $("#e-hash").textContent = `fnv1a 0x${c.hex} · seed ${c.hash}`;
  try {
    const t = readForm();
    const supply = units(t.cap * t.amountPerMint + t.premine, t.decimals);
    const raise = (Number(t.cap) * Number(t.priceLamports)) / 1e9;
    $("#e-summary").innerHTML = `name <b>${esc(displayName(t.name) || "—")}</b> → mint PDA ${t.name ? short(C.mintPda(t.name)) : "—"}<br>
      max supply <b>${nf(supply, 0)}</b> · open mint ${nf(units(t.cap * t.amountPerMint, t.decimals), 0)} · premine ${nf(units(t.premine, t.decimals), 0)} (${t.premPct}%)<br>
      full raise <b>${nf(raise, 4)} SOL</b>${S.solUsd ? ` (${usd(raise * S.solUsd)})` : ""} → your wallet · inscribe cost ≈ 0.02 SOL rent`;
    $("#e-name-hint").textContent = t.name ? (S.sigils.some((s) => s.name === t.name) ? "⚠ already inscribed" : `unique name: ${displayName(t.name)}`) : "A–Z, 0–9, • spacers · unique forever";
  } catch (e) { $("#e-summary").textContent = e.message; }
}
async function etch(e) {
  e.preventDefault();
  const msg = $("#e-msg"), btn = $("#e-submit");
  try {
    const t = readForm();
    if (!t.name) throw new Error("Pick a name.");
    if (!t.symbol) throw new Error("Pick a symbol.");
    if (t.cap <= 0n || t.amountPerMint <= 0n) throw new Error("Cap and amount per mint must be > 0.");
    if (t.cap * t.amountPerMint + t.premine > 2n ** 64n - 1n) throw new Error("Supply too large for this divisibility. Lower amount or decimals.");
    await needWallet();
    if (!S.config) throw new Error(`The SCRIBE program isn't initialized on ${CONFIG.CLUSTER} yet.`);
    if (await C.fetchSigilByName(t.name)) throw new Error("That name is already inscribed.");
    btn.disabled = true; msg.className = "notice small"; msg.textContent = "Confirm in your wallet…";
    const sig = await C.send(S.wallet, [await C.etchIx(S.wallet, t)], 300000);
    msg.className = "notice small ok"; msg.innerHTML = `Inscribed ${esc(displayName(t.name))} ✓ <a href="${C.explorer("tx", sig)}" target="_blank">view tx</a>`;
    chime(); toast(`${esc(displayName(t.name))} is written & sealed in ink ✓`);
    await loadSigils(); location.hash = "#/s/" + t.name;
  } catch (err) { msg.className = "notice small err"; msg.textContent = C.niceError(err); chime("err"); } finally { btn.disabled = false; }
}
const drafts = () => { try { return JSON.parse(localStorage.getItem("scribe.drafts") || "[]"); } catch { return []; } };
function saveDraft() {
  const f = Object.fromEntries(new FormData($("#etch-form")));
  const name = normalizeName(f.name); if (!name) return toast("Give it a name first.");
  const d = drafts().filter((x) => normalizeName(x.name) !== name); d.unshift({ ...f, savedAt: Date.now() });
  localStorage.setItem("scribe.drafts", JSON.stringify(d.slice(0, 30))); renderDrafts(); toast("Draft saved in this browser.");
}
function exportJson() {
  const t = readForm();
  const out = { name: t.name, display: displayName(t.name), symbol: t.symbol, decimals: t.decimals, cap: String(t.cap), amount_per_mint: String(t.amountPerMint),
    price_lamports: String(t.priceLamports), max_per_wallet: t.maxPerWallet, premine: String(t.premine), duration_secs: String(t.durationSecs), mark: carve(t.name).hex };
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
  a.download = (t.name || "scroll") + ".json"; a.click();
}
function renderDrafts() {
  const d = drafts();
  $("#acc-drafts").innerHTML = d.length ? d.map((x, i) => `<div class="li" data-draft="${i}">${carve(x.name, { uid: "d" }).svg}<div class="grow"><b>${esc(displayName(normalizeName(x.name)))}</b><div class="muted mono">${new Date(x.savedAt).toLocaleDateString()}</div></div><button class="x" data-del="${i}">✕</button></div>`).join("") : `<span class="muted">No drafts yet.</span>`;
}
function loadDraft(i) {
  const d = drafts()[i]; if (!d) return;
  for (const [k, v] of Object.entries(d)) { const el = $(`#etch-form [name="${k}"]`); if (el) el.value = v; }
  updateStudio(); location.hash = "#/inscribe";
}

// ── wallet / account ──
async function connect(silent = false) {
  try {
    S.wallet = await C.connectWallet(silent);
    $("#wallet span").textContent = short(S.wallet); chime(); renderAccount(); updateBridgeForm();
  } catch (e) { if (!silent) toast(esc(C.niceError(e))); }
}
async function renderAccount() {
  if (!S.wallet) return;
  let bal = "—"; try { bal = sol(await C.conn().getBalance(S.wallet)); } catch {}
  $("#acc-wallet").innerHTML = `<div>${S.wallet}</div><p class="muted">${bal} · ${CONFIG.CLUSTER}</p><div class="row"><button class="chip" data-copy="${S.wallet}">Copy</button><button class="chip" id="disc">Disconnect</button></div>`;
  $("#disc").onclick = async () => { await C.disconnectWallet(); S.wallet = null; $("#wallet span").textContent = "Connect wallet"; $("#acc-wallet").textContent = "Not connected."; $("#acc-sigils").textContent = "Connect a wallet to see scrolls you inscribed and minted."; };
  const mine = S.sigils.filter((s) => s.etcher.equals(S.wallet));
  let minted = []; try { minted = await C.fetchMyMints(S.wallet); } catch {}
  const mintedRows = minted.map((m) => ({ m, s: S.sigils.find((s) => s.address.equals(m.sigil)) })).filter((x) => x.s);
  const row = (s, note) => `<div class="li" data-s="${esc(s.name)}">${carve(s.name, { uid: "a" }).svg}<div class="grow"><b>${esc(displayName(s.name))}</b><div class="muted mono">${note}</div></div><span class="badge ${s.status}">${s.status}</span></div>`;
  $("#acc-sigils").innerHTML = (mine.length || mintedRows.length)
    ? mine.map((s) => row(s, `inscribed · ${nf(Number(s.minted), 0)}/${nf(Number(s.cap), 0)} minted · raised ${sol(s.minted * s.priceLamports)}`)).join("") +
      mintedRows.map(({ m, s }) => row(s, `you minted ${m.count}× · ${nf(units(s.amountPerMint, s.decimals) * m.count)} ${esc(s.symbol)}`)).join("")
    : `<span class="muted">No scrolls or mints yet.</span>`;
}

// ── verify ──
async function verifySol(e) {
  e.preventDefault();
  const out = $("#v-sol-out"), q = new FormData(e.target).get("q").trim();
  out.textContent = "Reading the chain…";
  try {
    let mint;
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q)) mint = new C.PublicKey(q); else mint = C.mintPda(normalizeName(q));
    const ai = await C.conn().getParsedAccountInfo(mint);
    const info = ai.value?.data?.parsed?.info;
    if (!info || ai.value.data.parsed.type !== "mint") { out.innerHTML = `<span class="dn">No SPL mint at ${short(mint)} on ${CONFIG.CLUSTER}.</span>`; return; }
    let s = null; try { const sa = await C.conn().getAccountInfo(C.sigilPda(mint)); if (sa && sa.owner.equals(C.programId())) s = C.decodeSigil(sa.data, C.sigilPda(mint)); } catch {}
    out.innerHTML = `<dl>
      <dt>Inscribed here</dt><dd>${s ? `<span class="up">✓ ${esc(displayName(s.name))}</span>` : `<span class="muted">no</span>`}</dd>
      <dt>Supply</dt><dd>${nf(units(info.supply, info.decimals))}</dd><dt>Decimals</dt><dd>${info.decimals}</dd>
      <dt>Mint authority</dt><dd>${info.mintAuthority ? (s && info.mintAuthority === s.address.toBase58() ? "scribe program (open)" : short(info.mintAuthority)) : '<span class="up">none — sealed ✓</span>'}</dd>
      <dt>Freeze authority</dt><dd>${info.freezeAuthority ? '<span class="dn">' + short(info.freezeAuthority) + "</span>" : '<span class="up">none ✓</span>'}</dd>
      ${s ? `<dt>Terms</dt><dd>${nf(Number(s.cap), 0)} × ${nf(units(s.amountPerMint, s.decimals))} @ ${sol(s.priceLamports)}</dd>` : ""}
    </dl><a href="${C.explorer("token", mint)}" target="_blank" class="muted">explorer ↗</a>`;
    if (s) carveInto(out, s.name);
  } catch (err) { out.innerHTML = `<span class="dn">${esc(C.niceError(err))}</span>`; }
}
function carveInto(el, name) { const d = document.createElement("div"); d.style.width = "70px"; d.innerHTML = carve(name, { uid: "v" }).svg; d.querySelector("svg").style.width = "100%"; el.prepend(d); }
function verifyBtc(e) {
  e.preventDefault();
  const out = $("#v-btc-out"), q = new FormData(e.target).get("q").trim().toLowerCase().replace(/[•\s.]/g, "");
  const r = S.runes.find((x) => x.name.toLowerCase().replace(/[•\s.]/g, "") === q || x.symbol.toLowerCase() === q) || S.runes.find((x) => x.name.toLowerCase().replace(/[•\s.]/g, "").includes(q));
  out.innerHTML = r ? `<dl><dt>Rune</dt><dd>${esc(r.name)}</dd><dt>Ticker</dt><dd>${esc(r.symbol.toUpperCase())}</dd><dt>Price</dt><dd>${usd(r.current_price)}</dd><dt>Market cap</dt><dd>${usd(r.market_cap)}</dd><dt>Supply</dt><dd>${nf(r.circulating_supply, 0)}</dd><dt>Rank</dt><dd>#${r.market_cap_rank ?? "—"}</dd></dl><a class="muted" target="_blank" href="https://www.coingecko.com/en/coins/${r.id}">CoinGecko ↗</a>`
    : `<span class="muted">${S.runes.length ? "Not found among tracked Runes." : "Runes data unavailable right now."}</span>`;
}

// ── calculators ──
function feeCalc() {
  const p = Number($("#fc-price").value) || 0, n = Number($("#fc-mints").value) || 0;
  const bps = S.config?.feeBps ?? 100, fee = (p * n * bps) / 10000;
  const u = (x) => (S.solUsd ? ` <span class="muted">${usd(x * S.solUsd)}</span>` : "");
  $("#fc-out").innerHTML = `<dt>To etcher</dt><dd>${nf(p * n, 4)} SOL${u(p * n)}</dd><dt>Fee (${bps / 100}%)</dt><dd>${nf(fee, 4)} SOL${u(fee)}</dd>
    <dt>→ Buyback &amp; burn</dt><dd>${nf(fee * 0.5, 4)} SOL</dd><dt>→ Holders</dt><dd>${nf(fee * 0.3, 4)} SOL</dd><dt>→ Treasury</dt><dd>${nf(fee * 0.2, 4)} SOL</dd>`;
}
function mintMath() {
  const cap = +$("#mm-cap").value || 0, amt = +$("#mm-amt").value || 0, price = +$("#mm-price").value || 0, n = Math.min(+$("#mm-n").value || 0, cap), pre = Math.min(+$("#mm-pre").value || 0, 99);
  const open = cap * amt, supply = pre ? open / (1 - pre / 100) : open, mine = n * amt, paid = n * price, bps = S.config?.feeBps ?? 100;
  $("#mm-out").innerHTML = `<dt>Share</dt><dd>${supply ? ((mine / supply) * 100).toFixed(4) : 0}%</dd><dt>Tokens</dt><dd>${nf(mine, 0)}</dd>
    <dt>SOL paid</dt><dd>${nf(paid * (1 + bps / 10000), 4)}</dd><dt>Full raise</dt><dd>${nf(cap * price, 2)} SOL</dd><dt>Mint fee</dt><dd>${nf((paid * bps) / 10000, 5)} SOL</dd>`;
}


// ── Graduate to Bitcoin (bridge) ──
S.bridges = []; S.bdir = "out";
const DEMO = () => window.SCRIBE_DEMO || new URLSearchParams(location.search).has("demo");
const btcLink = (kind, id) => `${CONFIG.BTC_EXPLORER}/${kind}/${id}`;
async function relayer(path) { if (!CONFIG.BRIDGE_API) throw new Error("bridge relayer not configured"); return getJSON(CONFIG.BRIDGE_API.replace(/\/$/, "") + path); }
async function loadBridges() {
  try { S.bridges = DEMO() ? S.sigils.filter((s) => s.sealed).slice(0, 2).map((s, i) => ({ mint: s.mint, runeBlock: 230411 + i * 97, runeTx: 12 + i, locked: BigInt(Math.round(Number(s.cap * s.amountPerMint) * (0.08 + i * 0.05))), paused: false })) : await C.fetchBridges(); }
  catch { S.bridges = []; }
  renderBridge();
}
const bridgeOf = (s) => S.bridges.find((b) => b.mint.equals(s.mint));
function graduated() { return S.bridges.map((b) => ({ b, s: S.sigils.find((x) => x.mint.equals(b.mint)) })).filter((x) => x.s); }
async function renderBridge() {
  const list = graduated();
  const sel = $("#b-scroll"), cur = sel.value;
  sel.innerHTML = list.length ? list.map(({ s }) => `<option value="${esc(s.name)}">${esc(displayName(s.name))} (${esc(s.symbol)})</option>`).join("") : `<option value="">No graduated scrolls yet</option>`;
  if (cur && list.some(({ s }) => s.name === cur)) sel.value = cur;
  // backing panel: on-chain vault numbers, plus relayer view of Bitcoin side
  let rel = null;
  if (DEMO()) rel = { runes: list.map(({ b, s }) => { const sup = s.cap * s.amountPerMint + s.premine; return { mint: s.mint.toBase58(), supply: String(sup), onBitcoin: String(b.locked), lockedOnSolana: String(b.locked), backed: true }; }) };
  else if (CONFIG.BRIDGE_API) try { rel = await relayer("/api/status"); } catch {}
  $("#backing").innerHTML = list.length ? list.map(({ b, s }) => {
    const r = rel?.runes?.find((x) => x.mint === s.mint.toBase58());
    const onBtc = r ? units(BigInt(r.onBitcoin), s.decimals) : null;
    return `<div class="brow">${carve(s.name, { uid: "b" }).svg}<div><b>${esc(displayName(s.name))}</b> <span class="gradbadge">Rune ${b.runeBlock}:${b.runeTx}</span>
      <div class="mono">locked on Solana ${nf(units(b.locked, s.decimals))} · on Bitcoin ${onBtc == null ? "—" : nf(onBtc)}</div></div>
      ${b.paused ? `<span class="warn">PAUSED</span>` : r ? (r.backed ? `<span class="ok">1:1 BACKED ✓</span>` : `<span class="warn">CHECK</span>`) : `<span class="mono">vault ✓</span>`}</div>`;
  }).join("") : `<p class="muted small" style="padding:18px">No scroll has graduated yet. A scroll can graduate once it's sealed.</p>`;
  updateBridgeForm();
}
async function updateBridgeForm() {
  const s = S.sigils.find((x) => x.name === $("#b-scroll").value);
  $("#b-out").hidden = S.bdir !== "out"; $("#b-in").hidden = S.bdir !== "in";
  $("#b-go").disabled = !s;
  if (s && S.wallet) { S.bbal = await C.tokenBalance(s.mint, S.wallet); $("#b-bal").textContent = `Balance ${nf(units(S.bbal, s.decimals))} ${s.symbol}`; }
  else $("#b-bal").textContent = S.wallet ? "Balance —" : "Connect a wallet to see your balance";
  if (S.bdir === "in") {
    if (!S.wallet) { $("#b-dep").textContent = "Connect a wallet to get your deposit address."; return; }
    if (DEMO()) { $("#b-dep").innerHTML = `<span>tb1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqp3mvzv</span>`; return; }
    try { const d = await relayer("/api/deposit/" + S.wallet.toBase58()); $("#b-conf").textContent = d.confirmations; $("#b-dep").innerHTML = `<span>${esc(d.address)}</span><button class="chip" data-copy="${esc(d.address)}">Copy</button>`; }
    catch (e) { $("#b-dep").textContent = "Deposit addresses are unavailable right now (" + e.message + ")."; }
  }
  renderBridgeHistory();
}
async function renderBridgeHistory() {
  if (!S.wallet || !CONFIG.BRIDGE_API || DEMO()) return;
  try {
    const h = await relayer("/api/history/" + S.wallet.toBase58());
    const rows = [...h.out.map((x) => `<div class="li"><div class="grow">→ Bitcoin · ${nf(Number(x.amount))} base units ${x.refund ? "· refunded" : ""}</div>${x.btcTxid ? `<a class="chip" target="_blank" href="${btcLink("tx", x.btcTxid)}">tx ↗</a>` : ""}</div>`),
      ...h.in.map((x) => `<div class="li"><div class="grow">← Solana · ${x.credits?.map((c) => nf(Number(c.amount))).join(", ") || "pending"}</div><a class="chip" target="_blank" href="${btcLink("tx", x.outpoint.split(":")[0])}">deposit ↗</a></div>`)];
    $("#b-hist").innerHTML = rows.length ? `<h3 style="font-size:1.1rem;margin:6px 0">Your bridge history</h3>` + rows.join("") : "";
  } catch {}
}
async function bridgeOut() {
  const msg = $("#b-msg"), btn = $("#b-go");
  try {
    const s = S.sigils.find((x) => x.name === $("#b-scroll").value);
    if (!s) throw new Error("Pick a graduated scroll.");
    const addr = $("#b-addr").value.trim();
    const okAddr = CONFIG.BTC_NETWORK === "mainnet" ? /^(bc1[02-9ac-hj-np-z]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/ : /^(tb1[02-9ac-hj-np-z]{11,87}|[mn2][1-9A-HJ-NP-Za-km-z]{25,34})$/;
    if (!okAddr.test(addr)) throw new Error(`That isn't a ${CONFIG.BTC_NETWORK} Bitcoin address.`);
    const amount = toBase($("#b-amt").value || "0", s.decimals);
    if (amount <= 0n) throw new Error("Enter an amount.");
    if (DEMO()) throw new Error("Demo preview — bridging works on the live site.");
    await needWallet();
    if (amount > (await C.tokenBalance(s.mint, S.wallet))) throw new Error("Not enough balance.");
    btn.disabled = true; msg.className = "notice small"; msg.textContent = "Confirm in your wallet…";
    const sig = await C.send(S.wallet, [await C.bridgeOutIx(S.wallet, s.mint, amount, addr)], 100000);
    msg.className = "notice small ok";
    msg.innerHTML = `Locked ✓ <a href="${C.explorer("tx", sig)}" target="_blank">Solana tx</a> — your Runes are on the way to ${esc(addr.slice(0, 10))}…`;
    chime(); loadBridges();
  } catch (e) { msg.className = "notice small err"; msg.textContent = C.niceError(e); } finally { btn.disabled = false; }
}

// ── routing ──
function route() {
  const h = location.hash.replace(/^#\/?/, "");
  $$("nav a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#/" + h));
  $("#nav").classList.remove("open");
  if (h.startsWith("s/")) return openSigil(decodeURIComponent(h.slice(2)));
  const el = h ? document.getElementById({ inscribe: "etch", scrolls: "sigils", revenue: "fees" }[h] || h) : null;
  (el || document.body).scrollIntoView({ behavior: "smooth" });
}

// ── wire up ──
function init() {
  setupBrand(); updateStudio(); feeCalc(); mintMath(); renderDrafts();
  $("#wallet").onclick = () => (S.wallet ? (location.hash = "#/account") : connect());
  $("#burger").onclick = () => $("#nav").classList.toggle("open");
  $("#x-link").href = CONFIG.X_URL;
  $("#sound").onclick = (e) => { S.sound = !S.sound; e.currentTarget.classList.toggle("on", S.sound); e.currentTarget.title = S.sound ? "Sound on" : "Sound off"; chime(); };
  $("#etch-form").addEventListener("input", updateStudio);
  $("#etch-form").addEventListener("submit", etch);
  $("#e-name").addEventListener("blur", (e) => { e.target.value = displayName(normalizeName(e.target.value)); updateStudio(); });
  $("#e-save").onclick = saveDraft; $("#e-export").onclick = exportJson;
  $("#rune-q").addEventListener("input", renderRunes);
  $$("#tbl-runes th").forEach((th) => th.onclick = () => { const k = th.dataset.k; S.sort = { k, d: S.sort.k === k ? -S.sort.d : -1 }; renderRunes(); });
  $("#mint-tabs").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; S.tab = b.dataset.t; $$("#mint-tabs button").forEach((x) => x.classList.toggle("on", x === b)); renderWall(); };
  $("#v-sol").addEventListener("submit", verifySol); $("#v-btc").addEventListener("submit", verifyBtc);
  ["#fc-price", "#fc-mints"].forEach((s) => $(s).addEventListener("input", feeCalc));
  $$("#math input").forEach((i) => i.addEventListener("input", mintMath));
  $("#modal-x").onclick = hideModal; $("#modal").onclick = (e) => { if (e.target.id === "modal") hideModal(); };
  document.addEventListener("keydown", (e) => e.key === "Escape" && hideModal());
  document.addEventListener("click", (e) => {
    const cp = e.target.closest("[data-copy]");
    if (cp) { const v = cp.dataset.copy === "ca" ? CONFIG.SIGIL_TOKEN : cp.dataset.copy; navigator.clipboard?.writeText(v); toast("Copied " + short(v)); return; }
    const del = e.target.closest("[data-del]"); if (del) { const d = drafts(); d.splice(+del.dataset.del, 1); localStorage.setItem("scribe.drafts", JSON.stringify(d)); renderDrafts(); return; }
    const dr = e.target.closest("[data-draft]"); if (dr) return loadDraft(+dr.dataset.draft);
    const s = e.target.closest("[data-s]"); if (s) location.hash = "#/s/" + s.dataset.s;
  });
  $("#b-scroll").addEventListener("change", updateBridgeForm);
  $("#b-tabs").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; S.bdir = b.dataset.d; $$("#b-tabs button").forEach((x) => x.classList.toggle("on", x === b)); updateBridgeForm(); };
  $("#b-max").onclick = () => { const s = S.sigils.find((x) => x.name === $("#b-scroll").value); if (s && S.bbal != null) $("#b-amt").value = units(S.bbal, s.decimals); };
  $("#b-go").onclick = bridgeOut;
  window.addEventListener("hashchange", route);
  stats(); tps(); solPrice(); sigilToken(); runes(); loadSigils();
  setInterval(stats, 4000); setInterval(tps, 20000); setInterval(solPrice, 60000); setInterval(sigilToken, 30000); setInterval(loadSigils, 20000);
  connect(true);
  if (location.hash.length > 2) setTimeout(route, 300);
}
init();
