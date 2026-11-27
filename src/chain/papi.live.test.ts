// @vitest-environment node
/**
 * Runs against a node rather than the mock, which is the only way to know that a
 * call encodes the way the runtime decodes it. Start one and run `pnpm test:live`.
 *
 *   numen --dev --tmp --miner <ss58> --node-miner 1
 *
 * A pallet-revive runtime answers eth_call only through eth-rpc, so a node on
 * one also takes `--eth-rpc <url>` with eth-rpc from the same release beside it.
 * The suite reads the runtime version and runs the half that matches it.
 *
 * No account clears the identity standard until a registrar has judged it.
 * The --dev genesis seats Alice as registrar 0, and she signs everything here
 * anyway, so the suite judges its own identities.
 *
 * The dev preset seeds several GRANDPA authorities and one node holds one key,
 * so nothing ever finalizes. Submit resolves at finality, which leaves a watch
 * open behind every call, and enough open watches pin more blocks than the node
 * keeps. Start a node that has not been running long, and give a stretch of the
 * suite its own client rather than adding calls to one that has done many.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Keyring } from '@polkadot/keyring'
import { hexToU8a, u8aToHex as toHex } from '@polkadot/util'
import {
  blake2AsHex,
  cryptoWaitReady,
  encodeAddress,
  encodeMultiAddress,
  randomAsU8a,
} from '@polkadot/util-crypto'
import { numen } from '@polkadot-api/descriptors'
import { Binary, createClient, Enum } from 'polkadot-api'
import { getTxCreator } from 'polkadot-api/tx-creator'
import { getWsProvider } from 'polkadot-api/ws'
import {
  fallbackAccount,
  frontierAccount,
  publicKeyOf,
  reviveAccount,
  toNumenAddress,
} from '@/lib/address'
import type { WalletAccount } from '@/signing/types'
import { NETWORKS, SS58_PREFIX, UNIT } from './config'
import { dumpBytes, metadataDump, remarkBytes, type Motion } from './governance'
import { depositFor, EMPTY_IDENTITY, isQualified, labelOf } from './identity'
import { createPapiRepository } from './papi'
import {
  batched,
  lockedOf,
  transferableOf,
  type AccountBalance,
  type ChainRepository,
  type EvmLayer,
  type Operation,
} from './types'
import { nextBoundary } from './validator'
import { scheduleOver } from './vesting'

/**
 * A dev node never finalizes, so PAPI pins every block on the unfinalized fork
 * and one left running long enough stops answering. Point this at a fresh one
 * rather than restarting whatever is on the default port.
 */
const RPC = process.env.NUMEN_RPC ?? NETWORKS.local.rpc

const repository = createPapiRepository({ ...NETWORKS.local, rpc: RPC })
const raw = createClient(getWsProvider(RPC))
let alice: WalletAccount

/** The raw client, for the two calls the wallet itself never makes. */
const api = raw.getTypedApi(numen)

// One field a single byte, since PAPI's codec takes Raw1 as a bare number and
// a hex string there is refused
const info = {
  ...EMPTY_IDENTITY,
  display: 'Alice',
  email: 'alice@numen-network.org',
  github: 'a',
  x: '@alice',
  telegram: '@alice_numen',
}

/**
 * Resolves once the call is in a best block, since one dev node cannot finalize.
 * A call the chain refuses has to come back as what it said rather than as a
 * timeout, or every failure reads the same.
 */
const send = (operation: Operation) =>
  new Promise<void>((resolve, reject) => {
    repository.submit(alice, operation, (progress) => {
      if (progress.stage === 'inBlock') resolve()
    }).catch(reject)
    setTimeout(() => reject(new Error(`${operation.kind} never made it into a block`)), 90_000)
  })

/** Calls the wallet has no business making, which prime makes here instead. */
const asPrime = (tx: ReturnType<typeof api.tx.Validator.set_stake_exempt>) =>
  new Promise<void>((resolve, reject) => {
    const sub = tx.createSubmitAndWatch(alice.signer).subscribe({
      next(event) {
        if (event.type === 'inBestBlock') {
          sub.unsubscribe()
          resolve()
        }
      },
      error: reject,
    })
  })

/** The hash of the block mined on top of a given one. */
const blockAfter = async (parent: string) => {
  let arrive!: (hash: string) => void
  const child = new Promise<string>((resolve) => (arrive = resolve))
  const sub = raw.blocks$.subscribe((block) => {
    if (block.parent === parent) arrive(block.hash)
  })
  const hash = await child
  sub.unsubscribe()
  return hash
}

beforeAll(async () => {
  await cryptoWaitReady()
  const pair = new Keyring({ type: 'sr25519' }).addFromUri('//Alice')
  alice = {
    // The chain hands every address back in Numen's prefix, so the wallet holds
    // it that way and comparisons are against the same string
    address: toNumenAddress(pair.address),
    label: 'Alice',
    source: 'keystore',
    signer: getTxCreator(pair.publicKey, 'Sr25519', (input) => pair.sign(input)),
  }

  const [seat] = await repository.registrars()
  expect(seat, 'genesis seats Alice as registrar 0').toMatchObject({
    index: 0,
    account: alice.address,
  })
}, 200_000)

describe('identity', () => {
  it('writes one the chain reads back whole', { timeout: 200_000 }, async () => {
    await send({ kind: 'registerIdentity', info, registrar: null })

    const registration = (await repository.standingOf(alice.address)).own
    const { identityBasicDeposit, identityByteDeposit } = await repository.facts()
    expect(registration?.info).toEqual(info)
    expect(registration?.deposit).toBe(depositFor(info, identityBasicDeposit, identityByteDeposit))
  })

  // Two calls in one signature, so nobody pays a deposit for an identity that no
  // registrar was ever asked about
  it('registers and asks in one go', { timeout: 200_000 }, async () => {
    const [registrar] = await repository.registrars()
    expect(registrar).toBeDefined()

    await send({
      kind: 'registerIdentity',
      info,
      registrar: { index: registrar!.index, maxFee: UNIT },
    })

    expect((await repository.standingOf(alice.address)).own?.judgements).toEqual([
      { registrar: 0, judgement: 'FeePaid', fee: 0n },
    ])
    await send({ kind: 'cancelJudgement', registrar: 0 })
  })

  it('charges less for the pair than for the two apart', async () => {
    const both = await repository.estimateFee(alice.address, {
      kind: 'registerIdentity',
      info,
      registrar: { index: 0, maxFee: UNIT },
    })
    const apart =
      (await repository.estimateFee(alice.address, {
        kind: 'registerIdentity',
        info,
        registrar: null,
      })) +
      (await repository.estimateFee(alice.address, {
        kind: 'requestJudgement',
        registrar: 0,
        maxFee: UNIT,
      }))

    expect(both).toBeLessThan(apart)
  })

  it('asks a registrar and reads the request back', { timeout: 200_000 }, async () => {
    const registrars = await repository.registrars()
    expect(registrars[0]?.index).toBe(0)

    await send({ kind: 'requestJudgement', registrar: 0, maxFee: UNIT })
    expect((await repository.standingOf(alice.address)).own?.judgements).toEqual([
      { registrar: 0, judgement: 'FeePaid', fee: 0n },
    ])

    await send({ kind: 'cancelJudgement', registrar: 0 })
    expect((await repository.standingOf(alice.address)).own?.judgements).toEqual([])
  })

  // What the two lines under the registrar box in the dialog are built on
  it('keeps a paid request across an edit', { timeout: 300_000 }, async () => {
    await send({
      kind: 'registerIdentity',
      info,
      registrar: { index: 0, maxFee: UNIT },
    })
    expect((await repository.standingOf(alice.address)).own?.judgements).toEqual([
      { registrar: 0, judgement: 'FeePaid', fee: 0n },
    ])

    // Nobody asked again, and the request is still there
    await send({
      kind: 'registerIdentity',
      info: { ...info, display: 'Alicia' },
      registrar: null,
    })
    const after = (await repository.standingOf(alice.address)).own
    expect(after?.info.display).toBe('Alicia')
    expect(after?.judgements).toEqual([{ registrar: 0, judgement: 'FeePaid', fee: 0n }])

    await send({ kind: 'cancelJudgement', registrar: 0 })
  })

  /**
   * The registrar's own call. The chain hashes the identity the verdict names
   * and turns the call down if what it holds hashes to anything else, so this
   * proves the wallet hashes the same bytes the runtime does.
   */
  it('records a verdict against the identity it was given for', { timeout: 200_000 }, async () => {
    await send({ kind: 'registerIdentity', info, registrar: null })
    await send({
      kind: 'provideJudgement',
      registrar: 0,
      target: alice.address,
      judgement: 'KnownGood',
      info,
    })

    const after = (await repository.standingOf(alice.address)).own
    expect(after?.judgements).toEqual([{ registrar: 0, judgement: 'KnownGood' }])

    // A verdict on anything but what the chain holds is the case that matters
    await expect(
      send({
        kind: 'provideJudgement',
        registrar: 0,
        target: alice.address,
        judgement: 'Reasonable',
        info: { ...info, display: 'Somebody else' },
      }),
    ).rejects.toThrow('Identity: JudgementForDifferentIdentity')

    await send({ kind: 'clearIdentity' })
  })

  it('prices every identity call through the runtime', async () => {
    const calls: Operation[] = [
      { kind: 'registerIdentity', info, registrar: null },
      { kind: 'clearIdentity' },
      { kind: 'requestJudgement', registrar: 0, maxFee: UNIT },
      { kind: 'cancelJudgement', registrar: 0 },
    ]

    for (const call of calls) {
      expect(await repository.estimateFee(alice.address, call)).toBeGreaterThan(0n)
    }
  })
})

describe('vesting', () => {
  it('grants a schedule the chain reads back whole', { timeout: 200_000 }, async () => {
    const bob = toNumenAddress(new Keyring({ type: 'sr25519' }).addFromUri('//Bob').address)
    // Whatever an earlier run left, since a grant only ever adds to the list
    const { schedules: held } = await repository.vesting(bob)
    const { blockSeconds } = await repository.facts()
    const schedule = scheduleOver(100n * UNIT, 30, 1_000, blockSeconds)

    await send({ kind: 'vestedTransfer', to: bob, schedule })

    const after = await repository.vesting(bob)
    expect(after.schedules).toEqual([...held, schedule])
    // The lock is picked out by its id, and a wrong id reads as no lock at all
    expect(after.lock).toBeGreaterThan(0n)
  })

  it('releases a schedule on behalf of another account', { timeout: 200_000 }, async () => {
    const bob = toNumenAddress(new Keyring({ type: 'sr25519' }).addFromUri('//Bob').address)
    // Alice holds no schedule, so the call only lands if the chain reads Bob's
    await expect(send({ kind: 'vestOther', target: bob })).resolves.toBeUndefined()
  })

  it('prices the release call, which the granter never signs', async () => {
    expect(await repository.estimateFee(alice.address, { kind: 'vest' })).toBeGreaterThan(0n)
  })

  /**
   * A refused call is the one place the wallet reads something back out of the
   * runtime rather than writing into it, and a pallet name on its own says
   * which one turned it down without saying what for.
   */
  it('says which pallet refused a call and what it refused it for', { timeout: 200_000 }, async () => {
    // Alice grants rather than receives, so she has nothing to release
    await expect(send({ kind: 'vest' })).rejects.toThrow('Vesting: NotVesting')
  })
})

describe('balances', () => {
  it('counts every lock the chain holds as locked', async () => {
    let stop: (() => void) | undefined
    const held = await new Promise<AccountBalance>((resolve) => {
      stop = repository.subscribeBalance(alice.address, resolve)
    })
    stop?.()

    const locks = await api.query.Balances.Locks.getValue(alice.address)
    const biggest = locks.reduce((most, lock) => (lock.amount > most ? lock.amount : most), 0n)

    expect(lockedOf(held)).toBeGreaterThanOrEqual(biggest)
    const { existentialDeposit } = await repository.facts()
    expect(held.transferable).toBe(
      transferableOf(held.free, held.reserved, held.frozen, existentialDeposit),
    )
  })

  // Two sends where the second leaves before the first is in a block. The
  // second one's nonce has to count the pending first or it goes out stale.
  it('lands two transfers fired back to back', { timeout: 200_000 }, async () => {
    const bob = toNumenAddress(new Keyring({ type: 'sr25519' }).addFromUri('//Bob').address)

    const inBlock = (operation: Operation, onBroadcast?: () => void) =>
      new Promise<void>((resolve, reject) => {
        repository.submit(alice, operation, (progress) => {
          if (progress.stage === 'broadcast') onBroadcast?.()
          if (progress.stage === 'inBlock') resolve()
        }).catch(reject)
        setTimeout(() => reject(new Error(`${operation.kind} never made it into a block`)), 90_000)
      })

    let out!: () => void
    const firstIsOut = new Promise<void>((resolve) => (out = resolve))
    const first = inBlock({ kind: 'transfer', to: bob, amount: UNIT }, out)
    await firstIsOut
    const second = inBlock({ kind: 'transfer', to: bob, amount: 2n * UNIT })
    await Promise.all([first, second])
  })
})

describe('governance', () => {
  it('reads the track table the runtime carries', async () => {
    const tracks = await repository.tracks()
    const { spenders } = await repository.facts()

    // Two independent chain reads of the same table have to name the same tracks
    expect(tracks.map((track) => track.id)).toEqual(
      expect.arrayContaining(spenders.map((spender) => spender.track)),
    )
    for (const track of tracks) {
      // A name that decodes wrong keeps its NUL padding or comes back empty
      expect(track.name).toMatch(/^[ -~]+$/)
      expect(track.origin).toMatch(/^[A-Z][A-Za-z]*$/)
      expect(track.decisionDeposit > 0n).toBe(true)
      expect(['linear', 'reciprocal']).toContain(track.approvalCurve.kind)
      expect(['linear', 'reciprocal']).toContain(track.supportCurve.kind)
    }
  })

  it('reads what opening a referendum holds, which no track changes', async () => {
    const { submissionDeposit } = await repository.facts()

    expect(submissionDeposit).toBeGreaterThan(0n)
  })

  it('carries the evm facts the EVM wallet flow builds on', async () => {
    const { symbol, evmChainId, balancesErc20 } = await repository.facts()

    expect(symbol).toMatch(/\S/)
    expect(evmChainId).toBeGreaterThan(0)
    expect(balancesErc20).toMatch(/^0x[0-9a-f]{40}$/)
  })

  it('derives the treasury account the chain deactivates', { timeout: 60_000 }, async () => {
    const { treasury, existentialDeposit } = await repository.facts()

    // Treasury deactivates the pot in on_initialize and records it in
    // Deactivated, so the record at a block is the pot its parent closed on.
    // The block's own fee share lands after the hook and only counts in the
    // next one. Under pallet-revive, InactiveIssuance also holds EDs minted
    // for new EVM accounts, so it runs ahead of the pot.
    const opened = await raw.getFinalizedBlock()
    const account = await api.query.System.Account.getValue(treasury, { at: opened.hash })
    const closed = await blockAfter(opened.hash)
    const deactivated = await api.query.Treasury.Deactivated.getValue({ at: closed })

    // The pot is the treasury's balance bar what keeps the account alive. Get
    // the derivation wrong and the address names an empty account holding nothing
    expect(account.data.free).toBeGreaterThan(0n)
    expect(deactivated).toBe(account.data.free - existentialDeposit)
  })

  it('measures support against issuance that leaves the treasury out', async () => {
    const active = await repository.activeIssuance()
    const total = await api.query.Balances.TotalIssuance.getValue({ at: 'best' })

    expect(active).toBeGreaterThan(0n)
    expect(active).toBeLessThan(total)
  })

  /**
   * Every one of these is a shape written by hand against the pallet source,
   * and an entry that does not exist or a key of the wrong arity throws rather
   * than coming back empty. A chain with none of them still proves that much.
   */
  it('reads every map the wallet asks for', async () => {
    expect(await repository.spends()).toEqual([])
    expect(await repository.settled()).toEqual([])
    expect(await repository.bounties()).toEqual([])
    expect(await repository.childBounties()).toEqual([])
    expect(await repository.pending([alice.address])).toEqual([])
    expect(await repository.vesting(alice.address)).toEqual({ schedules: [], lock: 0n })
    expect(await repository.subsOf(alice.address)).toEqual({ deposit: 0n, list: [] })
    expect(await repository.usernameAuthorities()).toEqual([])
  })

  it('reads the longest suffix a username authority may be given', async () => {
    expect((await repository.facts()).maxSuffixLength).toBeGreaterThan(0)
  })

  it('opens a referendum, votes on it, and takes the vote back', { timeout: 400_000 }, async () => {
    // Only a checked identity may open one, and only prime may check it
    await send({ kind: 'registerIdentity', info, registrar: null })
    // The judgement names the identity by the hash of what was registered, so
    // this has to encode the same info rather than a copy of it that can drift
    const encoded = await api.tx.Identity.set_identity({
      info: {
        display: Binary.fromText(info.display),
        avatar: Binary.fromText(info.avatar),
        bio: Binary.fromText(info.bio),
        web: Binary.fromText(info.web),
        email: Binary.fromText(info.email),
        github: Binary.fromText(info.github),
        matrix: Binary.fromText(info.matrix),
        x: Binary.fromText(info.x),
        telegram: Binary.fromText(info.telegram),
        discord: Binary.fromText(info.discord),
      },
    }).getEncodedData()

    await send({ kind: 'requestJudgement', registrar: 0, maxFee: UNIT })
    await asPrime(
      api.tx.Identity.provide_judgement({
        reg_index: 0,
        target: Enum('Id', alice.address),
        judgement: Enum('Reasonable'),
        identity: blake2AsHex(encoded.slice(2), 256),
      }),
    )
    expect(isQualified(await repository.standingOf(alice.address))).toBe(true)

    const before = await repository.referenda()
    // The metadata goes up as a preimage keyed by its own hash, so a suite that
    // proposed the same words twice would be turned down with AlreadyNoted
    const words = `The suite needs one and the chain keeps it beside the title. ${Date.now()}`
    await send({
      kind: 'propose',
      track: 30,
      motion: {
        kind: 'spend',
        payouts: [{ amount: 1_000n * UNIT, beneficiary: alice.address, validFrom: null }],
      },
      title: 'Pay Alice a thousand',
      description: words,
    })

    const opened = (await repository.referenda()).filter(
      (referendum) => !before.some((old) => old.index === referendum.index),
    )
    const referendum = opened[0]
    expect(referendum).toBeDefined()
    expect(referendum?.track).toBe(30)
    expect(referendum?.state).toBe('preparing')
    // Noted as a preimage, named by set_metadata, and read back through both
    expect(referendum?.title).toBe('Pay Alice a thousand')
    expect(referendum?.description).toBe(words)
    // One payout fits inline, so the runtime's own metadata reads it back
    expect(referendum?.proposal).toEqual({
      kind: 'spend',
      spends: [{ amount: 1_000n * UNIT, beneficiary: alice.address, validFrom: null }],
    })

    // The title went up as a preimage the proposer is paying for
    const noted = await repository.preimages([alice.address])
    expect(noted.length).toBeGreaterThan(0)
    expect(noted[0]?.who).toBe(alice.address)
    expect(noted[0]?.amount).toBeGreaterThan(0n)

    const index = referendum!.index
    await send({ kind: 'decisionDeposit', poll: index })
    expect((await repository.referenda()).find((entry) => entry.index === index)?.decisionDeposit).toBe(
      100n * UNIT,
    )

    await send({
      kind: 'vote',
      poll: index,
      ballot: { kind: 'aye', conviction: 'Locked2x', amount: 5_000n * UNIT },
    })

    const voted = (await repository.referenda()).find((entry) => entry.index === index)
    // Two convictions on five thousand, counted once for support
    expect(voted?.tally?.ayes).toBe(10_000n * UNIT)
    expect(voted?.tally?.support).toBe(5_000n * UNIT)

    const locks = await repository.locks(alice.address)
    // The vote it is holding, which is what the release dialog takes back
    expect(locks.find((lock) => lock.track === 30)).toMatchObject({
      amount: 5_000n * UNIT,
      votes: [{ poll: index, side: 'aye', amount: 5_000n * UNIT, outcome: { kind: 'running' } }],
    })
    // Still counting, so a delegation on that track has to wait for it
    expect(await repository.votingFor(alice.address)).toContainEqual({
      track: 30,
      kind: 'voting',
      ongoing: [index],
      ended: [],
    })

    await send({ kind: 'removeVote', track: 30, poll: index })
    expect(
      (await repository.locks(alice.address)).find((lock) => lock.track === 30)?.votes,
    ).toEqual([])

    // Three payouts run past what Referenda takes inline, so this one has to go
    // up as a preimage and come back through the preimage store
    const staged = `Three payments against milestones. ${Date.now()}`
    // The proposal is a preimage too, so a suite that asks for the same payouts
    // twice is turned down with AlreadyNoted
    const mark = Date.now() % 1_000_000
    const beforeStaged = await repository.referenda()
    await send({
      kind: 'propose',
      track: 30,
      motion: {
        kind: 'spend',
        payouts: [
          { amount: 300n * UNIT, beneficiary: alice.address, validFrom: null },
          { amount: 300n * UNIT, beneficiary: alice.address, validFrom: 10_000_000 + mark },
          { amount: 400n * UNIT, beneficiary: alice.address, validFrom: 20_000_000 + mark },
        ],
      },
      title: 'Pay Alice in three',
      description: staged,
    })

    const instalments = (await repository.referenda()).find(
      (referendum) => !beforeStaged.some((old) => old.index === referendum.index),
    )
    expect(instalments?.title).toBe('Pay Alice in three')
    expect(instalments?.proposal).toEqual({
      kind: 'spend',
      spends: [
        { amount: 300n * UNIT, beneficiary: alice.address, validFrom: null },
        { amount: 300n * UNIT, beneficiary: alice.address, validFrom: 10_000_000 + mark },
        { amount: 400n * UNIT, beneficiary: alice.address, validFrom: 20_000_000 + mark },
      ],
    })
  })

  /**
   * The chain works the track out from the origin, so landing on the track
   * asked for is what proves the origin read off the track's name.
   */
  it('opens a referendum on every other track the dialog offers', { timeout: 400_000 }, async () => {
    const tracks = await repository.tracks()
    const on = (origin: string) => tracks.find((track) => track.origin === origin)!.id
    const [running] = await repository.referenda()
    expect(running).toBeDefined()

    const motions: [string, Motion, string][] = [
      ['ReferendumCanceller', { kind: 'cancel', poll: running!.index }, 'Referenda.cancel'],
      ['ReferendumKiller', { kind: 'kill', poll: running!.index }, 'Referenda.kill'],
      ['IdentityAdmin', { kind: 'addRegistrar', account: alice.address }, 'Identity.add_registrar'],
      ['IdentityAdmin', { kind: 'removeRegistrar', registrar: 0 }, 'Identity.remove_registrar'],
      [
        'IdentityAdmin',
        { kind: 'addUsernameAuthority', authority: alice.address, suffix: 'numen', allocation: 10 },
        'Identity.add_username_authority',
      ],
      [
        'IdentityAdmin',
        { kind: 'removeUsernameAuthority', authority: alice.address, suffix: 'numen' },
        'Identity.remove_username_authority',
      ],
    ]

    for (const [origin, motion, label] of motions) {
      const before = await repository.referenda()
      // The title goes up as a preimage, and the chain turns the same bytes down twice
      await send({
        kind: 'propose',
        track: on(origin),
        motion,
        title: `${label} ${Date.now()}`,
        description: '',
      })

      const opened = (await repository.referenda()).find(
        (referendum) => !before.some((old) => old.index === referendum.index),
      )
      expect(opened?.track).toBe(on(origin))
      expect(opened?.proposal).toEqual({ kind: 'other', label })
    }
  })

  /**
   * The copy is noted as a preimage however short it is, so what the dialog
   * quotes is the text twice over, once as metadata and once inside the call.
   */
  it('copies the text of a wish into its call', { timeout: 400_000 }, async () => {
    const wish = (await repository.tracks()).find((track) => track.origin === 'WishForChange')!.id
    const { preimageBaseDeposit, preimageByteDeposit } = await repository.facts()

    for (const description of ['', `Say what the network should do. ${'x'.repeat(200)}`]) {
      const title = `A wish ${Date.now()}`
      const text = metadataDump(title, description)
      const before = await repository.referenda()
      await send({ kind: 'propose', track: wish, motion: { kind: 'remark', text }, title, description })

      const opened = (await repository.referenda()).find(
        (referendum) => !before.some((old) => old.index === referendum.index),
      )
      expect(opened?.track).toBe(wish)
      expect(opened?.proposal).toEqual({ kind: 'other', label: 'System.remark' })

      const call = await api.tx.System.remark({ remark: new TextEncoder().encode(text) }).getEncodedData()
      const length = remarkBytes(dumpBytes(text))
      const copy = (await repository.preimages([alice.address])).find(
        (held) => held.hash === blake2AsHex(call, 256),
      )
      expect(copy?.len).toBe(length)
      expect(copy?.amount).toBe(preimageBaseDeposit + BigInt(length) * preimageByteDeposit)
    }
  })

  it('prices every governance call through the runtime', async () => {
    const calls: Operation[] = [
      {
        kind: 'propose',
        track: 31,
        motion: { kind: 'spend', payouts: [{ amount: UNIT, beneficiary: alice.address, validFrom: null }] },
        title: 'A title',
        description: 'A description',
      },
      { kind: 'decisionDeposit', poll: 0 },
      { kind: 'vote', poll: 0, ballot: { kind: 'nay', conviction: 'None', amount: UNIT } },
      { kind: 'vote', poll: 0, ballot: { kind: 'abstain', amount: UNIT } },
      { kind: 'removeVote', track: 0, poll: 0 },
      { kind: 'removeOtherVote', target: alice.address, track: 0, poll: 0 },
      { kind: 'unlock', track: 0, target: alice.address },
    ]

    for (const call of calls) {
      expect(await repository.estimateFee(alice.address, call)).toBeGreaterThan(0n)
    }
  })

  /**
   * Utility takes a decoded call, not an encoded one, so a batch only prices at
   * all if every call in it was built the way the runtime expects.
   */
  it('prices a batch, and asks more for it than for the calls apart', async () => {
    const transfer: Operation = { kind: 'transfer', to: alice.address, amount: UNIT }
    const one = await repository.estimateFee(alice.address, transfer)
    const ten = await repository.estimateFee(alice.address, {
      kind: 'batch',
      calls: Array.from({ length: 10 }, () => transfer),
    })

    expect(ten).toBeGreaterThan(one)
    // And less than paying for ten of them, which is the whole point of it
    expect(ten).toBeLessThan(one * 10n)
  })

  /** Every kind the wallet batches, since each is built through the same path. */
  it('prices a batch of every kind the wallet builds one from', async () => {
    const mixed: Operation[] = [
      { kind: 'batch', calls: [{ kind: 'payout', spend: 0 }, { kind: 'payout', spend: 1 }] },
      {
        kind: 'batch',
        calls: [
          { kind: 'refundDecision', poll: 0 },
          { kind: 'refundSubmission', poll: 1 },
          { kind: 'unnotePreimage', hash: `0x${'11'.repeat(32)}` },
        ],
      },
      {
        kind: 'batch',
        calls: [
          { kind: 'removeVote', track: 0, poll: 0 },
          { kind: 'removeOtherVote', target: alice.address, track: 0, poll: 0 },
          { kind: 'unlock', track: 0, target: alice.address },
        ],
      },
      {
        kind: 'batch',
        calls: [
          { kind: 'vote', poll: 0, ballot: { kind: 'aye', conviction: 'Locked1x', amount: UNIT } },
          { kind: 'vote', poll: 1, ballot: { kind: 'nay', conviction: 'None', amount: UNIT } },
        ],
      },
      {
        kind: 'batch',
        calls: [0, 1, 2].map((track) => ({
          kind: 'delegate',
          delegation: { track, to: alice.address, conviction: 'Locked1x', amount: UNIT },
        })),
      },
    ]

    for (const call of mixed) {
      expect(await repository.estimateFee(alice.address, call)).toBeGreaterThan(0n)
    }
  })

  // Each call weighs as much as the most votes the pallet allows, so nine of
  // them outweigh what one transaction may carry
  it('splits a delegation on every track across transactions the chain takes', async () => {
    const tracks = (await repository.tracks()).map((track) => track.id)
    const calls: Operation[] = tracks.map((track) => ({
      kind: 'delegate',
      delegation: { track, to: alice.address, conviction: 'Locked1x', amount: UNIT },
    }))

    const parts = await repository.split(calls.map((call) => [call]))
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.flat()).toEqual(calls)
  })

  it('keeps taking a delegation back and making it again in one transaction', async () => {
    const tracks = (await repository.tracks()).map((track) => track.id)
    const groups: Operation[][] = tracks.map((track) => [
      { kind: 'undelegate', track },
      { kind: 'delegate', delegation: { track, to: alice.address, conviction: 'Locked1x', amount: UNIT } },
    ])

    const parts = await repository.split(groups)
    expect(parts.length).toBeGreaterThan(1)
    for (const part of parts) {
      expect(part.length % 2).toBe(0)
      expect(groups.some((group) => part[0] === group[0])).toBe(true)
    }
    expect(parts.flat()).toEqual(groups.flat())
  })
})

/**
 * An empty map proves the entry name and the shape of its key. What a value
 * decodes to needs one in it, so these put something there first.
 *
 * They run on a client of their own. A dev chain never finalizes, so the watch
 * behind every call the wallet submits stays open, and enough of them pin more
 * blocks than the node will hold. A fresh client starts that count again.
 */
/** Sends through the given client as whoever is named, and resolves once in a best block. */
const sender =
  (client: ChainRepository) =>
  (operation: Operation, who: WalletAccount = alice) =>
    new Promise<void>((resolve, reject) => {
      client
        .submit(who, operation, (progress) => {
          if (progress.stage === 'inBlock') resolve()
        })
        .catch(reject)
      const late = `${operation.kind} from ${who.label} never made it into a block`
      setTimeout(() => reject(new Error(late)), 90_000)
    })

describe('what the chain hands back once there is something to read', () => {
  const fresh = createPapiRepository({ ...NETWORKS.local, rpc: RPC })
  const put = sender(fresh)

  it('finds a multisig call it started', { timeout: 200_000 }, async () => {
    const bob = toNumenAddress(new Keyring({ type: 'sr25519' }).addFromUri('//Bob').address)
    const multisig = encodeMultiAddress([alice.address, bob], 2, SS58_PREFIX)

    await put({
      kind: 'multisigApprove',
      threshold: 2,
      others: [bob],
      multisig,
      call: { kind: 'transfer', to: bob, amount: UNIT },
    })

    const [waiting] = await fresh.pending([multisig])
    expect(waiting?.multisig).toBe(multisig)
    expect(waiting?.depositor).toBe(alice.address)
    expect(waiting?.approvals).toEqual([alice.address])
    expect(waiting?.deposit).toBeGreaterThan(0n)
    // The timepoint is what every later approval has to name
    expect(waiting?.when.height).toBeGreaterThan(0)

    await put({
      kind: 'multisigCancel',
      threshold: 2,
      others: [bob],
      multisig,
      callHash: waiting!.callHash,
    })
    expect(await fresh.pending([multisig])).toEqual([])
  })

  /**
   * A multisig signs whatever the bytes say, including calls no wallet builds,
   * and a signatory is owed a look at those before signing. The runtime has
   * already decoded them by the time they get here, so this only checks that
   * what it decoded is written down rather than dropped.
   */
  it('writes out a call it has no words of its own for', { timeout: 200_000 }, async () => {
    const code = `0x${'07'.repeat(90_000)}`
    const upgrade = api.tx.System.set_code({ code: Binary.fromHex(code) })
    const hex = toHex(await upgrade.getEncodedData())

    const read = await fresh.readCall(hex)

    expect(read.label).toBe('System.set_code')
    // Nothing the wallet knows how to make, so it says so rather than guessing
    expect(read.operation).toBeNull()
    expect(read.args).toHaveLength(1)
    expect(read.args[0]?.name).toBe('code')
    // The blob itself is no use to a reader, its size and hash are
    expect(read.args[0]?.value).toContain('90,000 bytes')
    expect(read.args[0]?.value).toContain(blake2AsHex(hexToU8a(code), 256))
  })

  it('writes out the arguments of a call it does know, address and all', async () => {
    const bob = toNumenAddress(new Keyring({ type: 'sr25519' }).addFromUri('//Bob').address)
    const forced = api.tx.Balances.force_transfer({
      source: Enum('Id', alice.address),
      dest: Enum('Id', bob),
      value: 5n * UNIT,
    })

    const read = await fresh.readCall(toHex(await forced.getEncodedData()))

    expect(read.label).toBe('Balances.force_transfer')
    expect(read.args.map((arg) => arg.name)).toEqual(['source', 'dest', 'value'])
    expect(read.args[1]?.value).toBe(`Id ${bob}`)
    expect(read.args[2]?.value).toBe((5n * UNIT).toString())
  })

  /** The same reading of a call the wallet built itself, which the log shows. */
  it('names a call it built and writes out what it carries', async () => {
    const bob = toNumenAddress(new Keyring({ type: 'sr25519' }).addFromUri('//Bob').address)

    const call = await fresh.callData({ kind: 'transfer', to: bob, amount: 5n * UNIT })

    expect(call.name).toBe('Balances.transfer_keep_alive')
    expect(call.args.map((arg) => arg.name)).toEqual(['dest', 'value'])
    expect(call.args[0]?.value).toBe(`Id ${bob}`)
    expect(call.args[1]?.value).toBe((5n * UNIT).toString())
  })

  /**
   * The second signature has to name the block the first one landed in. Getting
   * that wrong is not an error the chain reports, it quietly starts a second
   * call beside the first, and neither ever reaches the threshold.
   */
  it('joins a call already going rather than starting another', { timeout: 200_000 }, async () => {
    const pair = new Keyring({ type: 'sr25519' }).addFromUri('//Bob')
    const bobAccount: WalletAccount = {
      address: toNumenAddress(pair.address),
      label: 'Bob',
      source: 'keystore',
      signer: getTxCreator(pair.publicKey, 'Sr25519', (input) => pair.sign(input)),
    }
    const multisig = encodeMultiAddress([alice.address, bobAccount.address], 2, SS58_PREFIX)
    // Something only this run asks for, so an earlier one leaves nothing behind
    const call: Operation = { kind: 'transfer', to: bobAccount.address, amount: BigInt(Date.now()) }

    // Whatever else this multisig already has waiting is none of this test's
    // business, so it works out which entry is the one it just made
    const before = new Set((await fresh.pending([multisig])).map((entry) => entry.callHash))
    await put({ kind: 'multisigApprove', threshold: 2, others: [bobAccount.address], multisig, call })
    const started = (await fresh.pending([multisig])).find((entry) => !before.has(entry.callHash))
    expect(started?.approvals).toEqual([alice.address])

    await put(
      { kind: 'multisigApprove', threshold: 2, others: [alice.address], multisig, call },
      bobAccount,
    )

    // Two of two, so it ran and the pallet cleared the entry rather than
    // leaving a second one waiting beside the first
    const after = await fresh.pending([multisig])
    expect(after.map((entry) => entry.callHash)).not.toContain(started!.callHash)
  })

  it('finds a bounty it proposed, description and all', { timeout: 200_000 }, async () => {
    await put({ kind: 'proposeBounty', value: 5_000n * UNIT, description: 'Port it to mobile' })

    const [bounty] = await fresh.bounties()
    expect(bounty?.description).toBe('Port it to mobile')
    expect(bounty?.proposer).toBe(alice.address)
    expect(bounty?.value).toBe(5_000n * UNIT)
    expect(bounty?.state).toBe('proposed')
    expect(bounty?.curator).toBeNull()
    expect(bounty?.bond).toBeGreaterThan(0n)
  })

  it('finds the subs it set, and names one after its parent', { timeout: 300_000 }, async () => {
    const charlie = toNumenAddress(
      new Keyring({ type: 'sr25519' }).addFromUri('//Charlie').address,
    )
    await put({ kind: 'registerIdentity', info, registrar: null })
    await put({ kind: 'setSubs', subs: [{ address: charlie, name: 'Payouts' }] })

    const subs = await fresh.subsOf(alice.address)
    expect(subs.list).toEqual([{ address: charlie, name: 'Payouts' }])
    expect(subs.deposit).toBe((await fresh.facts()).subAccountDeposit)

    // The other half of the link, which is what the referenda list reads
    const standing = await fresh.standingOf(charlie)
    expect(standing.own).toBeNull()
    expect(standing.sub?.parent).toBe(alice.address)
    expect(standing.sub?.name).toBe('Payouts')
    expect(labelOf(standing)).toBe('Alice/Payouts')

    await put({ kind: 'setSubs', subs: [] })
    expect((await fresh.subsOf(alice.address)).list).toEqual([])
  })

  it('lets a sub reject its parent on its own signature', { timeout: 300_000 }, async () => {
    const pair = new Keyring({ type: 'sr25519' }).addFromUri('//Dave')
    const dave: WalletAccount = {
      address: toNumenAddress(pair.address),
      label: 'Dave',
      source: 'keystore',
      signer: getTxCreator(pair.publicKey, 'Sr25519', (input) => pair.sign(input)),
    }

    await put({ kind: 'registerIdentity', info, registrar: null })
    await put({ kind: 'setSubs', subs: [{ address: dave.address, name: 'Payouts' }] })
    expect((await fresh.standingOf(dave.address)).sub?.parent).toBe(alice.address)

    await put({ kind: 'quitSub' }, dave)

    // Nobody asked the parent, and the list it signed is one shorter for it
    expect((await fresh.standingOf(dave.address)).sub).toBeNull()
    expect((await fresh.subsOf(alice.address)).list).toEqual([])
  })
})

/**
 * Every track in one go outweighs a transaction, so the chain takes it in parts.
 * Ferdie does it because nobody else here votes as him, and a vote on a track
 * would refuse the delegation.
 */
describe('delegation on every track', () => {
  const fresh = createPapiRepository({ ...NETWORKS.local, rpc: RPC })
  const put = sender(fresh)
  const pair = new Keyring({ type: 'sr25519' }).addFromUri('//Ferdie')
  const ferdie: WalletAccount = {
    address: toNumenAddress(pair.address),
    label: 'Ferdie',
    source: 'keystore',
    signer: getTxCreator(pair.publicKey, 'Sr25519', (input) => pair.sign(input)),
  }

  it('lands each part the chain splits it into, both ways', { timeout: 300_000 }, async () => {
    const tracks = (await fresh.tracks()).map((track) => track.id)
    const delegating = await fresh.split(
      tracks.map((track) => [
        {
          kind: 'delegate',
          delegation: { track, to: alice.address, conviction: 'Locked1x', amount: UNIT },
        },
      ]),
    )
    expect(delegating.length).toBeGreaterThan(1)
    for (const part of delegating) await put(batched(part), ferdie)

    const held = await fresh.votingFor(ferdie.address)
    expect(held.map((entry) => entry.track).sort((one, other) => one - other)).toEqual(tracks)
    expect(held[0]).toMatchObject({
      kind: 'delegating',
      delegation: { to: alice.address, conviction: 'Locked1x', amount: UNIT },
    })

    const ending = await fresh.split(tracks.map((track) => [{ kind: 'undelegate', track }]))
    for (const part of ending) await put(batched(part), ferdie)
    expect(await fresh.votingFor(ferdie.address)).toEqual([])
  })
})

/**
 * Bob takes a seat beside the one validator a dev chain starts with. He holds a
 * fraction of the stake, so prime waives it for him first. That is an
 * invitation, and none of the wallet's business.
 */
describe('validators', () => {
  const fresh = createPapiRepository({ ...NETWORKS.local, rpc: RPC })
  const put = sender(fresh)
  const pair = new Keyring({ type: 'sr25519' }).addFromUri('//Bob')
  const bob: WalletAccount = {
    address: toNumenAddress(pair.address),
    label: 'Bob',
    source: 'keystore',
    signer: getTxCreator(pair.publicKey, 'Sr25519', (input) => pair.sign(input)),
  }

  /** Keys the node generates and keeps, with a proof made out to the owner. */
  const rotate = (owner: string) =>
    raw._request<{ keys: string; proof: string }, [string]>('author_rotateKeysWithOwner', [
      publicKeyOf(owner),
    ])

  /**
   * Joining and leaving have to land in one session. A boundary between them
   * seats Bob beside Alice on the same node a session later. One node casts one
   * GRANDPA vote, so finality stalls until he is gone again.
   */
  const clearOfBoundary = async () => {
    const { sessionPeriod, sessionOffset } = await fresh.facts()
    for (;;) {
      const height = await api.query.System.Number.getValue({ at: 'best' })
      if (nextBoundary(height, sessionPeriod, sessionOffset) - height > 8) return
      await new Promise((resolve) => setTimeout(resolve, 5_000))
    }
  }

  it('reads the one validator a dev chain starts with, exempt and staking nothing', async () => {
    const [set, record, facts] = await Promise.all([
      fresh.validators(),
      fresh.validatorOf(alice.address),
      fresh.facts(),
    ])

    expect(set.sitting).toContain(alice.address)
    expect(set.elected).toContain(alice.address)
    expect(record.lock?.status).toBe('Active')
    expect(record.exempt).toBe(true)
    expect(record.cooldown).toBeNull()
    expect(record.lock?.amount).toBe(0n)
    // Renewals only ever push the expiry further out
    expect(record.lock!.until - record.lock!.since).toBeGreaterThanOrEqual(facts.validatorLockPeriod)
    // She sits, so there is a heartbeat to ask about either way
    expect(typeof record.heartbeat).toBe('boolean')
    expect(facts.validatorStake).toBeGreaterThan(0n)
    expect(facts.maxValidators).toBeGreaterThan(set.elected.length)
    expect(facts.sessionPeriod).toBeGreaterThan(0)
  })

  it('reads a blob of keys the way the chain stores them, and nothing else', async () => {
    const { keys } = await fresh.validatorOf(alice.address)
    const blob = `${keys!.grandpa}${keys!.imOnline.slice(2)}`

    expect(await fresh.readKeys(blob)).toEqual(keys)
    await expect(fresh.readKeys(blob.slice(0, -2))).rejects.toThrow()
    await expect(fresh.readKeys(`${blob}00`)).rejects.toThrow()
    await expect(fresh.readKeys(blob.slice(2))).rejects.toThrow()
  })

  it('refuses keys the node made out to another account', { timeout: 200_000 }, async () => {
    const { keys, proof } = await rotate(alice.address)

    await expect(put({ kind: 'setKeys', keys, proof }, bob)).rejects.toThrow(
      'Session: InvalidProof',
    )
  })

  it('registers keys the node made out to this account', { timeout: 200_000 }, async () => {
    const { keys, proof } = await rotate(bob.address)

    await put({ kind: 'setKeys', keys, proof }, bob)

    expect((await fresh.validatorOf(bob.address)).keys).toEqual(await fresh.readKeys(keys))
  })

  it('joins and leaves once prime has waived the stake', { timeout: 400_000 }, async () => {
    const bobInfo = { ...info, display: 'Bob' }
    await put({ kind: 'registerIdentity', info: bobInfo, registrar: null }, bob)
    await put({
      kind: 'provideJudgement',
      registrar: 0,
      target: bob.address,
      judgement: 'Reasonable',
      info: bobInfo,
    })
    expect(isQualified(await fresh.standingOf(bob.address))).toBe(true)

    await asPrime(api.tx.Validator.set_stake_exempt({ who: bob.address, exempt: true }))
    expect((await fresh.validatorOf(bob.address)).exempt).toBe(true)

    await clearOfBoundary()
    await put({ kind: 'lockStake' }, bob)
    expect((await fresh.validators()).queued).toContain(bob.address)
    const joined = await fresh.validatorOf(bob.address)
    expect(joined.lock?.status).toBe('Active')
    expect(joined.lock?.amount).toBe(0n)

    await put({ kind: 'requestExit' }, bob)
    expect((await fresh.validators()).queued).not.toContain(bob.address)
    expect((await fresh.validatorOf(bob.address)).lock?.status).toBe('ExitRequested')

    await asPrime(api.tx.Validator.set_stake_exempt({ who: bob.address, exempt: false }))
    expect((await fresh.validatorOf(bob.address)).exempt).toBe(false)
  })

  it('prices every validator call through the runtime', async () => {
    const { keys } = await fresh.validatorOf(alice.address)
    const calls: Operation[] = [
      {
        kind: 'setKeys',
        keys: `${keys!.grandpa}${keys!.imOnline.slice(2)}`,
        proof: `0x${'00'.repeat(128)}`,
      },
      { kind: 'lockStake' },
      { kind: 'requestExit' },
    ]

    for (const call of calls) {
      expect(await fresh.estimateFee(bob.address, call)).toBeGreaterThan(0n)
    }
  })
})

/** pallet-revive arrived with 10200 in the release builds the suite runs on. */
const REVIVE =
  (await raw._request<{ specVersion: number }, []>('state_getRuntimeVersion', [])).specVersion >= 10200

const strangerH160 = () => toHex(randomAsU8a(20))

describe('the EVM layer', () => {
  it('is the one the runtime runs', async () => {
    const evm = await new Promise<EvmLayer>((resolve) => {
      const stop = repository.subscribeRuntime((layer) => {
        stop()
        resolve(layer)
      })
    })
    expect(evm).toBe(REVIVE ? 'revive' : 'frontier')
  })
})

describe.skipIf(REVIVE)('the EVM layer under Frontier', () => {
  it('spends an H160 from the account Frontier hashed it to', async () => {
    const h160 = strangerH160()
    expect(await repository.evmAccount(h160)).toBe(frontierAccount(h160))
  })

  it('maps no Numen account to an H160 and leaves nothing to claim', async () => {
    expect(await repository.evmAddressOf(alice.address)).toBeNull()
    expect(await repository.claimable(strangerH160())).toBe(0n)
  })
})

describe.runIf(REVIVE)('the EVM layer under pallet-revive', () => {
  it('maps an H160 and an account the way ReviveApi does', async () => {
    const h160 = await api.apis.ReviveApi.address(alice.address)
    expect(await repository.evmAddressOf(alice.address)).toBe(h160)
    expect(await repository.evmAccount(h160)).toBe(alice.address)

    const stranger = strangerH160()
    expect(await repository.evmAccount(stranger)).toBe(await api.apis.ReviveApi.account_id(stranger))
  })

  it('gives no H160 to an account the chain has never seen', async () => {
    expect(await repository.evmAddressOf(encodeAddress(randomAsU8a(32), SS58_PREFIX))).toBeNull()
  })

  it('claims what Frontier left for an H160 without a signature', { timeout: 200_000 }, async () => {
    const h160 = strangerH160()
    await send({ kind: 'transfer', to: frontierAccount(h160), amount: 5n * UNIT })
    expect(await repository.claimable(h160)).toBe(5n * UNIT)

    await new Promise<void>((resolve, reject) => {
      repository
        .claim(h160, (progress) => {
          if (progress.stage === 'inBlock') resolve()
        })
        .catch(reject)
      setTimeout(() => reject(new Error('The claim never made it into a block')), 90_000)
    })

    const moved = await api.query.System.Account.getValue(reviveAccount(h160), { at: 'best' })
    expect(moved.data.free).toBeGreaterThan(4n * UNIT)
    expect(await repository.claimable(h160)).toBe(0n)
  })

  it('offers no claim on a balance that would not cover its fee', { timeout: 200_000 }, async () => {
    const h160 = strangerH160()
    await send({ kind: 'transfer', to: frontierAccount(h160), amount: 1n })
    expect(await repository.claimable(h160)).toBe(0n)
  })

  it('claims what reached an H160 before its mapping, signed by the account', { timeout: 300_000 }, async () => {
    const pair = new Keyring({ type: 'sr25519' }).addFromSeed(randomAsU8a(32))
    const stranger: WalletAccount = {
      address: toNumenAddress(pair.address),
      label: 'Stranger',
      source: 'keystore',
      signer: getTxCreator(pair.publicKey, 'Sr25519', (input) => pair.sign(input)),
    }
    // Paid at its H160 before the chain has seen it, so the funds land in the fallback account
    await send({ kind: 'transfer', to: fallbackAccount(stranger.address), amount: 5n * UNIT })
    await send({ kind: 'transfer', to: stranger.address, amount: UNIT })
    expect(await repository.evmAddressOf(stranger.address)).not.toBeNull()
    expect(await repository.stranded(stranger.address)).toBe(5n * UNIT)

    await new Promise<void>((resolve, reject) => {
      repository
        .submit(stranger, { kind: 'claimFallback', to: stranger.address }, (progress) => {
          if (progress.stage === 'inBlock') resolve()
        })
        .catch(reject)
      setTimeout(() => reject(new Error('The claim never made it into a block')), 90_000)
    })

    const claimed = await api.query.System.Account.getValue(stranger.address, { at: 'best' })
    expect(claimed.data.free).toBeGreaterThan(5n * UNIT)
    expect(await repository.stranded(stranger.address)).toBe(0n)
  })

  it('finds the coin facade among the contracts and reads it over eth_call', { timeout: 60_000 }, async () => {
    const { balancesErc20 } = await repository.facts()
    const all = await repository.allTokens()
    expect(all.map((token) => token.address.toLowerCase())).toContain(balancesErc20)
  })

  it('sends a token from a Numen account through Revive.call', { timeout: 200_000 }, async () => {
    const { balancesErc20, symbol } = await repository.facts()
    const to = strangerH160()
    const quote = await repository.quoteTokenTransfer(alice.address, balancesErc20, to, 2n * UNIT)
    expect(quote.limits.refTime).toBeGreaterThan(0n)

    await send({
      kind: 'sendToken',
      token: { address: balancesErc20, symbol, decimals: 18 },
      to,
      amount: 2n * UNIT,
      limits: quote.limits,
    })

    const landed = await api.query.System.Account.getValue(reviveAccount(to), { at: 'best' })
    expect(landed.data.free).toBeGreaterThanOrEqual(2n * UNIT)
  })

  it('refuses a token transfer the contract would revert, with its reason', { timeout: 60_000 }, async () => {
    const { balancesErc20 } = await repository.facts()
    const all = (await api.query.System.Account.getValue(alice.address, { at: 'best' })).data.free
    await expect(
      repository.quoteTokenTransfer(alice.address, balancesErc20, strangerH160(), all * 2n),
    ).rejects.toThrow(/ERC20|refused/)
  })
})
