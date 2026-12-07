import { useEffect, useRef } from 'react'
import type { Agent, AgentTask } from '../../../types/agents.ts'
import { formatElapsed } from '../../../utils/agents.ts'
import './agent-office.scss'

const COLUMNS = 4
const ROOM_W = 228
const ROOM_H = 176
const GAP = 14
const MARGIN = 14
const U = 4

const rows = (count: number) => Math.ceil(count / COLUMNS)
const canvasSize = (count: number) => ({
  width: MARGIN * 2 + COLUMNS * ROOM_W + (COLUMNS - 1) * GAP,
  height: MARGIN * 2 + rows(count) * ROOM_H + (rows(count) - 1) * GAP,
})

const roomOrigin = (index: number) => ({
  x: MARGIN + (index % COLUMNS) * (ROOM_W + GAP),
  y: MARGIN + Math.floor(index / COLUMNS) * (ROOM_H + GAP),
})

const STATUS_LABEL = { idle: 'LIBRE', working: 'TRABAJANDO', waiting_user: 'TE NECESITA' } as const
const FONT = '600 12px ui-monospace, "SF Mono", Menlo, monospace'

interface AgentOfficeProps {
  agents: Agent[]
  tasks: AgentTask[]
  selectedId?: number
  onSelect: (id: number) => void
}

const px = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string) => {
  ctx.fillStyle = color
  ctx.fillRect(x, y, w, h)
}

const drawRoom = (
  ctx: CanvasRenderingContext2D,
  agent: Agent,
  task: AgentTask | undefined,
  origin: { x: number; y: number },
  frame: number,
  selected: boolean,
  now: number,
) => {
  const { x, y } = origin
  const working = agent.status === 'working'
  const waiting = agent.status === 'waiting_user'

  px(ctx, x, y, ROOM_W, ROOM_H, '#14171a')
  for (let ty = 0; ty < ROOM_H; ty += 16) {
    for (let tx = 0; tx < ROOM_W; tx += 16) {
      px(ctx, x + tx, y + ty, 16, 16, (tx + ty) % 32 === 0 ? '#1b1f23' : '#171a1e')
    }
  }
  px(ctx, x, y, ROOM_W, 28, '#0d0f11')
  ctx.strokeStyle = selected ? '#f4f4f5' : working ? agent.color : '#2f353b'
  ctx.lineWidth = selected ? 3 : 2
  ctx.strokeRect(x + 1, y + 1, ROOM_W - 2, ROOM_H - 2)

  ctx.font = FONT
  ctx.textBaseline = 'middle'
  ctx.fillStyle = agent.color
  ctx.fillText(agent.name.toUpperCase(), x + 10, y + 14)
  ctx.fillStyle = '#71717a'
  ctx.textAlign = 'right'
  ctx.fillText(`LV ${agent.level}`, x + ROOM_W - 10, y + 14)
  ctx.textAlign = 'left'

  const deskX = x + ROOM_W / 2 - 14 * U
  const deskY = y + 56
  px(ctx, deskX, deskY, 28 * U, 8 * U, '#8a7a55')
  px(ctx, deskX, deskY + 8 * U, 28 * U, U, '#5c5238')
  px(ctx, deskX + 7 * U, deskY - 9 * U, 14 * U, 9 * U, '#2a2f35')
  const lit = working || waiting
  px(ctx, deskX + 8 * U, deskY - 8 * U, 12 * U, 7 * U, lit ? (waiting ? '#78350f' : '#0e7490') : '#0b0d0f')
  if (working) {
    for (let line = 0; line < 4; line += 1) {
      const width = 3 + ((frame + line * 3) % 8)
      px(ctx, deskX + 9 * U, deskY - 7 * U + line * 1.5 * U, width * U * 0.8, U * 0.7, agent.color)
    }
  }
  if (waiting && frame % 6 < 3) px(ctx, deskX + 13 * U, deskY - 7 * U, 2 * U, 5 * U, '#fcd34d')

  const chairY = deskY + 12 * U
  px(ctx, x + ROOM_W / 2 - 4 * U, chairY, 8 * U, 7 * U, '#3a424a')
  px(ctx, x + ROOM_W / 2 - 5 * U, chairY + 7 * U, 10 * U, U, '#252a30')

  const bob = working ? (frame % 4 < 2 ? 0 : -U / 2) : 0
  const cx = x + ROOM_W / 2
  px(ctx, cx - 3 * U, chairY - 6 * U + bob, 6 * U, 6 * U, '#e8c9a0')
  px(ctx, cx - 3 * U, chairY - 7 * U + bob, 6 * U, 2 * U, agent.color)
  px(ctx, cx - 4 * U, chairY + bob, 8 * U, 7 * U, agent.color)
  if (!lit) {
    ctx.fillStyle = '#71717a'
    ctx.fillText(frame % 12 < 6 ? 'z' : 'zZ', cx + 5 * U, chairY - 8 * U)
  }

  const label = STATUS_LABEL[agent.status]
  const labelColor = working ? '#34d399' : waiting ? '#fcd34d' : '#71717a'
  px(ctx, x + 8, y + ROOM_H - 36, ROOM_W - 16, 28, '#0d0f11')
  ctx.fillStyle = labelColor
  ctx.fillText(label, x + 14, y + ROOM_H - 26)
  if (task?.startedAt && lit) {
    ctx.textAlign = 'right'
    ctx.fillText(formatElapsed(task.startedAt, now), x + ROOM_W - 14, y + ROOM_H - 26)
    ctx.textAlign = 'left'
  }
  ctx.fillStyle = '#a1a1aa'
  const detail = task ? `${task.ticketKey ?? 'Tarea'} · ${task.portal ?? 'sin portal'}` : (agent.activity ?? agent.role)
  ctx.fillText(detail.length > 30 ? `${detail.slice(0, 29)}…` : detail, x + 14, y + ROOM_H - 13)
}

const drawLinks = (ctx: CanvasRenderingContext2D, agents: Agent[], tasks: AgentTask[], frame: number) => {
  const center = (agent: Agent) => {
    const origin = roomOrigin(agents.indexOf(agent))
    return { x: origin.x + ROOM_W / 2, y: origin.y + ROOM_H / 2 }
  }
  ctx.save()
  ctx.setLineDash([6, 6])
  ctx.lineDashOffset = -frame * 2
  ctx.lineWidth = 2
  for (const task of tasks.filter((item) => item.status === 'running')) {
    const owner = agents.find((agent) => agent.id === task.agentId)
    if (!owner) continue
    for (const slug of task.collaborators) {
      const helper = agents.find((agent) => agent.slug === slug)
      if (!helper) continue
      const from = center(owner)
      const to = center(helper)
      ctx.strokeStyle = `${owner.color}aa`
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x, to.y)
      ctx.stroke()
    }
  }
  ctx.restore()
}

export function AgentOffice({ agents, tasks, selectedId, onSelect }: AgentOfficeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef({ agents, tasks, selectedId })
  useEffect(() => {
    stateRef.current = { agents, tasks, selectedId }
  })
  const size = canvasSize(agents.length)

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let frame = 0
    let timer: number | undefined

    const paint = () => {
      const state = stateRef.current
      const now = Date.now()
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      px(ctx, 0, 0, canvas.width, canvas.height, '#0a0a0a')
      state.agents.forEach((agent, index) => {
        const task = state.tasks.find((item) => item.id === (agent.currentTaskId ?? agent.helpingTaskId))
        drawRoom(ctx, agent, task, roomOrigin(index), frame, agent.id === state.selectedId, now)
      })
      drawLinks(ctx, state.agents, state.tasks, frame)
      frame += 1
    }

    paint()
    if (!reduced) timer = window.setInterval(paint, 180)
    else timer = window.setInterval(paint, 1000)
    return () => window.clearInterval(timer)
  }, [])

  const handleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = ((event.clientX - rect.left) / rect.width) * size.width
    const y = ((event.clientY - rect.top) / rect.height) * size.height
    const index = agents.findIndex((_, position) => {
      const origin = roomOrigin(position)
      return x >= origin.x && x <= origin.x + ROOM_W && y >= origin.y && y <= origin.y + ROOM_H
    })
    if (index >= 0) onSelect(agents[index].id)
  }

  const working = agents.filter((agent) => agent.status === 'working').length
  const waiting = agents.filter((agent) => agent.status === 'waiting_user').length

  return (
    <canvas
      ref={canvasRef}
      className="agent-office"
      width={size.width}
      height={size.height}
      role="img"
      aria-label={`Oficina de agentes: ${working} trabajando, ${waiting} esperándote, ${agents.length - working - waiting} libres. Usa la lista de agentes para seleccionar uno con el teclado.`}
      onClick={handleClick}
    />
  )
}
