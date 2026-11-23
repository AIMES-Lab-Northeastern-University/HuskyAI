import { useCallback, useEffect, useState } from 'react'
import { API_URL, authHeaders, readApiError } from '../lib/api'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { SubmissionModal, downloadAuthed, fmtScore, keepLineBreaks, scoreColor } from './TeamSubmission'

/**
 * Instructor view of what every team handed in for a group assignment: one row
 * per team, one cell per session. A cell opens the team's document with a
 * grading form beside it. The final score is the instructor's grade only; the
 * AI's prompting score stays visible beside it but never stands in for it.
 * A running session can be read live or ended, and a handed-in one reopened.
 */

const STATUS = {
  not_started: { label: 'Not started', color: '#9A948E', bg: '#F7F3EE' },
  in_progress: { label: 'In progress', color: '#B45309', bg: '#FEF3C7' },
  submitted:   { label: 'Needs grading', color: '#1D4ED8', bg: '#DBEAFE' },
  graded:      { label: 'Graded', color: '#0D9488', bg: '#E6F7F6' },
}

const LENGTH = {
  empty:     { label: 'Empty', color: '#C8102E' },
  short:     { label: 'Short', color: '#B45309' },
  ok:        { label: 'On target', color: '#0D9488' },
  long:      { label: 'Long', color: '#B45309' },
  no_target: { label: 'No target', color: '#9A948E' },
}

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`)

/**
 * Facts about the document itself, beside the prompting score and never part
 * of it: length against each section's target, who wrote what, how much is
 * coach text word for word, and last-minute edits. Computed from what the app
 * records; no model is called.
 */
function DocumentChecks({ checks }) {
  if (checks === undefined) return null
  const lbl = { fontSize: '11px', fontWeight: 700, color: '#6B6560', textTransform: 'uppercase', letterSpacing: '0.6px' }
  const box = { padding: '10px 12px', background: '#fff', border: '1px solid #EFE8DF', borderRadius: '9px' }
  if (checks === null) {
    return <div style={{ ...box, fontSize: '12px', color: '#9A948E' }}>Document checks could not be worked out for this submission.</div>
  }
  const { sections, students, flags } = checks
  return (
    <div style={{ display: 'grid', gap: '10px' }}>
      <div>
        <div style={{ fontSize: '14px', fontWeight: 700, color: '#16120E' }}>Document checks</div>
        <div style={{ fontSize: '11px', color: '#9A948E' }}>Facts about the document. Not part of the prompting score.</div>
      </div>

      {flags.length > 0 && (
        <div style={{ ...box, display: 'grid', gap: '4px' }}>
          {flags.map((f, i) => (
            <div key={i} style={{ fontSize: '12px', color: f.level === 'warn' ? '#B45309' : '#4A4440' }}>
              {f.level === 'warn' ? '⚠ ' : '• '}{f.text}
            </div>
          ))}
        </div>
      )}

      <div style={box}>
        <div style={lbl}>Sections</div>
        {sections.map(s => {
          const st = LENGTH[s.length_status] || LENGTH.no_target
          return (
            <div key={s.key} style={{ marginTop: '8px', fontSize: '12px', color: '#4A4440' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                <b style={{ color: '#16120E' }}>{s.title || 'Document'}</b>
                <span style={{ color: st.color, fontWeight: 700, fontSize: '11px' }}>{st.label}</span>
              </div>
              <div>
                {s.words} word{s.words === 1 ? '' : 's'}{s.target_words ? ` / target ${s.target_words}` : ''}
                {' · '}coach text: <b>{pct(s.coach_match)}</b>
                {s.coach_match_sources.length > 0 && ` (from ${s.coach_match_sources.join(', ')}'s coach)`}
              </div>
              {s.coach_writes > 0 && (
                <div style={{ color: s.edited_after_coach ? '#0D9488' : '#B45309' }}>
                  {s.coach_writes} save{s.coach_writes === 1 ? '' : 's'} with coach text ·{' '}
                  {s.edited_after_coach ? 'reworked afterwards' : 'not edited afterwards'}
                </div>
              )}
              {s.writers.length > 0 && (
                <div style={{ color: '#9A948E' }}>{s.writers.map(w => `${w.name} +${w.chars_added} chars`).join(' · ')}</div>
              )}
            </div>
          )
        })}
      </div>

      <div style={box}>
        <div style={lbl}>Members</div>
        {students.map(st => (
          <div key={st.user_id} style={{ marginTop: '6px', fontSize: '12px', color: '#4A4440' }}>
            <b style={{ color: '#16120E' }}>{st.name}</b>{!st.on_team && ' (left the team)'}
            <div>
              {pct(st.share)} of the writing · {st.writes} save{st.writes === 1 ? '' : 's'}
              {st.coach_writes > 0 && ` (${st.coach_writes} with coach text)`}
              {' · '}{st.scored_turns} scored coach turn{st.scored_turns === 1 ? '' : 's'}
            </div>
          </div>
        ))}
        {checks.late_change_share != null && (
          <div style={{ marginTop: '8px', fontSize: '11px', color: '#9A948E' }}>
            {pct(checks.late_change_share)} of all edits came in the last {checks.final_minutes} minutes.
          </div>
        )}
      </div>

      <div style={{ fontSize: '10px', color: '#9A948E' }}>
        Coach text counts runs of {checks.shingle_words}+ words copied word for word from a team member's coach reply. Paraphrased coach text is not caught.
      </div>
    </div>
  )
}

/**
 * A running team's document as it stands now, with the same checks a
 * submission gets. Read-only, and not recorded as a read in the study log.
 */
function LiveDocumentModal({ url, title, onClose }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const load = useCallback(async () => {
    try {
      const r = await fetch(url, { headers: authHeaders() })
      if (!r.ok) throw new Error(await readApiError(r, 'Could not load the document'))
      setData(await r.json()); setErr('')
    } catch (e) { setErr(String(e.message || e)) }
  }, [url])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const deadline = data?.deadline ? new Date(data.deadline) : null
  const review = data?.review
  return (
    <div role="dialog" aria-modal="true" aria-label="Live team document" onClick={onClose}
         className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4" style={{ background: 'rgba(22,18,14,0.45)' }}>
      <div onClick={e => e.stopPropagation()} className="bg-[#FDFCFB] rounded-[14px] flex flex-col w-full overflow-hidden"
           style={{ maxWidth: '1180px', height: 'min(90vh, 1000px)', border: '1.5px solid #E7E0D8' }}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[#E7E0D8] flex-shrink-0" style={{ borderBottomWidth: '1.5px' }}>
          <span className="text-[14px] font-semibold text-[#16120E] truncate min-w-0">{title}</span>
          <button type="button" onClick={load}
                  className="ml-auto px-3 py-1.5 text-[12px] font-bold text-[#4A4440] bg-[#F7F3EE] border border-[#E7E0D8] rounded-[8px] cursor-pointer flex-shrink-0">
            Refresh
          </button>
          <button type="button" onClick={onClose} aria-label="Close"
                  className="px-3 py-1.5 text-[12px] font-bold text-white bg-[#C8102E] rounded-[8px] border-0 cursor-pointer flex-shrink-0">
            Close
          </button>
        </div>
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-auto md:overflow-hidden">
          <div className="md:flex-1 md:min-w-0 md:overflow-auto bg-white">
            {!data && !err && <div className="p-6 text-[13px] text-[#9A948E]">Loading…</div>}
            {err && <div className="p-6 text-[13px] text-[#C8102E]">{err}</div>}
            {data && (
              <article className="max-w-[760px] mx-auto px-6 py-6">
                <div className="text-[11px] font-bold text-[#1D4ED8] uppercase tracking-[0.8px]">
                  {data.status === 'completed' ? 'Session has ended' : 'In progress · live view'}
                </div>
                <div className="text-[12px] text-[#6B6560] mt-1 space-y-0.5">
                  <div>{data.members.join(', ')}</div>
                  {deadline && <div>Time limit ends {deadline.toLocaleString()}</div>}
                  {review?.started_at && (
                    <div>Final review open: {review.ready_user_ids.length} of {review.required.length} marked ready</div>
                  )}
                </div>
                <hr className="my-5 border-0 border-t border-[#E7E0D8]" />
                {data.sections.map(s => (
                  <section key={s.key} className="mb-6">
                    {s.title && <h2 className="text-[17px] font-bold text-[#16120E]">{s.title}</h2>}
                    {s.writers?.length > 0 && <div className="text-[11px] italic text-[#9A948E] mb-1">Written by {s.writers.join(', ')}</div>}
                    {(s.content || '').trim()
                      ? <div className="prose-chat text-[14px] text-[#16120E] leading-relaxed"><ReactMarkdown remarkPlugins={[remarkGfm]}>{keepLineBreaks(s.content)}</ReactMarkdown></div>
                      : <div className="text-[13px] italic text-[#B5AFA8]">(empty so far)</div>}
                  </section>
                ))}
              </article>
            )}
          </div>
          {data && (
            <div className="md:w-[340px] flex-shrink-0 md:overflow-auto border-t md:border-t-0 md:border-l border-[#E7E0D8] bg-[#FBF9F6]" style={{ padding: '18px' }}>
              <DocumentChecks checks={data.document_checks} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function GradeForm({ data, setData, gradeUrl, onSaved }) {
  const [score, setScore] = useState(data.instructor_score ?? '')
  const [feedback, setFeedback] = useState(data.instructor_feedback ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  const save = async (nextScore) => {
    const n = nextScore === '' || nextScore == null ? null : Number(nextScore)
    if (n != null && (Number.isNaN(n) || n < 0 || n > 100)) {
      setMsg({ error: true, text: 'Score must be between 0 and 100.' })
      return
    }
    setBusy(true)
    setMsg(null)
    try {
      const r = await fetch(gradeUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ score: n, feedback }),
      })
      if (!r.ok) throw new Error(await readApiError(r, 'Could not save the grade'))
      const d = await r.json()
      setData(prev => ({ ...prev, ...d }))
      setScore(d.instructor_score ?? '')
      setMsg({ error: false, text: 'Saved. Students see the grade and feedback.' })
      onSaved()
    } catch (e) {
      setMsg({ error: true, text: String(e.message || e) })
    } finally {
      setBusy(false)
    }
  }

  const lbl = { fontSize: '11px', fontWeight: 700, color: '#6B6560', textTransform: 'uppercase', letterSpacing: '0.6px' }
  return (
    <div style={{ padding: '18px', display: 'grid', gap: '14px' }}>
      <div style={{ fontSize: '14px', fontWeight: 700, color: '#16120E' }}>Grade this submission</div>

      <div style={{ padding: '10px 12px', background: '#fff', border: '1px solid #EFE8DF', borderRadius: '9px' }}>
        <div style={lbl}>Prompting score (AI)</div>
        <div style={{ fontSize: '20px', fontWeight: 700, color: scoreColor(data.ai_score) }}>{fmtScore(data.ai_score)}</div>
        <div style={{ fontSize: '11px', color: '#9A948E' }}>
          {data.ai_score_range
            ? `Members ranged ${fmtScore(data.ai_score_range.min)}–${fmtScore(data.ai_score_range.max)}.`
            : 'PEI averaged over the session.'}
          {data.ai_score_covers && data.ai_score_covers.scored < data.ai_score_covers.members && (
            <b style={{ color: '#B45309' }}> Covers {data.ai_score_covers.scored} of {data.ai_score_covers.members} members: anyone with no scored coach turn is left out.</b>
          )}
          {' '}Scores the team's prompting, not the document. Never used as the final score.
        </div>
      </div>

      {data.previous_grades?.length > 0 && (
        <div style={{ padding: '10px 12px', background: '#FFFBEB', border: '1px solid #FCD34D', borderRadius: '9px' }}>
          <div style={lbl}>Before this was reopened</div>
          {data.previous_grades.map((g, i) => (
            <div key={i} style={{ marginTop: '6px', fontSize: '12px', color: '#4A4440' }}>
              Your grade was <b style={{ color: '#16120E' }}>{fmtScore(g.score)}</b>
              {g.reopened_at && ` (reopened ${new Date(g.reopened_at + (g.reopened_at.endsWith('Z') ? '' : 'Z')).toLocaleString()})`}
              {g.feedback && <div style={{ whiteSpace: 'pre-wrap', color: '#6B6560', marginTop: '2px' }}>{g.feedback}</div>}
            </div>
          ))}
        </div>
      )}

      <DocumentChecks checks={data.document_checks} />

      <label style={{ display: 'grid', gap: '5px' }}>
        <span style={lbl}>Your score (0–100)</span>
        <input type="number" min={0} max={100} step={0.5} value={score}
               placeholder="e.g. 80"
               onChange={e => setScore(e.target.value)}
               style={{ fontSize: '15px', padding: '8px 10px', borderRadius: '8px', border: '1.5px solid #E7E0D8', width: '140px' }} />
        <span style={{ fontSize: '11px', color: '#9A948E' }}>This is the final score. Until you set one, the submission shows as not graded.</span>
      </label>

      <label style={{ display: 'grid', gap: '5px' }}>
        <span style={lbl}>Feedback to the team</span>
        <textarea rows={7} value={feedback} maxLength={5000} onChange={e => setFeedback(e.target.value)}
                  placeholder="What worked, what to improve…"
                  style={{ fontSize: '13px', padding: '8px 10px', borderRadius: '8px', border: '1.5px solid #E7E0D8', resize: 'vertical', fontFamily: 'inherit' }} />
      </label>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button type="button" disabled={busy} onClick={() => save(score)}
                style={{ padding: '8px 14px', borderRadius: '8px', border: 'none', background: '#C8102E', color: '#fff', fontSize: '13px', fontWeight: 700, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
          {busy ? 'Saving…' : 'Save grade'}
        </button>
        {data.instructor_score != null && (
          <button type="button" disabled={busy} onClick={() => save(null)}
                  style={{ padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #E7E0D8', background: 'transparent', color: '#4A4440', fontSize: '12px', fontWeight: 600, cursor: busy ? 'default' : 'pointer' }}>
            Clear score
          </button>
        )}
      </div>
      {msg && <div style={{ fontSize: '12px', color: msg.error ? '#C8102E' : '#0D9488' }}>{msg.text}</div>}

      <div style={{ fontSize: '12px', color: '#4A4440', borderTop: '1px solid #EFE8DF', paddingTop: '10px' }}>
        Final score: <b style={{ color: '#16120E' }}>{fmtScore(data.final_score)}</b>
        {data.final_score != null ? ' (your grade)' : ' (not graded yet)'}
      </div>
    </div>
  )
}

/**
 * Read-only: each member's private coach chat for one team session, with the
 * prompting score of each turn. Only on assignments whose students were told
 * their instructor can read it; opening it is logged on the server.
 */
function CoachChatsModal({ url, title, onClose }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [who, setWho] = useState(0)
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const r = await fetch(url, { headers: authHeaders() })
        if (!r.ok) throw new Error(await readApiError(r, 'Could not load the coach chats'))
        const d = await r.json()
        if (live) { setData(d); setErr('') }
      } catch (e) { if (live) setErr(String(e.message || e)) }
    })()
    return () => { live = false }
  }, [url])
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const students = data?.students || []
  const cur = students[who]
  return (
    <div role="dialog" aria-modal="true" aria-label="Coach chats" onClick={onClose}
         className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4" style={{ background: 'rgba(22,18,14,0.45)' }}>
      <div onClick={e => e.stopPropagation()} className="bg-[#FDFCFB] rounded-[14px] flex flex-col w-full overflow-hidden"
           style={{ maxWidth: '900px', height: 'min(90vh, 1000px)', border: '1.5px solid #E7E0D8' }}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[#E7E0D8] flex-shrink-0" style={{ borderBottomWidth: '1.5px' }}>
          <span className="text-[14px] font-semibold text-[#16120E] truncate min-w-0">{title}</span>
          <span className="text-[11px] text-[#9A948E] flex-shrink-0">Read-only</span>
          <button type="button" onClick={onClose} aria-label="Close"
                  className="ml-auto px-3 py-1.5 text-[12px] font-bold text-white bg-[#C8102E] rounded-[8px] border-0 cursor-pointer flex-shrink-0">
            Close
          </button>
        </div>
        {!data && !err && <div className="p-6 text-[13px] text-[#9A948E]">Loading…</div>}
        {err && <div className="p-6 text-[13px] text-[#C8102E]">{err}</div>}
        {data && students.length === 0 && <div className="p-6 text-[13px] text-[#9A948E]">Nobody has used the coach yet.</div>}
        {cur && (
          <>
            <div className="flex gap-2 px-4 py-2 border-b border-[#E7E0D8] flex-wrap flex-shrink-0">
              {students.map((s, i) => (
                <button key={i} type="button" onClick={() => setWho(i)}
                        className="px-3 py-1.5 text-[12px] font-semibold rounded-[8px] cursor-pointer"
                        style={{ border: `1.5px solid ${i === who ? '#C8102E' : '#E7E0D8'}`, color: i === who ? '#C8102E' : '#4A4440', background: '#fff' }}>
                  {s.name} · {s.turns} turn{s.turns === 1 ? '' : 's'}{s.avg_pei != null ? ` · avg ${fmtScore(s.avg_pei)}` : ''}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-3 bg-white">
              {cur.messages.map((m, i) => (
                <div key={i} className={`flex ${m.role === 'student' ? 'justify-end' : 'justify-start'}`}>
                  <div className="max-w-[80%]">
                    <div className="text-[10px] text-[#9A948E] mb-0.5" style={{ textAlign: m.role === 'student' ? 'right' : 'left' }}>
                      {m.role === 'student' ? `${cur.name} · turn ${m.turn}${m.pei != null ? ` · prompting ${fmtScore(m.pei)}` : ' · not scored'}` : 'Coach'}
                      {m.at ? ` · ${new Date(m.at).toLocaleTimeString()}` : ''}
                    </div>
                    <div className={`px-4 py-2.5 rounded-[14px] text-[14px] leading-relaxed ${m.role === 'student' ? 'bg-[#F7F3EE] text-[#16120E]' : 'bg-[#FDFCFB] border border-[#E7E0D8] text-[#16120E]'}`}>
                      {m.role === 'student'
                        ? <div className="whitespace-pre-wrap">{m.content}</div>
                        : <div className="prose-chat"><ReactMarkdown remarkPlugins={[remarkGfm]}>{keepLineBreaks(m.content)}</ReactMarkdown></div>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export default function TeamSubmissionsPanel({ classroomId, challengeId }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [open, setOpen] = useState(null)  // submission id
  const [zipBusy, setZipBusy] = useState(false)
  const [zipErr, setZipErr] = useState('')
  const [onlyUngraded, setOnlyUngraded] = useState(false)
  const [live, setLive] = useState(null)  // { teamId, teamName, n }
  const [chats, setChats] = useState(null)  // { teamId, teamName, n }
  const [busyCell, setBusyCell] = useState(null)
  const [actionMsg, setActionMsg] = useState(null)

  const base = `${API_URL}/classrooms/${classroomId}/challenges/${challengeId}`

  const load = useCallback(async () => {
    try {
      const r = await fetch(`${base}/submissions`, { headers: authHeaders() })
      if (!r.ok) throw new Error(await readApiError(r, 'Could not load submissions'))
      setData(await r.json())
      setErr('')
    } catch (e) {
      setErr(String(e.message || e))
    }
  }, [base])

  useEffect(() => { load() }, [load])
  const close = useCallback(() => setOpen(null), [])

  const downloadAll = async () => {
    setZipBusy(true)
    setZipErr('')
    try { await downloadAuthed(`${base}/submissions-zip`, 'submissions.zip') } catch (e) { setZipErr(String(e.message || e)) } finally { setZipBusy(false) }
  }

  const sessionUrl = (teamId, n) => `${base}/teams/${teamId}/sessions/${n}`

  const endSession = async (t, c) => {
    if (!window.confirm(`End session ${c.session_number} for ${t.name} now? Their document is submitted as it stands and everyone on the team is disconnected.`)) return
    setBusyCell(`${t.id}:${c.session_number}`); setActionMsg(null)
    try {
      const r = await fetch(`${sessionUrl(t.id, c.session_number)}/end`, { method: 'POST', headers: authHeaders() })
      if (!r.ok) throw new Error(await readApiError(r, 'Could not end the session'))
      setActionMsg({ error: false, text: `${t.name}: session ${c.session_number} ended and submitted.` })
      await load()
    } catch (e) {
      setActionMsg({ error: true, text: String(e.message || e) })
    } finally { setBusyCell(null) }
  }

  const reopen = async (t, c) => {
    const graded = c.status === 'graded'
    if (!window.confirm(`Reopen session ${c.session_number} for ${t.name}? The submission is withdrawn and the team can edit again.${graded ? ' Your grade and feedback are cleared, but kept on record: you will see them again when you regrade.' : ''}`)) return
    setBusyCell(`${t.id}:${c.session_number}`); setActionMsg(null)
    const send = (extra) => fetch(`${sessionUrl(t.id, c.session_number)}/reopen`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ discard_grade: graded, ...(extra ? { extra_minutes: extra } : {}) }),
    })
    try {
      let r = await send(null)
      if (r.status === 422) {
        // A timed session past its deadline needs extra time, or it ends again at once.
        const m = window.prompt('This session was timed and its time is up. How many more minutes should the team get?', '15')
        if (m == null) return
        const n = Math.round(Number(m))
        if (!Number.isFinite(n) || n < 1 || n > 600) throw new Error('Enter between 1 and 600 minutes.')
        r = await send(n)
      }
      if (!r.ok) throw new Error(await readApiError(r, 'Could not reopen the session'))
      setActionMsg({ error: false, text: `${t.name}: session ${c.session_number} reopened. Students reload the workspace to continue.` })
      await load()
    } catch (e) {
      setActionMsg({ error: true, text: String(e.message || e) })
    } finally { setBusyCell(null) }
  }

  if (err) return <div style={{ fontSize: '13px', color: '#C8102E', marginTop: '10px' }}>{err}</div>
  if (!data) return <div style={{ fontSize: '13px', color: '#9A948E', marginTop: '10px' }}>Loading submissions…</div>

  const { teams, counts, challenge } = data
  const sessions = challenge.sessions
  const rows = onlyUngraded ? teams.filter(t => t.sessions.some(c => c.status === 'submitted')) : teams
  const btn = { padding: '5px 10px', borderRadius: '7px', border: '1.5px solid #E7E0D8', background: 'transparent', color: '#4A4440', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }

  return (
    <div style={{ marginTop: '10px', padding: '12px', background: '#FBF9F6', borderRadius: '9px', border: '1px solid #F0EBE4' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ fontSize: '12px', color: '#6B6560' }}>
          <b style={{ color: '#16120E' }}>{counts.submitted}</b> submitted · <b style={{ color: '#16120E' }}>{counts.graded}</b> graded
          {' '}across {counts.teams} team{counts.teams === 1 ? '' : 's'}
          {sessions.length > 1 ? ` and ${sessions.length} sessions` : ''}.
          {' '}A team's document is submitted automatically when its session ends.
        </div>
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: '11px', color: '#4A4440', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
            <input type="checkbox" checked={onlyUngraded} onChange={e => setOnlyUngraded(e.target.checked)} />
            Only needs grading
          </label>
          <button type="button" onClick={load} style={btn}>Refresh</button>
          <button type="button" onClick={downloadAll} disabled={zipBusy || counts.submitted === 0}
                  style={{ ...btn, background: '#16120E', color: '#fff', borderColor: '#16120E', opacity: zipBusy || counts.submitted === 0 ? 0.5 : 1 }}>
            {zipBusy ? 'Preparing…' : 'Download all PDFs'}
          </button>
        </div>
      </div>
      {zipErr && <div style={{ fontSize: '12px', color: '#C8102E', marginTop: '6px' }}>{zipErr}</div>}
      {actionMsg && <div role="status" style={{ fontSize: '12px', color: actionMsg.error ? '#C8102E' : '#0D9488', marginTop: '6px' }}>{actionMsg.text}</div>}

      {teams.length === 0 ? (
        <div style={{ fontSize: '13px', color: '#9A948E', marginTop: '10px' }}>No teams yet. Create them under Manage teams.</div>
      ) : rows.length === 0 ? (
        <div style={{ fontSize: '13px', color: '#9A948E', marginTop: '10px' }}>Everything submitted has been graded.</div>
      ) : (
        <div style={{ overflowX: 'auto', marginTop: '10px' }}>
          <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: '0 6px', fontSize: '12px' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: '#9A948E', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.6px' }}>
                <th style={{ padding: '0 10px', fontWeight: 700 }}>Team</th>
                {sessions.map(s => (
                  <th key={s.session_number} style={{ padding: '0 8px', fontWeight: 700, minWidth: '150px' }}>
                    Session {s.session_number}{s.title ? ` · ${s.title}` : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(t => (
                <tr key={t.id} style={{ background: '#fff' }}>
                  <td style={{ padding: '10px', borderRadius: '8px 0 0 8px', border: '1px solid #F0EBE4', borderRight: 'none', verticalAlign: 'top', minWidth: '160px' }}>
                    <div style={{ fontSize: '13px', fontWeight: 700, color: '#16120E' }}>{t.name}</div>
                    <div style={{ fontSize: '11px', color: '#6B6560' }}>{t.members.join(', ') || 'No members'}</div>
                  </td>
                  {t.sessions.map((c, i) => {
                    const st = STATUS[c.status]
                    const s = c.submission
                    const last = i === t.sessions.length - 1
                    return (
                      <td key={c.session_number} style={{ padding: '8px', border: '1px solid #F0EBE4', borderLeft: 'none', borderRight: last ? '1px solid #F0EBE4' : 'none', borderRadius: last ? '0 8px 8px 0' : 0, verticalAlign: 'top' }}>
                        <span style={{ display: 'inline-block', fontSize: '10px', fontWeight: 700, color: st.color, background: st.bg, borderRadius: '20px', padding: '2px 8px' }}>{st.label}</span>
                        {s && (
                          <>
                            <div style={{ marginTop: '6px', display: 'flex', alignItems: 'baseline', gap: '6px' }}>
                              {s.final_score != null
                                ? <span style={{ fontSize: '18px', fontWeight: 700, color: '#16120E' }}>{fmtScore(s.final_score)}</span>
                                : <span style={{ fontSize: '13px', fontWeight: 700, color: '#9A948E' }}>Not graded</span>}
                              <span style={{ fontSize: '11px', color: '#9A948E' }}>prompting {fmtScore(s.ai_score)}</span>
                            </div>
                            <div style={{ fontSize: '11px', color: '#9A948E' }}>{s.word_count} word{s.word_count === 1 ? '' : 's'}{s.has_feedback ? ' · feedback given' : ''}</div>
                            <button type="button" onClick={() => setOpen(s.id)}
                                    style={{ ...btn, marginTop: '6px', borderColor: '#C8102E', color: '#C8102E' }}>
                              {c.status === 'graded' ? 'View / edit grade' : 'Open & grade'}
                            </button>
                            <button type="button" onClick={() => reopen(t, c)} disabled={busyCell === `${t.id}:${c.session_number}`}
                                    style={{ ...btn, marginTop: '6px', marginLeft: '6px' }}>
                              Reopen
                            </button>
                          </>
                        )}
                        {c.status === 'in_progress' && (
                          <div style={{ marginTop: '6px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <button type="button" onClick={() => setLive({ teamId: t.id, teamName: t.name, n: c.session_number })}
                                    style={{ ...btn, borderColor: '#1D4ED8', color: '#1D4ED8' }}>
                              View live document
                            </button>
                            <button type="button" onClick={() => endSession(t, c)} disabled={busyCell === `${t.id}:${c.session_number}`}
                                    style={btn}>
                              End &amp; submit
                            </button>
                          </div>
                        )}
                        {data.coach_transcripts_enabled && c.status !== 'not_started' && (
                          <button type="button" onClick={() => setChats({ teamId: t.id, teamName: t.name, n: c.session_number })}
                                  style={{ ...btn, marginTop: '6px', display: 'block' }}>
                            Coach chats
                          </button>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {live && (
        <LiveDocumentModal url={`${sessionUrl(live.teamId, live.n)}/document`} title={`${live.teamName} · Session ${live.n} (live)`}
                           onClose={() => setLive(null)} />
      )}

      {chats && (
        <CoachChatsModal url={`${sessionUrl(chats.teamId, chats.n)}/coach`} title={`${chats.teamName} · Session ${chats.n} · coach chats`}
                         onClose={() => setChats(null)} />
      )}

      {open && (
        <SubmissionModal
          loadUrl={`${base}/submissions/${open}`}
          pdfUrl={`${base}/submissions/${open}/pdf`}
          onClose={close}
          aside={(d, setD) => (
            <GradeForm key={d.id} data={d} setData={setD} gradeUrl={`${base}/submissions/${open}/grade`} onSaved={load} />
          )}
        />
      )}
    </div>
  )
}
