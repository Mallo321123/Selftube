import { expect, it } from 'vitest';
import { ytErrorMessage } from './dataapi.js';

it('explains a missing channel instead of mentioning Google+', () => {
  const old = { message: "The caller's YouTube account is not connected to Google+.", errors: [{ reason: 'ineligibleAccount' }] };
  expect(ytErrorMessage(403, old)).toMatch(/keinen YouTube-Kanal/);
  expect(ytErrorMessage(403, { message: old.message })).toMatch(/keinen YouTube-Kanal/);
  expect(ytErrorMessage(401, { errors: [{ reason: 'youtubeSignupRequired' }] })).toMatch(/keinen YouTube-Kanal/);
  expect(ytErrorMessage(400, { message: 'Other' })).toBe('YouTube API: Other');
  expect(ytErrorMessage(500, undefined)).toBe('YouTube API: 500');
});
