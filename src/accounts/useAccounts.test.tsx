import { act, renderHook, waitFor } from '@testing-library/react'
import { announceProvider } from 'mipd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cryptoWaitReady } from '@polkadot/util-crypto'
import type { EvmLayer } from '@/chain/types'
import type { EvmWallet } from '@/evm/wallet'
import { frontierAccount, reviveAccount } from '@/lib/address'
import type { SignerBackend, WalletAccount } from '@/signing/types'
import { newMnemonic } from '@/signing/vault'
import { emptyLayout, UNGROUPED_ID } from './layout'
import { useAccountsStore } from './store'
import { canSend, signsAlone } from './types'
import { useAccounts } from './useAccounts'

const ALICE_GENERIC = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY'
const BOB_GENERIC = '5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty'
const DEV_PHRASE = 'bottom drive obey lake curtain smoke basket hold race lonely fit walk'
const ALICE_NUMEN = 'nu7SVAyQhPoGBJfFg7di66oYTV2KVBBeCw3Gt9qTRE2zpSUyb'
const H160 = '0x1234567890abcdef1234567890abcdef12345678'
const H160_2 = '0x9e4c2b1f7a3d5e6f8091a2b3c4d5e6f708192a3b'

const signer = {} as WalletAccount['signer']
let injected: WalletAccount[] = []
let backends: SignerBackend[] = []
const cleanups: Array<() => void> = []

vi.mock('@/signing', () => ({
  availableBackends: async () => backends,
}))

const backend = {
  id: 'test-extension',
  source: 'extension',
  label: 'Test extension',
  isAvailable: async () => true,
  connect: async () => injected,
} satisfies SignerBackend

const store = () => useAccountsStore.getState()

function fakeEvmWallet(
  info: { uuid: string; name: string; rdns: string },
  initialAccounts: string[],
) {
  let accounts = [...initialAccounts]
  const asked: string[] = []
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const wallet: EvmWallet = {
    info: { ...info, icon: 'data:image/svg+xml,<svg/>' },
    provider: {
      on(event, fn) {
        const set = listeners.get(event) ?? new Set()
        listeners.set(event, set)
        set.add(fn)
      },
      removeListener(event, fn) {
        listeners.get(event)?.delete(fn)
      },
      async request({ method }) {
        asked.push(method)
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return accounts
        return null
      },
    },
  }
  const stop = announceProvider(wallet)
  cleanups.push(stop)
  return {
    wallet,
    asked,
    emitAccounts(next: string[]) {
      accounts = next
      for (const fn of listeners.get('accountsChanged') ?? []) fn(next)
    },
  }
}

beforeAll(async () => {
  await cryptoWaitReady()
})

beforeEach(() => {
  localStorage.clear()
  useAccountsStore.setState({ layout: emptyLayout(), keys: [], beforeDrag: null })
  injected = [{ address: ALICE_GENERIC, label: 'Alice', source: 'extension', signer }]
  backends = [backend]
})

afterEach(() => {
  for (const stop of cleanups.splice(0)) stop()
})

describe('useAccounts', () => {
  it('re-encodes extension accounts into Numen and files them under Ungrouped', async () => {
    const { result } = renderHook(() => useAccounts())
    await act(() => result.current.connectExtension())

    await waitFor(() => expect(result.current.accounts).toHaveLength(1))
    expect(result.current.accounts[0]?.address).toBe(ALICE_NUMEN)
    expect(store().layout.groups[0]?.accounts).toEqual([ALICE_NUMEN])
    expect(store().layout.groups[0]?.id).toBe(UNGROUPED_ID)
  })

  it('gives an extension account no EVM address, because it has none', async () => {
    const { result } = renderHook(() => useAccounts())
    await act(() => result.current.connectExtension())

    await waitFor(() => expect(result.current.accounts).toHaveLength(1))
    expect(result.current.accounts[0]?.evmAddress).toBeNull()
    expect(result.current.accounts[0]?.signing).not.toBeNull()
  })

  it('prefers the extension over a watch entry for the same address', async () => {
    store().addWatch({ address: ALICE_NUMEN, evmAddress: null, name: 'Watched Alice' })

    const { result } = renderHook(() => useAccounts())
    await act(() => result.current.connectExtension())

    await waitFor(() => expect(result.current.accounts).toHaveLength(1))
    expect(result.current.accounts[0]?.name).toBe('Alice')
    expect(result.current.accounts[0]?.signing).not.toBeNull()
  })

  it('lets a watch only account keep its EVM address and refuse a signer', async () => {
    injected = []
    store().addWatch({
      address: ALICE_NUMEN,
      evmAddress: H160,
      name: 'Mirror',
    })

    const { result } = renderHook(() => useAccounts())
    await waitFor(() => expect(result.current.accounts).toHaveLength(1))

    expect(result.current.accounts[0]?.evmAddress).toBe(H160)
    expect(result.current.accounts[0]?.evmWallet).toBeNull()
    expect(result.current.accounts[0]?.signing).toBeNull()
  })

  it('shows the user chosen name over the one the extension supplies', async () => {
    store().renameAccount(ALICE_NUMEN, 'Vault')

    const { result } = renderHook(() => useAccounts())
    await act(() => result.current.connectExtension())

    await waitFor(() => expect(result.current.accounts[0]?.name).toBe('Vault'))
  })

  it('keeps a forgotten account out of the list', async () => {
    store().forgetAccount(ALICE_NUMEN)

    const { result } = renderHook(() => useAccounts())
    await act(() => result.current.connectExtension())

    await waitFor(() => expect(result.current.accounts).toHaveLength(0))
  })

  it('lists a local key as its own source, locked until a password arrives', async () => {
    injected = []
    const created = store().importSuri('Vault', newMnemonic(), 'correct horse battery')

    const { result } = renderHook(() => useAccounts())
    await waitFor(() => expect(result.current.accounts).toHaveLength(1))

    expect(result.current.accounts[0]?.source).toBe('keystore')
    expect(result.current.accounts[0]?.address).toBe(created)
    expect(result.current.accounts[0]?.signing).toBeNull()
  })

  it('lets the extension win over a local key for the same address', async () => {
    store().importSuri('Alice', `${DEV_PHRASE}//Alice`, 'password')

    const { result } = renderHook(() => useAccounts())
    await act(() => result.current.connectExtension())

    await waitFor(() => expect(result.current.accounts).toHaveLength(1))
    expect(result.current.accounts[0]?.source).toBe('extension')
  })

  it('reports a missing extension rather than pretending it connected', async () => {
    backends = []
    const { result } = renderHook(() => useAccounts())

    await expect(result.current.connectExtension()).rejects.toThrow(/No signing extension/)
    expect(store().layout.extensionConnected).toBe(false)
    expect(store().layout.substrateExtensions).toEqual([])
  })

  it('connects and reconnects Substrate extensions individually without wiping each other', async () => {
    const pjsConnect = vi.fn(async () => [
      { address: ALICE_GENERIC, label: 'Alice', source: 'extension' as const, signer },
    ])
    const subConnect = vi.fn(async () => [
      { address: BOB_GENERIC, label: 'Bob', source: 'extension' as const, signer },
    ])
    backends = [
      { id: 'polkadot-js', source: 'extension', label: 'Polkadot{.js}', isAvailable: async () => true, connect: pjsConnect },
      { id: 'subwallet-js', source: 'extension', label: 'SubWallet', isAvailable: async () => true, connect: subConnect },
    ]

    const { result, unmount } = renderHook(() => useAccounts())
    await act(() => result.current.connectExtension('subwallet-js'))
    await waitFor(() => expect(result.current.accounts).toHaveLength(1))
    expect(result.current.accounts[0]?.name).toBe('Bob')
    expect(pjsConnect).not.toHaveBeenCalled()
    expect(store().layout.substrateExtensions).toEqual(['subwallet-js'])

    // Reload reconnects only SubWallet, leaving Polkadot{.js} untouched
    unmount()
    subConnect.mockClear()
    const reloaded = renderHook(() => useAccounts())
    await waitFor(() => expect(reloaded.result.current.accounts).toHaveLength(1))
    expect(subConnect).toHaveBeenCalledTimes(1)
    expect(pjsConnect).not.toHaveBeenCalled()

    // Connecting a second Substrate extension merges both without dropping the first
    await act(() => reloaded.result.current.connectExtension('polkadot-js'))
    await waitFor(() => expect(reloaded.result.current.accounts).toHaveLength(2))
    expect(reloaded.result.current.accounts.map((a) => a.name).sort()).toEqual(['Alice', 'Bob'])
    expect(store().layout.substrateExtensions).toEqual(['subwallet-js', 'polkadot-js'])
  })

  it('migrates legacy extensionConnected layouts into substrateExtensions on reload', async () => {
    store().setExtensionConnected(true)

    const { result } = renderHook(() => useAccounts())
    await waitFor(() => expect(result.current.accounts).toHaveLength(1))
    expect(result.current.accounts[0]?.address).toBe(ALICE_NUMEN)
    expect(store().layout.substrateExtensions).toEqual(['test-extension'])
    expect(store().layout.extensionConnected).toBe(false)
  })

  it('connects an EIP-6963 EVM wallet as source evm without granting Substrate signing', async () => {
    const mm = fakeEvmWallet(
      { uuid: 'evm-1', name: 'MetaMask', rdns: 'io.metamask.test1' },
      [H160],
    )

    const { result } = renderHook(() => useAccounts('revive'))
    await act(() => result.current.connectEvmWallet(mm.wallet))

    await waitFor(() => expect(result.current.accounts).toHaveLength(1))
    const account = result.current.accounts[0]!
    expect(account.source).toBe('evm')
    expect(account.address).toBe(reviveAccount(H160))
    expect(account.evmAddress).toBe(H160)
    expect(account.evmWallet).toBe('io.metamask.test1')
    expect(account.name).toBe('MetaMask')
    expect(account.signing).toBeNull()
    expect(canSend(account)).toBe(false)
    expect(signsAlone(account)).toBe(false)
    expect(store().layout.evmWallets).toContain('io.metamask.test1')
  })

  it('silently reconnects authorised EVM wallets with eth_accounts and follows accountsChanged', async () => {
    const rabby = fakeEvmWallet(
      { uuid: 'evm-2', name: 'Rabby Wallet', rdns: 'io.rabby.test2' },
      [H160],
    )
    store().addEvmWallet('io.rabby.test2')

    const { result } = renderHook(() => useAccounts('revive'))
    await waitFor(() => expect(result.current.accounts).toHaveLength(1))
    expect(rabby.asked).toEqual(['eth_accounts'])
    expect(result.current.accounts[0]?.evmAddress).toBe(H160)

    act(() => rabby.emitAccounts([H160, H160_2]))
    await waitFor(() => expect(result.current.accounts).toHaveLength(2))
    expect(result.current.accounts.map((a) => a.name)).toEqual([
      'Rabby Wallet 1',
      'Rabby Wallet 2',
    ])
  })

  it('lets a connected EVM wallet take over a watched 0x card and keeps its watch name or rename', async () => {
    const address = reviveAccount(H160)
    store().addWatch({ address, evmAddress: H160, name: 'Trading' })
    const mm = fakeEvmWallet(
      { uuid: 'evm-3', name: 'MetaMask', rdns: 'io.metamask.test3' },
      [H160],
    )

    const { result } = renderHook(() => useAccounts('revive'))
    await act(() => result.current.connectEvmWallet(mm.wallet))

    await waitFor(() => expect(result.current.accounts[0]?.source).toBe('evm'))
    expect(result.current.accounts).toHaveLength(1)
    expect(result.current.accounts[0]?.name).toBe('Trading')
    expect(result.current.accounts[0]?.evmWallet).toBe('io.metamask.test3')

    act(() => store().renameAccount(address, 'Main Desk'))
    await waitFor(() => expect(result.current.accounts[0]?.name).toBe('Main Desk'))
  })

  it('rekeys a watched 0x account without leaving its pre-upgrade address in Ungrouped', async () => {
    const frontier = frontierAccount(H160)
    const revive = reviveAccount(H160)
    store().addGroup('Hot')
    const hotId = store().layout.groups.find((g) => g.name === 'Hot')!.id
    store().addWatch({ address: frontier, evmAddress: H160, name: 'Mirror' })
    store().moveAccount(frontier, hotId, 0)

    const { result, rerender } = renderHook(({ layer }: { layer: EvmLayer | null }) => useAccounts(layer), {
      initialProps: { layer: null as EvmLayer | null },
    })
    await waitFor(() => expect(result.current.accounts[0]?.address).toBe(frontier))

    rerender({ layer: 'revive' })
    await waitFor(() => expect(result.current.accounts[0]?.address).toBe(revive))
    expect(store().layout.groups.find((g) => g.name === 'Hot')?.accounts).toEqual([revive])
    expect(store().layout.groups.find((g) => g.id === UNGROUPED_ID)?.accounts).toEqual([])
  })

  it('unhides a forgotten EVM account on explicit connect and rekeys across Frontier to revive', async () => {
    const mm = fakeEvmWallet(
      { uuid: 'evm-4', name: 'MetaMask', rdns: 'io.metamask.test4' },
      [H160],
    )
    const frontier = frontierAccount(H160)
    const revive = reviveAccount(H160)

    const { result, rerender } = renderHook(({ layer }: { layer: EvmLayer }) => useAccounts(layer), {
      initialProps: { layer: 'frontier' as EvmLayer },
    })
    await act(() => result.current.connectEvmWallet(mm.wallet))
    await waitFor(() => expect(result.current.accounts[0]?.address).toBe(frontier))

    act(() => store().forgetAccount(frontier))
    await waitFor(() => expect(result.current.accounts).toHaveLength(0))

    await act(() => result.current.connectEvmWallet(mm.wallet))
    await waitFor(() => expect(result.current.accounts).toHaveLength(1))

    act(() => {
      store().addGroup('Hot')
      const hotId = store().layout.groups.find((g) => g.name === 'Hot')!.id
      store().moveAccount(frontier, hotId, 0)
      store().renameAccount(frontier, 'Trading')
    })

    rerender({ layer: 'revive' })
    await waitFor(() => expect(result.current.accounts[0]?.address).toBe(revive))
    expect(result.current.accounts[0]?.name).toBe('Trading')
    expect(store().layout.groups.find((g) => g.name === 'Hot')?.accounts).toEqual([revive])
  })
})
