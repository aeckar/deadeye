//! Adds the spaces that Rustfmt puts around symbols while typing.
import rustGrammar from '@/lang/rust/grammar'
import { KeyContext, KeyEdit } from '@/schema/key_edits'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { isInText } from '@/utils/bracket_keys'
import { openBefore } from '@/utils/brackets'
import { Edits } from '@/utils/line'

/** The last characters of every symbol that may need a space after it. */
const SYMBOLS = '=+-*/%&|^!<>,:{'

/** Symbols that no other character can be added to. */
const COMPLETE: readonly string[] = [
    '==',
    '!=',
    '<=',
    '>=',
    '=>',
    '->',
    '+=',
    '-=',
    '*=',
    '/=',
    '%=',
    '&=',
    '|=',
    '^=',
    '<<=',
    '>>=',
    '&&',
    '||',
]

/** Operators that are unary, or part of a type, unless there is an operand before them. */
const BINARY_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'PLUS',
    'MINUS',
    'ASTERISK',
    'SLASH',
    'REM',
    'AND',
    'OR',
    'XOR',
])

/** Keys that cannot be typed after a binary operator. */
const NOT_OPERAND = ';,.)]}>?'

/** Tokens that there is no space between and `{`. */
const NOT_BEFORE_BLOCK: readonly string[] = [
    'PATH_SEP',
    'OPEN_PAREN',
    'OPEN_BRAC',
    'OPEN_CURLY',
    'OPEN_ANGLE',
    'TURBOFISH',
    'BANG',
    'DOLLAR',
    'AND',
]

/**
 * Adds spaces around the symbol before the cursor as soon as it cannot be part of a longer one.
 *
 * Symbols that may be part of generic arguments are left as is.
 */
export function spaceRustSymbols(ctx: KeyContext): KeyEdit | undefined {
    const { text, tokens, cursor, keyIn } = ctx
    if (!SYMBOLS.includes(text[cursor - 1] ?? ' ') || ctx.isNested) {
        return undefined
    }
    const idx = Token.indexFrom(tokens, cursor) - 1
    const tok = tokens[idx]
    if (!tok || tok.end !== cursor || isInText(ctx)) {
        return undefined
    }
    const { kind }: { kind: UnknownTokenKind } = tok
    const prev = tokens[idx - 1]
    const prevKind: UnknownTokenKind = prev?.kind ?? 'UNKNOWN'
    const edits = Edits.newInstance(cursor)
    const symbol = text.slice(tok.begin, cursor) + keyIn
    const found = findEdit()
    return found && found.edits.length !== 0 && !isExcluded() ? found : undefined

    function findEdit(): KeyEdit | undefined {
        if (symbol.endsWith('>=') && closesAngle()) {
            return completeSymbol(cursor) // `let x: Vec<u8>= y`
        }
        if (COMPLETE.includes(symbol)) {
            return completeSymbol()
        }
        if (kind === 'COLON') {
            return keyIn === ':' || keyIn === '=' ? undefined : addAfter()
        }
        if (kind === 'COMMA') {
            return addAfter()
        }
        if (kind === 'OPEN_CURLY') {
            return spaceBlock()
        }
        if (NOT_OPERAND.includes(keyIn) || (kind === 'SLASH' && '/*'.includes(keyIn))) {
            return undefined
        }
        if (kind === 'EQUALS' ? prev !== undefined : BINARY_KINDS.has(kind) && isBinary()) {
            addBefore()
            return addAfter()
        }
        return undefined
    }

    /**
     * Returns true if this may not be Rust, or is not formatted.
     *
     * Only looks at brackets, since finding every scope again after each key would be slow.
     */
    function isExcluded(): boolean {
        let isInBlock = false
        for (
            let openIdx = openBefore(tokens, idx);
            openIdx !== -1;
            openIdx = openBefore(tokens, openIdx)
        ) {
            const isBlock = tokens[openIdx].kind === ('OPEN_CURLY' as string)
            const kinds = [
                tokens[openIdx - 1]?.kind,
                tokens[openIdx - 2]?.kind,
            ] as UnknownTokenKind[]
            if (
                kinds[0] === 'HASH' || // attribute
                (kinds[0] === 'BANG' && kinds[1] === 'HASH') ||
                (kinds[0] === 'BANG' && isBlock && !isInBlock) || // usually has its own syntax
                kinds[1] === 'MACRO_RULES' ||
                kinds[1] === 'MACRO'
            ) {
                return true
            }
            isInBlock ||= isBlock
        }
        return false
    }

    function completeSymbol(begin = tok.begin): KeyEdit | undefined {
        if (['&&', '||'].includes(symbol) && !isBinary()) {
            return undefined
        }
        const gapBegin = begin === cursor ? cursor : (prev?.end ?? begin)
        if (gapBegin === begin) {
            edits.replace(begin, begin, ' ', true)
        }
        const hasSpace = text[cursor] === ' ' && !/^\s*[)\]}]/.test(text.slice(cursor, cursor + 2))
        return edits.replace(cursor, cursor, hasSpace ? keyIn : keyIn + ' ', true).finish({
            skipped: hasSpace ? 1 : 0,
            skipsKey: true,
            skipsNext: ' ',
            isMinor: true,
        })
    }

    /** Returns true if there is an operand before the symbol. */
    function isBinary(): boolean {
        if (kind === 'MINUS' || kind === 'PLUS') {
            if (
                /(?:^|[^\p{XID_Continue}])\d[\d_.]*[eE]$/u.test(text.slice(cursor - 24, tok.begin))
            ) {
                return false // `1e-5`
            }
        }
        const isType = kind === 'PLUS' || kind === 'OR' || kind === 'EQUALS'
        return (
            rustGrammar.operandKinds.has(prevKind) ||
            (isType && ['LIFETIME', 'CLOSE_ANGLE', 'SHR', 'CLOSE_CURLY'].includes(prevKind))
        )
    }

    /** Returns true if the `>` before the cursor closes generic arguments. */
    function closesAngle(): boolean {
        let depth = 0
        for (let curIdx = idx; curIdx >= 0; --curIdx) {
            const { kind }: { kind: UnknownTokenKind } = tokens[curIdx]
            if (kind === 'SEMICOLON' || kind === 'OPEN_CURLY' || kind === 'CLOSE_CURLY') {
                return false
            }
            if (
                rustGrammar.angleDepth(tokens[curIdx]) < 0 ||
                rustGrammar.isOpenAngle(tokens, curIdx)
            ) {
                depth += rustGrammar.angleDepth(tokens[curIdx])
                if (depth >= 0) {
                    return true
                }
            }
        }
        return false
    }

    function addBefore() {
        if (prev && prev.end === tok.begin) {
            edits.replace(tok.begin, tok.begin, ' ')
        }
    }

    /** Leaves the space after the symbol out if it is about to be typed. */
    function addAfter(): KeyEdit | undefined {
        const isSpace = /\s/.test(keyIn) || NOT_OPERAND.includes(keyIn)
        if (!isSpace) {
            edits.replace(cursor, cursor, ' ', true)
        }
        return finishMinor()
    }

    function spaceBlock(): KeyEdit | undefined {
        if (!NOT_BEFORE_BLOCK.includes(prevKind)) {
            addBefore()
        }
        const isImport = prevKind === 'PATH_SEP' || prevKind === 'USE'
        if (!/[\s}|]/.test(keyIn) && !isImport) {
            edits.replace(cursor, cursor, ' ', true)
            if (text[cursor] === '}') {
                edits.replace(cursor, cursor, ' ', false)
            }
        }
        return finishMinor()
    }

    function finishMinor(): KeyEdit {
        return edits.finish({ isMinor: true })
    }
}
