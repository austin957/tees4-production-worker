import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesAcceptedMockupifyTags, matchesAcceptedMockupifyTitle } from '../src/mockupify-output-presentation.js';
import { matchesInitialDescription } from '../src/mockupify-description.js';

const requiredTags = ['Jobs & Professions', 'Skilled Trades', 'adjust'];

test('accept the exact Row 15 Shopify title, known template tags and visible designer credit', () => {
  assert.equal(matchesAcceptedMockupifyTitle('Stars, Stripes & Sparks Tee', 'Stars, Stripes & Sparks', 'Adult Shirt'), true);
  assert.equal(matchesAcceptedMockupifyTags([...requiredTags, 'stock', 'readytobuy', 'adult', '202'], requiredTags, 'Adult Shirt'), true);
  assert.equal(matchesInitialDescription(
    '<p>Bring a little star-spangled spark to your day!</p><p>Designed by Tees-4</p>',
    'Bring a little star-spangled spark to your day!\n\nDesigned by Tees-4'), true);
});

test('do not accept an arbitrary title suffix, another garment, or wrong core title', () => {
  assert.equal(matchesAcceptedMockupifyTitle('Stars, Stripes & Sparks Tee Extra', 'Stars, Stripes & Sparks', 'Adult Shirt'), false);
  assert.equal(matchesAcceptedMockupifyTitle('Other Tee', 'Stars, Stripes & Sparks', 'Adult Shirt'), false);
  assert.equal(matchesAcceptedMockupifyTitle('Stars, Stripes & Sparks Tee', 'Stars, Stripes & Sparks', 'Youth Shirt'), false);
  assert.equal(matchesAcceptedMockupifyTitle('Stars, Stripes & Sparks', 'Stars, Stripes & Sparks', 'Youth Shirt'), true);
});

test('do not accept missing, duplicated or unexpected tags', () => {
  assert.equal(matchesAcceptedMockupifyTags(['Jobs & Professions', 'adjust'], requiredTags, 'Adult Shirt'), false);
  assert.equal(matchesAcceptedMockupifyTags([...requiredTags, 'unreviewed'], requiredTags, 'Adult Shirt'), false);
  assert.equal(matchesAcceptedMockupifyTags([...requiredTags, 'adjust'], requiredTags, 'Adult Shirt'), false);
  assert.equal(matchesAcceptedMockupifyTags([...requiredTags, 'adult'], requiredTags, 'Youth Shirt'), false);
});

test('designer attribution must remain exactly present', () => {
  assert.equal(matchesInitialDescription('<p>Bring a little star-spangled spark to your day!</p>',
    'Bring a little star-spangled spark to your day!\n\nDesigned by Tees-4'), false);
});
