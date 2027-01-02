import { FULL_ACCESS_ROLES } from '../logs/logs.service';
import { sanitizeExportRows } from '../common/storage/confidential-locators';
import { DocumentsService } from '../documents/documents.service';
import type { DocumentCaller } from '../documents/document-access.policy';
import { ACTIVE_DOCUMENT_WHERE, expiredWhere, expiringSoonWhere } from '../documents/document-expiry';
import {
  Injectable, NotFoundException, BadRequestException, ConflictException,
  ForbiddenException, Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PDFDocument = require('pdfkit') as typeof import('pdfkit');
import {
  Document, Packer, Paragraph, Table, TableRow, TableCell,
  TextRun, HeadingLevel, WidthType, AlignmentType,
} from 'docx';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagsService } from '../saas/feature-flags/feature-flags.service';
import { TENANT_SAFE_SOURCES } from '../saas/reports/runtime/report-sources';
import { ReportCaller, consistencyTerms, reportTenantOf, tableTenantPredicate } from './report-tenant-scope';
import { AGENCY_SCOPED_TABLES, agencyScopeSql, reportAgencyScope } from './report-agency-scope';
import { recordPlatformFinanceRead } from '../finance/platform-finance-audit';
import { responseColumnType } from './report-column-type';
import { MoneyColumnSpec, fitFontSize, formatMoneyCell, moneyColumnOf, moneyText } from './report-money-format';
import { aggregateOf, assertReportShapeValid, groupedOrderTerms, type ShapeColumn } from './report-shape';
import { tServer, ServerLocale } from '../common/i18n/server-translate';
import { inReportSnapshot } from './report-snapshot';
import { HistoricalOrphanSummary, orphanRuleFor, orphanSummaryOf, orphanSummarySelect, parentExistsSql, parentMissingSql } from './historical-orphans';
import { formatDisplayDate, formatDisplayDateTime } from '../common/i18n/date-format';
import { buildSuperUserTenantWhere } from '../saas/prisma/super-user-tenant-filter';
import {
  CreateReportDto, UpdateReportDto, RunReportDto, ExportFormat,
  ReportFilterDto, ReportColumnDto, ReportSortingDto,
} from './dto/report.dto';
import { sessionTenantRecordWhere, resolveEffectivePermissions, requirementSatisfied, hasPlatformAuthority, tenantSelectionDenied } from '../auth/tenant-authority';

/** The parts of a request principal the report permission gates need. */
type PermissionCaller = { id?: string; agencyId?: string | null; roleId?: string | null; roleSource?: string };

// ─── Phase 3 Reports Hardening — Phase A ──────────────────────────────────────
// Limits enforced server-side regardless of what the client sends.

/** Hard cap on rows returned by a single Run page. */
export const REPORTS_RUN_MAX_LIMIT = 1000;
/** Fixed window for Preview — never tunable from the client. */
export const REPORTS_PREVIEW_LIMIT = 50;

/**
 * Doc 104 RP-D4b (approved 2026-12-17): the rows one export may hold, per
 * format, from the measured memory cost (`104` §14.1). Export only: run and
 * preview keep REPORTS_RUN_MAX_LIMIT. The cap reaches both engines, because
 * every export goes through `export()`.
 */
export const REPORTS_EXPORT_MAX_ROWS: Readonly<Record<ExportFormat, number>> = {
  [ExportFormat.EXCEL]: 10_000,
  [ExportFormat.PDF]: 10_000,
  [ExportFormat.WORD]: 1_000,
};

/** Doc 104 RP-D4: an export that holds only the first `returned` of `total` rows. */
export type ExportTruncation = { returned: number; total: number };

/**
 * Doc 104 RP-D4: an export reads page 1 of the report under the engine's row
 * cap. It left rows out when the report has more rows (groups, for a grouped
 * report) than the export holds. `total` and the rows come from two statements
 * (RP-D8, not implemented), so a concurrent write can make them disagree by
 * the rows written in between.
 */
export function exportTruncationOf(returned: number, total: number): ExportTruncation | undefined {
  return Number(total) > returned ? { returned, total: Number(total) } : undefined;
}

/**
 * Map each data-source key to the parent module permission required to
 * build, preview, run, or export reports off it. Reading
 * `reports:read` alone used to unlock every source including finance
 * and attendance — this is the missing gate.
 *
 * Sources whose data is the catalog itself (DocumentType, etc.) fall
 * back to a generic `reports:read` requirement (no extra gate).
 */
export const REPORT_SOURCE_PERMISSION: Record<string, string> = {
  employees:                'employees:read',
  employees_documents:      'employees:read',
  employees_work_permits:   'employees:read',
  employees_compliance:     'employees:read',
  employees_agencies:       'employees:read',
  employees_visas:          'employees:read',
  employees_documents_type: 'employees:read',
  applicants:               'applicants:read',
  applicants_documents:     'applicants:read',
  applicants_compliance:    'applicants:read',
  applicants_visas:         'applicants:read',
  documents:                'documents:read',
  documents_with_type:      'documents:read',
  document_types:           'documents:read',
  work_permits:             'documents:read',
  visas:                    'documents:read',
  compliance_alerts:        'compliance:read',
  agencies:                 'agencies:read',
  // Phase 3 Reports Hardening — Phase E Batch 1 (Vehicles fleet).
  // Workshops + Maintenance Records are part of the vehicles module
  // and share its permission key; no separate `workshops:read` exists.
  vehicles:                 'vehicles:read',
  workshops:                'vehicles:read',
  maintenance_records:      'vehicles:read',
  // Phase 3 Reports Hardening — Phase E Batch 2 (Operations).
  attendance:               'attendance:read',
  finance:                  'finance:read',
  job_ads:                  'job-ads:read',
  // Phase 3 Reports Hardening — Phase E Batch 3 (Workflows).
  workflows:                'workflow:read',
};

/**
 * Phase 7A-RBAC (R-09 indirect path): a COMBINED source also reads the data
 * of its joined module, so it needs that module's read permission as well
 * (all of them). Without this, "Employees + Documents" exposed document names,
 * numbers, statuses and dates to any holder of employees:read — Finance
 * included, which R-09 keeps away from documents. Work permits and visas are
 * document data (their own sources need documents:read); compliance alerts
 * need compliance:read.
 */
export const REPORT_SOURCE_JOINED_PERMISSIONS: Record<string, readonly string[]> = {
  employees_documents:      ['documents:read'],
  employees_documents_type: ['documents:read'],
  employees_work_permits:   ['documents:read'],
  employees_visas:          ['documents:read'],
  employees_compliance:     ['compliance:read'],
  employees_agencies:       ['agencies:read'],
  applicants_documents:     ['documents:read'],
  applicants_visas:         ['documents:read'],
  applicants_compliance:    ['compliance:read'],
};

/** Every permission a source needs (empty for catalog/global sources). */
export function reportSourceRequirements(source: string): string[] {
  const primary = REPORT_SOURCE_PERMISSION[source];
  if (!primary) return [];
  return [primary, ...(REPORT_SOURCE_JOINED_PERMISSIONS[source] ?? [])];
}

/** Sources the caller is entitled to build/run/preview/export. */
export function permittedSourcesFor(callerPermissions: ReadonlySet<string>): string[] {
  const keys = Object.keys(REPORT_SOURCE_PERMISSION);
  return keys.filter(k => reportSourceRequirements(k).every((p) => callerPermissions.has(p)));
}

// ─── Data-Source Registry ─────────────────────────────────────────────────────

interface FieldDef {
  alias: string;   // table alias used in query
  dbCol: string;   // actual column name in the DB
  type: string;
  label: string;
  // Phase 3 Reports Hardening — Phase D. When true, the field is
  // excluded from the default column picker and never auto-selected.
  hideByDefault?: boolean;
}

interface JoinDef {
  joinType: 'LEFT' | 'INNER';
  table: string;   // DB table name
  alias: string;   // alias in the query
  /** Fully-written, static ON condition using aliases.  All values are
   *  hardcoded here — never interpolated from user input — so Prisma.raw is safe. */
  on: string;
}

interface SourceDef {
  label: string;
  group: 'single' | 'combined';
  /** Human-readable names of every table that participates */
  tables: string[];
  primaryTable: string;
  primaryAlias: string;
  /** Primary table has a deletedAt soft-delete column */
  softDelete: boolean;
  joins: JoinDef[];
  fields: Record<string, FieldDef>;
  // Phase 3 Reports Hardening — Phase D. Ordered field keys auto-
  // selected in the builder when this source is picked.
  defaultColumns?: readonly string[];
}

const SOURCE_DEFS: Record<string, SourceDef> = {
  // ── Single-table sources ──────────────────────────────────────────────────
  employees: {
    label: 'Employees', group: 'single', tables: ['Employees'],
    primaryTable: 'employees', primaryAlias: 'e', softDelete: true, joins: [],
    fields: {
      // Phase 3 Reports Hardening — Phase D (#19): UUID hidden by
      // default; business identifiers (employeeNumber, lead/candidate
      // carry-forward numbers) lead the picker.
      id:              { alias: 'e', dbCol: 'id',              type: 'string', label: 'ID', hideByDefault: true },
      employeeNumber:  { alias: 'e', dbCol: 'employeeNumber',  type: 'string', label: 'Employee #' },
      leadNumber:      { alias: 'e', dbCol: 'leadNumber',      type: 'string', label: 'Lead #' },
      candidateNumber: { alias: 'e', dbCol: 'candidateNumber', type: 'string', label: 'Candidate #' },
      firstName:       { alias: 'e', dbCol: 'firstName',       type: 'string', label: 'First Name' },
      lastName:        { alias: 'e', dbCol: 'lastName',        type: 'string', label: 'Last Name' },
      email:           { alias: 'e', dbCol: 'email',           type: 'string', label: 'Email' },
      phone:           { alias: 'e', dbCol: 'phone',           type: 'string', label: 'Phone' },
      nationality:     { alias: 'e', dbCol: 'nationality',     type: 'string', label: 'Nationality' },
      status:          { alias: 'e', dbCol: 'status',          type: 'enum',   label: 'Status' },
      dateOfBirth:     { alias: 'e', dbCol: 'dateOfBirth',     type: 'date',   label: 'Date of Birth' },
      licenseNumber:   { alias: 'e', dbCol: 'licenseNumber',   type: 'string', label: 'License No.' },
      licenseCategory: { alias: 'e', dbCol: 'licenseCategory', type: 'string', label: 'License Category' },
      yearsExperience: { alias: 'e', dbCol: 'yearsExperience', type: 'number', label: 'Years Exp.' },
      city:            { alias: 'e', dbCol: 'city',            type: 'string', label: 'City' },
      country:         { alias: 'e', dbCol: 'country',         type: 'string', label: 'Country' },
      createdAt:       { alias: 'e', dbCol: 'createdAt',       type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['employeeNumber', 'firstName', 'lastName', 'email', 'status'],
  },

  applicants: {
    label: 'Applicants', group: 'single', tables: ['Applicants'],
    primaryTable: 'applicants', primaryAlias: 'ap', softDelete: true, joins: [],
    fields: {
      id:                   { alias: 'ap', dbCol: 'id',                   type: 'string',  label: 'ID', hideByDefault: true },
      // Phase 3 Reports Hardening — Phase D (#19): Lead + Candidate
      // numbers both default-selected so the report shows whichever
      // tier the row is in. The composer is unchanged — no in-SQL
      // COALESCE in Phase D.
      leadNumber:           { alias: 'ap', dbCol: 'leadNumber',           type: 'string',  label: 'Lead #' },
      candidateNumber:      { alias: 'ap', dbCol: 'candidateNumber',      type: 'string',  label: 'Candidate #' },
      firstName:            { alias: 'ap', dbCol: 'firstName',            type: 'string',  label: 'First Name' },
      lastName:             { alias: 'ap', dbCol: 'lastName',             type: 'string',  label: 'Last Name' },
      email:                { alias: 'ap', dbCol: 'email',                type: 'string',  label: 'Email' },
      phone:                { alias: 'ap', dbCol: 'phone',                type: 'string',  label: 'Phone' },
      nationality:          { alias: 'ap', dbCol: 'nationality',          type: 'string',  label: 'Nationality' },
      status:               { alias: 'ap', dbCol: 'status',               type: 'enum',    label: 'Status' },
      tier:                 { alias: 'ap', dbCol: 'tier',                 type: 'enum',    label: 'Tier' },
      residencyStatus:      { alias: 'ap', dbCol: 'residencyStatus',      type: 'string',  label: 'Residency' },
      hasWorkAuthorization: { alias: 'ap', dbCol: 'hasWorkAuthorization', type: 'boolean', label: 'Work Auth' },
      availability:         { alias: 'ap', dbCol: 'availability',         type: 'string',  label: 'Availability' },
      salaryExpectation:    { alias: 'ap', dbCol: 'salaryExpectation',    type: 'string',  label: 'Salary Exp.' },
      willingToRelocate:    { alias: 'ap', dbCol: 'willingToRelocate',    type: 'boolean', label: 'Relocate' },
      createdAt:            { alias: 'ap', dbCol: 'createdAt',            type: 'date',    label: 'Created At' },
    },
    defaultColumns: ['candidateNumber', 'leadNumber', 'firstName', 'lastName', 'tier', 'status'],
  },

  documents: {
    label: 'Documents', group: 'single', tables: ['Documents'],
    primaryTable: 'documents', primaryAlias: 'doc', softDelete: true, joins: [],
    fields: {
      id:             { alias: 'doc', dbCol: 'id',             type: 'string', label: 'ID', hideByDefault: true },
      // Phase 3 Reports Hardening — Phase D (#19): `docId` is the
      // business-friendly identifier (e.g. DOCC20260400001PASS001);
      // `documentNumber` is the issuer's printed number.
      docId:          { alias: 'doc', dbCol: 'docId',          type: 'string', label: 'Doc ID' },
      name:           { alias: 'doc', dbCol: 'name',           type: 'string', label: 'Name' },
      entityType:     { alias: 'doc', dbCol: 'entityType',     type: 'enum',   label: 'Entity Type' },
      status:         { alias: 'doc', dbCol: 'status',         type: 'enum',   label: 'Status' },
      fileSize:       { alias: 'doc', dbCol: 'fileSize',       type: 'number', label: 'Size (bytes)' },
      issueDate:      { alias: 'doc', dbCol: 'issueDate',      type: 'date',   label: 'Issue Date' },
      expiryDate:     { alias: 'doc', dbCol: 'expiryDate',     type: 'date',   label: 'Expiry Date' },
      issuer:         { alias: 'doc', dbCol: 'issuer',         type: 'string', label: 'Issuer' },
      documentNumber: { alias: 'doc', dbCol: 'documentNumber', type: 'string', label: 'Doc No.' },
      createdAt:      { alias: 'doc', dbCol: 'createdAt',      type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['docId', 'name', 'entityType', 'documentNumber', 'status', 'expiryDate'],
  },

  compliance_alerts: {
    label: 'Compliance Alerts', group: 'single', tables: ['Compliance Alerts'],
    primaryTable: 'compliance_alerts', primaryAlias: 'ca', softDelete: false, joins: [],
    fields: {
      id:         { alias: 'ca', dbCol: 'id',         type: 'string', label: 'ID', hideByDefault: true },
      entityType: { alias: 'ca', dbCol: 'entityType', type: 'enum',   label: 'Entity Type' },
      alertType:  { alias: 'ca', dbCol: 'alertType',  type: 'string', label: 'Alert Type' },
      severity:   { alias: 'ca', dbCol: 'severity',   type: 'enum',   label: 'Severity' },
      message:    { alias: 'ca', dbCol: 'message',    type: 'string', label: 'Message' },
      status:     { alias: 'ca', dbCol: 'status',     type: 'enum',   label: 'Status' },
      dueDate:    { alias: 'ca', dbCol: 'dueDate',    type: 'date',   label: 'Due Date' },
      createdAt:  { alias: 'ca', dbCol: 'createdAt',  type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['entityType', 'alertType', 'severity', 'status', 'dueDate'],
  },

  agencies: {
    label: 'Agencies', group: 'single', tables: ['Agencies'],
    primaryTable: 'agencies', primaryAlias: 'ag', softDelete: true, joins: [],
    fields: {
      id:            { alias: 'ag', dbCol: 'id',            type: 'string', label: 'ID', hideByDefault: true },
      name:          { alias: 'ag', dbCol: 'name',          type: 'string', label: 'Name' },
      country:       { alias: 'ag', dbCol: 'country',       type: 'string', label: 'Country' },
      contactPerson: { alias: 'ag', dbCol: 'contactPerson', type: 'string', label: 'Contact' },
      email:         { alias: 'ag', dbCol: 'email',         type: 'string', label: 'Email' },
      phone:         { alias: 'ag', dbCol: 'phone',         type: 'string', label: 'Phone' },
      status:        { alias: 'ag', dbCol: 'status',        type: 'enum',   label: 'Status' },
      createdAt:     { alias: 'ag', dbCol: 'createdAt',     type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['name', 'country', 'contactPerson', 'email', 'status'],
  },

  work_permits: {
    label: 'Work Permits', group: 'single', tables: ['Work Permits'],
    primaryTable: 'work_permits', primaryAlias: 'wp', softDelete: false, joins: [],
    fields: {
      id:              { alias: 'wp', dbCol: 'id',              type: 'string', label: 'ID' },
      permitType:      { alias: 'wp', dbCol: 'permitType',      type: 'string', label: 'Permit Type' },
      status:          { alias: 'wp', dbCol: 'status',          type: 'enum',   label: 'Status' },
      permitNumber:    { alias: 'wp', dbCol: 'permitNumber',    type: 'string', label: 'Permit No.' },
      applicationDate: { alias: 'wp', dbCol: 'applicationDate', type: 'date',   label: 'Applied' },
      approvalDate:    { alias: 'wp', dbCol: 'approvalDate',    type: 'date',   label: 'Approved' },
      expiryDate:      { alias: 'wp', dbCol: 'expiryDate',      type: 'date',   label: 'Expiry' },
      createdAt:       { alias: 'wp', dbCol: 'createdAt',       type: 'date',   label: 'Created At' },
    },
  },

  // ── Combined / multi-table sources ───────────────────────────────────────
  employees_documents: {
    label: 'Employees + Documents',
    group: 'combined',
    tables: ['Employees', 'Documents'],
    primaryTable: 'employees',
    primaryAlias: 'e',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'documents',
      alias: 'd',
      on: `e.id = d."entityId" AND d."entityType" = 'EMPLOYEE' AND d."deletedAt" IS NULL`,
    }],
    fields: {
      empId:           { alias: 'e', dbCol: 'id',             type: 'string', label: 'Employee ID' },
      empFirstName:    { alias: 'e', dbCol: 'firstName',      type: 'string', label: 'First Name' },
      empLastName:     { alias: 'e', dbCol: 'lastName',       type: 'string', label: 'Last Name' },
      empEmail:        { alias: 'e', dbCol: 'email',          type: 'string', label: 'Email' },
      empNationality:  { alias: 'e', dbCol: 'nationality',    type: 'string', label: 'Nationality' },
      empStatus:       { alias: 'e', dbCol: 'status',         type: 'enum',   label: 'Employee Status' },
      empCountry:      { alias: 'e', dbCol: 'country',        type: 'string', label: 'Country' },
      docName:         { alias: 'd', dbCol: 'name',           type: 'string', label: 'Document Name' },
      docNumber:       { alias: 'd', dbCol: 'documentNumber', type: 'string', label: 'Doc Number' },
      docStatus:       { alias: 'd', dbCol: 'status',         type: 'enum',   label: 'Doc Status' },
      docIssueDate:    { alias: 'd', dbCol: 'issueDate',      type: 'date',   label: 'Doc Issue Date' },
      docExpiryDate:   { alias: 'd', dbCol: 'expiryDate',     type: 'date',   label: 'Doc Expiry' },
      docIssuer:       { alias: 'd', dbCol: 'issuer',         type: 'string', label: 'Doc Issuer' },
      docCreatedAt:    { alias: 'd', dbCol: 'createdAt',      type: 'date',   label: 'Doc Created At' },
    },
  },

  employees_work_permits: {
    label: 'Employees + Work Permits',
    group: 'combined',
    tables: ['Employees', 'Work Permits'],
    primaryTable: 'employees',
    primaryAlias: 'e',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'work_permits',
      alias: 'wp',
      on: `e.id = wp."employeeId"`,
    }],
    fields: {
      empId:           { alias: 'e',  dbCol: 'id',              type: 'string', label: 'Employee ID' },
      empFirstName:    { alias: 'e',  dbCol: 'firstName',       type: 'string', label: 'First Name' },
      empLastName:     { alias: 'e',  dbCol: 'lastName',        type: 'string', label: 'Last Name' },
      empEmail:        { alias: 'e',  dbCol: 'email',           type: 'string', label: 'Email' },
      empNationality:  { alias: 'e',  dbCol: 'nationality',     type: 'string', label: 'Nationality' },
      empStatus:       { alias: 'e',  dbCol: 'status',          type: 'enum',   label: 'Employee Status' },
      empCountry:      { alias: 'e',  dbCol: 'country',         type: 'string', label: 'Country' },
      wpPermitType:    { alias: 'wp', dbCol: 'permitType',      type: 'string', label: 'Permit Type' },
      wpStatus:        { alias: 'wp', dbCol: 'status',          type: 'enum',   label: 'Permit Status' },
      wpNumber:        { alias: 'wp', dbCol: 'permitNumber',    type: 'string', label: 'Permit No.' },
      wpAppliedDate:   { alias: 'wp', dbCol: 'applicationDate', type: 'date',   label: 'Applied Date' },
      wpApprovedDate:  { alias: 'wp', dbCol: 'approvalDate',    type: 'date',   label: 'Approval Date' },
      wpExpiryDate:    { alias: 'wp', dbCol: 'expiryDate',      type: 'date',   label: 'Permit Expiry' },
    },
  },

  employees_compliance: {
    label: 'Employees + Compliance Alerts',
    group: 'combined',
    tables: ['Employees', 'Compliance Alerts'],
    primaryTable: 'employees',
    primaryAlias: 'e',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'compliance_alerts',
      alias: 'ca',
      on: `e.id = ca."entityId" AND ca."entityType" = 'EMPLOYEE'`,
    }],
    fields: {
      empId:          { alias: 'e',  dbCol: 'id',          type: 'string', label: 'Employee ID' },
      empFirstName:   { alias: 'e',  dbCol: 'firstName',   type: 'string', label: 'First Name' },
      empLastName:    { alias: 'e',  dbCol: 'lastName',    type: 'string', label: 'Last Name' },
      empEmail:       { alias: 'e',  dbCol: 'email',       type: 'string', label: 'Email' },
      empNationality: { alias: 'e',  dbCol: 'nationality', type: 'string', label: 'Nationality' },
      empStatus:      { alias: 'e',  dbCol: 'status',      type: 'enum',   label: 'Employee Status' },
      caAlertType:    { alias: 'ca', dbCol: 'alertType',   type: 'string', label: 'Alert Type' },
      caSeverity:     { alias: 'ca', dbCol: 'severity',    type: 'enum',   label: 'Severity' },
      caMessage:      { alias: 'ca', dbCol: 'message',     type: 'string', label: 'Alert Message' },
      caStatus:       { alias: 'ca', dbCol: 'status',      type: 'enum',   label: 'Alert Status' },
      caDueDate:      { alias: 'ca', dbCol: 'dueDate',     type: 'date',   label: 'Due Date' },
      caCreatedAt:    { alias: 'ca', dbCol: 'createdAt',   type: 'date',   label: 'Alert Date' },
    },
  },

  applicants_documents: {
    label: 'Applicants + Documents',
    group: 'combined',
    tables: ['Applicants', 'Documents'],
    primaryTable: 'applicants',
    primaryAlias: 'ap',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'documents',
      alias: 'd',
      on: `ap.id = d."entityId" AND d."entityType" = 'APPLICANT' AND d."deletedAt" IS NULL`,
    }],
    fields: {
      apId:           { alias: 'ap', dbCol: 'id',              type: 'string',  label: 'Applicant ID' },
      apFirstName:    { alias: 'ap', dbCol: 'firstName',       type: 'string',  label: 'First Name' },
      apLastName:     { alias: 'ap', dbCol: 'lastName',        type: 'string',  label: 'Last Name' },
      apEmail:        { alias: 'ap', dbCol: 'email',           type: 'string',  label: 'Email' },
      apNationality:  { alias: 'ap', dbCol: 'nationality',     type: 'string',  label: 'Nationality' },
      apStatus:       { alias: 'ap', dbCol: 'status',          type: 'enum',    label: 'Applicant Status' },
      apResidency:    { alias: 'ap', dbCol: 'residencyStatus', type: 'string',  label: 'Residency' },
      apWorkAuth:     { alias: 'ap', dbCol: 'hasWorkAuthorization', type: 'boolean', label: 'Work Auth' },
      apCreatedAt:    { alias: 'ap', dbCol: 'createdAt',       type: 'date',    label: 'Applied At' },
      docName:        { alias: 'd',  dbCol: 'name',            type: 'string',  label: 'Document Name' },
      docNumber:      { alias: 'd',  dbCol: 'documentNumber',  type: 'string',  label: 'Doc Number' },
      docStatus:      { alias: 'd',  dbCol: 'status',          type: 'enum',    label: 'Doc Status' },
      docExpiryDate:  { alias: 'd',  dbCol: 'expiryDate',      type: 'date',    label: 'Doc Expiry' },
    },
  },

  employees_agencies: {
    label: 'Employees + Agencies',
    group: 'combined',
    tables: ['Employees', 'Agencies'],
    primaryTable: 'employees',
    primaryAlias: 'e',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'agencies',
      alias: 'ag',
      on: `e."agencyId" = ag.id AND ag."deletedAt" IS NULL`,
    }],
    fields: {
      empId:           { alias: 'e',  dbCol: 'id',            type: 'string', label: 'Employee ID' },
      empFirstName:    { alias: 'e',  dbCol: 'firstName',     type: 'string', label: 'First Name' },
      empLastName:     { alias: 'e',  dbCol: 'lastName',      type: 'string', label: 'Last Name' },
      empEmail:        { alias: 'e',  dbCol: 'email',         type: 'string', label: 'Email' },
      empNationality:  { alias: 'e',  dbCol: 'nationality',   type: 'string', label: 'Nationality' },
      empStatus:       { alias: 'e',  dbCol: 'status',        type: 'enum',   label: 'Employee Status' },
      empCity:         { alias: 'e',  dbCol: 'city',          type: 'string', label: 'City' },
      empCountry:      { alias: 'e',  dbCol: 'country',       type: 'string', label: 'Country' },
      empCreatedAt:    { alias: 'e',  dbCol: 'createdAt',     type: 'date',   label: 'Employee Since' },
      agName:          { alias: 'ag', dbCol: 'name',          type: 'string', label: 'Agency Name' },
      agCountry:       { alias: 'ag', dbCol: 'country',       type: 'string', label: 'Agency Country' },
      agContact:       { alias: 'ag', dbCol: 'contactPerson', type: 'string', label: 'Agency Contact' },
      agStatus:        { alias: 'ag', dbCol: 'status',        type: 'enum',   label: 'Agency Status' },
    },
  },

  applicants_compliance: {
    label: 'Applicants + Compliance Alerts',
    group: 'combined',
    tables: ['Applicants', 'Compliance Alerts'],
    primaryTable: 'applicants',
    primaryAlias: 'ap',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'compliance_alerts',
      alias: 'ca',
      on: `ap.id = ca."entityId" AND ca."entityType" = 'APPLICANT'`,
    }],
    fields: {
      apId:           { alias: 'ap', dbCol: 'id',          type: 'string', label: 'Applicant ID' },
      apFirstName:    { alias: 'ap', dbCol: 'firstName',   type: 'string', label: 'First Name' },
      apLastName:     { alias: 'ap', dbCol: 'lastName',    type: 'string', label: 'Last Name' },
      apEmail:        { alias: 'ap', dbCol: 'email',       type: 'string', label: 'Email' },
      apNationality:  { alias: 'ap', dbCol: 'nationality', type: 'string', label: 'Nationality' },
      apStatus:       { alias: 'ap', dbCol: 'status',      type: 'enum',   label: 'Applicant Status' },
      caAlertType:    { alias: 'ca', dbCol: 'alertType',   type: 'string', label: 'Alert Type' },
      caSeverity:     { alias: 'ca', dbCol: 'severity',    type: 'enum',   label: 'Severity' },
      caMessage:      { alias: 'ca', dbCol: 'message',     type: 'string', label: 'Alert Message' },
      caStatus:       { alias: 'ca', dbCol: 'status',      type: 'enum',   label: 'Alert Status' },
      caDueDate:      { alias: 'ca', dbCol: 'dueDate',     type: 'date',   label: 'Due Date' },
    },
  },

  // ── Additional detail tables ──────────────────────────────────────────────
  document_types: {
    label: 'Document Types', group: 'single', tables: ['Document Types'],
    primaryTable: 'document_types', primaryAlias: 'dt', softDelete: false, joins: [],
    fields: {
      id:               { alias: 'dt', dbCol: 'id',               type: 'string',  label: 'ID' },
      name:             { alias: 'dt', dbCol: 'name',             type: 'string',  label: 'Type Name' },
      description:      { alias: 'dt', dbCol: 'description',      type: 'string',  label: 'Description' },
      category:         { alias: 'dt', dbCol: 'category',         type: 'string',  label: 'Category' },
      required:         { alias: 'dt', dbCol: 'required',         type: 'boolean', label: 'Required' },
      trackExpiry:      { alias: 'dt', dbCol: 'trackExpiry',      type: 'boolean', label: 'Track Expiry' },
      renewalPeriodDays:{ alias: 'dt', dbCol: 'renewalPeriodDays',type: 'number',  label: 'Renewal Period (days)' },
      isActive:         { alias: 'dt', dbCol: 'isActive',         type: 'boolean', label: 'Is Active' },
      createdAt:        { alias: 'dt', dbCol: 'createdAt',        type: 'date',    label: 'Created At' },
    },
  },

  visas: {
    label: 'Visas', group: 'single', tables: ['Visas'],
    primaryTable: 'visas', primaryAlias: 'v', softDelete: false, joins: [],
    fields: {
      id:              { alias: 'v', dbCol: 'id',              type: 'string', label: 'ID' },
      entityType:      { alias: 'v', dbCol: 'entityType',      type: 'enum',   label: 'Entity Type' },
      entityId:        { alias: 'v', dbCol: 'entityId',        type: 'string', label: 'Entity ID' },
      visaType:        { alias: 'v', dbCol: 'visaType',        type: 'string', label: 'Visa Type' },
      status:          { alias: 'v', dbCol: 'status',          type: 'enum',   label: 'Status' },
      visaNumber:      { alias: 'v', dbCol: 'visaNumber',      type: 'string', label: 'Visa Number' },
      applicationDate: { alias: 'v', dbCol: 'applicationDate', type: 'date',   label: 'Applied' },
      appointmentDate: { alias: 'v', dbCol: 'appointmentDate', type: 'date',   label: 'Appointment' },
      approvalDate:    { alias: 'v', dbCol: 'approvalDate',    type: 'date',   label: 'Approved' },
      expiryDate:      { alias: 'v', dbCol: 'expiryDate',      type: 'date',   label: 'Expiry' },
      embassy:         { alias: 'v', dbCol: 'embassy',         type: 'string', label: 'Embassy' },
      createdAt:       { alias: 'v', dbCol: 'createdAt',       type: 'date',   label: 'Created At' },
    },
  },

  documents_with_type: {
    label: 'Documents + Document Types',
    group: 'combined',
    tables: ['Documents', 'Document Types'],
    primaryTable: 'documents',
    primaryAlias: 'doc',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'document_types',
      alias: 'dt',
      on: `doc."documentTypeId" = dt.id`,
    }],
    fields: {
      docId:            { alias: 'doc', dbCol: 'id',               type: 'string',  label: 'Document ID' },
      docName:          { alias: 'doc', dbCol: 'name',             type: 'string',  label: 'Document Name' },
      docEntityType:    { alias: 'doc', dbCol: 'entityType',       type: 'enum',    label: 'Entity Type' },
      docNumber:        { alias: 'doc', dbCol: 'documentNumber',   type: 'string',  label: 'Doc Number' },
      docStatus:        { alias: 'doc', dbCol: 'status',           type: 'enum',    label: 'Status' },
      docIssueDate:     { alias: 'doc', dbCol: 'issueDate',        type: 'date',    label: 'Issue Date' },
      docExpiryDate:    { alias: 'doc', dbCol: 'expiryDate',       type: 'date',    label: 'Expiry Date' },
      docIssuer:        { alias: 'doc', dbCol: 'issuer',           type: 'string',  label: 'Issuer' },
      docFileSize:      { alias: 'doc', dbCol: 'fileSize',         type: 'number',  label: 'File Size (bytes)' },
      docCreatedAt:     { alias: 'doc', dbCol: 'createdAt',        type: 'date',    label: 'Uploaded At' },
      dtTypeName:       { alias: 'dt',  dbCol: 'name',             type: 'string',  label: 'Document Type' },
      dtCategory:       { alias: 'dt',  dbCol: 'category',         type: 'string',  label: 'Type Category' },
      dtRequired:       { alias: 'dt',  dbCol: 'required',         type: 'boolean', label: 'Required' },
      dtTrackExpiry:    { alias: 'dt',  dbCol: 'trackExpiry',      type: 'boolean', label: 'Track Expiry' },
      dtRenewalDays:    { alias: 'dt',  dbCol: 'renewalPeriodDays',type: 'number',  label: 'Renewal Period (days)' },
    },
  },

  employees_visas: {
    label: 'Employees + Visas',
    group: 'combined',
    tables: ['Employees', 'Visas'],
    primaryTable: 'employees',
    primaryAlias: 'e',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'visas',
      alias: 'v',
      on: `e.id = v."entityId" AND v."entityType" = 'EMPLOYEE'`,
    }],
    fields: {
      empId:          { alias: 'e', dbCol: 'id',              type: 'string', label: 'Employee ID' },
      empFirstName:   { alias: 'e', dbCol: 'firstName',       type: 'string', label: 'First Name' },
      empLastName:    { alias: 'e', dbCol: 'lastName',        type: 'string', label: 'Last Name' },
      empEmail:       { alias: 'e', dbCol: 'email',           type: 'string', label: 'Email' },
      empNationality: { alias: 'e', dbCol: 'nationality',     type: 'string', label: 'Nationality' },
      empStatus:      { alias: 'e', dbCol: 'status',          type: 'enum',   label: 'Employee Status' },
      empCountry:     { alias: 'e', dbCol: 'country',         type: 'string', label: 'Country' },
      visaType:       { alias: 'v', dbCol: 'visaType',        type: 'string', label: 'Visa Type' },
      visaStatus:     { alias: 'v', dbCol: 'status',          type: 'enum',   label: 'Visa Status' },
      visaNumber:     { alias: 'v', dbCol: 'visaNumber',      type: 'string', label: 'Visa Number' },
      visaApplied:    { alias: 'v', dbCol: 'applicationDate', type: 'date',   label: 'Applied' },
      visaApproved:   { alias: 'v', dbCol: 'approvalDate',    type: 'date',   label: 'Approved' },
      visaExpiry:     { alias: 'v', dbCol: 'expiryDate',      type: 'date',   label: 'Visa Expiry' },
      visaEmbassy:    { alias: 'v', dbCol: 'embassy',         type: 'string', label: 'Embassy' },
    },
  },

  applicants_visas: {
    label: 'Applicants + Visas',
    group: 'combined',
    tables: ['Applicants', 'Visas'],
    primaryTable: 'applicants',
    primaryAlias: 'ap',
    softDelete: true,
    joins: [{
      joinType: 'LEFT',
      table: 'visas',
      alias: 'v',
      on: `ap.id = v."entityId" AND v."entityType" = 'APPLICANT'`,
    }],
    fields: {
      apId:           { alias: 'ap', dbCol: 'id',              type: 'string',  label: 'Applicant ID' },
      apFirstName:    { alias: 'ap', dbCol: 'firstName',       type: 'string',  label: 'First Name' },
      apLastName:     { alias: 'ap', dbCol: 'lastName',        type: 'string',  label: 'Last Name' },
      apEmail:        { alias: 'ap', dbCol: 'email',           type: 'string',  label: 'Email' },
      apNationality:  { alias: 'ap', dbCol: 'nationality',     type: 'string',  label: 'Nationality' },
      apStatus:       { alias: 'ap', dbCol: 'status',          type: 'enum',    label: 'Applicant Status' },
      apWorkAuth:     { alias: 'ap', dbCol: 'hasWorkAuthorization', type: 'boolean', label: 'Work Auth' },
      visaType:       { alias: 'v',  dbCol: 'visaType',        type: 'string',  label: 'Visa Type' },
      visaStatus:     { alias: 'v',  dbCol: 'status',          type: 'enum',    label: 'Visa Status' },
      visaNumber:     { alias: 'v',  dbCol: 'visaNumber',      type: 'string',  label: 'Visa Number' },
      visaApplied:    { alias: 'v',  dbCol: 'applicationDate', type: 'date',    label: 'Applied' },
      visaApproved:   { alias: 'v',  dbCol: 'approvalDate',    type: 'date',    label: 'Approved' },
      visaExpiry:     { alias: 'v',  dbCol: 'expiryDate',      type: 'date',    label: 'Visa Expiry' },
      visaEmbassy:    { alias: 'v',  dbCol: 'embassy',         type: 'string',  label: 'Embassy' },
    },
  },

  employees_documents_type: {
    label: 'Employees + Documents + Types',
    group: 'combined',
    tables: ['Employees', 'Documents', 'Document Types'],
    primaryTable: 'employees',
    primaryAlias: 'e',
    softDelete: true,
    joins: [
      {
        joinType: 'LEFT',
        table: 'documents',
        alias: 'd',
        on: `e.id = d."entityId" AND d."entityType" = 'EMPLOYEE' AND d."deletedAt" IS NULL`,
      },
      {
        joinType: 'LEFT',
        table: 'document_types',
        alias: 'dt',
        on: `d."documentTypeId" = dt.id`,
      },
    ],
    fields: {
      empId:         { alias: 'e',   dbCol: 'id',               type: 'string',  label: 'Employee ID' },
      empFirstName:  { alias: 'e',   dbCol: 'firstName',        type: 'string',  label: 'First Name' },
      empLastName:   { alias: 'e',   dbCol: 'lastName',         type: 'string',  label: 'Last Name' },
      empEmail:      { alias: 'e',   dbCol: 'email',            type: 'string',  label: 'Email' },
      empNationality:{ alias: 'e',   dbCol: 'nationality',      type: 'string',  label: 'Nationality' },
      empStatus:     { alias: 'e',   dbCol: 'status',           type: 'enum',    label: 'Employee Status' },
      docName:       { alias: 'd',   dbCol: 'name',             type: 'string',  label: 'Document Name' },
      docNumber:     { alias: 'd',   dbCol: 'documentNumber',   type: 'string',  label: 'Doc Number' },
      docStatus:     { alias: 'd',   dbCol: 'status',           type: 'enum',    label: 'Doc Status' },
      docExpiry:     { alias: 'd',   dbCol: 'expiryDate',       type: 'date',    label: 'Doc Expiry' },
      dtTypeName:    { alias: 'dt',  dbCol: 'name',             type: 'string',  label: 'Document Type' },
      dtCategory:    { alias: 'dt',  dbCol: 'category',         type: 'string',  label: 'Type Category' },
      dtRequired:    { alias: 'dt',  dbCol: 'required',         type: 'boolean', label: 'Required' },
      dtRenewalDays: { alias: 'dt',  dbCol: 'renewalPeriodDays',type: 'number',  label: 'Renewal Period (days)' },
    },
  },

  // ─── Phase 3 Reports Hardening — Phase E Batch 1 (Vehicles fleet) ────────
  // Single-table sources mirroring the tenant-safe registry. Sensitive
  // banking columns (iban / swiftBicCode / bankName) on workshops are
  // intentionally not exposed; FK UUIDs on maintenance_records are
  // marked hideByDefault for the same reason.

  vehicles: {
    label: 'Vehicles', group: 'single', tables: ['Vehicles'],
    primaryTable: 'vehicles', primaryAlias: 'v', softDelete: true, joins: [],
    fields: {
      id:                     { alias: 'v', dbCol: 'id',                     type: 'string', label: 'ID', hideByDefault: true },
      registrationNumber:     { alias: 'v', dbCol: 'registrationNumber',     type: 'string', label: 'Registration #' },
      type:                   { alias: 'v', dbCol: 'type',                   type: 'string', label: 'Type' },
      status:                 { alias: 'v', dbCol: 'status',                 type: 'string', label: 'Status' },
      make:                   { alias: 'v', dbCol: 'make',                   type: 'string', label: 'Make' },
      model:                  { alias: 'v', dbCol: 'model',                  type: 'string', label: 'Model' },
      year:                   { alias: 'v', dbCol: 'year',                   type: 'number', label: 'Year' },
      color:                  { alias: 'v', dbCol: 'color',                  type: 'string', label: 'Colour' },
      licensePlate:           { alias: 'v', dbCol: 'licensePlate',           type: 'string', label: 'Plate' },
      vin:                    { alias: 'v', dbCol: 'vin',                    type: 'string', label: 'VIN' },
      fuelType:               { alias: 'v', dbCol: 'fuelType',               type: 'string', label: 'Fuel Type' },
      currentMileage:         { alias: 'v', dbCol: 'currentMileage',         type: 'number', label: 'Mileage' },
      motExpiryDate:          { alias: 'v', dbCol: 'motExpiryDate',          type: 'date',   label: 'MOT Expiry' },
      taxExpiryDate:          { alias: 'v', dbCol: 'taxExpiryDate',          type: 'date',   label: 'Tax Expiry' },
      insuranceExpiryDate:    { alias: 'v', dbCol: 'insuranceExpiryDate',    type: 'date',   label: 'Insurance Expiry' },
      registrationExpiryDate: { alias: 'v', dbCol: 'registrationExpiryDate', type: 'date',   label: 'Registration Expiry' },
      createdAt:              { alias: 'v', dbCol: 'createdAt',              type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['registrationNumber', 'make', 'model', 'year', 'type', 'status'],
  },

  workshops: {
    label: 'Workshops', group: 'single', tables: ['Workshops'],
    primaryTable: 'workshops', primaryAlias: 'w', softDelete: true, joins: [],
    fields: {
      id:                         { alias: 'w', dbCol: 'id',                         type: 'string',  label: 'ID', hideByDefault: true },
      name:                       { alias: 'w', dbCol: 'name',                       type: 'string',  label: 'Name' },
      companyName:                { alias: 'w', dbCol: 'companyName',                type: 'string',  label: 'Company' },
      city:                       { alias: 'w', dbCol: 'city',                       type: 'string',  label: 'City' },
      country:                    { alias: 'w', dbCol: 'country',                    type: 'string',  label: 'Country' },
      contactName:                { alias: 'w', dbCol: 'contactName',                type: 'string',  label: 'Contact' },
      contactPersonPhone:         { alias: 'w', dbCol: 'contactPersonPhone',         type: 'string',  label: 'Contact Phone' },
      contactPersonEmail:         { alias: 'w', dbCol: 'contactPersonEmail',         type: 'string',  label: 'Contact Email' },
      phone:                      { alias: 'w', dbCol: 'phone',                      type: 'string',  label: 'Phone' },
      email:                      { alias: 'w', dbCol: 'email',                      type: 'string',  label: 'Email' },
      vatNumber:                  { alias: 'w', dbCol: 'vatNumber',                  type: 'string',  label: 'VAT #' },
      businessRegistrationNumber: { alias: 'w', dbCol: 'businessRegistrationNumber', type: 'string',  label: 'Business Reg. #' },
      status:                     { alias: 'w', dbCol: 'status',                     type: 'string',  label: 'Status' },
      isActive:                   { alias: 'w', dbCol: 'isActive',                   type: 'boolean', label: 'Active' },
      createdAt:                  { alias: 'w', dbCol: 'createdAt',                  type: 'date',    label: 'Created At' },
    },
    defaultColumns: ['name', 'city', 'country', 'contactName', 'phone'],
  },

  maintenance_records: {
    label: 'Maintenance Records', group: 'single', tables: ['Maintenance Records'],
    primaryTable: 'maintenance_records', primaryAlias: 'mr', softDelete: true, joins: [],
    fields: {
      id:                 { alias: 'mr', dbCol: 'id',                 type: 'string', label: 'ID', hideByDefault: true },
      vehicleId:          { alias: 'mr', dbCol: 'vehicleId',          type: 'string', label: 'Vehicle ID',  hideByDefault: true },
      maintenanceTypeId:  { alias: 'mr', dbCol: 'maintenanceTypeId',  type: 'string', label: 'Type ID',     hideByDefault: true },
      workshopId:         { alias: 'mr', dbCol: 'workshopId',         type: 'string', label: 'Workshop ID', hideByDefault: true },
      status:             { alias: 'mr', dbCol: 'status',             type: 'enum',   label: 'Status' },
      scheduledDate:      { alias: 'mr', dbCol: 'scheduledDate',      type: 'date',   label: 'Scheduled' },
      completedDate:      { alias: 'mr', dbCol: 'completedDate',      type: 'date',   label: 'Completed' },
      mileageAtService:   { alias: 'mr', dbCol: 'mileageAtService',   type: 'number', label: 'Mileage' },
      nextServiceDate:    { alias: 'mr', dbCol: 'nextServiceDate',    type: 'date',   label: 'Next Service' },
      nextServiceMileage: { alias: 'mr', dbCol: 'nextServiceMileage', type: 'number', label: 'Next Service Mileage' },
      cost:               { alias: 'mr', dbCol: 'cost',               type: 'number', label: 'Cost' },
      laborCost:          { alias: 'mr', dbCol: 'laborCost',          type: 'number', label: 'Labour Cost' },
      partsCost:          { alias: 'mr', dbCol: 'partsCost',          type: 'number', label: 'Parts Cost' },
      description:        { alias: 'mr', dbCol: 'description',        type: 'string', label: 'Description' },
      technicianName:     { alias: 'mr', dbCol: 'technicianName',     type: 'string', label: 'Technician' },
      invoiceNumber:      { alias: 'mr', dbCol: 'invoiceNumber',      type: 'string', label: 'Invoice #' },
      createdAt:          { alias: 'mr', dbCol: 'createdAt',          type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['scheduledDate', 'completedDate', 'status', 'mileageAtService', 'cost', 'invoiceNumber'],
  },

  // ─── Phase 3 Reports Hardening — Phase E Batch 2 (Operations) ──────────
  // Single-table sources. Composer not extended — cross-entity columns
  // (employeeNumber on Attendance, candidate/applicant business numbers
  // on Finance) are documented limitations.

  attendance: {
    label: 'Attendance', group: 'single', tables: ['Attendance'],
    primaryTable: 'attendance_records', primaryAlias: 'a', softDelete: false, joins: [],
    fields: {
      id:                 { alias: 'a', dbCol: 'id',                 type: 'string', label: 'ID', hideByDefault: true },
      employeeId:         { alias: 'a', dbCol: 'employeeId',         type: 'string', label: 'Employee ID', hideByDefault: true },
      date:               { alias: 'a', dbCol: 'date',               type: 'date',   label: 'Date' },
      status:             { alias: 'a', dbCol: 'status',             type: 'enum',   label: 'Status' },
      checkIn:            { alias: 'a', dbCol: 'checkIn',            type: 'string', label: 'Check In' },
      checkOut:           { alias: 'a', dbCol: 'checkOut',           type: 'string', label: 'Check Out' },
      breakIn:            { alias: 'a', dbCol: 'breakIn',            type: 'string', label: 'Break In' },
      breakOut:           { alias: 'a', dbCol: 'breakOut',           type: 'string', label: 'Break Out' },
      interruptionIn:     { alias: 'a', dbCol: 'interruptionIn',     type: 'string', label: 'Interruption In' },
      interruptionOut:    { alias: 'a', dbCol: 'interruptionOut',    type: 'string', label: 'Interruption Out' },
      interruptionStatus: { alias: 'a', dbCol: 'interruptionStatus', type: 'enum',   label: 'Interruption Status' },
      workingHours:       { alias: 'a', dbCol: 'workingHours',       type: 'number', label: 'Working Hours' },
      notes:              { alias: 'a', dbCol: 'notes',              type: 'string', label: 'Notes' },
      createdAt:          { alias: 'a', dbCol: 'createdAt',          type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['date', 'status', 'checkIn', 'checkOut', 'breakIn', 'breakOut', 'workingHours'],
  },

  finance: {
    label: 'Finance Records', group: 'single', tables: ['Finance Records'],
    primaryTable: 'financial_records', primaryAlias: 'fr', softDelete: true, joins: [],
    fields: {
      id:                         { alias: 'fr', dbCol: 'id',                         type: 'string', label: 'ID', hideByDefault: true },
      entityType:                 { alias: 'fr', dbCol: 'entityType',                 type: 'string', label: 'Entity Type' },
      entityId:                   { alias: 'fr', dbCol: 'entityId',                   type: 'string', label: 'Entity ID', hideByDefault: true },
      applicantId:                { alias: 'fr', dbCol: 'applicantId',                type: 'string', label: 'Applicant ID', hideByDefault: true },
      stageAtCreation:            { alias: 'fr', dbCol: 'stageAtCreation',            type: 'string', label: 'Stage At Creation' },
      transactionDate:            { alias: 'fr', dbCol: 'transactionDate',            type: 'date',   label: 'Transaction Date' },
      transactionType:            { alias: 'fr', dbCol: 'transactionType',            type: 'string', label: 'Transaction Type' },
      currency:                   { alias: 'fr', dbCol: 'currency',                   type: 'string', label: 'Currency' },
      paymentMethod:              { alias: 'fr', dbCol: 'paymentMethod',              type: 'string', label: 'Payment Method' },
      paidByName:                 { alias: 'fr', dbCol: 'paidByName',                 type: 'string', label: 'Paid By' },
      companyDisbursedAmount:     { alias: 'fr', dbCol: 'companyDisbursedAmount',     type: 'number', label: 'Company Disbursed' },
      employeeOrAgencyPaidAmount: { alias: 'fr', dbCol: 'employeeOrAgencyPaidAmount', type: 'number', label: 'Employee/Agency Paid' },
      status:                     { alias: 'fr', dbCol: 'status',                     type: 'string', label: 'Status' },
      deductionAmount:            { alias: 'fr', dbCol: 'deductionAmount',            type: 'number', label: 'Deduction Amount' },
      deductionDate:              { alias: 'fr', dbCol: 'deductionDate',              type: 'date',   label: 'Deduction Date' },
      payrollReference:           { alias: 'fr', dbCol: 'payrollReference',           type: 'string', label: 'Payroll Reference' },
      description:                { alias: 'fr', dbCol: 'description',                type: 'string', label: 'Description' },
      createdAt:                  { alias: 'fr', dbCol: 'createdAt',                  type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['transactionDate', 'transactionType', 'companyDisbursedAmount', 'currency', 'paymentMethod', 'status'],
  },

  // ─── Phase 3 Reports Hardening — Phase E Batch 3 (Workflows) ──────────
  // Single-table Workflow source only. CandidateWorkflowAssignment /
  // EmployeeWorkflowAssignment + stage progress / approval tables are
  // intentionally NOT exposed in this batch — see the tenant-safe
  // registry comment for the full rationale (composer joins not added;
  // EmployeeWorkflowAssignment carries the audit-known R-6 tenant-
  // attribution gap from Phase 3 #1).

  workflows: {
    label: 'Workflows', group: 'single', tables: ['Workflows'],
    primaryTable: 'workflows', primaryAlias: 'wf', softDelete: true, joins: [],
    fields: {
      id:          { alias: 'wf', dbCol: 'id',          type: 'string',  label: 'ID', hideByDefault: true },
      name:        { alias: 'wf', dbCol: 'name',        type: 'string',  label: 'Name' },
      description: { alias: 'wf', dbCol: 'description', type: 'string',  label: 'Description' },
      status:      { alias: 'wf', dbCol: 'status',      type: 'enum',    label: 'Status' },
      isDefault:   { alias: 'wf', dbCol: 'isDefault',   type: 'boolean', label: 'Default' },
      isPublic:    { alias: 'wf', dbCol: 'isPublic',    type: 'boolean', label: 'Public (cross-tenant template)' },
      createdAt:   { alias: 'wf', dbCol: 'createdAt',   type: 'date',    label: 'Created At' },
      updatedAt:   { alias: 'wf', dbCol: 'updatedAt',   type: 'date',    label: 'Updated At' },
    },
    defaultColumns: ['name', 'status', 'isDefault', 'isPublic', 'createdAt', 'updatedAt'],
  },

  job_ads: {
    label: 'Job Ads', group: 'single', tables: ['Job Ads'],
    primaryTable: 'job_ads', primaryAlias: 'ja', softDelete: true, joins: [],
    fields: {
      id:           { alias: 'ja', dbCol: 'id',           type: 'string', label: 'ID', hideByDefault: true },
      title:        { alias: 'ja', dbCol: 'title',        type: 'string', label: 'Title' },
      slug:         { alias: 'ja', dbCol: 'slug',         type: 'string', label: 'Slug' },
      category:     { alias: 'ja', dbCol: 'category',     type: 'string', label: 'Category' },
      city:         { alias: 'ja', dbCol: 'city',         type: 'string', label: 'City' },
      country:      { alias: 'ja', dbCol: 'country',      type: 'string', label: 'Country' },
      contractType: { alias: 'ja', dbCol: 'contractType', type: 'string', label: 'Contract Type' },
      salaryMin:    { alias: 'ja', dbCol: 'salaryMin',    type: 'number', label: 'Salary Min' },
      salaryMax:    { alias: 'ja', dbCol: 'salaryMax',    type: 'number', label: 'Salary Max' },
      currency:     { alias: 'ja', dbCol: 'currency',     type: 'string', label: 'Currency' },
      status:       { alias: 'ja', dbCol: 'status',       type: 'string', label: 'Status' },
      publishedAt:  { alias: 'ja', dbCol: 'publishedAt',  type: 'date',   label: 'Published At' },
      createdAt:    { alias: 'ja', dbCol: 'createdAt',    type: 'date',   label: 'Created At' },
    },
    defaultColumns: ['title', 'slug', 'city', 'country', 'contractType', 'status', 'publishedAt'],
  },
};

// ─── Service ─────────────────────────────────────────────────────────────────

/** LP-LEAK-01: tenant predicate of the dashboard's recent-activity feed. */
export function dashboardAuditTenantWhere(actor?: { tenantId?: string | null }): { tenantId: string } | { id: { in: string[] } } {
  const t = (actor?.tenantId ?? '').toString().trim();
  return t ? { tenantId: t } : { id: { in: [] } };
}

@Injectable()
export class ReportsService {
  constructor(
    private prisma: PrismaService,
    private flags: FeatureFlagsService,
    // Phase 2 (TW-007): the dashboard document counters come from the
    // Documents & Compliance list predicate itself.
    @Optional() private documents?: DocumentsService,
  ) {}

  /**
   * Phase 2.1 integration switch.
   *
   * - When `TENANT_SAFE_REPORTS_ENABLED=false` (production default),
   *   this method returns false and the legacy executeReport runs.
   * - When true, the report's source must be marked READY in the
   *   tenant-safe registry; if it is, the safe runtime is invoked.
   *   Sources marked DISABLED still go through the legacy path so
   *   reports keep working during a partial migration.
   *
   * The actual delegation lives inside `executeReport()` so the
   * legacy code path is untouched when the flag is OFF.
   */
  /**
   * Phase 2B (PD-4, doc 107): the agency column of a default-engine source is
   * the one the safe registry declares for the same source (no second table of
   * agency columns). A source without a safe definition, or whose definition
   * reads another primary table, gets no agency column — allowed only when its
   * primary table carries none (global reference data such as document_types);
   * otherwise the scope is refused (fail closed, `REPORT.SOURCE_NOT_TENANT_SCOPED`).
   */
  private agencyScopeDefOf(source: string, primaryTable: string, primaryAlias: string): { primaryTable: string; primaryAlias: string; agencyColumn: string | null } {
    const safe = TENANT_SAFE_SOURCES[source]?.def;
    if (safe && safe.primaryTable === primaryTable) return { primaryTable, primaryAlias, agencyColumn: safe.agencyColumn ?? null };
    if (AGENCY_SCOPED_TABLES.has(primaryTable)) {
      throw new BadRequestException({
        code: 'REPORT.SOURCE_NOT_TENANT_SCOPED',
        message: 'This data source cannot be restricted to your tenant and is not available',
        params: { table: primaryTable },
      });
    }
    return { primaryTable, primaryAlias, agencyColumn: null };
  }

  private isTenantSafeRoute(source: string): boolean {
    if (!this.flags.tenantSafeReportsEnabled()) return false;
    const m = TENANT_SAFE_SOURCES[source];
    return !!m && m.status === 'READY';
  }

  // ── Phase 3 Reports Hardening — Phase A helpers ──────────────────────────

  /**
   * Resolve the caller's effective permission set (role + agency
   * overrides), mirroring the RolesGuard lookup. Used by the per-source
   * gate so a user with `reports:read` can't build, run, or export a
   * Finance/Attendance/Document source they have no module access to.
   */
  private async resolveCallerPermissions(caller?: PermissionCaller): Promise<Set<string>> {
    const userId = caller?.id;
    if (!userId) return new Set();
    // Phase 7A-RBAC (B6): a request principal carries the role it holds in
    // the SELECTED tenant (JwtStrategy). Its permissions are resolved exactly
    // as RolesGuard and /auth/me resolve them — never from the home role of
    // another tenant.
    if (caller?.roleSource) {
      return resolveEffectivePermissions(this.prisma, { id: userId, roleId: caller.roleId ?? null, roleSource: caller.roleSource as any, agencyId: caller.agencyId ?? null });
    }
    // Internal callers without a request principal: the home role.
    return resolveEffectivePermissions(this.prisma, { id: userId, roleId: (await this.prisma.user.findUnique({ where: { id: userId }, select: { roleId: true } }))?.roleId ?? null, roleSource: 'home', agencyId: caller?.agencyId ?? null });
  }

  /**
   * Throw ForbiddenException if the caller lacks the parent-module
   * permission gating the requested data source. Sources not listed
   * in REPORT_SOURCE_PERMISSION are treated as catalog/global and need
   * only the generic `reports:read` (the controller already enforces it).
   */
  private async assertSourcePermitted(source: string, caller?: PermissionCaller) {
    const requirements = reportSourceRequirements(source);
    if (!requirements.length) return; // catalog/global source
    const perms = await this.resolveCallerPermissions(caller);
    const missing = requirements.filter((p) => !perms.has(p));
    if (missing.length) {
      throw new ForbiddenException({
        code: 'REPORT.SOURCE_FORBIDDEN',
        message: `You do not have permission to build reports on "${source}".`,
        params: { source, required: missing.join(', ') },
      });
    }
  }

  /** Enforce at-least-one column for create/update/preview. */
  private assertColumnsNotEmpty(columns?: { columnName: string }[]) {
    if (!columns || columns.length === 0) {
      throw new BadRequestException({
        code: 'REPORT.COLUMNS_EMPTY',
        message: 'Select at least one column before previewing, saving, or running the report.',
      });
    }
  }

  /** Doc 104 RP-D3: refuse a grouped or aggregate-only definition at save
   *  time with the same 400 the engine gives at preview and run. Unknown
   *  sources are left to the existing checks. */
  private assertDefinitionShape(dataSource: string | undefined, columns?: ReportColumnDto[], sorting?: ReportSortingDto[]) {
    const def = dataSource ? SOURCE_DEFS[dataSource] : undefined;
    if (!def) return;
    assertReportShapeValid((columns ?? []).map(this.mapColumn), (sorting ?? []).map(this.mapSorting), def.fields);
  }

  /**
   * Clamp an arbitrary client limit into the safe window. `max` is set by the
   * server only (doc 104 RP-D4b: the export cap of the format); a client
   * value never raises it.
   */
  private clampRunLimit(raw?: number | string, max: number = REPORTS_RUN_MAX_LIMIT): number {
    const n = Number(raw ?? 100);
    if (!Number.isFinite(n) || n <= 0) return 100;
    return Math.min(Math.max(1, Math.floor(n)), max);
  }

  // ── Schema introspection ─────────────────────────────────────────────────

  /**
   * List sources the CALLER is entitled to build reports on, given
   * their parent-module permissions. Sources with no entry in the
   * permission map (catalog/global) are always returned.
   */
  async getDataSources(caller?: PermissionCaller) {
    const perms = caller?.id ? await this.resolveCallerPermissions(caller) : null;
    return Object.entries(SOURCE_DEFS)
      .filter(([key]) => {
        const requirements = reportSourceRequirements(key);
        if (!requirements.length) return true;  // global/catalog
        if (!perms) return false;               // anonymous: empty list
        return requirements.every((p) => perms.has(p));
      })
      .map(([key, def]) => ({
        key,
        label: def.label,
        group: def.group,
        tables: def.tables,
        // Phase 3 Reports Hardening — Phase D: surface `hideByDefault`
        // so the frontend can collapse raw-UUID columns behind a
        // "Show advanced" toggle, and `defaultColumns` so the builder
        // can pre-populate business-friendly identifiers when the
        // source is picked.
        fields: Object.entries(def.fields).map(([f, meta]) => ({
          key: f,
          label: meta.label,
          type: meta.type,
          hideByDefault: meta.hideByDefault ?? false,
        })),
        defaultColumns: def.defaultColumns ?? [],
      }));
  }

  // ── Phase 3 Reports Hardening — Phase B (#17) ownership / sharing ───────

  /**
   * Permission rank used to compare an actor's grant against an
   * operation. Higher number ⇒ more capability.
   *   VIEW(1)  RUN(2)  EDIT(3)  SHARE(4)
   */
  private static readonly SHARE_RANK: Record<string, number> = {
    VIEW: 1, RUN: 2, EDIT: 3, SHARE: 4,
  };

  private grantRank(p?: string | null): number {
    return p ? (ReportsService.SHARE_RANK[p] ?? 0) : 0;
  }

  /**
   * Resolve the access level the actor has on a report.
   *   - owner             → SHARE (full)
   *   - PUBLIC_IN_TENANT  → RUN   (same-tenant + reports:read; edit/share still need explicit grant)
   *   - explicit share    → whatever the row says
   *   - otherwise         → null  (no access; treat as 404 to avoid existence-disclosure)
   */
  private async resolveReportAccess(
    report: { id: string; createdById: string | null; tenantId: string | null; visibility: any },
    caller?: { id?: string; agencyId?: string; tenantId?: string | null; roleId?: string | null; roleSource?: string },
  ): Promise<{ level: 'OWNER' | 'SHARE' | 'EDIT' | 'RUN' | 'VIEW' | null }> {
    if (!caller?.id) return { level: null };
    if (report.createdById && report.createdById === caller.id) return { level: 'OWNER' };

    // Explicit share row wins over visibility-derived access, unless
    // tenant fences exclude the actor.
    const share = await this.prisma.reportShare.findUnique({
      where: { reportId_userId: { reportId: report.id, userId: caller.id } },
      select: { permission: true },
    });
    // Cross-tenant rejection: a shared user from a different tenant
    // must not gain access just because someone shared it with them.
    const sameTenant = !!(report.tenantId && caller.tenantId && report.tenantId === caller.tenantId);
    if (share && sameTenant) {
      return { level: share.permission as any };
    }

    if (report.visibility === 'PUBLIC_IN_TENANT' && sameTenant) {
      const perms = await this.resolveCallerPermissions(caller);
      if (perms.has('reports:read')) return { level: 'RUN' };
    }
    return { level: null };
  }

  private async assertReportAccessOrThrow(
    report: any,
    caller: any,
    needed: 'VIEW' | 'RUN' | 'EDIT' | 'SHARE',
  ): Promise<void> {
    const { level } = await this.resolveReportAccess(report, caller);
    if (level === 'OWNER') return; // owner always wins
    const have = this.grantRank(level);
    const want = this.grantRank(needed);
    if (have < want) {
      // Use 404 instead of 403 so we don't disclose the existence of
      // reports in other tenants / shared spaces the actor can't see.
      throw new NotFoundException({ code: 'REPORT.NOT_FOUND', message: 'Report not found' });
    }
  }

  /**
   * WHERE clause that limits a list query to reports the actor can see.
   *
   * Phase 2B (PHASE2A-PD-2 = B, approved 2026-12-19; doc 107): the share
   * branch is tenant-fenced IN THE QUERY, before anything is fetched, counted
   * or paged — the same rule as `resolveReportAccess` (a share counts only
   * when the report's tenant equals the caller's selected tenant). A caller
   * without a selected tenant has no share branch at all: a missing tenant
   * never validates a share. Historical cross-tenant share rows are kept
   * unchanged; they simply confer no visibility. Owner access (including a
   * legacy untenanted private report) and PUBLIC_IN_TENANT are unchanged.
   */
  private async accessibleReportsWhere(caller?: PermissionCaller & { tenantId?: string | null }) {
    if (!caller?.id) return { id: '__none__' }; // anonymous: empty
    const perms = await this.resolveCallerPermissions(caller);
    const reportsRead = perms.has('reports:read');
    const selectedTenant = (caller.tenantId ?? '').toString().trim();
    const ors: any[] = [
      { createdById: caller.id },                                  // owner
    ];
    if (selectedTenant) {
      ors.push({ tenantId: selectedTenant, shares: { some: { userId: caller.id } } }); // same-tenant sharee only
    }
    if (reportsRead && selectedTenant) {
      ors.push({ visibility: 'PUBLIC_IN_TENANT', tenantId: selectedTenant }); // public-in-tenant
    }
    return { deletedAt: null, OR: ors };
  }

  // ── CRUD ─────────────────────────────────────────────────────────────────

  async create(dto: CreateReportDto, userId?: string, caller?: PermissionCaller & { tenantId?: string | null }) {
    await this.assertSourcePermitted(dto.dataSource, { ...caller, id: userId });
    this.assertColumnsNotEmpty(dto.columns);
    this.assertDefinitionShape(dto.dataSource, dto.columns, dto.sorting);

    return this.prisma.report.create({
      data: {
        name:        dto.name,
        description: dto.description,
        dataSource:  dto.dataSource,
        createdById: userId,
        tenantId:    caller?.tenantId ?? null,
        // visibility defaults to PRIVATE at the column level; we set it
        // explicitly so the audit log records it.
        visibility:  'PRIVATE' as any,
        filters: { create: (dto.filters  ?? []).map(this.mapFilter) },
        columns: { create: (dto.columns  ?? []).map(this.mapColumn) },
        sorting: { create: (dto.sorting  ?? []).map(this.mapSorting) },
      },
      include: this.include,
    });
  }

  /**
   * Phase 2B (PHASE2A-PD-2, doc 107): the `?tenantId=` override of the report
   * list is validated against the server-authorized context. Only a principal
   * with platform authority for this request may name another tenant, and only
   * an existing tenant; an unknown tenant is refused
   * (TENANT.SELECTION_NOT_AUTHORIZED), never silently widened. A non-platform
   * caller's value is dropped (its session tenant applies), as before.
   */
  private async validateTenantOverride(caller: { agencyIsSystem?: boolean; tenantId?: string | null } | undefined, tenantIdQuery?: string): Promise<string> {
    const override = tenantIdQuery?.trim() ?? '';
    if (!override || !caller || !hasPlatformAuthority(caller as any)) return '';
    if (override !== (caller.tenantId ?? '')) {
      const exists = await this.prisma.tenant.findFirst({ where: { id: override }, select: { id: true } }); // @tenant-reviewed: phase2b-report-list-override
      if (!exists) throw tenantSelectionDenied();
    }
    return override;
  }

  async findAll(
    caller?: { id?: string; agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null; roleId?: string | null; roleSource?: string },
    tenantIdQuery?: string,
  ) {
    // Phase 3 Reports Hardening — list only reports the actor can see.
    // Phase F2 (SPIKE-010) — SUPER USER may override the session tenant
    // for the access check via ?tenantId=. Non-SUPER callers' value is
    // dropped (helper checks agencyIsSystem === true).
    // Phase 2B (PD-2): override validated — see validateTenantOverride.
    const override = await this.validateTenantOverride(caller, tenantIdQuery);
    const effectiveCaller = caller
      ? { ...caller, tenantId: override || caller.tenantId }
      : caller;
    const where = await this.accessibleReportsWhere(effectiveCaller);
    return this.prisma.report.findMany({
      where,
      include: this.include,
      orderBy: { updatedAt: 'desc' },
    });
  }

  /** Internal lookup with no access check — only used by methods that
   *  immediately gate it via `assertReportAccessOrThrow`. */
  private async loadReportRaw(id: string) {
    const report = await this.prisma.report.findFirst({
      where: { id, deletedAt: null },
      include: this.include,
    });
    if (!report) throw new NotFoundException({ code: 'REPORT.NOT_FOUND', message: 'Report not found' });
    return report;
  }

  async findOne(id: string, caller?: { id?: string; agencyId?: string; tenantId?: string | null; roleId?: string | null; roleSource?: string }) {
    const report = await this.loadReportRaw(id);
    if (caller) await this.assertReportAccessOrThrow(report, caller, 'VIEW');
    return report;
  }

  async update(id: string, dto: UpdateReportDto, caller?: { id?: string; agencyId?: string; tenantId?: string | null; roleId?: string | null; roleSource?: string }) {
    const report = await this.loadReportRaw(id);
    // Editing requires EDIT level (owner counts automatically).
    if (caller) await this.assertReportAccessOrThrow(report, caller, 'EDIT');
    if (dto.dataSource) await this.assertSourcePermitted(dto.dataSource, caller);
    this.assertColumnsNotEmpty(dto.columns);
    this.assertDefinitionShape(dto.dataSource ?? report.dataSource, dto.columns, dto.sorting);
    await this.prisma.$transaction([
      this.prisma.reportFilter.deleteMany({ where: { reportId: id } }),
      this.prisma.reportColumn.deleteMany({ where: { reportId: id } }),
      this.prisma.reportSorting.deleteMany({ where: { reportId: id } }),
      this.prisma.report.update({
        where: { id },
        data: {
          name: dto.name, description: dto.description, dataSource: dto.dataSource,
          filters: { create: (dto.filters  ?? []).map(this.mapFilter) },
          columns: { create: (dto.columns  ?? []).map(this.mapColumn) },
          sorting: { create: (dto.sorting  ?? []).map(this.mapSorting) },
        },
      }),
    ]);
    return this.loadReportRaw(id);
  }

  async remove(id: string, caller?: { id?: string; agencyId?: string; tenantId?: string | null; roleId?: string | null; roleSource?: string }) {
    const report = await this.loadReportRaw(id);
    // Delete is owner-only by design (Phase B). A SHARE-level grant
    // does NOT permit delete; the share model can't grant destructive
    // power on someone else's report.
    if (caller) {
      const { level } = await this.resolveReportAccess(report, caller);
      if (level !== 'OWNER') {
        throw new NotFoundException({ code: 'REPORT.NOT_FOUND', message: 'Report not found' });
      }
    }
    await this.prisma.report.update({ where: { id }, data: { deletedAt: new Date(), deletedBy: caller?.id ?? null } });
    return { message: 'Report deleted' };
  }

  private get include() {
    return {
      filters: true,
      columns: { orderBy: { position: 'asc' as const } },
      sorting: { orderBy: { position: 'asc' as const } },
      // Phase 3 Reports Hardening — display createdBy + shares so the
      // future UI can render "Created by … · Shared with N · Visibility".
      createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
      shares: {
        select: {
          userId: true,
          permission: true,
          grantedById: true,
          grantedAt: true,
          // Don't pull full user rows; the UI can join on userId when
          // it lands. Phase B keeps this lean.
        },
      },
    };
  }

  // ── Sharing endpoints (Phase B, backend-only) ───────────────────────────

  async setVisibility(
    id: string,
    visibility: 'PRIVATE' | 'SHARED' | 'PUBLIC_IN_TENANT',
    caller?: { id?: string; agencyId?: string; tenantId?: string | null; roleId?: string | null; roleSource?: string },
  ) {
    const report = await this.loadReportRaw(id);
    if (caller) {
      // Visibility is an ownership-tier operation. SHARE grants alone
      // can't make a private report public; only the owner.
      const { level } = await this.resolveReportAccess(report, caller);
      if (level !== 'OWNER') {
        throw new NotFoundException({ code: 'REPORT.NOT_FOUND', message: 'Report not found' });
      }
    }
    await this.prisma.report.update({ where: { id }, data: { visibility: visibility as any } });
    return this.loadReportRaw(id);
  }

  async shareWithUser(
    id: string,
    body: { userId: string; permission?: 'VIEW' | 'RUN' | 'EDIT' | 'SHARE' },
    caller?: { id?: string; agencyId?: string; tenantId?: string | null; roleId?: string | null; roleSource?: string },
  ) {
    const report = await this.loadReportRaw(id);
    if (caller) await this.assertReportAccessOrThrow(report, caller, 'SHARE');
    if (!body?.userId) {
      throw new BadRequestException({ code: 'REPORT.SHARE_USER_REQUIRED', message: 'userId is required' });
    }
    // Cross-tenant share guard: the grantee must belong to the same
    // tenant as the report. Use the user's primary agency tenant.
    const grantee = await this.prisma.user.findUnique({
      where: { id: body.userId },
      select: { id: true, agency: { select: { tenantId: true } } },
    });
    if (!grantee) {
      throw new BadRequestException({ code: 'REPORT.SHARE_USER_NOT_FOUND', message: 'User not found' });
    }
    const granteeTenantId = (grantee as any).agency?.tenantId ?? null;
    if (report.tenantId && granteeTenantId && report.tenantId !== granteeTenantId) {
      throw new BadRequestException({
        code: 'REPORT.SHARE_CROSS_TENANT',
        message: 'Cannot share a report with a user outside the report tenant.',
      });
    }
    const permission = (body.permission ?? 'VIEW') as any;
    await this.prisma.reportShare.upsert({
      where: { reportId_userId: { reportId: id, userId: body.userId } },
      update: { permission, grantedById: caller?.id ?? null },
      create: { reportId: id, userId: body.userId, permission, grantedById: caller?.id ?? null },
    });
    // Sharing implicitly promotes a PRIVATE report to SHARED so the
    // list visibility reflects the change.
    if ((report as any).visibility === 'PRIVATE') {
      await this.prisma.report.update({ where: { id }, data: { visibility: 'SHARED' as any } });
    }
    return this.loadReportRaw(id);
  }

  async revokeShare(
    id: string,
    userId: string,
    caller?: { id?: string; agencyId?: string; tenantId?: string | null; roleId?: string | null; roleSource?: string },
  ) {
    const report = await this.loadReportRaw(id);
    if (caller) await this.assertReportAccessOrThrow(report, caller, 'SHARE');
    await this.prisma.reportShare.deleteMany({ where: { reportId: id, userId } });
    return this.loadReportRaw(id);
  }

  private mapFilter  = (f: ReportFilterDto)  => ({ fieldName: f.fieldName, operator: f.operator, value: f.value ?? '', value2: f.value2, valueType: f.valueType ?? 'string' });
  private mapColumn  = (c: ReportColumnDto)  => ({ columnName: c.columnName, displayName: c.displayName, dataType: c.dataType ?? 'string', isGrouped: c.isGrouped ?? false, isAggregated: c.isAggregated ?? false, aggregationType: c.aggregationType, position: c.position ?? 0 });
  private mapSorting = (s: ReportSortingDto) => ({ columnName: s.columnName, direction: s.direction ?? 'ASC', position: s.position ?? 0 });

  // ── Run (dynamic query) ───────────────────────────────────────────────────

  async run(id: string, opts: RunReportDto = {}, caller?: ReportCaller) {
    const report = await this.loadReportRaw(id);
    // Phase 3 Reports Hardening — Phase B: gate by per-user access
    // (RUN or higher), then the source permission, then clamp the page.
    if (caller) await this.assertReportAccessOrThrow(report, caller, 'RUN');
    await this.assertSourcePermitted(report.dataSource, caller);
    const safeLimit = this.clampRunLimit(opts.limit);
    return this.executeReport(report, { ...opts, limit: safeLimit }, caller); // Phase 1.3 (SEC-08): caller decides the tenant predicate
  }

  /**
   * Phase 3 Reports Hardening (Phase A) — preview an UNSAVED report
   * definition. Does not persist anything. Returns at most
   * REPORTS_PREVIEW_LIMIT rows. Used by the frontend "Preview" button
   * so a user can iterate on a draft without polluting the saved
   * reports list.
   *
   * Per-source permissions and tenant safety apply identically to the
   * saved-report Run path; this method is purely a "build it in
   * memory, run it, throw it away" shortcut.
   */
  async previewInline(
    dto: { dataSource: string; columns?: ReportColumnDto[]; filters?: ReportFilterDto[]; sorting?: ReportSortingDto[] },
    caller?: ReportCaller,
  ) {
    if (!dto?.dataSource) {
      throw new BadRequestException({ code: 'REPORT.DATA_SOURCE_REQUIRED', message: 'dataSource is required.' });
    }
    await this.assertSourcePermitted(dto.dataSource, caller);
    this.assertColumnsNotEmpty(dto.columns);
    this.assertDefinitionShape(dto.dataSource, dto.columns, dto.sorting);

    const ephemeral = {
      id: '__preview__',
      dataSource: dto.dataSource,
      filters: (dto.filters  ?? []).map(this.mapFilter),
      columns: (dto.columns  ?? []).map(this.mapColumn),
      sorting: (dto.sorting  ?? []).map(this.mapSorting),
    } as any;
    return this.executeReport(ephemeral, { page: 1, limit: REPORTS_PREVIEW_LIMIT }, caller, REPORTS_RUN_MAX_LIMIT, 'preview'); // Phase 1.3 (SEC-08); Phase 2B: audited as a preview
  }

  /**
   * Tenant-safe execution path (Phase 2.1).
   *
   * Implementation strategy: the dormant runtime under
   * `src/saas/reports/runtime/` builds the WHERE / SELECT / FROM via
   * `buildTenantSafeWhere` and the safe registry. This adapter mounts
   * the same builder inline (no SaaS-module-DI coupling required),
   * derives the active tenant from the `RequestContext` ALS frame,
   * runs the SQL through `$queryRawUnsafe` ONLY because
   * the SQL string is fully static (identifiers via the registry) and
   * all values are positional parameters. Since doc 104 RP-D8 the
   * statements run on the client of one REPEATABLE READ, READ ONLY
   * transaction (`inReportSnapshot`), so they read one snapshot.
   *
   * Fails loud when:
   *   - flag is ON but no tenant context is in scope
   *   - source is not in the safe registry as READY
   *   - the safe builder rejects the request
   *
   * The legacy code path is untouched.
   */
  private async executeReportTenantSafe(
    report: any,
    opts: RunReportDto,
    caller?: ReportCaller,
    rowCap: number = REPORTS_RUN_MAX_LIMIT,
  ): Promise<{ columns: any[]; rows: any[]; total: number; primaryTotal?: number; page: number; limit: number; historicalOrphans?: HistoricalOrphanSummary }> {
    /* eslint-disable @typescript-eslint/no-require-imports */
    // Local require keeps this off the legacy module-load path so
    // disabling the flag literally executes zero new code.
    const { TENANT_SAFE_SOURCES: SOURCES } = require('../saas/reports/runtime/report-sources');
    const { composeReportSql } = require('../saas/reports/runtime/compose-sql');
    const { safeFiltersOf } = require('./safe-report-filters');
    const { TenantContext, UserContext } = require('../saas/context/als');
    /* eslint-enable @typescript-eslint/no-require-imports */

    const m = SOURCES[report.dataSource as string];
    if (!m || m.status !== 'READY' || !m.def) {
      throw new BadRequestException({
        code: 'REPORT.TENANT_SAFE_SOURCE_DISABLED',
        message: `Source "${report.dataSource}" is not enabled in tenant-safe mode.`,
        detail: m?.reason,
      });
    }

    const tenant = TenantContext.optional?.();
    if (!tenant) {
      // Phase 2B (doc 107, §3.5 of the Phase 2B authorization): a safe request
      // without a tenant context is REFUSED, for every caller (platform
      // included). It never falls back to the less restricted default engine.
      // The Phase 2.2 soft fallback (re-entering executeReport with the safe
      // route disabled when TENANT_CONTEXT_REQUIRED_FOR_SAFE_REPORTS=false) is
      // removed; the flag itself is unchanged and still read by the staging
      // tooling.
      throw new BadRequestException({
        code: 'REPORT.TENANT_CONTEXT_REQUIRED',
        message: 'Tenant-safe reports require an active tenant context.',
      });
    }
    const user = UserContext.optional?.() ?? null;

    // Doc 104 RP-D9 (a): the stored filter format (fieldName / operator /
    // value / value2 / valueType), read as the legacy engine reads it. A filter
    // the composer cannot apply is refused with a 400, never dropped.
    const filters = safeFiltersOf(report.filters ?? [], m.def.fields);
    // Preserve the stored shape. The composer validates the projection
    // against the safe source registry before opening the snapshot.
    const cols: (string | ShapeColumn)[] = report.columns ?? [];
    const sorts = ((report.sorting ?? []) as any[])
      .filter(s => s && Object.prototype.hasOwnProperty.call(m.def.fields, s.columnName))
      .map(s => ({ field: s.columnName, direction: s.direction === 'DESC' ? 'DESC' : 'ASC' }));

    // Phase 2 Package E (REV-045): stored tenant and ownership must agree on
    // the primary table and on every tenant-owned joined table. A joined row
    // in conflict excludes the primary row (a LEFT join without a match
    // stays). Catalog joins carry no tenant.
    const engineTerms = [
      ...consistencyTerms([{ table: m.def.primaryTable, alias: m.def.primaryAlias }]),
      ...(m.def.tenantAwareJoins ?? [])
        .filter((j: any) => (j.kind ?? 'tenant-equality') !== 'catalog')
        .map((j: any) => `"${String(j.alias).replace(/"/g, '')}"."id" IS NULL OR ${consistencyTerms([{ table: j.table, alias: j.alias }])[0] ?? 'TRUE'}`),
    ];
    // Doc 100 F-4: rows of a missing employee are excluded from the normal
    // rows and totals and summarised separately (stamped with this tenant only).
    const orphanRule = orphanRuleFor(report.dataSource);
    // Doc 105 PR-02 (a): a row whose stored tenant is NULL counts for its
    // owner's tenant, primary and joined, with the legacy engine's rule
    // (report-tenant-scope.ts). The consistency terms above still exclude a
    // stamped row in conflict with its owner.
    //
    // Doc 105 PR-03 (a): the agency restriction follows the list pages for the
    // same caller (report-agency-scope.ts), decided from the authenticated
    // caller rather than the optional UserContext, so it holds whether or not
    // MULTI_TENANT_ENABLED attaches one.
    const buildCtx = {
      tenantId: tenant.id, platformAdmin: !!user?.platformAdmin,
      agencyScope: reportAgencyScope(m.def, caller),
      ownerTenantTerm: (table: string, alias: string) => consistencyTerms([{ table, alias }])[0],
    };
    const composed = composeReportSql(
      // Doc 104 RP-D4b: the same server-side cap as the legacy engine (run and
      // preview 1,000; an export the cap of its format).
      { def: m.def, filters, columns: cols, sorts, page: opts.page, limit: this.clampRunLimit(opts.limit, rowCap),
        engineTerms: orphanRule ? [...engineTerms, parentExistsSql(orphanRule, m.def.primaryAlias)] : engineTerms },
      buildCtx,
    );

    // The SQL was composed by the safe runtime under
    // backend/src/saas/reports/runtime/. Identifiers come from the
    // validated SourceDef; values are positional parameters; the
    // tenant filter is the FIRST AND-term.
    const orphanComposed = orphanRule
      ? composeReportSql(
        { def: m.def, filters, columns: cols, page: 1, limit: 1, engineTerms: [...engineTerms, parentMissingSql(orphanRule, m.def.primaryAlias)] },
        buildCtx,
      )
      : null;
    // Doc 104 RP-D8: the rows, the count and the orphan summary read one
    // snapshot (REPEATABLE READ, READ ONLY), so `total` and the rows agree.
    const { rows, totalRows, summary } = await inReportSnapshot(this.prisma, async (db) => {
      const rows = await db.$queryRawUnsafe<any[]>(composed.sql, ...composed.params); // @tenant-reviewed: tenant-safe-report-runtime
      const totalRows = await db.$queryRawUnsafe<{ n: number; primaryTotal: number }[]>(composed.countSql, ...composed.params); // @tenant-reviewed: tenant-safe-report-runtime
      const summary = orphanComposed && orphanRule
        ? await db.$queryRawUnsafe<any[]>(`SELECT ${orphanSummarySelect(orphanRule, m.def.primaryAlias)} FROM ${orphanComposed.fromWhere}`, ...orphanComposed.params) // @tenant-reviewed: tenant-safe-report-runtime (same tenant term as the report; doc 100 F-4 separate orphan totals)
        : null;
      return { rows, totalRows, summary };
    });
    const total = Number(totalRows[0]?.n ?? 0);
    // Doc 104 RP-D5 (§5.6 item 5): the distinct primary rows, as in the legacy engine.
    const primaryTotal = Number(totalRows[0]?.primaryTotal ?? 0);
    const historicalOrphans: HistoricalOrphanSummary | undefined = summary ? orphanSummaryOf(summary[0], false) : undefined;

    // Doc 105 PR-05 (a): a column's heading is the report's stored displayName
    // when it has one, as in the legacy engine; otherwise the registry label.
    // The screen and every export print this heading.
    const storedHeading = new Map<string, string>();
    for (const c of (report.columns ?? []) as any[]) {
      if (c && typeof c === 'object' && typeof c.columnName === 'string' && typeof c.displayName === 'string' && c.displayName.trim()) {
        storedHeading.set(c.columnName, c.displayName);
      }
    }
    // Doc 105 PR-06 (a): the response metadata carries the legacy engine's
    // column type ('string' for an id, 'number' for an amount). Only the label
    // in `columns[].type` changes; the registry, the SQL and the row values
    // keep the internal 'uuid' / 'decimal' handling and precision.
    const legacyFields: Record<string, { type?: string }> = SOURCE_DEFS[report.dataSource as string]?.fields ?? {};
    return {
      columns: composed.columns.map((c: { key: string; label: string; type: string }) => ({
        ...c, label: storedHeading.get(c.key) ?? c.label, type: responseColumnType(c.type, legacyFields[c.key]?.type),
      })),
      rows: composed.shape === 'plain' ? rows : rows.map(row => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, typeof value === 'bigint'
          ? (Number.isSafeInteger(Number(value)) ? Number(value) : value.toString()) : value]),
      )),
      total,
      ...(composed.shape === 'plain' ? { primaryTotal } : {}),
      page: composed.page,
      limit: composed.limit,
      ...(historicalOrphans ? { historicalOrphans } : {}),
    };
  }

  private async executeReport(
    report: any,
    opts: RunReportDto,
    caller?: ReportCaller,
    // Doc 104 RP-D4b: the row cap of this call, set by the server. Run and
    // preview use the default; only `export()` passes the format's cap.
    rowCap: number = REPORTS_RUN_MAX_LIMIT,
    // Phase 2B (doc 107 §6): which operation reads, for the platform finance audit.
    operation: 'preview' | 'run' | 'export' = 'run',
  ): Promise<{ columns: any[]; rows: any[]; total: number; primaryTotal?: number; page: number; limit: number; historicalOrphans?: HistoricalOrphanSummary }> {
    // Phase 1.3 (SEC-08): resolved FIRST — a tenant caller without a session
    // tenant is refused on every engine path (safe runtime or legacy).
    const reportTenant = reportTenantOf(caller);
    // Phase 2.1: when the tenant-safe flag is on AND the source is
    // mapped READY, route through the new runtime. Any failure here
    // throws — we deliberately do NOT fall back silently to the
    // legacy engine, because that would mask tenant-safety bugs.
    if (this.isTenantSafeRoute(report.dataSource)) {
      return this.executeReportTenantSafe(report, opts, caller, rowCap);
    }

    const { page = 1 } = opts;
    // Phase 3 Reports Hardening — defence in depth. Any caller path
    // that reaches the legacy engine still gets bounded rows even if
    // it somehow bypassed the `run()` / `previewInline()` clamps.
    const limit = this.clampRunLimit(opts.limit, rowCap);
    const source = report.dataSource as string;
    const def = SOURCE_DEFS[source];
    if (!def) throw new BadRequestException(`Unknown data source: ${source}`);

    const { primaryTable, primaryAlias, softDelete, joins, fields } = def;

    // ── Column selection ─────────────────────────────────────────────────
    const cols: any[] = report.columns.length
      ? report.columns
      : Object.entries(fields).map(([k, v]) => ({
          columnName: k, displayName: v.label,
          isAggregated: false, aggregationType: null, isGrouped: false,
        }));

    // Doc 104 RP-D3: a grouped or aggregate-only report whose columns or sort
    // keys cannot be expressed correctly is refused with a 400 before any SQL
    // runs (it used to fail in the database with a 500). Stored reports are
    // not rewritten.
    const shape = assertReportShapeValid(cols, report.sorting as any[], fields);

    const selectParts: string[] = [];
    for (const col of cols) {
      const f = fields[col.columnName];
      if (!f) continue;
      const colRef = `${f.alias}."${f.dbCol}"`;
      if (col.isAggregated && col.aggregationType) {
        selectParts.push(`${aggregateOf(col)}(${colRef}) AS "${col.columnName}"`);
      } else {
        selectParts.push(`${colRef} AS "${col.columnName}"`);
      }
    }
    if (selectParts.length === 0) selectParts.push(`${primaryAlias}.*`);

    // ── FROM + JOIN ───────────────────────────────────────────────────────
    // Phase 1.3 (SEC-08): every joined table carries the tenant predicate in
    // its ON clause (a LEFT JOIN keeps the primary row but never attaches a
    // child row of another tenant); the primary table's predicate is the
    // first WHERE term. Both are mandatory for a tenant caller and do not
    // depend on the report's own filters or on any feature flag.
    const joinSql = joins.map(j => {
      const childScope = reportTenant ? tableTenantPredicate(j.table, j.alias, reportTenant) : null;
      return childScope
        ? Prisma.sql`${Prisma.raw(`${j.joinType} JOIN "${j.table}" AS ${j.alias} ON (${j.on})`)} AND ${childScope}`
        : Prisma.raw(`${j.joinType} JOIN "${j.table}" AS ${j.alias} ON ${j.on}`);
    });
    const fromSql = joinSql.length
      ? Prisma.sql`${Prisma.raw(`"${primaryTable}" AS ${primaryAlias}`)} ${Prisma.join(joinSql, ' ')}`
      : Prisma.raw(`"${primaryTable}" AS ${primaryAlias}`);

    // ── WHERE clause ─────────────────────────────────────────────────────
    const conditions: Prisma.Sql[] = [];
    if (reportTenant) {
      const primaryScope = tableTenantPredicate(primaryTable, primaryAlias, reportTenant);
      if (primaryScope) conditions.push(primaryScope);
      // Phase 2B (PHASE2A-PD-4 = B, doc 107): the PR-03 (a) agency scope, from
      // the one policy (`reportAgencyScope`) and the source's agency column as
      // the safe registry declares it. Applies to tenant callers only (platform
      // callers get no agency term, as in the lists); next to the tenant term,
      // so it binds before filters, grouping, aggregation, sorting, paging,
      // counting and export.
      const agencyDef = this.agencyScopeDefOf(source, primaryTable, primaryAlias);
      const agencyTerm = agencyScopeSql(reportAgencyScope(agencyDef, caller), agencyDef);
      if (agencyTerm) conditions.push(agencyTerm);
    }
    if (softDelete) conditions.push(Prisma.sql`${Prisma.raw(`${primaryAlias}."deletedAt"`)} IS NULL`);

    for (const filter of (report.filters as any[])) {
      const f = fields[filter.fieldName];
      if (!f) continue; // whitelist: skip unknown fields

      const col    = Prisma.raw(`${f.alias}."${f.dbCol}"`);
      const casted = this.castValue(filter.value, filter.valueType);

      switch (filter.operator) {
        case 'eq':          conditions.push(Prisma.sql`${col} = ${casted}`); break;
        case 'ne':          conditions.push(Prisma.sql`${col} != ${casted}`); break;
        case 'gt':          conditions.push(Prisma.sql`${col} > ${casted}`); break;
        case 'gte':         conditions.push(Prisma.sql`${col} >= ${casted}`); break;
        case 'lt':          conditions.push(Prisma.sql`${col} < ${casted}`); break;
        case 'lte':         conditions.push(Prisma.sql`${col} <= ${casted}`); break;
        case 'like':        conditions.push(Prisma.sql`${col} ILIKE ${'%' + filter.value + '%'}`); break;
        case 'between': {
          const c2 = filter.value2 ? this.castValue(filter.value2, filter.valueType) : null;
          if (c2 !== null) conditions.push(Prisma.sql`${col} BETWEEN ${casted} AND ${c2}`);
          break;
        }
        case 'in': {
          const vals = (filter.value || '').split(',').map((v: string) => this.castValue(v.trim(), filter.valueType));
          if (vals.length) conditions.push(Prisma.sql`${col} = ANY(${vals})`);
          break;
        }
        case 'is_null':     conditions.push(Prisma.sql`${col} IS NULL`);     break;
        case 'is_not_null': conditions.push(Prisma.sql`${col} IS NOT NULL`); break;
      }
    }

    // Doc 100 F-4: rows whose employee no longer exists are excluded from the
    // normal rows / counts / aggregates and summarised separately below.
    const orphanRule = orphanRuleFor(source);
    const baseWhere = conditions.length ? Prisma.join(conditions, ' AND ') : Prisma.sql`TRUE`;
    const whereClause = orphanRule ? Prisma.sql`${baseWhere} AND ${Prisma.raw(parentExistsSql(orphanRule, primaryAlias))}` : baseWhere;

    // ── GROUP BY ──────────────────────────────────────────────────────────
    const groupedCols = cols.filter((c: any) => c.isGrouped && fields[c.columnName]);
    const groupByClause = groupedCols.length
      ? Prisma.sql`GROUP BY ${Prisma.join(
          groupedCols.map((c: any) => Prisma.raw(`${fields[c.columnName].alias}."${fields[c.columnName].dbCol}"`)),
          ', ',
        )}`
      : Prisma.empty;

    // A "plain" report has no grouped and no aggregated column: one output row
    // per row of FROM … WHERE (doc 104 step 1, RP-D1 and RP-D2). Grouped and
    // aggregate-only reports follow RP-D3 (step 2).
    const plainReport = shape === 'plain';

    // ── ORDER BY ──────────────────────────────────────────────────────────
    let orderByClause: Prisma.Sql = Prisma.empty;
    if (plainReport) {
      const validSorts = (report.sorting as any[]).filter((s: any) => fields[s.columnName]);
      const sortParts = validSorts
        .map((s: any) => Prisma.raw(
          `${fields[s.columnName].alias}."${fields[s.columnName].dbCol}" ${s.direction === 'DESC' ? 'DESC' : 'ASC'}`,
        ));
      const fallbackOrder = `${primaryAlias}."createdAt" DESC`;
      const orderParts = sortParts.length ? sortParts : [Prisma.raw(fallbackOrder)];
      // Doc 104 RP-D1: the sort keys above are not unique (ties on createdAt or on
      // any report column), so LIMIT/OFFSET pages could repeat one row and skip
      // another. The row key (the primary table's id, then the id of each joined
      // table in join order) makes the order total: for these LEFT JOIN chains
      // each output row is one distinct combination of matched ids, or the single
      // NULL-extended row of an unmatched parent. Identifiers come from SOURCE_DEFS
      // only. Direction follows the first ORDER BY key.
      const keyDir = sortParts.length ? (validSorts[0].direction === 'DESC' ? 'DESC' : 'ASC') : 'DESC';
      for (const alias of [primaryAlias, ...joins.map(j => j.alias)]) {
        orderParts.push(Prisma.raw(`${alias}."id" ${keyDir}`));
      }
      orderByClause = Prisma.sql`ORDER BY ${Prisma.join(orderParts, ', ')}`;
    } else if (shape === 'grouped') {
      // Doc 104 RP-D3: sort keys as grouped column references or aggregate
      // expressions, then every grouped column (the group key). There is no
      // createdAt fallback: it is neither grouped nor aggregated.
      orderByClause = Prisma.sql`ORDER BY ${Prisma.raw(groupedOrderTerms(cols, report.sorting as any[], fields).join(', '))}`;
    }
    // Aggregate-only: exactly one row, so no ORDER BY at all.

    const offset = (Number(page) - 1) * Number(limit);
    const dataSql = Prisma.sql`
      SELECT ${Prisma.raw(selectParts.join(', '))}
      FROM ${fromSql}
      WHERE ${whereClause}
      ${groupByClause}
      ${orderByClause}
      LIMIT ${Number(limit)} OFFSET ${offset}
    `;

    // Doc 104 RP-D8: the count, the rows and the orphan summary read one
    // snapshot (REPEATABLE READ, READ ONLY), so `total` and the rows agree
    // even while other requests write.
    let total = 0;
    let primaryTotal = 0;
    let rows: any[] = [];
    let historicalOrphans: HistoricalOrphanSummary | undefined;
    await inReportSnapshot(this.prisma, async (db) => {
      // ── Count ─────────────────────────────────────────────────────────────
      if (plainReport) {
        // Doc 104 RP-D2: `total` counts the rows the data query returns. A
        // one-to-many joined source returns one row per parent/child pair, so the
        // former COUNT(DISTINCT primary id) hid rows from any client paging up to
        // `total`. That figure is kept as the additive `primaryTotal`.
        const distinctPrimaryExpr = joins.length
          ? `COUNT(DISTINCT ${primaryAlias}."id")`
          : 'COUNT(*)';
        const countSql = Prisma.sql`
          SELECT COUNT(*) AS "rowTotal", ${Prisma.raw(distinctPrimaryExpr)} AS "primaryTotal"
          FROM ${fromSql}
          WHERE ${whereClause}
        `;
        const countResult: any[] = await db.$queryRaw(countSql);
        total = Number(countResult[0]?.rowTotal ?? 0);
        primaryTotal = Number(countResult[0]?.primaryTotal ?? 0);
      } else if (shape === 'grouped') {
        // Doc 104 RP-D3: the number of groups, over the same FROM, JOINs, WHERE
        // and GROUP BY as the data query.
        const countResult: any[] = await db.$queryRaw(Prisma.sql`
          SELECT COUNT(*) AS "groupTotal"
          FROM (SELECT 1 FROM ${fromSql} WHERE ${whereClause} ${groupByClause}) AS report_groups
        `);
        total = Number(countResult[0]?.groupTotal ?? 0);
      } else {
        // Aggregate-only: an aggregate without GROUP BY always returns one row.
        total = 1;
      }

      // ── Data ──────────────────────────────────────────────────────────────
      rows = await db.$queryRaw(dataSql);

      // Doc 100 F-4: the separate historical-orphan totals, under the SAME tenant
      // predicate and filters (a tenant sees only orphans stamped with its own
      // tenant; unstamped orphans count for platform callers only).
      if (orphanRule) {
        const summary: any[] = await db.$queryRaw(Prisma.sql`
          SELECT ${Prisma.raw(orphanSummarySelect(orphanRule, primaryAlias))}
          FROM ${fromSql}
          WHERE ${baseWhere} AND ${Prisma.raw(parentMissingSql(orphanRule, primaryAlias))}
        `);
        historicalOrphans = orphanSummaryOf(summary[0], !reportTenant);
      }
    });

    const safeRows = rows.map(r => {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(r)) {
        out[k] = typeof v === 'bigint' ? Number(v) : v;
      }
      return out;
    });

    // Phase 2B (PHASE2A-PD-1, doc 107 §6): a platform caller reads financial
    // records of EVERY tenant here (the legacy platform path stays unscoped
    // while TENANT_SAFE_REPORTS_ENABLED is off). The read is recorded in the
    // existing platform audit trail BEFORE any row, total or export file is
    // released; when it cannot be recorded the request fails closed
    // (FINANCE.PLATFORM_AUDIT_UNAVAILABLE) and nothing is returned.
    if (!reportTenant && primaryTable === 'financial_records') {
      await recordPlatformFinanceRead(this.prisma, {
        actorId: String(caller?.id ?? ''),
        action: operation === 'preview' ? 'PLATFORM_FINANCE_REPORT_PREVIEW' : operation === 'export' ? 'PLATFORM_FINANCE_REPORT_EXPORT' : 'PLATFORM_FINANCE_REPORT_RUN',
        outcome: 'ALLOWED',
        tenantId: null,
        metadata: { scope: 'platform-all-tenants', source: 'finance', page: Number(page), returnedRows: safeRows.length, total: Number(total), filterCount: (report.filters as any[]).length },
      });
    }

    return {
      columns: cols
        .filter((c: any) => fields[c.columnName])
        .map((c: any) => ({ key: c.columnName, label: c.displayName, type: fields[c.columnName]?.type ?? 'string' })),
      rows: safeRows,
      total,
      ...(plainReport ? { primaryTotal } : {}),
      page:  Number(page),
      limit: Number(limit),
      ...(historicalOrphans ? { historicalOrphans } : {}),
    };
  }

  // ── Export ────────────────────────────────────────────────────────────────

  async export(
    id: string,
    format: ExportFormat,
    locale: ServerLocale = 'en',
    caller?: ReportCaller,
  ): Promise<{ buffer: Buffer; mimeType: string; filename: string; truncated?: ExportTruncation }> {
    const report = await this.loadReportRaw(id);
    if (caller) await this.assertReportAccessOrThrow(report, caller, 'RUN');
    await this.assertSourcePermitted(report.dataSource, caller); // Phase 1.3 (SEC-08): same source gate as run
    // Doc 104 RP-D4b: the row cap of the format (Excel and PDF 10,000, Word
    // 1,000), in either engine. The rows are page 1 of the report's total
    // order (RP-D1, RP-D3), so the cut-off is repeatable, and an export that
    // leaves rows out says so (RP-D4).
    const cap = REPORTS_EXPORT_MAX_ROWS[format];
    if (!cap) throw new BadRequestException(`Unsupported format: ${format}`);
    const { columns, rows: rawRows, total, historicalOrphans } = await this.executeReport(report, { page: 1, limit: cap }, caller, cap, 'export');
    const truncated = exportTruncationOf(rawRows.length, total);
    // Phase 1.3 (REV-040): export cells follow the JSON response rule — no
    // confidential storage locator in an Excel / PDF / Word export.
    const rows = sanitizeExportRows(rawRows);
    let file: { buffer: Buffer; mimeType: string; filename: string };
    switch (format) {
      case ExportFormat.EXCEL: file = await this.toExcel(report, columns, rows, locale, historicalOrphans, truncated); break;
      case ExportFormat.PDF:   file = await this.toPdf(report, columns, rows, locale, historicalOrphans, truncated); break;
      case ExportFormat.WORD:  file = await this.toWord(report, columns, rows, locale, historicalOrphans, truncated); break;
      default: throw new BadRequestException(`Unsupported format: ${format}`);
    }
    return truncated ? { ...file, truncated } : file;
  }

  // ── Dashboard ─────────────────────────────────────────────────────────────

  /**
   * Phase 3 (TW-007, approved decision 1.1): document figures on the mixed
   * dashboard need the same authority as the document list (GET /documents:
   * its role set AND `documents:read` in the session tenant, exactly as
   * RolesGuard decides it since Phase 7A BD-07 — a listed role name alone no
   * longer suffices, and revoking documents:read hides the figures);
   * `reports:read` alone grants no confidential document counters.
   */
  static readonly DOCUMENT_LIST_REQUIREMENT = {
    roles: ['System Admin', 'HR Manager', 'Compliance Officer', 'Recruiter', 'Finance', 'Read Only'],
    permissions: ['documents:read'],
  } as const;

  async canReadDocuments(user: any): Promise<boolean> {
    if (!user) return false;
    try {
      return await requirementSatisfied(
        user.role,
        { roles: [...ReportsService.DOCUMENT_LIST_REQUIREMENT.roles], permissions: [...ReportsService.DOCUMENT_LIST_REQUIREMENT.permissions] },
        () => resolveEffectivePermissions(this.prisma as any, user),
      );
    } catch {
      return false; // fail closed
    }
  }

  // Same read permission and per-user restriction as GET /logs.
  async dashboardActivityScope(user: any): Promise<{ userId?: string } | null> {
    if (!user?.id) return null;
    try {
      const allowed = await requirementSatisfied(user.role, {
        roles: [...FULL_ACCESS_ROLES, 'Recruiter', 'Finance', 'Read Only'],
        permissions: ['logs:read'],
      }, () => resolveEffectivePermissions(this.prisma as any, user));
      if (!allowed) return null;
      return FULL_ACCESS_ROLES.includes(user.role) ? {} : { userId: user.id };
    } catch { return null; }
  }

  async getDashboard(
    actor?: { role?: string; agencyId?: string; agencyIsSystem?: boolean; tenantId?: string | null },
    docCaller?: DocumentCaller,
    docTenantId?: string | null,
    includeDocuments = true,
    activityScope: { userId?: string } | null = null,
  ) {
    const now              = new Date();
    const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    // External tenants (anyone whose agency is not the Tempworks
    // root) are scoped to their own agency's candidates, regardless
    // of role name. Agency-side roles further restrict to CANDIDATE
    // tier so Lead counts never surface in their dashboard.
    const isExternalActor = !!actor?.agencyId && (actor as any)?.agencyIsSystem !== true;
    // Phase 2 (#5 #8) — every aggregation also follows the caller's
    // currently-selected tenant, so the dashboard cards never count
    // records from a tenant the user isn't switched into.
    //
    // Use the same SUPER tenant predicate the list pages use
    // (Employees/Applicants/...) so a SUPER-selected tenant catches
    // records whose own tenantId is null/mis-stamped but whose
    // agency belongs to the selected tenant. Without this the
    // dashboard tile is strictly smaller than the list total.
    const superTenantPredicate = buildSuperUserTenantWhere(actor as any, actor?.tenantId ?? null);
    const tenantFilter: any = superTenantPredicate
      ? { AND: [superTenantPredicate] }
      : (actor?.tenantId ? { tenantId: actor.tenantId } : {});
    // The Applicants page lists LEAD-tier rows (Candidates and
    // Employees live on their own pages). Match that scope here so
    // the "View All Applicants" deep link lands on the same total.
    const applicantScope: any = { deletedAt: null, tier: 'LEAD' as any, ...tenantFilter };
    if (isExternalActor) {
      applicantScope.agencyId = actor!.agencyId;
    }

    // Document tenant predicate must match what the Documents &
    // Compliance list page uses, otherwise the dashboard tiles
    // disagree with the list (and with its own KPI tiles). We need
    // the entity-based fallback: a doc whose own tenantId is null /
    // mis-stamped still belongs to the tenant when its owning
    // employee/applicant/agency does. Without this fallback the
    // dashboard counter is strictly smaller than the list count.
    let docTenantWhere: any = {};
    if (actor?.tenantId) {
      const targetTenantId = actor.tenantId;
      const [empIdsRow, appIdsRow, agencyIdsRow] = await Promise.all([
        this.prisma.employee.findMany({ where: { tenantId: targetTenantId }, select: { id: true } }),
        this.prisma.applicant.findMany({ where: { tenantId: targetTenantId }, select: { id: true } }),
        this.prisma.agency.findMany({ where: { tenantId: targetTenantId }, select: { id: true } }),
      ]);
      const entityOr: any[] = [{ tenantId: targetTenantId }];
      if (empIdsRow.length)     entityOr.push({ entityType: 'EMPLOYEE',  entityId: { in: empIdsRow.map(e => e.id) } });
      if (appIdsRow.length)     entityOr.push({ entityType: 'APPLICANT', entityId: { in: appIdsRow.map(a => a.id) } });
      if (agencyIdsRow.length)  entityOr.push({ entityType: 'AGENCY',    entityId: { in: agencyIdsRow.map(a => a.id) } });
      docTenantWhere = { OR: entityOr };
    }

    // Employee counts in the dashboard cards must honour the same
    // rules the employees list does: every external tenant — any role
    // inside a non-system agency — sees only the subset of employees
    // explicitly granted via EmployeeAgencyAccess. Tempworks-root
    // users keep the global view.
    // Phase 1.2 (BD-05): same session-tenant predicate as the employees list
    // (own stamp, or the agency's tenant for an unstamped row).
    const sessionEmpPredicate = sessionTenantRecordWhere(actor as any);
    const employeeScope: any = sessionEmpPredicate
      ? { deletedAt: null, AND: [sessionEmpPredicate] }
      : { deletedAt: null, ...tenantFilter };
    if (isExternalActor) {
      const grants = await this.prisma.employeeAgencyAccess.findMany({
        where: { agencyId: actor!.agencyId!, canView: true },
        select: { employeeId: true },
      });
      const allowedIds = grants.map((g: { employeeId: string }) => g.employeeId);
      // Phase 1.2 (BD-05): list and KPI must agree. The employees list shows
      // an agency-side caller its own agency's employees PLUS granted ones
      // (EmployeesService.findAll); the card counted only the grants.
      employeeScope.AND = [...(employeeScope.AND ?? []), {
        OR: [
          { agencyId: actor!.agencyId! },
          ...(allowedIds.length ? [{ id: { in: allowedIds } }] : []),
        ],
      }];
    }

    // eslint-disable-next-line prefer-const
    let [
      totalEmp, activeEmp, empThisMonth, empByStatus,
      pendingApps, totalApp, appByStatus,
      expiringSoonCount, expiredUnrenewedCount,
      stageTemplates,
      avgDaysResult,
      approvedCount, decidedCount,
      recentEmployees,
      expiredDocsList,
      recentActivity,
    ] = await Promise.all([
      // ── Employees ──
      this.prisma.employee.count({ where: employeeScope }),
      this.prisma.employee.count({ where: { ...employeeScope, status: 'ACTIVE' } }),
      this.prisma.employee.count({ where: { ...employeeScope, createdAt: { gte: startOfThisMonth } } }),
      // The "Employees by status" chart: same scope as the total above, so
      // the bars always add up to the card.
      this.prisma.employee.groupBy({ by: ['status'], where: employeeScope, _count: { id: true }, orderBy: { status: 'asc' } }),

      // ── Applicants ──
      // "Pending" = status NEW (submitted but no action taken yet)
      this.prisma.applicant.count({ where: { ...applicantScope, status: 'NEW' } }),
      this.prisma.applicant.count({ where: applicantScope }),
      this.prisma.applicant.groupBy({ by: ['status'], where: applicantScope, _count: { id: true } }),

      // ── Documents ──
      // Aligned with /documents/kpis so dashboard tiles always match
      // the Documents & Compliance page counters and list.
      // Expiring soon: expiryDate in (now, +60 days] (excludes already expired)
      // Phase 2 (TW-007, BD-22): legacy fallback only (no documents service
      // wired); the served values come from DocumentsService.expiryOverview
      // below — the list predicate itself.
      this.prisma.document.count({ where: { ...ACTIVE_DOCUMENT_WHERE, AND: [...(docTenantWhere?.OR ? [{ OR: docTenantWhere.OR }] : []), expiringSoonWhere(now)] } }),
      this.prisma.document.count({ where: { ...ACTIVE_DOCUMENT_WHERE, AND: [...(docTenantWhere?.OR ? [{ OR: docTenantWhere.OR }] : []), expiredWhere(now)] } }),

      // ── Pipeline (StageTemplates with active EmployeeStage counts) ──
      // Phase 3 (#1 R-1b) — scope the nested employeeStages count through
      // the parent Employee's tenant. EmployeeStage has no flat tenantId;
      // the relation predicate is the only safe filter.
      this.prisma.stageTemplate.findMany({
        where: { isActive: true },
        orderBy: { order: 'asc' },
        include: {
          _count: {
            select: {
              employeeStages: {
                where: {
                  status: 'IN_PROGRESS',
                  ...(actor?.tenantId ? { employee: { tenantId: actor.tenantId } } : {}),
                },
              },
            },
          },
        },
      }),

      // ── Avg processing days: average (completedAt - startedAt) across completed stages ──
      // Uses raw SQL because Prisma doesn't aggregate date diffs natively
      this.prisma.$queryRaw`
        SELECT COALESCE(
          AVG(EXTRACT(EPOCH FROM ("completedAt" - "startedAt")) / 86400.0), 0
        )::float AS avg_days
        FROM employee_stages
        WHERE status = 'COMPLETED'
          AND "completedAt" IS NOT NULL
          AND "startedAt"   IS NOT NULL
      ` as Promise<{ avg_days: number }[]>,

      // ── Approval rate: approved / (approved + rejected) ──
      // Phase 3 (#1 R-1c) — scope through the relation chain
      // approval → progress → assignment → candidate.tenantId.
      // CandidateStageApproval has no flat tenantId; the candidate at
      // the end of the chain is the tenant authority.
      this.prisma.candidateStageApproval.count({
        where: {
          decision: 'APPROVED',
          ...(actor?.tenantId
            ? { progress: { assignment: { candidate: { tenantId: actor.tenantId } } } }
            : {}),
        },
      }),
      this.prisma.candidateStageApproval.count({
        where: {
          decision: { in: ['APPROVED', 'REJECTED'] },
          ...(actor?.tenantId
            ? { progress: { assignment: { candidate: { tenantId: actor.tenantId } } } }
            : {}),
        },
      }),

      // ── Recent employees: last 5 registrations ──
      this.prisma.employee.findMany({
        where: employeeScope,
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true, firstName: true, lastName: true,
          employeeNumber: true, status: true, createdAt: true, photoUrl: true,
        },
      }),

      // ── Expired documents (not yet renewed), latest 5 ──
      // Phase 3 (#1 R-1a) — scope to caller's tenant so the dashboard
      // detail list matches the counter four lines above. Without the
      // predicate SUPER + pilot-off would see expired documents from
      // every tenant while the count it sits under is correctly scoped.
      this.prisma.document.findMany({
        where: { ...ACTIVE_DOCUMENT_WHERE, AND: [...(docTenantWhere?.OR ? [{ OR: docTenantWhere.OR }] : []), expiredWhere(now)] },
        orderBy: [{ expiryDate: 'desc' }, { id: 'asc' }],
        take: 5,
        include: { documentType: { select: { name: true, code: true } } },
      }),

      // ── Recent activity from audit log, last 10 entries ──
      // Local pilot LP-LEAK-01: only audit rows stamped with the tenant the
      // dashboard is computed for (the session tenant; a platform caller's
      // selected tenant). No tenant: no rows (fail closed). Unstamped rows
      // are never shown here. Same stamp rule as the audit-log screen (SEC-30).
      this.prisma.auditLog.findMany({
        where: activityScope ? { ...dashboardAuditTenantWhere(actor), ...activityScope } : { id: { in: [] } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, action: true, entity: true, entityId: true, userEmail: true, createdAt: true },
      }),
    ]);

    // Phase 2 (TW-007, BD-22): the document counters and the expired list are
    // the Documents & Compliance list's own figures for the same caller and
    // tenant, so the card equals the list it opens (archived, deleted and
    // deleted-owner documents excluded; Bratislava expiry rule).
    let expiryScopeTenantId: string | null = docTenantId ?? actor?.tenantId ?? null;
    if (this.documents && docCaller) {
      const ov = await this.documents.expiryOverview(
        (docTenantId ? { tenantId: docTenantId } : {}) as any, docCaller, 5,
      );
      expiringSoonCount = ov.expiringSoon;
      expiredUnrenewedCount = ov.expired;
      expiredDocsList = ov.expiredDocuments as any;
    } else {
      expiryScopeTenantId = actor?.tenantId ?? null;
    }

    // Batch-resolve owner names for expired documents
    const eIds = expiredDocsList.filter(d => d.entityType === 'EMPLOYEE').map(d => d.entityId);
    const aIds = expiredDocsList.filter(d => d.entityType === 'APPLICANT').map(d => d.entityId);
    const [docEmps, docApps] = await Promise.all([
      eIds.length ? this.prisma.employee.findMany({ where: { id: { in: eIds } }, select: { id: true, firstName: true, lastName: true } }) : [],
      aIds.length ? this.prisma.applicant.findMany({ where: { id: { in: aIds } }, select: { id: true, firstName: true, lastName: true } }) : [],
    ]);
    const empNameMap = Object.fromEntries(docEmps.map(e => [e.id, `${e.firstName} ${e.lastName}`]));
    const appNameMap = Object.fromEntries(docApps.map(a => [a.id, `${a.firstName} ${a.lastName}`]));

    const avgDays = avgDaysResult[0]?.avg_days
      ? parseFloat((avgDaysResult[0].avg_days as any).toFixed(1))
      : null;
    const approvalRate = decidedCount > 0
      ? parseFloat(((approvedCount / decidedCount) * 100).toFixed(1))
      : null;

    return {
      // Widget 1: Total Employees
      // Widget 2: Active Employees
      employees: {
        total:        totalEmp,
        active:       activeEmp,
        newThisMonth: empThisMonth,  // delta = employees added this calendar month
        byStatus:     empByStatus.map((e: any) => ({ status: e.status, count: e._count.id })),
      },

      // Widget 3: Pending Applications
      // "Pending" defined as: applicant.status = 'NEW' (submitted, no action taken yet)
      applicants: {
        total:   totalApp,
        pending: pendingApps,
        byStatus: appByStatus.map(a => ({ status: a.status, count: (a._count as any).id })),
      },

      // Widget 4: Expiring Documents
      // Widget 8: Expired Documents (not yet renewed)
      // Phase 3 (TW-007): null without document-read authority.
      documents: !includeDocuments ? null : {
        // Phase 2 (BD-22): expiry date today … today+60 (Europe/Bratislava)
        expiringSoon:          expiringSoonCount,
        // Phase 2 (BD-22): expiry date before today (Europe/Bratislava) or
        // stored EXPIRED; archived (incl. renewed originals), deleted and
        // deleted-owner documents excluded — the D&C "Expired" list.
        expiredUnrenewedCount: expiredUnrenewedCount,
        // The tenant the counters were computed for; the dashboard card
        // links to the list with this tenant (TW-007 navigation).
        tenantId:              expiryScopeTenantId,
      },

      // Widget 5: Recruitment Pipeline
      // stages: StageTemplate list with IN_PROGRESS employee count
      // avgProcessingDays: mean calendar days across all COMPLETED employee stages
      // approvalRate: approved / (approved+rejected) × 100 across all candidate stage approvals
      pipeline: {
        stages: stageTemplates.map(st => ({
          id:       st.id,
          name:     st.name,
          order:    st.order,
          category: st.category,
          color:    st.color,
          count:    (st._count as any).employeeStages,
        })),
        avgProcessingDays: avgDays,
        approvalRate:      approvalRate,
      },

      // Widget 7: Recent Employees
      recentEmployees,

      // Widget 8: Expired Documents List
      expiredDocuments: (includeDocuments ? expiredDocsList : []).map(doc => ({
        id:           doc.id,
        docId:        doc.docId,
        name:         doc.name,
        entityType:   doc.entityType,
        entityId:     doc.entityId,
        expiryDate:   doc.expiryDate,
        status:       doc.status,
        documentType: doc.documentType,
        ownerName:    doc.entityType === 'EMPLOYEE'
          ? (empNameMap[doc.entityId] ?? null)
          : (appNameMap[doc.entityId] ?? null),
      })),

      // Widget 6: Recent Activity Feed
      // Source: AuditLog — covers all UPLOAD/VERIFY/REJECT/CREATE/UPDATE/DELETE events
      recentActivity,
    };
  }

  // ── Excel ─────────────────────────────────────────────────────────────────

  /** Doc 100 F-4: the separate historical-orphan section of an export (none when there are no orphans). */
  private orphanNoteLines(h: HistoricalOrphanSummary | undefined, locale: ServerLocale): string[] {
    if (!h || h.count <= 0) return [];
    const lines = [
      tServer('reports.historicalOrphans.title', {}, locale, 'exports'),
      tServer('reports.historicalOrphans.detail', { count: h.count, hours: h.workingHours }, locale, 'exports'),
      tServer('reports.historicalOrphans.explanation', {}, locale, 'exports'),
    ];
    if (h.withoutTenantOwnership) lines.push(tServer('reports.historicalOrphans.withoutTenant', { count: h.withoutTenantOwnership }, locale, 'exports'));
    return lines;
  }

  /** Doc 104 RP-D4: the line that says an export left rows out (none when it holds every row). */
  private truncationNote(t: ExportTruncation | undefined, locale: ServerLocale): string | undefined {
    return t ? tServer('reports.truncated', { returned: t.returned, total: t.total }, locale, 'exports') : undefined;
  }

  private async toExcel(report: any, columns: any[], rows: any[], locale: ServerLocale = 'en', orphans?: HistoricalOrphanSummary, truncated?: ExportTruncation): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'TempWorks';
    wb.created = new Date();
    // Use the user-authored report name verbatim — that's user-authored
    // content, not a translatable label. Fall back to a localized
    // placeholder only when the report has no name.
    const sheetName = (report.name || tServer('reports.fallbackTitle', {}, locale, 'exports')).substring(0, 31);
    const ws = wb.addWorksheet(sheetName);

    // Title (columns.length data cols + 1 serial col)
    const lastCol = String.fromCharCode(64 + Math.max(columns.length + 1, 2));
    ws.mergeCells(`A1:${lastCol}1`);
    const titleCell = ws.getCell('A1');
    titleCell.value = report.name;
    titleCell.font  = { bold: true, size: 14, color: { argb: 'FF0F172A' } };
    titleCell.alignment = { horizontal: 'center' };

    ws.getCell('A2').value = `${tServer('common.exportedAt', {}, locale, 'exports')}: ${formatDisplayDateTime(new Date())}`;
    ws.getCell('A2').font  = { italic: true, size: 9, color: { argb: 'FF64748B' } };
    if (report.description) {
      ws.getCell('A3').value = report.description;
      ws.getCell('A3').font  = { size: 9, color: { argb: 'FF94A3B8' } };
    }
    // Doc 104 RP-D4: the truncation marker, on the line right above the table.
    const truncationLine = this.truncationNote(truncated, locale);
    if (truncationLine) {
      ws.getCell('A4').value = truncationLine;
      ws.getCell('A4').font  = { bold: true, size: 10, color: { argb: 'FF92400E' } };
    }

    // Header — first column is serial number
    const headerRow = ws.getRow(5);
    headerRow.height = 22;
    const noCell = headerRow.getCell(1);
    noCell.value = tServer('reports.rowNumber', {}, locale, 'exports');
    noCell.font  = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    noCell.fill  = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
    noCell.alignment = { horizontal: 'center', vertical: 'middle' };
    columns.forEach((col, i) => {
      const cell = headerRow.getCell(i + 2);
      cell.value = col.label;
      cell.font  = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill  = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = { bottom: { style: 'thin', color: { argb: 'FF1D4ED8' } } };
    });

    // Data
    // Doc 105 §12: money columns are native numbers with a fixed decimal
    // format (exact text when a number would lose precision); NULL is an
    // empty cell. Every other column keeps formatValue.
    const money = this.moneySpecs(report, columns);
    const moneyWidth = columns.map(() => 0);
    rows.forEach((row, ri) => {
      const wsRow = ws.getRow(ri + 6);
      // Serial number cell
      const snCell = wsRow.getCell(1);
      snCell.value = ri + 1;
      snCell.alignment = { horizontal: 'center' };
      if (ri % 2 === 1) snCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      snCell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } }, right: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
      // Data cells
      columns.forEach((col, ci) => {
        const cell = wsRow.getCell(ci + 2);
        const m = money[ci] ? formatMoneyCell(row[col.key], money[ci]!) : null;
        if (m && m.kind === 'blank') {
          cell.value = null;
        } else if (m && (m.kind === 'number' || m.kind === 'text')) {
          if (m.kind === 'number') { cell.value = m.value; cell.numFmt = m.numFmt; } else { cell.value = m.text; }
          cell.alignment = { horizontal: 'right' };
          moneyWidth[ci] = Math.max(moneyWidth[ci], m.text.length);
        } else {
          cell.value = this.formatValue(row[col.key]);
        }
        if (ri % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        cell.border = { bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } }, right: { style: 'hair', color: { argb: 'FFE2E8F0' } } };
      });
    });

    // Doc 100 F-4: separate historical-orphan totals below the data.
    this.orphanNoteLines(orphans, locale).forEach((line, i) => {
      const cell = ws.getCell(`A${rows.length + 8 + i}`);
      cell.value = line;
      cell.font = i === 0 ? { bold: true, size: 10, color: { argb: 'FF92400E' } } : { italic: true, size: 9, color: { argb: 'FF64748B' } };
    });

    ws.getColumn(1).width = 6; // # column
    columns.forEach((col, i) => {
      ws.getColumn(i + 2).width = Math.max(col.label.length + 4, 12, moneyWidth[i] + 3);
    });

    const raw = await wb.xlsx.writeBuffer();
    const buffer = Buffer.from(raw as ArrayBuffer);
    return { buffer, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: `${this.safeFilename(report.name)}.xlsx` };
  }

  // ── PDF ───────────────────────────────────────────────────────────────────

  private toPdf(report: any, columns: any[], rows: any[], locale: ServerLocale = 'en', orphans?: HistoricalOrphanSummary, truncated?: ExportTruncation): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
    return new Promise((resolve, reject) => {
      const doc    = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' } as any);
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve({ buffer: Buffer.concat(chunks), mimeType: 'application/pdf', filename: `${this.safeFilename(report.name)}.pdf` }));
      doc.on('error', reject);

      // Title is the user-authored report.name — render verbatim.
      // The "Generated: <ts> | N records" subtitle uses localized
      // labels (`common.generatedAt`, `common.recordsSuffix`).
      const generatedLabel = tServer('common.generatedAt', {}, locale, 'exports');
      const recordsLabel   = tServer('common.recordsSuffix', {}, locale, 'exports');
      doc.fontSize(16).font('Helvetica-Bold').fillColor('#0F172A').text(report.name || tServer('reports.fallbackTitle', {}, locale, 'exports'), { align: 'center' });
      doc.fontSize(9).font('Helvetica').fillColor('#64748B').text(`${generatedLabel}: ${formatDisplayDateTime(new Date())}  |  ${rows.length} ${recordsLabel}`, { align: 'center' });
      if (report.description) doc.fontSize(9).fillColor('#94A3B8').text(report.description, { align: 'center' });
      // Doc 104 RP-D4: the truncation marker, in the header above the table.
      const truncationLine = this.truncationNote(truncated, locale);
      if (truncationLine) doc.fontSize(9).font('Helvetica-Bold').fillColor('#92400E').text(truncationLine, { align: 'center' }).font('Helvetica');
      doc.moveDown(0.6);

      // Serial number column: 24pt, widened only when the highest row number
      // would not fit on one line (doc 104 RP-D4b: 10,000 rows has 5 digits).
      const snW    = Math.max(24, Math.ceil(doc.font('Helvetica').fontSize(7).widthOfString(String(Math.max(rows.length, 1)))) + 8);
      const pageW  = (doc as any).page.width - 72 - snW;
      const colW   = Math.max(Math.floor(pageW / Math.max(columns.length, 1)), 55);
      const tblW   = snW + colW * columns.length;
      const startX = ((doc as any).page.width - tblW) / 2;
      const rowH   = 16;
      const hdrH   = 20;
      let y = (doc as any).y;

      // Header
      doc.rect(startX, y, tblW, hdrH).fill('#2563EB');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      doc.text(tServer('reports.rowNumber', {}, locale, 'exports'), startX + 3, y + 6, { width: snW - 6, ellipsis: true });
      columns.forEach((col, i) => {
        // col.label is user-authored — render as-is.
        doc.text(col.label, startX + snW + i * colW + 3, y + 6, { width: colW - 6, ellipsis: true });
      });
      y += hdrH;

      // Rows
      // Doc 105 §12: money cells show the exact amount, right-aligned; a long
      // amount is shrunk to fit its column instead of being cut off.
      const money = this.moneySpecs(report, columns);
      doc.font('Helvetica').fontSize(7);
      rows.forEach((row, ri) => {
        if (y + rowH > (doc as any).page.height - 36) { doc.addPage(); y = 36; }
        if (ri % 2 === 0) doc.rect(startX, y, tblW, rowH).fill('#F8FAFC');
        doc.fillColor('#0F172A');
        doc.text(String(ri + 1), startX + 3, y + 4, { width: snW - 6, ellipsis: true });
        columns.forEach((col, i) => {
          const amount = money[i] ? moneyText(formatMoneyCell(row[col.key], money[i]!)) : null;
          if (amount !== null) this.pdfMoneyText(doc, amount, startX + snW + i * colW + 3, y + 4, colW - 6, 7);
          else doc.text(String(this.formatValue(row[col.key]) ?? ''), startX + snW + i * colW + 3, y + 4, { width: colW - 6, ellipsis: true });
        });
        doc.rect(startX, y, tblW, rowH).stroke('#E2E8F0');
        y += rowH;
      });

      // Doc 100 F-4: separate historical-orphan totals below the table.
      const orphanLines = this.orphanNoteLines(orphans, locale);
      if (orphanLines.length) {
        if (y + 60 > (doc as any).page.height - 36) { doc.addPage(); y = 36; }
        y += 10;
        orphanLines.forEach((line, i) => {
          doc.font(i === 0 ? 'Helvetica-Bold' : 'Helvetica').fontSize(i === 0 ? 9 : 8).fillColor(i === 0 ? '#92400E' : '#475569');
          doc.text(line, startX, y, { width: tblW });
          y = (doc as any).y + 2;
        });
      }

      // Footer brand prefix is localizable; report.name is user content.
      const brand = tServer('common.footerBrand', {}, locale, 'exports');
      doc.fillColor('#94A3B8').fontSize(8).text(`${brand} — ${report.name || ''}`.trim().replace(/—\s*$/, ''), 36, (doc as any).page.height - 20, { align: 'center' });
      doc.end();
    });
  }

  // ── Word ──────────────────────────────────────────────────────────────────

  private async toWord(report: any, columns: any[], rows: any[], locale: ServerLocale = 'en', orphans?: HistoricalOrphanSummary, truncated?: ExportTruncation): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
    const rowNumLabel = tServer('reports.rowNumber', {}, locale, 'exports');
    const snHeaderCell = new TableCell({
      children: [new Paragraph({ children: [new TextRun({ text: rowNumLabel, bold: true, color: 'FFFFFF', size: 20 })], spacing: { before: 80, after: 80 } })],
      shading: { fill: '2563EB' },
      margins: { top: 80, bottom: 80, left: 120, right: 120 },
    });

    const headerCells = [
      snHeaderCell,
      ...columns.map(col =>
        new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: col.label, bold: true, color: 'FFFFFF', size: 20 })], spacing: { before: 80, after: 80 } })],
          shading: { fill: '2563EB' },
          margins: { top: 80, bottom: 80, left: 120, right: 120 },
        }),
      ),
    ];

    // Doc 105 §12: money cells show the exact amount, right-aligned, on one
    // line: an amount wider than its share of the page (A4 portrait, the
    // document's default, columns of equal width) gets a smaller font.
    const money = this.moneySpecs(report, columns);
    const moneyCellPt = ReportsService.WORD_TEXT_WIDTH_TWIPS / (columns.length + 1) / 20 - 12;
    const dataRows = rows.map((row, ri) =>
      new TableRow({
        children: [
          new TableCell({
            children: [new Paragraph({ children: [new TextRun({ text: String(ri + 1), size: 18 })], spacing: { before: 60, after: 60 } })],
            shading: ri % 2 === 1 ? { fill: 'F8FAFC' } : undefined,
            margins: { top: 60, bottom: 60, left: 120, right: 120 },
          }),
          ...columns.map((col, ci) => {
            const amount = money[ci] ? moneyText(formatMoneyCell(row[col.key], money[ci]!)) : null;
            return new TableCell({
              children: [amount !== null
                ? new Paragraph({ children: [new TextRun({ text: amount, size: Math.round(fitFontSize(amount, moneyCellPt, 9, 6) * 2) })], alignment: AlignmentType.RIGHT, spacing: { before: 60, after: 60 } })
                : new Paragraph({ children: [new TextRun({ text: String(this.formatValue(row[col.key]) ?? ''), size: 18 })], spacing: { before: 60, after: 60 } })],
              shading: ri % 2 === 1 ? { fill: 'F8FAFC' } : undefined,
              margins: { top: 60, bottom: 60, left: 120, right: 120 },
            });
          }),
        ],
      }),
    );

    const generatedLabel = tServer('common.generatedAt', {}, locale, 'exports');
    const recordsLabel   = tServer('common.recordsSuffix', {}, locale, 'exports');
    const heading        = report.name || tServer('reports.fallbackTitle', {}, locale, 'exports');
    const docObj = new Document({
      sections: [{
        children: [
          new Paragraph({ text: heading, heading: HeadingLevel.HEADING_1 }),
          new Paragraph({ children: [new TextRun({ text: `${generatedLabel}: ${formatDisplayDateTime(new Date())}  |  ${rows.length} ${recordsLabel}`, color: '64748B', italics: true, size: 18 })] }),
          ...(report.description ? [new Paragraph({ children: [new TextRun({ text: report.description, color: '94A3B8', size: 18 })] })] : []),
          // Doc 104 RP-D4: the truncation marker, in the header above the table.
          ...(this.truncationNote(truncated, locale) ? [new Paragraph({ children: [new TextRun({ text: this.truncationNote(truncated, locale)!, bold: true, color: '92400E', size: 20 })] })] : []),
          new Paragraph({ text: '' }),
          new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [new TableRow({ children: headerCells, tableHeader: true }), ...dataRows] }),
          // Doc 100 F-4: separate historical-orphan totals below the table.
          ...this.orphanNoteLines(orphans, locale).map((line, i) => new Paragraph({
            children: [new TextRun({ text: line, bold: i === 0, italics: i > 0, color: i === 0 ? '92400E' : '64748B', size: i === 0 ? 20 : 18 })],
            spacing: { before: i === 0 ? 240 : 40 },
          })),
        ],
      }],
    });

    const buffer = await Packer.toBuffer(docObj);
    return { buffer, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename: `${this.safeFilename(report.name)}.docx` };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private castValue(raw: string, type: string): any {
    if (type === 'number')  return Number(raw);
    if (type === 'boolean') return raw === 'true';
    if (type === 'date')    return new Date(raw);
    return raw;
  }

  /** Doc 105 §12: the text width of a Word export page (A4 portrait, 1-inch margins: the docx defaults), in twips. */
  static readonly WORD_TEXT_WIDTH_TWIPS = 11906 - 2 * 1440;

  /**
   * Doc 105 §12: the money spec of each export column (null for any column
   * that is not money), from the trusted source registry and the stored
   * column's aggregation. Identical for both engines: it reads the report,
   * not the engine's result.
   */
  private moneySpecs(report: any, columns: { key: string }[]): (MoneyColumnSpec | null)[] {
    return columns.map((col) => moneyColumnOf(report?.dataSource, col.key, Array.isArray(report?.columns) ? report.columns : null));
  }

  /**
   * Doc 105 §12: one amount in a PDF cell — right-aligned, never cut off. An
   * amount wider than the cell is drawn in a smaller font (down to 3.5pt);
   * one still wider wraps inside the cell. The font size is restored after.
   */
  private pdfMoneyText(doc: any, text: string, x: number, y: number, width: number, baseSize: number) {
    const MIN = 3.5;
    doc.fontSize(baseSize);
    const natural = doc.widthOfString(text);
    if (natural <= width) {
      doc.text(text, x + width - natural, y, { lineBreak: false });
      return;
    }
    const size = Math.max(MIN, Math.floor((baseSize * width / natural) * 10) / 10);
    doc.fontSize(size);
    const w = doc.widthOfString(text);
    if (w <= width) doc.text(text, x + width - w, y + (baseSize - size) / 2, { lineBreak: false });
    else doc.text(text, x, y - 1, { width, align: 'right' });
    doc.fontSize(baseSize);
  }

  private formatValue(val: any): string | number | null {
    if (val === null || val === undefined) return '';
    if (val instanceof Date) {
      return formatDisplayDate(val);
    }
    if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(val)) {
      const out = formatDisplayDate(val);
      if (out) return out;
    }
    if (typeof val === 'object') return JSON.stringify(val);
    return val;
  }

  private safeFilename(name: string): string {
    return name.replace(/[^a-zA-Z0-9\-_]/g, '_').slice(0, 60) + `_${Date.now()}`;
  }
}
