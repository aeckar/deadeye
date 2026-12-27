import rustGrammar from '@/lang/rust/grammar'
import { RustLine } from '@/lang/rust/line'
import { KeyContext, KeyEdit } from '@/schema/key_edits'
import { closeOf, openBefore } from '@/utils/brackets'
import { isInText } from '@/utils/bracket_keys'
import { Edits } from '@/utils/line'

/**
 * Moves the cursor past the closing bracket when `.` is typed where another item is expected,
 * or where the first argument of a call is.
 *
 * If a call already follows, it is moved to the line after the new one.
 *
 * Typing `.` again reverts this and inserts `..`, which may be a range or used in patterns.
 */
export function callAfterList(ctx: KeyContext): KeyEdit | undefined {
    if (ctx.keyIn !== '.' || isInText(ctx)) {
        return undefined
    }
    const line = RustLine.newInstance(ctx)
    const { tokens, cursor, cursorIdx: closeIdx } = line
    const openIdx = openBefore(tokens, closeIdx)
    const isEmpty = openIdx === closeIdx - 1
    if (
        !(isEmpty ? line.isCall(openIdx) : line.kindAt(closeIdx - 1) === 'COMMA') ||
        !['OPEN_PAREN', 'OPEN_BRAC'].includes(line.kindAt(openIdx) ?? '') ||
        closeOf(tokens, openIdx) !== closeIdx ||
        ctx.scopesAt(cursor).some(e => ['fnParams', 'macroRules', 'procMacro'].includes(e.kind))
    ) {
        return undefined
    }
    const edits = Edits.newInstance(cursor)
    if (ctx.isRepeated) {
        const range = ctx.text[cursor - 1] === ',' ? ' ..' : '..'
        return edits.replace(cursor, cursor, range, true).finish({ skipsKey: true })
    }
    const { begin: closeBegin } = tokens[closeIdx]
    const isVertical = !isEmpty && line.endsLine(openIdx)
    if (isEmpty) {
        edits.replace(tokens[openIdx].end, closeBegin, '', true) // blank line, if any
    } else if (isVertical) {
        const text = line.newLine(line.indentAt(closeBegin))
        edits.replace(tokens[closeIdx - 1].end, closeBegin, text, true)
    } else {
        edits.replace(tokens[closeIdx - 1].begin, closeBegin, '', true) // leftover comma
    }
    let lastIdx = closeIdx
    while (line.kindAt(lastIdx + 1) === 'QMARK') {
        lastIdx += 1
    }
    const { end } = tokens[lastIdx]
    const skipped = end - closeBegin
    if (line.kindAt(lastIdx + 1) !== 'DOT') {
        return edits.finish({ skipped, isRevertible: true })
    }
    if (line.endsLine(lastIdx)) {
        const text = line.newLine(line.indentAt(tokens[lastIdx + 1].begin))
        return edits
            .replace(end, end, text, false)
            .finish({ skipped: skipped + text.length, isRevertible: true })
    }

    // Give every call in this line its own
    const firstIdx = line.firstInLine(openIdx)
    const dots = isVertical ? [] : dotsBefore()
    const isContinued = isVertical || line.kindAt(firstIdx) === 'DOT'
    const indent = line.indentAt(tokens[isVertical ? closeIdx : openIdx].begin)
    const text = isContinued ? line.newLine(indent) : line.newInnerLine(indent)
    for (const idx of dots) {
        edits.replace(line.gapBefore(idx), tokens[idx].begin, text)
    }
    edits.replace(end, end, text, false)
    for (const idx of line.topLevel(lastIdx + 1, tokens.length)) {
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
        let idx = openIdx - 1
        while (idx >= firstIdx) {
            const kind = line.kindAt(idx)!
            if (kind === 'CLOSE_PAREN' || kind === 'CLOSE_BRAC') {
                idx = openBefore(tokens, idx)
            } else if (kind === 'DOT') {
                found.unshift(idx)
            } else if (
                !rustGrammar.operandKinds.has(kind) &&
                kind !== 'PATH_SEP' &&
                kind !== 'BANG'
            ) {
                break
            }
            idx -= 1
        }
        if (found[0] === firstIdx) {
            found.shift() // already on its own line
        } else if (idx < firstIdx && found.length > 0) {
            const width = tokens[found[0]].begin - tokens[firstIdx].begin
            if (width <= ctx.indent.length) {
                found.shift()
            }
        }
        return found
    }
}
