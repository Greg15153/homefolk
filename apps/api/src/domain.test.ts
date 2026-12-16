import assert from 'node:assert/strict';
import test from 'node:test';
import {
  firstChoreDueDate,
  isCalendarDate,
  isDateOnOrBefore,
  isMondayDate,
  nextChoreDueDate,
  normalizeIngredientKey,
  portionsMatchServings,
} from './domain.js';

test('accepts a real Monday as a week start', () => {
  assert.equal(isMondayDate('2026-12-14'), true);
});

test('rejects non-Mondays and impossible dates', () => {
  assert.equal(isMondayDate('2026-12-13'), false);
  assert.equal(isMondayDate('2026-02-30'), false);
  assert.equal(isMondayDate('not-a-date'), false);
});

test('validates planned calendar dates without normalizing impossible dates', () => {
  assert.equal(isCalendarDate('2026-12-14'), true);
  assert.equal(isCalendarDate('2026-02-30'), false);
});

test('allows current and past workout dates but rejects future or invalid dates', () => {
  assert.equal(isDateOnOrBefore('2026-12-13', '2026-12-14'), true);
  assert.equal(isDateOnOrBefore('2026-12-14', '2026-12-14'), true);
  assert.equal(isDateOnOrBefore('2026-12-15', '2026-12-14'), false);
  assert.equal(isDateOnOrBefore('2026-02-30', '2026-12-14'), false);
});

test('schedules daily chores and weekly chores on or after their start date', () => {
  assert.equal(firstChoreDueDate('2026-12-14', 'daily', null), '2026-12-14');
  assert.equal(firstChoreDueDate('2026-12-14', 'weekly', 3), '2026-12-16');
  assert.equal(firstChoreDueDate('2026-12-14', 'weekly', 0), '2026-12-20');
});

test('schedules the next chore after completion without repeating missed periods', () => {
  assert.equal(nextChoreDueDate('2026-12-14', 'daily', null), '2026-12-15');
  assert.equal(nextChoreDueDate('2026-12-10', 'daily', null, '2026-12-14'), '2026-12-15');
  assert.equal(nextChoreDueDate('2026-12-16', 'weekly', 3), '2026-12-23');
  assert.equal(nextChoreDueDate('2026-12-09', 'weekly', 3, '2026-12-14'), '2026-12-16');
});

test('accepts equal halves and other valid portion splits', () => {
  assert.equal(portionsMatchServings(2, [1, 1]), true);
  assert.equal(portionsMatchServings(4, [1.5, 2.5]), true);
});

test('rejects portions that do not add up to the planned servings', () => {
  assert.equal(portionsMatchServings(2, [1, 0.5]), false);
});

test('aggregates equivalent ingredient variants but keeps different preparations distinct', () => {
  assert.equal(normalizeIngredientKey(' Tomatoes ', ' CHOPPED '), 'tomatoes::chopped');
  assert.equal(normalizeIngredientKey('tomatoes', 'chopped'), 'tomatoes::chopped');
  assert.notEqual(normalizeIngredientKey('tomatoes', 'chopped'), normalizeIngredientKey('tomatoes', 'whole'));
  assert.equal(normalizeIngredientKey('tomatoes'), 'tomatoes');
});
