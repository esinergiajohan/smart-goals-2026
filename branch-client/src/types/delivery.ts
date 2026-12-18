export type DeliveryStage = 'planned' | 'reviewing' | 'review_failed' | 'ready' | 'promoted' | 'partial'
export type DeliveryRole = 'test' | 'dev' | 'stg'

export interface DeliveryTarget {
  role: DeliveryRole
  branch: string
  destination: string
  start: string
  exists: 'no' | 'local' | 'remote'
  push: boolean
  ok: boolean
  outcome: string
  ci?: string
}

export interface DeliveryPlan {
  taskId: number
  ticketKey: string
  repositoryId: number
  portal: string
  workBranch: string
  head: string
  hosting: string
  canPush: boolean
  files: string[]
  message: string
  commits: string[]
  targets: DeliveryTarget[]
  deploy: string[]
  blockers: string[]
  warnings: string[]
  hash: string
  createdAt: string
}

export interface DeliveryPull {
  role: DeliveryRole
  number: number
  url: string
  created: boolean
}

export interface Delivery {
  taskId: number
  ticketKey: string
  stage: DeliveryStage
  plan: DeliveryPlan
  title?: string
  reviewId?: number
  pulls: DeliveryPull[]
  branches: Partial<Record<DeliveryRole, string>>
  note?: string
  updatedAt: string
}
