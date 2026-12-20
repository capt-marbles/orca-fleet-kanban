// Unit tests for generic file-backed action queue, SSH transport, dedupe, stale-badge clearing, and coalescing.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, test } from 'orca/testing'
import {
  appendActionQueueRequest,
  AutomationTriggerCoalescer,
  buildRemoteAppendPythonScript,
  buildSshArgs,
  findRecentDuplicateRequest,
  parseActionQueueConfig,
  parseAppliedJson,
  parseRequestsJsonl,
  readActionQueueConfig,
  readActionQueueSnapshot,
  resolveItemDispatchState,
  validateAutomationId,
  validateRemoteHost,
  type ActionQueueSnapshot,
  type SshExecRunner
} from './action-queue.ts'

const NOW = 1_797_614_500_000
const EXAMPLE_UUID = '00000000-0000-4000-8000-000000000001'

describe('action-queue helpers', () => {
  test('validates remoteHost and responderAutomationId strictly against flag/shell injection', () => {
    assert.equal(validateRemoteHost(''), '')
    assert.equal(validateRemoteHost('  alice@build-box.local  '), 'alice@build-box.local')
    assert.equal(validateRemoteHost('user_1@10.0.0.5:22'), 'user_1@10.0.0.5:22')

    for (const badHost of [
      '-oProxyCommand=id',
      '--help',
      'user@host; rm -rf /',
      'user@host $(whoami)',
      'user@host name',
      'user@host/path'
    ]) {
      assert.throws(() => validateRemoteHost(badHost), /Invalid remoteHost/)
    }

    assert.equal(validateAutomationId(EXAMPLE_UUID), EXAMPLE_UUID)
    assert.throws(() => validateAutomationId('--malicious'), /Invalid responderAutomationId/)
    assert.throws(() => validateAutomationId('id with spaces'), /Invalid responderAutomationId/)
  })

  test('reads config.json dynamically without caching and falls back to empty when missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fleet-queue-cfg-'))
    try {
      const missing = await readActionQueueConfig(dir)
      assert.deepEqual(missing, { responderAutomationId: '', remoteHost: '' })

      await writeFile(
        join(dir, 'config.json'),
        JSON.stringify({ responderAutomationId: EXAMPLE_UUID, remoteHost: '' }),
        'utf8'
      )
      const first = await readActionQueueConfig(dir)
      assert.deepEqual(first, { responderAutomationId: EXAMPLE_UUID, remoteHost: '' })

      // Live edit config.json -> next read reflects changes immediately
      await writeFile(
        join(dir, 'config.json'),
        JSON.stringify({ responderAutomationId: '', remoteHost: 'dev@remote-box' }),
        'utf8'
      )
      const second = await readActionQueueConfig(dir)
      assert.deepEqual(second, { responderAutomationId: '', remoteHost: 'dev@remote-box' })

      // Invalid JSON degrades gracefully
      assert.deepEqual(parseActionQueueConfig('{not-json'), {
        responderAutomationId: '',
        remoteHost: ''
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('enforces 60s dedupe on queued/claiming/dispatched entries while allowing retry on failed or expired', () => {
    const snapshot: ActionQueueSnapshot = {
      requests: [
        {
          id: 'req-old',
          ts: NOW - 90_000,
          kind: 'answer',
          itemNumber: 117,
          botName: 'Atlas',
          title: 'Choose deploy window',
          answer: 'Deploy now',
          question: 'When should we deploy?',
          itemVersion: 3
        },
        {
          id: 'req-failed',
          ts: NOW - 15_000,
          kind: 'answer',
          itemNumber: 117,
          botName: 'Atlas',
          title: 'Choose deploy window',
          answer: 'Wait until Monday',
          question: 'When should we deploy?',
          itemVersion: 3
        },
        {
          id: 'req-queued',
          ts: NOW - 10_000,
          kind: 'answer',
          itemNumber: 117,
          botName: 'Atlas',
          title: 'Choose deploy window',
          answer: 'Deploy now',
          question: 'When should we deploy?',
          itemVersion: 3
        },
        {
          id: 'req-claiming',
          ts: NOW - 5_000,
          kind: 'run',
          itemNumber: 201,
          botName: 'Atlas',
          title: 'Draft notes',
          answer: '',
          question: '',
          itemVersion: 1
        }
      ],
      applied: {
        'req-failed': { status: 'failed', error: 'Transient timeout', appliedAt: NOW - 12_000 },
        'req-claiming': { status: 'claiming', appliedAt: NOW - 4_000 }
      }
    }

    // Same (botName, itemNumber, kind, answer) within 60s and queued -> deduped
    const dupAnswer = findRecentDuplicateRequest(
      snapshot,
      { botName: 'atlas', itemNumber: 117, kind: 'answer', answer: 'Deploy now', itemVersion: 3 },
      NOW
    )
    assert.equal(dupAnswer?.id, 'req-queued')

    // Claiming run within 60s -> deduped
    const dupRun = findRecentDuplicateRequest(
      snapshot,
      { botName: 'Atlas', itemNumber: 201, kind: 'run', answer: '', itemVersion: 1 },
      NOW
    )
    assert.equal(dupRun?.id, 'req-claiming')

    // Failed entry -> NOT deduped (user can retry)
    const retryFailed = findRecentDuplicateRequest(
      snapshot,
      {
        botName: 'Atlas',
        itemNumber: 117,
        kind: 'answer',
        answer: 'Wait until Monday',
        itemVersion: 3
      },
      NOW
    )
    assert.equal(retryFailed, null)

    // After 60s window expires -> NOT deduped
    const expired = findRecentDuplicateRequest(
      snapshot,
      { botName: 'Atlas', itemNumber: 117, kind: 'answer', answer: 'Deploy now', itemVersion: 3 },
      NOW + 65_000
    )
    assert.equal(expired, null)

    // Different itemVersion -> NOT deduped
    const newerVersion = findRecentDuplicateRequest(
      snapshot,
      { botName: 'Atlas', itemNumber: 117, kind: 'answer', answer: 'Deploy now', itemVersion: 4 },
      NOW
    )
    assert.equal(newerVersion, null)
  })

  test('resolves applied.json statuses onto items and clears stale badges on version bump or reopened ask', () => {
    const snapshot: ActionQueueSnapshot = {
      requests: [
        {
          id: 'req-1',
          ts: NOW - 5_000,
          kind: 'answer',
          itemNumber: 117,
          botName: 'Atlas',
          title: 'Choose deploy window',
          answer: 'Deploy now',
          question: 'When should we deploy?',
          itemVersion: 3,
          questionEventId: 'e100'
        }
      ],
      applied: {
        'req-1': { status: 'dispatched', appliedAt: NOW - 2_000, result: 'Delivered to bot' }
      }
    }

    const baseItem = {
      botName: 'Atlas',
      number: 117,
      status: 'needs_you' as const,
      version: 3,
      updatedAt: NOW - 10_000,
      question: {
        eventId: 'e100',
        context: 'Checks passed',
        text: 'When should we deploy?',
        decisions: [{ prompt: 'When should we deploy?', options: [] }]
      }
    }

    // Active matching ask -> dispatched badge attaches
    const active = resolveItemDispatchState(baseItem, snapshot, NOW)
    assert.equal(active?.status, 'dispatched')
    assert.equal(active?.requestId, 'req-1')
    assert.equal(active?.answer, 'Deploy now')

    // Newer item version -> stale badge cleared
    assert.equal(resolveItemDispatchState({ ...baseItem, version: 4 }, snapshot, NOW), null)

    // Item moved out of needs_you -> cleared
    assert.equal(
      resolveItemDispatchState({ ...baseItem, status: 'in_progress' }, snapshot, NOW),
      null
    )

    // Reopened ask with new eventId (even if version didn't have itemVersion recorded) -> cleared
    const snapshotNoVersion: ActionQueueSnapshot = {
      requests: [
        {
          id: 'req-2',
          ts: NOW - 5_000,
          kind: 'answer',
          itemNumber: 117,
          botName: 'Atlas',
          title: 'Choose deploy window',
          answer: 'Deploy now',
          question: 'When should we deploy?'
        }
      ],
      applied: { 'req-2': { status: 'dispatched', appliedAt: NOW - 2_000 } }
    }
    assert.equal(
      resolveItemDispatchState(
        {
          ...baseItem,
          question: {
            eventId: 'e200',
            context: 'Second round',
            text: 'Approve production cutover?',
            decisions: [{ prompt: 'Approve production cutover?', options: [] }]
          }
        },
        snapshotNoVersion,
        NOW
      ),
      null
    )
  })

  test('supports local and mocked SSH append + single-call read with base64 stdin safety', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fleet-queue-io-'))
    try {
      await appendActionQueueRequest({
        queueDir: dir,
        request: {
          id: 'req-local-1',
          ts: NOW,
          kind: 'wake',
          itemNumber: 50,
          botName: 'Nova',
          title: 'Staging soak',
          answer: '',
          question: 'Waiting on soak'
        }
      })
      const raw = await readFile(join(dir, 'requests.jsonl'), 'utf8')
      const parsed = parseRequestsJsonl(raw)
      assert.equal(parsed.length, 1)
      assert.equal(parsed[0].id, 'req-local-1')

      // Mocked SSH transport: verify exact ssh argv, base64 payload, and single read
      const sshCalls: Array<{ args: string[]; stdin: string }> = []
      const remoteReqLine = JSON.stringify({
        id: 'req-ssh-1',
        ts: NOW,
        kind: 'answer',
        itemNumber: 117,
        botName: 'Atlas',
        title: "Quote's & $(cmd) test",
        answer: 'Ship it',
        question: 'Ready?'
      })
      const mockSsh: SshExecRunner = {
        async exec(args, options) {
          sshCalls.push({ args: [...args], stdin: options.stdin })
          if (options.stdin.includes('requestsRaw')) {
            return {
              ok: true,
              stdout: JSON.stringify({
                requestsRaw: `${remoteReqLine}\n`,
                appliedRaw: JSON.stringify({
                  'req-ssh-1': { status: 'claiming', appliedAt: NOW + 500 }
                })
              }),
              stderr: '',
              exitCode: 0
            }
          }
          return { ok: true, stdout: 'OK\n', stderr: '', exitCode: 0 }
        }
      }

      await appendActionQueueRequest({
        queueDir: dir,
        remoteHost: 'ops@studio-box.local',
        sshRunner: mockSsh,
        request: JSON.parse(remoteReqLine)
      })

      assert.deepEqual(sshCalls[0].args, [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=8',
        '--',
        'ops@studio-box.local',
        'python3',
        '-'
      ])
      assert.ok(sshCalls[0].stdin.includes('base64.b64decode'))
      assert.equal(sshCalls[0].stdin.includes('$(cmd)'), false)
      assert.equal(buildSshArgs('ops@studio-box.local')[5], 'ops@studio-box.local')
      assert.ok(buildRemoteAppendPythonScript('{"ok":true}').includes('base64.b64decode'))

      const snap = await readActionQueueSnapshot({
        queueDir: dir,
        remoteHost: 'ops@studio-box.local',
        sshRunner: mockSsh
      })
      assert.equal(sshCalls.length, 2) // 1 append + 1 single-call read for both files
      assert.equal(snap.requests.length, 1)
      assert.equal(snap.requests[0].id, 'req-ssh-1')
      assert.equal(snap.applied['req-ssh-1']?.status, 'claiming')
      assert.equal(parseAppliedJson('{invalid').size, undefined)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('coalesces burst triggers with leading + trailing automation runs and zero dropped requests', async () => {
    const runs: string[] = []
    let runSeq = 0
    const coalescer = new AutomationTriggerCoalescer({
      coalesceMs: 45,
      runAutomation: async (automationId) => {
        runSeq += 1
        runs.push(automationId)
        return { ok: true, runId: `run-${runSeq}` }
      }
    })

    try {
      // Burst of 3 triggers within the coalesce window -> 1 leading immediately, 2 coalesced
      const r1 = await coalescer.trigger(EXAMPLE_UUID)
      const r2 = await coalescer.trigger(EXAMPLE_UUID)
      const r3 = await coalescer.trigger(EXAMPLE_UUID)

      assert.equal(r1.ok, true)
      assert.equal(r1.coalesced, false)
      assert.equal(r1.runId, 'run-1')
      assert.equal(r2.coalesced, true)
      assert.equal(r3.coalesced, true)
      assert.equal(runs.length, 1)

      // Wait for trailing window -> fires exactly once more (total = 2, not 3)
      await new Promise((r) => setTimeout(r, 90))
      assert.equal(runs.length, 2)
      assert.deepEqual(runs, [EXAMPLE_UUID, EXAMPLE_UUID])
    } finally {
      coalescer.dispose()
    }
  })
})
