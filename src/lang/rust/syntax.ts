import { IdRule } from '@/id_rule'
import { Syntax, Token } from '@/schema/syntax'
import Tape from '@/tape'
import { TRIVIA } from '@/utils/constants'

// Whether `|` opens or closes `|params|` is derived from the previous tokens.
// Nesting is not tracked because Rust's grammar never lets one closure's parameter list
// contain another bare `|` (closure *types* in signatures use `Fn(..) -> ..`, not sigil form).
//
// The `||` of a closure without parameters is matched as an opener followed by a closer.
export const { openClosureParams, closeClosureParams } = (() => {
    // Tokens that cannot be inside a parameter list.
    // Limits how far an unfinished list (e.g. `let a = |x`) can affect the code after it.
    // Does not include `CONST`, since parameters may be pointers (`*const T`).
    const PARAMS_END: readonly string[] = ['CLOSE_CLOSURE_PARAMS', 'LET', 'FN']

    // Heuristic: tokens after which `|` starts a new expression
    // (and therefore opens params) rather than continuing one as bitwise-or.
    const EXPR_BEGIN: readonly string[] = [
        'FAT_ARROW',
        'AND_AND',
        'OR_OR',
        'EQUALS',
        'COMMA',
        'SEMICOLON',
        'COLON',
        'OPEN_PAREN',
        'OPEN_BRAC',
        'OPEN_CURLY',
        'CLOSE_CLOSURE_PARAMS', // closure returning a closure
        'AND', // `&|x| ..`
        'MUT', // `&mut |x| ..`
        'RETURN',
        'BREAK',
        'MOVE',
        'ASYNC',
        'STATIC',
    ]

    return {
        openClosureParams(tape: Tape, tokens: readonly Token[]): string {
            if (!tape.isAt('|') || !expectsExpr(tokens) || isInParams(tokens)) {
                return ''
            }
            return tape.consumeAt('|')
        },
        closeClosureParams(tape: Tape, tokens: readonly Token[]): string {
            if (!tape.isAt('|') || !isInParams(tokens)) {
                return ''
            }
            return tape.consumeAt('|')
        },
    }

    function expectsExpr(tokens: readonly Token[]): boolean {
        let idx = tokens.length - 1
        while (idx >= 0 && (TRIVIA as readonly string[]).includes(tokens[idx].kind)) {
            idx -= 1
        }
        return idx < 0 || EXPR_BEGIN.includes(tokens[idx].kind)
    }

    function isInParams(tokens: readonly Token[]): boolean {
        for (let idx = tokens.length - 1; idx >= 0; --idx) {
            const kind: string = tokens[idx].kind
            if (kind === 'OPEN_CLOSURE_PARAMS') {
                return true
            }
            if (PARAMS_END.includes(kind)) {
                return false
            }
        }
        return false
    }
})()

/**
 * Nesting-aware block comment.
 *
 * Rust nests `／* *／`, unlike C.
 */
// ／ = U+FF0F
export function blockComment(tape: Tape): string {
    if (!tape.isAt('/*')) {
        return ''
    }
    const begin = tape.pos
    tape.pos += 2
    let depth = 1
    while (depth > 0 && !tape.isExhausted()) {
        if (tape.isAt('/*')) {
            depth += 1
            tape.pos += 2
        } else if (tape.isAt('*/')) {
            depth -= 1
            tape.pos += 2
        } else {
            tape.adv()
        }
    }

    // Unterminated: consume to EOF rather than fail, so recovery doesn't
    // re-tokenize whatever's inside the dangling comment as code.
    return tape.raw.slice(begin, tape.pos)
}

export const rustLanguage = Syntax.newInstance({
    $idRule: [
        IdRule.resolve('C_LIKE').beginPool,
        IdRule.resolve('C_LIKE').partPool + '#', // `#` for raw identifiers
        true, // names may contain non-ASCII letters
    ],
    $ignore: /\s*/y,

    // Generics: `Vec<Vec<u8>>`, `Vec<<T as X>::Y>`, `let x: Vec<u8>= y`
    // Shifts inside const generics (`Foo<{ 1 << 2 }>`) are misread as open brackets.
    $split: {
        SHL: ['OPEN_ANGLE', 'OPEN_ANGLE'],
        SHR: ['CLOSE_ANGLE', 'CLOSE_ANGLE'],
        SHR_ASSIGN: ['CLOSE_ANGLE', 'CLOSE_ANGLE', 'EQUALS'],
        GE: ['CLOSE_ANGLE', 'EQUALS'],
        TURBOFISH: ['OPEN_ANGLE'], // read as a whole, so that `::` is deleted with it (simpler)
    },

    // assumes Rust 2018 or later, where `dyn` is a strict keyword
    keywords: [
        'as',
        'async',
        'await',
        'break',
        'const',
        'continue',
        'crate',
        'dyn',
        'else',
        'enum',
        'extern',
        'false',
        'fn',
        'for',
        'if',
        'impl',
        'in',
        'let',
        'loop',
        'match',
        'mod',
        'move',
        'mut',
        'pub',
        'ref',
        'return',
        'self',
        'static',
        'struct',
        'super',
        'trait',
        'true',
        'type',
        'unsafe',
        'use',
        'where',
        'while',
        'abstract',
        'become',
        'box',
        'do',
        'final',
        'macro',
        'override',
        'priv',
        'try',
        'typeof',
        'unsized',
        'virtual',
        'yield',
        'union',
    ],
    declare: {
        SELF_TY: /Self(?!\p{XID_Continue})/uy, // not a keyword, since its kind would also be `SELF`
        MACRO_RULES: 'macro_rules!',
        FAT_ARROW: '=>',
        THIN_ARROW: '->',
        TURBOFISH: '::<',
        PATH_SEP: '::',
        QMARK: '?',
        AT: '@',
        TILDE: '~', // only valid inside of macros
        RANGE_INCL: '..=',
        RANGE: '..',
        FLOAT: /[0-9][0-9_]*\.[0-9][0-9_]*(?:[eE][-+]?[0-9_]+)?(?:f(?:16|32|64|128))?|[0-9][0-9_]*[eE][-+]?[0-9_]+(?:f(?:16|32|64|128))?/y,
        // Also matches loop labels, such as `'a: loop`
        // Lookahead prevents conflicts with character literals, such as `'a'`
        LIFETIME: /'[\p{XID_Start}_]\p{XID_Continue}*(?!')/uy,
        RAW_IDENT: /r#[\p{XID_Start}_]\p{XID_Continue}*/uy,
        // `$type` is not a keyword, but `$crate` is
        META_ID: /\$(?!crate(?!\p{XID_Continue}))[\p{XID_Start}_]\p{XID_Continue}*/uy,
        DOLLAR: /\$/y, // strings are matched first, so must be a pattern to come after `META_ID`
        HASH: '#',
        LINE_COMMENT: /\/\/.*/y,
        // Patterns safely bypass escaped interior quotes, \" and \'
        STRING: /"(?:[^"\\]|\\[\s\S])*"/y,
        BYTE_STRING: /b"(?:[^"\\]|\\[\s\S])*"/y,
        // Escapes may be longer than one character, as in '\x41' and '\u{1F980}'
        // Unicode flag is needed to read characters such as '🦀' as one instead of two
        // Empty ones are invalid, but are matched so that their quotes are deleted together
        BYTE_CHAR: /b'(?:[^'\\]|\\(?:x[0-9a-fA-F]{2}|.))?'/y,
        CHAR: /'(?:[^'\\\r\n]|\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.))?'/uy,

        // Raw strings: r"...", r#"..."#, r##"..."##, and their byte-string forms.
        // Capturing group is required, since both fences must have as many `#`.
        RAW_STRING: /r(#*)"[\s\S]*?"\1/y,
        RAW_BYTE_STRING: /br(#*)"[\s\S]*?"\1/y,

        // Hex/Binary/Octal checked BEFORE base-10 to prevent early '0' cutoff
        // Must begin with a digit, since names may begin with an underscore
        INTEGER: /(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|[0-9][0-9_]*)(?:[iu](?:8|16|32|64|128))?/y,

        // must come after literals, since their prefixes (e.g. `r` in `r"a"`) are valid names
        ID: /[\p{XID_Start}_]\p{XID_Continue}*/uy,

        OPEN_CLOSURE_PARAMS: openClosureParams,
        CLOSE_CLOSURE_PARAMS: closeClosureParams,
        OR_OR: tape => tape.consumeAt('||'),
        OR: tape => tape.consumeAt('|'),
        BLOCK_COMMENT: blockComment,
    },
    inherit: [
        'BRACKETS',
        'ARITH_ASSIGN',
        'REM_ASSIGN',
        'BIT_OPS_ASSIGN',
        'BOOL_LOGIC',
        'C_COMMENTS',
        'C_PUNCT',
        'C_ID',
        'C_CHAR',
    ],
})

export default rustLanguage
