# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Totoiswanto23/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Totoiswanto23/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A long-only breakout bot for the make.fun "Race a tokenized stock trading
bot live for 24 hours" bounty — bars-replay/v1 harness (Node 22,
TypeScript, stdlib only, no network, no wall clock, deterministic). It
trades NVDAX, QQQX, SPYX and TSLAX on 1-minute on-chain prices with $1,000
of paper money.

## Strategy

- **Breakout:** buy a $100 slice when the close prints a new 45-bar high
  (above the max close of the previous 45 bars), at most 4 slices per
  symbol ($400 max exposure each). Each new-high bar can add another slice,
  so the bot pyramids into a running leg instead of betting the book on one
  print.
- **Exits:** each slice exits on its own, take profit +200 bps or
  stop-loss −60 bps from its fill price. The tight stop caps a whipsaw at
  roughly sixty cents per slice; the target is wide enough to clear the
  ~35 bps round-trip cost with room to spare.
- **Why not a dip scalper:** the dev window is almost flat (each symbol
  ends the 24h between +15 and +133 bps, 1-minute noise only ~1–9 bps
  stdev) against a ~35 bps full-size round trip, so scalping the noise
  loses — the house momentum, EMA-cross, RSI/Bollinger and ADX baselines
  all lose $32–$65 on it. Only moves that clear a 45-bar high are worth
  paying for.
- **Why $100 slices:** with $200 slices the same rule only trades 19
  times on the dev window, below the race's 20-trade bar; $100 slices
  pyramid on consecutive new highs and clear it (35 trades).
- **Costs:** every fill pays 10 bps fee + 5 bps slippage + ~1 bp impact
  at $100 size on ~$0.8–1.1M depth.

## How the parameters were picked

Grid-searched on the published dev window (1,440 bars) with a backtester
replicating the harness fill math exactly (fee, slippage, constant-product
impact, 1-bar latency), then confirmed with the kit's `grade-local`:

| lookback | slice | TP | SL | net PnL | trades | max DD |
| --- | --- | --- | --- | --- | --- | --- |
| 45 | $100 | +200 | −60 | **+$6.54** | 35 | 0.92% |
| 60 | $100 | +200 | −60 | +$7.59 | 25 | 0.97% |
| 45 | $100 | +250 | −60 | +$4.78 | 40 | 1.09% |
| 45 | $100 | +200 | −100 | +$6.49 | 31 | 0.93% |
| 45 | $200 | +200 | −60 | +$7.88 | 19 | 0.89% |

The $100-slice family sits on a flat plateau (lookback 45–60, TP 200–250,
SL 60–100 all land at +$4.8 to +$7.6), not a spike.

Confirmed with the kit's `grade-local --driver process` (the same harness
the server grades with, run twice): the entry above scores **+$6.21 net
PnL, 35 trades, 1.07% max drawdown** on the dev window — comfortably
through the dev gate (net PnL above $0) and the race's guardrails
(at least 20 trades, max drawdown at most 25%).
