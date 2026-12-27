import { breakRustLine, readRustLimit } from '@/lang/rust/break_line'
import { callAfterList } from '@/lang/rust/call_after_list'
import { endRustStatement } from '@/lang/rust/end_statement'
import { spaceRustSymbols } from '@/lang/rust/spacing'
import { KeyRuleset } from '@/schema/key_edits'

const rustKeys = KeyRuleset.newInstance({
    rules: [callAfterList, breakRustLine, endRustStatement, spaceRustSymbols],
    configFiles: ['.rustfmt.toml', 'rustfmt.toml'], // same order as Rustfmt
    readLimit: readRustLimit,
})

export default rustKeys
