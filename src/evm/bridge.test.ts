import { describe, expect, it } from 'vitest'
import { BRIDGES, NETWORKS, UNIT } from '@/chain/config'
import { createMockRepository } from '@/chain/mock'
import { reviveAccount, reviveAddress } from '@/lib/address'
import {
  baseChainParams,
  bridgeRecipientProblem,
  bridgeToBase,
  bridgeToNumen,
  derivedBaseRecipientProblem,
  ensureBase,
  estimateNumenBridgeGas,
  findLocalDerivedOwner,
  maxNumenBridgeable,
  padAddress32,
  quoteGasPaymentCall,
  readBaseState,
  readBridgeFee,
  transferRemoteCall,
  watchBaseToken,
} from './bridge'
import type { EvmWallet } from './wallet'

const MAINNET = BRIDGES[32026]!
const ALICE = 'nu7SVAyQhPoGBJfFg7di66oYTV2KVBBeCw3Gt9qTRE2zpSUyb'
const SENDER = '0x769D423D869b70de443FfBa95ca21D7Dd00eA41F'
const RECIPIENT = '0xc72c05f9A8605F69a05c4F88C386454FC9522778'

describe('Hyperlane warp route ABI encoding', () => {
  it('encodes quoteGasPayment(uint32) and decodes its uint256 answer', () => {
    expect(quoteGasPaymentCall(8453)).toBe(
      `0xf2ed8c53${(8453).toString(16).padStart(64, '0')}`,
    )

    const tenNumn = `0x${(10n * UNIT).toString(16).padStart(64, '0')}`
    expect(readBridgeFee(tenNumn)).toBe(10n * UNIT)
    expect(readBridgeFee(`0x${'0'.repeat(64)}`)).toBe(0n)
  })

  it('encodes transferRemote(uint32,bytes32,uint256) with a 12-byte left-padded H160', () => {
    const call = transferRemoteCall(8453, RECIPIENT, UNIT)

    expect(call).toBe(
      `0x81b4e8b4${(8453).toString(16).padStart(64, '0')}${'0'.repeat(24)}${RECIPIENT.slice(2).toLowerCase()}${UNIT.toString(16).padStart(64, '0')}`,
    )
  })

  it('rejects non-EVM input in padAddress32', () => {
    expect(() => padAddress32(ALICE)).toThrow('Not a valid 0x address')
    expect(() => padAddress32('0x1234')).toThrow('Not a valid 0x address')
  })
})

describe('recipient validation for bridging', () => {
  it('accepts any self-custody 0x address, including the sender itself', () => {
    expect(bridgeRecipientProblem(RECIPIENT, MAINNET)).toBeNull()
    expect(bridgeRecipientProblem(`  ${SENDER}  `, MAINNET)).toBeNull()
  })

  it('rejects empty, SS58, malformed, zero, and bridge contract addresses', () => {
    expect(bridgeRecipientProblem('', MAINNET)).toMatch(/Enter a 0x/)
    expect(bridgeRecipientProblem('   ', MAINNET)).toMatch(/Enter a 0x/)
    expect(bridgeRecipientProblem(ALICE, MAINNET)).toMatch(/nu…/)
    expect(bridgeRecipientProblem('0x1234', MAINNET)).toMatch(/Not a valid 0x/)
    expect(bridgeRecipientProblem(`0x${'00'.repeat(20)}`, MAINNET)).toMatch(/zero address/)
    expect(bridgeRecipientProblem(MAINNET.numenBridge.toUpperCase().replace('0X', '0x'), MAINNET)).toMatch(
      /bridge contract/,
    )
    expect(bridgeRecipientProblem(MAINNET.base.token, MAINNET)).toMatch(/bridge contract/)
  })

  it('matches local Numen accounts by derived H160 while ignoring real EVM accounts', () => {
    const aliceH160 = reviveAddress(ALICE)
    const accounts = [
      { address: reviveAccount(SENDER), name: 'MetaMask', evmAddress: SENDER },
      { address: reviveAccount(RECIPIENT), name: 'Padded watch', evmAddress: null },
      { address: ALICE, name: 'Alice', evmAddress: null },
    ]

    // Case-insensitive match against a Numen Substrate account's derived H160
    expect(findLocalDerivedOwner(aliceH160.toUpperCase().replace('0X', '0x'), accounts)).toEqual({
      address: ALICE,
      name: 'Alice',
    })
    // Real secp256k1 EVM accounts (connected or watched as 0xEE×12 SS58) must never be flagged
    expect(findLocalDerivedOwner(SENDER, accounts)).toBeNull()
    expect(findLocalDerivedOwner(RECIPIENT, accounts)).toBeNull()
  })

  it('blocks bridging to a Base address derived from a Numen Substrate account', () => {
    const aliceH160 = reviveAddress(ALICE)

    expect(derivedBaseRecipientProblem(RECIPIENT, null, 'Base', true)).toBeNull()
    // An H160 resolving to its own 0xEE×12 fallback account is a real EVM key, not derived
    expect(
      derivedBaseRecipientProblem(RECIPIENT, { address: reviveAccount(RECIPIENT) }, 'Base', true),
    ).toBeNull()

    expect(
      derivedBaseRecipientProblem(aliceH160, { address: ALICE, name: 'Alice' }, 'Base', true),
    ).toBe(
      'This 0x belongs to your Numen account Alice (nu7SVAy…SUyb) and has no key on Base. Click Self or use a Base wallet address.',
    )
    expect(
      derivedBaseRecipientProblem(aliceH160, { address: ALICE, name: 'Alice' }, 'Base', false),
    ).toBe(
      'This 0x belongs to your Numen account Alice (nu7SVAy…SUyb) and has no key on Base. Use a Base wallet address.',
    )
    expect(derivedBaseRecipientProblem(aliceH160, { address: ALICE }, 'Base', true)).toBe(
      'This 0x belongs to Numen account nu7SVAy…SUyb and has no key on Base. Use a Base wallet address.',
    )
  })
})

describe('maxNumenBridgeable boundary arithmetic', () => {
  const fee = 10n * UNIT
  const gas = 5n * 10n ** 15n
  const overhead = fee + gas

  it('returns 0 below and exactly at fee + gas, and 1 wei above it', () => {
    expect(maxNumenBridgeable(0n, fee, gas)).toBe(0n)
    expect(maxNumenBridgeable(overhead - 1n, fee, gas)).toBe(0n)
    expect(maxNumenBridgeable(overhead, fee, gas)).toBe(0n)
    expect(maxNumenBridgeable(overhead + 1n, fee, gas)).toBe(1n)
    expect(maxNumenBridgeable(100n * UNIT, fee, gas)).toBe(100n * UNIT - overhead)
  })
})

describe('EVM wallet provider bridge interactions', () => {
  const stubWallet = (
    handler: (args: { method: string; params?: unknown }) => unknown | Promise<unknown>,
  ) => {
    const asked: { method: string; params?: unknown }[] = []
    const wallet: EvmWallet = {
      info: {
        uuid: '11111111-1111-1111-1111-111111111111',
        name: 'Stub Wallet',
        icon: 'data:image/svg+xml,<svg/>',
        rdns: 'io.stub',
      },
      provider: {
        async request(args: { method: string; params?: unknown }) {
          asked.push(args)
          return await handler(args)
        },
      },
    }
    return { wallet, asked }
  }

  it('leaves the wallet alone when already on Base', async () => {
    const { wallet, asked } = stubWallet(({ method }) => (method === 'eth_chainId' ? '0x2105' : null))

    await ensureBase(wallet, MAINNET.base)

    expect(asked.map((entry) => entry.method)).toEqual(['eth_chainId'])
  })

  it('adds Base when wallet_switchEthereumChain reports 4902', async () => {
    const { wallet, asked } = stubWallet(({ method }) => {
      if (method === 'eth_chainId') return '0x7d1a'
      if (method === 'wallet_switchEthereumChain') {
        throw Object.assign(new Error('Unrecognized chain'), {
          data: { originalError: { code: 4902 } },
        })
      }
      return null
    })

    await ensureBase(wallet, MAINNET.base)

    expect(asked.map((entry) => entry.method)).toEqual([
      'eth_chainId',
      'wallet_switchEthereumChain',
      'wallet_addEthereumChain',
    ])
    expect(asked[2]?.params).toEqual([baseChainParams(MAINNET.base)])
  })

  it('does not fall back to wallet_addEthereumChain when the user rejects switching', async () => {
    const { wallet, asked } = stubWallet(({ method }) => {
      if (method === 'eth_chainId') return '0x7d1a'
      if (method === 'wallet_switchEthereumChain') {
        throw Object.assign(new Error('User rejected'), { code: 4001 })
      }
      return null
    })

    await expect(ensureBase(wallet, MAINNET.base)).rejects.toThrow('User rejected')
    expect(asked.some((entry) => entry.method === 'wallet_addEthereumChain')).toBe(false)
  })

  // ABI-encoded string "NUMN"
  const ENCODED_NUMN = `0x${'20'.padStart(64, '0')}${'4'.padStart(64, '0')}${'4e554d4e'.padEnd(64, '0')}`

  it('reads the on-chain symbol on Base before asking the wallet to watch the synthetic token', async () => {
    const { wallet, asked } = stubWallet(({ method, params }) => {
      if (method === 'eth_chainId') return '0x7d1a'
      if (method === 'eth_call') {
        const [{ data }] = params as [{ data: string }]
        if (data === '0x95d89b41') return ENCODED_NUMN
      }
      if (method === 'wallet_watchAsset') return true
      return null
    })

    const symbol = await watchBaseToken(wallet, MAINNET.base)

    expect(symbol).toBe('NUMN')
    expect(asked.map((entry) => entry.method)).toEqual([
      'eth_chainId',
      'wallet_switchEthereumChain',
      'eth_call',
      'wallet_watchAsset',
    ])
    expect(asked[3]?.params).toEqual({
      type: 'ERC20',
      options: {
        address: MAINNET.base.token,
        symbol: 'NUMN',
        decimals: 18,
      },
    })
  })

  it('reads Base token symbol, balance, ETH balance and fee in parallel', async () => {
    const tokenBal = 250n * UNIT
    const ethBal = 15n * 10n ** 14n
    const { wallet } = stubWallet(({ method, params }) => {
      if (method === 'eth_getBalance') return `0x${ethBal.toString(16)}`
      if (method === 'eth_call') {
        const [{ data }] = params as [{ data: string }]
        if (data === '0x95d89b41') return ENCODED_NUMN
        if (data.startsWith('0x70a08231')) return `0x${tokenBal.toString(16).padStart(64, '0')}`
        if (data.startsWith('0xf2ed8c53')) return `0x${'0'.repeat(64)}`
      }
      return null
    })

    const state = await readBaseState(wallet, MAINNET.base, MAINNET.numenDomain, SENDER)

    expect(state).toEqual({ symbol: 'NUMN', tokenBalance: tokenBal, ethBalance: ethBal, fee: 0n })
  })

  it('returns null without prompting a chain switch when estimating Numen gas from another chain', async () => {
    const { wallet, asked } = stubWallet(({ method }) => (method === 'eth_chainId' ? '0x2105' : null))

    const gas = await estimateNumenBridgeGas(wallet, MAINNET, SENDER, RECIPIENT, 10n * UNIT)

    expect(gas).toBeNull()
    expect(asked.map((entry) => entry.method)).toEqual(['eth_chainId'])
  })

  it('adds 20% headroom to Numen gas estimate when the wallet is on Numen', async () => {
    const { wallet } = stubWallet(({ method }) => {
      if (method === 'eth_chainId') return '0x7d1a'
      if (method === 'eth_estimateGas') return '0x186a0' // 100,000
      if (method === 'eth_gasPrice') return '0x746a528800' // 500 gwei
      return null
    })

    const gas = await estimateNumenBridgeGas(wallet, MAINNET, SENDER, RECIPIENT, 10n * UNIT)

    expect(gas).toBe((100_000n * 500_000_000_000n * 12n) / 10n)
  })

  it('sends amount + protocolFee as value when bridging from Numen to Base', async () => {
    const facts = await createMockRepository('revive', 32026).facts()
    const txHash = `0x${'aa'.repeat(32)}`
    const { wallet, asked } = stubWallet(({ method }) => {
      if (method === 'eth_chainId') return '0x7d1a'
      if (method === 'eth_sendTransaction') return txHash
      return null
    })

    const amount = 50n * UNIT
    const fee = 10n * UNIT
    const hash = await bridgeToBase(wallet, NETWORKS.mainnet, facts, MAINNET, SENDER, RECIPIENT, amount, fee)

    expect(hash).toBe(txHash)
    const sent = asked.find((entry) => entry.method === 'eth_sendTransaction')
    expect(sent?.params).toEqual([
      {
        from: SENDER,
        to: MAINNET.numenBridge,
        value: `0x${(amount + fee).toString(16)}`,
        data: transferRemoteCall(8453, RECIPIENT, amount),
      },
    ])
  })

  it('omits value when Base protocol fee is 0 and sends value when non-zero', async () => {
    const txHash = `0x${'bb'.repeat(32)}`
    const { wallet, asked } = stubWallet(({ method }) => {
      if (method === 'eth_chainId') return '0x2105'
      if (method === 'eth_sendTransaction') return txHash
      return null
    })

    const amount = 25n * UNIT
    expect(await bridgeToNumen(wallet, MAINNET, SENDER, RECIPIENT, amount, 0n)).toBe(txHash)
    expect(await bridgeToNumen(wallet, MAINNET, SENDER, RECIPIENT, amount, 1000n)).toBe(txHash)

    const sends = asked.filter((entry) => entry.method === 'eth_sendTransaction')
    expect(sends[0]?.params).toEqual([
      {
        from: SENDER,
        to: MAINNET.base.token,
        data: transferRemoteCall(32026, RECIPIENT, amount),
      },
    ])
    expect(sends[1]?.params).toEqual([
      {
        from: SENDER,
        to: MAINNET.base.token,
        value: '0x3e8',
        data: transferRemoteCall(32026, RECIPIENT, amount),
      },
    ])
  })
})
