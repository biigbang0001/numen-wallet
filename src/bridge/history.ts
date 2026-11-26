import { create } from 'zustand'
import { replaceBigInt, reviveBigInt } from '@/lib/json'

const STORAGE_KEY = 'numen-wallet-bridge-v1'

export type BridgeDirection = 'n2b' | 'b2n'

export interface BridgeRecord {
  id: string
  evmChainId: number
  direction: BridgeDirection
  amount: bigint
  recipient: string
  hash: string
  at: number
}

interface BridgeHistoryState {
  records: BridgeRecord[]
  add: (entry: Omit<BridgeRecord, 'id' | 'at'>) => void
}

function read(): BridgeRecord[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw, reviveBigInt) : []
    return Array.isArray(parsed) ? (parsed as BridgeRecord[]) : []
  } catch {
    return []
  }
}

function write(records: BridgeRecord[]): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(records, replaceBigInt))
  } catch {
    // Losing the session list does not affect the submitted transaction
  }
}

let counter = 0

export const useBridgeHistory = create<BridgeHistoryState>((set, get) => ({
  records: read(),
  add: (entry) => {
    const next: BridgeRecord = {
      ...entry,
      id: `b${(counter += 1)}-${Date.now()}`,
      at: Date.now(),
    }
    const records = [next, ...get().records]
    write(records)
    set({ records })
  },
}))
