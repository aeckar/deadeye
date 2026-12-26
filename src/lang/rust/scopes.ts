import rustLanguage from '@/lang/rust/syntax'
import {
    either,
    eitherBefore,
    eitherOpen,
    eitherParent,
    eitherPrimed,
    noneOpen,
    noneParent,
    nonePrimed,
    ScopeRegistry,
} from '@/schema/scopes'
import { ANGLES, CURLIES } from '@/utils/constants'

/**
 * Completion resolvers must themselves check if in condition,
 * since rust conditionals lack parentheses and only one scope can be pushed at a time.
 */
export const rustScopes = ScopeRegistry.newInstance(() => rustLanguage, {
    // Item Declarations
    struct: {
        require: [either('STRUCT', 'UNION')],
        boundaries: [CURLIES],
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
        require: [either('IMPL')],
        boundaries: [CURLIES],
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
        require: [either('PATH_SEP'), eitherPrimed('struct', 'impl', 'trait', 'type', 'enum')],
        boundaries: [ANGLES],
        once: true,
    },
    fnTypeParams: {
        require: [either('OPEN_ANGLE'), eitherPrimed('fn'), noneOpen('fnParams')],
        boundaries: ['CLOSE_ANGLE'],
    },
    typeArgs: {
        require: [either('OPEN_ANGLE'), eitherParent('typeAnno', 'typeArgs', 'fnTypeArgs')],
        boundaries: ['CLOSE_ANGLE'],
    },
    fnTypeArgs: {
        require: [either('TURBOFISH'), eitherOpen('fn')],
        boundaries: ['CLOSE_ANGLE'],
    },
    typeAnno: {
        require: [
            either('COLON'),
            eitherOpen('binding', 'fnParams', 'struct', 'enumEntryStruct'),
            noneParent('structLiteral'), // matched by `structAssignment`
        ],
        boundaries: ['CLOSE_PAREN', 'CLOSE_CURLY', 'CLOSE_ANGLE', 'COMMA', 'EQUALS', 'SEMICOLON'],
    },

    // Functions & Closures
    fn: {
        require: [either('FN')],
        boundaries: [CURLIES],
        terminators: ['SEMICOLON'],
    },
    fnParams: {
        require: [either('OPEN_PAREN'), eitherPrimed('fn')],
        boundaries: ['CLOSE_PAREN'],
        once: true,
    },
    returnType: {
        require: [either('THIN_ARROW'), eitherPrimed('fn')],
        boundaries: ['OPEN_CURLY', 'SEMICOLON'],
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
        boundaries: ['OPEN_CURLY'],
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
        require: [either('EQUALS'), eitherOpen('binding')],
        boundaries: ['SEMICOLON', 'OPEN_CURLY'],
        flatten: ['binding'],
        once: true,
    },
    constBinding: {
        require: [either('CONST'), eitherBefore('ID')],
        boundaries: ['SEMICOLON'],
    },
    structLiteral: {
        require: [
            either('ID', 'SELF_TY'),
            eitherBefore('OPEN_CURLY'),
            eitherOpen('assignment', 'fn'),
            nonePrimed('conditional', 'loop', 'whileLoop', 'forLoop', 'match'),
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
        require: [either('FAT_ARROW'), eitherOpen('match')],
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
        require: [either('CONST')],
        boundaries: [CURLIES],
        flatten: ['fn'],
    },
    enumEntryStruct: {
        require: [either('OPEN_CURLY'), eitherOpen('enum')],
        boundaries: ['CLOSE_CURLY'],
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
    macro: {
        require: [either('MACRO_RULES')],
        boundaries: [CURLIES],
    },
    macroArm: {
        require: [either('FAT_ARROW'), eitherOpen('macro')],
        boundaries: [CURLIES],
        terminators: ['SEMICOLON'],
    },
    macroArmParams: {
        require: [either('OPEN_PAREN'), eitherOpen('macro')],
        boundaries: ['CLOSE_PAREN'],
    },
})

export default rustScopes
