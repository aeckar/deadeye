import { topLevel } from '@/lang/rust/expression'
import { OPERAND_KINDS } from '@/lang/rust/extract_target'
import { Edits, Line } from '@/lang/rust/line'
import { KeyContext, KeyEdit } from '@/schema/key_edits'
import { closeOf, openBefore } from '@/utils/brackets'
import { isInText } from '@/utils/bracket_keys'

/**
 * Moves the cursor past the closing bracket when `.` is typed where another item is expected.
 *
 * If a call already follows, it is moved to the line after the new one.
 *
 * Typing `.` again reverts this and inserts `..`, which may be used in patterns.
 */
export function callAfterList(ctx: KeyContext): KeyEdit | undefined {
    if (ctx.keyIn !== '.' || isInText(ctx)) {
        return undefined
    }
    const line = Line.newInstance(ctx)
    const { tokens, cursor, cursorIdx: close } = line
    const open = openBefore(tokens, close)
    if (
        line.kindAt(close - 1) !== 'COMMA' ||
        !['OPEN_PAREN', 'OPEN_BRAC'].includes(line.kindAt(open) ?? '') ||
        closeOf(tokens, open) !== close ||
        ctx.scopesAt(cursor).some(e => ['fnParams', 'macroRules', 'procMacro'].includes(e.kind))
    ) {
        return undefined
    }
    const edits = Edits.newInstance(cursor)
    if (ctx.isRepeated) {
        const range = ctx.text[cursor - 1] === ',' ? ' ..' : '..'
        return edits.replace(cursor, cursor, range, true).finish({ skipsKey: true })
    }
    const { begin: closeBegin } = tokens[close]
    const isVertical = line.endsLine(open)
    if (isVertical) {
        const text = line.newLine(line.indentAt(closeBegin))
        edits.replace(tokens[close - 1].end, closeBegin, text, true)
    } else {
        edits.replace(tokens[close - 1].begin, closeBegin, '', true) // leftover comma
    }
    let last = close
    while (line.kindAt(last + 1) === 'QMARK') {
        last += 1
    }
    const { end } = tokens[last]
    const skipped = end - closeBegin
    if (line.kindAt(last + 1) !== 'DOT') {
        return edits.finish({ skipped, isRevertible: true })
    }
    if (line.endsLine(last)) {
        const text = line.newLine(line.indentAt(tokens[last + 1].begin))
        return edits
            .replace(end, end, text, false)
            .finish({ skipped: skipped + text.length, isRevertible: true })
    }

    // Give every call in this line its own
    const first = line.firstInLine(open)
    const dots = isVertical ? [] : dotsBefore()
    const isContinued = isVertical || line.kindAt(first) === 'DOT'
    const indent = line.indentAt(tokens[isVertical ? close : open].begin)
    const text = isContinued ? line.newLine(indent) : line.newInnerLine(indent)
    for (const idx of dots) {
        edits.replace(line.gapBefore(idx), tokens[idx].begin, text)
    }
    edits.replace(end, end, text, false)
    for (const idx of topLevel(tokens, last + 1, tokens.length)) {
        const kind = line.kindAt(idx)!
        if (line.endsLine(idx - 1) || kind === 'SEMICOLON' || kind === 'COMMA') {
            break
        }
        if (kind === 'DOT') {
            edits.replace(line.gapBefore(idx), tokens[idx].begin, text, false)
        }
    }
    return edits.finish({ skipped: skipped + text.length, isRevertible: true })

    /** Returns every `.` before the list in the same line, except for one after a short name. */
    function dotsBefore(): number[] {
        const found: number[] = []
        let idx = open - 1
        while (idx >= first) {
            const kind = line.kindAt(idx)!
            if (kind === 'CLOSE_PAREN' || kind === 'CLOSE_BRAC') {
                idx = openBefore(tokens, idx)
            } else if (kind === 'DOT') {
                found.unshift(idx)
            } else if (!OPERAND_KINDS.has(kind) && kind !== 'PATH_SEP' && kind !== 'BANG') {
                break
            }
            idx -= 1
        }
        if (found[0] === first) {
            found.shift() // already on its own line
        } else if (idx < first && found.length > 0) {
            const width = tokens[found[0]].begin - tokens[first].begin
            if (width <= ctx.indent.length) {
                found.shift()
            }
        }
        return found
    }
}
