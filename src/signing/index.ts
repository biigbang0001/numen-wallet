import { extensionBackends } from './extension'
import type { SignerBackend } from './types'

export * from './types'

/**
 * Backends that hand over a ready signer. Keys the wallet holds itself do not
 * fit that shape, they need a password per signature, so they live in `vault`.
 */
export async function availableBackends(): Promise<SignerBackend[]> {
  return extensionBackends()
}
