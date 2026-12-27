import IntervalTreeService from '@/services/interval_tree_service'
import { typeKeys } from '@/test/type_keys'
import * as assert from 'assert'

function assertTyped(...pool: readonly (readonly [string, string, string])[]) {
    for (const [src, key, expected] of pool) {
        assert.strictEqual(typeKeys(src, key, { rules: [] }), expected, `${src} + ${key}`)
    }
}

suite('Bracket Keys', () => {
    suiteSetup(async () => {
        await IntervalTreeService.start()
    })

    test('closing brackets are only inserted if one is missing', () => {
        assertTyped(
            ['foo(bar(x|))', ')', 'foo(bar(x)|)'],
            ['foo(bar(x|)', ')', 'foo(bar(x)|)'],
            ['foo(bar(x|', ')', 'foo(bar(x)|'],
            ['foo(x|  )', ')', 'foo(x  )|'],
            ['foo[x|]', ')', 'foo[x)|]'],
            ['f(|| { g(x^) }'.replace('||', '').replace('^', '|'), ')', 'f( { g(x)| }'],
            ['fn f() {\n    a\n    |\n}', '}', 'fn f() {\n    a\n}|'],
            ['fn f() {\n    a|\n}', '}', 'fn f() {\n    a\n}|'],
            ['fn f() { if a { b| }', '}', 'fn f() { if a { b}| }'],
            ['"a (b|)"', ')', '"a (b)|"'],
            ['foo( // (a|\n)', ')', 'foo( // (a)|\n)'],
        )
    })

    test('closing quotes are only inserted if one is missing', () => {
        assertTyped(
            ['f("a|")', '"', 'f("a"|)'],
            ['f("a\\|")', '"', 'f("a\\"|")'],
            ['f("a\\\\|")', '"', 'f("a\\\\"|)'],
        )
    })

    test('spaces between empty brackets put them on separate lines', () => {
        assertTyped(
            ['  foo(|)', ' ', '  foo(\n      |\n  )'],
            ['[|]', ' ', '[\n    |\n]'],
            ['if x {|}', ' ', 'if x { | }'],
            ['if x {|}', '  ', 'if x {\n    |\n}'],
            ['foo(|a)', ' ', 'foo( |a)'],
            ['foo(|', ' ', 'foo( |'],
            ['"(|)"', ' ', '"( |)"'],
        )
    })
})
