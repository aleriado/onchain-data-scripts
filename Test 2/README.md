# Ventuals HIP-3 User Scanner

A read-only Node.js CLI tool that extracts every unique wallet address that has interacted with the Ventuals HIP-3 perpetual markets on Hyperliquid.

No private keys required. No extra dependencies beyond Node 18+.

## Project Overview

Ventuals (`vntl`) is a HIP-3 perpetual DEX on Hyperliquid offering markets for non-traditional assets like SpaceX, OpenAI, Anthropic, sector indices, and commodities.

This script uses a multi-strategy approach to collect Ventuals users:

1. **recentTrades** -- Queries the Info API for recent trades on each Ventuals coin. Fast, captures currently active traders.
2. **Block scanning** -- Scans a range of L1 blocks via the Explorer API, filtering transactions that match the `vntl` dex by coin name, dex field, or deep action inspection. Thorough, catches all transaction types (orders, cancels, leverage changes, etc.).

Results from both strategies are merged into a single deduplicated, sorted address list.

## Core Features

- Multi-strategy user collection (recentTrades + block scanning) for broader coverage
- Auto-detects Explorer endpoint and latest block height
- Loads Ventuals market metadata dynamically from the Info API
- Concurrent block fetching with configurable parallelism
- Exponential backoff + jitter on rate limits and server errors
- Graceful degradation on failed blocks (logs and continues)
- Output as JSON or CSV, to stdout or a file

## Requirements

- Node.js 18+ (uses built-in global `fetch`)

## How to Run

```bash
node getVentualsHIP3Users.js --start <height> [--end <height>] [options]
```

| Flag | Default | Description |
|---|---|---|
| `--start <n>` | (required) | First block height to scan |
| `--end <n>` | latest block | Last block height to scan |
| `--dex <name>` | `vntl` | HIP-3 dex identifier |
| `--format <fmt>` | `json` | Output format: `json` or `csv` |
| `--out <path>` | stdout | Write output to file |
| `--concurrency <n>` | `5` | Parallel block fetches |
| `--api <url>` | `https://api.hyperliquid.xyz` | API base URL |

All flags can also be set via environment variables: `START_HEIGHT`, `END_HEIGHT`, `DEX`, `FORMAT`, `OUT`, `CONCURRENCY`, `API_BASE`.

## Example Commands

```bash
# Scan a block range
node getVentualsHIP3Users.js --start 900000000 --end 900000100

# Export CSV to file
node getVentualsHIP3Users.js --start 900000000 --end 900000100 --format csv --out users.csv

# Auto-detect latest block (scans from start to chain tip)
node getVentualsHIP3Users.js --start 900000000
```

## Example Output

```json
{
  "stats": {
    "blocksScanned": 3,
    "blocksFailed": 0,
    "txsScanned": 2843,
    "matchedTxs": 1,
    "uniqueUsers": 34,
    "startHeight": 900000000,
    "endHeight": 900000002,
    "dex": "vntl"
  },
  "addresses": [
    "0x0882bf94cca0b1d991f372bda1d5fe658369a530",
    "0x0ac1e81a640f1492c286d71031af5af27a9b712e",
    "0x26ec87b74ea62822e652ed1922b2ebe77826f850",
    "..."
  ]
}
```

Stats are always printed to stderr so you can pipe the JSON/CSV output cleanly:

```
[strategy-1] Found 110 recent trades, 33 unique users so far
[strategy-2] Scanning blocks 900000000 to 900000002 (3 blocks)...
[strategy-2] Done. blocksScanned=3 blocksFailed=0 txsScanned=2843 matchedTxs=1
[stats] blocksScanned=3 blocksFailed=0 txsScanned=2843 matchedTxs=1 uniqueUsers=34
```

## License

MIT
