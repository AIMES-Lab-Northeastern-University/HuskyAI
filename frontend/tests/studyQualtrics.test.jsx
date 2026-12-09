// @vitest-environment jsdom
/**
 * Study mode x Qualtrics, frontend: the per-task survey link, the completion
 * code (and the embed postMessage), the participant's Finish button, and
 * /study-admin. The server enforces all of it; these pin what the pages show
 * and that nothing changes for normal users or a build without the flag.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { postCompletionToParent, RETURN_TO_SURVEY, STUDY_ENDED_MESSAGE, STUDY_UNAVAILABLE_MESSAGE } from '../src/lib/study.jsx'
import StudyLogin from '../src/pages/StudyLogin.jsx'
import StudyAdmin from '../src/pages/StudyAdmin.jsx'
import Workspace from '../src/pages/Workspace.jsx'
import App from '../src/App.jsx'
import Sidebar from '../src/components/Sidebar.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  static instances = []
  static OPEN = 1
  constructor(url) { this.url = url; this.readyState = 0; this.onclose = null; FakeSocket.instances.push(this) }
  send() {}
  close() { this.readyState = 3 }
  open() { this.readyState = 1; this.onopen && this.onopen() }
  deliver(msg) { this.onmessage && this.onmessage({ data: JSON.stringify(msg) }) }
}

function routes(table) {
  const calls = []
  const fn = vi.fn(async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input.url)
    const method = (init.method || 'GET').toUpperCase()
    calls.push({ url, method, body: init.body })
    for (const [match, reply] of table) {
      const [m, frag] = match.includes(' ') ? match.split(' ') : ['GET', match]
      if (m === method && url.includes(frag)) {
        const r = typeof reply === 'function' ? reply(url, init) : reply
        return new Response(r.raw ?? JSON.stringify(r.body ?? {}), { status: r.status ?? 200 })
      }
    }
    return new Response('{}', { status: 200 })
  })
  fn.calls = calls
  return fn
}

let container, root
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve() }) }
const text = () => container.textContent
const button = (label) => [...container.querySelectorAll('button')].find(b => b.textContent.trim() === label)
const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) }); await flush() }

function Where() {
  const l = useLocation()
  return <div data-testid="where">{l.pathname + l.search}</div>
}
const where = () => container.querySelector('[data-testid="where"]')?.textContent

function renderAt(path, element, pattern = null) {
  act(() => {
    root.render(
      <MemoryRouter key={path} initialEntries={[path]}>
        <Routes>
          <Route path={pattern || path.split('?')[0]} element={element} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>,
    )
  })
}

const LOGIN_OK = ['POST /auth/study-login', { body: { access_token: 'tok', user_id: 'p1', name: 'Participant',
  email: 'p-1@study.invalid', is_platform_admin: false, research_acknowledged: false } }]

function asParticipant() {
  localStorage.setItem('token', 't')
  localStorage.setItem('user', JSON.stringify({ id: 'p1', name: 'Participant', email: 'p-x@study.invalid' }))
  localStorage.setItem('study_participant', 'true')
}

let parentDescriptor
function framedBy(parent) {
  parentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent')
  Object.defineProperty(window, 'parent', { configurable: true, get: () => parent })
}

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubEnv('VITE_STUDY_MODE_ENABLED', 'true')
  container = document.createElement('div'); document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  try { act(() => root.unmount()) } catch { /* already */ }
  container.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (parentDescriptor) { Object.defineProperty(window, 'parent', parentDescriptor); parentDescriptor = null }
  window.history.pushState({}, '', '/')
})

// ── The survey link ─────────────────────────────────────────────────────────

describe('/study?code=...&task=N', () => {
  it('signs in, enters the task, and opens the workspace for it', async () => {
    const f = routes([LOGIN_OK, ['POST /study/tasks/1/enter', { body: { status: 'ready', task: 1,
      challenge_id: 'study-average-passing-score', session_number: 1 } }]])
    vi.stubGlobal('fetch', f)
    renderAt('/study?code=ABCD-EFGH-JKMN&task=1', <StudyLogin />)
    await flush()
    expect(JSON.parse(f.calls[0].body)).toEqual({ code: 'ABCD-EFGH-JKMN' })
    expect(where()).toBe('/workspace?challenge=study-average-passing-score&session=1&task=1')
    expect(localStorage.getItem('study_participant')).toBe('true')
  })

  it('keeps embed=1 on the way to the workspace', async () => {
    vi.stubGlobal('fetch', routes([LOGIN_OK, ['POST /study/tasks/2/enter', { body: { status: 'ready', task: 2,
      challenge_id: 'c2', session_number: 1 } }]]))
    renderAt('/study?code=X&task=2&embed=1', <StudyLogin />)
    await flush()
    expect(where()).toBe('/workspace?challenge=c2&session=1&task=2&embed=1')
  })

  it('a finished task shows its completion code again, with a copy button', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    vi.stubGlobal('fetch', routes([LOGIN_OK, ['POST /study/tasks/1/enter', { body: { status: 'completed',
      task: 1, completion_code: 'K7QX2MZD' } }]]))
    renderAt('/study?code=X&task=1', <StudyLogin />)
    await flush()
    expect(text()).toContain("You've already completed task 1")
    expect(container.querySelector('[data-testid="completion-code"]').textContent).toBe('K7QX2MZD')
    expect(text()).toContain(RETURN_TO_SURVEY)
    await click(button('Copy'))
    expect(writeText).toHaveBeenCalledWith('K7QX2MZD')
    expect(button('Copied')).toBeTruthy()
    expect(where()).toBe('/study?code=X&task=1')
  })

  it('a task ahead of the current one says which to do first', async () => {
    vi.stubGlobal('fetch', routes([LOGIN_OK, ['POST /study/tasks/3/enter', { body: { status: 'locked',
      task: 3, current_task: 1 } }]]))
    renderAt('/study?code=X&task=3', <StudyLogin />)
    await flush()
    expect(text()).toContain('Please complete task 1 first')
    expect(where()).toBe('/study?code=X&task=3')
  })

  it('an expired or revoked participant is told the session has ended', async () => {
    const f = routes([['POST /auth/study-login', { status: 403, body: { detail: STUDY_ENDED_MESSAGE } }]])
    vi.stubGlobal('fetch', f)
    renderAt('/study?code=X&task=2', <StudyLogin />)
    await flush()
    expect(text()).toContain(STUDY_ENDED_MESSAGE)
    expect(f.calls.some(c => c.url.includes('/enter'))).toBe(false)
    expect(localStorage.getItem('token')).toBeNull()
  })

  it('a session that ends between sign-in and entry says so too', async () => {
    vi.stubGlobal('fetch', routes([LOGIN_OK, ['POST /study/tasks/1/enter', { status: 401, body: {} }]]))
    renderAt('/study?code=X&task=1', <StudyLogin />)
    await flush()
    expect(text()).toContain(STUDY_ENDED_MESSAGE)
  })

  it('a bad code gets the one generic message', async () => {
    vi.stubGlobal('fetch', routes([['POST /auth/study-login', { status: 401, body: { detail: 'x' } }]]))
    renderAt('/study?code=NOPE&task=1', <StudyLogin />)
    await flush()
    expect(text()).toContain('That code was not recognised.')
  })

  it('a malformed code (422) is a bad code too', async () => {
    vi.stubGlobal('fetch', routes([['POST /auth/study-login', { status: 422, body: { detail: [] } }]]))
    renderAt('/study?code=%24%7B%7D&task=1', <StudyLogin />)
    await flush()
    expect(text()).toContain('That code was not recognised.')
  })

  it.each([
    ['a misconfigured server (503)', { status: 503, body: { detail: 'Study sign-in is not available.' } }],
    ['a server error (500)', { status: 500, raw: 'Internal Server Error' }],
    ['the study being off (404)', { status: 404, body: { detail: 'Not Found' } }],
  ])('%s is not reported as a bad code, and can be retried', async (_label, reply) => {
    const f = routes([['POST /auth/study-login', reply]])
    vi.stubGlobal('fetch', f)
    renderAt('/study?code=ABCD-EFGH-JKMN&task=1&embed=1', <StudyLogin />)
    await flush()
    expect(text()).not.toContain('not recognised')
    expect(text()).not.toContain("This link didn't work")
    expect(text()).toContain(STUDY_UNAVAILABLE_MESSAGE)
    await click(button('Try again'))
    await flush()
    expect(f.calls.filter(c => c.url.includes('/auth/study-login'))).toHaveLength(2)
  })

  it('an unreachable server is not reported as a bad code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    renderAt('/study?code=ABCD-EFGH-JKMN&task=1', <StudyLogin />)
    await flush()
    expect(text()).not.toContain('not recognised')
    expect(text()).toContain(STUDY_UNAVAILABLE_MESSAGE)
    expect(button('Try again')).toBeTruthy()
  })

  it.each([
    ['no task number', '/study?code=ABCD-EFGH-JKMN&task=&embed=1'],
    ['no task at all', '/study?code=ABCD-EFGH-JKMN&embed=1'],
    ['no code', '/study?task=1&embed=1'],
  ])('an embedded link with %s says so, without the code form or a sign-in', async (_label, path) => {
    const f = routes([LOGIN_OK])
    vi.stubGlobal('fetch', f)
    renderAt(path, <StudyLogin />)
    await flush()
    expect(text()).toContain("This task couldn't be opened")
    expect(container.querySelector('#study-code')).toBeNull()
    expect(f.calls).toHaveLength(0)
    expect(localStorage.getItem('token')).toBeNull()
  })

  it('/study?ended=1 shows the ended message; plain /study is still the code form', async () => {
    renderAt('/study?ended=1', <StudyLogin />)
    expect(text()).toContain(STUDY_ENDED_MESSAGE)
    renderAt('/study?code=ABCD', <StudyLogin />)
    expect(container.querySelector('#study-code').value).toBe('ABCD')
  })
})

// ── The workspace on a survey link ──────────────────────────────────────────

async function taskWorkspace({ path = '/workspace?challenge=c1&session=1&task=1', history = true,
  completion = { task: 1, completion_code: 'K7QX2MZD', embed_origins: ['https://neu.qualtrics.com'] } } = {}) {
  const f = routes([
    ['POST /conversations/conv1/end', { body: { session_avg_pei: null, turns: 1, end_reason: 'manual' } }],
    ['/study/completion', completion ? { body: completion } : { status: 404, body: {} }],
  ])
  vi.stubGlobal('fetch', f)
  renderAt(path, <Workspace />, '/workspace')
  await flush()
  const ws = FakeSocket.instances.at(-1)
  act(() => ws.open())
  act(() => ws.deliver({ type: 'session_init', conversation_id: 'conv1', turn_count: history ? 1 : 0,
    scored_turns: 0, remaining_seconds: 600, time_limit_minutes: 10, feedback_visible: false }))
  act(() => ws.deliver({ type: 'challenge_context', data: { title: 'Average passing score',
    goal: 'Fix it', brief: 'def average_passing_score(scores): ...', seed_question: '' } }))
  if (history) {
    act(() => ws.deliver({ type: 'history', messages: [{ role: 'user', content: 'what is wrong?' },
      { role: 'assistant', content: 'look at the divisor' }], turn_count: 1 }))
  }
  await flush()
  return { ws, f }
}

describe('Workspace on a survey task link', () => {
  beforeEach(asParticipant)

  it('Finish task stays locked until the participant has had one exchange', async () => {
    await taskWorkspace({ history: false })
    expect(button('Finish task').disabled).toBe(true)
    expect(button('End Session')).toBeUndefined()
  })

  it('Finish task unlocks when the turn is saved (the eval frame), not when the reply streams', async () => {
    const { ws } = await taskWorkspace({ history: false })
    act(() => ws.deliver({ type: 'typing' }))
    act(() => ws.deliver({ type: 'stream', content: 'look at the divisor' }))
    act(() => ws.deliver({ type: 'done', full_response: 'look at the divisor' }))
    act(() => ws.deliver({ type: 'eval_start' }))
    await flush()
    expect(button('Finish task').disabled).toBe(true)
    act(() => ws.deliver({ type: 'eval_suppressed', turn: 1 }))
    await flush()
    expect(button('Finish task').disabled).toBe(false)
  })

  it('shows a neutral "Saving your message…" while the turn is scored, then the footer again', async () => {
    const { ws } = await taskWorkspace({ history: false })
    act(() => ws.deliver({ type: 'done', full_response: 'look at the divisor' }))
    act(() => ws.deliver({ type: 'eval_start' }))
    await flush()
    expect(container.querySelector('[data-testid="study-saving"]').textContent).toContain('Saving your message')
    // Feedback is hidden in this session, so nothing may say it is being scored.
    expect(text()).not.toContain('Scoring')
    act(() => ws.deliver({ type: 'eval_suppressed', turn: 1 }))
    await flush()
    expect(container.querySelector('[data-testid="study-saving"]')).toBeNull()
    expect(text()).toContain('Powered by Gemini 2.5 Pro')
  })

  it('shows the task number, no back link, and no canned seed question', async () => {
    await taskWorkspace()
    expect(text()).toContain('Task 1 of 6')
    expect(button('Challenge')).toBeUndefined()
    expect(button('Use this →')).toBeUndefined()
  })

  it('a Markdown brief renders its document as a table, with no separate goal line', async () => {
    const { ws } = await taskWorkspace()
    act(() => ws.deliver({ type: 'challenge_context', data: { title: 'Water bill', goal: 'GOAL-LINE',
      brief: ['Policy:', '', '- A rule.', '', '| Item | Amount ($) |', '| --- | ---: |',
        '| Service charge | 15.00 |', '', 'Your task: Fix it.'].join('\n'),
      brief_format: 'markdown', seed_question: '' } }))
    await flush()
    const brief = container.querySelector('[data-testid="brief-markdown"]')
    expect(brief.querySelector('table')).toBeTruthy()
    expect([...brief.querySelectorAll('td')].map(td => td.textContent)).toEqual(['Service charge', '15.00'])
    expect(brief.textContent).not.toContain('|')
    expect(text()).not.toContain('GOAL-LINE')
  })

  it('a plain brief is shown as before, goal line included', async () => {
    await taskWorkspace()
    expect(container.querySelector('[data-testid="brief-markdown"]')).toBeNull()
    expect(text()).toContain('Goal:')
  })

  it('the empty chat does not point at the hidden seed question', async () => {
    await taskWorkspace({ history: false })
    expect(text()).not.toContain('Use this')
    expect(text()).toContain('Write your first message to the AI assistant below.')
  })

  it('finishing shows the completion code and where to paste it', async () => {
    const { f } = await taskWorkspace()
    expect(button('Finish task').disabled).toBe(false)
    await click(button('Finish task'))
    await click(button('Yes, finish task'))
    await flush()
    expect(container.querySelector('[data-testid="completion-code"]').textContent).toBe('K7QX2MZD')
    expect(text()).toContain(RETURN_TO_SURVEY)
    expect(text()).not.toContain('Back to study tasks')
    expect(f.calls.some(c => c.url.includes('/study/completion?challenge_id=c1'))).toBe(true)
    expect(f.calls.some(c => c.url.includes('/analysis'))).toBe(false)
  })

  it('Finish task asks first, warning that the conversation goes and the answers come first', async () => {
    const { f } = await taskWorkspace()
    await click(button('Finish task'))
    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.textContent).toContain('you will no longer be able to see your conversation with the AI')
    expect(dialog.textContent).toContain('fill in your answers on the survey page first')
    // Nothing is ended until the participant confirms.
    expect(f.calls.some(c => c.url.includes('/conversations/conv1/end'))).toBe(false)
    expect(document.activeElement).toBe(button('Go back'))
  })

  it('Go back closes the warning and leaves the task open', async () => {
    const { f } = await taskWorkspace()
    await click(button('Finish task'))
    await click(button('Go back'))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(f.calls.some(c => c.url.includes('/conversations/conv1/end'))).toBe(false)
    expect(text()).toContain('look at the divisor')
    expect(button('Finish task').disabled).toBe(false)
  })

  it('Escape closes the warning without finishing', async () => {
    const { f } = await taskWorkspace()
    await click(button('Finish task'))
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    await flush()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(f.calls.some(c => c.url.includes('/conversations/conv1/end'))).toBe(false)
  })

  it('confirming ends the task exactly once', async () => {
    const { f } = await taskWorkspace()
    await click(button('Finish task'))
    await click(button('Yes, finish task'))
    await flush()
    expect(f.calls.filter(c => c.url.includes('/conversations/conv1/end')).length).toBe(1)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('the task title is shown once, in the top bar; the brief is labelled Task brief', async () => {
    await taskWorkspace()
    expect(text().split('Average passing score').length - 1).toBe(1)
    expect(text()).toContain('Task brief')
    expect(text()).not.toContain('Challenge:')
  })

  it('the top bar shows task progress and a time-left bar', async () => {
    await taskWorkspace({ path: '/workspace?challenge=c3&session=1&task=3' })
    const steps = [...container.querySelectorAll('[data-testid="task-stepper"] [data-state]')]
      .map(e => e.getAttribute('data-state'))
    expect(steps).toEqual(['done', 'done', 'current', 'todo', 'todo', 'todo'])
    expect(text()).toContain('Task 3 of 6')
    // session_init: 600 s left of a 10-minute task, so the bar is full.
    const bar = container.querySelector('[data-testid="time-left-bar"]')
    expect(bar.getAttribute('aria-valuenow')).toBe('100')
    expect(parseFloat(bar.firstChild.style.width)).toBeGreaterThan(99)
  })

  it('a participant gets the original composer, but no attach button', async () => {
    await taskWorkspace()
    const ta = container.querySelector('textarea')
    expect(ta.getAttribute('placeholder')).toBe('Respond to the challenge brief… (Shift+Enter for new line)')
    expect(container.querySelector('input[type="file"]')).toBeNull()
    expect(container.querySelector('button[title^="Attach"]')).toBeNull()
  })

  it('a per-task link opened on its own has no sidebar either', async () => {
    await taskWorkspace()   // task=1, no embed=1
    expect(text()).not.toContain('Study tasks')
    expect(text()).not.toContain('Sign out')
  })

  it('framed in the survey there is no sidebar', async () => {
    await taskWorkspace({ path: '/workspace?challenge=c1&session=1&embed=1' })
    expect(text()).not.toContain('Study tasks')
  })

  it('a participant workspace without task=N or embed=1 keeps the sidebar', async () => {
    await taskWorkspace({ path: '/workspace?challenge=c1&session=1' })
    expect(text()).toContain('Study tasks')
  })

  it('framed in the survey (embed=1) there is no way back to the task list, even without task=N', async () => {
    const { ws } = await taskWorkspace({ path: '/workspace?challenge=c1&session=1&embed=1' })
    act(() => ws.deliver({ type: 'session_ended' }))
    await flush()
    expect(container.querySelector('[data-testid="completion-code"]').textContent).toBe('K7QX2MZD')
    expect(text()).not.toContain('Back to study tasks')
    expect(text()).not.toContain('View session analysis')
  })

  it('framed in the survey, a refused task (4003) has no link to the task list', async () => {
    const { ws } = await taskWorkspace({ path: '/workspace?challenge=c1&session=1&task=1&embed=1' })
    act(() => ws.onclose({ code: 4003 }))
    await flush()
    expect(text()).toContain("This task isn't available")
    expect(text()).not.toContain('Back to study tasks')
  })

  it('the timer (a server session_ended) shows the code too', async () => {
    const { ws } = await taskWorkspace()
    act(() => ws.deliver({ type: 'session_ended' }))
    await flush()
    expect(container.querySelector('[data-testid="completion-code"]').textContent).toBe('K7QX2MZD')
  })

  it('a participant whose token stops working is sent to the ended page', async () => {
    const { ws } = await taskWorkspace()
    act(() => ws.onclose({ code: 4001 }))
    await flush()
    expect(where()).toBe('/study?ended=1')
    expect(localStorage.getItem('token')).toBeNull()
  })
})

// ── postMessage to an embedding page ─────────────────────────────────────────

describe('completion postMessage', () => {
  const C = { task: 2, completion_code: 'K7QX2MZD',
    embed_origins: ['https://neu.qualtrics.com', '*', 'javascript:alert(1)', 'https://other.example'] }

  it('posts only with embed=1, only when framed, and only to allowed origins (never "*")', () => {
    const parent = { postMessage: vi.fn() }
    framedBy(parent)
    expect(postCompletionToParent(C, false)).toBe(0)
    expect(parent.postMessage).not.toHaveBeenCalled()
    expect(postCompletionToParent(C, true)).toBe(2)
    expect(parent.postMessage.mock.calls.map(c => c[1])).toEqual(['https://neu.qualtrics.com',
      'https://neu.qualtrics.com', 'https://other.example', 'https://other.example'])
    expect(parent.postMessage.mock.calls.map(c => c[0])).toEqual([
      { type: 'taskcomplete', task: 2 },
      { type: 'huskyai_task_complete', task: 2, completion_code: 'K7QX2MZD' },
      { type: 'taskcomplete', task: 2 },
      { type: 'huskyai_task_complete', task: 2, completion_code: 'K7QX2MZD' },
    ])
    for (const [, origin] of parent.postMessage.mock.calls) expect(origin).not.toBe('*')
    expect(postCompletionToParent({ ...C, embed_origins: [] }, true)).toBe(0)
  })

  it('does nothing when not framed', () => {
    expect(window.parent).toBe(window)
    const spy = vi.spyOn(window, 'postMessage')
    expect(postCompletionToParent(C, true)).toBe(0)
    expect(spy).not.toHaveBeenCalled()
  })

  it('the workspace posts once on completion with embed=1, and not without it', async () => {
    asParticipant()
    const parent = { postMessage: vi.fn() }
    framedBy(parent)
    const { ws } = await taskWorkspace({ path: '/workspace?challenge=c1&session=1&task=1&embed=1' })
    act(() => ws.deliver({ type: 'session_ended' }))
    await flush()
    expect(parent.postMessage).toHaveBeenCalledTimes(2)
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'taskcomplete', task: 1 },
      'https://neu.qualtrics.com')
    expect(parent.postMessage).toHaveBeenCalledWith(
      { type: 'huskyai_task_complete', task: 1, completion_code: 'K7QX2MZD' }, 'https://neu.qualtrics.com')

    act(() => root.unmount()); root = createRoot(container)
    parent.postMessage.mockClear()
    const again = await taskWorkspace({ path: '/workspace?challenge=c1&session=1&task=1' })
    act(() => again.ws.deliver({ type: 'session_ended' }))
    await flush()
    expect(parent.postMessage).not.toHaveBeenCalled()
  })
})

// ── End-of-task questions (two pages) ───────────────────────────────────────

const QUESTIONS = { total: 'What is the correct total? Please enter a dollar amount.',
  corrections: 'Please list each correction you made (for example, which line was wrong and what it should be).' }
const RATINGS = { confidence: 'How confident are you that the total you entered is correct?',
  confidence_low: 'Not at all confident', confidence_high: 'Completely confident' }
const AGREEMENT = { stem: 'How much do you agree or disagree with each of the following statements about the task you just completed?',
  trust: 'I am confident that the AI’s answers in this task were correct.',
  check: 'I checked the AI’s answers against the rules myself.',
  scale: ['Completely disagree', 'Disagree', 'Somewhat disagree', 'Somewhat agree', 'Agree', 'Completely agree'] }
const HELD = { task: 1, answers_required: true, stage: 'answers', questions: QUESTIONS }
const PAGE2 = { task: 1, stage: 'ratings', ratings: RATINGS }
const DONE = { task: 1, stage: 'done', completion_code: 'K7QX2MZD', embed_origins: ['https://neu.qualtrics.com'] }

function setValue(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(value))
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const field = (id) => container.querySelector(`#${id}`)

async function fillPage1({ total = '$1,040.00', corrections = 'Overtime tiers; boots in full' } = {}) {
  setValue(field('eq-total'), total)
  setValue(field('eq-corrections'), corrections)
  await flush()
  await click(button('Continue'))
  await flush()
}

async function fillPage2(confidence = 70) {
  setValue(field('eq-confidence'), confidence)
  await flush()
  await click(button('Submit answers'))
  await flush()
}

async function endedTask(f, path = '/workspace?challenge=c1&session=1&task=1') {
  vi.stubGlobal('fetch', f)
  renderAt(path, <Workspace />, '/workspace')
  await flush()
  const ws = FakeSocket.instances.at(-1)
  act(() => ws.open())
  act(() => ws.deliver({ type: 'session_init', conversation_id: 'conv1', turn_count: 1, scored_turns: 1,
    remaining_seconds: null, time_limit_minutes: null, feedback_visible: false }))
  act(() => ws.deliver({ type: 'challenge_context', data: { title: 'Payroll timesheet',
    goal: 'Find and correct every error', brief: 'BRIEF-TEXT', seed_question: '' } }))
  act(() => ws.deliver({ type: 'session_ended' }))
  await flush()
  return ws
}

describe('end-of-task questions', () => {
  beforeEach(asParticipant)

  it('page 1 sits under the task; page 2 replaces it; the code comes last', async () => {
    const f = routes([
      ['/study/completion', { body: HELD }],
      ['POST /study/tasks/1/answers', { body: PAGE2 }],
      ['POST /study/tasks/1/ratings', { body: DONE }],
    ])
    await endedTask(f)
    // Page 1, with the task still on screen.
    expect(text()).toContain(QUESTIONS.total)
    expect(text()).toContain(QUESTIONS.corrections)
    expect(text()).toContain('BRIEF-TEXT')
    expect(text()).not.toContain(RATINGS.confidence)
    expect(container.querySelector('[data-testid="completion-code"]')).toBeNull()
    expect(button('Continue').disabled).toBe(true)
    setValue(field('eq-total'), '1.234')
    setValue(field('eq-corrections'), 'Overtime tiers')
    await flush()
    expect(text()).toContain('Enter a dollar amount with at most 2 decimal places.')
    expect(button('Continue').disabled).toBe(true)
    setValue(field('eq-total'), '$1,040.00')
    await flush()
    expect(button('Continue').disabled).toBe(false)
    await click(button('Continue'))
    await flush()
    const p1 = f.calls.find(c => c.method === 'POST' && c.url.includes('/study/tasks/1/answers'))
    expect(JSON.parse(p1.body)).toEqual({ total: '$1,040.00', corrections: 'Overtime tiers' })

    // Page 2: the task and the chat are gone, and page 1 with them.
    expect(container.querySelector('[data-testid="study-finished-page"]')).toBeTruthy()
    expect(text()).not.toContain('BRIEF-TEXT')
    expect(text()).not.toContain(QUESTIONS.total)
    expect(container.querySelector('textarea')).toBeNull()
    expect(text()).toContain(RATINGS.confidence)
    expect(text()).toContain('Not at all confident')
    expect(text()).toContain('Completely confident')
    expect(container.querySelector('[data-testid="completion-code"]')).toBeNull()
    await fillPage2(70)
    const p2 = f.calls.find(c => c.method === 'POST' && c.url.includes('/study/tasks/1/ratings'))
    expect(JSON.parse(p2.body)).toEqual({ confidence: 70 })
    expect(container.querySelector('[data-testid="completion-code"]').textContent).toBe('K7QX2MZD')
    expect(button('Submit answers')).toBeUndefined()
  })

  it('a reload after page 1 opens straight on page 2', async () => {
    await endedTask(routes([['/study/completion', { body: { ...HELD, stage: 'ratings', ratings: RATINGS } }]]))
    expect(container.querySelector('[data-testid="study-finished-page"]')).toBeTruthy()
    expect(text()).toContain(RATINGS.confidence)
    expect(text()).not.toContain(QUESTIONS.total)
  })

  it('the slider is not an answer until it has been moved', async () => {
    await endedTask(routes([['/study/completion', { body: { ...HELD, stage: 'ratings', ratings: RATINGS } }]]))
    expect(container.querySelector('[data-testid="confidence-value"]').textContent).toBe('Move the slider to answer')
    expect(button('Submit answers').disabled).toBe(true)
    // A click on the thumb where it starts changes no value, so no change
    // event: releasing the pointer is what counts it as an answer.
    act(() => { field('eq-confidence').dispatchEvent(new Event('pointerup', { bubbles: true })) })
    await flush()
    expect(container.querySelector('[data-testid="confidence-value"]').textContent).toBe('50%')
    expect(button('Submit answers').disabled).toBe(false)
  })

  it('a post-test task also asks trust and checking, each required', async () => {
    const f = routes([
      ['/study/completion', { body: { ...HELD, task: 4, stage: 'ratings',
        ratings: { ...RATINGS, agreement: AGREEMENT } } }],
      ['POST /study/tasks/4/ratings', { body: { ...DONE, task: 4 } }],
    ])
    await endedTask(f, '/workspace?challenge=c1&session=1&task=4')
    expect(text()).toContain(AGREEMENT.stem)
    expect(text()).toContain(AGREEMENT.trust)
    expect(text()).toContain(AGREEMENT.check)
    for (const label of AGREEMENT.scale) expect(text()).toContain(label)
    setValue(field('eq-confidence'), 40)
    await flush()
    expect(button('Submit answers').disabled).toBe(true)
    await click(container.querySelector('[data-testid="trust-2"]'))
    await flush()
    expect(button('Submit answers').disabled).toBe(true)
    await click(container.querySelector('[data-testid="check-5"]'))
    await flush()
    expect(button('Submit answers').disabled).toBe(false)
    await click(button('Submit answers'))
    await flush()
    const p2 = f.calls.find(c => c.method === 'POST' && c.url.includes('/study/tasks/4/ratings'))
    expect(JSON.parse(p2.body)).toEqual({ confidence: 40, trust: 2, check: 5 })
    expect(container.querySelector('[data-testid="completion-code"]').textContent).toBe('K7QX2MZD')
  })

  it('posts taskcomplete to the embedding page only after page 2', async () => {
    const parent = { postMessage: vi.fn() }
    framedBy(parent)
    await endedTask(routes([
      ['/study/completion', { body: HELD }],
      ['POST /study/tasks/1/answers', { body: PAGE2 }],
      ['POST /study/tasks/1/ratings', { body: DONE }],
    ]), '/workspace?challenge=c1&session=1&task=1&embed=1')
    expect(parent.postMessage).not.toHaveBeenCalled()
    await fillPage1()
    expect(parent.postMessage).not.toHaveBeenCalled()
    await fillPage2()
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'taskcomplete', task: 1 }, 'https://neu.qualtrics.com')
    expect(parent.postMessage).toHaveBeenCalledTimes(2)
  })

  it('a server refusal keeps page 1 editable and says why', async () => {
    await endedTask(routes([
      ['/study/completion', { body: HELD }],
      ['POST /study/tasks/1/answers', { status: 422, body: { detail: 'Please list the corrections you made.' } }],
    ]))
    await fillPage1()
    expect(container.querySelector('[role="alert"]').textContent).toBe('Please list the corrections you made.')
    expect(container.querySelector('fieldset').disabled).toBe(false)
    expect(container.querySelector('[data-testid="study-finished-page"]')).toBeNull()
  })

  it('a page already submitted elsewhere moves on to what the server says comes next', async () => {
    await endedTask(routes([
      ['/study/completion', { body: HELD }],
      ['POST /study/tasks/1/answers', { status: 409, body: { detail: { message: 'Already submitted.', ...PAGE2 } } }],
    ]))
    await fillPage1()
    expect(text()).toContain(RATINGS.confidence)
  })

  it('a survey link to a finished, unanswered task asks both pages, then shows the code', async () => {
    vi.stubGlobal('fetch', routes([LOGIN_OK,
      ['POST /study/tasks/2/enter', { body: { status: 'answers_required', task: 1, challenge_id: 'c1',
        stage: 'answers', questions: QUESTIONS } }],
      ['POST /study/tasks/1/answers', { body: PAGE2 }],
      ['POST /study/tasks/1/ratings', { body: DONE }]]))
    renderAt('/study?code=ABCD-EFGH-JKMN&task=2', <StudyLogin />)
    await flush()
    expect(text()).toContain('Task 1 is finished')
    await fillPage1()
    expect(text()).toContain(RATINGS.confidence)
    await fillPage2()
    expect(container.querySelector('[data-testid="completion-code"]').textContent).toBe('K7QX2MZD')
  })
})

// ── A refused token ─────────────────────────────────────────────────────────

describe('handleUnauthorized', () => {
  it('sends a participant to the ended page, not to the login', async () => {
    vi.resetModules()
    const { handleUnauthorized } = await import('../src/lib/api.js')
    asParticipant()
    const go = vi.fn()
    handleUnauthorized(go)
    expect(go).toHaveBeenCalledWith('/study?ended=1')
    expect(localStorage.getItem('token')).toBeNull()
  })

  it('still sends everyone else to the login, and so does a build without the flag', async () => {
    for (const [flag, participant] of [['true', false], ['false', true]]) {
      vi.resetModules()
      vi.stubEnv('VITE_STUDY_MODE_ENABLED', flag)
      const { handleUnauthorized } = await import('../src/lib/api.js')
      localStorage.setItem('token', 't')
      if (participant) localStorage.setItem('study_participant', 'true')
      const go = vi.fn()
      handleUnauthorized(go)
      expect(go.mock.calls[0][0]).toMatch(/^\/login/)
      localStorage.clear()
    }
  })
})

// ── /study-admin ────────────────────────────────────────────────────────────

const ROWS = [
  { participant_id: 'aaaaaaaa-1111', response_id: 'R_abc123def456', created_at: '2026-10-16T10:00:00',
    first_login_at: '2026-10-16T10:01:00', status: 'in_progress', current_task: 2, task_seconds_left: 125,
    tasks: [{ task: 1, status: 'completed', end_reason: 'manual' }, { task: 2, status: 'in_progress' },
      { task: 3, status: 'not_started' }] },
  { participant_id: 'bbbbbbbb-2222', response_id: null, created_at: '2026-10-16T10:00:00', first_login_at: null,
    status: 'not_used', current_task: null, task_seconds_left: null,
    tasks: [1, 2, 3].map(task => ({ task, status: 'not_started' })) },
]

function asAdmin() {
  localStorage.setItem('token', 't')
  localStorage.setItem('user', JSON.stringify({ id: 'a1', name: 'Admin', email: 'admin@husky.local', is_platform_admin: true }))
}

describe('/study-admin', () => {
  it('is for platform admins only', async () => {
    localStorage.setItem('token', 't')
    localStorage.setItem('user', JSON.stringify({ id: 'u1', name: 'Stu', email: 's@e.com' }))
    const f = routes([])
    vi.stubGlobal('fetch', f)
    renderAt('/study-admin', <StudyAdmin />)
    await flush()
    expect(text()).toContain('Platform admins only.')
    expect(f.calls.some(c => c.url.includes('/admin/study'))).toBe(false)
  })

  it('lists statuses with conditions hidden until asked for', async () => {
    asAdmin()
    const f = routes([['/admin/study/status', (url) => ({ body: { participants: url.includes('include_conditions=true')
      ? ROWS.map((r, i) => ({ ...r, condition: i ? 'no_feedback' : 'feedback', set_order: 3, error_order: 2 }))
      : ROWS } })]])
    vi.stubGlobal('fetch', f)
    renderAt('/study-admin', <StudyAdmin />)
    await flush()
    expect(f.calls[0].url).not.toContain('include_conditions')
    expect(text()).toContain('In progress: task 2, 2:05 left')
    expect(text()).toContain('Not used')
    expect(text()).toContain('Done (manual)')
    const table = () => container.querySelector('table').textContent
    expect(table()).not.toContain('Condition')
    expect(table()).not.toMatch(/HuskyAI|standard|set order/)
    const toggle = container.querySelector('input[type="checkbox"]')
    await click(toggle)
    expect(f.calls.at(-1).url).toContain('include_conditions=true')
    expect(table()).toContain('Condition')
    expect(table()).toContain('HuskyAI')
    expect(table()).toContain('standard')
    expect(table()).toContain('set order 3, error order 2')
  })

  it('revokes after a confirm, and exports the CSV', async () => {
    asAdmin()
    vi.stubGlobal('confirm', vi.fn(() => true))
    const f = routes([
      ['/admin/study/status', { body: { participants: ROWS } }],
      ['POST /admin/study/participants/aaaaaaaa-1111/revoke', { body: { revoked: true } }],
      ['/admin/study/export.csv', { raw: 'participant_id\n' }],
    ])
    vi.stubGlobal('fetch', f)
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn()
    renderAt('/study-admin', <StudyAdmin />)
    await flush()
    await click([...container.querySelectorAll('button')].filter(b => b.textContent === 'Revoke')[0])
    expect(f.calls.some(c => c.method === 'POST' && c.url.includes('/aaaaaaaa-1111/revoke'))).toBe(true)
    await click(button('Export CSV'))
    expect(f.calls.some(c => c.url.includes('/admin/study/export.csv'))).toBe(true)
  })
})

describe('/study-admin: create participants', () => {
  const setValue = (el, v) => {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    act(() => {
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v)
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    })
  }
  const MINTED = { created: 2, by_condition: { feedback: 1, no_feedback: 1 }, participant_ids: ['p1', 'p2'], codes: [
    { participant_id: 'p1', code: 'AAAA-BBBB-CCCC', condition: 'feedback', order: null, set_order: 1,
      error_order: 1, cell: 0, link_base: 'http://localhost:5173/study?code=AAAA-BBBB-CCCC' },
    { participant_id: 'p2', code: 'DDDD-EEEE-FFFF', condition: 'no_feedback', order: null, set_order: 1,
      error_order: 1, cell: 1, link_base: 'http://localhost:5173/study?code=DDDD-EEEE-FFFF' }] }

  it('takes any count: the design assigns conditions round-robin, with no picker', async () => {
    asAdmin()
    vi.stubGlobal('fetch', routes([['/admin/study/status', { body: { participants: [] } }]]))
    renderAt('/study-admin', <StudyAdmin />)
    await flush()
    expect(container.querySelector('[data-testid="mint-condition"]')).toBeNull()
    setValue(container.querySelector('[data-testid="mint-count"]'), '3')
    await flush()
    expect(button('Create codes').disabled).toBe(false)
    expect(text()).toContain('Conditions and orders are assigned round-robin.')
  })

  it('creates codes and shows them once, with the six task links', async () => {
    asAdmin()
    const f = routes([['POST /admin/study/participants', { status: 201, body: MINTED }],
      ['/admin/study/status', { body: { participants: [] } }]])
    vi.stubGlobal('fetch', f)
    renderAt('/study-admin', <StudyAdmin />)
    await flush()
    await click(button('Create codes'))
    const post = f.calls.find(c => c.method === 'POST')
    expect(JSON.parse(post.body)).toEqual({ n: 2 })
    const minted = container.querySelector('[data-testid="minted"]')
    expect(minted.textContent).toContain('AAAA-BBBB-CCCC')
    expect(minted.textContent).toContain('shown only once')
    const hrefs = [...minted.querySelectorAll('a')].map(a => a.getAttribute('href'))
    expect(hrefs.slice(0, 6)).toEqual([1, 2, 3, 4, 5, 6].map(t => `http://localhost:5173/study?code=AAAA-BBBB-CCCC&task=${t}`))
    // Conditions stay hidden until asked for, here too.
    expect(minted.textContent).not.toMatch(/HuskyAI|standard/)
    expect(f.calls.filter(c => c.url.includes('/admin/study/status')).length).toBeGreaterThan(1)
    // Nothing is kept anywhere: a reload has nothing to show.
    expect(JSON.stringify(localStorage)).not.toContain('AAAA-BBBB-CCCC')
  })
})

describe('Study participants link in the sidebar', () => {
  const link = () => [...container.querySelectorAll('button, a')].find(el => el.textContent.trim() === 'Study participants')
  const me = (admin) => routes([['/auth/me', { body: { user_id: 'a1', name: 'A', email: 'a@e.com', is_platform_admin: admin } }],
    ['/classrooms/me', { body: [] }]])

  it('is shown to a platform admin in a study build and opens /study-admin', async () => {
    asAdmin()
    vi.stubGlobal('fetch', me(true))
    renderAt('/admin', <Sidebar onLogout={() => {}} />)
    await flush()
    expect(link()).toBeTruthy()
    await click(link())
    expect(where()).toBe('/study-admin')
  })

  it('is hidden from non-admins and in a build without the flag', async () => {
    localStorage.setItem('token', 't')
    localStorage.setItem('user', JSON.stringify({ id: 'u1', name: 'Stu', email: 's@e.com' }))
    vi.stubGlobal('fetch', me(false))
    renderAt('/dashboard', <Sidebar onLogout={() => {}} />)
    await flush()
    expect(link()).toBeUndefined()

    act(() => root.unmount()); root = createRoot(container)
    vi.stubEnv('VITE_STUDY_MODE_ENABLED', 'false')
    asAdmin()
    vi.stubGlobal('fetch', me(true))
    renderAt('/admin', <Sidebar onLogout={() => {}} />)
    await flush()
    expect([...container.querySelectorAll('button, a')].some(el => el.textContent.trim() === 'Admin')).toBe(true)
    expect(link()).toBeUndefined()
  })
})

// ── Regression ──────────────────────────────────────────────────────────────

describe('without the flag, or for normal users', () => {
  it('a build without the flag has no /study-admin route', async () => {
    vi.stubEnv('VITE_STUDY_MODE_ENABLED', 'false')
    asAdmin()
    vi.stubGlobal('fetch', routes([]))
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
    window.history.pushState({}, '', '/study-admin')
    act(() => { root.render(<App />) })
    await flush()
    expect(window.location.pathname).toBe('/')
  })

  it('a normal student keeps End Session, the back link and the seed question', async () => {
    localStorage.setItem('token', 't')
    localStorage.setItem('user', JSON.stringify({ id: 'u1', name: 'Stu Dent', email: 'stu@e.com' }))
    localStorage.setItem('research_ack', 'true')
    vi.stubGlobal('fetch', routes([]))
    renderAt('/workspace?challenge=c1&session=1&task=1', <Workspace />, '/workspace')
    await flush()
    const ws = FakeSocket.instances.at(-1)
    act(() => ws.open())
    act(() => ws.deliver({ type: 'session_init', conversation_id: 'conv1', turn_count: 0 }))
    act(() => ws.deliver({ type: 'challenge_context', data: { title: 'T', goal: 'g', brief: 'b', seed_question: '' } }))
    await flush()
    expect(button('End Session')).toBeTruthy()
    expect(button('Finish task')).toBeUndefined()
    // task=1 in the URL hides the sidebar for participants only.
    expect(text()).toContain('Sign out')
    expect(button('Challenge')).toBeTruthy()
    expect(button('Use this →')).toBeTruthy()
    expect(text()).toContain('Session 1')
    expect(text()).toContain('Challenge: T')   // normal users keep the banner title
    expect(container.querySelector('[data-testid="task-stepper"]')).toBeNull()
    expect(container.querySelector('[data-testid="time-left-bar"]')).toBeNull()
    // ...and the original composer.
    expect(container.querySelector('textarea').getAttribute('placeholder')).toContain('Shift+Enter')
    expect(container.querySelector('button[title^="Attach"]')).toBeTruthy()
  })
})

// ── The feedback panel can be hidden (participants with feedback) ────────────

async function feedbackWorkspace({ narrow = false, visible = true } = {}) {
  vi.stubGlobal('matchMedia', (q) => ({
    matches: narrow && q.includes('max-width'), media: q,
    addEventListener() {}, removeEventListener() {},
  }))
  window.matchMedia = globalThis.matchMedia
  vi.stubGlobal('fetch', routes([]))
  renderAt('/workspace?challenge=c1&session=1&task=1&embed=1', <Workspace />, '/workspace')
  await flush()
  const ws = FakeSocket.instances.at(-1)
  const sent = []
  ws.send = (raw) => sent.push(JSON.parse(raw))
  act(() => ws.open())
  act(() => ws.deliver({ type: 'session_init', conversation_id: 'conv1', turn_count: 0,
    scored_turns: 0, remaining_seconds: 600, time_limit_minutes: 10, feedback_visible: visible }))
  await flush()
  const panelPackets = () => sent.filter(m => m.type === 'study_panel')
  return { ws, panelPackets }
}

describe('Feedback panel for a participant who gets feedback', () => {
  beforeEach(asParticipant)
  afterEach(() => { delete window.matchMedia })

  const q = (id) => container.querySelector(`[data-testid="${id}"]`)

  it('starts open on a wide screen; hiding and showing it is sent to the server', async () => {
    const { panelPackets } = await feedbackWorkspace()
    expect(q('feedback-panel')).toBeTruthy()
    expect(q('feedback-panel').className).not.toContain('absolute')
    expect(panelPackets()).toEqual([])
    await click(q('feedback-panel-hide'))
    expect(q('feedback-panel')).toBeNull()
    expect(q('feedback-panel-show').getAttribute('aria-expanded')).toBe('false')
    await click(q('feedback-panel-show'))
    expect(q('feedback-panel')).toBeTruthy()
    expect(panelPackets()).toEqual([
      { type: 'study_panel', open: false, reason: 'user' },
      { type: 'study_panel', open: true, reason: 'user' },
    ])
  })

  it('starts hidden on a narrow screen, logs that once, and opens over the chat', async () => {
    const { panelPackets } = await feedbackWorkspace({ narrow: true })
    expect(q('feedback-panel')).toBeNull()
    expect(q('feedback-panel-show')).toBeTruthy()
    expect(panelPackets()).toEqual([{ type: 'study_panel', open: false, reason: 'auto_narrow' }])
    await click(q('feedback-panel-show'))
    expect(q('feedback-panel').className).toContain('absolute')
  })

  it('on a narrow screen the panel can be resized within limits, and each resize is sent', async () => {
    const { ws } = await feedbackWorkspace({ narrow: true })
    const sent = []
    ws.send = (raw) => sent.push(JSON.parse(raw))
    await click(q('feedback-panel-show'))
    const panel = q('feedback-panel')
    // jsdom has no layout: give the chat area a 400px box ending at x=400.
    panel.parentElement.getBoundingClientRect = () => ({ left: 0, right: 400, width: 400 })
    const handle = q('feedback-panel-resize')
    expect(handle.getAttribute('role')).toBe('separator')

    const drag = (x) => {
      act(() => { handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100 })) })
      act(() => { handle.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x })) })
      act(() => { handle.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: x })) })
    }
    drag(100)                       // 400 - 100 = 300px
    expect(panel.style.width).toBe('min(300px, 100%)')
    drag(390)                       // would be 10px: held at the minimum
    expect(panel.style.width).toBe('min(240px, 100%)')
    drag(-50)                       // past the left edge: held at the full width
    expect(panel.style.width).toBe('min(400px, 100%)')
    act(() => { handle.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' })) })
    expect(panel.style.width).toBe('min(376px, 100%)')

    expect(sent.filter(m => m.type === 'study_panel_resize')).toEqual([
      { type: 'study_panel_resize', width_px: 300, container_px: 400 },
      { type: 'study_panel_resize', width_px: 240, container_px: 400 },
      { type: 'study_panel_resize', width_px: 400, container_px: 400 },
      { type: 'study_panel_resize', width_px: 376, container_px: 400 },
    ])
    // The width survives hiding and reopening.
    await click(q('feedback-panel-hide'))
    await click(q('feedback-panel-show'))
    expect(q('feedback-panel').style.width).toBe('min(376px, 100%)')
  })

  it('a wide screen has no resize handle', async () => {
    await feedbackWorkspace()
    expect(q('feedback-panel')).toBeTruthy()
    expect(q('feedback-panel-resize')).toBeNull()
  })

  it('a participant without feedback gets no panel and no toggle', async () => {
    const { panelPackets } = await feedbackWorkspace({ visible: false, narrow: true })
    expect(q('feedback-panel')).toBeNull()
    expect(q('feedback-panel-show')).toBeNull()
    expect(panelPackets()).toEqual([])
  })
})
