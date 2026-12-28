import rustScopes from '@/lang/rust/scopes'
import {
    extractableRange,
    extractFunctionAction,
    functionNameBefore,
} from '@/lang/rust/utils/extract_function'
import { extractRustTargetReversed, OPERAND_KINDS } from '@/lang/rust/utils/extract_target'
import { finishItem } from '@/lang/rust/utils/finish_item'
import { finishStatement, skipSpace } from '@/lang/rust/utils/finish_statement'
import { matchHeader } from '@/lang/rust/utils/match_header'
import { matchName, matchItemName, matchWords } from '@/lang/rust/utils/match_name'
import { Completion, CompletionContext, CompletionRegistry, CursorEdit } from '@/schema/completions'
import { ScopeKind } from '@/schema/scopes'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import Tape from '@/tape'
import { isDigit } from '@/utils/char_type'
import { ENDS_IN_SPACE } from '@/utils/constants'
import { md } from '@/utils/diagnostics'
import { reverse } from '@/utils/strings'
import { rangeBefore } from '@/utils/vscode'
import { Range } from 'vscode'

// optimizing docs should add proper punctation, capitalization
// toggle mode for automatic tab-out by delimiter
// shortcut for auto-append semi and commas to all lines within range??
// no, have them complete instead
// { before / } after identifier inserts space
// language idea: imports with clashing names is ok as long as signature is different
// language idea over ts/s: unique keys :)

// Elements with no identation from start of line need not have their scope checked,
// as we can assume they are top-level

// lifetimes(flags) {
//     return (
//         [...flags.toLowerCase()].find(ch => ch >= 'a' && ch <= 'd') ??
//         ''
//     );
// },

// pcrate psuper pself
// defer (pub in ..)

// reprc reprt reprp repraN
// function signature
// use specials

// are all triggered by space

// need both raw and regex's for most robust archiecture
// use space instead of \s

//inlinefn
//mustusefn
//testfn
//cfgfn
//allowfn denyfn
//docfn
//coldfn
// ...
//check from available proc-macros
//reprc -> repr(C)
//repru8, ... -> repr(u8)
//

// derive basic
// derive value type

// .<space> => :: after capitalized target or builtin-type or ')'

//step 1: match to completion
// step 2: if trigger is next change, execute stored --completionotherwise, toss

//todo maybe highlight code examples in docs (or maybe just $0...)
// todo highlight and color and underline completions/chords ready to be triggered

// todo
//      completions -> shorthands
//      chords -> chords
//      actions -> motions

// for ambigous min-lb expressions, just give a number

// common attribute options

// smart attributes: link() cfg() `no mangle`

// top-level function

// top-level element marker with implied visibility
// (tape, cursor) => {
//     let item: string = rust.nonPubItems[line.get()];
// },

// space-space or ; or jj or ff are all valid triggers
// remember: character index of 0 means BEFORE 0th character

// documentation format: short explain, example, specifics, reference labels
// append links to non-trivial concepts
// basic forms only if multiple forms

// todo typing c in extern "" completes, sends cursor to next pos
// todo worry about partial constructs later, might not even be an issue for all i know
// todo come back to these when expression-level scopes finished

// HOT COMPLETIONS
// `:.* string(?=>[,)])` -> `:.* String(?=>[,)])`
// `string::` -> `String::` IMPORTANT: run at same time as `::` completion
// `c` -> `C` for `extern "C"`

//`,` -> `, `
// `efn` -> extern fm   // check is modification of valid fn signature
// gfn -> add <> after fn id

//todo dont use insta completions in impl blocks, allow for intellisense
/*
␣ ;

⎵ ;

grey squiggly when left of scope marker to show help
*/

// todo on `return`, `break`, or `continue` completion,
// move cursor to next line out of close bracket
// todo auto-wrap long method chains / `.[ENTER]` -> `<nl><indent + 1>.|`
// todo disable completions in comments EXCEPT in fenced code blocks
// todo completions should typically be >1 char to not conflict with single-letter vars,
//  except outside of fn scope

// todo group completions by trigger at init time

// todo convert all completionSingle's to families

//todo api for conflict resolution (byte --> u8 | Byte ?)
//todo `is` as : is okay because is_ should assume only ever exist at start of identifier
//todo default to unsigned
//todo `let next int as int be` --> `let next_int: u32 = `
//todo autocorrect keywords according to context
//todo Realistically, you won't annotate a type on the next line. so by-line limitation is okay

// todo dont hassle over rule starts when collecting ID chunks, not worth it
//todo cursor in word + tab = indent line (should alr exist but alright)
//todo vecof id one, id two,
//todo configuration for type preferences, also docs for thee

/** Scopes that only contain a type. */
const TYPE_SCOPES = [
    'typeAnno',
    'returnType',
    'typeArgs',
    'fnTypeArgs',
    'typeAlias',
    'structTuple',
    'enumEntryTuple',
    'implTarget',
] as const

/** Tokens that a complete type may end with. */
const TYPE_END_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'ID',
    'RAW_IDENT',
    'META_ID',
    'SELF_TY',
    'CLOSE_PAREN',
    'CLOSE_BRAC',
    'CLOSE_ANGLE',
    'SHR',
])

/** Scopes that an expression can be written directly inside of. */
const EXPR_SCOPES = [
    'fn',
    'closure',
    'assignment',
    'structAssignment',
    'conditional',
    'else',
    'loop',
    'whileLoop',
    'forLoop',
    'match',
    'matchArm',
    'asyncBlock',
    'constBlock',
    'unsafeBlock',
    'declMacro',
    'macroArm',
] as const

/** Every form is two characters long, so that a single lookup is enough. */
const OPERATORS: Readonly<Record<string, string>> = {
    za: '+',
    zs: '-',
    zd: '/',
    zm: '*',
    zr: '%',
    zx: '^',
    zu: '|',
    zi: '&',
    '|u': '||', // `zuu`, since `zu` was already replaced
    '&i': '&&', // `zii`
}

/** Every form contains a single `i`, which it begins with. */
const COMPARISONS: Readonly<Record<string, string>> = {
    iz: '== 0',
    inz: '!= 0',
    ino: '== -1',
    inno: '!= -1',
}

/** A character or byte character literal up to the cursor, capturing what is between the quotes. */
const CHAR_LITERAL_BEFORE = /(?<!\p{XID_Continue})b?'((?:\\.?)?[^'\\]*)$/u

/** The contents of a character literal once nothing is missing from them. */
const COMPLETE_CHAR = /^(?:[^\\\r\n]|\\(?:[^xu]|x..|u\{.{6}\}))$/u

const rustCompletions = CompletionRegistry.newInstance<ScopeKind<typeof rustScopes>>(
    {
        docs: md`
            Moves the cursor out of a character or byte character literal once it is complete.

            In \`''\`, typing \`a\` gives \`'a'\` with the cursor after it.

            An escape is complete after \`\\n\` and alike, or \`\\x41\`. Typing \`\\u\` adds \`{}\`, which is left
            by typing \`;\` or \`}\`, or a sixth digit.

            Typing a closing quote that is already there steps over it.

            Undoing restores the literal as it was before the last key, with the cursor inside it.
            After typing \`a\`, this is \`''\` without the \`a\`. This is intended.

            Applied immediately.
        `,
        minLookbehind: 1,
        trigger: '',
        resolver(ctx) {
            return leaveCharLiteral(ctx)
        },
    },
    {
        docs: md`
            Finishes the code at the cursor, and moves on to what is written next.

            Separate words before the cursor are always combined into a name.

            \`fn my name;\` → \`fn my_name(/* stop here */)\`

            \`fn f(a: u8;)\` → \`fn f(a: u8) -> /* stop here */\`

            \`fn f() -> u8;\` → \`fn f() -> u8 { /* stop here */ }\`

            A part that is left empty is removed, such as the arrow if there is no return type.

            Statements are ended from anywhere inside of them, and the cursor moves to a new line. If
            the statement returns from its block, the cursor moves after the block instead.

            Declarations are ended if they are valid without a block, such as \`struct A;\`. Otherwise,
            a block is added.

            A space typed after one that this added is ignored.

            Applied immediately.

            **Constraints:**

            - Not in a string, comment or the definition of a macro
            - No missing brackets
        `,
        minLookbehind: 1,
        trigger: '',
        resolver(ctx) {
            if (ctx.keyIn === ';') {
                return replaceKey(ctx, finishStatement(ctx))
            }
            return ctx.keyIn === ' ' ? replaceKey(ctx, skipSpace(ctx)) : undefined
        },
    },
    {
        docs: md`
            Adds a comma after the current item of the nearest list, and moves the cursor there.

            \`[foo(a,)]\` → \`[foo(a, /* stop here */)]\`

            \`[a + (b * c,)]\` → \`[a + (b * c), /* stop here */]\`

            Lists are arguments, parameters, type arguments, tuples, arrays, fields, variants, imports and
            the arms of a \`match\`.

            Applied immediately.

            **Constraints:**

            - Not in a string, comment or the definition of a macro
            - Not already at the end of the item, where it is typed as usual
        `,
        minLookbehind: 1,
        trigger: '',
        resolver(ctx) {
            return ctx.keyIn === ',' ? replaceKey(ctx, finishItem(ctx)) : undefined
        },
    },
    {
        docs: md`
            Formats a name written as separate words, and begins a type annotation or assignment.

            \`let my var  \` → \`let my_var = \`

            \`let a  \` → \`let a = \`

            \`const max size  \` → \`const MAX_SIZE: usize\`

            \`fn f(first name  \` → \`fn f(first_name: /* stop here */\`

            Triggered by a second space, since words are separated by spaces.

            To always add a type, end the name with \`is\`, which can also follow a single word
            and only needs a single space: \`let total is \` → \`let total: /* stop here */\`.

            If the type cannot be inferred from the name, the cursor stops there. After writing it,
            type \`is\` to begin the assignment.

            **Constraints:**

            - One of the following:
                - After \`let\`, \`const\` or \`static\`
                - Nearest scope is \`fnParams\`, \`closureParams\`, \`struct\` or \`enumEntryStruct\`
            - Two or more words, unless followed by \`is\` or after \`let\`, \`const\` or \`static\`
        `,
        minLookbehind: 'a b '.length,
        trigger: ' ',
        resolver(ctx) {
            const found = matchName(ctx)
            if (!found) {
                return undefined
            }
            const { name, type, length, isBinding, needsType, isTyped } = found
            const right = ctx.right().rest()
            const next = right.trimStart()[0]
            if (isTyped && next === ':') {
                return undefined
            }
            let snippet = name
            const hasType = next !== ':' && (isTyped || needsType || !isBinding)
            if (hasType && type === null) {
                snippet += right[0] === '=' ? ': $0 ' : ': '
            } else if (hasType) {
                // the value is begun by typing `is`, once the type is accepted
                snippet += `: \${1:${type}}${right[0] === '=' ? ' ' : ''}`
            } else if (isBinding && next !== ':') {
                // may be used to format the name of an existing variable
                if (next !== '=') {
                    snippet += ' = '
                } else if (right[0] === next) {
                    snippet += ' '
                }
            }
            return Completion.newInstance({
                preview: md`Insert \`${snippet}\`.`,
                target: rangeBefore(ctx.cursor, length),
                snippet,
            })
        },
    },
    {
        docs: md`
            Begins an assignment after a type annotation.

            \`const A: u8 is\` → \`const A: u8 = \`

            \`const A: [u8; 7]is\` → \`const A: [u8; 7] = \`

            Applied immediately.

            **Constraints:**

            - Not directly after a letter, digit or \`_\`
            - After the complete type of a \`let\`, \`const\` or \`static\`, so that \`&isize\` can be typed
            - Last word in the statement or line
        `,
        minLookbehind: 'is'.length,
        trigger: '',
        resolver(ctx) {
            if (
                !ctx.isNearestScope('typeAnno') ||
                !ctx.inScope(['binding', 'constBinding']) ||
                ctx.inScope(['fnParams', 'closureParams']) ||
                !/\S\s*is$/.test(ctx.left().rest()) || // the type is in the same line
                !/^\s*(?:[;}]|$)/.test(ctx.right().rest())
            ) {
                return undefined
            }
            const { document, tokens } = ctx.docInfo
            const begin = document.offsetAt(ctx.cursor.translate(0, -'is'.length))
            const idx = Token.findNearest(tokens, begin, 'right')
            const prev = tokens[idx - 1]
            // no token begins here if inside of a comment, or a longer word such as `This`
            if (tokens[idx]?.begin !== begin || !prev || !TYPE_END_KINDS.has(prev.kind)) {
                return undefined
            }
            return Completion.newInstance({
                preview: md`
Insert \`=\`.
                `,
                target: rangeBefore(ctx.cursor, 'is'.length),
                snippet: prev.end === begin ? ' = ' : '= ',
            })
        },
    },
    {
        docs: md`
            Inserts an operator.

            \`a za\` → \`a +\`

            | Shorthand | Expansion |
            | :-------- | :-------- |
            | za        | \`+\`       |
            | zs        | \`-\`       |
            | zd        | \`/\`       |
            | zm        | \`*\`       |
            | zr        | \`%\`       |
            | zx        | \`^\`       |
            | zu        | \`\\       | \`   |
            | zi        | \`&\`       |
            | zuu       | \`\\       | \\  | \`   |
            | zii       | \`&&\`      |

            Applied immediately. The last two add to the operator that is already there.

            **Constraints:**

            - After a name, number, \`?\` or closing bracket, which it may touch
            - Nearest scope contains expressions

            Names such as \`pizza\` and \`unzip\` are also replaced, but are too rare in real code
            to matter. Undo to restore them.
        `,
        minLookbehind: 'za'.length,
        trigger: '',
        resolver(ctx) {
            const operator = OPERATORS[ctx.left().rest().slice(-2)]
            if (operator === undefined || !ctx.isNearestScope(EXPR_SCOPES)) {
                return undefined
            }
            return insertOperator(ctx, 2, operator)
        },
    },
    {
        docs: md`
            Compares with zero or negative one.

            \`if a iz\` → \`if a == 0\`

            | Shorthand | Mnemonic                                        | Expansion |
            | :-------- | :---------------------------------------------- | :-------- |
            | iz        | <u>i</u>s <u>z</u>ero                           | \`== 0\`    |
            | inz       | <u>i</u>s <u>n</u>ot <u>z</u>ero                | \`!= 0\`    |
            | ino       | <u>i</u>s <u>n</u>egative <u>o</u>ne            | \`== -1\`   |
            | inno      | <u>i</u>s <u>n</u>ot <u>n</u>egative <u>o</u>ne | \`!= -1\`   |

            Applied immediately.

            **Constraints:**

            - In the condition of an \`if\` or \`while\`, including match guards
            - After a name, number, \`?\` or closing bracket, which it may touch
            - For \`iz\`, not directly after a name, so that \`size\` and \`quiz\` can be typed
        `,
        minLookbehind: 'iz'.length,
        trigger: '',
        resolver(ctx) {
            const left = ctx.left().rest()
            const form = left.slice(left.lastIndexOf('i'))
            if (!Object.hasOwn(COMPARISONS, form)) {
                return undefined
            }
            const { document, tokens } = ctx.docInfo
            const begin = document.offsetAt(ctx.cursor.translate(0, -form.length))
            const idx = Token.findNearest(tokens, begin, 'right')
            if ((form === 'iz' && tokens[idx].begin !== begin) || !isInCondition(tokens, idx)) {
                return undefined
            }
            return insertOperator(ctx, form.length, COMPARISONS[form])
        },
    },
    {
        docs: md`
            Formats the name of a type or module written as separate words, and begins its body.

            \`struct my struct  \` → \`struct MyStruct { /* stop here */ }\`

            \`mod my mod  \` → \`mod my_mod { /* stop here */ }\`

            Triggered by a second space, since words are separated by spaces.

            To declare an item without a body, type \`;\` instead.

            **Constraints:**

            - After \`struct\`, \`enum\`, \`union\`, \`trait\` or \`mod\`, which may follow \`pub\`
            - Nothing else in line
        `,
        minLookbehind: 'mod a '.length,
        trigger: ' ',
        resolver(ctx) {
            const left = ctx.left().rest()
            const found = ENDS_IN_SPACE.test(left) ? matchItemName(left) : undefined
            if (!found || ctx.right().rest().trim() !== '' || ctx.inScope('macroRules')) {
                return undefined
            }
            const { document, tokens } = ctx.docInfo
            const lineBegin = document.offsetAt(ctx.cursor.with({ character: 0 }))
            const begin = lineBegin + left.length - left.trimStart().length
            if (tokens[Token.findNearest(tokens, begin, 'right')]?.begin !== begin) {
                return undefined // inside of a comment or string
            }
            const snippet = `${found.name} {\n\t$0\n}`
            return Completion.newInstance({
                preview: md`Insert \`${found.name} {}\`.`,
                target: rangeBefore(ctx.cursor, found.length),
                snippet,
            })
        },
    },
    {
        docs: md`
            Declares a function.

            \`pxf \` → \`pub extern "/* placeholder */" fn \`

            | Flag | Expansion                         |
            | :--- | :-------------------------------- |
            | p    | <u>p</u>ub                        |
            | c    | <u>c</u>onst                      |
            | a    | <u>a</u>sync                      |
            | u    | <u>u</u>nsafe                     |
            | x    | e<u>x</u>tern "/_ placeholder _/" |

            Modifiers that are already written are kept, and all are put in canonical order
            (\`pub\` → \`const\`/\`async\` → \`unsafe\` → \`extern\`).

            **Basic form/Terminator:** \`f\`

            **Constraints:**

            - Nearest scope is \`impl\`, \`mod\` or \`trait\`, or in top-level scope
            - Only modifiers before it in line
            - \`c\` and \`a\` are not combined, since \`const async fn\` is not valid Rust
        `,
        minLookbehind: 'f'.length,
        trigger: ' ',
        resolver(ctx) {
            return /^fn\b/.test(ctx.right().rest()) ? undefined : completeHeader(ctx)
        },
    },
    {
        docs: md`
            Adds a modifier to a function.

            \`c/* start here */fn\` → \`const /* stop here */fn\`

            | Flag | Expansion                         |
            | :--- | :-------------------------------- |
            | p    | <u>p</u>ub                        |
            | c    | <u>c</u>onst                      |
            | a    | <u>a</u>sync                      |
            | u    | <u>u</u>nsafe                     |
            | x    | e<u>x</u>tern "/_ placeholder _/" |

            Modifiers that are already written are kept, and all are put in canonical order
            (\`pub\` → \`const\`/\`async\` → \`unsafe\` → \`extern\`).

            Applied immediately, so multiple modifiers can be added by typing one flag after another.

            **Constraints:**

            - Directly before \`fn\`
            - Nearest scope is \`impl\`, \`mod\` or \`trait\`, or in top-level scope
            - Only modifiers before it in line
            - \`c\` and \`a\` are not combined, since \`const async fn\` is not valid Rust
        `,
        minLookbehind: 'p'.length,
        trigger: '',
        resolver(ctx) {
            return /^fn\b/.test(ctx.right().rest()) ? completeHeader(ctx) : undefined
        },
    },
    {
        // Would consider changing this to `i`, but would clash with iterator variables
        docs: md`
            Inserts an if-statement.

            \`if  \` → \`if /* stop here */ {}\`

            Applied as soon as a second space is typed, so that a single one can still be used
            to write the condition by hand.

            **Constraints:**

            - Whole word
            - Last word in line, except for closing brackets
            - Nearest scope is not \`match\`, where \`if\` begins a guard
        `,
        minLookbehind: 'if  '.length,
        trigger: '',
        resolver(ctx) {
            if (!/(?:^|[^\p{XID_Continue}])if {2}$/u.test(ctx.left().rest())) {
                return undefined
            }
            const tape = ctx.left().reversed()
            tape.pos += 'if  '.length
            const { document, tokens } = ctx.docInfo
            const begin = document.offsetAt(ctx.cursor.translate(0, -tape.pos))
            const tok = tokens[Token.findNearest(tokens, begin, 'right')]
            if (
                tok?.kind !== 'IF' ||
                tok.begin !== begin || // inside of a comment or string
                ctx.isNearestScope('match') ||
                !/^[\s)\]};,]*$/.test(ctx.right().rest())
            ) {
                return undefined
            }
            return Completion.newInstance({
                preview: md`
Insert \`if\` block, then move to conditional.
                `,
                target: rangeBefore(ctx.cursor, 'if  '.length),
                snippet: 'if $0 {}',
            })
        },
    },
    {
        docs: md`
            Declares a variable.

            \`lm \` → \`let mut \`

            **Basic form:** \`l\`

            **Suffixes:**

            - \`m\`: Declare as mutable

            **Constraints:**

            - Nearest scope is \`fn\` or \`declMacro\`, or none if indented
            - Only word in line
        `,
        minLookbehind: 'l'.length,
        trigger: ' ',
        resolver(ctx) {
            if (!ctx.isNearestScope(['fn', 'declMacro']) && ctx.nearestScope) {
                return undefined
            }
            const tape = ctx.left()
            const indent = tape.consumeWs()
            if (!ctx.nearestScope && indent === '') {
                // if indented, is likely in a function that is not closed yet, which has no scope
                return undefined
            }
            if (tape.consumeAt('l') === '') {
                return undefined
            }
            const mut = tape.consumeAt('m') !== '' ? ' mut' : ''
            if (!tape.isExhausted()) {
                // ensure first in line
                return undefined
            }
            const expansion = 'let' + mut
            return Completion.newInstance({
                preview: md`Insert \`${expansion}\`.`,
                target: rangeBefore(ctx.cursor, mut !== '' ? 'lm'.length : 'l'.length),
                snippet: expansion + ' ',
            })
        },
    },
    {
        docs: md`
            Inserts an \`else\` block or \`else if\` block after the enclosing \`if\` statement.

            ~~~
            if a {
                ...
                elif//← press trigger to expand!
            }
            ~~~

            →

            ~~~
            if a {
                ...
            } else if /* stop here */ {
            }
            ~~~

            **Basic forms:** \`else\`, \`elif\`

            **Constraints:**

            - Nearest scope is the block of an \`if\` or \`else if\`
            - Only word in line, and last in the block
            - For \`else\`, not directly after another block, which it could belong to
        `,
        minLookbehind: 'else'.length,
        trigger: ' ',
        resolver(ctx) {
            const form = ctx.left().rest().trim()
            const scope = ctx.nearestScope
            if ((form !== 'else' && form !== 'elif') || !scope) {
                return undefined
            }
            const { document, text, tokens, context } = ctx.docInfo
            const isElseIf = scope.kind === 'else' && tokens[scope.markerIdx + 1]?.kind === 'IF'
            if ((scope.kind !== 'conditional' && !isElseIf) || text[scope.end] !== '}') {
                return undefined
            }
            const end = document.offsetAt(ctx.cursor.translate(0, -1)) // excludes key-in
            const rest = text.slice(end, scope.end)
            const outer = rest.slice(rest.lastIndexOf('\n') + 1)
            if (rest.trim() !== '' || !rest.includes('\n')) {
                return undefined
            }
            if (form === 'else') {
                const begin = end - 'els'.length
                const before = tokens[Token.findNearest(tokens, begin, 'left') - 1]
                const after = tokens.find(e => e.begin > scope.end)
                if (before?.kind === 'CLOSE_CURLY' || after?.kind === 'ELSE') {
                    return undefined
                }
            }
            const [header, body] = form === 'else' ? ['else', '$0'] : ['else if $0', '']
            return Completion.newInstance({
                preview: md`Insert \`${form}\` block after current \`if\` block, then move there.`,
                // begins at the margin, so that the snippet is not indented any further
                target: new Range(ctx.cursor.with({ character: 0 }), context.pos(scope.end + 1)),
                snippet: `${outer}} ${header} {\n${outer}\t${body}\n${outer}}`,
            })
        },
    },
    {
        docs: md`
            Inserts a top-level element marker.

            \`ps \` → \`pub struct \`

            Elements can be made public by prefixing the completion with \`p\`.
            Macros with \`p\` are declared as \`#[macro_export]\`, and are hoisted
            to the top-level scope of the parent crate. \`impl\` cannot be made public.

            | Basic Form/Terminator | Expansion    |
            | :-------------------- | :----------- |
            | i                     | impl         |
            | t                     | type         |
            | lc                    | const        |
            | ls                    | static       |
            | lsm                   | static mut   |
            | u                     | use          |
            | s                     | struct       |
            | e                     | enum         |
            | m                     | macro_rules! |

            **Constraints:**

            - Top-level scope
            - Only word in line
        `,
        minLookbehind: 1,
        trigger: ' ',
        resolver(ctx) {
            if (ctx.nearestScope) {
                return undefined
            }
            const tape = ctx.left().reversed()
            const type = tape.consumeMatch({
                [reverse('lc')]: 'const', // before any form it ends with
                [reverse('ls')]: 'static',
                [reverse('lsm')]: 'static mut',
                i: 'impl',
                t: 'type',
                u: 'use',
                s: 'struct',
                e: 'enum',
                m: 'macro_rules!',
            })
            if (!type) {
                return undefined
            }
            let pub = tape.consumeAt('p') !== '' ? 'pub ' : ''
            if (!tape.isExhausted()) {
                // ensure first in line
                return undefined
            }
            const [form, kword] = type
            if (pub !== '' && form === 'i') {
                return undefined
            }
            if (pub !== '' && form === 'm') {
                // since we are at the margin, no need to prepend indent
                pub = '#[macro_export]\n'
            }
            const expansion = pub + kword
            return Completion.newInstance({
                preview: md`Insert \`${expansion}\`.`,
                target: rangeBefore(ctx.cursor),
                snippet: expansion + ' ',
            })
        },
    },
    {
        docs: md`
            Wraps the preceding element as a slice or array type, or a reference to one.

            \`u8.amrs \` → \`&'a mut [u8]\`

            \`u8.r7s \` → \`&[u8; 7]\`

            | Flag  | Mnemonic                 | Expansion |
            | :---- | :----------------------- | :-------- |
            | r     | <u>r</u>eference         | \`&\`       |
            | m     | <u>m</u>utable reference | \`&mut\`    |
            | a..=d |                          | \`&'a\`     |

            To give it a size, add a number directly before the terminator.

            **Basic form:** \`.s\`

            **Terminator:** \`s\`

            **Constraints:**

            - Directly after a type or expression
            - For sizes, nearest scope is \`typeAnno\`, \`returnType\`, \`typeArgs\`, \`fnTypeArgs\`,
              \`typeAlias\`, \`structTuple\`, \`enumEntryTuple\` or \`implTarget\`
        `,
        minLookbehind: '.s'.length,
        trigger: ' ',
        resolver(ctx) {
            const tape = ctx.left().reversed()
            if (tape.consumeAt('s') === '') {
                return undefined
            }
            const size = reverse(tape.consume(e => isDigit(e)))
            if (size !== '' && !ctx.isNearestScope(TYPE_SCOPES)) {
                return undefined
            }
            const flags = tape.consumeFlags(ctx.cursor, {
                r: '&',
                '-ad': "'{} ",
                m: 'mut ',
            })
            if (!flags || tape.consumeAt('.') === '') {
                return undefined
            }
            const { text, tokens, context } = ctx.docInfo
            const targetIdx = ctx.tokenBefore(tape)
            const target = extractRustTargetReversed(text, tokens, targetIdx)
            if (target.length === 0) {
                return undefined
            }
            const targetBegin = context.pos(tokens[targetIdx].end - target.length)
            let pre = [...flags.values()].map(e => e.expansion).join('')
            if (pre !== '' && pre[0] !== '&') {
                // missing `r` flag, but reference modifier given; assume reference
                pre = '&' + pre
            }
            const suffix = size !== '' ? `; ${size}]` : ']'
            return Completion.newInstance({
                preview: md`
Wrap as ${size !== '' ? 'array' : 'slice'} type.
                `,
                target: new Range(targetBegin, ctx.cursor),
                snippet: pre + '[' + target.replace(/[\\$]/g, '\\$&') + suffix,
            })
        },
    },
    {
        docs: md`
            Inserts an \`extern\` modifier to declare functions from FFI.

            \`x \` → \`unsafe extern "/* placeholder */" /* stop here */\`

            For more info, see https://doc.rust-lang.org/std/keyword.extern.html.

            **Constraints:**

            - Top-level scope
            - Only word in line, without indentation
        `,
        minLookbehind: 'x'.length,
        trigger: ' ',
        resolver(ctx) {
            if (ctx.nearestScope) {
                return undefined
            }
            // not indented, since there is also no scope in a function that is not closed yet
            const tape = ctx.left()
            if (tape.consumeAt('x') === '' || !tape.isExhausted()) {
                return undefined
            }
            return Completion.newInstance({
                preview: md`
Insert \`extern "\${1:C}" \`.
                `,
                target: rangeBefore(ctx.cursor),
                snippet: 'extern "${1:C}" ',
            })
        },
    },
    {
        docs: md`
            Inserts an attribute/proc-macro.

            \`prm \` → \`#[/* stop here */]\`

            **Constraints:**

            - Surrounded by whitespace
        `,
        minLookbehind: 'at'.length,
        trigger: ' ',
        resolver(ctx) {
            const tape = ctx.left().reversed()
            if (
                tape.consumeAt('mrp') === '' ||
                (!tape.isExhausted() && !Tape.isWs(tape.cur() ?? '.'))
            ) {
                return undefined
            }
            return Completion.newInstance({
                preview: md`
Insert \`#[$0]\`.
                `,
                target: rangeBefore(ctx.cursor, 'prm'.length),
                snippet: '#[$0]',
            })
        },
    },
    {
        docs: md`
            Inserts a \`#[must_use]\` attribute.

            \`mu \` → \`#[must_use]\`

            This attribute marks a function such that discarding the return value
            causes the compiler to issue a warning. This is useful in library development
            for preventing bugs by the user by marking public API.

            Functions returning \`Result\` do not require marking, since clippy
            should already throw a warning if such a return value is discarded.

            For more info, see https://doc.rust-lang.org/std/hint/fn.must_use.html.

            **Constraints:**

            - Nearest scope is \`impl\`, or in top-level scope
            - Only word in line

            **Variants:** \`mu \`, \`mustuse\`
        `,
        minLookbehind: 'mustuse'.length,
        trigger: ' ',
        resolver(ctx) {
            if (!ctx.isNearestScope('impl') && ctx.nearestScope) {
                return undefined
            }
            const tape = ctx.left()
            tape.consumeWs()
            const form = tape.consumeEither('mu', 'mustuse')
            if (form === '' || !tape.isExhausted()) {
                return undefined
            }
            return Completion.newInstance({
                preview: md`
Insert \`#[must_use]\`.
                `,
                target: rangeBefore(ctx.cursor, form.length),
                snippet: '#[must_use]',
            })
        },
    },
    {
        docs: md`
            Inserts an \`#[inline]\` attribute.

            \`il \` → \`#[inline]\`

            This attribute marks a function such that it can be inlined across crate boundaries.
            This is useful in library development to encourage inlining for small, non-generic
            functions.

            As a rule of thumb when building libraries,
            proactively add \`#[inline]\` to small, public, non-generic functions.

            For more info, see https://nnethercote.github.io/perf-book/inlining.html.

            **Constraints:**

            - Nearest scope is \`impl\`, or in top-level scope
            - Only word in line

            **Variants:** \`il \`, \`inline \`
        `,
        minLookbehind: 'il'.length,
        trigger: ' ',
        resolver(ctx) {
            if (!ctx.isNearestScope('impl') && ctx.nearestScope) {
                return undefined
            }
            const tape = ctx.left()
            tape.consumeWs()
            const form = tape.consumeEither('il', 'inline')
            if (form === '' || !tape.isExhausted()) {
                return undefined
            }
            return Completion.newInstance({
                preview: md`
Insert \`#[inline]\`
                `,
                target: rangeBefore(ctx.cursor, form.length),
                snippet: '#[inline]\n',
            })
        },
    },
    {
        docs: md`
            Inserts a \`println!()\` statement.

            \`p \` → \`println!("/* stop here */");\`

            **Constraints:**

            - Nearest scope is \`fn\` or \`declMacro\`
            - Only word in line
        `,
        minLookbehind: 'p'.length,
        trigger: ' ',
        resolver(ctx) {
            if (!ctx.isNearestScope(['fn', 'declMacro'])) {
                return undefined
            }
            const tape = ctx.left()
            tape.consumeWs()
            if (tape.consumeAt('p') === '' || !tape.isExhausted()) {
                return undefined
            }
            return Completion.newInstance({
                preview: md`
Inserts \`println!("$0")\`.
                `,
                target: rangeBefore(ctx.cursor, 'p'.length),
                snippet: 'println!("$0");',
            })
        },
    },
    {
        docs: md`
            Inserts a parameter.

            \`vamrsp \` → \`mut &'a mut self\`

            | Flag  | Mnemonic                 | Expansion |
            | :---- | :----------------------- | :-------- |
            | v     | <u>v</u>ariable          | \`mut\`     |
            | r     | <u>r</u>eference         | \`&\`       |
            | m     | <u>m</u>utable reference | \`&mut\`    |
            | s     | <u>s</u>elf              | \`self\`    |
            | a..=d |                          | \`&'a\`     |

            **Basic form/Terminator:** \`p\`

            **Constraints:**

            - Inside function parameter bounds \`(\` \`)\`
        `,
        minLookbehind: 'p'.length,
        trigger: ' ',
        resolver(ctx) {
            if (!ctx.isNearestScope('fnParams')) {
                return undefined
            }
            const tape = ctx.left().reversed()
            if (tape.consumeAt('p') === '') {
                return undefined
            }
            const flags = tape.consumeFlags(ctx.cursor, {
                v: 'mut ',
                r: '&',
                m: 'mut ',
                s: 'self',
                '-ad': "'{} ",
            })
            const { idRule } = ctx.docInfo.langInfo.language
            if (!flags || idRule.isPart(tape.cur() ?? ' ')) {
                return undefined
            }
            if ((flags.has('-ad') || flags.has('m')) && !flags.has('r')) {
                return undefined // likely a name, such as `map`
            }
            const lifetime = flags.get('-ad')?.expansion ?? ''
            const mut = flags.get('m')?.expansion ?? ''
            let expansion = flags.get('v')?.expansion ?? ''
            if (flags.has('r')) {
                expansion += '&' + lifetime + mut
            }
            expansion += flags.get('s')?.expansion ?? '${1:name}: ${2:Type}'
            return Completion.newInstance({
                preview: md`Insert parameter layout: \`${expansion}\`.`,
                target: rangeBefore(ctx.cursor, flags.size + 1),
                snippet: expansion,
            })
        },
    },
    {
        docs: md`
            Inserts a \`#[derive()]\` attribute.

            \`derive \` → \`#[derive(/* placeholder */)]\`

            **Constraints:**

            - Only word in line
        `,
        minLookbehind: 'derive'.length,
        trigger: ' ',
        resolver(ctx) {
            if (ctx.left().rest().trim() !== 'derive' || ctx.right().rest().trim() !== '') {
                return undefined
            }
            return Completion.newInstance({
                preview: md`
Insert \`#[derive()]\`.
                `,
                target: rangeBefore(ctx.cursor, 'derive'.length),
                snippet: '#[derive(${1:Debug, PartialEq})]\n',
            })
        },
    },
    {
        docs: md`
            Inserts a common type.

            \`x: vecof \` → \`x: Vec</* stop here */>\`

            | Shorthand | Expansion     |
            | :-------- | :------------ |
            | string    | \`String\`      |
            | vecof     | \`Vec<>\`       |
            | mapof     | \`HashMap<, >\` |
            | setof     | \`HashSet<>\`   |

            **Constraints:**

            - Whole word
            - Nearest scope is \`typeAnno\`, \`returnType\`, \`typeArgs\`, \`fnTypeArgs\`,
              \`typeAlias\`, \`structTuple\`, \`enumEntryTuple\` or \`implTarget\`
        `,
        minLookbehind: 'vecof'.length,
        trigger: ' ',
        resolver(ctx) {
            if (!ctx.isNearestScope(TYPE_SCOPES)) {
                return undefined
            }
            return substituteWord(ctx, {
                string: 'String',
                vecof: 'Vec<$0>',
                mapof: 'HashMap<$1, $0>',
                setof: 'HashSet<$0>',
            })
        },
    },
    {
        docs: md`
            Inserts a literal.

            \`bsof \` → \`b"/* stop here */"\`

            | Shorthand | Expansion |
            | :-------- | :-------- |
            | sof       | \`""\`      |
            | cof       | \`''\`      |
            | bsof      | \`b""\`     |
            | bcof      | \`b''\`     |
            | vecof     | \`vec![]\`  |
            | aof       | \`[]\`      |
            | raof      | \`&[]\`     |

            **Constraints:**

            - Whole word
            - Nearest scope is not a type, parameters, or fields
        `,
        minLookbehind: 'sof'.length,
        trigger: ' ',
        resolver(ctx) {
            const { nearestScope } = ctx
            if (
                !nearestScope ||
                /^type|Type|Params$|Tuple$|^struct$|^enum|^implTarget$/.test(nearestScope.kind)
            ) {
                return undefined
            }
            return substituteWord(ctx, {
                sof: '"$0"',
                cof: "'$0'",
                bsof: 'b"$0"',
                bcof: "b'$0'",
                vecof: 'vec![$0]',
                aof: '[$0]',
                raof: '&[$0]',
            })
        },
    },
    {
        docs: md`
            Extracts the code before the shorthand into a function, using rust-analyzer.

            \`let total = price * qty x line total  \` → \`let total = line_total(price, qty)\`

            Triggered by a second space, since the words of the name are separated by spaces.

            The cursor is placed before \`fn\`, so that \`p\` makes it \`pub\`.

            Everything from the start of the nearest scope is extracted, which is highlighted
            before the completion is triggered.

            **Constraints:**

            - Nearest scope is \`assignment\`, \`closure\`, \`matchArm\`, \`conditional\`, \`else\`,
              or any loop
            - Directly after an expression or statement
            - Last words in the scope, or in the line
            - Not inside of parentheses or brackets within the scope
        `,
        minLookbehind: 'x a '.length,
        trigger: ' ',
        resolver(ctx) {
            const tape = ctx.left().reversed()
            if (tape.consumeAt(' ') === '' || Tape.isWs(tape.cur() ?? ' ')) {
                return undefined
            }
            const { document, text, tokens, context } = ctx.docInfo
            const end = document.offsetAt(ctx.cursor.translate(0, -1)) // excludes key-in
            const shorthand = functionNameBefore(text, tokens, end)
            if (!shorthand) {
                return undefined
            }
            const [rest] = text.slice(end, ctx.nearestScope?.end).split(/\r?\n/, 1)
            const range = extractableRange(ctx, shorthand.begin)
            if (!range || rest.trim() !== '') {
                return undefined
            }
            const line = ctx.left().rest()
            const code = line.slice(0, context.pos(shorthand.begin).character).trimEnd()
            return Completion.newInstance({
                preview: md`Extract highlighted code into \`${shorthand.name}\`.`,
                target: rangeBefore(ctx.cursor, line.length - code.length),
                snippet: '',
                action: extractFunctionAction(range, shorthand.name),
            })
        },
    },
    {
        // Must be last, since the words may be part of any other completion
        docs: md`
            Formats a name written as separate words, wherever it is used.

            \`foo(my arg  \` → \`foo(my_arg\`

            \`a.my method  \` → \`a.my_method\`

            \`let a: my type  \` → \`let a: MyType\`

            Triggered by a second space, since words are separated by spaces.

            **Constraints:**

            - Two or more words
            - Not in the definition of a macro or in an attribute
        `,
        minLookbehind: 'a b '.length,
        trigger: ' ',
        resolver(ctx) {
            const found = matchWords(ctx)
            return (
                found &&
                Completion.newInstance({
                    preview: md`Insert \`${found.name}\`.`,
                    target: rangeBefore(ctx.cursor, found.end + ctx.keyIn.length - found.begin),
                    snippet: found.name,
                })
            )
        },
    },
)

/**
 * Replaces the characters before the cursor with an operator, if there is an operand before them.
 *
 * They may also be the end of a name, in which case the rest of it is the operand.
 */
function insertOperator(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
    length: number,
    operator: string,
): Completion | undefined {
    const { document, tokens } = ctx.docInfo
    const begin = document.offsetAt(ctx.cursor.translate(0, -length))
    const idx = Token.findNearest(tokens, begin, 'right')
    const operand = tokens[idx].begin === begin ? tokens[idx - 1] : tokens[idx]
    if (!operand || !OPERAND_KINDS.has(operand.kind)) {
        return undefined // also if inside of a comment
    }
    if (operand.isQuoted() && operand.end > begin) {
        return undefined // inside of the literal
    }
    return Completion.newInstance({
        preview: md`Insert \`${operator}\`.`,
        target: rangeBefore(ctx.cursor, length),
        snippet: operand.end >= begin ? ' ' + operator : operator,
    })
}

/** Returns true if the token is between `if` or `while` and the block that follows. */
function isInCondition(tokens: readonly Token[], startIdx: number): boolean {
    for (let idx = startIdx; idx >= 0; --idx) {
        switch (tokens[idx].kind as UnknownTokenKind) {
            case 'IF':
            case 'WHILE':
                return true
            case 'OPEN_CURLY':
            case 'CLOSE_CURLY':
            case 'SEMICOLON':
            case 'FAT_ARROW':
                return false
        }
    }
    return false
}

/** Applies the edit instead of typing the key, if there is one. */
function replaceKey(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
    edit: CursorEdit | undefined,
): Completion | undefined {
    return (
        edit &&
        Completion.newInstance({
            preview: md`
Finish the code at the cursor.
            `,
            target: rangeBefore(ctx.cursor, ctx.keyIn.length),
            snippet: '',
            edit,
            consumesKey: true,
        })
    )
}

/** Expands the function modifiers before the cursor, if functions can be declared there. */
function completeHeader(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
): Completion | undefined {
    if (!ctx.isNearestScope(['impl', 'mod', 'trait']) && ctx.nearestScope) {
        return undefined
    }
    const left = ctx.left().rest()
    const snippet = matchHeader(left, ctx.right().rest())
    if (snippet === undefined) {
        return undefined
    }
    return Completion.newInstance({
        preview: md`Insert \`${snippet}\`.`,
        target: rangeBefore(ctx.cursor, left.trimStart().length),
        snippet,
    })
}

/**
 * Types the key within a character literal, and moves the cursor out of it if this completes it.
 * The braces of a unicode escape are also added.
 */
function leaveCharLiteral(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
): Completion | undefined {
    const left = ctx.left().rest()
    const key = /.$/su.exec(left)![0]
    const found = CHAR_LITERAL_BEFORE.exec(left.slice(0, -key.length))
    if (!found) {
        return undefined
    }
    const [literal, contents] = found
    const brace = contents.startsWith('\\u{') ? '}' : ''
    const closer = brace + "'"
    if (!ctx.right().rest().startsWith(closer)) {
        return undefined
    }
    const { document, tokens } = ctx.docInfo
    const keyPos = ctx.cursor.translate(0, -key.length) // the cursor before the key
    const begin = document.offsetAt(keyPos) - literal.length
    if (tokens[Token.findNearest(tokens, begin, 'right')]?.begin !== begin) {
        return undefined // inside of a comment or string
    }
    const isExit = brace ? key === ';' || key === '}' : key === "'" && contents !== '\\' // otherwise, the quote is being escaped
    if (isExit) {
        return replaceAhead(closer.length, `${closer}$0`)
    }
    if (COMPLETE_CHAR.test(contents + key + brace)) {
        return replaceAhead(closer.length, `${key.replace(/[\\$]/g, '\\$&')}${closer}$0`)
    }
    if (contents + key === '\\u') {
        return replaceAhead(0, 'u{$0}')
    }
    return undefined

    /** Replaces the given number of characters after the cursor, instead of typing the key. */
    function replaceAhead(length: number, snippet: string): Completion {
        return Completion.newInstance({
            preview: md`Insert \`${snippet}\`.`,
            target: new Range(keyPos, keyPos.translate(0, length)),
            snippet,
            consumesKey: true,
        })
    }
}

/** Replaces the whole word before the cursor with its snippet, if it has one. */
function substituteWord(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
    pool: Readonly<Record<string, string>>,
): Completion | undefined {
    const { document, tokens } = ctx.docInfo
    const word = /\p{XID_Continue}+$/u.exec(ctx.left().rest())?.[0]
    if (word === undefined || !Object.hasOwn(pool, word)) {
        return undefined
    }
    const begin = document.offsetAt(ctx.cursor.translate(0, -word.length))
    if (ctx.nearestScope && begin < ctx.nearestScope.begin) {
        return undefined // directly before the scope, such as the name in `a: u8`
    }
    if (tokens[Token.findNearest(tokens, begin, 'right')]?.begin !== begin) {
        return undefined // inside of a comment or string
    }
    return Completion.newInstance({
        preview: md`Insert \`${pool[word]}\`.`,
        target: rangeBefore(ctx.cursor, word.length),
        snippet: pool[word],
    })
}

export default rustCompletions
