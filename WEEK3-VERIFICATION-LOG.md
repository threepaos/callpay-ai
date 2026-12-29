# CallPay AI — Week 3 Verification & Audit Log (2026-12-29)

## 1. Solana Mainnet Small-Amount 3-Hash End-to-End Proof
- **Cold Merchant Receiver (TokenPocket, non-custodial)**: `FUNUT2JoW2pW5YMnpfMtEn8g51pKema78jQgmeYKP2ZY`
- **Dedicated Hot Refund Wallet (isolated)**: `Y2X5nzvSV7Zcur5U1BedJMPtKcocyCuiSW9ppxgikUD`
- **Real Mainnet Transactions (all `finalized`, 0 errors)**:
  1. **Payment (0.10 USDC)**: https://explorer.solana.com/tx/3eZfNNyhqVif53Nd4QdDvPMyzGpQWDsQcwPWUod2wbkN6af4bJtRgQzL4e1W4JtvxYJqPoUgiSkNTfPgezMMVeuk
  2. **Per-Second Refund (0.05 USDC)**: https://explorer.solana.com/tx/3FpkQEiHuuTHqccMJ8nFoBc2pXsbqMgqsdSNX73CCBemjKq88WvFYxWmrqXP3UL3bHYq7rNtDCDACiSPeJPVQh3U
  3. **On-Chain Memo Attestation**: https://explorer.solana.com/tx/3HtRK58q4goEiKeNTtW5DRAGo8s4dQbg9N81H8b2yAi8LDbWQeVTPYTcwWq61MYhBFxef9xycaQU2vyjju4z1Wx8
- **Reconciliation**: Confirmed on-chain TP balance `0.688352 USDC` (`0.5383 + 0.10 + 0.05`), logged to `reconcile.jsonl`.

## 2. Fault Injection, Cooldown & Circuit Breaker (Devnet)
- **Stage 1 (Dead RPC Injection)**: Caught in `911ms` (max 2 retries) → rolled back to `status: "settle_pending"`, entered `5m` cooldown.
- **Stage 2 (Auto-Recovery)**: Healthy Devnet RPC auto-settled → confirmed real Memo Tx `5KAoQr2Jbmg38fq56MJ7v2VyPdApmjni6PCsAJy9CK4EaSd35uuqio48NgV1frWDkwuYn2vrtkZomf7qYuw5Sc46` → transitioned to `settled`.
- **Stage 3 (3x Cap Circuit Breaker)**: Retry 2 → `15m` cooldown; Retry 3 → `manual_review` + Telegram alert, permanently halts retries (zero wasted Gas).
- **Min-Refund Guard**: `refundUsd < 0.01 USDC` skips on-chain refund tx (ledger + Memo only) to prevent gas inversion.

## 3. Silent/Failed Call Full-Refund Self-Test (4/4 Passed)
- Silent 8s call (`completed`, empty transcript) → auto-converted to `call_failed`, `0 USDC` charged, `1.5 USDC` full refund.
- Explicit `call_failed` (busy/no-answer) → `0 USDC` charged, `1.5 USDC` full refund.
- Normal 60s call → `0.30 USDC` charged, `1.20 USDC` refunded.
- Short 8s call with valid transcript → `0.04 USDC` charged, `1.46 USDC` refunded.

## 4. Concurrency, Replay Protection & Load Test
- **10x Concurrent Same-Signature Replay**: `1` entered on-chain check, `9` blocked immediately with `409 Conflict` (`inFlight` mutex).
- **Stepped Load**: CallPay 50-conc `952.7 RPS` (P99 `91.4ms`), Blink 30-conc `1290.9 RPS` (P99 `32.2ms`), Twilio 20-conc `1220.5 RPS` (P99 `28.2ms`), 0% errors, `+4MB` RAM delta.
