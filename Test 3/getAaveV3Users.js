#!/usr/bin/env node
"use strict";

// =============================================================================
// getAaveV3Users.js
//
// Extracts every wallet address that interacted with AAVE V3 on Ethereum
// mainnet, grouped by FIRST interaction year.
//
// Strategy: Query event logs from the AAVE V3 Pool contract for all
// user-facing events (Supply, Withdraw, Borrow, Repay, LiquidationCall,
// FlashLoan). Extract user addresses and assign each to the year of their
// earliest interaction.
//
// Features:
//   - RPC rotation across multiple free public endpoints
//   - Auto-retry with backoff on rate limits
//   - Auto-split on range-too-large errors
//   - Year estimation from block numbers (zero extra RPC calls)
//
// Usage:
//   node getAaveV3Users.js
//   node getAaveV3Users.js --from-block 16291127 --to-block 16301127
//   node getAaveV3Users.js --format csv --out aave_users.csv
//   node getAaveV3Users.js --rpc https://my-paid-rpc.com --batch-size 2000 --delay 50
//
// CLI flags (also settable via env vars):
//   --rpc,        RPC_URL        (optional) additional RPC URL(s), comma-separated
//   --from-block, FROM_BLOCK     (optional, default 16291127 — AAVE V3 deploy)
//   --to-block,   TO_BLOCK       (optional, default "latest")
//   --pool,       POOL_ADDRESS   (optional, default 0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2)
//   --out,        OUT            (optional) output file path; default stdout
//   --format,     FORMAT         (optional) json|csv; default json
//   --batch-size, BATCH_SIZE     (optional, default 500) blocks per getLogs call
//   --delay,      DELAY          (optional, default 300) ms delay between batches
// =============================================================================

const { ethers } = require("ethers");
const fs = require("fs");

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_POOL = "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2";
const DEFAULT_FROM_BLOCK = 16_291_127;

// Free public Ethereum mainnet RPC endpoints (sourced from chainlist.org).
// The rotation mechanism cycles through these on rate-limit errors.
const FREE_RPCS = [
  "https://eth.llamarpc.com",
  "https://ethereum.publicnode.com",
  "https://eth.drpc.org",
  "https://1rpc.io/eth",
  "https://ethereum-rpc.publicnode.com",
  "https://eth.merkle.io",
  "https://ethereum.rpc.subquery.network/public",
  "https://eth.api.onfinality.io/public",
  "https://ethereum-public.nodies.app",
  "https://endpoints.omniatech.io/v1/eth/mainnet/public",
  "https://ethereum.blinklabs.xyz",
  "https://cloudflare-eth.com/v1/mainnet",
  "https://0xrpc.io/eth",
  "https://mainnet.gateway.tenderly.co",
  "https://ethereum.public.blockpi.network/v1/rpc/public",
  "https://rpc.mevblocker.io",
];

// Known Ethereum block→timestamp anchors for year estimation.
// Post-merge Ethereum: ~12s per block. Accurate enough for year grouping.
const BLOCK_YEAR_ANCHORS = [
  { block: 16_308_190, ts: 1672531200, year: 2023 }, // Jan 1 2023
  { block: 18_908_895, ts: 1704067200, year: 2024 }, // Jan 1 2024
  { block: 21_535_537, ts: 1735689600, year: 2025 }, // Jan 1 2025
  { block: 24_162_179, ts: 1767225600, year: 2026 }, // Jan 1 2026 (est.)
];

const EVENT_SIGS = [
  "event Supply(address indexed reserve, address user, address indexed onBehalfOf, uint256 amount, uint16 indexed referralCode)",
  "event Withdraw(address indexed reserve, address indexed user, address indexed to)",
  "event Borrow(address indexed reserve, address user, address indexed onBehalfOf, uint256 amount, uint8 interestRateMode, uint256 borrowRate, uint16 indexed referralCode)",
  "event Repay(address indexed reserve, address indexed user, address indexed repayer, uint256 amount, bool useATokens)",
  "event LiquidationCall(address indexed collateralAsset, address indexed debtAsset, address indexed user, uint256 debtToCover, uint256 liquidatedCollateralAmount, address liquidator, bool receiveAToken)",
  "event FlashLoan(address indexed target, address initiator, address indexed asset, uint256 amount, uint8 interestRateMode, uint256 premium, uint16 indexed referralCode)",
];

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs() {
  const argv = process.argv.slice(2);
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--rpc" && argv[i + 1]) flags.rpc = argv[++i];
    else if (arg === "--from-block" && argv[i + 1]) flags.fromBlock = argv[++i];
    else if (arg === "--to-block" && argv[i + 1]) flags.toBlock = argv[++i];
    else if (arg === "--pool" && argv[i + 1]) flags.pool = argv[++i];
    else if (arg === "--out" && argv[i + 1]) flags.out = argv[++i];
    else if (arg === "--format" && argv[i + 1]) flags.format = argv[++i];
    else if (arg === "--batch-size" && argv[i + 1]) flags.batchSize = argv[++i];
    else if (arg === "--delay" && argv[i + 1]) flags.delay = argv[++i];
    else if (arg === "--help" || arg === "-h") { printUsage(); process.exit(0); }
  }

  // Build RPC list: user-provided RPCs first, then free defaults
  const userRpcs = (flags.rpc || process.env.RPC_URL || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const RPC_URLS = [...new Set([...userRpcs, ...FREE_RPCS])];

  const FROM_BLOCK = parseInt(flags.fromBlock || process.env.FROM_BLOCK || String(DEFAULT_FROM_BLOCK), 10);
  const TO_BLOCK_RAW = flags.toBlock || process.env.TO_BLOCK || "latest";
  const TO_BLOCK = TO_BLOCK_RAW === "latest" ? "latest" : parseInt(TO_BLOCK_RAW, 10);
  const POOL_ADDRESS = flags.pool || process.env.POOL_ADDRESS || DEFAULT_POOL;
  const OUT = flags.out || process.env.OUT || null;
  const FORMAT = (flags.format || process.env.FORMAT || "json").toLowerCase();
  const BATCH_SIZE = parseInt(flags.batchSize || process.env.BATCH_SIZE || "500", 10);
  const DELAY = parseInt(flags.delay || process.env.DELAY || "300", 10);

  if (FORMAT !== "json" && FORMAT !== "csv") {
    console.error("Error: FORMAT must be 'json' or 'csv'.");
    process.exit(1);
  }

  return { RPC_URLS, FROM_BLOCK, TO_BLOCK, POOL_ADDRESS, OUT, FORMAT, BATCH_SIZE, DELAY };
}

function printUsage() {
  console.error(`
Usage:
  node getAaveV3Users.js [options]

Options:
  --rpc <url>          Additional RPC URL(s), comma-separated (optional; ${FREE_RPCS.length} free RPCs built-in)
  --from-block <n>     Start block (default: ${DEFAULT_FROM_BLOCK}, AAVE V3 deploy)
  --to-block <n>       End block (default: latest)
  --pool <address>     AAVE V3 Pool address (default: ${DEFAULT_POOL})
  --out <path>         Output file path (default: stdout)
  --format <fmt>       json or csv (default: json)
  --batch-size <n>     Blocks per getLogs request (default: 500)
  --delay <ms>         Delay between requests in ms (default: 300)

Examples:
  node getAaveV3Users.js --from-block 16291127 --to-block 16292127
  node getAaveV3Users.js --from-block 16291127 --to-block 16301127 --format csv --out aave_users.csv
  node getAaveV3Users.js --rpc https://eth-mainnet.g.alchemy.com/v2/KEY --batch-size 2000 --delay 50
`.trim());
}

// ---------------------------------------------------------------------------
// RPC Rotation Manager
// ---------------------------------------------------------------------------

class RpcRotator {
  constructor(urls) {
    this.urls = urls;
    this.index = 0;
    this.staticNetwork = ethers.Network.from(1);
    this.providers = new Map(); // url → provider (lazy init)
    this.failures = new Map(); // url → { count, cooldownUntil }
  }

  /** Get the current provider, rotating on failure */
  getProvider() {
    // Try to find a non-cooled-down provider
    const now = Date.now();
    for (let i = 0; i < this.urls.length; i++) {
      const idx = (this.index + i) % this.urls.length;
      const url = this.urls[idx];
      const fail = this.failures.get(url);
      if (fail && fail.cooldownUntil > now) continue;

      this.index = idx;
      if (!this.providers.has(url)) {
        this.providers.set(url, new ethers.JsonRpcProvider(url, this.staticNetwork, {
          staticNetwork: this.staticNetwork,
          batchMaxCount: 1,
        }));
      }
      return { provider: this.providers.get(url), url };
    }
    // All on cooldown — use the one with earliest cooldown expiry
    let earliest = null;
    for (const [url, fail] of this.failures) {
      if (!earliest || fail.cooldownUntil < earliest.cooldownUntil) {
        earliest = { url, ...fail };
      }
    }
    if (earliest) {
      const url = earliest.url;
      if (!this.providers.has(url)) {
        this.providers.set(url, new ethers.JsonRpcProvider(url, this.staticNetwork, {
          staticNetwork: this.staticNetwork,
          batchMaxCount: 1,
        }));
      }
      return { provider: this.providers.get(url), url };
    }
    // Fallback to current
    const url = this.urls[this.index];
    return { provider: this.providers.get(url), url };
  }

  /** Mark current RPC as failed and rotate to next */
  markFailed(url) {
    const fail = this.failures.get(url) || { count: 0, cooldownUntil: 0 };
    fail.count++;
    // Exponential cooldown: 5s, 10s, 20s, 40s, max 60s
    const cooldown = Math.min(5000 * Math.pow(2, fail.count - 1), 60000);
    fail.cooldownUntil = Date.now() + cooldown;
    this.failures.set(url, fail);
    this.index = (this.index + 1) % this.urls.length;
  }

  /** Mark RPC as successful (reset failure count) */
  markSuccess(url) {
    this.failures.delete(url);
  }

  currentUrl() {
    return this.urls[this.index];
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function estimateYearFromBlock(blockNumber) {
  for (let i = BLOCK_YEAR_ANCHORS.length - 1; i >= 0; i--) {
    if (blockNumber >= BLOCK_YEAR_ANCHORS[i].block) return BLOCK_YEAR_ANCHORS[i].year;
  }
  const anchor = BLOCK_YEAR_ANCHORS[0];
  const tsDiff = (anchor.block - blockNumber) * 12;
  return new Date((anchor.ts - tsDiff) * 1000).getUTCFullYear();
}

function flattenError(err, depth = 0) {
  if (!err || depth > 5) return "";
  if (typeof err === "string") return err;
  const parts = [];
  if (err.message) parts.push(err.message);
  if (err.shortMessage) parts.push(err.shortMessage);
  if (err.error) parts.push(flattenError(err.error, depth + 1));
  if (err.info?.error) parts.push(flattenError(err.info.error, depth + 1));
  if (err.info?.responseBody) parts.push(String(err.info.responseBody).slice(0, 200));
  if (err.data?.message) parts.push(err.data.message);
  return parts.join(" | ");
}

function classifyError(err) {
  const msg = flattenError(err).toLowerCase();
  if (
    msg.includes("range is too large") ||
    msg.includes("query returned more than") ||
    msg.includes("log response size exceeded") ||
    msg.includes("max is 1k blocks") ||
    msg.includes("block range is too wide") ||
    msg.includes("eth_getlogs is limited to") ||
    (msg.includes("max") && msg.includes("block") && msg.includes("range"))
  ) return "range";
  if (
    msg.includes("error code: 1015") ||
    msg.includes("rate limit") ||
    msg.includes("too many request") ||
    msg.includes("429") ||
    msg.includes("throttl") ||
    msg.includes("exceeded maximum retry")
  ) return "ratelimit";
  return "other";
}

// ---------------------------------------------------------------------------
// Build topic0 filters
// ---------------------------------------------------------------------------

function buildEventTopics() {
  const iface = new ethers.Interface(EVENT_SIGS);
  const topic0s = [];
  const eventsByTopic = {};
  for (const fragment of iface.fragments) {
    if (fragment.type !== "event") continue;
    topic0s.push(fragment.topicHash);
    eventsByTopic[fragment.topicHash] = fragment;
  }
  return { iface, topic0s, eventsByTopic };
}

// ---------------------------------------------------------------------------
// Extract user addresses from a decoded log
// ---------------------------------------------------------------------------

function extractUsersFromLog(log, eventsByTopic, iface) {
  const users = new Set();
  const fragment = eventsByTopic[log.topics[0]];
  if (!fragment) return users;
  try {
    const parsed = iface.parseLog({ topics: log.topics, data: log.data });
    if (!parsed) return users;
    switch (fragment.name) {
      case "Supply":
        if (parsed.args.onBehalfOf) users.add(parsed.args.onBehalfOf.toLowerCase());
        if (parsed.args.user) users.add(parsed.args.user.toLowerCase());
        break;
      case "Withdraw":
        if (parsed.args.user) users.add(parsed.args.user.toLowerCase());
        if (parsed.args.to) users.add(parsed.args.to.toLowerCase());
        break;
      case "Borrow":
        if (parsed.args.onBehalfOf) users.add(parsed.args.onBehalfOf.toLowerCase());
        if (parsed.args.user) users.add(parsed.args.user.toLowerCase());
        break;
      case "Repay":
        if (parsed.args.user) users.add(parsed.args.user.toLowerCase());
        if (parsed.args.repayer) users.add(parsed.args.repayer.toLowerCase());
        break;
      case "LiquidationCall":
        if (parsed.args.user) users.add(parsed.args.user.toLowerCase());
        if (parsed.args.liquidator) users.add(parsed.args.liquidator.toLowerCase());
        break;
      case "FlashLoan":
        if (parsed.args.target) users.add(parsed.args.target.toLowerCase());
        if (parsed.args.initiator) users.add(parsed.args.initiator.toLowerCase());
        break;
    }
  } catch (_) { /* skip malformed */ }
  users.delete(ethers.ZeroAddress.toLowerCase());
  return users;
}

// ---------------------------------------------------------------------------
// Fetch logs with RPC rotation + retry
// ---------------------------------------------------------------------------

async function fetchLogs(rotator, poolAddress, topic0s, fromBlock, toBlock, maxRetries = 10) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const { provider, url } = rotator.getProvider();
    try {
      const logs = await provider.getLogs({
        address: poolAddress,
        topics: [topic0s],
        fromBlock,
        toBlock,
      });
      rotator.markSuccess(url);
      return logs;
    } catch (err) {
      lastErr = err;
      const kind = classifyError(err);

      if (kind === "range") {
        throw Object.assign(err, { _classified: "range" });
      }

      if (kind === "ratelimit") {
        rotator.markFailed(url);
        const nextUrl = rotator.currentUrl();
        console.error(`[rotate] Rate limited on ${new URL(url).hostname}, switching to ${new URL(nextUrl).hostname}`);
        await sleep(500); // brief pause before trying next RPC
        continue;
      }

      // Other errors — backoff and retry on same or next provider
      const backoff = Math.min(1000 * Math.pow(2, attempt), 30000) + Math.random() * 500;
      const msg = flattenError(err).slice(0, 150);
      console.error(`[retry] ${kind} on ${new URL(url).hostname}: ${msg} (attempt ${attempt + 1}/${maxRetries + 1})`);
      rotator.markFailed(url);
      await sleep(backoff);
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Process a single batch, auto-splitting on range errors
// ---------------------------------------------------------------------------

async function processBatch(rotator, poolAddress, topic0s, iface, eventsByTopic, from, to, firstYearMap, stats) {
  let logs;
  try {
    logs = await fetchLogs(rotator, poolAddress, topic0s, from, to);
  } catch (err) {
    if (err._classified === "range" || classifyError(err) === "range") {
      if (to - from < 2) {
        stats.blocksFailed += (to - from + 1);
        return;
      }
      const mid = Math.floor((from + to) / 2);
      console.error(`[split] ${from}-${to} → [${from}-${mid}] + [${mid + 1}-${to}]`);
      await processBatch(rotator, poolAddress, topic0s, iface, eventsByTopic, from, mid, firstYearMap, stats);
      await sleep(200);
      await processBatch(rotator, poolAddress, topic0s, iface, eventsByTopic, mid + 1, to, firstYearMap, stats);
      return;
    }
    console.error(`[error] Giving up on batch ${from}-${to}: ${flattenError(err).slice(0, 150)}`);
    stats.blocksFailed += (to - from + 1);
    return;
  }

  if (!logs || logs.length === 0) return;
  stats.totalLogs += logs.length;

  // We scan blocks in order, so the first time we see an address is their
  // earliest interaction. Only set the year if we haven't seen them before.
  for (const log of logs) {
    const year = estimateYearFromBlock(log.blockNumber);
    const addresses = extractUsersFromLog(log, eventsByTopic, iface);
    for (const addr of addresses) {
      if (!firstYearMap.has(addr)) {
        firstYearMap.set(addr, year);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Main scan loop
// ---------------------------------------------------------------------------

async function scanEvents(rotator, poolAddress, fromBlock, toBlock, batchSize, delay) {
  const { iface, topic0s, eventsByTopic } = buildEventTopics();

  // Resolve "latest"
  let endBlock = toBlock;
  if (endBlock === "latest") {
    const { provider } = rotator.getProvider();
    endBlock = await provider.getBlockNumber();
    console.error(`[info] Latest block: ${endBlock}`);
  }

  const totalBlocks = endBlock - fromBlock + 1;
  console.error(`[info] Scanning blocks ${fromBlock} → ${endBlock} (${totalBlocks.toLocaleString()} blocks)`);
  console.error(`[info] Batch size: ${batchSize}, Delay: ${delay}ms`);

  const batches = [];
  for (let start = fromBlock; start <= endBlock; start += batchSize) {
    batches.push({ from: start, to: Math.min(start + batchSize - 1, endBlock) });
  }

  // address → first interaction year
  const firstYearMap = new Map();
  const stats = { totalLogs: 0, blocksFailed: 0 };
  let lastProgressPct = -1;

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    await processBatch(rotator, poolAddress, topic0s, iface, eventsByTopic, batch.from, batch.to, firstYearMap, stats);

    const pct = Math.floor(((i + 1) / batches.length) * 100);
    if (pct >= lastProgressPct + 5) {
      lastProgressPct = pct - (pct % 5);
      const rpcHost = new URL(rotator.currentUrl()).hostname;
      console.error(`[progress] ${i + 1}/${batches.length} batches (${pct}%), ${stats.totalLogs.toLocaleString()} logs, ${firstYearMap.size.toLocaleString()} users [${rpcHost}]`);
    }

    if (delay > 0 && i < batches.length - 1) await sleep(delay);
  }

  console.error(`[done] ${stats.totalLogs.toLocaleString()} logs, ${firstYearMap.size.toLocaleString()} unique addresses, ${stats.blocksFailed} blocks failed`);
  return { firstYearMap, fromBlock, toBlock: endBlock, ...stats };
}

// ---------------------------------------------------------------------------
// Format output: group by first interaction year
// ---------------------------------------------------------------------------

function buildOutput(firstYearMap) {
  const byYear = {};
  for (const [addr, year] of firstYearMap) {
    if (!byYear[year]) byYear[year] = [];
    byYear[year].push(addr);
  }
  const sortedYears = Object.keys(byYear).map(Number).sort();
  const result = {};
  for (const year of sortedYears) {
    result[year] = byYear[year].sort();
  }
  return result;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const config = parseArgs();
  const { RPC_URLS, FROM_BLOCK, TO_BLOCK, POOL_ADDRESS, OUT, FORMAT, BATCH_SIZE, DELAY } = config;

  console.error(`[info] Pool: ${POOL_ADDRESS}`);
  console.error(`[info] Range: ${FROM_BLOCK} → ${TO_BLOCK}`);
  console.error(`[info] RPCs: ${RPC_URLS.length} endpoints loaded`);
  console.error(`[info] Primary: ${RPC_URLS[0]}`);

  const rotator = new RpcRotator(RPC_URLS);

  // Verify connectivity
  let code;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const { provider } = rotator.getProvider();
      code = await provider.getCode(POOL_ADDRESS);
      break;
    } catch (err) {
      if (attempt === 4) {
        console.error(`Error: Cannot connect after 5 attempts: ${flattenError(err).slice(0, 200)}`);
        process.exit(1);
      }
      rotator.markFailed(rotator.currentUrl());
      console.error(`[retry] Connection failed, rotating RPC (attempt ${attempt + 1}/5)...`);
      await sleep(2000);
    }
  }
  if (code === "0x") {
    console.error(`Error: No contract at ${POOL_ADDRESS}.`);
    process.exit(1);
  }

  const startTime = Date.now();
  const { firstYearMap, fromBlock, toBlock: resolvedToBlock, totalLogs } = await scanEvents(
    rotator, POOL_ADDRESS, FROM_BLOCK, TO_BLOCK, BATCH_SIZE, DELAY
  );
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  const byYear = buildOutput(firstYearMap);
  const sortedYears = Object.keys(byYear).map(Number).sort();

  const stats = {
    poolAddress: POOL_ADDRESS,
    fromBlock,
    toBlock: resolvedToBlock,
    totalLogs,
    uniqueAddresses: firstYearMap.size,
    elapsedSeconds: parseFloat(elapsed),
    firstInteractionYearBreakdown: {},
  };
  for (const year of sortedYears) {
    stats.firstInteractionYearBreakdown[year] = byYear[year].length;
    console.error(`[stats] ${year}: ${byYear[year].length.toLocaleString()} new interactors`);
  }
  console.error(`[stats] Total: ${firstYearMap.size.toLocaleString()} unique addresses in ${elapsed}s`);

  let output;
  if (FORMAT === "csv") {
    const lines = ["address,first_interaction_year"];
    for (const year of sortedYears) {
      for (const addr of byYear[year]) lines.push(`${addr},${year}`);
    }
    output = lines.join("\n") + "\n";
  } else {
    output = JSON.stringify({ stats, usersByFirstInteractionYear: byYear }, null, 2) + "\n";
  }

  if (OUT) {
    fs.writeFileSync(OUT, output, "utf8");
    console.error(`[info] Written to ${OUT}`);
  } else {
    process.stdout.write(output);
  }
}

main().catch((err) => {
  console.error(`Fatal: ${err.message}`);
  process.exit(1);
});
