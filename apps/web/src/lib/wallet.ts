'use client';
import * as freighter from './freighter';
import { reporter } from './monitoring';
import { withWalletStep } from './monitoring/steps';
import * as xbull from './xbull';

export type WalletAdapter = {
  id: string;
  name: string;
  connect(passphrase: string): Promise<string>;
  signMessage(message: string, address: string, passphrase: string): Promise<string>;
  signTransaction(xdr: string, address: string, passphrase: string): Promise<string>;
};

/**
 * Wallet operations are routed through this registry instead of being coupled
 * to Freighter. Other Stellar wallets can register an adapter at startup
 * without changing funding, linking, release, or refund flows.
 */
const adapters: WalletAdapter[] = [
  {
    id: 'freighter', name: 'Freighter', connect: freighter.connect,
    signMessage: freighter.signLinkMessage, signTransaction: freighter.signTx,
  },
  {
    id: 'xbull', name: 'xBull', connect: xbull.connect,
    signMessage: xbull.signLinkMessage, signTransaction: xbull.signTx,
  },
];

export function registerWalletAdapter(adapter: WalletAdapter) {
  if (!adapters.some((item) => item.id === adapter.id)) adapters.push(adapter);
}

export function availableWallets(): readonly WalletAdapter[] { return adapters; }

function active(): WalletAdapter {
  const id = typeof window === 'undefined' ? 'freighter' : window.localStorage.getItem('skillescrow.wallet') ?? 'freighter';
  return adapters.find((adapter) => adapter.id === id) ?? adapters[0]!;
}

export function selectWallet(id: string) { window.localStorage.setItem('skillescrow.wallet', id); }
// Each wallet step reports its own unexpected failures, tagged with the step. Errors are rethrown unchanged.
export const connect = (passphrase: string) =>
  withWalletStep('connect', () => active().connect(passphrase), reporter);
export const signLinkMessage = (message: string, address: string, passphrase: string) =>
  withWalletStep('sign', () => active().signMessage(message, address, passphrase), reporter);
export const signTx = (xdr: string, address: string, passphrase: string) =>
  withWalletStep('sign', () => active().signTransaction(xdr, address, passphrase), reporter);
export { WalletUxError } from './freighter';
