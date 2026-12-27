//! Line breaking schema and utilities.
//!
//! Like completion resolvers, line breakers only describe an edit. It is applied by a service.
import { Token } from '@/schema/syntax'
import Scope from '@/scope'

/** Captures the local context directly before a key is inserted. */
export type LineBreakContext = {
    readonly text: string
    readonly tokens: readonly Token[]

    /** Returns every scope at the given offset, ordered from farthest to nearest. */
    readonly scopesAt: (offset: number) => readonly Scope<string>[]

    /** The offset where the key is to be inserted. */
    readonly cursor: number

    readonly keyIn: string

    /** The maximum length of a line, or `null` if there is none. */
    readonly limit: number | null

    /** A single level of indentation. */
    readonly indent: string

    readonly eol: string

    /** If true, the current line is part of one that was broken by the same key. */
    readonly isNested: boolean
}

/** Replaces a range of text, using offsets from before any other edit is applied. */
export type LineEdit = {
    readonly begin: number
    readonly end: number
    readonly text: string
}

/** The result of a {@link LineBreaker}. */
export type LineBreak = {
    /** Sorted by position, and never overlapping. */
    readonly edits: readonly LineEdit[]

    /** The offset of the cursor after every edit is applied. */
    readonly cursor: number

    /** If true, the edits take the place of the key. */
    readonly skipsKey: boolean

    /** If true, a space or line break typed directly afterward is ignored. */
    readonly skipsNextWs: boolean
}

/**
 * Returns how to break the current line before a key is inserted,
 * or `undefined` if it should be left as is.
 *
 * Called again with the updated text until nothing is left to break or the key is skipped,
 * so only the outermost construct should be broken each time.
 */
export type LineBreaker = (ctx: LineBreakContext) => LineBreak | undefined

/** Specifies how lines are broken while typing. */
export type LineBreakConfig = {
    readonly breaker: LineBreaker

    /** Files of the formatter that may specify the maximum length of a line, by precedence. */
    readonly configFiles: readonly string[]

    /** Returns the maximum length of a line given the contents of a configuration file. */
    readonly readLimit: (contents: string) => number | undefined
}

/** How often a line can be broken by a single key. */
const MAX_BREAKS = 6

/**
 * Yields every break to be made for a single key.
 *
 * Each must be applied before the next is requested, since the context is read again every time.
 */
export function* lineBreaks(
    breaker: LineBreaker,
    context: (isNested: boolean) => LineBreakContext,
): Generator<LineBreak, void> {
    for (let count = 0; count < MAX_BREAKS; ++count) {
        const found = breaker(context(count > 0))
        if (!found) {
            return
        }
        yield found
        if (found.skipsKey) {
            return
        }
    }
}

/** Returns the text after every edit is applied. */
export function applyEdits(text: string, edits: readonly LineEdit[]): string {
    let result = ''
    let pos = 0
    for (const { begin, end, text: inserted } of edits) {
        result += text.slice(pos, begin) + inserted
        pos = end
    }
    return result + text.slice(pos)
}
