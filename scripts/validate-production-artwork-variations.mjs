import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readJson } from '../dist/src/config.js';
import { parseArtworkConfig } from '../dist/src/production-artwork-config.js';

function plan(configPath) {
  const stdout = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/src/cli.js',
    'production-queue-plan', '--json', '--details', '--config', configPath], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(stdout);
}

function validate() {
  const { TEES4_PRODUCTION_QUEUE_DATABASE: queue, TEES4_PRODUCTION_ARTWORK_CONFIG: config, TEES4_DATABASE: registry } = process.env;
  if (!queue || !config || !registry) {
    throw new Error('Set TEES4_PRODUCTION_QUEUE_DATABASE, TEES4_DATABASE, and TEES4_PRODUCTION_ARTWORK_CONFIG to the existing scratch queue, registry, and artwork configuration.');
  }
  const original = readJson(config, 'current artwork configuration');
  const checked = parseArtworkConfig(original);
  if (checked.garmentVariations.get('Adult Shirt') !== 'Adult') {
    throw new Error('The current configuration must have the approved Adult Shirt mapping.');
  }
  const { garmentVariations: additions } = readJson('config/production-artwork-variations.json', 'reviewed garment variations');
  const garmentVariations = { ...original.garmentVariations };
  for (const [garment, variation] of Object.entries(additions)) {
    if (Object.hasOwn(garmentVariations, garment) && garmentVariations[garment] !== variation) {
      throw new Error(`Review the conflicting existing mapping for ${garment} before applying the update.`);
    }
    garmentVariations[garment] = variation;
  }
  const updated = { ...original, garmentVariations };
  parseArtworkConfig(updated);

  const before = plan(config);
  if (before.discoveryIssue || before.registry !== 'read') {
    throw new Error(`The scratch queue and evidence must be current. Before counts: ${JSON.stringify(before.summary.byStatus)}. ` +
      `Scan: ${before.discoveryIssue ?? 'current'}. Registry: ${before.registry}. Evidence: ${before.diagnostics.map(({ code }) => code).join(', ')}.`);
  }
  const directory = mkdtempSync(join(dirname(resolve(queue)), 'artwork-variations-'));
  const updatedConfig = join(directory, 'artwork-config.json');
  writeFileSync(updatedConfig, JSON.stringify(updated, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const after = plan(updatedConfig);
  if (after.discoveryIssue || after.registry !== 'read' || !isDeepStrictEqual(before.diagnostics, after.diagnostics) ||
      !isDeepStrictEqual(before.scan, after.scan) || !isDeepStrictEqual(before.coverage, after.coverage) ||
      !isDeepStrictEqual(before.results.map(row => [row.id, row.source, row.claims]), after.results.map(row => [row.id, row.source, row.claims]))) {
    throw new Error('The scratch queue, registry, or evidence changed during validation.');
  }
  const statuses = [...new Set([...Object.keys(before.summary.byStatus), ...Object.keys(after.summary.byStatus)])].sort();
  return {
    scan: after.scan.run,
    verifiedShopifyProducts: after.coverage.verificationProducts,
    updatedConfig,
    diagnostics: after.diagnostics,
    assignments: { before: before.summary.assignments, after: after.summary.assignments },
    counts: statuses.map(status => ({
      status, before: before.summary.byStatus[status] ?? 0, after: after.summary.byStatus[status] ?? 0,
    })),
  };
}

try {
  console.log(JSON.stringify(validate(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
