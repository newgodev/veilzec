import { isValidBscAddress, isValidZcashMainnetDeposit } from './zcashAdapter';

export const ONECLICK_API = 'https://1click.chaindefuser.com/v0';
export const BSC_PUBLIC_RPC = 'https://bsc-dataseed.binance.org';

export const ZEC_ORIGIN_ASSET = 'nep141:zec.omft.near';
export const ZATOSHIS_PER_ZEC = 100_000_000;

export type BscTargetSymbol = 'BNB' | 'USDT' | 'USDC';

export interface BscAssetConfig {
  symbol: BscTargetSymbol;
  name: string;
  assetId: string;
  decimals: number;
  contractAddress: string | null;
}

export const BSC_ASSETS: Record<BscTargetSymbol, BscAssetConfig> = {
  BNB: {
    symbol: 'BNB',
    name: 'BNB (Native Gas)',
    assetId: 'nep141:bnb.omdep.near',
    decimals: 18,
    contractAddress: null,
  },
  USDT: {
    symbol: 'USDT',
    name: 'Tether USD (BEP-20)',
    assetId: 'nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near',
    decimals: 18,
    contractAddress: '0x55d398326f99059ff775485246999027b3197955',
  },
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin (BEP-20)',
    assetId: 'nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near',
    decimals: 18,
    contractAddress: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d',
  },
};

export interface LiveQuoteResult {
  source: '1click-live' | 'offline-fallback';
  originAsset: string;
  destinationAsset: string;
  destinationSymbol: BscTargetSymbol;
  amountInZatoshis: string;
  amountInZec: string;
  amountInUsd: string;
  amountOutFormatted: string;
  amountOutUsd: string;
  minAmountOut: string;
  timeEstimateSec: number;
  depositAddress?: string;
  deadline: string;
  spreadBps: number;
  raw?: unknown;
}

export interface SplitTicketLeg {
  index: number;
  role: 'gas-seed' | 'shielded-value';
  amountZatoshis: number;
  amountZec: string;
  destinationSymbol: BscTargetSymbol;
  recipientBsc: string;
  delaySeconds: number;
  isStandardBucket: boolean;
}

export interface FundingPlanInput {
  totalZec: number;
  primarySymbol: BscTargetSymbol;
  recipients: string[];
  enableGasSeed: boolean;
  gasSeedZec?: number;
  enableSplitBuckets: boolean;
  enableTimingJitter: boolean;
  fundingSource: 'shielded' | 'transparent';
}

export interface PrivacyAssessment {
  score: number;
  grade: 'A+' | 'A' | 'B' | 'C' | 'D';
  checks: Array<{
    id: string;
    label: string;
    passed: boolean;
    points: number;
    maxPoints: number;
    detail: string;
  }>;
  warnings: string[];
}

const STANDARD_BUCKETS_ZAT = [
  100_000_000, // 1.00 ZEC
  50_000_000,  // 0.50 ZEC
  25_000_000,  // 0.25 ZEC
  10_000_000,  // 0.10 ZEC
  5_000_000,   // 0.05 ZEC
];

export function zecToZatoshis(zec: number): number {
  if (!Number.isFinite(zec) || zec <= 0) {
    throw new Error('ZEC amount must be > 0');
  }
  return Math.round(zec * ZATOSHIS_PER_ZEC);
}

export function zatoshisToZecString(zat: number): string {
  return (zat / ZATOSHIS_PER_ZEC).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * Deterministic anti-correlation split planner:
 * - Preserves exact zatoshi conservation (sum(legs.amountZatoshis) === totalZatoshis).
 * - Optionally carves out a Gas-Seed BNB leg to bootstrap a fresh 0-BNB BSC wallet without CEX KYC.
 * - Decomposes remaining shielded ZEC into standardized denomination buckets (1.0/0.5/0.25/0.1/0.05 ZEC)
 *   plus randomized decorrelation delays across independent fresh BSC recipient addresses.
 */
export function buildShieldedFundingPlan(input: FundingPlanInput): SplitTicketLeg[] {
  const totalZat = zecToZatoshis(input.totalZec);
  const validRecipients = input.recipients.map((r) => r.trim()).filter(isValidBscAddress);
  if (validRecipients.length === 0) {
    throw new Error('At least one valid non-zero BSC recipient address (0x...) is required');
  }

  const legs: SplitTicketLeg[] = [];
  let remaining = totalZat;

  if (input.enableGasSeed && input.primarySymbol !== 'BNB') {
    const requestedSeed = zecToZatoshis(input.gasSeedZec ?? 0.05);
    if (requestedSeed < remaining) {
      legs.push({
        index: 1,
        role: 'gas-seed',
        amountZatoshis: requestedSeed,
        amountZec: zatoshisToZecString(requestedSeed),
        destinationSymbol: 'BNB',
        recipientBsc: validRecipients[0],
        delaySeconds: 0,
        isStandardBucket: STANDARD_BUCKETS_ZAT.includes(requestedSeed),
      });
      remaining -= requestedSeed;
    }
  }

  const chunks: number[] = [];
  if (input.enableSplitBuckets) {
    let rem = remaining;
    for (const bucket of STANDARD_BUCKETS_ZAT) {
      while (rem >= bucket && chunks.length < 6) {
        chunks.push(bucket);
        rem -= bucket;
      }
    }
    if (rem > 0) {
      chunks.push(rem);
    }
  } else {
    chunks.push(remaining);
  }

  // Deterministic pseudo-random decorrelation delays (45s..390s)
  const delaySteps = [75, 165, 290, 410, 560, 720, 900];
  chunks.forEach((zat, i) => {
    const legIdx = legs.length + 1;
    const recipientIndex =
      legs.length === 0 ? i % validRecipients.length : (i + (validRecipients.length > 1 ? 1 : 0)) % validRecipients.length;
    legs.push({
      index: legIdx,
      role: 'shielded-value',
      amountZatoshis: zat,
      amountZec: zatoshisToZecString(zat),
      destinationSymbol: input.primarySymbol,
      recipientBsc: validRecipients[recipientIndex],
      delaySeconds: input.enableTimingJitter ? delaySteps[i % delaySteps.length] : 0,
      isStandardBucket: STANDARD_BUCKETS_ZAT.includes(zat),
    });
  });

  // Strict invariant: exact zatoshi conservation
  const conserved = legs.reduce((acc, l) => acc + l.amountZatoshis, 0);
  if (conserved !== totalZat) {
    throw new Error(`Zatoshi conservation invariant violated: ${conserved} !== ${totalZat}`);
  }

  return legs;
}

export function scorePrivacyPlan(input: FundingPlanInput, legs: SplitTicketLeg[]): PrivacyAssessment {
  const warnings: string[] = [];

  const shieldedOk = input.fundingSource === 'shielded';
  if (!shieldedOk) {
    warnings.push('Transparent ZEC input links your on-chain t-address history directly to the solver deposit.');
  }

  const standardCount = legs.filter((l) => l.isStandardBucket).length;
  const denomScore = Math.round((standardCount / Math.max(1, legs.length)) * 20);
  const denomOk = denomScore >= 16;
  if (!denomOk) {
    warnings.push('Non-standard ZEC transfer amount enables cross-chain amount-matching correlation.');
  }

  const distinctDelays = new Set(legs.map((l) => l.delaySeconds)).size;
  const timingOk = input.enableTimingJitter && (legs.length === 1 || distinctDelays === legs.length);
  const timingPoints = timingOk ? 20 : input.enableTimingJitter ? 12 : 4;
  if (!input.enableTimingJitter) {
    warnings.push('Zero timing jitter lets observers correlate simultaneous ZEC -> BSC settlements.');
  }

  const valueLegs = legs.filter((l) => l.role === 'shielded-value');
  const uniqueValueRecips = new Set(valueLegs.map((l) => l.recipientBsc.toLowerCase())).size;
  const recipOk = valueLegs.length <= 1 || uniqueValueRecips >= Math.min(valueLegs.length, 2);
  const recipPoints =
    valueLegs.length > 1 && uniqueValueRecips === valueLegs.length
      ? 20
      : uniqueValueRecips >= 2 || valueLegs.length === 1
        ? 15
        : 6;
  if (valueLegs.length > 1 && uniqueValueRecips === 1) {
    warnings.push('All split legs target one BSC address; add fresh stealth BSC addresses to break consolidation links.');
  }

  const hasGasSeed = legs.some((l) => l.role === 'gas-seed') || input.primarySymbol === 'BNB';
  const gasPoints = hasGasSeed ? 15 : 8;
  if (!hasGasSeed) {
    warnings.push('Funding BEP-20 stablecoins without a BNB gas-seed forces you to fund gas from another wallet (identity leak).');
  }

  const checks = [
    {
      id: 'shielded',
      label: 'Orchard/Sapling Shielded Funding Source',
      passed: shieldedOk,
      points: shieldedOk ? 25 : 0,
      maxPoints: 25,
      detail: shieldedOk
        ? 'NoirWallet enforces fundingSource: "shielded" — zero sender t-address link.'
        : 'Transparent funding exposes UTXO provenance.',
    },
    {
      id: 'denomination',
      label: 'Standardized ZEC Denomination Buckets',
      passed: denomOk,
      points: denomScore,
      maxPoints: 20,
      detail: `${standardCount}/${legs.length} legs match standard buckets (0.05/0.1/0.25/0.5/1.0 ZEC).`,
    },
    {
      id: 'timing',
      label: 'Cross-Chain Timing Decorrelation',
      passed: timingOk,
      points: timingPoints,
      maxPoints: 20,
      detail: input.enableTimingJitter
        ? `Staggered execution across ${distinctDelays} jitter window(s).`
        : 'Immediate single-burst dispatch (correlatable).',
    },
    {
      id: 'recipients',
      label: 'Recipient Address Isolation',
      passed: recipOk,
      points: recipPoints,
      maxPoints: 20,
      detail: `${uniqueValueRecips} unique BSC recipient address(es) across ${valueLegs.length} value leg(s).`,
    },
    {
      id: 'gas-seed',
      label: 'Cold-Wallet BNB Gas-Seed Bootstrap',
      passed: hasGasSeed,
      points: gasPoints,
      maxPoints: 15,
      detail: hasGasSeed
        ? 'Fresh BSC wallet receives native BNB gas directly from shielded ZEC (no CEX/faucet link).'
        : 'Enable Gas-Seed to avoid linking a second gas-funding wallet.',
    },
  ];

  const score = checks.reduce((s, c) => s + c.points, 0);
  const grade: PrivacyAssessment['grade'] =
    score >= 92 ? 'A+' : score >= 82 ? 'A' : score >= 68 ? 'B' : score >= 50 ? 'C' : 'D';

  return { score, grade, checks, warnings };
}

export interface FetchLiveQuoteParams {
  amountZatoshis: number;
  destinationSymbol: BscTargetSymbol;
  recipientBsc: string;
  refundZecT1: string;
  slippageToleranceBps?: number;
  dry?: boolean;
  fetchImpl?: typeof fetch;
}

export async function fetchLive1ClickQuote(params: FetchLiveQuoteParams): Promise<LiveQuoteResult> {
  if (!isValidBscAddress(params.recipientBsc)) {
    throw new Error(`Invalid BSC recipient address: ${params.recipientBsc}`);
  }
  if (!isValidZcashMainnetDeposit(params.refundZecT1)) {
    throw new Error(`Invalid Zcash mainnet refund address: ${params.refundZecT1}`);
  }
  const dst = BSC_ASSETS[params.destinationSymbol];
  const deadline = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const payload = {
    dry: params.dry ?? true,
    swapType: 'EXACT_INPUT',
    slippageTolerance: params.slippageToleranceBps ?? 100,
    originAsset: ZEC_ORIGIN_ASSET,
    depositType: 'ORIGIN_CHAIN',
    destinationAsset: dst.assetId,
    amount: String(params.amountZatoshis),
    refundTo: params.refundZecT1,
    refundType: 'ORIGIN_CHAIN',
    recipient: params.recipientBsc,
    recipientType: 'DESTINATION_CHAIN',
    deadline,
  };

  const f = params.fetchImpl ?? fetch;
  const resp = await f(`${ONECLICK_API}/quote`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`1Click quote failed (HTTP ${resp.status}): ${txt.slice(0, 220)}`);
  }

  const data = (await resp.json()) as {
    quote?: {
      amountIn?: string;
      amountInFormatted?: string;
      amountInUsd?: string;
      amountOutFormatted?: string;
      amountOutUsd?: string;
      minAmountOut?: string;
      timeEstimate?: number;
      depositAddress?: string;
      deadline?: string;
    };
  };

  const q = data.quote ?? {};
  const inUsd = Number(q.amountInUsd ?? 0);
  const outUsd = Number(q.amountOutUsd ?? 0);
  const spreadBps = inUsd > 0 ? Math.max(0, Math.round(((inUsd - outUsd) / inUsd) * 10_000)) : 50;

  return {
    source: '1click-live',
    originAsset: ZEC_ORIGIN_ASSET,
    destinationAsset: dst.assetId,
    destinationSymbol: params.destinationSymbol,
    amountInZatoshis: q.amountIn ?? String(params.amountZatoshis),
    amountInZec: q.amountInFormatted ?? zatoshisToZecString(params.amountZatoshis),
    amountInUsd: Number(q.amountInUsd ?? 0).toFixed(2),
    amountOutFormatted: q.amountOutFormatted ?? '0',
    amountOutUsd: Number(q.amountOutUsd ?? 0).toFixed(2),
    minAmountOut: q.minAmountOut ?? '0',
    timeEstimateSec: Number(q.timeEstimate ?? 450),
    depositAddress: q.depositAddress,
    deadline: q.deadline ?? deadline,
    spreadBps,
    raw: data,
  };
}

export async function probeBscAddressFreshness(
  address: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ blockNumber: number; bnbBalance: string; isFreshColdWallet: boolean }> {
  if (!isValidBscAddress(address)) {
    throw new Error(`Invalid BSC address: ${address}`);
  }
  const rpcCall = async (method: string, params: unknown[]) => {
    const r = await fetchImpl(BSC_PUBLIC_RPC, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const j = (await r.json()) as { result?: string };
    return j.result ?? '0x0';
  };
  const [blkHex, balHex] = await Promise.all([
    rpcCall('eth_blockNumber', []),
    rpcCall('eth_getBalance', [address, 'latest']),
  ]);
  const blockNumber = parseInt(blkHex, 16) || 0;
  const wei = BigInt(balHex || '0x0');
  const bnbNum = Number(wei) / 1e18;
  return {
    blockNumber,
    bnbBalance: bnbNum.toFixed(6),
    isFreshColdWallet: wei === 0n,
  };
}
