import { Client, type Bounty, type Config, type TokenLimits } from '@skillescrow/contract-client';
import { rpc, TransactionBuilder, Transaction } from '@stellar/stellar-sdk';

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
const ALLOWED_CONTRACT_FUNCTIONS = new Set(['fund_bounty', 'release', 'refund', 'open_dispute', 'resolve', 'top_up', 'extend_deadline']);

function assertAllowedContractCall(op: any, contractId: string) {
  const func = op.func;
  const invoke = func?.invokeContract ?? (func?.type === 'hostFunctionTypeInvokeContract' ? func.value : undefined);
  if (!invoke) throw new Error('disallowed host function');
  const target = Address.fromScAddress(invoke.contractAddress).toString();
  if (target !== contractId) throw new Error('contract not allowed');
  const fn = typeof invoke.functionName === 'string' ? invoke.functionName : invoke.functionName.toString();
  if (!ALLOWED_CONTRACT_FUNCTIONS.has(fn)) throw new Error('function not allowed');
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

    /**
     * Build an unsigned top_up transaction (increase bounty amount).
     * TODO: enable once the contract exposes a `top_up` entry point and the
     * generated Client includes it. The function name is already whitelisted
     * in ALLOWED_CONTRACT_FUNCTIONS.
     */
    async buildTopUpTx(maintainer: string, bountyId: bigint, amount: bigint): Promise<string> {
      const c = client(maintainer) as any;
      if (typeof c.top_up !== 'function') {
        throw new Error('top_up is not yet available in the contract client — upgrade @skillescrow/contract-client once the contract exposes this entry point');
      }
      const tx = await c.top_up({ maintainer, bounty_id: bountyId, amount });
      const sim = tx.simulation;
      if (sim && rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
      return tx.toXDR();
    },

    /**
     * Build an unsigned extend_deadline transaction.
     * TODO: enable once the contract exposes an `extend_deadline` entry point
     * and the generated Client includes it. The function name is already
     * whitelisted in ALLOWED_CONTRACT_FUNCTIONS.
     */
    async buildExtendDeadlineTx(maintainer: string, bountyId: bigint, newDeadline: bigint): Promise<string> {
      const c = client(maintainer) as any;
      if (typeof c.extend_deadline !== 'function') {
        throw new Error('extend_deadline is not yet available in the contract client — upgrade @skillescrow/contract-client once the contract exposes this entry point');
      }
      const tx = await c.extend_deadline({ maintainer, bounty_id: bountyId, new_deadline: newDeadline });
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
        if (r.status === 'FAILED') throw new Error(`transaction ${hash} failed on-chain`);
        if (r.status === 'SUCCESS') return r;
        if (r.status !== 'NOT_FOUND') return r;
        if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${hash}`);
        await new Promise((res) => setTimeout(res, delay));
        delay = Math.min(delay * 1.5, 4000);
      }
    },
  };
}
