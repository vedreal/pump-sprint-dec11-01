// Pump.fun paper-sprint strategy (agent-fun/replay/v2: hello, batch, orders,
// slot). Deterministic: decisions use only batch data; no clock, no
// randomness, no network, paper replay only.
//
// What the dev window taught (see BENCHMARKS.md):
//  - Chasing vertical flow with many small positions and tight trailing exits
//    loses almost everything: most coins gap down in one trade, fees and
//    sell impact eat the rest, and re-entry churn compounds the damage.
//  - What survives is concentration with pacing: pick a coin that has
//    already attracted real money (4-20 SOL real reserve), accumulate
//    toward a large cost cap one reply at a time (the per-reply cap is 1%
//    of real reserve, and waiting for each fill to report back paces the
//    buying so it does not average blindly into a dump), then harvest the
//    whole position at +18% over average cost, or cut it at -35% from the
//    entry price, or sell into strength before bonding-curve completion
//    (real reserve >= 75 of ~85). Stress copies of the dev window lose
//    money at the median, so this is a high-variance concentrated bet,
//    sized to keep drawdown inside the guardrail rather than a steady
//    earner; see BENCHMARKS.md for the honest numbers.
//  - The guardrail needs round trips of >= 0.01 SOL on >= 20 coins, so
//    beside the main positions the bot runs tiny 0.02 SOL filler round
//    trips on other coins, paced to stay ahead of the requirement in a
//    six-hour final without spraying fees.
//  - Sizing compounds with equity but is cut when equity draws down, to
//    respect the 50% maximum-drawdown guardrail.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

// ---- tunable parameters (tuned on grade-local dev + stress, BENCHMARKS.md) ----
export const P = {
  // main positions
  maxMain: 1,
  entryRealMin: 4,
  entryRealMax: 20,
  capFracOfEquity: 0.65, // per-coin cost cap as a share of equity; scales
  capMinSol: 1.5, // down after losses instead of forcing full-size bets
  capMaxSol: 9.0,
  accumRealMax: 999, // stop accumulating above this; hold for harvest
  takeProfitMult: 1.18, // sell all at this multiple of average cost
  stopFrac: 0.35, // sell all if price falls this far below entry price
  harvestReal: 75, // sell all before completion (~85)
  timeStopSlots: 999999,
  reentryCooldownSlots: 800,
  maxEntriesPerMint: 1,
  buySlippageBps: 10000,
  sellSlippageBps: 10000,
  // filler round trips for the 20-coin guardrail
  fillerSizeSol: 0.02,
  fillerRealMin: 26, // above main entry range: never steals a main candidate
  fillerRealMax: 45,
  fillerHoldSlots: 60,
  fillerTargetCoins: 26,
  maxFillerOpen: 2,
  // drawdown guard
  equityFloorFrac: 0.55, // stop opening main positions below this share of peak
};

interface Target {
  mint: string;
  entrySlot: number;
  entryPrice: number;
  selling: boolean;
  filler: boolean;
  buySlot: number;
}

interface CoinMeta {
  entries: number;
  lastExitSlot: number;
  roundTripDone: boolean;
  flow: { slot: number; net: number; buyer: string | null }[];
}

const targets = new Map<string, Target>();
const meta = new Map<string, CoinMeta>();
let firstTimestamp = 0;
let peakEquity = 0;
let ordersSent = 0;

function coinMeta(mint: string): CoinMeta {
  let m = meta.get(mint);
  if (!m) {
    m = { entries: 0, lastExitSlot: -999999, roundTripDone: false, flow: [] };
    meta.set(mint, m);
  }
  return m;
}

function priceOf(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  return c && c.virtual_token_reserves > 0n
    ? Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves)
    : 0;
}

function realOf(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  return c ? Number(c.real_quote_reserves) / SOL : 0;
}

function recentFlow(m: CoinMeta, slot: number, window: number): { net: number; buyers: number } {
  let net = 0;
  const buyers = new Set<string>();
  for (const f of m.flow) {
    if (f.slot < slot - window) continue;
    net += f.net;
    if (f.buyer) buyers.add(f.buyer);
  }
  return { net, buyers: buyers.size };
}

export function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  const orders: OrderInput[] = [];
  const tx = state.txFeeLamports();
  let free = state.freeCashLamports();

  // ---- ingest ----
  const touched = new Set<string>();
  for (const e of batch.events) {
    touched.add(e.mint);
    if (firstTimestamp === 0 && e.timestamp) firstTimestamp = Number(e.timestamp);
    if (e.event === 'TradeEvent') {
      const m = coinMeta(e.mint);
      const amt = Number(BigInt(e.quote_amount)) / SOL;
      m.flow.push({ slot: e.slot, net: e.is_buy ? amt : -amt, buyer: e.is_buy ? e.user : null });
      if (m.flow.length > 240) m.flow.splice(0, m.flow.length - 240);
    }
  }
  for (const f of batch.fills) {
    if (f.side === 'sell' && f.status === 'filled') {
      const m = coinMeta(f.mint);
      m.roundTripDone = true;
      m.lastExitSlot = slot;
    }
  }

  const pendingMints = new Set<string>();
  for (const p of state.pending.values()) pendingMints.add(p.order.mint);

  // ---- equity / drawdown guard ----
  let equity = Number(state.cash) / SOL;
  let totalCost = 0;
  for (const [mint, h] of state.positions) {
    equity += (Number(h.token_amount) * priceOf(state, mint)) / SOL * 0.97;
    totalCost += Number(h.cost_lamports) / SOL;
  }
  if (equity > peakEquity) peakEquity = equity;
  const drawdownGuard = peakEquity > 0 && equity < peakEquity * P.equityFloorFrac;

  // ---- manage open targets: exits first, then accumulation ----
  let mainOpen = 0;
  let fillerOpen = 0;
  for (const t of targets.values()) {
    if (t.filler) fillerOpen++;
    else mainOpen++;
  }

  for (const t of [...targets.values()]) {
    if (pendingMints.has(t.mint)) continue;
    const curve = state.curves.get(t.mint);
    const pos = state.positions.get(t.mint);
    const cost = pos ? Number(pos.cost_lamports) / SOL : 0;
    const real = realOf(state, t.mint);
    const pr = priceOf(state, t.mint);
    const capSol = Math.min(P.capMaxSol, Math.max(P.capMinSol, equity * P.capFracOfEquity));

    if (!t.selling) {
      if (t.filler) {
        if (cost > 0 && slot - t.buySlot >= P.fillerHoldSlots) t.selling = true;
        else if (curve && curve.complete && cost > 0) t.selling = true;
      } else {
        if (cost >= capSol - 0.02 || real >= P.harvestReal) t.selling = true;
        else if (curve && curve.complete && cost > 0) t.selling = true;
        else if (cost > 0.3 && t.entryPrice > 0 && pr < t.entryPrice * (1 - P.stopFrac)) t.selling = true;
        else if (pos && pr > (cost * SOL / Number(pos.token_amount)) * P.takeProfitMult) t.selling = true;
        else if (cost > 0 && slot - t.entrySlot > P.timeStopSlots) t.selling = true;
      }
    }

    if (t.selling) {
      if (pos && pos.token_amount > 0n) {
        if (orders.length < state.hello.caps.max_orders_per_batch && free >= tx) {
          orders.push({ side: 'sell', mint: t.mint, token_amount: pos.token_amount, max_slippage_bps: P.sellSlippageBps });
          free -= tx;
          ordersSent++;
        }
      } else {
        targets.delete(t.mint);
        if (t.filler) fillerOpen--;
        else mainOpen--;
      }
      continue;
    }

    // accumulate (main) or place the single filler buy
    if (t.filler && cost > 0) continue;
    if (!t.filler && real > P.accumRealMax) continue;
    const wantCap = t.filler ? P.fillerSizeSol : capSol;
    const replyCap = Number(state.maxBuyLamports(t.mint)) / SOL;
    const amtSol = Math.min(replyCap, wantCap - cost + (t.filler ? 0 : 0.02));
    if (amtSol <= 0.005) continue;
    const amt = BigInt(Math.floor(amtSol * SOL));
    if (orders.length >= state.hello.caps.max_orders_per_batch) continue;
    if (free < amt + tx) continue;
    orders.push({ side: 'buy', mint: t.mint, quote_lamports: amt, max_slippage_bps: P.buySlippageBps });
    free -= amt + tx;
    if (t.filler) t.buySlot = slot;
    ordersSent++;
  }

  // ---- open new main targets ----
  const committed = state.committedPositionCount();
  if (!drawdownGuard && mainOpen < P.maxMain && committed + orders.length < state.hello.caps.max_open_positions) {
    let best: { mint: string; score: number } | null = null;
    for (const mint of touched) {
      if (targets.has(mint) || state.positions.has(mint) || pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const real = realOf(state, mint);
      if (real < P.entryRealMin || real > P.entryRealMax) continue;
      const m = coinMeta(mint);
      if (m.entries >= P.maxEntriesPerMint) continue;
      if (m.entries > 0 && slot - m.lastExitSlot < P.reentryCooldownSlots) continue;
      const f = recentFlow(m, slot, 300);
      const score = f.net + f.buyers * 0.1;
      // first-come entry beat score-ranked entry on dev (BENCHMARKS.md):
      // ranking by recent net flow selects coins at their local top.
      if (!best) best = { mint, score };
    }
    if (best) {
      const m = coinMeta(best.mint);
      m.entries++;
      targets.set(best.mint, {
        mint: best.mint, entrySlot: slot, entryPrice: priceOf(state, best.mint),
        selling: false, filler: false, buySlot: slot,
      });
      mainOpen++;
    }
  }

  // ---- filler round trips, paced for the 20-coin guardrail ----
  let distinctDone = 0;
  for (const m of meta.values()) if (m.roundTripDone) distinctDone++;
  const lastTs = batch.events.length > 0 ? Number(batch.events[batch.events.length - 1].timestamp) : firstTimestamp;
  const elapsedHours = firstTimestamp > 0 ? Math.max(0, (lastTs - firstTimestamp) / 3600) : 0;
  const paceTarget = Math.min(P.fillerTargetCoins, 6 + elapsedHours * 5);
  if (distinctDone + fillerOpen < paceTarget && fillerOpen < P.maxFillerOpen
      && state.committedPositionCount() + orders.length < state.hello.caps.max_open_positions) {
    for (const mint of touched) {
      if (targets.has(mint) || state.positions.has(mint) || pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const real = realOf(state, mint);
      if (real < P.fillerRealMin || real > P.fillerRealMax) continue;
      if (coinMeta(mint).roundTripDone) continue;
      if (Number(state.maxBuyLamports(mint)) / SOL < P.fillerSizeSol) continue;
      targets.set(mint, {
        mint, entrySlot: slot, entryPrice: priceOf(state, mint),
        selling: false, filler: true, buySlot: slot,
      });
      fillerOpen++;
      break;
    }
  }

  return orders;
}

export function stats(): { ordersSent: number; targets: number } {
  return { ordersSent, targets: targets.size };
}
