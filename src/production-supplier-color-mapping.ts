import { readJson, object, onlyKeys, requiredText, integer } from './config.js';
import { WorkerError } from './model.js';

export type VerifiedSupplierColor = {
  templateId: number;
  code: string;
  mockupifyColorName: string;
  approvedBy: string;
  evidence: string;
};
export type VerifiedSupplierColors = ReadonlyMap<string, VerifiedSupplierColor>;
export function supplierColorKey(templateId: number, code: string) {
  return `${templateId}:${code}`;
}

/**
 * Supplier codes do not exist in Mockupify's color API. Every translation
 * must be independently evidenced and bound to the exact approved template.
 * Merely generating a suggested mapping is not approval.
 */
export function parseVerifiedSupplierColors(input: unknown): VerifiedSupplierColors {
  const doc = object(input, 'Verified supplier-to-Mockupify colors');
  onlyKeys(doc, ['schemaVersion', 'entries'], 'Verified supplier-to-Mockupify colors');
  if (doc.schemaVersion !== 1 || !Array.isArray(doc.entries) || doc.entries.length > 3000) {
    throw new WorkerError('SUPPLIER_COLOR_MAPPING_SCHEMA', 'Provide a bounded version 1 verified supplier color map.');
  }
  const resolved = new Map<string, VerifiedSupplierColor>();
  for (const entry of doc.entries) {
    const data = object(entry, 'Verified supplier color entry');
    onlyKeys(data, ['templateId', 'code', 'mockupifyColorName', 'approvedBy', 'evidence'],
      'Verified supplier color entry');
    const templateId = integer(data.templateId, 'Exact Mockupify template ID', 1, Number.MAX_SAFE_INTEGER);
    const code = requiredText(data.code, 'Supplier color code');
    if (!/^\d{2}$/u.test(code)) {
      throw new WorkerError('SUPPLIER_COLOR_MAPPING_CODE', 'Preserve the exact two-digit supplier color code including leading zeroes.');
    }
    const value: VerifiedSupplierColor = {
      templateId, code,
      mockupifyColorName: requiredText(data.mockupifyColorName, 'Exact Mockupify color name'),
      approvedBy: requiredText(data.approvedBy, 'Supplier color mapping approver'),
      evidence: requiredText(data.evidence, 'Independent supplier color name evidence'),
    };
    const key = supplierColorKey(templateId, code);
    if (resolved.has(key)) {
      throw new WorkerError('SUPPLIER_COLOR_MAPPING_DUPLICATE', 'Supplier code and Mockupify template pair is repeated.');
    }
    resolved.set(key, value);
  }
  return resolved;
}

export function readVerifiedSupplierColors(path: string): VerifiedSupplierColors {
  return parseVerifiedSupplierColors(readJson(path, 'verified supplier-to-Mockupify color mappings'));
}
