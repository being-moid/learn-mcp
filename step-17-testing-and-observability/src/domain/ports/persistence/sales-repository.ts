import type {
  Answer,
  BusinessQuestion,
  Catalog,
  CreatedOrder,
  DesignComparison,
  DesignComparisonRows,
  NewOrder,
  OrderFilter,
  OrderPage,
  QuestionParameters,
  SalesSummary,
  SchemaTable,
  SummaryGroup,
} from "../../sales";

/**
 * Access to the sales database for ONE company, fixed when the repository is
 * built (from the caller's verified membership). No method takes a company,
 * so a caller can only ever reach their own company's rows.
 */
export interface SalesRepository {
  /** The sales tables, their columns and their keys and constraints. */
  describeSchema(): Promise<SchemaTable[]>;
  /** Runs one of the named questions for this company. */
  answer(question: BusinessQuestion, parameters: QuestionParameters): Promise<Answer>;
  /** Runs one comparison against the flat spreadsheet and this company's normalized tables. */
  compare(comparison: DesignComparison): Promise<DesignComparisonRows>;
  /** One page of orders, newest first. */
  listOrders(filter: OrderFilter): Promise<OrderPage>;
  /** Totals for a period, grouped one way, top `limit` groups. */
  summary(groupBy: SummaryGroup, period: { from?: string; to?: string }, limit: number): Promise<SalesSummary>;
  /**
   * Records an order and its lines in one transaction, each line at the
   * product's current list price. Throws NotFoundError for an unknown
   * customer or product (the same whether it doesn't exist or is another
   * company's).
   */
  createOrder(order: NewOrder): Promise<CreatedOrder>;
  /** The company's customers and products, by name, for the order form. */
  catalog(): Promise<Catalog>;
}
