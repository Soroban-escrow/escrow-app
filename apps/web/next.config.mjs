import { headerRules } from './security-headers.mjs';
import { networkWarnings, resolveNetwork } from './network-config.mjs';

const api = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';
// Startup check: throws (and stops `next dev`, `next build` and `next start`) when the network settings disagree.
const network = resolveNetwork(process.env);
for (const warning of networkWarnings(network)) console.warn(`[network] ${warning}`);
/** @type {import('next').NextConfig} */
export default {
  transpilePackages: ['@skillescrow/shared'],
  // Source maps are not served publicly. Upload them to the error tracker from CI instead.
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return headerRules(process.env);
  },
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${api}/:path*` },
      { source: '/health', destination: `${api}/health` },
      // Account lookups for the payout readiness check go through this origin, not straight to Horizon.
      { source: '/horizon/accounts/:account', destination: `${network.horizonUrl}/accounts/:account` },
    ];
  },
};
