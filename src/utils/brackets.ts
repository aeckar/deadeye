import { Token, UnknownTokenKind } from '@/schema/syntax'
import { BRACS, CURLIES, PARENS } from '@/utils/constants'

const OPEN_KINDS: ReadonlySet<UnknownTokenKind> = new Set([PARENS[0], BRACS[0], CURLIES[0]])
const CLOSE_KINDS: ReadonlySet<UnknownTokenKind> = new Set([PARENS[1], BRACS[1], CURLIES[1]])

/** Unlike {@link Token.isOpenBracket}, excludes `<`, which may also be an operator. */
export function isOpen(tok: Token | undefined): boolean {
    return tok !== undefined && OPEN_KINDS.has(tok.kind)
}

/** Unlike {@link Token.isCloseBracket}, excludes `>`, which may also be an operator. */
export function isClose(tok: Token | undefined): boolean {
    return tok !== undefined && CLOSE_KINDS.has(tok.kind)
}

/** Returns the index of the bracket closing the one at `openIdx`, or -1 if there is none. */
export function closeOf(tokens: readonly Token[], openIdx: number, endIdx = tokens.length): number {
    let depth = 0
    for (let idx = openIdx; idx < endIdx; ++idx) {
        if (isOpen(tokens[idx])) {
            depth += 1
        } else if (isClose(tokens[idx])) {
            depth -= 1
            if (depth === 0) {
                return tokens[idx].bracketHash === ~tokens[openIdx].bracketHash ? idx : -1
            }
        }
    }
    return -1
}

/** Returns the index of the nearest bracket enclosing the given index, or -1 if there is none. */
export function openBefore(tokens: readonly Token[], startIdx: number): number {
    let depth = 0
    for (let idx = startIdx - 1; idx >= 0; --idx) {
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
