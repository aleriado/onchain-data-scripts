#!/usr/bin/env node
/* eslint-disable no-console */

/**
 * getFluidVaultRates.js
 *
 * Fetches and prints current Fluid Vault rates (supply + borrow) fully on-chain
 * using VaultResolver.getVaultEntireData().
 *
 * Usage:
 *   RPC_URL=https://eth.llamarpc.com VAULT=1 node getFluidVaultRates.js
 *   RPC_URL=https://base.llamarpc.com CHAIN_ID=8453 VAULT=1 node getFluidVaultRates.js
 *   RPC_URL=https://eth.llamarpc.com node getFluidVaultRates.js [chainId] <vaultId|vaultAddress>
 *
 * Environment variables:
 *   RPC_URL                  (required) Ethereum JSON-RPC endpoint
 *   CHAIN_ID                 (optional, default 1) Chain ID
 *   VAULT                    (required if not passed as arg) Vault ID or address
 *   VAULT_RESOLVER_ADDRESS   (optional) Override VaultResolver address
 *
 * Notes:
 *   - Rates are in 1e2 percent precision on-chain (1% = 100). Output is human %.
 *   - Only eth_call reads, no private keys needed.
 */

const { ethers } = require("ethers");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isHexAddress(v) {
  try { return ethers.isAddress(v); } catch { return false; }
}

function isNumeric(v) {
  return typeof v === "string" && /^[0-9]+$/.test(v.trim());
}

/** Safely normalize an address to valid EIP-55 checksum */
function safeChecksum(addr) {
  return ethers.getAddress(String(addr).trim().toLowerCase());
}

/** Convert 1e2-precision rate to human percent float */
function toHumanPct(v) {
  return Number(typeof v === "bigint" ? v : BigInt(v)) / 100;
}

// ---------------------------------------------------------------------------
// Known Fluid deployment addresses per chain
// ---------------------------------------------------------------------------

const KNOWN_DEPLOYMENTS = {};
try {
  KNOWN_DEPLOYMENTS[1] = {
    vaultResolver: safeChecksum("0x56ddF84B2c94BF3361862FcEdB704C382dc4cd32"),
  };
  KNOWN_DEPLOYMENTS[8453] = {
    vaultResolver: safeChecksum("0x94695A9d0429aD5eFec0106a467aDEaDf71762F9"),
  };
} catch { /* ethers not loaded */ }

// ---------------------------------------------------------------------------
// ABI — matched to the actual deployed resolver struct layout.
//
// The deployed VaultResolver uses the OLD T1 ConstantViews layout:
//   13 fields (liquidity, factory, adminImpl, secondaryImpl, supplyToken,
//   borrowToken, supplyDecimals, borrowDecimals, vaultId, 4x bytes32 slots)
//
// Configs has 12 fields (no lastUpdateTimestamp in this version).
//
// ExchangePricesAndRates has 12 fields:
//   8 exchange prices + supplyRateLiquidity + borrowRateLiquidity +
//   supplyRateVault + borrowRateVault
//
// All rates are in 1e2 percent precision (1% = 100).
// For vaults with magnifier != 10000, rewardsOrFeeRate can be computed as:
//   rewardsOrFeeRateSupply = supplyRateMagnifier - 10000 (relative %)
//   rewardsOrFeeRateBorrow = borrowRateMagnifier - 10000 (relative %)
// ---------------------------------------------------------------------------

const VAULT_RESOLVER_ABI = [
  "function getVaultAddress(uint256 vaultId_) view returns (address vault_)",
  "function getVaultEntireData(address vault_) view returns (" +
    "tuple(" +
      "address vault," +
      "tuple(" +
        "address liquidity," +
        "address factory," +
        "address adminImplementation," +
        "address secondaryImplementation," +
        "address supplyToken," +
        "address borrowToken," +
        "uint8 supplyDecimals," +
        "uint8 borrowDecimals," +
        "uint256 vaultId," +
        "bytes32 liquiditySupplyExchangePriceSlot," +
        "bytes32 liquidityBorrowExchangePriceSlot," +
        "bytes32 liquidityUserSupplySlot," +
        "bytes32 liquidityUserBorrowSlot" +
      ") constantVariables," +
      "tuple(" +
        "uint16 supplyRateMagnifier," +
        "uint16 borrowRateMagnifier," +
        "uint16 collateralFactor," +
        "uint16 liquidationThreshold," +
        "uint16 liquidationMaxLimit," +
        "uint16 withdrawalGap," +
        "uint16 liquidationPenalty," +
        "uint16 borrowFee," +
        "address oracle," +
        "uint256 oraclePriceOperate," +
        "uint256 oraclePriceLiquidate," +
        "address rebalancer" +
      ") configs," +
      "tuple(" +
        "uint256 lastStoredLiquiditySupplyExchangePrice," +
        "uint256 lastStoredLiquidityBorrowExchangePrice," +
        "uint256 lastStoredVaultSupplyExchangePrice," +
        "uint256 lastStoredVaultBorrowExchangePrice," +
        "uint256 liquiditySupplyExchangePrice," +
        "uint256 liquidityBorrowExchangePrice," +
        "uint256 vaultSupplyExchangePrice," +
        "uint256 vaultBorrowExchangePrice," +
        "uint256 supplyRateLiquidity," +
        "uint256 borrowRateLiquidity," +
        "int256 supplyRateVault," +
        "int256 borrowRateVault" +
      ") exchangePricesAndRates" +
    ") vaultData_)",
];

// ---------------------------------------------------------------------------
// Resolve contract addresses
// ---------------------------------------------------------------------------

async function resolveAddresses(chainId) {
  let vaultResolver = process.env.VAULT_RESOLVER_ADDRESS || null;

  if (vaultResolver) {
    try { vaultResolver = safeChecksum(vaultResolver); }
    catch { console.error("VAULT_RESOLVER_ADDRESS is not a valid address."); process.exit(1); }
  }

  if (!vaultResolver && KNOWN_DEPLOYMENTS[chainId]) {
    vaultResolver = KNOWN_DEPLOYMENTS[chainId].vaultResolver;
  }

  if (!vaultResolver) {
    console.error(
      `No VaultResolver address found for chainId ${chainId}. Set VAULT_RESOLVER_ADDRESS=0x...`
    );
    process.exit(1);
  }

  return { vaultResolver };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  const envRpcUrl = process.env.RPC_URL;
  const envChainId = process.env.CHAIN_ID;
  const envVault = process.env.VAULT;

  let chainIdArg, vaultArg;
  if (argv.length >= 2) {
    chainIdArg = argv[0];
    vaultArg = argv[1];
  } else if (argv.length === 1) {
    vaultArg = argv[0];
  }

  const chainId = Number(envChainId || chainIdArg || 1);
  const vaultInput = (envVault || vaultArg || "").toString().trim();

  if (!envRpcUrl) {
    console.error("Missing RPC_URL env var. Example: RPC_URL=https://eth.llamarpc.com");
    process.exit(1);
  }
  if (!vaultInput) {
    console.error("Missing vault. Provide VAULT env var or CLI arg (numeric vaultId or hex address).");
    process.exit(1);
  }

  const addresses = await resolveAddresses(chainId);
  const provider = new ethers.JsonRpcProvider(envRpcUrl, chainId);

  // Guard: verify VaultResolver has bytecode on this chain
  const resolverCode = await provider.getCode(addresses.vaultResolver);
  if (resolverCode === "0x") {
    console.error(
      `VaultResolver ${addresses.vaultResolver} has no bytecode on chainId ${chainId}. ` +
      `Wrong RPC/chain? Check CHAIN_ID and VAULT_RESOLVER_ADDRESS.`
    );
    process.exit(1);
  }

  const vaultResolver = new ethers.Contract(addresses.vaultResolver, VAULT_RESOLVER_ABI, provider);

  // Determine vault address
  let vaultId = null;
  let vaultAddress = null;

  if (isNumeric(vaultInput)) {
    vaultId = Number(vaultInput);
    try {
      vaultAddress = safeChecksum(await vaultResolver.getVaultAddress(BigInt(vaultId)));
    } catch (err) {
      console.error(`Failed to resolve vaultId ${vaultId}: ${err.message}`);
      process.exit(1);
    }
    if (!vaultAddress || vaultAddress === ethers.ZeroAddress) {
      console.error(`VaultId ${vaultId} resolved to zero address. Invalid vault.`);
      process.exit(1);
    }
  } else if (isHexAddress(vaultInput)) {
    vaultAddress = safeChecksum(vaultInput);
  } else {
    console.error("VAULT must be a numeric vaultId or a valid EVM hex address.");
    process.exit(1);
  }

  // Guard: verify vault has bytecode on this chain
  const vaultCode = await provider.getCode(vaultAddress);
  if (vaultCode === "0x") {
    console.error(
      `Vault ${vaultAddress} has no bytecode on chainId ${chainId}. ` +
      `Wrong RPC/chain for this vault?`
    );
    process.exit(1);
  }

  // Fetch vault data
  let vaultData;
  try {
    vaultData = await vaultResolver.getVaultEntireData(vaultAddress);
  } catch (err) {
    console.error(`Failed to fetch vault data for ${vaultAddress}: ${err.message}`);
    process.exit(1);
  }

  const cv = vaultData.constantVariables;
  const configs = vaultData.configs;
  const ex = vaultData.exchangePricesAndRates;

  if (vaultId === null && cv.vaultId != null) {
    vaultId = Number(cv.vaultId);
  }

  // Compute rewardsOrFeeRate from magnifier:
  // rewardsOrFeeRateSupply = supplyRateMagnifier - 10000 (relative %)
  // rewardsOrFeeRateBorrow = borrowRateMagnifier - 10000 (relative %)
  const rewardsOrFeeRateSupply = Number(configs.supplyRateMagnifier) - 10000;
  const rewardsOrFeeRateBorrow = Number(configs.borrowRateMagnifier) - 10000;

  const out = {
    chainId,
    vaultId,
    vaultAddress,
    supplyToken: cv.supplyToken,
    borrowToken: cv.borrowToken,
    supplyRateMagnifier: Number(configs.supplyRateMagnifier),
    borrowRateMagnifier: Number(configs.borrowRateMagnifier),
    supplyRateLiquidityPct: toHumanPct(ex.supplyRateLiquidity),
    borrowRateLiquidityPct: toHumanPct(ex.borrowRateLiquidity),
    supplyRateVaultPct: toHumanPct(ex.supplyRateVault),
    borrowRateVaultPct: toHumanPct(ex.borrowRateVault),
    rewardsOrFeeRateSupplyRelativePct: rewardsOrFeeRateSupply / 100,
    rewardsOrFeeRateBorrowRelativePct: rewardsOrFeeRateBorrow / 100,
  };

  console.log(JSON.stringify(out, null, 2));
}

main().catch((err) => {
  console.error("Fatal error:", err?.message || err);
  process.exit(1);
});
