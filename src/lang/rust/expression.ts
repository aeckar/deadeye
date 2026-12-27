import { Token, UnknownTokenKind } from '@/schema/syntax'
import { closeOf, isClose, isOpen } from '@/utils/brackets'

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

/** The indices of a pair of brackets. `closeIdx` is -1 if there is no match in the given range. */
export type Group = {
    readonly openIdx: number
    readonly closeIdx: number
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
    readonly closureParamsEndIdx?: number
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
 * Stops at the first bracket that closes one opened before `startIdx`.
 *
 * Angle brackets are only recognized if they are closed.
 */
export function topLevel(tokens: readonly Token[], startIdx: number, endIdx: number): number[] {
    const found: number[] = []
    for (let idx = startIdx; idx < endIdx && !isClose(tokens[idx]); ++idx) {
        const { kind }: { kind: UnknownTokenKind } = tokens[idx]
        found.push(idx)
        if (isOpen(tokens[idx])) {
            const closeIdx = closeOf(tokens, idx, endIdx)
            if (closeIdx === -1) {
                break
            }
            idx = closeIdx
            found.push(idx)
        } else if (isOpenAngle(tokens, idx)) {
            const closeIdx = anglesEnd(tokens, idx, endIdx) - 1
            idx = angleDepth(tokens[closeIdx]) < 0 ? closeIdx : idx
        } else if (kind === 'OPEN_CLOSURE_PARAMS') {
            while (idx + 1 < endIdx && tokens[idx].kind !== ('CLOSE_CLOSURE_PARAMS' as string)) {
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

/** Returns the index after the angle bracket closing the one at `openIdx`, or `endIdx` if there is none. */
export function anglesEnd(tokens: readonly Token[], openIdx: number, endIdx: number): number {
    let depth = 0
    for (let idx = openIdx; idx < endIdx; ++idx) {
        depth += angleDepth(tokens[idx])
        if (depth <= 0) {
            return idx + 1
        }
    }
    return endIdx
}

/**
 * Parses a single operand, which may be unfinished.
 *
 * Returns `undefined` if there is any other operator or keyword.
 */
export function parsePostfix(
    tokens: readonly Token[],
    startIdx: number,
    endIdx: number,
    isStructLiteral: (openIdx: number) => boolean,
): Postfix | undefined {
    let operandIdx = startIdx
    while (operandIdx < endIdx && PREFIX_KINDS.has(tokens[operandIdx].kind)) {
        operandIdx += 1
    }
    if (operandIdx === endIdx) {
        return undefined
    }
    let paramsIdx = operandIdx
    while (['MOVE', 'ASYNC'].includes(tokens[paramsIdx]?.kind)) {
        paramsIdx += 1
    }
    if (paramsIdx < endIdx && tokens[paramsIdx].kind === ('OPEN_CLOSURE_PARAMS' as string)) {
        while (
            paramsIdx < endIdx &&
            tokens[paramsIdx].kind !== ('CLOSE_CLOSURE_PARAMS' as string)
        ) {
            paramsIdx += 1
        }
        return paramsIdx === endIdx
            ? undefined
            : { dots: [], groups: [], closureParamsEndIdx: paramsIdx }
    }
    const dots: number[] = []
    const groups: Group[] = []
    for (const idx of topLevel(tokens, operandIdx, endIdx)) {
        const tok = tokens[idx]
        if (isOpen(tok)) {
            if (tok.kind === ('OPEN_CURLY' as string) && !isStructLiteral(idx)) {
                return undefined
            }
            groups.push({ openIdx: idx, closeIdx: closeOf(tokens, idx, endIdx) })
        } else if (tok.kind === ('DOT' as string)) {
            dots.push(idx)
        } else if (!isClose(tok) && !POSTFIX_KINDS.has(tok.kind)) {
            return undefined
        }
    }
    return { dots, groups }
}
