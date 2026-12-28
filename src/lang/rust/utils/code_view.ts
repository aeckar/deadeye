//! Finds the brackets and statements around the cursor, including in unfinished code.
//!
//! Used by both keys that finish code: `finish_statement.ts` for `;`, and `finish_item.ts` for `,`.
//! Only the code near the cursor is read, and only once either key is typed.
//!
//! Without a `;` or `,` in between, a statement or item is assumed to end before the next line
//! that is not indented any further.
import rustScopes from '@/lang/rust/scopes'
import { OPERAND_KINDS, splitBrackets } from '@/lang/rust/utils/extract_target'
import { WORD } from '@/lang/rust/utils/match_name'
import { CompletionContext } from '@/schema/completions'
import { ScopeKind } from '@/schema/scopes'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import Scope from '@/scope'
import { INDENT_SIZE, TRIVIA } from '@/utils/constants'
import { indentAt } from '@/utils/strings'

type RustScopeKind = ScopeKind<typeof rustScopes>

/** Operators that form a value, unlike assignments. */
const OPERATOR_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'PLUS',
    'MINUS',
    'ASTERISK',
    'SLASH',
    'REM',
    'AND',
    'OR',
    'XOR',
    'SHL',
    'SHR',
    'AND_AND',
    'OR_OR',
    'EQ_EQ',
    'NOT_EQ',
    'OPEN_ANGLE',
    'CLOSE_ANGLE',
    'LE',
    'GE',
    'AS',
    'RANGE',
    'RANGE_INCL',
])

/** Tokens that continue the previous line, even if not indented. */
const CONTINUED_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'OPEN_CURLY',
    'DOT',
    'ELSE',
    'WHERE',
])

/** Scopes whose curly brackets are part of an expression, instead of containing statements. */
const GROUP_SCOPES: ReadonlySet<string | undefined> = new Set([
    'structLiteral',
    'enumEntryStruct',
    'declMacro',
])

/** Everything before the keyword that tells what a statement is. */
const MODIFIERS =
    /(?:#\[[^\]\n]*\][ \t]*(?=[^\s/]))*(?:pub(?:\s*\([^)]*\))?\s+)?(?:'\p{XID_Continue}+\s*:\s*)?(?:(?:const|async|unsafe|extern(?:\s*"[^"]*")?)\s+(?=(?:const|async|unsafe|extern|fn|trait|impl|mod)\b))*/uy

/**
 * A statement, item or match arm, as indices of tokens.
 *
 * Found by {@link CodeView.statementAt}, so that the rules for `;` do not each need to look for
 * where a statement begins and ends.
 */
export type Statement = {
    /** The `{` that directly contains this, or -1 if at the top level. */
    readonly blockIdx: number

    /** The first token, including any modifiers, and attributes in the same line. */
    readonly startIdx: number

    /** Excludes the semicolon or comma, and any comment after it. */
    readonly lastIdx: number

    /** The semicolon or comma at the end, or -1 if there is none. */
    readonly terminatorIdx: number

    /** The token this was found by, or the outermost bracket around it in the same statement. */
    readonly anchorIdx: number

    /** The first token that is not a modifier, such as `fn` in `pub async fn`. */
    readonly headIdx: number
    /** The kind of the token at {@link Statement.headIdx}, which most rules depend on. */
    readonly kind: UnknownTokenKind
}

/**
 * A read-only view of the code as it was before the key was typed, with queries that also work on
 * unfinished code.
 *
 * Needed since only some brackets have a {@link Scope}, and an unfinished declaration may not have
 * one yet. This reads the tokens instead, and only uses scopes to tell what brackets are for.
 *
 * Created for each key press by `finishStatement`, `skipSpace` and `finishItem`, which make their
 * changes using `EditBuilder`. Tokens are referred to by index, where -1 means there is none.
 *
 * Builds on:
 * - {@link Token.findCloseBracket} to match brackets
 * - {@link splitBrackets} for angle brackets that share a token, such as `>>`
 * - {@link OPERAND_KINDS} to tell comparisons apart from type arguments
 */
class CodeView {
    private constructor(
        /** The entire document. */
        readonly text: string,
        /** Every token in the document, in order. */
        readonly tokens: readonly Token[],

        /** The offset of the cursor before the key is typed. */
        readonly cursor: number,

        /** The first token that begins at or after the cursor. */
        readonly nextIdx: number,

        /** The scopes around the cursor, from farthest to nearest. */
        private readonly scopes: readonly Scope<RustScopeKind>[],
    ) {}

    /** The key is left out of {@link CodeView.cursor}, since it is not part of any token yet. */
    static newInstance(ctx: CompletionContext<RustScopeKind>): CodeView {
        const { document, text, tokens } = ctx.docInfo
        const cursor = document.offsetAt(ctx.cursor.translate(0, -ctx.keyIn.length))
        const nextIdx = Token.indexFrom(tokens, cursor)
        return new this(text, tokens, cursor, nextIdx, ctx.docInfo.selectScopes(cursor))
    }

    /** If true, the cursor is within a comment, string or similar. */
    get isInText(): boolean {
        const prev = this.tokens[this.nextIdx - 1]
        if (!prev || prev.end < this.cursor) {
            return false
        }
        return prev.end === this.cursor
            ? prev.isUnknown || this.kindAt(this.nextIdx - 1) === 'LINE_COMMENT'
            : !this.isWord(this.nextIdx - 1)
    }

    /** If true, the token before the cursor is a word in the same line that is not being edited. */
    get hasWordBefore(): boolean {
        const { end } = this.tokens[this.nextIdx - 1] ?? { end: Infinity }
        return end <= this.cursor && this.isSameLine(end, this.cursor)
    }

    /** Returns `undefined` if out of bounds. */
    kindAt(idx: number): UnknownTokenKind | undefined {
        return this.tokens[idx]?.kind
    }

    /** Returns the source text of the token. */
    textAt(idx: number): string {
        return this.text.slice(this.tokens[idx].begin, this.tokens[idx].end)
    }

    /** Returns true if this is a name, keyword or number. */
    isWord(idx: number): boolean {
        return WORD.test(this.textAt(idx))
    }

    /** Excludes angle brackets, which may be comparisons. */
    isOpen(idx: number): boolean {
        const tok = this.tokens[idx]
        return tok !== undefined && tok.isOpenBracket() && !tok.isAngleBracket()
    }

    /** Excludes angle brackets, which may be comparisons. */
    isClose(idx: number): boolean {
        const tok = this.tokens[idx]
        return tok !== undefined && tok.isCloseBracket() && !tok.isAngleBracket()
    }

    /** Returns true if this is a line or block comment. */
    isComment(idx: number): boolean {
        return (TRIVIA as readonly (string | undefined)[]).includes(this.kindAt(idx))
    }

    /**
     * Returns the bracket that closes or opens the given one, or -1 if there is none.
     *
     * @see {@link Token.findCloseBracket}
     */
    matchOf(bracketIdx: number): number {
        const tok = this.tokens[bracketIdx]
        return tok.isOpenBracket()
            ? tok.findCloseBracket(this.tokens, bracketIdx + 1)
            : tok.findOpenBracket(this.tokens, bracketIdx - 1)
    }

    /** Returns the nearest bracket that is still open before the token, or -1 if there is none. */
    openBefore(beforeIdx: number): number {
        let depth = 0
        for (let idx = beforeIdx - 1; idx >= 0; --idx) {
            if (this.isClose(idx)) {
                depth += 1
            } else if (this.isOpen(idx)) {
                if (depth === 0) {
                    return idx
                }
                depth -= 1
            }
        }
        return -1
    }

    /**
     * Returns the scope of the code in these brackets, which must be around the cursor.
     *
     * Tells apart curly brackets, such as those of a `match` and a struct literal.
     */
    scopeIn(openIdx: number): RustScopeKind | undefined {
        const begin = this.tokens[openIdx]?.end
        return this.scopes.find(e => e.begin === begin)?.kind
    }

    /** Returns true if these brackets are part of a statement, instead of containing others. */
    isGroup(openIdx: number): boolean {
        const prevKind = this.kindAt(openIdx - 1)
        return (
            this.kindAt(openIdx) !== 'OPEN_CURLY' ||
            prevKind === 'PATH_SEP' || // `use a::{b}`
            prevKind === 'USE' ||
            GROUP_SCOPES.has(this.scopeIn(openIdx))
        )
    }

    /** Returns true if these are the brackets of an attribute, such as `#[a]` or `#![a]`. */
    isAttribute(openIdx: number): boolean {
        const hashIdx = openIdx - (this.kindAt(openIdx - 1) === 'BANG' ? 2 : 1)
        return this.kindAt(openIdx) === 'OPEN_BRAC' && this.kindAt(hashIdx) === 'HASH'
    }

    /**
     * Returns true if an operand may end with this token, so that an index or operator can follow.
     *
     * @see {@link OPERAND_KINDS}
     */
    isOperandEnd(idx: number): boolean {
        return OPERAND_KINDS.has(this.kindAt(idx) ?? 'UNKNOWN')
    }

    /** Returns true if this is an operator with a value, including those before their operand. */
    isOperator(idx: number): boolean {
        return OPERATOR_KINDS.has(this.kindAt(idx) ?? 'UNKNOWN') && this.angleDepth(idx) === 0
    }

    /**
     * Returns how many brackets around type arguments the token opens, or 0 if it is anything
     * else, such as an operator. This is negative if it closes them instead.
     *
     * Only operators have a space before them when formatted.
     */
    angleDepth(idx: number): number {
        const tok = this.tokens[idx]
        const isSpaced = this.tokens[idx - 1]?.end !== tok.begin
        let depth = 0
        for (const part of splitBrackets(tok)) {
            const kind = part.kind as UnknownTokenKind
            if (kind === 'OPEN_ANGLE') {
                depth += isSpaced && this.isOperandEnd(idx - 1) ? 0 : 1
            } else if (kind === 'CLOSE_ANGLE' && !isSpaced) {
                depth -= 1
            }
        }
        return depth
    }

    /** Returns the whitespace at the beginning of the line. */
    indentAt(offset: number): string {
        return indentAt(this.text, offset)
    }

    /** Returns the indentation of a block inside of a line with the given one. */
    innerIndent(outer: string): string {
        return outer + (outer.includes('\t') ? '\t' : ' '.repeat(INDENT_SIZE))
    }

    /** Returns true if there is no line break between the two offsets. */
    isSameLine(begin: number, end: number): boolean {
        return !this.text.slice(begin, end).includes('\n')
    }

    /**
     * Returns true if a statement or item directly inside of the given bracket begins here.
     *
     * The indentation is used if there is no `;` or `,` yet.
     */
    isBoundary(idx: number, openIdx: number): boolean {
        const prevKind = this.kindAt(idx - 1)
        if (prevKind === 'SEMICOLON' || (prevKind === 'COMMA' && this.isArms(openIdx))) {
            return true
        }
        const { begin } = this.tokens[idx]
        if (!this.startsLine(idx) || CONTINUED_KINDS.has(this.kindAt(idx)!)) {
            return false
        }
        let firstIdx = openIdx + 1
        while (this.isComment(firstIdx) && !this.startsLine(firstIdx)) {
            firstIdx += 1 // comment in the same line as the bracket
        }
        // if the first one is in the same line as the bracket, any line inside is a continuation
        const base = openIdx === -1 ? 0 : this.indentAt(this.tokens[firstIdx].begin).length
        return this.indentAt(begin).length <= base
    }

    /**
     * Returns the statement around the token, which may be in any number of brackets.
     *
     * Returns `undefined` if a bracket in it is missing.
     *
     * @see {@link Statement}
     */
    statementAt(idx: number): Statement | undefined {
        const { tokens } = this
        let anchorIdx = this.isClose(idx) ? this.matchOf(idx) : idx
        let blockIdx = this.openBefore(anchorIdx)
        while (blockIdx !== -1 && this.isGroup(blockIdx)) {
            anchorIdx = blockIdx
            blockIdx = this.openBefore(anchorIdx)
        }
        if (anchorIdx === -1) {
            return undefined
        }
        let startIdx = anchorIdx
        while (startIdx > blockIdx + 1 && !this.isBoundary(startIdx, blockIdx)) {
            startIdx = this.isClose(startIdx - 1) ? this.matchOf(startIdx - 1) : startIdx - 1
            if (startIdx === -1) {
                return undefined
            }
        }
        while (this.isComment(startIdx) && startIdx < anchorIdx) {
            startIdx += 1
        }
        const endKind = this.isArms(blockIdx) ? 'COMMA' : 'SEMICOLON'
        let lastIdx = anchorIdx
        let nextIdx = anchorIdx
        do {
            if (this.isOpen(nextIdx)) {
                nextIdx = this.matchOf(nextIdx)
                if (nextIdx === -1) {
                    return undefined
                }
            }
            if (!this.isComment(nextIdx)) {
                lastIdx = nextIdx
            }
            nextIdx += 1
        } while (
            nextIdx < tokens.length &&
            !this.isClose(nextIdx) &&
            this.kindAt(nextIdx) !== endKind &&
            !this.isBoundary(nextIdx, blockIdx)
        )
        MODIFIERS.lastIndex = tokens[startIdx].begin
        MODIFIERS.test(this.text)
        const headIdx = Math.min(Token.indexFrom(tokens, MODIFIERS.lastIndex), lastIdx)
        return {
            blockIdx,
            startIdx,
            lastIdx,
            terminatorIdx: this.kindAt(nextIdx) === endKind ? nextIdx : -1,
            anchorIdx,
            headIdx,
            kind: this.kindAt(headIdx)!,
        }
    }

    /** Yields the tokens in the range, without those in brackets between them. */
    *outerIdxs(startIdx: number, lastIdx: number) {
        for (let idx = startIdx; idx <= lastIdx; ++idx) {
            yield idx
            if (this.isOpen(idx)) {
                idx = this.matchOf(idx)
                if (idx === -1) {
                    return
                }
                yield idx
            }
        }
    }

    /** Returns the first token of the given kind that is not in any brackets, or -1. */
    findOuter(kind: UnknownTokenKind, startIdx: number, lastIdx: number): number {
        for (const idx of this.outerIdxs(startIdx, lastIdx)) {
            if (this.kindAt(idx) === kind) {
                return idx
            }
        }
        return -1
    }

    /**
     * Returns true if these are the brackets of a `match`, where `,` ends each arm instead of `;`.
     */
    isArms(openIdx: number): boolean {
        return openIdx !== -1 && this.scopeIn(openIdx) === 'match'
    }

    /** Returns true if only whitespace comes before the token in its line. */
    private startsLine(idx: number): boolean {
        const { begin } = this.tokens[idx]
        return this.text.slice(this.text.lastIndexOf('\n', begin - 1) + 1, begin).trim() === ''
    }
}

export default CodeView
