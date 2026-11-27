import { connectInjectedExtension, getInjectedExtensions } from 'polkadot-api/pjs-signer'
import type { SignerBackend, WalletAccount } from './types'

const LABELS: Record<string, string> = {
  'polkadot-js': 'Polkadot{.js}',
  'subwallet-js': 'SubWallet',
  talisman: 'Talisman',
  enkrypt: 'Enkrypt',
  polkagate: 'PolkaGate',
  'fearless-wallet': 'Fearless Wallet',
  nova: 'Nova Wallet',
}

function extensionFor(id: string): SignerBackend {
  return {
    id,
    source: 'extension',
    label: LABELS[id] ?? id,

    async isAvailable() {
      return getInjectedExtensions().includes(id)
    },

    async connect(): Promise<WalletAccount[]> {
      const connection = await connectInjectedExtension(id)
      return connection.getAccounts().map((account) => ({
        address: account.address,
        label: account.name ?? account.address,
        source: 'extension' as const,
        signer: account.txCreator,
      }))
    },
  }
}

/** One backend per injected Substrate extension so each connects on its own. */
export function extensionBackends(): SignerBackend[] {
  return getInjectedExtensions().map(extensionFor)
}
