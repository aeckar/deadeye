import rustGrammar from '@/lang/rust/grammar'
import { KeyContext } from '@/schema/key_edits'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { openBefore } from '@/utils/brackets'
import { Line } from '@/utils/line'

/** Multiplied by the limit to get the maximum width of arguments and chains on a single line. */
const SHORT_RATIO = 0.6

/** Arrays are only given one item per line if any is wider than this. */
const SHORT_ITEM_WIDTH = 10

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
const FORMAT_MACROS: Readonly<Record<string, number>> = {
    eprint: 0,
    eprintln: 0,
    format: 0,
    format_args: 0,
    print: 0,
    println: 0,
    panic: 0,
    unreachable: 0,
    todo: 0,
    unimplemented: 0,
    debug: 0,
    error: 0,
    info: 0,
    trace: 0,
    warn: 0,
    assert: 1,
    debug_assert: 1,
    write: 1,
    writeln: 1,
    log: 1,
    assert_eq: 2,
    assert_ne: 2,
    debug_assert_eq: 2,
    debug_assert_ne: 2,
}

/** Also decides how lists and chains are laid out, according to Rustfmt. */
export class RustLine extends Line {
    /** The string literal containing the cursor. */
    readonly string: Token | null = null

    /** The maximum width of arguments and chains on a single line. */
    readonly short: number

    private constructor(ctx: KeyContext) {
        super(ctx, rustGrammar)
        const tok = this.tokens[this.cursorIdx - 1]
        if (tok && tok.end > this.cursor && STRING_KINDS.has(tok.kind)) {
            this.string = tok
        }
        this.short = Math.floor((this.limit ?? Infinity) * SHORT_RATIO)
    }

    static newInstance(ctx: KeyContext): RustLine {
        return new this(ctx)
    }

    isStructLiteral(openIdx: number): boolean {
        return this.blockScope(openIdx) === 'structLiteral'
    }

    /** Returns the name of the macro that these brackets belong to. */
    macroName(openIdx: number): string | undefined {
        return this.kindAt(openIdx - 1) === 'BANG' && this.kindAt(openIdx - 2) === 'ID'
            ? this.textOf(openIdx - 2)
            : undefined
    }

    /** Returns the index of the format string in the arguments of a macro. */
    formatIdx(openIdx: number): number | undefined {
        const macro = this.macroName(openIdx) ?? ''
        return Object.hasOwn(FORMAT_MACROS, macro) ? FORMAT_MACROS[macro] : undefined
    }

    /**
     * Returns the index of the last item given its own line,
     * or `Infinity` if every item is.
     *
     * The values given to a macro such as `println!` share a line if all are simple.
     */
    lastSeparateItem(openIdx: number, endIdx: number): number {
        const formatIdx = this.formatIdx(openIdx)
        return formatIdx !== undefined &&
            this.itemsIn(openIdx, endIdx)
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
    isPacked(openIdx: number, endIdx: number): boolean {
        const kind = this.kindAt(openIdx)
        return (
            kind !== 'OPEN_CURLY' &&
            this.itemsIn(openIdx, endIdx).every(
                e =>
                    this.widthOf(...e) <= SHORT_ITEM_WIDTH &&
                    (kind === 'OPEN_BRAC' || this.isSimple(...e)),
            )
        )
    }

    /** Returns true if these tokens do not include any brackets, paths, or binary operators. */
    isSimple(startIdx: number, endIdx: number): boolean {
        return this.tokens.slice(startIdx, endIdx).every(e => SIMPLE_KINDS.has(e.kind))
    }

    private widthOf(startIdx: number, endIdx: number): number {
        return endIdx > startIdx ? this.tokens[endIdx - 1].end - this.tokens[startIdx].begin : 0
    }

    /** Returns true if Rustfmt puts a comma after the last item when each is on its own line. */
    allowsTrailingComma(openIdx: number, itemStartIdx: number): boolean {
        const macro = this.macroName(openIdx)
        if (this.kindAt(openIdx) === 'OPEN_CURLY') {
            return this.kindAt(itemStartIdx) !== 'RANGE' // `..Default::default()`
        }
        for (
            let outerIdx = macro === 'vec' ? openBefore(this.tokens, openIdx) : openIdx;
            outerIdx !== -1;
            outerIdx = openBefore(this.tokens, outerIdx)
        ) {
            if (this.kindAt(outerIdx - 1) === 'BANG') {
                return false // may not be allowed in the arguments of a macro
            }
            if (this.kindAt(outerIdx) === 'OPEN_CURLY' && !this.isStructLiteral(outerIdx)) {
                break
            }
        }
        return (
            this.kindAt(openIdx) !== 'OPEN_PAREN' ||
            macro !== undefined ||
            this.isCall(openIdx) ||
            this.topLevel(openIdx + 1, itemStartIdx).some(e => this.kindAt(e) === 'COMMA')
        )
    }
}
