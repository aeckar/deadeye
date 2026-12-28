import IntervalTreeService from '@/services/interval_tree_service'
import { assertTyped, assertTypedIn } from '@/test/rust/typing'

suite('Rust `;` Key', () => {
    suiteSetup(async () => {
        await IntervalTreeService.start()
    })

    test('functions are declared one part at a time', () => {
        assertTyped(';', [
            ['fn my name|', 'fn my_name(|)'],
            ['fn my name |', 'fn my_name(|)'],
            ['fn get type|', 'fn get_type(|)'],
            ['#[inline] fn foo|', '#[inline] fn foo(|)'],
            ['pub(crate) const unsafe fn foo|', 'pub(crate) const unsafe fn foo(|)'],
            ['fn foo<T: Into<Vec<u8>>>|', 'fn foo<T: Into<Vec<u8>>>(|)'],
            ['fn foo(|)', 'fn foo() -> |'],
            ['fn foo(a: u8|)', 'fn foo(a: u8) -> |'],
            ['fn foo(a: my type|)', 'fn foo(a: MyType) -> |'],
            ['fn foo(a: |)', 'fn foo(a) -> |'],
            ['fn foo() -> |', 'fn foo() {\n    |\n}'],
            ['fn foo() -> my type|', 'fn foo() -> MyType {\n    |\n}'],
            ['fn foo() -> impl Fn(u8|)', 'fn foo() -> impl Fn(u8) {\n    |\n}'],
            ['fn foo() -> u8\nwhere\n    T: A|', 'fn foo() -> u8\nwhere\n    T: A {\n    |\n}'],
        ])
        assertTyped('fn my name;a: u8;u8;', [
            ['|\n\nfn a() {}', 'fn my_name(a: u8) -> u8 {\n    |\n}\n\nfn a() {}'],
            ['impl A {\n    |\n}', 'impl A {\n    fn my_name(a: u8) -> u8 {\n        |\n    }\n}'],
        ])
    })

    test('functions that already have the next part are left intact', () => {
        assertTyped(';', [
            ['fn my name|(a: u8) {\n}', 'fn my_name(a: u8|) {\n}'],
            ['fn foo(|) -> u8 {\n}', 'fn foo() -> u8| {\n}'],
            ['fn foo(|) -> {\n}', 'fn foo() -> | {\n}'],
            ['fn foo(|) {\n}', 'fn foo() -> | {\n}'],
            ['fn foo() -> | {}', 'fn foo() {\n    |\n}'],
            ['fn foo() ->|{}', 'fn foo() {\n    |\n}'],
            ['fn foo() -> u8| {\n    a\n}', 'fn foo() -> u8 {\n    |\n    a\n}'],
            ['fn a() {}|\nfn b() {}', 'fn a() {}\n\n|\n\nfn b() {}'],
        ])
    })

    test('methods without a body end with a semicolon', () => {
        assertTyped(';;;', [
            ['trait A {\n    fn foo|\n}', 'trait A {\n    fn foo();\n    |\n}'],
            ['unsafe extern "C" {\n    fn a|\n}', 'unsafe extern "C" {\n    fn a();\n    |\n}'],
        ])
        assertTyped(';', [
            ['trait A {\n    fn foo() -> u8|\n}', 'trait A {\n    fn foo() -> u8;\n    |\n}'],
            ['trait A {\n    fn foo() -> |;\n}', 'trait A {\n    fn foo();\n    |\n}'],
        ])
    })

    test('declarations end unless they need a body', () => {
        assertTyped(';', [
            ['struct my type|', 'struct MyType;\n|'],
            ['pub struct foo|', 'pub struct Foo;\n|'],
            ['struct my type|(u8);', 'struct MyType(u8);\n|'],
            ['struct A(u8|)', 'struct A(u8);\n|'],
            ['mod my mod|', 'mod my_mod;\n|'],
            ['use a::{b, c|}', 'use a::{b, c};\n|'],
            ['const A: u8 = 1|', 'const A: u8 = 1;\n|'],
            ['type A = B|', 'type A = B;\n|'],
            ['extern crate a|', 'extern crate a;\n|'],
            ['enum my type|', 'enum MyType {\n    |\n}'],
            ['union my type|', 'union MyType {\n    |\n}'],
            ['pub trait my trait|', 'pub trait MyTrait {\n    |\n}'],
            ['impl A for my type|', 'impl A for MyType {\n    |\n}'],
            ['extern "C"|', 'extern "C" {\n    |\n}'],
            ['mod a {\n    struct B|\n}', 'mod a {\n    struct B;\n    |\n}'],
            ['struct A {\n    b: u8,\n    |\n}', 'struct A {\n    b: u8,\n}\n\n|'],
            [
                'enum A {\n    B,\n    C|\n}\n\nfn f() {}',
                'enum A {\n    B,\n    C\n}\n\n|\n\nfn f() {}',
            ],
            ['#[derive(Debug|)]\nstruct A;', '#[derive(Debug)]\n|\nstruct A;'],
            ['#[unsafe(no_mangle|)]\nfn a() {}', '#[unsafe(no_mangle)]\n|\nfn a() {}'],
            ['#![allow(a|)]\nfn b() {}', '#![allow(a)]\n|\nfn b() {}'],
        ])
    })

    test('statements end from anywhere inside of them', () => {
        assertTypedIn('fn f()', ';', [
            ['let x = foo(bar(a|, b))', 'let x = foo(bar(a, b));\n|'],
            ['let x = fo|o(a);\nlet y = 1;', 'let x = foo(a);\n|\nlet y = 1;'],
            ['let x = foo(a|)\nlet y = 1;', 'let x = foo(a);\n|\nlet y = 1;'],
            ['let x = a|\n\nlet y = 1;', 'let x = a;\n|\nlet y = 1;'], // already blank
            ['foo(a|) // note\nbar();', 'foo(a); // note\n|\nbar();'],
            [
                'let a = b\n    .iter(|)\n    .count()\nfoo();',
                'let a = b\n    .iter()\n    .count();\n|\nfoo();',
            ],
            ['x = a\n    && foo(b|)', 'x = a\n    && foo(b);\n|'],
            ['let a = "b"|', 'let a = "b";\n|'],
            ['let a: Vec<u8|>', 'let a: Vec<u8>;\n|'],
            ['println!("{}", x|)', 'println!("{}", x);\n|'],
            ['let x = match a { b => c }|', 'let x = match a { b => c };\n|'],
            ['foo();|', 'foo();\n|'],
            ['if a { save(b|) }', 'if a {\n    save(b);\n    |\n}'],
            ['a.b(async { save(c|) })', 'a.b(async {\n    save(c);\n    |\n})'],
            ['create(\n    a,\n    |\n)', 'create(\n    a,\n);\n|'],
            ['create(\n    |\n)', 'create();\n|'],
        ])
    })

    test('separate words before the cursor are combined', () => {
        assertTypedIn('fn f() -> u8', ';', [
            ['let mut my var|', 'let mut my_var;\n|'],
            ['let a = my var |', 'let a = my_var;\n|'],
            ['let a: my type|', 'let a: MyType;\n|'],
            ['a.my method|()', 'a.my_method();\n|'],
            ['for my item|', 'for my_item in |'],
            ['my var|', 'my_var\n---\n\n|'],
        ])
        assertTyped(';', [
            ['fn f() {a b|}', 'fn f() {\n    a_b;\n    |\n}'],
            ['static my value|', 'static MY_VALUE;\n|'],
        ])
    })

    test('missing types and values are removed', () => {
        assertTypedIn('fn f()', ';', [
            ['let a: |', 'let a;\n|'],
            ['let a: |;', 'let a;\n|'],
            ['let a: | = b;', 'let a = b;\n|'],
            ['let a = |', 'let a;\n|'],
            ['let a: u8 = |', 'let a: u8;\n|'],
            ['let a = A { b: |, c };', 'let a = A { b, c };\n|'],
            ['let a = A { b: | }', 'let a = A { b };\n|'],
        ])
    })

    test('blocks are left after a value or jump', () => {
        assertTypedIn('fn f() -> A', ';', [
            ['return a|', 'return a;\n---\n\n|'],
            ['return a|\n---\nfn g() {}', 'return a;\n---\n\n|\n\nfn g() {}'],
            ['a + b|', 'a + b\n---\n\n|'],
            ['a < b(c)|', 'a < b(c)\n---\n\n|'],
            ['!a.b()|', '!a.b()\n---\n\n|'],
            ['Ok(a|)', 'Ok(a)\n---\n\n|'],
            ['(a, b|)', '(a, b)\n---\n\n|'],
            ['vec![a, b|]', 'vec![a, b]\n---\n\n|'],
            ['A {\n    b,\n    |\n}', 'A {\n    b,\n}\n---\n\n|'],
            ['if a {\n    return b|\n}\nc()', 'if a {\n    return b;\n}\n|\nc()'],
            ['if a {\n    b|\n} else {\n    c\n}', 'if a {\n    b\n} else {\n    c\n}\n|'],
            [
                'let x = if a {\n    1|\n} else {\n    2\n}',
                'let x = if a {\n    1\n} else {\n    2\n};\n|',
            ],
        ])
        assertTypedIn('fn f()', ';', [
            ['loop {\n    break|\n}', 'loop {\n    break;\n}\n|'],
            ['foo(async {\n    a|\n})', 'foo(async {\n    a\n});\n|'],
            [
                'let Some(a) = b else {\n    return|\n}',
                'let Some(a) = b else {\n    return;\n};\n|',
            ],
            ['while unsafe {\n    a == b|\n} {}', 'while unsafe {\n    a == b\n} {}\n|'],
        ])
        assertTyped(';', [
            [
                'impl A {\n    fn f(&self) -> i32 {\n        self.b|\n    }\n}',
                'impl A {\n    fn f(&self) -> i32 {\n        self.b\n    }\n\n    |\n}',
            ],
        ])
    })

    test('blocks are not left if the value may be unused', () => {
        assertTypedIn('fn f() -> A', ';', [
            ['save(a|)', 'save(a);\n|'],
            ['a.collect::<Vec<Vec<u8>>>(|)', 'a.collect::<Vec<Vec<u8>>>();\n|'],
            ['Ok(a)?|', 'Ok(a)?;\n|'],
            ['a = b|', 'a = b;\n|'],
            ['todo!(|)', 'todo!();\n|'],
            ['loop {\n    a|\n}', 'loop {\n    a;\n    |\n}'],
            ['if a {\n    b|\n}\nc', 'if a {\n    b;\n    |\n}\nc'],
        ])
        assertTypedIn('fn f()', ';', [['a|', 'a;\n|']])
    })

    test('blocks are left from a blank line', () => {
        assertTyped(';', [
            ['fn f() {\n    |\n}', 'fn f() {}\n\n|'],
            ['fn f() {|}', 'fn f() {}\n\n|'],
            ['fn f() {\n    a();\n    |\n}', 'fn f() {\n    a();\n}\n\n|'],
        ])
        assertTypedIn('fn f() -> A', ';', [
            ['compute(a);\n|', 'compute(a)\n---\n\n|'], // returned instead
            ['let a = b;\n|', 'let a = b;\n---\n\n|'],
            ['println!();\n|', 'println!();\n---\n\n|'],
            ['if a {\n    b();\n    |\n}\nc', 'if a {\n    b();\n}\n|\nc'],
        ])
    })

    test('blocks are not left from a blank line before other code', () => {
        assertTyped(';', [
            ['fn f() {\n    a();\n    |\n    b();\n}', 'fn f() {\n    a();\n    ;|\n    b();\n}'],
            ['fn f() {\n    |\n    b();\n}', 'fn f() {\n    ;|\n    b();\n}'],
            ['fn f() {\n    a();\n    |\n    // b\n}', 'fn f() {\n    a();\n    ;|\n    // b\n}'],
            [
                'fn f() {\n    if a {\n        |\n        b();\n    }\n}',
                'fn f() {\n    if a {\n        ;|\n        b();\n    }\n}',
            ],
        ])
    })

    test('conditions and alike are followed by a block', () => {
        assertTypedIn('fn f()', ';', [
            ['if foo(a|)', 'if foo(a) {\n    |\n}'],
            ['if a| {\n}', 'if a {\n    |\n}'],
            ['if (a|) == b\nc();', 'if (a) == b {\n    |\n}\nc();'],
            ['if let Some(a) = b|', 'if let Some(a) = b {\n    |\n}'],
            ['if a {\n} else if b|', 'if a {\n} else if b {\n    |\n}'],
            ['if a {\n} else|', 'if a {\n} else {\n    |\n}'],
            ['while a.next(|)', 'while a.next() {\n    |\n}'],
            ['loop|', 'loop {\n    |\n}'],
            ['for a|', 'for a in |'],
            ['for a in b|', 'for a in b {\n    |\n}'],
            ['match (a, b|)', 'match (a, b) {\n    |\n}'],
            ['let a = match b|', 'let a = match b {\n    |\n}'],
            ['let a = unsafe|', 'let a = unsafe {\n    |\n}'],
            ['let Some(a) = b else|', 'let Some(a) = b else {\n    |\n}'],
            ["let a: Box<dyn for<'a> Fn(u8|)>", "let a: Box<dyn for<'a> Fn(u8)>;\n|"],
        ])
    })

    test('match arms are written one part at a time', () => {
        assertTypedIn('fn f()', ';', [
            ['match a {\n    B|\n}', 'match a {\n    B => |\n}'],
            ['match a {\n    _ if b(c|)\n}', 'match a {\n    _ if b(c) => |\n}'],
            ['match a {\n    B => |\n}', 'match a {\n    B => {\n        |\n    }\n}'],
            ['match a {\n    B => c|\n}', 'match a {\n    B => c,\n    |\n}'],
            ['match a {\n    B => if c|\n}', 'match a {\n    B => if c {\n        |\n    }\n}'],
            ['match a {\n    B if c| => d\n}', 'match a {\n    B if c => d,\n    |\n}'],
            ['match a {\n    B => c,\n    |\n}', 'match a {\n    B => c,\n}\n|'],
            [
                'match a {\n    #[cfg(b|)]\n    B => c,\n}',
                'match a {\n    #[cfg(b)]\n    |\n    B => c,\n}',
            ],
            [
                'match a {\n    B => {\n        c();\n        |\n    }\n}',
                'match a {\n    B => {\n        c();\n    }\n    |\n}',
            ],
        ])
    })

    test('the length of an array is begun, or removed if empty', () => {
        assertTypedIn('fn f()', ';', [
            ['let a = [0|]', 'let a = [0; |]'],
            ['let a: [u8|] = b;', 'let a: [u8; |] = b;'],
            ['let a = vec![f(b|)];', 'let a = vec![f(b); |];'],
            ['let a = [0; 8|]', 'let a = [0; 8];\n|'],
            ['let a = [0, 1|]', 'let a = [0, 1];\n|'],
            ['let a = b[0|]', 'let a = b[0];\n|'],
        ])
        assertTypedIn('fn f()', ';;', [['let a = [0|]', 'let a = [0];\n|']])
        assertTyped(';', [['struct A {\n    b: [u8|],\n}', 'struct A {\n    b: [u8; |],\n}']])
    })

    test('a space is ignored after one that was added', () => {
        assertTypedIn('fn f()', '; 1', [
            ['let a = [0|]', 'let a = [0; 1|]'],
            ['for a|', 'for a in 1|'],
            ['match a {\n    B|\n}', 'match a {\n    B => 1|\n}'],
        ])
        assertTyped('; u8', [['fn f(|)', 'fn f() -> u8|']])
        assertTyped('  ', [
            ['fn f() {\n    a(); |\n}', 'fn f() {\n    a();   |\n}'],
            ['fn f() { "a; |" }', 'fn f() { "a;   |" }'],
        ])
    })

    test('semicolons are typed as usual if there is nothing to finish', () => {
        assertTyped(';', [
            ['let a = "b|";', 'let a = "b;|";'],
            ['// a|', '// a;|'],
            ['|//! a', ';|//! a'],
            ['|', ';|'],
            ['fn |', 'fn ;|'],
            ['impl|', 'impl;|'],
            ['fn foo<T|', 'fn foo<T;|'],
            ['fn f() {\n    foo(a|\n}', 'fn f() {\n    foo(a;|\n}'],
            [
                'macro_rules! a {\n    ($a:expr|) => {};\n}',
                'macro_rules! a {\n    ($a:expr;|) => {};\n}',
            ],
        ])
    })
})
