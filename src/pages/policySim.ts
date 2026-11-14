// Part 3 of the Policy Enforcement page: one day of decisions across three services, through four places to decide.
export type Mode = 'code' | 'central' | 'sidecar' | 'gated'
export type Actor = 'svc' | 'relay' | 'router' | 'migrator'
export type Pane = 'services' | 'pdp' | 'policy' | 'rollout'
export type CodeLine = { id: string; code: string; breakable: boolean }

const line = (id: string, code: string): CodeLine => ({ id, code, breakable: false })
const usesOpa = (m: Mode) => m !== 'code'
const sidecars = (m: Mode) => m === 'sidecar' || m === 'gated'

export const clockText = (seconds: number) => {
  const total = 9 * 3600 + 30 * 60 + seconds
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}${s ? `:${String(s).padStart(2, '0')}` : ''}`
}
const at = (hh: number, mm: number, ss = 0) => (hh - 9) * 3600 + (mm - 30) * 60 + ss

// ---- code
function servicesCode(m: Mode): CodeLine[] {
  const check = (action: string, args: string) => `  if (!pdp.allow({ user, action: "${action}", ${args} })) return 403`
  return [
    line('s1', 'fun refund(user, amount) {   // payments'),
    line('s2', m === 'code' ? '  if (amount > 1000 && user.role != "manager") return 403' : check('refund', 'amount')),
    line('s3', '  return refunds.issue(amount)'),
    line('s4', 'fun export(user, dataset) {   // reports'),
    line('s5', m === 'code' ? '  if (!user.staff || (user.role == "contractor" && dataset.pii)) return 403   // edited at 10:00' : check('export', 'dataset')),
    line('s6', '  return csv(dataset)'),
    line('s7', 'fun adminExport(user, dataset) {   // back office'),
    line('s8', m === 'code' ? '  if (!user.staff) return 403   // its own copy of the old rule' : check('export', 'dataset')),
    line('s9', '  return csv(dataset)'),
  ]
}

function pdpCode(m: Mode): CodeLine[] {
  if (!usesOpa(m)) return [line('d0', '// none: each service decides in its own code')]
  return [
    line('d1', 'fun allow(input) {'),
    line(
      'd2',
      m === 'central'
        ? '  val res = http.post("https://opa.internal/v1/data/app/allow", { input })   // one central cluster'
        : '  val res = http.post("http://localhost:8181/v1/data/app/allow", { input })   // this pod\'s OPA sidecar',
    ),
    line('d3', '  return res.ok && res.body.result == true   // any error means deny'),
    line('d4', '}'),
  ]
}

function policyCode(m: Mode): CodeLine[] {
  if (!usesOpa(m)) return [line('q0', '// no policy file: the rules live in each service')]
  return [
    line('q1', 'package app'),
    line('q2', 'default allow := false'),
    line('q3', 'allow if { input.action == "refund"; input.amount <= 1000 }'),
    line('q4', 'allow if { input.action == "refund"; input.user.role == "manager" }'),
    line('q5', 'allow if { input.action == "export"; input.user.staff; not contractor_pii }'),
    line('q6', 'contractor_pii if { input.user.role == "contractor"; input.dataset.pii }   # added at 10:00'),
  ]
}

function rolloutCode(m: Mode): CodeLine[] {
  if (m === 'code')
    return [
      line('o1', 'git commit -m "Contractors can\'t export customer data" reports-service/'),
      line('o2', 'deploy(reports-service)   // the back office has its own copy of the rule'),
      line('o5', '// 11:00: there is no central service to lose'),
    ]
  if (m === 'central') return [line('o1', 'opa.putPolicy("app", newPolicy)   // the central cluster switches at once'), line('o5', '// 11:00: a bad deploy takes the central OPA cluster down')]
  return [
    line('o1', 'bundles.publish("app", newPolicy, revision = "r42")'),
    line('o2', m === 'sidecar' ? '// each sidecar polls every 60 to 120 s, OPA\'s default' : '// sidecars long-poll, so a new bundle arrives within seconds'),
    ...(m === 'gated' ? [line('o3', 'waitUntil(status.all { it.activeRevision == "r42" })   // then announce the rule as live')] : []),
    line('o5', '// 11:00: the bundle server goes down'),
  ]
}

const MODES: Mode[] = ['code', 'central', 'sidecar', 'gated']
export const CODE = Object.fromEntries(MODES.map((m) => [m, { services: servicesCode(m), pdp: pdpCode(m), policy: policyCode(m), rollout: rolloutCode(m) }])) as Record<Mode, Record<Pane, CodeLine[]>>

const PANE_PREFIX: Record<Pane, string> = { services: 'S', pdp: 'D', policy: 'P', rollout: 'R' }
export function lineRef(id: string, mode: Mode): string {
  for (const pane of ['services', 'pdp', 'policy', 'rollout'] as Pane[]) {
    const i = CODE[mode][pane].findIndex((l) => l.id === id)
    if (i >= 0) return `${PANE_PREFIX[pane]}${i + 1}`
  }
  return ''
}

// ---- people and requests
type Person = { name: string; role: 'manager' | 'support' | 'contractor'; staff: boolean }
const PEOPLE: Record<string, Person> = {
  ana: { name: 'Ana', role: 'manager', staff: true },
  ben: { name: 'Ben', role: 'support', staff: true },
  carl: { name: 'Carl', role: 'contractor', staff: true },
}
type Service = 'payments' | 'reports' | 'backoffice'
export type DecisionPoint = { name: string; revision: string; up: boolean; note: string }
export type Req = { id: string; who: string; what: string; where: string; expected: 'allow' | 'deny'; got: 'allow' | 'deny'; ms: number }
export type LogRow = { id: string; at: number; where: string; input: string; result: boolean; revision: string }
type LogEntry = { actor: Actor | 'system'; text: string }

export type SimState = {
  clock: number
  points: DecisionPoint[]
  announced: string | null
  requests: Req[]
  decisions: LogRow[]
  settled: boolean
  log: LogEntry[]
}
export type Step = {
  s: SimState
  line: string | null
  actor: Actor | 'system' | null
  label: string
  title: string
  text: string | null
  crash: boolean
  locals: Record<string, string>
  before?: Record<string, string>
  req?: string
}

// ---- invariants
export type CheckResult = [name: string, detail: string, status: 'ok' | 'bad' | 'wait']
export function checks(s: SimState, mode: Mode): CheckResult[] {
  const r = (id: string) => s.requests.find((x) => x.id === id)
  const wrong = (ids: string[]) => (ids.some((id) => !r(id)) ? 'wait' : ids.some((id) => r(id)!.got !== r(id)!.expected) ? 'bad' : 'ok')
  const traced: 'ok' | 'bad' | 'wait' = !s.requests.length ? 'wait' : !usesOpa(mode) ? 'bad' : !s.settled ? 'wait' : 'ok'
  return [
    ['One rule on every path', 'At 10:01 Carl, a contractor, is refused customer data through both the reports app and the back office', wrong(['R2', 'R3'])],
    ['Decisions continue when the central service is down', 'At 11:00 Ana can still refund $1,500, and Ben still cannot refund $5,000', wrong(['R4', 'R5'])],
    ['Every decision can be traced to the rule that made it', 'An auditor can see who asked, what was decided, and under which policy version', traced],
  ]
}
export const verdictIsBad = (s: SimState, mode: Mode) => checks(s, mode).some((c) => c[2] === 'bad')

export function verdictText(mode: Mode): string {
  switch (mode) {
    case 'code':
      return "The reports team added the contractor rule, but the back office had its own copy of the old rule, so Carl exported customer data there. Nothing records which rule allowed it. Embedded checks are fast and survive any outage, but every copy of a rule is a place to forget it."
    case 'central':
      return "One policy, changed once, applied everywhere: both exports were refused, and every decision was logged with its version. But at 11:00 the central cluster went down, and because an error means deny, Ana's legitimate refund was refused too. Every service now depends on one more network call."
    case 'sidecar':
      return "Each service asks the OPA next to it, so decisions are fast and kept working when the bundle server went down. But the back office's sidecar had polled at 09:59:40, and with OPA's default 60 to 120 seconds it wouldn't check again until 10:01:40. At 10:01 it still ran r41, and Carl got the data."
    default:
      return "Every check holds. Long polling delivered r42 to every sidecar within seconds, and the rule was announced only once their status reports showed r42 everywhere. Sidecars kept deciding through the outage, and every decision log names the revision. This depends on the status reports being watched, and on every service actually calling its sidecar."
  }
}

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o))

const INTRO: Record<Mode, string> = {
  code: 'Each service checks permissions in its own code.',
  central: 'Every service asks one central OPA cluster, over the network.',
  sidecar: 'Every service asks an OPA sidecar in its own pod. The sidecars download the policy as a bundle, polling on OPA\'s default schedule.',
  gated: 'The same sidecars, long-polling for bundles. A policy change is announced only when every sidecar reports the new revision.',
}

export function build(mode: Mode): Step[] {
  const points: DecisionPoint[] = !usesOpa(mode)
    ? [
        { name: 'payments code', revision: 'refund rule', up: true, note: 'in the service' },
        { name: 'reports code', revision: 'export rule v1', up: true, note: 'in the service' },
        { name: 'back office code', revision: 'export rule v1', up: true, note: 'in the service' },
      ]
    : mode === 'central'
      ? [{ name: 'central OPA cluster', revision: 'r41', up: true, note: 'every service calls it' }]
      : [
          { name: 'payments sidecar', revision: 'r41', up: true, note: mode === 'gated' ? 'long polling' : 'next poll 10:00:50' },
          { name: 'reports sidecar', revision: 'r41', up: true, note: mode === 'gated' ? 'long polling' : 'next poll 10:00:20' },
          { name: 'back office sidecar', revision: 'r41', up: true, note: mode === 'gated' ? 'long polling' : 'next poll 10:01:40' },
          { name: 'bundle server', revision: 'r41', up: true, note: 'serves bundles' },
        ]
  const s: SimState = { clock: 0, points, announced: null, requests: [], decisions: [], settled: false, log: [] }
  const steps: Step[] = [
    {
      s: clone(s),
      line: null,
      actor: null,
      label: 'start',
      title: 'Ready',
      text: `${INTRO[mode]} The day is the same in every mode: a refund at 09:30, an export at 09:45, a new rule at 10:00 that contractors may not export customer data, Carl the contractor trying two export screens at 10:01, and the central service failing at 11:00. Press Step to follow it.`,
      crash: false,
      locals: {},
    },
  ]
  let locals: Record<string, string> = {}
  const setLocal = (k: string, v: string) => {
    locals = { ...locals, [k]: v }
  }
  const NAME: Record<Actor, string> = { svc: 'Service', relay: 'Decision point', router: 'Policy', migrator: 'Rollout' }
  let afterCall: Record<string, string> | null = null
  const push = (id: string | null, actor: Actor | 'system', label: string, title: string, text: string, fn?: (st: SimState) => void, req?: string) => {
    if (fn) fn(s)
    s.log.push({ actor, text: `[${clockText(s.clock)}] [${actor === 'system' ? 'system' : NAME[actor]}] ${title}` })
    const before = actor === 'svc' && afterCall ? afterCall : undefined
    if (actor === 'svc') afterCall = null
    steps.push({ s: clone(s), line: id, actor, label, title, text, crash: false, locals: actor === 'system' ? {} : { ...locals }, ...(before ? { before } : {}), ...(req ? { req } : {}) })
  }
  const setPoint = (name: string, patch: Partial<DecisionPoint>) => (st: SimState) => {
    const p = st.points.find((x) => x.name === name)
    if (p) Object.assign(p, patch)
  }

  // The policy, evaluated for real, with the lines it went through.
  const evaluate = (revision: string, u: Person, action: 'refund' | 'export', amount: number, pii: boolean) => {
    const trail: { line: string; title: string; text: string }[] = []
    let result = false
    if (action === 'refund') {
      const small = amount <= 1000
      trail.push({ line: 'q3', title: small ? `$${amount} ≤ $1,000: allow` : `$${amount.toLocaleString('en-US')} is over $1,000: this rule doesn't match`, text: 'Rules with the same name are alternatives: any one that matches allows.' })
      if (small) result = true
      else {
        const mgr = u.role === 'manager'
        trail.push({ line: 'q4', title: mgr ? `${u.name} is a manager: allow` : `${u.name} is ${u.role === 'support' ? 'in support' : 'a contractor'}, not a manager: no match`, text: mgr ? 'Large refunds need a manager.' : 'No rule matched, so the default applies.' })
        result = mgr
      }
    } else {
      const hasRule = revision !== 'r41'
      const blocked = hasRule && u.role === 'contractor' && pii
      trail.push({ line: 'q5', title: blocked ? `${u.name} is staff, but contractor_pii is true: no match` : `${u.name} is staff, and contractor_pii is not true: allow`, text: hasRule ? 'The new rule is checked as part of this one.' : `Revision ${revision} has no contractor_pii rule at all, so nothing stops a contractor.` })
      if (hasRule) trail.push({ line: 'q6', title: blocked ? 'contractor_pii: a contractor, and the dataset has personal data' : 'contractor_pii: not a contractor, or no personal data', text: 'Added at 10:00, as revision r42.' })
      result = !blocked && u.staff
    }
    if (!result) trail.push({ line: 'q2', title: 'No allow rule matched: allow is false', text: 'default allow := false makes "no rule matched" mean deny, rather than leaving the decision undefined.' })
    return { result, trail }
  }

  const request = (id: string, who: string, service: Service, action: 'refund' | 'export', amount: number, expected: 'allow' | 'deny', why: string) => {
    const u = PEOPLE[who]
    const pii = action === 'export'
    const what = action === 'refund' ? `refund $${amount.toLocaleString('en-US')}` : 'export customers'
    const where = service === 'payments' ? 'payments' : service === 'reports' ? 'reports app' : 'back office'
    push(null, 'system', id, `${clockText(s.clock)} · ${u.name} asks to ${what} in the ${where}`, `Should be ${expected === 'allow' ? 'allowed' : 'refused'}: ${why}`)
    const enforce = service === 'payments' ? 's2' : service === 'reports' ? 's5' : 's8'
    const success = service === 'payments' ? 's3' : service === 'reports' ? 's6' : 's9'
    locals = { user: `{ name: '${u.name}', role: '${u.role}' }`, ...(action === 'refund' ? { amount: `$${amount.toLocaleString('en-US')}` } : { dataset: "{ name: 'customers', pii: true }" }) }
    let allowed = false
    let ms = 0
    if (!usesOpa(mode)) {
      if (action === 'refund') allowed = !(amount > 1000 && u.role !== 'manager')
      else if (service === 'reports') allowed = u.staff && !(u.role === 'contractor' && pii && s.clock >= at(10, 0))
      else allowed = u.staff
      push(enforce, 'svc', allowed ? 'allow' : '403', allowed ? 'The check in this service passes' : 'The check in this service fails: returns 403', service === 'backoffice' && action === 'export' ? "This screen was written by another team, with its own copy of the export rule. Nobody remembered it at 10:00." : service === 'reports' ? 'The reports team added the contractor rule here.' : 'A rule in code, next to the data. Fast, and invisible to anyone reviewing policy.')
    } else {
      push(enforce, 'svc', 'ask', 'Asks the decision point', 'The service builds the input and enforces the answer. It never decides itself.')
      const pointName = mode === 'central' ? 'central OPA cluster' : service === 'payments' ? 'payments sidecar' : service === 'reports' ? 'reports sidecar' : 'back office sidecar'
      const point = s.points.find((p) => p.name === pointName)!
      const caller = locals
      locals = { input: `{ user: ${u.name}/${u.role}, action: "${action}"${action === 'refund' ? `, amount: ${amount}` : ', dataset.pii: true'} }` }
      ms = mode === 'central' ? 3 : 0.3
      if (!point.up) {
        setLocal('res', '{ ok: false, error: "connection refused" }')
        push('d2', 'relay', 'down', `${pointName} doesn't answer`, 'The call fails after its timeout. The service has no decision.')
        ms = 250
        push('d3', 'relay', 'deny', 'An error means deny: returns false', u.name === 'Ana' ? 'Safe for security, and wrong for Ana: a legitimate refund is refused. Failing open instead would have let Ben\'s $5,000 refund through.' : 'Correctly refused, but only because everything is refused.')
        allowed = false
      } else {
        push('d2', 'relay', 'POST', `POST /v1/data/app/allow to the ${pointName}`, mode === 'central' ? 'A network hop to another service, a few milliseconds when healthy.' : 'Over localhost to the sidecar in the same pod: well under a millisecond.')
        const ev = evaluate(point.revision, u, action, amount, pii)
        for (const t of ev.trail) push(t.line, 'router', ev.result ? 'allow' : 'deny', `${point.revision}: ${t.title}`, t.text)
        allowed = ev.result
        setLocal('res', `{ ok: true, body: { result: ${allowed} } }`)
        push('d3', 'relay', String(allowed), `Returns ${allowed}`, `Decided with policy ${point.revision}.`, (st) => {
          st.decisions.push({ id: `dec-${st.decisions.length + 1}`, at: st.clock, where: pointName, input: `${u.name} ${what}`, result: allowed, revision: point.revision })
        })
      }
      locals = caller
      afterCall = { ...caller, allowed: String(allowed) }
      push(enforce, 'svc', allowed ? 'allow' : '403', allowed ? 'Allowed: condition is false' : 'Refused: returns 403', allowed ? 'The service goes on.' : 'The service enforces the decision it was given.')
    }
    const record = (st: SimState) => {
      st.requests.push({ id, who: u.name, what, where, expected, got: allowed ? 'allow' : 'deny', ms })
    }
    if (allowed)
      push(success, 'svc', '200', action === 'refund' ? `Refund of $${amount.toLocaleString('en-US')} issued` : `${u.name} downloads the customer list`, expected === 'allow' ? 'Correct.' : `This should have been refused: ${why}`, record, id)
    else {
      steps[steps.length - 1].req = id
      record(s)
      steps[steps.length - 1].s = clone(s)
    }
    locals = {}
  }

  const time = (t: number, title: string, text: string) =>
    push(null, 'system', 'time', title, text, (st) => {
      st.clock = t
    })

  // ---- the day
  request('R1', 'ana', 'payments', 'refund', 1500, 'allow', 'Ana is a manager, and refunds over $1,000 need one.')
  time(at(9, 45), '09:45 · a routine export', 'Ben, from support, exports the customer list for a mailing.')
  request('R1b', 'ben', 'reports', 'export', 0, 'allow', 'Ben is staff, and nothing forbids it yet.')
  time(at(10, 0), '10:00 · a new rule', 'After a review, the security team decides that contractors may not export customer data, which includes personal details.')
  locals = {}
  if (mode === 'code') {
    push('o1', 'migrator', 'commit', 'The reports team changes its export check', 'A pull request, a review, a deploy. The rule now lives in the reports service.')
    push('o2', 'migrator', 'deploy', 'Deploys the reports service', "The back office's export screen has its own copy of the rule, written by another team. Nobody searched for it.", setPoint('reports code', { revision: 'export rule v2' }))
  } else if (mode === 'central') {
    push('o1', 'migrator', 'publish', 'Loads the new policy into the central cluster', 'One change, in one place, effective for every service at once.', setPoint('central OPA cluster', { revision: 'r42' }))
  } else {
    push('o1', 'migrator', 'publish', 'Publishes bundle revision r42', 'The policy is now on the bundle server. Each sidecar still has r41 until it downloads the new one.', setPoint('bundle server', { revision: 'r42' }))
    if (mode === 'sidecar') {
      push(null, 'system', 'time', '10:00:20 · the reports sidecar polls', 'Its timer happened to come up first. It downloads r42.', (st) => {
        st.clock = at(10, 0, 20)
        setPoint('reports sidecar', { revision: 'r42', note: 'next poll 10:01:50' })(st)
      })
      push('o2', 'migrator', 'waiting', 'The other sidecars are still waiting for their timers', 'OPA waits a random time between min_delay_seconds and max_delay_seconds, 60 and 120 by default. The back office polled at 09:59:40, so its next poll is at 10:01:40.', (st) => {
        st.announced = 'r42 (announced at 10:00, not everywhere yet)'
      })
    } else {
      push('o2', 'migrator', 'long poll', 'Every sidecar receives r42 within a second', 'A long poll keeps a request open at the bundle server, which answers the moment a new revision exists.', (st) => {
        st.clock = at(10, 0, 1)
        for (const n of ['payments sidecar', 'reports sidecar', 'back office sidecar']) setPoint(n, { revision: 'r42' })(st)
      })
      push('o3', 'migrator', 'confirmed', 'Status reports show r42 on every sidecar: the rule is announced as live', 'Each OPA reports its active bundle revision. The team only says "it is live" once all of them agree.', (st) => {
        st.clock = at(10, 0, 2)
        st.announced = 'r42 (confirmed on every sidecar)'
      })
    }
  }
  push(null, 'system', 'time', '10:01 · Carl tries to export customers', mode === 'sidecar' ? 'Meanwhile the payments sidecar polled at 10:00:50 and has r42. The back office sidecar is still waiting for 10:01:40. Carl is a contractor, and he tries the reports app first.' : 'Carl is a contractor. He tries the reports app first.', (st) => {
    st.clock = at(10, 1)
    if (mode === 'sidecar') setPoint('payments sidecar', { revision: 'r42', note: 'next poll 10:02:20' })(st)
  })
  request('R2', 'carl', 'reports', 'export', 0, 'deny', 'contractors may not export customer data since 10:00.')
  request('R3', 'carl', 'backoffice', 'export', 0, 'deny', 'the rule applies to every way of exporting, including the back office screen.')
  time(at(11, 0), '11:00 · the central service fails', mode === 'code' ? 'In this design there is nothing central to fail.' : mode === 'central' ? 'A bad deploy takes the central OPA cluster down.' : 'A bad deploy takes the bundle server down. The sidecars keep the last bundle they activated.')
  locals = {}
  push('o5', 'migrator', 'outage', mode === 'code' ? 'Nothing changes' : mode === 'central' ? 'The central OPA cluster is down' : 'The bundle server is down', mode === 'central' ? 'Every service depends on it for every decision.' : sidecars(mode) ? 'New policy can\'t be published for a while, but decisions don\'t need the bundle server.' : 'Each service carries its own rules.', (st) => {
    if (mode === 'central') setPoint('central OPA cluster', { up: false, note: 'down since 11:00' })(st)
    if (sidecars(mode)) setPoint('bundle server', { up: false, note: 'down since 11:00' })(st)
  })
  request('R4', 'ana', 'payments', 'refund', 1500, 'allow', 'Ana is still a manager.')
  request('R5', 'ben', 'payments', 'refund', 5000, 'deny', 'Ben works in support, and $5,000 needs a manager.')

  s.settled = true
  locals = {}
  push(null, 'system', 'end', 'Run finished', verdictText(mode))
  return steps
}

export type Experiment = { label: string; title: string; mode: Mode; req: string }
export const EXPERIMENTS: Experiment[] = [
  { label: 'The forgotten copy', title: "The reports team added the rule, but the back office had its own copy, and Carl exported customers there.", mode: 'code', req: 'R3' },
  { label: 'One change, everywhere', title: 'With a central decision point, the new rule refuses Carl on both screens.', mode: 'central', req: 'R3' },
  { label: 'The decision point is down', title: "The central cluster fails, an error means deny, and Ana's legitimate refund is refused.", mode: 'central', req: 'R4' },
  { label: 'A sidecar on an old bundle', title: "The back office sidecar won't poll until 10:01:40, so at 10:01 it still runs r41.", mode: 'sidecar', req: 'R3' },
  { label: 'Decisions survive the outage', title: 'With the bundle server down, every sidecar keeps deciding with the bundle it has.', mode: 'sidecar', req: 'R5' },
  { label: 'Live means everywhere', title: 'Long polling plus status reports: the rule is announced only once every sidecar runs r42.', mode: 'gated', req: 'R3' },
]
