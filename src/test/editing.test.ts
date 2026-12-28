import { ActionFinisher, Completion } from '@/schema/completions'
import TextInsertionService from '@/services/text_insertion_service'
import * as assert from 'assert'
import {
    CodeAction,
    CodeActionKind,
    commands,
    extensions,
    languages,
    MarkdownString,
    Range,
    Selection,
    TextEditor,
    window,
    workspace,
} from 'vscode'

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
    const marked = text.slice(0, offset) + '|' + text.slice(offset)
    return marked.replace(/\r\n/g, '\n') // new documents use the separator of the platform
}

async function type(marked: string, keys: string, language?: string): Promise<string> {
    const editor = await open(marked, language)
    for (const text of keys) {
        await commands.executeCommand('type', { text })
        await settle()
    }
    return read(editor)
}

/** Types without waiting for each key to be handled. */
async function typeAtOnce(marked: string, keys: string): Promise<string> {
    const editor = await open(marked)
    await Promise.all([...keys].map(e => commands.executeCommand('type', { text: e })))
    await settle()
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

    test('backspace removes whole tokens, but single characters of names and text', async () => {
        for (const [src, expected] of [
            ['fn f() { let| x = 1; }', 'fn f() { | x = 1; }'],
            ['fn f() { foo| }', 'fn f() { fo| }'],
            ['macro_rules! a { ($foo|) => {} }', 'macro_rules! a { ($fo|) => {} }'],
            ['fn f() { a(b, c)|; }', 'fn f() { a|; }'],
            ['fn f() { a((|b < c), d); }', 'fn f() { a(|, d); }'],
            ['fn f() { a((b < c)|, d); }', 'fn f() { a(|, d); }'],
            ['let a = 123|;', 'let a = |;'],
        ]) {
            assert.strictEqual(await press(src, 'deleteLeft'), expected)
        }
    })

    test('angle brackets are removed with their match, unless they are operators', async () => {
        for (const [command, src, expected] of [
            // operators
            ['deleteLeft', 'fn f() { if a <| b && c > d {} }', 'fn f() { if a | b && c > d {} }'],
            ['deleteLeft', 'fn f() { if a < b && c >| d {} }', 'fn f() { if a < b && c | d {} }'],
            ['deleteRight', 'fn f() { if a |< b && c > d {} }', 'fn f() { if a | b && c > d {} }'],
            ['deleteRight', 'fn f() { if a < b && c |> d {} }', 'fn f() { if a < b && c | d {} }'],
            [
                'deleteLeft',
                'fn f() { let a: Vec<Vec<u8>> = b; if c >| d {} }',
                'fn f() { let a: Vec<Vec<u8>> = b; if c | d {} }',
            ],
            // type arguments
            ['deleteLeft', 'type A = Vec<|u8>;', 'type A = Vec|;'],
            ['deleteLeft', 'type A = Vec<u8>|;', 'type A = Vec|;'],
            ['deleteRight', 'type A = Vec|<u8>;', 'type A = Vec|;'],
            ['deleteRight', 'type A = Vec<u8|>;', 'type A = Vec|;'],
            ['deleteLeft', 'type A = Vec<|Vec<u8>>;', 'type A = Vec|;'],
            ['deleteLeft', 'type A = Vec<Vec<|u8>>;', 'type A = Vec<Vec|>;'],
            ['deleteLeft', 'let a: Vec<u8>|= b;', 'let a: Vec|= b;'],
            // one half of a token
            ['deleteLeft', 'type A = Vec<Vec<u8>>|;', 'type A = Vec|;'],
            ['deleteLeft', 'type A = Vec<Vec<u8>|>;', 'type A = Vec<Vec|>;'],
            ['deleteRight', 'type A = Vec<Vec<u8|>>;', 'type A = Vec<Vec|>;'],
            ['deleteRight', 'type A = Vec<Vec<u8>|>;', 'type A = Vec|;'],
            ['deleteRight', 'type A = Vec|<<T as A>::B>;', 'type A = Vec|;'],
            ['deleteLeft', 'fn f() { a >>| b; }', 'fn f() { a | b; }'],
            ['deleteLeft', 'fn f() { a <<| b; }', 'fn f() { a | b; }'],
            ['deleteLeft', 'fn f() { a >=| b; }', 'fn f() { a | b; }'],
            // turbofish
            ['deleteLeft', 'fn f() { a::<B>|(); }', 'fn f() { a|(); }'],
            ['deleteLeft', 'fn f() { a::<|B>(); }', 'fn f() { a|(); }'],
            ['deleteRight', 'fn f() { a|::<B>(); }', 'fn f() { a|(); }'],
            ['deleteRight', 'fn f() { a::<B|>(); }', 'fn f() { a|(); }'],
            ['deleteLeft', 'fn f() { a::<Vec<u8>>|(); }', 'fn f() { a|(); }'],
        ]) {
            assert.strictEqual(await press(src, command), expected, `${command} ${src}`)
        }
    })

    test('strings and characters are removed whole once a quote would be', async () => {
        for (const [command, src, expected] of [
            // between the quotes
            ['deleteLeft', 'let a = "foo|";', 'let a = "fo|";'],
            ['deleteRight', 'let a = "|foo";', 'let a = "|oo";'],
            ['deleteLeft', 'let a = "x😀|";', 'let a = "x|";'],
            ['deleteLeft', 'let a = br#"foo|"#;', 'let a = br#"fo|"#;'],
            ['deleteLeft', "let a = b'a|';", "let a = b'|';"],
            ['deleteLeft', 'let a = "f|o|o";', 'let a = "f|o";'],
            // removing a quote
            ['deleteLeft', 'let a = "|foo";', 'let a = |;'],
            ['deleteRight', 'let a = "foo|";', 'let a = |;'],
            ['deleteLeft', 'let a = "|";', 'let a = |;'],
            ['deleteLeft', 'let a = br#"foo"|#;', 'let a = |;'],
            ['deleteLeft', 'let a = br#|"foo"#;', 'let a = |;'],
            ['deleteLeft', 'let a = "fo|o"|;', 'let a = |;'],
            // empty characters
            ['deleteLeft', "let a = '|';", 'let a = |;'],
            ['deleteRight', "let a = '|';", 'let a = |;'],
            ['deleteLeft', "let a = b'|';", 'let a = |;'],
            ['deleteLeft', "let a = ''|;", 'let a = |;'],
            // next to the literal
            ['deleteLeft', 'let a = "foo"|;', 'let a = |;'],
            ['deleteRight', 'let a = |"foo";', 'let a = |;'],
        ]) {
            assert.strictEqual(await press(src, command), expected, `${command} ${src}`)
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

    test('names are combined by a second space', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [src, keys, expected] of [
            ['fn f() { a| }', '.one two three  ', 'fn f() { a.one_two_three| }'],
            ['fn f() { g(a|) }', ', my arg  ', 'fn f() { g(a, my_arg|) }'],
            [
                'fn f() {\n    g(\n        a,\n        |\n    )\n}',
                'my arg  ',
                'fn f() {\n    g(\n        a,\n        my_arg|\n    )\n}',
            ],
        ]) {
            assert.strictEqual(await type(src, keys), expected)
            assert.strictEqual(await typeAtOnce(src, keys), expected)
        }
        const editor = await open('fn f() { a.my var | }')
        await commands.executeCommand('type', { text: 'b' })
        await settle()
        assert.strictEqual(read(editor), 'fn f() { a.my var b| }')
    })

    test('`is` begins an assignment once the type is written', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [keys, expected] of [
            ['lc my value  u8 is7', 'const MY_VALUE: u8 = 7|'],
            ['lc my value  [u8; 1]is7', 'const MY_VALUE: [u8; 1] = 7|'],
            ['lc max size  7', 'const MAX_SIZE: 7|'], // the inferred type is selected
        ]) {
            assert.strictEqual(await type('|', keys), expected)
        }
        const editor = await open('|')
        for (const text of 'lc max size  ') {
            await commands.executeCommand('type', { text })
            await settle()
        }
        await commands.executeCommand('jumpToNextSnippetPlaceholder') // accepts the type
        await settle()
        for (const text of ' is7') {
            await commands.executeCommand('type', { text })
            await settle()
        }
        assert.strictEqual(read(editor), 'const MAX_SIZE: usize = 7|')
    })

    test('operators are inserted while typing', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [keys, expected] of [
            ['a za b', 'a + b|'],
            ['aza b', 'a + b|'],
            ['a zi b', 'a & b|'],
            ['a zi i', 'a & i|'], // begins a name, since it does not touch the operator
            ['a zii b', 'a && b|'],
            ['a zuu b', 'a || b|'],
        ]) {
            const typed = await type('fn f() { let c = |; }', keys)
            assert.strictEqual(typed, `fn f() { let c = ${expected}; }`, keys)
        }
        assert.strictEqual(
            await type('fn f() { if | {} }', 'a inz zii size'),
            'fn f() { if a != 0 && size| {} }',
        )
    })

    test('character literals are left once complete', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [src, keys, expected] of [
            ["'|'", 'a', "'a'|"],
            ["'|'", '🦀', "'🦀'|"],
            ["b'|'", 'a', "b'a'|"],
            ["'|'", '{', "'{'|"], // not closed automatically
            ["'|'", '(', "'('|"],
            ["'|'", '\\n', "'\\n'|"],
            ["'|'", '\\x41', "'\\x41'|"],
            ["'|'", '\\u1F980;', "'\\u{1F980}'|"],
            ['|', 'cof a', "'a'|"],
        ]) {
            const typed = await type(`let c = ${src};`, keys)
            assert.strictEqual(typed, `let c = ${expected};`, keys)
        }
        // intended: the typed character is undone along with the move
        for (const [keys, expected] of [
            ['a', "'|'"],
            ['\\x41', "'\\x4|'"],
        ]) {
            const editor = await open("let c = '|';")
            for (const text of keys) {
                await commands.executeCommand('type', { text })
                await settle()
            }
            await commands.executeCommand('undo')
            await settle()
            assert.strictEqual(read(editor), `let c = ${expected};`, keys)
        }
    })

    test('code is finished by `;` and `,`', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [src, keys, expected] of [
            // a file with a single line has no line separator to infer from its text
            ['|', 'fn my name;a: u8;u8;', 'fn my_name(a: u8) -> u8 {\n    |\n}'],
            ['|', 'struct my type;enum b;C,', 'struct MyType;\nenum B {\n    C,|\n}'],
            [
                'fn f() -> u8 {\n    |\n}\n\nfn g() {}',
                'let a  foo(b;a + 1;',
                'fn f() -> u8 {\n    let a = foo(b);\n    a + 1\n}\n\n|\n\nfn g() {}',
            ],
            ['fn f() {\n    |\n}', 'let a = [0; 4;;', 'fn f() {\n    let a = [0; 4];\n}\n\n|'],
            ['fn f() { a.b(c| + d, e) }', ',', 'fn f() { a.b(c + d,|, e) }'],
            ['fn f() { let a = "b|"; }', ';,', 'fn f() { let a = "b;,|"; }'],
        ]) {
            assert.strictEqual(await typeAtOnce(src, keys), expected, keys)
        }
    })

    test('finishing code is undone at once, even in several places', async function () {
        if (!canType) {
            this.skip()
        }
        const editor = await open('fn f() {\n    let my var|: = 1\n}')
        await commands.executeCommand('type', { text: ';' })
        await settle()
        assert.strictEqual(read(editor), 'fn f() {\n    let my_var = 1;\n    |\n}')
        await commands.executeCommand('undo')
        await settle()
        assert.strictEqual(read(editor), 'fn f() {\n    let my var|: = 1\n}')
    })

    test('attributes keep the indentation of the line', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [keys, expected] of [
            ['mu ', 'impl A {\n    #[must_use]|\n}'],
            ['il ', 'impl A {\n    #[inline]\n    |\n}'],
        ]) {
            assert.strictEqual(await type('impl A {\n    |\n}', keys), expected)
        }
    })

    test('the user is told why a completion was not applied', async () => {
        const running = 'vscode.git-base'
        await extensions.getExtension(running)!.activate()
        const { showWarningMessage } = window
        for (const [extensionId, culprit] of [
            ['a.missing', 'missing is not installed'],
            [running, 'git-base cannot refactor this code'],
        ]) {
            const editor = await open('let a = 1 x b|')
            const messages: string[] = []
            const stub = (message: string) => {
                messages.push(message)
                return Promise.resolve(undefined)
            }
            Object.assign(window, { showWarningMessage: stub })
            try {
                const completion = Completion.newInstance({
                    preview: new MarkdownString(),
                    target: new Range(0, 9, 0, 13),
                    snippet: '',
                    action: {
                        extensionId,
                        kind: 'refactor.extract',
                        range: new Range(0, 8, 0, 9),
                        resolver: () => undefined,
                    },
                })
                assert.ok(!(await TextInsertionService.runCompletion(editor, completion)))
            } finally {
                Object.assign(window, { showWarningMessage })
            }
            await settle()
            assert.strictEqual(editor.document.getText(), 'let a = 1 x b') // shorthand is kept
            assert.strictEqual(messages.length, 1)
            assert.ok(messages[0].includes(culprit), messages[0])
        }
    })

    test('a code action is kept even if its result cannot be corrected', async () => {
        const extensionId = 'vscode.git-base'
        await extensions.getExtension(extensionId)!.activate()
        const title = 'Insert text'
        const provider = languages.registerCodeActionsProvider('rust', {
            provideCodeActions(): CodeAction[] {
                const action = new CodeAction(title, CodeActionKind.RefactorExtract)
                const args = [{ snippet: 'b()' }]
                action.command = { title, command: 'editor.action.insertSnippet', arguments: args }
                return [action]
            },
        })
        const finishers: [string, ActionFinisher][] = [
            [
                'let a = b()|',
                () => {
                    throw new Error('expected by this test')
                },
            ],
            ['let a = |c.b()', () => ({ edits: [{ begin: 8, end: 8, text: 'c.' }], cursor: 8 })],
        ]
        try {
            for (const [expected, finish] of finishers) {
                const editor = await open('let a = x b|')
                const completion = Completion.newInstance({
                    preview: new MarkdownString(),
                    target: new Range(0, 8, 0, 11),
                    snippet: '',
                    action: {
                        extensionId,
                        kind: 'refactor.extract',
                        range: new Range(0, 8, 0, 8),
                        resolver: e => (e.title === title ? e.command : undefined),
                        finish,
                    },
                })
                assert.ok(await TextInsertionService.runCompletion(editor, completion))
                await settle()
                assert.strictEqual(read(editor), expected)
            }
        } finally {
            provider.dispose()
        }
    })

    test('types are declared by separate words', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [keys, expected] of [
            ['struct my type  a', 'struct MyType {\n    a|\n}'],
            ['mod my mod  ', 'mod my_mod {\n    |\n}'],
        ]) {
            assert.strictEqual(await typeAtOnce('|', keys), expected)
        }
    })

    test('completions and deletion work in lines that were just begun', async function () {
        if (!canType) {
            this.skip()
        }
        const src = 'fn f(\n    a: u8|\n) {}'
        assert.strictEqual(
            await type(src, ',\nfirst name is '),
            'fn f(\n    a: u8,\n    first_name: |\n) {}',
        )
        const editor = await open(src)
        await commands.executeCommand('type', { text: ',' })
        await commands.executeCommand('deleteLeft')
        await settle()
        assert.strictEqual(read(editor), src)
    })
})
