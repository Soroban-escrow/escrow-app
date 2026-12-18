import { NextResponse, type NextRequest } from 'next/server';
import { contentSecurityPolicy, cspHeaderFor, cspOptionsFrom } from '../security-headers.mjs';

/**
 * Sets a fresh script nonce and the Content-Security-Policy on every page response.
 *
 * The policy is also placed on the request. Next.js reads the nonce from it and applies the nonce
 * to its own inline scripts. The `x-nonce` header is available to server components.
 */
export function middleware(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const { enforce, reportUri } = cspOptionsFrom(process.env);
  const csp = cspHeaderFor({ nonce, enforce, reportUri });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', contentSecurityPolicy({ nonce, reportUri }));

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set(csp.key, csp.value);
  return response;
}

export const config = {
  // Static assets are content-hashed and never carry per-request state.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
