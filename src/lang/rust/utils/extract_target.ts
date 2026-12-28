//! Finds the type or expression next to a token, such as `foo(a)` in `let x = foo(a)`.
//!
//! Used by the slice completion, which wraps the code before it: `foo(a).s` becomes `[foo(a)]`.
//! Unlike `extract_function.ts`, this never moves code elsewhere, and finds a single operand instead
//! of everything since the start of the scope.
//!
//! `code_view.ts` also uses this to tell apart operators and brackets.
import rustLanguage from '@/lang/rust/syntax'
import { KindSet, Token, TokenKind } from '@/schema/syntax'

/** Separators, block openers, and keywords before expressions. */
const STOP_KINDS: KindSet = new Set([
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
const SIGIL_KINDS: KindSet = new Set([
    'AND',
    'AND_AND', // `&&T`
    'ASTERISK',
    'BANG',
    'MINUS',
])

/** Tokens that may end an operand. */
export const OPERAND_KINDS: KindSet = new Set([
    'ID',
    'META_ID',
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
export function extractTarget(docText: string, tokens: readonly Token[], startIdx: number): string {
    const begin = tokens[startIdx]?.begin ?? 0
    return docText.slice(begin, findTargetBound(tokens, startIdx, 1) ?? begin)
}

/**
 * Returns the Rust type/path target ending at the given token.
 *
 * Also leaves out:
 * - Declarations before a return type: `fn f() ->` in `fn f() -> u8`
 * - Attributes: `#[a]` in `#[a] u8`
 * - Visibility before a field: `pub(crate)` in `pub(crate) u8`
 * - Headers before an implementing type: `impl A for` in `impl A for B`
 *
 * @see {@link extractTarget}
 */
export function extractRustTargetReversed(
    docText: string,
    tokens: readonly Token[],
    startIdx: number,
): string {
    const end = tokens[startIdx]?.end ?? 0
    return docText.slice(findTargetBound(tokens, startIdx, -1) ?? end, end)
}

/**
 * Returns the offset where the target ends (or where it begins, if `step` is -1),
 * or `null` if there is no target.
 */
function findTargetBound(tokens: readonly Token[], startIdx: number, step: 1 | -1): number | null {
    const unclosed: string[] = [] // types of the brackets entered, but not exited
    let bound: number | null = null
    let returnTypeBound: number | null = null
    let attributeBound: number | null = null
    let visibilityBound: number | null = null
    for (let idx = startIdx; idx >= 0 && idx < tokens.length; idx += step) {
        const tok = tokens[idx]
        if (step === -1 && unclosed.length === 0) {
            const next = tokens[idx + 1]?.kind
            switch (tok.kind) {
                // Return types and declarations
                case 'THIN_ARROW':
                    returnTypeBound = bound
                    break
                case 'FN':
                    if (next !== 'OPEN_PAREN') {
                        return returnTypeBound ?? bound // was a declaration, not a function type
                    }
                    break

                // Implementing types
                case 'FOR':
                    if (next !== 'OPEN_ANGLE') {
                        return bound // was `impl A for B`, not `for<'a> A`
                    }
                    break

                // Visibility
                case 'CLOSE_PAREN':
                    visibilityBound = bound
                    break
                case 'PUB':
                    // `null` if the parentheses are the target, as in `pub (A, B)`
                    return next === 'OPEN_PAREN' ? (visibilityBound ?? bound) : bound

                // Attributes
                case 'CLOSE_BRAC':
                    attributeBound = bound
                    break
                case 'HASH':
                    if (next === 'OPEN_BRAC' || next === 'BANG') {
                        return attributeBound // was `#[a]` or `#![a]`, not `#a` inside of `quote!`
                    }
                    break
            }
        }
        const parts = splitBrackets(tok)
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
        const prev = tokens[idx - 1]
        if (!SIGIL_KINDS.has(tokens[idx].kind) || !prev || !OPERAND_KINDS.has(prev.kind)) {
            return false
        }
        const isVisibility =
            prev.kind === 'CLOSE_PAREN' &&
            tokens[prev.findOpenBracket(tokens, idx - 2) - 1]?.kind === 'PUB'
        return !isVisibility // was `pub(crate) &A`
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
export function splitBrackets(tok: Token): Token[] {
    if (tok.kind === 'TURBOFISH') {
        const kind = 'OPEN_ANGLE' as TokenKind
        return [Token.newInstance(tok.begin, tok.length, rustLanguage.tagForKind(kind)!, kind)]
    }
    return rustLanguage.split(tok) ?? [tok]
}
