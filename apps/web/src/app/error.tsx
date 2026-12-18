'use client';

import { useEffect } from 'react';
import { reporter } from '@/lib/monitoring';

/** Route-level error boundary. Reports the error and offers a retry. */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reporter.captureException(error, { tags: { boundary: 'route' }, extra: { digest: error.digest } });
  }, [error]);

  return (
    <div role="alert" className="muted">
      <h1>Something went wrong</h1>
      <p>The error has been reported. You can try again.</p>
      <button type="button" onClick={reset}>Try again</button>
    </div>
  );
}
