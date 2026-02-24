#!/usr/bin/env node
"use strict";

// =============================================================================
// getVentualsHIP3Users.js
//
// Extracts the list of all wallet addresses that have interacted with the
// Ventuals HIP-3 perpetual markets on Hyperliquid.
//
// Uses a multi-strategy approach for comprehensive coverage:
//   Strategy 1: recentTrades per coin  -- fast, gets active traders
//   Strategy 2: Block scanning         -- thorough, catches all tx types
//
// Usage:
//   node getVentualsHIP3Users.js --start 800000000 --end 900000000
//   node getVentualsHIP3Users.js --start 800000000 --end 900000000 --format csv --out users.csv
//   API_BASE=https://api.hyperliquid.xyz START_HEIGHT=800000000 node getVentualsHIP3Users.js
//
// CLI flags (also settable via env vars):
//   --start, START_HEIGHT   (required) first block height to scan
//   --end,   END_HEIGHT     (optional) last block height; omit to auto-detect latest
//   --dex,   DEX            (optional, default "vntl")
//   --out,   OUT            (optional) output file path; default stdout
//   --format,FORMAT         (optional) json|csv; default json
//   --concurrency, CONCURRENCY (optional, default 5)
//   --api,   API_BASE       (optional, default https://api.hyperliquid.xyz)
// =============================================================================

const fs = require("fs");

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs() {
  const argv = process.argv.slice(2);
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--start" && argv[i + 1]) flags.start = argv[++i];
    else if (arg === "--end" && argv[i + 1]) flags.end = argv[++i];
    else if (arg === "--dex" && argv[i + 1]) flags.dex = argv[++i];
    else if (arg === "--out" && argv[i + 1]) flags.out = argv[++i];
    else if (arg === "--format" && argv[i + 1]) flags.format = argv[++i];
    else if (arg === "--concurrency" && argv[i + 1]) flags.concurrency = argv[++i];
    else if (arg === "--api" && argv[i + 1]) flags.api = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }
  }

  const API_BASE = (flags.api || process.env.API_BASE || "https://api.hyperliquid.xyz").replace(/\/+$/, "");
  const START_HEIGHT = parseInt(flags.start || process.env.START_HEIGHT, 10);
  const END_HEIGHT_RAW = flags.end || process.env.END_HEIGHT || null;
  const END_HEIGHT = END_HEIGHT_RAW ? parseInt(END_HEIGHT_RAW, 10) : null;
  const DEX = flags.dex || process.env.DEX || "vntl";
  const OUT = flags.out || process.env.OUT || null;
  const FORMAT = (flags.format || process.env.FORMAT || "json").toLowerCase();
  const CONCURRENCY = parseInt(flags.concurrency || process.env.CONCURRENCY || "5", 10);

  if (isNaN(START_HEIGHT)) {
    console.error("Error: START_HEIGHT is required. Use --start <height> or set START_HEIGHT env var.");
    printUsage();
    process.exit(1);
  }
  if (FORMAT !== "json" && FORMAT !== "csv") {
    console.error("Error: FORMAT must be 'json' or 'csv'.");
    process.exit(1);
  }

  return { API_BASE, START_HEIGHT, END_HEIGHT, DEX, OUT, FORMAT, CONCURRENCY };
}

function printUsage() {
  console.error(`
Usage:
  node getVentualsHIP3Users.js --start <height> [--end <height>] [options]

Options:
  --start <n>        Start block height (required)
  --end <n>          End block height (optional; auto-detects latest if omitted)
  --dex <name>       DEX identifier (default: vntl)
  --out <path>       Output file path (default: stdout)
  --format <fmt>     Output format: json or csv (default: json)
  --concurrency <n>  Parallel block fetches (default: 5)
  --api <url>        API base URL (default: https://api.hyperliquid.xyz)

Examples:
  node getVentualsHIP3Users.js --start 800000000 --end 900000000
  node getVentualsHIP3Users.js --start 800000000 --end 900000000 --format csv --out users.csv
  API_BASE=https://api.hyperliquid.xyz START_HEIGHT=800000000 node getVentualsHIP3Users.js
`.trim());
}

// ---------------------------------------------------------------------------
// HTTP helpers with retry + backoff
// ---------------------------------------------------------------------------

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url, body, maxRetries = 5) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 429 || res.status >= 500) {
        const backoff = Math.min(1000 * Math.pow(2, attempt), 30000) + Math.random() * 500;
        console.error(`[retry] HTTP ${res.status} from ${url} (attempt ${attempt + 1}/${maxRetries + 1}), waiting ${Math.round(backoff)}ms`);
        await sleep(backoff);
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && (err.name === "TypeError" || err.code === "ECONNRESET" || err.code === "UND_ERR_SOCKET")) {
        const backoff = Math.min(1000 * Math.pow(2, attempt), 30000) + Math.random() * 500;
        console.error(`[retry] Network error: ${err.message} (attempt ${attempt + 1}/${maxRetries + 1}), waiting ${Math.round(backoff)}ms`);
        await sleep(backoff);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Explorer URL auto-detection
// ---------------------------------------------------------------------------

function deriveRpcBase(apiBase) {
  try {
    const u = new URL(apiBase);
    if (u.hostname.startsWith("api.")) {
      u.hostname = u.hostname.replace(/^api\./, "rpc.");
      return u.origin;
    }
  } catch (_) {}
  return apiBase;
}

async function detectExplorerUrl(apiBase) {
  const testBody = { type: "blockDetails", height: 10000 };
  const rpcBase = deriveRpcBase(apiBase);
  const candidates = [`${rpcBase}/explorer`, `${apiBase}/explorer`, rpcBase, apiBase];
  const seen = new Set();
  const unique = candidates.filter((c) => { if (seen.has(c)) return false; seen.add(c); return true; });

  for (const url of unique) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(testBody),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.blockDetails) return url;
      }
    } catch (_) {}
  }

  const fallback = `${rpcBase}/explorer`;
  console.error(`[warn] Could not probe explorer endpoint; defaulting to ${fallback}`);
  return fallback;
}

// ---------------------------------------------------------------------------
// Latest block height detection (binary search)
// ---------------------------------------------------------------------------

async function detectLatestHeight(explorerUrl) {
  let lo = 1;
  let hi = 2_000_000_000;
  let probe = 1_000_000;
  while (true) {
    const ok = await probeBlock(explorerUrl, probe);
    if (!ok) { hi = probe; break; }
    lo = probe;
    if (probe >= hi) break;
    probe = Math.min(probe * 2, hi);
  }
  while (lo < hi - 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await probeBlock(explorerUrl, mid)) lo = mid; else hi = mid;
  }
  return lo;
}

async function probeBlock(explorerUrl, height) {
  try {
    const res = await fetch(explorerUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "blockDetails", height }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (!data || !data.blockDetails || data.type === "error") return false;
    return true;
  } catch (_) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Ventuals metadata
// ---------------------------------------------------------------------------

async function loadVentualsMetadata(apiBase, dex) {
  const coins = new Set();

  try {
    const meta = await fetchJson(`${apiBase}/info`, { type: "meta", dex });
    if (meta && Array.isArray(meta.universe)) {
      for (const entry of meta.universe) {
        const name = entry.name || "";
        coins.add(name);
        coins.add(name.toLowerCase());
      }
      console.error(`[info] Loaded ${meta.universe.length} coins from meta(dex=${dex})`);
    }
  } catch (err) {
    console.error(`[warn] Failed to load meta for dex=${dex}: ${err.message}`);
  }

  try {
    const dexData = await fetchJson(`${apiBase}/info`, { type: "perpDexs" });
    if (Array.isArray(dexData)) {
      for (const d of dexData) {
        if (d && d.name === dex && Array.isArray(d.assetToStreamingOiCap)) {
          for (const [coinName] of d.assetToStreamingOiCap) {
            coins.add(coinName);
            coins.add(coinName.toLowerCase());
          }
        }
      }
    }
  } catch (_) {}

  // Build a clean list of coin names (original case) for API calls
  const coinList = [];
  for (const c of coins) {
    if (c === c.toLowerCase() || coinList.some((x) => x.toLowerCase() === c.toLowerCase())) continue;
    coinList.push(c);
  }

  console.error(`[info] Ventuals coins: ${coinList.join(", ")}`);
  return { coins, coinList };
}

// ---------------------------------------------------------------------------
// Strategy 1: recentTrades per coin
// Fetches the most recent trades for each Ventuals coin and extracts users.
// ---------------------------------------------------------------------------

async function collectFromRecentTrades(apiBase, coinList, users) {
  console.error(`[strategy-1] Fetching recentTrades for ${coinList.length} coins...`);
  let tradesFound = 0;

  for (const coin of coinList) {
    try {
      const trades = await fetchJson(`${apiBase}/info`, { type: "recentTrades", coin });
      if (Array.isArray(trades)) {
        for (const trade of trades) {
          if (Array.isArray(trade.users)) {
            for (const u of trade.users) {
              if (u) users.add(u.toLowerCase());
            }
          }
          tradesFound++;
        }
      }
    } catch (err) {
      console.error(`[strategy-1] Failed for ${coin}: ${err.message}`);
    }
  }

  console.error(`[strategy-1] Found ${tradesFound} recent trades, ${users.size} unique users so far`);
}

// ---------------------------------------------------------------------------
// Deep scan: check if any string field in an object matches the dex pattern
// ---------------------------------------------------------------------------

function deepMatchesDex(obj, dex, depth) {
  if (depth <= 0 || obj == null) return false;
  if (typeof obj === "string") {
    const lower = obj.toLowerCase();
    const dexLower = dex.toLowerCase();
    return lower === dexLower || lower.startsWith(dexLower + ":");
  }
  if (typeof obj === "number" || typeof obj === "boolean") return false;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (deepMatchesDex(item, dex, depth - 1)) return true;
    }
    return false;
  }
  if (typeof obj === "object") {
    for (const key of Object.keys(obj)) {
      if (deepMatchesDex(obj[key], dex, depth - 1)) return true;
    }
    return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Check if a tx action relates to Ventuals
// ---------------------------------------------------------------------------

function isVentualsTx(action, dex, metadata) {
  if (!action || typeof action !== "object") return false;
  const dexLower = dex.toLowerCase();

  // Direct dex field match
  if (typeof action.dex === "string" && action.dex.toLowerCase() === dexLower) return true;

  // Coin field match
  if (typeof action.coin === "string") {
    const coinLower = action.coin.toLowerCase();
    if (coinLower === dexLower || coinLower.startsWith(dexLower + ":")) return true;
    if (metadata.coins.has(action.coin) || metadata.coins.has(coinLower)) return true;
  }

  // Deep scan up to depth 4 for dex string matches
  if (deepMatchesDex(action, dex, 4)) return true;

  return false;
}

// ---------------------------------------------------------------------------
// Concurrency-limited worker pool
// ---------------------------------------------------------------------------

async function runPool(tasks, concurrency, worker) {
  let idx = 0;
  async function next() {
    while (idx < tasks.length) {
      const i = idx++;
      await worker(tasks[i], i);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, tasks.length); i++) {
    workers.push(next());
  }
  await Promise.all(workers);
}

// ---------------------------------------------------------------------------
// Strategy 2: Block scanning
// Scans blocks in [START_HEIGHT..END_HEIGHT] for Ventuals transactions.
// ---------------------------------------------------------------------------

async function collectFromBlocks(explorerUrl, startHeight, endHeight, dex, metadata, concurrency, users) {
  const totalBlocks = endHeight - startHeight + 1;
  console.error(`[strategy-2] Scanning blocks ${startHeight} to ${endHeight} (${totalBlocks} blocks)...`);

  const heights = [];
  for (let h = startHeight; h <= endHeight; h++) heights.push(h);

  let txsScanned = 0;
  let matchedTxs = 0;
  let blocksScanned = 0;
  let blocksFailed = 0;
  let lastProgress = 0;

  await runPool(heights, concurrency, async (height) => {
    let data;
    try {
      data = await fetchJson(explorerUrl, { type: "blockDetails", height });
    } catch (err) {
      console.error(`[error] Block ${height} failed after retries: ${err.message}`);
      blocksFailed++;
      return;
    }

    blocksScanned++;

    let txs = [];
    if (data && data.blockDetails && Array.isArray(data.blockDetails.txs)) {
      txs = data.blockDetails.txs;
    } else if (data && Array.isArray(data.txs)) {
      txs = data.txs;
    }

    for (const tx of txs) {
      if (!tx || !tx.user || tx.error != null) continue;
      txsScanned++;
      if (isVentualsTx(tx.action, dex, metadata)) {
        matchedTxs++;
        users.add(tx.user.toLowerCase());
      }
    }

    const pct = Math.floor((blocksScanned / totalBlocks) * 100);
    if (pct >= lastProgress + 10) {
      lastProgress = pct - (pct % 10);
      console.error(`[progress] ${blocksScanned}/${totalBlocks} blocks (${pct}%), ${matchedTxs} matched txs, ${users.size} unique users`);
    }
  });

  console.error(`[strategy-2] Done. blocksScanned=${blocksScanned} blocksFailed=${blocksFailed} txsScanned=${txsScanned} matchedTxs=${matchedTxs}`);
  return { blocksScanned, blocksFailed, txsScanned, matchedTxs };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const config = parseArgs();
  const { API_BASE, START_HEIGHT, DEX, OUT, FORMAT, CONCURRENCY } = config;
  let { END_HEIGHT } = config;

  console.error(`[info] API_BASE: ${API_BASE}`);
  console.error(`[info] DEX: ${DEX}`);
  console.error(`[info] CONCURRENCY: ${CONCURRENCY}`);

  // Detect explorer URL
  const explorerUrl = await detectExplorerUrl(API_BASE);
  console.error(`[info] Explorer URL: ${explorerUrl}`);

  // Load Ventuals metadata
  const metadata = await loadVentualsMetadata(API_BASE, DEX);

  // Detect latest block if END_HEIGHT not provided
  if (END_HEIGHT === null) {
    console.error("[info] END_HEIGHT not provided, detecting latest block height...");
    END_HEIGHT = await detectLatestHeight(explorerUrl);
    console.error(`[info] Detected latest block height: ${END_HEIGHT}`);
  }

  if (END_HEIGHT < START_HEIGHT) {
    console.error(`Error: END_HEIGHT (${END_HEIGHT}) < START_HEIGHT (${START_HEIGHT})`);
    process.exit(1);
  }

  const users = new Set();

  // Strategy 1: recentTrades (fast, gets currently active traders)
  await collectFromRecentTrades(API_BASE, metadata.coinList, users);

  // Strategy 2: Block scanning (thorough, catches all tx types in range)
  const blockStats = await collectFromBlocks(explorerUrl, START_HEIGHT, END_HEIGHT, DEX, metadata, CONCURRENCY, users);

  // Sort addresses deterministically
  const sortedAddresses = Array.from(users).sort();

  const stats = {
    blocksScanned: blockStats.blocksScanned,
    blocksFailed: blockStats.blocksFailed,
    txsScanned: blockStats.txsScanned,
    matchedTxs: blockStats.matchedTxs,
    uniqueUsers: sortedAddresses.length,
    startHeight: START_HEIGHT,
    endHeight: END_HEIGHT,
    dex: DEX,
  };

  // Format output
  let output;
  if (FORMAT === "csv") {
    output = "address\n" + sortedAddresses.join("\n") + (sortedAddresses.length > 0 ? "\n" : "");
  } else {
    output = JSON.stringify({ stats, addresses: sortedAddresses }, null, 2) + "\n";
  }

  // Write output
  if (OUT) {
    fs.writeFileSync(OUT, output, "utf8");
    console.error(`[info] Output written to ${OUT}`);
  } else {
    process.stdout.write(output);
  }

  // Always print stats to stderr
  console.error(`[stats] blocksScanned=${stats.blocksScanned} blocksFailed=${stats.blocksFailed} txsScanned=${stats.txsScanned} matchedTxs=${stats.matchedTxs} uniqueUsers=${stats.uniqueUsers}`);
  console.error(`[stats] startHeight=${stats.startHeight} endHeight=${stats.endHeight} dex=${stats.dex}`);
}

main().catch((err) => {
  console.error(`Fatal error: ${err.message}`);
  process.exit(1);
});
