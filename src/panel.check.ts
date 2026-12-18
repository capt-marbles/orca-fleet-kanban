// Check scenarios for `orca plugin check` covering empty, active fleet, Needs you, and error states.
import { defineCheck, hostError } from 'orca/testing'
import type { BoardState } from './protocol.ts'

const NOW = 1_797_614_500_000

const EMPTY_BOARD: BoardState = {
  generatedAt: NOW,
  bots: [],
  items: [],
  pendingCreations: [],
  summary: {
    totalOpen: 0,
    needsYou: 0,
    inProgress: 0,
    waiting: 0,
    planned: 0,
    done: 0,
    canceled: 0,
    activeWorkers: 0,
    botCount: 0
  },
  warnings: []
}

const ACTIVE_FLEET_BOARD: BoardState = {
  generatedAt: NOW,
  bots: [
    {
      id: 'bot-atlas',
      name: 'Atlas',
      agent: 'antigravity',
      paused: false,
      linked: [],
      specialty: 'Platform & release coordinator',
      openCount: 3,
      needsYouCount: 0,
      inProgressCount: 1,
      waitingCount: 1,
      plannedCount: 1,
      doneCount: 4,
      activeWorkerCount: 1
    },
    {
      id: 'bot-nova',
      name: 'Nova',
      agent: 'codex',
      paused: false,
      linked: ['Slack'],
      specialty: 'Docs & developer experience',
      openCount: 1,
      needsYouCount: 0,
      inProgressCount: 1,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 12,
      activeWorkerCount: 1
    }
  ],
  items: [
    {
      uid: 'uid-186',
      number: 186,
      botId: 'bot-atlas',
      botName: 'Atlas',
      botAgent: 'antigravity',
      title: 'Ship zero-downtime edge router upgrade',
      description: 'Roll out HTTP/3 connection draining across edge clusters.',
      doneMeans: 'Validated canary metrics and published release notes.',
      status: 'in_progress',
      chatId: 'chat-atlas',
      chatTitle: 'Home',
      question: null,
      waitingNote: null,
      waitingAt: null,
      closeNote: null,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_541f498eb545',
          title: 'Ship zero-downtime edge router upgrade',
          state: 'working',
          agent: 'antigravity'
        }
      ],
      activeWorkers: [
        {
          id: 'w-1',
          dispatchId: 'ctx_541f498eb545',
          title: 'Ship zero-downtime edge router upgrade',
          agent: 'antigravity',
          state: 'working',
          workspace: 'edge-router',
          botName: 'Atlas'
        }
      ],
      subtasks: [
        { id: 'st-1', text: 'Run graceful drain integration suite', done: true, createdAt: NOW - 300_000 },
        { id: 'st-2', text: 'Verify p99 latency under canary load', done: true, createdAt: NOW - 200_000 },
        { id: 'st-3', text: 'Tag v2.4.0 release and publish changelog', done: false, createdAt: NOW - 100_000 }
      ],
      subtaskProgress: { done: 2, total: 3 },
      version: 3,
      createdAt: NOW - 1_800_000,
      updatedAt: NOW - 60_000,
      lastActivityAt: NOW - 60_000,
      closedAt: null,
      pendingAction: null
    },
    {
      uid: 'uid-89',
      number: 89,
      botId: 'bot-atlas',
      botName: 'Atlas',
      botAgent: 'antigravity',
      title: 'Evaluate CDN caching tier for static docs',
      description: null,
      doneMeans: 'Compare regional cache hit ratios and select default TTL policy.',
      status: 'waiting',
      chatId: 'chat-atlas',
      chatTitle: 'Home',
      question: null,
      waitingNote: 'Waiting for 24h cache hit-rate sample from staging CDN; wakes tomorrow 10:00.',
      waitingAt: NOW - 3_600_000,
      closeNote: null,
      links: [],
      activeWorkers: [],
      subtasks: [],
      subtaskProgress: { done: 0, total: 0 },
      version: 4,
      createdAt: NOW - 86_400_000,
      updatedAt: NOW - 3_600_000,
      lastActivityAt: NOW - 3_600_000,
      closedAt: null,
      pendingAction: null
    },
    {
      uid: 'uid-201',
      number: 201,
      botId: 'bot-atlas',
      botName: 'Atlas',
      botAgent: 'antigravity',
      title: 'Publish Q2 open-source benchmark report',
      description: null,
      doneMeans: 'Report published with reproducible harness scripts and charts.',
      status: 'planned',
      chatId: 'chat-atlas',
      chatTitle: 'Home',
      question: null,
      waitingNote: null,
      waitingAt: null,
      closeNote: null,
      links: [],
      activeWorkers: [],
      subtasks: [],
      subtaskProgress: { done: 0, total: 0 },
      version: 1,
      createdAt: NOW - 7_200_000,
      updatedAt: NOW - 7_200_000,
      lastActivityAt: NOW - 7_200_000,
      closedAt: null,
      pendingAction: null
    }
  ],
  pendingCreations: [],
  summary: {
    totalOpen: 3,
    needsYou: 0,
    inProgress: 1,
    waiting: 1,
    planned: 1,
    done: 16,
    canceled: 0,
    activeWorkers: 2,
    botCount: 2
  },
  warnings: []
}

const NEEDS_YOU_BOARD: BoardState = {
  ...ACTIVE_FLEET_BOARD,
  bots: ACTIVE_FLEET_BOARD.bots.map((b, i) =>
    i === 0 ? { ...b, needsYouCount: 1, openCount: b.openCount + 1 } : b
  ),
  items: [
    {
      uid: 'uid-117',
      number: 117,
      botId: 'bot-atlas',
      botName: 'Atlas',
      botAgent: 'antigravity',
      title: 'Approve production cutover window for EU-Central',
      description: null,
      doneMeans: 'Owner picks the cutover window so workers can execute.',
      status: 'needs_you',
      chatId: 'chat-atlas',
      chatTitle: 'Home',
      question: {
        eventId: 'e1067',
        context: 'Preflight checks passed across all 4 regions with zero regressions.',
        text: 'Which cutover window should we use?',
        gist: 'Preflight checks passed across all 4 regions with zero regressions.',
        decisions: [
          {
            prompt: 'Which cutover window should we use?',
            options: [
              { label: 'Execute now (low traffic)', recommended: true },
              { label: 'Wait until 03:00 UTC maintenance window', recommended: false },
              { label: 'Hold cutover until Monday', recommended: false }
            ]
          }
        ]
      },
      waitingNote: null,
      waitingAt: null,
      closeNote: null,
      links: [],
      activeWorkers: [],
      subtasks: [],
      subtaskProgress: { done: 0, total: 0 },
      version: 3,
      createdAt: NOW - 5_400_000,
      updatedAt: NOW - 120_000,
      lastActivityAt: NOW - 120_000,
      closedAt: null,
      pendingAction: null
    },
    ...ACTIVE_FLEET_BOARD.items
  ],
  summary: {
    ...ACTIVE_FLEET_BOARD.summary,
    totalOpen: 4,
    needsYou: 1
  }
}

const LONG_NEEDS_YOU_BOARD: BoardState = {
  ...ACTIVE_FLEET_BOARD,
  bots: [
    ...ACTIVE_FLEET_BOARD.bots,
    {
      id: 'bot-aria',
      name: 'Aria',
      agent: 'codex',
      paused: false,
      linked: [],
      specialty: 'Frontend & design systems',
      openCount: 1,
      needsYouCount: 1,
      inProgressCount: 0,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 5,
      activeWorkerCount: 0
    },
    {
      id: 'bot-echo',
      name: 'Echo',
      agent: 'antigravity',
      paused: false,
      linked: [],
      specialty: 'API health & QA automation',
      openCount: 1,
      needsYouCount: 1,
      inProgressCount: 0,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 3,
      activeWorkerCount: 0
    }
  ],
  items: [
    {
      uid: 'uid-170',
      number: 170,
      botId: 'bot-aria',
      botName: 'Aria',
      botAgent: 'codex',
      title: 'Confirm OIDC local tenant fallback strategy across Staging and Production',
      description: null,
      doneMeans: 'Decision recorded and implemented cleanly.',
      status: 'needs_you',
      chatId: 'chat-aria',
      chatTitle: 'Home',
      question: {
        eventId: 'e170',
        context: 'OIDC tenant migration is ready for local override in Staging & Prod.',
        text: 'How should we proceed with oidc_only tenant rollout?',
        gist: 'OIDC tenant migration is ready for local override.',
        decisions: [
          {
            prompt: 'How should we proceed with oidc_only tenant rollout?',
            options: [
              {
                label:
                  'Yes — implement locally for oidc_only (Staging & Prod) and defer legacy SSO fallback until Q3',
                detail: 'Keeps rollout isolated to OIDC tenants with zero impact on existing SSO workspaces.',
                recommended: true
              },
              {
                label: 'Approve both',
                recommended: false
              },
              {
                label: 'Not yet',
                recommended: false
              }
            ]
          }
        ]
      },
      waitingNote: null,
      waitingAt: null,
      closeNote: null,
      links: [],
      activeWorkers: [],
      subtasks: [],
      subtaskProgress: { done: 0, total: 0 },
      version: 2,
      createdAt: NOW - 4_000_000,
      updatedAt: NOW - 90_000,
      lastActivityAt: NOW - 90_000,
      closedAt: null,
      pendingAction: null
    },
    {
      uid: 'uid-4',
      number: 4,
      botId: 'bot-echo',
      botName: 'Echo',
      botAgent: 'antigravity',
      title: 'Healthcheck error response normalization for /live and /ready endpoints',
      description: null,
      doneMeans: 'All three healthcheck fixes shipped and verified.',
      status: 'needs_you',
      chatId: 'chat-echo',
      chatTitle: 'Home',
      question: {
        eventId: 'e4',
        context: 'Found 3 edge cases in healthcheck responses under partial worker drain.',
        text: 'Which healthcheck remediation scope should Echo implement?',
        gist: 'Found 3 edge cases in healthcheck responses.',
        decisions: [
          {
            prompt: 'Which healthcheck remediation scope should Echo implement?',
            options: [
              {
                label:
                  'Fix all 3 (JSON error body on /live & /ready, skip drain alerts, and emit structured HTTP 503 diagnostics)',
                recommended: true
              },
              {
                label:
                  'Fix only the JSON error body on /live & /ready now and open follow-up tickets for drain alerts later',
                recommended: false
              }
            ]
          }
        ]
      },
      waitingNote: null,
      waitingAt: null,
      closeNote: null,
      links: [],
      activeWorkers: [],
      subtasks: [],
      subtaskProgress: { done: 0, total: 0 },
      version: 1,
      createdAt: NOW - 3_000_000,
      updatedAt: NOW - 45_000,
      lastActivityAt: NOW - 45_000,
      closedAt: null,
      pendingAction: null
    },
    ...ACTIVE_FLEET_BOARD.items
  ],
  summary: {
    ...ACTIVE_FLEET_BOARD.summary,
    totalOpen: 5,
    needsYou: 2,
    botCount: 4
  }
}

export default defineCheck({
  empty: {
    requests: {
      'fleet.getBoardState': () => EMPTY_BOARD
    }
  },
  activeFleet: {
    requests: {
      'fleet.getBoardState': () => ACTIVE_FLEET_BOARD
    }
  },
  needsYou: {
    requests: {
      'fleet.getBoardState': () => NEEDS_YOU_BOARD
    }
  },
  longNeedsYouOptions: {
    requests: {
      'fleet.getBoardState': () => LONG_NEEDS_YOU_BOARD
    }
  },
  remoteEnvironment: {
    requests: {
      'fleet.getBoardState': () => ({
        ...NEEDS_YOU_BOARD,
        environment: 'studio-host'
      })
    }
  },
  errorState: {
    requests: {
      'fleet.getBoardState': () => {
        throw hostError('action_failed', 'Orca runtime unavailable')
      }
    }
  }
})
