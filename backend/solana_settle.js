"use strict";
const fs = require("fs");
const crypto = require("crypto");
const {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} = require("@solana/web3.js");
const {
  getAssociatedTokenAddressSync,
  createTransferCheckedInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
} = require("@solana/spl-token");

const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const KP_PATH = "/root/callpay/data/merchant-keypair.json";

function loadMerchantKeypair() {
  const raw = JSON.parse(fs.readFileSync(KP_PATH, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

async function withRetry(fn, retries = 2, delayMs = 800) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < retries - 1) await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw lastErr;
}

async function buildBlinkPaymentTx({ rpcUrl, usdcMint, usdcDecimals = 6, pricePerMinuteUsd = 0.3, payerAccount, minutes = 5 }) {
  const conn = new Connection(rpcUrl, "confirmed");
  const merchant = loadMerchantKeypair().publicKey;
  const payer = new PublicKey(payerAccount);
  const mint = new PublicKey(usdcMint);
  const mins = Math.max(1, Math.min(120, Math.floor(Number(minutes || 5))));
  const amountBaseUnits = BigInt(Math.round(mins * pricePerMinuteUsd * 10 ** usdcDecimals));

  const fromAta = getAssociatedTokenAddressSync(mint, payer);
  const toAta = getAssociatedTokenAddressSync(mint, merchant);

  const { blockhash } = await withRetry(() => conn.getLatestBlockhash("confirmed"));
  const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
    createAssociatedTokenAccountIdempotentInstruction(payer, toAta, merchant, mint),
    createTransferCheckedInstruction(fromAta, mint, toAta, payer, amountBaseUnits, usdcDecimals)
  );
  const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  return {
    transaction: serialized,
    message: `CallPay AI: ${mins} min (${(mins * pricePerMinuteUsd).toFixed(2)} USDC) on Solana Devnet`,
  };
}

async function settleAndAttest({
  rpcUrl,
  usdcMint,
  usdcDecimals = 6,
  pricePerMinuteUsd = 0.3,
  creditId,
  payerWallet,
  paidUsd,
  usedSeconds,
  reason = "completed",
  callSummary = "",
}) {
  const conn = new Connection(rpcUrl, "confirmed");
  const merchant = loadMerchantKeypair();
  const mint = new PublicKey(usdcMint);

  // If call failed to connect, OR ultra-short (<10s) with no transcript (e.g. silent audio), automatically refund 100% of paid USDC
  const rawUsedSec = Math.max(0, Math.round(Number(usedSeconds || 0)));
  const effectiveReason = (reason === "call_failed" || (rawUsedSec < 10 && !String(callSummary || "").trim())) ? "call_failed" : reason;
  const safeUsedSec = effectiveReason === "call_failed" ? 0 : rawUsedSec;
  const usedUsd = Math.min(paidUsd, Number(((safeUsedSec / 60) * pricePerMinuteUsd).toFixed(6)));
  const refundUsd = Number(Math.max(0, paidUsd - usedUsd).toFixed(6));
  const refundBaseUnits = BigInt(Math.round(refundUsd * 10 ** usdcDecimals));

  const summaryHash = crypto
    .createHash("sha256")
    .update(String(callSummary || `${creditId}:${safeUsedSec}:${reason}`))
    .digest("hex")
    .slice(0, 16);

  const memoText = `CallPay|v1|${creditId}|reason=${effectiveReason}|used=${safeUsedSec}s|paid=${paidUsd}|refund=${refundUsd}|hash=${summaryHash}`;

  let refundTx = null;
  let refundNote = null;
  let memoTx = null;
  let memoNote = null;

  const MIN_ONCHAIN_REFUND_USD = Number(process.env.MIN_ONCHAIN_REFUND_USD || 0.01);
  if (refundUsd > 0 && refundUsd < MIN_ONCHAIN_REFUND_USD) {
    refundNote = `skipped_below_min_threshold(${refundUsd}<${MIN_ONCHAIN_REFUND_USD})`;
  } else if (refundBaseUnits > 0n && payerWallet) {
    try {
      const payerPubkey = new PublicKey(payerWallet);
      const fromAta = getAssociatedTokenAddressSync(mint, merchant.publicKey);
      const toAta = getAssociatedTokenAddressSync(mint, payerPubkey);
      const tx = new Transaction().add(
        createAssociatedTokenAccountIdempotentInstruction(merchant.publicKey, toAta, payerPubkey, mint),
        createTransferCheckedInstruction(fromAta, mint, toAta, merchant.publicKey, refundBaseUnits, usdcDecimals)
      );
      refundTx = await withRetry(() => sendAndConfirmTransaction(conn, tx, [merchant], { commitment: "confirmed" }));
    } catch (err) {
      refundNote = err.message;
    }
  }

  try {
    const memoIx = new TransactionInstruction({
      keys: [{ pubkey: merchant.publicKey, isSigner: true, isWritable: false }],
      programId: MEMO_PROGRAM_ID,
      data: Buffer.from(memoText, "utf8"),
    });
    const tx = new Transaction().add(memoIx);
    memoTx = await withRetry(() => sendAndConfirmTransaction(conn, tx, [merchant], { commitment: "confirmed" }));
  } catch (err) {
    memoNote = err.message;
  }

  return {
    creditId,
    reason: effectiveReason,
    usedSeconds: safeUsedSec,
    usedUsd,
    refundUsd,
    memoText,
    summaryHash,
    refundTx,
    refundExplorerUrl: refundTx ? `https://explorer.solana.com/tx/${refundTx}?cluster=devnet` : null,
    refundNote,
    memoTx,
    memoExplorerUrl: memoTx ? `https://explorer.solana.com/tx/${memoTx}?cluster=devnet` : null,
    memoNote,
    settledAt: new Date().toISOString(),
  };
}

module.exports = { loadMerchantKeypair, buildBlinkPaymentTx, settleAndAttest };
