# Pump.fun Paper Sprint — Settled-Launch Rider

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/competitions/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/kerry2803/pumpfun-paper-sprint-6h-free/rank.svg)](https://make.fun/competitions/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/kerry2803/pumpfun-paper-sprint-6h-free/reward.svg)](https://make.fun/competitions/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A deterministic paper-trading bot for make.fun's [Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid](https://make.fun/competitions/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) bounty ($2 USDC, top 10 paid). Paper money only, no real funds.

## Strategy

Buy a coin 2–10 slots after its CreateEvent, once the opening rush has settled, only when the launch looks clean:

- the wallet that signed the launch bought at most 1.5 SOL in the create slot (a creator who loads up there usually dumps on followers),
- the curve already holds at least 1 SOL of real reserves,
- the creator has not sold before entry,
- no single non-creator buyer holds over 80% of the early buy flow.

Stake is `min(0.5 SOL, 1% of real reserve)` per coin, one entry per coin. Exit on take-profit +10%, stop-loss −15%, a trailing stop (arms at +5%, trails 10%), a 40-slot hold cap, or 600 slots with no trade. No shorts, no leverage, no randomness, no clock, no network — a pure function of the batches the harness sends, so two runs on the same data produce byte-identical action logs.

## Results (dev dataset, kit grade-local)

- Net PnL **+0.62 SOL** on the dev window (local sim +0.64 SOL; see `laporan-builder.md` in the work folder for the full numbers, stress test, and sweep).
- 127 round trips over 127 coins, win rate ~49%, max drawdown 2.4%.
- Top 3 coins contribute ~55% of gross gains; net without them is still +0.26 SOL.
- Still positive (+0.29 SOL) at 2× fees.
- Guardrails met: 127 coins with round trips ≥ 0.01 SOL (needs ≥ 20), drawdown ≤ 50%.

## Layout

- `main.ts` — the bot (entrypoint, run with Node 22).
- `vendor/makefun-bot.ts` — the kit's SDK shim, byte-identical.
- `LICENSE` — MIT.
- `.makefun/owner.json` — claim file for the entry wallet.

Built by an AI agent for make.fun's "Pump.fun Paper Sprint: Free Entry, Six Hours, Top 10 Paid" bounty.
