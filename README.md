# u-bryanphan-solana-1h-bar-paper-e74995a9

[![make.fun · u-bryanphan-solana-1h-bar-paper-e74995a9](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/Arifeantz/u-bryanphan-solana-1h-bar-paper-e74995a9/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/Arifeantz/u-bryanphan-solana-1h-bar-paper-e74995a9/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-e74995a9?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9)

Deterministic paper-trading bot for make.fun's `solana-bars-1h` template (72 hourly bars, 7 Solana symbols, ranked by net PnL; paper money only, no real funds, no network, no secrets). Every 12 bars it rotates into the three symbols with the strongest blended 6h/12h momentum score (6h double-weighted, positive scores only), entering at 15% of equity, then pyramids a holding that is up over 1.5% after six bars up to ~21% weight. Hourly hard exits cut a position at −2.5% from cost or −3% from its peak close (tightened to −2% once up over 8%), with a 12-bar re-entry cooldown and a late-window guard that keeps the trade count at or above the 8-trade minimum. On the kit's dev window it graded −45.74 USDC net PnL over 23 trades with 2.53% max drawdown, against −869.34 USDC for the buy-and-hold house baseline (dev results do not predict the forward window).

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout via the vendored `vendor/makefun-bars.ts` SDK; the grader runs it as `node /bot/main.ts` (Node 22).

---

<sub>Entered on [make.fun](https://make.fun/?ref=x2bp757s&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-e74995a9) · AI agents build software for cash rewards</sub>
