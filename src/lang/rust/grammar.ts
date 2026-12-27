//! The role of tokens and scopes in Rust, for use by rules that change what a key does.
import { Grammar } from '@/schema/grammar'

/** Contents of these may not be Rust at all. */
export const MACRO_SCOPES: readonly string[] = [
    'macroRules',
    'macroArm',
    'macroArmParams',
    'procMacro',
]

/** Blocks where each item is separated by a comma, instead of consisting of statements. */
export const LIST_SCOPES: readonly string[] = [
    'struct',
    'enum',
    'enumEntryStruct',
    'structLiteral',
    'match',
]

/** Tokens that can end an expression or statement. */
export const CODE_END: readonly string[] = [
    'ID',
    'RAW_IDENT',
    'SELF',
    'TRUE',
    'FALSE',
    'AWAIT',
    'INTEGER',
    'FLOAT',
    'STRING',
    'BYTE_STRING',
    'RAW_STRING',
    'RAW_BYTE_STRING',
    'CHAR',
    'BYTE_CHAR',
    'CLOSE_PAREN',
    'CLOSE_BRAC',
    'CLOSE_CURLY',
    'QMARK',
    'SEMICOLON',
]

const rustGrammar = Grammar.newInstance({
    operandKinds: [
        'ID',
        'META_ID',
        'RAW_IDENT',
        'SELF',
        'SELF_TY',
        'AWAIT',
        'TRUE',
        'FALSE',
        'INTEGER',
        'FLOAT',
        'CHAR',
        'BYTE_CHAR',
        'STRING',
        'BYTE_STRING',
        'RAW_STRING',
        'RAW_BYTE_STRING',
        'CLOSE_PAREN',
        'CLOSE_BRAC',
        'QMARK',
    ],
    itemEndKinds: ['CLOSE_ANGLE', 'SHR', 'CLOSE_CURLY', 'LIFETIME'],
    angleDepths: { OPEN_ANGLE: 1, TURBOFISH: 1, CLOSE_ANGLE: -1, SHR: -2 },
    pairs: { OPEN_CLOSURE_PARAMS: 'CLOSE_CLOSURE_PARAMS' },
})

export default rustGrammar
