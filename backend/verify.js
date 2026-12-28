"use strict";
const fs = require("fs");
const path = require("path");
const { loadMerchantKeypair } = require("./solana_settle");

const CREDITS_FILE = "/root/callpay/data/credits.json";
const inFlightVerify = new Set();
const merchantPubkey = loadMerchantKeypair().publicKey.toBase58();

const CONFIG = {
  rpcUrl: process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com",
  usdcMint: process.env.USDC_MINT || "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  usdcDecimals: 6,
  merchantWallet: process.env.MERCHANT_WALLET || merchantPubkey,
  pricePerMinuteUsd: Number(process.env.PRICE_PER_MINUTE_USD || 0.3),
};

function loadStore() {
  try {
    if (!fs.existsSync(CREDITS_FILE)) return {};
    return JSON.parse(fs.readFileSync(CREDITS_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveStore(store) {
  fs.mkdirSync(path.dirname(CREDITS_FILE), { recursive: true });
  fs.writeFileSync(CREDITS_FILE, JSON.stringify(store, null, 2), "utf8");
}

async function rpc(method, params) {
  const res = await fetch(CONFIG.rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC error: ${json.error.message}`);
  return json.result;
}

function merchantReceivedBaseUnits(tx) {
  const pre = new Map();
  for (const b of tx.meta.preTokenBalances || []) {
    pre.set(b.accountIndex, BigInt(b.uiTokenAmount.amount));
  }
  let received = 0n;
  for (const b of tx.meta.postTokenBalances || []) {
    if (b.mint !== CONFIG.usdcMint) continue;
    if (b.owner !== CONFIG.merchantWallet) continue;
    const before = pre.get(b.accountIndex) || 0n;
    const after = BigInt(b.uiTokenAmount.amount);
    if (after > before) received += after - before;
  }
  return received;
}

function extractPayerWallet(tx) {
  try {
    const keys = tx.transaction.message.accountKeys || [];
    const first = keys[0];
    return typeof first === "string" ? first : (first && first.pubkey) || null;
  } catch {
    return null;
  }
}

async function verifyPaymentAndIssueCredit(signature, minutes) {
  if (typeof signature !== "string" || signature.length < 32) {
    throw new Error("Missing or invalid transaction signature");
  }
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 24 * 60) {
    throw new Error("Invalid minutes");
  }
  const store = loadStore();
  if (store[signature]) {
    throw new Error("This payment was already redeemed");
  }
  if (inFlightVerify.has(signature)) {
    const err = new Error("Payment verification already in progress (concurrent replay blocked)");
    err.statusCode = 409;
    throw err;
  }
  inFlightVerify.add(signature);
  try {

  const tx = await rpc("getTransaction", [
    signature,
    { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 },
  ]);
  if (!tx) throw new Error("Transaction not found (wrong cluster, or not confirmed yet)");
  if (tx.meta && tx.meta.err) throw new Error("Transaction failed on-chain");

  const expectedBaseUnits = BigInt(
    Math.round(minutes * CONFIG.pricePerMinuteUsd * 10 ** CONFIG.usdcDecimals)
  );
  const receivedBaseUnits = merchantReceivedBaseUnits(tx);
  if (receivedBaseUnits < expectedBaseUnits) {
    const got = Number(receivedBaseUnits) / 10 ** CONFIG.usdcDecimals;
    const want = Number(expectedBaseUnits) / 10 ** CONFIG.usdcDecimals;
    throw new Error(`Underpaid: merchant received ${got} USDC, need ${want} USDC for ${minutes} min`);
  }

  const paidUsd = Number(receivedBaseUnits) / 10 ** CONFIG.usdcDecimals;
  const creditMinutes = Math.floor(paidUsd / CONFIG.pricePerMinuteUsd);
  const credit = {
    creditId: "cred_" + signature.slice(0, 12),
    creditMinutes,
    paidUsd,
    payerWallet: extractPayerWallet(tx),
    signature,
    explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    issuedAt: new Date().toISOString(),
    status: "issued",
  };
  store[signature] = credit;
  saveStore(store);
  return credit;
  } finally {
    inFlightVerify.delete(signature);
  }
}

function findCreditById(creditId) {
  const store = loadStore();
  return Object.values(store).find((c) => c.creditId === creditId) || null;
}

function updateCredit(signature, patch) {
  const store = loadStore();
  if (store[signature]) {
    store[signature] = { ...store[signature], ...patch };
    saveStore(store);
    return store[signature];
  }
  return null;
}

function listCredits() {
  return Object.values(loadStore()).slice(-20).reverse();
}

module.exports = { CONFIG, verifyPaymentAndIssueCredit, findCreditById, updateCredit, listCredits };
