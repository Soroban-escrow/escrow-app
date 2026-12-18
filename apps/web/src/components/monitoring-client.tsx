'use client';

import { useEffect } from 'react';
import { useReportWebVitals } from 'next/web-vitals';
import { reporter } from '@/lib/monitoring';
import { parseSampleRate, shouldSample } from '@/lib/monitoring/vitals';

const SAMPLE_RATE = parseSampleRate(process.env.NEXT_PUBLIC_VITALS_SAMPLE_RATE);

/** Reports unhandled promise rejections and a sample of Core Web Vitals. Renders nothing. */
export function MonitoringClient() {
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      reporter.captureException(event.reason, { tags: { boundary: 'unhandledrejection' } });
    };
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, []);

  useReportWebVitals((metric) => {
    if (!shouldSample(SAMPLE_RATE)) return;
    reporter.captureMessage('web_vital', {
      tags: { metric: metric.name, rating: metric.rating },
      extra: { value: metric.value },
    });
  });

  return null;
}
