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

Deadeye formats and completes code as you type. Only Rust is supported for now.

In the examples, `▮` is the cursor.

### Finish statements with `;`

Type `;` anywhere in a statement to end it and begin the next line. There is no need to move past the closing brackets first.

```rust
let x = foo(bar(a▮, b))

// becomes
let x = foo(bar(a, b));
▮
```

After `return`, `break`, `continue`, or the value of a block, `;` also leaves the block. A value is not given a semicolon.

```rust
fn total() -> Result<i32> {
    Ok(total)▮
}

// becomes
fn total() -> Result<i32> {
    Ok(total)
}

▮
```

In an array, the first `;` is for its length: `[0▮]` becomes `[0; ▮]`. Type `;` again to end the statement instead.

### Write lists and calls

These apply to lists that have one item per line:

| Key                                 | Result                                                                  |
| :---------------------------------- | :---------------------------------------------------------------------- |
| `,` or two spaces, after an item    | Begins the next item                                                    |
| `)`, `]` or `}`, after an item      | Leaves the list, and adds a trailing comma if needed                    |
| Space, on the blank line at the end | Ends the statement, like `;`. Only leaves the parameters of a function. |

These apply to any brackets:

| You have       | You type | Result                                        |
| :------------- | :------- | :-------------------------------------------- |
| `foo(▮)`       | Space    | Puts the closing bracket on its own line      |
| `if x {▮}`     | Space    | `if x { ▮ }`. Another space splits the lines. |
| `foo(bar(x▮))` | `)`      | `foo(bar(x)▮)`                                |
| `foo(a, ▮)`    | `.`      | `foo(a).▮`                                    |
| `a.iter(▮)`    | `.`      | `a.iter().▮`                                  |
| `a.drain(▮)`   | `..`     | `a.drain(..▮)`                                |

In a chain with one call per line, the `.` begins the next line.

### Split long lines

A line is split as soon as it becomes too long, following the style of [Rustfmt](https://github.com/rust-lang/rustfmt). This includes method chains, arguments, conditions, struct literals, function signatures, and strings.

```rust
let names = customers.iter().filter(is_active).map(to_full_customer_name).sorted_by_key(name_length)▮

// becomes, after typing `.`
let names = customers
    .iter()
    .filter(is_active)
    .map(to_full_customer_name)
    .sorted_by_key(name_length)
    .▮
```

The maximum length is `max_width` in `rustfmt.toml` or `.rustfmt.toml`, or else the first of `editor.rulers` in your settings. **If neither is set, long lines are not split.** This is on purpose, so the default of Rustfmt (100) is not assumed. To use it, add `max_width = 100` to `rustfmt.toml`.

### Add spaces around symbols

Spaces are added once a symbol cannot be part of a longer one: `a==b&&c` becomes `a == b && c`, and `f(a,b)` becomes `f(a, b)`. If you type the space yourself, it is usually ignored after a symbol that already has one.

### Write names as separate words

Type a name as separate words, followed by two spaces. Its format depends on where it is used.

| You type, followed by two spaces | Result                                  |
| :------------------------------- | :-------------------------------------- |
| `a.my method`                    | `a.my_method`                           |
| `foo(a, my arg`                  | `foo(a, my_arg`                         |
| `let my var`                     | `let my_var = `                         |
| `const max size`                 | `const MAX_SIZE: usize = `              |
| `fn f(first name`                | `fn f(first_name: Type`                 |
| `let a: my type`                 | `let a: MyType`                         |
| `struct my struct`               | `struct MyStruct {}`, on separate lines |

- To declare a struct or module without a body, type `;` instead of the spaces.
- To add a type to a variable, end its name with `is` and one space: `let user count is` becomes `let user_count: usize = `.

### Expand shorthands

Type a shorthand, followed by a space. Before typing the space, hover over the shorthand to see what it does.

| Where                | Shorthands                                                                                              |
| :------------------- | :------------------------------------------------------------------------------------------------------ |
| Top level            | `s` struct, `e` enum, `t` type, `i` impl, `u` use, `m` macro, `lc` const, `ls` static, `lsm` static mut |
| Before a function    | `f` fn. Add `p` pub, `c` const, `a` async, `u` unsafe or `x` extern before it, as in `paf`              |
| In a function        | `l` let, `lm` let mut, `p` println                                                                      |
| End of an `if` block | `else`, `elif`                                                                                          |
| Parameters           | `p` name and type, `rsp` `&self`, `rmsp` `&mut self`                                                    |
| Types                | `string` String, `vecof` Vec, `mapof` HashMap, `setof` HashSet                                          |
| Values               | `sof` string, `cof` character, `bsof` byte string, `bcof` byte character, `vecof` vec                   |
| Attributes           | `derive`, `mu` must_use, `il` inline, `prm` any other                                                   |

- Add `p` before a top-level shorthand to make it public, as in `ps` for `pub struct`.
- Add `.s` to a type or value to wrap it in a slice, or `.rs` for a reference to one: `u8.rs` becomes `&[u8]`.
- Type `if` and two spaces to add an `if` block.

### Extract a function

Type `x` and a name after an expression, followed by two spaces. The code is highlighted before it is extracted. This requires the [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer) extension. If the function cannot be extracted, a notification tells you why.

```rust
let total = price * qty x line total▮

// becomes, after typing two spaces
let total = line_total(price, qty)
```

The cursor moves to the new function, directly before `fn`, so that `p` makes it `pub`.

### Delete whole tokens

Backspace and Delete remove a keyword, symbol or literal at once, including a whole string. Names and comments are removed one character at a time. Deleting a bracket also removes its match and everything between them: `a(b, c)▮` becomes `a▮`.

### Undo a wrong guess

- After `;` or `.` does something you did not expect, type it again to restore the text and type the key as usual. After `.`, this inserts `..`.
- Undo reverts the whole change at once.
- With multiple cursors or a selection, keys are typed as usual.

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
