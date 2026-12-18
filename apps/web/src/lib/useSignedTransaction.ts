'use client';
import { useCallback, useMemo, useState } from 'react';
import { networkPassphrase } from './network';
import {
  GENERIC_FAILURE,
  runSignedTransaction,
  signedTxErrorText,
  type SignedTxDeps,
  type SignedTxRequest,
  type SignedTxStatus,
} from './signed-transaction';
import { connect, signTx } from './wallet';

export type SignedTxResult = { ok: true; hash: string | null; address: string } | { ok: false; error: string };

export interface SignedTxState {
  status: SignedTxStatus;
  error: string | null;
  hash: string | null;
}

const IDLE: SignedTxState = { status: 'idle', error: null, hash: null };
const IN_FLIGHT: ReadonlySet<SignedTxStatus> = new Set(['connecting', 'building', 'signing', 'submitting']);

/**
 * Connect, build, sign and submit a transaction, with its progress, mapped error text and resulting hash.
 * `genericError` is shown for unexpected failures; wallet and API errors keep their own text.
 */
export function useSignedTransaction(options: { genericError?: string; deps?: Partial<SignedTxDeps> } = {}) {
  const { genericError = GENERIC_FAILURE, deps: overrides } = options;
  const [state, setState] = useState<SignedTxState>(IDLE);

  const deps = useMemo<SignedTxDeps>(() => ({
    wallet: overrides?.wallet ?? { connect, signTx },
    passphrase: overrides?.passphrase ?? networkPassphrase(),
    fetch: overrides?.fetch ?? ((input, init) => fetch(input, init)),
  }), [overrides?.wallet, overrides?.passphrase, overrides?.fetch]);

  const run = useCallback(async (request: SignedTxRequest): Promise<SignedTxResult> => {
    setState({ status: 'connecting', error: null, hash: null });
    try {
      const { hash, address } = await runSignedTransaction(request, deps, (status) => setState((s) => ({ ...s, status })));
      setState({ status: 'submitted', error: null, hash });
      return { ok: true, hash, address };
    } catch (e) {
      const error = signedTxErrorText(e, genericError);
      setState({ status: 'error', error, hash: null });
      return { ok: false, error };
    }
  }, [deps, genericError]);

  const reset = useCallback(() => setState(IDLE), []);

  return { ...state, busy: IN_FLIGHT.has(state.status), run, reset };
}
