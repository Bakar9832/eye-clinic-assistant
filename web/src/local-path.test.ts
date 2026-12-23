import { localPath } from './local-path';

it.each([
  ['/assistant', '/assistant'],
  ['/calendar?type=FOLLOW_UP&start=x', '/calendar?type=FOLLOW_UP&start=x'],
  ['//other.site', null],
  ['/\\other.site', null],
  ['https://other.site', null],
  ['', null],
  [null, null],
])('localPath(%j) is %j', (next, expected) => {
  expect(localPath(next)).toBe(expected);
});
