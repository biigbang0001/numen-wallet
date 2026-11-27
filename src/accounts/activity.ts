import { weightOf, type Motion } from '@/chain/governance'
import { IDENTITY_FIELDS, LABELS, type IdentityInfo } from '@/chain/identity'
import type { CallArg, Operation, TxStage } from '@/chain/types'
import { endsAt } from '@/chain/vesting'
import { shorten } from '@/lib/address'
import { formatAmount } from '@/lib/balance'

/** How far a call got, for a log of calls that are over. */
export const STAGES: Record<TxStage, string> = {
  signed: 'signed',
  broadcast: 'sent to the network',
  inBlock: 'in a block',
  finalized: 'final',
}

/** The same walk while it is still being walked. */
export const WORKING: Record<TxStage, string> = {
  signed: 'Signing',
  broadcast: 'Broadcasting',
  inBlock: 'Being included',
  finalized: 'Done',
}

/** What to say once the chain has settled it, since each call ends differently. */
export const SETTLED: Record<Operation['kind'], string> = {
  transfer: 'Transfer confirmed',
  transferAll: 'Transfer confirmed',
  claim: 'EVM balance claimed',
  claimFallback: 'Funds claimed',
  sendToken: 'Token transfer confirmed',
  delegate: 'Votes delegated',
  undelegate: 'Delegation ended',
  addProxy: 'Proxy added',
  removeProxy: 'Proxy removed',
  registerIdentity: 'Identity registered',
  clearIdentity: 'Identity cleared',
  requestJudgement: 'Registrar asked',
  provideJudgement: 'Judgement recorded',
  cancelJudgement: 'Request withdrawn',
  setFee: 'Judgement fee set',
  setKeys: 'Session keys registered',
  lockStake: 'Queued for the validator set',
  requestExit: 'Leaving the validator set',
  vote: 'Vote counted',
  removeVote: 'Vote taken back',
  removeOtherVote: 'Vote taken back',
  unlock: 'Balance unlocked',
  decisionDeposit: 'Decision deposit placed',
  payout: 'Treasury spend paid',
  refundSubmission: 'Submission deposit returned',
  refundDecision: 'Decision deposit returned',
  unnotePreimage: 'Preimage cleared',
  multisigApprove: 'Signature added',
  multisigApproveData: 'Signature added',
  multisigCancel: 'Multisig call called off',
  asProxy: 'Sent as the proxied account',
  setSubs: 'Sub accounts saved',
  quitSub: 'Parent identity rejected',
  vest: 'Vested balance unlocked',
  vestOther: 'Vested balance unlocked',
  vestedTransfer: 'Vesting schedule granted',
  proposeBounty: 'Bounty proposed',
  acceptCurator: 'Curator role accepted',
  awardBounty: 'Bounty awarded',
  claimBounty: 'Bounty paid out',
  unassignCurator: 'Curator stood down',
  extendBounty: 'Bounty expiry extended',
  addChild: 'Child bounty added',
  proposeChildCurator: 'Child curator asked',
  acceptChildCurator: 'Child curator role accepted',
  awardChild: 'Child bounty awarded',
  claimChild: 'Child bounty paid out',
  unassignChildCurator: 'Child curator stood down',
  closeChild: 'Child bounty closed',
  propose: 'Referendum opened',
  editMetadata: 'Referendum text updated',
  batch: 'All of it went through',
}

/** What this tab has sent, as a heading and the lines under it. */
export interface DescribeOptions {
  /**
   * Addresses in full rather than shortened. What is about to be signed has to
   * be checked against something, and two addresses that share a head and a
   * tail are cheap to come by.
   */
  whole?: boolean
}

export interface Described {
  title: string
  fields: CallArg[]
}

/** Field order is the order it is written in, which is the order it reads in. */
const row = (fields: Record<string, string>): CallArg[] =>
  Object.entries(fields).map(([name, value]) => ({ name, value }))

/** A call folded onto one line, for a batch that would otherwise nest a table. */
const line = (part: Described) => part.fields.map((field) => field.value).join(', ')

export function describe(
  operation: Operation,
  symbol: string,
  options: DescribeOptions = {},
): Described {
  const track = (id: number) => `Track ${id}`
  const amount = (planck: bigint) => `${formatAmount(planck, { precision: 4 })} ${symbol}`
  const who = (address: string) => shorten(address, { full: options.whole })

  // How many of the set have to sign. This tab has no idea how many already
  // have, and a bare ratio here reads as though it did
  const signatures = (threshold: number, others: string[]) =>
    `any ${threshold} of ${others.length + 1}`

  switch (operation.kind) {
    case 'transfer':
      return {
        title: 'Transfer',
        fields: row({ amount: amount(operation.amount), to: who(operation.to) }),
      }
    case 'transferAll':
      return {
        title: 'Transfer all',
        fields: row({ amount: 'everything', to: who(operation.to) }),
      }
    case 'claim':
      return { title: 'Claim an EVM balance', fields: row({ for: who(operation.h160) }) }
    case 'claimFallback':
      return { title: 'Claim from the EVM address', fields: row({ to: who(operation.to) }) }
    case 'sendToken': {
      const { token } = operation
      return {
        title: `Send ${token.symbol}`,
        fields: row({
          amount: `${formatAmount(operation.amount, { decimals: token.decimals, precision: token.decimals, pad: false })} ${token.symbol}`,
          to: who(operation.to),
        }),
      }
    }
    case 'delegate':
      return {
        title: 'Delegate votes',
        fields: row({
          track: track(operation.delegation.track),
          to: who(operation.delegation.to),
          amount: amount(operation.delegation.amount),
          conviction: weightOf(operation.delegation.conviction),
        }),
      }
    case 'undelegate':
      return { title: 'Take a delegation back', fields: row({ track: track(operation.track) }) }
    case 'addProxy':
      return {
        title: 'Add proxy',
        fields: row({ type: operation.proxy.type, to: who(operation.proxy.delegate) }),
      }
    case 'removeProxy':
      return {
        title: 'Remove proxy',
        fields: row({ type: operation.proxy.type, to: who(operation.proxy.delegate) }),
      }
    case 'registerIdentity':
      return {
        title: 'Set identity',
        fields: row(
          operation.pay
            ? {
                'filled in': filled(operation.info),
                'checked for': amount(operation.pay.amount),
                'paid to': who(operation.pay.to),
              }
            : operation.registrar === null
              ? { 'filled in': filled(operation.info) }
              : {
                  'filled in': filled(operation.info),
                  registrar: String(operation.registrar.index),
                  'max fee': amount(operation.registrar.maxFee),
                },
        ),
      }
    case 'setSubs':
      // A row apiece, since what a sub is called and where it lives is the
      // whole of what this call carries
      return {
        title: 'Set the sub accounts',
        fields:
          operation.subs.length === 0
            ? row({ subs: 'none' })
            : operation.subs.map((sub) => ({ name: sub.name || 'no name', value: who(sub.address) })),
      }
    case 'proposeBounty':
      return {
        title: 'Propose a bounty',
        fields: row({ amount: amount(operation.value), for: operation.description }),
      }
    case 'acceptCurator':
      return { title: 'Take on a bounty', fields: row({ bounty: String(operation.bounty) }) }
    case 'awardBounty':
      return {
        title: 'Award a bounty',
        fields: row({ bounty: String(operation.bounty), to: who(operation.beneficiary) }),
      }
    case 'claimBounty':
      return { title: 'Claim a bounty', fields: row({ bounty: String(operation.bounty) }) }
    case 'unassignCurator':
      return { title: 'Stand down as curator', fields: row({ bounty: String(operation.bounty) }) }
    case 'extendBounty':
      return { title: 'Extend a bounty', fields: row({ bounty: String(operation.bounty) }) }
    case 'addChild':
      return {
        title: 'Add a child bounty',
        fields: row({ 'out of bounty': String(operation.bounty), amount: amount(operation.value) }),
      }
    case 'proposeChildCurator':
      return {
        title: 'Ask somebody to curate a child bounty',
        fields: row({
          bounty: `${operation.bounty}.${operation.child}`,
          curator: who(operation.curator),
          fee: amount(operation.fee),
        }),
      }
    case 'acceptChildCurator':
      return {
        title: 'Take on a child bounty',
        fields: row({ bounty: `${operation.bounty}.${operation.child}` }),
      }
    case 'awardChild':
      return {
        title: 'Award a child bounty',
        fields: row({
          bounty: `${operation.bounty}.${operation.child}`,
          to: who(operation.beneficiary),
        }),
      }
    case 'claimChild':
      return {
        title: 'Claim a child bounty',
        fields: row({ bounty: `${operation.bounty}.${operation.child}` }),
      }
    case 'unassignChildCurator':
      return {
        title: 'Stand down from a child bounty',
        fields: row({ bounty: `${operation.bounty}.${operation.child}` }),
      }
    case 'closeChild':
      return {
        title: 'Close a child bounty',
        fields: row({ bounty: `${operation.bounty}.${operation.child}` }),
      }
    case 'vest':
      return { title: 'Unlock vested balance', fields: [] }
    case 'vestOther':
      return { title: 'Unlock vested balance', fields: row({ for: who(operation.target) }) }
    case 'vestedTransfer':
      return {
        title: 'Grant a vesting schedule',
        fields: row({
          amount: amount(operation.schedule.locked),
          to: who(operation.to),
          ends: `block ${endsAt(operation.schedule).toLocaleString('en-US')}`,
        }),
      }
    case 'quitSub':
      return { title: 'Reject the parent identity', fields: [] }
    case 'clearIdentity':
      return { title: 'Clear identity', fields: [] }
    case 'requestJudgement':
      return {
        title: 'Ask a registrar',
        fields: row({
          registrar: String(operation.registrar),
          'max fee': amount(operation.maxFee),
        }),
      }
    case 'provideJudgement':
      return {
        title: 'Judge an identity',
        fields: row({
          registrar: String(operation.registrar),
          target: who(operation.target),
          judgement: operation.judgement,
          'filled in': filled(operation.info),
        }),
      }
    case 'cancelJudgement':
      return { title: 'Withdraw the request', fields: row({ registrar: String(operation.registrar) }) }
    case 'setFee':
      return {
        title: 'Set the judgement fee',
        fields: row({ registrar: String(operation.registrar), fee: amount(operation.fee) }),
      }
    case 'setKeys':
      return {
        title: 'Set session keys',
        fields: row({ keys: shorten(operation.keys, { full: options.whole }) }),
      }
    case 'lockStake':
      return { title: 'Join the validator set', fields: [] }
    case 'requestExit':
      return { title: 'Leave the validator set', fields: [] }
    case 'vote':
      return {
        title: `Vote on referendum ${operation.poll}`,
        fields: row(
          operation.ballot.kind === 'abstain'
            ? { vote: 'abstain', amount: amount(operation.ballot.amount) }
            : {
                vote: operation.ballot.kind,
                amount: amount(operation.ballot.amount),
                conviction: weightOf(operation.ballot.conviction),
              },
        ),
      }
    case 'removeVote':
      return {
        title: `Take back the vote on ${operation.poll}`,
        fields: row({ track: track(operation.track) }),
      }
    case 'removeOtherVote':
      return {
        title: `Take back the vote on ${operation.poll}`,
        fields: row({ track: track(operation.track), for: who(operation.target) }),
      }
    case 'unlock':
      return {
        title: 'Unlock',
        fields: row({ track: track(operation.track), for: who(operation.target) }),
      }
    case 'decisionDeposit':
      return { title: 'Place the decision deposit', fields: row({ referendum: String(operation.poll) }) }
    case 'payout':
      return { title: 'Pay out a treasury spend', fields: row({ spend: String(operation.spend) }) }
    case 'refundSubmission':
      return {
        title: 'Return the submission deposit',
        fields: row({ referendum: String(operation.poll) }),
      }
    case 'refundDecision':
      return {
        title: 'Return the decision deposit',
        fields: row({ referendum: String(operation.poll) }),
      }
    case 'unnotePreimage':
      return { title: 'Clear a preimage', fields: row({ preimage: operation.hash }) }
    case 'multisigApprove': {
      const inner = describe(operation.call, symbol, options)
      return {
        title: `Sign ${inner.title.toLowerCase()}`,
        fields: [
          ...inner.fields,
          { name: 'signatures', value: signatures(operation.threshold, operation.others) },
        ],
      }
    }
    case 'multisigApproveData':
      return {
        title: 'Sign a call this multisig has waiting',
        fields: row({
          call: operation.label,
          signatures: signatures(operation.threshold, operation.others),
        }),
      }
    case 'multisigCancel':
      return {
        title: 'Call off a multisig call',
        fields: row({ call: operation.callHash }),
      }
    case 'asProxy': {
      const inner = describe(operation.call, symbol, options)
      return { title: inner.title, fields: [...inner.fields, { name: 'as', value: who(operation.real) }] }
    }
    case 'propose':
      return {
        title: 'Open a referendum',
        fields: row({ ...runs(operation.motion, amount, who), track: track(operation.track) }),
      }
    case 'editMetadata':
      return {
        title: `Edit the text of referendum ${operation.poll}`,
        fields: row({ title: operation.title }),
      }
    case 'batch': {
      // Every call is written out, since a count says nothing about where the
      // money went. A title carries what its own fields leave out, such as
      // which referendum a vote is on, so calls only let the header speak for
      // them when they all say the same thing
      const parts = operation.calls.map((call) => describe(call, symbol, options))
      const [first] = parts
      if (!first) return { title: 'Nothing', fields: [] }
      if (parts.length === 1) return first

      const alike = parts.every((part) => part.title === first.title)
      return {
        title: alike ? first.title : `${parts.length} calls`,
        fields: parts.map((part, index) => ({
          name: alike ? String(index + 1) : part.title,
          value: line(part),
        })),
      }
    }
  }
}

function runs(
  motion: Motion,
  amount: (planck: bigint) => string,
  who: (address: string) => string,
): Record<string, string> {
  switch (motion.kind) {
    case 'spend': {
      const asked = motion.payouts.reduce((sum, payout) => sum + payout.amount, 0n)
      const staged = motion.payouts.length > 1 ? { paid: `over ${motion.payouts.length} payouts` } : {}
      // One name when they all go to the same place, a count when they do not
      const payees = new Set(motion.payouts.map((payout) => payout.beneficiary))
      const [only] = [...payees]
      return {
        amount: amount(asked),
        ...staged,
        to: payees.size === 1 && only ? who(only) : `${payees.size} accounts`,
      }
    }
    case 'remark':
      return {}
    case 'cancel':
      return { cancels: String(motion.poll) }
    case 'kill':
      return { kills: String(motion.poll) }
    case 'addRegistrar':
      return { 'adds registrar': who(motion.account) }
    case 'removeRegistrar':
      return { 'removes registrar': String(motion.registrar) }
    case 'addUsernameAuthority':
      return {
        'adds authority': who(motion.authority),
        suffix: motion.suffix,
        allocation: String(motion.allocation),
      }
    case 'removeUsernameAuthority':
      return { 'removes authority': who(motion.authority), suffix: motion.suffix }
  }
}

const filled = (info: IdentityInfo) =>
  IDENTITY_FIELDS.filter((field) => info[field] !== '')
    .map((field) => LABELS[field])
    .join(', ') || 'nothing'
