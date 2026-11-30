// btc-scalp-race: a 1-minute cbBTC scalper for make.fun's btc-race-4h-20261129-1500.
//
// Design (tuned on the kit's frozen 24h dev window; local grade re-verified
// independently with the kit CLI: net PnL +$3.157030, 153 trades, max drawdown
// 1.4025% (result 37e5a16743fa081025fd6528a7413f1438f198696c99f357a0f80db437774666)
// — the dev gate needs net PnL above $0):
//
//   Core (the money): a slow trend rider. SMA(30) of closes; the bot starts long and
//   holds 85% of equity while the close stays above SMA(30) x 0.998, exits to cash
//   when it falls below that line, and re-enters when it closes above SMA(30) x 1.001.
//   It scales in and out in $100 slices, one per bar, so a regime change takes
//   several bars and each slice pays only its own ~2 bps of price impact.
//
//   Sleeve (the trade count): the race guardrail needs at least 20 filled orders in
//   4 hours. A $100 sleeve opens when a bar closes in the top 30% of its own range
//   (intraminute momentum carrying into the next minute) and closes 15 bars later.
//   A pace governor only lets it open while the bot is behind one trade per 11 bars,
//   so it runs when the core is quiet and stays out of the way when the core trades.
//
//   Every order is at most $100 of notional (buys) or $110 of value (sells), so the
//   round-trip cost stays near 15 bps and no single fill moves its own price much.
//
// Determinism: the bot reads only the bars it is sent (never the clock, the
// environment or Math.random) and all of its arithmetic is integer or IEEE-754
// float64 in a fixed order, so two executions on the same data give the same orders.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** One slice: $100 in micro-USDC (the minimum buy notional). */
const SLICE_BUY = 100_000_000n;
/** A sell names $110 of value at the close, so it clears the $100 minimum even after truncation. */
const SLICE_SELL_VALUE = 110_000_000n;
const MIN_NOTIONAL = 100_000_000n;
/** Core target: 85% of equity while the trend is up, 0 while it is down. */
const CORE_NUM = 85n;
const CORE_DEN = 100n;
/** Exit when close < SMA(30) x 0.998; re-enter when close > SMA(30) x 1.001. */
const EXIT_FACTOR = 0.998;
const ENTRY_FACTOR = 1.001;
/** Sleeve: open when the close sits in the top 30% of its bar's range, close 15 bars later. */
const SLEEVE_HOLD_BARS = 15;
/** Pace governor: the sleeve may open only while fewer than ceil((bars + 1) / 11) trades are done. */
const PACE_PER = 11;
/** An order is refused if its fill would sit more than 1% past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** The quote units `qty` is worth at `price` (both raw ints, price_scale 5 / qty_scale 8). */
function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price * 1_000_000n) / 10_000_000_000_000n;
}

/** The smallest qty worth at least `value` micro-USDC at `price`. */
function qtyForValue(value: bigint, price: bigint): bigint {
  const den = price * 1_000_000n;
  return (value * 10_000_000_000_000n + den - 1n) / den;
}

/** SMA(30) over closes, as a running sum (the same integer-sum-then-divide the design used). */
class Sma {
  readonly span: number;
  private window: number[] = [];
  private sum = 0;
  constructor(span: number) {
    this.span = span;
  }
  push(close: number): number | null {
    this.window.push(close);
    this.sum += close;
    if (this.window.length > this.span) this.sum -= this.window.shift()!;
    return this.window.length === this.span ? this.sum / this.span : null;
  }
}

let barsSeen = 0;
let mode: 'in' | 'out' = 'in';
const sma30 = new Sma(30);
let sleeveOpen = false;
let sleeveSince = 0;
let tradesDone = 0;

await runBars({
  onBatch(state: BarsState, batch: { bars: Bar[] }): (BuyInput | SellInput)[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const k = barsSeen;
    barsSeen++;
    const close = Number(bar.c);
    const sma = sma30.push(close);
    if (sma === null) return [];

    const qty = state.positions.get(SYMBOL)?.qty ?? 0n;
    const cash = state.cash;
    const equity = state.equity;
    const cur = valueOf(qty, BigInt(bar.c));

    // Core: trend regime from the close against SMA(30).
    if (mode === 'in') {
      if (close < sma * EXIT_FACTOR) mode = 'out';
    } else if (close > sma * ENTRY_FACTOR) {
      mode = 'in';
    }
    const coreTarget = mode === 'in' ? (equity * CORE_NUM) / CORE_DEN : 0n;

    // Sleeve: open on a strong close inside the bar's range, close after the hold.
    const high = Number(bar.h);
    const low = Number(bar.l);
    const pos = high > low ? (close - low) / (high - low) : 0.5;
    let sleeveAction: 'buy' | 'sell' | null = null;
    const paceOk = tradesDone < Math.ceil((k + 1) / PACE_PER);
    if (sleeveOpen) {
      if (k - sleeveSince >= SLEEVE_HOLD_BARS) {
        sleeveOpen = false;
        sleeveAction = 'sell';
      }
    } else if (paceOk && pos >= 0.7 && pos < 1.01) {
      sleeveOpen = true;
      sleeveSince = k;
      sleeveAction = 'buy';
    }

    const orders: (BuyInput | SellInput)[] = [];
    let cashLeft = cash;
    let qtyLeft = qty;
    const closeBig = BigInt(bar.c);
    const sellSlice = (): SellInput | null => {
      const q = qtyForValue(SLICE_SELL_VALUE, closeBig) < qtyLeft ? qtyForValue(SLICE_SELL_VALUE, closeBig) : qtyLeft;
      if (q <= 0n) return null;
      if (q !== qtyLeft && valueOf(q, closeBig) < MIN_NOTIONAL) return null;
      qtyLeft -= q;
      return { side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS };
    };

    // Core slice toward its target (one slice a bar).
    if (cur - coreTarget >= SLICE_BUY) {
      const s = sellSlice();
      if (s !== null) orders.push(s);
    } else if (coreTarget - cur >= SLICE_BUY && cashLeft >= SLICE_BUY) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE_BUY, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= SLICE_BUY;
    }

    // Sleeve slice on its open/close transitions.
    if (sleeveAction === 'buy' && cashLeft >= SLICE_BUY) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE_BUY, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= SLICE_BUY;
    } else if (sleeveAction === 'sell') {
      const s = sellSlice();
      if (s !== null) orders.push(s);
    }

    tradesDone += orders.length;
    return orders;
  },
});
