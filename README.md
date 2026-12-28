# CallPay AI

**AI-translated phone calls, paid per minute in USDC on Solana.**

Built for the Colosseum Eternal hackathon (4-week sprint started 2026-12-28,
final submission 2027-01-25). The AI translation phone itself already exists
(Twilio + real-time speech translation); CallPay adds the on-chain payment,
settlement, and attestation layer around it. Voice runs off-chain — that is
the honest architecture, and the chain does what it is good at: payment,
per-minute settlement/refund, and tamper-evident call records.

## Honest status

- **Week 1 (this code): the payment layer.** Wallet connect, duration picker,
  USDC payment on **Solana devnet**, and a backend that verifies the payment
  on-chain and issues call credit.
- **Devnet only. No real funds.** The merchant wallet in the config is a
  placeholder whose private key was generated once and discarded — test
  tokens sent to it are unrecoverable. Replace it with your own wallet
  before receiving anything you care about.
- Not deployed anywhere; runs locally. No mainnet, no real users yet.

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
