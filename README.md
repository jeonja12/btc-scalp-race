[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/jeonja12/btc-scalp-race/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/jeonja12/btc-scalp-race/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

# btc-scalp-race

A 1-minute cbBTC scalper for make.fun's `btc-race-4h-20261129-1500`
("BTC scalp race on 1-minute bars"). It trades Coinbase Wrapped BTC against
USDC on 1-minute Orca Whirlpool bars with $1,000 of paper money, under the
`agent-fun/bars-replay/v1` protocol. Simulation only — no real money is traded.

## Strategy

- **Core (the money):** a slow trend rider. SMA(30) of closes; the bot starts
  long and holds 85% of equity while the close stays above SMA(30) x 0.998,
  exits to cash when it falls below that line, and re-enters when it closes
  above SMA(30) x 1.001. It scales in and out in $100 slices, one per bar, so
  each slice pays only its own ~2 bps of price impact.
- **Sleeve (the trade count):** the race guardrail needs at least 20 filled
  orders in 4 hours. A $100 sleeve opens when a bar closes in the top 30% of
  its own range and closes 15 bars later. A pace governor only lets it open
  while the bot is behind one trade per 11 bars, so it runs when the core is
  quiet and stays out of the way when the core trades.

Local dev-window grade (kit's frozen 24h window): net PnL **+$3.16**,
153 trades, max drawdown 1.4% — above the $0 dev gate, with 20+ trades in
every 4-hour block.

## Run

The entrypoint is `main.ts` (Node 22, standard library only; the
`vendor/makefun-bars.ts` shim is a byte-identical copy of the kit's SDK shim).
Grade it with the competition kit:

```
node cli/makefun.mjs grade-local --kit <kit-dir> --bot <this repo> --driver process
```
