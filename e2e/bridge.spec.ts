import { expect, test, type Page } from '@playwright/test'

const SENDER = '0x1234567890abcdef1234567890abcdef12345678'
const SENDER_2 = '0x9e4c2b1f7a3d5e6f8091a2b3c4d5e6f708192a3b'
const RECIPIENT = '0xc72c05f9A8605F69a05c4F88C386454FC9522778'
const NUMEN_BRIDGE = '0x0cd52bf83734f86bf3c1e74b702a816001299e96'
const BASE_TOKEN = '0xc947c4c1aa52d1651cee45d63c7f08aaa140adf3'
const ALICE = 'nu7SVAyQhPoGBJfFg7di66oYTV2KVBBeCw3Gt9qTRE2zpSUyb'
const BOB_DERIVED = '0x41dccbd49b26c50d34355ed86ff0fa9e489d1e01'
const UNSEEN = 'nu3oNksEGXV3Tsr4sBeRUpcfA5zYp4VvZ7t9uKVPMAe2UCo98'
const UNSEEN_DERIVED = '0x2c53fc945bed8aab1e8da3f22ecca96cd45f8c57'
const TX_N2B = `0x${'aa'.repeat(32)}`
const TX_B2N = `0x${'bb'.repeat(32)}`
const ICON = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="%237084ff"/></svg>'

interface WalletStubSpec {
  uuid: string
  name: string
  rdns: string
  sender: string
  chainId?: string
  connected?: boolean
  switchNeedsAdd?: boolean
}

interface StubOptions {
  chainId?: string
  connected?: boolean
  baseTokenWei?: string
  baseEthWei?: string
  switchNeedsAdd?: boolean
  mockChain?: string | null
  wallets?: WalletStubSpec[]
}

async function setupBridge(page: Page, options: StubOptions = {}) {
  const {
    chainId = '0x7d1a',
    connected = true,
    baseTokenWei = (350n * 10n ** 18n).toString(16),
    baseEthWei = (5n * 10n ** 15n).toString(16),
    switchNeedsAdd = false,
    mockChain = '32026',
    wallets = [
      {
        uuid: '11111111-1111-1111-1111-111111111111',
        name: 'MetaMask',
        rdns: 'io.metamask',
        sender: SENDER,
        chainId,
        connected,
        switchNeedsAdd,
      },
    ],
  } = options

  await page.addInitScript(
    ({ baseTokenWei, baseEthWei, mockChain, wallets, txN2b, txB2n, icon }) => {
      if (mockChain !== null) {
        localStorage.setItem('numen-mock-chain', mockChain)
        localStorage.setItem('numen-mock-evm', 'revive')
      }

      const calls: Array<{ rdns: string; method: string; params?: unknown }> = []

      const details = wallets.map((spec) => {
        let currentChain = spec.chainId ?? '0x7d1a'
        let accounts = spec.connected === false ? [] : [spec.sender]
        let addedBase = !spec.switchNeedsAdd
        const listeners = new Map<string, Set<(...args: unknown[]) => void>>()

        const emit = (event: string, payload: unknown) => {
          for (const fn of listeners.get(event) ?? []) fn(payload)
        }

        return {
          info: { uuid: spec.uuid, name: spec.name, icon, rdns: spec.rdns },
          provider: {
            on(event: string, fn: (...args: unknown[]) => void) {
              const set = listeners.get(event) ?? new Set()
              listeners.set(event, set)
              set.add(fn)
            },
            removeListener(event: string, fn: (...args: unknown[]) => void) {
              listeners.get(event)?.delete(fn)
            },
            async request(args: { method: string; params?: unknown }) {
              calls.push({ rdns: spec.rdns, method: args.method, params: args.params })
              switch (args.method) {
                case 'eth_accounts':
                  return accounts
                case 'eth_requestAccounts':
                  accounts = [spec.sender]
                  emit('accountsChanged', accounts)
                  return accounts
                case 'eth_chainId':
                  return currentChain
                case 'wallet_switchEthereumChain': {
                  const [{ chainId: next }] = args.params as [{ chainId: string }]
                  if (next.toLowerCase() === '0x2105' && !addedBase) {
                    throw Object.assign(new Error('Unrecognized chain'), { code: 4902 })
                  }
                  currentChain = next.toLowerCase()
                  emit('chainChanged', currentChain)
                  return null
                }
                case 'wallet_addEthereumChain': {
                  const [{ chainId: next }] = args.params as [{ chainId: string }]
                  if (next.toLowerCase() === '0x2105') addedBase = true
                  currentChain = next.toLowerCase()
                  emit('chainChanged', currentChain)
                  return null
                }
                case 'wallet_watchAsset':
                  return true
                case 'eth_estimateGas':
                  return '0x30d40'
                case 'eth_gasPrice':
                  return '0x746a528800'
                case 'eth_getBalance':
                  return `0x${baseEthWei}`
                case 'eth_call': {
                  const [{ data }] = args.params as [{ data: string }]
                  if (data === '0x95d89b41') {
                    return `0x${'20'.padStart(64, '0')}${'4'.padStart(64, '0')}${'4e554d4e'.padEnd(64, '0')}`
                  }
                  if (data.startsWith('0x70a08231')) {
                    return `0x${baseTokenWei.padStart(64, '0')}`
                  }
                  if (data.startsWith('0xf2ed8c53')) {
                    return `0x${'0'.repeat(64)}`
                  }
                  return '0x'
                }
                case 'eth_sendTransaction':
                  return currentChain === '0x2105' ? txB2n : txN2b
                default:
                  return null
              }
            },
          },
        }
      })

      Object.assign(window, { __bridgeCalls: calls })
      const announce = () => {
        for (const detail of details) {
          window.dispatchEvent(
            new CustomEvent('eip6963:announceProvider', { detail: Object.freeze(detail) }),
          )
        }
      }
      window.addEventListener('eip6963:requestProvider', announce)
      announce()
    },
    {
      baseTokenWei,
      baseEthWei,
      mockChain,
      wallets,
      txN2b: TX_N2B,
      txB2n: TX_B2N,
      icon: ICON,
    },
  )
  await page.goto('/')
}

const bridgeCalls = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __bridgeCalls: Array<{ rdns: string; method: string; params?: unknown }>
        }
      ).__bridgeCalls,
  )

test('hides the Bridge tab when the connected chain has no bridge route', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('tab', { name: 'Accounts' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Bridge' })).toHaveCount(0)
})

test('shows no-wallet guidance while keeping route contract details visible', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('numen-mock-chain', '32026')
  })
  await page.goto('/')
  await page.getByRole('tab', { name: 'Bridge' }).click()

  await expect(page.getByText('No EVM wallet on this browser.')).toBeVisible()
  await expect(page.getByText('0x0cd5…9e96')).toBeVisible()
  await expect(page.getByText('0xc947…adf3')).toBeVisible()
})

test('bridges NUMN from Numen to a Base address and records explorer links across reload', async ({ page }) => {
  await setupBridge(page)
  await page.getByRole('tab', { name: 'Bridge' }).click()

  await expect(page.getByText('10.00')).toBeVisible()
  await expect(page.getByText(/Exchange deposit addresses will lose funds/)).toBeVisible()

  // Rejects a Numen SS58 address and the bridge contract itself before sending
  const recipient = page.getByLabel('Recipient on Base')
  const amount = page.getByPlaceholder('0.0')
  await recipient.fill(ALICE)
  await amount.fill('50')
  await page.getByRole('button', { name: 'Bridge to Base' }).click()
  await expect(page.getByText(/not a Numen nu… address/)).toBeVisible()

  await recipient.fill(NUMEN_BRIDGE)
  await page.getByRole('button', { name: 'Bridge to Base' }).click()
  await expect(page.getByText(/bridge contract itself/)).toBeVisible()

  // Valid transfer to an arbitrary Base 0x address
  await recipient.fill(RECIPIENT)
  await amount.fill('50')
  await page.getByRole('button', { name: 'Bridge to Base' }).click()
  await expect(page.getByText('MetaMask sent it')).toBeVisible()

  const sent = (await bridgeCalls(page)).find((entry) => entry.method === 'eth_sendTransaction')
  expect(sent).toBeTruthy()
  const [tx] = sent!.params as [{ from: string; to: string; value: string; data: string }]
  expect(tx.from).toBe(SENDER)
  expect(tx.to).toBe(NUMEN_BRIDGE)
  // 50 NUMN + 10 NUMN protocol fee = 60 NUMN
  expect(BigInt(tx.value)).toBe(60n * 10n ** 18n)
  expect(tx.data.startsWith('0x81b4e8b4')).toBe(true)
  expect(tx.data).toContain(RECIPIENT.slice(2).toLowerCase())

  // Session history displays and survives a tab reload
  await expect(page.getByText(/50 tNUMN/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Base', exact: true })).toHaveAttribute(
    'href',
    `https://basescan.org/token/${BASE_TOKEN}?a=${RECIPIENT}`,
  )

  await page.reload()
  await page.getByRole('tab', { name: 'Bridge' }).click()
  await expect(page.getByText(/50 tNUMN/)).toBeVisible()
})

test('blocks bridging to Base when recipient is a Numen-derived 0x (on-chain or local unactivated)', async ({
  page,
}) => {
  await setupBridge(page)

  // Add an unactivated local Numen watch account (not in chain OriginalAccount)
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await page.getByLabel('Watch only').click()
  await page.getByLabel('Name').fill('Vault')
  await page.getByRole('button', { name: 'Address' }).click()
  await page.getByPlaceholder('nu… or 0x…').fill(UNSEEN)
  await page.getByRole('option', { name: /Use this address/ }).click()
  await page.getByRole('button', { name: 'Add', exact: true }).click()

  await page.getByRole('tab', { name: 'Bridge' }).click()
  const recipient = page.getByLabel('Recipient on Base')
  const submit = page.getByRole('button', { name: 'Bridge to Base' })

  // 1. On-chain mapped Numen account (BOB in mock OriginalAccount, not in local wallet)
  await recipient.fill(BOB_DERIVED)
  await expect(
    page.getByText(/This 0x belongs to Numen account nu5sKtu…fKcv and has no key on Base/),
  ).toBeVisible()
  await expect(submit).toBeDisabled()

  // 2. Unactivated local Numen account (Vault, caught locally even without OriginalAccount)
  await recipient.fill(UNSEEN_DERIVED.toUpperCase().replace('0X', '0x'))
  await expect(
    page.getByText(
      /This 0x belongs to your Numen account Vault \(nu3oNks…Co98\) and has no key on Base\. Click Self/,
    ),
  ).toBeVisible()
  await expect(submit).toBeDisabled()

  // Swapping to Base -> Numen clears the Base-only derived block
  await page.getByRole('button', { name: 'Swap direction' }).click()
  await expect(page.getByText(/has no key on Base/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Swap direction' }).click()
  await expect(submit).toBeDisabled()

  // Clicking Self replaces the derived 0x with the real EVM wallet address and unblocks
  await page.getByRole('button', { name: 'Self' }).click()
  await expect(recipient).toHaveValue(SENDER)
  await expect(submit).toBeEnabled()

  expect((await bridgeCalls(page)).some((entry) => entry.method === 'eth_sendTransaction')).toBe(false)
})

test('switches EVM wallet on Bridge, updates sender and routes the transaction to the picked wallet', async ({
  page,
}) => {
  await setupBridge(page, {
    wallets: [
      { uuid: 'u-1', name: 'MetaMask', rdns: 'io.metamask', sender: SENDER },
      { uuid: 'u-2', name: 'Rabby Wallet', rdns: 'io.rabby', sender: SENDER_2 },
    ],
  })
  await page.getByRole('tab', { name: 'Bridge' }).click()

  await expect(page.getByText('0x1234…5678')).toBeVisible()
  await page.getByRole('combobox', { name: 'Signer' }).click()
  await page.getByRole('option', { name: 'Rabby Wallet' }).click()

  await expect(page.getByText('0x9e4c…2a3b')).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Signer' })).toContainText('Rabby Wallet')
  await expect(page.getByText('Rabby Wallet on Numen Local')).toBeVisible()

  await page.getByLabel('Recipient on Base').fill(RECIPIENT)
  await page.getByPlaceholder('0.0').fill('25')
  await page.getByRole('button', { name: 'Bridge to Base' }).click()
  await expect(page.getByText('Rabby Wallet sent it')).toBeVisible()

  const sent = (await bridgeCalls(page)).find((entry) => entry.method === 'eth_sendTransaction')
  expect(sent?.rdns).toBe('io.rabby')
  const [tx] = sent!.params as [{ from: string }]
  expect(tx.from).toBe(SENDER_2)
})

test('opens Base in the wallet (adding on 4902) and bridges synthetic NUMN back to Numen', async ({
  page,
}) => {
  await setupBridge(page, { chainId: '0x7d1a', switchNeedsAdd: true })
  await page.getByRole('tab', { name: 'Bridge' }).click()

  await page.getByRole('button', { name: 'Swap direction' }).click()
  await expect(page.getByText('Add Base to view balance')).toBeVisible()
  await expect(page.getByText('Needs Base')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Use Base' })).toBeVisible()

  await page.getByRole('button', { name: 'Use Base' }).click()
  await expect(page.getByText('holds 350.0000 NUMN')).toBeVisible()

  await page.getByRole('button', { name: 'Self' }).click()
  await expect(page.getByLabel('Recipient on Numen Local')).toHaveValue(SENDER)

  await page.getByPlaceholder('0.0').fill('120')
  await page.getByRole('button', { name: 'Bridge to Numen Local' }).click()
  await expect(page.getByText('MetaMask sent it')).toBeVisible()

  const calls = await bridgeCalls(page)
  expect(calls.some((entry) => entry.method === 'wallet_addEthereumChain')).toBe(true)
  const sent = calls.find((entry) => entry.method === 'eth_sendTransaction')
  const [tx] = sent!.params as [{ from: string; to: string; value?: string; data: string }]
  expect(tx.to).toBe(BASE_TOKEN)
  expect(tx.value).toBeUndefined()
  expect(tx.data.startsWith('0x81b4e8b4')).toBe(true)
})

test('imports Base NUMN into the selected wallet using the on-chain symbol via wallet_watchAsset', async ({
  page,
}) => {
  await setupBridge(page)
  await page.getByRole('tab', { name: 'Bridge' }).click()

  await page.getByRole('button', { name: /Import Base/ }).click()
  await expect(page.getByText('NUMN added to MetaMask on Base')).toBeVisible()

  const watched = (await bridgeCalls(page)).find((entry) => entry.method === 'wallet_watchAsset')
  expect(watched?.params).toEqual({
    type: 'ERC20',
    options: {
      address: BASE_TOKEN,
      symbol: 'NUMN',
      decimals: 18,
    },
  })
})

test('renders cleanly with no horizontal or card overflow on mobile', async ({ browser }) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  const page = await ctx.newPage()
  await setupBridge(page)
  await page.getByRole('tab', { name: 'Bridge' }).click()
  await expect(page.getByRole('button', { name: 'Bridge to Base' })).toBeVisible()

  const metrics = await page.evaluate(() => {
    const innerWidth = window.innerWidth
    const scrollWidth = document.documentElement.scrollWidth
    const cardOverflows: string[] = []
    for (const card of document.querySelectorAll('[data-slot="card"]')) {
      const cr = card.getBoundingClientRect()
      for (const el of card.querySelectorAll('*')) {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.right > cr.right + 1.5) {
          cardOverflows.push(`${el.tagName}:${Math.round(r.right)}>${Math.round(cr.right)}`)
        }
      }
    }
    return { innerWidth, scrollWidth, cardOverflows }
  })

  expect(metrics.innerWidth).toBe(390)
  expect(metrics.scrollWidth).toBe(390)
  expect(metrics.cardOverflows).toEqual([])
  await ctx.close()
})
