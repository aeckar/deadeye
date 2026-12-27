//! The spaces that Rustfmt puts around symbols.
import rustGrammar from '@/lang/rust/grammar'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { openBefore } from '@/utils/brackets'
import { spaceSymbols } from '@/utils/symbol_keys'

/** Symbols that may be part of generic arguments are left as is. */
export const spaceRustSymbols = spaceSymbols({
    grammar: rustGrammar,
    complete: [
        '==',
        '!=',
        '<=',
        '>=',
        '=>',
        '->',
        '+=',
        '-=',
        '*=',
        '/=',
        '%=',
        '&=',
        '|=',
        '^=',
        '<<=',
        '>>=',
        '&&',
        '||',
    ],
    binaryKinds: ['PLUS', 'MINUS', 'ASTERISK', 'SLASH', 'REM', 'AND', 'OR', 'XOR'],
    typeOperatorKinds: ['PLUS', 'OR', 'EQUALS'],
    typeEndKinds: ['LIFETIME', 'CLOSE_ANGLE', 'SHR', 'CLOSE_CURLY'],
    blockPrefixKinds: ['PATH_SEP', 'OPEN_ANGLE', 'TURBOFISH', 'BANG', 'DOLLAR', 'AND'],
    importKinds: ['PATH_SEP', 'USE'],
    isExcluded,
})

/**
 * Returns true if this may not be Rust, or is not formatted.
 *
 * Only looks at brackets, since finding every scope again after each key would be slow.
 */
function isExcluded(tokens: readonly Token[], idx: number): boolean {
    let isInBlock = false
    for (
        let openIdx = openBefore(tokens, idx);
        openIdx !== -1;
        openIdx = openBefore(tokens, openIdx)
    ) {
        const isBlock = tokens[openIdx].kind === ('OPEN_CURLY' as string)
        const kinds = [tokens[openIdx - 1]?.kind, tokens[openIdx - 2]?.kind] as UnknownTokenKind[]
        if (
            kinds[0] === 'HASH' || // attribute
            (kinds[0] === 'BANG' && kinds[1] === 'HASH') ||
            (kinds[0] === 'BANG' && isBlock && !isInBlock) || // usually has its own syntax
            kinds[1] === 'MACRO_RULES' ||
            kinds[1] === 'MACRO'
        ) {
            return true
        }
        isInBlock ||= isBlock
    }
    return false
}
