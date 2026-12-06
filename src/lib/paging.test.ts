import { expect, test } from 'vitest';
import { getPageSizeOption, getPageSizeValue, parsePageSizeOption } from './paging';

test('parses only the offered page sizes', () => {
  expect(parsePageSizeOption('50')).toBe('50');
  expect(parsePageSizeOption('all')).toBe('all');
  expect(parsePageSizeOption('1000000')).toBeUndefined();
  expect(parsePageSizeOption(undefined)).toBeUndefined();
});

test('maps options to request sizes and back', () => {
  expect(getPageSizeValue('100')).toBe(100);
  expect(getPageSizeValue('all')).toBe(10000);
  expect(getPageSizeValue(undefined)).toBeUndefined();
  expect(getPageSizeOption(10000)).toBe('all');
  expect(getPageSizeOption('50')).toBe('50');
  expect(getPageSizeOption(25)).toBe('20');
});
