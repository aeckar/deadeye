//! Moves code to a new function using rust-analyzer, given a shorthand such as `a * b x my name`.
//!
//! Used by the extraction completion in two phases:
//! 1. While typing, `functionNameBefore` finds the shorthand and `extractableRange` finds the code.
//!    Both are passed to `extractFunctionAction`, which only describes the request.
//! 2. Once triggered, `TextInsertionService` sends the request. It calls `extractFunctionCommand`
//!    to choose from the response, and `finishFunction` to correct the result.
//!
//! The `x` is declared in `prefixes.ts`, so that `match_name.ts` does not combine it with the name.
import { EXTRACT_PREFIX } from '@/lang/rust/utils/prefixes'
import rustScopes from '@/lang/rust/scopes'
import { CompletionActionConfig, CompletionContext, CursorEdit } from '@/schema/completions'
import { ScopeKind } from '@/schema/scopes'
import { Token } from '@/schema/syntax'
import Tape from '@/tape'
import { toSnakeCase } from '@/utils/char_type'
import { TRIVIA } from '@/utils/constants'
import { indentAt } from '@/utils/strings'
import { CodeAction, Command, Range } from 'vscode'

/** Scopes whose contents can be moved to a function. */
const EXTRACTABLE = [
    'assignment',
    'closure',
    'matchArm',
    'conditional',
    'else',
    'loop',
    'whileLoop',
    'forLoop',
] as const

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

/** The words after `x`. The first must be a valid name, but the others may be digits. */
const NAME = /^\s+[\p{XID_Start}_]\p{XID_Continue}*(?:\s+\p{XID_Continue}+)*$/u

/** The name of a function to be extracted. */
export type FunctionName = {
    /** The offset of `x`. */
    readonly begin: number

    /** The words after `x`, combined. */
    readonly name: string
}

/**
 * Returns the function name given by `x first second` directly before the offset.
 *
 * Since `x` is a common name, it must be located between the code to extract and another name.
 * This is never valid Rust, except inside of macros.
 */
export function functionNameBefore(
    docText: string,
    tokens: readonly Token[],
    end: number,
): FunctionName | undefined {
    const lineBegin = docText.lastIndexOf('\n', end - 1) + 1
    let prev: Token | null = null // ignores comments
    for (const [idx, tok] of tokens.entries()) {
        if (tok.begin >= end) {
            break
        }
        if (
            tok.begin >= lineBegin &&
            docText.slice(tok.begin, tok.end) === EXTRACT_PREFIX &&
            tokens[idx + 1]?.kind === 'ID' && // not a keyword, as in `x as u8`
            prev &&
            CODE_END.includes(prev.kind)
        ) {
            const words = docText.slice(tok.end, end)
            if (NAME.test(words)) {
                return { begin: tok.begin, name: toSnakeCase(words.trim().split(/\s+/)) }
            }
        }
        if (!(TRIVIA as readonly string[]).includes(tok.kind)) {
            prev = tok
        }
    }
    return undefined
}

/**
 * Returns the range from the start of the nearest scope to the given offset,
 * excluding surrounding whitespace, which rust-analyzer does not allow.
 *
 * Returns `undefined` if this is not a complete expression or list of statements.
 */
export function extractableRange(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
    end: number,
): Range | undefined {
    const scope = ctx.nearestScope
    if (!scope || !ctx.isNearestScope(EXTRACTABLE)) {
        return undefined
    }
    const { text, tokens, context } = ctx.docInfo
    const contents = text.slice(scope.begin, end)
    if (contents.trim() === '') {
        return undefined
    }
    let depth = 0
    for (let idx = scope.markerIdx; idx < tokens.length && tokens[idx].begin < end; ++idx) {
        const tok = tokens[idx]
        if (tok.begin < scope.begin) {
            continue
        }
        if (tok.isOpenBracket()) {
            depth += 1
        } else if (tok.isCloseBracket()) {
            depth -= 1
        }
    }
    if (depth !== 0) {
        return undefined // inside of brackets, such as those of a call
    }
    const begin = scope.begin + contents.length - contents.trimStart().length
    return context.range(begin, scope.begin + contents.trimEnd().length)
}

/** Returns the edit by rust-analyzer that moves the code in this range to a new function. */
export function extractFunctionAction(range: Range, name: string): CompletionActionConfig {
    return {
        extensionId: 'rust-lang.rust-analyzer',
        kind: 'refactor.extract',
        range,
        resolver: extractFunctionCommand,
        name,
        finish: finishFunction,
    }
}

/**
 * Returns the command that extracts a function, given a code action by rust-analyzer.
 *
 * If there are multiple kinds of extraction, they are grouped into a single action,
 * which prompts the user to choose one. To skip the prompt, the command is taken from the group.
 */
export function extractFunctionCommand(action: CodeAction): Command | undefined {
    const title = 'Extract into function'
    if (action.title === title) {
        return action.command
    }
    const group: unknown = action.command?.arguments?.[0]
    if (!Array.isArray(group)) {
        return undefined
    }
    const item = group.find(e => e?.label === title)
    return (
        item && { title, command: 'rust-analyzer.resolveCodeAction', arguments: [item.arguments] }
    )
}

/**
 * Moves the cursor from the name of the extracted function to directly before `fn`.
 *
 * Also indents the first line, since rust-analyzer does not if the function is in another scope.
 * The function is inserted after the one it is extracted from, so both have the same indentation.
 */
export function finishFunction(text: string, cursor: number): CursorEdit {
    const lineBegin = text.lastIndexOf('\n', cursor - 1) + 1
    const line = text.slice(lineBegin, cursor)
    const column = line.search(/\bfn\s+$/)
    if (column === -1) {
        return { edits: [], cursor }
    }
    const prevEnd = text.slice(0, lineBegin).trimEnd().length
    const indent = Tape.isWs(line[0]) ? '' : indentAt(text, prevEnd)
    return {
        edits: indent === '' ? [] : [{ begin: lineBegin, end: lineBegin, text: indent }],
        cursor: lineBegin + column + indent.length,
    }
}
