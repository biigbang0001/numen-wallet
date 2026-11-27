import { cn } from '@/lib/cn'
import { Field, INSIDE } from '@/ui/Field'
import { Select } from '@/ui/Select'
import { pickEvmWallet, useEvmWallet, useEvmWallets, type EvmWallet } from './wallet'

export function WalletIcon({ wallet, className }: { wallet: EvmWallet; className?: string }) {
  return (
    <img
      src={wallet.info.icon}
      alt=""
      className={cn('size-4 shrink-0 rounded-[3px]', className)}
    />
  )
}

/** Lets the user switch the active EVM wallet inside forms when more than one is installed. */
export function EvmSignerField() {
  const wallets = useEvmWallets()
  const wallet = useEvmWallet()
  if (!wallet || wallets.length < 2) return null

  return (
    <Field label="Signer">
      <Select
        value={wallet.info.rdns}
        onValueChange={(rdns) => {
          const next = wallets.find((each) => each.info.rdns === rdns)
          if (next) pickEvmWallet(next)
        }}
        options={wallets.map((each) => ({
          value: each.info.rdns,
          label: each.info.name,
          icon: <WalletIcon wallet={each} className="size-3.5" />,
        }))}
        label="Signer"
        className={INSIDE}
      >
        <WalletIcon wallet={wallet} className="size-3.5" />
      </Select>
    </Field>
  )
}
