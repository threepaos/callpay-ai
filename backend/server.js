"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { CONFIG, verifyPaymentAndIssueCredit, findCreditById, updateCredit, listCredits } = require("./verify");
const { buildBlinkPaymentTx, settleAndAttest } = require("./solana_settle");

const PORT = Number(process.env.PORT || 8787);
const ROOT_DIR = "/root/callpay";
const inFlightSettle = new Set();

const RECONCILE_FILE = "/root/callpay/data/reconcile.jsonl";
const CALLPAY_CLUSTER = process.env.CALLPAY_CLUSTER || "devnet";
const MAX_SINGLE_PAYMENT_USD = Number(process.env.MAX_SINGLE_PAYMENT_USD || 10);

const COOLDOWN_MINUTES = [5, 15, 60];
const MAX_AUTO_RETRIES = 3;

function computeNextRetry(retryCount) {
  if (retryCount >= MAX_AUTO_RETRIES) return { status: "manual_review", nextRetryAt: null };
  const mins = COOLDOWN_MINUTES[Math.min(retryCount - 1, COOLDOWN_MINUTES.length - 1)] || 60;
  return { status: "settle_pending", nextRetryAt: new Date(Date.now() + mins * 60000).toISOString() };
}

async function runPendingReconciler() {
  const nowIso = new Date().toISOString();
  for (const c of listCredits()) {
    if (c.status !== "settle_pending") continue;
    if (c.nextRetryAt && c.nextRetryAt > nowIso) continue;
    if (inFlightSettle.has(c.creditId)) continue;
    inFlightSettle.add(c.creditId);
    try {
      const prevRetries = Number(c.retryCount || 0);
      const res = await settleAndAttest({
        rpcUrl: CONFIG.rpcUrl,
        usdcMint: CONFIG.usdcMint,
        usdcDecimals: CONFIG.usdcDecimals,
        pricePerMinuteUsd: CONFIG.pricePerMinuteUsd,
        creditId: c.creditId,
        payerWallet: c.payerWallet,
        paidUsd: c.paidUsd,
        usedSeconds: c.settlement?.usedSeconds || 0,
        reason: c.settlement?.reason || "completed",
      });
      const failed = (res.refundNote && !res.refundNote.startsWith("skipped_below_min")) || res.memoNote;
      if (!failed) {
        updateCredit(c.signature, { status: "settled", settlement: res, nextRetryAt: null });
        appendReconcile({ event: "auto_retry_recovered", creditId: c.creditId, memoTx: res.memoTx });
      } else {
        const nextCount = prevRetries + 1;
        const { status, nextRetryAt } = computeNextRetry(nextCount);
        updateCredit(c.signature, { status, retryCount: nextCount, nextRetryAt, settlement: res });
        if (status === "manual_review") {
          alertGroup(`🚨 结算重试满 3 次已熔断转人工 (${c.creditId})，停止自动重试防烧 Gas`);
        }
      }
    } finally {
      inFlightSettle.delete(c.creditId);
    }
  }
}
setInterval(() => { runPendingReconciler().catch(() => {}); }, 60000);


if (CALLPAY_CLUSTER === "mainnet" && !process.env.MERCHANT_WALLET) {
  console.error("[FATAL] CALLPAY_CLUSTER=mainnet requires explicit MERCHANT_WALLET env!");
  process.exit(1);
}

function appendReconcile(entry) {
  try {
    fs.appendFileSync(RECONCILE_FILE, JSON.stringify({ ts: new Date().toISOString(), cluster: CALLPAY_CLUSTER, ...entry }) + "\n", "utf8");
  } catch {}
}

async function alertGroup(msg) {
  try {
    await fetch("http://127.0.0.1:18790/family/reply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: -5403045995, sender: "CallPay告警", text: msg }),
    });
  } catch {}
}


function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept-Encoding",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 64 * 1024) {
        req.destroy();
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => resolve(raw));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = url.pathname;

  if (req.method === "OPTIONS") return sendJson(res, 204, {});

  if (req.method === "GET" && (p === "/" || p === "/index.html")) {
    const html = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(html);
  }

  if (req.method === "GET" && (p === "/health" || p === "/api/health")) {
    return sendJson(res, 200, {
      ok: true,
      cluster: "devnet",
      rpcUrl: CONFIG.rpcUrl,
      usdcMint: CONFIG.usdcMint,
      merchantWallet: CONFIG.merchantWallet,
      pricePerMinuteUsd: CONFIG.pricePerMinuteUsd,
    });
  }

  if (req.method === "GET" && p === "/api/credits") {
    return sendJson(res, 200, { ok: true, credits: listCredits() });
  }

  if (req.method === "POST" && p === "/api/verify-payment") {
    try {
      const { signature, minutes } = JSON.parse((await readBody(req)) || "{}");
      const credit = await verifyPaymentAndIssueCredit(signature, Number(minutes));
      if (credit.paidUsd > MAX_SINGLE_PAYMENT_USD) appendReconcile({ event: "over_limit_warn", creditId: credit.creditId, paidUsd: credit.paidUsd });
      appendReconcile({ event: "payment_verified", creditId: credit.creditId, paidUsd: credit.paidUsd, signature });
      console.log(`[credit] ${credit.creditId}: ${credit.creditMinutes} min for ${credit.paidUsd} USDC`);
      return sendJson(res, 200, credit);
    } catch (e) {
      return sendJson(res, e.statusCode || 400, { error: e.message });
    }
  }

  if (req.method === "POST" && p === "/api/settle-call") {
    try {
      const { creditId, usedSeconds, reason, callSummary } = JSON.parse((await readBody(req)) || "{}");
      const credit = findCreditById(creditId);
      if (!credit) return sendJson(res, 404, { error: "Credit not found" });
      if (credit.status === "settled") return sendJson(res, 200, credit);
      if (inFlightSettle.has(creditId)) return sendJson(res, 409, { error: "Settlement already in progress (concurrent request blocked)" });
      inFlightSettle.add(creditId);
      updateCredit(credit.signature, { status: "settling" });
      try {
      const settlement = await settleAndAttest({
        rpcUrl: CONFIG.rpcUrl,
        usdcMint: CONFIG.usdcMint,
        usdcDecimals: CONFIG.usdcDecimals,
        pricePerMinuteUsd: CONFIG.pricePerMinuteUsd,
        creditId: credit.creditId,
        payerWallet: credit.payerWallet,
        paidUsd: credit.paidUsd,
        usedSeconds,
        reason: reason || "completed",
        callSummary,
      });
      const finalStatus = (settlement.refundNote && !settlement.refundNote.startsWith("skipped_below_min")) || settlement.memoNote ? "settle_pending" : "settled";
      const updated = updateCredit(credit.signature, { status: finalStatus, settlement });
      appendReconcile({ event: "call_settled", creditId: credit.creditId, usedUsd: settlement.usedUsd, refundUsd: settlement.refundUsd, refundTx: settlement.refundTx, memoTx: settlement.memoTx });
      if (settlement.refundNote || settlement.memoNote) alertGroup(`⚠️ 结算部分异常 (${credit.creditId}): refundNote=${settlement.refundNote || "ok"}, memoNote=${settlement.memoNote || "ok"}`);
      return sendJson(res, 200, updated);
      } finally {
        inFlightSettle.delete(creditId);
      }
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // Solana Actions / Blink metadata endpoint
  if (req.method === "GET" && p === "/api/actions/call") {
    return sendJson(res, 200, {
      title: "CallPay AI — Pay-Per-Minute AI Translated Call (Devnet)",
      icon: "https://home.echangmedia.com/nav/favicon.ico",
      description: "Pre-authorize USDC on Solana Devnet ($0.30/min). Unused seconds refunded automatically + on-chain Memo proof.",
      label: "Start AI Call (5 min · 1.5 USDC)",
      links: {
        actions: [
          { label: "5 min (1.5 USDC)", href: "/callpay/api/actions/call?minutes=5" },
          { label: "10 min (3.0 USDC)", href: "/callpay/api/actions/call?minutes=10" },
          { label: "30 min (9.0 USDC)", href: "/callpay/api/actions/call?minutes=30" },
        ],
      },
    });
  }

  if (req.method === "POST" && p === "/api/actions/call") {
    try {
      const { account } = JSON.parse((await readBody(req)) || "{}");
      if (!account) return sendJson(res, 400, { error: "Missing account pubkey" });
      const minutes = Number(url.searchParams.get("minutes") || 5);
      const out = await buildBlinkPaymentTx({
        rpcUrl: CONFIG.rpcUrl,
        usdcMint: CONFIG.usdcMint,
        usdcDecimals: CONFIG.usdcDecimals,
        pricePerMinuteUsd: CONFIG.pricePerMinuteUsd,
        payerAccount: account,
        minutes,
      });
      return sendJson(res, 200, out);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  return sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`CallPay backend listening on http://127.0.0.1:${PORT}`);
  console.log(`RPC: ${CONFIG.rpcUrl} | merchant: ${CONFIG.merchantWallet}`);
});
