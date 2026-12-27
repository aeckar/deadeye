//! Schema and utilities for rules that change what a key does.
//!
//! Like completion resolvers, rules only describe an edit. It is applied by a service.
import { Token } from '@/schema/syntax'
import Scope from '@/scope'

/** Captures the local context directly before a key is inserted. */
export type KeyContext = {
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

    /** If true, the same rule was already applied to the same key. */
    readonly isNested: boolean

    /** If true, any rule was already applied to the same key. */
    readonly isEdited: boolean

    /** If true, a revertible edit was just reverted because the same key was typed again. */
    readonly isRepeated: boolean
}

/** Replaces a range of text, using offsets from before any other edit is applied. */
export type LineEdit = {
    readonly begin: number
    readonly end: number
    readonly text: string
}

/** Edits to a document, and where they leave the cursor. */
export type CursorEdit = {
    /** Sorted by position, and never overlapping. */
    readonly edits: readonly LineEdit[]

    /** The offset of the cursor after every edit is applied. */
    readonly cursor: number
}

/** The result of a {@link KeyRule}. */
export type KeyEdit = CursorEdit & {
    /** If true, the edits take the place of the key. */
    readonly skipsKey: boolean

    /** Any of these characters is ignored if typed directly afterward. */
    readonly skipsNext?: string

    /** If true, typing the same key directly afterward restores the text. No other rule is applied. */
    readonly isRevertible?: boolean

    /** If true, this is undone along with the text that was typed before. */
    readonly isMinor?: boolean
}

/**
 * Returns what to change before a key is inserted, or `undefined` if there is nothing to change.
 *
 * Called again with the updated text until nothing is left to change or the key is skipped.
 */
export type KeyRule = (ctx: KeyContext) => KeyEdit | undefined

/** @see {@link KeyRuleset} */
export type KeyRulesetConfig = {
    /** @see {@link KeyRuleset.rules} */
    readonly rules: readonly KeyRule[]

    /** @see {@link KeyRuleset.configFiles} */
    readonly configFiles: readonly string[]

    /** @see {@link KeyRuleset.readLimit} */
    readonly readLimit: (contents: string) => number | undefined
}

/** Specifies what keys do in a certain language. */
export class KeyRuleset {
    private constructor(
        /** Applied in order, each to the result of the last. */
        readonly rules: readonly KeyRule[],

        /** Files of the formatter that may specify the maximum length of a line, by precedence. */
        readonly configFiles: readonly string[],

        /** Returns the maximum length of a line given the contents of a configuration file. */
        readonly readLimit: (contents: string) => number | undefined,
    ) {}

    static newInstance(cfg: KeyRulesetConfig): KeyRuleset {
        return new this(cfg.rules, cfg.configFiles, cfg.readLimit)
    }
}

/** How often a rule can be applied to a single key. */
const MAX_EDITS = 6

/**
 * Yields every edit to be made for a single key.
 *
 * Each must be applied before the next is requested, since the context is read again every time.
 */
export function* keyEdits(
    rules: readonly KeyRule[],
    context: (flags: Pick<KeyContext, 'isNested' | 'isEdited'>) => KeyContext,
): Generator<KeyEdit, void> {
    let isEdited = false
    for (const rule of rules) {
        for (let count = 0; count < MAX_EDITS; ++count) {
            const found = rule(context({ isNested: count > 0, isEdited }))
            if (!found) {
                break
            }
            yield found
            if (found.skipsKey || found.isRevertible) {
                return
            }
            isEdited = true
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

/** Returns the smallest edit that turns the first text into the second. */
export function findEdit(from: string, to: string): LineEdit {
    const length = Math.min(from.length, to.length)
    let begin = 0
    while (begin < length && from[begin] === to[begin]) {
        begin += 1
    }
    let rest = 0
    while (rest < length - begin && from.at(-rest - 1) === to.at(-rest - 1)) {
        rest += 1
    }
    return { begin, end: from.length - rest, text: to.slice(begin, to.length - rest) }
}
