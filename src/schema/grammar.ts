//! Schema for what rules shared between languages need to know about the tokens of each.
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { closeOf, isClose, isOpen } from '@/utils/brackets'
import { ANGLES } from '@/utils/constants'

/** @see {@link Grammar} */
export type GrammarConfig = {
    /** @see {@link Grammar.operandKinds} */
    readonly operandKinds: readonly UnknownTokenKind[]

    /** @see {@link Grammar.itemEndKinds} */
    readonly itemEndKinds?: readonly UnknownTokenKind[]

    /** @see {@link Grammar.angleDepths} */
    readonly angleDepths?: Readonly<Record<UnknownTokenKind, number>>

    /** @see {@link Grammar.pairs} */
    readonly pairs?: Readonly<Record<UnknownTokenKind, UnknownTokenKind>>
}

/** Specifies the role of tokens in expressions, and finds the ones that are nested. */
export class Grammar {
    private constructor(
        /** Tokens that may end an operand. */
        readonly operandKinds: ReadonlySet<UnknownTokenKind>,

        /** Tokens that a type or an item in a list may end with, besides operands. */
        readonly itemEndKinds: ReadonlySet<UnknownTokenKind>,

        /** How many more angle brackets are opened by each token than closed. */
        private readonly angleDepths: Readonly<Record<UnknownTokenKind, number>>,

        /** Tokens that enclose others without being brackets, by the one that opens them. */
        private readonly pairs: Readonly<Record<UnknownTokenKind, UnknownTokenKind>>,
    ) {}

    static newInstance(cfg: GrammarConfig): Grammar {
        return new this(
            new Set(cfg.operandKinds),
            new Set(cfg.itemEndKinds),
            cfg.angleDepths ?? {},
            cfg.pairs ?? {},
        )
    }

    /** Returns how many more angle brackets are opened by this token than closed. */
    angleDepth(tok: Token): number {
        return this.angleDepths[tok.kind] ?? 0
    }

    /**
     * Returns true if this token begins generic arguments or parameters.
     *
     * Unlike them, comparisons have a space before `<` when formatted.
     */
    isOpenAngle(tokens: readonly Token[], idx: number): boolean {
        const tok = tokens[idx]
        const { kind }: { kind: UnknownTokenKind } = tok
        return (
            this.angleDepth(tok) > 0 && (kind !== ANGLES[0] || tokens[idx - 1]?.end === tok.begin)
        )
    }

    /** Returns the index after the angle bracket closing the one at `openIdx`, or `endIdx` if there is none. */
    anglesEnd(tokens: readonly Token[], openIdx: number, endIdx: number): number {
        let depth = 0
        for (let idx = openIdx; idx < endIdx; ++idx) {
            depth += this.angleDepth(tokens[idx])
            if (depth <= 0) {
                return idx + 1
            }
        }
        return endIdx
    }

    /**
     * Returns the indices of every token that is not nested. Includes brackets, but not their contents.
     *
     * Stops at the first bracket that closes one opened before `startIdx`.
     *
     * Angle brackets are only recognized if they are closed.
     */
    topLevel(tokens: readonly Token[], startIdx: number, endIdx: number): number[] {
        const found: number[] = []
        for (let idx = startIdx; idx < endIdx && !isClose(tokens[idx]); ++idx) {
            const closeKind: string | undefined = this.pairs[tokens[idx].kind]
            found.push(idx)
            if (isOpen(tokens[idx])) {
                const closeIdx = closeOf(tokens, idx, endIdx)
                if (closeIdx === -1) {
                    break
                }
                idx = closeIdx
                found.push(idx)
            } else if (this.isOpenAngle(tokens, idx)) {
                const closeIdx = this.anglesEnd(tokens, idx, endIdx) - 1
                idx = this.angleDepth(tokens[closeIdx]) < 0 ? closeIdx : idx
            } else if (closeKind !== undefined) {
                while (idx + 1 < endIdx && tokens[idx].kind !== closeKind) {
                    idx += 1
                }
            }
        }
        return found
    }

    /** Returns true if this range ends inside of angle brackets or another pair of tokens. */
    isUnclosed(tokens: readonly Token[], startIdx: number, endIdx: number): boolean {
        const closeKinds = Object.values(this.pairs)
        let isInPair = false
        let depth = 0
        for (let idx = startIdx; idx < endIdx; ++idx) {
            const { kind } = tokens[idx]
            if (this.pairs[kind] !== undefined) {
                isInPair = true
            } else if (closeKinds.includes(kind)) {
                isInPair = false
            }
            const change = this.angleDepth(tokens[idx])
            if (change < 0 || this.isOpenAngle(tokens, idx)) {
                depth += change
            }
        }
        return isInPair || depth > 0
    }
}
