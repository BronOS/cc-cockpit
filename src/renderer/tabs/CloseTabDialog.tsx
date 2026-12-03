import { useEffect, useId, useRef, useState } from 'react'
import { ApprovalDialog } from '../notices/ApprovalDialog'
import { StatusDot } from '../status/StatusDot'
import { CommandGlyph, FileGlyph, PageGlyph, ShellGlyph } from '../window-icons'
import { closeButtonText, closeQuestionText, closeQuestionTitle, type CloseMember, type CloseQuestion } from './close-confirm'

/**
 * A member's mark as the strip and the ▾ list draw it: a Claude member's status dot, else its kind's
 * glyph (none for a Claude member with no status yet). Every mark sits in the same 14px box, the
 * glyphs' size, so every name in the list starts at the same place: a dot alone is narrower.
 */
const MARK_BOX: React.CSSProperties = { display: 'inline-flex', width: 14, justifyContent: 'center', alignItems: 'center' }
function MemberMark(props: { member: CloseMember }): React.JSX.Element {
  const m = props.member
  const glyph = m.status ? (
    <StatusDot status={m.status} />
  ) : m.mark === 'shell' ? (
    <ShellGlyph size={14} className="tab-kind" />
  ) : m.mark === 'command' ? (
    <CommandGlyph size={14} className="tab-kind" />
  ) : m.mark === 'page' ? (
    <PageGlyph size={14} className="tab-kind" />
  ) : m.mark === 'file' ? (
    <FileGlyph size={14} className="tab-kind" />
  ) : null
  return (
    <span className="confirm-mark" aria-hidden="true" style={MARK_BOX}>
      {glyph}
    </span>
  )
}

function MemberRow(props: { member: CloseMember }): React.JSX.Element {
  const m = props.member
  return (
    <li data-tab-id={m.tabId}>
      <MemberMark member={m} /> {m.title} <span className="confirm-state">{m.state}</span>
    </li>
  )
}

/** A tab group's split member's panes, nested one mark's width in under its ◫ row. */
const SPLIT_PANES: React.CSSProperties = { margin: 0, paddingLeft: 18 }

/**
 * A group close's member list: every tab with its dot and its state in words, as the strip's ▾ list
 * shows them, so the person sees what each close ends before the one click that ends them all; a tab
 * group's split member is one ◫ row with its panes indented under it.
 *
 * `last`: nothing follows the list before the buttons (no sentence, no check box), so it keeps the
 * gap the check box's margin gives the single-tab dialog; else the list would touch the buttons.
 */
function MemberList(props: { question: CloseQuestion; last?: boolean }): React.JSX.Element | null {
  const group = props.question.group
  if (!group) return null
  // Runs of panes of one split member (a member's panes are one block in the order).
  const runs: Array<{ split?: { id: string; label: string }; members: CloseMember[] }> = []
  for (const m of group.members) {
    const last = runs.at(-1)
    if (m.split && last?.split?.id === m.split.id) last.members.push(m)
    else runs.push({ ...(m.split ? { split: m.split } : {}), members: [m] })
  }
  return (
    <ul className="confirm-list" data-testid="close-group-members" {...(props.last ? { style: { marginBottom: 16 } } : {})}>
      {runs.map((run) =>
        run.split ? (
          <li key={run.split.id} data-member-split={run.split.id}>
            <span className="confirm-mark" aria-hidden="true" style={MARK_BOX}>
              ◫
            </span>{' '}
            {run.split.label}
            <ul className="confirm-list" style={SPLIT_PANES}>
              {run.members.map((m) => (
                <MemberRow key={m.tabId} member={m} />
              ))}
            </ul>
          </li>
        ) : (
          <MemberRow key={run.members[0]!.tabId} member={run.members[0]!} />
        )
      )}
    </ul>
  )
}

/**
 * "Close <tab>?" before a user's close of a tab that is still running, or of a page tab with unsaved
 * changes in any view (close-confirm.ts decides when; server mode's browsers ask the latter with
 * CloseTabApproval instead). A modal of the renderer's own, like the palette: TabsPane makes the strip and the zones
 * inert while it is shown and its key handler runs no command meanwhile, so no key typed here can
 * reach a terminal (where a stray Enter or y could answer a Claude permission prompt).
 *
 * Cancel has the focus, so Enter alone keeps the tab (the safe answer); Tab to Close, then Enter,
 * or a click, closes it. Esc and a click outside cancel. "Don't ask again" turns the setting off
 * together with Close (closeAnswer).
 */
export function CloseTabDialog(props: {
  question: CloseQuestion
  onAnswer: (choice: 'close' | 'cancel', dontAskAgain: boolean) => void
  /** Offer "Don't ask again" (default): the setting is the owner's, so a guest's dialog has none. */
  offerDontAsk?: boolean
}): React.JSX.Element {
  const [dontAsk, setDontAsk] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const textId = useId()
  const text = closeQuestionText(props.question)

  // Take the keyboard from the terminal behind (it is inert now, but it held the focus).
  useEffect(() => cancel.current?.focus(), [])

  // Answer once: a click and the key that follows it (or Esc on a pressed button) can both land.
  const answered = useRef(false)
  const answer = (choice: 'close' | 'cancel'): void => {
    if (answered.current) return
    answered.current = true
    props.onAnswer(choice, dontAsk)
  }

  return (
    <div className="confirm-backdrop" onMouseDown={() => answer('cancel')}>
      <div
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={text !== '' ? textId : undefined}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            answer('cancel')
          }
        }}
      >
        <h2 id={titleId} className="confirm-title">
          {closeQuestionTitle(props.question)}
        </h2>
        <MemberList question={props.question} last={text === ''} />
        {/* A group's sentence names what the close would lose (busy Claude members, unsaved pages): it
            is empty when nothing is, the list then says it all. */}
        {text !== '' && (
          <p id={textId} className={props.question.group ? 'confirm-warn' : undefined}>
            {text}
          </p>
        )}
        {/* The setting is about running processes; unsaved text always asks (close-confirm.ts). A group or
            split close always asks, so it never offers "Don't ask again". */}
        {props.offerDontAsk !== false && !props.question.unsaved && !props.question.group && (
          <label className="confirm-check">
            <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
            {" Don't ask again"}
          </label>
        )}
        <div className="confirm-buttons">
          <button type="button" ref={cancel} onClick={() => answer('cancel')}>
            Cancel
          </button>
          <button type="button" className="confirm-danger" onClick={() => answer('close')}>
            {closeButtonText(props.question)}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * The unsaved-changes ask in server mode's browsers (design-editor.md §1: an ApprovalDialog there):
 * every signed-in device is the owner and may be typing to Claude when it shows, so the discard is
 * never the default, is not reached by typing, and is live only after a second (ApprovalDialog).
 */
export function CloseTabApproval(props: { question: CloseQuestion; onAnswer: (choice: 'close' | 'cancel') => void }): React.JSX.Element {
  const text = closeQuestionText(props.question)
  return (
    <ApprovalDialog
      title={<>{closeQuestionTitle(props.question)}</>}
      allowLabel={closeButtonText(props.question)}
      denyLabel="Cancel"
      onAnswer={(allow) => props.onAnswer(allow ? 'close' : 'cancel')}
    >
      <MemberList question={props.question} />
      {text !== '' && <p>{text}</p>}
    </ApprovalDialog>
  )
}
