import { useEffect, useId, useMemo, useState } from 'react'
import { useChain } from '@/chain/provider'
import type { EvmLayer } from '@/chain/types'
import { WalletIcon } from '@/evm/WalletControls'
import { useEvmWallets, wasRejected, type EvmWallet } from '@/evm/wallet'
import { cn } from '@/lib/cn'
import {
  isEvmAddress,
  isSubstrateAddress,
  mirrorOf,
  reviveAccount,
  toNumenAddress,
} from '@/lib/address'
import { plural } from '@/lib/plural'
import { availableBackends, type SignerBackend } from '@/signing'
import { addressOf, newMnemonic, seedOf } from '@/signing/vault'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Item, ItemActions, ItemContent, ItemMedia } from '@/components/ui/item'
import { Puzzle, RefreshCw } from 'lucide-react'
import { Identicon } from '@/ui/Identicon'
import { LEDE, Modal } from '@/ui/Modal'
import { Field, INSIDE } from '@/ui/Field'
import {
  Field as Row,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  NOTE,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select } from '@/ui/Select'
import { toast, toastProblem } from '@/ui/Toast'
import { GroupField } from './GroupField'
import { UNGROUPED_ID, type WatchEntry } from './layout'
import { useAccountsStore } from './store'
import { NoExtensionError } from './useAccounts'
import { AddressField } from './AddressField'

type Kind = 'extension' | 'create' | 'phrase' | 'watch'

const KINDS: Array<{ id: Kind; label: string }> = [
  { id: 'extension', label: 'Browser extension' },
  { id: 'create', label: 'New account' },
  { id: 'phrase', label: 'From seed' },
  { id: 'watch', label: 'Watch only' },
]

interface AddAccountModalProps {
  connectExtension: (id?: string) => Promise<number>
  connectEvmWallet: (wallet: EvmWallet) => Promise<number>
  onClose: () => void
}

type ExtensionChoice =
  | {
      id: string
      kind: 'substrate'
      label: string
      backend: SignerBackend
      iconWallet?: EvmWallet | undefined
    }
  | { id: string; kind: 'evm'; label: string; wallet: EvmWallet }

function ChoiceIcon({ choice, className }: { choice: ExtensionChoice; className: string }) {
  const wallet = choice.kind === 'evm' ? choice.wallet : choice.iconWallet
  if (wallet) return <WalletIcon wallet={wallet} className={className} />
  return <Puzzle className={cn(className, 'text-muted-foreground')} />
}

/**
 * Shown once, and only here. Nothing stores the seed, so a user who does not
 * write it down now cannot get it back from the wallet.
 *
 * Which is why the key itself is stored on Done rather than before this. Leaving
 * this screen any other way loses the seed and the account together, instead
 * of keeping an account whose seed nobody ever read.
 */
function MnemonicNotice({
  mnemonic,
  onDone,
  onClose,
}: {
  mnemonic: string
  onDone: () => boolean | void
  onClose: () => void
}) {
  const [saved, setSaved] = useState(false)
  const savedId = useId()
  const seed = useMemo(() => seedOf(mnemonic), [mnemonic])

  return (
    <Modal
      title="Write this down"
      submitLabel="Done"
      cancelLabel={null}
      disabled={!saved}
      onSubmit={onDone}
      onClose={onClose}
    >
      <p className={LEDE}>
        The secret seed value for this account. Ensure that you keep this in a safe place, with
        access to the seed you can re-create the account.
      </p>

      <FieldSet className="mt-3">
        <FieldLegend>Mnemonic seed</FieldLegend>
        {/* Ordered, because the words in another order open another account */}
        <Card asChild variant="muted" className="grid grid-cols-4 gap-x-2 gap-y-2.5">
          <ol>
            {mnemonic.split(' ').map((word, place) => (
              <li key={place} className="text-center text-[15px] font-semibold">
                {word}
              </li>
            ))}
          </ol>
        </Card>
      </FieldSet>

      <FieldSet className="mt-3">
        <FieldLegend>Raw seed</FieldLegend>
        <Card asChild variant="muted" className="p-3 font-mono text-[12.5px] break-all">
          <p>{seed}</p>
        </Card>
      </FieldSet>

      <Row orientation="horizontal" className="mt-3.5">
        <Checkbox id={savedId} checked={saved} onCheckedChange={(checked) => setSaved(checked === true)} />
        <FieldLabel htmlFor={savedId}>I have written the seed down somewhere safe</FieldLabel>
      </Row>
    </Modal>
  )
}

/**
 * What watching an address stores. An H160 pallet-revive maps back to an
 * account is that account. Any other is filed under the account it spends
 * from, which the board files again whenever the layer changes.
 */
function watched(input: string, owner: string | null, evm: EvmLayer | null): Omit<WatchEntry, 'name'> {
  if (!isEvmAddress(input)) return { address: toNumenAddress(input), evmAddress: null }
  if (owner && owner !== reviveAccount(input)) return { address: owner, evmAddress: null }
  return { address: mirrorOf(input, evm ?? 'frontier'), evmAddress: input }
}

export function AddAccountModal({
  connectExtension,
  connectEvmWallet,
  onClose,
}: AddAccountModalProps) {
  const { repository, evm } = useChain()
  const addWatch = useAccountsStore((s) => s.addWatch)
  const moveAccount = useAccountsStore((s) => s.moveAccount)
  const importSuri = useAccountsStore((s) => s.importSuri)
  const evmWallets = useEvmWallets()

  const [kind, setKind] = useState<Kind>('extension')
  const kindId = useId()
  const [substrateBackends, setSubstrateBackends] = useState<SignerBackend[]>([])
  const [pickedExt, setPickedExt] = useState('')
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [phrase, setPhrase] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [groupId, setGroupId] = useState(UNGROUPED_ID)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mnemonic, setMnemonic] = useState('')

  useEffect(() => {
    let active = true
    availableBackends().then(
      (backends) => {
        if (active) setSubstrateBackends(backends)
      },
      () => {},
    )
    return () => {
      active = false
    }
  }, [])

  const hasBothKinds = substrateBackends.length > 0 && evmWallets.length > 0

  const extensionChoices = useMemo<ExtensionChoice[]>(
    () => [
      ...substrateBackends.map((backend) => ({
        id: `substrate:${backend.id}`,
        kind: 'substrate' as const,
        label: backend.label,
        backend,
        iconWallet: evmWallets.find(
          (wallet) => wallet.info.name.toLowerCase() === backend.label.toLowerCase(),
        ),
      })),
      ...evmWallets.map((wallet) => ({
        id: `evm:${wallet.info.rdns}`,
        kind: 'evm' as const,
        label: wallet.info.name,
        wallet,
      })),
    ],
    [substrateBackends, evmWallets],
  )

  const selectedExtension =
    extensionChoices.find((choice) => choice.id === pickedExt) ?? extensionChoices[0]

  // The phrase a new key would get, so its face can be seen before it exists
  const [draft, setDraft] = useState(newMnemonic)
  const draftAddress = useMemo(() => addressOf(draft), [draft])

  const place = (created: string) => moveAccount(created, groupId, Number.MAX_SAFE_INTEGER)

  const importFromExtension = async () => {
    setBusy(true)
    try {
      if (selectedExtension?.kind === 'evm') {
        const count = await connectEvmWallet(selectedExtension.wallet)
        toast(
          count
            ? `${plural(count, 'account')} connected`
            : `${selectedExtension.wallet.info.name} shared no accounts`,
        )
        onClose()
        return
      }
      const count = await connectExtension(selectedExtension?.backend.id)
      toast(
        count
          ? `${plural(count, 'account')} imported`
          : `${selectedExtension?.label ?? 'The extension'} shared no accounts`,
      )
      onClose()
    } catch (problem) {
      if (selectedExtension?.kind === 'evm') {
        if (!wasRejected(problem)) {
          setError(
            problem instanceof Error
              ? problem.message
              : `${selectedExtension.wallet.info.name} refused the connection`,
          )
        }
        return
      }
      setError(
        problem instanceof NoExtensionError
          ? 'No signing extension found. Install one and reload the page.'
          : `${selectedExtension?.label ?? 'The extension'} refused the connection`,
      )
    } finally {
      setBusy(false)
    }
  }

  const addWatchAccount = async () => {
    const input = address.trim()
    if (!isEvmAddress(input) && !isSubstrateAddress(input)) {
      setError('Enter a Numen or EVM address')
      return
    }

    setBusy(true)
    try {
      const owner = isEvmAddress(input) && evm === 'revive' ? await repository.evmAccount(input) : null
      const entry = watched(input, owner, evm)
      addWatch({ ...entry, name: name.trim() || 'Watched account' })
      place(entry.address)
      toast('Watch account added')
      onClose()
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem))
    } finally {
      setBusy(false)
    }
  }

  const passwordProblem = () => {
    if (!password) return 'Set a password. An empty one stores the account unencrypted'
    if (password !== repeat) return 'The two passwords do not match'
    return ''
  }

  const createLocalKey = () => {
    const problem = passwordProblem()
    if (problem) {
      setError(problem)
      return false
    }

    setMnemonic(draft)
    return false
  }

  const storeLocalKey = () => {
    try {
      place(importSuri(name.trim() || 'Local account', draft, password))
    } catch (problem) {
      toastProblem(problem instanceof Error ? problem.message : 'That account could not be stored')
      return false
    }
    toast('Account created')
  }

  const importPhrase = () => {
    const problem = passwordProblem()
    if (problem) {
      setError(problem)
      return false
    }

    try {
      place(importSuri(name.trim() || 'Local account', phrase, password))
      toast('Account imported')
      return true
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'That seed could not be read')
      return false
    }
  }

  const submit = () => {
    setError('')
    if (kind === 'extension') {
      void importFromExtension()
      return false
    }
    if (kind === 'watch') {
      void addWatchAccount()
      return false
    }
    if (kind === 'create') return createLocalKey()
    return importPhrase() ? undefined : false
  }

  if (mnemonic) {
    return <MnemonicNotice mnemonic={mnemonic} onDone={storeLocalKey} onClose={onClose} />
  }

  const nameField = (
    <Field label="Name">
      <Input
        value={name}
        maxLength={40}
        placeholder={kind === 'watch' ? 'Watched account' : 'Local account'}
        onChange={(event) => setName(event.target.value)}
      />
    </Field>
  )

  const passwordFields = (
    <FieldSet className="mt-5">
      <Field label="Password">
        <Input
          type="password"
          value={password}
          autoComplete="new-password"
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
      <Field label="Repeat password">
        <Input
          type="password"
          value={repeat}
          autoComplete="new-password"
          onChange={(event) => setRepeat(event.target.value)}
        />
      </Field>
    </FieldSet>
  )

  return (
    <Modal
      title="Add account"
      submitLabel={kind === 'extension' ? 'Connect' : kind === 'create' ? 'Create' : 'Add'}
      busy={busy}
      onClose={onClose}
      onSubmit={submit}
    >
      <FieldSet>
        <FieldLegend>Source</FieldLegend>
        <RadioGroup
          value={kind}
          onValueChange={(value) => setKind(value as Kind)}
          className="flex flex-wrap gap-x-3.5 gap-y-1.5"
        >
          {KINDS.map((option) => (
            <Row key={option.id} orientation="horizontal" className="w-fit gap-1.5">
              <RadioGroupItem id={`${kindId}-${option.id}`} value={option.id} />
              <FieldLabel htmlFor={`${kindId}-${option.id}`}>{option.label}</FieldLabel>
            </Row>
          ))}
        </RadioGroup>
      </FieldSet>

      {kind === 'extension' && (
        <>
          {extensionChoices.length > 1 && selectedExtension && (
            <Field label="Extension" aside={selectedExtension.kind === 'evm' ? 'EVM' : 'Substrate'}>
              <Select
                value={selectedExtension.id}
                onValueChange={setPickedExt}
                options={extensionChoices.map((choice) => ({
                  value: choice.id,
                  label: choice.label,
                  group: hasBothKinds ? (choice.kind === 'evm' ? 'EVM' : 'Substrate') : undefined,
                  icon: <ChoiceIcon choice={choice} className="size-3.5" />,
                }))}
                label="Extension"
                className={INSIDE}
              >
                <ChoiceIcon choice={selectedExtension} className="size-3.5" />
              </Select>
            </Field>
          )}

          {extensionChoices.length === 1 && selectedExtension && (
            <Item variant="muted" className="mt-3 gap-2.5 rounded-lg p-2.5">
              <ItemMedia>
                <ChoiceIcon choice={selectedExtension} className="size-5" />
              </ItemMedia>
              <ItemContent className="text-[14px] font-semibold">
                {selectedExtension.label}
              </ItemContent>
              <ItemActions>
                <Badge variant="muted">
                  {selectedExtension.kind === 'evm' ? 'EVM' : 'Substrate'}
                </Badge>
              </ItemActions>
            </Item>
          )}

          <p className={cn('mt-3.5', LEDE)}>
            {selectedExtension?.kind === 'evm'
              ? 'Your EVM wallet holds the keys and signs withdrawals and token transfers. Governance, identity, and staking need a Numen account.'
              : 'Your extension holds the keys and signs every transfer. Numen Wallet only ever sees the addresses it hands over.'}
          </p>
        </>
      )}

      {kind === 'create' && (
        <>
          {nameField}
          <Item variant="muted" className="mt-3.5 gap-2.5 rounded-lg p-2.5">
            <ItemMedia>
              <Identicon address={draftAddress} />
            </ItemMedia>
            <ItemContent className="font-mono text-[12.5px] break-all">{draftAddress}</ItemContent>
            <ItemActions>
              <Button type="button" variant="outline" onClick={() => setDraft(newMnemonic())}>
                <RefreshCw />
                Reroll
              </Button>
            </ItemActions>
          </Item>
          {passwordFields}
          <GroupField value={groupId} onChange={setGroupId} />
          <p className={cn('mt-3', NOTE)}>
            The account is kept in this browser, encrypted with this password. Losing both the
            password and the seed loses it.
          </p>
        </>
      )}

      {kind === 'phrase' && (
        <>
          <Field label="Seed">
            <Input
              className="font-mono"
              value={phrase}
              placeholder="twelve words, or a seed and //path"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setPhrase(event.target.value)}
            />
          </Field>
          {nameField}
          {passwordFields}
          <GroupField value={groupId} onChange={setGroupId} />
        </>
      )}

      {kind === 'watch' && (
        <>
          {nameField}
          {/* Nothing to offer, since an account this wallet already holds is
              not one worth watching */}
          <AddressField label="Address" value={address} onChange={setAddress} accounts={[]} verbatim />
          <GroupField value={groupId} onChange={setGroupId} />
        </>
      )}

      <FieldError>{error}</FieldError>
    </Modal>
  )
}
