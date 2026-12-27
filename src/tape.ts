//! Cursor data structure.
import { Position, Range } from 'vscode'

import { Flag, FlagMatch } from '@/utils/char_type'
import { IdRule } from '@/id_rule'
import { enumerate } from '@/utils/collections'
import { reverse } from '@/utils/strings'
import { RecordSubset } from '@/utils/types'
import { isLowerLetter, isUpperLetter, isLetter } from '@/utils/char_type'

/**
 * A lightweight cursor over a string for non-linear parsing.
 *
 * Supports backtracking, lookahead, and paragraph-aware scanning.
 * Clone the tape to snapshot state and try a parsing branch cheaply.
 *
 * Whether a given instance iterates over the original string in reverse
 * is kept as an internal flag. This allows bidirectional parsing of character clusters.
 *
 * Translated from [`tape.rs`](https://github.com/aeckar/draft/blob/main/crates/draft-core/src/tape.rs)
 * by Claude Sonnet 4.6.
 *
 * # API
 *
 * Methods moving the cursor according to a predicate (`consume`, `seek`, etc.)
 * can be supplied a closer missing the second `pos` argument.
 * This is allowed and encouraged
 * (see [TypeScript FAQ](https://github.com/Microsoft/TypeScript/wiki/FAQ#why-are-functions-with-fewer-parameters-assignable-to-functions-that-take-more-parameters)).
 */
export default class Tape {
    private constructor(
        readonly raw: string,
        public pos: number,
        readonly isReversed: boolean,
        private readonly idRule: IdRule,
    ) {}

    /** The length of the remaining portion of the tape. */
    get length(): number {
        return Math.max(0, this.raw.length - this.pos)
    }

    [Symbol.iterator](): Iterator<string> {
        let pos = this.pos
        const raw = this.raw
        return {
            next(): IteratorResult<string> {
                if (pos >= raw.length) {
                    return { value: undefined, done: true }
                }
                const cur = pos
                pos += 1
                return { value: raw[cur], done: false }
            },
        }
    }

    /**
     * Returns a new instance over the original string.
     *
     * If `pos` is negative, the starting position is taken from the back of `raw`.
     */
    static over(raw: string, pos = 0, idRule = IdRule.resolve('STRICT')): Tape {
        return new this(raw, pos, false, idRule)
    }

    /** Returns true if the given character is space or tab. */
    static isWs(ch: string): boolean {
        return ch === ' ' || ch === '\t'
    }

    /** Returns true if the given character is a carriage return or line feed. */
    static isLineSep(ch: string): boolean {
        return ch === '\r' || ch === '\n'
    }

    // =========================================================================================
    // Duplication and Slicing
    // =========================================================================================

    /** Returns a new instance over a slice over the original string. */
    slice(begin: number, end = this.raw.length): Tape {
        return Tape.over(this.raw.slice(begin, end))
    }

    /** Returns a new instance over the original string up to the position of the cursor. */
    before(cursor: Position): Tape {
        return this.slice(0, cursor.character)
    }

    /**
     * Returns a new instance over the original string
     * starting from the position of the cursor.
     */
    after(cursor: Position): Tape {
        return this.slice(cursor.character)
    }

    /** Returns a snapshot of this cursor. */
    clone(): Tape {
        return new Tape(this.raw, this.pos, this.isReversed, this.idRule)
    }

    /**
     * Returns a new instance over the original string,
     * reversed and with the position reset to zero (the last position in the original sequence).
     *
     * @see {@link pinReversed}
     */
    reversed(): Tape {
        return new Tape(reverse(this.raw), 0, true, this.idRule)
    }

    /**
     * Returns a new instance over the remaining string, reversed.
     *
     * Preserves the character pointed to in the returned instance.
     *
     * @see {@link reversed}
     */
    pinReversed(): Tape {
        return new Tape(reverse(this.raw), this.raw.length - this.pos - 1, true, this.idRule)
    }

    // =========================================================================================
    // Context-Free Retrieval
    // =========================================================================================

    /** Returns the character at the given index. */
    get(idx: number): string {
        return this.raw[idx]
    }

    /** Returns a substring over the original slice from the current position. */
    rest(): string {
        return this.raw.slice(this.pos)
    }

    // =========================================================================================
    // Iteration
    // =========================================================================================

    /** Advances the current position by 1 character. */
    adv(): this {
        this.pos += 1
        return this
    }

    /** Decrements the current position by 1 character. */
    dec(): this {
        this.pos -= 1
        return this
    }

    /** Returns true if the cursor is past the last character. */
    isExhausted(): boolean {
        return this.pos >= this.raw.length
    }

    /**
     * Returns the current character, or `undefined` if `pos` is out of bounds.
     *
     * Not to be confused with `peek`, which returns the character *after* the current position.
     */
    cur(): string | undefined {
        return this.raw[this.pos]
    }

    /**
     * Returns the **current** character, if exists, before incrementing the current position.
     *
     * This function is primarily used for iteration.
     * If used for iteration, the current position may be modified concurrently.
     *
     * If the tape is exhausted, `pos` will still be incremented.
     */
    pop(): string | undefined {
        const ch = this.raw[this.pos]
        this.pos += 1
        return ch
    }

    /**
     * Returns the character at `pos + 1`, or `undefined` if that position is out of bounds.
     *
     * Not to be confused with `cur`, which returns the character at the current position.
     */
    peek(): string | undefined {
        return this.raw[this.pos + 1]
    }

    /** Returns the character at `pos - 1`, or `undefined` if that position is out of bounds. */
    peekBack(): string | undefined {
        return this.raw[this.pos - 1]
    }

    // =========================================================================================
    // Pattern Lookup
    // =========================================================================================

    /** Returns the position of the first character returning true, or -1. */
    poll(pred: (ch: string, pos: number) => boolean): number {
        for (let idx = this.pos; idx < this.raw.length; ++idx) {
            if (pred(this.raw[idx], idx)) {
                return idx
            }
        }
        return -1
    }

    /** Returns the position of the last character before the current position returning true, or -1. */
    pollBack(pred: (ch: string, pos: number) => boolean): number {
        for (let idx = this.pos; idx > 0; --idx) {
            if (pred(this.raw[idx], idx)) {
                return idx
            }
        }
        return -1
    }

    // =========================================================================================
    // Pattern Consumption
    // =========================================================================================

    /**
     * Advance `pos` until `pred` returns false for the character at the
     * current position.
     *
     * Leaves `pos` pointing at the matching character (or at `raw.length` when none matched).
     * @return the substring iterated over.
     */
    consume(pred: (ch: string, pos: number) => boolean): string {
        const end = this.poll((ch, pos) => !pred(ch, pos))
        if (end === -1) {
            const res = this.raw.slice(this.pos)
            this.pos = this.raw.length
            return res
        }
        const res = this.raw.slice(this.pos, end)
        this.pos = end
        return res
    }

    /**
     * Consumes the next, possibly empty, sequence of whitespace characters.
     *
     * @return the substring containing whitespace
     */
    consumeWs(): string {
        return this.consume(ch => Tape.isWs(ch))
    }

    /** Consumes the query starting at this position, or returns an empty string. */
    consumeAt(query: string): string {
        if (!this.isAt(query)) {
            return ''
        }
        this.pos += query.length
        return query
    }

    /** Consumes the whole identifier starting at this position, or returns an empty string. */
    consumeAtIdentifier(query: string): string {
        if (!this.isAtIdentifier(query)) {
            return ''
        }
        this.pos += query.length
        return query
    }

    /**
     * Consumes the longest query starting at this position, or returns an empty string.
     *
     * The order does not matter, even if one query is the beginning of another.
     */
    consumeEither(...queries: string[]): string {
        let longest = ''
        for (const query of queries) {
            if (query.length > longest.length && this.isAt(query)) {
                longest = query
            }
        }
        this.pos += longest.length
        return longest
    }

    /**
     * Consumes the next chunks, with whitespace possibly in betweeen them.
     *
     * This is useful for lookahead/lookbehind of potentially delimited language symbols.
     *
     * @return the matches to each chunks, as well as any whitespace between them.
     * If a match to any chunk fails, `undefined` is returned.
     *
     * @see {@link consumeChunks}
     */
    consumeChunked(chunks: string[]): string[] | undefined {
        const begin = this.pos
        const parts = []
        for (const [idx, chunk] of chunks.entries()) {
            const next = this.consumeAt(chunk)
            if (next === '') {
                this.pos = begin
                return undefined
            }
            parts.push(next)
            if (idx !== chunks.length - 1) {
                parts.push(this.consumeWs())
            }
        }
        return parts
    }

    /**
     * Consumes the next sequence of characters clusters where each character contained
     * matches `isChunkPart`. Stops once `isAtTerminator` returns `true`
     * or the next chunk is empty, in which case it is omitted.
     *
     * By default, presence of a terminator is not checked.
     *
     * @see {@link consumeChunked}
     */
    consumeChunks(
        isChunkPart: (c: string) => boolean,
        isAtTerminator: (self: this) => boolean = () => false,
    ): string[] {
        const chunks: string[] = []
        let preWsPos = this.pos
        while (!this.isExhausted() && !isAtTerminator(this)) {
            const chunk = this.consume(isChunkPart)
            if (chunk === '') {
                break
            }
            chunks.push(chunk)
            preWsPos = this.pos
            this.consumeWs()
        }
        this.pos = preWsPos // faster than `putBackWs`
        return chunks
    }

    /**
     * Consumes a string of flag characters from the current position according to the given
     * flag-expansion pairs.
     *
     * If more than one flag is matched, the returned map is ordered according to
     * how they were given. If there are no flags, the map is empty.
     * If a flag appears more than once, `undefined` is returned.
     *
     * Flags can be given as either a single character or two characters followed by `-`,
     * in which case any character with a code point between the given ones is matched.
     * These range flags can only be matched once for a given entry in `flags`.
     * To determine which specific character was matched,
     *
     * For completion matching, values should have a trailing space.
     *
     * @return the pairs whose flag was matched.
     */
    consumeFlags(
        cursor: Position,
        flagPool: RecordSubset<Flag, string>,
    ): Map<Flag, FlagMatch> | undefined {
        const expansions: [number, string, Range][] = []
        while (!this.isExhausted()) {
            let found = false
            for (const [idx, [flag, expansion]] of enumerate(flagPool)) {
                const ch = this.cur()
                if (ch === undefined) {
                    break
                }
                const isRange = flag[0] === '-'
                if (isRange) {
                    if (ch >= flag[1] && ch <= flag[2]) {
                        found = true
                    }
                } else if (ch === flag) {
                    found = true
                }
                if (found) {
                    if (expansions.some(e => e[0] === idx)) {
                        return undefined
                    }
                    const charPos = cursor.translate(0, -(this.pos + 1))
                    const range = new Range(charPos, charPos.translate(0, 1))
                    this.adv()
                    expansions.push([
                        idx,
                        isRange ? expansion.replaceAll('{}', ch) : expansion,
                        range,
                    ])
                    break
                }
            }
            if (!found) {
                break
            }
        }
        return new Map(
            expansions
                .sort((a, b) => a[0] - b[0])
                .map(([idx, expansion, range]) => [
                    Object.entries(flagPool)[idx][0] as Flag,
                    { expansion, range },
                ]),
        )
    }

    /**
     * Consumes the first key that matches from the list of key-value pairs.
     *
     * For completion matching, values should not have a trailing space.
     *
     * @return the pair whose key matched, or `undefined` if none did.
     */
    consumeMatch(pool: Record<string, string>): [string, string] | undefined {
        for (const [k, v] of Object.entries(pool)) {
            if (this.isAt(k)) {
                this.pos += k.length
                return [k, v]
            }
        }
        return undefined
    }

    /**
     * Consumes the next letter cluster from the current position
     * with a capital letter in the lowest absolute position.
     */
    consumeCapitalized(): string {
        if (this.isReversed) {
            const rest = this.consume(ch => isLowerLetter(ch))
            const first = this.cur()
            if (first === undefined || !isUpperLetter(first)) {
                return ''
            }
            this.adv()
            return first + rest
        }
        const first = this.cur()
        if (first === undefined || !isUpperLetter(first)) {
            return ''
        }
        this.adv()
        const rest = this.consume(ch => isLowerLetter(ch))
        return first + rest
    }

    // =========================================================================================
    // Pattern Restoration
    // =========================================================================================

    /**
     * Decrements `pos` until `pred` returns false for the character at the
     * current position.
     *
     * Leaves `pos` pointing at the matching character (or at `raw.length` when none matched).
     * @return the substring iterated over.
     */
    putBack(pred: (ch: string, pos: number) => boolean): string {
        const end = this.pollBack((ch, pos) => !pred(ch, pos))
        if (end === -1) {
            return ''
        }
        const res = this.raw.slice(this.pos, end)
        this.pos = end
        return res
    }

    /**
     * Decrements `pos` until a non-whitespace character is found.
     *
     * If the spanning substring has already be written to a variable,
     * its length should be subtracted from the current position instead for better performance.
     *
     * ```ts
     * tape.pos -= ws.length;
     * ```
     *
     * @return the substring containing whitespace.
     */
    putBackWs(): string {
        return this.putBack(ch => Tape.isWs(ch))
    }

    // =========================================================================================
    // Pattern Seek
    // =========================================================================================

    /**
     * Advances `pos` to the first index where `pred` is true.
     *
     * @return `true` if found and `pos` is left pointing at the match,
     * or `false` and `pos` is restored to its original value.
     */
    seek(pred: (ch: string, pos: number) => boolean): boolean {
        const found = this.poll(pred)
        if (found === -1) {
            return false
        }
        this.pos = found
        return true
    }

    /**
     * Decrements `pos` to the first index where `pred` is true.
     *
     * @return `true` if found and `pos` is left pointing at the match,
     * or `false` and `pos` is restored to its original value.
     */
    seekBack(pred: (ch: string, pos: number) => boolean): boolean {
        const found = this.pollBack(pred)
        if (found === -1) {
            return false
        }
        this.pos = found
        return true
    }

    /**
     * Advances `pos` to where `query` is found.
     *
     * @return `true` if found and `pos` is left pointing at the match,
     * or `false` and `pos` is restored to its original value.
     */
    seekAt(query: string): boolean {
        const idx = this.raw.indexOf(query, this.pos)
        if (idx === -1) {
            return false
        }
        this.pos = idx
        return true
    }

    // =========================================================================================
    // Pattern Testing
    // =========================================================================================

    /** Returns true if the current character is whitespace. */
    isAtWs(): boolean {
        if (this.isExhausted()) {
            return false
        }
        return Tape.isWs(this.raw[this.pos])
    }

    /** Returns true if the current character is a carriage return or line feed. */
    isAtLineSep(): boolean {
        if (this.isExhausted()) {
            return false
        }
        return Tape.isLineSep(this.raw[this.pos])
    }

    /**
     * Returns true if the substring starting at the current position
     * starts with `query`.
     */
    isAt(query: string): boolean {
        return this.raw.startsWith(query, this.pos)
    }

    /**
     * Returns true if this substring starting at the given position
     * starts with `query`.
     *
     * Assumes this tape is not reversed, or returns `false`.
     *
     * @returns For any character at the beginning or end of the query:
     * `false` if the adjacent character, if any, is not an identifier boundary.
     */
    isAtIdentifier(query: string): boolean {
        return this._isAtIdentifier(query, this.pos)
    }

    private _isAtIdentifier(query: string, idx: number): boolean {
        if (query === '') {
            return true
        }
        if (idx === -1) {
            return false
        }
        if (!this.raw.startsWith(query, idx)) {
            return false // checked first, since most queries do not match
        }
        if (isLetter(this.raw[idx])) {
            // check boundary before match
            const prevIdx = idx - 1
            if (prevIdx >= 0 && this.idRule.isBegin(this.raw[prevIdx])) {
                return false
            }
        }
        if (isLetter(this.raw[idx + query.length - 1])) {
            // check boundary after match
            const nextIdx = idx + query.length
            if (nextIdx < this.raw.length && this.idRule.isPart(this.raw[nextIdx])) {
                return false
            }
        }
        return true
    }

    /** Returns true if the character at the given position has clearance on its left side. */
    isLeftClear(): boolean {
        return this._isLeftClear(this.pos)
    }

    private _isLeftClear(pos: number): boolean {
        if (this.isReversed) {
            return this._isRightClear(pos)
        }
        const ch = this.raw[pos - 1]
        return ch === undefined || Tape.isWs(ch)
    }

    /** Returns true if the character at the given position has clearance on its right side. */
    isRightClear(): boolean {
        return this._isRightClear(this.pos)
    }

    private _isRightClear(pos: number): boolean {
        if (this.isReversed) {
            return this._isLeftClear(pos)
        }
        const ch = this.raw[pos + 1]
        return ch === undefined || Tape.isWs(ch)
    }

    /**
     * Returns true if the character cluster whose last character is at
     * the current position has the correct clearance to be a closer
     * (has clearance on either side).
     *
     * Assumes the current position is at the last character in the cluster.
     */
    isAnyClear(begin: number): boolean {
        return this._isLeftClear(begin) || this.isRightClear()
    }
}
