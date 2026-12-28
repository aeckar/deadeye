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
        positionAt(offset: number): Position {
            const before = content.slice(0, offset).split('\n')
            return new Position(before.length - 1, before.at(-1)!.length)
        },
    } as unknown as TextDocument
}

type Match = { readonly completion: Completion; readonly trigger: string }

/** Returns the first match, and the trigger that applies it, once `key` is typed at the offset. */
function match(document: TextDocument, key: string, offset: number): Match | undefined {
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

/** Returns the text after the character before `|` is typed and the completion is applied. */
function complete(marked: string): string | undefined {
    const key = [...marked.slice(0, marked.indexOf('|'))].at(-1)!
    const keyIdx = marked.indexOf('|') - key.length
    const typed = marked.replace('|', '')
    const content = typed.slice(0, keyIdx) + typed.slice(keyIdx + key.length)
    const document = documentOf(content)
    const found = match(document, key, keyIdx)
    if (!found) {
        return undefined
    }
    const { target, snippet, consumesKey } = found.completion
    const source = consumesKey ? content : typed // otherwise, the key is part of the target
    const updated = documentOf(source)
    const begin = updated.offsetAt(target.start)
    return source.slice(0, begin) + snippet + source.slice(updated.offsetAt(target.end))
}

/** Returns the text to be extracted and its name once the space before `|` is typed. */
function extracted(marked: string): [string, string] | undefined {
    const keyIdx = marked.indexOf('|') - 1
    const content = marked.slice(0, keyIdx) + marked.slice(keyIdx + 2)
    const document = documentOf(content)
    const action = match(document, marked[keyIdx], keyIdx)?.completion.action
    if (!action || action.name === null) {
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

    test('slices are given a size only where there is a type', () => {
        for (const [src, expected] of [
            ['fn f() { let x: u8.7s|; }', 'fn f() { let x: [u8; 7]; }'],
            ['fn f() { let x: u8.7s| = a; }', 'fn f() { let x: [u8; 7] = a; }'],
            ['fn f(a: u8.r128s|) {}', 'fn f(a: &[u8; 128]) {}'],
            ['fn f(a: u8.amr10s|) {}', "fn f(a: &'a mut [u8; 10]) {}"],
            ['struct A { a: Vec<u8>.0s| }', 'struct A { a: [Vec<u8>; 0] }'],
            ['fn f(a: Vec<u8.7s|>) {}', 'fn f(a: Vec<[u8; 7]>) {}'],
            ['fn f(a: [u8; 7].2s|) {}', 'fn f(a: [[u8; 7]; 2]) {}'],
            ['fn f() -> u8.7s| {}', 'fn f() -> [u8; 7] {}'],
            ['type A = u8.7s|;', 'type A = [u8; 7];'],
            ['struct A(u8.7s|);', 'struct A([u8; 7]);'],
            ['struct A<T>(pub u8, pub T.r7s|)', 'struct A<T>(pub u8, pub &[T; 7])'],
            ['struct A(pub(crate) u8.7s|);', 'struct A(pub(crate) [u8; 7]);'],
            ['enum A { B(u8.7s|) }', 'enum A { B([u8; 7]) }'],
            ['enum A { B(u8), C(u8, u8.7s|', 'enum A { B(u8), C(u8, [u8; 7]'],
            ['impl A for u8.7s| {}', 'impl A for [u8; 7] {}'],
            ['impl<T> A for T.7s| where T: B {}', 'impl<T> A for [T; 7] where T: B {}'],
            ['impl A for B { fn f() { a.7s|; } }', undefined],
            ['enum A { B = c(d.7s|) }', undefined],
            ['fn f() { a.7s|; }', undefined],
            ['fn f() { let x = a.r7s|; }', undefined],
            ['fn f(a: u8.7rs|) {}', undefined], // must be directly before `s`
        ] as const) {
            assert.strictEqual(complete(src), expected, src)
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

    /** Asserts that each completion is applied, or that there is none if `undefined`. */
    function check(cases: readonly (readonly [string, string | undefined])[]) {
        for (const [src, expected] of cases) {
            assert.strictEqual(complete(src), expected, src)
        }
    }

    test('names written as separate words are formatted', () => {
        check([
            ['fn f() { let my var | }', 'fn f() { let my_var =  }'],
            ['fn f() { let mut match count | }', 'fn f() { let mut match_count =  }'],
            ['fn f() { let my var | = 2; }', 'fn f() { let my_var = 2; }'],
            ['fn f() { let my var |: u8 = 2; }', 'fn f() { let my_var: u8 = 2; }'],
            ['pub const max size |', 'pub const MAX_SIZE: ${1:usize}'],
            ['static mut a b |', 'static mut A_B: '],
            ['fn f(first name |) {}', 'fn f(first_name: ) {}'],
            ['fn f(a: u8, mut is ok |) {}', 'fn f(a: u8, mut is_ok: ${1:bool}) {}'],
            ['struct A {\n    pub(crate) a b |\n}', 'struct A {\n    pub(crate) a_b: \n}'],
        ])
    })

    test('names of types and modules begin a body', () => {
        check([
            ['struct my type |', 'struct MyType {\n\t$0\n}'],
            ['pub(crate) enum kind |', 'pub(crate) enum Kind {\n\t$0\n}'],
            ['    trait HTTPServer |', '    trait HTTPServer {\n\t$0\n}'],
            ['mod my mod |', 'mod my_mod {\n\t$0\n}'],
            ['struct A |{}', undefined],
            ['// struct a |', undefined],
            ['struct |', undefined],
        ])
    })

    test('names followed by `is` are given a type', () => {
        check([
            ['fn f() { let total is| }', 'fn f() { let total:  }'],
            ['fn f() { let total is|= 2; }', 'fn f() { let total: $0 = 2; }'],
            ['fn f() { let my idx is| = 2; }', 'fn f() { let my_idx: ${1:usize} = 2; }'],
            ['fn f() { let my idx is|= 2; }', 'fn f() { let my_idx: ${1:usize} = 2; }'],
            ['fn f() { let user count is| }', 'fn f() { let user_count: ${1:usize} }'],
            ['fn f(a is|) {}', 'fn f(a: ) {}'],
            ['const a is|', 'const A: '],
        ])
    })

    test('`is` after a type begins an assignment', () => {
        check([
            ['const A: u8 is|', 'const A: u8 = '],
            ['static mut A: Vec<u8> is|;', 'static mut A: Vec<u8> = ;'],
            ["fn f() { let a: &'a [u8; 7] is| }", "fn f() { let a: &'a [u8; 7] =  }"],
            ['fn f() { if b { let a: u8 is| } }', 'fn f() { if b { let a: u8 =  } }'],
            ['const A: [u8; 7]is|', 'const A: [u8; 7] = '],
            ['const A: (u8, u8)is|;', 'const A: (u8, u8) = ;'],
            ['const A: Vec<u8>is|', 'const A: Vec<u8> = '],
            ['const A: Vec<Vec<u8>>is|', 'const A: Vec<Vec<u8>> = '],
            // the beginning of `isize`
            ['const A: &is|', undefined],
            ["const A: &'a is|", undefined],
            ['const A: Vec<is|', undefined],
            ['const A: [is|', undefined],
            ['const A: (u8, is|', undefined],
            ['const A: *const is|', undefined],
            ['static A: &mut is|', undefined],
            ['fn f() { let g: fn(u8) -> is| }', undefined],
            ['const A:is|', undefined],
            ['const A: is|', undefined],
            ['const A: This|', undefined],
            ['const A: u8 is| = 1;', undefined],
            ['const A: u8 /* is| */', undefined],
            ['fn f(a: u8 is|) {}', undefined],
            ['struct A { a: u8 is| }', undefined],
        ])
    })

    test('names are combined wherever they are used', () => {
        for (const [src, expected] of [
            ['a.one two three |', 'a.one_two_three'],
            ['a\n    .my method |()', 'a\n    .my_method()'],
            ['my_mod::my func |()', 'my_mod::my_func()'],
            ['foo(my arg |)', 'foo(my_arg)'],
            ['foo(a, my arg |)', 'foo(a, my_arg)'],
            ['foo(\n    a,\n    my arg |\n)', 'foo(\n    a,\n    my_arg\n)'],
            ['println!("{}", my arg |)', 'println!("{}", my_arg)'],
            ['P { a, my field | }', 'P { a, my_field }'],
            ['a[my idx |]', 'a[my_idx]'],
            ['a = b + !my var |;', 'a = b + !my_var;'],
            ['return my var |;', 'return my_var;'],
            ['let a = b as u8 + my var |;', 'let a = b as u8 + my_var;'],
            ['a.item 2 |', 'a.item_2'],
            ['a.my type |', 'a.my_type'], // the last word is a keyword
            ['let (a, my var |) = b;', 'let (a, my_var) = b;'],
            ['for my item | in a {}', 'for my_item in a {}'],
            ['for a in my list | {}', 'for a in my_list {}'],
        ]) {
            assert.strictEqual(complete(`fn f() { ${src} }`), `fn f() { ${expected} }`, src)
        }
    })

    test('combined names of types are in PascalCase', () => {
        check([
            ['type my type |', 'type MyType'],
            ['enum A { B, my variant | }', 'enum A { B, MyVariant }'],
            ['fn f(a: &my type |) {}', 'fn f(a: &MyType) {}'],
            ['fn f(a: *const my type |) {}', 'fn f(a: *const MyType) {}'],
            ['fn f(a: Vec<my type |>) {}', 'fn f(a: Vec<MyType>) {}'],
            ['fn f() -> my type | {}', 'fn f() -> MyType {}'],
            ['fn f<const max size |: u8>() {}', 'fn f<const MAX_SIZE: u8>() {}'],
            ['impl my trait | {}', 'impl MyTrait {}'],
            ['impl A for my type | {}', 'impl A for MyType {}'],
            ['use a::my mod |;', 'use a::my_mod;'],
            ['fn my func |() {}', 'fn my_func() {}'],
        ])
    })

    test('words that begin another completion are not combined', () => {
        check([
            ['fn f() { a.pos x | }', 'fn f() { a.pos_x }'], // no name after the prefix
            ['fn f() { a = x pos | }', 'fn f() { a = x_pos }'], // no code before the prefix
            ['fn f() { g(a, b x c |); }', undefined],
            ['fn f() { g(b() x c |); }', undefined],
        ])
    })

    test('words that are not a name are ignored', () => {
        check(
            [
                'fn f() { let x | }',
                'fn f() { let is| }',
                'fn f() { let mut x | }',
                'fn f() { let 2 b | }',
                'fn f() { // let a b |\n }',
                'pub const unsafe fn |',
                "fn f(a: &'static str |) {}",
                'fn f() { let type is| }',
                'fn f() { a b  | }', // more than one space
                'fn f() { a as b | }',
                'fn f() { a if b | }',
                'fn f() { a b |c }',
                'fn f() { "a b |" }',
                'fn f() { a // b c |\n }',
                '#[a(b c |)]',
                'macro_rules! a { (b c |) => {} }',
            ].map(e => [e, undefined]),
        )
    })

    test('functions are declared with modifiers in canonical order', () => {
        const extern = 'extern "${1:C}"'
        check([
            ['f|', 'fn '],
            ['uxpf|', `pub unsafe ${extern} fn `],
            ['impl A {\n    pcf|\n}', 'impl A {\n    pub const fn \n}'],
            ['extern "C" uf|', 'unsafe extern "C" fn '],
            ['pub(crate) af|', 'pub(crate) async fn '],
            ['c|fn a() {}', 'const fn a() {}'],
            ['pub unsafe c|fn a() {}', 'pub const unsafe fn a() {}'],
            ['caf|', undefined],
            ['async c|fn a() {}', undefined],
            ['pub pf|', undefined],
            ['const|fn a() {}', undefined],
            ['c|fname', undefined],
            ['fn a() { f| }', undefined],
        ])
    })

    test('attributes keep the indentation of the line', () => {
        check([
            ['mu|', '#[must_use]'],
            ['mustuse|', '#[must_use]'],
            ['impl A {\n    mu|\n}', 'impl A {\n    #[must_use]\n}'],
            ['impl A {\n    mustuse|\n}', 'impl A {\n    #[must_use]\n}'],
            ['impl A {\n    il|\n}', 'impl A {\n    #[inline]\n\n}'],
            ['impl A {\n    inline|\n}', 'impl A {\n    #[inline]\n\n}'],
            ['impl A {\n    a mu|\n}', undefined],
        ])
    })

    test('if-statements are inserted by two spaces', () => {
        check([
            ['fn f() { if  | }', 'fn f() { if $0 {} }'],
            ['fn f() { g(if  |); }', 'fn f() { g(if $0 {}); }'],
            ['fn f() { if | }', undefined],
            ['fn f() { elif  | }', undefined],
            ['fn f() { if  |a {} }', undefined],
            ['fn f() { match a { b if  | } }', undefined],
            ['fn f() { // if  |\n }', undefined],
        ])
    })

    test('else blocks are inserted after the enclosing if-statement', () => {
        const block = (word: string, before = 'b();'): string =>
            `fn f() {\n    if a {\n        ${before}\n        ${word}\n    }\n}`
        const start = 'fn f() {\n    if a {\n        b();\n'
        check([
            [block('else|'), start + '    } else {\n    \t$0\n    }\n}'],
            [block('elif|'), start + '    } else if $1 {\n    \t$0\n    }\n}'],
            [block('else|', 'if b {}'), undefined], // belongs to the inner statement
            ['fn f() {\n    loop {\n        else|\n    }\n}', undefined],
            ['fn f() {\n    if a {\n    } else {\n        elif|\n    }\n}', undefined],
            ['fn f() {\n    if a {\n        elif|\n        b();\n    }\n}', undefined],
            ['fn f() { if a { elif| } }', undefined],
            [
                'if a {\n} else if b {\n    elif|\n}',
                'if a {\n} else if b {\n} else if $1 {\n\t$0\n}',
            ],
        ])
    })

    test('types and literals are expanded according to scope', () => {
        check([
            ['fn f(a: vecof|) {}', 'fn f(a: Vec<$0>) {}'],
            ['fn f() -> string| {}', 'fn f() -> String {}'],
            ['fn f(a: Vec<setof|>) {}', 'fn f(a: Vec<HashSet<$0>>) {}'],
            ['fn f() { let a = vecof|; }', 'fn f() { let a = vec![$0]; }'],
            ['fn f() { g(bsof|); }', 'fn f() { g(b"$0"); }'],
            ['fn f() { let a = aof|; }', 'fn f() { let a = [$0]; }'],
            ['fn f() { g(raof|); }', 'fn f() { g(&[$0]); }'],
            ['fn f(a: aof|) {}', undefined],
            ['fn f() { let a = string|; }', undefined],
            ['fn f() { my_sof|; }', undefined],
            ['fn f() { "sof|"; }', undefined],
            ['fn f(string|: u8) {}', undefined],
        ])
    })

    test('character literals are left once complete', () => {
        const cases: [string, string | undefined][] = [
            // typed into an empty literal, or one with an unfinished escape
            [String.raw`'a|'`, String.raw`'a'$0`],
            [String.raw`'🦀|'`, String.raw`'🦀'$0`],
            [String.raw`b'a|'`, String.raw`b'a'$0`],
            [String.raw`'\|'`, undefined],
            [String.raw`'\n|'`, String.raw`'\n'$0`],
            [String.raw`'\\|'`, String.raw`'\\\'$0`], // escaped in the snippet
            [String.raw`'\'|'`, String.raw`'\''$0`],
            [String.raw`'\x|'`, undefined],
            [String.raw`'\x4|'`, undefined],
            [String.raw`'\x41|'`, String.raw`'\x41'$0`],
            [String.raw`'\u|'`, String.raw`'\u{$0}'`],
            [String.raw`'\u{1|}'`, undefined],
            [String.raw`'\u{10FFFF|}'`, String.raw`'\u{10FFFF}'$0`],
            [String.raw`'\u{1F980;|}'`, String.raw`'\u{1F980}'$0`],
            [String.raw`'\u{41}|}'`, String.raw`'\u{41}'$0`],
            // closing quotes that are already there
            [String.raw`''|'`, String.raw`''$0`],
            [String.raw`'a'|'`, String.raw`'a'$0`],
            // not the only character, or not within a literal
            [String.raw`'ab|'`, undefined],
            [String.raw`'x|a'`, undefined],
            [String.raw`'a'x|'b'`, undefined],
        ]
        check(
            cases.map(([src, expected]) => [
                `let c = ${src};`,
                expected === undefined ? undefined : `let c = ${expected};`,
            ]),
        )
        check([
            [String.raw`let s = "x 'a|'";`, undefined],
            [String.raw`// 'a|'`, undefined],
        ])
    })

    test('operators are inserted after an operand', () => {
        for (const [form, operator] of [
            ['za', '+'],
            ['zs', '-'],
            ['zd', '/'],
            ['zm', '*'],
            ['zr', '%'],
            ['zx', '^'],
            ['zu', '|'],
            ['zi', '&'],
            ['|u', '||'],
            ['&i', '&&'],
        ]) {
            // the cursor is marked by the last `|` in the source
            const src = `fn f() { let c = a ${form}`
            const document = documentOf(src.slice(0, -1) + '; }')
            const found = match(document, form[1], src.length - 1)
            assert.strictEqual(found?.completion.snippet, operator, form)
            assert.strictEqual(found.completion.target.start.character, src.length - 2, form)
        }
        check([
            ['fn f() { g(a.b() za|); }', 'fn f() { g(a.b() +); }'],
            ['fn f() { a[0]zs| }', 'fn f() { a[0] - }'],
            ['fn f() { countza| }', 'fn f() { count + }'],
            ['fn f() { 10zm| }', 'fn f() { 10 * }'],
            ['fn f() { a? zd| }', 'fn f() { a? / }'],
            ['fn f() { if a zi| {} }', 'fn f() { if a & {} }'],
            ['fn f() { if let Some(b) = a zi| {} }', 'fn f() { if let Some(b) = a & {} }'],
            ['fn f() { while a zx| {} }', 'fn f() { while a ^ {} }'],
            ['fn f() { match a { b => c zr|, } }', 'fn f() { match a { b => c %, } }'],
            ['fn f() { println!("{}", a za|); }', 'fn f() { println!("{}", a +); }'],
            ['fn f() { let a = B { c: d za| }; }', 'fn f() { let a = B { c: d + }; }'],
            ['const A: u8 = B za|;', 'const A: u8 = B +;'],
            // no operand
            ['fn f() { let a = zi| }', undefined],
            ['fn f() { a.zi| }', undefined], // `zip`
            ['fn f() { g(&i|) }', undefined],
            ['fn f() { a && &i| }', undefined],
            ['fn f() { a &&i| }', undefined],
            ['fn f() { return &i| }', undefined],
            // not an expression
            ['fn f() { "a za|" }', undefined],
            ['fn f() { // a za|\n}', undefined],
            ['fn f() { let pizza|; }', undefined],
            ['fn f(pizza|: u8) {}', undefined],
            ['struct A { pizza|: u8 }', undefined],
            ['use a::pizza|;', undefined],
            ['fn pizza|', undefined],
        ])
    })

    test('conditions are compared with zero or negative one', () => {
        check([
            ['fn f() { if a iz| {} }', 'fn f() { if a == 0 {} }'],
            ['fn f() { if a inz| {} }', 'fn f() { if a != 0 {} }'],
            ['fn f() { if a ino| {} }', 'fn f() { if a == -1 {} }'],
            ['fn f() { if a inno| {} }', 'fn f() { if a != -1 {} }'],
            ['fn f() { if a.len()iz| {} }', 'fn f() { if a.len() == 0 {} }'],
            ['fn f() { if countinz| {} }', 'fn f() { if count != 0 {} }'],
            ['fn f() { if a && b iz| }', 'fn f() { if a && b == 0 }'], // no block yet
            ['fn f() { if a {} else if b iz| {} }', 'fn f() { if a {} else if b == 0 {} }'],
            ['fn f() { while a % 2 iz| {} }', 'fn f() { while a % 2 == 0 {} }'],
            ['fn f() { match a { b if b iz| => {} } }', 'fn f() { match a { b if b == 0 => {} } }'],
            ['fn f() { if siz| {} }', undefined], // `size`
            ['fn f() { if a as usiz| {} }', undefined],
            ['fn f() { if iz| {} }', undefined],
            ['fn f() { if a.iz| {} }', undefined],
            ['fn f() { if "a iz|" {} }', undefined],
            ['fn f() { if a { b iz| } }', undefined],
            ['fn f() { match a { b if c => d iz|, } }', undefined],
            ['fn f() { let a = b iz|; }', undefined],
        ])
    })

    test('items are declared at the top level', () => {
        check([
            ['i|', 'impl '],
            ['pi|', undefined],
            ['pt|', 'pub type '],
            ['plc|', 'pub const '],
            ['ls|', 'static '],
            ['lsm|', 'static mut '],
            ['plsm|', 'pub static mut '],
            ['m|', 'macro_rules! '],
            ['l|', undefined],
            ['lm|', undefined],
            ['fn f() {\n    l|\n}', 'fn f() {\n    let \n}'],
            ['fn f() {\n    g();\n    lm|', 'fn f() {\n    g();\n    let mut '], // not closed yet
            ['s|', 'struct '],
            ['x|', 'extern "${1:C}" '],
            ['fn f() {\n    g();\n    x|', undefined], // not closed yet
            ['derive|', '#[derive(${1:Debug, PartialEq})]\n'],
        ])
    })
})
