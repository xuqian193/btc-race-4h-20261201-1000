# BUILD-NOTES — btc-race-4h-20261201-1000

Builder's notes: how the bot was designed, tuned, and verified. The strategy and
parameters are my own work for this kit's dev window; prior fields' BUILD-NOTES
were read only for process and pitfalls, and no code or parameters were copied.

## 1. Kit and rules (read in full)

- Kit: `btc-race-4h-20261201-1000-kit` — RULES.txt (427 lines), competition.yaml,
  kit.json, dataset (1,440 bars), sdk/makefun-bars.ts, baselines, cli/makefun.mjs.
- Trade cbBTC/USDC on 1-minute bars; $1,000 paper; race 4 hours (240 bars) starting
  2026-12-02 10:15 UTC; deadline 2026-12-02 10:00 UTC; prizes $100 (1st $20 … 50th $1).
- Dev gate: latest dev grade on the frozen 24h dev window must have net PnL > $0
  after all fees. Race guardrails: ≥20 trades, max drawdown ≤25%, else ranked below
  all compliant entries. Rank by race-window net PnL.
- main.ts at repo root, Node 22, erasable TS only, import only
  `./vendor/makefun-bars.ts`; no Date/Math.random/process.env/fetch/fs/eval; no
  network/clock; deterministic (two runs' action logs byte-identical).
- Fees 4bps + slippage 2bps + constant-product impact vs fill bar's open depth;
  orders decided on bar k fill at bar k+1 open; max 16 orders/reply; buy ≥$100;
  sell ≥$100 at latest close unless it empties the position; max weight 100% of
  equity; long only, no leverage; final flatten at last close vs close depth.
- **No warm-up bars**: competition.yaml has no `warmup_bars` (grep confirmed).
  Race window = 240 bars, bot starts cold. Decisive design constraint: indicators
  must seed fast; a 240-bar momentum can never fire on the race window.
- Repo must be created after 2026-12-01 10:00 UTC, OSI license (MIT, xuqian193, 2026).
- Known pitfall: in the grader sandbox, do NOT chmod/rmSync the `/output` directory
  itself — only mkdir + write files; chmod only inside try/catch. (This bot writes
  nothing to /output at all; it only returns orders.)

## 2. Dev-window statistics (measured with /tmp/analyze_dev.py, 2026-12-01)

- 1,440 bars, 2026-11-30 10:01 UTC → 2026-12-01 10:00 UTC, 0 gaps.
  First close $59,207.20, last $60,925.69, total **+286.1 bps**.
  Min close $57,832.10, max $61,219.06, range 569.1 bps.
- Flat bars 134 (9.3%). 1m log returns: mean +0.199 bps, sd 7.48, median 0.00,
  median |.| 3.21; max +52.2, min −51.6; |r|>10bps 12.0%, >25bps 1.0%, >50bps 0.1%.
- Autocorr lag1 +0.108, lag2 −0.010, lag5 +0.036, lag10 +0.006, lag15 +0.038,
  lag30 −0.014, lag60 +0.039. Forward returns after up/down bar are dominated by
  drift (+0.2bp/bar); no exploitable 1m momentum beyond drift.
- Multi-bar returns: 240-bar sd 128 bps, P50 +43.4, P90 +213.5. W240 "up" bucket
  (+50..+150 bps) has forward 60-bar mean +71.9 bps and 120-bar +88.6;
  "strong" (>150) mean-reverts (−6.5 over 60 bars).
- 6h blocks: −60.8 / +12.6 / +261.0 / +71.4 bps. 2h blocks: +20.2, −25.9, −32.6,
  +5.4, −125.9, +147.4, +101.2, −16.3, +192.5, −16.5, +40.3, +43.5 bps.
  Biggest 10-bar moves: −91.0 @ bar 321, +126.8 @ bar 972.
- Pool o_depth: min $543,304, median $754,392, max $1,120,744. $1,000 buy impact
  ~13.3 bps at median depth; full-size round trip ~38.5 bps; $100 round trip
  ~14.7 bps.
- Per-240-bar slice buy-and-hold PnL (approx): −$0.57, −$2.72, +$2.15, +$8.49,
  +$17.60, +$8.38.

## 3. Baselines on dev (grade-local, --driver process --worktree --json)

| Baseline | Net PnL | Trades | MaxDD | Fees |
|---|---|---|---|---|
| buy-and-hold | +25.315108 | 1 | 0.0331 | 0.810291 |
| hold-cash | 0.00 | 0 | — | 0 |
| momentum | +19.378404 | 1 | 0.0331 | 0.807915 |
| ema-cross | −74.318346 | 56 | 0.0799 | 21.563135 |
| adx-momentum | −53.906035 | 28 | 0.0584 | 10.757010 |
| rsi-bollinger | −13.568049 | 14 | 0.0190 | 5.552775 |

Conclusion: fast trend systems whipsaw badly; the window rewards being long the
trend, not fast trading. Buy-and-hold is the PnL leader but fails the race's
≥20-trade guardrail with 1 trade.

## 4. Simulator

I built my own exact-integer simulator (/tmp/sim.py) from the harness source
(sim/bars/engine.ts): constant-product pool, buy spend = notional×9996/10000,
price = open×10002×M/10000, qty truncation; sell price = max(1, open×9998/
(10000×M)), proceeds = gross×9996/10000; max_slippage vs decision-time close;
decision checks (min notional, cash, weight cap, sell sub-$100 unless emptying);
flatten at last close vs c_depth; equity per bar close; maxDD; per-block PnL.
Validated against grade-local on three baselines to the last unit:
buy-and-hold +25.315108 / 1 trade / maxDD 0.033054878 / fees 0.810291;
momentum +19.378404; ema-cross −74.318346 / 56 trades / fees 21.563135.
(Sharpe/Sortino definitions differ slightly from the grader — README uses
grade-local values.) The simulator passes fills back to decide() with tags, so
lot/tranche bookkeeping is fill-driven, exactly like the final bot.

## 5. Strategy research (all numbers via the simulator; eval = full dev + 6
##    fresh-state 240-bar slices + 35 synthetic random-walk windows)

Design constraint discovered early: the race window is 240 bars with no warm-up,
so slow indicators (W240 momentum, SMA-seeded EMA 48/144) cannot work there;
EMAs must be first-close-initialized to be live from bar ~1.

- Rider alone (W240 mom [50,150] → top-up $1,000, trails 90/150, hard stop 200,
  mom<0 exit): +$21.38 on dev, 3 trades — great on dev, useless on race (never
  fires in 240 bars). W120 rider negative (−$6.76…−$12.52). REJECTED as race engine.
- Ladder alone (EMA-gated, $100 lots): EMA(48/144) +$7.8…+$15.9 but only 10–28
  trades on dev (pace 2–5 per 240 bars) — fails race trade count. EMA(12/48)
  ladder: 58–64 trades but ~+$1 PnL (whipsaw).
- Dip scalp alone (buy dip below 10/20-bar high, target +25–30 bps, stop 60 bps,
  $110 lots, max 5 lots): gated by EMA(48/144) SMA-seeded +$2.4–3.8, 90–133
  trades; with fast gates (EMA 12/48, 8/21, W60 mom) it LOSES −$4…−$9.5 and
  slice trade counts collapse (min 0). Ungated loses −$5…−$9. REJECTED as
  primary engine.
- Core + cadence sleeve (chosen architecture): a large early core captures
  drift/trend; a small sleeve churns $100–120 lots on a 6-bar return-sign
  cadence for trade count.
  - Core: buy early (bar 1), hold to end, NO trailing/hard-stop exits (tested:
    trail 120 → dev −$7.78 vs +$24.15 hold; hard −100 → −$11.80; exits hurt —
    pullbacks recover). Core $1,000 single buy at bar 5: dev +$24.15, 1 trade.
  - Sleeve cadence: every K bars, if K-bar return ≥0 buy a $120 lot (cap $300),
    if <0 trim $105 worth. K=6 is the sweet spot: K=4 dev −$0.38 (too much
    churn), K=5 dev +$4.83, K=6 dev ~+$11–13, K=8 min slice trades 18 (fails),
    K=10 min 14 (fails).
  - Gated sleeve buys (EMA gate) REJECTED: min slice trades 7.
  - Dead zone on sleeve signal (±5/±10 bps) REJECTED: kills trade count
    (synthetic min 5/3).
  - Sleeve lots must be ≥$110 (a $100 lot that loses any money can't be sold
    alone — below $100 min notional unless emptying the position). $120 chosen.
  - Core size: $800–850 starves the sleeve (13 / 5 trades per slice — fails).
    $700–750 works. $750 staged is best.
  - Staged core (small real improvement): $375 at bar 1, +$375 once
    since-start return > 0 after bar 30. Dev +$13.67 vs +$13.30 unstaged;
    synth mean −$1.92 vs −$2.24. Split 250/500: dev +$12.60, synth mean −$1.63,
    min slice 25.
- Pace guard: target 20 trades/240 bars = 1 per 12 bars (retuned to 1 per 10 in
  tests); if trades fall behind schedule by >2, sleeve churns forcibly every 3
  bars (sell trim if holding else buy). Rarely fires on dev but protects quiet
  race windows.

## 6. Two bugs found and fixed during tuning

1. **Sleeve residual stall.** Trimming $105 from a $120 lot leaves a ~$15
   residual; repeated trims can leave a sub-$100 aggregate that cannot be sold
   (min notional) while cash is low — the sleeve stalls permanently. Two
   candidate fixes were tested:
   - "Sell-all" (trim sells everything if the remainder would be <$100):
     dev +$5.83, 200 trades, min slice 30 — but 2x-fee dev PnL **−$3.75**
     (too much churn).
   - "Skip" (skip the trim when the remainder would be sub-$100): dev
     **+$16.63**, 143 trades, min slice 22, 2x-fee dev **+$9.91**.
   The skip variant wins decisively on every PnL metric with adequate trade
   counts, and is the final design.
2. **Cash precondition bug.** The buy branch required `cash >= lot size` before
   buying, but the buy is already `min(lot, cash, equity - position)` and only
   needs `cash >= $100` (the minimum notional). With cash $115 and a $120 lot
   the sleeve was blocked from buying AND from selling (remainder sub-$100),
   stalling the whole sleeve (5 trades on dev in the first skip test). Fixed to
   `cash >= $100` in all buy branches; the bot now always uses whatever cash is
   available down to the $100 minimum.

## 7. Final parameters and sensitivity

Final: core $750 staged ($375 at bar 1, +$375 once since-start return > 0 after
bar 30; hold to end, no exits); sleeve cadence K=6, $120 lots, cap $300,
trim $105 (skip if remainder sub-$100), pace guard 1 trade / 10 bars, catch-up
spacing 3, max_slippage 200 bps.

Sim / grade-local: dev PnL **+$16.63**, 143 trades, maxDD 3.38%, slices PnL
[−5.79, −6.54, −0.14, +2.36, +13.22, +4.78], slice trades [27, 26, 22, 24, 25,
25] (min 22), synthetic mean −$1.67, synthetic min trades 23, 2x-fee dev
+$9.91. Sensitivity (see README table): every single-parameter perturbation
(core 700, splits 500/250 and 250/500, lots 110/130, K5/K8, stage-2 at bar 15/60,
core start 0/5, cap 240, guard 1/12) stays positive on dev (+$14.37…+$17.38)
and at 2x fees (+$7.13…+$10.91). Guard 1/12 is slightly better on dev (+$17.38)
but leaves only 20 trades in the worst slice (19 synthetic) — too close to the
guardrail, so 1/10 is kept. The design is a plateau, not a peak.

## 8. Verification

- `vendor/makefun-bars.ts` copied byte-identical from the kit SDK;
  sha256 9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8.
- grade-local run twice (`--driver process --worktree --json`):
  net PnL +16.633230, trades 143, maxDD 0.033783372, Sharpe 0.016341340,
  Sortino 0.025213859, fees 6.599649, 2x-fee PnL +9.908587, rejected 0,
  compliant true. action_log sha256
  a2d7f55c039923af92c7b1a59de03c87982eed9fba3974e5eedf95092086779b (identical
  both runs), result_sha256
  4ebc92415eee11797df054561b5ec5df2958b33de6fa276727b8d8a4cd02045f,
  snapshot_sha256 71b0f385f031052adfbfa39f6cd94651d0fe97142d58ee976fc305501cca97e6,
  seed 15235762826471294754.
- Note: the process driver records a different result_sha256 than the server
  (Node version in the harness string); the score itself is unaffected.
- The TypeScript bot reproduces the simulator's numbers exactly (PnL, trades,
  maxDD, 2x-fee PnL all match to the last unit), confirming a faithful port.

## 9. Risks and open points

- Race PnL is dominated by the core's beta to the 240-bar window return
  (≈0.75 × window return − ~$2–4 sleeve costs). Flat/down race windows lose
  money; the edge is relative (fast-trading bots lose far more) and in
  compliance (trade count, drawdown) in every tested window.
- The 250/500 core split showed one synthetic window with only 8 trades; the
  chosen 375/375 split has synthetic min 23. The split matters for cash
  availability, not just PnL — do not change it without re-running the
  synthetic sweep.
- The pace guard is the only protection for a very quiet race window; it was
  validated on synthetic windows (min 23 trades) but a real window flatter than
  any synthetic one could still approach the 20-trade line. The guard fires
  from bar ~30 onward whenever the pace slips, which is the earliest it can
  know the pace is bad.
