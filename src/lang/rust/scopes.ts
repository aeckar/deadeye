import rustLanguage from '@/lang/rust/syntax'
import {
    either,
    eitherAfter,
    eitherBefore,
    eitherOpen,
    eitherParent,
    eitherPrimed,
    noneAfter,
    noneBefore,
    noneOpen,
    noneParent,
    nonePrimed,
    ScopeKind,
    ScopePredicate,
    ScopeRegistry,
} from '@/schema/scopes'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { BRACS, CURLIES, PARENS } from '@/utils/constants'

/** Excludes pointers (`*const T`) and const generics (`<T, const N: usize>`). */
const notConstType = noneAfter('ASTERISK', 'OPEN_ANGLE', 'COMMA')

/**
 * Satisfied directly after the name in any of the given item declarations.
 *
 * Tells type parameters apart from type arguments, such as in `struct A(Vec<T>)`.
 */
function afterNameOf(...pool: readonly UnknownTokenKind[]): ScopePredicate {
    return (tokens, markerIdx) => pool.some(e => e === tokens[markerIdx - 2]?.kind)
}

/** Satisfied where the type parameters of an item other than `fn` may begin. */
function afterImplOrName(...args: Parameters<ScopePredicate>): boolean {
    const [tokens, markerIdx] = args
    return (
        tokens[markerIdx - 1]?.kind === 'IMPL' ||
        afterNameOf('STRUCT', 'UNION', 'ENUM', 'TRAIT', 'TYPE')(...args)
    )
}

/**
 * Satisfied if the nearest scope begins with `struct`, instead of `union`.
 *
 * A union has no tuple fields, and `union` may also be the name of a function.
 */
function inStructKeyword(...[tokens, , stream]: Parameters<ScopePredicate>): boolean {
    const parent = stream.unclosed.at(-1)
    return parent !== undefined && tokens[parent.markerIdx].kind === 'STRUCT'
}

/** Satisfied directly after the name of an enum variant, but not in its value (`A = f(1)`). */
function afterVariantName(...[tokens, markerIdx, ...rest]: Parameters<ScopePredicate>): boolean {
    return (
        tokens[markerIdx - 1]?.kind === 'ID' &&
        eitherAfter('OPEN_CURLY', 'COMMA', 'CLOSE_BRAC')(tokens, markerIdx - 1, ...rest)
    )
}

/**
 * Satisfied when the current token (`#`) begins a complete attribute.
 *
 * Its contents are opaque, so an unfinished one would hide the code after it.
 */
function atAttribute(tokens: readonly Token[], markerIdx: number): boolean {
    let idx = markerIdx + (tokens[markerIdx + 1]?.kind === 'BANG' ? 2 : 1)
    if (tokens[idx]?.kind !== 'OPEN_BRAC') {
        return false
    }
    let depth = 0
    for (; idx < tokens.length; ++idx) {
        if (tokens[idx].kind === 'OPEN_BRAC') {
            depth += 1
        } else if (tokens[idx].kind === 'CLOSE_BRAC') {
            depth -= 1
        }
        if (depth === 0) {
            return true
        }
    }
    return false
}

/**
 * No two scopes may match the same token, so that they can be declared in any order.
 *
 * Completion resolvers must themselves check if in condition,
 * since rust conditionals lack parentheses and only one scope can be pushed at a time.
 */
export const rustScopes = ScopeRegistry.newInstance(() => rustLanguage, {
    // Item Declarations
    struct: {
        require: [either('STRUCT', 'UNION')],
        boundaries: [CURLIES],
        terminators: ['SEMICOLON'],
    },
    structTuple: {
        require: [
            either('OPEN_PAREN'),
            eitherParent('struct'),
            eitherPrimed('struct'),
            inStructKeyword,
        ],
        boundaries: ['CLOSE_PAREN'],
        once: true,
    },
    enum: {
        require: [either('ENUM')],
        boundaries: [CURLIES],
        terminators: ['SEMICOLON'],
    },
    trait: {
        require: [either('TRAIT')],
        boundaries: [CURLIES],
    },
    impl: {
        require: [either('IMPL'), noneOpen('returnType', 'fnParams', 'typeAlias')],
        boundaries: [CURLIES],
    },
    implTarget: {
        require: [
            either('FOR'),
            noneBefore('OPEN_ANGLE'), // ignores `for<'a> A`
            eitherParent('impl'),
            eitherPrimed('impl'),
        ],
        boundaries: ['OPEN_CURLY', 'SEMICOLON', 'WHERE'],
    },
    mod: {
        require: [either('MOD')],
        boundaries: [CURLIES],
        terminators: ['SEMICOLON'],
    },
    externBlock: {
        require: [either('EXTERN')],
        boundaries: [CURLIES],
        flatten: ['fn'],
    },

    // Generics & Type Annotations
    typeParams: {
        require: [either('OPEN_ANGLE'), afterImplOrName],
        boundaries: ['CLOSE_ANGLE'],
    },
    fnTypeParams: {
        require: [either('OPEN_ANGLE'), afterNameOf('FN')],
        boundaries: ['CLOSE_ANGLE'],
    },
    typeArgs: {
        require: [
            either('OPEN_ANGLE'),
            noneAfter('IMPL'), // matched by `typeParams`
            eitherParent('typeAnno', 'typeArgs', 'fnTypeArgs', 'typeParams', 'fnTypeParams'),
        ],
        boundaries: ['CLOSE_ANGLE'],
    },
    fnTypeArgs: {
        require: [either('TURBOFISH'), eitherOpen('fn')],
        boundaries: ['CLOSE_ANGLE'],
    },
    typeAnno: {
        require: [
            either('COLON'),
            eitherOpen(
                'binding',
                'constBinding',
                'fnParams',
                'closureParams',
                'struct',
                'enumEntryStruct',
            ),
            noneParent('structLiteral'), // matched by `structAssignment`
        ],
        boundaries: [
            'CLOSE_PAREN',
            'CLOSE_CURLY',
            'CLOSE_ANGLE',
            'CLOSE_CLOSURE_PARAMS',
            'COMMA',
            'EQUALS',
            'SEMICOLON',
        ],
    },

    // Functions & Closures
    fn: {
        // without body: starts at `fn`; with body: starts after `{`
        require: [either('FN'), noneBefore('OPEN_PAREN') /* ignores `fn(T) -> U` types */],
        boundaries: [CURLIES],
        terminators: ['SEMICOLON'],
    },
    fnParams: {
        require: [either('OPEN_PAREN'), eitherPrimed('fn'), noneOpen('fnTypeParams')],
        boundaries: ['CLOSE_PAREN'],
        once: true,
    },
    returnType: {
        require: [
            either('THIN_ARROW'),
            eitherPrimed('fn', 'closure'),
            noneOpen('fnTypeParams', 'fnParams', 'where'),
        ],
        boundaries: ['OPEN_CURLY', 'SEMICOLON', 'WHERE'],
        flatten: ['fn'],
        once: true,
    },
    closure: {
        require: [either('CLOSE_CLOSURE_PARAMS')],
        boundaries: [CURLIES],
        terminators: ['SEMICOLON', 'COMMA', 'CLOSE_CURLY', 'CLOSE_PAREN', 'CLOSE_BRAC'],
    },
    closureParams: {
        require: [either('OPEN_CLOSURE_PARAMS')],
        boundaries: ['CLOSE_CLOSURE_PARAMS'],
        once: true,
    },
    where: {
        require: [either('WHERE'), eitherPrimed('fn')],
        boundaries: ['OPEN_CURLY', 'SEMICOLON'],
    },

    // Variables, Assignments & Struct Literals
    typeAlias: {
        require: [either('TYPE')],
        boundaries: ['SEMICOLON'],
    },
    binding: {
        require: [either('LET', 'STATIC')],
        boundaries: ['SEMICOLON', 'OPEN_CURLY' /* ignores `structLiteral` patterns */],
    },
    assignment: {
        require: [either('EQUALS'), eitherOpen('binding', 'constBinding')],
        boundaries: ['SEMICOLON', 'OPEN_CURLY'],
        flatten: ['binding', 'constBinding'],
        once: true,
    },
    constBinding: {
        require: [either('CONST'), eitherBefore('ID', 'META_ID', 'HASH'), notConstType],
        boundaries: ['SEMICOLON'],
    },
    structLiteral: {
        require: [
            either('ID', 'SELF_TY'),
            eitherBefore('OPEN_CURLY'),
            eitherOpen('assignment', 'fn'),
            nonePrimed('conditional', 'loop', 'whileLoop', 'forLoop', 'match'),
            nonePrimed('struct', 'enum', 'trait', 'impl', 'mod'), // items nested in a function
            noneOpen('returnType'),
        ],
        boundaries: [CURLIES],
    },
    structAssignment: {
        require: [either('COLON'), eitherParent('structLiteral')],
        boundaries: ['COMMA', 'CLOSE_CURLY'],
    },

    // Control Flow & Pattern Matching
    conditional: {
        require: [either('IF')],
        boundaries: [CURLIES],
    },
    else: {
        require: [either('ELSE')],
        boundaries: [CURLIES /* safe for let-else */],
        flatten: ['conditional'],
    },
    loop: {
        require: [either('LOOP')],
        boundaries: [CURLIES],
    },
    whileLoop: {
        require: [either('WHILE')],
        boundaries: [CURLIES],
    },
    forLoop: {
        require: [either('FOR'), nonePrimed('impl')],
        boundaries: [CURLIES],
    },
    match: {
        require: [either('MATCH')],
        boundaries: [CURLIES],
    },
    matchArm: {
        require: [
            either('FAT_ARROW'),
            eitherOpen('match'),
            noneParent('macroRules'), // matched by `macroArm`
        ],
        boundaries: [CURLIES],
        terminators: ['COMMA'],
    },

    // Blocks & Miscellaneous Contexts
    asyncBlock: {
        require: [either('ASYNC')],
        boundaries: [CURLIES],
        flatten: ['fn'],
    },
    constBlock: {
        require: [
            either('CONST'),
            noneBefore('ID', 'META_ID', 'HASH'), // matched by `constBinding`
            notConstType,
        ],
        boundaries: [CURLIES],
        flatten: ['fn'],
    },
    enumEntryStruct: {
        require: [
            either('OPEN_CURLY'),
            eitherParent('enum'),
            nonePrimed('enum'), // ignores the bracket that opens `enum`
        ],
        boundaries: ['CLOSE_CURLY'],
    },
    enumEntryTuple: {
        require: [either('OPEN_PAREN'), eitherParent('enum'), nonePrimed('enum'), afterVariantName],
        boundaries: ['CLOSE_PAREN'],
    },
    unsafeBlock: {
        require: [either('UNSAFE')],
        boundaries: [CURLIES],
        flatten: ['fn'],
    },
    useImport: {
        require: [either('USE')],
        boundaries: ['SEMICOLON'],
    },

    // Macros
    macroRules: {
        require: [either('MACRO_RULES')],
        boundaries: [CURLIES, PARENS, BRACS],
    },
    macroArm: {
        require: [either('FAT_ARROW'), eitherParent('macroRules')],
        boundaries: [CURLIES, PARENS, BRACS],
        terminators: ['SEMICOLON'],
    },
    macroArmParams: {
        require: [
            either('OPEN_PAREN', 'OPEN_BRAC', 'OPEN_CURLY'),
            eitherParent('macroRules'),
            nonePrimed('macroRules'), // ignores the bracket that opens `macroRules`
        ],
        boundaries: ['CLOSE_PAREN', 'CLOSE_BRAC', 'CLOSE_CURLY'],
    },
    declMacro: {
        // also matches function-like procedural macros, since their calls look the same
        require: [
            either('BANG'),
            eitherAfter('ID', 'META_ID'),
            eitherBefore('OPEN_PAREN', 'OPEN_BRAC', 'OPEN_CURLY'),
        ],
        boundaries: [CURLIES, PARENS, BRACS],
    },
    procMacro: {
        require: [either('HASH'), atAttribute],
        boundaries: [BRACS],
        opaque: true,
    },
})

/** The names of the scopes declared for Rust. */
export type RustScopeKind = ScopeKind<typeof rustScopes>

export default rustScopes
