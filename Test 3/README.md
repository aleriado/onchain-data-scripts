# Test 3 — AAVE V3 Interactors by First Interaction Year

Extracts every wallet address that interacted with the AAVE V3 Pool contract on Ethereum mainnet, grouped by the year of their first interaction.

## How it works

Queries event logs from the AAVE V3 Pool contract for Supply, Withdraw, Borrow, Repay, LiquidationCall, and FlashLoan events. Each address is assigned to the year of their earliest interaction only.

Includes 16 free public RPC endpoints with automatic rotation — when one rate-limits, it switches to the next.

## Usage

No RPC configuration needed — free RPCs are built-in:

```bash
# Quick test — 1000 blocks (~1 min)
node "Test 3/getAaveV3Users.js" --from-block 16291127 --to-block 16292127

# Larger range — 10k blocks (~5 min)
node "Test 3/getAaveV3Users.js" --from-block 16291127 --to-block 16301127

# Save to CSV
node "Test 3/getAaveV3Users.js" --from-block 16291127 --to-block 16301127 --format csv --out aave_users.csv

# With a paid RPC for faster full-history scans
node "Test 3/getAaveV3Users.js" --rpc https://eth-mainnet.g.alchemy.com/v2/KEY --batch-size 2000 --delay 50
```

## Multi-chain support

This script targets Ethereum mainnet only. To extend to other chains (Polygon, Arbitrum, Optimism, Base, etc.), you would:

1. Replace the Pool contract address with the chain-specific one (see [AAVE V3 deployed contracts](https://docs.aave.com/developers/deployed-contracts/v3-mainnet))
2. Swap the free RPC list for that chain's public endpoints (see [chainlist.org](https://chainlist.org))
3. Update the block-to-year anchors for that chain's block times
4. Adjust the default `--from-block` to the deployment block on that chain

The event signatures and extraction logic are identical across all AAVE V3 deployments.

## Output

JSON groups addresses by first interaction year:

```json
{
  "stats": {
    "totalLogs": 245,
    "uniqueAddresses": 132,
    "firstInteractionYearBreakdown": { "2023": 132 }
  },
  "usersByFirstInteractionYear": {
    "2023": ["0xabc...", "0xdef..."]
  }
}
```

CSV format: `address,first_interaction_year`

## Notes

- Free RPCs have rate limits. The script rotates across 16 endpoints automatically.
- For full history scans (~8M+ blocks), a paid RPC is recommended.
- Block ranges auto-split if an RPC rejects them as too large.
