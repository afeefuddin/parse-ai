/**
 * Field definitions per document type. Mirrors fixtures/expected-fields.json
 * (a test asserts they stay in sync).
 */
export const DOCUMENT_TYPES = ['invoice', 'lease', 'market_report'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const FIELD_TYPES = ['string', 'date', 'money', 'number', 'percent'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldDef {
  field: string;
  type: FieldType;
}

export const FIELDS: Record<DocumentType, readonly FieldDef[]> = {
  invoice: [
    { field: 'invoice_number', type: 'string' },
    { field: 'issue_date', type: 'date' },
    { field: 'due_date', type: 'date' },
    { field: 'vendor_name', type: 'string' },
    { field: 'total_amount', type: 'money' },
  ],
  lease: [
    { field: 'tenant_name', type: 'string' },
    { field: 'monthly_rent', type: 'money' },
    { field: 'security_deposit', type: 'money' },
    { field: 'lease_start', type: 'date' },
    { field: 'term_months', type: 'number' },
  ],
  market_report: [
    { field: 'report_quarter', type: 'string' },
    { field: 'market_area', type: 'string' },
    { field: 'vacancy_rate', type: 'percent' },
    { field: 'average_rent_1br', type: 'money' },
    { field: 'year_over_year_rent_growth', type: 'percent' },
    { field: 'median_household_income', type: 'money' },
  ],
};

/** Money is a decimal string (never a float) plus ISO-4217 currency. */
export interface Money {
  amount: string;
  currency: string;
}

/**
 * Normalized value by field type:
 *   string → string, date → 'YYYY-MM-DD', money → Money, number → number, percent → number (4.2 means 4.2%).
 */
export type NormalizedValue = string | number | Money;
