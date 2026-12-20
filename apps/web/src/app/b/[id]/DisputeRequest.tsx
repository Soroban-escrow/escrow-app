'use client';
import { useEffect, useState } from 'react';

export default function DisputeRequest({ bountyId }: { bountyId: string }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<'loading' | 'idle' | 'sending' | 'done' | 'already' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const [csrf, setCsrf] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    fetch('/api/auth/me').then((r) => (r.ok ? r.json() : null)).then((m) => setCsrf(m?.csrfToken ?? null), () => setCsrf(null));
  }, []);
  async function submit() {
    if (!csrf) { setState('error'); setMessage('Sign in first.'); return; }
    setState('sending'); setMessage('');
    const r = await fetch(`/api/bounties/${encodeURIComponent(bountyId)}/dispute`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ reason }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      setState('error');
      if (r.status === 401) { setCsrf(null); setMessage('Sign in first.'); return; }
      setMessage(data.error?.message ?? 'Could not request a dispute.');
      return;
    }
    setState('done'); setMessage('Dispute request sent to the review queue.');
  }
  return <section className="panel"><h2>Request a dispute</h2><p className="muted small">Maintainers and contributors with a linked pull request can ask for human review.</p><textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} placeholder="Explain what needs review" aria-label="Dispute reason" disabled={state === 'sending' || state === 'done'} /> <button onClick={submit} disabled={!csrf || reason.trim().length < 3 || state === 'sending' || state === 'done'}>{state === 'sending' ? 'Sending…' : 'Request dispute'}</button>{csrf === null && <p className="muted"><a href={`/api/auth/login?next=${encodeURIComponent(`/b/${bountyId}`)}`}>Sign in with GitHub</a> to request a dispute.</p>}{message && <p className={state === 'error' ? 'error' : 'ok'} role="status">{message}</p>}</section>;
}
