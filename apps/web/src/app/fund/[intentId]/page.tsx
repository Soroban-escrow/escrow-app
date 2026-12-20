'use client';
import { use, useCallback, useEffect, useState } from 'react';
import { errorText } from '@/lib/errors';
import { explorerTx, money, type TokenInfo } from '@/lib/api';
import { useSignedTransaction } from '@/lib/useSignedTransaction';

interface Intent { state: 'open' | 'expired' | 'used'; repo: string | null; issueNumber: number; token: string; amount: string; durationDays: number; bountyId: string | null }
interface Config { feeBps: number | null; tokens: TokenInfo[] }

export default function Fund({ params }: { params: Promise<{ intentId: string }> }) {
  const { intentId } = use(params);
  const [intent, setIntent] = useState<Intent | null | undefined>(undefined);
  const [loadError, setLoadError] = useState(false);
  const [csrf, setCsrf] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const tx = useSignedTransaction({ genericError: 'Something went wrong. Nothing was charged; you can try again.' });
  const step = tx.status === 'submitted' ? 'waiting' : tx.status === 'signing' || tx.status === 'submitting' ? 'signing' : 'idle';
  const err = tx.error;
  const txHash = tx.hash;
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [feeBps, setFeeBps] = useState<number | null>(null);
  const [confirmationTimedOut, setConfirmationTimedOut] = useState(false);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const r = await fetch(`/api/intents/${encodeURIComponent(intentId)}`);
      if (r.status === 404) {
        setIntent(null);
        return;
      }
      if (!r.ok) throw new Error('intent request failed');
      setIntent((await r.json()) as Intent);
    } catch {
      setIntent(undefined);
      setLoadError(true);
    }
  }, [intentId]);

  useEffect(() => {
    void load();
    fetch('/api/auth/me').then((r) => (r.ok ? r.json() : null)).then((m) => setCsrf(m?.csrfToken ?? null), () => setCsrf(null));
    fetch('/api/config').then((r) => (r.ok ? (r.json() as Promise<Config>) : null)).then((c) => { setTokens(c?.tokens ?? []); setFeeBps(c?.feeBps ?? null); }, () => { setTokens([]); setFeeBps(null); });
  }, [load]);

  // after submitting, wait for the indexer to mark the intent used, then go to the bounty
  useEffect(() => {
    if (step !== 'waiting') return;
    const startedAt = Date.now();
    const timeoutMs = 5 * 60 * 1000;
    const t = setInterval(async () => {
      if (Date.now() - startedAt >= timeoutMs) {
        clearInterval(t);
        setConfirmationTimedOut(true);
        return;
      }
      const r = await fetch(`/api/intents/${encodeURIComponent(intentId)}`);
      const i = r.ok ? ((await r.json()) as Intent) : null;
      if (i?.state === 'used' && i.bountyId) window.location.assign(`/b/${i.bountyId}`);
    }, 3000);
    return () => clearInterval(t);
  }, [step, intentId]);

  async function fund() {
    if (!csrf) return;
    await tx.run({
      csrfToken: csrf,
      buildUrl: `/api/intents/${encodeURIComponent(intentId)}/build`,
      buildBody: (address) => ({ address, relayerAllowed: auto }),
      submitBody: { intentId },
    });
  }

  if (intent === undefined) return loadError ? <><h1>Fund bounty</h1><div className="panel warn-panel"><p className="error" role="alert">We could not load this funding link. Please try again.</p><button type="button" className="ghost" onClick={() => void load()}>Retry</button></div></> : <p className="muted">Loading…</p>;
  if (intent === null) return <><h1>Funding link not found</h1><p className="muted">Check the link, or comment <code>/bounty</code> on the issue again.</p></>;
  const amount = money(intent.amount, intent.token, tokens);
  return (
    <>
      <p className="eyebrow" style={{ marginTop: '2.5rem' }}>{intent.repo ?? 'repository'} #{intent.issueNumber}</p>
      <h1>Fund bounty</h1>
      <section className="panel">
      <p className="big locked" style={{ display: 'inline-block', margin: 0 }} title={tokens.some((t) => t.address === intent.token) ? undefined : `Unknown token ${intent.token}`}>{amount}</p>
      {feeBps !== null && <p className="muted">Platform fee: {(feeBps / 100).toFixed(2)}% · deducted from the contributor payout.</p>}
      <p className="muted">Held in escrow for {intent.durationDays} days, then refundable if nothing is merged.</p>
      {intent.state === 'expired' && <p className="error" role="alert">{errorText('intent_expired', 'Expired.')}</p>}
      {intent.state === 'used' && <p className="ok">{errorText('intent_used', 'Funded.')} {intent.bountyId && <a href={`/b/${intent.bountyId}`}>View the bounty</a>}</p>}
      {intent.state === 'open' && (
        <>
          {!csrf && <p className="muted"><a href={`/api/auth/login?next=${encodeURIComponent(`/fund/${intentId}`)}`}>Sign in with GitHub</a> as the person who requested this bounty to continue.</p>}
          <WalletSelector />
          <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Pay automatically when I merge a PR (recommended)</label>
          <p className="muted">{auto ? 'A relayer may release this bounty when you merge, capped by the escrow limits.' : 'You will sign the release yourself after merging.'}</p>
          {!tokens.some((t) => t.address === intent.token) && <p className="error" role="alert">This token is not available in the current configuration.</p>}
          <p className="muted small">Before signing, confirm this account has enough balance and a trustline for the selected token. Freighter will show the exact transaction for review.</p>
          <button onClick={fund} disabled={!csrf || tx.busy || step !== 'idle' || !tokens.some((t) => t.address === intent.token)}>{step === 'signing' ? 'Confirm in Freighter…' : step === 'waiting' ? 'Waiting for confirmation…' : 'Connect wallet and fund'}</button>
          {txHash && <p className="muted" role="status">{confirmationTimedOut ? 'Confirmation is taking longer than expected. Check the transaction status before retrying.' : 'Transaction submitted. Tracking confirmation…'} <a href={explorerTx(txHash)} rel="noreferrer noopener">View transaction ↗</a></p>}
          {err && <p className="error" role="alert">{err}</p>}
          <p className="muted small">You need a USDC trustline on your account for USDC bounties. We never ask for your secret key.</p>
        </>
      )}
      </section>
    </>
  );
}
