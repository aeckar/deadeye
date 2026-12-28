//! Tour of the constructs recognized by the Rust scope registry.
//!
//! Open this file with the Scope Explorer to inspect the result.
//! Each section is independent, but a scope that ends too early or too late
//! also affects the sections after it.
#![allow(dead_code, unused)]

use std::collections::HashMap;
use std::fmt::Display;

// ---- 1. Items ----

struct Account {
    id: u32,
    tags: Vec<String>,
}

enum Role {
    Admin,
    User(String),
    Guest { name: String, visits: u32 },
}

trait Describe {
    fn describe(&self) -> String;
    fn id(&self) -> u32;
}

impl Account {
    fn new(id: u32) -> Self {
        Self { id, tags: vec![] }
    }
}

impl Describe for Account {
    fn describe(&self) -> String {
        format!("Account #{}", self.id)
    }

    fn id(&self) -> u32 {
        let my_var = "wwe"
            .iter()
            .iter()
            .itereeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee()
            .iterr()
            .iter()
            .s
        self.id
    }
}

// ---- 2. Nested blocks ----

fn nested_blocks(role: &Role) -> u32 {
    let mut total = the_one()
    match role {
        Role::Admin => total += 1,
        Role::User(name) => {
            if name.is_empty() {
                total += 2;
            } else if name.len() > 3 {
                total += 3;
            } else {
                total += 4;
            }
        }
        _ => total += 5
    }
    for i in 0..3 {
        total += i;
    }
    total
}

fn the_one() -> u32 {
    1
}

// ---- 3. Nested generics ----

fn nested_generics(a: Vec<Vec<u8>>, b: Option<Box<Vec<u8>>>) -> usize {
    a.len()
}

// ---- 4. Generics before an assignment ----

fn generic_bindings() {
    let a: Vec<Vec<u8>> = Vec::new();
    let b: Vec<Vec<u8>>= Vec::new();
    let c: Vec<u8>= Vec::new();
}

// ---- 5. Qualified paths ----

fn qualified_path(a: Vec<<Vec<u8> as IntoIterator>::Item>) -> usize {
    a.len()
}

// ---- 6. Turbofish ----

fn turbofish() -> usize {
    let a = (0..3).collect::<Vec<u8>>();
    let b = (0..3).map(Some).collect::<Vec<Option<u8>>>();
    a.len() + b.len()
}

// ---- 7. Comparisons and shifts ----

fn operators(a: u32, b: u32) -> bool {
    let shifted = a >> 1 << 2;
    let less: bool = a < b;
    if a < b {
        return less;
    }
    a >= shifted
}

// ---- 8. Struct literals ----

fn struct_literals() -> Account {
    let account = Account {
        id: 101,
        tags: vec![],
    };
    account
}

// ---- 9. Function modifiers ----

const fn modifier_const(a: u32) -> u32 {
    a
}

unsafe extern "C" fn modifier_extern(a: u32) -> u32 {
    a
}

// ---- 10. Closures with a block ----

fn closure_block() -> [u32] {
    let add = |x: u32| { x + 1 } x the new  ;
    

    let iter_the_bad = 
    let after = add(1)
        .iter()
        .iter()
        .iter()
        .iter()
        .iter()
        .iter()
        .iter()
        .iter()
        .iter()
        .iter()
        .iter the bad
        .iter_the_bad()
        .iter_the_bad()
        .iter()
        .iter(1,2,3);

    after
}

fn closure_argument(items: Vec<u32>) -> u32 {
    let after = 1;
    after
}

// ---- 11. Bare and unsafe blocks ----

fn bare_blocks() -> u32 {
    {
        let inner = 1;
    }
    let after = unsafe { 2 };
    after
}

// ---- 12. Tuples in parameters ----

fn tuple_params(a: (u8, u8), b: u32) -> u32 {
    b
}

// ---- 13. Arrays in types ----

fn array_types(a: [u8; 4], b: u32) -> [u32; 2] {
    [b, b]
}

// ---- 14. Generic parameters and where ----

struct Pair<A, B> {
    a: A,
    b: B,
}

fn generic_params<T: Into<Vec<u8>>, U>(a: T, b: U) -> Vec<u8>
where
    U: Display,
{
    a.into()
}

// ---- 15. Const generics with a shift ----

struct Buffer<const N: usize>;

fn const_generic_shift(a: Buffer<{ 1 << 2 }>, b: u32) -> u32 {
    b
}

// ---- 16. Blocks as values ----

fn block_values(a: u32) -> u32 {
    let b = if a > 1 { 1 } else { 2 };
    let c = match b { 1 => 3, _ => 4 };
    b + c
}

// ---- 17. Struct patterns ----

fn struct_patterns(role: Role) -> u32 {
    match role {
        Role::Guest { visits, .. } => visits,
        _ => 0,
    }
}

// ---- 18. Macros ----

macro_rules! square {
    ($x:expr) => {
        $x * $x
    };
}

macro_rules! getters {
    ($($name:ident => $type:ty),*) => {
        $(fn $name(a: $type) -> $type { a })*
    };
    [$x:expr] => ( ($x) );
}

fn macro_calls(role: Role) -> Vec<u32> {
    if matches!(role, Role::Guest { .. }) {
        return vec![1, 2];
    }
    getters! { first => u8, second => u16 }
    vec![square!(3)]
}

// ---- 19. Attributes ----

#[derive(Debug, Clone)]
struct Tagged {
    #[cfg(any(unix, windows))]
    id: u32,
}

#[inline]
#[must_use = "contents of an attribute have no other scopes"]
fn attributes(#[allow(unused)] a: u32) -> u32 {
    a
}

// ---- 20. Function types ----

fn function_types(a: fn(u32) -> u32, b: u32) -> fn(u32) -> u32 {
    let c: fn(u32) -> u32 = a;
    c
}

fn impl_types(a: impl Fn(u32) -> u32) -> impl Fn(u32) -> u32 {
    a
}

fn where_types<F>(a: F) -> u32
where
    F: Fn(u32) -> u32,
{
    a(1)
}

// ---- 21. Entry point ----

fn main() {
    println!("{}", square!(3));
}
