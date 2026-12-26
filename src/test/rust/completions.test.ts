import rustLanguage from '@/lang/rust/syntax'
import rustCompletions from '@/lang/rust/completions'
import rustScopes from '@/lang/rust/scopes'
import DocumentInfo from '@/document_info'
import LanguageInfo from '@/language_info'
import { Completion, CompletionContext } from '@/schema/completions'
import IntervalTreeService from '@/services/interval_tree_service'
import * as assert from 'assert'
import { Position, TextDocument } from 'vscode'

const langInfo = LanguageInfo.newInstance(rustCompletions, rustLanguage, rustScopes)

/** Returns a document that is never opened, since doing so for every keystroke is slow. */
function documentOf(content: string): TextDocument {
    const lines = content.split('\n')
    return {
        version: 1,
        fileName: 'test.rs',
        getText: () => content,
        lineAt: (line: number) => ({ text: lines[line] }),
        offsetAt: ({ line, character }: Position) =>
            lines.slice(0, line).join('\n').length +
            (line === 0 ? 0 : 1) +
            Math.min(character, lines[line].length),
        positionAt(offset: number) {
            const before = content.slice(0, offset).split('\n')
            return new Position(before.length - 1, before.at(-1)!.length)
        },
    } as unknown as TextDocument
}

/** Returns the first match, and the trigger that applies it, once `key` is typed at the offset. */
function match(
    document: TextDocument,
    key: string,
    offset: number,
): { completion: Completion; trigger: string } | undefined {
    const active = document.positionAt(offset)
    const cursor = new Position(active.line, active.character + 1)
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

/** Returns the text after the character before `|` is typed and the completion is applied. */
function complete(marked: string): string | undefined {
    const keyIdx = marked.indexOf('|') - 1
    const typed = marked.replace('|', '')
    const content = typed.slice(0, keyIdx) + typed.slice(keyIdx + 1)
    const document = documentOf(content)
    const found = match(document, typed[keyIdx], keyIdx)
    if (!found) {
        return undefined
    }
    const { target, snippet } = found.completion
    const begin = document.offsetAt(target.start)
    return typed.slice(0, begin) + snippet + typed.slice(keyIdx + 1)
}

/** Returns the text to be extracted and its name once the space before `|` is typed. */
function extracted(marked: string): [string, string] | undefined {
    const keyIdx = marked.indexOf('|') - 1
    const content = marked.slice(0, keyIdx) + marked.slice(keyIdx + 2)
    const document = documentOf(content)
    const action = match(document, marked[keyIdx], keyIdx)?.completion.action
    if (!action?.name) {
        return undefined
    }
    const { start, end } = action.range
    return [content.slice(document.offsetAt(start), document.offsetAt(end)), action.name]
}

suite('Rust Completions', () => {
    suiteSetup(async () => {
        await IntervalTreeService.start()
    })

    test('slices are expanded with every flag', () => {
        for (const end of ['', ';', ' + 1;']) {
            for (const [flags, prefix] of [
                ['', ''],
                ['r', '&'],
                ['m', '&mut '],
                ['mr', '&mut '],
                ['ar', "&'a "],
                ['amr', "&'a mut "],
            ]) {
                assert.strictEqual(
                    complete(`fn f() {\n    foo.${flags}s|${end}\n}`),
                    `fn f() {\n    ${prefix}[foo]${end}\n}`,
                )
            }
        }
    })

    test('slices contain the whole target', () => {
        for (const [src, expected] of [
            ['fn f() { let x: Vec<Vec<u8>>.rs|; }', 'fn f() { let x: &[Vec<Vec<u8>>]; }'],
            ['fn f() { x = 1 + &foo.s|; }', 'fn f() { x = 1 + [&foo]; }'],
            ['fn f() -> u8.rs| {}', 'fn f() -> &[u8] {}'],
            ['fn f() { g(foo.s|) }', 'fn f() { g([foo]) }'],
            ['fn f() { a(\n    b,\n).s|; }', 'fn f() { [a(\n    b,\n)]; }'],
        ]) {
            assert.strictEqual(complete(src), expected)
        }
    })

    test('slices are expanded wherever there is a type', () => {
        for (const [before, after] of [
            ['fn f<T: AsRef<', '>>(t: T) {}'],
            ['fn f<T: AsRef<', ''], // not closed yet
            ['fn f<T: Foo + ', '>(t: T) {}'],
            ['fn f<T>(t: T) where T: AsRef<', '> {}'],
            ['fn f(t: ', ') {}'],
            ['fn f(t: impl AsRef<', '>) {}'],
            ['struct A<T: AsRef<', '>> { a: T }'],
            ['struct A { a: ', ' }'],
            ['impl AsRef<', '> for A {}'],
            ['impl Foo for ', ' {}'],
            ['trait A: AsRef<', '> {}'],
            ['type A = ', ';'],
        ]) {
            assert.strictEqual(complete(`${before}u8.rs|${after}`), `${before}&[u8]${after}`)
        }
    })

    test('text in comments and strings is not a slice', () => {
        for (const src of ['// see main.rs|', '/* main.rs| */', 'const A: &str = "main.rs|";']) {
            assert.strictEqual(complete(src), undefined, src)
        }
    })

    test('names are not slices', () => {
        for (const src of ['x.abs|', 'x.rrs|', 'x.bars_s|', 'foo .s|', 'foos|', '.s|']) {
            assert.strictEqual(complete(`fn f() { ${src} }`), undefined, src)
        }
    })

    test('parameters are expanded', () => {
        for (const [src, expected] of [
            ['p', '${1:name}: ${2:Type}'],
            ['rsp', '&self'],
            ['amrsp', "&'a mut self"],
            ['map', undefined],
            ['step', undefined],
        ] as const) {
            assert.strictEqual(
                complete(`fn f(${src}|) {}`),
                expected === undefined ? undefined : `fn f(${expected}) {}`,
                src,
            )
        }
    })

    test('statements are expanded inside macro calls', () => {
        for (const [src, expected] of [
            ['l', 'let '],
            ['p', 'println!("$0");'],
        ]) {
            assert.strictEqual(
                complete(`fn f() { a! { b = c => {\n${src}|\n} } }`),
                `fn f() { a! { b = c => {\n${expected}\n} } }`,
            )
        }
    })

    test('ordinary code is left alone', () => {
        const code = [
            'use std::fmt;',
            '#[derive(Debug, Clone)]',
            'struct Empty;',
            'fn add(left: u8, map: &mut str) -> u8 {',
            '    let mut total = left + 1;',
            '    let step: u8 = if map.is_empty() { 1 } else { 2 };',
            '    if total > step {',
            '        return total;',
            '    } else if total == 2 {',
            '        total = total.abs() as u8;',
            '    }',
            '    total',
            '}',
            'struct Pair { name: u8, items: str }',
            'const MAX: u8 = 3;',
        ].join('\n')
        for (let offset = 0; offset < code.length; ++offset) {
            const document = documentOf(code.slice(0, offset))
            const found = match(document, code[offset], offset)
            const applied = found?.trigger === '' || found?.trigger === (code[offset + 1] ?? '')
            assert.ok(!applied, JSON.stringify(code.slice(0, offset + 1)))
        }
    })

    test('extraction covers the nearest scope up to the shorthand', () => {
        for (const [src, code, name] of [
            ['fn f() { let y = a * b + c x my sum |; }', 'a * b + c', 'my_sum'],
            ['fn f() {\n    let y = a * b x area |\n    g();\n}', 'a * b', 'area'], // no semicolon yet
            ['fn f() { let y = g(a, b) x step 2 |; }', 'g(a, b)', 'step_2'],
            ['fn f() { let y = x x next x |; }', 'x', 'next_x'],
            ['fn f() { let y = p.x x get |; }', 'p.x', 'get'],
            ['fn f() { let y = x as u8 x cast |; }', 'x as u8', 'cast'],
            ['fn f() { match n { Some(x) => x + 1 x inc |, None => 0 } }', 'x + 1', 'inc'],
            ['fn f() { if a {\n    b();\n    c();\n    x d |\n} }', 'b();\n    c();', 'd'],
            ['fn f() { for a in b { c(a); x d | } }', 'c(a);', 'd'],
        ]) {
            assert.deepStrictEqual(extracted(src), [code, name], src)
        }
    })

    test('extraction is ignored where there is nothing to extract', () => {
        for (const src of [
            'fn f() { let y = x a |; }',
            'fn f() { let y = a * x |; }',
            'fn f() { let y = a * x b |; }',
            'fn f() { let y = p.x b |; }',
            'fn f() { let y = a x |; }', // no name
            'fn f() { let y = a x as u8 |; }',
            'fn f() { let y = a x 2 b |; }',
            'fn f() { let y = g(a, b x c |); }',
            'fn f() { let y = a x b | + c; }',
            'fn f() { let y = a; // b x c |\n }',
            'fn f() { let y = "a x b |"; }',
            'fn f(a: u8 x b |) {}',
            'a x b |',
        ]) {
            assert.strictEqual(extracted(src), undefined, src)
        }
    })
})
