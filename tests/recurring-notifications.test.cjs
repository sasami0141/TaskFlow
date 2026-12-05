const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appCore = fs.readFileSync(path.join(__dirname, '..', 'js', 'app_core.js'), 'utf8');
const gasCode = fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.gs'), 'utf8');

function extractFunction(source, name) {
    const start = source.indexOf('function ' + name + '(');
    assert.notEqual(start, -1, name + ' must exist');
    let depth = 0;
    let began = false;
    for (let index = start; index < source.length; index++) {
        if (source[index] === '{') {
            depth++;
            began = true;
        } else if (source[index] === '}') {
            depth--;
            if (began && depth === 0) return source.slice(start, index + 1);
        }
    }
    throw new Error(name + ' is not well formed');
}

test('recurring app values advance daily, weekly, monthly, and month-end', () => {
    const calculateDate = extractFunction(appCore, 'calculateDate');
    const calculateAbsoluteDate = extractFunction(appCore, 'calculateAbsoluteDate');
    const shiftDateOnlyValue = extractFunction(appCore, 'shiftDateOnlyValue');
    const context = { Date };
    vm.runInNewContext(calculateDate + calculateAbsoluteDate + shiftDateOnlyValue, context);

    assert.equal(context.shiftDateOnlyValue('2026-01-31', 'monthly'), '2026-02-28');
    assert.equal(context.shiftDateOnlyValue('2026-12-31', 'monthly'), '2027-01-31');
    assert.equal(context.shiftDateOnlyValue('2026-03-01', 'daily'), '2026-03-02');
    assert.equal(context.shiftDateOnlyValue('2026-03-01', 'weekly'), '2026-03-08');
});

test('next recurring task preserves A/B/custom notification and shifts extra dates', () => {
    const getNextRecurringTask = extractFunction(appCore, 'getNextRecurringTask');
    const calculateDate = extractFunction(appCore, 'calculateDate');
    const calculateAbsoluteDate = extractFunction(appCore, 'calculateAbsoluteDate');
    const shiftDateOnlyValue = extractFunction(appCore, 'shiftDateOnlyValue');
    let nextId = 0;
    const context = {
        Date,
        generateId: () => 'next-' + (++nextId)
    };
    vm.runInNewContext(
        calculateDate + calculateAbsoluteDate + shiftDateOnlyValue + getNextRecurringTask,
        context
    );

    const daily = context.getNextRecurringTask({
        id: 'first',
        title: 'Task',
        deadline: '2026-03-01',
        deadlineAt: '',
        recurring: 'daily',
        notificationMode: 'deadlineMorning',
        notificationAt: '',
        extraDates: ['2026-03-03']
    });
    assert.equal(daily.deadline, '2026-03-02');
    assert.equal(daily.deadlineAt, '');
    assert.equal(daily.notificationMode, 'deadlineMorning');
    assert.deepEqual(Array.from(daily.extraDates), ['2026-03-04']);
    assert.equal(daily.id, 'next-1');

    const weekly = context.getNextRecurringTask({
        id: 'weekly',
        title: 'Weekly',
        deadline: '2026-03-01',
        recurring: 'weekly',
        notificationMode: 'within24h'
    });
    assert.equal(weekly.deadline, '2026-03-08');
    assert.equal(weekly.notificationMode, 'within24h');

    const monthly = context.getNextRecurringTask({
        id: 'monthly',
        title: 'Monthly',
        deadline: '2026-01-31',
        recurring: 'monthly',
        notificationMode: 'deadlineMorning'
    });
    assert.equal(monthly.deadline, '2026-02-28');
    assert.equal(monthly.notificationMode, 'deadlineMorning');
    assert.notEqual(daily.id, weekly.id);
    assert.notEqual(weekly.id, monthly.id);

    const custom = context.getNextRecurringTask({
        id: 'first',
        title: 'Custom',
        deadline: '2026-03-01T12:00',
        deadlineAt: '2026-02-28T15:00:00.000Z',
        recurring: 'weekly',
        notificationMode: 'custom',
        notificationAt: '2026-03-01T03:00:00.000Z',
        extraDates: []
    });
    assert.equal(custom.notificationMode, 'custom');
    assert.equal(custom.notificationAt, '2026-03-08T03:00:00.000Z');
    assert.equal(custom.id, 'next-4');
});

test('task snapshot preserves recurrence fields for GAS notification scanning', () => {
    let writtenValues;
    const sheet = {
        clearContents: () => {},
        getRange: () => ({
            setNumberFormat: () => {},
            setValues: values => { writtenValues = values; }
        })
    };
    const context = {
        SpreadsheetApp: {
            getActiveSpreadsheet: () => ({
                getSheetByName: () => sheet,
                insertSheet: () => sheet
            })
        }
    };
    vm.runInNewContext(gasCode, context);

    context.writeTaskSnapshot([{
        id: 'occurrence-2',
        title: 'Weekly task',
        deadline: '2026-03-08',
        deadlineAt: '',
        recurring: 'weekly',
        completed: false,
        notificationMode: 'deadlineMorning',
        notificationAt: '',
        extraDates: ['2026-03-10']
    }]);

    const task = context.taskflowReadTask(writtenValues[1], writtenValues[0]);
    assert.equal(task.id, 'occurrence-2');
    assert.equal(task.recurring, 'weekly');
    assert.equal(task.notificationMode, 'deadlineMorning');
    assert.equal(task.deadlineIsDateOnly, true);
    assert.deepEqual(Array.from(task.extraDates), ['2026-03-10']);
});

test('GAS parses date-only deadlines and recognizes legacy primary keys', () => {
    const utilities = {
        parseDate: (value) => {
            const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
            assert.ok(match);
            return new Date(Date.UTC(
                Number(match[1]), Number(match[2]) - 1, Number(match[3]),
                Number(match[4]) - 9, Number(match[5])
            ));
        },
        formatDate: (date, timeZone, pattern) => {
            const parts = new Intl.DateTimeFormat('en-CA', {
                timeZone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                hourCycle: 'h23'
            }).formatToParts(date).reduce((result, part) => {
                result[part.type] = part.value;
                return result;
            }, {});
            if (pattern === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
            if (pattern === 'H') return String(Number(parts.hour));
            throw new Error('Unsupported test date format: ' + pattern);
        }
    };
    const context = { Utilities: utilities, TASKFLOW_TIME_ZONE: 'Asia/Tokyo' };
    vm.runInNewContext(gasCode, context);

    const deadline = context.taskflowParseTaskDeadline('', '2026-03-01');
    assert.equal(deadline.toISOString(), '2026-02-28T22:00:00.000Z');

    const task = {
        id: 'task-1',
        title: 'Repeat',
        deadline,
        notificationMode: 'within24h',
        notificationAt: '',
        recurring: 'daily'
    };
    const now = new Date('2026-02-28T20:00:00.000Z');
    const notice = context.taskflowGetEligibleNotice(task, now);
    assert.ok(notice);
    const oldLogKey = JSON.stringify(['task-1', 'within24h', deadline.toISOString()]);
    assert.equal(notice.key, oldLogKey);
});

test('date-only deadline-morning notices tolerate trigger delay after 07:00', () => {
    const utilities = {
        parseDate: (value) => {
            const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
            assert.ok(match);
            return new Date(Date.UTC(
                Number(match[1]), Number(match[2]) - 1, Number(match[3]),
                Number(match[4]) - 9, Number(match[5])
            ));
        },
        formatDate: (date, timeZone, pattern) => {
            const parts = new Intl.DateTimeFormat('en-CA', {
                timeZone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                hourCycle: 'h23'
            }).formatToParts(date).reduce((result, part) => {
                result[part.type] = part.value;
                return result;
            }, {});
            if (pattern === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
            if (pattern === 'H') return String(Number(parts.hour));
            throw new Error('Unsupported test date format: ' + pattern);
        }
    };
    const context = { Utilities: utilities, TASKFLOW_TIME_ZONE: 'Asia/Tokyo' };
    vm.runInNewContext(gasCode, context);
    const headers = [
        'id', 'title', 'deadline', 'deadlineAt', 'completed',
        'notificationMode', 'notificationAt', 'recurring', 'extraDates'
    ];
    const task = context.taskflowReadTask([
        'occurrence-1', 'Recurring task', '2026-03-01', '', false,
        'deadlineMorning', '', 'daily', '["2026-03-02"]'
    ], headers);

    assert.equal(task.deadlineIsDateOnly, true);
    assert.equal(task.recurring, 'daily');
    assert.deepEqual(Array.from(task.extraDates), ['2026-03-02']);
    assert.equal(
        context.taskflowGetEligibleNotice(task, new Date('2026-02-28T21:55:00.000Z')),
        null,
        'must not send before 07:00 Japan time'
    );
    assert.equal(
        context.taskflowGetEligibleNotice(
            Object.assign({}, task, { deadlineIsDateOnly: false }),
            new Date('2026-02-28T22:05:00.000Z')
        ),
        null,
        'without date-only metadata, the old deadline cutoff drops a delayed 07:05 scan'
    );
    const delayedNotice = context.taskflowGetEligibleNotice(
        task,
        new Date('2026-02-28T22:05:00.000Z')
    );
    assert.ok(delayedNotice, '07:05 Japan time is still within the deadline-morning window');
    assert.equal(
        context.taskflowGetEligibleNotice(
            Object.assign({}, task, { notificationMode: 'within24h' }),
            new Date('2026-02-28T22:05:00.000Z')
        ),
        null,
        'the 24-hour mode must retain the exact date-only deadline cutoff'
    );

    const timedTask = Object.assign({}, task, {
        id: 'timed-task',
        deadline: new Date('2026-02-28T23:00:00.000Z'),
        deadlineIsDateOnly: false
    });
    assert.equal(
        context.taskflowGetEligibleNotice(timedTask, new Date('2026-03-01T00:00:00.000Z')),
        null,
        'explicit deadlines must continue to cap the notification window'
    );

    const secondOccurrence = Object.assign({}, task, { id: 'occurrence-2' });
    const secondNotice = context.taskflowGetEligibleNotice(
        secondOccurrence,
        new Date('2026-02-28T22:05:00.000Z')
    );
    assert.ok(secondNotice);
    assert.notEqual(delayedNotice.key, secondNotice.key, 'each recurrence has an independent dedupe key');

    const extraDateNotices = context.taskflowGetEligibleNotices(
        task,
        new Date('2026-03-01T22:05:00.000Z')
    );
    assert.equal(extraDateNotices.length, 1, 'date-only extra dates can also notify after the 07:00 scan');
    assert.match(extraDateNotices[0].key, /extraDate/);
});
