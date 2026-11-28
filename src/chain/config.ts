/**
 * What the wallet has to know before it has asked the chain anything, plus the
 * endpoints it can ask. Every runtime constant is read through
 * `ChainRepository.facts()` instead, so nothing here restates one.
 */

import npo from '@/assets/tokens/npo.png'
import wtmr from '@/assets/tokens/wtmr.svg'

export const SS58_PREFIX = 14240

/** Balances carry 18 decimals to stay EVM native, so every amount is a bigint. */
export const DECIMALS = 18

export const UNIT = 10n ** BigInt(DECIMALS)

/**
 * What one checked sign in costs, mirrored from the judge's CHANNEL_FEE_NUMN in
 * registrar-id. It rides the identity as a transfer to the treasury, and the
 * judge leaves a record that paid less alone, so a price change lands there and
 * here together.
 */
export const IDENTITY_CHECK_FEE = 10n * UNIT

/**
 * ERC20 contracts the wallet lists, keyed by the EVM chain id they live on,
 * each with its logo where the wallet has one, since the chain keeps none.
 * Name, symbol and decimals come from each contract. Any other contract is the
 * user's to import.
 */
export const TOKENS: Record<number, { address: string; icon?: string }[]> = {
  32026: [
    { address: '0xa1795b3c6f74866c7def1df390f9e2e403dca2e9', icon: wtmr },
    { address: '0x2456f756084bc884f59bf1aa92845dee142cdb56' },
    { address: '0x1e144970cb478adeaddbdfced586eb38afb3e0f9', icon: npo },
  ],
}

export interface BridgeBase {
  chainId: number
  domain: number
  name: string
  /** Synthetic NUMN ERC20 contract on the Base side, lowercase. */
  token: string
  rpcUrls: string[]
  explorer: string
  testnet: boolean
}

export interface BridgeRoute {
  label: string
  numenDomain: number
  /** Native NUMN HypNative bridge contract on the Numen side, lowercase. */
  numenBridge: string
  base: BridgeBase
}

/**
 * Hyperlane NUMN bridge routes keyed by the Numen EVM chain id.
 * Protocol fees come from the contracts on chain rather than from here.
 */
export const BRIDGES: Record<number, BridgeRoute> = {
  32026: {
    label: 'Mainnet',
    numenDomain: 32026,
    numenBridge: '0x0cd52bf83734f86bf3c1e74b702a816001299e96',
    base: {
      chainId: 8453,
      domain: 8453,
      name: 'Base',
      token: '0xc947c4c1aa52d1651cee45d63c7f08aaa140adf3',
      rpcUrls: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'],
      explorer: 'https://basescan.org',
      testnet: false,
    },
  },
  320261: {
    label: 'Testnet',
    numenDomain: 320261,
    numenBridge: '0xba2c6b1a2ee4c1b860081b6dcc7e487195f62e04',
    base: {
      chainId: 84532,
      domain: 84532,
      name: 'Base Sepolia',
      token: '0xbae196c3ac1488263681ed6225ea0bce4f68ccd7',
      rpcUrls: ['https://sepolia.base.org'],
      explorer: 'https://sepolia.basescan.org',
      testnet: true,
    },
  },
}

export type NetworkId = 'mainnet' | 'testnet' | 'local'

export interface Network {
  /** One of NetworkId for the three that ship, or custom-<url> for the rest. */
  id: string
  name: string
  rpc: string
  /** Where an account's history lives. The wallet links, it does not index. */
  explorer: string
  /** Where a registrar proves the social channels an identity claims. */
  identitySite: string
  /** The automated registrar's account on this chain. */
  registrar: string
}

export const NETWORKS: Record<NetworkId, Network> = {
  mainnet: {
    id: 'mainnet',
    name: 'Numen',
    rpc: 'wss://rpc.numen-network.org',
    explorer: 'https://explorer.numen-network.org',
    identitySite: 'https://id.numen-network.org',
    registrar: 'nu7iBot1ZuaFNt6wh4CQ8B8yh82Q6PsgJF7N7gfCGnoLLxZwv',
  },
  testnet: {
    id: 'testnet',
    name: 'Numen Testnet',
    rpc: 'wss://testnet.rpc.numen-network.org',
    explorer: 'https://testnet.explorer.numen-network.org',
    identitySite: 'https://testnet.id.numen-network.org',
    registrar: 'nu7iBot1ZuaFNt6wh4CQ8B8yh82Q6PsgJF7N7gfCGnoLLxZwv',
  },
  local: {
    id: 'local',
    name: 'Numen Local',
    rpc: 'ws://127.0.0.1:9944',
    explorer: 'http://127.0.0.1:3000',
    identitySite: 'https://testnet.id.numen-network.org',
    registrar: 'nu7SVAyQhPoGBJfFg7di66oYTV2KVBBeCw3Gt9qTRE2zpSUyb',
  },
}

/**
 * Each deployment host serves one chain, so the address the wallet was loaded
 * from picks the network it opens on. Matching is exact. Anything else is
 * somebody running the wallet themselves, and their node is on their machine.
 */
const HOSTS: Record<string, NetworkId> = {
  'wallet.numen-network.org': 'mainnet',
  'testnet.wallet.numen-network.org': 'testnet',
}

export function defaultNetwork(): NetworkId {
  return HOSTS[location.hostname] ?? 'local'
}

/** The shipped network that uses this identity site, with the host serving it. */
export function siteOf(identitySite: string): { id: NetworkId; host: string } | undefined {
  const entry = Object.entries(HOSTS).find(([, id]) => NETWORKS[id].identitySite === identitySite)
  return entry && { id: entry[1], host: entry[0] }
}

/** The page the explorer serves for one account, history and all. */
export function explorerAccount(network: Network, address: string): string {
  return `${network.explorer}/account/${address}`
}

/** One submitted call, which is all the wallet has to point at after it lands. */
export function explorerExtrinsic(network: Network, hash: string): string {
  return `${network.explorer}/extrinsic/${hash}`
}

/** A token's holders and transfers, which the wallet does not index. */
export function explorerToken(network: Network, address: string): string {
  return `${network.explorer}/token/${address}`
}

/** Where a referendum is kept once the wallet stops carrying it, and while it runs. */
export function explorerReferendum(network: Network, index: number): string {
  return `${network.explorer}/referendum/${index}`
}

/** Every referendum there has ever been, which the wallet does not hold. */
export function explorerGovernance(network: Network): string {
  return `${network.explorer}/governance`
}

/** An EVM address page on Numen Explorer. */
export function explorerAddress(network: Network, address: string): string {
  return `${network.explorer}/address/${address}`
}

/** An EVM transaction page on Numen Explorer. */
export function explorerTx(network: Network, hash: string): string {
  return `${network.explorer}/tx/${hash}`
}

/** A Base transaction page on BaseScan. */
export function baseTx(base: BridgeBase, hash: string): string {
  return `${base.explorer}/tx/${hash}`
}

/** The synthetic NUMN contract page on BaseScan. */
export function baseToken(base: BridgeBase): string {
  return `${base.explorer}/token/${base.token}`
}

/** One holder's synthetic NUMN balance page on BaseScan. */
export function baseTokenHolder(base: BridgeBase, holder: string): string {
  return `${base.explorer}/token/${base.token}?a=${holder}`
}
