// Safe execFile wrapper for `orca` CLI (no shell interpolation, session env stripped).
import { execFile } from 'node:child_process'
import type { CliStatus } from './protocol.ts'

export interface CliEnvelope {
  ok: boolean
  result?: unknown
  error?: {
    code?: string
    message?: string
    data?: unknown
  }
  rawStdout: string
  rawStderr: string
  exitCode: number
}

export interface OrcaCliRunner {
  runJson(args: readonly string[], options?: { timeoutMs?: number }): Promise<CliEnvelope>
}

export const STRIPPED_ORCA_ENV_KEYS = [
  'ORCA_SESSION_ID',
  'ORCA_BOT_ID',
  'ORCA_CHAT_ID',
  'ORCA_TERMINAL_HANDLE'
] as const

export function withEnvironmentArgs(
  args: readonly string[],
  environment?: string | null
): string[] {
  const env = (environment ?? '').trim()
  if (!env) return [...args]
  if (args.includes('--environment')) return [...args]
  const jsonIdx = args.lastIndexOf('--json')
  if (jsonIdx >= 0) {
    return [...args.slice(0, jsonIdx), '--environment', env, ...args.slice(jsonIdx)]
  }
  return [...args, '--environment', env]
}

export function cleanCliEnv(
  sourceEnv: Record<string, string | undefined>
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...sourceEnv }
  for (const key of STRIPPED_ORCA_ENV_KEYS) {
    delete env[key]
  }
  return env
}

export function parseCliJsonOutput(stdout: string, stderr: string, exitCode: number): CliEnvelope {
  const candidates = [stdout, stderr]
  for (const raw of candidates) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    // Try full payload first
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
        return {
          ok: Boolean(parsed.ok),
          result: parsed.result,
          error:
            parsed.error && typeof parsed.error === 'object'
              ? (parsed.error as CliEnvelope['error'])
              : undefined,
          rawStdout: stdout,
          rawStderr: stderr,
          exitCode
        }
      }
    } catch {
      // Some Orca CLI commands print JSON on the first line followed by human-readable text.
      const firstBrace = trimmed.indexOf('{')
      const lines = trimmed.split(/\r?\n/)
      for (const line of lines) {
        const lineTrim = line.trim()
        if (!lineTrim.startsWith('{') || !lineTrim.endsWith('}')) continue
        try {
          const parsed = JSON.parse(lineTrim) as Record<string, unknown>
          if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
            return {
              ok: Boolean(parsed.ok),
              result: parsed.result,
              error:
                parsed.error && typeof parsed.error === 'object'
                  ? (parsed.error as CliEnvelope['error'])
                  : undefined,
              rawStdout: stdout,
              rawStderr: stderr,
              exitCode
            }
          }
        } catch {
          // keep scanning
        }
      }
      if (firstBrace >= 0) {
        const lastBrace = trimmed.lastIndexOf('}')
        if (lastBrace > firstBrace) {
          try {
            const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as Record<
              string,
              unknown
            >
            if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
              return {
                ok: Boolean(parsed.ok),
                result: parsed.result,
                error:
                  parsed.error && typeof parsed.error === 'object'
                    ? (parsed.error as CliEnvelope['error'])
                    : undefined,
                rawStdout: stdout,
                rawStderr: stderr,
                exitCode
              }
            }
          } catch {
            // fall through
          }
        }
      }
    }
  }

  return {
    ok: false,
    error: {
      code: exitCode === 0 ? 'invalid_json' : 'cli_error',
      message: (stderr || stdout || `orca exited with code ${exitCode}`).trim()
    },
    rawStdout: stdout,
    rawStderr: stderr,
    exitCode
  }
}

export function isBotChatOnlyWriteError(envelope: CliEnvelope): boolean {
  if (envelope.ok) return false
  const msg = (envelope.error?.message ?? '').toLowerCase()
  return (
    msg.includes('only a bot writes items') ||
    msg.includes("from one of its own chats") ||
    msg.includes("from the bot's chat")
  )
}

export function isStandaloneActionNotPermittedError(message: string | undefined): boolean {
  const msg = (message ?? '').toLowerCase()
  if (!msg) return false
  return (
    msg.includes('orca_terminal_handle') ||
    msg.includes('terminal handle') ||
    msg.includes('terminal_handle') ||
    msg.includes('--from') ||
    msg.includes('caller handle') ||
    msg.includes('sender handle') ||
    msg.includes('sender identity') ||
    msg.includes('cannot determine sender') ||
    msg.includes('no active session') ||
    msg.includes('only a bot writes items') ||
    msg.includes("from one of its own chats") ||
    msg.includes("from the bot's chat") ||
    msg.includes('delivers no mail') ||
    msg.includes('not permitted')
  )
}

export function createProcessOrcaCli(binary = 'orca'): OrcaCliRunner {
  return {
    runJson(args: readonly string[], options?: { timeoutMs?: number }): Promise<CliEnvelope> {
      const timeout = options?.timeoutMs ?? 20_000
      return new Promise((resolve) => {
        execFile(
          binary,
          [...args],
          {
            env: cleanCliEnv(process.env),
            timeout,
            maxBuffer: 16 * 1024 * 1024
          },
          (error, stdout, stderr) => {
            const out = typeof stdout === 'string' ? stdout : String(stdout ?? '')
            const err = typeof stderr === 'string' ? stderr : String(stderr ?? '')
            const exitCode =
              error && typeof (error as { code?: unknown }).code === 'number'
                ? ((error as { code: number }).code as number)
                : error
                  ? 1
                  : 0
            resolve(parseCliJsonOutput(out, err, exitCode))
          }
        )
      })
    }
  }
}

export function extractHandoffMessageId(envelope: CliEnvelope): string | null {
  const res = envelope.result
  if (!res || typeof res !== 'object') return null
  const rec = res as Record<string, unknown>
  if (typeof rec.id === 'string') return rec.id
  if (typeof rec.messageId === 'string') return rec.messageId
  const msg = rec.message
  if (msg && typeof msg === 'object' && typeof (msg as Record<string, unknown>).id === 'string') {
    return (msg as Record<string, unknown>).id as string
  }
  return null
}

export function buildRunPlannedHandoff(params: {
  number: number
  title: string
  expectedVersion: number
  doneMeans?: string | null
}): { subject: string; body: string } {
  const lines = [
    `Owner clicked Run on Fleet Kanban for item #${params.number}: "${params.title}".`,
    `Please move item #${params.number} (expected version ${params.expectedVersion}) to in-progress via \`orca bot item set ${params.number} --expected-version ${params.expectedVersion} --status in-progress\` and begin executing it now.`
  ]
  if (params.doneMeans) {
    lines.push(`Done means: ${params.doneMeans}`)
  }
  return {
    subject: `Run item #${params.number}: ${params.title}`.slice(0, 140),
    body: lines.join('\n\n')
  }
}

export function buildAnswerNeedsYouHandoff(params: {
  number: number
  title: string
  expectedVersion: number
  answer: string
  questionPrompt?: string
}): { subject: string; body: string } {
  const lines = [
    `Owner answered Needs you on Fleet Kanban for item #${params.number}: "${params.title}".`
  ]
  if (params.questionPrompt) {
    lines.push(`Question: ${params.questionPrompt}`)
  }
  lines.push(`Owner decision/reply: ${params.answer}`)
  lines.push(
    `Please record this answer on item #${params.number} (expected version ${params.expectedVersion}) via \`orca bot item set ${params.number} --expected-version ${params.expectedVersion} --status in-progress --comment ...\` and proceed accordingly.`
  )
  return {
    subject: `Owner reply on item #${params.number}`.slice(0, 140),
    body: lines.join('\n\n')
  }
}

export function buildMoveItemHandoff(params: {
  number: number
  expectedVersion: number
  toStatus: CliStatus
  note?: string
  reason?: string
  force?: boolean
  wake?: boolean
}): { subject: string; body: string } {
  const lines = [
    `Owner moved item #${params.number} to "${params.toStatus}" on Fleet Kanban (expected version ${params.expectedVersion}).`
  ]
  if (params.toStatus === 'done') {
    const forceNote = params.force
      ? ` Owner explicitly confirmed closing with open linked work (--force --reason "${params.reason || 'Confirmed on Fleet Kanban'}").`
      : ''
    lines.push(
      `Please close item #${params.number} with \`orca bot item done ${params.number}${params.note ? ` --note ...` : ''}${params.force ? ' --force --reason ...' : ''}\`.${forceNote}`
    )
  } else if (params.toStatus === 'canceled') {
    lines.push(
      `Please cancel item #${params.number} with \`orca bot item cancel ${params.number} --reason "${params.reason || 'Canceled from Fleet Kanban'}"${params.force ? ' --force' : ''}\`.`
    )
  } else if (params.toStatus === 'waiting') {
    lines.push(
      `Please update item #${params.number} to waiting via \`orca bot item set ${params.number} --expected-version ${params.expectedVersion} --status waiting --note "${params.note || 'Paused on Fleet Kanban'}"\`.`
    )
  } else {
    lines.push(
      `Please update item #${params.number} to ${params.toStatus} via \`orca bot item set ${params.number} --expected-version ${params.expectedVersion} --status ${params.toStatus}\`.${
        params.wake ? ' Begin work now.' : ''
      }`
    )
  }
  if (params.note) lines.push(`Note: ${params.note}`)
  if (params.reason) lines.push(`Reason: ${params.reason}`)
  return {
    subject: `Move item #${params.number} -> ${params.toStatus}`.slice(0, 140),
    body: lines.join('\n\n')
  }
}

export function buildCreateItemHandoff(params: {
  title: string
  description?: string
  doneMeans?: string
  runImmediately?: boolean
}): { subject: string; body: string } {
  const targetStatus = params.runImmediately ? 'in-progress' : 'planned'
  const lines = [
    `Owner created a new ${targetStatus} task for you from Orca Fleet Kanban.`,
    `Title: ${params.title}`
  ]
  if (params.doneMeans) lines.push(`Done means: ${params.doneMeans}`)
  if (params.description) lines.push(`Description: ${params.description}`)
  if (params.runImmediately) {
    lines.push(
      `Please run \`orca bot item add --title ... --status in-progress\` with these details and start executing right away.`
    )
  } else {
    lines.push(
      `Please run \`orca bot item add --title ... --status planned\` with these details and leave it in Planned until the owner clicks Run (do not start executing yet).`
    )
  }
  return {
    subject: `${params.runImmediately ? 'New active task' : 'Create planned item'}: ${params.title}`.slice(
      0,
      140
    ),
    body: lines.join('\n\n')
  }
}
