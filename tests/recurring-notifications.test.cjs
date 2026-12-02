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
    const context = {
        Date,
        generateId: () => 'next-id'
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
        }
    };
    const context = { Utilities: utilities, TASKFLOW_TIME_ZONE: 'Asia/Tokyo' };
    vm.runInNewContext(gasCode, context);

    const deadline = context.taskflowParseTaskDeadline('', '2026-03-01');
    assert.equal(deadline.toISOString(), '2026-03-01T00:00:00.000Z');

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
