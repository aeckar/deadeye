//! Builder for edits that affect several places at once.
import { CursorEdit, LineEdit } from '@/schema/completions'
import { EndOfLine, TextDocument } from 'vscode'

/** Collects edits using offsets from before any of them is applied. */
class EditBuilder {
    private readonly edits: LineEdit[] = []

    private constructor(
        /** The line separator of the document, which replaces every `\n` in the inserted text. */
        private readonly eol: string,
    ) {}

    static newInstance(document: TextDocument): EditBuilder {
        return new this(document.eol === EndOfLine.CRLF ? '\r\n' : '\n')
    }

    /** Ranges may touch, but must not overlap. */
    replace(begin: number, end: number, text: string) {
        if (begin !== end || text !== '') {
            this.edits.push({ begin, end, text: text.replaceAll('\n', this.eol) })
        }
    }

    /** Replaces one last range, and places the cursor between the two strings. */
    finish(begin: number, end: number, before: string, after: string = ''): CursorEdit {
        let cursor = begin + before.replaceAll('\n', this.eol).length
        for (const edit of this.edits) {
            if (edit.end <= begin) {
                cursor += edit.text.length - (edit.end - edit.begin)
            }
        }
        this.replace(begin, end, before + after)
        return { edits: this.edits.sort((a, b) => a.begin - b.begin || a.end - b.end), cursor }
    }
}

export default EditBuilder
