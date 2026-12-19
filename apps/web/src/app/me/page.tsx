'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { checkWalletBalances, type PayoutToken } from '@skillescrow/shared/src/readiness';
import { errorText } from '@/lib/errors';
import { refundWindow, explorerTx, formatAddress, money, type TokenInfo } from '@/lib/api';
import { connect, signLinkMessage, signTx, WalletUxError } from '@/lib/wallet';

interface Funded { id: string; issueTitle: string; amount: string; token: string; status: string; deadline: string }
interface Me { login: string; wallet: string | null; csrfToken: string }
interface SessionRow { id: string; createdAt: string; expiresAt: string; ipPrefix: string; userAgent: string; current?: boolean }

export default function Account() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [funded, setFunded] = useState<Funded[]>([]);
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [submitted, setSubmitted] = useState<string | null>(null);
  // #268: fetch grace period from config instead of hard-coding
  const [graceMs, setGraceMs] = useState<number>(72 * 3600e3); // default 72h

  useEffect(() => {
    fetch('/api/auth/me').then((r) => (r.ok ? r.json() : null)).then(setMe, () => setMe(null));
    fetch('/api/me/funded').then((r) => (r.ok ? r.json() : [])).then(setFunded, () => setFunded([]));
    fetch('/api/config').then((r) => (r.ok ? r.json() : null)).then((c) => {
      setTokens(c?.tokens ?? []);
      if (c?.graceSecs) setGraceMs(Number(c.graceSecs) * 1000);
    }, () => setTokens([]));
  }, []);

  const closeConfirm = useCallback(() => setConfirm(null), []);

  /** Maintainer actions: the API builds the transaction, the wallet signs it, the API relays it. */
  async function act(id: string, kind: 'release' | 'refund') {
    if (!me?.wallet) return;
    const wallet = me.wallet;
    setMsg(null);
    const r = await tx.run({
      csrfToken: me.csrfToken,
      buildUrl: `/api/bounties/${id}/${kind}/build`,
      verifyAddress: (address) => {
        if (address !== wallet) throw new WalletUxError(errorText('not_maintainer', 'Wrong wallet.'));
      },
    });
    if (!r.ok) {
      setMsg({ ok: false, text: r.error });
      return;
    }
    setSubmitted(r.hash);
    setMsg({ ok: true, text: `${kind === 'release' ? 'Release' : 'Refund'} submitted.` });
  }

  function onConfirm() {
    if (!confirm) return;
    const { id, kind } = confirm;
    setConfirm(null);
    void act(id, kind);
  }

  /** #322: remove a wrongly linked wallet; pending payouts simply wait for a new link. */
  async function unlink() {
    if (!me) return;
    const ok = window.confirm('Unlink this wallet? Payouts waiting for it will stay pending until you link another wallet.');
    if (!ok) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch('/api/wallet', { method: 'DELETE', headers: { 'x-csrf-token': me.csrfToken } });
      if (!r.ok) throw new WalletUxError('Could not unlink the wallet.');
      setMe({ ...me, wallet: null });
      setMsg({ ok: true, text: 'Wallet unlinked.' });
    } catch {
      setMsg({ ok: false, text: 'Could not unlink the wallet. Please try again.' });
    } finally { setBusy(false); }
  }

  /** #320: revoke one other session of this account. */
  async function revokeSession(id: string) {
    if (!me) return;
    const r = await fetch(`/api/auth/sessions/${id}`, { method: 'DELETE', headers: { 'x-csrf-token': me.csrfToken } });
    setMsg({ ok: r.ok, text: r.ok ? 'Session revoked.' : 'Could not revoke that session.' });
    loadSessions();
  }

  async function link() {
    if (!me) return;
    setBusy(true); setMsg(null);
    try {
      const address = await connect(networkPassphrase());
      const h = { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken };
      const c = await fetch('/api/wallet/challenge', { method: 'POST', headers: h, body: JSON.stringify({ address }) });
      const cj = await c.json();
      if (!c.ok) throw new WalletUxError(cj.error?.message ?? 'Could not start linking.');
      const signature = await signLinkMessage(cj.message, address, networkPassphrase());
      const v = await fetch('/api/wallet/verify', { method: 'POST', headers: h, body: JSON.stringify({ challengeId: cj.challengeId, signature }) });
      const vj = await v.json();
      if (!v.ok) throw new WalletUxError(vj.error?.message ?? 'Verification failed.');
      setMe({ ...me, wallet: vj.address }); setMsg({ ok: true, text: 'Wallet linked.' });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof WalletUxError ? e.message : 'Something went wrong. Please try again.' });
    } finally { setBusy(false); }
  }

  if (me === undefined) return <p className="muted">Loading…</p>;
  if (me === null) return (
    <>
      <h1>Account</h1>
      <p className="lede">You are not signed in.</p>
      <a className="cta" href="/api/auth/login?next=/me">Sign in with GitHub</a>
    </>
  );

  const confirmed = confirm && funded.kind === 'ok' ? funded.items.find((f) => f.id === confirm.id) : undefined;
  const working = busy || tx.busy;
  return (
    <>
      <p className="eyebrow" style={{ marginTop: '2.5rem' }}>Account</p>
      <h1>{me.login}</h1>
      <h2>Wallet</h2>
      {me.wallet ? (
        <>
          <p>Linked: <code data-address={me.wallet} title={me.wallet}>{formatAddress(me.wallet).display}</code><CopyButton value={me.wallet} label="wallet address" /></p>
          {checkingReadiness && <p className="muted" role="status" aria-live="polite">Checking payout readiness…</p>}
          {readiness && (
            <div className={`panel ${readiness.ready ? 'ok-panel' : 'warn-panel'}`} style={{ marginBottom: '1rem' }}>
              <p style={{ margin: 0 }}>
                <strong>Payout Readiness</strong>
              </p>
              {readiness.tokens.map((t) => (
                <p key={t.token} style={{ margin: '0.25rem 0 0' }}>
                  {t.token}:{' '}
                  {t.ready ? (
                    <span className="badge">Ready for {t.token} payouts</span>
                  ) : (
                    <span className="badge" style={{ color: 'var(--red, #e53e3e)' }}>Setup needed</span>
                  )}
                </p>
              ))}
              {readiness.warnings.length > 0 && (
                <ul style={{ margin: '0.5rem 0 0 1rem', padding: 0 }}>
                  {readiness.warnings.map((w, idx) => (
                    <li key={idx} className="muted small">{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="muted">No wallet linked. Link one to be paid when your PR is merged.</p>
      )}
      <button onClick={link} disabled={working}>{busy ? 'Waiting for Freighter…' : me.wallet ? 'Change wallet' : 'Link wallet'}</button>
      {me.wallet && <button onClick={unlink} disabled={working}>Unlink wallet</button>}
      {msg && <p role="status" className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      <h2>Sessions</h2>
      {sessions === null ? <p className="muted">Loading sessions…</p> : sessions.length === 0 ? <p className="muted">No other sessions recorded.</p> : (
        <ul style={{ margin: 0, paddingLeft: '1rem' }}>
          {sessions.map((row) => (
            <li key={row.id} className="muted small">
              {new Date(row.createdAt).toLocaleString()} · {row.ipPrefix || 'unknown network'} · {row.userAgent ? row.userAgent.slice(0, 60) : 'unknown client'}
              {row.current ? ' · current session' : (
                <>
                  {' '}
                  <button onClick={() => void revokeSession(row.id)} disabled={working}>Revoke</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <h2>Funded bounties</h2>
      {funded.length === 0 ? <p className="muted">Nothing funded from this wallet yet.</p> : funded.map((f) => (
        <div key={f.id} className="card">
          <div className="row"><a href={`/b/${f.id}`}>{f.issueTitle || `Bounty ${f.id}`}</a><span className="badge">{f.status}</span></div>
          <div className="row muted"><span className="amount">{money(f.amount, f.token, tokens)}</span>
            {f.status === 'OPEN' && <span><button disabled={busy} onClick={() => act(f.id, 'release')}>Release</button> {refundWindow(f.deadline, graceMs).open ? <button className="ghost" disabled={busy} onClick={() => act(f.id, 'refund')}>Refund</button> : <small>{refundWindow(f.deadline, graceMs).label}</small>}</span>}</div>
        </div>
      ))}
      {submitted && <p className="muted" role="status">Tracking confirmation… <a href={explorerTx(submitted)} rel="noreferrer noopener">View transaction ↗</a></p>}
      <p className="muted">We never ask for your secret key; you only sign a message in Freighter.</p>
    </>
  );
}
