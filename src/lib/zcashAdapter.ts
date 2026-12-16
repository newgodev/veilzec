import {
  NoirZcashWalletAdapter,
  type NoirZcashProvider,
} from '@rhea-finance/zcash-wallet-adapter/noir-wallet';
import {
  WalletStore,
  WalletReadyState,
  type ZcashBalanceResult,
  type ZcashConnection,
  type ZcashFundingSource,
  type ZcashNetwork,
  type ZcashSendTransactionRequest,
} from '@rhea-finance/zcash-wallet-adapter/core';
import {
  createNoirSwapClient,
  createNoirZcashExecutor,
  createRheaZcashWalletAdapter,
  isTransparentZcashAddress,
  PRODUCTION_API_BASE_URL,
  type RheaZcashWalletAdapter,
} from '@rhea-finance/zcash-wallet-adapter/aggregation';

export {
  NoirZcashWalletAdapter,
  WalletStore,
  WalletReadyState,
  createNoirZcashExecutor,
  createRheaZcashWalletAdapter,
  isTransparentZcashAddress,
  PRODUCTION_API_BASE_URL,
};

export interface RpcTraceEntry {
  id: string;
  ts: string;
  method: string;
  fundingSource?: ZcashFundingSource;
  summary: string;
  txHash?: string;
}

export interface SandboxNoirHandle {
  provider: NoirZcashProvider;
  adapter: NoirZcashWalletAdapter;
  rheaWallet: RheaZcashWalletAdapter;
  traces: RpcTraceEntry[];
  getShieldedBalanceZec: () => number;
}

// Valid Base58Check Zcash mainnet t1 refund address (verified against 1Click API)
export const DEFAULT_REFUND_T1 = 't1KSCTsZQZDD4k5soiRkAVYwLBj8VvN8jXk';
export const DEFAULT_SANDBOX_UNIFIED =
  'u1veilzecshieldedorchard8k4m7x2q9r5t3v6w8y0z2a4c6e8g0j2m4p6r8t0v2x4z6a8c0e2g4j6m8p0r2t4';

export function isValidBscAddress(addr: string): boolean {
  if (!/^0x[a-fA-F0-9]{40}$/.test(addr)) return false;
  const lower = addr.toLowerCase();
  if (lower === '0x0000000000000000000000000000000000000000') return false;
  if (lower === '0x000000000000000000000000000000000000dead') return false;
  return true;
}

export function isValidZcashMainnetDeposit(address: string): boolean {
  return isTransparentZcashAddress(address, 'zcash:mainnet');
}

export function assertShieldedTransfer(req: ZcashSendTransactionRequest): void {
  if (req.fundingSource !== 'shielded') {
    throw new Error(
      `VeilZec policy violation: fundingSource must be "shielded" (got "${String(req.fundingSource)}")`,
    );
  }
  const amt = Number(req.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error('ZEC transfer amount must be a positive finite number');
  }
  if (!isValidZcashMainnetDeposit(req.to)) {
    throw new Error(`Invalid Zcash mainnet deposit address: ${req.to}`);
  }
}

function deterministicHex(seed: string, bytes = 32): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  let out = '';
  for (let i = 0; i < bytes; i++) {
    h1 = Math.imul(h1 ^ (h2 >>> 3) ^ i, 0x27d4eb2d) >>> 0;
    h2 = Math.imul(h2 ^ (h1 >>> 5) ^ (i * 17), 0x165667b1) >>> 0;
    out += ((h1 ^ h2) & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Builds a standards-compliant NoirZcashProvider implementing the exact
 * window.noirwallet.zcash JSON-RPC interface used by @rhea-finance/zcash-wallet-adapter.
 * Enables live end-to-end verification of NoirZcashWalletAdapter + createRheaZcashWalletAdapter
 * + createNoirZcashExecutor even when the NoirWallet browser extension is not installed.
 */
export function createNoirSandbox(
  initialShieldedZec = 4.25,
  network: ZcashNetwork = 'mainnet',
  onTrace?: (entry: RpcTraceEntry) => void,
): SandboxNoirHandle {
  let shieldedBalance = initialShieldedZec;
  const transparentBalance = 0.0;
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const traces: RpcTraceEntry[] = [];
  let nonce = 1;

  const pushTrace = (entry: Omit<RpcTraceEntry, 'id' | 'ts'>) => {
    const full: RpcTraceEntry = {
      id: `rpc-${nonce++}`,
      ts: new Date().toISOString().slice(11, 19),
      ...entry,
    };
    traces.unshift(full);
    onTrace?.(full);
  };

  const connection: ZcashConnection = {
    transparent: DEFAULT_REFUND_T1,
    shielded: DEFAULT_SANDBOX_UNIFIED,
    accounts: [
      {
        id: 'noir-shielded-0',
        label: 'Noir Orchard Vault #1',
        walletId: 'noir-sandbox',
        accountId: '0',
        addresses: {
          transparent: DEFAULT_REFUND_T1,
          shielded: DEFAULT_SANDBOX_UNIFIED,
        },
      },
    ],
  };

  const provider: NoirZcashProvider = {
    async request<T = unknown>({ method, params }: { method: string; params?: readonly unknown[] }): Promise<T> {
      if (
        method === 'zcash_requestAccounts' ||
        method === 'zcash_getAccounts' ||
        method === 'zcash_getAddresses' ||
        method === 'zcash_connect'
      ) {
        pushTrace({
          method,
          summary: `Connected NoirWallet (${network}) · Orchard u1... + Refund ${DEFAULT_REFUND_T1.slice(0, 10)}...`,
        });
        return connection as unknown as T;
      }

      if (method === 'zcash_getBalance') {
        const res: ZcashBalanceResult = {
          transparent: transparentBalance.toFixed(8),
          shielded: shieldedBalance.toFixed(8),
          total: (shieldedBalance + transparentBalance).toFixed(8),
          spendable: shieldedBalance.toFixed(8),
          available: shieldedBalance.toFixed(8),
          accounts: [
            {
              id: 'noir-shielded-0',
              walletId: 'noir-sandbox',
              accountId: '0',
              synced: true,
              balance: {
                transparent: transparentBalance.toFixed(8),
                shielded: shieldedBalance.toFixed(8),
                total: shieldedBalance.toFixed(8),
              },
            },
          ],
        };
        pushTrace({
          method,
          summary: `Shielded Orchard spendable: ${shieldedBalance.toFixed(4)} ZEC (Transparent: 0.0000 ZEC)`,
        });
        return res as unknown as T;
      }

      if (method === 'zcash_getPublicKey') {
        const opts = (params?.[0] ?? {}) as { signingMode?: string };
        const pubkey = `02${deterministicHex('noir-pubkey-zcash', 32)}`;
        const pk = {
          pubkey,
          publicKey: pubkey,
          address: DEFAULT_REFUND_T1,
          signingMode: opts.signingMode ?? 'current',
        };
        pushTrace({ method, summary: `Derived Zcash public key ${pubkey.slice(0, 18)}...` });
        return pk as unknown as T;
      }

      if (method === 'zcash_signMessage') {
        const msg = String(params?.[0] ?? '');
        const opts = (params?.[1] ?? {}) as { signingMode?: string };
        const pubkey = `02${deterministicHex('noir-pubkey-zcash', 32)}`;
        const sig = deterministicHex(`sig:${msg}`, 64);
        pushTrace({ method, summary: `Signed cross-chain intent attestation (${sig.slice(0, 16)}...)` });
        return {
          signature: sig,
          pubkey,
          address: DEFAULT_REFUND_T1,
          signingMode: opts.signingMode ?? 'current',
        } as unknown as T;
      }

      if (method === 'zcash_sendTransaction' || method === 'zcash_transfer') {
        const req = (params?.[0] ?? {}) as ZcashSendTransactionRequest;
        const fundingSource: ZcashFundingSource = req.fundingSource ?? 'shielded';
        assertShieldedTransfer({ ...req, fundingSource });
        const amt = Number(req.amount);
        if (amt > shieldedBalance) {
          throw new Error(`Insufficient shielded ZEC balance (${shieldedBalance.toFixed(4)} ZEC available)`);
        }
        shieldedBalance = Number((shieldedBalance - amt).toFixed(8));
        const txHash = deterministicHex(`zec-shielded:${req.to}:${req.amount}:${nonce}`, 32);
        pushTrace({
          method,
          fundingSource,
          txHash,
          summary: `Spent ${amt.toFixed(4)} shielded ZEC -> one-time solver deposit ${req.to.slice(0, 14)}...`,
        });
        return txHash as unknown as T;
      }

      if (method === 'zcash_disconnect') {
        pushTrace({ method, summary: 'Disconnected NoirWallet session' });
        return undefined as unknown as T;
      }

      throw new Error(`Unsupported NoirZcashProvider method: ${method}`);
    },
    on(event: string, handler: (...args: unknown[]) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
    },
    removeListener(event: string, handler: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(handler);
    },
    async disconnect() {
      pushTrace({ method: 'disconnect', summary: 'Disconnected NoirWallet session' });
    },
  };

  const adapter = new NoirZcashWalletAdapter({ network, provider });
  const rheaWallet = createRheaZcashWalletAdapter(adapter, {
    fundingSource: 'shielded',
    decimals: 8,
  });

  return {
    provider,
    adapter,
    rheaWallet,
    traces,
    getShieldedBalanceZec: () => shieldedBalance,
  };
}

export function createBrowserNoirAdapter(network: ZcashNetwork = 'mainnet'): NoirZcashWalletAdapter {
  return new NoirZcashWalletAdapter({ network });
}

export function buildNoirExecutorBundle(adapter: NoirZcashWalletAdapter) {
  const executor = createNoirZcashExecutor(adapter, {
    fundingSource: 'shielded',
    decimals: 8,
  });
  const swapClient = createNoirSwapClient({
    wallet: adapter,
    zcash: { fundingSource: 'shielded', decimals: 8 },
  });
  return { executor, swapClient, apiBase: PRODUCTION_API_BASE_URL };
}
