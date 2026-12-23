import { describe, expect, it } from '@jest/globals';

import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from '@platform/http/api/pagination';

describe('pagination constants', () => {
  it('defines sensible default and max page sizes', () => {
    expect(DEFAULT_PAGE_SIZE).toBe(20);
    expect(MAX_PAGE_SIZE).toBe(100);
    expect(DEFAULT_PAGE_SIZE).toBeLessThanOrEqual(MAX_PAGE_SIZE);
  });
});
