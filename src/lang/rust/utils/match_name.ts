//! Combines separate words into a name, formatted according to what it refers to.
//!
//! Each function is used by its own completion, listed here from most to least specific:
//! - `matchItemName`: Types and modules, such as `struct my type`
//! - `matchName`: Variables, constants, parameters and fields, which may be given a type
//!   by `infer_type.ts`
//! - `matchWords`: Names anywhere else
//!
//! `joinWords` does the same for the keys that finish code, `finish_statement.ts`
//! and `finish_item.ts`.
//!
//! Since `matchWords` accepts almost any words, its completion must be declared last. It also skips
//! those in `prefixes.ts`, so that the name of a function to be extracted is left
//! to `extract_function.ts`.
import rustScopes from '@/lang/rust/scopes'
import rustLanguage from '@/lang/rust/syntax'
import { CODE_END } from '@/lang/rust/utils/extract_function'
import { inferType } from '@/lang/rust/utils/infer_type'
import { COMPLETION_PREFIXES } from '@/lang/rust/utils/prefixes'
import { CompletionContext } from '@/schema/completions'
import { ScopeKind } from '@/schema/scopes'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { toPascalCase, toScreamCase, toSnakeCase } from '@/utils/char_type'
import { ENDS_IN_SPACE } from '@/utils/constants'

const WORDS = /(?:\p{XID_Continue}+\s+)*\p{XID_Continue}+$/u

/** The declaration of an item, with its keyword and name captured. */
const ITEM_NAME =
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|union|trait|mod)\s+((?:\p{XID_Continue}+\s+)*\p{XID_Continue}+\s*)$/u

/** Keywords that declare an item, which is not a field even if directly before `{`. */
const ITEMS: readonly string[] = ['struct', 'enum', 'union', 'trait', 'mod']

/** Keywords that declare a variable or constant. */
const BINDINGS: readonly string[] = ['let', 'const', 'static']

/** Keywords that may come before a name, but are not part of it. */
const MODIFIERS: readonly string[] = ['pub', 'mut', 'ref']

/** Keywords that mean the words are not a name, such as in `const unsafe fn`. */
const NOT_NAMES: readonly string[] = [...BINDINGS, ...MODIFIERS, 'fn', 'unsafe', 'async', 'extern']

/** Tokens before a parameter or field, if on the same line. */
const FIELD_BEGIN: readonly string[] = [
    'OPEN_PAREN',
    'OPEN_CURLY',
    'OPEN_CLOSURE_PARAMS',
    'COMMA',
    'CLOSE_BRAC', // attribute
    'CLOSE_PAREN', // `pub(crate)`
]

/** Tokens before `const` where it does not declare a constant. */
const NOT_CONST: readonly string[] = ['ASTERISK', 'OPEN_ANGLE', 'COMMA']

/** Tokens that directly come before the name of a type being declared. */
const TYPE_KEYWORDS: ReadonlySet<UnknownTokenKind> = new Set(['STRUCT', 'ENUM', 'UNION', 'TRAIT'])

/** A single name, keyword or number. */
export const WORD = /^\p{XID_Continue}+$/u

/** Keywords that may come directly after a name in valid code, so these are never part of one. */
const AFTER_NAME: ReadonlySet<UnknownTokenKind> = new Set([
    'AS',
    'IN',
    'IF',
    'ELSE',
    'FOR',
    'WHERE',
])

/** Tokens that the name of a type may directly follow, regardless of the scope. */
const TYPE_BEGIN: ReadonlySet<UnknownTokenKind> = new Set([
    'STRUCT',
    'ENUM',
    'UNION',
    'TRAIT',
    'IMPL',
    'TYPE',
    'DYN',
    'AS',
    'THIN_ARROW',
])

/** Scopes where every name is assumed to be that of a type or enum variant. */
const TYPE_SCOPES: readonly string[] = [
    'enum',
    'typeAnno',
    'typeAlias',
    'typeArgs',
    'typeParams',
    'fnTypeArgs',
    'fnTypeParams',
    'returnType',
    'where',
    'structTuple',
    'enumEntryTuple',
    'implTarget',
]

/** A name written as separate words. */
export type NameMatch = {
    /** The name, formatted according to what is being declared. */
    readonly name: string

    /** The most probable type, or `null` if it cannot be inferred. */
    readonly type: string | null

    /** The number of characters between the beginning of the name and the cursor. */
    readonly length: number

    /** If true, declares a variable or constant, instead of a parameter or field. */
    readonly isBinding: boolean

    /** If true, a type cannot be left out. */
    readonly needsType: boolean

    /** If true, the words were followed by `is`. */
    readonly isTyped: boolean
}

/**
 * Returns the name being declared directly before the cursor, if it is one of the following:
 * - Two or more words followed by a space: `let my var `
 * - One or more words followed by `is`: `let my var is`
 * - A single word followed by a space, if this is a variable or constant: `let a `
 */
export function matchName(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
): NameMatch | undefined {
    const left = ctx.left().rest()
    const found = WORDS.exec(left.trimEnd())
    if (!found) {
        return undefined
    }
    const words = [...found[0].matchAll(/\S+/g)].map(e => ({ text: e[0], begin: e.index }))
    const { document, tokens } = ctx.docInfo
    const lineBegin = document.offsetAt(ctx.cursor.with({ character: 0 }))
    const firstIdx = Token.findNearest(tokens, lineBegin + found.index, 'right')
    if (tokens[firstIdx]?.begin !== lineBegin + found.index) {
        return undefined // inside of a comment or string
    }
    const prev = tokens[firstIdx - 1]
    const prevKind = prev && prev.begin >= lineBegin ? prev.kind : undefined
    const bindingIdx = words.findIndex(e => BINDINGS.includes(e.text))
    const isBinding = bindingIdx !== -1
    const keyword = words[bindingIdx]?.text
    if (isBinding) {
        if (keyword === 'const' && prevKind !== undefined && NOT_CONST.includes(prevKind)) {
            return undefined
        }
        words.splice(0, bindingIdx + 1)
    } else if (
        !ctx.isNearestScope(['fnParams', 'closureParams', 'struct', 'enumEntryStruct']) ||
        (prevKind !== undefined && !FIELD_BEGIN.includes(prevKind))
    ) {
        return undefined
    }
    while (words.length !== 0 && MODIFIERS.includes(words[0].text)) {
        words.shift()
    }
    const isTyped = words.length > 1 && words.at(-1)!.text === 'is' && !left.endsWith(' ')
    if (isTyped) {
        words.pop()
    } else if (words.length < (isBinding ? 1 : 2) || !ENDS_IN_SPACE.test(left)) {
        return undefined
    }
    const chunks = words.map(e => e.text)
    if (!isBinding && ITEMS.includes(chunks[0])) {
        return undefined
    }
    if (chunks.some(e => NOT_NAMES.includes(e))) {
        return undefined
    }
    const needsType = keyword === 'const' || keyword === 'static'
    const isWritten = !isTyped && chunks.length === 1 && !needsType
    const name = isWritten ? chunks[0] : needsType ? toScreamCase(chunks) : toSnakeCase(chunks)
    if (chunks[0] !== '_' && rustLanguage.tokenize(name)[0].kind !== 'ID') {
        return undefined // keyword, or begins with a digit
    }
    return {
        name,
        type: inferType(chunks) ?? null,
        length: left.length - found.index - words[0].begin,
        isBinding,
        needsType,
        isTyped,
    }
}

/** The name of an item written as separate words. */
export type ItemNameMatch = {
    /** The keyword that declares the item. */
    readonly keyword: string

    /** The name, formatted according to what is being declared. */
    readonly name: string

    /** The number of characters between the beginning of the name and the cursor. */
    readonly length: number
}

/**
 * Returns the name of the type or module being declared, given the line before the cursor.
 *
 * A single word is also formatted.
 */
export function matchItemName(left: string): ItemNameMatch | undefined {
    const found = ITEM_NAME.exec(left)
    if (!found) {
        return undefined
    }
    const [, keyword, words] = found
    const chunks = words.split(/[\s_]+/).filter(e => e !== '')
    const name = keyword === 'mod' ? toSnakeCase(chunks) : toPascalCase(chunks)
    return rustLanguage.tokenize(name)[0]?.kind === 'ID'
        ? { keyword, name, length: words.length }
        : undefined
}

/** Any other name written as separate words. */
export type WordsMatch = {
    /** The name, formatted according to what it most likely refers to. */
    readonly name: string

    /** The offset of the first word. */
    readonly begin: number

    /** The offset after the last word, which excludes any spaces after it. */
    readonly end: number
}

/**
 * Returns the name formed by two or more words directly before the cursor.
 *
 * Unlike {@link matchName}, the name may be used anywhere, instead of only where it is declared.
 * Since names are never next to each other in valid Rust, ordinary code is not matched.
 */
export function matchWords(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
): WordsMatch | undefined {
    if (!ENDS_IN_SPACE.test(ctx.left().rest())) {
        return undefined
    }
    const { document, tokens } = ctx.docInfo
    const end = document.offsetAt(ctx.cursor.translate(0, -ctx.keyIn.length))
    const endIdx = Token.indexFrom(tokens, end)
    return tokens[endIdx - 1]?.end === end ? joinWords(ctx, endIdx) : undefined
}

/**
 * Returns the name formed by the words up to the given token, which must be in the line of the
 * cursor. After `struct` and alike, a single word is also formatted.
 *
 * @param endIdx The token after the last word.
 */
export function joinWords(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
    endIdx: number,
): WordsMatch | undefined {
    if (/^\p{XID_Continue}/u.test(ctx.right().rest()) || ctx.inScope(['macroRules', 'procMacro'])) {
        return undefined
    }
    const { docInfo } = ctx
    const { text, tokens } = docInfo
    let startIdx = endIdx
    while (startIdx > 0 && isPart(startIdx - 1)) {
        startIdx -= 1
    }
    while (startIdx < endIdx && tokens[startIdx].kind !== ('ID' as string)) {
        startIdx += 1 // keywords before the name, such as `return`
    }
    const chunks = tokens.slice(startIdx, endIdx).map(e => text.slice(e.begin, e.end))
    const prevKind: UnknownTokenKind = tokens[startIdx - 1]?.kind ?? 'UNKNOWN'
    if (chunks.length === 1 && TYPE_KEYWORDS.has(prevKind)) {
        chunks.push(
            ...chunks
                .pop()!
                .split('_')
                .filter(e => e !== ''),
        )
    } else if (chunks.length < 2 || hasPrefix() || isRawPointer()) {
        return undefined
    }
    const { begin } = tokens[startIdx]
    const { end } = tokens[endIdx - 1]
    const name = formatName()
    return name !== text.slice(begin, end) && rustLanguage.tokenize(name)[0]?.kind === 'ID'
        ? { name, begin, end }
        : undefined

    /** Returns true if the token is a word that may be part of the same name as the next one. */
    function isPart(idx: number): boolean {
        const tok = tokens[idx]
        return (
            !AFTER_NAME.has(tok.kind) &&
            WORD.test(text.slice(tok.begin, tok.end)) &&
            (idx === endIdx - 1 || /^[ \t]+$/.test(text.slice(tok.end, tokens[idx + 1].begin)))
        )
    }

    /** Returns true if any of the words begins another completion that uses the ones after it. */
    function hasPrefix(): boolean {
        return chunks
            .slice(0, -1)
            .some(
                (e, idx) =>
                    COMPLETION_PREFIXES.includes(e) &&
                    CODE_END.includes(tokens[startIdx + idx - 1]?.kind),
            )
    }

    /** Returns true if these are the operator `&raw const` or `&raw mut`, and its operand. */
    function isRawPointer(): boolean {
        return prevKind === 'AND' && chunks[0] === 'raw' && ['const', 'mut'].includes(chunks[1])
    }

    function formatName(): string {
        const isPointer = tokens[startIdx - 2]?.kind === 'ASTERISK' // `*const T`
        if ((prevKind === 'CONST' && !isPointer) || prevKind === 'STATIC') {
            return toScreamCase(chunks)
        }
        return isType() ? toPascalCase(chunks) : toSnakeCase(chunks)
    }

    function isType(): boolean {
        if (ctx.inScope('useImport')) {
            return false // most likely a module
        }
        // not the nearest to the cursor, since a word such as `type` may begin one
        const scope = docInfo.selectScopes(tokens[startIdx].begin).at(-1)
        return (
            TYPE_BEGIN.has(prevKind) ||
            TYPE_SCOPES.includes(scope?.kind ?? '') ||
            (prevKind === 'FOR' && /\bimpl\b/.test(ctx.left().rest())) ||
            beginsTypeArgs()
        )
    }

    /** Unlike type arguments, comparisons have a space before `<` when formatted. */
    function beginsTypeArgs(): boolean {
        return (
            prevKind === 'TURBOFISH' ||
            (prevKind === 'OPEN_ANGLE' && tokens[startIdx - 2]?.end === tokens[startIdx - 1].begin)
        )
    }
}
