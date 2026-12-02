// stocks-race-24h-0400: long-only breakout rider for four tokenized stocks,
// "Race a tokenized stock trading bot live for 24 hours" (agent-fun/bars-replay/v1).
//
// One rule, run independently on NVDAX, QQQX, SPYX and TSLAX:
//   - A $100 slice is bought when the close prints a new 45-bar high, i.e.
//     above the highest close of the previous 45 bars. At most 4 slices per
//     symbol ($400 max exposure each), so the bot pyramids into a running leg
//     a slice at a time instead of betting the book on one print.
//   - Every slice leaves on its own: take profit +200 bps or stop-loss
//     -60 bps from its own fill price, judged on each bar's close.
//   - No order on a warm-up batch, and none on the last batch (its orders
//     would be rejected after_end).
//
// Why this shape: the dev window is almost flat (each symbol ends the 24h
// between +15 and +133 bps, 1-minute noise only ~1-9 bps stdev) while a
// full-size round trip costs ~35 bps in fees, slippage and impact, so
// anything that trades the noise loses — the house momentum, EMA-cross,
// RSI/Bollinger and ADX baselines all lose $32-$65 on it. Only moves that
// clear a 45-bar high are worth paying for. A grid over lookback {30,45,60,90}
// x slice {$100,$125,$200} x TP {150,200,250,300} x SL {60,80,100} put the
// $100-slice family on a flat plateau: lookback 45-60, TP 200-250, SL 60-100
// all land at +$4.8 to +$7.6 with 25-40 trades and under 1.1% max drawdown.
// The entry (45 / $100 / +200 / -60) made +$6.54 on the dev window with
// 35 trades and 0.92% max drawdown, and the small slices matter: with $200
// slices the same rule only trades 19 times, below the race's 20-trade bar,
// while $100 slices pyramid on consecutive new highs and clear it.
//
// Deterministic: no clock, no environment, no randomness; every decision is
// a pure function of the bars seen so far. Costs per fill are 10 bps fee +
// 5 bps slippage + ~1 bp impact at $100 on ~$0.8-1.1M depth.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// The four tokenized stocks in the universe.
const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Symbol = (typeof SYMBOLS)[number];
// The window is 1,440 one-minute bars (RULES.txt, Windows).
const WINDOW_BARS = 1440;
// Buy when the close beats the highest close of the previous LOOKBACK bars.
const LOOKBACK = 45;
// One slice, in micro-USDC ($100 = 100_000_000).
const SLICE_USDC = 100_000_000n;
const MAX_SLICES_PER_SYMBOL = 4;
// Per-slice exits, in bps from the slice's own fill price.
const TAKE_PROFIT_BPS = 200n;
const STOP_LOSS_BPS = 60n;
// A fill 5% away from the latest close is a broken market, not a trade.
const MAX_SLIPPAGE_BPS = 500;

interface Slice {
  id: number;
  qty: bigint;
  entry: bigint;
}

// One close history per symbol, oldest first.
const closes = new Map<Symbol, bigint[]>();
// One open-slice list per symbol.
const openSlices = new Map<Symbol, Slice[]>();
for (const s of SYMBOLS) {
  closes.set(s, []);
  openSlices.set(s, []);
}
let nextSliceId = 1;
let nextBuyNo = 1;
// Sell attempts per slice, so a re-sent sell never reuses a client id.
const sellAttempts = new Map<number, number>();

function foldFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.status !== 'filled') continue;
    const sym = fill.symbol as Symbol;
    if (!SYMBOLS.includes(sym)) continue;
    if (fill.side === 'buy' && fill.client_id.startsWith('b')) {
      openSlices.get(sym)!.push({
        id: nextSliceId++,
        qty: BigInt(fill.qty),
        entry: BigInt(fill.price),
      });
    } else if (fill.side === 'sell' && fill.client_id.startsWith('s')) {
      const idText = fill.client_id.slice(1).split('x')[0] ?? '';
      const id = Number(idText);
      const list = openSlices.get(sym)!;
      const at = list.findIndex((s) => s.id === id);
      if (at >= 0) list.splice(at, 1);
    }
  }
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  foldFills(batch);

  // Warm-up batches reject every order; the last batch does too.
  if (state.warmingUp) return [];
  if (state.seq >= state.warmupBars + (WINDOW_BARS - 1)) return [];

  const orders: OrderInput[] = [];
  // Cash the buys of this reply may still spend: sells of this reply land
  // at the same open and never fund a buy of the same reply.
  let cashLeft = state.cash;

  for (const sym of SYMBOLS) {
    const close = state.close(sym);
    if (close === null) continue;
    const history = closes.get(sym)!;
    history.push(close);
    const slices = openSlices.get(sym)!;

    // Exits first: each open slice leaves at its own TP or SL.
    for (const slice of slices) {
      const up = (slice.entry * (10_000n + TAKE_PROFIT_BPS)) / 10_000n;
      const down = (slice.entry * (10_000n - STOP_LOSS_BPS)) / 10_000n;
      if (close >= up || close <= down) {
        const attempt = (sellAttempts.get(slice.id) ?? 0) + 1;
        sellAttempts.set(slice.id, attempt);
        orders.push({
          side: 'sell',
          symbol: sym,
          qty: slice.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `s${slice.id}x${attempt}`,
        });
      }
    }

    // Entry: a new 45-bar high, room for another slice, cash for a full one.
    // weightRoom is valued at the latest close and counts the slices still
    // held; at most one buy per symbol per batch, so no same-reply double
    // count inside this symbol.
    if (
      history.length > LOOKBACK &&
      slices.length < MAX_SLICES_PER_SYMBOL &&
      cashLeft >= SLICE_USDC &&
      state.weightRoom(sym) >= SLICE_USDC
    ) {
      let prevMax = 0n;
      for (let k = history.length - 1 - LOOKBACK; k < history.length - 1; k++) {
        if (history[k]! > prevMax) prevMax = history[k]!;
      }
      if (close > prevMax) {
        orders.push({
          side: 'buy',
          symbol: sym,
          notional_quote_units: SLICE_USDC,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `b${nextBuyNo++}`,
        });
        cashLeft -= SLICE_USDC;
      }
    }
  }

  return orders;
}

await runBars({ onBatch });
