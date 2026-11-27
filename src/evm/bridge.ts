import { hexToU8a, u8aToHex } from '@polkadot/util'
import { createContract } from 'micro-eth-signer/abi.js'
import { DECIMALS, type BridgeBase, type BridgeRoute, type Network } from '@/chain/config'
import type { ChainFacts } from '@/chain/types'
import {
  fallbackAccount,
  isEvmAddress,
  isSubstrateAddress,
  reviveAccount,
  reviveAddress,
  shorten,
} from '@/lib/address'
import { balanceOfCall, readBalance } from './erc20'
import {
  onNumen,
  wasRejected,
  type EthereumProvider,
  type EvmChainParams,
  type EvmWallet,
} from './wallet'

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

export interface DerivedOwner {
  address: string
  name?: string | undefined
}

/**
 * Finds the wallet's own Numen account whose pallet-revive H160 matches `h160`.
 * Accounts backed by an EVM key (`evmAddress !== null` or `0xEE×12`-padded) are
 * skipped because their H160 has a real secp256k1 key on Base.
 */
export function findLocalDerivedOwner(
  h160: string,
  accounts: readonly { address: string; name: string; evmAddress: string | null }[],
): DerivedOwner | null {
  const lower = h160.toLowerCase()
  for (const account of accounts) {
    if (account.evmAddress !== null) continue
    if (!isSubstrateAddress(account.address)) continue
    if (fallbackAccount(account.address) === account.address) continue
    if (reviveAddress(account.address).toLowerCase() === lower) {
      return { address: account.address, name: account.name }
    }
  }
  return null
}

/**
 * Rejects an H160 that resolves to a Numen Substrate account rather than an
 * Ethereum-derived `0xEE×12` account, since no secp256k1 key controls it on Base.
 */
export function derivedBaseRecipientProblem(
  h160: string,
  owner: DerivedOwner | null,
  baseName: string,
  hasSelf: boolean,
): string | null {
  if (!owner) return null
  if (owner.address === reviveAccount(h160)) return null
  if (owner.name) {
    const hint = hasSelf
      ? `Click Self or use a ${baseName} wallet address.`
      : `Use a ${baseName} wallet address.`
    return `This 0x belongs to your Numen account ${owner.name} (${shorten(owner.address)}) and has no key on ${baseName}. ${hint}`
  }
  return `This 0x belongs to Numen account ${shorten(owner.address)} and has no key on ${baseName}. Use a ${baseName} wallet address.`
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

export async function addBaseNetwork(wallet: EvmWallet, base: BridgeBase): Promise<void> {
  await wallet.provider.request({
    method: 'wallet_addEthereumChain',
    params: [baseChainParams(base)],
  })
}

/** Points the wallet at Base, adding the network when the wallet has not seen it before. */
export async function ensureBase(wallet: EvmWallet, base: BridgeBase): Promise<EthereumProvider> {
  const { provider } = wallet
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
      await addBaseNetwork(wallet, base)
    } else {
      throw error
    }
  }

  return provider
}

/** Reads the on-chain ERC20 symbol of the Base synthetic token through the wallet. */
async function readBaseTokenSymbol(provider: EthereumProvider, token: string): Promise<string> {
  const hex = (await provider.request({
    method: 'eth_call',
    params: [{ to: token, data: SYMBOL_CALL }, 'latest'],
  })) as string
  return warp.symbol.decodeOutput(hexToU8a(hex))
}

/** Asks the wallet to track the Base synthetic token using its on-chain symbol. */
export async function watchBaseToken(wallet: EvmWallet, base: BridgeBase): Promise<string | null> {
  const provider = await ensureBase(wallet, base)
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

/** Reads synthetic token metadata, balance, Base ETH balance and bridge fee while on Base. */
export async function readBaseState(
  wallet: EvmWallet,
  base: BridgeBase,
  numenDomain: number,
  account: string,
): Promise<BaseBridgeState> {
  const { provider } = wallet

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
 * Estimates Numen-side gas for `transferRemote` when the wallet already sits on Numen.
 * Returns null on another chain so opening the tab never triggers a switch prompt.
 */
export async function estimateNumenBridgeGas(
  wallet: EvmWallet,
  route: BridgeRoute,
  from: string,
  recipient: string,
  protocolFee: bigint,
): Promise<bigint | null> {
  const { provider } = wallet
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

/** Sends native NUMN from Numen to a Base 0x address through the selected wallet. */
export async function bridgeToBase(
  wallet: EvmWallet,
  network: Network,
  facts: ChainFacts,
  route: BridgeRoute,
  from: string,
  recipient: string,
  amount: bigint,
  protocolFee: bigint,
): Promise<string> {
  const provider = await onNumen(wallet, network, facts)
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

/** Sends synthetic NUMN from Base back to a Numen 0x address through the selected wallet. */
export async function bridgeToNumen(
  wallet: EvmWallet,
  route: BridgeRoute,
  from: string,
  recipient: string,
  amount: bigint,
  protocolFee: bigint,
): Promise<string> {
  const provider = await ensureBase(wallet, route.base)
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
