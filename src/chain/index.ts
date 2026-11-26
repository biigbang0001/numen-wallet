import { createMockRepository } from './mock'
import { createPapiRepository } from './papi'
import type { Network } from './config'
import type { ChainRepository, EvmLayer } from './types'

export * from './config'
export * from './types'

/**
 * Balances are invented rather than read from a chain. The UI says so, because
 * a wallet showing numbers nobody can spend has to admit it.
 */
export const usingMock = import.meta.env.VITE_CHAIN === 'mock'

/** Set to `revive` to run the mock on pallet-revive, by hand or from the e2e suite. */
export const MOCK_EVM_KEY = 'numen-mock-evm'

/** Optional EVM chain id override for the mock, e.g. `32026` to exercise mainnet routes. */
export const MOCK_CHAIN_KEY = 'numen-mock-chain'

function mockLayer(): EvmLayer {
  try {
    return localStorage.getItem(MOCK_EVM_KEY) === 'revive' ? 'revive' : 'frontier'
  } catch {
    return 'frontier'
  }
}

function mockChainId(): number | undefined {
  try {
    const raw = localStorage.getItem(MOCK_CHAIN_KEY)
    if (!raw) return undefined
    const parsed = Number.parseInt(raw, 10)
    return Number.isNaN(parsed) ? undefined : parsed
  } catch {
    return undefined
  }
}

/**
 * The single place that knows which chain client is in use. Swapping PAPI for
 * another library is a change to this function plus one sibling file.
 */
export function createRepository(network: Network): ChainRepository {
  if (usingMock) return createMockRepository(mockLayer(), mockChainId())
  return createPapiRepository(network)
}
