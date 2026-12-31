import {expect, test} from 'vitest';
import {taskkillArgs} from '../src/runtime-process.js';

test('taskkillArgs forces termination of the whole process tree', () => {
    expect(taskkillArgs(4242)).toEqual(['/pid', '4242', '/T', '/F']);
});
