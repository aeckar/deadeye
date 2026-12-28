/**
 * Rust scope registry: which scopes are found, and where they begin and end.
 *
 * Covered edge cases (only those explicitly handled in the source):
 *
 * - A completed scope appears in the interval tree with the correct `[begin, end)` span
 * - Multiple overlapping scopes at the same offset are all returned by `search`
 * - `fnParams` scope is only opened when inside a primed `fn` scope
 * - Flattened scopes (`extern`, `async`, `const`) close together with the next `fn`
 * - An unclosed scope (no matching close token) extends to the last token
 * - No two scopes match the same token, so their declaration order does not matter
 * - `macroArm` scope only opens directly inside an open `macroRules` scope
 */

import rustScopes, { RustScopeKind } from '@/lang/rust/scopes'
import rustLanguage from '@/lang/rust/syntax'
import { ScopeStream, UnknownScopeKind } from '@/schema/scopes'
import Scope from '@/scope'
import IntervalTreeService, { IntervalTree, itemsAt } from '@/services/interval_tree_service'
import * as assert from 'assert'

suite('Rust Scope Stream', () => {
    suiteSetup(async () => {
        await IntervalTreeService.start()
    })

    async function parse(src: string): Promise<IntervalTree<Scope<RustScopeKind>>> {
        return rustScopes.extractScopes(rustLanguage.tokenize(src))
    }

    // ========================================================================
    // Basic scope creation
    // ========================================================================

    test('fn scope spans from open to close curly', async () => {
        // fn foo() { let x = 1; }
        // offsets:  0123456789...
        const src = 'fn foo() { let x = 1; }'
        const tree = await parse(src)
        const openCurly = src.indexOf('{')
        const closeCurly = src.indexOf('}')

        // Search inside the body
        const inside = itemsAt(tree, openCurly + 1)
        const fn_scope = inside.find(s => s.kind === 'fn')
        assert.ok(fn_scope, 'fn scope should exist')
        // begin is right after `{`, end is right before `}`
        assert.ok(fn_scope.begin <= openCurly + 1)
        assert.ok(fn_scope.end >= closeCurly)
    })

    test('struct scope spans from open to close curly', async () => {
        const src = 'struct Foo { x: u32, }'
        const tree = await parse(src)
        const inside = itemsAt(tree, src.indexOf('{') + 1)
        assert.ok(
            inside.find(s => s.kind === 'struct'),
            'struct scope must be present',
        )
    })

    test('impl scope is created', async () => {
        const src = 'impl Foo { fn bar() {} }'
        const tree = await parse(src)
        const inside = itemsAt(tree, src.indexOf('{') + 1)
        assert.ok(
            inside.find(s => s.kind === 'impl'),
            'impl scope must be present',
        )
    })

    test('mod scope is created', async () => {
        const src = 'mod tests { fn helper() {} }'
        const tree = await parse(src)
        const inside = itemsAt(tree, src.indexOf('{') + 1)
        assert.ok(
            inside.find(s => s.kind === 'mod'),
            'mod scope must be present',
        )
    })

    test('enum scope is created', async () => {
        const src = 'enum Color { Red, Green, Blue }'
        const tree = await parse(src)
        const inside = itemsAt(tree, src.indexOf('{') + 1)
        assert.ok(
            inside.find(s => s.kind === 'enum'),
            'enum scope must be present',
        )
    })

    test('trait scope is created', async () => {
        const src = 'trait Drawable { fn draw(&self); }'
        const tree = await parse(src)
        const inside = itemsAt(tree, src.indexOf('{') + 1)
        assert.ok(
            inside.find(s => s.kind === 'trait'),
            'trait scope must be present',
        )
    })

    // ========================================================================
    // Overlapping scopes (fn nested inside impl)
    // ========================================================================

    test('fn inside impl: both scopes overlap at the fn body', async () => {
        const src = 'impl Foo { fn bar() { let x = 1; } }'
        const tree = await parse(src)

        // Position inside `fn bar`'s body — after the second `{`
        const innerOpen = src.lastIndexOf('{')
        const inside = itemsAt(tree, innerOpen + 1)

        const hasImpl = inside.find(s => s.kind === 'impl')
        const hasFn = inside.find(s => s.kind === 'fn')
        assert.ok(hasImpl, 'impl scope should contain the fn body')
        assert.ok(hasFn, 'fn scope should be present inside impl')
    })

    test('position outside fn body is not inside fn scope', async () => {
        const src = 'impl Foo { fn bar() { } }'
        const tree = await parse(src)

        // Position right after impl's `{` but before `fn`
        const implOpen = src.indexOf('{')
        const inside = itemsAt(tree, implOpen + 1)
        assert.ok(!inside.find(s => s.kind === 'fn'), 'fn scope should not cover impl opener')
    })

    /** Returns the source text covered by every scope of the given kind, in order. */
    async function slices(src: string, kind: string): Promise<string[]> {
        const tree = await parse(src)
        return (tree.values as Scope<UnknownScopeKind>[])
            .filter(s => s.kind === kind)
            .sort((a, b) => a.begin - b.begin)
            .map(s => src.slice(s.begin, s.end))
    }

    test('close curly only closes the innermost curly scope', async () => {
        const src = 'impl A { fn f(&self) { match x { B => c(), } d(); } fn g() {} }'
        assert.deepStrictEqual(await slices(src, 'match'), [' B => c(), '])
        assert.deepStrictEqual(await slices(src, 'fn'), [' match x { B => c(), } d(); ', ''])
        assert.deepStrictEqual(await slices(src, 'impl'), [
            ' fn f(&self) { match x { B => c(), } d(); } fn g() {} ',
        ])
    })

    test('close curly closes its scope past an unfinished match arm', async () => {
        const src = 'fn f() { match x { B => c } d(); }'
        assert.deepStrictEqual(await slices(src, 'match'), [' B => c '])
        assert.deepStrictEqual(await slices(src, 'fn'), [' match x { B => c } d(); '])
    })

    test('close curly ends both a type annotation and its struct', async () => {
        const src = 'struct A { x: u32 } struct B { y: u8 }'
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' u32 ', ' u8 '])
        assert.deepStrictEqual(await slices(src, 'struct'), [' x: u32 ', ' y: u8 '])
    })

    test('close curly of an enum struct variant does not close the enum', async () => {
        const src = 'enum E { A { x: u32 }, B }'
        assert.deepStrictEqual(await slices(src, 'enumEntryStruct'), [' x: u32 '])
        assert.deepStrictEqual(await slices(src, 'enum'), [' A { x: u32 }, B '])
    })

    test('nested struct literals close one at a time', async () => {
        const src = 'fn f() { let a = A { b: B { c: 1 }, d: 2 }; e(); }'
        assert.deepStrictEqual(await slices(src, 'structLiteral'), [
            ' b: B { c: 1 }, d: 2 ',
            ' c: 1 ',
        ])
        assert.deepStrictEqual(await slices(src, 'assignment'), [' A { b: B { c: 1 }, d: 2 }'])
    })

    // ========================================================================
    // Generics and tokens split into angle brackets
    // ========================================================================

    test('>> closes two nested generics', async () => {
        const src = 'fn f(a: Vec<Vec<u8>>) { b(); } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'typeArgs'), ['Vec<u8>', 'u8'])
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' Vec<Vec<u8>>'])
        assert.deepStrictEqual(await slices(src, 'fnParams'), ['a: Vec<Vec<u8>>', ''])
        assert.deepStrictEqual(await slices(src, 'fn'), [' b(); ', ' '])
    })

    test('>>> closes three nested generics', async () => {
        const src = 'fn f(a: A<B<C<u8>>>) { }'
        assert.deepStrictEqual(await slices(src, 'typeArgs'), ['B<C<u8>>', 'C<u8>', 'u8'])
        assert.deepStrictEqual(await slices(src, 'fn'), [' '])
    })

    test('>>= closes two nested generics, then begins an assignment', async () => {
        const src = 'let x: A<B<u8>>= y;'
        assert.deepStrictEqual(await slices(src, 'typeArgs'), ['B<u8>', 'u8'])
        assert.deepStrictEqual(await slices(src, 'assignment'), [' y'])
    })

    test('>= closes generics, then begins an assignment', async () => {
        const src = 'let x: Vec<u8>= y;'
        assert.deepStrictEqual(await slices(src, 'typeArgs'), ['u8'])
        assert.deepStrictEqual(await slices(src, 'assignment'), [' y'])
    })

    test('<< opens two nested generics', async () => {
        const src = 'fn f(a: Vec<<T as X>::Y>) { }'
        assert.deepStrictEqual(await slices(src, 'typeArgs'), ['<T as X>::Y', 'T as X'])
        assert.deepStrictEqual(await slices(src, 'fnParams'), ['a: Vec<<T as X>::Y>'])
        assert.deepStrictEqual(await slices(src, 'fn'), [' '])
    })

    test('generics nested in a turbofish are closed', async () => {
        const src = 'fn f() { a.collect::<Vec<Vec<u8>>>(); } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'fnTypeArgs'), ['Vec<Vec<u8>>'])
        assert.deepStrictEqual(await slices(src, 'typeArgs'), ['Vec<u8>', 'u8'])
        assert.deepStrictEqual(await slices(src, 'fn'), [' a.collect::<Vec<Vec<u8>>>(); ', ' '])
    })

    test('type parameters are matched after `impl` or the name of an item', async () => {
        const src =
            'struct A<T>(Vec<T>); enum B<U> { } trait C<V>: D<V> { } type E<W> = F<W>; impl<X> G<X> { }'
        assert.deepStrictEqual(await slices(src, 'typeParams'), ['T', 'U', 'V', 'W', 'X'])
    })

    test('type arguments and paths in an item header are not type parameters', async () => {
        const src = 'impl From<a::B<C>> for D<E> { fn f() { } } struct G(Vec<H>); type I = J<K>;'
        assert.deepStrictEqual(await slices(src, 'typeParams'), [])
        assert.deepStrictEqual(await slices(src, 'impl'), [' fn f() { } '])
    })

    test('generics nested in type parameters are closed', async () => {
        const src = 'impl<T: A<B<u8>>, U> C { fn f<V: D<u8>>(a: V) { } }'
        assert.deepStrictEqual(await slices(src, 'typeParams'), ['T: A<B<u8>>, U'])
        assert.deepStrictEqual(await slices(src, 'fnTypeParams'), ['V: D<u8>'])
        assert.deepStrictEqual(await slices(src, 'typeArgs'), ['B<u8>', 'u8', 'u8'])
        assert.deepStrictEqual(await slices(src, 'fn'), [' '])
    })

    test('type parameters of a fn are not its type arguments or return type', async () => {
        const src = 'fn f<T: Fn(u8) -> u8>(a: T) -> A<u8> { } fn union<U>(b: U) { }'
        assert.deepStrictEqual(await slices(src, 'fnTypeParams'), ['T: Fn(u8) -> u8', 'U'])
        assert.deepStrictEqual(await slices(src, 'fnParams'), ['a: T', 'b: U'])
        assert.deepStrictEqual(await slices(src, 'returnType'), [' A<u8> '])
    })

    test('shift operators do not open or close generics', async () => {
        const src = 'fn f() { a >> b; 1 << 2; c >>= 3; d >= 4; } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'typeArgs'), [])
        assert.deepStrictEqual(await slices(src, 'fn'), [' a >> b; 1 << 2; c >>= 3; d >= 4; ', ' '])
    })

    test('comparisons do not open generics', async () => {
        const src = 'fn f() { if a < b { } let x: bool = a < b; } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'typeArgs'), [])
        assert.deepStrictEqual(await slices(src, 'fn'), [
            ' if a < b { } let x: bool = a < b; ',
            ' ',
        ])
    })

    // ========================================================================
    // Closures
    // ========================================================================

    test('closure body begins after its parameters close', async () => {
        const src = 'fn f() { let a = |x: u32| { x + 1 }; b(); } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'closureParams'), ['x: u32'])
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' u32'])
        assert.deepStrictEqual(await slices(src, 'closure'), [' x + 1 '])
        assert.deepStrictEqual(await slices(src, 'assignment'), [' |x: u32| { x + 1 }'])
        assert.deepStrictEqual(await slices(src, 'fn'), [' let a = |x: u32| { x + 1 }; b(); ', ' '])
    })

    test('closure passed as an argument does not end the enclosing fn', async () => {
        const src = 'fn f() { a.each(|x: u8| { b(x); }); c(); } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' u8'])
        assert.deepStrictEqual(await slices(src, 'closure'), [' b(x); '])
        assert.deepStrictEqual(await slices(src, 'fn'), [' a.each(|x: u8| { b(x); }); c(); ', ' '])
    })

    test('type annotation ends where its assignment begins', async () => {
        const src = 'fn f() { let a: u32 = 1; }'
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' u32 '])
        assert.deepStrictEqual(await slices(src, 'assignment'), [' 1'])
    })

    test('closure without curlies ends at the bracket or separator after it', async () => {
        const src =
            'fn f() { a.map(|h| if h.b() { c(1, 2) } else { h }, 3); let d = |x| x + 1; e(); }'
        assert.deepStrictEqual(await slices(src, 'closure'), [
            ' if h.b() { c(1, 2) } else { h }',
            ' x + 1',
        ])
        assert.deepStrictEqual(await slices(src, 'conditional'), [' c(1, 2) '])
        assert.deepStrictEqual(await slices(src, 'binding'), [' d = |x| x + 1'])
        assert.deepStrictEqual(await slices(src, 'fn'), [src.slice(8, -1)])
    })

    test('closure without parameters', async () => {
        const src = 'fn f() { a(|| b(), move || { c(); }); if d || e { g(); } h(); } fn i() { }'
        assert.deepStrictEqual(await slices(src, 'closureParams'), ['', ''])
        assert.deepStrictEqual(await slices(src, 'closure'), [' b()', ' c(); '])
        assert.deepStrictEqual(await slices(src, 'conditional'), [' g(); '])
        assert.deepStrictEqual(await slices(src, 'fn'), [src.slice(8, src.indexOf('} fn')), ' '])
    })

    test('closure with a return type', async () => {
        const src = 'fn f() { let a = |x: u8| -> u32 { x }; let b = |x| C { d: x }; }'
        assert.deepStrictEqual(await slices(src, 'returnType'), [' u32 '])
        assert.deepStrictEqual(await slices(src, 'closure'), [' x ', ' C { d: x }'])
        assert.deepStrictEqual(await slices(src, 'structLiteral'), [' d: x '])
    })

    test('closure is not the nearest scope until its parameters end', async () => {
        for (const src of [
            'fn f() { a(|b| c); }',
            'fn f() { a(|b| { c }); }',
            'fn f() { a(|| c); }',
        ]) {
            const inside = itemsAt(
                await parse(src),
                src.lastIndexOf('|'),
            ) as Scope<UnknownScopeKind>[]
            assert.strictEqual(inside.at(-1)?.kind, 'closureParams', src)
        }
    })

    // ========================================================================
    // Nested brackets
    // ========================================================================

    test('tuple in parameters does not end them', async () => {
        const src = 'fn f(a: (u8, u8), b: u8) { }'
        assert.deepStrictEqual(await slices(src, 'fnParams'), ['a: (u8, u8), b: u8'])
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' (u8, u8)', ' u8'])
    })

    test('semicolon in an array type does not end the enclosing scopes', async () => {
        const src = 'fn f() { let a: [u8; 4] = b; }'
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' [u8; 4] '])
        assert.deepStrictEqual(await slices(src, 'binding'), [' a: [u8; 4] = b'])
        assert.deepStrictEqual(await slices(src, 'assignment'), [' b'])
    })

    test('bare block does not end the enclosing fn', async () => {
        const src = 'fn f() { { a(); } b(); } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'fn'), [' { a(); } b(); ', ' '])
    })

    test('unfinished brackets do not affect the next fn', async () => {
        for (const body of [' a(b; ', ' let a = [1, 2; b(); ', ' if a(b { c(); } ', ' a); b]; ']) {
            const src = `fn f() {${body}} fn g(x: u8) { }`
            assert.deepStrictEqual(await slices(src, 'fn'), [body, ' '])
            assert.deepStrictEqual(await slices(src, 'typeAnno'), [' u8'])
        }
    })

    test('stray close paren does not end the block around it', async () => {
        const src = 'fn f() { a(|| { b); c(); }); d(); } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'fn'), [' a(|| { b); c(); }); d(); ', ' '])
    })

    test('*const pointer is not a constant', async () => {
        const src = 'fn f(a: *const u8) -> *const u8 { b } fn g(c: u8) { }'
        assert.deepStrictEqual(await slices(src, 'constBinding'), [])
        assert.deepStrictEqual(await slices(src, 'constBlock'), [])
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' *const u8', ' u8'])
        assert.deepStrictEqual(await slices(src, 'fn'), [' b ', ' '])
    })

    test('const generics are not constants', async () => {
        const src =
            'impl<T, const N: usize> A<T, N> { fn f<const M: u8>(a: [T; N]) { } } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'constBinding'), [])
        assert.deepStrictEqual(await slices(src, 'constBlock'), [])
        assert.deepStrictEqual(await slices(src, 'impl'), [' fn f<const M: u8>(a: [T; N]) { } '])
        assert.deepStrictEqual(await slices(src, 'fnParams'), ['a: [T; N]', ''])
        assert.deepStrictEqual(await slices(src, 'fn'), [' ', ' '])
    })

    test('constant has a type annotation and an assignment', async () => {
        const src =
            'const A: [u8; 2] = [1, 2]; const B: C = C { d: 1 }; fn f() { const E: u8 = 3; }'
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' [u8; 2] ', ' C ', ' u8 '])
        assert.deepStrictEqual(await slices(src, 'assignment'), [' [1, 2]', ' C { d: 1 }', ' 3'])
        assert.deepStrictEqual(await slices(src, 'structAssignment'), [' 1 '])
        assert.deepStrictEqual(await slices(src, 'constBinding'), [
            ' A: [u8; 2] = [1, 2]',
            ' B: C = C { d: 1 }',
            ' E: u8 = 3',
        ])
    })

    test('associated constant without a value has a type annotation', async () => {
        const src = 'trait A { const B: u8; fn f(); }'
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' u8'])
        assert.deepStrictEqual(await slices(src, 'assignment'), [])
        assert.deepStrictEqual(await slices(src, 'trait'), [' const B: u8; fn f(); '])
    })

    test('struct literal in the header of a conditional must be in brackets', async () => {
        const src = 'fn f() { if a(|b| C { d: b }) { e(); } if g { h(); } }'
        assert.deepStrictEqual(await slices(src, 'structLiteral'), [' d: b '])
        assert.deepStrictEqual(await slices(src, 'closure'), [' C { d: b }'])
        assert.deepStrictEqual(await slices(src, 'conditional'), [' e(); ', ' h(); '])
    })

    test('items nested in a fn are not struct literals', async () => {
        const src = 'fn f() { struct A; struct B { c: u8 } impl B { } let d = B { c: 1 }; }'
        assert.deepStrictEqual(await slices(src, 'struct'), [' A', ' c: u8 '])
        assert.deepStrictEqual(await slices(src, 'impl'), [' '])
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' u8 '])
        assert.deepStrictEqual(await slices(src, 'structLiteral'), [' c: 1 '])
    })

    // ========================================================================
    // Flattened scopes (extern, async, const)
    // ========================================================================

    test('async fn: async scope flattens onto fn scope (same interval)', async () => {
        const src = 'async fn foo() { }'
        const tree = await parse(src)
        const inside = itemsAt(tree, src.indexOf('{') + 1)

        const asyncScope = inside.find(s => s.kind === 'asyncBlock')
        const fnScope = inside.find(s => s.kind === 'fn')
        assert.ok(asyncScope, 'async scope should exist')
        assert.ok(fnScope, 'fn scope should exist')
        // Both should share the same begin (right after the single `{`)
        assert.strictEqual(asyncScope.begin, fnScope!.begin, 'async and fn scopes share begin')
        assert.strictEqual(asyncScope.end, fnScope!.end, 'async and fn scopes share end')
    })

    test('const fn: const scope flattens onto fn scope', async () => {
        const src = 'const fn add(a: u32, b: u32) -> u32 { a + b }'
        const tree = await parse(src)
        const inside = itemsAt(tree, src.indexOf('{') + 1)

        const constScope = inside.find(s => s.kind === 'constBlock')
        const fnScope = inside.find(s => s.kind === 'fn')
        assert.ok(constScope, 'const scope should exist')
        assert.ok(fnScope, 'fn scope should exist')
        assert.strictEqual(constScope!.begin, fnScope!.begin)
        assert.strictEqual(constScope!.end, fnScope!.end)
    })

    // ========================================================================
    // fnParams scope (only inside primed fn)
    // ========================================================================

    test('fnParams scope is opened between fn name and opening curly', async () => {
        const src = 'fn foo(a: u32, b: bool) { }'
        const tree = await parse(src)

        // A position inside the param list — after `(`
        const paramOpen = src.indexOf('(')
        const inside = itemsAt(tree, paramOpen + 1)
        assert.ok(
            inside.find(s => s.kind === 'fnParams'),
            'fnParams scope must be present in param list',
        )
    })

    test('fnParams scope ends before the opening curly of the fn body', async () => {
        const src = 'fn foo(a: u32) { }'
        const tree = await parse(src)

        // A position inside fn body, after `{`
        const bodyOpen = src.indexOf('{')
        const insideBody = itemsAt(tree, bodyOpen + 1)
        assert.ok(
            !insideBody.find(s => s.kind === 'fnParams'),
            'fnParams must not extend into fn body',
        )
    })

    // ========================================================================
    // Function types and `impl` types
    // ========================================================================

    test('return type may be a function type', async () => {
        const src = 'fn f() -> fn(u8) -> u8 { a } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'returnType'), [' fn(u8) -> u8 '])
        assert.deepStrictEqual(await slices(src, 'fn'), [' a ', ' '])
    })

    test('function type of a parameter or variable is not a function', async () => {
        const src = 'fn f(a: fn(u8) -> u8, b: u8) { let c: fn(u8) -> u8 = a; }'
        assert.deepStrictEqual(await slices(src, 'returnType'), [])
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [
            ' fn(u8) -> u8',
            ' u8',
            ' fn(u8) -> u8 ',
        ])
        assert.deepStrictEqual(await slices(src, 'fn'), [' let c: fn(u8) -> u8 = a; '])
    })

    test('impl type is not an implementation', async () => {
        const src = 'fn f(a: impl A) -> impl Fn(u8) -> u8 { b } impl C { }'
        assert.deepStrictEqual(await slices(src, 'returnType'), [' impl Fn(u8) -> u8 '])
        assert.deepStrictEqual(await slices(src, 'fn'), [' b '])
        assert.deepStrictEqual(await slices(src, 'impl'), [' '])
    })

    test('return type ends before `where`, which may contain function types', async () => {
        const src =
            'fn f<F>(a: F) -> u8 where F: Fn(u8) -> u8 { b } fn g<F>() where F: Fn() -> u8 { }'
        assert.deepStrictEqual(await slices(src, 'returnType'), [' u8 '])
        assert.deepStrictEqual(await slices(src, 'where'), [' F: Fn(u8) -> u8 ', ' F: Fn() -> u8 '])
        assert.deepStrictEqual(await slices(src, 'fn'), [' b ', ' '])
    })

    test('`where` of a method without a body ends at the semicolon', async () => {
        const src = 'trait A { fn f<T>() -> u8 where T: B; fn g() -> u8 { c } }'
        assert.deepStrictEqual(await slices(src, 'where'), [' T: B'])
        assert.deepStrictEqual(await slices(src, 'returnType'), [' u8 ', ' u8 '])
        assert.deepStrictEqual((await slices(src, 'fn')).at(-1), ' c ')
    })

    // ========================================================================
    // Attributes
    // ========================================================================

    test('attribute does not contain any other scope', async () => {
        const attr = 'a(type = "e", unsafe(b), if c!(d) { fn e() { } }, [f])'
        const kinds = ((await parse(`#[${attr}]`)).values as Scope<UnknownScopeKind>[]).map(
            s => s.kind,
        )
        assert.deepStrictEqual(kinds, ['procMacro'])
        assert.deepStrictEqual(await slices(`#[${attr}]`, 'procMacro'), [attr])
    })

    test('attributes do not affect the code around them', async () => {
        const src =
            '#![a] #[unsafe(no_mangle)] fn f(#[b] c: u8) -> u8 { d } #[e] struct G { #[h] i: u8 }'
        assert.deepStrictEqual(await slices(src, 'procMacro'), [
            'a',
            'unsafe(no_mangle)',
            'b',
            'e',
            'h',
        ])
        assert.deepStrictEqual(await slices(src, 'fnParams'), ['#[b] c: u8'])
        assert.deepStrictEqual(await slices(src, 'fn'), [' d '])
        assert.deepStrictEqual(await slices(src, 'typeAnno'), [' u8', ' u8 '])
        assert.deepStrictEqual(await slices(src, 'unsafeBlock'), [])
    })

    test('unfinished attribute does not hide the code after it', async () => {
        for (const attr of ['#', '#[', '#[a', '#[a(b', '#![a(b)']) {
            const src = `${attr} fn f(a: [u8; 4]) { b } #[c] fn g() { }`
            assert.deepStrictEqual(await slices(src, 'fn'), [' b ', ' '], attr)
            assert.deepStrictEqual(await slices(src, 'procMacro'), ['c'], attr)
        }
    })

    // ========================================================================
    // Macro calls
    // ========================================================================

    test('macro call may use any bracket', async () => {
        const src = 'fn f() { a!(b, !(c)); d![e]; g! { h } $i!(j); if !(k) { } } fn l() { }'
        assert.deepStrictEqual(await slices(src, 'declMacro'), ['b, !(c)', 'e', ' h ', 'j'])
        assert.deepStrictEqual(await slices(src, 'conditional'), [' '])
        assert.deepStrictEqual(await slices(src, 'fn'), [src.slice(8, src.indexOf('} fn')), ' '])
    })

    test('code in a macro call has its own scopes', async () => {
        const src =
            'fn f() { quote! { impl #a for #b { const #c: u8 = 1; fn #d(#e: u8) { } } #(#g),* } }'
        assert.deepStrictEqual(await slices(src, 'constBinding'), [' #c: u8 = 1'])
        assert.deepStrictEqual(await slices(src, 'fnParams'), ['', '#e: u8'])
        assert.deepStrictEqual(await slices(src, 'fn'), [src.slice(8, -1), ' '])
    })

    test('fields of a tuple struct are found once, outside of any bounds', async () => {
        for (const [src, expected] of [
            ['struct A(pub(crate) u8, (u8, u8));', ['pub(crate) u8, (u8, u8)']],
            ['struct A<T: Fn(u8)>(T) where T: Fn(u8); fn f(a: u8) { }', ['T']],
            ['struct A { pub(crate) a: (u8, u8) }', []],
            ['fn union(a: A) { a.union(b); union(c) }', []],
        ] as const) {
            assert.deepStrictEqual(await slices(src, 'structTuple'), expected, src)
        }
    })

    test('fields of an enum variant are not confused with its value', async () => {
        const src =
            'enum A { /** b */ B(u8, (u8, u8)), #[c] /* d */ D(u8), E = f(1), G { h: (u8, u8) } }'
        assert.deepStrictEqual(await slices(src, 'enumEntryTuple'), ['u8, (u8, u8)', 'u8'])
    })

    test('target of an implementation ends before its body or `where`', async () => {
        const src =
            "impl<T> A for B<T> where T: C { fn f() { for a in b { } } } impl for<'a> D<'a> for E { fn g() { } }"
        assert.deepStrictEqual(await slices(src, 'implTarget'), [' B<T> ', ' E '])
        assert.deepStrictEqual(await slices(src, 'impl'), [
            ' fn f() { for a in b { } } ',
            ' fn g() { } ',
        ])
        assert.deepStrictEqual(await slices(src, 'forLoop'), [' '])
        assert.deepStrictEqual(await slices('impl A { }', 'implTarget'), [])
    })

    test('macro call in the header of a conditional does not open it', async () => {
        const src = 'fn f() { if matches!(a, B { .. }) { c } }'
        assert.deepStrictEqual(await slices(src, 'conditional'), [' c '])
    })

    test('macro may be defined in a match arm, an enum, or another macro', async () => {
        const macro = 'macro_rules! a { ($b:expr) => { c }; }'
        for (const [before, after] of [
            ['match d { E => { ', ' } }'],
            ['enum D { E = { ', ' } }'],
        ]) {
            const src = before + macro + after
            assert.deepStrictEqual(await slices(src, 'macroArmParams'), ['$b:expr'], src)
            assert.deepStrictEqual(await slices(src, 'macroArm'), [' c '], src)
        }
        const src = `macro_rules! d { () => { ${macro} }; }`
        assert.deepStrictEqual(await slices(src, 'macroArmParams'), ['', '$b:expr'])
        assert.deepStrictEqual(await slices(src, 'macroArm'), [` ${macro} `, ' c '])
    })

    // ========================================================================
    // Overlapping definitions
    // ========================================================================

    /** Returns every pair of scopes that match the same token. */
    function overlaps(src: string): string[] {
        const stream = ScopeStream.newInstance<string>(rustLanguage.tokenize(src), rustLanguage)
        const found: string[] = []
        while (!stream.isExhausted()) {
            const used = stream.closeFinished()
            if (!stream.isOpaque) {
                const matches = rustScopes.entries.filter(e =>
                    e.predicates.every(p => p(stream.tokens, stream.idx, stream, e)),
                )
                if (matches.length > 1) {
                    found.push(matches.map(e => e.kind).join(' and '))
                }
                if (matches.length !== 0) {
                    stream.parse(matches[0])
                }
            }
            if (used) {
                stream.adv()
            } else {
                stream.collect()
            }
        }
        return found
    }

    test('no two scopes match the same token', () => {
        // every construct is nested in every other one, in place of `@`
        const constructs = [
            'struct A { a: [u8; { @ }] }',
            'struct A(pub(crate) u8, [u8; { @ }]);',
            'enum A { B = { @ }, C { d: u8 } }',
            'enum A { B([u8; { @ }]), C = d(1) }',
            'trait A<B> { const C: u8; @ }',
            'impl<A: B<C>> D for E<F> { @ }',
            'impl A for [u8; { @ }] { @ }',
            'extern "C" { @ }',
            'type A<B> = [u8; { @ }];',
            'fn a<B: C<{ @ }>>(d: [u8; { @ }]) -> [u8; { @ }] where B: C<{ @ }> { @ }',
            'const fn a() { @ }',
            'const A: u8 = { @ };',
            'const { @ }',
            'static A: B<u8> = { @ };',
            'let a: [u8; { @ }] = B { c: { @ } };',
            'a.b::<C<{ @ }>>(|d: u8| { @ }, |e| @);',
            'match a { B => { @ } C => @, D => 1 }',
            'if a { @ } else { @ }',
            'for a in b { @ }',
            'while a { @ }',
            'loop { @ }',
            'async { @ }',
            'unsafe { @ }',
            'use a::{b};',
            'macro_rules! a { ($b:expr) => { @ }; (@) => { } }',
            'a! { @ }',
            '#[a(@)] mod b { @ }',
        ]
        for (const outer of constructs) {
            for (const inner of constructs) {
                const src = outer.replaceAll('@', () => inner.replaceAll('@', 'a'))
                assert.deepStrictEqual(overlaps(src), [], src)
            }
        }
    })

    // ========================================================================
    // macroRules and macroArm scopes
    // ========================================================================

    test('only the matcher of an arm is its parameters', async () => {
        const src =
            'macro_rules! a { ($($b:expr => $c:expr),*) => { d($b); match $c { E => (f) } }; } fn g() { }'
        assert.deepStrictEqual(await slices(src, 'macroArmParams'), ['$($b:expr => $c:expr),*'])
        assert.deepStrictEqual(await slices(src, 'macroArm'), [' d($b); match $c { E => (f) } '])
        assert.deepStrictEqual(await slices(src, 'fn'), [' '])
    })

    test('macro and its arms may use any bracket', async () => {
        for (const [open, close] of ['()', '[]', '{}']) {
            const arms = ` () => { a }; [$b:ty] => ( $b ); { c } => [ (d) ] `
            const src = `macro_rules! e ${open}${arms}${close} fn f() { }`
            assert.deepStrictEqual(await slices(src, 'macroRules'), [arms])
            assert.deepStrictEqual(await slices(src, 'macroArmParams'), ['', '$b:ty', ' c '])
            assert.deepStrictEqual(await slices(src, 'macroArm'), [' a ', ' $b ', ' (d) '])
            assert.deepStrictEqual(await slices(src, 'fn'), [' '])
        }
    })

    test('items in a macro may be named by metavariables', async () => {
        const src =
            'macro_rules! a { ($type:ty) => { impl B for $type { const $c: u8 = 1; fn $d() -> $e { } } }; }'
        assert.deepStrictEqual(await slices(src, 'typeAlias'), [])
        assert.deepStrictEqual(await slices(src, 'constBinding'), [' $c: u8 = 1'])
        assert.deepStrictEqual(await slices(src, 'returnType'), [' $e '])
        assert.deepStrictEqual(await slices(src, 'fn'), [' '])
    })

    test('macroRules scope is created for macro_rules!', async () => {
        const src = 'macro_rules! my_mac { () => {} }'
        const tree = await parse(src)
        const inside = itemsAt(tree, src.indexOf('{') + 1)
        assert.ok(
            inside.find(s => s.kind === 'macroRules'),
            'macroRules scope must exist',
        )
    })

    test('macroArm scope is only opened inside an open macroRules scope', async () => {
        // macroArm requires the nearest scope to be `macroRules`
        // At the top level (no macro), `=>` should not create a macroArm scope
        const src = 'let x = 1 => 2;' // not inside a macro
        const tree = await parse(src)
        const allScopes = tree.values as Scope<UnknownScopeKind>[]
        assert.ok(
            !allScopes.find(s => s.kind === 'macroArm'),
            'macroArm must not appear outside macro',
        )
    })

    // ========================================================================
    // Unclosed scopes extend to the last token (code is often incomplete while typing)
    // ========================================================================

    test('unclosed fn scope (missing close curly) extends to the last token', async () => {
        const src = 'fn foo() { let x = 1;' // no closing `}`
        const tree = await parse(src)
        const allScopes = tree.values as Scope<UnknownScopeKind>[]
        const scope = allScopes.find(s => s.kind === 'fn')
        assert.ok(scope, 'incomplete fn scope should appear in tree')
        assert.strictEqual(scope.begin, src.indexOf('{') + 1)
        assert.strictEqual(scope.end, src.length)
    })

    test('unclosed struct scope (missing close curly) extends to the last token', async () => {
        const src = 'struct Foo { x: u32,' // no closing `}`
        const tree = await parse(src)
        const allScopes = tree.values as Scope<UnknownScopeKind>[]
        const scope = allScopes.find(s => s.kind === 'struct')
        assert.ok(scope, 'incomplete struct scope should appear in tree')
        assert.strictEqual(scope.begin, src.indexOf('{') + 1)
        assert.strictEqual(scope.end, src.length)
    })

    // ========================================================================
    // markerPos is the position of the scope keyword
    // ========================================================================

    test('fn scope markerPos points to the fn keyword', async () => {
        const src = 'fn foo() { }'
        const tree = await parse(src)
        const allScopes = tree.values as Scope<UnknownScopeKind>[]
        const fnScope = allScopes.find(s => s.kind === 'fn')
        assert.ok(fnScope)
        assert.strictEqual(fnScope!.markerPos, src.indexOf('fn'))
    })

    // ========================================================================
    // Multiple top-level scopes — interval tree holds all of them
    // ========================================================================

    test('two consecutive fn scopes both appear in the tree', async () => {
        const src = 'fn a() { } fn b() { }'
        const tree = await parse(src)
        const allScopes = tree.values as Scope<UnknownScopeKind>[]
        const fnScopes = allScopes.filter(s => s.kind === 'fn')
        assert.strictEqual(fnScopes.length, 2, 'two fn scopes expected')
    })

    test('scopes at a position between two fn bodies are not overlapping', async () => {
        const src = 'fn a() { } fn b() { }'
        // Between the two functions — right after the first `}`
        const between = src.indexOf('}') + 1
        const tree = await parse(src)
        const inside = itemsAt(tree, between)
        const fn_scopes = inside.filter(s => s.kind === 'fn')
        assert.strictEqual(
            fn_scopes.length,
            0,
            'no fn scope should cover the gap between functions',
        )
    })
})
