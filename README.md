# QA Project

Three standalone Node.js scripts for on-chain data extraction. Each test lives in its own folder with a dedicated README for full details.

## Setup

```bash
npm install
```

Requires Node.js 18+.

---

## Test 1 — Fluid Vault Rates

Fetches current lending and borrowing rates for any Fluid Protocol vault directly from on-chain data. Pure `eth_call` reads, no API keys needed.

Supports Ethereum mainnet and Base.

```bash
RPC_URL=https://eth.llamarpc.com VAULT=1 node "Test 1/getFluidVaultRates.js"
```

Output:

```json
{
  "chainId": 1,
  "vaultId": 1,
  "vaultAddress": "0xeAbBfca72F8a8bf14C4ac59e69ECB2eB69F0811C",
  "supplyToken": "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
  "borrowToken": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "supplyRateMagnifier": 10000,
  "borrowRateMagnifier": 10000,
  "supplyRateLiquidityPct": 1.45,
  "borrowRateLiquidityPct": 3.56,
  "supplyRateVaultPct": 1.45,
  "borrowRateVaultPct": 3.56,
  "rewardsOrFeeRateSupplyRelativePct": 0,
  "rewardsOrFeeRateBorrowRelativePct": 0
}
```

---

## Test 2 — Ventuals HIP-3 User Scanner

Extracts every wallet address that interacted with Ventuals HIP-3 perpetual markets on Hyperliquid. Uses a dual strategy: recent trades API + block scanning for full coverage.

```bash
node "Test 2/getVentualsHIP3Users.js" --start 900000000 --end 900000100
```

Output:

```json
{
  "stats": {
    "blocksScanned": 101,
    "blocksFailed": 0,
    "txsScanned": 2843,
    "matchedTxs": 47,
    "uniqueUsers": 34,
    "startHeight": 900000000,
    "endHeight": 900000100,
    "dex": "vntl"
  },
  "addresses": [
    "0x0882bf94cca0b1d991f372bda1d5fe658369a530",
    "0x0ac1e81a640f1492c286d71031af5af27a9b712e",
    "0x26ec87b74ea62822e652ed1922b2ebe77826f850"
  ]
}
```

---

## Test 3 — AAVE V3 Interactors by First Interaction Year

Extracts every wallet that interacted with AAVE V3 on Ethereum mainnet, grouped by the year of their first interaction. Scans Supply, Withdraw, Borrow, Repay, LiquidationCall, and FlashLoan events.

Includes 16 free public RPC endpoints with automatic rotation — no API key needed.

```bash
node "Test 3/getAaveV3Users.js" --from-block 16291127 --to-block 16292127
```

Output:

```json
{
  "stats": {
    "poolAddress": "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2",
    "fromBlock": 16291127,
    "toBlock": 16292127,
    "totalLogs": 245,
    "uniqueAddresses": 132,
    "elapsedSeconds": 58.3,
    "firstInteractionYearBreakdown": {
      "2023": 132
    }
  },
  "usersByFirstInteractionYear": {
    "2023": [
      "0x0001ab2f8c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f",
      "0x0002cd4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c"
    ]
  }
}
```

---

See each test's own README for full option docs and detailed explanations.
