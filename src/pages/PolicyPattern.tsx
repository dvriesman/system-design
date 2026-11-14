import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { debuggerView, useFollowExecution } from './debuggerView'
import '../styles/sim.css'
import PolicyLab from './PolicyLab'
import { build, checks, clockText, CODE, EXPERIMENTS, lineRef, verdictIsBad, verdictText, type Actor, type Mode, type Pane, type Step } from './policySim'

const MODES: { id: Mode; label: string }[] = [
  { id: 'code', label: '1 · Rules in each service' },
  { id: 'central', label: '2 · One central OPA' },
  { id: 'sidecar', label: '3 · OPA sidecars, polling' },
  { id: 'gated', label: '4 · + long polling and status' },
]
const ACTOR_NAME: Record<Actor, string> = { svc: 'Service', relay: 'Decision point', router: 'Policy', migrator: 'Rollout' }
const PANES: { id: Pane; cls: string; title: string }[] = [
  { id: 'services', cls: 'svc', title: 'Services · enforcement points' },
  { id: 'pdp', cls: 'relay', title: 'Decision point client' },
  { id: 'policy', cls: 'router', title: 'Policy · Rego' },
  { id: 'rollout', cls: 'migrator', title: 'Policy rollout' },
]

export default function PolicyPattern() {
  const [mode, setMode] = useState<Mode>('code')
  const [cur, setCur] = useState(0)
  const [running, setRunning] = useState(false)
  const timelineRef = useRef<HTMLDivElement>(null)
  const steps = useMemo(() => build(mode), [mode])
  const safeCur = Math.min(cur, steps.length - 1)

  useEffect(() => {
    if (!running) return
    if (cur >= steps.length - 1) {
      setRunning(false)
      return
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const id = setTimeout(() => setCur((c) => Math.min(steps.length - 1, c + 1)), reduced ? 150 : 600)
    return () => clearTimeout(id)
  }, [running, cur, steps.length])

  useEffect(() => {
    timelineRef.current?.querySelector('.sim-chip.cur')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [cur])

  const step: Step = steps[safeCur]
  const view = debuggerView(steps, safeCur, PANES.map((p) => CODE[mode][p.id]))
  const s = view.s
  const benchRef = useFollowExecution(safeCur, steps)
  const final = step.label === 'end'

  function go(i: number) {
    setRunning(false)
    setCur(Math.max(0, Math.min(steps.length - 1, i)))
  }
  function switchMode(m: Mode) {
    setMode(m)
    setCur(0)
    setRunning(false)
  }
  function runExperiment(exp: (typeof EXPERIMENTS)[number]) {
    setMode(exp.mode)
    setRunning(false)
    setCur(build(exp.mode).findIndex((st) => st.req === exp.req))
  }
  const lineLabel = (st: Step) => (st.line ? `${lineRef(st.line, mode)} ${st.label}` : st.label)

  return (
    <div className="sim mx-auto max-w-5xl">
      <div className="sim-header">
        <div className="sim-eyebrow">Authorization · Policy Enforcement and Decision Points</div>
        <h1>Policy Enforcement and Decision Points</h1>
        <p className="sim-lede">
          Where should a permission check live? Inside each service, a rule is fast but copied everywhere. In one central service, it's consistent but everything depends on
          it. Open Policy Agent (OPA) lets you write the policy once and choose where it runs. The page takes this one decision at a time.
        </p>
        <ol className="sim-parts">
          <li>
            <a href="#part1">What are enforcement and decision points?</a> Separating the question from the gate, where the decision can run, and policy as code. Then ask OPA
            yourself.
          </li>
          <li>
            <a href="#part2">Where should the decision run?</a> Concrete cases, a table for deciding, and myths.
          </li>
          <li>
            <a href="#part3">What happens when rules change and services fail?</a> A step-by-step debugger, then <a href="#opa">how to run it with OPA</a> and{' '}
            <a href="#real">how to build it for real</a>.
          </li>
        </ol>
      </div>

      <section id="part1" aria-labelledby="p1" className="sim-section sim-first">
        <div className="sim-eyebrow">Part 1 of 3</div>
        <h2 id="p1">What are enforcement and decision points?</h2>
        <p className="sim-lede">The same three people throughout: Ana is a manager, Ben works in support, and Carl is a contractor. Go through the tabs in order.</p>
        <PolicyLab />
        <div className="sim-say">
          <b>The idea in one sentence.</b> Services enforce, a policy engine decides, and the policy is written, tested and shipped once, so a rule change reaches every path
          the same way.
        </div>
        <div className="sim-cmp">
          <table>
            <thead>
              <tr>
                <th></th>
                <th>Rules in each service</th>
                <th>One central decision point</th>
                <th>A decision point beside each service</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <b>A rule change reaches</b>
                </td>
                <td>Only the services someone remembered</td>
                <td>Everyone, at once</td>
                <td>Everyone, as each downloads the new bundle</td>
              </tr>
              <tr>
                <td>
                  <b>Adds to each request</b>
                </td>
                <td>Nothing</td>
                <td>A network call</td>
                <td>A local call, well under a millisecond</td>
              </tr>
              <tr>
                <td>
                  <b>If something central fails</b>
                </td>
                <td>Nothing central to fail</td>
                <td>No decisions anywhere</td>
                <td>Keeps the last policy it had</td>
              </tr>
              <tr>
                <td>
                  <b>"Why was this allowed?"</b>
                </td>
                <td>Read each service's code</td>
                <td>One decision log</td>
                <td>Decision logs from every point, with the revision</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section id="part2" aria-labelledby="p2" className="sim-section">
        <div className="sim-eyebrow">Part 2 of 3</div>
        <h2 id="p2">Where should the decision run?</h2>
        <p className="sim-lede">The policy can be shared even when the evaluation isn't. Decide where it runs from how often it's asked, how fast it must answer, and what happens without it.</p>
        <div className="sim-cards">
          <div className="sim-card">
            <h3>Case: many services, the same rules</h3>
            <p>
              <b>Externalize the policy, evaluate it next to each service.</b> Refund limits and data-export rules apply across payments, reports and back-office tools.
              Sidecars give one policy with local speed. This is the debugger's story.
            </p>
          </div>
          <div className="sim-card">
            <h3>Case: an API gateway or service mesh</h3>
            <p>
              <b>Enforce at the edge too.</b> OPA can act as an Envoy external authorization server, so the proxy asks before a request reaches the service. Keep checks about
              specific records in the service, because the edge doesn't see the data.
            </p>
          </div>
          <div className="sim-card">
            <h3>Case: one service, a few simple rules</h3>
            <p>
              <b>Keep them in code.</b> A policy engine is a dependency to deploy, monitor and learn. With one service and three roles, a well-tested function is clearer.
            </p>
          </div>
          <div className="sim-card">
            <h3>Case: a decision needs data that changes every second</h3>
            <p>
              <b>Bring the data to the decision carefully.</b> A bundle is a snapshot. A balance or a live risk score is better passed in the request input, or fetched by the
              service, than copied into every decision point.
            </p>
          </div>
          <div className="sim-card">
            <h3>Case: filtering a list, not checking one item</h3>
            <p>
              <b>Turn the policy into a query.</b> Checking ten thousand rows one by one is slow. OPA's partial evaluation can produce a SQL condition instead, so the database
              only returns what the user may see.
            </p>
          </div>
        </div>
        <div className="sim-cmp">
          <table>
            <thead>
              <tr>
                <th>Where the decision runs</th>
                <th>Good when</th>
                <th>Watch out for</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Library, in the process (Go, Wasm)</td>
                <td>Every microsecond counts, or the language has an embedding</td>
                <td>Every service must reload policy, in its own language</td>
              </tr>
              <tr>
                <td>Sidecar or host daemon</td>
                <td>Many services, many languages, shared rules</td>
                <td>Bundle lag, and one more container per pod</td>
              </tr>
              <tr>
                <td>Central service</td>
                <td>Low traffic, or decisions that need central data</td>
                <td>Latency, and an outage that stops every decision</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="sim-card">
          <h3>Three myths worth dropping</h3>
          <ul className="t">
            <li>
              <b>"Centralized policy means a central server."</b> The policy can be authored, tested and versioned centrally, and still be evaluated beside every service.
              That's modes 3 and 4 below.
            </li>
            <li>
              <b>"Fail open, so we stay up."</b> If the decision point is unreachable and the answer is "allow", an outage becomes a permission bypass. Make deciding locally
              reliable instead, so failing closed is rare.
            </li>
            <li>
              <b>"With a policy engine, services don't need changes."</b> Every path still has to ask, with the right input. Mode 1's bug, a forgotten screen, can happen just as
              easily with a service that never calls the engine.
            </li>
          </ul>
        </div>
      </section>

      <section id="part3" aria-labelledby="p3" className="sim-section sim-first">
        <div className="sim-eyebrow">Part 3 of 3</div>
        <h2 id="p3">What happens when rules change and services fail?</h2>
        <p className="sim-lede">
          The same morning runs through every mode. At 10:00 a new rule says contractors may not export customer data. At 10:01 Carl tries two screens, and at 11:00 the
          central piece fails. The policy is evaluated for real in each step. Nothing crashes here, so there are no breakpoints: the experiments jump to the request worth seeing.
        </p>
      </section>

      <div className="sim-bench sim-debug" ref={benchRef}>
        <div className="sim-debug-head">
          <div className="sim-toolbar">
            <div className="sim-seg" role="group" aria-label="Design">
              {MODES.map((m) => (
                <button key={m.id} type="button" aria-pressed={mode === m.id} onClick={() => switchMode(m.id)}>
                  {m.label}
                </button>
              ))}
            </div>
            <div className="sim-ctl">
              <button className="sim-btn ghost" type="button" aria-label="Back to start" onClick={() => go(0)} disabled={safeCur === 0}>
                |◀
              </button>
              <button className="sim-btn ghost" type="button" aria-label="Step back" onClick={() => go(safeCur - 1)} disabled={safeCur === 0}>
                ◀
              </button>
              <button className="sim-btn" type="button" onClick={() => go(safeCur + 1)} disabled={safeCur === steps.length - 1}>
                Step ▶
              </button>
              <button
                className="sim-btn ghost"
                type="button"
                onClick={() => {
                  if (running) {
                    setRunning(false)
                    return
                  }
                  if (safeCur === steps.length - 1) setCur(0)
                  setRunning(true)
                }}
              >
                {running ? 'Pause ❚❚' : 'Run ▶▶'}
              </button>
              <span className="sim-pos">
                {safeCur} / {steps.length - 1}
              </span>
            </div>
          </div>
          <div className="sim-timeline" ref={timelineRef} aria-label="Execution timeline">
            {steps.map((st, i) => (
              <button
                key={i}
                type="button"
                className={`sim-chip ${st.actor && st.actor !== 'system' ? st.actor : ''} ${i < safeCur ? 'done' : ''} ${i === safeCur ? 'cur' : ''}`}
                aria-label={`Go to step ${i}: ${st.title}`}
                onClick={() => go(i)}
              >
                {i === 0 ? 'start' : lineLabel(st)}
              </button>
            ))}
          </div>
          <div className="sim-narr" aria-live="polite">
            <span className="who">
              {view.pending ? 'about to run · ' : ''}
              {step.actor && step.actor !== 'system' ? ACTOR_NAME[step.actor] : step.actor ? 'what happens next' : 'ready'} · {clockText(s.clock)}
            </span>
            <b className="t">{step.title}</b>
            <span>{step.text ?? ''}</span>
          </div>
        </div>

        <div className="sim-grid">
          <div className="sim-col">
            {PANES.map((pane) => (
              <div className={`sim-pane ${pane.cls}`} key={pane.id}>
                <h3>
                  <span>{pane.title}</span>
                </h3>
                <div className="sim-code wrap">
                  {CODE[mode][pane.id].map((l) => (
                    <div key={l.id} className={`sim-ln${step.line === l.id ? ' cur' : ''}`}>
                      <span className="g" />
                      <span className="no">{lineRef(l.id, mode)}</span>
                      <pre>{l.code}</pre>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <div className="sim-store sim-vars">
              <h3>
                <span>Variables · {step.actor && step.actor !== 'system' ? `${ACTOR_NAME[step.actor]}'s call` : 'no call running'}</span>
              </h3>
              {Object.keys(view.locals).length ? (
                <div className="sim-tw">
                  <table>
                    <thead>
                      <tr>
                        <th>name</th>
                        <th>value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(view.locals).map(([name, value]) => (
                        <tr key={name}>
                          <td>{name}</td>
                          <td>{value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="sim-empty">nothing declared yet in this step</div>
              )}
            </div>
          </div>

          <div className="sim-col">
            <div className="sim-store">
              <h3>
                <span>Decision points</span>
                <span className="sim-tag">{clockText(s.clock)}</span>
              </h3>
              <div className="sim-tw">
                <table>
                  <thead>
                    <tr>
                      <th>where</th>
                      <th>rules</th>
                      <th>state</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.points.map((p) => (
                      <tr key={p.name} className={!p.up ? 'dupe' : p.revision === 'r41' && s.announced ? 'pend' : ''}>
                        <td>{p.name}</td>
                        <td>{p.revision}</td>
                        <td>{p.up ? p.note : 'down'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {s.announced ? <div className="sim-empty">announced: {s.announced}</div> : null}
            </div>
            <div className="sim-store">
              <h3>
                <span>Request log</span>
              </h3>
              {s.requests.length ? (
                <div className="sim-tw pol-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>request</th>
                        <th>where</th>
                        <th>should</th>
                        <th>got</th>
                        <th>adds</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.requests.map((r) => (
                        <tr key={r.id} className={r.got !== r.expected ? 'dupe' : ''}>
                          <td>{r.id}</td>
                          <td>
                            {r.who}: {r.what}
                          </td>
                          <td>{r.where}</td>
                          <td>{r.expected}</td>
                          <td>{r.got}</td>
                          <td>{r.ms ? `${r.ms} ms` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="sim-empty">no requests yet</div>
              )}
            </div>
            <div className="sim-store">
              <h3>
                <span>Decision log</span>
              </h3>
              {s.decisions.length ? (
                <div className="sim-tw pol-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>id</th>
                        <th>from</th>
                        <th>input</th>
                        <th>result</th>
                        <th>revision</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.decisions.map((d) => (
                        <tr key={d.id}>
                          <td>{d.id}</td>
                          <td>{d.where.replace(' sidecar', '').replace('central OPA cluster', 'central')}</td>
                          <td>{d.input}</td>
                          <td>{String(d.result)}</td>
                          <td>{d.revision}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="sim-empty">{mode === 'code' ? 'no decision log: each service decides in its own code' : 'no rows'}</div>
              )}
            </div>
            <div className="sim-store">
              <h3>
                <span>Invariants</span>
              </h3>
              <div className="sim-inv">
                {checks(s, mode).map(([name, detail, status]) => (
                  <div className="sim-chk-row" key={name}>
                    <span className={`sim-mark ${status}`}>{status === 'ok' ? 'holds' : status === 'bad' ? 'broken' : 'pending'}</span>
                    <span>
                      <b>{name}</b> <span className="sim-muted sim-small">{detail}</span>
                    </span>
                  </div>
                ))}
                <div className={`sim-verdict ${final ? (verdictIsBad(s, mode) ? 'bad' : 'good') : 'wait'}`}>{final ? verdictText(mode) : 'Verdict appears when the run finishes. Press Run to skip ahead.'}</div>
              </div>
            </div>
          </div>
        </div>

        <div className="sim-console" aria-label="Console">
          {s.log.length ? (
            s.log.map((l, i) => (
              <div key={i} className={`c-${l.actor}`}>
                {l.text}
              </div>
            ))
          ) : (
            <div className="sim-muted">console empty</div>
          )}
        </div>

        <div>
          <h3 style={{ marginBottom: 8 }}>Experiments to run</h3>
          <div className="sim-try">
            {EXPERIMENTS.map((exp) => (
              <button key={exp.label} type="button" onClick={() => runExperiment(exp)}>
                <b>{exp.label}</b>
                {exp.title}
              </button>
            ))}
          </div>
        </div>
      </div>

      <section aria-labelledby="w1" className="sim-section">
        <h2 id="w1">What you just debugged</h2>
        <div className="sim-cards">
          <div className="sim-card">
            <h3>A rule in code is a rule to copy</h3>
            <p>The reports team added the contractor rule. The back office had its own copy, and nobody searched for it. And no log said which rule let Carl in.</p>
          </div>
          <div className="sim-card">
            <h3>Central decisions are consistent, and fragile</h3>
            <p>One change refused Carl everywhere, with a log of every decision. Then one outage made every service refuse everything, including Ana's legitimate refund.</p>
          </div>
          <div className="sim-card">
            <h3>Sidecars are fast and sturdy, and can lag</h3>
            <p>
              Each service asked the OPA beside it, and decisions survived the bundle server's outage. But a sidecar on OPA's default 60 to 120 second polling still ran the old
              policy a minute after the rule was announced.
            </p>
          </div>
          <div className="sim-card">
            <h3>"Live" should mean "everywhere"</h3>
            <p>
              Long polling cut the lag to about a second, and the rule was announced only when every sidecar's status report showed the new revision. Every decision is logged
              with the revision that made it.
            </p>
          </div>
        </div>
        <div className="sim-card">
          <h3>Each fix moves the responsibility somewhere</h3>
          <ul className="t">
            <li>
              <b>Every path must ask.</b> The policy engine can't protect a screen that never calls it. List every enforcement point, and test that each one denies by default.
            </li>
            <li>
              <b>The input is the service's job.</b> OPA decides on what it's given. If the back office forgot to send <code>dataset.pii</code>, the rule would never match. Keep
              the input shape in one shared client library, and test it.
            </li>
            <li>
              <b>The policy repository is now production code.</b> A bad merge can deny every refund or allow every export. Review, test with <code>opa test</code>, and roll
              out bundles gradually.
            </li>
            <li>
              <b>Someone must watch the status reports.</b> Long polling makes lag rare, not impossible. Alert when any decision point is behind the latest revision for more
              than a few seconds.
            </li>
            <li>
              <b>Decision logs hold personal data.</b> The input includes who asked and what. OPA can mask fields before logs leave it, so decide what an auditor really needs.
            </li>
          </ul>
        </div>
      </section>

      <section id="opa" aria-labelledby="k1" className="sim-section">
        <h2 id="k1">How to run it with OPA</h2>
        <p className="sim-lede">
          Open Policy Agent is a Cloud Native Computing Foundation graduated project. Its docs say it is most often deployed as a sidecar, and less commonly as an external
          service. The details below are from its documentation at the time of writing. Check them for your version.
        </p>
        <div className="sim-card">
          <h3>1. The policy, with tests</h3>
          <pre className="sim-block">{`# policy/app.rego
package app

default allow := false

allow if {
  input.action == "refund"
  input.amount <= 1000
}

allow if {
  input.action == "refund"
  input.user.role == "manager"
}

allow if {
  input.action == "export"
  input.user.staff
  not contractor_pii
}

contractor_pii if {
  input.user.role == "contractor"
  input.dataset.pii
}

# policy/app_test.rego: run with "opa test policy/"
test_contractor_cannot_export_customers if {
  not allow with input as {"action": "export", "user": {"role": "contractor", "staff": true},
                           "dataset": {"pii": true}}
}`}</pre>
          <p className="sim-small">
            OPA 1.0 requires the <code>if</code> keyword on rules with a body. Rules with the same name are alternatives, and <code>default allow := false</code> turns "no
            rule matched" into a clear no.
          </p>
        </div>
        <div className="sim-card">
          <h3>2. Each sidecar's configuration: bundles, status and decision logs</h3>
          <pre className="sim-block">{`services:
  control-plane:
    url: https://policies.internal

bundles:
  app:
    service: control-plane
    resource: bundles/app.tar.gz
    polling:
      min_delay_seconds: 60              # OPA's defaults are 60 and 120
      max_delay_seconds: 120
      long_polling_timeout_seconds: 10   # mode 4: the server answers as soon as a new revision exists

status:
  service: control-plane                 # reports the active bundle revision

decision_logs:
  service: control-plane                 # every decision, with the bundle revision`}</pre>
          <p className="sim-small">
            Start it with <code>opa run --server --config-file config.yaml</code>, and call <code>POST /v1/data/app/allow</code> with <code>{'{"input": ...}'}</code>. The answer is
            in <code>result</code>. If the decision is undefined, OPA returns 200 without a <code>result</code> key, so treat a missing result as a no.
          </p>
        </div>
        <div className="sim-card">
          <h3>3. Readiness, and what the logs contain</h3>
          <ul className="t">
            <li>
              <b>Don't take traffic before the policy loads.</b> <code>GET /health?bundles</code> returns 500 until the configured bundles have been activated, so use it as the
              pod's readiness probe. The docs note it checks only the first activation.
            </li>
            <li>
              <b>Status</b> reports include each bundle's <code>active_revision</code>. That's what mode 4 waits for before announcing a rule.
            </li>
            <li>
              <b>Decision logs</b> include a <code>decision_id</code>, the <code>input</code>, the <code>result</code>, a timestamp, and <code>bundles</code> with the revision
              in use. Masking can remove sensitive input fields before they leave OPA.
            </li>
          </ul>
        </div>
        <div className="sim-card">
          <h3>4. Other places OPA can decide</h3>
          <ul className="t">
            <li>
              <b>At the proxy.</b> The OPA-Envoy plugin implements Envoy's External Authorization API, so Envoy, or a mesh built on it, asks OPA before routing a request.
            </li>
            <li>
              <b>Inside the process.</b> OPA can be embedded as a Go library, or a policy compiled to WebAssembly and run in any Wasm runtime.
            </li>
            <li>
              <b>In the database query.</b> The Compile API partially evaluates a policy into a condition, including SQL such as <code>WHERE employees.department =
              'engineering'</code>, for filtering lists.
            </li>
          </ul>
        </div>
      </section>

      <section id="real" aria-labelledby="r1" className="sim-section">
        <h2 id="r1">How do you build this for real?</h2>
        <p className="sim-lede">The debugger shows the logic. These details decide whether externalized policy holds up.</p>
        <div className="sim-card">
          <h3>One client library for every service</h3>
          <pre className="sim-block">{`class Authz(private val opa: HttpClient, private val timeout: Duration = 50.ms) {
  fun allow(user: User, action: String, resource: Map<String, Any?>): Boolean = try {
    val body = mapOf("input" to mapOf("user" to user.claims(), "action" to action) + resource)
    val res = opa.post("http://localhost:8181/v1/data/app/allow", body, timeout)
    res.status == 200 && res.json["result"] == true      // missing result: undefined, so no
  } catch (e: Exception) {
    metrics.increment("authz.error")                       // deny, and make the failure visible
    false
  }
}`}</pre>
          <p className="sim-small">
            One shared client keeps the input shape, the timeout and the fail-closed rule the same in every service, which is most of what keeps decisions consistent.
          </p>
        </div>
        <div className="sim-card">
          <h3>What catches people in production</h3>
          <ul className="t">
            <li>
              <b>Paths that never ask.</b> Batch jobs, admin scripts and support tools skip the gateway. Inventory every way data leaves, and add a check or a test to each.
            </li>
            <li>
              <b>Stale data in bundles.</b> Roles copied into a bundle are as old as the bundle. Pass fast-changing facts in the input, and see{' '}
              <Link to="/guides/rbac-abac-rebac">RBAC vs ABAC vs ReBAC</Link> for why freshness matters.
            </li>
            <li>
              <b>Too much traffic to a central point.</b> A list page that checks 50 items makes 50 network calls. Batch, filter in the query, or decide beside the service.
            </li>
            <li>
              <b>Rolling out a bad policy.</b> Ship bundles to a few sidecars first, compare their decisions with the old policy, then widen.
            </li>
            <li>
              <b>Nobody owns the policy.</b> Name an owner for each rule, and keep the reason in the policy repository, so the next change has context.
            </li>
          </ul>
        </div>
        <div className="sim-card">
          <h3>A standard request between enforcement and decision points</h3>
          <p>
            The OpenID AuthZEN working group has published an Authorization API that standardizes the request a PEP sends to a PDP: a subject, an action, a resource and an
            optional context, sent to an evaluation endpoint such as <code>/access/v1/evaluation</code>. Check its current status before relying on it, but it's worth knowing
            if you want to switch decision engines later.
          </p>
        </div>
      </section>

      <section aria-labelledby="w3" className="sim-section">
        <h2 id="w3">Words from this page</h2>
        <dl className="gl">
          <dt>PEP, policy enforcement point</dt>
          <dd>Where a request is stopped or allowed: the service, the gateway or the proxy. It asks, and enforces the answer.</dd>
          <dt>PDP, policy decision point</dt>
          <dd>Where rules are evaluated to produce allow or deny. Here, OPA.</dd>
          <dt>PIP, policy information point</dt>
          <dd>A source of extra facts the decision needs, such as a user's department.</dd>
          <dt>PAP, policy administration point</dt>
          <dd>Where policies are written and managed. Here, the policy repository and bundle server.</dd>
          <dt>OPA</dt>
          <dd>Open Policy Agent: a general-purpose policy engine that answers questions about JSON input using policies written in Rego.</dd>
          <dt>Rego</dt>
          <dd>OPA's policy language. Rules with the same name are alternatives.</dd>
          <dt>Sidecar</dt>
          <dd>A helper process running next to a service, in the same pod, reached over localhost.</dd>
          <dt>Bundle</dt>
          <dd>A packaged, versioned set of policies and data that OPA downloads from a server.</dd>
          <dt>Long polling</dt>
          <dd>Keeping a request open at the server until there is something new, instead of asking again on a timer.</dd>
          <dt>Decision log</dt>
          <dd>A record of each decision: who asked, the input, the result and the policy revision.</dd>
          <dt>Fail closed, fail open</dt>
          <dd>Denying, or allowing, when a decision can't be made. For permissions, fail closed.</dd>
          <dt>Partial evaluation</dt>
          <dd>Evaluating a policy with some inputs unknown, to produce a simpler condition, such as a SQL filter.</dd>
        </dl>
      </section>

      <section aria-labelledby="w4" className="sim-section">
        <h2 id="w4">Explain it in a design review</h2>
        <div className="sim-say">
          "Our refund and export rules apply in several services, so I'd take them out of service code and write them once, in Rego, with tests, reviewed like code. Each
          service calls an OPA sidecar over localhost through one shared client library, so a decision costs well under a millisecond, and an error means deny. Policies ship
          as versioned bundles. Sidecars long-poll, so a change arrives in about a second, and we only call a rule live once every sidecar's status shows the new revision.
          The readiness probe waits for the first bundle, decisions keep working if the bundle server is down, and every decision is logged with its revision. Lists use
          partial evaluation to filter in the database."
        </div>
        <p className="sim-muted sim-small">
          Questions reviewers ask. "Why not one central OPA?" Every request would depend on its latency and its uptime. "Why not keep checks in code?" The same rule would
          live in many places, and one gets forgotten. "What if a sidecar has an old policy?" Status reports show its revision, and we alert when it falls behind. "Does this
          replace authentication?" No: OPA decides on the identity it's given, so the token must still be verified first.
        </p>
      </section>

      <div className="sim-footer">
        The simulation is deterministic and simplified. Network times are illustrative. The sidecar polling times are fixed so the story is the same each run; OPA picks a
        random delay between its minimum and maximum. Decision log fields are trimmed. Sources: NIST SP 800-162 for PEP, PDP, PIP and PAP; the Open Policy Agent
        documentation on integration, the REST API, policy language, bundles, configuration, status, decision logs, Envoy, testing and data filtering; and the OpenID AuthZEN
        Authorization API.
      </div>
    </div>
  )
}
