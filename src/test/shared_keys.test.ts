//! Rules shared between languages, applied to one other than Rust.
import tsLanguage from '@/lang/ts/syntax'
import { Grammar } from '@/schema/grammar'
import { KeyRule } from '@/schema/key_edits'
import { typeKeys } from '@/test/type_keys'
import { callAfterList } from '@/utils/call_keys'
import { continueList } from '@/utils/list_keys'
import { spaceSymbols } from '@/utils/symbol_keys'
import * as assert from 'assert'

const grammar = Grammar.newInstance({
    operandKinds: [
        'ID',
        'NUMBER',
        'STRING_SINGLE',
        'STRING_DOUBLE',
        'THIS',
        'CLOSE_PAREN',
        'CLOSE_BRAC',
    ],
    itemEndKinds: ['CLOSE_CURLY'],
    angleDepths: { OPEN_ANGLE: 1, CLOSE_ANGLE: -1, SHR: -2 },
})

/** Asserts the result of typing the given keys in TypeScript. */
function assertTyped(rule: KeyRule, pool: readonly (readonly [string, string, string])[]) {
    for (const [src, keys, expected] of pool) {
        const actual = typeKeys(src, keys, {
            rules: [rule],
            tokenize: e => tsLanguage.tokenize(e).filter(({ kind }) => kind !== 'NL'),
        })
        assert.strictEqual(actual, expected, src + keys)
    }
}

suite('Shared Keys', () => {
    test('calls typed where an item is expected follow the brackets', () => {
        assertTyped(callAfterList({ grammar }), [
            ['a.map(|)', '.b', 'a.map().b|'],
            ['new Map<string, A>(|)', '.', 'new Map<string, A>().|'],
            ['foo(a, |);', '.', 'foo(a).|;'],
            ['foo(\n    a,\n    |\n)', '.', 'foo(\n    a,\n).|'],
            ['x = (|)', '.', 'x = (.|)'],
            ['a.map(|)', '..', 'a.map()..|'], // there is no range operator to restore
        ])
    })

    test('calls are moved after an operator', () => {
        assertTyped(callAfterList({ grammar, postfixKinds: ['BANG'] }), [
            ['a.get(|)!', '.', 'a.get()!.|'],
        ])
    })

    test('lists are continued and left', () => {
        const isList = () => true
        assertTyped(continueList({ grammar, isList, hasTrailingComma: true }), [
            ['foo(\n    a|\n)', ',b', 'foo(\n    a,\n    b|\n)'],
            ['foo(\n    a|\n)', '  b', 'foo(\n    a,\n    b|\n)'],
            ['x = {\n    a: 1|\n}', ',', 'x = {\n    a: 1,\n    |\n}'],
            ['x = [\n    1|\n]', ']', 'x = [\n    1,\n]|'],
            ['x = [\n    1,\n    |\n]', ' ', 'x = [\n    1,\n]|'],
            ['x = [\n    1,\n    |\n]', ']', 'x = [\n    1,\n]|'],
            ['foo(a|)', ',', 'foo(a,|)'],
            ['foo(\n    a, b|\n)', ',', 'foo(\n    a, b,|\n)'],
            ['x = [\n    "a|"\n]', ',', 'x = [\n    "a,|"\n]'],
        ])
    })

    test('trailing commas and blocks depend on the language', () => {
        const isList = () => false
        assertTyped(continueList({ grammar, isList, hasTrailingComma: false }), [
            ['x = [\n    1|\n]', ']', 'x = [\n    1\n]|'],
            ['if (a) {\n    b|\n}', ',', 'if (a) {\n    b,|\n}'],
        ])
    })

    test('spaces are added around symbols', () => {
        const rule = spaceSymbols({
            grammar,
            complete: ['===', '!==', '<=', '>=', '=>', '+=', '&&', '||'],
            unspaced: ['++', '--'],
            binaryKinds: ['PLUS', 'MINUS', 'ASTERISK', 'SLASH'],
        })
        assertTyped(rule, [
            ['|', 'x=1', 'x = 1|'],
            ['|', 'a===b', 'a === b|'],
            ['|', 'a!==b', 'a !== b|'],
            ['|', 'a&&b', 'a && b|'],
            ['|', 'a+b', 'a + b|'],
            ['|', 'a+=b', 'a += b|'],
            ['|', 'a++;', 'a++;|'],
            ['|', 'x=-1', 'x = -1|'],
            ['|', 'a=>b', 'a => b|'],
            ['|', 'f(a,b)', 'f(a, b)|'],
            ['|', '"a=b"', '"a=b"|'],
        ])
    })
})
