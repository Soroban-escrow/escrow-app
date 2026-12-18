'use client';
import { useEffect, useRef } from 'react';

/** Focuses the results heading on mount so screen readers announce it after a filter navigation. */
export function ResultsHeading({ count }: { count: number }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div className="section-head">
      <h2 ref={ref} tabIndex={-1} style={{ outline: 'none' }}>Bounties</h2>
      <span role="status" className="mono muted small">{count} {count === 1 ? 'result' : 'results'}</span>
    </div>
  );
}
