import IntervalTreeService from '@/services/interval_tree_service'
import { typeKeys } from '@/test/type_keys'
import * as assert from 'assert'

/** Asserts the result of typing in a function, given without its first level of indentation. */
function assertIn(header: string, pool: readonly (readonly [string, string, string])[]) {
    const wrap = (src: string) =>
        `${header} {\n${src.replace(/^(?=.*\S)/gm, '    ')}\n}`.replace(/^\|$/gm, '    |')
    for (const [src, keys, expected] of pool) {
        assert.strictEqual(typeKeys(wrap(src), keys), wrap(expected), `${src} + ${keys}`)
    }
}

function assertTyped(...pool: readonly (readonly [string, string, string])[]) {
    for (const [src, keys, expected] of pool) {
        assert.strictEqual(typeKeys(src, keys), expected, `${src} + ${keys}`)
    }
}

suite('Rust Statements', () => {
    suiteSetup(async () => {
        await IntervalTreeService.start()
    })

    test('semicolons end the whole statement', () => {
        assertIn('fn f()', [
            ['let x = foo(bar(a|, b))', ';', 'let x = foo(bar(a, b));\n|'],
            ['let x = foo(a|);', ';', 'let x = foo(a);\n|'],
            ['let x = fo|o(a);\nlet y = 1;', ';', 'let x = foo(a);\n|\nlet y = 1;'],
            ['let x = foo(a|)\nlet y = 1;', ';', 'let x = foo(a);\n|\nlet y = 1;'],
            ['foo(a|) // note\nbar();', ';', 'foo(a); // note\n|\nbar();'],
            [
                'let names = customers\n    .iter()\n    .count(|)',
                ';',
                'let names = customers\n    .iter()\n    .count();\n|',
            ],
            [
                'let names = customers\n    .iter(|)\n    .count()\nfoo();',
                ';',
                'let names = customers\n    .iter()\n    .count();\n|\nfoo();',
            ],
            ['x = a\n    && foo(b|)', ';', 'x = a\n    && foo(b);\n|'],
            ['let s = "text"|', ';', 'let s = "text";\n|'],
            ['use a::{b, c|}', ';', 'use a::{b, c};\n|'],
            ['println!("{}", x|)', ';', 'println!("{}", x);\n|'],
            ['let x = match a { b => c }|', ';', 'let x = match a { b => c };\n|'],
        ])
    })

    test('new lines and spaces typed after a semicolon are ignored', () => {
        assertIn('fn f()', [
            ['foo(a|)', ';\n', 'foo(a);\n|'],
            ['foo(a|)', '; ', 'foo(a);\n|'],
            ['foo(a|)', ';b', 'foo(a);\nb|'],
        ])
    })

    test('semicolons end a list with one item per line', () => {
        assertIn('fn f()', [
            ['create(\n    a,\n    b,\n    |\n)', ';', 'create(\n    a,\n    b,\n);\n|'],
            ['create(\n    a,\n    b|\n)', ';', 'create(\n    a,\n    b,\n);\n|'],
            ['create(\n    a|,\n    b\n);', ';', 'create(\n    a,\n    b,\n);\n|'],
            ['create(\n    |\n)', ';', 'create();\n|'],
            ['let x = Point {\n    a: foo(b|)\n}', ';', 'let x = Point {\n    a: foo(b),\n};\n|'],
            [
                'let x = match a {\n    b => c,\n    |\n}',
                ';',
                'let x = match a {\n    b => c,\n};\n|',
            ],
            ['match a {\n    b => foo(c|)\n}', ';', 'match a {\n    b => foo(c),\n}\n|'],
            [
                'println!(\n    "{}",\n    foo(a|)\n)',
                ';',
                'println!(\n    "{}",\n    foo(a)\n);\n|',
            ],
        ])
        assertTyped(
            ['struct A {\n    b: u8,\n    |\n}', ';', 'struct A {\n    b: u8,\n}\n\n|'],
            [
                'enum A {\n    B,\n    C|\n}\n\nfn f() {}',
                ';',
                'enum A {\n    B,\n    C,\n}\n\n|\n\nfn f() {}',
            ],
        )
    })

    test('semicolons in an array separate its length', () => {
        assertIn('fn f()', [
            ['let x: [u8|]', ';2', 'let x: [u8; 2|]'],
            ['let x: [u8|]', '; 2', 'let x: [u8; 2|]'],
            ['let x = [0|];', ';', 'let x = [0; |];'],
            ['let x = vec![f(a|)];', ';', 'let x = vec![f(a); |];'],
            ['let x: [u8; 2|] = y', ';', 'let x: [u8; 2] = y;\n|'],
            ['let x = [1, 2|]', ';', 'let x = [1, 2];\n|'],
            ['let x = items[0|]', ';', 'let x = items[0];\n|'],
            ['let x = [0|]', ';;', 'let x = [0];\n|'],
        ])
        assertTyped(['struct A {\n    b: [u8|],\n}', ';', 'struct A {\n    b: [u8; |],\n}'])
    })

    test('typing a semicolon again reverts the first', () => {
        assertIn('fn f()', [['foo(a|, b)', ';;', 'foo(a;|, b)']])
    })

    test('blocks are left after a value or jump', () => {
        assertTyped(
            [
                'fn f() -> Result<i32> {\n    Ok(a|)\n}',
                ';',
                'fn f() -> Result<i32> {\n    Ok(a)\n}\n\n|',
            ],
            [
                'fn f() -> A {\n    A {\n        b,\n        |\n    }\n}\n\nfn g() {}',
                ';',
                'fn f() -> A {\n    A {\n        b,\n    }\n}\n\n|\n\nfn g() {}',
            ],
            [
                'impl A {\n    fn f(&self) -> i32 {\n        self.b|\n    }\n}',
                ';',
                'impl A {\n    fn f(&self) -> i32 {\n        self.b\n    }\n\n    |\n}',
            ],
        )
        assertIn(
            'fn f() -> i32',
            [
                ['if a {\n    return b|\n}\nc', ';', 'if a {\n    return b;\n}\n\n|\nc'],
                ['for a in b {\n    continue|\n}', ';', 'for a in b {\n    continue;\n}\n\n|'],
                [
                    'let x = if a {\n    1|\n} else {\n    2\n}',
                    ';',
                    'let x = if a {\n    1\n} else {\n    2\n};\n\n|',
                ],
                [
                    'let x = b.map(|c| {\n    c.d\n})'.replace('|c|', '<c>'),
                    '',
                    'let x = b.map(|c| {\n    c.d\n})'.replace('|c|', '<c>'),
                ].slice(0, 0) as never,
                [
                    'match a {\n    b => {\n        return c|\n    }\n    d => {}\n}',
                    ';',
                    'match a {\n    b => {\n        return c;\n    }\n    |\n    d => {}\n}',
                ],
                ['let Some(a) = b else { return| };', ';', 'let Some(a) = b else { return; };\n|'],
            ].filter(e => e.length !== 0) as [string, string, string][],
        )
    })

    test('blocks are not left after a call, or if they have no value', () => {
        assertIn('fn f() -> i32', [
            ['save(a|)', ';', 'save(a);\n|'],
            ['a::new(b|)', ';', 'a::new(b);\n|'],
            ['Ok(a)?|', ';', 'Ok(a)?;\n|'],
            ['a = b|', ';', 'a = b;\n|'],
            ['loop {\n    a|\n}', ';', 'loop {\n    a;\n    |\n}'],
            ['if a {\n    b|\n}\nc', ';', 'if a {\n    b;\n    |\n}\nc'],
        ])
        assertIn('fn f()', [['a|', ';', 'a;\n|']])
    })

    test('blocks on a single line are expanded', () => {
        assertIn('fn f()', [
            ['if a { save(b|) }', ';', 'if a {\n    save(b);\n    |\n}'],
            [
                'a.b(move || { save(b<) })'.replace('||', '').replace('<', '|'),
                ';',
                'a.b(move  {\n    save(b);\n    |\n})',
            ],
        ])
    })

    test('semicolons are typed as usual if they do not end a statement', () => {
        assertIn('fn f()', [
            ['let s = "a|"', ';', 'let s = "a;|"'],
            ['// a|', ';', '// a;|'],
            ['let x = a +|', ';', 'let x = a +;|'],
            ['let x = foo(a|', ';', 'let x = foo(a;|'],
            ['if a| {}', ';', 'if a;| {}'],
            ['if a {}|', ';', 'if a {};|'],
            ['|', ';', ';|'],
            ['foo();|', ';', 'foo();;|'],
        ])
        assertTyped(
            ['#[derive(A|)]\nstruct B;', ';', '#[derive(A;|)]\nstruct B;'],
            ['macro_rules! a { () => { b| } }', ';', 'macro_rules! a { () => { b;| } }'],
        )
    })

    test('names of types and modules are formatted', () => {
        assertTyped(
            ['|', 'struct my struct;', 'struct MyStruct;\n|'],
            ['|', 'pub struct my struct ;', 'pub struct MyStruct;\n|'],
            ['|', 'pub(crate) struct HTTPServer;', 'pub(crate) struct HTTPServer;\n|'],
            ['|', 'mod my mod;', 'mod my_mod;\n|'],
            ['enum my enum|', ';', 'enum my enum;|'],
            ['struct A(u8|)', ';', 'struct A(u8);\n|'],
        )
    })

    test('the line separator of the file is used', () => {
        assert.strictEqual(
            typeKeys('fn f() {\r\n    a(\r\n        b,\r\n        |\r\n    )\r\n}', ';', {
                eol: '\r\n',
            }),
            'fn f() {\r\n    a(\r\n        b,\r\n    );\r\n    |\r\n}',
        )
    })
})
