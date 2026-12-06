export type Status = 'open' | 'won' | 'lost'

export interface ClientRow {
  id: string
  name: string
  company: string
  status: Status
  calls: number
  created_at?: string
  product_id?: string | null
}

export interface CallRow {
  id: string
  created_at: string
  summary: string
  product_name: string
  duration_sec: number
  client?: string
  company?: string
}

export interface Turn { ch: 'me' | 'prospect'; text: string }
export interface CardData { id?: number; tone: string; line: string; why: string; technique: string; at?: number; used?: boolean | null; confidence?: 'high' | 'low' }

export type Outcome = 'unknown' | 'closed' | 'lost' | 'follow_up'
export interface GoalOption { id: string; label: string }

export interface CallDetail {
  id: string
  created_at: string
  summary: string
  product_name: string
  duration_sec: number
  deal_id: string | null
  transcript: Turn[]
  cards: CardData[]
  goal?: string
  outcome?: Outcome
  saved_deal?: boolean | null
  saved_deal_note?: string
  deals?: { name: string; company: string } | null
}

export interface ClientDetail {
  id: string
  name: string
  company: string
  status: Status
  notes: string
  close_amount?: number | null
  close_reason?: string
  calls: { id: string; created_at: string; summary: string; duration_sec: number }[]
}

export interface DocumentRow { id: string; name: string; content: string; scope: 'global' | 'deal'; deal_id: string | null; created_at?: string }
export interface Product { id: string; name: string; content?: string }

export interface HomeData {
  email: string
  stats: { total: number; open: number; won: number; lost: number }
  recentClients: ClientRow[]
  recentCalls: (CallRow & { client: string })[]
}

export interface Me {
  email: string
  name: string
  tone: string
  framework: string
  signature_phrases: string
  never_say: string
  hasProducts: boolean
  hasClients: boolean
  productTemplate: string
}

// live-call streaming event from /events
export type LiveEvent =
  | { type: 'transcript'; ch: 'me' | 'prospect'; text: string }
  | { type: 'interim'; ch: 'me' | 'prospect'; text: string }
  | { type: 'card-stream'; id?: number; tone: string; line: string; why: string; technique: string; done: boolean }
  | { type: 'card-meta'; id: number; why: string; technique: string; confidence: 'low' | 'high' }
  | { type: 'status'; msg: string }
