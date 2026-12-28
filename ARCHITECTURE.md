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

### Code Actions

A completion may also declare an `action`, which requests an edit from another extension, such as extracting a function using rust-analyzer. Resolvers only describe the action, which is applied by `TextInsertionService`:

1. Check that the extension in `extensionId` is running. If not, nothing is changed.
2. Replace the shorthand with the snippet, which may be empty.
3. Request the code actions of the given `kind`, and run the command that `resolver` chooses.
4. Rename the symbol at the cursor to `name`, if given.
5. Apply the edits returned by `finish`, if given, which corrects the result and moves the cursor.

If step 3 fails, the shorthand is restored. Whenever a completion is not applied, a notification names the most likely cause, and its trigger is typed as usual. Failures in the last two steps are only logged, since the code action was already applied.

### Dependencies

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

### Text Insertion

`TextInsertionService` handles one key at a time, in the order they were typed (`task_queue.ts`, which `TextDeletionService` shares, so typed keys and deletions stay in order), since the document is outdated until the edit made by the last key is applied. For each key:

1. If it triggers the pending completion, the completion is applied and the key is not inserted.
2. Completions are resolved as if the key were already inserted. The first match becomes the pending completion, and its target is highlighted.
3. The key is inserted by VS Code. If the match has no trigger, it is applied right away.

A completion usually replaces its target with a snippet. One that changes several places at once, such as those for `;` and `,`, sets `edit` instead: a `CursorEdit`, holding the replacements and where they leave the cursor. It is applied as one undo step, and can be built with `EditBuilder` (`utils/edits.ts`).

A match without a trigger may set `consumesKey`, in which case it is applied in place of step 3, and its target refers to the document as it was before the key. The key is only inserted if this fails. This is needed when VS Code would insert more than the key, such as by closing a bracket.

Step 2 is skipped unless the key is a single character, including emojis, and there is one cursor without a selection. Since the first match wins, a completion that matches almost anything must be declared last.

## `test/` — Unit Tests

The testing suite relies on VS Code's extension testing runner (`@vscode/test-electron`) to execute tests inside an actual instance of the editor environment.

Unit tests are dispatched and synced using [Mocha](https://mochajs.org/).

- `runTests.ts`: Initializes Mocha and reads every `.test.ts` file in `test/` and its subdirectories before delegating to the test runner.

Tests are organized by language, then by subject.

- `test/` (top level): tests that involve more than one language or the editor itself.
    - `editing.test.ts`: Typing and deletion in an actual editor. Reserved for behavior that depends on VS Code, since it is slow.
- `test/<lang>/`: tests for one language, named after the file they cover in `lang/<lang>/` or its `utils/`.
    - `syntax.test.ts`: Tokens produced by `syntax.ts`.
    - `scopes.test.ts`: Scopes produced by `scopes.ts`.
    - `completions.test.ts`: Completions resolved from `completions.ts`, against documents that are never opened.
    - `extract_target.test.ts`: Targets extracted by `extract_target.ts`.
    - `extract_function.test.ts`: Commands chosen by `extract_function.ts`, and corrections to their result.
    - `finish_statement.test.ts`, `finish_item.test.ts`: Results of typing `;` and `,`, using the helpers in `typing.ts`.

When writing unit tests, favor testing `Tape` parsing logic and scope resolution over simulating user input streams, since unit-level cursor assertions execute significantly faster and yield clearer stack traces.

## `lang/` — Language Targets

Declares the completion registry, `Language`, and scope registry for each supported language, organized by their [identifier](https://code.visualstudio.com/docs/languages/identifiers). These are top-level objects declared by configuring an instance for each configuration schema.

Each language may have a `utils/` folder of domain-specific utilities to be used by any of the three schema implementations.

For Rust, the files are:

| Files                                                                 | Purpose                                                       |
| :-------------------------------------------------------------------- | :------------------------------------------------------------ |
| `syntax.ts`, `scopes.ts`, `completions.ts`                            | Configurations for each schema                                |
| `utils/match_header.ts`, `utils/match_name.ts`, `utils/infer_type.ts` | Matching of function headers, names and types                 |
| `utils/extract_target.ts`                                             | The expression before a postfix completion                    |
| `utils/extract_function.ts`                                           | Function extraction, and everything specific to rust-analyzer |
| `utils/finish_statement.ts`                                           | What `;` does to the statement around the cursor              |
| `utils/finish_item.ts`                                                | What `,` does in a list                                       |
| `utils/code_view.ts`                                                  | Where statements and brackets begin and end, for `;` and `,`  |
| `utils/prefixes.ts`                                                   | Words that begin a completion                                 |

Separate words are combined into a name wherever one can be used. Words that begin another completion, such as `x` in `a + b x my sum`, must be listed in `prefixes.ts` to be excluded.

## `utils/` — Domain-Agnostic Utilities

Contains many small, domain-agnostic utilities.
