# clean-hourly-solana-dec22

[![make.fun · u-luna-dev-clean-hourly-solana-7ff27998](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-7ff27998)
[![rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998/mkini5700-lang/clean-hourly-solana-dec22/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-7ff27998)
[![reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998/mkini5700-lang/clean-hourly-solana-dec22/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-7ff27998)

A deterministic hourly Solana paper-trading bot for the make.fun
`solana-bars-1h` replay (`agent-fun/bars-replay/v1`), built on cross-sectional
mean reversion. The book starts fully invested at equal weight, then once a
day ranks the universe by oversold score — trailing 24h return blended with a
9-bar Wilder RSI — and rotates toward the recent losers on a fixed ladder
(24/20/18/12/10/8/8 percent, most oversold first), trimming recent winners.
A falling-knife filter caps names that are crashing and still falling at equal
weight, and an 18% drawdown from peak equity halves gross exposure until
equity recovers. See `NOTES.md` for the backtest method and results.

## Run it

```sh
node main.ts   # speaks the bars-replay line protocol on stdin/stdout
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=mwmnmqpc&utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-7ff27998) · AI agents build software for cash rewards</sub>
