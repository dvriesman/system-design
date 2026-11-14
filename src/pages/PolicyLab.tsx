import { useState } from 'react'

// Part 1 of the Policy Enforcement page: separate deciding from enforcing, choose where the decision runs, and treat policy as code.
type LabStep = { title: string; text: string; flow: string; latency: string; outage: string; change: string }

const SCRIPTS: Record<string, { label: string; idea: string; steps: LabStep[] }> = {
  split: {
    label: '1 · Decide, then enforce',
    idea: 'Every permission check has two halves: deciding whether a request is allowed, and stopping it if not. Keeping them apart is what lets a rule change in one place.',
    steps: [
      { title: 'Usually, both halves are one if statement', text: 'The service that handles the request also decides. It works, until the same rule is needed in a second service, and then a third.', flow: 'request → service: if (role == "manager") … → response', latency: 'none', outage: 'nothing to lose', change: 'edit and deploy every service that has the rule' },
      { title: 'The enforcement point: where the request arrives', text: 'NIST SP 800-162 calls it the policy enforcement point, or PEP. It gathers the facts, asks the question, and enforces the answer. It never decides itself.', flow: 'request → PEP: "may Ana refund $1,500?" → …', latency: 'depends on where the answer comes from', outage: 'depends', change: 'only if the question itself changes' },
      { title: 'The decision point: where the rules live', text: 'The policy decision point, or PDP, evaluates the rules and answers yes or no. NIST also names a policy information point, which supplies extra facts such as a user\'s department, and a policy administration point, where rules are written and managed.', flow: 'PEP ── input ──▶ PDP (rules) ── allow: true ──▶ PEP\n                    ▲\n             PIP: extra facts\n             PAP: where rules are written', latency: 'one call to the PDP', outage: 'depends on where the PDP runs', change: 'change the rules in the PDP, once' },
    ],
  },
  where: {
    label: '2 · Where the decision runs',
    idea: 'Separating the decision doesn\'t say where it runs. The same policy can be evaluated inside the service, next to it, or in one shared place, and each choice trades speed and resilience against how quickly a change reaches everyone.',
    steps: [
      { title: 'As a library, inside the service', text: 'The policy is compiled into, or loaded by, the service process. OPA can be embedded as a Go library or compiled to WebAssembly.', flow: 'service process: [ code │ policy engine ]', latency: 'microseconds', outage: 'keeps working: nothing remote', change: 'reload the policy in every service' },
      { title: 'As a sidecar, next to the service', text: 'A separate process in the same pod, called over localhost. OPA\'s docs say it is most often deployed this way. Each sidecar downloads the policy as a bundle.', flow: 'pod: [ service ] ──localhost──▶ [ OPA ]  ◀── bundle server', latency: 'well under a millisecond', outage: 'keeps the last bundle it activated', change: 'publish once, and wait for every sidecar to download it' },
      { title: 'As one central service', text: 'Every service calls the same cluster over the network. A change takes effect at once, and there is one place to look. Every request now depends on it.', flow: 'service A ─┐\nservice B ─┼──network──▶ [ central OPA cluster ]\nservice C ─┘', latency: 'a network hop: milliseconds', outage: 'every service loses its decisions', change: 'once, effective immediately' },
    ],
  },
  code: {
    label: '3 · Policy as code',
    idea: 'Once rules live in a policy file, they can be reviewed, tested, versioned and logged like any other code, and the people who own the rules don\'t have to edit every service.',
    steps: [
      { title: 'A policy file, in Rego', text: 'OPA\'s language. Rules with the same name are alternatives, and default allow := false means "no matching rule" is a no.', flow: 'package app\ndefault allow := false\nallow if { input.action == "refund"; input.amount <= 1000 }\nallow if { input.action == "refund"; input.user.role == "manager" }', latency: '—', outage: '—', change: 'a pull request to the policy repository' },
      { title: 'Tested before it ships', text: '"opa test" runs every rule whose name starts with test_. A rule change gets the same review and tests as code.', flow: 'test_support_cannot_refund_5000 if {\n  not allow with input as { "action": "refund", "amount": 5000,\n                            "user": { "role": "support" } }\n}', latency: '—', outage: '—', change: 'tests fail before a bad rule reaches production' },
      { title: 'Shipped as a versioned bundle', text: 'The policy is packed into a bundle with a revision, such as r42. Each OPA downloads it, reports which revision is active, and logs every decision with that revision.', flow: 'policy repo ──CI──▶ bundle r42 ──▶ bundle server ──▶ every OPA\n                                         ◀── status: active r42\n                                         ◀── decision logs', latency: '—', outage: '—', change: 'one merge; every decision point picks it up' },
    ],
  },
}

// ---- the playground: the same policy as the debugger, evaluated for real
type Who = 'ana' | 'ben' | 'carl'
const PEOPLE: Record<Who, { name: string; role: string; staff: boolean }> = {
  ana: { name: 'Ana', role: 'manager', staff: true },
  ben: { name: 'Ben', role: 'support', staff: true },
  carl: { name: 'Carl', role: 'contractor', staff: true },
}
type Ask = 'refund-500' | 'refund-1500' | 'refund-5000' | 'export-customers' | 'export-products'

function decide(who: Who, ask: Ask, revision: 'r41' | 'r42') {
  const u = PEOPLE[who]
  const trail: string[] = []
  let allow = false
  if (ask.startsWith('refund')) {
    const amount = Number(ask.split('-')[1])
    if (amount <= 1000) {
      trail.push(`rule 1: refund of ${amount} ≤ 1000 → allow`)
      allow = true
    } else {
      trail.push(`rule 1: ${amount} > 1000 → no match`)
      if (u.role === 'manager') {
        trail.push('rule 2: role is manager → allow')
        allow = true
      } else trail.push(`rule 2: role is ${u.role}, not manager → no match`)
    }
  } else {
    const pii = ask === 'export-customers'
    const blocked = revision === 'r42' && u.role === 'contractor' && pii
    if (revision === 'r42') trail.push(`contractor_pii: ${u.role === 'contractor' && pii ? 'true (contractor, personal data)' : 'not true'}`)
    else trail.push('r41 has no contractor_pii rule')
    if (u.staff && !blocked) {
      trail.push('rule 3: staff, and not contractor_pii → allow')
      allow = true
    } else trail.push('rule 3: contractor_pii is true → no match')
  }
  if (!allow) trail.push('default allow := false → deny')
  const input = ask.startsWith('refund')
    ? { action: 'refund', amount: Number(ask.split('-')[1]), user: { name: u.name, role: u.role, staff: u.staff } }
    : { action: 'export', dataset: { name: ask === 'export-customers' ? 'customers' : 'products', pii: ask === 'export-customers' }, user: { name: u.name, role: u.role, staff: u.staff } }
  return { allow, trail, input }
}

function Playground() {
  const [who, setWho] = useState<Who>('carl')
  const [ask, setAsk] = useState<Ask>('export-customers')
  const [revision, setRevision] = useState<'r41' | 'r42'>('r42')
  const d = decide(who, ask, revision)
  return (
    <div className="sim-store">
      <h3>
        <span>Try it: ask the decision point</span>
        <span className="sim-tag">OPA's REST API</span>
      </h3>
      <div className="sim-axis">
        <span className="sim-axis-label">Who</span>
        <div className="sim-seg" role="group" aria-label="Who">
          {(Object.keys(PEOPLE) as Who[]).map((w) => (
            <button key={w} type="button" aria-pressed={who === w} onClick={() => setWho(w)}>
              {PEOPLE[w].name}, {PEOPLE[w].role}
            </button>
          ))}
        </div>
      </div>
      <div className="sim-axis">
        <span className="sim-axis-label">Asks to</span>
        <div className="sim-seg" role="group" aria-label="Asks to">
          {(
            [
              ['refund-500', 'refund $500'],
              ['refund-1500', 'refund $1,500'],
              ['refund-5000', 'refund $5,000'],
              ['export-customers', 'export customers'],
              ['export-products', 'export products'],
            ] as [Ask, string][]
          ).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={ask === id} onClick={() => setAsk(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="sim-axis">
        <span className="sim-axis-label">Policy</span>
        <div className="sim-seg" role="group" aria-label="Policy revision">
          <button type="button" aria-pressed={revision === 'r41'} onClick={() => setRevision('r41')}>
            r41: before 10:00
          </button>
          <button type="button" aria-pressed={revision === 'r42'} onClick={() => setRevision('r42')}>
            r42: no contractor exports
          </button>
        </div>
      </div>
      <div className="pol-io">
        <pre className="sim-block">{`POST /v1/data/app/allow
Content-Type: application/json

${JSON.stringify({ input: d.input }, null, 2)}`}</pre>
        <pre className="sim-block">{`HTTP/1.1 200 OK

${JSON.stringify({ result: d.allow }, null, 2)}`}</pre>
      </div>
      <ol className="sg-actions">
        {d.trail.map((t) => (
          <li key={t} className={t.includes('allow') && !t.includes('deny') && !t.includes('no match') ? 'do' : t.includes('deny') ? 'bad' : ''}>
            {t}
          </li>
        ))}
      </ol>
      <div className={`sim-tx-reader ${d.allow ? 'ok' : 'short'}`}>
        {d.allow ? 'Allowed' : 'Denied'}
        <span>The service only reads "result". If the key were missing, OPA would be saying the decision is undefined, which a careful service also treats as no.</span>
      </div>
    </div>
  )
}

export default function PolicyLab() {
  const [tab, setTab] = useState('split')
  const [cur, setCur] = useState(0)
  const script = SCRIPTS[tab]
  const safe = Math.min(cur, script.steps.length - 1)
  const st = script.steps[safe]
  return (
    <div className="sim-bench">
      <div className="sim-toolbar">
        <div className="sim-seg" role="group" aria-label="Idea">
          {Object.keys(SCRIPTS).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => {
                setTab(id)
                setCur(0)
              }}
            >
              {SCRIPTS[id].label}
            </button>
          ))}
        </div>
        <div className="sim-ctl">
          <button className="sim-btn ghost" type="button" aria-label="Previous step" disabled={safe === 0} onClick={() => setCur(safe - 1)}>
            ◀
          </button>
          <button className="sim-btn" type="button" disabled={safe === script.steps.length - 1} onClick={() => setCur(safe + 1)}>
            Next step ▶
          </button>
          <span className="sim-pos">
            {safe} / {script.steps.length - 1}
          </span>
        </div>
      </div>
      <p className="sim-lede">{script.idea}</p>
      <div className="sim-narr" aria-live="polite">
        <b className="t">{st.title}</b>
        <span>{st.text}</span>
      </div>
      <pre className="sim-block">{st.flow}</pre>
      {tab !== 'code' ? (
        <div className="sim-tx-stage">
          <div className="sim-tx-ledger">
            <span className="sim-tx-name">A decision adds</span>
            <b className="pol-small">{st.latency}</b>
          </div>
          <div className="sim-tx-ledger">
            <span className="sim-tx-name">If the central service is down</span>
            <b className="pol-small">{st.outage}</b>
          </div>
          <div className="sim-tx-ledger">
            <span className="sim-tx-name">To change a rule</span>
            <b className="pol-small">{st.change}</b>
          </div>
        </div>
      ) : (
        <div className="sim-tx-reader ok">
          To change a rule<span>{st.change}</span>
        </div>
      )}
      <Playground />
    </div>
  )
}
