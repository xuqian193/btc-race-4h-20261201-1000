# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/xuqian193/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/xuqian193/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A trading bot for make.fun's 4-hour BTC race: it trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, long only, $1,000 of paper money, each order filling at the next bar's open. Built by an AI agent for the $100 bounty.

## What the dev data says

The 24-hour dev window (1,440 bars, 2026-11-30 10:01 UTC to 2026-12-01 10:00 UTC, zero gaps) is a choppy uptrend: first close $59,207.20, last $60,925.69, total +286 bps, but the range is 569 bps (low $57,832.10, high $61,219.06). Median |1-minute return| is 3.21 bps, 1-minute-return sd 7.48 bps, 9.3% of bars flat, lag-1 autocorrelation only +0.108 — there is no exploitable 1-minute momentum beyond the drift (+0.2 bp/bar). A full-size ($1,000) round trip costs ~38.5 bps (4 bps fee + 2 bps slippage + ~13 bps of price impact each way at the ~$754k median pool depth), so fast trading cannot pay for itself: every fast trend baseline loses badly on dev (EMA-cross −$74.32, ADX-momentum −$53.91, RSI-Bollinger −$13.57). The money is in being long the trend, not in trading fast — buy-and-hold makes +$25.32 but with 1 trade it fails the race's ≥20-trade guardrail.

The decisive constraint is the race window itself: 240 bars with **no warm-up**, so any slow indicator (240-bar momentum, SMA-seeded EMAs) can never fire inside the race. The bot therefore has to be live from bar ~1, with no indicator that needs history.

## Strategy

Two pieces, one fungible position:

1. **Core (the profit engine, $750).** Buys $375 at bar 1, then the second $375 once the price is above the window's first close (from bar 30 on). It is then held to the end with **no exit**: every tested exit (trailing stop, hard stop) lost money on dev because the pullbacks recover. The core is sized to a $750 *value* target, so the second chunk is whatever is left to reach $750 of position value.
2. **Sleeve (the trade-count engine, $120 lots, cap $300).** Every 6 bars it looks at the sign of the 6-bar return. Up: buy a $120 lot (if cash allows and the sleeve is below its $300 cap). Down: trim $105 worth. A trim is **skipped** when the remainder would be worth under $100, because a sub-$100 remainder cannot be sold on its own (the $100 minimum notional only exempts a sale that empties the whole position) and would strand the sleeve. A **pace guard** targets 1 filled trade per 10 bars; if filled trades fall more than 2 behind that schedule it churns the sleeve on a 3-bar clock (sell a trim if holding, else buy a lot) until the pace recovers. It almost never fires on dev but protects a quiet race window from failing the trade-count guardrail.

Every order carries `max_slippage_bps` 200 (the largest 1-minute move in dev is ~52 bps, so this almost never binds, but it stops a fill into a freak gap). Buys are sized to whatever cash is available down to the $100 minimum (never a fixed lot that cash cannot cover). Sells are sized in exact raw units (ceiling to the next 1e-8 BTC), never rounded up to a whole lot. Core/sleeve quantities and the trade count are tracked from the harness's own fill reports (orders tagged by client_id), never from an estimate, so a rejected order can never confuse the bookkeeping.

## Dev-window backtest (local grade-local, `--driver process`)

Measured on the frozen dev window (1,440 bars) with the kit's official grader, run twice — both runs reproduced byte for byte:

| Metric | Value |
|---|---|
| Net PnL | **+16.633230 USDC** |
| Return | 1.6633230% |
| Trades | 143 |
| Max drawdown | 0.033783372 (3.38%) |
| Sharpe (per bar) | 0.016341340 |
| Sortino | 0.025213859 |
| Fees | 6.599649 USDC |
| Net PnL at 2x fees | +9.908587 USDC |
| Rejected orders | 0 |
| Guardrails | met (trades ok, drawdown ok, compliant) |
| Determinism | two grade-local runs, identical action_log sha256 |
| action_log sha256 | `a2d7f55c039923af92c7b1a59de03c87982eed9fba3974e5eedf95092086779b` |
| result_sha256 | `4ebc92415eee11797df054561b5ec5df2958b33de6fa276727b8d8a4cd02045f` |
| seed | `15235762826471294754` |

Per 1-hour block PnL (USDC, 24 blocks of 60 bars): +5.75, −5.60, +3.24, −7.44, −1.03, −3.69, +0.86, −0.37, −10.71, −4.01, +3.78, +10.80, +5.58, +2.99, −1.90, −2.26, +12.05, +5.56, −0.38, −2.04, +1.72, +1.37, +2.74, −0.38.

Per 240-bar slice (fresh state per slice, the closest proxy for a race window): PnL −5.79, −6.54, −0.14, +2.36, +13.22, +4.78 with trades 27, 26, 22, 24, 25, 25 (minimum 22 — above the 20-trade guardrail in every slice).

## Sensitivity

Each row perturbs one parameter of the final design (own simulator, validated to reproduce grade-local exactly; synthetic = 35 random-walk 240-bar windows, drifts +0.5…−0.5 bp/bar):

| Variant | Dev PnL | Trades | Min slice trades | Synth min trades | 2x-fee dev PnL |
|---|---|---|---|---|---|
| **Final (core $750 staged, K6, lot $120, guard 1/10)** | **+16.63** | **143** | **22** | **23** | **+9.91** |
| Core $700 | +16.29 | 143 | 22 | 23 | +9.57 |
| Split 500/250 | +16.60 | 143 | 22 | 23 | +9.88 |
| Split 250/500 | +15.30 | 142 | 23 | 8 | +8.66 |
| Sleeve lot $110 | +16.52 | 143 | 22 | 23 | +9.80 |
| Sleeve lot $130 | +16.70 | 143 | 22 | 23 | +9.97 |
| Sleeve K5 | +14.37 | 155 | 26 | 23 | +7.13 |
| Sleeve K8 | +15.84 | 143 | 22 | 22 | +9.12 |
| Stage 2 at bar 15 / 60 | +16.63 | 143 | 22 | 23 | +9.91 |
| Core start bar 0 / 5 | +16.47 / +15.66 | 143 | 22 | 23 | +9.75 / +8.93 |
| Sleeve cap $240 | +16.63 | 143 | 22 | 23 | +9.91 |
| Guard 1/12 | +17.38 | 137 | 20 | 19 | +10.91 |

Every perturbation stays positive on dev and at 2x fees. The design is a plateau, not a peak: the chosen point is not a magic parameter. The guard at 1/12 is slightly better on dev but leaves only 20 trades in the worst slice (and 19 on synthetic windows), too close to the 20-trade guardrail, so 1/10 is kept.

## Honest expectation for the race

Race PnL is dominated by the core's beta to the 240-bar window return (roughly 0.75 × window return minus ~$2–4 of sleeve costs). On the 35 synthetic random-walk windows the mean PnL is about −$1.7 with a minimum of 23 trades. Flat or down race windows lose money; up windows win. The edge over the field is that the fast-trading baselines lose far more in the same conditions, and the bot is engineered to stay compliant (trade count and drawdown) in every tested window rather than to chase a single window's PnL.
