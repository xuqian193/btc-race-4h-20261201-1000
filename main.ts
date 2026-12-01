// btc-race-4h-20261201-1000: a BTC scalp bot for make.fun's 4-hour race on 1-minute bars.
//
// Strategy: a large early "core" plus a small "sleeve" that churns lots for trade count.
//
//   Core ($750, staged): buys $375 at bar 1, then the second $375 once the price is above
//   the window's first close (after bar 30). It is then held to the end with NO exit:
//   on this dev window every tested exit (trailing stop, hard stop) lost money because
//   the pullbacks recover. The core is what earns the PnL; it is sized to a $750 VALUE
//   target, so the second chunk is whatever is left to reach $750 of position value.
//   Sleeve ($120 lots, cap $300): every 6 bars it looks at the sign of the 6-bar return.
//   Up: buy a $120 lot (if cash allows and the sleeve is below its $300 cap). Down:
//   trim $105 worth. A trim is SKIPPED when the remainder would be worth under $100,
//   because a sub-$100 remainder cannot be sold on its own (the $100 minimum notional
//   only exempts a sale that empties the whole position) and would strand the sleeve.
//   Pace guard: the race needs >= 20 trades per 240 bars (1 per 12 bars). The bot
//   targets 1 trade per 10 bars; if filled trades fall more than 2 behind that
//   schedule it churns the sleeve on a 3-bar clock (sell a trim if holding, else buy
//   a lot) until the pace recovers. This almost never fires on dev but protects a
//   quiet race window from failing the trade-count guardrail.
//
// All bookkeeping is fill-driven: core/sleeve quantities and the trade count come
// only from the harness's own fill reports (orders are tagged by client_id), never
// from an estimate, so a rejected order can never confuse the state. All money is
// bigint quote units (1 USDC = 1e6); prices are raw at price_scale 5, quantities
// raw at qty_scale 8. No clock, no randomness, no environment: the same data
// produces the same orders, byte for byte.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIP = 200;
const MIN_NOTIONAL = 100_000_000n; // $100 in quote units (USDC scale 6)

// Core parameters.
const CORE_TARGET = 750_000_000n; // $750 position-value target
const CORE_CHUNK = 375_000_000n; // $375 per buy
const CORE_STAGE1 = 375_000_000n; // stage 1 is done once core value >= $375
const CORE_START = 1; // first core buy at bar 1
const CORE_STAGE2_BAR = 30; // second chunk only from bar 30 on
const CORE_STEP = 1; // bars between core buys

// Sleeve parameters.
const SLEEVE_LOT = 120_000_000n; // $120 buy lot
const SLEEVE_CAP = 300_000_000n; // $300 sleeve-value cap
const SLEEVE_TRIM = 105_000_000n; // $105 trim size
const SLEEVE_SPACING = 6; // bars between sleeve actions
const SLEEVE_SIG_W = 6; // bars for the return-sign signal
const PACE_PER = 10; // target: 1 filled trade per 10 bars
const PACE_BEHIND = 2; // fall behind by more than this many trades -> catch up
const PACE_SPACING = 3; // sleeve clock while catching up

const NEG = -1_000_000_000;

// Value of qty raw units at price (raw), in quote units, truncated.
function val(qty: bigint, price: bigint): bigint {
  return (qty * price) / 10_000_000n;
}

// Smallest raw qty whose value at price is >= target (ceiling).
function qtyForValue(target: bigint, price: bigint): bigint {
  return (target * 10_000_000n + price - 1n) / price;
}

function bm(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

// ---------------------------------------------------------------- bot state

let closes: bigint[] = [];
let firstClose = 0n;
let coreQty = 0n;
let sleeveQty = 0n;
let coreLastBuy = NEG;
let lastSleeveBar = NEG;
let trades = 0;
let oid = 0;

// The quantity to trim: $105 worth, but 0 when trimming would strand a sub-$100
// remainder (a remainder that small could never be sold on its own).
function trimQty(qty: bigint, price: bigint): bigint {
  const q105 = qtyForValue(SLEEVE_TRIM, price);
  let q = q105 < qty ? q105 : qty;
  const rem = qty - q;
  if (rem > 0n && val(rem, price) < MIN_NOTIONAL) q = 0n;
  return q;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  // Fold the fills of the orders decided on the previous bar. Only filled
  // orders count as trades; a rejected order leaves the state untouched, so
  // the same condition simply fires again on the next bar.
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    trades += 1;
    const q = BigInt(f.qty);
    if (f.client_id.startsWith('core')) {
      coreQty += f.side === 'buy' ? q : -q;
    } else if (f.client_id.startsWith('sleeve')) {
      sleeveQty += f.side === 'buy' ? q : -q;
    }
  }

  // This bar's close. If the symbol has no bar in this batch, decide nothing
  // (the fills above are still folded); the next bar decides.
  let c: bigint | null = null;
  for (const b of batch.bars) {
    if (b.symbol === SYMBOL) {
      c = BigInt(b.c);
      break;
    }
  }
  if (c === null) return [];
  if (closes.length === 0) firstClose = c;
  closes.push(c);
  const i = closes.length - 1;
  if (state.warmingUp) return [];

  const cash = state.cash;
  const held = state.positions.get(SYMBOL);
  const qty = held === undefined ? 0n : held.qty;
  const posVal = val(qty, c);
  const eq = state.equity;
  const orders: OrderInput[] = [];

  // ---- core: build early, hold to the end, no exit ----
  const coreVal = val(coreQty, c);
  if (i >= CORE_START && coreVal < CORE_TARGET) {
    let stageOk = true;
    if (coreVal >= CORE_STAGE1) {
      if (i < CORE_STAGE2_BAR || c <= firstClose) stageOk = false;
    }
    if (stageOk && (i - coreLastBuy >= CORE_STEP || coreLastBuy < 0)) {
      const buy = bm(bm(bm(CORE_CHUNK, CORE_TARGET - coreVal), cash), eq - posVal);
      if (buy >= MIN_NOTIONAL) {
        oid += 1;
        orders.push({
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: buy,
          max_slippage_bps: MAX_SLIP,
          client_id: 'core' + oid,
        });
        coreLastBuy = i;
        return orders;
      }
    }
  }

  // ---- sleeve: small-lot churn for trade count ----
  const sVal = val(sleeveQty, c);
  const catchUp = PACE_PER * (trades + PACE_BEHIND) < i + 1;
  const sK = catchUp ? PACE_SPACING : SLEEVE_SPACING;
  if (i - lastSleeveBar >= sK) {
    const ref = i >= SLEEVE_SIG_W ? closes[i - SLEEVE_SIG_W] : firstClose;
    if (catchUp) {
      // Forced churn: sell a trim if holding, else buy a lot.
      let sold = false;
      if (sleeveQty > 0n) {
        const q = trimQty(sleeveQty, c);
        if (q > 0n && (val(q, c) >= MIN_NOTIONAL || q === qty)) {
          oid += 1;
          orders.push({
            side: 'sell',
            symbol: SYMBOL,
            qty: q,
            max_slippage_bps: MAX_SLIP,
            client_id: 'sleeve' + oid,
          });
          sold = true;
        }
        lastSleeveBar = i;
      }
      if (!sold && cash >= MIN_NOTIONAL && sVal < SLEEVE_CAP) {
        const buy = bm(bm(SLEEVE_LOT, cash), eq - posVal);
        if (buy >= MIN_NOTIONAL) {
          oid += 1;
          orders.push({
            side: 'buy',
            symbol: SYMBOL,
            notional_quote_units: buy,
            max_slippage_bps: MAX_SLIP,
            client_id: 'sleeve' + oid,
          });
        }
        lastSleeveBar = i;
      }
    } else if (c >= ref && sVal < SLEEVE_CAP && cash >= MIN_NOTIONAL) {
      const buy = bm(bm(SLEEVE_LOT, cash), eq - posVal);
      if (buy >= MIN_NOTIONAL) {
        oid += 1;
        orders.push({
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: buy,
          max_slippage_bps: MAX_SLIP,
          client_id: 'sleeve' + oid,
        });
        lastSleeveBar = i;
      }
    } else if (c < ref && sleeveQty > 0n) {
      const q = trimQty(sleeveQty, c);
      if (q > 0n && (val(q, c) >= MIN_NOTIONAL || q === qty)) {
        oid += 1;
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: q,
          max_slippage_bps: MAX_SLIP,
          client_id: 'sleeve' + oid,
        });
      }
      lastSleeveBar = i;
    }
  }
  return orders;
}

await runBars({ onBatch });
