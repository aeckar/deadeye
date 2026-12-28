# Deadeye

[![VS Code Extension](https://img.shields.io/badge/VS%20Code-Extension-blue?style=for-the-badge&logo=visual-studio-code)](https://marketplace.visualstudio.com/items?itemName=andrepimenta.claude-code-chat)
[![TypeScript](https://img.shields.io/badge/Built%20with-TypeScript-3178C6?style=for-the-badge&logo=typescript)](https://www.typescriptlang.org/)

- ignore linting in testing
- use rimraf for `npm run clean`
- test: `npm run test`

update path w/o restarting by
`$env:Path = [System.Environment]::GetEnvironmentVariable("Path","User") + ";" + [System.Environment]::GetEnvironmentVariable("Path","Machine")`

find circular module deps:
`pnpm dlx dpdm --no-warning ./src/extension.ts`

resolve @ imports:
`pnpm dlx relative-to-alias -s ./src -a '@' --ap ./src`

changing log level in command pallette (ctrl-shift-p)
`Developer: Set Log Level`

remember to right click and press `debug tests` instead of `run tests`
types if ai chats:
research
debugging
advising
After writing up a brief description, we recommend including the following sections.

getter properties must be proven to not have side effects
(purely functions on readonly)

Manual text insertion and snippet injection have a negligible performance difference,
//! so the latter is chosen for ergonomics

prefer gutter testing, if not go to `testing` tab in vsc

only use default export, not both if using

> take readonly arrays (when not modifying a buf), return mutable arrays (when not returning a prop)
> todo: ctrl-arrows to rearrange params, args
> should run locally before linter (support for global refactor + debounce?)

pressing ENTER BEFORE CLOSING BRACKET ESCAPES TO NEXT LINE, combines cluster
if space before enter, go in as next param/arg

prefer readonly arrays for DSL properties
-is booleans only make sense when referring to this/self (unless ambiguity)
use `pool` naming for collections of items where any one may be matched (1 or 0 times)

cfg types must be strictly object/record types

`preset` design pattern

## Testing

See https://code.visualstudio.com/api/working-with-extensions/testing-extension#quick-setup-the-test-cli

Tests are run through the extension host, which is a specialized version of Visual Studio Code, and from that it runs mocha to then execute each unit test. It cannot run mocha directly because it won't run in the extension host, which supplies the VS Code module dynamically. If you're having trouble with source maps, ensure that you have source maps defined as inline in vite.config.js and true in tsconfig.json for the best experience.

tostring of array type removes brackets!
debug string reps should try to be unambiguous when printed in sequence

We used V over Webpack for speed and reliability reasons. And we used PNPM over NPM for the same reason. This is in contrast to the defaults for VS Code extension scaffolding.

try npm run clean if source map is misaligned (debugger step-over is inaccurate)

ensure `pnpm run watch-tests` is running when running tests to ensure code is continuously compiled

##

## Features

Deadeye completes code as you type. Only Rust is supported for now.

In the examples, `▮` is the cursor.

### Write names as separate words

Type a name as separate words, followed by two spaces. Its format depends on where it is used.

| You type, followed by two spaces | Result                                  |
| :------------------------------- | :-------------------------------------- |
| `a.my method`                    | `a.my_method`                           |
| `foo(a, my arg`                  | `foo(a, my_arg`                         |
| `let my var`                     | `let my_var = `                         |
| `let a`                          | `let a = `                              |
| `const max size`                 | `const MAX_SIZE: usize`                 |
| `fn f(first name`                | `fn f(first_name: `                     |
| `let a: my type`                 | `let a: MyType`                         |
| `struct my struct`               | `struct MyStruct {}`, on separate lines |

- To add a type to a variable, end its name with `is` and one space: `let user count is` becomes `let user_count: usize`.
- After the type, type ` is` to begin the assignment: `const A: u8 is` becomes `const A: u8 = `. The space is optional after a symbol: `[u8; 7]is` becomes `[u8; 7] = `. If the type was guessed from the name, it is selected, so press Tab first to keep it. If it cannot be guessed, the cursor stops there.

### Finish code with `;` and `,`

Press `;` anywhere in unfinished code to complete it and move on. Separate words directly before the cursor are combined into a name first.

| Where                                             | What `;` does                                                                         |
| :------------------------------------------------ | :------------------------------------------------------------------------------------ |
| After the name of a function                      | Adds `()` and moves inside                                                            |
| In the parameters                                 | Adds `->` and moves after it                                                          |
| After `->`                                        | Adds the body and moves inside. The arrow is removed if there is no type              |
| In a statement                                    | Ends it and moves to a new line. An empty `: ` or `= ` is removed                     |
| In a `return`, `break`, `continue` or last value  | Leaves the block, and ends the statement around it if needed                          |
| On a blank line at the end of a block             | Leaves the block. If the last line is a call that can be returned, its `;` is removed |
| After `struct A`, `mod a` or a method in a trait  | Ends the declaration without a body                                                   |
| After `enum A`, `impl A`, `if a`, `match a`, etc. | Adds the body and moves inside                                                        |
| After `for a`                                     | Adds `in`                                                                             |
| In a `match`                                      | Adds `=>` after a pattern, a block after `=>`, or `,` after a value                   |
| In an array with one item                         | Begins its length: `[0; ▮]`. Press `;` again to remove it and end the statement       |

For example, typing `fn my func;a: u8;u8;` gives:

```rust
fn my_func(a: u8) -> u8 {
    ▮
}
```

Press `,` anywhere in an item of a list to add a comma after the item and move there: `foo(a.b(c), d▮ + 1)` becomes `foo(a.b(c), d + 1,▮)`. At the end of an item, `,` is typed as usual.

Both keys are also typed as usual in strings, comments and macro definitions, or if a bracket is missing. Undo restores the code as it was before the key.

### Expand shorthands

Type a shorthand, followed by a space. Before typing the space, hover over the shorthand to see what it does.

| Where                | Shorthands                                                                                                       |
| :------------------- | :--------------------------------------------------------------------------------------------------------------- |
| Top level            | `s` struct, `e` enum, `t` type, `i` impl, `u` use, `m` macro, `lc` const, `ls` static, `lsm` static mut          |
| Before a function    | `f` fn. Add `p` pub, `c` const, `a` async, `u` unsafe or `x` extern before it, as in `paf`                       |
| In a function        | `l` let, `lm` let mut, `p` println                                                                               |
| End of an `if` block | `else`, `elif`                                                                                                   |
| Parameters           | `p` name and type, `rsp` `&self`, `rmsp` `&mut self`                                                             |
| Types                | `string` String, `vecof` Vec, `mapof` HashMap, `setof` HashSet                                                   |
| Values               | `sof` string, `cof` character, `bsof` byte string, `bcof` byte character, `vecof` vec, `aof` array, `raof` slice |
| Attributes           | `derive`, `mu` must_use, `il` inline, `prm` any other                                                            |

- Add `p` before a top-level shorthand to make it public, as in `ps` for `pub struct`.
- Add `.s` to a type or value to wrap it in a slice, or `.rs` for a reference to one: `u8.rs` becomes `&[u8]`. For a type, add a number before the `s` to give it a size: `u8.7s` becomes `[u8; 7]`.
- Type `if` and two spaces to add an `if` block.
- With multiple cursors or a selection, keys are typed as usual.

### Type operators without symbols

These are replaced as soon as they are typed, without a space. They must follow a value, as in `a za b` for `a + b`.

| Where      | Shorthands                                                                                                |
| :--------- | :-------------------------------------------------------------------------------------------------------- |
| Values     | `za` `+`, `zs` `-`, `zd` `/`, `zm` `*`, `zr` `%`, `zx` `^`, `zu` `\|`, `zi` `&`, `zuu` `\|\|`, `zii` `&&` |
| Conditions | `iz` `== 0`, `inz` `!= 0`, `ino` `== -1`, `inno` `!= -1`                                                  |

All but `iz` may touch a name, so `countza` becomes `count +`. This also affects names such as `pizza` or `unzip`. Undo to get them back.

### Leave character literals

Typing in an empty `''` or `b''` moves the cursor past the closing quote: `'▮'` becomes `'a'▮`. Both quotes must already be there, as after `cof `.

- After `\`, the cursor moves once the escape is complete, such as `\n` or `\x41`.
- Typing `\u` adds `{}`. Press `;` or `}`, or type a sixth digit, to move out.
- Typing the closing quote moves past the one already there.

Undoing right after the cursor moves out restores `'▮'`, without the typed character. This is intended, since the character and the move are one step. Within an escape, it likewise restores the literal as it was before the last key.

### Extract a function

Type `x` and a name after an expression, followed by two spaces. The code is highlighted before it is extracted. This requires the [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer) extension. If the function cannot be extracted, a notification tells you why.

```rust
let total = price * qty x line total▮

// becomes, after typing two spaces
let total = line_total(price, qty)
```

The cursor moves to the new function, directly before `fn`, so that `p` makes it `pub`.

### Delete whole tokens

Backspace and Delete remove a keyword, symbol or number at once. Names and comments are removed one character at a time, and so is the text between the quotes of a string or character. Deleting one of its quotes removes the whole literal. Deleting a bracket also removes its match and everything between them: `a(b, c)▮` becomes `a▮`. This includes the `<` and `>` around type arguments, but not comparisons such as `a < b`.

### Inspect tokens and scopes

The Deadeye Inspector in the activity bar lists the tokens and scopes found in the current file, which is useful for finding out why a shorthand is not recognized.

## Requirements

If you have any requirements or dependencies, add a section describing those and how to install and configure them.

## Extension Settings

Include if your extension adds any VS Code settings through the `contributes.configuration` extension point.

For example:

This extension contributes the following settings:

- `myExtension.enable`: Enable/disable this extension.
- `myExtension.thing`: Set to `blah` to do something.

## Known Issues

TBD

## Release Notes

TBD

This project follows the best practices defined in the Visual Studio Code [extension guidelines]

[extension guidelines]: https://code.visualstudio.com/api/references/extension-guidelines

## Go further

- Reduce the extension size and improve the startup time by [bundling your extension](https://code.visualstudio.com/api/working-with-extensions/bundling-extension).
- [Publish your extension](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) on the VS Code extension marketplace.
- Automate builds by setting up [Continuous Integration](https://code.visualstudio.com/api/working-with-extensions/continuous-integration).
