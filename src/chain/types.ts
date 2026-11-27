import type { WalletAccount } from '@/signing/types'
import type {
  Ballot,
  ClassLock,
  Motion,
  NotedPreimage,
  Referendum,
  Settled,
  Spend,
  Track,
} from './governance'
import type { Bounty, ChildBounty } from './bounties'
import type {
  IdentityInfo,
  Registrar,
  Ruling,
  Standing,
  Subs,
  UsernameAuthority,
} from './identity'
import type { SessionKeys, ValidatorRecord, ValidatorSet } from './validator'
import type { Vesting, VestingSchedule } from './vesting'

/**
 * Domain types the UI speaks. No PAPI type crosses this boundary, that is what
 * makes swapping the chain client a one file change.
 */

export interface AccountBalance {
  free: bigint
  reserved: bigint
  frozen: bigint
  /** What may leave the account, worked out the way `transferableOf` says. */
  transferable: bigint
}

/** Everything the account holds, sendable or not. */
export function totalOf(balance: AccountBalance): bigint {
  return balance.free + balance.reserved
}

/** Everything the account holds that cannot leave it, locks and deposits alike. */
export function lockedOf(balance: AccountBalance): bigint {
  return totalOf(balance) - balance.transferable
}

/**
 * What may leave the account, as polkadot.js works it out. A freeze applies to
 * the whole account, so the reserve answers for it first. Anything holding a
 * reserve or a freeze also holds a reference keeping the account alive, and an
 * account that has to stay alive has to keep the deposit back.
 */
export function transferableOf(
  free: bigint,
  reserved: bigint,
  frozen: bigint,
  existentialDeposit: bigint,
): bigint {
  const alive = frozen === 0n && reserved === 0n ? 0n : existentialDeposit
  return reducible(free, reserved, frozen, alive)
}

/** What a fee may take. The chain won't let a fee reap the account. */
export function payableOf(balance: AccountBalance, existentialDeposit: bigint): bigint {
  return reducible(balance.free, balance.reserved, balance.frozen, existentialDeposit)
}

function reducible(free: bigint, reserved: bigint, frozen: bigint, kept: bigint): bigint {
  const bites = frozen - reserved
  const untouchable = bites > kept ? bites : kept
  return free > untouchable ? free - untouchable : 0n
}

export const ZERO_BALANCE: AccountBalance = {
  free: 0n,
  reserved: 0n,
  frozen: 0n,
  transferable: 0n,
}

export interface ChainHead {
  number: number
  hash: string
}

/**
 * How long the delegated balance stays locked once the delegation ends, counted
 * in vote locking periods. None is the odd one out, a tenth of a vote for no lock
 * at all, which is why it is not simply zero.
 */
export type Conviction =
  | 'None'
  | 'Locked1x'
  | 'Locked2x'
  | 'Locked3x'
  | 'Locked4x'
  | 'Locked5x'
  | 'Locked6x'

export const CONVICTIONS: { value: Conviction; weight: string; periods: number }[] = [
  { value: 'None', weight: '0.1x', periods: 0 },
  { value: 'Locked1x', weight: '1x', periods: 1 },
  { value: 'Locked2x', weight: '2x', periods: 2 },
  { value: 'Locked3x', weight: '3x', periods: 4 },
  { value: 'Locked4x', weight: '4x', periods: 8 },
  { value: 'Locked5x', weight: '5x', periods: 16 },
  { value: 'Locked6x', weight: '6x', periods: 32 },
]

/**
 * What a proxy may do on the account's behalf, as the runtime's ProxyType has
 * it. Governance is the one that pairs with delegation, a hot account that can
 * vote and cannot spend.
 */
export type ProxyType = 'Any' | 'NonTransfer' | 'Governance'

export const PROXY_TYPES: { value: ProxyType; label: string }[] = [
  { value: 'Any', label: 'Any, the whole account' },
  { value: 'NonTransfer', label: 'Everything but moving funds' },
  { value: 'Governance', label: 'Governance only' },
]

/** A block and the extrinsic in it, which is how a multisig names its first approval. */
export interface Timepoint {
  height: number
  index: number
}

/** A call waiting on more signatures, as pallet_multisig records it. */
export interface Pending {
  multisig: string
  callHash: string
  when: Timepoint
  /** Held from whoever started it, and returned to them when it lands or is called off. */
  deposit: bigint
  depositor: string
  approvals: string[]
}

/** An account standing in for another, as the chain has it. */
export interface Proxy {
  delegate: string
  type: ProxyType
}

/** One track's worth of voting power handed to somebody else. */
export interface Delegation {
  track: number
  to: string
  conviction: Conviction
  amount: bigint
}

/**
 * What an account already has on a track, which decides what delegating there
 * takes. The chain refuses a second delegation, and any delegation over votes
 * still on record, even ones on referenda long over.
 */
export type TrackVoting =
  | { track: number; kind: 'delegating'; delegation: Delegation }
  | {
      track: number
      kind: 'voting'
      /** Referenda still counting this account's vote. */
      ongoing: number[]
      /** Referenda that are over, whose votes only sit on the record. */
      ended: number[]
    }

/**
 * Everything the wallet asks an account to sign. One shape for all of them, so a
 * fee is quoted for the call that gets submitted rather than for a stand in.
 */
export type Operation =
  | { kind: 'transfer'; to: string; amount: bigint }
  /** What Frontier left for an H160, moved to the account pallet-revive gives it. */
  | { kind: 'claim'; h160: string }
  /** What reached the signer's H160 before the chain mapped it, moved to `to`. */
  | { kind: 'claimFallback'; to: string }
  /** Sends the lot and lets the account be reaped, so there is no amount. */
  | { kind: 'transferAll'; to: string }
  /** An ERC20 transfer the account's own H160 makes, capped at what a dry run of it took. */
  | {
      kind: 'sendToken'
      token: Pick<Token, 'address' | 'symbol' | 'decimals'>
      to: string
      amount: bigint
      limits: CallLimits
    }
  | { kind: 'delegate'; delegation: Delegation }
  | { kind: 'undelegate'; track: number }
  | { kind: 'addProxy'; proxy: Proxy }
  | { kind: 'removeProxy'; proxy: Proxy }
  /**
   * The identity, and whatever rides the same signature beside it. Asking a
   * registrar goes through the pallet's fee rail, paying for automated checks
   * is a plain transfer the judge matches against this very extrinsic. The
   * automatic path rides both rails at once. Every call lands together or
   * none does.
   */
  | {
      kind: 'registerIdentity'
      info: IdentityInfo
      registrar: { index: number; maxFee: bigint } | null
      pay?: { to: string; amount: bigint } | null
    }
  | { kind: 'clearIdentity' }
  /**
   * The whole list at once, which is how pallet_identity takes it. Adding and
   * renaming and removing are all the same call with a different list, so the
   * wallet has one path rather than four.
   */
  | { kind: 'setSubs'; subs: { address: string; name: string }[] }
  /** The sub letting go of the parent, which only the sub itself may do. */
  | { kind: 'quitSub' }
  /** Works the freeze out again, which is the only thing that frees what has thawed. */
  | { kind: 'vest' }
  | { kind: 'vestOther'; target: string }
  /**
   * A grant. The money leaves at once and lands frozen on the far end, and the
   * pallet has no call that takes one back.
   */
  | { kind: 'vestedTransfer'; to: string; schedule: VestingSchedule }
  /** Anybody may put one up, and pays a bond until governance funds or refuses it. */
  | { kind: 'proposeBounty'; value: bigint; description: string }
  /** The rest are the curator's, bar the claim, which the beneficiary is owed anyway. */
  | { kind: 'acceptCurator'; bounty: number }
  | { kind: 'awardBounty'; bounty: number; beneficiary: string }
  | { kind: 'claimBounty'; bounty: number }
  | { kind: 'unassignCurator'; bounty: number }
  | { kind: 'extendBounty'; bounty: number }
  /**
   * A curator splitting their own bounty. The parent's curator adds a piece and
   * names who runs it, and that curator awards it, so governance sees none of it.
   */
  | { kind: 'addChild'; bounty: number; value: bigint; description: string }
  | { kind: 'proposeChildCurator'; bounty: number; child: number; curator: string; fee: bigint }
  | { kind: 'acceptChildCurator'; bounty: number; child: number }
  | { kind: 'awardChild'; bounty: number; child: number; beneficiary: string }
  | { kind: 'claimChild'; bounty: number; child: number }
  | { kind: 'unassignChildCurator'; bounty: number; child: number }
  | { kind: 'closeChild'; bounty: number; child: number }
  /** The registrar is paid up to maxFee, whatever they currently charge. */
  | { kind: 'requestJudgement'; registrar: number; maxFee: bigint }
  /**
   * A registrar's verdict. The identity rides along rather than the hash the
   * chain wants, so what is committed to is the info the registrar was shown
   * and not whatever the chain holds by the time the call is built.
   */
  | {
      kind: 'provideJudgement'
      registrar: number
      target: string
      judgement: Ruling
      info: IdentityInfo
    }
  | { kind: 'cancelJudgement'; registrar: number }
  /** The registrar putting a price on its work, signed by its own account. */
  | { kind: 'setFee'; registrar: number; fee: bigint }
  /**
   * The keys a node generated and its proof of holding them. The proof is
   * signed over the account it was made for, so no other account can use it.
   */
  | { kind: 'setKeys'; keys: string; proof: string }
  | { kind: 'lockStake' }
  /** Stops the renewals. The stake stays locked until the lock runs out. */
  | { kind: 'requestExit' }
  | { kind: 'vote'; poll: number; ballot: Ballot }
  | { kind: 'removeVote'; track: number; poll: number }
  /** Only takes a vote whose conviction has already let go. */
  | { kind: 'removeOtherVote'; target: string; track: number; poll: number }
  /** Releases whatever the conviction locks have finished holding. */
  | { kind: 'unlock'; track: number; target: string }
  | { kind: 'decisionDeposit'; poll: number }
  /** Claims an approved treasury spend. Anybody may, the money goes nowhere else. */
  | { kind: 'payout'; spend: number }
  /** Both refunds go to whoever put the deposit down, whoever asks for them. */
  | { kind: 'refundSubmission'; poll: number }
  | { kind: 'refundDecision'; poll: number }
  /** Clears the bytes and hands back what they cost, which only the noter may do. */
  | { kind: 'unnotePreimage'; hash: string }
  /**
   * Swaps what a running referendum says about itself, which only its opener
   * may do. The new text goes up as its own preimage before the metadata is
   * pointed at it, and the old bytes come off in the same breath when the
   * signer paid for them.
   */
  | {
      kind: 'editMetadata'
      poll: number
      title: string
      description: string
      /** Preimage the metadata leaves behind, cleared along the way when set. */
      clear: string | null
    }
  /**
   * One signature towards a multisig call. The call rides along every time
   * rather than only on the last approval, so no signatory has to be handed the
   * bytes out of band to finish what another one started.
   */
  | {
      kind: 'multisigApprove'
      threshold: number
      /** Everybody but the signer, which is what the chain reads the address off. */
      others: string[]
      /** Whose call it is, which is where the timepoint of one already going is read. */
      multisig: string
      call: Operation
    }
  /**
   * The same signature, towards a call this wallet was handed as bytes rather
   * than built. A multisig signs whatever the bytes say, which is not limited
   * to the calls this wallet knows how to make, and the one that matters most
   * is a runtime upgrade no wallet builds.
   */
  | {
      kind: 'multisigApproveData'
      threshold: number
      others: string[]
      multisig: string
      /** The call itself, as the signatory who wrote it handed it over. */
      hex: string
      /** What it was read as, for the log. Nothing is signed off this. */
      label: string
    }
  /** Only whoever started it may call it off, which is who gets the deposit back. */
  | { kind: 'multisigCancel'; threshold: number; others: string[]; multisig: string; callHash: string }
  /**
   * A call the signer makes as somebody else. The chain checks the proxy is
   * registered and of a type that allows the call, so nothing here has to.
   */
  | { kind: 'asProxy'; real: string; call: Operation }
  /**
   * A referendum on one track. The chain works the track out from the origin
   * the motion runs under, so the two have to agree.
   */
  | {
      kind: 'propose'
      track: number
      motion: Motion
      title: string
      description: string
    }
  /**
   * One signature over several calls, all of them the signer's own. It is
   * `batch_all`, so the chain runs the lot or none of it, which is the only
   * answer that does not leave somebody paid half of what they were owed.
   *
   * Nothing in the wallet asks anybody to build one. Each button that makes one
   * knows what it is batching, which is what keeps this off the screen.
   */
  | { kind: 'batch'; calls: Operation[] }

/**
 * One call needs nothing wrapped around it. A batch of one weighs more than the
 * call it holds and reads worse in the log, so it is only worth it past one.
 */
export function batched(calls: Operation[]): Operation {
  const [first] = calls
  return first && calls.length === 1 ? first : { kind: 'batch', calls }
}

/** The items in order, in as few parts as `fits` lets through. A lone item always stands. */
export async function packed<T>(
  items: T[],
  fits: (part: T[]) => boolean | Promise<boolean>,
): Promise<T[][]> {
  const parts: T[][] = []
  for (const item of items) {
    const last = parts.at(-1)
    if (last && (await fits([...last, item]))) last.push(item)
    else parts.push([item])
  }
  return parts
}

/**
 * How far a submitted call has got. Finality is the only state that settles it,
 * the ones before are what a person watches while they wait.
 */
export type TxStage = 'signed' | 'broadcast' | 'inBlock' | 'finalized'

export interface TxProgress {
  stage: TxStage
  /** Known from the moment it is signed, which is what the explorer wants. */
  hash: string
}

export type Unsubscribe = () => void

/** How well the node on the other end is answering right now. */
export interface Reach {
  /** Round trip of one request, in milliseconds. */
  ms: number
  peers: number
  /** A node still catching up answers with state the chain has moved past. */
  syncing: boolean
}

/** One argument of a call, under the name the runtime gives it. */
export interface CallArg {
  name: string
  value: string
}

/**
 * A call somebody was handed as bytes. The chain keeps only the hash of a
 * waiting multisig call, so the bytes travel between signatories, and reading
 * them back is how a signatory sees what they are putting their name to.
 */
export interface ReadCall {
  /** What the chain would key it by, which is what it is checked against. */
  hash: string
  /** The wallet's own reading, when the call is one it knows how to make. */
  operation: Operation | null
  /** What the runtime calls it, which is there whether or not the wallet knows it. */
  label: string
  /**
   * Argument by argument, for the calls the wallet has no words of its own for.
   * A runtime upgrade is the one that matters and no wallet builds it, so the
   * name of the call alone would leave a signatory reading nothing.
   */
  args: CallArg[]
}

/**
 * An ERC20 on the EVM side, as its contract describes itself. Only an H160 can
 * hold one, so a Numen account never has a balance of it.
 */
export interface Token {
  /** The contract, lowercase, which is how the wallet keys it. */
  address: string
  name: string
  symbol: string
  decimals: number
  /** Null for a contract the wallet doesn't list, which comes with no logo. */
  icon: string | null
}

/** The most a contract call may take, which the chain refuses to go past. */
export interface CallLimits {
  refTime: bigint
  proofSize: bigint
  /** Storage the call may pay for, at its peak. */
  deposit: bigint
}

/** What a dry run of a contract call took. */
export interface CallQuote {
  limits: CallLimits
  /** What the call leaves on deposit once it is done, never more than its peak. */
  deposit: bigint
}

/** What an EVM address holds of one token. */
export interface Holding {
  token: Token
  balance: bigint
}

/** One spender track, as the runtime publishes it. */
export interface Spender {
  track: number
  /** Most a referendum on this track can release. */
  cap: bigint
}

/**
 * What the chain says about itself. Every field is a runtime constant the
 * metadata carries, so this is read once per connection rather than mirrored.
 */
export interface ChainFacts {
  /** Address format, which decides what every address in the UI reads as. */
  ss58Prefix: number
  /** Digits behind the point, which decides what every amount reads as. */
  decimals: number
  /** Ticker the chain names its coin. Follows every amount the UI shows. */
  symbol: string
  /** Hash of block zero, which names the chain whichever endpoint serves it. */
  genesis: string
  /** Chain id the EVM side answers with. Browser EVM wallets sign against it. */
  evmChainId: number
  /** EVM address of the native balance ERC20 facade. A withdrawal is a call to it. */
  balancesErc20: string
  existentialDeposit: bigint
  /** Target seconds per block, which turns block counts into something readable. */
  blockSeconds: number
  /** Blocks a conviction multiplies, held in blocks the way the runtime states it. */
  voteLockingPeriod: number
  /** Blocks a referendum may sit undecided before it is called off. */
  undecidingTimeout: number
  /** What opening a referendum holds, whatever track it lands on. */
  submissionDeposit: bigint
  /** Blocks a booked spend stays claimable for, after which it goes back to the treasury. */
  payoutPeriod: number
  /** Held while a noted preimage stays on chain, returned once it is cleared. */
  preimageBaseDeposit: bigint
  /** Held for each noted byte on top of the base, returned with it. */
  preimageByteDeposit: bigint
  /**
   * The treasury's own account, derived from its pallet id. Nobody holds a key
   * to it, so money sent there goes out only on a referendum.
   */
  treasury: string
  proxyDepositBase: bigint
  proxyDepositFactor: bigint
  maxProxies: number
  identityBasicDeposit: bigint
  identityByteDeposit: bigint
  subAccountDeposit: bigint
  /** Longest suffix a username authority may be given. */
  maxSuffixLength: number
  minVestedTransfer: bigint
  spenders: Spender[]
  /** What joining the validator set locks from an account prime has not exempted. */
  validatorStake: bigint
  /** Blocks a validator lock runs for, counted again on every renewal. */
  validatorLockPeriod: number
  /** Seats in the validator set, the queue included. */
  maxValidators: number
  sessionPeriod: number
  sessionOffset: number
}

/**
 * The EVM runtime a chain runs, which decides how an H160 and an account name
 * each other. Frontier hashes the H160 one way. pallet-revive pads it, and
 * gives every account an H160 of its own.
 */
export type EvmLayer = 'frontier' | 'revive'

export interface ChainRepository {
  reach(): Promise<Reach>
  /** Runtime constants, which change only when the runtime does. */
  facts(): Promise<ChainFacts>
  subscribeHead(onHead: (head: ChainHead) => void): Unsubscribe
  /**
   * The EVM layer once it is known, and again after every runtime upgrade,
   * since whatever was read under the old runtime may read differently now.
   */
  subscribeRuntime(onRuntime: (evm: EvmLayer) => void): Unsubscribe
  /** The account an H160 spends from. */
  evmAccount(h160: string): Promise<string>
  /** The H160 that reaches this account, if there is one. */
  evmAddressOf(address: string): Promise<string | null>
  /** What a claim would move off the account Frontier kept an H160's balance at. */
  claimable(h160: string): Promise<bigint>
  /** Moves what Frontier left for an H160. Nobody signs it, and the fee comes out of what moves. */
  claim(h160: string, onProgress?: (progress: TxProgress) => void): Promise<string>
  /** What reached this account's H160 before the chain mapped it, still unclaimed. */
  stranded(address: string): Promise<bigint>
  subscribeBalance(address: string, onBalance: (balance: AccountBalance) => void): Unsubscribe
  estimateFee(from: string, operation: Operation): Promise<bigint>
  /**
   * Packs the groups of calls into as few transactions as the chain takes, in
   * order and each group whole, and returns each transaction's calls. A batch
   * heavier than one transaction may be is refused before it reaches a block.
   * Transactions sent together land in nonce order, not the order they were
   * built in, so calls that must run in turn share a group.
   */
  split(groups: Operation[][]): Promise<Operation[][]>
  /** Who may already act for this account, which is chain state, not a guess. */
  proxies(address: string): Promise<Proxy[]>
  /** Who the chain says this address is, its own record and the parent it hangs off. */
  standingOf(address: string): Promise<Standing>
  /** The accounts hanging off this one, and what it is holding for them. */
  subsOf(address: string): Promise<Subs>
  /** What this account has vesting, which nothing thaws without being asked. */
  vesting(address: string): Promise<Vesting>
  /** Who may check an identity, and what they charge for it. */
  registrars(): Promise<Registrar[]>
  /** Who may hand out usernames, and under which suffix. */
  usernameAuthorities(): Promise<UsernameAuthority[]>
  /** The track table, which the runtime carries as a constant. */
  tracks(): Promise<Track[]>
  referenda(): Promise<Referendum[]>
  /** What passed referenda have booked and nobody has claimed yet. */
  spends(): Promise<Spend[]>
  /** Finished referenda still holding a deposit somebody could free. */
  settled(): Promise<Settled[]>
  /** Preimages these accounts paid for, since only the one that noted it may clear it. */
  preimages(owners: string[]): Promise<NotedPreimage[]>
  /** Calls these multisigs have started and not finished. */
  pending(multisigs: string[]): Promise<Pending[]>
  /**
   * What the call is, argument by argument, and the bytes it encodes to. The
   * bytes are the copy a signatory has to be handed, the rest is what anybody
   * reads to see what was signed.
   */
  callData(
    operation: Operation,
  ): Promise<{ name: string; args: CallArg[]; hex: string; hash: string }>
  /** Reads bytes back into a call, refusing anything the runtime does not know. */
  readCall(hex: string): Promise<ReadCall>
  /** Every bounty the treasury is still carrying. */
  bounties(): Promise<Bounty[]>
  /** The pieces a curator has split their bounties into. */
  childBounties(): Promise<ChildBounty[]>
  /** What this account has locked behind its votes, one entry per track. */
  locks(address: string): Promise<ClassLock[]>
  /** The tracks this account delegates on or has votes on. A track with neither is left out. */
  votingFor(address: string): Promise<TrackVoting[]>
  /** Total issuance less what is deactivated, which is what support is measured against. */
  activeIssuance(): Promise<bigint>
  validators(): Promise<ValidatorSet>
  validatorOf(address: string): Promise<ValidatorRecord>
  /** Splits the keys a node hands out into the ones they are made of, refusing anything else. */
  readKeys(hex: string): Promise<SessionKeys>
  /** The tokens the wallet shows on this chain, as their contracts describe them. */
  tokens(): Promise<Token[]>
  /** One contract as it describes itself. Rejects when it isn't an ERC20. */
  token(address: string): Promise<Token>
  /** Every contract on chain that describes itself as an ERC20. */
  allTokens(): Promise<Token[]>
  /**
   * Dry runs a token transfer from this account's H160 to see what it takes.
   * Rejects with the contract's reason when it would fail.
   */
  quoteTokenTransfer(from: string, token: string, to: string, amount: bigint): Promise<CallQuote>
  /** Hyperlane protocol fee charged on Numen for bridging to `destinationDomain`. */
  bridgeFee(bridge: string, destinationDomain: number): Promise<bigint>
  /** What an EVM address holds of a token, read again on every finalized block. */
  subscribeTokenBalance(
    token: string,
    holder: string,
    onBalance: (balance: bigint) => void,
  ): Unsubscribe
  /**
   * Resolves with the transaction hash once the call is finalized. The progress
   * arrives long before that, so nothing has to be held open waiting for it.
   */
  submit(
    account: WalletAccount,
    operation: Operation,
    onProgress?: (progress: TxProgress) => void,
  ): Promise<string>
  disconnect(): void
}
