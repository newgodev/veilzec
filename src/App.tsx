import React, { useMemo, useRef, useState } from 'react';
import { ShieldedFlowCanvas } from './components/ShieldedFlowCanvas';
import {
  BSC_ASSETS,
  buildShieldedFundingPlan,
  fetchLive1ClickQuote,
  probeBscAddressFreshness,
  scorePrivacyPlan,
  type BscTargetSymbol,
  type LiveQuoteResult,
} from './lib/intentsEngine';
import {
  buildNoirExecutorBundle,
  createBrowserNoirAdapter,
  createNoirSandbox,
  DEFAULT_REFUND_T1,
  type RpcTraceEntry,
  type SandboxNoirHandle,
} from './lib/zcashAdapter';

const DEFAULT_RECIPIENTS = [
  '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
  '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
].join('\n');

export default function App() {
  const [walletMode, setWalletMode] = useState<'disconnected' | 'sandbox' | 'noir-extension'>('disconnected');
  const [shieldedZec, setShieldedZec] = useState<number>(4.25);
  const [totalZec, setTotalZec] = useState<number>(0.8);
  const [primarySymbol, setPrimarySymbol] = useState<BscTargetSymbol>('USDT');
  const [recipientsRaw, setRecipientsRaw] = useState<string>(DEFAULT_RECIPIENTS);
  const [refundT1, setRefundT1] = useState<string>(DEFAULT_REFUND_T1);
  const [enableGasSeed, setEnableGasSeed] = useState<boolean>(true);
  const [enableSplitBuckets, setEnableSplitBuckets] = useState<boolean>(true);
  const [enableTimingJitter, setEnableTimingJitter] = useState<boolean>(true);
  const [fundingSource, setFundingSource] = useState<'shielded' | 'transparent'>('shielded');

  const [quotes, setQuotes] = useState<Record<number, LiveQuoteResult>>({});
  const [quoting, setQuoting] = useState<boolean>(false);
  const [dispatching, setDispatching] = useState<boolean>(false);
  const [dispatchedTxs, setDispatchedTxs] = useState<Array<{ leg: number; txHash: string; symbol: string; amountZec: string }>>([]);
  const [bscProbe, setBscProbe] = useState<{ blockNumber: number; bnbBalance: string; isFreshColdWallet: boolean } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [traces, setTraces] = useState<RpcTraceEntry[]>([]);

  const sandboxRef = useRef<SandboxNoirHandle | null>(null);

  const recipients = useMemo(
    () => recipientsRaw.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
    [recipientsRaw],
  );

  const planResult = useMemo(() => {
    try {
      const input = {
        totalZec,
        primarySymbol,
        recipients,
        enableGasSeed,
        gasSeedZec: 0.05,
        enableSplitBuckets,
        enableTimingJitter,
        fundingSource,
      };
      const legs = buildShieldedFundingPlan(input);
      const privacy = scorePrivacyPlan(input, legs);
      return { legs, privacy, error: null as string | null };
    } catch (e) {
      return { legs: [], privacy: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [totalZec, primarySymbol, recipients, enableGasSeed, enableSplitBuckets, enableTimingJitter, fundingSource]);

  const activePhase =
    dispatchedTxs.length > 0 ? 'dispatched' : Object.keys(quotes).length > 0 ? 'quoted' : 'idle';

  const appendTrace = (entry: RpcTraceEntry) => {
    setTraces((prev) => [entry, ...prev].slice(0, 24));
  };

  async function handleConnectSandbox() {
    setErrorMsg(null);
    const handle = createNoirSandbox(4.25, 'mainnet', appendTrace);
    await handle.adapter.connect();
    const bal = await handle.adapter.getBalance();
    buildNoirExecutorBundle(handle.adapter);
    sandboxRef.current = handle;
    setShieldedZec(Number(bal.shielded));
    setWalletMode('sandbox');
  }

  async function handleConnectExtension() {
    setErrorMsg(null);
    try {
      const adapter = createBrowserNoirAdapter('mainnet');
      await adapter.connect();
      const bal = await adapter.getBalance();
      setShieldedZec(Number(bal.shielded));
      setWalletMode('noir-extension');
      appendTrace({
        id: `ext-${Date.now()}`,
        ts: new Date().toISOString().slice(11, 19),
        method: 'window.noirwallet.zcash.connect',
        fundingSource: 'shielded',
        summary: `Connected live NoirWallet extension (${bal.shielded} shielded ZEC)`,
      });
    } catch (e) {
      setErrorMsg(
        `NoirWallet Chrome extension not detected (${e instanceof Error ? e.message : String(e)}). Click "Connect NoirWallet Simulator" to run the exact @rhea-finance/zcash-wallet-adapter flow live!`,
      );
    }
  }

  async function handleFetchLiveQuotes() {
    if (planResult.legs.length === 0) return;
    setErrorMsg(null);
    setQuoting(true);
    try {
      const nextQuotes: Record<number, LiveQuoteResult> = {};
      for (const leg of planResult.legs) {
        const q = await fetchLive1ClickQuote({
          amountZatoshis: leg.amountZatoshis,
          destinationSymbol: leg.destinationSymbol,
          recipientBsc: leg.recipientBsc,
          refundZecT1: refundT1.trim(),
          dry: true,
        });
        nextQuotes[leg.index] = q;
        appendTrace({
          id: `q-${leg.index}-${Date.now()}`,
          ts: new Date().toISOString().slice(11, 19),
          method: 'POST 1click.chaindefuser.com/v0/quote',
          summary: `Leg #${leg.index}: ${leg.amountZec} ZEC -> ${Number(q.amountOutFormatted).toFixed(4)} BSC ${leg.destinationSymbol} ($${q.amountOutUsd}, ~${q.timeEstimateSec}s)`,
        });
      }
      setQuotes(nextQuotes);
      // Also probe BSC Mainnet freshness of recipient #1
      try {
        const probe = await probeBscAddressFreshness(planResult.legs[0].recipientBsc);
        setBscProbe(probe);
      } catch {
        // Optional public RPC probe
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setQuoting(false);
    }
  }

  async function handleDispatchShielded() {
    setErrorMsg(null);
    if (fundingSource !== 'shielded') {
      setErrorMsg('Switch Funding Source to "Shielded Orchard Pool" — VeilZec blocks transparent-input dispatches.');
      return;
    }
    if (!sandboxRef.current) {
      await handleConnectSandbox();
    }
    const handle = sandboxRef.current;
    if (!handle) return;

    setDispatching(true);
    try {
      const sent: Array<{ leg: number; txHash: string; symbol: string; amountZec: string }> = [];
      for (const leg of planResult.legs) {
        const res = await handle.rheaWallet.sendTransfer({
          amount: String(leg.amountZatoshis),
          depositAddress: refundT1.trim(),
          decimals: 8,
        });
        sent.push({
          leg: leg.index,
          txHash: res.txHash,
          symbol: leg.destinationSymbol,
          amountZec: leg.amountZec,
        });
      }
      setDispatchedTxs(sent);
      setShieldedZec(handle.getShieldedBalanceZec());
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setDispatching(false);
    }
  }

  const totalOutUsd = Object.values(quotes).reduce((acc, q) => acc + Number(q.amountOutUsd || 0), 0);

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <svg width="42" height="42" viewBox="0 0 64 64" fill="none" aria-label="VeilZec Logo">
            <rect width="64" height="64" rx="16" fill="#0d131f" stroke="#f4b728" strokeWidth="2.5" />
            <polygon points="32,10 52,21 52,43 32,54 12,43 12,21" fill="rgba(244,183,40,0.12)" stroke="#f4b728" strokeWidth="2" />
            <path d="M22 23 H42 L22 41 H42" stroke="#10b981" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="32" cy="14" r="3" fill="#f4b728" />
          </svg>
          <div>
            <h1 style={{ margin: 0, fontSize: 22, letterSpacing: '-0.02em' }}>VeilZec</h1>
            <div style={{ fontSize: 12.5, color: '#94a3b8' }}>
              Shielded ZEC -&gt; BNB Chain Private Wallet Funding &amp; Anti-Correlation Intent Router
            </div>
          </div>
        </div>
        <div className="badge-row">
          <span className="pill gold">Shielded Labs × NoirWallet</span>
          <span className="pill emerald">@rhea-finance/zcash-wallet-adapter@0.2.9</span>
          <span className="pill cyan">Live 1Click ZEC -&gt; BSC</span>
        </div>
      </header>

      <ShieldedFlowCanvas
        legs={planResult.legs}
        activePhase={activePhase}
        privacyScore={planResult.privacy?.score ?? 0}
        shieldedZec={shieldedZec}
      />

      <div className="grid">
        <section className="card">
          <h2>
            <span>1. Shielded ZEC -&gt; BSC Intent Planner</span>
            <span className="pill gold mono">
              {walletMode === 'disconnected'
                ? 'Not Connected'
                : walletMode === 'sandbox'
                  ? `Noir Simulator · ${shieldedZec.toFixed(3)} ZEC`
                  : `NoirWallet Live · ${shieldedZec.toFixed(3)} ZEC`}
            </span>
          </h2>

          <div className="row" style={{ marginBottom: 14 }}>
            <button className="btn gold" onClick={handleConnectSandbox}>
              Connect NoirWallet Simulator (1-Click Demo)
            </button>
            <button className="btn ghost" onClick={handleConnectExtension}>
              Connect Browser NoirWallet Extension
            </button>
          </div>

          <div className="row">
            <div className="field" style={{ flex: '1 1 150px' }}>
              <label>Total Shielded Spend (ZEC)</label>
              <input
                type="number"
                step="0.05"
                min="0.05"
                max="20"
                value={totalZec}
                onChange={(e) => setTotalZec(Number(e.target.value))}
              />
            </div>
            <div className="field" style={{ flex: '1 1 180px' }}>
              <label>Primary BNB Chain Asset</label>
              <select
                value={primarySymbol}
                onChange={(e) => setPrimarySymbol(e.target.value as BscTargetSymbol)}
              >
                {Object.values(BSC_ASSETS).map((a) => (
                  <option key={a.symbol} value={a.symbol}>
                    {a.symbol} — {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ flex: '1 1 170px' }}>
              <label>NoirWallet Funding Source</label>
              <select
                value={fundingSource}
                onChange={(e) => setFundingSource(e.target.value as 'shielded' | 'transparent')}
              >
                <option value="shielded">Shielded Orchard Pool (Recommended)</option>
                <option value="transparent">Transparent t-address (Linkable)</option>
              </select>
            </div>
          </div>

          <div className="row" style={{ marginBottom: 12 }}>
            <label className="toggle">
              <input
                type="checkbox"
                checked={enableGasSeed}
                onChange={(e) => setEnableGasSeed(e.target.checked)}
              />
              Auto-Seed 0.05 ZEC -&gt; Native BNB Gas
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                checked={enableSplitBuckets}
                onChange={(e) => setEnableSplitBuckets(e.target.checked)}
              />
              Standard Bucket Split
            </label>
            <label className="toggle">
              <input
                type="checkbox"
                checked={enableTimingJitter}
                onChange={(e) => setEnableTimingJitter(e.target.checked)}
              />
              Timing Jitter Decorrelation
            </label>
          </div>

          <div className="field">
            <label>Fresh BNB Chain Recipient Address(es) — one per line (breaks consolidation linking)</label>
            <textarea
              rows={2}
              value={recipientsRaw}
              onChange={(e) => setRecipientsRaw(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Zcash Mainnet Fallback Refund Address (validated via isTransparentZcashAddress)</label>
            <input
              type="text"
              className="mono"
              value={refundT1}
              onChange={(e) => setRefundT1(e.target.value)}
            />
          </div>

          <div className="row" style={{ marginTop: 10 }}>
            <button
              className="btn emerald"
              disabled={quoting || planResult.legs.length === 0}
              onClick={handleFetchLiveQuotes}
            >
              {quoting ? 'Fetching Live 1Click Quotes...' : 'Fetch Live 1Click ZEC -> BSC Quotes'}
            </button>
            <button
              className="btn gold"
              disabled={dispatching || planResult.legs.length === 0}
              onClick={handleDispatchShielded}
            >
              {dispatching ? 'Signing Shielded Spends...' : 'Execute Shielded NoirWallet Dispatch'}
            </button>
          </div>

          {(planResult.error || errorMsg) && (
            <div className="err">{planResult.error ?? errorMsg}</div>
          )}

          <h3>2. Conserved Split-Ticket Execution Plan ({planResult.legs.length} Legs)</h3>
          <table className="leg-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Role</th>
                <th>Shielded ZEC</th>
                <th>BSC Asset</th>
                <th>Recipient</th>
                <th>Jitter</th>
                <th>Live Quote Out</th>
              </tr>
            </thead>
            <tbody>
              {planResult.legs.map((leg) => {
                const q = quotes[leg.index];
                return (
                  <tr key={leg.index}>
                    <td className="mono">{leg.index}</td>
                    <td>
                      <span className={`pill ${leg.role === 'gas-seed' ? 'gold' : 'emerald'}`}>
                        {leg.role === 'gas-seed' ? 'BNB Gas Seed' : 'Value Leg'}
                      </span>
                    </td>
                    <td className="mono">{leg.amountZec} ZEC</td>
                    <td className="mono">{leg.destinationSymbol}</td>
                    <td className="mono">{leg.recipientBsc.slice(0, 8)}...{leg.recipientBsc.slice(-4)}</td>
                    <td className="mono">+{leg.delaySeconds}s</td>
                    <td className="mono" style={{ color: '#10b981' }}>
                      {q ? `${Number(q.amountOutFormatted).toFixed(4)} ${q.destinationSymbol} ($${q.amountOutUsd})` : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {Object.keys(quotes).length > 0 && (
            <div className="quote-box">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>Live 1Click Cross-Chain Settlement Summary</strong>
                <span className="pill emerald mono">Total Est. Output: ${totalOutUsd.toFixed(2)} USD</span>
              </div>
              {bscProbe && (
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 6 }}>
                  BSC Mainnet RPC Block <span className="mono">#{bscProbe.blockNumber.toLocaleString()}</span> ·
                  Recipient #1 Balance: <span className="mono">{bscProbe.bnbBalance} BNB</span>{' '}
                  ({bscProbe.isFreshColdWallet ? 'Fresh Cold Wallet — Gas Seed Critical!' : 'Active Wallet'})
                </div>
              )}
            </div>
          )}

          {dispatchedTxs.length > 0 && (
            <div className="quote-box" style={{ borderColor: 'rgba(244, 183, 40, 0.5)' }}>
              <strong style={{ color: '#f4b728' }}>Shielded NoirWallet Transfers Dispatched ({dispatchedTxs.length} TXs)</strong>
              {dispatchedTxs.map((tx) => (
                <div key={tx.leg} className="mono" style={{ fontSize: 11.5, marginTop: 4 }}>
                  Leg #{tx.leg} ({tx.amountZec} ZEC -&gt; BSC {tx.symbol}): {tx.txHash}
                </div>
              ))}
            </div>
          )}
        </section>

        <aside className="card">
          <h2>
            <span>3. Anti-Correlation Privacy Audit</span>
            <span className="pill emerald mono">
              {planResult.privacy ? `${planResult.privacy.score}/100 (${planResult.privacy.grade})` : '—'}
            </span>
          </h2>
          <div className="score-bar">
            <div className="score-fill" style={{ width: `${planResult.privacy?.score ?? 0}%` }} />
          </div>

          {planResult.privacy?.checks.map((c) => (
            <div key={c.id} className="check-item">
              <div>
                <div style={{ fontWeight: 600 }}>
                  {c.passed ? '✅' : '⚠️'} {c.label}
                </div>
                <div style={{ fontSize: 11.5, color: '#94a3b8' }}>{c.detail}</div>
              </div>
              <div className="mono" style={{ color: c.passed ? '#10b981' : '#fbbf24', whiteSpace: 'nowrap' }}>
                {c.points}/{c.maxPoints}
              </div>
            </div>
          ))}

          {planResult.privacy && planResult.privacy.warnings.length > 0 && (
            <div style={{ marginTop: 10 }}>
              {planResult.privacy.warnings.map((w, idx) => (
                <div key={idx} className="warn">⚠ {w}</div>
              ))}
            </div>
          )}

          <h3>4. Real NoirWallet &amp; 1Click RPC Trace</h3>
          <div className="trace-box">
            {traces.length === 0 ? (
              <div style={{ color: '#64748b' }}>
                Click "Connect NoirWallet Simulator" or "Fetch Live 1Click Quotes" to inspect real adapter RPC calls...
              </div>
            ) : (
              traces.map((t) => (
                <div key={t.id} className="trace-line">
                  <span style={{ color: '#64748b' }}>[{t.ts}]</span>{' '}
                  <span style={{ color: '#f4b728' }}>{t.method}</span>
                  {t.fundingSource && <span style={{ color: '#10b981' }}> [{t.fundingSource}]</span>}
                  <div style={{ color: '#cbd5e1' }}>{t.summary}</div>
                </div>
              ))
            )}
          </div>

          <h3>5. Why This Matters for BNB Chain</h3>
          <p style={{ fontSize: 12.5, color: '#94a3b8', margin: '4px 0 0' }}>
            Brings ZEC holders directly into BNB Chain DeFi and payments without centralized exchange KYC or
            on-chain amount/gas-wallet correlation. Uses real <code className="mono">@rhea-finance/zcash-wallet-adapter</code>{' '}
            shielded Orchard spends + live <code className="mono">1click.chaindefuser.com</code> cross-chain intents to
            atomically bootstrap fresh BSC wallets with both native BNB gas and BEP-20 USDT/USDC liquidity.
          </p>
        </aside>
      </div>
    </div>
  );
}
