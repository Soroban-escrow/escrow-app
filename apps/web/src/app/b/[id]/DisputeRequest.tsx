'use client';
import { useEffect, useState } from 'react';

interface ExistingDispute {
  id: string;
  status: string;
  createdAt: string;
}

export default function DisputeRequest({ bountyId }: { bountyId: string }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<'loading' | 'idle' | 'sending' | 'done' | 'already' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const [dispute, setDispute] = useState<ExistingDispute | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/bounties/${encodeURIComponent(bountyId)}/dispute`)
      .then((r) => (r.ok ? (r.json() as Promise<{ dispute: ExistingDispute | null }>) : null))
      .then((data) => {
        if (!live) return;
        if (data?.dispute) { setDispute(data.dispute); setState('already'); } else { setState('idle'); }
      }, () => { if (live) setState('idle'); });
    return () => { live = false; };
  }, [bountyId]);

  if (state === 'loading') return null;

  if (dispute) {
    const created = new Date(dispute.createdAt).toLocaleString();
    return (
      <section className="panel">
        <h2>Dispute requested</h2>
        <p className="muted small">Your dispute request was submitted on {created} and is pending review.</p>
      </section>
    );
  }

  async function submit() {
    setState('sending'); setMessage('');
    const r = await fetch(`/api/bounties/${encodeURIComponent(bountyId)}/dispute`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) });
    const data = await r.json().catch(() => ({}));
    if (r.status === 409) {
      setState('already');
      setMessage('A dispute request is already under review for this bounty.');
      return;
    }
    if (!r.ok) { setState('error'); setMessage(data.error?.message ?? 'Could not request a dispute.'); return; }
    setState('done');
    setDispute({ id: data.id, status: data.status, createdAt: new Date().toISOString() });
    setMessage('Dispute request sent to the review queue.');
  }

  const trimmed = reason.trim().length;
  const counterId = `dispute-counter-${bountyId}`;
  const errorId = `dispute-error-${bountyId}`;
  const describedBy = [counterId, state === 'error' ? errorId : ''].filter(Boolean).join(' ');

  return (
    <section className="panel">
      <h2>Request a dispute</h2>
      <p className="muted small">Maintainers and contributors with a linked pull request can ask for human review.</p>
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={2000}
        placeholder="Explain what needs review"
        aria-label="Dispute reason"
        aria-describedby={describedBy || undefined}
        disabled={state === 'sending' || state === 'done'}
      />
      <span id={counterId} className="muted small" aria-live="polite">{reason.length} / 2000</span>
      {' '}
      <button onClick={submit} disabled={trimmed < 3 || state === 'sending' || state === 'done'}>
        {state === 'sending' ? 'Sending\u2026' : 'Request dispute'}
      </button>
      {state === 'error' && message && <p id={errorId} className="error" role="status">{message}</p>}
      {state === 'done' && message && <p className="ok" role="status">{message}</p>}
    </section>
  );
}
