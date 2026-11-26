import { afterEach, describe, expect, it, vi } from 'vitest'
import { isEvmAddress } from '@/lib/address'
import {
  baseToken,
  baseTokenHolder,
  baseTx,
  BRIDGES,
  defaultNetwork,
  explorerAccount,
  explorerAddress,
  explorerToken,
  explorerTx,
  NETWORKS,
  siteOf,
  TOKENS,
} from './config'

const ALICE = 'nu7SVAyQhPoGBJfFg7di66oYTV2KVBBeCw3Gt9qTRE2zpSUyb'

describe('the explorer link', () => {
  it('points at the account page of the network in use', () => {
    expect(explorerAccount(NETWORKS.mainnet, ALICE)).toBe(
      `https://explorer.numen-network.org/account/${ALICE}`,
    )
    expect(explorerAccount(NETWORKS.testnet, ALICE)).toBe(
      `https://testnet.explorer.numen-network.org/account/${ALICE}`,
    )
  })

  it('points at the token page of the network in use', () => {
    const token = '0xa1795b3c6f74866c7def1df390f9e2e403dca2e9'
    expect(explorerToken(NETWORKS.mainnet, token)).toBe(
      `https://explorer.numen-network.org/token/${token}`,
    )
  })

  it('leaves no network without one', () => {
    for (const network of Object.values(NETWORKS)) {
      expect(network.explorer).toMatch(/^https?:\/\//)
      expect(network.explorer.endsWith('/')).toBe(false)
    }
  })
})

describe('the network a deployment opens on', () => {
  const servedFrom = (hostname: string) => vi.stubGlobal('location', { hostname })

  afterEach(() => vi.unstubAllGlobals())

  it('follows the host the wallet was served from', () => {
    servedFrom('wallet.numen-network.org')
    expect(defaultNetwork()).toBe('mainnet')

    servedFrom('testnet.wallet.numen-network.org')
    expect(defaultNetwork()).toBe('testnet')
  })

  it('falls to the local node anywhere else', () => {
    servedFrom('localhost')
    expect(defaultNetwork()).toBe('local')

    servedFrom('wallet-preview.pages.dev')
    expect(defaultNetwork()).toBe('local')
  })
})

describe('the network behind an identity site', () => {
  it('names the shipped network that uses it and the host serving it', () => {
    expect(siteOf(NETWORKS.mainnet.identitySite)).toEqual({
      id: 'mainnet',
      host: 'wallet.numen-network.org',
    })
    expect(siteOf(NETWORKS.testnet.identitySite)).toEqual({
      id: 'testnet',
      host: 'testnet.wallet.numen-network.org',
    })
  })

  it('names nothing for a site no shipped network uses', () => {
    expect(siteOf('https://id.example.org')).toBeUndefined()
  })
})

describe('the tokens the wallet shows', () => {
  const tokens = Object.values(TOKENS).flat()

  it('names each contract in lowercase, since every lookup compares lowercase', () => {
    for (const { address } of tokens) {
      expect(isEvmAddress(address)).toBe(true)
      expect(address).toBe(address.toLowerCase())
    }
  })
})

describe('the bridge routes the wallet ships', () => {
  it('stores every bridge contract in lowercase and every endpoint as clean https', () => {
    for (const [chainId, route] of Object.entries(BRIDGES)) {
      expect(route.numenDomain).toBe(Number(chainId))
      expect(isEvmAddress(route.numenBridge)).toBe(true)
      expect(route.numenBridge).toBe(route.numenBridge.toLowerCase())
      expect(isEvmAddress(route.base.token)).toBe(true)
      expect(route.base.token).toBe(route.base.token.toLowerCase())
      expect(route.base.explorer).toMatch(/^https:\/\//)
      expect(route.base.explorer.endsWith('/')).toBe(false)
      expect(route.base.rpcUrls.length).toBeGreaterThan(0)
      for (const rpc of route.base.rpcUrls) {
        expect(rpc).toMatch(/^https:\/\//)
      }
    }
  })

  it('builds explorer links for Numen EVM pages and BaseScan pages', () => {
    const mainnet = BRIDGES[32026]!
    const txHash = `0x${'ab'.repeat(32)}`
    const holder = '0x9a1f82c3e4b71d6f2014c8b532a9014db62e3c82'

    expect(explorerAddress(NETWORKS.mainnet, mainnet.numenBridge)).toBe(
      `https://explorer.numen-network.org/address/${mainnet.numenBridge}`,
    )
    expect(explorerTx(NETWORKS.mainnet, txHash)).toBe(
      `https://explorer.numen-network.org/tx/${txHash}`,
    )
    expect(baseTx(mainnet.base, txHash)).toBe(`https://basescan.org/tx/${txHash}`)
    expect(baseToken(mainnet.base)).toBe(`https://basescan.org/token/${mainnet.base.token}`)
    expect(baseTokenHolder(mainnet.base, holder)).toBe(
      `https://basescan.org/token/${mainnet.base.token}?a=${holder}`,
    )
  })
})
