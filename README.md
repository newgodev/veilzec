# VeilZec — Shielded ZEC to BNB Chain Private Wallet Funding & Split-Ticket Router

Built for the **BNB Chain Privacy Hackathon — Shielded Labs × NoirWallet Track (`Bringing ZEC to BNB Chain`)**.

- **Live Web App:** https://newgodev.github.io/veilzec/
- **Repository:** https://github.com/newgodev/veilzec

## Problem
ZEC holders who want to use BNB Chain DeFi, payments, or fresh operational wallets face three privacy breaks:
1. **CEX KYC Bottleneck:** Bridging ZEC -> BNB/USDT through a centralized exchange ties real-world identity to every downstream BSC address.
2. **Gas Cold-Start Link:** Sending BEP-20 USDT/USDC to a fresh BSC address still forces the user to fund native BNB gas from a previously linked wallet.
3. **Cross-Chain Amount & Timing Correlation:** Sending an arbitrary transparent ZEC amount in a single burst leaks a direct 1:1 link between the Zcash deposit and the BSC recipient.

## Solution
**VeilZec** pairs the official **`@rhea-finance/zcash-wallet-adapter@0.2.9`** (`NoirZcashWalletAdapter` + `createNoirZcashExecutor` + `createNoirSwapClient`) with live **`1click.chaindefuser.com`** ZEC -> BSC cross-chain intents:
- **Shielded-Only Input Enforcement (`fundingSource: "shielded"`):** Spends directly from Zcash Orchard/Sapling shielded balances into one-time solver deposit addresses (`isTransparentZcashAddress` verified), never linking sender transparent UTXOs.
- **Atomic Cold-Wallet BNB Gas-Seed:** Automatically carves out a standardized `0.05 ZEC -> Native BSC BNB` gas-seed leg alongside `ZEC -> BSC USDT / USDC` legs so fresh `0 BNB` wallets become immediately usable with zero secondary funding link.
- **Anti-Correlation Split-Ticket & Jitter Scheduler:** Decomposes arbitrary ZEC spends into standardized denomination buckets (`0.05 / 0.1 / 0.25 / 0.5 / 1.0 ZEC`) with exact zatoshi conservation, staggered delay windows, multi-recipient address isolation, and a live `0–100` Privacy Audit score.
- **Built-In NoirWallet Protocol Simulator:** Implements the exact `NoirZcashProvider` RPC interface so anyone can verify the real `@rhea-finance/zcash-wallet-adapter` flow in 1 click even without the Chrome extension installed, while NoirWallet extension users connect directly via `window.noirwallet.zcash`.

## Quickstart & Verification
```bash
npm ci
npm test        # Runs unit + NoirZcashWalletAdapter + live 1Click ZEC->BSC quote integration tests
npm run build   # TypeScript strict check + Vite production bundle
```
