import { createStore, type EIP6963ProviderDetail } from 'mipd'
import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { u8aToHex } from '@polkadot/util'
import { keccakAsU8a } from '@polkadot/util-crypto'
import type { Network } from '@/chain/config'
import type { ChainFacts } from '@/chain/types'
import { transferCall } from './erc20'

/**
 * Numen runs an EVM alongside the substrate side, and people already keep
 * their EVM keys in a browser wallet. Rather than grow a second signing
 * stack, Numen Wallet points the one they pick at Numen and lets it sign.
 */

export interface EvmChainParams {
  chainId: string
  chainName: string
  nativeCurrency: { name: string; symbol: string; decimals: number }
  rpcUrls: string[]
  blockExplorerUrls: string[]
}

// EVM wallets speak HTTP, which a substrate node serves on the socket's own port
const httpRpc = (network: Network) => network.rpc.replace(/^ws/, 'http')

export function evmChainParams(network: Network, facts: ChainFacts): EvmChainParams {
  return {
    // Wallets read this as hex and silently mismatch a decimal one
    chainId: `0x${facts.evmChainId.toString(16)}`,
    chainName: network.name,
    nativeCurrency: { name: network.name, symbol: facts.symbol, decimals: facts.decimals },
    rpcUrls: [httpRpc(network)],
    blockExplorerUrls: [network.explorer],
  }
}

export interface EthereumProvider {
  request(args: { method: string; params?: unknown[] | Record<string, unknown> }): Promise<unknown>
  on?(event: string, listener: (...args: unknown[]) => void): void
  removeListener?(event: string, listener: (...args: unknown[]) => void): void
}

declare module 'mipd' {
  export interface Register {
    provider: EthereumProvider
  }
}

export type EvmWallet = EIP6963ProviderDetail

// Wallets announce themselves (EIP-6963), so two installed side by side both
// show up, not just whichever grabbed `window.ethereum`
const announced = createStore()

export function useEvmWallets(): readonly EvmWallet[] {
  return useSyncExternalStore(announced.subscribe, announced.getProviders)
}

const STORAGE_KEY = 'numen-wallet-evm-v1'

function loadPick(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

const usePick = create<{ rdns: string | null }>(() => ({ rdns: loadPick() }))

export function pickEvmWallet(wallet: EvmWallet): void {
  usePick.setState({ rdns: wallet.info.rdns })
  try {
    localStorage.setItem(STORAGE_KEY, wallet.info.rdns)
  } catch {
    // Private mode can refuse storage, and the pick still holds until reload
  }
}

/** The one picked last, or the first to announce itself until somebody picks. */
export function useEvmWallet(): EvmWallet | undefined {
  const wallets = useEvmWallets()
  const rdns = usePick((state) => state.rdns)
  return wallets.find((wallet) => wallet.info.rdns === rdns) ?? wallets[0]
}

/** EIP-1193's code for a user who clicked away the prompt. Not a failure. */
export const USER_REJECTED = 4001

export function wasRejected(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: number }).code === USER_REJECTED
}

/**
 * A wallet checks the endpoint with `eth_chainId` before it will add anything,
 * so the usual failure is a node that is not answering. Its own wording says
 * which, and a generic message here would throw that away.
 */
export function refusalMessage(error: unknown, wallet: EvmWallet, network: Network): string {
  const detail =
    typeof error === 'object' && error !== null && typeof (error as Error).message === 'string'
      ? (error as Error).message
      : ''

  return detail
    ? `${wallet.info.name} refused ${network.name}. ${detail}`
    : `${wallet.info.name} could not reach ${httpRpc(network)}`
}

const WITHDRAW = u8aToHex(keccakAsU8a('withdraw(bytes32,uint256)').subarray(0, 4))

const word = (hex: string) => hex.replace(/^0x/, '').padStart(64, '0')

/** A call that moves `amount` from whoever sends it to a substrate account. */
export function withdrawCall(publicKey: string, amount: bigint): string {
  return `${WITHDRAW}${word(publicKey)}${word(amount.toString(16))}`
}

/** Accounts the wallet has already exposed to this page, without opening a prompt. */
export async function connectedAccounts(wallet: EvmWallet): Promise<string[]> {
  return (await wallet.provider.request({ method: 'eth_accounts' })) as string[]
}

/** The EVM chain id the wallet currently sits on, without opening a prompt. */
export async function currentChainId(wallet: EvmWallet): Promise<number | null> {
  const hex = (await wallet.provider.request({ method: 'eth_chainId' })) as string
  const parsed = Number.parseInt(hex, 16)
  return Number.isNaN(parsed) ? null : parsed
}

/** Whichever accounts the wallet has been let into, once the user allows the ask. */
export async function evmAccounts(wallet: EvmWallet): Promise<string[]> {
  return (await wallet.provider.request({ method: 'eth_requestAccounts' })) as string[]
}

/**
 * Points the wallet at Numen and hands back its provider. A wallet prices and
 * signs against whichever chain it sits on, and on any other chain the
 * precompile address is a plain account that answers anything.
 */
export async function onNumen(
  wallet: EvmWallet,
  network: Network,
  facts: ChainFacts,
): Promise<EthereumProvider> {
  const { provider } = wallet
  const numen = `0x${facts.evmChainId.toString(16)}`
  const sitting = (await provider.request({ method: 'eth_chainId' })) as string
  if (sitting.toLowerCase() !== numen) await addNetwork(wallet, network, facts)

  return provider
}

/**
 * What the withdrawal will cost to run, asked of the same node the wallet is on.
 * The fee comes out of the balance being moved, so the most that can be sent is
 * never the whole of it.
 */
export async function withdrawFee(
  wallet: EvmWallet,
  network: Network,
  facts: ChainFacts,
  from: string,
  publicKey: string,
): Promise<bigint> {
  const provider = await onNumen(wallet, network, facts)

  const call = { from, to: facts.balancesErc20, data: withdrawCall(publicKey, 1n) }
  const [gas, price] = (await Promise.all([
    provider.request({ method: 'eth_estimateGas', params: [call] }),
    provider.request({ method: 'eth_gasPrice' }),
  ])) as [string, string]

  return BigInt(gas) * BigInt(price)
}

/** Hands the wallet a withdrawal to sign. */
export async function withdrawToSubstrate(
  wallet: EvmWallet,
  network: Network,
  facts: ChainFacts,
  from: string,
  publicKey: string,
  amount: bigint,
): Promise<void> {
  const provider = await onNumen(wallet, network, facts)

  await provider.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: facts.balancesErc20, data: withdrawCall(publicKey, amount) }],
  })
}

/** Hands the wallet a token transfer to sign. Gas is paid in the coin, from the same address. */
export async function sendToken(
  wallet: EvmWallet,
  network: Network,
  facts: ChainFacts,
  from: string,
  token: string,
  to: string,
  amount: bigint,
): Promise<void> {
  const provider = await onNumen(wallet, network, facts)

  await provider.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: token, data: transferCall(to, amount) }],
  })
}

export async function addNetwork(
  wallet: EvmWallet,
  network: Network,
  facts: ChainFacts,
): Promise<void> {
  // Adding a chain the wallet already knows just offers to switch to it
  await wallet.provider.request({
    method: 'wallet_addEthereumChain',
    params: [evmChainParams(network, facts)],
  })
}
