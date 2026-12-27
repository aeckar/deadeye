import { breakRustLine, readRustLimit } from '@/lang/rust/break_line'
import { endRustStatement } from '@/lang/rust/end_statement'
import rustGrammar from '@/lang/rust/grammar'
import { spaceRustSymbols } from '@/lang/rust/spacing'
import { KeyRuleset } from '@/schema/key_edits'
import { callAfterList } from '@/utils/call_keys'

export const callAfterRustList = callAfterList({
    grammar: rustGrammar,
    range: '..',
    excludedScopes: ['fnParams', 'macroRules', 'procMacro'],
    postfixKinds: ['QMARK'],
    nameKinds: ['PATH_SEP', 'BANG'],
})

const rustKeys = KeyRuleset.newInstance({
    rules: [callAfterRustList, breakRustLine, endRustStatement, spaceRustSymbols],
    configFiles: ['.rustfmt.toml', 'rustfmt.toml'], // same order as Rustfmt
    readLimit: readRustLimit,
})

export default rustKeys
