//! Types text the same way as the editor, without opening one.
import rustKeys from '@/lang/rust/keys'
import rustScopes from '@/lang/rust/scopes'
import rustLanguage from '@/lang/rust/syntax'
import { applyEdits, KeyEdit, keyEdits, KeyRule } from '@/schema/key_edits'
import { Token } from '@/schema/syntax'
import { bracketRules } from '@/utils/bracket_keys'

const PAIRS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '"': '"' }

const tokensOf = cached(rustLanguage.tokenize.bind(rustLanguage) as (text: string) => Token[])
const scopesOf = cached((tokens: readonly Token[]) => rustScopes.extractScopes(tokens))

type Options = {
    readonly rules?: readonly KeyRule[]
    readonly limit?: number | null
    readonly eol?: string
}

/** Types each key at `|` in Rust code, and returns the text with `|` at the cursor. */
export function typeKeys(marked: string, keys: string, options: Options = {}): string {
    const { rules = rustKeys.rules, limit = null, eol = '\n' } = options
    let cursor = marked.indexOf('|')
    let text = marked.slice(0, cursor) + marked.slice(cursor + 1)
    let last: { found: KeyEdit; keyIn: string; text: string; cursor: number } | undefined
    for (const keyIn of keys) {
        const { found: lastFound } = last ?? {}
        const isRepeated = lastFound?.isRevertible === true && last?.keyIn === keyIn
        if (lastFound?.skipsNext?.includes(keyIn)) {
            last = undefined
            continue
        }
        if (isRepeated) {
            ;({ text, cursor } = last!)
        }
        last = undefined
        const old = { keyIn, text, cursor }
        let skipsKey = false
        const pool = keyEdits([...rules, ...bracketRules], flags => {
            const tokens = tokensOf(text)
            return {
                ...flags,
                text,
                tokens,
                scopesAt: e =>
                    scopesOf(tokens)
                        .search([e, e + 1])
                        .sort((a, b) => a.begin - b.begin),
                cursor,
                keyIn,
                limit,
                indent: '    ',
                eol,
                isRepeated,
            }
        })
        for (const found of pool) {
            text = applyEdits(text, found.edits)
            cursor = found.cursor
            skipsKey = found.skipsKey
            last = { found, ...old }
        }
        if (!skipsKey) {
            insert(keyIn)
        }
    }
    return text.slice(0, cursor) + '|' + text.slice(cursor)

    /** Inserts a key, and closes brackets and quotes. */
    function insert(keyIn: string) {
        const next = text[cursor]
        const isInText = tokensOf(text).some(
            e => /STRING|COMMENT/.test(e.kind) && e.begin < cursor && e.end >= cursor,
        )
        if (isInText && next === keyIn && ')]}'.includes(keyIn)) {
            cursor += 1 // the editor closed this itself
            return
        }
        const isClosed =
            !(isInText && keyIn === '"') && (next === undefined || /[\s)\]};:.,=>]/.test(next))
        const close = isClosed ? (PAIRS[keyIn] ?? '') : ''
        text = text.slice(0, cursor) + keyIn + close + text.slice(cursor)
        cursor += keyIn.length
    }
}

/** Remembers the last result. */
function cached<T, R>(f: (arg: T) => R): (arg: T) => R {
    let last: { arg: T; result: R } | undefined
    return arg => {
        if (last?.arg !== arg) {
            last = { arg, result: f(arg) }
        }
        return last!.result
    }
}
