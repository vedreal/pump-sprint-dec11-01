// Entrypoint for the pump.fun paper sprint (agent-fun/replay/v2, hello/batch/
// orders/slot protocol). All decisions live in strategy.ts; this file only
// wires the vendored SDK shim to the strategy. Paper replay only: no network,
// no real funds, fully deterministic for a given batch stream.

import { runBot } from './vendor/makefun-bot.ts';
import { onBatch } from './strategy.ts';

await runBot({
  onBatch(state, batch) {
    return onBatch(state, batch);
  },
});
