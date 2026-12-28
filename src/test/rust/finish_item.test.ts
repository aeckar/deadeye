import IntervalTreeService from '@/services/interval_tree_service'
import { assertTyped, assertTypedIn } from '@/test/rust/typing'

suite('Rust `,` Key', () => {
    suiteSetup(async () => {
        await IntervalTreeService.start()
    })

    test('commas are added after the whole item', () => {
        assertTypedIn('fn f()', ',', [
            ['[a, b| + 1, c]', '[a, b + 1,|, c]'],
            ['foo(|a, b)', 'foo(a,|, b)'],
            ['foo(a.b(|c).d)', 'foo(a.b(c,|).d)'],
            ['foo(a |)', 'foo(a,|)'],
            ['foo(a > b, c| - 1)', 'foo(a > b, c - 1,|)'],
            [
                'foo(\n    a|\n        .b()\n        .c()\n)',
                'foo(\n    a\n        .b()\n        .c(),|\n)',
            ],
            ['foo(\n    a|.b\n    c\n)', 'foo(\n    a.b,|\n    c\n)'], // missing comma
            ['foo(a| // b\n)', 'foo(a,| // b\n)'],
            ['let a = A { b: fo|o(c) };', 'let a = A { b: foo(c),| };'],
            ['for (a, |b) in c {}', 'for (a, b,|) in c {}'],
        ])
        assertTyped(',', [
            ['use a::{b|::c}', 'use a::{b::c,|}'],
            ['#[derive(De|bug)]', '#[derive(Debug,|)]'],
            ['struct A {\n    a: |u8\n    b: u8,\n}', 'struct A {\n    a: u8,|\n    b: u8,\n}'],
        ])
    })

    test('separate words before the cursor are combined', () => {
        assertTypedIn('fn f()', ',', [
            ['foo(my arg|)', 'foo(my_arg,|)'],
            ['let a: Map<my key|>', 'let a: Map<MyKey,|>'],
        ])
        assertTyped(',', [
            ['enum A {\n    my variant|\n}', 'enum A {\n    MyVariant,|\n}'],
            ['fn f(a: my type|)', 'fn f(a: MyType,|)'],
            ['use a::{b c|}', 'use a::{b_c,|}'],
        ])
    })

    test('type arguments are told apart from comparisons', () => {
        assertTypedIn('fn f()', ',', [
            ['let a: Map<K|::A, V>;', 'let a: Map<K::A,|, V>;'],
            ['let a: Map<K, Vec|<V>>;', 'let a: Map<K, Vec<V>,|>;'],
            ['let a = None::<b|::c<u8, u8>>;\nd();', 'let a = None::<b::c<u8, u8>,|>;\nd();'],
            ['foo(a < b| + 1, c)', 'foo(a < b + 1,|, c)'],
            ['foo(<T as A>::b(c), |d)', 'foo(<T as A>::b(c), d,|)'],
        ])
    })

    test('brackets around something else are skipped', () => {
        assertTypedIn('fn f()', ',', [
            ['foo((a + b|) * c)', 'foo((a + b) * c,|)'],
            ['foo(c * (a + b|))', 'foo(c * (a + b),|)'],
            ['foo((a.b|).c)', 'foo((a.b).c,|)'],
            ['foo(!(a && b|))', 'foo(!(a && b),|)'],
            ['[a[b|]]', '[a[b],|]'],
            [
                'match a {\n    B => {\n        c();\n    |}\n}',
                'match a {\n    B => {\n        c();\n    },|\n}',
            ],
        ])
    })

    test('commas are typed as usual at the end of an item, or without a list', () => {
        assertTypedIn('fn f()', ',', [
            ['[a|, b]', '[a,|, b]'],
            ['foo(a|)', 'foo(a,|)'],
            ['foo(|)', 'foo(,|)'],
            ['foo(a,|)', 'foo(a,,|)'],
            ['foo((a + b|))', 'foo((a + b,|))'], // tuple
            ['foo((&a|))', 'foo((&a,|))'],
            ['[0|; 8]', '[0,|; 8]'],
            ['foo(a, "b|")', 'foo(a, "b,|")'],
            ['let a = b|', 'let a = b,|'],
            [
                'match a {\n    B => {\n        c|;\n    }\n}',
                'match a {\n    B => {\n        c,|;\n    }\n}',
            ],
        ])
    })
})
