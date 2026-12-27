import { inferType } from '@/lang/rust/infer_type'
import rustLanguage from '@/lang/rust/syntax'
import rustScopes from '@/lang/rust/scopes'
import { CompletionContext } from '@/schema/completions'
import { ScopeKind } from '@/schema/scopes'
import { Token } from '@/schema/syntax'
import { toPascalCase, toScreamCase, toSnakeCase } from '@/utils/char_type'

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

/** A name written as separate words. */
export type NameMatch = {
    /** The name, formatted according to what is being declared. */
    readonly name: string

    /** The most probable type, or a placeholder. */
    readonly type: string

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
 * Returns the name being declared directly before the cursor, if it is either:
 * - Two or more words followed by a space: `let my var `
 * - One or more words followed by `is`: `let my var is`
 *
 * Neither is ever valid Rust, so ordinary code is not matched.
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
    } else if (words.length < 2 || !/\S $/.test(left)) {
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
    const name = needsType ? toScreamCase(chunks) : toSnakeCase(chunks)
    if (rustLanguage.tokenize(name)[0].kind !== 'ID') {
        return undefined // keyword, or begins with a digit
    }
    return {
        name,
        type: inferType(chunks) ?? 'Type',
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
