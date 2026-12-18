import { errorText } from './errors';
import { WalletUxError } from './wallet-error';

/**
 * The build, sign and submit flow shared by the Fund, Account and Admin pages:
 * connect the wallet, ask the API to build the transaction, sign it in the wallet, relay it through
 * `/api/tx/submit`. This module has no React and no wallet import so it can be tested with a fake wallet;
 * `useSignedTransaction` wires it to the real wallet and component state.
 */

export type SignedTxStatus = 'idle' | 'connecting' | 'building' | 'signing' | 'submitting' | 'submitted' | 'error';

export interface SignedTxWallet {
  connect(passphrase: string): Promise<string>;
  signTx(xdr: string, address: string, passphrase: string): Promise<string>;
}

export interface SignedTxDeps {
  wallet: SignedTxWallet;
  passphrase: string;
  fetch: typeof fetch;
}

export interface SignedTxRequest {
  csrfToken: string;
  /** Same-origin route that returns `{ xdr }`, e.g. `/api/bounties/1/release/build`. */
  buildUrl: string;
  /** JSON body for the build route, given the connected address. Defaults to `{}`. */
  buildBody?: (address: string) => unknown;
  /** Extra fields sent to `/api/tx/submit` next to `xdr` and `address`. */
  submitBody?: Record<string, unknown>;
  /** Runs after connecting and before building; throw a WalletUxError to stop, e.g. on the wrong wallet. */
  verifyAddress?: (address: string) => void;
}

export const SUBMIT_URL = '/api/tx/submit';
export const BUILD_FAILED = 'Could not prepare the transaction.';
export const SUBMIT_FAILED = 'The network rejected the transaction.';
export const GENERIC_FAILURE = 'Something went wrong. Please try again.';

interface ApiErrorBody {
  xdr?: unknown;
  hash?: unknown;
  error?: { code?: string; message?: string };
}

/** A proxy error page is HTML, not JSON: treat an unreadable body as empty so the fallback text is used. */
async function readJson(r: Response): Promise<ApiErrorBody> {
  try {
    const body: unknown = await r.json();
    return body && typeof body === 'object' ? (body as ApiErrorBody) : {};
  } catch {
    return {};
  }
}

/** Runs the whole flow and returns the submitted transaction hash. Throws a WalletUxError with user-facing text. */
export async function runSignedTransaction(
  request: SignedTxRequest,
  deps: SignedTxDeps,
  onStatus: (status: SignedTxStatus) => void = () => {},
): Promise<{ hash: string | null; address: string }> {
  onStatus('connecting');
  const address = await deps.wallet.connect(deps.passphrase);
  request.verifyAddress?.(address);

  const headers = { 'content-type': 'application/json', 'x-csrf-token': request.csrfToken };
  onStatus('building');
  const built = await deps.fetch(request.buildUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(request.buildBody ? request.buildBody(address) : {}),
  });
  const bj = await readJson(built);
  if (!built.ok || typeof bj.xdr !== 'string') {
    throw new WalletUxError(errorText(bj.error?.code, bj.error?.message ?? BUILD_FAILED));
  }

  onStatus('signing');
  const signed = await deps.wallet.signTx(bj.xdr, address, deps.passphrase);

  onStatus('submitting');
  const submitted = await deps.fetch(SUBMIT_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...request.submitBody, xdr: signed, address }),
  });
  const sj = await readJson(submitted);
  if (!submitted.ok) throw new WalletUxError(errorText(sj.error?.code, SUBMIT_FAILED));

  onStatus('submitted');
  return { hash: typeof sj.hash === 'string' ? sj.hash : null, address };
}

/** User-facing text for any failure of the flow: wallet and API errors keep their text, anything else is generic. */
export function signedTxErrorText(e: unknown, generic: string = GENERIC_FAILURE): string {
  return e instanceof WalletUxError ? e.message : generic;
}
