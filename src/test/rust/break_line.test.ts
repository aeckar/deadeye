import { breakRustLine, readRustLimit } from '@/lang/rust/break_line'
import rustScopes from '@/lang/rust/scopes'
import rustLanguage from '@/lang/rust/syntax'
import { applyEdits, lineBreaks } from '@/schema/line_breaks'
import IntervalTreeService from '@/services/interval_tree_service'
import * as assert from 'assert'

const LIMIT = 100
const PAIRS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '"': '"' }

/** Types each key at `|`, while closing brackets and quotes the same way as the editor. */
function type(marked: string, keys: string, eol = '\n'): string {
    let cursor = marked.indexOf('|')
    let text = marked.replace('|', '')
    let skipsNextWs = false
    for (const keyIn of keys) {
        if (skipsNextWs && keyIn === ' ') {
            skipsNextWs = false
            continue
        }
        skipsNextWs = false
        let skipsKey = false
        const breaks = lineBreaks(breakRustLine, isNested => {
            const tokens = rustLanguage.tokenize(text)
            const scopes = rustScopes.extractScopes(tokens)
            return {
                text,
                tokens,
                scopesAt: e => scopes.search([e, e + 1]).sort((a, b) => a.begin - b.begin),
                cursor,
                keyIn,
                limit: LIMIT,
                indent: '    ',
                eol,
                isNested,
            }
        })
        for (const found of breaks) {
            text = applyEdits(text, found.edits)
            cursor = found.cursor
            skipsKey = found.skipsKey
            skipsNextWs = found.skipsNextWs
        }
        if (skipsKey) {
            continue
        }
        const next = text[cursor]
        if (!')]}"'.includes(keyIn) || next !== keyIn) {
            const isInString = rustLanguage
                .tokenize(text)
                .some(e => e.kind === ('STRING' as string) && e.begin < cursor && e.end > cursor)
            const isClosed = !isInString && (next === undefined || /[\s)\]};,]/.test(next))
            const close = isClosed ? (PAIRS[keyIn] ?? '') : ''
            text = text.slice(0, cursor) + keyIn + close + text.slice(cursor)
        }
        cursor += 1
    }
    return text.slice(0, cursor) + '|' + text.slice(cursor)
}

/** Asserts how code typed in a function is broken, and that its tokens are otherwise the same. */
function assertBroken(...pool: readonly (readonly [string, readonly string[]])[]) {
    for (const [src, lines] of pool) {
        const expected = lines.map(e => '    ' + e).join('\n')
        assert.strictEqual(type('fn f() {\n    |\n}', src), `fn f() {\n${expected}|\n}`)
    }
}

function assertKept(...pool: readonly string[]) {
    for (const src of pool) {
        assert.ok(src.length + 4 > LIMIT, src)
        assert.strictEqual(type('fn f() {\n    |\n}', src), `fn f() {\n    ${src}|\n}`)
    }
}

// Expected results are from Rustfmt
suite('Rust Line Breaks', () => {
    suiteSetup(async () => {
        await IntervalTreeService.start()
    })

    test('method chains have one call per line', () => {
        assertBroken(
            [
                'let names = customers.iter().filter(is_active).map(to_full_customer_name).sorted_by_key(name_length).collect();',
                [
                    'let names = customers',
                    '    .iter()',
                    '    .filter(is_active)',
                    '    .map(to_full_customer_name)',
                    '    .sorted_by_key(name_length)',
                    '    .collect();',
                ],
            ],
            [
                'let body = client.get(address_of_server).header(name, value).send_with_retry_count(3).await?.json::<Response>().await?;',
                [
                    'let body = client',
                    '    .get(address_of_server)',
                    '    .header(name, value)',
                    '    .send_with_retry_count(3)',
                    '    .await?',
                    '    .json::<Response>()',
                    '    .await?;',
                ],
            ],
            [
                'self.customers.iter().filter(is_active).map(to_full_customer_name).sorted_by_key(name_length).for_each(print);',
                [
                    'self.customers',
                    '    .iter()',
                    '    .filter(is_active)',
                    '    .map(to_full_customer_name)',
                    '    .sorted_by_key(name_length)',
                    '    .for_each(print);',
                ],
            ],
        )
    })

    test('unfinished chains are indented even if they have no beginning', () => {
        const src =
            'let names = .iter().filter(is_active).map(to_full_customer_name).sorted_by_key(the_length_of_the_name'
        const lines = [
            'let names = .iter()',
            '    .filter(is_active)',
            '    .map(to_full_customer_name)',
            '    .sorted_by_key(the_length_of_the_name',
        ].map(e => '    ' + e)
        for (const [key, inserted] of [
            [',', ',|'],
            ['.', '.|'],
        ]) {
            assert.strictEqual(
                type('fn f() {\n    |\n}', src + key),
                `fn f() {\n${lines.join('\n')}${inserted})\n}`,
            )
        }
    })

    test('chains stay on one line if the arguments of the last call are long', () => {
        assertBroken(
            [
                'let x = customers.find(first).update(customer_identifier, new_shipping_address, new_billing_address, phone);',
                [
                    'let x = customers.find(first).update(',
                    '    customer_identifier,',
                    '    new_shipping_address,',
                    '    new_billing_address,',
                    '    phone,',
                    ');',
                ],
            ],
            [
                'let r = customers.find(customer_identifier).context("The customer could not be found because the identifier is missing from the database.")?;',
                [
                    'let r = customers.find(customer_identifier).context(',
                    '    "The customer could not be found because the identifier is missing from the database.",',
                    ')?;',
                ],
            ],
        )
    })

    test('calls have one argument per line', () => {
        assertBroken(
            [
                'let customer = create_customer(first_name, last_name, shipping_address, billing_address, phone_number, mail);',
                [
                    'let customer = create_customer(',
                    '    first_name,',
                    '    last_name,',
                    '    shipping_address,',
                    '    billing_address,',
                    '    phone_number,',
                    '    mail,',
                    ');',
                ],
            ],
            [
                'let customer = create_customer(first_name, create_address(street_name, house_number, postal_code, city), phone);',
                [
                    'let customer = create_customer(',
                    '    first_name,',
                    '    create_address(street_name, house_number, postal_code, city),',
                    '    phone,',
                    ');',
                ],
            ],
            [
                'return Some(create_customer(first_name, last_name, shipping_address, billing_address, phone_number_value));',
                [
                    'return Some(create_customer(',
                    '    first_name,',
                    '    last_name,',
                    '    shipping_address,',
                    '    billing_address,',
                    '    phone_number_value,',
                    '));',
                ],
            ],
            [
                'let customer = create_customer(first_name, last_name, shipping_address, billing_address, phone_number).await?;',
                [
                    'let customer = create_customer(',
                    '    first_name,',
                    '    last_name,',
                    '    shipping_address,',
                    '    billing_address,',
                    '    phone_number,',
                    ')',
                    '.await?;',
                ],
            ],
        )
    })

    test('short expressions are moved below a long assignment', () => {
        assertBroken([
            'let updated_customer_information: CustomerInformation = update_customer(customer_identifier, phone_number);',
            [
                'let updated_customer_information: CustomerInformation =',
                '    update_customer(customer_identifier, phone_number);',
            ],
        ])
    })

    test('struct literals have one field per line', () => {
        assertBroken(
            [
                'let customer = Customer { first_name, last_name, address: shipping_address, phone: phone_number, email: mail_address };',
                [
                    'let customer = Customer {',
                    '    first_name,',
                    '    last_name,',
                    '    address: shipping_address,',
                    '    phone: phone_number,',
                    '    email: mail_address,',
                    '};',
                ],
            ],
            [
                'let id = insert(Customer { first_name, last_name, address: shipping_address, phone: phone_number, email });',
                [
                    'let id = insert(Customer {',
                    '    first_name,',
                    '    last_name,',
                    '    address: shipping_address,',
                    '    phone: phone_number,',
                    '    email,',
                    '});',
                ],
            ],
            [
                'let id = insert(table, Customer { first_name, last_name, address: shipping_address, phone: phone_number, email });',
                [
                    'let id = insert(',
                    '    table,',
                    '    Customer {',
                    '        first_name,',
                    '        last_name,',
                    '        address: shipping_address,',
                    '        phone: phone_number,',
                    '        email,',
                    '    },',
                    ');',
                ],
            ],
        )
    })

    test('function signatures have one parameter per line', () => {
        assert.strictEqual(
            type(
                '|\n',
                'pub fn create_customer<T: Database>(database: &T, names: HashMap<K, V>, address: Address) -> Result<Customer> {',
            ),
            'pub fn create_customer<T: Database>(\n    database: &T,\n    names: HashMap<K, V>,\n    address: Address,\n) -> Result<Customer> {|}\n',
        )
        assert.strictEqual(
            type(
                '|\n',
                'pub fn create_the_customer_from_the_database_by_identifier(id: Id) -> Result<HashMap<CustomerId, Customer>> {',
            ),
            'pub fn create_the_customer_from_the_database_by_identifier(\n    id: Id,\n) -> Result<HashMap<CustomerId, Customer>> {|}\n',
        )
    })

    test('braces are added to closures and match arms', () => {
        assertBroken([
            'customers.for_each(|customer| update_customer(customer.identifier, customer.shipping_address, customer.phone));',
            [
                'customers.for_each(|customer| {',
                '    update_customer(customer.identifier, customer.shipping_address, customer.phone)',
                '});',
            ],
        ])
        assert.strictEqual(
            type(
                'fn f() {\n    match x {\n        |\n    }\n}',
                'Some(CustomerEvent::ShippingAddressChanged(customer_identifier)) => update_address(customer_identifier, new_one), ',
            ),
            'fn f() {\n    match x {\n        Some(CustomerEvent::ShippingAddressChanged(customer_identifier)) => {\n            update_address(customer_identifier, new_one)\n        }\n        |\n    }\n}',
        )
    })

    test('strings are continued without changing their value', () => {
        assertBroken(
            [
                'let message = "The customer could not be created because the shipping address is missing a postal code. Please try again later, or call us.";',
                [
                    'let message = "The customer could not be created because the shipping address is missing a \\',
                    '               postal code. Please try again later, or call us.";',
                ],
            ],
            [
                'return Err(Error::new("The customer could not be created because the shipping address is missing a postal code, sorry."));',
                [
                    'return Err(Error::new(',
                    '    "The customer could not be created because the shipping address is missing a postal code, \\',
                    '     sorry.",',
                    '));',
                ],
            ],
        )
        const words = 'ab  c d'.repeat(40)
        const actual = type('fn f() {\n    |\n}', `let x = "${words}";`)
        assert.ok(actual.split('\n').every(e => e.length <= LIMIT))
        assert.ok(actual.replace(/\\\n\s*/g, '').includes(`"${words}"`))
    })

    test('conditions have one operand per line', () => {
        assertBroken(
            [
                'let is_valid = customer.is_active && customer.has_address && customer.has_phone_number && customer.has_mail_address && x;',
                [
                    'let is_valid = customer.is_active',
                    '    && customer.has_address',
                    '    && customer.has_phone_number',
                    '    && customer.has_mail_address',
                    '    && x;',
                ],
            ],
            [
                'let ok = customer.is_active && customer.has_address || customer.has_phone_number && customer.has_mail_address_x;',
                [
                    'let ok = customer.is_active && customer.has_address',
                    '    || customer.has_phone_number && customer.has_mail_address_x;',
                ],
            ],
            [
                'if customer.is_active && customer.has_address && customer.has_phone_number && customer.has_mail_address && x {}',
                [
                    'if customer.is_active',
                    '    && customer.has_address',
                    '    && customer.has_phone_number',
                    '    && customer.has_mail_address',
                    '    && x',
                    '{}',
                ],
            ],
        )
        // the block may already exist
        assert.strictEqual(
            type(
                'fn f() {\n    if | {}\n}',
                'customer.is_active && customer.has_address && customer.has_phone_number && customer.has_mail_address && x',
            ),
            'fn f() {\n    if customer.is_active\n        && customer.has_address\n        && customer.has_phone_number\n        && customer.has_mail_address\n        && x|\n    {}\n}',
        )
    })

    test('values of macros and short items share lines', () => {
        assertBroken(
            [
                'println!("{} {} {} {}", customer.first_name, customer.last_name, customer.shipping_address, customer.phone);',
                [
                    'println!(',
                    '    "{} {} {} {}",',
                    '    customer.first_name, customer.last_name, customer.shipping_address, customer.phone',
                    ');',
                ],
            ],
            [
                'let v = vec![100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 170, 180];',
                [
                    'let v = vec![',
                    '    100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 170,',
                    '    180,',
                    '];',
                ],
            ],
            [
                'let v = vec![first_customer_name, second_customer_name, third_customer_name, fourth_customer_name, fifth_one];',
                [
                    'let v = vec![',
                    '    first_customer_name,',
                    '    second_customer_name,',
                    '    third_customer_name,',
                    '    fourth_customer_name,',
                    '    fifth_one,',
                    '];',
                ],
            ],
        )
    })

    test('some lines are left as is', () => {
        assertKept(
            '// The customer could not be created, since the address (a, b, c) is missing in a.b().c().d().e().f()',
            'let total = order.price_of_everything + order.shipping_costs_to_address + order.taxes_of_country + order.fee;',
            'let path = "https://example.com/a/very/long/address/without/any/spaces/that/can/not/be/continued/in/a/line";',
            'let customer = customers[customer_identifier_of_the_first_customer_in_the_database_that_has_a_long_identifier];',
        )
        const macro =
            '$a => { create_customer(first_name, last_name, shipping_address, billing_address, phone_number) }'
        assert.strictEqual(
            type('macro_rules! m {\n    ($a:expr) => {\n        |\n    }\n}', macro),
            `macro_rules! m {\n    ($a:expr) => {\n        ${macro}|\n    }\n}`,
        )
        // code after the cursor
        const src = `fn f() {\n    foo(a|, ${'b, '.repeat(40)}c);\n}`
        assert.strictEqual(type(src, '.b'), src.replace('|', '.b|'))
    })

    test('commas begin the next item in a list with one item per line', () => {
        for (const [src, keys, expected] of [
            ['foo(\n    a|\n);', ',', 'foo(\n    a,\n    |\n);'],
            ['foo(\n    a|\n);', ', b', 'foo(\n    a,\n    b|\n);'],
            ['foo(\n    a|\n);', ',b,c', 'foo(\n    a,\n    b,\n    c|\n);'],
            ['foo(\n    a < b|\n);', ',', 'foo(\n    a < b,\n    |\n);'],
            [
                'struct A {\n    a: HashMap<K|\n}',
                ', V>, ',
                'struct A {\n    a: HashMap<K, V>,\n    |\n}',
            ],
            ['fn f(\n    a: u8|\n) {}', ',', 'fn f(\n    a: u8,\n    |\n) {}'],
            ['match x {\n    A => 1|\n}', ',', 'match x {\n    A => 1,\n    |\n}'],
            // already has more items
            ['foo(\n    a|\n    b,\n);', ', ', 'foo(\n    a, |\n    b,\n);'],
            ['foo(\n    a, b|\n);', ', ', 'foo(\n    a, b, |\n);'],
            // not a list
            ['foo(a|);', ', ', 'foo(a, |);'],
            ['use a::{\n    b|\n};', ', ', 'use a::{\n    b, |\n};'],
        ] as const) {
            assert.strictEqual(type(`fn f() {\n${src}\n}`, keys), `fn f() {\n${expected}\n}`)
        }
    })

    test('closing brackets leave a list with one item per line', () => {
        for (const [src, keys, expected] of [
            ['foo(\n    a|\n);', ')', 'foo(\n    a,\n)|;'],
            ['foo(\n    a,\n    |\n);', ')', 'foo(\n    a,\n)|;'],
            ['foo(\n    a|\n);', '(b)', 'foo(\n    a(b)|\n);'],
            ['foo(\n    a|\n);', '(b))', 'foo(\n    a(b),\n)|;'],
            ['println!(\n    "a"|\n);', ')', 'println!(\n    "a"\n)|;'],
            ['let x = (\n    a + b|\n);', ')', 'let x = (\n    a + b\n)|;'], // not a tuple
            ['let x = A {\n    ..b|\n};', '}', 'let x = A {\n    ..b\n}|;'],
            ['let x = A {\n    b|\n};', '}', 'let x = A {\n    b,\n}|;'],
        ] as const) {
            assert.strictEqual(type(`fn f() {\n${src}\n}`, keys), `fn f() {\n${expected}\n}`)
        }
    })

    test('chains and conditions are continued in the next line', () => {
        for (const [src, keys, expected] of [
            ['a\n    .b()|;', '.c()', 'a\n    .b()\n    .c()|;'],
            ['foo(\n    a,\n)|;', '.b()', 'foo(\n    a,\n)\n.b()|;'],
            ['a.b(\n    a,\n)|;', '.b()', 'a.b(\n    a,\n).b()|;'],
            ['a.b()|;', '.c()', 'a.b().c()|;'],
            ['let x = a\n    && b|;', ' && c', 'let x = a\n    && b\n    && c|;'],
            ['let x = a\n    && b|;', ' & c', 'let x = a\n    && b & c|;'],
            ['if a\n    && b|', ' {', 'if a\n    && b\n{|}'],
        ] as const) {
            assert.strictEqual(type(`fn f() {\n${src}\n}`, keys), `fn f() {\n${expected}\n}`)
        }
    })

    test('the line separator of the file is used', () => {
        assert.strictEqual(
            type('fn f() {\r\n    foo(\r\n        a|\r\n    );\r\n}', ',b)', '\r\n'),
            'fn f() {\r\n    foo(\r\n        a,\r\n        b,\r\n    )|;\r\n}',
        )
    })

    test('the maximum length of a line is read from its configuration', () => {
        for (const [src, expected] of [
            ['max_width = 80', 80],
            ['edition = "2021"\r\n  max_width=120 # wide\r\n', 120],
            ['# max_width = 80', undefined],
            ['comment_max_width = 80', undefined],
            ['max_width = "a"', undefined],
            ['', undefined],
        ] as const) {
            assert.strictEqual(readRustLimit(src), expected, src)
        }
    })
})
