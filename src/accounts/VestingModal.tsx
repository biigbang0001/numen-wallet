import { Fragment, type ReactNode } from 'react'
import { useFacts, useHead, useSymbol, useVesting } from '@/chain/queries'
import type { AccountBalance, Operation } from '@/chain/types'
import {
  endsAt,
  perDay,
  releasable,
  scheduleOver,
  stillLocked,
  vestingSplit,
  type ScheduleSplit,
  type Vesting,
  type VestingSchedule,
} from '@/chain/vesting'
import { resolveAddress } from '@/lib/address'
import { amountOrZero, formatAmount, formatPercent } from '@/lib/balance'
import { waitFor } from '@/lib/blocks'
import { cn } from '@/lib/cn'
import { Facts } from '@/ui/Facts'
import { Figure } from '@/ui/Figure'
import { ModalFrame } from '@/ui/Modal'
import { Field } from '@/ui/Field'
import { Card } from '@/components/ui/card'
import { Empty } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { TabBar, TabPanel, Tabs, type TabOption } from '@/ui/Tabs'
import { useDraft } from '@/ui/draft'
import { useField } from '@/ui/reopen'
import { AddressField } from './AddressField'
import { AmountField } from './AmountField'
import { CallPage, SignerField, useCall, useSigning } from './Authorize'
import type { Account } from './types'

interface VestingModalProps {
  account: Account
  balance: AccountBalance | undefined
  /** Anywhere a grant could land, including this account, which may vest to itself. */
  accounts: Account[]
  signers: Account[]
  onClose: () => void
}

type Mode = 'unlock' | 'grant'

const MODES: TabOption<Mode>[] = [
  { id: 'unlock', label: 'Unlock' },
  { id: 'grant', label: 'Grant' },
]

const PARTS: { key: keyof ScheduleSplit; label: string; tone: string }[] = [
  { key: 'unlocked', label: 'unlocked', tone: 'bg-primary/40' },
  { key: 'unlockable', label: 'unlockable', tone: 'bg-primary' },
  { key: 'stillVesting', label: 'still vesting', tone: 'bg-hint' },
]

const UNVESTED: Vesting = { schedules: [], lock: 0n }

function VestingBar({ split, whole }: { split: ScheduleSplit; whole: bigint }) {
  const shown = PARTS.filter((part) => split[part.key] > 0n)
  return (
    <div data-slot="vesting-bar" className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
      {shown.length === 0 ? (
        <div className="flex-1 bg-border" />
      ) : (
        shown.map((part) => (
          <div
            key={part.key}
            className={cn('min-w-1 basis-0', part.tone)}
            style={{ flexGrow: whole > 0n ? Number((split[part.key] * 1_000_000n) / whole) : 0 }}
          />
        ))
      )}
    </div>
  )
}

/**
 * Unlocking what a schedule has vested and putting somebody on one are the two
 * halves of pallet_vesting, so they are one dialog with a switch.
 */
export function VestingModal(props: VestingModalProps) {
  const [draft, patch] = useDraft(`vesting:${props.account.address}`, { mode: 'unlock' as Mode })
  const tabs = <TabBar options={MODES} className="w-fit" />

  return (
    <Tabs value={draft.mode} onChange={(mode) => patch({ mode })}>
      <ModalFrame onClose={props.onClose}>
        <TabPanel value="unlock">
          <Unlock {...props} tabs={tabs} />
        </TabPanel>
        <TabPanel value="grant">
          <Grant {...props} tabs={tabs} />
        </TabPanel>
      </ModalFrame>
    </Tabs>
  )
}

/**
 * What a vesting schedule has vested stays in the lock until somebody calls
 * vest. The chain works the lock out again on demand rather than every block,
 * so the balance a card shows as locked is behind until this call lands.
 */
function Unlock({
  account,
  accounts,
  signers,
  tabs,
  onClose,
}: VestingModalProps & { tabs: ReactNode }) {
  const symbol = useSymbol()
  const [target, setTarget] = useField('target', account.address)
  const { data: vesting = UNVESTED } = useVesting(target)
  const { data: facts } = useFacts()
  const head = useHead()
  const call = useCall(onClose)

  const { signer, bench, choose, wrap, submit, needsPassword } = useSigning(account, signers)
  const height = head?.number ?? 0
  const held = vesting.schedules
  const splits = vestingSplit(vesting, height)
  const free = releasable(vesting, height)
  const operation: Operation =
    target === account.address ? { kind: 'vest' } : { kind: 'vestOther', target }

  const form = () => call.run(submit(operation, call.password))

  const amount = (planck: bigint) => `${formatAmount(planck, { precision: 4 })} ${symbol}`
  const block = (at: number) => `block ${at.toLocaleString('en-US')}`

  const ends = (schedule: VestingSchedule) => {
    const last = endsAt(schedule)
    if (last <= height) return `${block(last)}, fully vested`
    return facts ? `${block(last)}, ${waitFor(last - height, facts.blockSeconds)}` : block(last)
  }

  return (
    <CallPage
      title="Vesting"
      submitLabel="Sign and send"
      busy={call.busy}
      disabled={free === 0n}
      aside={tabs}
      footNote={held.length > 0 && free === 0n && 'Nothing new to unlock'}
      from={signer.address}
      needsPassword={needsPassword && free > 0n}
      operation={free > 0n ? wrap(operation) : null}
      password={call.password}
      onPassword={call.setPassword}
      error={call.error}
      onClose={onClose}
      onSubmit={form}
    >
      <AddressField
        label="For"
        value={target}
        onChange={(address) => setTarget(resolveAddress(address)!)}
        accounts={accounts}
      />

      {held.length === 0 ? (
        <Empty className="mt-2.5 p-6">Nothing is vesting on this account.</Empty>
      ) : (
        <>
          {/* The two figures the lock splits into, since what is worth
              signing for is the first of them */}
          <div className="mt-2.5 grid grid-cols-2 gap-2.5">
            <Figure label="Unlockable" value={amount(free)} lit={free > 0n} />
            <Figure label="Still vesting" value={amount(stillLocked(held, height))} />
          </div>

          <div className="mt-2.5 grid gap-1.5">
            {held.map((schedule, index) => {
              const split = splits[index]!
              const done = split.unlocked + split.unlockable
              return (
                <Card key={index} variant="muted" size="sm" className="gap-2 px-3 py-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <span className="font-mono text-[13px] font-semibold text-foreground tabular-nums">
                      {amount(schedule.locked)}
                    </span>
                    <span className="text-[11.5px] text-dim tabular-nums">
                      {formatPercent(done, schedule.locked)} vested
                    </span>
                  </div>
                  <VestingBar split={split} whole={schedule.locked} />
                  <dl className="grid grid-cols-[auto_1fr_auto] items-baseline gap-x-3 gap-y-0.5 text-[12.5px]">
                    {PARTS.map((part) => (
                      <Fragment key={part.key}>
                        <dt className="flex items-center gap-1.5 whitespace-nowrap text-dim">
                          <span className={cn('size-[7px] shrink-0 rounded-full', part.tone)} />
                          {part.label}
                        </dt>
                        <dd className="min-w-0 text-right font-mono text-muted-foreground tabular-nums wrap-anywhere">
                          {amount(split[part.key])}
                        </dd>
                        <dd className="min-w-11 text-right text-[11.5px] text-dim tabular-nums">
                          {formatPercent(split[part.key], schedule.locked)}
                        </dd>
                      </Fragment>
                    ))}
                  </dl>
                  <div className="border-t pt-1">
                    <Facts
                      rows={[
                        ...(facts
                          ? [
                              {
                                name: 'unlocks',
                                value: `${amount(perDay(schedule, facts.blockSeconds))} a day`,
                              },
                            ]
                          : []),
                        { name: 'ends', value: ends(schedule) },
                      ]}
                    />
                  </div>
                </Card>
              )
            })}
          </div>
        </>
      )}

      <SignerField account={account} signer={signer} bench={bench} onChange={choose} />
    </CallPage>
  )
}

/**
 * A grant. The money leaves this account the moment it lands and thaws on the
 * far end at a fixed rate, and the pallet has nothing that takes one back.
 *
 * The chain holds a rate rather than a deadline, so the duration typed here is
 * only what the rate is worked out from. What the form quotes is the block the
 * schedule really ends on.
 */
function Grant({
  account,
  balance,
  accounts,
  signers,
  tabs,
  onClose,
}: VestingModalProps & { tabs: ReactNode }) {
  const symbol = useSymbol()
  const { data: facts } = useFacts()
  const head = useHead()
  const [to, setTo] = useField('to', '')
  const [amount, setAmount] = useField('amount', '')
  const [days, setDays] = useField('days', '')
  const [start, setStart] = useField('start', '')
  const call = useCall(onClose)

  const { signer, bench, choose, wrap, submit, needsPassword } = useSigning(account, signers)
  const height = head?.number ?? 0
  const transferable = balance?.transferable ?? 0n
  // An empty start means the grant begins where the chain is, which is what the
  // placeholder says, so nothing has to be prefilled and go stale
  const from = Number(start) || height
  const over = Number(days)

  const locked = amountOrZero(amount)
  const schedule =
    locked > 0n && over > 0 && facts ? scheduleOver(locked, over, from, facts.blockSeconds) : null
  const target = resolveAddress(to)
  const operation: Operation | null =
    schedule && target ? { kind: 'vestedTransfer', to: target, schedule } : null

  const shown = (planck: bigint) => `${formatAmount(planck, { precision: 4 })} ${symbol}`
  // How far off it is, where there is any distance to say. A start the chain
  // has already passed is now, and saying so twice adds nothing
  const at = (mark: number) =>
    `block ${mark.toLocaleString('en-US')}${
      mark > height && facts ? `, ${waitFor(mark - height, facts.blockSeconds)}` : ''
    }`

  const form = () => {
    if (!target) return call.refuse('Enter a Numen or EVM address')
    // An empty box parses as nothing, so this is the only amount error there is
    if (facts && locked < facts.minVestedTransfer) {
      return call.refuse(`A grant has to be at least ${shown(facts.minVestedTransfer)}`)
    }
    if (locked > transferable) return call.refuse('More than this account can send')
    if (!(over > 0)) return call.refuse('Say how many days it unlocks over')

    if (!operation) return false

    return call.run(submit(operation, call.password))
  }

  return (
    <CallPage
      title="Grant a vesting schedule"
      submitLabel="Sign and send"
      busy={call.busy}
      aside={tabs}
      from={signer.address}
      needsPassword={needsPassword}
      operation={operation ? wrap(operation) : null}
      password={call.password}
      onPassword={call.setPassword}
      error={call.error}
      onClose={onClose}
      onSubmit={form}
    >
      <AddressField
        label="To"
        value={to}
        onChange={setTo}
        accounts={accounts}
        aside={target === account.address ? 'this account, locking its own balance' : undefined}
      />

      <AmountField
        label="Amount"
        value={amount}
        onChange={setAmount}
        aside={`${shown(transferable)} to send`}
      />

      {/* Where the days land, since a schedule runs until the last planck is
          out rather than for a round number of blocks */}
      <Field
        label="Unlocks over"
        aside={schedule && `ends at block ${endsAt(schedule).toLocaleString('en-US')}`}
      >
        <Input
          value={days}
          inputMode="numeric"
          placeholder="days"
          autoComplete="off"
          onChange={(event) => setDays(event.target.value.replace(/\D/g, ''))}
        />
      </Field>

      <Field label="Starts at block" aside={`now is ${height.toLocaleString('en-US')}`}>
        <Input
          className="font-mono"
          value={start}
          inputMode="numeric"
          placeholder={String(height)}
          autoComplete="off"
          onChange={(event) => setStart(event.target.value.replace(/\D/g, ''))}
        />
      </Field>

      {/* The same schedule facts the Unlock tab lists, so what is signed for
          reads as what shows up */}
      {schedule && (
        <Card variant="muted" size="sm" className="mt-2.5">
          <Facts
            rows={[
              { name: 'starts', value: at(from) },
              ...(facts
                ? [{ name: 'unlocks', value: `${shown(perDay(schedule, facts.blockSeconds))} a day` }]
                : []),
              { name: 'ends', value: at(endsAt(schedule)) },
            ]}
          />
        </Card>
      )}

      <SignerField account={account} signer={signer} bench={bench} onChange={choose} />
    </CallPage>
  )
}
