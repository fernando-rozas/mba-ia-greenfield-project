import { generateVideoSlug, VIDEO_SLUG_LENGTH } from './slug.util';

describe('generateVideoSlug', () => {
  it('returns an 11-char URL-safe slug', () => {
    const slug = generateVideoSlug();
    expect(slug).toHaveLength(VIDEO_SLUG_LENGTH);
    expect(slug).toMatch(/^[A-Za-z0-9_-]{11}$/);
  });

  it('produces distinct values', () => {
    const slugs = new Set(Array.from({ length: 1000 }, generateVideoSlug));
    expect(slugs.size).toBe(1000);
  });
});
