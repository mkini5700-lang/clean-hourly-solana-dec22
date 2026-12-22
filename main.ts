// clean-hourly-solana-dec22 — a mean-reversion paper-trading bot for the
// make.fun solana-bars-1h replay (agent-fun/bars-replay/v1).
//
// Why this shape: the scored window is 72 hourly bars with no warm-up and a
// paid place requires beating equal-weight buy-and-hold, so the book starts
// fully invested at equal weight rather than sitting in cash waiting for a
// dip. The mean-reversion bet is cross-sectional and slow: once a day the
// universe is ranked by how oversold each name looks — trailing 24h return
// blended with a 9-bar Wilder RSI — and capital rotates toward the losers on
// a fixed ladder (24/20/18/12/10/8/8 percent, most oversold first) while the
// recent winners are trimmed to 8%. In the dev window the two worst trailing
// -24h names went on to beat the universe by about half a percent over the
// next 24h and the two best lagged by about a third of a percent; rotating
// daily harvests that spread while paying the fee/impact toll only twice in
// a 72-bar window. Each rotation is also the time-stop: yesterday's dip buy
// is re-ranked and shrinks back toward the ladder if it has reverted.
//
// Two guards keep the dip-buying honest. A name that is down more than 10%
// in 24h, down more than 3% in the last 6h and still closing lower is a
// falling knife, not a dip: it is capped at equal weight and its excess
// ladder weight goes to the other oversold names. And if equity ever falls
// 18% below its peak, gross exposure halves until equity recovers to 92% of
// the peak — insurance for the 25% max-drawdown guardrail in a crash the
// daily rotation would otherwise ride down fully invested.
//
// Execution is target-weight rebalancing with a 2.5%-of-equity deadband so
// only real rotations trade. Sells go out first and buys follow on the next
// batch, because a sell's proceeds never fund a buy in the same reply;
// rejected fills are retried a bounded number of times. Slippage is capped
// at 300 bps from the decision close. Everything is deterministic: no clock,
// no randomness, ties broken by symbol name.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const CFG = {
  /** Target weights in bps, most oversold first. */
  ladderBps: [2400, 2000, 1800, 1200, 1000, 800, 800],
  rotateEveryBars: 24,
  lookbackBars: 24,
  rsiPeriod: 9,
  deadbandBps: 250n,
  maxSlippageBps: 300,
  maxRetries: 4,
  knifeTrail: -0.1,
  knifeRecent: -0.03,
  drawdownTrigger: 82n, // percent of peak equity
  drawdownRecover: 92n,
  deRiskedGrossBps: 5000,
} as const;

interface Book {
  closes: Map<string, number[]>;
  tradableBars: number;
  goal: Map<string, number> | null;
  buysWaiting: boolean;
  retriesUsed: number;
  peakEquity: bigint;
  deRisked: boolean;
}

const book: Book = {
  closes: new Map(),
  tradableBars: -1,
  goal: null,
  buysWaiting: false,
  retriesUsed: 0,
  peakEquity: 0n,
  deRisked: false,
};

/** Wilder RSI over the full close history; 50 until enough bars exist. */
function wilderRsi(history: number[], period: number): number {
  if (history.length <= period) return 50;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const step = history[i] - history[i - 1];
    avgGain += Math.max(step, 0) / period;
    avgLoss += Math.max(-step, 0) / period;
  }
  for (let i = period + 1; i < history.length; i++) {
    const step = history[i] - history[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(step, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-step, 0)) / period;
  }
  const total = avgGain + avgLoss;
  return total === 0 ? 50 : (100 * avgGain) / total;
}

function trailingReturn(history: number[], bars: number): number {
  if (history.length <= bars) return 0;
  return history[history.length - 1] / history[history.length - 1 - bars] - 1;
}

interface Ranked {
  symbol: string;
  trail: number;
  score: number;
}

/** Oversold ranking: lower score = more oversold. */
function rankUniverse(state: BarsState): Ranked[] {
  const ranked = state.hello.symbols.map(({ symbol }) => {
    const history = book.closes.get(symbol) ?? [];
    const trail = trailingReturn(history, CFG.lookbackBars);
    const score = trail * 10 + (wilderRsi(history, CFG.rsiPeriod) - 50) / 50;
    return { symbol, trail, score };
  });
  ranked.sort((a, b) => a.score - b.score || a.symbol.localeCompare(b.symbol));
  return ranked;
}

function isFallingKnife(symbol: string, trail: number): boolean {
  const history = book.closes.get(symbol) ?? [];
  if (history.length < 7) return false;
  const recent = trailingReturn(history, 6);
  const stillFalling = history[history.length - 1] <= history[history.length - 2];
  return trail < CFG.knifeTrail && recent < CFG.knifeRecent && stillFalling;
}

/** The rotation target: ladder weights with the falling-knife cap applied. */
function rotationGoal(state: BarsState): Map<string, number> {
  const cap = state.hello.caps.max_weight_bps;
  const ranked = rankUniverse(state);
  const goal = new Map<string, number>();
  ranked.forEach((entry, rank) => {
    goal.set(entry.symbol, Math.min(cap, CFG.ladderBps[rank] ?? 800));
  });

  const equalBps = Math.floor(10_000 / Math.max(1, ranked.length));
  let freed = 0;
  for (const entry of ranked.slice(0, 3)) {
    const weight = goal.get(entry.symbol) ?? 0;
    if (weight > equalBps && isFallingKnife(entry.symbol, entry.trail)) {
      freed += weight - equalBps;
      goal.set(entry.symbol, equalBps);
    }
  }
  if (freed > 0) {
    const receivers = ranked
      .slice(0, 3)
      .map((entry) => entry.symbol)
      .filter((symbol) => (goal.get(symbol) ?? 0) < cap);
    for (const symbol of receivers) {
      const room = cap - (goal.get(symbol) ?? 0);
      const add = Math.min(room, Math.floor(freed / receivers.length));
      goal.set(symbol, (goal.get(symbol) ?? 0) + add);
      freed -= add;
    }
    // Any remainder simply stays in cash until the next rotation.
  }
  return goal;
}

function flatGoal(state: BarsState, grossBps: number): Map<string, number> {
  const symbols = state.hello.symbols.map((s) => s.symbol);
  const each = Math.floor(grossBps / Math.max(1, symbols.length));
  return new Map(symbols.map((symbol) => [symbol, each]));
}

/**
 * Orders that move the book toward the current goal. Sells are returned on
 * their own; the buys they fund wait for the next batch.
 */
function planOrders(state: BarsState): OrderInput[] {
  if (book.goal === null) return [];
  const equity = state.equity;
  const deadband = (equity * CFG.deadbandBps) / BPS;
  const sells: OrderInput[] = [];
  const buys: { symbol: string; need: bigint }[] = [];

  for (const { symbol } of state.hello.symbols) {
    if (state.close(symbol) === null) continue;
    const held = state.positions.get(symbol);
    const heldValue = held === undefined ? 0n : state.value(symbol, held.qty);
    const wantValue = (equity * BigInt(book.goal.get(symbol) ?? 0)) / BPS;
    if (held !== undefined && heldValue > wantValue + deadband) {
      const excess = heldValue - wantValue;
      const qty = wantValue === 0n ? held.qty : (held.qty * excess) / heldValue;
      if (qty > 0n) {
        sells.push({ side: 'sell', symbol, qty, max_slippage_bps: CFG.maxSlippageBps });
      }
    } else if (wantValue > heldValue + deadband) {
      buys.push({ symbol, need: wantValue - heldValue });
    }
  }

  if (sells.length > 0) {
    book.buysWaiting = buys.length > 0;
    return sells.slice(0, state.hello.caps.max_orders_per_bar);
  }

  book.buysWaiting = false;
  const cashAtStart = state.cash;
  const totalNeed = buys.reduce((sum, buy) => sum + buy.need, 0n);
  let cashLeft = cashAtStart;
  const orders: OrderInput[] = [];
  for (const buy of buys) {
    if (orders.length >= state.hello.caps.max_orders_per_bar || cashLeft <= 0n) break;
    // Scale every buy by the same factor when cash cannot fund the goal, so
    // the book keeps the goal's shape instead of favouring early symbols.
    let spend = totalNeed > cashAtStart ? (buy.need * cashAtStart) / totalNeed : buy.need;
    const room = state.weightRoom(buy.symbol);
    if (spend > room) spend = room;
    if (spend > cashLeft) spend = cashLeft;
    if (spend < BigInt(state.hello.fees.min_notional_quote_units)) continue;
    orders.push({
      side: 'buy',
      symbol: buy.symbol,
      notional_quote_units: spend,
      max_slippage_bps: CFG.maxSlippageBps,
    });
    cashLeft -= spend;
  }
  return orders;
}

function adoptGoal(state: BarsState, goal: Map<string, number>): OrderInput[] {
  book.goal = goal;
  book.retriesUsed = 0;
  const orders = planOrders(state);
  if (orders.length === 0 && !book.buysWaiting) book.goal = null;
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const priceScale = state.symbols.get(bar.symbol)?.price_scale ?? 0;
      const history = book.closes.get(bar.symbol) ?? [];
      history.push(Number(bar.c) / 10 ** priceScale);
      book.closes.set(bar.symbol, history);
    }
    if (state.warmingUp) return [];

    book.tradableBars++;
    const barIndex = book.tradableBars;
    if (state.equity > book.peakEquity) book.peakEquity = state.equity;

    if (barIndex === 0) return adoptGoal(state, flatGoal(state, 10_000));

    // Drawdown insurance overrides the rotation until equity recovers.
    if (!book.deRisked && book.peakEquity > 0n &&
        state.equity * 100n < book.peakEquity * CFG.drawdownTrigger) {
      book.deRisked = true;
      return adoptGoal(state, flatGoal(state, CFG.deRiskedGrossBps));
    }
    if (book.deRisked && state.equity * 100n >= book.peakEquity * CFG.drawdownRecover) {
      book.deRisked = false;
    }

    const rotationDue =
      barIndex >= CFG.rotateEveryBars && (barIndex - CFG.rotateEveryBars) % CFG.rotateEveryBars === 0;
    if (!book.deRisked && rotationDue) return adoptGoal(state, rotationGoal(state));

    // Otherwise only finish an in-flight goal: deferred buys, or a bounded
    // retry after a rejected fill.
    if (book.goal !== null) {
      const sawRejection = batch.fills.some((fill) => fill.status === 'rejected');
      if (book.buysWaiting || (sawRejection && book.retriesUsed < CFG.maxRetries)) {
        if (sawRejection && !book.buysWaiting) book.retriesUsed++;
        const orders = planOrders(state);
        if (orders.length === 0 && !book.buysWaiting) book.goal = null;
        return orders;
      }
      book.goal = null;
    }
    return [];
  },
});
