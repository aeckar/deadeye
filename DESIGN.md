# Design Decisions

Explains why this project is the way it is. For how the code is organized, see [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Alternatives Considered

This project began as a set of [HyperSnips](https://github.com/draivin/hsnips) snippets. As the set grew, shorthands expanded incorrectly and typing slowed down, until the approach eventually broke. The likely causes are inherent to how HyperSnips works:

- **No code structure:** Snippets match the text before the cursor, so each one must infer its context using regular expressions. Our shorthands depend on the enclosing scope, which text alone cannot reliably provide.
- **Cost per snippet:** Snippets are tested one after another on every keystroke, and each repeats the work of inferring its context. Here, tokens and scopes are derived once per edit and shared by every completion resolver.
- **Late expansion:** Snippets expand after the character is inserted, by deleting the shorthand and then inserting its replacement. Keys typed in the meantime may interfere. Here, keystrokes are intercepted, handled in order, and expanded in a single edit.

Tree-sitter and language servers were also considered as a replacement for the tokenizer and scope registry. Neither fits as well as a small engine of our own, for the following reasons:

- **Incomplete code:** Shorthands are typed mid-statement, so the code around them is rarely valid. Our scopes are found from nearby tokens and the scopes around them, so they can be recognized before the code is complete.
- **Expression-level scopes:** Completions depend on scopes such as `closureParams` and `matchArm`. The symbols reported by a language server typically stop at declarations.
- **Synchronous access:** Tokens and scopes can be read directly while handling a keystroke, instead of waiting for a response from another process.
- **Shallow context:** Completions only need to know the nearest few scopes, not the meaning of the entire program.

Costs are per keystroke in a Rust file of about 1,000 lines:

| Approach                                                  | Cost                 | Drawback                                                               |
| :-------------------------------------------------------- | :------------------- | :--------------------------------------------------------------------- |
| Current engine                                            | 2–5.5ms (measured)   | Languages must be described by hand                                    |
| [Tree-sitter](https://tree-sitter.github.io/tree-sitter/) | 0.5–2ms (estimate)   | Shorthands are invalid code, so errors appear where scopes are needed  |
| Language server (e.g. rust-analyzer)                      | 10–100ms+ (estimate) | Cannot intercept keystrokes, and results may arrive after the next one |

Tree-sitter would save a few milliseconds at most, and its syntax tree would still have to be mapped to our scopes. It is worth reconsidering if very large files become slow. A language server is only worthwhile for what cannot be derived from syntax, such as inferred types, and should then be queried on demand instead of on every keystroke.

## Operator Shorthands

Operators are typed as `z` followed by a letter, such as `za` for `+`. The letters are only mnemonics. They need not describe every use of a symbol, such as `&` in a reference.

- **Conflicts with names:** The shorthands may touch a name, so `pizza` becomes `piz +`. In 308,000 lines of the standard library and other crates, only about 1 in 4,000 words contains one of them after its first letter, mostly `specialization` and `unzip`. This is too rare to matter, and can be undone.
- **Exception for `iz`:** In conditions, about 1 in 80 words contains `iz`, mostly `size` and `usize`. It must therefore not touch a name, which also spares `quiz`. The other comparisons are as rare as the operators, so they have no such rule.
- **Strain on the left pinky:** On a QWERTY keyboard, `z` is typed with the left pinky, which may seem like a lot of work for one finger. However, the symbols already require it to hold Shift, so the shorthands do not add to it.

## Editor Support

This extension only targets VS Code, and the core engine is free to use types from its API. We have considered making the engine editor-agnostic, but have decided against it for now:

- **Existing reach:** Editors built on VS Code (e.g. Cursor, Windsurf, VSCodium) share most of its extension API, so they should largely be supported already.
- **Limits of other editors:** Completions and smart deletion must intercept keystrokes and edit the document. Not every editor permits this. For example, [Zed extensions](https://zed.dev/docs/extensions/developing-extensions) are written in Rust, and their [API](https://docs.rs/zed_extension_api/latest/zed_extension_api/trait.Extension.html) provides neither as of December 2026. An editor-agnostic engine would not change that.
- **Premature abstraction:** With only one editor to support, any common interface would simply mirror the VS Code API. What should be shared only becomes clear once there is a second editor to compare against.

### Considerations for a Fork

The engine depends on VS Code less than its imports suggest. Most of the work in supporting another editor would be in rewriting the services, which is necessary regardless of how the engine is written.

| Layer                                                | Dependency on VS Code                                                |
| :--------------------------------------------------- | :------------------------------------------------------------------- |
| Tokens, scopes, and target extraction                | Logging only                                                         |
| `Tape`, `DocumentInfo`, and completions              | Mostly simple types, such as `Position`, `Range`, and `TextDocument` |
| `services/` (except language info and interval tree) | Commands, events, edits, and UI                                      |

Should an editor-agnostic fork ever be made, consider the following:

- Confirm that the editor can intercept keystrokes and edit the document before anything else. Without both, only the static analysis is of use.
- Start with the tokenizer and scope registry. Both already run in plain Node.js when the `vscode` module is replaced by a stub that provides the logger.
- Replace the simple types with equivalents owned by the engine, and convert to those of the editor within services.
- Hover text is created as `MarkdownString` by completion registries, and `schema/completions.ts` displays a warning through `window`. Both should be moved behind services.

To keep this option open, parts of the engine are restricted in how they use the VS Code API. See [`ARCHITECTURE.md`](ARCHITECTURE.md#schema--language-configuration-schemas).
