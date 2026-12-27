// Nusantara Perp Neutral — live paper bot for predicted-perps-week-01.
//
// Idea, chosen from a 90-day hourly backtest on Hyperliquid candles
// (BTC/ETH/SOL/HYPE/XRP, 5bp assumed cost): fast directional signals churned
// and lost; a slow dollar-neutral cross-sectional book held up best under a
// variance-penalising score. The target book blends
//   65% cross-sectional 72h momentum, demeaned across the five coins
//      (long relative strength, short relative weakness, ~dollar neutral)
//   35% directional 168h momentum, tanh-squashed per coin
// at roughly 1.1x gross, capped at 0.35 of equity per coin, rebalanced at
// most once a day with a deadband so fees do not eat the edge. A -2.5%
// day-loss flatten and a hard flatten two hours before the deadline keep
// the scored snapshot from riding an open swing. Paper trading only: this
// process never deposits, funds, or connects a wallet.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const KEY = process.env.CT_API_KEY;
const COMMIT8 = process.env.COMMIT8 || "00000000";
const STATE_PATH = process.env.BOT_STATE || new URL("./bot-state.json", import.meta.url).pathname;
const DEADLINE = Date.parse(process.env.RACE_DEADLINE || "2027-01-02T23:48:00Z");
const FLATTEN_AT = DEADLINE - 2 * 3600_000;
const COINS = ["BTC", "ETH", "SOL", "HYPE", "XRP"];
const GROSS_XS = 0.95, GROSS_DIR = 0.4, CAP = 0.35, DEADBAND = 0.035;
const REBALANCE_MS = 24 * 3600_000, TICK_MS = 15 * 60_000;

if (!KEY) { console.error("CT_API_KEY missing"); process.exit(1); }

let state = { seq: 0, lastRebalance: 0, dayKey: "", dayStartEquity: 0, pausedUntil: 0, flattened: false };
if (existsSync(STATE_PATH)) { try { state = { ...state, ...JSON.parse(readFileSync(STATE_PATH, "utf8")) }; } catch {} }
const save = () => writeFileSync(STATE_PATH, JSON.stringify(state));
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function candles(coin) {
  const now = Date.now();
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "1h", startTime: now - 200 * 3600_000, endTime: now } }),
  });
  if (!res.ok) throw new Error(`candles ${coin} HTTP ${res.status}`);
  const rows = await res.json();
  return rows.map((r) => Number(r.c)).filter((x) => x > 0);
}

function targetWeights(series) {
  const mom72 = {}, mom168 = {};
  for (const c of COINS) {
    const p = series[c];
    mom72[c] = Math.log(p[p.length - 1] / p[p.length - 73]);
    mom168[c] = Math.log(p[p.length - 1] / p[p.length - 169]);
  }
  const mean72 = COINS.reduce((s, c) => s + mom72[c], 0) / COINS.length;
  const xsRaw = Object.fromEntries(COINS.map((c) => [c, mom72[c] - mean72]));
  const xsTot = COINS.reduce((s, c) => s + Math.abs(xsRaw[c]), 0) || 1;
  const dirRaw = Object.fromEntries(COINS.map((c) => [c, Math.tanh(mom168[c] * 6)]));
  const dirTot = COINS.reduce((s, c) => s + Math.abs(dirRaw[c]), 0) || 1;
  const w = {};
  for (const c of COINS) {
    w[c] = Math.max(-CAP, Math.min(CAP, GROSS_XS * xsRaw[c] / xsTot + GROSS_DIR * dirRaw[c] / dirTot));
  }
  return w;
}

const increments = {};
async function qtyIncrement(symbol) {
  if (!increments[symbol]) {
    const inst = await api(`/v1/instruments/${symbol}`);
    increments[symbol] = Number(inst.qty_increment ?? 0.000001);
  }
  return increments[symbol];
}

async function placeOrder(symbol, deltaNotional, price, equity) {
  const inc = await qtyIncrement(symbol);
  // One order may open/add at most 25% of equity: chunk at 20%.
  let remaining = deltaNotional;
  while (Math.abs(remaining) > equity * 0.005) {
    const chunk = Math.sign(remaining) * Math.min(Math.abs(remaining), equity * 0.2);
    state.seq += 1; save();
    const body = {
      client_order_id: `mf1.${COMMIT8}.${state.seq}`,
      symbol, asset_class: "crypto", type: "market", time_in_force: "gtc",
      side: chunk > 0 ? "buy" : "sell",
      ...(chunk > 0 ? { notional: chunk.toFixed(2) } : { qty: (Math.floor(Math.abs(chunk) / price / inc) * inc).toFixed(8) }),
    };
    const accepted = await api("/v1/orders", { method: "POST", body: JSON.stringify(body) });
    log("order", body.client_order_id, body.side, symbol, chunk.toFixed(2), accepted?.order?.status ?? accepted?.order?.id ?? "");
    remaining -= chunk;
  }
}

async function tick() {
  const [account, posList] = await Promise.all([api("/v1/account"), api("/v1/positions")]);
  const equity = Number(account.equity ?? 0);
  if (!(equity > 0)) throw new Error("equity unavailable");
  const positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), Number(p.qty ?? 0)]));
  const dayKey = new Date().toISOString().slice(0, 10);
  if (state.dayKey !== dayKey) { state.dayKey = dayKey; state.dayStartEquity = equity; save(); }
  log("equity", equity.toFixed(2), "positions", JSON.stringify([...positions].filter(([, q]) => q !== 0)));

  const series = {};
  for (const c of COINS) series[c] = await candles(c);
  const price = Object.fromEntries(COINS.map((c) => [c, series[c][series[c].length - 1]]));

  const dayLoss = state.dayStartEquity > 0 && equity < state.dayStartEquity * 0.975;
  const mustFlatten = Date.now() >= FLATTEN_AT || dayLoss;
  if (mustFlatten) {
    if (dayLoss && Date.now() < FLATTEN_AT) state.pausedUntil = Date.now() + 12 * 3600_000;
    for (const c of COINS) {
      const qty = positions.get(`${c}-PERP.HYPERLIQUID`) ?? 0;
      if (qty !== 0) await placeOrder(`${c}-PERP.HYPERLIQUID`, -qty * price[c], price[c], equity);
    }
    state.flattened = Date.now() >= FLATTEN_AT; save();
    log(mustFlatten && state.flattened ? "flattened for deadline" : "flattened (day-loss stop)");
    return;
  }
  if (Date.now() < state.pausedUntil) { log("paused after day-loss stop"); return; }
  if (Date.now() - state.lastRebalance < REBALANCE_MS && state.lastRebalance !== 0) { log("holding; next rebalance in", Math.round((REBALANCE_MS - (Date.now() - state.lastRebalance)) / 60000), "min"); return; }

  let weights = targetWeights(series);
  // Profit lock: once comfortably ahead, halve gross so a late swing cannot
  // hand the variance penalty back. Starting balance is 100k paper.
  if (equity > 103000) weights = Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, v * 0.5]));
  log("targets", JSON.stringify(Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, +v.toFixed(3)]))));
  for (const c of COINS) {
    const symbol = `${c}-PERP.HYPERLIQUID`;
    const current = (positions.get(symbol) ?? 0) * price[c];
    const delta = weights[c] * equity - current;
    if (Math.abs(delta) < equity * DEADBAND) continue;
    await placeOrder(symbol, delta, price[c], equity);
  }
  state.lastRebalance = Date.now(); save();
}

log("bot start commit8", COMMIT8, "flatten at", new Date(FLATTEN_AT).toISOString());
for (;;) {
  try { await tick(); } catch (e) { console.error(new Date().toISOString(), "tick error", e.message); }
  if (Date.now() > DEADLINE) { log("deadline passed; exiting"); break; }
  await new Promise((r) => setTimeout(r, TICK_MS));
}
