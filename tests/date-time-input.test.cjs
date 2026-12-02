const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appCore = fs.readFileSync(path.join(__dirname, '..', 'js', 'app_core.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFunction(name) {
    const start = appCore.indexOf('function ' + name + '(');
    assert.notEqual(start, -1, name + ' must exist');
    let depth = 0;
    for (let index = start; index < appCore.length; index++) {
        if (appCore[index] === '{') depth++;
        if (appCore[index] === '}' && --depth === 0) return appCore.slice(start, index + 1);
    }
    throw new Error(name + ' is not well formed');
}

test('date and optional time values round-trip without adding an implicit time', () => {
    const context = {};
    vm.runInNewContext(
        extractFunction('splitDateTimeInputValue') +
        extractFunction('combineDateTimeInputValue'),
        context
    );

    const dateOnly = context.splitDateTimeInputValue('2026-12-02');
    assert.equal(dateOnly.date, '2026-12-02');
    assert.equal(dateOnly.time, '');
    assert.equal(context.combineDateTimeInputValue(dateOnly.date, dateOnly.time), '2026-12-02');

    const timedValue = context.splitDateTimeInputValue('2026-12-02T18:45');
    assert.equal(timedValue.date, '2026-12-02');
    assert.equal(timedValue.time, '18:45');
    assert.equal(context.combineDateTimeInputValue(timedValue.date, timedValue.time), '2026-12-02T18:45');
    assert.equal(context.combineDateTimeInputValue('', '18:45'), '');
});

test('task form exposes optional time fields beside date-only inputs', () => {
    assert.match(html, /type="date" id="task-start"/);
    assert.match(html, /type="time" id="task-start-time"/);
    assert.match(html, /type="date" id="task-deadline"/);
    assert.match(html, /type="time" id="task-deadline-time"/);
    assert.match(html, /開始時刻（任意）/);
    assert.match(html, /期限時刻（任意）/);
    assert.match(appCore, /startDate,\s*deadline,\s*deadlineAt: deadline && deadline\.includes\('T'\)/);
    assert.match(appCore, /splitDateTimeInputValue\(task && task\.startDate\)/);
    assert.match(appCore, /splitDateTimeInputValue\(task \? task\.deadline : defaultDateStr\)/);
    assert.match(appCore, /getElementById\('task-start-time'\)\.value = startParts\.time/);
    assert.match(appCore, /getElementById\('task-deadline-time'\)\.value = deadlineParts\.time/);
});
