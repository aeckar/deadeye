import { extractFunctionCommand, finishFunction } from '@/lang/rust/utils/extract_function'
import { LineEdit } from '@/schema/completions'
import * as assert from 'assert'
import { CodeAction } from 'vscode'

/** Returns the text after every edit is applied. */
function applyEdits(text: string, edits: readonly LineEdit[]): string {
    return edits.reduceRight((s, e) => s.slice(0, e.begin) + e.text + s.slice(e.end), text)
}

/** Returns a code action with the given arguments, in the format used by rust-analyzer. */
function actionOf(...args: unknown[]): CodeAction {
    const action = new CodeAction('Extract into...')
    action.command = { title: '', command: 'rust-analyzer.applyActionGroup', arguments: args }
    return action
}

suite('Rust Function Extraction', () => {
    test('the command is taken from the group', () => {
        const action = actionOf([
            { label: 'Extract into variable', arguments: { id: 0 } },
            { label: 'Extract into function', arguments: { id: 1 } },
        ])
        const { command, arguments: args } = extractFunctionCommand(action)!
        assert.strictEqual(command, 'rust-analyzer.resolveCodeAction')
        assert.deepStrictEqual(args, [{ id: 1 }])
    })

    test('the command is used directly if it is the only kind of extraction', () => {
        const action = actionOf({ id: 1 })
        action.title = 'Extract into function'
        assert.strictEqual(extractFunctionCommand(action), action.command)
    })

    test('the function is indented, and the cursor is placed before the keyword', () => {
        for (const [src, expected] of [
            ['fn a() {\n}\n\nfn |b() {}', 'fn a() {\n}\n\n|fn b() {}'],
            ['    }\n\nfn |b() {\n    }', '    }\n\n    |fn b() {\n    }'],
            ['    }\r\n\r\nfn |b() {}', '    }\r\n\r\n    |fn b() {}'],
            ['\t}\n\nasync fn |b() {}', '\t}\n\n\tasync |fn b() {}'],
            ['    }\n\n    fn |b() {}', '    }\n\n    |fn b() {}'], // already indented
            ['fn |b() {}', '|fn b() {}'],
            ['    }\nlet |b = 1', '    }\nlet |b = 1'], // not a function
        ]) {
            const text = src.replace('|', '')
            const { edits, cursor } = finishFunction(text, src.indexOf('|'))
            const result = applyEdits(text, edits)
            assert.strictEqual(result.slice(0, cursor) + '|' + result.slice(cursor), expected)
        }
    })

    test('other code actions are ignored', () => {
        for (const action of [
            new CodeAction('Extract into variable'),
            actionOf(),
            actionOf([]),
            actionOf([{ label: 'Extract into variable', arguments: {} }]),
        ]) {
            assert.strictEqual(extractFunctionCommand(action), undefined)
        }
    })
})
