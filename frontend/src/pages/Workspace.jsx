import { useState, useEffect, useRef, useCallback } from 'react'
import { useNavigate, useSearchParams, Navigate, useLocation } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import Sidebar from '../components/Sidebar'
import SessionAnalysisCard from '../components/SessionAnalysisCard'
import InfoIcon from '../components/InfoIcon'
import ScoreNotice, { lateScoreAction } from '../components/ScoreNotice'
import { API_URL, authHeaders, formatApiErrorDetail, clearSession, readApiError } from '../lib/api'
import { DIM_META, PEI_INFO } from '../lib/metricInfo'
import {
  STUDY_TASK_COUNT, StudyTaskEnded, StudyTaskFinishedPage, StudyTaskUnavailable, isParticipant,
  FinishTaskConfirm, maskFeedbackFrame, NEUTRAL_PANEL_TEXT, studyTakesOver, useCompletion,
} from '../lib/study'
import { SAMPLE_EVAL, cannedAssistantReply, DEMO_CHALLENGE_CONTEXTS } from '../demo/demoData'

// Narrow enough that a 380px feedback panel would squeeze the chat (a phone,
// or a narrow survey frame).
const NARROW_QUERY = '(max-width: 900px)'
function narrowNow() {
  try { return Boolean(window.matchMedia?.(NARROW_QUERY).matches) } catch { return false }
}
function useNarrowScreen() {
  const [narrow, setNarrow] = useState(narrowNow)
  useEffect(() => {
    let mq
    try { mq = window.matchMedia?.(NARROW_QUERY) } catch { mq = null }
    if (!mq) return undefined
    const onChange = () => setNarrow(mq.matches)
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])
  return narrow
}

// Narrow screens only: the feedback overlay can be dragged wider or narrower,
// within limits, so a participant can keep part of the chat in view. It never
// gets narrower than the scores stay readable, nor wider than the screen.
export const PANEL_MIN_PX = 240
const STUDY_COLUMN_PX = 820
const STUDY_COLUMN_PAD = `max(16px, calc((100% - ${STUDY_COLUMN_PX}px) / 2))`
const PANEL_KEY_STEP_PX = 24
export function clampPanelWidth(px, containerPx) {
  const max = Math.max(PANEL_MIN_PX, containerPx || 0)
  return Math.round(Math.min(max, Math.max(PANEL_MIN_PX, px)))
}

const WS_BASE = import.meta.env.VITE_WS_URL || 'ws://localhost:8000/ws'

/* ─── Score helpers ─── */
function scoreColor(pei) {
  if (pei <= 40) return '#C8102E'
  if (pei <= 65) return '#F97316'
  if (pei <= 80) return '#0D9488'
  return '#16A34A'
}
function scoreBg(pei) {
  if (pei <= 40) return '#FDE8EC'
  if (pei <= 65) return '#FEF3E8'
  if (pei <= 80) return '#E6F7F6'
  return '#DCFCE7'
}
function scoreLabel(pei) {
  if (pei <= 40) return 'Novice'
  if (pei <= 65) return 'Developing'
  if (pei <= 80) return 'Practitioner'
  return 'Expert'
}

/* ─── PEI Ring ─── */
function PeiRing({ pei = 0 }) {
  const r = 50, circ = Math.PI * 2 * r
  const offset = circ - (pei / 100) * circ
  const col = scoreColor(pei)
  return (
    <div className="relative w-[120px] h-[120px] mx-auto mb-3">
      <svg viewBox="0 0 120 120" className="w-[120px] h-[120px] -rotate-90">
        <circle cx="60" cy="60" r={r} fill="none" stroke="#E7E0D8" strokeWidth="9" />
        <circle cx="60" cy="60" r={r} fill="none" stroke={col} strokeWidth="9"
          strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={offset}
          className="ring-arc" />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-serif text-[28px] text-[#16120E] leading-none">{Math.round(pei)}</span>
        <span className="text-[10px] font-bold text-[#9A948E] uppercase tracking-[0.5px] mt-0.5">Husky Score</span>
      </div>
    </div>
  )
}

/* ─── Dimension bar ─── */
function DimBar({ code, value = 0, max = 100 }) {
  const meta = DIM_META[code] || { label: code, color: '#9A948E' }
  const pct = Math.min(100, (value / max) * 100)
  return (
    <div className="mb-[14px]">
      {/* The info icon sits in its own column just before the score, so the
          five icons line up whatever the label length. */}
      <div className="flex items-center gap-[8px] mb-[4px]">
        <div className="flex items-center gap-[6px] flex-1 min-w-0">
          <span className="text-[11px] font-bold font-mono px-1.5 py-0.5 rounded flex-shrink-0" style={{ color: meta.color, background: `${meta.color}15`, border: `1px solid ${meta.color}30` }}>{code}</span>
          <span className="text-[12px] text-[#4A4440] font-medium truncate">{meta.label}</span>
        </div>
        <InfoIcon text={meta.description} className="flex-shrink-0" />
        <div className="text-[12px] font-bold text-[#4A4440] w-7 text-right flex-shrink-0 tabular-nums">{Math.round(value)}</div>
      </div>
      <div className="flex items-center gap-[10px]">
        <div className="flex-1 h-[6px] bg-[#F7F3EE] rounded-full border border-[#E7E0D8] overflow-hidden">
          <div className="h-full rounded-full prog-fill" style={{ width: `${pct}%`, background: meta.color }} />
        </div>
      </div>
    </div>
  )
}

/* ─── Study task stepper ─── */
// Where a participant is in their six tasks. Tasks open strictly in order, so
// every task before the current one is finished.
export function TaskStepper({ current, total }) {
  return (
    <div className="flex items-center gap-2" data-testid="task-stepper">
      <div className="flex items-center gap-[4px]" aria-hidden>
        {Array.from({ length: total }, (_, i) => {
          const n = i + 1
          const state = n < current ? 'done' : n === current ? 'current' : 'todo'
          return (
            <span key={n} data-state={state} className="block h-[6px] rounded-full transition-all"
              style={{
                width: state === 'current' ? '18px' : '8px',
                background: state === 'todo' ? '#E7E0D8' : '#C8102E',
                opacity: state === 'done' ? 0.45 : 1,
              }} />
          )
        })}
      </div>
      <span className="text-[11px] font-semibold text-[#9A948E] whitespace-nowrap">Task {current} of {total}</span>
    </div>
  )
}

/* Format a millisecond remainder as M:SS for the session countdown. */
function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/* ─── Eval Panel ─── */
// headerAction: an optional control shown at the right of the panel header
// (the participant's Hide feedback button).
function EvalSidebar({ evalData, isEvaluating, turnCount, feedSuppressed, scoreNotice, neutral = false,
  headerAction = null }) {
  // A session can be configured to score every turn without showing the score.
  // That is an experimental condition, not a failure, so it gets its own
  // deliberate panel — an empty or errored-looking sidebar would read as the
  // evaluator being broken and change how students behave for the wrong reason.
  if (feedSuppressed && neutral) {
    // Study participants: nothing here may suggest the work is being scored.
    return (
      <div className="h-full bg-[#FDFCFB] border-l border-[#E7E0D8] flex flex-col" style={{ borderLeftWidth: '1.5px' }}>
        <div className="p-5">
          <div className="bg-[#F7F3EE] border border-[#E7E0D8] rounded-[14px] p-5" style={{ borderWidth: '1.5px' }}>
            <p className="text-[13px] text-[#4A4440] leading-relaxed">{NEUTRAL_PANEL_TEXT}</p>
          </div>
        </div>
      </div>
    )
  }
  if (feedSuppressed) {
    return (
      <div className="h-full bg-[#FDFCFB] border-l border-[#E7E0D8] flex flex-col" style={{ borderLeftWidth: '1.5px' }}>
        <div className="px-5 py-4 border-b border-[#E7E0D8] flex items-center justify-between gap-3 flex-shrink-0" style={{ borderBottomWidth: '1.5px' }}>
          <div>
            <div className="text-[11px] font-bold text-[#9A948E] uppercase tracking-[0.7px]">Evaluator</div>
            {turnCount > 0 && <div className="text-[12px] text-[#9A948E] mt-0.5">Turn {turnCount}</div>}
          </div>
          {headerAction}
        </div>
        <div className="p-5 flex flex-col gap-3">
          <div className="bg-[#F7F3EE] border border-[#E7E0D8] rounded-[14px] p-5" style={{ borderWidth: '1.5px' }}>
            <div className="text-[13px] font-bold text-[#16120E] mb-2">No feedback this session</div>
            <p className="text-[13px] text-[#4A4440] leading-relaxed">
              This session runs without the score panel. Your work is still being
              recorded and evaluated — you just won't see the numbers while you work.
            </p>
            <p className="text-[12px] text-[#6B6560] leading-relaxed mt-3">
              Rely on your own judgement about what makes a good prompt.
            </p>
          </div>
        </div>
      </div>
    )
  }

  const pei = evalData?.scores?.PEI ?? 0
  const scores = evalData?.scores || {}
  const suggestions = evalData?.suggestions || []
  const classification = evalData?.classification || '-'
  const leadStatus = evalData?.leading_status || '-'

  return (
    <div className="h-full bg-[#FDFCFB] border-l border-[#E7E0D8] flex flex-col overflow-y-auto" style={{ borderLeftWidth: '1.5px' }}>
      {/* Header */}
      <div className="px-5 py-4 border-b border-[#E7E0D8] flex items-center justify-between gap-3 flex-shrink-0" style={{ borderBottomWidth: '1.5px' }}>
        <div>
          <div className="text-[11px] font-bold text-[#9A948E] uppercase tracking-[0.7px]">Prompt Evaluator</div>
          {turnCount > 0 && <div className="text-[12px] text-[#9A948E] mt-0.5">Turn {turnCount}</div>}
        </div>
        {(isEvaluating || headerAction) && (
          <div className="flex items-center gap-3">
            {isEvaluating && (
              <div className="flex items-center gap-1.5 text-[11px] text-[#9A948E]">
                <div className="w-1.5 h-1.5 rounded-full bg-[#C8102E] live-dot" />
                Scoring…
              </div>
            )}
            {headerAction}
          </div>
        )}
      </div>

      <div className="p-5 flex flex-col gap-4 flex-1">
        <ScoreNotice message={scoreNotice} />
        {/* PEI ring */}
        <div className="bg-[#FDFCFB] border border-[#E7E0D8] rounded-[14px] p-5 text-center" style={{ borderWidth: '1.5px' }}>
          <PeiRing pei={pei} />
          {/* The level pill is centred on its own under the ring; the info icon
              hangs off its right edge, out of the flow, so it can't pull the
              pill off centre. */}
          <div className="flex justify-center mb-1.5">
            <div className="relative inline-flex items-center">
              <span className="text-[11px] font-bold px-[10px] py-[3px] rounded-[20px]"
                style={{ background: scoreBg(pei), color: scoreColor(pei) }}>
                {scoreLabel(pei)}
              </span>
              <span className="absolute left-full top-0 bottom-0 ml-2 flex items-center">
                <InfoIcon text={PEI_INFO.description} />
              </span>
            </div>
          </div>
          {/* Not for participants: the pill already names the level (on a
              different scale from this one), and "ai-led" is unexplained jargon. */}
          {classification !== '-' && !isParticipant() && (
            <div className="text-[12px] text-[#9A948E]">{classification} · {leadStatus}</div>
          )}
        </div>

        {/* Dimension breakdown */}
        <div className="bg-[#FDFCFB] border border-[#E7E0D8] rounded-[14px] p-5" style={{ borderWidth: '1.5px' }}>
          <div className="text-[11px] font-bold text-[#9A948E] uppercase tracking-[0.7px] mb-[14px]">Dimension Scores</div>
          {Object.keys(DIM_META).map(k => (
            <DimBar key={k} code={k} value={scores[k] ?? 0} max={100} />
          ))}
        </div>

        {/* Suggestions. Never for study participants: prompting advice would
            confound the study's prompt-quality measures. */}
        {suggestions.length > 0 && !isParticipant() && (
          <div className="bg-[#FDFCFB] border border-[#E7E0D8] rounded-[14px] p-5" style={{ borderWidth: '1.5px' }}>
            <div className="text-[11px] font-bold text-[#9A948E] uppercase tracking-[0.7px] mb-3">Coach Suggestions</div>
            {suggestions.map((s, i) => (
              <div key={i} className="flex items-start gap-[8px] bg-[#FEF9EC] border border-[#FDE68A] rounded-[10px] p-3 mb-2 last:mb-0">
                <svg className="w-[14px] h-[14px] flex-shrink-0 mt-[1px]" viewBox="0 0 24 24" fill="none" stroke="#D97706" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>
                </svg>
                <p className="text-[12px] text-[#92400E] leading-[1.6]">{s}</p>
              </div>
            ))}
          </div>
        )}

        {/* Empty state */}
        {!evalData && !isEvaluating && (
          <div className="flex-1 flex flex-col items-center justify-center text-center py-10">
            <div className="w-10 h-10 rounded-full bg-[#F7F3EE] flex items-center justify-center mb-3">
              <svg className="w-5 h-5 text-[#9A948E]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>
              </svg>
            </div>
            <div className="text-[13px] font-medium text-[#4A4440] mb-1">No evaluation yet</div>
            <div className="text-[12px] text-[#9A948E]">Send a message to get scored</div>
          </div>
        )}
      </div>
    </div>
  )
}

/* ─── Message bubble ─── */
/* ─── "Show me a stronger prompt" — inline under the latest user message ─── */
function StrongerPromptCard({ prompt, scores, suggestions, resetKey }) {
  const [stronger, setStronger] = useState(null)   // { stronger_prompt, why }
  const [open, setOpen]         = useState(false)
  const [busy, setBusy]         = useState(false)
  const [err, setErr]           = useState(null)

  // Reset when the scored turn changes so we never show a stale rewrite.
  useEffect(() => { setStronger(null); setOpen(false); setErr(null) }, [resetKey])

  async function handleClick() {
    if (stronger) { setOpen(o => !o); return }   // already fetched → just toggle
    setBusy(true); setErr(null)
    try {
      const resp = await fetch(`${API_URL}/prompt/stronger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          prompt: prompt || '',
          scores: scores || {},
          suggestions: suggestions || [],
        }),
      })
      if (!resp.ok) {
        const d = await resp.json().catch(() => ({}))
        throw new Error(formatApiErrorDetail(d.detail))
      }
      setStronger(await resp.json())
      setOpen(true)
    } catch (e) {
      setErr(e.message || 'Could not generate a stronger prompt.')
    } finally {
      setBusy(false)
    }
  }

  // Right-aligned to sit under the user's bubble; pr-10 clears the "Y" avatar.
  return (
    <div className="flex justify-end pr-10">
      <div className="max-w-[75%] flex flex-col items-end">
        <button
          onClick={handleClick}
          disabled={busy}
          className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#C8102E] bg-[#FDE8EC] border border-[#F5C6CF] rounded-[10px] px-3 py-1.5 hover:bg-[#FBD9E0] transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          style={{ borderWidth: '1.5px' }}
        >
          <svg className="w-[13px] h-[13px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2l2.4 7.2H22l-6 4.4 2.3 7.2-6.3-4.6-6.3 4.6 2.3-7.2-6-4.4h7.6z"/>
          </svg>
          {busy
            ? 'Thinking…'
            : stronger
              ? (open ? 'Hide stronger prompt' : 'Show stronger prompt')
              : 'Show me a stronger prompt'}
        </button>

        {err && <p className="text-[12px] text-[#C8102E] mt-1.5">{err}</p>}

        {open && stronger && (
          <div className="mt-2 w-full bg-[#FDFCFB] border border-[#E7E0D8] rounded-[14px] p-4 text-left" style={{ borderWidth: '1.5px' }}>
            <div className="text-[11px] font-bold text-[#9A948E] uppercase tracking-[0.7px] mb-2">Stronger prompt</div>
            <div className="bg-[#F7F3EE] border border-[#E7E0D8] rounded-[10px] p-3" style={{ borderWidth: '1.5px' }}>
              <p className="text-[13px] text-[#16120E] leading-[1.65] whitespace-pre-wrap">{stronger.stronger_prompt}</p>
            </div>
            {stronger.why && (
              <p className="text-[12px] text-[#6B6560] leading-[1.6] mt-2.5"><span className="font-semibold">Why: </span>{stronger.why}</p>
            )}
            <p className="text-[11px] text-[#9A948E] mt-2.5">Suggestion only — try it out in your next message.</p>
          </div>
        )}
      </div>
    </div>
  )
}

function RelatedPassages({ citations }) {
  const [open, setOpen] = useState(false)
  if (!Array.isArray(citations) || !citations.length) return null
  return (
    <div className="mt-2 pt-2 border-t border-[#E7E0D8]">
      <button
        onClick={() => setOpen(o => !o)}
        className="text-[11px] font-semibold text-[#9A948E] hover:text-[#6B6560] flex items-center gap-1"
      >
        <svg className="w-3 h-3 stroke-current fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>
        </svg>
        {open ? 'Hide' : 'Show'} related passages ({citations.length})
      </button>
      {/* Topically related excerpts from your uploaded file(s), not a verified
          citation -- the assistant may not have used every passage shown. */}
      {open && (
        <div className="mt-2 flex flex-col gap-1.5">
          {citations.map((c) => (
            <div key={c.id} className="bg-[#F7F3EE] border border-[#E7E0D8] rounded-[8px] p-2.5" style={{ borderWidth: '1px' }}>
              <div className="text-[11px] font-semibold text-[#4A4440] mb-1">{c.filename}</div>
              <p className="text-[12px] text-[#6B6560] leading-[1.55] whitespace-pre-wrap">{c.snippet}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Message({ role, content, attachments, citations }) {
  const isUser = role === 'user'
  return (
    <div className={`flex gap-3 message-enter ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && (
        <div className="w-7 h-7 rounded-full bg-[#C8102E] flex items-center justify-center flex-shrink-0 mt-0.5">
          <svg className="w-3.5 h-3.5 stroke-white fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/>
            <path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z"/>
          </svg>
        </div>
      )}
      <div className={`max-w-[75%] px-4 py-3 rounded-[14px] text-[14px] leading-[1.65] border ${
        isUser
          ? 'bg-[#EDEAE4] border-[#E7E0D8] text-[#16120E] rounded-br-[4px]'
          : 'bg-[#FDFCFB] border-[#E7E0D8] text-[#16120E] rounded-bl-[4px]'
      }`} style={{ borderWidth: '1.5px' }}>
        {Array.isArray(attachments) && attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {attachments.map((a, i) => (
              <span
                key={i}
                title={a.failed ? `Not sent: ${a.reason || 'rejected'}` : a.name}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-[8px] border text-[11px] ${
                  a.failed
                    ? 'bg-[#FDE8EC] border-[#F2B8C2] text-[#C8102E] line-through'
                    : 'bg-[#FDFCFB] border-[#D8D0C6] text-[#4A4440]'
                }`}
                style={{ borderWidth: '1px' }}
              >
                <svg className="w-3 h-3 stroke-current fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  {a.failed
                    ? <><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></>
                    : <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>}
                </svg>
                {a.name}
              </span>
            ))}
          </div>
        )}
        {isUser
          ? (content ? <p>{content}</p> : null)
          : <div className="prose-chat"><ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown></div>
        }
        {!isUser && <RelatedPassages citations={citations} />}
      </div>
      {isUser && (
        <div className="w-7 h-7 rounded-full bg-[#E7E0D8] flex items-center justify-center flex-shrink-0 mt-0.5 text-[11px] font-bold text-[#4A4440]">
          Y
        </div>
      )}
    </div>
  )
}

/* ─── Challenge brief banner ─── */
// A Markdown brief's policy list and document table, styled to sit in the banner.
const BRIEF_MARKDOWN = {
  p: ({ children }) => <p style={{ margin: '0 0 8px' }}>{children}</p>,
  ul: ({ children }) => <ul style={{ margin: '0 0 8px', paddingLeft: '18px', listStyle: 'disc' }}>{children}</ul>,
  li: ({ children }) => <li style={{ marginBottom: '2px' }}>{children}</li>,
  table: ({ children }) => (
    <div style={{ overflowX: 'auto', margin: '0 0 8px' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '12.5px', background: '#FFFFFF' }}>{children}</table>
    </div>
  ),
  th: ({ children, style }) => <th style={{ ...style, border: '1px solid #E7E0D8', padding: '5px 8px', background: '#F7F3EE', fontWeight: 600, color: '#16120E' }}>{children}</th>,
  td: ({ children, style }) => <td style={{ ...style, border: '1px solid #E7E0D8', padding: '5px 8px' }}>{children}</td>,
}

function ChallengeBanner({ context, onUseSeed }) {
  const [expanded, setExpanded] = useState(true)
  if (!context) return null
  return (
    <div style={{
      background: '#FDE8EC',
      border: '1.5px solid #F9BFCA',
      borderRadius: '12px',
      padding: '14px 16px',
      margin: '0 0 12px',
      flexShrink: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: expanded ? '10px' : 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#C8102E" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
          </svg>
          {/* Participants already have the title in the top bar: no repeat here. */}
          <span style={{ fontSize: '12px', fontWeight: 700, color: '#C8102E' }}>
            {isParticipant() ? 'Task brief' : `Challenge: ${context.title}`}
          </span>
        </div>
        <button
          onClick={() => setExpanded(e => !e)}
          style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '11px', color: '#9E0B24', fontWeight: 600 }}
        >
          {expanded ? 'Hide' : 'Show brief'}
        </button>
      </div>
      {expanded && (
        <>
          {/* A Markdown brief (Lucy's study tasks only) ends with its own
              "Your task" line, so it carries no separate goal. */}
          {context.brief_format !== 'markdown' && (
            <p style={{ fontSize: '12px', color: '#9E0B24', marginBottom: '8px', lineHeight: 1.6 }}>
              <strong>Goal:</strong> {context.goal}
            </p>
          )}
          {context.brief_format === 'markdown' ? (
            <div data-testid="brief-markdown" className="study-brief" style={{ background: 'rgba(255,255,255,0.6)', borderRadius: '8px', padding: '10px 12px', fontSize: '13px', color: '#4A4440', lineHeight: 1.6, marginBottom: '10px' }}>
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={BRIEF_MARKDOWN}>{context.brief}</ReactMarkdown>
            </div>
          ) : (
            <div style={{ background: 'rgba(255,255,255,0.6)', borderRadius: '8px', padding: '10px', fontSize: '12px', color: '#4A4440', lineHeight: 1.7, marginBottom: '10px', whiteSpace: 'pre-wrap' }}>
              {context.brief}
            </div>
          )}
          {!(isParticipant() && !context.seed_question) && <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px' }}>
            <p style={{ fontSize: '12px', color: '#9E0B24', fontStyle: 'italic', flex: 1, margin: 0, lineHeight: 1.6 }}>
              "{context.seed_question}"
            </p>
            <button
              onClick={() => onUseSeed(context.seed_question)}
              style={{ padding: '6px 12px', background: '#C8102E', color: '#fff', border: 'none', borderRadius: '6px', fontSize: '11px', fontWeight: 600, cursor: 'pointer', flexShrink: 0 }}
            >
              Use this →
            </button>
          </div>}
        </>
      )}
    </div>
  )
}

/* ─── Main Workspace ─── */
export default function Workspace() {
  const navigate = useNavigate()
  const location = useLocation()
  const isDemo = location.pathname.startsWith('/demo')
  const [searchParams] = useSearchParams()
  const challengeId  = searchParams.get('challenge')
  const sessionNum   = searchParams.get('session')
  // Study survey links (/study?code=...&task=N) land here with these.
  const studyTask    = searchParams.get('task')
  const studyEmbed   = searchParams.get('embed') === '1'
  const embeddedInSurvey = studyEmbed && isParticipant()
  // A survey task (per-task link, or framed in the survey): no way back to
  // the task list, which is not part of the survey flow.
  const fromSurvey = Boolean(studyTask) || embeddedInSurvey
  // No sidebar on a survey task either way (framed, or a per-task link opened
  // on its own): its "Study tasks" entry would be the way back to the task
  // list that fromSurvey takes away. Participants only; anyone else keeps it.
  const hideSidebar = isParticipant() && (studyEmbed || Boolean(studyTask))
  // Participants get the compact composer (see the input area) and a centred
  // reading column: the brief, the messages and the composer share one width,
  // at most STUDY_COLUMN_PX, by side padding (so no wrapper is needed). On a
  // narrow screen the padding bottoms out at 16px.
  // Switched off: participants use the original composer at full width again.
  // Set back to isParticipant() to restore the compact one.
  const studyComposer = false
  // Participants still never attach files, whichever composer they get.
  const hideAttach = isParticipant()
  const studyColumnPad = studyComposer
    ? { paddingLeft: STUDY_COLUMN_PAD, paddingRight: STUDY_COLUMN_PAD }
    : undefined
  const demoChallengeSlug = searchParams.get('demoChallenge')

  const token = localStorage.getItem('token')
  const user = isDemo
    ? { name: 'Demo Student', email: 'demo@husky.edu' }
    : JSON.parse(localStorage.getItem('user') || 'null')

  const [messages, setMessages]           = useState([])
  const [streamingContent, setStreaming]  = useState('')
  const [isStreaming, setIsStreaming]     = useState(false)
  const [isTyping, setIsTyping]           = useState(false)
  const [isEvaluating, setIsEvaluating]  = useState(false)
  const [evalData, setEvalData]           = useState(null)
  const [connStatus, setConnStatus]       = useState('disconnected')
  const [turnCount, setTurnCount]         = useState(0)
  // Turns that got a score: what the minimum-turns rule counts, server-side
  // and here. A turn whose scoring failed does not move this.
  const [scoredTurns, setScoredTurns]     = useState(0)
  // Why the latest turn has no score yet (our scoring failed; it is retried).
  const [scoreNotice, setScoreNotice]     = useState(null)
  const turnCountRef = useRef(0)
  useEffect(() => { turnCountRef.current = turnCount }, [turnCount])
  const [input, setInput]                 = useState('')
  const [attachments, setAttachments]     = useState([]) // [{ name, mime, data(base64), size }]
  const [attachNotice, setAttachNotice]   = useState('') // upload error shown in a dialog
  const [chatFiles, setChatFiles]         = useState(0)  // files already sent in this chat
  const [chatBytes, setChatBytes]         = useState(0)  // their combined size (this session)
  const [exporting, setExporting]         = useState(false)
  const [challengeContext, setChallengeContext] = useState(null)
  const [briefExpanded, setBriefExpanded] = useState(true)
  const [conversationId, setConversationId] = useState(null)
  const [sessionEnded, setSessionEnded]   = useState(false)
  // Study arm (Phase 3). feedSuppressed: this session is scored server-side but
  // the score is deliberately not shown. revisionRequired: the feed has been
  // shown for the designated turn and the next submission is the one that counts.
  const [feedSuppressed, setFeedSuppressed] = useState(false)
  // Study mode second layer. A participant starts with feedback hidden (fail
  // closed) and sees it only once session_init says feedback_visible: true;
  // while hidden, score frames are masked and every score surface is hidden.
  // The server already withholds them. Normal users never get the field.
  const [feedbackHidden, setFeedbackHidden] = useState(() => isParticipant())
  const feedbackHiddenRef = useRef(feedbackHidden)
  // Participants only: the feedback panel can be hidden. It starts hidden on
  // a narrow screen (a phone in the survey frame) and opens over the chat
  // there. Every change is logged: the panel is the intervention.
  const narrowScreen = useNarrowScreen()
  const [panelOpen, setPanelOpen] = useState(() => !narrowNow())
  const panelLoggedRef = useRef(false)
  const [taskUnavailable, setTaskUnavailable] = useState(false)
  const [revisionRequired, setRevisionRequired] = useState(null)
  const [revisionDone, setRevisionDone]   = useState(false)
  // Turn whose feedback still needs a graded revision (server-decided, sent in
  // session_init). While set, End Session is disabled rather than left to fail.
  const [revisionOwedTurn, setRevisionOwedTurn] = useState(null)
  const [endingSession, setEndingSession] = useState(false)
  // A participant's Finish task asks first (FinishTaskConfirm); nobody else's does.
  const [confirmingFinish, setConfirmingFinish] = useState(false)
  const cancelFinish = useCallback(() => setConfirmingFinish(false), [])
  const [endError, setEndError]           = useState('')
  const [sessionScore, setSessionScore]   = useState(null)
  const [endReason, setEndReason]         = useState(null) // "manual" | "timer_expired" | null
  // Post-session analysis (generated in the background on the server; polled after /end).
  const [showAnalysis, setShowAnalysis]   = useState(false)
  const [analysis, setAnalysis]           = useState(null)
  const [analysisLoading, setAnalysisLoading] = useState(false)
  // Timed-session state. minTurns / deadlineMs are null when the challenge is untimed.
  const [minTurns, setMinTurns]           = useState(null)
  const [deadlineMs, setDeadlineMs]       = useState(null)
  const [remainingMs, setRemainingMs]     = useState(null)
  const [timeWarning, setTimeWarning]     = useState(false)
  // The task's full length, for the participant's time-left bar.
  const [timeLimitMs, setTimeLimitMs]     = useState(null)
  // A participant's finished task: its owed page of questions, then its code.
  const study = useCompletion(sessionEnded && isParticipant() ? challengeId : null, studyEmbed)

  const wsRef              = useRef(null)
  const reconnectTimer     = useRef(null)
  const lastSentRef = useRef('')   // handed back if the server answers busy
  const sessionEndedRef    = useRef(false)
  const warnedRef          = useRef(false)
  const autoEndRef         = useRef(false)
  const streamBuffer       = useRef('')
  const messagesEndRef     = useRef(null)
  const messagesBoxRef     = useRef(null)
  const textareaRef        = useRef(null)
  const fileInputRef       = useRef(null)

  const userInitials = user?.name ? user.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : 'U'

  /* ─── File attachments (doc/image upload) ─── */
  // All limits kept in sync with the backend.
  const ATTACH_ACCEPT = '.pdf,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp,.gif'
  // A message travels as ONE websocket frame and the server's frame limit is
  // 16 MB. Base64 adds a third, so 11 MB of files is ~14.7 MB on the wire;
  // anything larger was silently dropped as an oversized frame.
  const MAX_ATTACH_BYTES = 10 * 1024 * 1024        // per file
  const MAX_MESSAGE_BYTES = 11 * 1024 * 1024       // combined, per message
  const ATTACH_MB = Math.round(MAX_ATTACH_BYTES / (1024 * 1024))
  const MESSAGE_MB = Math.round(MAX_MESSAGE_BYTES / (1024 * 1024))
  const MAX_FILES_PER_MESSAGE = 5
  const MAX_FILES_PER_CHAT = 15
  const MAX_CHAT_BYTES = 50 * 1024 * 1024          // combined across the whole chat
  const CHAT_MB = Math.round(MAX_CHAT_BYTES / (1024 * 1024))

  // Show a centered dialog instead of a browser alert.
  const showAttachNotice = (msg) => setAttachNotice(msg)

  const pendingBytes = attachments.reduce((s, a) => s + (a.size || 0), 0)
  // True once this message or this chat has no room for more files.
  const attachFull =
    attachments.length >= MAX_FILES_PER_MESSAGE ||
    chatFiles + attachments.length >= MAX_FILES_PER_CHAT

  const addFiles = (fileList) => {
    const files = Array.from(fileList || [])
    if (!files.length) return

    const accepted = []
    const tooBig = []
    let usedCount = chatFiles + attachments.length // files already committed + pending
    let usedBytes = chatBytes + pendingBytes
    let messageBytes = pendingBytes
    let hitMsgCap = false, hitMsgBytes = false, hitChatCount = false, hitChatBytes = false

    for (const file of files) {
      if (file.size > MAX_ATTACH_BYTES) { tooBig.push(file.name); continue }
      if (attachments.length + accepted.length >= MAX_FILES_PER_MESSAGE) { hitMsgCap = true; continue }
      if (messageBytes + file.size > MAX_MESSAGE_BYTES) { hitMsgBytes = true; continue }
      if (usedCount >= MAX_FILES_PER_CHAT) { hitChatCount = true; continue }
      if (usedBytes + file.size > MAX_CHAT_BYTES) { hitChatBytes = true; continue }
      accepted.push(file); usedCount += 1; usedBytes += file.size; messageBytes += file.size
    }

    accepted.forEach((file) => {
      const reader = new FileReader()
      reader.onload = () => {
        const base64 = String(reader.result || '').split(',')[1] || ''
        setAttachments((prev) => [
          ...prev,
          { name: file.name, mime: file.type || 'application/octet-stream', data: base64, size: file.size },
        ])
      }
      reader.readAsDataURL(file)
    })

    // Surface a single, most-relevant reason if anything was turned away.
    if (tooBig.length === 1) {
      showAttachNotice(`"${tooBig[0]}" is too large. Each file must be under ${ATTACH_MB} MB.`)
    } else if (tooBig.length > 1) {
      showAttachNotice(`${tooBig.length} files are too large. Each file must be under ${ATTACH_MB} MB.`)
    } else if (hitMsgCap) {
      showAttachNotice(`You can attach up to ${MAX_FILES_PER_MESSAGE} files per message.`)
    } else if (hitMsgBytes) {
      showAttachNotice(`One message can carry up to ${MESSAGE_MB} MB of files. Send the rest in your next message.`)
    } else if (hitChatCount) {
      showAttachNotice(`This chat has reached its limit of ${MAX_FILES_PER_CHAT} files.`)
    } else if (hitChatBytes) {
      showAttachNotice(`This chat can hold up to ${CHAT_MB} MB of files in total.`)
    }
  }

  const handleFileInput = (e) => {
    addFiles(e.target.files)
    e.target.value = '' // allow re-picking the same file
  }

  const removeAttachment = (idx) => setAttachments((prev) => prev.filter((_, i) => i !== idx))

  const handleLogout = () => {
    if (isDemo) {
      wsRef.current?.close()
      navigate('/', { replace: true })
      return
    }
    // Read before clearSession, which drops the participant marker.
    const participant = isParticipant()
    clearSession()
    wsRef.current?.close()
    // A participant's token stops working when their study session ends.
    navigate(participant ? '/study?ended=1' : '/login', { replace: true })
  }

  const sendPanelState = (open, reason) => {
    const ws = wsRef.current
    if (ws && ws.readyState === 1) {
      try { ws.send(JSON.stringify({ type: 'study_panel', open, reason })) } catch { /* closing */ }
    }
  }
  const togglePanel = () => {
    const open = !panelOpen
    setPanelOpen(open)
    sendPanelState(open, 'user')
  }

  // Resizing the narrow-screen overlay. The width is kept for the rest of the
  // page (hiding and reopening keeps it) and logged once per drag or key press:
  // how much of the screen the feedback took is part of the exposure record.
  const panelRef = useRef(null)
  const [panelWidth, setPanelWidth] = useState(null)
  const panelWidthRef = useRef(null)
  const panelDragRef = useRef(null)
  const panelContainerWidth = () =>
    panelRef.current?.parentElement?.getBoundingClientRect().width || 0
  const applyPanelWidth = (px, containerPx) => {
    const w = clampPanelWidth(px, containerPx)
    panelWidthRef.current = w
    setPanelWidth(w)
  }
  const sendPanelResize = (containerPx) => {
    const ws = wsRef.current
    if (panelWidthRef.current == null || !ws || ws.readyState !== 1) return
    try {
      ws.send(JSON.stringify({ type: 'study_panel_resize', width_px: panelWidthRef.current,
        container_px: Math.round(containerPx) }))
    } catch { /* closing */ }
  }
  const onPanelResizeStart = (e) => {
    const box = panelRef.current?.parentElement?.getBoundingClientRect()
    if (!box) return
    e.preventDefault()
    panelDragRef.current = { right: box.right, width: box.width, start: panelWidthRef.current }
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* not capturable */ }
  }
  const onPanelResizeMove = (e) => {
    const d = panelDragRef.current
    if (d) applyPanelWidth(d.right - e.clientX, d.width)
  }
  const onPanelResizeEnd = () => {
    const d = panelDragRef.current
    if (!d) return
    panelDragRef.current = null
    if (panelWidthRef.current !== d.start) sendPanelResize(d.width)
  }
  const onPanelResizeKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const containerPx = panelContainerWidth()
    const current = panelWidthRef.current ?? panelRef.current?.getBoundingClientRect().width ?? PANEL_MIN_PX
    // The panel grows leftwards, so Left widens it.
    applyPanelWidth(current + (e.key === 'ArrowLeft' ? PANEL_KEY_STEP_PX : -PANEL_KEY_STEP_PX), containerPx)
    sendPanelResize(containerPx)
  }
  // A panel that starts hidden (narrow screen) is logged once, when the
  // session says feedback is shown, so its absence is in the log too.
  useEffect(() => {
    if (!isParticipant() || feedbackHidden || connStatus !== 'connected' || panelLoggedRef.current) return
    panelLoggedRef.current = true
    if (!panelOpen) sendPanelState(false, 'auto_narrow')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedbackHidden, connStatus])

  const handleWsMessage = useCallback((data) => {
    if (feedbackHiddenRef.current) data = maskFeedbackFrame(data)
    switch (data.type) {
      case 'session_init':
        if (typeof data.feedback_visible === 'boolean') {
          feedbackHiddenRef.current = !data.feedback_visible
          setFeedbackHidden(!data.feedback_visible)
        }
        setConversationId(data.conversation_id)
        setMinTurns(typeof data.min_turns === 'number' ? data.min_turns : null)
        if (typeof data.turn_count === 'number') setTurnCount(data.turn_count)
        setScoredTurns(typeof data.scored_turns === 'number' ? data.scored_turns
          : (typeof data.turn_count === 'number' ? data.turn_count : 0))
        {
          const owed = typeof data.revision_owed_after_turn === 'number' ? data.revision_owed_after_turn : null
          setRevisionOwedTurn(owed)
          // A reloaded tab past the feedback turn restores the prompt it lost.
          if (owed != null && (data.turn_count ?? 0) >= owed) {
            setRevisionRequired(owed)
            setRevisionDone(false)
          }
        }
        if (typeof data.remaining_seconds === 'number') {
          // Anchor the countdown to the client clock at connect; the server still
          // enforces the real cutoff, so small skew is harmless.
          warnedRef.current = false
          setTimeWarning(false)
          setDeadlineMs(Date.now() + data.remaining_seconds * 1000)
          setRemainingMs(data.remaining_seconds * 1000)
          setTimeLimitMs(typeof data.time_limit_minutes === 'number' && data.time_limit_minutes > 0
            ? data.time_limit_minutes * 60000 : null)
        } else {
          setDeadlineMs(null)
          setRemainingMs(null)
        }
        break
      case 'session_ended':
        sessionEndedRef.current = true
        setSessionEnded(true)
        break
      case 'challenge_context':
        setChallengeContext(data.data)
        break
      case 'history':
        if (Array.isArray(data.messages)) {
          const hist = data.messages
            .filter(m => m && typeof m.role === 'string' && typeof m.content === 'string')
            .map(m => ({
              role: m.role,
              content: m.content,
              attachments: Array.isArray(m.attachments) && m.attachments.length ? m.attachments : undefined,
            }))
          setMessages(hist)
          // Re-seed the per-chat file count from history (sizes aren't replayed, so
          // the byte cap is enforced authoritatively by the server on a resumed chat).
          setChatFiles(hist.reduce((n, m) => n + (m.attachments ? m.attachments.length : 0), 0))
        }
        if (typeof data.turn_count === 'number') setTurnCount(data.turn_count)
        break
      case 'typing':
        setIsTyping(true); setIsStreaming(false)
        streamBuffer.current = ''; setStreaming('')
        break
      case 'stream':
        setIsTyping(false); setIsStreaming(true)
        streamBuffer.current += data.content
        setStreaming(prev => prev + data.content)
        break
      case 'done':
        setIsStreaming(false); setIsTyping(false)
        setMessages(prev => [...prev, { role: 'assistant', content: data.full_response || streamBuffer.current }])
        streamBuffer.current = ''; setStreaming('')
        break
      case 'eval_start': setIsEvaluating(true); break
      case 'eval':
        setIsEvaluating(false)
        setScoreNotice(null)
        setEvalData(data.data)
        setTurnCount(t => t + 1)
        setScoredTurns(t => t + 1)
        // Tell the Sidebar (and anyone else who cares) the Husky Score may have shifted
        try { window.dispatchEvent(new CustomEvent('husky:eval')) } catch {}
        break
      case 'attachment_warning': {
        // The server dropped some files (too big / too many). Mark those chips on
        // the most recent user message as failed so the student knows the model
        // never saw them.
        const failed = Array.isArray(data.files) ? data.files : []
        if (failed.length) {
          const reasonByName = Object.fromEntries(
            failed.map(f => [f.name, f.reason || 'not sent']),
          )
          setMessages(prev => {
            const next = [...prev]
            for (let i = next.length - 1; i >= 0; i--) {
              if (next[i].role === 'user' && Array.isArray(next[i].attachments)) {
                next[i] = {
                  ...next[i],
                  attachments: next[i].attachments.map(a =>
                    reasonByName[a.name]
                      ? { ...a, failed: true, reason: reasonByName[a.name] }
                      : a,
                  ),
                }
                break
              }
            }
            return next
          })
        }
        break
      }
      case 'eval_error': setIsEvaluating(false); break
      case 'eval_pending':
      case 'eval_late':
      case 'eval_late_suppressed':
      case 'eval_rescore_failed': {
        const a = lateScoreAction(data, turnCountRef.current)
        setIsEvaluating(false)
        if (a.countTurn) setTurnCount(t => t + 1)
        if (a.suppressed) setFeedSuppressed(true)
        if (a.scored) setScoredTurns(t => t + 1)
        if (a.show) {
          setEvalData(a.show)
          try { window.dispatchEvent(new CustomEvent('husky:eval')) } catch {}
        }
        setScoreNotice(a.notice)
        break
      }
      case 'eval_suppressed':
        // The turn WAS scored and stored — only the display is withheld. Shown
        // as a deliberate state rather than silence, so a suppressed feed is
        // never mistaken for the evaluator having failed.
        setIsEvaluating(false)
        setFeedSuppressed(true)
        setTurnCount(t => t + 1)
        setScoredTurns(t => t + 1)
        break
      case 'revision_required':
        setRevisionRequired(data.after_turn ?? true)
        break
      case 'citations': {
        // Arrives shortly after 'done', for the assistant message that was just
        // appended -- attach to the most recent assistant message.
        const cites = Array.isArray(data.citations) ? data.citations : []
        if (!cites.length) break
        setMessages(prev => {
          const idx = prev.findLastIndex((mm) => mm.role === 'assistant')
          if (idx === -1) return prev
          const next = [...prev]
          next[idx] = { ...next[idx], citations: cites }
          return next
        })
        break
      }
      case 'citations_error': break
      case 'busy':
        // Another tab of this conversation has a turn in flight (A4). Nothing
        // was sent to the coach: take the message back out of the chat and
        // put the text back in the box, so it is not lost.
        setIsTyping(false)
        setMessages(prev => {
          const i = prev.findLastIndex(m => m.role === 'user')
          return i === -1 ? prev : prev.slice(0, i).concat(prev.slice(i + 1))
        })
        setInput(cur => cur || lastSentRef.current)
        setAttachNotice('Another tab is still waiting for a reply in this chat, so this message was not sent. Try again in a moment.')
        break
      case 'error':
        setIsStreaming(false); setIsTyping(false); setIsEvaluating(false)
        console.error('Server error:', data.message); break
      default: break
    }
  }, [])

  const connect = useCallback(() => {
    if (isDemo || !token) return
    if (wsRef.current?.readyState === WebSocket.OPEN) return
    // Tear down any existing socket WITHOUT letting its onclose schedule a
    // reconnect. Otherwise a socket closed by unmount (navigating away, or
    // StrictMode's mount→unmount→remount) comes back 3s later on a page that
    // is gone, and keeps a second live connection to the same conversation.
    if (wsRef.current) {
      try { wsRef.current.onclose = null; wsRef.current.close() } catch {}
      wsRef.current = null
    }
    setConnStatus('connecting')
    let wsUrl = `${WS_BASE}?token=${token}`
    if (challengeId) wsUrl += `&challenge_id=${challengeId}`
    if (sessionNum)  wsUrl += `&session_num=${sessionNum}`
    const ws = new WebSocket(wsUrl)
    wsRef.current = ws
    ws.onopen  = () => { setConnStatus('connected'); clearTimeout(reconnectTimer.current) }
    ws.onclose = (e) => {
      if (wsRef.current !== ws) return // superseded by a newer socket; ignore
      setConnStatus('disconnected'); setIsStreaming(false); setIsTyping(false); setIsEvaluating(false)
      if (e.code === 4001) { handleLogout(); return }
      // Not allowed to play this challenge: retrying every 3s cannot fix that.
      if (e.code === 4003) { setConnStatus('error'); if (isParticipant()) setTaskUnavailable(true); return }
      if (sessionEndedRef.current) return
      reconnectTimer.current = setTimeout(connect, 3000)
    }
    ws.onerror = () => setConnStatus('error')
    ws.onmessage = (e) => { try { handleWsMessage(JSON.parse(e.data)) } catch {} }
  }, [token, challengeId, sessionNum, handleWsMessage, isDemo])

  useEffect(() => {
    // Null onclose before closing so the intentional teardown on unmount does
    // not schedule a reconnect for a page that no longer exists.
    const teardown = () => {
      clearTimeout(reconnectTimer.current)
      if (wsRef.current) { try { wsRef.current.onclose = null; wsRef.current.close() } catch {} ; wsRef.current = null }
    }
    if (isDemo) {
      setConnStatus('connected')
      return teardown
    }
    if (!token) { navigate('/login', { replace: true }); return }
    connect()
    return teardown
  }, [connect, isDemo, token, navigate])

  useEffect(() => {
    if (!isDemo || !demoChallengeSlug) return
    const ctx = DEMO_CHALLENGE_CONTEXTS[demoChallengeSlug]
    if (ctx) setChallengeContext(ctx)
  }, [isDemo, demoChallengeSlug])

  useEffect(() => {
    // Framed in the survey: scrollIntoView also scrolls every ancestor,
    // including the Qualtrics page around the iframe, so there only the
    // message list itself is scrolled. Everyone else is unchanged.
    const box = messagesBoxRef.current
    if (embeddedInSurvey && box) {
      if (typeof box.scrollTo === 'function') box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' })
      else box.scrollTop = box.scrollHeight
    } else messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streamingContent, embeddedInSurvey])

  // Poll the post-session analysis until it's ready or failed (it generates in
  // the background on the server). Capped so a stuck job doesn't poll forever.
  const pollAnalysis = useCallback(async (convId) => {
    if (isDemo || !convId) return
    const apiBase = import.meta.env.VITE_API_URL || 'http://localhost:8000'
    setAnalysisLoading(true)
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const resp = await fetch(`${apiBase}/conversations/${convId}/analysis`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (resp.ok) {
          const data = await resp.json().catch(() => ({}))
          if (data && (data.status === 'ready' || data.status === 'failed')) {
            setAnalysis(data)
            setAnalysisLoading(false)
            return
          }
          setAnalysis(data)
        }
      } catch (e) {
        console.error('Failed to fetch session analysis', e)
      }
      await new Promise((r) => setTimeout(r, 3000))
    }
    setAnalysisLoading(false)
  }, [isDemo, token])

  const handleRetryAnalysis = useCallback(async () => {
    if (isDemo || !conversationId) return
    const apiBase = import.meta.env.VITE_API_URL || 'http://localhost:8000'
    setAnalysis({ status: 'pending' })
    try {
      await fetch(`${apiBase}/conversations/${conversationId}/analysis/retry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
    } catch (e) {
      console.error('Failed to retry analysis', e)
    }
    pollAnalysis(conversationId)
  }, [isDemo, conversationId, token, pollAnalysis])

  const handleEndSession = async ({ auto = false } = {}) => {
    if (isDemo || !conversationId) return
    if (!auto && (sessionEnded || endingSession)) return
    setEndingSession(true)
    setEndError('')
    let ok = false
    try {
      const apiBase = import.meta.env.VITE_API_URL || 'http://localhost:8000'
      const resp = await fetch(`${apiBase}/conversations/${conversationId}/end`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}))
        setSessionScore(data.session_avg_pei ?? null)
        setEndReason(data.end_reason ?? null)
        ok = true
        // Surface the analysis panel and start polling for the background result.
        // Not on a survey task link: there the completion code is what matters.
        if (!feedbackHiddenRef.current && !(isParticipant() && studyTask)) {
          setShowAnalysis(true)
          pollAnalysis(conversationId)
        }
      } else if (!auto) {
        // Normally unreachable: the button is disabled while a gate applies.
        // Shown inline for a stale tab, instead of failing silently.
        setEndError(await readApiError(resp, 'Could not end the session'))
      }
    } catch (e) {
      console.error('Failed to end session', e)
      if (!auto) setEndError('Could not reach the server, so the session is still open. Try again.')
    } finally {
      setEndingSession(false)
    }
    // Lock on success; on a timer auto-end also lock even if the request hiccuped
    // (the server enforces the cutoff regardless, so the UI must reflect it).
    if (ok || auto) {
      sessionEndedRef.current = true
      setSessionEnded(true)
      clearTimeout(reconnectTimer.current)
      wsRef.current?.close()
    }
  }

  // Live countdown for timed sessions: tick each second, warn at 1 minute, auto-end at 0.
  useEffect(() => {
    if (!deadlineMs || sessionEnded || isDemo) return
    let cancelled = false
    const tick = () => {
      if (cancelled) return
      const rem = deadlineMs - Date.now()
      setRemainingMs(rem)
      if (rem <= 60000 && rem > 0 && !warnedRef.current) {
        warnedRef.current = true
        setTimeWarning(true)
      }
      if (rem <= 0 && !autoEndRef.current) {
        autoEndRef.current = true
        handleEndSession({ auto: true })
      }
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => { cancelled = true; clearInterval(id) }
    // handleEndSession is intentionally excluded; the autoEndRef guard makes it fire once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deadlineMs, sessionEnded, isDemo])

  const handleExport = useCallback(async () => {
    if (!conversationId || exporting) return
    setExporting(true)
    try {
      const res = await fetch(`${API_URL}/conversations/${conversationId}/export`, {
        headers: { ...authHeaders() },
      })
      if (!res.ok) throw new Error(`Export failed (${res.status})`)
      const blob = await res.blob()
      // Prefer the server-provided filename; fall back to a sensible default.
      let filename = `huskyai_chat_${new Date().toISOString().slice(0, 10)}.pdf`
      const cd = res.headers.get('Content-Disposition')
      const m = cd && cd.match(/filename="?([^"]+)"?/)
      if (m) filename = m[1]
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      console.error('Export failed:', e)
      alert('Could not export this chat. Please try again.')
    } finally {
      setExporting(false)
    }
  }, [conversationId, exporting])

  const handleSend = useCallback(() => {
    const content = input.trim()
    const hasFiles = attachments.length > 0
    if ((!content && !hasFiles) || isStreaming || isTyping || isEvaluating) return
    // Lightweight chips for the message bubble (just the names, not the bytes).
    const fileChips = attachments.map(a => ({ name: a.name }))
    if (isDemo) {
      setMessages(prev => [...prev, { role: 'user', content, attachments: fileChips }])
      setInput(''); setAttachments([])
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
      setIsTyping(true)
      window.setTimeout(() => {
        setIsTyping(false)
        const reply = cannedAssistantReply(content)
        setMessages(prev => [...prev, { role: 'assistant', content: reply }])
        setIsEvaluating(true)
        window.setTimeout(() => {
          setEvalData(SAMPLE_EVAL)
          setIsEvaluating(false)
          setTurnCount((t) => t + 1)
          setScoredTurns((t) => t + 1)
        }, 450)
      }, 550)
      return
    }
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return
    const outFiles = attachments.map(a => ({ filename: a.name, mime_type: a.mime, data: a.data }))
    lastSentRef.current = content
    setMessages(prev => [...prev, { role: 'user', content, attachments: fileChips }])
    // When a revision is owed, this submission IS it — the scored artifact of
    // record for the session. The server ignores the flag unless the assignment
    // actually requires one, so a client cannot nominate its own graded turn.
    const isRevision = Boolean(revisionRequired) && !revisionDone
    wsRef.current.send(JSON.stringify({
      type: 'message', content, attachments: outFiles,
      ...(isRevision ? { is_revision: true } : {}),
    }))
    if (isRevision) { setRevisionDone(true); setRevisionRequired(null); setRevisionOwedTurn(null) }
    // Track this chat's running file usage so the next pick can be capped client-side.
    if (attachments.length) {
      setChatFiles(c => c + attachments.length)
      setChatBytes(b => b + pendingBytes)
    }
    setInput(''); setAttachments([])
    if (textareaRef.current) { textareaRef.current.style.height = 'auto' }
  }, [input, attachments, pendingBytes, isStreaming, isTyping, isEvaluating, isDemo, revisionRequired, revisionDone])

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() }
  }

  const handleTextarea = (e) => {
    setInput(e.target.value)
    e.target.style.height = 'auto'
    e.target.style.height = Math.min(e.target.scrollHeight, 160) + 'px'
  }

  if (!isDemo && !token) return <Navigate to="/login" replace />
  // Past page 1 of a finished task's questions: the task and chat are gone.
  if (isParticipant() && sessionEnded && studyTakesOver(study)) {
    return <StudyTaskFinishedPage study={study} fromSurvey={fromSurvey} />
  }

  const connDot = { connected: '#16A34A', connecting: '#F97316', error: '#C8102E', disconnected: '#9A948E' }

  return (
    <div className="flex h-screen bg-[#F7F3EE] overflow-hidden">
      {/* A survey task: no sidebar. Its only entries (study tasks, sign out)
          are not for use mid-survey, and the frame needs the width. */}
      {!hideSidebar && <Sidebar onLogout={handleLogout} />}

      {/* Main area */}
      <div className="flex-1 flex flex-col overflow-hidden" style={{ marginLeft: hideSidebar ? 0 : 'var(--sidebar-width, 220px)', transition: 'margin-left 200ms ease' }}>

        {/* Topbar */}
        <div className="h-14 bg-[#FDFCFB] border-b border-[#E7E0D8] flex items-center px-8 gap-3 flex-shrink-0 sticky top-0 z-10" style={{ borderBottomWidth: '1.5px' }}>
          {/* Participants: a thin time-left bar along the bottom edge, shrinking
              as the task runs down and turning orange in the last minute (the
              same moment the clock chip warns). */}
          {isParticipant() && !isDemo && !sessionEnded && timeLimitMs && remainingMs != null && (
            <div className="absolute left-0 right-0 bottom-0 h-[3px] pointer-events-none" data-testid="time-left-bar"
              role="progressbar" aria-label="Time left in this task" aria-valuemin={0} aria-valuemax={100}
              aria-valuenow={Math.round(Math.max(0, Math.min(1, remainingMs / timeLimitMs)) * 100)}>
              <div className="h-full" style={{
                width: `${Math.max(0, Math.min(1, remainingMs / timeLimitMs)) * 100}%`,
                background: timeWarning ? '#F97316' : '#C8102E',
                opacity: timeWarning ? 1 : 0.55,
                transition: 'width 1s linear, background 300ms ease',
              }} />
            </div>
          )}
          {challengeId ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {!isParticipant() && <>
              <button
                onClick={() => navigate(`${isDemo ? '/demo' : ''}/challenges/${challengeId}`)}
                style={{ display: 'flex', alignItems: 'center', gap: '5px', background: 'none', border: 'none', cursor: 'pointer', color: '#9A948E', fontSize: '12px', padding: 0 }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
                Challenge
              </button>
              <span style={{ color: '#E7E0D8' }}>/</span>
              </>}
              <span className="text-[14px] font-semibold text-[#16120E]">
                {challengeContext?.title || 'Session ' + sessionNum}
              </span>
              {sessionNum && (isParticipant() && studyTask
                ? <TaskStepper current={Number(studyTask)} total={STUDY_TASK_COUNT} />
                : (
                <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: '20px', background: '#FDE8EC', color: '#C8102E' }}>
                  {`Session ${sessionNum}`}
                </span>
              ))}
            </div>
          ) : (
            <div>
              <span className="text-[15px] font-semibold text-[#16120E]">
                {isDemo ? 'Workspace (demo)' : 'Workspace'}
              </span>
              <span className="text-[12px] text-[#9A948E] ml-2">
                {isDemo ? 'Sample coach + scoring' : 'Free Practice'}
              </span>
            </div>
          )}
          <div className="ml-auto flex items-center gap-3">
            {/* Live countdown chip (timed sessions only) */}
            {!isDemo && !sessionEnded && remainingMs != null && (
              <div
                style={{
                  display: 'flex', alignItems: 'center', gap: '5px',
                  padding: '4px 10px', borderRadius: '8px',
                  fontSize: '12px', fontWeight: 700, fontVariantNumeric: 'tabular-nums',
                  background: timeWarning ? '#FEF3E8' : '#F7F3EE',
                  color: timeWarning ? '#C2410C' : '#6B6560',
                  border: `1px solid ${timeWarning ? '#FED7AA' : '#E7E0D8'}`,
                }}
                title={timeWarning ? 'Session ends soon' : 'Time remaining in this session'}
              >
                <span aria-hidden>⏱</span>{fmtClock(remainingMs)}
              </div>
            )}
            {/* Never for participants, in either condition: the server refuses it too. */}
            {conversationId && !isDemo && messages.length > 0 && !feedbackHidden && !isParticipant() && (
              <button
                onClick={handleExport}
                disabled={exporting}
                title="Download this chat as Markdown (transcript + scores)"
                style={{
                  display: 'flex', alignItems: 'center', gap: '5px',
                  padding: '5px 12px',
                  background: '#F7F3EE',
                  color: '#6B6560',
                  border: '1.5px solid #E7E0D8',
                  borderRadius: '8px',
                  fontSize: '12px', fontWeight: 600,
                  cursor: exporting ? 'default' : 'pointer',
                  opacity: exporting ? 0.6 : 1,
                }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
                {exporting ? 'Exporting…' : 'Export chat'}
              </button>
            )}
            {conversationId && !isDemo && isParticipant() && (() => {
              // A participant finishes after at least one saved turn; the server
              // enforces the same rule (and the timer ends the task regardless).
              // turnCount moves when the server confirms the turn is saved (the
              // eval / eval_suppressed / eval_pending frame), not when the reply
              // finishes streaming: the save comes after scoring.
              const saved = turnCount >= 1 && !isEvaluating && !isStreaming && !isTyping
              const disabled = sessionEnded || endingSession || !saved
              return (
                <>
                {endError && <span role="alert" style={{ fontSize: '12px', color: '#C8102E' }}>{endError}</span>}
                {confirmingFinish && !sessionEnded && (
                  <FinishTaskConfirm fromSurvey={fromSurvey} onCancel={cancelFinish}
                    onConfirm={() => { setConfirmingFinish(false); handleEndSession() }} />
                )}
                <button
                  onClick={() => setConfirmingFinish(true)}
                  disabled={disabled}
                  title={sessionEnded || saved ? undefined
                    : (turnCount >= 1 || isEvaluating || isStreaming || isTyping ? 'Saving your message…' : 'Send at least one message first')}
                  style={{
                    padding: '5px 14px',
                    background: disabled ? '#F7F3EE' : '#FDE8EC',
                    color: disabled ? '#9A948E' : '#C8102E',
                    border: '1.5px solid',
                    borderColor: disabled ? '#E7E0D8' : '#F9BFCA',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: disabled ? 'default' : 'pointer',
                    opacity: endingSession ? 0.6 : 1,
                  }}
                >
                  {sessionEnded ? 'Task finished' : endingSession ? 'Finishing…' : 'Finish task'}
                </button>
                </>
              )
            })()}
            {conversationId && !isDemo && !isParticipant() && (() => {
              const minTurnsMet = minTurns == null || scoredTurns >= minTurns
              const turnsLeft = minTurns != null ? Math.max(0, minTurns - scoredTurns) : 0
              const revisionPending = revisionOwedTurn != null && !revisionDone
              const disabled = sessionEnded || endingSession || !minTurnsMet || revisionPending
              const title = sessionEnded ? undefined
                : !minTurnsMet ? `Send ${turnsLeft} more ${feedbackHidden ? '' : 'scored '}turn${turnsLeft !== 1 ? 's' : ''} to end`
                : revisionPending
                  ? (turnCount < revisionOwedTurn
                    ? `After the feedback on turn ${revisionOwedTurn} you'll send one revised attempt; you can end the session after that`
                    : 'Send your revised attempt first')
                  : undefined
              return (
                <>
                {endError && <span role="alert" style={{ fontSize: '12px', color: '#C8102E' }}>{endError}</span>}
                <button
                  onClick={() => handleEndSession()}
                  disabled={disabled}
                  title={title}
                  style={{
                    padding: '5px 14px',
                    background: disabled ? '#F7F3EE' : '#FDE8EC',
                    color: disabled ? '#9A948E' : '#C8102E',
                    border: '1.5px solid',
                    borderColor: disabled ? '#E7E0D8' : '#F9BFCA',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: disabled ? 'default' : 'pointer',
                    opacity: endingSession ? 0.6 : 1,
                  }}
                >
                  {sessionEnded
                    ? 'Session Ended'
                    : endingSession
                      ? 'Ending…'
                      : !minTurnsMet
                        ? `End Session (${scoredTurns}/${minTurns})`
                        : revisionPending
                          ? 'End Session (revision needed)'
                          : 'End Session'}
                </button>
                </>
              )
            })()}
            <div className="flex items-center gap-1.5 text-[12px] text-[#9A948E]">
              <div className="w-[6px] h-[6px] rounded-full" style={{ background: connDot[connStatus] }} />
              {isDemo
                ? 'Demo mode'
                : connStatus === 'connected'
                  ? 'Connected'
                  : connStatus === 'connecting'
                    ? 'Connecting…'
                    : 'Disconnected'}
            </div>
          </div>
        </div>

        {/* Two-panel layout */}
        <div className="flex-1 flex overflow-hidden relative">

          {/* Chat panel */}
          <div className="flex flex-col flex-1 overflow-hidden bg-[#F7F3EE]">
            {/* Messages */}
            <div ref={messagesBoxRef} className="flex-1 overflow-y-auto px-6 py-5 flex flex-col gap-4" style={studyColumnPad}>
              {/* Challenge brief banner */}
              {challengeContext && (
                <ChallengeBanner
                  context={challengeContext}
                  onUseSeed={(q) => { setInput(q); textareaRef.current?.focus() }}
                />
              )}

              {taskUnavailable && <StudyTaskUnavailable fromSurvey={fromSurvey} />}
              {messages.length === 0 && !isTyping && !isStreaming && !taskUnavailable && (
                <div className="flex-1 flex flex-col items-center justify-center text-center py-20">
                  <div className="w-12 h-12 bg-[#C8102E] rounded-[14px] flex items-center justify-center mb-4 mx-auto">
                    <svg className="w-6 h-6 stroke-white fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/>
                      <path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z"/>
                    </svg>
                  </div>
                  <h2 className="font-serif text-[22px] text-[#16120E] mb-2">
                    {challengeContext ? 'Challenge ready' : 'Start your session'}
                  </h2>
                  <p className="text-[13px] text-[#9A948E] max-w-[320px] leading-[1.65]">
                    {challengeContext && isParticipant() && !challengeContext.seed_question
                      ? 'Write your first message to the AI assistant below.'
                      : challengeContext
                        ? 'Click "Use this →" above to load the seed question, or write your own.'
                        : 'Ask a question. Your prompting style will be scored in real time.'}
                  </p>
                </div>
              )}

              {messages.map((m, i) => (
                <div key={i} className="flex flex-col gap-2">
                  <Message role={m.role} content={m.content} attachments={m.attachments} citations={m.citations} />
                  {/* Under the latest user turn, once it has been scored (not in demo).
                      Never for study participants: a suggested prompt would confound
                      the study's prompt-quality measures. */}
                  {!isDemo && !isParticipant()
                    && i === messages.findLastIndex((mm) => mm.role === 'user')
                    && evalData?.scores?.PEI != null && !feedbackHidden && (
                      <StrongerPromptCard
                        prompt={m.content}
                        scores={evalData?.scores}
                        suggestions={evalData?.suggestions}
                        resetKey={turnCount}
                      />
                  )}
                </div>
              ))}

              {/* Typing / streaming */}
              {isTyping && (
                <div className="flex gap-3 justify-start message-enter">
                  <div className="w-7 h-7 rounded-full bg-[#C8102E] flex items-center justify-center flex-shrink-0 mt-0.5">
                    <svg className="w-3.5 h-3.5 stroke-white fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/>
                      <path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z"/>
                    </svg>
                  </div>
                  <div className="px-4 py-3 rounded-[14px] rounded-bl-[4px] bg-[#FDFCFB] border border-[#E7E0D8]" style={{ borderWidth: '1.5px' }}>
                    <div className="flex gap-1 items-center h-5">
                      {[0, 0.2, 0.4].map(d => (
                        <div key={d} className="w-1.5 h-1.5 rounded-full bg-[#9A948E]" style={{ animation: `livePulse 1.2s ${d}s infinite` }} />
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {isStreaming && streamingContent && (
                <div className="flex gap-3 justify-start message-enter">
                  <div className="w-7 h-7 rounded-full bg-[#C8102E] flex items-center justify-center flex-shrink-0 mt-0.5">
                    <svg className="w-3.5 h-3.5 stroke-white fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/>
                      <path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10Z"/>
                    </svg>
                  </div>
                  <div className="max-w-[75%] px-4 py-3 rounded-[14px] rounded-bl-[4px] bg-[#FDFCFB] border border-[#E7E0D8] text-[14px] leading-[1.65] text-[#16120E]" style={{ borderWidth: '1.5px' }}>
                    <div className="prose-chat"><ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingContent}</ReactMarkdown></div>
                    <span className="typing-cursor" />
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            {/* Input area. Participants get a compact composer: a single
                rounded box floating on the chat background, no attach button,
                a short placeholder. Everyone else keeps the original bar. */}
            <div className={studyComposer
              ? 'flex-shrink-0 pt-1 pb-3 bg-[#F7F3EE]'
              : 'flex-shrink-0 px-6 py-4 border-t border-[#E7E0D8] bg-[#FDFCFB]'}
              style={studyComposer ? studyColumnPad : { borderTopWidth: '1.5px' }}>
              {sessionEnded && isParticipant() ? (
                <StudyTaskEnded canViewAnalysis={!feedbackHidden && !fromSurvey} onViewAnalysis={() => setShowAnalysis(true)}
                  study={study} fromSurvey={fromSurvey} />
              ) : sessionEnded ? (
                <div style={{
                  background: '#F7F3EE',
                  border: '1.5px solid #E7E0D8',
                  borderRadius: '12px',
                  padding: '14px 18px',
                  textAlign: 'center',
                  color: '#9A948E',
                  fontSize: '13px',
                  fontWeight: 500,
                }}>
                  Session ended
                  {endReason === 'timer_expired' && (
                    <span style={{ fontSize: '10px', fontWeight: 700, padding: '2px 8px', borderRadius: '20px', background: '#FEF3E8', color: '#C2410C', marginLeft: '8px' }}>
                      Timed out
                    </span>
                  )}
                  {endReason === 'manual' && (
                    <span style={{ fontSize: '10px', fontWeight: 700, padding: '2px 8px', borderRadius: '20px', background: '#F7F3EE', color: '#6B6560', marginLeft: '8px' }}>
                      Ended by you
                    </span>
                  )}
                  {sessionScore != null && (
                    <span> · Session avg PEI: <strong style={{ color: '#C8102E' }}>{sessionScore}</strong></span>
                  )}
                  {' '}— saved to your Husky Score.
                  <div style={{ marginTop: '10px' }}>
                    <button
                      type="button"
                      onClick={() => setShowAnalysis(true)}
                      style={{
                        background: '#C8102E', color: '#fff', border: 'none', borderRadius: '8px',
                        padding: '7px 16px', fontSize: '13px', fontWeight: 600, cursor: 'pointer',
                      }}
                    >
                      View session analysis
                    </button>
                  </div>
                </div>
              ) : (
                <div className={studyComposer
                       ? 'bg-white border border-[#E7E0D8] rounded-[16px] pl-4 pr-2 py-2 shadow-[0_2px_12px_rgba(22,18,14,0.07)]'
                       : 'bg-[#FDFCFB] border border-[#E7E0D8] rounded-[14px] px-4 py-3'}
                     style={{ borderWidth: '1.5px',
                              borderColor: revisionRequired && !revisionDone ? '#C8102E' : undefined }}>
                  {/* Consequential revision (Phase 3). The next submission is the
                      scored artifact of record, and the server refuses to complete
                      the session without it — so the prompt has to be unmissable
                      rather than a hint. */}
                  {revisionRequired && !revisionDone && (
                    <div className="mb-2.5 px-3 py-2 rounded-[10px] bg-[#FDE8EC] border border-[#F5C2CC]"
                         style={{ borderWidth: '1.5px' }}>
                      <div className="text-[12px] font-bold text-[#C8102E] mb-0.5">
                        One revision required
                      </div>
                      <div className="text-[12px] text-[#4A4440] leading-relaxed">
                        You've seen the feedback. Send one revised attempt — it replaces
                        your score for this session, and the session can't be completed
                        until you do.
                      </div>
                    </div>
                  )}
                  {/* Pending attachments */}
                  {attachments.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-2.5">
                      {attachments.map((a, i) => (
                        <span key={i} className="inline-flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-[8px] bg-[#F7F3EE] border border-[#E7E0D8] text-[11px] text-[#4A4440]" style={{ borderWidth: '1px' }}>
                          <svg className="w-3 h-3 stroke-current fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
                          </svg>
                          <span className="max-w-[160px] truncate">{a.name}</span>
                          <button
                            type="button"
                            onClick={() => removeAttachment(i)}
                            className="w-4 h-4 rounded-full flex items-center justify-center text-[#9A948E] hover:text-[#C8102E] hover:bg-[#FDE8EC] border-none bg-transparent cursor-pointer"
                            aria-label={`Remove ${a.name}`}
                          >
                            <svg className="w-3 h-3 stroke-current fill-none" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className={studyComposer ? 'flex gap-2 items-end' : 'flex gap-3 items-end'}>
                    {!studyComposer && !hideAttach && <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept={ATTACH_ACCEPT}
                      onChange={handleFileInput}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isStreaming || isTyping || isEvaluating || (!isDemo && connStatus !== 'connected')}
                      title="Attach a document or image (PDF, DOCX, TXT, MD, CSV, images · max 10 MB)"
                      className="w-9 h-9 rounded-[9px] bg-[#F7F3EE] hover:bg-[#EDEAE4] disabled:opacity-40 flex items-center justify-center flex-shrink-0 transition-colors border border-[#E7E0D8] cursor-pointer"
                      style={{ borderWidth: '1.5px' }}
                    >
                      <svg className="w-4 h-4 stroke-[#6B6560] fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
                      </svg>
                    </button>
                    </>}
                    <textarea
                      ref={textareaRef}
                      value={input}
                      onChange={handleTextarea}
                      onKeyDown={handleKeyDown}
                      placeholder={revisionRequired && !revisionDone
                        ? 'Write your revised attempt — this one counts…'
                        : studyComposer ? 'Message the AI assistant…'
                        : (challengeContext ? 'Respond to the challenge brief… (Shift+Enter for new line)' : 'Ask a question… (Shift+Enter for new line)')}
                      rows={1}
                      // Participants: 5px padding makes one line exactly the
                      // send button's height, so they sit level.
                      className={`flex-1 resize-none outline-none bg-transparent text-[14px] text-[#16120E] placeholder-[#9A948E] leading-[1.6] max-h-[160px] font-sans${studyComposer ? ' py-[5px]' : ''}`}
                      style={{ fontFamily: "'DM Sans', sans-serif" }}
                    />
                    <button
                      onClick={handleSend}
                      aria-label="Send"
                      disabled={(!input.trim() && attachments.length === 0) || isStreaming || isTyping || isEvaluating || (!isDemo && connStatus !== 'connected')}
                      className={`${studyComposer ? 'w-8 h-8 rounded-[10px]' : 'w-9 h-9 rounded-[9px]'} bg-[#C8102E] hover:bg-[#9E0B24] disabled:opacity-40 flex items-center justify-center flex-shrink-0 transition-colors border-none cursor-pointer`}
                    >
                      <svg className="w-4 h-4 stroke-white fill-none" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>
                      </svg>
                    </button>
                  </div>
                </div>
              )}
              {!sessionEnded && (isParticipant() && isEvaluating ? (
                // Participants often have no feedback panel (standard condition,
                // post-test tasks, or hidden), so its "Scoring…" is out of sight
                // and the send button just goes grey. Neutral wording on purpose:
                // it must not tell the standard condition that turns are scored.
                <div role="status" data-testid="study-saving"
                  className="flex items-center justify-center gap-1.5 text-[11px] text-[#6B6560] mt-2">
                  <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-[#C8102E] live-dot" />
                  Saving your message…
                </div>
              ) : (
                <div className="text-[11px] text-[#9A948E] mt-2 text-center">
                  Powered by Gemini 2.5 Pro · Prompts are evaluated for learning purposes
                </div>
              ))}
            </div>
          </div>

          {/* Eval panel. A participant whose session shows no feedback gets no
              panel at all (standard condition, and every post-test task). */}
          {!isParticipant() && (
            <div className="w-[380px] flex-shrink-0 overflow-hidden">
              <EvalSidebar evalData={evalData} isEvaluating={isEvaluating} turnCount={turnCount} feedSuppressed={feedSuppressed || feedbackHidden} scoreNotice={scoreNotice} neutral={feedbackHidden} />
            </div>
          )}
          {isParticipant() && !feedbackHidden && !panelOpen && (
            <div className="w-[40px] flex-shrink-0 bg-[#FDFCFB] border-l border-[#E7E0D8] flex justify-center pt-3" style={{ borderLeftWidth: '1.5px' }}>
              <button type="button" onClick={togglePanel} aria-expanded="false" aria-controls="study-feedback-panel"
                data-testid="feedback-panel-show"
                className="[writing-mode:vertical-rl] rotate-180 px-1 py-3 bg-[#C8102E] text-white text-[12px] font-semibold border-none rounded-[8px] cursor-pointer">
                Show feedback
              </button>
            </div>
          )}
          {isParticipant() && !feedbackHidden && panelOpen && (
            <div id="study-feedback-panel" data-testid="feedback-panel" ref={panelRef}
              style={narrowScreen && panelWidth != null ? { width: `min(${panelWidth}px, 100%)` } : undefined}
              className={narrowScreen
                ? 'absolute top-0 right-0 bottom-0 z-20 w-[min(380px,100%)] flex flex-col bg-[#FDFCFB] shadow-[-8px_0_24px_rgba(22,18,14,0.18)] pl-[14px]'
                : 'w-[380px] flex-shrink-0 flex flex-col overflow-hidden'}>
              {narrowScreen && (
                <div role="separator" aria-orientation="vertical" aria-label="Resize feedback panel"
                  aria-valuemin={PANEL_MIN_PX} aria-valuenow={panelWidth ?? undefined} tabIndex={0}
                  data-testid="feedback-panel-resize" title="Drag to resize"
                  onPointerDown={onPanelResizeStart} onPointerMove={onPanelResizeMove}
                  onPointerUp={onPanelResizeEnd} onPointerCancel={onPanelResizeEnd}
                  onKeyDown={onPanelResizeKey}
                  className="absolute left-0 top-0 bottom-0 w-[14px] z-30 flex items-center justify-center cursor-ew-resize touch-none select-none bg-[#F7F3EE] border-l-[1.5px] border-r border-[#E7E0D8]">
                  <span aria-hidden className="block w-[4px] h-[44px] rounded-full bg-[#B8AEA3]" />
                </div>
              )}
              <div className="flex-1 overflow-hidden">
                <EvalSidebar evalData={evalData} isEvaluating={isEvaluating} turnCount={turnCount} feedSuppressed={feedSuppressed} scoreNotice={scoreNotice} neutral={false}
                  headerAction={(
                    <button type="button" onClick={togglePanel} aria-expanded="true" aria-controls="study-feedback-panel"
                      data-testid="feedback-panel-hide"
                      className="flex-shrink-0 whitespace-nowrap px-3 py-[5px] bg-[#FDFCFB] text-[#4A4440] border-[1.5px] border-[#E7E0D8] rounded-[8px] text-[12px] font-semibold cursor-pointer hover:bg-[#F7F3EE]">
                      Hide feedback
                    </button>
                  )} />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Post-session analysis modal */}
      {showAnalysis && !isDemo && !feedbackHidden && (
        <div
          onClick={() => setShowAnalysis(false)}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(22,18,14,0.42)', backdropFilter: 'blur(4px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '24px',
            animation: 'fadeIn 0.2s ease',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#FDFCFB', borderRadius: '16px', border: '1.5px solid #E7E0D8',
              width: '100%', maxWidth: '560px', maxHeight: '85vh', overflowY: 'auto',
              padding: '26px 28px', boxShadow: '0 24px 60px rgba(0,0,0,0.22)',
              animation: 'modalPop 0.28s cubic-bezier(0.22,1,0.36,1)',
            }}
          >
            <style>{`@keyframes fadeIn{from{opacity:0}to{opacity:1}}@keyframes modalPop{from{opacity:0;transform:translateY(12px) scale(0.98)}to{opacity:1;transform:none}}`}</style>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '4px' }}>
              <button
                type="button"
                onClick={() => setShowAnalysis(false)}
                aria-label="Close"
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '20px', color: '#9A948E', lineHeight: 1 }}
              >
                ×
              </button>
            </div>
            <SessionAnalysisCard analysis={analysis} loading={analysisLoading} onRetry={handleRetryAnalysis} />
          </div>
        </div>
      )}

      {/* Attachment notice dialog (replaces the browser alert) */}
      {attachNotice && (
        <div
          onClick={() => setAttachNotice('')}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(22,18,14,0.42)', backdropFilter: 'blur(4px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100, padding: '24px',
            animation: 'fadeIn 0.2s ease',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-label="Upload problem"
            style={{
              background: '#FDFCFB', borderRadius: '16px', border: '1.5px solid #E7E0D8',
              width: '100%', maxWidth: '380px', padding: '28px 26px 22px', textAlign: 'center',
              boxShadow: '0 24px 60px rgba(0,0,0,0.22)',
              animation: 'modalPop 0.28s cubic-bezier(0.22,1,0.36,1)',
            }}
          >
            <style>{`@keyframes fadeIn{from{opacity:0}to{opacity:1}}@keyframes modalPop{from{opacity:0;transform:translateY(12px) scale(0.98)}to{opacity:1;transform:none}}`}</style>
            <div style={{
              width: '52px', height: '52px', borderRadius: '50%', background: '#FDE8EC',
              display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px',
            }}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#C8102E" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10"/><line x1="12" y1="7" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
            </div>
            <h3 style={{ margin: '0 0 6px', fontSize: '16px', fontWeight: 700, color: '#16120E' }}>
              File can&apos;t be attached
            </h3>
            <p style={{ margin: '0 0 20px', fontSize: '13.5px', lineHeight: 1.55, color: '#6B6560' }}>
              {attachNotice}
            </p>
            <button
              type="button"
              onClick={() => setAttachNotice('')}
              style={{
                background: '#C8102E', color: '#fff', border: 'none', borderRadius: '9px',
                padding: '9px 22px', fontSize: '13.5px', fontWeight: 600, cursor: 'pointer', width: '100%',
              }}
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
