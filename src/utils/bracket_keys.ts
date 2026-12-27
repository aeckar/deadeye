//! Rules for keys that behave the same way in any language with brackets.
import { KeyContext, KeyEdit, KeyRule } from '@/schema/key_edits'
import { Token } from '@/schema/syntax'
import { closeOf, isOpen, openBefore } from '@/utils/brackets'

const OPENERS = '([{'
const CLOSERS = ')]}'
const QUOTES = '"\''

/** Brackets are only closed before one of these, or whitespace. Same as in the editor. */
const CLOSE_BEFORE = /^(?:[\s;:.,=})\]>]|$)/

/** Applied after the rules of the current language. */
export const bracketRules: readonly KeyRule[] = [typeOver, expandPair, closePair]

/** Moves the cursor past a closing bracket or quote if another one is not needed. */
export function typeOver(ctx: KeyContext): KeyEdit | undefined {
    const { text, tokens, cursor, keyIn } = ctx
    if (QUOTES.includes(keyIn)) {
        if (text[cursor] !== keyIn) {
            return undefined
        }
        const tok = tokens[Token.indexFrom(tokens, cursor) - 1]
        const slashes = /\\*$/.exec(text.slice(tok?.begin ?? 0, cursor))![0]
        const isAtEnd = tok?.end === cursor + 1 && !tok.isUnknown && slashes.length % 2 === 0
        return isAtEnd ? { edits: [], cursor: cursor + 1, skipsKey: true } : undefined
    }
    if (!CLOSERS.includes(keyIn) || isInText(ctx)) {
        return undefined
    }
    const idx = Token.indexFrom(tokens, cursor)
    const close = tokens[idx]
    if (!close || text.slice(close.begin, close.end) !== keyIn || !isClosed(tokens, idx)) {
        return undefined
    }
    const gap = text.slice(cursor, close.begin)
    const lineBegin = text.lastIndexOf('\n', cursor - 1) + 1
    if (gap.includes('\n') && text.slice(lineBegin, cursor).trim() === '' && lineBegin > 0) {
        const begin = text.lastIndexOf('\n', close.begin) + 1
        return {
            edits: [{ begin: lineBegin, end: begin, text: '' }], // blank lines
            cursor: close.end - (begin - lineBegin),
            skipsKey: true,
        }
    }
    // a space was already added when the bracket was opened
    const isPadded = gap === ' ' && text[cursor - 1] === ' '
    return {
        edits: isPadded ? [{ begin: cursor, end: close.begin, text: '' }] : [],
        cursor: isPadded ? cursor + 1 : close.end,
        skipsKey: true,
        isMinor: true,
    }
}

/**
 * Puts the closing bracket on its own line when a space is typed between empty brackets.
 *
 * Curly braces first need a space on both sides, since these may also be used on a single line.
 */
export function expandPair(ctx: KeyContext): KeyEdit | undefined {
    const { text, tokens, cursor, keyIn, eol, indent } = ctx
    if (keyIn !== ' ') {
        return undefined
    }
    const opener = text.slice(0, cursor).trimEnd().slice(-1)
    if (opener === '' || !OPENERS.includes(opener)) {
        return undefined
    }
    const idx = Token.indexFrom(tokens, cursor)
    const open = tokens[idx - 1]
    if (!isOpen(open) || open.end > cursor || closeOf(tokens, idx - 1, idx + 1) !== idx) {
        return undefined
    }
    const close = tokens[idx]
    const gap = text.slice(open.end, close.begin)
    if (gap.includes('\n')) {
        return undefined
    }
    if (gap === '' && text[open.begin] === '{') {
        return {
            edits: [{ begin: cursor, end: cursor, text: '  ' }],
            cursor: cursor + 1,
            skipsKey: true,
            isMinor: true,
        }
    }
    const lineBegin = text.lastIndexOf('\n', open.begin) + 1
    const lineIndent = /^[ \t]*/.exec(text.slice(lineBegin, open.begin))![0]
    const inner = eol + lineIndent + indent
    return {
        edits: [{ begin: open.end, end: close.begin, text: inner + eol + lineIndent }],
        cursor: open.end + inner.length,
        skipsKey: true,
    }
}

/**
 * Closes a bracket or quote that is typed after another edit is made by the same key.
 *
 * The editor does not do this itself, since the line was just changed.
 */
export function closePair(ctx: KeyContext): KeyEdit | undefined {
    const { text, cursor, keyIn, isEdited } = ctx
    if (
        !isEdited ||
        !(OPENERS + '"').includes(keyIn) ||
        !CLOSE_BEFORE.test(text.slice(cursor, cursor + 1)) ||
        isInText(ctx)
    ) {
        return undefined
    }
    const pair = keyIn + (CLOSERS[OPENERS.indexOf(keyIn)] ?? keyIn)
    return {
        edits: [{ begin: cursor, end: cursor, text: pair }],
        cursor: cursor + 1,
        skipsKey: true,
        isMinor: true,
    }
}

/** Returns true if the cursor is inside of a literal, comment, or unfinished token. */
export function isInText({ tokens, cursor }: KeyContext): boolean {
    const tok = tokens[Token.indexFrom(tokens, cursor) - 1]
    if (!tok) {
        return false
    }
    return tok.end > cursor || (tok.end === cursor && tok.kind === ('LINE_COMMENT' as string))
}

/** Returns true if every bracket of the same type around the given closing bracket has a match. */
function isClosed(tokens: readonly Token[], closeIdx: number): boolean {
    const hash = ~tokens[closeIdx].bracketHash
    let openIdx = openBefore(tokens, closeIdx)
    if (tokens[openIdx]?.bracketHash !== hash) {
        return false // belongs to another bracket
    }
    for (; openIdx !== -1; openIdx = openBefore(tokens, openIdx)) {
        const { bracketHash, kind }: { bracketHash: number; kind: string } = tokens[openIdx]
        if (bracketHash !== hash && kind === 'OPEN_CURLY') {
            return true // begins another statement
        }
        if (closeOf(tokens, openIdx) === -1) {
            return false
        }
    }
    return true
}
