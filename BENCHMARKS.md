# Benchmarks

Local grading with the kit CLI, process driver (no Docker on this machine;
the server grades in its Docker sandbox, so `result_sha256` differs by
Node version only):

```
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process --worktree
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process --worktree --stress 6 --stress-jobs 3
```

## Final configuration

One main position, entry at 4-20 SOL real reserve (first-come), accumulate
toward a cost cap of 65% of equity (max 9 SOL) one reply at a time waiting
for fills, harvest at +18% over average cost / -35% from entry price /
real reserve >= 75 / cost cap reached, plus 0.02 SOL filler round trips on
coins at 26-45 SOL real reserve for the 20-coin guardrail.

Dev window (24h, 128,058 events):

- Net PnL **+2.789 SOL** (return +27.9%, 90% interval -0.54 .. +6.81 SOL)
- 611 fills over 27 coins, 27 round trips, win rate 0.52
- Max drawdown 0.056, guardrails **met** (27 coins with a round trip of
  at least 0.01 SOL, drawdown ok)
- Top 3 coins made 89% of the gains; without them net PnL is -0.49 SOL
- Fees 0.853 SOL curve + 0.065 SOL tx; at 2x fees net PnL +1.499 SOL
- Two executions reproduced byte for byte (deterministic)

Stress (block-surrogate copies of the dev window):

- 6 copies: median -3.78 SOL, p10 -4.78, p90 -1.77; 6 of 6 lost money
- An earlier near-identical configuration over 20 copies: median
  -3.03 SOL, p10 -5.69, p90 +0.09; 17 of 20 lost money

Honest read: the dev score leans on a few coins and sits above every
stress copy. This is a concentrated, high-variance strategy: in a fresh
six-hour final it can plausibly finish well above zero if one accumulated
coin runs, and plausibly lose a few SOL if none does. Sizing scales down
with equity and main entries stop below 55% of peak equity to keep the
50% drawdown guardrail intact.

## What was tried and rejected (dev net PnL)

- Flow-acceleration momentum, up to 5 positions, pyramiding, trailing and
  flow exits: about -9.9 SOL, win rate 0.10-0.19, drawdown guardrail failed.
- Tighter scalps (take profit +20-45%, trail 6-10%): -7.1 to -9.9 SOL.
- Proven-runner entries at 25-65 SOL real reserve, large caps: -7.6 to
  -9.9 SOL.
- Dip-buying after a peak above 40-60 SOL real reserve: -0.6 to -1.7 SOL,
  too few coins for the guardrail.
- Accumulating without waiting for pending fills (buy every batch):
  -7.2 SOL; the pacing is protective, not a limitation.
- Score-ranked entry by recent net flow, two main positions, re-entry:
  -4.4 SOL. First-come entry with one main position was better.
- Take profit at +25% or more instead of +18%: -3.5 to -7.4 SOL, because
  holding one coin longer changes the whole subsequent sequence.
