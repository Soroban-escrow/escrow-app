'use client';

import { useEffect } from 'react';
import { reporter } from '@/lib/monitoring';

/** Root error boundary, used when the root layout itself fails. Must render its own html and body. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reporter.captureException(error, { tags: { boundary: 'global' }, extra: { digest: error.digest } });
  }, [error]);

  return (
    <html lang="en">
      <body>
        <div role="alert">
          <h1>Something went wrong</h1>
          <p>The error has been reported. You can try again.</p>
          <button type="button" onClick={reset}>Try again</button>
        </div>
      </body>
    </html>
  );
}
