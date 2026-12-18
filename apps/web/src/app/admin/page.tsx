'use client';
import { useCallback, useEffect, useState } from 'react';
import { errorText } from '@/lib/errors';
import { useSignedTransaction } from '@/lib/useSignedTransaction';
import { WalletUxError } from '@/lib/wallet-error';
import { money, formatAddress, overdueLabel, type TokenInfo } from '@/lib/api';
import { ConfirmDialog } from '@/app/me/confirm-dialog';
import { portion } from '@skillescrow/shared/src/fees';
interface Dispute { id: string; status: string; reason: string; createdAt: string; overdue: boolean; resolutionNote: string | null; bounty: { id: string; issueTitle: string; amount: string; token: string; maintainer: string; repo: { fullName: string }; prs: { number: number; authorLogin: string; reviews: { verdict: string; score: number }[] }[] } }
interface Payout { id: string; bountyId: string; prNumber: number; lastError: string | null; txHash: string | null }
interface Status { indexerLedger: number | null; failedPayouts: number; waitingPayouts: number; openDisputes: number; disputeReviewHours?: number }
type PendingConfirm = { kind: 'resolve'; dispute: Dispute } | { kind: 'reject'; dispute: Dispute };

/** Validates a Stellar account address (G… 56 chars, base32 alphabet). */
function isValidStellarAddress(value: string): boolean {
  return /^G[A-Z2-7]{55}$/.test(value);
}

export default function Admin() {
  const [me, setMe] = useState<{ isAdmin: boolean; csrfToken: string } | null | undefined>(undefined);
  const [disputes, setDisputes] = useState<Dispute[]>([]);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [form, setForm] = useState<Record<string, { winner: string; bps: string; note: string }>>({});
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const tx = useSignedTransaction({ genericError: 'Something went wrong.' });
  const load = useCallback(async () => {
    setLoadError(false);
    const j = async (u: string) => {
      try {
        const r = await fetch(`/api${u}`);
        if (!r.ok) return { error: true, value: null };
        return { error: false, value: await r.json() };
      } catch {
        return { error: true, value: null };
      }
    };
    const [d, p, s, config] = await Promise.all([j('/admin/disputes'), j('/admin/payouts?status=FAILED'), j('/admin/status'), j('/config')]);
    setLoadError(d.error || p.error || s.error || config.error);
    if (!d.error) setDisputes(Array.isArray(d.value) ? d.value as Dispute[] : []);
    if (!p.error) setPayouts(Array.isArray(p.value) ? p.value as Payout[] : []);
    if (!s.error) setStatus(s.value as Status);
    if (!config.error) setTokens((config.value as { tokens?: TokenInfo[] } | null)?.tokens ?? []);
  }, []);
  useEffect(() => { fetch('/api/auth/me').then((r) => (r.ok ? r.json() : null)).then((m) => { setMe(m); if (m?.isAdmin) void load(); }, () => setMe(null)); }, [load]);
  const hdr = () => ({ 'content-type': 'application/json', 'x-csrf-token': me!.csrfToken });
  async function call(url: string, body: object) {
    const r = await fetch(`/api${url}`, { method: 'POST', headers: hdr(), body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new WalletUxError(errorText(j.error?.code, j.error?.message ?? 'Request failed.'));
    return j;
  }
  /** The arbiter key stays in the wallet, never on the server: the API builds, the wallet signs, the API relays. */
  async function signed(buildPath: string, buildBody: (arbiter: string) => object) {
    const r = await tx.run({ csrfToken: me!.csrfToken, buildUrl: `/api${buildPath}`, buildBody });
    if (!r.ok) throw new WalletUxError(r.error);
  }
  async function run(fn: () => Promise<string>) {
    setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); await load(); }
    catch (e) { setMsg({ ok: false, text: e instanceof WalletUxError ? e.message : 'Something went wrong.' }); }
  }
  const openOnChain = (d: Dispute) => run(async () => {
    await signed(`/admin/disputes/${d.id}/open-onchain`, (arbiter) => ({ arbiterAddress: arbiter }));
    return 'Dispute opened on chain. Release and refund are frozen for this bounty.';
  });
  const doResolve = (d: Dispute) => run(async () => {
    const f = form[d.id] ?? { winner: '', bps: '', note: '' };
    const bps = Number(f.bps);
    if (!Number.isInteger(bps) || bps < 0 || bps > 10000) throw new WalletUxError('Winner share must be 0 to 10000 basis points.');
    if (bps > 0 && !isValidStellarAddress(f.winner)) throw new WalletUxError('Enter a valid Stellar winner address (G… 56 characters).');
    await signed(`/admin/disputes/${d.id}/resolve/build`, (arbiter) => ({ arbiterAddress: arbiter, winnerBps: bps, ...(bps > 0 ? { winner: f.winner } : {}), note: f.note }));
    return 'Resolution submitted. The bounty updates once it confirms.';
  });
  const doReject = (d: Dispute) => run(async () => {
    const note = (form[d.id]?.note ?? '').trim();
    if (!note) throw new WalletUxError('Add a note explaining the rejection.');
    await call(`/admin/disputes/${d.id}/reject`, { note });
    return 'Dispute rejected.';
  });
  async function confirmAction() {
    if (!pending) return;
    setConfirmBusy(true);
    if (pending.kind === 'resolve') await doResolve(pending.dispute);
    else await doReject(pending.dispute);
    setConfirmBusy(false);
    setPending(null);
  }
  const retry = (p: Payout) => run(async () => { await call(`/admin/payouts/${p.id}/retry`, {}); return 'Payout re-queued.'; });
  const set = (id: string, k: 'winner' | 'bps' | 'note', v: string) => setForm((s) => ({ ...s, [id]: { winner: '', bps: '', note: '', ...s[id], [k]: v } }));

  /** Builds a human-readable split preview for the resolve form. */
  function resolvePreview(d: Dispute, bps: number): string | null {
    if (!Number.isInteger(bps) || bps < 0 || bps > 10000) return null;
    try {
      const amount = BigInt(d.bounty.amount);
      const winnerShare = portion(amount, bps);
      const maintainerShare = amount - winnerShare;
      return `Winner ${money(winnerShare.toString(), d.bounty.token, tokens)} · maintainer ${money(maintainerShare.toString(), d.bounty.token, tokens)} (gross, before fee)`;
    } catch { return null; }
  }

  if (me === undefined) return <p className="muted">Loading…</p>;
  if (!me?.isAdmin) return <><h1>Admin</h1><p className="error" role="alert">Admins only.</p></>;

  const pendingResolveAmount = pending?.kind === 'resolve' ? (() => {
    const f = form[pending.dispute.id] ?? { winner: '', bps: '', note: '' };
    const bps = Number(f.bps);
    return resolvePreview(pending.dispute, bps) ?? money(pending.dispute.bounty.amount, pending.dispute.bounty.token, tokens);
  })() : '';

  return (
    <>
      <h1>Admin</h1>
      {loadError && <div className="panel warn-panel"><p className="error" role="alert">Some admin data could not be loaded. The lists below may be incomplete.</p><button type="button" className="ghost" onClick={() => void load()}>Retry</button></div>}
      {status && <p className="muted">Indexer ledger {status.indexerLedger ?? 'n/a'} · {status.openDisputes} open disputes · {status.failedPayouts} failed payouts · {status.waitingPayouts} waiting</p>}
      {msg && <p role="status" className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      {pending && (
        <ConfirmDialog
          action={pending.kind === 'resolve' ? 'resolve' : 'reject'}
          amount={pending.kind === 'resolve' ? pendingResolveAmount : money(pending.dispute.bounty.amount, pending.dispute.bounty.token, tokens)}
          recipient={pending.kind === 'resolve' ? (form[pending.dispute.id]?.winner || null) : null}
          busy={confirmBusy}
          onConfirm={() => void confirmAction()}
          onCancel={() => { if (!confirmBusy) setPending(null); }}
        />
      )}
      <h2>Disputes (oldest first)</h2>
      {disputes.length === 0 ? <p className="muted">No open disputes.</p> : disputes.map((d) => {
        const f = form[d.id] ?? { winner: '', bps: '', note: '' };
        const bps = Number(f.bps);
        const bpsValid = Number.isInteger(bps) && bps >= 0 && bps <= 10000;
        const addressValid = bps === 0 || isValidStellarAddress(f.winner);
        const preview = bpsValid ? resolvePreview(d, bps) : null;
        return (
          <div key={d.id} className="card" style={d.overdue ? { borderColor: 'var(--warn)' } : undefined}>
            <div className="row"><strong>{d.bounty.repo.fullName} · {d.bounty.issueTitle || `Bounty ${d.bounty.id}`}</strong><span className="badge">{d.status}{d.overdue ? ` · ${overdueLabel(status?.disputeReviewHours)}` : ''}</span></div>
            <p className="muted">{money(d.bounty.amount, d.bounty.token, tokens)} · maintainer <code data-address={d.bounty.maintainer} title={d.bounty.maintainer}>{formatAddress(d.bounty.maintainer).display}</code></p>
            <p>Reason: {d.reason}</p>
            <p className="muted">PRs: {d.bounty.prs.map((p) => `#${p.number} ${p.authorLogin}${p.reviews[0] ? ` (AI: ${p.reviews[0].verdict} ${p.reviews[0].score})` : ''}`).join(', ') || 'none'}</p>
            {d.status === 'requested' && <p><button onClick={() => openOnChain(d)}>Open on chain</button></p>}
            {d.status === 'opened_onchain' && (
              <>
                <p className="row">
                  <input
                    placeholder="Winner G… address"
                    value={f.winner}
                    onChange={(e) => set(d.id, 'winner', e.target.value)}
                    aria-label="Winner address"
                    disabled={bps === 0}
                  />
                  <input placeholder="Winner bps (0–10000)" inputMode="numeric" value={f.bps} onChange={(e) => set(d.id, 'bps', e.target.value)} aria-label="Winner basis points" />
                  <button onClick={() => setPending({ kind: 'resolve', dispute: d })} disabled={!bpsValid || !addressValid}>Resolve</button>
                </p>
                {preview && <p className="muted small">{preview}</p>}
                {f.winner && !addressValid && <p className="error small">Enter a valid Stellar address (G… 56 characters).</p>}
              </>
            )}
            <p className="row"><input placeholder="Note" value={f.note} onChange={(e) => set(d.id, 'note', e.target.value)} aria-label="Note" />{d.status === 'requested' && <button onClick={() => setPending({ kind: 'reject', dispute: d })}>Reject</button>}</p>
          </div>
        );
      })}
      <h2>Failed payouts</h2>
      {payouts.length === 0 ? <p className="muted">None.</p> : payouts.map((p) => (
        <div key={p.id} className="card"><div className="row"><span>Bounty {p.bountyId} · PR #{p.prNumber}</span>{!p.txHash ? <button onClick={() => retry(p)}>Retry</button> : <span className="muted">tx submitted: verify on chain</span>}</div><div className="muted">{p.lastError}</div></div>
      ))}
    </>
  );
}
