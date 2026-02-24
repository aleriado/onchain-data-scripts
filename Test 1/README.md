# Fluid Vault Rates

A single-file Node.js script that fetches current [Fluid Protocol](https://fluid.instadapp.io/) vault lending and borrowing rates directly from on-chain data using public RPCs. No API keys, no private keys — just `eth_call` reads.

## Features

- Fetches supply (lending) and borrow rates for any Fluid vault
- Supports vault lookup by numeric ID or hex address
- Works on Ethereum mainnet (chainId 1) and Base (chainId 8453) out of the box
- Extensible to any chain via `VAULT_RESOLVER_ADDRESS` override
- Bytecode guards to catch wrong-chain / wrong-address errors early
- Computes rewards/fee rate from on-chain magnifier values
- Outputs clean JSON to stdout

## Prerequisites

- Node.js v18+
- ethers v6

## Setup

```bash
npm install ethers
```

## Usage

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `RPC_URL` | Yes | Ethereum JSON-RPC endpoint |
| `CHAIN_ID` | No | Chain ID (default: 1) |
| `VAULT` | Yes* | Vault ID (numeric) or vault address (hex) |
| `VAULT_RESOLVER_ADDRESS` | No | Override the VaultResolver contract address |

*Can also be passed as a CLI argument.

### Examples

Ethereum mainnet, vault #1:
```bash
RPC_URL=https://eth.llamarpc.com VAULT=1 node getFluidVaultRates.js
```

Base, vault #1:
```bash
RPC_URL=https://base.llamarpc.com CHAIN_ID=8453 VAULT=1 node getFluidVaultRates.js
```

By vault address:
```bash
RPC_URL=https://eth.llamarpc.com VAULT=0xeAbBfca72F8a8bf14C4ac59e69ECB2eB69F0811C node getFluidVaultRates.js
```

CLI args (chainId then vault):
```bash
RPC_URL=https://base.llamarpc.com node getFluidVaultRates.js 8453 1
```

### Sample output

```json
{
  "chainId": 8453,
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

## Output fields

| Field | Description |
|---|---|
| `supplyRateLiquidityPct` | Interest earned by suppliers at the Liquidity Layer (%) |
| `borrowRateLiquidityPct` | Interest paid by borrowers at the Liquidity Layer (%) |
| `supplyRateVaultPct` | Effective supply rate at the vault level (%) |
| `borrowRateVaultPct` | Effective borrow rate at the vault level (%) |
| `supplyRateMagnifier` | Raw magnifier (10000 = 1x, no rewards/fee) |
| `borrowRateMagnifier` | Raw magnifier (10000 = 1x, no rewards/fee) |
| `rewardsOrFeeRateSupplyRelativePct` | Relative rewards (+) or fee (-) on supply side (%) |
| `rewardsOrFeeRateBorrowRelativePct` | Relative rewards (-) or fee (+) on borrow side (%) |

## Supported chains

| Chain | ID | VaultResolver |
|---|---|---|
| Ethereum | 1 | `0x56ddF84B2c94BF3361862FcEdB704C382dc4cd32` |
| Base | 8453 | `0x94695A9d0429aD5eFec0106a467aDEaDf71762F9` |

For other chains, pass `VAULT_RESOLVER_ADDRESS` manually.

## How it works

The script calls `VaultResolver.getVaultEntireData(address)` via `eth_call` and decodes the returned struct to extract exchange prices and rates. All rate values are returned on-chain in 1e2 percent precision (1% = 100) and converted to human-readable percentages in the output.

Rewards/fee rates are derived from the `supplyRateMagnifier` and `borrowRateMagnifier` config values (magnifier - 10000 = relative % adjustment to the base liquidity rate).
