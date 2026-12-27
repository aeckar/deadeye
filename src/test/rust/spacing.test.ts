import IntervalTreeService from '@/services/interval_tree_service'
import { typeKeys } from '@/test/type_keys'
import * as assert from 'assert'

function assertTyped(pool: readonly (readonly [string, string])[]) {
    for (const [keys, expected] of pool) {
        const actual = typeKeys('fn f() {\n    |\n}', keys)
        assert.strictEqual(actual, `fn f() {\n    ${expected}|\n}`, keys)
    }
}

suite('Rust Spacing', () => {
    suiteSetup(async () => {
        await IntervalTreeService.start()
    })

    test('symbols have a space on both sides', () => {
        assertTyped([
            ['x=2', 'x = 2'],
            ['x==', 'x == '],
            ['x==2', 'x == 2'],
            ['x!=2', 'x != 2'],
            ['x+=2', 'x += 2'],
            ['x<<=2', 'x <<= 2'],
            ['x<=2', 'x <= 2'],
            ['x>=2', 'x >= 2'],
            ['a&&b||c', 'a && b || c'],
            ['a+b-c*d/e%f', 'a + b - c * d / e % f'],
            ['a&b|c^d', 'a & b | c ^ d'],
            ['let x=-1', 'let x = -1'],
            ['let x:u32=a', 'let x: u32 = a'],
            ['f(a,b,c)', 'f(a, b, c)'],
            ['let s="a=b"', 'let s = "a=b"'],
            ['x=(a+b)*c', 'x = (a + b) * c'],
        ])
    })

    test('spaces typed out of habit are not duplicated', () => {
        assertTyped([
            ['x = 2', 'x = 2'],
            ['x == 2', 'x == 2'],
            ['x= 2', 'x = 2'],
            ['x =2', 'x = 2'],
            ['a && b', 'a && b'],
            ['f(a, b)', 'f(a, b)'],
            ['let x: u32 = 1', 'let x: u32 = 1'],
        ])
    })

    test('blocks have a space inside and before them', () => {
        assertTyped([
            ['Point{x}', 'Point { x }'],
            ['if a{b}', 'if a { b }'],
            ['fn g()->u8{a}', 'fn g() -> u8 { a }'],
            ['match a{b=>c}', 'match a { b => c }'],
            ['use a::{b,c}', 'use a::{b, c}'],
            ['fn g(){}', 'fn g() {}'],
        ])
    })

    test('unary operators and generics have no spaces', () => {
        assertTyped([
            ['f(-x,*y,&z,!w)', 'f(-x, *y, &z, !w)'],
            ['let x: Vec<u8>=a', 'let x: Vec<u8> = a'],
            ['let x: Vec<Vec<u8>>=a', 'let x: Vec<Vec<u8>> = a'],
            ['let x: &mut u8=a', 'let x: &mut u8 = a'],
            ['return -x', 'return -x'],
            ['f(|x| x)', 'f(|x| x)'],
            ['f(||x)', 'f(||x)'],
            ['a::<u8>::b', 'a::<u8>::b'],
            ['0..=5', '0..=5'],
            ['a..b', 'a..b'],
            ['1e-5', '1e-5'],
            ['use a::*;', 'use a::*;\n    '],
            ['x as *const u8', 'x as *const u8'],
            ['a // b', 'a // b'],
            ["fn g<T:'static+A>()", "fn g<T: 'static + A>()"],
            ['a<b', 'a<b'],
        ])
    })

    test('text that is not formatted is left as is', () => {
        assertTyped([
            ['// a=b', '// a=b'],
            ['"{a}=b"', '"{a}=b"'],
            ['#[a(b="c")]', '#[a(b="c")]'],
            ['html! { a=b }', 'html! { a=b }'],
        ])
    })
})
