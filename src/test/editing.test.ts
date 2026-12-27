import * as assert from 'assert'
import { commands, languages, Selection, TextEditor, window, workspace } from 'vscode'

/** Opens a document where `|` marks the cursor, or both ends of the selection. */
async function open(marked: string, language = 'rust'): Promise<TextEditor> {
    const [before, selected, after] = marked.split('|')
    const content = after === undefined ? before + selected : before + selected + after
    const document = await workspace.openTextDocument({ language, content })
    const editor = await window.showTextDocument(document)
    const begin = document.positionAt(before.length)
    const end = document.positionAt(before.length + (after === undefined ? 0 : selected.length))
    editor.selection = new Selection(begin, end)
    await settle()
    return editor
}

/** Waits for the edits and selection changes of the last command to arrive. */
async function settle(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 60))
}

/** Returns the text with `|` at the cursor. */
function read({ document, selection }: TextEditor): string {
    const text = document.getText()
    const offset = document.offsetAt(selection.active)
    return text.slice(0, offset) + '|' + text.slice(offset)
}

async function type(marked: string, keys: string, language?: string): Promise<string> {
    const editor = await open(marked, language)
    for (const text of keys) {
        await commands.executeCommand('type', { text })
        await settle()
    }
    return read(editor)
}

async function press(marked: string, command: string, language?: string): Promise<string> {
    const editor = await open(marked, language)
    await commands.executeCommand(command)
    await settle()
    return read(editor)
}

suite('Editing', () => {
    let canType = false

    suiteSetup(async () => {
        await open('fn f() {}|')
        await settle()
        await new Promise(resolve => setTimeout(resolve, 1500)) // wait for activation
        const editor = await open('|')
        await commands.executeCommand('default:type', { text: 'x' })
        await settle()
        canType = editor.document.getText() === 'x'
    })

    suiteTeardown(async () => {
        await commands.executeCommand('workbench.action.closeAllEditors')
    })

    test('backspace removes whole tokens, but single characters of a name', async () => {
        for (const [src, expected] of [
            ['fn f() { let| x = 1; }', 'fn f() { | x = 1; }'],
            ['fn f() { foo| }', 'fn f() { fo| }'],
            ['macro_rules! a { ($foo|) => {} }', 'macro_rules! a { ($fo|) => {} }'],
            ['fn f() { a(b, c)|; }', 'fn f() { a|; }'],
        ]) {
            assert.strictEqual(await press(src, 'deleteLeft'), expected)
        }
    })

    test('consecutive deletions of characters are undone at once', async () => {
        const src = 'fn f() { abc|def }'
        for (const [keys, expected] of [
            ['LLL', [src]],
            ['RRR', [src]],
            ['LLRR', ['fn f() { a|def }', src]], // changes direction
        ] as const) {
            const editor = await open(src)
            for (const key of keys) {
                await commands.executeCommand(key === 'L' ? 'deleteLeft' : 'deleteRight')
                await settle()
            }
            for (const state of expected) {
                await commands.executeCommand('undo')
                await settle()
                assert.strictEqual(read(editor), state, keys)
            }
        }
    })

    test('fast deletions are never lost', async () => {
        for (const [command, expected] of [
            ['deleteLeft', '// |b'],
            ['deleteRight', '// a|'],
        ]) {
            const src =
                command === 'deleteLeft' ? `// ${'a'.repeat(20)}|b` : `// a|${'b'.repeat(20)}`
            const editor = await open(src)
            // do not wait between keys
            await Promise.all(Array.from({ length: 20 }, () => commands.executeCommand(command)))
            await settle()
            assert.strictEqual(read(editor), expected)
        }
    })

    test('changing the language of a file updates how it is edited', async () => {
        const editor = await open('let|', 'plaintext')
        for (const [language, expected] of [
            ['rust', ''], // `let` is a keyword, so it is removed whole
            ['plaintext', 'le'],
            ['rust', ''],
        ]) {
            await languages.setTextDocumentLanguage(editor.document, language)
            await editor.edit(e => e.insert(editor.selection.active, 'let'.slice(textOf().length)))
            await settle()
            await commands.executeCommand('deleteLeft')
            await settle()
            assert.strictEqual(textOf(), expected, language)
        }

        function textOf(): string {
            return editor.document.getText()
        }
    })

    test('items in the explorers select their text', async () => {
        for (const viewId of ['tokenExplorer', 'scopeExplorer']) {
            const editor = await open('fn f() {\n    a\n}|')
            await commands.executeCommand(`deadeye.${viewId}.jumpTo`, { begin: 3, end: 14 })
            assert.strictEqual(editor.document.getText(editor.selection), 'f() {\n    a', viewId)
        }
    })

    test('items in the explorers do nothing without an active editor', async () => {
        await commands.executeCommand('workbench.action.closeAllEditors')
        for (const viewId of ['tokenExplorer', 'scopeExplorer']) {
            await commands.executeCommand(`deadeye.${viewId}.jumpTo`, { begin: 0, end: 1 })
        }
    })

    test('typing replaces the selection', async function () {
        if (!canType) {
            this.skip() // VS Code only types into a focused window
        }
        assert.strictEqual(await type('fn f() { |foo|; }', 'x'), 'fn f() { x|; }')
        assert.strictEqual(await type('if |foo| {}', 'x', 'plaintext'), 'if x| {}')
    })

    test('typing a bracket wraps the selection', async function () {
        if (!canType) {
            this.skip() // VS Code only types into a focused window
        }
        assert.strictEqual(await type('fn f() { |foo|; }', '('), 'fn f() { (foo|); }')
    })

    test('typing applies to every cursor', async function () {
        if (!canType) {
            this.skip() // VS Code only types into a focused window
        }
        const editor = await open('ab|')
        editor.selections = [0, 1].map(e => new Selection(0, e, 0, e))
        await settle()
        await commands.executeCommand('type', { text: 'x' })
        await settle()
        assert.strictEqual(editor.document.getText(), 'xaxb')
    })

    test('slice completions are applied by a space', async function () {
        if (!canType) {
            this.skip()
        }
        assert.strictEqual(await type('fn f() { foo| }', '.rs '), 'fn f() { &[foo]| }')
        assert.strictEqual(await type('fn f() { foo|; }', '.s '), 'fn f() { [foo]|; }')
    })

    test('keys typed in quick succession are handled in order', async function () {
        if (!canType) {
            this.skip()
        }
        const editor = await open('fn f() { foo| }')
        await Promise.all([...'.rs '].map(e => commands.executeCommand('type', { text: e })))
        await settle()
        assert.strictEqual(read(editor), 'fn f() { &[foo]| }')
    })

    test('completions are applied immediately only if they have no trigger', async function () {
        if (!canType) {
            this.skip()
        }
        assert.strictEqual(await type('fn f() { | }', 'if  '), 'fn f() { if | {} }')
        assert.strictEqual(await type('|fn a() {}', 'u'), 'unsafe |fn a() {}')
        assert.strictEqual(await type('|fn a() {}', 'ucp'), 'pub const unsafe |fn a() {}')
        assert.strictEqual(await type('|', 'xf '), 'extern "C|" fn ')
        assert.strictEqual(await type('|', 'x '), 'extern "C|" ')
    })

    test('the shorthand is restored if a refactoring is unavailable', async function () {
        if (!canType) {
            this.skip()
        }
        const src = 'fn f() { let x = a + b |; }'
        assert.strictEqual(await type(src, 'x c d  '), 'fn f() { let x = a + b x c d  |; }')
    })
})
