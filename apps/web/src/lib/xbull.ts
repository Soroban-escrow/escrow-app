'use client';
import { WalletUxError } from './wallet-error';

type XBullApi = {
  connect: (opts?: { canRequestPublicKey?: boolean; canRequestSign?: boolean }) => Promise<string>;
  signTransaction: (xdr: string, opts?: { publicKey?: string; network?: string; networkPassphrase?: string }) => Promise<string>;
  signMessage?: (message: string, opts?: { publicKey?: string; networkPassphrase?: string }) => Promise<string>;
};

declare global {
  interface Window {
    xBullSDK?: XBullApi;
  }
}

function getXbull(): XBullApi {
  if (typeof window === 'undefined' || !window.xBullSDK) {
    throw new WalletUxError('xBull is not installed. Get it at https://xbull.app');
  }
  return window.xBullSDK;
}

export async function connect(expectedPassphrase: string): Promise<string> {
  const xbull = getXbull();
  try {
    const address = await xbull.connect({ canRequestPublicKey: true, canRequestSign: true });
    if (!address) throw new WalletUxError('xBull access was declined.');
    // xBull does not expose network details through this bridge; the signed transaction
    // carries the network passphrase so a mismatch is rejected by the wallet/network.
    void expectedPassphrase;
    return address;
  } catch (e) {
    if (e instanceof WalletUxError) throw e;
    throw new WalletUxError('xBull access was declined.');
  }
}

export async function signLinkMessage(message: string, address: string, passphrase: string): Promise<string> {
  const xbull = getXbull();
  if (typeof xbull.signMessage !== 'function') {
    throw new WalletUxError('xBull does not support message signing in this version.');
  }
  try {
    const signed = await xbull.signMessage(message, { publicKey: address, networkPassphrase: passphrase });
    if (!signed) throw new WalletUxError('Signing was declined.');
    if (typeof signed === 'string') return signed;
    return Buffer.from(signed as Uint8Array).toString('base64');
  } catch (e) {
    if (e instanceof WalletUxError) throw e;
    throw new WalletUxError('Signing was declined.');
  }
}

export async function signTx(xdr: string, address: string, passphrase: string): Promise<string> {
  const xbull = getXbull();
  try {
    const signed = await xbull.signTransaction(xdr, { publicKey: address, networkPassphrase: passphrase, network: passphrase });
    if (!signed) throw new WalletUxError('Signing was declined.');
    return signed;
  } catch (e) {
    if (e instanceof WalletUxError) throw e;
    throw new WalletUxError('Signing was declined.');
  }
}
