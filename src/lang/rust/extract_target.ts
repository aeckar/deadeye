import rustLanguage from '@/lang/rust/syntax'
import { Token, TokenKind, UnknownTokenKind } from '@/schema/syntax'

/** Separators, block openers, and keywords before expressions. */
const STOP_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'EQUALS',
    'COMMA',
    'COLON',
    'FAT_ARROW',
    'OPEN_CURLY',
    'CLOSE_CURLY',
    'SEMICOLON',
    'PLUS',
    'LET',
    'RETURN',
    'IN',
    'IF',
    'WHILE',
    'MATCH',
])

/** Operators that are part of the target as a prefix (`&a`), but not between operands (`a & b`). */
const SIGIL_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'AND',
    'AND_AND', // `&&T`
    'ASTERISK',
    'BANG',
    'MINUS',
])

/** Tokens that may end an operand. */
const OPERAND_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'ID',
    'RAW_IDENT',
    'SELF',
    'SELF_TY',
    'AWAIT',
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
    'CLOSE_PAREN',
    'CLOSE_BRAC',
    'QMARK',
])

/**
 * Returns the Rust type/path target beginning at the given token.
 *
 * Handles:
 * - Paths and identifiers: `foo`, `foo::bar`, `foo::<T>`
 * - Balanced delimiters: `<T, U>`, `(A, B)`, `[T]`
 * - Chained access: `foo.bar`, `foo.0`
 * - Leading sigils: `&'a T`, `&mut T`, `*const T`, `!a`, `-a`
 *
 * Stops before:
 * - Operators between operands: `a + b`, `a & b`, `a * b`
 * - Separators and block openers: `=`, `,`, `:`, `=>`, `{`, `}`, `;`
 * - Keywords before an expression: `let`, `return`, `in`, `if`, `while`, `match`
 * - Brackets without a match, including comparisons and shifts: `a < b`, `a >> b`
 *
 * Returns an empty string if there is no target.
 */
export function extractTarget(docText: string, tokens: readonly Token[], begin: number): string {
    const start = tokens[begin]?.begin ?? 0
    return docText.slice(start, findTargetBound(tokens, begin, 1) ?? start)
}

/**
 * Returns the Rust type/path target ending at the given token.
 *
 * @see {@link extractTarget}
 */
export function extractRustTargetReversed(
    docText: string,
    tokens: readonly Token[],
    begin: number,
): string {
    const end = tokens[begin]?.end ?? 0
    return docText.slice(findTargetBound(tokens, begin, -1) ?? end, end)
}

/**
 * Returns the offset where the target ends (or where it begins, if `step` is -1),
 * or `undefined` if there is no target.
 */
function findTargetBound(
    tokens: readonly Token[],
    begin: number,
    step: 1 | -1,
): number | undefined {
    const unclosed: string[] = [] // types of the brackets entered, but not exited
    let bound: number | undefined
    for (let idx = begin; idx >= 0 && idx < tokens.length; idx += step) {
        const parts = splitBrackets(tokens[idx])
        for (const part of step === 1 ? parts : parts.reverse()) {
            if (unclosed.length === 0 && (STOP_KINDS.has(part.kind) || isInfix(idx))) {
                return bound
            }
            if (part.kind === 'SEMICOLON' && unclosed.at(-1) === 'ANGLE') {
                return bound // was a comparison
            }
            if (part.isBracket() && !visitBracket(part)) {
                return bound
            }
            if (unclosed.length === 0) {
                bound = step === 1 ? part.end : part.begin
            }
        }
    }
    return bound

    /** Returns `true` if the token is a sigil between two operands. */
    function isInfix(idx: number): boolean {
        return (
            SIGIL_KINDS.has(tokens[idx].kind) && idx > 0 && OPERAND_KINDS.has(tokens[idx - 1].kind)
        )
    }

    /** Returns `false` if the bracket encloses the target, instead of being inside it. */
    function visitBracket(tok: Token): boolean {
        const type = tok.kind.slice(tok.kind.indexOf('_') + 1)
        if (step === 1 ? tok.isOpenBracket() : tok.isCloseBracket()) {
            unclosed.push(type)
            return true
        }
        if (type === 'ANGLE' && unclosed.length !== 0 && unclosed.at(-1) !== type) {
            return true // comparison inside of other brackets
        }
        while (type !== 'ANGLE' && unclosed.at(-1) === 'ANGLE') {
            unclosed.pop() // was a comparison
        }
        return unclosed.pop() === type
    }
}

/** Returns every angle bracket in the token (e.g. `>>`) as its own token. */
function splitBrackets(tok: Token): Token[] {
    if (tok.kind === 'TURBOFISH') {
        const kind = 'OPEN_ANGLE' as TokenKind
        return [Token.newInstance(tok.begin, tok.length, rustLanguage.tagForKind(kind)!, kind)]
    }
    return rustLanguage.split(tok) ?? [tok]
}
