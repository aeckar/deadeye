import { Token, UnknownTokenKind } from '@/schema/syntax'
import { BRACS, CURLIES, PARENS } from '@/utils/constants'

const OPEN_KINDS: ReadonlySet<UnknownTokenKind> = new Set([PARENS[0], BRACS[0], CURLIES[0]])
const CLOSE_KINDS: ReadonlySet<UnknownTokenKind> = new Set([PARENS[1], BRACS[1], CURLIES[1]])

/** Operators that may come before an operand. */
const PREFIX_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'AND',
    'AND_AND',
    'ASTERISK',
    'MINUS',
    'BANG',
    'MUT',
])

/** Tokens that may be part of a call or method chain, aside from its arguments. */
const POSTFIX_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'ID',
    'META_ID',
    'RAW_IDENT',
    'SELF',
    'SELF_TY',
    'SUPER',
    'CRATE',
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
    'PATH_SEP',
    'TURBOFISH',
    'DOT',
    'QMARK',
    'AWAIT',
    'BANG', // macro call
])

/** The indices of a pair of brackets. `close` is -1 if there is no match in the given range. */
export type Group = {
    readonly open: number
    readonly close: number
}

/**
 * An operand along with every call, index, and field access made on it.
 *
 * All properties are indices of tokens.
 */
export type Postfix = {
    /** Each `.` that is not nested. */
    readonly dots: readonly number[]

    /** Brackets that are not nested. */
    readonly groups: readonly Group[]

    /** The `|` that closes the parameters, if this is a closure. */
    readonly closureParamsEnd?: number
}

/** Unlike {@link Token.isOpenBracket}, excludes `<`, which may also be an operator. */
export function isOpen(tok: Token | undefined): boolean {
    return tok !== undefined && OPEN_KINDS.has(tok.kind)
}

/** Unlike {@link Token.isCloseBracket}, excludes `>`, which may also be an operator. */
export function isClose(tok: Token | undefined): boolean {
    return tok !== undefined && CLOSE_KINDS.has(tok.kind)
}

/** Returns the index of the bracket closing the one at `open`, or -1 if there is none. */
export function closeOf(tokens: readonly Token[], open: number, end = tokens.length): number {
    let depth = 0
    for (let idx = open; idx < end; ++idx) {
        if (isOpen(tokens[idx])) {
            depth += 1
        } else if (isClose(tokens[idx])) {
            depth -= 1
            if (depth === 0) {
                return tokens[idx].bracketHash === ~tokens[open].bracketHash ? idx : -1
            }
        }
    }
    return -1
}

/** Returns the index of the nearest bracket enclosing the given index, or -1 if there is none. */
export function openBefore(tokens: readonly Token[], pos: number): number {
    let depth = 0
    for (let idx = pos - 1; idx >= 0; --idx) {
        if (isClose(tokens[idx])) {
            depth += 1
        } else if (isOpen(tokens[idx])) {
            if (depth === 0) {
                return idx
            }
            depth -= 1
        }
    }
    return -1
}

/** Returns how many more angle brackets are opened by this token than closed. */
export function angleDepth(tok: Token): number {
    switch (tok.kind as UnknownTokenKind) {
        case 'OPEN_ANGLE':
        case 'TURBOFISH':
            return 1
        case 'CLOSE_ANGLE':
            return -1
        case 'SHR':
            return -2
        default:
            return 0
    }
}

/**
 * Returns the indices of every token that is not nested. Includes brackets, but not their contents.
 *
 * Stops at the first bracket that closes one opened before `begin`.
 *
 * Angle brackets are only recognized if they are closed.
 */
export function topLevel(tokens: readonly Token[], begin: number, end: number): number[] {
    const found: number[] = []
    for (let idx = begin; idx < end && !isClose(tokens[idx]); ++idx) {
        const { kind }: { kind: UnknownTokenKind } = tokens[idx]
        found.push(idx)
        if (isOpen(tokens[idx])) {
            const close = closeOf(tokens, idx, end)
            if (close === -1) {
                break
            }
            idx = close
            found.push(idx)
        } else if (isOpenAngle(tokens, idx)) {
            const close = anglesEnd(tokens, idx, end) - 1
            idx = angleDepth(tokens[close]) < 0 ? close : idx
        } else if (kind === 'OPEN_CLOSURE_PARAMS') {
            while (idx + 1 < end && tokens[idx].kind !== ('CLOSE_CLOSURE_PARAMS' as string)) {
                idx += 1
            }
        }
    }
    return found
}

/**
 * Returns true if this token begins generic arguments or parameters.
 *
 * Unlike them, comparisons have a space before `<` when formatted.
 */
export function isOpenAngle(tokens: readonly Token[], idx: number): boolean {
    const tok = tokens[idx]
    return (
        tok.kind === ('TURBOFISH' as string) ||
        (tok.kind === ('OPEN_ANGLE' as string) && tokens[idx - 1]?.end === tok.begin)
    )
}

/** Returns the index after the angle bracket closing the one at `open`, or `end` if there is none. */
export function anglesEnd(tokens: readonly Token[], open: number, end: number): number {
    let depth = 0
    for (let idx = open; idx < end; ++idx) {
        depth += angleDepth(tokens[idx])
        if (depth <= 0) {
            return idx + 1
        }
    }
    return end
}

/**
 * Parses a single operand, which may be unfinished.
 *
 * Returns `undefined` if there is any other operator or keyword.
 */
export function parsePostfix(
    tokens: readonly Token[],
    begin: number,
    end: number,
    isStructLiteral: (open: number) => boolean,
): Postfix | undefined {
    let start = begin
    while (start < end && PREFIX_KINDS.has(tokens[start].kind)) {
        start += 1
    }
    if (start === end) {
        return undefined
    }
    let params = start
    while (['MOVE', 'ASYNC'].includes(tokens[params]?.kind)) {
        params += 1
    }
    if (params < end && tokens[params].kind === ('OPEN_CLOSURE_PARAMS' as string)) {
        while (params < end && tokens[params].kind !== ('CLOSE_CLOSURE_PARAMS' as string)) {
            params += 1
        }
        return params === end ? undefined : { dots: [], groups: [], closureParamsEnd: params }
    }
    const dots: number[] = []
    const groups: Group[] = []
    for (const idx of topLevel(tokens, start, end)) {
        const tok = tokens[idx]
        if (isOpen(tok)) {
            if (tok.kind === ('OPEN_CURLY' as string) && !isStructLiteral(idx)) {
                return undefined
            }
            groups.push({ open: idx, close: closeOf(tokens, idx, end) })
        } else if (tok.kind === ('DOT' as string)) {
            dots.push(idx)
        } else if (!isClose(tok) && !POSTFIX_KINDS.has(tok.kind)) {
            return undefined
        }
    }
    return { dots, groups }
}
