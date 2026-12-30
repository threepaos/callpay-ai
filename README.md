# CallPay AI

**AI-translated phone calls, paid per minute in USDC on Solana.**

Built for the Colosseum Eternal hackathon (4-week sprint started 2026-12-28,
final submission 2027-01-25). The AI translation phone itself already exists
(Twilio + real-time speech translation); CallPay adds the on-chain payment,
settlement, and attestation layer around it. Voice runs off-chain — that is
the honest architecture, and the chain does what it is good at: payment,
per-minute settlement/refund, and tamper-evident call records.

## Honest status (Week 2–3 Verified)

- **Live Demo:** https://home.echangmedia.com/callpay/ (interactive form runs on **Solana Devnet**; real **Solana Mainnet** settlement verified below).
- **Commercial Clarity:** Priced at **$0.30 USDC/min ($0.005/s)**. Currently **no external paying users yet** and **no token launch** — pure utility.
- **1. Real-World Long-Call Stability (10-Minute Continuous Calls):** We have verified full **10-minute (599s)** continuous international AI-translated phone calls over Twilio + real-time voice AI — zero stream drops, natural voice quality, and automatic hangup upon balance/time exhaustion.
- **2. Solana Mainnet Micro-Settlement Proof (3-Hash Loop):** Using a non-custodial cold TokenPocket receiver (`FUNUT2JoW2pW5YMnpfMtEn8g51pKema78jQgmeYKP2ZY`) + isolated hot refund wallet (`Y2X5nzvSV7Zcur5U1BedJMPtKcocyCuiSW9ppxgikUD`), we verified the full mainnet loop with minimal real funds (`0.10 USDC` prepaid, `~10s × $0.005/s = $0.05` billed, `0.05 USDC` refunded):
  - **Payment (0.10 USDC):** [`3eZfNN...Veuk`](https://explorer.solana.com/tx/3eZfNNyhqVif53Nd4QdDvPMyzGpQWDsQcwPWUod2wbkN6af4bJtRgQzL4e1W4JtvxYJqPoUgiSkNTfPgezMMVeuk)
  - **Per-Second Refund (0.05 USDC):** [`3FpkQE...Qh3U`](https://explorer.solana.com/tx/3FpkQEiHuuTHqccMJ8nFoBc2pXsbqMgqsdSNX73CCBemjKq88WvFYxWmrqXP3UL3bHYq7rNtDCDACiSPeJPVQh3U)
  - **On-Chain Memo Attestation:** [`3HtRK5...1Wx8`](https://explorer.solana.com/tx/3HtRK58q4goEiKeNTtW5DRAGo8s4dQbg9N81H8b2yAi8LDbWQeVTPYTcwWq61MYhBFxef9xycaQU2vyjju4z1Wx8)
- **3. Honest Architecture & Load-Test Boundaries:**
  - **Metering & Trust Boundary:** Call duration is metered by Twilio carrier records + our backend, then hashed and anchored on Solana via the Memo program for tamper-evident auditability (honest hybrid architecture — we do not falsely claim a decentralized telecom oracle).
  - **Load-Test Scope:** Stepped load tests reached **952.7 RPS** (CallPay API), **1,290.9 RPS** (Solana Blinks endpoint), and **1,220.5 RPS** (Twilio gateway) with +4 MB RAM delta. These measure **server-side HTTP/gateway throughput**, separate from Solana on-chain RPC confirmation TPS.
  - **Anti-Loss Hardening:** 10x concurrent replay mutex (`409 Conflict`), auto 100% refund for failed or silent (`<10s`, 0 transcript) calls, `<0.01 USDC` dust guard, and 5/15/60m exponential backoff reconciler with 3x circuit breaker (`manual_review`).
- **4. Web2 Zero-Wallet & 5-Chain Gasless Onboarding Lab (Testnet Verified):**
  - Separate isolated entry at https://home.echangmedia.com/callpay/privy/ (does not alter the core wallet flow). Users log in via email/Google with Privy embedded wallets and pay **0 native gas** (strictly separated from the Solana Mainnet 3-hash proof above):
  - **Solana Devnet (0 SOL, merchant `feePayer` sponsored USDC payment):** [`3qbTWB...H8x2`](https://explorer.solana.com/tx/3qbTWBqP2mJ2hx9TQkoeuh5rUwMqcwZwUntgfTWZ2m2ov2x6PmpsWgRZruLMJP89vy1Rdkk8yJ3hj5jgVEqnH8x2?cluster=devnet)
  - **Base Sepolia (0 ETH, Privy/Alchemy sponsored):** UserOp `0x3b75574cd328bb58b4e1644187d5333a8e68b9fb9a0cb978c272011d466902f1`
  - **Arbitrum Sepolia (0 ETH, Privy/Alchemy sponsored):** UserOp `0x931526edb5e0790902e80ee1d8a53f3912b8184a4e0bd459214598c5201503ff`
  - **Polygon Amoy (0 POL, Privy/Alchemy sponsored):** UserOp `0xe37ea457d824a8f0c3d54a15803feedc165435fd4210299828834c829349c5f7`
  - **OP Sepolia (0 ETH, Privy/Alchemy sponsored):** UserOp `0x804570f8fa45236408bf72f532b4ca9470171c304233d5d8b77b4dfeb81e53f7`

## Architecture

```
┌─────────────┐   1. pick minutes, pay USDC    ┌──────────────────┐
│  index.html │ ─────────────────────────────► │  Solana (devnet) │
│ (Phantom/TP)│   SPL TransferChecked tx       │  USDC -> merchant│
└──────┬──────┘                                └────────┬─────────┘
       │ 2. POST { signature, minutes }                 │
       ▼                                                │ 3. getTransaction
┌─────────────┐   verify: tx succeeded, merchant        │    pre/post token
│   backend/  │   USDC balance delta >= price,   ◄──────┘    balances
│  server.js  │   mint + recipient match,
│  verify.js  │   signature not redeemed before
└──────┬──────┘
       │ 4. call credit issued (minutes)
       ▼
  Week 2: credit unlocks the AI translation call (Twilio);
          settle per minute actually used, refund the unused remainder.
  Week 3: hash of the call record (parties, duration, transcript hash)
          written on-chain as attestation.
  Week 4: polish, demo video, submission.
```

Key design choices:

- **Balance-delta verification.** The backend does not parse instructions;
  it checks how much the merchant's USDC balance actually increased in the
  transaction (`meta.preTokenBalances` / `postTokenBalances`, filtered by
  mint and owner). Paying a different token or a different recipient does
  not verify, and routed/multi-hop transfers still count correctly.
- **Replay protection.** A signature can be redeemed exactly once.
- **Overpayment buys time.** Credit minutes are computed from the amount
  actually received, not just the requested plan.
- **No build step, no npm dependencies.** One HTML file (Solana web3.js via
  CDN; SPL instructions encoded directly) and plain Node >= 18 for the
  backend (global `fetch` for JSON-RPC).

## Run the demo

You need: a Solana wallet — [Phantom](https://phantom.app/) extension set
to **Devnet** (Settings → Developer Settings → Testnet Mode / Devnet), or
**TokenPocket (TP wallet)** — plus devnet SOL for fees
([faucet.solana.com](https://faucet.solana.com/)) and devnet USDC
([faucet.circle.com](https://faucet.circle.com/) → Solana Devnet).

### TokenPocket notes

- Open the demo page **inside TP's built-in dApp browser** (Discover /
  DApp tab) with a **Solana** wallet selected; TP injects its Solana
  provider into the page and the "Connect wallet" button picks it up.
  Opening the page in a normal mobile/desktop browser will not find TP.
- The demo pays with **devnet** USDC, so TP must be switched to Solana
  devnet/testnet if your TP version allows network switching.
- **Known limitation:** some TokenPocket versions only expose Solana
  mainnet and offer no devnet switch. In that case the page can connect
  but the devnet payment cannot be completed from TP — use Phantom on
  devnet for the demo, or wait for the mainnet build. Do not send real
  mainnet USDC to the placeholder merchant wallet in this demo.

### Option A — page only (payment, no credit issuance)

```sh
cd callpay
python3 -m http.server 8000
# open http://localhost:8000
```

Connect your wallet (Phantom / TokenPocket), pick 5/10/30 minutes ($0.30/min), pay. The page shows the
transaction signature with a Solana Explorer (devnet) link.

### Option B — page + backend verification (issues call credit)

```sh
cd callpay
node backend/server.js          # listens on http://localhost:8787
```

Then set `CONFIG.backendUrl = "http://localhost:8787"` in `index.html`,
serve the page as in Option A, and pay. After confirmation the page calls
`POST /api/verify-payment` and displays the issued credit.

Verify a payment from the CLI instead:

```sh
node backend/verify.js <tx-signature> <minutes>
```

### Configuration

Frontend: the `CONFIG` block at the top of the script in `index.html`
(cluster, RPC URL, USDC mint, merchant wallet, price, backend URL).

Backend: environment variables `SOLANA_RPC_URL`, `USDC_MINT`,
`MERCHANT_WALLET`, `PRICE_PER_MINUTE_USD`, `PORT`. Defaults match the
frontend devnet demo. **The merchant wallet and mint must match between
frontend and backend**, or verification will (correctly) fail.

Devnet USDC mint: `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (6 decimals).

## Files

| File | What it is |
| --- | --- |
| `index.html` | Static demo page: wallet connect (Phantom / TokenPocket), plan picker, USDC payment, status + explorer link |
| `backend/verify.js` | Payment verification + credit issuance (module and CLI) |
| `backend/server.js` | Tiny HTTP stub: `GET /health`, `POST /api/verify-payment` |

## Known limits (Week 1 stub)

- Credits are in-memory; a backend restart loses them. Persistence is Week 2.
- Credit is not yet bound to a phone number or user account.
- The backend has no auth and permissive CORS — local demo only, do not
  expose it to the internet as-is.
- Single RPC, `confirmed` commitment. Mainnet would need a reliable RPC,
  `finalized` checks for larger amounts, and rate limiting.
- Refunds of unused minutes and on-chain call-record attestation are
  Weeks 2–3, not in this code yet.
- TokenPocket may not allow switching Solana to devnet (see TokenPocket
  notes above); the devnet demo payment then needs Phantom instead.
