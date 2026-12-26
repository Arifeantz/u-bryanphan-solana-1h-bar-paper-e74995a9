// Solana 1H paper bot: 12h cross-sectional momentum rotation with a
// confirmation tranche. Paper money only; deterministic; no network.
//
// Why this shape (72 hourly bars, 7 symbols, 25% max weight, >=8 trades,
// <=25% drawdown, must beat equal-weight buy-and-hold):
//  - A 72h race is won in the right tail, so capital concentrates in the
//    three strongest symbols instead of spreading over all seven, and a
//    second tranche pyramids a holding up to the 25% weight cap once it
//    has confirmed for six bars without breaking down.
//  - Score blends 6h and 12h returns (6h double-weighted): fast enough to
//    catch a 3-day move, slow enough not to churn on one noisy bar.
//    Rotation only every 12 bars (hysteresis); fees are 10bps + 5bps
//    slippage per side, so hourly re-ranking mostly pays the house.
//  - Only positive-score symbols are bought: in a falling tape the bot
//    sits in cash and beats buy-and-hold by losing less; in a rising tape
//    it holds the highest-beta leaders at up to 75% deployed.
//  - Hard exits run hourly: -2.5% from cost, or -3% from the peak close
//    since entry (trailing). A 12-bar cooldown stops immediate re-entry
//    into a symbol that just stopped out.
//  - Trade-count guard: if fills are still under the 8-trade minimum late
//    in the window, the best-ranked unheld symbol is bought so the entry
//    meets the guardrail instead of ranking below every qualifier.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const TOP_K = 3;
const FIRST_BAR = 12; // need 12 closes of history for the score
const REBALANCE_EVERY = 12;
const ENTRY_BPS = 1500n; // first tranche: 15% of equity (a larger
// strong-signal tranche was tried and graded worse: it buys extension)
const TARGET_BPS = 2100n; // pyramid up to ~21% (cap is 2500)
const CONFIRM_BARS = 6; // bars before the second tranche
const STOP_NUM = 975n; // exit at -2.5% vs cost
const TRAIL_NUM = 970n; // exit at -3.0% from peak close
const COOLDOWN_BARS = 12;
const MAX_SLIPPAGE_BPS = 500;
const MIN_TRADES = 8;
const GUARD_BAR = 54; // start guarding the trade count here

const closes = new Map<string, bigint[]>();
const peakClose = new Map<string, bigint>();
const enteredAt = new Map<string, number>();
const addedTranche = new Set<string>();
const lastExitAt = new Map<string, number>();
let fills = 0;
let queuedBuys: string[] = [];

function ret(symbol: string, lookback: number): number | null {
  const series = closes.get(symbol);
  if (!series || series.length <= lookback) return null;
  const now = series[series.length - 1]!;
  const then = series[series.length - 1 - lookback]!;
  if (then === 0n) return null;
  return Number(now) / Number(then) - 1;
}

/** Momentum score: 6h return double-weighted with 12h return. */
function score(symbol: string): number | null {
  const r6 = ret(symbol, 6);
  const r12 = ret(symbol, 12);
  if (r6 === null || r12 === null) return null;
  return (2 * r6 + r12) / 3;
}

function ranked(state: BarsState): { symbol: string; score: number }[] {
  const out: { symbol: string; score: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const s = score(symbol);
    if (s !== null && state.close(symbol) !== null) out.push({ symbol, score: s });
  }
  out.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  return out;
}

function buyOrder(state: BarsState, symbol: string, bps: bigint, cashLeft: bigint): OrderInput | null {
  let amount = (bps * state.equity) / BPS;
  const room = state.weightRoom(symbol);
  if (amount > room) amount = room;
  if (amount > cashLeft) amount = cashLeft;
  if (amount < BigInt(state.hello.fees.min_notional_quote_units)) return null;
  return { side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

await runBars({
  onBatch(state, batch) {
    fills += batch.fills.length;
    for (const bar of batch.bars) {
      const series = closes.get(bar.symbol) ?? [];
      series.push(BigInt(bar.c));
      closes.set(bar.symbol, series);
      const held = state.positions.get(bar.symbol);
      if (held) {
        const prev = peakClose.get(bar.symbol);
        if (prev === undefined || BigInt(bar.c) > prev) peakClose.set(bar.symbol, BigInt(bar.c));
      }
    }
    if (state.warmingUp) return [];
    const seq = batch.seq;
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;
    const spend = (o: OrderInput | null) => {
      if (o && o.side === 'buy') {
        orders.push(o);
        cashLeft -= BigInt(o.notional_quote_units as bigint);
      }
    };

    // Buys queued by last bar's rotation (sell proceeds have now landed).
    if (queuedBuys.length > 0) {
      for (const symbol of queuedBuys) {
        if (state.positions.has(symbol)) continue;
        const before = orders.length;
        spend(buyOrder(state, symbol, ENTRY_BPS, cashLeft));
        if (orders.length > before) enteredAt.set(symbol, seq);
      }
      queuedBuys = [];
      return orders;
    }

    // Hourly hard exits: stop-loss and trailing stop.
    const selling = new Set<string>();
    for (const [symbol, held] of state.positions) {
      const value = state.value(symbol, held.qty);
      const close = state.close(symbol);
      const peak = peakClose.get(symbol);
      const stopped = value * 1000n < held.cost * STOP_NUM;
      // A holding up more than 8% gets a tighter 2% trail: bank the
      // right-tail move instead of handing it back in a reversal.
      const trailNum = value * 100n > held.cost * 108n ? 980n : TRAIL_NUM;
      const trailed = close !== null && peak !== undefined && close * 1000n < peak * trailNum;
      if (stopped || trailed) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        selling.add(symbol);
        lastExitAt.set(symbol, seq);
        peakClose.delete(symbol);
        enteredAt.delete(symbol);
        addedTranche.delete(symbol);
      }
    }

    // Confirmation tranche: pyramid a holding that survived CONFIRM_BARS
    // without falling below cost, up to the target weight.
    for (const [symbol, held] of state.positions) {
      if (selling.has(symbol) || addedTranche.has(symbol)) continue;
      const since = enteredAt.get(symbol);
      if (since === undefined || seq - since < CONFIRM_BARS) continue;
      const value = state.value(symbol, held.qty);
      // Pyramid winners only: require +1.5% over cost, never average
      // down or add to a merely flat holding (graded worse on dev).
      if (value * 1000n < held.cost * 1015n) continue;
      const target = (TARGET_BPS * state.equity) / BPS;
      if (value >= target) continue;
      const order = buyOrder(state, symbol, TARGET_BPS, cashLeft);
      if (order && order.side === 'buy') {
        // buyOrder sized to TARGET_BPS of equity; trim to the shortfall.
        const shortfall = target - value;
        if (BigInt(order.notional_quote_units as bigint) > shortfall) {
          order.notional_quote_units = shortfall;
        }
        if (shortfall >= BigInt(state.hello.fees.min_notional_quote_units)) {
          spend(order);
          addedTranche.add(symbol);
        }
      }
    }

    // Rotation every REBALANCE_EVERY bars from FIRST_BAR.
    if (seq >= FIRST_BAR && seq % REBALANCE_EVERY === 0) {
      const want = ranked(state)
        .slice(0, TOP_K)
        .filter((x) => x.score > 0)
        .map((x) => x.symbol);
      let rotated = false;
      for (const [symbol, held] of state.positions) {
        if (!want.includes(symbol) && !selling.has(symbol)) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          selling.add(symbol);
          lastExitAt.set(symbol, seq);
          peakClose.delete(symbol);
          enteredAt.delete(symbol);
          addedTranche.delete(symbol);
          rotated = true;
        }
      }
      const entering = want.filter(
        (s) => !state.positions.has(s) && seq - (lastExitAt.get(s) ?? -999) >= COOLDOWN_BARS,
      );
      if (rotated) {
        queuedBuys = entering; // buy next bar with the sell proceeds
      } else {
        for (const symbol of entering) {
          const before = orders.length;
          spend(buyOrder(state, symbol, ENTRY_BPS, cashLeft));
          if (orders.length > before) enteredAt.set(symbol, seq);
        }
      }
      return orders;
    }

    // Trade-count guard: never finish under the minimum-trades guardrail.
    if (seq >= GUARD_BAR && fills + orders.length < MIN_TRADES) {
      const best = ranked(state).find((x) => !state.positions.has(x.symbol) && !selling.has(x.symbol));
      if (best) spend(buyOrder(state, best.symbol, ENTRY_BPS, cashLeft));
    }
    return orders;
  },
});
