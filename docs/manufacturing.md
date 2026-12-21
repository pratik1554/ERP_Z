# Manufacturing

Migration `023_manufacturing.ts` adds versioned bills of materials and
production orders with work-in-progress costing. Open **Manufacturing** in the
workspace.

## Bills of materials

- Each BOM version defines an active finished item, an output quantity and
  component lines (item, quantity per output, optional active warehouse).
- Creating a BOM for an item assigns the next `versionNo` and makes it the
  only active version; earlier versions stay readable as inactive history and
  can still be started by orders that were already planned against them.
- New orders can only be planned against the active version, and planning
  requires an active finished item and warehouse (`BOM_NOT_FOUND`,
  `INVALID_ITEM`, `INVALID_PRODUCTION_ORDER`).
- Components must be active inventory items, cannot be the finished item
  itself, and duplicate component/warehouse lines are rejected. Invalid input
  returns `INVALID_BOM_LINES`.

## Production orders

States: `planned → in_progress → completed`, or `planned → cancelled`.

- **Start** issues components from stock at weighted-average cost:
  Dr **1210 Work in progress**, Cr **1200 Inventory**, with matching immutable
  stock entry lines. All component balances are locked in a stable order, and
  insufficient components abort the whole start (`INSUFFICIENT_COMPONENTS`)
  with no partial issue. Component items, finished item and warehouses must be
  active; the date must fall in an open fiscal period and not precede the
  latest stock movement.
- **Complete** receipts finished goods into the order warehouse at the consumed
  WIP value (Dr 1200, Cr 1210). `goodQuantity + scrapQuantity` must equal the
  ordered quantity because an order is issued and completed once; otherwise
  `INVALID_COMPLETION` is returned. If scrap is recorded, its share of WIP is
  written off to **5200 Purchase price variance**, so finished-goods unit cost
  reflects only good output.
- **Cancel** is available only before starting; started orders must be
  completed (there is no WIP reversal flow yet).

Every stock movement also writes the inventory stock ledger, so balances,
valuation and the general ledger stay consistent. Stock opening, date-order,
valuation-range and period controls match the inventory posting path. All
actions are idempotent (optional `Idempotency-Key` replays) and audited.

Boundaries: single-level BOMs, no operations/routing, labour or overhead
absorption, subcontracting, partial completions, planned-vs-actual variance
analysis, or backflushing.
