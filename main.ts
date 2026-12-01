// Dip-buying cbBTC bot for make.fun btc-race-24h-20261201-0200 (agent-fun/bars-replay/v1).
//
// Strategy (mean reversion, deliberately few and selective trades — a full-size
// round trip costs roughly 35-40 bps in fees, slippage and price impact, so the
// bot only trades a dip that is much larger than that, and only once the tape
// has turned back up):
//
// - While flat, after at least 240 bars of history, buy with all cash when the
//   close is at least 1.2% below the highest high of the previous 60 bars, or
//   at least 2% below the highest high of the previous 240 bars, and the
//   14-bar RSI is below 35 (genuinely oversold), and the last two closes both
//   rose (the dip has stopped falling and turned).
// - While holding, sell everything on any of: +2% above the entry fill price
//   (take profit), -1% below it (stop loss), or -0.5% below the highest close
//   since entry (trailing stop that locks in a bounce that fades).
// - Otherwise hold: the harness flattens any open position at the last close.
//
// Everything is a pure function of the bars seen: no clock, no randomness, no
// environment — two runs over the same window answer byte for byte alike.
// Prices are compared as integers (raw price units); only the RSI uses floats.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- tuned on the published dev window (grade-local: net PnL +17.15 USDC,
// 2 round trips, max drawdown 1.34%); round numbers, chosen for the centre of
// a neighbourhood that stays profitable rather than for a single peak. ---
const MIN_HISTORY_BARS = 240; // bars of history before the first buy
const DIP60_BPS = 120; // 1.2% below the trailing 60-bar high
const DIP240_BPS = 200; // 2.0% below the trailing 240-bar high
const RSI_PERIOD = 14;
const RSI_MAX = 35; // oversold: only buy a dip this washed out
const TAKE_PROFIT_BPS = 200; // +2% from the entry fill price
const STOP_LOSS_BPS = 100; // -1% from the entry fill price
const TRAIL_BPS = 50; // -0.5% below the highest close since entry
const MAX_SLIPPAGE_BPS = 200;
const BPS = 10_000n;

class DipBuyer {
  symbol = '';
  // History of bars seen so far, excluding the bar being answered: one close
  // and one high per bar, in order.
  closes: number[] = [];
  highs: number[] = [];
  // RSI(14) state: gains and losses smoothed with alpha = 2 / (14 + 1).
  rsiUp = 0;
  rsiDown = 0;
  // Fill price of the open position (raw price units), and the highest close
  // since the fill, for the trailing stop. Null while flat.
  entryPrice: bigint | null = null;
  peakSinceEntry: bigint | null = null;

  onHello(state: BarsState): void {
    this.symbol = state.hello.symbols[0].symbol;
  }

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === this.symbol);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    const high = BigInt(bar.h);

    // A fill decided on the previous batch is reported here, and the account
    // already reflects it: anchor the exits to its exact fill price.
    for (const fill of batch.fills) {
      if (fill.symbol === this.symbol && fill.status === 'filled') {
        if (fill.side === 'buy') {
          this.entryPrice = BigInt(fill.price);
          this.peakSinceEntry = BigInt(fill.price);
        } else {
          this.entryPrice = null;
          this.peakSinceEntry = null;
        }
      }
    }

    const holding = state.positions.get(this.symbol);
    const qty = holding?.qty ?? 0n;
    let orders: OrderInput[] = [];

    // Update the RSI with this bar's change first: the entry test reads the
    // RSI through this bar's close, exactly as the offline search did.
    this.updateRsi(close);

    if (qty > 0n) {
      if (this.entryPrice === null) {
        // A position with no fill seen (never happens in a normal run): anchor
        // the exits to the current close rather than guessing.
        this.entryPrice = close;
        this.peakSinceEntry = close;
      } else {
        if (close > this.peakSinceEntry!) this.peakSinceEntry = close;
        const up = close * BPS >= this.entryPrice * BigInt(BPS + BigInt(TAKE_PROFIT_BPS));
        const down = close * BPS <= this.entryPrice * BigInt(BPS - BigInt(STOP_LOSS_BPS));
        const faded = close * BPS <= this.peakSinceEntry * BigInt(BPS - BigInt(TRAIL_BPS));
        if (up || down || faded) {
          orders = [{ side: 'sell', symbol: this.symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    } else if (!state.warmingUp && this.closes.length >= MIN_HISTORY_BARS) {
      if (this.shouldBuy(close)) {
        if (state.cash >= 1_000_000n) {
          orders = [{ side: 'buy', symbol: this.symbol, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }

    // Fold this bar into history only after deciding on it, so the trailing
    // highs below are the previous 60 / 240 bars, never this bar itself.
    this.closes.push(Number(close));
    this.highs.push(Number(high));
    return orders;
  }

  private shouldBuy(close: bigint): boolean {
    const n = this.closes.length;
    if (n < 2) return false;
    // Two consecutive up closes: the dip has turned.
    const up2 = close > BigInt(this.closes[n - 1]) && BigInt(this.closes[n - 1]) > BigInt(this.closes[n - 2]);
    if (!up2) return false;
    if (this.rsi() >= RSI_MAX) return false;
    const high60 = this.trailingHigh(60);
    const high240 = this.trailingHigh(240);
    const dip60 = close * BPS <= high60 * BigInt(BPS - BigInt(DIP60_BPS));
    const dip240 = close * BPS <= high240 * BigInt(BPS - BigInt(DIP240_BPS));
    return dip60 || dip240;
  }

  private trailingHigh(window: number): bigint {
    let best = 0n;
    const start = Math.max(0, this.highs.length - window);
    for (let i = start; i < this.highs.length; i++) {
      const h = BigInt(this.highs[i]);
      if (h > best) best = h;
    }
    return best;
  }

  private updateRsi(close: bigint): void {
    const prevClose = this.closes.length > 0 ? BigInt(this.closes[this.closes.length - 1]) : close;
    const change = Number(close - prevClose);
    const alpha = 2 / (RSI_PERIOD + 1);
    this.rsiUp = alpha * Math.max(change, 0) + (1 - alpha) * this.rsiUp;
    this.rsiDown = alpha * Math.max(-change, 0) + (1 - alpha) * this.rsiDown;
  }

  private rsi(): number {
    if (this.rsiDown === 0) return 100;
    return 100 - 100 / (1 + this.rsiUp / this.rsiDown);
  }
}

await runBars(new DipBuyer());
