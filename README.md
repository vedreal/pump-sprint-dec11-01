# Pump Sprint: Concentrated Accumulation, Paced Harvest

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/vedreal/pump-sprint-dec11-01/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/vedreal/pump-sprint-dec11-01/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A deterministic paper-trading bot for the pump.fun replay harness
(`agent-fun/replay/v2`, Node 22, `main.ts` entrypoint). No network, no real
funds, no randomness: the same batch stream always produces the same orders.

## Strategy

- **Concentrated accumulation.** One main position at a time. A coin becomes
  a candidate once it has attracted real money (4-20 SOL real reserve on its
  bonding curve). The bot then pyramids toward a large cost cap (about 65%
  of equity, up to 9 SOL, scaling down after losses) one reply at a time:
  the per-reply buy cap is 1% of real reserve, and waiting for each fill to
  report back paces the buying so it does not average blindly into a dump.
- **Harvest rules.** Sell the whole position at +18% over average cost, at
  -35% from the entry price, when the cost cap is reached, or into strength
  before bonding-curve completion (real reserve >= 75 of ~85).
- **Guardrail fillers.** The minimum bar needs round trips of at least
  0.01 SOL on at least 20 coins. Beside the main position the bot runs
  tiny 0.02 SOL filler round trips on coins above the main entry range
  (so they never steal a main candidate), paced to stay ahead of the
  requirement inside a six-hour final.
- **Drawdown guard.** Main entries stop if equity falls below 55% of its
  peak, respecting the 50% maximum-drawdown guardrail.

What did not work, and was removed after local grading: chasing vertical
flow with many small positions, tight trailing stops, score-ranked entry
by recent net flow, averaging down without pacing, and dip-buying after a
peak. See `BENCHMARKS.md` for the local grade and stress numbers.

## Layout

- `main.ts` — entrypoint wiring the SDK shim to the strategy.
- `strategy.ts` — all trading decisions and tunable parameters.
- `vendor/makefun-bot.ts` — byte-identical copy of the kit SDK shim
  (`sdk/ts/makefun-bot.ts`), as the kit instructs.
- `BENCHMARKS.md` — grade-local dev and stress results.
- `LICENSE` — MIT.
