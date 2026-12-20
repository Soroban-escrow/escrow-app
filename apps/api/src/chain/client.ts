import { Client, type Bounty, type Config, type TokenLimits } from '@skillescrow/contract-client';
import { Address, rpc, TransactionBuilder, Transaction } from '@stellar/stellar-sdk';
import { ALLOWED_CONTRACT_FUNCTIONS } from './allowlist.js';
import { SubmitTxError } from './errors.js';

export { ALLOWED_CONTRACT_FUNCTIONS, type AllowedCallerRole } from './allowlist.js';

export interface ChainConfig {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
}

export async function assertRpcNetworkPassphrase(server: Pick<rpc.Server, 'getNetwork'>, expected: string): Promise<void> {
  const network = await server.getNetwork();
  if (network.passphrase !== expected) {
    throw new Error(`Stellar network passphrase mismatch: configured ${JSON.stringify(expected)}, RPC reports ${JSON.stringify(network.passphrase)}`);
  }
}

const SUBMIT_RETRY_ATTEMPTS = 3;
const SUBMIT_RETRY_DELAY_MS = 500;

function assertAllowedContractCall(op: any, contractId: string) {
  const func = op.func;
  const invoke = func?.invokeContract ?? (func?.type === 'hostFunctionTypeInvokeContract' ? func.value : undefined);
  if (!invoke) throw new Error('disallowed host function');
  const target = Address.fromScAddress(invoke.contractAddress).toString();
  if (target !== contractId) throw new Error('contract not allowed');
  const fn = typeof invoke.functionName === 'string' ? invoke.functionName : invoke.functionName.toString();
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_CONTRACT_FUNCTIONS, fn)) {
    throw new Error('function not allowed');
  }
}

export function createChain(cfg: ChainConfig, serverOverride?: rpc.Server) {
  const server = serverOverride ?? new rpc.Server(cfg.rpcUrl, { allowHttp: cfg.rpcUrl.startsWith('http://') });
  const client = (publicKey?: string) =>
    new Client({ contractId: cfg.contractId, networkPassphrase: cfg.networkPassphrase, rpcUrl: cfg.rpcUrl, ...(publicKey ? { publicKey } : {}) });

  return {
    server,

    async getBounty(id: bigint): Promise<Bounty> {
      const tx = await client().get_bounty({ id });
      const r = tx.result;
      if (r.isErr()) throw new Error(`get_bounty failed: ${JSON.stringify(r.unwrapErr())}`);
      return r.unwrap();
    },

    async getConfig(): Promise<Config> {
      const tx = await client().get_config();
      if (tx.result.isErr()) throw new Error(`get_config failed: ${JSON.stringify(tx.result.unwrapErr())}`);
      return tx.result.unwrap();
    },

    async getTokenLimits(token: string): Promise<TokenLimits | null> {
      const tx = await client().get_token({ token });
      return tx.result ?? null;
    },

    async activeBounty(repoId: bigint, issue: bigint): Promise<bigint | undefined> {
      const tx = await client().active_bounty({ repo_id: repoId, issue });
      return tx.result ?? undefined;
    },

    /** Simulated + prepared fund_bounty, unsigned XDR ready for Freighter. */
    async buildFundTx(p: {
      maintainer: string; repoId: bigint; issue: bigint; token: string;
      amount: bigint; deadline: bigint; relayerAllowed: boolean;
    }): Promise<string> {
      const tx = await client(p.maintainer).fund_bounty({
        maintainer: p.maintainer, repo_id: p.repoId, issue: p.issue, token: p.token,
        amount: p.amount, deadline: p.deadline, relayer_allowed: p.relayerAllowed,
      });
      const sim = tx.simulation;
      if (sim && rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
      return tx.toXDR();
    },


    /** Unsigned release(maintainer, id, winner) for maintainers who did not opt in to the relayer. */
    async buildReleaseTx(maintainer: string, bountyId: bigint, winner: string): Promise<string> {
      const tx = await client(maintainer).release({ caller: maintainer, bounty_id: bountyId, winner });
      const sim = tx.simulation;
      if (sim && rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
      return tx.toXDR();
    },

    async buildRefundTx(maintainer: string, bountyId: bigint): Promise<string> {
      const tx = await client(maintainer).refund({ maintainer, bounty_id: bountyId });
      const sim = tx.simulation;
      if (sim && rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
      return tx.toXDR();
    },


    /** Arbiter-signed open_dispute; the arbiter key never touches the server. */
    async buildOpenDisputeTx(arbiter: string, bountyId: bigint): Promise<string> {
      const tx = await client(arbiter).open_dispute({ caller: arbiter, bounty_id: bountyId });
      const sim = tx.simulation;
      if (sim && rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
      return tx.toXDR();
    },

    async buildResolveTx(arbiter: string, bountyId: bigint, winner: string | undefined, winnerBps: number): Promise<string> {
      const tx = await client(arbiter).resolve({ arbiter, bounty_id: bountyId, winner, winner_bps: winnerBps });
      const sim = tx.simulation;
      if (sim && rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
      return tx.toXDR();
    },

    /** Winner-signed claim for credited payouts whose direct transfer was blocked (#307). */
    async buildClaimTx(winner: string, bountyId: bigint): Promise<string> {
      const c = client(winner) as unknown as {
        claim?: (args: { winner: string; bounty_id: bigint }) => Promise<{
          simulation?: rpc.Api.SimulateTransactionResponse;
          toXDR: () => string;
        }>;
      };
      if (typeof c.claim !== 'function') {
        throw new Error('claim is not available on the contract client');
      }
      const tx = await c.claim({ winner, bounty_id: bountyId });
      const sim = tx.simulation;
      if (sim && rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
      return tx.toXDR();
    },

    /** Relays a signed transaction. Only single-operation calls to our contract are accepted. */
    async submitSigned(xdr: string, expectedSource?: string): Promise<string> {
      const tx = TransactionBuilder.fromXDR(xdr, cfg.networkPassphrase);
      if (!(tx instanceof Transaction) || tx.operations.length !== 1) throw new Error('expected a single-operation transaction');
      const op = tx.operations[0]!;
      if (op.type !== 'invokeHostFunction') throw new Error('not a contract call');
      assertAllowedContractCall(op, cfg.contractId);
      if (expectedSource && tx.source !== expectedSource) throw new Error('unexpected source account');
      for (let attempt = 1; attempt <= SUBMIT_RETRY_ATTEMPTS; attempt++) {
        const r = await server.sendTransaction(tx);
        if (r.status === 'PENDING' || r.status === 'DUPLICATE') return r.hash;
        if (r.status === 'TRY_AGAIN_LATER') {
          if (attempt === SUBMIT_RETRY_ATTEMPTS) throw new SubmitTxError('TRY_AGAIN_LATER', r.hash, attempt);
          await new Promise((res) => setTimeout(res, SUBMIT_RETRY_DELAY_MS));
          continue;
        }
        throw new Error(`submit failed: ${r.status}`);
      }
      throw new SubmitTxError('TRY_AGAIN_LATER', '', SUBMIT_RETRY_ATTEMPTS);
    },

    async waitForTx(hash: string, timeoutMs = 60_000) {
      const start = Date.now();
      let delay = 500;
      for (;;) {
        const r = await server.getTransaction(hash);
        if (r.status !== 'NOT_FOUND') return r;
        if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${hash}`);
        await new Promise((res) => setTimeout(res, delay));
        delay = Math.min(delay * 1.5, 4000);
      }
    },
  };
}

export interface TrustlineCheckConfig {
  /** Horizon base URL, e.g. https://horizon-testnet.stellar.org */
  horizonUrl: string;
  /** contract id of the USDC Stellar Asset Contract (TOKEN_USDC_CONTRACT_ID); payouts in it need a trustline */
  usdcToken: string;
  /** expected USDC issuer; when set, a USDC trustline to another issuer does not count */
  usdcIssuer?: string;
  fetchImpl?: typeof fetch;
}

/** Reasons a winner's wallet cannot receive a USDC payout; shown to the contributor on /me (#315). */
export const NO_ACCOUNT_REASON = 'Your wallet is not funded on the Stellar network yet, so it cannot hold USDC. Fund it with XLM and add a USDC trustline.';
export const NO_TRUSTLINE_REASON = 'Your wallet has no USDC trustline, so it cannot receive a USDC payout. Add a USDC trustline to it.';

/**
 * Checks via Horizon that a wallet can hold the payout token before the relayer submits a release (#315).
 * Resolves null when it can (or when the token is not USDC: native XLM needs no trustline), the reason
 * when it cannot. Horizon errors other than a missing account are thrown, so the payout retries.
 */
export function trustlineCheck(cfg: TrustlineCheckConfig) {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const base = cfg.horizonUrl.replace(/\/+$/, '');
  return async (winner: string, token: string): Promise<string | null> => {
    if (!cfg.usdcToken || token !== cfg.usdcToken) return null;
    const res = await fetchImpl(`${base}/accounts/${encodeURIComponent(winner)}`);
    if (res.status === 404) return NO_ACCOUNT_REASON;
    if (!res.ok) throw new Error(`Horizon returned ${res.status} while checking the winner's USDC trustline`);
    const account = (await res.json()) as HorizonAccount;
    const opts = cfg.usdcIssuer ? { usdcIssuer: cfg.usdcIssuer } : {};
    return checkWalletBalances(account, 'USDC', opts).hasUsdcTrustline ? null : NO_TRUSTLINE_REASON;
  };
}
