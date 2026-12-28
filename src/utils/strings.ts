import { Interval } from '@/services/interval_tree_service'

/** Returns a copy of this string when reversed. */
export function reverse(s: string): string {
    return s.split('').reverse().join('')
}

/** Left or right. */
export type Direction = 'left' | 'right'

/** A range of indices. */
export class Span {
    /** The index of the first element. */
    readonly begin: number

    /** The index of the last element (exclusive). */
    readonly end: number

    /**
     * The interval between the indices of the first and last elements (exclusive).
     *
     * # Implementation
     *
     * This property is implemented as a field instead of a getter to
     * avoid allocating a new array each time.
     */
    readonly interval: Interval

    constructor(begin: number, end: number) {
        this.begin = begin
        this.end = end
        this.interval = [this.begin, this.end]
    }

    get length(): number {
        return this.end - this.begin
    }

    toString(): string {
        return `(${this.begin}:${this.end})`
    }

    includes(idx: number): boolean {
        return idx >= this.begin && idx < this.end
    }
}

/** Returns a hash of the string using the FNV-1a 32-bit algorithm.  */
export function hashCode(s: string): number {
    let hash = 0x811c9dc5 // FNV-1a 32-bit offset basis
    for (let idx = 0; idx < s.length; ++idx) {
        hash ^= s.charCodeAt(idx)
        // multiply by FNV-1a 32-bit prime (0x01000193) using bitwise shifts
        hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)
    }
    return hash >>> 0 // convert to unsigned 32-bit integer
}

/** Returns the whitespace at the beginning of the line that contains the offset. */
export function indentAt(text: string, offset: number): string {
    const begin = text.lastIndexOf('\n', offset - 1) + 1
    return /[ \t]*/.exec(text.slice(begin, offset))![0]
}

/** Returns the string with regex special characters replaced as escapes. */
export function escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
