import { ActionFinisher, Completion } from '@/schema/completions'
import LanguageInfoService from '@/services/language_info_service'
import LineLimitService from '@/services/line_limit_service'
import TextInsertionService from '@/services/text_insertion_service'
import * as assert from 'assert'
import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import {
    CodeAction,
    CodeActionKind,
    commands,
    ConfigurationTarget,
    extensions,
    languages,
    MarkdownString,
    Range,
    Selection,
    TextEditor,
    Uri,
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

/** Waits for the condition to be met, for up to 2 seconds. */
async function waitUntil(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 2000
    do {
        await settle()
    } while (!condition() && Date.now() < deadline)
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

    test('two spaces begin the next item, unless they complete a shorthand', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [src, keys, expected] of [
            ['struct A {\n    b: u8|\n}', '  c', 'struct A {\n    b: u8,\n    c|\n}'],
            [
                'fn f() {\n    g(\n        a|\n    );\n}',
                '  ',
                'fn f() {\n    g(\n        a,\n        |\n    );\n}',
            ],
            ['struct A {\n    b: u8|\n}', '   ', 'struct A {\n    b: u8,\n}\n\n|'],
            ['struct A {\n    |\n}', 'first name  ', 'struct A {\n    first_name: Type|\n}'],
            [
                'fn f() {\n    g(\n        |\n    );\n}',
                'if  ',
                'fn f() {\n    g(\n        if | {}\n    );\n}',
            ],
        ]) {
            assert.strictEqual(await type(src, keys), expected)
        }
        const editor = await open('struct A {\n    b: u8|\n}')
        await commands.executeCommand('type', { text: ' ' })
        await commands.executeCommand('type', { text: ' ' })
        await settle()
        await commands.executeCommand('undo')
        await settle()
        assert.strictEqual(read(editor), 'struct A {\n    b: u8 |\n}')
    })

    test('the shorthand is restored if a refactoring is unavailable', async function () {
        if (!canType) {
            this.skip()
        }
        const src = 'fn f() { let x = a + b |; }'
        assert.strictEqual(await type(src, 'x c d  '), 'fn f() { let x = a + b x c d  |; }')
    })

    test('long lines are broken while typing, and all at once undone', async function () {
        if (!canType) {
            this.skip()
        }
        const args =
            'first_argument, second_argument, third_argument, fourth_argument, fifth_argument'
        const src = `fn f() {\n    let x = foo(${args}|);\n}`
        const broken = `fn f() {\n    let x = foo(\n        ${args.replaceAll(', ', ',\n        ')}`
        const editor = await open(src)
        await setRulers([90])
        try {
            for (const text of ', a') {
                await commands.executeCommand('type', { text })
                await settle()
            }
            assert.strictEqual(read(editor), `${broken},\n        a|\n    );\n}`)
            await commands.executeCommand('type', { text: ')' })
            await settle()
            assert.strictEqual(read(editor), `${broken},\n        a,\n    )|;\n}`)

            for (let count = 0; count < 10 && read(editor) !== src; ++count) {
                await commands.executeCommand('undo')
                await settle()
            }
            assert.strictEqual(read(editor), src)
            await commands.executeCommand('type', { text: ',' })
            await settle()
            assert.strictEqual(read(editor), `${broken},\n        |\n    );\n}`)
        } finally {
            await setRulers(undefined)
        }
    })

    test('closing brackets are not inserted twice after a line is broken', async function () {
        if (!canType) {
            this.skip()
        }
        await setRulers([60])
        try {
            for (const [keys, expected] of [
                [
                    'return Err(Error::new("one two three four five six seven, eight"))',
                    'return Err(Error::new(\n        "one two three four five six seven, eight",\n    ))|',
                ],
                [
                    'let a_very_long_variable_name: Number = first(second(a, b), c)',
                    'let a_very_long_variable_name: Number =\n        first(second(a, b), c)|',
                ],
                [
                    'let x = "one two three four five six seven eight nine ten \\" a"',
                    'let x = "one two three four five six seven eight nine \\\n             ten \\" a"|',
                ],
            ]) {
                const editor = await open('fn f() {\n    |\n}')
                await Promise.all([...keys].map(e => commands.executeCommand('type', { text: e })))
                await settle()
                assert.strictEqual(read(editor), `fn f() {\n    ${expected}\n}`)
            }
        } finally {
            await setRulers(undefined)
        }
    })

    test('statements are ended by a semicolon, and all at once undone', async function () {
        if (!canType) {
            this.skip()
        }
        const src = 'fn f() {\n    let x = a(\n        b(c|),\n    )\n}'
        const expected = 'fn f() {\n    let x = a(\n        b(c),\n    );\n    |\n}'
        const editor = await open(src)
        await commands.executeCommand('type', { text: ';' })
        await settle()
        assert.strictEqual(read(editor), expected)
        await commands.executeCommand('undo')
        await settle()
        assert.strictEqual(editor.document.getText(), src.replace('|', ''))
        assert.strictEqual(await typeAtOnce(src, ';\nd'), expected.replace('|', 'd|'))
        assert.strictEqual(
            await typeAtOnce('fn f() { let x = [0|] }', ';2'),
            'fn f() { let x = [0; 2|] }',
        )
    })

    test('a key typed again reverts what it did', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [src, keys, expected] of [
            ['fn f() { g(a|, b) }', ';;', 'fn f() { g(a;|, b) }'],
            ['fn f() {\n    let x = [0|]\n}', ';;', 'fn f() {\n    let x = [0];\n    |\n}'],
            ['fn f() { let (a, |) = b; }', '..', 'fn f() { let (a, ..|) = b; }'],
            ['fn f() { a.iter(|); }', '.b', 'fn f() { a.iter().b|; }'],
            ['fn f() { a.drain(|); }', '..', 'fn f() { a.drain(..|); }'],
            ['fn f() { g(a, |).h(); }', '.i', 'fn f() { g(a)\n    .i|\n    .h(); }'],
        ]) {
            assert.strictEqual(await type(src, keys), expected)
            assert.strictEqual(await typeAtOnce(src, keys), expected)
        }
    })

    test('spaces are added around symbols', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [src, keys, expected] of [
            ['fn f() { | }', 'x==y&&z', 'fn f() { x == y && z| }'],
            ['fn f() { | }', 'x="a"', 'fn f() { x = "a"| }'],
            ['fn f() { | }', 'x=g(a,b)', 'fn f() { x = g(a, b)| }'],
            ['fn f() { | }', 'S{a}', 'fn f() { S { a }| }'],
            ['fn f() { g|; }', '( a', 'fn f() { g(\n    a|\n); }'],
        ]) {
            assert.strictEqual(await type(src, keys), expected)
            assert.strictEqual(await typeAtOnce(src, keys), expected)
        }
    })

    test('names are combined by a second space', async function () {
        if (!canType) {
            this.skip()
        }
        for (const [src, keys, expected] of [
            ['fn f() { a| }', '.one two three  ', 'fn f() { a.one_two_three| }'],
            ['fn f() { g(a|) }', ',my arg  ', 'fn f() { g(a, my_arg|) }'],
            // the first two spaces combine the words, and the others begin the next item
            [
                'fn f() {\n    g(\n        a,\n        |\n    )\n}',
                'my arg    b',
                'fn f() {\n    g(\n        a,\n        my_arg,\n        b|\n    )\n}',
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
            ['pub struct my type;', 'pub struct MyType;\n\n|'],
        ]) {
            assert.strictEqual(await typeAtOnce('|', keys), expected)
        }
    })

    test('blocks after a split condition are closed', async function () {
        if (!canType) {
            this.skip()
        }
        const src = 'fn f() {\n    if a\n        && b|\n}'
        assert.strictEqual(await type(src, ' {'), 'fn f() {\n    if a\n        && b\n    {|}\n}')
    })

    test('long lines are not broken without a limit', async function () {
        if (!canType) {
            this.skip()
        }
        await setRulers([])
        try {
            const src = `fn f() {\n    let x = foo(${'long_argument, '.repeat(12)}a|);\n}`
            assert.strictEqual(await type(src, ', b'), src.replace('|', ', b|'))
        } finally {
            await setRulers(undefined)
        }
    })

    test('completions and deletion work in lines that were just begun', async function () {
        if (!canType) {
            this.skip()
        }
        const src = 'fn f(\n    a: u8|\n) {}'
        assert.strictEqual(
            await type(src, ', first name is '),
            'fn f(\n    a: u8,\n    first_name: Type|\n) {}',
        )
        const editor = await open(src)
        await commands.executeCommand('type', { text: ',' })
        await commands.executeCommand('deleteLeft')
        await settle()
        assert.strictEqual(read(editor), src)
    })

    test('the limit is read from the nearest configuration file', async () => {
        await LanguageInfoService.start()
        const root = Uri.file(await mkdtemp(join(tmpdir(), 'deadeye-')))
        try {
            const write = (path: string, contents: string): Thenable<void> =>
                workspace.fs.writeFile(Uri.joinPath(root, path), new TextEncoder().encode(contents))
            await write('rustfmt.toml', 'max_width = 70')
            await write('a/b.rs', '')
            await write('c/.rustfmt.toml', 'max_width = 50')
            await write('c/b.rs', '')
            await write('d/rustfmt.toml', 'edition = "2021"')
            await write('d/b.rs', '')
            await setRulers([33])
            for (const [path, expected] of [
                ['a/b.rs', 70],
                ['c/b.rs', 50],
                ['d/b.rs', 33],
            ] as const) {
                const document = await workspace.openTextDocument(Uri.joinPath(root, path))
                LineLimitService.get(document)
                await waitUntil(() => LineLimitService.get(document) === expected)
                assert.strictEqual(LineLimitService.get(document), expected, path)
            }
        } finally {
            await setRulers(undefined)
            await workspace.fs.delete(root, { recursive: true })
        }
    })
})

async function setRulers(rulers: readonly number[] | undefined): Promise<void> {
    await workspace.getConfiguration('editor').update('rulers', rulers, ConfigurationTarget.Global)
}
