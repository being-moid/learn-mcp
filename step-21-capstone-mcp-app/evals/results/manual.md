# Manual pass (step 21)

Each prompt typed into a new chat with the Stockroom Inventory connector on, signed in as the persona's role, in a company seeded with `db/seed.ts`. A pass means the client called the expected tool (or an acceptable one) first and, where one is expected, showed the screen. Not run yet: it's done at the end, with the connector tests for every step.

| # | Persona | Prompt | Expected tool | Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | manager | How's the stockroom looking this morning? | inventory_dashboard | inventory-dashboard | | | |
| 2 | manager | Show me the inventory dashboard. | inventory_dashboard | inventory-dashboard | | | |
| 3 | staff | What's running low? | list_stock | stock-table | | | |
| 4 | staff | Show me all our stock levels. | list_stock | stock-table | | | |
| 5 | staff | How much basmati rice do we have? | list_stock | stock-table | | | |
| 6 | manager | Which of the Valley Grains products are low? | list_stock | stock-table | | | |
| 7 | manager | What's happened with OIL-1L lately? Who moved it? | get_product | - | | | |
| 8 | staff | We just sold 3 bags of RICE-5KG. | record_stock_movement | - | | | |
| 9 | staff | Two bottles of OIL-1L broke on the shelf, take them off. | record_stock_movement | - | | | |
| 10 | staff | I've counted the tomatoes: there are exactly 110 tins of TOM-400. | record_stock_movement | - | | | |
| 11 | staff | Let's reorder whatever is low. | open_reorder_form | reorder-form | | | |
| 12 | staff | Open the reorder form for Andalus Foods. | open_reorder_form | reorder-form | | | |
| 13 | staff | Order 48 OIL-1L from Andalus Foods. | create_purchase_order | po-card | | | |
| 14 | staff | Start an order for me: put 6 OIL-1L on it, I'll add more as I walk the shelves. | add_to_po_draft | records-table | | | |
| 15 | staff | Actually make the OIL-1L on my draft 12. | set_po_draft_quantity | records-table | | | |
| 16 | staff | What's on my order draft so far? | view_po_draft | records-table | | | |
| 17 | staff | My draft's ready, send it for approval. | submit_po_draft | po-card | | | |
| 18 | manager | Which purchase orders are waiting for my approval? | list_purchase_orders | - | | | |
| 19 | manager | Show me purchase order PO-1001. | get_purchase_order | po-card | | | |
| 20 | manager | Approve PO-1001. | approve_purchase_order | po-card | | | |
| 21 | manager | Reject PO-1002, we already have enough flour coming. | reject_purchase_order | po-card | | | |
| 22 | staff | The Andalus delivery for PO-1001 just arrived. | receive_purchase_order | po-card | | | |
| 23 | manager | Cancel PO-1003, the supplier can't deliver. | cancel_purchase_order | - | | | |
| 24 | manager | Who are our suppliers and how long do they take to deliver? | list_suppliers | - | | | |
| 25 | manager | Raise the reorder point for FLOUR-2KG to 25. | update_product | - | | | |

**Totals:** claude.ai _ / 25, Claude Desktop _ / 25, ChatGPT _ / 25.

## Description changes for failures

(After the pass: the prompt, what the client did instead, and the change made to the tool's or screen's description.)
