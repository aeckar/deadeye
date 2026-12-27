import rustGrammar from '@/lang/rust/grammar'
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
    for (const idx of rustGrammar.topLevel(tokens, operandIdx, endIdx)) {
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
