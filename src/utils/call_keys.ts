//! Rule for calls that are typed inside of a list, but belong after it.
import { Grammar } from '@/schema/grammar'
import { KeyContext, KeyEdit, KeyRule } from '@/schema/key_edits'
import { UnknownTokenKind } from '@/schema/syntax'
import { isInText } from '@/utils/bracket_keys'
import { closeOf, openBefore } from '@/utils/brackets'
import { Edits, Line } from '@/utils/line'

/** Specifies how methods are called in a certain language. */
export type CallKeysConfig = {
    readonly grammar: Grammar

    /** The operator that begins with `..`, if there is one that may be used as an item. */
    readonly range?: string

    /** Scopes where `.` is typed as usual. */
    readonly excludedScopes?: readonly string[]

    /** Operators that may come between a call and the next one. */
    readonly postfixKinds?: readonly UnknownTokenKind[]

    /** Tokens that may be part of the name of a function, besides operands. */
    readonly nameKinds?: readonly UnknownTokenKind[]
}

/**
 * Moves the cursor past the closing bracket when `.` is typed where another item is expected,
 * or where the first argument of a call is.
 *
 * If a call already follows, it is moved to the line after the new one. The new one also begins
 * a line if it continues a chain with one call per line.
 *
 * Typing `.` again reverts this and inserts the range operator, if the language has one.
 */
export function callAfterList(cfg: CallKeysConfig): KeyRule {
    return ctx => moveCall(ctx, cfg)
}

function moveCall(ctx: KeyContext, cfg: CallKeysConfig): KeyEdit | undefined {
    const { grammar, range, excludedScopes = [], postfixKinds = [], nameKinds = [] } = cfg
    if (ctx.keyIn !== '.' || isInText(ctx)) {
        return undefined
    }
    const line = Line.newInstance(ctx, grammar)
    const { tokens, cursor, cursorIdx: closeIdx } = line
    const openIdx = openBefore(tokens, closeIdx)
    const isEmpty = openIdx === closeIdx - 1
    if (
        !(isEmpty ? line.isCall(openIdx) : line.kindAt(closeIdx - 1) === 'COMMA') ||
        !['OPEN_PAREN', 'OPEN_BRAC'].includes(line.kindAt(openIdx) ?? '') ||
        closeOf(tokens, openIdx) !== closeIdx ||
        ctx.scopesAt(cursor).some(e => excludedScopes.includes(e.kind))
    ) {
        return undefined
    }
    const edits = Edits.newInstance(cursor)
    const isRevertible = range !== undefined
    if (ctx.isRepeated && isRevertible) {
        const text = ctx.text[cursor - 1] === ',' ? ' ' + range : range
        return edits.replace(cursor, cursor, text, true).finish({ skipsKey: true })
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
    while (postfixKinds.includes(line.kindAt(lastIdx + 1) ?? 'UNKNOWN')) {
        lastIdx += 1
    }
    const { end } = tokens[lastIdx]
    const skipped = end - closeBegin
    const firstIdx = line.firstInLine(openIdx)
    const isInChain = line.kindAt(firstIdx) === 'DOT' && openBefore(tokens, openIdx) < firstIdx
    if (line.kindAt(lastIdx + 1) !== 'DOT') {
        const text = isInChain ? line.newLine(line.indentAt(tokens[openIdx].begin)) : ''
        return edits
            .replace(end, end, text, false)
            .finish({ skipped: skipped + text.length, isRevertible })
    }
    if (line.endsLine(lastIdx)) {
        const text = line.newLine(line.indentAt(tokens[lastIdx + 1].begin))
        return edits
            .replace(end, end, text, false)
            .finish({ skipped: skipped + text.length, isRevertible })
    }

    // Give every call in this line its own
    const dots = isVertical ? [] : dotsBefore()
    const isContinued = isVertical || isInChain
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
    return edits.finish({ skipped: skipped + text.length, isRevertible })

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
            } else if (!grammar.operandKinds.has(kind) && !nameKinds.includes(kind)) {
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
