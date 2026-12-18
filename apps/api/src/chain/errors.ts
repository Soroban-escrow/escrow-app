import { Errors } from '@skillescrow/contract-client';

/**
 * Contract error names, read from the generated bindings so the lookup cannot drift from
 * the contract (#309). Codes are never renumbered after deploy.
 */
export const CONTRACT_ERRORS: Readonly<Record<number, string>> = Object.fromEntries(
  Object.entries(Errors).map(([code, entry]) => [Number(code), entry.message]),
);

/** Extracts "Error(Contract, #N)" from a simulation/RPC message. */
export function contractErrorName(message: string): string | undefined {
  const m = /Error\(Contract, #(\d+)\)/.exec(message);
  return m ? CONTRACT_ERRORS[Number(m[1])] : undefined;
}

export class SubmitTxError extends Error {
  readonly code: 'TRY_AGAIN_LATER';
  readonly hash: string;
  readonly attempts: number;

  constructor(code: 'TRY_AGAIN_LATER', hash: string, attempts: number) {
    super(`submit failed: ${code} after ${attempts} attempts`);
    this.name = 'SubmitTxError';
    this.code = code;
    this.hash = hash;
    this.attempts = attempts;
  }
}
