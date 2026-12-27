//! Rule for symbols that are formatted with spaces around them.
import { Grammar } from '@/schema/grammar'
import { KeyContext, KeyEdit, KeyRule } from '@/schema/key_edits'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { isInText } from '@/utils/bracket_keys'
import { isOpen } from '@/utils/brackets'
import { Edits } from '@/utils/line'

/** The last characters of every symbol that may need a space after it. */
const SYMBOLS = '=+-*/%&|^!<>,:{'

/** Keys that cannot be typed after a binary operator. */
const NOT_OPERAND = ';,.)]}>?'

/** Specifies which symbols are formatted with spaces around them in a certain language. */
export type SymbolKeysConfig = {
    readonly grammar: Grammar

    /** Symbols that no other character can be added to. */
    readonly complete: readonly string[]

    /** Longer symbols that there are no spaces around, but begin with one that may have them. */
    readonly unspaced?: readonly string[]

    /** Operators that are unary, or part of a type, unless there is an operand before them. */
    readonly binaryKinds: readonly UnknownTokenKind[]

    /** Operators that may also follow a type. */
    readonly typeOperatorKinds?: readonly UnknownTokenKind[]

    /** Tokens that there is no space between and `{`, besides brackets. */
    readonly blockPrefixKinds?: readonly UnknownTokenKind[]

    /** Tokens before `{` that mean there are no spaces inside of it. */
    readonly importKinds?: readonly UnknownTokenKind[]

    /** Returns true if the symbol at the given index is left as is. */
    readonly isExcluded?: (tokens: readonly Token[], idx: number) => boolean
}

/** Adds spaces around the symbol before the cursor as soon as it cannot be part of a longer one. */
export function spaceSymbols(cfg: SymbolKeysConfig): KeyRule {
    return ctx => spaceSymbol(ctx, cfg)
}

function spaceSymbol(ctx: KeyContext, cfg: SymbolKeysConfig): KeyEdit | undefined {
    const { grammar, complete, binaryKinds } = cfg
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
    return found && found.edits.length !== 0 && !cfg.isExcluded?.(tokens, idx) ? found : undefined

    function findEdit(): KeyEdit | undefined {
        if (symbol.endsWith('>=') && closesAngle()) {
            return completeSymbol(cursor) // `let x: Vec<u8>= y`
        }
        if (complete.includes(symbol)) {
            return completeSymbol()
        }
        if (cfg.unspaced?.includes(symbol) || complete.some(e => e.startsWith(symbol))) {
            return undefined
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
        if (kind === 'EQUALS' ? prev !== undefined : binaryKinds.includes(kind) && isBinary()) {
            addBefore()
            return addAfter()
        }
        return undefined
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
        return (
            grammar.operandKinds.has(prevKind) ||
            (cfg.typeOperatorKinds?.includes(kind) === true && grammar.itemEndKinds.has(prevKind))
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
            if (grammar.angleDepth(tokens[curIdx]) < 0 || grammar.isOpenAngle(tokens, curIdx)) {
                depth += grammar.angleDepth(tokens[curIdx])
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
        if (!isOpen(prev) && !cfg.blockPrefixKinds?.includes(prevKind)) {
            addBefore()
        }
        const isImport = cfg.importKinds?.includes(prevKind)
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
