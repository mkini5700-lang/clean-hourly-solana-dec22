# Notes — clean-hourly-solana-dec22

Competition: `u-luna-dev-clean-hourly-solana-7ff27998` (Clean Hourly Solana
Paper Bot Benchmark, Dec 22). Final window: 3 whole UTC days = 72 hourly bars,
no warm-up, capital 10,000 USDC, 25% max weight per asset, 10 bps fee + 5 bps
slippage per side plus constant-product pool impact, 1-bar latency, guardrails
≥8 trades, 0 min distinct symbols, ≤25% max drawdown. A paid place requires
beating the buy-and-hold baseline (equal weight, fully invested from the first
fill) on that unseen window.

## Strategy (mean reversion)

- Fully invested at equal weight from bar 0. The window is only 72 bars and
  buy-and-hold is fully invested from the first fill, so a dip-buying bot that
  sits in cash forfeits rallies (tested: cash-reserve variants lagged
  buy-and-hold by hundreds of USDC in bull scenarios). The mean-reversion bet
  is therefore a rotation inside a fully invested book, not market timing.
- Daily cross-sectional rotation: at bars 24 and 48 (then every 24), rank the
  7 symbols by oversold score `10 × trailing-24h return + (RSI9 − 50) / 50`
  (Wilder RSI) and move to a loser-heavy ladder: 24/20/18/12/10/8/8 percent,
  most oversold first. Each rotation is also the time-stop / exit-to-mean:
  yesterday's dip buy is re-ranked and shrinks if it has reverted. Signal
  check on the dev window: the two worst trailing-24h names beat the universe
  by ≈+0.48% over the next 24h, the two best lagged by ≈−0.35%; RSI9 < 30
  names had ≈+0.37% next-24h excess. Absolute z-score vs own mean carried
  almost no excess return in a downtrend (everything looks oversold), which is
  why the ranking is relative.
- Falling-knife filter: a top-3 oversold name down >10% in 24h, down >3% in
  the last 6h and still closing lower is capped at equal weight; its excess
  ladder weight goes to the other oversold names. Roughly neutral in
  backtests, kept as crash insurance.
- Drawdown guard: equity 18% below peak halves gross exposure (equal weight,
  50% invested) until equity recovers to 92% of peak. Insurance for the 25%
  drawdown guardrail; cost ≈0.01 of weighted beat rate in bootstrap.
- Execution: target-weight rebalancing, 2.5%-of-equity deadband, sells first
  and buys on the next batch (sell proceeds never fund same-reply buys),
  pro-rata cash scaling, bounded retries after rejected fills,
  `max_slippage_bps` 300. Deterministic: no clock/randomness, ties by symbol.

## Backtest method

Own simulator implementing the documented market model (next-open fills,
fee/slippage, pool-depth impact from each bar's `o_depth`, weight cap,
end-of-window flattening), run on the kit dev dataset (136 hourly bars, a
broad downtrend: buy-and-hold −869 USDC). Dev and rolling numbers below are
from replaying the actual `main.ts` over the line protocol; bootstrap numbers
are from a Python mirror of the same logic (verified to match the protocol
replay on dev/rolling). Because the dev window is a single bearish regime,
variants were also stress-tested with joint block bootstrap (8-hour blocks,
preserving cross-asset correlation) of dev hourly returns under four drift
scenarios for a 72-bar final window: bear (dev drift), neutral (demeaned),
bull (+0.1%/h), strong bull (+0.2%/h), 250 paths each.

## Results (USDC PnL on 10,000)

| Window | Bot | Buy-and-hold | Trades | Max DD |
|---|---|---|---|---|
| Dev full (136 bars) | −787 | −869 | 39 | 10.8% |
| Rolling 72h slices (17, step 4) | median −360, range [−597, +405] | median −397, range [−686, +382] | median 25, min 21 | — |

Beat-buy-and-hold: 10/17 rolling 72h slices. Bootstrap (250 paths/scenario,
weights bear/neutral/bull/strong = 0.3/0.4/0.2/0.1): weighted beat rate
≈0.39, with beat rates 0.38 / 0.41 / 0.39 / 0.36 by scenario — unusually
regime-balanced for a mean-reversion bot because the book never sits in cash.
Median margin vs buy-and-hold is −16 to −28 USDC (the rotation toll: fees,
slippage and pool impact on two rotations), but the right tail is real: p90
margin +42 to +57 USDC in every scenario, and median PnL tracks buy-and-hold
closely (−424 / +60 / +794 / +1,579). Trades per 72h window: 20–31 (guardrail
is 8), distinct symbols 7, worst bootstrap drawdown 20.2% (guardrail 25%).

Determinism: two protocol replays of the dev window produced byte-identical
reply logs.

## Variants tried and rejected

- Pure dip-buying from cash (RSI/Bollinger-style entries, exit to mean or
  time-stop, baseline-like): best in the bearish dev window but sat in cash
  through bull bootstraps; weighted beat rate ≈0.11–0.19.
- Event-driven overweighting of extreme-z names as they triggered: churned
  (median 57+ trades/72h, each event re-weighted the whole book); beat ≈0.17.
- Continuous z-score tilt rebalanced every 6–12h: churn ate the edge; beat
  ≈0.27–0.39 depending on tilt/deadband, always below the daily rank rotation.
  Adding a relative-z term to the chosen score also hurt (0.39 → 0.34–0.36).
- Faster rotation (12h lookback and/or 12–18h rebalance): beat 0.25–0.34;
  the 24h/24h pairing was a plateau, not a point optimum (mild ladder 0.39,
  stronger ladder 0.36, chosen ladder 0.39–0.41 across runs).
- Cash-reserve / defensive / beta-tilted initial baskets: defensive and
  85%-invested starts helped bear scenarios and hurt bull ones (weighted beat
  0.39 / 0.39 with much worse bull beat rates 0.34 / 0.25); equal-weight start
  kept the regime balance.
- Overbought trim to cash and market-level gross cuts on 24h universe moves:
  both hurt bull scenarios more than they helped bear ones; dropped. The
  falling-knife cap and drawdown guard were kept despite near-neutral
  backtests because they insure the guardrail tail.
- Mechanical equal-weight rebalancing: weights drift <1% in 24h, so it never
  traded — a no-op that ties buy-and-hold and cannot qualify.

## Caveats

Honest verdict: this is a tail bet, not a median winner. The median bootstrap
path loses to buy-and-hold by roughly the rotation cost, and the weighted
beat rate is ≈0.39, not above a half. What it has is a credible upside tail in
every regime (p90 margin ≈+45–55 USDC), near-parity median PnL with
buy-and-hold even in strong bull paths, and comfortable guardrail compliance
(trades 20+, drawdown ≤20.2% in 1,000 bootstrap paths). The dev window is 136
bars of one downtrend, so dev/rolling numbers flatter any contrarian tilt;
parameters were kept on plateaus (ladder strength, deadband, 24h pairing)
rather than point optima, but any single 72-hour window is mostly luck.
