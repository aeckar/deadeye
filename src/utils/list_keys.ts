//! Rule for lists with one item per line.
import { Grammar } from '@/schema/grammar'
import { KeyEdit, KeyRule } from '@/schema/key_edits'
import { Token } from '@/schema/syntax'
import { isInText } from '@/utils/bracket_keys'
import { closeOf, openBefore } from '@/utils/brackets'
import { TRIVIA } from '@/utils/constants'
import { Edits, Line, NEW_LINE_KEYS } from '@/utils/line'

/** Keys that either begin the next item or leave the list. */
const LIST_KEYS = ', )]}'

/** Specifies how lists are formatted in a certain language. */
export type ListKeysConfig = {
    readonly grammar: Grammar

    /** Returns true if the given `{` contains items separated by commas. */
    readonly isList: (line: Line, openIdx: number) => boolean

    /** If true, there is a comma after the last item. */
    readonly hasTrailingComma: boolean
}

/**
 * Begins the next line when `,` or two spaces are typed after the last item of a list.
 *
 * A closing bracket, or a space on a blank line, moves the cursor past the end of the list.
 *
 * Only applies to lists that already have one item per line.
 */
export function continueList(cfg: ListKeysConfig): KeyRule {
    return ctx => {
        const { keyIn } = ctx
        if (keyIn === '' || !LIST_KEYS.includes(keyIn) || isInText(ctx)) {
            return undefined
        }
        const line = Line.newInstance(ctx, cfg.grammar)
        const list = List.atCursor(line)
        if (
            !list ||
            (line.kindAt(list.openIdx) === 'OPEN_CURLY' && !cfg.isList(line, list.openIdx))
        ) {
            return undefined
        }
        if (keyIn === ',' || (keyIn === ' ' && list.isAfterSpace)) {
            return list.nextItem()
        }
        if (keyIn === ' ' && !list.isAfterItem) {
            return undefined
        }
        const closer = keyIn === ' ' ? line.textOf(line.cursorIdx) : keyIn
        return list.leave(closer, () => cfg.hasTrailingComma)
    }
}

/** A list where every item begins its own line, and the cursor is after the last one. */
export class List {
    /** The token before the cursor. */
    private readonly prev: Token

    /** If true, there is only whitespace before the cursor in its line. */
    readonly isBlank: boolean

    private constructor(
        private readonly line: Line,

        /** The index of the opening bracket. */
        readonly openIdx: number,
    ) {
        this.prev = line.tokens[line.cursorIdx - 1]
        this.isBlank = line.text.slice(line.begin, line.cursor).trim() === ''
    }

    /** Returns the list that the cursor is at the end of, given the nearest bracket around it. */
    static atCursor(
        line: Line,
        openIdx = openBefore(line.tokens, line.cursorIdx),
    ): List | undefined {
        const { text, tokens, cursor, cursorIdx, firstIdx, end } = line
        return openIdx !== -1 &&
            openIdx < firstIdx &&
            openIdx + 1 < cursorIdx &&
            text.slice(cursor, end).trim() === '' &&
            line.endsLine(openIdx) &&
            closeOf(tokens, openIdx) === cursorIdx
            ? new this(line, openIdx)
            : undefined
    }

    /** If true, there is a single space between the cursor and the item before it. */
    get isAfterSpace(): boolean {
        const { text, cursor, grammar } = this.line
        const { kind, end } = this.prev
        return (
            text.slice(end, cursor) === ' ' &&
            (grammar.operandKinds.has(kind) || grammar.itemEndKinds.has(kind))
        )
    }

    /** If true, the previous line completes an item, ignoring comments. */
    get isAfterItem(): boolean {
        const { tokens, cursorIdx } = this.line
        let idx = cursorIdx - 1
        while (idx > this.openIdx && (TRIVIA as readonly string[]).includes(tokens[idx].kind)) {
            idx -= 1
        }
        return this.isBlank && ['COMMA', 'CLOSE_CURLY'].includes(this.line.kindAt(idx) ?? '')
    }

    /** Where the last item ends, which leaves out the first of two spaces. */
    get itemEnd(): number {
        return this.line.keyIn === ' ' ? this.prev.end : this.line.cursor
    }

    /** Adds a comma and begins the next line, unless the last item may be unfinished. */
    nextItem(): KeyEdit | undefined {
        const { line, openIdx } = this
        const { tokens, cursor, cursorIdx, keyIn } = line
        if (this.isBlank || line.kindAt(cursorIdx - 1) === 'COMMA') {
            return undefined
        }
        const items = line.itemsIn(openIdx, cursorIdx)
        if (
            items.slice(1).some(([e]) => !line.endsLine(e - 1)) || // already more than one per line
            line.grammar.isUnclosed(tokens, ...items.at(-1)!)
        ) {
            return undefined
        }
        const indent = line.indentAt(tokens[openIdx + 1].begin)
        // a space is often typed after a comma, but after two spaces it is meant to end the list
        const skipsNext = keyIn === ' ' ? '\n' : NEW_LINE_KEYS
        return Edits.newInstance(cursor)
            .replace(this.itemEnd, cursor, ',' + line.newLine(indent), true)
            .finish({ skipsKey: true, skipsNext })
    }

    /**
     * Moves the cursor past the bracket that ends the list, if it is the given one.
     *
     * Adds a trailing comma if one is allowed after the item that begins at a given index.
     */
    leave(closer: string, allowsComma: (itemStartIdx: number) => boolean): KeyEdit | undefined {
        const { line, openIdx, prev, isBlank } = this
        const { text, tokens, cursor, cursorIdx } = line
        const { begin } = tokens[cursorIdx]
        const indent = line.indentAt(begin)
        const lineBegin = text.lastIndexOf('\n', begin - 1) + 1
        if (text[begin] !== closer || begin - indent.length !== lineBegin) {
            return undefined
        }
        const [itemStartIdx] = line.itemsIn(openIdx, cursorIdx).at(-1)!
        const needsComma = itemStartIdx < cursorIdx && !isBlank && allowsComma(itemStartIdx)
        return Edits.newInstance(cursor)
            .replace(prev.end, begin, (needsComma ? ',' : '') + line.newLine(indent), true)
            .finish({ skipsKey: true, skipped: 1 }) // move past the bracket
    }
}
