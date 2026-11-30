# Manual pass (step 17)

Each prompt typed into a new chat with the step 17 connector on. A pass means the client called the expected tool (or an acceptable one) first and, where one is expected, showed the widget. Not run yet: it's done at the end, with the connector tests for every step.

| # | Prompt | Expected tool | Widget | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Show me our latest orders. | list_orders | orders-table | | | |
| 2 | What has Corner Market ordered from us? | list_orders | orders-table | | | |
| 3 | List every olive oil order from March 2026. | list_orders | orders-table | | | |
| 4 | Chart our sales month by month for this year. | get_sales_summary | sales-chart | | | |
| 5 | Which five products bring in the most revenue? | get_sales_summary | sales-chart | | | |
| 6 | Who are our biggest customers by spend? | get_sales_summary | sales-chart | | | |
| 7 | Which customers haven't ordered anything in the last two months? | answer_business_question | - | | | |
| 8 | Have any of our product prices changed over time? | answer_business_question | - | | | |
| 9 | What's our average order value? | answer_business_question | - | | | |
| 10 | Break down revenue by the city our customers are in. | answer_business_question | - | | | |
| 11 | Record an order for Corner Market: 3 Olive Oil 1L. | create_order | - | | | |
| 12 | I need to enter a new order, give me the order form. | open_order_form | order-form | | | |
| 13 | Start a draft order: put 2 Olive Oil 1L on it, I'll add more later. | add_to_draft | - | | | |
| 14 | What's on my draft order so far? | view_draft | - | | | |
| 15 | Throw away my draft order, I'm starting over. | clear_draft | - | | | |
| 16 | My draft is ready, place it as an order. | submit_draft | - | | | |
| 17 | How much discount can I give a customer without asking my manager? | search_sales_policy | - | | | |
| 18 | What's our policy on returning damaged goods? | search_sales_policy | - | | | |
| 19 | Do we sell anything for making pasta sauce? | find_products | - | | | |
| 20 | Prepare the 2025 annual sales report. | start_sales_report | - | | | |
| 21 | Generate a sales report for January to June 2026. | generate_sales_report | task-status | | | |
| 22 | Import these orders: | bulk_import_orders | - | | | |
| 23 | Who has access to our company's Stockroom? | list_company_members | - | | | |
| 24 | What roles do we have, and what can each one do? | list_roles | - | | | |
| 25 | Invite sam@example.com to join our company as a member. | invite_member | - | | | |
| 26 | What currency is our company set up with? | get_company_settings | - | | | |
| 27 | Change our currency to EUR. | update_company_settings | - | | | |
| 28 | What's happened in sales just now? Any new orders come in? | list_recent_events | - | | | |
| 29 | What tables are in our sales database? | describe_schema | - | | | |
| 30 | Which companies am I a member of here? | list_my_companies | - | | | |

**Totals:** claude.ai _ / 30, Claude Desktop _ / 30, ChatGPT _ / 30.

## Description changes for failures

(Filled in after the pass: the prompt, what the client did instead, and the change to the tool's description.)
