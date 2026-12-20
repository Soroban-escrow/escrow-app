export type AllowedCallerRole = 'maintainer' | 'arbiter' | 'winner';

/**
 * Contract functions accepted by the signed-transaction relay (`submitSigned`),
 * along with the role required to authorize each call (#305).
 */
export const ALLOWED_CONTRACT_FUNCTIONS: Readonly<Record<string, AllowedCallerRole>> = {
  fund_bounty: 'maintainer',
  release: 'maintainer',
  refund: 'maintainer',
  open_dispute: 'arbiter',
  resolve: 'arbiter',
  top_up: 'maintainer',
  extend_deadline: 'maintainer',
  claim: 'winner',
  expire_dispute: 'arbiter',
};
