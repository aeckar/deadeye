/**
 * Rust tokenizer: how source text is split into tokens.
 *
 * Covered edge cases (only those explicitly handled in the source):
 *
 * - Whitespace is ignored (Language `ignore` regex)
 * - Multi-character string tokens take priority over shorter ones (e.g. `::` before `:`)
 * - Keywords are whole-word matched (e.g. `inlined` does not emit `IN` + `ID`)
 * - Integer, float, string, byte-string, byte-char, char and raw string literals
 * - Line and block comments
 * - `MACRO_RULES` (`macro_rules!`) is a single string token, not keyword + punctuation
 * - Unrecognised input produces `UNKNOWN` tokens and recovery skips to next line
 * - Tokens are the same after an edit as when read from scratch
 */

import DocumentInfo from '@/document_info'
import rustCompletions from '@/lang/rust/completions'
import rustScopes from '@/lang/rust/scopes'
import rustLanguage from '@/lang/rust/syntax'
import LanguageInfo from '@/language_info'
import { Token } from '@/schema/syntax'
import * as assert from 'assert'
import { TextDocument, TextDocumentContentChangeEvent } from 'vscode'

/** Collect all tokens from the stream into a plain array of kind strings. */
function extractKinds(tokens: readonly Token[]): string[] {
    return tokens.map(e => e.kind)
}

type TypingResult = { readonly tokens: readonly Token[]; readonly kept: number }

/** Returns the tokens after typing each key at `|`, along with how many were kept throughout. */
function typeKeys(marked: string, keys: string): TypingResult {
    const [before, after] = marked.split('|')
    let content = before + after
    const document = { version: 1, getText: () => content } as unknown as TextDocument
    const docInfo = DocumentInfo.newInstance(
        document,
        LanguageInfo.newInstance(rustCompletions, rustLanguage, rustScopes),
    )
    const old = [...docInfo.tokens]
    for (let idx = 0; idx < keys.length; ++idx) {
        const rangeOffset = before.length + idx
        content = content.slice(0, rangeOffset) + keys[idx] + content.slice(rangeOffset)
        docInfo.registerChanges([{ rangeOffset } as TextDocumentContentChangeEvent])
    }
    const { tokens } = docInfo
    return { tokens, kept: old.filter((e, idx) => e === tokens[idx]).length }
}

suite('Rust Tokenizer', () => {
    // =============================================================================================
    // Whitespace Handling
    // =============================================================================================

    test('whitespace between tokens is ignored', () => {
        const kinds = extractKinds(rustLanguage.tokenize('fn   main'))
        assert.deepStrictEqual(kinds, ['FN', 'ID'])
    })

    test('newlines and tabs are ignored', () => {
        const kinds = extractKinds(rustLanguage.tokenize('let\n\tx'))
        assert.deepStrictEqual(kinds, ['LET', 'ID'])
    })

    // =============================================================================================
    // Multi-Character String Tokens Take Priority
    // =============================================================================================

    test(':: is a single PATH_SEP token, not two COLONs', () => {
        const kinds = extractKinds(rustLanguage.tokenize('foo::bar'))
        assert.deepStrictEqual(kinds, ['ID', 'PATH_SEP', 'ID'])
    })

    test('=> is FAT_ARROW, not EQUALS + GREATER', () => {
        const kinds = extractKinds(rustLanguage.tokenize('=>'))
        assert.deepStrictEqual(kinds, ['FAT_ARROW'])
    })

    test('-> is THIN_ARROW, not MINUS + GREATER', () => {
        const kinds = extractKinds(rustLanguage.tokenize('->'))
        assert.deepStrictEqual(kinds, ['THIN_ARROW'])
    })

    test('..= is RANGE_INCL, not RANGE + EQUALS', () => {
        const kinds = extractKinds(rustLanguage.tokenize('..='))
        assert.deepStrictEqual(kinds, ['RANGE_INCL'])
    })

    test('.. is RANGE, not two DOTs', () => {
        const kinds = extractKinds(rustLanguage.tokenize('..'))
        assert.deepStrictEqual(kinds, ['RANGE'])
    })

    test('+= is PLUS_ASSIGN, not PLUS + EQUALS', () => {
        const kinds = extractKinds(rustLanguage.tokenize('+='))
        assert.deepStrictEqual(kinds, ['PLUS_ASSIGN'])
    })

    test('<<= is SHL_ASSIGN, not SHL + EQUALS', () => {
        const kinds = extractKinds(rustLanguage.tokenize('<<='))
        assert.deepStrictEqual(kinds, ['SHL_ASSIGN'])
    })

    test('>> is a single SHR token, even in generics', () => {
        const kinds = extractKinds(rustLanguage.tokenize('A<B<C>>'))
        assert.deepStrictEqual(kinds, ['ID', 'OPEN_ANGLE', 'ID', 'OPEN_ANGLE', 'ID', 'SHR'])
    })

    test('::< is a single TURBOFISH token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('a::<b'))
        assert.deepStrictEqual(kinds, ['ID', 'TURBOFISH', 'ID'])
    })

    test(':: directly after another symbol is still a single PATH_SEP', () => {
        const kinds = extractKinds(rustLanguage.tokenize('a>::b'))
        assert.deepStrictEqual(kinds, ['ID', 'CLOSE_ANGLE', 'PATH_SEP', 'ID'])
    })

    // =============================================================================================
    // Keyword Whole-Word Matching
    // =============================================================================================

    test('`fn` as a whole word produces FN token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('fn'))
        assert.deepStrictEqual(kinds, ['FN'])
    })

    test('`fn` inside an identifier does not produce FN', () => {
        // "affirm" contains "fn" but must not produce FN + ID
        const kinds = extractKinds(rustLanguage.tokenize('affirm'))
        assert.deepStrictEqual(kinds, ['ID'])
        assert.ok(!kinds.includes('FN'))
    })

    test('`in` inside an identifier does not produce IN', () => {
        const kinds = extractKinds(rustLanguage.tokenize('inline'))
        assert.deepStrictEqual(kinds, ['ID'])
    })

    test('`if` followed immediately by `{` is still just IF', () => {
        const kinds = extractKinds(rustLanguage.tokenize('if{'))
        assert.deepStrictEqual(kinds, ['IF', 'OPEN_CURLY'])
    })

    test('`Self` (capital) is a keyword; `self` (lower) is also a keyword', () => {
        const selfKinds = extractKinds(rustLanguage.tokenize('self'))
        assert.deepStrictEqual(selfKinds, ['SELF'])
        const SelfKinds = extractKinds(rustLanguage.tokenize('Self'))
        assert.deepStrictEqual(SelfKinds, ['SELF_TY'])
    })

    // =============================================================================================
    // Literals
    // =============================================================================================

    test('decimal integer literal', () => {
        const tokens = rustLanguage.tokenize('42')
        assert.strictEqual(tokens.length, 1)
        assert.strictEqual(tokens[0].kind, 'INTEGER')
    })

    test('integer with type suffix (u32)', () => {
        const kinds = extractKinds(rustLanguage.tokenize('0u32'))
        assert.deepStrictEqual(kinds, ['INTEGER'])
    })

    test('hex integer literal', () => {
        const kinds = extractKinds(rustLanguage.tokenize('0xFF'))
        assert.deepStrictEqual(kinds, ['INTEGER'])
    })

    test('binary integer literal', () => {
        const kinds = extractKinds(rustLanguage.tokenize('0b1010'))
        assert.deepStrictEqual(kinds, ['INTEGER'])
    })

    test('octal integer literal', () => {
        const kinds = extractKinds(rustLanguage.tokenize('0o77'))
        assert.deepStrictEqual(kinds, ['INTEGER'])
    })

    test('digits may be separated by underscores', () => {
        const kinds = extractKinds(rustLanguage.tokenize('1_000 1_0.0_1 1_0e1_0 0x_FF'))
        assert.deepStrictEqual(kinds, ['INTEGER', 'FLOAT', 'FLOAT', 'INTEGER'])
    })

    test('name beginning with an underscore is an identifier', () => {
        const kinds = extractKinds(rustLanguage.tokenize('_ _a __b _1 _e1'))
        assert.deepStrictEqual(kinds, ['ID', 'ID', 'ID', 'ID', 'ID'])
    })

    test('@ in a pattern is a single AT token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('a @ 1..=5'))
        assert.deepStrictEqual(kinds, ['ID', 'AT', 'INTEGER', 'RANGE_INCL', 'INTEGER'])
    })

    test('basic float literal', () => {
        const kinds = extractKinds(rustLanguage.tokenize('3.14'))
        assert.deepStrictEqual(kinds, ['FLOAT'])
    })

    test('float with exponent', () => {
        const kinds = extractKinds(rustLanguage.tokenize('1e10'))
        assert.deepStrictEqual(kinds, ['FLOAT'])
    })

    test('float with type suffix (f32)', () => {
        const kinds = extractKinds(rustLanguage.tokenize('1.0f32'))
        assert.deepStrictEqual(kinds, ['FLOAT'])
    })

    test('string literal', () => {
        const kinds = extractKinds(rustLanguage.tokenize('"hello, world"'))
        assert.deepStrictEqual(kinds, ['STRING'])
    })

    test('string literal with escaped quote', () => {
        const kinds = extractKinds(rustLanguage.tokenize('"say \\"hi\\""'))
        assert.deepStrictEqual(kinds, ['STRING'])
    })

    test('string literal continued on the next line', () => {
        const kinds = extractKinds(rustLanguage.tokenize('"a \\\n    b" b"c \\\n    d" e'))
        assert.deepStrictEqual(kinds, ['STRING', 'BYTE_STRING', 'ID'])
    })

    test('byte string literal', () => {
        const kinds = extractKinds(rustLanguage.tokenize('b"bytes"'))
        assert.deepStrictEqual(kinds, ['BYTE_STRING'])
    })

    test('byte char literal', () => {
        const kinds = extractKinds(rustLanguage.tokenize("b'x'"))
        assert.deepStrictEqual(kinds, ['BYTE_CHAR'])
    })

    test('char literal', () => {
        const kinds = extractKinds(rustLanguage.tokenize("'a'"))
        assert.deepStrictEqual(kinds, ['CHAR'])
    })

    test('char literal with escape sequence', () => {
        const kinds = extractKinds(rustLanguage.tokenize("'\\n'"))
        assert.deepStrictEqual(kinds, ['CHAR'])
    })

    test('char literal may be a long escape sequence or outside of the BMP', () => {
        for (const src of ["'\\u{1F980}'", "'\\x41'", "'\\''", "'\\\\'", "'🦀'", "'文'"]) {
            const kinds = extractKinds(rustLanguage.tokenize(`${src}; a`))
            assert.deepStrictEqual(kinds, ['CHAR', 'SEMICOLON', 'ID'], src)
        }
        assert.deepStrictEqual(extractKinds(rustLanguage.tokenize("b'\\x41'")), ['BYTE_CHAR'])
    })

    test('empty character literals are still literals', () => {
        assert.deepStrictEqual(extractKinds(rustLanguage.tokenize("''")), ['CHAR'])
        assert.deepStrictEqual(extractKinds(rustLanguage.tokenize("b''")), ['BYTE_CHAR'])
    })

    test('raw string ends at the fence it began with', () => {
        for (const src of [
            'r"a"',
            'r#"a"b"#',
            'r##"a"#b"##',
            'r##"a\n"# "##',
            'r##""a""##',
            `r${'#'.repeat(9)}"a"#${'#'.repeat(8)}`,
        ]) {
            const kinds = extractKinds(rustLanguage.tokenize(`${src}; a`))
            assert.deepStrictEqual(kinds, ['RAW_STRING', 'SEMICOLON', 'ID'], src)
            const byteKinds = extractKinds(rustLanguage.tokenize(`b${src}; a`))
            assert.deepStrictEqual(byteKinds, ['RAW_BYTE_STRING', 'SEMICOLON', 'ID'], src)
        }
    })

    test('comparisons between brackets do not affect which ones match', () => {
        for (const [src, open, close] of [
            ['f((a < b), c)', 2, 8],
            ['f(a > b); g()', 1, 7],
            ['{ a < b }', 0, 8],
            ['f(<A<B>>::c, (d))', 1, 16],
            ['(a]; (b)', 0, -1],
        ] as const) {
            const tokens = rustLanguage.tokenize(src)
            const openIdx = tokens.findIndex(e => e.begin === open)
            const closeIdx = tokens.findIndex(e => e.begin === close)
            assert.strictEqual(tokens[openIdx].findCloseBracket(tokens, openIdx + 1), closeIdx, src)
            if (closeIdx !== -1) {
                const found = tokens[closeIdx].findOpenBracket(tokens, closeIdx - 1)
                assert.strictEqual(found, openIdx, src)
            }
        }
    })

    test('angle brackets match unless they are operators', () => {
        for (const [src, open, close] of [
            ['Vec<u8>', 3, 6],
            ['Vec<u8 >', 3, 7],
            ['let a: <T as A>::B', 7, 14],
            ['impl<\n    A,\n> B', 4, 13],
            ['Vec<Vec<u8>>', 3, 11],
            ['Vec<Vec<u8>>', 7, 10],
            ['let a: Vec<u8>= b', 10, 13],
            ['A<{ b > c }>', 1, 11],
            ['A<{ b < c }>', 1, 11],
            ['A<{ 1 << 2 }>', 1, 12],
            ['a < b && c > d', 2, -1],
            ['a < b && c > d', -1, 11],
            ['a << b && c > d', -1, 12],
            ['let a: Vec<Vec<u8>> = b; if c > d {}', -1, 30],
            ['Vec<(A, B)>', 3, 10],
            ['(a < b) > c', 3, -1],
            ['(a <b) > c', 3, -1],
        ] as const) {
            const tokens = rustLanguage.tokenize(src)
            for (const [begin, expected] of [
                [open, close],
                [close, open],
            ]) {
                const idx = tokens.findIndex(e => e.begin === begin)
                if (idx !== -1 && tokens[idx].isAngleBracket()) {
                    const found = rustLanguage.findAngleBracket(tokens, idx)?.begin ?? -1
                    assert.strictEqual(found, expected, `${src} at ${begin}`)
                }
            }
        }
    })

    test('parts of a token match separate angle brackets', () => {
        for (const [src, pos, expected] of [
            ['Vec<Vec<u8>>', 10, 7],
            ['Vec<Vec<u8>>', 11, 3],
            ['Vec<<T as A>::B>', 3, 15],
            ['Vec<<T as A>::B>', 4, 11],
            ['a::<B>()', 1, 5],
            ['a::<B>()', 5, 1],
            ['a >> b', 2, -1],
            ['a >> b', 3, -1],
            ['a << b', 2, -1],
            ['a << b', 3, -1],
        ] as const) {
            const tokens = rustLanguage.tokenize(src)
            const idx = tokens.findIndex(e => e.begin <= pos && pos < e.end)
            const part = (rustLanguage.split(tokens[idx]) ?? [tokens[idx]]).find(
                e => e.begin === pos,
            )
            const found = rustLanguage.findAngleBracket(tokens, idx, part)?.begin ?? -1
            assert.strictEqual(found, expected, `${src} at ${pos}`)
        }
    })

    test('names may contain non-ASCII letters', () => {
        for (const [src, kind] of [
            ['一', 'ID'],
            ['été', 'ID'],
            ['ifé', 'ID'], // not a keyword
            ['if𝑥', 'ID'], // outside of the BMP
            ['_é1', 'ID'],
            ['$é', 'META_ID'],
            ['$crateé', 'META_ID'],
            ['r#é', 'RAW_IDENT'],
            ["'é", 'LIFETIME'],
            ["'é'", 'CHAR'],
        ]) {
            const kinds = extractKinds(rustLanguage.tokenize(`${src} = 1;`))
            assert.deepStrictEqual(kinds, [kind, 'EQUALS', 'INTEGER', 'SEMICOLON'], src)
        }
    })

    test('Self is matched as a whole word', () => {
        const kinds = extractKinds(rustLanguage.tokenize('Self::A Selfish Selfé MySelf self'))
        assert.deepStrictEqual(kinds, ['SELF_TY', 'PATH_SEP', 'ID', 'ID', 'ID', 'ID', 'SELF'])
    })

    test('~ is a single TILDE token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('(~) => a'))
        assert.deepStrictEqual(kinds, ['OPEN_PAREN', 'TILDE', 'CLOSE_PAREN', 'FAT_ARROW', 'ID'])
    })

    test('lifetimes are not char literals', () => {
        const kinds = extractKinds(rustLanguage.tokenize("<'a,'b>"))
        assert.deepStrictEqual(kinds, [
            'OPEN_ANGLE',
            'LIFETIME',
            'COMMA',
            'LIFETIME',
            'CLOSE_ANGLE',
        ])
    })

    // =============================================================================================
    // Comments
    // =============================================================================================

    test('line comment is a single LINE_COMMENT token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('// this is a comment'))
        assert.deepStrictEqual(kinds, ['LINE_COMMENT'])
    })

    test('code after line comment on same line is not tokenized', () => {
        // Everything after `//` until newline belongs to the comment
        const kinds = extractKinds(rustLanguage.tokenize('let x; // comment\nlet y;'))
        assert.ok(kinds.includes('LINE_COMMENT'))
        // After the newline, let y; is tokenized normally
        const yIdx = kinds.lastIndexOf('LET')
        assert.ok(yIdx > kinds.indexOf('LINE_COMMENT'))
    })

    test('block comment is a single BLOCK_COMMENT token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('/* block */'))
        assert.deepStrictEqual(kinds, ['BLOCK_COMMENT'])
    })

    test('multi-line block comment is still a single token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('/* line1\nline2 */'))
        assert.deepStrictEqual(kinds, ['BLOCK_COMMENT'])
    })

    test('nested block comment is a single token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('/* a /* b */ c */ d'))
        assert.deepStrictEqual(kinds, ['BLOCK_COMMENT', 'ID'])
    })

    // =============================================================================================
    // Closure Parameters
    // =============================================================================================

    test('| around closure parameters opens and closes them', () => {
        const kinds = extractKinds(rustLanguage.tokenize('f(|x| x | 1, |y| y)'))
        assert.deepStrictEqual(kinds, [
            'ID',
            'OPEN_PAREN',
            'OPEN_CLOSURE_PARAMS',
            'ID',
            'CLOSE_CLOSURE_PARAMS',
            'ID',
            'OR',
            'INTEGER',
            'COMMA',
            'OPEN_CLOSURE_PARAMS',
            'ID',
            'CLOSE_CLOSURE_PARAMS',
            'ID',
            'CLOSE_PAREN',
        ])
    })

    test('| outside of closures is OR', () => {
        const kinds = extractKinds(rustLanguage.tokenize('a | b || c'))
        assert.deepStrictEqual(kinds, ['ID', 'OR', 'ID', 'OR_OR', 'ID'])
        assert.ok(extractKinds(rustLanguage.tokenize('match x { A | B => 1 }')).includes('OR'))
    })

    test('|| opens and closes empty closure parameters where an expression may begin', () => {
        const params = ['OPEN_CLOSURE_PARAMS', 'CLOSE_CLOSURE_PARAMS']
        for (const before of ['', 'move', '(', '=', ',', '{', '&', '&mut', '=> /* a */']) {
            const src = `${before} || b`
            const kinds = extractKinds(rustLanguage.tokenize(src))
            assert.deepStrictEqual(kinds.slice(-3), [...params, 'ID'], src)
        }
        assert.deepStrictEqual(extractKinds(rustLanguage.tokenize('|| a || b')), [
            ...params,
            'ID',
            'OR_OR',
            'ID',
        ])
    })

    test('|| after an operand is OR_OR', () => {
        for (const before of ['a', '1', 'a()', 'a[0]', 'a?', 'true']) {
            const src = `${before} || b`
            const kinds = extractKinds(rustLanguage.tokenize(src))
            assert.deepStrictEqual(kinds.slice(-2), ['OR_OR', 'ID'], src)
        }
    })

    test('closure may return a closure or take a pointer', () => {
        const pair = ['OPEN_CLOSURE_PARAMS', 'CLOSE_CLOSURE_PARAMS']
        for (const src of ['|a| |b| c', '|| |b| c', '|a| || c', '|a: *const u8| |b| c']) {
            const kinds = extractKinds(rustLanguage.tokenize(src)).filter(
                e => e.endsWith('CLOSURE_PARAMS') || e.startsWith('OR'),
            )
            assert.deepStrictEqual(kinds, [...pair, ...pair], src)
        }
    })

    test('unfinished closure parameters do not affect later closures', () => {
        const closure = ['LET', 'ID', 'EQUALS', 'OPEN_CLOSURE_PARAMS', 'ID', 'CLOSE_CLOSURE_PARAMS']
        const unfinished = ['LET', 'ID', 'EQUALS', 'OPEN_CLOSURE_PARAMS', 'ID']

        // In the same file
        const kinds = extractKinds(rustLanguage.tokenize('let a = |x; let b = |y| y'))
        assert.deepStrictEqual(kinds, [...unfinished, 'SEMICOLON', ...closure, 'ID'])

        // In separate files
        assert.deepStrictEqual(extractKinds(rustLanguage.tokenize('let a = |x')), unfinished)
        assert.deepStrictEqual(extractKinds(rustLanguage.tokenize('let b = |y| y')), [
            ...closure,
            'ID',
        ])
    })

    // =============================================================================================
    // macro_rules!
    // =============================================================================================

    test('macro_rules! is a single MACRO_RULES token', () => {
        const kinds = extractKinds(rustLanguage.tokenize('macro_rules!'))
        assert.deepStrictEqual(kinds, ['MACRO_RULES'])
    })

    test('macro_rules! is not split into MACRO keyword + QMARK', () => {
        const kinds = extractKinds(rustLanguage.tokenize('macro_rules!'))
        assert.ok(!kinds.includes('MACRO'))
        assert.ok(!kinds.includes('QMARK'))
    })

    // =============================================================================================
    // Attributes and metavariables
    // =============================================================================================

    test('attributes are tokenized', () => {
        const kinds = extractKinds(rustLanguage.tokenize('#![a] #[b] r#type r#"c"#'))
        assert.deepStrictEqual(kinds, [
            ...['HASH', 'BANG', 'OPEN_BRAC', 'ID', 'CLOSE_BRAC'],
            ...['HASH', 'OPEN_BRAC', 'ID', 'CLOSE_BRAC'],
            'RAW_IDENT',
            'RAW_STRING',
        ])
    })

    test('metavariable is a single token, even if named after a keyword', () => {
        const kinds = extractKinds(rustLanguage.tokenize('$a $type $crate $crates $($b)*'))
        assert.deepStrictEqual(kinds, [
            ...['META_ID', 'META_ID', 'DOLLAR', 'CRATE', 'META_ID'],
            ...['DOLLAR', 'OPEN_PAREN', 'META_ID', 'CLOSE_PAREN', 'ASTERISK'],
        ])
    })

    // =============================================================================================
    // Token positions
    // =============================================================================================

    test('token begin/end positions are correct after whitespace skip', () => {
        // "  fn " → FN should start at index 2
        const tokens = rustLanguage.tokenize('  fn ')
        assert.strictEqual(tokens[0].kind, 'FN')
        assert.strictEqual(tokens[0].begin, 2)
        assert.strictEqual(tokens[0].end, 4)
    })

    test('token positions are contiguous for adjacent tokens', () => {
        // "fn{" — no whitespace, positions must be contiguous
        const tokens = rustLanguage.tokenize('fn{')
        assert.strictEqual(tokens[0].begin, 0)
        assert.strictEqual(tokens[0].end, 2)
        assert.strictEqual(tokens[1].begin, 2)
        assert.strictEqual(tokens[1].end, 3)
    })

    // =============================================================================================
    // UNKNOWN / recovery
    // =============================================================================================

    test('unrecognised input emits UNKNOWN and continues on next line', () => {
        // A backtick is not a valid Rust token; recovery should skip to next line
        // After recovery, `fn` on the next line should still be tokenized
        const kinds = extractKinds(rustLanguage.tokenize('`\nfn'))
        assert.ok(kinds.includes('UNKNOWN'), 'expected UNKNOWN for backtick')
        assert.ok(kinds.includes('FN'), 'expected FN after recovery')
    })

    test('unrecognised line does not affect an indented line after it', () => {
        const kinds = extractKinds(rustLanguage.tokenize('    `inline`\n    fn a'))
        assert.deepStrictEqual(kinds, ['UNKNOWN', 'FN', 'ID'])
    })

    test('unrecognised input does not include the line break after it', () => {
        for (const lineBreak of ['\n', '\r\n']) {
            const tokens = rustLanguage.tokenize('`a`' + lineBreak + 'fn')
            assert.deepStrictEqual(extractKinds(tokens), ['UNKNOWN', 'FN'])
            assert.strictEqual(tokens[0].end, 3)
        }
    })

    // =============================================================================================
    // Complex expression
    // =============================================================================================

    test('complex function signature tokenizes correctly', () => {
        const src = 'pub fn foo(x: u32) -> bool'
        const kinds = extractKinds(rustLanguage.tokenize(src))
        assert.deepStrictEqual(kinds, [
            'PUB',
            'FN',
            'ID', // pub fn foo
            'OPEN_PAREN',
            'ID',
            'COLON',
            'ID',
            'CLOSE_PAREN', // (x: u32)
            'THIN_ARROW',
            'ID', // -> bool
        ])
    })

    // =============================================================================================
    // Edits
    // =============================================================================================

    test('tokens are the same after an edit as when read from scratch', () => {
        for (const [marked, keys] of [
            ['|fn f() {}', 'pub '],
            ['fn f() { a =| b }', '>'],
            ['fn f() {}\n\n|', 'fn g'],
            ['let s = "abc\n  def|;\n  g();', '"'],
            ['let s = "abc\n  |', 'def";'],
            ['let s = b"abc\n  def|;', '"'],
            ['let s = br#"abc\n  def|;', '"#'],
            ['let s = "a|; let t = "b";', '"'],
            ['/* a\n b |\n c', '*/'],
        ]) {
            const src = marked.replace('|', keys)
            const { tokens } = typeKeys(marked, keys)
            assert.deepStrictEqual(tokens, rustLanguage.tokenize(src), src)
        }
    })

    test('tokens before an edit are kept', () => {
        assert.strictEqual(typeKeys('fn f() {}\n\n|', 'x').kept, 6)
        assert.strictEqual(typeKeys('fn f() { a(); | }', 'x').kept, 9)
    })
})
