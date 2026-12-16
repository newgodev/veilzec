import { describe, expect, it } from 'vitest';
import {
  buildNoirExecutorBundle,
  createNoirSandbox,
  DEFAULT_REFUND_T1,
  isValidBscAddress,
  isValidZcashMainnetDeposit,
} from '../src/lib/zcashAdapter';
import {
  buildShieldedFundingPlan,
  fetchLive1ClickQuote,
  scorePrivacyPlan,
  zecToZatoshis,
} from '../src/lib/intentsEngine';

describe('VeilZec — Shielded Labs x NoirWallet Integration Suite', () => {
  it('validates Zcash mainnet t1 deposit addresses via official isTransparentZcashAddress', () => {
    expect(isValidZcashMainnetDeposit(DEFAULT_REFUND_T1)).toBe(true);
    expect(isValidZcashMainnetDeposit('not-a-zcash-address')).toBe(false);
    expect(isValidBscAddress('0x71C7656EC7ab88b098defB751B7401B5f6d8976F')).toBe(true);
    expect(isValidBscAddress('0x0000000000000000000000000000000000000000')).toBe(false);
  });

  it('connects real NoirZcashWalletAdapter, builds Rhea SwapClient/Executor, and enforces shielded-only funding', async () => {
    const sandbox = createNoirSandbox(2.5, 'mainnet');
    await sandbox.adapter.connect();
    expect(sandbox.adapter.isConnected).toBe(true);
    expect(sandbox.adapter.shieldedAddress?.startsWith('u1')).toBe(true);

    const bundle = buildNoirExecutorBundle(sandbox.adapter);
    expect(bundle.executor).toBeDefined();
    expect(bundle.swapClient).toBeDefined();

    const tx = await sandbox.rheaWallet.sendTransfer({
      amount: '50000000', // 0.5 ZEC in zatoshis
      depositAddress: DEFAULT_REFUND_T1,
      decimals: 8,
    });
    expect(tx.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sandbox.getShieldedBalanceZec()).toBeCloseTo(2.0, 8);
    expect(sandbox.traces.some((t) => t.fundingSource === 'shielded')).toBe(true);
  });

  it('conserves exact zatoshis across Gas-Seed + standardized denomination split tickets', () => {
    const recipients = [
      '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
      '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
    ];
    for (const totalZec of [0.3, 0.8, 1.35, 2.75]) {
      const legs = buildShieldedFundingPlan({
        totalZec,
        primarySymbol: 'USDT',
        recipients,
        enableGasSeed: true,
        gasSeedZec: 0.05,
        enableSplitBuckets: true,
        enableTimingJitter: true,
        fundingSource: 'shielded',
      });
      const sum = legs.reduce((a, l) => a + l.amountZatoshis, 0);
      expect(sum).toBe(zecToZatoshis(totalZec));
      expect(legs[0].role).toBe('gas-seed');
      expect(legs[0].destinationSymbol).toBe('BNB');
    }
  });

  it('scores shielded split-bucket gas-seeded flow A+ and penalizes transparent single-burst flow', () => {
    const goodInput = {
      totalZec: 0.8,
      primarySymbol: 'USDT' as const,
      recipients: [
        '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
        '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
      ],
      enableGasSeed: true,
      gasSeedZec: 0.05,
      enableSplitBuckets: true,
      enableTimingJitter: true,
      fundingSource: 'shielded' as const,
    };
    const goodLegs = buildShieldedFundingPlan(goodInput);
    const goodScore = scorePrivacyPlan(goodInput, goodLegs);
    expect(goodScore.score).toBeGreaterThanOrEqual(92);
    expect(goodScore.grade).toBe('A+');

    const badInput = {
      ...goodInput,
      totalZec: 0.7319,
      recipients: ['0x71C7656EC7ab88b098defB751B7401B5f6d8976F'],
      enableGasSeed: false,
      enableSplitBuckets: false,
      enableTimingJitter: false,
      fundingSource: 'transparent' as const,
    };
    const badLegs = buildShieldedFundingPlan(badInput);
    const badScore = scorePrivacyPlan(badInput, badLegs);
    expect(badScore.score).toBeLessThan(50);
    expect(badScore.warnings.length).toBeGreaterThanOrEqual(3);
  });

  it('fetches live 1Click cross-chain quotes for native ZEC -> BSC BNB and ZEC -> BSC USDT', async () => {
    const qBnb = await fetchLive1ClickQuote({
      amountZatoshis: 5_000_000, // 0.05 ZEC gas seed
      destinationSymbol: 'BNB',
      recipientBsc: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
      refundZecT1: DEFAULT_REFUND_T1,
      dry: true,
    });
    expect(qBnb.source).toBe('1click-live');
    expect(Number(qBnb.amountOutFormatted)).toBeGreaterThan(0);
    expect(qBnb.timeEstimateSec).toBeGreaterThan(0);

    const qUsdt = await fetchLive1ClickQuote({
      amountZatoshis: 50_000_000, // 0.5 ZEC -> BSC USDT
      destinationSymbol: 'USDT',
      recipientBsc: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
      refundZecT1: DEFAULT_REFUND_T1,
      dry: true,
    });
    expect(qUsdt.source).toBe('1click-live');
    expect(Number(qUsdt.amountOutFormatted)).toBeGreaterThan(1);
  }, 25_000);
});
