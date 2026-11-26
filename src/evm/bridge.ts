import { hexToU8a, u8aToHex } from '@polkadot/util'
import { createContract } from 'micro-eth-signer/abi.js'
import { DECIMALS, type BridgeBase, type BridgeRoute, type Network } from '@/chain/config'
import type { ChainFacts } from '@/chain/types'
import { isEvmAddress, isSubstrateAddress } from '@/lib/address'
import { balanceOfCall, readBalance } from './erc20'
import {
  metaMask,
  onNumen,
  wasRejected,
  type EthereumProvider,
  type EvmChainParams,
} from './metamask'

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
const UNRECOGNIZED_CHAIN = 4902

const WARP_ABI = [
  {
    type: 'function',
    name: 'symbol',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'string' }],
  },
  {
    type: 'function',
    name: 'quoteGasPayment',
    stateMutability: 'view',
    inputs: [{ name: '_destinationDomain', type: 'uint32' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'transferRemote',
    stateMutability: 'payable',
    inputs: [
      { name: '_destination', type: 'uint32' },
      { name: '_recipient', type: 'bytes32' },
      { name: '_amountOrId', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
  },
] as const

const warp = createContract(WARP_ABI)
const SYMBOL_CALL = u8aToHex(warp.symbol.encodeInput())

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

const hexQuantity = (value: bigint): string => `0x${value.toString(16)}`

/** Left-pads an H160 address to the 32 bytes Hyperlane expects for a recipient. */
export function padAddress32(address: string): Uint8Array {
  if (!isEvmAddress(address)) throw new Error('Not a valid 0x address')
  const raw = hexToU8a(address)
  const padded = new Uint8Array(32)
  padded.set(raw, 12)
  return padded
}

export function quoteGasPaymentCall(destinationDomain: number): string {
  return u8aToHex(warp.quoteGasPayment.encodeInput(BigInt(destinationDomain)))
}

export function readBridgeFee(answer: string): bigint {
  return warp.quoteGasPayment.decodeOutput(hexToU8a(answer))
}

export function transferRemoteCall(
  destinationDomain: number,
  recipient: string,
  amount: bigint,
): string {
  return u8aToHex(
    warp.transferRemote.encodeInput({
      _destination: BigInt(destinationDomain),
      _recipient: padAddress32(recipient),
      _amountOrId: amount,
    }),
  )
}

export function bridgeRecipientProblem(input: string, route: BridgeRoute): string | null {
  const target = input.trim()
  if (target === '') return 'Enter a 0x recipient address'
  if (isSubstrateAddress(target)) return 'Enter a 0x address, not a Numen nu… address'
  if (!isEvmAddress(target)) return 'Not a valid 0x address'
  if (same(target, ZERO_ADDRESS)) return 'Cannot bridge to the zero address'
  if (same(target, route.numenBridge) || same(target, route.base.token)) {
    return 'That is the bridge contract itself. Anything sent there is gone for good'
  }
  return null
}

/** Most NUMN that can leave the Numen account once bridge fee and gas are kept back. */
export function maxNumenBridgeable(
  transferable: bigint,
  bridgeFee: bigint,
  gasFee: bigint,
): bigint {
  const overhead = bridgeFee + gasFee
  return transferable > overhead ? transferable - overhead : 0n
}

export function baseChainParams(base: BridgeBase): EvmChainParams {
  return {
    chainId: `0x${base.chainId.toString(16)}`,
    chainName: base.name,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: base.rpcUrls,
    blockExplorerUrls: [base.explorer],
  }
}

function isUnknownChain(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const record = error as { code?: number; data?: { originalError?: { code?: number } } }
  return record.code === UNRECOGNIZED_CHAIN || record.data?.originalError?.code === UNRECOGNIZED_CHAIN
}

export async function addBaseToMetaMask(base: BridgeBase): Promise<void> {
  const provider = metaMask()
  if (!provider) throw new Error('No MetaMask found')

  await provider.request({
    method: 'wallet_addEthereumChain',
    params: [baseChainParams(base)],
  })
}

/** Points MetaMask at Base, adding the network when MetaMask has not seen it before. */
export async function ensureBase(base: BridgeBase): Promise<EthereumProvider> {
  const provider = metaMask()
  if (!provider) throw new Error('No MetaMask found')

  const want = `0x${base.chainId.toString(16)}`
  const sitting = (await provider.request({ method: 'eth_chainId' })) as string
  if (sitting.toLowerCase() === want) return provider

  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: want }],
    })
  } catch (error) {
    if (wasRejected(error)) throw error
    if (isUnknownChain(error)) {
      await addBaseToMetaMask(base)
    } else {
      throw error
    }
  }

  return provider
}

/** Reads the on-chain ERC20 symbol of the Base synthetic token through MetaMask. */
async function readBaseTokenSymbol(provider: EthereumProvider, token: string): Promise<string> {
  const hex = (await provider.request({
    method: 'eth_call',
    params: [{ to: token, data: SYMBOL_CALL }, 'latest'],
  })) as string
  return warp.symbol.decodeOutput(hexToU8a(hex))
}

/** Asks MetaMask to track the Base synthetic token using its on-chain symbol. */
export async function watchBaseToken(base: BridgeBase): Promise<string | null> {
  const provider = await ensureBase(base)
  const symbol = await readBaseTokenSymbol(provider, base.token)
  const added = Boolean(
    await provider.request({
      method: 'wallet_watchAsset',
      params: {
        type: 'ERC20',
        options: {
          address: base.token,
          symbol,
          decimals: DECIMALS,
        },
      },
    }),
  )
  return added ? symbol : null
}

export interface BaseBridgeState {
  symbol: string
  tokenBalance: bigint
  ethBalance: bigint
  fee: bigint
}

/** Reads synthetic token metadata, balance, Base ETH balance and bridge fee through MetaMask while on Base. */
export async function readBaseState(
  base: BridgeBase,
  numenDomain: number,
  account: string,
): Promise<BaseBridgeState> {
  const provider = metaMask()
  if (!provider) throw new Error('No MetaMask found')

  const [symbol, tokenHex, ethHex, feeHex] = (await Promise.all([
    readBaseTokenSymbol(provider, base.token),
    provider.request({
      method: 'eth_call',
      params: [{ to: base.token, data: balanceOfCall(account) }, 'latest'],
    }),
    provider.request({
      method: 'eth_getBalance',
      params: [account, 'latest'],
    }),
    provider.request({
      method: 'eth_call',
      params: [{ to: base.token, data: quoteGasPaymentCall(numenDomain) }, 'latest'],
    }),
  ])) as [string, string, string, string]

  return {
    symbol,
    tokenBalance: readBalance(tokenHex),
    ethBalance: BigInt(ethHex),
    fee: readBridgeFee(feeHex),
  }
}

/**
 * Estimates Numen-side gas for `transferRemote` when MetaMask already sits on Numen.
 * Returns null when MetaMask sits on another chain so opening the tab never triggers a switch prompt.
 */
export async function estimateNumenBridgeGas(
  route: BridgeRoute,
  from: string,
  recipient: string,
  protocolFee: bigint,
): Promise<bigint | null> {
  const provider = metaMask()
  if (!provider) return null

  const want = `0x${route.numenDomain.toString(16)}`
  const sitting = (await provider.request({ method: 'eth_chainId' })) as string
  if (sitting.toLowerCase() !== want) return null

  const call = {
    from,
    to: route.numenBridge,
    value: hexQuantity(1n + protocolFee),
    data: transferRemoteCall(route.base.domain, recipient, 1n),
  }
  const [gas, price] = (await Promise.all([
    provider.request({ method: 'eth_estimateGas', params: [call] }),
    provider.request({ method: 'eth_gasPrice' }),
  ])) as [string, string]

  // 20% headroom so MAX does not fail when gas price ticks up between quote and send
  return (BigInt(gas) * BigInt(price) * 12n) / 10n
}

/** Sends native NUMN from Numen to a Base 0x address through MetaMask. */
export async function bridgeToBase(
  network: Network,
  facts: ChainFacts,
  route: BridgeRoute,
  from: string,
  recipient: string,
  amount: bigint,
  protocolFee: bigint,
): Promise<string> {
  const provider = await onNumen(network, facts)
  const hash = (await provider.request({
    method: 'eth_sendTransaction',
    params: [
      {
        from,
        to: route.numenBridge,
        value: hexQuantity(amount + protocolFee),
        data: transferRemoteCall(route.base.domain, recipient, amount),
      },
    ],
  })) as string
  return hash
}

/** Sends synthetic NUMN from Base back to a Numen 0x address through MetaMask. */
export async function bridgeToNumen(
  route: BridgeRoute,
  from: string,
  recipient: string,
  amount: bigint,
  protocolFee: bigint,
): Promise<string> {
  const provider = await ensureBase(route.base)
  const tx: Record<string, string> = {
    from,
    to: route.base.token,
    data: transferRemoteCall(route.numenDomain, recipient, amount),
  }
  if (protocolFee > 0n) tx.value = hexQuantity(protocolFee)

  const hash = (await provider.request({
    method: 'eth_sendTransaction',
    params: [tx],
  })) as string
  return hash
}
