import * as fs from 'fs'
import Mocha from 'mocha'
import * as path from 'path'

/**
 * Mocha test runner.
 *
 * Mocha is preferred over Vitest for being an unbundled testing framework that may
 * work better with VS Code Extension Host.
 */
export async function run(): Promise<void> {
    const mocha = new Mocha({ ui: 'tdd', timeout: 10000, color: true })
    for (const file of testFiles(__dirname)) {
        mocha.addFile(file)
    }
    return new Promise((resolve, reject) => {
        mocha.run(failures => {
            if (failures > 0) {
                reject(new Error(`${failures} test(s) failed.`))
            } else {
                resolve()
            }
        })
    })

    /** Returns every compiled test file in the directory, including those in subdirectories. */
    function testFiles(dir: string): string[] {
        return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
            const file = path.join(dir, e.name)
            if (e.isDirectory()) {
                return testFiles(file)
            }
            return e.name.endsWith('.test.js') ? [file] : []
        })
    }
}
