//! Applies completions to text without opening a document.
import DocumentInfo from '@/document_info'
import rustCompletions from '@/lang/rust/completions'
import rustScopes from '@/lang/rust/scopes'
import rustLanguage from '@/lang/rust/syntax'
import LanguageInfo from '@/language_info'
import { Completion, CompletionContext, CursorEdit } from '@/schema/completions'
import { Trigger } from '@/utils/char_type'
import * as assert from 'assert'
import { EndOfLine, Position, TextDocument } from 'vscode'

const langInfo = LanguageInfo.newInstance(rustCompletions, rustLanguage, rustScopes)

/** Returns a document that is never opened, since doing so for every keystroke is slow. */
export function documentOf(content: string, eol: EndOfLine = EndOfLine.LF): TextDocument {
    const lines = content.split('\n')
    return {
        version: 1,
        fileName: 'test.rs',
        eol,
        getText: () => content,
        lineAt: (line: number) => ({ text: lines[line].replace(/\r$/, '') }),
        offsetAt: ({ line, character }: Position) =>
            lines.slice(0, line).join('\n').length +
            (line === 0 ? 0 : 1) +
            Math.min(character, lines[line].length),
        positionAt(offset: number): Position {
            const before = content.slice(0, offset).split('\n')
            return new Position(before.length - 1, before.at(-1)!.length)
        },
    } as unknown as TextDocument
}

export type Match = { readonly completion: Completion; readonly trigger: Trigger }

/** Returns the first match, and the trigger that applies it, once `key` is typed at the offset. */
export function match(document: TextDocument, key: string, offset: number): Match | undefined {
    const active = document.positionAt(offset)
    const cursor = new Position(active.line, active.character + key.length)
    const ctx = CompletionContext.newInstance(
        document,
        key,
        cursor,
        DocumentInfo.newInstance(document, langInfo),
    )
    for (const [trigger, families] of rustCompletions) {
        for (const family of families) {
            ctx.resetLine()
            const completion = family.resolver(ctx)
            if (completion) {
                return { completion, trigger }
            }
        }
    }
    return undefined
}

/**
 * Returns the text once every key is typed at `|`, which also marks the cursor in the result.
 *
 * Only applies completions that edit the code instead of typing the key.
 */
export function typeKeys(marked: string, keys: string, eol?: EndOfLine): string {
    let offset = marked.indexOf('|')
    let text = marked.replace('|', '')
    for (const key of keys) {
        const edit = match(documentOf(text, eol), key, offset)?.completion.edit
        if (edit) {
            text = applyEdit(text, edit)
            offset = edit.cursor
        } else {
            text = text.slice(0, offset) + key + text.slice(offset)
            offset += key.length
        }
    }
    return text.slice(0, offset) + '|' + text.slice(offset)
}

function applyEdit(text: string, { edits }: CursorEdit): string {
    let updated = ''
    let begin = 0
    for (const edit of edits) {
        updated += text.slice(begin, edit.begin) + edit.text
        begin = edit.end
    }
    return updated + text.slice(begin)
}

/** Asserts what each of the keys results in, both with `\n` and `\r\n` as the line separator. */
export function assertTyped(keys: string, pool: readonly (readonly [string, string])[]) {
    for (const [src, expected] of pool) {
        assert.strictEqual(typeKeys(src, keys), expected, `${src} + ${keys}`)
        assert.strictEqual(
            typeKeys(src.replaceAll('\n', '\r\n'), keys, EndOfLine.CRLF),
            expected.replaceAll('\n', '\r\n'),
            `${src} + ${keys} (CRLF)`,
        )
    }
}

/**
 * Asserts what the keys result in within a function, given without the first indentation.
 *
 * Anything after `---` is located after the function.
 */
export function assertTypedIn(
    header: string,
    keys: string,
    pool: readonly (readonly [string, string])[],
) {
    assertTyped(
        keys,
        pool.map(([a, b]) => [wrap(a), wrap(b)]),
    )

    function wrap(src: string): string {
        const [body, after = ''] = src.split('\n---')
        return `${header} {\n${body.replace(/^(?=.*\S)/gm, '    ')}\n}${after}`
    }
}
