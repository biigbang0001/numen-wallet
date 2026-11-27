import { expect, test, type Page } from '@playwright/test'
import { expectAddress, fillAddress, pickAddress } from './address'

/** The suite runs on a Frontier mock and again on a pallet-revive one. */
const onRevive = () => test.info().project.name === 'revive'

const ICON = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="%237084ff"/></svg>'

interface StubWalletSpec {
  uuid: string
  name: string
  rdns: string
  accounts?: string[]
  outcome?: 'accept' | 'reject' | 'fail'
}

/** Browser EVM wallets are announced via EIP-6963 so every call can be recorded per wallet. */
async function withEvmWallets(page: Page, specs: StubWalletSpec[]) {
  await page.addInitScript(
    ({ specs, icon }) => {
      const calls: Array<{ rdns: string; method: string; params?: unknown }> = []
      const details = specs.map((spec) => ({
        info: { uuid: spec.uuid, name: spec.name, icon, rdns: spec.rdns },
        provider: {
          on() {},
          removeListener() {},
          request: async (args: { method: string; params?: unknown }) => {
            calls.push({ rdns: spec.rdns, method: args.method, params: args.params })
            if (args.method === 'eth_requestAccounts' || args.method === 'eth_accounts') {
              return spec.accounts ?? ['0x1234567890abcdef1234567890abcdef12345678']
            }
            if (spec.outcome === 'reject') {
              throw Object.assign(new Error('User rejected'), { code: 4001 })
            }
            if (spec.outcome === 'fail') {
              throw new Error('Could not fetch chain ID. Is your RPC URL correct?')
            }
            // Numen Local, so nothing asks the wallet to switch chains
            if (args.method === 'eth_chainId') return '0x4e306'
            if (args.method === 'eth_estimateGas') return '0x6086'
            if (args.method === 'eth_gasPrice') return '0x3b9aca00'
            return null
          },
        },
      }))

      Object.assign(window, { __calls: calls })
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
    { specs, icon: ICON },
  )
  await page.goto('/')
}

async function withEvmWallet(page: Page, outcome: 'accept' | 'reject' | 'fail' = 'accept') {
  await withEvmWallets(page, [
    {
      uuid: '11111111-1111-1111-1111-111111111111',
      name: 'MetaMask',
      rdns: 'io.metamask',
      outcome,
    },
  ])
}

const calls = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __calls: Array<{ rdns: string; method: string; params?: unknown }> })
        .__calls,
  )

const card = (page: Page, name: string) => page.locator('article').filter({ hasText: name })

/** Opens an EVM account card's menu and triggers adding the active network. */
async function addFromCard(
  page: Page,
  cardName = 'MetaMask',
  walletName = cardName,
  networkName?: string,
) {
  await card(page, cardName).getByRole('button', { name: 'Account menu' }).click()
  const label = networkName ? `Add ${networkName} to ${walletName}` : new RegExp(`^Add .* to ${walletName}$`)
  await page.getByRole('menuitem', { name: label }).click()
}

/** Opens Add account -> Browser extension and connects an EVM wallet. */
async function connectEvmExtension(page: Page, walletName?: string) {
  const empty = page.getByRole('button', { name: 'Add account' })
  if (await empty.count()) await empty.first().click()
  else await page.getByRole('button', { name: 'Account', exact: true }).click()

  const dialog = page.getByRole('dialog')
  if (walletName) {
    const picker = dialog.getByRole('combobox', { name: 'Extension' })
    if (await picker.count()) {
      await picker.click()
      await page.getByRole('option', { name: new RegExp(walletName) }).click()
    }
  }
  await dialog.getByRole('button', { name: 'Connect' }).click()
}

/** The accounts the wallet finds already saved when it loads. */
async function watching(
  page: Page,
  entries: Array<{ address: string; evmAddress: string | null; name: string }>,
  options: { evmWallets?: string[]; names?: Record<string, string> } = {},
) {
  await page.evaluate(
    ({ watch, evmWallets, names }) =>
      localStorage.setItem(
        'numen-wallet-v1',
        JSON.stringify({
          groups: [
            {
              id: 'ungrouped',
              name: 'Ungrouped',
              accounts: watch.map((entry) => entry.address),
              collapsed: false,
            },
          ],
          names,
          hidden: [],
          watch,
          extensionConnected: false,
          evmWallets,
        }),
      ),
    { watch: entries, evmWallets: options.evmWallets ?? [], names: options.names ?? {} },
  )
  await page.reload()
}

const VAULT = 'nu32czLMgUWfEXJgQPyWH3AMdjXbaBoqghDwtJbhaJf9UJJ5U'

/** Its public key, which is what the EVM side is handed as the destination. */
const VAULT_KEY = '1111111111111111111111111111111111111111111111111111111111111111'

/** The address the stubbed EVM wallet holds. */
const EVM = '0x1234567890abcdef1234567890abcdef12345678'

/** The account an H160 spends from under Frontier. */
const MIRROR = 'nu2uaQWzSyDzXHrgd78sQL2871qL2LpPU6kHeeb4ETtXfnASg'

/** The account pallet-revive spends EVM from, MIRROR being Frontier's. */
const MIRROR_REVIVE = 'nu347WpTCXVBp91rqygK1XLhSGitvqc2xfSwTD8YAPqyaNtuu'

test('keeps announced EVM wallets out of the header', async ({ page }) => {
  await withEvmWallet(page)
  await expect(page.getByRole('banner').getByRole('button', { name: 'MetaMask' })).toHaveCount(0)
})

test('hands the card wallet the network Numen Wallet is pointed at', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [], { evmWallets: ['io.metamask'] })
  await addFromCard(page, 'MetaMask', 'MetaMask', 'Numen Local')
  await expect(page.getByText('Numen Local added to MetaMask')).toBeVisible()

  const call = (
    (await calls(page)) as unknown as Array<{
      method: string
      params: Array<{
        chainId: string
        chainName: string
        nativeCurrency: { symbol: string; decimals: number }
        rpcUrls: string[]
        blockExplorerUrls: string[]
      }>
    }>
  ).find((entry) => entry.method === 'wallet_addEthereumChain')

  expect(call?.method).toBe('wallet_addEthereumChain')
  expect(parseInt(call!.params[0]!.chainId, 16)).toBe(320262)
  expect(call!.params[0]!.chainName).toBe('Numen Local')
  expect(call!.params[0]!.nativeCurrency).toEqual({
    name: 'Numen Local',
    symbol: 'tNUMN',
    decimals: 18,
  })
  expect(call!.params[0]!.rpcUrls).toEqual(['http://127.0.0.1:9944'])
  expect(call!.params[0]!.blockExplorerUrls).toEqual(['http://127.0.0.1:3000'])
})

test('follows the endpoint picker', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [], { evmWallets: ['io.metamask'] })
  await page.getByRole('combobox', { name: 'RPC endpoint' }).click()
  await page.getByRole('option', { name: 'Numen', exact: true }).click()
  await addFromCard(page, 'MetaMask', 'MetaMask', 'Numen')

  const call = (
    (await calls(page)) as unknown as Array<{
      method: string
      params: Array<{ chainId: string; rpcUrls: string[]; blockExplorerUrls: string[] }>
    }>
  ).find((entry) => entry.method === 'wallet_addEthereumChain')
  // The endpoint follows the picker, the chain id follows whatever chain
  // answers there, which for the mock is the same chain as before
  expect(parseInt(call!.params[0]!.chainId, 16)).toBe(320262)
  expect(call!.params[0]!.rpcUrls).toEqual(['https://rpc.numen-network.org'])
  expect(call!.params[0]!.blockExplorerUrls).toEqual(['https://explorer.numen-network.org'])
})

test('says nothing when the user clicks the prompt away', async ({ page }) => {
  await withEvmWallet(page, 'reject')
  await watching(page, [], { evmWallets: ['io.metamask'] })
  await addFromCard(page)

  // Nothing is announced at all, since walking away is not a failure
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
})

test('repeats the reason the wallet gives for turning the network down', async ({ page }) => {
  await withEvmWallet(page, 'fail')
  await watching(page, [], { evmWallets: ['io.metamask'] })
  await addFromCard(page)

  await expect(page.getByText(/Could not fetch chain ID/)).toBeVisible()
})

test('routes adding the network to the wallet bound to that card', async ({ page }) => {
  await withEvmWallets(page, [
    { uuid: 'u-1', name: 'MetaMask', rdns: 'io.metamask', accounts: [EVM] },
    { uuid: 'u-2', name: 'Rabby Wallet', rdns: 'io.rabby', accounts: [EVM2] },
  ])
  await watching(page, [], { evmWallets: ['io.metamask', 'io.rabby'] })

  await addFromCard(page, 'Rabby Wallet', 'Rabby Wallet', 'Numen Local')
  await expect(page.getByText('Numen Local added to Rabby Wallet')).toBeVisible()

  const added = (await calls(page)).filter((entry) => entry.method === 'wallet_addEthereumChain')
  expect(added).toHaveLength(1)
  expect(added[0]?.rdns).toBe('io.rabby')
})

test('connects an EVM wallet via Browser extension, reconnects on reload, and binds Send to it', async ({
  page,
}) => {
  await withEvmWallets(page, [
    { uuid: 'u-1', name: 'MetaMask', rdns: 'io.metamask', accounts: [EVM] },
    { uuid: 'u-2', name: 'Rabby Wallet', rdns: 'io.rabby', accounts: [EVM2] },
  ])
  await watching(page, [{ address: VAULT, evmAddress: null, name: 'Vault' }])

  await connectEvmExtension(page, 'Rabby Wallet')
  const rabbyCard = card(page, 'Rabby Wallet')
  await expect(rabbyCard).toBeVisible()
  await expect(rabbyCard.getByText('extension', { exact: true })).toBeVisible()
  await expect(rabbyCard.getByRole('button', { name: 'Send' })).toBeEnabled()

  await page.reload()
  await expect(rabbyCard).toBeVisible()

  await rabbyCard.getByRole('button', { name: 'Send' }).click()
  const dialog = page.getByRole('dialog')
  await expectAddress(dialog, 'From', '0x9e4c…2a3b')
  await pickAddress(page, dialog, 'Into', /Vault/)
  await dialog.getByPlaceholder('0.0').fill('1')
  await dialog.getByRole('button', { name: 'Ask Rabby Wallet' }).click()
  await expect(page.getByText('Rabby Wallet is sending it')).toBeVisible()

  const sent = (await calls(page)).find((call) => call.method === 'eth_sendTransaction')
  expect(sent?.rdns).toBe('io.rabby')
})

test('keeps Send disabled on both the card and Token balances for a watched 0x address', async ({
  page,
}) => {
  await withEvmWallet(page)
  await page.getByRole('button', { name: 'Add account' }).first().click()
  const adding = page.getByRole('dialog')
  await adding.getByRole('radio', { name: 'Watch only' }).check()
  await adding.getByLabel('Name').fill('Watched 0x')
  await fillAddress(page, adding, 'Address', EVM)
  await adding.getByRole('button', { name: 'Add', exact: true }).click()

  const watchedCard = card(page, 'Watched 0x')
  await expect(watchedCard.getByText('watch', { exact: true })).toBeVisible()
  await expect(watchedCard.getByRole('button', { name: 'Send' })).toBeDisabled()
  await watchedCard.getByRole('button', { name: 'Account menu' }).click()
  await expect(page.getByRole('menuitem', { name: /^Add .* to MetaMask$/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  const balances = await tokenBalances(page, 'Watched 0x')
  await expect(balances.getByText('Mock Dollar')).toBeVisible()
  await expect(balances.getByRole('button', { name: 'Send mUSD' })).toBeDisabled()
  await expect(balances.getByRole('button', { name: 'Receive mUSD' })).toBeEnabled()
})

test('takes over a watched 0x card in place when its EVM wallet connects', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [{ address: MIRROR, evmAddress: EVM, name: 'Trading' }])

  const trading = card(page, 'Trading')
  await expect(trading.getByText('watch', { exact: true })).toBeVisible()
  await expect(trading.getByRole('button', { name: 'Send' })).toBeDisabled()

  await connectEvmExtension(page)
  await expect(card(page, 'Trading')).toHaveCount(1)
  await expect(trading.getByText('extension', { exact: true })).toBeVisible()
  await expect(trading.getByRole('button', { name: 'Send' })).toBeEnabled()
})

test('asks the EVM wallet for the call that brings funds back', async ({ page }) => {
  await withEvmWallet(page)
  await watching(
    page,
    [{ address: VAULT, evmAddress: null, name: 'Vault' }],
    { evmWallets: ['io.metamask'] },
  )

  await card(page, 'MetaMask').getByRole('button', { name: 'Send' }).click()

  // The card is that address, so From fills itself in
  const dialog = page.getByRole('dialog')
  await expectAddress(dialog, 'From', '0x1234…5678')
  await pickAddress(page, dialog, 'Into', /Vault/)

  await dialog.getByPlaceholder('0.0').fill('1')
  await dialog.getByRole('button', { name: 'Ask MetaMask' }).click()
  await expect(page.getByText('MetaMask is sending it')).toBeVisible()

  const asked = (await calls(page)) as unknown as Array<{
    method: string
    params: Array<{ from: string; to: string; data: string }>
  }>
  const sent = asked.find((call) => call.method === 'eth_sendTransaction')

  // The wallet is already sitting on Numen, so it is never asked to switch
  expect(asked.some((call) => call.method === 'wallet_addEthereumChain')).toBe(false)
  expect(sent!.params[0]!.to).toBe('0x0000000000000000000000000000000000000802')
  expect(sent!.params[0]!.from).toBe(EVM)
  expect(sent!.params[0]!.data).toBe(
    `0x040cf020${VAULT_KEY}${'0de0b6b3a7640000'.padStart(64, '0')}`,
  )
})

test('refuses to bring a balance into the very address holding it', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [], { evmWallets: ['io.metamask'] })

  await card(page, 'MetaMask').getByRole('button', { name: 'Send' }).click()

  const dialog = page.getByRole('dialog')
  await pickAddress(page, dialog, 'Into', /MetaMask/)
  await expect(dialog.getByText('This account is that EVM address')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Ask MetaMask' })).toBeDisabled()

  // Nothing was asked of the wallet beyond which account it holds
  const asked = (await calls(page)) as unknown as Array<{ method: string }>
  expect(asked.every((call) => call.method === 'eth_accounts' || call.method === 'eth_requestAccounts')).toBe(true)
})

test('offers no menu item for what the Send button already does', async ({ page }) => {
  await withEvmWallet(page)
  await watching(
    page,
    [{ address: VAULT, evmAddress: null, name: 'Vault' }],
    { evmWallets: ['io.metamask'] },
  )

  for (const name of ['MetaMask', 'Vault']) {
    await card(page, name).getByRole('button', { name: 'Account menu' }).click()
    await expect(page.getByRole('menuitem', { name: 'Rename this account' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Send from EVM' })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'Token balances' })).toHaveCount(0)
    await page.keyboard.press('Escape')
  }
})

/** The mock chain's token on six decimals. */
const MUSD = '0x5fbdb2315678afecb367f032d93f642f64180aa3'

/** A second address the first stub wallet does not hold, for a token to land on. */
const EVM2 = '0x9e4c2b1f7a3d5e6f8091a2b3c4d5e6f708192a3b'
const MIRROR2 = 'nu5JDu2uZr7yS4ujGYsSBrHghTHzYcKRspQiXBqgJnTgLB9LQ'

/** Opens Send on the card and switches the dialog over to a token. */
async function sendingToken(page: Page, name: string, token: RegExp) {
  await card(page, name).getByRole('button', { name: 'Send' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: 'Token' }).click()
  await page.getByRole('option', { name: token }).click()
  return dialog
}

/** An address the mock chain credits with neither of its tokens. */
const BARE = '0x5a1e7f3c9b2d4e6f8a0b1c2d3e4f5a6b7c8d0009'
const BARE_MIRROR = 'nu4CxPqtTtXohWLqjKxB6eSjHcbeFKccK2zvawcjc4m36z5aa'

const tokenBalances = async (page: Page, name: string) => {
  await card(page, name).getByRole('button', { name: 'Tokens' }).click()
  return page.getByRole('dialog')
}

test('lists what an EVM address holds in a dialog, not on its card', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [{ address: MIRROR, evmAddress: EVM, name: 'Mirror' }])

  await expect(card(page, 'Mirror').getByText('mUSD')).toHaveCount(0)

  const dialog = await tokenBalances(page, 'Mirror')
  await expect(dialog.getByText('Mock Dollar')).toBeVisible()
  await expect(dialog.locator('img[src$="/wtmr.svg"]')).toHaveCount(2)
  await expect(dialog.getByText('525.694')).toBeVisible()
  await expect(dialog.getByText('1,866.8')).toBeVisible()
  await expect(dialog.getByRole('link', { name: 'View on the explorer' }).first()).toHaveAttribute(
    'href',
    `http://127.0.0.1:3000/token/${MUSD}`,
  )
})

test('says so when an EVM address holds none of the tokens', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [{ address: BARE_MIRROR, evmAddress: BARE, name: 'Bare' }])

  const dialog = await tokenBalances(page, 'Bare')
  await expect(dialog.getByText('Bare holds none of the tokens the wallet shows.')).toBeVisible()
})

/** On the mock chain but off its list, so it only shows once imported. */
const GOLD = '0x9fe46736679d2d9a65f0992f2272de9f3c7fa6e0'

test('turns on a token the wallet does not list and keeps it for every account', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [
    { address: MIRROR, evmAddress: EVM, name: 'Mirror' },
    { address: BARE_MIRROR, evmAddress: BARE, name: 'Bare' },
  ])

  const dialog = await tokenBalances(page, 'Mirror')
  await expect(dialog.getByText('Mock Gold')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Manage tokens' }).click()
  await dialog.getByRole('switch', { name: 'Show mGLD' }).click()
  await expect(dialog.getByRole('switch', { name: 'Show mGLD' })).toBeChecked()
  await dialog.getByRole('button', { name: 'Done' }).click()

  await expect(dialog.getByText('Mock Gold')).toBeVisible()
  await expect(dialog.getByText('Imported')).toBeVisible()

  await page.reload()
  await expect((await tokenBalances(page, 'Bare')).getByText('Mock Gold')).toBeVisible()
  await page.keyboard.press('Escape')

  const again = await tokenBalances(page, 'Mirror')
  await again.getByRole('button', { name: 'Manage tokens' }).click()
  await again.getByRole('switch', { name: 'Show mGLD' }).click()
  await again.getByRole('button', { name: 'Done' }).click()
  await expect(again.getByText('Mock Dollar')).toBeVisible()
  await expect(again.getByText('Mock Gold')).toHaveCount(0)
})

test('lists every token on chain and narrows it by search and by what is on', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [{ address: BARE_MIRROR, evmAddress: BARE, name: 'Bare' }])

  const dialog = await tokenBalances(page, 'Bare')
  await dialog.getByRole('button', { name: 'Manage tokens' }).click()
  const rows = dialog.getByRole('listitem')
  const box = dialog.getByPlaceholder('Symbol, name or 0x address')

  await expect(rows).toHaveCount(12)
  await expect(rows.filter({ hasText: 'mUSD' }).getByText('Listed')).toBeVisible()
  await expect(rows.filter({ hasText: 'mUSD' }).getByRole('switch')).toHaveCount(0)

  await box.fill('gold')
  await expect(rows).toHaveCount(1)
  await box.fill(GOLD.toUpperCase().replace('0X', '0x'))
  await expect(rows).toHaveText(/mGLD/)
  await box.fill(`0x${'ab'.repeat(20)}`)
  await expect(dialog.getByText('No tokens match.')).toBeVisible()
  await box.fill('')

  await dialog.getByLabel('Turned on only').click()
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'mGLD' })).toHaveCount(0)
  await dialog.getByLabel('Turned on only').click()

  await dialog.getByRole('switch', { name: 'Show mGLD' }).click()
  await dialog.getByLabel('Turned on only').click()
  await expect(rows).toHaveCount(3)
  await dialog.getByRole('switch', { name: 'Show mGLD' }).click()
  await expect(rows).toHaveCount(2)
})

test('scrolls the token list inside the dialog and never sideways', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [{ address: BARE_MIRROR, evmAddress: BARE, name: 'Bare' }])

  const dialog = await tokenBalances(page, 'Bare')
  await dialog.getByRole('button', { name: 'Manage tokens' }).click()
  const list = dialog.getByRole('list')
  await expect(dialog.getByRole('listitem')).toHaveCount(12)

  const size = await list.evaluate((el) => ({
    wide: el.scrollWidth - el.clientWidth,
    tall: el.scrollHeight - el.clientHeight,
  }))
  expect(size.wide).toBe(0)
  expect(size.tall).toBeGreaterThan(0)

  await dialog.getByRole('listitem').last().scrollIntoViewIfNeeded()
  await expect(dialog.getByPlaceholder('Symbol, name or 0x address')).toBeInViewport()
  await expect(dialog.getByText('Only turn on contracts you trust.')).toBeInViewport()
})

test('treats a token the wallet lists as listed even after an import', async ({ page }) => {
  await withEvmWallet(page)
  await page.evaluate((token) => {
    localStorage.setItem('numen-wallet-tokens-v1', JSON.stringify({ local: [token] }))
  }, MUSD)
  await watching(page, [{ address: MIRROR, evmAddress: EVM, name: 'Mirror' }])

  const dialog = await tokenBalances(page, 'Mirror')
  await expect(dialog.getByText('Mock Dollar')).toBeVisible()
  await expect(dialog.getByText('Imported')).toHaveCount(0)
})

test("opens Send with the row's token already picked", async ({ page }) => {
  await withEvmWallet(page)
  await watching(
    page,
    [{ address: MIRROR2, evmAddress: EVM2, name: 'Cold' }],
    { evmWallets: ['io.metamask'] },
  )

  await (await tokenBalances(page, 'MetaMask')).getByRole('button', { name: 'Send mUSD' }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox', { name: 'Token' })).toContainText('mUSD, Mock Dollar')
  await pickAddress(page, dialog, 'To', /Cold/)
  await dialog.getByPlaceholder('0.0').fill('2')
  await dialog.getByRole('button', { name: 'Ask MetaMask' }).click()
  await expect(page.getByText('MetaMask is sending it')).toBeVisible()

  const asked = (await calls(page)) as unknown as Array<{
    method: string
    params: Array<{ to: string; data: string }>
  }>
  const sent = asked.find((call) => call.method === 'eth_sendTransaction')
  expect(sent!.params[0]!.to).toBe(MUSD)
  expect(sent!.params[0]!.data.endsWith((2_000_000).toString(16).padStart(64, '0'))).toBe(true)
  await expect(page.getByRole('dialog', { name: 'Token balances' })).toBeVisible()
})

test('keeps token balances open under a dialog opened from one of its rows', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [], { evmWallets: ['io.metamask'] })
  const balances = page.getByRole('dialog', { name: 'Token balances' })
  // A mark on the node itself, which a dialog opened afresh would not carry
  const kept = page.locator('[data-kept]')

  await tokenBalances(page, 'MetaMask')
  await balances.evaluate((node) => node.setAttribute('data-kept', ''))

  await balances.getByRole('button', { name: 'Send mUSD' }).click()
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Token' })).toBeVisible()
  await expect(kept).toHaveCount(1)
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(balances).toBeVisible()
  await expect(kept).toHaveCount(1)

  await balances.getByRole('button', { name: 'Receive mUSD' }).click()
  await expect(page.getByRole('dialog', { name: 'Receive mUSD' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(balances).toBeVisible()
  await expect(kept).toHaveCount(1)

  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await card(page, 'MetaMask').getByRole('button', { name: 'Receive' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('opens Receive with only the EVM address for a token', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [{ address: MIRROR, evmAddress: EVM, name: 'Mirror' }])

  await (await tokenBalances(page, 'Mirror')).getByRole('button', { name: 'Receive mUSD' }).click()

  const dialog = page.getByRole('dialog', { name: 'Receive mUSD' })
  await expect(dialog.getByText('EVM address')).toBeVisible()
  await expect(dialog.getByText(EVM)).toBeVisible()
  await expect(dialog.getByText('Numen address')).toHaveCount(0)
})

test('keeps token balances off a Numen account under Frontier', async ({ page }) => {
  test.skip(onRevive(), 'pallet-revive gives a Numen account an H160 to hold tokens with')
  await withEvmWallet(page)
  await watching(page, [{ address: VAULT, evmAddress: null, name: 'Vault' }])

  await expect(card(page, 'Vault').getByRole('button', { name: 'Receive' })).toBeVisible()
  await expect(card(page, 'Vault').getByRole('button', { name: 'Tokens' })).toHaveCount(0)
})

const PASSWORD = 'correct horse battery'

/** An account the mock chain has never seen, with funds waiting at its H160. */
const UNSEEN = 'nu3oNksEGXV3Tsr4sBeRUpcfA5zYp4VvZ7t9uKVPMAe2UCo98'

/** Alice, which the mock maps an H160 to, so tokens can sit with her. */
async function importAlice(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Add account' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: 'From seed' }).check()
  await dialog
    .getByLabel('Seed', { exact: true })
    .fill('bottom drive obey lake curtain smoke basket hold race lonely fit walk//Alice')
  await dialog.getByLabel('Name').fill('Alice')
  await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await dialog.getByLabel('Repeat password').fill(PASSWORD)
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(card(page, 'Alice')).toBeVisible()
}

test('sends a token from a Numen account, signed like any other call', async ({ page }) => {
  test.skip(!onRevive(), 'Frontier gives a Numen account no H160 to hold tokens with')
  await importAlice(page)

  const balances = await tokenBalances(page, 'Alice')
  const row = balances.getByRole('listitem').filter({ hasText: 'mUSD' })
  const before = await row.locator('.font-mono.font-semibold').textContent()
  await balances.getByRole('button', { name: 'Send mUSD' }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Send mUSD' })).toBeVisible()
  await dialog.getByRole('button', { name: 'To', exact: true }).click()
  await page.getByPlaceholder('0x…').fill(BARE)
  await page.getByText('Use this address').click()
  await dialog.getByPlaceholder('0.0').fill('1')
  // The recipient has never held mUSD, so the contract starts a balance for it
  await expect(dialog.getByText(/0\.002000 tNUMN storage deposit/)).toBeVisible()
  await dialog.getByLabel('Password').fill(PASSWORD)
  await dialog.getByRole('button', { name: 'Sign and send' }).click()
  await expect(page.getByText('Token transfer confirmed')).toBeVisible()

  // The list stayed open under the Send dialog, so the new balance shows in it
  await expect(
    page
      .getByRole('dialog', { name: 'Token balances' })
      .getByRole('listitem')
      .filter({ hasText: 'mUSD' })
      .locator('.font-mono.font-semibold'),
  ).not.toHaveText(before ?? '')
})

test('opens token balances on a Numen account the chain maps an H160 to', async ({ page }) => {
  test.skip(!onRevive(), 'Frontier gives a Numen account no H160 to hold tokens with')
  await withEvmWallet(page)
  await watching(page, [{ address: VAULT, evmAddress: null, name: 'Vault' }])

  const dialog = await tokenBalances(page, 'Vault')
  await expect(dialog.getByRole('heading', { name: 'Token balances' })).toBeVisible()
  await expect(dialog.getByText('0x484d…f816')).toBeVisible()
})

test('offers what an EVM address holds in its Send dialog', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [], { evmWallets: ['io.metamask'] })

  await card(page, 'MetaMask').getByRole('button', { name: 'Send' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: 'Token' }).click()
  await expect(page.getByRole('option', { name: 'tNUMN' })).toBeVisible()
  await expect(page.getByRole('option', { name: 'wMOCK, Wrapped Mock' })).toBeVisible()
  await page.getByRole('option', { name: 'mUSD, Mock Dollar' }).click()

  await expect(dialog.getByText('holds 525.694 mUSD')).toBeVisible()
})

test('asks the EVM wallet for a token transfer to the contract', async ({ page }) => {
  await withEvmWallet(page)
  await watching(
    page,
    [{ address: MIRROR2, evmAddress: EVM2, name: 'Cold' }],
    { evmWallets: ['io.metamask'] },
  )

  const dialog = await sendingToken(page, 'MetaMask', /mUSD/)
  await pickAddress(page, dialog, 'To', /Cold/)
  await dialog.getByPlaceholder('0.0').fill('1.5')
  await dialog.getByRole('button', { name: 'Ask MetaMask' }).click()
  await expect(page.getByText('MetaMask is sending it')).toBeVisible()

  const asked = (await calls(page)) as unknown as Array<{
    method: string
    params: Array<{ from: string; to: string; data: string }>
  }>
  const sent = asked.find((call) => call.method === 'eth_sendTransaction')

  // Six decimals, so one and a half is 1,500,000 of the smallest unit
  expect(sent!.params[0]!.from).toBe(EVM)
  expect(sent!.params[0]!.to).toBe(MUSD)
  expect(sent!.params[0]!.data).toBe(
    `0xa9059cbb${EVM2.slice(2).padStart(64, '0')}${(1_500_000).toString(16).padStart(64, '0')}`,
  )
})

test('refuses a Numen address as the place a token goes', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [], { evmWallets: ['io.metamask'] })

  const dialog = await sendingToken(page, 'MetaMask', /mUSD/)
  await dialog.getByRole('button', { name: 'To', exact: true }).click()
  await page.getByPlaceholder('0x…').fill(VAULT)
  await expect(page.getByText('Not an EVM address')).toBeVisible()
  await expect(page.getByText('Use this address')).toHaveCount(0)
})

test('refuses to send a token into its own contract', async ({ page }) => {
  await withEvmWallet(page)
  await watching(page, [], { evmWallets: ['io.metamask'] })

  const dialog = await sendingToken(page, 'MetaMask', /mUSD/)
  await dialog.getByRole('button', { name: 'To', exact: true }).click()
  await page.getByPlaceholder('0x…').fill(MUSD)
  await page.getByText('Use this address').click()
  await dialog.getByPlaceholder('0.0').fill('1')

  await expect(dialog.getByText("That is the token's own contract")).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Ask MetaMask' })).toBeDisabled()
})

test('claims what Frontier left for the address, with nothing for the EVM wallet to sign', async ({ page }) => {
  test.skip(!onRevive(), 'There is nothing to claim before pallet-revive')
  await withEvmWallet(page)
  await watching(page, [{ address: MIRROR, evmAddress: EVM, name: 'Mirror' }])

  const mirror = card(page, 'Mirror')
  await mirror.getByText('You have Frontier tNUMN to claim').hover()
  await expect(page.getByRole('tooltip')).toHaveText('≈39.38K tNUMN from before the EVM upgrade')
  await mirror.getByRole('button', { name: 'Claim' }).click()
  await expect(page.getByText('EVM balance claimed')).toBeVisible()
  await expect(mirror.getByRole('button', { name: 'Claim' })).toHaveCount(0)

  const asked = (await calls(page)) as unknown as Array<{ method: string }>
  expect(asked.some((call) => call.method === 'eth_sendTransaction')).toBe(false)
})

test('claims what reached an H160 before its mapping, signed by the account', async ({ page }) => {
  test.skip(!onRevive(), 'Frontier has no fallback account to claim from')
  await importAlice(page)

  const alice = card(page, 'Alice')
  await expect(alice.getByText('You have tNUMN to claim')).toBeVisible()
  await alice.getByRole('button', { name: 'Claim' }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Claim' })).toBeVisible()
  await expect(dialog.getByText('300 tNUMN')).toBeVisible()
  await dialog.getByLabel('Account password').fill(PASSWORD)
  await dialog.getByRole('button', { name: 'Sign and claim' }).click()

  await expect(page.getByText('Funds claimed')).toBeVisible()
  await expect(alice.getByText('You have tNUMN to claim')).toHaveCount(0)
})

test('keeps the claim shut for an account the chain has not seen', async ({ page }) => {
  test.skip(!onRevive(), 'Frontier has no fallback account to claim from')
  await page.goto('/')
  await watching(page, [{ address: UNSEEN, evmAddress: null, name: 'Unseen' }])

  const unseen = card(page, 'Unseen')
  await expect(unseen.getByText('You have tNUMN to claim')).toBeVisible()
  await expect(unseen.getByRole('button', { name: 'Claim' })).toBeDisabled()
})

test('offers no claim while the chain runs Frontier', async ({ page }) => {
  test.skip(onRevive(), 'The claim is the point under pallet-revive')
  await withEvmWallet(page)
  await watching(page, [{ address: MIRROR, evmAddress: EVM, name: 'Mirror' }])

  await expect(card(page, 'Mirror').getByText('locked')).toBeVisible()
  await expect(card(page, 'Mirror').getByRole('button', { name: 'Claim' })).toHaveCount(0)
})

test('keeps an EVM account its group and name through the upgrade to pallet-revive', async ({ page }) => {
  test.skip(onRevive(), 'This chain has to start on Frontier to be upgraded')
  await withEvmWallet(page)
  await page.evaluate(
    (layout) => localStorage.setItem('numen-wallet-v1', JSON.stringify(layout)),
    {
      groups: [
        { id: 'hot', name: 'Hot', accounts: [MIRROR], collapsed: false },
        { id: 'ungrouped', name: 'Ungrouped', accounts: [], collapsed: false },
      ],
      names: { [MIRROR]: 'Trading' },
      hidden: [],
      watch: [],
      extensionConnected: false,
      evmWallets: ['io.metamask'],
    },
  )
  await page.reload()

  const trading = card(page, 'Trading')
  await expect(trading.getByText('nu2uaQW…nASg')).toBeVisible()
  await expect(trading.getByText('extension', { exact: true })).toBeVisible()

  await page.evaluate(() => window.dispatchEvent(new Event('numen-mock-upgrade')))

  await expect(trading.getByText('nu347Wp…Ntuu')).toBeVisible()
  await expect(trading.getByRole('button', { name: 'Claim' })).toBeVisible()
  const stored = (await page.evaluate(() => JSON.parse(localStorage.getItem('numen-wallet-v1')!))) as {
    groups: Array<{ id: string; accounts: string[] }>
    names: Record<string, string>
    evmWallets: string[]
  }
  expect(stored.groups.find((group) => group.id === 'hot')?.accounts).toEqual([MIRROR_REVIVE])
  expect(stored.names).toEqual({ [MIRROR_REVIVE]: 'Trading' })
  expect(stored.evmWallets).toEqual(['io.metamask'])
})
