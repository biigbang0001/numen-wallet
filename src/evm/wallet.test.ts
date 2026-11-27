import { act, renderHook } from '@testing-library/react'
import { announceProvider } from 'mipd'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NETWORKS, UNIT } from '@/chain/config'
import { createMockRepository } from '@/chain/mock'
import { publicKeyOf } from '@/lib/address'
import {
  refusalMessage,
  withdrawCall,
  withdrawFee,
  type EthereumProvider,
  type EvmWallet,
} from './wallet'

const ALICE = 'nu7SVAyQhPoGBJfFg7di66oYTV2KVBBeCw3Gt9qTRE2zpSUyb'
const KEY = 'd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d'

function fakeWallet(
  overrides: Partial<EvmWallet['info']>,
  request: EthereumProvider['request'] = async () => null,
): EvmWallet {
  return {
    info: {
      uuid: overrides.uuid ?? '11111111-1111-1111-1111-111111111111',
      name: overrides.name ?? 'MetaMask',
      icon: overrides.icon ?? 'data:image/svg+xml,<svg/>',
      rdns: overrides.rdns ?? 'io.metamask',
    },
    provider: { request },
  }
}

describe('the call that brings funds back from the EVM', () => {
  it('is withdraw(bytes32,uint256) over the account and the amount', () => {
    expect(withdrawCall(publicKeyOf(ALICE), UNIT)).toBe(
      `0x040cf020${KEY}${'0de0b6b3a7640000'.padStart(64, '0')}`,
    )
  })

  it('pads both arguments to a full word, whatever they are', () => {
    const call = withdrawCall(`0x${KEY}`, 1n)

    expect(call).toHaveLength(2 + 8 + 64 + 64)
    expect(call.endsWith(`${'0'.repeat(63)}1`)).toBe(true)
  })

  it('takes the key with or without its prefix, since both name the same account', () => {
    expect(withdrawCall(KEY, UNIT)).toBe(withdrawCall(`0x${KEY}`, UNIT))
  })
})

describe('the chain the fee is priced on', () => {
  const FROM = '0xf24FF3a9CF04c71Dbc94D0b566f7A27B94566cac'

  const answering = (chainId: string, asked: { method: string; params?: unknown }[]) =>
    fakeWallet({}, (args) => {
      asked.push(args)
      if (args.method === 'eth_chainId') return Promise.resolve(chainId)
      return Promise.resolve(args.method === 'eth_estimateGas' ? '0x6086' : '0x3b9aca00')
    })

  it('leaves the wallet alone when it already sits on Numen', async () => {
    const facts = await createMockRepository().facts()
    const asked: { method: string; params?: unknown }[] = []
    const wallet = answering(`0x${facts.evmChainId.toString(16)}`, asked)

    await withdrawFee(wallet, NETWORKS.local, facts, FROM, `0x${KEY}`)

    expect(asked.some((args) => args.method === 'wallet_addEthereumChain')).toBe(false)
  })

  it('points the wallet at Numen before pricing anything', async () => {
    const facts = await createMockRepository().facts()
    const asked: { method: string; params?: unknown }[] = []
    const wallet = answering('0x1', asked)

    await withdrawFee(wallet, NETWORKS.local, facts, FROM, `0x${KEY}`)

    const order = asked.map((args) => args.method)
    expect(order.indexOf('wallet_addEthereumChain')).toBeLessThan(order.indexOf('eth_estimateGas'))
  })
})

describe('refusal messages', () => {
  const rabby = fakeWallet({ name: 'Rabby Wallet', rdns: 'io.rabby' })

  it('names the selected wallet alongside its own reason', () => {
    expect(refusalMessage(new Error('Chain mismatch'), rabby, NETWORKS.mainnet)).toBe(
      'Rabby Wallet refused Numen. Chain mismatch',
    )
  })

  it('falls back to the HTTP endpoint when the wallet gives no detail', () => {
    expect(refusalMessage({}, rabby, NETWORKS.local)).toBe(
      'Rabby Wallet could not reach http://127.0.0.1:9944',
    )
  })
})

describe('EIP-6963 wallet discovery and selection', () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    for (const stop of cleanups.splice(0)) stop()
    localStorage.clear()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  const announce = (wallet: EvmWallet) => {
    const stop = announceProvider(wallet)
    cleanups.push(stop)
    return wallet
  }

  it('returns undefined when no wallet announces and defaults to the first one that does', async () => {
    vi.resetModules()
    const mod = await import('./wallet')
    const { result } = renderHook(() => mod.useEvmWallet())

    expect(result.current).toBeUndefined()

    const mm = fakeWallet({ uuid: 'u-1', name: 'MetaMask', rdns: 'io.metamask' })
    const rabby = fakeWallet({ uuid: 'u-2', name: 'Rabby Wallet', rdns: 'io.rabby' })
    act(() => {
      announce(mm)
      announce(rabby)
    })

    expect(result.current?.info.rdns).toBe('io.metamask')
  })

  it('persists the chosen wallet by rdns and restores it on reload', async () => {
    vi.resetModules()
    const first = await import('./wallet')
    const mm = announce(fakeWallet({ uuid: 'u-1', name: 'MetaMask', rdns: 'io.metamask' }))
    const rabby = announce(fakeWallet({ uuid: 'u-2', name: 'Rabby Wallet', rdns: 'io.rabby' }))

    const hook1 = renderHook(() => first.useEvmWallet())
    expect(hook1.result.current?.info.rdns).toBe(mm.info.rdns)

    act(() => first.pickEvmWallet(rabby))
    expect(hook1.result.current?.info.rdns).toBe('io.rabby')
    expect(localStorage.getItem('numen-wallet-evm-v1')).toBe('io.rabby')
    hook1.unmount()

    vi.resetModules()
    const reloaded = await import('./wallet')
    const hook2 = renderHook(() => reloaded.useEvmWallet())
    expect(hook2.result.current?.info.rdns).toBe('io.rabby')
  })

  it('falls back to the first available wallet when the saved rdns is absent', async () => {
    localStorage.setItem('numen-wallet-evm-v1', 'io.removed')
    vi.resetModules()
    const mod = await import('./wallet')
    announce(fakeWallet({ uuid: 'u-2', name: 'Rabby Wallet', rdns: 'io.rabby' }))

    const { result } = renderHook(() => mod.useEvmWallet())
    expect(result.current?.info.rdns).toBe('io.rabby')
  })

  it('keeps the in-memory pick when localStorage refuses writes', async () => {
    vi.resetModules()
    const mod = await import('./wallet')
    announce(fakeWallet({ uuid: 'u-1', name: 'MetaMask', rdns: 'io.metamask' }))
    const rabby = announce(fakeWallet({ uuid: 'u-2', name: 'Rabby Wallet', rdns: 'io.rabby' }))

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    const { result } = renderHook(() => mod.useEvmWallet())
    act(() => mod.pickEvmWallet(rabby))

    expect(result.current?.info.rdns).toBe('io.rabby')
  })
})
