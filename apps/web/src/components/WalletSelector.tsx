'use client';
import { useEffect, useState } from 'react';
import { availableWallets, selectWallet } from '../lib/wallet';

const STORAGE_KEY = 'skillescrow.wallet';

export function WalletSelector() {
  const wallets = availableWallets();
  const [selected, setSelected] = useState(wallets[0]?.id ?? 'freighter');

  useEffect(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored && wallets.some((w) => w.id === stored)) setSelected(stored);
  }, [wallets]);

  if (wallets.length <= 1) return null;

  return (
    <label className="wallet-selector">
      <span className="muted small">Wallet</span>{' '}
      <select
        aria-label="Wallet"
        value={selected}
        onChange={(e) => {
          selectWallet(e.target.value);
          setSelected(e.target.value);
        }}
      >
        {wallets.map((w) => (
          <option key={w.id} value={w.id}>{w.name}</option>
        ))}
      </select>
    </label>
  );
}
