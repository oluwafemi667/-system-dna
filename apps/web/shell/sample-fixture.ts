import type { Edge, Relation, Resolution } from "@system-dna/graph-model";
import type { Entity, Snapshot } from "./entities";

/**
 * SAMPLE DATA. A small hand-written billing application, invented for exercising the workbench
 * (tree, search, selection, inspector, URL state) before the analyzer exists. It is not the result of
 * analyzing any repository, and the UI says so wherever it is shown. Nothing here is ever mixed into
 * real analysis output.
 */
export const SAMPLE_LABEL = "Sample data";
export const SAMPLE_NOTICE =
  "Sample data: a hand-written fixture for trying the workbench. It is not the analysis of any repository.";

const f = (path: string): Entity => ({ id: `file:${path}`, kind: "file", name: path.split("/").pop() ?? path, path });

const entities: Entity[] = [
  f("src/app/api/invoices/route.ts"),
  f("src/app/api/customers/route.ts"),
  f("src/server/billing/invoice.ts"),
  f("src/server/billing/tax.ts"),
  f("src/server/customers/customer.ts"),
  f("src/server/db/schema.ts"),
  f("src/server/db/client.ts"),
  f("package.json"),
  { id: "fn:createInvoice", kind: "function", name: "createInvoice", path: "src/server/billing/invoice.ts", line: 6 },
  { id: "fn:calculateTax", kind: "function", name: "calculateTax", path: "src/server/billing/tax.ts", line: 3 },
  { id: "fn:getCustomer", kind: "function", name: "getCustomer", path: "src/server/customers/customer.ts", line: 4 },
  { id: "fn:listInvoices", kind: "function", name: "listInvoices", path: "src/server/billing/invoice.ts", line: 14 },
  { id: "route:POST /api/invoices", kind: "route", name: "POST /api/invoices", path: "src/app/api/invoices/route.ts", line: 5 },
  { id: "route:GET /api/invoices", kind: "route", name: "GET /api/invoices", path: "src/app/api/invoices/route.ts", line: 12 },
  { id: "route:GET /api/customers", kind: "route", name: "GET /api/customers", path: "src/app/api/customers/route.ts", line: 4 },
  { id: "table:invoices", kind: "table", name: "invoices", path: "src/server/db/schema.ts", line: 3 },
  { id: "table:customers", kind: "table", name: "customers", path: "src/server/db/schema.ts", line: 11 },
  { id: "ext:tax-rates-api", kind: "external", name: "tax-rates-api", path: "src/server/billing/tax.ts", line: 5 },
];

const HASH = "0123456789abcdef";
let n = 0;
function edge(src: string, dst: string | null, relation: Relation, resolution: Resolution, file: string, line: number, reason?: string): Edge {
  n += 1;
  return {
    id: `e${n}`,
    src,
    dst,
    relation,
    resolution,
    ...(reason ? { reason } : {}),
    evidence: [{ file, startLine: line, endLine: line, snippetHash: HASH, analyzer: "sample-fixture", analyzerVersion: "0", rule: "hand-written" }],
  };
}

const edges: Edge[] = [
  edge("route:POST /api/invoices", "fn:createInvoice", "calls", "resolved", "src/app/api/invoices/route.ts", 7),
  edge("route:GET /api/invoices", "fn:listInvoices", "calls", "resolved", "src/app/api/invoices/route.ts", 14),
  edge("route:GET /api/customers", "fn:getCustomer", "calls", "resolved", "src/app/api/customers/route.ts", 6),
  edge("fn:createInvoice", "fn:calculateTax", "calls", "resolved", "src/server/billing/invoice.ts", 8),
  edge("fn:createInvoice", "fn:getCustomer", "calls", "resolved", "src/server/billing/invoice.ts", 7),
  edge("fn:createInvoice", "table:invoices", "writes", "resolved", "src/server/billing/invoice.ts", 10),
  edge("fn:listInvoices", "table:invoices", "reads", "resolved", "src/server/billing/invoice.ts", 15),
  edge("fn:getCustomer", "table:customers", "reads", "resolved", "src/server/customers/customer.ts", 5),
  edge("fn:calculateTax", "ext:tax-rates-api", "calls", "inferred", "src/server/billing/tax.ts", 5, "The URL is built from an environment variable, so only the call is certain."),
  edge("fn:listInvoices", null, "calls", "unresolved", "src/server/billing/invoice.ts", 17, "Calls a function chosen by a string at runtime."),
  edge("route:POST /api/invoices", "fn:createInvoice", "handles", "resolved", "src/app/api/invoices/route.ts", 5),
  edge("file:src/server/billing/invoice.ts", "file:src/server/billing/tax.ts", "imports", "resolved", "src/server/billing/invoice.ts", 1),
  edge("file:src/server/billing/invoice.ts", "file:src/server/customers/customer.ts", "imports", "resolved", "src/server/billing/invoice.ts", 2),
];

const source: Record<string, string> = {
  "src/server/billing/invoice.ts": `import { calculateTax } from "./tax";
import { getCustomer } from "../customers/customer";
import { db } from "../db/client";
import { invoices } from "../db/schema";

export async function createInvoice(input: InvoiceInput) {
  const customer = await getCustomer(input.customerId);
  const tax = calculateTax(input.amount, customer.region);
  const total = input.amount + tax;
  return db.insert(invoices).values({ ...input, tax, total });
}

export async function listInvoices(customerId: string) {
  const rows = await db.select().from(invoices).where(eq(invoices.customerId, customerId));
  const handler = formatters[customerId.length];
  return handler(rows);
}
`,
  "src/server/billing/tax.ts": `export function calculateTax(amount: number, region: string) {
  // Rates come from an external service.
  const url = process.env.TAX_RATES_URL;
  const rate = fetchRate(url, region);
  return amount * rate;
}
`,
};

export const sampleSnapshot: Snapshot = { kind: "sample", label: SAMPLE_LABEL, entities, edges, source };
