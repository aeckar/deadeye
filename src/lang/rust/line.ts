//! Utilities shared by rules that edit the line at the cursor.
import { topLevel } from '@/lang/rust/expression'
import { OPERAND_KINDS } from '@/lang/rust/extract_target'
import { KeyContext, KeyEdit, LineEdit } from '@/schema/key_edits'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { openBefore } from '@/utils/brackets'

/** Multiplied by the limit to get the maximum width of arguments and chains on a single line. */
const SHORT_RATIO = 0.6

/** Arrays are only given one item per line if any is wider than this. */
const SHORT_ITEM_WIDTH = 10

/** Keys that are ignored if typed directly after a new line is added. */
export const NEW_LINE_KEYS = ' \n'

/** What may follow the cursor: closing brackets and quotes, separators, and the start of a block. */
export const REST = /^[)\]}"';,{\s]*$/

export const STRING_KINDS: ReadonlySet<UnknownTokenKind> = new Set(['STRING', 'BYTE_STRING'])

/** The only tokens in expressions that Rustfmt may put on the same line in a list. */
const SIMPLE_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'ID',
    'META_ID',
    'RAW_IDENT',
    'SELF',
    'TRUE',
    'FALSE',
    'INTEGER',
    'FLOAT',
    'CHAR',
    'BYTE_CHAR',
    'STRING',
    'BYTE_STRING',
    'RAW_STRING',
    'RAW_BYTE_STRING',
    'AND',
    'ASTERISK',
    'MINUS',
    'BANG',
    'MUT',
    'DOT',
    'QMARK',
    'AS',
])

/** The index of the argument containing the format string, by macro. */
export const FORMAT_MACROS: ReadonlyMap<string, number> = new Map([
    ...[
        'eprint',
        'eprintln',
        'format',
        'format_args',
        'print',
        'println',
        'panic',
        'unreachable',
        'todo',
        'unimplemented',
        'debug',
        'error',
        'info',
        'trace',
        'warn',
    ].map(e => [e, 0] as const),
    ...['assert', 'debug_assert', 'write', 'writeln', 'log'].map(e => [e, 1] as const),
    ...['assert_eq', 'assert_ne', 'debug_assert_eq', 'debug_assert_ne'].map(e => [e, 2] as const),
])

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
        for (const edit of this.edits.sort((a, b) => a.begin - b.begin || a.end - b.end)) {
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
    }
}

/** The line containing the cursor, and the tokens in it. */
export class Line {
    readonly text: string
    readonly tokens: readonly Token[]
    readonly cursor: number

    /** Offsets of the line, excluding the line separator. */
    readonly begin: number
    readonly end: number

    /** The index of the first token that begins in this line. */
    readonly first: number

    /** The index after the last token that begins in this line. */
    readonly last: number

    /** The index after the last token that begins before the cursor. */
    readonly cursorIdx: number

    /** The string literal containing the cursor. */
    readonly string: Token | undefined

    /** The leading whitespace. */
    readonly indent: string

    /** The number of characters by which the key makes this line longer. */
    readonly keyWidth: number

    /** The maximum width of arguments and chains on a single line. */
    readonly short: number

    private constructor(readonly ctx: KeyContext) {
        const { text, tokens, cursor, keyIn } = ctx
        this.text = text
        this.tokens = tokens
        this.cursor = cursor
        this.begin = text.lastIndexOf('\n', cursor - 1) + 1
        const end = text.indexOf('\n', cursor)
        this.end = end === -1 ? text.length : end
        if (text[this.end - 1] === '\r' && this.end > cursor) {
            this.end -= 1
        }
        this.first = Token.indexFrom(tokens, this.begin)
        this.last = Token.indexFrom(tokens, this.end)
        this.cursorIdx = Token.indexFrom(tokens, cursor)
        const tok = tokens[this.cursorIdx - 1]
        if (tok && tok.end > cursor && STRING_KINDS.has(tok.kind)) {
            this.string = tok
        }
        this.indent = this.indentAt(cursor)
        const isTypedOver = keyIn === text[cursor] && REST.test(keyIn) && keyIn !== '{'
        this.keyWidth = isTypedOver || keyIn === ' ' ? 0 : 1
        this.short = Math.floor((ctx.limit ?? Infinity) * SHORT_RATIO)
    }

    static newInstance(ctx: KeyContext): Line {
        return new this(ctx)
    }

    get isTooLong(): boolean {
        const { limit } = this.ctx
        return limit !== null && this.length > limit
    }

    /** The length of this line after the key is inserted, excluding a trailing space. */
    get length(): number {
        const text = this.text.slice(this.begin, this.end)
        return (this.ctx.keyIn === ' ' ? text.trimEnd() : text).length + this.keyWidth
    }

    /** Returns the text of the line break and indentation for a new line. */
    newLine(indent = this.indent): string {
        return this.ctx.eol + indent
    }

    /** Returns the text of the line break and indentation for a new line, one level deeper. */
    newInnerLine(indent = this.indent): string {
        return this.newLine(indent + this.ctx.indent)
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
    blockScope(open: number): string | undefined {
        const { end } = this.tokens[open]
        return this.ctx.scopesAt(end).find(e => e.begin === end)?.kind
    }

    isStructLiteral(open: number): boolean {
        return this.blockScope(open) === 'structLiteral'
    }

    /** Returns true if there is a line break directly after the given token. */
    endsLine(idx: number): boolean {
        const next = this.tokens[idx + 1]
        return this.text.slice(this.tokens[idx].end, next?.begin).includes('\n')
    }

    /** Returns the name of the macro that these brackets belong to. */
    macroName(open: number): string | undefined {
        return this.kindAt(open - 1) === 'BANG' && this.kindAt(open - 2) === 'ID'
            ? this.textOf(open - 2)
            : undefined
    }

    /**
     * Returns the index of the last item given its own line,
     * or `Infinity` if every item is.
     *
     * The values given to a macro such as `println!` share a line if all are simple.
     */
    lastSeparateItem(open: number, end: number): number {
        const formatIdx = FORMAT_MACROS.get(this.macroName(open) ?? '')
        return formatIdx !== undefined &&
            this.itemsIn(open, end)
                .slice(formatIdx + 1)
                .every(e => this.isSimple(...e))
            ? formatIdx
            : Infinity
    }

    /**
     * Returns true if as many items as possible are put on each line, instead of one.
     *
     * This applies if every item is short, and also simple if these are the arguments of a call.
     */
    isPacked(open: number, end: number): boolean {
        const kind = this.kindAt(open)
        return (
            kind !== 'OPEN_CURLY' &&
            this.itemsIn(open, end).every(
                ([begin, itemEnd]) =>
                    this.widthOf(begin, itemEnd) <= SHORT_ITEM_WIDTH &&
                    (kind === 'OPEN_BRAC' || this.isSimple(begin, itemEnd)),
            )
        )
    }

    /** Returns the indices of the first token and after the last token for each item in a list. */
    itemsIn(open: number, end: number): [number, number][] {
        const commas = topLevel(this.tokens, open + 1, end).filter(e => this.kindAt(e) === 'COMMA')
        return [open, ...commas].map((e, idx) => [e + 1, commas[idx] ?? end])
    }

    /** Returns true if these tokens do not include any brackets, paths, or binary operators. */
    isSimple(begin: number, end: number): boolean {
        return this.tokens.slice(begin, end).every(e => SIMPLE_KINDS.has(e.kind))
    }

    private widthOf(begin: number, end: number): number {
        return end > begin ? this.tokens[end - 1].end - this.tokens[begin].begin : 0
    }

    /** Returns true if Rustfmt puts a comma after the last item when each is on its own line. */
    allowsTrailingComma(open: number, itemBegin: number): boolean {
        const macro = this.macroName(open)
        if (this.kindAt(open) === 'OPEN_CURLY') {
            return this.kindAt(itemBegin) !== 'RANGE' // `..Default::default()`
        }
        for (
            let outer = macro === 'vec' ? openBefore(this.tokens, open) : open;
            outer !== -1;
            outer = openBefore(this.tokens, outer)
        ) {
            if (this.kindAt(outer - 1) === 'BANG') {
                return false // may not be allowed in the arguments of a macro
            }
            if (this.kindAt(outer) === 'OPEN_CURLY' && !this.isStructLiteral(outer)) {
                break
            }
        }
        return (
            this.kindAt(open) !== 'OPEN_PAREN' ||
            macro !== undefined ||
            this.isCall(open) ||
            topLevel(this.tokens, open + 1, itemBegin).some(e => this.kindAt(e) === 'COMMA')
        )
    }

    /** Returns true if these are the arguments or parameters of a function, instead of a tuple. */
    isCall(open: number): boolean {
        const kind = this.kindAt(open - 1)
        return (
            this.kindAt(open) === 'OPEN_PAREN' &&
            kind !== undefined &&
            (OPERAND_KINDS.has(kind) || kind === 'CLOSE_ANGLE' || kind === 'SHR')
        )
    }
}
