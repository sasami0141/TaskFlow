const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const gasCode = [
    fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.gs'), 'utf8'),
    fs.readFileSync(path.join(__dirname, '..', 'gas', 'AnimeTsundoku.gs'), 'utf8')
].join('\n');

function createGasHarness() {
    const properties = { TASKFLOW_API_KEY: 'test-api-key' };
    const sheetCalls = [];
    const sheets = {};

    function createSheet(name) {
        return {
            clearContents() {
                sheetCalls.push({ name, operation: 'clearContents' });
            },
            getRange(row, column, rowCount, columnCount) {
                return {
                    setNumberFormat(format) {
                        sheetCalls.push({ name, operation: 'setNumberFormat', format });
                    },
                    setValues(values) {
                        sheetCalls.push({
                            name,
                            operation: 'setValues',
                            row,
                            column,
                            rowCount,
                            columnCount,
                            values
                        });
                    }
                };
            }
        };
    }

    const spreadsheet = {
        getSheetByName(name) {
            sheetCalls.push({ name, operation: 'getSheetByName' });
            return sheets[name] || null;
        },
        insertSheet(name) {
            sheetCalls.push({ name, operation: 'insertSheet' });
            sheets[name] = createSheet(name);
            return sheets[name];
        }
    };
    const context = {
        PropertiesService: {
            getScriptProperties: () => ({
                getProperty: key => properties[key] || '',
                setProperty: (key, value) => { properties[key] = value; },
                deleteProperty: key => { delete properties[key]; }
            })
        },
        SpreadsheetApp: {
            getActiveSpreadsheet: () => spreadsheet
        },
        ContentService: {
            MimeType: { JSON: 'application/json' },
            createTextOutput: content => ({
                content,
                setMimeType() { return this; }
            })
        },
        console: { error() {} }
    };
    vm.runInNewContext(gasCode, context);

    return { context, properties, sheetCalls };
}

function post(context, request) {
    return JSON.parse(context.doPost({
        postData: { contents: JSON.stringify(request) }
    }).content);
}

test('requires the configured API key before handling an Anime snapshot', () => {
    const { context, sheetCalls } = createGasHarness();

    const response = post(context, {
        apiKey: 'wrong-key',
        action: 'animeSnapshot',
        records: [{ id: 'anime-1' }]
    });

    assert.deepEqual(JSON.parse(JSON.stringify(response)), {
        ok: false,
        error: 'Unauthorized.'
    });
    assert.deepEqual(sheetCalls, []);
});

test('rejects invalid Anime snapshots before accessing or mutating any sheet', () => {
    const { context, sheetCalls } = createGasHarness();

    const response = post(context, {
        apiKey: 'test-api-key',
        action: 'animeSnapshot',
        records: [{ id: 'anime-1' }, { id: 'anime-1' }]
    });

    assert.deepEqual(JSON.parse(JSON.stringify(response)), {
        ok: false,
        error: 'Invalid Anime snapshot payload.'
    });
    assert.deepEqual(sheetCalls, []);
});

test('writes the Anime snapshot only to its dedicated sheet with safe text cells', () => {
    const { context, sheetCalls } = createGasHarness();
    const record = { id: '=1+1', title: 'Example Anime', status: 'reading' };

    const response = post(context, {
        apiKey: 'test-api-key',
        action: 'animeSnapshot',
        records: [record]
    });

    assert.deepEqual(JSON.parse(JSON.stringify(response)), { ok: true, recordCount: 1 });
    assert.deepEqual(sheetCalls.map(call => call.name), [
        'Anime Tsundoku',
        'Anime Tsundoku',
        'Anime Tsundoku',
        'Anime Tsundoku',
        'Anime Tsundoku'
    ]);
    assert.deepEqual(
        JSON.parse(JSON.stringify(
            sheetCalls.filter(call => call.operation === 'setValues').map(call => call.values)
        )),
        [
            [
                ['id', 'recordJson'],
                ["'=1+1", JSON.stringify(record)]
            ]
        ]
    );
    assert.equal(sheetCalls.find(call => call.operation === 'setNumberFormat').format, '@');
    assert.equal(sheetCalls.some(call => call.name === 'tasks' || call.name === '_notification_log'), false);
});

test('preserves the existing TaskFlow task route and notification setting behavior', () => {
    const { context, properties, sheetCalls } = createGasHarness();

    const response = post(context, {
        apiKey: 'test-api-key',
        tasks: [{ id: 'task-1', title: 'Existing task' }],
        notificationEmail: 'notify@example.com'
    });

    assert.deepEqual(JSON.parse(JSON.stringify(response)), { ok: true, taskCount: 1 });
    assert.equal(properties.TASKFLOW_NOTIFICATION_EMAIL, 'notify@example.com');
    assert.equal(sheetCalls.some(call => call.name === 'tasks' && call.operation === 'clearContents'), true);
    assert.equal(sheetCalls.some(call => call.name === 'Anime Tsundoku'), false);
});
