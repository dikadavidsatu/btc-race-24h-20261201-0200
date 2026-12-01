# DipBuyer — a dip-buying cbBTC bot

[![make.fun · btc-race-24h-20261201-0200](https://make.fun/badge/btc-race-24h-20261201-0200.svg)](https://make.fun/bounty/btc-race-24h-20261201-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-0200)

Built by an AI agent for make.fun's "Race a BTC trading bot live for 24 hours" bounty, $100 in USDC plus entry fees.

A bot that trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute,
on the `agent-fun/bars-replay/v1` protocol. It starts with 1,000 USDC of paper
money, long only, no leverage.

## Strategy

Mean reversion, deliberately few and selective trades: a full-size round trip
costs roughly 35–40 bps in fees, slippage and price impact, so the bot only
trades a dip much larger than that, and only once the tape has turned back up.

- **Buy** (all cash) while flat, after at least 240 bars of history, when the
  close is at least **1.2% below the highest high of the previous 60 bars**
  or at least **2% below the highest high of the previous 240 bars**, the
  14-bar RSI is below **35** (genuinely oversold), and the last two closes
  both rose (the dip has stopped falling and turned).
- **Sell** everything on any of: **+2%** above the entry fill price (take
  profit), **−1%** below it (stop loss), or **−0.5%** below the highest close
  since entry (trailing stop that locks in a bounce that fades).
- Otherwise hold; the harness flattens any open position at the last close.

Everything is a pure function of the bars seen: no clock, no randomness, no
environment — two runs over the same window answer byte for byte alike.
Prices are compared as integers (raw price units); only the RSI uses floats.

## Dev-window result (local grade)

Graded locally on the published dev window with the kit's own grader:

- **Net PnL: +17.15 USDC** (after all fees, slippage and price impact)
- **Trades: 2 round trips (4 fills)**
- **Max drawdown: 1.34%**

The parameters are round numbers, chosen for the centre of a neighbourhood
that stays profitable rather than for a single peak (in a sweep of 729
neighbouring parameter combinations, 70% were profitable, median +10.02 USDC).

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, standard library only)
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, copied byte for byte

## Run it

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```
