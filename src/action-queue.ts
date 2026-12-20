// Generic file-backed action queue + coalesced Orca automation dispatcher (local or SSH).
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cleanCliEnv, type CliEnvelope } from './orca-cli.ts'
import type { DispatchStatus, ItemDispatchState, KanbanItem } from './protocol.ts'

export const DEFAULT_ACTION_QUEUE_DIR = join(homedir(), '.orca', 'fleet-kanban-actions')
export const DEDUPE_WINDOW_MS = 60_000
export const TRIGGER_COALESCE_MS = 1_500
export const DISPATCH_STATE_TTL_MS = 15 * 60 * 1000

const REMOTE_HOST_RE = /^[A-Za-z0-9._@:-]+$/
const AUTOMATION_ID_RE = /^[A-Za-z0-9._:-]+$/

export type ActionQueueKind = 'answer' | 'run' | 'wake'

export interface ActionQueueConfig {
  responderAutomationId: string
  remoteHost: string
}

export interface ActionQueueRequest {
  id: string
  ts: number
  kind: ActionQueueKind
  itemNumber: number
  botName: string
  title: string
  answer: string
  question: string
  itemVersion?: number
  questionEventId?: string | null
}

export type AppliedEntryStatus = 'claiming' | 'dispatched' | 'done' | 'deduped' | 'failed'

export interface AppliedEntry {
  status: AppliedEntryStatus
  appliedAt?: number | null
  result?: string | null
  error?: string | null
  itemNumber?: number
  botName?: string
  kind?: ActionQueueKind
}

export interface ActionQueueSnapshot {
  requests: ActionQueueRequest[]
  applied: Record<string, AppliedEntry>
}

export interface SshExecResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number
}

export interface SshExecRunner {
  exec(
    args: readonly string[],
    options: { stdin: string; timeoutMs?: number }
  ): Promise<SshExecResult>
}

export function validateRemoteHost(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('-') || !REMOTE_HOST_RE.test(trimmed)) {
    throw new Error(
      `Invalid remoteHost "${trimmed}": must match [A-Za-z0-9._@:-]+ with no leading "-"`
    )
  }
  return trimmed
}

export function validateAutomationId(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('-') || !AUTOMATION_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid responderAutomationId "${trimmed}": must match [A-Za-z0-9._:-]+ with no leading "-"`
    )
  }
  return trimmed
}

export function parseActionQueueConfig(raw: string): ActionQueueConfig {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { responderAutomationId: '', remoteHost: '' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { responderAutomationId: '', remoteHost: '' }
  }
  const rec = parsed as Record<string, unknown>
  const rawAutoId = typeof rec.responderAutomationId === 'string' ? rec.responderAutomationId : ''
  const rawHost = typeof rec.remoteHost === 'string' ? rec.remoteHost : ''
  return {
    responderAutomationId: validateAutomationId(rawAutoId),
    remoteHost: validateRemoteHost(rawHost)
  }
}

export async function readActionQueueConfig(
  queueDir: string = DEFAULT_ACTION_QUEUE_DIR
): Promise<ActionQueueConfig> {
  const configPath = join(queueDir, 'config.json')
  let raw: string
  try {
    raw = await readFile(configPath, 'utf8')
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    if (code === 'ENOENT') {
      return { responderAutomationId: '', remoteHost: '' }
    }
    throw err
  }
  return parseActionQueueConfig(raw)
}

export function parseTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value <= 0) return null
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value.trim())
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 1e11 ? Math.round(asNum * 1000) : Math.round(asNum)
    }
    const parsed = Date.parse(value.trim())
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function isActionQueueKind(val: unknown): val is ActionQueueKind {
  return val === 'answer' || val === 'run' || val === 'wake'
}

function isAppliedStatus(val: unknown): val is AppliedEntryStatus {
  return (
    val === 'claiming' ||
    val === 'dispatched' ||
    val === 'done' ||
    val === 'deduped' ||
    val === 'failed'
  )
}

export function parseRequestsJsonl(raw: string): ActionQueueRequest[] {
  if (!raw.trim()) return []
  const out: ActionQueueRequest[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const rec = parsed as Record<string, unknown>
    if (typeof rec.id !== 'string' || !rec.id.trim()) continue
    if (!isActionQueueKind(rec.kind)) continue
    if (typeof rec.itemNumber !== 'number' || !Number.isFinite(rec.itemNumber)) continue
    if (typeof rec.botName !== 'string' || !rec.botName.trim()) continue

    const entry: ActionQueueRequest = {
      id: rec.id.trim(),
      ts: parseTimestampMs(rec.ts) ?? 0,
      kind: rec.kind,
      itemNumber: rec.itemNumber,
      botName: rec.botName.trim(),
      title: typeof rec.title === 'string' ? rec.title : '',
      answer: typeof rec.answer === 'string' ? rec.answer : '',
      question: typeof rec.question === 'string' ? rec.question : ''
    }
    if (typeof rec.itemVersion === 'number' && Number.isFinite(rec.itemVersion)) {
      entry.itemVersion = rec.itemVersion
    }
    if (typeof rec.questionEventId === 'string' && rec.questionEventId.trim()) {
      entry.questionEventId = rec.questionEventId.trim()
    }
    out.push(entry)
  }
  return out
}

export function parseAppliedJson(raw: string): Record<string, AppliedEntry> {
  if (!raw.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: Record<string, AppliedEntry> = {}
  for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (!id.trim() || !val || typeof val !== 'object' || Array.isArray(val)) continue
    const rec = val as Record<string, unknown>
    if (!isAppliedStatus(rec.status)) continue
    const entry: AppliedEntry = {
      status: rec.status,
      appliedAt: parseTimestampMs(rec.appliedAt),
      result: typeof rec.result === 'string' ? rec.result : null,
      error: typeof rec.error === 'string' ? rec.error : null
    }
    if (typeof rec.itemNumber === 'number' && Number.isFinite(rec.itemNumber)) {
      entry.itemNumber = rec.itemNumber
    }
    if (typeof rec.botName === 'string' && rec.botName.trim()) {
      entry.botName = rec.botName.trim()
    }
    if (isActionQueueKind(rec.kind)) {
      entry.kind = rec.kind
    }
    out[id.trim()] = entry
  }
  return out
}

export function buildSshArgs(remoteHost: string): string[] {
  const validated = validateRemoteHost(remoteHost)
  if (!validated) {
    throw new Error('remoteHost is required for SSH transport')
  }
  return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '--', validated, 'python3', '-']
}

export function buildRemoteAppendPythonScript(jsonLine: string): string {
  const b64 = Buffer.from(`${jsonLine}\n`, 'utf8').toString('base64')
  return (
    [
      'import base64, pathlib',
      'd = pathlib.Path.home() / ".orca" / "fleet-kanban-actions"',
      'd.mkdir(parents=True, exist_ok=True)',
      `data = base64.b64decode("${b64}")`,
      'with open(d / "requests.jsonl", "ab") as f:',
      '    f.write(data)',
      'print("OK")'
    ].join('\n') + '\n'
  )
}

export function buildRemoteReadPythonScript(): string {
  return (
    [
      'import json, pathlib',
      'd = pathlib.Path.home() / ".orca" / "fleet-kanban-actions"',
      'req = d / "requests.jsonl"',
      'app = d / "applied.json"',
      'out = {',
      '    "requestsRaw": req.read_text(encoding="utf-8", errors="replace") if req.exists() else "",',
      '    "appliedRaw": app.read_text(encoding="utf-8", errors="replace") if app.exists() else ""',
      '}',
      'print(json.dumps(out))'
    ].join('\n') + '\n'
  )
}

export function createProcessSshRunner(binary = 'ssh'): SshExecRunner {
  return {
    exec(args, options): Promise<SshExecResult> {
      const timeoutMs = options.timeoutMs ?? 12_000
      return new Promise((resolve) => {
        const child = spawn(binary, [...args], {
          env: cleanCliEnv(process.env),
          stdio: ['pipe', 'pipe', 'pipe']
        })
        let stdout = ''
        let stderr = ''
        let settled = false
        let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
          if (settled) return
          settled = true
          try {
            child.kill('SIGKILL')
          } catch {
            // ignore
          }
          resolve({
            ok: false,
            stdout,
            stderr: stderr || `ssh timed out after ${timeoutMs}ms`,
            exitCode: 124
          })
        }, timeoutMs)
        ;(timer as unknown as { unref?: () => void }).unref?.()

        const finish = (res: SshExecResult) => {
          if (settled) return
          settled = true
          if (timer) {
            clearTimeout(timer)
            timer = null
          }
          resolve(res)
        }

        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => {
          stdout += chunk
        })
        child.stderr.on('data', (chunk: string) => {
          stderr += chunk
        })
        child.on('error', (err) => {
          finish({
            ok: false,
            stdout,
            stderr: err.message,
            exitCode: 1
          })
        })
        child.on('close', (code) => {
          const exitCode = typeof code === 'number' ? code : 1
          finish({
            ok: exitCode === 0,
            stdout,
            stderr,
            exitCode
          })
        })

        child.stdin.on('error', () => {
          // ignore EPIPE if remote closed early
        })
        child.stdin.end(options.stdin, 'utf8')
      })
    }
  }
}

export async function readActionQueueSnapshot(opts: {
  queueDir: string
  remoteHost?: string
  sshRunner?: SshExecRunner
}): Promise<ActionQueueSnapshot> {
  const remoteHost = validateRemoteHost(opts.remoteHost ?? '')
  if (remoteHost) {
    const runner = opts.sshRunner ?? createProcessSshRunner()
    const res = await runner.exec(buildSshArgs(remoteHost), {
      stdin: buildRemoteReadPythonScript()
    })
    if (!res.ok) {
      throw new Error(
        `SSH queue read from ${remoteHost} failed: ${(res.stderr || res.stdout || `exit ${res.exitCode}`).trim()}`
      )
    }
    const trimmed = res.stdout.trim()
    if (!trimmed) return { requests: [], applied: {} }
    const parsed = JSON.parse(trimmed) as { requestsRaw?: unknown; appliedRaw?: unknown }
    return {
      requests: parseRequestsJsonl(typeof parsed.requestsRaw === 'string' ? parsed.requestsRaw : ''),
      applied: parseAppliedJson(typeof parsed.appliedRaw === 'string' ? parsed.appliedRaw : '')
    }
  }

  const [reqRaw, appRaw] = await Promise.all([
    readFile(join(opts.queueDir, 'requests.jsonl'), 'utf8').catch(() => ''),
    readFile(join(opts.queueDir, 'applied.json'), 'utf8').catch(() => '')
  ])
  return {
    requests: parseRequestsJsonl(reqRaw),
    applied: parseAppliedJson(appRaw)
  }
}

export async function appendActionQueueRequest(opts: {
  queueDir: string
  request: ActionQueueRequest
  remoteHost?: string
  sshRunner?: SshExecRunner
}): Promise<void> {
  const jsonLine = JSON.stringify(opts.request)
  const remoteHost = validateRemoteHost(opts.remoteHost ?? '')
  if (remoteHost) {
    const runner = opts.sshRunner ?? createProcessSshRunner()
    const res = await runner.exec(buildSshArgs(remoteHost), {
      stdin: buildRemoteAppendPythonScript(jsonLine)
    })
    if (!res.ok) {
      throw new Error(
        `SSH queue append to ${remoteHost} failed: ${(res.stderr || res.stdout || `exit ${res.exitCode}`).trim()}`
      )
    }
    return
  }

  await mkdir(opts.queueDir, { recursive: true })
  await appendFile(join(opts.queueDir, 'requests.jsonl'), `${jsonLine}\n`, 'utf8')
}

export function generateRequestId(now: number): string {
  return `req-${now.toString(36)}-${randomUUID().slice(0, 8)}`
}

export function findRecentDuplicateRequest(
  snapshot: ActionQueueSnapshot,
  candidate: {
    botName: string
    itemNumber: number
    kind: ActionQueueKind
    answer: string
    itemVersion?: number
  },
  now: number,
  windowMs = DEDUPE_WINDOW_MS
): ActionQueueRequest | null {
  const targetBot = candidate.botName.trim().toLowerCase()
  const targetAnswer = candidate.answer.trim()

  for (let i = snapshot.requests.length - 1; i >= 0; i -= 1) {
    const req = snapshot.requests[i]
    if (!req) continue
    if (req.itemNumber !== candidate.itemNumber) continue
    if (req.kind !== candidate.kind) continue
    if (req.botName.trim().toLowerCase() !== targetBot) continue
    if (req.answer.trim() !== targetAnswer) continue
    if (now - req.ts > windowMs || req.ts > now + 5_000) continue
    if (
      typeof req.itemVersion === 'number' &&
      typeof candidate.itemVersion === 'number' &&
      req.itemVersion !== candidate.itemVersion
    ) {
      continue
    }

    const applied = snapshot.applied[req.id]
    if (!applied || applied.status === 'claiming' || applied.status === 'dispatched') {
      return req
    }
  }
  return null
}

function doesAnswerRequestMatchCurrentQuestion(
  req: ActionQueueRequest,
  item: Pick<KanbanItem, 'question'>
): boolean {
  const q = item.question
  if (req.questionEventId && q?.eventId && req.questionEventId !== q.eventId) {
    return false
  }
  const reqPrompt = req.question.trim().toLowerCase()
  if (!reqPrompt || !q) return true

  const candidates = [
    q.text,
    q.context,
    q.gist ?? '',
    ...q.decisions.map((d) => d.prompt)
  ]
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

  if (candidates.length === 0) return true
  return candidates.some((c) => c === reqPrompt || c.includes(reqPrompt) || reqPrompt.includes(c))
}

function mapAppliedToDispatchStatus(applied?: AppliedEntry): DispatchStatus {
  if (!applied) return 'queued'
  switch (applied.status) {
    case 'claiming':
      return 'claiming'
    case 'dispatched':
    case 'done':
    case 'deduped':
      return 'dispatched'
    case 'failed':
      return 'failed'
  }
}

export function resolveItemDispatchState(
  item: Pick<KanbanItem, 'botName' | 'number' | 'status' | 'version' | 'updatedAt' | 'question'>,
  snapshot: ActionQueueSnapshot,
  now: number,
  ttlMs = DISPATCH_STATE_TTL_MS
): ItemDispatchState | null {
  const targetBot = item.botName.trim().toLowerCase()

  for (let i = snapshot.requests.length - 1; i >= 0; i -= 1) {
    const req = snapshot.requests[i]
    if (!req) continue
    if (req.itemNumber !== item.number) continue
    if (req.botName.trim().toLowerCase() !== targetBot) continue
    if (req.ts > 0 && now - req.ts > ttlMs) continue

    // Only show dispatch badge while the item is still in the pre-mutation state for that action.
    if (req.kind === 'answer' && item.status !== 'needs_you') continue
    if (req.kind === 'run' && item.status !== 'planned') continue
    if (req.kind === 'wake' && item.status !== 'waiting') continue

    // Clear stale badges once the item's version advances past the version the action targeted.
    if (typeof req.itemVersion === 'number' && item.version > req.itemVersion) {
      continue
    }

    // Clear stale badges if a Needs you item was reopened with a new ask/prompt.
    if (req.kind === 'answer' && !doesAnswerRequestMatchCurrentQuestion(req, item)) {
      continue
    }

    const applied = snapshot.applied[req.id]
    if (
      applied?.status === 'done' &&
      typeof applied.appliedAt === 'number' &&
      item.updatedAt > applied.appliedAt + 1_000
    ) {
      continue
    }

    return {
      requestId: req.id,
      kind: req.kind,
      status: mapAppliedToDispatchStatus(applied),
      ts: req.ts,
      appliedAt: applied?.appliedAt ?? null,
      answer: req.answer || null,
      result: applied?.result ?? null,
      error: applied?.error ?? null
    }
  }
  return null
}

export function extractAutomationRunId(envelope: CliEnvelope): string | null {
  const res = envelope.result
  if (!res || typeof res !== 'object') return null
  const rec = res as Record<string, unknown>
  if (typeof rec.runId === 'string' && rec.runId.trim()) return rec.runId.trim()
  if (typeof rec.id === 'string' && rec.id.trim()) return rec.id.trim()
  const run = rec.run
  if (run && typeof run === 'object') {
    const runRec = run as Record<string, unknown>
    if (typeof runRec.id === 'string' && runRec.id.trim()) return runRec.id.trim()
    if (typeof runRec.runId === 'string' && runRec.runId.trim()) return runRec.runId.trim()
  }
  return null
}

export interface TriggerRunResult {
  ok: boolean
  runId: string | null
  coalesced: boolean
  error?: string
}

/**
 * Leading + trailing trigger coalescer for `orca automations run <id> --json`.
 * Fires immediately on the leading edge, coalesces bursts within `coalesceMs`,
 * and guarantees one trailing run after the window so zero appended requests are dropped.
 */
export class AutomationTriggerCoalescer {
  private readonly coalesceMs: number
  private readonly now: () => number
  private readonly runAutomation: (
    automationId: string
  ) => Promise<{ ok: boolean; runId: string | null; error?: string }>

  private lastTriggerAt = Number.NEGATIVE_INFINITY
  private lastRunId: string | null = null
  private inFlight: Promise<{ ok: boolean; runId: string | null; error?: string }> | null = null
  private trailingTimer: ReturnType<typeof setTimeout> | null = null
  private trailingAutomationId: string | null = null
  private disposed = false

  constructor(opts: {
    coalesceMs?: number
    now?: () => number
    runAutomation: (
      automationId: string
    ) => Promise<{ ok: boolean; runId: string | null; error?: string }>
  }) {
    this.coalesceMs = opts.coalesceMs ?? TRIGGER_COALESCE_MS
    this.now = opts.now ?? (() => Date.now())
    this.runAutomation = opts.runAutomation
  }

  async trigger(automationId: string): Promise<TriggerRunResult> {
    if (this.disposed) {
      return { ok: false, runId: null, coalesced: false, error: 'Automation coalescer disposed' }
    }
    const elapsed = this.now() - this.lastTriggerAt
    if (!this.inFlight && !this.trailingTimer && elapsed >= this.coalesceMs) {
      const res = await this.executeNow(automationId)
      return { ...res, coalesced: false }
    }

    this.trailingAutomationId = automationId
    this.ensureTrailingScheduled()
    return {
      ok: true,
      runId: this.lastRunId,
      coalesced: true
    }
  }

  private executeNow(
    automationId: string
  ): Promise<{ ok: boolean; runId: string | null; error?: string }> {
    this.lastTriggerAt = this.now()
    const runPromise = this.runAutomation(automationId)
      .then((res) => {
        if (res.ok && res.runId) {
          this.lastRunId = res.runId
        }
        return res
      })
      .catch((err) => ({
        ok: false,
        runId: null,
        error: err instanceof Error ? err.message : String(err)
      }))
      .finally(() => {
        this.inFlight = null
        if (!this.disposed && this.trailingAutomationId && !this.trailingTimer) {
          this.ensureTrailingScheduled()
        }
      })
    this.inFlight = runPromise
    return runPromise
  }

  private ensureTrailingScheduled(): void {
    if (this.disposed || this.trailingTimer || !this.trailingAutomationId) return
    const remaining = Math.max(0, this.coalesceMs - (this.now() - this.lastTriggerAt))
    this.trailingTimer = setTimeout(() => {
      this.trailingTimer = null
      if (this.disposed) return
      const nextId = this.trailingAutomationId
      if (!nextId) return
      if (this.inFlight) {
        return
      }
      this.trailingAutomationId = null
      void this.executeNow(nextId)
    }, remaining)
    ;(this.trailingTimer as unknown as { unref?: () => void }).unref?.()
  }

  dispose(): void {
    this.disposed = true
    this.trailingAutomationId = null
    if (this.trailingTimer) {
      clearTimeout(this.trailingTimer)
      this.trailingTimer = null
    }
  }
}
