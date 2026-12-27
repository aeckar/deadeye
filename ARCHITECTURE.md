# Architecture

Explains how the code is organized. For the reasoning behind major decisions, see [`DESIGN.md`](DESIGN.md).

## Overview

```mermaid
%%{init: {'flowchart': {'defaultRenderer': 'elk'}}}%%
graph TD
    %% Styling for dotted outline services
    classDef serviceStyle stroke-dasharray: 5 5;

    %% Top Level Subgraphs
    subgraph LanguageTargets["Language Targets"]
        LangInfoSvc["Language Info Service"]
    end

    subgraph StaticAnalysis["Static Analysis"]
        Text["Text"]
        Tokens["Token Array"]
        Scopes["Scope Interval Tree"]
        IntervalTreeSvc["Interval Tree Service"]
        IntervalTree["Interval Tree"]
        SyntaxConfig{{"Syntax Configuration"}}
        ScopeRegistry{{"Scope Registry"}}
    end

    subgraph DocumentState["Document State"]
        DocInfoSvc["Document Info Service"]
        DocInfo["Document Info"]
        DocInfoSvc --> DocInfo
    end

    %% Lower Flow Subgraphs
    subgraph EditorUI["Editor UI"]
        ScopeBreadcrumbsSvc["Scope Breadcrumbs Service"]
        ScopeExplorerSvc["Scope Explorer Service"]
        TokenExplorerSvc["Token Explorer Service"]

        ScopeBreadcrumbs(["Scope Breadcrumbs"])
        ScopeExplorer(["Scope Explorer"])
        TokenExplorer(["Token Explorer"])
    end

    subgraph InsertText["Insert Text"]
        TextInsertionSvc["Text Insertion Service"]
        InterceptKeystrokes(["Intercept Keystrokes"])
        CompletionContext["Completion Context"]
        CompletionRegistry{{"Completion Registry"}}
        Completion["Completion"]
        CompletionStrategy["Completion Strategy"]
        RunCompletion(["Run Completion"])

        TextInsertionSvc --> InterceptKeystrokes
        InterceptKeystrokes --> CompletionContext
    end

    subgraph DeleteText["Delete Text"]
        TextDeletionSvc["Text Deletion Service"]
        InterceptDeletions(["Intercept Deletions"])
        SmartDelete(["Smart Delete"])

        TextDeletionSvc --> InterceptDeletions
        InterceptDeletions --> SmartDelete
    end

    %% Dependencies from Language Targets
    LanguageTargets --> DocumentState
    LanguageTargets --> InsertText

    %% Internal Static Analysis Flow
    Text --> SyntaxConfig
    SyntaxConfig --> Tokens
    Tokens --> ScopeRegistry
    ScopeRegistry --> Scopes
    IntervalTreeSvc --> IntervalTree
    IntervalTree --> ScopeRegistry

    %% Flow between Analysis & State
    StaticAnalysis --> DocumentState
    DocInfo -.->|"Document Change?"| Text

    %% Event Dispatching from Document State
    DocumentState -.->|"Document Change?"| EditorUI
    DocumentState -.->|"Keystroke?"| InsertText
    DocumentState -.->|"Deletion?"| DeleteText

    %% UI Services Output
    ScopeBreadcrumbsSvc --> ScopeBreadcrumbs
    ScopeExplorerSvc --> ScopeExplorer
    TokenExplorerSvc --> TokenExplorer

    %% Completion Pipeline Flow
    CompletionContext --> CompletionRegistry
    CompletionRegistry -.->|"Success?"| Completion
    Completion --> CompletionStrategy
    CompletionStrategy -.->|"Triggered?"| RunCompletion

    %% Services with dotted outlines
    class IntervalTreeSvc,DocInfoSvc,ScopeBreadcrumbsSvc,ScopeExplorerSvc,TokenExplorerSvc,TextInsertionSvc,TextDeletionSvc,LangInfoSvc serviceStyle;
```

## `scope.ts` — Scope Span

Provides a simple data structure to denote a scope as the start and end indices of a substring.

This file is a common dependency to both the completion and scope registry schemas.

## `tape.ts` — Cursor

`Tape` is the most fundamental data structure used by this extension. It is a cursor over string, and provides many utilities for procedural parsing of substrings.

Unlike similar extensions, such as [HyperSnips](https://marketplace.visualstudio.com/items?itemName=draivin.hsnips), we rarely use regular expressions to parse documents. Through direct comparison, regex has been shown to be both slower and less capable. In contrast, `Tape` provides the ability to backtrack and perform recursive descent with minimal cost.

The downside of using a cursor is that parsing logic must largely be written by hand. Although parsing primitives are provided (e.g. `consume`, `seek`, `isAt`), combining them to recognize complex syntax must still be done by the user. In our experience, this is worth the performance gain, and it has made finding parsing logic errors much easier to find.

## `extension.ts` — Startup/Shutdown

The entry point, like for all other extensions, is the `activate` function. This function should have no other purpose than to activate all services and handle errors during activation.

```ts
function activate(context: ExtensionContext) {
    try {
        // activate services by passing context
        // log success
    } catch (e) {
        // handle and log fatal errors during activation
    }
}
```

The exit point, `deactivate`, should serve no other purpose than to log successful deactivation. Since the extension lives entirely within the VS Code runtime, no deactivation logic is necessary.

```ts
function deactivate() {
    // log success
}
```

## `schema/` — Language Configuration Schemas

Three configuration schemas are implemented, each providing information about a document depending on the language it is written in. Each comprises of a variety of classes and utilities that perform related functions. They each provide robust configurations for declaring how a language should behave.

Syntax configurations defined in `syntax.ts`, permits declaring what tokens exist within a language. This enables the integrated lexer to tokenize any document in that language. Tokens can be any of the following: string, keyword (whole string), regex, matcher on `Tape`.

Scope registries are defined in `scopes.ts`, permits declaring what scopes exist within a language.
This enables contextual decision-making as to whether a completion can fire or not.

At most one scope can begin at each token. If several match, the one declared first is used and the others are silently ignored. To keep declaration order from mattering, scopes that share a marker must exclude each other through their predicates:

```ts
matchArm: {
    require: [
        either('FAT_ARROW'),
        eitherOpen('match'),
        noneParent('macroRules'), // matched by `macroArm`
    ],
    // ...
},
macroArm: {
    require: [either('FAT_ARROW'), eitherParent('macroRules')],
    // ...
},
```

For Rust, this is enforced by a test in `scopes.test.ts`, which fails if two scopes match the same token. When adding a scope, also add its syntax to the constructs in that test.

Start each `require` list with `either`. Scopes are looked up by the tokens given to it, so one without it is checked at every token, which is slower.

Completion registries are defined in `completions.ts`, permits declaring what completions should be available on every keystroke, given the tokens and scopes found for the document in the context passed to each completion resolver.

A completion may also declare an `action`, which requests an edit from another extension, such as extracting a function using rust-analyzer. Resolvers only describe the action, since it is applied by `TextInsertionService`. If that fails, the shorthand is kept, and a notification names the most likely cause.

Languages may also declare **key rules**, defined in `key_edits.ts`, which change what a key does: breaking a line that becomes too long, ending a statement, or adding spaces around a symbol. Each rule is a function from the context of the key to the edits to be made before it is inserted, if any. Rules are applied in order, each to the result of the last. Like completion resolvers, they only describe the edits, which are applied by `TextInsertionService`. The rules in `utils/bracket_keys.ts` come last, and apply to every language.

Rules that several languages may need are functions in `utils/` that take a configuration, and return the rule for one language. All of them expect a `Grammar`, defined in `grammar.ts`, which specifies the role of each kind of token in expressions.

- `call_keys.ts`: Moves `.` past the closing bracket if an item cannot begin with it.
- `list_keys.ts`: Begins the next item of a list, or leaves it.
- `symbol_keys.ts`: Adds spaces around symbols.

These should not depend on tokens, scopes, or formatting that only one language has. If a language has exceptions, it should handle them in its own rule first, as `break_line.ts` does for lists in Rust.

Rules should follow the formatter of the language, so that formatting the file afterward changes as little as possible. The maximum length of a line is found by `LineLimitService`, from the configuration file of the formatter or else the first of `editor.rulers`. If a rule may guess wrong, its edit should be revertible by typing the same key again.

```mermaid
%%{init: {'flowchart': {'defaultRenderer': 'elk'}}}%%
graph TD
    SyntaxConfig{{"Syntax Configuration"}} --> ScopeRegistry{{"Scope Registry"}}
    SyntaxConfig --> CompletionRegistry{{"Completion Registry"}}
    ScopeRegistry --> CompletionRegistry
```

The tokenizer, scope registry, and language targets should not use commands, events, edits, or UI from the VS Code API. These belong in services. See [Editor Support](DESIGN.md#editor-support) for the reasoning.

## `services/` — Services

**Services** are classes that implement the singleton pattern through their static instance. All services provide a `start` function, declare a private constructor, and contain no functions returning an instance of that class. After `start` is called, a feature is added to the editor environment for as long as the extension is active. Services have no public properties.

```ts
class BasicService {
    private static isActive = false
    // No public properties

    private constructor() {}

    static start(ctx: ExtensionContext) {
        if (this.isActive) {
            return
        }
        this.isActive = true // Guard must precede other service dependencies!
        // Initialization logic, such as pushing subscriptions
    }
}
```

`start` is `async`, and can expect either no arguments or a single `vscode.ExtensionContext`. The only time that the initializer should be called is once within `activate`.

Although all services are initialized at extension activation, some services may depend on other services. Therefore, `start` for any immediate dependencies should be called in a service's own initializer. Because multiple instances of the same dependency may exist, `start` is made to be idempotent.

```ts
    // text_insertion_service.ts
    static async start(ctx: ExtensionContext) {
        if (this.isActive) {
            return
        }
        await DocumentInfoService.start(ctx)
        await LanguageInfoService.start()
        // ...
    }
```

Service classes can also contain static mutable fields to be used by the various static utility functions provided by that service. Though it is tempting to declare a common service `interface`, static object are not permitted to extend interfaces. Therefore, compliance to the service pattern cannot be strictly enforced without transferring responsibility to a class instance. To make things simple, we have decided not to pursue this pattern.

Files declaring services end in `_service.ts` to explicitly differentiate some from the objects they manipulate. The service class declared in each of these files is the default export. These files may also contain utilities and other classes that are tightly coupled to the service (e.g. `IntervalTree` for `IntervalTreeService`).

## `test/` — Unit Tests

The testing suite relies on VS Code's extension testing runner (`@vscode/test-electron`) to execute tests inside an actual instance of the editor environment.

Unit tests are dispatched and synced using [Mocha](https://mochajs.org/).

- `runTests.ts`: Initializes Mocha and reads every `.test.ts` file in `test/` and its subdirectories before delegating to the test runner.

Tests are organized by language, then by subject.

- `test/` (top level): tests that involve more than one language or the editor itself.
    - `editing.test.ts`: Typing and deletion in an actual editor. Reserved for behavior that depends on VS Code, since it is slow.
    - `bracket_keys.test.ts`: Rules for brackets, which apply to every language.
    - `shared_keys.test.ts`: Rules shared between languages, applied to one other than Rust.
    - `type_keys.ts`: Simulates typing with every rule, without opening an editor.
- `test/<lang>/`: tests for one language, named after the file they cover in `lang/<lang>/`.
    - `syntax.test.ts`: Tokens produced by `syntax.ts`.
    - `scopes.test.ts`: Scopes produced by `scopes.ts`.
    - `completions.test.ts`: Completions resolved from `completions.ts`, against documents that are never opened.
    - `break_line.test.ts`: Lines broken by `break_line.ts`, compared to the output of Rustfmt.
    - `end_statement.test.ts`: Statements ended by `end_statement.ts`.
    - `spacing.test.ts`: Spaces added by `spacing.ts`.
    - `extract_target.test.ts`: Targets extracted by `extract_target.ts`.
    - `extract_function.test.ts`: Commands chosen by `extract_function.ts`.

When writing unit tests, favor testing `Tape` parsing logic and scope resolution over simulating user input streams, since unit-level cursor assertions execute significantly faster and yield clearer stack traces.

## `lang/` — Language Targets

Declares the completion registry, `Language`, and scope registry for each supported language, organized by their [identifier](https://code.visualstudio.com/docs/languages/identifiers). These are top-level objects declared by configuring an instance for each configuration schema.

This directory may contain domain-specific utilities to be used by any of the three schema implementations.

In Rust, separate words are combined into a name wherever one can be used. Words that begin another completion, such as `x` in `a + b x my sum`, must be listed in `prefixes.ts` to be excluded.

## `utils/` — Domain-Agnostic Utilities

Contains many small, domain-agnostic utilities.
