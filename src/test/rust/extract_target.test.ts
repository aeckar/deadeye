import { extractRustTargetReversed, extractTarget } from '@/lang/rust/utils/extract_target'
import rustLanguage from '@/lang/rust/syntax'
import * as assert from 'assert'

/** Extracts the target after `before`. */
function forward(src: string, before = ''): string {
    const tokens = rustLanguage.tokenize(src)
    return extractTarget(
        src,
        tokens,
        tokens.findIndex(t => t.begin >= before.length),
    )
}

/** Extracts the target before `after`. */
function reversed(src: string, after = ''): string {
    const tokens = rustLanguage.tokenize(src)
    const end = src.length - after.length
    return extractRustTargetReversed(src, tokens, tokens.filter(t => t.end <= end).length - 1)
}

suite('Rust Target Extraction', () => {
    test('whole target is extracted in both directions', () => {
        for (const target of [
            'foo',
            'foo::bar',
            'foo.bar(a, b).0',
            '[u8; 4]',
            '(A, B)',
            'Vec<T>',
            'Vec<Vec<u8>>',
            'A<B<C<u8>>>',
            'Vec<<T as X>::Y>',
            'a.collect::<Vec<Vec<u8>>>()',
            "Foo<'a, T>",
            'fn(u8) -> u8',
            'Box<dyn Fn(u8) -> u8>',
            'impl Fn(u8) -> u8',
            'dyn Error',
            "&'a str",
            '&mut Vec<Vec<u8>>',
            '&&T',
            '*const u8',
            '*mut *const T',
            'fn(&A) -> &B',
            '&mut *a.b',
            '!a',
            '-1',
            'f(a < b, c >> 1)',
            'f(|x| x > 1)',
            '$a',
            '&$a.b',
            '#a',
        ]) {
            assert.strictEqual(forward(`= ${target};`, '= '), target)
            assert.strictEqual(reversed(`= ${target};`, ';'), target)
        }
    })

    test('target may touch either end of the file', () => {
        assert.strictEqual(forward('foo<T>'), 'foo<T>')
        assert.strictEqual(reversed('foo<T>'), 'foo<T>')
    })

    test('there is no target at a separator, an operator, or outside of the file', () => {
        assert.strictEqual(forward(', a'), '')
        assert.strictEqual(reversed('a &'), '')
        assert.strictEqual(forward(''), '')
        assert.strictEqual(reversed(''), '')
    })

    test('target does not include the statement around it', () => {
        for (const before of [
            'let a: ',
            'let ',
            'return ',
            'for a in ',
            'if ',
            'match ',
            'a => ',
        ]) {
            assert.strictEqual(reversed(`${before}Vec<A<T>>`), 'Vec<A<T>>', before)
        }
        assert.strictEqual(reversed('f(a: T, b: impl A<Item = u8>'), 'impl A<Item = u8>')
    })

    test('return type does not include its declaration', () => {
        assert.strictEqual(reversed('fn f() -> u8'), 'u8')
        assert.strictEqual(reversed('fn f(a: u8) -> fn(u8) -> u8'), 'fn(u8) -> u8')
    })

    test('target does not include attributes', () => {
        assert.strictEqual(reversed('#[a] u8'), 'u8')
        assert.strictEqual(reversed('#[a] #[b(c)] d[0]'), 'd[0]')
        assert.strictEqual(reversed('#![a]\nb'), 'b')
        assert.strictEqual(reversed('#[a]'), '')
    })

    test('target does not include visibility', () => {
        for (const type of ['u8', '(A, B)', 'fn(u8) -> u8', 'A<(B, C)>', '&[u8]']) {
            assert.strictEqual(reversed(`struct D(pub ${type}`), type)
            assert.strictEqual(reversed(`struct D(E, pub(crate) ${type}`), type)
        }
    })

    test('type in a trait implementation does not include the trait', () => {
        assert.strictEqual(reversed('impl A for B<u8>'), 'B<u8>')
        assert.strictEqual(reversed("dyn for<'a> Fn(&'a u8)"), "dyn for<'a> Fn(&'a u8)")
    })

    test('target ends before a bracket without a match', () => {
        assert.strictEqual(forward('a(b'), 'a')
        assert.strictEqual(reversed('a b)'), '')
        assert.strictEqual(forward('a)'), 'a')
        assert.strictEqual(reversed('(a'), 'a')
        assert.strictEqual(forward('Vec<Vec<u8>>', 'Vec<'), 'Vec<u8>')
        assert.strictEqual(reversed('<<T as X>::Y', ' as X>::Y'), 'T')
    })

    test('metavariable may be an operand or the name of a function', () => {
        assert.strictEqual(reversed('$a & b'), 'b')
        assert.strictEqual(reversed('fn $f() -> u8'), 'u8')
    })

    test('operator between operands is not a leading sigil', () => {
        for (const op of ['&', '&&', '*', '-', '+']) {
            for (const operand of ['a', '1', 'a()', 'a[0]', 'a?', 'self']) {
                const src = `${operand} ${op} b`
                assert.strictEqual(forward(src), operand, src)
                assert.strictEqual(reversed(src), 'b', src)
            }
        }
        assert.strictEqual(reversed('a * -b'), '-b')
        assert.strictEqual(reversed('a && !b'), '!b')
        assert.strictEqual(reversed('return &a'), '&a')
        assert.strictEqual(reversed('let a: &mut B'), '&mut B')
    })

    test('comparisons and shifts are not brackets', () => {
        for (const op of ['<', '>', '<<', '>>', '>=']) {
            assert.strictEqual(forward(`a ${op} b; c > d`), 'a')
            assert.strictEqual(reversed(`c < d; a ${op} b`), 'b')
        }
    })
})
