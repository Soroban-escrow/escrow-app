import { explorerTx } from '../../lib/api';
import { CopyButton } from '../../components/CopyButton';

export function AdminActionResult({ ok, text, hash }: { ok: boolean; text: string; hash?: string | null }) {
  return (
    <p role="status" className={ok ? 'ok' : 'error'}>
      {text}
      {hash && <> <a href={explorerTx(hash)} rel="noreferrer noopener">View transaction ↗</a> <code className="mono" title={hash}>{hash.slice(0, 8)}…{hash.slice(-8)}</code><CopyButton value={hash} label="transaction hash" /></>}
    </p>
  );
}
