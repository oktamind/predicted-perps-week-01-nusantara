# Research notes

90 days of hourly Hyperliquid candles for BTC, ETH, SOL, HYPE, XRP.
Assumed cost 5bp per unit turnover. Rolling 7-day windows scored with
annualised MPPM(gamma=10) over daily splits.

- Fast directional trend/momentum (4-12h rebalance): total -10% to -25%,
  turnover 80-220x equity. Churn kills it.
- Mean reversion alone: negative at every speed tested.
- Cross-sectional (dollar-neutral) 72h momentum, gross 1.4, 48h rebalance:
  total +17.6%, median 7d MPPM +0.47, P(MPPM>0) 0.66, thirds +9.0/+6.4/+1.4.
- Directional 168h momentum, gross 0.5, 24h rebalance: total +12.9%,
  median 7d return +1.11%, thirds +0.4/+7.3/+5.4.
- Final blend trades at most daily (fills + fee control): 65% XS-72h at
  0.95 gross + 35% directional-168h at 0.40 gross, per-coin cap 0.35,
  deadband 3.5% of equity, order chunks capped at 20% of equity.
- Risk: -2.5% day-loss flatten + 12h pause; gross halved above +3% equity;
  hard flatten 2h before the 2027-01-02T23:48Z deadline.
