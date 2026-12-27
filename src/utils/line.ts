//! Utilities shared by rules that edit the line at the cursor.
import { Grammar } from '@/schema/grammar'
import { KeyContext, KeyEdit, LineEdit } from '@/schema/key_edits'
import { Token, UnknownTokenKind } from '@/schema/syntax'

/** Keys that are ignored if typed directly after a new line is added. */
export const NEW_LINE_KEYS = ' \n'

/** What may follow the cursor: closing brackets and quotes, separators, and the start of a block. */
export const REST = /^[)\]}"';,{\s]*$/

/** Collects edits while keeping track of where they move the cursor. */
export class Edits {
    private readonly edits: LineEdit[] = []
    private pos: number

    private constructor(private readonly cursor: number) {
        this.pos = cursor
    }

    static newInstance(cursor: number): Edits {
        return new this(cursor)
    }

    /** By default, text inserted at the cursor is put after it. */
    replace(begin: number, end: number, text: string, isBeforeCursor = begin < this.cursor): this {
        this.edits.push({ begin, end, text })
        if (isBeforeCursor) {
            this.pos += text.length - (Math.min(end, this.cursor) - begin)
        }
        return this
    }

    /** Returns where the given offset is moved by the edits so far. */
    moved(offset: number): number {
        return this.edits
            .filter(e => e.end <= offset)
            .reduce((pos, { begin, end, text }) => pos + text.length - (end - begin), offset)
    }

    /** The cursor may be given if it does not only move because of the edits. */
    finish(flags: Partial<KeyEdit> & { skipped?: number } = {}): KeyEdit {
        const { skipped = 0, skipsKey = false, ...rest } = flags
        const edits: LineEdit[] = []
        for (const edit of this.edits.sort(byPosition)) {
            const last = edits.at(-1)
            if (last?.end === edit.begin) {
                const text = last.text + edit.text
                edits[edits.length - 1] = { begin: last.begin, end: edit.end, text }
            } else {
                edits.push(edit)
            }
        }
        return {
            edits,
            cursor: this.pos + skipped,
            skipsKey,
            ...rest,
        }

        function byPosition(a: LineEdit, b: LineEdit): number {
            return a.begin === b.begin ? a.end - b.end : a.begin - b.begin
        }
    }
}

/** The line containing the cursor, and the tokens in it. */
export class Line {
    readonly text: string
    readonly tokens: readonly Token[]
    readonly cursor: number
    readonly keyIn: string

    /** The maximum length of a line, or `null` if there is none. */
    readonly limit: number | null

    /** Offsets of the line, excluding the line separator. */
    readonly begin: number
    readonly end: number

    /** The index of the first token that begins in this line. */
    readonly firstIdx: number

    /** The index after the last token that begins in this line. */
    readonly lastIdx: number

    /** The index after the last token that begins before the cursor. */
    readonly cursorIdx: number

    /** The leading whitespace. */
    readonly indent: string

    /** A single level of indentation. */
    readonly innerIndent: string

    /** The number of characters by which the key makes this line longer. */
    readonly keyWidth: number

    private readonly eol: string
    private readonly scopesAt: KeyContext['scopesAt']

    protected constructor(
        ctx: KeyContext,
        private readonly grammar: Grammar,
    ) {
        const { text, tokens, cursor, keyIn, limit } = ctx
        this.text = text
        this.tokens = tokens
        this.cursor = cursor
        this.keyIn = keyIn
        this.limit = limit
        this.eol = ctx.eol
        this.scopesAt = ctx.scopesAt
        this.innerIndent = ctx.indent
        this.begin = text.lastIndexOf('\n', cursor - 1) + 1
        const end = text.indexOf('\n', cursor)
        this.end = end === -1 ? text.length : end
        if (text[this.end - 1] === '\r' && this.end > cursor) {
            this.end -= 1
        }
        this.firstIdx = Token.indexFrom(tokens, this.begin)
        this.lastIdx = Token.indexFrom(tokens, this.end)
        this.cursorIdx = Token.indexFrom(tokens, cursor)
        this.indent = this.indentAt(cursor)
        const isTypedOver = keyIn === text[cursor] && REST.test(keyIn) && keyIn !== '{'
        this.keyWidth = isTypedOver || keyIn === ' ' ? 0 : 1
    }

    static newInstance(ctx: KeyContext, grammar: Grammar): Line {
        return new this(ctx, grammar)
    }

    get isTooLong(): boolean {
        return this.limit !== null && this.length > this.limit
    }

    /** The length of this line after the key is inserted, excluding a trailing space. */
    get length(): number {
        const text = this.text.slice(this.begin, this.end)
        return (this.keyIn === ' ' ? text.trimEnd() : text).length + this.keyWidth
    }

    /** Returns the text of the line break and indentation for a new line. */
    newLine(indent = this.indent): string {
        return this.eol + indent
    }

    /** Returns the text of the line break and indentation for a new line, one level deeper. */
    newInnerLine(indent = this.indent): string {
        return this.newLine(indent + this.innerIndent)
    }

    /** Returns the leading whitespace of the line at the given offset. */
    indentAt(offset: number): string {
        const begin = this.text.lastIndexOf('\n', offset - 1) + 1
        let end = begin
        while (this.text[end] === ' ' || this.text[end] === '\t') {
            end += 1
        }
        return this.text.slice(begin, end)
    }

    /** Returns the end of the previous token, which is where the whitespace before this one begins. */
    gapBefore(idx: number): number {
        return this.tokens[idx - 1]?.end ?? 0
    }

    /** Returns the index of the first token in the line of the given one. */
    firstInLine(idx: number): number {
        const { begin } = this.tokens[idx]
        return Token.indexFrom(this.tokens, this.text.lastIndexOf('\n', begin - 1) + 1)
    }

    kindAt(idx: number): UnknownTokenKind | undefined {
        return this.tokens[idx]?.kind
    }

    textOf(idx: number): string {
        const tok = this.tokens[idx]
        return tok ? this.text.slice(tok.begin, tok.end) : ''
    }

    /** Returns the kind of block opened by the given `{`. */
    blockScope(openIdx: number): string | undefined {
        const { end } = this.tokens[openIdx]
        return this.scopesAt(end).find(e => e.begin === end)?.kind
    }

    /** Returns true if there is a line break directly after the given token. */
    endsLine(idx: number): boolean {
        const next = this.tokens[idx + 1]
        return this.text.slice(this.tokens[idx].end, next?.begin).includes('\n')
    }

    /**
     * Returns the indices of every token that is not nested.
     *
     * @see {@link Grammar.topLevel}
     */
    topLevel(startIdx: number, endIdx: number): number[] {
        return this.grammar.topLevel(this.tokens, startIdx, endIdx)
    }

    /** Returns the indices of the first token and after the last token for each item in a list. */
    itemsIn(openIdx: number, endIdx: number): [number, number][] {
        const items: [number, number][] = []
        let startIdx = openIdx + 1
        for (const idx of this.topLevel(startIdx, endIdx)) {
            if (this.kindAt(idx) === 'COMMA') {
                items.push([startIdx, idx])
                startIdx = idx + 1
            }
        }
        items.push([startIdx, endIdx])
        return items
    }

    /** Returns true if these are the arguments or parameters of a function, instead of a tuple. */
    isCall(openIdx: number): boolean {
        const prev = this.tokens[openIdx - 1]
        return (
            this.kindAt(openIdx) === 'OPEN_PAREN' &&
            prev !== undefined &&
            (this.grammar.operandKinds.has(prev.kind) || this.grammar.angleDepth(prev) < 0)
        )
    }
}
