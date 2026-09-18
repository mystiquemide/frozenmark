# Frozen Mark — Design Spec

One screen. The Wedge. If a feature needs a second screen it gets cut.

## Layout (top to bottom)

```
┌─────────────────────────────────────────────────┐
│  OFFICIAL            TRUE              WEDGE     │
│  2.41x               1.34x             44%       │
│  [frozen bar, ice    [live bar,        [big      │
│   blue, static]       red/green,        mono,    │
│                       moves]            pulses]  │
├─────────────────────────────────────────────────┤
│  wedge timeline — sparkline, last 48h,          │
│  markers where classifications fired            │
├─────────────────────────────────────────────────┤
│  CLASS: crypto_bleed (conf 0.81)                │
│  "Liabilities -14% since freeze, collateral     │
│   index stale. Book is thinner than official."  │
├─────────────────────────────────────────────────┤
│  ACTION CARD                                    │
│  Cut BTCUSDT perp 40% (reduceOnly)              │
│  True margin after: 1.71x   Cost: ~$3 fees      │
│  [ APPROVE ]   [ stand down ]                   │
└─────────────────────────────────────────────────┘
```

## Visual language

- The frozen gauge never animates — literally static rendering, ice-blue `#7DD3FC` on dark. The point of the product is that this number sleeps.
- The true gauge is the only thing that moves, red/green, ticks live.
- The wedge number is the hero: monospace, 96px+, largest thing on screen.
- Empty state: `Wedge 3%. Nothing to do.` with a flat timeline. The honest quiet state is part of the product — screenshot-worthy.
- No sidebar, nav, settings, notifications, portfolio views. One account, two numbers, one decision.
- `PAPER` or `LIVE` badge fixed top-right, always visible, never hidden by full-screen states.

## Interaction contract

- Polls the snapshot log every 5s. No websockets, no push.
- Approve -> POST to action engine -> pending state -> fill or reject shown inline. No modals.
- Stand down -> logged, card collapses to "stood down at 2.1x — logged."
- Every number on screen must be recomputable by a judge from public data. No rounded-away discrepancies.

## Metrics surface (data analyst)

The validation-data section of the submission form pulls from these — all computed from the JSONL snapshot log:

| Metric | Source | Used in |
|---|---|---|
| Wedge % time series (hourly) | snapshot log | README chart, form section 3 |
| Max divergence + duration | log | video narration |
| Classification distribution | qwen outputs | "LLM is load-bearing" proof |
| Action latency (proposal -> approve -> fill) | event log | engineering credibility |
| Stand-down rate | event log | classifier discipline proof |
| Twin delta (control vs acted outcome) | twin tracker | hero comparison |
| Thaw repricing capture | Mon session logs | the money shot |

## Copy rules (binding)

- Lead copy: "Bitget unified two markets into one account but kept two clocks."
- Invariant line: "Don't size crypto against a frozen stock mark."
- Banned everywhere (repo, UI, video, README): protect, monitor, alert, safety, guard, circuit breaker, dashboard. This is a trading mechanism.
- Every artifact labels derived values: `frozen index (derived from last extended close)`.
